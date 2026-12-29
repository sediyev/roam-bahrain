import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cameraViewMatrix, color, cos, cross, dot, float, fwidth, length, max, min, mix, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, sqrt, step, uniform, varying, vec2, vec3, vec4
} from 'three/tsl';
import { clouds } from './bank.js';
import { skinOf } from './hands.js';
import { HIDE, hideAt, leaned, steepAt } from './hide.js';
import { tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { steady } from './engine/underwater.js';
import { PHONE } from './stage.js';

// The dugong (Dugong dugon), the sea cow of the Gulf, which grazes on the seagrass round Bahrain. Grown it is 2.7 m long: a spindle of a
// body without a fin on its back, the head bent down to a broad flat snout with bristles, small eyes, no ears but a pinhole, two short
// paddles, and a tail like a dolphin's, which beats up and down.
//
// Its shape is one field of distances (as the hands are, see hands.js), and its skin is drawn round that. In its own metres it looks
// along +z, y is up, the middle of the body the origin. All of them are one mesh, and what each one does is in its own numbers:
//
//   const herd = createDugongs(2);
//   herd.put(0, { at, turn (quaternion), size: 1, beat (rad), hard: 0 .. 1, head: rad down, look: rad to the left, flap: [left, right], sweep: [left, right], arch, breath, shut: 0 .. 1 the lids })

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const melt = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
/** The hollow b cut out of a, its edge rounded */
const carve = (a, b, k) => -melt(-a, b, k);

// The trunk from the root of the tail to the back of the head: z, half its width, how far up and down from its middle line, and that
const TRUNK = [[-1.16, 0.006, 0.008, 0.008, 0], [-1.07, 0.03, 0.036, 0.034, 0], [-0.95, 0.047, 0.07, 0.064, 0], [-0.75, 0.08, 0.104, 0.095, 0.004], [-0.5, 0.132, 0.15, 0.145, 0.002], [-0.2, 0.198, 0.2, 0.21, 0],
  [0.1, 0.246, 0.236, 0.258, 0], [0.35, 0.254, 0.242, 0.266, -0.005], [0.55, 0.235, 0.226, 0.25, -0.01], [0.72, 0.198, 0.202, 0.214, -0.014], [0.86, 0.165, 0.178, 0.178, -0.02], [0.98, 0.13, 0.14, 0.13, -0.035], [1.08, 0.06, 0.07, 0.06, -0.05]];
const _t = [0, 0, 0, 0];
function trunkAt(z) {
  let i = 0;
  while (i < TRUNK.length - 2 && z > TRUNK[i + 1][0]) i++;
  // (a curve through the numbers without corners)
  const a = TRUNK[Math.max(0, i - 1)], b = TRUNK[i], c = TRUNK[i + 1], d = TRUNK[Math.min(TRUNK.length - 1, i + 2)], t = clamp((z - b[0]) / (c[0] - b[0])), h = c[0] - b[0];
  for (let k = 0; k < 4; k++) { const m0 = (c[k + 1] - a[k + 1]) / (c[0] - a[0] || 1) * h, m1 = (d[k + 1] - b[k + 1]) / (d[0] - b[0] || 1) * h, t2 = t * t, t3 = t2 * t; _t[k] = (2 * t3 - 3 * t2 + 1) * b[k + 1] + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * c[k + 1] + (t3 - t2) * m1; }
  return _t;
}
function limb(x, y, z, a, b, ra, rb) {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], px = x - a[0], py = y - a[1], pz = z - a[2], t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz));
  return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - lerp(ra, rb, t);
}
/** An egg; tip: rad it is turned about the x axis */
function egg(x, y, z, c, rx, ry, rz, tip = 0) {
  let dx = x - c[0], dy = y - c[1], dz = z - c[2];
  if (tip) { const k = Math.cos(tip), s = Math.sin(tip), w = dy * k - dz * s; dz = dy * s + dz * k; dy = w; }
  dx /= rx; dy /= ry; dz /= rz;
  return (Math.sqrt(dx * dx + dy * dy + dz * dz) - 1) * Math.min(rx, ry, rz);
}

// The paddle: from the shoulder outwards, down and back
const ROOT = V(0.165, -0.17, 0.585), OUT = V(0.74, -0.44, -0.52).normalize(), FORE = V(0, 0, 1).addScaledVector(OUT, -OUT.z).normalize(), FLAT = OUT.clone().cross(FORE), LONG = 0.4;
function paddle(x, y, z) {
  const px = x - ROOT.x, py = y - ROOT.y, pz = z - ROOT.z, s0 = (px * OUT.x + py * OUT.y + pz * OUT.z) / LONG, s = clamp(s0), e = (s0 - s) * LONG;
  const v = px * FORE.x + py * FORE.y + pz * FORE.z + 0.055 * s * s, t = px * FLAT.x + py * FLAT.y + pz * FLAT.z;
  const w = (0.064 + 0.03 * Math.sin(Math.PI * Math.min(1, s * 0.95))) * (s > 0.7 ? Math.sqrt(Math.max(0.02, 1 - ((s - 0.7) / 0.3) ** 2.4)) : 1), th = lerp(0.036, 0.0145, Math.min(1, s * 1.15));
  const d = Math.hypot(Math.max(0, Math.abs(v) - w + th), t) - th; // (a round edge, not a sharp one)
  return e === 0 ? d : Math.hypot(Math.max(0, d), e) - (e > 0 ? 0.004 : 0);
}
/** The tail seen from above: a crescent, its points swept back, a notch in the middle; thin towards them */
const SPAN = 0.46;
function fluke(x, y, z) {
  const q = Math.min(1, x / SPAN), e = Math.max(0, x - SPAN), front = -0.975 - 0.02 * q - 0.31 * q ** 1.6, rear = -1.2 - 0.034 * Math.sin(Math.PI * Math.min(1, q * 1.6)) - 0.125 * q ** 2.2 + 0.03 * Math.exp(-((x / 0.022) ** 2));
  const half = Math.max(0.0055, (front - rear) / 2), th = Math.min(half, lerp(0.026, 0.0062, q ** 0.6));
  const d = Math.hypot(Math.max(0, Math.abs(z - (front + rear) / 2) - half + th), y) - th;
  return e ? Math.hypot(Math.max(0, d), e) : d;
}
const EYE = V(0.143, 0.024, 1.0), NOSE = V(0.033, 0, 0);
let nosed = false;
/** Metres to the skin */
function flesh(X, y, z) {
  const x = Math.abs(X);
  let d = 1;
  if (z < 1.2) {
    const [a, u, l, m] = trunkAt(z), b = y > m ? u : l, k = Math.sqrt((x / a) ** 2 + ((y - m) / b) ** 2);
    d = Math.max((k - 1) * Math.min(a, b), z - 1.07, -1.13 - z);
  }
  if (z < -0.4) {
    d = melt(d, limb(x, y, z, [0, 0.128, -0.45], [0, 0.045, -1.08], 0.012, 0.008), 0.05); // the ridges over and under the root of the tail
    d = melt(d, limb(x, y, z, [0, -0.12, -0.5], [0, -0.042, -1.08], 0.01, 0.008), 0.05);
    if (z < -0.8) d = melt(d, fluke(x, y, z), 0.075);
    return d;
  }
  if (z > 0.55) {
    // The skull, the snout that bends down from it, and the flat disc it ends in
    d = melt(d, egg(x, y, z, [0, -0.02, 0.95], 0.152, 0.158, 0.21, 0.25), 0.1);
    d = melt(d, limb(x, y, z, [0, -0.042, 1.03], [0, -0.096, 1.182], 0.13, 0.103), 0.07);
    // The pad it grazes with: a thick soft rim like a horseshoe, turned down, and two cushions within it with a furrow between them
    d = melt(d, limb(x, y, z, [0, -0.136, 1.256], [0.084, -0.15, 1.212], 0.041, 0.041), 0.05);
    d = melt(d, limb(x, y, z, [0.084, -0.15, 1.212], [0.122, -0.196, 1.118], 0.041, 0.037), 0.045);
    d = melt(d, egg(x, y, z, [0.055, -0.202, 1.196], 0.068, 0.047, 0.08, 0.6), 0.028);
    d = carve(d, limb(x, y, z, [0, -0.285, 1.13], [0, -0.196, 1.306], 0.006, 0.007), 0.04);
    // Cheeks, and the lower jaw behind the pad
    d = melt(d, egg(x, y, z, [0.084, -0.13, 1.045], 0.062, 0.084, 0.092), 0.05);
    d = melt(d, egg(x, y, z, [0, -0.222, 1.03], 0.07, 0.046, 0.08, -0.2), 0.018);
    d = carve(d, limb(x, y, z, [0.02, -0.222, 1.09], [0.135, -0.19, 1.05], 0.006, 0.004), 0.022); // the line of the mouth
    // Thick folds lie one behind the other between the pad and the eye
    const from = Math.hypot(z - 1.225, (y + 0.215) * 0.9), fold = Math.max(0, Math.cos((from - 0.118) * 6.283 / 0.039 + 0.9 * Math.sin(y * 21)));
    d += 0.0085 * fold ** 3 * smooth(0.088, 0.112, from) * smooth(0.262, 0.2, from) * smooth(0.045, 0.1, x) * smooth(0.02, -0.06, y) * smooth(-0.27, -0.2, y);
    // Eyes lie in a low mound with a hollow round them
    d = melt(d, egg(x, y, z, [EYE.x - 0.012, EYE.y, EYE.z], 0.028, 0.035, 0.043), 0.03);
    d = carve(d, egg(x, y, z, [EYE.x + 0.016, EYE.y, EYE.z], 0.016, 0.0145, 0.0205), 0.006);
    // Nostrils on the top of the snout, each with its lid
    if (nosed) d = melt(d, egg(x, y, z, [NOSE.x, NOSE.y - 0.014, NOSE.z - 0.008], 0.021, 0.017, 0.022), 0.022);
    // Folds under the throat and round the neck
    d += 0.0035 * smooth(0.02, -0.1, y) * Math.sin(z * 74 + y * 20) * smooth(0.6, 0.72, z) * smooth(0.98, 0.86, z);
  }
  if (z > 0.1 && z < 0.95) {
    const p = paddle(x, y, z);
    d = melt(d, p, 0.045);
    d = carve(d, limb(x, y, z, [0.2, -0.24, 0.52], [0.215, -0.12, 0.47], 0.006, 0.005), 0.035); // the armpit
  }
  return d;
}

for (NOSE.y = 0.2, NOSE.z = 1.37; flesh(NOSE.x, NOSE.y, NOSE.z) > 0.001;) { NOSE.y -= 0.0008; NOSE.z -= 0.00055; } // (where they lie on the snout)
nosed = true;

const spread = (a, b, step) => Array.from({ length: Math.ceil((b - a) / step) + 1 }, (_, i) => a + i * step);
const TONE = { back: new THREE.Color(0x7b6653), side: new THREE.Color(0xa38c77), belly: new THREE.Color(0xcdb7a2), head: new THREE.Color(0xa48c77), disc: new THREE.Color(0xc4a795), fold: new THREE.Color(0x4d3a2d) };

let _made = null;
function shape() {
  if (_made) return _made;
  const cell = PHONE ? 0.026 : 0.0142, zs = [];
  for (let z = -1.4; z < 1.34;) { zs.push(z); z += z > 0.9 ? cell * 0.62 : z > -0.95 && z < 0.3 ? cell * 1.35 : cell; }
  // (close together across the thin tail, whose height is that of the middle line)
  const ys = [];
  for (let y = -0.5; y < 0.3;) { ys.push(y); y += Math.abs(y) < 0.035 ? cell * 0.5 : cell * 0.95; }
  // (far from the skin nobody asks how far)
  const about = (x, y, z) => {
    const X = Math.abs(x);
    let d = z < 1.2 ? trunkAt(z) && (Math.hypot(X / _t[0], (y - _t[3]) / (y > _t[3] ? _t[1] : _t[2])) - 1) * Math.min(_t[0], _t[1]) : 1;
    if (z > 0.55) d = Math.min(d, egg(X, y, z, [0, -0.09, 1.02], 0.19, 0.22, 0.32));
    const free = z < -0.4 ? (z > -0.8 ? 0.09 : 9) : z > 0.08 && z < 0.95 && X > 0.08 && y < -0.05 ? 9 : 0.09;
    return d > free ? d : d < -0.1 && z < 0.5 && z > -0.8 ? d : flesh(x, y, z);
  };
  const { position, quads } = skinOf(about, spread(-0.5, 0.5, cell), ys, zs), n = position.length / 3, index = [], normal = [], tint = [], pull = [], c = new THREE.Color(), e = 0.0025;
  for (let v = 0; v < n; v++) {
    let x = position[v * 3], y = position[v * 3 + 1], z = position[v * 3 + 2], g, l;
    for (let k = 0; k < 3; k++) {
      const d = flesh(x, y, z);
      g = k < 2 ? [flesh(x + e, y, z) - d, flesh(x, y + e, z) - d, flesh(x, y, z + e) - d] : [flesh(x + e, y, z) - flesh(x - e, y, z), flesh(x, y + e, z) - flesh(x, y - e, z), flesh(x, y, z + e) - flesh(x, y, z - e)];
      l = Math.hypot(...g) || 1;
      if (k === 2) break;
      const s = clamp(d * e / l, -0.006, 0.006) / l;
      x -= g[0] * s; y -= g[1] * s; z -= g[2] * s;
    }
    position[v * 3] = x; position[v * 3 + 1] = y; position[v * 3 + 2] = z;
    const N = g.map((q) => q / l), px = Math.abs(x);
    normal.push(...N);
    // Darker on the back, pale below and about the snout; folds lie in their own shade
    const up = N[1], fin = z > 0.1 && z < 0.95 ? smooth(0.03, 0.0, paddle(px, y, z)) * smooth(0.02, 0.14, ((px - ROOT.x) * OUT.x + (y - ROOT.y) * OUT.y + (z - ROOT.z) * OUT.z)) : 0;
    c.copy(TONE.belly).lerp(TONE.side, smooth(-0.85, -0.1, up)).lerp(TONE.back, smooth(0.15, 0.85, up) * (1 - 0.45 * smooth(0.75, 1.1, z)));
    c.lerp(TONE.head, 0.6 * smooth(0.72, 1.05, z)).lerp(TONE.disc, smooth(-0.13, -0.2, y) * smooth(1.07, 1.16, z) * 0.75).lerp(TONE.back, fin * 0.35);
    const deep = flesh(x + N[0] * 0.03, y + N[1] * 0.03, z + N[2] * 0.03) / 0.03, close = flesh(x + N[0] * 0.009, y + N[1] * 0.009, z + N[2] * 0.009) / 0.009;
    c.lerp(TONE.fold, clamp((1 - deep) * 0.75 + (1 - close) * 0.5, 0, 0.85));
    tint.push(c.r, c.g, c.b, 0);
    // How far each point goes with the paddle, and with the head
    const s = ((px - ROOT.x) * OUT.x + (y - ROOT.y) * OUT.y + (z - ROOT.z) * OUT.z) / LONG, near = z > 0.1 && z < 0.95 ? smooth(0.075, 0.012, paddle(px, y, z)) : 0;
    pull.push(near * smooth(-0.12, 0.3, s) * Math.sign(x), smooth(0.56, 0.98, z));
  }
  for (let i = 0; i < quads.length; i += 4) {
    const [a, b, d, f] = [quads[i], quads[i + 1], quads[i + 2], quads[i + 3]], far = (p, q) => (position[p * 3] - position[q * 3]) ** 2 + (position[p * 3 + 1] - position[q * 3 + 1]) ** 2 + (position[p * 3 + 2] - position[q * 3 + 2]) ** 2;
    if (far(a, d) < far(b, f)) index.push(a, b, d, a, d, f); else index.push(a, b, f, b, d, f);
  }
  const put = (p, m, t, kind, w = [0, 1]) => { position.push(...p); normal.push(...m); tint.push(t.r, t.g, t.b, kind); pull.push(...w); return position.length / 3 - 1; };
  // Eyes: dark balls that look out of their hollows
  const dark = new THREE.Color(0x0b0806);
  for (const side of [1, -1]) {
    const first = position.length / 3, rows = PHONE ? 7 : 10, columns = PHONE ? 12 : 18, r = 0.0185;
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) { const b = i / rows * Math.PI, a = j / columns * Math.PI * 2, m = [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)]; put([side * (EYE.x + 0.0025) + m[0] * r, EYE.y + m[1] * r, EYE.z + m[2] * r], m, dark, 1); }
    for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) { const a = first + i * (columns + 1) + j, b = a + columns + 1; index.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  // Bristles stand in rows across the pad, stiff and pale, longer towards its edge: with them it feels for the grass
  const rand = mulberry32(5), straw = new THREE.Color(0xe2d5bb), root = V(0, -0.15, 1.165), slope = (x, y, z) => V(flesh(x + e, y, z) - flesh(x - e, y, z), flesh(x, y + e, z) - flesh(x, y - e, z), flesh(x, y, z + e) - flesh(x, y, z - e)).normalize();
  for (let row = 0; row < (PHONE ? 5 : 8); row++) {
    const a = lerp(-1.95, -0.5, row / (PHONE ? 4 : 7)), wy = Math.sin(a), wz = Math.cos(a);
    for (let x0 = -0.142; x0 < 0.142; x0 += PHONE ? 0.02 : 0.0095) {
      const x = x0 + (rand() - 0.5) * 0.004, off = (rand() - 0.5) * 0.09;
      let y = root.y + (wy + off * wz) * 0.24, z = root.z + (wz - off * wy) * 0.24, d = 1;
      for (let i = 0; i < 26 && (d = flesh(x, y, z)) > 0.0006; i++) { const k = Math.max(0.0008, d); y -= wy * k; z -= wz * k; }
      if (d > 0.002 || Math.hypot(y - root.y, z - root.z) < 0.03) continue;
      const m = slope(x, y, z), l = (0.009 + 0.012 * rand()) * (1 + 0.8 * smooth(0.05, 0.13, Math.abs(x))), w = 0.00085, s = V(1, 0, 0).cross(m).lengthSq() > 0.1 ? V(m.z, 0, -m.x).normalize() : V(0, 0, 1), way = m.clone().add(V((rand() - 0.5) * 0.5, -0.25, (rand() - 0.5) * 0.4)).normalize();
      const at = V(x, y, z), mid = at.clone().addScaledVector(m, l * 0.5), top = at.clone().addScaledVector(way, l).add(V(0, -l * 0.12, 0)), ids = [];
      for (const [q, k] of [[at, w], [mid, w * 0.8]]) for (const h of [1, -1]) ids.push(put(q.clone().addScaledVector(s, h * k).toArray(), m.toArray(), straw, 2));
      ids.push(put(top.toArray(), m.toArray(), straw, 2));
      index.push(ids[0], ids[1], ids[2], ids[1], ids[3], ids[2], ids[2], ids[3], ids[4]);
    }
  }
  // Remoras, which let themselves be carried: one under her side, one on her back. (kind 3; the calf has none)
  const gray = new THREE.Color(0x6e6a5e), band = new THREE.Color(0x1d1c1a), pale = new THREE.Color(0xc9c4b2);
  for (let [px, py, pz, long] of [[0.2, -0.24, 0.02, 0.3], [-0.16, 0.3, 0.05, 0.22]]) {
    while (flesh(px, py, pz) > 0.001) { px *= 0.995; py *= 0.995; }
    const first = position.length / 3, rows = 9, columns = PHONE ? 6 : 10, out = V(px, py, 0).normalize(), sideways = V(-out.y, out.x, 0);
    for (let i = 0; i <= rows; i++) {
      const t = i / rows, thick = long * 0.055 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.86)) ** 0.7 * (t > 0.86 ? 0.25 : 1), high = t > 0.8 ? long * lerp(0.03, 0.1, (t - 0.8) / 0.2) : thick;
      for (let j = 0; j <= columns; j++) {
        const a = j / columns * Math.PI * 2, c = Math.cos(a), q = Math.sin(a), n = sideways.clone().multiplyScalar(c).addScaledVector(out, q);
        put([px + sideways.x * c * high + out.x * (q * thick + thick * 0.8), py + sideways.y * c * high + out.y * (q * thick + thick * 0.8), pz + long * (0.5 - t)], n.toArray(), Math.abs(c) < 0.32 ? band : Math.abs(c) < 0.55 ? pale : gray, 3, [0, 0]);
      }
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) { const a = first + i * (columns + 1) + j, b = a + columns + 1; index.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  return (_made = { position, normal, tint, pull, index });
}

/** v turned by a about the axis with the sine and cosine given: x and y axes only, which is all it needs */
const aboutX = (v, a) => { const c = cos(a), s = sin(a); return vec3(v.x, v.y.mul(c).sub(v.z.mul(s)), v.y.mul(s).add(v.z.mul(c))); };
const aboutY = (v, a) => { const c = cos(a), s = sin(a); return vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s))); };
const aboutZ = (v, a) => { const c = cos(a), s = sin(a); return vec3(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)), v.z); };
const byQ = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));

const wetness = uniform(0); // 1 out of the water: a skin that shines

function hideMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: THREE.DoubleSide });
  mat.name = 'Dugong';
  const at = attribute('aAt', 'vec4'), turn = attribute('aTurn', 'vec4'), beat = attribute('aBeat', 'vec4'), fin = attribute('aFin', 'vec4'), more = attribute('aMore', 'vec4'), pull = attribute('aPull', 'vec2'), tint = attribute('aTint', 'vec4');
  /** Bends a point, or a direction (point: 0), the way the body is bent */
  const bent = (from, point) => {
    const v = vec3(from).toVar(), g = positionGeometry;
    // The paddles: up and down about the length of the body, fore and aft about its width
    const w = abs(pull.x), side = pull.x.sign(), left = step(0, pull.x), flap = mix(fin.y, fin.x, left).mul(w).mul(side), sweep = mix(fin.w, fin.z, left).mul(w), root = vec3(float(ROOT.x).mul(side), ROOT.y, ROOT.z).mul(point);
    v.assign(aboutY(aboutZ(v.sub(root), flap), sweep.mul(side)).add(root));
    // The head on its short neck
    const neck = vec3(0, -0.03, 0.72).mul(point);
    v.assign(aboutX(aboutY(v.sub(neck), beat.w.mul(pull.y)), beat.z.mul(pull.y)).add(neck));
    // The wave that runs down the back into the tail; arch: bent up (less than 0) or down as a whole
    const u = max(float(0.45).sub(g.z), 0).div(1.75).toVar(), a = beat.x.sub(u.mul(2.3)), f = u.mul(u);
    // (the points of the tail are soft: they hang behind its beat, and droop when it is lifted out of the water)
    const tip = min(abs(g.x).div(SPAN), 1).mul(smoothstep(-0.98, -1.08, g.z)).toVar(), soft = cos(a).mul(beat.y).mul(-0.16).add(more.x.mul(-0.1)).add(0.035);
    v.assign(point ? v.add(vec3(0, tip.mul(tip).mul(soft), 0)) : normalize(v.sub(vec3(tip.mul(soft).mul(2 / SPAN).mul(g.x.sign()).mul(v.y), 0, 0))));
    const high = f.mul(sin(a)).mul(beat.y).mul(0.3).add(f.mul(more.x).mul(0.5)), slope = u.mul(2).mul(sin(a)).sub(f.mul(2.3).mul(cos(a))).mul(beat.y).mul(0.3).add(u.mul(more.x)).div(-1.75);
    const c = sqrt(slope.mul(slope).add(1)).reciprocal(), s = slope.mul(c);
    if (point) return vec3(v.x, high.add(v.y.mul(c)), v.z.sub(v.y.mul(s)));
    return vec3(v.x, v.y.mul(c).add(v.z.mul(s)), v.z.mul(c).sub(v.y.mul(s)));
  };
  mat.positionNode = Fn(() => byQ(turn, bent(positionGeometry, 1).mul(at.w).mul(step(2.5, tint.w).mul(step(1.5, more.w)).oneMinus())).add(at.xyz))();
  const N = varying(Fn(() => byQ(turn, bent(attribute('normal', 'vec3'), 0)))()), G = varying(positionGeometry), paint = varying(tint), own = varying(more), flat = varying(attribute('normal', 'vec3'));
  const eyes = smoothstep(0.5, 0.9, paint.w).mul(smoothstep(1.5, 1.1, paint.w)).toVar('dugongEye');
  // Laid on from the side and from above (slanted, so that nothing is drawn out long over the snout), and once more, turned and closer, for near by
  const seed = own.w.mul(7.3), sideOn = vec2(G.z.sub(abs(G.x).mul(0.9)), G.y).add(seed).toVar(), topOn = vec2(G.z.sub(G.y.mul(0.8)), G.x.mul(1.1)).add(seed.mul(1.7)).toVar(), onTop = smoothstep(0.35, 0.65, abs(normalize(flat).y)).toVar();
  const closer = (p) => vec2(p.x.mul(0.8).sub(p.y.mul(0.6)), p.x.mul(0.6).add(p.y.mul(0.8))).mul(2.9).toVar(), looks = [[sideOn, onTop.oneMinus(), 1.0]];
  looks.push([topOn, onTop, 1.0]);
  if (!PHONE) looks.push([closer(sideOn), onTop.oneMinus(), 0.55], [closer(topOn), onTop, 0.55]);
  const seen = looks.map(([p, w, much]) => { const l = hideAt(HIDE.sea, p).toVar(); return { l, w, much, steep: steepAt(l, p, much) }; }), hairless = step(paint.w, 0.4);
  const hide = Fn(() => {
    const p = G.toVar(), x = abs(p.x), n = normalize(flat).toVar(), px = fwidth(p.z).add(fwidth(p.y)).add(fwidth(p.x)).toVar();
    const both = (k, f = clouds) => mix(f(sideOn.mul(k)), f(topOn.mul(k)), onTop), cloud = both(vec2(2.1, 2.9)).toVar(), blot = both(vec2(7.0, 9.0)).toVar(), grain = seen.reduce((sum, { l, w }, i) => sum.add(l.wz.mul(w).mul(i < 2 ? (PHONE ? 1 : 0.6) : 0.4)), vec2(0)).toVar(); // (tone, height)
    const near = smoothstep(0.012, 0.002, px).toVar(), mid = smoothstep(0.04, 0.01, px).toVar();
    // Deeper folds at the throat and where the paddles begin; round the eye they run like rays and rings
    const ridge = (v, k) => smoothstep(k, 0, abs(v.sub(0.5))), rings = ridge(both(vec2(23.0, 1.9), tableNoise).x.add(blot.x.sub(0.5).mul(0.35)), 0.05).toVar();
    const throat = smoothstep(0.03, -0.14, p.y).mul(smoothstep(0.45, 0.62, p.z)).mul(smoothstep(1.02, 0.9, p.z)).add(smoothstep(-0.05, -0.2, p.y).mul(smoothstep(0.75, 0.3, p.z)).mul(0.45)).toVar(), folds = rings.mul(throat).mul(mid).mul(0.7).toVar();
    const ex = p.z.sub(EYE.z), ey = p.y.sub(EYE.y), ed = length(vec2(ex, ey.mul(1.3))).toVar(), ring = smoothstep(0.2, 1, sin(ed.mul(330).add(blot.x.mul(9)).add(ex.mul(60)))).mul(smoothstep(0.06, 0.03, ed)).mul(smoothstep(0.019, 0.025, ed)).mul(smoothstep(0.02, -0.02, ex.sub(ey.mul(0.6))).mul(0.8).add(0.2)).mul(step(0.05, x)).mul(near).toVar();
    folds.assign(max(folds, ring.mul(0.6)));
    const c = vec3(paint.xyz).toVar();
    // Weed grows on the back in clouds, pale spots stand on the sides, the light parts are worn
    c.assign(mix(c, c.mul(color(0xa08a5e)).mul(1.35), smoothstep(0.4, 0.62, cloud.x.mul(0.6).add(blot.z.mul(0.4))).mul(smoothstep(-0.1, 0.7, n.y)).mul(0.6)));
    c.mulAssign(cloud.y.sub(0.5).mul(0.5).add(blot.x.sub(0.5).mul(0.6)).add(grain.x.sub(0.5).mul(1.5)).add(grain.y.sub(0.5).mul(0.5)).add(1));
    c.assign(mix(c, color(0xc9bba6), smoothstep(0.5, 0.8, blot.w.mul(0.65).add(cloud.z.mul(0.3))).mul(0.42)));
    c.assign(mix(c, color(0xe2d8c8), smoothstep(0.74, 0.9, grain.x).mul(0.55).mul(mid)));
    c.assign(mix(c, c.mul(0.5), folds.mul(0.8)));
    // The pinhole of the ear, and the lids of the nostrils: closed they are two crescents; when it breathes they stand open
    const ear = smoothstep(0.0045, 0.0025, length(p.yz.sub(vec2(0.02, 0.845)))).mul(step(0.05, x));
    const nx = x.sub(NOSE.x), nz = p.z.sub(NOSE.z).add(p.y.sub(NOSE.y).mul(-0.75)).mul(0.8), nd = length(vec2(nx, nz)).toVar(), crescent = smoothstep(0.0062, 0.0015, abs(nd.sub(0.0145))).mul(smoothstep(-0.005, 0.005, nz.negate())), open = smoothstep(0.0145, 0.0115, nd);
    const nose = max(crescent, open.mul(own.z)).mul(step(NOSE.z - 0.05, p.z)).mul(step(NOSE.y - 0.05, p.y));
    c.assign(mix(c, color(0x120d0a), max(ear, nose).mul(0.9)));
    return vec4(max(c, vec3(0.01)), folds.mul(-0.002).mul(near.mul(0.7).add(0.3)));
  })().toVar();
  const hair = step(1.5, paint.w);
  // In the dark of the eye the bright surface overhead stands as a small window. Lids leave only a slit of it free; own.y: how far they are closed
  const ball = Fn(() => {
    const way = normalize(positionWorld.sub(cameraPosition)).toVar(), m = normalize(N).toVar(), r = way.sub(m.mul(dot(way, m).mul(2))).toVar(), high = G.y.sub(EYE.y).div(0.0185).toVar();
    const dark = mix(vec3(0.012, 0.009, 0.007), vec3(0.055, 0.032, 0.018), smoothstep(0.35, 0.9, dot(way.negate(), m)).mul(0.6)).add(vec3(0.75, 0.9, 0.9).mul(smoothstep(0.72, 0.86, r.y))).add(vec3(0.05, 0.12, 0.12).mul(smoothstep(-0.1, 0.7, r.y)));
    const upper = high.sub(mix(0.5, -0.42, own.y)).toVar(), lower = float(-0.52).sub(high), lid = smoothstep(-0.05, 0.05, max(upper, lower)), wrinkle = sin(high.mul(17)).mul(0.12).add(0.95), edge = smoothstep(0.32, 0.0, max(upper, lower)).mul(0.5).oneMinus();
    return vec4(mix(dark, color(0x6d5a49).mul(wrinkle).mul(edge), lid), lid);
  })().toVar();
  mat.colorNode = Fn(() => { steady.assign(max(max(smoothstep(0.8, 0.1, abs(normalize(N).y)), smoothstep(0.8, 1.05, G.z)).mul(0.66), 0.25)); return mix(mix(mix(hide.xyz, hide.xyz.mul(0.09).add(dot(hide.xyz, vec3(0.3, 0.6, 0.1)).mul(0.05)), wetness), ball.xyz, eyes), paint.xyz, hair); })(); // (wet hide in the air is dark)
  const across = [0, 1].map((i) => seen.reduce((sum, { w, steep }) => sum.add(steep[i].mul(w)), i ? hide.w.dFdy() : hide.w.dFdx()).mul(hairless));
  mat.normalNode = leaned(across[0], across[1], cameraViewMatrix.transformDirection(normalize(N)), 0.8);
  mat.roughnessNode = mix(mix(mix(float(0.66), float(0.2), wetness), 0.8, hair), mix(float(0.08), 0.5, ball.w), eyes);
  // (out of the water its outline burns: the low sun in the film of water that runs over the edge)
  mat.emissiveNode = vec3(1.5, 1.15, 0.72).mul(pow(float(1).sub(abs(dot(normalize(N), normalize(cameraPosition.sub(positionWorld))))), 3.5)).mul(wetness).mul(0.42);
  return mat;
}

/** max of them at most; put(i, how it is) says what one does. Those that have not been put anywhere are not drawn */
function createDugongs(max = 2) {
  const { position, normal, tint, pull, index } = shape(), g = new THREE.InstancedBufferGeometry(), own = {};
  for (const [name, data, n] of [['position', position, 3], ['normal', normal, 3], ['aTint', tint, 4], ['aPull', pull, 2]]) g.setAttribute(name, new THREE.Float32BufferAttribute(data, n));
  g.setIndex(index);
  // (woven into one buffer: a mesh may have eight at most)
  const woven = new THREE.InstancedInterleavedBuffer(new Float32Array(max * 20), 20);
  woven.setUsage(THREE.DynamicDrawUsage);
  ['aAt', 'aTurn', 'aBeat', 'aFin', 'aMore'].forEach((name, i) => g.setAttribute(name, own[name] = new THREE.InterleavedBufferAttribute(woven, 4, i * 4)));
  g.instanceCount = max;
  const mesh = new THREE.Mesh(g, hideMaterial());
  mesh.name = 'Dugongs';
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  const e = new THREE.Vector3();
  return {
    mesh, wetness,
    put(i, { at, turn, size = 1, beat = 0, hard = 0.3, head = 0, look = 0, flap = [0, 0], sweep = [0, 0], arch = 0, breath = 0, shut = 0 }) {
      own.aAt.setXYZW(i, at.x, at.y, at.z, size);
      own.aTurn.setXYZW(i, turn.x, turn.y, turn.z, turn.w);
      own.aBeat.setXYZW(i, beat, hard, head, look);
      own.aFin.setXYZW(i, flap[0], flap[1], sweep[0], sweep[1]);
      own.aMore.setXYZW(i, arch, shut, breath, i + 1);
      woven.needsUpdate = true;
    },
    /** Where its snout touches the ground, by its place, turn and size (as put) */
    snout: ({ at, turn, size = 1, head = 0 }, out) => {
      e.set(0, -0.2, 0.5);
      out.set(0, e.y * Math.cos(head) - e.z * Math.sin(head) - 0.03, e.y * Math.sin(head) + e.z * Math.cos(head) + 0.72);
      return out.multiplyScalar(size).applyQuaternion(turn).add(at);
    },
    /** A point of the tail, k: -1 .. 1 across it, back: 0 its front edge .. 1 its hind one; bent as the shader bends it */
    tail: ({ at, turn, size = 1, beat = 0, hard = 0.3, arch = 0 }, k, back, out) => {
      const q = Math.abs(k), z = lerp(-0.98 - 0.33 * q ** 1.6, -1.2 - 0.12 * q ** 2.2, back), u = (0.45 - z) / 1.75, a = beat - u * 2.3, f = u * u, s = (u * 2 * Math.sin(a) - f * 2.3 * Math.cos(a)) * hard * 0.3 + u * arch, slope = s / -1.75, c = 1 / Math.sqrt(slope * slope + 1), y = q * q * (Math.cos(a) * hard * -0.16 - arch * 0.1 + 0.035);
      return out.set(k * SPAN, f * Math.sin(a) * hard * 0.3 + f * arch * 0.5 + y * c, z - y * slope * c).multiplyScalar(size).applyQuaternion(turn).add(at);
    },
    eye: ({ at, turn, size = 1, head = 0 }, side, out) => {
      const y = EYE.y + 0.03, z = EYE.z - 0.72;
      return out.set(EYE.x * side, y * Math.cos(head) - z * Math.sin(head) - 0.03, y * Math.sin(head) + z * Math.cos(head) + 0.72).multiplyScalar(size).applyQuaternion(turn).add(at);
    }
  };
}

export { createDugongs, wetness };
