import { cityCoords } from '../shared/geo';
import { fold } from '../shared/text';
import placesData from './places.json';

// GeoNames (CC BY 4.0), indexed by folded name. See scripts/gen-places.mjs.
const PLACES: Record<string, number[] | undefined> = placesData;

// Neighborhoods without a separate GeoNames entry use the nearest town.
const ALIASES: Record<string, string> = {
  'petlovo brdo': 'rakovica',
  'bezanijska kosa': 'novi beograd',
  altina: 'zemun',
  blaznava: 'topola',
  ledine: 'novi beograd',
  'zemun polje': 'zemun',
};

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
