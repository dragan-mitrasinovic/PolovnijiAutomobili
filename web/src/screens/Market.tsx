import { SlidersHorizontal, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterParts } from '../../../shared/filters';
import { formatInt, formatPrice, percentChange, plural } from '../../../shared/format';
import type { DropDTO, MarketDTO } from '../../../shared/types';
import { compact, LineChart, RangeChart, Scatter } from '../components/Charts';
import { FilterSheet } from '../components/FilterSheet';
import { ListingCard } from '../components/ListingCard';
import { Empty, ErrorBox, PageHeader, Section, Segmented, Spinner } from '../components/ui';
import { useGet } from '../lib/data';
import { marketState, meState, setMarketFilters } from '../lib/state';
import { useStore } from '../lib/store';
import { date } from '../lib/time';

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card p-3">
      <p className="text-xs font-semibold text-text-muted">{label}</p>
      <p className="mt-0.5 text-xl font-extrabold text-text">{value}</p>
      {hint && <p className="text-xs text-text-muted">{hint}</p>}
    </div>
  );
}

export function MarketScreen() {
  const filters = useStore(marketState);
  const me = useStore(meState);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [axis, setAxis] = useState<'year' | 'km'>('year');
  const key = JSON.stringify(filters);
  const f = encodeURIComponent(key);
  const market = useGet<MarketDTO>(`/api/market?f=${f}`);
  const drops = useGet<DropDTO[]>(`/api/market/drops?days=7&f=${f}`);
  const m = market.data && JSON.stringify(market.data.filters) === key ? market.data : undefined;
  const scatter = useMemo(
    () => (m ? m.points.map((p) => ({ x: axis === 'year' ? p.year : p.mileage, y: p.price, faded: !p.active })) : []),
    [m, axis],
  );
  const parts = filterParts(filters);

  return (
    <div className="pb-28">
      <PageHeader title="Tržište" />
      <main className="mx-auto max-w-2xl px-4 pt-3">
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
          <button type="button" className={`chip shrink-0 ${parts.length ? 'chip-on' : ''}`} onClick={() => setFiltersOpen(true)}>
            <SlidersHorizontal size={16} /> Filteri{parts.length ? ` · ${parts.length}` : ''}
          </button>
          {parts.map((p) => (
            <button key={p.label} type="button" className="chip shrink-0 bg-accent-tint py-1 text-xs text-accent-text ring-accent/20" onClick={() => setMarketFilters(p.clear(filters))}>
              {p.label} <X size={13} aria-label="ukloni" />
            </button>
          ))}
        </div>
        {!parts.length && <p className="mt-2 px-1 text-sm text-text-muted">Celo tržište. Suzi ga filterima: marka i model, godište, menjač, gorivo…</p>}

        {market.error ? (
          <ErrorBox message={market.error} onRetry={market.reload} />
        ) : !m ? (
          <Spinner />
        ) : m.active + m.removed === 0 ? (
          <Empty emoji="🔍" title="Nema oglasa za izabrane filtere">
            Proširi filtere da bi video cene, brzinu prodaje i trend.
          </Empty>
        ) : (
          <>
            {m.active < 10 && (
              <p className="mt-4 rounded-xl bg-surface-2 p-3 text-sm text-text-muted ring-1 ring-border">
                ⚠️ Malo podataka: samo {formatInt(m.active)} na prodaju. Brojke su okvirne, proširi filtere za pouzdaniju sliku.
              </p>
            )}
            <div className="mt-4 grid grid-cols-3 gap-2">
              <Stat label="Na prodaju" value={formatInt(m.active)} hint={`${formatInt(m.removed)} skinuto`} />
              <Stat label="Srednja cena" value={m.medianPrice !== null ? `${compact(m.medianPrice)} €` : '–'} />
              <Stat
                label="Do prodaje"
                value={m.timeOnMarket.medianDays !== null ? `${m.timeOnMarket.medianDays} d` : '–'}
                hint={m.timeOnMarket.medianDays === null ? 'još se meri' : `${m.timeOnMarket.sold} ${plural(m.timeOnMarket.sold, 'prodat', 'prodata', 'prodatih')}`}
              />
            </div>

            {scatter.length >= 5 && (
              <Section title="Cena prema…" action={<Segmented label="Osa" value={axis} onChange={setAxis} options={[['year', 'godištu'], ['km', 'kilometraži']]} />}>
                <div className="card p-3">
                  <Scatter
                    label={`Cena prema ${axis === 'year' ? 'godištu' : 'kilometraži'}`}
                    points={scatter}
                    xFmt={(v) => (axis === 'year' ? String(Math.round(v)) : `${compact(v)}`)}
                    yFmt={(v) => `${compact(v)}€`}
                  />
                  <p className="mt-1 text-center text-xs text-text-muted">Plavo: na prodaju · sivo: skinuto u poslednjih 90 dana</p>
                </div>
              </Section>
            )}

            {m.byYear.length > 0 && (
              <Section title="Srednja cena po godištu">
                <div className="card p-3">
                  <RangeChart label="Srednja cena po godištu" rows={m.byYear.slice(-15).reverse().map((r) => ({ ...r, label: String(r.year) }))} />
                  <p className="mt-2 text-xs text-text-muted">Traka: srednja polovina cena · crta: medijana · desno: broj oglasa</p>
                </div>
              </Section>
            )}

            <Section title="Trend (nedeljno)">
              <div className="card p-3">
                {m.trend.length >= 2 ? (
                  <>
                    <LineChart label="Srednja cena po nedelji" points={m.trend.filter((t) => t.medianPrice !== null).map((t) => ({ x: t.week, y: t.medianPrice! }))} xFmt={(v) => date(v).slice(0, -5)} yFmt={(v) => `${compact(v)}€`} />
                    <p className="mt-1 text-center text-xs text-text-muted">
                      Srednja cena · sada {formatInt(m.trend.at(-1)!.active)} na prodaju (pre {m.trend.length - 1} ned.: {formatInt(m.trend[0]!.active)})
                    </p>
                  </>
                ) : (
                  <p className="py-4 text-center text-sm text-text-muted">📈 Trend se gradi: pratimo cene od {m.trendSince ? date(m.trendSince) : 'danas'}. Vrati se za nedelju-dve.</p>
                )}
              </div>
            </Section>
          </>
        )}

        <Section title="Najveća pojeftinjenja (7 dana)">
          {drops.data && !drops.data.length ? (
            <p className="card p-4 text-sm text-text-muted">Nema pojeftinjenja u poslednjih 7 dana. Prodavci su tvrdoglavi. 🫠</p>
          ) : (
            <div className="space-y-2.5">
              {(drops.data ?? []).slice(0, 15).map((d) => (
                <ListingCard
                  key={d.listing.id}
                  card={d.listing}
                  extra={
                    <p className="mt-1 text-xs font-bold text-good-text">
                      📉 {formatPrice(d.oldPrice, d.listing.currency)} → {formatPrice(d.newPrice, d.listing.currency)} ({percentChange(d.oldPrice, d.newPrice)}%)
                    </p>
                  }
                />
              ))}
            </div>
          )}
        </Section>
      </main>
      <FilterSheet
        open={filtersOpen}
        market
        value={filters}
        homeCity={me?.homeCity ?? 'Beograd'}
        onClose={() => setFiltersOpen(false)}
        onApply={(next) => {
          setMarketFilters(next);
          setFiltersOpen(false);
        }}
      />
    </div>
  );
}
