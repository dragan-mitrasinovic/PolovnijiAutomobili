import { placeCoords } from '../places';
import { redactContacts } from '../../shared/text';
import { localToEpoch, parsePaDate } from '../../shared/time';

/** Listing fields known from a search result (PA's summary of a listing). */
export interface Summary {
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
  city: string | null;
  lat: number | null;
  lon: number | null;
  sellerType: 'dealer' | 'private';
  /** Business name, for dealers only: private sellers' names are never kept. */
  dealerName: string | null;
  image: string | null;
  imagesCount: number;
  paUpdatedAt: number | null;
}

/** Everything from a listing's detail page (minus the seller). */
export interface Detail {
  id: number;
  status: string;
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
  drive: string | null;
  emission: number | null;
  color: string | null;
  damaged: string | null;
  origin: string | null;
  registration: string | null;
  registeredUntil: number | null;
  conditions: string[];
  sellerType: 'dealer' | 'private';
  /** Only for private sellers (dealers' listings carry their city in search results). */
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

type Raw = Record<string, unknown>;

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

/** Photo URLs without a size suffix; `photoUrl` adds the size wanted. */
export function photoBase(url: unknown): string | null {
  const s = str(url);
  return s ? s.replace(/-\d+x\d+(?:-[a-z]+)?(\.\w+)$/, '$1') : null;
}

/** "Euro 6" → 6 */
export function emissionClass(v: unknown): number | null {
  const m = /euro\s*(\d)/i.exec(str(v) ?? '');
  return m ? Number(m[1]) : null;
}

/** "11.2026." (registered until November 2026, i.e. through its last day) → end of that month; "Nije registrovan" → null. */
export function registeredUntil(v: unknown): number | null {
  const m = /^(\d{1,2})\.(\d{4})/.exec(str(v) ?? '');
  if (!m) return null;
  const month = Number(m[1]);
  const year = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return localToEpoch(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - 1;
}

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;

/** A plausible 17-character VIN, or null (placeholders like "00000000000000000" don't count). */
export function cleanVin(v: unknown): string | null {
  const s = str(v)?.toUpperCase().replace(/[\s-]/g, '');
  if (!s || !VIN_RE.test(s) || new Set(s).size < 5) return null;
  return s;
}

function location(city: string | null) {
  const c = placeCoords(city);
  return { city, lat: c?.lat ?? null, lon: c?.lon ?? null };
}

/** Search results add this to the title of a car offered for trade; its detail page doesn't. */
const TRADE_SUFFIX = /\s*\(može zamena\)\s*$/i;

export function fromSummary(raw: Raw): Summary | null {
  const id = positive(raw.id);
  const brand = str(raw.brand);
  const title = str(str(raw.title)?.replace(TRADE_SUFFIX, '')) ?? str(raw.linkFormTitle);
  if (!id || !brand || !title) return null;
  const dealer = raw.dealer !== null && raw.dealer !== undefined && raw.dealer !== false && raw.dealer !== 0;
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
    ...location(str(raw.city)),
    sellerType: dealer ? 'dealer' : 'private',
    dealerName: dealer ? str(raw.sellerName) : null,
    image: photoBase(raw.imageMain),
    imagesCount: int(raw.imagesNumber) ?? 0,
    paUpdatedAt: parsePaDate(raw.updatedAt),
  };
}

/** Detail fields shown as extra specs, with their Serbian labels. */
const EXTRA_FIELDS: Record<string, string> = {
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
  const id = positive(raw.id);
  const brand = str(raw.brand);
  const title = str(raw.title);
  if (!id || !brand || !title) return null;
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
    id,
    status: str(raw.status) ?? 'active',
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

export { EXTRA_FIELDS };
