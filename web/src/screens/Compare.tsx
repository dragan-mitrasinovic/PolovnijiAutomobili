import { X } from 'lucide-react';
import { formatPrice } from '../../../shared/format';
import type { ListingCard, MarketPositionDTO } from '../../../shared/types';
import { Photo } from '../components/Photo';
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { useGet } from '../lib/data';
import { Link, back } from '../lib/router';
import { compareState } from '../lib/state';
import { useStore } from '../lib/store';
import { ago } from '../lib/time';

type CompareItem = ListingCard & {
  drive: string | null;
  emission: number | null;
  color: string | null;
  damaged: string | null;
  registration: string | null;
  doors: string | null;
  seats: string | null;
  conditions: string[];
  equipment: string[];
  safety: string[];
  market: MarketPositionDTO | null;
};

interface Row {
  label: string;
  value: (c: CompareItem) => string;
  /** Picks the best car on this row (highlighted). */
  best?: (c: CompareItem) => number | null;
  better?: 'low' | 'high';
}

const ROWS: Row[] = [
  { label: 'Cena', value: (c) => formatPrice(c.price, c.currency), best: (c) => c.price, better: 'low' },
  { label: 'Prema tržištu', value: (c) => (c.market ? `jeftiniji od ${100 - c.market.percentile}%` : '–'), best: (c) => (c.market ? c.market.percentile : null), better: 'low' },
  { label: 'Godište', value: (c) => (c.year ? `${c.year}.` : '–'), best: (c) => c.year, better: 'high' },
  { label: 'Kilometraža', value: (c) => (c.mileage !== null ? `${c.mileage.toLocaleString('sr-Latn-RS')} km` : '–'), best: (c) => c.mileage, better: 'low' },
  { label: 'Snaga', value: (c) => (c.powerHp ? `${c.powerHp} KS` : '–'), best: (c) => c.powerHp, better: 'high' },
  { label: 'Kubikaža', value: (c) => (c.engineCc ? `${c.engineCc} cm³` : '–') },
  { label: 'Gorivo', value: (c) => c.fuel ?? '–' },
  { label: 'Menjač', value: (c) => c.gearbox ?? '–' },
  { label: 'Karoserija', value: (c) => c.chassis ?? '–' },
  { label: 'Pogon', value: (c) => c.drive ?? '–' },
  { label: 'Euro', value: (c) => (c.emission ? `Euro ${c.emission}` : '–'), best: (c) => c.emission, better: 'high' },
  { label: 'Registracija', value: (c) => c.registration ?? '–' },
  { label: 'Oštećenje', value: (c) => c.damaged ?? '–' },
  { label: 'Boja', value: (c) => c.color ?? '–' },
  { label: 'Stanje', value: (c) => (c.conditions.length ? c.conditions.join(', ') : '–'), best: (c) => c.conditions.length, better: 'high' },
  { label: 'Oprema', value: (c) => `${c.equipment.length + c.safety.length} stavki`, best: (c) => c.equipment.length + c.safety.length, better: 'high' },
  { label: 'Mesto', value: (c) => [c.city, c.distanceKm ? `${c.distanceKm} km` : null].filter(Boolean).join(' · ') || '–', best: (c) => c.distanceKm, better: 'low' },
  { label: 'Objavljen', value: (c) => ago(c.publishedAt) },
];

export function CompareScreen() {
  const ids = useStore(compareState);
  const { data, error, reload } = useGet<CompareItem[]>(ids.length ? `/api/compare?ids=${ids.join(',')}` : null);
  const items = (data ?? []).filter((c) => ids.includes(c.id));
  const bestOf = (row: Row): number | null => {
    if (!row.best || items.length < 2) return null;
    const vals = items.map((c) => row.best!(c)).filter((v): v is number => v !== null);
    if (vals.length < 2) return null;
    return row.better === 'low' ? Math.min(...vals) : Math.max(...vals);
  };
  return (
    <div className="pb-28">
      <PageHeader title="Poređenje" onBack={() => back()}>
        {ids.length > 0 && (
          <button type="button" className="btn-ghost px-2 text-sm" onClick={() => compareState.set([])}>
            Očisti
          </button>
        )}
      </PageHeader>
      {!ids.length ? (
        <Empty emoji="⚖️" title="Nema ništa za poređenje">
          Na oglasu dodirni „Uporedi“ (do 4 auta), pa se vrati ovde.
        </Empty>
      ) : error ? (
        <ErrorBox message={error} onRetry={reload} />
      ) : !data ? (
        <Spinner />
      ) : (
        <div className="overflow-x-auto px-4 pt-3">
          <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 w-24 bg-page" />
                {items.map((c) => (
                  <th key={c.id} className="w-40 px-1.5 pb-2 align-top font-normal">
                    <div className="relative">
                      <Link href={`/oglas/${c.id}`}>
                        <Photo src={c.image} size="370x278" className="aspect-[4/3] w-40 rounded-xl" />
                        <p className="mt-1.5 line-clamp-2 text-left text-[13px] leading-snug font-semibold text-text">{c.title}</p>
                      </Link>
                      <button
                        type="button"
                        className="absolute top-1 right-1 rounded-full bg-black/55 p-1 text-white"
                        aria-label={`Ukloni ${c.title} iz poređenja`}
                        onClick={() => compareState.set((s) => s.filter((x) => x !== c.id))}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => {
                const best = bestOf(row);
                return (
                  <tr key={row.label}>
                    <th scope="row" className="sticky left-0 z-10 border-t border-border bg-page py-2 pr-2 text-left text-xs font-semibold text-text-muted">
                      {row.label}
                    </th>
                    {items.map((c) => {
                      const win = best !== null && row.best?.(c) === best;
                      return (
                        <td key={c.id} className={`border-t border-border px-1.5 py-2 align-top ${win ? 'font-bold text-good-text' : 'text-text'}`}>
                          {win ? '🏆 ' : ''}
                          {row.value(c)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
