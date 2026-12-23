import assert from 'node:assert/strict';
import test from 'node:test';
import { GEO } from '../js/bahrain-geodata.js';
import * as city from '../js/city-config.js';
import { pointInPolygon } from '../js/polygon.js';

const { nodes, links, names } = GEO.roadGraph;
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

test('every road lies on the ground, between the kerbs', () => {
  let n = 0, wet = 0;
  for (const link of links) {
    for (const [x, z] of along(link, 6)) {
      n++;
      assert.equal(city.blockAt(x, z), null, `${names[link[2]]} runs over a block at ${x}, ${z}`);
      if (city.groundDistance(x, z) < -0.5) wet++;
    }
  }
  assert.ok(n > 40000);
  assert.ok(wet <= n * 1e-4, `${wet} of ${n} points in the water`);
});

test('the kerbs leave the main roads their mapped width', () => {
  let n = 0, tight = 0;
  for (const link of links) {
    if (link[3] < 9 || link[4] === 0) continue;
    for (const [x, z, dx, dz] of along(link, 15)) {
      const off = link[3] / 2 - 0.4;
      for (const side of [-1, 1]) {
        n++;
        if (city.blockAt(x - dz * off * side, z + dx * off * side)) tight++;
      }
    }
  }
  assert.ok(n > 5000);
  assert.ok(tight < n * 0.01, `${tight} of ${n} kerbs reach into a main road`);
});

test('road links refer to real nodes and names, and signals stand on junctions', () => {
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

test('blocks are simple outlines on the ground with their paving inside', () => {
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

test('the distance to the shore is signed, continuous and clamps anybody back onto the ground', () => {
  assert.ok(city.groundDistance(0, 0) > 100, 'Bab Al Bahrain is well inland');
  assert.ok(city.groundDistance(-550, -1250) < -20, 'the bay east of Reef Island is water');
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const zone of city.ZONES) for (let i = 0; i < 3000; i++) {
    assert.ok(city.groundDistance(zone.maxX + 50, zone.maxZ - i / 10) < 0, 'nothing to stand on beyond the zone');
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
    else assert.equal(city.zoneAt(p.x, p.z), zone, 'nobody ends up in the other zone');
  }
});

test('central Manama and Marassi are zones of their own, with nothing to stand on in between', () => {
  const [manama, marassi] = city.ZONES;
  assert.deepEqual(city.ZONES.map((zone) => zone.id), ['manama', 'marassi']);
  assert.equal(city.zoneAt(0, 0), manama);
  assert.equal(city.zoneAt(6770, -7730), marassi);
  for (const [x, z] of [[4500, -4500], [3700, -2570], [0, -8000]]) {
    assert.equal(city.zoneAt(x, z), null);
    assert.equal(city.inZone(x, z), false);
    assert.ok(city.groundDistance(x, z) < 0);
  }
  assert.equal(city.zoneDistance(0, 0), 0);
  assert.ok(Math.abs(city.zoneDistance(marassi.maxX + 30, marassi.minZ - 40) - 50) < 1e-9);
  assert.equal(city.nearestZone(5000, -6000), marassi);
  assert.equal(city.nearestZone(3000, -2600), manama);
  // on the same side of a zone, not of the line it lies on
  const onSide = { x: manama.maxX, z: 0 };
  assert.ok(city.onZoneBorder(onSide, { x: manama.maxX, z: -500 }));
  assert.ok(!city.onZoneBorder(onSide, { x: manama.maxX, z: marassi.minZ + 10 }) && !city.onZoneBorder(onSide, { x: 0, z: 0 }));
  assert.ok(city.onZoneBorder({ x: marassi.minX + 1.5, z: -8000 }, { x: marassi.minX + 1.5, z: -7000 }, 1.5));
  // every block, building plot and road lies in one of them
  for (const { minX, maxX, minZ, maxZ } of [...city.BLOCKS, ...city.GROUNDS]) {
    assert.equal(city.zoneAt(minX, minZ), city.zoneAt(maxX, maxZ));
    assert.ok(city.zoneAt(minX, minZ));
  }
  for (const { pts } of city.ROADS) assert.ok(pts.every((p) => city.zoneDistance(p.x, p.z) < 0.1));
});

test('the beach reaches the water, and is told from the breakwaters beside it', () => {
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

test('teleports arrive in a lane, facing along the road', () => {
  for (const [id, { x, z, heading }] of Object.entries(city.TELEPORT_LOCATIONS)) {
    assert.ok(city.groundDistance(x, z) > 3, `${id} is on the ground`);
    assert.equal(city.blockAt(x, z), null, `${id} is on the road`);
    for (const s of [4, 8]) assert.equal(city.blockAt(x + Math.sin(heading) * s, z + Math.cos(heading) * s), null, `${id} faces along the road`);
  }
});

test('places are named after their street, landmark or district', () => {
  assert.match(city.getLocationLabel(0, 0), /^Bab Al Bahrain/);
  assert.match(city.getLocationLabel(580, -628), /World Trade Center/);
  assert.match(city.getLocationLabel(-550, -1250), /Offshore|Gulf/);
  assert.equal(city.getLocationLabel(20000, 20000), 'Bahrain');
  assert.equal(city.districtOf(-1000, -900).name, 'Reef Island');
  assert.match(city.getLocationLabel(6772, -7731), /^Marassi Galleria/);
  assert.match(city.getLocationLabel(6980, -7560), /^Marassi Beach/);
  assert.match(city.getLocationLabel(6300, -7400), /Diyar Al Muharraq|Road|Avenue/);
  // the new neighbourhoods take nothing from the old ones
  const [manama] = city.ZONES;
  for (const b of city.BLOCKS) assert.equal(['marassi', 'diyar'].includes(b.district), city.zoneAt(b.cx, b.cz) !== manama);
});

test('signal phases never give both groups the right of way', () => {
  for (let t = 0; t < 120; t += 0.5) {
    const main = city.signalPhase(t, true), side = city.signalPhase(t, false);
    assert.ok(main === 'red' || side === 'red');
    if (city.walkSignal(t, true)) assert.equal(main, 'green');
    if (city.walkSignal(t, false)) assert.equal(side, 'green');
  }
});
