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

/** Price over time from the events (first price, then each change, then today). */
function priceSeries(l: ListingDetailDTO): { x: number; y: number }[] {
  const changes = l.events.filter((e) => e.kind === 'price' && e.newValue !== null);
  const start = l.vehicleSince ?? l.publishedAt ?? Date.now();
  const first = changes[0]?.oldValue ?? l.firstPrice ?? l.price;
  if (first === null) return [];
  const pts = [{ x: start, y: first }, ...changes.map((e) => ({ x: e.at, y: e.newValue! }))];
  if (l.price !== null) pts.push({ x: l.status === 'removed' && l.removedAt ? l.removedAt : Date.now(), y: l.price });
  return pts;
}

/**
 * Where the price sits among similar cars. Quick toggles narrow the comparison down and "Prilagodi" opens every filter
 * that makes sense for it; both work on the same filters, kept for this car only (not remembered).
 */
function MarketPosition({ l }: { l: ListingDetailDTO }) {
  const me = useStore(meState);
  const defaults = useMemo(() => similarFilters(l), [l]);
  const [f, setF] = useState(defaults);
  const [sheetOpen, setSheetOpen] = useState(false);
  const toggles = similarToggles(l);
  const custom = JSON.stringify(f) !== JSON.stringify(similarFilters(l, toggles.filter((t) => similarToggleOn(l, f, t.key)).map((t) => t.key)));
  const path = JSON.stringify(f) === JSON.stringify(defaults) ? null : `/api/listings/${l.id}/market?f=${encodeURIComponent(JSON.stringify(f))}`;
  const narrowed = useGet<{ market: MarketPositionDTO | null }>(path);
  const m = path ? narrowed.data?.market : l.market;
  const pending = path !== null && narrowed.loading;
  const scope = describeFilters({ ...f, withPrice: false });

  return (
    <Section title="Cena u odnosu na tržište">
      <div className="card p-4">
        <div className="no-scrollbar -mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4" role="group" aria-label="Suzi poređenje">
          <button type="button" className={`chip shrink-0 py-1 text-xs ${custom ? 'chip-on' : ''}`} aria-pressed={custom} onClick={() => setSheetOpen(true)}>
            <SlidersHorizontal size={14} aria-hidden /> Prilagodi
          </button>
          {toggles.map((t) => {
            const on = similarToggleOn(l, f, t.key);
            return (
              <button key={t.key} type="button" className={`chip shrink-0 py-1 text-xs ${on ? 'chip-on' : ''}`} aria-pressed={on} onClick={() => setF(setSimilarToggle(l, f, t.key, !on))}>
                {t.label}
              </button>
            );
          })}
        </div>
        <div className={pending ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={pending}>
          {path && narrowed.error && !narrowed.data ? (
            <ErrorBox message={narrowed.error} onRetry={narrowed.reload} />
          ) : m ? (
            <>
              <p className="text-sm text-text">
                {m.percentile <= 25 ? '🟢 ' : m.percentile >= 75 ? '🔴 ' : '🟡 '}
                Jeftiniji od <b>{100 - m.percentile}%</b> sličnih ({scope.join(', ')}, {m.count} {plural(m.count, 'oglas', 'oglasa', 'oglasa')}). Srednja cena:{' '}
                <b>{formatPrice(m.median, l.currency)}</b>.
              </p>
              <PositionBar p25={m.p25} median={m.median} p75={m.p75} value={l.price!} />
              <Scatter
                label="Cena prema kilometraži sličnih automobila"
                points={m.points.map((p) => ({ x: p.mileage, y: p.price, self: p.self }))}
                xFmt={(v) => `${compact(v)} km`}
                yFmt={(v) => `${compact(v)}€`}
                height={190}
              />
              <p className="mt-1 text-center text-xs text-text-muted">Cena (€) prema kilometraži · 🟠 ovaj auto</p>
            </>
          ) : m === null ? (
            <p className="text-sm text-text-muted">Premalo sličnih oglasa za ove filtere (treba bar 5). Isključi neki filter.</p>
          ) : (
            <Spinner />
          )}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <button type="button" className="flex items-center gap-1 text-sm font-semibold text-accent-text" onClick={() => openMarket({ ...f, withPrice: false })}>
            <BarChart3 size={15} aria-hidden /> Otvori u tržištu
          </button>
          {path && (
            <button type="button" className="text-sm font-semibold text-text-muted" onClick={() => setF(defaults)}>
              Vrati podrazumevano
            </button>
          )}
        </div>
      </div>
      <FilterSheet
        open={sheetOpen}
        similar
        value={f}
        defaults={defaults}
        homeCity={me?.homeCity ?? 'Beograd'}
        onClose={() => setSheetOpen(false)}
        onApply={(next) => {
          setF(toSimilarFilters(next));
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
  // The car's newest listing was shown instead of an old one: fix the address.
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
  const repost = l.reposts > 0 && l.vehicleSince !== null;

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
            {repost && (
              <p className="mt-2 rounded-xl bg-warn-tint px-3 py-2 text-sm font-semibold text-warn-text">
                🔁 Ovaj auto je oglašen {l.reposts + 1}. put. Prvi put viđen pre {days(Date.now() - l.vehicleSince!)} {plural(days(Date.now() - l.vehicleSince!), 'dan', 'dana', 'dana')}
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

          {l.market && l.price !== null && <MarketPosition key={l.id} l={l} />}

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
