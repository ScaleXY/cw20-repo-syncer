import { useState } from "react";
import type { SourceDetail } from "../../shared/api";
import { DeliveryList } from "../components/DeliveryList";
import { IconActivity, IconCheck, IconExternal, IconKey, IconLink, IconPlus, IconSink, IconTrash } from "../components/icons";
import { AddSinkDialog, SinkTable } from "../components/sinks";
import { useToast } from "../components/toast";
import { Button, Card, ConfirmDialog, CopyField, EmptyState, ErrorNotice, Notice, RepoName, SkeletonRows, Toggle } from "../components/ui";
import { ApiRequestError, api, errorMessage } from "../lib/api";
import { githubUrl } from "../lib/format";
import { useDocumentTitle, useResource } from "../lib/hooks";
import { Link, useRouter } from "../lib/router";
import { NotFound } from "./NotFound";

type DialogState = "delete" | "rotate" | "add-sink" | null;

export function SourceDetailPage({ id }: { id: string }) {
  const toast = useToast();
  const { location, navigate } = useRouter();
  const justCreated = location.search.get("created") === "1";

  const source = useResource(() => api.sources.get(id), [id]);
  const sinks = useResource(() => api.sinks.list(id), [id], { pollMs: 30_000 });
  const deliveries = useResource(() => api.deliveries.list({ source_id: id, limit: 10 }), [id], { pollMs: 10_000 });
  const sources = useResource(() => api.sources.list(), []);
  const orgs = useResource(() => api.organizations.list(), []);

  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState<"install" | "enabled" | null>(null);

  useDocumentTitle(source.data?.full_name ?? "Source");

  if (source.error instanceof ApiRequestError && source.error.status === 404) return <NotFound what="source" />;

  const s = source.data;

  const set = (next: SourceDetail) => source.mutate(() => next);

  const install = async () => {
    if (!s) return;
    setBusy("install");
    try {
      set(await api.sources.installWebhook(s.id));
      toast.ok(s.github_hook_id ? "Webhook updated on GitHub" : "Webhook installed on GitHub");
    } catch (err) {
      toast.err(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const setEnabled = async (enabled: boolean) => {
    if (!s) return;
    setBusy("enabled");
    set({ ...s, enabled });
    try {
      const next = await api.sources.update(s.id, { enabled });
      source.mutate((cur) => (cur ? { ...cur, ...next } : cur));
    } catch (err) {
      set(s);
      toast.err(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to="/sources">Sources</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{s ? s.repo : "…"}</span>
      </nav>

      {source.error && <ErrorNotice error={source.error} onRetry={() => void source.reload()} />}

      {!s ? (
        source.loading && <SkeletonRows rows={4} />
      ) : (
        <>
          <header className="page-header">
            <div className="page-header-text">
              <h1 className="page-title">
                <RepoName fullName={s.full_name} />
              </h1>
              <p className="page-desc">
                Default branch <span className="mono">{s.default_branch}</span> · linked through <Link to="/organizations">{s.organization_login}</Link>
              </p>
            </div>
            <div className="page-actions">
              <Toggle label={s.enabled ? "Enabled" : "Disabled"} showLabel checked={s.enabled} busy={busy === "enabled"} onChange={(v) => void setEnabled(v)} />
              <a className="btn btn-secondary" href={githubUrl(s.full_name)} target="_blank" rel="noreferrer">
                <IconExternal />
                <span>GitHub</span>
              </a>
              <Button variant="ghost" icon={<IconTrash />} className="btn-danger-ghost" onClick={() => setDialog("delete")}>
                Delete
              </Button>
            </div>
          </header>

          {!s.enabled && <Notice tone="warn">This source is disabled. Webhooks are still accepted and logged, but nothing is propagated.</Notice>}

          {justCreated && !s.github_hook_id && (
            <Notice tone="info" icon={<IconLink />}>
              <strong>One more step:</strong> add the webhook below to{" "}
              <a href={`${githubUrl(s.full_name)}/settings/hooks/new`} target="_blank" rel="noreferrer">
                the repository's settings
              </a>
              , or install it with the organization token.
            </Notice>
          )}

          <Card
            title="Webhook"
            description="GitHub delivers push and release events here. Each request is verified against the secret."
            actions={
              <>
                <Button size="sm" icon={<IconKey size={14} />} onClick={() => setDialog("rotate")}>
                  Rotate secret
                </Button>
                <Button size="sm" variant={s.github_hook_id ? "secondary" : "primary"} busy={busy === "install"} onClick={() => void install()}>
                  {s.github_hook_id ? "Reinstall" : "Install on GitHub"}
                </Button>
              </>
            }
          >
            <div className="hook-status">
              {s.github_hook_id ? (
                <span className="hook-ok">
                  <IconCheck size={14} /> Installed on GitHub as hook <span className="mono">#{s.github_hook_id}</span>
                </span>
              ) : (
                <span className="hook-manual">Not installed by Repo Syncer. If you added it by hand, deliveries will still show up below.</span>
              )}
              <a className="plain-link small" href={`${githubUrl(s.full_name)}/settings/hooks`} target="_blank" rel="noreferrer">
                Hook settings on GitHub <IconExternal size={12} />
              </a>
            </div>
            <dl className="kv">
              <dt>Payload URL</dt>
              <dd>
                <CopyField label="Payload URL" value={s.webhook_url} />
              </dd>
              <dt>Secret</dt>
              <dd>
                <CopyField label="Secret" value={s.webhook_secret} secret />
              </dd>
              <dt>Content type</dt>
              <dd className="mono">application/json</dd>
              <dt>Events</dt>
              <dd>
                <span className="ref mono">push</span> <span className="ref mono">release</span>
              </dd>
            </dl>
          </Card>

          <Card
            title="Sinks"
            description="Forks that follow this repository."
            flush
            actions={
              <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setDialog("add-sink")} disabled={!orgs.data?.length}>
                Add sink
              </Button>
            }
          >
            {sinks.error && <ErrorNotice error={sinks.error} onRetry={() => void sinks.reload()} />}
            {sinks.loading ? (
              <SkeletonRows rows={2} />
            ) : !sinks.data ? null : !sinks.data.length ? (
              <EmptyState icon={<IconSink size={22} />} title="No sinks yet">
                Add a fork of <span className="mono">{s.full_name}</span> to start propagating.
              </EmptyState>
            ) : (
              <SinkTable
                sinks={sinks.data}
                sources={sources.data ?? [s]}
                hideSource
                onUpdated={(x) => sinks.mutate((l) => l?.map((y) => (y.id === x.id ? x : y)))}
                onRemoved={(rid) => sinks.mutate((l) => l?.filter((y) => y.id !== rid))}
                onChanged={() => {
                  void sinks.reload();
                  void deliveries.reload();
                }}
              />
            )}
          </Card>

          <Card
            title="Recent deliveries"
            flush
            actions={
              <Link to={`/activity?source=${s.id}`} className="plain-link small">
                All activity →
              </Link>
            }
          >
            {deliveries.error && <ErrorNotice error={deliveries.error} onRetry={() => void deliveries.reload()} />}
            {deliveries.loading ? (
              <SkeletonRows rows={3} />
            ) : !deliveries.data ? null : !deliveries.data.items.length ? (
              <EmptyState icon={<IconActivity size={22} />} title="Nothing received yet">
                Deliveries appear here as soon as GitHub sends one. Installing the webhook triggers a ping.
              </EmptyState>
            ) : (
              <DeliveryList deliveries={deliveries.data.items} hideSource onChanged={() => void deliveries.reload()} />
            )}
          </Card>

          {dialog === "add-sink" && (
            <AddSinkDialog
              sources={sources.data ?? [s]}
              organizations={orgs.data ?? []}
              sinks={sinks.data ?? []}
              fixedSourceId={s.id}
              onClose={() => setDialog(null)}
              onCreated={(sink) => {
                sinks.mutate((l) => [...(l ?? []), sink]);
                toast.ok(`Added ${sink.full_name}`);
              }}
            />
          )}

          {dialog === "rotate" && (
            <ConfirmDialog
              title="Rotate webhook secret?"
              confirmLabel="Rotate secret"
              tone="primary"
              onClose={() => setDialog(null)}
              onConfirm={async () => {
                set(await api.sources.rotateSecret(s.id));
                toast.ok("Secret rotated");
              }}
            >
              {s.github_hook_id ? (
                <p>A new secret is generated and the GitHub hook is updated with it. Deliveries signed with the old secret will be rejected.</p>
              ) : (
                <p>
                  A new secret is generated. Because this hook was set up by hand, you must paste the new secret into GitHub, or deliveries will be rejected.
                </p>
              )}
            </ConfirmDialog>
          )}

          {dialog === "delete" && (
            <ConfirmDialog
              title={`Delete ${s.full_name}?`}
              confirmLabel="Delete source"
              typeToConfirm={s.repo}
              onClose={() => setDialog(null)}
              onConfirm={async () => {
                await api.sources.remove(s.id);
                toast.ok(`Deleted ${s.full_name}`);
                navigate("/sources");
              }}
            >
              <p>
                This removes the source, its {sinks.data?.length ? `${sinks.data.length} sink${sinks.data.length === 1 ? "" : "s"}` : "sinks"} and all delivery history.
                {s.github_hook_id ? " The webhook is removed from GitHub too." : ""} The repositories themselves are not touched.
              </p>
            </ConfirmDialog>
          )}
        </>
      )}
    </>
  );
}
