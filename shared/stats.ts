import { DAY } from './time';

/** Requires ascending values and a quantile in [0, 1]. */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return quantile([...values].sort((a, b) => a - b), 0.5);
}

export const roundPrice = (n: number) => Math.round(n / 10) * 10;

export interface PricePoint {
  year: number;
  price: number;
}

export function byYear(points: readonly PricePoint[]): { year: number; median: number; p25: number; p75: number; count: number }[] {
  const groups = new Map<number, number[]>();
  for (const { year, price } of points) {
    const prices = groups.get(year);
    if (prices) prices.push(price);
    else groups.set(year, [price]);
  }
  return [...groups]
    .filter(([, prices]) => prices.length >= 3)
    .sort(([a], [b]) => a - b)
    .map(([year, prices]) => {
      prices.sort((a, b) => a - b);
      return {
        year,
        median: roundPrice(quantile(prices, 0.5)),
        p25: roundPrice(quantile(prices, 0.25)),
        p75: roundPrice(quantile(prices, 0.75)),
        count: prices.length,
      };
    });
}

export interface LifePoint {
  /** First publication across all reposts. */
  since: number;
  removedAt: number | null;
}

export function timeOnMarket(points: readonly LifePoint[], now: number) {
  const gone = points
    .filter((p) => p.removedAt !== null && p.removedAt >= p.since)
    .map((p) => (p.removedAt! - p.since) / DAY)
    .sort((a, b) => a - b);
  const active = points.filter((p) => p.removedAt === null).map((p) => Math.max(0, (now - p.since) / DAY));
  return {
    sold: gone.length,
    medianDays: gone.length >= 3 ? Math.round(quantile(gone, 0.5)) : null,
    p25Days: gone.length >= 3 ? Math.round(quantile(gone, 0.25)) : null,
    p75Days: gone.length >= 3 ? Math.round(quantile(gone, 0.75)) : null,
    activeMedianDays: active.length ? Math.round(median(active)!) : null,
  };
}

export interface TimelinePoint {
  publishedAt: number;
  removedAt: number | null;
  /** Price changes in time order, starting with the first known price. */
  prices: { at: number; price: number | null }[];
}

// Earlier snapshots would omit cars removed before collection began.
export function weeklyTrend(points: readonly TimelinePoint[], since: number, now: number, maxWeeks = 26) {
  const weeks: number[] = [];
  for (let t = now; t >= since && weeks.length < maxWeeks; t -= 7 * DAY) weeks.unshift(t);
  return weeks.map((at) => {
    const prices: number[] = [];
    let active = 0;
    for (const p of points) {
      if (p.publishedAt > at || (p.removedAt !== null && p.removedAt <= at)) continue;
      active++;
      let price: number | null = null;
      for (const step of p.prices) {
        if (step.at > at) break;
        price = step.price;
      }
      if (price === null && p.prices.length) price = p.prices[0]!.price;
      if (price !== null) prices.push(price);
    }
    const m = median(prices);
    return { week: at, active, medianPrice: m === null ? null : roundPrice(m) };
  });
}

// Give ties half weight.
export function percentileOf(price: number, others: readonly number[]): number {
  if (others.length === 0) return 50;
  const cheaper = others.filter((p) => p < price).length;
  const same = others.filter((p) => p === price).length;
  return Math.round(((cheaper + same / 2) / others.length) * 100);
}
