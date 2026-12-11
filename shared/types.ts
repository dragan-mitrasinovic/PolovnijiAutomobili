import type { Filters, Sort } from './filters';

export type Role = 'admin' | 'member';
export type SellerType = 'dealer' | 'private';
export type ListingStatus = 'active' | 'removed';

export interface PublicConfigDTO {
  version: string;
  /** null until the Google OAuth client is configured: nobody can sign in yet. */
  googleClientId: string | null;
  mailConfigured: boolean;
  /** Local development only: sign in without Google. */
  devLogin: boolean;
}

export interface HealthDTO {
  ok: true;
  version: string;
  now: number;
}

export interface MeDTO {
  id: number;
  name: string;
  email: string;
  role: Role;
  homeCity: string;
  quietStart: number | null;
  quietEnd: number | null;
  alertsPaused: boolean;
}

export interface ListingCard {
  id: number;
  vehicleId: number;
  title: string;
  brand: string;
  model: string;
  year: number | null;
  price: number | null;
  /** The car's price when it was first seen (across reposts), when different from now. */
  firstPrice: number | null;
  currency: string;
  mileage: number | null;
  fuel: string | null;
  gearbox: string | null;
  powerHp: number | null;
  engineCc: number | null;
  chassis: string | null;
  city: string | null;
  distanceKm: number | null;
  publishedAt: number | null;
  /** First time this car was ever published (earlier than publishedAt for reposts). */
  vehicleSince: number | null;
  reposts: number;
  /** CDN base URL of the main photo; add a size suffix (see photoUrl). */
  image: string | null;
  imagesCount: number;
  sellerType: SellerType | null;
  dealerName: string | null;
  status: ListingStatus;
  removedAt: number | null;
  favorite: boolean;
  hasNote: boolean;
}

export interface ListingEventDTO {
  listingId: number;
  at: number;
  kind: 'posted' | 'price' | 'removed' | 'back' | 'reposted' | 'edited';
  oldValue: number | null;
  newValue: number | null;
}

export interface ListingDetailDTO extends ListingCard {
  images: string[];
  description: string | null;
  equipment: string[];
  safety: string[];
  conditions: string[];
  specs: [label: string, value: string][];
  vin: string | null;
  events: ListingEventDTO[];
  /** Earlier listings of the same car, newest first. */
  previous: ListingCard[];
  note: string;
  /** Hidden by this user (with its reposts). */
  hidden: boolean;
  detailsLoaded: boolean;
  paUrl: string;
  market: MarketPositionDTO | null;
}

export interface MarketPositionDTO {
  /** Similar cars: same brand and model, year ±1, active, with a price. */
  count: number;
  median: number;
  p25: number;
  p75: number;
  /** Share of similar cars cheaper than this one, 0–100. */
  percentile: number;
  points: { price: number; mileage: number; year: number; self?: true }[];
}

export interface SearchResultDTO {
  total: number;
  offset: number;
  items: ListingCard[];
  /** Listings left out of a distance filter because their city is unknown. */
  unknownLocation: number;
}

export interface FacetsDTO {
  brands: { brand: string; count: number; models: { model: string; count: number }[] }[];
  cities: string[];
}

export interface SavedSearchDTO {
  id: number;
  name: string;
  filters: Filters;
  sort: Sort;
  alerts: boolean;
  /** Shown in the feed (on unless the person left it out). */
  inFeed: boolean;
  createdAt: number;
  matches: number;
  newThisWeek: number;
  sharedBy: string | null;
}

/** A car in the feed, with the names of the person's searches it matches. */
export interface FeedCard extends ListingCard {
  searches: string[];
  /** When this app first saw the car (what "new since the last visit" goes by). */
  firstSeenAt: number;
}

export interface FeedDTO {
  items: FeedCard[];
  total: number;
  /** When the person last opened the feed before now (null: never); cars first seen after it are new to them. */
  seenAt: number | null;
  /** Saved searches in the feed, and all of them (to tell "no searches" from "all left out"). */
  included: number;
  searchCount: number;
}

export type NotificationKind =
  | 'new'
  | 'price'
  | 'repost'
  | 'fav_price'
  | 'fav_removed'
  | 'fav_repost'
  | 'share_car'
  | 'share_search';

export interface NotificationDTO {
  id: number;
  kind: NotificationKind;
  at: number;
  listing: ListingCard | null;
  searchId: number | null;
  searchName: string | null;
  oldPrice: number | null;
  newPrice: number | null;
  fromName: string | null;
  note: string | null;
  seen: boolean;
  emailed: boolean;
}

export interface FriendDTO {
  id: number;
  name: string;
}

export interface UserAdminDTO {
  id: number;
  name: string;
  email: string;
  role: Role;
  createdAt: number;
  lastSeenAt: number | null;
}

/** The invitation email: waiting to go out, sent, or given up on (null: not emailed, e.g. email isn't configured). */
export type InviteMailStatus = 'pending' | 'sent' | 'failed';

export interface InviteDTO {
  id: number;
  email: string;
  url: string;
  mail: InviteMailStatus | null;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  revokedAt: number | null;
}

export interface JobRunDTO {
  at: number;
  ok: boolean;
  info: string;
}

export interface CollectorStatusDTO {
  /** false when this server runs without the collector (COLLECTOR=off). */
  enabled: boolean;
  paused: boolean;
  health: { state: 'ok' | 'backoff'; since: number | null; lastError: string | null; nextTryAt: number | null };
  counts: { active: number; removed: number; withDetails: number; drafts: number; pendingDetails: number };
  baselineDone: boolean;
  startedAt: number | null;
  maxId: number;
  requestsToday: number;
  jobs: Record<string, JobRunDTO | null>;
  nextSweepAt: number | null;
  mail: { configured: boolean; pausedUntil: number | null; sentToday: number; lastError: string | null };
}

/** What the collector's event timeline records (state changes, refusals with their details, failed jobs). */
export type CollectorEventKind = 'start' | 'stop' | 'paused' | 'resumed' | 'backoff' | 'refused' | 'recovered' | 'alarm' | 'job_failed' | 'daily_limit';

export interface CollectorEventDTO {
  at: number;
  kind: CollectorEventKind;
  detail: string;
}

/** Requests to PA in one time bucket, by outcome, and how long the collector spent in trouble or paused. */
export interface TelemetryCountsDTO {
  requests: number;
  /** 403 without a listing's status, 429, or a Cloudflare challenge. */
  refused: number;
  /** 5xx */
  serverErrors: number;
  /** Timeouts and connection errors. */
  networkErrors: number;
  /** Mean response time; null without requests. */
  avgMs: number | null;
  newCars: number;
  backoffMin: number;
  pausedMin: number;
}

export interface TelemetryBucketDTO extends TelemetryCountsDTO {
  at: number;
}

export interface TelemetryDTO {
  from: number;
  to: number;
  bucketMs: number;
  /** Every bucket from `from` to `to`, oldest first (empty ones too, e.g. while the server was down). */
  buckets: TelemetryBucketDTO[];
  totals: TelemetryCountsDTO;
  /** Newest first. */
  events: CollectorEventDTO[];
}

export interface MarketDTO {
  /** The filters the numbers are for (as `toMarketFilters` leaves them). */
  filters: Filters;
  active: number;
  removed: number;
  medianPrice: number | null;
  points: { id: number; year: number; mileage: number; price: number; active: boolean }[];
  byYear: { year: number; median: number; p25: number; p75: number; count: number }[];
  timeOnMarket: { sold: number; medianDays: number | null; p25Days: number | null; p75Days: number | null; activeMedianDays: number | null };
  trend: { week: number; active: number; medianPrice: number | null }[];
  trendSince: number | null;
}

export interface DropDTO {
  listing: ListingCard;
  oldPrice: number;
  newPrice: number;
  at: number;
}

export type StreamMessage =
  | { type: 'hello'; version: string; serverNow: number; collectorPaused: boolean }
  | { type: 'collector'; paused: boolean }
  | { type: 'ping'; serverNow: number }
  | { type: 'listings'; added: number; at: number }
  | { type: 'inbox'; unseen: number };

export interface ApiError {
  error: string;
  message: string;
}
