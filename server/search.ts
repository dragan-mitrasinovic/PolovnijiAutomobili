import type { SQLInputValue } from 'node:sqlite';
import { type Filters, type Sort, phrases } from '../shared/filters';
import { DAY } from '../shared/time';
import type { FeedCard, ListingCard, SearchResultDTO } from '../shared/types';
import type { Store } from './db';

export interface SearchCtx {
  userId: number;
  /** The user's home city (for distances); null when unknown. */
  home: { lat: number; lon: number } | null;
  now: number;
}

type CardContext = Pick<SearchCtx, 'userId' | 'home'>;

interface Where {
  sql: string;
  params: SQLInputValue[];
}

/** When a listing was published; unknown (null) for one only seen in search results until its details load. */
export const PUBLISHED = "COALESCE(l.published_at, CASE WHEN l.source <> 'sweep' THEN l.first_seen_at END)";

const ftsQuery = (list: string[]) => list.map((p) => `"${p}"*`);

/**
 * The SQL condition for a set of filters, on `listings l`. Always only the newest listing of each car (reposts
 * merged); unless `hidden` is true, nothing the user has hidden.
 */
export function buildWhere(f: Filters, ctx: SearchCtx, opts: { distance?: boolean; hidden?: boolean } = {}): Where {
  const conds: string[] = ['l.superseded = 0'];
  const params: SQLInputValue[] = [];
  if (!opts.hidden) {
    conds.push('NOT EXISTS (SELECT 1 FROM hidden h WHERE h.user_id = ? AND h.vehicle_id = l.vehicle_id)');
    params.push(ctx.userId);
  }
  const add = (sql: string, ...p: SQLInputValue[]) => {
    conds.push(sql);
    params.push(...p);
  };
  const inList = (column: string, values: readonly string[]) => {
    if (values.length) add(`${column} IN (${values.map(() => '?').join(', ')})`, ...values);
  };
  const between = (column: string, from: number | null, to: number | null) => {
    if (from !== null) add(`${column} >= ?`, from);
    if (to !== null) add(`${column} <= ?`, to);
  };

  if (f.status !== 'all') add('l.status = ?', f.status);
  if (f.cars.length) {
    const ors: string[] = [];
    for (const car of f.cars) {
      if (car.models.length) {
        ors.push(`(l.brand = ? AND l.model IN (${car.models.map(() => '?').join(', ')}))`);
        params.push(car.brand, ...car.models);
      } else {
        ors.push('l.brand = ?');
        params.push(car.brand);
      }
    }
    conds.push(`(${ors.join(' OR ')})`);
  }
  between('l.price', f.priceFrom, f.priceTo);
  between('l.year', f.yearFrom, f.yearTo);
  between('l.mileage', f.kmFrom, f.kmTo);
  between('l.power_hp', f.powerFrom, f.powerTo);
  between('l.engine_cc', f.ccFrom, f.ccTo);
  if (f.withPrice) add('l.price IS NOT NULL');
  inList('l.fuel', f.fuels);
  if (f.gearbox === 'manual') add("l.gearbox LIKE 'Manuelni%'");
  if (f.gearbox === 'automatic') add("l.gearbox LIKE 'Automatski%'");
  inList('l.chassis', f.chassis);
  inList('l.drive', f.drives);
  if (f.emissionMin) add('l.emission >= ?', f.emissionMin);
  inList('l.color', f.colors);
  for (const c of f.conditions) add('EXISTS (SELECT 1 FROM json_each(l.conditions) WHERE value = ?)', c);
  if (f.damaged === 'no') add("l.damaged = 'Nije oštećen'");
  if (f.damaged === 'yes') add("l.damaged LIKE 'Oštećen%'");
  if (f.registered) add('l.registered_until >= ?', ctx.now);
  if (f.seller !== 'any') add('l.seller_type = ?', f.seller);
  if (f.maxDistanceKm && ctx.home && opts.distance !== false) {
    add('l.lat IS NOT NULL AND dist_km(l.lat, l.lon, ?, ?) <= ?', ctx.home.lat, ctx.home.lon, f.maxDistanceKm);
  }
  for (const q of ftsQuery(phrases(f.keywords))) add('l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?)', q);
  const excluded = ftsQuery(phrases(f.exclude));
  if (excluded.length) add('l.id NOT IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?)', excluded.join(' OR '));
  if (f.postedWithinDays) add(`${PUBLISHED} >= ?`, ctx.now - f.postedWithinDays * DAY);
  if (f.priceDropped) add('l.price < l.first_price');
  return { sql: conds.join(' AND '), params };
}

const ORDER: Record<Sort, string> = {
  // PA's ids come from one counter, so the id is the publish order even before a listing's details (with its date) load.
  newest: 'l.id DESC',
  price_asc: 'l.price IS NULL, l.price ASC, l.id DESC',
  price_desc: 'l.price IS NULL, l.price DESC, l.id DESC',
  km_asc: 'l.mileage IS NULL, l.mileage ASC, l.id DESC',
  year_desc: 'l.year IS NULL, l.year DESC, l.id DESC',
  year_asc: 'l.year IS NULL, l.year ASC, l.id DESC',
  power_desc: 'l.power_hp IS NULL, l.power_hp DESC, l.id DESC',
  drop_desc:
    'CASE WHEN l.price < l.first_price THEN (l.first_price - l.price) * 1.0 / l.first_price ELSE 0 END DESC, l.id DESC',
};

interface CardRow {
  id: number;
  vehicle_id: number;
  title: string;
  brand: string;
  model: string;
  year: number | null;
  price: number | null;
  first_price: number | null;
  currency: string;
  mileage: number | null;
  fuel: string | null;
  gearbox: string | null;
  power_hp: number | null;
  engine_cc: number | null;
  chassis: string | null;
  city: string | null;
  published_at: number | null;
  first_seen_at: number;
  source: string;
  vehicle_since: number | null;
  reposts: number;
  image: string | null;
  images_count: number;
  seller_type: 'dealer' | 'private' | null;
  dealer_name: string | null;
  status: 'active' | 'removed';
  removed_at: number | null;
  fav: number;
  noted: number;
  dist: number | null;
}

const CARD_SELECT = `l.id, l.vehicle_id, l.title, l.brand, l.model, l.year, l.price, l.first_price, l.currency, l.mileage, l.fuel,
  l.gearbox, l.power_hp, l.engine_cc, l.chassis, l.city, l.published_at, l.first_seen_at, l.source, l.vehicle_since, l.reposts, l.image,
  l.images_count, l.seller_type, l.dealer_name, l.status, l.removed_at,
  EXISTS (SELECT 1 FROM favorites fa WHERE fa.user_id = ? AND fa.vehicle_id = l.vehicle_id) AS fav,
  EXISTS (SELECT 1 FROM notes n WHERE n.user_id = ? AND n.vehicle_id = l.vehicle_id) AS noted`;

function cardSelect(ctx: CardContext): Where {
  if (ctx.home) return { sql: `${CARD_SELECT}, dist_km(l.lat, l.lon, ?, ?) AS dist`, params: [ctx.userId, ctx.userId, ctx.home.lat, ctx.home.lon] };
  return { sql: `${CARD_SELECT}, NULL AS dist`, params: [ctx.userId, ctx.userId] };
}

function toCard(r: CardRow): ListingCard {
  const publishedAt = r.published_at ?? (r.source === 'sweep' ? null : r.first_seen_at);
  return {
    id: r.id,
    vehicleId: r.vehicle_id,
    title: r.title,
    brand: r.brand,
    model: r.model,
    year: r.year,
    price: r.price,
    firstPrice: r.first_price !== null && r.first_price !== r.price ? r.first_price : null,
    currency: r.currency,
    mileage: r.mileage,
    fuel: r.fuel,
    gearbox: r.gearbox,
    powerHp: r.power_hp,
    engineCc: r.engine_cc,
    chassis: r.chassis,
    city: r.city,
    distanceKm: r.dist === null ? null : Math.round(r.dist),
    publishedAt,
    vehicleSince: r.vehicle_since ?? publishedAt,
    reposts: r.reposts,
    image: r.image,
    imagesCount: r.images_count,
    sellerType: r.seller_type,
    dealerName: r.dealer_name,
    status: r.status,
    removedAt: r.removed_at,
    favorite: r.fav === 1,
    hasNote: r.noted === 1,
  };
}

export function search(store: Store, f: Filters, sort: Sort, ctx: SearchCtx, offset: number, limit: number): SearchResultDTO {
  const where = buildWhere(f, ctx);
  const select = cardSelect(ctx);
  const items = store
    .all<CardRow>(`SELECT ${select.sql} FROM listings l WHERE ${where.sql} ORDER BY ${ORDER[sort]} LIMIT ? OFFSET ?`, ...select.params, ...where.params, limit, offset)
    .map(toCard);
  const total = store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM listings l WHERE ${where.sql}`, ...where.params)!.n;
  let unknownLocation = 0;
  if (f.maxDistanceKm && ctx.home) {
    const loose = buildWhere(f, ctx, { distance: false });
    unknownLocation = store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM listings l WHERE ${loose.sql} AND l.lat IS NULL`, ...loose.params)!.n;
  }
  return { total, offset, items, unknownLocation };
}

/** Whether one listing matches a saved search (the same SQL as the search itself, so they never disagree). */
export function matches(store: Store, f: Filters, ctx: SearchCtx, listingId: number): boolean {
  const where = buildWhere(f, ctx);
  return store.get(`SELECT 1 FROM listings l WHERE l.id = ? AND ${where.sql}`, listingId, ...where.params) !== undefined;
}

/** Active matches of a saved search (id, brand, year), for the hourly recheck. */
export function matchingListings(store: Store, f: Filters, ctx: SearchCtx, limit = 5000): { id: number; brand: string; year: number | null }[] {
  const where = buildWhere({ ...f, status: 'active' }, ctx);
  return store.all(`SELECT l.id, l.brand, l.year FROM listings l WHERE ${where.sql} LIMIT ?`, ...where.params, limit);
}

export function countMatches(store: Store, f: Filters, ctx: SearchCtx, since: number | null = null): number {
  const where = buildWhere(f, ctx);
  if (since === null) return store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM listings l WHERE ${where.sql}`, ...where.params)!.n;
  return store.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM listings l WHERE ${where.sql} AND ${PUBLISHED} >= ?`,
    ...where.params,
    since,
  )!.n;
}

export function cardIndex(store: Store, ids: number[], ctx: CardContext): Map<number, ListingCard> {
  if (!ids.length) return new Map();
  const select = cardSelect(ctx);
  const rows = store.all<CardRow>(
    `SELECT ${select.sql} FROM listings l WHERE l.id IN (${ids.map(() => '?').join(', ')})`,
    ...select.params,
    ...ids,
  );
  return new Map(rows.map((row) => [row.id, toCard(row)]));
}

export function cardsByIds(store: Store, ids: number[], ctx: CardContext): ListingCard[] {
  const cards = cardIndex(store, ids, ctx);
  return ids.map((id) => cards.get(id)).filter((card) => card !== undefined);
}

export function vehicleListings(store: Store, vehicleId: number, ctx: CardContext): ListingCard[] {
  const select = cardSelect(ctx);
  return store
    .all<CardRow>(`SELECT ${select.sql} FROM listings l WHERE l.vehicle_id = ? ORDER BY l.id`, ...select.params, vehicleId)
    .map(toCard);
}

export interface FeedSearch {
  id: number;
  name: string;
  filters: Filters;
}

/** Active cars matching any of the searches. */
function feedWhere(searches: FeedSearch[], ctx: SearchCtx): Where | null {
  if (!searches.length) return null;
  const parts = searches.map((s) => buildWhere({ ...s.filters, status: 'active' }, ctx));
  return { sql: `((${parts.map((p) => p.sql).join(') OR (')}))`, params: parts.flatMap((p) => p.params) };
}

/**
 * The feed: every car for sale that matches any of the searches, each car once, newest published first, with the names
 * of the searches each one matches. No time limit: it goes back as far as there are matching cars.
 */
export function feed(store: Store, searches: FeedSearch[], ctx: SearchCtx, offset: number, limit: number): { items: FeedCard[]; total: number } {
  const where = feedWhere(searches, ctx);
  if (!where) return { items: [], total: 0 };
  const select = cardSelect(ctx);
  const rows = store.all<CardRow>(
    `SELECT ${select.sql} FROM listings l WHERE ${where.sql} ORDER BY ${PUBLISHED} DESC, l.id DESC LIMIT ? OFFSET ?`,
    ...select.params,
    ...where.params,
    limit,
    offset,
  );
  const cards = rows.map(toCard);
  const total = store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM listings l WHERE ${where.sql}`, ...where.params)!.n;
  const matched = new Map<number, string[]>(cards.map((c) => [c.id, []]));
  if (cards.length) {
    const ids = cards.map((c) => c.id);
    for (const s of searches) {
      const w = buildWhere({ ...s.filters, status: 'active' }, ctx);
      const rows = store.all<{ id: number }>(`SELECT l.id FROM listings l WHERE l.id IN (${ids.map(() => '?').join(', ')}) AND ${w.sql}`, ...ids, ...w.params);
      for (const r of rows) matched.get(r.id)!.push(s.name);
    }
  }
  return { items: cards.map((c, i) => ({ ...c, firstSeenAt: rows[i]!.first_seen_at, searches: matched.get(c.id)! })), total };
}

/**
 * Cars in the feed that turned up after `since` (all of it when null): the feed's unread count. "Turned up" is when
 * this app first saw the car, not PA's publish time: a car found a few minutes late (a draft, the sitemap) is still news.
 */
export function feedNewCount(store: Store, searches: FeedSearch[], ctx: SearchCtx, since: number | null): number {
  const where = feedWhere(searches, ctx);
  if (!where) return 0;
  if (since === null) return store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM listings l WHERE ${where.sql}`, ...where.params)!.n;
  return store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM listings l WHERE ${where.sql} AND l.first_seen_at > ?`, ...where.params, since)!.n;
}
