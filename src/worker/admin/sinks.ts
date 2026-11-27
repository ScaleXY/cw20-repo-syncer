import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../access";
import { decrypt } from "../crypto";
import { dispatchPending, getDelivery, getOrganization, getSink, getSource, insertDelivery, sinksSql } from "../db";
import { conflict, isUniqueConstraint, notFound, validationError } from "../errors";
import { adminGitHubError, GitHub, githubRepoDetail, repoPath, type GithubFetch } from "../github";
import { mapSink, type SinkRow } from "../rows";
import { branchName, branches, jsonInput, parseInput, repoName, uuid } from "./input";

async function requireSink(db: D1Database, id: string) {
  const sink = await getSink(db, id);
  if (!sink) throw notFound("Sink");
  return sink;
}

export function sinksApi(fetcher?: GithubFetch) {
  const api = new Hono<AppContext>();

  api.get("/", async (context) => {
    const source = parseInput(uuid.optional(), context.req.query("source_id"));
    const { results } = await context.env.DB.prepare(`
      ${sinksSql} WHERE (? IS NULL OR k.source_id = ?) ORDER BY k.owner, k.repo
    `).bind(source ?? null, source ?? null).all<SinkRow>();
    return context.json(results.map(mapSink));
  });

  api.post("/", async (context) => {
    const input = await jsonInput(context, z.object({
      source_id: uuid, organization_id: uuid, repo: repoName, branches: branches.default([]),
      sync_on_push: z.boolean().default(true), mirror_releases: z.boolean().default(true),
    }));
    const { DB, ENCRYPTION_KEY } = context.env;
    const source = await getSource(DB, input.source_id);
    if (!source) throw notFound("Source");
    const organization = await getOrganization(DB, input.organization_id);
    if (!organization) throw notFound("Organization");

    const github = new GitHub(await decrypt(organization.token_ciphertext, ENCRYPTION_KEY), fetcher);
    const { data: repo } = await github.request(repoPath(organization.login, input.repo), { schema: githubRepoDetail })
      .catch(adminGitHubError);
    const sourceName = `${source.owner}/${source.repo}`;
    if (!repo.fork || repo.parent?.full_name.toLowerCase() !== sourceName.toLowerCase()) {
      throw validationError(`${repo.full_name} must be a direct fork of ${sourceName}`);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      await DB.prepare(`
        INSERT INTO sinks
          (id, source_id, organization_id, owner, repo, branches, sync_on_push, mirror_releases, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, source.id, organization.id, repo.owner.login, repo.name, JSON.stringify(input.branches),
        Number(input.sync_on_push), Number(input.mirror_releases), now, now).run();
    } catch (error) {
      if (isUniqueConstraint(error)) throw conflict("Sink repository is already registered");
      if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
        if (!(await getSource(DB, source.id))) throw notFound("Source");
        if (!(await getOrganization(DB, organization.id))) throw notFound("Organization");
      }
      throw error;
    }
    return context.json(mapSink(await requireSink(DB, id)), 201);
  });

  api.patch("/:id", async (context) => {
    const input = await jsonInput(context, z.object({
      branches: branches.optional(), sync_on_push: z.boolean().optional(),
      mirror_releases: z.boolean().optional(), enabled: z.boolean().optional(),
    }));
    const { DB } = context.env;
    const id = context.req.param("id");
    const flag = (value?: boolean) => value === undefined ? null : Number(value);
    if (Object.values(input).some((value) => value !== undefined)) {
      await DB.prepare(`
        UPDATE sinks SET branches = COALESCE(?, branches), sync_on_push = COALESCE(?, sync_on_push),
          mirror_releases = COALESCE(?, mirror_releases), enabled = COALESCE(?, enabled),
          updated_at = ? WHERE id = ?
      `).bind(input.branches === undefined ? null : JSON.stringify(input.branches), flag(input.sync_on_push),
        flag(input.mirror_releases), flag(input.enabled), new Date().toISOString(), id).run();
    }
    return context.json(mapSink(await requireSink(DB, id)));
  });

  api.delete("/:id", async (context) => {
    const result = await context.env.DB.prepare("DELETE FROM sinks WHERE id = ?")
      .bind(context.req.param("id")).run();
    if (!result.meta.changes) throw notFound("Sink");
    return context.body(null, 204);
  });

  api.post("/:id/sync", async (context) => {
    const { env } = context;
    const { branch } = await jsonInput(context, z.object({
      branch: branchName.refine((value) => value !== "*", "Enter a specific branch").optional(),
    }), true);
    const sink = await requireSink(env.DB, context.req.param("id"));
    const source = await getSource(env.DB, sink.source_id);
    if (!source) throw notFound("Source");
    const target = branch ?? source.default_branch;
    const actor = context.get("email");
    const id = crypto.randomUUID();

    await insertDelivery(env.DB, {
      id, sourceId: source.id, githubDeliveryId: null, event: "manual", action: null,
      ref: `refs/heads/${target}`, sha: null, tag: null, actor, summary: `manual sync of ${target} by ${actor}`,
      status: "dispatched", ignoredReason: null, receivedAt: new Date().toISOString(),
    }, [{ sinkId: sink.id, kind: "sync", branch: target }]);

    await dispatchPending(env, id);
    const delivery = await getDelivery(env.DB, id);
    if (!delivery) throw notFound("Delivery");
    return context.json(delivery, 202);
  });

  return api;
}
