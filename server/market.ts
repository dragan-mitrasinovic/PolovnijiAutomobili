import { byYear, median, percentileOf, roundPrice, timeOnMarket, weeklyTrend, quantile, type TimelinePoint } from '../shared/stats';
import { type Filters, type SimilarCar, toMarketFilters, toSimilarFilters } from '../shared/filters';
import type { MarketDTO, MarketPositionDTO } from '../shared/types';
import type { Store } from './db';
import { type SearchCtx, buildWhere } from './search';

const SCATTER_MAX = 1200;

interface MarketRow {
  id: number;
  year: number | null;
  mileage: number | null;
  price: number | null;
  status: 'active' | 'removed';
  published_at: number | null;
  first_seen_at: number;
  removed_at: number | null;
  vehicle_since: number | null;
}

/** Evenly thins a list down to `max` items (keeps the chart readable and the response small). */
function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const step = items.length / max;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * step)]!);
}

/** How many of the cars were listed at each of the (ascending) moments, as `weeklyTrend` counts them. */
function listedAt(rows: readonly MarketRow[], at: readonly number[]): number[] {
  // The first moment not before `t`.
  const from = (t: number) => {
    let lo = 0;
    let hi = at.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const diff = new Array<number>(at.length + 1).fill(0);
  for (const r of rows) {
    // Listed from its publishing (inclusive) until its removal (exclusive).
    const start = from(r.published_at ?? r.first_seen_at);
    const end = r.removed_at === null ? at.length : from(r.removed_at);
    if (start < end) {
      diff[start]!++;
      diff[end]!--;
    }
  }
  let n = 0;
  return at.map((_, i) => (n += diff[i]!));
}

/** Price histories (for the weekly median price) are read for at most this many cars, spread evenly. */
const TIMELINE_MAX = 5000;

/**
 * Market overview for any set of filters (no brand means the whole market), derived from all listings ever seen:
 * active and removed, including cars the user has hidden.
 */
export function market(store: Store, filters: Filters, ctx: SearchCtx, now: number, timelineMax = TIMELINE_MAX): MarketDTO {
  const f = toMarketFilters(filters);
  const where = buildWhere({ ...f, status: 'all' }, ctx, { hidden: true });
  const rows = store.all<MarketRow>(
    `SELECT l.id, l.year, l.mileage, l.price, l.status, l.published_at, l.first_seen_at, l.removed_at, l.vehicle_since FROM listings l
     WHERE ${where.sql} ORDER BY l.id`,
    ...where.params,
  );
  const active = rows.filter((r) => r.status === 'active');
  const priced = active.filter((r): r is MarketRow & { price: number; year: number } => r.price !== null && r.year !== null);
  const points = thin(
    rows
      .filter((r) => r.price !== null && r.year !== null && r.mileage !== null && (r.status === 'active' || r.removed_at! > now - 90 * 86_400_000))
      .map((r) => ({ id: r.id, year: r.year!, mileage: r.mileage!, price: r.price!, active: r.status === 'active' })),
    SCATTER_MAX,
  );

  const sample = thin(rows, timelineMax);
  const events = new Map<number, { at: number; old_value: number | null; new_value: number | null }[]>();
  if (sample.length) {
    for (const e of store.all<{ listing_id: number; at: number; old_value: number | null; new_value: number | null }>(
      // `+kind` keeps SQLite on the per-listing index instead of reading every price change there is.
      `SELECT listing_id, at, old_value, new_value FROM listing_events
       WHERE +kind = 'price' AND listing_id IN (SELECT value FROM json_each(?)) ORDER BY listing_id, at`,
      JSON.stringify(sample.map((r) => r.id)),
    )) {
      let list = events.get(e.listing_id);
      if (!list) events.set(e.listing_id, (list = []));
      list.push(e);
    }
  }
  const timeline: TimelinePoint[] = sample.map((r) => {
    const ev = events.get(r.id) ?? [];
    const start = r.published_at ?? r.first_seen_at;
    const initial = ev.length ? ev[0]!.old_value : r.price;
    return { publishedAt: start, removedAt: r.removed_at, prices: [{ at: start, price: initial }, ...ev.map((e) => ({ at: e.at, price: e.new_value }))] };
  });
  const since = store.kvGet<number>('collector.startedAt');
  let trend = since ? weeklyTrend(timeline, since, now) : [];
  if (sample.length < rows.length) {
    // The median price comes from the sample; how many cars were listed is counted over all of them.
    const counts = listedAt(rows, trend.map((t) => t.week));
    trend = trend.map((t, i) => ({ ...t, active: counts[i]! }));
  }
  const prices = priced.map((r) => r.price);
  const m = median(prices);
  return {
    filters: f,
    active: active.length,
    removed: rows.length - active.length,
    medianPrice: m === null ? null : roundPrice(m),
    points,
    byYear: byYear(priced),
    timeOnMarket: timeOnMarket(
      rows.map((r) => ({ since: r.vehicle_since ?? r.published_at ?? r.first_seen_at, removedAt: r.status === 'removed' ? r.removed_at : null })),
      now,
    ),
    trend,
    trendSince: since,
  };
}

/** Where a car's price sits among similar cars (see `toSimilarFilters` and `similarFilters`); hidden cars count too. */
export function marketPosition(
  store: Store,
  l: { id: number; price: number | null; year: number | null; mileage: number | null },
  filters: Filters,
  ctx: SearchCtx,
): MarketPositionDTO | null {
  if (l.price === null || l.year === null) return null;
  const where = buildWhere(toSimilarFilters(filters), ctx, { hidden: true });
  const others = store.all<{ price: number; mileage: number | null; year: number }>(
    `SELECT l.price, l.mileage, l.year FROM listings l WHERE ${where.sql} AND l.year IS NOT NULL AND l.id <> ?`,
    ...where.params,
    l.id,
  );
  if (others.length < 5) return null;
  const sorted = others.map((o) => o.price).sort((a, b) => a - b);
  return {
    count: others.length,
    median: roundPrice(quantile(sorted, 0.5)),
    p25: roundPrice(quantile(sorted, 0.25)),
    p75: roundPrice(quantile(sorted, 0.75)),
    percentile: percentileOf(l.price, sorted),
    points: [
      ...thin(
        others.filter((o) => o.mileage !== null).map((o) => ({ price: o.price, mileage: o.mileage!, year: o.year })),
        300,
      ),
      ...(l.mileage !== null ? [{ price: l.price, mileage: l.mileage, year: l.year, self: true as const }] : []),
    ],
  };
}

/** The car fields `similarFilters` looks at, from a listings row. */
export function similarCar(r: {
  brand: string;
  model: string;
  year: number | null;
  mileage: number | null;
  fuel: string | null;
  gearbox: string | null;
  power_hp: number | null;
  chassis: string | null;
}): SimilarCar {
  return { brand: r.brand, model: r.model, year: r.year, mileage: r.mileage, fuel: r.fuel, gearbox: r.gearbox, powerHp: r.power_hp, chassis: r.chassis };
}
