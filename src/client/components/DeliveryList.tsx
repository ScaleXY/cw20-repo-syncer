import { useState } from "react";
import type { Delivery, Job } from "../../shared/api";
import { api, errorMessage } from "../lib/api";
import { shortSha } from "../lib/format";
import { Link } from "../lib/router";
import { IconChevronRight, IconCommit, IconPing, IconRetry, IconSync, IconTag, IconZap } from "./icons";
import { useToast } from "./toast";
import { Button, Pill, RelTime, RepoName, StatusPill, cx, jobTone, type Tone } from "./ui";

function deliveryTone(d: Delivery): Tone {
  if (d.status === "ignored") return "muted";
  if (d.jobs.some((j) => j.status === "failed")) return "err";
  if (d.jobs.some((j) => j.status === "queued" || j.status === "running")) return "info";
  if (d.jobs.length && d.jobs.every((j) => j.status === "skipped")) return "muted";
  return "ok";
}

function EventIcon({ event }: { event: Delivery["event"] }) {
  switch (event) {
    case "push":
      return <IconCommit />;
    case "release":
      return <IconTag />;
    case "manual":
      return <IconZap />;
    default:
      return <IconPing />;
  }
}

function JobCounts({ jobs }: { jobs: Job[] }) {
  const counts = new Map<Job["status"], number>();
  for (const j of jobs) counts.set(j.status, (counts.get(j.status) ?? 0) + 1);
  const order: Job["status"][] = ["failed", "running", "queued", "succeeded", "skipped"];
  const present = order.filter((s) => counts.has(s));
  if (jobs.length === 1 && jobs[0]) return <StatusPill status={jobs[0].status} />;
  return (
    <span className="job-counts">
      {present.map((s) => (
        <span key={s} className={cx("pill", `pill-${jobTone[s]}`, s === "running" && "is-live")}>
          <span className="pill-dot" aria-hidden="true" />
          {counts.get(s)} {s}
        </span>
      ))}
    </span>
  );
}

interface DeliveryListProps {
  deliveries: Delivery[];
  /** Hide the source column (e.g. on a source's own page). */
  hideSource?: boolean;
  /** Called after a job retry so the parent can refresh. */
  onChanged?: () => void;
  compact?: boolean;
}

export function DeliveryList({ deliveries, hideSource, onChanged, compact }: DeliveryListProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <ul className={cx("deliveries", compact && "is-compact")}>
      {deliveries.map((d) => {
        const tone = deliveryTone(d);
        const expandable = d.jobs.length > 0;
        const isOpen = open.has(d.id);
        const failure = d.jobs.find((j) => j.status === "failed" && j.message);
        return (
          <li key={d.id} className={cx("delivery", isOpen && "is-open")}>
            <div className="delivery-row">
              <span className={`delivery-icon tone-${tone}`} title={d.event}>
                <EventIcon event={d.event} />
              </span>
              <div className="delivery-main">
                <div className="delivery-summary">
                  {expandable ? (
                    <button type="button" className="delivery-toggle" aria-expanded={isOpen} onClick={() => toggle(d.id)}>
                      <IconChevronRight className="delivery-chevron" size={14} />
                      <span>{d.summary}</span>
                    </button>
                  ) : (
                    <span className="delivery-text">{d.summary}</span>
                  )}
                </div>
                <div className="delivery-meta">
                  {!hideSource && (
                    <Link to={`/sources/${d.source_id}`} className="meta-link">
                      <RepoName fullName={d.source_full_name} />
                    </Link>
                  )}
                  {d.actor && <span>{d.actor}</span>}
                  <RelTime iso={d.received_at} />
                </div>
                {d.status === "ignored" && d.ignored_reason && <div className="delivery-reason">Ignored: {d.ignored_reason}</div>}
                {!isOpen && failure && <div className="delivery-failure">{failure.sink_full_name}: {failure.message}</div>}
              </div>
              <div className="delivery-status">{d.status === "ignored" ? <Pill tone="muted">ignored</Pill> : <JobCounts jobs={d.jobs} />}</div>
            </div>
            {isOpen && (
              <div className="jobs">
                {d.jobs.map((j) => (
                  <JobRow key={j.id} job={j} onChanged={onChanged} />
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function JobRow({ job, onChanged }: { job: Job; onChanged?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const canRetry = job.status === "failed" || job.status === "skipped";

  const retry = async () => {
    setBusy(true);
    try {
      await api.jobs.retry(job.id);
      toast.ok(`Retry queued for ${job.sink_full_name}`);
      onChanged?.();
    } catch (err) {
      toast.err(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cx("job", `job-${job.status}`)}>
      <StatusPill status={job.status} />
      <div className="job-main">
        <div className="job-title">
          <span className="job-kind" title={job.kind === "sync" ? "Fork sync" : "Release mirror"}>
            {job.kind === "sync" ? <IconSync size={14} /> : <IconTag size={14} />}
          </span>
          <RepoName fullName={job.sink_full_name} />
          {job.kind === "sync" && job.branch && <span className="ref mono">{job.branch}</span>}
          {job.kind === "release" && job.tag && <span className="ref mono">{job.tag}</span>}
          {job.sha && (
            <span className="sha mono" title={job.sha}>
              {shortSha(job.sha)}
            </span>
          )}
        </div>
        {job.message && <div className={cx("job-message", job.status === "failed" && "is-err")}>{job.message}</div>}
      </div>
      <div className="job-side">
        <span className="job-attempts" title="Attempts">
          {job.attempts > 1 ? `${job.attempts} attempts` : job.attempts === 1 ? "1 attempt" : "not started"}
        </span>
        <RelTime iso={job.finished_at ?? job.updated_at} />
        {canRetry && (
          <Button size="sm" variant="ghost" icon={<IconRetry size={14} />} busy={busy} onClick={() => void retry()}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}
