import { useId, useMemo, useState } from "react";
import type { Organization, Sink, Source } from "../../shared/api";
import { api, errorMessage } from "../lib/api";
import { githubUrl } from "../lib/format";
import { Link } from "../lib/router";
import { BranchInput } from "./BranchInput";
import { IconArrowRight, IconExternal, IconPencil, IconSync, IconTag, IconTrash } from "./icons";
import { RepoPicker } from "./RepoPicker";
import { useToast } from "./toast";
import { Button, Checkbox, ConfirmDialog, Dialog, Field, FormError, IconButton, RelTime, RepoName, StatusDot, Toggle, cx } from "./ui";

export function branchSummary(branches: string[], defaultBranch: string | null | undefined) {
  if (branches.includes("*")) return <span className="muted">every branch</span>;
  if (!branches.length)
    return (
      <span className="branch-default">
        <span className="ref mono">{defaultBranch ?? "default"}</span>
        <span className="muted small">default</span>
      </span>
    );
  return (
    <span className="ref-list">
      {branches.slice(0, 3).map((b) => (
        <span key={b} className="ref mono">
          {b}
        </span>
      ))}
      {branches.length > 3 && <span className="muted small">+{branches.length - 3}</span>}
    </span>
  );
}

const NO_BRANCHES = "Add at least one branch, or choose “Default branch”.";

type SinkDialogState = { kind: "edit"; sink: Sink } | { kind: "delete"; sink: Sink } | { kind: "sync"; sink: Sink } | null;

interface SinkTableProps {
  sinks: Sink[];
  sources: Source[];
  hideSource?: boolean;
  /** Replace one sink locally (optimistic updates / responses). */
  onUpdated: (sink: Sink) => void;
  onRemoved: (id: string) => void;
  /** Something server-side changed (e.g. a sync was queued). */
  onChanged?: () => void;
}

export function SinkTable({ sinks, sources, hideSource, onUpdated, onRemoved, onChanged }: SinkTableProps) {
  const toast = useToast();
  const [dialog, setDialog] = useState<SinkDialogState>(null);
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const sourceById = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);

  const patch = async (sink: Sink, field: "sync_on_push" | "mirror_releases" | "enabled", value: boolean) => {
    const key = `${sink.id}:${field}`;
    setPending((p) => new Set(p).add(key));
    onUpdated({ ...sink, [field]: value });
    try {
      onUpdated(await api.sinks.update(sink.id, { [field]: value }));
    } catch (err) {
      onUpdated(sink);
      toast.err(errorMessage(err));
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(key);
        return n;
      });
    }
  };

  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Sink</th>
              {!hideSource && <th>Source</th>}
              <th>Branches</th>
              <th className="col-toggle">On push</th>
              <th className="col-toggle">Releases</th>
              <th className="col-toggle">Enabled</th>
              <th>Last job</th>
              <th className="col-actions">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sinks.map((sink) => {
              const source = sourceById.get(sink.source_id);
              return (
                <tr key={sink.id} className={cx(!sink.enabled && "is-disabled")}>
                  <td>
                    <div className="stack-tight">
                      <a className="repo-link" href={githubUrl(sink.full_name)} target="_blank" rel="noreferrer">
                        <RepoName fullName={sink.full_name} />
                        <IconExternal size={12} className="link-ext" />
                      </a>
                      {sink.organization_login !== sink.owner && <span className="muted small">via {sink.organization_login}</span>}
                    </div>
                  </td>
                  {!hideSource && (
                    <td>
                      <Link to={`/sources/${sink.source_id}`} className="source-ref">
                        <IconArrowRight size={12} className="source-ref-arrow" />
                        <RepoName fullName={sink.source_full_name} />
                      </Link>
                    </td>
                  )}
                  <td>{branchSummary(sink.branches, source?.default_branch)}</td>
                  <td className="col-toggle">
                    <Toggle label="Fork sync on push" checked={sink.sync_on_push} busy={pending.has(`${sink.id}:sync_on_push`)} onChange={(v) => void patch(sink, "sync_on_push", v)} />
                  </td>
                  <td className="col-toggle">
                    <Toggle label="Mirror releases" checked={sink.mirror_releases} busy={pending.has(`${sink.id}:mirror_releases`)} onChange={(v) => void patch(sink, "mirror_releases", v)} />
                  </td>
                  <td className="col-toggle">
                    <Toggle label="Enabled" checked={sink.enabled} busy={pending.has(`${sink.id}:enabled`)} onChange={(v) => void patch(sink, "enabled", v)} />
                  </td>
                  <td>
                    {sink.last_job_status ? (
                      <span className="last-job">
                        <StatusDot status={sink.last_job_status} />
                        <span className="last-job-status">{sink.last_job_status}</span>
                        <RelTime iso={sink.last_job_at} className="muted" />
                      </span>
                    ) : (
                      <span className="muted">No jobs yet</span>
                    )}
                  </td>
                  <td className="col-actions">
                    <div className="row-actions">
                      <IconButton label="Sync now" onClick={() => setDialog({ kind: "sync", sink })} disabled={!sink.enabled}>
                        <IconSync />
                      </IconButton>
                      <IconButton label="Edit sink" onClick={() => setDialog({ kind: "edit", sink })}>
                        <IconPencil />
                      </IconButton>
                      <IconButton label="Remove sink" tone="danger" onClick={() => setDialog({ kind: "delete", sink })}>
                        <IconTrash />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {dialog?.kind === "edit" && (
        <EditSinkDialog
          sink={dialog.sink}
          defaultBranch={sourceById.get(dialog.sink.source_id)?.default_branch ?? null}
          onClose={() => setDialog(null)}
          onSaved={(s) => {
            onUpdated(s);
            toast.ok(`Saved ${s.full_name}`);
          }}
        />
      )}
      {dialog?.kind === "sync" && (
        <SyncNowDialog
          sink={dialog.sink}
          defaultBranch={sourceById.get(dialog.sink.source_id)?.default_branch ?? null}
          onClose={() => setDialog(null)}
          onQueued={(branch) => {
            toast.ok(`Sync of ${branch} queued for ${dialog.sink.full_name}`);
            onChanged?.();
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title={`Remove ${dialog.sink.full_name}?`}
          confirmLabel="Remove sink"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.sinks.remove(dialog.sink.id);
            onRemoved(dialog.sink.id);
            toast.ok(`Removed ${dialog.sink.full_name}`);
          }}
        >
          <p>It stops receiving syncs and releases from {dialog.sink.source_full_name}. The repository on GitHub is not touched, and its job history is deleted.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function EditSinkDialog({ sink, defaultBranch, onClose, onSaved }: { sink: Sink; defaultBranch: string | null; onClose: () => void; onSaved: (s: Sink) => void }) {
  const [branches, setBranches] = useState<string[]>(sink.branches);
  const [syncOnPush, setSyncOnPush] = useState(sink.sync_on_push);
  const [mirrorReleases, setMirrorReleases] = useState(sink.mirror_releases);
  const [branchesIncomplete, setBranchesIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (syncOnPush && branchesIncomplete) {
      setError(NO_BRANCHES);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.sinks.update(sink.id, { branches, sync_on_push: syncOnPush, mirror_releases: mirrorReleases }));
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Edit sink"
      description={<RepoName fullName={sink.full_name} />}
      onClose={onClose}
      onSubmit={() => void submit()}
      locked={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <SinkBehaviourFields
        branches={branches}
        setBranches={setBranches}
        defaultBranch={defaultBranch}
        syncOnPush={syncOnPush}
        setSyncOnPush={setSyncOnPush}
        mirrorReleases={mirrorReleases}
        setMirrorReleases={setMirrorReleases}
        setBranchesIncomplete={setBranchesIncomplete}
      />
      {error && <FormError message={error} />}
    </Dialog>
  );
}

function SinkBehaviourFields(props: {
  branches: string[];
  setBranches: (b: string[]) => void;
  defaultBranch: string | null;
  syncOnPush: boolean;
  setSyncOnPush: (v: boolean) => void;
  mirrorReleases: boolean;
  setMirrorReleases: (v: boolean) => void;
  setBranchesIncomplete: (v: boolean) => void;
}) {
  return (
    <>
      <fieldset className="fieldset">
        <legend className="field-label">Propagate</legend>
        <Checkbox
          checked={props.syncOnPush}
          onChange={props.setSyncOnPush}
          label={
            <>
              <IconSync size={14} /> Fork sync on push
            </>
          }
          hint="Runs GitHub's “Sync fork” on the matching branch."
        />
        <Checkbox
          checked={props.mirrorReleases}
          onChange={props.setMirrorReleases}
          label={
            <>
              <IconTag size={14} /> Mirror releases
            </>
          }
          hint="Creates the same tag at the same commit, then a release with the same notes."
        />
      </fieldset>
      {props.syncOnPush && (
        <fieldset className="fieldset">
          <legend className="field-label">Branches to sync</legend>
          <BranchInput value={props.branches} onChange={props.setBranches} defaultBranch={props.defaultBranch} onIncompleteChange={props.setBranchesIncomplete} />
        </fieldset>
      )}
    </>
  );
}

function SyncNowDialog({ sink, defaultBranch, onClose, onQueued }: { sink: Sink; defaultBranch: string | null; onClose: () => void; onQueued: (branch: string) => void }) {
  const suggestions = sink.branches.filter((b) => b !== "*");
  const [branch, setBranch] = useState(defaultBranch ?? suggestions[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const listId = useId();

  const submit = async () => {
    const b = branch.trim();
    setBusy(true);
    setError(null);
    try {
      await api.sinks.sync(sink.id, b ? { branch: b } : {});
      onQueued(b || defaultBranch || "default branch");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Sync now"
      width="sm"
      description={
        <>
          Fork-sync <RepoName fullName={sink.full_name} /> with <RepoName fullName={sink.source_full_name} />.
        </>
      }
      onClose={onClose}
      onSubmit={() => void submit()}
      locked={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={<IconSync />} busy={busy}>
            Queue sync
          </Button>
        </>
      }
    >
      <Field label="Branch" htmlFor={inputId} hint="Leave empty for the source's default branch.">
        <input id={inputId} className="input mono" list={listId} value={branch} onChange={(e) => setBranch(e.currentTarget.value)} autoComplete="off" spellCheck={false} autoFocus />
        <datalist id={listId}>
          {defaultBranch && <option value={defaultBranch} />}
          {suggestions
            .filter((b) => b !== defaultBranch)
            .map((b) => (
              <option key={b} value={b} />
            ))}
        </datalist>
      </Field>
      {error && <FormError message={error} />}
    </Dialog>
  );
}

interface AddSinkDialogProps {
  sources: Source[];
  organizations: Organization[];
  /** Existing sinks, to flag repos that are already configured. */
  sinks: Sink[];
  fixedSourceId?: string;
  onClose: () => void;
  onCreated: (sink: Sink) => void;
}

export function AddSinkDialog({ sources, organizations, sinks, fixedSourceId, onClose, onCreated }: AddSinkDialogProps) {
  const [sourceId, setSourceId] = useState(fixedSourceId ?? sources[0]?.id ?? "");
  const source = sources.find((s) => s.id === sourceId) ?? null;
  const [orgId, setOrgId] = useState(source?.organization_id ?? organizations[0]?.id ?? "");
  const [repo, setRepo] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [syncOnPush, setSyncOnPush] = useState(true);
  const [mirrorReleases, setMirrorReleases] = useState(true);
  const [branchesIncomplete, setBranchesIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const sourceSelectId = useId();
  const orgSelectId = useId();
  const repoId = useId();

  const taken = useMemo(() => {
    const set = new Set(sinks.map((s) => s.full_name.toLowerCase()));
    for (const s of sources) set.add(s.full_name.toLowerCase());
    return set;
  }, [sinks, sources]);

  const org = organizations.find((o) => o.id === orgId);

  const submit = async () => {
    setTouched(true);
    if (!source || !orgId || !repo) return;
    if (syncOnPush && branchesIncomplete) {
      setError(NO_BRANCHES);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const sink = await api.sinks.create({
        source_id: source.id,
        organization_id: orgId,
        repo,
        branches,
        sync_on_push: syncOnPush,
        mirror_releases: mirrorReleases,
      });
      onCreated(sink);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Add sink"
      description="A sink is a fork of the source. It receives fork syncs and mirrored releases."
      width="lg"
      onClose={onClose}
      onSubmit={() => void submit()}
      locked={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!source || !repo}>
            Add sink
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Source" htmlFor={sourceSelectId}>
          {fixedSourceId && source ? (
            <div className="static-value">
              <RepoName fullName={source.full_name} />
            </div>
          ) : (
            <select
              id={sourceSelectId}
              className="input"
              value={sourceId}
              onChange={(e) => {
                const next = sources.find((s) => s.id === e.currentTarget.value);
                setSourceId(e.currentTarget.value);
                if (next) setOrgId(next.organization_id);
                setRepo("");
              }}
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Fork lives in" htmlFor={orgSelectId} hint="Its token is used to sync and release on the fork.">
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
      </div>

      <Field
        label="Fork repository"
        htmlFor={repoId}
        error={touched && !repo ? "Pick the fork to keep in sync." : null}
        hint={repo && org ? <>Selected <RepoName fullName={`${org.login}/${repo}`} /></> : source ? <>Must be a direct fork of <span className="mono">{source.full_name}</span>.</> : undefined}
      >
        <RepoPicker organizationId={orgId || null} value={repo} onChange={(name) => setRepo(name)} mode="sink" taken={taken} inputId={repoId} />
      </Field>

      <SinkBehaviourFields
        branches={branches}
        setBranches={setBranches}
        defaultBranch={source?.default_branch ?? null}
        syncOnPush={syncOnPush}
        setSyncOnPush={setSyncOnPush}
        mirrorReleases={mirrorReleases}
        setMirrorReleases={setMirrorReleases}
        setBranchesIncomplete={setBranchesIncomplete}
      />

      {error && <FormError message={error} />}
    </Dialog>
  );
}
