import { beforeEach, describe, expect, it } from 'vitest';
import { DAY } from '../../shared/time';
import { Store } from '../db';
import { T0, rawDetail, rawSummary } from '../testkit';
import { Ingest, type IngestListener, type ListingRow } from './ingest';
import { cleanVin, emissionClass, fromDetail, fromSummary, photoBase, registeredUntil } from './normalize';

describe('normalize', () => {
  it('reads a search result; private sellers keep no name, dealers keep their business name', () => {
    const s = fromSummary(rawSummary({ id: '31000005', sellerName: 'Petar Petrović' }))!;
    expect(s).toMatchObject({ id: 31000005, brand: 'Volkswagen', model: 'Golf 7', price: 9000, powerHp: 105, sellerType: 'private', dealerName: null, city: 'Novi Sad' });
    expect(s.lat).toBeCloseTo(45.25, 1);
    expect(s.image).toBe('https://cdn.polovniautomobili.com/user-images/thumbs/3100/31000001/abcdef123456.jpg');
    const d = fromSummary(rawSummary({ dealer: 77, sellerName: 'Auto Plac Doo', city: 'Surčin' }))!;
    expect(d).toMatchObject({ sellerType: 'dealer', dealerName: 'Auto Plac Doo' });
    expect(d.lat).not.toBeNull(); // a Belgrade suburb, from GeoNames
    expect(fromSummary(rawSummary({ price: 0 }))!.price).toBeNull();
    expect(fromSummary({ id: 'x' })).toBeNull();
    // The trade note search results add to the title isn't in the detail page's title.
    expect(fromSummary(rawSummary({ title: 'Škoda Roomster 1.6tdi (može zamena)' }))!.title).toBe('Škoda Roomster 1.6tdi');
  });

  it('reads a detail page without the seller: no owner, no contacts in the text', () => {
    const d = fromDetail(rawDetail({ id: 31000006, tradeDescription: 'zamena, zovi 0641234567' }))!;
    expect(d).toMatchObject({ sellerType: 'private', ownerCity: 'Novi Sad', emission: 5, vin: 'WVWZZZAUZFW000006', conditions: ['Servisna knjiga', 'Garažiran'] });
    expect(JSON.stringify(d)).not.toMatch(/owner"|"roles|064 123|0641234567|profilePhoto|features/);
    expect(d.images.map((u) => u.split('/').at(-1))).toEqual(['aaaaaa.jpg', 'bbbbbb.jpg']);
    expect(d.publishedAt).toBe(T0);
    const dealer = fromDetail(rawDetail({ owner: { id: 9, roles: ['ROLE_USER', 'ROLE_DEALER'], city: 'Beograd' } }))!;
    expect(dealer).toMatchObject({ sellerType: 'dealer', ownerCity: null });
  });

  it('parses the small fields', () => {
    expect(emissionClass('Euro 6')).toBe(6);
    expect(emissionClass(null)).toBeNull();
    expect(registeredUntil('Nije registrovan')).toBeNull();
    expect(registeredUntil('12.2026.')).toBe(Date.UTC(2026, 11, 31, 23, 0) - 1); // end of 31 Dec, Belgrade
    expect(cleanVin(' wvwzzzauzfw123456 ')).toBe('WVWZZZAUZFW123456');
    expect(cleanVin('00000000000000000')).toBeNull();
    expect(cleanVin('123')).toBeNull();
    expect(photoBase('https://x/y/abc-370x278-dw.jpg')).toBe('https://x/y/abc.jpg');
  });
});

interface Heard {
  fresh: number[];
  prices: [number, number | null, number | null][];
  removed: number[];
}

function setup() {
  const store = new Store(':memory:');
  const now = { t: T0 };
  const heard: Heard = { fresh: [], prices: [], removed: [] };
  const listener: IngestListener = {
    fresh: (l: ListingRow) => heard.fresh.push(l.id),
    priceChanged: (l, _e, a, b) => heard.prices.push([l.id, a, b]),
    removed: (l) => heard.removed.push(l.id),
  };
  const ingest = new Ingest(store, () => now.t, listener);
  return { store, now, heard, ingest };
}

describe('ingest', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('adds a car from a sweep, then records price changes and ignores paid bumps', () => {
    const raw = rawSummary({ id: '31000100' });
    expect(t.ingest.upsertSummary(fromSummary(raw)!, 'sweep')).toBe(true);
    t.now.t += DAY;
    // A bump: only updatedAt/searchLiftedAt move.
    expect(t.ingest.upsertSummary(fromSummary({ ...raw, updatedAt: '2026-11-29 12:00:00' })!, 'sweep')).toBe(false);
    expect(t.heard.prices).toEqual([]);
    t.ingest.upsertSummary(fromSummary({ ...raw, price: 8500 })!, 'sweep');
    expect(t.heard.prices).toEqual([[31000100, 9000, 8500]]);
    const row = t.ingest.listing(31000100)!;
    expect(row).toMatchObject({ price: 8500, first_price: 9000, status: 'active' });
    expect(t.store.all('SELECT kind, old_value, new_value FROM listing_events')).toEqual([{ kind: 'price', old_value: 9000, new_value: 8500 }]);
    // Sweep cars before the first full sweep are just the baseline: no "new" news.
    expect(t.heard.fresh).toEqual([]);
  });

  it('treats a probed car as news, but not an old one found by a sweep after the baseline', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000200 }))!, 'probe');
    expect(t.heard.fresh).toEqual([31000200]);
    t.store.kvSet('collector.baselineAt', T0);
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000201, publishDate: '2026-10-01 10:00:00' }))!, 'details');
    expect(t.heard.fresh).toEqual([31000200]);
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '31000202' }))!, 'sweep');
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000202 }))!, 'details');
    expect(t.heard.fresh).toEqual([31000200, 31000202]);
  });

  it('marks removed listings once, and brings them back if they show up again', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000300 }))!, 'probe');
    t.ingest.markRemoved(31000300);
    t.ingest.markRemoved(31000300);
    expect(t.heard.removed).toEqual([31000300]);
    expect(t.ingest.listing(31000300)).toMatchObject({ status: 'removed', removed_at: T0 });
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '31000300' }))!, 'sweep');
    expect(t.ingest.listing(31000300)).toMatchObject({ status: 'active', removed_at: null });
    // A detail page that says it's no longer active removes it.
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000300, status: 'inactive' }))!, 'details');
    expect(t.ingest.listing(31000300)!.status).toBe('removed');
  });

  it('links a repost by VIN: one car, the old listing hidden, history carried over', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000400, price: 9500, chassisNumber: 'WVWZZZAUZFW999999' }))!, 'probe');
    t.ingest.markRemoved(31000400);
    t.now.t += 20 * DAY;
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000450, price: 8900, chassisNumber: 'WVWZZZAUZFW999999', publishDate: '2026-12-18 12:00:00' }))!, 'probe');
    const repost = t.ingest.listing(31000450)!;
    expect(repost).toMatchObject({ vehicle_id: 31000400, repost_of: 31000400, reposts: 1, first_price: 9500, vehicle_since: T0 });
    expect(t.ingest.listing(31000400)!.superseded).toBe(1);
    expect(t.store.get("SELECT old_value, new_value FROM listing_events WHERE kind = 'reposted'")).toEqual({ old_value: 9500, new_value: 8900 });
    expect(t.heard.fresh).toEqual([31000400, 31000450]);
  });

  it('moves favorites, notes and hiding made on a listing to the car it turns out to be a repost of', () => {
    t.store.run("INSERT INTO users (id, email, name, role, created_at) VALUES (1, 'a@x', 'A', 'admin', 0), (2, 'b@x', 'B', 'member', 0)");
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000700, chassisNumber: 'WVWZZZAUZFW777777' }))!, 'probe');
    t.store.run("INSERT INTO notes (user_id, vehicle_id, text, updated_at) VALUES (1, 31000700, 'staro', 0)");
    t.ingest.markRemoved(31000700);
    // Seen by a sweep first: looks like a car of its own until its details arrive.
    t.ingest.upsertSummary(fromSummary(rawSummary({ id: '31000750' }))!, 'sweep');
    t.store.run('INSERT INTO favorites (user_id, vehicle_id, created_at) VALUES (2, 31000750, 0)');
    t.store.run("INSERT INTO notes (user_id, vehicle_id, text, updated_at) VALUES (1, 31000750, 'novo', 0), (2, 31000750, 'b', 0)");
    t.store.run('INSERT INTO hidden (user_id, vehicle_id, created_at) VALUES (2, 31000750, 0)');
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000750, chassisNumber: 'WVWZZZAUZFW777777' }))!, 'details');
    expect(t.ingest.listing(31000750)!.vehicle_id).toBe(31000700);
    expect(t.store.all('SELECT user_id, vehicle_id FROM favorites')).toEqual([{ user_id: 2, vehicle_id: 31000700 }]);
    expect(t.store.all('SELECT user_id, text FROM notes WHERE vehicle_id = 31000700 ORDER BY user_id')).toEqual([
      { user_id: 1, text: 'staro\n\nnovo' },
      { user_id: 2, text: 'b' },
    ]);
    expect(t.store.all('SELECT vehicle_id FROM hidden')).toEqual([{ vehicle_id: 31000700 }]);
    expect(t.store.get('SELECT COUNT(*) AS n FROM notes WHERE vehicle_id = 31000750')).toEqual({ n: 0 });
  });

  it('links a repost without a VIN by its fingerprint, but not a different car', () => {
    const noVin = { chassisNumber: null };
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000500, ...noVin, mileage: 150_000 }))!, 'probe');
    t.ingest.markRemoved(31000500);
    t.now.t += 5 * DAY;
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000501, ...noVin, mileage: 150_400, publishDate: '2026-12-03 12:00:00' }))!, 'probe');
    expect(t.ingest.listing(31000501)!.repost_of).toBe(31000500);
    // Same model, very different mileage: another car.
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000502, ...noVin, mileage: 90_000, publishDate: '2026-12-03 12:00:00' }))!, 'probe');
    expect(t.ingest.listing(31000502)!.repost_of).toBeNull();
  });

  it('indexes text for keyword search, without diacritics', () => {
    t.ingest.applyDetail(fromDetail(rawDetail({ id: 31000600, description: 'Garažiran, oštećen branik' }))!, 'probe');
    const hit = (q: string) => t.store.all('SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?', q).length;
    expect(hit('"ostecen"*')).toBe(1);
    expect(hit('"panorama krov"*')).toBe(1);
    expect(hit('"metan"*')).toBe(0);
  });
});
