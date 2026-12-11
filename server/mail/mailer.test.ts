import { beforeEach, describe, expect, it } from 'vitest';
import { HOUR, MINUTE, localToEpoch } from '../../shared/time';
import { Store } from '../db';
import { T0 } from '../testkit';
import { Mailer, type OutgoingEmail, type SendResult } from './mailer';

function setup(opts: { apiKey?: string | null } = {}) {
  const store = new Store(':memory:');
  const now = { t: T0 };
  const sent: OutgoingEmail[] = [];
  let answer: SendResult = { ok: true, status: 200 };
  const mailer = new Mailer(
    store,
    () => now.t,
    { apiKey: opts.apiKey === undefined ? 're_test' : opts.apiKey, from: 'Test <t@example.com>', publicUrl: 'https://app.example' },
    'secret',
    async (_key, e) => {
      sent.push(e);
      return answer;
    },
    () => {},
  );
  store.run("INSERT INTO users (id, email, name, role, created_at) VALUES (1, 'ana@example.com', 'Ana', 'admin', 0)");
  store.run(
    `INSERT INTO listings (id, vehicle_id, brand, model, title, price, year, mileage, fuel, power_hp, city, first_seen_at, last_seen_at, source)
     VALUES (5, 5, 'Volkswagen', 'Golf 7', 'VW Golf 7 1.6 TDI', 8900, 2015, 180000, 'Dizel', 105, 'Novi Sad', 0, 0, 'probe')`,
  );
  let n = 0;
  const notify = (kind = 'new', o: Record<string, number | null> = {}) =>
    store.run(
      'INSERT INTO notifications (user_id, key, kind, listing_id, old_value, new_value, created_at) VALUES (1, ?, ?, 5, ?, ?, ?)',
      `k${++n}`,
      kind,
      o.old ?? null,
      o.new ?? null,
      now.t,
    );
  return { store, now, sent, mailer, notify, setAnswer: (a: SendResult) => (answer = a) };
}

describe('mailer', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('combines everything waiting into one email with direct links and a one-click unsubscribe', async () => {
    t.notify('new');
    t.notify('price', { old: 9500, new: 8900 });
    await t.mailer.tick();
    expect(t.sent).toHaveLength(1);
    const e = t.sent[0]!;
    expect(e.to).toBe('ana@example.com');
    expect(e.subject).toBe('🚗 1 nov oglas · 1 pojeftinjenje');
    expect(e.html).toContain('https://app.example/oglas/5');
    expect(e.html).toContain('https://www.polovniautomobili.com/auto-oglasi/5/vw-golf-7-1-6-tdi');
    expect(e.text).toContain('📉 Pojeftinio: 9.500 € → 8.900 € (-6%)');
    expect(e.headers?.['List-Unsubscribe']).toMatch(/^<https:\/\/app\.example\/api\/unsubscribe\?u=1&t=/);
    expect(t.store.get('SELECT COUNT(*) AS n FROM notifications WHERE email_id IS NULL')).toEqual({ n: 0 });
  });

  it('sends at most one email per 15 minutes; what arrives in between waits for the next', async () => {
    t.notify();
    await t.mailer.tick();
    t.now.t += 5 * MINUTE;
    t.notify('fav_removed', { old: 8900 });
    t.notify('new');
    await t.mailer.tick();
    expect(t.sent).toHaveLength(1);
    t.now.t += 10 * MINUTE;
    await t.mailer.tick();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.subject).toBe('🚗 1 nov oglas · 1 vest o omiljenima');
  });

  it('holds alerts during quiet hours and sends them together when they end', async () => {
    t.store.run('UPDATE users SET quiet_start = ?, quiet_end = ? WHERE id = 1', 23 * 60, 7 * 60);
    t.now.t = localToEpoch(2026, 11, 28, 23, 30);
    t.notify();
    await t.mailer.tick();
    t.now.t = localToEpoch(2026, 11, 29, 3, 0);
    t.notify();
    await t.mailer.tick();
    expect(t.sent).toHaveLength(0);
    t.now.t = localToEpoch(2026, 11, 29, 7, 0);
    await t.mailer.tick();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.subject).toBe('🚗 2 nova oglasa');
  });

  it('never emails people who paused alerts; the alerts stay in the app', async () => {
    t.store.run('UPDATE users SET alerts_paused = 1');
    t.notify();
    await t.mailer.tick();
    expect(t.sent).toHaveLength(0);
    expect(t.store.get('SELECT email_skip FROM notifications')).toEqual({ email_skip: 1 });
  });

  it('pauses on the daily quota until midnight UTC and then sends what waited, once', async () => {
    t.setAnswer({ ok: false, status: 429, name: 'daily_quota_exceeded' });
    t.notify();
    await t.mailer.tick();
    expect(t.mailer.pausedUntil).toBe(Date.UTC(2026, 10, 29));
    t.now.t += 20 * MINUTE;
    t.notify();
    await t.mailer.tick();
    expect(t.sent).toHaveLength(1);
    t.setAnswer({ ok: true, status: 200 });
    t.now.t = Date.UTC(2026, 10, 29, 0, 1);
    await t.mailer.tick();
    expect(t.sent).toHaveLength(3);
    // The same stored email is retried with the same idempotency key; the waiting alert gets its own email.
    expect(t.sent[1]!.idempotencyKey).toBe(t.sent[0]!.idempotencyKey);
    expect(t.sent[2]!.idempotencyKey).not.toBe(t.sent[0]!.idempotencyKey);
  });

  it('retries server errors with backoff and gives up on bad requests', async () => {
    t.setAnswer({ ok: false, status: 500 });
    t.notify();
    await t.mailer.tick();
    await t.mailer.tick();
    expect(t.sent).toHaveLength(1);
    t.now.t += MINUTE;
    await t.mailer.tick();
    expect(t.sent).toHaveLength(2);
    t.setAnswer({ ok: false, status: 422, name: 'validation_error' });
    t.now.t += 2 * MINUTE;
    await t.mailer.tick();
    expect(t.store.get('SELECT status FROM emails')).toEqual({ status: 'failed' });
  });

  it('keeps alerts in the app only when email isn’t configured, and drops stale ones from email later', async () => {
    const u = setup({ apiKey: null });
    u.notify();
    await u.mailer.tick();
    expect(u.sent).toHaveLength(0);
    u.now.t += 25 * HOUR;
    await u.mailer.tick();
    expect(u.store.get('SELECT email_skip FROM notifications')).toEqual({ email_skip: 1 });
  });

  it('sends feedback to the admins at once, with replies going to the sender', async () => {
    t.notify();
    await t.mailer.tick();
    t.mailer.sendFeedback({ id: 2, name: 'Bora <B>', email: 'bora@gmail.com' }, 'Super je!', '1.0.12');
    await t.mailer.tick();
    const e = t.sent.at(-1)!;
    expect(e).toMatchObject({ to: 'ana@example.com', replyTo: 'bora@gmail.com', subject: '💬 Bora <B>: Super je!' });
    expect(e.html).toContain('Bora &lt;B&gt; &lt;bora@gmail.com&gt;');
    expect(e.text).toContain('v1.0.12');
    expect(t.sent[0]!.replyTo).toBeUndefined();
  });

  it('emails an invite at once (even right after an alert email), not once revoked, and not without email', async () => {
    t.notify();
    await t.mailer.tick();
    const inv = { id: 7, email: 'bora@gmail.com', url: 'https://app.example/?invite=tok', expiresAt: localToEpoch(2026, 12, 7, 18, 30) };
    expect(t.mailer.sendInvite(inv, 'Ana & <Co>')).toBe(true);
    expect(t.mailer.inviteMailStatus(7)).toBe('pending');
    await t.mailer.tick();
    const e = t.sent.at(-1)!;
    expect(e.to).toBe('bora@gmail.com');
    expect(e.subject).toBe('🚗 Ana & <Co> te poziva u PolovnijiAutomobili');
    expect(e.html).toContain('href="https://app.example/?invite=tok"');
    expect(e.html).toContain('Ana &amp; &lt;Co&gt;');
    expect(e.text).toContain('Link važi do 7. 12. 2026. u 18:30');
    expect(e.headers?.['List-Unsubscribe']).toBeUndefined();
    expect(t.mailer.inviteMailStatus(7)).toBe('sent');

    t.mailer.sendInvite({ ...inv, id: 8 }, 'Ana');
    t.mailer.cancelInvite(8);
    await t.mailer.tick();
    expect(t.sent).toHaveLength(2);
    expect(t.mailer.inviteMailStatus(8)).toBeNull();

    const u = setup({ apiKey: null });
    expect(u.mailer.sendInvite(inv, 'Ana')).toBe(false);
    expect(u.mailer.inviteMailStatus(7)).toBeNull();
  });
});
