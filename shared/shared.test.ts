import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, describeFilters, filterParts, normalizeFilters, phrases, suggestName } from './filters';
import { formatPrice, paListingUrl, photoUrl, plural, shortGearbox } from './format';
import { cityCoords, distanceKm } from './geo';
import { byYear, median, percentileOf, quantile, timeOnMarket, weeklyTrend } from './stats';
import { PHONE_PLACEHOLDER, EMAIL_PLACEHOLDER, cleanBlock, fold, redactContacts } from './text';
import { DAY, HOUR, inQuietHours, localToEpoch, nextLocalTime, parsePaDate, quietEndsAt } from './time';

describe('Belgrade time', () => {
  it('parses PA timestamps as Belgrade wall time, in winter and summer', () => {
    expect(parsePaDate('2026-11-25 12:37:51')).toBe(Date.UTC(2026, 10, 25, 11, 37, 51));
    expect(parsePaDate('2026-07-01 12:00:00')).toBe(Date.UTC(2026, 6, 1, 10, 0, 0));
    expect(parsePaDate('nonsense')).toBeNull();
    expect(parsePaDate(null)).toBeNull();
  });

  it('handles the DST jumps: a skipped time moves forward, a repeated one takes its first occurrence', () => {
    // 2026-03-29 02:30 doesn't exist in Belgrade (02:00 → 03:00).
    expect(localToEpoch(2026, 3, 29, 2, 30)).toBe(Date.UTC(2026, 2, 29, 1, 30));
    // 2026-10-25 02:30 happens twice; the first one is still summer time (UTC+2).
    expect(localToEpoch(2026, 10, 25, 2, 30)).toBe(Date.UTC(2026, 9, 25, 0, 30));
  });

  it('finds the next 03:00 across a DST change', () => {
    const sat = Date.UTC(2026, 2, 28, 12, 0); // Saturday before the spring change
    expect(nextLocalTime(sat, 3)).toBe(Date.UTC(2026, 2, 29, 1, 0)); // 03:00 CEST
    expect(nextLocalTime(Date.UTC(2026, 9, 24, 12), 3)).toBe(Date.UTC(2026, 9, 25, 2, 0)); // 03:00 CET
    const exactly = Date.UTC(2026, 10, 28, 2, 0); // 03:00 CET
    expect(nextLocalTime(exactly, 3)).toBe(exactly + DAY);
  });

  it('knows quiet hours, also when they wrap past midnight', () => {
    const at = (h: number, m = 0) => localToEpoch(2026, 11, 28, h, m);
    const [start, end] = [23 * 60, 7 * 60];
    expect(inQuietHours(at(23, 30), start, end)).toBe(true);
    expect(inQuietHours(at(3), start, end)).toBe(true);
    expect(inQuietHours(at(7), start, end)).toBe(false);
    expect(inQuietHours(at(12), start, end)).toBe(false);
    expect(inQuietHours(at(13), 12 * 60, 14 * 60)).toBe(true);
    expect(inQuietHours(at(3), null, null)).toBe(false);
    expect(inQuietHours(at(3), 60, 60)).toBe(false);
    expect(quietEndsAt(at(3), end)).toBe(at(7));
    expect(quietEndsAt(at(23, 30), end)).toBe(at(7) + DAY);
  });
});

describe('text', () => {
  it('folds Serbian letters (including GeoNames’ Ð) for comparisons', () => {
    expect(fold('  Đurđevo ')).toBe('djurdjevo');
    expect(fold('Ðurđevo')).toBe('djurdjevo');
    expect(fold('Čačak  Šabac Žabalj')).toBe('cacak sabac zabalj');
  });

  it('removes phone numbers and emails from descriptions, but not prices, engines or mileage', () => {
    const text = 'Zvati na 064/123-4567 ili +381 63 12 34 567, mejl prodavac.auto@gmail.com. Cena 4.500 €, 2.0 TDI, 185 000 km, 2011.';
    const out = redactContacts(text);
    expect(out).not.toMatch(/064|123-4567|381|gmail/);
    expect(out.split(PHONE_PLACEHOLDER)).toHaveLength(3);
    expect(out).toContain(EMAIL_PLACEHOLDER);
    expect(out).toContain('Cena 4.500 €, 2.0 TDI, 185 000 km, 2011.');
    expect(redactContacts('fiksni 011 2345678')).toBe(`fiksni ${PHONE_PLACEHOLDER}`);
  });

  it('keeps line breaks in notes but drops control characters', () => {
    expect(cleanBlock('a\r\n\n\n\nb\u0007  c')).toBe('a\n\nb c');
  });
});

describe('filters', () => {
  it('fills defaults and replaces broken input with the defaults', () => {
    expect(normalizeFilters({ priceTo: 5000 })).toEqual({ ...DEFAULT_FILTERS, priceTo: 5000 });
    expect(normalizeFilters({ fuels: ['Nafta'] })).toEqual(DEFAULT_FILTERS);
    expect(normalizeFilters(null)).toEqual(DEFAULT_FILTERS);
  });

  it('splits keywords into folded phrases', () => {
    expect(phrases('Servisna knjiga, garažiran;  "panorama"*, a')).toEqual(['servisna knjiga', 'garaziran', 'panorama']);
  });

  it('describes filters and removes each one on its own', () => {
    const f = normalizeFilters({
      cars: [{ brand: 'Volkswagen', models: ['Golf 7'] }, { brand: 'Škoda' }],
      priceTo: 8000,
      yearFrom: 2014,
      fuels: ['Dizel'],
      gearbox: 'automatic',
      maxDistanceKm: 75,
    });
    expect(describeFilters(f)).toEqual(['Volkswagen Golf 7', 'Škoda', 'do 8.000 €', 'od 2014 god.', 'Dizel', 'Automatik', 'do 75 km od kuće']);
    const parts = filterParts(f);
    const withoutPrice = parts.find((p) => p.label === 'do 8.000 €')!.clear(f);
    expect(withoutPrice.priceTo).toBeNull();
    expect(withoutPrice.yearFrom).toBe(2014);
    expect(parts[1]!.clear(f).cars).toEqual([{ brand: 'Volkswagen', models: ['Golf 7'] }]);
    expect(suggestName(f)).toBe('Volkswagen Golf 7 · Škoda · do 8.000 €');
    expect(suggestName(DEFAULT_FILTERS)).toBe('Svi automobili');
  });
});

describe('formatting', () => {
  it('uses Serbian plurals', () => {
    expect([1, 2, 5, 11, 12, 21, 22, 25, 101, 111].map((n) => plural(n, 'oglas', 'oglasa', 'oglasa+'))).toEqual([
      'oglas',
      'oglasa',
      'oglasa+',
      'oglasa+',
      'oglasa+',
      'oglas',
      'oglasa',
      'oglasa+',
      'oglas',
      'oglasa+',
    ]);
  });

  it('builds CDN photo sizes, also from a dealer’s watermarked thumbnail', () => {
    const base = 'https://cdn.polovniautomobili.com/user-images/thumbs/2874/28743155/aeee1bad7190.jpg';
    expect(photoUrl(base, '800x600')).toBe('https://cdn.polovniautomobili.com/user-images/thumbs/2874/28743155/aeee1bad7190-800x600.jpg');
    expect(photoUrl(base.replace('.jpg', '-370x278-dw.jpg'), '150x113')).toMatch(/aeee1bad7190-150x113\.jpg$/);
  });

  it('formats prices, gearboxes and PA links', () => {
    expect(formatPrice(12490)).toBe('12.490 €');
    expect(formatPrice(null)).toBe('Po dogovoru');
    expect(shortGearbox('Automatski / poluautomatski')).toBe('Automatik');
    expect(shortGearbox('Manuelni 6 brzina')).toBe('Manuelni 6');
    expect(paListingUrl(30311318, 'Volkswagen Golf 6 1.6 TDI (može zamena)')).toBe(
      'https://www.polovniautomobili.com/auto-oglasi/30311318/volkswagen-golf-6-1-6-tdi-moze-zamena',
    );
  });
});

describe('geo', () => {
  it('finds PA’s cities (with accents or without) and measures straight distances', () => {
    expect(cityCoords('Novi Sad')).toMatchObject({ name: 'Novi Sad' });
    expect(cityCoords('cacak')?.name).toBe('Čačak');
    expect(cityCoords('Beograd (Zemun)')?.name).toBe('Beograd');
    expect(cityCoords('Atlantida')).toBeNull();
    const bg = cityCoords('Beograd')!;
    const ns = cityCoords('Novi Sad')!;
    expect(Math.round(distanceKm(bg.lat, bg.lon, ns.lat, ns.lon))).toBeGreaterThan(65);
    expect(Math.round(distanceKm(bg.lat, bg.lon, ns.lat, ns.lon))).toBeLessThan(80);
  });
});

describe('stats', () => {
  it('computes quantiles and medians', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([])).toBeNull();
    expect(percentileOf(5, [1, 5, 9, 10])).toBe(38);
  });

  it('groups prices by year, skipping thin years', () => {
    const pts = [2010, 2010, 2010, 2011, 2011].map((year, i) => ({ year, price: 1000 + i * 100 }));
    expect(byYear(pts)).toEqual([{ year: 2010, median: 1100, p25: 1050, p75: 1150, count: 3 }]);
  });

  it('measures time on market from first publish (across reposts) to removal', () => {
    const now = 100 * DAY;
    const r = timeOnMarket(
      [
        { since: 0, removedAt: 10 * DAY },
        { since: 0, removedAt: 20 * DAY },
        { since: 50 * DAY, removedAt: 80 * DAY },
        { since: 90 * DAY, removedAt: null },
      ],
      now,
    );
    expect(r).toEqual({ sold: 3, medianDays: 20, p25Days: 15, p75Days: 25, activeMedianDays: 10 });
  });

  it('builds weekly snapshots with each car’s price at the time', () => {
    const since = 0;
    const now = 14 * DAY;
    const trend = weeklyTrend(
      [
        { publishedAt: 0, removedAt: null, prices: [{ at: 0, price: 10_000 }, { at: 10 * DAY, price: 9000 }] },
        { publishedAt: 0, removedAt: 3 * DAY, prices: [{ at: 0, price: 5000 }] },
        { publishedAt: 8 * DAY, removedAt: null, prices: [{ at: 8 * DAY, price: 7000 }] },
      ],
      since,
      now,
    );
    expect(trend).toEqual([
      { week: 0, active: 2, medianPrice: 7500 },
      { week: 7 * DAY, active: 1, medianPrice: 10_000 },
      { week: 14 * DAY, active: 2, medianPrice: 8000 },
    ]);
    void HOUR;
  });
});
