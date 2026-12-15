import { redactContacts } from '../../shared/text';
import { localToEpoch, parsePaDate } from '../../shared/time';
import { placeCoords } from '../places';
import type { Raw } from './pa';

interface ListingFields {
  id: number;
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
  powerKw: number | null;
  powerHp: number | null;
  engineCc: number | null;
  doors: string | null;
  seats: string | null;
}

export interface Summary extends ListingFields {
  city: string | null;
  lat: number | null;
  lon: number | null;
  sellerType: 'dealer' | 'private';
  /** Never store private sellers' names. */
  dealerName: string | null;
  image: string | null;
  imagesCount: number;
  paUpdatedAt: number | null;
}

export interface Detail extends ListingFields {
  status: string;
  drive: string | null;
  emission: number | null;
  color: string | null;
  damaged: string | null;
  origin: string | null;
  registration: string | null;
  registeredUntil: number | null;
  conditions: string[];
  sellerType: 'dealer' | 'private';
  /** Dealer locations come from search results, not owner profiles. */
  ownerCity: string | null;
  vin: string | null;
  images: string[];
  description: string | null;
  equipment: string[];
  safety: string[];
  extra: Record<string, string>;
  publishedAt: number | null;
  paUpdatedAt: number | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
function int(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}
const positive = (v: unknown) => {
  const n = int(v);
  return n !== null && n > 0 ? n : null;
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter((s): s is string => s !== null) : []);

export function photoBase(url: unknown): string | null {
  const s = str(url);
  return s ? s.replace(/-\d+x\d+(?:-[a-z]+)?(\.\w+)$/, '$1') : null;
}

export function emissionClass(v: unknown): number | null {
  const m = /euro\s*(\d)/i.exec(str(v) ?? '');
  return m ? Number(m[1]) : null;
}

// Registration covers the entire month in Belgrade time.
export function registeredUntil(v: unknown): number | null {
  const m = /^(\d{1,2})\.(\d{4})/.exec(str(v) ?? '');
  if (!m) return null;
  const month = Number(m[1]);
  const year = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return localToEpoch(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - 1;
}

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;

// Repeated-character placeholders must not link unrelated cars as reposts.
export function cleanVin(v: unknown): string | null {
  const s = str(v)?.toUpperCase().replace(/[\s-]/g, '');
  if (!s || !VIN_RE.test(s) || new Set(s).size < 5) return null;
  return s;
}

function location(city: string | null) {
  const c = placeCoords(city);
  return { city, lat: c?.lat ?? null, lon: c?.lon ?? null };
}

function listingFields(raw: Raw, title: string | null): ListingFields | null {
  const id = positive(raw.id);
  const brand = str(raw.brand);
  if (!id || !brand || !title) return null;
  return {
    id,
    brand,
    model: str(raw.model) ?? '',
    title,
    year: positive(raw.year),
    price: positive(raw.price),
    currency: str(raw.priceCurrency) ?? '€',
    mileage: int(raw.mileage),
    fuel: str(raw.fuel),
    gearbox: str(raw.gearBox),
    chassis: str(raw.chassis),
    powerKw: positive(raw.power),
    powerHp: positive(raw.horsePower),
    engineCc: positive(raw.engineVolume),
    doors: str(raw.doors),
    seats: str(raw.seats),
  };
}

// Only search results append this suffix. Keep titles stable across detail refreshes.
const TRADE_SUFFIX = /\s*\(može zamena\)\s*$/i;

export function fromSummary(raw: Raw): Summary | null {
  const title = str(str(raw.title)?.replace(TRADE_SUFFIX, '')) ?? str(raw.linkFormTitle);
  const listing = listingFields(raw, title);
  if (!listing) return null;
  const dealer = raw.dealer !== null && raw.dealer !== undefined && raw.dealer !== false && raw.dealer !== 0;
  return {
    ...listing,
    ...location(str(raw.city)),
    sellerType: dealer ? 'dealer' : 'private',
    dealerName: dealer ? str(raw.sellerName) : null,
    image: photoBase(raw.imageMain),
    imagesCount: int(raw.imagesNumber) ?? 0,
    paUpdatedAt: parsePaDate(raw.updatedAt),
  };
}

export const EXTRA_FIELDS: Record<string, string> = {
  mark: 'Varijanta',
  wheelSide: 'Volan',
  airCondition: 'Klima',
  interiorMaterial: 'Materijal enterijera',
  interiorColor: 'Boja enterijera',
  trade: 'Zamena',
  flywheel: 'Zamajac',
  ownerLegalStatus: 'Vlasništvo',
  country: 'Zemlja',
  countryOrigin: 'Poreklo vozila',
  tradeDescription: 'Opis zamene',
};

export function fromDetail(raw: Raw): Detail | null {
  const listing = listingFields(raw, str(raw.title));
  if (!listing) return null;
  const owner = (raw.owner && typeof raw.owner === 'object' ? raw.owner : {}) as Raw;
  const dealer = strings(owner.roles).includes('ROLE_DEALER');
  const images = Array.isArray(raw.images)
    ? (raw.images as Raw[])
        .slice()
        .sort((a, b) => (int(a.ordering) ?? 0) - (int(b.ordering) ?? 0))
        .map((im) => photoBase(im.fileName))
        .filter((u): u is string => u !== null)
    : [];
  const extra: Record<string, string> = {};
  for (const key of Object.keys(EXTRA_FIELDS)) {
    const v = str(raw[key]);
    if (v) extra[key] = key === 'tradeDescription' ? redactContacts(v) : v;
  }
  const description = str(raw.description);
  return {
    ...listing,
    status: str(raw.status) ?? 'active',
    drive: str(raw.drive),
    emission: emissionClass(raw.emissionClass),
    color: str(raw.color),
    damaged: str(raw.damaged),
    origin: str(raw.origin),
    registration: str(raw.registration),
    registeredUntil: registeredUntil(raw.registration),
    conditions: strings(raw.condition),
    sellerType: dealer ? 'dealer' : 'private',
    ownerCity: dealer ? null : str(owner.city),
    vin: cleanVin(raw.chassisNumber),
    images,
    description: description ? redactContacts(description) : null,
    equipment: strings(raw.equipment),
    safety: strings(raw.safety),
    extra,
    publishedAt: parsePaDate(raw.publishDate),
    paUpdatedAt: parsePaDate(raw.renewDate),
  };
}
