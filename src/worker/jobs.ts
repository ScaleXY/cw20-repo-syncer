import type { JobKind, JobStatus } from "../shared/api";
import { decrypt } from "./crypto";
import { MAX_QUEUE_RETRIES, type JobMessage, type WorkerEnv } from "./env";
import { GitHub, GitHubError, githubRetryDelay, repoPath, type GithubFetch } from "./github";
import { JobFailure, mirrorRelease, syncBranch, type JobOutcome } from "./release";

const RUN_LEASE_MS = 6 * 60_000;
// Cloudflare Queues rejects retry delays above 12 hours.
const MAX_DELAY_SECONDS = 12 * 60 * 60;
/** How long past its run lease a `running` job may sit before the cron marks it failed. */
export const ABANDONED_GRACE_MS = 30 * 60_000;

interface RunnableJob {
  kind: JobKind;
  branch: string | null;
  tag: string | null;
  sha: string | null;
  params: string | null;
  attempts: number;
  sink_owner: string;
  sink_repo: string;
  sink_enabled: 0 | 1;
  sink_token: string;
  source_owner: string;
  source_repo: string;
  source_default_branch: string;
  source_token: string;
}

interface Claim {
  id: string;
  token: string;
}

async function runJob(env: WorkerEnv, claim: Claim, job: RunnableJob, fetcher?: GithubFetch): Promise<JobOutcome> {
  if (!job.sink_enabled) return { status: "skipped", message: "sink disabled" };

  const sink = {
    github: new GitHub(await decrypt(job.sink_token, env.ENCRYPTION_KEY), fetcher),
    path: repoPath(job.sink_owner, job.sink_repo),
  };
  if (job.kind === "sync") {
    if (!job.branch) throw new JobFailure("Sync job is missing its branch");
    return { status: "succeeded", message: await syncBranch(sink, job.branch) };
  }

  if (!job.tag) throw new JobFailure("Release job is missing its tag");
  const source = {
    github: new GitHub(await decrypt(job.source_token, env.ENCRYPTION_KEY), fetcher),
    path: repoPath(job.source_owner, job.source_repo),
  };
  return mirrorRelease({
    source, sink, tag: job.tag, params: job.params, defaultBranch: job.source_default_branch,
    async saveCommit(sha) {
      if (job.sha && sha !== job.sha) throw new JobFailure("Source tag moved to a different commit");
      const result = await env.DB.prepare("UPDATE jobs SET sha = ? WHERE id = ? AND run_token = ?")
        .bind(sha, claim.id, claim.token).run();
      if (!result.meta.changes) throw new JobFailure("Release job no longer owns its run");
    },
  });
}

async function claimJob(db: D1Database, claim: Claim, messageId: string): Promise<RunnableJob | null> {
  const now = Date.now();
  const claimed = await db.prepare(`
    UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ?,
      dispatch_pending = 0, dispatch_claim = NULL, dispatch_lease_until = NULL,
      run_token = ?, run_message_id = ?, run_lease_until = ?
    WHERE id = ? AND (status = 'queued' OR (status = 'running' AND run_lease_until <= ?))
    RETURNING id
  `).bind(new Date(now).toISOString(), claim.token, messageId, new Date(now + RUN_LEASE_MS).toISOString(),
    claim.id, new Date(now).toISOString()).first();
  if (!claimed) return null;

  return db.prepare(`
    SELECT j.kind, j.branch, j.tag, j.sha, j.params, j.attempts,
           k.owner AS sink_owner, k.repo AS sink_repo, k.enabled AS sink_enabled,
           ko.token_ciphertext AS sink_token, s.owner AS source_owner, s.repo AS source_repo,
           s.default_branch AS source_default_branch, so.token_ciphertext AS source_token
    FROM jobs j JOIN sinks k ON k.id = j.sink_id
    JOIN organizations ko ON ko.id = k.organization_id
    JOIN sources s ON s.id = k.source_id
    JOIN organizations so ON so.id = s.organization_id
    WHERE j.id = ? AND j.run_token = ?
  `).bind(claim.id, claim.token).first<RunnableJob>();
}

async function settle(db: D1Database, claim: Claim, status: JobStatus, message: string) {
  const now = new Date().toISOString();
  return db.prepare(`
    UPDATE jobs SET status = ?, message = ?, updated_at = ?, finished_at = ?,
      run_token = NULL, run_message_id = NULL, run_lease_until = NULL
    WHERE id = ? AND run_token = ?
  `).bind(status, message, now, status === "queued" ? null : now, claim.id, claim.token).run();
}

function retry(message: Message<JobMessage>, delay: number) {
  message.retry(delay > 0 ? { delaySeconds: Math.min(delay, MAX_DELAY_SECONDS) } : undefined);
}

async function processMessage(message: Message<JobMessage>, env: WorkerEnv, fetcher?: GithubFetch) {
  if (typeof message.body?.jobId !== "string") {
    console.warn(JSON.stringify({ event: "invalid_queue_message", message_id: message.id }));
    message.ack();
    return;
  }

  const claim = { id: message.body.jobId, token: crypto.randomUUID() };
  const finalAttempt = message.attempts >= MAX_QUEUE_RETRIES + 1;
  try {
    const job = await claimJob(env.DB, claim, message.id);
    if (!job) {
      const running = await env.DB.prepare(`
        SELECT run_message_id, run_lease_until FROM jobs WHERE id = ? AND status = 'running'
      `).bind(claim.id).first<{ run_message_id: string | null; run_lease_until: string | null }>();
      if (running?.run_message_id === message.id && running.run_lease_until) {
        const remaining = Math.ceil((Date.parse(running.run_lease_until) - Date.now()) / 1000);
        if (finalAttempt) {
          // The platform redelivered this message without reaching the earlier handler's settlement.
          await env.DB.prepare(`
            UPDATE jobs SET status = 'failed', message = 'Job interrupted before completion',
              updated_at = ?, finished_at = ?, run_token = NULL, run_message_id = NULL, run_lease_until = NULL
            WHERE id = ? AND status = 'running' AND run_message_id = ?
          `).bind(new Date().toISOString(), new Date().toISOString(), claim.id, message.id).run();
          console.warn(JSON.stringify({ event: "job_interrupted", job_id: claim.id, status: "failed" }));
          message.ack();
        } else {
          retry(message, Math.max(1, remaining));
        }
      } else {
        message.ack();
      }
      return;
    }

    let outcome: { status: JobStatus; message: string };
    let delay: number | null = null;
    try {
      outcome = await runJob(env, claim, job, fetcher);
    } catch (error) {
      delay = githubRetryDelay(error, message.attempts);
      const reason = error instanceof GitHubError || error instanceof JobFailure ? error.message : "Job execution failed";
      if (!(error instanceof GitHubError || error instanceof JobFailure)) {
        console.error(JSON.stringify({ event: "job_execution_error", job_id: claim.id, error_type: error instanceof Error ? error.name : "unknown" }));
      }
      outcome = { status: delay !== null && !finalAttempt ? "queued" : "failed", message: reason };
    }

    const stored = await settle(env.DB, claim, outcome.status, outcome.message);
    if (stored.meta.changes) {
      console.log(JSON.stringify({ event: "job_outcome", job_id: claim.id, kind: job.kind, attempts: job.attempts, status: outcome.status }));
    }
    if (outcome.status === "queued" && delay !== null && stored.meta.changes) retry(message, delay);
    else message.ack();
  } catch (error) {
    console.error(JSON.stringify({ event: "job_consumer_error", job_id: claim.id, error_type: error instanceof Error ? error.name : "unknown" }));
    try {
      const status = finalAttempt ? "failed" : "queued";
      const recovered = await settle(env.DB, claim, status, "Job state could not be saved");
      if (finalAttempt && recovered.meta.changes) {
        message.ack();
        return;
      }
    } catch (recoveryError) {
      console.error(JSON.stringify({ event: "job_recovery_error", job_id: claim.id, error_type: recoveryError instanceof Error ? recoveryError.name : "unknown" }));
    }
    retry(message, 30);
  }
}

export async function failAbandonedJobs(db: D1Database, now: number): Promise<number> {
  const at = new Date(now).toISOString();
  const result = await db.prepare(`
    UPDATE jobs SET status = 'failed', message = 'Job interrupted before completion',
      updated_at = ?, finished_at = ?, run_token = NULL, run_message_id = NULL, run_lease_until = NULL
    WHERE status = 'running' AND run_lease_until IS NOT NULL AND run_lease_until <= ?
  `).bind(at, at, new Date(now - ABANDONED_GRACE_MS).toISOString()).run();
  if (result.meta.changes) console.warn(JSON.stringify({ event: "jobs_abandoned", count: result.meta.changes }));
  return result.meta.changes;
}

export async function consumeJobs(batch: MessageBatch<JobMessage>, env: WorkerEnv, fetcher?: GithubFetch): Promise<void> {
  const settled = await Promise.allSettled(batch.messages.map((message) => processMessage(message, env, fetcher)));
  for (const [index, result] of settled.entries()) {
    if (result.status === "rejected") {
      console.error(JSON.stringify({ event: "job_message_error", message_id: batch.messages[index]?.id }));
    }
  }
}
