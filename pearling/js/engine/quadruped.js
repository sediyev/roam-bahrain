import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, color, float, int, ivec4, mat3, normalGeometry, normalLocal, normalView, normalWorldGeometry, positionGeometry, positionViewDirection, varying, vec2, vec3, vec4, vertexStage,
  abs, clamp as clampNode, dot, floor, fract, fwidth, length, max, min, mix, mod, normalize, select, sign, sin, smoothstep, step
} from 'three/tsl';
import { bumpNormal, skyUniforms, tableCell, tableNoise } from './shading.js';
import { periodMaterial } from './surfaces.js';

// One four-legged animal that is a riding donkey, a pack donkey or a light Arab horse, by its numbers.
//
// The body is one closed skin. Its shape is written down as a field: a loft for the trunk and one for the head, and muscles, bones and
// hollows that flow into them. A net of rings (round the trunk, the neck and the head, and down each leg, sewn in where the leg leaves
// the body) is drawn tight onto that field, so that the triangles stand where joints bend, the shading comes from the field itself
// and a plain net for afar is the same animal with fewer rings.
//
// Metres in the bind pose; x to the animal's left, y up from the ground, z to the front. The proportions are those of a square standing
// Arab of 1.45 m and of a donkey of 1.27 m: "The white donkeys of Bahrain attain a height of 12 to 13 hands, while the larger of the
// common sort range from 10 to 12 hands" (Lorimer, Gazetteer of the Persian Gulf), 1.22 to 1.32 m and 1.02 to 1.22 m.

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ============================================================================
// 1. BONES
// ============================================================================
const FORE = { SHOULDER: 0, ARM: 1, FOREARM: 2, CANNON: 3, PASTERN: 4, HOOF: 5 }, HIND = { THIGH: 0, SHANK: 1, CANNON: 2, PASTERN: 3, HOOF: 4 };
const BONE = {
  BACK: 0, PELVIS: 1, CHEST: 2, NECK1: 3, NECK2: 4, NECK3: 5, HEAD: 6, EAR: 7, /* 8: right */ TAIL: 9, /* .. 12 */ FORE: 13, /* 6 left, 6 right */
  HIND: 25, /* 5 left, 5 right */ LOAD: 35, /* 36: right */ REIN: 37, REIN_END: 38
};
const BONES = 39;
const mirrored = (b) => {
  if (b === 7 || b === 35) return b + 1;
  if (b >= 13 && b < 19) return b + 6;
  if (b >= 25 && b < 30) return b + 5;
  return b;
};

// Where the joints are, [x, y, z] of the left side
const KINDS = {
  horse: {
    joints: {
      back: [0, 1.27, -0.08], pelvis: [0, 1.29, -0.36], chest: [0, 1.26, 0.18], neck1: [0, 1.25, 0.43], neck2: [0, 1.46, 0.61], neck3: [0, 1.65, 0.765], head: [0, 1.815, 0.895],
      blade: [0.07, 1.34, 0.35], shoulder: [0.135, 1.02, 0.585], elbow: [0.135, 0.865, 0.385], knee: [0.12, 0.455, 0.42], fetlock: [0.115, 0.195, 0.412], coronet: [0.115, 0.086, 0.476],
      hip: [0.135, 1.17, -0.5], stifle: [0.155, 0.865, -0.355], hock: [0.125, 0.545, -0.665], hindFetlock: [0.12, 0.2, -0.675], hindCoronet: [0.12, 0.088, -0.61]
    },
    // [z, back, belly, half width, height of the widest, how square above, below]
    trunk: [
      [-0.72, 1.3, 1.06, 0.08, 1.18, 2, 2], [-0.6, 1.385, 0.99, 0.155, 1.2, 2.1, 2], [-0.46, 1.432, 0.955, 0.185, 1.2, 2.2, 2], [-0.32, 1.424, 0.93, 0.19, 1.18, 2.2, 2],
      [-0.18, 1.396, 0.885, 0.22, 1.14, 2.15, 2], [0, 1.374, 0.832, 0.262, 1.09, 2.05, 2.05], [0.15, 1.388, 0.803, 0.258, 1.07, 1.8, 2.1], [0.28, 1.435, 0.797, 0.212, 1.07, 1.5, 2.1],
      [0.4, 1.435, 0.812, 0.165, 1.06, 1.5, 2], [0.52, 1.34, 0.86, 0.135, 1.05, 1.7, 2], [0.63, 1.2, 0.935, 0.095, 1.06, 2, 2]
    ],
    // [crest z, y, throat z, y, half width]
    neck: [[0.31, 1.44, 0.63, 1.04, 0.15], [0.47, 1.545, 0.69, 1.23, 0.105], [0.655, 1.735, 0.765, 1.42, 0.078], [0.8, 1.865, 0.83, 1.585, 0.066], [0.905, 1.91, 0.88, 1.66, 0.066]],
    // From the poll to the lips: [along, forehead, jaw, half width, how square]
    head: {
      from: [1.865, 0.925], to: [1.432, 1.262],
      rows: [[0, 0.045, -0.09, 0.058, 2.2], [0.12, 0.068, -0.136, 0.078, 2.3], [0.26, 0.078, -0.162, 0.09, 2.4], [0.4, 0.068, -0.142, 0.08, 2.4], [0.55, 0.05, -0.102, 0.058, 2.3],
        [0.7, 0.044, -0.076, 0.047, 2.2], [0.84, 0.05, -0.066, 0.05, 2.2], [0.94, 0.046, -0.064, 0.05, 2.2], [1.0, 0.03, -0.05, 0.042, 2]],
      eye: [0.3, 0.018, 0.0835, 0.0215], nostril: [0.93, 0.012, 0.045], ear: [0.03, 0.055, 0.042]
    },
    bulk: 1, bony: 1, hoof: [0.053, 0.06, 0.082], withers: [1.45, 0.3],
    ring: [ // the rings round trunk, neck and head: [z, y of the middle, pitch of its axis, opening (90: flat), kept from afar]
      [-0.52, 1.17, 0, 14, 0], [-0.52, 1.17, 0, 32, 1], [-0.52, 1.17, 0, 50, 0], [-0.52, 1.17, 0, 70, 1], [-0.52, 1.17, 0, 90, 0],
      [-0.44, 1.17, 0, 90, 1], [-0.36, 1.16, 0, 90, 0], [-0.28, 1.15, 0, 90, 1], [-0.19, 1.13, 0, 90, 0], [-0.1, 1.11, 0, 90, 1], [0, 1.1, 0, 90, 0], [0.1, 1.09, 0, 90, 1],
      [0.19, 1.09, 0, 90, 0], [0.265, 1.1, 0, 90, 1], [0.33, 1.11, 0, 90, 0], [0.39, 1.13, 5, 90, 1], [0.44, 1.15, 14, 90, 0], [0.475, 1.18, 23, 90, 1],
      [0.505, 1.215, 31, 90, 0], [0.535, 1.26, 38, 90, 1], [0.57, 1.315, 44, 90, 0], [0.61, 1.375, 49, 90, 0], [0.655, 1.44, 52, 90, 1], [0.7, 1.51, 53, 90, 0], [0.745, 1.575, 52, 90, 1],
      [0.785, 1.63, 47, 90, 0], [0.82, 1.67, 38, 90, 1], [0.848, 1.698, 25, 90, 0], [0.87, 1.713, 11, 90, 0], [0.89, 1.72, -3, 90, 1], [0.912, 1.72, -17, 90, 0], [0.938, 1.712, -30, 90, 0], [0.968, 1.695, -42, 90, 1]
    ]
  },
  donkey: {
    joints: {
      back: [0, 1.13, -0.07], pelvis: [0, 1.14, -0.31], chest: [0, 1.12, 0.155], neck1: [0, 1.1, 0.36], neck2: [0, 1.215, 0.52], neck3: [0, 1.33, 0.66], head: [0, 1.435, 0.775],
      blade: [0.055, 1.17, 0.29], shoulder: [0.11, 0.9, 0.475], elbow: [0.11, 0.76, 0.32], knee: [0.1, 0.405, 0.345], fetlock: [0.097, 0.172, 0.34], coronet: [0.097, 0.079, 0.388],
      hip: [0.11, 1.045, -0.43], stifle: [0.128, 0.77, -0.3], hock: [0.1, 0.49, -0.565], hindFetlock: [0.097, 0.178, -0.575], hindCoronet: [0.097, 0.081, -0.527]
    },
    trunk: [
      [-0.62, 1.145, 0.93, 0.065, 1.04, 2, 2], [-0.52, 1.22, 0.875, 0.115, 1.06, 1.8, 2], [-0.4, 1.268, 0.845, 0.142, 1.05, 1.7, 2], [-0.27, 1.26, 0.815, 0.158, 1.03, 1.75, 2],
      [-0.15, 1.243, 0.77, 0.195, 1.0, 1.9, 2.05], [0, 1.234, 0.724, 0.232, 0.95, 1.85, 2.1], [0.13, 1.24, 0.708, 0.225, 0.94, 1.75, 2.1], [0.24, 1.256, 0.712, 0.182, 0.94, 1.6, 2.1],
      [0.34, 1.245, 0.725, 0.14, 0.94, 1.6, 2], [0.43, 1.17, 0.765, 0.112, 0.93, 1.8, 2], [0.52, 1.05, 0.83, 0.08, 0.93, 2, 2]
    ],
    neck: [[0.26, 1.25, 0.52, 0.93, 0.115], [0.41, 1.305, 0.585, 1.06, 0.08], [0.57, 1.395, 0.665, 1.175, 0.06], [0.705, 1.485, 0.735, 1.27, 0.054], [0.79, 1.53, 0.775, 1.32, 0.055]],
    head: {
      from: [1.486, 0.81], to: [1.098, 1.166],
      rows: [[0, 0.045, -0.08, 0.054, 2.2], [0.12, 0.072, -0.124, 0.072, 2.3], [0.27, 0.08, -0.155, 0.084, 2.4], [0.41, 0.073, -0.138, 0.075, 2.4], [0.55, 0.06, -0.106, 0.058, 2.3],
        [0.7, 0.053, -0.083, 0.049, 2.2], [0.84, 0.054, -0.071, 0.051, 2.2], [0.94, 0.048, -0.064, 0.05, 2.2], [1.0, 0.03, -0.05, 0.042, 2]],
      eye: [0.3, 0.022, 0.078, 0.0195], nostril: [0.92, 0.014, 0.044], ear: [0.0, 0.05, 0.042]
    },
    bulk: 0.84, bony: 0.86, hoof: [0.042, 0.05, 0.078], withers: [1.27, 0.25],
    ring: [
      [-0.45, 1.04, 0, 14, 0], [-0.45, 1.04, 0, 32, 1], [-0.45, 1.04, 0, 50, 0], [-0.45, 1.04, 0, 70, 1], [-0.45, 1.04, 0, 90, 0],
      [-0.38, 1.035, 0, 90, 1], [-0.31, 1.03, 0, 90, 0], [-0.24, 1.02, 0, 90, 1], [-0.16, 1.0, 0, 90, 0], [-0.08, 0.98, 0, 90, 1], [0, 0.97, 0, 90, 0], [0.085, 0.965, 0, 90, 1],
      [0.16, 0.965, 0, 90, 0], [0.22, 0.97, 0, 90, 1], [0.275, 0.98, 4, 90, 0], [0.325, 0.99, 9, 90, 1], [0.365, 1.0, 14, 90, 0], [0.395, 1.02, 19, 90, 1],
      [0.42, 1.045, 24, 90, 0], [0.45, 1.075, 29, 90, 1], [0.485, 1.11, 34, 90, 0], [0.525, 1.15, 37, 90, 0], [0.57, 1.19, 39, 90, 1], [0.615, 1.235, 40, 90, 0], [0.655, 1.275, 38, 90, 1],
      [0.692, 1.306, 33, 90, 0], [0.725, 1.331, 24, 90, 1], [0.752, 1.347, 13, 90, 0], [0.777, 1.355, 1, 90, 0], [0.801, 1.356, -11, 90, 1], [0.827, 1.35, -23, 90, 0], [0.849, 1.344, -33, 90, 0], [0.869, 1.333, -43, 90, 1]
    ]
  }
};

// ============================================================================
// 2. THE FIELD: BELOW 0 INSIDE THE ANIMAL, ABOVE IT OUTSIDE
// ============================================================================
// Rows of numbers over their first column, smoothly between them
function table(rows) {
  const n = rows.length, m = rows[0].length, out = new Float64Array(m);
  const slope = rows.map((r, i) => {
    const a = rows[Math.max(0, i - 1)], b = rows[Math.min(n - 1, i + 1)];
    return r.map((_, k) => (b[k] - a[k]) / (b[0] - a[0] || 1));
  });
  return (x) => {
    x = clamp(x, rows[0][0], rows[n - 1][0]);
    let i = 0;
    while (i < n - 2 && x > rows[i + 1][0]) i++;
    const a = rows[i], b = rows[i + 1], h = b[0] - a[0], t = (x - a[0]) / h, t2 = t * t, t3 = t2 * t;
    for (let k = 0; k < m; k++) out[k] = (2 * t3 - 3 * t2 + 1) * a[k] + (t3 - 2 * t2 + t) * h * slope[i][k] + (3 * t2 - 2 * t3) * b[k] + (t3 - t2) * h * slope[i + 1][k];
    return out;
  };
}

/** A body along a straight axis in the middle plane, its sections by table: [along (metres), top, bottom, half width, widest, square above, below] */
function loft([ay, az], [dy, dz], rows, k) {
  const at = table(rows), first = rows[0][0], last = rows[rows.length - 1][0];
  return {
    k, centre: null, reach: 0,
    f(x, y, z) {
      const s = (y - ay) * dy + (z - az) * dz, h = (y - ay) * dz - (z - az) * dy, [, top, bottom, w, mid, up, down] = at(s);
      const over = h > mid, tall = over ? top - mid : mid - bottom, e = over ? up : down;
      const d = (((Math.abs(x) / w) ** e + (Math.abs(h - mid) / tall) ** e) ** (1 / e) - 1) * Math.min(w, tall);
      const off = s < first ? first - s : s > last ? s - last : 0;
      return off ? Math.hypot(Math.max(d, -0.02) + 0.02, off) - 0.02 : d;
    }
  };
}

/** An egg: middle, half axes, turned round x (pitch), y (yaw) and z (roll); cut: takes away instead */
function egg(centre, r, k, { pitch = 0, yaw = 0, roll = 0, cut = false } = {}) {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ')).elements, [cx, cy, cz] = centre, [rx, ry, rz] = r;
  return {
    k, cut, centre, reach: Math.max(...r),
    f(x, y, z) {
      x -= cx; y -= cy; z -= cz;
      const a = (m[0] * x + m[1] * y + m[2] * z) / rx, b = (m[4] * x + m[5] * y + m[6] * z) / ry, c = (m[8] * x + m[9] * y + m[10] * z) / rz;
      const l = Math.sqrt(a * a + b * b + c * c), g = Math.sqrt((a / rx) ** 2 + (b / ry) ** 2 + (c / rz) ** 2);
      return g < 1e-9 ? -Math.min(rx, ry, rz) : l * (l - 1) / g;
    }
  };
}

/** A limb from a to b, its radius going from ra to rb; flat: how wide it is (x) for its depth */
function limb(a, b, ra, rb, k, { flat = 1, cut = false } = {}) {
  const bx = (b[0] - a[0]) / flat, by = b[1] - a[1], bz = b[2] - a[2], l2 = bx * bx + by * by + bz * bz;
  return {
    k, cut, centre: a.map((v, i) => (v + b[i]) / 2), reach: Math.sqrt(l2) / 2 + Math.max(ra, rb),
    f(x, y, z) {
      const px = (x - a[0]) / flat, py = y - a[1], pz = z - a[2], t = clamp((px * bx + py * by + pz * bz) / l2);
      const qx = px - bx * t, qy = py - by * t, qz = pz - bz * t, l = Math.sqrt(qx * qx + qy * qy + qz * qz) || 1e-6;
      // (scaled back where the nearest way out is sideways)
      return (l - ra - (rb - ra) * t) * (flat < 1 ? lerp(1, flat, Math.abs(qx) / l) : 1);
    }
  };
}

const mirror = (s) => {
  const { f, centre } = s;
  return { ...s, centre: centre && [-centre[0], centre[1], centre[2]], f: (x, y, z) => f(-x, y, z) };
};

/** All of them as one: shapes flow into each other over `k` metres */
function field(shapes) {
  for (const s of shapes) if (s.centre) [s.cx, s.cy, s.cz] = s.centre;
  return (x, y, z) => {
    let d = 1e3;
    for (let i = 0; i < shapes.length; i++) {
      const s = shapes[i], k = s.k;
      if (s.centre) { // (what is too far away to matter is left out)
        const a = x - s.cx, b = y - s.cy, c = z - s.cz, far = a * a + b * b + c * c, r = s.reach + k + (s.cut ? Math.max(-d, 0) : d);
        if (r <= 0 || far > r * r) continue;
      }
      const e = s.f(x, y, z);
      if (s.cut) {
        const h = Math.max(k - Math.abs(d + e), 0) / k;
        d = Math.max(d, -e) + h * h * k * 0.25;
      } else {
        const h = Math.max(k - Math.abs(d - e), 0) / k;
        d = Math.min(d, e) - h * h * k * 0.25;
      }
    }
    return d;
  };
}

/** The shapes of an animal: { whole, trunk (without the legs below the body), fore, hind (one leg by itself) } */
function anatomy(kind) {
  const { joints: J, bulk: B, bony: N, trunk, neck, head } = KINDS[kind], horse = kind === 'horse';
  const off = (p, x, y, z) => [p[0] + x * B, p[1] + y * B, p[2] + z * B], fine = (p, x, y, z) => [p[0] + x * N, p[1] + y * N, p[2] + z * N], mid = (p, q, t) => p.map((v, i) => lerp(v, q[i], t));
  const body = loft([0, 0], [0, 1], trunk, 0.06), T = table(trunk);
  const necks = neck.slice(1).map((b, i) => {
    const a = neck[i], C = (r) => [0, (r[1] + r[3]) / 2, (r[0] + r[2]) / 2], R = (r) => Math.hypot(r[0] - r[2], r[1] - r[3]) / 2;
    return limb(C(a), C(b), R(a), R(b), 0.045, { flat: (a[4] / R(a) + b[4] / R(b)) / 2 });
  });
  // The head's own frame: along it, towards the forehead, to the side
  const { from, to } = head, long = Math.hypot(to[0] - from[0], to[1] - from[1]), dy = (to[0] - from[0]) / long, dz = (to[1] - from[1]) / long;
  const H = (s, h, x) => [x, from[0] + dy * s * long + dz * h, from[1] + dz * s * long - dy * h], tilt = Math.atan2(-dy, dz);
  const skull = loft(from, [dy, dz], head.rows.map(([s, top, bottom, w, e]) => [s * long, top, bottom, w, lerp(bottom, top, 0.56), e, e]), 0.035);
  const [es, eh, ex, er] = head.eye, [ns, nh, nx] = head.nostril;
  const face = [
    egg(H(0.23, -0.075, 0.062), [0.03, 0.068, 0.07], 0.03, { pitch: tilt }), // the cheek
    limb(H(0.36, -0.02, 0.07), H(0.6, -0.012, 0.045), 0.012, 0.008, 0.03), // the ridge under the eye
    egg(H(es - 0.03, eh + 0.026, ex - 0.012), [0.02, 0.016, 0.034], 0.02, { pitch: tilt }), // the brow
    egg(H(es, eh - 0.002, ex + 0.012), [0.018, 0.0165, 0.024], 0.016, { pitch: tilt, cut: true }),
    egg(H(es - 0.13, eh + 0.028, ex - 0.006), [0.012, 0.016, 0.028], 0.03, { pitch: tilt, cut: true }), // the hollow over it
    egg(H(ns, nh + 0.004, nx - 0.012), [0.018, 0.026, 0.032], 0.02, { pitch: tilt }), // the wings of the nostrils
    egg(H(ns + 0.012, nh, nx + 0.012), [0.013, 0.012, 0.022], 0.012, { pitch: tilt + 0.5, cut: true }),
    egg(H(0.93, -0.048, 0.014), [0.032, 0.024, 0.04], 0.025, { pitch: tilt }), // lips
    limb(H(0.985, -0.022, 0.05), H(0.82, -0.034, 0.052), 0.005, 0.003, 0.012, { cut: true }), // the corner of the mouth
    limb(H(0.45, -0.115, 0.03), H(0.18, -0.13, 0.045), 0.022, 0.03, 0.03) // the bars of the jaw
  ];
  const shoulder = [
    limb(off(J.blade, 0.035, -0.02, 0.02), off(J.shoulder, -0.005, 0.03, -0.02), 0.115 * B, 0.075 * B, 0.075, { flat: 0.55 }), // the blade and what lies on it
    limb(off(J.blade, 0.06, -0.12, -0.07), off(J.elbow, 0.018, 0.05, -0.005), 0.085 * B, 0.062 * B, 0.06, { flat: 0.62 }), // the triceps
    egg(off(J.shoulder, 0.0, -0.01, 0.02), [0.06 * B, 0.07 * B, 0.06 * B], 0.05),
    limb(off(J.shoulder, -0.062, 0.0, 0.022), off(J.elbow, -0.045, 0.02, 0.05), 0.064 * B, 0.055 * B, 0.1), // the breast
    egg(off(J.elbow, 0.005, 0.035, -0.045), [0.026 * B, 0.036 * B, 0.03 * B], 0.035), // the point of the elbow
    limb(off(J.shoulder, 0.0, 0.05, 0.03), [0.06 * B, neck[2][3] + 0.05, neck[2][2] - 0.035], 0.06 * B, 0.035 * B, 0.07) // the muscle down the side of the neck
  ];
  const w = (z) => T(z)[3];
  const low = mid(J.stifle, J.hock, 0.62).map((v, i) => v + [0, 0.035, -0.05][i] * B), ham = mid(off(J.hip, -0.012, -0.02, -0.17), low, 0.5);
  const haunch = [
    egg([J.hip[0] * 0.88, J.hip[1] + (horse ? 0.09 : 0.055), J.hip[2] + 0.02], [0.115 * B, 0.145 * B, 0.225 * B], 0.08, { pitch: 0.12, roll: horse ? 0 : 0.25 }),
    egg([w(J.pelvis[2]) * 0.93, J.hip[1] + (horse ? 0.105 : 0.1), J.pelvis[2] + (horse ? 0.105 : 0.085)], [0.026, 0.034, 0.05], horse ? 0.09 : 0.06), // the point of the hip
    limb(off(J.hip, 0.0, -0.02, 0.0), off(J.stifle, 0.0, 0.0, -0.02), 0.15 * B, 0.09 * B, 0.08, { flat: 0.66 }), // the thigh
    limb(off(J.hip, -0.02, -0.02, -0.17), ham, 0.078 * B, 0.066 * B, 0.06, { flat: 0.8 }), limb(ham, low, 0.066 * B, 0.036 * B, 0.05, { flat: 0.75 }), // down the back of it
    limb(mid(J.stifle, ham, 0.6), mid(J.stifle, low, 0.72), 0.105 * B, 0.055 * B, 0.05, { flat: 0.6 }), // and between the two
    egg(off(J.stifle, 0.005, 0.01, 0.03), [0.05 * B, 0.062 * B, 0.05 * B], 0.05),
    limb(off(J.stifle, -0.005, 0.06, 0.05), [w(J.back[2]) * 0.72, J.stifle[1] + 0.075, J.back[2] - 0.1], 0.028 * B, 0.03 * B, 0.12) // the fold of the flank
  ];
  const toe = (c, b, side) => limb(fine(c, 0, 0.002, -0.004), fine(b, 0, 0, 0.012), 0.037 * N, 0.03 * N, 0.022);
  const foreleg = [
    limb(off(J.elbow, 0, 0, 0.012), mid(J.elbow, J.knee, 0.45).map((v, i) => v + [0, 0, 0.004][i]), 0.078 * B, 0.05 * B, 0.05, { flat: 0.8 }),
    limb(mid(J.elbow, J.knee, 0.4), fine(J.knee, 0, 0.03, 0), 0.05 * B, 0.034 * N, 0.03),
    limb(off(J.elbow, 0.012, -0.05, 0.035), fine(J.knee, 0.002, 0.07, 0.014), 0.036 * B, 0.017 * N, 0.03), // the muscle at the front of it
    egg(fine(J.knee, 0, 0.012, 0.007), [0.039 * N, 0.052 * N, 0.036 * N], 0.03), egg(fine(J.knee, 0, -0.026, 0.004), [0.035 * N, 0.036 * N, 0.033 * N], 0.03),
    egg(fine(J.knee, 0.004, 0.014, -0.036), [0.014 * N, 0.024 * N, 0.018 * N], 0.02), // the bone behind the knee
    limb(fine(J.knee, 0, -0.03, 0.006), fine(J.fetlock, 0, 0.02, 0.006), 0.026 * N, 0.0235 * N, 0.02), // shin and tendon
    limb(fine(J.knee, 0, -0.04, -0.028), fine(J.fetlock, 0, 0.02, -0.024), 0.0135 * N, 0.0145 * N, 0.018),
    egg(fine(J.fetlock, 0, 0, 0), [0.034 * N, 0.036 * N, 0.035 * N], 0.02), egg(fine(J.fetlock, 0, -0.008, -0.028), [0.026 * N, 0.024 * N, 0.018 * N], 0.02),
    toe(J.coronet, J.fetlock)
  ];
  const hindleg = [
    limb(off(J.stifle, -0.005, -0.01, -0.035), mid(J.stifle, J.hock, 0.6), 0.08 * B, 0.046 * B, 0.05, { flat: 0.82 }),
    limb(mid(J.stifle, J.hock, 0.5), fine(J.hock, 0, 0.03, 0.02), 0.05 * B, 0.031 * N, 0.035),
    limb(low, fine(J.hock, 0, 0.066, -0.064), 0.034 * B, 0.0145 * N, 0.022), limb(mid(low, J.stifle, 0.2), fine(J.hock, 0, 0.05, -0.03), 0.036 * B, 0.03 * N, 0.03, { flat: 0.5 }), // the tendon to the point of the hock
    egg(fine(J.hock, 0, 0.0, 0.004), [0.038 * N, 0.05 * N, 0.042 * N], 0.024), egg(fine(J.hock, 0, -0.035, 0.0), [0.034 * N, 0.036 * N, 0.037 * N], 0.02),
    limb(fine(J.hock, 0, -0.02, -0.036), fine(J.hock, 0, 0.06, -0.066), 0.021 * N, 0.0195 * N, 0.018),
    limb(fine(J.hock, 0, -0.04, -0.008), fine(J.hindFetlock, 0, 0.02, 0.006), 0.029 * N, 0.025 * N, 0.02),
    limb(fine(J.hock, 0, -0.04, -0.044), fine(J.hindFetlock, 0, 0.02, -0.026), 0.0145 * N, 0.015 * N, 0.018),
    egg(fine(J.hindFetlock, 0, 0, 0), [0.035 * N, 0.037 * N, 0.036 * N], 0.02), egg(fine(J.hindFetlock, 0, -0.008, -0.029), [0.027 * N, 0.024 * N, 0.018 * N], 0.02),
    toe(J.hindCoronet, J.hindFetlock)
  ];
  const middle = [
    egg([0, (horse ? 1.0 : 0.885), (horse ? 0.66 : 0.535)], [0.008, 0.09 * B, 0.022], 0.05, { cut: true }), // between the breasts
    egg([0, J.hip[1] - 0.05, J.hip[2] - 0.29 * B], [0.01, 0.15 * B, 0.05 * B], 0.05, { cut: true }) // and the buttocks
  ];
  const both = (list) => list.flatMap((s) => [s, mirror(s)]);
  const core = [body, ...necks, skull, ...both(shoulder), ...both(haunch), ...both(face), ...middle];
  return { whole: field([...core, ...both(foreleg), ...both(hindleg)]), trunk: field(core), fore: field([...foreleg, shoulder[1]]), hind: field([...hindleg, haunch[2], haunch[4], haunch[5]]), H, long, tilt };
}

const _n = [0, 0, 0];
/** The way out of the field at a point, and how steep it is there */
function gradient(f, x, y, z, e = 0.002) {
  const a = f(x + e, y - e, z - e), b = f(x - e, y - e, z + e), c = f(x - e, y + e, z - e), d = f(x + e, y + e, z + e);
  const gx = a - b - c + d, gy = -a - b + c + d, gz = -a + b - c + d, l = Math.hypot(gx, gy, gz) || 1;
  _n[0] = gx / l; _n[1] = gy / l; _n[2] = gz / l;
  return l / (4 * e);
}

// ============================================================================
// 3. THE NET
// ============================================================================
// The columns of a ring from the back (0) to the belly (180), for the trunk and, evenly, for neck and head; between the two last but one
// lie the holes the legs are sewn into: columns `hole`, rings of KINDS.ring `fore` and `hind`
const NETS = {
  near: {
    trunk: [0, 13, 27, 42, 57, 72, 88, 104, 120, 134, 144, 154, 163, 171, 180], even: [0, 13, 26, 38, 50, 63, 76, 89, 102, 115, 128, 141, 154, 167, 180], hole: [9, 13], fore: [12, 17], hind: [2, 7],
    head: [0.31, 0.36, 0.41, 0.46, 0.53, 0.61, 0.69, 0.76, 0.82, 0.87, 0.92, 0.96], muzzle: [68, 45, 22],
    leg: [0.13, 0.27, 0.42, 0.57, 0.72, 0.84, 0.93, 1, 1.07, 1.16, 1.3, 1.5, 1.7, 1.84, 1.93, 2, 2.08, 2.25, 2.5, 2.75, 2.93], hoof: [0, 0.12, 0.5, 1]
  },
  far: {
    trunk: [0, 40, 80, 118, 142, 171, 180], even: [0, 30, 60, 90, 120, 150, 180], hole: [4, 5], fore: [13, 17], hind: [3, 7],
    head: [0.4, 0.62, 0.86], muzzle: [55],
    leg: [0.35, 0.75, 1, 1.35, 1.8, 2, 2.6], hoof: [0, 1]
  }
};

const rad = Math.PI / 180;

class Skin {
  constructor(kind, detail) {
    this.kind = kind;
    this.of = KINDS[kind];
    this.net = NETS[detail];
    this.form = anatomy(kind);
    this.p = []; // [x, y, z] of the left half and the middle
    this.normals = []; // where the field does not give them
    this.bones = []; // { bone: weight }
    this.leg = []; // how far down a leg: 0 body, 1 knee or hock, 2 fetlock, 3 coronet, 4 the ground
    this.quads = [];
    this.patch = []; // which sheet of the net each belongs to
    this.trunk();
    this.legs();
    this.relax();
  }

  sheet(patch, ...corners) {
    this.quads.push(corners);
    this.patch.push(patch);
  }

  add(p, bones, leg = 0, normal = null) {
    this.p.push(p);
    this.bones.push(bones);
    this.leg.push(leg);
    this.normals.push(normal);
    return this.p.length - 1;
  }

  /** From inside the body along d to its surface */
  cast(f, c, d) {
    let t = 0;
    for (let i = 0; i < 90; i++) {
      const v = f(c[0] + d[0] * t, c[1] + d[1] * t, c[2] + d[2] * t);
      if (v > -4e-4) break;
      t += Math.max(0.0015, -v * 0.75);
    }
    return c.map((v, i) => v + d[i] * t);
  }

  /** The nearest point of the surface */
  settle(p, f = this.form.whole, turns = 4) {
    const middle = Math.abs(p[0]) < 1e-6;
    if (middle) p[0] = 0;
    for (let i = 0; i < turns; i++) {
      const v = f(...p);
      if (Math.abs(v) < 3e-4) break;
      const g = gradient(f, ...p), step = clamp(v / Math.max(g, 0.35), -0.05, 0.05);
      for (let k = 0; k < 3; k++) p[k] -= _n[k] * step;
      p[0] = middle ? 0 : Math.max(p[0], 0.007); // (the middle stays there, the rest never comes over to the other half)
    }
    return p;
  }

  trunk() {
    const { of, net, form } = this, far = net === NETS.far, { from, to } = of.head, C = net.trunk.length - 1;
    const pitch = Math.atan2(to[0] - from[0], to[1] - from[1]) / rad, along = (s) => [lerp(from[1], to[1], s), lerp(from[0], to[0], s)];
    const rings = of.ring.map((r, i) => ({ r, i })).filter(({ r }) => !far || r[4]).map(({ r, i }) => ({ at: r, i }));
    // (the middle of the head's rings lies a little under its axis, between nose and jaw)
    const low = (s) => lerp(-0.038, -0.006, smooth(0.3, 0.9, s)), up = [Math.cos(pitch * rad), -Math.sin(pitch * rad)];
    const inHead = (s, open) => { const [z, y] = along(s); return { at: [z + up[1] * low(s), y + up[0] * low(s), pitch, open], i: 99, s }; };
    rings.push(...net.head.map((s) => inHead(s, 90)), ...net.muzzle.map((open) => inHead(net.head[net.head.length - 1], open)));
    const nose = rings.length - net.muzzle.length;
    this.rows = rings.map(({ at: [z, y, tip, open], i }, row) => {
      const T = [0, Math.sin(tip * rad), Math.cos(tip * rad)], U = [0, Math.cos(tip * rad), -Math.sin(tip * rad)], even = smooth(16, 21, i);
      const back = i < 5 ? -1 : 1, s = Math.sin(open * rad), c = Math.cos(open * rad) * back;
      return net.trunk.map((a, j) => {
        const w = lerp(a, net.even[j], even) * rad, dx = j === 0 || j === C ? 0 : Math.sin(w), dy = Math.cos(w);
        const p = this.cast(form.trunk, [0, y, z], [s * dx, s * dy * U[1] + c * T[1], s * dy * U[2] + c * T[2]]);
        return this.add(p, this.trunkBones(p, i, row >= nose - net.head.length));
      });
    });
    // The two ends close to a point
    const tip = (row, dir) => {
      const { at: [z, y, pitchAt] } = rings[row], T = [0, Math.sin(pitchAt * rad) * dir, Math.cos(pitchAt * rad) * dir], p = this.cast(form.trunk, [0, y, z], T);
      const v = this.add(p, this.trunkBones(p, rings[row].i, dir > 0)), line = this.rows[row];
      for (let j = 0; j < C; j++) this.sheet(dir < 0 ? 'tail' : 'nose', v, line[j], line[j + 1]);
    };
    tip(0, -1);
    tip(rings.length - 1, 1);
    // (the rings are named by their place in KINDS.ring)
    const place = (i) => rings.findIndex((r) => r.i === i), [h0, h1] = net.hole;
    this.holes = [net.fore, net.hind].map(([a, b]) => [place(a), place(b)]);
    const open = (i, j) => j >= h0 && j < h1 && this.holes.some(([a, b]) => i >= a && i < b);
    for (let i = 0; i + 1 < this.rows.length; i++) {
      for (let j = 0; j < C; j++) if (!open(i, j)) this.sheet('trunk', this.rows[i][j], this.rows[i + 1][j], this.rows[i + 1][j + 1], this.rows[i][j + 1]);
    }
  }

  /** Which bones move a point of the trunk, the neck or the head */
  trunkBones([x, y, z], ring, head) {
    const { joints: J } = this.of, w = {}, add = (b, v) => { if (v > 0.004) w[b] = (w[b] || 0) + v; };
    if (head) return { [BONE.HEAD]: 1 };
    // Along the back, then up the neck: where a point is on the line through its joints
    const line = [[J.pelvis, BONE.PELVIS], [J.back, BONE.BACK], [J.chest, BONE.CHEST], [J.neck1, BONE.NECK1], [J.neck2, BONE.NECK2], [J.neck3, BONE.NECK3], [J.head, BONE.HEAD]];
    if (ring < 18) {
      const back = smooth(J.pelvis[2] - 0.06, J.back[2] + 0.02, z), chest = smooth(J.back[2] + 0.02, J.chest[2] + 0.08, z), neck = smooth(J.neck1[2] - 0.03, J.neck1[2] + 0.2, z + (y - J.neck1[1]) * 0.45);
      add(BONE.PELVIS, 1 - back); add(BONE.BACK, back * (1 - chest)); add(BONE.CHEST, back * chest * (1 - neck)); add(BONE.NECK1, back * chest * neck);
    } else {
      const { ring: R } = this.of, i = Math.min(ring, R.length - 1), [cz, cy] = R[i];
      // (by the middle of its ring, so that the crest and the throat move together)
      let best = 0, at = 0, near = 1e9;
      for (let k = 2; k < 6; k++) {
        const a = line[k][0], b = line[k + 1][0], ey = b[1] - a[1], ez = b[2] - a[2], t = clamp(((cy - a[1]) * ey + (cz - a[2]) * ez) / (ey * ey + ez * ez)), d = Math.hypot(a[1] + ey * t - cy, a[2] + ez * t - cz);
        if (d < near) { near = d; best = k; at = t; }
      }
      const u = best + at - 0.5, k = Math.max(2, Math.floor(u)), t = clamp(u - k);
      add(line[k][1], 1 - smooth(0, 1, t)); add(line[Math.min(6, k + 1)][1], smooth(0, 1, t));
      if (ring >= 30) for (const b in w) { const share = smooth(29, 32, ring); w[b] *= 1 - share; }
      if (ring >= 30) add(BONE.HEAD, smooth(29, 32, ring));
    }
    // Over the shoulder blade, the upper arm and the thigh the skin goes with the limb
    const side = smooth(0.03, 0.1, x), to = (a, b, wide) => {
      const ey = b[1] - a[1], ez = b[2] - a[2], t = clamp(((y - a[1]) * ey + (z - a[2]) * ez) / (ey * ey + ez * ez));
      return smooth(wide, wide * 0.25, Math.hypot(a[1] + ey * t - y, a[2] + ez * t - z)) * side;
    };
    const own = (b, much) => {
      for (const k in w) w[k] *= 1 - much;
      add(b, much);
    };
    if (ring < 21) {
      own(BONE.FORE + FORE.SHOULDER, 0.75 * to(J.blade, J.shoulder, 0.2));
      own(BONE.FORE + FORE.ARM, 0.85 * to(J.shoulder, J.elbow, 0.17) * smooth(J.blade[1] - 0.08, J.shoulder[1], y));
      own(BONE.HIND + HIND.THIGH, 0.92 * to(J.hip, J.stifle, 0.26) * smooth(J.hip[1] + 0.16, J.hip[1] - 0.1, y));
    }
    return w;
  }

  legs() {
    const { of: { joints: J, hoof, bony }, net, rows, form } = this, [h0, h1] = net.hole;
    const ways = [
      { at: [J.elbow, J.knee, J.fetlock, J.coronet], f: form.fore, bone: BONE.FORE, of: [FORE.ARM, FORE.FOREARM, FORE.CANNON, FORE.PASTERN, FORE.HOOF] },
      { at: [J.stifle, J.hock, J.hindFetlock, J.hindCoronet], f: form.hind, bone: BONE.HIND, of: [HIND.THIGH, HIND.SHANK, HIND.CANNON, HIND.PASTERN, HIND.HOOF] }
    ];
    ways.forEach(({ at, f, bone, of }, k) => {
      const [i0, i1] = this.holes[k], edge = [];
      for (let i = i0; i < i1; i++) edge.push(rows[i][h0]);
      for (let j = h0; j < h1; j++) edge.push(rows[i1][j]);
      for (let i = i1; i > i0; i--) edge.push(rows[i][h1]);
      for (let j = h1; j > h0; j--) edge.push(rows[i0][j]);
      const n = edge.length, P = (s) => {
        const i = Math.min(2, Math.floor(s)), t = s - i;
        return at[i].map((v, q) => lerp(v, at[i + 1][q], t));
      };
      // Where the first ring stands round the leg; further down its points spread evenly
      const c0 = P(net.leg[0]), bearing = edge.map((v) => Math.atan2(this.p[v][0] - c0[0], this.p[v][2] - c0[2]));
      const way = Math.sign(Math.sin(bearing[1] - bearing[0])) || 1;
      for (let i = 1; i < n; i++) while ((bearing[i] - bearing[i - 1]) * way < 0) bearing[i] += way * Math.PI * 2;
      const mean = bearing.reduce((sum, b, i) => sum + b - way * i / n * Math.PI * 2, 0) / n;
      const angle = (i, s) => lerp(bearing[i], mean + way * i / n * Math.PI * 2, smooth(0, 0.7, s) * 0.85 + 0.15);
      let above = edge;
      const sew = (line) => {
        for (let i = 0; i < n; i++) this.sheet(k, above[i], above[(i + 1) % n], line[(i + 1) % n], line[i]);
        above = line;
      };
      const rings = net.leg.map((s) => {
        const a = P(Math.max(0, s - 0.12)), b = P(Math.min(2.999, s + 0.12)), d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
        if (k) d.lerp(new THREE.Vector3(0, -1, 0), 0.7 * smooth(1.1, 0.8, s)).normalize(); // (flatter through the thigh, which hangs down behind its bones)
        const across = new THREE.Vector3(1, 0, 0).addScaledVector(d, -d.x).normalize(), front = new THREE.Vector3().crossVectors(across, d), c = P(s);
        if (front.z < 0) front.negate();
        return edge.map((_, i) => {
          const w = angle(i, s), way3 = across.clone().multiplyScalar(Math.sin(w)).addScaledVector(front, Math.cos(w));
          return this.cast(f, c, way3.toArray());
        });
      });
      const skin = (s, w) => { // how the bones share a ring
        const at = [0.0, 1, 2, 3], wide = [0.3, 0.17, 0.12, 0.05], shares = {};
        let left = 1;
        for (let q = 3; q >= 0; q--) {
          const share = smooth(at[q] - wide[q], at[q] + wide[q], s) * left;
          if (share > 0.004) shares[bone + of[q + 1]] = share;
          left -= share;
        }
        if (left > 0.004) shares[bone + of[0]] = left;
        return shares;
      };
      // Between the body and the first ring of its own the net bridges the armpit or the groin
      const bridge = net === NETS.near ? [0.4, 0.75] : [];
      for (const t of bridge) sew(edge.map((v, i) => this.add(this.p[v].map((q, a) => lerp(q, rings[0][i][a], t)), skin(-0.25 + 0.3 * t), 0)));
      net.leg.forEach((s, r) => sew(rings[r].map((p) => this.add(p, skin(s), s))));
      // The hoof: a cone cut off by the ground, under a soft rim that is lower at the heel
      const [wide, long, high] = hoof, [cx, cy, cz] = at[3], toe = 0.62;
      let normals = null;
      for (const t of net.hoof) {
        const y = lerp(cy + 0.004, 0, t), rx = lerp(wide * 0.8, wide, t) * (t === 0 ? 0.97 : 1), rz = lerp(long * 0.8, long, t) * (t === 0 ? 0.97 : 1), z = cz + (cy - y) * toe * (k ? 0.85 : 1);
        sew(edge.map((_, i) => {
          const w = angle(i, 3), sx = Math.sin(w), cw = Math.cos(w), heel = cw < 0 ? 0.82 : 1;
          const lift = (1 - t) * (cw - 1) * 0.2 * high; // (the rim falls to the back)
          return this.add([cx + sx * rx, Math.max(0, y + lift), z + cw * rz * heel - 0.006], { [bone + of[4]]: 1 }, 3 + t, [sx * 0.95, 0.3, cw * (cw < 0 ? 0.95 : 0.85)]);
        }));
      }
      const sole = this.add([cx, 0.004, cz + cy * toe - 0.006], { [bone + of[4]]: 1 }, 4, [0, -1, 0]);
      for (let i = 0; i < n; i++) this.sheet(k, above[i], above[(i + 1) % n], sole);
    });
  }

  /** Evens the net out where legs and body meet, and lays every point onto the whole animal */
  relax() {
    const { p, quads, form } = this, near = p.map(() => new Set()), n = p.length;
    for (const q of quads) q.forEach((v, i) => { const w = q[(i + 1) % q.length]; near[v].add(w); near[w].add(v); });
    this.near = near.map((s) => [...s]);
    const { joints: J, neck } = this.of, gullet = neck[neck.length - 1], seam = p.map((v, i) => {
      if (this.normals[i]) return 0;
      const d = Math.min(...[J.elbow, J.stifle].map((c, k) => Math.hypot((v[0] - c[0]) * 0.8, v[1] - c[1] - 0.03, (v[2] - c[2] + (k ? 0.1 : 0)) * 0.75)));
      const throat = Math.hypot(v[1] - gullet[3], v[2] - gullet[2] - 0.01, v[0] * 0.8);
      return Math.max(smooth(0.32, 0.14, d) * (this.leg[i] > 0.5 ? 0 : 1), 0.35 * smooth(0.15, 0.07, throat));
    });
    for (let i = 0; i < n; i++) if (!this.normals[i]) this.settle(p[i]);
    for (let turn = 0; turn < 14; turn++) {
      const next = p.map((v, i) => {
        if (seam[i] < 0.02) return v;
        const m = [0, 0, 0], N = this.near[i];
        for (const w of N) for (let a = 0; a < 3; a++) m[a] += p[w][a] / N.length;
        const k = 0.55 * seam[i], out = v.map((q, a) => lerp(q, m[a], k));
        if (v[0] === 0) out[0] = 0;
        return out;
      });
      next.forEach((v, i) => { if (v !== p[i]) p[i] = turn % 3 === 1 ? this.settle(v, form.whole, 2) : v; }); // (back onto the body every third time)
    }
    // The bones' shares run into each other
    const rows = this.bones.map((w) => { const a = new Float32Array(BONES); for (const b in w) a[b] = w[b]; return a; });
    for (let turn = 0; turn < (this.net === NETS.near ? 5 : 1); turn++) {
      const before = rows.map((r) => r.slice());
      rows.forEach((r, i) => {
        if (this.leg[i] > 0.6 || this.normals[i]) return;
        const N = this.near[i];
        for (let b = 0; b < BONES; b++) {
          let m = 0;
          for (const w of N) m += before[w][b] / N.length;
          r[b] = lerp(before[i][b], m, 0.55);
        }
      });
      // (what lies in the middle follows both legs alike)
      rows.forEach((r, i) => {
        if (p[i][0] !== 0) return;
        for (let b = 0; b < BONES; b++) { const o = mirrored(b); if (o !== b) r[b] = r[o] = (r[b] + r[o]) / 2; }
      });
    }
    this.shares = rows;
  }
}


// ============================================================================
// 4. THE WHOLE MESH: SKIN, EYES, EARS, MANE AND TAIL
// ============================================================================
const PART = { COAT: 0, HOOF: 1, EYE: 2, HAIR: 3, EAR: 4 };

/** Collects vertices with everything the shaders ask for */
class Mesh {
  constructor() {
    Object.assign(this, { position: [], normal: [], bone: [], weight: [], coat: [], hair: [], index: [] });
  }

  get count() { return this.position.length / 3; }

  /** shares: { bone: weight } or one weight for each bone; coat: [daylight, how far down the leg, dark skin, pale]; hair: [along it or how it breathes, across, PART, sway] */
  vertex(p, n, shares, coat, hair) {
    const l = Math.hypot(...n) || 1;
    this.position.push(...p);
    this.normal.push(n[0] / l, n[1] / l, n[2] / l);
    const list = (Array.isArray(shares) || ArrayBuffer.isView(shares) ? Array.from(shares, (w, b) => [b, w]) : Object.entries(shares).map(([b, w]) => [Number(b), w]))
      .filter(([, w]) => w > 0.003).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = list.reduce((a, [, w]) => a + w, 0) || 1, w = [0, 1, 2, 3].map((i) => Math.round((list[i]?.[1] || 0) / sum * 255));
    w[0] += 255 - w[0] - w[1] - w[2] - w[3];
    this.bone.push(...[0, 1, 2, 3].map((i) => list[i]?.[0] ?? 0));
    this.weight.push(...w);
    this.coat.push(...coat.map((v) => Math.round(clamp(v) * 255)));
    this.hair.push(...hair);
    return this.count - 1;
  }

  /**
   * A skin over rings of points, smooth; each ring: { points: [[x, y, z] ...], shares, coat(j), hair(j) }. closed: the rings close, and their outside is
   * the outside; ends: whether each end is closed with a fan; turn (of an open one): the other side is the outside
   */
  loft(rings, { closed = true, ends = [false, false], turn = false } = {}) {
    const n = rings[0].points.length, first = this.count, P = rings.map((r) => r.points), sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    if (closed) {
      let out = 0;
      for (let i = 0; i + 1 < P.length; i++) {
        const c = [0, 1, 2].map((k) => P[i].reduce((sum, p) => sum + p[k] / n, 0));
        for (let j = 0; j < n; j++) { const a = sub(P[i][j], c), b = sub(P[i][(j + 1) % n], P[i][j]), d = sub(P[i + 1][j], P[i][j]); out += a[0] * (b[1] * d[2] - b[2] * d[1]) + a[1] * (b[2] * d[0] - b[0] * d[2]) + a[2] * (b[0] * d[1] - b[1] * d[0]); }
      }
      turn = out < 0;
    }
    const sign = turn ? -1 : 1;
    rings.forEach((r, i) => r.points.forEach((p, j) => {
      const a = closed ? (j + n - 1) % n : Math.max(0, j - 1), b = closed ? (j + 1) % n : Math.min(n - 1, j + 1), e = sub(P[i][b], P[i][a]), f = sub(P[Math.min(P.length - 1, i + 1)][j], P[Math.max(0, i - 1)][j]);
      let N = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]].map((v) => v * sign);
      if (Math.hypot(...N) < 1e-9) N = [0, 1, 0];
      this.vertex(p, N, r.shares, r.coat(j), r.hair(j));
    }));
    const face = (a, b, c) => this.index.push(a, ...(turn ? [c, b] : [b, c]));
    for (let i = 0; i + 1 < rings.length; i++) {
      for (let j = 0; j < (closed ? n : n - 1); j++) {
        const a = first + i * n + j, b = first + i * n + (j + 1) % n;
        face(a, b, b + n);
        face(a, b + n, a + n);
      }
    }
    ends.forEach((on, k) => {
      if (!on) return;
      const i = k ? rings.length - 1 : 0, base = first + i * n;
      for (let j = 1; j + 1 < n; j++) if (k) face(base, base + j, base + j + 1); else face(base, base + j + 1, base + j);
    });
  }

  geometry() {
    const g = new THREE.BufferGeometry(), many = this.count > 65535;
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('aBone', new THREE.BufferAttribute(Uint8Array.from(this.bone), 4));
    g.setAttribute('aWeight', new THREE.BufferAttribute(Uint8Array.from(this.weight), 4, true));
    g.setAttribute('aCoat', new THREE.BufferAttribute(Uint8Array.from(this.coat), 4, true));
    g.setAttribute('aHair', new THREE.Float32BufferAttribute(this.hair, 4));
    g.setIndex(new THREE.BufferAttribute(many ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.2);
    return g;
  }
}

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len = (a) => Math.hypot(...a), unit = (a) => { const l = len(a) || 1; return a.map((v) => v / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], plus = (a, b, t = 1) => a.map((v, i) => v + b[i] * t);
/** A hash in [0, 1) */
const chance = (a, b = 0) => { const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return s - Math.floor(s); };

/** Both halves of the skin, with its shading worked out from the field */
function addSkin(mesh, skin) {
  const { p, normals, shares, leg, quads, patch, form: { whole: f, H, long }, of } = skin, { joints: J, head } = of, N = [], first = mesh.count;
  p.forEach((v, i) => {
    if (normals[i]) { N.push(unit(normals[i])); return; }
    gradient(f, ...v, 0.004);
    const n = [v[0] === 0 ? 0 : _n[0], _n[1], _n[2]];
    N.push(unit(n));
  });
  // Which way round each sheet's faces look outwards
  const votes = {};
  const facing = ([a, b, c]) => { const e = cross(sub3(p[b], p[a]), sub3(p[c], p[a])); return e[0] * N[a][0] + e[1] * N[a][1] + e[2] * N[a][2]; };
  quads.forEach((q, i) => { votes[patch[i]] = (votes[patch[i]] || 0) + Math.sign(facing(q)); });
  const eye = H(...[head.eye[0], head.eye[1], head.eye[2]]), axis = sub3(H(1, 0, 0), H(0, 0, 0)).map((v) => v / long), root = H(0, 0, 0);
  const about = p.map((v, i) => {
    const n = N[i];
    let shade = 1;
    [[0.02, 0.3], [0.05, 0.28], [0.11, 0.22], [0.2, 0.16], [0.32, 0.1]].forEach(([h, much]) => { shade -= much * clamp((h - f(v[0] + n[0] * h, v[1] + n[1] * h, v[2] + n[2] * h)) / h); });
    if (leg[i] > 3) shade = 1 - 0.25 * (leg[i] - 3);
    const inHead = shares[i][BONE.HEAD] > 0.6, s = inHead ? ((v[1] - root[1]) * axis[1] + (v[2] - root[2]) * axis[2]) / long : 0, near = Math.hypot(v[0] - eye[0], v[1] - eye[1], v[2] - eye[2]);
    const dark = Math.max(inHead ? smooth(0.7, 0.9, s) : 0, smooth(0.046, 0.026, near), v[2] < J.hip[2] - 0.1 && leg[i] < 0.2 ? smooth(0.05, 0.01, v[0]) * smooth(J.hip[1] + 0.06, J.hip[1] - 0.02, v[1]) : 0);
    const under = leg[i] > 0.6 ? 0 : smooth(-0.2, -0.75, n[1]) * smooth(J.hip[1], J.hip[1] - 0.12, v[1]), inner = leg[i] > 0 && leg[i] < 1.2 ? smooth(-0.1, -0.7, n[0]) : 0;
    const pale = Math.max(inHead ? smooth(0.6, 0.76, s) : 0, smooth(0.08, 0.045, near), under, inner * 0.9);
    const breath = leg[i] > 0.3 ? 0 : smooth(J.pelvis[2] - 0.02, J.back[2], v[2]) * smooth(J.shoulder[2] - 0.12, J.chest[2] - 0.05, v[2]) * smooth(of.withers[0] - 0.05, of.withers[0] - 0.3, v[1]);
    return { coat: [clamp(shade, 0.12), leg[i] / 4, dark, pale], hair: [breath, 0, leg[i] >= 3 ? PART.HOOF : PART.COAT, 0] };
  });
  p.forEach((v, i) => mesh.vertex(v, N[i], shares[i], about[i].coat, about[i].hair));
  const other = p.map((v, i) => {
    if (v[0] === 0) return first + i;
    const w = new Float32Array(BONES);
    shares[i].forEach((x, b) => { if (x) w[mirrored(b)] = x; });
    return mesh.vertex([-v[0], v[1], v[2]], [-N[i][0], N[i][1], N[i][2]], w, about[i].coat, about[i].hair);
  });
  quads.forEach((q, i) => {
    const good = votes[patch[i]] > 0;
    for (let k = 1; k + 1 < q.length; k++) {
      const t = good ? [q[0], q[k], q[k + 1]] : [q[0], q[k + 1], q[k]];
      mesh.index.push(...t.map((v) => first + v), other[t[0]], other[t[2]], other[t[1]]);
    }
  });
}

/** A lock of hair: a pointed blade of three sides along points */
function lock(mesh, points, wide, side, shares, { sway = 1, from = 0, shade = [0.55, 1], id = 0, sides = 3, tip = 0.12 } = {}) {
  const n = points.length;
  mesh.loft(points.map((p, i) => {
    const t = i / (n - 1), way = unit(sub3(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)])), a = unit(cross(way, side)), r = wide * (i === n - 1 ? tip : Math.sin(Math.PI * (0.22 + 0.62 * t)) ** 0.7);
    return {
      points: Array.from({ length: sides }, (_, j) => { const w = (j + 0.5) / sides * Math.PI * 2; return plus(plus(p, side, Math.cos(w) * r), a, Math.sin(w) * r * 0.55); }),
      shares: typeof shares === 'function' ? shares(t) : shares, coat: () => [lerp(shade[0], shade[1], t), from + (1 - from) * t, 0, 0], hair: (j) => [t, id + j * 0.31, PART.HAIR, sway * t * t]
    };
  }), { ends: [false, false] });
}

function addEyes(mesh, { form: { H }, of: { head: { eye: [s, h, x, r] } } }, near) {
  const [cx, cy, cz] = H(s, h - 0.001, x - r * 0.62), up = near ? 6 : 3, round = near ? 10 : 6;
  for (const side of [1, -1]) {
    mesh.loft(Array.from({ length: up }, (_, i) => {
      const a = (i + 0.02) / (up - 1) * 1.45, c = Math.cos(a) * r, d = Math.sin(a) * r;
      return { points: Array.from({ length: round }, (_, j) => { const w = j / round * Math.PI * 2; return [side * (cx + c), cy + Math.sin(w) * d * 0.82 - Math.cos(w) * d * 0.2, cz + Math.cos(w) * d * 1.08]; }), shares: { [BONE.HEAD]: 1 }, coat: () => [1, 0, 0, 0], hair: () => [a / 1.45, 0, PART.EYE, 0] };
    }), { ends: [true, false] });
  }
}

function addEars(mesh, skin, near) {
  const { form: { H }, kind, of: { head: { ear: [s, h, x] } } } = skin, horse = kind === 'horse', tall = horse ? 0.135 : 0.265, wide = horse ? 0.029 : 0.038;
  const steps = near ? [0, 0.08, 0.2, 0.36, 0.54, 0.72, 0.88, 1] : [0, 0.35, 0.75, 1], half = near ? 6 : 2;
  const girth = table([[0, 0.72, 2.5], [0.12, 0.86, 2.35], [0.36, 1, 1.75], [0.6, 0.86, 1.5], [0.82, 0.5, 1.4], [0.94, 0.24, 1.3], [1, 0.03, 1.2]]);
  for (const side of [1, -1]) {
    const foot = H(s, h - 0.03, x), axis = unit(horse ? [0.12, 1, 0.1] : [0.2, 1, -0.02]), open = unit(cross(cross(axis, [0.72, 0, 0.7]), axis)), across = cross(axis, open);
    const out = (p) => [p[0] * side, p[1], p[2]], root = side > 0 ? BONE.EAR : BONE.EAR + 1;
    const ring = (t, inside) => {
      const [, w, a] = girth(t), r = wide * w / Math.sin(Math.min(a, Math.PI / 2)), mid = plus(plus(foot, axis, tall * t), open, wide * (0.55 * Math.sin(t * Math.PI) - 0.2 * t) + (horse ? 0.012 : 0.004) * t * t);
      return Array.from({ length: half * 2 + 1 }, (_, j) => {
        const b = Math.PI + lerp(-a, a, j / (half * 2)), k = inside ? 1 - 0.2 * Math.cos((j / half - 1) * Math.PI / 2) : 1;
        return out(plus(plus(mid, open, Math.cos(b) * r * k), across, Math.sin(b) * r * k));
      });
    };
    for (const inside of [false, true]) {
      mesh.loft(steps.map((t) => ({
        points: ring(t, inside), shares: { [root]: smooth(-0.05, 0.14, t), [BONE.HEAD]: 1 - smooth(-0.05, 0.14, t) },
        coat: (j) => [inside ? lerp(0.35, 0.8, t) * (0.6 + 0.4 * Math.abs(j / half - 1)) : lerp(0.75, 1, t), 0, inside ? 0 : smooth(0.8, 1, t), inside ? Math.abs(j / half - 1) ** 3 : 0], hair: () => [t, 0, inside ? PART.EAR : PART.COAT, 0]
      })), { closed: false, turn: (side > 0) === inside });
    }
  }
}

/** The points of the crest from the withers to between the ears, with the bones that move them */
function crest({ rows, p, shares, net, kind, form, of }) {
  const near = net === NETS.near, from = near ? (kind === 'horse' ? 16 : 14) : 7, list = [], [, , ears] = form.H(of.head.ear[0], 0, 0);
  for (let i = from; i < rows.length; i++) {
    const v = p[rows[i][0]], w = shares[rows[i][0]];
    if (!list.length || v[2] > list[list.length - 1].v[2] + 0.014) list.push({ v, w }); // (some rings lie close together there)
    if (v[2] > ears + 0.015) break;
  }
  const at = [0];
  for (let i = 1; i < list.length; i++) at.push(at[i - 1] + len(sub3(list[i].v, list[i - 1].v)));
  const total = at[at.length - 1];
  return {
    total, at(t) {
      const d = t * total;
      let i = 0;
      while (i < list.length - 2 && at[i + 1] < d) i++;
      const u = clamp((d - at[i]) / (at[i + 1] - at[i])), a = list[i], b = list[i + 1], way = unit(sub3(b.v, a.v));
      return { p: a.v.map((v, k) => lerp(v, b.v[k], u)), w: a.w.map((v, k) => lerp(v, b.w[k], u)), way, up: [0, way[2], -way[1]] };
    }
  };
}

function addMane(mesh, skin, near) {
  const line = crest(skin), horse = skin.kind === 'horse';
  if (horse) {
    // Long and fine, fallen to the right side: a sheet that lies on the neck, and locks over it
    const { whole: f } = skin.form, m = near ? 40 : 8, down = near ? [0, 0.12, 0.45, 0.8, 1] : [0, 0.3, 1];
    const beside = (y, z) => { let x = 0; while (x < 0.2 && f(-x, y, z) < 0) x += 0.006; return x; };
    mesh.loft(Array.from({ length: m + 1 }, (_, i) => {
      const t = i / m, { p, w, up } = line.at(t), long = lerp(0.07, 0.17, Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.62)) * (near ? 0.75 + 0.45 * chance(i, 11) : 1) * smooth(0, 0.05, t);
      return { points: down.map((d, k) => { const y = p[1] - long * d; return k ? [-(beside(y, p[2]) + 0.009 + 0.004 * chance(i, k)), y, p[2] + (chance(i, 12) - 0.6) * 0.03 * d] : plus([0.004, p[1], p[2]], up, 0.012); }), shares: w, coat: (k) => [lerp(0.95, 0.75, down[k]), 0, 0, 0], hair: (k) => [down[k], Math.floor(i / 2) * 0.37, PART.HAIR, 0.3 * down[k] ** 2] };
    }), { closed: false, turn: true });
    const n = near ? 30 : 7;
    for (let layer = 0; layer < (near ? 2 : 1); layer++) {
      for (let i = 0; i < n; i++) {
        const t = clamp(0.05 + 0.95 * (i + 0.5 + (chance(i, layer) - 0.5) * 0.7) / n), { p, w, up, way } = line.at(t), long = lerp(0.12, 0.27, Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.62)) * (0.8 + 0.4 * chance(i, 3 + layer)), drift = (chance(i, 7 + layer) - 0.62) * 0.07;
        const neck = 0.05 + 0.03 * (1 - t), pts = [plus(p, up, -0.006), plus(plus(p, up, 0.016), [-0.022, 0, 0]), [p[0] - neck * 0.95, p[1] - long * 0.33, p[2] + drift * 0.3 + way[1] * 0.02], [p[0] - neck * (1.25 + 0.3 * chance(i, 5)), p[1] - long * 0.7, p[2] + drift * 0.7], [p[0] - neck * (1.2 + 0.4 * chance(i, 6)), p[1] - long, p[2] + drift]];
        lock(mesh, near ? (layer ? pts.filter((_, k) => k) : pts) : pts.filter((_, k) => k !== 2), near ? 0.024 : 0.05, unit([0, way[1], way[2]]), w, { sway: 0.7, id: i * 0.37 + layer, shade: [0.6, 1] });
      }
    }
    for (let i = 0; i < (near ? 5 : 1); i++) { // the forelock
      const p = skin.form.H(0.02, 0.05, (i - 2) * 0.009), q = skin.form.H(0.14, 0.077, (i - 2) * 0.014), r = skin.form.H(0.3 + 0.05 * chance(i), 0.082, (i - 2) * 0.017 + 0.006);
      lock(mesh, [p, q, r], near ? 0.012 : 0.03, [1, 0, 0], { [BONE.HEAD]: 1 }, { sway: 0.3, id: i * 0.7 });
    }
    return;
  }
  // Short and upright, like a brush: one ridge along the crest, its top uneven where the tufts part
  const n = near ? 64 : 7, tall = 0.058, rings = Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, { p, w, up, way } = line.at(t), end = smooth(0, 0.06, t) * smooth(1, 0.93, t), part = near ? 0.86 + 0.14 * chance(i, 1) - (i % 5 === 2 ? 0.1 : 0) : 0.9, h = tall * end * (0.5 + 0.5 * Math.sin(Math.PI * clamp(t * 0.86 + 0.1)) ** 0.7) * part;
    const lean = [(chance(i, 2) - 0.5) * 0.008 + 0.006 * Math.sin(t * 9), 0, 0], back = near ? (chance(i, 3) - 0.6) * 0.012 : 0, wide = 0.0135 * (0.4 + 0.6 * end), at = (x, y, k) => plus(plus(plus([p[0] + x, p[1], p[2]], up, y), lean, k), way, back * k);
    return { points: [at(wide * 1.15, -0.014, 0), at(wide, h * 0.5, 0.5), at(wide * 0.42, h * 0.97, 1), at(-wide * 0.42, h, 1), at(-wide, h * 0.5, 0.5), at(-wide * 1.15, -0.014, 0)], shares: w, coat: (k) => [[0.5, 0.78, 1, 1, 0.78, 0.5][k], 0, 0, 0], hair: (k) => [[0, 0.5, 1, 1, 0.5, 0][k], near ? Math.floor(i / 2) * 0.37 : 0.4, PART.HAIR, 0] };
  });
  mesh.loft(rings, { closed: false, turn: false });
}

const TAILS = {
  horse: { line: [[0, 1.29, -0.665], [0, 1.315, -0.745], [0, 1.27, -0.83], [0, 1.1, -0.885], [0, 0.88, -0.885]], end: 0.4 },
  donkey: { line: [[0, 1.125, -0.575], [0, 1.115, -0.64], [0, 1.0, -0.69], [0, 0.82, -0.695], [0, 0.66, -0.69]], end: 0.36 }
};
/** How the bones of the tail share a point at height u along it (0 the root .. 4 the last joint and beyond) */
const tailShares = (u) => {
  const w = {}, k = Math.min(3, Math.floor(Math.max(0, u - 0.25))), t = clamp(smooth(0.25, 1, u - k));
  if (u < 0.6) { const own = smooth(-0.1, 0.6, u); return { [BONE.PELVIS]: 1 - own, [BONE.TAIL]: own }; }
  w[BONE.TAIL + k] = 1 - t; w[BONE.TAIL + Math.min(3, k + 1)] = (w[BONE.TAIL + Math.min(3, k + 1)] || 0) + t;
  return w;
};

function addTail(mesh, { kind }, near) {
  const { line, end } = TAILS[kind], horse = kind === 'horse', at = (u) => { const i = Math.min(3, Math.floor(u)), t = u - i; return line[i].map((v, k) => lerp(v, line[i + 1][k], t)); };
  // The dock: skin and short hair
  const thick = horse ? 0.03 : 0.021, steps = near ? [0, 0.4, 0.8, 1.3, 1.9, 2.5, 3.1, 3.7, 4] : [0, 1, 2.4, 4], round = near ? 8 : 4;
  mesh.loft(steps.map((u, i) => {
    const a = at(Math.max(0, u - 0.3)), b = at(Math.min(4, u + 0.3)), way = unit(sub3(b, a)), back = [0, way[2], -way[1]], c = at(u), r = thick * (1 - 0.13 * u) * (u === 4 ? 0.4 : 1);
    return { points: Array.from({ length: round }, (_, j) => { const w = j / round * Math.PI * 2; return plus(plus(c, [1, 0, 0], Math.cos(w) * r * 1.15), back, Math.sin(w) * r); }), shares: tailShares(u), coat: () => [i ? 0.9 : 0.5, 0, 0, 0], hair: (j) => [0.2, j * 0.4, horse ? PART.HAIR : PART.COAT, 0] };
  }));
  const lay = (u0, y1, a, r0, r1, wide, id, sway) => { // a lock from u0 on the dock down to y1, at bearing a
    const from = at(u0), c = Math.cos(a), s = Math.sin(a), n = near ? 5 : 3, y0 = from[1];
    const points = Array.from({ length: n }, (_, i) => {
      const t = i / (n - 1), y = lerp(y0 + 0.01, y1, t), on = line.findIndex((q) => q[1] < y), u = on < 1 ? (y > line[1][1] ? u0 : 4) : on - 1 + (line[on - 1][1] - y) / (line[on - 1][1] - line[on][1]);
      const base = u < 4 && u > u0 ? at(u) : i ? [0, y, lerp(from[2], line[4][2], clamp(t * 2))] : from, r = lerp(r0, r1, Math.sin(Math.PI * Math.min(0.85, t * 0.9 + 0.08)));
      return [base[0] + c * r, y, base[2] + s * r * 0.8];
    });
    lock(mesh, points, wide, unit([-s, 0, c]), (t) => tailShares(clamp(points[0][1] - t * (points[0][1] - y1) > line[4][1] ? u0 + t * (4 - u0) * (y0 - y1) / Math.max(0.05, y0 - line[4][1]) : 4, 0, 4)), { sway, id, shade: [0.65, 1], from: 0 });
  };
  if (horse) {
    const n = near ? 30 : 8;
    for (let i = 0; i < n; i++) {
      const a = i * 2.4, u = 0.9 + 1.9 * (i / n);
      lay(u, end + 0.32 * chance(i, 1) ** 1.5, a, 0.012, 0.03 + 0.03 * chance(i, 2), near ? 0.03 : 0.06, i * 0.61, 0.9);
    }
  } else {
    // (a tuft from the lower half on: the locks lie close to each other and end one after the other, so that it runs out soft)
    const n = near ? 26 : 5;
    for (let i = 0; i < n; i++) lay(2.3 + 1.7 * (i / n), end + 0.2 * chance(i, 1) * (1 - i / n), i * 2.4, 0.007, 0.011 + 0.01 * chance(i, 2), near ? 0.0155 : 0.032, i * 0.61, 0.45);
  }
}

const _bodies = new Map();
/** The animal without its tack: { mesh, skin }; detail 'near' or 'far' */
function buildBody(kind, detail) {
  const key = `${kind} ${detail}`;
  if (_bodies.has(key)) return _bodies.get(key);
  const near = detail === 'near', skin = new Skin(kind, detail), mesh = new Mesh();
  addSkin(mesh, skin);
  addEyes(mesh, skin, near);
  addEars(mesh, skin, near);
  addMane(mesh, skin, near);
  addTail(mesh, skin, near);
  const made = { mesh, skin };
  _bodies.set(key, made);
  return made;
}

// ============================================================================
// 5. HOW IT IS DRAWN
// ============================================================================
// vec4s per animal: three rows of a matrix for each bone, then what it looks like:
//   0 coat rgb, dapples | 1 legs, mane and tail rgb, how much of it the legs have | 2 pale parts rgb, how much | 3 dark skin rgb, stripe down the back
//   4 henna on the legs, on mane and tail, on the flank; dust | 5 breath, how hair blows (x, z), its load | 6 seed, tint of its tack rgb
const LOOKS = BONES * 3, STRIDE = LOOKS + 7;

/** The nodes that move a vertex, from a storage buffer of poses in which aSlot says whose is whose: { move(p), turn(v), looks(i): a vec4 of the animal } */
function skinning(pose) {
  const base = int(attribute('aSlot', 'float')).mul(STRIDE).toVar(), bones = ivec4(attribute('aBone', 'uvec4')).toVar(), w = attribute('aWeight', 'vec4').toVar();
  const row = (k) => {
    const at = (b) => pose.element(base.add(b.mul(3)).add(k));
    return at(bones.x).mul(w.x).add(at(bones.y).mul(w.y)).add(at(bones.z).mul(w.z)).add(at(bones.w).mul(w.w)).toVar();
  };
  const a = row(0), b = row(1), c = row(2), turn = (v) => vec3(dot(a.xyz, v), dot(b.xyz, v), dot(c.xyz, v));
  return { move: (p) => turn(p).add(vec3(a.w, b.w, c.w)), turn, looks: (i) => pose.element(base.add(LOOKS + i)) };
}

// What the sunlit ground throws back up, as surfaces.js adds it to the walls
const glow = (col) => col.mul(color(0xffdcae)).mul(skyUniforms.uBounce).mul(0.22).mul(float(1.0).sub(max(normalWorldGeometry.y, 0.0)));
const DUST = 0xb39a72, HENNA = 0x8a3a14;

// How far from the nearest of points scattered one to a cell
const dapples = Fn(([p]) => {
  const cell = floor(p).toVar(), q = fract(p).toVar(), one = float(9.0).toVar();
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const o = vec2(i, j);
    one.assign(min(one, length(o.add(tableCell(cell.add(o)).xy.mul(0.7).add(0.15)).sub(q))));
  }
  return one;
});

/** Coat, hair, hooves and eyes. near: with the hair; else its colours are worked out per vertex, and the load is part of the mesh */
function coatMaterial(pose, near) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = near ? 'CoatNear' : 'CoatFar';
  const coat = attribute('aCoat', 'vec4'), hair = attribute('aHair', 'vec4');
  mat.positionNode = Fn(() => {
    const { move, turn, looks } = skinning(pose), air = looks(5).toVar(), out = vec3(0.0).toVar(), n = vec3(normalLocal).toVar();
    const loaded = hair.z.greaterThan(9.5), other = abs(hair.z.sub(10.0).sub(air.w)).greaterThan(0.5);
    const breath = select(hair.z.lessThan(0.5), hair.x, 0.0).mul(air.x);
    out.assign(move(positionGeometry.add(normalGeometry.mul(breath))));
    out.addAssign(vec3(air.y, 0.0, air.z).mul(hair.w));
    n.assign(normalize(turn(normalGeometry)));
    If(loaded.and(other), () => { out.assign(vec3(pose.element(int(attribute('aSlot', 'float')).mul(STRIDE)).w, -50.0, 0.0)); }); // (a load it does not carry)
    normalLocal.assign(n);
    // (as in pedestrians.js: the result has to read n, or three.js drops it as dead code)
    return select(n.x.greaterThan(2.0), vec3(0.0), out);
  })();

  // The colours at a point p of the bind pose with the normal n
  const paint = (looks, p, n, leg, dark, pale, part, h, noise, grain) => {
    const [l0, l1, l2, l3, l4, , l6] = [0, 1, 2, 3, 4, 5, 6].map((i) => looks(i).toVar()), out = vec3(l0.xyz).toVar(), up = smoothstep(0.1, 0.6, n.y);
    If(part.lessThan(0.5), () => {
      // Dapples: pale rounds in a net of darker hair, over the barrel and the quarters
      const spots = smoothstep(0.62, 0.22, dapples(vec2(p.z.sub(p.y.mul(0.25)), p.y.add(abs(p.x).mul(-0.6))).mul(21.0).add(noise.xy.mul(0.5))).add(noise.y.sub(0.5).mul(0.35))).mul(smoothstep(1.15, 0.25, leg)).mul(smoothstep(1.42, 1.2, p.y.add(noise.x.mul(0.2)))).mul(smoothstep(0.55, 0.35, p.z));
      out.mulAssign(float(1.0).add(spots.sub(0.5).mul(l0.w).mul(0.3)));
      out.mulAssign(noise.z.sub(0.5).mul(0.2).add(1.0));
      // Legs: the colour of the points creeps up them; darker over the joints, where the hair is thin
      out.assign(mix(out, l1.xyz, smoothstep(0.35, 1.15, leg.add(noise.w.sub(0.5).mul(0.4))).mul(l1.w)));
      const joint = smoothstep(0.22, 0.0, abs(leg.sub(1.0))).add(smoothstep(0.2, 0.0, abs(leg.sub(2.0)))).mul(step(0.3, leg));
      out.mulAssign(float(1.0).sub(joint.mul(0.24)));
      // A donkey's stripe down the back and the one across its shoulders
      const back = smoothstep(0.022, 0.009, abs(p.x)).mul(up).mul(step(p.z, 0.4)), cross = smoothstep(0.017, 0.007, abs(p.z.sub(0.235).sub(float(1.25).sub(p.y).mul(0.16)))).mul(smoothstep(0.93, 1.04, p.y)).mul(smoothstep(0.24, 0.2, p.z.sub(0.12)));
      const bars = smoothstep(0.62, 0.8, noise.y.mul(0.4).add(sin(leg.mul(42.0)).mul(0.3).add(0.3))).mul(smoothstep(0.6, 0.9, leg)).mul(smoothstep(2.0, 1.4, leg)).mul(0.5);
      out.assign(mix(out, l1.xyz, max(max(back, cross.mul(0.85)), bars).mul(l3.w)));
      out.assign(mix(out, l2.xyz, pale.mul(l2.w)));
      // Henna: the legs dipped in it, a patch laid on the flank
      const dyed = smoothstep(1.18, 1.34, leg.add(noise.w.sub(0.5).mul(0.25))).mul(l4.x).add(smoothstep(0.24, 0.2, length(vec2(p.z.add(0.42), p.y.sub(1.08))).add(noise.w.sub(0.5).mul(0.12))).mul(l4.z)).mul(step(leg, 3.0));
      out.assign(mix(out, color(HENNA).mul(noise.z.mul(0.5).add(0.85)), dyed.mul(0.78)));
      out.assign(mix(out, l3.xyz.mul(noise.w.mul(0.4).add(0.8)), dark.mul(0.92)));
      const dusty = smoothstep(0.6, 2.9, leg).mul(0.6).add(smoothstep(0.3, -0.5, n.y).mul(0.12)).mul(noise.x.mul(0.7).add(0.55)).mul(l4.w);
      out.assign(mix(out, color(DUST), clampNode(dusty, 0.0, 1.0)));
      out.mulAssign(grain);
    }).ElseIf(part.lessThan(1.5), () => {
      const down = leg.sub(3.0); // horn, ringed as it grew
      out.assign(mix(color(0x4a4036), color(0x2b2622), noise.x).mul(sin(down.mul(34.0)).mul(0.08).add(1.0)));
      out.assign(mix(out, color(DUST), smoothstep(0.2, 1.0, down).mul(0.45).add(0.15).mul(l4.w)));
    }).ElseIf(part.lessThan(2.5), () => {
      out.assign(mix(color(0x0d0705), l3.xyz.mul(0.7), smoothstep(0.86, 0.95, h.x)));
    }).ElseIf(part.lessThan(3.5), () => {
      const strand = fract(h.y.mul(0.618)).toVar();
      out.assign(l1.xyz.mul(strand.mul(0.5).add(0.75)));
      out.assign(mix(out, color(0x4a2413).mul(strand.mul(0.7).add(0.6)), smoothstep(0.05, 0.5, h.x.add(strand.mul(0.2))).mul(l4.y).mul(0.92))); // (old henna on hair is a red brown)
      out.mulAssign(grain);
    }).Else(() => {
      out.assign(mix(l3.xyz.mul(1.3), mix(l0.xyz, l2.xyz, 0.6), pale));
    });
    return { out, tint: l6 };
  };

  if (!near) {
    const seen = varying(vertexStage(Fn(() => {
      const base = int(attribute('aSlot', 'float')).mul(STRIDE), looks = (i) => pose.element(base.add(LOOKS + i)), part = hair.z.toVar();
      const col = vec3(coat.xyz).toVar(), shade = float(coat.w).toVar();
      If(part.lessThan(9.5), () => {
        const p = positionGeometry, noise = tableNoise(vec2(p.z.mul(4.0).add(looks(6).x), p.y.mul(4.0).add(sign(p.x).mul(3.0))));
        col.assign(paint(looks, p, normalGeometry, coat.y.mul(4.0), coat.z, coat.w, part, hair, noise, float(1.0)).out);
        shade.assign(coat.x);
      });
      return vec4(col.mul(shade.mul(0.72).add(0.28)), select(part.greaterThan(1.5).and(part.lessThan(2.5)), 0.2, 0.86));
    })()), 'vBeastFar');
    mat.colorNode = seen.xyz;
    mat.roughnessNode = seen.w;
    mat.emissiveNode = glow(seen.xyz);
    return mat;
  }

  const vWho = varying(int(attribute('aSlot', 'float')).add(int(hair.z).mul(4096)), 'vBeastWho'), vAt = varying(vec4(positionGeometry, coat.x), 'vBeastAt');
  const vOut = varying(vec3(normalGeometry), 'vBeastOut'), vMask = varying(vec3(coat.yzw), 'vBeastMask'), vHair = varying(vec2(hair.xy), 'vBeastHair');
  const surface = Fn(() => {
    const base = vWho.bitAnd(4095).mul(STRIDE).toVar(), looks = (i) => pose.element(base.add(LOOKS + i)), part = float(vWho.shiftRight(12)).toVar();
    const p = vAt.xyz.toVar(), n = normalize(vOut).toVar(), leg = vMask.x.mul(4.0).toVar(), seed = looks(6).x.toVar();
    const px = max(length(p.dFdx()), length(p.dFdy())).toVar(), fine = smoothstep(0.007, 0.002, px).toVar();
    // Which way the hair lies: back and down along the body, straight down the legs, along the locks of mane and tail
    const top = smoothstep(0.55, 0.8, abs(n.y)).mul(step(leg, 0.8)).toVar(), slope = mix(float(0.42), 5.0, smoothstep(0.1, 0.9, leg)).toVar();
    const way = normalize(vec2(-1.0, slope.negate())), side = vec2(dot(p.zy, way), dot(p.zy, vec2(way.y, way.x.negate())).add(p.x.mul(0.35)));
    const lie = mix(side, vec2(p.z.negate(), p.x), step(0.5, top)).toVar();
    If(abs(n.z).greaterThan(0.72).and(leg.lessThan(0.8)), () => { lie.assign(vec2(p.y.negate(), p.x.add(p.z.mul(0.4)))); }); // (breast, brow and buttocks)
    If(part.greaterThan(2.5), () => { lie.assign(vec2(vHair.x.mul(0.35), vHair.y.mul(0.13).add(dot(p, vec3(0.6, 0.0, 0.8))))); });
    const wavy = tableNoise(lie.mul(5.0).add(seed)).toVar();
    const tufts = tableNoise(vec2(lie.x.mul(21.0), lie.y.add(wavy.x.mul(0.02)).mul(130.0))).toVar(), hairs = tableNoise(vec2(lie.x.mul(60.0), lie.y.add(wavy.y.mul(0.012)).mul(460.0))).toVar();
    const strands = tufts.x.sub(0.5).mul(0.3).add(hairs.x.sub(0.5).mul(fine).mul(0.9)).toVar();
    const noise = vec4(tableNoise(p.zy.mul(13.0).add(vec2(seed, p.x.sign().mul(5.0)))).x, tableNoise(p.zy.mul(25.0).add(seed)).y, wavy.z, tableNoise(p.zy.mul(7.0).add(seed.mul(3.0)).add(p.x.mul(6.0))).w).toVar();
    const hairy = select(part.lessThan(0.5), float(1.0).sub(vMask.y.mul(0.75)), select(part.greaterThan(2.5).and(part.lessThan(3.5)), 1.6, 0.0)).toVar();
    const col = paint(looks, p, n, leg, vMask.y, vMask.z, part, vHair, noise, strands.mul(hairy).mul(0.62).add(1.0)).out.toVar();
    const light = vAt.w.toVar();
    col.mulAssign(light.mul(0.62).add(0.38));
    // The tips of the hair catch the light where the body turns away
    const edge = float(1.0).sub(clampNode(dot(normalView, positionViewDirection), 0.0, 1.0)).toVar();
    col.mulAssign(edge.mul(edge).mul(edge).mul(hairy).mul(0.55).add(1.0));
    const rough = select(part.lessThan(0.5), mix(float(0.74), 0.5, vMask.y), select(part.lessThan(1.5), 0.6, select(part.lessThan(2.5), mix(0.07, 0.5, smoothstep(0.86, 0.95, vHair.x)), select(part.lessThan(3.5), 0.55, 0.9)))).add(strands.mul(hairy).mul(0.16));
    return mat3(col, vec3(rough, light, strands.mul(hairy)), vec3(0.0));
  })().toVar();
  mat.colorNode = surface.element(0);
  mat.roughnessNode = surface.element(1).x;
  mat.aoNode = surface.element(1).y;
  mat.emissiveNode = glow(surface.element(0));
  mat.normalNode = bumpNormal(surface.element(1).z.mul(0.0009));
  return mat;
}

/**
 * What is strapped onto it, in the surfaces of surfaces.js, moved by the same bones. The last number of aKind, which cloth and rope have no
 * use for there, says what is woven into it: 0 nothing, 0.2 dyed as the animal's own tint says, 0.5 stripes, 1 a carpet with its border at v 0 and 1
 */
function tackMaterial(pose) {
  const mat = periodMaterial({ moving: true }).clone(), tint = varying(vertexStage(pose.element(int(attribute('aSlot', 'float')).mul(STRIDE).add(LOOKS + 6)).yzw), 'vTackTint');
  mat.name = 'Tack';
  mat.positionNode = Fn(() => {
    const { move, turn, looks } = skinning(pose), n = normalize(turn(normalGeometry)).toVar(), breath = step(0.35, attribute('aKind', 'vec4').w).mul(looks(5).x); // (cloths rise with the flanks under them)
    normalLocal.assign(n);
    return select(n.x.greaterThan(2.0), vec3(0.0), move(positionGeometry.add(normalGeometry.mul(breath))));
  })();
  const woven = Fn(() => {
    const what = attribute('aKind', 'vec4').w.toVar(), at = attribute('aFace', 'vec2').toVar(), out = vec3(1.0).toVar();
    If(what.greaterThan(0.75), () => {
      // Rows of lozenges between narrow bands, madder, indigo and undyed wool
      const v = at.y.mul(9.0).toVar(), row = fract(v).toVar(), who = mod(floor(v), 3.0).toVar(), fuzz = max(fwidth(at.x), fwidth(at.y)).mul(9.0).toVar(), seen = smoothstep(0.7, 0.2, fuzz).toVar();
      const cell = fract(at.x.mul(8.0).add(who.mul(0.5))).toVar(), rhomb = abs(cell.sub(0.5)).add(abs(row.sub(0.5))).toVar();
      const inner = smoothstep(fuzz, fuzz.negate(), rhomb.sub(0.2)), outer = smoothstep(fuzz, fuzz.negate(), rhomb.sub(0.36)), line = smoothstep(fuzz, fuzz.negate(), min(row, float(1.0).sub(row)).sub(0.07));
      const red = tint.mul(vec3(0.36, 0.055, 0.035)), blue = vec3(0.028, 0.045, 0.1), wool = vec3(0.56, 0.47, 0.34), field = mix(red, blue, step(1.5, who)).toVar();
      const drawn = mix(mix(mix(field, wool, outer), mix(blue, red, step(1.5, who)), inner), wool.mul(0.55), line);
      out.assign(mix(field.mul(0.72).add(wool.mul(0.2)), drawn, seen));
    }).ElseIf(what.greaterThan(0.35), () => {
      const v = fract(at.y.mul(6.5)).toVar(), fuzz = fwidth(at.y).mul(6.5).toVar(), band = (a, b) => smoothstep(float(a).sub(fuzz), float(a).add(fuzz), v).mul(smoothstep(float(b).add(fuzz), float(b).sub(fuzz), v));
      out.assign(mix(mix(vec3(0.5, 0.43, 0.32), tint.mul(vec3(0.3, 0.05, 0.035)), band(0.18, 0.5)), vec3(0.045, 0.035, 0.03), band(0.62, 0.78)));
    }).ElseIf(what.greaterThan(0.1), () => { out.assign(tint); });
    return out;
  })().toVar();
  mat.colorNode = mat.colorNode.mul(woven);
  mat.emissiveNode = mat.emissiveNode.mul(woven);
  return mat;
}

// ============================================================================
// 6. HOW IT MOVES
// ============================================================================
// The walk is four beats, left hind, left fore, right hind, right fore; the trot two, the diagonal pairs; the canter three and a leap, right lead:
// left hind, right hind with left fore, right fore. `beat`: when in the stride each foot comes down (left fore, right fore, left hind, right hind);
// `down`: the share of the stride it stays there; `lift`: how high it swings, `fold`: how far the knee or the hock folds; `tip`: how far the
// heel has come up when it leaves the ground. A donkey takes shorter and quicker steps than a horse.
const GAITS = {
  walk: { beat: [0.26, 0.76, 0, 0.5], down: 0.63, lift: 0.055, fold: 0.95, tip: 0.75 },
  trot: { beat: [0.5, 1, 0, 0.5], down: 0.47, lift: 0.1, fold: 1.35, tip: 0.95 },
  canter: { beat: [0.33, 0.62, 0, 0.3], down: 0.36, lift: 0.13, fold: 1.5, tip: 1.05 }
};
const PACE = { donkey: { walk: [0.62, 0.32], trot: [1.12, 0.165], canter: [1.5, 0.08] }, horse: { walk: [0.5, 0.29], trot: [0.98, 0.125], canter: [1.35, 0.06] } }; // strides a second: at rest, and more for each m/s

const near1 = (dt, seconds) => 1 - Math.exp(-dt / seconds), wrap = (a) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2, limit = (v, m) => (v < -m ? -m : v > m ? m : v);
const bump = (x, a, b) => (x <= a || x >= b ? 0 : Math.sin((x - a) / (b - a) * Math.PI));
const V3 = () => new THREE.Vector3(), Q4 = () => new THREE.Quaternion(), _qa = Q4(), _qb = Q4(), _v = V3(), _w = V3(), _d = V3(), _x = V3(), _y = V3(), _z = V3(), _m4 = new THREE.Matrix4(), _foot = V3(), _near = V3(), _far = V3();
const AXIS = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
/** q turned further by `pitch` (nose down), `yaw` (to the left) and `roll` (to the right) in its own frame */
const turned = (q, yaw, pitch, roll = 0) => {
  if (yaw) q.multiply(_qb.setFromAxisAngle(AXIS[1], yaw));
  if (pitch) q.multiply(_qb.setFromAxisAngle(AXIS[0], pitch));
  if (roll) q.multiply(_qb.setFromAxisAngle(AXIS[2], roll));
  return q;
};
/** The turn that looks along `way` with its x as near to `across` as can be */
function frameOf(way, across, out) {
  _y.copy(way).normalize();
  _x.copy(across).addScaledVector(_y, -across.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  return out.setFromRotationMatrix(_m4.makeBasis(_x, _y, _z));
}

/** What of a kind's numbers the moving animal needs, worked out once */
const _plans = new Map();
function planOf(kind) {
  if (_plans.has(kind)) return _plans.get(kind);
  const { joints: J, head } = KINDS[kind], v = (a) => new THREE.Vector3(...a), { H } = anatomy(kind), tail = TAILS[kind].line;
  const foot = (c, k) => { const toe = c[2] + c[1] * 0.62 * (k ? 0.85 : 1) + KINDS[kind].hoof[1] * 0.78; return [c[0], 0, toe]; };
  const chain = (points) => points.map(v);
  const leg = (points, k) => {
    const joints = chain(points), frames = [];
    for (let i = 0; i + 1 < joints.length; i++) frames.push(frameOf(_w.subVectors(joints[i + 1], joints[i]), AXIS[0], Q4()).invert());
    // the three long bones in the leg's plane: [down, forwards]
    const flat = [0, 1, 2].map((i) => [joints[i].y - joints[i + 1].y, joints[i + 1].z - joints[i].z]);
    return { joints, frames, flat, toe: v(foot(points[4], k)), hang: Math.atan2(flat[0][1] + flat[1][1] + flat[2][1], flat[0][0] + flat[1][0] + flat[2][0]) };
  };
  const ears = v(H(head.ear[0], head.ear[1] - 0.03, head.ear[2]));
  const plan = {
    J: Object.fromEntries(Object.entries(J).map(([k, p]) => [k, v(p)])),
    fore: leg([J.shoulder, J.elbow, J.knee, J.fetlock, J.coronet], 0), hind: leg([J.hip, J.stifle, J.hock, J.hindFetlock, J.hindCoronet], 1),
    ears, tail: tail.slice(0, 4).map(v), rein: v(H(0.64, -0.115, 0)), poll: v(H(0.06, 0.05, 0)), wheelbase: J.shoulder[2] - J.hip[2]
  };
  plan.fore.at = lerp(J.shoulder[2], J.elbow[2], 0.4);
  plan.hind.at = J.hip[2] - 0.03;
  _plans.set(kind, plan);
  return plan;
}

const makeFoot = (i) => ({
  i, side: i % 2 ? -1 : 1, hind: i > 1, air: false, clock: 0, w: 0, time: 0.4, // (its own place in the stride; how far it has swung)
  x: 0, y: 0, z: 0, yaw: 0, tip: 0, load: 1, fold: 0, // the point of the toe, which way it looks, how far the heel is up, how much weight is on it
  fx: 0, fy: 0, fz: 0, ftip: 0, tx: 0, ty: 0, tz: 0, rest: 0, miss: 0, strain: 0
});

/**
 * An animal that walks, trots or canters to where it is put. Its feet stand still on the ground while they carry it. pose: what the material reads.
 * o: { kind: 'horse' | 'donkey', size (1: as in KINDS), seed, seat: how far in front of its middle (z of the bind pose) the point lies that is put at x, z }
 */
class Beast {
  constructor({ kind = 'donkey', size = 1, seed = 1, seat = 0 } = {}) {
    Object.assign(this, { kind, size, seed, seat, plan: planOf(kind), pose: new Float32Array(STRIDE * 4), feet: [0, 1, 2, 3].map(makeFoot) });
    Object.assign(this, { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0, speed: 0, go: 0, trot: 0, canter: 0, clock: chance(seed, 4), bend: 0, turning: 0, slope: 0, groundY: 0, time: chance(seed, 5) * 50, lean: 0, effort: 0, nod: 0, placed: false });
    Object.assign(this, { lowered: 0, gazeYaw: 0, gazePitch: 0, wantLow: 0, lookAt: null, resting: -1, restAt: 4 + 8 * chance(seed, 6), swish: 0, swishAt: 2, dip: 0 });
    this.ears = [0, 1].map((k) => ({ yaw: 0, tilt: 0, wantYaw: 0, wantTilt: 0, at: 1 + 3 * chance(seed, 7 + k), flick: 0 }));
    this.joint = Array.from({ length: BONES }, V3); // where each bone's joint is, and how it is turned, in the world
    this.turn = Array.from({ length: BONES }, Q4);
    this.hand = null; // where the end of the rein is held; otherwise it hangs at the saddle
  }

  /** Puts bone b with its joint at p (and its bind joint `from`), turned by q */
  put(b, from, p, q) {
    const s = this.size, a = this.pose, o = b * 12, { x, y, z, w } = q;
    const r0 = 1 - 2 * (y * y + z * z), r1 = 2 * (x * y - w * z), r2 = 2 * (x * z + w * y), r3 = 2 * (x * y + w * z), r4 = 1 - 2 * (x * x + z * z), r5 = 2 * (y * z - w * x), r6 = 2 * (x * z - w * y), r7 = 2 * (y * z + w * x), r8 = 1 - 2 * (x * x + y * y);
    a[o] = r0 * s; a[o + 1] = r1 * s; a[o + 2] = r2 * s; a[o + 3] = p.x - s * (r0 * from.x + r1 * from.y + r2 * from.z);
    a[o + 4] = r3 * s; a[o + 5] = r4 * s; a[o + 6] = r5 * s; a[o + 7] = p.y - s * (r3 * from.x + r4 * from.y + r5 * from.z);
    a[o + 8] = r6 * s; a[o + 9] = r7 * s; a[o + 10] = r8 * s; a[o + 11] = p.z - s * (r6 * from.x + r7 * from.y + r8 * from.z);
    if (this.joint[b] !== p) this.joint[b].copy(p);
    if (this.turn[b] !== q) this.turn[b].copy(q);
  }

  /** Where the point `at` of the bind pose is now if bone b moves it */
  point(b, at, out) {
    const a = this.pose, o = b * 12, { x, y, z } = at;
    return out.set(a[o] * x + a[o + 1] * y + a[o + 2] * z + a[o + 3], a[o + 4] * x + a[o + 5] * y + a[o + 6] * z + a[o + 7], a[o + 8] * x + a[o + 9] * y + a[o + 10] * z + a[o + 11]);
  }

  /** Where the toe of a foot stands when the animal stands square at (x, z), looking towards yaw */
  home(foot, x, z, yaw, out) {
    const { toe } = foot.hind ? this.plan.hind : this.plan.fore, s = this.size, l = foot.side * toe.x * s, f = (toe.z - this.seat) * s, c = Math.cos(yaw), d = Math.sin(yaw);
    return out.set(x + c * l + d * f, 0, z - d * l + c * f);
  }

  /** Stands at (x, z), looking towards yaw */
  stand(x, z, yaw, ground) {
    Object.assign(this, { x, z, yaw, vx: 0, vz: 0, speed: 0, go: 0, trot: 0, canter: 0, bend: 0, turning: 0, placed: true, slopeSet: false });
    for (const foot of this.feet) {
      this.home(foot, x, z, yaw, _foot);
      const out = (chance(this.seed, 20 + foot.i) - 0.5) * 0.1 * this.size;
      foot.x = _foot.x + Math.sin(yaw) * out; foot.z = _foot.z + Math.cos(yaw) * out; foot.y = ground(foot.x, foot.z); foot.yaw = yaw; foot.air = false; foot.tip = foot.rest = foot.fold = foot.w = 0;
    }
    this.groundY = null;
    this.update(0, x, z, yaw, ground);
  }

  /** Goes to (x, z), looking towards yaw; ground(x, z): how high it is there */
  update(dt, x, z, yaw, ground) {
    if (!this.placed || Math.hypot(x - this.x, z - this.z) > 3) { this.placed = true; this.stand(x, z, yaw, ground); return; }
    this.time += dt;
    const k = near1(dt, 0.09), step = Math.max(dt, 1e-4), s = this.size;
    if (dt > 0) {
      this.vx += ((x - this.x) / step - this.vx) * k;
      this.vz += ((z - this.z) / step - this.vz) * k;
      const rate = wrap(yaw - this.yaw) / step;
      this.turning += (limit(rate, 3) - this.turning) * near1(dt, 0.16);
    }
    this.x = x; this.z = z; this.yaw = yaw;
    const fast = this.vx * Math.sin(yaw) + this.vz * Math.cos(yaw), speed = Math.max(0, fast), ease = near1(dt, 0.3), quick = speed / Math.sqrt(s);
    this.speed = speed;
    this.go += (smooth(0.04, 0.45, speed + Math.abs(this.turning) * 0.25) - this.go) * near1(dt, 0.2);
    this.trot += (smooth(1.8, 2.3, quick) - this.trot) * ease;
    this.canter += (smooth(4.0, 4.6, quick) - this.canter) * ease;
    this.effort += (clamp(speed / 5) - this.effort) * near1(dt, speed / 5 > this.effort ? 4 : 14);
    this.bend += (limit(this.turning * 0.42, 0.42) - this.bend) * near1(dt, 0.25);
    // At rest it takes the weight off one hind leg for a while, then off the other
    if (this.go > 0.05) { this.resting = -1; this.restAt = this.time + 3 + 5 * chance(this.seed, Math.floor(this.time)); } else if (this.time > this.restAt) {
      this.resting = this.resting < 0 ? (chance(this.seed, Math.floor(this.time)) < 0.5 ? 2 : 3) : -1;
      this.restAt = this.time + (this.resting < 0 ? 2 : 14) + 10 * chance(this.seed, Math.floor(this.time) + 1);
    }
    const { canter: C, trot: T } = this, W = 1 - T, mix3 = (key) => lerp(lerp(GAITS.walk[key], GAITS.trot[key], T), GAITS.canter[key], C), pace = PACE[this.kind];
    const f = lerp(lerp(pace.walk[0] + pace.walk[1] * quick, pace.trot[0] + pace.trot[1] * quick, T), pace.canter[0] + pace.canter[1] * quick, C) / Math.sqrt(s) * (1 + 0.15 * Math.min(1, Math.abs(this.turning)));
    const down = mix3('down'), moving = this.go > 0.12;
    if (moving) this.clock += f * dt;
    this.stride = { f, down, lift: mix3('lift') * s, fold: mix3('fold'), tip: mix3('tip') };
    for (const foot of this.feet) this.move(foot, dt, moving, ground, T, C);
    this.trunk(dt, ground, W, T, C);
    for (const foot of this.feet) this.leg(foot);
    this.neck(dt, W, T, C);
    this.tail(dt, C);
    this.extras(dt);
  }

  /** One foot: standing where it was put down, or swinging to where it will be needed */
  move(foot, dt, moving, ground, T, C) {
    const { f, down, lift, fold, tip } = this.stride, { x, z, yaw, size: s, vx, vz, turning } = this, i = foot.i;
    const beat = lerp(lerp(GAITS.walk.beat[i], GAITS.trot.beat[i], T), GAITS.canter.beat[i], C), clock = this.clock - beat;
    let phase = clock - Math.floor(clock);
    if (!foot.air) {
      let lifts = false;
      if (moving) {
        lifts = phase > down && phase < 0.93;
      } else if (this.go < 0.1) {
        // Standing: a foot left behind steps under the body, one at a time
        this.home(foot, x, z, yaw, _foot);
        if (this.resting === i) { _foot.x += Math.sin(yaw) * 0.09 * s; _foot.z += Math.cos(yaw) * 0.09 * s; }
        const off = Math.hypot(_foot.x - foot.x, _foot.z - foot.z), want = this.resting === i ? 1 : 0;
        if ((off > 0.13 * s || (want && off > 0.05 * s && !foot.rest)) && !this.feet.some((o) => o.air)) lifts = true;
        foot.rest += ((want && off < 0.06 * s ? 1 : 0) - foot.rest) * near1(dt, 0.35);
      }
      if (lifts) Object.assign(foot, { air: true, w: 0, fx: foot.x, fy: foot.y, fz: foot.z, ftip: foot.tip, time: moving ? (1 - down) / f : 0.42, lead: moving });
      else {
        const late = moving && phase < down ? smooth(0.7, 1, phase / down) : 0;
        foot.strain += (Math.min(0.6, foot.miss * 9 / s) * smooth(0.4, 0.6, phase / down) - foot.strain) * near1(dt, 0.03); // (a leg that does not reach rolls onto the toe)
        foot.tip = Math.max(late * late * tip * (foot.hind ? 1 : 0.9) + foot.strain, foot.rest * 0.62, foot.tip - dt * 6);
        foot.load = moving ? Math.sin(Math.PI * clamp(phase / down)) ** 0.7 : 1 - foot.rest;
        foot.fold = Math.max(0, foot.fold - dt * 5);
      }
    }
    if (!foot.air) return;
    if (moving && foot.lead) {
      // (its own clock, kept in step with the stride's)
      const due = clamp((phase - down) / (1 - down)), own = foot.w + dt / foot.time;
      foot.w = phase < down * 0.5 ? Math.max(own, foot.w + dt * 6) : lerp(own, Math.max(due, foot.w), near1(dt, 0.05));
    } else foot.w += dt / foot.time;
    const w = Math.min(1, foot.w), left = Math.max(0, 1 - w) * foot.time, ahead = moving ? left + down / f * (foot.hind ? 0.53 : 0.43) : 0, spin = yaw + limit(turning, 2) * ahead * 0.8;
    const mid = yaw + limit(turning, 2) * ahead * 0.4, v = Math.hypot(vx, vz), along = v > 0.1 ? wrap(mid - yaw) : 0, c = Math.cos(along), d = Math.sin(along);
    this.home(foot, x + (vx * c + vz * d) * ahead, z + (vz * c - vx * d) * ahead, spin, _foot);
    if (this.resting === i && !moving) { _foot.x += Math.sin(yaw) * 0.09 * s; _foot.z += Math.cos(yaw) * 0.09 * s; }
    foot.tx = _foot.x; foot.tz = _foot.z; foot.ty = ground(_foot.x, _foot.z);
    const e = w * w * (3 - 2 * w), far = Math.hypot(foot.tx - foot.fx, foot.tz - foot.fz), high = lift * clamp(0.35 + far * 1.1) * (foot.hind ? 0.8 : 1);
    foot.x = lerp(foot.fx, foot.tx, e); foot.z = lerp(foot.fz, foot.tz, e);
    foot.y = lerp(foot.fy, foot.ty, e) + high * Math.sin(Math.PI * w ** 0.8);
    foot.yaw = yaw + wrap(spin - yaw) * e;
    const much = clamp(0.25 + far);
    foot.tip = foot.ftip * (1 - smooth(0, 0.7, w)) + much * tip * 0.85 * bump(w, 0, 0.85) - 0.16 * much * bump(w, 0.72, 1);
    foot.fold = fold * much * smooth(0, 0.42, w) * (1 - smooth(0.42, 0.9, w));
    foot.load = 0;
    if (foot.w >= 1) Object.assign(foot, { air: false, x: foot.tx, y: foot.ty, z: foot.tz, tip: 0, fold: 0, w: 0 });
  }

  trunk(dt, ground, W, T, C) {
    const { plan: { J, fore, hind, wheelbase }, size: s, x, z, yaw, go, clock, time } = this, F = Math.sin(yaw), G = Math.cos(yaw), P = 2 * Math.PI, breath = Math.sin(time * lerp(1.6, 7, this.effort));
    // The ground under shoulders and hips
    const a = (fore.at - this.seat) * s, b = (hind.at - this.seat) * s, ya = ground(x + F * a, z + G * a), yb = ground(x + F * b, z + G * b), slope = Math.atan2(ya - yb, a - b), y = yb + (ya - yb) * -b / (a - b);
    const soft = this.groundY === null || dt === 0 ? 1 : near1(dt, 0.1);
    this.groundY = lerp(this.groundY ?? y, y, soft);
    this.slope = lerp(this.slope, slope, soft);
    // How shoulders and hips rise and fall: the walk vaults over each leg in turn, the trot springs, the canter rocks
    const walk = go * W, trot = T * (1 - C), at = (k) => Math.cos(P * (clock - k));
    let front = walk * -0.012 * Math.cos(2 * P * (clock - 0.06)) + trot * -0.024 * Math.cos(2 * P * (clock - 0.235)) + C * 0.05 * at(0.99);
    let back = walk * -0.016 * Math.cos(2 * P * (clock - 0.05 - 0.25 * 0)) + trot * -0.027 * Math.cos(2 * P * (clock - 0.235)) + C * 0.05 * at(0.63);
    const hip = this.resting > 1 ? this.feet[this.resting].rest : 0, sag = go * 0.014 + trot * 0.024 + C * 0.05;
    const short = this.feet.reduce((m, o) => Math.max(m, o.miss), 0);
    this.dip += (short * 1.2 - this.dip) * near1(dt, short > this.dip ? 0.03 : 0.35); // (it stoops a little where the ground falls away)
    front = (front - sag - this.dip) * s; back = (back - sag - hip * 0.012 - this.dip * 0.6) * s;
    const rock = Math.atan2(front - back, wheelbase * s), sway = (walk * 0.014 * Math.sin(P * (clock + 0.1)) + (1 - go) * 0.006 * Math.sin(time * 0.5)) * s, side = hip * (this.resting === 2 ? -1 : 1) * 0.02 * s;
    const lean = limit(-this.turning * this.speed / 9.81, 0.16) * 0.8;
    this.lean += (lean - this.lean) * near1(dt, 0.2);
    const roll = this.lean + walk * 0.022 * Math.sin(P * (clock + 0.02)), pivot = _near.set(0, J.back.y, this.seat);
    this.rock = rock;
    const q = this.turn[BONE.BACK].setFromAxisAngle(AXIS[1], yaw);
    turned(q, this.bend * 0.1, -this.slope * 0.92 - rock, roll);
    // (the pivot over the point the animal is put at)
    const share = clamp((this.seat - hind.at) / (fore.at - hind.at)), lift = lerp(back, front, share);
    _v.subVectors(J.back, pivot).multiplyScalar(s).applyQuaternion(q);
    this.put(BONE.BACK, J.back, this.joint[BONE.BACK].set(x + G * (sway + side) + _v.x, this.groundY + J.back.y * s + lift + _v.y, z - F * (sway + side) + _v.z), q);
    const spine = C * 0.075 * at(0.25), wag = walk * 0.035 * Math.sin(P * (clock + 0.12));
    this.put(BONE.CHEST, J.chest, this.point(BONE.BACK, J.chest, this.joint[BONE.CHEST]), turned(this.turn[BONE.CHEST].copy(q), this.bend * 0.45 - wag * 0.4, spine * 0.4, 0));
    this.put(BONE.PELVIS, J.pelvis, this.point(BONE.BACK, J.pelvis, this.joint[BONE.PELVIS]), turned(this.turn[BONE.PELVIS].copy(q), -this.bend * 0.5 + wag, -spine, walk * 0.03 * Math.sin(P * (clock - 0.13)) + hip * (this.resting === 2 ? -1 : 1) * 0.055));
    this.breath = (breath * 0.5 + 0.5) * lerp(0.006, 0.011, this.effort) + Math.sin(time * 0.21) * 0.001;
  }

  /** From shoulder or hip down to the foot: the joints fold in the leg's own plane until the toe reaches where it is */
  leg(foot) {
    const { plan, size: s } = this, L = foot.hind ? plan.hind : plan.fore, side = foot.side, first = (foot.hind ? BONE.HIND : BONE.FORE) + (side > 0 ? 0 : foot.hind ? 5 : 6);
    const top = foot.hind ? BONE.PELVIS : BONE.CHEST, mirrorX = (p, out) => out.set(p.x * side, p.y, p.z), [, , , ankle, crown] = L.joints;
    // Hoof and pastern, from the toe up: the heel comes up round the toe, the fetlock sinks under the weight
    const across = _far.set(Math.cos(foot.yaw), 0, -Math.sin(foot.yaw)), slope = (foot.air ? 0.4 : 1) * -this.slope, qHoof = _qa.setFromAxisAngle(AXIS[1], foot.yaw);
    turned(qHoof, 0, foot.tip + slope);
    const hoof = first + (foot.hind ? HIND.HOOF : FORE.HOOF), pastern = hoof - 1, cannon = hoof - 2;
    this.turn[hoof].copy(qHoof);
    mirrorX(crown, _v).sub(mirrorX(L.toe, _w)).multiplyScalar(s).applyQuaternion(qHoof);
    const C = this.joint[hoof].set(foot.x + _v.x, foot.y + _v.y - 0.013 * s * foot.load, foot.z + _v.z); // (the sand gives under the weight)
    this.put(hoof, mirrorX(crown, _w), C, this.turn[hoof]);
    const sink = foot.load * 0.12 * (0.5 + this.trot * 0.6 + this.canter * 0.5) * (1 - foot.tip) - foot.tip * 0.14 + (foot.air ? 0.35 * foot.fold / 1.4 : 0);
    turned(qHoof, 0, -sink * (foot.air ? -1 : 1));
    this.turn[pastern].copy(qHoof);
    mirrorX(ankle, _v).sub(mirrorX(crown, _w)).multiplyScalar(s).applyQuaternion(qHoof);
    const A = this.joint[pastern].copy(C).add(_v);
    this.put(pastern, mirrorX(ankle, _w), A, this.turn[pastern]);
    // Hip, or the shoulder that slides on the ribs as the blade turns
    const root = this.joint[first + (foot.hind ? 0 : 1)];
    let start;
    if (foot.hind) start = this.point(top, mirrorX(L.joints[0], _w), root);
    else {
      const blade = first + FORE.SHOULDER, B = this.point(top, mirrorX(plan.J.blade, _w), this.joint[blade]);
      _v.subVectors(A, B);
      const reach = Math.atan2(_v.x * Math.sin(this.yaw) + _v.z * Math.cos(this.yaw), -_v.y) - this.slope - Math.atan2(ankle.z - plan.J.blade.z, plan.J.blade.y - ankle.y);
      turned(this.turn[blade].copy(this.turn[top]), 0, limit(-reach * 0.3 + (foot.air ? -0.05 * foot.fold : 0), 0.24));
      this.put(blade, mirrorX(plan.J.blade, _w), B, this.turn[blade]);
      start = this.point(blade, mirrorX(L.joints[0], _w), root);
    }
    // The leg's plane: down to the fetlock, and forwards in it
    const down = _d.subVectors(A, start), far = down.length() / s, bodyX = _v.copy(AXIS[0]).applyQuaternion(this.turn[top]).lerp(across, 0.5);
    down.normalize();
    bodyX.addScaledVector(down, -bodyX.dot(down)).normalize();
    const front = _w.crossVectors(bodyX, down).negate(), [a, b, c] = L.flat, fold = foot.fold;
    // How far to fold for that length: elbow and knee by turns, or stifle and hock, which only fold together
    let lo = foot.hind ? -0.42 : -0.5, hi = 1.5, u = 0, v = 0, p1 = 0, p2 = 0;
    const shape = (k) => {
      p1 = foot.hind ? -k : k; p2 = foot.hind ? -k + k * 0.94 : k - fold;
      const c1 = Math.cos(p1), s1 = Math.sin(p1), c2 = Math.cos(p2), s2 = Math.sin(p2);
      u = a[0] + b[0] * c1 - b[1] * s1 + c[0] * c2 - c[1] * s2; v = a[1] + b[0] * s1 + b[1] * c1 + c[0] * s2 + c[1] * c2;
      return Math.sqrt(u * u + v * v);
    };
    if (!foot.hind) lo += fold * 0.45;
    foot.miss = Math.max(0, far - shape(lo));
    for (let n = 0; n < 16; n++) { const k = (lo + hi) / 2; if (shape(k) > far) lo = k; else hi = k; }
    const longer = Math.max(1, far / shape((lo + hi) / 2)); // (the centimetre it may lack is shared between the joints)
    const whole = -Math.atan2(v, u), bones = [first + (foot.hind ? 0 : 1), first + (foot.hind ? 1 : 2), cannon], angles = [whole, whole + p1, whole + p2];
    for (let n = 0; n < 3; n++) {
      const [d0, f0] = L.flat[n], c0 = Math.cos(angles[n]), s0 = Math.sin(angles[n]), dn = d0 * c0 - f0 * s0, fw = d0 * s0 + f0 * c0, way = _near.copy(down).multiplyScalar(dn).addScaledVector(front, fw);
      const lean = (L.joints[n + 1].x - L.joints[n].x) * side; // (what the bone leans to the side in the bind pose stays with it)
      const bind = _foot.set(L.joints[n].x * side, L.joints[n].y, L.joints[n].z), B = this.joint[bones[n]], q = this.turn[bones[n]];
      if (n) B.copy(this.joint[bones[n - 1]]).add(this.reach);
      this.reach ||= V3();
      this.reach.copy(way).multiplyScalar(s * longer);
      frameOf(way.addScaledVector(bodyX, 0), bodyX, q);
      q.multiply(side > 0 ? L.frames[n] : this.frameR(L, n));
      this.put(bones[n], bind, B, q);
    }
  }

  /** The bind frames of a right leg's bones: those of the left, mirrored */
  frameR(L, n) {
    L.right ||= L.frames.map((_, i) => frameOf(_z.set(-(L.joints[i + 1].x - L.joints[i].x), L.joints[i + 1].y - L.joints[i].y, L.joints[i + 1].z - L.joints[i].z).clone(), AXIS[0], Q4()).invert());
    return L.right[n];
  }

  neck(dt, W, T, C) {
    const { plan: { J }, go, clock, time, seed, kind } = this, P = 2 * Math.PI, idle = 1 - go, horse = kind === 'horse', soft = near1(dt, 0.5);
    // At ease the head sinks, more so on a donkey; it nods with the walk, and with the canter
    const drowsy = 0.5 + 0.5 * Math.sin(time * 0.11 + seed), low = idle * (horse ? 0.12 + 0.16 * drowsy : 0.2 + 0.3 * drowsy) * (this.lookAt ? 0.25 : 1) + this.wantLow;
    this.lowered += (low - this.lowered) * soft;
    const nod = go * W * 0.055 * Math.sin(2 * P * (clock - 0.16)) + C * 0.1 * Math.sin(P * (clock - 0.52)) + T * (1 - C) * 0.012 * Math.sin(2 * P * clock), stretch = T * 0.05 + C * 0.16;
    let yaw = this.bend * 1.3 + idle * 0.12 * Math.sin(time * 0.23 + seed * 2), up = 0;
    if (this.lookAt) {
      const dx = this.lookAt.x - this.x, dz = this.lookAt.z - this.z, to = wrap(Math.atan2(dx, dz) - this.yaw);
      if (Math.abs(to) < 1.9) yaw += limit(to, 1.1) * 0.75;
    }
    this.gazeYaw += (yaw - this.gazeYaw) * near1(dt, 0.4);
    this.gazePitch += (up - this.gazePitch) * soft;
    const pitch = this.lowered + stretch + nod + this.rock * 0.5 + this.slope * 0.5, bones = [BONE.NECK1, BONE.NECK2, BONE.NECK3], joints = [J.neck1, J.neck2, J.neck3], share = [0.45, 0.35, 0.2], turn = [0.3, 0.3, 0.2];
    let parent = BONE.CHEST;
    for (let i = 0; i < 3; i++) {
      this.put(bones[i], joints[i], this.point(parent, joints[i], this.joint[bones[i]]), turned(this.turn[bones[i]].copy(this.turn[parent]), this.gazeYaw * turn[i], pitch * share[i], 0));
      parent = bones[i];
    }
    // (the head keeps its own level, for the most part)
    this.put(BONE.HEAD, J.head, this.point(parent, J.head, this.joint[BONE.HEAD]), turned(this.turn[BONE.HEAD].copy(this.turn[parent]), this.gazeYaw * 0.2, -(this.lowered * 0.45 + stretch * 0.9 + nod * 0.62 + this.rock * 0.5) + 0.03 * idle * Math.sin(time * 0.7 + seed), 0.04 * idle * Math.sin(time * 0.31 + seed)));
    // Ears: one listens here, the other there; now and then one flicks at a fly
    this.ears.forEach((ear, k) => {
      const side = k ? -1 : 1;
      if (time > ear.at) {
        const r = chance(seed + Math.floor(time * 7), k + 1), r2 = chance(seed + Math.floor(time * 5), k + 3);
        if (r < 0.3) ear.flick = 1; else { ear.wantYaw = r2 < 0.5 ? 0 : (r2 - 0.4) * 2.2; ear.wantTilt = r2 < 0.5 ? 0.04 : -0.25 * r2 - 0.08; }
        ear.at = time + (r < 0.3 ? 0.7 : 1.1) + 2.4 * r2;
      }
      ear.flick = Math.max(0, ear.flick - dt * 3.2);
      const e = near1(dt, 0.12), flick = Math.sin(ear.flick * 19) * ear.flick, loose = horse ? 0.02 : 0.07;
      ear.yaw += (ear.wantYaw * (1 - 0.3 * go) - ear.yaw) * e;
      ear.tilt += (ear.wantTilt - 0.3 * C - ear.tilt) * e;
      const bone = BONE.EAR + k, at = _far.set(this.plan.ears.x * side, this.plan.ears.y, this.plan.ears.z), q = this.turn[bone].copy(this.turn[BONE.HEAD]);
      turned(q, side * (ear.yaw + flick * 0.5), ear.tilt - loose * go * Math.sin(2 * P * (clock - 0.3)), -side * ((horse ? 0 : 0.1 * this.lowered) + flick * 0.22));
      this.put(bone, at, this.point(BONE.HEAD, at, this.joint[bone]), q);
    });
  }

  tail(dt, C) {
    const { plan, time, seed, go, clock, kind } = this, P = 2 * Math.PI, horse = kind === 'horse';
    if (time > this.swishAt) { this.swish = 1; this.swishSide = -(this.swishSide || 1); this.swishAt = time + 2.5 + 7 * chance(seed + Math.floor(time), 9); }
    this.swish = Math.max(0, this.swish - dt * 0.75);
    const hang = (0.05 + 0.09 * go) * Math.sin(P * clock + 0.5) + 0.035 * Math.sin(time * 0.9 + seed), stream = this.trot * 0.22 + C * (horse ? 0.65 : 0.4) + go * 0.05, hit = this.swish;
    let parent = BONE.PELVIS;
    for (let i = 0; i < 4; i++) {
      const b = BONE.TAIL + i, late = hit > 0 ? Math.sin(clamp((1 - hit) * 1.5 - i * 0.12, 0, 1) * Math.PI * 2) * hit * (this.swishSide || 1) * [0.26, 0.4, 0.5, 0.5][i] : 0;
      const wave = hang * [0.4, 0.6, 0.8, 0.9][i] * Math.cos(i * 0.5) + this.bend * -0.1 + late, back = -stream * [0.35, 0.55, 0.35, -0.1][i] + (i ? C * 0.07 * Math.sin(P * clock - i * 0.9) : 0) - this.slope * (i ? 0 : 0.5);
      this.put(b, plan.tail[i], this.point(parent, plan.tail[i], this.joint[b]), turned(this.turn[b].copy(this.turn[parent]), 0, -back, wave));
      parent = b;
    }
  }

  /** Loads swing, and what the material wants to know */
  extras() {
    const { plan: { J }, go, clock, trot, canter, pose } = this, P = 2 * Math.PI, jolt = go * (0.02 + 0.045 * trot + 0.04 * canter);
    for (const side of [1, -1]) {
      const b = BONE.LOAD + (side > 0 ? 0 : 1), at = _far.set(side * 0.13, J.back.y + 0.1, J.back.z);
      this.put(b, at, this.point(BONE.BACK, at, this.joint[b]), turned(this.turn[b].copy(this.turn[BONE.BACK]), 0, jolt * 0.8 * Math.sin(2 * P * clock + 1) + this.slope * 0.4, side * (jolt * (1 + Math.sin(2 * P * clock + (side > 0 ? 0 : 1.2)))) - this.lean * 0.5));
    }
    const o = (LOOKS + 5) * 4, blow = 0.1 * canter + 0.04 * trot;
    pose[o] = this.breath || 0;
    pose[o + 1] = -this.vx * blow * 0.12 + 0.012 * Math.sin(this.time * 1.7);
    pose[o + 2] = -this.vz * blow * 0.12 + 0.012 * Math.sin(this.time * 1.3 + 1);
    this.rein();
  }

  /** The rein hangs from the head to the hand */
  rein() {
    const { plan: { rein }, go, clock, size: s } = this, P = 2 * Math.PI;
    // (every point of the rein is bound to where it is tied; its three bones carry that point to the head, to the lowest of the slack and to the hand)
    const from = this.point(BONE.HEAD, rein, _v), to = this.hand ? _w.copy(this.hand) : this.point(BONE.BACK, _far.set(0.05, KINDS[this.kind].withers[0] + 0.005, KINDS[this.kind].withers[1] - 0.14), _w), long = from.distanceTo(to), slack = this.hand ? 0.1 : 0.32;
    this.put(BONE.REIN_END, rein, this.joint[BONE.REIN_END].copy(to), this.turn[BONE.BACK]);
    _near.addVectors(from, to).multiplyScalar(0.5);
    _near.y -= slack * Math.min(1, 1.1 / Math.max(0.4, long)) * s * (1 + 0.12 * go * Math.sin(2 * P * clock));
    _near.x += Math.cos(this.yaw) * 0.09 * s * go * Math.sin(P * clock); _near.z -= Math.sin(this.yaw) * 0.09 * s * go * Math.sin(P * clock);
    // (over the neck and not through it: the slack lies to the left)
    const left = this.hand ? 0.24 : 0.26;
    _near.x += Math.cos(this.yaw) * left * s; _near.z -= Math.sin(this.yaw) * left * s;
    this.put(BONE.REIN, rein, this.joint[BONE.REIN].copy(_near), this.turn[BONE.BACK]);
  }
}

export { Beast, BONE, anatomy, BONES, FORE, HIND, KINDS, LOOKS, NETS, PART, STRIDE, TAILS, Mesh, Skin, buildBody, coatMaterial, tackMaterial, gradient, mirrored, lerp, clamp, smooth, table };
