import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppContext } from "../access";
import { decrypt, encrypt, randomToken } from "../crypto";
import { getOrganization, getSource, sourcesSql } from "../db";
import { conflict, isUniqueConstraint, notFound } from "../errors";
import { adminGitHubError, GitHub, GitHubError, githubRepoDetail, hookConfig, hookId, repoPath, type GithubFetch } from "../github";
import { mapSource, mapSourceDetail, webhookUrl, type SourceRow } from "../rows";
import { jsonInput, repoName, uuid } from "./input";

function baseUrl(context: Context<AppContext>): string {
  return context.env.PUBLIC_BASE_URL?.trim() || new URL(context.req.url).origin;
}

async function requireSource(db: D1Database, id: string) {
  const source = await getSource(db, id);
  if (!source) throw notFound("Source");
  return source;
}

function hookBody(url: string, secret: string) {
  return { config: hookConfig(url, secret), events: ["push", "release"], active: true };
}

async function createHook(github: GitHub, repo: string, url: string, secret: string): Promise<number> {
  const { data } = await github.request(`${repo}/hooks`, {
    method: "POST", body: { name: "web", ...hookBody(url, secret) }, schema: hookId,
  });
  return data.id;
}

async function deleteHook(github: GitHub, repo: string, hook: number, sourceId: string) {
  try {
    await github.request(`${repo}/hooks/${hook}`, { method: "DELETE" });
  } catch (error) {
    console.warn(JSON.stringify({
      event: "github_hook_deletion_failed", source_id: sourceId,
      github_status: error instanceof GitHubError ? error.status : undefined,
    }));
  }
}

async function acquireHookOperation(db: D1Database, id: string) {
  const attempt = crypto.randomUUID();
  const now = Date.now();
  const lock = await db.prepare(`
    UPDATE sources SET hook_operation = ?, hook_operation_until = ?
    WHERE id = ? AND (hook_operation_until IS NULL OR hook_operation_until <= ?)
    RETURNING id
  `).bind(attempt, new Date(now + 90_000).toISOString(), id, new Date(now).toISOString()).first();
  if (!lock) {
    await requireSource(db, id);
    throw conflict("Another webhook operation is in progress");
  }
  return attempt;
}

async function usingHookOperation<T>(db: D1Database, id: string, operation: () => Promise<T>): Promise<T> {
  const attempt = await acquireHookOperation(db, id);
  try {
    return await operation();
  } finally {
    await db.prepare(`
      UPDATE sources SET hook_operation = NULL, hook_operation_until = NULL WHERE id = ? AND hook_operation = ?
    `).bind(id, attempt).run();
  }
}

export function sourcesApi(fetcher?: GithubFetch) {
  const api = new Hono<AppContext>();

  async function githubForSource(context: Context<AppContext>, source: SourceRow) {
    const organization = await getOrganization(context.env.DB, source.organization_id);
    if (!organization) throw notFound("Organization");
    const token = await decrypt(organization.token_ciphertext, context.env.ENCRYPTION_KEY);
    return new GitHub(token, fetcher);
  }

  api.get("/", async (context) => {
    const { results } = await context.env.DB.prepare(`${sourcesSql} ORDER BY s.owner, s.repo`).all<SourceRow>();
    return context.json(results.map((row) => mapSource(row, baseUrl(context))));
  });

  api.get("/:id", async (context) => {
    const { DB, ENCRYPTION_KEY } = context.env;
    const source = await requireSource(DB, context.req.param("id"));
    return context.json(await mapSourceDetail(source, baseUrl(context), ENCRYPTION_KEY));
  });

  api.post("/", async (context) => {
    const input = await jsonInput(context, z.object({
      organization_id: uuid, repo: repoName, install_webhook: z.boolean().default(true),
    }));
    const { DB, ENCRYPTION_KEY } = context.env;
    const organization = await getOrganization(DB, input.organization_id);
    if (!organization) throw notFound("Organization");
    const existing = await DB.prepare("SELECT id FROM sources WHERE owner = ? AND repo = ?")
      .bind(organization.login, input.repo).first();
    if (existing) throw conflict("Source repository is already registered");

    const github = new GitHub(await decrypt(organization.token_ciphertext, ENCRYPTION_KEY), fetcher);
    const { data: repo } = await github.request(repoPath(organization.login, input.repo), { schema: githubRepoDetail })
      .catch(adminGitHubError);
    const id = crypto.randomUUID();
    const path = repoPath(repo.owner.login, repo.name);
    const hookToken = randomToken();
    const secret = randomToken();
    const ciphertext = await encrypt(secret, ENCRYPTION_KEY);
    const now = new Date().toISOString();

    // Save the source before creating the hook: GitHub pings the new hook immediately,
    // and that ping must find the hook token or it is recorded on GitHub as a failure.
    try {
      await DB.prepare(`
        INSERT INTO sources
          (id, organization_id, owner, repo, default_branch, hook_token, webhook_secret_ciphertext, github_hook_id,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).bind(id, organization.id, repo.owner.login, repo.name, repo.default_branch, hookToken, ciphertext,
        now, now).run();
    } catch (error) {
      if (isUniqueConstraint(error)) throw conflict("Source repository is already registered");
      if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) throw notFound("Organization");
      throw error;
    }

    if (input.install_webhook) {
      const removeSource = () => DB.prepare("DELETE FROM sources WHERE id = ?").bind(id).run();
      let installed: number;
      try {
        installed = await createHook(github, path, webhookUrl(baseUrl(context), hookToken), secret);
      } catch (error) {
        await removeSource();
        adminGitHubError(error);
      }
      try {
        await DB.prepare("UPDATE sources SET github_hook_id = ?, updated_at = ? WHERE id = ?")
          .bind(installed, new Date().toISOString(), id).run();
      } catch (error) {
        await deleteHook(github, path, installed, id);
        await removeSource();
        throw error;
      }
    }

    const source = await requireSource(DB, id);
    return context.json({ ...mapSource(source, baseUrl(context)), webhook_secret: secret }, 201);
  });

  api.patch("/:id", async (context) => {
    const { DB } = context.env;
    const id = context.req.param("id");
    const input = await jsonInput(context, z.object({ enabled: z.boolean().optional() }));
    if (input.enabled !== undefined) {
      await DB.prepare("UPDATE sources SET enabled = ?, updated_at = ? WHERE id = ?")
        .bind(Number(input.enabled), new Date().toISOString(), id).run();
    }
    return context.json(mapSource(await requireSource(DB, id), baseUrl(context)));
  });

  api.post("/:id/install-webhook", async (context) => {
    const { DB, ENCRYPTION_KEY } = context.env;
    const id = context.req.param("id");
    const result = await usingHookOperation(DB, id, async () => {
      const source = await requireSource(DB, id);
      const github = await githubForSource(context, source);
      const path = repoPath(source.owner, source.repo);
      const detail = await mapSourceDetail(source, baseUrl(context), ENCRYPTION_KEY);
      let created = false;
      let installed = source.github_hook_id;
      if (installed !== null) {
        try {
          await github.request(`${path}/hooks/${installed}`, {
            method: "PATCH", body: hookBody(detail.webhook_url, detail.webhook_secret),
          });
        } catch (error) {
          if (!(error instanceof GitHubError) || error.status !== 404) adminGitHubError(error);
          installed = null;
        }
      }
      if (installed === null) {
        installed = await createHook(github, path, detail.webhook_url, detail.webhook_secret).catch(adminGitHubError);
        created = true;
      }

      try {
        await DB.prepare(`
          UPDATE sources SET github_hook_id = ?, pending_webhook_secret_ciphertext = NULL, updated_at = ? WHERE id = ?
        `)
          .bind(installed, new Date().toISOString(), id).run();
      } catch (error) {
        if (created) await deleteHook(github, path, installed, id);
        throw error;
      }
      return mapSourceDetail(await requireSource(DB, id), baseUrl(context), ENCRYPTION_KEY);
    });
    return context.json(result);
  });

  api.post("/:id/rotate-secret", async (context) => {
    const { DB, ENCRYPTION_KEY } = context.env;
    const id = context.req.param("id");
    const result = await usingHookOperation(DB, id, async () => {
      const source = await requireSource(DB, id);
      const pending = source.pending_webhook_secret_ciphertext;
      const secret = pending ? await decrypt(pending, ENCRYPTION_KEY) : randomToken();
      const ciphertext = pending ?? await encrypt(secret, ENCRYPTION_KEY);
      if (source.github_hook_id !== null) {
        const github = await githubForSource(context, source);
        // Accept both secrets while GitHub's update is in flight. Reuse the same pending
        // secret on a retry if GitHub applied the update but the response was lost.
        await DB.prepare("UPDATE sources SET pending_webhook_secret_ciphertext = ? WHERE id = ?")
          .bind(ciphertext, id).run();
        await github.request(`${repoPath(source.owner, source.repo)}/hooks/${source.github_hook_id}/config`, {
          method: "PATCH", body: hookConfig(webhookUrl(baseUrl(context), source.hook_token), secret),
        }).catch(adminGitHubError);
      }
      await DB.prepare(`
        UPDATE sources SET webhook_secret_ciphertext = ?, pending_webhook_secret_ciphertext = NULL, updated_at = ? WHERE id = ?
      `)
        .bind(ciphertext, new Date().toISOString(), id).run();
      return { ...mapSource(await requireSource(DB, id), baseUrl(context)), webhook_secret: secret };
    });
    return context.json(result);
  });

  api.delete("/:id", async (context) => {
    const { DB } = context.env;
    const id = context.req.param("id");
    await usingHookOperation(DB, id, async () => {
      const source = await requireSource(DB, id);
      if (source.github_hook_id !== null) {
        try {
          const github = await githubForSource(context, source);
          await deleteHook(github, repoPath(source.owner, source.repo), source.github_hook_id, id);
        } catch {
          console.warn(JSON.stringify({ event: "github_hook_deletion_failed", source_id: id }));
        }
      }
      await DB.prepare("DELETE FROM sources WHERE id = ?").bind(id).run();
    });
    return context.body(null, 204);
  });

  return api;
}
