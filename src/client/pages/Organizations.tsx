import { useId, useState } from "react";
import type { Organization } from "../../shared/api";
import { IconKey, IconOrg, IconPlus, IconSync, IconTrash } from "../components/icons";
import { useToast } from "../components/toast";
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  ErrorNotice,
  Field,
  FormError,
  IconButton,
  PageHeader,
  Pill,
  RelTime,
  SkeletonRows,
} from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { absoluteTime, daysUntil, githubUrl, plural } from "../lib/format";
import { useDocumentTitle, useResource } from "../lib/hooks";

type DialogState = { kind: "add" } | { kind: "rotate"; org: Organization } | { kind: "delete"; org: Organization } | null;

export function OrganizationsPage() {
  useDocumentTitle("Organizations");
  const toast = useToast();
  const orgs = useResource(() => api.organizations.list(), []);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [checking, setChecking] = useState<string | null>(null);

  const replace = (org: Organization) => orgs.mutate((list) => list?.map((o) => (o.id === org.id ? org : o)));

  const check = async (org: Organization) => {
    setChecking(org.id);
    try {
      const next = await api.organizations.check(org.id);
      replace(next);
      if (next.token_status === "ok") toast.ok(`Token for ${org.login} is valid`);
      else toast.err(`Token for ${org.login} was rejected by GitHub`);
    } catch (err) {
      toast.err(errorMessage(err));
    } finally {
      setChecking(null);
    }
  };

  const list = orgs.data ?? [];

  return (
    <>
      <PageHeader
        title="Organizations"
        description="GitHub accounts linked with a personal access token. Sources and sinks act through these tokens."
        actions={
          <Button variant="primary" icon={<IconPlus />} onClick={() => setDialog({ kind: "add" })}>
            Link organization
          </Button>
        }
      />

      {orgs.error && <ErrorNotice error={orgs.error} onRetry={() => void orgs.reload()} />}

      {!(orgs.error && !orgs.data) && (
      <Card flush>
        {orgs.loading ? (
          <SkeletonRows />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<IconOrg size={22} />}
            title="No organizations yet"
            action={
              <Button variant="primary" icon={<IconPlus />} onClick={() => setDialog({ kind: "add" })}>
                Link organization
              </Button>
            }
          >
            Link the GitHub organization that owns your source repository, and any organization that holds the forks you want to keep in sync.
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Organization</th>
                  <th>Token</th>
                  <th>Used by</th>
                  <th>Checked</th>
                  <th className="col-actions">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((org) => (
                  <tr key={org.id}>
                    <td>
                      <div className="org-cell">
                        {org.avatar_url ? (
                          <img className="avatar" src={org.avatar_url} alt="" width={28} height={28} loading="lazy" />
                        ) : (
                          <span className="avatar avatar-fallback" aria-hidden="true">
                            {org.login.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="stack-tight">
                          <a className="strong-link" href={githubUrl(org.login)} target="_blank" rel="noreferrer">
                            {org.login}
                          </a>
                          <span className="muted small">
                            {org.name !== org.login ? `${org.name} · ` : ""}
                            {org.account_type === "User" ? "User account" : "Organization"}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="token-cell">
                        <span className="mono token-hint" title="Last four characters of the token">
                          ••••{org.token_hint}
                        </span>
                        <TokenStatus org={org} />
                      </div>
                    </td>
                    <td className="muted">
                      {org.source_count || org.sink_count ? (
                        <>
                          {plural(org.source_count, "source")} · {plural(org.sink_count, "sink")}
                        </>
                      ) : (
                        "Unused"
                      )}
                    </td>
                    <td>
                      <RelTime iso={org.token_checked_at} className="muted" />
                    </td>
                    <td className="col-actions">
                      <div className="row-actions">
                        <IconButton label="Check token" busy={checking === org.id} onClick={() => void check(org)}>
                          <IconSync />
                        </IconButton>
                        <IconButton label="Replace token" onClick={() => setDialog({ kind: "rotate", org })}>
                          <IconKey />
                        </IconButton>
                        <IconButton label="Unlink organization" tone="danger" onClick={() => setDialog({ kind: "delete", org })}>
                          <IconTrash />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      )}

      {dialog?.kind === "add" && (
        <TokenDialog
          mode="add"
          onClose={() => setDialog(null)}
          onDone={(org) => {
            orgs.mutate((l) => [...(l ?? []), org].sort((a, b) => a.login.localeCompare(b.login)));
            toast.ok(`Linked ${org.login}`);
            void orgs.reload();
          }}
        />
      )}
      {dialog?.kind === "rotate" && (
        <TokenDialog
          mode="rotate"
          org={dialog.org}
          onClose={() => setDialog(null)}
          onDone={(org) => {
            replace(org);
            toast.ok(`Token replaced for ${org.login}`);
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title={`Unlink ${dialog.org.login}?`}
          confirmLabel="Unlink"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.organizations.remove(dialog.org.id);
            orgs.mutate((l) => l?.filter((o) => o.id !== dialog.org.id));
            toast.ok(`Unlinked ${dialog.org.login}`);
          }}
        >
          {dialog.org.source_count || dialog.org.sink_count ? (
            <p>
              This organization is still used by {plural(dialog.org.source_count, "source")} and {plural(dialog.org.sink_count, "sink")}. Remove those first.
            </p>
          ) : (
            <p>The stored token is deleted. Nothing changes on GitHub.</p>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

function TokenStatus({ org }: { org: Organization }) {
  const days = daysUntil(org.token_expires_at);
  return (
    <span className="token-status">
      {org.token_status === "ok" && <Pill tone="ok" dot>valid</Pill>}
      {org.token_status === "invalid" && <Pill tone="err" dot>rejected</Pill>}
      {org.token_status === "unknown" && <Pill tone="muted" dot>unchecked</Pill>}
      {days !== null &&
        (days < 0 ? (
          <Pill tone="err" title={absoluteTime(org.token_expires_at)}>
            expired
          </Pill>
        ) : days <= 14 ? (
          <Pill tone="warn" title={absoluteTime(org.token_expires_at)}>
            expires {days === 0 ? "today" : `in ${days}d`}
          </Pill>
        ) : (
          <span className="muted small" title={absoluteTime(org.token_expires_at)}>
            expires in {days}d
          </span>
        ))}
    </span>
  );
}

function normalizeLogin(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/.*$/, "");
}

function TokenDialog({ mode, org, onClose, onDone }: { mode: "add" | "rotate"; org?: Organization; onClose: () => void; onDone: (org: Organization) => void }) {
  const [login, setLogin] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const loginId = useId();
  const tokenId = useId();

  const cleanLogin = normalizeLogin(login);
  const loginError = mode === "add" && touched && !cleanLogin ? "Enter the organization's GitHub login." : null;
  const tokenError = touched && !token.trim() ? "Paste a personal access token." : null;

  const submit = async () => {
    setTouched(true);
    if ((mode === "add" && !cleanLogin) || !token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result =
        mode === "add"
          ? await api.organizations.create({ login: cleanLogin, token: token.trim() })
          : await api.organizations.rotate(org!.id, { token: token.trim() });
      onDone(result);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={mode === "add" ? "Link organization" : `Replace token for ${org?.login}`}
      description={mode === "add" ? "The token is checked against GitHub, then stored encrypted." : "The new token is checked before it replaces the current one."}
      onClose={onClose}
      onSubmit={() => void submit()}
      locked={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            {mode === "add" ? "Verify and link" : "Verify and replace"}
          </Button>
        </>
      }
    >
      {mode === "add" && (
        <Field label="Organization" htmlFor={loginId} error={loginError} hint={cleanLogin && cleanLogin !== login.trim() ? <>Will use <span className="mono">{cleanLogin}</span></> : "The login as it appears in github.com/<login>."}>
          <input
            id={loginId}
            className="input mono"
            placeholder="acme-inc"
            value={login}
            onChange={(e) => setLogin(e.currentTarget.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </Field>
      )}
      <Field label="Personal access token" htmlFor={tokenId} error={tokenError}>
        <input
          id={tokenId}
          className="input mono"
          type="password"
          placeholder="github_pat_…"
          value={token}
          onChange={(e) => setToken(e.currentTarget.value)}
          autoComplete="off"
          spellCheck={false}
          autoFocus={mode === "rotate"}
        />
      </Field>

      <details className="disclosure">
        <summary>Which permissions does the token need?</summary>
        <div className="disclosure-body">
          <p>
            <strong>Fine-grained token</strong> (recommended), with this organization as the resource owner and access to the source and sink repositories:
          </p>
          <ul className="perm-list">
            <li>
              <span>Contents</span>
              <span className="mono">Read and write</span>
            </li>
            <li>
              <span>Webhooks</span>
              <span className="mono">Read and write</span>
              <span className="muted small">sources only</span>
            </li>
            <li>
              <span>Workflows</span>
              <span className="mono">Read and write</span>
              <span className="muted small">if the source changes .github/workflows</span>
            </li>
            <li>
              <span>Metadata</span>
              <span className="mono">Read-only</span>
            </li>
          </ul>
          <p className="muted small">
            Classic token: <span className="mono">repo</span>, <span className="mono">admin:repo_hook</span>, and <span className="mono">workflow</span>.
          </p>
        </div>
      </details>

      {error && <FormError message={error} />}
    </Dialog>
  );
}
