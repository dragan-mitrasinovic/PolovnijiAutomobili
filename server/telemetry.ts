import { DAY, HOUR } from '../shared/time';
import type { CollectorEventDTO, CollectorEventKind, TelemetryBucketDTO, TelemetryCountsDTO, TelemetryDTO } from '../shared/types';
import type { PaOutcome, PaRefusal } from './collector/pa';
import type { Store } from './db';

/** Hourly counts and events older than this are dropped. */
export const TELEMETRY_KEEP = 90 * DAY;
/** At most one refusal is recorded with its details per this long (the backoff spaces them out anyway). */
const REFUSAL_EVERY = 30_000;

const COLUMN: Record<Exclude<PaOutcome, 'ok'>, string> = { refused: 'refused', server_error: 'server_errors', network_error: 'network_errors' };

type Sums = { requests: number; refused: number; server_errors: number; network_errors: number; latency_ms: number; new_cars: number; backoff_min: number; paused_min: number };

const SUMS = `COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(refused), 0) AS refused, COALESCE(SUM(server_errors), 0) AS server_errors,
  COALESCE(SUM(network_errors), 0) AS network_errors, COALESCE(SUM(latency_ms), 0) AS latency_ms, COALESCE(SUM(new_cars), 0) AS new_cars,
  COALESCE(SUM(backoff_min), 0) AS backoff_min, COALESCE(SUM(paused_min), 0) AS paused_min`;

function counts(s: Sums): TelemetryCountsDTO {
  return {
    requests: s.requests,
    refused: s.refused,
    serverErrors: s.server_errors,
    networkErrors: s.network_errors,
    avgMs: s.requests ? Math.round(s.latency_ms / s.requests) : null,
    newCars: s.new_cars,
    backoffMin: s.backoff_min,
    pausedMin: s.paused_min,
  };
}

/** One line about a refusal, for the timeline and the alarm email. */
export function describeRefusal(r: PaRefusal): string {
  let path = r.url;
  try {
    const u = new URL(r.url);
    path = u.host.split('.')[0] + u.pathname;
  } catch {
    // keep the raw url
  }
  return [
    `HTTP ${r.status}`,
    r.server && `server ${r.server}`,
    r.cfMitigated && `cf-mitigated ${r.cfMitigated}`,
    r.cfRay && `cf-ray ${r.cfRay}`,
    r.retryAfter && `retry-after ${r.retryAfter}`,
    r.contentType && r.contentType.split(';')[0],
    r.body ? `„${r.body}“` : 'prazan odgovor',
    path,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * What the collector did, kept in the database so it survives restarts and redeploys: requests to PA per hour by
 * outcome (with response times, new cars, and minutes in backoff or paused), and a timeline of events.
 */
export class Telemetry {
  private lastRefusalAt = 0;

  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
  ) {}

  private add(column: string, n: number, at = this.clock()): void {
    this.store.run(
      `INSERT INTO pa_hourly (hour, ${column}) VALUES (?, ?) ON CONFLICT (hour) DO UPDATE SET ${column} = ${column} + excluded.${column}`,
      Math.floor(at / HOUR) * HOUR,
      n,
    );
  }

  /** One request to PA and how it went. */
  request(outcome: PaOutcome, ms: number, refusal?: PaRefusal): void {
    const now = this.clock();
    const col = outcome === 'ok' ? null : COLUMN[outcome];
    this.store.run(
      `INSERT INTO pa_hourly (hour, requests, latency_ms${col ? `, ${col}` : ''}) VALUES (?, 1, ?${col ? ', 1' : ''})
       ON CONFLICT (hour) DO UPDATE SET requests = requests + 1, latency_ms = latency_ms + excluded.latency_ms${col ? `, ${col} = ${col} + 1` : ''}`,
      Math.floor(now / HOUR) * HOUR,
      Math.max(0, Math.round(ms)),
    );
    if (refusal && now - this.lastRefusalAt >= REFUSAL_EVERY) {
      this.lastRefusalAt = now;
      this.event('refused', describeRefusal(refusal));
    }
  }

  newCars(n: number): void {
    if (n > 0) this.add('new_cars', n);
  }

  /** Called every minute: counts the minute as spent in backoff or paused. */
  sample(state: 'running' | 'backoff' | 'paused'): void {
    if (state !== 'running') this.add(state === 'backoff' ? 'backoff_min' : 'paused_min', 1);
  }

  event(kind: CollectorEventKind, detail = ''): void {
    this.store.run('INSERT INTO collector_events (at, kind, detail) VALUES (?, ?, ?)', this.clock(), kind, detail.slice(0, 500));
  }

  lastEvent(kind: CollectorEventKind): CollectorEventDTO | null {
    return this.store.get<CollectorEventDTO>('SELECT at, kind, detail FROM collector_events WHERE kind = ? ORDER BY at DESC, id DESC LIMIT 1', kind) ?? null;
  }

  /** Totals from the start of the hour `since` falls in. */
  since(since: number): TelemetryCountsDTO {
    return counts(this.store.get<Sums>(`SELECT ${SUMS} FROM pa_hourly WHERE hour >= ?`, Math.floor(since / HOUR) * HOUR)!);
  }

  /** The last `days` days in hourly buckets (6-hour ones beyond a week), with the events in that time. */
  report(days: number): TelemetryDTO {
    const now = this.clock();
    const bucketMs = days > 7 ? 6 * HOUR : HOUR;
    const to = Math.floor(now / bucketMs) * bucketMs;
    const from = to - (Math.ceil((days * DAY) / bucketMs) - 1) * bucketMs;
    const rows = this.store.all<Sums & { b: number }>(`SELECT CAST(hour / ? AS INTEGER) * ? AS b, ${SUMS} FROM pa_hourly WHERE hour >= ? GROUP BY b`, bucketMs, bucketMs, from);
    const byBucket = new Map(rows.map((r) => [r.b, r]));
    const empty: Sums = { requests: 0, refused: 0, server_errors: 0, network_errors: 0, latency_ms: 0, new_cars: 0, backoff_min: 0, paused_min: 0 };
    const buckets: TelemetryBucketDTO[] = [];
    for (let at = from; at <= to; at += bucketMs) buckets.push({ at, ...counts(byBucket.get(at) ?? empty) });
    const events = this.store.all<CollectorEventDTO>('SELECT at, kind, detail FROM collector_events WHERE at >= ? ORDER BY at DESC, id DESC LIMIT 200', from);
    return { from, to, bucketMs, buckets, totals: this.since(from), events };
  }

  prune(): void {
    const before = this.clock() - TELEMETRY_KEEP;
    this.store.run('DELETE FROM pa_hourly WHERE hour < ?', before);
    this.store.run('DELETE FROM collector_events WHERE at < ?', before);
  }
}
