import { SlidersHorizontal } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatInt, plural } from '../../../shared/format';
import type { FeedCard, FeedDTO, SavedSearchDTO } from '../../../shared/types';
import { ListingCard } from '../components/ListingCard';
import { Sheet } from '../components/Sheet';
import { Empty, ErrorBox, PageHeader, Spinner, Toggle } from '../components/ui';
import { api, get } from '../lib/api';
import { invalidate } from '../lib/data';
import { feedSearchesState, feedUnseenState, searchesChanged } from '../lib/feed';
import { useListingPages } from '../lib/listingPages';
import { Link, forgetScroll } from '../lib/router';
import { useStore } from '../lib/store';
import { toast } from '../lib/toast';

export function FeedScreen({ active }: { active: boolean }) {
  const unseen = useStore(feedUnseenState);
  const { page: feed, loading, error, reload, toggleFavorite, sentinel } = useListingPages<FeedDTO>(
    active,
    '/api/feed',
    'Feed nije mogao da se učita.',
  );
  const items = feed?.items ?? [];
  const [seenAt, setSeenAt] = useState<number | null>(null);
  const [settings, setSettings] = useState(false);
  const loadedSearchVersion = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    forgetScroll('/feed');
    window.scrollTo({ top: 0 });
    const first = await reload();
    if (!first) return;
    loadedSearchVersion.current = feedSearchesState.get();
    // Later pages report this visit, but "new" is relative to the previous one.
    setSeenAt(first.seenAt);
    feedUnseenState.set(0);
    void api('POST', '/api/feed/seen', {}).catch(() => {});
  }, [reload]);

  useEffect(() => {
    if (!active) return;
    if (feedUnseenState.get() > 0 || loadedSearchVersion.current !== feedSearchesState.get()) void refresh();
  }, [active, refresh]);

  const isNew = (c: FeedCard) => seenAt !== null && c.firstSeenAt > seenAt;
  // A late discovery can be new even below the divider.
  const divider = items.findIndex((c) => !isNew(c));

  return (
    <div className="pb-28">
      <PageHeader title="Feed">
        <button type="button" className="chip" onClick={() => setSettings(true)} aria-label="Pretrage u feedu">
          <SlidersHorizontal size={16} aria-hidden /> Pretrage{feed && feed.searchCount > 0 ? ` · ${feed.included}/${feed.searchCount}` : ''}
        </button>
      </PageHeader>
      <main className="mx-auto max-w-2xl px-4 pt-3">
        <AnimatePresence>
          {active && feed && unseen > 0 && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              onClick={refresh}
              className="btn-primary sticky top-[calc(env(safe-area-inset-top)+4.25rem)] z-20 mx-auto mb-3 flex rounded-full px-4 py-2 text-sm shadow-lg"
            >
              ↑ {unseen} {plural(unseen, 'nov auto', 'nova auta', 'novih auta')} · osveži
            </motion.button>
          )}
        </AnimatePresence>
        {error && !items.length ? (
          <ErrorBox message={error} onRetry={refresh} />
        ) : !feed ? (
          <Spinner />
        ) : feed.searchCount === 0 ? (
          <Empty emoji="📰" title="Feed se pravi od tvojih pretraga">
            Sačuvaj pretragu i ovde ćeš videti nove automobile iz svih svojih pretraga na jednom mestu.
            <span className="mt-4 block">
              <Link href="/" className="btn-primary">
                Na pretragu
              </Link>
            </span>
          </Empty>
        ) : feed.included === 0 ? (
          <Empty emoji="🙈" title="Sve pretrage su isključene iz feeda">
            <span className="mt-4 block">
              <button type="button" className="btn-primary" onClick={() => setSettings(true)}>
                Izaberi pretrage
              </button>
            </span>
          </Empty>
        ) : feed.total === 0 ? (
          <Empty emoji="🏁" title="Trenutno nema auta iz tvojih pretraga">
            Čim se pojavi auto iz tvojih pretraga, biće ovde.
          </Empty>
        ) : (
          <>
            <p className="mb-3 px-1 text-sm text-text-muted">
              {formatInt(feed.total)} {plural(feed.total, 'auto', 'auta', 'auta')} na prodaju iz tvojih pretraga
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
            {items.length >= feed.total && <p className="py-6 text-center text-sm text-text-muted">To je sve. 🏁</p>}
          </>
        )}
        {loading && feed !== null && <Spinner />}
        <div ref={sentinel} aria-hidden className="h-4" />
      </main>
      <FeedSettings
        open={settings}
        onClose={() => setSettings(false)}
        onChanged={() => {
          searchesChanged();
          void refresh();
        }}
      />
    </div>
  );
}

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
