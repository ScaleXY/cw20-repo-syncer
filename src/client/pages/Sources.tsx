import { useId, useMemo, useState } from "react";
import type { Organization, Source, SourceDetail } from "../../shared/api";
import { IconPlus, IconSource } from "../components/icons";
import { RepoPicker } from "../components/RepoPicker";
import { useToast } from "../components/toast";
import { Button, Card, Checkbox, Dialog, EmptyState, ErrorNotice, Field, FormError, PageHeader, Pill, RelTime, RepoName, SkeletonRows, Toggle, cx } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { plural } from "../lib/format";
import { useDocumentTitle, useResource } from "../lib/hooks";
import { Link, useRouter } from "../lib/router";

export function SourcesPage() {
  useDocumentTitle("Sources");
  const toast = useToast();
  const { navigate } = useRouter();
  const sources = useResource(() => api.sources.list(), [], { pollMs: 30_000 });
  const orgs = useResource(() => api.organizations.list(), []);
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const list = sources.data ?? [];
  const orgList = orgs.data ?? [];
  const hasOrgs = orgList.length > 0;

  const setEnabled = async (source: Source, enabled: boolean) => {
    setPending(source.id);
    sources.mutate((l) => l?.map((s) => (s.id === source.id ? { ...s, enabled } : s)));
    try {
      const next = await api.sources.update(source.id, { enabled });
      sources.mutate((l) => l?.map((s) => (s.id === next.id ? next : s)));
    } catch (err) {
      sources.mutate((l) => l?.map((s) => (s.id === source.id ? source : s)));
      toast.err(errorMessage(err));
    } finally {
      setPending(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Sources"
        description="Repositories whose pushes and releases are propagated. Each one gets its own webhook endpoint."
        actions={
          <Button variant="primary" icon={<IconPlus />} onClick={() => setAdding(true)} disabled={!hasOrgs} title={hasOrgs ? undefined : "Link an organization first"}>
            Add source
          </Button>
        }
      />

      {sources.error && <ErrorNotice error={sources.error} onRetry={() => void sources.reload()} />}

      {!(sources.error && !sources.data) && (
      <Card flush>
        {sources.loading ? (
          <SkeletonRows />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<IconSource size={22} />}
            title="No sources yet"
            action={
              hasOrgs ? (
                <Button variant="primary" icon={<IconPlus />} onClick={() => setAdding(true)}>
                  Add source
                </Button>
              ) : (
                <Link to="/organizations" className="btn btn-secondary">
                  <span>Link an organization first</span>
                </Link>
              )
            }
          >
            Pick the repository you want to propagate from. Its webhook is installed for you, or you can add it by hand.
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Repository</th>
                  <th>Webhook</th>
                  <th>Sinks</th>
                  <th>Last delivery</th>
                  <th className="col-toggle">Enabled</th>
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.id} className={cx("is-clickable", !s.enabled && "is-disabled")} onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a,button,input,select")) return;
                    navigate(`/sources/${s.id}`);
                  }}>
                    <td>
                      <div className="stack-tight">
                        <Link to={`/sources/${s.id}`} className="repo-link strong">
                          <RepoName fullName={s.full_name} />
                        </Link>
                        <span className="muted small">
                          <span className="mono">{s.default_branch}</span> · via {s.organization_login}
                        </span>
                      </div>
                    </td>
                    <td>{s.github_hook_id ? <Pill tone="ok" dot>installed</Pill> : <Pill tone="warn" dot>manual</Pill>}</td>
                    <td>
                      {s.sink_count ? (
                        <Link to={`/sinks?source=${s.id}`} className="plain-link">
                          {plural(s.sink_count, "sink")}
                        </Link>
                      ) : (
                        <span className="muted">None</span>
                      )}
                    </td>
                    <td>
                      <RelTime iso={s.last_delivery_at} className="muted" />
                    </td>
                    <td className="col-toggle">
                      <Toggle label="Enabled" checked={s.enabled} busy={pending === s.id} onChange={(v) => void setEnabled(s, v)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      )}

      {adding && (
        <AddSourceDialog
          organizations={orgList}
          sources={list}
          onClose={() => setAdding(false)}
          onCreated={(s) => {
            toast.ok(s.github_hook_id ? `Added ${s.full_name} and installed its webhook` : `Added ${s.full_name}`);
            navigate(`/sources/${s.id}?created=1`);
          }}
        />
      )}
    </>
  );
}

function AddSourceDialog({ organizations, sources, onClose, onCreated }: { organizations: Organization[]; sources: Source[]; onClose: () => void; onCreated: (s: SourceDetail) => void }) {
  const [orgId, setOrgId] = useState(organizations[0]?.id ?? "");
  const [repo, setRepo] = useState("");
  const [install, setInstall] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const orgSelectId = useId();
  const repoId = useId();
  const org = organizations.find((o) => o.id === orgId);
  const taken = useMemo(() => new Set(sources.map((s) => s.full_name.toLowerCase())), [sources]);

  const submit = async () => {
    setTouched(true);
    if (!orgId || !repo) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.sources.create({ organization_id: orgId, repo, install_webhook: install }));
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Add source"
      description="Pushes and published releases on this repository will be propagated to its sinks."
      width="lg"
      onClose={onClose}
      onSubmit={() => void submit()}
      locked={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!repo}>
            Add source
          </Button>
        </>
      }
    >
      <Field label="Organization" htmlFor={orgSelectId}>
        <select
          id={orgSelectId}
          className="input"
          value={orgId}
          onChange={(e) => {
            setOrgId(e.currentTarget.value);
            setRepo("");
          }}
        >
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.login}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Repository"
        htmlFor={repoId}
        error={touched && !repo ? "Pick a repository." : null}
        hint={repo && org ? <>Selected <RepoName fullName={`${org.login}/${repo}`} /></> : undefined}
      >
        <RepoPicker organizationId={orgId || null} value={repo} onChange={(name) => setRepo(name)} mode="source" taken={taken} inputId={repoId} />
      </Field>
      <Checkbox
        checked={install}
        onChange={setInstall}
        label="Install the webhook on GitHub"
        hint="Uses the organization's token to subscribe to push and release events. Turn off to configure the hook yourself."
      />
      {error && <FormError message={error} />}
    </Dialog>
  );
}
