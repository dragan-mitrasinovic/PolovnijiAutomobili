import { DAY } from './time';

/** Linear-interpolated quantile of an ascending array (q in 0–1). */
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

/** Prices are shown rounded to 10 €, so medians look like prices rather than statistics. */
export const roundPrice = (n: number) => Math.round(n / 10) * 10;

export interface PricePoint {
  year: number;
  price: number;
}

/** Median price (with the middle half) per model year; years with fewer than 3 cars are left out. */
export function byYear(points: readonly PricePoint[]): { year: number; median: number; p25: number; p75: number; count: number }[] {
  const groups = new Map<number, number[]>();
  for (const p of points) {
    let g = groups.get(p.year);
    if (!g) groups.set(p.year, (g = []));
    g.push(p.price);
  }
  return [...groups]
    .filter(([, prices]) => prices.length >= 3)
    .sort(([a], [b]) => a - b)
    .map(([year, prices]) => {
      const s = prices.sort((a, b) => a - b);
      return { year, median: roundPrice(quantile(s, 0.5)), p25: roundPrice(quantile(s, 0.25)), p75: roundPrice(quantile(s, 0.75)), count: s.length };
    });
}

export interface LifePoint {
  /** When the car was first published (the first listing, for reposts). */
  since: number;
  removedAt: number | null;
}

/** How long cars stay listed: days from first publish to removal (sold or withdrawn), and the age of those still listed. */
export function timeOnMarket(points: readonly LifePoint[], now: number) {
  const gone = points
    .filter((p) => p.removedAt !== null && p.removedAt >= p.since)
    .map((p) => (p.removedAt! - p.since) / DAY)
    .sort((a, b) => a - b);
  const active = points.filter((p) => p.removedAt === null).map((p) => Math.max(0, (now - p.since) / DAY));
  const r = (n: number) => Math.round(n);
  return {
    sold: gone.length,
    medianDays: gone.length >= 3 ? r(quantile(gone, 0.5)) : null,
    p25Days: gone.length >= 3 ? r(quantile(gone, 0.25)) : null,
    p75Days: gone.length >= 3 ? r(quantile(gone, 0.75)) : null,
    activeMedianDays: active.length ? r(median(active)!) : null,
  };
}

export interface TimelinePoint {
  publishedAt: number;
  removedAt: number | null;
  /** Price changes in time order, starting with the first known price. */
  prices: { at: number; price: number | null }[];
}

/**
 * Weekly snapshots (at the end of each week) of how many cars were listed and their median price, from `since`
 * (when the collector started; earlier weeks would miss everything removed before that) to now.
 */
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

/** Share (0–100) of `others` cheaper than `price`. */
export function percentileOf(price: number, others: readonly number[]): number {
  if (others.length === 0) return 50;
  const cheaper = others.filter((p) => p < price).length;
  const same = others.filter((p) => p === price).length;
  return Math.round(((cheaper + same / 2) / others.length) * 100);
}
