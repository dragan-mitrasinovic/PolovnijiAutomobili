import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeFilters } from '../shared/filters';
import { DAY } from '../shared/time';
import type { FeedDTO, ListingDetailDTO, MeDTO, NotificationDTO, SavedSearchDTO, SearchResultDTO, StreamMessage } from '../shared/types';
import { Alerts } from './alerts';
import { SECURITY_HEADERS, createApp } from './app';
import { Accounts, GoogleVerifier } from './auth';
import { backupBeforeMigration, removeDailyBackups } from './backup';
import { Ingest } from './collector/ingest';
import { fromDetail } from './collector/normalize';
import { MIGRATIONS, Store } from './db';
import { Hub } from './hub';
import { Mailer, unsubscribeToken } from './mail/mailer';
import { clientAddress } from './net';
import { RateLimiter } from './ratelimit';
import { T0, rawDetail } from './testkit';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function googleToken(sub: string, email: string, name = 'Test'): string {
  const head = b64({ alg: 'RS256', kid: 'k1' });
  const body = b64({ iss: 'accounts.google.com', aud: 'client-1', sub, email, email_verified: true, name, exp: T0 / 1000 + 3600 });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}

const LOCAL = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };

function setup(opts: { staticDir?: string | null; devLogin?: boolean; publicUrl?: string; mail?: boolean } = {}) {
  const store = new Store(':memory:');
  const hub = new Hub(60_000, 0);
  const now = { t: T0 };
  const clock = () => now.t;
  const accounts = new Accounts(store, clock, 'setup-token');
  const mailer = new Mailer(store, clock, { apiKey: opts.mail ? 're_test' : null, from: 'x', publicUrl: 'https://app.example' }, 'secret', async () => ({ ok: true, status: 200 }), () => {});
  const alerts = new Alerts(store, clock, { inbox: () => {}, listingsAdded: () => {} });
  const ingest = new Ingest(store, clock, alerts);
  const app = createApp({
    store,
    hub,
    limiter: new RateLimiter(clock),
    clock,
    accounts,
    alerts,
    mailer,
    google: new GoogleVerifier('client-1', clock, async () => ({ keys: [jwk], maxAgeMs: 3600_000 })),
    collector: null,
    secret: 'secret',
    config: {
      staticDir: opts.staticDir ?? null,
      trustProxy: true,
      maxStreams: 10,
      maxStreamsPerIp: 5,
      publicUrl: opts.publicUrl ?? 'https://app.example',
      googleClientId: 'client-1',
      devLogin: opts.devLogin ?? false,
    },
    logError: () => {},
  });
  return { store, hub, now, app, accounts, ingest, mailer };
}

type Ctx = ReturnType<typeof setup>;

async function call(ctx: Ctx, method: string, path: string, body?: unknown, o: { cookie?: string; headers?: Record<string, string>; peer?: string } = {}) {
  const res = await ctx.app.request(
    path,
    {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    { incoming: { socket: { remoteAddress: o.peer ?? '203.0.113.5' } } },
  );
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, json, text, headers: res.headers };
}

/** Signs in through Google (the first one with the setup token becomes admin); returns the session cookie. */
async function signIn(ctx: Ctx, sub: string, email: string, extra: { setup?: string; invite?: string } = {}) {
  const r = await call(ctx, 'POST', '/api/auth/google', { credential: googleToken(sub, email), ...extra });
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  return { ...r, cookie };
}

describe('sign-in', () => {
  let ctx: Ctx;
  beforeEach(() => {
    ctx = setup();
  });

  it('emails a new invite to the invited address, and a revoked one never goes out', async () => {
    const m = setup({ mail: true });
    const admin = await signIn(m, 'g-ana', 'ana@gmail.com', { setup: 'setup-token' });
    const inv = await call(m, 'POST', '/api/admin/invites', { email: 'Bora@gmail.com' }, { cookie: admin.cookie });
    expect(inv.json).toMatchObject({ email: 'bora@gmail.com', mail: 'pending' });
    const email = m.store.get<{ to_addr: string; html: string }>("SELECT to_addr, html FROM emails WHERE kind = 'invite'")!;
    expect(email.to_addr).toBe('bora@gmail.com');
    expect(email.html).toContain((inv.json as { url: string }).url);
    await call(m, 'DELETE', `/api/admin/invites/${(inv.json as { id: number }).id}`, undefined, { cookie: admin.cookie });
    expect((await call(m, 'GET', '/api/admin/invites', undefined, { cookie: admin.cookie })).json).toMatchObject([{ mail: null }]);
    expect(m.store.get("SELECT status FROM emails WHERE kind = 'invite'")).toEqual({ status: 'cancelled' });
  });

  it('keeps everything private until you sign in', async () => {
    expect((await call(ctx, 'GET', '/api/listings')).status).toBe(401);
    expect((await call(ctx, 'GET', '/api/session')).json).toEqual({ me: null });
    const cfg = await call(ctx, 'GET', '/api/config');
    expect(cfg.json).toEqual({ version: 'dev', googleClientId: 'client-1', mailConfigured: false, devLogin: false });
    const health = await call(ctx, 'GET', '/api/health');
    expect(health.json).toMatchObject({ ok: true, version: 'dev' });
    expect(health.headers.get('cache-control')).toBe('no-store');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(health.headers.get(name)).toBe(value);
  });

  it('creates the admin with the setup token, then only invited Google accounts get in', async () => {
    const stranger = await signIn(ctx, 'g-x', 'x@gmail.com');
    expect(stranger.status).toBe(403);
    expect(stranger.json).toMatchObject({ error: 'no_invite' });

    const admin = await signIn(ctx, 'g-ana', 'ana@gmail.com', { setup: 'setup-token' });
    expect(admin.status).toBe(200);
    expect(admin.headers.get('set-cookie')).toMatch(/pa_session=.+; Max-Age=31536000; Path=\/; HttpOnly; Secure; SameSite=Lax/);
    expect((await call(ctx, 'GET', '/api/session', undefined, { cookie: admin.cookie })).json).toMatchObject({ me: { role: 'admin', email: 'ana@gmail.com' } });

    const inv = await call(ctx, 'POST', '/api/admin/invites', { email: 'Bora@gmail.com' }, { cookie: admin.cookie });
    expect(inv.status).toBe(201);
    const token = new URL((inv.json as { url: string }).url).searchParams.get('invite')!;
    expect((await call(ctx, 'GET', `/api/invite/${token}`)).json).toMatchObject({ email: 'bora@gmail.com' });
    expect((await signIn(ctx, 'g-wrong', 'other@gmail.com', { invite: token })).json).toMatchObject({ error: 'invite_email' });
    const bora = await signIn(ctx, 'g-bora', 'b.o.r.a@gmail.com', { invite: token });
    expect(bora.json).toMatchObject({ me: { role: 'member' }, created: true });
    expect((await call(ctx, 'GET', `/api/invite/${token}`)).status).toBe(404);

    // Members can't reach admin routes; logging out ends the session.
    expect((await call(ctx, 'GET', '/api/admin/users', undefined, { cookie: bora.cookie })).status).toBe(403);
    await call(ctx, 'POST', '/api/auth/logout', {}, { cookie: bora.cookie });
    expect((await call(ctx, 'GET', '/api/me', undefined, { cookie: bora.cookie })).status).toBe(401);
  });

  it('allows the development login only when switched on and only from this machine', async () => {
    expect((await call(ctx, 'POST', '/api/auth/dev', { name: 'Dev' }, { peer: '127.0.0.1' })).status).toBe(404);
    const dev = setup({ devLogin: true });
    expect((await call(dev, 'POST', '/api/auth/dev', { name: 'Dev' }, { peer: '172.18.0.2' })).status).toBe(404);
    expect((await call(dev, 'POST', '/api/auth/dev', { name: 'Dev' }, { peer: '127.0.0.1', headers: { 'x-forwarded-for': '1.2.3.4' } })).status).toBe(404);
    const ok = await call(dev, 'POST', '/api/auth/dev', { name: 'Dev' }, { peer: '127.0.0.1' });
    expect(ok.json).toMatchObject({ me: { name: 'Dev', role: 'admin' } });
  });

  it('refuses cross-site writes and non-JSON bodies', async () => {
    const admin = await signIn(ctx, 'g-ana', 'ana@gmail.com', { setup: 'setup-token' });
    const form = await ctx.app.request('/api/searches', { method: 'POST', headers: { cookie: admin.cookie, 'content-type': 'text/plain' }, body: '{}' }, LOCAL);
    expect(form.status).toBe(415);
    const foreign = await call(ctx, 'PATCH', '/api/me', { name: 'X' }, { cookie: admin.cookie, headers: { origin: 'https://evil.example', host: 'app.example' } });
    expect(foreign.status).toBe(403);
    const same = await call(ctx, 'PATCH', '/api/me', { name: 'Ana A.' }, { cookie: admin.cookie, headers: { origin: 'https://app.example', host: 'app.example' } });
    expect(same.json).toMatchObject({ name: 'Ana A.' });
  });
});

describe('using the app', () => {
  let ctx: Ctx;
  let ana: string;
  let bora: string;
  let boraId: number;
  beforeEach(async () => {
    ctx = setup();
    ana = (await signIn(ctx, 'g-ana', 'ana@gmail.com', { setup: 'setup-token' })).cookie;
    const inv = ctx.accounts.createInvite('bora@gmail.com', 1);
    const b = await signIn(ctx, 'g-bora', 'bora@gmail.com', { invite: inv.token });
    bora = b.cookie;
    boraId = (b.json as { me: MeDTO }).me.id;
    ctx.ingest.applyDetail(fromDetail(rawDetail({ id: 101, price: 7000, description: 'Zvati na 0641234567' }))!, 'probe');
    ctx.ingest.applyDetail(fromDetail(rawDetail({ id: 102, price: 12_000, brand: 'Škoda', model: 'Octavia', title: 'Škoda Octavia' }))!, 'probe');
  });

  it('searches, shows a car with its history, and keeps favorites, notes and hiding per person', async () => {
    const f = encodeURIComponent(JSON.stringify(normalizeFilters({ priceTo: 8000 })));
    const r = await call(ctx, 'GET', `/api/listings?f=${f}&sort=price_asc`, undefined, { cookie: ana });
    expect((r.json as SearchResultDTO).items.map((c) => c.id)).toEqual([101]);
    expect((await call(ctx, 'GET', '/api/listings?f=%7Bbroken', undefined, { cookie: ana })).status).toBe(400);

    const detail = (await call(ctx, 'GET', '/api/listings/101', undefined, { cookie: ana })).json as ListingDetailDTO;
    expect(detail).toMatchObject({ id: 101, favorite: false, hidden: false, detailsLoaded: true, paUrl: expect.stringContaining('/auto-oglasi/101/') });
    expect(detail.description).not.toContain('0641234567');
    expect(detail.events.map((e) => e.kind)).toEqual(['posted']);
    expect(detail.specs).toContainEqual(['Emisiona klasa', 'Euro 5']);

    await call(ctx, 'POST', '/api/listings/101/favorite', { on: true }, { cookie: ana });
    await call(ctx, 'PUT', '/api/listings/101/note', { text: '  zvao,\n\n\n\nkaiš menjan ' }, { cookie: ana });
    await call(ctx, 'POST', '/api/listings/102/hide', { on: true }, { cookie: ana });
    const mine = (await call(ctx, 'GET', '/api/listings/101', undefined, { cookie: ana })).json as ListingDetailDTO;
    expect(mine).toMatchObject({ favorite: true, hasNote: true, note: 'zvao,\n\nkaiš menjan' });
    const theirs = (await call(ctx, 'GET', '/api/listings/101', undefined, { cookie: bora })).json as ListingDetailDTO;
    expect(theirs).toMatchObject({ favorite: false, hasNote: false, note: '' });
    expect(((await call(ctx, 'GET', '/api/listings', undefined, { cookie: ana })).json as SearchResultDTO).total).toBe(1);
    expect(((await call(ctx, 'GET', '/api/listings', undefined, { cookie: bora })).json as SearchResultDTO).total).toBe(2);
    expect(((await call(ctx, 'GET', '/api/favorites', undefined, { cookie: ana })).json as unknown[]).length).toBe(1);
    expect(((await call(ctx, 'GET', '/api/hidden', undefined, { cookie: ana })).json as { id: number }[]).map((c) => c.id)).toEqual([102]);
    expect((await call(ctx, 'GET', '/api/listings/999', undefined, { cookie: ana })).status).toBe(404);
  });

  it('keeps comparison order and repeated IDs while skipping invalid and missing listings', async () => {
    const result = await call(ctx, 'GET', '/api/compare?ids=102,abc,999,101,102', undefined, { cookie: ana });
    expect(result.json).toMatchObject([{ id: 102 }, { id: 101 }, { id: 102 }]);
  });

  it('opens a repost from the original link with the full history and personal note', async () => {
    await call(ctx, 'PUT', '/api/listings/101/note', { text: 'pozvati' }, { cookie: ana });
    ctx.now.t += DAY;
    const original = ctx.ingest.markRemoved(101)!;
    ctx.now.t += DAY;
    const repost = rawDetail({ id: 103, chassisNumber: original.vin, price: 6500, publishDate: '2026-11-30 12:00:00' });
    ctx.ingest.applyDetail(fromDetail(repost)!, 'probe');

    const result = await call(ctx, 'GET', '/api/listings/101', undefined, { cookie: ana });
    expect(result.json).toMatchObject({
      id: 103,
      vehicleId: 101,
      note: 'pozvati',
      previous: [{ id: 101, status: 'removed' }],
      events: [
        { listingId: 101, kind: 'posted' },
        { listingId: 101, kind: 'removed' },
        { listingId: 103, kind: 'posted' },
        { listingId: 103, kind: 'reposted', oldValue: 7000, newValue: 6500 },
      ],
    });
  });

  it('pages through search and feed results without changing the total', async () => {
    await call(ctx, 'POST', '/api/searches', { filters: {} }, { cookie: ana });
    for (const path of ['/api/listings', '/api/feed']) {
      const page = async (offset: number) => (await call(ctx, 'GET', `${path}?offset=${offset}&limit=1`, undefined, { cookie: ana })).json;
      expect(await page(-1)).toMatchObject({ total: 2, items: [{ id: 102 }] });
      expect(await page(1)).toMatchObject({ total: 2, items: [{ id: 101 }] });
      expect(await page(2)).toMatchObject({ total: 2, items: [] });
    }
  });

  it('edits a saved search; after new filters only cars that appear from then on alert', async () => {
    const s = (await call(ctx, 'POST', '/api/searches', { filters: { cars: [{ brand: 'Opel' }] } }, { cookie: ana })).json as SavedSearchDTO;
    const news = () => ctx.store.all<{ listing_id: number }>("SELECT listing_id FROM notifications WHERE kind = 'new' ORDER BY id").map((n) => n.listing_id);
    ctx.now.t += 60_000;
    // A rename or alerts toggle keeps the cutoff; new filters move it to the edit.
    const edited = await call(ctx, 'PATCH', `/api/searches/${s.id}`, { filters: { priceTo: 8000 }, sort: 'price_asc' }, { cookie: ana });
    // The automatic name follows the new filters...
    expect(edited.json).toMatchObject({ name: 'do 8.000 €', sort: 'price_asc', matches: 1, filters: { priceTo: 8000, cars: [] } });
    // Car 101 was already there before the edit: seeing it again isn't news.
    ctx.ingest.applyDetail(fromDetail(rawDetail({ id: 101, price: 7000 }))!, 'details');
    expect(news()).toEqual([]);
    ctx.ingest.applyDetail(fromDetail(rawDetail({ id: 103, price: 6500 }))!, 'probe');
    expect(news()).toEqual([103]);
    // ...but a name the user picked stays.
    await call(ctx, 'PATCH', `/api/searches/${s.id}`, { name: 'Jeftini' }, { cookie: ana });
    const renamed = await call(ctx, 'PATCH', `/api/searches/${s.id}`, { filters: { priceTo: 6000 } }, { cookie: ana });
    expect(renamed.json).toMatchObject({ name: 'Jeftini', filters: { priceTo: 6000 } });
  });

  it('builds the feed from saved searches: each car once, newest first, without left-out searches, with an unread count', async () => {
    const get = async () => (await call(ctx, 'GET', '/api/feed', undefined, { cookie: ana })).json as FeedDTO;
    const unseen = async () => ((await call(ctx, 'GET', '/api/feed/count', undefined, { cookie: ana })).json as { unseen: number }).unseen;
    expect(await get()).toMatchObject({ items: [], total: 0, included: 0, searchCount: 0, seenAt: null });

    const save = async (name: string, filters: object) => ((await call(ctx, 'POST', '/api/searches', { name, filters }, { cookie: ana })).json as SavedSearchDTO).id;
    const cheap = await save('Jeftini', { priceTo: 8000 });
    await save('Škode', { cars: [{ brand: 'Škoda' }] });
    const any = await save('Sve do 20k', { priceTo: 20_000 });
    const first = await get();
    expect(first.items.map((c) => [c.id, c.searches])).toEqual([
      [102, ['Škode', 'Sve do 20k']],
      [101, ['Jeftini', 'Sve do 20k']],
    ]);
    expect(first).toMatchObject({ total: 2, included: 3, searchCount: 3 });
    expect(await unseen()).toBe(2);

    ctx.now.t += 60_000;
    await call(ctx, 'POST', '/api/feed/seen', {}, { cookie: ana });
    expect(await unseen()).toBe(0);
    ctx.now.t += 4 * 60_000;
    ctx.ingest.applyDetail(fromDetail(rawDetail({ id: 103, price: 5000, publishDate: '2026-11-28 12:05:00' }))!, 'probe');
    expect(await unseen()).toBe(1);
    expect((await get()).items[0]).toMatchObject({ id: 103, searches: ['Jeftini', 'Sve do 20k'] });
    // Found late (published before the visit, first seen after it): still news.
    ctx.ingest.applyDetail(fromDetail(rawDetail({ id: 104, price: 5500, publishDate: '2026-11-28 12:00:30' }))!, 'probe');
    expect(await unseen()).toBe(2);
    expect((await get()).items.map((c) => c.id)).toEqual([103, 104, 102, 101]);

    // Left out of the feed: its cars only stay when another search still has them.
    await call(ctx, 'PATCH', `/api/searches/${cheap}`, { inFeed: false }, { cookie: ana });
    await call(ctx, 'PATCH', `/api/searches/${any}`, { inFeed: false }, { cookie: ana });
    expect((await get()).items.map((c) => c.id)).toEqual([102]);
    const searches = (await call(ctx, 'GET', '/api/searches', undefined, { cookie: ana })).json as SavedSearchDTO[];
    expect(Object.fromEntries(searches.map((s) => [s.name, s.inFeed]))).toEqual({ Jeftini: false, Škode: true, 'Sve do 20k': false });
    // Bora has no searches; the feed has no time limit, only cars still for sale.
    expect((await call(ctx, 'GET', '/api/feed', undefined, { cookie: bora })).json).toMatchObject({ items: [], searchCount: 0 });
    ctx.now.t += 60 * DAY;
    expect((await get()).items.map((c) => c.id)).toEqual([102]);
    ctx.ingest.markRemoved(102);
    expect((await get()).items).toEqual([]);
  });

  it('saves searches with alerts and shares cars and searches with friends', async () => {
    const created = await call(ctx, 'POST', '/api/searches', { filters: { cars: [{ brand: 'Škoda' }] } }, { cookie: ana });
    expect(created.status).toBe(201);
    const s = created.json as SavedSearchDTO;
    expect(s).toMatchObject({ name: 'Škoda', alerts: true, matches: 1 });
    expect((await call(ctx, 'POST', '/api/searches', { filters: { fuels: ['Nafta'] } }, { cookie: ana })).status).toBe(400);
    const off = await call(ctx, 'PATCH', `/api/searches/${s.id}`, { alerts: false, name: 'Oktavije' }, { cookie: ana });
    expect(off.json).toMatchObject({ alerts: false, name: 'Oktavije' });
    // Bora can't touch Ana's searches.
    expect((await call(ctx, 'PATCH', `/api/searches/${s.id}`, { alerts: true }, { cookie: bora })).status).toBe(404);

    await call(ctx, 'POST', `/api/searches/${s.id}/share`, { to: boraId, note: 'vidi' }, { cookie: ana });
    await call(ctx, 'POST', '/api/listings/101/share', { to: boraId }, { cookie: ana });
    expect((await call(ctx, 'POST', '/api/listings/101/share', { to: 1 }, { cookie: ana })).status).toBe(404);
    const boraSearches = (await call(ctx, 'GET', '/api/searches', undefined, { cookie: bora })).json as SavedSearchDTO[];
    expect(boraSearches).toMatchObject([{ name: 'Oktavije', alerts: false, sharedBy: 'Test' }]);
    const inbox = (await call(ctx, 'GET', '/api/notifications', undefined, { cookie: bora })).json as { items: NotificationDTO[]; unseen: number };
    expect(inbox.unseen).toBe(2);
    expect(inbox.items.map((n) => n.kind)).toEqual(['share_car', 'share_search']);
    expect(inbox.items[1]).toMatchObject({ note: 'vidi', fromName: 'Test', searchName: 'Oktavije' });
    await call(ctx, 'POST', '/api/notifications/seen', { upTo: inbox.items[0]!.id }, { cookie: bora });
    expect(((await call(ctx, 'GET', '/api/notifications', undefined, { cookie: bora })).json as { unseen: number }).unseen).toBe(0);

    expect((await call(ctx, 'DELETE', `/api/searches/${s.id}`, undefined, { cookie: ana })).status).toBe(200);
    expect(((await call(ctx, 'GET', '/api/searches', undefined, { cookie: ana })).json as unknown[]).length).toBe(0);
  });

  it('updates the profile within limits', async () => {
    expect((await call(ctx, 'PATCH', '/api/me', { homeCity: 'Atlantida' }, { cookie: ana })).status).toBe(400);
    expect((await call(ctx, 'PATCH', '/api/me', { quietStart: 60 }, { cookie: ana })).status).toBe(400);
    const ok = await call(ctx, 'PATCH', '/api/me', { homeCity: 'Niš', quietStart: 1380, quietEnd: 420, alertsPaused: true }, { cookie: ana });
    expect(ok.json).toMatchObject({ homeCity: 'Niš', quietStart: 1380, quietEnd: 420, alertsPaused: true });
  });

  it('emails comments and ideas to the admin, replying to the sender, within limits', async () => {
    expect((await call(ctx, 'POST', '/api/feedback', { text: '   ' }, { cookie: bora })).status).toBe(400);
    expect((await call(ctx, 'POST', '/api/feedback', { text: 'x' })).status).toBe(401);
    expect((await call(ctx, 'POST', '/api/feedback', { text: 'Dodajte filter za boju.\n\nHvala!' }, { cookie: bora })).json).toEqual({ ok: true });
    const e = ctx.store.get<{ kind: string; to_addr: string; reply_to: string; subject: string; text: string }>('SELECT kind, to_addr, reply_to, subject, text FROM emails')!;
    expect(e).toMatchObject({ kind: 'feedback', to_addr: 'ana@gmail.com', reply_to: 'bora@gmail.com', subject: '💬 Test: Dodajte filter za boju.' });
    expect(e.text).toContain('Dodajte filter za boju.\n\nHvala!');
    for (let i = 0; i < 4; i++) await call(ctx, 'POST', '/api/feedback', { text: `ideja ${i}` }, { cookie: bora });
    expect((await call(ctx, 'POST', '/api/feedback', { text: 'još jedna' }, { cookie: bora })).status).toBe(429);
    expect((await call(ctx, 'POST', '/api/feedback', { text: 'od admina' }, { cookie: ana })).status).toBe(200);
  });

  it('lets the admin remove people, which signs them out; the market answers for a set of filters', async () => {
    expect((await call(ctx, 'DELETE', '/api/admin/users/1', undefined, { cookie: ana })).status).toBe(404);
    expect((await call(ctx, 'DELETE', `/api/admin/users/${boraId}`, undefined, { cookie: ana })).status).toBe(200);
    expect((await call(ctx, 'GET', '/api/me', undefined, { cookie: bora })).status).toBe(401);
    const f = encodeURIComponent(JSON.stringify({ cars: [{ brand: 'Volkswagen', models: ['Golf 7'] }] }));
    const m = await call(ctx, 'GET', `/api/market?f=${f}`, undefined, { cookie: ana });
    expect(m.json).toMatchObject({ filters: { cars: [{ brand: 'Volkswagen', models: ['Golf 7'] }] }, active: 1 });
    expect((await call(ctx, 'GET', '/api/market?f=%7Bbad', undefined, { cookie: ana })).status).toBe(400);
    expect((await call(ctx, 'GET', `/api/market/drops?f=${f}`, undefined, { cookie: ana })).status).toBe(200);
    const listing = (ctx.store.get<{ id: number }>("SELECT id FROM listings WHERE status = 'active' LIMIT 1"))!.id;
    expect((await call(ctx, 'GET', `/api/listings/${listing}/market?f=${encodeURIComponent(JSON.stringify({ gearbox: 'automatic' }))}`, undefined, { cookie: ana })).json).toEqual({ market: null });
    expect((await call(ctx, 'GET', `/api/listings/${listing}/market?f=%7Bbad`, undefined, { cookie: ana })).status).toBe(400);
    expect((await call(ctx, 'GET', '/api/listings/999999/market', undefined, { cookie: ana })).status).toBe(404);
    expect((await call(ctx, 'GET', '/api/admin/collector', undefined, { cookie: ana })).json).toMatchObject({ enabled: false, counts: { active: 2 } });
    expect((await call(ctx, 'GET', '/api/admin/telemetry?days=7', undefined, { cookie: ana })).json).toMatchObject({ bucketMs: 3_600_000, totals: { requests: 0 }, events: [] });
    expect((await call(ctx, 'GET', '/api/admin/telemetry?days=3', undefined, { cookie: ana })).status).toBe(400);
  });

  it('pauses alerts from the email link without signing in', async () => {
    const good = `/api/unsubscribe?u=${boraId}&t=${unsubscribeToken('secret', boraId)}`;
    expect((await call(ctx, 'GET', `/api/unsubscribe?u=${boraId}&t=forged`)).status).toBe(404);
    expect((await call(ctx, 'GET', good)).text).toContain('Pauziraj');
    const res = await ctx.app.request(good, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' }, LOCAL);
    expect(res.status).toBe(200);
    expect(ctx.store.get('SELECT alerts_paused FROM users WHERE id = ?', boraId)).toEqual({ alerts_paused: 1 });
  });

  it('rate-limits writes per client, behind the proxy too', async () => {
    let status = 0;
    for (let i = 0; i < 130 && status !== 429; i++) status = (await call(ctx, 'POST', '/api/listings/101/hide', { on: false }, { cookie: ana, peer: '198.51.100.1' })).status;
    expect(status).toBe(429);
    const proxied = await call(ctx, 'POST', '/api/listings/101/hide', { on: false }, { cookie: ana, peer: '172.18.0.3', headers: { 'x-forwarded-for': '198.51.100.1, 192.0.2.44' } });
    expect(proxied.status).toBe(200);
    expect((await call(ctx, 'GET', '/api/listings', undefined, { cookie: ana, peer: '198.51.100.1' })).status).toBe(200);
  });

  it('refuses huge bodies and answers unknown API paths with JSON', async () => {
    expect((await call(ctx, 'PUT', '/api/listings/101/note', { text: 'x'.repeat(40_000) }, { cookie: ana })).status).toBe(413);
    const nope = await call(ctx, 'GET', '/api/nope', undefined, { cookie: ana });
    expect(nope.status).toBe(404);
    expect(nope.json).toMatchObject({ error: 'not_found' });
  });
});

describe('client address', () => {
  it('trusts X-Forwarded-For only from a private peer, and only its rightmost entry', () => {
    expect(clientAddress('172.18.0.2', '1.2.3.4, 5.6.7.8', true)).toBe('5.6.7.8');
    expect(clientAddress('::ffff:172.20.0.5', '1.2.3.4', true)).toBe('1.2.3.4');
    expect(clientAddress('203.0.113.9', '1.2.3.4', true)).toBe('203.0.113.9');
    expect(clientAddress('172.18.0.2', '1.2.3.4, not-an-ip', true)).toBe('172.18.0.2');
    expect(clientAddress('172.18.0.2', '1.2.3.4', false)).toBe('172.18.0.2');
    expect(clientAddress(undefined, '1.2.3.4', true)).toBe('local');
  });
});

describe('web app serving', () => {
  let root: string;
  let web: Ctx;
  const bigScript = 'console.log("hello");\n'.repeat(500);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pa-web-'));
    const dist = join(root, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>PolovnijiAutomobili</title><div id="root"></div>');
    writeFileSync(join(dist, 'assets', 'app-abc123.js'), bigScript);
    writeFileSync(join(dist, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
    writeFileSync(join(root, 'secret.txt'), 'top secret');
    web = setup({ staticDir: dist });
  });
  afterEach(() => {
    web.hub.close();
    web.store.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('serves the app with the right caching, and routes unknown paths to it', async () => {
    const index = await web.app.request('/');
    expect(await index.text()).toContain('<title>PolovnijiAutomobili</title>');
    expect(index.headers.get('cache-control')).toBe('no-cache');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(index.headers.get(name)).toBe(value);
    for (const path of ['/oglas/123', '/alarmi/pretrage', '/some/deep/link']) {
      const res = await web.app.request(path);
      expect(await res.text()).toContain('id="root"');
      expect(res.headers.get('cache-control')).toBe('no-cache');
    }
    expect((await web.app.request('/assets/app-abc123.js')).headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await web.app.request('/robots.txt')).headers.get('cache-control')).toBe('no-cache');
    const api404 = await web.app.request('/api/nothing-here');
    expect(api404.status).toBe(404);
    expect(api404.headers.get('content-type')).toContain('application/json');
  });

  it('compresses assets and blocks path traversal', async () => {
    const res = await web.app.request('/assets/app-abc123.js', { headers: { 'accept-encoding': 'gzip' } });
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(new Uint8Array(await res.arrayBuffer()).length).toBeLessThan(bigScript.length / 4);
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt']) {
      expect(await (await web.app.request(path)).text()).not.toContain('top secret');
    }
  });
});

describe('live stream', () => {
  it('says hello to anyone, adds the inbox count for a signed-in user, and is never compressed', async () => {
    const ctx = setup();
    const ana = (await signIn(ctx, 'g-ana', 'ana@gmail.com', { setup: 'setup-token' })).cookie;
    const server = serve({ fetch: ctx.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    const { port } = server.address() as AddressInfo;
    const ctrl = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: ctrl.signal, headers: { 'accept-encoding': 'gzip', cookie: ana } });
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      expect(res.headers.get('content-encoding')).toBeNull();
      const reader = res.body!.getReader();
      let text = '';
      while (!text.includes('"inbox"')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        text += new TextDecoder().decode(value);
      }
      const msgs = text
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => JSON.parse(l.slice(6)) as StreamMessage);
      expect(msgs[0]).toMatchObject({ type: 'hello', version: 'dev', collectorPaused: false });
      expect(msgs[1]).toEqual({ type: 'inbox', unseen: 0 });
    } finally {
      ctrl.abort();
      ctx.hub.close();
      server.close();
    }
  });
});

describe('database', () => {
  it('refuses to open a database from a newer version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-db-'));
    const file = join(dir, 'x.db');
    try {
      new Store(file).close();
      const raw = new Store(file);
      raw.db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
      raw.close();
      expect(() => new Store(file)).toThrow(/newer version/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the newest two pre-migration snapshots and clears old daily copies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-bak-'));
    const store = new Store(':memory:');
    try {
      writeFileSync(join(dir, 'polovnijiautomobili-2026-11-28T18-00-00-000Z-boot.db'), 'old');
      for (let i = 0; i < 3; i++) backupBeforeMigration(store, dir, 1 + i, 2 + i, new Date(T0 + i * 1000));
      expect(removeDailyBackups(dir)).toBe(1);
      expect(readdirSync(dir).sort()).toEqual([expect.stringMatching(/^premigration-v2-to-v3-/), expect.stringMatching(/^premigration-v3-to-v4-/)]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
