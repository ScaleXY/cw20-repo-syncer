import type { Delivery, Job, JobStatus } from "../shared/api";
import type { WorkerEnv } from "./env";
import { HttpError } from "./errors";
import {
  mapDelivery, mapJob,
  type DeliveryInsert, type DeliveryRow, type JobInsert, type OrganizationRow, type SinkRow, type SourceRow,
} from "./rows";

export const organizationsSql = `
  SELECT o.*, (SELECT COUNT(*) FROM sources WHERE organization_id = o.id) AS source_count,
              (SELECT COUNT(*) FROM sinks WHERE organization_id = o.id) AS sink_count
  FROM organizations o`;

export const sourcesSql = `
  SELECT s.id, s.organization_id, s.owner, s.repo, s.default_branch, s.hook_token,
         s.webhook_secret_ciphertext, s.pending_webhook_secret_ciphertext, s.github_hook_id,
         s.enabled, s.last_delivery_at, s.created_at, s.updated_at,
         o.login AS organization_login,
         (SELECT COUNT(*) FROM sinks WHERE source_id = s.id) AS sink_count
  FROM sources s JOIN organizations o ON o.id = s.organization_id`;

export const sinksSql = `
  SELECT k.*, s.owner || '/' || s.repo AS source_full_name, o.login AS organization_login,
         j.created_at AS last_job_at, j.status AS last_job_status
  FROM sinks k JOIN sources s ON s.id = k.source_id
  JOIN organizations o ON o.id = k.organization_id
  LEFT JOIN jobs j ON j.id = (
    SELECT id FROM jobs WHERE sink_id = k.id ORDER BY created_at DESC, id DESC LIMIT 1
  )`;

export const deliveriesSql = `
  SELECT d.*, s.owner || '/' || s.repo AS source_full_name
  FROM deliveries d JOIN sources s ON s.id = d.source_id`;

const jobsSql = `
  SELECT j.id, j.delivery_id, j.sink_id, k.owner || '/' || k.repo AS sink_full_name,
         j.kind, j.status, j.attempts, j.branch, j.tag, j.sha, j.message,
         j.created_at, j.updated_at, j.finished_at
  FROM jobs j JOIN sinks k ON k.id = j.sink_id`;

export function getOrganization(db: D1Database, id: string) {
  return db.prepare(`${organizationsSql} WHERE o.id = ?`).bind(id).first<OrganizationRow>();
}

export function getSource(db: D1Database, id: string) {
  return db.prepare(`${sourcesSql} WHERE s.id = ?`).bind(id).first<SourceRow>();
}

export function getSink(db: D1Database, id: string) {
  return db.prepare(`${sinksSql} WHERE k.id = ?`).bind(id).first<SinkRow>();
}

export async function getJob(db: D1Database, id: string): Promise<Job | null> {
  const row = await db.prepare(`${jobsSql} WHERE j.id = ?`).bind(id).first<Job>();
  return row && mapJob(row);
}

export async function attachJobs(db: D1Database, deliveries: DeliveryRow[]): Promise<Delivery[]> {
  if (deliveries.length === 0) return [];
  const ids = JSON.stringify(deliveries.map(({ id }) => id));
  const { results } = await db.prepare(`
    ${jobsSql}
    WHERE j.delivery_id IN (SELECT value FROM json_each(?))
    ORDER BY j.created_at, j.id`).bind(ids).all<Job>();

  const byDelivery = new Map<string, Job[]>();
  for (const row of results) {
    const jobs = byDelivery.get(row.delivery_id) ?? [];
    jobs.push(mapJob(row));
    byDelivery.set(row.delivery_id, jobs);
  }
  return deliveries.map((delivery) => mapDelivery(delivery, byDelivery.get(delivery.id) ?? []));
}

export async function getDelivery(db: D1Database, id: string): Promise<Delivery | null> {
  const row = await db.prepare(`${deliveriesSql} WHERE d.id = ?`).bind(id).first<DeliveryRow>();
  if (!row) return null;
  const [delivery] = await attachJobs(db, [row]);
  return delivery ?? null;
}

export async function insertDelivery(
  db: D1Database, delivery: DeliveryInsert, jobs: JobInsert[], webhook?: { defaultBranch: string | null },
): Promise<boolean> {
  const {
    id, sourceId, githubDeliveryId, event, action, ref, sha, tag, actor, summary, status, ignoredReason, receivedAt,
  } = delivery;
  const insert = db.prepare(`
    INSERT INTO deliveries
      (id, source_id, github_delivery_id, event, action, ref, sha, tag, actor, summary, status, ignored_reason, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(github_delivery_id) DO NOTHING
  `).bind(id, sourceId, githubDeliveryId, event, action, ref, sha, tag, actor, summary, status, ignoredReason, receivedAt);

  const updateSource = db.prepare(`
    UPDATE sources SET last_delivery_at = ?, default_branch = COALESCE(?, default_branch)
    WHERE id = ? AND (last_delivery_at IS NULL OR last_delivery_at <= ?)
    AND EXISTS (SELECT 1 FROM deliveries WHERE id = ?)
  `).bind(receivedAt, webhook?.defaultBranch ?? null, sourceId, receivedAt, id);

  const statements = [insert];
  if (webhook) statements.push(updateSource);
  if (jobs.length) {
    const jobRows = jobs.map((job) => ({ ...job, id: crypto.randomUUID() }));
    statements.push(db.prepare(`
      INSERT INTO jobs
        (id, delivery_id, sink_id, kind, status, branch, tag, sha, params, created_at, updated_at)
      SELECT value ->> '$.id', ?, sinks.id, value ->> '$.kind', 'queued',
             value ->> '$.branch', value ->> '$.tag', value ->> '$.sha',
             value -> '$.params', ?, ?
      FROM json_each(?) JOIN sinks ON sinks.id = value ->> '$.sinkId'
      WHERE EXISTS (SELECT 1 FROM deliveries WHERE id = ?)
    `).bind(id, receivedAt, receivedAt, JSON.stringify(jobRows), id));

    statements.push(db.prepare(`
      UPDATE deliveries SET status = 'ignored', ignored_reason = 'no matching sinks'
      WHERE id = ? AND NOT EXISTS (SELECT 1 FROM jobs WHERE delivery_id = ?)
    `).bind(id, id));
  }
  const [result] = await db.batch(statements);
  return Boolean(result?.meta.changes);
}

export async function dispatchPending(env: WorkerEnv, deliveryId?: string, jobId?: string): Promise<number> {
  let count = 0;
  for (;;) {
    const claim = crypto.randomUUID();
    const now = Date.now();
    const { results } = await env.DB.prepare(`
      UPDATE jobs SET dispatch_claim = ?, dispatch_lease_until = ? WHERE id IN (
        SELECT id FROM jobs WHERE dispatch_pending = 1 AND status = 'queued'
          AND (dispatch_lease_until IS NULL OR dispatch_lease_until <= ?)
          AND (? IS NULL OR delivery_id = ?) AND (? IS NULL OR id = ?)
        ORDER BY created_at, id LIMIT 100
      ) RETURNING id
    `).bind(claim, new Date(now + 60_000).toISOString(), new Date(now).toISOString(),
      deliveryId ?? null, deliveryId ?? null, jobId ?? null, jobId ?? null).all<{ id: string }>();

    if (!results.length) return count;
    try {
      await env.JOBS.sendBatch(results.map(({ id }) => ({ body: { jobId: id } })));
    } catch {
      await env.DB.prepare("UPDATE jobs SET dispatch_claim = NULL, dispatch_lease_until = NULL WHERE dispatch_claim = ?")
        .bind(claim).run();
      console.error(JSON.stringify({ event: "queue_dispatch_failed", delivery_id: deliveryId, job_id: jobId }));
      throw new HttpError(503, "queue_error", "Jobs are saved and awaiting queue dispatch");
    }

    await env.DB.prepare(`
      UPDATE jobs SET dispatch_pending = 0, dispatch_claim = NULL, dispatch_lease_until = NULL
      WHERE dispatch_claim = ?
    `).bind(claim).run();
    count += results.length;
    if (results.length < 100) return count;
  }
}

export const jobStatuses = ["queued", "running", "succeeded", "failed", "skipped"] as const satisfies JobStatus[];
