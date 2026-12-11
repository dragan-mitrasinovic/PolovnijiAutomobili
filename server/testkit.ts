// Test helpers: PA-shaped raw listings (made up, no real people) and an in-memory app.
import type { Raw } from './collector/pa';

export const T0 = Date.UTC(2026, 10, 28, 11, 0); // 12:00 in Belgrade

let nextId = 31_000_000;
export const newId = () => ++nextId;

/** A search result item as PA returns it. */
export function rawSummary(o: Raw = {}): Raw {
  return {
    id: String(o.id ?? newId()),
    year: 2015,
    chassis: 'Hečbek',
    engineVolume: 1598,
    fuel: 'Dizel',
    mileage: 180_000,
    gearBox: 'Manuelni 5 brzina',
    doors: '4/5 vrata',
    seats: '5 sedišta',
    owner: 1234,
    title: 'Volkswagen Golf 7 1.6 TDI',
    updatedAt: '2026-11-28 12:00:00',
    price: 9000,
    status: 'active',
    imagesNumber: 12,
    imageMain: 'https://cdn.polovniautomobili.com/user-images/thumbs/3100/31000001/abcdef123456-370x278.jpg',
    tags: [],
    featuredSearch: true,
    searchLiftedAt: '2026-11-28 12:00:00',
    brand: 'Volkswagen',
    model: 'Golf 7',
    priceCurrency: '€',
    power: 77,
    horsePower: 105,
    city: 'Novi Sad',
    category: 'car',
    ...o,
  };
}

/** A listing's detail page as PA returns it (with the owner block the app must drop). */
export function rawDetail(o: Raw = {}): Raw {
  const id = Number(o.id ?? newId());
  return {
    id,
    model: 'Golf 7',
    mark: '1.6 TDI',
    chassis: 'Hečbek',
    // Unique per car (the same VIN on two listings means one car posted twice).
    chassisNumber: `WVWZZZAUZFW${String(id).padStart(6, '0').slice(-6)}`,
    engineVolume: 1598,
    fuel: 'Dizel',
    power: 77,
    mileage: 180_000,
    emissionClass: 'Euro 5',
    drive: 'Prednji',
    gearBox: 'Manuelni 5 brzina',
    doors: '4/5 vrata',
    seats: '5 sedišta',
    wheelSide: 'Levi volan',
    airCondition: 'Automatska klima',
    condition: ['Servisna knjiga', 'Garažiran'],
    owner: { id: 1234, roles: ['ROLE_USER'], city: 'Novi Sad', profilePhoto: 'x' },
    title: 'Volkswagen Golf 7 1.6 TDI',
    publishDate: '2026-11-28 12:00:00',
    renewDate: '2026-11-28 12:00:00',
    status: 'active',
    year: 2015,
    price: 9000,
    priceCurrency: '€',
    brand: 'Volkswagen',
    color: 'Siva',
    registration: '05.2027.',
    damaged: 'Nije oštećen',
    origin: 'Domaće tablice',
    horsePower: 105,
    description: 'Odlično stanje, servisna knjiga. Pozovite 064 123 4567.',
    images: [
      { id: 2, fileName: 'https://cdn.polovniautomobili.com/user-images/thumbs/3100/31000001/bbbbbb.jpg', extension: 'jpg', ordering: 2 },
      { id: 1, fileName: 'https://cdn.polovniautomobili.com/user-images/thumbs/3100/31000001/aaaaaa.jpg', extension: 'jpg', ordering: 1 },
    ],
    equipment: ['Panorama krov', 'Navigacija'],
    safety: ['ABS'],
    features: [{ status: 'active', feature: { name: 'search' } }],
    ...o,
  };
}
