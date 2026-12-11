import { z } from 'zod';
import { cleanLine, fold } from './text';

// Option values are the texts PA itself uses in listings, so filters compare them as they are.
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
/** The "stanje" tags worth filtering on (a car must have all the chosen ones). */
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
  /** Horsepower (KS), which is what people quote, even though PA's own filter is in kW. */
  powerFrom: num,
  powerTo: num,
  ccFrom: num,
  ccTo: num,
  fuels: z.array(z.enum(FUELS)).max(FUELS.length).default([]),
  gearbox: z.enum(['any', 'manual', 'automatic']).default('any'),
  chassis: z.array(z.enum(CHASSIS)).max(CHASSIS.length).default([]),
  drives: z.array(z.enum(DRIVES)).max(DRIVES.length).default([]),
  /** Euro norm 1–6 or better. */
  emissionMin: z.number().int().min(1).max(6).nullable().default(null),
  colors: z.array(z.enum(COLORS)).max(COLORS.length).default([]),
  conditions: z.array(z.enum(CONDITIONS)).max(CONDITIONS.length).default([]),
  damaged: z.enum(['any', 'no', 'yes']).default('any'),
  registered: z.boolean().default(false),
  seller: z.enum(['any', 'dealer', 'private']).default('any'),
  /** From the user's home city, straight line. */
  maxDistanceKm: z.number().int().min(1).max(1000).nullable().default(null),
  /** Comma-separated phrases that must all appear in the title or description. */
  keywords: z.string().max(LIMITS.keywords * 2).transform(cleanLine).pipe(z.string().max(LIMITS.keywords)).default(''),
  /** Comma-separated phrases none of which may appear. */
  exclude: z.string().max(LIMITS.keywords * 2).transform(cleanLine).pipe(z.string().max(LIMITS.keywords)).default(''),
  postedWithinDays: z.number().int().min(1).max(365).nullable().default(null),
  priceDropped: z.boolean().default(false),
  withPrice: z.boolean().default(false),
  status: z.enum(['active', 'removed', 'all']).default('active'),
});

export type Filters = z.infer<typeof filtersSchema>;
export type FiltersInput = z.input<typeof filtersSchema>;

export const DEFAULT_FILTERS: Filters = filtersSchema.parse({});

/** Unknown or broken input (e.g. an old saved filter in localStorage) becomes the defaults rather than an error. */
export function normalizeFilters(input: unknown): Filters {
  const parsed = filtersSchema.safeParse(input ?? {});
  return parsed.success ? parsed.data : DEFAULT_FILTERS;
}

/**
 * The filters as the market view uses them: it always looks at active and removed cars, and filters on when a car
 * was posted or whether it got cheaper would skew the statistics, so those are reset.
 */
export function toMarketFilters(f: Filters): Filters {
  return { ...f, status: DEFAULT_FILTERS.status, postedWithinDays: null, priceDropped: false };
}

/** Ways to narrow down which cars count as "similar" to a listing, on top of the same brand, model and year ±1. */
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

/**
 * The filters a listing's market position compares with: active cars with a price, never limited by price (that's
 * what is being compared), colour, posting date or price drops.
 */
export function toSimilarFilters(f: Filters): Filters {
  return { ...f, priceFrom: null, priceTo: null, colors: [], postedWithinDays: null, priceDropped: false, withPrice: true, status: 'active' };
}

/** Each toggle's filter fields when it's on, and when it's off (as in the default comparison). */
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

/** The toggles that make sense for this car (the ones its own data allows), each with a short Serbian label. */
export function similarToggles(car: SimilarCar): { key: SimilarToggle; label: string }[] {
  const labels: Record<SimilarToggle, () => string> = {
    year: () => `Samo ${car.year}. godište`,
    gearbox: () => (gearboxOf(car.gearbox) === 'automatic' ? 'Samo automatik' : 'Samo manuelni'),
    fuel: () => car.fuel!,
    chassis: () => car.chassis!,
    km: () => kmRange(car.mileage!).map(fmtInt).join('–') + ' km',
    power: () => powerRange(car.powerHp!).join('–') + ' KS',
  };
  return SIMILAR_TOGGLES.filter((k) => toggleFields(car, k)).map((key) => ({ key, label: labels[key]() }));
}

/** Whether a toggle is on in these filters (its fields are exactly what the toggle sets). */
export function similarToggleOn(car: SimilarCar, f: Filters, key: SimilarToggle): boolean {
  const t = toggleFields(car, key);
  return t !== null && sameFields(f, t.on);
}

/** The filters with one toggle turned on or off; the rest stays as it is. */
export function setSimilarToggle(car: SimilarCar, f: Filters, key: SimilarToggle, on: boolean): Filters {
  const t = toggleFields(car, key);
  return t ? { ...f, ...(on ? t.on : t.off) } : f;
}

/**
 * The filters for cars similar to this one: same brand and model, year ±1, active, with a price, narrowed by the
 * chosen toggles. Toggles the car's data doesn't allow (see `similarToggles`) are ignored.
 */
export function similarFilters(car: SimilarCar, on: readonly SimilarToggle[] = []): Filters {
  let f = toSimilarFilters({ ...DEFAULT_FILTERS, cars: [{ brand: car.brand, models: [car.model] }] });
  for (const key of SIMILAR_TOGGLES) f = setSimilarToggle(car, f, key, on.includes(key));
  return f;
}

/** Up to 10 folded phrases from a comma-separated list; tiny fragments are ignored. */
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

const fmtInt = (n: number) => n.toLocaleString('sr-Latn-RS');

function range(from: number | null, to: number | null, unit: string, fmt: (n: number) => string = fmtInt): string | null {
  if (from === null && to === null) return null;
  if (from !== null && to !== null) return from === to ? `${fmt(from)} ${unit}` : `${fmt(from)}–${fmt(to)} ${unit}`;
  return from !== null ? `od ${fmt(from)} ${unit}` : `do ${fmt(to!)} ${unit}`;
}

export interface FilterPart {
  label: string;
  /** The filters without this one. */
  clear: (f: Filters) => Filters;
}

/** The active filters as short Serbian labels, each with a way to remove just that filter. */
export function filterParts(f: Filters): FilterPart[] {
  const out: FilterPart[] = [];
  const add = (label: string, clear: (f: Filters) => Filters) => out.push({ label, clear });
  const reset = <K extends keyof Filters>(...keys: K[]) => (x: Filters) => ({ ...x, ...Object.fromEntries(keys.map((k) => [k, DEFAULT_FILTERS[k]])) });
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

/** Short Serbian labels for the active filters, e.g. ["Volkswagen Golf 7", "do 8.000 €", "Dizel"]. */
export function describeFilters(f: Filters): string[] {
  return filterParts(f).map((p) => p.label);
}

/** How many filters differ from the defaults (for the filter button badge). */
export function activeFilterCount(f: Filters): number {
  return describeFilters(f).length;
}

/** A default name for a saved search. */
export function suggestName(f: Filters): string {
  const parts = describeFilters(f);
  const name = parts.slice(0, 3).join(' · ') || 'Svi automobili';
  return name.length > LIMITS.searchName ? `${name.slice(0, LIMITS.searchName - 1).trimEnd()}…` : name;
}
