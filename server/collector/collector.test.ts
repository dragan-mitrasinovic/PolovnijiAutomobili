import { describe, expect, it, vi } from 'vitest';
import { DAY, HOUR } from '../../shared/time';
import { Store } from '../db';
import { T0, rawDetail, rawSummary } from '../testkit';
import { Collector, MAX_PARTITION, splitYears, type Pa, type WatchedListing } from './collector';
import { Ingest } from './ingest';
import { fromSummary } from './normalize';
import { type Category, type DetailResult, PaClient, PaError, type Raw, type SearchPage } from './pa';
import { Throttle } from './throttle';

class FakePa implements Pa {
  cars = new Map<number, Raw>();
  parts = new Set<number>();
  drafts = new Set<number>();
  removed = new Set<number>();
  listings: Raw[] = [];
  sitemap: number[] = [];
  calls: string[] = [];
  failNext = 0;

  async detail(id: number, _prio: number, category: Category = 'car'): Promise<DetailResult> {
    this.calls.push(`${category}:${id}`);
    if (this.failNext > 0) {
      this.failNext--;
      throw new PaError('detail: HTTP 403', 403, true);
    }
    if (category === 'auto-part') return this.parts.has(id) ? { kind: 'listing', raw: { id } } : { kind: 'gone' };
    if (this.drafts.has(id)) return { kind: 'draft' };
    if (this.removed.has(id)) return { kind: 'removed' };
    const raw = this.cars.get(id);
    return raw ? { kind: 'listing', raw } : { kind: 'gone' };
  }

  async search(params: Record<string, string | number>, page: number): Promise<SearchPage> {
    this.calls.push(`search:${JSON.stringify(params)}:${page}`);
    const brands = [...new Set(this.listings.map((l) => String(l.brand)))];
    const matches = this.listings.filter((listing) => {
      if (params.brand && listing.brand !== params.brand) return false;
      if (params.yearFrom === undefined) return true;
      const year = Number(listing.year);
      return year >= Number(params.yearFrom) && year <= Number(params.yearTo);
    });
    const items = matches.slice((page - 1) * 25, page * 25);
    return { total: matches.length, pageCount: Math.min(300, Math.ceil(matches.length / 25)), items, brands };
  }

  async latestCarSitemapIds(): Promise<number[]> {
    return this.sitemap;
  }
}

function setup(watched: WatchedListing[] = [], store = new Store(':memory:')) {
  const now = { t: T0 };
  const pa = new FakePa();
  const ingest = new Ingest(store, () => now.t, { fresh: () => {}, priceChanged: () => {}, removed: () => {} });
  const alarms: string[] = [];
  const events: string[] = [];
  const throttle = new Throttle(4000, () => Date.now());
  const collector = new Collector({
    store,
    ingest,
    pa,
    throttle,
    clock: () => now.t,
    log: () => {},
    watched: () => watched,
    probeIntervalMs: 60_000,
    onAlarm: (k) => alarms.push(k),
    event: (k) => events.push(k),
  });
  return { store, now, pa, ingest, collector, alarms, events, throttle };
}

describe('collector speed', () => {
  it('reschedules queued requests from the last grant without bypassing backoff', async () => {
    vi.useFakeTimers();
    try {
      const { collector, throttle, store } = setup();
      expect(collector.requestsPerSecond).toBe(0.25);
      void throttle.acquire(0);
      void throttle.acquire(0);
      void throttle.acquire(0);
      await vi.advanceTimersByTimeAsync(100);
      collector.setRequestsPerSecond(5);
      await vi.advanceTimersByTimeAsync(99);
      expect(throttle.queued).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(throttle.queued).toBe(1);
      throttle.pause(Date.now() + 1000);
      collector.setRequestsPerSecond(2);
      await vi.advanceTimersByTimeAsync(999);
      expect(throttle.queued).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(throttle.queued).toBe(0);
      collector.setRequestsPerSecond(0.05);
      expect(setup([], store).throttle.intervalMs).toBe(20_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('probe', () => {
  it('walks the id counter: cars in, drafts parked, parts skipped, and stops at the frontier', async () => {
    const t = setup();
    t.store.kvSet('probe.cursor', 100);
    t.pa.cars.set(100, rawDetail({ id: 100 }));
    t.pa.parts.add(101);
    t.pa.drafts.add(102);
    t.pa.parts.add(103);
    t.pa.cars.set(104, rawDetail({ id: 104 }));
    const info = await t.collector.probe();
    expect(info).toContain('2 novih automobila');
    expect(t.store.all('SELECT id FROM listings ORDER BY id')).toEqual([{ id: 100 }, { id: 104 }]);
    expect(t.store.get('SELECT id FROM drafts')).toEqual({ id: 102 });
    expect(t.store.kvGet('probe.cursor')).toBe(105);
    expect(t.pa.calls.slice(0, 4)).toEqual(['auto-part:100', 'car:100', 'auto-part:101', 'auto-part:102']);
    expect(t.pa.calls.filter((c) => c.startsWith('car:'))).toHaveLength(9);
  });

  it('keeps going past a gap of other categories when newer cars are known to exist', async () => {
    const t = setup();
    t.store.kvSet('probe.cursor', 200);
    t.store.kvSet('probe.knownMax', 220);
    t.pa.cars.set(215, rawDetail({ id: 215 }));
    await t.collector.probe();
    expect(t.store.get('SELECT id FROM listings')).toEqual({ id: 215 });
    expect(t.store.kvGet('probe.cursor')).toBe(216);
  });

  it('gets past a long run of other categories below the newest known id', async () => {
    const t = setup();
    t.store.kvSet('probe.cursor', 100);
    t.store.kvSet('probe.knownMax', 200);
    t.pa.cars.set(120, rawDetail({ id: 120 }));
    t.pa.cars.set(199, rawDetail({ id: 199 }));
    for (let i = 0; i < 4; i++) await t.collector.probe();
    expect(t.store.get('SELECT id FROM listings WHERE id = 199')).toEqual({ id: 199 });
  });

  it('publishes a draft once it goes live', async () => {
    const t = setup();
    t.store.kvSet('probe.cursor', 300);
    t.pa.drafts.add(300);
    await t.collector.probe();
    t.pa.drafts.delete(300);
    t.pa.cars.set(300, rawDetail({ id: 300 }));
    t.now.t += 11 * 60_000;
    const info = await t.collector.probe();
    expect(info).toContain('1 objavljenih iz pripreme');
    expect(t.store.get('SELECT COUNT(*) AS n FROM drafts')).toEqual({ n: 0 });
  });

  it('learns where the counter is from the sitemap and fetches only recent unknown cars', async () => {
    const t = setup();
    t.store.kvSet('collector.baselineAt', T0);
    t.pa.sitemap = [10, 20_000, 20_001];
    t.pa.cars.set(20_000, rawDetail({ id: 20_000 }));
    t.pa.cars.set(20_001, rawDetail({ id: 20_001 }));
    await t.collector.sitemap();
    expect(t.store.kvGet('probe.cursor')).toBe(20_002);
    expect(t.pa.calls).toEqual(['car:20000', 'car:20001']);
  });

  it('leaves unknown sitemap cars to the first full sweep', async () => {
    const t = setup();
    t.pa.sitemap = [20_000, 20_001];
    expect(await t.collector.sitemap()).toContain('brojač je na 20001');
    expect(t.pa.calls).toEqual([]);
    expect(t.store.kvGet('probe.cursor')).toBe(20_002);
  });
});

describe('sweeps', () => {
  it('reports live pages separately from the previous result and clears progress on completion', async () => {
    const t = setup();
    t.store.kvSet('collector.baselineAt', T0);
    t.store.kvSet('sweep.parts', { Audi: 0, BMW: 0, Fiat: 1 });
    t.store.kvSet('job.sweep', { at: T0 - DAY, ok: true, info: 'previous' });
    t.pa.listings = [rawSummary({ id: '1', brand: 'Audi' }), rawSummary({ id: '2', brand: 'Fiat' }),
      ...Array.from({ length: 26 }, (_, i) => rawSummary({ id: String(100 + i), brand: 'BMW' }))];
    const search = t.pa.search.bind(t.pa);
    let snapshot;
    t.pa.search = async (params, page) => {
      if (page === 2) snapshot = t.collector.runningJobs.sweep;
      return search(params, page);
    };
    const run = t.collector.run('sweep');
    expect(t.collector.lastRun('sweep')?.info).toBe('previous');
    await run;
    expect(snapshot).toMatchObject({
      startedAt: T0,
      detail: expect.stringContaining('deo 1/3 · BMW · strana 1/2 · 26 oglasa'),
      progress: { done: 1, total: 2 },
    });
    expect(t.collector.runningJobs).toEqual({});
    expect(t.collector.lastRun('sweep')?.info).toContain('27 oglasa');
  });

  it('clears failed scans without advancing the rotation', async () => {
    const t = setup();
    t.store.kvSet('collector.baselineAt', T0);
    t.store.kvSet('sweep.part', 2);
    await t.collector.run('sweep');
    expect(t.collector.runningJobs).toEqual({});
    expect(t.collector.lastRun('sweep')?.ok).toBe(false);
    expect(t.store.kvGet('sweep.part')).toBe(2);
  });

  it('splits a brand by year when PA would cut it off, and notes cars it missed without asking PA about each', async () => {
    const t = setup();
    const golfs = Array.from({ length: MAX_PARTITION + 50 }, (_, i) => rawSummary({ id: String(1000 + i), year: 2000 + (i % 20) }));
    t.pa.listings = [...golfs, rawSummary({ id: '50000', brand: 'Dacia', title: 'Dacia Sandero', model: 'Sandero' })];
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '60000', brand: 'Dacia' }))!, 'sweep');
    t.now.t += 1000;
    const info = await t.collector.sweep();
    expect(info).toContain(`sve marke: ${MAX_PARTITION + 51} oglasa`);
    expect(t.pa.calls.some((c) => c.includes('"yearFrom":1900'))).toBe(true);
    expect(t.pa.calls.some((c) => c.startsWith('car:'))).toBe(false);
    expect(t.store.get('SELECT status, check_removed, missed_at FROM listings WHERE id = 60000')).toEqual({ status: 'active', check_removed: 0, missed_at: T0 + 1000 });
    expect(t.store.get('SELECT COUNT(*) AS n FROM listings WHERE missed_at IS NOT NULL')).toEqual({ n: 1 });
    expect(t.store.kvGet('collector.baselineAt')).toBe(T0 + 1000);
    expect(t.store.kvGet('probe.cursor')).toBe(60001);
  });

  it('after the first fill, sweeps a third of the brands each night, each brand once every three nights', async () => {
    const t = setup();
    t.store.kvSet('collector.baselineAt', T0);
    const brands = ['Audi', 'BMW', 'Dacia', 'Fiat', 'Opel', 'Volkswagen'];
    t.pa.listings = brands.flatMap((brand, b) => Array.from({ length: (b + 1) * 3 }, (_, i) => rawSummary({ id: String(1000 * (b + 1) + i), brand })));
    const swept: string[][] = [];
    for (let night = 0; night < 4; night++) {
      t.pa.calls = [];
      await t.collector.sweep();
      swept.push([...new Set(t.pa.calls.flatMap((c) => /"brand":"([^"]+)"/.exec(c)?.[1] ?? []))].sort());
    }
    expect(swept.slice(0, 3).flat().sort()).toEqual(brands);
    expect(swept.slice(0, 3).every((n) => n.length === 2)).toBe(true);
    expect(swept[3]).toEqual(swept[0]);
  });

  it('removes a car missed on two nights, as of the first miss; seeing it in between starts over', async () => {
    const t = setup();
    t.store.kvSet('collector.baselineAt', T0);
    t.store.kvSet('sweep.parts', { Volkswagen: 0 });
    t.pa.listings = [rawSummary({ id: '1' })];
    for (const id of ['2', '3']) t.ingest.upsertSummary(fromSummary(rawSummary({ id }))!, 'sweep');
    const night = async () => {
      t.store.kvSet('sweep.part', 0);
      t.now.t += DAY;
      return t.collector.sweep();
    };
    await night();
    const firstMiss = t.now.t;
    expect(t.store.all('SELECT id, status, missed_at FROM listings WHERE id IN (2, 3) ORDER BY id')).toEqual([
      { id: 2, status: 'active', missed_at: firstMiss },
      { id: 3, status: 'active', missed_at: firstMiss },
    ]);
    t.pa.listings.push(rawSummary({ id: '3' }));
    expect(await night()).toContain('1 uklonjeno');
    expect(t.store.get('SELECT status, removed_at FROM listings WHERE id = 2')).toEqual({ status: 'removed', removed_at: firstMiss });
    expect(t.store.get('SELECT status, missed_at FROM listings WHERE id = 3')).toEqual({ status: 'active', missed_at: null });
    expect(t.pa.calls.some((c) => c.startsWith('car:'))).toBe(false);
  });

  it('sweeps every night', () => {
    const t = setup();
    expect(t.collector.sweepDue(T0)).toBe(true);
    t.store.kvSet('job.sweep', { at: T0, ok: true, info: '' });
    expect(t.collector.sweepDue(T0 + 6 * HOUR)).toBe(false);
    expect(t.collector.sweepDue(T0 + DAY - 60_000)).toBe(true);
    t.store.kvSet('job.sweep', { at: T0, ok: false, info: 'x' });
    expect(t.collector.sweepDue(T0 + HOUR)).toBe(true);
  });

  it('halves year ranges', () => {
    expect(splitYears(1900, 2027)).toEqual([
      [1900, 1963],
      [1964, 2027],
    ]);
  });
});

describe('details and health', () => {
  it('groups watched cars by year when a search costs fewer requests than individual checks', async () => {
    const watched = [
      { id: 1, brand: 'Volkswagen', year: 2015 },
      { id: 2, brand: 'Volkswagen', year: 2015 },
      { id: 3, brand: 'Volkswagen', year: 2016 },
    ];
    const t = setup(watched);
    for (const car of watched) t.ingest.upsertSummary(fromSummary(rawSummary(car))!, 'sweep');
    t.pa.listings = [rawSummary(watched[0])];
    t.pa.cars.set(3, rawDetail(watched[2]));
    t.now.t += 1000;

    await t.collector.watched();

    expect(t.pa.calls).toEqual(['car:3', expect.stringMatching(/^search:/)]);
    expect(t.ingest.listing(3)?.details_at).toBe(t.now.t);
    expect(t.ingest.listing(1)?.check_removed).toBe(0);
    expect(t.ingest.listing(2)).toMatchObject({ status: 'active', check_removed: 1 });
  });

  it('removes a listing that is gone, and queues removal checks before the backfill', async () => {
    const t = setup();
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '700' }))!, 'sweep');
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '701' }))!, 'sweep');
    t.store.run('UPDATE listings SET check_removed = 1 WHERE id = 700');
    expect(t.collector.nextDetailTask()).toEqual({ id: 700, prio: 1 });
    await t.collector.checkDetail(700, 1);
    expect(t.store.get('SELECT status FROM listings WHERE id = 700')).toEqual({ status: 'removed' });
    expect(t.collector.nextDetailTask()).toEqual({ id: 701, prio: 3 });
    t.pa.removed.add(701);
    await t.collector.checkDetail(701, 3);
    expect(t.store.get('SELECT status FROM listings WHERE id = 701')).toEqual({ status: 'removed' });
  });

  it('tells a taken-down listing from a draft by the status in PA’s 403', async () => {
    const answers: Record<string, [number, unknown]> = { 1: [403, { status: 'deleted' }], 2: [403, { status: 'inactive' }], 3: [403, { status: 'submitInProgress' }], 4: [404, {}] };
    const pa = new PaClient(new Throttle(0), async (url) => {
      const [status, body] = answers[url.split('/').at(-1)!]!;
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    });
    expect(await Promise.all([1, 2, 3, 4].map(async (id) => (await pa.detail(id, 1)).kind))).toEqual(['removed', 'removed', 'draft', 'gone']);
  });

  it('parks a listing whose details can’t be used, instead of asking for it forever', async () => {
    const t = setup();
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '300' }))!, 'sweep');
    t.pa.cars.set(300, { id: 300, title: 'bez marke' });
    const task = t.collector.nextDetailTask()!;
    await t.collector.checkDetail(task.id, task.prio);
    expect(t.collector.nextDetailTask()).toBeNull();
    // A 500 for one listing doesn't pause everything.
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '301' }))!, 'sweep');
    t.pa.detail = async () => {
      throw new PaError('detail: HTTP 500', 500, false);
    };
    await expect(t.collector.checkDetail(301, 3)).rejects.toThrow('500');
    expect(t.collector.healthState.state).toBe('ok');
  });

  it('retries after PA refuses, backs off, and raises the alarm only after half an hour of trouble', async () => {
    const t = setup();
    t.store.kvSet('probe.cursor', 900);
    t.pa.cars.set(900, rawDetail({ id: 900 }));
    t.pa.failNext = 2;
    await t.collector.probe();
    expect(t.store.get('SELECT id FROM listings')).toEqual({ id: 900 });
    expect(t.collector.healthState.state).toBe('ok');

    t.pa.failNext = 100;
    await t.collector.run('probe');
    expect(t.collector.healthState).toMatchObject({ state: 'backoff', failures: 4 });
    expect(t.collector.lastRun('probe')).toMatchObject({ ok: false });
    expect(t.alarms).toEqual([]);
    t.now.t += 31 * 60_000;
    await t.collector.run('probe');
    expect(t.alarms).toEqual(['blocked']);
    t.pa.failNext = 0;
    t.store.kvSet('probe.cursor', 900);
    await t.collector.run('probe');
    expect(t.alarms).toEqual(['blocked', 'recovered']);
    expect(t.collector.healthState.state).toBe('ok');
    expect(t.events).toEqual(['backoff', 'recovered', 'backoff', 'job_failed', 'alarm', 'job_failed', 'recovered']);
  });

  it('records pausing and resuming once each', () => {
    const t = setup();
    t.collector.setPaused(true);
    t.collector.setPaused(true);
    t.collector.setPaused(false);
    expect(t.events).toEqual(['paused', 'resumed']);
  });

  it('tells PA’s refusals apart from its answers and errors, with what the refusal looked like', async () => {
    const html = (title: string) => `<html><head><title>${title}</title></head><body>kontakt: x@y.rs</body></html>`;
    const answers: Record<string, () => Response> = {
      1: () => new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }),
      2: () => new Response(JSON.stringify({ status: 'inactive', ownerEmail: 'x@y.rs' }), { status: 403, headers: { 'content-type': 'application/json' } }),
      3: () => new Response(html('Attention Required! | Cloudflare'), { status: 403, headers: { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'abc-BEG' } }),
      4: () => new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
      5: () => new Response('Too many', { status: 429, headers: { 'retry-after': '60' } }),
      6: () => new Response('<html>bad gateway</html>', { status: 502 }),
    };
    const seen: { outcome: string; refusal?: { status: number; server: string | null; cfRay: string | null; cfMitigated: string | null; retryAfter: string | null; body: string } }[] = [];
    const pa = new PaClient(
      new Throttle(0),
      async (url) => {
        const id = url.split('/').at(-1)!;
        if (id === '7') throw new Error('timeout after 25000 ms');
        return answers[id]!();
      },
      { observer: (r) => seen.push({ outcome: r.outcome, refusal: r.refusal }) },
    );
    for (const id of [1, 2, 3, 4, 5, 6, 7]) await pa.detail(id, 1).catch(() => {});
    expect(seen.map((s) => s.outcome)).toEqual(['ok', 'ok', 'refused', 'refused', 'refused', 'server_error', 'network_error']);
    expect(seen[2]!.refusal).toMatchObject({ status: 403, server: 'cloudflare', cfRay: 'abc-BEG', body: 'Attention Required! | Cloudflare' });
    expect(seen[3]!.refusal).toMatchObject({ cfMitigated: 'challenge', body: '' });
    expect(seen[4]!.refusal).toMatchObject({ status: 429, retryAfter: '60', body: 'Too many' });
    // The listing's answer is still read after the observer looked at it.
    expect((await pa.detail(2, 1)).kind).toBe('removed');
  });

  it('stops asking PA for the rest of the UTC day once the daily limit is reached', async () => {
    const now = { t: T0 };
    const throttle = new Throttle(0, () => now.t);
    const limits: number[] = [];
    const pa = new PaClient(throttle, async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }), {
      clock: () => now.t,
      dailyLimit: 2,
      onDailyLimit: (until) => limits.push(until),
    });
    await pa.detail(1, 1);
    await pa.detail(2, 1);
    let done = false;
    const third = pa.detail(3, 1).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20));
    const midnight = Date.UTC(2026, 10, 29);
    expect(done).toBe(false);
    expect(limits).toEqual([midnight]);
    expect(throttle.pausedUntilAt).toBe(midnight);
    now.t = midnight + 1;
    throttle.resume();
    await third;
    expect(pa.requestsToday).toBe(1);
    expect(limits).toHaveLength(1);
  });
});
