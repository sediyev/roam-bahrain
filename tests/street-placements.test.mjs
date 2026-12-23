import assert from 'node:assert/strict';
import test from 'node:test';
import { GEO } from '../js/bahrain-geodata.js';
import { ROADS, SIDEWALK_HEIGHT, blockAt, groundKindAt, onGround } from '../js/city-config.js';
import { FURNITURE, createKerbs, createSpots, kerbs, placeFurniture, placeLamps, roadNear } from '../js/street-placements.js';
import { distToSegment } from '../js/polygon.js';

const open = () => true; // nothing built anywhere
const lamps = placeLamps(open);
const furniture = placeFurniture(open, lamps.map(({ x, z }) => ({ x, z, r: 0.4 })));

// The roadways as the traffic knows them: centrelines and widths of the road graph
const segments = createSpots(64);
{
  const { nodes, links } = GEO.roadGraph;
  for (const [a, b, , width, , , inner] of links) {
    const flat = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    for (let i = 0; i + 3 < flat.length; i += 2) {
      const [ax, az, bx, bz] = flat.slice(i, i + 4), n = Math.ceil(Math.hypot(bx - ax, bz - az) / 40);
      for (let k = 0; k <= n; k++) segments.add(ax + (bx - ax) * k / n, az + (bz - az) * k / n, [ax, az, bx, bz, width / 2]);
    }
  }
}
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

test('street lamps stand inside the kerb or on the edge of a bridge, never on a roadway', () => {
  assert.ok(lamps.length > 5000 && lamps.length < 9000, `${lamps.length} lamps`);
  let bridges = 0;
  for (const { kind, x, y, z } of lamps) {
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
  assert.ok(bridges > 30);
});

test('their arms reach over the road, both ways on the medians', () => {
  const kinds = { main: 0, street: 0, twin: 0 };
  for (const { kind, x, z, arms } of lamps) {
    kinds[kind]++;
    assert.equal(arms.length, kind === 'twin' ? 2 : 1);
    for (const { dx, dz, length } of arms) {
      assert.ok(Math.abs(Math.hypot(dx, dz) - 1) < 1e-9);
      assert.equal(blockAt(x + dx * length, z + dz * length), null, `the ${kind} lamp at ${x}, ${z}`);
    }
    if (kind !== 'twin') continue;
    assert.ok(arms[0].dx === -arms[1].dx && arms[0].dz === -arms[1].dz);
    assert.ok(kerbs.nearest(x, z, 0.75) === null, 'in the middle of a median wide enough for it');
  }
  assert.ok(kinds.main > 2000 && kinds.street > 2000 && kinds.twin > 80, JSON.stringify(kinds));
});

test('lamps are spread along every road', () => {
  const spots = createSpots();
  for (const { x, z } of lamps) spots.add(x, z);
  for (const { x, z } of lamps) assert.equal(spots.near(x, z, 7.9).length, 1);
  let points = 0, dark = 0;
  for (const { pts } of ROADS) {
    for (let i = 1; i < pts.length; i++) {
      points++;
      if (!spots.near((pts[i].x + pts[i - 1].x) / 2, (pts[i].z + pts[i - 1].z) / 2, 40).length) dark++;
    }
  }
  assert.ok(dark < points * 0.01, `${dark} of ${points} stretches of road have no lamp near`);
});

test('lamps and furniture keep out of buildings', () => {
  const [{ x, z }] = lamps;
  const asked = [];
  const room = (px, pz, r, height) => {
    asked.push(height);
    return Math.hypot(px - x, pz - z) > 60;
  };
  for (const thing of [...placeLamps(room), ...placeFurniture(room)]) assert.ok(Math.hypot(thing.x - x, thing.z - z) > 60);
  assert.ok(Math.max(...asked) > 8 && Math.min(...asked) > 1);
});

test('furniture stands whole on its block, clear of the kerbs, the roads and each other', () => {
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
  const least = { bench: 800, bin: 300, planter: 150, bollard: 200, hydrant: 80, post: 350 };
  assert.deepEqual(Object.keys(least).sort(), Object.keys(FURNITURE).sort());
  for (const kind in least) assert.ok(count[kind] > least[kind] && count[kind] < 2000, JSON.stringify(count));
  // In the parks and squares too, not only along the water
  const inPark = furniture.filter(({ kind, x, z }) => kind === 'bench' && blockAt(x, z).park).length;
  assert.ok(inPark > 20, `${inPark} benches in the parks`);
});

test('bollards line the plazas and hydrants the main roads', () => {
  for (const { kind, x, z, yaw } of furniture) {
    const inland = (d) => groundKindAt(x + Math.sin(yaw) * d, z + Math.cos(yaw) * d);
    if (kind === 'bollard') assert.equal(inland(3.4 - 0.45), 'plaza');
    if (kind === 'hydrant') assert.ok(roadNear(x, z).road.rank <= 4);
  }
});

test('placement is deterministic', () => {
  assert.deepEqual(placeLamps(open), lamps);
  assert.deepEqual(placeFurniture(open, lamps.map(({ x, z }) => ({ x, z, r: 0.4 }))), furniture);
});
