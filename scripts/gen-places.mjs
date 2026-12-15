// Builds server/places.json (coordinates of every populated place in Serbia and Kosovo) from GeoNames dumps.
// Data: GeoNames (https://www.geonames.org), CC BY 4.0. Usage:
//   curl -LO https://download.geonames.org/export/dump/RS.zip && unzip RS.zip RS.txt   (same for XK)
//   node scripts/gen-places.mjs RS.txt XK.txt
import { readFileSync, writeFileSync } from 'node:fs';
import { fold } from '../shared/text.ts';

// For duplicate names, prefer administrative centers, then larger populations.
const RANK = { PPLC: 6, PPLA: 5, PPLA2: 4, PPLA3: 3, PPLA4: 2, PPL: 1 };
const coordinate = (value) => Number(Number(value).toFixed(4));
const best = new Map();
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const fields = line.split('\t');
    if (fields[6] !== 'P') continue;
    const candidate = {
      lat: coordinate(fields[4]),
      lon: coordinate(fields[5]),
      rank: RANK[fields[7]] ?? 0,
      population: Number(fields[14]) || 0,
    };
    for (const name of new Set([fields[1], fields[2]])) {
      const key = fold(name);
      const current = best.get(key);
      if (!current || candidate.rank > current.rank || (candidate.rank === current.rank && candidate.population > current.population)) {
        best.set(key, candidate);
      }
    }
  }
}
const out = Object.fromEntries([...best].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [v.lat, v.lon]]));
writeFileSync('server/places.json', JSON.stringify(out));
console.log(`${best.size} places`);
