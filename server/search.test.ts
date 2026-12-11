import { beforeEach, describe, expect, it } from 'vitest';
import { normalizeFilters, setSimilarToggle, similarFilters, similarToggleOn, type FiltersInput, type SimilarToggle, type Sort } from '../shared/filters';
import { cityCoords } from '../shared/geo';
import { DAY } from '../shared/time';
import { Alerts } from './alerts';
import { Ingest } from './collector/ingest';
import { fromDetail, fromSummary } from './collector/normalize';
import { Store } from './db';
import { market, marketPosition, similarCar } from './market';
import { type SearchCtx, matches, search } from './search';
import { T0, rawDetail, rawSummary } from './testkit';

function setup() {
  const store = new Store(':memory:');
  const now = { t: T0 };
  const inbox: number[] = [];
  const alerts = new Alerts(store, () => now.t, { inbox: (u) => inbox.push(u), listingsAdded: () => {} });
  const ingest = new Ingest(store, () => now.t, alerts);
  store.run("INSERT INTO users (id, email, name, role, created_at) VALUES (1, 'a@x.rs', 'Ana', 'admin', 0), (2, 'b@x.rs', 'Bora', 'member', 0)");
  return { store, now, ingest, alerts, inbox };
}

const bg = cityCoords('Beograd')!;
const ctx = (userId = 1): SearchCtx => ({ userId, home: { lat: bg.lat, lon: bg.lon }, now: T0 });

describe('search', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    const add = (id: number, o: Record<string, unknown>) => t.ingest.applyDetail(fromDetail(rawDetail({ id, ...o }))!, 'probe');
    add(1, { price: 6000, year: 2010, fuel: 'Benzin', gearBox: 'Manuelni 5 brzina', description: 'Oštećen prednji branik', model: 'Golf 6', title: 'VW Golf 6' });
    add(2, { price: 12_000, year: 2017, gearBox: 'Automatski / poluautomatski', model: 'Golf 7', condition: ['Prvi vlasnik', 'Servisna knjiga'], horsePower: 150 });
    add(3, { price: null, year: 2019, brand: 'Škoda', model: 'Octavia', title: 'Škoda Octavia', owner: { roles: ['ROLE_DEALER'] }, chassisNumber: null });
    add(4, { price: 3000, year: 2005, brand: 'Opel', model: 'Astra', title: 'Opel Astra', owner: { roles: [], city: 'Niš' }, chassisNumber: null });
    // Cities: 1–2 Novi Sad (owner city), 3 unknown, 4 Niš.
  });

  const ids = (f: FiltersInput, sort: Sort = 'newest', userId = 1) => search(t.store, normalizeFilters(f), sort, ctx(userId), 0, 50).items.map((c) => c.id);

  it('filters by brand and model, ranges, fuel, gearbox and condition tags', () => {
    expect(ids({})).toEqual([4, 3, 2, 1]);
    expect(ids({ cars: [{ brand: 'Volkswagen', models: ['Golf 7'] }, { brand: 'Opel' }] })).toEqual([4, 2]);
    expect(ids({ priceTo: 7000 })).toEqual([4, 1]);
    expect(ids({ yearFrom: 2010, yearTo: 2017 })).toEqual([2, 1]);
    expect(ids({ fuels: ['Benzin'] })).toEqual([1]);
    expect(ids({ gearbox: 'automatic' })).toEqual([2]);
    expect(ids({ gearbox: 'manual' })).toEqual([4, 3, 1]);
    expect(ids({ conditions: ['Prvi vlasnik'] })).toEqual([2]);
    expect(ids({ powerFrom: 120 })).toEqual([2]);
    expect(ids({ seller: 'dealer' })).toEqual([3]);
    expect(ids({ withPrice: true })).toEqual([4, 2, 1]);
  });

  it('matches keywords without diacritics, and excludes words', () => {
    expect(ids({ keywords: 'ostecen' })).toEqual([1]);
    expect(ids({ exclude: 'oštećen, astra' })).toEqual([3, 2]);
    expect(ids({ keywords: 'servisna knjiga, prvi vlasnik' })).toEqual([2]);
  });

  it('measures distance from home and reports cars without a known place', () => {
    const r = search(t.store, normalizeFilters({ maxDistanceKm: 100 }), 'newest', ctx(), 0, 50);
    expect(r.items.map((c) => c.id)).toEqual([2, 1]);
    expect(r.items[0]!.distanceKm).toBeGreaterThan(60);
    expect(r.unknownLocation).toBe(1);
  });

  it('sorts honestly, prices without a price last', () => {
    expect(ids({}, 'price_asc')).toEqual([4, 1, 2, 3]);
    expect(ids({}, 'price_desc')).toEqual([2, 1, 4, 3]);
    expect(ids({}, 'year_desc')).toEqual([3, 2, 1, 4]);
  });

  it('hides what the user hid, but only for them, and archives removed cars', () => {
    t.store.run('INSERT INTO hidden (user_id, vehicle_id, created_at) VALUES (1, 2, 0)');
    expect(ids({})).toEqual([4, 3, 1]);
    expect(ids({}, 'newest', 2)).toEqual([4, 3, 2, 1]);
    t.ingest.markRemoved(4);
    expect(ids({})).toEqual([3, 1]);
    expect(ids({ status: 'removed' })).toEqual([4]);
    expect(ids({ status: 'all' })).toEqual([4, 3, 1]);
  });

  it('analyses the market for any filters, counting removed and hidden cars, ignoring status and posting filters', () => {
    t.store.run('INSERT INTO hidden (user_id, vehicle_id, created_at) VALUES (1, 2, 0)');
    t.ingest.markRemoved(4);
    const mk = (f: FiltersInput) => market(t.store, normalizeFilters(f), ctx(), T0);
    expect(mk({})).toMatchObject({ active: 3, removed: 1 });
    expect(mk({ gearbox: 'automatic' })).toMatchObject({ active: 1, removed: 0, medianPrice: 12_000 });
    expect(mk({ cars: [{ brand: 'Opel' }], status: 'active', postedWithinDays: 1, priceDropped: true })).toMatchObject({
      active: 0,
      removed: 1,
      filters: { status: 'active', postedWithinDays: null, priceDropped: false },
    });
  });

  it('places a price among similar cars, narrowed by the toggles, counting hidden cars', () => {
    const add = (id: number, o: Record<string, unknown>) => t.ingest.applyDetail(fromDetail(rawDetail({ id, model: 'Golf 7', ...o }))!, 'probe');
    const auto = 'Automatski / poluautomatski';
    add(10, { price: 10_000, year: 2016, gearBox: auto });
    add(11, { price: 11_000, year: 2017, gearBox: auto });
    add(12, { price: 13_000, year: 2018, gearBox: auto });
    add(13, { price: 14_000, year: 2017, gearBox: auto, fuel: 'Benzin' });
    add(14, { price: 9000, year: 2017 });
    add(15, { price: 8000, year: 2019, gearBox: auto });
    t.store.run('INSERT INTO hidden (user_id, vehicle_id, created_at) VALUES (1, 10, 0)');
    const row = t.store.get<Parameters<typeof similarCar>[0] & { id: number; price: number; mileage: number }>('SELECT * FROM listings WHERE id = 2')!;
    const pos = (...on: SimilarToggle[]) => marketPosition(t.store, row, similarFilters(similarCar(row), on), ctx());
    // Golf 7, 2016–2018, not itself: 10–14.
    expect(pos()).toMatchObject({ count: 5, median: 11_000, percentile: 60 });
    // Automatics only: 10–13, too few.
    expect(pos('gearbox')).toBeNull();
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 16, model: 'Golf 7', price: 12_500, year: 2016, gearBox: auto }))!, 'probe');
    expect(pos('gearbox')).toMatchObject({ count: 5, median: 12_500 });
    const car = similarCar(row);
    const narrowed = similarFilters(car, ['gearbox', 'year', 'fuel']);
    expect(narrowed).toMatchObject({ gearbox: 'automatic', yearFrom: 2017, yearTo: 2017, fuels: ['Dizel'] });
    expect(similarToggleOn(car, narrowed, 'gearbox')).toBe(true);
    expect(setSimilarToggle(car, narrowed, 'year', false)).toEqual(similarFilters(car, ['gearbox', 'fuel']));
    // Custom filters: every brand, 2016–2018 (10–14 and 16); a price cap is ignored, it's what's being compared.
    const custom = marketPosition(t.store, row, { ...similarFilters(car), cars: [], priceTo: 10_000 }, ctx());
    expect(custom).toMatchObject({ count: 6 });
  });

  it('counts every car in the market trend even when price histories are sampled', () => {
    t.store.kvSet('collector.startedAt', T0 - 21 * DAY);
    t.store.run('UPDATE listings SET published_at = ? WHERE id = 1', T0 - 7 * DAY);
    t.store.run('UPDATE listings SET published_at = ? WHERE id = 2', T0 - 20 * DAY);
    t.ingest.markRemoved(4);
    const full = market(t.store, normalizeFilters({}), ctx(), T0);
    const sampled = market(t.store, normalizeFilters({}), ctx(), T0, 2);
    expect(full.trend.map((w) => w.active)).toEqual([0, 1, 2, 3]);
    expect(sampled.trend.map((w) => w.active)).toEqual([0, 1, 2, 3]);
  });

  it('shows cars that got cheaper, biggest drop first', () => {
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '1', price: 5400, model: 'Golf 6', title: 'VW Golf 6', year: 2010, fuel: 'Benzin' }))!, 'sweep');
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '2', price: 11_900, model: 'Golf 7', year: 2017 }))!, 'sweep');
    expect(ids({ priceDropped: true }, 'drop_desc')).toEqual([1, 2]);
    expect(ids({ postedWithinDays: 1 })).toEqual([4, 3, 2, 1]);
    t.now.t += 3 * DAY;
    expect(search(t.store, normalizeFilters({ postedWithinDays: 1 }), 'newest', { ...ctx(), now: t.now.t }, 0, 50).total).toBe(0);
  });

  it('uses the same rules to match a single listing', () => {
    expect(matches(t.store, normalizeFilters({ priceTo: 7000 }), ctx(), 1)).toBe(true);
    expect(matches(t.store, normalizeFilters({ priceTo: 7000 }), ctx(), 2)).toBe(false);
  });
});

describe('alerts', () => {
  let t: ReturnType<typeof setup>;
  const saveSearch = (userId: number, f: FiltersInput, at = T0, alertsOn = 1) =>
    t.store.run(
      'INSERT INTO saved_searches (user_id, name, filters, sort, alerts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      userId,
      'test',
      JSON.stringify(normalizeFilters(f)),
      'newest',
      alertsOn,
      at,
      at,
    ).id;
  const kinds = (userId: number) => t.store.all<{ kind: string; listing_id: number }>('SELECT kind, listing_id FROM notifications WHERE user_id = ? ORDER BY id', userId);
  beforeEach(() => {
    t = setup();
  });

  it('tells each person about new cars matching their searches, once', () => {
    saveSearch(1, { cars: [{ brand: 'Volkswagen' }], priceTo: 10_000 });
    saveSearch(1, { fuels: ['Dizel'] });
    saveSearch(2, { priceTo: 5000 });
    saveSearch(2, { cars: [{ brand: 'Volkswagen' }] }, T0, 0);
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 10 }))!, 'probe');
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 10 }))!, 'details');
    expect(kinds(1)).toEqual([{ kind: 'new', listing_id: 10 }]);
    expect(kinds(2)).toEqual([]);
    expect(t.inbox).toEqual([1]);
  });

  it('only reports cars that appeared after the search was saved', () => {
    saveSearch(1, {}, T0 + 1000);
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 11 }))!, 'probe');
    expect(kinds(1)).toEqual([]);
  });

  it('reports price drops on matches and every price change on favorites, never twice', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 12, price: 9000 }))!, 'probe');
    saveSearch(1, { priceTo: 9500 }, T0 + 1);
    saveSearch(2, { priceTo: 9500 }, T0 + 1);
    t.store.run('INSERT INTO favorites (user_id, vehicle_id, created_at) VALUES (2, 12, 0)');
    const s = (price: number) => t.ingest.upsertSummary(fromSummary(rawSummary({ id: '12', price }))!, 'sweep');
    s(8500);
    expect(kinds(1)).toEqual([{ kind: 'price', listing_id: 12 }]);
    expect(kinds(2)).toEqual([{ kind: 'fav_price', listing_id: 12 }]);
    s(8500);
    s(8700); // up: only favorites hear about it
    expect(kinds(1)).toHaveLength(1);
    expect(kinds(2).map((n) => n.kind)).toEqual(['fav_price', 'fav_price']);
    t.ingest.markRemoved(12);
    expect(kinds(2).at(-1)).toEqual({ kind: 'fav_removed', listing_id: 12 });
  });

  it('reports a repost as a repost, to favorites and matching searches', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 20, chassisNumber: 'TMBZZZ1Z2AB012345' }))!, 'probe');
    t.store.run('INSERT INTO favorites (user_id, vehicle_id, created_at) VALUES (2, 20, 0)');
    saveSearch(1, {});
    t.ingest.markRemoved(20);
    t.now.t += DAY;
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 21, chassisNumber: 'TMBZZZ1Z2AB012345', publishDate: '2026-11-29 12:00:00' }))!, 'probe');
    expect(kinds(1)).toEqual([{ kind: 'repost', listing_id: 21 }]);
    expect(kinds(2)).toEqual([
      { kind: 'fav_removed', listing_id: 20 },
      { kind: 'fav_repost', listing_id: 21 },
    ]);
  });

  it('lists favorites and search matches for the hourly recheck', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 30, year: 2012 }))!, 'probe');
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31, brand: 'Opel', model: 'Astra', title: 'Opel Astra' }))!, 'probe');
    t.store.run('INSERT INTO favorites (user_id, vehicle_id, created_at) VALUES (1, 30, 0)');
    saveSearch(2, { cars: [{ brand: 'Opel' }] });
    expect(t.alerts.watched().sort((a, b) => a.id - b.id)).toEqual([
      { id: 30, brand: 'Volkswagen', year: 2012 },
      { id: 31, brand: 'Opel', year: 2015 },
    ]);
  });
});
