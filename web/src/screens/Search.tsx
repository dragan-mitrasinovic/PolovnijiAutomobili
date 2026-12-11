import { ArrowDownUp, BarChart3, BellPlus, Check, Pencil, SlidersHorizontal, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Filters, SORTS, type Sort, activeFilterCount, filterParts, normalizeFilters } from '../../../shared/filters';
import { formatInt, plural } from '../../../shared/format';
import type { ListingCard as Card, SavedSearchDTO, SearchResultDTO } from '../../../shared/types';
import { FilterPanel, FilterSheet } from '../components/FilterSheet';
import { ListingCard } from '../components/ListingCard';
import { SaveSearchSheet } from '../components/SaveSearchSheet';
import { Sheet } from '../components/Sheet';
import { ThemeToggle } from '../components/ThemeToggle';
import { Empty, ErrorBox, Spinner } from '../components/ui';
import { setFavorite } from '../lib/actions';
import { ApiFailure, api, get } from '../lib/api';
import { invalidate } from '../lib/data';
import { searchesChanged } from '../lib/feed';
import { useWide } from '../lib/media';
import { navigate } from '../lib/router';
import { editState, endEdit, freshState, meState, openMarket, searchState } from '../lib/state';
import { useStore } from '../lib/store';
import { toast } from '../lib/toast';
import { Logo } from '../components/Logo';

const PAGE = 30;

export function SearchScreen({ active }: { active: boolean }) {
  const { filters, sort } = useStore(searchState);
  const me = useStore(meState);
  const fresh = useStore(freshState);
  const [items, setItems] = useState<Card[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [unknown, setUnknown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [gen, setGen] = useState(0);
  const sentinel = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const wide = useWide();
  const header = useRef<HTMLElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);

  // The filter sidebar sticks right below the header, whose height changes with the filter chips and the edit bar.
  useEffect(() => {
    const el = header.current;
    if (!wide || !el) return;
    const ro = new ResizeObserver(() => setHeaderHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [wide]);

  const applyFilters = useCallback((f: Filters) => searchState.set((s) => ({ ...s, filters: f })), []);

  const query = `f=${encodeURIComponent(JSON.stringify(filters))}&sort=${sort}`;

  /** Each load gets a number; only the latest one may touch the list (a slow answer for old filters is dropped). */
  const latest = useRef(0);
  const loadPage = useCallback(
    async (offset: number) => {
      // Paging waits for the page in flight; a new query (offset 0) replaces whatever is in flight.
      if (offset > 0 && loadingRef.current) return;
      const id = ++latest.current;
      loadingRef.current = true;
      setLoading(true);
      try {
        const r = await get<SearchResultDTO>(`/api/listings?${query}&offset=${offset}&limit=${PAGE}`);
        if (id !== latest.current) return;
        setItems((prev) => (offset === 0 ? r.items : [...prev, ...r.items.filter((c) => !prev.some((p) => p.id === c.id))]));
        setTotal(r.total);
        setUnknown(r.unknownLocation);
        setError(null);
      } catch (err) {
        if (id === latest.current) setError(err instanceof ApiFailure ? err.message : 'Pretraga nije uspela.');
      } finally {
        if (id === latest.current) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [query],
  );

  // New filters, sort or a refresh: start over from the top.
  useEffect(() => {
    setItems([]);
    setTotal(null);
    freshState.set(0);
    void loadPage(0);
    window.scrollTo({ top: 0 });
  }, [loadPage, gen]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !active) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && total !== null && items.length < total && !loadingRef.current) void loadPage(items.length);
      },
      { rootMargin: '600px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [items.length, total, loadPage, active]);

  const toggleFavorite = async (card: Card) => {
    const on = await setFavorite(card.id, !card.favorite);
    setItems((prev) => prev.map((c) => (c.vehicleId === card.vehicleId ? { ...c, favorite: on } : c)));
  };

  const parts = filterParts(filters);
  const count = activeFilterCount(filters);

  const edit = useStore(editState);
  const [saving, setSaving] = useState(false);
  const same = (f: typeof filters) => JSON.stringify(normalizeFilters(f));
  const edited = edit !== null && (same(filters) !== same(edit.filters) || sort !== edit.sort);
  const leaveEdit = () => {
    endEdit();
    navigate('/alarmi/pretrage');
  };
  const saveEdit = async () => {
    if (!edit) return;
    setSaving(true);
    try {
      const saved = await api<SavedSearchDTO>('PATCH', `/api/searches/${edit.id}`, { filters, sort });
      invalidate('/api/searches');
      searchesChanged();
      toast(saved.alerts ? '🔔 Pretraga izmenjena. Alarmi stižu za oglase koji se pojave od sad.' : 'Pretraga izmenjena.', 'good');
      leaveEdit();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
      // Deleted meanwhile (e.g. on another device): nothing left to edit.
      if (err instanceof ApiFailure && err.status === 404) leaveEdit();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <header ref={header} className="sticky top-0 z-30 border-b border-border/70 bg-page/95 pt-[env(safe-area-inset-top)] transition-[background-color]">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between gap-2 px-4 lg:max-w-7xl">
          <Logo />
          <ThemeToggle />
        </div>
        <div className="mx-auto flex max-w-2xl items-center gap-2 px-4 pb-2.5 lg:max-w-7xl">
          <button type="button" className={`chip lg:hidden ${count ? 'chip-on' : ''}`} onClick={() => setFiltersOpen(true)}>
            <SlidersHorizontal size={16} /> Filteri{count ? ` · ${count}` : ''}
          </button>
          <button type="button" className="chip min-w-0" onClick={() => setSortOpen(true)} aria-haspopup="dialog" aria-label={`Sortiranje: ${SORTS[sort]}`}>
            <ArrowDownUp size={16} aria-hidden />
            <span className="truncate">{SORTS[sort]}</span>
          </button>
          {!edit && (
            <button type="button" className="chip ml-auto" onClick={() => setSaveOpen(true)} aria-label="Sačuvaj pretragu i uključi obaveštenja">
              <BellPlus size={16} /> Alarm
            </button>
          )}
        </div>
        {edit && (
          <div className="mx-auto max-w-2xl px-4 pb-2.5 lg:max-w-7xl">
            <div className="flex items-center gap-2 rounded-2xl bg-accent-tint py-1.5 pr-1.5 pl-3 text-sm text-accent-text ring-1 ring-accent/30">
              <Pencil size={15} aria-hidden className="shrink-0" />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="text-xs">Menjaš pretragu</p>
                <p className="truncate font-bold">{edit.name}</p>
              </div>
              <button type="button" className="chip" onClick={leaveEdit}>
                Otkaži
              </button>
              <button type="button" className="chip chip-on disabled:opacity-50" disabled={!edited || saving} onClick={saveEdit}>
                <Check size={15} aria-hidden /> Sačuvaj
              </button>
            </div>
          </div>
        )}
        {parts.length > 0 && (
          <div className="no-scrollbar mx-auto flex max-w-2xl gap-1.5 overflow-x-auto px-4 pb-2.5 lg:max-w-7xl">
            {parts.map((p) => (
              <button key={p.label} type="button" className="chip shrink-0 bg-accent-tint py-1 text-xs text-accent-text ring-accent/20" onClick={() => searchState.set((s) => ({ ...s, filters: p.clear(s.filters) }))}>
                {p.label} <X size={13} aria-label="ukloni" />
              </button>
            ))}
          </div>
        )}
      </header>

      <div className="lg:mx-auto lg:flex lg:max-w-7xl lg:items-start lg:gap-6 lg:px-4">
        {wide && (
          <div className="sticky w-80 shrink-0 pt-3" style={{ top: headerHeight, height: `calc(100dvh - ${headerHeight}px - env(safe-area-inset-bottom) - 5rem)` }}>
            <FilterPanel className="h-full" value={filters} homeCity={me?.homeCity ?? 'Beograd'} onApply={applyFilters} />
          </div>
        )}
        <main className="mx-auto max-w-2xl px-4 pt-3 pb-28 lg:mx-0 lg:max-w-none lg:min-w-0 lg:flex-1 lg:px-0">
          <AnimatePresence>
            {/* New cars anywhere on the site only matter for the unfiltered list. */}
            {fresh > 0 && sort === 'newest' && count === 0 && total !== null && (
              <motion.button
                type="button"
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                onClick={() => setGen((g) => g + 1)}
                className="btn-primary sticky top-[calc(env(safe-area-inset-top)+7.5rem)] z-20 mx-auto mb-3 flex rounded-full px-4 py-2 text-sm shadow-lg"
              >
                ↑ {fresh} {plural(fresh, 'nov oglas', 'nova oglasa', 'novih oglasa')} · osveži
              </motion.button>
            )}
          </AnimatePresence>
          <div className="mb-3 flex items-center gap-2 px-1">
            <p className="min-w-0 flex-1 text-sm text-text-muted" aria-live="polite">
              {total === null ? ' ' : `${formatInt(total)} ${plural(total, 'oglas', 'oglasa', 'oglasa')}${filters.status === 'active' ? ', bez plaćenih na vrhu' : ''}`}
            </p>
            <button type="button" className="flex shrink-0 items-center gap-1 text-sm font-semibold text-accent-text" onClick={() => openMarket(filters)}>
              <BarChart3 size={15} aria-hidden /> Analiziraj tržište
            </button>
          </div>
          {error && <ErrorBox message={error} onRetry={() => setGen((g) => g + 1)} />}
          <div className="space-y-2.5 lg:grid lg:grid-cols-2 lg:gap-2.5 lg:space-y-0">
            {items.map((c) => (
              <ListingCard key={c.id} card={c} onFavorite={toggleFavorite} />
            ))}
          </div>
          {total === 0 && !loading && (
            <Empty emoji="🔍" title="Nema oglasa za izabrane filtere">
              Proširi kriterijume pretrage ili je sačuvaj kao alarm: javićemo ti kada se pojavi odgovarajući oglas.
            </Empty>
          )}
          {unknown > 0 && total !== null && items.length >= total && (
            <p className="mt-4 text-center text-xs text-text-muted">
              + {formatInt(unknown)} {plural(unknown, 'oglas', 'oglasa', 'oglasa')} bez poznate lokacije nije uračunato u udaljenost.
            </p>
          )}
          {loading && <Spinner />}
          <div ref={sentinel} aria-hidden className="h-4" />
          {total !== null && items.length >= total && total > 0 && <p className="py-6 text-center text-sm text-text-muted">To je sve. 🏁</p>}
        </main>
      </div>

      <FilterSheet
        open={filtersOpen}
        value={filters}
        homeCity={me?.homeCity ?? 'Beograd'}
        onClose={() => setFiltersOpen(false)}
        onApply={(f) => {
          searchState.set((s) => ({ ...s, filters: f }));
          setFiltersOpen(false);
        }}
      />
      <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title="Sortiraj po">
        <div role="radiogroup" aria-label="Sortiranje" className="grid gap-1.5 pb-2">
          {(Object.entries(SORTS) as [Sort, string][]).map(([key, label]) => {
            const on = key === sort;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  searchState.set((s) => ({ ...s, sort: key }));
                  setSortOpen(false);
                }}
                className={`flex items-center justify-between rounded-xl px-4 py-3 text-left text-[15px] font-medium ring-1 transition-colors ${on ? 'bg-accent-tint text-accent-text ring-accent/40' : 'bg-surface-2 text-text ring-border'}`}
              >
                {label}
                {on && <Check size={18} aria-hidden />}
              </button>
            );
          })}
        </div>
      </Sheet>
      <SaveSearchSheet open={saveOpen} onClose={() => setSaveOpen(false)} filters={filters} sort={sort} />
    </div>
  );
}
