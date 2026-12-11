import { SlidersHorizontal } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatInt, plural } from '../../../shared/format';
import type { FeedCard, FeedDTO, ListingCard as Card, SavedSearchDTO } from '../../../shared/types';
import { ListingCard } from '../components/ListingCard';
import { Sheet } from '../components/Sheet';
import { Empty, ErrorBox, PageHeader, Spinner, Toggle } from '../components/ui';
import { setFavorite } from '../lib/actions';
import { ApiFailure, api, get } from '../lib/api';
import { invalidate } from '../lib/data';
import { feedSearchesState, feedUnseenState, searchesChanged } from '../lib/feed';
import { Link, forgetScroll } from '../lib/router';
import { useStore } from '../lib/store';
import { toast } from '../lib/toast';

const PAGE = 30;

type Meta = Omit<FeedDTO, 'items'>;

/**
 * New cars from the person's saved searches (all of them unless left out), newest published first. Opening it marks
 * everything as seen; what turned up since the previous visit is marked, with a line above the first car already seen.
 */
export function FeedScreen({ active }: { active: boolean }) {
  const unseen = useStore(feedUnseenState);
  const [items, setItems] = useState<FeedCard[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const latest = useRef(0);
  /** The saved searches' version the list was loaded with (see searchesChanged). */
  const searchesAt = useRef(-1);

  const load = useCallback(async (offset: number) => {
    if (offset > 0 && loadingRef.current) return;
    const id = ++latest.current;
    loadingRef.current = true;
    setLoading(true);
    try {
      const r = await get<FeedDTO>(`/api/feed?offset=${offset}&limit=${PAGE}`);
      if (id !== latest.current) return;
      const { items: page, ...rest } = r;
      if (offset === 0) {
        searchesAt.current = feedSearchesState.get();
        setItems(page);
        // What counts as new stays as it was when the list was loaded, while the visit is marked right away.
        setMeta(rest);
        feedUnseenState.set(0);
        void api('POST', '/api/feed/seen', {}).catch(() => {});
      } else {
        setItems((prev) => [...prev, ...page.filter((c) => !prev.some((p) => p.id === c.id))]);
        setMeta((m) => (m ? { ...rest, seenAt: m.seenAt } : rest));
      }
      setError(null);
    } catch (err) {
      if (id === latest.current) setError(err instanceof ApiFailure ? err.message : 'Feed nije mogao da se učita.');
    } finally {
      if (id === latest.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  const reload = useCallback(() => {
    forgetScroll('/feed');
    window.scrollTo({ top: 0 });
    void load(0);
  }, [load]);

  // Opened: the first time, or with new cars since it was last looked at, it starts over from the top. Coming back
  // from a car with nothing new keeps the list and the place in it.
  const loaded = meta !== null;
  useEffect(() => {
    if (!active) return;
    if (!loaded || feedUnseenState.get() > 0 || searchesAt.current !== feedSearchesState.get()) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !active || !meta) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && items.length < meta.total && !loadingRef.current) void load(items.length);
      },
      { rootMargin: '600px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [items.length, meta, load, active]);

  const toggleFavorite = async (card: Card) => {
    const on = await setFavorite(card.id, !card.favorite);
    setItems((prev) => prev.map((c) => (c.vehicleId === card.vehicleId ? { ...c, favorite: on } : c)));
  };

  const seenAt = meta?.seenAt ?? null;
  // On the very first visit there's nothing to compare with, so nothing is marked new.
  const isNew = (c: FeedCard) => seenAt !== null && c.firstSeenAt > seenAt;
  // The line goes above the first car already seen, once: a car found late can be new further down, marked on its own.
  const divider = items.findIndex((c) => !isNew(c));

  return (
    <div className="pb-28">
      <PageHeader title="Feed">
        <button type="button" className="chip" onClick={() => setSettings(true)} aria-label="Pretrage u feedu">
          <SlidersHorizontal size={16} aria-hidden /> Pretrage{meta && meta.searchCount > 0 ? ` · ${meta.included}/${meta.searchCount}` : ''}
        </button>
      </PageHeader>
      <main className="mx-auto max-w-2xl px-4 pt-3">
        <AnimatePresence>
          {active && loaded && unseen > 0 && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              onClick={reload}
              className="btn-primary sticky top-[calc(env(safe-area-inset-top)+4.25rem)] z-20 mx-auto mb-3 flex rounded-full px-4 py-2 text-sm shadow-lg"
            >
              ↑ {unseen} {plural(unseen, 'nov auto', 'nova auta', 'novih auta')} · osveži
            </motion.button>
          )}
        </AnimatePresence>
        {error && !items.length ? (
          <ErrorBox message={error} onRetry={reload} />
        ) : !meta ? (
          <Spinner />
        ) : meta.searchCount === 0 ? (
          <Empty emoji="📰" title="Feed se pravi od tvojih pretraga">
            Sačuvaj pretragu i ovde ćeš videti nove automobile iz svih svojih pretraga na jednom mestu.
            <span className="mt-4 block">
              <Link href="/" className="btn-primary">
                Na pretragu
              </Link>
            </span>
          </Empty>
        ) : meta.included === 0 ? (
          <Empty emoji="🙈" title="Sve pretrage su isključene iz feeda">
            <span className="mt-4 block">
              <button type="button" className="btn-primary" onClick={() => setSettings(true)}>
                Izaberi pretrage
              </button>
            </span>
          </Empty>
        ) : meta.total === 0 ? (
          <Empty emoji="🏁" title="Trenutno nema auta iz tvojih pretraga">
            Čim se pojavi auto iz tvojih pretraga, biće ovde.
          </Empty>
        ) : (
          <>
            <p className="mb-3 px-1 text-sm text-text-muted">
              {formatInt(meta.total)} {plural(meta.total, 'auto', 'auta', 'auta')} na prodaju iz tvojih pretraga
            </p>
            <div className="space-y-2.5">
              {items.map((c, i) => (
                <div key={c.id}>
                  {i > 0 && i === divider && (
                    <p className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-text-muted" role="separator">
                      <span className="h-px flex-1 bg-border" /> Od tvoje poslednje posete <span className="h-px flex-1 bg-border" />
                    </p>
                  )}
                  <ListingCard
                    card={c}
                    onFavorite={toggleFavorite}
                    extra={
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-text-muted">
                        {isNew(c) && <span className="shrink-0 rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-bold text-on-accent">Novo</span>}
                        <span className="truncate">🔎 {c.searches.join(' · ')}</span>
                      </p>
                    }
                  />
                </div>
              ))}
            </div>
            {items.length >= meta.total && <p className="py-6 text-center text-sm text-text-muted">To je sve. 🏁</p>}
          </>
        )}
        {loading && meta !== null && <Spinner />}
        <div ref={sentinel} aria-hidden className="h-4" />
      </main>
      <FeedSettings
        open={settings}
        onClose={() => setSettings(false)}
        onChanged={() => {
          searchesChanged();
          reload();
        }}
      />
    </div>
  );
}

/** Which saved searches are in the feed. Leaving one out doesn't touch its email alerts. */
function FeedSettings({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState<SavedSearchDTO[] | null>(null);
  useEffect(() => {
    if (!open) return;
    get<SavedSearchDTO[]>('/api/searches')
      .then(setList)
      .catch(() => setList([]));
  }, [open]);
  const set = async (s: SavedSearchDTO, inFeed: boolean) => {
    setList((l) => l?.map((x) => (x.id === s.id ? { ...x, inFeed } : x)) ?? null);
    try {
      await api('PATCH', `/api/searches/${s.id}`, { inFeed });
      invalidate('/api/searches');
      onChanged();
    } catch (err) {
      setList((l) => l?.map((x) => (x.id === s.id ? { ...x, inFeed: !inFeed } : x)) ?? null);
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Pretrage u feedu">
      <p className="text-sm text-text-muted">Isključena pretraga se ne vidi u feedu, ali i dalje šalje alarme.</p>
      {!list ? (
        <Spinner />
      ) : !list.length ? (
        <p className="py-4 text-sm text-text-muted">Još nemaš sačuvanih pretraga.</p>
      ) : (
        <div className="mt-2 divide-y divide-border">
          {list.map((s) => (
            <Toggle
              key={s.id}
              label={s.name}
              hint={`${formatInt(s.matches)} ${plural(s.matches, 'oglas', 'oglasa', 'oglasa')}${s.alerts ? ' · 🔔 alarm' : ''}`}
              checked={s.inFeed}
              onChange={(on) => void set(s, on)}
            />
          ))}
        </div>
      )}
    </Sheet>
  );
}
