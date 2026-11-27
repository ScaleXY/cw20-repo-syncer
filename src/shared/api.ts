/**
 * API contract shared by the Worker (src/worker) and the admin UI (src/client).
 *
 * All admin endpoints live under /api, are JSON in/out, and require a valid
 * Cloudflare Access JWT. Timestamps are ISO-8601 UTC strings. IDs are UUIDs.
 *
 * Errors: any non-2xx response has the body `ApiError`.
 *
 * Changes to this file must be additive (new optional fields / new types) so
 * both halves keep compiling.
 */

export interface ApiError {
  error: {
    /** Machine-readable code, e.g. "not_found", "validation", "github_error", "conflict", "unauthorized". */
    code: string;
    message: string;
  };
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/** GET /api/me */
export interface Me {
  email: string;
}

/* ------------------------------------------------------------------ */
/* Organizations                                                       */
/* ------------------------------------------------------------------ */

export type TokenStatus = "ok" | "invalid" | "unknown";

export interface Organization {
  id: string;
  /** GitHub login, e.g. "scalexy". */
  login: string;
  /** Display name from GitHub (falls back to login). */
  name: string;
  avatar_url: string | null;
  account_type: "Organization" | "User";
  /** Last 4 characters of the PAT, for recognition. The PAT itself is never returned. */
  token_hint: string;
  token_status: TokenStatus;
  /** From GitHub's `github-authentication-token-expiration` header when present. */
  token_expires_at: string | null;
  token_checked_at: string | null;
  source_count: number;
  sink_count: number;
  created_at: string;
  updated_at: string;
}

/** GET /api/organizations -> Organization[] */

/** POST /api/organizations -> 201 Organization. PAT is validated against GitHub first (422 on failure). */
export interface CreateOrganizationInput {
  login: string;
  token: string;
}

/** PATCH /api/organizations/:id -> Organization. Rotates the PAT (validated first). */
export interface UpdateOrganizationInput {
  token: string;
}

/** POST /api/organizations/:id/check -> Organization (re-validates the stored PAT). */

/** DELETE /api/organizations/:id -> 204. 409 "conflict" if any source or sink still uses it. */

/** GET /api/organizations/:id/repos?q=<filter> -> RepoSummary[] (repos visible to the PAT for that owner). */
export interface RepoSummary {
  /** "owner/name" */
  full_name: string;
  owner: string;
  name: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  default_branch: string;
}

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

export interface Source {
  id: string;
  organization_id: string;
  organization_login: string;
  owner: string;
  repo: string;
  /** "owner/repo" */
  full_name: string;
  default_branch: string;
  enabled: boolean;
  /** Absolute URL GitHub must POST to. Unique per source. */
  webhook_url: string;
  /** GitHub hook id when installed through this app; null when configured manually / not installed. */
  github_hook_id: number | null;
  sink_count: number;
  last_delivery_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Returned by GET /api/sources/:id and by mutations that touch the secret. */
export interface SourceDetail extends Source {
  /** Plaintext webhook secret, for manual hook setup in GitHub. */
  webhook_secret: string;
}

/** GET /api/sources -> Source[] */

/** POST /api/sources -> 201 SourceDetail. `repo` is the repo name inside the organization (no owner). */
export interface CreateSourceInput {
  organization_id: string;
  repo: string;
  /** Default true: create the webhook on GitHub right away using the org PAT. */
  install_webhook?: boolean;
}

/** PATCH /api/sources/:id -> Source */
export interface UpdateSourceInput {
  enabled?: boolean;
}

/** POST /api/sources/:id/install-webhook -> SourceDetail (creates or updates the GitHub hook). */
/** POST /api/sources/:id/rotate-secret   -> SourceDetail (also updates the GitHub hook if installed). */
/** DELETE /api/sources/:id -> 204 (best-effort removes the GitHub hook; deletes its sinks and history). */

/* ------------------------------------------------------------------ */
/* Sinks                                                               */
/* ------------------------------------------------------------------ */

export interface Sink {
  id: string;
  source_id: string;
  source_full_name: string;
  /** Org whose PAT acts on the sink. */
  organization_id: string;
  organization_login: string;
  owner: string;
  repo: string;
  full_name: string;
  /**
   * Branches to fork-sync on push. Empty = only the source's default branch.
   * "*" = every branch pushed on the source.
   */
  branches: string[];
  sync_on_push: boolean;
  mirror_releases: boolean;
  enabled: boolean;
  last_job_at: string | null;
  last_job_status: JobStatus | null;
  created_at: string;
  updated_at: string;
}

/** GET /api/sinks?source_id=<id> -> Sink[] */

/**
 * POST /api/sinks -> 201 Sink.
 * 422 "validation" if the repo is not a fork whose parent is the source.
 */
export interface CreateSinkInput {
  source_id: string;
  organization_id: string;
  /** Repo name inside the organization (no owner). */
  repo: string;
  branches?: string[];
  sync_on_push?: boolean; // default true
  mirror_releases?: boolean; // default true
}

/** PATCH /api/sinks/:id -> Sink */
export interface UpdateSinkInput {
  branches?: string[];
  sync_on_push?: boolean;
  mirror_releases?: boolean;
  enabled?: boolean;
}

/** DELETE /api/sinks/:id -> 204 */

/** POST /api/sinks/:id/sync -> 202 Delivery (event "manual"). Branch defaults to the source default branch. */
export interface ManualSyncInput {
  branch?: string;
}

/* ------------------------------------------------------------------ */
/* Activity                                                            */
/* ------------------------------------------------------------------ */

export type DeliveryEvent = "push" | "release" | "ping" | "manual";
export type DeliveryStatus = "ignored" | "dispatched";
export type JobKind = "sync" | "release";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "skipped";

export interface Job {
  id: string;
  delivery_id: string;
  sink_id: string;
  sink_full_name: string;
  kind: JobKind;
  status: JobStatus;
  attempts: number;
  /** Branch for sync jobs. */
  branch: string | null;
  /** Tag for release jobs. */
  tag: string | null;
  /** Commit SHA (resolved for release jobs once known). */
  sha: string | null;
  /** Human-readable outcome or error, e.g. "fast-forward", "already exists", "merge conflict". */
  message: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface Delivery {
  id: string;
  source_id: string;
  source_full_name: string;
  /** X-GitHub-Delivery header; null for manual triggers. */
  github_delivery_id: string | null;
  event: DeliveryEvent;
  /** Original GitHub event name when an unsupported event uses the legacy "ping" category. */
  github_event?: string;
  action: string | null;
  ref: string | null;
  sha: string | null;
  tag: string | null;
  /** Sender login from the payload, or the Access email for manual triggers. */
  actor: string | null;
  /** One-line description, e.g. "push to main (1a2b3c4)". */
  summary: string;
  status: DeliveryStatus;
  /** Why it was ignored, when status is "ignored". */
  ignored_reason: string | null;
  received_at: string;
  jobs: Job[];
}

/**
 * GET /api/deliveries?source_id=&sink_id=&status=&limit=&cursor=
 * `status` filters on job status (e.g. "failed") and returns deliveries having at least one such job.
 * Newest first. limit default 25, max 100.
 */
export interface DeliveryPage {
  items: Delivery[];
  next_cursor: string | null;
}

/** POST /api/jobs/:id/retry -> 202 Job (only failed or skipped jobs; 409 otherwise). */

/** GET /api/overview */
export interface Overview {
  organizations: number;
  sources: number;
  sinks: number;
  /** Job counts over the last 24h. */
  jobs_24h: Record<JobStatus, number>;
  /** Most recent deliveries (max 10). */
  recent: Delivery[];
}
