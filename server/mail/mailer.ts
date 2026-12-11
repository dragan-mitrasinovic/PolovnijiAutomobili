import { createHmac } from 'node:crypto';
import { DAY, HOUR, MINUTE, inQuietHours } from '../../shared/time';
import type { InviteMailStatus, NotificationKind } from '../../shared/types';
import type { Store } from '../db';
import { type Mail, type MailItem, adminMail, alertMail, feedbackMail, inviteMail } from './templates';

/** At most one alert email per person per this long; everything in between goes into the next one. */
export const MIN_GAP = 15 * MINUTE;
/** Alerts older than this by the time an email could go out are only shown in the app. */
export const MAX_AGE = DAY;
const MAX_ITEMS = 40;

export interface SendResult {
  ok: boolean;
  status: number | null;
  /** Resend's error name, e.g. daily_quota_exceeded. */
  name?: string;
  message?: string;
}

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  headers?: Record<string, string>;
  replyTo?: string;
}

export type SendFn = (apiKey: string, email: OutgoingEmail) => Promise<SendResult>;

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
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

interface PendingRow {
  id: number;
  user_id: number;
  kind: NotificationKind;
  listing_id: number | null;
  search_id: number | null;
  old_value: number | null;
  new_value: number | null;
  note: string | null;
  created_at: number;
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

/** Signs links that pause someone's alerts without signing in (the List-Unsubscribe header and the email footer). */
export function unsubscribeToken(secret: string, userId: number): string {
  return createHmac('sha256', secret).update(`unsubscribe:${userId}`).digest('base64url').slice(0, 32);
}

const inviteKey = (id: number) => `invite:${id}`;

/** Next midnight UTC (Resend's daily quota resets then). */
function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/**
 * The email outbox. Alerts become at most one combined email per person every 15 minutes (held during their quiet
 * hours); each email is stored before it's sent and goes out with a stored idempotency key, retried with backoff, so
 * an outage or the daily quota delays emails but never loses or duplicates them.
 */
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

  /** Something new to send: run soon (a few seconds, so a burst of alerts lands in one email). */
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

  /** Queues an email to someone (admin notices). */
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

  notifyAdmins(subject: string, body: string, key: string): void {
    for (const admin of this.store.all<{ id: number; email: string }>("SELECT id, email FROM users WHERE role = 'admin' AND removed_at IS NULL")) {
      this.enqueue('admin', admin.id, admin.email, adminMail(subject, body, this.config.publicUrl), `${key}:${admin.id}`);
    }
  }

  /** Emails a comment or idea from someone in the app to the admins; replying to it goes to that person. */
  sendFeedback(from: { id: number; name: string; email: string }, text: string, version: string): void {
    const now = this.clock();
    const mail = feedbackMail({ name: from.name, email: from.email, text, version, at: now });
    for (const admin of this.store.all<{ id: number; email: string }>("SELECT id, email FROM users WHERE role = 'admin' AND removed_at IS NULL")) {
      this.enqueue('feedback', admin.id, admin.email, mail, `feedback:${from.id}:${now}:${admin.id}`, from.email);
    }
  }

  /**
   * Emails an invitation to the invited address. It goes out within seconds (not bound to the alert email gap or quiet
   * hours, which belong to people who already use the app). Returns false when email isn't configured.
   */
  sendInvite(inv: { id: number; email: string; url: string; expiresAt: number }, inviter: string): boolean {
    if (!this.configured) return false;
    const mail = inviteMail({ inviter, email: inv.email, url: inv.url, expiresAt: inv.expiresAt, publicUrl: this.config.publicUrl });
    this.enqueue('invite', null, inv.email, mail, inviteKey(inv.id));
    return true;
  }

  /** A revoked invite's email that hasn't gone out yet never will. */
  cancelInvite(id: number): void {
    this.store.run("UPDATE emails SET status = 'cancelled' WHERE idem_key = ? AND status = 'pending'", inviteKey(id));
  }

  inviteMailStatus(id: number): InviteMailStatus | null {
    const status = this.store.get<{ status: string }>('SELECT status FROM emails WHERE idem_key = ?', inviteKey(id))?.status;
    return status === 'pending' || status === 'sent' || status === 'failed' ? status : null;
  }

  /** Turns waiting alerts into emails (one per person), respecting the 15-minute gap, quiet hours and pauses. */
  compose(): void {
    const now = this.clock();
    // Too old to be news by now: shown in the app only.
    this.store.run('UPDATE notifications SET email_skip = 1 WHERE email_id IS NULL AND email_skip = 0 AND created_at < ?', now - MAX_AGE);
    if (!this.configured || this.pausedUntil !== null) return;
    const users = this.store.all<UserRow>(
      `SELECT DISTINCT u.id, u.email, u.name, u.quiet_start, u.quiet_end, u.alerts_paused, u.last_email_at
       FROM notifications n JOIN users u ON u.id = n.user_id
       WHERE n.email_id IS NULL AND n.email_skip = 0`,
    );
    for (const u of users) {
      if (u.alerts_paused) {
        this.store.run('UPDATE notifications SET email_skip = 1 WHERE user_id = ? AND email_id IS NULL AND email_skip = 0', u.id);
        continue;
      }
      if (inQuietHours(now, u.quiet_start, u.quiet_end)) continue;
      if (u.last_email_at !== null && now - u.last_email_at < MIN_GAP) continue;
      const rows = this.store.all<PendingRow>(
        `SELECT n.id, n.user_id, n.kind, n.listing_id, n.search_id, n.old_value, n.new_value, n.note, n.created_at,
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
        u.id,
        MAX_ITEMS,
      );
      if (!rows.length) continue;
      const items: MailItem[] = rows.map((r) => ({
        kind: r.kind,
        listing:
          r.listing_id !== null && r.l_title !== null
            ? {
                id: r.listing_id,
                title: r.l_title,
                price: r.kind === 'fav_removed' ? r.old_value : r.l_price,
                currency: r.l_currency ?? '€',
                year: r.l_year,
                mileage: r.l_mileage,
                fuel: r.l_fuel,
                powerHp: r.l_power_hp,
                city: r.l_city,
                image: r.l_image,
                vehicleSince: r.l_since,
              }
            : null,
        searchName: r.search_name,
        oldValue: r.old_value,
        newValue: r.new_value,
        fromName: r.from_name,
        note: r.note,
      }));
      const mail = alertMail(u.name, items, { publicUrl: this.config.publicUrl, unsubscribeUrl: this.unsubscribeUrl(u.id), now });
      this.store.transaction(() => {
        const { id } = this.store.run(
          `INSERT INTO emails (user_id, kind, to_addr, subject, html, text, idem_key, next_attempt_at, created_at)
           VALUES (?, 'alerts', ?, ?, ?, ?, ?, ?, ?)`,
          u.id,
          u.email,
          mail.subject,
          mail.html,
          mail.text,
          `alerts:${u.id}:${rows[0]!.id}:${rows.at(-1)!.id}`,
          now,
          now,
        );
        this.store.run(
          `UPDATE notifications SET email_id = ? WHERE id IN (${rows.map(() => '?').join(', ')})`,
          id,
          ...rows.map((r) => r.id),
        );
        this.store.run('UPDATE users SET last_email_at = ? WHERE id = ?', now, u.id);
      });
    }
  }

  /** Sends what's due, oldest first. */
  async sendDue(): Promise<void> {
    if (!this.configured || this.pausedUntil !== null) return;
    const due = this.store.all<{ id: number; user_id: number | null; to_addr: string; subject: string; html: string; text: string; idem_key: string; attempts: number; created_at: number; kind: string; reply_to: string | null }>(
      "SELECT * FROM emails WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 20",
      this.clock(),
    );
    for (const e of due) {
      const headers: Record<string, string> = {};
      if (e.kind === 'alerts' && e.user_id !== null) {
        headers['List-Unsubscribe'] = `<${this.unsubscribeUrl(e.user_id)}>`;
        headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
      }
      const r = await this.send(this.config.apiKey!, {
        from: this.config.from,
        to: e.to_addr,
        subject: e.subject,
        html: e.html,
        text: e.text,
        idempotencyKey: e.idem_key,
        headers,
        ...(e.reply_to ? { replyTo: e.reply_to } : {}),
      });
      const now = this.clock();
      if (r.ok) {
        this.store.run("UPDATE emails SET status = 'sent', sent_at = ?, attempts = attempts + 1, error = NULL WHERE id = ?", now, e.id);
        continue;
      }
      const error = `${r.status ?? 'network'} ${r.name ?? ''} ${r.message ?? ''}`.trim();
      this.store.kvSet('mail.lastError', error);
      this.log('email failed:', error);
      if (r.status === 429 && (r.name === 'daily_quota_exceeded' || r.name === 'monthly_quota_exceeded')) {
        const d = new Date(now);
        const until = r.name === 'daily_quota_exceeded' ? nextUtcMidnight(now) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
        this.store.kvSet('mail.pausedUntil', until);
        // Waiting alerts are combined into the first email after the reset.
        return;
      }
      const permanent = r.status !== null && r.status >= 400 && r.status < 500 && r.status !== 429;
      const attempts = e.attempts + 1;
      if (permanent || now - e.created_at > DAY) {
        this.store.run("UPDATE emails SET status = 'failed', attempts = ?, error = ? WHERE id = ?", attempts, error, e.id);
      } else {
        const wait = r.status === 429 ? MINUTE : Math.min(6 * HOUR, MINUTE * 2 ** (attempts - 1));
        this.store.run('UPDATE emails SET attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?', attempts, error, now + wait, e.id);
      }
    }
  }

  /** Deletes old email bodies (30 days) to keep the database small. */
  prune(): void {
    this.store.run("DELETE FROM emails WHERE status <> 'pending' AND created_at < ? AND id NOT IN (SELECT email_id FROM notifications WHERE email_id IS NOT NULL)", this.clock() - 30 * DAY);
    this.store.run("UPDATE emails SET html = '', text = '' WHERE status <> 'pending' AND created_at < ?", this.clock() - 30 * DAY);
  }
}


