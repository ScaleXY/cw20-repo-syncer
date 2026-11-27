import type { Handler } from "hono";
import { z } from "zod";
import type { AppContext } from "./access";
import { decrypt, verifySignature } from "./crypto";
import { dispatchPending, insertDelivery } from "./db";
import { HttpError, notFound } from "./errors";
import { decodeBranches, type DeliveryInsert, type JobInsert, type SinkSelection, type SourceRecord } from "./rows";

const webhookPayload = z.object({
  action: z.string().optional(),
  ref: z.string().optional(),
  after: z.string().optional(),
  deleted: z.boolean().optional(),
  sender: z.object({ login: z.string().optional() }).optional(),
  repository: z.object({ default_branch: z.string().min(1).optional() }).optional(),
  release: z.object({
    tag_name: z.string().min(1).optional(),
    name: z.string().nullish(),
    body: z.string().nullish(),
    prerelease: z.boolean().optional(),
    draft: z.boolean().optional(),
    target_commitish: z.string().nullish(),
  }).optional(),
});

type Payload = z.infer<typeof webhookPayload>;

function pushJobs(branch: string, defaultBranch: string, sha: string | null, sinks: SinkSelection[]): JobInsert[] {
  return sinks.filter((sink) => {
    if (!sink.sync_on_push) return false;
    const branches = decodeBranches(sink.branches);
    return branches.length === 0 ? branch === defaultBranch : branches.includes("*") || branches.includes(branch);
  }).map((sink) => ({ sinkId: sink.id, kind: "sync", branch, sha }));
}

function releaseJobs(tag: string, release: NonNullable<Payload["release"]>, sinks: SinkSelection[]): JobInsert[] {
  const { name, body, prerelease, target_commitish } = release;
  return sinks.filter((sink) => sink.mirror_releases).map((sink) => ({
    sinkId: sink.id, kind: "release", tag,
    params: { name: name ?? null, body: body ?? null, prerelease: prerelease ?? false, target_commitish: target_commitish ?? null },
  }));
}

function route(event: string, payload: Payload, source: SourceRecord, sinks: SinkSelection[]) {
  const {
    action, ref, deleted, after, release, repository, sender,
  } = payload;
  const actor = sender?.login;
  const by = actor ? ` by ${actor}` : "";
  if (event === "push") {
    const branch = ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : "";
    if (!branch) return { summary: `push to ${ref ?? "unknown ref"}${by}`, ignored: "not a branch push" };
    const summary = `push to ${branch}${after ? ` (${after.slice(0, 7)})` : ""}${by}`;
    if (deleted) return { summary, ignored: "branch deleted" };
    if (!source.enabled) return { summary, ignored: "source disabled" };
    return { summary, jobs: pushJobs(branch, repository?.default_branch ?? source.default_branch, after ?? null, sinks) };
  }
  if (event === "release") {
    const tag = release?.tag_name;
    const summary = `release ${tag ?? action ?? "unknown"}${by}`;
    if (!source.enabled) return { summary, ignored: "source disabled" };
    if (action !== "published") return { summary, ignored: "release action is not published" };
    if (release?.draft) return { summary, ignored: "release is a draft" };
    if (!tag || !release) return { summary, ignored: "release tag missing" };
    return { summary, jobs: releaseJobs(tag, release, sinks) };
  }
  const summary = `${event}${by}`;
  if (!source.enabled) return { summary, ignored: "source disabled" };
  return { summary, ignored: event === "ping" ? "ping" : `unsupported event: ${event}` };
}

export const receiveWebhook: Handler<AppContext> = async (context) => {
  const { env } = context;
  const source = await env.DB.prepare(`
    SELECT id, owner, repo, default_branch, enabled, webhook_secret_ciphertext, pending_webhook_secret_ciphertext
    FROM sources WHERE hook_token = ?
  `).bind(context.req.param("hookToken")).first<SourceRecord>();
  if (!source) throw notFound("Webhook");

  const signature = context.req.header("X-Hub-Signature-256");
  const unauthorized = new HttpError(401, "unauthorized", "Invalid GitHub webhook signature");
  if (!signature) throw unauthorized;

  const raw = await context.req.arrayBuffer();
  const secret = await decrypt(source.webhook_secret_ciphertext, env.ENCRYPTION_KEY);
  if (!(await verifySignature(raw, signature, secret))) {
    if (!source.pending_webhook_secret_ciphertext) throw unauthorized;
    const pending = await decrypt(source.pending_webhook_secret_ciphertext, env.ENCRYPTION_KEY);
    if (!(await verifySignature(raw, signature, pending))) throw unauthorized;
  }

  const githubDeliveryId = context.req.header("X-GitHub-Delivery") || null;
  const findDuplicate = () => env.DB.prepare("SELECT id FROM deliveries WHERE github_delivery_id = ?")
    .bind(githubDeliveryId).first<{ id: string }>();
  const duplicateResponse = async (id: string) => {
    await dispatchPending(env, id);
    console.log(JSON.stringify({ event: "webhook_duplicate", delivery_id: id, source_id: source.id }));
    return context.json({ duplicate: true });
  };
  if (githubDeliveryId) {
    const existing = await findDuplicate();
    if (existing) return duplicateResponse(existing.id);
  }

  const event = context.req.header("X-GitHub-Event") || "unknown";
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    // The signature establishes provenance even when GitHub cannot be routed from this payload.
    decoded = null;
  }
  const payload = webhookPayload.safeParse(decoded);
  const data = payload.success ? payload.data : {};
  let sinks: SinkSelection[] = [];
  if (payload.success && source.enabled && (event === "push" || event === "release")) {
    const selected = await env.DB.prepare(`
      SELECT id, branches, sync_on_push, mirror_releases FROM sinks WHERE source_id = ? AND enabled = 1
    `).bind(source.id).all<SinkSelection>();
    sinks = selected.results;
  }

  const outcome = !payload.success && (event === "push" || event === "release")
    ? { summary: event, ignored: "invalid webhook payload" }
    : route(event, data, source, sinks);
  const jobs = outcome.jobs ?? [];
  const id = crypto.randomUUID();
  const ignoredReason = source.enabled ? (outcome.ignored ?? (jobs.length ? null : "no matching sinks")) : "source disabled";
  const delivery: DeliveryInsert = {
    id, sourceId: source.id, githubDeliveryId, event,
    action: data.action ?? null, ref: data.ref ?? null, sha: data.after ?? null, tag: data.release?.tag_name ?? null,
    actor: data.sender?.login ?? null, summary: outcome.summary, status: ignoredReason ? "ignored" : "dispatched",
    ignoredReason, receivedAt: new Date().toISOString(),
  };

  const inserted = await insertDelivery(env.DB, delivery, jobs, {
    defaultBranch: event === "push" ? data.repository?.default_branch ?? null : null,
  });
  if (!inserted && githubDeliveryId) {
    const existing = await findDuplicate();
    if (existing) return duplicateResponse(existing.id);
  }
  const count = jobs.length ? await dispatchPending(env, id) : 0;
  // A separate request can dispatch or process the same delivery before this send.
  const response = count || (jobs.length && await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs WHERE delivery_id = ?")
    .bind(id).first<number>("count")) || 0;
  console.log(JSON.stringify({ event: "webhook_received", github_event: event, delivery_id: id, source_id: source.id, jobs: response }));
  return context.json({ delivery_id: id, jobs: response }, response ? 202 : 200);
};
