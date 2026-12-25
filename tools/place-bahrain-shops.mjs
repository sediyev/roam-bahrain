// Called by tools/build-bahrain-shops.py: finds each shop of an area a front with the game's own code and writes
// <out dir>/<area>-shops.json (js/shop-geodata.js).  usage: node tools/place-bahrain-shops.mjs <area> <places.json> <out dir>
import fs from 'node:fs';
import path from 'node:path';
import { load, shopFronts } from './game-modules.mjs';

const [area, from, dir] = process.argv.slice(2);
await (await load('bahrain-geodata.js')).loadArea(area);
const { shopCell } = await load('shop-signs.js');

const REACH = 25; // farthest front from the recorded point (m)
const places = JSON.parse(fs.readFileSync(from, 'utf8')); // { x, z, kind, arabic, english, confidence }

// Every front there could be: `pick` below zero lets every ground floor that can be let
const { buildingAt, fronts: find } = await shopFronts(), fronts = find(() => -1);

// The nearest pairs first. A place inside a building belongs to that one; inside a mall, a hall or a tower without shop
// fronts it has none on a street.
const pairs = [];
let indoors = 0;
const letTo = new Set([...fronts.values()].map((f) => f.b));
places.forEach((place, i) => {
  const home = buildingAt(place.x, place.z);
  if (home && !letTo.has(home)) return indoors++;
  for (const [key, f] of fronts) {
    const d = Math.hypot(f.x - place.x, f.z - place.z);
    if (d <= REACH && (!home || home === f.b)) pairs.push([d - place.confidence, i, key]);
  }
});
pairs.sort((p, q) => p[0] - q[0]);
const taken = new Map(), housed = new Set();
for (const [, i, key] of pairs) if (!housed.has(i) && !taken.has(key)) { housed.add(i); taken.set(key, i); }

// One entry for every name; its fronts by quarter metres
const names = new Map(), spots = [];
for (const [key, i] of taken) {
  const { kind, arabic, english } = places[i], id = JSON.stringify([arabic, english, kind]);
  if (!names.has(id)) names.set(id, names.size);
  const { x, z } = fronts.get(key);
  spots.push([shopCell(x), shopCell(z), names.get(id)]);
}
spots.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
fs.writeFileSync(path.join(dir, `${area}-shops.json`), `{"names":[
${[...names.keys()].join(',\n')}
],"places":${JSON.stringify(spots.flat())}}
`);
console.log(`[place] ${area}: ${places.length} shops, ${spots.length} on a front (${names.size} names); ${indoors} inside a mall or tower, `
  + `${places.length - indoors - spots.length} without a free front within ${REACH} m; ${fronts.size} possible fronts`);
