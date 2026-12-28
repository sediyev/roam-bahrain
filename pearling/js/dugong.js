import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cameraViewMatrix, color, cos, cross, dot, float, floor, fwidth, length, max, min, mix, normalize, positionGeometry, positionWorld, sin, smoothstep, sqrt, step, uniform, varying, vec2, vec3, vec4
} from 'three/tsl';
import { clouds, relief } from './bank.js';
import { skinOf } from './hands.js';
import { tableCell, tableNoise } from './engine/shading.js';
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
//   herd.put(0, { at, turn (quaternion), size: 1, beat (rad), hard: 0 .. 1, head: rad down, look: rad to the left, flap: [left, right], sweep: [left, right], arch, breath })

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const melt = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
/** The hollow b cut out of a, its edge rounded */
const carve = (a, b, k) => -melt(-a, b, k);

// The trunk from the root of the tail to the back of the head: z, half its width, how far up and down from its middle line, and that
const TRUNK = [[-1.24, 0.008, 0.01, 0.01, 0], [-1.12, 0.028, 0.036, 0.034, 0], [-0.95, 0.047, 0.07, 0.064, 0], [-0.75, 0.08, 0.104, 0.095, 0.004], [-0.5, 0.132, 0.15, 0.145, 0.002], [-0.2, 0.198, 0.2, 0.21, 0],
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
/** The tail seen from above: two points swept back, hollow between them */
function fluke(x, y, z) {
  const q = Math.min(1, x / 0.43), e = Math.max(0, x - 0.43), front = -0.975 - 0.3 * q ** 1.2, rear = -1.225 - 0.105 * Math.sin(Math.PI * Math.min(1, q * 1.02) ** 0.62) - 0.055 * q * q + 0.028 * Math.exp(-((x / 0.028) ** 2));
  const half = Math.max(0.011, (front - rear) / 2), th = lerp(0.03, 0.0085, q ** 0.8);
  const d = (Math.sqrt(((z - (front + rear) / 2) / half) ** 2 + (y / th) ** 2) - 1) * Math.min(half, th);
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
    d = Math.max((k - 1) * Math.min(a, b), z - 1.07);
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
    d = melt(d, limb(x, y, z, [0, -0.046, 1.03], [0, -0.122, 1.172], 0.13, 0.094), 0.07);
    d = melt(d, egg(x, y, z, [0, -0.187, 1.182], 0.15, 0.058, 0.118, 0.5), 0.05);
    d = melt(d, egg(x, y, z, [0.066, -0.205, 1.19], 0.074, 0.036, 0.088, 0.55), 0.03); // two lobes with a furrow between them
    d = carve(d, limb(x, y, z, [0, -0.262, 1.13], [0, -0.2, 1.31], 0.004, 0.006), 0.03);
    // Cheeks, and the lower jaw behind the disc
    d = melt(d, egg(x, y, z, [0.082, -0.14, 1.045], 0.058, 0.078, 0.09), 0.05);
    d = melt(d, egg(x, y, z, [0, -0.222, 1.03], 0.07, 0.046, 0.08, -0.2), 0.018);
    d = carve(d, limb(x, y, z, [0.02, -0.215, 1.09], [0.135, -0.17, 1.05], 0.006, 0.004), 0.022); // the line of the mouth
    d = carve(d, limb(x, y, z, [0.105, -0.2, 1.01], [0.15, -0.115, 1.03], 0.002, 0.004), 0.018); // the fold that goes up from its corner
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

for (NOSE.y = 0.2, NOSE.z = 1.36; flesh(NOSE.x, NOSE.y, NOSE.z) > 0.001;) { NOSE.y -= 0.0008; NOSE.z -= 0.00055; } // (where they lie on the snout)
nosed = true;

const spread = (a, b, step) => Array.from({ length: Math.ceil((b - a) / step) + 1 }, (_, i) => a + i * step);
const TONE = { back: new THREE.Color(0x836a52), side: new THREE.Color(0xae9176), belly: new THREE.Color(0xcbb097), head: new THREE.Color(0xb2957a), disc: new THREE.Color(0xc7a48e), fold: new THREE.Color(0x4d3a2d) };

let _made = null;
function shape() {
  if (_made) return _made;
  const cell = PHONE ? 0.026 : 0.0165, zs = [];
  for (let z = -1.4; z < 1.34;) { zs.push(z); z += z > 0.9 ? cell * 0.62 : z > -0.95 && z < 0.3 ? cell * 1.35 : cell; }
  // (close together across the thin tail, whose height is that of the middle line)
  const ys = [];
  for (let y = -0.5; y < 0.3;) { ys.push(y); y += Math.abs(y) < 0.035 ? cell * 0.5 : cell * 0.95; }
  const { position, quads } = skinOf(flesh, spread(-0.5, 0.5, cell), ys, zs), n = position.length / 3, index = [], normal = [], tint = [], pull = [], c = new THREE.Color(), e = 0.0025;
  for (let v = 0; v < n; v++) {
    let x = position[v * 3], y = position[v * 3 + 1], z = position[v * 3 + 2], g, l;
    for (let k = 0; k < 4; k++) {
      const d = flesh(x, y, z);
      g = [flesh(x + e, y, z) - flesh(x - e, y, z), flesh(x, y + e, z) - flesh(x, y - e, z), flesh(x, y, z + e) - flesh(x, y, z - e)];
      l = Math.hypot(...g) || 1;
      if (k === 3) break;
      const s = clamp(d * 2 * e / l, -0.005, 0.005) / l;
      x -= g[0] * s; y -= g[1] * s; z -= g[2] * s;
    }
    position[v * 3] = x; position[v * 3 + 1] = y; position[v * 3 + 2] = z;
    const N = g.map((q) => q / l), px = Math.abs(x);
    normal.push(...N);
    // Darker on the back, pale below and about the snout; folds lie in their own shade
    const up = N[1], fin = z > 0.1 && z < 0.95 ? smooth(0.03, 0.0, paddle(px, y, z)) * smooth(0.02, 0.14, ((px - ROOT.x) * OUT.x + (y - ROOT.y) * OUT.y + (z - ROOT.z) * OUT.z)) : 0;
    c.copy(TONE.belly).lerp(TONE.side, smooth(-0.85, -0.1, up)).lerp(TONE.back, smooth(0.15, 0.85, up) * (1 - 0.45 * smooth(0.75, 1.1, z)));
    c.lerp(TONE.head, 0.6 * smooth(0.72, 1.05, z)).lerp(TONE.disc, smooth(-0.1, -0.17, y) * smooth(1.07, 1.16, z) * 0.7).lerp(TONE.back, fin * 0.35);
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
  // Bristles on the disc and round the mouth, with which it feels for the grass
  const rand = mulberry32(5), straw = new THREE.Color(0xd8c7a4);
  for (let k = 0; k < (PHONE ? 60 : 150); k++) {
    let x = (rand() - 0.5) * 0.26, z = 1.08 + rand() * 0.2, y = -0.3;
    for (let i = 0; i < 14 && flesh(x, y, z) > 0.0005; i++) y += Math.max(0.0008, flesh(x, y, z));
    if (flesh(x, y, z) > 0.002) continue;
    const m = V(flesh(x + e, y, z) - flesh(x - e, y, z), flesh(x, y + e, z) - flesh(x, y - e, z), flesh(x, y, z + e) - flesh(x, y, z - e)).normalize(), a = rand() * 6.28, l = 0.012 + rand() * 0.02, w = 0.0008;
    const s = V(Math.cos(a), 0, Math.sin(a)), t = m.clone().multiplyScalar(l).add(V((rand() - 0.5) * 0.01, 0, (rand() - 0.5) * 0.01)), at = [x, y, z];
    const ids = [s, s.clone().negate()].map((q) => put([at[0] + q.x * w, at[1], at[2] + q.z * w], m.toArray(), straw, 2)), top = put([at[0] + t.x, at[1] + t.y, at[2] + t.z], m.toArray(), straw, 2);
    index.push(ids[0], ids[1], top, ids[1], ids[0], top);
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
    const high = f.mul(sin(a)).mul(beat.y).mul(0.3).add(f.mul(more.x).mul(0.5)), slope = u.mul(2).mul(sin(a)).sub(f.mul(2.3).mul(cos(a))).mul(beat.y).mul(0.3).add(u.mul(more.x)).div(-1.75);
    const c = sqrt(slope.mul(slope).add(1)).reciprocal(), s = slope.mul(c);
    if (point) return vec3(v.x, high.add(v.y.mul(c)), v.z.sub(v.y.mul(s)));
    return vec3(v.x, v.y.mul(c).add(v.z.mul(s)), v.z.mul(c).sub(v.y.mul(s)));
  };
  mat.positionNode = Fn(() => byQ(turn, bent(positionGeometry, 1).mul(at.w)).add(at.xyz))();
  const N = varying(Fn(() => byQ(turn, bent(attribute('normal', 'vec3'), 0)))()), G = varying(positionGeometry), paint = varying(tint), own = varying(more), flat = varying(attribute('normal', 'vec3'));
  const eyes = smoothstep(0.5, 0.9, paint.w).mul(smoothstep(1.5, 1.1, paint.w)).toVar('dugongEye');
  const hide = Fn(() => {
    const p = G.toVar(), x = abs(p.x), n = normalize(flat).toVar(), seed = own.w.mul(7.3), side = smoothstep(0.35, 0.65, abs(n.y)).toVar();
    // Laid on from the side and from above
    const q = vec2(p.z.sub(x.mul(0.9)), p.y).add(seed), r = vec2(p.z.sub(p.y.mul(0.8)), p.x.mul(1.1)).add(seed.mul(1.7)) /* (slanted, so that nothing is drawn out long over the snout) */, px = fwidth(p.z).add(fwidth(p.y)).add(fwidth(p.x)).toVar();
    const both = (k, f = clouds) => mix(f(q.mul(k)), f(r.mul(k)), side);
    const cloud = both(vec2(2.1, 2.9)).toVar(), blot = both(vec2(7.0, 9.0)).toVar(), grain = both(vec2(41.0, 47.0)).toVar(), fine = both(vec2(130.0, 141.0), tableNoise).toVar();
    const near = smoothstep(0.012, 0.002, px).toVar(), mid = smoothstep(0.04, 0.01, px).toVar();
    // Fine folds, most of them round the body; deep at the throat and where the paddles begin
    const ridge = (v, k) => smoothstep(k, 0, abs(v.sub(0.5))), bow = blot.xy.sub(0.5).toVar();
    const rings = ridge(both(vec2(23.0, 1.9), tableNoise).x.add(bow.x.mul(0.35)), 0.05).mul(0.65).add(ridge(both(vec2(47.0, 4.5), tableNoise).y.add(bow.y.mul(0.35)), 0.07).mul(0.5)).toVar();
    const throat = smoothstep(0.03, -0.14, p.y).mul(smoothstep(0.45, 0.62, p.z)).mul(smoothstep(1.06, 0.92, p.z)).add(smoothstep(-0.05, -0.2, p.y).mul(smoothstep(0.75, 0.3, p.z)).mul(0.45)).toVar();
    const folds = rings.mul(throat.mul(0.9).add(0.12)).mul(mid).toVar();
    // Round the eye they run like rays
    const ex = p.z.sub(EYE.z), ey = p.y.sub(EYE.y), ed = length(vec2(ex, ey.mul(1.25))).toVar(), ring = smoothstep(0.011, 0.0, abs(sin(ed.mul(260)).mul(0.012))).mul(smoothstep(0.052, 0.03, ed)).mul(smoothstep(0.012, 0.02, ed)).mul(step(0.05, x)).mul(near).toVar();
    folds.assign(max(folds, ring.mul(0.7)));
    // Scars of other dugongs' tusks: long pale scratches in pairs; pits with a hair in each
    const cell = vec2(p.z, p.y.add(p.x.mul(0.4))).add(seed).mul(3.4).toVar(), id = floor(cell), luck = tableCell(id).toVar(), at2 = cell.sub(id).sub(0.5).sub(luck.xy.sub(0.5).mul(0.4)).toVar(), way = luck.z.mul(3.1).add(0.4), across = at2.x.mul(sin(way)).sub(at2.y.mul(cos(way))).toVar(), on = at2.x.mul(cos(way)).add(at2.y.mul(sin(way)));
    const pair = min(abs(across.add(on.mul(on).mul(0.35))), abs(across.add(on.mul(on).mul(0.35)).sub(0.045))), scar = smoothstep(0.011, 0.003, pair).mul(smoothstep(0.3, 0.15, abs(on))).mul(step(0.62, luck.w)).mul(mid).mul(blot.y.mul(0.8).add(0.3)).toVar();
    const pits = smoothstep(0.78, 0.9, fine.x.mul(0.35).add(grain.y.mul(0.65))).mul(near).toVar();
    const c = vec3(paint.xyz).toVar();
    // Weed grows on the back in clouds, the light parts are worn
    c.assign(mix(c, c.mul(color(0xa08a5e)).mul(1.35), smoothstep(0.4, 0.62, cloud.x.mul(0.6).add(blot.z.mul(0.4))).mul(smoothstep(-0.1, 0.7, n.y)).mul(0.75)));
    c.mulAssign(cloud.y.sub(0.5).mul(0.5).add(blot.x.sub(0.5).mul(0.6)).add(grain.x.sub(0.5).mul(0.55).mul(mid)).add(fine.x.sub(0.5).mul(0.3).mul(near)).add(1));
    c.assign(mix(c, color(0xc6b7a2), smoothstep(0.5, 0.78, blot.w.mul(0.6).add(cloud.z.mul(0.25)).add(grain.z.mul(0.15))).mul(0.5)));
    c.assign(mix(c, c.mul(0.5), folds.mul(0.62)));
    c.assign(mix(c, color(0xd9ccba), scar.mul(0.65)));
    c.mulAssign(float(1).sub(pits.mul(0.4)));
    // The pinhole of the ear, the lids of the nostrils: closed they are two crescents; when it breathes they stand open
    const ear = smoothstep(0.0045, 0.0025, length(p.yz.sub(vec2(0.02, 0.845)))).mul(step(0.05, x));
    const nx = x.sub(NOSE.x), nz = p.z.sub(NOSE.z).add(p.y.sub(NOSE.y).mul(-0.75)).mul(0.8), nd = length(vec2(nx, nz)).toVar(), crescent = smoothstep(0.0035, 0.0012, abs(nd.sub(0.0145))).mul(smoothstep(-0.004, 0.004, nz.negate())), open = smoothstep(0.0145, 0.0115, nd);
    const nose = max(crescent, open.mul(own.z)).mul(step(1.17, p.z)).mul(step(-0.075, p.y));
    c.assign(mix(c, color(0x120d0a), max(ear, nose).mul(0.9)));
    const high = folds.mul(-0.0024).add(grain.x.mul(0.0026)).add(fine.y.mul(0.0009)).sub(pits.mul(0.0012)).add(blot.x.mul(0.004)).add(scar.mul(0.0006)).sub(nose.mul(0.004)).mul(smoothstep(0.02, 0.003, px).mul(0.85).add(0.15));
    return vec4(c, high);
  })().toVar();
  const hair = step(1.5, paint.w);
  // In the dark of the eye the bright surface overhead stands as a small window
  const ball = Fn(() => {
    const way = normalize(positionWorld.sub(cameraPosition)).toVar(), m = normalize(N).toVar(), r = way.sub(m.mul(dot(way, m).mul(2))).toVar();
    return mix(vec3(0.012, 0.009, 0.007), vec3(0.055, 0.032, 0.018), smoothstep(0.35, 0.9, dot(way.negate(), m)).mul(0.6)).add(vec3(0.75, 0.9, 0.9).mul(smoothstep(0.72, 0.86, r.y))).add(vec3(0.05, 0.12, 0.12).mul(smoothstep(-0.1, 0.7, r.y)));
  })();
  mat.colorNode = Fn(() => { steady.assign(max(smoothstep(0.8, 0.1, abs(normalize(N).y)), smoothstep(0.8, 1.05, G.z)).mul(0.62)); return mix(mix(mix(hide.xyz, hide.xyz.mul(0.28).add(dot(hide.xyz, vec3(0.3, 0.6, 0.1)).mul(0.17)), wetness), ball, eyes), paint.xyz, hair); })(); // (wet hide in the air is dark)
  mat.normalNode = relief(hide.w.mul(step(paint.w, 0.4)), 0.7, cameraViewMatrix.transformDirection(normalize(N)));
  mat.roughnessNode = mix(mix(float(0.66), float(0.34), wetness), float(0.08), eyes);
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
    put(i, { at, turn, size = 1, beat = 0, hard = 0.3, head = 0, look = 0, flap = [0, 0], sweep = [0, 0], arch = 0, breath = 0 }) {
      own.aAt.setXYZW(i, at.x, at.y, at.z, size);
      own.aTurn.setXYZW(i, turn.x, turn.y, turn.z, turn.w);
      own.aBeat.setXYZW(i, beat, hard, head, look);
      own.aFin.setXYZW(i, flap[0], flap[1], sweep[0], sweep[1]);
      own.aMore.setXYZW(i, arch, 0, breath, i + 1);
      woven.needsUpdate = true;
    },
    /** Where its snout touches the ground, by its place, turn and size (as put) */
    snout: ({ at, turn, size = 1, head = 0 }, out) => {
      e.set(0, -0.2, 0.5);
      out.set(0, e.y * Math.cos(head) - e.z * Math.sin(head) - 0.03, e.y * Math.sin(head) + e.z * Math.cos(head) + 0.72);
      return out.multiplyScalar(size).applyQuaternion(turn).add(at);
    },
    eye: ({ at, turn, size = 1, head = 0 }, side, out) => {
      const y = EYE.y + 0.03, z = EYE.z - 0.72;
      return out.set(EYE.x * side, y * Math.cos(head) - z * Math.sin(head) - 0.03, y * Math.sin(head) + z * Math.cos(head) + 0.72).multiplyScalar(size).applyQuaternion(turn).add(at);
    }
  };
}

export { createDugongs, wetness };
