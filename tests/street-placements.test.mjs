import assert from 'node:assert/strict';
import test from 'node:test';
import { GEO, loadArea } from '../js/bahrain-geodata.js';
import { ROADS, ZONES, SIDEWALK_HEIGHT, blockAt, groundKindAt, onGround } from '../js/city-config.js';
import { FURNITURE, createKerbs, createSpots, kerbs, placeFurniture, placeLamps, placeRailings, roadNear } from '../js/street-placements.js';
import { BUS_STOPS } from '../js/street-geodata.js';
import { distToSegment } from '../js/polygon.js';
import { ON_GROUND, RAISED, profileOf } from '../js/flyovers.js';

const open = () => true; // nothing built anywhere
let lamps, furniture, railings;
let segments; // the roadways as the traffic knows them: centrelines and widths of the road graph
let here = null;
async function goTo(zone) {
  if (here === zone) return;
  await loadArea((here = zone).id);
  lamps = placeLamps(open);
  furniture = placeFurniture(open, lamps.map(({ x, z }) => ({ x, z, r: 0.4 })));
  railings = placeRailings(lamps.map(({ x, z }) => ({ x, z, r: 0.2 })));
  segments = createSpots(64);
  const { nodes, links } = GEO.roadGraph;
  for (const link of links) {
    const [a, b, , width, , , inner] = link;
    const flat = profileOf(link, nodes)?.flatMap(({ x, z }) => [x, z]) || [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    for (let i = 0; i + 3 < flat.length; i += 2) {
      if (link[7] && [i, i + 2].some((k) => profileOf(link, nodes)[k / 2].h > ON_GROUND)) continue; // up on a flyover
      const [ax, az, bx, bz] = flat.slice(i, i + 4), n = Math.ceil(Math.hypot(bx - ax, bz - az) / 40);
      for (let k = 0; k <= n; k++) segments.add(ax + (bx - ax) * k / n, az + (bz - az) * k / n, [ax, az, bx, bz, width / 2]);
    }
  }
}
// All of this holds in every area; how many of a kind there have to be is about Manama
const checks = [];
const inEveryArea = (name, check) => checks.push([name, check]);
const toRoadway = (x, z) => Math.min(...segments.near(x, z, 40).map(({ item: [ax, az, bx, bz, half] }) => distToSegment(x, z, ax, az, bx, bz) - half));

test('kerb lookups find the nearest edge, its inward normal and what a ray crosses, for either winding', () => {
  const square = [{ x: 0, z: 0 }, { x: 40, z: 0 }, { x: 40, z: 40 }, { x: 0, z: 40 }];
  for (const poly of [square, [...square].reverse()]) {
    const block = { poly }, index = createKerbs([block]);
    const { edge, distance, x, z } = index.nearest(20, 1.5, 4);
    assert.deepEqual([distance, x, z], [1.5, 20, 0]);
    assert.ok(Math.abs(edge.nx) < 1e-9 && edge.nz === 1 && edge.block === block);
    assert.equal(index.nearest(20, 20, 4), null);
    assert.deepEqual(index.cast(-10, 20, 1, 0, 100).map((h) => h.t), [10, 50]);
    assert.deepEqual(index.cast(-10, 20, 1, 0, 30).map((h) => h.t), [10]);
  }
  // No kerb where two halves of a block meet
  const left = { poly: square }, right = { poly: square.map(({ x, z }) => ({ x: x + 40, z })) };
  const joined = createKerbs([left, right], (x, z) => (z > 0 && z < 40 && x > 0 && x < 80 ? (x < 40 ? left : right) : null));
  assert.deepEqual(joined.cast(-10, 20, 1, 0, 200).map((h) => h.t), [10, 90]);
});

inEveryArea('street lamps stand inside the kerb or on the edge of a bridge, never on a roadway', (manama) => {
  assert.ok(manama ? lamps.length > 5000 && lamps.length < 9000 : lamps.length > 500, `${lamps.length} lamps`);
  let bridges = 0;
  for (const { kind, x, y, z, arms: [arm] } of lamps) {
    if (y > 1) { // on the parapet of a flyover, the arm over its road
      bridges++;
      assert.ok(Math.abs(RAISED.at(x, z) - y) < 0.1 && RAISED.room(x, z, 1) < 0, `the ${kind} lamp at ${x}, ${z}`);
      assert.ok(RAISED.at(x + arm.dx * arm.length, z + arm.dz * arm.length) !== null);
      continue;
    }
    assert.equal(RAISED.at(x, z), null, `the ${kind} lamp at ${x}, ${z} stands under a flyover`);
    assert.ok(toRoadway(x, z) > 0.1, `the ${kind} lamp at ${x}, ${z} stands on a roadway`);
    if (y === 0) {
      bridges++;
      assert.ok(onGround(x, z, 0.1) && !blockAt(x, z));
    } else {
      assert.equal(y, SIDEWALK_HEIGHT);
      assert.ok(blockAt(x, z));
      assert.ok(kerbs.nearest(x, z, 0.5) === null, 'at least half a metre inside the kerb');
    }
  }
  if (manama) assert.ok(bridges > 30);
});

inEveryArea('their light falls on the road, on that either side of the medians', (manama) => {
  const kinds = { main: 0, street: 0, twin: 0, quad: 0 };
  for (const { kind, x, y, z, height, arms } of lamps) {
    kinds[kind]++;
    if (y > 1) continue; // on a flyover
    const onMedian = kind === 'twin' || kind === 'quad';
    assert.equal(arms.length, onMedian ? 2 : 1);
    for (const { dx, dz, length, aim } of arms) {
      assert.ok(Math.abs(Math.hypot(dx, dz) - 1) < 1e-9 && aim >= length);
      assert.equal(blockAt(x + dx * aim, z + dz * aim), null, `the ${kind} lamp at ${x}, ${z}`);
      // The lamps at the kerb hang over the road themselves; the others' light reaches it
      if (!onMedian) assert.equal(blockAt(x + dx * length, z + dz * length), null, `the ${kind} lamp at ${x}, ${z}`);
      assert.ok(aim - length < height, 'in a cone of less than 45 degrees');
    }
    if (!onMedian) continue;
    assert.ok(arms[0].dx === -arms[1].dx && arms[0].dz === -arms[1].dz);
    // (masts on medians of 8 m and more, whose kerbs may come 0.3 m nearer than half of that where they bend)
    assert.ok(kerbs.nearest(x, z, kind === 'quad' ? 3.69 : 0.75) === null, 'in the middle of a median wide enough for it');
  }
  if (manama) assert.ok(kinds.main > 2000 && kinds.street > 2000 && kinds.twin > 80 && kinds.quad > 80, JSON.stringify(kinds));
});

inEveryArea('white lamps and older orange ones, one kind to a street', (manama) => {
  const colors = {};
  for (const { color } of lamps) colors[color] = (colors[color] || 0) + 1;
  const [older, newer] = Object.values(colors).sort((a, b) => a - b);
  assert.ok(Object.keys(colors).length === 2 && older > lamps.length * 0.15 && newer > older);
  const byStreet = new Map();
  for (const { kind, x, y, z, color } of lamps) {
    if (kind !== 'main' || y > 1) continue;
    const near = roadNear(x, z);
    if (!near.road.name || near.distance > 1) continue;
    const of = byStreet.get(near.road.name) || new Map();
    byStreet.set(near.road.name, of.set(color, (of.get(color) || 0) + 1));
  }
  // (at a corner a lamp may be the other street's)
  let odd = 0, all = 0;
  for (const of of byStreet.values()) {
    const counts = [...of.values()];
    all += counts.reduce((a, b) => a + b);
    odd += counts.reduce((a, b) => a + b) - Math.max(...counts);
  }
  assert.ok(odd <= all * 0.06, `${odd} of ${all}`); // (the desert's main roads have no names)
  if (manama) assert.ok(all > 1000, `${all} on named main roads`);
});

inEveryArea('lamps are spread along every road', () => {
  const spots = createSpots();
  for (const { x, y, z } of lamps) spots.add(x, z, y > 1);
  for (const { x, y, z } of lamps) assert.equal(spots.near(x, z, 7.9).filter(({ item }) => item === y > 1).length, 1); // (on a flyover, or below)
  let points = 0, dark = 0;
  for (const { pts } of ROADS) {
    for (let i = 1; i < pts.length; i++) {
      points++;
      if (!spots.near((pts[i].x + pts[i - 1].x) / 2, (pts[i].z + pts[i - 1].z) / 2, 40).length) dark++;
    }
  }
  assert.ok(dark < points * 0.01, `${dark} of ${points} stretches of road have no lamp near`);
});

inEveryArea('lamps and furniture keep out of buildings', () => {
  const [{ x, z }] = lamps;
  const asked = [];
  const room = (px, pz, r, height) => {
    asked.push(height);
    return Math.hypot(px - x, pz - z) > 60;
  };
  for (const thing of [...placeLamps(room), ...placeFurniture(room)]) assert.ok(Math.hypot(thing.x - x, thing.z - z) > 60);
  assert.ok(Math.max(...asked) > 8 && Math.min(...asked) > 1);
});

inEveryArea('furniture stands whole on its block, clear of the kerbs, the roads and each other', (manama) => {
  const count = {};
  const spots = createSpots();
  for (const { x, z } of lamps) spots.add(x, z, 'lamp');
  for (const { kind, x, y, z, yaw } of furniture) {
    count[kind] = (count[kind] || 0) + 1;
    assert.equal(y, SIDEWALK_HEIGHT);
    const { hx, hz } = FURNITURE[kind], block = blockAt(x, z), cs = Math.cos(yaw), sn = Math.sin(yaw);
    assert.ok(block && toRoadway(x, z) > 0.1, `the ${kind} at ${x}, ${z}`);
    for (const u of [-hx, hx]) for (const v of [-hz, hz]) assert.equal(blockAt(x + u * cs + v * sn, z - u * sn + v * cs), block);
    assert.equal(spots.near(x, z, 0.5).length, 0, `the ${kind} at ${x}, ${z} is inside something else`);
    spots.add(x, z, kind);
  }
  if (!manama) return;
  const least = { bench: 700, shade: 100, bin: 250, planter: 150, bollard: 200, post: 350, skip: 300, shelter: 12 };
  assert.deepEqual(Object.keys(least).sort(), Object.keys(FURNITURE).sort());
  for (const kind in least) assert.ok(count[kind] > least[kind] && count[kind] < 2000, JSON.stringify(count));
  // In the parks and squares too, not only along the water
  const inPark = furniture.filter(({ kind, x, z }) => kind === 'bench' && blockAt(x, z).park).length;
  assert.ok(inPark > 20, `${inPark} benches in the parks`);
});

inEveryArea('bollards line the plazas, skips the residential streets, shelters the bus stops, and these face the road', () => {
  for (const { kind, x, z, yaw } of furniture) {
    const ahead = (d) => [x + Math.sin(yaw) * d, z + Math.cos(yaw) * d];
    if (kind === 'bollard') assert.equal(groundKindAt(...ahead(3.4 - 0.45)), 'plaza');
    // (where a slip road joins a residential street, that may be nearer: the street is no more than 3 m further)
    if (kind === 'skip') assert.ok(roadNear(x, z, 24, (s) => s.road.rank >= 5)?.distance < 4, `no residential street by the skip at ${x}, ${z}`);
    if (kind === 'shelter') assert.ok(BUS_STOPS.some(([sx, sz]) => Math.hypot(sx - x, sz - z) < 24));
    if (kind === 'shelter' || kind === 'skip') assert.equal(blockAt(...ahead(2.4)), null, `the ${kind} at ${x}, ${z}`);
  }
});

inEveryArea('railings run along the medians of main roads, with gaps for whoever crosses', (manama) => {
  if (manama) assert.ok(railings.length > 800 && railings.length < 3000, `${railings.length} panels`);
  const spots = createSpots();
  for (const { x, z, dx, dz, length } of railings) {
    assert.ok(length > 1.5 && length < 2.5 && Math.abs(Math.hypot(dx, dz) - 1) < 1e-9);
    const block = blockAt(x, z);
    for (const u of [-1, 1]) assert.equal(blockAt(x + (dx * length * u) / 2, z + (dz * length * u) / 2), block, `at ${x}, ${z}`);
    assert.ok(block && toRoadway(x, z) > 0.1);
    assert.equal(spots.near(x, z, 1.2).length, 0, 'one row only');
    spots.add(x, z);
    for (const [cx, cz] of GEO.crossings) {
      const along = Math.abs((cx - x) * dx + (cz - z) * dz), off = Math.abs((cx - x) * dz - (cz - z) * dx);
      assert.ok(along > 3 || off > 14, `across the way over at ${cx}, ${cz}`);
    }
    for (const lamp of lamps) assert.ok(Math.abs(lamp.x - x) > 1 || Math.abs(lamp.z - z) > 1 || Math.hypot(lamp.x - x, lamp.z - z) > 1);
  }
});

inEveryArea('placement is deterministic', () => {
  assert.deepEqual(placeLamps(open), lamps);
  assert.deepEqual(placeFurniture(open, lamps.map(({ x, z }) => ({ x, z, r: 0.4 }))), furniture);
  assert.deepEqual(placeRailings(lamps.map(({ x, z }) => ({ x, z, r: 0.2 }))), railings);
});

for (const zone of ZONES) {
  for (const [name, check] of checks) {
    test(`${name} (${zone.name})`, async () => {
      await goTo(zone);
      check(zone.id === 'manama');
    });
  }
}
