import * as THREE from 'three/webgpu';
import { attribute, dot, floor, fract, normalView, positionGeometry, positionViewDirection, vec2, vec3 } from 'three/tsl';
import { createHand } from './hands.js';
import { KIND, Masonry, boxRing, look, meshOf, outlineCollider } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { bumpNormal, tableNoise } from './engine/shading.js';
import { periodMaterial } from './engine/surfaces.js';
import { SIZE, clamp, createBakery, ease, grains, lerp, near, sleeve, span } from './bread.js';
import { Fires } from './fire.js';
import { createPeople } from './people.js';
import * as goods from './props.js';
import { createSleepers } from './sleepers.js';
import { PHONE } from './stage.js';
import { BABY, LONG, createBangles, createSkirt } from './toddler.js';
import { sits, stars } from './yard.js';

// The yard of the diver's house in summer, while he is away: they sleep on mats under the sky, bake over three stones, and count. Kin to
// the one in js/yard.js, by day and seen from other sides; it stands alone as well and is shown instead of the town. How it looked in
// there is imagined.
//
// Metres, x to the east, z to the south, y up: the lane's wall with the door in the east, the hut in the north, a fence round the rest.

const TAU = Math.PI * 2, AWAY = { x: -900, z: 700 }, V = (x, y, z) => new THREE.Vector3(x, y, z);
const WALL = 4.0, DOOR = 0.5, GATE = { from: -1.3, to: 0.25 }, HEARTH = V(-0.75, 0.175, 1.55), COUNT = V(-0.35, 0.03, 0.5), BEDS = V(1.2, 0, -1.15);
const near2 = (x, z, a, b, r) => Math.exp(-((x - a) ** 2 + (z - b) ** 2) / (r * r));

/** What one sees through the gap: the sand down to the water, the harbour under the low sun, a boat drawn up, and on the far shore palms */
function beyond(m, grid) {
  const sand = look(0xb29a72, KIND.plain, { extra: 0.05 });
  grid(10, 12, (i, j) => { const x = lerp(-5.1, -15, i), z = lerp(-9, 7, j); return [x, 0.03 * Math.sin(z * 1.3 + x) - 0.55 * ease((-5.5 - x) / 9), z]; }, sand, (i, j) => [j * 16, i * 10]);
  grid(1, 1, (i, j) => [lerp(-12, -420, i), -0.5, lerp(-1, 1, j) * lerp(20, 300, i)], look(0x4d6266, KIND.metal, { extra: 0.02 }), (i, j) => [j, i]);
  // A small boat on the sand, leaning on its side, the sand washed up against it
  const wood = look(0x4a3a2c, KIND.wood, { extra: 0.75 }), inner = look(0x2c2119, KIND.wood, { extra: 0.4 }), hull = (u, a, r = 1) => { const w = 0.52 * (1 - Math.abs(u) ** 2.6), y = 0.4 * (1 - Math.cos(a)) * (0.55 + 0.9 * w) * r + 0.2 * u ** 4, x = Math.sin(a) * w * r; return [-9.9 + x * 0.93 - y * 0.36 + 0.1 * u, -0.33 + y * 0.93 + x * 0.36, -2.0 + u * 1.75]; };
  m.skin(Array.from({ length: 9 }, (_, i) => Array.from({ length: 19 }, (_, j) => hull(j / 18 * 2 - 1, lerp(-1.4, 1.4, i / 8)))), wood, { both: true, back: inner });
  for (const e of [-1, 1]) m.tube(Array.from({ length: 13 }, (_, j) => hull((j / 12 * 2 - 1) * 0.985, 1.4 * e, 1.02)), 0.022, 5, wood);
  for (const u of [-0.45, 0.05, 0.5]) m.tube([hull(u, -1.3, 0.97), hull(u, 1.3, 0.97)], 0.03, 5, wood);
  for (const e of [-1, 1]) m.tube([hull(e * 0.97, 0), hull(e * 1.02, 1.2), hull(e * 1.06, 1.55)], 0.03, 5, wood);
  grid(16, 8, (i, j) => { const x = -9.9 + lerp(-0.75, 0.75, j), z = -2.0 + lerp(-1.9, 1.9, i); return [x, -0.3 + 0.13 * Math.exp(-(((x + 9.9) / 0.42) ** 2)) * (1 - Math.abs(lerp(-1, 1, i)) ** 3) - 0.12 * (Math.abs(lerp(-1, 1, j)) ** 2) - 0.09 * Math.abs(lerp(-1, 1, i)) ** 2, z]; }, sand, (i, j) => [i * 4, j * 1.5]);
  // The other shore, four kilometres off, pale in the haze: low land, and gardens of palms
  const far = look(0xb49a84, KIND.plain, { extra: 0 });
  m.skin(Array.from({ length: 2 }, (_, i) => Array.from({ length: 121 }, (_, j) => { const z = lerp(-190, 150, j / 120); return [-400, i ? 0.6 + 2.6 * Math.max(0, Math.sin(z * 0.05 + 1) + 0.5 * Math.sin(z * 0.13)) + 1.1 * Math.abs(Math.sin(z * 1.9)) * Math.max(0, Math.sin(z * 0.031 + 2)) : -1, z]; })), far, { both: true });
}

/** What stands still in it. In the open it is bright; near walls and under things less of the sky arrives, and that is painted in */
function build(material) {
  const m = new Masonry({ x: 0, z: 0 }), at = (x, z, turn = 0) => ({ x, y: 0, z, turn }), rand = mulberry32(8);
  m.foot = 0;
  const grid = (n, k, f, s, uv, both = false) => m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k))), s, { both, at: (i, j) => uv(i / n, j / k) });
  const waves = Array.from({ length: 6 }, () => [rand() * 5 - 2.5, rand() * 5 - 2.5, rand() * 6]), low = (x, z) => waves.reduce((sum, [a, b, c]) => sum + 0.006 * Math.sin(x * a + z * b + c), 0);
  // Trodden earth, darker where one goes and round the fire, sand blown along the fence
  const first = m.position.length / 3;
  grid(84, 84, (i, j) => { const x = lerp(-5.2, 4.4, j), z = lerp(5.4, -4.6, i); return [x, low(x, z) - 0.014, z]; }, look(0xab9068, KIND.earth, { extra: 0.3 }), (i, j) => { const x = j * 9.6, z = i * 10; return [x + 0.45 * Math.sin(z * 0.8 + 1) + 0.2 * Math.sin(z * 1.9 + x), z + 0.45 * Math.sin(x * 0.7 + 2) + 0.2 * Math.sin(x * 2.1 - z)]; });
  for (let i = first; i < m.position.length / 3; i++) {
    const x = m.position[i * 3], z = m.position[i * 3 + 2];
    const k = (1 - 0.6 * near2(x, z, HEARTH.x, HEARTH.z, 0.42)) * (1 - 0.13 * Math.exp(-((z - DOOR - 0.25 * Math.sin(x)) ** 2) / 0.5)) * (0.94 + 0.09 * Math.sin(x * 2.3 + 1.7 * Math.sin(z * 1.9)) * Math.sin(z * 2.7 + x)) * (1 + 0.1 * clamp((-3.6 - x) / 1.2));
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.min(255, Math.round(m.tint[i * 4 + c] * k));
  }
  // The wall to the lane: coral stone under lime that has come off in places, the door in it
  const wall = (x, z0, z1, y0, y1, s, thick = 0) => grid(Math.max(2, Math.round((y1 - y0) / 0.12)), Math.max(2, Math.round(Math.abs(z1 - z0) / 0.12)), (i, j) => [x + thick, lerp(y0, y1, i), lerp(z0, z1, j)], s, (i, j) => [lerp(z0, z1, j) + 4, lerp(y0, y1, i)]);
  const lime = look(0xcdb791, KIND.plaster, { extra: 0.72 }), wood = look(0x5f452b, KIND.wood, { extra: 0.75 }), iron = look(0x2b2420, KIND.metal, { extra: 0.6 }), half = 0.5, high = 1.84, X = WALL, top = 2.45, deep = 0.42;
  const crest = (z) => top + 0.05 * Math.sin(z * 1.7) + 0.03 * Math.sin(z * 4.3 + 1);
  for (const [a, b] of [[-4.6, DOOR - half], [DOOR + half, 5.4]]) grid(21, Math.round((b - a) / 0.12), (i, j) => { const z = lerp(a, b, j); return [X + 0.012 * Math.sin(z * 2.1 + i * 3), crest(z) * i, z]; }, lime, (i, j) => [lerp(a, b, j) + 4, top * i]);
  grid(5, 9, (i, j) => { const z = lerp(DOOR - half, DOOR + half, j); return [X, lerp(high, crest(z), i), z]; }, lime, (i, j) => [j + 9, high + i * 0.6]);
  grid(3, 84, (i, j) => { const z = lerp(-4.6, 5.4, j); return [X + deep * i, crest(z) + 0.03 * Math.sin(Math.PI * i), z]; }, lime, (i, j) => [j * 10, i * deep]);
  grid(8, 60, (i, j) => { const z = lerp(5.4, -4.6, j); return [X + deep, crest(z) * i, z]; }, lime, (i, j) => [j * 10, i * top]); // (its back to the lane, for its shadow)
  for (const e of [-1, 1]) grid(12, 2, (i, j) => [X + 0.2 * (e > 0 ? j : 1 - j), high * i, DOOR + e * half], lime, (i, j) => [j * 0.2, i * high], true);
  grid(2, 5, (i, j) => [X + 0.2 * (1 - i), high, lerp(DOOR - half, DOOR + half, j)], lime, (i, j) => [j, i * 0.2], true);
  for (let i = 0; i < 6; i++) { const a = DOOR - half + i / 6 * 2 * half; grid(8, 2, (u, v) => [X + 0.17 - 0.006 * Math.sin(Math.PI * v), high * u, a + 0.006 + v * (2 * half / 6 - 0.012)], look([0x5f452b, 0x6a4d31, 0x553d26][i % 3], KIND.wood, { extra: 0.8 }), (u, v) => [v * 0.16 + i, u * high]); }
  for (const y of [0.28, 0.98, 1.58]) { m.box(X + 0.145, DOOR, 0, 0.022, half - 0.03, y, y + 0.1, wood); for (let i = 0; i < 6; i++) m.lathe(X + 0.12, DOOR - half + (i + 0.5) / 6 * 2 * half, [[0.016, y + 0.036], [0.012, y + 0.062]], 6, iron); }
  // A bench of masonry along it, with what is put down there
  m.box(X - 0.24, -1.9, 0, 0.24, 1.1, 0, 0.36, lime);
  // The hut, and the fence of palm leaves round the rest
  goods.hut(m, { x: -1.15, y: 0, z: -3.35, turn: 0.04 }, { w: 4.8, d: 2.5, seed: 39 });
  goods.fence(m, { x: X, y: 0, z: -4.1 }, { x: 1.05, y: 0, z: -3.7 }, { h: 2.0, seed: 41 });
  // ...with a gap in it to the west, where one goes down to the shore: two posts, a pole over them, the mat that closes it at night rolled up
  goods.fence(m, { x: -4.7, y: 0, z: -4.2 }, { x: -4.75, y: 0, z: GATE.from }, { h: 1.75, seed: 43 });
  goods.fence(m, { x: -4.75, y: 0, z: GATE.to }, { x: -4.8, y: 0, z: 5.1 }, { h: 1.75, seed: 44 });
  for (const z of [GATE.from, GATE.to]) m.tube([[-4.74, -0.1, z], [-4.75, 1.0, z + 0.015], [-4.74, 2.08, z - 0.01]], (t) => lerp(0.052, 0.042, t), 9, look(0x6d5b45, KIND.pole, { extra: 0.8 }));
  m.tube([[-4.73, 1.97, GATE.from - 0.2], [-4.74, 1.94, (GATE.from + GATE.to) / 2], [-4.73, 1.98, GATE.to + 0.2]], 0.034, 8, look(0x7a664c, KIND.pole, { extra: 0.6 }));
  m.tube([[-4.7, 1.83, GATE.from + 0.05], [-4.69, 1.8, (GATE.from + GATE.to) / 2], [-4.7, 1.84, GATE.to - 0.05]], 0.066, 10, look(0xa38c62, KIND.matting, { extra: 0.6 }));
  beyond(m, grid);
  goods.fence(m, { x: -4.8, y: 0, z: 5.1 }, { x: X, y: 0, z: 5.05 }, { h: 1.8, seed: 47 });
  // Mats to sleep on, and one for the work
  goods.mat(m, at(BEDS.x, BEDS.z, 0.1), { w: 2.3, d: 1.9, seed: 94 });
  goods.mat(m, at(COUNT.x + 0.05, COUNT.z - 0.02, -0.06), { w: 1.7, d: 1.25, seed: 68 });
  // Water jars in the shade of the wall, firewood, baskets, a net to mend, clothes on a line
  goods.jar(m, at(3.45, -3.1), { h: 0.8, stand: true, seed: 33 });
  goods.jar(m, at(2.75, -3.35), { h: 0.56, seed: 35 });
  goods.jar(m, at(3.35, 1.75), { h: 0.62, seed: 38 });
  goods.firewood(m, at(-3.9, 2.6, 1.3), { seed: 8 });
  goods.basket(m, at(3.45, 2.6), { r: 0.32, h: 0.26, seed: 9 });
  goods.basket(m, at(1.75, -3.0), { r: 0.26, h: 0.2, fill: 'onions', seed: 14 });
  goods.nets(m, at(-4.0, -1.2, 1.4), { seed: 25 });
  const line = [[-3.9, 1.95, 3.9], [1.2, 1.9, 4.5]];
  goods.hanging(m, ...line, { drop: 0.75, kind: 'cloth', seed: 5 });
  for (const [x, , z] of line) m.tube([[x, -0.1, z], [x + 0.03, 2.05, z]], 0.032, 6, look(0x7b6547, KIND.pole, { extra: 0.6 }));
  // The town beyond: roofs, a wind tower of the rich
  const roofs = look(0xc2ab84, KIND.plaster, { extra: 0.75 });
  for (const [x, z, w, d, h] of [[9.6, -6.4, 2.6, 2.6, 4.2], [8.4, 5.6, 2.2, 2.6, 3.4], [15, -1.0, 2.4, 3.0, 4.0], [-4.5, -14, 4.0, 3, 3.4], [6.2, -15.5, 2.8, 2.2, 3.7], [-10.5, -12.5, 3, 4, 3.0], [-11, 7.5, 2.6, 4, 2.9], [1, 13, 4, 3, 3.4]]) m.box(x, z, 0.08, w, d, 0, h, roofs);
  // (on one of them the tower that catches the wind for the rooms below, its four openings dark)
  m.box(6.2, -15.5, 0.08, 0.75, 0.75, 3.7, 6.6, roofs);
  for (let i = 0; i < 3; i++) m.box(5.72 + i * 0.48, -14.72, 0.08, 0.15, 0.03, 4.6, 6.2, look(0x2a2018, KIND.dark));
  for (const [x, z, w, h] of [[-6.2, -10.98, 0.3, 2.2], [-3.4, -10.98, 0.3, 2.2], [7.6, -13.28, 0.26, 2.4]]) m.box(x, z, 0.08, w, 0.03, h, h + 0.7, look(0x2a2018, KIND.dark));

  // Less sky arrives at the foot of walls and fences, behind the jars, under the edge of the roof
  for (let i = 0; i < m.position.length / 3; i++) {
    if (m.kind[i * 4] === KIND.flame) continue;
    const [x, y, z] = [m.position[i * 3], m.position[i * 3 + 1], m.position[i * 3 + 2]];
    if (Math.hypot(x, z) > 7.5) continue;
    const foot = (d) => 1 - 0.42 * Math.exp(-Math.max(0, d) / 0.35), up = Math.exp(-y / 0.5);
    const open = lerp(1, foot(WALL - x) * foot(x + 4.7) * foot(z + 2.15) * foot(5 - z), y < 0.05 ? 1 : 0) * (y > 0.05 ? 1 - 0.3 * up : 1);
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.round(m.tint[i * 4 + c] * open);
  }
  return Object.assign(meshOf(m, material, 'Courtyard'), { castShadow: true, receiveShadow: true });
}

/** What stands against the stars to both sides of the gate: the neighbours' houses, a parapet, a wind tower, a palm. Only by night, when nobody sees more of them than that */
function neighbours(material) {
  const m = new Masonry({ x: 0, z: 0 }), wall = look(0x5d5142, KIND.plaster, { extra: 0.6 }), dark = look(0x17120d, KIND.dark), leaf = look(0x1b1c14, KIND.plain, { extra: 0.1 }), lit = look(0xe8923c, KIND.flame, { extra: 0.07 });
  for (const [x, z, w, d, h] of [[-13.6, -4.6, 2.4, 1.9, 2.75], [-16.5, -2.9, 1.6, 1.2, 2.2], [-15.5, 4.2, 2.6, 2.2, 2.5], [-19, 1.9, 2.2, 1.0, 1.9]]) {
    m.box(x, z, 0.06, w, d, -0.8, h, wall);
    m.box(x, z, 0.06, w + 0.04, d + 0.04, h, h + 0.09, wall);
    for (let i = 0; i < 3; i++) m.box(x + w, z + (i - 1) * d * 0.62, 0.06, 0.05, 0.16, h - 1.05, h - 0.45, z === 1.9 && i === 1 ? lit : dark); // (where the neighbour sings a lamp still burns)
  }
  m.box(-14.4, -5.4, 0.06, 0.62, 0.62, 2.7, 4.7, wall);
  for (const e of [-1, 0, 1]) m.box(-13.76, -5.4 + e * 0.36, 0.06, 0.03, 0.11, 3.3, 4.45, dark);
  const P = V(-14.2, 4.6, 0.75), rand = mulberry32(6);
  m.tube([[P.x + 0.5, -0.8, P.z + 0.3], [P.x + 0.24, 1.6, P.z + 0.1], [P.x, P.y, P.z]], (t) => lerp(0.15, 0.1, t), 7, leaf);
  for (let i = 0; i < 17; i++) {
    const a = i * 2.4, up = 0.25 + 0.9 * rand(), long = 1.45 + 0.3 * rand(), at = (t) => [P.x + Math.cos(a) * long * t, P.y + up * t * 1.1 - 1.35 * t * t, P.z + Math.sin(a) * long * t], s = [-Math.sin(a), Math.cos(a)];
    m.skin([-1, 0, 1].map((e) => Array.from({ length: 13 }, (_, j) => { const t = j / 12, p = at(t), w = 0.17 * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.93)) * (j % 2 ? 1 : 0.55); return [p[0] + s[0] * e * w, p[1] - Math.abs(e) * w * 0.7, p[2] + s[1] * e * w]; })), leaf, { both: true });
  }
  return meshOf(m, material, 'Neighbours');
}

const STONES = Array.from({ length: 6 }, (_, i) => { const a = lerp(0.62, -0.72, i / 5); return V(-0.12 + 0.3 * (1 - Math.cos(a)) * 1.5, 0, 0.03 + Math.sin(a) * 0.44); });
const WHOLE = 0.04; // m, how far across a week's rice lies
// A handful carried, and how it runs out between the fingers
const CUP = { thumb: [0.3, 0.42, -0.42, 0.25, 0.3], index: [-0.02, 0.78, 0.95, 0.5], middle: [0, 0.86, 1.0, 0.52], ring: [0.02, 0.92, 1.0, 0.52], little: [0.02, 0.95, 0.95, 0.5] };
const POUR = { thumb: [0.12, 0.05, -0.2, 0.1, 0.15], index: [-0.14, 0.16, 0.3, 0.16], middle: [-0.03, 0.24, 0.34, 0.18], ring: [0.08, 0.3, 0.36, 0.2], little: [0.2, 0.32, 0.36, 0.2] };

/** Fish out of the water an hour ago: silver, wet, small scales in rows that catch the light one by one */
function wetFish() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.35 }), p = positionGeometry, k = 340, row = p.x.mul(k), col = p.z.mul(k * 0.8).add(floor(row).mul(0.5)), scale = vec2(fract(row).sub(0.5), fract(col).sub(0.5)).length();
  mat.name = 'WetFish';
  mat.colorNode = attribute('aTint', 'vec4').rgb.mul(tableNoise(p.xz.mul(130)).x.mul(0.35).add(0.85));
  mat.roughnessNode = tableNoise(p.xz.mul(90)).y.mul(0.14).add(0.17);
  mat.normalNode = bumpNormal(scale.mul(-0.0007).add(tableNoise(p.xz.mul(150)).z.mul(0.0008)));
  return mat;
}

/** Six flat stones for the six weeks until August, a heap of rice at each as far as it lasts, the sack, and a hand that counts it out */
function createWeeks(material, worn, bakery) {
  const group = new THREE.Group(), still = new Masonry({ x: 0, z: 0 }), grain = new Masonry({ x: 0, z: 0 }), rand = mulberry32(19);
  group.name = 'Weeks';
  still.foot = 0;
  // A cloth spread for it, so that no grain is lost
  const cloth = look(0x627684, KIND.cloth, { extra: 0.6 }), n = PHONE ? 26 : 40, over1 = (u, v) => {
    const x = u * 0.37 + 0.02 * Math.sin(v * 5), z = v * 0.56 + 0.02 * Math.sin(u * 4 + 1), edge = Math.max(Math.abs(u), Math.abs(v));
    return [x, 0.006 + 0.0035 * Math.sin(x * 23 + z * 9) * Math.sin(z * 17 - x * 6) + 0.007 * edge ** 6 * (1 + Math.sin(x * 31 + z * 27)), z];
  };
  still.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => {
    return over1(j / n * 2 - 1, 1 - i / n * 2);
  })), cloth, { both: true });
  // A border along all four sides: narrow stripes, sewn on
  for (const [q, wide, tint] of [[0.9, 0.012, 0x4a2220], [0.86, 0.004, 0xc9b27e], [0.84, 0.004, 0x4a2220]]) for (const [ux, uz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    still.skin(Array.from({ length: 2 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => {
      const l = (j / n * 2 - 1) * (q + (ux ? 0.006 : 0.01)), d = q + (i * 2 - 1) * wide / (ux ? 0.74 : 1.12) * 1.4, u = ux ? ux * d : l * uz, v = uz ? uz * d : -l * ux, [x, y, z] = over1(u, v);
      return [x, y + 0.0012, z];
    }).reverse()), look(tint, KIND.cloth, { extra: 0.4 }), { both: true });
  }
  // Pebbles from the beach, flat and worn, no two alike
  STONES.forEach((p, i) => {
    const s = look([0xa39a8b, 0xb0a48f, 0x857c70, 0xb4a992, 0x8f8a82, 0xa08d78][i], KIND.plain, { extra: 0.45 }), k = i * 1.9, long = 0.031 + 0.005 * Math.sin(k), high = 0.011 + 0.003 * Math.sin(k * 1.7), n = PHONE ? 16 : 26;
    const point = (b, c) => { const w = 1 + 0.1 * Math.sin(c * 2 + k) + 0.06 * Math.sin(c * 3 + k * 2) + 0.025 * Math.sin(c * 5 + k * 3); return [p.x - 0.095 + Math.sin(b) ** 0.8 * Math.cos(c) * long * w, high + 0.004 - Math.cos(b) * high * (1 + 0.12 * Math.sin(c * 2 + k * 1.3) * Math.sin(b) ** 2), p.z + Math.sin(b) ** 0.8 * Math.sin(c) * long * w * 0.76]; };
    still.skin(Array.from({ length: n / 2 + 1 }, (_, a) => Array.from({ length: n + 1 }, (_, j) => point(lerp(0.004, Math.PI - 0.004, a / (n / 2)), -j / n * TAU))), s, { closed: true, at: (a, j) => { const [x, , z] = point(lerp(0.004, Math.PI - 0.004, a / (n / 2)), -j / n * TAU); return [x * 1.7 + i, z * 1.7]; } });
  });
  // One heap: a hill with a rough surface and single grains all over and round it
  const rice = look(PHONE ? 0xccba94 : 0xb8a67d, KIND.plain, { extra: 0.05, shade: 0.9 }), hill = (t, a) => { const k = WHOLE * t * (1 + 0.07 * Math.sin(a * 3 + 1) + 0.05 * Math.sin(a * 5)); return [Math.cos(a) * k, 0.006 + 0.026 * (1 - t ** 1.8), Math.sin(a) * k]; };
  const [rings, sides] = PHONE ? [8, 28] : [18, 64], bumps = Array.from({ length: sides * (rings + 1) }, () => rand() * 0.0016);
  grain.skin(Array.from({ length: rings }, (_, i) => { const t = 1 - i / (rings - 1) * 0.99; return Array.from({ length: sides + 1 }, (_, j) => { const [x, y, z] = hill(t, -j / sides * TAU), q = i === rings - 1 ? 0 : bumps[i * sides + j % sides]; return [x * (1 + q * 9), y - 0.0008 - q * (t > 0.97 ? 3 : 1), z * (1 + q * 9)]; }); }), rice, { closed: true });
  // (single grains all over it, and round it fewer and fewer the further they have rolled)
  grains(grain, PHONE ? 480 : 3200, (i) => { const a = rand() * TAU, t = i % 9 ? rand() ** 0.42 : 0.95 - Math.log(1 - 0.95 * rand()) * 0.11, p = hill(Math.min(t, 1), a), o = Math.max(1, t); return [p[0] * o, t > 1 ? 0.0062 : p[1], p[2] * o]; }, rand);
  const heaps = new THREE.InstancedMesh(meshOf(grain, material, 'Heap').geometry, material, 6), size = [0, 0, 0, 0, 0, 0], _m = new THREE.Matrix4(), _p = V(0, 0, 0), _q = new THREE.Quaternion(), _s = V(1, 1, 1), UP = V(0, 1, 0);
  Object.assign(heaps, { name: 'Heaps', castShadow: true, receiveShadow: true, frustumCulled: false });
  // The grains that fall out of the hand
  const FALL = PHONE ? 40 : 130, falls = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.00115, 0).scale(1, 1, 2.4), new THREE.MeshStandardNodeMaterial({ color: 0xded0ac, roughness: 0.7 }), FALL);
  Object.assign(falls, { name: 'Falling', frustumCulled: false, count: 0 });
  // The sack, sunk together because so little is left in it: coarse jute, its mouth turned outwards in a thick soft roll that falls in folds, the last of the rice in it
  const bag = new Masonry({ x: 0, z: 0 }), jute = look(0xa58f66, KIND.cloth, { extra: 0.96, glow: 0.05 }), lining = look(0x8f7b57, KIND.cloth, { extra: 0.96, shade: 0.72 }), cols = PHONE ? 60 : 132, COARSE = 0.8; // (its threads are drawn finer than those of jute)
  const slouch = (a) => 0.16 * Math.sin(a + 2.2) + 0.1 * Math.sin(a * 2 + 0.6) + 0.05 * Math.sin(a * 3 + 1.9);
  const round = (r, y, soft, fall = 0) => Array.from({ length: cols + 1 }, (_, j) => {
    const a = (j % cols) / cols * TAU, folds = 0.55 * Math.sin(a * 6 + 1.2 * Math.sin(a * 2)) + 0.3 * Math.sin(a * 11 + 2.1 + Math.sin(a * 3)) + 0.2 * Math.sin(a * 3 + 0.5), w = 1 + soft * folds + 0.05 * Math.sin(a * 2 + 1);
    return [Math.sin(a) * r * w * 1.1, y * (1 + slouch(a)) - fall * (0.6 + 0.55 * folds + 0.5 * Math.sin(a * 2 + 2.4)), Math.cos(a) * r * w * 0.94];
  });
  const body = [[0.15, 0, 0.03], [0.182, 0.008, 0.045], [0.2, 0.03, 0.04], [0.204, 0.055, 0.045], [0.196, 0.08, 0.06], [0.182, 0.104, 0.075], [0.172, 0.126, 0.08], [0.17, 0.142, 0.07]].map((q) => round(...q));
  const cuff = [[0.196, 0.094, 0.13, 0.03], [0.2, 0.094, 0.13, 0.031], [0.207, 0.099, 0.125, 0.026], [0.21, 0.112, 0.115, 0.018], [0.206, 0.128, 0.1, 0.009], [0.197, 0.145, 0.085, 0.003], [0.185, 0.156, 0.07], [0.173, 0.159, 0.06], [0.162, 0.153, 0.05], [0.155, 0.135, 0.045], [0.151, 0.1, 0.04], [0.148, 0.06, 0.03]].map((q) => round(...q));
  const along = (rows) => { const v = [0]; for (let i = 1; i < rows.length; i++) v.push(v[i - 1] + Math.hypot(...rows[i][0].map((c, k) => c - rows[i - 1][0][k]))); return (i, j) => [j / cols * 1.2 * COARSE, v[i] * COARSE]; };
  bag.skin(body, jute, { closed: true, at: along(body) });
  bag.skin(cuff, jute, { closed: true, both: true, back: lining, at: along(cuff) });
  // The seam: two edges sewn together with thick thread, up the side and over the roll; and the string that ties it when it is full
  const seam = (rows, k) => rows.map((row) => { const j = Math.round(cols * k), p = row[j], q = Math.hypot(p[0], p[2]); return [p[0] * (1 + 0.0035 / q), p[1], p[2] * (1 + 0.0035 / q)]; }), up1 = seam(body.slice(1), 0.09), over2 = seam(cuff.slice(1, 9), 0.09), thread = look(0xc6b68e, KIND.rope, { extra: 0.1 }), stitch = (path) => {
    bag.tube(path, 0.0042, 7, look(0x9a855d, KIND.cloth, { extra: 0.96 }));
    for (let i = 0; i + 1 < path.length; i++) for (const t of [0.25, 0.75]) { const p = path[i].map((c, n) => lerp(c, path[i + 1][n], t)), l = Math.hypot(p[0], p[2]), [ox, oz] = [p[0] / l, p[2] / l]; bag.tube([-1, 0, 1].map((e) => [p[0] - oz * e * 0.0075 + ox * (e ? 0.001 : 0.0052), p[1] + e * 0.0022, p[2] + ox * e * 0.0075 + oz * (e ? 0.001 : 0.0052)]), 0.0011, 5, thread, { caps: false }); }
  };
  stitch(up1);
  stitch(over2);
  // (the string lies slack in the fold under the roll and hangs down in two short ends with a knot in each)
  const cord = look(0xb09a6c, KIND.rope, { extra: 0.15 }), around = (a, out, y) => { const j = Math.round(((a / TAU) % 1 + 1) % 1 * cols), p = body[5][j], q = Math.hypot(p[0], p[2]); return [p[0] * (1 + out / q), y ?? p[1], p[2] * (1 + out / q)]; };
  bag.tube(Array.from({ length: 41 }, (_, i) => around(0.3 + i / 40 * (TAU - 0.35), 0.006, body[5][0][1] * (0.93 + 0.05 * Math.sin(i * 0.9)))), 0.0021, 6, cord);
  for (const [a, drop] of [[0.24, 0.075], [0.06, 0.058]]) {
    const y = body[5][0][1] * 0.95, end = (t) => around(a + 0.12 * Math.sin(t * 2.4) * (a > 0.1 ? 1 : -1), 0.012 + 0.018 * Math.sin(Math.PI * Math.min(1, t * 0.8)), y - drop * t);
    bag.tube(Array.from({ length: 13 }, (_, i) => end(i / 12)), 0.0021, 6, cord);
    bag.tube([end(0.97), end(1.0), end(1.06)], (t) => 0.0045 * Math.sin(Math.PI * (0.2 + 0.7 * t)), 7, cord);
  }
  const left = (x, z) => 0.066 + 0.02 * Math.exp(-((x - 0.03) ** 2 + (z + 0.05) ** 2) / 0.006) - 0.018 * Math.exp(-((x + 0.03) ** 2 + (z - 0.05) ** 2) / 0.004) + 0.0025 * Math.sin(x * 70 + z * 31) * Math.sin(z * 83);
  bag.skin(Array.from({ length: 9 }, (_, i) => Array.from({ length: 25 }, (_, j) => { const a = -j / 24 * TAU, q = 0.16 * Math.max(0.002, 1 - i / 8), x = Math.cos(a) * q * 1.08, z = Math.sin(a) * q * 0.95; return [x, left(x, z) - 0.0012, z]; })), rice, { closed: true });
  grains(bag, PHONE ? 1100 : 8000, () => { const a = rand() * TAU, q = 0.15 * Math.sqrt(rand()), x = Math.cos(a) * q * 1.08, z = Math.sin(a) * q * 0.95; return [x, left(x, z), z]; }, rand);
  const sack = meshOf(bag, material, 'Sack');
  sack.position.set(0.15, 0.004, -0.4);
  sack.scale.setScalar(0.86);
  // Fish on the tray beside the bread
  const plates = new Masonry({ x: 0, z: 0 }), T = V(-0.1, 0, -0.88), D = V(-0.225, 0.006, -0.5);
  plates.lathe(T.x, T.z, [[0.01, 0.02], [0.2, 0.018], [0.245, 0.032], [0.25, 0.038], [0.24, 0.035], [0.197, 0.024], [0.01, 0.026]], 40, look(0x9a865c, KIND.basket, { extra: 0.75 }));
  // (a round plate of tinned copper, its tin worn, the rim rolled over)
  const tinned = look(0x7f7970, KIND.metal, { extra: 0.5 });
  plates.lathe(D.x, D.z, [[0.004, 0.001], [0.088, 0.001], [0.1, 0.005], [0.112, 0.016], [0.124, 0.0205], [0.1275, 0.0225], [0.1272, 0.0255], [0.1235, 0.026], [0.111, 0.0195], [0.099, 0.0085], [0.087, 0.0045], [0.004, 0.0042]].map(([r, y]) => [r, y + D.y]), PHONE ? 36 : 72, tinned, { ribs: 0.5 });
  const tray = meshOf(plates, material, 'Tray'), catch3 = new Masonry({ x: 0, z: 0 });
  goods.catchOf(catch3, { x: 0, y: 0, z: 0 }, { n: 3, long: 0.165, seed: 5 });
  const fish = meshOf(catch3, wetFish(), 'Fish'), pile = bakery.pile(6);
  pile.position.set(T.x, 0.028, T.z);
  pile.scale.setScalar(0.9);
  fish.position.set(D.x, D.y + 0.001, D.z);
  fish.rotation.y = 0.35;
  // Two small coins: annas
  const money = new Masonry({ x: 0, z: 0 });
  for (const [x, z, k] of [[0.02, 0.0, 0], [0.055, 0.014, 1], [0.036, 0.04, 2]]) { const c = look(0x9c958a, KIND.metal, { extra: 0.35 }); money.lathe(x, z, [[0.004, 0.0065 + k * 0.0012], [0.0125, 0.0068 + k * 0.0012], [0.013, 0.0086 + k * 0.0012], [0.011, 0.0092 + k * 0.0012], [0.002, 0.0088 + k * 0.0012]], 20, c); }
  const coins = meshOf(money, material, 'Coins');
  coins.position.set(D.x + 0.02, D.y, D.z + 0.02);
  const solid = meshOf(still, material, 'Cloth'), hand = createHand(-1, { who: 'woman' }), dress = new Masonry({ x: 0, z: 0 });
  sleeve(dress, 5);
  const arm = meshOf(dress, worn, 'Sleeve');
  arm.frustumCulled = false;
  hand.bones[0].add(arm);
  hand.group.scale.setScalar(SIZE);
  for (const o of [solid, sack, tray, fish, coins]) o.castShadow = o.receiveShadow = true;
  group.add(solid, heaps, falls, sack, tray, pile, fish, coins, hand.group);

  const OUT = V(0.34, 0.05, 0.62), wrist = OUT.clone(), goal = V(0, 0, 0), elbow = V(0.62, 0.36, 0.9), _w = V(0, 0, 0), over = V(0, 0, 0), FINGERS = ['index', 'middle', 'ring', 'little'], tips = FINGERS.map(() => V(0, 0, 0)), drops = Array.from({ length: FALL }, (_, i) => ({ t: i / FALL, a: rand() * TAU, r: Math.sqrt(rand()), f: i % 3, u: rand() }));
  let job = null, t = 0, pitch = 0.2, how = 'rest', yaw = Math.PI + 0.3, roll = 0, k = 0;
  const show = () => { size.forEach((v, i) => heaps.setMatrixAt(i, _m.compose(_p.copy(STONES[i]), _q.setFromAxisAngle(UP, i * 1.3), _s.set(Math.cbrt(v) || 1e-5, Math.cbrt(v) || 1e-5, Math.cbrt(v) || 1e-5)))); heaps.instanceMatrix.needsUpdate = true; };
  show();
  return {
    group, hand, stones: STONES, size,
    get busy() { return job !== null; },
    /** A handful of rice from the sack to stone i */
    lay(i) { job = { i }; t = 0; },
    /** Bread and fish on it or not, and how much of them; money beside it */
    serve({ breads = 0, fishes = false, paid = false } = {}) { tray.visible = breads > 0 || fishes; pile.count = breads; pile.visible = breads > 0; fish.visible = fishes; coins.visible = paid; },
    /** Puts the first n heaps there, whole */
    set(n) { size.forEach((_, i) => { size[i] = i < n ? 1 : 0; }); show(); },
    update(dt) {
      t += dt;
      goal.copy(OUT);
      let up = 0.2, pose = 'rest', turn = Math.PI + 0.35, lean = 0, pours = 0;
      if (job) {
        // Into the sack, over to the stone, the fist turns and opens
        const s = STONES[job.i], go = span(0.42, 0.95, t);
        goal.set(0.18, 0.2 - 0.075 * Math.sin(Math.PI * clamp(t / 0.55)), -0.24).lerp(over.set(s.x + 0.106, 0.172 - 0.012 * span(1.1, 1.9, t), s.z + 0.056), go);
        goal.y += 0.05 * Math.sin(Math.PI * go);
        goal.x += 0.006 * Math.sin(t * 13) * span(1.05, 1.3, t);
        up = lerp(0.55, 0.42, go);
        turn = lerp(Math.PI + 0.25, Math.PI + 1.15, go);
        lean = 0.1 * span(0.9, 1.2, t);
        pose = t < 0.3 ? 'reach' : t < 1.0 ? CUP : POUR;
        pours = span(1.0, 1.12, t) * (1 - span(1.95, 2.15, t));
        size[job.i] = Math.max(size[job.i], span(1.08, 2.1, t));
        show();
        if (t > 2.35) job = null;
      }
      const at = STONES[job?.i ?? 0];
      falls.count = pours > 0.05 ? FALL : 0;
      if (falls.count) {
        // (it runs out between the fingers and over their tips, thin and in several threads)
        FINGERS.forEach((name, i) => group.worldToLocal(hand.at(name, tips[i])));
        drops.forEach((d, i) => {
          d.t += dt / 0.15;
          if (d.t > 1) { d.t %= 1; d.a = rand() * TAU; d.r = Math.sqrt(rand()); d.f = Math.floor(rand() * 3); d.u = rand(); }
          const top = 0.034, k = d.t, from = _w.copy(tips[d.f]).lerp(tips[d.f + 1], 0.25 + d.u * 0.5), y0 = from.y + 0.004, l = 0.006 + 0.018 * d.r;
          falls.setMatrixAt(i, _m.compose(_p.set(lerp(from.x, at.x + Math.cos(d.a) * l, k * k), lerp(y0, top - l * 0.6, k * k), lerp(from.z, at.z + Math.sin(d.a) * l, k * k)), _q.setFromAxisAngle(UP, d.a * 3), _s.setScalar(pours)));
        });
        falls.instanceMatrix.needsUpdate = true;
      }
      wrist.lerp(goal, near(dt, 0.075));
      pitch += (up - pitch) * near(dt, 0.1);
      yaw += (turn - yaw) * near(dt, 0.12);
      roll += (lean - roll) * near(dt, 0.09);
      if (pose !== how) { how = pose; k = 0; }
      k += dt;
      hand.group.position.copy(wrist);
      hand.group.rotation.set(pitch, yaw, roll, 'YXZ');
      hand.pose(how, near(dt, how === POUR ? 0.2 : 0.08));
      hand.group.updateWorldMatrix(true, true);
      hand.elbow(group.localToWorld(_w.copy(elbow).add({ x: wrist.x * 0.35, y: 0, z: wrist.z * 0.3 })), -0.2);
    },
    dispose() { hand.dispose(); falls.material.dispose(); }
  };
}

/** Sitting with the arms out for a child: hands [left, right], each [out, up, ahead] */
const open = (hands, chest = 0.2, head = 0.1) => ({ ...sits(hands, chest, head), elbow: [0.9, -0.5, -0.2] });
const REST = [[0.2, 0.24, 0.24], [0.19, 0.24, 0.25]];

/** group: put it into the scene; everything in it is in the yard's metres, `at` gives a place in the world's */
export async function createCourtyard(sky, step) {
  const frame = new THREE.Group(), material = periodMaterial({ own: true }), worn = periodMaterial({ moving: true }), ground = () => 0;
  frame.name = 'Court';
  frame.position.set(AWAY.x, 0, AWAY.z);
  const at = (x, y, z) => V(AWAY.x + x, y, AWAY.z + z), house = build(material), night = stars(PHONE ? 900 : 4200);
  await step?.();
  const bakery = createBakery(material, worn), weeks = createWeeks(material, worn, bakery);
  bakery.group.position.copy(HEARTH);
  bakery.group.rotation.y = -Math.PI / 2; // (she looks to the east, into the sun)
  weeks.group.position.copy(COUNT);
  // A lantern on the mat, for the night: a round tank of tin with a burner on it, a glass one sees the flame through, a hood, two tubes that hold it, a bail
  const box = new Masonry({ x: 0, z: 0 }), LAMP = V(2.05, 0.034, -0.97), L = (r, y, a) => [LAMP.x + Math.cos(a) * r, LAMP.y + y, LAMP.z + Math.sin(a) * r], tin = look(0x6b5b45, KIND.metal, { extra: 0.4 }), brass = look(0x8a6a35, KIND.metal, { extra: 0.35 });
  const turned = (rows, s) => box.lathe(LAMP.x, LAMP.z, rows.map(([r, y]) => [r, LAMP.y + y]), PHONE ? 20 : 40, s, { ribs: 0.5 }), TURN = 0.5;
  turned([[0.058, 0], [0.063, 0.003], [0.065, 0.01], [0.065, 0.036], [0.063, 0.043], [0.052, 0.052], [0.034, 0.058], [0.024, 0.062]], tin);
  turned([[0.024, 0.062], [0.025, 0.074], [0.036, 0.081], [0.046, 0.088], [0.047, 0.094], [0.041, 0.097], [0.012, 0.099]], brass);
  turned([[0.037, 0.216], [0.044, 0.219], [0.045, 0.224], [0.038, 0.229], [0.032, 0.24], [0.034, 0.25], [0.044, 0.254], [0.045, 0.258], [0.034, 0.268], [0.018, 0.276], [0.003, 0.279]], tin);
  for (const e of [0, Math.PI]) box.tube(Array.from({ length: 17 }, (_, i) => { const t = i / 16; return L(0.06 + 0.026 * Math.min(1, Math.sin(Math.PI * clamp(t * 1.02)) * 2.6) - 0.02 * t ** 6, lerp(0.03, 0.262, t), TURN + e); }), 0.0042, 8, tin);
  box.tube(Array.from({ length: 29 }, (_, i) => { const a = i / 28 * Math.PI, r = 0.084 * Math.cos(a); return [LAMP.x + Math.cos(TURN) * r - Math.sin(TURN) * 0.028 * Math.sin(a), LAMP.y + 0.2 + 0.15 * Math.sin(a) ** 0.9, LAMP.z + Math.sin(TURN) * r + Math.cos(TURN) * 0.028 * Math.sin(a)]; }), 0.0017, 6, tin);
  box.tube([L(0, 0.096, 0), L(0, 0.118, 0)], 0.0055, 8, look(0x1c130c, KIND.plain, { extra: 0.1 }));
  for (const [wide, y0, tall, tint, extra] of [[0.0135, 0.112, 0.052, 0xff7a1e, 0.34], [0.0095, 0.116, 0.036, 0xffc061, 0.7], [0.0112, 0.111, 0.012, 0x27437e, 0.2]]) {
    box.skin(Array.from({ length: 9 }, (_, i) => Array.from({ length: 13 }, (_, k) => { const t = i / 8, r = wide * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.88)) ** 0.8 * (1 - 0.55 * t) + 0.0002, a = -k / 12 * TAU, p = L(r, y0 + tall * t, a); return [p[0] + 0.002 * t * t, p[1], LAMP.z + (p[2] - LAMP.z) * 0.62]; })), look(tint, KIND.flame, { extra }), { closed: true });
  }
  const globe = new Masonry({ x: 0, z: 0 }), clear = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false }), rim = dot(normalView, positionViewDirection).abs().oneMinus();
  globe.lathe(LAMP.x, LAMP.z, [[0.04, 0.1], [0.053, 0.122], [0.0565, 0.145], [0.055, 0.168], [0.048, 0.198], [0.041, 0.22]].map(([r, y]) => [r, LAMP.y + y]), 28, look(0xffffff));
  clear.name = 'LampGlass';
  clear.colorNode = vec3(1.0, 0.56, 0.22).mul(rim.mul(rim).mul(1.1).add(0.35));
  clear.opacityNode = rim.pow(2.2).mul(0.6).add(0.07);
  const lantern = meshOf(box, material, 'Lantern');
  lantern.add(Object.assign(new THREE.Mesh(meshOf(globe, material, 'Glass').geometry, clear), { name: 'LampGlass', renderOrder: 3 }));
  const roofs = neighbours(material);
  night.add(roofs);
  frame.add(house, night, bakery.group, weeks.group, lantern);
  frame.updateMatrixWorld(true);
  const role = (outfit, seed, x, z, facing, more) => ({ outfit, seed, x: AWAY.x + x, z: AWAY.z + z, facing, ...more });
  const cast = [
    role('wife', 1912, 0, 0, 0, { pose: 'custom', way: sits(REST.map((h) => [...h])) }),
    role('girl', 1359, 0, 0, 0, { size: 0.66, pose: 'custom', way: sits(REST.map((h) => [...h])) }),
    role('boy', 1307, 0, 0, 0, { size: 0.42, pose: 'stand' })
  ];
  const crowd = createPeople(cast, { heightAt: ground, material: periodMaterial() }), [wife, daughter, son] = crowd.people, group = new THREE.Group();
  son.rig.dress(Object.assign(son.o, BABY));
  wife.rig.cuffs(LONG, 0.088);
  const skirt = createSkirt(material);
  frame.add(skirt);
  const bangles = createBangles(material), sleepers = createSleepers(material, daughter, son, at);
  sleepers.on(false);
  frame.add(sleepers.group);
  // The dish of palm leaf the girl holds out for the bread
  const plaited = new Masonry({ x: 0, z: 0 });
  plaited.lathe(0, 0, [[0.004, 0], [0.12, 0.001], [0.15, 0.012], [0.158, 0.022], [0.15, 0.019], [0.118, 0.008], [0.004, 0.007]], 36, look(0xb39a66, KIND.basket, { extra: 0.6 }));
  const dish = Object.assign(meshOf(plaited, material, 'Dish'), { castShadow: true, receiveShadow: true, visible: false }), _a = V(0, 0, 0), _b = V(0, 0, 0);
  // A blanket folded in four, for the little one to sit on
  const wool = new Masonry({ x: 0, z: 0 }), fold = (i, j, y0, y1, k) => { const u = i * 2 - 1, v = j * 2 - 1, e = Math.max(Math.abs(u), Math.abs(v)); return [0.19 * u + 0.006 * Math.sin(v * 5 + k), lerp(y0, y1, Math.sqrt(Math.max(0, 1 - e ** 7))) - 0.018 * Math.exp(-(u * u + v * v) * 3) * (k > 2 ? 1 : 0), 0.17 * v + 0.006 * Math.sin(u * 6 + k * 2)]; };
  for (let k = 0; k < 4; k++) wool.skin(Array.from({ length: 21 }, (_, i) => Array.from({ length: 21 }, (_, j) => fold(i / 20, 1 - j / 20, k * 0.03 + 0.004, (k + 1) * 0.033, k))), look(k % 2 ? 0x74503a : 0x8a7a5e, KIND.cloth, { extra: 0.9 }), { both: true });
  const blanket = Object.assign(meshOf(wool, material, 'Blanket'), { castShadow: true, receiveShadow: true, visible: false });
  blanket.position.set(0.42, 0, 1.33);
  blanket.rotation.y = 0.2;
  const fires = new Fires({ fires: 3, lamps: 2, sparks: 10, smoke: PHONE ? 12 : 22 });
  const fire = fires.add({ at: at(HEARTH.x, 0.045, HEARTH.z), high: 0.17, wide: 0.13, tongues: 7, smokes: 0.5, strong: 0.7, lamp: 1.2 });
  // (the ends of the palm ribs that stick out on her side burn as well)
  const edge = fires.add({ at: at(HEARTH.x - 0.2, 0.05, HEARTH.z - 0.1), high: 0.13, wide: 0.05, tongues: 4, smokes: 0.3, strong: 0.5 });
  fires.lamps[0].fire = fire;
  const lamp = fires.lamps[1].fire = fires.add({ at: at(LAMP.x, LAMP.y, LAMP.z), high: 0.02, tongues: 0, smokes: 0, strong: 0 });
  fires.wind.set(-0.12, 0, 0.1);
  const people = new Set(crowd.group.children.map((o) => o.material));
  fires.shine([material, ...people].filter((m) => m?.isMeshStandardNodeMaterial), sky.sunLight, sky.hemiLight);
  group.name = 'Courtyard';
  frame.add(blanket);
  group.add(frame, crowd.group, fires.group, bangles.mesh, ...sleepers.worn, dish);
  const ring = (x, z, w, d, h) => outlineCollider(boxRing(AWAY.x + x, AWAY.z + z, 0, w, d), -1, h);
  const colliders = [ring(WALL + 0.21, -2.3, 0.21, 2.3, 2.45), ring(WALL + 0.21, 3.2, 0.21, 2.2, 2.45), ring(WALL + 0.21, DOOR, 0.21, 0.6, 2.45), ring(-1.15, -3.35, 2.4, 1.25, 2.2), ring(2.7, -4.05, 1.3, 0.14, 2.0), ring(-4.72, -2.75, 0.12, 1.4, 1.75), ring(-4.78, 2.68, 0.12, 2.4, 1.75), ring(-0.4, 5.1, 4.4, 0.14, 1.8)];
  return {
    group, frame, crowd, colliders, bakery, weeks, fires, fire, house, sleepers, dish, blanket, skirt, night, wife, daughter, son, bangles, at, centre: { x: AWAY.x, z: AWAY.z },
    /** Somebody sits or stands here from now on. how: 'sits' | 'open' | null for on one's feet */
    put(p, x, z, facing, how = null, hands = REST, chest, head) {
      Object.assign(p, { x: AWAY.x + x, z: AWAY.z + z, facing, hidden: false });
      const was = p.way;
      p.way = how ? (how === 'sits' ? sits : open)(hands.map((h) => [...h]), chest, head) : undefined;
      if (!how) p.rig.reset(p.x, p.z, facing, ground);
      return was;
    },
    /** How strongly the fire burns, 0 .. 1 */
    burn(k) { fire.strong = k; edge.strong = k * 0.85; },
    /** Warm light on faces that have the sun behind them, as from the bright wall opposite: where, and how much */
    bounce(x, y, z, much) { lantern.visible = false; lamp.strong = 1; lamp.lamp = much; lamp.at.copy(at(x, y, z)); },
    /** The lantern beside the beds, and embers that light up more in the dark */
    dark(on) { lamp.at.copy(at(LAMP.x, 0.6, LAMP.z - 0.04)); lantern.visible = on; lamp.strong = on ? 1 : 0; lamp.lamp = on ? 2.0 : 0; fire.lamp = on ? 5 : 1.2; },
    update(dt, elapsed, camera) {
      night.position.set(camera.position.x - AWAY.x, 0, camera.position.z - AWAY.z);
      roofs.position.copy(night.position).negate();
      crowd.update(dt, elapsed, camera, null);
      sleepers.update(dt);
      if (dish.visible) {
        dish.position.copy(daughter.rig.handAt(0, _a)).add(daughter.rig.handAt(1, _b)).multiplyScalar(0.5);
        dish.position.y += 0.004;
        dish.rotation.set(0.04, 0.4, 0.1);
      }
      bangles.mesh.visible = !wife.hidden;
      if (!wife.hidden) bangles.on(wife);
      fires.update(dt, elapsed);
    },
    dispose() { fires.dark(); bakery.dispose(); weeks.dispose(); material.dispose(); }
  };
}

export { BEDS, COUNT, GATE, HEARTH, STONES, WALL };
