import * as THREE from 'three/webgpu';
import { Fn, abs, attribute, color, dot, float, fwidth, mix, normalWorld, positionGeometry, sin, smoothstep, uniform, vec2, vec3 } from 'three/tsl';
import { bumpNormal, skyUniforms, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// The visitor's own hands: a diver's, brown and lean, with leather stalls on the fingers (khabat) against the sharp shells.
//
// The hand is one soft body: bones wrapped in flesh are written down as a field of distances, and its skin is drawn round that field
// once, so that the webs between the fingers, the ball of the thumb and the knuckles run into one another as they do in life.
//
// In a hand's own metres the wrist is the origin, the fingers point along +z and the palm looks down (-y). The thumb of the left hand
// is at -x. The forearm lies behind the wrist, along -z.
//
//   const hand = createHand(-1);                 // the right one; 1: the left one. { caps: false } without the leather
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
const CHAIN = (() => {
  const finger = (x, y, z, aside, lengths, radii) => {
    const way = V(Math.sin(aside), -0.03, Math.cos(aside)).normalize(), joints = [V(x, y, z)];
    lengths.forEach((l, i) => { way.y -= 0.035; way.normalize(); joints.push(joints[i].clone().addScaledVector(way, l)); });
    return { joints, radii };
  };
  return [
    { joints: [V(-0.019, -0.007, 0.018), V(-0.044, -0.015, 0.053), V(-0.061, -0.02, 0.083), V(-0.072, -0.024, 0.109)], radii: [0.012, 0.0108, 0.0099, 0.0081] },
    finger(-0.0285, 0.0035, 0.089, -0.1, [0.042, 0.025, 0.021], [0.0104, 0.0086, 0.0077, 0.0062]),
    finger(-0.0075, 0.006, 0.093, -0.02, [0.046, 0.029, 0.022], [0.0106, 0.0088, 0.0079, 0.0063]),
    finger(0.013, 0.004, 0.088, 0.065, [0.042, 0.027, 0.022], [0.01, 0.0083, 0.0074, 0.0059]),
    finger(0.031, -0.001, 0.08, 0.17, [0.033, 0.02, 0.019], [0.0091, 0.0075, 0.0066, 0.0053])
  ];
})();
const FOREARM = 0.255;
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
  rod(V(-0.039, -0.009, 0.05), V(-0.029, -0.003, 0.077), 0.0065, 0.0075, 0.02)
];
const SINEWS = knuckleOf.map((j, i) => rod(V(wristOf[i].x * 0.8, 0.0155, 0.012), V(j.x, j.y + 0.0112, j.z - 0.008), 0.0014, 0.0018, 0.0055));
const KNUCKLES = knuckleOf.map((j) => [j.x, j.y + 0.0045, j.z + 0.001]);
// Each finger: three lengths, the joints a little thicker than what is between them, and flesh on the inside of each length
const FINGERS = CHAIN.map(({ joints, radii }) => [0, 1, 2].map((k) => {
  const a = joints[k], b = joints[k + 1], end = k === 2 ? b.clone().addScaledVector(b.clone().sub(a).normalize(), -radii[3]) : b, r = radii[k + 1], m = mid(a, end, k === 2 ? 0.62 : 0.5);
  return { rod: rod(a, end, radii[k] * (k ? 0.985 : 1), r * (k === 2 ? 1.04 : 0.97), 0.004), joint: k ? radii[k] * 1.035 : 0, pad: [m.x, m.y - r * 0.32, m.z], fat: [r * 0.86, r * 0.82, 0.011] };
}));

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
  palm = melt(palm, egg(x, y, z, BALL, 0.0165, 0.0135, 0.029), 0.014);
  if (y > 0) {
    for (const c of SINEWS) palm = melt(palm, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
    for (const c of KNUCKLES) palm = melt(palm, egg(x, y, z, c, 0.0086, 0.0088, 0.0098), 0.007);
  }
  if (z < 0.012) return palm;
  let all = palm;
  for (let f = 0; f < 5; f++) {
    let e = 1;
    for (const { rod: c, joint, pad, fat } of FINGERS[f]) {
      e = melt(e, limb(x, y, z, c.a, c.b, c.ra, c.rb), c.k);
      if (joint) e = melt(e, Math.sqrt((x - c.a.x) ** 2 + (y - c.a.y) ** 2 + (z - c.a.z) ** 2) - joint, 0.006);
      e = melt(e, egg(x, y, z, pad, fat[0], fat[1], fat[2]), 0.006);
    }
    // (where a finger adds nothing to the palm it must not thicken it either)
    const one = melt(palm, e, f ? 0.009 : 0.016);
    all = melt(all, one, Math.min(0.0016, Math.min(palm - one, palm - all) * 0.8 + 1e-7));
  }
  return all;
}
const ULNA = [0.0185, 0.0095, -0.014], ELBOW = [0.012, 0.027, -0.258], BALL = [-0.0265, -0.0125, 0.041];

// --- Skin: one vertex in every cell the surface passes through ------------------------------------------------------------------

/** Planes across the arm: close over the fingers, wide along the forearm, where the shape changes slowly */
function planes(cell) {
  const out = [];
  for (let z = -0.292; z < 0.196;) { out.push(z); z += z < -0.05 ? cell * 3.4 : z < -0.01 ? cell * 2 : cell; }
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
        const mean = field((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), far = Math.abs(mean) > Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 0.75 + 0.004;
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
    if (turn) index.push(a, c, b, a, d, c); else index.push(a, b, c, a, c, d);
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
  return { position, index };
}
const EDGES = (() => {
  const out = [];
  for (let a = 0; a < 8; a++) for (const d of [1, 2, 4]) if (!(a & d)) out.push([a, a | d].map((v) => [v & 1, (v >> 1) & 1, v >> 2]));
  return out;
})();
const spread = (a, b, step) => Array.from({ length: Math.ceil((b - a) / step) + 1 }, (_, i) => a + i * step);

const TONE = { back: new THREE.Color(0x72503a), palm: new THREE.Color(0x9d785b), crease: new THREE.Color(0x4a3021), leather: new THREE.Color(0x5a3a22), nail: new THREE.Color(0xb98c74) };

let _made = null;
/** Vertices of the skin, the nails and the finger caps of the left hand: position, normal, tone, what they are, which bones move them */
function handParts() {
  if (_made) return _made;
  const cell = PHONE ? 0.0034 : 0.0028;
  const { position, index } = skinOf(flesh, spread(-0.092, 0.062, cell), spread(-0.05, 0.05, cell), planes(cell));
  const n = position.length / 3, out = { position: new Float32Array(position), normal: new Float32Array(n * 3), tone: new Float32Array(n * 3), more: new Float32Array(n * 4), bones: new Uint16Array(n * 4), weights: new Float32Array(n * 4), index };
  const c = new THREE.Color(), e = 0.0007, p = V(0, 0, 0), way = V(0, 0, 0);
  for (let v = 0; v < n; v++) {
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
    let joint = 1;
    if (z < 0.0) {
      const turn = smooth(-0.19, -0.09, z), hand = smooth(-0.024, 0.006, z);
      w.push([0, (1 - turn) * (1 - hand)], [1, turn * (1 - hand)], [2, hand]);
      joint = normal[1] / l < 0 ? z + 0.004 : 1;
    } else {
      const { joints } = CHAIN[finger], length = joints[near].distanceTo(joints[near + 1]), first = finger ? 0.0105 : 0.02;
      const bend = near === 0 ? first : 0.0055, before = smooth(-bend, bend, along), after = near < 2 ? smooth(-0.0055, 0.0055, along - length) : 0;
      // (the palm stays with the hand: only what is beyond the knuckles, or on the thumb's own bone, goes with the finger)
      const own = near === 0 ? (finger ? before * smooth(-0.001, 0.006, z - joints[0].z + 0.004) : before * smooth(0.0155, 0.0095, best + 0.0115 - 0.0115)) : 1;
      const prior = near === 0 ? 2 : bone(finger, near - 1);
      w.push([bone(finger, near), (near === 0 ? own : before) * (1 - after)], [prior, near === 0 ? 1 - own : 1 - before]);
      if (near < 2) w.push([bone(finger, near + 1), (near === 0 ? own : 1) * after]);
      joint = near === 0 && along < length / 2 ? 1 : Math.abs(along) < Math.abs(along - length) ? along : along - length;
      if (near === 2 && along > length / 2) joint = 1;
    }
    const sum = w.reduce((s, [, k]) => s + k, 0) || 1;
    w.sort((a, b) => b[1] - a[1]).slice(0, 4).forEach(([b, k], i) => { out.bones[v * 4 + i] = b; out.weights[v * 4 + i] = k / sum; });
    // The palm and the inside of the fingers are paler; the forearm is nearly as dark inside as outside
    const inside = smooth(0.25, -0.75, normal[1] / l) * smooth(-0.05, 0.02, z);
    c.copy(TONE.back).lerp(TONE.palm, inside * 0.9);
    // Folds over the joints are darker, and what lies between the fingers
    const deep = flesh(x + normal[0] / l * 0.006, y + normal[1] / l * 0.006, z + normal[2] / l * 0.006) / 0.006;
    c.lerp(TONE.crease, clamp((1 - deep) * 0.8) * 0.75);
    c.toArray(out.tone, v * 3);
    out.more.set([joint === 1 ? 1 : clamp(joint, -0.03, 0.03) / 0.03, inside, 0, 0], v * 4);
  }
  return (_made = out);
}

/** A surface of revolution round a finger's last length, for the leather, and a patch on it, for the nail */
function furnish(caps) {
  const parts = [];
  CHAIN.forEach(({ joints, radii }, f) => {
    const a = joints[2], b = joints[3], z = b.clone().sub(a), length = z.length(), rand = mulberry32(f * 13 + 5);
    z.normalize();
    // The way the nail looks: up for the fingers, up and outwards for the thumb
    const up = f ? V(0, 1, 0) : V(-0.62, 0.62, -0.2);
    up.addScaledVector(z, -up.dot(z)).normalize();
    const x = up.clone().cross(z), b2 = bone(f, 2);
    const part = { position: [], normal: [], tone: [], more: [], bone: b2, index: [] };
    const put = (p, u, v, w, tone, kind, extra = 0) => {
      const q = a.clone().addScaledVector(x, p).addScaledVector(up, u).addScaledVector(z, v);
      part.position.push(q.x, q.y, q.z);
      part.normal.push(0, 0, 0);
      part.tone.push(tone.r, tone.g, tone.b);
      part.more.push(1, w, kind, extra);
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
      const wide = radii[3] * (f ? 0.86 : 0.98), long = f ? 0.0112 : 0.0135, r = radii[3] * 1.04, start = length - 0.0135 - (f ? 0 : 0.002);
      for (let i = 0; i <= 8; i++) {
        for (let j = 0; j <= 8; j++) {
          const s = j / 4 - 1, v = i / 8, half = wide * Math.sqrt(1 - Math.pow(Math.abs(v * 1.75 - 0.95), 3.2) * 0.72), q = s * half / r * 0.93;
          const drop = Math.max(0, v - 0.45) ** 2 * 0.0042;
          put(Math.sin(q) * r * 1.02, Math.cos(q) * r - drop + 0.0007 - 0.0011 * Math.pow(Math.abs(s), 6) - (i ? 0 : 0.001), start + v * long + 0.0014 * (1 - s * s) * (v - 0.4), v, TONE.nail, 0.5, s);
        }
      }
      grid(9, 9);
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
function geometryOf(side, caps) {
  const id = `${side},${caps}`;
  if (cache.has(id)) return cache.get(id);
  const skin = handParts(), parts = furnish(caps), n = skin.position.length / 3, all = parts.reduce((s, p) => s + p.position.length / 3, n);
  const position = new Float32Array(all * 3), normal = new Float32Array(all * 3), tone = new Float32Array(all * 3), more = new Float32Array(all * 4), bones = new Uint16Array(all * 4), weights = new Float32Array(all * 4), index = [...skin.index];
  position.set(skin.position); normal.set(skin.normal); tone.set(skin.tone); more.set(skin.more); bones.set(skin.bones); weights.set(skin.weights);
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
  g.setAttribute('skinIndex', new THREE.BufferAttribute(bones, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  g.setIndex(index);
  cache.set(id, g);
  return g;
}

/** 0: skin shines a little with water and sweat; 1: under water, where it has nothing to shine against */
const soaked = uniform(0);
let _skin = null;
function skinMaterial() {
  if (_skin) return _skin;
  const mat = (_skin = new THREE.MeshStandardNodeMaterial({ metalness: 0 }));
  mat.name = 'Hands';
  const tone = attribute('aTone', 'vec3'), more = attribute('aMore', 'vec4'), kind = more.z, p = positionGeometry;
  const at = vec2(p.x.add(p.y.mul(0.7)), p.z.add(p.y.mul(0.4))).toVar();
  const broad = tableNoise(at.mul(70)), pores = tableNoise(at.mul(900)), close = smoothstep(1.1, 0.35, fwidth(at.x).add(fwidth(at.y)).mul(900)).toVar();
  const leather = smoothstep(0.75, 0.9, kind), nail = smoothstep(0.25, 0.45, kind).mul(leather.oneMinus());
  // Folds of skin across the joints: three fine lines, bent a little, deeper on the back of the hand
  const d = more.x.mul(0.03).add(broad.x.sub(0.5).mul(0.0024)), folds = Fn(() => {
    const line = sin(d.mul(2300)).mul(0.5).add(0.5);
    return line.mul(line).mul(smoothstep(0.0052, 0.0012, abs(d)));
  })().mul(leather.oneMinus()).mul(nail.oneMinus()).toVar();
  const seam = smoothstep(0.02, 0.008, abs(more.y.sub(0.22))).mul(leather);
  mat.colorNode = Fn(() => {
    const skin = tone.mul(broad.y.sub(0.5).mul(0.22).add(pores.x.sub(0.5).mul(0.14)).add(1)).mul(folds.mul(0.26).oneMinus()).toVar();
    // Knuckles and fingertips have more blood in them
    skin.mulAssign(mix(vec3(1), vec3(1.04, 0.98, 0.96), broad.z));
    const hide = tone.mul(broad.x.sub(0.5).mul(0.7).add(pores.y.sub(0.5).mul(0.3)).add(1)).mul(seam.mul(0.55).oneMinus());
    const moon = mix(color(0xc9a28c), tone, smoothstep(0.05, 0.3, more.y)), claw = mix(moon, color(0xd8c6b0), smoothstep(0.84, 0.92, more.y));
    return mix(mix(skin, claw, nail), hide, leather);
  })();
  mat.roughnessNode = mix(mix(float(0.5).add(pores.z.mul(0.16)), float(0.3), nail), float(0.74), leather).add(soaked.mul(0.4)).min(1);
  mat.normalNode = bumpNormal(folds.mul(close).mul(-0.0003).add(pores.x.mul(close).mul(0.0001)).add(broad.w.mul(0.0004)).mul(nail.oneMinus()).add(leather.mul(pores.w.mul(close).mul(0.0003).add(broad.x.mul(0.0008)))).add(seam.mul(-0.0005)));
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
  fist: { thumb: [0.45, 0.75, -0.55, 0.65, 0.8], index: [0, 1.35, 1.7, 0.95], middle: [0, 1.4, 1.72, 0.95], ring: [-0.03, 1.42, 1.7, 0.95], little: [-0.08, 1.42, 1.6, 0.95] },
  // Something small between the thumb and two fingers
  pinch: { thumb: [0.34, 0.5, -0.5, 0.3, 0.4], index: [0, 0.8, 0.8, 0.42], middle: [0, 0.86, 0.8, 0.42], ring: [0.02, 0.62, 0.7, 0.4], little: [0.04, 0.55, 0.62, 0.35] }
};
POSES.reaching = POSES.reach;
POSES.gripping = POSES.grip;
POSES.knife = POSES.rope = POSES.handle;

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3();

/** side: 1 the left hand, -1 the right one. caps: with the leather finger stalls; upper: with the arm above the elbow */
function createHand(side, { caps = true, upper = false } = {}) {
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
    const way = joints[3].clone().sub(joints[1]).normalize(), to = f ? V(0, -1, 0) : V(0.8, -0.52, 0.1), axis = way.cross(to).normalize();
    rests.push(V(axis.x * 1, axis.y * flip, axis.z * flip));
  });
  const mesh = new THREE.SkinnedMesh(geometryOf(flip, caps), skinMaterial());
  mesh.name = 'Hand';
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.add(hand);
  group.add(mesh);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  let above = null;
  if (upper) {
    above = new THREE.Mesh(upperArm(), skinMaterial());
    above.name = 'UpperArm';
    above.position.z = -FOREARM;
    fore.add(above);
  }

  const now = {};
  for (const name of NAMES) now[name] = [...POSES.open[name]];
  const set = () => {
    NAMES.forEach((name, f) => {
      const v = now[name], axis = rests[f];
      const root = bones[bone(f, 0)], k = f ? 1 : 3;
      if (f) root.quaternion.setFromAxisAngle(axis, v[1]).premultiply(_q.setFromAxisAngle(_p.set(0, 1, 0), v[0] * flip));
      else root.quaternion.setFromEuler(_e.set(v[0], v[1] * flip, v[2] * flip));
      bones[bone(f, 1)].quaternion.setFromAxisAngle(axis, v[f ? 2 : 3]);
      bones[bone(f, 2)].quaternion.setFromAxisAngle(axis, v[f ? 3 : 4]);
    });
  };
  set();
  return {
    group, mesh, bones, side: flip, above,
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
    /** Where the tip of a finger is ('thumb', 'index' ... or 'palm'), in the world */
    at(name, out = new THREE.Vector3()) {
      const f = NAMES.indexOf(name);
      if (f < 0) return mesh.localToWorld(out.set(-0.004 * flip, -0.022, 0.066));
      const [, , a, b] = CHAIN[f].joints;
      return bones[bone(f, 2)].localToWorld(out.set((b.x - a.x) * flip, b.y - a.y, b.z - a.z));
    },
    /** The meshes themselves go with the chapter's group */
    dispose() { mesh.skeleton.dispose(); }
  };
}

let _upper = null;
/** The arm above the elbow, along -z */
function upperArm() {
  if (_upper) return _upper;
  const rows = [[0.02, 0.02], [0.004, 0.0305], [-0.016, 0.0362], [-0.04, 0.0402], [-0.075, 0.0432], [-0.12, 0.0465], [-0.19, 0.049], [-0.26, 0.05], [-0.3, 0.046]], sides = 24, position = [], tone = [], more = [], index = [];
  rows.forEach(([z, r], i) => {
    for (let j = 0; j <= sides; j++) {
      const a = j / sides * Math.PI * 2;
      position.push(Math.cos(a) * r * 0.94, Math.sin(a) * r * 1.04, z);
      tone.push(TONE.back.r, TONE.back.g, TONE.back.b);
      more.push(1, 0, 0, 0);
      if (i && j < sides) { const p = (i - 1) * (sides + 1) + j, q = p + sides + 1; index.push(p, q, p + 1, p + 1, q, q + 1); }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aTone', new THREE.Float32BufferAttribute(tone, 3));
  g.setAttribute('aMore', new THREE.Float32BufferAttribute(more, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  return (_upper = g);
}

/** Both hands in every pose, for tests/studio.html?show=hands */
function demo({ heightAt }) {
  const group = new THREE.Group(), y = heightAt(8, -14) + 1.6, hands = [];
  Object.keys(POSES).filter((n) => !['reaching', 'gripping', 'knife', 'rope'].includes(n)).forEach((name, i) => {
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

export { createHand, POSES, soaked, demo };
