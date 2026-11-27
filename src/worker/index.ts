import { Hono } from "hono";
import { verifyAccess, type AccessKeys, type AppContext } from "./access";
import { activityApi } from "./admin/activity";
import { organizationsApi } from "./admin/organizations";
import { sinksApi } from "./admin/sinks";
import { sourcesApi } from "./admin/sources";
import { dispatchPending } from "./db";
import type { JobMessage, WorkerEnv } from "./env";
import { HttpError, notFound } from "./errors";
import type { GithubFetch } from "./github";
import { consumeJobs, failAbandonedJobs } from "./jobs";
import { receiveWebhook } from "./webhook";

export function createApp(options: { githubFetch?: GithubFetch; accessKeys?: AccessKeys } = {}) {
  const app = new Hono<AppContext>();
  const api = new Hono<AppContext>();
  api.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    await next();
  });
  api.use("*", verifyAccess(options.accessKeys));
  api.get("/me", (context) => context.json({ email: context.get("email") }));
  api.route("/organizations", organizationsApi(options.githubFetch));
  api.route("/sources", sourcesApi(options.githubFetch));
  api.route("/sinks", sinksApi(options.githubFetch));
  api.route("/", activityApi());
  api.all("*", () => { throw notFound("API route"); });
  app.route("/api", api);
  app.post("/webhooks/:hookToken", receiveWebhook);
  app.notFound((context) => context.json(notFound("Route").toJSON(), 404));
  app.onError((error, context) => {
    if (error instanceof HttpError) return context.json(error.toJSON(), error.status);
    console.error(JSON.stringify({ event: "request_failed", method: context.req.method, error_type: error.name }));
    return context.json(new HttpError(500, "internal_error", "Internal server error").toJSON(), 500);
  });
  return app;
}

export async function pruneHistory(env: WorkerEnv, scheduledTime: number): Promise<void> {
  const configured = Number(env.HISTORY_RETENTION_DAYS);
  const days = Number.isSafeInteger(configured) && configured > 0 && configured < 100_000 ? configured : 30;
  const before = new Date(scheduledTime - days * 86_400_000).toISOString();
  await env.DB.prepare("DELETE FROM deliveries WHERE received_at < ?").bind(before).run();
  await failAbandonedJobs(env.DB, scheduledTime);
  await dispatchPending(env);
}

const app = createApp();

export default {
  fetch: (request, env, context) => app.fetch(request, env, context),
  queue: (batch, env) => consumeJobs(batch, env),
  scheduled: (controller, env) => pruneHistory(env, controller.scheduledTime),
} satisfies ExportedHandler<WorkerEnv, JobMessage>;
