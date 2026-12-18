import { DAY, HOUR, MINUTE, localParts, nextLocalTime } from '../../shared/time';
import type { CollectorEventKind, JobProgressDTO, JobRunDTO } from '../../shared/types';
import type { Store } from '../db';
import type { Ingest } from './ingest';
import { fromDetail, fromSummary } from './normalize';
import { type PaClient, PaError } from './pa';
import { ClosedError, PRIO, type Throttle } from './throttle';

export type Pa = Pick<PaClient, 'detail' | 'search' | 'latestCarSitemapIds'>;

export interface WatchedListing {
  id: number;
  brand: string;
  year: number | null;
}

export interface CollectorDeps {
  store: Store;
  ingest: Ingest;
  pa: Pa;
  throttle: Pick<Throttle, 'pause' | 'close' | 'intervalMs'>;
  clock: () => number;
  log: (...args: unknown[]) => void;
  watched: () => WatchedListing[];
  onAlarm?: (kind: 'blocked' | 'recovered', detail: string) => void;
  event?: (kind: CollectorEventKind, detail: string) => void;
  probeIntervalMs: number;
}

export const JOB_NAMES = ['probe', 'sitemap', 'watched', 'sweep'] as const;
export type JobName = (typeof JOB_NAMES)[number];

// Split before PA's 300-page cutoff.
export const MAX_PARTITION = 7400;
const PAGE_SIZE = 25;
const FRONTIER_MISSES = 6;
const MAX_PROBES = 80;
const DRAFT_TTL = 2 * DAY;
const WATCHED_BUDGET = 600;
const SITEMAP_WINDOW = 6000;
const BLOCKED_ALARM_AFTER = 30 * MINUTE;
const SWEEP_HOUR = 3;
// Rotate brands across nights to spread the load after the initial full sweep.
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

// A 500 can be specific to one listing and must not pause the whole queue.
function isProviderFailure(error: PaError): boolean {
  return error.blocked || error.status === null || error.status >= 502;
}

export function splitYears(from: number, to: number): [[number, number], [number, number]] {
  const mid = Math.floor((from + to) / 2);
  return [
    [from, mid],
    [mid + 1, to],
  ];
}

export class Collector {
  private stopped = false;
  private readonly running = new Map<JobName, JobProgressDTO>();
  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private readonly failures = new Map<number, number>();
  private health: Health;
  private wake: (() => void) | null = null;
  private readonly pa: Pa;
  private rate: number | null;

  constructor(private readonly deps: CollectorDeps) {
    this.rate = deps.store.kvGet<number>('collector.requestsPerSecond');
    if (this.rate !== null) deps.throttle.intervalMs = Math.ceil(1000 / this.rate);
    this.health = deps.store.kvGet<Health>('collector.health') ?? OK;
    const { pa } = deps;
    this.pa = {
      detail: (id, prio, category) => this.call(() => pa.detail(id, prio, category)),
      search: (params, page, prio) => this.call(() => pa.search(params, page, prio)),
      latestCarSitemapIds: (prio) => this.call(() => pa.latestCarSitemapIds(prio)),
    };
  }

  get requestsPerSecond(): number | null {
    const ms = this.deps.throttle.intervalMs;
    return this.rate ?? (ms > 0 ? 1000 / ms : null);
  }

  setRequestsPerSecond(rate: number): void {
    this.deps.store.kvSet('collector.requestsPerSecond', rate);
    this.rate = rate;
    this.deps.throttle.intervalMs = Math.ceil(1000 / rate);
  }

  get paused(): boolean {
    return this.deps.store.kvGet<boolean>('collector.paused') === true;
  }

  setPaused(paused: boolean): void {
    if (paused !== this.paused) this.deps.event?.(paused ? 'paused' : 'resumed', '');
    this.deps.store.kvSet('collector.paused', paused);
    if (!paused) this.wake?.();
  }

  get healthState(): Health {
    return this.health;
  }

  isRunning(job: JobName): boolean {
    return this.running.has(job);
  }

  get runningJobs() {
    return Object.fromEntries(this.running);
  }

  private report(job: JobName, detail: string, progress?: JobProgressDTO['progress']): void {
    const active = this.running.get(job);
    if (active) this.running.set(job, { startedAt: active.startedAt, detail, progress });
  }

  lastRun(job: JobName): JobRunDTO | null {
    return this.deps.store.kvGet<JobRunDTO>(`job.${job}`);
  }

  sweepDue(at: number): boolean {
    const last = this.lastRun('sweep');
    return !last || !last.ok || at - last.at >= DAY / 2;
  }

  nextSweepAt(): number {
    const next = nextLocalTime(this.deps.clock(), SWEEP_HOUR);
    return this.sweepDue(next) ? next : nextLocalTime(next, SWEEP_HOUR);
  }

  start(): void {
    const { store, ingest } = this.deps;
    if (store.kvGet<number>('collector.startedAt') === null) store.kvSet('collector.startedAt', this.deps.clock());
    void this.detailsLoop();
    const every = (job: JobName, firstMs: number, everyMs: number) => {
      const tick = () => {
        void this.run(job);
        this.timers.push(setTimeout(tick, everyMs));
      };
      this.timers.push(setTimeout(tick, firstMs));
    };
    every('probe', 20_000, this.deps.probeIntervalMs);
    every('sitemap', MINUTE, HOUR);
    every('watched', 10 * MINUTE, HOUR);

    const lastSweep = this.lastRun('sweep');
    if (!ingest.baselineDone || !lastSweep || this.deps.clock() - lastSweep.at > 26 * HOUR) {
      this.timers.push(setTimeout(() => void this.run('sweep'), 5000));
    }
    // Recalculate each night so the sweep stays on Belgrade time across DST changes.
    const untilSweep = () => Math.max(MINUTE, nextLocalTime(this.deps.clock(), SWEEP_HOUR) - this.deps.clock());
    const nightly = () => {
      if (this.sweepDue(this.deps.clock())) void this.run('sweep');
      this.timers.push(setTimeout(nightly, untilSweep()));
    };
    this.timers.push(setTimeout(nightly, untilSweep()));
    for (const t of this.timers) t.unref?.();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.deps.throttle.close();
    this.wake?.();
  }

  async run(job: JobName): Promise<void> {
    if (this.stopped || this.paused || this.isRunning(job)) return;
    const started = this.deps.clock();
    this.running.set(job, { startedAt: started, detail: 'Pokretanje…' });
    try {
      const info = await this[job]();
      this.deps.store.kvSet(`job.${job}`, { at: started, ok: true, info } satisfies JobRunDTO);
    } catch (err) {
      if (err instanceof ClosedError) return;
      const message = err instanceof Error ? err.message : String(err);
      this.deps.log(`job ${job} failed:`, message);
      this.deps.event?.('job_failed', `${job}: ${message}`);
      this.deps.store.kvSet(`job.${job}`, { at: started, ok: false, info: message } satisfies JobRunDTO);
    } finally {
      this.running.delete(job);
    }
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        const out = await fn();
        this.succeeded();
        return out;
      } catch (err) {
        if (!(err instanceof PaError) || !isProviderFailure(err)) throw err;
        this.failed(err);
        if (attempt >= 4 || this.stopped) throw err;
      }
    }
  }

  private succeeded(): void {
    if (this.health.state === 'ok' && this.health.failures === 0) return;
    const { alarmed, since, failures } = this.health;
    this.health = { ...OK };
    this.deps.store.kvSet('collector.health', this.health);
    const after = since === null ? '' : ` posle ${Math.max(1, Math.round((this.deps.clock() - since) / MINUTE))} min`;
    const elapsed = since === null ? '' : ` after ${Math.round((this.deps.clock() - since) / 1000)} s`;
    this.deps.log(`PA reachable again${elapsed} (${failures} errors)`);
    this.deps.event?.('recovered', `PA ponovo odgovara${after} (grešaka: ${failures})`);
    if (alarmed) this.deps.onAlarm?.('recovered', `Polovni automobili ponovo odgovara${after}.`);
  }

  private failed(err: PaError): void {
    const now = this.deps.clock();
    const failures = this.health.failures + 1;
    const backoff = Math.min(30 * MINUTE, MINUTE * 2 ** (failures - 1));
    const since = this.health.since ?? now;
    if (failures === 1) this.deps.event?.('backoff', err.message);
    this.health = { state: 'backoff', since, lastError: err.message, nextTryAt: now + backoff, failures, alarmed: this.health.alarmed };
    this.deps.throttle.pause(now + backoff);
    if (!this.health.alarmed && now - since >= BLOCKED_ALARM_AFTER) {
      this.health.alarmed = true;
      this.deps.event?.('alarm', err.message);
      this.deps.onAlarm?.('blocked', err.message);
    }
    this.deps.store.kvSet('collector.health', this.health);
    this.deps.log(`PA error (${err.message}), pausing ${Math.round(backoff / 1000)} s`);
  }

  private maxListingId(): number {
    return this.deps.store.get<{ m: number | null }>('SELECT MAX(id) AS m FROM listings')?.m ?? 0;
  }

  async probe(): Promise<string> {
    const { store, ingest } = this.deps;
    const knownMax = Math.max(store.kvGet<number>('probe.knownMax') ?? 0, this.maxListingId());
    let cursor = store.kvGet<number>('probe.cursor');
    if (cursor === null) {
      if (!knownMax) return 'čeka prvi sitemap/sweep da sazna gde je brojač';
      cursor = knownMax + 1;
    }
    // The sitemap and nightly sweep fill large gaps after an outage.
    if (knownMax - cursor > 3000) cursor = knownMax - 300;
    let id = cursor;
    let lastHit = cursor - 1;
    let misses = 0;
    let probes = 0;
    let cars = 0;
    let drafts = 0;
    const atFrontier = () => misses >= FRONTIER_MISSES && id > knownMax;
    while (probes < MAX_PROBES && !atFrontier() && !this.stopped) {
      if (ingest.listing(id)?.details_at) {
        lastHit = id;
        misses = 0;
        id++;
        continue;
      }
      // Most IDs on PA's shared counter belong to parts, not cars.
      this.report('probe', `ID ${id} · ${probes} provera · ${cars} novih automobila`);
      const part = await this.pa.detail(id, PRIO.probe, 'auto-part');
      probes++;
      let hit = part.kind !== 'gone';
      if (!hit) {
        const result = await this.pa.detail(id, PRIO.probe);
        probes++;
        if (result.kind === 'listing') {
          const detail = fromDetail(result.raw);
          if (detail) {
            ingest.applyDetail(detail, 'probe');
            cars++;
          }
        } else if (result.kind === 'draft') {
          store.run('INSERT OR IGNORE INTO drafts (id, first_at, next_at) VALUES (?, ?, ?)', id, this.deps.clock(), this.deps.clock() + 10 * MINUTE);
          drafts++;
        }
        hit = result.kind !== 'gone';
      }
      if (hit) {
        lastHit = id;
        misses = 0;
      } else misses++;
      id++;
    }
    // IDs past the frontier may not be allocated yet. Retry them next time.
    store.kvSet('probe.cursor', atFrontier() ? lastHit + 1 : id);
    const fromDrafts = await this.recheckDrafts();
    return `${probes} provera, ${cars} novih automobila, ${drafts} u pripremi, ${fromDrafts} objavljenih iz pripreme`;
  }

  private async recheckDrafts(): Promise<number> {
    const { store, ingest } = this.deps;
    const now = this.deps.clock();
    store.run('DELETE FROM drafts WHERE first_at < ?', now - DRAFT_TTL);
    const due = store.all<{ id: number; attempts: number }>('SELECT id, attempts FROM drafts WHERE next_at <= ? ORDER BY next_at LIMIT 30', now);
    let published = 0;
    for (const [done, draft] of due.entries()) {
      if (this.stopped) break;
      this.report('probe', 'Provera oglasa u pripremi', { done, total: due.length, unit: 'oglasa' });
      const result = await this.pa.detail(draft.id, PRIO.probe);
      if (result.kind === 'draft') {
        const wait = Math.min(4 * HOUR, 10 * MINUTE * 2 ** (draft.attempts + 1));
        store.run('UPDATE drafts SET attempts = attempts + 1, next_at = ? WHERE id = ?', this.deps.clock() + wait, draft.id);
        continue;
      }
      if (result.kind === 'listing') {
        const detail = fromDetail(result.raw);
        if (detail) ingest.applyDetail(detail, 'probe');
        published++;
      }
      store.run('DELETE FROM drafts WHERE id = ?', draft.id);
    }
    return published;
  }

  async sitemap(): Promise<string> {
    const { store, ingest } = this.deps;
    this.report('sitemap', 'Učitavanje sitemapa…');
    const ids = await this.pa.latestCarSitemapIds(PRIO.sweep);
    if (!ids.length) return 'prazan sitemap';
    const max = Math.max(...ids);
    store.kvSet('probe.knownMax', Math.max(store.kvGet<number>('probe.knownMax') ?? 0, max));
    if (store.kvGet<number>('probe.cursor') === null) store.kvSet('probe.cursor', max + 1);
    // The first sweep fills the database more cheaply than individual requests.
    if (!ingest.baselineDone) return `${ids.length} u sitemapu; brojač je na ${max}`;
    const recent = (store.kvGet<number>('probe.cursor') ?? max) - SITEMAP_WINDOW;
    const missing = ids.filter((id) => id >= recent && !store.get('SELECT 1 FROM listings WHERE id = ? UNION ALL SELECT 1 FROM drafts WHERE id = ?', id, id));
    let added = 0;
    const batch = missing.slice(-150);
    for (const [done, id] of batch.entries()) {
      if (this.stopped) break;
      this.report('sitemap', `ID ${id} · ${added} dodato`, { done, total: batch.length, unit: 'oglasa' });
      const result = await this.pa.detail(id, PRIO.urgent);
      if (result.kind !== 'listing') continue;
      const detail = fromDetail(result.raw);
      if (!detail) continue;
      ingest.applyDetail(detail, 'sitemap');
      added++;
    }
    return `${ids.length} u sitemapu, ${missing.length} nepoznatih, ${added} dodato`;
  }

  async sweep(): Promise<string> {
    const { store, ingest } = this.deps;
    const started = this.deps.clock();
    this.report('sweep', 'Učitavanje marki…');
    const first = await this.pa.search({}, 1, PRIO.sweep);
    if (!first.brands.length) throw new PaError('no brand list in search results', 200, false);
    const part = ingest.baselineDone ? (store.kvGet<number>('sweep.part') ?? 0) % SWEEP_PARTS : null;
    const parts = this.sweepParts(first.brands);
    const brands = part === null ? first.brands : first.brands.filter((b) => parts[b] === part);
    let seen = 0;
    let removed = 0;
    const which = part === null ? 'sve marke' : `deo ${part + 1}/${SWEEP_PARTS}`;
    for (const [done, brand] of brands.entries()) {
      if (this.stopped) throw new ClosedError();
      let brandSeen = 0;
      const update = (page: string) =>
        this.report('sweep', `${which} · ${brand}${page} · ${seen + brandSeen} oglasa`, { done, total: brands.length, unit: 'marki' });
      update('');
      seen += await this.sweepRange(brand, null, PRIO.sweep, started, false, (count, page, pages, years) => {
        brandSeen += count;
        update(`${years ? ` (${years.join('–')})` : ''} · strana ${page}/${Math.max(page, pages)}`);
      });
      removed += this.recordMisses('brand = ?', [brand], started);
    }
    // Renamed or delisted brands never appear in the rotation.
    removed += this.recordMisses("COALESCE(brand, '') NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(first.brands)], started);
    if (!ingest.baselineDone) {
      store.kvSet('collector.baselineAt', this.deps.clock());
      if (store.kvGet<number>('probe.cursor') === null) store.kvSet('probe.cursor', this.maxListingId() + 1);
    }
    if (part !== null) store.kvSet('sweep.part', (part + 1) % SWEEP_PARTS);
    store.kvSet('collector.lastSweepTotal', first.total);
    return `${which}: ${seen} oglasa u ${brands.length} marki (PA kaže ${first.total} ukupno), ${removed} uklonjeno`;
  }

  private sweepParts(brands: string[]): Record<string, number> {
    const { store } = this.deps;
    const saved = store.kvGet<Record<string, number>>('sweep.parts') ?? {};
    const counts = new Map(
      store
        .all<{ brand: string; n: number }>("SELECT brand, COUNT(*) AS n FROM listings WHERE status = 'active' AND superseded = 0 GROUP BY brand")
        .map((r) => [r.brand, r.n]),
    );
    const weight = (brand: string) => Math.max(1, counts.get(brand) ?? 0);
    const parts: Record<string, number> = {};
    const load: number[] = Array.from({ length: SWEEP_PARTS }, () => 0);
    for (const brand of brands) {
      const part = saved[brand];
      if (part === undefined || part < 0 || part >= SWEEP_PARTS) continue;
      parts[brand] = part;
      load[part] += weight(brand);
    }
    const newBrands = brands.filter((brand) => parts[brand] === undefined).sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
    for (const brand of newBrands) {
      const part = load.indexOf(Math.min(...load));
      parts[brand] = part;
      load[part] += weight(brand);
    }
    store.kvSet('sweep.parts', parts);
    return parts;
  }

  // A listing can move between pages mid-sweep. Confirm on a later night but date removal to the first miss.
  private recordMisses(where: string, params: (string | number)[], started: number): number {
    const { store, ingest } = this.deps;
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

  async sweepRange(
    brand: string,
    years: [number, number] | null,
    prio: number,
    started: number,
    checkRemovals: boolean,
    onPage?: (count: number, page: number, pages: number, years: [number, number] | null) => void,
  ): Promise<number> {
    const params: Record<string, string | number> = { brand };
    if (years) Object.assign(params, { yearFrom: years[0], yearTo: years[1] });
    const first = await this.pa.search(params, 1, prio);
    if (first.total > MAX_PARTITION) {
      const [from, to] = years ?? [1900, localParts(this.deps.clock()).y + 1];
      if (from < to) {
        let seen = 0;
        for (const half of splitYears(from, to)) seen += await this.sweepRange(brand, half, prio, started, checkRemovals, onPage);
        return seen;
      }
    }
    let seen = this.ingestSummaries(first.items);
    onPage?.(seen, 1, first.pageCount, years);
    for (let page = 2; page <= first.pageCount; page++) {
      if (this.stopped) throw new ClosedError();
      const next = await this.pa.search(params, page, prio);
      if (!next.items.length) break;
      const count = this.ingestSummaries(next.items);
      seen += count;
      onPage?.(count, page, first.pageCount, years);
    }
    if (!checkRemovals) return seen;
    const yearCond = years ? 'AND year BETWEEN ? AND ?' : '';
    this.deps.store.run(
      `UPDATE listings SET check_removed = 1
       WHERE brand = ? ${yearCond} AND status = 'active' AND superseded = 0 AND last_seen_at < ? AND check_removed = 0`,
      brand,
      ...(years ?? []),
      started,
    );
    return seen;
  }

  private ingestSummaries(items: Record<string, unknown>[]): number {
    let seen = 0;
    for (const raw of items) {
      const summary = fromSummary(raw);
      if (!summary) continue;
      this.deps.ingest.upsertSummary(summary, 'sweep');
      seen++;
    }
    return seen;
  }

  async watched(): Promise<string> {
    const { store } = this.deps;
    const started = this.deps.clock();
    const groups = new Map<string, { brand: string; year: number | null; ids: number[] }>();
    for (const { id, brand, year } of this.deps.watched()) {
      const key = `${brand}|${year}`;
      const group = groups.get(key);
      if (group) group.ids.push(id);
      else groups.set(key, { brand, year, ids: [id] });
    }
    let budget = WATCHED_BUDGET;
    let checked = 0;
    const smallestFirst = [...groups.values()].sort((a, b) => a.ids.length - b.ids.length);
    for (const [done, { brand, year, ids }] of smallestFirst.entries()) {
      if (this.stopped || budget <= 0) break;
      this.report('watched', `${brand} ${year ?? ''} · ${checked} provereno`, { done, total: groups.size, unit: 'grupa' });
      const total = store.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM listings WHERE brand = ? AND year IS ? AND status = 'active'",
        brand,
        year,
      )!.n;
      // A whole year can take fewer requests than checking each watched listing.
      const pages = Math.ceil(total / PAGE_SIZE);
      if (year !== null && pages < ids.length) {
        budget -= pages;
        checked += await this.sweepRange(brand, [year, year], PRIO.urgent, started, true);
        continue;
      }
      for (const id of ids) {
        if (this.stopped || budget-- <= 0) break;
        await this.checkDetail(id, PRIO.urgent);
        checked++;
      }
    }
    return `${checked} provereno (${groups.size} grupa)`;
  }

  async checkDetail(id: number, prio: number): Promise<void> {
    const result = await this.pa.detail(id, prio);
    if (result.kind === 'gone' || result.kind === 'removed') {
      this.deps.ingest.markRemoved(id);
      return;
    }
    // Drafts may be under review, not removed.
    const detail = result.kind === 'listing' ? fromDetail(result.raw) : null;
    if (detail) this.deps.ingest.applyDetail(detail, 'details');
    else this.park(id);
  }

  // details_at = 0 means attempted, with no usable details. Only a change should requeue it.
  private park(id: number): void {
    this.failures.delete(id);
    this.deps.store.run(
      'UPDATE listings SET details_stale = 0, check_removed = 0, details_at = COALESCE(details_at, 0), last_seen_at = ?, missed_at = NULL WHERE id = ?',
      this.deps.clock(),
      id,
    );
  }

  nextDetailTask(): { id: number; prio: number } | null {
    const urgent = this.deps.store.get<{ id: number }>(
      'SELECT id FROM listings WHERE details_stale = 1 OR check_removed = 1 ORDER BY check_removed DESC, id DESC LIMIT 1',
    );
    if (urgent) return { id: urgent.id, prio: PRIO.urgent };
    const backfill = this.deps.store.get<{ id: number }>(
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
      // Backfilling would consume every other request slot during a sweep.
      if (task.prio === PRIO.backfill && this.isRunning('sweep')) {
        await this.sleep(5000);
        continue;
      }
      try {
        await this.checkDetail(task.id, task.prio);
        this.failures.delete(task.id);
      } catch (err) {
        if (err instanceof ClosedError) return;
        if (err instanceof PaError && isProviderFailure(err)) continue;
        const attempts = (this.failures.get(task.id) ?? 0) + 1;
        this.failures.set(task.id, attempts);
        if (!(err instanceof PaError) || attempts >= 3) {
          this.deps.log('details failed for', task.id, err instanceof Error ? err.message : err);
          this.park(task.id);
        }
      }
    }
  }
}
