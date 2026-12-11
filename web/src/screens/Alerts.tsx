import { BarChart3, Bell, BellOff, MoreHorizontal, Pencil, Search, Send, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { describeFilters } from '../../../shared/filters';
import { formatInt, formatPrice, percentChange, plural } from '../../../shared/format';
import type { NotificationDTO, SavedSearchDTO } from '../../../shared/types';
import { ListingCard } from '../components/ListingCard';
import { ShareSheet } from '../components/ShareSheet';
import { Sheet } from '../components/Sheet';
import { Empty, ErrorBox, PageHeader, Segmented, Spinner, Toggle } from '../components/ui';
import { api } from '../lib/api';
import { useGet } from '../lib/data';
import { searchesChanged } from '../lib/feed';
import { Link, navigate } from '../lib/router';
import { configState, editState, endEdit, meState, openMarket, searchState, startEdit, unseenState } from '../lib/state';
import { useStore } from '../lib/store';
import { ago } from '../lib/time';
import { toast } from '../lib/toast';

function headline(n: NotificationDTO): string {
  const p = (v: number | null) => formatPrice(v, n.listing?.currency);
  switch (n.kind) {
    case 'new':
      return `🆕 Nov oglas${n.searchName ? ` · ${n.searchName}` : ''}`;
    case 'repost':
      return `🔁 Ponovo oglašen${n.oldPrice !== null ? ` (ranije ${p(n.oldPrice)})` : ''}`;
    case 'price':
      return `📉 Pojeftinio ${p(n.oldPrice)} → ${p(n.newPrice)} (${percentChange(n.oldPrice!, n.newPrice!)}%)`;
    case 'fav_price':
      return `⭐ ${n.newPrice! < n.oldPrice! ? 'Pojeftinio' : 'Poskupeo'} ${p(n.oldPrice)} → ${p(n.newPrice)}`;
    case 'fav_removed':
      return '⭐ Omiljeni je skinut sa sajta (verovatno prodat)';
    case 'fav_repost':
      return '⭐ Omiljeni je ponovo oglašen';
    case 'share_car':
      return `📨 ${n.fromName ?? 'Neko'} ti šalje oglas`;
    case 'share_search':
      return `📨 ${n.fromName ?? 'Neko'} ti šalje pretragu „${n.searchName ?? ''}“`;
  }
}

function Inbox() {
  const { data, error, reload } = useGet<{ items: NotificationDTO[]; unseen: number }>('/api/notifications');
  const [more, setMore] = useState<NotificationDTO[]>([]);
  const [done, setDone] = useState(false);
  const items = [...(data?.items ?? []), ...more];
  const newest = data?.items[0]?.id;
  useEffect(() => {
    if (!newest) return;
    const t = setTimeout(() => {
      api<{ unseen: number }>('POST', '/api/notifications/seen', { upTo: newest })
        .then((r) => unseenState.set(r.unseen))
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(t);
  }, [newest]);
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!items.length) {
    return (
      <Empty emoji="📭" title="Još ništa">
        Sačuvaj pretragu sa alarmom (dugme „Alarm“ u pretrazi) ili dodaj auto u omiljene. Čim se nešto desi, stiže ovde i na mejl.
      </Empty>
    );
  }
  const loadMore = async () => {
    const r = await api<{ items: NotificationDTO[] }>('GET', `/api/notifications?before=${items.at(-1)!.id}`);
    setMore((m) => [...m, ...r.items]);
    if (r.items.length < 30) setDone(true);
  };
  return (
    <div className="space-y-4">
      {items.map((n) => (
        <div key={n.id}>
          <p className={`mb-1.5 flex items-center gap-2 px-1 text-[13px] font-semibold ${n.seen ? 'text-text-muted' : 'text-accent-text'}`}>
            {!n.seen && <span className="size-2 rounded-full bg-accent" aria-label="novo" />}
            <span className="min-w-0 flex-1 truncate">{headline(n)}</span>
            <span className="shrink-0 font-normal text-text-muted">{ago(n.at)}</span>
          </p>
          {n.note && <p className="mb-1.5 px-1 text-sm text-text">„{n.note}“</p>}
          {n.listing ? (
            <ListingCard card={n.listing} />
          ) : n.kind === 'share_search' ? (
            <Link href="/alarmi/pretrage" className="card block p-3 text-sm font-semibold text-accent-text">
              Pogledaj u „Pretrage“ →
            </Link>
          ) : null}
        </div>
      ))}
      {!done && items.length >= 30 && (
        <button type="button" className="btn-soft w-full" onClick={loadMore}>
          Starije
        </button>
      )}
    </div>
  );
}

function SearchItem({ s, onChange, onDelete }: { s: SavedSearchDTO; onChange: (s: SavedSearchDTO) => void; onDelete: () => void }) {
  const [menu, setMenu] = useState(false);
  const [share, setShare] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const patch = async (body: Partial<{ name: string; alerts: boolean; inFeed: boolean }>) => {
    try {
      onChange(await api<SavedSearchDTO>('PATCH', `/api/searches/${s.id}`, body));
      if (body.inFeed !== undefined) searchesChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    }
  };
  const open = () => {
    // Browsing another search ends an edit in progress, so its filters can't be saved into the wrong search.
    editState.set(null);
    searchState.set({ filters: s.filters, sort: s.sort });
    navigate('/');
  };
  const edit = () => {
    startEdit(s);
    navigate('/');
  };
  const chips = describeFilters(s.filters);
  return (
    <div className="card p-3">
      <div className="flex items-start gap-2">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={open}>
          <h3 className="truncate text-base font-bold text-text">{s.name}</h3>
          <p className="text-sm text-text-muted">
            {formatInt(s.matches)} {plural(s.matches, 'oglas', 'oglasa', 'oglasa')} · {formatInt(s.newThisWeek)} {plural(s.newThisWeek, 'nov', 'nova', 'novih')} ove nedelje
            {s.sharedBy ? ` · od: ${s.sharedBy}` : ''}
          </p>
        </button>
        <button
          type="button"
          aria-pressed={s.alerts}
          aria-label={s.alerts ? 'Isključi obaveštenja' : 'Uključi obaveštenja'}
          className={`rounded-full p-2.5 transition ${s.alerts ? 'bg-accent text-on-accent' : 'bg-surface-2 text-text-muted ring-1 ring-border'}`}
          onClick={() => patch({ alerts: !s.alerts })}
        >
          {s.alerts ? <Bell size={18} /> : <BellOff size={18} />}
        </button>
        <button type="button" aria-label="Još" className="rounded-full p-2.5 text-text-muted ring-1 ring-border" onClick={() => setMenu(true)}>
          <MoreHorizontal size={18} />
        </button>
      </div>
      {chips.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {chips.slice(0, 8).map((c) => (
            <span key={c} className="rounded-md bg-surface-2 px-2 py-0.5 text-xs text-text-muted">
              {c}
            </span>
          ))}
        </div>
      )}
      <Sheet open={menu} onClose={() => setMenu(false)} title={s.name}>
        <div className="grid gap-2">
          <button type="button" className="btn-soft justify-start" onClick={open}>
            <Search size={18} /> Otvori u pretrazi
          </button>
          <button type="button" className="btn-soft justify-start" onClick={edit}>
            <SlidersHorizontal size={18} /> Izmeni filtere
          </button>
          <button type="button" className="btn-soft justify-start" onClick={() => openMarket(s.filters)}>
            <BarChart3 size={18} /> Analiziraj tržište
          </button>
          <div className="rounded-xl bg-surface-2 px-4 ring-1 ring-border">
            <Toggle label="Prikaži u feedu" hint="Isključena se ne vidi u feedu, ali i dalje šalje alarme." checked={s.inFeed} onChange={(inFeed) => void patch({ inFeed })} />
          </div>
          <button
            type="button"
            className="btn-soft justify-start"
            onClick={() => {
              setMenu(false);
              setRename(s.name);
            }}
          >
            <Pencil size={18} /> Preimenuj
          </button>
          <button
            type="button"
            className="btn-soft justify-start"
            onClick={() => {
              setMenu(false);
              setShare(true);
            }}
          >
            <Send size={18} /> Pošalji drugaru
          </button>
          <button
            type="button"
            className="btn-soft justify-start text-bad-text"
            onClick={async () => {
              setMenu(false);
              await api('DELETE', `/api/searches/${s.id}`);
              if (editState.get()?.id === s.id) endEdit();
              searchesChanged();
              onDelete();
              toast('Pretraga obrisana.');
            }}
          >
            <Trash2 size={18} /> Obriši
          </button>
        </div>
      </Sheet>
      <Sheet
        open={rename !== null}
        onClose={() => setRename(null)}
        title="Preimenuj"
        footer={
          <button
            type="button"
            className="btn-primary w-full"
            onClick={async () => {
              await patch({ name: rename ?? s.name });
              setRename(null);
            }}
          >
            Sačuvaj
          </button>
        }
      >
        <input className="field" maxLength={60} aria-label="Naziv" value={rename ?? ''} onChange={(e) => setRename(e.target.value)} autoFocus />
      </Sheet>
      <ShareSheet open={share} onClose={() => setShare(false)} path={`/api/searches/${s.id}/share`} what="pretragu" />
    </div>
  );
}

function Searches() {
  const { data, error, reload, setData } = useGet<SavedSearchDTO[]>('/api/searches');
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!data.length) {
    return (
      <Empty emoji="🔔" title="Nema sačuvanih pretraga">
        U pretrazi podesi filtere i dodirni „Alarm“. Možeš ih imati koliko hoćeš.
      </Empty>
    );
  }
  return (
    <div className="space-y-2.5">
      {data.map((s) => (
        <SearchItem
          key={s.id}
          s={s}
          onChange={(next) => setData((list) => list?.map((x) => (x.id === next.id ? next : x)))}
          onDelete={() => setData((list) => list?.filter((x) => x.id !== s.id))}
        />
      ))}
    </div>
  );
}

export function AlertsScreen({ tab }: { tab: 'inbox' | 'searches' }) {
  const me = useStore(meState);
  const config = useStore(configState);
  return (
    <div className="pb-28">
      <PageHeader title="Alarmi" />
      <main className="mx-auto max-w-2xl px-4 pt-3">
        <Segmented label="Prikaz" value={tab} onChange={(t) => navigate(t === 'inbox' ? '/alarmi' : '/alarmi/pretrage', { replace: true })} options={[['inbox', 'Obaveštenja'], ['searches', 'Pretrage']]} />
        {config && !config.mailConfigured && (
          <p className="mt-3 rounded-xl bg-warn-tint px-3 py-2 text-sm text-warn-text">📮 Mejlovi još nisu uključeni (admin ih podešava). Obaveštenja se do tad skupljaju ovde.</p>
        )}
        {me?.alertsPaused && (
          <p className="mt-3 rounded-xl bg-warn-tint px-3 py-2 text-sm text-warn-text">
            ⏸️ Mejlovi su ti pauzirani. <Link href="/profil" className="font-bold underline">Uključi ih u profilu</Link>.
          </p>
        )}
        <div className="mt-4">{tab === 'inbox' ? <Inbox /> : <Searches />}</div>
      </main>
    </div>
  );
}
