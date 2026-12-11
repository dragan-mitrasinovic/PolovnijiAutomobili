import type { SQLInputValue } from 'node:sqlite';
import { placeCoords } from '../places';
import { DAY } from '../../shared/time';
import type { Store } from '../db';
import type { Detail, Summary } from './normalize';

export interface ListingRow {
  id: number;
  vehicle_id: number;
  repost_of: number | null;
  superseded: number;
  reposts: number;
  vehicle_since: number | null;
  first_price: number | null;
  status: 'active' | 'removed';
  brand: string;
  model: string;
  title: string;
  year: number | null;
  price: number | null;
  currency: string;
  mileage: number | null;
  fuel: string | null;
  gearbox: string | null;
  chassis: string | null;
  power_kw: number | null;
  power_hp: number | null;
  engine_cc: number | null;
  drive: string | null;
  doors: string | null;
  seats: string | null;
  emission: number | null;
  color: string | null;
  damaged: string | null;
  origin: string | null;
  registration: string | null;
  registered_until: number | null;
  conditions: string;
  city: string | null;
  lat: number | null;
  lon: number | null;
  seller_type: 'dealer' | 'private' | null;
  dealer_name: string | null;
  vin: string | null;
  image: string | null;
  images: string;
  images_count: number;
  description: string | null;
  equipment: string;
  safety: string;
  extra: string;
  published_at: number | null;
  pa_updated_at: number | null;
  first_seen_at: number;
  last_seen_at: number;
  removed_at: number | null;
  details_at: number | null;
  details_stale: number;
  check_removed: number;
  /** When a nightly sweep first missed this active car (null: seen since). */
  missed_at: number | null;
  source: string;
}

export type Source = 'probe' | 'sweep' | 'sitemap' | 'details';

/** What the alert engine hears about. */
export interface IngestListener {
  /** A new car (or a repost) that saved searches should look at; may be called again for the same listing. */
  fresh(listing: ListingRow): void;
  priceChanged(listing: ListingRow, eventId: number, oldPrice: number | null, newPrice: number | null): void;
  removed(listing: ListingRow, eventId: number): void;
}

/** How recently a car must have been published to count as new (and alert). */
export const FRESH_MS = 2 * DAY;
/** A car posted again within this long after its old listing disappeared counts as a repost. */
export const REPOST_WINDOW_MS = 60 * DAY;

const SUMMARY_COLUMNS = {
  brand: (s: Summary) => s.brand,
  model: (s: Summary) => s.model,
  title: (s: Summary) => s.title,
  year: (s: Summary) => s.year,
  price: (s: Summary) => s.price,
  currency: (s: Summary) => s.currency,
  mileage: (s: Summary) => s.mileage,
  fuel: (s: Summary) => s.fuel,
  gearbox: (s: Summary) => s.gearbox,
  chassis: (s: Summary) => s.chassis,
  power_kw: (s: Summary) => s.powerKw,
  power_hp: (s: Summary) => s.powerHp,
  engine_cc: (s: Summary) => s.engineCc,
  doors: (s: Summary) => s.doors,
  seats: (s: Summary) => s.seats,
  seller_type: (s: Summary) => s.sellerType,
  images_count: (s: Summary) => s.imagesCount,
  pa_updated_at: (s: Summary) => s.paUpdatedAt,
} satisfies Record<string, (s: Summary) => SQLInputValue>;

const DETAIL_COLUMNS = {
  brand: (d: Detail) => d.brand,
  model: (d: Detail) => d.model,
  title: (d: Detail) => d.title,
  year: (d: Detail) => d.year,
  price: (d: Detail) => d.price,
  currency: (d: Detail) => d.currency,
  mileage: (d: Detail) => d.mileage,
  fuel: (d: Detail) => d.fuel,
  gearbox: (d: Detail) => d.gearbox,
  chassis: (d: Detail) => d.chassis,
  power_kw: (d: Detail) => d.powerKw,
  power_hp: (d: Detail) => d.powerHp,
  engine_cc: (d: Detail) => d.engineCc,
  doors: (d: Detail) => d.doors,
  seats: (d: Detail) => d.seats,
  drive: (d: Detail) => d.drive,
  emission: (d: Detail) => d.emission,
  color: (d: Detail) => d.color,
  damaged: (d: Detail) => d.damaged,
  origin: (d: Detail) => d.origin,
  registration: (d: Detail) => d.registration,
  registered_until: (d: Detail) => d.registeredUntil,
  conditions: (d: Detail) => JSON.stringify(d.conditions),
  seller_type: (d: Detail) => d.sellerType,
  vin: (d: Detail) => d.vin,
  image: (d: Detail) => d.images[0] ?? null,
  images: (d: Detail) => JSON.stringify(d.images),
  images_count: (d: Detail) => d.images.length,
  description: (d: Detail) => d.description,
  equipment: (d: Detail) => JSON.stringify(d.equipment),
  safety: (d: Detail) => JSON.stringify(d.safety),
  extra: (d: Detail) => JSON.stringify(d.extra),
  published_at: (d: Detail) => d.publishedAt,
  pa_updated_at: (d: Detail) => d.paUpdatedAt,
} satisfies Record<string, (d: Detail) => SQLInputValue>;

/** Turns what the collector sees into listings, their history (price changes, removals, reposts) and alerts. */
export class Ingest {
  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly listener: IngestListener,
  ) {}

  /** Set once the first full sweep is done: from then on, cars found by sweeps can be new too. */
  get baselineDone(): boolean {
    return this.store.kvGet<number>('collector.baselineAt') !== null;
  }

  listing(id: number): ListingRow | undefined {
    return this.store.get<ListingRow>('SELECT * FROM listings WHERE id = ?', id);
  }

  /** Whether the car was published recently enough to be news. Sweeps before the baseline only fill the database. */
  isFresh(row: ListingRow): boolean {
    const published = row.published_at ?? row.first_seen_at;
    return published >= this.clock() - FRESH_MS && (row.source !== 'sweep' || this.baselineDone);
  }

  /** From a search result. Returns whether the listing was new to the database. */
  upsertSummary(s: Summary, source: Source): boolean {
    const now = this.clock();
    const before = this.listing(s.id);
    if (!before) {
      this.store.transaction(() => {
        this.store.run(
          `INSERT INTO listings (id, vehicle_id, first_price, vehicle_since, status, ${Object.keys(SUMMARY_COLUMNS).join(', ')},
             city, lat, lon, dealer_name, image, first_seen_at, last_seen_at, source)
           VALUES (?, ?, ?, NULL, 'active', ${Object.keys(SUMMARY_COLUMNS).map(() => '?').join(', ')}, ?, ?, ?, ?, ?, ?, ?, ?)`,
          s.id,
          s.id,
          s.price,
          ...Object.values(SUMMARY_COLUMNS).map((f) => f(s)),
          s.city,
          s.lat,
          s.lon,
          s.dealerName,
          s.image,
          now,
          now,
          source,
        );
        this.indexText(s.id);
      });
      return true;
    }
    const edited = before.title !== s.title || before.mileage !== s.mileage || before.images_count !== s.imagesCount;
    const after = this.store.transaction(() => {
      this.store.run(
        `UPDATE listings SET ${Object.keys(SUMMARY_COLUMNS)
          .map((c) => `${c} = ?`)
          .join(', ')}, city = COALESCE(?, city), lat = COALESCE(?, lat), lon = COALESCE(?, lon),
           dealer_name = COALESCE(?, dealer_name), image = COALESCE(image, ?), last_seen_at = ?, check_removed = 0, missed_at = NULL,
           details_stale = MAX(details_stale, ?), first_price = COALESCE(first_price, ?)
         WHERE id = ?`,
        ...Object.values(SUMMARY_COLUMNS).map((f) => f(s)),
        s.city,
        s.lat,
        s.lon,
        s.dealerName,
        s.image,
        now,
        edited && before.details_at !== null ? 1 : 0,
        s.price,
        s.id,
      );
      if (edited) this.indexText(s.id);
      return this.afterUpdate(before);
    });
    this.flush();
    if (after.details_at !== null && after.status === 'active' && !after.superseded && this.isFresh(after)) this.listener.fresh(after);
    return false;
  }

  /** From a listing's detail page. A listing PA no longer shows as active is removed. */
  applyDetail(d: Detail, source: Source): ListingRow {
    const now = this.clock();
    const before = this.listing(d.id);
    const firstDetails = !before || before.details_at === null;
    this.store.transaction(() => {
      if (!before) {
        const loc = d.ownerCity ? { city: d.ownerCity, ...coordsOf(d.ownerCity) } : { city: null, lat: null, lon: null };
        this.store.run(
          `INSERT INTO listings (id, vehicle_id, first_price, status, ${Object.keys(DETAIL_COLUMNS).join(', ')},
             city, lat, lon, first_seen_at, last_seen_at, details_at, source)
           VALUES (?, ?, ?, 'active', ${Object.keys(DETAIL_COLUMNS).map(() => '?').join(', ')}, ?, ?, ?, ?, ?, ?, ?)`,
          d.id,
          d.id,
          d.price,
          ...Object.values(DETAIL_COLUMNS).map((f) => f(d)),
          loc.city,
          loc.lat,
          loc.lon,
          now,
          now,
          now,
          source,
        );
      } else {
        this.store.run(
          `UPDATE listings SET ${Object.keys(DETAIL_COLUMNS)
            .map((c) => `${c} = ?`)
            .join(', ')}, last_seen_at = ?, details_at = ?, details_stale = 0, check_removed = 0, missed_at = NULL,
             first_price = COALESCE(first_price, ?)
           WHERE id = ?`,
          ...Object.values(DETAIL_COLUMNS).map((f) => f(d)),
          now,
          now,
          d.price,
          d.id,
        );
      }
      this.indexText(d.id);
    });
    let row = this.store.transaction(() => (before ? this.afterUpdate(before, d.status !== 'active') : this.listing(d.id)!));
    this.flush();
    if (d.status !== 'active') {
      if (row.status === 'active') row = this.markRemoved(d.id) ?? row;
      return row;
    }
    if (firstDetails && row.repost_of === null && row.vehicle_id === row.id) row = this.linkRepost(row) ?? row;
    if (row.status === 'active' && !row.superseded && this.isFresh(row)) this.listener.fresh(row);
    return row;
  }

  /** Gone from PA (sold, expired or deleted), now or as of `at` (when the sweep first missed it). */
  markRemoved(id: number, at = this.clock()): ListingRow | undefined {
    const now = at;
    const result = this.store.transaction(() => {
      const { changes } = this.store.run(
        "UPDATE listings SET status = 'removed', removed_at = ?, check_removed = 0, details_stale = 0 WHERE id = ? AND status = 'active'",
        now,
        id,
      );
      if (!changes) return null;
      const eventId = this.event(id, now, 'removed', null, null);
      return { row: this.listing(id)!, eventId };
    });
    if (!result) {
      this.store.run('UPDATE listings SET check_removed = 0 WHERE id = ?', id);
      return this.listing(id);
    }
    this.listener.removed(result.row, result.eventId);
    return result.row;
  }

  /** Records price changes and reactivation after any update; returns the fresh row. */
  private afterUpdate(before: ListingRow, goingAway = false): ListingRow {
    const now = this.clock();
    const after = this.listing(before.id)!;
    if (before.status === 'removed' && !goingAway) {
      this.store.run("UPDATE listings SET status = 'active', removed_at = NULL WHERE id = ?", before.id);
      this.event(before.id, now, 'back', null, null);
      after.status = 'active';
      after.removed_at = null;
    }
    if (before.price !== after.price) {
      const eventId = this.event(before.id, now, 'price', before.price, after.price);
      this.pending.push(() => this.listener.priceChanged(after, eventId, before.price, after.price));
    }
    return after;
  }

  private pending: (() => void)[] = [];

  /** Price-change alerts go out after the transaction that recorded them has committed. */
  private flush(): void {
    const calls = this.pending;
    this.pending = [];
    for (const call of calls) call();
  }

  /**
   * Links a newly seen listing to an earlier listing of the same car: the same VIN, or (without a VIN) the same
   * brand, model, year, engine, seller kind/dealer and city with nearly the same mileage, removed within the last
   * 60 days.
   */
  private linkRepost(row: ListingRow): ListingRow | null {
    const prev = this.findPrevious(row);
    if (!prev) return null;
    const now = this.clock();
    this.store.transaction(() => {
      this.store.run(
        `UPDATE listings SET vehicle_id = ?, repost_of = ?, reposts = ?, vehicle_since = ?, first_price = ? WHERE id = ?`,
        prev.vehicle_id,
        prev.id,
        prev.reposts + 1,
        prev.vehicle_since ?? prev.published_at ?? prev.first_seen_at,
        prev.first_price ?? prev.price,
        row.id,
      );
      this.store.run('UPDATE listings SET superseded = 1 WHERE vehicle_id = ? AND id <> ?', prev.vehicle_id, row.id);
      // The listing joins an existing car: what people attached to it while it looked like a car of its own (it can
      // be favorited, noted or hidden before its details reveal the repost) moves to that car.
      const from = row.id;
      const to = prev.vehicle_id;
      this.store.run(
        `UPDATE notes SET text = text || char(10) || char(10) || (SELECT n.text FROM notes n WHERE n.user_id = notes.user_id AND n.vehicle_id = ?)
         WHERE vehicle_id = ? AND EXISTS (SELECT 1 FROM notes n WHERE n.user_id = notes.user_id AND n.vehicle_id = ?)`,
        from,
        to,
        from,
      );
      for (const table of ['favorites', 'notes', 'hidden']) {
        this.store.run(`UPDATE OR IGNORE ${table} SET vehicle_id = ? WHERE vehicle_id = ?`, to, from);
        this.store.run(`DELETE FROM ${table} WHERE vehicle_id = ?`, from);
      }
      this.event(row.id, now, 'reposted', prev.price, row.price);
    });
    return this.listing(row.id)!;
  }

  private findPrevious(row: ListingRow): ListingRow | undefined {
    if (row.vin) {
      const byVin = this.store.get<ListingRow>(
        'SELECT * FROM listings WHERE vin = ? AND id <> ? AND id < ? AND superseded = 0 ORDER BY id DESC LIMIT 1',
        row.vin,
        row.id,
        row.id,
      );
      if (byVin) return byVin;
    }
    if (row.mileage === null || row.mileage < 5000 || row.year === null || row.engine_cc === null) return undefined;
    const since = (row.published_at ?? row.first_seen_at) - REPOST_WINDOW_MS;
    const candidates = this.store.all<ListingRow>(
      `SELECT * FROM listings
       WHERE brand = ? AND model = ? AND year = ? AND engine_cc = ? AND id < ? AND superseded = 0
         AND status = 'removed' AND removed_at >= ?
         AND COALESCE(fuel, '') = ? AND COALESCE(power_kw, 0) = ? AND COALESCE(seller_type, '') = ?
         AND mileage BETWEEN ? AND ?
       ORDER BY removed_at DESC LIMIT 5`,
      row.brand,
      row.model,
      row.year,
      row.engine_cc,
      row.id,
      since,
      row.fuel ?? '',
      row.power_kw ?? 0,
      row.seller_type ?? '',
      Math.round(row.mileage * 0.97) - 1000,
      row.mileage + 1000,
    );
    return candidates.find(
      (c) =>
        (row.seller_type !== 'dealer' || c.dealer_name === null || row.dealer_name === null || c.dealer_name === row.dealer_name) &&
        (c.city === null || row.city === null || c.city === row.city) &&
        (c.vin === null || row.vin === null),
    );
  }

  private event(listingId: number, at: number, kind: string, oldValue: number | null, newValue: number | null): number {
    return this.store.run(
      'INSERT INTO listing_events (listing_id, at, kind, old_value, new_value) VALUES (?, ?, ?, ?, ?)',
      listingId,
      at,
      kind,
      oldValue,
      newValue,
    ).id;
  }

  /** Keywords search the title, model, description, equipment and condition tags. */
  private indexText(id: number): void {
    const r = this.store.get<{ title: string; model: string; description: string | null; equipment: string; safety: string; conditions: string }>(
      'SELECT title, model, description, equipment, safety, conditions FROM listings WHERE id = ?',
      id,
    );
    if (!r) return;
    const list = (json: string) => (JSON.parse(json) as string[]).join('. ');
    const body = [r.title, r.model, r.description ?? '', list(r.equipment), list(r.safety), list(r.conditions)].join('\n');
    this.store.run('DELETE FROM listings_fts WHERE rowid = ?', id);
    this.store.run('INSERT INTO listings_fts (rowid, body) VALUES (?, ?)', id, body);
  }
}

function coordsOf(city: string): { lat: number | null; lon: number | null } {
  const c = placeCoords(city);
  return { lat: c?.lat ?? null, lon: c?.lon ?? null };
}
