import { z } from 'zod';
import { formatInt } from './format';
import { cleanLine, fold } from './text';

// These values must match PA's listing text.
export const FUELS = [
  'Benzin',
  'Dizel',
  'Benzin + Gas (TNG)',
  'Benzin + Metan (CNG)',
  'Hibridni pogon (benzin)',
  'Hibridni pogon (dizel)',
  'Plug-in hibrid',
  'Hibridni pogon',
  'Električni pogon',
] as const;
export const CHASSIS = [
  'Limuzina',
  'Hečbek',
  'Karavan',
  'Kupe',
  'Kabriolet/Roadster',
  'Monovolumen (MiniVan)',
  'Džip/SUV',
  'Pickup',
] as const;
export const DRIVES = ['Prednji', 'Zadnji', '4x4', '4x4 reduktor'] as const;
export const COLORS = [
  'Bela',
  'Perla bela',
  'Bež',
  'Bordo',
  'Braon',
  'Crna',
  'Crvena',
  'Kameleon',
  'Krem',
  'Ljubičasta',
  'Narandžasta',
  'Plava',
  'Siva',
  'Smeđa',
  'Srebrna',
  'Tirkiz',
  'Teget',
  'Zelena',
  'Zlatna',
  'Žuta',
  'Roze',
] as const;
export const CONDITIONS = [
  'Prvi vlasnik',
  'Kupljen nov u Srbiji',
  'Servisna knjiga',
  'Garancija',
  'Garažiran',
  'Rezervni ključ',
] as const;

export const SORTS = {
  newest: 'Najnoviji',
  price_asc: 'Najjeftiniji',
  price_desc: 'Najskuplji',
  km_asc: 'Najmanje km',
  year_desc: 'Najnovije godište',
  year_asc: 'Najstarije godište',
  power_desc: 'Najjači',
  drop_desc: 'Najveće pojeftinjenje',
} as const;
export type Sort = keyof typeof SORTS;
export const SORT_KEYS = Object.keys(SORTS) as [Sort, ...Sort[]];

export const LIMITS = { name: 60, keywords: 200, note: 2000, searchName: 60, feedback: 4000 } as const;

const MAX_INT = 100_000_000;
const num = z.number().int().min(0).max(MAX_INT).nullable().default(null);
const label = z.string().min(1).max(60);
const keywordList = z.string().max(LIMITS.keywords * 2).transform(cleanLine).pipe(z.string().max(LIMITS.keywords)).default('');

export const carSchema = z.object({
  brand: label,
  /** Empty: every model of the brand. */
  models: z.array(label).max(60).default([]),
});

export const filtersSchema = z.object({
  cars: z.array(carSchema).max(12).default([]),
  priceFrom: num,
  priceTo: num,
  yearFrom: num,
  yearTo: num,
  kmFrom: num,
  kmTo: num,
  /** Horsepower (KS), not PA's kW. */
  powerFrom: num,
  powerTo: num,
  ccFrom: num,
  ccTo: num,
  fuels: z.array(z.enum(FUELS)).max(FUELS.length).default([]),
  gearbox: z.enum(['any', 'manual', 'automatic']).default('any'),
  chassis: z.array(z.enum(CHASSIS)).max(CHASSIS.length).default([]),
  drives: z.array(z.enum(DRIVES)).max(DRIVES.length).default([]),
  emissionMin: z.number().int().min(1).max(6).nullable().default(null),
  colors: z.array(z.enum(COLORS)).max(COLORS.length).default([]),
  conditions: z.array(z.enum(CONDITIONS)).max(CONDITIONS.length).default([]),
  damaged: z.enum(['any', 'no', 'yes']).default('any'),
  registered: z.boolean().default(false),
  seller: z.enum(['any', 'dealer', 'private']).default('any'),
  /** From the user's home city, straight line. */
  maxDistanceKm: z.number().int().min(1).max(1000).nullable().default(null),
  keywords: keywordList,
  exclude: keywordList,
  postedWithinDays: z.number().int().min(1).max(365).nullable().default(null),
  priceDropped: z.boolean().default(false),
  withPrice: z.boolean().default(false),
  status: z.enum(['active', 'removed', 'all']).default('active'),
});

export type Filters = z.infer<typeof filtersSchema>;
export type FiltersInput = z.input<typeof filtersSchema>;

export const DEFAULT_FILTERS: Filters = filtersSchema.parse({});

export function normalizeFilters(input: unknown): Filters {
  const parsed = filtersSchema.safeParse(input ?? {});
  return parsed.success ? parsed.data : DEFAULT_FILTERS;
}

// Recency and price-drop filters would bias market statistics.
export function toMarketFilters(f: Filters): Filters {
  return { ...f, status: DEFAULT_FILTERS.status, postedWithinDays: null, priceDropped: false };
}

export const SIMILAR_TOGGLES = ['year', 'gearbox', 'fuel', 'chassis', 'km', 'power'] as const;
export type SimilarToggle = (typeof SIMILAR_TOGGLES)[number];

export interface SimilarCar {
  brand: string;
  model: string;
  year: number | null;
  mileage: number | null;
  fuel: string | null;
  gearbox: string | null;
  powerHp: number | null;
  chassis: string | null;
}

const gearboxOf = (g: string | null) => (g?.startsWith('Automatski') ? 'automatic' : g?.startsWith('Manuelni') ? 'manual' : null);
const isFuel = (v: string | null): v is (typeof FUELS)[number] => (FUELS as readonly (string | null)[]).includes(v);
const isChassis = (v: string | null): v is (typeof CHASSIS)[number] => (CHASSIS as readonly (string | null)[]).includes(v);
const roundTo = (n: number, step: number) => Math.round(n / step) * step;
const kmRange = (km: number) => [roundTo(km * 0.75, 1000), roundTo(km * 1.25, 1000)] as const;
const powerRange = (hp: number) => [roundTo(hp * 0.85, 5), roundTo(hp * 1.15, 5)] as const;

// Compare prices without restricting the price range itself.
export function toSimilarFilters(f: Filters): Filters {
  return { ...f, priceFrom: null, priceTo: null, colors: [], postedWithinDays: null, priceDropped: false, withPrice: true, status: 'active' };
}

function toggleFields(car: SimilarCar, key: SimilarToggle): { on: Partial<Filters>; off: Partial<Filters> } | null {
  switch (key) {
    case 'year':
      return car.year === null ? null : { on: { yearFrom: car.year, yearTo: car.year }, off: { yearFrom: car.year - 1, yearTo: car.year + 1 } };
    case 'gearbox': {
      const g = gearboxOf(car.gearbox);
      return g ? { on: { gearbox: g }, off: { gearbox: 'any' } } : null;
    }
    case 'fuel':
      return isFuel(car.fuel) ? { on: { fuels: [car.fuel] }, off: { fuels: [] } } : null;
    case 'chassis':
      return isChassis(car.chassis) ? { on: { chassis: [car.chassis] }, off: { chassis: [] } } : null;
    case 'km': {
      if (car.mileage === null || car.mileage < 1000) return null;
      const [kmFrom, kmTo] = kmRange(car.mileage);
      return { on: { kmFrom, kmTo }, off: { kmFrom: null, kmTo: null } };
    }
    case 'power': {
      if (car.powerHp === null || car.powerHp <= 0) return null;
      const [powerFrom, powerTo] = powerRange(car.powerHp);
      return { on: { powerFrom, powerTo }, off: { powerFrom: null, powerTo: null } };
    }
  }
}

const sameFields = (f: Filters, part: Partial<Filters>) => Object.entries(part).every(([k, v]) => JSON.stringify(f[k as keyof Filters]) === JSON.stringify(v));

export function similarToggles(car: SimilarCar): { key: SimilarToggle; label: string }[] {
  const labels: Record<SimilarToggle, () => string> = {
    year: () => `Samo ${car.year}. godište`,
    gearbox: () => (gearboxOf(car.gearbox) === 'automatic' ? 'Samo automatik' : 'Samo manuelni'),
    fuel: () => car.fuel!,
    chassis: () => car.chassis!,
    km: () => kmRange(car.mileage!).map(formatInt).join('–') + ' km',
    power: () => powerRange(car.powerHp!).join('–') + ' KS',
  };
  return SIMILAR_TOGGLES.filter((k) => toggleFields(car, k)).map((key) => ({ key, label: labels[key]() }));
}

export function similarToggleOn(car: SimilarCar, f: Filters, key: SimilarToggle): boolean {
  const fields = toggleFields(car, key);
  return fields !== null && sameFields(f, fields.on);
}

export function setSimilarToggle(car: SimilarCar, f: Filters, key: SimilarToggle, on: boolean): Filters {
  const fields = toggleFields(car, key);
  return fields ? { ...f, ...(on ? fields.on : fields.off) } : f;
}

export function similarFilters(car: SimilarCar, on: readonly SimilarToggle[] = []): Filters {
  let f = toSimilarFilters({ ...DEFAULT_FILTERS, cars: [{ brand: car.brand, models: [car.model] }] });
  for (const key of SIMILAR_TOGGLES) f = setSimilarToggle(car, f, key, on.includes(key));
  return f;
}

export function phrases(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,;\n]/)
        .map((p) => fold(p).replace(/["*^():]/g, ' ').replace(/\s+/g, ' ').trim())
        .filter((p) => p.length >= 2),
    ),
  ].slice(0, 10);
}

function range(from: number | null, to: number | null, unit: string, fmt: (n: number) => string = formatInt): string | null {
  if (from === null) return to === null ? null : `do ${fmt(to)} ${unit}`;
  if (to === null) return `od ${fmt(from)} ${unit}`;
  return from === to ? `${fmt(from)} ${unit}` : `${fmt(from)}–${fmt(to)} ${unit}`;
}

export interface FilterPart {
  label: string;
  clear: (f: Filters) => Filters;
}

export function filterParts(f: Filters): FilterPart[] {
  const out: FilterPart[] = [];
  const add = (label: string, clear: (f: Filters) => Filters) => out.push({ label, clear });
  const reset = <K extends keyof Filters>(...keys: K[]) => (current: Filters) => {
    const next = { ...current };
    for (const key of keys) next[key] = DEFAULT_FILTERS[key];
    return next;
  };
  for (const car of f.cars) {
    add(car.models.length ? `${car.brand} ${car.models.join(', ')}` : car.brand, (x) => ({ ...x, cars: x.cars.filter((c) => c.brand !== car.brand) }));
  }
  const ranges = [
    [range(f.priceFrom, f.priceTo, '€'), reset('priceFrom', 'priceTo')],
    [range(f.yearFrom, f.yearTo, 'god.', String), reset('yearFrom', 'yearTo')],
    [range(f.kmFrom, f.kmTo, 'km'), reset('kmFrom', 'kmTo')],
    [range(f.powerFrom, f.powerTo, 'KS'), reset('powerFrom', 'powerTo')],
    [range(f.ccFrom, f.ccTo, 'cm³'), reset('ccFrom', 'ccTo')],
  ] as const;
  for (const [label, clear] of ranges) if (label) add(label, clear);
  if (f.fuels.length) add(f.fuels.join(', '), reset('fuels'));
  if (f.gearbox !== 'any') add(f.gearbox === 'manual' ? 'Manuelni' : 'Automatik', reset('gearbox'));
  if (f.chassis.length) add(f.chassis.join(', '), reset('chassis'));
  if (f.drives.length) add(f.drives.join(', '), reset('drives'));
  if (f.emissionMin) add(`Euro ${f.emissionMin}+`, reset('emissionMin'));
  if (f.colors.length) add(f.colors.join(', '), reset('colors'));
  for (const c of f.conditions) add(c, (x) => ({ ...x, conditions: x.conditions.filter((y) => y !== c) }));
  if (f.damaged !== 'any') add(f.damaged === 'no' ? 'Neoštećen' : 'Oštećen', reset('damaged'));
  if (f.registered) add('Registrovan', reset('registered'));
  if (f.seller !== 'any') add(f.seller === 'dealer' ? 'Plac' : 'Privatno lice', reset('seller'));
  if (f.maxDistanceKm) add(`do ${f.maxDistanceKm} km od kuće`, reset('maxDistanceKm'));
  for (const p of phrases(f.keywords)) add(`„${p}“`, reset('keywords'));
  for (const p of phrases(f.exclude)) add(`bez „${p}“`, reset('exclude'));
  if (f.postedWithinDays) add(f.postedWithinDays === 1 ? 'poslednja 24 h' : `poslednjih ${f.postedWithinDays} dana`, reset('postedWithinDays'));
  if (f.priceDropped) add('Pojeftinili', reset('priceDropped'));
  if (f.withPrice) add('Samo sa cenom', reset('withPrice'));
  if (f.status === 'removed') add('Arhiva (uklonjeni)', reset('status'));
  if (f.status === 'all') add('Aktivni + arhiva', reset('status'));
  return out;
}

export function describeFilters(f: Filters): string[] {
  return filterParts(f).map((p) => p.label);
}

export function activeFilterCount(f: Filters): number {
  return filterParts(f).length;
}

export function suggestName(f: Filters): string {
  const parts = describeFilters(f);
  const name = parts.slice(0, 3).join(' · ') || 'Svi automobili';
  return name.length > LIMITS.searchName ? `${name.slice(0, LIMITS.searchName - 1).trimEnd()}…` : name;
}
