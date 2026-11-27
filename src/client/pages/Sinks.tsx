import { useState } from "react";
import { IconPlus, IconSink } from "../components/icons";
import { AddSinkDialog, SinkTable } from "../components/sinks";
import { useToast } from "../components/toast";
import { Button, Card, EmptyState, ErrorNotice, PageHeader, SkeletonRows } from "../components/ui";
import { api } from "../lib/api";
import { useDocumentTitle, useResource } from "../lib/hooks";
import { Link, useRouter } from "../lib/router";

export function SinksPage() {
  useDocumentTitle("Sinks");
  const toast = useToast();
  const { location, navigate } = useRouter();
  const sourceFilter = location.search.get("source") ?? "";
  const [adding, setAdding] = useState(false);

  const sinks = useResource(() => api.sinks.list(), [], { pollMs: 30_000 });
  const sources = useResource(() => api.sources.list(), []);
  const orgs = useResource(() => api.organizations.list(), []);

  const allSinks = sinks.data ?? [];
  const sourceList = sources.data ?? [];
  // An id from an old link (deleted source) would filter everything out while the select shows "All".
  const activeFilter = sourceFilter && (!sources.data || sourceList.some((s) => s.id === sourceFilter)) ? sourceFilter : "";
  const visible = activeFilter ? allSinks.filter((s) => s.source_id === activeFilter) : allSinks;
  const canAdd = sourceList.length > 0 && (orgs.data?.length ?? 0) > 0;

  const setFilter = (id: string) => navigate(id ? `/sinks?source=${encodeURIComponent(id)}` : "/sinks", { replace: true });

  return (
    <>
      <PageHeader
        title="Sinks"
        description="Forks that follow a source: pushes become fork syncs, published releases are recreated with the same tag and commit."
        actions={
          <Button variant="primary" icon={<IconPlus />} onClick={() => setAdding(true)} disabled={!canAdd} title={canAdd ? undefined : "Add a source first"}>
            Add sink
          </Button>
        }
      />

      {sinks.error && <ErrorNotice error={sinks.error} onRetry={() => void sinks.reload()} />}

      {sourceList.length > 1 && allSinks.length > 0 && (
        <div className="toolbar">
          <label className="toolbar-label" htmlFor="sink-source-filter">
            Source
          </label>
          <select id="sink-source-filter" className="input input-sm" value={activeFilter} onChange={(e) => setFilter(e.currentTarget.value)}>
            <option value="">All sources</option>
            {sourceList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.full_name}
              </option>
            ))}
          </select>
        </div>
      )}

      {!(sinks.error && !sinks.data) && (
      <Card flush>
        {sinks.loading ? (
          <SkeletonRows />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<IconSink size={22} />}
            title={activeFilter ? "No sinks for this source" : "No sinks yet"}
            action={
              canAdd ? (
                <Button variant="primary" icon={<IconPlus />} onClick={() => setAdding(true)}>
                  Add sink
                </Button>
              ) : (
                <Link to="/sources" className="btn btn-secondary">
                  <span>Add a source first</span>
                </Link>
              )
            }
          >
            A sink is a fork of a source repository. Point one at a source and it will be kept in sync automatically.
          </EmptyState>
        ) : (
          <SinkTable
            sinks={visible}
            sources={sourceList}
            onUpdated={(s) => sinks.mutate((l) => l?.map((x) => (x.id === s.id ? s : x)))}
            onRemoved={(id) => sinks.mutate((l) => l?.filter((x) => x.id !== id))}
            onChanged={() => void sinks.reload()}
          />
        )}
      </Card>
      )}

      {adding && (
        <AddSinkDialog
          sources={sourceList}
          organizations={orgs.data ?? []}
          sinks={allSinks}
          fixedSourceId={activeFilter || undefined}
          onClose={() => setAdding(false)}
          onCreated={(s) => {
            sinks.mutate((l) => [...(l ?? []), s]);
            toast.ok(`Added ${s.full_name}`);
            void sinks.reload();
          }}
        />
      )}
    </>
  );
}
