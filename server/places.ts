import { cityCoords } from '../shared/geo';
import { fold } from '../shared/text';
import placesData from './places.json';

/** Every populated place in Serbia and Kosovo (GeoNames, CC BY 4.0), keyed by folded name; see scripts/gen-places.mjs. */
const PLACES = placesData as unknown as Record<string, [number, number]>;

/** Neighborhoods and villages GeoNames doesn't list as populated places, mapped to the nearest place it does. */
const ALIASES: Record<string, string> = {
  'petlovo brdo': 'rakovica',
  'bezanijska kosa': 'novi beograd',
  altina: 'zemun',
  blaznava: 'topola',
  ledine: 'novi beograd',
  'zemun polje': 'zemun',
};

/**
 * Coordinates for a listing's place: PA's own city list first, then GeoNames. "Beograd (Zemun)" tries Zemun, then
 * Beograd.
 */
export function placeCoords(name: string | null | undefined): { lat: number; lon: number } | null {
  if (!name) return null;
  const inner = /\(([^)]+)\)/.exec(name)?.[1];
  const outer = name.replace(/\(.*\)/, '').trim();
  for (const candidate of [name, inner, outer]) {
    if (!candidate) continue;
    const major = cityCoords(candidate);
    if (major) return { lat: major.lat, lon: major.lon };
    const key = fold(candidate);
    const p = PLACES[key] ?? PLACES[ALIASES[key] ?? ''];
    if (p) return { lat: p[0], lon: p[1] };
  }
  return null;
}
