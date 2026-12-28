import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, dot, exp, float, floor, fract, fwidth, length, lights, max, min, mix, normalize, positionLocal, positionWorld, sin, smoothstep, step, uniform, uniformArray, uv, varying, vec2, vec3, vec4
} from 'three/tsl';
import { KIND, Masonry, look, lerp } from './engine/shapes.js';
import { hash2D, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { periodMaterial } from './engine/surfaces.js';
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
const PANE = { x: [-0.92, 0.92], y: [0.7, 2.3] }, DESK = 0.8, BULBS = [-0.72, -0.36, 0, 0.36, 0.72], BULB = { y: 2.17, z: -0.16 };
const BUST = { x: 0, y: DESK + 0.005, z: -0.4 };
const _V = new THREE.Vector3();

// --- The bust and what hangs on it --------------------------------------------------------------------------------------------------------

const GIRTH = [[0, 0.092, 0.05], [0.02, 0.112, 0.06], [0.06, 0.137, 0.073], [0.11, 0.158, 0.082], [0.155, 0.166, 0.082], [0.188, 0.153, 0.075], [0.213, 0.121, 0.067], [0.236, 0.087, 0.06], [0.262, 0.064, 0.055], [0.295, 0.054, 0.051], [0.335, 0.052, 0.05], [0.37, 0.056, 0.053]];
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
const lean = (y) => 0.05 - y * 0.24; // (it leans back a little)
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
  const hemi = new THREE.HemisphereLight(0x5a6c8c, 0x2a2420, 0.9), keys = [-0.45, 0.45].map((x) => { const l = new THREE.PointLight(warm, 0, 6, 1.8); l.position.copy(origin).add(_V.set(x, 2.02, 0.02)); return l; });
  const out = new THREE.PointLight(warm, 0, 14, 1.6); // what falls through the glass on the pavement and on those who stop
  out.position.copy(origin).add(_V.set(0, 1.75, 0.12));
  for (const l of [hemi, ...keys, out]) l.updateMatrixWorld();
  const inside = lights([hemi, ...keys]), outside = lights([hemi, out]);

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
  const velvet = look(0x0b0c16, KIND.cloth, { extra: 0.7 }), silk = look(0x51604f, KIND.cloth, { extra: 1 }), wood = look(0x1f2a22, KIND.wood, { extra: 0.1 }), gilt = look(0xd0a04a, KIND.metal, { extra: 0.15 }), stone = look(0x8d8578, KIND.plaster), marble = look(0xb9b2a6, KIND.plain, { extra: 0.9 });

  make((m) => {
    // The desk in the window: marble, on it steps of dark velvet, a curtain of silk behind
    m.box(0, -0.45, 0, 0.98, 0.45, 0.7, DESK - 0.02, marble);
    m.skin(grid(26, 40, (i, j) => {
      const x = lerp(-0.93, 0.93, j), s = i / 26 * 1.0, z = -0.04 - Math.min(s, 0.86), up = s > 0.52 ? Math.min(0.09, (s - 0.52) * 3) : 0;
      return [x, DESK + up + 0.0035 * Math.sin(x * 14 + z * 5) * Math.sin(z * 11) + 0.006 * Math.max(0, Math.sin(x * 5 - z * 9)) ** 8, z];
    }), velvet, { at: (i, j) => [j * 0.046, i * 0.038] });
    m.skin(grid(14, 150, (i, j) => { const x = lerp(-1.0, 1.0, j), y = lerp(DESK, 2.36, i), a = x * 62 + Math.sin(x * 9) * 1.2; return [x + 0.006 * Math.sin(a * 2), y, -0.84 + 0.022 * Math.sin(a) + 0.006 * Math.sin(a * 2.3 + y)]; }), silk, { at: (i, j) => [j * 0.013, i * 0.11] });
    for (const s of [-1, 1]) m.skin(grid(4, 6, (i, j) => [s * 0.97, lerp(0.7, 2.36, i), -0.9 * j]), look(0x2a221c, KIND.wood, { extra: 0.3 }), { at: (i, j) => [j * 0.6, i * 0.4] });
    m.box(0, -0.45, 0, 1.0, 0.47, 2.355, 2.42, look(0x2a221c, KIND.wood, { extra: 0.3 }), { bottom: true });
    // The bust
    m.skin(grid(40, 48, (i, j) => { const y = i * 0.37, [w, d] = girthAt(y), a = j * TAU, sq = (v) => Math.sign(v) * Math.abs(v) ** 0.86; return [BUST.x + sq(Math.cos(a)) * w, BUST.y + y, BUST.z + lean(y) + sq(Math.sin(a)) * d]; }), velvet, { at: (i, j) => [j * 0.018, i * 0.01], closed: true });
    m.skin([1, 0.7, 0.3, 0].map((k) => Array.from({ length: 25 }, (_, j) => { const [w, d] = girthAt(0.37), a = j / 24 * TAU; return [BUST.x + Math.cos(a) * w * k, BUST.y + 0.37 + 0.01 * (1 - k * k), BUST.z + lean(0.37) + Math.sin(a) * d * k]; })), velvet, { at: (i, j) => [j * 0.01, i * 0.01] });
    // Beside it a long case with rows of pearls, and a small stand for a pair of drops
    const tray = (x, z, w, d, turn) => { const c = Math.cos(turn), s = Math.sin(turn); m.skin(grid(10, 8, (i, j) => { const a = (j - 0.5) * w, b = (0.5 - i) * d, y = DESK + 0.012 + i * 0.05; return [x + a * c + b * s, y + 0.0025 * Math.sin(i * 10 / 10 * TAU * 5), z - a * s + b * c]; }), look(0x191722, KIND.cloth, { extra: 0.6 }), { at: (i, j) => [j * 0.03, i * 0.02] }); m.box(x, z, -turn, w / 2 + 0.012, d / 2 + 0.012, DESK, DESK + 0.012, look(0x3c1614, KIND.wood, { extra: 0.05 })); };
    tray(-0.5, -0.27, 0.3, 0.17, 0.25); tray(0.52, -0.25, 0.2, 0.13, -0.3);
    m.lathe(0.33, -0.5, [[0.045, DESK + 0.09], [0.047, DESK + 0.1], [0.012, DESK + 0.112], [0.006, DESK + 0.14], [0.005, DESK + 0.24], [0.009, DESK + 0.25], [0, DESK + 0.256]], 24, gilt);
    m.tube([[0.27, DESK + 0.236, -0.5], [0.33, DESK + 0.244, -0.5], [0.39, DESK + 0.236, -0.5]], 0.0022, 8, gilt);
    // The rail with the lamps: small bulbs under shades of brass
    m.tube([[-0.93, 2.27, BULB.z - 0.03], [0.93, 2.27, BULB.z - 0.03]], 0.007, 8, gilt);
    for (const x of BULBS) { m.lathe(x, BULB.z, [[0.052, BULB.y - 0.006], [0.05, BULB.y + 0.012], [0.034, BULB.y + 0.045], [0.014, BULB.y + 0.062], [0.012, BULB.y + 0.09], [0, BULB.y + 0.095]], 20, gilt); }
  }, inside, 'Window');

  make((m) => {
    // The front of the shop: painted wood, stone beside and over it
    const [x0, x1] = PANE.x, [y0, y1] = PANE.y;
    const slab = (a0, a1, b0, b1, z, deep, s, at = 9) => { m.box((a0 + a1) / 2, z - deep / 2, 0, (a1 - a0) / 2, deep / 2, b0, b1, s, { bottom: true }); void at; };
    slab(x0 - 0.05, x1 + 0.05, 0.12, y0 - 0.05, 0.04, 0.2, wood); slab(x0 - 0.12, x1 + 0.12, 0, 0.12, 0.08, 0.3, look(0x5b564e, KIND.plaster));
    slab(x0 - 0.07, x1 + 0.07, y0 - 0.055, y0, 0.085, 0.16, wood); slab(x0 - 0.05, x1 + 0.05, y1, y1 + 0.05, 0.05, 0.2, wood);
    for (let i = 0; i < 4; i++) { const w = (x1 - x0) / 4, a = x0 + i * w; for (const [k, z] of [[0.05, 0.052], [0.075, 0.046]]) slab(a + k, a + w - k, 0.2 + k * 0.6, y0 - 0.13 - k * 0.6, z, 0.02, wood); }
    // Pilasters, the long board over it on which a name would stand, and a cornice
    for (const x of [x0 - 0.17, x1 + 0.17, x1 + 1.27]) {
      slab(x - 0.12, x + 0.12, 0, 2.5, 0.09, 0.2, wood); slab(x - 0.14, x + 0.14, 0, 0.3, 0.11, 0.2, wood); slab(x - 0.14, x + 0.14, 2.42, 2.52, 0.12, 0.2, wood);
      slab(x - 0.07, x + 0.07, 0.42, 2.28, 0.1, 0.02, look(0x263329, KIND.wood, { extra: 0.1 }));
      for (const e of [-1, 1]) slab(x + e * 0.078 - 0.003, x + e * 0.078 + 0.003, 0.42, 2.28, 0.104, 0.02, gilt);
    }
    slab(x0 - 0.29, x1 + 1.41, 2.52, 2.98, 0.07, 0.2, wood);
    for (const y of [2.58, 2.92]) slab(x0 - 0.2, x1 + 1.32, y, y + 0.007, 0.078, 0.02, gilt);
    [[2.98, 0.12, 0.05], [3.03, 0.17, 0.035], [3.065, 0.21, 0.05]].forEach(([y, z, h]) => slab(x0 - 0.32, x1 + 1.44, y, y + h, z, 0.3, wood));
    // The door beside it, its blind down
    const d0 = x1 + 0.31, d1 = x1 + 1.13;
    slab(d0, d1, 0, 0.9, 0.0, 0.05, wood); slab(d0, d0 + 0.09, 0, 2.5, 0.01, 0.06, wood); slab(d1 - 0.09, d1, 0, 2.5, 0.01, 0.06, wood); slab(d0, d1, 2.36, 2.5, 0.01, 0.06, wood);
    m.tube([[d0 + 0.05, 0.95, 0.05], [d0 + 0.05, 1.32, 0.05]], 0.011, 8, gilt);
    slab(d0, d1, 0, 0.14, 0.2, 0.3, look(0x6a645a, KIND.plaster));
    // The house: courses of cut stone
    const course = (a0, a1, b0, b1) => { let k = 0; for (let y = b0; y < b1 - 0.05; y += 0.36, k++) for (let x = a0 - (k % 2) * 0.4; x < a1; x += 0.8) { const p = Math.max(a0, x), q = Math.min(a1, x + 0.785); if (q - p > 0.05) slab(p, q, y, Math.min(b1, y + 0.347), 0.05 + of(-0.004, 0.004), 0.1, { ...stone, tint: stone.tint.map((v) => clamp(v * of(0.84, 1.06), 0, 255)) }); } };
    course(-5.4, x0 - 0.3, 0, 3.2); course(x1 + 1.42, 6.2, 0, 3.2); course(-5.4, 6.2, 3.2, 6.6);
    const back = look(0x3a3631, KIND.plaster); // (behind it all, but for the window)
    slab(-5.4, x0, 0, 6.6, 0, 0.05, back); slab(x1, 6.2, 0, 6.6, 0, 0.05, back); slab(x0, x1, 0, y0, 0, 0.05, back); slab(x0, x1, y1, 6.6, 0, 0.05, back);
    // Snow on every ledge
    const snow = look(0xd6dbe4, KIND.plain, { extra: 0.1 }), drift = (a0, a1, y, z, deep, thick) => m.skin(grid(4, Math.ceil((a1 - a0) / 0.06), (i, j) => { const g = i * Math.PI, w = thick * (0.7 + 0.3 * Math.sin(j * 31 + a0) * Math.sin(j * 13)); return [lerp(a0, a1, j), y + Math.sin(g) * w, z - deep / 2 + Math.cos(g) * deep / 2 * (1 + 0.1 * Math.sin(j * 47))]; }), snow, { at: (i, j) => [j * 0.3, i * 0.02] });
    drift(x0 - 0.06, x1 + 0.06, y0 - 0.002, 0.085, 0.07, 0.014); drift(x0 - 0.32, x1 + 1.44, 3.112, 0.21, 0.2, 0.03);
    for (const x of [x0 - 0.17, x1 + 0.17]) drift(x - 0.14, x + 0.14, 2.518, 0.12, 0.05, 0.012);
  }, outside, 'Front');

  await tale.step('Lighting the lamps');
  // --- The pearls: the best one in the middle of the necklace, its companions smaller and smaller towards the clasp ---
  const mirror = (r) => {
    const q = here.toVar(), sharp = vec3(0).toVar(), soft = vec3(0).toVar();
    for (let k = 0; k < BULBS.length; k++) {
      const d = normalize(vec3(BULBS[k], BULB.y, BULB.z).sub(q)).toVar(), c = dot(r, d).toVar(), a = on.element(k);
      sharp.addAssign(smoothstep(0.9965, 0.9992, c).mul(26).add(smoothstep(0.975, 0.999, c).mul(1.3)).mul(a));
      soft.addAssign(c.max(0).pow(9).mul(0.62).mul(a));
    }
    // (below it the dark velvet, behind the glass the blue of the street)
    const glass = smoothstep(-0.55, 1.0, r.z).pow(2).mul(vec3(0.15, 0.23, 0.38)).mul(u.street).mul(u.glow.mul(-0.75).add(1));
    return { sharp: sharp.mul(vec3(1.0, 0.8, 0.58)).add(glass.mul(0.4)), soft: soft.mul(vec3(1.0, 0.85, 0.66)).add(glass) };
  };
  const through = (n) => vec3(1.0, 0.72, 0.46).mul(u.glow).mul(smoothstep(-1, 1, n.y)).mul(0.1), list = [], own = Math.max(6.2, hero.size);
  const short = strand(hangs(0.066, 0.138, 0.262), Array.from({ length: 42 }, (_, i) => (i ? Math.max(3.6, own * 0.86 - i * (own * 0.86 - 3.4) / 24) : own)));
  const long = strand(hangs(0.085, 0.066, 0.242), Array.from({ length: 58 }, () => 4.1));
  for (const { p, r } of [...short, ...long]) list.push([p[0] + BUST.x, p[1] + BUST.y, p[2] + BUST.z, r, 1]);
  const at0 = list.shift(); // the one of this story
  const row = (x, z, turn, w, k, size) => { const c = Math.cos(turn), s = Math.sin(turn), n = Math.floor(w / (size / 1000 + 0.0003)); for (let i = 0; i < n; i++) { const a = (i - (n - 1) / 2) * (size / 1000 + 0.0003), b = 0.055 - k * 0.028; list.push([x + a * c + b * s, DESK + 0.013 + (0.5 - b / 0.17) * 0.05 + size / 2000, z - a * s + b * c, size / 2000 * (1 - 0.25 * Math.abs(i / n - 0.5)), 1]); } };
  for (let k = 0; k < (PHONE ? 3 : 5); k++) row(-0.5, -0.27, 0.25, 0.25, k, 4.6 + k * 0.4);
  for (const x of [0.275, 0.385]) list.push([x, DESK + 0.216, -0.5, 0.0052, 1.25]);
  const names = Object.keys(TONES).slice(0, 3), ball = new THREE.SphereGeometry(1, PHONE ? 18 : 28, PHONE ? 12 : 20), tints = new Float32Array(list.length * 3), pearls = new THREE.InstancedMesh(ball, nacre({ lightsNode: inside, mirror, through, tint: attribute('aTint', 'vec3'), name: 'ParisPearls' }), list.length), m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
  list.forEach(([x, y, z, r, tall], i) => { new THREE.Color(TONES[names[Math.floor(rand() * 3)]]).toArray(tints, i * 3); pearls.setMatrixAt(i, m4.compose(new THREE.Vector3(x, y, z), q.set(of(-1, 1), of(-1, 1), of(-1, 1), 1).normalize(), new THREE.Vector3(r, r, r))); void tall; });
  ball.setAttribute('aTint', new THREE.InstancedBufferAttribute(tints, 3));
  pearls.name = 'Necklace';
  pearls.frustumCulled = false;
  const best = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), nacre({ lightsNode: inside, mirror, through, tint: uniform(new THREE.Color(TONES[hero.tone])), name: 'ParisPearl' }));
  best.position.set(at0[0], at0[1], at0[2]);
  best.scale.setScalar(at0[3]);
  best.name = 'ParisPearl';
  group.add(pearls, best);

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
    const edge = float(1).sub(abs(v.z)).pow(3).mul(0.5).add(1);
    return vec4(vec3(1.0, 0.72, 0.42).mul(street).mul(0.5).add(vec3(0.5, 0.66, 1.0).mul(sky)).mul(dark.oneMinus()).mul(u.street).mul(0.55).mul(edge).add(vec3(1.0, 0.8, 0.56).mul(drop).mul(u.glow.mul(0.13).add(u.street.mul(0.02)))), 1);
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
    const n = tableNoise(p.xz.mul(1.3)).toVar(), fine = tableNoise(p.xz.mul(17)).toVar(), snow = smoothstep(0.52, 0.72, n.x.add(fine.y.mul(0.24)).add(smoothstep(1.4, 3.4, p.z).mul(0.14)).add(smoothstep(0.28, 0.12, p.z).mul(0.3))).toVar();
    const base = mix(vec3(0.075, 0.073, 0.072).mul(hash2D(vec2(floor(f.x), row2)).mul(0.5).add(0.75)), vec3(0.045, 0.045, 0.05), step(0, kerb)).mul(joint.mul(0.6).oneMinus());
    ground.colorNode = mix(base, vec3(0.5, 0.55, 0.66), snow.mul(0.9));
    ground.emissiveNode = Fn(() => {
      const v = normalize(p.sub(eyeLocal)).toVar(), r = vec3(v.x.add(fine.x.sub(0.5).mul(0.05)).add(joint.mul(0.1)), v.y.negate(), v.z.add(fine.z.sub(0.5).mul(0.03))).toVar(), t = p.z.div(r.z.negate().max(0.02)), h = p.add(r.mul(t)).toVar(), blur = t.mul(0.12).add(0.05).toVar();
      const w = smoothstep(blur.negate(), blur, h.x.sub(PANE.x[0])).mul(smoothstep(blur, blur.negate(), h.x.sub(PANE.x[1]))).mul(smoothstep(blur.mul(-2), blur.mul(2), h.y.sub(PANE.y[0]))).mul(smoothstep(blur.mul(2), blur.mul(-2), h.y.sub(PANE.y[1]))).mul(step(r.z, 0));
      const wet = snow.oneMinus().mul(mix(float(1), stones, step(0, kerb))).mul(float(1).sub(v.y.negate()).pow(2.2).mul(0.8).add(0.12)).mul(n.y.mul(0.8).add(0.35));
      return vec3(1.0, 0.68, 0.38).mul(w).mul(smoothstep(0.6, 2.2, h.y).mul(0.8).add(0.35)).mul(u.glow).mul(wet).mul(1.15).add(vec3(0.02, 0.03, 0.05).mul(u.street).mul(wet));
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
    snowMat.colorNode = vec3(1.0, 0.78, 0.54).mul(near).mul(u.glow).add(vec3(0.13, 0.17, 0.26).mul(u.street));
    snowMat.opacityNode = smoothstep(1, 0.25, r).mul(0.85).mul(u.street.mul(0.7).add(0.3));
  }
  const snow = new THREE.Mesh(snowG, snowMat);
  snow.name = 'Snow';
  snow.renderOrder = 6;
  snow.frustumCulled = false;
  group.add(snow);

  // Who stops, and who goes by: coats and hats of that winter, seen from behind against the light
  const cloth = periodMaterial({ own: true }), cast = [
    { outfit: 'passer', seed: 31, pose: 'stand', x: origin.x - 1.06, z: origin.z + 1.25, facing: Math.PI - 0.6 }, { outfit: 'lady', seed: 32, pose: 'stand', x: origin.x - 0.52, z: origin.z + 1.1, facing: Math.PI - 0.42 },
    { outfit: 'passer', seed: 35, pose: 'walk', path: [[origin.x - 5.2, origin.z + 2.2], [origin.x + 6, origin.z + 2.35]], speed: 1.05, x: origin.x - 3.4, z: origin.z + 2.2, facing: Math.PI / 2 }
  ];
  const crowd = createPeople(cast, { heightAt: () => origin.y, material: cloth });
  for (const { material } of crowd.group.children) if (material?.isMeshStandardNodeMaterial) material.lightsNode = outside;
  const worn = hats(crowd, [['bowler', 0x17140f], ['wide', 0x1b1620], ['bowler', 0x1a1713]], outside);
  worn.group.position.set(0, 0, 0);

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
      out.intensity = 9 * all;
      hemi.intensity = 1.5 * street;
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
    update(dt, elapsed, camera) { u.time.value = elapsed; crowd.update(dt, elapsed, camera, null); worn.update(); }
  };
  paris.lamps([0, 0, 0, 0, 0], 0);
  return paris;
}

// --- Hats ------------------------------------------------------------------------------------------------------------------------------------------------

/** Hats of Europe on the heads of a crowd: a list of [shape, colour, band] in the order of its people, null for none. They are moved on by update() */
function hats(crowd, list, lightsNode) {
  const group = new THREE.Group(), material = roomMaterial({ hemi: lightsNode ? new THREE.HemisphereLight() : null, lamp: { painted: () => new THREE.PointLight(), power: float(1) } }), all = [];
  if (lightsNode) material.lightsNode = lightsNode;
  material.name = 'Hats';
  const SHAPES = {
    // [radius, height] of the brim from outside in, then up the crown; long: how much longer than wide a head is
    panama: { long: 1.2, brim: [[0.142, 0.012], [0.141, 0.0145], [0.12, 0.008], [0.096, 0.004]], under: [[0.14, 0.0105], [0.12, 0.004], [0.094, 0.0]], crown: [[0.0925, 0.006], [0.092, 0.04], [0.088, 0.075], [0.08, 0.1], [0.066, 0.113], [0.04, 0.109], [0, 0.099]], band: [0.008, 0.036], roll: 0.006 },
    bowler: { long: 1.2, brim: [[0.122, 0.02], [0.12, 0.0225], [0.11, 0.008], [0.094, 0.004]], under: [[0.122, 0.018], [0.108, 0.004], [0.092, 0.0]], crown: [[0.0925, 0.005], [0.094, 0.045], [0.088, 0.082], [0.07, 0.108], [0.042, 0.121], [0, 0.126]], band: [0.006, 0.028], roll: 0.016 },
    wide: { long: 1.08, brim: [[0.215, 0.02], [0.214, 0.024], [0.17, 0.012], [0.1, 0.008]], under: [[0.213, 0.017], [0.17, 0.006], [0.094, 0.0]], crown: [[0.1, 0.008], [0.112, 0.05], [0.12, 0.085], [0.11, 0.115], [0.075, 0.132], [0, 0.138]], band: [0.01, 0.06], roll: -0.012 }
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
    if (shape === 'wide') for (let k = 0; k < 5; k++) m.tube(Array.from({ length: 7 }, (_, j) => { const t = j / 6, a = 2.2 + k * 0.28 + t * 1.1; return [Math.cos(a) * (0.1 + t * 0.07), 0.06 + 0.09 * Math.sin(t * 2.4) + k * 0.004, Math.sin(a) * (0.1 + t * 0.07)]; }), (t) => 0.017 * (1 - t * 0.75), 6, look(0x2a2430, KIND.cloth, { extra: 0.4 }));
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
        mesh.position.copy(v.set(0, 0.202, 0.004).multiplyScalar(s).applyQuaternion(p.rig.headQ)).add(p.rig.headAt);
        mesh.scale.setScalar(s * 1.02);
      });
    }
  };
}

// --- What a gentleman from Paris wears over his chest ---------------------------------------------------------------------------------------------------------

/**
 * The front of a suit over the plain garment of engine/pedestrians.js: a white shirt with a stiff collar, a tie, lapels, buttons. It lies on
 * the chest of a person of a crowd and moves with it: { mesh, update() }
 */
function suit(person, material, { linen = 0xd8d1c0, tie = 0x5a1a1c } = {}) {
  const m = new Masonry({ x: 0, z: 0 }), { rig } = person, girth = rig.girth ?? 1, soft = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  m.casting = false;
  // The breast as the garment has it (TORSO there): height, half width, depth to the front, middle
  const rows = [[1.56, 0.053, 0.05, -0.01], [1.53, 0.057, 0.052, -0.013], [1.5, 0.098, 0.062, -0.018], [1.47, 0.16, 0.078, -0.02], [1.44, 0.185, 0.092, -0.018], [1.4, 0.183, 0.105, -0.014], [1.34, 0.173, 0.112, -0.01], [1.27, 0.161, 0.108, -0.006], [1.2, 0.149, 0.101, -0.002], [1.13, 0.142, 0.096, 0], [1.06, 0.146, 0.095, 0]];
  const front = (x, y, over) => {
    let i = 0; while (i < rows.length - 2 && y < rows[i + 1][0]) i++;
    const t = clamp((rows[i][0] - y) / (rows[i][0] - rows[i + 1][0])), [w, d, c] = [1, 2, 3].map((k) => lerp(rows[i][k], rows[i + 1][k], t)), out = girth - 1 + 0.1 * soft(1.45, 1.2, y) + 0.035 * soft(1.5, 1.47, y), W = w * (1 + 0.72 * out);
    return [x, y, c + d * (1 + 1.12 * out) * Math.sqrt(Math.max(0.04, 1 - (x / W) ** 2)) + over];
  };
  const cloth = look(linen, KIND.cloth, { extra: 0.4 }), shade = look(new THREE.Color(linen).multiplyScalar(0.78).getHex(), KIND.cloth, { extra: 0.4 }), white = look(0xe9e5da, KIND.cloth, { extra: 0.15 }), silk = look(tie, KIND.cloth, { extra: 1 });
  const grid = (n, k, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k))), LOW = 1.235, vee = (y) => 0.003 + 0.056 * clamp((y - LOW) / (1.5 - LOW)) ** 0.9;
  m.skin(grid(12, 8, (i, j) => { const y = lerp(LOW - 0.01, 1.505, i); return front((j - 0.5) * 2 * (vee(y) + 0.008), y, 0.0035); }), white, { at: (i, j) => [j * 0.1, i * 0.25] });
  m.skin(grid(14, 6, (i, j) => { const y = lerp(LOW - 0.012, 1.485, i), w = i > 0.9 ? 0.0125 : lerp(0.021, 0.009, i / 0.9), u = (j - 0.5) * 2; return front(u * w, y, 0.0065 + (1 - u * u) * (i > 0.9 ? 0.007 : 0.003)); }), silk, { at: (i, j) => [j * 0.04, i * 0.25] });
  // The collar stands up round the neck, its two points turned down
  m.skin(grid(4, 28, (i, j) => { const a = Math.PI / 2 + 0.14 + j * (TAU - 0.28), r = 0.0625 + 0.002 * i; return [Math.cos(a) * r, 1.488 + 0.047 * i + 0.006 * Math.cos(a - Math.PI / 2) * -1, -0.013 + Math.sin(a) * r * 0.97]; }), white, { at: (i, j) => [j * 0.38, i * 0.05], both: true });
  for (const s of [-1, 1]) {
    m.skin(grid(3, 3, (i, j) => { const y = lerp(1.525, 1.482, i), x = s * lerp(0.006, 0.012 + 0.026 * (1 - i * 0.25), j); return [x, y, -0.013 + Math.sqrt(Math.max(0, 0.0665 ** 2 - x * x)) + 0.003 + 0.004 * i]; }), white, { at: (i, j) => [j * 0.04, i * 0.04], both: true });
    // A lapel: from the nape down to the button, with a notch where the collar of the jacket ends
    const wide = (y) => (y > 1.435 ? 0.036 + 0.01 * soft(1.51, 1.44, y) : 0.056 * soft(LOW, 1.41, y) + 0.001) - 0.02 * Math.exp(-(((y - 1.437) / 0.0065) ** 2));
    const strip = (from, to, over, s0) => m.skin(grid(26, 5, (i, j) => { const y = lerp(LOW - 0.004, 1.512, i), x = vee(y) - 0.002 + wide(y) * lerp(from, to, j); return front(s * x, y, over + 0.0035 * Math.sin(Math.PI * lerp(from, to, j) * 0.8)); }), s0, { at: (i, j) => [j * 0.05, i * 0.28], both: true });
    strip(0, 1, 0.0075, cloth); strip(0.9, 1.03, 0.0062, shade);
  }
  // Below the button one side lies over the other
  m.skin(grid(10, 3, (i, j) => { const y = lerp(1.06, LOW, i); return front(0.016 - 0.02 * j, y, 0.0035 - 0.0032 * j); }), cloth, { at: (i, j) => [j * 0.02, i * 0.18], both: true });
  m.skin(grid(10, 1, (i, j) => { const y = lerp(1.06, LOW, i); return front(0.0162 + 0.0015 * j, y, 0.0035 - 0.003 * j); }), shade, { at: (i, j) => [j * 0.01, i * 0.18], both: true });
  const button = look(0x5b4630, KIND.plain, { extra: 0.8 });
  for (const y of [1.222, 1.15, 1.085]) { const [bx, by, bz] = front(0.004, y, 0.004); m.skin([0, 0.7, 1, 1].map((r, k) => Array.from({ length: 13 }, (_, j) => { const a = j / 12 * TAU; return [bx + Math.cos(a) * r * 0.0078, by + Math.sin(a) * r * 0.0078, bz + [0.0022, 0.003, 0.002, 0][k]]; })), button, { at: (i, j) => [j * 0.01, i * 0.01], both: true }); }
  m.skin(grid(3, 4, (i, j) => { const x = 0.098 + (j - 0.5) * 0.05, y = 1.352 + i * (0.016 + 0.006 * Math.abs(Math.sin(j * 7))) + (j - 0.5) * 0.006; return front(x, y, 0.004); }), white, { at: (i, j) => [j * 0.05, i * 0.02], both: true });
  for (let i = 0; i < m.position.length / 3; i++) { m.tint[i * 4 + 3] = 255; if (!m.kind[i * 4 + 2]) m.kind[i * 4 + 2] = 185; }
  const mesh = new THREE.Mesh(m.geometry(), material);
  mesh.name = 'Suit';
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return { mesh, update() { const p = rig.pose; mesh.visible = !person.hidden; mesh.quaternion.set(p[8], p[9], p[10], p[11]); mesh.position.set(p[12], p[13], p[14]); mesh.scale.setScalar(p[15]); } }; // (the second bone: the chest)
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
