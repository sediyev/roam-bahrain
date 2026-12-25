// The full-detail areas as tools/bahrain_common.py lays them out, and what js/city-config.js says about them
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const common = read('tools/bahrain_common.py'), config = read('js/city-config.js');
const areas = [...common.slice(common.indexOf('ZONES = ['), common.indexOf('COUNTRY = ')).matchAll(/^ {4}\('(\w+)', '([^']+)', \(([\d., ]+)\)\)/gm)]
  .map(([, id, name, bounds]) => ({ id, name, bounds: bounds.split(', ').map(Number) }));
const districts = [...config.matchAll(/\{ id: '(\w+)', name: '([^']+)',(?: arabic: '([^']+)',)? x: (-?\d+), z: (-?\d+), kind: '(\w+)', area: '(\w+)' \}/g)]
  .map(([, id, name, arabic, x, z, kind, area]) => ({ id, name, arabic, x: +x, z: +z, kind, area }));

/** The stretch of border two rectangles [west, south, east, north] have in common, in degrees; -1 if they overlap */
function shared([w, s, e, n], [w2, s2, e2, n2]) {
  const across = Math.min(e, e2) - Math.max(w, w2), up = Math.min(n, n2) - Math.max(s, s2);
  if (across > 0 && up > 0) return -1;
  return (across === 0 && up > 0) || (up === 0 && across > 0) ? Math.max(across, up) : 0;
}

test('the areas never overlap, and those of a town touch along exact borders', () => {
  assert.equal(areas.length, 19);
  assert.equal(new Set(areas.map((a) => a.id)).size, areas.length);
  const next = new Map(areas.map((a) => [a.id, []]));
  for (const a of areas) for (const b of areas) {
    if (a === b) continue;
    const length = shared(a.bounds, b.bounds);
    assert.notEqual(length, -1, `${a.id} overlaps ${b.id}`);
    if (length > 0.0005) next.get(a.id).push(b.id); // (some 50 m)
  }
  // From the centre one gets to all of Manama and Muharraq, and to Marassi, without leaving the areas
  const reached = new Set(['manama']), queue = ['manama'];
  while (queue.length) for (const id of next.get(queue.pop())) if (!reached.has(id)) { reached.add(id); queue.push(id); }
  const pockets = areas.map((a) => a.id).filter((id) => !reached.has(id));
  assert.deepEqual(pockets, ['riffa', 'circuit', 'treeoflife', 'causeway']);
  // Where a road leads across: the causeways and the ring road
  for (const [a, b] of [['manama', 'busaiteen'], ['manama', 'muharraq'], ['juffair', 'arad'], ['busaiteen', 'dair'], ['dair', 'galali'], ['galali', 'marassi'], ['airport', 'amwaj'], ['arad', 'hidd']]) {
    assert.ok(next.get(a).includes(b), `${a} and ${b} do not touch`);
  }
});

test('every area has neighbourhoods of its own, the new ones named in both scripts', () => {
  assert.equal(new Set(districts.map((d) => d.id)).size, districts.length);
  const KX = 99891, KZ = 110790; // m a degree at Bab Al Bahrain
  for (const { id, bounds: [w, s, e, n] } of areas) {
    const own = districts.filter((d) => d.area === id);
    assert.ok(own.length, `${id} has no neighbourhood`);
    for (const d of own) {
      const lon = 50.5756 + d.x / KX, lat = 26.234 - d.z / KZ;
      assert.ok(lon > w - 0.002 && lon < e + 0.002 && lat > s - 0.002 && lat < n + 0.002, `${d.id} is not in ${id}`);
      if (id !== 'manama' && id !== 'marassi') assert.match(d.arabic, /[\u0621-\u064a]/, d.id);
    }
  }
  assert.ok(districts.every((d) => areas.some((a) => a.id === d.area)));
});

test('corrections to the map lie in Bahrain and say what they are', () => {
  const rows = (file) => read(`tools/data/bahrain/${file}`).split('\n').filter((l) => l && !l.startsWith('#')).slice(1);
  for (const row of rows('height-overrides.csv')) {
    const [, lat, lon, height, name] = /^([\d.]+),([\d.]+),([\d.]+),(.+)$/.exec(row);
    assert.ok(+lat > 25.55 && +lat < 26.36 && +lon > 50.3 && +lon < 50.85 && +height > 2 && +height < 260 && name, row);
  }
  for (const row of rows('land-changes.csv')) assert.match(row, /^20\d\d-\d\d,"[^"]+","POLYGON \(\(50\.\d+ 26\.\d+, .+\)\)"$/);
});

test('the sites that models bring their own ground to lie in their area', () => {
  const { features } = JSON.parse(read('tools/data/bahrain/sites.geojson'));
  for (const { properties: { area, name, kind, keep = [] }, geometry } of features) {
    assert.ok(['open', 'bare', 'carried', 'raised'].includes(kind), name);
    const { bounds: [w, s, e, n] } = areas.find((a) => a.id === area);
    const points = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates;
    const inside = points.filter(([lon, lat]) => lon > w && lon < e && lat > s && lat < n).length;
    assert.ok(inside > points.length * 0.7, `${name}: ${inside} of ${points.length} points in ${area}`); // (the airfield's ends are not)
    for (const [lat, lon] of keep) assert.ok(lon > w && lon < e && lat > s && lat < n, `${name} keeps a building elsewhere`);
  }
});
