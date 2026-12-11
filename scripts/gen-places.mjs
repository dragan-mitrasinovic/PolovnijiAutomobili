// Builds server/places.json (coordinates of every populated place in Serbia and Kosovo) from GeoNames dumps.
// Data: GeoNames (https://www.geonames.org), CC BY 4.0. Usage:
//   curl -LO https://download.geonames.org/export/dump/RS.zip && unzip RS.zip RS.txt   (same for XK)
//   node scripts/gen-places.mjs RS.txt XK.txt
import { readFileSync, writeFileSync } from 'node:fs';

const fold = (s) => s.toLowerCase().replace(/[đð]/g, 'dj').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim();
// Administrative seats first (a "Rakovica" municipality beats the villages of the same name), then population.
const RANK = { PPLC: 6, PPLA: 5, PPLA2: 4, PPLA3: 3, PPLA4: 2, PPL: 1 };
const best = new Map();
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const f = line.split('\t');
    if (f[6] !== 'P') continue;
    const cand = { lat: +(+f[4]).toFixed(4), lon: +(+f[5]).toFixed(4), rank: RANK[f[7]] ?? 0, pop: Number(f[14]) || 0 };
    for (const name of new Set([f[1], f[2]])) {
      const key = fold(name);
      const cur = best.get(key);
      if (!cur || cand.rank > cur.rank || (cand.rank === cur.rank && cand.pop > cur.pop)) best.set(key, cand);
    }
  }
}
const out = Object.fromEntries([...best].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [v.lat, v.lon]]));
writeFileSync('server/places.json', JSON.stringify(out));
console.log(`${best.size} places`);
