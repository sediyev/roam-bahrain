import * as THREE from 'three/webgpu';
import { Fn, abs, attribute, color, dot, exp, float, fwidth, max, min, mix, normalGeometry, normalWorld, positionGeometry, positionViewDirection, select, sin, smoothstep, uniform, vec2, vec3 } from 'three/tsl';
import { bumpNormal, skyUniforms, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { steady } from './engine/underwater.js';
import { PHONE } from './stage.js';

// The visitor's own hands: a diver's, brown and lean, with leather stalls on the fingers (khabat) against the sharp shells; or those of a
// woman or a boy, smaller, smooth over veins and sinews.
//
// The hand is one soft body: bones wrapped in flesh are written down as a field of distances, and its skin is drawn round that field
// once, so that the webs between the fingers, the ball of the thumb and the knuckles run into one another as they do in life.
//
// In a hand's own metres the wrist is the origin, the fingers point along +z and the palm looks down (-y). The thumb of the left hand
// is at -x. The forearm lies behind the wrist, along -z.
//
//   const hand = createHand(-1);                 // the right one; 1: the left one. { caps: false } without the leather; { who: 'woman' | 'boy' }: theirs
//   hand.dust = 0.7;                             // 0..1: flour, sand or dry salt on the skin (hand.dustColor: its colour, flour if not told)
//   hand.group.position ...                      // place and turn the wrist
//   hand.pose('grip');                           // at once; or, every picture, hand.pose('grip', 1 - Math.exp(-dt / 0.1)): moves over to it
//   hand.wrist(flex, aside, roll);               // rad: how the forearm lies to the hand (the hand stays where it is)
//   hand.elbow(at, roll);                        // or: it points from the wrist to the elbow at a place in the world; roll turns it round itself
//   hand.at('index', out)                        // where a fingertip is, in the world ('palm': the hollow of the hand)

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// --- Bones: joints of the left hand, stretched out (m) ------------------------------------------------------------------------

const NAMES = ['thumb', 'index', 'middle', 'ring', 'little'];
const HALF = [0.32, 0.4, -0.3];
const CHAIN = (() => {
  const finger = (x, y, z, aside, lengths, radii) => {
    const way = V(Math.sin(aside), -0.03, Math.cos(aside)).normalize(), joints = [V(x, y, z)];
    lengths.forEach((l, i) => { way.y -= 0.035; way.normalize(); joints.push(joints[i].clone().addScaledVector(way, l)); });
    return { joints, radii };
  };
  return [
    { joints: [V(-0.017, -0.007, 0.018), V(-0.043, -0.0145, 0.053), V(-0.0605, -0.0195, 0.086), V(-0.072, -0.023, 0.114)], radii: [0.012, 0.0106, 0.0097, 0.0074] },
    finger(-0.0275, 0.0035, 0.089, -0.085, [0.0435, 0.0265, 0.0225], [0.0101, 0.0086, 0.0075, 0.0057]),
    finger(-0.0075, 0.006, 0.093, -0.02, [0.0475, 0.0305, 0.0235], [0.0103, 0.0088, 0.0077, 0.0058]),
    finger(0.0125, 0.004, 0.088, 0.055, [0.0435, 0.0285, 0.023], [0.0098, 0.0082, 0.0072, 0.0054]),
    finger(0.03, -0.001, 0.08, 0.15, [0.034, 0.021, 0.0195], [0.0088, 0.0073, 0.0063, 0.0048])
  ];
})();
// The thumb is modelled half way over to the fingers, between the open hand and the pinch, so that no pose has to carry it far: modelled flat at the
// side, as the poses count it, the skin at its root folded into itself whenever the hand closed. OVER is that half way, and AWAY takes it off again
const OVER = new THREE.Quaternion().setFromEuler(new THREE.Euler(...HALF)), AWAY = OVER.clone().invert(), ROOT = CHAIN[0].joints[0];
const over = (p) => p.sub(ROOT).applyQuaternion(OVER).add(ROOT), BEND = CHAIN[0].joints[3].clone().sub(CHAIN[0].joints[1]).normalize().cross(V(0.8, -0.52, 0.1)).normalize().applyQuaternion(OVER);
for (const j of CHAIN[0].joints.slice(1)) over(j);
/** Bones by number: 0 forearm, 1 its turning half, 2 hand, then three to a finger */
const bone = (finger, k) => 3 + finger * 3 + k;

// --- Flesh: distances ---------------------------------------------------------------------------------------------------------

/** The nearer of two, run together over k metres */
const melt = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
/** A round limb from a to b, ra and rb thick */
function limb(x, y, z, a, b, ra, rb) {
  const bx = b.x - a.x, by = b.y - a.y, bz = b.z - a.z, px = x - a.x, py = y - a.y, pz = z - a.z;
  const t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz)), dx = px - bx * t, dy = py - by * t, dz = pz - bz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - lerp(ra, rb, t);
}
const egg = (x, y, z, c, rx, ry, rz) => {
  const dx = (x - c[0]) / rx, dy = (y - c[1]) / ry, dz = (z - c[2]) / rz, k = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return (k - 1) * Math.min(rx, ry, rz);
};

// The forearm's section: z, half width, half depth, middle x and y
const ARM = [[-0.3, 0.034, 0.036, 0, -0.002], [-0.262, 0.039, 0.036, 0, 0.002], [-0.235, 0.043, 0.036, 0, -0.001], [-0.2, 0.0445, 0.037, -0.001, -0.002], [-0.16, 0.0415, 0.0345, -0.001, -0.002],
  [-0.11, 0.0345, 0.0275, 0, -0.001], [-0.06, 0.029, 0.0215, 0, 0], [-0.025, 0.0275, 0.0188, 0, 0], [0.002, 0.0265, 0.0172, 0.001, 0], [0.034, 0.02, 0.0105, 0.001, 0]];
function armAt(z) {
  let i = 0;
  while (i < ARM.length - 2 && z > ARM[i + 1][0]) i++;
  const t = smooth(ARM[i][0], ARM[i + 1][0], z);
  return [1, 2, 3, 4].map((k) => lerp(ARM[i][k], ARM[i + 1][k], t));
}

const rod = (a, b, ra, rb, k) => ({ a, b, ra, rb, k }), knuckleOf = CHAIN.slice(1).map(({ joints: [j] }) => j), wristOf = [-0.012, -0.004, 0.005, 0.013].map((x, i) => V(x, [0.0015, 0.003, 0.002, -0.001][i], 0.008));
const mid = (a, b, t) => a.clone().lerp(b, t);
// Two sinews on the inside of the wrist
const CORDS = [-0.004, 0.0035].map((s) => rod(V(s, -0.0165, 0), V(s * 1.6, -0.0215, -0.1), 0.0018, 0.0012, 0.007));
const PALM = [
  // Four long bones side by side, the heel of the hand
  ...wristOf.map((w, i) => rod(w, knuckleOf[i], 0.0145, i === 3 ? 0.0105 : 0.0118, 0.017)),
  rod(V(0.021, -0.008, 0.014), V(0.031, -0.0085, 0.062), 0.0125, 0.011, 0.014),
  // Between the knuckles the skin reaches a little farther out, and from the thumb to the forefinger: the webs
  ...[1, 2, 3].map((f) => rod(mid(CHAIN[f].joints[0], CHAIN[f].joints[1], 0.36), mid(CHAIN[f + 1].joints[0], CHAIN[f + 1].joints[1], 0.39), 0.0058, 0.0058, 0.012)),
  rod(over(V(-0.039, -0.009, 0.05)), V(-0.029, -0.003, 0.077), 0.0065, 0.0075, 0.02)
];
const SINEWS = knuckleOf.map((j, i) => rod(V(wristOf[i].x * 0.8, 0.0155, 0.012), V(j.x, j.y + 0.0112, j.z - 0.008), 0.0014, 0.0018, 0.0055));
// Veins over the back of a hand that works
const VEINS = [[-0.021, 0.074, -0.012, 0.045], [0.002, 0.077, -0.004, 0.05], [-0.012, 0.045, -0.004, 0.018], [-0.004, 0.05, -0.004, 0.018], [0.021, 0.072, 0.0115, 0.044], [0.0115, 0.044, 0.012, 0.012]].map(([x, z, u, w]) => rod(V(x, 0.0163 - Math.abs(x) * 0.12, z), V(u, 0.0172 - Math.abs(u) * 0.08, w), 0.0009, 0.0011, 0.0036));
const KNUCKLES = knuckleOf.map((j) => [j.x, j.y + 0.0045, j.z + 0.001]);
// Each finger: three lengths, the joints a little thicker than what is between them, and flesh on the inside of each length
const FINGERS = CHAIN.map(({ joints, radii }, f) => [0, 1, 2].map((k) => {
  const a = joints[k], b = joints[k + 1], end = k === 2 ? b.clone().addScaledVector(b.clone().sub(a).normalize(), -radii[3]) : b, r = radii[k + 1], m = mid(a, end, k === 2 ? 0.62 : 0.5).add(f ? V(0, -r * 0.3, 0) : V(0, -r * 0.3, 0).applyQuaternion(OVER));
  return { rod: rod(a, end, radii[k], r * (k === 2 ? 1.08 : 1), 0.0016), joint: k ? radii[k] * 1.05 : 0, pad: m.toArray(), fat: [r * 1.01, r * 0.9, k === 2 ? 0.0095 : 0.0135] };
}));

let young = false; // whether the hand being worked out has a smooth back
/** The hand and forearm: metres to the skin */
function flesh(x, y, z) {
  let d = 1;
  if (z < 0.03) {
    const [a, b, cx, cy] = armAt(z), dx = (x - cx) / a, dy = (y - cy) / b, k = Math.sqrt(dx * dx + dy * dy);
    d = Math.max((k - 1) * Math.min(a, b) + (z > 0 ? z * z * 19 : 0), z - 0.028); // (its end runs out inside the hand)
    if (z > -0.05) d = melt(d, egg(x, y, z, ULNA, 0.0085, 0.0085, 0.011), 0.012); // the end of the ulna
    if (z < -0.2) d = melt(d, egg(x, y, z, ELBOW, 0.015, 0.013, 0.02), 0.02);
    if (z > -0.11) for (const c of CORDS) d = melt(d, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
  }
  if (z < -0.03) return d;
  let palm = d;
  for (const c of PALM) palm = melt(palm, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
  palm = melt(palm, egg(x, y, z, BALL, 0.0165, 0.013, 0.03), 0.016);
  if (y > 0 && young) {
    for (const c of KNUCKLES) palm = melt(palm, egg(x, y, z, [c[0], c[1] - 0.0012, c[2]], 0.0086, 0.0088, 0.0105), 0.011);
  } else if (y > 0) {
    for (const c of SINEWS) palm = melt(palm, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
    for (const c of KNUCKLES) palm = melt(palm, egg(x, y, z, c, 0.0086, 0.0088, 0.0098), 0.007);
  }
  if (y > 0.006 && z < 0.085 && !young) for (const c of VEINS) palm = melt(palm, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
  if (z < -0.012) return palm;
  let all = palm;
  for (let f = 0; f < 5; f++) {
    // (a finger too far off to melt with anything here needs no closer look: most of the time went there)
    const { joints } = CHAIN[f];
    if (Math.min(limb(x, y, z, joints[0], joints[1], 0.016, 0.014), limb(x, y, z, joints[1], joints[3], 0.016, 0.014)) > palm + 0.02) continue;
    let e = 1;
    for (const { rod: c, joint, pad, fat } of FINGERS[f]) {
      e = melt(e, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
      if (joint) e = melt(e, Math.sqrt((x - c.a.x) ** 2 + (y - c.a.y) ** 2 + (z - c.a.z) ** 2) - joint, 0.0025);
      e = melt(e, egg(x, y, z, pad, fat[0], fat[1], fat[2]), 0.006);
    }
    // (where a finger adds nothing to the palm it must not thicken it either)
    const one = melt(palm, e, f ? 0.009 : 0.018);
    all = melt(all, one, Math.min(0.0016, Math.min(palm - one, palm - all) * 0.8 + 1e-7));
  }
  return all;
}
const ULNA = [0.0185, 0.0095, -0.014], ELBOW = [0.012, 0.027, -0.258], BALL = over(V(-0.0265, -0.0125, 0.041)).toArray();

// --- Skin: one vertex in every cell the surface passes through ------------------------------------------------------------------

/** Planes across the arm: close over the fingers, wide along the forearm, where the shape changes slowly */
function planes(cell) {
  const out = [];
  for (let z = -0.292; z < 0.2;) { out.push(z); z += z < -0.05 ? cell * 3.4 : z < -0.01 ? cell * 2 : cell; }
  return out;
}

/** The skin round a field, in cells: { position, index } */
function skinOf(field, xs, ys, zs) {
  const nx = xs.length, ny = ys.length, nz = zs.length, value = new Float32Array(nx * ny * nz), at = (i, j, k) => (k * ny + j) * nx + i;
  // (blocks of cells whose middle is far from the skin need no closer look)
  const B = 5, top = (i, n) => Math.min(n, i + B);
  for (let k = 0; k < nz; k += B) {
    for (let j = 0; j < ny; j += B) {
      for (let i = 0; i < nx; i += B) {
        const [x0, x1, y0, y1, z0, z1] = [xs[i], xs[top(i, nx) - 1], ys[j], ys[top(j, ny) - 1], zs[k], zs[top(k, nz) - 1]];
        const mean = field((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), far = Math.abs(mean) > Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 0.8 + 0.007;
        for (let c = k; c < top(k, nz); c++) for (let b = j; b < top(j, ny); b++) for (let a = i; a < top(i, nx); a++) value[at(a, b, c)] = far ? mean : field(xs[a], ys[b], zs[c]);
      }
    }
  }
  const which = new Int32Array(nx * ny * nz).fill(-1), position = [], index = [];
  for (let k = 0; k + 1 < nz; k++) {
    for (let j = 0; j + 1 < ny; j++) {
      for (let i = 0; i + 1 < nx; i++) {
        let n = 0, x = 0, y = 0, z = 0;
        const o = at(i, j, k), sign = value[o] < 0, U = nx, W = nx * ny;
        if (sign === value[o + 1] < 0 && sign === value[o + U] < 0 && sign === value[o + U + 1] < 0 && sign === value[o + W] < 0 && sign === value[o + W + 1] < 0
          && sign === value[o + W + U] < 0 && sign === value[o + W + U + 1] < 0) continue;
        const c = (a, b, d) => value[at(i + a, j + b, k + d)];
        for (const [a, b] of EDGES) {
          const p = c(...a), q = c(...b);
          if (p < 0 === q < 0) continue;
          const t = p / (p - q);
          x += lerp(xs[i + a[0]], xs[i + b[0]], t);
          y += lerp(ys[j + a[1]], ys[j + b[1]], t);
          z += lerp(zs[k + a[2]], zs[k + b[2]], t);
          n++;
        }
        if (!n) continue;
        which[at(i, j, k)] = position.length / 3;
        position.push(x / n, y / n, z / n);
      }
    }
  }
  const quad = (a, b, c, d, turn) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (turn) index.push(a, d, c, b); else index.push(a, b, c, d);
  };
  for (let k = 1; k + 1 < nz; k++) {
    for (let j = 1; j + 1 < ny; j++) {
      for (let i = 1; i + 1 < nx; i++) {
        const here = value[at(i, j, k)] < 0;
        if (here !== value[at(i + 1, j, k)] < 0) quad(which[at(i, j - 1, k - 1)], which[at(i, j, k - 1)], which[at(i, j, k)], which[at(i, j - 1, k)], !here);
        if (here !== value[at(i, j + 1, k)] < 0) quad(which[at(i - 1, j, k - 1)], which[at(i - 1, j, k)], which[at(i, j, k)], which[at(i, j, k - 1)], !here);
        if (here !== value[at(i, j, k + 1)] < 0) quad(which[at(i - 1, j - 1, k)], which[at(i, j - 1, k)], which[at(i, j, k)], which[at(i - 1, j, k)], !here);
      }
    }
  }
  return { position, quads: index };
}
/** Four cells out of each, every point drawn onto the surface of the field */
function refine(field, { position, quads }) {
  const between = new Map(), n0 = position.length / 3, out = [];
  const mean = (...ids) => { for (let k = 0; k < 3; k++) position.push(ids.reduce((s, i) => s + position[i * 3 + k], 0) / ids.length); return position.length / 3 - 1; };
  const middle = (a, b) => { const id = a < b ? a * 1e6 + b : b * 1e6 + a; if (!between.has(id)) between.set(id, mean(a, b)); return between.get(id); };
  for (let i = 0; i < quads.length; i += 4) {
    const [a, b, c, d] = [quads[i], quads[i + 1], quads[i + 2], quads[i + 3]], [ab, bc, cd, da] = [middle(a, b), middle(b, c), middle(c, d), middle(d, a)], m = mean(a, b, c, d);
    out.push(a, ab, m, da, ab, b, bc, m, m, bc, c, cd, da, m, cd, d);
  }
  const e = 0.0004;
  for (let v = 0; v < position.length / 3; v++) {
    let [x, y, z] = [position[v * 3], position[v * 3 + 1], position[v * 3 + 2]];
    if (z < -0.05 && v < n0) continue;
    for (let k = 0; k < 2; k++) {
      const d = field(x, y, z), g = [field(x + e, y, z) - d, field(x, y + e, z) - d, field(x, y, z + e) - d], l = Math.hypot(...g) / e || 1, s = Math.max(-0.0015, Math.min(0.0015, d / l)) / (l * e);
      x -= g[0] * s; y -= g[1] * s; z -= g[2] * s;
    }
    position[v * 3] = x; position[v * 3 + 1] = y; position[v * 3 + 2] = z;
  }
  return { position, quads: out };
}
const EDGES = (() => {
  const out = [];
  for (let a = 0; a < 8; a++) for (const d of [1, 2, 4]) if (!(a & d)) out.push([a, a | d].map((v) => [v & 1, (v >> 1) & 1, v >> 2]));
  return out;
})();
const spread = (a, b, step) => Array.from({ length: Math.ceil((b - a) / step) + 1 }, (_, i) => a + i * step);

// Whose hands: how large, whether smooth, and the colours of their skin
const tones = (back, palm, crease, nail) => Object.fromEntries(Object.entries({ back, palm, crease, nail, leather: 0x5a3a22 }).map(([k, v]) => [k, new THREE.Color(v)]));
const WHO = {
  diver: { size: [1, 1, 1], smooth: false, tone: tones(0x72503a, 0x9d785b, 0x4a3021, 0x946a53) },
  woman: { size: [0.87, 0.87, 0.93], smooth: true, tone: tones(0x966e50, 0xb38a6b, 0x67452f, 0xb08872) },
  boy: { size: [0.78, 0.78, 0.76], smooth: true, tone: tones(0x7d5a40, 0xa58062, 0x523625, 0xa0775f) }
};

const _made = {};
/** Vertices of the skin, the nails and the finger caps of the left hand: position, normal, tone, what they are, which bones move them */
function handParts(who) {
  if (!_made[who]) for (const _ of stages(who)); // (all at once, when nobody has prepared it)
  young = WHO[who].smooth;
  return _made[who];
}
/** The same in pieces while a chapter loads: `step` is awaited between them, HAND_STEPS times */
async function prepareHand(who, step) {
  if (_made[who]) return;
  for (const _ of stages(who)) await step();
}
const HAND_STEPS = 5;
function* stages(who) {
  const again = () => { young = WHO[who].smooth; }, TONE = WHO[who].tone, cell = PHONE ? 0.0042 : 0.0034;
  again();
  const rough = skinOf(flesh, spread(-0.092, 0.062, cell), spread(-0.075, 0.05, cell), planes(cell));
  yield;
  again();
  const { position, quads } = refine(flesh, rough), index = [];
  yield;
  again();
  for (let i = 0; i < quads.length; i += 4) {
    // (cut across the shorter way, so that the folds stay round)
    const [a, b, c, d] = [quads[i], quads[i + 1], quads[i + 2], quads[i + 3]], far = (p, q) => (position[p * 3] - position[q * 3]) ** 2 + (position[p * 3 + 1] - position[q * 3 + 1]) ** 2 + (position[p * 3 + 2] - position[q * 3 + 2]) ** 2;
    if (far(a, c) < far(b, d)) index.push(a, b, c, a, c, d); else index.push(a, b, d, b, c, d);
  }
  const n = position.length / 3, out = { position: new Float32Array(position), normal: new Float32Array(n * 3), tone: new Float32Array(n * 3), more: new Float32Array(n * 4), where: new Float32Array(n * 3), bones: new Uint16Array(n * 4), weights: new Float32Array(n * 4), index };
  const pull = new Float32Array(n * 18), c = new THREE.Color(), e = 0.0007, p = V(0, 0, 0), way = V(0, 0, 0);
  for (let v = 0; v < n; v++) {
    if (v === n >> 1) { yield; again(); }
    const x = position[v * 3], y = position[v * 3 + 1], z = position[v * 3 + 2];
    const normal = [flesh(x + e, y, z) - flesh(x - e, y, z), flesh(x, y + e, z) - flesh(x, y - e, z), flesh(x, y, z + e) - flesh(x, y, z - e)], l = Math.hypot(...normal) || 1;
    for (let k = 0; k < 3; k++) out.normal[v * 3 + k] = normal[k] / l;
    p.set(x, y, z);
    // The finger it is on, and how far along: between the lengths of a finger the skin follows both
    let best = 1, finger = -1, near = 0, along = 0;
    for (let f = 0; f < 5; f++) {
      const { joints, radii } = CHAIN[f];
      for (let k = 0; k < 3; k++) {
        const d = limb(x, y, z, joints[k], joints[k + 1], radii[k], radii[k + 1]);
        if (d < best) { best = d; finger = f; near = k; along = way.subVectors(joints[k + 1], joints[k]).normalize().dot(p.sub(joints[k])); p.set(x, y, z); }
      }
    }
    const w = [];
    let after = 0;
    if (z < 0.0) {
      const turn = smooth(-0.19, -0.09, z), hand = smooth(-0.05, 0.012, z); // (a wrist bends over a hand's thickness, not in a line)
      w.push([0, (1 - turn) * (1 - hand)], [1, turn * (1 - hand)], [2, hand]);
    } else {
      const { joints } = CHAIN[finger], length = joints[near].distanceTo(joints[near + 1]), first = finger ? 0.0105 : 0.02;
      const bend = near === 0 ? first : 0.0055, before = smooth(-bend, bend, along);
      after = near < 2 ? smooth(-0.0055, 0.0055, along - length) : 0;
      // (the palm stays with the hand: only what is beyond the knuckles, or on the thumb's own bone, goes with the finger)
      const own = near === 0 ? (finger ? before * smooth(-0.001, 0.006, z - joints[0].z + 0.004) : before * smooth(0.0155, 0.0095, best + 0.0115 - 0.0115)) : 1;
      const prior = near === 0 ? 2 : bone(finger, near - 1);
      w.push([bone(finger, near), (near === 0 ? own : before) * (1 - after)], [prior, near === 0 ? 1 - own : 1 - before]);
      if (near < 2) w.push([bone(finger, near + 1), (near === 0 ? own : 1) * after]);
    }
    // Where on its finger it is: across it, and along it in lengths (0 the knuckle, 1 and 2 the joints, 3 the tip), one number that runs on without a
    // break, so that the folds over the joints can be drawn sharp whatever the triangles do
    const long = CHAIN[finger].joints[near].distanceTo(CHAIN[finger].joints[near + 1]), a = CHAIN[finger].joints[near], b = CHAIN[finger].joints[near + 1];
    way.set(x, y, z).sub(a).addScaledVector(p.subVectors(b, a), -clamp(along / long));
    if (!finger) way.applyQuaternion(AWAY);
    out.where.set([z < 0 ? -1 : near + along / long, finger ? way.x : way.x * 0.8 + way.y * 0.5, long], v * 3);
    const mine = near ? smooth(0.0045, 0.0012, best) : 0;
    if (z > -0.012 && z < 0.09 && (finger || !near)) {
      const [root, next] = CHAIN[0].joints, way = next.distanceTo(root), on = ((x - root.x) * (next.x - root.x) + (y - root.y) * (next.y - root.y) + (z - root.z) * (next.z - root.z)) / way;
      const thumb = limb(x, y, z, root, next, 0.012, 0.0106), palm = Math.min(limb(x, y, z, wristOf[0], CHAIN[1].joints[0], 0.0135, 0.0118), limb(x, y, z, wristOf[1], CHAIN[2].joints[0], 0.0135, 0.0118));
      const share = smooth(-0.013, 0.013, palm - thumb) * smooth(-0.012, 0.034, on) * (finger ? smooth(0.092, 0.07, z) : 1), tip = finger ? 0 : after;
      if (finger) { for (const one of w) one[1] *= 1 - share; w.push([bone(0, 0), share]); }
      else { w.length = 0; w.push([bone(0, 0), share * (1 - tip)], [2, (1 - share) * (1 - tip)], [bone(0, 1), tip]); }
    }
    const sum = w.reduce((s, [, k]) => s + k, 0) || 1;
    for (const [b, k] of w) pull[v * 18 + b] += k / sum;
    // The palm and the inside of the fingers are paler; the forearm is nearly as dark inside as outside
    const inside = smooth(0.25, -0.75, normal[1] / l) * smooth(-0.05, 0.02, z);
    c.copy(TONE.back).lerp(TONE.palm, inside * 0.9);
    // Folds over the joints are darker, and what lies between the fingers
    const deep = flesh(x + normal[0] / l * 0.006, y + normal[1] / l * 0.006, z + normal[2] / l * 0.006) / 0.006;
    c.lerp(TONE.crease, clamp((1 - deep) * 0.8) * 0.75);
    c.toArray(out.tone, v * 3);
    out.more.set([mine, inside, 0, Math.abs(normal[1] / l)], v * 4);
  }
  yield;
  soften(pull, position, quads);
  yield;
  for (let v = 0; v < n; v++) {
    const best = Array.from({ length: 18 }, (_, b) => [b, pull[v * 18 + b]]).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = best.reduce((s, [, k]) => s + k, 0) || 1;
    best.forEach(([b, k], i) => { out.bones[v * 4 + i] = b; out.weights[v * 4 + i] = k / sum; });
  }
  _made[who] = out;
}

/** Where one bone's skin meets another's the pull of both runs over a few millimetres. In the web between thumb and forefinger it runs over
 *  centimetres: with less the skin there turned inside out as soon as the thumb came over to the fingers, and looked torn */
function soften(pull, position, quads) {
  const n = position.length / 3, near = Array.from({ length: n }, () => []), web = V(-0.036, -0.012, 0.07);
  for (let i = 0; i < quads.length; i += 4) for (let k = 0; k < 4; k++) near[quads[i + k]].push(quads[i + (k + 1) % 4], quads[i + (k + 3) % 4]);
  const rounds = Uint8Array.from({ length: n }, (_, v) => {
    const [x, y, z] = [position[v * 3], position[v * 3 + 1], position[v * 3 + 2]], thumb = pull[v * 18 + 4] + pull[v * 18 + 5];
    const some = z > -0.02 && z < 0.082 && thumb < 0.5 && x < 0.02 ? 9 : z > -0.04 ? 2 : 0, last = pull[v * 18 + 5] + pull[v * 18 + 8];
    return last > 0.5 ? some : Math.max(some, 300 * clamp((0.06 - Math.hypot(x - web.x, y - web.y, z - web.z)) / 0.015));
  });
  const list = Uint32Array.from({ length: n }, (_, v) => v).sort((a, b) => rounds[b] - rounds[a]), next = new Float32Array(pull);
  for (let round = 0, count = n; round < rounds[list[0]]; round++) {
    const first = round < 16 ? 0 : 2, last = round < 16 ? 18 : 10, much = round < 16 ? 0.6 : 0.85; // (later on only the hand, the thumb and the next two fingers)
    while (count && rounds[list[count - 1]] <= round) count--;
    for (let i = 0; i < count; i++) {
      const v = list[i], to = near[v];
      for (let b = first; b < last; b++) { let s = 0; for (let k = 0; k < to.length; k++) s += pull[to[k] * 18 + b]; next[v * 18 + b] = pull[v * 18 + b] * (1 - much) + s / to.length * much; }
    }
    for (let i = 0; i < count; i++) for (let b = first; b < last; b++) pull[list[i] * 18 + b] = next[list[i] * 18 + b];
  }
}

/** A surface of revolution round a finger's last length, for the leather, and a patch on it, for the nail */
function furnish(caps, TONE) {
  const parts = [];
  CHAIN.forEach(({ joints, radii }, f) => {
    const a = joints[2], b = joints[3], z = b.clone().sub(a), length = z.length(), rand = mulberry32(f * 13 + 5);
    z.normalize();
    // The way the nail looks: up for the fingers, up and outwards for the thumb
    const up = f ? V(0, 1, 0) : V(-0.62, 0.62, -0.2).applyQuaternion(OVER);
    up.addScaledVector(z, -up.dot(z)).normalize();
    const x = up.clone().cross(z), b2 = bone(f, 2);
    const part = { position: [], normal: [], tone: [], more: [], bone: b2, index: [] };
    const put = (p, u, v, w, tone, kind, extra = 0) => {
      const q = a.clone().addScaledVector(x, p).addScaledVector(up, u).addScaledVector(z, v);
      part.position.push(q.x, q.y, q.z);
      part.normal.push(0, 0, 0);
      part.tone.push(tone.r, tone.g, tone.b);
      part.more.push(0, w, kind, extra);
    };
    const grid = (rows, columns) => {
      for (let i = 0; i + 1 < rows; i++) for (let j = 0; j + 1 < columns; j++) {
        const p = i * columns + j;
        if (caps) part.index.push(p, p + 1, p + columns, p + 1, p + columns + 1, p + columns); else part.index.push(p, p + columns, p + 1, p + 1, p + columns, p + columns + 1);
      }
    };
    if (caps) {
      // A stall of goat's leather, wide at its mouth, drawn over the last joint; a seam runs along it
      const r0 = radii[2] + 0.0024, r1 = radii[3] + 0.0021, from = f ? -0.0125 : -0.009, sides = PHONE ? 14 : 22, rows = [];
      rows.push([from + 0.004, r0 * 0.8], [from, r0 * 0.99], [from - 0.0007, r0 * 1.05], [from + 0.0006, r0 * 1.09]);
      for (const t of [0.12, 0.3, 0.5, 0.7]) rows.push([lerp(from, length - r1, t), lerp(r0 * 1.07, r1 * 1.05, t)]);
      const over = length + 0.0022 - r1;
      for (let i = 0; i <= 6; i++) { const q = i / 6 * Math.PI / 2; rows.push([over + Math.sin(q) * r1, Math.max(0.0002, Math.cos(q) * r1 * 1.05)]); }
      const wob = Array.from({ length: 5 }, () => rand() * 6), tone = TONE.leather.clone().multiplyScalar(0.85 + rand() * 0.4);
      for (const [v, r] of rows) {
        for (let j = 0; j <= sides; j++) {
          const q = j / sides * Math.PI * 2, crumple = 1 + 0.035 * Math.sin(q * 3 + v * 260 + wob[0]) + 0.028 * Math.sin(q * 5 - v * 410 + wob[1]);
          put(Math.cos(q) * r * crumple, Math.sin(q) * r * crumple * 0.96 - radii[3] * 0.08, v, j / sides, tone, 1, v / length);
        }
      }
      grid(rows.length, sides + 1);
    } else {
      const wide = radii[3] * (f ? 0.95 : 0.9), long = f ? 0.0112 : 0.0128, start = length - long - (f ? 0.0006 : 0.0019), q = V(0, 0, 0);
      for (let i = 0; i <= 12; i++) {
        for (let j = 0; j <= 12; j++) {
          // An oval at the root, nearly straight at the sides, cut short in front
          const s = j / 6 - 1, v = i / 12, half = wide * Math.pow(1 - Math.pow(Math.max(0, 1 - v * 1.9), 2.6), 0.5) * (1 - (f ? 0.1 : 0.2) * smooth(0.72, 1, v)), on = start + v * long + 0.0012 * (1 - s * s) * (smooth(0.4, 1, v) * 1.2 - 0.3);
          // From within the finger up to its skin (from above one met the ball of the thumb first, and a corner of the nail stood out as a thorn);
          // its sides and its root sink in, its front stands free of the flesh. A point with no flesh beside the bone moves in until it has some
          let h = 0, across = s * half;
          const deep = () => { q.copy(a).addScaledVector(x, across).addScaledVector(up, h).addScaledVector(z, Math.min(on, length - 0.0022)); return flesh(q.x, q.y, q.z); };
          for (let n = 0; n < 8 && deep() > -0.0002; n++) across *= 0.93;
          for (let k = 0; k < 40 && h < 0.0095; k++) { const d = deep(); if (d > -0.00003) break; h += Math.max(0.00005, Math.min(-d * 0.8, 0.002)); }
          const rim = Math.max(Math.pow(Math.abs(s), 5), Math.pow(1 - v, 14));
          put(across, h + 0.00055 - 0.0009 * rim - (f ? 0.0006 : 0.0011) * smooth(0.6, 1, v) * Math.abs(s), on, v, TONE.nail, 0.5, s);
        }
      }
      grid(13, 13);
    }
    // Their normals from their faces, the sides of the seam run together
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(part.position, 3));
    g.setIndex(part.index);
    g.computeVertexNormals();
    part.normal = Array.from(g.attributes.normal.array);
    if (caps) {
      const per = (PHONE ? 14 : 22) + 1;
      for (let i = 0; i < part.position.length / 3; i += per) {
        for (let k = 0; k < 3; k++) { const m = part.normal[i * 3 + k] + part.normal[(i + per - 1) * 3 + k]; part.normal[i * 3 + k] = part.normal[(i + per - 1) * 3 + k] = m / 2; }
      }
    }
    parts.push(part);
  });
  return parts;
}

const cache = new Map();
function geometryOf(side, caps, who) {
  const id = `${side},${caps},${who}`;
  if (cache.has(id)) return cache.get(id);
  const skin = handParts(who), parts = furnish(caps, WHO[who].tone), n = skin.position.length / 3, all = parts.reduce((s, p) => s + p.position.length / 3, n);
  const position = new Float32Array(all * 3), normal = new Float32Array(all * 3), tone = new Float32Array(all * 3), more = new Float32Array(all * 4), where = new Float32Array(all * 4).fill(side), bones = new Uint16Array(all * 4), weights = new Float32Array(all * 4), index = [...skin.index];
  position.set(skin.position); normal.set(skin.normal); tone.set(skin.tone); more.set(skin.more); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) where[i * 4 + k] = skin.where[i * 3 + k]; bones.set(skin.bones); weights.set(skin.weights);
  let from = n;
  for (const p of parts) {
    position.set(p.position, from * 3); normal.set(p.normal, from * 3); tone.set(p.tone, from * 3); more.set(p.more, from * 4);
    for (let i = 0; i < p.position.length / 3; i++) { bones[(from + i) * 4] = p.bone; weights[(from + i) * 4] = 1; }
    for (const i of p.index) index.push(i + from);
    from += p.position.length / 3;
  }
  if (side < 0) {
    // The right hand is the left one in a mirror
    for (let i = 0; i < all; i++) { position[i * 3] *= -1; normal[i * 3] *= -1; }
    for (let i = 0; i < index.length; i += 3) [index[i], index[i + 1]] = [index[i + 1], index[i]];
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('aTone', new THREE.BufferAttribute(tone, 3));
  g.setAttribute('aMore', new THREE.BufferAttribute(more, 4));
  g.setAttribute('aWhere', new THREE.BufferAttribute(where, 4));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(bones, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  g.setIndex(index);
  cache.set(id, g);
  return g;
}

/** 0: skin shines a little with water and sweat; 1: under water, where it has nothing to shine against */
const soaked = uniform(0);
const taut = uniform(new THREE.Vector4()).onObjectUpdate(({ object }, self) => { const t = object.userData.hand?.taut; if (t) self.value.fromArray(t); else self.value.setScalar(0); }); // how far each finger is stretched, 0 .. 1
const dust = uniform(0).onObjectUpdate(({ object }) => object.userData.hand?.dust || 0), dustColor = uniform(new THREE.Color()).onObjectUpdate(({ object }, self) => self.value.set(object.userData.hand?.dustColor ?? 0xd9cdb6));
let _skin = null;
function skinMaterial() {
  if (_skin) return _skin;
  const mat = (_skin = new THREE.MeshStandardNodeMaterial({ metalness: 0 }));
  mat.name = 'Hands';
  const tone = attribute('aTone', 'vec3'), more = attribute('aMore', 'vec4'), where = attribute('aWhere', 'vec4'), kind = more.z, p = positionGeometry;
  // (looked up from the side the skin faces, or its grain would be drawn out into lines round the fingers)
  const lies = normalGeometry.mul(normalGeometry).toVar(), flat = lies.mul(lies).toVar(), share = flat.div(flat.x.add(flat.y).add(flat.z).max(1e-5)).toVar();
  const side = select(share.y.greaterThan(max(share.x, share.z)), p.xz, select(share.x.greaterThan(share.z), p.yz, p.xy.add(0.31))), wide = max(fwidth(p.x), max(fwidth(p.y), fwidth(p.z))).toVar();
  const from3 = (k) => (PHONE ? tableNoise(side.mul(k)) : tableNoise(p.yz.mul(k)).mul(share.x).add(tableNoise(p.xz.mul(k)).mul(share.y)).add(tableNoise(p.xy.mul(k).add(7.3)).mul(share.z)));
  const broad = tableNoise(vec2(p.x.add(p.y.mul(0.7)), p.z.add(p.y.mul(0.4))).mul(70)).toVar(), pores = from3(620).toVar(), close = smoothstep(0.0011, 0.0003, wide).toVar();
  const leather = smoothstep(0.75, 0.9, kind), nail = smoothstep(0.25, 0.45, kind).mul(leather.oneMinus()), bare = leather.oneMinus().mul(nail.oneMinus()).toVar();
  // Folds of skin across the joints, each bent a little its own way: over the back a deep one and two slighter ones on either side, inside one or two
  const at1 = where.x.sub(1).toVar(), at2 = where.x.sub(2).toVar(), d = select(abs(at1).lessThan(abs(at2)), at1, at2).mul(where.z).toVar(), back = more.y.oneMinus().toVar();
  const groove = (x, w) => exp(x.div(max(float(w), wide.mul(0.7))).mul(x.div(max(float(w), wide.mul(0.7)))).negate()).mul(float(w).div(max(float(w), wide.mul(0.7))));
  const folds = Fn(() => {
    const bent = d.add(broad.x.sub(0.5).mul(0.0026)).add(pores.x.sub(0.5).mul(0.0004)).add(where.y.mul(where.y).mul(11)).toVar(), other = d.sub(broad.y.sub(0.5).mul(0.0024)).sub(where.y.mul(where.y).mul(8)).toVar();
    const above = groove(bent, 0.0006).add(groove(other.sub(0.0021), 0.00045).mul(0.65)).add(groove(other.add(0.0024), 0.00045).mul(0.65)).add(groove(bent.sub(0.0043), 0.00026).mul(0.45)).add(groove(bent.add(0.0046), 0.00026).mul(0.4));
    const below = groove(bent.add(0.0006), 0.0007).mul(0.8).add(groove(other.sub(0.0014), 0.0005).mul(select(abs(at1).lessThan(abs(at2)), 0.8, 0.2)));
    const wrist = groove(p.z.add(0.004).add(broad.x.sub(0.5).mul(0.003)), 0.0005).add(groove(p.z.add(0.009).add(broad.y.sub(0.5).mul(0.003)), 0.0004).mul(0.7)).mul(smoothstep(0.4, 0.9, more.w));
    // (none runs round the finger as deep as it began: it breaks off here and is stronger there)
    return mix(above, below, more.y).mul(more.x).mul(smoothstep(0.25, 0.7, pores.w.mul(0.35).add(broad.z.mul(0.65))).mul(0.5).add(0.22)).add(wrist.mul(more.y)).min(1);
  })().mul(bare).toVar();
  // Everywhere the skin is crossed by two sets of fine lines that shut in small lozenges; on the pads of the fingers they run round in a print
  const net = Fn(() => {
    const u = select(share.x.greaterThan(share.y), p.y, p.x).add(broad.x.sub(0.5).mul(0.003)).add(pores.x.sub(0.5).mul(0.0009)), v = p.z.add(broad.y.sub(0.5).mul(0.003)).add(pores.z.sub(0.5).mul(0.0009)), thread = (x) => { const k = abs(x.fract().sub(0.5)).mul(2); return k.mul(k).mul(k); };
    return max(thread(u.mul(980).add(v.mul(560))), thread(u.mul(-900).add(v.mul(640)))).mul(smoothstep(0.2, 0.7, pores.y).mul(0.75).add(0.25));
  })().mul(bare).mul(smoothstep(0.0004, 0.00012, wide)).toVar();
  const print = Fn(() => {
    const y = where.x.sub(2.52).mul(where.z), x = where.y, r = x.mul(x).mul(1.7).add(y.mul(y).mul(y.greaterThan(0).select(1, 0.55))).add(1e-7).sqrt();
    return sin(r.add(broad.x.sub(0.5).mul(0.0016)).mul(11500)).mul(0.5).add(0.5);
  })().mul(bare).mul(more.x).mul(smoothstep(2.12, 2.3, where.x)).mul(smoothstep(0.35, 0.8, more.y)).mul(smoothstep(0.00026, 0.0001, wide)).toVar();
  // The lines of the palm: round the ball of the thumb, across the middle, and under the fingers; and finer ones that cross them
  const lines = Fn(() => {
    const x = p.x.mul(where.w).add(broad.w.sub(0.5).mul(0.0035)).toVar(), z = p.z.add(broad.z.sub(0.5).mul(0.0035)).toVar(), thin = broad.x.mul(0.0003).add(0.00045);
    const life = abs(vec2(x.add(0.037).div(0.031), z.sub(0.036).div(0.039)).length().sub(1)).mul(0.033);
    const head = abs(z.sub(0.0635).add(x.add(0.004).mul(0.5)).add(x.add(0.004).mul(x.add(0.004)).mul(5.1))).mul(0.87);
    const heart = abs(z.sub(0.0735).add(x.sub(0.012).mul(0.4375)).sub(x.sub(0.012).mul(x.sub(0.012)).mul(6.08))).mul(0.9);
    const fold = (d, k = 1) => smoothstep(thin.mul(k).add(0.00055), thin.mul(k * 0.2), d);
    const main = fold(life).mul(smoothstep(-0.037, -0.03, x)).mul(smoothstep(0.0, 0.02, z)).max(fold(head).mul(smoothstep(0.034, 0.016, x)).mul(smoothstep(-0.034, -0.03, x)).mul(0.85)).max(fold(heart).mul(smoothstep(-0.016, -0.008, x)));
    const fine = fold(abs(sin(x.mul(210).add(z.mul(95)).add(broad.x.mul(5)))).mul(0.0045), 0.4).max(fold(abs(sin(z.mul(230).sub(x.mul(120)).add(broad.y.mul(6)))).mul(0.0045), 0.4)).mul(smoothstep(0.45, 0.65, broad.y)).mul(0.3);
    return main.max(fine).mul(smoothstep(0.55, 0.9, more.y)).mul(smoothstep(0.35, 0.75, more.w)).mul(smoothstep(0.093, 0.085, z)).mul(smoothstep(0.004, 0.012, z)).mul(smoothstep(-0.05, -0.044, x));
  })().mul(bare).toVar();
  // The sinew of each finger stands out over the back of the hand as it is stretched, and is gone as it bends
  const sinews = Fn(() => {
    const x = p.x.mul(where.w), high = float(0).toVar();
    SINEWS.forEach(({ a, b }, i) => {
      const t = p.z.sub(a.z).div(b.z - a.z).toVar(), off = x.sub(t.mul(b.x - a.x).add(a.x)).div(0.0021);
      high.addAssign(exp(off.mul(off).negate()).mul([taut.x, taut.y, taut.z, taut.w][i]).mul(smoothstep(0, 0.35, t)).mul(smoothstep(1.08, 0.9, t)));
    });
    return high.mul(smoothstep(0.35, 0.05, more.y));
  })().mul(bare).toVar();
  const seam = smoothstep(0.02, 0.008, abs(more.y.sub(0.22))).mul(leather);
  mat.colorNode = Fn(() => {
    steady.assign(0.92); // (under water the net of light plays only faintly on skin)
    const skin = tone.mul(broad.y.sub(0.5).mul(0.2).add(pores.x.sub(0.5).mul(0.13)).add(1)).mul(folds.mul(0.2).add(net.mul(0.05)).oneMinus()).mul(mix(vec3(1), vec3(0.62, 0.52, 0.47), lines.mul(0.68))).toVar();
    // Knuckles and fingertips have more blood in them
    skin.mulAssign(mix(vec3(1), vec3(1.07, 0.97, 0.93), broad.z));
    // The skin over the joints is darker on the back of a brown hand, and the palm is rosier
    skin.mulAssign(mix(vec3(1), vec3(0.74, 0.69, 0.66), smoothstep(0.012, 0.001, abs(d)).mul(more.x).mul(back).mul(0.6)));
    skin.mulAssign(mix(vec3(1), vec3(1.05, 0.95, 0.9), more.y));
    const hide = tone.mul(broad.x.sub(0.5).mul(0.7).add(pores.y.sub(0.5).mul(0.3)).add(1)).mul(seam.mul(0.55).oneMinus());
    // (a nail: the pale moon at its root, the rosy bed, the free edge, and a rim of skin round it)
    const moon = mix(mix(color(0xc4a48f), tone, 0.45), tone.mul(vec3(1.1, 0.93, 0.89)), smoothstep(0.2, 0.27, more.y.add(more.w.mul(more.w).mul(0.14)))), edge = smoothstep(0.86, 0.9, more.y.sub(abs(more.w).mul(abs(more.w)).mul(-0.03)));
    const claw = mix(moon, color(0xa08a72), edge.mul(broad.x.mul(0.5).add(0.12))).mul(smoothstep(1.0, 0.8, abs(more.w)).mul(0.5).add(0.5)).mul(smoothstep(0.0, 0.1, more.y).mul(0.45).add(0.55)).mul(sin(more.w.mul(26)).mul(0.02).add(1)).mul(smoothstep(0.02, 0.0, abs(more.y.sub(0.87))).mul(-0.25).add(1));
    // (what is dry and fine lies in patches, thick in the folds and round the nails, and wears off where the hand rubs)
    const much = dust.mul(smoothstep(-0.12, -0.02, p.z).mul(0.65).add(0.35)), lies = broad.y.mul(0.34).add(pores.y.mul(0.34)).add(pores.x.mul(0.2)).add(folds.max(lines).mul(0.35)).add(more.y.mul(0.08));
    const powder = smoothstep(much.oneMinus().mul(0.95), much.oneMinus().mul(0.95).add(0.85), lies.add(0.12)).mul(much.min(1)).mul(0.92);
    return mix(mix(mix(skin, claw, nail), hide, leather), dustColor.mul(pores.x.mul(0.2).add(0.85)), powder);
  })();
  mat.roughnessNode = mix(mix(float(0.54).add(pores.z.mul(0.14)).add(net.mul(0.1)), float(0.32), nail), float(0.74), leather).add(soaked.mul(0.4)).add(dust.mul(0.35)).min(1);
  const skinWay = bumpNormal(folds.mul(-0.00026).add(sinews.mul(0.0006)).sub(lines.mul(0.0001)).sub(net.mul(0.000019)).add(print.mul(0.000018)).add(pores.x.mul(close).mul(0.00004)).add(broad.w.mul(0.0003)).mul(nail.oneMinus()).add(leather.mul(pores.w.mul(close).mul(0.0003).add(broad.x.mul(0.0008)))).add(seam.mul(-0.0005))).toVar();
  // (where the skin folds under itself, between the thumb and the fingers, it would be lit from behind: there it is bent back to the eye)
  mat.normalNode = skinWay.add(positionViewDirection.mul(float(0.14).sub(dot(skinWay, positionViewDirection)).max(0))).normalize();
  // A little of the light that has gone into the flesh comes out again, redder, on the side away from it
  const lee = dot(normalWorld, skyUniforms.uSunDir).toVar();
  mat.emissiveNode = tone.mul(skyUniforms.uSunColor).mul(vec3(0.075, 0.034, 0.02)).mul(smoothstep(-0.5, 0.1, lee).mul(smoothstep(0.55, 0.0, lee))).mul(leather.oneMinus()).mul(0.9);
  return mat;
}

// --- What a hand does: rad, for the left hand. Fingers: [aside, first joint, second, third], the thumb: [x, y, z of its root, second joint, last] -------

const POSES = {
  open: { thumb: [0.05, 0.1, 0, 0.1, 0.1], index: [0, 0.1, 0.12, 0.08], middle: [0, 0.12, 0.14, 0.08], ring: [0, 0.14, 0.16, 0.1], little: [0.02, 0.14, 0.18, 0.1] },
  rest: { thumb: [0.12, 0.25, -0.1, 0.25, 0.25], index: [0.02, 0.35, 0.45, 0.25], middle: [0, 0.45, 0.55, 0.3], ring: [-0.03, 0.52, 0.6, 0.32], little: [-0.05, 0.55, 0.6, 0.35] },
  // Spread, with a little bend: to feel along the bottom, or to push off from it
  reach: { thumb: [0.05, -0.18, 0.05, 0.12, 0.15], index: [-0.1, 0.12, 0.3, 0.2], middle: [-0.02, 0.18, 0.34, 0.22], ring: [0.05, 0.2, 0.36, 0.22], little: [0.12, 0.22, 0.38, 0.22] },
  // Round something 6 cm wide, between the thumb and the fingertips
  grip: { thumb: [0.32, 0.38, -0.5, 0.22, 0.42], index: [-0.04, 0.72, 0.62, 0.38], middle: [0, 0.76, 0.66, 0.4], ring: [0.03, 0.8, 0.68, 0.42], little: [0.05, 0.84, 0.66, 0.42] },
  // A thin handle across the fingers, the thumb along its back; also a rope
  handle: { thumb: [0.4, 0.62, -0.5, 0.5, 0.55], index: [0.02, 0.85, 1.45, 0.75], middle: [0, 1.0, 1.55, 0.8], ring: [-0.03, 1.08, 1.55, 0.8], little: [-0.08, 1.12, 1.45, 0.8] },
  // Under a pearl oyster: the hinge lies towards the thumb, the fingers hold the free edge (fitted to js/shells.js, as the next one)
  shell: { thumb: [0.207, 0.029, -0.203, 0.011, 0.37], index: [0.138, 0.308, 0.516, 0.99], middle: [0.008, 0.348, 0.904, 1.1], ring: [0.029, 0.282, 0.965, 0.909], little: [-0.071, 0.556, 0.354, 1.067] },
  // Round the handle of the crooked knife
  knife: { thumb: [0.159, 0.259, -0.584, 0.33, 0.238], index: [0.036, 0.708, 1.402, 0.827], middle: [0.244, 0.888, 1.501, 0.781], ring: [-0.173, 0.876, 1.459, 0.693], little: [0.137, 0.897, 1.096, 0.865] },
  fist: { thumb: [0.45, 0.75, -0.55, 0.65, 0.8], index: [0, 1.35, 1.7, 0.95], middle: [0, 1.4, 1.72, 0.95], ring: [-0.03, 1.42, 1.7, 0.95], little: [-0.08, 1.42, 1.6, 0.95] },
  // Something small between the thumb and two fingers
  pinch: { thumb: [0.34, 0.5, -0.5, 0.3, 0.4], index: [0, 0.8, 0.8, 0.42], middle: [0, 0.86, 0.8, 0.42], ring: [0.02, 0.62, 0.7, 0.4], little: [0.04, 0.55, 0.62, 0.35] }
};
POSES.reaching = POSES.reach;
POSES.gripping = POSES.grip;
POSES.rope = POSES.handle;

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3();

/** side: 1 the left hand, -1 the right one. caps: with the leather finger stalls; upper: with the arm above the elbow; who: 'diver', 'woman' or 'boy' */
function createHand(side, { who = 'diver', caps = who === 'diver', upper = false } = {}) {
  const group = new THREE.Group(), bones = Array.from({ length: 18 }, () => new THREE.Bone()), flip = side < 0 ? -1 : 1;
  group.name = side > 0 ? 'LeftHand' : 'RightHand';
  // The hand is the root; the forearm hangs on it, so that whoever places the hand need not reckon back from the elbow
  const [fore, turn, hand] = bones, place = (b, p, from) => b.position.set((p.x - from.x) * flip, p.y - from.y, p.z - from.z);
  hand.add(turn);
  turn.add(fore);
  const rests = [];
  CHAIN.forEach(({ joints }, f) => {
    for (let k = 0; k < 3; k++) {
      const b = bones[bone(f, k)];
      (k ? bones[bone(f, k - 1)] : hand).add(b);
      place(b, joints[k], k ? joints[k - 1] : V(0, 0, 0));
    }
    // The axis its joints bend round: across the finger, and for the thumb so that its tip comes over to the palm
    const axis = f ? joints[3].clone().sub(joints[1]).cross(V(0, -1, 0)).normalize() : BEND;
    rests.push(V(axis.x * 1, axis.y * flip, axis.z * flip));
  });
  const mesh = new THREE.SkinnedMesh(geometryOf(flip, caps, who), skinMaterial());
  mesh.name = 'Hand';
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.add(hand);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  mesh.scale.set(...WHO[who].size);
  group.add(mesh);
  let above = null;
  if (upper) {
    above = new THREE.Mesh(upperArm(who, flip, mesh.geometry), skinMaterial());
    above.name = 'UpperArm';
    above.castShadow = above.receiveShadow = true;
    fore.add(above);
  }

  const now = {};
  for (const name of NAMES) now[name] = [...POSES.open[name]];
  const set = () => {
    for (let f = 1; f < 5; f++) it.taut[f - 1] = Math.min(1, Math.max(0, (0.5 - now[NAMES[f]][1]) / 0.6));
    NAMES.forEach((name, f) => {
      const v = now[name], axis = rests[f];
      const root = bones[bone(f, 0)], k = f ? 1 : 3;
      if (f) root.quaternion.setFromAxisAngle(axis, v[1]).premultiply(_q.setFromAxisAngle(_p.set(0, 1, 0), v[0] * flip));
      else root.quaternion.setFromEuler(_e.set(v[0], v[1] * flip, v[2] * flip)).multiply(_q.set(AWAY.x, AWAY.y * flip, AWAY.z * flip, AWAY.w));
      bones[bone(f, 1)].quaternion.setFromAxisAngle(axis, v[f ? 2 : 3]);
      bones[bone(f, 2)].quaternion.setFromAxisAngle(axis, v[f ? 3 : 4]);
    });
  };
  const it = {
    group, mesh, bones, side: flip, above, dust: 0, dustColor: null, taut: [0, 0, 0, 0],
    /** Moves the fingers `amount` of the way (0 .. 1) from where they are to a pose: one of POSES by name, or an object like them */
    pose(name, amount = 1) {
      const to = typeof name === 'string' ? POSES[name] || POSES.open : name;
      for (const n of NAMES) if (to[n]) for (let i = 0; i < now[n].length; i++) now[n][i] += (to[n][i] - now[n][i]) * amount;
      set();
    },
    /** How the forearm lies to the hand (rad): flex > 0 the hand bent down towards the palm, aside > 0 towards the little finger, roll: the forearm turned round itself */
    wrist(flex = 0, aside = 0, roll = 0) {
      turn.quaternion.setFromEuler(_e.set(-flex, -aside * flip, roll * 0.55 * flip, 'YXZ'));
      fore.quaternion.setFromEuler(_e.set(0, 0, roll * 0.45 * flip));
    },
    /** Lets the forearm point from the wrist to a place in the world, such as the elbow; roll as in wrist() */
    elbow(at, roll = 0) {
      _p.copy(at);
      group.worldToLocal(_p).normalize();
      this.wrist(-Math.asin(clamp(_p.y, -1, 1)), Math.atan2(_p.x * flip, -_p.z), roll);
    },
    /**
     * Bends the arm at the elbow, so that it goes on from there to a place in the world, such as the shoulder; long: how many times as long as it is
     * (so that its end never comes into the picture). It bends as a hose does, over a hand's breadth: there is no joint that could come apart
     */
    shoulder(at, long = 1) {
      const own = above.userData.rest ? above.geometry : (above.geometry = (above.userData.rest = above.geometry).clone()), { position, normal } = own.attributes, rest = above.userData.rest.attributes;
      above.frustumCulled = false;
      fore.worldToLocal(_way.copy(at));
      _way.z -= BENT[0];
      _way.normalize();
      _axis.set(_way.y, -_way.x, 0); // (across both: -z x way)
      const sine = _axis.length(), all = Math.min(1.5, Math.atan2(sine, -_way.z));
      if (sine > 1e-6) _axis.divideScalar(sine); else _axis.set(1, 0, 0);
      _middle.set(0, 0, 0);
      for (let i = 0, was = rest.position.getZ(0); i < position.count; i++) {
        const z = rest.position.getZ(i);
        if (i % (SIDES + 1) === 0) {
          const step = was - z;
          _q.setFromAxisAngle(_axis, all * smooth(...BENT, (was + z) / 2));
          _middle.add(_p.set(0, 0, i ? -step * (z < BENT[1] ? long : 1) : z).applyQuaternion(_q));
          _q.setFromAxisAngle(_axis, all * smooth(...BENT, z));
          was = z;
        }
        _p.set(rest.position.getX(i), rest.position.getY(i), 0).applyQuaternion(_q).add(_middle);
        position.setXYZ(i, _p.x, _p.y, _p.z);
        _p.fromBufferAttribute(rest.normal, i).applyQuaternion(_q);
        normal.setXYZ(i, _p.x, _p.y, _p.z);
      }
      position.needsUpdate = normal.needsUpdate = true;
    },
    /** Where the tip of a finger is ('thumb', 'index' ... or 'palm'), in the world */
    at(name, out = new THREE.Vector3()) {
      const f = NAMES.indexOf(name);
      if (f < 0) return mesh.localToWorld(out.set(-0.004 * flip, -0.022, 0.066));
      const [, , a, b] = CHAIN[f].joints;
      return bones[bone(f, 2)].localToWorld(out.set((b.x - a.x) * flip, b.y - a.y, b.z - a.z));
    },
    /** The meshes themselves go with the chapter's group */
    dispose() { mesh.skeleton.dispose(); if (above?.userData.rest) above.geometry.dispose(); }
  };
  set();
  mesh.userData.hand = it;
  if (above) above.userData.hand = it;
  return it;
}

const _upper = {}, SIDES = 24, BENT = [-0.276, -0.372]; // where along the arm the elbow begins and ends to bend
const _way = new THREE.Vector3(), _axis = new THREE.Vector3(), _middle = new THREE.Vector3();
/** The arm above the elbow, along -z */
function upperArm(who, flip, skin) {
  const name = who + flip;
  if (_upper[name]) return _upper[name];
  const TONE = WHO[who].tone;
  // z, half width, half depth, how much of the skin of the forearm there is in it, how far it lies above that. It comes out of the forearm as a copy of its skin, knob of the elbow and all, and only
  // then becomes round: wherever the two cut each other they lean the same way, or light would break along a seam
  const rows = [[-0.236, 0, 0, 1, -0.0009], [-0.25, 0, 0, 1, -0.0007], [-0.258, 0, 0, 1, 0.0009], [-0.268, 0, 0, 1, 0.002], [-0.28, 0.04, 0.0384, 0.85, 0.0022], [-0.291, 0.0402, 0.0391, 0.4, 0.0011], [-0.302, 0.0403, 0.0398, 0], [-0.317, 0.0407, 0.0412, 0], [-0.332, 0.0412, 0.0428, 0], [-0.352, 0.0421, 0.0449, 0], [-0.375, 0.0432, 0.0472, 0], [-0.445, 0.0456, 0.0505, 0], [-0.515, 0.0468, 0.052, 0], [-0.555, 0.043, 0.048, 0]];
  const sides = SIDES, position = [], tone = [], more = [], index = [], lean = [];
  const { position: at, normal } = skin.attributes, around = skin.index, corner = [V(), V(), V()], bent = [V(), V(), V()], ray = new THREE.Ray(), hit = V(), own = V();
  const under = (z, a) => {
    let far = 0;
    ray.origin.set(0, 0, z);
    ray.direction.set(Math.cos(a), Math.sin(a), 0);
    for (let i = 0; i < around.count; i += 3) {
      corner.forEach((c, k) => c.fromBufferAttribute(at, around.getX(i + k)));
      if (Math.min(corner[0].z, corner[1].z, corner[2].z) > z || Math.max(corner[0].z, corner[1].z, corner[2].z) < z || !ray.intersectTriangle(...corner, false, hit)) continue;
      const r = Math.hypot(hit.x, hit.y);
      if (r <= far) continue;
      far = r;
      bent.forEach((n, k) => n.fromBufferAttribute(normal, around.getX(i + k)));
      THREE.Triangle.getInterpolation(hit, ...corner, ...bent, own);
    }
    return far;
  };
  rows.forEach(([z, w, d, copy, lift = 0], i) => {
    for (let j = 0; j <= sides; j++) {
      const a = j / sides * Math.PI * 2, round = 1 / Math.hypot(Math.cos(a) / (w || 0.04), Math.sin(a) / (d || 0.037)), r = lerp(round, (copy && under(z, a)) || round, copy) + lift;
      position.push(Math.cos(a) * r, Math.sin(a) * r, z);
      lean.push([copy, own.x, own.y, own.z]);
      tone.push(TONE.back.r, TONE.back.g, TONE.back.b);
      more.push(0, 0, 0, 0);
      if (i && j < sides) { const p = (i - 1) * (sides + 1) + j, q = p + sides + 1; index.push(p, q, p + 1, p + 1, q, q + 1); }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aTone', new THREE.Float32BufferAttribute(tone, 3));
  g.setAttribute('aMore', new THREE.Float32BufferAttribute(more, 4));
  g.setAttribute('aWhere', new THREE.Float32BufferAttribute(new Array(position.length / 3 * 4).fill(0).map((_, i) => (i % 4 === 0 ? -1 : i % 4 === 3 ? 1 : 0)), 4));
  g.setIndex(index);
  g.computeVertexNormals();
  lean.forEach(([copy, x, y, z], i) => { if (copy) { hit.fromBufferAttribute(g.attributes.normal, i).lerp(own.set(x, y, z), copy).normalize(); g.attributes.normal.setXYZ(i, hit.x, hit.y, hit.z); } });
  return (_upper[name] = g);
}

/** Both hands in every pose, for tests/studio.html?show=hands */
function demo({ heightAt }) {
  const group = new THREE.Group(), y = heightAt(8, -14) + 1.6, hands = [];
  Object.keys(POSES).filter((n) => !['reaching', 'gripping', 'rope'].includes(n)).forEach((name, i) => {
    for (const [side, dy] of [[-1, 0], [1, 0.55]]) {
      const h = createHand(side, { caps: i % 2 === (side > 0 ? 1 : 0) });
      h.group.position.set(8 + i * 0.2, y - dy, -14);
      h.group.rotation.set(-1.45, side > 0 ? 0 : Math.PI, 0, 'YXZ');
      h.pose(name);
      group.add(h.group);
      hands.push(h);
    }
  });
  return { group, hands };
}

export { createHand, prepareHand, HAND_STEPS, stages, POSES, soaked, demo, skinOf };
