import { useEffect, useMemo, useRef, useState } from "react";
import type { Delivery, JobStatus } from "../../shared/api";
import { DeliveryList } from "../components/DeliveryList";
import { IconActivity } from "../components/icons";
import { useToast } from "../components/toast";
import { Button, Card, EmptyState, ErrorNotice, PageHeader, SkeletonRows, cx } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { useDocumentTitle, useResource } from "../lib/hooks";
import { useRouter } from "../lib/router";

const PAGE = 25;
const STATUS_FILTERS: Array<{ value: "" | JobStatus; label: string }> = [
  { value: "", label: "All" },
  { value: "failed", label: "Failed" },
  { value: "queued", label: "Queued" },
  { value: "succeeded", label: "Succeeded" },
];

export function ActivityPage() {
  useDocumentTitle("Activity");
  const toast = useToast();
  const { location, navigate } = useRouter();
  const requestedSource = location.search.get("source") ?? "";
  const rawStatus = location.search.get("status") ?? "";
  const status = (STATUS_FILTERS.some((f) => f.value === rawStatus) ? rawStatus : "") as "" | JobStatus;

  const sources = useResource(() => api.sources.list(), []);
  // An id from an old link (deleted source) would match nothing while the select shows "All".
  const sourceId = requestedSource && sources.data && !sources.data.some((s) => s.id === requestedSource) ? "" : requestedSource;
  // The first page refreshes live; older pages are appended on demand.
  const first = useResource(
    () => api.deliveries.list({ source_id: sourceId || undefined, status: status || undefined, limit: PAGE }),
    [sourceId, status],
    { pollMs: 10_000 },
  );
  const [older, setOlder] = useState<Delivery[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setOlder([]);
    setOlderCursor(null);
  }, [sourceId, status]);

  // When new deliveries arrive, the live first page drops its oldest rows. Once older pages
  // are loaded, those rows sit between the two and would vanish, so carry them into `older`.
  const prevHead = useRef<Delivery[]>([]);
  useEffect(() => {
    const head = first.data?.items ?? [];
    const ids = new Set(head.map((d) => d.id));
    const fell = prevHead.current.filter((d) => !ids.has(d.id));
    prevHead.current = head;
    if (!fell.length) return;
    setOlder((o) => {
      if (!o.length) return o;
      const fellIds = new Set(fell.map((d) => d.id));
      return [...fell, ...o.filter((d) => !fellIds.has(d.id))];
    });
  }, [first.data]);

  const items = useMemo(() => {
    const head = first.data?.items ?? [];
    const seen = new Set(head.map((d) => d.id));
    return [...head, ...older.filter((d) => !seen.has(d.id))];
  }, [first.data, older]);

  const nextCursor = older.length ? olderCursor : (first.data?.next_cursor ?? null);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api.deliveries.list({ source_id: sourceId || undefined, status: status || undefined, limit: PAGE, cursor: nextCursor });
      setOlder((o) => [...o, ...page.items]);
      setOlderCursor(page.next_cursor);
    } catch (err) {
      toast.err(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const setParam = (key: "source" | "status", value: string) => {
    const params = new URLSearchParams(location.search);
    if (value) params.set(key, value);
    else params.delete(key);
    const q = params.toString();
    navigate(q ? `/activity?${q}` : "/activity", { replace: true });
  };

  const filtered = Boolean(sourceId || status);

  return (
    <>
      <PageHeader
        title="Activity"
        description="Every webhook delivery and the jobs it fanned out to. Failed jobs can be retried."
        actions={
          <span className="live" title="Refreshes every 10 seconds">
            <span className="live-dot" aria-hidden="true" /> Live
          </span>
        }
      />

      <div className="toolbar">
        <div className="segmented segmented-compact" role="radiogroup" aria-label="Job status">
          {STATUS_FILTERS.map((f) => (
            <label key={f.value || "all"} className={cx("segmented-option", status === f.value && "is-on")}>
              <input type="radio" name="status" value={f.value} checked={status === f.value} onChange={() => setParam("status", f.value)} />
              <span className="segmented-label">{f.label}</span>
            </label>
          ))}
        </div>
        {(sources.data?.length ?? 0) > 1 && (
          <div className="toolbar-group">
            <label className="toolbar-label" htmlFor="activity-source">
              Source
            </label>
            <select id="activity-source" className="input input-sm" value={sourceId} onChange={(e) => setParam("source", e.currentTarget.value)}>
              <option value="">All sources</option>
              {sources.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {first.error && <ErrorNotice error={first.error} onRetry={() => void first.reload()} />}

      {!(first.error && !first.data) && (
      <Card flush>
        {first.loading ? (
          <SkeletonRows rows={6} />
        ) : items.length === 0 ? (
          <EmptyState icon={<IconActivity size={22} />} title={filtered ? "Nothing matches these filters" : "No deliveries yet"}>
            {filtered ? "Try a different status or source." : "Once a source's webhook fires, each delivery and its jobs show up here."}
          </EmptyState>
        ) : (
          <>
            <DeliveryList deliveries={items} onChanged={() => void first.reload()} />
            {nextCursor && (
              <div className="load-more">
                <Button variant="ghost" busy={loadingMore} onClick={() => void loadMore()}>
                  Load older
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
      )}
    </>
  );
}
