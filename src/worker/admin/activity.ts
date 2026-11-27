import { Hono } from "hono";
import { z } from "zod";
import type { Overview } from "../../shared/api";
import type { AppContext } from "../access";
import { attachJobs, deliveriesSql, dispatchPending, getJob, jobStatuses } from "../db";
import { conflict, notFound, validationError } from "../errors";
import type { DeliveryRow } from "../rows";
import { parseInput, uuid } from "./input";

const querySchema = z.object({
  source_id: uuid.optional(),
  sink_id: uuid.optional(),
  status: z.enum(jobStatuses).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(256).optional(),
});

const cursorSchema = z.tuple([z.iso.datetime(), uuid]);

function decodeCursor(cursor: string): [string, string] {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw validationError("Invalid delivery cursor");
  let value: unknown;
  try {
    value = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")));
  } catch {
    throw validationError("Invalid delivery cursor");
  }
  const result = cursorSchema.safeParse(value);
  if (!result.success) throw validationError("Invalid delivery cursor");
  return result.data;
}

function encodeCursor({ received_at, id }: DeliveryRow): string {
  return btoa(JSON.stringify([received_at, id]))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function activityApi() {
  const api = new Hono<AppContext>();

  api.get("/deliveries", async (context) => {
    const { source_id, sink_id, status, limit, cursor } = parseInput(querySchema, context.req.query());
    const [before, beforeId] = cursor ? decodeCursor(cursor) : [null, null];
    const { DB } = context.env;
    const { results } = await DB.prepare(`
      ${deliveriesSql}
      WHERE (? IS NULL OR d.source_id = ?)
        AND (? IS NULL OR (d.received_at, d.id) < (?, ?))
        AND ((? IS NULL AND ? IS NULL) OR EXISTS (
          SELECT 1 FROM jobs j WHERE j.delivery_id = d.id
            AND (? IS NULL OR j.sink_id = ?) AND (? IS NULL OR j.status = ?)
        ))
      ORDER BY d.received_at DESC, d.id DESC LIMIT ?
    `).bind(source_id ?? null, source_id ?? null, before, before, beforeId,
      sink_id ?? null, status ?? null, sink_id ?? null, sink_id ?? null, status ?? null, status ?? null, limit + 1)
      .all<DeliveryRow>();

    const visible = results.slice(0, limit);
    const tail = visible.at(-1);
    return context.json({
      items: await attachJobs(DB, visible),
      next_cursor: results.length > limit && tail ? encodeCursor(tail) : null,
    });
  });

  api.post("/jobs/:id/retry", async (context) => {
    const { env } = context;
    const id = context.req.param("id");
    const updated = await env.DB.prepare(`
      UPDATE jobs SET status = 'queued', updated_at = ?, finished_at = NULL,
        message = NULL, dispatch_pending = 1, dispatch_claim = NULL, dispatch_lease_until = NULL,
        run_token = NULL, run_message_id = NULL, run_lease_until = NULL
      WHERE id = ? AND status IN ('failed', 'skipped') RETURNING id
    `).bind(new Date().toISOString(), id).first();

    if (!updated) {
      if (!(await getJob(env.DB, id))) throw notFound("Job");
      throw conflict("Only failed or skipped jobs can be retried");
    }

    await dispatchPending(env, undefined, id);
    const job = await getJob(env.DB, id);
    if (!job) throw notFound("Job");
    return context.json(job, 202);
  });

  api.get("/overview", async (context) => {
    const { DB } = context.env;
    type Counts = Pick<Overview, "organizations" | "sources" | "sinks">;
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const [count, byStatus, recent] = await Promise.all([
      DB.prepare(`
        SELECT (SELECT COUNT(*) FROM organizations) AS organizations,
               (SELECT COUNT(*) FROM sources) AS sources,
               (SELECT COUNT(*) FROM sinks) AS sinks
      `).first<Counts>(),
      DB.prepare("SELECT status, COUNT(*) AS count FROM jobs WHERE created_at >= ? GROUP BY status")
        .bind(since).all<{ status: keyof Overview["jobs_24h"]; count: number }>(),
      DB.prepare(`${deliveriesSql} ORDER BY d.received_at DESC, d.id DESC LIMIT 10`).all<DeliveryRow>(),
    ]);
    const jobs: Overview["jobs_24h"] = { queued: 0, running: 0, succeeded: 0, failed: 0, skipped: 0 };
    for (const row of byStatus.results) jobs[row.status] = row.count;

    return context.json({
      ...count,
      jobs_24h: jobs,
      recent: await attachJobs(DB, recent.results),
    });
  });

  return api;
}
