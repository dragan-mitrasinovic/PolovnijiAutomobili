import citiesData from './cities.json';
import { fold } from './text';

// Snapshot of PA's api/v1/cities/major.
const CITIES = citiesData as [name: string, lat: number, lon: number][];

export interface City {
  name: string;
  lat: number;
  lon: number;
}

const byKey = new Map<string, City>(CITIES.map(([name, lat, lon]) => [fold(name), { name, lat, lon }]));

export const CITY_NAMES: readonly string[] = CITIES.map(([name]) => name).sort((a, b) => a.localeCompare(b, 'sr-Latn'));

export function cityCoords(name: string | null | undefined): City | null {
  if (!name) return null;
  const key = fold(name);
  return byKey.get(key) ?? byKey.get(fold(key.replace(/\(.*\)/, ''))) ?? byKey.get(fold(key.split(/[,-]/)[0] ?? '')) ?? null;
}

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}
