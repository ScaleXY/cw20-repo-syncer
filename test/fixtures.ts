import { env } from "cloudflare:workers";
import { encrypt, randomToken } from "../src/worker/crypto";
import { insertDelivery } from "../src/worker/db";
import type { JobMessage, WorkerEnv } from "../src/worker/env";
import type { GithubFetch } from "../src/worker/github";
import type { JobInsert } from "../src/worker/rows";

export const KEY = btoa("k".repeat(32));
export const SHA = "a12b345678901234567890123456789012345678";

export function testEnvironment() {
  const sent: string[] = [];
  const metrics = { backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: new Date(0) };
  const result = { metadata: { metrics } };
  const queue: Queue<JobMessage> = {
    async send(body) {
      sent.push(body.jobId);
      return result;
    },
    async sendBatch(messages) {
      for (const { body } of messages) sent.push(body.jobId);
      return result;
    },
    async metrics() {
      return metrics;
    },
  };
  const bindings: WorkerEnv = {
    ...env, JOBS: queue, ENCRYPTION_KEY: KEY, ACCESS_DEV_BYPASS: "true",
    ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com", ACCESS_AUD: "repo-syncer-aud", PUBLIC_BASE_URL: "",
  };
  return { bindings, sent };
}

export async function organization(owner: string) {
  const id = crypto.randomUUID();
  const token = `test-token-${owner}`;
  const ciphertext = await encrypt(token, KEY);
  const now = new Date().toISOString();
  await env.DB.prepare(`
    INSERT INTO organizations
      (id, login, name, account_type, token_ciphertext, token_hint, token_status, created_at, updated_at)
    VALUES (?, ?, ?, 'Organization', ?, ?, 'ok', ?, ?)
  `).bind(id, owner, owner, ciphertext, token.slice(-4), now, now).run();
  return { id, owner, token };
}

export async function sourceFixture(enabled = true) {
  const org = await organization("upstream");
  const id = crypto.randomUUID();
  const hookToken = randomToken();
  const secret = randomToken();
  const ciphertext = await encrypt(secret, KEY);
  const now = new Date().toISOString();
  await env.DB.prepare(`
    INSERT INTO sources
      (id, organization_id, owner, repo, default_branch, hook_token, webhook_secret_ciphertext, enabled, created_at, updated_at)
    VALUES (?, ?, ?, 'project', 'main', ?, ?, ?, ?, ?)
  `).bind(id, org.id, org.owner, hookToken, ciphertext, Number(enabled), now, now).run();
  return { id, org, secret, hookToken };
}

export async function sinkFixture(sourceId: string, options: {
  branches?: string[]; enabled?: boolean; repository?: string; sync?: boolean; mirror?: boolean;
} = {}) {
  const name = options.repository ?? "fork";
  const org = await organization(name);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(`
    INSERT INTO sinks
      (id, source_id, organization_id, owner, repo, branches, enabled, sync_on_push, mirror_releases, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(id, sourceId, org.id, org.owner, name,
    JSON.stringify(options.branches ?? []), Number(options.enabled ?? true),
    Number(options.sync ?? true), Number(options.mirror ?? true), now, now).run();
  return { id, org };
}

export async function activityFixture(sourceId: string, job?: JobInsert, receivedAt = new Date().toISOString()) {
  const id = crypto.randomUUID();
  await insertDelivery(env.DB, {
    id, sourceId, githubDeliveryId: null, event: "manual", action: null, ref: null, sha: null, tag: null,
    actor: "tester@localhost", summary: "manual test delivery", status: job ? "dispatched" : "ignored",
    ignoredReason: job ? null : "test", receivedAt,
  }, job ? [job] : []);
  const jobId = await env.DB.prepare("SELECT id FROM jobs WHERE delivery_id = ?").bind(id).first<string>("id");
  return { deliveryId: id, jobId: jobId ?? "" };
}

export function fakeGitHub(handler: (url: URL, init: RequestInit) => Response | Promise<Response>): GithubFetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== "https://api.github.com" || !init) throw new Error("Unexpected GitHub request");
    return handler(url, init);
  };
}
