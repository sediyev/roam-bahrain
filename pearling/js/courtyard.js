import * as THREE from 'three/webgpu';
import { createHand } from './hands.js';
import { KIND, Masonry, boxRing, look, meshOf, outlineCollider } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { periodMaterial } from './engine/surfaces.js';
import { SIZE, clamp, createBakery, ease, grains, lerp, near, sleeve, span } from './bread.js';
import { Fires } from './fire.js';
import { createPeople } from './people.js';
import * as goods from './props.js';
import { PHONE } from './stage.js';
import { sits, sleeper, stars } from './yard.js';

// The yard of the diver's house in summer, while he is away: they sleep on mats under the sky, bake over three stones, and count. Kin to
// the one in js/yard.js, by day and seen from other sides; it stands alone as well and is shown instead of the town. How it looked in
// there is imagined.
//
// Metres, x to the east, z to the south, y up: the lane's wall with the door in the east, the hut in the north, a fence round the rest.

const TAU = Math.PI * 2, AWAY = { x: -900, z: 700 }, V = (x, y, z) => new THREE.Vector3(x, y, z);
const WALL = 4.0, DOOR = 0.5, HEARTH = V(-0.75, 0.175, 1.55), COUNT = V(-0.35, 0.03, 0.5), BEDS = V(1.2, 0, -1.15);
const near2 = (x, z, a, b, r) => Math.exp(-((x - a) ** 2 + (z - b) ** 2) / (r * r));

/** What stands still in it. In the open it is bright; near walls and under things less of the sky arrives, and that is painted in */
function build(material) {
  const m = new Masonry({ x: 0, z: 0 }), at = (x, z, turn = 0) => ({ x, y: 0, z, turn }), rand = mulberry32(8);
  m.foot = 0;
  const grid = (n, k, f, s, uv, both = false) => m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k))), s, { both, at: (i, j) => uv(i / n, j / k) });
  const waves = Array.from({ length: 6 }, () => [rand() * 5 - 2.5, rand() * 5 - 2.5, rand() * 6]), low = (x, z) => waves.reduce((sum, [a, b, c]) => sum + 0.006 * Math.sin(x * a + z * b + c), 0);
  // Trodden earth, darker where one goes and round the fire, sand blown along the fence
  const first = m.position.length / 3;
  grid(84, 84, (i, j) => { const x = lerp(-5.2, 4.4, j), z = lerp(5.4, -4.6, i); return [x, low(x, z) - 0.014, z]; }, look(0xab9068, KIND.plain, { extra: 0.05 }), (i, j) => [j * 60, i * 62]);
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
  goods.fence(m, { x: -4.7, y: 0, z: -4.2 }, { x: -4.8, y: 0, z: 5.1 }, { h: 1.75, seed: 43 });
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
  for (const [x, z, w, d, h] of [[9.6, -6.4, 2.6, 2.6, 4.2], [8.4, 5.6, 2.2, 2.6, 3.4], [15, -1.0, 2.4, 3.0, 4.0], [-4.5, -14, 4.0, 3, 3.4], [6.2, -15.5, 2.8, 2.2, 3.7], [-12.5, -6, 3, 5, 3.0], [-13, 5, 2.6, 4, 2.9], [1, 13, 4, 3, 3.4]]) m.box(x, z, 0.08, w, d, 0, h, roofs);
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

const STONES = Array.from({ length: 6 }, (_, i) => { const a = lerp(0.62, -0.72, i / 5); return V(-0.12 + 0.3 * (1 - Math.cos(a)) * 1.5, 0, 0.03 + Math.sin(a) * 0.44); });
const WHOLE = 0.04; // m, how far across a week's rice lies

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
  STONES.forEach((p, i) => {
    const s = look([0xa39a8b, 0xb0a48f, 0x958c7e][i % 3], KIND.clay, { extra: 0.35 }), k = i * 1.9, long = 0.03 + 0.006 * Math.sin(k);
    still.skin(Array.from({ length: 8 }, (_, a) => { const b = lerp(0.05, Math.PI - 0.05, a / 7); return Array.from({ length: 17 }, (_, j) => { const c = -j / 16 * TAU, w = 1 + 0.08 * Math.sin(c * 2 + k) + 0.05 * Math.sin(c * 3 + k * 2); return [p.x - 0.095 + Math.sin(b) * Math.cos(c) * long * w, 0.016 - Math.cos(b) * 0.011, p.z + Math.sin(b) * Math.sin(c) * 0.026 * w]; }); }), s, { closed: true });
  });
  // One heap: a hill with a rough surface and single grains all over and round it
  const rice = look(0xd8c9a6, KIND.plain, { extra: 0.12 }), hill = (t, a) => { const k = WHOLE * t * (1 + 0.07 * Math.sin(a * 3 + 1) + 0.05 * Math.sin(a * 5)); return [Math.cos(a) * k, 0.006 + 0.026 * (1 - t ** 1.8), Math.sin(a) * k]; };
  grain.skin([1, 0.75, 0.5, 0.25, 0.04].map((t) => Array.from({ length: 17 }, (_, j) => hill(t, -j / 16 * TAU))), rice, { closed: true });
  grains(grain, PHONE ? 170 : 380, () => { const a = rand() * TAU, t = Math.sqrt(rand()) * 1.3, p = hill(Math.min(t, 1), a), o = Math.max(1, t); return [p[0] * o, p[1], p[2] * o]; }, rand);
  const heaps = new THREE.InstancedMesh(meshOf(grain, material, 'Heap').geometry, material, 6), size = [0, 0, 0, 0, 0, 0], _m = new THREE.Matrix4(), _p = V(0, 0, 0), _q = new THREE.Quaternion(), _s = V(1, 1, 1), UP = V(0, 1, 0);
  Object.assign(heaps, { name: 'Heaps', castShadow: true, receiveShadow: true, frustumCulled: false });
  // The grains that fall out of the hand
  const FALL = PHONE ? 14 : 30, falls = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.0021, 0).scale(0.8, 0.8, 2.2), new THREE.MeshStandardNodeMaterial({ color: 0xded0ac, roughness: 0.7 }), FALL);
  Object.assign(falls, { name: 'Falling', frustumCulled: false, count: 0 });
  // The sack, sunk together because so little is left in it: its mouth rolled down, folds all round, the last of the rice at the bottom
  const bag = new Masonry({ x: 0, z: 0 }), jute = look(0xb29f7a, KIND.basket, { extra: 0 }), lining = look(0x8d7a58, KIND.basket, { extra: 0, shade: 0.8 }), cols = PHONE ? 72 : 144;
  const round = (r, y, fold, k) => Array.from({ length: cols + 1 }, (_, j) => {
    const a = (j % cols) / cols * TAU, w = 1 + fold * (0.5 * Math.sin(a * 5 + k) + 0.35 * Math.sin(a * 9 + k * 2.1) + 0.3 * Math.sin(a * 2 + 1.3) + 0.3 * Math.sin(a * 17 + k * 0.7 + 2 * Math.sin(a * 3)) * (0.6 + 0.4 * Math.sin(a * 2 + k))), h = y * (1 + 0.14 * Math.sin(a * 2 + 0.6) + 0.09 * Math.sin(a + 2.4) + 0.06 * Math.sin(a * 5 + 2 + k) + 0.03 * Math.sin(a * 13 + k * 3));
    return [Math.sin(a) * r * w * 1.08, h, Math.cos(a) * r * w * 0.92];
  });
  const body = [[0.16, 0, 0.05, 0], [0.19, 0.018, 0.08, 0.2], [0.2, 0.045, 0.07, 0.9], [0.185, 0.07, 0.1, 1.5], [0.192, 0.088, 0.08, 2.0], [0.176, 0.112, 0.11, 2.6], [0.19, 0.128, 0.13, 3.1], [0.186, 0.142, 0.12, 3.3], [0.176, 0.15, 0.1, 3.4], [0.167, 0.146, 0.09, 3.5]].map((q) => round(...q));
  bag.skin(body, jute, { closed: true, both: true, at: (i, j) => [j / cols * 5, i * 0.028 * 4.2] });
  bag.skin([[0.167, 0.146, 0.09, 3.5], [0.158, 0.11, 0.07, 3.6], [0.152, 0.07, 0.05, 3.8]].map((q) => round(...q)), lining, { closed: true, both: true, at: (i, j) => [j / cols * 4.5, i * 0.04 * 4.2] });
  const left = (x, z) => 0.066 + 0.02 * Math.exp(-((x - 0.03) ** 2 + (z + 0.05) ** 2) / 0.006) - 0.018 * Math.exp(-((x + 0.03) ** 2 + (z - 0.05) ** 2) / 0.004) + 0.0025 * Math.sin(x * 70 + z * 31) * Math.sin(z * 83);
  bag.skin(Array.from({ length: 9 }, (_, i) => Array.from({ length: 25 }, (_, j) => { const a = -j / 24 * TAU, q = 0.158 * Math.max(0.02, 1 - i / 8), x = Math.cos(a) * q * 1.08, z = Math.sin(a) * q * 0.95; return [x, left(x, z), z]; })), rice, { closed: true });
  grains(bag, PHONE ? 420 : 1300, () => { const a = rand() * TAU, q = 0.152 * Math.sqrt(rand()), x = Math.cos(a) * q * 1.08, z = Math.sin(a) * q * 0.95; return [x, left(x, z), z]; }, rand);
  const sack = meshOf(bag, material, 'Sack');
  sack.position.set(0.2, 0.004, -0.36);
  // Fish on the tray beside the bread
  const plates = new Masonry({ x: 0, z: 0 }), T = V(-0.1, 0, -0.72);
  plates.lathe(T.x, T.z, [[0.01, 0.02], [0.2, 0.018], [0.245, 0.032], [0.25, 0.038], [0.24, 0.035], [0.197, 0.024], [0.01, 0.026]], 40, look(0xb39a66, KIND.basket, { extra: 0.5 }));
  const tray = meshOf(plates, material, 'Tray'), catch3 = new Masonry({ x: 0, z: 0 });
  goods.catchOf(catch3, { x: 0, y: 0, z: 0 }, { n: 3, long: 0.2, seed: 5 });
  const fish = meshOf(catch3, material, 'Fish'), pile = bakery.pile(6);
  pile.position.set(T.x, 0.028, T.z);
  pile.scale.setScalar(0.9);
  fish.position.set(T.x + 0.02, 0.064, T.z + 0.01);
  // Two small coins: annas
  const money = new Masonry({ x: 0, z: 0 });
  for (const [x, z, k] of [[0.02, 0.0, 0], [0.055, 0.014, 1], [0.036, 0.04, 2]]) { const c = look(0x9c958a, KIND.metal, { extra: 0.35 }); money.lathe(x, z, [[0.004, 0.0065 + k * 0.0012], [0.0125, 0.0068 + k * 0.0012], [0.013, 0.0086 + k * 0.0012], [0.011, 0.0092 + k * 0.0012], [0.002, 0.0088 + k * 0.0012]], 20, c); }
  const coins = meshOf(money, material, 'Coins');
  coins.position.set(-0.24, 0.004, -0.5);
  const solid = meshOf(still, material, 'Cloth'), hand = createHand(-1, { caps: false }), dress = new Masonry({ x: 0, z: 0 });
  sleeve(dress, 5);
  const arm = meshOf(dress, worn, 'Sleeve');
  arm.frustumCulled = false;
  hand.bones[0].add(arm);
  hand.group.scale.setScalar(SIZE);
  for (const o of [solid, sack, tray, fish, coins]) o.castShadow = o.receiveShadow = true;
  group.add(solid, heaps, falls, sack, tray, pile, fish, coins, hand.group);

  const OUT = V(0.34, 0.05, 0.62), wrist = OUT.clone(), goal = V(0, 0, 0), elbow = V(0.62, 0.36, 0.9), _w = V(0, 0, 0), over = V(0, 0, 0), drops = Array.from({ length: FALL }, (_, i) => ({ t: i / FALL, a: rand() * TAU, r: Math.sqrt(rand()) }));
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
        goal.set(0.22, 0.2 - 0.07 * Math.sin(Math.PI * clamp(t / 0.5)), -0.23).lerp(over.set(s.x + 0.035, 0.105, s.z + 0.115), go);
        goal.y += 0.05 * Math.sin(Math.PI * go);
        up = lerp(0.55, 0.35, go);
        turn = lerp(Math.PI + 0.25, Math.PI + 0.3, go);
        lean = -0.55 * span(0.9, 1.15, t);
        pose = t < 0.28 ? 'reach' : t < 1.0 ? 'fist' : 'grip';
        pours = span(0.98, 1.1, t) * (1 - span(1.5, 1.7, t));
        size[job.i] = Math.max(size[job.i], span(1.02, 1.7, t));
        show();
        if (t > 1.85) job = null;
      }
      const at = STONES[job?.i ?? 0];
      falls.count = pours > 0.05 ? FALL : 0;
      if (falls.count) {
        drops.forEach((d, i) => {
          d.t = (d.t + dt / 0.13) % 1;
          const h = 0.085 * (1 - d.t * d.t) + 0.012, r = 0.004 + 0.011 * d.r * (0.4 + d.t);
          falls.setMatrixAt(i, _m.compose(_p.set(at.x + Math.cos(d.a) * r, h, at.z + Math.sin(d.a) * r), _q.setFromAxisAngle(UP, d.a * 3), _s.setScalar(pours)));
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
      hand.pose(how, near(dt, 0.07));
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
  const at = (x, y, z) => V(AWAY.x + x, y, AWAY.z + z), house = build(material), night = stars();
  await step?.();
  const bakery = createBakery(material, worn), weeks = createWeeks(material, worn, bakery);
  bakery.group.position.copy(HEARTH);
  bakery.group.rotation.y = -Math.PI / 2; // (she looks to the east, into the sun)
  weeks.group.position.copy(COUNT);
  // The children asleep, where they lie
  const beds = new Masonry({ x: 0, z: 0 });
  sleeper(beds, { x: BEDS.x + 0.12, z: BEDS.z - 0.28 }, 0.16, 0.72, 0x8d8478, 7, 1.25);
  sleeper(beds, { x: BEDS.x + 0.2, z: BEDS.z + 0.42 }, 0.05, 0.5, 0x7a5f55, 12, 1.6);
  const asleep = meshOf(beds, material, 'Asleep');
  asleep.castShadow = asleep.receiveShadow = true;
  // A lantern on a box, for the night
  const box = new Masonry({ x: 0, z: 0 }), LAMP = V(0.72, 0.36, -0.12);
  box.box(LAMP.x, LAMP.z, 0.4, 0.14, 0.11, 0, 0.19, look(0x2e2115, KIND.wood, { extra: 0.6 }), { bottom: true });
  goods.lantern(box, { x: LAMP.x, y: 0.61, z: LAMP.z }, { seed: 5 });
  const lantern = meshOf(box, material, 'Lantern');
  frame.add(house, night, bakery.group, weeks.group, asleep, lantern);
  frame.updateMatrixWorld(true);
  const role = (outfit, seed, x, z, facing, more) => ({ outfit, seed, x: AWAY.x + x, z: AWAY.z + z, facing, ...more });
  const cast = [
    role('wife', 1912, 0, 0, 0, { pose: 'custom', way: sits(REST.map((h) => [...h])) }),
    role('girl', 1359, 0, 0, 0, { size: 0.66, pose: 'custom', way: sits(REST.map((h) => [...h])) }),
    role('boy', 1307, 0, 0, 0, { size: 0.42, pose: 'stand' })
  ];
  const crowd = createPeople(cast, { heightAt: ground, material: periodMaterial() }), [wife, daughter, son] = crowd.people, group = new THREE.Group();
  son.rig.dress({ ...son.o, headScale: 1.85, girth: 1.22 }); // (one and a half years old: the head a quarter of him)
  Object.assign(son.o, { headScale: 1.85, girth: 1.22 });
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
  group.add(frame, crowd.group, fires.group);
  const ring = (x, z, w, d, h) => outlineCollider(boxRing(AWAY.x + x, AWAY.z + z, 0, w, d), -1, h);
  const colliders = [ring(WALL + 0.21, -2.3, 0.21, 2.3, 2.45), ring(WALL + 0.21, 3.2, 0.21, 2.2, 2.45), ring(WALL + 0.21, DOOR, 0.21, 0.6, 2.45), ring(-1.15, -3.35, 2.4, 1.25, 2.2), ring(2.7, -4.05, 1.3, 0.14, 2.0), ring(-4.75, 0.4, 0.14, 4.8, 1.75), ring(-0.4, 5.1, 4.4, 0.14, 1.8)];
  return {
    group, frame, crowd, colliders, bakery, weeks, fires, fire, house, asleep, night, wife, daughter, son, at, centre: { x: AWAY.x, z: AWAY.z },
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
    /** The lantern beside the beds, and embers that light up more in the dark */
    dark(on) { lantern.visible = on; lamp.strong = on ? 1 : 0; lamp.lamp = on ? 4.6 : 0; fire.lamp = on ? 5 : 1.2; },
    ahead(on) { group.visible = on; for (const o of [house, asleep]) o.frustumCulled = !on; },
    update(dt, elapsed, camera) {
      night.position.set(camera.position.x - AWAY.x, 0, camera.position.z - AWAY.z);
      crowd.update(dt, elapsed, camera, null);
      fires.update(dt, elapsed);
    },
    dispose() { fires.dark(); bakery.dispose(); weeks.dispose(); material.dispose(); }
  };
}

export { BEDS, COUNT, HEARTH, STONES, WALL };
