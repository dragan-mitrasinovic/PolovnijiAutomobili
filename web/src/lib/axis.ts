import { formatInt } from '../../../shared/format';

/** Round axis ticks: about `count` steps of 1, 2 or 5 × 10ⁿ covering [min, max]. */
export function ticks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6 || 0);
  return out;
}

export const compact = (n: number) => (Math.abs(n) >= 1000 ? `${formatInt(Math.round(n / 100) / 10)}k` : formatInt(n));
