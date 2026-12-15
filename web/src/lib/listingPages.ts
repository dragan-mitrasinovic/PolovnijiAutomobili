import { useCallback, useEffect, useRef, useState } from 'react';
import type { FeedDTO, ListingCard, SearchResultDTO } from '../../../shared/types';
import { setFavorite } from './actions';
import { ApiFailure, get } from './api';

const PAGE_SIZE = 30;
type ListingPage = SearchResultDTO | FeedDTO;

function appendPage<T extends ListingPage>(current: T, next: T): T {
  const ids = new Set(current.items.map((card) => card.id));
  const additions = next.items.filter((card) => !ids.has(card.id));
  return { ...next, items: [...current.items, ...additions] };
}

export function useListingPages<T extends ListingPage>(active: boolean, path: string, fallbackError: string) {
  const [page, setPage] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<T> | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  const load = useCallback(async (offset: number) => {
    // A refresh supersedes a pending request; scrolling waits for it.
    if (offset > 0 && inFlight.current) return;
    const separator = path.includes('?') ? '&' : '?';
    const request = get<T>(`${path}${separator}offset=${offset}&limit=${PAGE_SIZE}`);
    inFlight.current = request;
    setLoading(true);
    try {
      const next = await request;
      if (inFlight.current !== request) return;
      setPage((current) => (offset === 0 || !current ? next : appendPage(current, next)));
      setError(null);
      return next;
    } catch (err) {
      if (inFlight.current === request) setError(err instanceof ApiFailure ? err.message : fallbackError);
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  }, [path, fallbackError]);

  const count = page?.items.length ?? 0;
  const total = page?.total ?? 0;
  useEffect(() => {
    const target = sentinel.current;
    if (!target || !active || count >= total) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void load(count);
      },
      { rootMargin: '600px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [active, count, total, load]);

  const toggleFavorite = async (card: ListingCard) => {
    const favorite = await setFavorite(card.id, !card.favorite);
    setPage((current) => {
      if (!current) return null;
      const items = current.items.map((item) => (item.vehicleId === card.vehicleId ? { ...item, favorite } : item));
      return { ...current, items };
    });
  };

  const clear = useCallback(() => setPage(null), []);
  const reload = useCallback(() => load(0), [load]);
  return { page, loading, error, clear, reload, toggleFavorite, sentinel };
}
