import { plural } from '../../../shared/format';
import { DAY, HOUR, MINUTE, TZ } from '../../../shared/time';

/** "upravo", "pre 5 min", "pre 3 h", "juče", "pre 4 dana", then a date. */
export function ago(at: number | null, now = Date.now()): string {
  if (at === null) return '';
  const d = now - at;
  if (d < MINUTE) return 'upravo';
  if (d < HOUR) return `pre ${Math.floor(d / MINUTE)} min`;
  if (d < DAY) return `pre ${Math.floor(d / HOUR)} h`;
  const days = Math.floor(d / DAY);
  if (days === 1) return 'juče';
  if (days < 60) return `pre ${days} ${plural(days, 'dan', 'dana', 'dana')}`;
  return date(at);
}

const dateFmt = new Intl.DateTimeFormat('sr-Latn-RS', { timeZone: TZ, day: 'numeric', month: 'numeric', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('sr-Latn-RS', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

export const date = (at: number) => dateFmt.format(at);
export const dateTime = (at: number) => dateTimeFmt.format(at);

export function days(ms: number): number {
  return Math.max(0, Math.round(ms / DAY));
}
