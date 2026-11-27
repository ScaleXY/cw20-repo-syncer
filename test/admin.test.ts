import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import type { Delivery, DeliveryPage, Job, Organization, SourceDetail } from "../src/shared/api";
import { decrypt, encrypt } from "../src/worker/crypto";
import { createApp, pruneHistory } from "../src/worker/index";
import { activityFixture, fakeGitHub, KEY, organization, sinkFixture, sourceFixture, testEnvironment } from "./fixtures";

const local = "http://localhost";
const remote = "https://sync.example";

function jsonRequest(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

describe("Cloudflare Access", () => {
  it("requires a token on the public hostname and fails closed without config", async () => {
    const { bindings } = testEnvironment();
    const app = createApp();
    const response = await app.request(remote + "/api/me", {}, bindings);
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
    expect((await app.request(remote + "/api/me", {}, { ...bindings, ACCESS_AUD: "" })).status).toBe(500);
  });

  it("accepts an RS256 JWT via header or cookie and rejects the wrong audience", async () => {
    const { bindings } = testEnvironment();
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const resolver = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid: "test-key" }] });
    const accessKeys = vi.fn(() => resolver);
    const app = createApp({ accessKeys });
    const token = (audience: string) => new SignJWT({ email: "admin@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(bindings.ACCESS_TEAM_DOMAIN).setAudience(audience).setExpirationTime("1h").sign(privateKey);

    const signed = await token(bindings.ACCESS_AUD);
    const header = await app.request(remote + "/api/me", { headers: { "Cf-Access-Jwt-Assertion": signed } }, bindings);
    const cookie = await app.request(remote + "/api/me", { headers: { Cookie: `CF_Authorization=${signed}` } }, bindings);
    const invalid = await app.request(remote + "/api/me", { headers: { "Cf-Access-Jwt-Assertion": await token("other-aud") } }, bindings);

    expect(header.status).toBe(200);
    expect(await header.json()).toEqual({ email: "admin@example.com" });
    expect(cookie.status).toBe(200);
    expect(invalid.status).toBe(401);
    expect(accessKeys).toHaveBeenCalledWith(bindings.ACCESS_TEAM_DOMAIN);
  });

  it("limits the explicit bypass to loopback hosts and returns JSON on unknown API paths", async () => {
    const { bindings } = testEnvironment();
    const app = createApp();
    for (const host of ["localhost", "127.0.0.1"]) {
      const response = await app.request(`http://${host}:5173/api/me`, {}, bindings);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ email: "dev@localhost" });
    }
    expect((await app.request(local + "/api/me", {}, { ...bindings, ACCESS_DEV_BYPASS: "false" })).status).toBe(401);
    expect((await app.request("http://localhost.example/api/me", {}, bindings)).status).toBe(401);
    const unknown = await app.request(local + "/api/unknown", {}, bindings);
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("Cache-Control")).toBe("no-store");
    expect(await unknown.json()).toMatchObject({ error: { code: "not_found" } });
  });
});

describe("credential encryption", () => {
  it("uses a fresh IV, round-trips Unicode, and rejects wrong and malformed keys", async () => {
    const value = "token-with-æøå";
    const first = await encrypt(value, KEY);
    expect(first).toMatch(/^v1:/);
    expect(await encrypt(value, KEY)).not.toBe(first);
    expect(await decrypt(first, KEY)).toBe(value);
    await expect(decrypt(first, btoa("b".repeat(32)))).rejects.toThrow();
    await expect(encrypt(value, "not base64")).rejects.toThrow("ENCRYPTION_KEY");
  });
});

const githubRepo = (owner: string, repo: string, fork: boolean) => ({
  owner: { login: owner }, name: repo, full_name: `${owner}/${repo}`, default_branch: "main", fork,
});

describe("organizations, sources, and sinks", () => {
  it("validates and creates an organization, then marks an unauthorized PAT invalid", async () => {
    const { bindings } = testEnvironment();
    const token = "test-token-wxyz";
    let denied = false;
    const fetcher = vi.fn(fakeGitHub((url, init) => {
      expect(url.pathname).toBe("/orgs/example");
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
      expect(headers.get("X-GitHub-Api-Version")).toBe("2022-11-28");
      if (denied) return Response.json({ message: "Bad credentials" }, { status: 401 });
      return Response.json({ name: "Example Org", login: "example", avatar_url: null }, {
        headers: { "github-authentication-token-expiration": "2026-12-15 21:27:07 -0800" },
      });
    }));
    const app = createApp({ githubFetch: fetcher });
    const create = await app.request(local + "/api/organizations", jsonRequest("POST", { login: "example", token }), bindings);
    expect(create.status).toBe(201);
    expect(create.headers.get("Cache-Control")).toBe("no-store");
    const org = await create.json<Organization>();
    expect(org).toMatchObject({ token_hint: "wxyz", token_expires_at: "2026-12-16T05:27:07.000Z", token_status: "ok", source_count: 0 });
    expect(org).not.toHaveProperty("token_ciphertext");
    expect(org).not.toHaveProperty("token");
    const cipher = await bindings.DB.prepare("SELECT token_ciphertext FROM organizations WHERE id = ?")
      .bind(org.id).first<string>("token_ciphertext");
    expect(cipher).toMatch(/^v1:/);
    expect(await decrypt(cipher ?? "", KEY)).toBe(token);

    const duplicate = await app.request(local + "/api/organizations", jsonRequest("POST", { login: "EXAMPLE", token }), bindings);
    expect(duplicate.status).toBe(409);
    denied = true;
    const check = await app.request(local + `/api/organizations/${org.id}/check`, { method: "POST" }, bindings);
    expect(await check.json()).toMatchObject({ token_status: "invalid" });
  });

  it("returns conflict when deleting an organization referenced by a source", async () => {
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    const response = await createApp().request(local + `/api/organizations/${source.org.id}`, { method: "DELETE" }, bindings);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "conflict" } });
  });

  it("rolls back source creation on webhook install failure and supports manual setup", async () => {
    const { bindings } = testEnvironment();
    const org = await organization("upstream");
    const fetcher = vi.fn(fakeGitHub((url, init) => {
      if (url.pathname === "/repos/upstream/project") return Response.json(githubRepo("upstream", "project", false));
      expect(url.pathname).toBe("/repos/upstream/project/hooks");
      expect(init.method).toBe("POST");
      return Response.json({ message: "Insufficient repository permissions" }, { status: 403 });
    }));
    const app = createApp({ githubFetch: fetcher });
    const request = (install_webhook?: boolean) => app.request(local + "/api/sources", jsonRequest("POST", {
      organization_id: org.id, repo: "project", install_webhook,
    }), { ...bindings, PUBLIC_BASE_URL: remote });
    const blocked = await request();
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({ error: { code: "github_error" } });
    expect(await bindings.DB.prepare("SELECT id FROM sources").first()).toBeNull();

    const manual = await request(false);
    expect(manual.status).toBe(201);
    const detail = await manual.json<SourceDetail>();
    expect(detail.github_hook_id).toBeNull();
    expect(detail.webhook_url).toMatch(/^https:\/\/sync\.example\/webhooks\/[A-Za-z0-9_-]{43}$/);
    expect(detail.webhook_url).not.toContain(detail.id);
    expect(detail.webhook_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("saves the source before creating the hook so GitHub's first ping is accepted", async () => {
    const { bindings } = testEnvironment();
    const org = await organization("upstream");
    let tokenSeenByHook: string | null = null;
    const fetcher = vi.fn(fakeGitHub(async (url, init) => {
      if (url.pathname === "/repos/upstream/project") return Response.json(githubRepo("upstream", "project", false));
      expect(url.pathname).toBe("/repos/upstream/project/hooks");
      const { config } = JSON.parse(String(init.body)) as { config: { url: string } };
      const token = config.url.split("/").at(-1) ?? "";
      tokenSeenByHook = await bindings.DB.prepare("SELECT hook_token FROM sources WHERE hook_token = ?")
        .bind(token).first<string>("hook_token");
      return Response.json({ id: 77 }, { status: 201 });
    }));
    const app = createApp({ githubFetch: fetcher });
    const created = await app.request(local + "/api/sources", jsonRequest("POST", {
      organization_id: org.id, repo: "project",
    }), { ...bindings, PUBLIC_BASE_URL: remote });
    expect(created.status).toBe(201);
    const detail = await created.json<SourceDetail>();
    expect(detail.github_hook_id).toBe(77);
    expect(tokenSeenByHook).not.toBeNull();
    expect(detail.webhook_url.endsWith(`/webhooks/${tokenSeenByHook}`)).toBe(true);
  });

  it("reinstalls a missing hook and rotates its secret via GitHub", async () => {
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    await bindings.DB.prepare("UPDATE sources SET github_hook_id = 9 WHERE id = ?").bind(source.id).run();
    const requests: Array<{ method: string | undefined; path: string; body: unknown }> = [];
    const app = createApp({ githubFetch: fakeGitHub((url, init) => {
      requests.push({ method: init.method, path: url.pathname, body: JSON.parse(String(init.body)) });
      return url.pathname.endsWith("/9") ? Response.json({ message: "Not found" }, { status: 404 })
        : Response.json({ id: 10 }, { status: 200 });
    }) });
    const base = local + `/api/sources/${source.id}`;
    const installed = await app.request(base + "/install-webhook", { method: "POST" }, bindings);
    expect(installed.status).toBe(200);
    expect(await installed.json()).toMatchObject({ github_hook_id: 10, webhook_secret: source.secret });
    const rotated = await app.request(base + "/rotate-secret", { method: "POST" }, bindings);
    expect(rotated.status).toBe(200);
    const detail = await rotated.json<SourceDetail>();
    expect(detail.webhook_secret).not.toBe(source.secret);
    expect(requests).toMatchObject([
      { method: "PATCH", path: "/repos/upstream/project/hooks/9" },
      { method: "POST", path: "/repos/upstream/project/hooks", body: { config: { secret: source.secret } } },
      { method: "PATCH", path: "/repos/upstream/project/hooks/10/config", body: { secret: detail.webhook_secret } },
    ]);
    const stored = await app.request(base, {}, bindings);
    expect(await stored.json()).toMatchObject({ webhook_secret: detail.webhook_secret });
  });

  it("rejects a non-fork and deduplicates configured branches for a direct fork", async () => {
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    const org = await organization("sink");
    const fetcher = fakeGitHub((url) => {
      expect(url.pathname).toBe("/repos/sink/project");
      return Response.json({ ...githubRepo("sink", "project", isFork), parent: { full_name: "UPSTREAM/PROJECT" } });
    });
    let isFork = false;
    const app = createApp({ githubFetch: fetcher });
    const request = () => app.request(local + "/api/sinks", jsonRequest("POST", {
      source_id: source.id, organization_id: org.id, repo: "project", branches: ["main", "main", "*"],
    }), bindings);
    const invalid = await request();
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ error: { code: "validation", message: "sink/project must be a direct fork of upstream/project" } });
    isFork = true;
    const valid = await request();
    expect(valid.status).toBe(201);
    expect(await valid.json()).toMatchObject({ branches: ["main", "*"], enabled: true, sync_on_push: true, mirror_releases: true });
  });
});

describe("activity", () => {
  it("paginates tied delivery timestamps and filters by the associated sink and job state", async () => {
    const { bindings } = testEnvironment();
    const app = createApp();
    const source = await sourceFixture();
    const sink = await sinkFixture(source.id);
    const at = new Date().toISOString();
    const first = await activityFixture(source.id, undefined, at);
    const second = await activityFixture(source.id, { sinkId: sink.id, kind: "sync", branch: "main" }, at);
    const expected = [first.deliveryId, second.deliveryId].sort().reverse();
    const path = local + "/api/deliveries?limit=1";
    const page = await (await app.request(path, {}, bindings)).json<DeliveryPage>();
    expect(page.items.map(({ id }) => id)).toEqual([expected[0]]);
    expect(page.next_cursor).toBeTruthy();
    const next = await (await app.request(path + `&cursor=${page.next_cursor}`, {}, bindings)).json<DeliveryPage>();
    expect(next.items.map(({ id }) => id)).toEqual([expected[1]]);
    expect(next.next_cursor).toBeNull();

    const filtered = await (await app.request(path + `&sink_id=${sink.id}&status=queued`, {}, bindings)).json<DeliveryPage>();
    expect(filtered.items).toMatchObject([{ id: second.deliveryId, jobs: [{ id: second.jobId, sink_id: sink.id, status: "queued" }] }]);
    expect((await app.request(path + "&cursor=invalid", {}, bindings)).status).toBe(422);
  });

  it("records manual sync, retries only terminal failures or skips, and exposes overview counts", async () => {
    const { bindings, sent } = testEnvironment();
    const app = createApp();
    const source = await sourceFixture();
    const sink = await sinkFixture(source.id);
    const manual = await app.request(local + `/api/sinks/${sink.id}/sync`, { method: "POST" }, bindings);
    expect(manual.status).toBe(202);
    const delivery = await manual.json<Delivery>();
    expect(delivery).toMatchObject({ event: "manual", actor: "dev@localhost", jobs: [{ branch: "main" }] });
    const jobId = delivery.jobs[0]?.id ?? "";
    expect(sent).toEqual([jobId]);
    const path = local + `/api/jobs/${jobId}/retry`;
    expect((await app.request(path, { method: "POST" }, bindings)).status).toBe(409);
    await bindings.DB.prepare("UPDATE jobs SET status = 'failed', attempts = 3, finished_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), jobId).run();

    const retried = await app.request(path, { method: "POST" }, bindings);
    expect(retried.status).toBe(202);
    expect(await retried.json<Job>()).toMatchObject({ status: "queued", attempts: 3, finished_at: null });
    expect(sent).toEqual([jobId, jobId]);
    const overview = await app.request(local + "/api/overview", {}, bindings);
    expect(await overview.json()).toMatchObject({
      organizations: 2, sources: 1, sinks: 1, jobs_24h: { queued: 1, failed: 0 }, recent: [{ id: delivery.id }],
    });
  });

  it("prunes old deliveries and dependent jobs", async () => {
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    const sink = await sinkFixture(source.id);
    const now = Date.now();
    await activityFixture(source.id, { sinkId: sink.id, kind: "sync", branch: "main" }, new Date(now - 40 * 86_400_000).toISOString());
    await activityFixture(source.id);
    await pruneHistory(bindings, now);
    expect(await bindings.DB.prepare("SELECT COUNT(*) AS count FROM deliveries").first("count")).toBe(1);
    expect(await bindings.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first("count")).toBe(0);
  });

  it("fails jobs stranded in running long after their lease, and leaves live runs alone", async () => {
    const { bindings } = testEnvironment();
    const source = await sourceFixture();
    const sink = await sinkFixture(source.id);
    const now = Date.now();
    const stranded = await activityFixture(source.id, { sinkId: sink.id, kind: "sync", branch: "main" });
    const live = await activityFixture(source.id, { sinkId: sink.id, kind: "sync", branch: "main" });
    const run = (jobId: string, leaseUntil: number) => bindings.DB.prepare(`
      UPDATE jobs SET status = 'running', dispatch_pending = 0, run_token = 'r', run_message_id = 'm', run_lease_until = ?
      WHERE id = ?
    `).bind(new Date(leaseUntil).toISOString(), jobId).run();
    await run(stranded.jobId, now - 31 * 60_000);
    await run(live.jobId, now - 5 * 60_000);

    await pruneHistory(bindings, now);
    const status = (jobId: string) => bindings.DB.prepare("SELECT status, message, finished_at, run_token FROM jobs WHERE id = ?")
      .bind(jobId).first<{ status: string; message: string | null; finished_at: string | null; run_token: string | null }>();
    expect(await status(stranded.jobId)).toMatchObject({ status: "failed", message: "Job interrupted before completion", run_token: null });
    expect((await status(stranded.jobId))?.finished_at).not.toBeNull();
    expect(await status(live.jobId)).toMatchObject({ status: "running", run_token: "r" });

    const retried = await createApp().request(local + `/api/jobs/${stranded.jobId}/retry`, { method: "POST" }, bindings);
    expect(retried.status).toBe(202);
  });
});
