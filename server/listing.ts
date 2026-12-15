import { similarFilters } from '../shared/filters';
import { formatInt, formatKm, paListingUrl } from '../shared/format';
import type { ListingCard, ListingDetailDTO, ListingEventDTO } from '../shared/types';
import type { ListingRow } from './collector/ingest';
import { EXTRA_FIELDS } from './collector/normalize';
import type { Store } from './db';
import { marketPosition, similarCar } from './market';
import { type SearchCtx, vehicleListings } from './search';

function currentListing(store: Store, requested: ListingRow): ListingRow {
  if (!requested.superseded) return requested;
  const latest = store.get<ListingRow>(
    'SELECT * FROM listings WHERE vehicle_id = ? AND superseded = 0 ORDER BY id DESC LIMIT 1',
    requested.vehicle_id,
  );
  return latest ?? requested;
}

function listingEvents(store: Store, listings: ListingCard[]): ListingEventDTO[] {
  const posted: ListingEventDTO[] = [];
  for (const { id, publishedAt } of listings) {
    if (publishedAt !== null) posted.push({ listingId: id, at: publishedAt, kind: 'posted', oldValue: null, newValue: null });
  }
  const changes = store.all<ListingEventDTO>(
    `SELECT listing_id AS listingId, at, kind, old_value AS oldValue, new_value AS newValue
     FROM listing_events WHERE listing_id IN (${listings.map(() => '?').join(', ')})
     AND kind IN ('price', 'removed', 'back', 'reposted') ORDER BY at, id`,
    ...listings.map((listing) => listing.id),
  );
  return [...posted, ...changes].sort((a, b) => a.at - b.at);
}

function listingSpecs(row: ListingRow): ListingDetailDTO['specs'] {
  const specs: ListingDetailDTO['specs'] = [];
  const add = (label: string, value: string | number | null | undefined) => {
    if (value !== null && value !== undefined && value !== '') specs.push([label, String(value)]);
  };
  add('Godište', row.year);
  add('Kilometraža', formatKm(row.mileage));
  add('Gorivo', row.fuel);
  add('Menjač', row.gearbox);
  add('Snaga', row.power_kw ? `${row.power_kw} kW / ${row.power_hp ?? '?'} KS` : null);
  add('Kubikaža', row.engine_cc ? `${formatInt(row.engine_cc)} cm³` : null);
  add('Karoserija', row.chassis);
  add('Pogon', row.drive);
  add('Emisiona klasa', row.emission ? `Euro ${row.emission}` : null);
  add('Vrata', row.doors);
  add('Sedišta', row.seats);
  add('Boja', row.color);
  add('Oštećenje', row.damaged);
  add('Registrovan do', row.registration);
  add('Tablice', row.origin);
  const extra = JSON.parse(row.extra) as Record<string, string>;
  for (const [key, label] of Object.entries(EXTRA_FIELDS)) add(label, extra[key]);
  return specs;
}

export function listingDetail(store: Store, requested: ListingRow, ctx: SearchCtx): ListingDetailDTO {
  const row = currentListing(store, requested);
  const listings = vehicleListings(store, row.vehicle_id, ctx);
  const card = listings.find((listing) => listing.id === row.id)!;
  const images = JSON.parse(row.images) as string[];
  const note = store.get<{ text: string }>('SELECT text FROM notes WHERE user_id = ? AND vehicle_id = ?', ctx.userId, row.vehicle_id);
  return {
    ...card,
    images: images.length || !row.image ? images : [row.image],
    description: row.description,
    equipment: JSON.parse(row.equipment) as string[],
    safety: JSON.parse(row.safety) as string[],
    conditions: JSON.parse(row.conditions) as string[],
    specs: listingSpecs(row),
    vin: row.vin,
    events: listingEvents(store, listings),
    previous: listings.filter((listing) => listing.id !== row.id).reverse(),
    note: note?.text ?? '',
    hidden: store.get('SELECT 1 FROM hidden WHERE user_id = ? AND vehicle_id = ?', ctx.userId, row.vehicle_id) !== undefined,
    detailsLoaded: (row.details_at ?? 0) > 0,
    paUrl: paListingUrl(row.id, row.title),
    market: marketPosition(store, row, similarFilters(similarCar(row)), ctx),
  };
}
