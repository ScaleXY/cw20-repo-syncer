import { useMemo, type ReactNode } from "react";
import type { JobStatus, Overview, Sink, Source } from "../../shared/api";
import { DeliveryList } from "../components/DeliveryList";
import { IconActivity, IconArrowRight, IconCheck, IconOrg, IconSink, IconSource, IconSync, IconTag } from "../components/icons";
import { branchSummary } from "../components/sinks";
import { Card, EmptyState, ErrorNotice, PageHeader, Pill, RelTime, RepoName, SkeletonRows, StatusDot, cx } from "../components/ui";
import { api } from "../lib/api";
import { useDocumentTitle, useResource } from "../lib/hooks";
import { Link } from "../lib/router";

export function OverviewPage() {
  useDocumentTitle("");
  const overview = useResource(() => api.overview(), [], { pollMs: 15_000 });
  const sources = useResource(() => api.sources.list(), [], { pollMs: 30_000 });
  const sinks = useResource(() => api.sinks.list(), [], { pollMs: 30_000 });

  const o = overview.data;
  const setupDone = o ? o.organizations > 0 && o.sources > 0 && o.sinks > 0 : true;

  return (
    <>
      <PageHeader title="Overview" description="Pushes and releases flowing from sources to their forks." />

      {overview.error && <ErrorNotice error={overview.error} onRetry={() => void overview.reload()} />}

      {o && !setupDone && <SetupSteps overview={o} />}

      <div className="stats">
        <Stat label="Organizations" value={o?.organizations} to="/organizations" icon={<IconOrg />} />
        <Stat label="Sources" value={o?.sources} to="/sources" icon={<IconSource />} />
        <Stat label="Sinks" value={o?.sinks} to="/sinks" icon={<IconSink />} />
        <JobsStat jobs={o?.jobs_24h} />
      </div>

      <div className="overview-grid">
        <Card title="Propagation" description="Each source and the forks it feeds." flush>
          {sources.error && <ErrorNotice error={sources.error} onRetry={() => void sources.reload()} />}
          {!sources.error && sinks.error && <ErrorNotice error={sinks.error} onRetry={() => void sinks.reload()} />}
          {sources.loading || sinks.loading ? (
            <SkeletonRows rows={3} />
          ) : !sources.data || !sinks.data ? null : !sources.data.length ? (
            <EmptyState icon={<IconSource size={22} />} title="No sources yet">
              <Link to="/sources">Add a source</Link> to see how it propagates.
            </EmptyState>
          ) : (
            <FlowMap sources={sources.data} sinks={sinks.data} />
          )}
        </Card>

        <Card
          title="Recent activity"
          flush
          actions={
            <Link to="/activity" className="plain-link small">
              All activity →
            </Link>
          }
        >
          {overview.loading ? (
            <SkeletonRows rows={4} />
          ) : !o ? null : !o.recent.length ? (
            <EmptyState icon={<IconActivity size={22} />} title="Quiet so far">
              Deliveries show up here as soon as a source's webhook fires.
            </EmptyState>
          ) : (
            <DeliveryList deliveries={o.recent} compact onChanged={() => void overview.reload()} />
          )}
        </Card>
      </div>
    </>
  );
}

function Stat({ label, value, to, icon }: { label: string; value: number | undefined; to: string; icon: ReactNode }) {
  return (
    <Link to={to} className="stat">
      <span className="stat-label">
        {icon}
        {label}
      </span>
      <span className="stat-value">{value ?? "–"}</span>
    </Link>
  );
}

const JOB_ORDER: JobStatus[] = ["succeeded", "failed", "running", "queued", "skipped"];

function JobsStat({ jobs }: { jobs: Record<JobStatus, number> | undefined }) {
  const total = jobs ? JOB_ORDER.reduce((n, s) => n + (jobs[s] ?? 0), 0) : 0;
  const failed = jobs?.failed ?? 0;
  return (
    <Link to={failed ? "/activity?status=failed" : "/activity"} className="stat stat-wide">
      <span className="stat-label">
        <IconActivity />
        Jobs, last 24h
      </span>
      <span className="stat-value">
        {jobs ? total : "–"}
        {failed > 0 && <span className="stat-alert">{failed} failed</span>}
      </span>
      <span className="stat-bar" aria-hidden="true">
        {jobs &&
          total > 0 &&
          JOB_ORDER.filter((s) => jobs[s]).map((s) => <span key={s} className={`stat-bar-seg seg-${s}`} style={{ flexGrow: jobs[s] }} />)}
      </span>
      {jobs && total > 0 && (
        <span className="stat-legend">
          {JOB_ORDER.filter((s) => jobs[s]).map((s) => (
            <span key={s} className="stat-legend-item">
              <span className={`stat-legend-dot seg-${s}`} />
              {jobs[s]} {s}
            </span>
          ))}
        </span>
      )}
    </Link>
  );
}

function SetupSteps({ overview }: { overview: Overview }) {
  const steps = [
    { done: overview.organizations > 0, title: "Link an organization", body: "Store a token for the GitHub organization that owns your repositories.", to: "/organizations" },
    { done: overview.sources > 0, title: "Add a source", body: "Choose the repository to propagate from. Its webhook is installed for you.", to: "/sources" },
    { done: overview.sinks > 0, title: "Add a sink", body: "Pick a fork of the source. It will be synced on push and receive releases.", to: "/sinks" },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <section className="setup" aria-label="Setup">
      <h2 className="setup-title">Get set up</h2>
      <ol className="setup-steps">
        {steps.map((s, i) => (
          <li key={s.title} className={cx("setup-step", s.done && "is-done", i === current && "is-current")}>
            <span className="setup-num" aria-hidden="true">
              {s.done ? <IconCheck size={14} /> : i + 1}
            </span>
            <div>
              {i === current ? (
                <Link to={s.to} className="setup-step-title">
                  {s.title} <IconArrowRight size={14} />
                </Link>
              ) : (
                <span className="setup-step-title">{s.title}</span>
              )}
              <p className="setup-step-body">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function FlowMap({ sources, sinks }: { sources: Source[]; sinks: Sink[] }) {
  const bySource = useMemo(() => {
    const m = new Map<string, Sink[]>();
    for (const s of sinks) m.set(s.source_id, [...(m.get(s.source_id) ?? []), s]);
    return m;
  }, [sinks]);

  return (
    <ul className="flow">
      {sources.map((src) => {
        const list = bySource.get(src.id) ?? [];
        return (
          <li key={src.id} className={cx("flow-row", !src.enabled && "is-disabled")}>
            <div className="flow-source">
              <Link to={`/sources/${src.id}`} className="repo-link strong">
                <RepoName fullName={src.full_name} />
              </Link>
              <span className="flow-source-meta">
                {!src.enabled ? <Pill tone="warn">disabled</Pill> : src.github_hook_id ? null : <Pill tone="warn">manual hook</Pill>}
                <span className="muted small">
                  last delivery <RelTime iso={src.last_delivery_at} />
                </span>
              </span>
            </div>
            <div className="flow-arrow" aria-hidden="true">
              <IconArrowRight size={14} />
            </div>
            <div className="flow-sinks">
              {list.length === 0 ? (
                <Link to={`/sources/${src.id}`} className="flow-empty">
                  No sinks — add one
                </Link>
              ) : (
                <ul>
                  {list.map((sink) => (
                    <li key={sink.id} className={cx("flow-sink", !sink.enabled && "is-disabled")}>
                      <StatusDot status={sink.last_job_status} />
                      <RepoName fullName={sink.full_name} />
                      <span className="flow-caps">
                        <span className={cx("cap", sink.sync_on_push && sink.enabled && "is-on")} title={sink.sync_on_push ? "Fork sync on push" : "Fork sync off"}>
                          <IconSync size={12} />
                        </span>
                        <span className={cx("cap", sink.mirror_releases && sink.enabled && "is-on")} title={sink.mirror_releases ? "Mirrors releases" : "Release mirroring off"}>
                          <IconTag size={12} />
                        </span>
                      </span>
                      <span className="flow-branches">{branchSummary(sink.branches, src.default_branch)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
