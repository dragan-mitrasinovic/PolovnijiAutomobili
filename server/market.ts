import { type Filters, type SimilarCar, toMarketFilters, toSimilarFilters } from '../shared/filters';
import { byYear, median, percentileOf, quantile, roundPrice, timeOnMarket, weeklyTrend, type TimelinePoint } from '../shared/stats';
import { DAY } from '../shared/time';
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

function sampleEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const step = items.length / max;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * step)]!);
}

function listedAt(rows: readonly MarketRow[], at: readonly number[]): number[] {
  const firstAtOrAfter = (t: number) => {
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
    // Each listing contributes to the half-open interval [publication, removal).
    const start = firstAtOrAfter(r.published_at ?? r.first_seen_at);
    const end = r.removed_at === null ? at.length : firstAtOrAfter(r.removed_at);
    if (start < end) {
      diff[start]!++;
      diff[end]!--;
    }
  }
  let n = 0;
  return at.map((_, i) => (n += diff[i]!));
}

const TIMELINE_MAX = 5000;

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
  const points = sampleEvenly(
    rows
      .filter((r) => r.price !== null && r.year !== null && r.mileage !== null && (r.status === 'active' || r.removed_at! > now - 90 * DAY))
      .map((r) => ({ id: r.id, year: r.year!, mileage: r.mileage!, price: r.price!, active: r.status === 'active' })),
    SCATTER_MAX,
  );

  const sample = sampleEvenly(rows, timelineMax);
  const events = new Map<number, { at: number; old_value: number | null; new_value: number | null }[]>();
  if (sample.length) {
    for (const e of store.all<{ listing_id: number; at: number; old_value: number | null; new_value: number | null }>(
      // Unary + keeps SQLite on the per-listing index.
      `SELECT listing_id, at, old_value, new_value FROM listing_events
       WHERE +kind = 'price' AND listing_id IN (SELECT value FROM json_each(?)) ORDER BY listing_id, at`,
      JSON.stringify(sample.map((r) => r.id)),
    )) {
      const history = events.get(e.listing_id);
      if (history) history.push(e);
      else events.set(e.listing_id, [e]);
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
    // Sample prices, not inventory counts.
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
      ...sampleEvenly(
        others.filter((o) => o.mileage !== null).map((o) => ({ price: o.price, mileage: o.mileage!, year: o.year })),
        300,
      ),
      ...(l.mileage !== null ? [{ price: l.price, mileage: l.mileage, year: l.year, self: true as const }] : []),
    ],
  };
}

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
