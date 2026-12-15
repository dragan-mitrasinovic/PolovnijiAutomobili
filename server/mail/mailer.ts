import { createHmac } from 'node:crypto';
import { DAY, HOUR, MINUTE, inQuietHours } from '../../shared/time';
import type { InviteMailStatus, NotificationKind } from '../../shared/types';
import type { Store } from '../db';
import { type Mail, type MailItem, adminMail, alertMail, feedbackMail, inviteMail } from './templates';

export const MIN_GAP = 15 * MINUTE;
// Older alerts stay in the app but don't go out by email.
export const MAX_AGE = DAY;
const MAX_ITEMS = 40;

export interface SendResult {
  ok: boolean;
  status: number | null;
  name?: string;
  message?: string;
}

export interface OutgoingEmail extends Mail {
  from: string;
  to: string;
  idempotencyKey: string;
  headers?: Record<string, string>;
  replyTo?: string;
}

export type SendFn = (apiKey: string, email: OutgoingEmail) => Promise<SendResult>;

export const resendSend: SendFn = async (apiKey, e) => {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': e.idempotencyKey },
      body: JSON.stringify({ from: e.from, to: [e.to], subject: e.subject, html: e.html, text: e.text, headers: e.headers, reply_to: e.replyTo }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) {
      await res.body?.cancel();
      return { ok: true, status: res.status };
    }
    const body = (await res.json().catch(() => ({}))) as { name?: string; message?: string };
    return { ok: false, status: res.status, name: body.name, message: body.message };
  } catch (err) {
    return { ok: false, status: null, message: err instanceof Error ? err.message : String(err) };
  }
};

export interface MailerConfig {
  apiKey: string | null;
  from: string;
  publicUrl: string;
}

interface QueuedEmail extends Mail {
  id: number;
  user_id: number | null;
  kind: string;
  to_addr: string;
  reply_to: string | null;
  idem_key: string;
  attempts: number;
  created_at: number;
}

interface PendingAlert {
  id: number;
  kind: NotificationKind;
  listing_id: number | null;
  old_value: number | null;
  new_value: number | null;
  note: string | null;
  from_name: string | null;
  search_name: string | null;
  l_title: string | null;
  l_price: number | null;
  l_currency: string | null;
  l_year: number | null;
  l_mileage: number | null;
  l_fuel: string | null;
  l_power_hp: number | null;
  l_city: string | null;
  l_image: string | null;
  l_since: number | null;
}

interface UserRow {
  id: number;
  email: string;
  name: string;
  quiet_start: number | null;
  quiet_end: number | null;
  alerts_paused: number;
  last_email_at: number | null;
}

function toMailItem(alert: PendingAlert): MailItem {
  let listing: MailItem['listing'] = null;
  if (alert.listing_id !== null && alert.l_title !== null) {
    listing = {
      id: alert.listing_id,
      title: alert.l_title,
      price: alert.kind === 'fav_removed' ? alert.old_value : alert.l_price,
      currency: alert.l_currency ?? '€',
      year: alert.l_year,
      mileage: alert.l_mileage,
      fuel: alert.l_fuel,
      powerHp: alert.l_power_hp,
      city: alert.l_city,
      image: alert.l_image,
      vehicleSince: alert.l_since,
    };
  }
  return {
    kind: alert.kind,
    listing,
    searchName: alert.search_name,
    oldValue: alert.old_value,
    newValue: alert.new_value,
    fromName: alert.from_name,
    note: alert.note,
  };
}

export function unsubscribeToken(secret: string, userId: number): string {
  return createHmac('sha256', secret).update(`unsubscribe:${userId}`).digest('base64url').slice(0, 32);
}

const inviteKey = (id: number) => `invite:${id}`;

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export class Mailer {
  private timer: ReturnType<typeof setInterval> | null = null;
  private kickTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;

  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly config: MailerConfig,
    private readonly secret: string,
    private readonly send: SendFn = resendSend,
    private readonly log: (...args: unknown[]) => void = console.log,
  ) {}

  get configured(): boolean {
    return this.config.apiKey !== null;
  }

  get pausedUntil(): number | null {
    const until = this.store.kvGet<number>('mail.pausedUntil');
    return until !== null && until > this.clock() ? until : null;
  }

  status() {
    const since = this.clock() - DAY;
    return {
      configured: this.configured,
      pausedUntil: this.pausedUntil,
      sentToday: this.store.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE status = 'sent' AND sent_at >= ?", since)!.n,
      lastError: this.store.kvGet<string>('mail.lastError'),
    };
  }

  unsubscribeUrl(userId: number): string {
    return `${this.config.publicUrl}/api/unsubscribe?u=${userId}&t=${unsubscribeToken(this.secret, userId)}`;
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), MINUTE);
    this.timer.unref();
    this.kick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.kickTimer) clearTimeout(this.kickTimer);
  }

  // Batch a burst of alerts into one email.
  kick(): void {
    if (this.kickTimer) return;
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      void this.tick();
    }, 5000);
    this.kickTimer.unref();
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.compose();
      await this.sendDue();
    } catch (err) {
      this.log('mailer failed', err);
    } finally {
      this.busy = false;
    }
  }

  enqueue(kind: string, userId: number | null, to: string, mail: Mail, key: string, replyTo: string | null = null): void {
    const now = this.clock();
    this.store.run(
      `INSERT OR IGNORE INTO emails (user_id, kind, to_addr, subject, html, text, idem_key, next_attempt_at, created_at, reply_to)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId,
      kind,
      to,
      mail.subject,
      mail.html,
      mail.text,
      key,
      now,
      now,
      replyTo,
    );
    this.kick();
  }

  private admins() {
    return this.store.all<{ id: number; email: string }>("SELECT id, email FROM users WHERE role = 'admin' AND removed_at IS NULL");
  }

  notifyAdmins(subject: string, body: string, key: string): void {
    for (const admin of this.admins()) {
      this.enqueue('admin', admin.id, admin.email, adminMail(subject, body, this.config.publicUrl), `${key}:${admin.id}`);
    }
  }

  sendFeedback(from: { id: number; name: string; email: string }, text: string, version: string): void {
    const now = this.clock();
    const mail = feedbackMail({ name: from.name, email: from.email, text, version, at: now });
    for (const admin of this.admins()) {
      this.enqueue('feedback', admin.id, admin.email, mail, `feedback:${from.id}:${now}:${admin.id}`, from.email);
    }
  }

  // Invitations bypass alert batching and quiet hours.
  sendInvite(inv: { id: number; email: string; url: string; expiresAt: number }, inviter: string): boolean {
    if (!this.configured) return false;
    const mail = inviteMail({ inviter, email: inv.email, url: inv.url, expiresAt: inv.expiresAt, publicUrl: this.config.publicUrl });
    this.enqueue('invite', null, inv.email, mail, inviteKey(inv.id));
    return true;
  }

  cancelInvite(id: number): void {
    this.store.run("UPDATE emails SET status = 'cancelled' WHERE idem_key = ? AND status = 'pending'", inviteKey(id));
  }

  inviteMailStatus(id: number): InviteMailStatus | null {
    const status = this.store.get<{ status: string }>('SELECT status FROM emails WHERE idem_key = ?', inviteKey(id))?.status;
    return status === 'pending' || status === 'sent' || status === 'failed' ? status : null;
  }

  compose(): void {
    const now = this.clock();
    this.store.run('UPDATE notifications SET email_skip = 1 WHERE email_id IS NULL AND email_skip = 0 AND created_at < ?', now - MAX_AGE);
    if (!this.configured || this.pausedUntil !== null) return;
    const users = this.store.all<UserRow>(
      `SELECT DISTINCT u.id, u.email, u.name, u.quiet_start, u.quiet_end, u.alerts_paused, u.last_email_at
       FROM notifications n JOIN users u ON u.id = n.user_id
       WHERE n.email_id IS NULL AND n.email_skip = 0`,
    );
    for (const user of users) {
      if (user.alerts_paused) {
        this.store.run('UPDATE notifications SET email_skip = 1 WHERE user_id = ? AND email_id IS NULL AND email_skip = 0', user.id);
        continue;
      }
      if (inQuietHours(now, user.quiet_start, user.quiet_end)) continue;
      if (user.last_email_at !== null && now - user.last_email_at < MIN_GAP) continue;
      const rows = this.store.all<PendingAlert>(
        `SELECT n.id, n.kind, n.listing_id, n.old_value, n.new_value, n.note,
           fu.name AS from_name, s.name AS search_name,
           l.title AS l_title, l.price AS l_price, l.currency AS l_currency, l.year AS l_year, l.mileage AS l_mileage,
           l.fuel AS l_fuel, l.power_hp AS l_power_hp, l.city AS l_city, l.image AS l_image,
           COALESCE(l.vehicle_since, l.published_at, l.first_seen_at) AS l_since
         FROM notifications n
         LEFT JOIN users fu ON fu.id = n.from_user
         LEFT JOIN saved_searches s ON s.id = n.search_id
         LEFT JOIN listings l ON l.id = n.listing_id
         WHERE n.user_id = ? AND n.email_id IS NULL AND n.email_skip = 0
         ORDER BY n.id LIMIT ?`,
        user.id,
        MAX_ITEMS,
      );
      if (!rows.length) continue;
      const mail = alertMail(user.name, rows.map(toMailItem), {
        publicUrl: this.config.publicUrl,
        unsubscribeUrl: this.unsubscribeUrl(user.id),
        now,
      });
      // Retries must reuse the same email and idempotency key, even after a restart.
      this.store.transaction(() => {
        const { id } = this.store.run(
          `INSERT INTO emails (user_id, kind, to_addr, subject, html, text, idem_key, next_attempt_at, created_at)
           VALUES (?, 'alerts', ?, ?, ?, ?, ?, ?, ?)`,
          user.id,
          user.email,
          mail.subject,
          mail.html,
          mail.text,
          `alerts:${user.id}:${rows[0]!.id}:${rows.at(-1)!.id}`,
          now,
          now,
        );
        this.store.run(
          `UPDATE notifications SET email_id = ? WHERE id IN (${rows.map(() => '?').join(', ')})`,
          id,
          ...rows.map((r) => r.id),
        );
        this.store.run('UPDATE users SET last_email_at = ? WHERE id = ?', now, user.id);
      });
    }
  }

  async sendDue(): Promise<void> {
    const { apiKey, from } = this.config;
    if (apiKey === null || this.pausedUntil !== null) return;
    const due = this.store.all<QueuedEmail>(
      "SELECT * FROM emails WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 20",
      this.clock(),
    );
    for (const email of due) {
      const headers: Record<string, string> = {};
      if (email.kind === 'alerts' && email.user_id !== null) {
        headers['List-Unsubscribe'] = `<${this.unsubscribeUrl(email.user_id)}>`;
        headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
      }
      const result = await this.send(apiKey, {
        from,
        to: email.to_addr,
        subject: email.subject,
        html: email.html,
        text: email.text,
        idempotencyKey: email.idem_key,
        headers,
        ...(email.reply_to ? { replyTo: email.reply_to } : {}),
      });
      const now = this.clock();
      if (result.ok) {
        this.store.run("UPDATE emails SET status = 'sent', sent_at = ?, attempts = attempts + 1, error = NULL WHERE id = ?", now, email.id);
        continue;
      }
      const { status, name, message } = result;
      const error = `${status ?? 'network'} ${name ?? ''} ${message ?? ''}`.trim();
      this.store.kvSet('mail.lastError', error);
      this.log('email failed:', error);
      if (status === 429 && (name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded')) {
        const d = new Date(now);
        const until = name === 'daily_quota_exceeded' ? nextUtcMidnight(now) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
        this.store.kvSet('mail.pausedUntil', until);
        return;
      }
      const permanent = status !== null && status >= 400 && status < 500 && status !== 429;
      const attempts = email.attempts + 1;
      if (permanent || now - email.created_at > DAY) {
        this.store.run("UPDATE emails SET status = 'failed', attempts = ?, error = ? WHERE id = ?", attempts, error, email.id);
      } else {
        const wait = status === 429 ? MINUTE : Math.min(6 * HOUR, MINUTE * 2 ** (attempts - 1));
        this.store.run('UPDATE emails SET attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?', attempts, error, now + wait, email.id);
      }
    }
  }

  prune(): void {
    this.store.run("DELETE FROM emails WHERE status <> 'pending' AND created_at < ? AND id NOT IN (SELECT email_id FROM notifications WHERE email_id IS NOT NULL)", this.clock() - 30 * DAY);
    this.store.run("UPDATE emails SET html = '', text = '' WHERE status <> 'pending' AND created_at < ?", this.clock() - 30 * DAY);
  }
}


