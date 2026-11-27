import { describe, expect, it, vi } from "vitest";
import type { DeliveryPage } from "../src/shared/api";
import { verifySignature } from "../src/worker/crypto";
import { createApp } from "../src/worker/index";
import { SHA, sinkFixture, sourceFixture, testEnvironment } from "./fixtures";

const encoder = new TextEncoder();

async function signature(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return "sha256=" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function webhook(hookToken: string, secret: string, event: string, payload: unknown, id = crypto.randomUUID()) {
  const body = JSON.stringify(payload);
  return new Request(`https://sync.example/webhooks/${hookToken}`, {
    method: "POST",
    headers: {
      "X-Hub-Signature-256": await signature(body, secret),
      "X-GitHub-Event": event,
      "X-GitHub-Delivery": id,
      "Content-Type": "application/json",
    },
    body,
  });
}

const push = {
  ref: "refs/heads/trunk", after: SHA, deleted: false,
  repository: { default_branch: "trunk" }, sender: { login: "octocat" },
};
const release = {
  action: "published", sender: { login: "octocat" },
  release: { tag_name: "build/v1", name: "Build", body: "Changes", prerelease: true, draft: false, target_commitish: "main" },
};

describe("GitHub webhook", () => {
  it("verifies the original bytes and rejects tampering or a missing HMAC", async () => {
    const body = '{"zen":"stay curious"}';
    const signed = await signature(body, "shared secret");
    expect(await verifySignature(encoder.encode(body), signed, "shared secret")).toBe(true);
    expect(await verifySignature(encoder.encode(body + " "), signed, "shared secret")).toBe(false);
    expect(await verifySignature(encoder.encode(body), null, "shared secret")).toBe(false);
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    const app = createApp();
    const wrongKey = await webhook(source.hookToken, "wrong", "ping", {});
    const missing = await webhook(source.hookToken, source.secret, "ping", {});
    missing.headers.delete("X-Hub-Signature-256");
    expect((await app.fetch(wrongKey, bindings)).status).toBe(401);
    expect((await app.fetch(missing, bindings)).status).toBe(401);
    expect(await bindings.DB.prepare("SELECT id FROM deliveries").first()).toBeNull();
  });

  it("404s for an unknown hook token", async () => {
    const { bindings } = testEnvironment();
    const app = createApp();
    expect((await app.fetch(await webhook("unknown", "secret", "ping", {}), bindings)).status).toBe(404);
  });

  it("records ping, updates last delivery, and deduplicates concurrent deliveries", async () => {
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    const app = createApp();
    const id = crypto.randomUUID();
    const requests = await Promise.all(Array.from({ length: 2 }, () => webhook(source.hookToken, source.secret, "ping", {}, id)));
    const responses = await Promise.all(requests.map((request) => app.fetch(request, bindings)));
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(bodies).toContainEqual({ duplicate: true });
    const { results } = await bindings.DB.prepare("SELECT status, ignored_reason FROM deliveries").all();
    expect(results).toEqual([{ status: "ignored", ignored_reason: "ping" }]);
    expect(await bindings.DB.prepare("SELECT last_delivery_at FROM sources WHERE id = ?").bind(source.id).first("last_delivery_at")).toBeTruthy();
  });

  it("matches the new default branch and wildcard, excluding non-matching, disabled, or opted-out sinks", async () => {
    const { bindings, sent } = testEnvironment();
    const source = await sourceFixture();
    const defaultSink = await sinkFixture(source.id, { repository: "default" });
    const wildcard = await sinkFixture(source.id, { repository: "wildcard", branches: ["*"] });
    await sinkFixture(source.id, { repository: "old-default", branches: ["main"] });
    await sinkFixture(source.id, { repository: "disabled", branches: ["*"], enabled: false });
    await sinkFixture(source.id, { repository: "opted-out", branches: ["*"], sync: false });
    const app = createApp();

    const response = await app.fetch(await webhook(source.hookToken, source.secret, "push", push), bindings);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ jobs: 2 });
    const jobs = await bindings.DB.prepare("SELECT id, sink_id, kind, branch, sha FROM jobs").all<{ id: string; sink_id: string }>();
    expect(jobs.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ sink_id: defaultSink.id, kind: "sync", branch: "trunk", sha: SHA }),
      expect.objectContaining({ sink_id: wildcard.id, kind: "sync", branch: "trunk", sha: SHA }),
    ]));
    expect(sent.sort()).toEqual(jobs.results.map(({ id }) => id).sort());
    expect(await bindings.DB.prepare("SELECT default_branch FROM sources").first("default_branch")).toBe("trunk");
    expect(await bindings.DB.prepare("SELECT summary FROM deliveries").first("summary")).toBe("push to trunk (a12b345) by octocat");
  });

  it.each([
    ["push", { ...push, ref: "refs/tags/v1" }, "not a branch push"],
    ["push", { ...push, deleted: true }, "branch deleted"],
    ["push", push, "no matching sinks"],
    ["release", { ...release, action: "edited" }, "release action is not published"],
    ["release", { ...release, release: { ...release.release, draft: true } }, "release is a draft"],
    ["issues", { action: "opened" }, "unsupported event: issues"],
  ])("records ignored webhooks for %s (%j)", async (event, payload, reason) => {
    const { bindings, sent } = testEnvironment();
    const source = await sourceFixture();
    const app = createApp();
    const response = await app.fetch(await webhook(source.hookToken, source.secret, event, payload), bindings);
    expect(response.status).toBe(200);
    expect(sent).toEqual([]);
    expect(await bindings.DB.prepare("SELECT ignored_reason FROM deliveries").first("ignored_reason")).toBe(reason);
    if (event === "issues") {
      const page = await (await app.request("http://localhost/api/deliveries", {}, bindings)).json<DeliveryPage>();
      expect(page.items[0]).toMatchObject({ github_event: "issues", ignored_reason: reason });
    }
  });

  it("records a disabled source as ignored", async () => {
    const { bindings, sent } = testEnvironment();
    const source = await sourceFixture(false);
    await sinkFixture(source.id);
    const response = await createApp().fetch(await webhook(source.hookToken, source.secret, "push", push), bindings);
    expect(response.status).toBe(200);
    expect(await bindings.DB.prepare("SELECT ignored_reason FROM deliveries").first("ignored_reason")).toBe("source disabled");
    expect(sent).toEqual([]);
  });

  it("queues a published release for enabled subscribers and keeps its metadata", async () => {
    const { bindings, sent } = testEnvironment();
    const source = await sourceFixture();
    const sink = await sinkFixture(source.id, { repository: "mirrored", sync: false });
    await sinkFixture(source.id, { repository: "opted-out", mirror: false });
    await sinkFixture(source.id, { repository: "disabled", enabled: false });
    const response = await createApp().fetch(await webhook(source.hookToken, source.secret, "release", release), bindings);
    expect(response.status).toBe(202);
    expect(sent).toHaveLength(1);
    const row = await bindings.DB.prepare("SELECT id, sink_id, tag, kind, params FROM jobs").first<{ params: string }>();
    expect(row).toMatchObject({ id: sent[0], sink_id: sink.id, tag: "build/v1", kind: "release" });
    expect(JSON.parse(row?.params ?? "null")).toEqual({ name: "Build", body: "Changes", prerelease: true, target_commitish: "main" });
  });

  it("dispatches a saved job once when GitHub redelivers after a queue failure", async () => {
    const { bindings, sent } = testEnvironment();
    const source = await sourceFixture();
    await sinkFixture(source.id);
    const queue = vi.spyOn(bindings.JOBS, "sendBatch").mockRejectedValueOnce(new Error("unavailable"));
    const app = createApp();
    const id = crypto.randomUUID();
    const request = () => webhook(source.hookToken, source.secret, "push", push, id);
    expect((await app.fetch(await request(), bindings)).status).toBe(503);
    expect(await (await app.fetch(await request(), bindings)).json()).toEqual({ duplicate: true });
    expect(await (await app.fetch(await request(), bindings)).json()).toEqual({ duplicate: true });
    expect(queue).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(1);
    expect(await bindings.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first("count")).toBe(1);
  });
});
