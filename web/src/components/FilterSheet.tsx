import { ChevronLeft, ChevronRight, Plus, Search as SearchIcon, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  CHASSIS,
  COLORS,
  CONDITIONS,
  DEFAULT_FILTERS,
  DRIVES,
  FUELS,
  type Filters,
  activeFilterCount,
} from '../../../shared/filters';
import { formatInt, plural } from '../../../shared/format';
import { fold } from '../../../shared/text';
import type { FacetsDTO, SearchResultDTO } from '../../../shared/types';
import { get } from '../lib/api';
import { useGet } from '../lib/data';
import { Sheet } from './Sheet';
import { ChipToggle, Segmented, Toggle } from './ui';

type Car = Filters['cars'][number];

function NumberPair({ label, from, to, onChange, unit, step }: { label: string; from: number | null; to: number | null; onChange: (from: number | null, to: number | null) => void; unit: string; step?: number }) {
  const parse = (v: string) => {
    const n = Number(v.replace(/[^\d]/g, ''));
    return v.trim() === '' || !Number.isFinite(n) ? null : Math.min(n, 100_000_000);
  };
  return (
    <div className="mt-4">
      <span className="label">{label}</span>
      <div className="flex items-center gap-2">
        <input className="field" inputMode="numeric" placeholder={`od (${unit})`} aria-label={`${label} od`} step={step} value={from ?? ''} onChange={(e) => onChange(parse(e.target.value), to)} />
        <span className="text-text-muted">–</span>
        <input className="field" inputMode="numeric" placeholder={`do (${unit})`} aria-label={`${label} do`} step={step} value={to ?? ''} onChange={(e) => onChange(from, parse(e.target.value))} />
      </div>
    </div>
  );
}

function Chips<T extends string>({ label, all, value, onChange }: { label: string; all: readonly T[]; value: T[]; onChange: (v: T[]) => void }) {
  return (
    <div className="mt-4">
      <span className="label">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {all.map((o) => (
          <ChipToggle key={o} on={value.includes(o)} onClick={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])}>
            {o}
          </ChipToggle>
        ))}
      </div>
    </div>
  );
}

/** Brand list, then a brand's models (none ticked = every model). */
function CarPicker({ facets, cars, onChange, onDone }: { facets: FacetsDTO | undefined; cars: Car[]; onChange: (cars: Car[]) => void; onDone: () => void }) {
  const [q, setQ] = useState('');
  const [mq, setMq] = useState('');
  const [brand, setBrand] = useState<string | null>(null);
  const brands = useMemo(() => (facets?.brands ?? []).filter((b) => fold(b.brand).includes(fold(q))), [facets, q]);
  const current = brand ? facets?.brands.find((b) => b.brand === brand) : undefined;
  const sel = brand ? cars.find((c) => c.brand === brand) : undefined;
  const models = (current?.models ?? []).filter((m) => fold(m.model).includes(fold(mq)));
  const openBrand = (b: string) => {
    setMq('');
    setBrand(b);
  };

  if (current) {
    const toggle = (model: string) => {
      const models = sel?.models ?? [];
      const next = models.includes(model) ? models.filter((m) => m !== model) : [...models, model];
      onChange([...cars.filter((c) => c.brand !== current.brand), { brand: current.brand, models: next }]);
    };
    return (
      <div>
        <button type="button" className="btn-ghost -ml-3" onClick={() => setBrand(null)}>
          <ChevronLeft size={18} /> Sve marke
        </button>
        <h3 className="mt-1 text-xl font-extrabold">{current.brand}</h3>
        <label className="mt-3 flex items-center justify-between rounded-xl bg-surface-2 px-3 py-3 ring-1 ring-border">
          <span className="font-semibold">Svi modeli ({formatInt(current.count)})</span>
          <input type="checkbox" className="size-5 accent-[var(--color-accent)]" checked={!!sel && sel.models.length === 0} onChange={() => onChange([...cars.filter((c) => c.brand !== current.brand), { brand: current.brand, models: [] }])} />
        </label>
        <div className="relative mt-3">
          <SearchIcon size={18} className="absolute top-1/2 left-3 -translate-y-1/2 text-text-muted" aria-hidden />
          <input className="field pl-10" placeholder="Traži model…" aria-label="Traži model" value={mq} onChange={(e) => setMq(e.target.value)} />
        </div>
        <ul className="mt-2 divide-y divide-border">
          {models.length === 0 && <li className="py-3 text-sm text-text-muted">Nijedan model ne odgovara pretrazi.</li>}
          {models.map((m) => (
            <li key={m.model}>
              <label className="flex items-center justify-between py-2.5">
                <span>
                  {m.model} <span className="text-sm text-text-muted">· {formatInt(m.count)}</span>
                </span>
                <input type="checkbox" className="size-5 accent-[var(--color-accent)]" checked={!!sel?.models.includes(m.model)} onChange={() => toggle(m.model)} />
              </label>
            </li>
          ))}
        </ul>
        <div className="sticky bottom-0 flex gap-2 bg-surface pt-3">
          {sel && (
            <button type="button" className="btn-soft flex-1" onClick={() => onChange(cars.filter((c) => c.brand !== current.brand))}>
              Ukloni marku
            </button>
          )}
          <button
            type="button"
            className="btn-primary flex-1"
            onClick={() => {
              // Nothing ticked yet: the brand with all its models.
              if (!sel) onChange([...cars, { brand: current.brand, models: [] }]);
              onDone();
            }}
          >
            Gotovo
          </button>
        </div>
      </div>
    );
  }
  return (
    <div>
      <button type="button" className="btn-ghost -ml-3" onClick={onDone}>
        <ChevronLeft size={18} /> Nazad na filtere
      </button>
      <div className="relative mt-1">
        <SearchIcon size={18} className="absolute top-1/2 left-3 -translate-y-1/2 text-text-muted" aria-hidden />
        <input className="field pl-10" placeholder="Traži marku…" aria-label="Traži marku" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ul className="mt-2 divide-y divide-border">
        {brands.map((b) => (
          <li key={b.brand}>
            <button type="button" className="flex w-full items-center justify-between py-3 text-left" onClick={() => openBrand(b.brand)}>
              <span className="font-medium">
                {b.brand} <span className="text-sm text-text-muted">· {formatInt(b.count)}</span>
              </span>
              <span className="flex items-center gap-1 text-sm text-accent-text">
                {cars.find((c) => c.brand === b.brand) ? '✓' : ''}
                <ChevronRight size={18} className="text-text-muted" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type FormOptions = {
  value: Filters;
  homeCity: string;
  /** For the market view: no filters on status, posting date or price drops, and the count is of cars for sale. */
  market?: boolean;
  /**
   * For a listing's market position: also no price (that's what is compared), colour or "with price" filters, and
   * resetting goes back to `defaults` (the car's default comparison).
   */
  similar?: boolean;
  /** What "Poništi" resets to. */
  defaults?: Filters;
};

/** The filters' draft, brand picker and fields, shown in a sheet (`FilterSheet`) or inline (`FilterPanel`). */
function useFilterForm({ value, homeCity, market = false, similar = false, defaults = DEFAULT_FILTERS, active, withCount }: FormOptions & { active: boolean; withCount: boolean }) {
  const noPosting = market || similar;
  const [f, setF] = useState(value);
  const [picking, setPicking] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const facets = useGet<FacetsDTO>(active ? '/api/facets' : null).data;

  useEffect(() => {
    if (!active || !withCount) return;
    let alive = true;
    const t = setTimeout(() => {
      get<SearchResultDTO>(`/api/listings?limit=1&f=${encodeURIComponent(JSON.stringify(f))}`)
        .then((r) => alive && setCount(r.total))
        .catch(() => alive && setCount(null));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [f, active, withCount]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const changed = similar ? JSON.stringify(f) !== JSON.stringify(defaults) : activeFilterCount(f) > 0;

  const body = picking ? (
    <CarPicker facets={facets} cars={f.cars} onChange={(cars) => set('cars', cars)} onDone={() => setPicking(false)} />
  ) : (
    <div className="pb-4">
      <span className="label">Marka i model</span>
      <div className="flex flex-wrap gap-1.5">
        {f.cars.map((c) => (
          <span key={c.brand} className="chip chip-on">
            {c.brand}
            {c.models.length ? `: ${c.models.join(', ')}` : ''}
            <button type="button" aria-label={`Ukloni ${c.brand}`} onClick={() => set('cars', f.cars.filter((x) => x.brand !== c.brand))}>
              <X size={14} />
            </button>
          </span>
        ))}
        <button type="button" className="chip" onClick={() => setPicking(true)}>
          <Plus size={15} /> {f.cars.length ? 'Još jedna marka' : 'Izaberi marku'}
        </button>
      </div>

      {!similar && <NumberPair label="Cena" unit="€" from={f.priceFrom} to={f.priceTo} onChange={(a, b) => setF({ ...f, priceFrom: a, priceTo: b })} />}
      <NumberPair label="Godište" unit="god." from={f.yearFrom} to={f.yearTo} onChange={(a, b) => setF({ ...f, yearFrom: a, yearTo: b })} />
      <NumberPair label="Kilometraža" unit="km" from={f.kmFrom} to={f.kmTo} onChange={(a, b) => setF({ ...f, kmFrom: a, kmTo: b })} />
      <NumberPair label="Snaga" unit="KS" from={f.powerFrom} to={f.powerTo} onChange={(a, b) => setF({ ...f, powerFrom: a, powerTo: b })} />
      <NumberPair label="Kubikaža" unit="cm³" from={f.ccFrom} to={f.ccTo} onChange={(a, b) => setF({ ...f, ccFrom: a, ccTo: b })} />

      <Chips label="Gorivo" all={FUELS} value={f.fuels} onChange={(v) => set('fuels', v)} />
      <div className="mt-4">
        <span className="label">Menjač</span>
        <Segmented label="Menjač" value={f.gearbox} onChange={(v) => set('gearbox', v)} options={[['any', 'Svejedno'], ['manual', 'Manuelni'], ['automatic', 'Automatik']]} />
      </div>
      <Chips label="Karoserija" all={CHASSIS} value={f.chassis} onChange={(v) => set('chassis', v)} />
      <Chips label="Pogon" all={DRIVES} value={f.drives} onChange={(v) => set('drives', v)} />
      <div className="mt-4">
        <span className="label">Emisiona klasa (najmanje)</span>
        <Segmented
          label="Emisiona klasa"
          value={String(f.emissionMin ?? 0)}
          onChange={(v) => set('emissionMin', v === '0' ? null : Number(v))}
          options={[['0', 'Sve'], ['3', 'Euro 3'], ['4', 'Euro 4'], ['5', 'Euro 5'], ['6', 'Euro 6']]}
        />
      </div>

      <div className="mt-4">
        <span className="label">Udaljenost od kuće ({homeCity})</span>
        <Segmented
          label="Udaljenost"
          value={String(f.maxDistanceKm ?? 0)}
          onChange={(v) => set('maxDistanceKm', v === '0' ? null : Number(v))}
          options={[['0', 'Svuda'], ['30', '30 km'], ['75', '75 km'], ['150', '150 km'], ['250', '250 km']]}
        />
      </div>
      <div className="mt-4">
        <span className="label">Prodavac</span>
        <Segmented label="Prodavac" value={f.seller} onChange={(v) => set('seller', v)} options={[['any', 'Svi'], ['private', 'Privatno'], ['dealer', 'Plac']]} />
      </div>
      <div className="mt-4">
        <span className="label">Oštećenje</span>
        <Segmented label="Oštećenje" value={f.damaged} onChange={(v) => set('damaged', v)} options={[['any', 'Svejedno'], ['no', 'Neoštećen'], ['yes', 'Oštećen']]} />
      </div>
      <Chips label="Stanje (mora sve izabrano)" all={CONDITIONS} value={f.conditions} onChange={(v) => set('conditions', v)} />
      {!similar && <Chips label="Boja" all={COLORS} value={f.colors} onChange={(v) => set('colors', v)} />}

      <div className="mt-4">
        <label className="label" htmlFor="kw">
          Ključne reči (sve moraju da se pojave)
        </label>
        <input id="kw" className="field" placeholder="npr. servisna knjiga, panorama" value={f.keywords} onChange={(e) => set('keywords', e.target.value)} />
      </div>
      <div className="mt-3">
        <label className="label" htmlFor="ex">
          Bez reči
        </label>
        <input id="ex" className="field" placeholder="npr. udaren, uvoz u dolasku" value={f.exclude} onChange={(e) => set('exclude', e.target.value)} />
      </div>
      {!noPosting && (
        <div className="mt-4">
          <span className="label">Objavljen</span>
          <Segmented
            label="Objavljen"
            value={String(f.postedWithinDays ?? 0)}
            onChange={(v) => set('postedWithinDays', v === '0' ? null : Number(v))}
            options={[['0', 'Bilo kad'], ['1', '24 h'], ['3', '3 dana'], ['7', '7 dana'], ['30', '30 dana']]}
          />
        </div>
      )}
      <div className="mt-3 divide-y divide-border">
        <Toggle label="Registrovan" hint="Registracija važi bar do danas" checked={f.registered} onChange={(v) => set('registered', v)} />
        {!noPosting && <Toggle label="Samo pojeftinjeni" hint="Cena je niža nego kad je prvi put viđen" checked={f.priceDropped} onChange={(v) => set('priceDropped', v)} />}
        {!similar && <Toggle label="Samo sa cenom" hint="Bez „Po dogovoru“" checked={f.withPrice} onChange={(v) => set('withPrice', v)} />}
      </div>
      {!noPosting && (
        <div className="mt-4">
          <span className="label">Koji oglasi</span>
          <Segmented label="Status" value={f.status} onChange={(v) => set('status', v)} options={[['active', 'Aktivni'], ['removed', 'Arhiva'], ['all', 'Svi']]} />
        </div>
      )}
    </div>
  );

  return { f, setF, picking, setPicking, count, changed, reset: () => setF(defaults), body, title: picking ? 'Marka i model' : 'Filteri' };
}

export function FilterSheet({ open, onApply, onClose, ...options }: FormOptions & { open: boolean; onApply: (f: Filters) => void; onClose: () => void }) {
  const { value, market = false, similar = false } = options;
  const { f, setF, picking, setPicking, count, changed, reset, body, title } = useFilterForm({ ...options, active: open, withCount: true });

  useEffect(() => {
    if (open) {
      setF(value);
      setPicking(false);
    }
  }, [open, value, setF, setPicking]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      full
      footer={
        picking ? undefined : (
          <div className="flex gap-2">
            <button type="button" className="btn-soft" onClick={reset} disabled={!changed}>
              Poništi
            </button>
            <button type="button" className="btn-primary flex-1" onClick={() => onApply(f)}>
              {similar
                ? `Uporedi${count === null ? '' : ` (${formatInt(count)} na prodaju)`}`
                : market
                ? `Analiziraj${count === null ? '' : ` (${formatInt(count)} na prodaju)`}`
                : count === null
                  ? 'Prikaži'
                  : `Prikaži ${formatInt(count)} ${plural(count, 'oglas', 'oglasa', 'oglasa')}`}
            </button>
          </div>
        )
      }
    >
      {body}
    </Sheet>
  );
}

const sameFilters = (a: Filters, b: Filters) => JSON.stringify(a) === JSON.stringify(b);

/** Always-visible filters for wide screens: each change applies by itself, after a short pause for typing. */
export function FilterPanel({ onApply, className = '', ...options }: FormOptions & { onApply: (f: Filters) => void; className?: string }) {
  const { value } = options;
  const { f, setF, picking, changed, reset, body, title } = useFilterForm({ ...options, active: true, withCount: false });

  // Changed from outside (a removed filter chip, editing a saved search): take it over, leaving the brand picker open.
  useEffect(() => setF((prev) => (sameFilters(prev, value) ? prev : value)), [value, setF]);

  useEffect(() => {
    if (sameFilters(f, value)) return;
    const t = setTimeout(() => onApply(f), 350);
    return () => clearTimeout(t);
  }, [f, value, onApply]);

  return (
    <aside aria-label="Filteri" className={`card flex flex-col overflow-hidden ${className}`}>
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-3 pb-2">
        <h2 className="text-lg font-bold text-text">{title}</h2>
        {!picking && (
          <button type="button" className="btn-ghost px-2 text-sm disabled:opacity-50" onClick={reset} disabled={!changed}>
            Poništi
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">{body}</div>
    </aside>
  );
}
