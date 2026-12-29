import * as THREE from 'three/webgpu';
import {
  Fn, abs, cameraPosition, color, dot, float, floor, fract, fwidth, lights, max, min, mix, normalView, normalize, positionViewDirection, pow, sin, smoothstep, step, texture, uv, vec2, vec3
} from 'three/tsl';
import { KIND, Masonry, look, lerp } from './engine/shapes.js';
import { bumpNormal, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { MORE, roomMaterial } from './room.js';
import { BEAM, WALL, WINDOW, createBeams, createWindowLight } from './window-light.js';

// The upper room of a pearl merchant in Muharraq by day: coral stone under gypsum, carved panels, a wall of windows to the east with
// coloured glass over the shutters, carpets, cushions, and a low table with the red cloth on which pearls are sorted. Rooms like it
// still stand in Muharraq (the house of the Siyadi family, pearl merchants, is the best known); this one is made up after them.
//
// Metres of its own: x to the right, y up, z towards the one who looks and who sits at the table. The sun is js/window-light.js.
// How much of the open sky and of the sun on the carpets reaches each corner is worked out once and painted into the vertices.

const TAU = Math.PI * 2, HIGH = WALL.y1, BACK = 1.75, [X0, X1] = [WALL.x0, WALL.x1];
const TABLE = { x: [-0.5, 0.5], z: [-0.64, -0.02], y: 0.34, cloth: 0.346 };
const SEATS = { master: [-0.59, -1.04], buyer: [0.41, -1.04], broker: [-0.06, -1.86], me: [0, 0.4] };
const DOOR = { z: [-1.05, -0.17], high: 1.95 };
const SHUT = ['slats', 'open', 'half', 'slats'], WAY = { open: 1, half: 0.55, slats: 0.22 };

// --- Light, painted --------------------------------------------------------------------------------------------------------------------

/** What shines into the room besides the sun itself: [place, looks towards, area, colour]: the sky in the windows, and the sun that lies on the carpets and the red cloth */
const SOURCES = (() => {
  const list = [], s = 0.85 / -BEAM.y;
  WINDOW.at.forEach((x, i) => {
    const open = WAY[SHUT[i]];
    list.push([[x, 0.85, WALL.z], [0, 0, 1], 0.8, [1.35 * open, 1.5 * open, 1.7 * open]], [[x, 1.9, WALL.z], [0, 0, 1], 0.3, [0.36, 0.3, 0.3]]);
    list.push([[x + BEAM.x * s, 0.02, WALL.z + BEAM.z * s], [0, 1, 0], 1.0, [2.7 * open, 1.6 * open, 1.0 * open]]);
  });
  list.push([[0, TABLE.y, -0.35], [0, 1, 0], 0.3, [2.0, 0.42, 0.3]]);
  return list;
})();

function openAt([x, y, z], [nx, ny, nz]) {
  const near = Math.min(1, Math.max(0, (z + 0.35) / 0.8)), sum = [0.25 + 0.2 * near, 0.24 + 0.17 * near, 0.225 + 0.13 * near]; // (more towards the wall behind the one who looks, which stands in the sun)
  for (const [[sx, sy, sz], [mx, my, mz], area, tint] of SOURCES) {
    const d = [sx - x, sy - y, sz - z], l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, l = Math.sqrt(l2) || 1e-3;
    const c = Math.max(0, 0.12 + 0.88 * (d[0] * nx + d[1] * ny + d[2] * nz) / l), e = Math.max(0.04, -(d[0] * mx + d[1] * my + d[2] * mz) / l), k = area * c * e / (Math.PI * (l2 + area / 2));
    for (let i = 0; i < 3; i++) sum[i] += tint[i] * k;
  }
  // Less in the corners, under the table and behind the back of the master
  let ao = 1;
  const corner = (d, n) => { ao *= 1 - 0.5 * Math.exp(-Math.max(0, d) / 0.2) * (1 - Math.abs(n)); };
  if (z > WALL.z - 0.01 && Math.abs(x) < X1 + 0.01) { corner(X1 - Math.abs(x), nx); corner(HIGH - y, ny); corner(y, ny); corner(z - WALL.z, nz); }
  if (y < TABLE.y - 0.03) {
    const dx = Math.max(TABLE.x[0] - x, x - TABLE.x[1], 0), dz = Math.max(TABLE.z[0] - z, z - TABLE.z[1], 0);
    ao *= 1 - 0.8 * Math.exp(-Math.hypot(dx, dz) / 0.12) * (1 - y / TABLE.y * 0.6);
  }
  for (const who of ['master', 'buyer', 'broker']) { const [a, b] = SEATS[who], q = Math.hypot(x - a, z - b, y * 0.8); if (y < 0.5) ao *= 1 - 0.6 * Math.exp(-((q / 0.3) ** 2)); }
  return sum.map((v) => v * ao);
}

/** Whether the sun reaches the floor past the table (phones: there is no shadow map) */
function litAt([x, y, z]) {
  let light = 1;
  const top = TABLE.y - 0.01;
  if (y < top) {
    const s = (top - y) / -BEAM.y, a = x - BEAM.x * s, b = z - BEAM.z * s, d = Math.max(TABLE.x[0] - a, a - TABLE.x[1], TABLE.z[0] - b, b - TABLE.z[1]);
    light *= Math.min(1, Math.max(0, d / 0.02 + 0.5));
  }
  return light;
}

// --- Things ----------------------------------------------------------------------------------------------------------------------------

function furnish(m) {
  const rand = mulberry32(1912), of = (lo, hi) => lerp(lo, hi, rand());
  const lime = look(0xdccfb4, KIND.plaster), white = look(0xeee5d0, KIND.plaster), teak = look(0x4a2412, KIND.wood, { extra: 0.35 }), dark = look(0x2a150c, KIND.wood, { extra: 0.4 }), pole = look(0x3c2817, KIND.wood, { extra: 0.9 });
  const brass = look(0xd9a550, KIND.metal, { extra: 0.25 }), copper = look(0xb06a3c, KIND.metal, { extra: 0.35 }), studs = look(0x54250f, MORE.nails);
  const grid = (n, k, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k)));
  const skin = (rows, s, at, more) => m.skin(rows, s, { at, ...more });
  const box = (x, z, hx, hz, y0, y1, s, bottom = true) => m.box(x, z, 0, hx, hz, y0, y1, s, { bottom });
  const block = (p, half, s, turn = [0, 0, 0]) => { // a box turned as one likes
    const e = new THREE.Euler(...turn), c = (x, y, z) => { const v = new THREE.Vector3(x * half[0], y * half[1], z * half[2]).applyEuler(e); return [v.x + p[0], v.y + p[1], v.z + p[2]]; }, n = (x, y, z) => new THREE.Vector3(x, y, z).applyEuler(e).toArray();
    for (const [ax, u, w] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) for (const side of [-1, 1]) {
      const at = (a, b) => { const v = [0, 0, 0]; v[ax] = side; v[u] = a * side; v[w] = b; return c(...v); }, f = [0, 0, 0]; f[ax] = side;
      m.face3([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], n(...f), s, [[-half[u], -half[w]], [half[u], -half[w]], [half[u], half[w]], [-half[u], half[w]]].map(([a, b]) => (half[u] > half[w] ? [b * 9, a] : [a * 9, b])));
    }
  };

  // ---- A piece of wall with an opening in it, in rings from the outline of the opening out to the edge of the piece ----
  // T(a, y, d): a along the wall, d into it. Returns its outline
  const bay = (T, [a0, a1], [b0, b1], { mid, half, sill, spring, rise, deep }, s, sides, { mould = 0.05, steps = 18 } = {}) => {
    const raw = [], up = spring - sill, long = 4 * half + 2 * up + Math.PI * (half + rise) / 2 - 2 * half, N = 60;
    const line = [], total = 2 * half + 2 * up + Math.PI * (half + rise) / 2;
    for (let i = 0; i <= N; i++) {
      let q = i / N * total;
      if (q < half) line.push([mid + q, sill]); else if (q < half + up) line.push([mid + half, sill + q - half]);
      else if (q < total - half - up) { const g = (q - half - up) / (total - 2 * half - 2 * up) * Math.PI; line.push([mid + half * Math.cos(g), spring + rise * Math.sin(g)]); }
      else if (q < total - half) line.push([mid - half, spring - (q - (total - half - up))]); else line.push([mid - (total - q), sill]);
    }
    const c = [mid, (sill + spring + rise) / 2], out = line.map(([a, y]) => {
      const d = [a - c[0], y - c[1]], reach = Math.min(d[0] > 1e-6 ? (a1 - c[0]) / d[0] : d[0] < -1e-6 ? (a0 - c[0]) / d[0] : 99, d[1] > 1e-6 ? (b1 - c[1]) / d[1] : d[1] < -1e-6 ? (b0 - c[1]) / d[1] : 99);
      return [c[0] + d[0] * reach, c[1] + d[1] * reach];
    });
    for (const p of [[a0, b0], [a1, b0], [a1, b1], [a0, b1]]) { const far = out.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])); out[far.indexOf(Math.min(...far))] = p; }
    const ring = (t, d) => line.map(([a, y], i) => T(lerp(a, out[i][0], t), lerp(y, out[i][1], t), d)), flat = [1, 0.7, 0.42, 0.2, 0.06, 0];
    skin(flat.map((t) => ring(t, 0)), s, (i, j) => [lerp(line[j][0], out[j][0], flat[i]) + 9, lerp(line[j][1], out[j][1], flat[i])]);
    if (mould) {
      const grow = (k) => line.map(([a, y]) => { const d = [a - c[0], y - c[1]], l = Math.hypot(...d); return [a + d[0] / l * k * (half < 0.3 ? 1 : 1.3), y + d[1] / l * k]; });
      const rows = [[0, 0.004], [0.004, -0.02], [mould * 0.35, -0.03], [mould * 0.6, -0.018], [mould * 0.75, -0.024], [mould, 0]].map(([k, d]) => grow(k).map(([a, y]) => T(a, y, d)));
      skin(rows, white, (i, j) => [j * 0.06, i * 0.02]);
    }
    skin([0, 0.33, 0.66, 1].map((d) => line.map(([a, y]) => T(a, y, d * deep))), sides, (i, j) => [j * 0.07, i * 0.08]);
    return { line, c };
  };

  // ---- The wall of windows ----
  const front = (a, y, d) => [a, y, WALL.z - d], left = (a, y, d) => [X0 - d, y, a], right = (a, y, d) => [X1 + d, y, a], { half, sill, beam, spring } = WINDOW;
  WINDOW.at.forEach((x, w) => {
    bay(front, [w ? x - 0.575 : X0, w < 3 ? x + 0.575 : X1], [0, 2.56], { mid: x, half: half + 0.012, sill, spring, rise: half + 0.012, deep: 0.22 }, lime, white);
    // The beam between fanlight and shutters, the frame, and a sill of teak
    block([x, (beam[0] + beam[1]) / 2, WALL.z - 0.13], [half + 0.012, (beam[1] - beam[0]) / 2, 0.05], teak);
    block([x, sill + 0.01, WALL.z - 0.06], [half + 0.012, 0.018, 0.12], teak);
    for (const side of [-1, 1]) block([x + side * (half - 0.002), (sill + beam[0]) / 2, WALL.z - 0.13], [0.016, (beam[0] - sill) / 2, 0.04], teak);
    for (const side of [-1, 1]) {
      const open = SHUT[w] === 'open' || (SHUT[w] === 'half' && side < 0), wide = half - 0.02, y0 = sill + 0.035, y1 = beam[0] - 0.005, mid = (y0 + y1) / 2, h = (y1 - y0) / 2;
      // Open ones stand into the room, turned on their hinges
      const turn = open ? side * (w === 1 ? 1.9 : 1.75) : 0, hinge = [x + side * (half - 0.012), WALL.z - (open ? 0.05 : 0.13)], e = new THREE.Euler(0, turn, 0);
      const at = (a, y, d) => { const v = new THREE.Vector3(-side * a, 0, d).applyEuler(e); return [hinge[0] + v.x, y, hinge[1] + v.z]; };
      for (const a of [0.022, wide - 0.022]) block(at(a, mid, 0), [0.022, h, 0.014], teak, [0, turn, 0]);
      for (const y of [y0 + 0.032, y1 - 0.032]) block(at(wide / 2, y, 0), [wide / 2, 0.032, 0.0135], teak, [0, turn, 0]);
      for (let y = y0 + 0.085; y < y1 - 0.075; y += 0.046) block(at(wide / 2, y, 0), [wide / 2 - 0.042, 0.018, 0.0035], teak, [0.72, turn, 0, 'YXZ']);
      block(at(wide - 0.022, mid, 0.018), [0.006, 0.05, 0.006], brass, [0, turn, 0]);
    }
    // Turned bars before an open window, and a rail
    if (SHUT[w] !== 'slats') {
      for (const y of [0.557, 0.627]) block([x, y, WALL.z - 0.17], [half, 0.008, 0.012], dark);
      for (let i = 1; i < 9; i++) m.lathe(x - half + i * half * 2 / 9, WALL.z - 0.17, [[0.007, sill + 0.03], [0.007, sill + 0.09], [0.013, sill + 0.11], [0.006, sill + 0.14], [0.012, sill + 0.2], [0.007, 0.55]], 8, dark);
    }
  });
  // Between them, below the frieze, shallow niches of gypsum with what is shown to a guest: a sprinkler for rose water, a bowl of china
  [-1.175, -0.025, 1.125].forEach((x, w) => {
    const w2 = 0.115, y0 = 1.66, up = 1.98, rise = 0.15, line = []; for (let i = 0; i <= 24; i++) { const g = Math.PI * i / 24; line.push([x + Math.cos(g) * w2, up + Math.sin(g) * rise * (1 + 0.25 * Math.sin(g) ** 6)]); }
    const all = [[x, y0], [x + w2 * 0.5, y0], [x + w2, y0], ...line, [x - w2, y0], [x - w2 * 0.5, y0], [x, y0]], c = [x, 1.86], tones = [0x8f7b5d, 0xa08b6a, 0xc0ab88];
    // (a wall of plaster is drawn as a skin: the niche is painted into it, dark under its arch and lighter on its floor, and its frame stands out)
    skin([1, 0.72, 0.4, 0.02].map((k) => all.map(([a, y]) => front(c[0] + (a - c[0]) * k, c[1] + (y - c[1]) * k, -0.004))), look(tones[1], KIND.plaster, { shade: 0.72 }), (i, j) => [j * 0.02 + w, i * 0.05]);
    skin([[0, 0], [0.008, 0.016], [0.02, 0.022], [0.03, 0.012], [0.04, 0.02], [0.05, 0]].map(([k, d]) => all.map(([a, y]) => { const e = [a - c[0], y - c[1]], l = Math.hypot(...e); return front(a + e[0] / l * k, y + e[1] / l * k, -0.004 - d); })), white, (i, j) => [j * 0.05, i * 0.02]);
    block([x, y0 - 0.006, WALL.z + 0.035], [w2 + 0.045, 0.012, 0.04], white); block([x, y0 - 0.026, WALL.z + 0.02], [w2 + 0.02, 0.01, 0.024], white);
    const z = WALL.z + 0.036, foot = y0 + 0.006, china = look(0xe4dfd2, KIND.plain, { extra: 0.9 }), blue = look(0x24407c, KIND.plain, { extra: 0.9 });
    if (w === 1) {
      m.lathe(x, z, [[0.024, foot], [0.027, foot + 0.012], [0.05, foot + 0.034], [0.074, foot + 0.076], [0.08, foot + 0.1], [0.076, foot + 0.1], [0.045, foot + 0.05], [0, foot + 0.034]], 24, china);
      for (const [r2, y] of [[0.0765, 0.08], [0.0575, 0.046]]) m.tube(Array.from({ length: 25 }, (_, j) => { const g = j / 24 * TAU; return [x + Math.cos(g) * r2, foot + y, z + Math.sin(g) * r2]; }), 0.0032, 5, blue, { caps: false });
    } else m.lathe(x, z, [[0.03, foot], [0.033, foot + 0.006], [0.012, foot + 0.022], [0.011, foot + 0.034], [0.03, foot + 0.05], [0.04, foot + 0.075], [0.037, foot + 0.1], [0.018, foot + 0.125], [0.0085, foot + 0.15], [0.0055, foot + 0.24], [0.01, foot + 0.25], [0.0115, foot + 0.262], [0, foot + 0.27]], 20, w ? copper : look(0xe2ddcc, KIND.metal, { extra: 0.2 }));
  });
  // Over them a band of carved gypsum, and one more thin one under the ceiling
  const band = (T, a0, a1, y0, y1, count, extra) => { const h = y1 - y0, n = Math.round((a1 - a0) / h * count); skin(grid(4, Math.round((a1 - a0) / 0.14), (i, j) => T(lerp(a0, a1, j), lerp(y0, y1, i), 0.012)), look(0xe0d3b8, MORE.carved, { extra }), (i, j) => [j / Math.round((a1 - a0) / 0.14) * n, i / 4 * count]); };
  const ledge = (T, a0, a1, y, out = 0.035) => skin([[0.02, 0], [0.028, -out * 0.5], [0.012, -out], [-0.006, -out * 0.9], [-0.016, -out * 0.35], [-0.024, 0]].map(([h, d]) => Array.from({ length: 25 }, (_, j) => T(lerp(a0, a1, j / 24), y + h, d))), white, (i, j) => [j * 0.18, i * 0.02]);
  for (const [T, a0, a1] of [[front, X0 - 0.03, X1 + 0.03], [left, WALL.z - 0.03, BACK], [right, WALL.z - 0.03, BACK]]) {
    band(T, a0, a1, 2.55, 2.87, 2, 0.5);
    ledge(T, a0, a1, 2.545); ledge(T, a0, a1, 2.875);
    skin(grid(1, 30, (i, j) => T(lerp(a0, a1, j), lerp(2.86, HIGH, i), 0)), lime, (i, j) => [j * 0.15, i * 0.14]);
  }

  // ---- The side walls: blind arches with carved gypsum in them; in the right one the door ----
  const blind = (T, a0, a1) => {
    const mid = (a0 + a1) / 2, h = Math.min(0.36, (a1 - a0) / 2 - 0.12), o = { mid, half: h, sill: 0.62, spring: 1.72, rise: h * 1.15, deep: 0.05 }, { line, c } = bay(T, [a0, a1], [0, 2.56], o, lime, white, { mould: 0.045 });
    const deep = look(0xdccfb4, MORE.carved, { extra: 0.75 }), rows = [1, 0.75, 0.5, 0.25, 0.02];
    skin(rows.map((k) => line.map(([a, y]) => T(c[0] + (a - c[0]) * k, c[1] + (y - c[1]) * k, 0.05))), deep, (i, j) => [((line[j][0] - c[0]) * rows[i]) / 0.18 + 0.5, ((line[j][1] - c[1]) * rows[i]) / 0.18 + 0.5]);
  };
  for (let i = 0; i < 4; i++) blind(left, WALL.z + i * 1.1125, WALL.z + (i + 1) * 1.1125);
  const [d0, d1] = DOOR.z;
  blind(right, WALL.z, -1.85); blind(right, 0.45, BACK);
  bay(right, [-1.85, 0.45], [0, 2.56], { mid: (d0 + d1) / 2, half: (d1 - d0) / 2, sill: 0.005, spring: DOOR.high - 0.12, rise: 0.12, deep: 0.3 }, lime, white, { mould: 0.07 });
  // Its leaves stand open to the passage, where a second window gives a little light
  for (const [z, turn] of [[d0, 0.42], [d1, -0.42]]) {
    const side = z === d0 ? 1 : -1, w = (d1 - d0) / 2, c = [X1 + 0.28 + Math.sin(Math.abs(turn) + 0.7) * w / 2, 0.97, z + side * Math.cos(Math.abs(turn) + 0.7) * w / 2];
    block(c, [0.018, 0.96, w / 2], teak, [0, side * (Math.abs(turn) + 0.7), 0]);
  }
  skin(grid(8, 8, (i, j) => [X1 + 1.5, i * 2.6, lerp(-1.9, 0.7, j)]), look(0xb29d78, KIND.plaster), (i, j) => [j * 0.3, i * 0.3]);
  skin(grid(2, 6, (i, j) => [X1 + 0.02 + i * 1.5, 0.004, lerp(-1.9, 0.7, j)]), look(0xa08a66, KIND.plaster), (i, j) => [j * 0.4, i * 0.7]);
  // The wall behind the one who looks
  skin(grid(12, 20, (i, j) => [lerp(X1, X0, j), i * HIGH, BACK]), lime, (i, j) => [j * 0.24, i * 0.25]);

  // ---- The ceiling: poles of mangrove, split bamboo and mats over them ----
  skin(grid(16, 18, (i, j) => [lerp(X0, X1, j), HIGH, lerp(WALL.z, BACK, i)]), look(0x8f7347, MORE.ceiling), (i, j) => [j / 18 * 4.8, i / 16 * 4.45]);
  for (let i = 0; i < 15; i++) {
    const z = WALL.z + 0.18 + i * 0.3 + of(-0.03, 0.03), r = of(0.042, 0.054), sag = of(-0.02, 0.01);
    m.tube(Array.from({ length: 11 }, (_, k) => [lerp(X0, X1, k / 10), HIGH - 0.045 + sag * Math.sin(k / 10 * Math.PI), z + 0.014 * Math.sin(k + i * 2)]), (t) => r * (1 - 0.12 * t), 8, pole, { caps: false });
  }

  // ---- The floor: gypsum, on it carpets ----
  skin(grid(22, 24, (i, j) => [lerp(X0, X1, j), 0, lerp(WALL.z, BACK, i)]), look(0xb7a582, KIND.plaster), (i, j) => [j / 24 * 4.8, i / 22 * 4.45]);
  const carpet = (x, z, w, d, hex, turn = 0, y = 0.012) => {
    const first = m.position.length / 3, R = Math.round(d / 0.05), C = Math.round(w / 0.055), c = Math.cos(turn), s = Math.sin(turn), p0 = of(0, 6);
    skin(grid(R, C, (i, j) => { const a = (j - 0.5) * w, b = (0.5 - i) * d, wave = 0.004 * Math.sin(a * 5 + p0) * Math.sin(b * 6 + p0) + 0.003 * Math.sin(a * 13 + b * 4); return [x + a * c - b * s, y + Math.max(0, wave), z + a * s + b * c]; }), look(hex, MORE.carpet, { extra: d / 4 }), (i, j) => [(j / C - 0.5) * w, (i / R - 0.5) * d]);
    for (let i = first; i < m.position.length / 3; i++) m.kind[i * 4 + 3] = Math.round(w / 4 * 255);
  };
  carpet(-0.05, -1.36, 3.3, 2.3, 0x7a1d14);
  carpet(0.1, 0.62, 2.9, 1.9, 0x7c2a1c, 0.03, 0.02);
  carpet(-1.95, -0.5, 0.75, 2.6, 0x64201a, 0, 0.022);
  carpet(2.0, -0.4, 0.8, 2.4, 0x6a2a1c, 0.02, 0.018);

  // ---- Seats along the left wall and under the windows: mattresses, and bolsters leaning on the wall ----
  const cushion = (x, y, z, [rx, ry, rz], lean, turn, s, stripes) => { const c = Math.cos(turn), q = Math.sin(turn); skin(grid(14, 18, (i, j) => {
    const t = Math.sin(lerp(-1, 1, i) * 1.5), g = j * TAU, ends = Math.max(0, 1 - Math.abs(t) ** 5) ** 0.45, sq = (v) => Math.sign(v) * Math.abs(v) ** 0.62, u = sq(Math.sin(g)) * ry * ends * (1 + 0.03 * Math.sin(t * 7 + g)), w = sq(Math.cos(g)) * rz * ends * (1 - 0.12 * Math.max(0, Math.sin(g)));
    const a = t * rx * (0.97 + 0.03 * Math.abs(Math.sin(g))), b = w * Math.cos(lean) - u * Math.sin(lean);
    return [x + a * c + b * q, y + u * Math.cos(lean) + w * Math.sin(lean), z - a * q + b * c];
  }), s, (i, j) => (stripes ? [j / 18 * 0.9, i / 14] : [i / 14 * rx * 2, j / 18])); };
  const velvet = look(0x5a1c18, KIND.cloth, { extra: 0.4 });
  cushion(-2.02, 0.075, -0.55, [1.35, 0.07, 0.31], 0, Math.PI / 2, velvet);
  [[-1.55, 0x7a1d16, 0.2], [-0.75, 0x1f2f4a, 0.5], [0.05, 0x74201c, 0.8]].forEach(([z, hex, k]) => cushion(-2.24, 0.34, z, [0.36, 0.2, 0.09], 0.22, Math.PI / 2, look(hex, MORE.woven, { extra: k }), true));
  // What the two who bargain sit on, and one for me
  cushion(SEATS.master[0], 0.05, SEATS.master[1], [0.29, 0.045, 0.27], 0, 0.2, look(0x6d1c18, KIND.cloth, { extra: 0.5 }));
  cushion(SEATS.buyer[0], 0.07, SEATS.buyer[1], [0.27, 0.065, 0.25], 0, -0.15, look(0x3a5580, KIND.cloth, { extra: 0.5 }));
  for (const y of [0.05, 0.14]) cushion(SEATS.broker[0], y, SEATS.broker[1], [0.27 + y * 0.1, 0.045, 0.25], 0, 0.1 - y, look(y < 0.1 ? 0x23405a : 0x6e2a1e, KIND.cloth, { extra: 0.5 })); // (he sits a little higher, so that one sees him between the two)

  // ---- The low table ----
  const [t0, t1] = TABLE.x, [z0, z1] = TABLE.z, top = TABLE.y;
  box((t0 + t1) / 2, (z0 + z1) / 2, (t1 - t0) / 2, (z1 - z0) / 2, top - 0.03, top, teak);
  box((t0 + t1) / 2, (z0 + z1) / 2, (t1 - t0) / 2 - 0.03, (z1 - z0) / 2 - 0.03, top - 0.1, top - 0.03, teak);
  for (const x of [t0 + 0.05, t1 - 0.05]) for (const z of [z0 + 0.05, z1 - 0.05]) m.lathe(x, z, [[0.022, 0.012], [0.03, 0.03], [0.02, 0.06], [0.027, 0.12], [0.034, 0.17], [0.022, 0.215], [0.03, 0.24]], 12, dark);

  // ---- Next to the master: his iron bound chest, account books, the coffee and the burner for incense ----
  const cx = -1.32, cz = -0.46;
  box(cx, cz, 0.3, 0.19, 0.02, 0.3, teak); box(cx, cz, 0.315, 0.205, 0.3, 0.345, teak); box(cx, cz, 0.315, 0.205, 0.01, 0.045, dark);
  const row = (p, q, up, h = 0.0085) => { const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], n = Math.max(1, Math.round(Math.hypot(...d) / (h * 2.35))), to = (r, s) => r.map((v, i) => v + s * up[i] * h), f = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]], l = Math.hypot(...f) || 1; m.face3([to(p, -1), to(q, -1), to(q, 1), to(p, 1)], f.map((v) => v / l), studs, [[0, -1], [n, -1], [n, 1], [0, 1]]); };
  for (const y of [0.07, 0.16, 0.275]) { row([cx - 0.28, y, cz + 0.1915], [cx + 0.28, y, cz + 0.1915], [0, 1, 0]); row([cx + 0.3015, y, cz + 0.17], [cx + 0.3015, y, cz - 0.17], [0, 1, 0]); }
  for (let i = 0; i < 4; i++) row([cx - 0.28 + i * 0.1867, 0.07, cz + 0.1915], [cx - 0.28 + i * 0.1867, 0.275, cz + 0.1915], [-1, 0, 0]);
  row([cx - 0.3, 0.322, cz + 0.2065], [cx + 0.3, 0.322, cz + 0.2065], [0, 1, 0], 0.0105); row([cx + 0.3165, 0.322, cz + 0.19], [cx + 0.3165, 0.322, cz - 0.19], [0, 1, 0], 0.0105);
  [[0x53281a, 0.13, 0.036], [0x2f3a2c, 0.12, 0.03], [0x6b1c18, 0.11, 0.032]].reduce((y, [hex, long, thick], i) => {
    const x = cx - 0.1 + of(-0.012, 0.012), z = cz - 0.02, hide = look(hex, KIND.plain, { extra: 0.5 });
    box(x, z, long, 0.085, y, y + thick, hide); box(x + 0.004, z + 0.004, long, 0.083, y + 0.005, y + thick - 0.005, look(0xb79f74, KIND.cloth));
    return y + thick;
  }, 0.3455);
  const dallah = (x, y, z, k, s, spin) => {
    m.lathe(x, z, [[0.05, 0], [0.066, 0.006], [0.075, 0.03], [0.071, 0.062], [0.047, 0.098], [0.036, 0.118], [0.05, 0.146], [0.054, 0.152], [0.05, 0.158], [0.04, 0.176], [0.014, 0.196], [0.009, 0.206], [0.015, 0.216], [0.008, 0.232], [0, 0.246]].map(([r, up]) => [r * k, y + up * k]), 20, s);
    const c = Math.cos(spin), q = Math.sin(spin), P = (a, up, b) => [x + (a * c - b * q) * k, y + up * k, z + (a * q + b * c) * k];
    skin([[0.03, 0.098, 0.022], [0.062, 0.118, 0.022], [0.092, 0.15, 0.017], [0.112, 0.168, 0.011], [0.13, 0.163, 0.006], [0.138, 0.15, 0.002]].map(([a, up, r]) => Array.from({ length: 9 }, (_, j) => { const g = j / 8 * TAU; return P(a + Math.cos(g) * r * 0.4, up + Math.cos(g) * r * 0.9, Math.sin(g) * r * 0.8); })), s);
    m.tube([[-0.046, 0.142], [-0.078, 0.15], [-0.102, 0.125], [-0.1, 0.07], [-0.072, 0.034]].map(([a, up]) => P(a, up, 0)), 0.0055 * k, 6, s);
  };
  const tx = -1.2, tz = -1.18;
  m.lathe(tx, tz, [[0.02, 0.02], [0.17, 0.023], [0.195, 0.034], [0.2, 0.037], [0.194, 0.031], [0.168, 0.027], [0, 0.026]], 32, copper);
  dallah(tx + 0.03, 0.028, tz - 0.03, 1.15, brass, 0.6); dallah(tx - 0.1, 0.028, tz + 0.05, 0.85, brass, 0.9);
  for (const [a, b] of [[0.12, 0.08], [0.06, 0.12], [0.14, 0.01]]) m.lathe(tx + a, tz + b, [[0.012, 0.028], [0.021, 0.04], [0.027, 0.06], [0.0285, 0.068], [0.026, 0.066], [0.019, 0.042], [0, 0.039]], 16, look(0xe6ddcb, KIND.plain, { extra: 0.9 }));
  // The burner stands behind the table, between the two men: the smoke that shows the beams comes from here
  const bx = -0.26, bz = -1.68;
  m.lathe(bx, bz, [[0.055, 0.02], [0.06, 0.03], [0.03, 0.05], [0.018, 0.085], [0.024, 0.11], [0.055, 0.14], [0.066, 0.185], [0.06, 0.185], [0.05, 0.15], [0, 0.145]], 16, brass);
  for (let i = 0; i < 4; i++) { const g = i / 4 * TAU + 0.5; m.lathe(bx + Math.cos(g) * 0.058, bz + Math.sin(g) * 0.058, [[0.006, 0.18], [0.007, 0.2], [0, 0.222]], 6, brass); }
}

// --- What only this room has ----------------------------------------------------------------------------------------------------------------

/** The fanlights: gypsum cut into rosettes and stars, coloured glass set in it. Seen against the sky: the glass glows, the gypsum is dark with bright edges */
function fanlights(light, hemi) {
  const { map, here, u } = light, position = [], index = [], { half, beam, spring } = WINDOW, z = WALL.z - 0.1;
  const normal = [];
  WINDOW.at.forEach((x) => {
    const y0 = beam[1] - 0.01, y1 = spring + half + 0.02, k = position.length / 3, w = half + 0.02;
    for (const [a, b] of [[x - w, y0], [x + w, y0], [x + w, y1], [x - w, y1]]) { position.push(a, b, z); normal.push(0, 0, 1); }
    index.push(k, k + 1, k + 2, k, k + 2, k + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(index);
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  mat.name = 'Fanlight';
  const at = here.xy.sub(vec2(WALL.x0, WALL.y0)).div(vec2(WALL.x1 - WALL.x0, HIGH)), st = vec2(at.x, at.y.oneMinus()), glass = texture(map, st).rgb.toVar(), wide = texture(map, st).level(1.6).rgb.toVar();
  const through = smoothstep(0.02, 0.3, max(glass.r, max(glass.g, glass.b))).toVar(), near = smoothstep(0.0, 0.5, max(wide.r, max(wide.g, wide.b)));
  const n = tableNoise(here.xy.mul(46)).toVar(), seed = tableNoise(here.xy.mul(210)).toVar();
  mat.colorNode = mix(color(0xe3d8c2).mul(n.x.mul(0.2).add(0.85)), vec3(0.02), through);
  // Old glass, coloured through and through: where it is thick the colour is deep, thin and pale at one side, with streaks and small bubbles;
  // and brighter towards the place behind it where the sun stands
  const streak = tableNoise(vec2(here.x.mul(9).add(here.y.mul(21)), here.y.mul(7).sub(here.x.mul(5)))).toVar(), thick = n.x.mul(0.8).add(streak.y.mul(1.1)).add(0.35).toVar();
  const eye = cameraPosition.sub(vec3(light.origin.x, light.origin.y, light.origin.z)), towards = dot(normalize(here.sub(eye)), u.beam.negate()).clamp(0, 1), sunny = towards.pow(10).mul(1.5).add(0.62);
  const deep = pow(glass.max(1e-4), vec3(thick)).mul(vec3(0.92, 0.9, 1.0)).toVar();
  mat.emissiveNode = deep.mul(streak.x.mul(0.35).add(0.75)).mul(smoothstep(0.86, 0.95, seed.z).mul(0.5).add(1)).mul(through).mul(u.sky).mul(u.power).mul(sunny).mul(2.5).add(wide.mul(through.oneMinus()).mul(0.32).mul(u.power));
  mat.normalNode = bumpNormal(near.mul(-0.006).add(n.z.mul(0.0006)));
  mat.roughnessNode = mix(float(0.9), float(0.2), through);
  mat.aoNode = float(0.32);
  mat.lightsNode = hemi;
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Fanlights';
  return mesh;
}

/** What one sees through the open shutters: the sky of the morning, the sea with boats that lie at anchor, and flat roofs below */
function outside(light) {
  const { here, u } = light, mat = new THREE.MeshBasicNodeMaterial({ fog: false });
  mat.colorNode = Fn(() => {
    const eye = cameraPosition.sub(vec3(light.origin.x, light.origin.y, light.origin.z)), d = here.sub(eye).normalize().toVar(), up = d.y.div(d.z.negate().max(0.05)).toVar(), a = d.x.div(d.z.negate().max(0.05)).toVar();
    const sky = mix(vec3(1.0, 0.93, 0.8), vec3(0.42, 0.66, 0.95), smoothstep(0.0, 0.75, up)).mul(mix(float(2.1), float(1.7), smoothstep(0, 0.7, up))).toVar();
    const deep = smoothstep(0, -0.2, up), wave = tableNoise(vec2(a.div(up.negate().max(0.004)).mul(3.0).add(u.time.mul(0.1)), float(1).div(up.negate().max(0.004)).mul(1.6).add(u.time.mul(0.22)))).x;
    const sea = mix(vec3(0.75, 0.95, 0.95), vec3(0.12, 0.5, 0.56), deep).mul(wave.mul(0.4).add(0.8)).mul(mix(float(1.9), float(1.3), deep)).toVar();
    const c = mix(sea, sky, smoothstep(-0.0015, 0.0015, up)).toVar();
    // Boats at anchor: a hull, a mast that leans forward, the long yard across it
    const boat = (x, s) => {
      const q = vec2(a.sub(x), up.add(0.006)).div(s).toVar(), hull = step(abs(q.x), mix(float(0.42), float(0.56), q.y.add(0.1).div(0.16))).mul(step(-0.08, q.y)).mul(step(q.y, abs(q.x).mul(abs(q.x)).mul(0.22).add(0.045)));
      const mast = step(abs(q.x.sub(q.y.mul(0.14)).sub(0.02)), 0.0085).mul(step(0, q.y)).mul(step(q.y, 0.8)), yard = step(abs(q.y.sub(q.x.mul(0.42)).sub(0.56)), 0.009).mul(step(abs(q.x), 0.58));
      return max(hull, max(mast, yard));
    };
    const boats = max(max(boat(-0.13, 0.1), boat(0.2, 0.075)), max(boat(0.42, 0.13), max(boat(-0.42, 0.06), boat(-0.72, 0.1))));
    c.assign(mix(c, vec3(0.34, 0.27, 0.23).mul(1.5), boats.mul(0.8)));
    // The roofs of Muharraq below, white with lime, and a wind tower
    const cell = floor(a.mul(3.2)), h = fract(sin(cell.mul(12.9)).mul(43758.5)).toVar(), roof = float(-0.3).add(h.mul(0.13)).toVar(), wall = step(up, roof), side = fract(a.mul(3.2));
    const lime = mix(vec3(1.0, 0.86, 0.66), vec3(0.62, 0.52, 0.44), step(side, h.mul(0.3).add(0.12))).mul(1.7).mul(step(0.35, abs(fract(side.mul(3)).sub(0.5)).add(step(up, roof.sub(0.06)))).mul(0.35).add(0.65));
    c.assign(mix(c, lime, wall));
    return c.mul(u.power);
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(14, 9).translate(0, 1.2, WALL.z - 2.2), mat);
  mesh.name = 'Outside';
  return mesh;
}

const fold = (d, w) => Math.exp(-((d / w) ** 2));
/** How far the red cloth stands off the table at x, z (m): laid away folded in eight, soft ridges stay; and it is pushed together a little where nobody works on it */
function clothUp(a, z) {
  const calm = 1 - 0.75 * fold(Math.hypot(a, z + 0.3), 0.16);
  return (0.0016 * (fold(a - 0.155, 0.006) + fold(a + 0.16, 0.006)) + 0.0014 * fold(z + 0.33, 0.006) + 0.0022 * Math.sin(a * 21 + z * 9 + 1) * Math.sin(z * 17 - a * 6) + 0.006 * Math.max(0, Math.sin(a * 9 - z * 13 + 2)) ** 9 + 0.005 * Math.max(0, Math.sin(a * 6 + z * 15 - 0.6)) ** 10) * calm
    + 0.013 * fold(z + 0.13 + 0.05 * Math.sin(a * 5 + 0.4) + a * 0.3, 0.014) * fold(a + 0.2, 0.075) + 0.008 * fold(z + 0.085 - 0.04 * Math.sin(a * 7) - a * 0.2, 0.011) * fold(a + 0.22, 0.08); // (pushed together towards the one who works)
}

/** The red cloth over the table: fine wool with a nap, a border of gold thread, and the folds it was laid away in */
function redCloth(light, hemi) {
  const [x0, x1] = TABLE.x, [z0, z1] = TABLE.z, y = TABLE.cloth, W = 0.94, over = 0.16, n = 96, k = 84, long = z1 - z0 + 2 * over, position = [], at = [], index = [], ao = [];
  for (let i = 0; i <= k; i++) for (let j = 0; j <= n; j++) {
    const a = (j / n - 0.5) * W, s = i / k * long, d = s - over, drop = Math.max(0, -d, d - (z1 - z0)), z = Math.min(z1 + 0.012, Math.max(z0 - 0.012, z0 + d)), side = d < 0 ? -1 : 1, hang = Math.min(1, drop / 0.05);
    const up = clothUp(a, z);
    const wave = 0.016 * Math.sin(a * 24 + side) * hang + 0.008 * Math.sin(a * 41 + 2) * hang;
    position.push(a + 0.01 * Math.sin(i * 0.3) * 0.4, y + up * (1 - hang) - drop, z + side * (0.012 * Math.min(1, drop / 0.012) + wave * Math.min(1, drop / 0.08) + drop * 0.05));
    at.push(a, s);
    if (i < k && j < n) { const p = i * (n + 1) + j; index.push(p, p + n + 1, p + 1, p + 1, p + n + 1, p + n + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(at, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  mat.name = 'RedCloth';
  const p = uv(), wide = fwidth(p).toVar(), px = max(wide.x, wide.y).toVar();
  // A twill: every thread goes over two and under two, one step on in the next row
  const thread = p.mul(1500).toVar(), seen = smoothstep(0.55, 0.12, px.mul(1500)).toVar(), cell = floor(thread), over2 = step(0.5, fract(cell.x.add(cell.y).mul(0.25))), q = abs(fract(thread).sub(0.5)).mul(2);
  const bump = mix(q.x, q.y, over2).oneMinus().mul(seen).toVar(), rib = sin(p.x.add(p.y).mul(1500 * Math.PI / 2)).mul(smoothstep(0.42, 0.14, px.mul(1000))).toVar(), nap = tableNoise(p.mul(420)).toVar(), broad = tableNoise(p.mul(11)).toVar(), mid = tableNoise(p.mul(60)).toVar();
  const edge = min(float(W / 2).sub(abs(p.x)), min(p.y, float(long).sub(p.y))).toVar(), line = (d, w) => smoothstep(px.add(w), max(float(w).sub(px), 0), abs(edge.sub(d)));
  const tooth = abs(fract(p.x.add(p.y).mul(62)).sub(0.5)).mul(0.016), gold = max(max(line(0.018, 0.0016), line(0.034, 0.0012)), smoothstep(px, px.negate(), abs(edge.sub(0.026)).sub(tooth.mul(0.55)))).toVar();
  const view = dot(normalView, positionViewDirection).abs();
  const base = mix(vec3(0.27, 0.016, 0.02), vec3(0.38, 0.026, 0.024), broad.x).mul(mid.y.mul(0.24).add(0.86)).mul(nap.x.mul(0.3).add(0.84)).mul(bump.mul(0.3).add(0.8)).mul(rib.mul(0.06).add(1));
  mat.colorNode = mix(base, vec3(0.62, 0.36, 0.09).mul(nap.y.mul(0.6).add(0.65)), gold);
  // The nap catches the light at the edges of every fold
  const open = Fn(() => light.rodOpen(light.here))().toVar();
  mat.emissiveNode = vec3(0.075, 0.006, 0.006).mul(view.oneMinus().pow(3)).mul(gold.oneMinus()).mul(open);
  mat.roughnessNode = mix(float(0.88), float(0.38), gold);
  mat.metalnessNode = gold.mul(0.75);
  mat.normalNode = bumpNormal(bump.mul(0.00012).add(rib.mul(0.00004)).add(nap.x.mul(0.00016)).add(mid.x.mul(0.0011)).add(broad.y.mul(0.003)).add(gold.mul(0.0004)));
  mat.aoNode = open.mul(0.75);
  mat.lightsNode = hemi;
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'RedCloth';
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** The room round `origin`. Returns { group, light, hemi, material, bake(at) ... } */
async function createUpperRoom(tale, origin) {
  const light = createWindowLight(origin, SHUT), group = new THREE.Group();
  group.name = 'UpperRoom';
  group.position.copy(origin);
  const hemi = new THREE.HemisphereLight(0xe8ecf4, 0xb8866a, 4.1);
  hemi.position.set(-0.5, 1, -0.3); // (more of it from the windows: so that faces and cloth have a light and a dark side)
  hemi.updateMatrixWorld(); // (it is in no scene: without this its direction is nowhere)
  // People get it from the side of the windows: a face has a light half and one in the brown of the room
  const side = new THREE.HemisphereLight(0xf4f6fa, 0x4a3124, 5.0);
  side.position.set(-1, 0.42, -0.12);
  side.updateMatrixWorld();
  const both = lights([hemi, light.sun]), free = lights([hemi, light.shaded]), folk = lights([side, light.shaded]);
  await tale.step('Opening the shutters');
  const m = new Masonry({ x: 0, z: 0 });
  m.casting = false;
  m.foot = 0;
  furnish(m);
  const eye = [0, 1.1, 0.3];
  for (let i = 0; i < m.position.length / 3; i++) {
    const p = [m.position[i * 3], m.position[i * 3 + 1], m.position[i * 3 + 2]];
    let n = [m.normal[i * 3], m.normal[i * 3 + 1], m.normal[i * 3 + 2]];
    if (n[0] * (eye[0] - p[0]) + n[1] * (eye[1] - p[1]) + n[2] * (eye[2] - p[2]) < 0) n = n.map((v) => -v);
    const e = openAt(p, n), l = e[0] * 0.3 + e[1] * 0.55 + e[2] * 0.15;
    m.kind[i * 4 + 2] = Math.round(255 * Math.min(1, l));
    // (the colour of what throws the light back goes into the tint)
    for (let k = 0; k < 3; k++) m.tint[i * 4 + k] = Math.round(Math.min(255, m.tint[i * 4 + k] * lerp(1, e[k] / l, 0.34)));
    m.tint[i * 4 + 3] = Math.round(255 * litAt(p));
  }
  const material = roomMaterial({ hemi, lamp: { painted: light.painted, power: float(1) } }), mesh = new THREE.Mesh(m.geometry(), material);
  mesh.name = 'Room';
  mesh.receiveShadow = true;
  await tale.step('Spreading the red cloth');
  const cloth = redCloth(light, free), glass = fanlights(light, lights([hemi])), view = outside(light), beams = createBeams(light);
  // (what throws a shadow on computers: the table; the wall of windows is in the light itself)
  const table = new THREE.Mesh(new THREE.BoxGeometry(TABLE.x[1] - TABLE.x[0], 0.09, TABLE.z[1] - TABLE.z[0]).translate((TABLE.x[0] + TABLE.x[1]) / 2, TABLE.y - 0.047, (TABLE.z[0] + TABLE.z[1]) / 2), new THREE.MeshStandardNodeMaterial({ color: 0x1a0d08 }));
  group.add(mesh, cloth, glass, view, beams.group);
  return {
    group, light, hemi, side, both, free, folk, material, cloth, beams, mesh, triangles: m.triangles, table,
    /** What shines in the brass and lights the shadows is the room itself, seen from `at`: it takes the place of the sky for as long as one is in here */
    bake(sky, at = [0, 0.72, -0.3]) {
      const scene = new THREE.Scene(), shown = beams.group.visible, was = group.parent;
      scene.add(group);
      beams.group.visible = false;
      group.updateMatrixWorld(true);
      sky.pmremGenerator.fromScene(scene, 0.012, 0.05, 40, { position: new THREE.Vector3(...at).add(origin), renderTarget: sky.envRenderTarget });
      beams.group.visible = shown;
      if (was) was.add(group);
    },
    update(elapsed) { light.u.time.value = elapsed; },
    dispose() { light.dispose(); }
  };
}

export { DOOR, SEATS, TABLE, clothUp, createUpperRoom };
