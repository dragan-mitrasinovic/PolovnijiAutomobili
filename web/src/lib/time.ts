import { plural } from '../../../shared/format';
import { DAY, HOUR, MINUTE, TZ } from '../../../shared/time';

export function ago(at: number | null, now = Date.now()): string {
  if (at === null) return '';
  const elapsed = now - at;
  if (elapsed < MINUTE) return 'upravo';
  if (elapsed < HOUR) return `pre ${Math.floor(elapsed / MINUTE)} min`;
  if (elapsed < DAY) return `pre ${Math.floor(elapsed / HOUR)} h`;
  const days = Math.floor(elapsed / DAY);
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
