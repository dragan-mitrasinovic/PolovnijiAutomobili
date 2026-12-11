import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, get } from './api';

export interface Loaded<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (fn: (prev: T | undefined) => T | undefined) => void;
}

const cache = new Map<string, unknown>();

/** GET a JSON resource; shows the cached copy at once while refreshing. `path` null skips loading. */
export function useGet<T>(path: string | null): Loaded<T> {
  const [data, setDataState] = useState<T | undefined>(() => (path ? (cache.get(path) as T | undefined) : undefined));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [tick, setTick] = useState(0);
  const current = useRef(path);
  current.current = path;

  useEffect(() => {
    if (!path) return;
    let alive = true;
    setLoading(true);
    if (cache.has(path)) setDataState(cache.get(path) as T);
    get<T>(path)
      .then((d) => {
        if (!alive) return;
        cache.set(path, d);
        setDataState(d);
        setError(null);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof ApiFailure ? err.message : 'Nešto nije u redu.');
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((fn: (prev: T | undefined) => T | undefined) => {
    setDataState((prev) => {
      const next = fn(prev);
      if (current.current) cache.set(current.current, next);
      return next;
    });
  }, []);
  return { data, error, loading, reload, setData };
}

export function invalidate(prefix: string): void {
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
}
