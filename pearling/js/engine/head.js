import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, abs, sign, sin, cos, dot, length, max, min, clamp, mix, step, smoothstep, exp, asin, floor, normalize, sqrt
} from 'three/tsl';
import { mulberry32 } from './random.js';

// A head that is anybody: modelled once as a distance field (skull, jaw, brow, nose, lips, lids over the eyeballs), cut into rows
// and columns that run along the lids and the lips, so that the eyes can blink and the mouth can open. What makes one face differ from the
// next (FACE_KEYS), and what it feels, are soft pushes of a few places, worked out in the vertex shader together with the
// normals they turn. Measures in metres in the bind pose of engine/pedestrians.js: the eyes at 1.627, the face towards +z.

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const bell = (x, x0, width) => Math.exp(-(((x - x0) / width) ** 2));

const EYE = { x: 0.0315, y: 1.627, z: 0.0652, ball: 0.0122, lid: 0.0137, half: 0.0145 };
const MOUTH = { y: 1.5605, half: 0.0245 };
const HINGE = { y: 1.606, z: 0.004 }; // of the jaw

// ============================================================================
// 1. THE SHAPE
// ============================================================================
const least = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const cut = (a, b, k) => -least(-a, b, k); // b taken out of a
const egg = (x, y, z, cx, cy, cz, rx, ry, rz) => {
  const px = (x - cx) / rx, py = (y - cy) / ry, pz = (z - cz) / rz, a = Math.sqrt(px * px + py * py + pz * pz);
  const qx = px / rx, qy = py / ry, qz = pz / rz;
  return a * (a - 1) / (Math.sqrt(qx * qx + qy * qy + qz * qz) || 1);
};
const rod = (x, y, z, ax, ay, az, bx, by, bz, ra, rb) => {
  const px = x - ax, py = y - ay, pz = z - az, ux = bx - ax, uy = by - ay, uz = bz - az;
  const t = clamp01((px * ux + py * uy + pz * uz) / (ux * ux + uy * uy + uz * uz)), dx = px - ux * t, dy = py - uy * t, dz = pz - uz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - (ra + (rb - ra) * t);
};

// The head is modelled twice, as a man's and (`fair`) as the face women and children have: the jaw in one soft line to a small chin, the cheekbone
// higher, a short slender nose, the upper lip fuller with a clear bow. Both have the same points in the same order, and from the brow up and
// at the eyes they are the same, so that eyes, lids and brows sit on either
let fair = false;
/** Distance to the skin (below 0 inside), without ears and hair */
function field(x, y, z) {
  x = Math.abs(x);
  const m = x < 0.01 ? x * x * 50 + 0.005 : x; // (what runs across the middle does so without an edge)
  let d = egg(x, y, z, 0, 1.667, -0.02, 0.0765, 0.085, 0.0965); // skull
  d = least(d, egg(x, y, z, 0, 1.674, 0.02, 0.0615, 0.052, 0.0625), 0.03); // forehead
  d = least(d, egg(x, y, z, 0, 1.6, -0.044, 0.056, 0.062, 0.05), 0.03); // nape
  if (z < -0.03) return d;
  if (fair) {
    d = least(d, egg(x, y, z, 0, 1.5915, 0.02, 0.0575, 0.0655, 0.0575), 0.03); // face
    d = least(d, rod(m, y, z, 0.0425, 1.569, 0.004, 0.0125, 1.5355, 0.0565, 0.0125, 0.0125), 0.034); // jaw
    d = least(d, egg(x, y, z, 0, 1.549, 0.028, 0.036, 0.02, 0.042), 0.024); // the floor of the mouth
    d = least(d, egg(x, y, z, 0, 1.5335, 0.0692, 0.0155, 0.0145, 0.0165), 0.022); // chin
    d = least(d, rod(x, y, z, 0.041, 1.6055, 0.0615, 0.0615, 1.612, 0.019, 0.013, 0.0105), 0.026); // cheekbone
    d = least(d, egg(x, y, z, 0.0325, 1.578, 0.0475, 0.0235, 0.0275, 0.0235), 0.028); // cheek
  } else {
    d = least(d, egg(x, y, z, 0, 1.589, 0.02, 0.0585, 0.066, 0.0585), 0.03);
    d = least(d, rod(m, y, z, 0.0465, 1.565, 0.002, 0.018, 1.531, 0.06, 0.0135, 0.0135), 0.028);
    d = least(d, egg(x, y, z, 0, 1.546, 0.03, 0.04, 0.021, 0.044), 0.02);
    d = least(d, egg(x, y, z, 0, 1.5305, 0.0715, 0.019, 0.0155, 0.0175), 0.018);
    d = least(d, rod(x, y, z, 0.04, 1.6035, 0.0605, 0.0625, 1.61, 0.018, 0.0125, 0.0108), 0.024);
    d = least(d, egg(x, y, z, 0.034, 1.575, 0.0475, 0.023, 0.027, 0.0235), 0.024);
  }
  if (z < 0.035) return d;
  d = least(d, rod(x, y, z, 0.007, 1.6435, 0.0755, 0.045, 1.6465, 0.0595, 0.0085, 0.009), 0.013); // brow
  d = cut(d, Math.hypot(x - 0.0325, y - 1.6295, z - 0.0995) - 0.0232, 0.013); // sockets
  d = cut(d, Math.hypot(x - 0.0168, y - 1.631, z - 0.0897) - 0.0088, 0.01); // beside the bridge of the nose
  d = least(d, egg(x, y, z, 0, 1.5625, 0.0585, 0.0325, 0.025, 0.0275), 0.014); // over the teeth
  // The nose: bridge, tip, wings, nostrils
  if (fair) {
    let nose = rod(x, y, z, 0, 1.637, 0.075, 0, 1.605, 0.0918, 0.0056, 0.0066);
    nose = least(nose, egg(x, y, z, 0, 1.6155, 0.0738, 0.0145, 0.0235, 0.0158), 0.012); // (it spreads into the cheeks)
    nose = least(nose, egg(x, y, z, 0, 1.6, 0.0946, 0.0078, 0.0076, 0.0086), 0.008);
    nose = least(nose, rod(x, y, z, 0.004, 1.6195, 0.0788, 0.0082, 1.599, 0.0836, 0.0052, 0.0055), 0.009);
    nose = least(nose, egg(x, y, z, 0.0098, 1.5952, 0.0866, 0.0053, 0.0055, 0.0082), 0.0062);
    d = least(d, nose, 0.0095);
    d = cut(d, egg(x, y, z, 0.0064, 1.5874, 0.0908, 0.0029, 0.003, 0.0048), 0.0042);
  } else {
    let nose = rod(x, y, z, 0, 1.637, 0.0755, 0, 1.6005, 0.0972, 0.0068, 0.0084);
    nose = least(nose, egg(x, y, z, 0, 1.6135, 0.0745, 0.0165, 0.026, 0.0165), 0.012);
    nose = least(nose, egg(x, y, z, 0, 1.5945, 0.1005, 0.0098, 0.0092, 0.0095), 0.007);
    nose = least(nose, rod(x, y, z, 0.005, 1.618, 0.0795, 0.0105, 1.594, 0.0845, 0.006, 0.0068), 0.008);
    nose = least(nose, egg(x, y, z, 0.0125, 1.589, 0.0893, 0.0068, 0.0068, 0.0098), 0.0062);
    d = least(d, nose, 0.0085);
    d = cut(d, egg(x, y, z, 0.0063, 1.581, 0.0948, 0.0036, 0.0052, 0.0062), 0.0036);
  }
  // Lips: the upper with its bow and the groove above it, the lower fuller; and the crease over the chin
  if (fair) {
    d = cut(d, rod(x, y, z, 0, 1.5835, 0.0933, 0, 1.5725, 0.0937, 0.003, 0.0036), 0.006);
    d = cut(d, rod(m, y, z, 0, 1.5435, 0.0985, 0.034, 1.5475, 0.0822, 0.0105, 0.0085), 0.014);
    d = least(d, rod(x, y, z, 0.0048, 1.5671, 0.0866, 0.0215, 1.5623, 0.0748, 0.0054, 0.0019), 0.0045);
    d = least(d, rod(m, y, z, 0, 1.5552, 0.0852, 0.0185, 1.5595, 0.0757, 0.0055, 0.0022), 0.0045);
  } else {
    d = cut(d, rod(x, y, z, 0, 1.5795, 0.0935, 0, 1.5705, 0.0936, 0.0032, 0.0036), 0.006);
    d = cut(d, rod(m, y, z, 0, 1.5435, 0.0995, 0.034, 1.5475, 0.083, 0.0115, 0.009), 0.013);
    d = least(d, rod(x, y, z, 0.0035, 1.566, 0.0866, 0.0225, 1.5622, 0.0744, 0.0046, 0.0018), 0.0045);
    d = least(d, rod(m, y, z, 0, 1.5549, 0.0852, 0.0195, 1.5595, 0.0757, 0.0056, 0.0022), 0.0045);
  }
  d = cut(d, rod(m, y, z, 0, 1.5605, 0.0925, 0.0245, 1.5611, 0.0775, 0.0012, 0.0009), 0.0035);
  d = cut(d, egg(x, y, z, 0.0285, 1.5606, 0.0819, 0.0046, 0.006, 0.0019), 0.0092); // the corners of the mouth lie in, without an edge
  // The lids lie over the balls of the eyes
  d = least(d, Math.hypot(x - EYE.x, y - EYE.y, z - EYE.z) - EYE.lid, 0.0062);
  return d;
}
const slope = (p, e, out) => {
  const d = field(p.x, p.y, p.z);
  return out.set(Math.abs(p.x) < e / 4 ? 0 : field(p.x + e, p.y, p.z) - d, field(p.x, p.y + e, p.z) - d, field(p.x, p.y, p.z + e) - d).normalize();
};
// The same from both sides of the point, for what is as small as a nostril: from one side only, the two halves of a nose would differ
const slopeFine = ({ x, y, z }, e, out) => out.set(field(x + e, y, z) - field(x - e, y, z), field(x, y + e, z) - field(x, y - e, z), field(x, y, z + e) - field(x, y, z - e)).normalize();
const _g = new THREE.Vector3();
/** p moved onto the skin */
function onto(p, steps = 4) {
  for (let i = 0; i < steps; i++) {
    const d = field(p.x, p.y, p.z);
    if (Math.abs(d) < 5e-5) break;
    p.addScaledVector(slope(p, 0.0004, _g), -Math.max(-0.01, Math.min(0.01, d)));
  }
  return p;
}
/** Where a ray that comes from outside towards (0, oy, oz) along -(dx, dy, dz) meets the skin */
function from(oy, oz, dx, dy, dz, out) {
  let r = 0.175;
  for (let i = 0; i < 22; i++) {
    const d = field(dx * r, oy + dy * r, oz + dz * r);
    if (d < 6e-5) break;
    r -= d * 0.92;
    if (r < 0.01) break;
  }
  return out.set(dx * r, oy + dy * r, oz + dz * r);
}

// The edges of the lids and of the lips over |x|, and the lines the rows of the mesh follow. (The materials paint with the same numbers.)
const across = (x) => (Math.abs(x) - EYE.x) / EYE.half; // -1 the inner corner of an eye .. 1 the outer
const lidsMeet = (k) => EYE.y - 0.0006 + 0.0013 * Math.max(-1, Math.min(1, k));
const upper = (x) => { const k = across(x) + 0.1; return Math.abs(k - 0.1) >= 1 ? 0 : 0.0057 * Math.max(0, 1 - ((k - 0.1) ** 2)) ** 0.62 * (1 - 0.12 * k); };
const lower = (x) => { const k = across(x); return Math.abs(k) >= 1 ? 0 : 0.0043 * Math.max(0, 1 - k * k) ** 0.72 * (1 + 0.15 * k); };
const seam = (x) => MOUTH.y + 0.0006 * (x / MOUTH.half) ** 2;
const lipTop = (x) => { const k = Math.abs(x) / MOUTH.half; return seam(x) + (k > 1 ? 0.0006 : 0.0006 + (fair ? 0.0103 : 0.0087) * (1 - k ** 1.6) - (fair ? 0.0022 : 0.0011) * bell(x, 0, 0.0032)); };
const browAt = (k) => 1.6434 + 0.0062 * Math.sin(k * 2.2) - 0.0068 * k * k; // k: 0 beside the nose .. 1 the end
const lipLow = (x) => { const k = Math.abs(x) / MOUTH.half; return seam(x) - (k > 1 ? 0.0006 : 0.0006 + 0.0092 * (1 - k ** 2.4)); };
const jawEdge = (x) => (fair ? 1.5205 : 1.518) + 0.04 * smooth(0.012, 0.078, Math.abs(x)); // from the chin up to the ear, round
// [front line over |x|, height at the back of the head, what is special]
const LINES = [
  [(x) => 1.6455 + 0.0012 * bell(x, 0.03, 0.016), 1.646],
  [(x) => 1.6385 - 0.0005 * bell(x, 0, 0.012), 1.639],
  [(x) => lidsMeet(across(x)) + upper(x), 1.632, 'upperRim'],
  [(x) => lidsMeet(across(x)) + upper(x), 1.632, 'upperIn'],
  [(x) => lidsMeet(across(x)) - lower(x), 1.632, 'lowerIn'],
  [(x) => lidsMeet(across(x)) - lower(x), 1.632, 'lowerRim'],
  [() => 1.615, 1.623],
  [() => 1.606, 1.614],
  [() => (fair ? 1.6 : 1.595), 1.605],
  [() => (fair ? 1.5865 : 1.5815), 1.596],
  [(x) => lipTop(x), 1.587],
  [(x) => seam(x), 1.58, 'topRim'],
  [(x) => seam(x) + 0.0008, 1.58, 'topIn'],
  [(x) => seam(x) - 0.0008, 1.58, 'lowIn'],
  [(x) => seam(x), 1.58, 'lowRim'],
  [(x) => lipLow(x), 1.573],
  [(x) => Math.max(1.5435, Math.min(1.5565, jawEdge(x) + 0.0085)), 1.567],
  [(x) => Math.max(1.531, jawEdge(x) + 0.0045), 1.561],
  [(x) => jawEdge(x), 1.556],
  [(x) => jawEdge(x) + 0.0025, 1.552, 'under']
];
// How many rows lie between one line and the next, and the rows over the brow by their angle above the horizon
const CUT = [
  { columns: 12, warp: 0.4, between: [1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 1, 1], top: [74, 34] },
  { columns: 40, warp: 0.66, between: [1, 1, 1, 1, 1, 1, 1, 2, 2, 1, 1, 1, 1, 1, 1, 1, 2, 2, 1, 1], top: [86, 66, 46, 30, 17, 7] },
  { columns: 84, warp: 0.68, between: [3, 3, 1, 1, 1, 3, 2, 3, 5, 3, 3, 1, 1, 1, 3, 2, 3, 3, 2, 1], top: [87, 76, 64, 52, 41, 31, 22, 14, 7] },
  { columns: 60, warp: 0.68, between: [2, 2, 1, 1, 1, 2, 1, 2, 3, 2, 2, 1, 1, 1, 2, 1, 2, 2, 2, 1], top: [86, 68, 50, 35, 22, 10] } // (2 on a phone)
];
const FRONT = Math.PI / 2, SKULL = { y: 1.645, z: -0.012 };

const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _n = new THREE.Vector3();

/** How far a point goes with the jaw: 1 at the chin, 0 above a line from the mouth to the ear */
function jawShare(x, y, z) {
  const line = lerp(MOUTH.y, HINGE.y - 0.004, clamp01((0.082 - z) / 0.085));
  return smooth(line + 0.013, line - 0.015, y) * smooth(-0.035, 0.012, z);
}

/** Rows of points over the head, each { p, n, lidU, lidL, jaw, code } per column; code: 0 skin, 0.3 the wet edge of a lid, 0.6 inside the mouth */
function headRows(detail, lean) {
  const { columns, warp, between, top } = CUT[detail > 1 && lean ? 3 : detail], rows = [], E = detail > 1 ? 0.0006 : 0.0014;
  const angles = Array.from({ length: columns }, (_, i) => { const s = (i / columns) * Math.PI * 2; return s - warp * Math.sin(s - FRONT); });
  // (beside the corners of the mouth the light goes over a wider piece of skin, and under a fine nose some of it comes back from the lip: else a corner frays and the whole underside is one dark block)
  const facing = (p) => {
    const n = slope(p, E, new THREE.Vector3()), x = Math.abs(p.x), round = p.z > 0.05 ? Math.min(1, 1.2 * bell(x, 0.0265, 0.0085) * bell(p.y, 1.5655, 0.0095)) : 0;
    if (round > 0.02) n.lerp(slopeFine(p, 0.0048, _g), round).normalize();
    return n;
  };
  const point = (p, more = {}) => ({ p: p.clone(), n: facing(p), lidU: 0, lidL: 0, jaw: jawShare(p.x, p.y, p.z), code: 0, ...more });
  // (one half is worked out, the other is the same in the mirror)
  const half = (make) => {
    const row = [];
    for (let i = 0; i < columns; i++) {
      const j = (columns * 1.5 - i) % columns, v = row[j];
      row[i] = v && j !== i ? { ...v, p: v.p.clone().setX(-v.p.x), n: v.n.clone().setX(-v.n.x) } : make(angles[i]);
    }
    return row;
  };
  for (const deg of top) {
    const up = deg / 180 * Math.PI, c = Math.cos(up), s = Math.sin(up);
    rows.push(half((a) => point(from(SKULL.y, SKULL.z, Math.cos(a) * c, s, Math.sin(a) * c, _p))));
  }
  const height = (line, x, back) => lerp(line[0](x), line[1], back);
  const marked = [];
  LINES.forEach((line, k) => {
    const next = LINES[k + 1], n = between[k];
    const count = k === LINES.length - 1 ? 1 : n;
    for (let j = 0; j < count; j++) {
      const f = j / n, kind = j === 0 ? line[2] : null;
      const row = half((a) => {
        const dx = Math.cos(a), dz = Math.sin(a), off = Math.abs(Math.atan2(Math.sin(a - FRONT), Math.cos(a - FRONT)));
        const back = smooth(0.75, 1.75, off);
        let x = Math.min(0.078, 0.098 * Math.abs(Math.sin(Math.min(off, FRONT))));
        for (let turn = 0; turn < 3; turn++) {
          const y = j && next ? lerp(height(line, x, back), height(next, x, back), f) : height(line, x, back);
          from(y, SKULL.z, dx, 0, dz, _p);
          x = Math.abs(_p.x);
        }
        const v = point(_p);
        if (kind === 'under') { v.p.set(dx * 0.037, lerp(1.5265, 1.549, smooth(0.3, 1.5, off)), -0.004 + dz * 0.04); v.n.set(dx * 0.4, -1, dz * 0.4).normalize(); v.jaw = 0.4 * smooth(-0.03, 0.03, v.p.z); }
        if (kind === 'upperIn' || kind === 'lowerIn') {
          v.p.z -= 0.0024; v.code = Math.abs(across(v.p.x)) < 1.05 ? 0.3 : 0;
          const r2 = (Math.abs(v.p.x) - EYE.x) ** 2 + (v.p.y - EYE.y) ** 2, ball = EYE.ball - 0.0006;
          v.p.z = Math.min(v.p.z, EYE.z + (r2 < ball * ball ? Math.sqrt(ball * ball - r2) : 0) - 0.0012 * smooth(0.6, 1, Math.abs(across(v.p.x))));
        }
        if (kind === 'topIn' || kind === 'lowIn') {
          const k = Math.abs(v.p.x) / MOUTH.half, open = smooth(1.0, 0.72, k) * smooth(1.2, 0.9, off);
          v.p.z -= 0.0135 * open; v.code = 0.6 * open;
          v.p.y = lerp(seam(v.p.x), v.p.y, open); // (in the corners upper and lower lip meet in one line, or the one would lie over the other as a step)
        }
        return v;
      });
      row.kind = kind;
      row.line = k;
      if (kind) marked[kind] = row;
      rows.push(row);
    }
  });
  // Between the tip of the nose and the lip the rows spread along its underside
  const free = rows.filter((r) => r.line === 8 || r.line === 9 || (r.line === 7 && r !== rows.find((q) => q.line === 7)));
  if (detail) {
    for (let turn = 0; turn < 7; turn++) {
      for (const row of free) {
        const i = rows.indexOf(row), up = rows[i - 1], down = rows[i + 1];
        row.forEach((v, c) => {
          if (Math.abs(v.p.x) > 0.034 || v.p.z < 0.03) return;
          _q.copy(up[c].p).add(down[c].p).multiplyScalar(0.5).sub(v.p).multiplyScalar(smooth(0.034, 0.022, Math.abs(v.p.x)));
          v.p.add(_q);
          onto(v.p, 2);
        });
      }
    }
    for (const row of free) for (const v of row) slopeFine(v.p, E * 1.4, v.n);
    if (fair) for (const row of rows) for (const v of row) {
      const under = v.p.z > 0.07 ? smooth(0.021, 0.013, Math.abs(v.p.x)) * Math.min(1, 1.25 * bell(v.p.y, 1.588, 0.0065)) : 0;
      if (under > 0.02) { v.n.y += 0.95 * under * Math.max(0, -v.n.y + 0.25); v.n.z += 0.45 * under; v.n.normalize(); }
    }
  }
  if (!detail) return rows;
  // Where the lips touch lies the bottom of a groove, and which wall of it a point is on is chance: they take their light from the lip beside them, or it would change in steps
  for (const [kind, beside, y] of [['topRim', -1, -0.35], ['lowRim', 1, 0.3]]) {
    const i = rows.indexOf(marked[kind]);
    rows[i].forEach((v, c) => { if (v.p.z > 0.06) v.n.lerp(_q.copy(rows[i + beside][c].n).add(_n.set(0, y, 0)).normalize(), smooth(0.032, 0.024, Math.abs(v.p.x))).normalize(); });
  }
  // What the lids and the jaw take along
  const rim = rows.indexOf(marked.upperRim), low = rows.indexOf(marked.lowerRim), lips = rows.indexOf(marked.topRim), lipsLow = rows.indexOf(marked.lowRim);
  const crease = rows.findIndex((r) => r.line === 1), pouch = rows.findIndex((r) => r.line === 6);
  rows.forEach((row, i) => row.forEach((v) => {
    if (v.p.z < 0.045) return;
    const over = smooth(1.12, 0.95, Math.abs(across(v.p.x))); // (beyond the corners of the eye nothing turns, or the wet inside of a lid would show there)
    if (i >= crease && i <= rim + 1) v.lidU = over * smooth(crease, rim, i);
    if (i >= low - 1 && i <= pouch) v.lidL = over * smooth(pouch, low, i);
    const x = Math.abs(v.p.x), corner = smooth(0.012, MOUTH.half, x), near = smooth(0.05, 0.026, x);
    if (i <= lips + 1) v.jaw = lerp(v.jaw, Math.min(v.jaw, 0.5 * corner), near);
    if (i >= lipsLow - 1) v.jaw = lerp(v.jaw, Math.max(v.jaw, lerp(1, 0.5, corner)), near * smooth(1.52, 1.53, v.p.y));
  }));
  // (from the corners outwards both sides of that line move as one, or a hair's breadth of a gap runs over the cheeks)
  for (let c = 0; c < columns; c++) {
    const rims = ['topRim', 'topIn', 'lowIn', 'lowRim'].map((k) => marked[k][c]), both = (rims[0].jaw + rims[3].jaw) / 2, out = smooth(0.0215, 0.0245, Math.abs(rims[0].p.x));
    for (const v of rims) { v.jaw = lerp(v.jaw, both, out); if (out === 1) { v.p.copy(rims[0].p); v.n.copy(rims[0].n); } }
  }
  return rows;
}

// A full beard: it follows the jaw from the ear, stands off it by a finger's breadth, and ends below the chin in a round, not in a point
function bearded(p, out = new THREE.Vector3()) {
  const u = Math.abs(p.x), jaw = lerp(1.5815, 1.604, smooth(0.028, 0.066, u)), on = smooth(jaw, jaw - 0.024, p.y) * smooth(-0.03, 0.016, p.z);
  const lips = 1 - 0.85 * bell(p.y, 1.56, 0.0095) * smooth(0.034, 0.02, u) * smooth(0.04, 0.06, p.z);
  const r = Math.hypot(p.x, p.z) || 1, full = on * lips, low = smooth(1.568, 1.532, p.y), broad = Math.sqrt(Math.max(0, 1 - (u / 0.066) ** 2));
  const down = on * smooth(1.562, 1.518, p.y) * broad * smooth(-0.01, 0.05, p.z);
  return out.set(p.x * (1 + ((0.0048 + 0.0036 * low) * full) / r), p.y - 0.0235 * down - 0.003 * full, p.z * (1 + ((0.0068 + 0.002 * low) * full) / r));
}

// ============================================================================
// 2. THE MESHES
// ============================================================================
const KIND = { BEARD: 0, MOUSTACHE: 1, BROW: 2, LASH: 3, FRINGE: 4 }; // of a hair

/** A direction in one number of 24 bits */
function packNormal({ x, y, z }) {
  const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1, a = x / l, b = y / l, [u, v] = z < 0 ? [(1 - Math.abs(b)) * (a < 0 ? -1 : 1), (1 - Math.abs(a)) * (b < 0 ? -1 : 1)] : [a, b];
  return Math.round((u * 0.5 + 0.5) * 4095) * 4096 + Math.round((v * 0.5 + 0.5) * 4095);
}
/** The same in a shader, opened again */
function openNormal(one) {
  const u = floor(one.div(4096.0)).toVar(), v = one.sub(u.mul(4096.0)), o = vec2(u, v).div(4095.0).mul(2.0).sub(1.0).toVar();
  const z = abs(o.x).add(abs(o.y)).oneMinus().toVar(), t = z.negate().max(0.0).toVar();
  return normalize(vec3(o.x.sub(t.mul(o.x.sign())), o.y.sub(t.mul(o.y.sign())), z));
}

/** Vertices as the mesh of a person has them (see BodyBuilder in pedestrians.js) */
class Patch {
  constructor(part, bone) {
    Object.assign(this, { part, bone, position: [], normal: [], normalA: [], extra: [], morphA: [], morphB: [], index: [], packed: [] });
  }

  add(p, n, extra, a = null, nA = null, b = null, nB = null) {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.normalA.push(...(nA ? [nA.x, nA.y, nA.z] : [n.x, n.y, n.z]));
    this.extra.push(...extra);
    this.morphA.push(...(a ? [a.x - p.x, a.y - p.y, a.z - p.z] : [0, 0, 0]));
    this.morphB.push(...(b || [0, 0, 0]));
    this.packed.push(nB);
    return this.position.length / 3 - 1;
  }

  /** two: whether it has a second shape, whose normal lies packed where other parts have their second bone */
  geometry(two = false) {
    const g = new THREE.BufferGeometry(), count = this.position.length / 3, skin = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) skin.set([this.bone, two ? packNormal(this.packed[i] || { x: this.normal[i * 3], y: this.normal[i * 3 + 1], z: this.normal[i * 3 + 2] }) : this.bone, 0, this.part], i * 4);
    g.setIndex(this.index);
    for (const [name, size] of [['position', 3], ['normal', 3], ['normalA', 3], ['extra', 4], ['morphA', 3], ['morphB', 3]]) g.setAttribute(name, new THREE.Float32BufferAttribute(this[name], size));
    g.setAttribute('skin', new THREE.BufferAttribute(skin, 4));
    return g;
  }
}

function skinPatch(rows, soft, part, bone) {
  const m = new Patch(part, bone), columns = rows[0].length, A = rows.map((row) => row.map((v) => bearded(v.p)));
  rows.forEach((row, i) => {
    for (let c = 0; c <= columns; c++) {
      const v = row[c % columns], at = (r, k) => A[Math.max(0, Math.min(rows.length - 1, r))][(k + columns) % columns];
      // (the normal of the bearded shape, from its own surface where it differs)
      let nA = null;
      if (A[i][c % columns].distanceTo(v.p) > 0.0004) {
        _p.subVectors(at(i, c + 1), at(i, c - 1));
        _q.subVectors(at(i + 1, c), at(i - 1, c));
        nA = new THREE.Vector3().crossVectors(_p, _q);
        if (nA.lengthSq() < 1e-14) nA = null; else { nA.normalize(); if (nA.dot(v.n) < 0) nA.negate(); nA.lerp(v.n, 0.25).normalize(); }
      }
      const w = soft[i][c % columns];
      m.add(v.p, v.n, [v.lidU, v.lidL, v.jaw, v.code], A[i][c % columns], nA, [w.p.x - v.p.x, w.p.y - v.p.y, w.p.z - v.p.z], w.n);
    }
  });
  const per = columns + 1;
  for (let i = 0; i + 1 < rows.length; i++) {
    for (let c = 0; c < columns; c++) {
      const a = i * per + c, b = a + per;
      // (where two rows lie on one another there is nothing to draw)
      const same = (r, s) => rows[i][r % columns].p.distanceToSquared(rows[i + 1][s % columns].p) < 1e-10;
      if (!same(c, c)) m.index.push(a, a + 1, b);
      if (!same(c + 1, c + 1)) m.index.push(a + 1, b + 1, b);
    }
  }
  const crown = m.add(new THREE.Vector3(0, 1.7525, -0.016), new THREE.Vector3(0, 1, 0), [0, 0, 0, 0]);
  for (let c = 0; c < columns; c++) m.index.push(crown, c + 1, c);
  return m;
}

/** Ears: a hollow, a ridge round it, the rim folded over, and the back of it down to the head. code 1 */
function ears(m, detail) {
  const rings = detail > 1 ? [[0, -0.0035], [0.3, -0.0035], [0.5, 0], [0.64, 0.0035], [0.76, 0.0012], [0.88, 0.0036], [0.97, 0.0042], [1.02, 0.0012], [0.9, -0.0035], [0.5, -0.011]]
    : detail ? [[0, -0.003], [0.5, 0], [0.7, 0.003], [0.93, 0.004], [1.0, 0], [0.55, -0.01]] : [[0, 0], [1, 0.002], [0.6, -0.01]], n = detail > 1 ? 18 : detail ? 9 : 4;
  for (const side of [1, -1]) {
    const start = m.position.length / 3, pts = [];
    for (const [r, out] of rings) {
      for (let c = 0; c < n; c++) {
        const a = (c / n) * Math.PI * 2, up = Math.sin(a), back = Math.cos(a);
        // wide above, drawn in towards the lobe; its fore edge lies on the cheek
        const lobe = smooth(-0.35, -1, up), wide = 0.0165 * (1 + 0.18 * up) * (back < 0 ? 0.72 : 1) * (1 - 0.18 * lobe), tall = up > 0 ? 0.0295 : 0.0285;
        const hollow = out * (1 - lobe * 0.8);
        const b = back * wide * r + 0.004 * up * r, h = up * tall * r;
        // (the plane of the ear stands off the head at the back)
        const stand = 0.0045 + b * 0.5 + hollow;
        pts.push(new THREE.Vector3(side * (0.0735 + stand * (r > 0.95 || out > -0.005 ? 1 : 0.4) - 0.0052 * lobe * smooth(-0.6, 0.5, -back)), 1.6115 + h, -0.0045 - b * 0.93));
      }
    }
    const at = (r, c) => pts[Math.max(0, Math.min(rings.length - 1, r)) * n + ((c + n) % n)];
    rings.forEach((_, r) => {
      for (let c = 0; c < n; c++) {
        const p = at(r, c), N = new THREE.Vector3().crossVectors(_q.subVectors(at(r + 1, c), at(r - 1, c)), _p.subVectors(at(r, c + 1), at(r, c - 1))).multiplyScalar(side);
        if (N.lengthSq() < 1e-14) N.set(side, 0, 0);
        N.normalize();
        m.add(p, N, [0, 0, 0, 1]);
      }
    });
    for (let r = 0; r + 1 < rings.length; r++) for (let c = 0; c < n; c++) {
      const a = start + r * n + c, b = start + r * n + (c + 1) % n;
      if (side > 0) m.index.push(a, a + n, b, b, a + n, b + n); else m.index.push(a, b, a + n, b, b + n, a + n);
    }
  }
}

/** The balls of the eyes (code 0) and the upper teeth (code 0.6) */
function eyes(part, bone, detail) {
  const m = new Patch(part, bone), rings = detail > 1 ? [0, 0.16, 0.32, 0.48, 0.66, 0.86, 1.1, 1.36] : [0, 0.32, 0.7, 1.3], n = detail > 1 ? 20 : 10;
  for (const side of [1, -1]) {
    const start = m.position.length / 3;
    for (const e of rings) for (let c = 0; c < n; c++) {
      const a = (c / n) * Math.PI * 2;
      _n.set(Math.sin(e) * Math.cos(a), Math.sin(e) * Math.sin(a), Math.cos(e));
      m.add(_p.set(side * EYE.x, EYE.y, EYE.z).addScaledVector(_n, EYE.ball), _n, [0, 0, 0, 0]);
    }
    for (let r = 0; r + 1 < rings.length; r++) for (let c = 0; c < n; c++) {
      const a = start + r * n + c, b = start + r * n + (c + 1) % n;
      m.index.push(a, a + n, b, b, a + n, b + n);
    }
  }
  const steps = detail > 1 ? 16 : 8, start = m.position.length / 3;
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps * 2 - 1) * 0.0225, z = 0.0815 - 14 * x * x;
    _n.set(x * 28, 0, 1).normalize();
    m.add(_p.set(x, MOUTH.y + 0.006, z), _n, [0, 0, 0, 0.6]);
    m.add(_p.set(x, MOUTH.y - 0.0022 + 0.0014 * (x / 0.0225) ** 2, z + 0.0006), _n, [0, 0, 0, 0.6]);
  }
  for (let i = 0; i < steps; i++) { const a = start + i * 2; m.index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  return m;
}

/** Hairs, each one narrow triangle: over the beard and its edge, the lip, the brows, the lids, and along the hairline of who goes bare-headed */
function hairs(part, bone, detail, hairline) {
  const m = new Patch(part, bone), random = mulberry32(77), many = detail > 1 ? 1 : 0.16, thick = detail > 1 ? 1 : 2;
  const hair = (root, way, long, wide, kind, { lidU = 0, lidL = 0, bend = null, rank = random() } = {}) => {
    const n = slope(root, 0.001, new THREE.Vector3()), across = new THREE.Vector3().crossVectors(way, n).normalize().multiplyScalar(wide * 0.5 * thick);
    const tip = root.clone().addScaledVector(way, long), jaw = kind < 2 ? jawShare(root.x, root.y, root.z) : 0;
    const grown = (p, t) => { const a = bearded(root).sub(root); return p.clone().add(a).addScaledVector(way, kind === KIND.BEARD ? long * t * 0.35 : 0); };
    if (bend) tip.add(bend);
    // (lit as the outside of the whole beard, not each by itself)
    const N = n.clone().addScaledVector(way, 0.2).add(new THREE.Vector3(0, kind < 2 ? 0.3 : 0, kind < 2 ? 0.15 : 0)).normalize(), k = m.position.length / 3, tone = random();
    for (const [p, t] of [[root.clone().sub(across), 0], [root.clone().add(across), 0], [tip, 1]]) m.add(p, N, [lidU, lidL, jaw, kind + t * 0.5], kind < 2 ? grown(p, t) : null, null, [rank, tone, 0]);
    // (seen from both sides: turned towards the outside)
    _p.fromArray(m.position, k * 3); _q.fromArray(m.position, k * 3 + 3).sub(_p); _n.fromArray(m.position, k * 3 + 6).sub(_p);
    if (_q.cross(_n).dot(n) > 0) m.index.push(k, k + 1, k + 2); else m.index.push(k + 1, k, k + 2);
  };
  const spot = (off, y, out) => from(y, SKULL.z, Math.sin(off), 0, Math.cos(off), out);
  const way = new THREE.Vector3(), root = new THREE.Vector3();
  for (let i = 0; i < 900 * many; i++) { // the beard: closest along its edge
    const off = (random() * 2 - 1) * 1.62, edge = random() < 0.45, side = smooth(0.35, 0.95, Math.abs(off));
    const topY = lerp(1.555, 1.6, side) + (Math.abs(off) > 1.2 ? 0.014 : 0), y = edge ? topY + (random() - 0.6) * 0.012 : lerp(topY, 1.518 + 0.022 * side, random());
    spot(off, y, root);
    if (Math.abs(root.x) < 0.024 && Math.abs(root.y - 1.5595) < 0.0088) continue;
    slope(root, 0.002, _n);
    way.set((random() - 0.5) * 0.6 - root.x * 3, -1, 0).addScaledVector(_n, 0.06 + random() * 0.16).normalize();
    hair(root, way, (edge ? 0.0035 : 0.0055) + random() * 0.0045, 0.0005, KIND.BEARD);
  }
  for (let i = 0; i < 300 * many; i++) {
    const x = (random() * 2 - 1) * 0.031, k = Math.abs(x) / 0.031, y = lerp(1.5785, 1.5665, random()) - 0.0085 * k * k;
    spot(Math.atan2(x, 0.1), y, root);
    way.set(x * 38 + (random() - 0.5) * 0.35, -1, 0.16 + random() * 0.14).normalize();
    hair(root, way, 0.0042 + random() * 0.004 + 0.002 * k, 0.0005, KIND.MOUSTACHE);
  }
  for (const side of [1, -1]) {
    for (let i = 0; i < 130 * many * (detail > 1 ? 1 : 1.3); i++) {
      const k = random(), off = random() * 2 - 1, x = lerp(0.0115, 0.0515, k), y = browAt(k) + off * 0.0044 * (1 - 0.68 * k);
      spot(Math.atan2(side * x, lerp(0.099, 0.082, k)), y, root);
      way.set(side * lerp(0.35, 1, Math.min(1, k * 2.4)), lerp(0.85, -0.3, Math.min(1, k * 1.6)) - off * 0.35, 0).addScaledVector(slope(root, 0.002, _n), 0.05).normalize();
      hair(root, way, lerp(0.0044, 0.0062, k) * (0.7 + random() * 0.45), 0.00046, KIND.BROW, { rank: Math.abs(off) });
    }
    const lashes = detail > 1 ? 30 : 0;
    for (let i = 0; i < lashes; i++) {
      const k = lerp(-0.86, 0.97, i / (lashes - 1)), x = EYE.x + k * EYE.half, y = lidsMeet(k) + upper(x);
      from(y, SKULL.z, side * x / 0.1, 0, Math.sqrt(1 - (x / 0.1) ** 2), root);
      root.set(side * x, y, Math.max(EYE.z + Math.sqrt(Math.max(0, EYE.lid ** 2 - (x - EYE.x) ** 2 - (y - EYE.y) ** 2)), root.z - 0.003));
      way.set(side * (0.25 + k * 0.75), 0.12, 1).normalize();
      hair(root, way, (0.0036 + 0.0024 * smooth(-0.4, 0.8, k)) * (0.8 + random() * 0.3), 0.00042, KIND.LASH, { lidU: 1, bend: new THREE.Vector3(0, 0.0022, 0) });
    }
  }
  if (hairline) for (let i = 0; i < 260 * many; i++) {
    const a = random() * Math.PI * 2, s = Math.sin(a), y = hairline(s) + (random() - 0.35) * 0.009;
    from(y, SKULL.z, Math.cos(a), 0, s, root);
    slope(root, 0.002, _n);
    way.set((random() - 0.5) * 1.2, -0.5 - 0.6 * random(), 0).addScaledVector(_n, 0.35).normalize();
    hair(root, way, 0.004 + random() * 0.005, 0.0011, KIND.FRINGE);
  }
  return m;
}

/** A point `out` metres over the skin, `a` round the head from +x over the front, at height y */
function overSkin(a, y, out) {
  const p = from(Math.min(y, SKULL.y), SKULL.z, 0, 1, 0, new THREE.Vector3());
  if (y > SKULL.y) { // (above the brow along rays from the middle of the skull)
    const up = Math.min(1, (y - SKULL.y) / 0.1075), w = Math.asin(up), c = Math.cos(w);
    from(SKULL.y, SKULL.z, Math.cos(a) * c, up, Math.sin(a) * c, p);
  } else from(y, SKULL.z, Math.cos(a), 0, Math.sin(a), p);
  return p.addScaledVector(slope(p, 0.002, new THREE.Vector3()), out);
}

/** What of a person is a head: geometries for the BodyBuilder. detail 0 far, 1 near, 2 right in front */
function headGeometries(detail, { PART, bone, hairline, lean = false }) {
  const rows = headRows(detail, lean);
  fair = true;
  const soft = headRows(detail, lean);
  fair = false;
  const skin = skinPatch(rows, soft, PART.HEAD, bone);
  ears(skin, detail);
  // (single hairs are finer than a phone's points, which draws no edges smooth: they would only be loose dots, so there hair is painted)
  return detail ? [skin, eyes(PART.EYE, bone, detail), ...(lean ? [] : [hairs(PART.STRAND, bone, detail, hairline)])].map((m) => m.geometry(m === skin)) : [skin.geometry(true)];
}

// ============================================================================
// 3. WHO THEY ARE AND WHAT THEY FEEL
// ============================================================================
// How a face differs from the mean, -1 .. 1 each: 12 numbers in the pose buffer, then what changes from moment to moment. age: 0 ten years,
// 0.25 thirty, 0.5 forty-five, 0.75 fifty-five, 1 seventy; below 0 a small child, -0.2 nine years, -0.45 five, -1 one
const FACE_KEYS = ['noseLong', 'noseWide', 'noseHigh', 'lips', 'wide', 'jaw', 'chin', 'brow', 'thin', 'eyes', 'mouthWide', 'skull'];
const LIVE_KEYS = ['smile', 'open', 'worry', 'blink', 'gazeYaw', 'gazePitch', 'wet', 'age'];
const FACE_ROWS = (FACE_KEYS.length + LIVE_KEYS.length) / 4;

// Soft pushes: [where, how wide, which way (m)] by what brings them; x counts outwards on both sides
const PUSHES = {
  noseLong: [[[0, 1.594, 0.103], [0.013, 0.013, 0.016], [0, -0.0028, 0.0048]]],
  noseWide: [[[0.0125, 1.589, 0.088], [0.0085, 0.0095, 0.015], [0.0034, 0, 0]], [[0, 1.612, 0.09], [0.012, 0.02, 0.02], [0, 0, -0.0016]]],
  noseHigh: [[[0, 1.6165, 0.0905], [0.0085, 0.0105, 0.016], [0, 0.001, 0.0036]]],
  lips: [[[0, 1.5665, 0.088], [0.021, 0.0052, 0.016], [0, 0.0011, 0.0022]], [[0, 1.554, 0.087], [0.019, 0.0058, 0.016], [0, -0.0013, 0.0026]]],
  jaw: [[[0.048, 1.55, 0.012], [0.02, 0.022, 0.036], [0.0062, -0.0022, 0]], [[0.033, 1.533, 0.045], [0.017, 0.018, 0.032], [0.0052, -0.0014, 0]]],
  chin: [[[0, 1.524, 0.078], [0.021, 0.0145, 0.03], [0, -0.0052, 0.0042]]],
  brow: [[[0.026, 1.6445, 0.076], [0.023, 0.0078, 0.026], [0, -0.0009, 0.0036]]],
  thin: [[[0.042, 1.574, 0.05], [0.016, 0.02, 0.028], [-0.0068, 0, -0.0052]], [[0.052, 1.607, 0.044], [0.02, 0.016, 0.032], [0.0015, 0.0002, 0.0014]], [[0.062, 1.662, 0.035], [0.012, 0.018, 0.028], [-0.0034, 0, 0]]],
  mouthWide: [[[0.0235, 1.56, 0.076], [0.0105, 0.011, 0.02], [0.0034, 0, -0.0009]]],
  smile: [[[0.0285, 1.561, 0.075], [0.02, 0.0165, 0.028], [0.0044, 0.0038, -0.002]], [[0.0375, 1.5915, 0.064], [0.0175, 0.0145, 0.028], [0.0018, 0.0036, 0.0046]], [[0, 1.5665, 0.088], [0.018, 0.006, 0.018], [0, 0.001, -0.0012]]],
  worry: [[[0.011, 1.6455, 0.084], [0.0095, 0.0085, 0.024], [-0.0012, 0.0036, 0.0012]], [[0.043, 1.6465, 0.064], [0.014, 0.009, 0.026], [0, -0.0022, 0]], [[0.0255, 1.5595, 0.076], [0.0095, 0.009, 0.02], [0, -0.0026, 0]]],
  open: [[[0.0245, 1.56, 0.076], [0.011, 0.012, 0.022], [-0.0042, 0, 0.0014]]]
};

/** The numbers of one person's face from what they are: `lane(salt)` is their own chance in 0..1 */
function faceOf({ outfit, origin, soft }, lane) {
  const spread = (salt, wide = 1) => (lane(salt) + lane(salt + 0.5) - 1) * wide * 1.35;
  const f = Object.fromEntries(FACE_KEYS.map((k, i) => [k, spread(300 + i * 1.7)]));
  const add = (o) => { for (const k in o) f[k] += o[k]; };
  if (origin === 'arab' || origin === 'persian') add({ noseHigh: 0.45, noseLong: 0.3, noseWide: -0.35, lips: -0.25 });
  if (origin === 'african') add({ noseWide: 1.0, noseHigh: -0.75, noseLong: -0.25, lips: 1.0, brow: -0.2 });
  if (origin === 'indian') add({ noseHigh: 0.15, lips: 0.1, wide: -0.3 });
  const child = outfit === 'girl' || outfit === 'boy', woman = soft && !child;
  let age = 0.12 + 0.55 * lane(331);
  if (child) { add({ noseLong: -0.6, noseHigh: -1.1, noseWide: 0.1, jaw: -0.25, chin: -0.8, brow: -1.2, thin: -0.8, eyes: 1.1, wide: 0.4, mouthWide: -0.55, lips: 0.05 }); age = outfit === 'girl' ? -0.24 : -0.4; }
  if (woman) { add({ noseLong: -0.1, noseHigh: -0.15, noseWide: -0.1, jaw: -0.15, chin: -0.1, brow: -1.0, thin: -0.2, eyes: 0.6, wide: -0.15, mouthWide: -0.15, lips: 0.1 }); age = 0.08 + 0.35 * lane(331) ** 2; }
  if (outfit === 'diver' || outfit === 'porter' || outfit === 'boatman') add({ thin: 0.5, brow: 0.2, eyes: -0.1 }); // thin after a summer at sea
  if (outfit === 'merchant') add({ thin: -0.7, wide: 0.3 });
  if (outfit === 'elder') { add({ thin: 0.5, brow: 0.3, noseLong: 0.5, eyes: -0.2 }); age = 1; }
  if (outfit === 'captain') age = 0.7;
  const out = FACE_KEYS.map((k) => Math.max(-1.6, Math.min(1.6, f[k])));
  return { shape: out, age };
}

/** The numbers above for the shaders, from the pose buffer: `row(i)` gives their i-th vec4 */
function faceNodes(row) {
  const all = [...FACE_KEYS, ...LIVE_KEYS], rows = Array.from({ length: FACE_ROWS }, (_, i) => row(i));
  return Object.fromEntries(all.map((k, i) => [k, rows[i >> 2]['xyzw'[i & 3]]]));
}

/**
 * Shapes a point p of the head (skin, eyes, hairs) and its normal n for the person (both are variables and are changed).
 * lids: vec2 how far it goes with the upper and the lower lid; jaw: with the jaw; ball: 1 for the eyes themselves; inner: 1 for the inside of a lid,
 * which has to stay behind the ball however narrow the eye
 */
function shapeFace(p, n, F, { lids, jaw, ball, ear, scarfed, hooded, inner }) {
  const s = sign(p.x).toVar(), q = vec3(abs(p.x), p.y, p.z).toVar(), m = vec3(n.x.mul(s), n.y, n.z).toVar();
  const at = vec3(q).toVar(), still = ball.oneMinus().toVar();
  for (const [key, list] of Object.entries(PUSHES)) {
    const much = clamp(F[key], -1.6, 1.6).mul(key === 'open' || key === 'brow' ? still : 1).toVar();
    for (const [c, w, v] of list) {
      const wide = vec3(...w), d = at.sub(vec3(...c)).div(wide).toVar();
      const g = exp(dot(d, d).negate()).mul(much).mul(v[0] ? smoothstep(0.0, 0.009, at.x) : 1).toVar(), way = vec3(...v);
      q.addAssign(way.mul(g));
      // (the surface turns against the slope of the push)
      m.addAssign(d.div(wide).mul(g.mul(key === 'smile' ? 1.2 : 2.0).mul(dot(way, n.mul(vec3(s, 1.0, 1.0))))));
    }
  }
  // The whole of it: broad or narrow in the face, high or low in the skull
  const mid = smoothstep(1.68, 1.62, at.y);
  q.x.mulAssign(F.wide.mul(0.045).mul(mid).add(1.0));
  q.y.addAssign(smoothstep(1.66, 1.75, at.y).mul(F.skull).mul(0.005));
  n.assign(normalize(vec3(m.x.mul(s), m.y, m.z)));
  // The lids turn round the balls: closed by blinking, half closed against the sun, and the upper one goes with the gaze
  const turn = (point, normal, y, z, angle) => {
    const c = cos(angle).toVar(), si = sin(angle).toVar(), dy = point.y.sub(y).toVar(), dz = point.z.sub(z).toVar();
    point.assign(vec3(point.x, dy.mul(c).sub(dz.mul(si)).add(y), dy.mul(si).add(dz.mul(c)).add(z)));
    if (normal) normal.assign(vec3(normal.x, normal.y.mul(c).sub(normal.z.mul(si)), normal.y.mul(si).add(normal.z.mul(c))));
  };
  const squint = F.smile.max(0.0).mul(0.075).add(0.065).add(F.age.max(0.0).mul(0.05)).sub(F.eyes.mul(0.06)).add(F.gazePitch.negate().mul(0.3).clamp(-0.05, 0.13)).toVar();
  const close = mix(squint, 0.71, F.blink).mul(lids.x).sub(mix(F.smile.max(0.0).mul(0.16).add(F.eyes.mul(-0.03)), 0.13, F.blink).mul(lids.y)).toVar();
  // (each lid keeps its distance from the ball, whatever the push did to it)
  const eye = vec3(EYE.x, EYE.y, EYE.z), held = lids.x.add(lids.y).clamp(0.0, 1.0).mul(inner.oneMinus()).toVar();
  turn(q, null, eye.y, eye.z, close.mul(still));
  // (a shut lid is a flat sheet between its few rows, on phones above all: the ball draws back from it, or it would show through)
  q.z.subAssign(F.blink.mul(ball).mul(smoothstep(1.585, 1.6, at.y)).mul(0.0032));
  const from0 = q.sub(eye).toVar(), r = length(from0).max(1e-5);
  q.addAssign(from0.div(r).mul(max(float(EYE.lid - 0.0006).sub(r), 0.0)).mul(held).mul(still));
  // The jaw
  turn(q, null, float(HINGE.y), float(HINGE.z), jaw.mul(F.open.max(0.0)).mul(0.3));
  // Ears lie flat under a headcloth
  q.x.assign(mix(q.x, min(q.x, 0.0765), ear.mul(scarfed)));
  // (and all a woman's cloth covers lies a little deeper, or the few flat faces of a figure far off come through it)
  const round = vec2(q.x.div(0.0665), q.y.sub(1.605).div(0.0885)), under = max(smoothstep(1.12, 1.4, length(round)), smoothstep(0.015, -0.02, q.z)).mul(hooded).mul(max(ball, ear).oneMinus()).mul(0.13).oneMinus().toVar();
  q.assign(vec3(q.x.mul(under), q.y.sub(1.605).mul(under.mul(0.4).add(0.6)).add(1.605), q.z.add(0.012).mul(under).sub(0.012)));
  // A child of one year (age below 0): the skull is large already, the face under it small and low, the eyes nearly as large as they will ever be
  const babe = F.age.negate().clamp(0.0, 1.0).toVar();
  If(babe.greaterThan(0.01), () => {
    const e = q.sub(eye).toVar(), low = float(EYE.y).sub(q.y).toVar(), high = smoothstep(1.632, 1.7, q.y).toVar();
    // (the teeth belong to the same part as the eyes, but they stay behind the lips)
    q.addAssign(e.mul(max(ball.mul(smoothstep(1.585, 1.6, at.y)), exp(dot(e, e).div(-0.0006)))).mul(babe).mul(0.24));
    const nose = vec3(q.x, q.y.sub(1.598), 0.0).div(vec3(0.013, 0.017, 1.0)).toVar(); // (hardly any of it yet)
    q.z.subAssign(exp(dot(nose, nose).negate()).mul(smoothstep(0.07, 0.1, q.z)).mul(babe).mul(0.0095));
    q.y.addAssign(babe.mul(low.clamp(0.0, 0.09).mul(0.2).add(smoothstep(1.645, 1.75, q.y).mul(0.017))));
    q.x.mulAssign(babe.mul(high).mul(0.11).add(1.0));
    q.z.addAssign(babe.mul(high.mul(smoothstep(0.03, -0.06, q.z)).mul(-0.011).add(exp(q.y.sub(1.69).div(0.026).mul(q.y.sub(1.69).div(0.026)).negate()).mul(smoothstep(0.02, 0.06, q.z)).mul(0.008))));
  });
  p.assign(vec3(q.x.mul(s), q.y, q.z));
}

// ============================================================================
// 4. THE SKIN CLOSE UP: LINES, PORES, BLOOD
// ============================================================================
// Two tiles of 21 cm round the face by 21 cm up it, a face without a line and one of seventy. R, G: slope of the lines; B: how deep a place lies; A: how much blood and sun shows
const SKIN = { size: 0.21, y: 1.495 };
function faceTile(n) {
  const h = new Float32Array(n * n), young = new Float32Array(n * n), random = mulberry32(1911), S = SKIN.size;
  const cells = Array.from({ length: 64 * 64 }, () => random());
  const noise = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, f = u * u * (3 - 2 * u), g = v * v * (3 - 2 * v), at = (a, b) => cells[(b & 63) * 64 + (a & 63)];
    return lerp(lerp(at(i, j), at(i + 1, j), f), lerp(at(i, j + 1), at(i + 1, j + 1), f), g);
  };
  // Lines: [from, to, width, depth], with a little unrest; x outwards on both sides
  const lines = [];
  for (let i = 0; i < 5; i++) lines.push([[0, 1.6635 + i * 0.0083], [0.048 - i * 0.003, 1.6625 + i * 0.0083], 0.0013, 0.00052]);
  lines.push([[0.0062, 1.637], [0.0072, 1.6555], 0.0014, 0.00045], [[0, 1.6395], [0.009, 1.6385], 0.0012, 0.0003]);
  for (const [dx, dy] of [[0.019, 0.009], [0.021, 0.001], [0.019, -0.008], [0.014, -0.014]]) lines.push([[0.05, 1.627 + dy * 0.25], [0.05 + dx, 1.627 + dy], 0.0011, 0.0006]);
  lines.push([[0.02, 1.5915], [0.0315, 1.572], 0.0036, 0.0012], [[0.0315, 1.572], [0.0355, 1.558], 0.0034, 0.0008], [[0.0285, 1.554], [0.0325, 1.539], 0.0024, 0.0007]);
  for (const [r, deep] of [[0.0165, 0.00045], [0.0205, 0.0003], [0.0245, 0.0002]]) for (let i = 0; i < 6; i++) {
    const a0 = -2.7 + i * 0.36, a1 = a0 + 0.36, at = (a) => [EYE.x + Math.cos(a) * r * 1.1, EYE.y + 0.002 + Math.sin(a) * r * 0.86];
    lines.push([at(a0), at(a1), 0.0014, deep]);
  }
  // (each line is drawn into the little of the tile that it crosses, on both sides)
  for (const [[ax, ay], [bx, by], wide, deep] of lines) {
    const reach = wide * 2.5 + 0.0012, ux = bx - ax, uy = by - ay, x1 = Math.max(ax, bx) + reach, x0 = Math.max(0, Math.min(ax, bx) - reach), place = (v, of) => Math.max(0, Math.min(n - 1, Math.round((v / S + of) * n)));
    const j0 = place(Math.min(ay, by) - reach - SKIN.y, 0), j1 = place(Math.max(ay, by) + reach - SKIN.y, 0);
    for (const [i0, i1] of x0 > 0 ? [[place(-x1, 0.5), place(-x0, 0.5)], [place(x0, 0.5), place(x1, 0.5)]] : [[place(-x1, 0.5), place(x1, 0.5)]]) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = Math.abs((i / n - 0.5) * S) - ax, py = SKIN.y + (j / n) * S + (noise(i * 0.05, j * 0.05) - 0.5) * 0.0022 - ay;
      const t = clamp01((px * ux + py * uy) / (ux * ux + uy * uy)), d2 = (px - ux * t) ** 2 + (py - uy * t) ** 2;
      if (d2 < wide * wide * 6) h[j * n + i] -= deep * Math.exp(-d2 / (wide * wide * 0.7)) * smooth(0, 0.25, t + 0.12) * smooth(1.1, 0.8, t);
    }
  }
  // (what depends on how far out or how far up alone is worked out once for a column or a row)
  const tone = new Float32Array(n * n), over = (make) => Float32Array.from({ length: n }, (_, i) => make(i)), U = over((i) => Math.abs((i / n - 0.5) * S)), Y = over((j) => SKIN.y + (j / n) * S);
  const [uCheek, uNose, uEye] = [[0.042, 0.022], [0, 0.014], [0.032, 0.017]].map(([at, wide]) => over((i) => bell(U[i], at, wide))), [yCheek, yNose, yBrow, yEye, yJaw] = [[1.592, 0.02], [1.597, 0.02], [1.665, 0.02], [1.621, 0.013], [1.545, 0.02]].map(([at, wide]) => over((j) => bell(Y[j], at, wide)));
  let freckles = 0; // (worked out for every other point)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = U[i], y = Y[j];
    let v = 0;
    // the fold over the upper lid, small upright lines in the lips
    const k = (u - EYE.x) / EYE.half;
    if (Math.abs(k) < 1.15 && y > EYE.y && y < EYE.y + 0.02) v -= 0.0006 * bell(y, lidsMeet(k) + upper(u) + 0.0046 - 0.0012 * k * k, 0.0011) * smooth(1.15, 0.8, Math.abs(k));
    if (u < MOUTH.half && Math.abs(y - MOUTH.y) < 0.012 && y < lipTop(u) && y > lipLow(u)) v += 0.00004 * Math.sin(u * 2900 + noise(i * 0.3, j * 0.04) * 5) * smooth(0, 0.003, Math.min(lipTop(u) - y, y - lipLow(u)));
    v += (noise(i * 0.42, j * 0.42) - 0.5) * 0.00016 + (noise(i * 0.95 + 9, j * 0.95) - 0.5) * 0.0001; // pores
    young[j * n + i] = v;
    h[j * n + i] += v;
    // Blood near the surface: cheeks, nose, ears; sun: the bridge of the nose, cheekbones and brow; and freckles of both
    if (!(i & 1)) freckles = (noise(i * 0.022, j * 0.022) - 0.5) * 0.1 + (noise(i * 0.09, j * 0.09) - 0.5) * 0.07;
    tone[j * n + i] = 0.5 + 0.2 * uCheek[i] * yCheek[j] + 0.13 * uNose[i] * yNose[j] + 0.04 * yBrow[j] - 0.04 * yJaw[j] + freckles;
  }
  const byte = (v) => Math.round(255 * clamp01(v)), step1 = S / n;
  return [young, h].map((from, old) => {
    const data = new Uint8Array(n * n * 4), at = (x, y) => from[Math.max(0, Math.min(n - 1, y)) * n + Math.max(0, Math.min(n - 1, x))];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const su = (at(i + 1, j) - at(i - 1, j)) / (2 * step1), sv = (at(i, j + 1) - at(i, j - 1)) / (2 * step1), k = j * n + i;
      const mean = (at(i - 4, j) + at(i + 4, j) + at(i, j - 4) + at(i, j + 4)) / 4;
      data[k * 4] = byte(su * 0.5 + 0.5);
      data[k * 4 + 1] = byte(sv * 0.5 + 0.5);
      data[k * 4 + 2] = byte(0.75 + (from[k] - mean) / 0.0012);
      data[k * 4 + 3] = byte(tone[k] - old * 0.13 * uEye[i] * yEye[j]);
    }
    return data;
  });
}

// ============================================================================
// 5. PAINT
// ============================================================================
const softly = (a, b, x) => smoothstep(float(a), float(b), x);
/** How much of a point of the face is lip, 0..1 */
function lipMask(q) {
  const x = abs(q.x), k = x.div(MOUTH.half).toVar(), dy = q.y.sub(MOUTH.y).add(k.mul(k).mul(-0.0006)).toVar(), in1 = k.min(1.0);
  const top = in1.pow(1.6).oneMinus().mul(0.0087).sub(exp(x.div(0.0032).mul(x.div(0.0032)).negate()).mul(0.0011)), low = in1.pow(2.4).oneMinus().mul(0.0092);
  return softly(0.0009, -0.0011, dy.sub(top)).mul(softly(0.001, -0.0012, dy.negate().sub(low))).mul(smoothstep(1.04, 0.9, k)).mul(smoothstep(0.04, 0.06, q.z));
}

/** The ball of an eye: q its point, looking `yaw` to the left and `pitch` up; returns { colour, iris 0..1 } */
function eyeColour(q, yaw, pitch, soft, fine) {
  const s = sign(q.x), d = normalize(vec3(q.x.sub(s.mul(EYE.x)), q.y.sub(EYE.y), q.z.sub(EYE.z))).toVar();
  const y = yaw.sub(s.mul(0.03)), look = vec3(sin(y).mul(cos(pitch)), sin(pitch), cos(y).mul(cos(pitch)));
  const off = length(d.sub(look)).toVar(); // radians from the middle of the pupil
  const w = float(0.05).toVar();
  const iris = smoothstep(float(0.5).add(w), float(0.5).sub(w), off).toVar(), pupil = smoothstep(0.21, 0.16, off);
  const ring = smoothstep(0.34, 0.5, off), rays = sin(d.x.sub(look.x).atan(d.y.sub(look.y)).mul(23.0)).mul(0.14).mul(fine).add(1.0);
  const brown = mix(vec3(0.085, 0.043, 0.02), vec3(0.02, 0.012, 0.008), ring).mul(rays);
  const white = mix(vec3(0.5, 0.475, 0.445), vec3(0.42, 0.33, 0.285), smoothstep(0.75, 1.3, abs(d.x)).mul(0.3));
  // (a soft light in it, of the sky or of a door that stands open: it does not turn with the eye)
  const light = smoothstep(0.13, 0.03, length(d.sub(normalize(vec3(sin(y).mul(0.55).sub(0.15), sin(pitch).mul(0.5).add(0.17), 1.0))))).mul(iris.mul(0.6).add(0.4));
  // (the lid and the brow shade the upper half of the ball)
  return { colour: mix(white, mix(brown, vec3(0.004), pupil), iris).mul(smoothstep(0.55, -0.1, d.y).mul(0.5).add(0.5)).add(vec3(0.26, 0.27, 0.28).mul(light)), iris };
}

export { openNormal, overSkin, EYE, MOUTH, SKIN, KIND, FACE_KEYS, LIVE_KEYS, FACE_ROWS, faceOf, faceNodes, shapeFace, headGeometries, faceTile, lipMask, eyeColour };
