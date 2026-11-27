import { z } from "zod";
import { HttpError } from "./errors";

const errorResponse = z.object({
  message: z.string().optional(),
  errors: z.array(z.union([z.string(), z.object({
    code: z.string().optional(),
    message: z.string().optional(),
  })])).optional(),
});

export class GitHubError extends Error {
  constructor(
    readonly status: number | null,
    readonly headers: Headers,
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }

  matches(pattern: RegExp): boolean {
    return [this.message, ...this.details].some((part) => pattern.test(part));
  }
}

export function adminGitHubError(error: unknown): never {
  if (!(error instanceof GitHubError)) throw error;
  throw new HttpError(422, "github_error", error.message);
}

export function githubRetryDelay(error: unknown, attempt: number, now = Date.now()): number | null {
  if (!(error instanceof GitHubError)) return null;
  const retryAfter = error.headers.get("retry-after");
  const rateLimited = error.status === 429 || (error.status === 403 && (
    error.headers.get("x-ratelimit-remaining") === "0"
    || retryAfter !== null
    || error.matches(/secondary rate limit/i)
  ));
  if (!rateLimited && error.status !== null && error.status < 500) return null;

  if (retryAfter?.trim()) {
    const seconds = Number(retryAfter);
    const delay = Number.isFinite(seconds) ? seconds : (Date.parse(retryAfter) - now) / 1000;
    if (Number.isFinite(delay)) return Math.max(0, Math.ceil(delay));
  }
  const resetHeader = error.headers.get("x-ratelimit-reset");
  if (resetHeader && /^\d+$/.test(resetHeader)) {
    const delay = (Number(resetHeader) * 1000 - now) / 1000;
    if (Number.isFinite(delay) && delay > 0) return Math.ceil(delay);
    if (rateLimited && delay <= 0) return 0;
  }
  return Math.min(900, 30 * 2 ** (Math.max(1, attempt) - 1));
}

export type GithubFetch = typeof fetch;

interface Options<T> {
  schema?: z.ZodType<T>;
  method?: "POST" | "PATCH" | "DELETE";
  body?: Record<string, unknown>;
}

export class GitHub {
  constructor(private readonly token: string, private readonly fetcher: GithubFetch = fetch) {}

  async request<T = unknown>(path: string, options?: Options<T>): Promise<{ data: T; headers: Headers }>;
  async request<T>(path: string, { schema, method, body }: Options<T> = {}): Promise<{ data: unknown; headers: Headers }> {
    const fetcher = this.fetcher;
    let response: Response;
    let text: string;
    try {
      response = await fetcher(`https://api.github.com${path}`, {
        method: method ?? "GET",
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "repo-syncer",
          ...(body && { "Content-Type": "application/json" }),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      text = await response.text();
    } catch {
      throw new GitHubError(null, new Headers(), "GitHub request failed before a complete response was received");
    }

    let payload: unknown;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (response.ok && schema) {
          throw new GitHubError(response.status, response.headers, "GitHub returned invalid JSON");
        }
      }
    }

    if (!response.ok) {
      const result = errorResponse.safeParse(payload);
      const error = result.success ? result.data : undefined;
      const redact = (value: string) => value.replaceAll(this.token, "[redacted]");
      const details = error?.errors?.flatMap((entry) =>
        typeof entry === "string" ? [redact(entry)] : [entry.code, entry.message]
          .filter((part): part is string => Boolean(part)).map(redact)) ?? [];

      const moved = response.status >= 300 && response.status < 400;
      const fallback = moved
        ? `GitHub reports this repository moved (HTTP ${response.status}); it was probably renamed or transferred. Remove it here and add it again under its new name.`
        : `GitHub returned HTTP ${response.status}`;
      throw new GitHubError(
        response.status, response.headers, redact(moved ? fallback : error?.message ?? fallback), details,
      );
    }

    if (!schema) return { data: payload, headers: response.headers };
    const checked = schema.safeParse(payload);
    if (!checked.success) {
      throw new GitHubError(response.status, response.headers, "GitHub returned an unexpected response");
    }
    return { data: checked.data, headers: response.headers };
  }

  async find<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
    try {
      return (await this.request(path, { schema })).data;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  }
}

export function repoPath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

const account = z.object({
  login: z.string(),
  name: z.string().nullish(),
  avatar_url: z.string().nullish(),
  type: z.enum(["Organization", "User"]).optional(),
});

export async function validateAccount(github: GitHub, login: string) {
  const segment = encodeURIComponent(login);
  let accountType: "Organization" | "User" = "Organization";
  let result;
  try {
    result = await github.request(`/orgs/${segment}`, { schema: account });
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 404) throw error;
    result = await github.request(`/users/${segment}`, { schema: account });
    accountType = result.data.type ?? "User";
  }

  const expiration = result.headers.get("github-authentication-token-expiration");
  const expires = expiration ? Date.parse(expiration) : NaN;
  return {
    login: result.data.login,
    name: result.data.name || result.data.login,
    avatarUrl: result.data.avatar_url ?? null,
    accountType,
    expiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : null,
  };
}

export const githubRepo = z.object({
  name: z.string(),
  full_name: z.string(),
  owner: z.object({ login: z.string() }),
  private: z.boolean(),
  fork: z.boolean(),
  archived: z.boolean(),
  default_branch: z.string(),
});

export const githubRepoDetail = githubRepo.pick({
  name: true, full_name: true, owner: true, fork: true, default_branch: true,
}).extend({ parent: z.object({ full_name: z.string() }).nullish() });

export const hookId = z.object({ id: z.number().int() });

export function hookConfig(url: string, secret: string) {
  return { url, content_type: "json", secret, insecure_ssl: "0" };
}
