import { type Filters, normalizeFilters } from '../shared/filters';
import { cityCoords } from '../shared/geo';
import type { NotificationKind } from '../shared/types';
import type { IngestListener, ListingRow } from './collector/ingest';
import type { WatchedListing } from './collector/collector';
import type { Store } from './db';
import { type SearchCtx, matches, matchingListings } from './search';

interface ActiveSearch {
  id: number;
  userId: number;
  filters: Filters;
  /** New cars count from here: when the search was saved, or when its filters last changed. */
  alertsSince: number;
  ctx: SearchCtx;
}

export interface NotifyFields {
  listingId?: number | null;
  searchId?: number | null;
  fromUser?: number | null;
  oldValue?: number | null;
  newValue?: number | null;
  note?: string | null;
}

export interface AlertSink {
  /** A user has something new in their inbox. */
  inbox(userId: number): void;
  /** New cars arrived (for the live "new cars" hint in open apps). */
  listingsAdded(count: number): void;
}

/**
 * Decides who hears about what. Every notification has a unique key, so the same news never reaches the same person
 * twice, no matter how often the collector sees it.
 */
export class Alerts implements IngestListener {
  /** Listings already counted as new for the live hint. */
  private readonly announced = new Set<number>();

  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly sink: AlertSink,
  ) {}

  private homeOf(city: string): SearchCtx['home'] {
    const c = cityCoords(city);
    return c ? { lat: c.lat, lon: c.lon } : null;
  }

  /** Saved searches with alerts on, of people still in the app. */
  activeSearches(): ActiveSearch[] {
    const now = this.clock();
    return this.store
      .all<{ id: number; user_id: number; filters: string; alerts_since: number; home_city: string }>(
        `SELECT s.id, s.user_id, s.filters, COALESCE(s.alerts_since, s.created_at) AS alerts_since, u.home_city FROM saved_searches s JOIN users u ON u.id = s.user_id
         WHERE s.alerts = 1 AND s.deleted_at IS NULL AND u.removed_at IS NULL`,
      )
      .map((r) => ({
        id: r.id,
        userId: r.user_id,
        filters: { ...normalizeFilters(JSON.parse(r.filters)), status: 'active' as const },
        alertsSince: r.alerts_since,
        ctx: { userId: r.user_id, home: this.homeOf(r.home_city), now },
      }));
  }

  private favoritedBy(vehicleId: number): number[] {
    return this.store
      .all<{ user_id: number }>(
        'SELECT f.user_id FROM favorites f JOIN users u ON u.id = f.user_id WHERE f.vehicle_id = ? AND u.removed_at IS NULL',
        vehicleId,
      )
      .map((r) => r.user_id);
  }

  notify(userId: number, key: string, kind: NotificationKind, f: NotifyFields = {}): boolean {
    const { changes } = this.store.run(
      `INSERT OR IGNORE INTO notifications (user_id, key, kind, listing_id, search_id, from_user, old_value, new_value, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId,
      key,
      kind,
      f.listingId ?? null,
      f.searchId ?? null,
      f.fromUser ?? null,
      f.oldValue ?? null,
      f.newValue ?? null,
      f.note ?? null,
      this.clock(),
    );
    if (changes) this.sink.inbox(userId);
    return changes > 0;
  }

  fresh(l: ListingRow): void {
    if (!this.announced.has(l.id)) {
      this.announced.add(l.id);
      if (this.announced.size > 5000) this.announced.delete(this.announced.values().next().value!);
      this.sink.listingsAdded(1);
    }
    const repost = l.reposts > 0;
    const favs = repost ? this.favoritedBy(l.vehicle_id) : [];
    if (repost) {
      const prev = this.store.get<{ old_value: number | null }>(
        "SELECT old_value FROM listing_events WHERE listing_id = ? AND kind = 'reposted' ORDER BY id DESC LIMIT 1",
        l.id,
      );
      for (const userId of favs) {
        this.notify(userId, `favrepost:${userId}:${l.id}`, 'fav_repost', { listingId: l.id, oldValue: prev?.old_value ?? null, newValue: l.price });
      }
      for (const s of this.activeSearches()) {
        if (favs.includes(s.userId) || l.first_seen_at < s.alertsSince || !matches(this.store, s.filters, s.ctx, l.id)) continue;
        this.notify(s.userId, `repost:${s.userId}:${l.id}`, 'repost', {
          listingId: l.id,
          searchId: s.id,
          oldValue: prev?.old_value ?? null,
          newValue: l.price,
        });
      }
      return;
    }
    for (const s of this.activeSearches()) {
      if (l.first_seen_at < s.alertsSince || !matches(this.store, s.filters, s.ctx, l.id)) continue;
      this.notify(s.userId, `new:${s.userId}:${l.id}`, 'new', { listingId: l.id, searchId: s.id, newValue: l.price });
    }
  }

  priceChanged(l: ListingRow, eventId: number, oldPrice: number | null, newPrice: number | null): void {
    if (oldPrice === null || newPrice === null || l.superseded) return;
    const favs = this.favoritedBy(l.vehicle_id);
    for (const userId of favs) {
      this.notify(userId, `favprice:${userId}:${eventId}`, 'fav_price', { listingId: l.id, oldValue: oldPrice, newValue: newPrice });
    }
    if (newPrice >= oldPrice || l.status !== 'active') return;
    for (const s of this.activeSearches()) {
      if (favs.includes(s.userId) || !matches(this.store, s.filters, s.ctx, l.id)) continue;
      this.notify(s.userId, `price:${s.userId}:${eventId}`, 'price', { listingId: l.id, searchId: s.id, oldValue: oldPrice, newValue: newPrice });
    }
  }

  removed(l: ListingRow): void {
    // An old listing of a car that's been posted again: the car itself is still for sale.
    if (l.superseded) return;
    for (const userId of this.favoritedBy(l.vehicle_id)) {
      this.notify(userId, `favremoved:${userId}:${l.id}`, 'fav_removed', { listingId: l.id, oldValue: l.price });
    }
  }

  /** What the hourly recheck should look at: favorited cars, then matches of saved searches with alerts. */
  watched(): WatchedListing[] {
    const out = new Map<number, WatchedListing>();
    for (const r of this.store.all<WatchedListing>(
      `SELECT DISTINCT l.id, l.brand, l.year FROM favorites f JOIN users u ON u.id = f.user_id AND u.removed_at IS NULL
       JOIN listings l ON l.vehicle_id = f.vehicle_id AND l.superseded = 0 AND l.status = 'active'`,
    )) {
      out.set(r.id, r);
    }
    for (const s of this.activeSearches()) for (const r of matchingListings(this.store, s.filters, s.ctx)) out.set(r.id, r);
    return [...out.values()];
  }
}
