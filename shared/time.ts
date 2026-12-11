/** Everything calendar-related (schedules, quiet hours, PA timestamps, display) happens in Belgrade time. */
export const TZ = 'Europe/Belgrade';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface LocalParts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

export function localParts(ms: number): LocalParts {
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** How far Belgrade is ahead of UTC at this instant (1 h in winter, 2 h in summer). */
export function offsetMs(ms: number): number {
  const p = localParts(ms);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a Belgrade wall-clock time refers to. A time skipped by the spring DST jump resolves to the hour after;
 * an ambiguous autumn time resolves to its first (summer-time) occurrence.
 */
export function localToEpoch(y: number, m: number, d: number, h = 0, mi = 0, s = 0): number {
  const wall = Date.UTC(y, m - 1, d, h, mi, s);
  for (const off of [2 * HOUR, HOUR]) if (offsetMs(wall - off) === off) return wall - off;
  return wall - HOUR;
}

/** PA timestamps look like "2026-11-25 12:37:51" (Belgrade time). */
export function parsePaDate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value.trim());
  if (!m) return null;
  const t = localToEpoch(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0));
  return Number.isFinite(t) ? t : null;
}

/** "YYYY-MM-DD" of the Belgrade calendar day. */
export function dayKey(ms: number): string {
  const p = localParts(ms);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** Minutes since local midnight. */
export function minuteOfDay(ms: number): number {
  const p = localParts(ms);
  return p.h * 60 + p.mi;
}

/** The next instant (strictly after `now`) the Belgrade clock shows `hour:minute`. */
export function nextLocalTime(now: number, hour: number, minute = 0): number {
  const p = localParts(now);
  for (let add = 0; add < 3; add++) {
    const date = new Date(Date.UTC(p.y, p.m - 1, p.d + add));
    const t = localToEpoch(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute);
    if (t > now) return t;
  }
  return now + DAY;
}

/** Quiet hours as minutes since midnight; start > end wraps past midnight (e.g. 23:00–07:00). Equal means off. */
export function inQuietHours(now: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  const m = minuteOfDay(now);
  return start < end ? m >= start && m < end : m >= start || m < end;
}

/** When the current quiet period ends (only meaningful while `inQuietHours`). */
export function quietEndsAt(now: number, end: number): number {
  return nextLocalTime(now, Math.floor(end / 60), end % 60);
}

export function formatHm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function parseHm(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}
