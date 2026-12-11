import type { HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import {
  LIMITS,
  SORT_KEYS,
  type Filters,
  type Sort,
  filtersSchema,
  normalizeFilters,
  similarFilters,
  suggestName,
  toSimilarFilters,
  toMarketFilters,
} from '../shared/filters';
import { paListingUrl } from '../shared/format';
import { CITY_NAMES, cityCoords } from '../shared/geo';
import { cleanBlock, cleanLine } from '../shared/text';
import { DAY } from '../shared/time';
import type {
  CollectorStatusDTO,
  DropDTO,
  FeedDTO,
  FacetsDTO,
  FriendDTO,
  HealthDTO,
  InviteDTO,
  ListingDetailDTO,
  ListingEventDTO,
  MarketDTO,
  NotificationDTO,
  NotificationKind,
  PublicConfigDTO,
  SavedSearchDTO,
  TelemetryDTO,
  UserAdminDTO,
} from '../shared/types';
import type { Alerts } from './alerts';
import { Accounts, AuthError, type GoogleVerifier, type InviteRow, SESSION_COOKIE, SESSION_TTL, type UserRow, toMe } from './auth';
import { type Collector, JOB_NAMES, type JobName } from './collector/collector';
import { EXTRA_FIELDS } from './collector/normalize';
import type { ListingRow } from './collector/ingest';
import type { Config } from './config';
import type { Store } from './db';
import type { Hub } from './hub';
import type { Mailer } from './mail/mailer';
import { unsubscribeToken } from './mail/mailer';
import { market, marketPosition, similarCar } from './market';
import { addressGroup, clientAddress } from './net';
import type { RateLimiter } from './ratelimit';
import { type SearchCtx, buildWhere, cardsByIds, countMatches, feed, feedNewCount, search } from './search';
import { Telemetry } from './telemetry';
import { VERSION } from './version';

type Env = { Bindings: HttpBindings; Variables: { user: UserRow } };

export interface AppDeps {
  store: Store;
  hub: Hub;
  limiter: RateLimiter;
  clock: () => number;
  accounts: Accounts;
  alerts: Alerts;
  mailer: Mailer;
  /** null until GOOGLE_CLIENT_ID is set. */
  google: GoogleVerifier | null;
  /** null when the collector is off (tests, UI-only development). */
  collector: Collector | null;
  /** Made from the store when not given (tests). */
  telemetry?: Telemetry;
  requestsToday?: () => number;
  secret: string;
  config: Pick<Config, 'staticDir' | 'trustProxy' | 'maxStreams' | 'maxStreamsPerIp' | 'publicUrl' | 'googleClientId' | 'devLogin'>;
  logError?: (err: unknown) => void;
}

/** Sent with every response, including the live stream. */
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
} as const;

const WRITE_BURST = 120;
const WRITE_WINDOW_MS = 60_000;
const AUTH_BURST = 20;
const AUTH_WINDOW_MS = 10 * 60_000;
const FEEDBACK_BURST = 5;
const FEEDBACK_WINDOW_MS = 60 * 60_000;
const PAGE_MAX = 60;
const MAX_SEARCHES = 100;

function fail(c: Context, status: ContentfulStatusCode, error: string, message: string) {
  return c.json({ error, message }, status);
}

const ID_RE = /^\d{1,12}$/;
const idParam = (c: Context, name = 'id') => {
  const v = c.req.param(name) ?? '';
  return ID_RE.test(v) ? Number(v) : null;
};

const name = z.string().max(LIMITS.name * 4).transform(cleanLine).pipe(z.string().min(1).max(LIMITS.name));
const searchName = z.string().max(LIMITS.searchName * 4).transform(cleanLine).pipe(z.string().max(LIMITS.searchName));
const noteText = z.string().max(LIMITS.note * 2).transform(cleanBlock).pipe(z.string().max(LIMITS.note));
const feedbackText = z.string().max(LIMITS.feedback * 2).transform(cleanBlock).pipe(z.string().min(1).max(LIMITS.feedback));
const minuteOfDay = z.number().int().min(0).max(1439).nullable();
const sortSchema = z.enum(SORT_KEYS);

const meSchema = z
  .object({
    name: name.optional(),
    homeCity: z.string().refine((c) => CITY_NAMES.includes(c), 'Nepoznat grad.').optional(),
    quietStart: minuteOfDay.optional(),
    quietEnd: minuteOfDay.optional(),
    alertsPaused: z.boolean().optional(),
  })
  .refine((v) => (v.quietStart === undefined) === (v.quietEnd === undefined), 'Tiho vreme ima početak i kraj.')
  .refine((v) => v.quietStart === undefined || (v.quietStart === null) === (v.quietEnd === null), 'Tiho vreme ima početak i kraj.');

const searchBody = z.object({
  name: searchName.optional(),
  filters: filtersSchema,
  sort: sortSchema.default('newest'),
  alerts: z.boolean().default(true),
});
const searchPatch = z.object({
  name: searchName.optional(),
  filters: filtersSchema.optional(),
  sort: sortSchema.optional(),
  alerts: z.boolean().optional(),
  inFeed: z.boolean().optional(),
});
const shareBody = z.object({ to: z.number().int().positive(), note: z.string().max(400).transform(cleanLine).pipe(z.string().max(200)).optional() });
const inviteBody = z.object({ email: z.string().trim().toLowerCase().pipe(z.email().max(200)) });

interface SavedSearchRow {
  id: number;
  user_id: number;
  name: string;
  filters: string;
  sort: Sort;
  alerts: number;
  shared_by: number | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  alerts_since: number | null;
  in_feed: number;
}

interface NotificationRow {
  id: number;
  kind: NotificationKind;
  listing_id: number | null;
  search_id: number | null;
  from_user: number | null;
  old_value: number | null;
  new_value: number | null;
  note: string | null;
  created_at: number;
  seen_at: number | null;
  email_id: number | null;
  from_name: string | null;
  search_name: string | null;
}

export function createApp(deps: AppDeps) {
  const { store, hub, limiter, clock, config, accounts, alerts, mailer } = deps;
  const logError = deps.logError ?? console.error;
  const telemetry = deps.telemetry ?? new Telemetry(store, clock);
  const app = new Hono<Env>();
  const secure = config.publicUrl.startsWith('https://');

  const peer = (c: Context<Env>) => c.env?.incoming?.socket?.remoteAddress;
  const clientIp = (c: Context<Env>): string => clientAddress(peer(c), c.req.header('x-forwarded-for'), config.trustProxy);
  const clientGroup = (c: Context<Env>): string => addressGroup(clientIp(c));

  async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: Response }> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return { ok: false, res: fail(c, 400, 'bad_request', 'Neispravan zahtev.') };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
      return { ok: false, res: fail(c, 400, 'bad_request', `${where}${issue?.message ?? 'Neispravan zahtev.'}`) };
    }
    return { ok: true, data: parsed.data };
  }

  const ctxOf = (u: UserRow): SearchCtx => {
    const home = cityCoords(u.home_city);
    return { userId: u.id, home: home ? { lat: home.lat, lon: home.lon } : null, now: clock() };
  };

  /** Filters from a `?f=` JSON query parameter; missing means none. */
  const queryFilters = (raw: string | undefined) => {
    try {
      return filtersSchema.safeParse(JSON.parse(raw ?? '{}'));
    } catch {
      return filtersSchema.safeParse(null);
    }
  };

  const setSession = (c: Context, token: string) =>
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: SESSION_TTL / 1000 });

  // --- middleware ---------------------------------------------------------------------------------

  const compressor = compress();
  app.use('*', (c, next) => (c.req.path === '/api/stream' ? next() : compressor(c, next)));
  app.use('*', async (c, next) => {
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) c.header(header, value);
    await next();
  });
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use('/api/*', bodyLimit({ maxSize: 32 * 1024, onError: (c) => fail(c, 413, 'too_large', 'Zahtev je prevelik.') }));
  app.use('/api/*', async (c, next) => {
    const m = c.req.method;
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
    if (c.req.path !== '/api/unsubscribe') {
      // A cross-site form can only POST, and not as JSON; other methods need a CORS preflight, which is never granted.
      // A foreign Origin is refused outright.
      if (m === 'POST' && !(c.req.header('content-type') ?? '').includes('application/json')) return fail(c, 415, 'unsupported', 'Očekuje se JSON.');
      const origin = c.req.header('origin');
      if (origin) {
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          // unparsable: refused below
        }
        if (host !== c.req.header('host')) return fail(c, 403, 'forbidden', 'Zahtev sa druge adrese.');
      }
    }
    if (!limiter.take(`write:${clientGroup(c)}`, WRITE_BURST, WRITE_WINDOW_MS)) return fail(c, 429, 'rate_limited', 'Polako! Previše zahteva, probaj za minut.');
    return next();
  });

  // Everything else under /api (health, config, session, sign-in, invites, stream, unsubscribe) is public, and unknown
  // paths fall through to the JSON 404.
  const PRIVATE = ['me', 'friends', 'listings', 'facets', 'hidden', 'favorites', 'compare', 'market', 'searches', 'notifications', 'feed', 'feedback', 'admin'];
  const isPrivate = (path: string) => PRIVATE.some((p) => path === `/api/${p}` || path.startsWith(`/api/${p}/`));
  app.use('/api/*', async (c, next) => {
    if (!isPrivate(c.req.path)) return next();
    const s = accounts.session(getCookie(c, SESSION_COOKIE));
    if (!s) return fail(c, 401, 'signed_out', 'Prijavi se ponovo.');
    if (s.renewed) setSession(c, getCookie(c, SESSION_COOKIE)!);
    c.set('user', s.user);
    return next();
  });
  app.use('/api/admin/*', async (c, next) => (c.var.user.role === 'admin' ? next() : fail(c, 403, 'forbidden', 'Samo za admina.')));

  // --- public -------------------------------------------------------------------------------------

  app.get('/api/health', (c) => c.json({ ok: true, version: VERSION, now: clock() } satisfies HealthDTO));

  app.get('/api/config', (c) =>
    c.json({
      version: VERSION,
      googleClientId: config.googleClientId,
      mailConfigured: mailer.configured,
      devLogin: config.devLogin,
    } satisfies PublicConfigDTO),
  );

  /** Who this browser is signed in as (null: nobody), without an error status for the signed-out case. */
  app.get('/api/session', (c) => {
    const s = accounts.session(getCookie(c, SESSION_COOKIE));
    if (s?.renewed) setSession(c, getCookie(c, SESSION_COOKIE)!);
    return c.json({ me: s ? toMe(s.user) : null });
  });

  app.get('/api/invite/:token', (c) => {
    const inv = accounts.invite(c.req.param('token'));
    if (!accounts.inviteUsable(inv)) return fail(c, 404, 'invite_invalid', 'Ova pozivnica ne važi (iskorišćena, povučena ili istekla).');
    return c.json({ email: inv.email, expiresAt: inv.expires_at });
  });

  app.post('/api/auth/google', async (c) => {
    if (!limiter.take(`auth:${clientGroup(c)}`, AUTH_BURST, AUTH_WINDOW_MS)) return fail(c, 429, 'rate_limited', 'Previše pokušaja, probaj malo kasnije.');
    if (!deps.google) return fail(c, 503, 'not_configured', 'Prijava preko Google-a još nije podešena.');
    const body = await parse(c, z.object({ credential: z.string().min(20).max(5000), invite: z.string().max(100).nullish(), setup: z.string().max(200).nullish() }));
    if (!body.ok) return body.res;
    let identity;
    try {
      identity = await deps.google.verify(body.data.credential);
    } catch (err) {
      if (err instanceof AuthError) return fail(c, 401, 'bad_token', 'Google prijava nije uspela, probaj ponovo.');
      throw err;
    }
    const r = accounts.signIn(identity, { invite: body.data.invite, setup: body.data.setup });
    if (!r.ok) {
      const messages = {
        no_invite: `Nalog ${identity.email} nema pristup. Aplikacija je privatna: potrebna ti je pozivnica.`,
        invite_invalid: 'Ova pozivnica ne važi (iskorišćena, povučena ili istekla).',
        invite_email: `Pozivnica je za drugu adresu, a ti si se prijavio kao ${identity.email}. Izaberi pravi Google nalog.`,
      };
      return fail(c, 403, r.reason, messages[r.reason]);
    }
    setSession(c, accounts.createSession(r.user.id));
    return c.json({ me: toMe(r.user), created: r.created });
  });

  app.post('/api/auth/dev', async (c) => {
    // Only for local development: the flag must be on and the request must come from this machine, not a proxy.
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer(c) ?? '');
    if (!config.devLogin || !local || c.req.header('x-forwarded-for')) return fail(c, 404, 'not_found', 'Nije pronađeno.');
    const body = await parse(c, z.object({ name }));
    if (!body.ok) return body.res;
    const user = accounts.devSignIn(body.data.name);
    setSession(c, accounts.createSession(user.id));
    return c.json({ me: toMe(user), created: false });
  });

  app.post('/api/auth/logout', (c) => {
    accounts.endSession(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure });
    return c.json({ ok: true });
  });

  const unsubscribePage = (title: string, body: string, form = '') =>
    `<!doctype html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:420px;margin:15vh auto;padding:0 20px;color:#1b2140;text-align:center">
<div style="font-size:48px">🚗</div><h1 style="font-size:22px">${title}</h1><p>${body}</p>${form}</body></html>`;

  const unsubscribeUser = (c: Context) => {
    const u = c.req.query('u') ?? '';
    const t = c.req.query('t') ?? '';
    if (!ID_RE.test(u) || t !== unsubscribeToken(deps.secret, Number(u))) return null;
    return accounts.user(Number(u)) ?? null;
  };

  app.get('/api/unsubscribe', (c) => {
    const user = unsubscribeUser(c);
    c.header('Cache-Control', 'no-store');
    if (!user) return c.html(unsubscribePage('Link ne važi', 'Obaveštenja možeš da podesiš u aplikaciji, na strani Alarmi.'), 404);
    const action = `/api/unsubscribe?u=${user.id}&t=${encodeURIComponent(c.req.query('t')!)}`;
    return c.html(
      unsubscribePage(
        'Pauziraj obaveštenja?',
        'Više nećeš dobijati mejlove dok ih ponovo ne uključiš u aplikaciji. Alarmi ostaju sačuvani.',
        `<form method="post" action="${action}"><button style="font-size:16px;padding:12px 20px;border-radius:12px;border:0;background:#2f4fd8;color:#fff;font-weight:700">Pauziraj</button></form>`,
      ),
    );
  });

  app.post('/api/unsubscribe', (c) => {
    const user = unsubscribeUser(c);
    if (!user) return c.html(unsubscribePage('Link ne važi', 'Obaveštenja možeš da podesiš u aplikaciji.'), 404);
    store.run('UPDATE users SET alerts_paused = 1 WHERE id = ?', user.id);
    return c.html(unsubscribePage('Obaveštenja su pauzirana', 'Uključi ih ponovo kad poželiš, na strani Alarmi u aplikaciji.'));
  });

  // --- me -----------------------------------------------------------------------------------------

  app.get('/api/me', (c) => c.json(toMe(c.var.user)));

  app.patch('/api/me', async (c) => {
    const body = await parse(c, meSchema);
    if (!body.ok) return body.res;
    const u = c.var.user;
    const d = body.data;
    store.run(
      'UPDATE users SET name = ?, home_city = ?, quiet_start = ?, quiet_end = ?, alerts_paused = ? WHERE id = ?',
      d.name ?? u.name,
      d.homeCity ?? u.home_city,
      d.quietStart !== undefined ? d.quietStart : u.quiet_start,
      d.quietEnd !== undefined ? d.quietEnd : u.quiet_end,
      d.alertsPaused !== undefined ? (d.alertsPaused ? 1 : 0) : u.alerts_paused,
      u.id,
    );
    return c.json(toMe(accounts.user(u.id)!));
  });

  app.get('/api/friends', (c) =>
    c.json(
      store.all<FriendDTO>('SELECT id, name FROM users WHERE removed_at IS NULL AND id <> ? ORDER BY name', c.var.user.id),
    ),
  );

  // --- listings -----------------------------------------------------------------------------------

  app.get('/api/listings', (c) => {
    const parsed = queryFilters(c.req.query('f'));
    if (!parsed.success) return fail(c, 400, 'bad_request', 'Neispravni filteri.');
    const sort = sortSchema.safeParse(c.req.query('sort') ?? 'newest');
    const offset = Math.max(0, Math.min(10_000, Number(c.req.query('offset')) || 0));
    const limit = Math.max(1, Math.min(PAGE_MAX, Number(c.req.query('limit')) || 30));
    return c.json(search(store, parsed.data, sort.success ? sort.data : 'newest', ctxOf(c.var.user), offset, limit));
  });

  let facets: { at: number; data: FacetsDTO } | null = null;
  app.get('/api/facets', (c) => {
    if (!facets || clock() - facets.at > 10 * 60_000) {
      const rows = store.all<{ brand: string; model: string; n: number }>(
        "SELECT brand, model, COUNT(*) AS n FROM listings WHERE superseded = 0 AND status = 'active' GROUP BY brand, model",
      );
      const brands = new Map<string, { brand: string; count: number; models: { model: string; count: number }[] }>();
      for (const r of rows) {
        let b = brands.get(r.brand);
        if (!b) brands.set(r.brand, (b = { brand: r.brand, count: 0, models: [] }));
        b.count += r.n;
        if (r.model) b.models.push({ model: r.model, count: r.n });
      }
      const coll = (a: string, b: string) => a.localeCompare(b, 'sr-Latn', { numeric: true });
      const list = [...brands.values()].sort((a, b) => coll(a.brand, b.brand));
      for (const b of list) b.models.sort((x, y) => coll(x.model, y.model));
      facets = { at: clock(), data: { brands: list, cities: [...CITY_NAMES] } };
    }
    return c.json(facets.data);
  });

  const listingRow = (id: number) => store.get<ListingRow>('SELECT * FROM listings WHERE id = ?', id);

  app.get('/api/listings/:id', (c) => {
    const id = idParam(c);
    let row = id === null ? undefined : listingRow(id);
    if (!row) return fail(c, 404, 'not_found', 'Ovaj oglas ne postoji u bazi.');
    // An old listing of a car that's been posted again: show the car's newest listing.
    if (row.superseded) row = store.get<ListingRow>('SELECT * FROM listings WHERE vehicle_id = ? AND superseded = 0 ORDER BY id DESC LIMIT 1', row.vehicle_id) ?? row;
    const ctx = ctxOf(c.var.user);
    const card = cardsByIds(store, [row.id], ctx)[0]!;
    const chain = store.all<{ id: number; published_at: number | null; first_seen_at: number; source: string }>(
      'SELECT id, published_at, first_seen_at, source FROM listings WHERE vehicle_id = ? ORDER BY id',
      row.vehicle_id,
    );
    const events: ListingEventDTO[] = [];
    for (const l of chain) {
      // Seen only in search results so far: the publish date comes with the details.
      const at = l.published_at ?? (l.source === 'sweep' ? null : l.first_seen_at);
      if (at !== null) events.push({ listingId: l.id, at, kind: 'posted', oldValue: null, newValue: null });
    }
    for (const e of store.all<{ listing_id: number; at: number; kind: ListingEventDTO['kind']; old_value: number | null; new_value: number | null }>(
      `SELECT listing_id, at, kind, old_value, new_value FROM listing_events WHERE listing_id IN (${chain.map(() => '?').join(', ')})
       AND kind IN ('price', 'removed', 'back', 'reposted') ORDER BY at, id`,
      ...chain.map((l) => l.id),
    )) {
      events.push({ listingId: e.listing_id, at: e.at, kind: e.kind, oldValue: e.old_value, newValue: e.new_value });
    }
    events.sort((a, b) => a.at - b.at);
    const extra = JSON.parse(row.extra) as Record<string, string>;
    const specs: [string, string][] = [];
    const push = (label: string, value: string | number | null | undefined) => {
      if (value !== null && value !== undefined && value !== '') specs.push([label, String(value)]);
    };
    push('Godište', row.year);
    push('Kilometraža', row.mileage !== null ? `${row.mileage.toLocaleString('sr-Latn-RS')} km` : null);
    push('Gorivo', row.fuel);
    push('Menjač', row.gearbox);
    push('Snaga', row.power_kw ? `${row.power_kw} kW / ${row.power_hp ?? '?'} KS` : null);
    push('Kubikaža', row.engine_cc ? `${row.engine_cc.toLocaleString('sr-Latn-RS')} cm³` : null);
    push('Karoserija', row.chassis);
    push('Pogon', row.drive);
    push('Emisiona klasa', row.emission ? `Euro ${row.emission}` : null);
    push('Vrata', row.doors);
    push('Sedišta', row.seats);
    push('Boja', row.color);
    push('Oštećenje', row.damaged);
    push('Registrovan do', row.registration);
    push('Tablice', row.origin);
    for (const [key, label] of Object.entries(EXTRA_FIELDS)) push(label, extra[key]);
    const note = store.get<{ text: string }>('SELECT text FROM notes WHERE user_id = ? AND vehicle_id = ?', c.var.user.id, row.vehicle_id)?.text ?? '';
    const detail: ListingDetailDTO = {
      ...card,
      images: JSON.parse(row.images) as string[],
      description: row.description,
      equipment: JSON.parse(row.equipment) as string[],
      safety: JSON.parse(row.safety) as string[],
      conditions: JSON.parse(row.conditions) as string[],
      specs,
      vin: row.vin,
      events,
      previous: cardsByIds(
        store,
        chain.filter((l) => l.id !== row.id).map((l) => l.id).reverse(),
        ctx,
      ),
      note,
      hidden: store.get('SELECT 1 FROM hidden WHERE user_id = ? AND vehicle_id = ?', c.var.user.id, row.vehicle_id) !== undefined,
      detailsLoaded: (row.details_at ?? 0) > 0,
      paUrl: paListingUrl(row.id, row.title),
      market: marketPosition(store, row, similarFilters(similarCar(row)), ctx),
    };
    if (!detail.images.length && row.image) detail.images = [row.image];
    return c.json(detail);
  });

  // Where the price sits among similar cars, for any `?f=<filters json>` (see toSimilarFilters); none means the default.
  app.get('/api/listings/:id/market', (c) => {
    const id = idParam(c);
    const row = id === null ? undefined : listingRow(id);
    if (!row) return fail(c, 404, 'not_found', 'Ovaj oglas ne postoji u bazi.');
    const raw = c.req.query('f');
    const parsed = raw === undefined ? null : queryFilters(raw);
    if (parsed && !parsed.success) return fail(c, 400, 'bad_request', 'Neispravni filteri.');
    const f = parsed ? toSimilarFilters(parsed.data) : similarFilters(similarCar(row));
    return c.json({ market: marketPosition(store, row, f, ctxOf(c.var.user)) });
  });

  const vehicleOf = (c: Context<Env>) => {
    const id = idParam(c);
    return id === null ? undefined : listingRow(id);
  };

  app.post('/api/listings/:id/favorite', async (c) => {
    const row = vehicleOf(c);
    if (!row) return fail(c, 404, 'not_found', 'Ovaj oglas ne postoji u bazi.');
    const body = await parse(c, z.object({ on: z.boolean() }));
    if (!body.ok) return body.res;
    if (body.data.on) {
      store.run('INSERT OR IGNORE INTO favorites (user_id, vehicle_id, created_at, price_at_add) VALUES (?, ?, ?, ?)', c.var.user.id, row.vehicle_id, clock(), row.price);
    } else store.run('DELETE FROM favorites WHERE user_id = ? AND vehicle_id = ?', c.var.user.id, row.vehicle_id);
    return c.json({ favorite: body.data.on });
  });

  app.put('/api/listings/:id/note', async (c) => {
    const row = vehicleOf(c);
    if (!row) return fail(c, 404, 'not_found', 'Ovaj oglas ne postoji u bazi.');
    const body = await parse(c, z.object({ text: noteText }));
    if (!body.ok) return body.res;
    if (body.data.text) {
      store.run(
        'INSERT INTO notes (user_id, vehicle_id, text, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, vehicle_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at',
        c.var.user.id,
        row.vehicle_id,
        body.data.text,
        clock(),
      );
    } else store.run('DELETE FROM notes WHERE user_id = ? AND vehicle_id = ?', c.var.user.id, row.vehicle_id);
    return c.json({ note: body.data.text });
  });

  app.post('/api/listings/:id/hide', async (c) => {
    const row = vehicleOf(c);
    if (!row) return fail(c, 404, 'not_found', 'Ovaj oglas ne postoji u bazi.');
    const body = await parse(c, z.object({ on: z.boolean() }));
    if (!body.ok) return body.res;
    if (body.data.on) store.run('INSERT OR IGNORE INTO hidden (user_id, vehicle_id, created_at) VALUES (?, ?, ?)', c.var.user.id, row.vehicle_id, clock());
    else store.run('DELETE FROM hidden WHERE user_id = ? AND vehicle_id = ?', c.var.user.id, row.vehicle_id);
    return c.json({ hidden: body.data.on });
  });

  const friend = (me: UserRow, id: number) => (id === me.id ? undefined : accounts.user(id));

  app.post('/api/listings/:id/share', async (c) => {
    const row = vehicleOf(c);
    if (!row) return fail(c, 404, 'not_found', 'Ovaj oglas ne postoji u bazi.');
    const body = await parse(c, shareBody);
    if (!body.ok) return body.res;
    const to = friend(c.var.user, body.data.to);
    if (!to) return fail(c, 404, 'not_found', 'Ta osoba nije u aplikaciji.');
    alerts.notify(to.id, `share:${c.var.user.id}:${to.id}:${row.id}:${clock()}`, 'share_car', {
      listingId: row.id,
      fromUser: c.var.user.id,
      note: body.data.note || null,
    });
    return c.json({ ok: true });
  });

  app.get('/api/hidden', (c) => {
    const ids = store
      .all<{ id: number }>(
        `SELECT (SELECT l.id FROM listings l WHERE l.vehicle_id = h.vehicle_id ORDER BY l.superseded, l.id DESC LIMIT 1) AS id
         FROM hidden h WHERE h.user_id = ? ORDER BY h.created_at DESC`,
        c.var.user.id,
      )
      .map((r) => r.id)
      .filter((id) => id !== null);
    return c.json(cardsByIds(store, ids, ctxOf(c.var.user)));
  });

  app.get('/api/favorites', (c) => {
    const rows = store.all<{ id: number; created_at: number; price_at_add: number | null }>(
      `SELECT (SELECT l.id FROM listings l WHERE l.vehicle_id = f.vehicle_id ORDER BY l.superseded, l.id DESC LIMIT 1) AS id,
         f.created_at, f.price_at_add
       FROM favorites f WHERE f.user_id = ? ORDER BY f.created_at DESC`,
      c.var.user.id,
    );
    const cards = new Map(cardsByIds(store, rows.map((r) => r.id), ctxOf(c.var.user)).map((card) => [card.id, card]));
    return c.json(
      rows
        .filter((r) => cards.has(r.id))
        .map((r) => ({ listing: cards.get(r.id)!, addedAt: r.created_at, priceAtAdd: r.price_at_add })),
    );
  });

  app.get('/api/compare', (c) => {
    const ids = (c.req.query('ids') ?? '')
      .split(',')
      .filter((s) => ID_RE.test(s))
      .slice(0, 4)
      .map(Number);
    const ctx = ctxOf(c.var.user);
    const rows = ids.map((id) => listingRow(id)).filter((r): r is ListingRow => r !== undefined);
    const cards = new Map(cardsByIds(store, rows.map((r) => r.id), ctx).map((card) => [card.id, card]));
    return c.json(
      rows.map((r) => ({
        ...cards.get(r.id)!,
        drive: r.drive,
        emission: r.emission,
        color: r.color,
        damaged: r.damaged,
        registration: r.registration,
        doors: r.doors,
        seats: r.seats,
        conditions: JSON.parse(r.conditions) as string[],
        equipment: JSON.parse(r.equipment) as string[],
        safety: JSON.parse(r.safety) as string[],
        market: marketPosition(store, r, similarFilters(similarCar(r)), ctx),
      })),
    );
  });

  // --- market -------------------------------------------------------------------------------------

  // Market stats don't depend on who asks (except for the distance from home), and a broad one reads much of the
  // table, so they are kept for a few minutes.
  const marketCache = new Map<string, { at: number; data: MarketDTO }>();
  app.get('/api/market', (c) => {
    const parsed = queryFilters(c.req.query('f'));
    if (!parsed.success) return fail(c, 400, 'bad_request', 'Neispravni filteri.');
    const f = toMarketFilters(parsed.data);
    const ctx = ctxOf(c.var.user);
    const key = JSON.stringify([f, f.maxDistanceKm ? ctx.home : null]);
    const now = clock();
    let hit = marketCache.get(key);
    if (!hit || now - hit.at > 5 * 60_000) {
      hit = { at: now, data: market(store, f, ctx, now) };
      marketCache.delete(key);
      marketCache.set(key, hit);
      if (marketCache.size > 50) marketCache.delete(marketCache.keys().next().value!);
    }
    return c.json(hit.data);
  });

  app.get('/api/market/drops', (c) => {
    const parsed = queryFilters(c.req.query('f'));
    if (!parsed.success) return fail(c, 400, 'bad_request', 'Neispravni filteri.');
    const days = Math.max(1, Math.min(30, Number(c.req.query('days')) || 7));
    const ctx = ctxOf(c.var.user);
    const where = buildWhere({ ...toMarketFilters(parsed.data), status: 'active' }, ctx);
    const since = clock() - days * DAY;
    // Old price: before the first change in the window; new price: now. Only cars that are cheaper overall.
    const rows = store.all<{ listing_id: number; at: number; old_value: number; new_value: number }>(
      `SELECT l.id AS listing_id, MAX(e.at) AS at, l.price AS new_value,
         (SELECT e2.old_value FROM listing_events e2 WHERE e2.listing_id = l.id AND e2.kind = 'price' AND e2.at >= ? ORDER BY e2.at, e2.id LIMIT 1) AS old_value
       FROM listing_events e JOIN listings l ON l.id = e.listing_id
       WHERE e.kind = 'price' AND e.at >= ? AND l.price IS NOT NULL AND ${where.sql}
       GROUP BY l.id
       HAVING old_value IS NOT NULL AND new_value < old_value
       ORDER BY (old_value - new_value) * 1.0 / old_value DESC LIMIT 40`,
      since,
      since,
      ...where.params,
    );
    const cards = new Map(cardsByIds(store, rows.map((r) => r.listing_id), ctx).map((card) => [card.id, card]));
    return c.json(
      rows
        .filter((r) => cards.has(r.listing_id))
        .map((r) => ({ listing: cards.get(r.listing_id)!, oldPrice: r.old_value, newPrice: r.new_value, at: r.at }) satisfies DropDTO),
    );
  });

  // --- saved searches -----------------------------------------------------------------------------

  const toSearchDTO = (s: SavedSearchRow, u: UserRow): SavedSearchDTO => {
    const filters = normalizeFilters(JSON.parse(s.filters));
    const ctx = ctxOf(u);
    return {
      id: s.id,
      name: s.name,
      filters,
      sort: s.sort,
      alerts: s.alerts === 1,
      inFeed: s.in_feed === 1,
      createdAt: s.created_at,
      matches: countMatches(store, filters, ctx),
      newThisWeek: countMatches(store, filters, ctx, clock() - 7 * DAY),
      sharedBy: s.shared_by ? (store.get<{ name: string }>('SELECT name FROM users WHERE id = ?', s.shared_by)?.name ?? null) : null,
    };
  };
  const ownSearch = (c: Context<Env>) => {
    const id = idParam(c);
    return id === null
      ? undefined
      : store.get<SavedSearchRow>('SELECT * FROM saved_searches WHERE id = ? AND user_id = ? AND deleted_at IS NULL', id, c.var.user.id);
  };

  app.get('/api/searches', (c) =>
    c.json(
      store
        .all<SavedSearchRow>('SELECT * FROM saved_searches WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC', c.var.user.id)
        .map((s) => toSearchDTO(s, c.var.user)),
    ),
  );

  const insertSearch = (userId: number, nm: string, filters: Filters, sort: Sort, alertsOn: boolean, sharedBy: number | null) => {
    const now = clock();
    return store.run(
      'INSERT INTO saved_searches (user_id, name, filters, sort, alerts, shared_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      userId,
      nm,
      JSON.stringify(filters),
      sort,
      alertsOn ? 1 : 0,
      sharedBy,
      now,
      now,
    ).id;
  };

  app.post('/api/searches', async (c) => {
    const body = await parse(c, searchBody);
    if (!body.ok) return body.res;
    const count = store.get<{ n: number }>('SELECT COUNT(*) AS n FROM saved_searches WHERE user_id = ? AND deleted_at IS NULL', c.var.user.id)!.n;
    if (count >= MAX_SEARCHES) return fail(c, 400, 'too_many', `Najviše ${MAX_SEARCHES} sačuvanih pretraga.`);
    const d = body.data;
    const id = insertSearch(c.var.user.id, d.name || suggestName(d.filters), d.filters, d.sort, d.alerts, null);
    return c.json(toSearchDTO(store.get<SavedSearchRow>('SELECT * FROM saved_searches WHERE id = ?', id)!, c.var.user), 201);
  });

  app.patch('/api/searches/:id', async (c) => {
    const s = ownSearch(c);
    if (!s) return fail(c, 404, 'not_found', 'Ta pretraga ne postoji.');
    const body = await parse(c, searchPatch);
    if (!body.ok) return body.res;
    const d = body.data;
    const filters = d.filters ? JSON.stringify(d.filters) : s.filters;
    const now = clock();
    // New filters: only cars that appear from now on are news (not the ones the old filters left out until now).
    const alertsSince = filters !== s.filters ? now : s.alerts_since;
    // A name that is still the automatic one follows the new filters; a name the user picked stays.
    const autoNamed = d.filters && s.name === suggestName(normalizeFilters(JSON.parse(s.filters)));
    store.run(
      'UPDATE saved_searches SET name = ?, filters = ?, sort = ?, alerts = ?, alerts_since = ?, in_feed = ?, updated_at = ? WHERE id = ?',
      d.name || (autoNamed ? suggestName(d.filters!) : s.name),
      filters,
      d.sort ?? s.sort,
      d.alerts === undefined ? s.alerts : d.alerts ? 1 : 0,
      alertsSince,
      d.inFeed === undefined ? s.in_feed : d.inFeed ? 1 : 0,
      now,
      s.id,
    );
    return c.json(toSearchDTO(store.get<SavedSearchRow>('SELECT * FROM saved_searches WHERE id = ?', s.id)!, c.var.user));
  });

  app.delete('/api/searches/:id', (c) => {
    const s = ownSearch(c);
    if (!s) return fail(c, 404, 'not_found', 'Ta pretraga ne postoji.');
    store.run('UPDATE saved_searches SET deleted_at = ?, alerts = 0 WHERE id = ?', clock(), s.id);
    return c.json({ ok: true });
  });

  app.post('/api/searches/:id/share', async (c) => {
    const s = ownSearch(c);
    if (!s) return fail(c, 404, 'not_found', 'Ta pretraga ne postoji.');
    const body = await parse(c, shareBody);
    if (!body.ok) return body.res;
    const to = friend(c.var.user, body.data.to);
    if (!to) return fail(c, 404, 'not_found', 'Ta osoba nije u aplikaciji.');
    // The friend gets their own copy, alerts off until they turn them on.
    const copy = insertSearch(to.id, s.name, normalizeFilters(JSON.parse(s.filters)), s.sort, false, c.var.user.id);
    alerts.notify(to.id, `sharesearch:${c.var.user.id}:${copy}`, 'share_search', { searchId: copy, fromUser: c.var.user.id, note: body.data.note || null });
    return c.json({ ok: true });
  });

  // --- notifications ------------------------------------------------------------------------------

  const unseen = (userId: number) =>
    store.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND seen_at IS NULL', userId)!.n;

  app.get('/api/notifications', (c) => {
    const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
    const rows = store.all<NotificationRow>(
      `SELECT n.*, fu.name AS from_name, s.name AS search_name FROM notifications n
       LEFT JOIN users fu ON fu.id = n.from_user LEFT JOIN saved_searches s ON s.id = n.search_id
       WHERE n.user_id = ? AND n.id < ? ORDER BY n.id DESC LIMIT 30`,
      c.var.user.id,
      before,
    );
    const ids = [...new Set(rows.map((r) => r.listing_id).filter((id): id is number => id !== null))];
    const cards = new Map(cardsByIds(store, ids, ctxOf(c.var.user)).map((card) => [card.id, card]));
    const items: NotificationDTO[] = rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      at: r.created_at,
      listing: r.listing_id !== null ? (cards.get(r.listing_id) ?? null) : null,
      searchId: r.search_id,
      searchName: r.search_name,
      oldPrice: r.old_value,
      newPrice: r.new_value,
      fromName: r.from_name,
      note: r.note,
      seen: r.seen_at !== null,
      emailed: r.email_id !== null,
    }));
    return c.json({ items, unseen: unseen(c.var.user.id) });
  });

  app.post('/api/notifications/seen', async (c) => {
    const body = await parse(c, z.object({ upTo: z.number().int().positive() }));
    if (!body.ok) return body.res;
    store.run('UPDATE notifications SET seen_at = ? WHERE user_id = ? AND id <= ? AND seen_at IS NULL', clock(), c.var.user.id, body.data.upTo);
    const n = unseen(c.var.user.id);
    hub.sendToUser(c.var.user.id, { type: 'inbox', unseen: n });
    return c.json({ unseen: n });
  });

  // --- feed -------------------------------------------------------------------------------------

  const feedSearches = (userId: number) =>
    store
      .all<{ id: number; name: string; filters: string; in_feed: number }>(
        'SELECT id, name, filters, in_feed FROM saved_searches WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at',
        userId,
      )
      .map((r) => ({ id: r.id, name: r.name, filters: normalizeFilters(JSON.parse(r.filters)), inFeed: r.in_feed === 1 }));
  const feedSeenAt = (userId: number) => store.get<{ t: number | null }>('SELECT feed_seen_at AS t FROM users WHERE id = ?', userId)?.t ?? null;

  app.get('/api/feed', (c) => {
    const all = feedSearches(c.var.user.id);
    const included = all.filter((s) => s.inFeed);
    const offset = Math.max(0, Math.min(10_000, Number(c.req.query('offset')) || 0));
    const limit = Math.max(1, Math.min(PAGE_MAX, Number(c.req.query('limit')) || 30));
    const page = feed(store, included, ctxOf(c.var.user), offset, limit);
    return c.json({ ...page, seenAt: feedSeenAt(c.var.user.id), included: included.length, searchCount: all.length } satisfies FeedDTO);
  });

  app.get('/api/feed/count', (c) =>
    c.json({ unseen: feedNewCount(store, feedSearches(c.var.user.id).filter((s) => s.inFeed), ctxOf(c.var.user), feedSeenAt(c.var.user.id)) }),
  );

  app.post('/api/feed/seen', (c) => {
    store.run('UPDATE users SET feed_seen_at = ? WHERE id = ?', clock(), c.var.user.id);
    return c.json({ unseen: 0 });
  });

  // --- admin --------------------------------------------------------------------------------------

  app.post('/api/feedback', async (c) => {
    const body = await parse(c, z.object({ text: feedbackText }));
    if (!body.ok) return body.res;
    const u = c.var.user;
    if (!limiter.take(`feedback:${u.id}`, FEEDBACK_BURST, FEEDBACK_WINDOW_MS)) return fail(c, 429, 'rate_limited', 'Previše poruka za sat vremena, probaj malo kasnije.');
    mailer.sendFeedback({ id: u.id, name: u.name, email: u.email }, body.data.text, VERSION);
    return c.json({ ok: true });
  });

  app.get('/api/admin/users', (c) =>
    c.json(
      store
        .all<UserRow>('SELECT * FROM users WHERE removed_at IS NULL ORDER BY created_at')
        .map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, createdAt: u.created_at, lastSeenAt: u.last_seen_at }) satisfies UserAdminDTO),
    ),
  );

  app.delete('/api/admin/users/:id', (c) => {
    const id = idParam(c);
    if (id === null || !accounts.removeUser(id)) return fail(c, 404, 'not_found', 'Ta osoba ne postoji (ili je admin).');
    return c.json({ ok: true });
  });

  const inviteUrl = (i: InviteRow) => `${config.publicUrl}/?invite=${i.token}`;
  const toInviteDTO = (i: InviteRow): InviteDTO => ({
    id: i.id,
    email: i.email,
    url: inviteUrl(i),
    mail: mailer.inviteMailStatus(i.id),
    createdAt: i.created_at,
    expiresAt: i.expires_at,
    usedAt: i.used_at,
    revokedAt: i.revoked_at,
  });

  app.get('/api/admin/invites', (c) =>
    c.json(store.all<InviteRow>('SELECT * FROM invites WHERE created_at >= ? ORDER BY id DESC LIMIT 50', clock() - 60 * DAY).map(toInviteDTO)),
  );

  app.post('/api/admin/invites', async (c) => {
    const body = await parse(c, inviteBody);
    if (!body.ok) return body.res;
    const inv = accounts.createInvite(body.data.email, c.var.user.id);
    mailer.sendInvite({ id: inv.id, email: inv.email, url: inviteUrl(inv), expiresAt: inv.expires_at }, c.var.user.name);
    return c.json(toInviteDTO(inv), 201);
  });

  app.delete('/api/admin/invites/:id', (c) => {
    const id = idParam(c);
    const { changes } = store.run('UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL', clock(), id ?? 0);
    if (!changes) return fail(c, 404, 'not_found', 'Ta pozivnica ne postoji ili je već iskorišćena.');
    mailer.cancelInvite(id!);
    return c.json({ ok: true });
  });

  app.get('/api/admin/collector', (c) => {
    const col = deps.collector;
    const n = (sql: string) => store.get<{ n: number }>(sql)!.n;
    const counts = {
      active: n("SELECT COUNT(*) AS n FROM listings WHERE status = 'active' AND superseded = 0"),
      removed: n("SELECT COUNT(*) AS n FROM listings WHERE status = 'removed'"),
      withDetails: n('SELECT COUNT(*) AS n FROM listings WHERE details_at > 0'),
      drafts: n('SELECT COUNT(*) AS n FROM drafts'),
      pendingDetails: n("SELECT COUNT(*) AS n FROM listings WHERE (details_at IS NULL AND status = 'active') OR details_stale = 1 OR check_removed = 1"),
    };
    const h = col?.healthState;
    const jobs = Object.fromEntries(JOB_NAMES.map((j) => [j, store.kvGet(`job.${j}`)]));
    return c.json({
      enabled: col !== null,
      paused: col ? col.paused : true,
      health: { state: h?.state ?? 'ok', since: h?.since ?? null, lastError: h?.lastError ?? null, nextTryAt: h?.nextTryAt ?? null },
      counts,
      baselineDone: store.kvGet<number>('collector.baselineAt') !== null,
      startedAt: store.kvGet<number>('collector.startedAt'),
      maxId: store.get<{ m: number | null }>('SELECT MAX(id) AS m FROM listings')!.m ?? 0,
      requestsToday: deps.requestsToday?.() ?? 0,
      jobs,
      nextSweepAt: col ? col.nextSweepAt() : null,
      mail: mailer.status(),
    } satisfies CollectorStatusDTO);
  });

  app.get('/api/admin/telemetry', (c) => {
    const days = Number(c.req.query('days') ?? 7);
    if (![2, 7, 30].includes(days)) return fail(c, 400, 'bad_request', 'Period je 2, 7 ili 30 dana.');
    return c.json(telemetry.report(days) satisfies TelemetryDTO);
  });

  app.post('/api/admin/collector', async (c) => {
    const body = await parse(c, z.object({ paused: z.boolean().optional(), run: z.enum(JOB_NAMES as [JobName, ...JobName[]]).optional() }));
    if (!body.ok) return body.res;
    const col = deps.collector;
    if (!col) return fail(c, 409, 'collector_off', 'Kolektor je isključen na ovom serveru.');
    if (body.data.paused !== undefined && body.data.paused !== col.paused) {
      col.setPaused(body.data.paused);
      hub.broadcast({ type: 'collector', paused: body.data.paused });
    }
    if (body.data.run) void col.run(body.data.run);
    return c.json({ ok: true, paused: col.paused });
  });

  // --- live stream --------------------------------------------------------------------------------

  app.get('/api/stream', (c) => {
    const outgoing = c.env?.outgoing;
    if (!outgoing) return fail(c, 500, 'internal', 'Strim nije dostupan.');
    const ip = clientGroup(c);
    if (hub.size >= config.maxStreams || hub.countForIp(ip) >= config.maxStreamsPerIp) return fail(c, 503, 'too_many_streams', 'Previše otvorenih veza.');
    const user = accounts.session(getCookie(c, SESSION_COOKIE))?.user ?? null;
    outgoing.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...SECURITY_HEADERS,
    });
    outgoing.write('retry: 3000\n\n');
    const id = hub.add(outgoing, ip, user?.id ?? null);
    hub.send(id, { type: 'hello', version: VERSION, serverNow: clock(), collectorPaused: deps.collector?.paused ?? false });
    if (user) hub.send(id, { type: 'inbox', unseen: unseen(user.id) });
    return RESPONSE_ALREADY_SENT;
  });

  // --- web app ------------------------------------------------------------------------------------

  if (config.staticDir) {
    const root = config.staticDir;
    const file = serveStatic<Env>({ root });
    const index = serveStatic<Env>({ root, path: 'index.html' });
    app.get('*', async (c, next) => {
      if (c.req.path === '/api' || c.req.path.startsWith('/api/')) return next();
      c.header('Cache-Control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      const found = await file(c, async () => {});
      if (found) return found;
      c.header('Cache-Control', 'no-cache');
      return index(c, next);
    });
  }

  app.notFound((c) => fail(c, 404, 'not_found', 'Nije pronađeno.'));

  app.onError((err, c) => {
    logError(err);
    return fail(c, 500, 'internal', 'Nešto je puklo kod nas. Probaj ponovo.');
  });

  return app;
}
