import assert from 'node:assert/strict';
import test from 'node:test';
import { AREA, GEO, closeArea, enterArea, fetchArea, forgetPlans, isOpen, loadArea, openArea, perArea, withArea } from '../js/bahrain-geodata.js';
import * as city from '../js/city-config.js';
import { ON_GROUND, RAISED, profileOf } from '../js/flyovers.js';
import { pointInPolygon } from '../js/polygon.js';
import { finish } from '../js/slices.js';

// Only one area is loaded at a time: what holds for all of them is looked at in one after the other
const inEveryArea = (name, check) => {
  for (const zone of city.ZONES) test(`${name} (${zone.name})`, async () => {
    await loadArea(zone.id);
    ({ nodes, links, names } = GEO.roadGraph);
    check(zone);
  });
};
test.beforeEach(() => (AREA.id === 'manama' && GEO.blocks ? null : loadArea('manama')));

let { nodes, links, names } = GEO.roadGraph;
const lineOf = ([a, b, , , , , inner]) => {
  const flat = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
  return Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]);
};
/** Every `step` metres along a road link, with the unit direction */
function* along(link, step) {
  const pts = lineOf(link);
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    for (let s = step / 2; s < len; s += step) yield [ax + (bx - ax) * s / len, az + (bz - az) * s / len, (bx - ax) / len, (bz - az) / len];
  }
}

const seen = {}; // in all areas together
/** How high the road runs at (x, z), a place on `link` */
function heightOn(link, x, z) {
  const pts = profileOf(link, nodes);
  if (!pts) return 0;
  let best = Infinity, h = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1))), d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
    if (d < best) { best = d; h = a.h + (b.h - a.h) * t; }
  }
  return h;
}

inEveryArea('every road lies on the ground, between the kerbs, or on its deck', (zone) => {
  let n = 0, wet = 0;
  for (const link of links) {
    for (const [x, z] of along(link, 6)) {
      n++;
      const h = heightOn(link, x, z);
      if (h > ON_GROUND) {
        const deck = RAISED.at(x, z);
        assert.ok(deck !== null && Math.abs(deck - h) < 0.7, `${names[link[2]]} runs ${h.toFixed(1)} m high at ${x}, ${z}, its deck at ${deck}`);
        continue;
      }
      assert.equal(city.blockAt(x, z), null, `${names[link[2]]} runs over a block at ${x}, ${z}`);
      if (city.groundDistance(x, z) < -0.5) wet++;
    }
  }
  seen.road = (seen.road || 0) + n;
  assert.ok(n > 0 && (zone !== city.ZONES.at(-1) || seen.road > 40000), `${seen.road} looked at`);
  assert.ok(wet <= n * 1e-4, `${wet} of ${n} points in the water`);
});

inEveryArea('the kerbs leave the main roads their mapped width', (zone) => {
  let n = 0, tight = 0;
  for (const link of links) {
    if (link[3] < 9 || link[4] === 0) continue;
    for (const [x, z, dx, dz] of along(link, 15)) {
      const off = link[3] / 2 - 0.4, up = heightOn(link, x, z) > ON_GROUND;
      for (const side of [-1, 1]) {
        n++;
        if (up) {
          if (RAISED.at(x - dz * off * side, z + dx * off * side) === null) tight++;
          continue;
        }
        if (city.blockAt(x - dz * off * side, z + dx * off * side)) tight++;
      }
    }
  }
  seen.kerb = (seen.kerb || 0) + n;
  assert.ok(zone !== city.ZONES.at(-1) || seen.kerb > 5000, `${seen.kerb} looked at`);
  assert.ok(tight <= n * 0.01, `${tight} of ${n} kerbs reach into a main road`);
});

inEveryArea('road links refer to real nodes and names, and signals stand on junctions', () => {
  const degree = new Map();
  for (const [a, b, name, width, lanes, dir] of links) {
    assert.ok(a * 2 < nodes.length && b * 2 < nodes.length && a !== b);
    assert.equal(typeof names[name], 'string');
    assert.ok(width >= 3 && width <= 16 && lanes >= 0 && lanes <= 5 && [-1, 0, 1].includes(dir));
    if (lanes === 0) assert.equal(dir, 0, 'only two-way streets are too narrow for traffic');
    for (const k of [a, b]) degree.set(k, (degree.get(k) || 0) + 1);
  }
  const at = new Map();
  for (let i = 0; i < nodes.length; i += 2) at.set(`${nodes[i]},${nodes[i + 1]}`, i / 2);
  for (const [x, z] of GEO.signals) assert.ok(degree.get(at.get(`${x},${z}`)) >= 3, `no junction under the signal at ${x}, ${z}`);
});

inEveryArea('blocks are simple outlines on the ground with their paving inside', () => {
  assert.equal(city.BLOCKS.length, GEO.blocks.length);
  for (const b of city.BLOCKS) {
    assert.ok(b.poly.length >= 3 && b.area > 1);
    assert.ok(['block', 'median', 'park', 'pier'].includes(b.kind));
    for (const ring of b.paving) assert.ok(ring.length >= 3);
  }
  // a block is found from a point inside it
  for (const b of city.BLOCKS.filter((_, i) => i % 7 === 0)) {
    const ring = b.paving[0];
    if (!ring) continue;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 2) % ring.length];
      const x = (p.x + q.x) / 2, z = (p.z + q.z) / 2;
      if (pointInPolygon(b.poly, x, z)) assert.ok(city.blockAt(x, z));
    }
  }
});

inEveryArea('where three areas meet nothing stands in the way between the other two', (zone) => {
  const sides = city.touching(zone), inland = (x, z) => [1, 6].every((r) => [[-r, -r], [r, -r], [-r, r], [r, r]].every(([dx, dz]) => city.groundDistance(x + dx, z + dz) > 0)); // (no creek along it)
  for (const a of sides) for (const b of sides) {
    const seam = a.zone !== b.zone && city.touching(a.zone).find((s) => s.zone === b.zone);
    if (!seam) continue;
    // From their common corner into them, along the border they have with each other
    const out = seam.axis === 'x' ? 'Z' : 'X', from = Math.abs(seam.from - zone[`max${out}`]) < 1 ? 1 : -1, corner = from > 0 ? seam.from : seam.to;
    for (let m = 0; m < 60; m += 0.5) {
      const [x, z] = seam.axis === 'x' ? [seam.at, corner + from * m] : [corner + from * m, seam.at];
      if (inland(x, z)) assert.ok(!city.clampToGround(x, z, 1.5).moved, `an edge between ${a.zone.name} and ${b.zone.name} at ${x}, ${z}`);
    }
  }
});

inEveryArea('the distance to the shore is signed, continuous and clamps anybody back onto the ground', (zone) => {
  if (zone.id === 'manama') {
    assert.ok(city.groundDistance(0, 0) > 100, 'Bab Al Bahrain is well inland');
    assert.ok(city.groundDistance(-550, -1250) < -20, 'the bay east of Reef Island is water');
  }
  let seed = 1, beyond = 0;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const neighbours = city.touching(zone).map((side) => side.zone);
  for (let i = 0; i < 3000; i++) {
    // Nothing to stand on beyond the area, but where another one goes on from its border
    const t = i / 3000, [bx, bz] = [[zone.maxX + 50, zone.maxZ + (zone.minZ - zone.maxZ) * t], [zone.minX - 50, zone.minZ + (zone.maxZ - zone.minZ) * t],
      [zone.minX + (zone.maxX - zone.minX) * t, zone.minZ - 50], [zone.maxX + (zone.minX - zone.maxX) * t, zone.maxZ + 50]][i % 4];
    if (!neighbours.includes(city.zoneAt(bx, bz))) {
      beyond++;
      assert.ok(city.groundDistance(bx, bz) < 0, `ground at ${bx}, ${bz}, beyond the zone`);
    }
    const x = zone.minX - 60 + random() * (zone.maxX - zone.minX + 120);
    const z = zone.minZ - 60 + random() * (zone.maxZ - zone.minZ + 120);
    const d = city.groundDistance(x, z);
    if (Math.abs(d) < 20) {
      const e = city.groundDistance(x + 0.5, z);
      assert.ok(Math.abs(e - d) < 0.51, `distance jumps from ${d} to ${e} at ${x}, ${z}`);
    }
    const p = city.clampToGround(x, z, 1.5);
    assert.ok(city.groundDistance(p.x, p.z) > 0, `${x}, ${z} is clamped to ${p.x}, ${p.z}, off the ground`);
    if (!p.moved) assert.ok(p.x === x && p.z === z);
    else assert.ok([zone, ...neighbours].includes(city.zoneAt(p.x, p.z)), `${p.x}, ${p.z}: nobody ends up in a zone one can't walk to`);
  }
  assert.ok(beyond > 0 || neighbours.length > 3, `${beyond} places beyond the zone`);
});

test('the areas are zones of their own, none in another, with nothing to stand on in between', () => {
  const [manama, marassi] = city.ZONES, ids = city.ZONES.map((zone) => zone.id);
  assert.deepEqual(ids.slice(0, 2), ['manama', 'marassi']);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(city.ZONES.length >= 19 && new Set(city.ZONES.map((zone) => zone.name)).size === ids.length);
  for (const [i, a] of city.ZONES.entries()) {
    for (const b of city.ZONES.slice(i + 1)) assert.ok(Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) < 1e-6 || Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ) < 1e-6, `${a.name} and ${b.name}`);
  }
  assert.equal(city.zoneAt(0, 0), manama);
  assert.equal(city.zoneAt(6770, -7730), marassi);
  // in the sea off Manama, over Marassi, and in the towns between Manama and Riffa
  for (const [x, z] of [[-3000, -4000], [6500, -10500], [0, 8000], [-14000, 14000]]) {
    assert.equal(city.zoneAt(x, z), null);
    assert.equal(city.inZone(x, z), false);
    assert.ok(city.groundDistance(x, z) < 0);
  }
  assert.equal(city.zoneDistance(0, 0), 0);
  assert.ok(Math.abs(city.zoneDistance(marassi.maxX + 30, marassi.minZ - 40) - 50) < 1e-9);
  assert.equal(city.nearestZone(6500, -9500), marassi);
  assert.equal(city.nearestZone(-1000, -3000), manama);
  // on the same side of a zone, not of the line it lies on
  const onSide = { x: manama.maxX, z: 0 };
  assert.ok(city.onZoneBorder(onSide, { x: manama.maxX, z: -500 }));
  assert.ok(!city.onZoneBorder(onSide, { x: manama.maxX, z: marassi.minZ + 10 }) && !city.onZoneBorder(onSide, { x: 0, z: 0 }));
  assert.ok(city.onZoneBorder({ x: marassi.minX + 1.5, z: -8000 }, { x: marassi.minX + 1.5, z: -7000 }, 1.5));
});

inEveryArea('every block, building plot and road lies in its area', (zone) => {
  const outside = ({ x, z }) => Math.max(zone.minX - x, x - zone.maxX, zone.minZ - z, z - zone.maxZ);
  for (const { poly } of [...city.BLOCKS, ...city.GROUNDS]) assert.ok(poly.every((p) => outside(p) < 0.01), `${poly[0].x}, ${poly[0].z}`);
  for (const { pts } of city.ROADS) assert.ok(pts.every((p) => outside(p) < 0.1));
});

test('the beach reaches the water, and is told from the breakwaters beside it', async () => {
  await loadArea('marassi');
  assert.ok(city.BEACHES.length);
  const marassi = city.LANDMARKS.find((l) => l.id === 'marassibeach');
  assert.equal(city.beachAt(marassi.x, marassi.z)?.name, 'Marassi Beach');
  for (const { outer } of city.BEACHES) {
    const wet = outer.filter((p) => Math.abs(city.groundDistance(p.x, p.z)) < 1.5).length;
    assert.ok(wet > outer.length * 0.2, `${wet} of ${outer.length} corners at the water`);
  }
  assert.equal(city.beachAt(6980, -7175, 2), null, 'the breakwater in the south');
  assert.equal(city.beachAt(7043, -7540, 2), null, 'the pavilion in the water');
  assert.equal(city.beachAt(0, 0, 5), null);
});

inEveryArea('teleports arrive in a lane, facing along the road', (zone) => {
  const places = Object.entries(city.TELEPORT_LOCATIONS).filter(([, t]) => t.area === zone.id);
  assert.ok(places.length);
  assert.deepEqual(city.SPAWN, places[0][1].arrive(), 'the first of them is where one starts');
  for (const [id, { arrive }] of places) {
    const { x, z, heading } = arrive();
    assert.equal(city.zoneAt(x, z), zone, `${id} is in the area it is listed for`);
    assert.ok(city.groundDistance(x, z) > 3, `${id} is on the ground`);
    assert.equal(city.blockAt(x, z), null, `${id} is on the road`);
    for (const s of [4, 8]) assert.equal(city.blockAt(x + Math.sin(heading) * s, z + Math.cos(heading) * s), null, `${id} faces along the road`);
  }
});

test('places are named after their street, landmark or district', async () => {
  assert.match(city.getLocationLabel(0, 0), /^Bab Al Bahrain/);
  assert.match(city.getLocationLabel(580, -628), /World Trade Center/);
  assert.match(city.getLocationLabel(-550, -1250), /Offshore|Gulf/);
  assert.equal(city.getLocationLabel(20000, 20000), 'Bahrain');
  assert.equal(city.districtOf(-1000, -900).name, 'Reef Island');
  // of an area that isn't loaded, at least its landmarks and districts are known
  assert.equal(city.getLocationLabel(6772, -7731), 'Marassi Galleria');
  assert.equal(city.getLocationLabel(6300, -7400), 'Diyar Al Muharraq');
  // the new neighbourhoods take nothing from the old ones
  for (const b of city.BLOCKS) assert.ok(!['marassi', 'diyar'].includes(b.district));
  await loadArea('marassi');
  assert.match(city.getLocationLabel(6772, -7731), /^Marassi Galleria/);
  assert.match(city.getLocationLabel(6980, -7560), /^Marassi Beach/);
  assert.match(city.getLocationLabel(6300, -7400), /Diyar Al Muharraq|Road|Avenue/);
  for (const b of city.BLOCKS) assert.ok(['marassi', 'diyar'].includes(b.district));
});

test('one area gives way to the other in all modules at once, and nothing of it stays behind', async () => {
  let kept = null;
  const made = [];
  perArea((geo, area) => { made.push(area.id); return { area: area.id, blocks: geo.blocks.length }; }, (value) => { kept = value; });
  const manama = { blocks: city.BLOCKS, roads: city.ROADS, ground: city.groundDistance(0, 0) };
  assert.deepEqual([kept.area, kept.blocks], ['manama', manama.blocks.length], 'made at once for the present area');

  // Another one is opened in slices while this one goes on
  const files = await fetchArea('marassi'), steps = openArea('marassi', files);
  let slices = 0;
  for (let done = false; !done; slices++) {
    withArea('marassi', () => { ({ done } = steps.next()); });
    assert.equal(AREA.id, 'manama');
    assert.equal(city.AREA.id, 'manama');
    assert.equal(city.BLOCKS, manama.blocks);
    assert.equal(city.groundDistance(0, 0), manama.ground);
    assert.equal(kept.area, 'manama');
  }
  assert.ok(slices > 8, `${slices} slices`);
  assert.ok(withArea('marassi', () => city.groundDistance(6770, -7730)) > 20 && city.groundDistance(6770, -7730) < 0);

  enterArea('marassi');
  assert.deepEqual([AREA.id, city.AREA.id, kept.area, made.join()], ['marassi', 'marassi', 'marassi', 'manama,marassi']);
  assert.notEqual(city.BLOCKS, manama.blocks);
  enterArea('manama');
  assert.equal(city.BLOCKS, manama.blocks, 'both are open: back in no time');
  forgetPlans('manama');
  assert.deepEqual(Object.keys(GEO), ['roadGraph']);
  assert.ok(city.TELEPORT_LOCATIONS.bwtc.arrive().name, 'one still arrives everywhere');

  closeArea('manama');
  assert.equal(isOpen('manama'), false);
  assert.deepEqual([city.BLOCKS.length, city.ROADS.length, GEO.roadGraph.nodes.length, kept.blocks], [0, 0, 0, 0]);
  assert.ok(city.groundDistance(0, 0) < 0 && !city.blockAt(0, 0));
  finish(steps);
  closeArea('marassi');
});

test('signal phases never give both groups the right of way', () => {
  for (let t = 0; t < 120; t += 0.5) {
    const main = city.signalPhase(t, true), side = city.signalPhase(t, false);
    assert.ok(main === 'red' || side === 'red');
    if (city.walkSignal(t, true)) assert.equal(main, 'green');
    if (city.walkSignal(t, false)) assert.equal(side, 'green');
  }
});
