import { describe, expect, it, vi } from "vitest";
import { getJob, jobStatuses } from "../src/worker/db";
import { MAX_QUEUE_RETRIES, type JobMessage, type WorkerEnv } from "../src/worker/env";
import type { GithubFetch } from "../src/worker/github";
import { consumeJobs } from "../src/worker/jobs";
import { activityFixture, fakeGitHub, SHA, sinkFixture, sourceFixture, testEnvironment } from "./fixtures";

async function consume(jobId: string, env: WorkerEnv, fetcher: GithubFetch, attempts = 1) {
  const message: Message<JobMessage> = {
    id: crypto.randomUUID(), timestamp: new Date(), body: { jobId }, attempts, ack: vi.fn(), retry: vi.fn(),
  };
  const batch: MessageBatch<JobMessage> = {
    queue: "repo-syncer-jobs", messages: [message], ackAll: vi.fn(), retryAll: vi.fn(),
    metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
  };
  await consumeJobs(batch, env, fetcher);
  return { message, job: await getJob(env.DB, jobId) };
}

async function syncFixture(enabled = true) {
  const { bindings } = testEnvironment();
  const source = await sourceFixture();
  const sink = await sinkFixture(source.id, { enabled });
  const { jobId } = await activityFixture(source.id, { sinkId: sink.id, kind: "sync", branch: "main" });
  return { bindings, sink, jobId };
}

describe("sync consumer", () => {
  it("merges upstream with the sink PAT and records a terminal success", async () => {
    const { bindings, sink, jobId } = await syncFixture();
    const fetcher = vi.fn(fakeGitHub((url, init) => {
      expect(url.pathname).toBe("/repos/fork/fork/merge-upstream");
      expect(init.method).toBe("POST");
      expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${sink.org.token}`);
      expect(init.body).toBe(JSON.stringify({ branch: "main" }));
      return Response.json({ merge_type: "fast-forward" });
    }));
    const { job, message } = await consume(jobId, bindings, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(job).toMatchObject({ status: "succeeded", attempts: 1, message: "fast-forward", finished_at: expect.any(String) });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    await consume(jobId, bindings, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, "merge conflict — sink has diverged"],
    [422, "Branch missing on fork"],
    [404, 'branch "main" not found on the sink, or the sink is missing or the PAT lacks access'],
    [301, "GitHub reports this repository moved (HTTP 301); it was probably renamed or transferred. Remove it here and add it again under its new name."],
  ])("records GitHub %d as a permanent failure", async (status, expectedMessage) => {
    const { bindings, jobId } = await syncFixture();
    const { job, message } = await consume(jobId, bindings, fakeGitHub(() => Response.json({ message: "Branch missing on fork" }, { status })));
    expect(job).toMatchObject({ status: "failed", message: expectedMessage, finished_at: expect.any(String) });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it.each([
    [503, undefined, 60],
    [429, { "Retry-After": "123" }, 123],
    [403, { "Retry-After": "5" }, 5],
    [429, { "Retry-After": "100000" }, 12 * 60 * 60],
  ])("requeues GitHub %d using headers or exponential backoff", async (status, headers, delay) => {
    const { bindings, jobId } = await syncFixture();
    const { job, message } = await consume(jobId, bindings, fakeGitHub(() =>
      Response.json({ message: "Retrying later" }, { status, headers })), 2);
    expect(job).toMatchObject({ status: "queued", attempts: 1, message: "Retrying later", finished_at: null });
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: delay });
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("fails and acknowledges a retryable response on the final attempt", async () => {
    const { bindings, jobId } = await syncFixture();
    const { job, message } = await consume(jobId, bindings, fakeGitHub(() => Response.json({}, { status: 500 })), MAX_QUEUE_RETRIES + 1);
    expect(job).toMatchObject({ status: "failed", message: "GitHub returned HTTP 500", finished_at: expect.any(String) });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it("skips disabled sinks and acknowledges missing jobs without GitHub calls", async () => {
    const { bindings, jobId } = await syncFixture(false);
    const fetcher = vi.fn(fakeGitHub(() => Response.json({})));
    const disabled = await consume(jobId, bindings, fetcher);
    const missing = await consume(crypto.randomUUID(), bindings, fetcher);
    expect(disabled.job).toMatchObject({ status: "skipped", message: "sink disabled", finished_at: expect.any(String) });
    expect(missing.job).toBeNull();
    expect(missing.message.ack).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

const tag = "build/v1.0";
const sourcePath = "/repos/upstream/project";
const sinkPath = "/repos/fork/fork";
const commit = { type: "commit", sha: SHA };
const tagger = { name: "Octocat", email: "octo@example.com", date: "2026-10-01T00:00:00Z" };
const refPath = `/git/ref/tags/${tag}`;

describe("release consumer", () => {
  it.each([
    { name: "lightweight tag", annotated: false, exists: false, collision: false, unknownRef: false, expected: "succeeded" },
    { name: "annotated tag", annotated: true, exists: false, collision: false, unknownRef: false, expected: "succeeded" },
    { name: "existing release", annotated: false, exists: true, collision: false, unknownRef: false, expected: "skipped" },
    { name: "tag at another commit", annotated: false, exists: false, collision: true, unknownRef: false, expected: "failed" },
    { name: "unknown commit on fork", annotated: false, exists: false, collision: false, unknownRef: true, expected: "succeeded" },
  ] satisfies Array<{ name: string; annotated: boolean; exists: boolean; collision: boolean; unknownRef: boolean; expected: typeof jobStatuses[number] }>)(
    "$name", async ({ annotated, exists, collision, unknownRef, expected }) => {
      const { bindings } = testEnvironment();
      const source = await sourceFixture();
      const sink = await sinkFixture(source.id);
      const { jobId } = await activityFixture(source.id, { sinkId: sink.id, kind: "release", tag,
        params: { name: "Build", body: "Change log", prerelease: true, target_commitish: "stable" } });
      const posts: Array<[string, unknown]> = [];
      let refWrites = 0;
      const fetcher = fakeGitHub((url, init) => {
        const path = url.pathname;
        const method = init.method ?? "GET";
        expect(new Headers(init.headers).get("Authorization")).toBe(
          `Bearer ${path.startsWith(sourcePath) ? source.org.token : sink.org.token}`,
        );
        if (method === "GET" && path === sourcePath + refPath) {
          return Response.json({ object: annotated ? { type: "tag", sha: "original-tag" } : commit });
        }
        if (method === "GET" && path === `${sourcePath}/git/tags/original-tag`) {
          return Response.json({ tag, message: "Tag annotation", object: commit, tagger });
        }
        if (method === "GET" && path === `${sinkPath}/releases/tags/build%2Fv1.0`) {
          return Response.json({}, { status: exists ? 200 : 404 });
        }
        if (method === "GET" && path === sinkPath + refPath) {
          return Response.json({ object: { ...commit, sha: "some-other-commit" } }, { status: collision ? 200 : 404 });
        }
        if (method === "POST") {
          posts.push([path, JSON.parse(String(init.body))]);
          if (path === `${sinkPath}/git/tags`) return Response.json({ sha: "created-tag" }, { status: 201 });
          if (path === `${sinkPath}/git/refs`) {
            refWrites++;
            return unknownRef && refWrites === 1
              ? Response.json({ message: "Object does not exist" }, { status: 422 })
              : Response.json({}, { status: 201 });
          }
          if (path === `${sinkPath}/merge-upstream`) return Response.json({ merge_type: "fast-forward" });
          if (path === `${sinkPath}/releases`) return Response.json({}, { status: 201 });
        }
        throw new Error(`Unexpected GitHub call: ${method} ${path}`);
      });
      const { job, message } = await consume(jobId, bindings, fetcher);
      expect(job).toMatchObject({ status: expected, sha: SHA, finished_at: expect.any(String) });
      expect(message.ack).toHaveBeenCalledOnce();
      if (exists || collision) {
        expect(posts).toEqual([]);
        expect(job?.message).toBe(exists ? "release already exists" : "tag exists on sink at a different commit");
        return;
      }
      const refPost = [`${sinkPath}/git/refs`, { ref: `refs/tags/${tag}`, sha: annotated ? "created-tag" : SHA }];
      expect(posts).toEqual([
        ...(annotated ? [[`${sinkPath}/git/tags`, { tag, message: "Tag annotation", object: SHA, type: "commit", tagger }]] : []),
        ...(unknownRef ? [refPost, [`${sinkPath}/merge-upstream`, { branch: "stable" }]] : []),
        refPost,
        [`${sinkPath}/releases`, { tag_name: tag, target_commitish: SHA, name: "Build", body: "Change log", prerelease: true, draft: false, make_latest: "legacy" }],
      ]);
    },
  );
});
