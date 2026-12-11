import { compact, ticks } from '../lib/axis';

export { compact, ticks };

const W = 340;
const PAD = { l: 40, r: 10, t: 10, b: 26 };

function scale(domain: [number, number], range: [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  return (v: number) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));
}

/** The values' range with a little padding; ranges of non-negative values (prices, km) never dip below zero. */
function extent(values: number[], pad = 0.04): [number, number] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const p = (max - min) * pad || Math.abs(max) * 0.1 || 1;
  return [min >= 0 ? Math.max(0, min - p) : min - p, max + p];
}

function Axes({ xs, ys, x, y, h, xFmt, yFmt }: { xs: number[]; ys: number[]; x: (v: number) => number; y: (v: number) => number; h: number; xFmt: (v: number) => string; yFmt: (v: number) => string }) {
  return (
    <g fontSize="10" style={{ fill: 'var(--color-text-muted)' }}>
      {ys.map((v) => (
        <g key={`y${v}`}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--color-chart-grid)' }} />
          <text x={PAD.l - 4} y={y(v) + 3} textAnchor="end">
            {yFmt(v)}
          </text>
        </g>
      ))}
      {xs.map((v) => (
        <text key={`x${v}`} x={x(v)} y={h - 8} textAnchor="middle">
          {xFmt(v)}
        </text>
      ))}
    </g>
  );
}

export interface ScatterPoint {
  x: number;
  y: number;
  /** Drawn on top, larger, in the accent color. */
  self?: boolean;
  /** Removed (sold) cars: faded. */
  faded?: boolean;
}

export function Scatter({ points, xFmt, yFmt, label, height = 220 }: { points: ScatterPoint[]; xFmt: (v: number) => string; yFmt: (v: number) => string; label: string; height?: number }) {
  if (points.length < 2) return null;
  const xd = extent(points.map((p) => p.x));
  const yd = extent(points.map((p) => p.y));
  const x = scale(xd, [PAD.l, W - PAD.r]);
  const y = scale(yd, [height - PAD.b, PAD.t]);
  const self = points.filter((p) => p.self);
  return (
    <svg viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label={label}>
      <Axes xs={ticks(xd[0], xd[1])} ys={ticks(yd[0], yd[1])} x={x} y={y} h={height} xFmt={xFmt} yFmt={yFmt} />
      {points
        .filter((p) => !p.self)
        .map((p, i) => (
          <circle key={i} cx={x(p.x)} cy={y(p.y)} r={2.6} style={{ fill: p.faded ? 'var(--color-text-muted)' : 'var(--color-chart-1)', opacity: p.faded ? 0.25 : 0.45 }} />
        ))}
      {self.map((p, i) => (
        <g key={`s${i}`}>
          <circle cx={x(p.x)} cy={y(p.y)} r={9} style={{ fill: 'var(--color-chart-2)', opacity: 0.3 }} />
          <circle cx={x(p.x)} cy={y(p.y)} r={5} style={{ fill: 'var(--color-chart-2)', stroke: 'var(--color-surface)', strokeWidth: 2 }} />
        </g>
      ))}
    </svg>
  );
}

/** Median per row with the middle half as a bar (e.g. price by model year). */
export function RangeChart({ rows, label }: { rows: { label: string; median: number; p25: number; p75: number; count: number }[]; label: string }) {
  if (!rows.length) return null;
  const max = Math.max(...rows.map((r) => r.p75));
  const min = Math.min(...rows.map((r) => r.p25));
  const span = max - min || 1;
  const pos = (v: number) => `${((v - min) / span) * 100}%`;
  return (
    <div role="img" aria-label={label} className="space-y-1.5">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 text-xs">
          <span className="w-10 shrink-0 text-right font-semibold text-text-muted tabular-nums">{r.label}</span>
          <div className="relative h-5 flex-1 rounded bg-surface-2">
            <div className="absolute inset-y-1 rounded bg-accent/30" style={{ left: pos(r.p25), width: `calc(${pos(r.p75)} - ${pos(r.p25)})` }} />
            <div className="absolute inset-y-0 w-1 -translate-x-1/2 rounded bg-accent" style={{ left: pos(r.median) }} />
          </div>
          <span className="w-16 shrink-0 text-right font-bold text-text tabular-nums">{compact(r.median)} €</span>
          <span className="w-8 shrink-0 text-right text-text-muted tabular-nums">{r.count}</span>
        </div>
      ))}
    </div>
  );
}

/** A line over time; `step` draws prices as steps (a price holds until it changes). */
export function LineChart({ points, xFmt, yFmt, label, step = false, height = 170 }: { points: { x: number; y: number }[]; xFmt: (v: number) => string; yFmt: (v: number) => string; label: string; step?: boolean; height?: number }) {
  if (points.length < 2) return null;
  const xd: [number, number] = [points[0]!.x, points.at(-1)!.x];
  const yd = extent(points.map((p) => p.y), 0.15);
  const x = scale(xd, [PAD.l, W - PAD.r]);
  const y = scale(yd, [height - PAD.b, PAD.t]);
  let d = `M${x(points[0]!.x)},${y(points[0]!.y)}`;
  for (const p of points.slice(1)) d += step ? `H${x(p.x)}V${y(p.y)}` : `L${x(p.x)},${y(p.y)}`;
  const xs = [xd[0], (xd[0] + xd[1]) / 2, xd[1]];
  return (
    <svg viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label={label}>
      <Axes xs={xs} ys={ticks(yd[0], yd[1], 3)} x={x} y={y} h={height} xFmt={xFmt} yFmt={yFmt} />
      <path d={d} fill="none" strokeWidth={2.5} strokeLinejoin="round" style={{ stroke: 'var(--color-chart-1)' }} />
      {points.map((p, i) => (
        <circle key={i} cx={x(p.x)} cy={y(p.y)} r={3} style={{ fill: 'var(--color-chart-1)' }} />
      ))}
    </svg>
  );
}

/** Where a price sits among similar cars: the middle half as a band, the median, and this car's marker. */
export function PositionBar({ p25, median, p75, value }: { p25: number; median: number; p75: number; value: number }) {
  const lo = Math.min(p25, value) * 0.92;
  const hi = Math.max(p75, value) * 1.08;
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  return (
    <div className="relative mt-3 mb-6 h-3 rounded-full bg-surface-2" aria-hidden>
      <div className="absolute inset-y-0 rounded-full bg-accent/30" style={{ left: pos(p25), width: `calc(${pos(p75)} - ${pos(p25)})` }} />
      <div className="absolute -inset-y-1 w-0.5 bg-accent" style={{ left: pos(median) }} />
      <div className="absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-warn shadow" style={{ left: pos(value) }} />
      <span className="absolute top-4 -translate-x-1/2 text-[10px] text-text-muted" style={{ left: pos(p25) }}>
        {compact(p25)}
      </span>
      <span className="absolute top-4 -translate-x-1/2 text-[10px] font-bold text-text" style={{ left: pos(median) }}>
        {compact(median)}
      </span>
      <span className="absolute top-4 -translate-x-1/2 text-[10px] text-text-muted" style={{ left: pos(p75) }}>
        {compact(p75)}
      </span>
    </div>
  );
}

export interface ActivityBucket {
  at: number;
  requests: number;
  refused: number;
  serverErrors: number;
  networkErrors: number;
  backoffMin: number;
  pausedMin: number;
}

/** The parts of each bar, bottom up, and the colors the legend uses too. */
export const ACTIVITY_PARTS = [
  { key: 'ok', label: 'U redu', color: 'var(--color-chart-1)' },
  { key: 'serverErrors', label: 'Greška servera (5xx)', color: 'var(--color-warn)' },
  { key: 'networkErrors', label: 'Bez odgovora', color: 'var(--color-text-muted)' },
  { key: 'refused', label: 'Odbijeno (403/429)', color: 'var(--color-bad)' },
] as const;

/**
 * Requests per time bucket, stacked by outcome; behind the bars, the share of the bucket the collector spent in backoff
 * (red) or paused (grey). Hovering a bucket shows its numbers.
 */
export function ActivityChart({ buckets, bucketMs, xFmt, describe, height = 180 }: { buckets: ActivityBucket[]; bucketMs: number; xFmt: (at: number) => string; describe: (b: ActivityBucket) => string; height?: number }) {
  if (!buckets.length) return null;
  const max = Math.max(1, ...buckets.map((b) => b.requests));
  const ys = ticks(0, max, 3);
  const top = Math.max(max, ys.at(-1) ?? max);
  const y = scale([0, top], [height - PAD.b, PAD.t]);
  const slot = (W - PAD.l - PAD.r) / buckets.length;
  const x = (i: number) => PAD.l + i * slot;
  const minutes = bucketMs / 60_000;
  const xi = [0, Math.floor((buckets.length - 1) / 2), buckets.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label="Zahtevi prema PA po vremenu">
      {buckets.map((b, i) => {
        const trouble = Math.min(1, b.backoffMin / minutes);
        const paused = Math.min(1, b.pausedMin / minutes);
        return (
          <g key={`bg${b.at}`}>
            {paused > 0 && <rect x={x(i)} y={PAD.t} width={slot} height={height - PAD.b - PAD.t} style={{ fill: 'var(--color-text-muted)', opacity: 0.25 * paused }} />}
            {trouble > 0 && <rect x={x(i)} y={PAD.t} width={slot} height={height - PAD.b - PAD.t} style={{ fill: 'var(--color-bad)', opacity: 0.3 * trouble }} />}
          </g>
        );
      })}
      <Axes xs={[]} ys={ys} x={x} y={y} h={height} xFmt={() => ''} yFmt={compact} />
      <g fontSize="10" style={{ fill: 'var(--color-text-muted)' }}>
        {[...new Set(xi)].map((i) => (
          <text key={`x${i}`} x={x(i) + slot / 2} y={height - 8} textAnchor={i === 0 ? 'start' : i === buckets.length - 1 ? 'end' : 'middle'}>
            {xFmt(buckets[i]!.at)}
          </text>
        ))}
      </g>
      {buckets.map((b, i) => {
        const values: Record<(typeof ACTIVITY_PARTS)[number]['key'], number> = {
          ok: Math.max(0, b.requests - b.refused - b.serverErrors - b.networkErrors),
          serverErrors: b.serverErrors,
          networkErrors: b.networkErrors,
          refused: b.refused,
        };
        let base = 0;
        return (
          <g key={b.at}>
            {ACTIVITY_PARTS.map((p) => {
              const v = values[p.key];
              if (!v) return null;
              const y0 = y(base);
              base += v;
              // Errors are few next to the normal requests: at least 2 px so they never disappear.
              const h = Math.max(p.key === 'ok' ? 0 : 2, y0 - y(base));
              return <rect key={p.key} x={x(i) + slot * 0.1} y={y0 - h} width={Math.max(0.6, slot * 0.8)} height={h} style={{ fill: p.color }} />;
            })}
            <rect x={x(i)} y={PAD.t} width={slot} height={height - PAD.b - PAD.t} fill="transparent">
              <title>{describe(b)}</title>
            </rect>
          </g>
        );
      })}
    </svg>
  );
}
