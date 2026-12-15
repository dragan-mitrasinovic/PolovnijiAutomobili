import { ArrowLeftRight, BarChart3, EyeOff, ExternalLink, Eye, NotebookPen, Send, SlidersHorizontal, Star } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { describeFilters, setSimilarToggle, similarFilters, similarToggleOn, similarToggles, toSimilarFilters } from '../../../shared/filters';
import { formatPrice, plural } from '../../../shared/format';
import type { ListingDetailDTO, ListingEventDTO, MarketPositionDTO } from '../../../shared/types';
import { compact, LineChart, PositionBar, Scatter } from '../components/Charts';
import { ListingCard, PriceBlock } from '../components/ListingCard';
import { FilterSheet } from '../components/FilterSheet';
import { Gallery } from '../components/Gallery';
import { ShareSheet } from '../components/ShareSheet';
import { Sheet } from '../components/Sheet';
import { ErrorBox, PageHeader, Section, Spinner } from '../components/ui';
import { celebrate, setFavorite, setHidden } from '../lib/actions';
import { api } from '../lib/api';
import { useGet } from '../lib/data';
import { back, navigate } from '../lib/router';
import { compareState, meState, openMarket, toggleCompare } from '../lib/state';
import { useStore } from '../lib/store';
import { ago, date, dateTime, days } from '../lib/time';
import { toast } from '../lib/toast';

const EVENT_TEXT: Record<ListingEventDTO['kind'], string> = {
  posted: 'Objavljen',
  price: 'Nova cena',
  removed: 'Skinut sa sajta',
  back: 'Ponovo aktivan',
  reposted: 'Ponovo oglašen',
  edited: 'Izmenjen',
};

function Timeline({ events, currency }: { events: ListingEventDTO[]; currency: string }) {
  return (
    <ol className="relative ml-2 border-l-2 border-border pl-5">
      {events
        .slice()
        .reverse()
        .map((e, i) => {
          const down = e.kind === 'price' && e.oldValue !== null && e.newValue !== null && e.newValue < e.oldValue;
          const dot = e.kind === 'removed' ? 'bg-bad' : down ? 'bg-good' : e.kind === 'price' ? 'bg-warn' : 'bg-accent';
          return (
            <li key={`${e.kind}-${e.at}-${i}`} className="relative pb-4 last:pb-0">
              <span className={`absolute top-1 -left-[27px] size-3 rounded-full ring-4 ring-surface ${dot}`} aria-hidden />
              <p className="text-sm font-semibold text-text">
                {EVENT_TEXT[e.kind]}
                {e.kind === 'price' && e.oldValue !== null && e.newValue !== null && (
                  <span className={down ? 'text-good-text' : 'text-bad-text'}>
                    {' '}
                    {formatPrice(e.oldValue, currency)} → {formatPrice(e.newValue, currency)}
                  </span>
                )}
              </p>
              <p className="text-xs text-text-muted">
                {dateTime(e.at)} · {ago(e.at)}
              </p>
            </li>
          );
        })}
    </ol>
  );
}

function priceSeries(listing: ListingDetailDTO): { x: number; y: number }[] {
  const changes = listing.events.filter((event) => event.kind === 'price' && event.newValue !== null);
  const start = listing.vehicleSince ?? listing.publishedAt ?? Date.now();
  const first = changes[0]?.oldValue ?? listing.firstPrice ?? listing.price;
  if (first === null) return [];
  const points = [{ x: start, y: first }, ...changes.map((event) => ({ x: event.at, y: event.newValue! }))];
  if (listing.price !== null) {
    const end = listing.status === 'removed' && listing.removedAt ? listing.removedAt : Date.now();
    points.push({ x: end, y: listing.price });
  }
  return points;
}

function MarketPosition({ listing }: { listing: ListingDetailDTO }) {
  const me = useStore(meState);
  const defaults = useMemo(() => similarFilters(listing), [listing]);
  const [filters, setFilters] = useState(defaults);
  const [sheetOpen, setSheetOpen] = useState(false);
  const toggles = similarToggles(listing);
  const selected = toggles.filter(({ key }) => similarToggleOn(listing, filters, key)).map(({ key }) => key);
  const filterKey = JSON.stringify(filters);
  const custom = filterKey !== JSON.stringify(similarFilters(listing, selected));
  const path = filterKey === JSON.stringify(defaults) ? null : `/api/listings/${listing.id}/market?f=${encodeURIComponent(filterKey)}`;
  const narrowed = useGet<{ market: MarketPositionDTO | null }>(path);
  const market = path ? narrowed.data?.market : listing.market;
  const pending = path !== null && narrowed.loading;
  const scope = describeFilters({ ...filters, withPrice: false });

  return (
    <Section title="Cena u odnosu na tržište">
      <div className="card p-4">
        <div className="no-scrollbar -mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4" role="group" aria-label="Suzi poređenje">
          <button type="button" className={`chip shrink-0 py-1 text-xs ${custom ? 'chip-on' : ''}`} aria-pressed={custom} onClick={() => setSheetOpen(true)}>
            <SlidersHorizontal size={14} aria-hidden /> Prilagodi
          </button>
          {toggles.map(({ key, label }) => {
            const on = selected.includes(key);
            return (
              <button
                key={key}
                type="button"
                className={`chip shrink-0 py-1 text-xs ${on ? 'chip-on' : ''}`}
                aria-pressed={on}
                onClick={() => setFilters(setSimilarToggle(listing, filters, key, !on))}
              >
                {label}
              </button>
            );
          })}
        </div>
        <div className={pending ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={pending}>
          {path && narrowed.error && !narrowed.data ? (
            <ErrorBox message={narrowed.error} onRetry={narrowed.reload} />
          ) : market && listing.price !== null ? (
            <>
              <p className="text-sm text-text">
                {market.percentile <= 25 ? '🟢 ' : market.percentile >= 75 ? '🔴 ' : '🟡 '}
                Jeftiniji od <b>{100 - market.percentile}%</b> sličnih ({scope.join(', ')}, {market.count} {plural(market.count, 'oglas', 'oglasa', 'oglasa')}). Srednja cena:{' '}
                <b>{formatPrice(market.median, listing.currency)}</b>.
              </p>
              <PositionBar p25={market.p25} median={market.median} p75={market.p75} value={listing.price} />
              <Scatter
                label="Cena prema kilometraži sličnih automobila"
                points={market.points.map((p) => ({ x: p.mileage, y: p.price, self: p.self }))}
                xFmt={(v) => `${compact(v)} km`}
                yFmt={(v) => `${compact(v)}€`}
                height={190}
              />
              <p className="mt-1 text-center text-xs text-text-muted">Cena (€) prema kilometraži · 🟠 ovaj auto</p>
            </>
          ) : market === null ? (
            <p className="text-sm text-text-muted">Premalo sličnih oglasa za ove filtere (treba bar 5). Isključi neki filter.</p>
          ) : (
            <Spinner />
          )}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <button type="button" className="flex items-center gap-1 text-sm font-semibold text-accent-text" onClick={() => openMarket({ ...filters, withPrice: false })}>
            <BarChart3 size={15} aria-hidden /> Otvori u tržištu
          </button>
          {path && (
            <button type="button" className="text-sm font-semibold text-text-muted" onClick={() => setFilters(defaults)}>
              Vrati podrazumevano
            </button>
          )}
        </div>
      </div>
      <FilterSheet
        open={sheetOpen}
        similar
        value={filters}
        defaults={defaults}
        homeCity={me?.homeCity ?? 'Beograd'}
        onClose={() => setSheetOpen(false)}
        onApply={(next) => {
          setFilters(toSimilarFilters(next));
          setSheetOpen(false);
        }}
      />
    </Section>
  );
}

export function ListingScreen({ id }: { id: number }) {
  const { data: l, error, reload, setData } = useGet<ListingDetailDTO>(`/api/listings/${id}`);
  const compare = useStore(compareState);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [id]);
  // Replace old links so Back doesn't revisit the superseded listing.
  useEffect(() => {
    if (l && l.id !== id) navigate(`/oglas/${l.id}`, { replace: true });
  }, [l, id]);

  if (error && !l) return <ErrorBox message={error} onRetry={reload} />;
  if (!l || l.id !== id) {
    return (
      <>
        <PageHeader title="Oglas" onBack={() => back()} />
        <Spinner />
      </>
    );
  }

  const fav = async (e: React.MouseEvent) => {
    const on = await setFavorite(l.id, !l.favorite);
    setData((d) => d && { ...d, favorite: on });
    if (on) celebrate({ x: e.clientX / window.innerWidth, y: e.clientY / window.innerHeight });
  };
  const saveNote = async () => {
    try {
      const r = await api<{ note: string }>('PUT', `/api/listings/${l.id}/note`, { text: note });
      setData((d) => d && { ...d, note: r.note, hasNote: r.note !== '' });
      setNoteOpen(false);
      toast(r.note ? '📝 Beleška sačuvana (vidiš je samo ti).' : 'Beleška obrisana.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    }
  };
  const inCompare = compare.includes(l.id);
  const series = priceSeries(l);
  const repostAge = l.reposts > 0 && l.vehicleSince !== null ? days(Date.now() - l.vehicleSince) : null;

  return (
    <div className="pb-28">
      <PageHeader title={l.title} onBack={() => back()} />
      <div className="mx-auto max-w-2xl">
        <Gallery images={l.images} title={l.title} />
        <div className="px-4">
          <div className="mt-3">
            <h1 className="text-xl leading-snug font-extrabold text-text">{l.title}</h1>
            <div className="mt-1">
              <PriceBlock card={l} big />
            </div>
            <p className="mt-1 text-sm text-text-muted">
              {[l.city, l.distanceKm ? `${l.distanceKm} km od kuće` : null, l.sellerType === 'dealer' ? `🏢 ${l.dealerName ?? 'Plac'}` : 'Privatno lice'].filter(Boolean).join(' · ')}
            </p>
            <p className="mt-0.5 text-sm text-text-muted">
              {l.status === 'removed' ? `Skinut sa sajta ${ago(l.removedAt)} · ` : ''}Objavljen {l.publishedAt ? `${date(l.publishedAt)} (${ago(l.publishedAt)})` : 'nepoznato'}
            </p>
            {repostAge !== null && (
              <p className="mt-2 rounded-xl bg-warn-tint px-3 py-2 text-sm font-semibold text-warn-text">
                🔁 Ovaj auto je oglašen {l.reposts + 1}. put. Prvi put viđen pre {repostAge} {plural(repostAge, 'dan', 'dana', 'dana')}
                {l.firstPrice !== null ? `, tada za ${formatPrice(l.firstPrice, l.currency)}` : ''}.
              </p>
            )}
            {l.status === 'removed' && <p className="mt-2 rounded-xl bg-bad-tint px-3 py-2 text-sm font-semibold text-bad-text">Ovog oglasa više nema na polovniautomobili.com (verovatno prodat).</p>}
          </div>

          <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4">
            <button type="button" className={`chip ${l.favorite ? 'chip-on' : ''}`} onClick={fav} aria-pressed={l.favorite}>
              <Star size={16} className={l.favorite ? 'fill-current' : ''} /> {l.favorite ? 'Omiljen' : 'Omiljeni'}
            </button>
            <button
              type="button"
              className={`chip ${inCompare ? 'chip-on' : ''}`}
              aria-pressed={inCompare}
              onClick={() => {
                const r = toggleCompare(l.id);
                if (r === 'full') toast('Najviše 4 auta za poređenje.', 'bad');
                else if (r === 'added') toast('⇄ Dodato u poređenje.');
              }}
            >
              <ArrowLeftRight size={16} /> Uporedi
            </button>
            <button
              type="button"
              className={`chip ${l.hasNote ? 'chip-on' : ''}`}
              onClick={() => {
                setNote(l.note);
                setNoteOpen(true);
              }}
            >
              <NotebookPen size={16} /> Beleška
            </button>
            <button type="button" className="chip" onClick={() => setShareOpen(true)}>
              <Send size={16} /> Pošalji
            </button>
            <button
              type="button"
              className="chip"
              onClick={async () => {
                const on = await setHidden(l.id, !l.hidden);
                setData((d) => d && { ...d, hidden: on });
              }}
            >
              {l.hidden ? <Eye size={16} /> : <EyeOff size={16} />} {l.hidden ? 'Vrati' : 'Sakrij'}
            </button>
          </div>
          <a href={l.paUrl} target="_blank" rel="noopener noreferrer" className="btn-primary mt-3 w-full">
            Otvori na polovniautomobili.com <ExternalLink size={16} />
          </a>

          {l.note && (
            <div className="mt-4 rounded-2xl bg-accent-tint p-3 text-sm whitespace-pre-line text-accent-text">
              <span className="font-bold">📝 Tvoja beleška: </span>
              {l.note}
            </div>
          )}

          {l.market && l.price !== null && <MarketPosition key={l.id} listing={l} />}

          {series.length >= 3 && (
            <Section title="Kretanje cene">
              <div className="card p-3">
                <LineChart label="Kretanje cene" points={series} step xFmt={(v) => date(v).slice(0, -5)} yFmt={(v) => `${compact(v)}€`} />
              </div>
            </Section>
          )}

          <Section title="Istorija">
            <div className="card p-4">
              <Timeline events={l.events} currency={l.currency} />
            </div>
          </Section>

          <Section title="Podaci">
            <dl className="card divide-y divide-border px-4">
              {l.specs.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-2.5 text-sm">
                  <dt className="text-text-muted">{k}</dt>
                  <dd className="text-right font-semibold text-text">{v}</dd>
                </div>
              ))}
              {l.vin && (
                <div className="flex justify-between gap-4 py-2.5 text-sm">
                  <dt className="text-text-muted">Broj šasije</dt>
                  <dd className="font-mono text-xs font-semibold text-text">{l.vin}</dd>
                </div>
              )}
            </dl>
            {!l.detailsLoaded && <p className="mt-2 px-1 text-xs text-text-muted">Pune detalje (opis, oprema) još preuzimamo, svrati malo kasnije.</p>}
          </Section>

          {l.conditions.length > 0 && (
            <Section title="Stanje">
              <div className="flex flex-wrap gap-1.5">
                {l.conditions.map((c) => (
                  <span key={c} className="chip bg-good-tint text-good-text ring-good/30">
                    ✓ {c}
                  </span>
                ))}
              </div>
            </Section>
          )}

          {(l.equipment.length > 0 || l.safety.length > 0) && (
            <Section
              title={`Oprema (${l.equipment.length + l.safety.length})`}
              action={
                l.equipment.length + l.safety.length > 12 ? (
                  <button type="button" className="text-sm font-semibold text-accent-text" onClick={() => setShowAll((s) => !s)}>
                    {showAll ? 'Manje' : 'Sve'}
                  </button>
                ) : undefined
              }
            >
              <div className="flex flex-wrap gap-1.5">
                {[...l.safety.map((s) => `🛡️ ${s}`), ...l.equipment].slice(0, showAll ? undefined : 12).map((e) => (
                  <span key={e} className="chip py-1 text-[13px]">
                    {e}
                  </span>
                ))}
              </div>
            </Section>
          )}

          {l.description && (
            <Section title="Opis">
              <div className="card p-4 text-[15px] leading-relaxed whitespace-pre-line text-text">{l.description}</div>
            </Section>
          )}

          {l.previous.length > 0 && (
            <Section title="Ranije objave istog auta">
              <div className="space-y-2.5">
                {l.previous.map((p) => (
                  <ListingCard key={p.id} card={p} />
                ))}
              </div>
            </Section>
          )}
        </div>
      </div>

      <Sheet
        open={noteOpen}
        onClose={() => setNoteOpen(false)}
        title="Beleška"
        footer={
          <button type="button" className="btn-primary w-full" onClick={saveNote}>
            Sačuvaj
          </button>
        }
      >
        <textarea className="field min-h-36" maxLength={2000} placeholder="Npr. zvao sam, kaže zamenjen zupčasti kaiš na 180.000…" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
        <p className="mt-1 text-xs text-text-muted">Vidiš je samo ti. Ostaje uz auto i kad ga ponovo oglase.</p>
      </Sheet>
      <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} path={`/api/listings/${l.id}/share`} what="oglas" />
    </div>
  );
}
