import { fold } from './text';

/** A listing on polovniautomobili.com (PA accepts any slug after the id). */
export function paListingUrl(id: number, title: string): string {
  const slug = fold(title)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `https://www.polovniautomobili.com/auto-oglasi/${id}/${slug || 'oglas'}`;
}

export type PhotoSize = '150x113' | '370x278' | '640x480' | '800x600' | '1920x1080';

/** PA's CDN serves every photo in a few fixed sizes: `name.jpg` → `name-800x600.jpg`. */
export function photoUrl(base: string, size: PhotoSize): string {
  return base.replace(/(?:-\d+x\d+(?:-[a-z]+)?)?(\.\w+)$/, `-${size}$1`);
}

/** Serbian plural: 1 oglas, 2 oglasa, 5 oglasa; 21 oglas, 22 oglasa, 11–14 oglasa. */
export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export const formatInt = (n: number) => n.toLocaleString('sr-Latn-RS');

export function formatPrice(price: number | null, currency = '€'): string {
  return price === null ? 'Po dogovoru' : `${formatInt(price)} ${currency}`;
}

export function formatKm(km: number | null): string | null {
  return km === null ? null : `${formatInt(km)} km`;
}

/** "Manuelni 6 brzina" → "Manuelni 6", "Automatski / poluautomatski" → "Automatik". */
export function shortGearbox(gearbox: string | null): string | null {
  if (!gearbox) return null;
  if (/^automat/i.test(gearbox)) return 'Automatik';
  const m = /^Manuelni (\d)/.exec(gearbox);
  return m ? `Manuelni ${m[1]}` : gearbox;
}

/** "2011 · 185.368 km · Benzin · 105 KS · Novi Sad" */
export function specLine(c: {
  year: number | null;
  mileage: number | null;
  fuel: string | null;
  powerHp: number | null;
  city?: string | null;
}): string {
  return [c.year ? `${c.year}.` : null, formatKm(c.mileage), c.fuel, c.powerHp ? `${c.powerHp} KS` : null, c.city ?? null]
    .filter(Boolean)
    .join(' · ');
}

/** Percent change from `from` to `to`, rounded (negative = cheaper). */
export function percentChange(from: number, to: number): number {
  return Math.round(((to - from) / from) * 100);
}
