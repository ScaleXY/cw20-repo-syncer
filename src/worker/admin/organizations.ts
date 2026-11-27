import { Hono } from "hono";
import { z } from "zod";
import type { RepoSummary } from "../../shared/api";
import type { AppContext } from "../access";
import { decrypt, encrypt } from "../crypto";
import { getOrganization, organizationsSql } from "../db";
import { conflict, isUniqueConstraint, notFound } from "../errors";
import { adminGitHubError, GitHub, GitHubError, githubRepo, validateAccount, type GithubFetch } from "../github";
import { mapOrganization, type OrganizationRow } from "../rows";
import { jsonInput, login, token } from "./input";

async function requireOrganization(db: D1Database, id: string) {
  const organization = await getOrganization(db, id);
  if (!organization) throw notFound("Organization");
  return organization;
}

export function organizationsApi(fetcher?: GithubFetch) {
  const api = new Hono<AppContext>();

  api.get("/", async (context) => {
    const { results } = await context.env.DB.prepare(`${organizationsSql} ORDER BY o.login`).all<OrganizationRow>();
    return context.json(results.map(mapOrganization));
  });

  api.post("/", async (context) => {
    const input = await jsonInput(context, z.object({ login, token }));
    const { DB, ENCRYPTION_KEY } = context.env;
    const exists = await DB.prepare("SELECT id FROM organizations WHERE login = ?").bind(input.login).first();
    if (exists) throw conflict("Organization is already linked");

    const account = await validateAccount(new GitHub(input.token, fetcher), input.login).catch(adminGitHubError);
    const ciphertext = await encrypt(input.token, ENCRYPTION_KEY);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      await DB.prepare(`
        INSERT INTO organizations
          (id, login, name, avatar_url, account_type, token_ciphertext, token_hint, token_status,
           token_expires_at, token_checked_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?)
      `).bind(id, account.login, account.name, account.avatarUrl, account.accountType, ciphertext,
        input.token.slice(-4), account.expiresAt, now, now, now).run();
    } catch (error) {
      if (isUniqueConstraint(error)) throw conflict("Organization is already linked");
      throw error;
    }
    return context.json(mapOrganization(await requireOrganization(DB, id)), 201);
  });

  api.patch("/:id", async (context) => {
    const input = await jsonInput(context, z.object({ token }));
    const { DB, ENCRYPTION_KEY } = context.env;
    const id = context.req.param("id");
    const organization = await requireOrganization(DB, id);
    const account = await validateAccount(new GitHub(input.token, fetcher), organization.login).catch(adminGitHubError);
    const ciphertext = await encrypt(input.token, ENCRYPTION_KEY);
    const now = new Date().toISOString();

    await DB.prepare(`
      UPDATE organizations SET name = ?, avatar_url = ?, account_type = ?, token_ciphertext = ?,
        token_hint = ?, token_status = 'ok', token_expires_at = ?, token_checked_at = ?, updated_at = ?
      WHERE id = ?
    `).bind(account.name, account.avatarUrl, account.accountType, ciphertext, input.token.slice(-4),
      account.expiresAt, now, now, id).run();
    return context.json(mapOrganization(await requireOrganization(DB, id)));
  });

  api.post("/:id/check", async (context) => {
    const { DB, ENCRYPTION_KEY } = context.env;
    const id = context.req.param("id");
    const organization = await requireOrganization(DB, id);
    const plaintext = await decrypt(organization.token_ciphertext, ENCRYPTION_KEY);
    const github = new GitHub(plaintext, fetcher);
    const now = new Date().toISOString();

    try {
      const account = await validateAccount(github, organization.login);
      await DB.prepare(`
        UPDATE organizations SET name = ?, avatar_url = ?, account_type = ?, token_status = 'ok',
          token_expires_at = ?, token_checked_at = ?, updated_at = ? WHERE id = ? AND token_ciphertext = ?
      `).bind(account.name, account.avatarUrl, account.accountType, account.expiresAt, now, now, id,
        organization.token_ciphertext).run();
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      const status = error.status === 401 ? "invalid" : "unknown";
      console.log(JSON.stringify({ event: "organization_check", organization_id: id, token_status: status, github_status: error.status }));
      await DB.prepare(`
        UPDATE organizations SET token_status = ?, token_checked_at = ?, updated_at = ?
        WHERE id = ? AND token_ciphertext = ?
      `).bind(status, now, now, id, organization.token_ciphertext).run();
    }
    return context.json(mapOrganization(await requireOrganization(DB, id)));
  });

  api.delete("/:id", async (context) => {
    const { DB } = context.env;
    const id = context.req.param("id");
    const deleted = await DB.prepare(`
      DELETE FROM organizations WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM sources WHERE organization_id = ?)
        AND NOT EXISTS (SELECT 1 FROM sinks WHERE organization_id = ?)
      RETURNING id
    `).bind(id, id, id).first<{ id: string }>();
    if (!deleted) {
      await requireOrganization(DB, id);
      throw conflict("Organization is still referenced by a source or sink");
    }
    return context.body(null, 204);
  });

  api.get("/:id/repos", async (context) => {
    const { DB, ENCRYPTION_KEY } = context.env;
    const organization = await requireOrganization(DB, context.req.param("id"));
    const plaintext = await decrypt(organization.token_ciphertext, ENCRYPTION_KEY);
    const github = new GitHub(plaintext, fetcher);
    const filter = (context.req.query("q") ?? "").toLowerCase();
    const owner = organization.login.toLowerCase();
    const isOrg = organization.account_type === "Organization";
    const path = isOrg ? `/orgs/${encodeURIComponent(organization.login)}/repos` : "/user/repos";
    const repos: RepoSummary[] = [];

    for (let page = 1; page <= 5; page++) {
      const query = new URLSearchParams({ per_page: "100", page: String(page) });
      if (!isOrg) query.set("affiliation", "owner");
      const { data } = await github.request(`${path}?${query}`, { schema: z.array(githubRepo) }).catch(adminGitHubError);
      for (const { owner: repoOwner, ...repo } of data) {
        if (repoOwner.login.toLowerCase() === owner && repo.name.toLowerCase().includes(filter)) {
          repos.push({ ...repo, owner: repoOwner.login });
        }
      }
      if (data.length < 100) break;
    }

    repos.sort((left, right) => left.name.localeCompare(right.name, "en", { sensitivity: "base" }));
    return context.json(repos);
  });

  return api;
}
