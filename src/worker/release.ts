import { z } from "zod";
import { GitHub, GitHubError } from "./github";

const gitObject = z.object({
  sha: z.string().min(1),
  type: z.enum(["commit", "tag", "tree", "blob"]),
});
const gitRef = z.object({ object: gitObject });
const annotatedTag = z.object({
  tag: z.string(),
  message: z.string(),
  tagger: z.object({ name: z.string(), email: z.string(), date: z.string() }).nullish(),
  object: gitObject,
});
const createdTag = z.object({ sha: z.string().min(1) });
const releaseParams = z.object({
  name: z.string().nullable(),
  body: z.string().nullable(),
  prerelease: z.boolean(),
  target_commitish: z.string().nullable(),
});

export class JobFailure extends Error {}

type GitObject = z.infer<typeof gitObject>;
type AnnotatedTag = z.infer<typeof annotatedTag>;

interface ResolvedTag {
  sha: string;
  annotated: AnnotatedTag | null;
}

interface Repository {
  github: GitHub;
  path: string;
}

function refUrl(repo: Repository, tag: string): string {
  const segments = tag.split("/").map(encodeURIComponent).join("/");
  return `${repo.path}/git/ref/tags/${segments}`;
}

async function resolveTag(repo: Repository, target: GitObject): Promise<ResolvedTag> {
  let object = target;
  let annotated: AnnotatedTag | null = null;
  const seen = new Set<string>();
  while (object.type === "tag") {
    if (seen.has(object.sha) || seen.size >= 8) throw new JobFailure("Tag chain is cyclic or too deep");
    seen.add(object.sha);
    const { data } = await repo.github.request(`${repo.path}/git/tags/${encodeURIComponent(object.sha)}`, { schema: annotatedTag });
    annotated ??= data;
    object = data.object;
  }
  if (object.type !== "commit") throw new JobFailure("Tag does not resolve to a Git commit");
  return { sha: object.sha, annotated };
}

function checkTag(sink: Repository, existing: GitObject, sha: string): Promise<void> {
  return resolveTag(sink, existing).then((resolved) => {
    if (resolved.sha !== sha) throw new JobFailure("tag exists on sink at a different commit");
  });
}

export async function syncBranch(repo: Repository, branch: string): Promise<string> {
  const schema = z.object({ merge_type: z.string().nullish(), message: z.string().optional() });
  try {
    const { data } = await repo.github.request(`${repo.path}/merge-upstream`, {
      method: "POST", body: { branch }, schema,
    });
    switch (data.merge_type) {
      case "none":
        return "already up to date";
      case "fast-forward":
      case "merge":
        return data.merge_type;
      default:
        return data.merge_type || data.message || "already up to date";
    }
  } catch (error) {
    if (error instanceof GitHubError) {
      if (error.status === 409) throw new JobFailure("merge conflict — sink has diverged");
      if (error.status === 404) throw new JobFailure(`branch "${branch}" not found on the sink, or the sink is missing or the PAT lacks access`);
    }
    throw error;
  }
}

function branchForFallback(target: string | null, defaultBranch: string): string {
  if (!target || /^(?:[0-9a-f]{7,64}|HEAD)$/i.test(target)) return defaultBranch;
  const branch = target.replace(/^refs\/heads\//, "");
  if (!branch || branch.startsWith("refs/") || /[\s~^:?*\[\\]/.test(branch)) return defaultBranch;
  return branch;
}

function missingObject(error: unknown): boolean {
  return error instanceof GitHubError && error.status === 422
    && error.matches(/(?:object|sha|commit).*(?:does not exist|not found|unknown|missing|invalid)|(?:unknown|missing|invalid).*(?:object|sha|commit)/i);
}

async function writeTagRef(sink: Repository, tag: string, sha: string, commit: string): Promise<void> {
  try {
    await sink.github.request(`${sink.path}/git/refs`, {
      method: "POST", body: { ref: `refs/tags/${tag}`, sha },
    });
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 422 || !error.matches(/already[_ ]exists|reference exists/i)) throw error;
    const raced = await sink.github.find(refUrl(sink, tag), gitRef);
    if (!raced) throw error;
    await checkTag(sink, raced.object, commit);
  }
}

async function writeTag(sink: Repository, tag: string, ref: GitObject, resolved: ResolvedTag): Promise<void> {
  const annotated = resolved.annotated;
  let sha = resolved.sha;
  if (annotated?.object.type === "tag") {
    // The REST API cannot create a tag object pointing to another tag object.
    // Use the fork network's shared Git object to preserve the original chain.
    sha = ref.sha;
  } else if (annotated) {
    const { data } = await sink.github.request(`${sink.path}/git/tags`, {
      method: "POST", schema: createdTag, body: {
        tag: annotated.tag,
        message: annotated.message,
        object: annotated.object.sha,
        type: annotated.object.type,
        ...(annotated.tagger && { tagger: annotated.tagger }),
      },
    });
    sha = data.sha;
  }
  await writeTagRef(sink, tag, sha, resolved.sha);
}

export interface JobOutcome {
  status: "succeeded" | "skipped";
  message: string;
}

export async function mirrorRelease(options: {
  source: Repository;
  sink: Repository;
  tag: string;
  params: string | null;
  defaultBranch: string;
  saveCommit: (sha: string) => Promise<void>;
}): Promise<JobOutcome> {
  const { source, sink, tag, defaultBranch, saveCommit } = options;
  const params = releaseParams.parse(JSON.parse(options.params ?? "null") as unknown);
  const { data: sourceRef } = await source.github.request(refUrl(source, tag), { schema: gitRef });
  const resolved = await resolveTag(source, sourceRef.object);
  await saveCommit(resolved.sha);

  const existingRelease = await sink.github.find(`${sink.path}/releases/tags/${encodeURIComponent(tag)}`, z.object({}));
  if (existingRelease) return { status: "skipped", message: "release already exists" };

  const existingTag = await sink.github.find(refUrl(sink, tag), gitRef);
  if (existingTag) {
    await checkTag(sink, existingTag.object, resolved.sha);
  } else {
    try {
      await writeTag(sink, tag, sourceRef.object, resolved);
    } catch (error) {
      if (!missingObject(error)) throw error;
      await syncBranch(sink, branchForFallback(params.target_commitish, defaultBranch));
      await writeTag(sink, tag, sourceRef.object, resolved);
    }
  }

  try {
    await sink.github.request(`${sink.path}/releases`, {
      method: "POST",
      body: {
        tag_name: tag,
        target_commitish: resolved.sha,
        ...(params.name !== null && { name: params.name }),
        ...(params.body !== null && { body: params.body }),
        prerelease: params.prerelease,
        draft: false,
        make_latest: "legacy",
      },
    });
  } catch (error) {
    if (error instanceof GitHubError && error.status === 422 && error.matches(/already[_ ]exists/i)) {
      return { status: "skipped", message: "release already exists" };
    }
    throw error;
  }
  return { status: "succeeded", message: `released ${tag} at ${resolved.sha.slice(0, 7)}` };
}
