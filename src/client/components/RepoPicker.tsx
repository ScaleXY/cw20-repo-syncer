import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { RepoSummary } from "../../shared/api";
import { api } from "../lib/api";
import { useResource } from "../lib/hooks";
import { IconLock, IconSearch, IconSink } from "./icons";
import { Notice, Spinner, cx } from "./ui";

interface RepoPickerProps {
  organizationId: string | null;
  /** Selected repo name (without owner). */
  value: string;
  onChange: (name: string, repo: RepoSummary | null) => void;
  /** "sink" ranks forks first and flags repos that can't be a sink. */
  mode: "source" | "sink";
  /** Lower-cased full names that are already configured. */
  taken?: Set<string>;
  inputId?: string;
}

const MAX_SHOWN = 80;

export function RepoPicker({ organizationId, value, onChange, mode, taken, inputId }: RepoPickerProps) {
  const repos = useResource(
    () => (organizationId ? api.organizations.repos(organizationId) : Promise.resolve<RepoSummary[]>([])),
    [organizationId],
  );
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const fallbackId = useId();
  const id = inputId ?? fallbackId;
  const listRef = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const all = repos.data ?? [];
    const q = query.trim().toLowerCase();
    const filtered = q ? all.filter((r) => r.name.toLowerCase().includes(q)) : all;
    const ranked = [...filtered].sort((a, b) => {
      if (mode === "sink" && a.fork !== b.fork) return a.fork ? -1 : 1;
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      if (q) {
        const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (ap !== bp) return ap - bp;
      }
      return a.name.localeCompare(b.name);
    });
    return ranked;
  }, [repos.data, query, mode]);

  const shown = results.slice(0, MAX_SHOWN);
  const exactMatch = results.some((r) => r.name.toLowerCase() === query.trim().toLowerCase());
  const canUseTyped = query.trim().length > 0 && !exactMatch && /^[A-Za-z0-9_.-]+$/.test(query.trim());
  const optionCount = shown.length + (canUseTyped ? 1 : 0);

  useEffect(() => setActive(0), [query, organizationId]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const isTaken = (r: RepoSummary) => taken?.has(r.full_name.toLowerCase()) ?? false;

  const choose = (index: number) => {
    if (index < shown.length) {
      const r = shown[index];
      if (r && !isTaken(r)) onChange(r.name, r);
    } else if (canUseTyped) {
      onChange(query.trim(), null);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(optionCount - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      if (optionCount > 0) {
        e.preventDefault();
        choose(active);
      }
    }
  };

  if (!organizationId) {
    return <div className="picker picker-placeholder">Choose an organization first.</div>;
  }

  if (repos.error) {
    // Listing can fail when the PAT can't enumerate repos; allow typing a name directly.
    return (
      <div className="picker-fallback">
        <Notice tone="warn">Couldn't list repositories ({repos.error.message}). Enter the name directly.</Notice>
        <input
          id={id}
          className="input mono"
          placeholder="repository-name"
          value={value}
          onChange={(e) => onChange(e.currentTarget.value.trim(), null)}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
    );
  }

  return (
    <div className="picker">
      <div className="picker-search">
        <IconSearch />
        <input
          id={id}
          className="picker-input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={optionCount ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          placeholder={repos.loading ? "Loading repositories…" : `Filter ${repos.data?.length ?? 0} repositories`}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck={false}
        />
        {repos.loading && <Spinner />}
      </div>
      <ul className="picker-list" role="listbox" id={listId} ref={listRef} aria-label="Repositories">
        {repos.loading && !repos.data && <li className="picker-empty">Fetching from GitHub…</li>}
        {!repos.loading && optionCount === 0 && (
          <li className="picker-empty">{query ? "No repositories match." : "No repositories visible to this token."}</li>
        )}
        {shown.map((r, i) => {
          const used = isTaken(r);
          const selected = r.name === value;
          const notFork = mode === "sink" && !r.fork;
          return (
            <li
              key={r.full_name}
              id={`${listId}-${i}`}
              data-index={i}
              role="option"
              aria-selected={selected}
              aria-disabled={used || undefined}
              className={cx("picker-option", i === active && "is-active", selected && "is-selected", used && "is-disabled", notFork && "is-dim")}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              <span className="picker-name mono">{r.name}</span>
              <span className="picker-tags">
                {r.private && (
                  <span className="tag" title="Private">
                    <IconLock size={12} />
                  </span>
                )}
                {r.fork && (
                  <span className="tag" title="Fork">
                    <IconSink size={12} /> fork
                  </span>
                )}
                {notFork && <span className="tag tag-muted">not a fork</span>}
                {r.archived && <span className="tag tag-muted">archived</span>}
                {used && <span className="tag tag-muted">in use</span>}
              </span>
            </li>
          );
        })}
        {canUseTyped && (
          <li
            id={`${listId}-${shown.length}`}
            data-index={shown.length}
            role="option"
            aria-selected={value === query.trim()}
            className={cx("picker-option", active === shown.length && "is-active")}
            onMouseEnter={() => setActive(shown.length)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(shown.length)}
          >
            <span className="picker-name">
              Use <span className="mono">“{query.trim()}”</span>
            </span>
          </li>
        )}
        {results.length > MAX_SHOWN && <li className="picker-empty">{results.length - MAX_SHOWN} more — keep typing to narrow down.</li>}
      </ul>
    </div>
  );
}
