import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

export interface Resource<T> {
  data: T | undefined;
  error: Error | undefined;
  /** True only while there is no data yet for the current deps. */
  loading: boolean;
  /** Refetch in the background, keeping current data on screen. */
  reload: () => Promise<void>;
  /** Locally replace data (optimistic updates). */
  mutate: (updater: (current: T | undefined) => T | undefined) => void;
}

/**
 * Fetch data for the current deps. Keeps previous data while refetching,
 * ignores out-of-order responses, and optionally polls while the tab is visible.
 */
export function useResource<T>(fetcher: () => Promise<T>, deps: DependencyList, options?: { pollMs?: number }): Resource<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const seq = useRef(0);

  const run = useCallback(async () => {
    const id = ++seq.current;
    try {
      const next = await fetcherRef.current();
      if (id !== seq.current) return;
      setData(next);
      setError(undefined);
    } catch (err) {
      if (id !== seq.current) return;
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    setData(undefined);
    setError(undefined);
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const pollMs = options?.pollMs;
  useEffect(() => {
    if (!pollMs) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void run();
    }, pollMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollMs, run]);

  const mutate = useCallback((updater: (current: T | undefined) => T | undefined) => setData((d) => updater(d)), []);

  return { data, error, loading, reload: run, mutate };
}

/** Re-render on an interval so relative timestamps stay fresh. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · Repo Syncer` : "Repo Syncer";
  }, [title]);
}
