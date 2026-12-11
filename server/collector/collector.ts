import { DAY, HOUR, MINUTE, localParts, nextLocalTime } from '../../shared/time';
import type { CollectorEventKind, JobRunDTO } from '../../shared/types';
import type { Store } from '../db';
import type { Ingest } from './ingest';
import { fromDetail, fromSummary } from './normalize';
import { type DetailResult, PaError, type SearchPage } from './pa';
import { ClosedError, PRIO, type Throttle } from './throttle';

/** What the collector needs from the PA client (a fake in tests). */
export interface Pa {
  detail(id: number, prio: number, category?: 'car' | 'auto-part'): Promise<DetailResult>;
  search(params: Record<string, string | number>, page: number, prio: number): Promise<SearchPage>;
  latestCarSitemapIds(prio: number): Promise<number[]>;
  readonly requestsToday: number;
}

export interface WatchedListing {
  id: number;
  brand: string;
  year: number | null;
}

export interface CollectorDeps {
  store: Store;
  ingest: Ingest;
  pa: Pa;
  throttle: Throttle;
  clock: () => number;
  log: (...args: unknown[]) => void;
  /** Active listings someone cares about right now (favorites, matches of saved searches with alerts). */
  watched: () => WatchedListing[];
  /** Called when PA has refused us for a while ('blocked') and when it works again ('recovered'). */
  onAlarm?: (kind: 'blocked' | 'recovered', detail: string) => void;
  /** The telemetry timeline: backoff, recovery, alarms, pauses, failed jobs. */
  event?: (kind: CollectorEventKind, detail: string) => void;
  probeIntervalMs: number;
}

export type JobName = 'probe' | 'sitemap' | 'watched' | 'sweep';
export const JOB_NAMES: readonly JobName[] = ['probe', 'sitemap', 'watched', 'sweep'];

/** PA serves at most 300 pages of 25; above this a partition is split further. */
export const MAX_PARTITION = 7400;
const PAGE = 25;
/** Probing stops after this many IDs in a row that are neither a car nor an auto part (the counter's frontier). */
const FRONTIER_MISSES = 6;
const MAX_PROBES = 80;
const DRAFT_TTL = 2 * DAY;
/** Requests per hourly recheck (at 4 s each, about 40 minutes). */
const WATCHED_BUDGET = 600;
const SITEMAP_WINDOW = 6000;
const BLOCKED_ALARM_AFTER = 30 * MINUTE;
const SWEEP_HOUR = 3;
/**
 * The sweep runs every night over one of this many parts of the brands, so each car is seen every this many nights
 * (favorites and alert matches are rechecked hourly anyway). Short nightly runs instead of one long one keep the load
 * on PA low and even.
 */
export const SWEEP_PARTS = 3;

export interface Health {
  state: 'ok' | 'backoff';
  since: number | null;
  lastError: string | null;
  nextTryAt: number | null;
  failures: number;
  alarmed: boolean;
}

const OK: Health = { state: 'ok', since: null, lastError: null, nextTryAt: null, failures: 0, alarmed: false };

/** Splits a year range in two for PA's 7,500-result cap. */
export function splitYears(from: number, to: number): [[number, number], [number, number]] {
  const mid = Math.floor((from + to) / 2);
  return [
    [from, mid],
    [mid + 1, to],
  ];
}

/**
 * Keeps the database in step with polovniautomobili.com:
 * - probe: new listing IDs every few minutes (PA's IDs come from one counter for the whole site),
 * - sitemap: hourly safety net from PA's newest car sitemap,
 * - watched: hourly recheck of favorites and saved-search matches (price drops, removals),
 * - sweep: every night, a walk through a third of the brands in search results (prices, removals, anything missed),
 * - details: a queue that fetches full details (new, changed, removal checks, then the backfill).
 * All requests share one throttle, most urgent first.
 */
export class Collector {
  private stopped = false;
  private readonly running = new Set<JobName>();
  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private health: Health;
  private wake: (() => void) | null = null;
  /** The PA client, with each call retried through the backoff. */
  private readonly pa: Pa;

  constructor(private readonly d: CollectorDeps) {
    this.health = d.store.kvGet<Health>('collector.health') ?? OK;
    const pa = d.pa;
    this.pa = {
      detail: (id, prio, category) => this.call(() => pa.detail(id, prio, category)),
      search: (params, page, prio) => this.call(() => pa.search(params, page, prio)),
      latestCarSitemapIds: (prio) => this.call(() => pa.latestCarSitemapIds(prio)),
      get requestsToday() {
        return pa.requestsToday;
      },
    };
  }

  get paused(): boolean {
    return this.d.store.kvGet<boolean>('collector.paused') === true;
  }

  setPaused(paused: boolean): void {
    if (paused !== this.paused) this.d.event?.(paused ? 'paused' : 'resumed', '');
    this.d.store.kvSet('collector.paused', paused);
    if (!paused) this.wake?.();
  }

  get healthState(): Health {
    return this.health;
  }

  isRunning(job: JobName): boolean {
    return this.running.has(job);
  }

  lastRun(job: JobName): JobRunDTO | null {
    return this.d.store.kvGet<JobRunDTO>(`job.${job}`);
  }

  /** Whether a sweep starting at `at` is due: the last successful one began more than half a day before. */
  sweepDue(at: number): boolean {
    const last = this.lastRun('sweep');
    return !last || !last.ok || at - last.at >= DAY / 2;
  }

  /** The next 03:00 (Belgrade) on which a sweep is due. */
  nextSweepAt(): number {
    const t = nextLocalTime(this.d.clock(), SWEEP_HOUR);
    return this.sweepDue(t) ? t : nextLocalTime(t, SWEEP_HOUR);
  }

  start(): void {
    if (this.d.store.kvGet<number>('collector.startedAt') === null) this.d.store.kvSet('collector.startedAt', this.d.clock());
    void this.detailsLoop();
    const every = (job: JobName, firstMs: number, everyMs: number) => {
      const tick = () => {
        void this.run(job);
        this.timers.push(setTimeout(tick, everyMs));
      };
      this.timers.push(setTimeout(tick, firstMs));
    };
    every('probe', 20_000, this.d.probeIntervalMs);
    every('sitemap', 60_000, HOUR);
    every('watched', 10 * MINUTE, HOUR);
    // The sweep at 03:00 every night; also right away when the database was never filled or a sweep is overdue (e.g.
    // after a long outage).
    const lastSweep = this.lastRun('sweep');
    if (!this.d.ingest.baselineDone || !lastSweep || this.d.clock() - lastSweep.at > 26 * HOUR) {
      this.timers.push(setTimeout(() => void this.run('sweep'), 5000));
    }
    const nightly = () => {
      if (this.sweepDue(this.d.clock())) void this.run('sweep');
      this.timers.push(setTimeout(nightly, Math.max(MINUTE, nextLocalTime(this.d.clock(), SWEEP_HOUR) - this.d.clock())));
    };
    this.timers.push(setTimeout(nightly, Math.max(MINUTE, nextLocalTime(this.d.clock(), SWEEP_HOUR) - this.d.clock())));
    for (const t of this.timers) t.unref?.();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.d.throttle.close();
    this.wake?.();
  }

  /** Runs a job unless it is already running (or the collector is paused). Never throws. */
  async run(job: JobName): Promise<void> {
    if (this.stopped || this.paused || this.running.has(job)) return;
    this.running.add(job);
    const started = this.d.clock();
    try {
      const info = await this[job]();
      if (info !== undefined) this.d.store.kvSet(`job.${job}`, { at: started, ok: true, info } satisfies JobRunDTO);
    } catch (err) {
      if (!(err instanceof ClosedError)) {
        const message = err instanceof Error ? err.message : String(err);
        this.d.log(`job ${job} failed:`, message);
        this.d.event?.('job_failed', `${job}: ${message}`);
        this.d.store.kvSet(`job.${job}`, { at: started, ok: false, info: message } satisfies JobRunDTO);
      }
    } finally {
      this.running.delete(job);
    }
  }

  /**
   * Tracks PA's health: a refusal or network error pauses all requests for a while (1 min, doubling up to 30 min) and
   * the call is retried after the pause, up to 4 times.
   */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        const out = await fn();
        this.succeeded();
        return out;
      } catch (err) {
        if (!(err instanceof PaError)) throw err;
        // A refusal, a network error or a gateway error is about PA as a whole: back off. Anything else (a 500 or an
        // odd answer for one listing) is about that request only.
        if (!(err.blocked || err.status === null || err.status >= 502)) throw err;
        this.failed(err);
        if (attempt >= 4 || this.stopped) throw err;
      }
    }
  }

  private succeeded(): void {
    if (this.health.state === 'ok' && this.health.failures === 0) return;
    const { alarmed, since, failures } = this.health;
    this.health = { ...OK };
    this.d.store.kvSet('collector.health', this.health);
    const after = since === null ? '' : ` posle ${Math.max(1, Math.round((this.d.clock() - since) / MINUTE))} min`;
    this.d.log(`PA reachable again${since === null ? '' : ` after ${Math.round((this.d.clock() - since) / 1000)} s`} (${failures} errors)`);
    this.d.event?.('recovered', `PA ponovo odgovara${after} (grešaka: ${failures})`);
    if (alarmed) this.d.onAlarm?.('recovered', `Polovni automobili ponovo odgovara${after}.`);
  }

  private failed(err: PaError): void {
    const now = this.d.clock();
    const failures = this.health.failures + 1;
    const backoff = Math.min(30 * MINUTE, MINUTE * 2 ** (failures - 1));
    const since = this.health.since ?? now;
    if (failures === 1) this.d.event?.('backoff', err.message);
    this.health = { state: 'backoff', since, lastError: err.message, nextTryAt: now + backoff, failures, alarmed: this.health.alarmed };
    this.d.throttle.pause(now + backoff);
    if (!this.health.alarmed && now - since >= BLOCKED_ALARM_AFTER) {
      this.health.alarmed = true;
      this.d.event?.('alarm', err.message);
      this.d.onAlarm?.('blocked', err.message);
    }
    this.d.store.kvSet('collector.health', this.health);
    this.d.log(`PA error (${err.message}), pausing ${Math.round(backoff / 1000)} s`);
  }

  private maxListingId(): number {
    return this.d.store.get<{ m: number | null }>('SELECT MAX(id) AS m FROM listings')?.m ?? 0;
  }

  // --- probe ----------------------------------------------------------------------------------------

  /** Walks the ID counter from where it stopped last time, then rechecks drafts that may have gone live. */
  async probe(): Promise<string> {
    const { store, ingest } = this.d;
    const pa = this.pa;
    const knownMax = Math.max(store.kvGet<number>('probe.knownMax') ?? 0, this.maxListingId());
    let cursor = store.kvGet<number>('probe.cursor');
    if (cursor === null) {
      if (!knownMax) return 'čeka prvi sitemap/sweep da sazna gde je brojač';
      cursor = knownMax + 1;
    }
    // After a long outage, the sitemap and the nightly sweep catch up on the gap; probing continues near the top.
    if (knownMax - cursor > 3000) cursor = knownMax - 300;
    let id = cursor;
    let lastHit = cursor - 1;
    let misses = 0;
    let probes = 0;
    let cars = 0;
    let drafts = 0;
    while (probes < MAX_PROBES && !(misses >= FRONTIER_MISSES && id > knownMax) && !this.stopped) {
      if (ingest.listing(id)?.details_at) {
        lastHit = id;
        misses = 0;
        id++;
        continue;
      }
      // Most ids are auto parts, so they're asked about first: one request for a part instead of two.
      const part = await pa.detail(id, PRIO.probe, 'auto-part');
      probes++;
      let hit = part.kind !== 'gone';
      if (!hit) {
        const r = await pa.detail(id, PRIO.probe);
        probes++;
        if (r.kind === 'listing') {
          const d = fromDetail(r.raw);
          if (d) {
            ingest.applyDetail(d, 'probe');
            cars++;
          }
        } else if (r.kind === 'draft') {
          store.run('INSERT OR IGNORE INTO drafts (id, first_at, next_at) VALUES (?, ?, ?)', id, this.d.clock(), this.d.clock() + 10 * MINUTE);
          drafts++;
        }
        hit = r.kind !== 'gone';
      }
      if (hit) {
        lastHit = id;
        misses = 0;
      } else misses++;
      id++;
    }
    // Stopped at the frontier: probe the trailing misses again next time (they may not be allocated yet). Stopped by
    // the request cap: carry on from here.
    store.kvSet('probe.cursor', misses >= FRONTIER_MISSES && id > knownMax ? lastHit + 1 : id);
    const fromDrafts = await this.recheckDrafts();
    return `${probes} provera, ${cars} novih automobila, ${drafts} u pripremi, ${fromDrafts} objavljenih iz pripreme`;
  }

  private async recheckDrafts(): Promise<number> {
    const { store, ingest } = this.d;
    const pa = this.pa;
    const now = this.d.clock();
    store.run('DELETE FROM drafts WHERE first_at < ?', now - DRAFT_TTL);
    const due = store.all<{ id: number; attempts: number }>('SELECT id, attempts FROM drafts WHERE next_at <= ? ORDER BY next_at LIMIT 30', now);
    let published = 0;
    for (const draft of due) {
      if (this.stopped) break;
      const r = await pa.detail(draft.id, PRIO.probe);
      if (r.kind === 'listing') {
        const d = fromDetail(r.raw);
        if (d) ingest.applyDetail(d, 'probe');
        store.run('DELETE FROM drafts WHERE id = ?', draft.id);
        published++;
      } else if (r.kind === 'gone' || r.kind === 'removed') {
        store.run('DELETE FROM drafts WHERE id = ?', draft.id);
      } else {
        const wait = Math.min(4 * HOUR, 10 * MINUTE * 2 ** (draft.attempts + 1));
        store.run('UPDATE drafts SET attempts = attempts + 1, next_at = ? WHERE id = ?', this.d.clock() + wait, draft.id);
      }
    }
    return published;
  }

  // --- sitemap --------------------------------------------------------------------------------------

  /** Cars in PA's newest sitemap that the database doesn't have yet. */
  async sitemap(): Promise<string> {
    const { store, ingest } = this.d;
    const pa = this.pa;
    const ids = await pa.latestCarSitemapIds(PRIO.sweep);
    if (!ids.length) return 'prazan sitemap';
    const max = Math.max(...ids);
    store.kvSet('probe.knownMax', Math.max(store.kvGet<number>('probe.knownMax') ?? 0, max));
    if (store.kvGet<number>('probe.cursor') === null) store.kvSet('probe.cursor', max + 1);
    // Before the first full sweep everything is unknown; the sweep is about to fetch it all far more cheaply.
    if (!ingest.baselineDone) return `${ids.length} u sitemapu; brojač je na ${max}`;
    // Only the newest part of the counter (about a day of ids): older gaps are the nightly sweep's job.
    const recent = (store.kvGet<number>('probe.cursor') ?? max) - SITEMAP_WINDOW;
    const missing = ids.filter((id) => id >= recent && !store.get('SELECT 1 FROM listings WHERE id = ? UNION ALL SELECT 1 FROM drafts WHERE id = ?', id, id));
    let added = 0;
    for (const id of missing.slice(-150)) {
      if (this.stopped) break;
      const r = await pa.detail(id, PRIO.urgent);
      if (r.kind === 'listing') {
        const d = fromDetail(r.raw);
        if (d) {
          ingest.applyDetail(d, 'sitemap');
          added++;
        }
      }
    }
    return `${ids.length} u sitemapu, ${missing.length} nepoznatih, ${added} dodato`;
  }

  // --- sweeps ---------------------------------------------------------------------------------------

  /**
   * Tonight's part of the brands (all of them for the first fill), brand by brand (split by year where a brand has more
   * than PA will page through).
   */
  async sweep(): Promise<string> {
    const { store } = this.d;
    const started = this.d.clock();
    const first = await this.pa.search({}, 1, PRIO.sweep);
    if (!first.brands.length) throw new PaError('no brand list in search results', 200, false);
    const part = this.d.ingest.baselineDone ? (store.kvGet<number>('sweep.part') ?? 0) % SWEEP_PARTS : null;
    const parts = this.sweepParts(first.brands);
    const brands = part === null ? first.brands : first.brands.filter((b) => parts[b] === part);
    let seen = 0;
    let removed = 0;
    for (const brand of brands) {
      if (this.stopped) throw new ClosedError();
      seen += await this.sweepRange(brand, null, PRIO.sweep, started, false);
      removed += this.missed('brand = ?', [brand], started);
    }
    // Cars of a brand PA no longer lists (e.g. renamed) are missed every night.
    removed += this.missed("COALESCE(brand, '') NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(first.brands)], started);
    if (!this.d.ingest.baselineDone) {
      store.kvSet('collector.baselineAt', this.d.clock());
      if (store.kvGet<number>('probe.cursor') === null) store.kvSet('probe.cursor', this.maxListingId() + 1);
    }
    if (part !== null) store.kvSet('sweep.part', (part + 1) % SWEEP_PARTS);
    store.kvSet('collector.lastSweepTotal', first.total);
    const which = part === null ? 'sve marke' : `deo ${part + 1}/${SWEEP_PARTS}`;
    return `${which}: ${seen} oglasa u ${brands.length} marki (PA kaže ${first.total} ukupno), ${removed} uklonjeno`;
  }

  /** Which part of the sweep each brand is in: kept from night to night; a brand new to the list joins the lightest part. */
  private sweepParts(brands: string[]): Record<string, number> {
    const { store } = this.d;
    const saved = store.kvGet<Record<string, number>>('sweep.parts') ?? {};
    const counts = new Map(
      store
        .all<{ brand: string; n: number }>("SELECT brand, COUNT(*) AS n FROM listings WHERE status = 'active' AND superseded = 0 GROUP BY brand")
        .map((r) => [r.brand, r.n]),
    );
    const weight = (b: string) => Math.max(1, counts.get(b) ?? 0);
    const parts: Record<string, number> = {};
    const load: number[] = Array.from({ length: SWEEP_PARTS }, () => 0);
    for (const b of brands) {
      const p = saved[b];
      if (p === undefined || p < 0 || p >= SWEEP_PARTS) continue;
      parts[b] = p;
      load[p]! += weight(b);
    }
    const fresh = brands.filter((b) => parts[b] === undefined).sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
    for (const b of fresh) {
      const p = load.indexOf(Math.min(...load));
      parts[b] = p;
      load[p]! += weight(b);
    }
    store.kvSet('sweep.parts', parts);
    return parts;
  }

  /**
   * Active cars that a finished stretch of the sweep should have seen but didn't. The first miss is noted; a car missed
   * again on a later night is removed, as of the first miss. No detail request each: that would be thousands a night.
   * Returns how many were removed.
   */
  private missed(where: string, params: (string | number)[], started: number): number {
    const { store, ingest } = this.d;
    const cond = `status = 'active' AND superseded = 0 AND last_seen_at < ? AND ${where}`;
    const twice = store.all<{ id: number; missed_at: number }>(
      `SELECT id, missed_at FROM listings WHERE ${cond} AND missed_at IS NOT NULL AND missed_at < ?`,
      started,
      ...params,
      started,
    );
    store.run(`UPDATE listings SET missed_at = ? WHERE ${cond} AND missed_at IS NULL`, started, started, ...params);
    for (const r of twice) ingest.markRemoved(r.id, r.missed_at);
    return twice.length;
  }

  /**
   * One brand (optionally limited to a year range): every page of its search results. With `check`, its active cars
   * that didn't show up get a removal check (a detail request each); the sweep counts misses instead (see `missed`).
   */
  async sweepRange(brand: string, years: [number, number] | null, prio: number, started: number, check: boolean): Promise<number> {
    const params: Record<string, string | number> = { brand };
    if (years) Object.assign(params, { yearFrom: years[0], yearTo: years[1] });
    const first = await this.pa.search(params, 1, prio);
    if (first.total > MAX_PARTITION) {
      const [from, to] = years ?? [1900, localParts(this.d.clock()).y + 1];
      if (from < to) {
        let n = 0;
        for (const half of splitYears(from, to)) n += await this.sweepRange(brand, half, prio, started, check);
        return n;
      }
    }
    let n = this.take(first.items);
    for (let page = 2; page <= first.pageCount; page++) {
      if (this.stopped) throw new ClosedError();
      const next = await this.pa.search(params, page, prio);
      if (!next.items.length) break;
      n += this.take(next.items);
    }
    if (!check) return n;
    const yearCond = years ? 'AND year BETWEEN ? AND ?' : '';
    this.d.store.run(
      `UPDATE listings SET check_removed = 1
       WHERE brand = ? ${yearCond} AND status = 'active' AND superseded = 0 AND last_seen_at < ? AND check_removed = 0`,
      brand,
      ...(years ?? []),
      started,
    );
    return n;
  }

  private take(items: Record<string, unknown>[]): number {
    let n = 0;
    for (const raw of items) {
      const s = fromSummary(raw);
      if (!s) continue;
      this.d.ingest.upsertSummary(s, 'sweep');
      n++;
    }
    return n;
  }

  /**
   * Hourly: favorites and saved-search matches, per brand and year, by whichever is cheaper: their detail pages one by
   * one, or the brand-and-year search pages (25 cars per request).
   */
  async watched(): Promise<string> {
    const { store } = this.d;
    const started = this.d.clock();
    const groups = new Map<string, { brand: string; year: number | null; ids: number[] }>();
    for (const w of this.d.watched()) {
      const key = `${w.brand}|${w.year}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { brand: w.brand, year: w.year, ids: [] }));
      g.ids.push(w.id);
    }
    let budget = WATCHED_BUDGET;
    let checked = 0;
    for (const g of [...groups.values()].sort((a, b) => a.ids.length - b.ids.length)) {
      if (this.stopped || budget <= 0) break;
      const total = store.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM listings WHERE brand = ? AND year IS ? AND status = 'active'",
        g.brand,
        g.year,
      )!.n;
      const pages = Math.ceil(total / PAGE);
      if (g.year !== null && pages < g.ids.length) {
        budget -= pages;
        checked += await this.sweepRange(g.brand, [g.year, g.year], PRIO.urgent, started, true);
        continue;
      }
      for (const id of g.ids) {
        if (this.stopped || budget-- <= 0) break;
        await this.checkDetail(id, PRIO.urgent);
        checked++;
      }
    }
    return `${checked} provereno (${groups.size} grupa)`;
  }

  // --- details --------------------------------------------------------------------------------------

  /** Fetches a listing's details and applies them (or marks it removed). */
  async checkDetail(id: number, prio: number): Promise<void> {
    const r = await this.pa.detail(id, prio);
    if (r.kind === 'listing') {
      const d = fromDetail(r.raw);
      if (d) this.d.ingest.applyDetail(d, 'details');
      else this.park(id);
    } else if (r.kind === 'gone' || r.kind === 'removed') this.d.ingest.markRemoved(id);
    // A draft answer: being edited or re-approved, so still listed. Try again on the next change.
    else this.park(id);
  }

  /** Takes a listing off the details queue until it changes again (details_at 0: tried, nothing usable). */
  private park(id: number): void {
    this.failures.delete(id);
    this.d.store.run(
      'UPDATE listings SET details_stale = 0, check_removed = 0, details_at = COALESCE(details_at, 0), last_seen_at = ?, missed_at = NULL WHERE id = ?',
      this.d.clock(),
      id,
    );
  }

  /** Listings whose detail request keeps failing on its own (not PA as a whole); parked after a few tries. */
  private readonly failures = new Map<number, number>();

  /** The next listing that needs its details: removal checks and changed listings first, then the backfill (newest first). */
  nextDetailTask(): { id: number; prio: number } | null {
    const urgent = this.d.store.get<{ id: number }>(
      'SELECT id FROM listings WHERE details_stale = 1 OR check_removed = 1 ORDER BY check_removed DESC, id DESC LIMIT 1',
    );
    if (urgent) return { id: urgent.id, prio: PRIO.urgent };
    const backfill = this.d.store.get<{ id: number }>(
      "SELECT id FROM listings WHERE details_at IS NULL AND status = 'active' ORDER BY id DESC LIMIT 1",
    );
    return backfill ? { id: backfill.id, prio: PRIO.backfill } : null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      t.unref?.();
      this.wake = () => {
        clearTimeout(t);
        this.wake = null;
        resolve();
      };
    });
  }

  private async detailsLoop(): Promise<void> {
    while (!this.stopped) {
      const task = this.paused ? null : this.nextDetailTask();
      if (!task) {
        await this.sleep(30_000);
        continue;
      }
      // The backfill waits while a sweep runs (it would take every other request slot and double the sweep's time).
      if (task.prio === PRIO.backfill && this.running.has('sweep')) {
        await this.sleep(5000);
        continue;
      }
      try {
        await this.checkDetail(task.id, task.prio);
        this.failures.delete(task.id);
      } catch (err) {
        if (err instanceof ClosedError) return;
        // When PA as a whole refuses us, the backoff is already on; a listing of its own that keeps failing is parked.
        if (err instanceof PaError && (err.blocked || err.status === null || err.status >= 502)) continue;
        const n = (this.failures.get(task.id) ?? 0) + 1;
        this.failures.set(task.id, n);
        if (!(err instanceof PaError) || n >= 3) {
          this.d.log('details failed for', task.id, err instanceof Error ? err.message : err);
          this.park(task.id);
        }
      }
    }
  }
}
