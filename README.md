# Repo Syncer

Repo Syncer syncs GitHub fork branches after upstream pushes and mirrors published releases at the same commit. The React admin UI manages GitHub accounts, webhook sources, fork sinks, and delivery history.

A Cloudflare Worker verifies GitHub webhook signatures and saves deliveries and jobs in D1. Cloudflare Queues dispatches the jobs and retries transient failures. D1 stores PATs and webhook secrets encrypted with AES-GCM. The Worker serves the SPA through Cloudflare Static Assets, and a cron every 15 minutes re-sends any jobs whose queue dispatch failed and prunes history older than 30 days (configurable via `HISTORY_RETENTION_DAYS`). Release assets are outside the scope of mirroring.

## GitHub credentials

Link each source and sink owner with a PAT that can access its repositories. For fine-grained PATs, grant **Metadata** read, **Contents** read/write for fork sync and release creation, **Webhooks** read/write on sources managed by Repo Syncer, and **Workflows** read/write on sinks if upstream changes ever touch `.github/workflows` (GitHub refuses to sync those commits otherwise). For classic PATs, use `repo`, `admin:repo_hook`, and `workflow`. Confirm any required organization approval or SSO authorization. The **Link organization** dialog can open GitHub's new-token page with the name, owner, expiry and the exact permissions pre-filled (based on whether the organization holds sources, sinks, or both); you only pick the repositories there.

## Local development

Use Node 24. Copy `.dev.vars.example` to `.dev.vars` and set `ENCRYPTION_KEY` using the output of `openssl rand -base64 32`. With `ACCESS_DEV_BYPASS=true`, loopback requests use the local admin identity.

```sh
npm install
npm run db:migrate:local
npm run dev
```

Use `npm run typecheck`, `npm test`, and `npm run build` to verify changes. Local webhook requests still require a valid signature. To receive GitHub webhooks during development, use an HTTPS hostname reachable from GitHub and set `PUBLIC_BASE_URL` accordingly.

## Deployment

1. Run `npx wrangler d1 create repo-syncer` and put the returned database ID in `wrangler.jsonc`.
2. Run `npx wrangler queues create repo-syncer-jobs` and `npx wrangler queues create repo-syncer-jobs-dlq`.
3. Configure Access for the intended custom hostname as described below and set `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and optionally `PUBLIC_BASE_URL` in `wrangler.jsonc`.
4. Run `npx wrangler secret put ENCRYPTION_KEY` and provide a base64-encoded 32-byte key. Keep this key for the lifetime of stored credentials.
5. Run `npm run db:migrate:remote`, then `npm run deploy`. Attach the intended hostname as a Worker Custom Domain. The public `workers.dev` and preview URLs are disabled in the Worker configuration.

## Cloudflare Access

Create two self-hosted applications in Zero Trust under **Access controls → Applications**.

- Protect the entire Worker hostname with an **Allow** policy for your admins. Set `ACCESS_AUD` to this application's **Application Audience (AUD) Tag** under **Additional settings**.
- On the same hostname, create a more specific application scoped to `/webhooks` with a **Bypass** policy whose **Include** rule is **Everyone**. GitHub requests under this path are authenticated by their HMAC signature in the Worker.

Set `ACCESS_TEAM_DOMAIN` to the HTTPS team domain configured in Zero Trust, such as `https://<team>.cloudflareaccess.com`. Use the [Access application path guide](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) and [JWT validation guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) for the dashboard details.
