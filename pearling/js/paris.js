import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, dot, exp, float, floor, fract, fwidth, length, lights, max, min, mix, normalize, positionLocal, positionWorld, sin, smoothstep, step, uniform, uniformArray, uv, varying, vec2, vec3, vec4
} from 'three/tsl';
import { KIND, Masonry, look, lerp } from './engine/shapes.js';
import { hash2D, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { periodMaterial } from './engine/surfaces.js';
import { ladyCoat, overcoat, sleeves, wears } from './coats.js';
import { createPeople } from './people.js';
import { roomMaterial } from './room.js';
import { TONES, nacre } from './sieves.js';
import { PHONE } from './stage.js';

// Where the pearl goes: its way to Paris stitched in gold on dark velvet, and the window of a jeweller there on a winter evening with
// wet snow, electric light and people who stop. The shop has no name; it and everything in it are made up. What is known: that the
// great jewellers of Paris bought in the Gulf, and that one could see electric light in their windows long before 1912.
//
// Metres of its own: the glass stands at z = 0, the street before it (+z), the shop behind.

const TAU = Math.PI * 2, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const PANE = { x: [-0.92, 0.92], y: [0.7, 1.94] }, DESK = 0.8, BULBS = [-0.72, -0.36, 0, 0.36, 0.72], BULB = { y: 1.82, z: -0.12 };
const BIG = 1.6, BUST = { x: 0, y: DESK + 0.075, z: -0.32 }; // (it stands on a low step of velvet, near the glass)
const LADY = { x: -0.7, z: 0.38 }; // where she stands, close to the glass
const _V = new THREE.Vector3();

// --- The bust and what hangs on it --------------------------------------------------------------------------------------------------------

const GIRTH = [[0, 0.092, 0.05], [0.02, 0.112, 0.06], [0.06, 0.137, 0.073], [0.11, 0.158, 0.082], [0.155, 0.166, 0.082], [0.188, 0.153, 0.075], [0.213, 0.121, 0.067], [0.236, 0.087, 0.06], [0.262, 0.064, 0.055], [0.295, 0.054, 0.051], [0.335, 0.052, 0.05], [0.37, 0.056, 0.053]].map((row) => row.map((v) => v * BIG));
/** Half width and half depth of the velvet bust at a height over its foot */
function girthAt(y) {
  const rows = GIRTH;
  let i = 0;
  while (i < rows.length - 2 && y > rows[i + 1][0]) i++;
  const p = [rows[Math.max(0, i - 1)], rows[i], rows[i + 1], rows[Math.min(rows.length - 1, i + 2)]], h = p[2][0] - p[1][0], t = clamp((y - p[1][0]) / h);
  return [1, 2].map((k) => {
    // (round through the rows, whatever their distance)
    const m = (a, b) => (b[k] - a[k]) / Math.max(1e-6, b[0] - a[0]) * h, m0 = m(p[0], p[2]), m1 = m(p[1], p[3]), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p[1][k] + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * p[2][k] + (t3 - t2) * m1;
  });
}
const lean = (y) => 0.05 * BIG - y * 0.24; // (it leans back a little)
/** The front of the velvet at (x, y) */
const frontAt = (x, y) => { const [w, d] = girthAt(y); return lean(y) + d * Math.sqrt(Math.max(0, 1 - Math.min(1, Math.abs(x) / w) ** 2.4)); };

/** Half a necklace, from its lowest point up to the side of the neck, and on behind it */
const hangs = (wide, low, top) => (t) => { const a = Math.min(t, Math.PI / 2); return [wide * Math.sin(a), top - (top - low) * Math.cos(a) + Math.max(0, t - a) * 0.015]; };
/** Pearls on a thread: from the middle to both sides, each touching the next. curve(t): [x, y] on the bust, t from 0 at the lowest point */
function strand(curve, sizes) {
  const out = [];
  for (const side of [1, -1]) {
    let t = 0, last = null;
    sizes.forEach((size, i) => {
      const r = size / 2000;
      if (i) for (let far = last.r + r + 0.00025; t < 3.3; t += 0.002) { const p = at(t, r); if (Math.hypot(p[0] - last.p[0], p[1] - last.p[1], p[2] - last.p[2]) >= far) break; }
      const p = at(t, r);
      last = { p, r };
      if (i || side > 0) out.push({ p: [p[0] * side, p[1], p[2]], r });
    });
  }
  return out;
  function at(t, r) {
    const [x, y] = curve(t), [w] = girthAt(y), over = Math.abs(x) > w * 0.999;
    return [over ? Math.sign(x) * (w + r * 0.6) : x, y, over ? lean(y) - Math.max(0, t - Math.PI / 2) * 0.06 : frontAt(x, y) + r * 0.92];
  }
}

// --- The window --------------------------------------------------------------------------------------------------------------------------------

/** hero: { size, tone } */
async function createParis(tale, origin, hero) {
  const group = new THREE.Group(), from = vec3(origin.x, origin.y, origin.z), here = positionWorld.sub(from), rand = mulberry32(1913), of = (a, b) => lerp(a, b, rand());
  group.name = 'Paris';
  group.position.copy(origin);
  const u = { time: uniform(0), glow: uniform(0), street: uniform(0.0) }, on = uniformArray(BULBS.map(() => 0), 'float');
  const warm = new THREE.Color(0xffc787);
  // The evening is blue: what is left of the day over the roofs, and a gas lamp a few steps on. In the window there is only a trace of it
  const hemi = new THREE.HemisphereLight(0x4a94d8, 0x2f5068, 0.78), dim = new THREE.HemisphereLight(0x5a6c8c, 0x2a2420, 1.2), keys = [-0.4, 0.4].map((x) => { const l = new THREE.PointLight(warm, 0, 6, 1.8); l.position.copy(origin).add(_V.set(x, 1.74, 0.02)); return l; }), gas = new THREE.PointLight(0xffb868, 0, 12, 1.5);
  gas.position.copy(origin).add(_V.set(2.3, 2.7, 2.5));
  const out = new THREE.PointLight(warm, 0, 14, 1.6); // what falls through the glass on the pavement and on those who stop
  out.position.copy(origin).add(_V.set(0, 1.55, 0.12));
  for (const l of [hemi, dim, ...keys, out, gas]) l.updateMatrixWorld();
  const inside = lights([dim, ...keys]), faint = lights([dim]), outside = lights([hemi, out, gas]);

  await tale.step('A street in winter');
  const make = (furnish, node, name) => {
    const m = new Masonry({ x: 0, z: 0 });
    m.casting = false;
    furnish(m);
    for (let i = 0; i < m.position.length / 3; i++) { m.tint[i * 4 + 3] = 255; if (!m.kind[i * 4 + 2]) m.kind[i * 4 + 2] = 200; }
    const mat = roomMaterial({ hemi, lamp: { painted: () => keys[0], power: float(1) } });
    mat.lightsNode = node;
    mat.name = name;
    const mesh = new THREE.Mesh(m.geometry(), mat);
    mesh.name = name;
    group.add(mesh);
    return mesh;
  };
  const grid = (n, k, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k)));
  const velvet = look(0x070d30, KIND.cloth, { extra: 0.12 }), wine = look(0x2e0812, KIND.cloth, { extra: 0.9 }), wood = look(0x24473a, KIND.wood, { extra: 0.1 }), panel = look(0x32604e, KIND.wood, { extra: 0.1 }), gilt = look(0xd0a04a, KIND.metal, { extra: 0.15 }), stone = look(0x8d8578, KIND.plaster), marble = look(0xb9b2a6, KIND.plain, { extra: 0.9 });

  make((m) => {
    // The desk in the window: marble, on it steps of dark velvet, a curtain of velvet behind
    m.box(0, -0.45, 0, 0.98, 0.45, 0.7, DESK - 0.02, marble);
    m.skin(grid(26, 40, (i, j) => {
      const x = lerp(-0.93, 0.93, j), s = i / 26 * 1.0, z = -0.04 - Math.min(s, 0.86), up = s > 0.52 ? Math.min(0.09, (s - 0.52) * 3) : 0;
      return [x, DESK + up + 0.0035 * Math.sin(x * 14 + z * 5) * Math.sin(z * 11) + 0.006 * Math.max(0, Math.sin(x * 5 - z * 9)) ** 8, z];
    }), velvet, { at: (i, j) => [j * 0.046, i * 0.038] });
    // (few deep folds, each a little different, gathered at the top; over them a pelmet in three swags with a fringe of gold)
    m.skin(grid(18, 170, (i, j) => { const x = lerp(-1.0, 1.0, j), y = lerp(DESK, 2.0, i), a = x * 17 + Math.sin(x * 6 + 0.6) * 0.9 + 0.12 * Math.sin(y * 5 + x * 9), f = Math.sin(a), deep = 0.052 * (0.8 + 0.2 * Math.sin(x * 11)) * (1 - 0.35 * i); return [x + 0.018 * Math.sin(a * 2), y, -0.83 + deep * Math.sign(f) * Math.abs(f) ** 0.75 + 0.007 * Math.sin(a * 3 + y * 2)]; }), wine, { at: (i, j) => [j * 0.12, i * 0.05] });
    for (let k = 0; k < 3; k++) { const x0 = -0.96 + k * 0.64, hem = (j) => 0.1 + 0.075 * Math.sin(Math.PI * j) ** 0.8; m.skin(grid(9, 26, (i, j) => [x0 + j * 0.64, 2.0 - i * hem(j), -0.68 + 0.012 * Math.sin(i * 15 - 2.2 * Math.sin(Math.PI * j)) * Math.sin(Math.PI * j) ** 0.5 + 0.03 * Math.sin(Math.PI * j)]), wine, { at: (i, j) => [j * 0.05, i * 0.03], both: true }); m.tube(Array.from({ length: 27 }, (_, j) => [x0 + j / 26 * 0.64, 2.0 - hem(j / 26) - 0.006, -0.68 + 0.03 * Math.sin(Math.PI * j / 26)]), (t) => 0.0075 + 0.002 * Math.sin(t * 400), 6, look(0xb98a34, KIND.rope), { caps: false }); }
    // The step the bust stands on
    m.lathe(BUST.x, BUST.z, [[0.235, DESK], [0.235, DESK + 0.05], [0.226, DESK + 0.062], [0.21, DESK + 0.069], [0, DESK + 0.072]], 40, velvet);
    for (const s of [-1, 1]) m.skin(grid(4, 6, (i, j) => [s * 0.97, lerp(0.7, 2.0, i), -0.9 * j]), look(0x2a221c, KIND.wood, { extra: 0.3 }), { at: (i, j) => [j * 0.6, i * 0.4] });
    m.box(0, -0.45, 0, 1.0, 0.47, 1.995, 2.06, look(0x2a221c, KIND.wood, { extra: 0.3 }), { bottom: true });
    // The bust
    m.skin(grid(44, 56, (i, j) => { const y = i * 0.37 * BIG, [w, d] = girthAt(y), a = j * TAU, sq = (v) => Math.sign(v) * Math.abs(v) ** 0.86; return [BUST.x + sq(Math.cos(a)) * w, BUST.y + y, BUST.z + lean(y) + sq(Math.sin(a)) * d]; }), velvet, { at: (i, j) => [j * 0.018, i * 0.01], closed: true });
    m.skin([1, 0.7, 0.3, 0].map((k) => Array.from({ length: 25 }, (_, j) => { const top = 0.37 * BIG, [w, d] = girthAt(top), a = j / 24 * TAU; return [BUST.x + Math.cos(a) * w * k, BUST.y + top + 0.01 * (1 - k * k), BUST.z + lean(top) + Math.sin(a) * d * k]; })), velvet, { at: (i, j) => [j * 0.01, i * 0.01] });
    // Beside it a long case with rows of pearls, and a small stand for a pair of drops
    const tray = (x, z, w, d, turn) => { const c = Math.cos(turn), s = Math.sin(turn); m.skin(grid(10, 8, (i, j) => { const a = (j - 0.5) * w, b = (0.5 - i) * d, y = DESK + 0.012 + i * 0.05; return [x + a * c + b * s, y + 0.0025 * Math.sin(i * 10 / 10 * TAU * 5), z - a * s + b * c]; }), look(0x191722, KIND.cloth, { extra: 0.6 }), { at: (i, j) => [j * 0.03, i * 0.02] }); m.box(x, z, -turn, w / 2 + 0.012, d / 2 + 0.012, DESK, DESK + 0.012, look(0x3c1614, KIND.wood, { extra: 0.05 })); };
    tray(-0.5, -0.27, 0.3, 0.17, 0.25); tray(0.52, -0.25, 0.2, 0.13, -0.3);
    m.lathe(0.33, -0.5, [[0.045, DESK + 0.09], [0.047, DESK + 0.1], [0.012, DESK + 0.112], [0.006, DESK + 0.14], [0.005, DESK + 0.24], [0.009, DESK + 0.25], [0, DESK + 0.256]], 24, gilt);
    m.tube([[0.27, DESK + 0.236, -0.5], [0.33, DESK + 0.244, -0.5], [0.39, DESK + 0.236, -0.5]], 0.0022, 8, gilt);
    // The rail with the lamps: small bulbs under shades of brass
    m.tube([[-0.93, BULB.y + 0.1, BULB.z - 0.03], [0.93, BULB.y + 0.1, BULB.z - 0.03]], 0.007, 8, gilt);
    for (const x of BULBS) { m.lathe(x, BULB.z, [[0.052, BULB.y - 0.006], [0.05, BULB.y + 0.012], [0.034, BULB.y + 0.045], [0.014, BULB.y + 0.062], [0.012, BULB.y + 0.09], [0, BULB.y + 0.095]], 20, gilt); }
  }, inside, 'Window');

  make((m) => {
    // The front of the shop: painted wood, stone beside and over it
    const [x0, x1] = PANE.x, [y0, y1] = PANE.y;
    const slab = (a0, a1, b0, b1, z, deep, s, at = 9) => { m.box((a0 + a1) / 2, z - deep / 2, 0, (a1 - a0) / 2, deep / 2, b0, b1, s, { bottom: true }); void at; };
    slab(x0 - 0.05, x1 + 0.05, 0.12, y0 - 0.05, 0.04, 0.2, wood); slab(x0 - 0.12, x1 + 0.12, 0, 0.12, 0.08, 0.3, look(0x6b665e, KIND.plaster));
    slab(x0 - 0.05, x1 + 0.05, 0.12, 0.17, 0.062, 0.05, wood); slab(x0 - 0.05, x1 + 0.05, 0.165, 0.18, 0.052, 0.05, panel);
    // A sill of brass, worn bright, over a rounded moulding
    const brass = look(0xd8a94e, KIND.metal, { extra: 0.12 }), roll = (x2, x3, y, z, r2, s) => m.tube([[x2, y, z], [x3, y, z]], r2, 10, s);
    slab(x0 - 0.07, x1 + 0.07, y0 - 0.04, y0, 0.095, 0.17, brass); roll(x0 - 0.06, x1 + 0.06, y0 - 0.062, 0.066, 0.02, wood); roll(x0 - 0.05, x1 + 0.05, y0 - 0.1, 0.045, 0.009, gilt);
    slab(x0 - 0.05, x1 + 0.05, y1, y1 + 0.05, 0.05, 0.2, wood); roll(x0 - 0.02, x1 + 0.02, y1 + 0.004, 0.052, 0.011, gilt);
    for (const x of [x0, x1]) { m.tube([[x, y0, 0.05], [x, y1, 0.05]], 0.014, 8, wood); m.tube([[x - Math.sign(x) * 0.016, y0, 0.044], [x - Math.sign(x) * 0.016, y1, 0.044]], 0.0045, 6, gilt); }
    // Panels below it: a field that stands out in a frame, each edge slanting
    const field = (a0, a1, b0, b1, z, s) => { const rows = [[0, 0], [0.012, 0.016], [0.026, 0.016], [0.034, 0.004], [0.05, 0.004], [0.085, 0.02], [0.6, 0.02]].map(([k, d]) => { const q = Math.min(k, (a1 - a0) / 2 - 0.001), h = Math.min(k, (b1 - b0) / 2 - 0.001); return [[a0 + q, b0 + h, z + d], [a1 - q, b0 + h, z + d], [a1 - q, b1 - h, z + d], [a0 + q, b1 - h, z + d], [a0 + q, b0 + h, z + d]]; }); for (let k = 0; k < rows.length - 1; k++) for (let e = 0; e < 4; e++) { const q = [rows[k][e], rows[k][e + 1], rows[k + 1][e + 1], rows[k + 1][e]], n = [[0, -1], [1, 0], [0, 1], [-1, 0]][e], d = rows[k + 1][0][2] - rows[k][0][2], w = Math.max(1e-3, rows[k + 1][0][0] - rows[k][0][0]), l = Math.hypot(d, w); m.face3(q, [n[0] * d / l, n[1] * d / l, w / l], s, q.map(([x, y]) => [x * 3, y])); } };
    for (let i = 0; i < 4; i++) { const w = (x1 - x0) / 4, a = x0 + i * w; field(a + 0.03, a + w - 0.03, 0.2, y0 - 0.125, 0.041, panel); }
    // Pilasters, the long board over it with the name of the goods in gilt letters, and a cornice
    for (const x of [x0 - 0.17, x1 + 0.17, x1 + 1.27]) {
      slab(x - 0.12, x + 0.12, 0, 2.14, 0.09, 0.2, wood); slab(x - 0.14, x + 0.14, 0, 0.3, 0.11, 0.2, wood); slab(x - 0.14, x + 0.14, 2.06, 2.16, 0.12, 0.2, wood); roll(x - 0.14, x + 0.14, 2.05, 0.1, 0.012, gilt);
      field(x - 0.09, x + 0.09, 0.36, 2.0, 0.091, panel);
    }
    slab(x0 - 0.29, x1 + 1.41, 2.16, 2.5, 0.07, 0.2, wood);
    for (const y of [2.2, 2.455]) roll(x0 - 0.2, x1 + 1.32, y, 0.072, 0.005, gilt);
    // (no firm: what one can buy here, fine pearls)
    const FONT = { P: [0.6, [[0, 0], [0, 1]], [[0, 1], [0.36, 1], [0.54, 0.92], [0.6, 0.76], [0.54, 0.6], [0.36, 0.51], [0, 0.51]]], E: [0.54, [[0.54, 0], [0, 0], [0, 1], [0.54, 1]], [[0, 0.53], [0.42, 0.53]]], R: [0.62, [[0, 0], [0, 1]], [[0, 1], [0.36, 1], [0.54, 0.92], [0.6, 0.76], [0.54, 0.6], [0.36, 0.51], [0, 0.51]], [[0.3, 0.51], [0.62, 0]]], L: [0.5, [[0, 1], [0, 0], [0.5, 0]]], F: [0.52, [[0, 0], [0, 1], [0.52, 1]], [[0, 0.53], [0.4, 0.53]]], I: [0.0, [[0, 0], [0, 1]]], N: [0.62, [[0, 0], [0, 1]], [[0, 1], [0.62, 0]], [[0.62, 0], [0.62, 1]]],
      S: [0.56, [[0.53, 0.84], [0.42, 0.96], [0.27, 1], [0.12, 0.96], [0.03, 0.85], [0.03, 0.71], [0.12, 0.6], [0.28, 0.53], [0.44, 0.44], [0.54, 0.32], [0.54, 0.16], [0.44, 0.04], [0.28, 0], [0.12, 0.03], [0, 0.16]]], ' ': [0.35], 1: [0.2, [[0, 0.8], [0.2, 1], [0.2, 0]]], 2: [0.5, [[0, 0.78], [0.08, 0.93], [0.25, 1], [0.42, 0.93], [0.49, 0.77], [0.42, 0.58], [0, 0], [0.52, 0]]] };
    const write = (text, x, y, z, high, thick) => { const wide = [...text].reduce((sum, c) => sum + FONT[c][0] + 0.32, -0.32) * high; let at = x - wide / 2; for (const c of text) { const [w, ...lines] = FONT[c]; for (const line of lines) m.tube(line.map(([a, b]) => [at + a * high, y + b * high, z]), thick, 6, look(0xf0bd58, KIND.metal, { extra: 0.05 })); at += (w + 0.32) * high; } };
    write('PERLES FINES', 0, 2.25, 0.078, 0.155, 0.0105);
    [[2.5, 0.12, 0.05], [2.55, 0.17, 0.035], [2.585, 0.21, 0.05]].forEach(([y, z, h]) => slab(x0 - 0.32, x1 + 1.44, y, y + h, z, 0.3, wood));
    // The door beside it, its blind down, and the number of the house
    const d0 = x1 + 0.31, d1 = x1 + 1.13;
    slab(d0, d1, 0, 0.9, 0.0, 0.05, wood); field(d0 + 0.12, d1 - 0.12, 0.2, 0.82, 0.001, panel); slab(d0, d0 + 0.09, 0, 2.14, 0.01, 0.06, wood); slab(d1 - 0.09, d1, 0, 2.14, 0.01, 0.06, wood); slab(d0, d1, 1.98, 2.14, 0.01, 0.06, wood);
    m.tube([[d0 + 0.05, 0.95, 0.05], [d0 + 0.05, 1.32, 0.05]], 0.011, 8, gilt); write('12', (d0 + d1) / 2, 2.02, 0.016, 0.08, 0.006);
    slab(d0, d1, 0, 0.14, 0.2, 0.3, look(0x6a645a, KIND.plaster));
    // The house: courses of cut stone
    const course = (a0, a1, b0, b1) => { let k = 0; for (let y = b0; y < b1 - 0.05; y += 0.36, k++) for (let x = a0 - (k % 2) * 0.4; x < a1; x += 0.8) { const p = Math.max(a0, x), q = Math.min(a1, x + 0.785); if (q - p > 0.05) slab(p, q, y, Math.min(b1, y + 0.347), 0.05 + of(-0.004, 0.004), 0.1, { ...stone, tint: stone.tint.map((v) => clamp(v * of(0.84, 1.06), 0, 255)) }); } };
    course(-5.4, x0 - 0.3, 0, 2.64); course(x1 + 1.42, 6.2, 0, 2.64); course(-5.4, 6.2, 2.64, 6.6);
    const back = look(0x3a3631, KIND.plaster); // (behind it all, but for the window)
    slab(-5.4, x0, 0, 6.6, 0, 0.05, back); slab(x1, 6.2, 0, 6.6, 0, 0.05, back); slab(x0, x1, 0, y0, 0, 0.05, back); slab(x0, x1, y1, 6.6, 0, 0.05, back);
    // Snow on every ledge
    const snow = look(0xd6dbe4, KIND.plain, { extra: 0.1 }), drift = (a0, a1, y, z, deep, thick) => m.skin(grid(4, Math.ceil((a1 - a0) / 0.06), (i, j) => { const g = i * Math.PI, w = thick * (0.7 + 0.3 * Math.sin(j * 31 + a0) * Math.sin(j * 13)); return [lerp(a0, a1, j), y + Math.sin(g) * w, z - deep / 2 + Math.cos(g) * deep / 2 * (1 + 0.1 * Math.sin(j * 47))]; }), snow, { at: (i, j) => [j * 0.3, i * 0.02] });
    drift(x0 - 0.06, x1 + 0.06, y0 - 0.002, 0.092, 0.05, 0.012); drift(x0 - 0.32, x1 + 1.44, 2.632, 0.21, 0.2, 0.03);
    for (const x of [x0 - 0.17, x1 + 0.17]) drift(x - 0.14, x + 0.14, 2.158, 0.12, 0.05, 0.012);
  }, outside, 'Front');

  await tale.step('Lighting the lamps');
  // --- The pearls: the best one in the middle of the necklace, its companions smaller and smaller towards the clasp ---
  const mirror = (r) => {
    const q = here.toVar(), sharp = vec3(0).toVar(), soft = vec3(0).toVar();
    for (let k = 0; k < BULBS.length; k++) {
      const d = normalize(vec3(BULBS[k], BULB.y, BULB.z).sub(q)).toVar(), c = dot(r, d).toVar(), a = on.element(k);
      sharp.addAssign(smoothstep(0.9965, 0.9992, c).mul(26).add(smoothstep(0.975, 0.999, c).mul(1.3)).mul(a));
      soft.addAssign(c.max(0).pow(9).mul(0.7).add(c.max(0).pow(2).mul(0.16)).mul(a));
    }
    // (below it the dark velvet, behind the glass the blue of the street)
    const glass = smoothstep(-0.55, 1.0, r.z).pow(2).mul(vec3(0.15, 0.23, 0.38)).mul(u.street).mul(u.glow.mul(-0.75).add(1));
    return { sharp: sharp.mul(vec3(1.0, 0.86, 0.68)).add(glass.mul(0.4)), soft: soft.mul(0.8).mul(vec3(1.0, 0.9, 0.76)).add(glass) };
  };
  // Light sinks into a pearl and comes out again beside the place where it went in: it never ends in a line. From below the pale cloth of the
  // window shines back a little, and where the neighbours stand it is darker
  // (from afar the lamps in it are smaller than a point of the picture, and what they give is spread over all of it)
  const sparks = smoothstep(0.35, 2.4, length(cameraPosition.sub(positionWorld))).mul(1.7).add(1);
  const through = (n) => {
    const up = smoothstep(-0.95, 0.95, dot(n, normalize(vec3(0, 0.84, 0.54)))).toVar(), beside = smoothstep(0.72, 1, abs(n.x)).mul(0.6).oneMinus();
    return mix(vec3(0.05, 0.034, 0.03), vec3(0.6, 0.5, 0.4), up.pow(1.5)).add(vec3(0.15, 0.1, 0.065).mul(smoothstep(0.15, 1, n.y.negate()))).mul(beside).mul(u.glow).mul(sparks).add(vec3(0.02, 0.03, 0.05).mul(u.street));
  };
  const list = [], own = Math.max(13, hero.size * 1.85); // (drawn larger than it was on the scales: one is to know it again from across the street)
  const short = strand(hangs(0.066 * BIG, 0.138 * BIG, 0.262 * BIG), Array.from({ length: 40 }, (_, i) => (i ? Math.max(7.6, own * 0.88 - i * (own * 0.88 - 7.4) / 24) : own)));
  const long = strand(hangs(0.085 * BIG, 0.066 * BIG, 0.242 * BIG), Array.from({ length: 50 }, () => 8.6));
  for (const { p, r } of [...short, ...long]) list.push([p[0] + BUST.x, p[1] + BUST.y, p[2] + BUST.z, r, 1]);
  const at0 = list.shift(); // the one of this story
  const row = (x, z, turn, w, k, size) => { const c = Math.cos(turn), s = Math.sin(turn), n = Math.floor(w / (size / 1000 + 0.0003)); for (let i = 0; i < n; i++) { const a = (i - (n - 1) / 2) * (size / 1000 + 0.0003), b = 0.055 - k * 0.028; list.push([x + a * c + b * s, DESK + 0.013 + (0.5 - b / 0.17) * 0.05 + size / 2000, z - a * s + b * c, size / 2000 * (1 - 0.25 * Math.abs(i / n - 0.5)), 1]); } };
  for (let k = 0; k < (PHONE ? 3 : 5); k++) row(-0.5, -0.27, 0.25, 0.25, k, 4.6 + k * 0.4);
  for (const x of [0.275, 0.385]) list.push([x, DESK + 0.216, -0.5, 0.0052, 1.25]);
  // (those beside the best one are drawn finer: one comes close to them)
  const names = Object.keys(TONES).slice(0, 3), nacreous = nacre({ lightsNode: faint, mirror, through, tint: attribute('aTint', 'vec3'), name: 'ParisPearls' }), m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
  const near = list.map((p) => Math.hypot(p[0] - at0[0], p[1] - at0[1], p[2] - at0[2]) < 0.065), pearls = new THREE.Group();
  for (const fine of [true, false]) {
    const some = list.filter((_, i) => near[i] === fine), ball = fine ? new THREE.SphereGeometry(1, 48, 32) : new THREE.SphereGeometry(1, PHONE ? 14 : 28, PHONE ? 10 : 20), tints = new Float32Array(some.length * 3), mesh = new THREE.InstancedMesh(ball, nacreous, some.length);
    some.forEach(([x, y, z, r2], i) => { new THREE.Color(TONES[names[Math.floor(rand() * 3)]]).toArray(tints, i * 3); mesh.setMatrixAt(i, m4.compose(new THREE.Vector3(x, y, z), q.set(of(-1, 1), of(-1, 1), of(-1, 1), 1).normalize(), new THREE.Vector3(r2, r2, r2))); });
    ball.setAttribute('aTint', new THREE.InstancedBufferAttribute(tints, 3));
    mesh.name = 'Necklace';
    mesh.frustumCulled = false;
    pearls.add(mesh);
  }
  const best = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), nacre({ lightsNode: faint, mirror, through, tint: uniform(new THREE.Color(TONES[hero.tone])), name: 'ParisPearl' }));
  best.position.set(at0[0], at0[1], at0[2]);
  best.scale.setScalar(at0[3]);
  best.name = 'ParisPearl';
  // They keep the light from the velvet they lie on
  const lie = [at0, ...list.filter((_, i) => near[i])], shades = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, color: 0x020204 }), lie.length);
  shades.name = shades.material.name = 'PearlShades';
  shades.material.opacityNode = smoothstep(1, 0.25, length(uv().sub(0.5).mul(2))).mul(0.85);
  shades.material.polygonOffset = true; shades.material.polygonOffsetFactor = -4; shades.material.polygonOffsetUnits = -4;
  shades.frustumCulled = false;
  lie.forEach(([x, y, , r2], i) => {
    // (flat on the slope of the bust, or its belly would cut them off)
    const front = (up) => BUST.z + frontAt(x - BUST.x, y - BUST.y + up * r2), low = front(-2.45), high = front(0.95);
    shades.setMatrixAt(i, m4.compose(new THREE.Vector3(x, y - r2 * 0.75, Math.max((low + high) / 2, front(-0.75)) + r2 * 0.1), q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.atan((low - high) / (3.4 * r2))), new THREE.Vector3(r2 * 1.5, r2 * 1.7, 1)));
  });
  group.add(pearls, best, shades);

  // The bulbs themselves: a carbon thread that glows, and the round of light about it
  const quads = (points, size) => {
    const position = [], corner = [], which = [], index = [];
    points.forEach(([x, y, z, k], i) => { for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { position.push(x, y, z); corner.push(a, b); which.push(k, size); } index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(corner, 2)); g.setAttribute('aWhich', new THREE.Float32BufferAttribute(which, 2)); g.setIndex(index);
    return g;
  };
  const eyeLocal = cameraPosition.sub(from), facing = (middle) => { const e = normalize(eyeLocal.sub(middle)).toVar(), right = normalize(vec3(e.z, 0, e.x.negate())).toVar(); return [right, e.cross(right)]; };
  const halo = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }), which = attribute('aWhich', 'vec2');
  halo.name = 'Bulbs';
  { const [right, up] = facing(positionLocal); halo.positionNode = positionLocal.add(right.mul(uv().x).add(up.mul(uv().y)).mul(which.y)); const r = length(uv()), a = varying(on.element(which.x.toInt())); halo.colorNode = vec4(vec3(1.0, 0.68, 0.36).mul(exp(r.mul(r).mul(-420)).mul(26).add(exp(r.mul(-7)).mul(0.5)).mul(smoothstep(1, 0.6, r))).mul(a), 1); }
  const bulbs = new THREE.Mesh(quads(BULBS.map((x, k) => [x, BULB.y + 0.005, BULB.z, k]), 0.34), halo);
  bulbs.renderOrder = 3;
  bulbs.frustumCulled = false;
  group.add(bulbs);

  // The glass: what is behind one stands in it, lamps on the other side of the street and dark shapes that go by; drops of melted snow run down
  const glass = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  glass.name = 'Glass';
  glass.colorNode = Fn(() => {
    const p = here.toVar(), v = normalize(p.sub(eyeLocal)).toVar(), r = vec3(v.x, v.y, v.z.negate()).toVar(), far = p.add(r.mul(float(9).sub(p.z).div(r.z.max(0.02)))).toVar();
    const lamp = (x, y, s, w) => { const d = length(far.xy.sub(vec2(x, y))).div(s).toVar(); return smoothstep(1, 0.8, d).mul(d.mul(0.4).add(0.5)).mul(w); };
    const street = lamp(-3.4, 3.6, 0.34, 0.8).add(lamp(2.7, 3.9, 0.3, 0.7)).add(lamp(6.6, 3.7, 0.33, 0.8)).add(lamp(-7.6, 3.8, 0.3, 0.6)).add(lamp(0.4, 2.4, 0.18, 0.3)).add(lamp(1.1, 2.4, 0.17, 0.25)).add(lamp(-1.7, 5.4, 0.2, 0.3)).toVar();
    const sky = smoothstep(9, 0, far.y).mul(0.035).add(0.012);
    // People: a head, a hat, a coat
    const goes = (speed, start, tall) => {
      const x = far.x.mul(0.55).sub(fract(u.time.mul(speed).add(start)).sub(0.5).mul(14)), y = far.y.mul(0.62).sub(tall), step2 = sin(u.time.mul(5).add(start.mul ? start : float(start))).mul(0.02);
      const head = length(vec2(x, y.sub(0.02).sub(step2))).sub(0.115), brim = max(abs(x).sub(0.17), abs(y.sub(0.1).sub(step2)).sub(0.018)), crown = max(abs(x).sub(0.1), abs(y.sub(0.17).sub(step2)).sub(0.075)), body = max(abs(x).sub(mix(float(0.2), float(0.32), smoothstep(-0.12, -0.9, y))), y.add(0.12));
      return smoothstep(0.03, -0.01, min(min(head, brim), min(crown, body)));
    };
    const dark = max(max(goes(0.045, 0.1, 1.42), goes(-0.036, 0.55, 1.36)), goes(0.029, 0.8, 1.46)).toVar();
    // Drops: each cell of a fine grid may hold one, with a bright rim below and a spot of the lamps
    const cell = p.xy.mul(vec2(34, 26)).toVar(), i = floor(cell), h = hash2D(i).toVar(), k = hash2D(i.add(17)), c = fract(cell).sub(vec2(h.mul(0.5).add(0.25), k.mul(0.5).add(0.25))).toVar(), size = h.mul(k).mul(0.3).add(0.05), l = length(c.mul(vec2(1, 1.25))).div(size).toVar(), wet = step(0.42, hash2D(i.add(5)));
    const drop = smoothstep(1, 0.7, l).mul(wet).mul(smoothstep(-0.2, 0.9, c.y.negate().div(size)).mul(0.5).add(smoothstep(0.35, 0.1, length(c.div(size).sub(vec2(-0.3, 0.35)))).mul(0.7)));
    // Of the lady who stands close to it no more than an outline: the wide hat and a shoulder, where the light of the window runs along them
    const she = p.add(r.mul(float(LADY.z + 0.05).sub(p.z).div(r.z.max(0.02)))).xy.sub(vec2(LADY.x + 0.04, 1.52)).toVar(), hat = length(she.sub(vec2(0, 0.115)).mul(vec2(0.42, 1.9))).sub(0.075), crown2 = length(she.sub(vec2(0.005, 0.16)).mul(vec2(0.8, 1.1))).sub(0.082), head = length(she.mul(vec2(1.2, 0.9))).sub(0.095), shoulder = length(she.add(vec2(0, 0.42)).mul(vec2(0.95, 0.72))).sub(0.2), shape = min(min(hat, crown2), min(head, shoulder)).toVar();
    const self2 = vec3(1.0, 0.7, 0.42).mul(exp(abs(shape).mul(-75)).mul(0.032).add(exp(abs(shape).mul(-14)).mul(0.009))).mul(smoothstep(-0.5, -0.05, she.y)).mul(u.glow);
    const edge = float(1).sub(abs(v.z)).pow(3).mul(0.5).add(1), gone = smoothstep(0.05, 0.3, eyeLocal.z); // (one goes through it)
    return vec4(vec3(1.0, 0.72, 0.42).mul(street).mul(0.5).add(vec3(0.5, 0.66, 1.0).mul(sky)).mul(dark.oneMinus()).mul(u.street).mul(0.55).mul(edge).mul(smoothstep(0.7, 2.2, eyeLocal.z)).add(self2).add(vec3(1.0, 0.8, 0.56).mul(drop).mul(u.glow.mul(0.13).add(u.street.mul(0.02)))).mul(gone), 1);
  })();
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(PANE.x[1] - PANE.x[0], PANE.y[1] - PANE.y[0]).translate(0, (PANE.y[0] + PANE.y[1]) / 2, 0.01), glass);
  pane.name = 'Glass';
  pane.renderOrder = 4;
  group.add(pane);

  // The pavement, wet: every light stands in it upside down, long and broken
  const ground = new THREE.MeshStandardNodeMaterial({ roughness: 0.8 });
  ground.name = 'Pavement';
  {
    const p = here.toVar(), kerb = p.z.sub(2.9).toVar(), flag = p.xz.mul(vec2(1.25, 1.7)).toVar(), row2 = floor(flag.y), f = vec2(flag.x.add(fract(row2.mul(0.5))), flag.y).toVar(), px = fwidth(f).toVar(), e = min(fract(f), fract(f).oneMinus()).toVar(), joint = max(smoothstep(px.x.add(0.012), 0.004, e.x), smoothstep(px.y.add(0.012), 0.004, e.y)).mul(step(kerb, 0)).toVar();
    const sett = p.xz.mul(vec2(7, 9)).toVar(), g = fract(vec2(sett.x.add(fract(floor(sett.y).mul(0.5))), sett.y)).toVar(), stones = smoothstep(0.0, 0.16, min(min(g.x, g.x.oneMinus()), min(g.y, g.y.oneMinus())));
    const n = tableNoise(p.xz.mul(1.3)).toVar(), fine = tableNoise(p.xz.mul(17)).toVar(), trodden = smoothstep(2.4, 0.7, abs(p.x.add(0.1))).mul(smoothstep(0.1, 0.34, p.z)).mul(smoothstep(2.2, 1.2, p.z)), snow = smoothstep(0.6, 0.76, n.x.add(fine.y.mul(0.24)).add(smoothstep(1.4, 3.4, p.z).mul(0.1)).add(smoothstep(0.24, 0.1, p.z).mul(0.36)).sub(trodden.mul(0.5))).toVar(); // (where people stop it has melted)
    const base = mix(vec3(0.05, 0.055, 0.066).mul(hash2D(vec2(floor(f.x), row2)).mul(0.5).add(0.75)), vec3(0.045, 0.045, 0.05), step(0, kerb)).mul(joint.mul(0.6).oneMinus());
    const fire = smoothstep(1.75, 0.45, abs(p.x)).mul(smoothstep(2.9, 0.7, p.z)).mul(u.glow).mul(0.8); // (under the window's light the blue of the evening hardly counts)
    ground.colorNode = mix(base, vec3(0.5, 0.55, 0.66), snow.mul(0.9)).mul(mix(vec3(1), vec3(1.0, 0.62, 0.3), fire));
    ground.emissiveNode = Fn(() => {
      const v = normalize(p.sub(eyeLocal)).toVar(), r = vec3(v.x.add(fine.x.sub(0.5).mul(0.05)).add(joint.mul(0.1)), v.y.negate(), v.z.add(fine.z.sub(0.5).mul(0.03))).toVar(), t = p.z.div(r.z.negate().max(0.02)), h = p.add(r.mul(t)).toVar(), blur = t.mul(0.12).add(0.05).toVar();
      const w = smoothstep(blur.negate(), blur, h.x.sub(PANE.x[0])).mul(smoothstep(blur, blur.negate(), h.x.sub(PANE.x[1]))).mul(smoothstep(blur.mul(-2), blur.mul(2), h.y.sub(PANE.y[0]))).mul(smoothstep(blur.mul(2), blur.mul(-2), h.y.sub(PANE.y[1]))).mul(step(r.z, 0));
      const wet = snow.oneMinus().mul(mix(float(1), stones, step(0, kerb))).mul(float(1).sub(v.y.negate()).pow(2.2).mul(0.8).add(0.12)).mul(n.y.mul(0.8).add(0.35));
      // What falls through the glass lies before the shop as a warm patch, its edges soft
      const patch = smoothstep(1.75, 0.45, abs(p.x)).mul(smoothstep(0.08, 0.42, p.z)).mul(smoothstep(2.9, 0.7, p.z)).mul(joint.mul(0.6).oneMinus()).mul(n.x.mul(0.5).add(fine.y.mul(0.35)).add(0.45)).mul(mix(float(0.2), float(0.42), snow));
      return vec3(1.0, 0.44, 0.12).mul(patch).mul(u.glow).add(vec3(1.0, 0.68, 0.38).mul(w).mul(smoothstep(0.6, 2.2, h.y).mul(0.8).add(0.35)).mul(u.glow).mul(wet).mul(2.1)).add(vec3(0.055, 0.085, 0.15).mul(u.street).mul(wet)).add(vec3(1.0, 0.72, 0.4).mul(smoothstep(0.5, 0.02, length(p.xz.sub(vec2(1.5, 1.5)).mul(vec2(1.6, 0.42))))).mul(wet).mul(u.street).mul(0.3)); // (and the gas lamp)
    })();
    ground.roughnessNode = mix(float(0.42), float(0.9), snow);
    ground.lightsNode = outside;
  }
  const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(16, 10).rotateX(-Math.PI / 2).translate(0, 0, 4.9), ground);
  floorMesh.name = 'Pavement';
  group.add(floorMesh);

  // Snow, large and wet; bright where the window shines on it
  const flakes = PHONE ? 260 : 560, snowG = quads(Array.from({ length: flakes }, (_, i) => [of(-3, 3), rand(), of(0.12, 4.6), i]), 0.0062), snowMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  snowMat.name = 'Snow';
  {
    const s = fract(which.x.mul(0.6180339)), fall = fract(positionLocal.y.sub(u.time.mul(s.mul(0.12).add(0.2)))).toVar(), sway = sin(u.time.mul(s.add(0.6)).add(which.x)).mul(0.07), middle = vec3(positionLocal.x.add(sway).add(fall.oneMinus().mul(0.25)), fall.mul(3.6), positionLocal.z.add(sway.mul(0.6))).toVar(), [right, up] = facing(middle);
    snowMat.positionNode = middle.add(right.mul(uv().x).add(up.mul(uv().y)).mul(which.y).mul(s.mul(0.9).add(0.6)));
    const near = varying(exp(length(middle.sub(vec3(0, 1.5, 0.1))).mul(-0.85)).mul(4.2)), r = length(uv());
    snowMat.colorNode = vec3(1.0, 0.78, 0.54).mul(near).mul(u.glow).add(vec3(0.24, 0.33, 0.52).mul(u.street));
    snowMat.opacityNode = smoothstep(1, 0.25, r).mul(0.85).mul(u.street.mul(0.7).add(0.3));
  }
  const snow = new THREE.Mesh(snowG, snowMat);
  snow.name = 'Snow';
  snow.renderOrder = 6;
  snow.frustumCulled = false;
  group.add(snow);

  // Who stops, and who goes by: coats and hats of that winter, seen from behind against the light
  const cloth = periodMaterial({ own: true }), looks = (x, z) => Math.atan2(at0[0] - x, at0[2] - z), cast = [
    { outfit: 'passer', seed: 31, pose: 'stand', x: origin.x + 1.02, z: origin.z + 0.66, facing: looks(1.02, 0.66) }, { outfit: 'lady', seed: 32, pose: 'stand', x: origin.x + LADY.x, z: origin.z + LADY.z, facing: looks(LADY.x, LADY.z) - 0.42, mood: 'smile' },
    { outfit: 'passer', seed: 35, pose: 'walk', path: [[origin.x - 5.2, origin.z + 1.75], [origin.x + 6, origin.z + 1.75]], speed: 1.05, x: origin.x + 1.5, z: origin.z + 1.75, facing: Math.PI / 2 }
  ];
  const crowd = createPeople(cast, { heightAt: () => origin.y, material: cloth });
  for (const { material } of crowd.group.children) if (material?.isMeshStandardNodeMaterial) material.lightsNode = outside;
  const worn = hats(crowd, [['bowler', 0x17140f], ['wide', 0x1b1620], ['bowler', 0x1a1713]], outside);
  const dressed = [...overcoat(crowd.people[0], worn.material, { floor: origin.y }), ...ladyCoat(crowd.people[1], worn.material), ...overcoat(crowd.people[2], worn.material, { cloth: 0x2c2620, trousers: 0x2a2a2e, umbrella: false, walks: true })];
  crowd.group.add(...dressed.map((d) => d.mesh));
  for (const i of [0, 1]) crowd.people[i].gaze = { x: origin.x + at0[0], y: origin.y + at0[1] + 0.05, z: origin.z + at0[2] };

  // Breath in the cold: each of the two lets out a small cloud that drifts from the mouth, grows and is gone. aWhich: whose, and when in the round
  const mouths = uniformArray([0, 1].map(() => new THREE.Vector3(0, -9, 0)), 'vec3'), ahead = uniformArray([0, 1].map(() => new THREE.Vector3(0, 0, -1)), 'vec3'), PUFFS = 4, breath = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  breath.name = 'Breath';
  {
    const who = which.x.toInt(), n2 = positionLocal.x, round = fract(u.time.mul(0.27).add(which.x.mul(0.43))).mul(1.9).sub(n2.mul(0.09)).toVar(), age = varying(round.clamp(0, 1)), way = ahead.element(who), rise = round.max(0).toVar();
    const middle = mouths.element(who).add(way.mul(rise.sqrt().mul(0.2))).add(vec3(sin(n2.mul(2.4)).mul(0.02), rise.mul(0.075).add(n2.mul(0.008)).sub(0.01), sin(n2.mul(1.7)).mul(0.015))).toVar(), [right, up] = facing(middle);
    breath.positionNode = middle.add(right.mul(uv().x).add(up.mul(uv().y)).mul(rise.mul(0.085).add(0.018)));
    const r = length(uv()), curl = tableNoise(uv().mul(0.55).add(vec2(varying(n2).mul(3.1), u.time.mul(-0.05)))), lit = varying(exp(middle.z.mul(-1.4)).mul(1.5).add(0.25));
    breath.colorNode = vec3(1.0, 0.74, 0.5).mul(lit).mul(u.glow).mul(0.62).add(vec3(0.16, 0.21, 0.32).mul(u.street));
    breath.opacityNode = smoothstep(1, 0.05, r.add(curl.x.sub(0.5).mul(0.7))).mul(smoothstep(0, 0.08, age)).mul(age.oneMinus().pow(1.5)).mul(0.34);
  }
  const clouds = new THREE.Mesh(quads(Array.from({ length: PUFFS * 2 }, (_, i) => [i % PUFFS, 0, 0, Math.floor(i / PUFFS)]), 1), breath);
  clouds.name = 'Breath';
  clouds.renderOrder = 5;
  clouds.frustumCulled = false;
  group.add(clouds);

  // What the two look at: down the dark street first; then her eyes follow the lamps as they go on, one after the other, and come to rest on the pearl
  const [man, lady] = crowd.people, watched = [man.gaze, lady.gaze], goal = new THREE.Vector3(), before = new Float32Array(BULBS.length), last = { lamp: -1, since: 9 };
  const watch = (dt) => {
    last.since += dt;
    for (let i = 0; i < BULBS.length; i++) { if (on.array[i] > 0.25 && before[i] <= 0.25) { last.lamp = i; last.since = 0; } before[i] = on.array[i]; }
    watched.forEach((g, i) => {
      const lamp = last.lamp < 0 ? null : BULBS[last.lamp];
      if (u.glow.value < 0.02) goal.set(i ? 1.6 : -2.6, i ? 1.35 : 1.5, i ? 0.5 : 1.6); else if (lamp !== null && last.since < (i ? 1.5 : 1.1)) goal.set(lamp, BULB.y, BULB.z); else goal.set(at0[0], at0[1] + 0.03, at0[2]);
      g.x += (goal.x + origin.x - g.x) * Math.min(1, dt / (i ? 0.28 : 0.4)); g.y += (goal.y + origin.y - g.y) * Math.min(1, dt / 0.3); g.z += (goal.z + origin.z - g.z) * Math.min(1, dt / 0.3);
    });
    // From one foot to the other, more often than people do who wait in the warm
    for (const [i, p] of [man, lady].entries()) { const { rig } = p; if (rig.leanAt - rig.time > 3.4 + i) rig.leanAt = rig.time + 3.4 + i; if (i) rig.leanTarget = Math.max(-0.2, Math.min(0.2, rig.leanTarget)); } // (in a narrow skirt one does not bend a knee far)
  }, breathe = () => [man, lady].forEach(({ rig }, i) => {
    const m = mouths.array[i], a = ahead.array[i], s = rig.s ?? 1;
    m.set(0, 0.026, 0.112).multiplyScalar(s).applyQuaternion(rig.headQ).add(rig.headAt).sub(origin); a.set(0, -0.08, 1).applyQuaternion(rig.headQ);
  });

  const paris = {
    group, best, u, crowd, hats: worn, hemi,
    /** the world's place of the pearl */
    pearl: (v = new THREE.Vector3()) => v.copy(best.position).add(origin), radius: at0[3], origin,
    /** How far each lamp is lit; all: how much the window shines */
    lamps(levels, street = 1) {
      let sum = 0;
      levels.forEach((v, i) => { on.array[i] = v; sum += v; });
      const all = sum / levels.length;
      u.glow.value = all; u.street.value = street;
      keys[0].intensity = 7.5 * (levels[0] + levels[1] + levels[2] * 0.5) / 2.5; keys[1].intensity = 7.5 * (levels[4] + levels[3] + levels[2] * 0.5) / 2.5;
      out.intensity = 13 * all;
      hemi.intensity = 4.4 * street;
      gas.intensity = 13 * street;
    },
    bake(sky) {
      const scene = new THREE.Scene(), was = group.parent, off = [snow, floorMesh, best, pearls].map((o) => [o, o.visible]);
      scene.add(group);
      for (const [o] of off) o.visible = false;
      group.updateMatrixWorld(true);
      sky.pmremGenerator.fromScene(scene, 0.02, 0.02, 30, { position: paris.pearl().add(_V.set(0, 0.1, 0.25)), renderTarget: sky.envRenderTarget });
      for (const [o, v] of off) o.visible = v;
      if (was) was.add(group);
    },
    update(dt, elapsed, camera) { u.time.value = elapsed; watch(dt); crowd.update(dt, elapsed, camera, null); breathe(); worn.update(); for (const d of dressed) d.update(); }
  };
  paris.lamps([0, 0, 0, 0, 0], 0);
  return paris;
}

// --- Hats ------------------------------------------------------------------------------------------------------------------------------------------------

/** An ostrich feather that rises from the band of a hat, leans back and falls over at its tip: a quill, and barbs that hang from it on both sides */
function plume(m, s0) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z), quill = new THREE.CatmullRomCurve3([V(-0.088, 0.03, 0.03), V(-0.104, 0.14, 0.01), V(-0.098, 0.245, -0.04), V(-0.07, 0.31, -0.115), V(-0.03, 0.3, -0.195), V(-0.008, 0.24, -0.235)]), n = PHONE ? 60 : 110, rand = mulberry32(77), p = V(0, 0, 0), along = V(0, 0, 0), side = V(0, 0, 0), up = V(0, 0, 0), d = V(0, 0, 0), wide = V(0, 0, 0);
  m.tube(quill.getSpacedPoints(24).map((q) => q.toArray()), (t) => 0.0028 * (1 - t * 0.8), 5, s0);
  for (let i = 0; i < n; i++) for (const e of [-1, 1]) {
    const t = 0.1 + 0.9 * (i + rand()) / n, long = 0.092 * Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.8)) ** 0.6 * (0.8 + 0.4 * rand()) + 0.015;
    quill.getPointAt(Math.min(1, t), p); quill.getTangentAt(Math.min(1, t), along); side.set(1, 0, 0).addScaledVector(along, -along.x).normalize(); up.crossVectors(side, along);
    d.copy(side).multiplyScalar(e).addScaledVector(along, 0.55 + 0.4 * rand()).addScaledVector(up, (rand() - 0.4) * 0.5).normalize(); wide.copy(along).multiplyScalar(0.0022);
    m.skin(Array.from({ length: 5 }, (_, k) => { const q = k / 4, x = p.x + d.x * long * q, y = p.y + d.y * long * q - 0.055 * q * q * long / 0.075, z = p.z + d.z * long * q, w = 1 - 0.75 * q; return [[x - wide.x * w, y - wide.y * w, z - wide.z * w], [x + wide.x * w, y + wide.y * w, z + wide.z * w]]; }), s0, { at: (a, b) => [a * 0.02, b * 0.01], both: true });
  }
}

/** Hats of Europe on the heads of a crowd: a list of [shape, colour, band] in the order of its people, null for none. They are moved on by update() */
function hats(crowd, list, lightsNode) {
  const group = new THREE.Group(), material = roomMaterial({ hemi: lightsNode ? new THREE.HemisphereLight() : null, lamp: { painted: () => new THREE.PointLight(), power: float(1) } }), all = [];
  if (lightsNode) material.lightsNode = lightsNode;
  material.name = 'Hats';
  const SHAPES = {
    // [radius, height] of the brim from outside in, then up the crown; long: how much longer than wide a head is
    panama: { long: 1.2, brim: [[0.142, 0.012], [0.141, 0.0145], [0.12, 0.008], [0.096, 0.004]], under: [[0.14, 0.0105], [0.12, 0.004], [0.094, 0.0]], crown: [[0.0925, 0.006], [0.092, 0.04], [0.088, 0.075], [0.08, 0.1], [0.066, 0.113], [0.04, 0.109], [0, 0.099]], band: [0.008, 0.036], roll: 0.006 },
    bowler: { long: 1.2, brim: [[0.122, 0.02], [0.12, 0.0225], [0.11, 0.008], [0.094, 0.004]], under: [[0.122, 0.018], [0.108, 0.004], [0.092, 0.0]], crown: [[0.0925, 0.005], [0.094, 0.045], [0.088, 0.082], [0.07, 0.108], [0.042, 0.121], [0, 0.126]], band: [0.006, 0.028], roll: 0.016 },
    wide: { long: 1.08, brim: [[0.162, 0.016], [0.161, 0.02], [0.135, 0.01], [0.098, 0.006]], under: [[0.16, 0.013], [0.135, 0.004], [0.093, 0.0]], crown: [[0.097, 0.006], [0.1, 0.035], [0.099, 0.066], [0.088, 0.088], [0.058, 0.1], [0, 0.104]], band: [0.008, 0.042], roll: -0.012 }
  };
  list.forEach((entry, i) => {
    if (!entry) return all.push(null);
    const [shape, hex, bandHex = 0x15110e] = entry, h = SHAPES[shape], m = new Masonry({ x: 0, z: 0 }), felt = look(hex, KIND.cloth, { extra: 0.5 }), n = 36, straw = felt;
    m.casting = false;
    const ring = ([r, y], roll = 0) => Array.from({ length: n + 1 }, (_, j) => { const a = j / n * TAU, c = Math.cos(a), s = Math.sin(a), edge = clamp((r - 0.095) / 0.05); return [c * r, y + edge * roll * (Math.abs(c) ** 3 * 1.6 - Math.abs(s) ** 3 * 0.7), s * r * lerp(h.long, 1.1, edge)]; });
    const at = (rows) => ({ at: (a, j) => [j / n * 0.6, rows[a][1] + rows[a][0]] });
    m.skin(h.brim.map((p) => ring(p, h.roll)), straw, at(h.brim)); m.skin(h.under.map((p) => ring(p, h.roll)), straw, at(h.under));
    m.skin(h.crown.map((p, k) => ring(p).map(([x, y, z]) => (shape === 'panama' && k > 3 ? [x, y - 0.012 * Math.max(0, 1 - Math.abs(x) / 0.03) * (z > -0.03 ? 1 : 0.4), z] : [x, y, z]))), straw, at(h.crown));
    const [b0, b1] = h.band, rOf = (y) => { const c = h.crown; let k = 0; while (k < c.length - 2 && y > c[k + 1][1]) k++; return lerp(c[k][0], c[k + 1][0], clamp((y - c[k][1]) / (c[k + 1][1] - c[k][1]))) + 0.0014; };
    m.skin([[b0], [b0 + 0.001, 1], [b1 - 0.001, 1], [b1]].map(([y, o]) => ring([rOf(y) + (o ? 0.0006 : -0.001), y])), look(bandHex, KIND.cloth, { extra: 1 }), { at: (a, j) => [j * 0.016, a * 0.01] });
    if (shape === 'wide') plume(m, look(0x0d0b10, KIND.cloth, { extra: 0.8 }));
    for (let k = 0; k < m.position.length / 3; k++) { m.tint[k * 4 + 3] = 255; m.kind[k * 4 + 2] = 215; }
    const mesh = new THREE.Mesh(m.geometry(), material);
    mesh.name = 'Hat';
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    all.push(mesh);
  });
  crowd.group.add(group);
  const v = new THREE.Vector3(), tip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.05);
  return {
    group, meshes: all, material,
    update() {
      crowd.people.forEach((p, i) => {
        const mesh = all[i];
        if (!mesh || mesh.userData.off) return;
        mesh.visible = !p.hidden;
        const s = p.rig.s * (p.rig.headScale || 1);
        mesh.quaternion.copy(p.rig.headQ).multiply(tip);
        mesh.position.copy(v.set(0, 0.166, 0.004).multiplyScalar(s).applyQuaternion(p.rig.headQ)).add(p.rig.headAt);
        mesh.scale.setScalar(s * 1.02);
      });
    }
  };
}

// --- What a gentleman from Paris wears over his chest ---------------------------------------------------------------------------------------------------------

// The trunk as the garment of engine/pedestrians.js has it (TORSO there): height, half width, depth to the front and to the back, middle
const TRUNK = [[1.56, 0.053, 0.05, 0.055, -0.01], [1.53, 0.057, 0.052, 0.057, -0.013], [1.5, 0.098, 0.062, 0.07, -0.018], [1.47, 0.16, 0.078, 0.082, -0.02], [1.44, 0.185, 0.092, 0.089, -0.018], [1.4, 0.183, 0.105, 0.093, -0.014], [1.34, 0.173, 0.112, 0.096, -0.01], [1.27, 0.161, 0.108, 0.093, -0.006], [1.2, 0.149, 0.101, 0.088, -0.002], [1.13, 0.142, 0.096, 0.084, 0], [1.06, 0.146, 0.095, 0.086, 0]];
const soft = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/**
 * A suit of 1912 over the plain garment of engine/pedestrians.js: a jacket of linen that stands open, a waistcoat a tone darker with the chain
 * of a watch, a shirt with a high stiff collar and cuffs, a tie. A list of parts { mesh, update() }
 */
function suit(person, material, { linen = 0x66717d, vest = 0x3f4752, tie = 0x5a1a1c } = {}) {
  const m = new Masonry({ x: 0, z: 0 }), girth = person.rig.girth ?? 1;
  m.casting = false;
  const at = (y) => { let i = 0; while (i < TRUNK.length - 2 && y < TRUNK[i + 1][0]) i++; const t = clamp((TRUNK[i][0] - y) / (TRUNK[i][0] - TRUNK[i + 1][0])), out = girth - 1 + 0.06 * soft(1.45, 1.2, y) + 0.035 * soft(1.5, 1.47, y), [w, f, b, c] = [1, 2, 3, 4].map((k) => lerp(TRUNK[i][k], TRUNK[i + 1][k], t)); return [w * (1 + 0.72 * out), f * (1 + 1.12 * out), b * (1 + 1.12 * out), c]; };
  const front = (x, y, over) => { const [W, d, , c] = at(y); return [x, y, c + d * Math.sqrt(Math.max(0.04, 1 - (x / W) ** 2)) + over]; };
  const tone = (hex, k) => new THREE.Color(hex).multiplyScalar(k).getHex(), cloth = look(linen, KIND.cloth, { extra: 0.4 }), shade = look(tone(linen, 0.62), KIND.cloth, { extra: 0.4 }), under = look(vest, KIND.cloth, { extra: 0.35 }), dark = look(tone(vest, 0.6), KIND.cloth, { extra: 0.35 }), white = look(0xe9e5da, KIND.cloth, { extra: 0.12 }), silk = look(tie, KIND.cloth, { extra: 1 }), gold = look(0xd9a550, KIND.metal, { extra: 0.15 });
  const grid = (n, k, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k)));
  const LOW = 1.235, gap = (y) => (y > 1.29 ? lerp(0.036, 0.06, soft(1.29, 1.5, y)) : lerp(0.036, 0.062, soft(1.29, 1.05, y))); // (how far the jacket stands open to each side)
  m.skin(grid(10, 8, (i, j) => { const y = lerp(1.285, 1.505, i); return front((j - 0.5) * 2 * (gap(y) + 0.01), y, 0.0026); }), white, { at: (i, j) => [j * 0.02, i * 0.05] });
  m.skin(grid(12, 6, (i, j) => { const y = lerp(1.285, 1.497, i), w = i > 0.86 ? lerp(0.0105, 0.0145, (i - 0.86) / 0.14) : lerp(0.024, 0.0095, i / 0.86), u = (j - 0.5) * 2; return front(u * w, y, 0.0045 + (1 - u * u) * (i > 0.86 ? 0.009 : 0.0035)); }), silk, { at: (i, j) => [j * 0.012, i * 0.07] });
  // (and white round the neck, as far as the jacket leaves it open)
  m.skin(grid(6, 24, (i, j) => { const y = lerp(1.462, 1.53, i), [W, f, , c] = at(y), a = (j - 0.5) * 2 * Math.min(1.35, Math.asin(Math.min(1, 0.105 / W))), off = 0.0032 + 0.0065 * Math.sin(Math.PI * i) * soft(0.092, 0.07, Math.abs(Math.sin(a) * W)), w = W + off; return [Math.sin(a) * w, y, c + Math.cos(a) * f + off]; }), white, { at: (i, j) => [j * 0.03, i * 0.02], both: true });
  // The waistcoat: two halves that meet in the middle, with a vee of their own
  for (const s of [-1, 1]) {
    const inner = (y) => (y < 1.31 ? -0.003 : 0.048 * ((y - 1.31) / 0.125) ** 0.85);
    m.skin(grid(22, 5, (i, j) => { const y = lerp(1.055, 1.435, i); return front(s * lerp(inner(y), gap(y) + 0.012, j), y, 0.0062 + (s > 0 ? 0.0012 : 0)); }), under, { at: (i, j) => [j * 0.015, i * 0.1], both: true });
    m.skin(grid(22, 1, (i, j) => { const y = lerp(1.055, 1.435, i); return front(s * (inner(y) + 0.0022 * j), y, 0.0078 + (s > 0 ? 0.0012 : 0)); }), dark, { at: (i, j) => [j * 0.01, i * 0.38], both: true });
  }
  const button = look(0x20242b, KIND.plain, { extra: 0.8 });
  for (const y of [1.292, 1.25, 1.208, 1.166, 1.124]) { const [bx, by, bz] = front(0.004, y, 0.0085); m.skin([0, 0.7, 1, 1].map((r, k) => Array.from({ length: 13 }, (_, j) => { const a = j / 12 * TAU; return [bx + Math.cos(a) * r * 0.0062, by + Math.sin(a) * r * 0.0062, bz + [0.0022, 0.003, 0.002, 0][k]]; })), button, { at: (i, j) => [j * 0.01, i * 0.01], both: true }); }
  for (const [x1, y1] of [[0.052, 1.176], [-0.05, 1.18]]) m.tube(Array.from({ length: 15 }, (_, j) => { const t = j / 14; return front(lerp(0.004, x1, t), lerp(1.212, y1, t) - 0.024 * Math.sin(Math.PI * t), 0.0115); }), (t) => 0.0013 + 0.0006 * Math.abs(Math.sin(t * 60)), 6, gold);
  // The collar of the shirt stands stiff and closed all round the neck, two small points turned down
  m.skin([[1.484, 0.065], [1.51, 0.0638], [1.556, 0.0622], [1.5585, 0.0605], [1.53, 0.06]].map(([y, r]) => Array.from({ length: 33 }, (_, j) => { const a = j / 32 * TAU; return [Math.sin(a) * r, y - 0.02 * Math.max(0, Math.cos(a)) * soft(1.49, 1.55, y), -0.012 + Math.cos(a) * r * 0.96]; })), white, { at: (i, j) => [j / 32 * 0.38, i * 0.02], closed: true, both: true });
  for (const s of [-1, 1]) m.skin(grid(3, 4, (i, j) => { const y = lerp(1.53, 1.497, i), x = s * lerp(0.002, 0.03 - 0.004 * i, j); return [x, y - 0.006 * j * (1 - i), -0.012 + Math.sqrt(Math.max(0, 0.0648 ** 2 - x * x)) + 0.002 + 0.0045 * i * (1 - j * 0.6)]; }), white, { at: (i, j) => [j * 0.04, i * 0.04], both: true });
  // The jacket: its shoulders up to the neck, and the collar that falls over them, from one lapel round the back to the other
  const ring = ([y, w, f, b, c], drop = 0) => Array.from({ length: 41 }, (_, j) => { const A = Math.asin(Math.min(0.95, 0.058 / w)), a = lerp(A, TAU - A, j / 40), q = Math.cos(a); return [Math.sin(a) * w, y - drop * Math.max(0, q) ** 1.4, c + q * (q > 0 ? f : b)]; });
  const row = (y, over) => { const [w, f, b, c] = at(y); return [y, w + over, f + over, b + over, c]; };
  m.skin([ring(row(1.424, -0.006)), ring(row(1.434, 0.0035)), ring(row(1.452, 0.007)), ring(row(1.472, 0.0095)), ring([1.492, 0.136, 0.078, 0.084, -0.019]), ring([1.508, 0.1, 0.071, 0.077, -0.017]), ring([1.522, 0.077, 0.067, 0.071, -0.015])], cloth, { at: (i, j) => [j * 0.02, i * 0.02], both: true });
  m.skin([ring([1.518, 0.0725, 0.066, 0.069, -0.014], 0.012), ring([1.542, 0.0705, 0.066, 0.068, -0.014], 0.03), ring([1.5455, 0.0745, 0.069, 0.0735, -0.0145], 0.031), ring([1.535, 0.0835, 0.073, 0.0815, -0.0155], 0.028), ring([1.514, 0.101, 0.077, 0.0925, -0.0165], 0.02), ring([1.512, 0.099, 0.075, 0.0905, -0.0165], 0.02)], cloth, { at: (i, j) => [j * 0.016, i * 0.012], both: true });
  for (const s of [-1, 1]) {
    // A lapel lies flat on the breast, from the collar down to the button, with a notch where the two meet
    const wide = (y) => (y > 1.448 ? 0.034 + 0.012 * soft(1.51, 1.45, y) : 0.062 * soft(LOW - 0.02, 1.42, y) + 0.004) - 0.024 * Math.exp(-(((y - 1.45) / 0.0055) ** 2));
    const strip = (from, to, over, s0) => m.skin(grid(30, 5, (i, j) => { const y = lerp(LOW - 0.004, 1.514, i), u = lerp(from, to, j); return front(s * (gap(y) - 0.003 + wide(y) * u), y, over + 0.003 * Math.sin(Math.PI * Math.min(1, u) * 0.9)); }), s0, { at: (i, j) => [j * 0.014, i * 0.07], both: true });
    strip(0, 1, 0.0118, cloth); strip(0.9, 1.05, 0.0098, shade);
    // The front of the jacket below it, its edge a little off the waistcoat, and a pocket
    m.skin(grid(12, 4, (i, j) => { const y = lerp(1.05, LOW + 0.012, i); return front(s * (gap(y) - 0.003 + 0.034 * j), y, lerp(0.0125, -0.005, j ** 1.6)); }), cloth, { at: (i, j) => [j * 0.01, i * 0.05], both: true });
    m.skin(grid(16, 1, (i, j) => { const y = lerp(1.05, LOW + 0.012, i); return front(s * (gap(y) - 0.004 - 0.0014 * j), y, lerp(0.0126, 0.007, j)); }), shade, { at: (i, j) => [j * 0.01, i * 0.18], both: true });
    // Seams where the sleeves are set in
    m.tube(Array.from({ length: 12 }, (_, j) => { const t = j / 11, y = lerp(1.478, 1.35, t); return front(s * lerp(0.142, 0.157, Math.sin(t * Math.PI / 2)), y, 0.0035); }), 0.0016, 5, shade);
  }
  m.skin(grid(3, 6, (i, j) => { const x = 0.112 + (j - 0.5) * 0.04, y = 1.366 + i * (0.014 + 0.012 * Math.abs(Math.sin(j * 6 + 0.6))) + (j - 0.5) * 0.005; return front(x, y, 0.0045 + 0.002 * Math.sin(j * 11)); }), white, { at: (i, j) => [j * 0.05, i * 0.02], both: true });
  m.skin(grid(1, 6, (i, j) => { const x = 0.112 + (j - 0.5) * 0.048, y = 1.358 + i * 0.011 + (j - 0.5) * 0.005; return front(x, y, 0.0062); }), shade, { at: (i, j) => [j * 0.05, i * 0.02], both: true });
  const parts = [wears(m, person, material, 'Suit'), ...sleeves(person, material, cloth, { wide: 0.96 * Math.max(1, girth), long: 0.507, cuff: 0.041 })];
  // The cuffs of the shirt, a finger's breadth of them out of the sleeve
  for (const s of [1, -1]) {
    const c = new Masonry({ x: 0, z: 0 }), sin = Math.sin(0.14) * s, cos = -Math.cos(0.14), side = [cos, -sin]; // (the arm hangs 0.14 rad off, from the shoulder at 0.185, 1.43)
    c.casting = false;
    c.skin([[0.5, 0.034], [0.546, 0.0335], [0.5475, 0.0315], [0.5, 0.031]].map(([d, r]) => Array.from({ length: 21 }, (_, j) => { const a = j / 20 * TAU * s; return [s * 0.185 + sin * d - side[0] * Math.cos(a) * r, 1.43 + cos * d - side[1] * Math.cos(a) * r, -0.015 + Math.sin(a) * r]; })), white, { at: (i, j) => [j * 0.01, i * 0.02], closed: true, both: true });
    parts.push(wears(c, person, material, 'Cuff', s > 0 ? 4 : 6));
  }
  return parts;
}

// --- The way there, stitched ----------------------------------------------------------------------------------------------------------------------------------

// Coasts, as degrees east and north, drawn by hand after an atlas: they need only be recognised
const COASTS = [
  [32.55, 29.95, 34.25, 27.75, 34.9, 29.5, 35.2, 28, 36.5, 26, 37.3, 24.5, 38.5, 23.3, 39.1, 21.5, 40.2, 19.8, 41.2, 18.2, 42.5, 16.6, 42.8, 15, 43.2, 13.3, 43.5, 12.65, 45, 12.8, 47.5, 13.6, 49.2, 14.6, 52.2, 15.6, 54, 17, 55.3, 17.6, 57.7, 19, 58.6, 20.5, 59.8, 22.5, 58.6, 23.6, 56.8, 24.5, 56.4, 26.35, 55.3, 25.3, 54.3, 24.4, 52.5, 24.15, 51.6, 24.6, 51.6, 25.9, 51.2, 26.15, 50.8, 25.5, 50.2, 25.6, 50.1, 26.6, 49.3, 27.4, 48.5, 28.5, 48, 29.5, 48.8, 30.2, 50.2, 30, 50.85, 28.9, 51.5, 27.8, 53, 26.7, 54.8, 26.5, 56.3, 27.1, 57, 26.8, 57.3, 25.7, 59, 25.4, 61.6, 25.15, 64.5, 25.2, 66.6, 25.2, 67, 24.8, 68.5, 23.5, 70, 22.9, 69, 22.3, 70.3, 20.9, 72.1, 21.2, 72.6, 22.2, 72.7, 21, 72.82, 19, 73.3, 17, 74.1, 14.8, 74.9, 12.8, 76.2, 10, 77.5, 8.1, 78.2, 8.9],
  [32.5, 29.9, 33.6, 27.8, 34, 26.5, 35.5, 24, 37.2, 21, 37.3, 19, 38.6, 18, 39.7, 15.5, 41.2, 14.5, 42.7, 12.6, 43.2, 11.5, 44.5, 10.5, 47, 11.1, 51.2, 11.85, 50.8, 9.5, 49.8, 8],
  [32.3, 31.25, 31, 31.5, 29.9, 31.2, 27, 31.1, 25.1, 31.6, 23, 32.6, 21.5, 32.9, 20, 31.2, 19, 30.3, 17, 31, 15.3, 32.3, 13.2, 32.9, 11.1, 33.2, 10.1, 34.2, 11, 35.5, 10.9, 37, 8, 36.9, 5, 36.8, 3, 36.8, 0, 35.8, -2, 35.1, -5.3, 35.9, -6, 35.6, -7.5, 33.6],
  [32.3, 31.25, 34.2, 31.3, 35, 32.8, 35.9, 34.8, 36.1, 36.6, 34.5, 36.7, 32.5, 36.1, 30.6, 36.7, 28.3, 36.7, 27, 38, 26.4, 39.4, 26.2, 40.1, 24, 40.8, 23, 40.3, 23.1, 39, 24, 37.7, 22.9, 36.5, 21.7, 36.9, 21.2, 38.3, 19.9, 39.7, 19.4, 41.5, 17.5, 42.9, 15.2, 44.3, 13.6, 45.6, 12.3, 45.3, 12.5, 44, 14, 42.5, 16, 41.9, 18.4, 40.3, 17, 40.5, 17.1, 39, 16, 38, 15.7, 39.9, 14.3, 40.8, 12.3, 41.7, 10.5, 42.9, 8.9, 44.4, 7.3, 43.7, 5.4, 43.3, 3.1, 43.2, 3.2, 41.9, 0.7, 40.7, -0.3, 39.4, -0.6, 38.2, -2.1, 36.8, -5.3, 36.1, -6.3, 36.7, -8.9, 37, -9.4, 38.8, -8.8, 41.5, -8.9, 43.2, -1.8, 43.4, -1.2, 45.5, -2.5, 47.3, -4.7, 48.4, -1.6, 48.7, -1.6, 49.7, 0.2, 49.6, 1.6, 50.9, 3.6, 51.5, 6, 53.4],
  [12.5, 38, 15.6, 38.2, 15.1, 36.7, 12.5, 37.6, 12.5, 38], [8.2, 41, 9.6, 41, 9.6, 39.2, 8.4, 39, 8.2, 41], [8.7, 42.5, 9.4, 43, 9.4, 41.5, 8.7, 41.9, 8.7, 42.5], [23.6, 35.5, 26.3, 35.2, 24.7, 34.95, 23.6, 35.5], [32.4, 35.1, 34.5, 35.6, 33, 34.6, 32.4, 35.1]
];
const ROUTE = [50.6, 26.2, 52.5, 26.3, 55.2, 26.1, 56.4, 26.75, 57.4, 25.3, 60, 23.8, 66, 21, 72.6, 18.9, 66, 16.4, 56, 13.6, 47, 12.2, 43.4, 12.5, 41.4, 15.5, 38.2, 20.5, 35.6, 25, 33.6, 28, 32.55, 29.9, 32.35, 31.4, 30, 32.4, 23.5, 34.3, 17.5, 36.6, 15.65, 38.1, 11.5, 40.2, 9.3, 41.3, 6.8, 42.5, 5.4, 43.2, 4.8, 45.4, 3.6, 47.4, 2.35, 48.85];
/** Where one changes ship or train, as shares of the way along ROUTE (worked out below) */
const STOPS = [['Bahrain', 50.6, 26.2], ['Bombay', 72.6, 18.9], ['Aden', 45, 12.5], ['Suez', 32.55, 29.9], ['Marseille', 5.4, 43.2], ['Paris', 2.35, 48.85]];
const DEGREE = 0.012; // m of velvet

/** The dark velvet with the coasts in dull silk and the way of the pearl in gold: { group, at(t), draw(t), stops } */
function createVoyage(origin) {
  const group = new THREE.Group(), u = { drawn: uniform(0), seen: uniform(1) }, plane = (lon, lat) => [(lon - 36) * DEGREE * 0.86, 0, -(lat - 28) * DEGREE];
  group.name = 'Voyage';
  group.position.copy(origin);
  const flat = (list) => Array.from({ length: list.length / 2 }, (_, i) => plane(list[i * 2], list[i * 2 + 1])), smooth = (points, n) => { const c = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'centripetal', 0.5); return c.getSpacedPoints(n); };
  const position = [], normal = [], info = [], index = [];
  /** A thread as a low ribbon: aThread = [metres along, -1..1 across, which, share of the way] */
  const thread = (points, wide, which) => {
    let along = 0; const total = points.reduce((s, p, i) => (i ? s + p.distanceTo(points[i - 1]) : 0), 0), k = position.length / 3;
    points.forEach((p, i) => {
      const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)], dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      if (i) along += p.distanceTo(points[i - 1]);
      for (const e of [-1, 1]) { position.push(p.x - dz / l * wide * e, which ? 0.0007 : 0.0003, p.z + dx / l * wide * e); normal.push(0, 1, 0); info.push(along, e, which, along / total); }
      if (i) { const q = k + i * 2; index.push(q - 2, q - 1, q, q, q - 1, q + 1); }
    });
    return total;
  };
  for (const c of COASTS) { const p = flat(c); thread(smooth(p, p.length * 6), 0.0014, 0); }
  const way = smooth(flat(ROUTE), 420);
  thread(way, 0.0021, 1);
  for (const [, lon, lat] of STOPS) { const [x, , z] = plane(lon, lat); thread(Array.from({ length: 25 }, (_, i) => new THREE.Vector3(x + Math.cos(i / 24 * TAU) * 0.0048, 0, z + Math.sin(i / 24 * TAU) * 0.0048)), 0.0011, 2 + way.reduce((best, p, i) => (Math.hypot(p.x - x, p.z - z) < best[1] ? [i, Math.hypot(p.x - x, p.z - z)] : best), [0, 9])[0] / 420); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); g.setAttribute('aThread', new THREE.Float32BufferAttribute(info, 4)); g.setIndex(index);
  const silk = new THREE.MeshBasicNodeMaterial({ transparent: true, fog: false, side: THREE.DoubleSide }), t = attribute('aThread', 'vec4');
  silk.name = 'Thread';
  silk.colorNode = Fn(() => {
    // Stitches lie a little askew, round, with a dark gap where the needle went in; light runs along the gold as one passes over it
    const gold = step(0.5, t.z).toVar(), long = mix(float(0.0042), float(0.0058), gold), s = fract(t.x.div(long).add(t.y.mul(0.16))).toVar(), round = float(1).sub(t.y.mul(t.y)).max(0).sqrt().toVar(), ply = sin(t.x.mul(2600).add(t.y.mul(2.6))).mul(0.16).add(0.88), end = smoothstep(0, 0.13, s).mul(smoothstep(1, 0.87, s));
    const head = t.w.sub(u.drawn).toVar(), hot = exp(head.mul(head).mul(-2600)).mul(step(t.z, 1.5)).mul(step(1e-4, u.drawn)), light = tableNoise(here2().xz.mul(9)).x;
    const c = mix(vec3(0.24, 0.28, 0.42), vec3(0.95, 0.56, 0.17), gold).mul(round.mul(0.75).add(0.2)).mul(ply).mul(end.mul(0.75).add(0.25)).mul(light.mul(0.8).add(0.5));
    return c.mul(mix(float(0.9), float(1.5), gold)).add(vec3(1.0, 0.72, 0.36).mul(hot).mul(round).mul(3.2)).mul(u.seen);
  })();
  const reached = mix(step(t.w, u.drawn), step(t.z.sub(2), u.drawn), step(1.5, t.z));
  silk.opacityNode = mix(float(1), reached, step(0.5, t.z)).mul(smoothstep(1, 0.86, abs(t.y)));
  function here2() { return positionWorld.sub(vec3(origin.x, origin.y, origin.z)); }
  const velvet = new THREE.MeshBasicNodeMaterial({ fog: false });
  velvet.name = 'Velvet';
  velvet.colorNode = Fn(() => {
    const p = here2().toVar(), v = normalize(cameraPosition.sub(positionWorld)).toVar(), n = tableNoise(p.xz.mul(5)).toVar(), nap = tableNoise(p.xz.mul(900)).toVar(), b = tableNoise(p.xz.mul(60)).toVar();
    const sheen = float(1).sub(v.y).pow(1.6).mul(n.x.mul(0.9).add(0.35)).add(smoothstep(0.55, 0.9, n.y).mul(0.12));
    return mix(vec3(0.013, 0.015, 0.034), vec3(0.085, 0.095, 0.19), sheen.clamp(0, 1)).mul(nap.x.mul(0.5).add(0.72)).mul(b.y.mul(0.3).add(0.85)).mul(u.seen);
  })();
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(3, 2.4).rotateX(-Math.PI / 2), velvet), lines = new THREE.Mesh(g, silk);
  sheet.name = 'Velvet'; lines.name = 'Thread';
  lines.renderOrder = 2;
  group.add(sheet, lines);
  const stops = STOPS.map(([name, lon, lat]) => { const [x, , z] = plane(lon, lat); return { name, t: way.reduce((best, p, i) => (Math.hypot(p.x - x, p.z - z) < best[1] ? [i, Math.hypot(p.x - x, p.z - z)] : best), [0, 9])[0] / 420 }; });
  return { group, u, stops, at: (k, v = new THREE.Vector3()) => { const f = clamp(k) * 420, i = Math.min(419, Math.floor(f)); return v.copy(way[i]).lerp(way[i + 1], f - i).add(origin); }, draw(k) { u.drawn.value = k; } };
}

export { BULBS, createParis, createVoyage, hats, suit };
