import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ZONES, zoneDistance } from '../js/city-config.js';
import {
  CELL, COLS, HEIGHTS, ROWS, X0, Z0, bendTriangles, bendsAlong, cutToLattice, isRaised, liftOfView, nodeAt, terrainHeight, terrainRange, terrainSlope, toneAt
} from '../js/relief.js';

// The heights of the land (tools/build-terrain.py, js/relief.js). What js/terrain.js does with them on the graphics card
// can only be seen in pictures.

// (Node does not fetch files)
const fetchURL = globalThis.fetch;
globalThis.fetch = async (url) => new Response(readFileSync(new URL(String(url))));
const { COUNTRY } = await import('../js/country-geodata.js');
globalThis.fetch = fetchURL;

const HILLY = new Set(['riffa', 'circuit', 'treeoflife']); // areas in the middle of the island; all others lie on the coast
const FORT = [-1262, 12884], JEBEL = [-3320, 21700];
let seed = 11;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

test('the cities of the north and the shores lie exactly at 0', () => {
  for (const { id, minX, maxX, minZ, maxZ } of ZONES) if (!HILLY.has(id)) assert.equal(isRaised(minX, maxX, minZ, maxZ), false, id);
  for (const [outer] of COUNTRY.land) {
    for (let k = 0; k < outer.length; k += 2) {
      // (the edges of the land are also where the areas begin and where fine outlines meet coarse ones)
      const from = zoneDistance(outer[k], outer[k + 1]);
      if (from < 20 || Math.abs(from - 1500) < 20) continue;
      assert.ok(terrainHeight(outer[k], outer[k + 1]) < 0.6, `the shore at ${outer[k]}, ${outer[k + 1]}`);
    }
  }
});

test('the hills are where they are: the cliff under Riffa Fort, the Jebel, the basin at the Tree of Life', () => {
  assert.ok(terrainHeight(...FORT) > 35 && terrainHeight(...FORT) < 50);
  assert.ok(terrainHeight(...FORT) - terrainHeight(FORT[0] - 200, FORT[1] + 60) > 16, 'the valley at its foot');
  for (const [x, z] of [[-1227.6, 12893], [-1268.6, 12920], [-1295.4, 12876.6], [-1256.2, 12850.6]]) assert.ok(Math.abs(terrainHeight(x, z) - terrainHeight(...FORT)) < 0.5, 'the fort stands level');
  assert.ok(terrainHeight(...JEBEL) > 95 && HEIGHTS.reduce((a, b) => Math.max(a, b)) < 134, 'no higher than the real one');
  assert.ok(terrainHeight(750, 26580) < 6);
  assert.ok(toneAt(200, 300).bright > 0.4 && toneAt(200, 300).bright < 1.6);
});

test('no street is steeper than a car can be sheared', () => {
  let metres = 0, steep = 0;
  for (const [, , line] of COUNTRY.roads) {
    for (let k = 0; k + 3 < line.length; k += 2) {
      const [ax, az, bx, bz] = line.slice(k, k + 4), length = Math.hypot(bx - ax, bz - az), n = Math.ceil(length / 20);
      for (let i = 0; i < n; i++) {
        const at = (t) => terrainHeight(ax + (bx - ax) * t, az + (bz - az) * t);
        const climb = Math.abs(at((i + 1) / n) - at(i / n)) / (length / n);
        metres += length / n;
        if (climb > 0.12) steep += length / n;
      }
    }
  }
  assert.ok(steep / metres < 0.002, `${Math.round(steep)} of ${Math.round(metres)} m`);
});

test('the ground goes on across the lattice\'s lines and its range holds it', () => {
  for (let i = 0; i < 3000; i++) {
    const x = X0 + random() * (COLS - 1) * CELL, z = Z0 + random() * (ROWS - 1) * CELL, h = terrainHeight(x, z);
    assert.ok(Math.abs(terrainHeight(x + 0.01, z) - h) < 0.02 && Math.abs(terrainHeight(x, z + 0.01) - h) < 0.02);
    const r = random() * 900, [low, high] = terrainRange(x - r, x + r, z - r, z + r);
    assert.ok(low <= h && h <= high);
  }
  assert.equal(terrainHeight(X0 + 120 * CELL, Z0 + 500 * CELL), nodeAt(120, 500));
  assert.equal(terrainHeight(-90000, 20000), 0);
  assert.equal(terrainHeight(0, 90000), 0);
  // The light falls on the slope there really is, over a few cells
  const slope = terrainSlope(-1330, 12950), run = 40;
  assert.ok(Math.sign(slope.x) === Math.sign(terrainHeight(-1330 + run, 12950) - terrainHeight(-1330 - run, 12950)));
});

const area = (points) => Math.abs(points.reduce((sum, [x, z], k) => {
  const [u, v] = points[(k + 1) % points.length];
  return sum + (x * v - u * z) / 2;
}, 0));

test('what is cut to the lattice lies on the ground everywhere, whatever its size, and nothing gets lost', () => {
  let cuts = 0;
  for (let i = 0; i < 400; i++) {
    const x = -5500 + random() * 8000, z = 11000 + random() * 20000, r = 5 + random() * 150;
    const triangle = [0, 1, 2].map((k) => [x + r * Math.cos(k * 2.1 + i), z + r * Math.sin(k * 2.1 + i), k === 1 ? 7 : 3]);
    const pieces = [];
    cutToLattice(triangle, (piece) => pieces.push(piece));
    cuts += pieces.length;
    assert.ok(Math.abs(pieces.reduce((sum, piece) => sum + area(piece), 0) / area(triangle) - 1) < 1e-6);
    for (const piece of pieces) {
      for (let k = 2; k < piece.length; k++) {
        const corners = [piece[0], piece[k - 1], piece[k]], shares = [random(), random(), random()], sum = shares[0] + shares[1] + shares[2];
        const mean = (f) => corners.reduce((total, p, n) => total + f(p) * shares[n] / sum, 0);
        const off = terrainHeight(mean((p) => p[0]), mean((p) => p[1])) - mean((p) => terrainHeight(p[0], p[1]));
        assert.ok(Math.abs(off) < 1e-3, `${off} m off the ground`);
        assert.ok(piece.every((p) => p[2] >= 3 && p[2] <= 7));
      }
    }
  }
  assert.ok(cuts > 1000);
  const flat = [[0, 0], [900, 0], [0, 900]];
  cutToLattice(flat, (piece) => assert.equal(area(piece), area(flat), 'in Manama nothing is cut'));
});

test('a wall along a line of the lattice is cut like any other, and a line bends only as often as it must', () => {
  const i = Math.floor((-1262 - X0) / CELL), wall = [X0 + i * CELL, 12700, X0 + i * CELL, 13100];
  const pieces = [];
  cutToLattice([[wall[0], wall[1], 0], [wall[2], wall[3], 0], [wall[2], wall[3], 9], [wall[0], wall[1], 9]], (piece) => pieces.push(piece));
  assert.ok(pieces.length > 2);
  for (const piece of pieces) {
    const [a, b] = [Math.min(...piece.map((p) => p[1])), Math.max(...piece.map((p) => p[1]))];
    assert.ok(Math.abs(terrainHeight(wall[0], (a + b) / 2) - (terrainHeight(wall[0], a) + terrainHeight(wall[0], b)) / 2) < 1e-3);
  }
  for (const tolerance of [0.05, 0.5]) {
    const [ax, az, bx, bz] = [-1700, 13100, -900, 12500], at = (t) => terrainHeight(ax + (bx - ax) * t, az + (bz - az) * t);
    const stops = [0, ...bendsAlong(ax, az, bx, bz, tolerance), 1];
    for (let n = 1; n < stops.length; n++) {
      assert.ok(stops[n] > stops[n - 1]);
      for (let k = 1; k < 10; k++) {
        const t = k / 10, off = at(stops[n - 1] + (stops[n] - stops[n - 1]) * t) - at(stops[n - 1]) * (1 - t) - at(stops[n]) * t;
        assert.ok(Math.abs(off) <= tolerance + 0.01, `${off}`);
      }
    }
  }
  assert.ok(bendsAlong(-1700, 13100, -900, 12500, 0.5).length < bendsAlong(-1700, 13100, -900, 12500, 0.05).length);
  assert.deepEqual(bendsAlong(-900, 100, 1900, 900, 0), []);
});

test('a mesh keeps its corners, its groups and its other side of every seam', () => {
  // Two triangles that share a side, over the cliff
  const places = [[-1500, 12800], [-1200, 12800], [-1200, 13000], [-1500, 13000]];
  const us = places.map(([x]) => (x - X0) / CELL), vs = places.map(([, z]) => (z - Z0) / CELL), index = [0, 1, 2, 0, 2, 3];
  const { order, starts, corner, share } = bendTriangles(us, vs, (k) => index[k], [[0, 3], [3, 6]]);
  assert.equal(starts.length, 2);
  assert.ok(order.length % 3 === 0 && starts[1] % 3 === 0 && order.length > 30);
  const place = (v) => (v < 4 ? [us[v], vs[v]] : [us, vs].map((list) => [0, 1, 2].reduce((sum, k) => sum + list[corner[(v - 4) * 3 + k]] * share[(v - 4) * 3 + k], 0)));
  const onSeam = [0, 1].map((part) => {
    const seen = new Set();
    for (let k = starts[part]; k < (starts[part + 1] ?? order.length); k++) {
      const [u, v] = place(order[k]);
      if (Math.abs((v - vs[0]) / (vs[2] - vs[0]) - (u - us[0]) / (us[2] - us[0])) < 1e-9) seen.add(u.toFixed(7));
    }
    return [...seen].sort();
  });
  assert.ok(onSeam[0].length > 4);
  assert.deepEqual(onSeam[0], onSeam[1], 'no gaps between two that share a side');
  for (let v = 0; v < share.length; v += 3) assert.ok(Math.abs(share[v] + share[v + 1] + share[v + 2] - 1) < 1e-9);
});

test('the camera goes up with the player it follows, down to no hill, and by itself when it is alone', () => {
  const [x, z] = FORT, player = { x, z }, above = terrainHeight(x, z);
  assert.equal(liftOfView({ x: x + 8, y: 3, z }, player), above, 'a car stands still in the picture');
  assert.equal(liftOfView({ x: 0, y: 3, z: 0 }, null), 0);
  assert.equal(liftOfView({ x, y: 3, z }, { x: 0, z: 0 }), above);
  assert.equal(liftOfView({ x, y: 3, z }, null), above);
  // Behind somebody at the foot of the cliff, the camera stays out of the rock
  const foot = { x: x - 150, z: z + 30 }, eye = { x: x - 60, y: 3, z };
  assert.ok(eye.y + liftOfView(eye, foot) >= terrainHeight(eye.x, eye.z) + 0.89);
});
