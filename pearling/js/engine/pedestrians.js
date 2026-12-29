import * as THREE from 'three/webgpu';
import {
  Fn, If, float, int, uint, vec2, vec3, vec4, color, attribute, instanceIndex, attributeArray, normalLocal, varying, vertexStage,
  texture, positionView, normalView, normalWorldGeometry, positionViewDirection, cross, normalize, atan, abs, sign, sin, cos, dot,
  length, floor, fract, fwidth, sqrt, max, min, clamp, mix, step, smoothstep, select, positionWorld, property, varyingProperty, exp
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, prand } from './random.js';
import { skyUniforms } from './shading.js';
import { steady } from './underwater.js';
import { EYE, KIND, LIVE_KEYS, FACE_KEYS, FACE_ROWS, SKIN, eyeColour, faceNodes, faceOf, faceTile, headGeometries, lipMask, openNormal, overSkin, shapeFace } from './head.js';

// The people of the walk: one skinned mesh that is anybody (its head is modelled in head.js), drawn in one instanced draw per level of detail, with 15-bone
// poses in a storage buffer and seeded looks. Taken over from Roam Bahrain (js/pedestrians.js) and dressed for 1912: the long
// loose shirt, the wizar round the waist, cloaks, headcloths, turbans and bare feet are all part of the mesh, folded away to
// a point on those who go without. PersonRig plants footsteps in world space and places the legs with two-bone IK; it also
// sits people down, on a bench, a mat or their heels, and gives their hands something to do.
//
// What the clothes rest on: a photograph of pearl merchants and boatmen at Bahrain, about 1911 to 1912 (loose pale shirts to
// the shin, sleeves rolled, chequered cloths wound round the head, a dark sleeveless cloak, a thick lobed agal, bare feet);
// P. W. Harrison, The Arab at Home (1924), who practised in Bahrain; and J. G. Lorimer, Gazetteer of the Persian Gulf
// (1908). The photograph is black and white, so the colours are a guess within what cotton, wool and indigo give.

// ============================================================================
// 1. SKELETON
// ============================================================================
const BONE = {
  PELVIS: 0, CHEST: 1, HEAD: 2, UPPER_ARM_L: 3, FOREARM_L: 4, UPPER_ARM_R: 5, FOREARM_R: 6, THIGH_L: 7, SHIN_L: 8, FOOT_L: 9,
  TOE_L: 10, THIGH_R: 11, SHIN_R: 12, FOOT_R: 13, TOE_R: 14
};
const BONE_COUNT = 15;
// vec4s per person in the pose buffer: (quaternion) and (translation, scale) per bone, the looks (4 vec4s, see packPerson),
// the robe (hem height, metres round it, how far the hem trails in x & z), then the build (how loose the shirt hangs, whether
// it is a woman, girth, how long the beard is) and the lap (whether the cloth falls from the knees to the ground, as on who
// sits cross-legged, how high that ground is, and how far the left and the right hand are closed); and the face
const LOOKS = BONE_COUNT * 2;
const ROBE = LOOKS + 4;
const BUILD = ROBE + 1;
const LAP = BUILD + 1;
const FACE = LAP + 1; // how the face differs from the mean, then what it feels (engine/head.js)
const STRIDE = FACE + FACE_ROWS;
const LIVE = Object.fromEntries(LIVE_KEYS.map((name, i) => [name, FACE * 4 + FACE_KEYS.length + i])); // (where in the pose what a face feels is written)

// Bind pose (metres, a 1.75 m person standing at the origin facing +Z, +X on their left): legs straight down, arms
// hanging 8 degrees out from the body
const THIGH = 0.42;
const SHIN = 0.42;
const ANKLE_H = 0.08;
const HIP_X = 0.09;
const UPPER_ARM = 0.3;
const FOREARM = 0.255;
const ARM_BIND_ABDUCTION = 0.14;
const PELVIS_Y = 0.96;
const HIP_Y = ANKLE_H + SHIN + THIGH;
const SHOULDER = [0.185, 1.43, -0.015];
const SIDES = [1, -1]; // left (+X), right (-X)
const LIMB = {
  upperArm: [BONE.UPPER_ARM_L, BONE.UPPER_ARM_R],
  forearm: [BONE.FOREARM_L, BONE.FOREARM_R],
  thigh: [BONE.THIGH_L, BONE.THIGH_R],
  shin: [BONE.SHIN_L, BONE.SHIN_R],
  foot: [BONE.FOOT_L, BONE.FOOT_R],
  toe: [BONE.TOE_L, BONE.TOE_R]
};
const BIND = (() => {
  const j = [], v = (x, y, z) => new THREE.Vector3(x, y, z);
  j[BONE.PELVIS] = v(0, PELVIS_Y, 0);
  j[BONE.CHEST] = v(0, 1.12, -0.01);
  j[BONE.HEAD] = v(0, 1.52, -0.012);
  SIDES.forEach((side, k) => {
    j[LIMB.upperArm[k]] = v(side * SHOULDER[0], SHOULDER[1], SHOULDER[2]);
    j[LIMB.forearm[k]] = v(side * (SHOULDER[0] + Math.sin(ARM_BIND_ABDUCTION) * UPPER_ARM),
      SHOULDER[1] - Math.cos(ARM_BIND_ABDUCTION) * UPPER_ARM, SHOULDER[2]);
    j[LIMB.thigh[k]] = v(side * HIP_X, HIP_Y, 0);
    j[LIMB.shin[k]] = v(side * HIP_X, ANKLE_H + SHIN, 0);
    j[LIMB.foot[k]] = v(side * HIP_X, ANKLE_H, 0);
    j[LIMB.toe[k]] = v(side * HIP_X, 0.02, 0.135);
  });
  return j;
})();

// ============================================================================
// 2. THE MESH: LOFTED BODY, CLOTHES & HEADWEAR
// ============================================================================
const PART = {
  BODY: 0, LEG: 1, FOOT: 2, ARM: 3, HAND: 4, HEAD: 5, HAIR: 6, CAP: 7, SCARF: 8, TURBAN: 9, TAIL: 10, AGAL: 11, SLEEVE: 12, ROBE: 13, CLOAK: 14,
  EYE: 15, STRAND: 16, SHAYLA: 17
};
const FRONT = Math.PI / 2; // angles round a ring run from +x (the left) over the front to the right and the back

// The angle of column i of n; `warp`: how much closer together the columns stand at the front
const angleOf = (i, n, warp = 0) => {
  const s = (i / n) * Math.PI * 2;
  return s - warp * Math.sin(s - FRONT);
};
// Superellipse ring round a vertical axis (x across, z to the front `rzF` or back `rzB`); `bump(a)` pushes points out
function ringY(y, rx, rzF, rzB, cz, n, { ex = 2, bump = null, cx = 0, warp = 0 } = {}) {
  const e = 2 / ex;
  return Array.from({ length: n }, (_, i) => {
    const a = angleOf(i, n, warp), c = Math.cos(a), s = Math.sin(a);
    let x = Math.sign(c) * Math.abs(c) ** e * rx, z = Math.sign(s) * Math.abs(s) ** e * (s >= 0 ? rzF : rzB);
    const b = bump ? bump(a, x, z) : 0;
    if (b) {
      const r = Math.hypot(x, z) || 1;
      x += (x / r) * b;
      z += (z / r) * b;
    }
    return new THREE.Vector3(cx + x, y, cz + z);
  });
}

const _down = new THREE.Vector3(0, -1, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
// Ring round a limb axis `dir` (rows run along it): x stays roughly across the body, z to the front; `twist` turns it
function limbRing(center, dir, rx, rz, n, twist = 0) {
  const q = new THREE.Quaternion().setFromUnitVectors(_down, dir);
  return ringY(0, rx, rz, rz, 0, n).map((p) => p.applyAxisAngle(_yAxis, twist).applyQuaternion(q).add(center));
}

// Gaussians round angle a0 (wrapping) and round a value
function lobe(a, a0, width) {
  let d = a - a0;
  d -= Math.round(d / (Math.PI * 2)) * Math.PI * 2;
  return Math.exp(-(d * d) / (width * width));
}
const bell = (x, x0, width) => Math.exp(-(((x - x0) / width) ** 2));

// A profile table's row at height y (the first column, falling), smoothly between its rows
function profileAt(table, y) {
  if (y >= table[0][0]) return table[0];
  const i = table.findIndex((row, k) => k + 1 < table.length && y >= table[k + 1][0]);
  if (i < 0) return table[table.length - 1];
  const p = [table[Math.max(0, i - 1)], table[i], table[i + 1], table[Math.min(table.length - 1, i + 2)]];
  const t = (p[1][0] - y) / (p[1][0] - p[2][0]);
  return p[1].map((_, k) => 0.5 * (2 * p[1][k] + (p[2][k] - p[0][k]) * t + (2 * p[0][k] - 5 * p[1][k] + 4 * p[2][k] - p[3][k]) * t * t
    + (3 * p[1][k] - p[0][k] - 3 * p[2][k] + p[3][k]) * t * t * t));
}

// Closed loft through rings of equal size (rows of the surface), with optional caps (fans round their middle)
function loftRings(rings, capStart, capEnd) {
  const columns = rings[0].length, per = columns + 1;
  const positions = [], indices = [], rowOf = [], columnOf = [];
  rings.forEach((ring, i) => {
    for (let j = 0; j < per; j++) {
      const p = ring[j % columns];
      positions.push(p.x, p.y, p.z);
      rowOf.push(i);
      columnOf.push(j);
    }
  });
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let j = 0; j < columns; j++) {
      const a = i * per + j;
      indices.push(a, a + 1, a + per, a + 1, a + per + 1, a + per);
    }
  }
  const cap = (row, flip) => {
    const start = positions.length / 3, middle = new THREE.Vector3();
    rings[row].forEach((p, j) => {
      middle.add(p);
      positions.push(p.x, p.y, p.z);
      rowOf.push(row);
      columnOf.push(j);
    });
    middle.divideScalar(columns);
    positions.push(middle.x, middle.y, middle.z);
    rowOf.push(row);
    columnOf.push(-1);
    for (let j = 0; j < columns; j++) {
      const a = start + j, b = start + ((j + 1) % columns);
      indices.push(start + columns, flip ? b : a, flip ? a : b);
    }
  };
  if (capStart) cap(0, true);
  if (capEnd) cap(rings.length - 1, false);
  return { positions, indices, rowOf, columnOf, columns, per, rows: rings.length };
}

class BodyBuilder {
  constructor() {
    this.geometries = [];
  }

  /**
   * rows: { pts: the ring; a, b: the ring in its other two shapes (what they are depends on the part, see createPersonMaterial);
   * skin: [bone A, bone B, weight of B]; along: 0..1 down the part; and what the girth and the looseness of cloth push
   * outwards: axis (each point's offset from it) or dirs ([x, z] per column) }.
   * flat: normals below this height face less downwards, so that the crotch does not read as a dark gap; outside: how many of
   * the columns are the outside of a cloth, the others its inside
   */
  loft(rows, part, { capStart = false, capEnd = false, flat = -1, outside = 0 } = {}) {
    const lo = loftRings(rows.map((r) => r.pts), capStart, capEnd), count = lo.rowOf.length;
    const shape = (key) => (rows.some((r) => r[key]) ? loftRings(rows.map((r) => r[key] || r.pts), capStart, capEnd).positions : null);
    // (turned inside out where the rows run the other way round)
    let volume = 0;
    const P = lo.positions, at = (i) => new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), first = at(0);
    for (let i = 0; i < lo.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => at(lo.indices[i + k]).sub(first));
      volume += a.dot(b.cross(c));
    }
    if (volume < 0) for (let i = 0; i < lo.indices.length; i += 3) [lo.indices[i], lo.indices[i + 1]] = [lo.indices[i + 1], lo.indices[i]];

    const normalsOf = (positions) => {
      const g = new THREE.BufferGeometry();
      g.setIndex(lo.indices);
      g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      g.computeVertexNormals();
      const n = g.attributes.normal, v = new THREE.Vector3();
      for (let i = 0; i < lo.rows; i++) { // no seam where a ring closes
        const a = i * lo.per, b = a + lo.per - 1;
        v.set(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
        n.setXYZ(a, v.x, v.y, v.z);
        n.setXYZ(b, v.x, v.y, v.z);
      }
      for (let i = 0; i < n.count; i++) {
        if (positions[i * 3 + 1] >= flat || n.getY(i) >= 0) continue;
        v.set(n.getX(i), n.getY(i) * 0.3, n.getZ(i)).normalize();
        n.setXYZ(i, v.x, v.y, v.z);
      }
      return n;
    };
    const a = shape('a'), b = shape('b'), normal = normalsOf(P);
    // (a row whose edges meet, `closed`, faces on over the seam: the points tucked in behind it do not turn it)
    if (outside) rows.forEach((row, i) => {
      if (!row.closed) return;
      const [l, r, l1, r1] = [0, outside - 1, 1, outside - 2].map((j) => i * lo.per + j), v = new THREE.Vector3(normal.getX(l1) + normal.getX(r1), normal.getY(l1) + normal.getY(r1), normal.getZ(l1) + normal.getZ(r1)).normalize();
      for (const k of [l, r, i * lo.per + lo.columns]) normal.setXYZ(k, v.x, v.y, v.z);
    });
    const geo = new THREE.BufferGeometry();
    geo.setIndex(lo.indices);
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute('normal', normal);
    geo.setAttribute('normalA', a ? normalsOf(a) : normal.clone());
    // skin = (bone A, bone B, weight of B, part), extra = (way out x & z, 0..1 down the part, 0..1 round it or below 0 inside)
    const skin = new Float32Array(count * 4), extra = new Float32Array(count * 4), morphA = new Float32Array(count * 3),
      morphB = new Float32Array(count * 3);
    for (let v = 0; v < count; v++) {
      const row = rows[lo.rowOf[v]], j = lo.columnOf[v];
      skin.set([...row.skin, part], v * 4);
      const out = row.dirs ? row.dirs[Math.max(0, j) % lo.columns] : row.axis ? [P[v * 3] - row.axis.x, P[v * 3 + 2] - row.axis.z] : [0, 0];
      const round = !outside ? Math.max(0, j) / lo.columns : j < outside ? j / (outside - 1) : j === lo.columns ? 0 : -1;
      extra.set([...out, row.along ?? lo.rowOf[v] / (lo.rows - 1), round], v * 4);
      for (let k = 0; k < 3; k++) {
        if (a) morphA[v * 3 + k] = a[v * 3 + k] - P[v * 3 + k];
        if (row.dirsB) morphB[v * 3 + k] = k === 1 ? 0 : row.dirsB[Math.max(0, j) % lo.columns][k / 2] - out[k / 2];
        else if (b) morphB[v * 3 + k] = b[v * 3 + k] - P[v * 3 + k];
      }
    }
    geo.setAttribute('skin', new THREE.BufferAttribute(skin, 4));
    geo.setAttribute('extra', new THREE.BufferAttribute(extra, 4));
    geo.setAttribute('morphA', new THREE.BufferAttribute(morphA, 3));
    geo.setAttribute('morphB', new THREE.BufferAttribute(morphB, 3));
    this.geometries.push(geo);
  }

  build() {
    const geo = mergeGeometries(this.geometries);
    geo.computeBoundingSphere();
    return geo;
  }
}

// Profiles: [y, half width, depth to the front, to the back, middle z]. A lean working body
const TORSO = [
  [1.615, 0.046, 0.044, 0.054, -0.004], [1.575, 0.051, 0.049, 0.061, -0.008], [1.53, 0.057, 0.052, 0.064, -0.013],
  [1.5, 0.098, 0.062, 0.07, -0.018], [1.47, 0.16, 0.078, 0.082, -0.02], [1.44, 0.185, 0.092, 0.089, -0.018],
  [1.4, 0.183, 0.105, 0.093, -0.014], [1.34, 0.173, 0.112, 0.096, -0.01], [1.27, 0.161, 0.108, 0.093, -0.006],
  [1.2, 0.149, 0.101, 0.088, -0.002], [1.13, 0.142, 0.096, 0.084, 0], [1.06, 0.146, 0.095, 0.086, 0],
  [0.99, 0.158, 0.096, 0.097, 0], [0.935, 0.163, 0.093, 0.104, 0], [0.885, 0.15, 0.078, 0.1, 0], [0.845, 0.1, 0.055, 0.075, 0]
];
const TORSO_ROWS = {
  near: [1.615, 1.585, 1.565, 1.545, 1.525, 1.51, 1.497, 1.485, 1.472, 1.458, 1.435, 1.4, 1.36, 1.32, 1.28, 1.24, 1.2, 1.155, 1.115, 1.085, 1.06, 1.035, 1.005,
    0.96, 0.92, 0.88, 0.845],
  far: [1.615, 1.53, 1.48, 1.44, 1.34, 1.2, 1.1, 1.04, 0.97, 0.845]
};
function torsoSkin(y) {
  if (y > 1.6) return [BONE.CHEST, BONE.HEAD, 1];
  if (y > 1.52) return [BONE.CHEST, BONE.HEAD, 0.2 + 0.8 * smooth(1.52, 1.6, y)];
  if (y > 1.16) return [BONE.CHEST, BONE.CHEST, 0];
  return [BONE.PELVIS, BONE.CHEST, smooth(1.02, 1.16, y)];
}
// What shows of a chest and a back without a shirt
const anatomy = (y) => (a) => 0.013 * bell(y, 1.365, 0.05) * (lobe(a, FRONT - 0.55, 0.42) + lobe(a, FRONT + 0.55, 0.42))
  - 0.007 * bell(y, 1.36, 0.07) * lobe(a, FRONT, 0.13) - 0.007 * bell(y, 1.295, 0.02) * lobe(a, FRONT, 1)
  + 0.006 * bell(y, 1.475, 0.012) * lobe(a, FRONT, 0.9) + 0.009 * bell(y, 1.37, 0.06) * (lobe(a, -FRONT - 0.6, 0.4) + lobe(a, -FRONT + 0.6, 0.4))
  - 0.008 * smooth(1.45, 1.38, y) * lobe(a, -FRONT, 0.16) - 0.004 * bell(y, 1.17, 0.06) * lobe(a, FRONT, 0.12)
  + 0.004 * bell(y, 1.13, 0.07) * (lobe(a, FRONT - 0.35, 0.22) + lobe(a, FRONT + 0.35, 0.22));

// The neck: the two long muscles from behind the ears to the pit between the collarbones, and the throat between them
const throat = (y) => lerp(0.2, 1.25, clamp01((y - 1.485) / 0.11)); // how far from the front they run (radians)
const neck = (y) => (a) => (y < 1.47 ? 0 : 0.0052 * smooth(1.48, 1.51, y) * smooth(1.61, 1.56, y) * (lobe(a, FRONT - throat(y), 0.24) + lobe(a, FRONT + throat(y), 0.24))
  - 0.0075 * bell(y, 1.487, 0.016) * lobe(a, FRONT, 0.2) + 0.004 * bell(y, 1.553, 0.014) * lobe(a, FRONT, 0.2));

// Round each leg's axis (x = +-HIP_X), bare
const LEG = [
  [0.975, 0.054, 0.054, 0.054, 0], [0.925, 0.062, 0.07, 0.074, 0], [0.865, 0.076, 0.082, 0.086, 0.003], [0.77, 0.07, 0.076, 0.077, 0.006],
  [0.67, 0.062, 0.068, 0.065, 0.008], [0.59, 0.054, 0.06, 0.056, 0.008], [0.54, 0.049, 0.056, 0.049, 0.008], [0.5, 0.048, 0.057, 0.046, 0.008],
  [0.465, 0.044, 0.05, 0.045, 0.004], [0.415, 0.045, 0.046, 0.053, 0], [0.36, 0.047, 0.046, 0.059, -0.003], [0.3, 0.043, 0.043, 0.054, -0.004],
  [0.23, 0.034, 0.037, 0.041, -0.003], [0.17, 0.029, 0.033, 0.034, 0], [0.13, 0.029, 0.034, 0.034, 0.002], [0.105, 0.0325, 0.038, 0.034, 0.002],
  [0.075, 0.028, 0.038, 0.03, 0.001]
];
const LEG_ROWS = { near: LEG.map((r) => r[0]), far: [0.975, 0.865, 0.67, 0.54, 0.5, 0.44, 0.35, 0.2, 0.09] };
function legSkin(y, k) {
  const thigh = LIMB.thigh[k], shin = LIMB.shin[k], foot = LIMB.foot[k];
  if (y > 0.74) return [BONE.PELVIS, thigh, y > 0.95 ? 0.05 : y > 0.9 ? 0.3 : y > 0.84 ? 0.72 : 0.93];
  if (y > 0.44) return [thigh, shin, y > 0.55 ? 0 : y > 0.52 ? 0.12 : y > 0.48 ? 0.5 : 0.88];
  return [shin, foot, y > 0.15 ? 0 : y > 0.115 ? 0.25 : 0.7];
}

// [distance along the arm from the shoulder, rx, rz, offset towards the body's side, offset forward, kept from afar]
const ARM = [
  [-0.036, 0.016, 0.022, -0.052, -0.002, 1], [-0.026, 0.034, 0.042, -0.034, -0.001, 0], [-0.01, 0.046, 0.054, -0.016, 0, 1],
  [0.014, 0.0505, 0.057, -0.005, 0, 0], [0.05, 0.05, 0.055, 0, 0, 1],
  [0.1, 0.045, 0.05, 0.001, 0, 0], [0.16, 0.04, 0.046, 0, 0.003, 0], [0.22, 0.036, 0.041, 0, 0.001, 1], [0.27, 0.033, 0.037, 0, -0.003, 0],
  [0.3, 0.034, 0.038, 0, -0.005, 1], [0.33, 0.035, 0.041, 0, -0.002, 0], [0.37, 0.036, 0.042, 0, 0, 1], [0.43, 0.032, 0.036, 0, 0, 0],
  [0.49, 0.026, 0.03, 0, 0, 1], [0.53, 0.0208, 0.0278, 0, 0, 0], [0.56, 0.0165, 0.026, 0, 0, 1]
];
function armSkin(d, k) {
  const upper = LIMB.upperArm[k], fore = LIMB.forearm[k];
  if (d < 0.06) return [BONE.CHEST, upper, d < -0.01 ? 0.32 : d < 0 ? 0.6 : 0.88];
  return [upper, fore, d < 0.26 ? 0 : d < 0.29 ? 0.15 : d < 0.315 ? 0.5 : d < 0.36 ? 0.85 : 1];
}
// The palm: [distance along the arm, half thickness, half width], and the mitten that stands for the hand from afar
// (it begins inside the arm and comes out of it at a flat angle, so that no edge shows at the wrist)
const PALM = [[0.518, 0.0165, 0.0235], [0.56, 0.0195, 0.0305], [0.6, 0.019, 0.039], [0.63, 0.016, 0.041], [0.65, 0.012, 0.038]];
const MITTEN = [[0.52, 0.018, 0.0245], [0.6, 0.02, 0.04], [0.68, 0.016, 0.036], [0.725, 0.008, 0.018]];
// Fingers: [offset across the palm (+ the side of the thumb), length, radius, how far its three joints are bent at rest (rad)], from the
// forefinger to the little one, each bent more than the one before; and as they close round something
const FINGERS = [[0.0275, 0.073, 0.0088, [0.2, 0.36, 0.2]], [0.0095, 0.083, 0.0091, [0.3, 0.44, 0.24]], [-0.009, 0.078, 0.0087, [0.4, 0.52, 0.28]], [-0.0265, 0.06, 0.0077, [0.48, 0.55, 0.3]]];
const CLOSED = [1.15, 1.45, 0.75];
// The thumb: [down the arm, across, in front of the palm, radius], hanging beside the forefinger, and laid over the closed fingers
const THUMB = [[0.562, 0.02, 0.004, 0.0128], [0.587, 0.0335, 0.01, 0.0124], [0.613, 0.042, 0.0165, 0.0104], [0.636, 0.0455, 0.0215, 0.0102], [0.654, 0.0445, 0.025, 0.0086], [0.661, 0.0435, 0.026, 0.0045]];
const THUMB_CLOSED = [[0.562, 0.02, 0.006, 0.0128], [0.587, 0.034, 0.017, 0.0124], [0.612, 0.035, 0.031, 0.0104], [0.631, 0.023, 0.041, 0.0102], [0.641, 0.009, 0.0455, 0.0086], [0.644, 0.003, 0.046, 0.0045]];
const HAND_TWIST = 0.45; // relaxed hands: palms turned from facing the thighs towards the back

// The hairline round the head, `s` the way to the front (1) or the back (-1): across the forehead, back at the temples,
// down before the ears, over them and down to the nape. (The materials paint the same line on the head.)
const hairlineAt = (s) => 1.604 + 0.092 * smooth(0.42, 0.74, s) + 0.026 * Math.max(0, 1 - (s / 0.24) ** 2) - 0.05 * smooth(0.1, 0.8, -s);
// Close-cropped hair over the scalp, from the crown to the hairline
function hairRing(f, n) {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return overSkin(a, lerp(1.7515, hairlineAt(Math.sin(a)), f), 0.0068 * (1 - 0.86 * f * f * f));
  });
}

// Headcloths from the crown down, [y, half width, depth front, depth back, middle z]: closed tubes whose front runs inside the
// head or the chest where a face or a throat shows. `hung`: held by the agal, a corner down the back and the ends over the
// breast (how far the throat is open, and how far the cloth falls below y at the back and at the ends); `wound`: as most of the men
// in the photograph have it, close round the head and once loosely round the neck; `veil`: a woman's, falling before the face
const SCARF = [
  { hung: [1.777, 0.006, 0.006, 0.006, -0.012], wound: [1.774, 0.006, 0.006, 0.006, -0.012], veil: [1.763, 0.006, 0.006, 0.006, -0.012], far: 1 },
  { hung: [1.769, 0.045, 0.05, 0.055, -0.013], wound: [1.766, 0.046, 0.051, 0.057, -0.013], veil: [1.754, 0.04, 0.045, 0.05, -0.012], far: 0 },
  { hung: [1.761, 0.0605, 0.068, 0.074, -0.013], wound: [1.7585, 0.0615, 0.0695, 0.076, -0.013], veil: [1.747, 0.056, 0.063, 0.069, -0.012], far: 0 },
  { hung: [1.749, 0.0755, 0.0845, 0.092, -0.013], wound: [1.747, 0.077, 0.087, 0.094, -0.013], veil: [1.738, 0.07, 0.08, 0.085, -0.012], far: 1 },
  { hung: [1.7365, 0.0845, 0.0955, 0.103, -0.013], wound: [1.735, 0.0855, 0.096, 0.1045, -0.013], veil: [1.727, 0.0785, 0.0915, 0.0945, -0.012], far: 0 },
  { hung: [1.722, 0.09, 0.102, 0.11, -0.013], wound: [1.722, 0.091, 0.102, 0.111, -0.013], veil: [1.715, 0.085, 0.1, 0.1, -0.012], far: 0 },
  { hung: [1.699, 0.0935, 0.1065, 0.115, -0.012], wound: [1.698, 0.096, 0.1085, 0.117, -0.012], veil: [1.69, 0.089, 0.108, 0.1, -0.012], far: 1 },
  { hung: [1.684, 0.094, 0.1035, 0.115, -0.012], wound: [1.677, 0.0965, 0.106, 0.118, -0.012], veil: [1.665, 0.09, 0.112, 0.1, -0.01], far: 0 },
  { hung: [1.655, 0.1, 0.055, 0.124, -0.014], wound: [1.65, 0.093, 0.068, 0.114, -0.012], veil: [1.64, 0.09, 0.115, 0.1, -0.008], far: 1 },
  { hung: [1.612, 0.113, 0.05, 0.138, -0.017], wound: [1.605, 0.0885, 0.06, 0.103, -0.01], veil: [1.605, 0.09, 0.118, 0.1, -0.006], far: 0 },
  { hung: [1.565, 0.132, 0.046, 0.149, -0.021], wound: [1.562, 0.0865, 0.062, 0.097, -0.008], veil: [1.57, 0.089, 0.118, 0.098, -0.004], far: 1 },
  { hung: [1.526, 0.155, 0.066, 0.155, -0.025, 0.8], wound: [1.54, 0.094, 0.078, 0.104, -0.008], veil: [1.53, 0.09, 0.117, 0.096, -0.004], far: 0 },
  { hung: [1.504, 0.176, 0.108, 0.157, -0.024, 0.95, 0.03, 0.025], wound: [1.522, 0.11, 0.108, 0.12, -0.006], veil: [1.5, 0.095, 0.116, 0.095, -0.004], far: 1 },
  { hung: [1.495, 0.2, 0.136, 0.159, -0.021, 0.92, 0.085, 0.075], wound: [1.503, 0.123, 0.124, 0.131, -0.008], veil: [1.46, 0.11, 0.12, 0.1, -0.004], far: 0 },
  { hung: [1.488, 0.215, 0.154, 0.162, -0.017, 0.9, 0.135, 0.135], wound: [1.482, 0.132, 0.131, 0.135, -0.01], veil: [1.43, 0.12, 0.125, 0.105, -0.002], far: 1 },
  { hung: [1.48, 0.226, 0.158, 0.166, -0.012, 0.9, 0.195, 0.19], wound: [1.462, 0.133, 0.128, 0.13, -0.012], veil: [1.41, 0.125, 0.13, 0.11, 0], far: 0 },
  { hung: [1.471, 0.234, 0.16, 0.171, -0.008, 0.9, 0.255, 0.235], wound: [1.447, 0.122, 0.112, 0.115, -0.014], veil: [1.39, 0.12, 0.125, 0.107, 0], far: 1 },
  { hung: [1.462, 0.24, 0.161, 0.176, -0.004, 0.9, 0.315, 0.27], wound: [1.44, 0.1, 0.09, 0.095, -0.014], veil: [1.37, 0.11, 0.115, 0.1, 0], far: 1 }
];
// The folds of a hanging headcloth, that run from the cord down: few of them, each laid over to one side with a sharp edge. [where, from the
// middle of the back round to the left (rad), how wide, how high]. 1 on an edge, below 0 in the shade beside it
const HUNG_WARP = -0.28; // (its columns stand closest at the back, where one sees most of it)
const FOLDS = [[-0.62, 0.42, 1], [0.1, 0.36, 0.8], [0.74, 0.44, 1], [-1.4, 0.4, 0.7], [1.5, 0.4, 0.7], [-2.25, 0.3, 0.8], [2.2, 0.3, 0.8]];
const pleats = (a) => FOLDS.reduce((sum, [at, wide, high]) => {
  const d = (Math.atan2(Math.sin(a + FRONT - at), Math.cos(a + FRONT - at)) / wide) * (at < 0.4 ? 1 : -1);
  return sum + high * (d < -1 || d > 0.9 ? 0 : d < 0 ? 1 + d : d < 0.3 ? 1 - d / 0.2 : ((d - 0.9) / 0.6) * 0.5);
}, 0);
// Where the edge of a hanging headcloth runs down beside the face: [y, x, z]. It lies a finger's breadth off the cheek and is folded in there
const HUNG_EDGE = [[1.655, 0.0725, 0.054], [1.612, 0.0775, 0.046], [1.565, 0.0785, 0.047], [1.526, 0.089, 0.063]], HUNG_FROM = 0.86;
function scarfRing([y, rx, rzF, rzB, cz, open = 0, back = 0, ends = 0], n, pleat, roll = 0, warp = 0.3) {
  // Its folds begin under the agal and deepen on the way down; cloth wound round lies in rolls that climb round brow and neck
  const deep = pleat * smooth(1.69, 1.5, y), band = roll * bell(y, 1.7, 0.034), neck = roll * smooth(1.6, 1.525, y);
  const bump = (a) => deep * (1 - lobe(a, FRONT, 0.9)) * pleats(a) + band * (1.7 + 0.8 * Math.sin(a + y * 95) + 0.7 * Math.sin(a * 2 - y * 150 + 0.8))
    + neck * (1.1 * Math.sin(a - y * 105) + 0.9 * Math.sin(a * 2 + y * 140 + 1) + 0.4 * Math.sin(a * 5 + y * 60));
  return ringY(y, rx, rzF, rzB, cz, n, { ex: 2.1 + (warp === HUNG_WARP ? 0.6 * smooth(1.68, 1.46, y) : 0.6 * smooth(0, 0.1, back)), warp, bump }).map((p, i) => {
    const a = angleOf(i, n, warp), off = Math.abs(a - FRONT - Math.PI);
    p.z -= open * lobe(a, FRONT + 0.1, 0.42) * rzF; // the throat shows between the ends, the right one thrown further back
    // A square of cloth folded once: a corner hangs down the back, the other two over the breast, and between them it lies on the shoulders
    p.y -= back * (0.12 * lobe(a, FRONT + Math.PI, 0.9) + 0.88 * Math.max(0, 1 - off / 1.35)) + ends * (lobe(a, FRONT - 0.8, 0.5) + 0.7 * lobe(a, FRONT + 0.95, 0.45));
    p.y -= (back + ends) * 0.04 * pleats(a);
    const front = Math.abs(Math.atan2(Math.cos(a), Math.sin(a))), side = Math.sign(Math.cos(a)) || 1;
    if (warp === HUNG_WARP && y < 1.67 && y > 1.51 && front < HUNG_FROM + 0.55) {
      const [, ex, ez] = profileAt(HUNG_EDGE, y), t = Math.max(0, 1 - front / HUNG_FROM), on = smooth(HUNG_FROM + 0.55, HUNG_FROM, front);
      p.x += (side * ex * (1 - 0.16 * smooth(0, 0.3, t) - 0.84 * smooth(0.25, 1, t)) - p.x) * on;
      p.z += (ez - 0.05 * smooth(0.02, 0.5, t) - p.z) * on;
    }
    return p;
  });
}
// The headcloth of women and girls: drawn round the face, closed under the chin in a soft roll and laid over breast and back. Every row
// starts at the edge beside the right cheek, goes round the back to the left one and comes back inside (so that the edge has
// thickness and nobody sees behind the cloth). Rows: over the crown, down along the edge of the face, then from the throat to the hem
const HOOD_AT = [[1.776, 0.004, 0.004, 0.004], [1.7735, 0.026, 0.028, 0.034], [1.766, 0.045, 0.05, 0.06], [1.751, 0.063, 0.071, 0.083], [1.731, 0.0765, 0.0875, 0.1], [1.708, 0.085, 0.098, 0.111],
  [1.68, 0.0895, 0.1035, 0.118], [1.65, 0.0925, 0.1, 0.122], [1.615, 0.0965, 0.091, 0.123], [1.58, 0.102, 0.085, 0.122], [1.55, 0.109, 0.083, 0.121], [1.52, 0.119, 0.083, 0.121], [1.5, 0.129, 0.085, 0.123]];
const HOOD_EDGE = { finest: [0, 6, 13, 22, 32, 43, 54, 66, 78, 90, 102, 114, 126, 137, 148, 158, 167, 174, 180], fine: [0, 9, 20, 33, 48, 64, 82, 100, 118, 135, 151, 166, 180], near: [0, 14, 33, 60, 90, 122, 153, 180], far: [0, 50, 115, 180] };
// below the chin: [height, half width, depth front, back, how far it falls lower at the back and in front of the shoulders, whether a far and a near figure have the row]
const HOOD_LOW = [[1.507, 0.127, 0.0855, 0.122, 0, 0, 1, 1], [1.4965, 0.135, 0.093, 0.126, 0.004, 0, 0, 1], [1.4865, 0.147, 0.088, 0.13, 0.012, 0.004, 0, 1], [1.4755, 0.171, 0.101, 0.134, 0.024, 0.012, 1, 0], [1.462, 0.199, 0.117, 0.139, 0.042, 0.026, 0, 1],
  [1.444, 0.217, 0.13, 0.145, 0.066, 0.052, 1, 0], [1.42, 0.2275, 0.14, 0.152, 0.098, 0.088, 0, 1], [1.394, 0.232, 0.146, 0.158, 0.137, 0.124, 0, 0], [1.37, 0.234, 0.15, 0.163, 0.178, 0.16, 0, 1], [1.352, 0.235, 0.152, 0.166, 0.21, 0.186, 1, 1]];
function shaylaRows(detail, some, lean) {
  const near = detail > 0, fine = detail > 1, finest = fine && !lean, outer = some(finest ? 60 : fine ? 34 : near ? 21 : 12), rows = [], inner = fine ? 3 : near ? 2 : 1, wide = near ? 1 : 1.045; // (wide: with few columns its flat faces would cut into the head)
  const round = (y) => profileAt(HOOD_AT, y), soft = (a) => 0.5 * Math.sin(a * 3 + 0.7) + 0.35 * Math.sin(a * 5 - 1.1) + 0.25 * Math.sin(a * 8 + 2.3);
  // front(s): 0 at an edge of the cloth .. 1 at the back of the head; open: the angle it leaves free either side of the front
  const ring = (at, along, skin, closed = false) => {
    const pts = [], dirs = [], inside = [];
    for (let i = 0; i < outer; i++) {
      const s = i / (outer - 1), { p, a } = at(s);
      pts.push(p);
      dirs.push([Math.cos(a), Math.sin(a)]);
    }
    for (const [from, sign] of [[outer - 1, 1], [0, -1]]) {
      const list = [];
      for (let j = 0; j < inner; j++) {
        const e = pts[from], b = pts[from - sign * [1, 3, 6][j] * (finest ? 2 : near ? 1 : 0)] || e, k = [0.965, 0.9, 0.84][j];
        list.push([vec((e.x * 0.35 + b.x * 0.65) * k, e.y * 0.4 + b.y * 0.6, (j ? e.z * 0.3 + b.z * 0.7 : e.z - 0.0045) - 0.006 * j), dirs[from]]);
      }
      if (sign < 0) list.reverse();
      for (const [p, d] of list) { inside.push(p); dirs.push(d); }
    }
    rows.push({ pts: [...pts, ...inside], dirs, along, skin, closed });
  };
  const crown = finest ? [1.776, 1.7745, 1.7705, 1.764, 1.7565, 1.748, 1.738, 1.7275, 1.717, 1.7065] : near ? [1.776, 1.7725, 1.764, 1.749, 1.728, 1.707] : [1.776, 1.749];
  const edges = HOOD_EDGE[finest ? 'finest' : fine ? 'fine' : near ? 'near' : 'far'], low = finest ? denser(HOOD_LOW, 2) : HOOD_LOW.filter((r) => fine || r[near ? 7 : 6]);
  // (how far down the cloth a row is, `along`: over the crown to 0.21, down the face to 0.64, over the breast to 1)
  for (const y of crown) {
    const [, rx, f, b] = round(y);
    ring((s) => {
      const a = FRONT + s * Math.PI * 2, r = wide + 0.024 * soft(a + y * 9) * smooth(0.04, 0.09, rx) * smooth(0, 0.12, Math.min(s, 1 - s));
      const p = vec(Math.cos(a) * rx * r, y - 0.008 * smooth(0.05, 0.1, rx) * Math.max(0, Math.sin(a)), -0.013 + Math.sin(a) * (Math.sin(a) > 0 ? f : b) * r), drawn = finest ? smooth(0.2, 0, Math.min(s, 1 - s) * 2) * smooth(1.752, 1.694, y) : 0;
      p.x *= 1 - drawn; p.z += (0.0925 - p.z) * drawn; // (over the brow it is drawn together little by little)
      return { a, p };
    }, crown.indexOf(y) / crown.length * 0.214, [BONE.HEAD, BONE.HEAD, 0], true);
  }
  for (const deg of edges) {
    const w = deg / 180 * Math.PI, c = Math.cos(w), ex = 0.0665 * Math.sin(w) ** 0.8 * (c < 0 ? 1 - 0.1 * c * c : 1), ey = 1.602 + c * (c > 0 ? 0.0835 : 0.0935);
    const ez = 0.0275 + (c > 0 ? 0.0655 * c ** 1.3 : 0.05 * (-c) ** 1.5), back = lerp(1.692, 1.512, deg / 180), [, rx0] = round(ey), open = Math.asin(Math.min(0.96, ex / rx0));
    ring((s) => {
      const side = s < 0.5 ? 1 : -1, k = Math.min(s, 1 - s) * 2, off = lerp(open, Math.PI, k), a = FRONT + side * off, y = lerp(ey, back, smooth(0, 0.85, k));
      const [, rx, f, b] = round(y), low = smooth(60, 170, deg);
      // (it is drawn from the chin up to the temples in long folds, and rolls over at its edge)
      const r = wide + (0.024 + 0.026 * low) * soft(a + y * 9) * smooth(0, 0.24, k) + 0.035 * bell(k, 0.09, 0.06) + 0.02 * low * Math.sin(off * 7 + y * 95) * smooth(0.05, 0.25, k), out = Math.sin(a);
      const p = vec(Math.cos(a) * rx * r, y, -0.013 + out * (out > 0 ? f : b) * r), edge = smooth(0.2, 0, k);
      p.x += (-side * ex - p.x) * edge; p.z += (ez - p.z) * edge;
      return { a, p };
    }, 0.214 + deg / 180 * 0.429, [BONE.HEAD, BONE.CHEST, 0.22 * smooth(1.55, 1.51, lerp(ey, back, 0.4))]);
  }
  for (const [y, rx, f, b, back, ends] of low) {
    const deep = smooth(1.5, 1.4, y);
    ring((s) => {
      // (its right end lies over the left one, further the lower down)
      const lap = 1.15 * smooth(1.507, 1.42, y), a = FRONT - lap * (1 - s) + s * Math.PI * 2, out = Math.sin(a), e = 2 / lerp(2.35, 2.12, deep), off = Math.abs(a - FRONT - Math.PI);
      const r = wide + 0.075 * smooth(0.3, 0.16, s) * Math.min(1, lap * 2) + 0.03 * Math.sin(a * 2.2 - y * 120) * smooth(1.44, 1.48, y) + (0.075 + 0.05 * smooth(FRONT + 1, FRONT + 2.2, a) * smooth(FRONT + 5.3, FRONT + 4.1, a)) * deep * pleats(a - Math.PI * 0.03) * smooth(0.04, 0.12, Math.min(s, 1 - s)) + (0.03 - 0.018 * deep) * soft(a * 1.3 + y * 60) + 0.022 * deep * soft(a * 2 + 1);
      const p = vec(Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** e * rx * r, y, -0.012 + 0.012 * deep + Math.sign(out) * Math.abs(out) ** e * (out > 0 ? f : b) * r);
      p.y -= back * (1 - smooth(0.15, 1.75, off)) + ends * (lobe(a, FRONT - 0.5, 0.6) + 0.8 * lobe(a, FRONT + 0.75, 0.5)) + 0.05 * (back + ends) * pleats(a) + 0.42 * ends * Math.cos(a) ** 4; // (over the arms it hangs down too: no corner stands out there)
      if (finest) { const wave = deep * (0.0032 * Math.sin(a * 13 + y * 22) + 0.0022 * Math.sin(a * 21 - y * 31 + 1)) * smooth(0, 0.1, Math.min(s, 1 - s)); p.x += Math.cos(a) * wave; p.z += out * wave; }
      return { a, p };
    }, lerp(0.678, 1, (1.507 - y) / 0.155), [BONE.HEAD, BONE.CHEST, smooth(1.52, 1.468, y)]);
  }
  return { rows, outside: outer };
}
// A turban: a long cloth wound round and round. [y, half width, depth front, depth back]
const TURBAN = [
  [1.774, 0.012, 0.012, 0.012], [1.771, 0.044, 0.049, 0.052], [1.7625, 0.07, 0.078, 0.082], [1.749, 0.089, 0.1, 0.104], [1.733, 0.102, 0.1145, 0.119], [1.716, 0.1085, 0.1215, 0.1265],
  [1.699, 0.11, 0.123, 0.129], [1.682, 0.1055, 0.1175, 0.1245], [1.668, 0.0955, 0.1065, 0.1145], [1.659, 0.084, 0.094, 0.103]
];
// Its turns: [height of the middle, how far they climb, towards where, how high they stand]. Each crosses the next, as a cloth of six metres does
const TURNS = [[1.7605, 0.006, 0.6, 0.75], [1.7445, 0.013, 2.4, 1], [1.7265, 0.015, 4.1, 1], [1.7085, 0.0145, 5.9, 1], [1.6905, 0.012, 1.3, 0.95], [1.674, 0.007, 3.1, 0.8]];
const windings = (a, y) => {
  let high = 0, next = 0;
  for (const [at, climb, to, much] of TURNS) {
    const d = (y - at - climb * Math.sin(a - to) + 0.0022 * Math.sin(a * 3 + to * 5)) / 0.0142, h = Math.abs(d) < 1 ? much * Math.sqrt(1 - d * d) : 0;
    if (h > high) { next = high; high = h; } else next = Math.max(next, h);
  }
  return high + 0.12 * next + 0.07 * Math.sin(a * 5 + y * 260) * high; // (and the small folds within one turn)
};
const turbanRing = ([y, rx, rzF, rzB], n) => ringY(y, rx, rzF, rzB, -0.012, n, { bump: (a) => 0.0095 * (windings(a, y) - 0.72) * smooth(1.774, 1.764, y) }).map((p) => { p.y += 0.05 * (p.z + 0.012); return p; }); // (higher over the brow)
/** Rows of numbers with `k` - 1 more between every two, on a smooth curve through them */
function denser(rows, k) {
  const wide = Math.max(...rows.map((r) => r.length)), R = rows.map((r) => Array.from({ length: wide }, (_, i) => r[i] ?? 0)), at = (i) => R[Math.max(0, Math.min(R.length - 1, i))];
  return R.flatMap((row, i) => Array.from({ length: i < R.length - 1 ? k : 1 }, (_, j) => (j ? row.map((b, c) => {
    const t = j / k, a = at(i - 1)[c], d = at(i + 1)[c], e = at(i + 2)[c], v = 0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t);
    return Math.max(Math.min(b, d) - 0.002, Math.min(Math.max(b, d) + 0.002, v));
  }) : row)));
}
// Caps: the close skullcap worn under everything, and the round stiff one of an Indian trader
const CAP = [
  { skull: [1.762, 0.01, 0.01, 0.01], stiff: [1.781, 0.01, 0.01, 0.01], far: 1 },
  { skull: [1.757, 0.036, 0.04, 0.045], stiff: [1.781, 0.05, 0.057, 0.062], far: 0 },
  { skull: [1.743, 0.058, 0.066, 0.072], stiff: [1.78, 0.074, 0.085, 0.092], far: 1 },
  { skull: [1.722, 0.0735, 0.0855, 0.094], stiff: [1.776, 0.082, 0.094, 0.102], far: 0 },
  { skull: [1.7, 0.081, 0.094, 0.104], stiff: [1.735, 0.084, 0.0965, 0.106], far: 0 },
  { skull: [1.685, 0.0825, 0.0955, 0.107], stiff: [1.69, 0.0845, 0.0975, 0.109], far: 1 },
  { skull: [1.684, 0.077, 0.089, 0.1], stiff: [1.689, 0.077, 0.089, 0.1], far: 1 }
];

// The shirt from the waist, or the wizar: the shader hangs every ring round both legs, see the positionNode
const ROBE_TOP = 1.04;
const ROBE_ROWS = {
  near: [0, 0.03, 0.08, 0.15, 0.23, 0.32, 0.41, 0.5, 0.59, 0.68, 0.77, 0.86, 0.94, 1],
  far: [0, 0.06, 0.16, 0.37, 0.59, 0.81, 1]
};

// Cloaks open at the front: [y, half width, depth front, depth back, middle z, the angle left open either side of the front]. A
// man's bisht from the neck, a woman's over-garment from the crown of the head; below 1 m both hang round the legs as robes do
const CLOAK = [
  { man: [1.512, 0.076, 0.05, 0.078, -0.02, 1.05], woman: [1.784, 0.012, 0.012, 0.012, -0.014, 0.6], head: 1, far: 1 },
  { man: [1.499, 0.106, 0.06, 0.092, -0.02, 1], woman: [1.774, 0.055, 0.06, 0.062, -0.014, 0.6], head: 1, far: 0 },
  { man: [1.483, 0.143, 0.075, 0.1, -0.02, 0.9], woman: [1.748, 0.086, 0.096, 0.099, -0.014, 0.62], head: 1, far: 1 },
  { man: [1.464, 0.18, 0.093, 0.108, -0.02, 0.8], woman: [1.7, 0.105, 0.12, 0.118, -0.014, 0.66], head: 1, far: 0 },
  { man: [1.44, 0.205, 0.113, 0.115, -0.018, 0.72], woman: [1.63, 0.113, 0.127, 0.126, -0.016, 0.7], head: 1, far: 1 },
  { man: [1.405, 0.212, 0.128, 0.12, -0.016, 0.66], woman: [1.555, 0.119, 0.13, 0.13, -0.02, 0.6], head: 1, far: 0 },
  { man: [1.355, 0.212, 0.14, 0.124, -0.014, 0.6], woman: [1.49, 0.152, 0.134, 0.138, -0.024, 0.4], head: 0.5, far: 1 },
  { man: [1.29, 0.212, 0.147, 0.127, -0.012, 0.56], woman: [1.43, 0.207, 0.146, 0.142, -0.02, 0.2], head: 0, far: 0 },
  { man: [1.2, 0.213, 0.151, 0.13, -0.008, 0.53], woman: [1.3, 0.234, 0.172, 0.146, -0.008, 0.1], head: 0, far: 1 },
  { man: [1.1, 0.216, 0.153, 0.134, -0.004, 0.5], woman: [1.15, 0.236, 0.186, 0.147, 0, 0.08], head: 0, far: 0 },
  { man: [1.0, 0.22, 0.152, 0.14, 0, 0.47], woman: [1.0, 0.23, 0.172, 0.152, 0, 0.08], head: 0, far: 1 }
];
const CLOAK_LOW = { near: [0.07, 0.16, 0.27, 0.39, 0.51, 0.63, 0.75, 0.87, 0.95, 1], far: [0.16, 0.39, 0.63, 0.87, 1] };
// The angles of a cloak's ring: round the outside from the right edge over the back to the left one, and back inside
function cloakAngles(open, outer, inner) {
  const from = FRONT + open, to = FRONT - open + Math.PI * 2;
  return [...Array.from({ length: outer }, (_, i) => lerp(from, to, i / (outer - 1))),
    ...Array.from({ length: inner }, (_, i) => lerp(to, from, (i + 0.5) / inner))];
}

// A bare foot, heel to toe: [z from the ankle, half width, top, sole] (the heights from the ankle joint too)
const FOOT = [
  [-0.074, 0.013, -0.044, -0.066], [-0.066, 0.025, -0.012, -0.078], [-0.048, 0.031, 0.006, -0.08], [-0.018, 0.0335, 0.016, -0.08],
  [0.018, 0.0335, 0.012, -0.078],
  [0.054, 0.039, -0.006, -0.077], [0.09, 0.044, -0.027, -0.078], [0.12, 0.047, -0.041, -0.08], [0.143, 0.047, -0.051, -0.08],
  [0.158, 0.045, -0.057, -0.079],
  [0.172, 0.041, -0.057, -0.079], [0.186, 0.033, -0.062, -0.078], [0.194, 0.02, -0.068, -0.076]
];
function footRing(side, [z, half, top, sole], n) {
  const mid = sole + (top - sole) * 0.4, toes = smooth(0.13, 0.16, z);
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), x = Math.sign(c) * Math.abs(c) ** 0.65 * half, inwards = -side * x;
    const gap = toes * 0.006 * Math.max(0, Math.cos((x / 0.0185) * Math.PI * 2 + Math.PI) - 0.2);
    // (the big toe reaches furthest, the little one least)
    const y = s >= 0 ? mid + (top - mid) * s ** 0.85 - gap * s : mid - (mid - sole) * Math.abs(s) ** 0.35;
    return new THREE.Vector3(side * HIP_X + x, ANKLE_H + y, z + smooth(0.07, 0.17, z) * (inwards * 0.42 - 0.004));
  });
}
function footSkin(z, k) {
  const foot = LIMB.foot[k], toe = LIMB.toe[k];
  return [foot, toe, z < 0.07 ? 0 : z < 0.1 ? 0.12 : z < 0.13 ? 0.5 : z < 0.15 ? 0.85 : 1];
}

const FROM_BEHIND = 32; // added to the part: this mesh reads its people from the end of the buffer
const _geometryCache = new Map();
const vec = (x, y, z) => new THREE.Vector3(x, y, z);

/** The person's mesh: detail 2 right in front (a finer head), 1 near, 0 far; lean: for a phone, with fewer columns round body and clothes */
function buildPersonGeometry(detail = 1, lean = false) {
  const key = detail + (lean ? 0.5 : 0), some = (n) => (lean ? Math.round(n * (detail ? 0.8 : 0.88)) : n);
  if (_geometryCache.has(key)) return _geometryCache.get(key);
  const near = detail > 0, B = new BodyBuilder(), pick = (rows) => (near ? rows : rows.filter((r) => r.far));
  const rigid = (b) => [b, b, 0];

  // Torso & neck; its second shape is what shows without a shirt
  const nTorso = some(detail > 1 ? 40 : near ? 26 : 10);
  B.loft(TORSO_ROWS[near ? 'near' : 'far'].map((y) => {
    const [, rx, f, b, cz] = profileAt(TORSO, y), ex = y > 1.5 ? 2 : y > 1.0 ? 2.3 : 2.15;
    return { pts: ringY(y, rx, f, b, cz, nTorso, { ex, bump: neck(y) }), a: ringY(y, rx, f, b, cz, nTorso, { ex, bump: (a) => anatomy(y)(a) + neck(y)(a) }), skin: torsoSkin(y),
      axis: vec(0, y, cz) };
  }), PART.BODY, { capEnd: true, flat: 0.95 });

  SIDES.forEach((side, k) => {
    // Legs and feet
    B.loft(LEG_ROWS[near ? 'near' : 'far'].map((y) => {
      const [, rx, f, b, cz] = profileAt(LEG, y);
      return { pts: ringY(y, rx, f, b, cz, some(near ? 12 : 6), { cx: side * HIP_X }), skin: legSkin(y, k), axis: vec(side * HIP_X, y, cz) };
    }), PART.LEG, { capStart: true });
    B.loft((near ? FOOT : FOOT.filter((_, i) => [0, 2, 3, 6, 8, 11, 12].includes(i))).map((r) => ({
      pts: footRing(side, r, lean ? (near ? 14 : 5) : near ? 20 : 6), skin: footSkin(r[0], k)
    })), PART.FOOT, { capStart: true, capEnd: true });

    // Arms and hands, along the way the arm hangs in the bind pose
    const dir = vec(side * Math.sin(ARM_BIND_ABDUCTION), -Math.cos(ARM_BIND_ABDUCTION), 0), twist = -side * HAND_TWIST;
    const at = (d, x = 0, z = 0) => vec(side * SHOULDER[0], SHOULDER[1], SHOULDER[2]).addScaledVector(dir, d).add(vec(side * x, 0, z));
    B.loft(ARM.filter((r) => near || r[5]).map(([d, rx, rz, x, z]) => ({
      pts: limbRing(at(d, x, z), dir, rx, rz, some(near ? 12 : 6)), skin: armSkin(d, k), axis: at(d, x, z), along: d
    })), PART.ARM, { capStart: true, capEnd: true });
    const thumbway = vec(0, 0, 1).applyAxisAngle(_yAxis, twist), backway = vec(side, 0, 0).applyAxisAngle(_yAxis, twist), bendAxis = dir.clone().cross(backway).negate().normalize();
    // A ring of the hand: x towards the back of the hand, z towards the thumb, turned by `bent` towards the palm; its columns know whether they are
    // of the palm (1) or of the back (-1)
    const across = (d, x, z, r, n, rz = r, bent = 0) => limbRing(vec(0, 0, 0), dir, r, rz, n, twist).map((p) => p.applyAxisAngle(bendAxis, bent).add(at(d)).addScaledVector(backway, x).addScaledVector(thumbway, z));
    const faces = (n) => Array.from({ length: n }, (_, i) => [-side * Math.cos((i / n) * Math.PI * 2), 0]), ofHand = rigid(LIMB.forearm[k]);
    const nPalm = near ? 10 : 5;
    B.loft((near ? PALM : MITTEN).map(([d, rx, rz], i) => ({ pts: across(d, 0, 0.003, rx, nPalm, rz), skin: ofHand, dirs: faces(nPalm), along: i * 0.1 })), PART.HAND, { capEnd: true });
    if (near) {
      const steps = detail > 1 ? [0, 0.22, 0.4, 0.5, 0.7, 0.8, 0.95, 1] : [0, 0.32, 0.5, 0.76, 0.95, 1];
      const finger = ([z, long, r], bends, together) => {
        const rows = [];
        let d = 0.64, x = 0.002, t = 0;
        for (const to of steps) {
          const angle = (q) => bends[0] * smooth(-0.06, 0.12, q) + bends[1] * smooth(0.36, 0.54, q) + bends[2] * smooth(0.68, 0.84, q);
          for (; t < to - 1e-6; t += 0.01) { d += Math.cos(angle(t)) * long * 0.01; x -= Math.sin(angle(t)) * long * 0.01; }
          rows.push(across(d, x, z * (1 + together * to), r * (to < 0.97 ? (to === 0.5 ? 1 : 0.98) - 0.2 * to : 0.5), 6, undefined, angle(to)));
        }
        return rows;
      };
      for (const f of FINGERS) {
        const open = finger(f, f[3], 0.02), closed = finger(f, CLOSED, -0.12);
        B.loft(open.map((pts, i) => ({ pts, a: closed[i], skin: ofHand, dirs: faces(6), along: 0.5 + 0.5 * steps[i] })), PART.HAND, { capEnd: true });
      }
      const [thumb, over] = [THUMB, THUMB_CLOSED].map((rows) => rows.map(([d, z, x, r]) => across(d, -x, z, r, 7)));
      B.loft(thumb.map((pts, i) => ({ pts, a: over[i], skin: ofHand, dirs: faces(7), along: 0.5 + 0.1 * i })), PART.HAND, { capStart: true, capEnd: true });
    }

    // Sleeves: only a direction out from the arm and how far down; the shader makes them as long and wide as they are cut
    const down = near ? [0, 0.03, 0.09, 0.17, 0.27, 0.37, 0.47, 0.57, 0.67, 0.77, 0.86, 0.93, 0.975, 1] : [0, 0.09, 0.27, 0.5, 0.75, 1];
    const round = limbRing(vec(0, 0, 0), dir, 1, 1, some(near ? 14 : 7));
    const ring = (t, inside) => ({ pts: round.map((p) => p.clone().multiplyScalar(inside ? 0.99 : 1).addScaledVector(dir, t)),
      skin: [LIMB.upperArm[k], LIMB.forearm[k], inside], dirs: round.map(() => [side, 0]), along: t });
    B.loft([...down.map((t) => ring(t, 0)), ring(1, 1), ...(near ? [ring(0.88, 1), ring(0.7, 1)] : [ring(0.8, 1)])], PART.SLEEVE);
  });

  // Head: the second shape has a full beard; eyes, and hair by the strand
  B.geometries.push(...headGeometries(detail, { PART, bone: BONE.HEAD, lean }));
  B.loft((near ? [0.02, 0.12, 0.28, 0.46, 0.64, 0.8, 0.92, 1] : [0.04, 0.45, 1])
    .map((f) => ({ pts: hairRing(f, detail > 1 ? 28 : near ? 18 : 8), skin: rigid(BONE.HEAD) })), PART.HAIR, { capStart: true });

  // Headwear
  const capRing = ([y, rx, f, b]) => ringY(y, rx, f, b, -0.0125, some(near ? 24 : 7));
  B.loft(pick(CAP).map((r) => ({ pts: capRing(r.skull), a: capRing(r.stiff), skin: rigid(BONE.HEAD) })), PART.CAP, { capStart: true });
  const finest = detail > 1 && !lean, nScarf = some(finest ? 72 : near ? 42 : 12);
  const cloths = finest ? ((c) => c[0].map((_, i) => ({ hung: c[0][i], wound: c[1][i], veil: c[2][i] })))(['hung', 'wound', 'veil'].map((k) => denser(SCARF.map((r) => r[k]), 2))) : pick(SCARF);
  B.loft(cloths.map(({ hung, wound, veil }) => ({
    pts: scarfRing(hung, nScarf, 0.021, 0, HUNG_WARP), a: scarfRing(wound, nScarf, 0.0015, 0.0055), b: scarfRing(veil, nScarf, 0.003),
    skin: hung[0] > 1.63 ? rigid(BONE.HEAD) : [BONE.HEAD, BONE.CHEST, hung[0] > 1.55 ? 0 : finest ? 0.3 * smooth(1.55, 1.52, hung[0]) + 0.32 * smooth(1.505, 1.485, hung[0]) + 0.38 * smooth(1.472, 1.462, hung[0]) : hung[0] > 1.5 ? 0.3 : hung[0] > 1.46 ? 0.62 : 1],
    dirs: Array.from({ length: nScarf }, (_, i) => {
      const a = angleOf(i, nScarf, HUNG_WARP), k = 1 + 0.2 * pleats(a); // (how long this way out is tells the shader where the pleats lie)
      return [Math.cos(a) * k, Math.sin(a) * k];
    })
  })), PART.SCARF);
  const nTurban = some(detail > 1 ? (lean ? 40 : 64) : near ? 30 : 10);
  B.loft((near ? denser(TURBAN, finest ? 3 : detail > 1 ? 2 : 1) : TURBAN.filter((_, i) => i % 2 === 0)).map((r) => ({ pts: turbanRing(r, nTurban), skin: rigid(BONE.HEAD),
    dirs: Array.from({ length: nTurban }, (_, i) => { const a = angleOf(i, nTurban), k = 1 + 0.2 * windings(a, r[0]); return [Math.cos(a) * k, Math.sin(a) * k]; }) })), PART.TURBAN, { capStart: true }); // (how long: whether it is the back of a turn or lies between two)
  // The loose end of the cloth: down the back from a turban, or over the left breast from a wound headcloth
  const tail = (points, n) => points.map(([x, y, z, wide, thick, turn]) => ringY(0, wide, thick, thick, 0, n, { ex: 2.6 })
    .map((p) => p.applyAxisAngle(_yAxis, turn).add(vec(x, y, z))));
  const behind = [[0.03, 1.69, -0.135, 0.02, 0.008, 0.2], [0.034, 1.64, -0.147, 0.032, 0.007, 0.2],
    [0.038, 1.57, -0.142, 0.04, 0.007, 0.25], [0.042, 1.5, -0.135, 0.046, 0.007, 0.25], [0.046, 1.43, -0.132, 0.05, 0.007, 0.2],
    [0.048, 1.38, -0.134, 0.052, 0.006, 0.2]];
  const before = [[0.07, 1.49, 0.075, 0.026, 0.014, 0.5], [0.083, 1.455, 0.1, 0.036, 0.014, 0.45], [0.09, 1.41, 0.118, 0.043, 0.012, 0.35],
    [0.092, 1.35, 0.129, 0.048, 0.01, 0.3], [0.094, 1.29, 0.134, 0.051, 0.008, 0.28], [0.096, 1.235, 0.134, 0.053, 0.006, 0.28]];
  const [tails, ends] = [tail(behind, near ? 10 : 4), tail(before, near ? 10 : 4)];
  B.loft(tails.map((pts, i) => ({ pts, a: ends[i], skin: [BONE.HEAD, BONE.CHEST, [0, 0.15, 0.6, 1, 1, 1][i]] })), PART.TAIL, { capEnd: true });
  // The agal: two turns of a plain cord, or the thick lobed kind of the merchant in the photograph
  const coil = (turn, steps, sides) => {
    const ringAt = (i, thick) => {
      const a = (i / steps) * Math.PI * 2, out = vec(Math.cos(a), 0, Math.sin(a)), s = Math.sin(a);
      const lobes = Math.abs(Math.sin(a * 4.5 + turn * 0.9)) ** 0.55, r = thick ? 0.0072 + 0.0078 * lobes : 0.0068;
      const c = vec(Math.cos(a) * 0.0965, 1.713 + (thick ? turn * 0.0205 : turn * 0.0128) + s * 0.004, -0.013 + s * (s > 0 ? 0.11 : 0.118))
        .addScaledVector(out, thick ? 0.002 - turn * 0.004 : 0.0015);
      return Array.from({ length: sides }, (_, j) => {
        const b = (j / sides) * Math.PI * 2;
        return c.clone().addScaledVector(out, Math.cos(b) * r).add(vec(0, Math.sin(b) * r, 0));
      });
    };
    const rows = Array.from({ length: steps + 1 }, (_, i) => ({ pts: ringAt(i % steps, false), a: ringAt(i % steps, true),
      skin: rigid(BONE.HEAD) }));
    B.loft(rows, PART.AGAL);
  };
  if (near) for (const turn of [0, 1]) coil(turn, some(finest ? 92 : detail > 1 ? 46 : 28), finest ? 10 : lean ? 5 : 6); else coil(0, some(14), 4);

  const shayla = shaylaRows(detail, some, lean);
  B.loft(shayla.rows, PART.SHAYLA, { outside: shayla.outside });

  // The robe
  const nRobe = some(near ? 48 : 14), dirs = Array.from({ length: nRobe },
    (_, i) => [Math.cos((i / nRobe) * Math.PI * 2), Math.sin((i / nRobe) * Math.PI * 2)]);
  B.loft(ROBE_ROWS[near ? 'near' : 'far'].map((t) => {
    const y = lerp(ROBE_TOP, 0.1, t);
    return { pts: ringY(y, lerp(0.17, 0.24, t), lerp(0.11, 0.17, t), lerp(0.11, 0.17, t), 0, nRobe), skin: rigid(BONE.PELVIS), dirs, along: t };
  }), PART.ROBE);

  // Cloaks: above 1 m in the shape of the shoulders (`along` 0), below as directions round the legs (0..1)
  const outer = some(detail > 1 ? 34 : near ? 31 : 11), inner = some(detail > 1 ? 14 : near ? 10 : 4), pull = (i) => (i < outer ? 1 : 0.93);
  const cloakRing = ([y, rx, f, b, cz, open]) => cloakAngles(open, outer, inner)
    .map((a, i) => vec(Math.cos(a) * rx * pull(i), y, cz + Math.sin(a) * (Math.sin(a) > 0 ? f : b) * pull(i)));
  const ways = (open) => cloakAngles(open, outer, inner).map((a) => [Math.cos(a), Math.sin(a)]);
  B.loft([
    ...pick(CLOAK).map(({ man, woman, head }) => ({
      pts: cloakRing(man), b: cloakRing(woman), dirs: ways(man[5]), along: 0,
      skin: head ? [BONE.CHEST, BONE.HEAD, head] : man[0] < 1.25 ? [BONE.PELVIS, BONE.CHEST, smooth(1.0, 1.2, man[0])] : rigid(BONE.CHEST)
    })),
    ...CLOAK_LOW[near ? 'near' : 'far'].map((t) => {
      const open = lerp(0.47, 0.4, t), y = lerp(1, 0.12, t), r = lerp(0.2, 0.28, t);
      return { pts: cloakRing([y, r, r * 0.8, r * 0.8, 0, open]), dirs: ways(open), dirsB: ways(lerp(0.08, 0.12, t)),
        skin: rigid(BONE.PELVIS), along: t };
    })
  ], PART.CLOAK, { outside: outer });

  const geo = B.build();
  if (detail > 1) for (let i = 0, w = geo.attributes.skin.array; i < w.length; i += 4) w[i + 3] += FROM_BEHIND; // (see PersonCrowd)
  _geometryCache.set(key, geo);
  return geo;
}

// ============================================================================
// 3. WHO THEY ARE & WHAT THEY WEAR
// ============================================================================
// Lists are drawn from evenly: a colour given twice is twice as common. Cotton as it was sold and as sun, salt and washing
// leave it; never the clean white of today. (Lorimer, p. 245, has Bahrain weaving woollen cloaks, "lungis both white and
// coloured, and checked sheeting", and lately a striped cotton for coats, the qaba and the zabun)
const COTTON = [0xcec4b0, 0xc5baa3, 0xc8beaa, 0xbcaf95, 0xd2cab9, 0xb5a88f, 0xb1a083];
const WORK_COTTON = [0xc7b793, 0xbba884, 0xa99474, 0xcfc1a2, 0xb39d79, 0x8f7c62, 0x4a5468, 0x5f6675];
const STRIPED = [0xcdbf9f, 0xc6b28a, 0xb99d72, 0xcfc4ab];
const WIZARS = [0xc6b691, 0xb8a27a, 0x7b3f34, 0x384359, 0x6d5a45, 0xcbbd9e, 0x8a5b41, 0x4c566a];
const WOOL = [0x1d1815, 0x2a1f18, 0x3b2a1e, 0x17161a, 0x4d3826]; // black and brown as the sheep gave it
const WOMEN = [0x15151b, 0x1b1f30, 0x232a42, 0x1c1719]; // black, and indigo dyed deep or washed out
// Their dresses among themselves: indigo, madder, henna, plum, green; and what children were put into
const DRESSES = [0x5c2a28, 0x2a3350, 0x432434, 0x34443a, 0x6c3d2e, 0x232a42, 0x4c2b40, 0x2b4148, 0x1c1a20], CHILDREN = [0x7a3a32, 0x3a4766, 0x8a6636, 0x4a5c50, 0x6c3648, 0xa89470];
const CHEQUERS = [0x6e2a26, 0x22222c, 0x22222c, 0x2c3654]; // the second colour of a chequered headcloth
const HEADCLOTHS = [0xccc3b0, 0xc3b8a2, 0xd2cab9, 0xbcae94];
const WHITE_CLOTHS = [0xddd7ca, 0xd3ccbc, 0xe1dcd0, 0xcdc2ab]; // those that hang from a cord: the good one, washed oftener
const TURBANS = [0xd3c7ac, 0xc4b390, 0xb79f77, 0x7b3f34, 0x3a4660, 0xdad0ba, 0x8c7a5f];
const BELTS = [0x9c8a69, 0x6b3a2e, 0x3a4358, 0xb7a27b, 0x55402c];
const GOLD = 0x8f6a33; // "the edges of the aba must be worked in scarlet and gold thread" (Harrison, p. 57)
const LEATHER = 0x4a3020;

const BEARD = { NONE: 0, STUBBLE: 1, FULL: 2, MOUSTACHE: 3 };
const BLACK_HAIR = [0x14110f, 0x17130f, 0x1b1613, 0x14110f, 0x231b15];
// Who lived there: Arabs, Huwala and Persians, people of African descent, enslaved and freed, and a few score Indian traders,
// more in the pearl season (Lorimer, pp. 241, 253: 860 free and 1,160 enslaved "negroes" living apart from their masters, many
// more within the households, and 69 Hindus, about 175 in the hot weather). The shares in each trade are a guess
const ORIGIN = {
  arab: {
    skin: [0xa67c5a, 0x946947, 0xb08963, 0x855d40, 0x9b7150, 0x7c5539], beards: [[BEARD.FULL, 66], [BEARD.STUBBLE, 20], [BEARD.MOUSTACHE, 14]]
  },
  persian: { skin: [0xb58d6a, 0xa67c5a, 0xba9472], beards: [[BEARD.FULL, 55], [BEARD.STUBBLE, 20], [BEARD.MOUSTACHE, 25]] },
  african: {
    skin: [0x573f30, 0x674b39, 0x4d3829, 0x745541, 0x5e4637],
    beards: [[BEARD.FULL, 34], [BEARD.STUBBLE, 40], [BEARD.NONE, 14], [BEARD.MOUSTACHE, 12]]
  },
  indian: { skin: [0x8a5f41, 0x7a5237, 0x996c4a], beards: [[BEARD.MOUSTACHE, 80], [BEARD.NONE, 20]] },
  european: { skin: [0xc4977a, 0xbd8c6c], beards: [[BEARD.MOUSTACHE, 100]] } // (js/chapters/buyer.js only)
};
const OUTFITS = {
  townsman: [['arab', 0.68], ['persian', 0.17], ['african', 0.15]],
  merchant: [['arab', 0.85], ['persian', 0.15]],
  captain: [['arab', 0.9], ['african', 0.1]],
  boatman: [['arab', 0.6], ['african', 0.4]],
  diver: [['arab', 0.5], ['african', 0.45], ['persian', 0.05]],
  porter: [['african', 0.45], ['persian', 0.3], ['arab', 0.25]],
  elder: [['arab', 0.85], ['persian', 0.15]],
  indianTrader: [['indian', 1]],
  european: [['european', 1]], passer: [['european', 1]], lady: [['european', 1]],
  woman: [['arab', 1]],
  shorewoman: [['arab', 0.62], ['african', 0.28], ['persian', 0.1]],
  wife: [['arab', 1]],
  girl: [['arab', 0.7], ['african', 0.3]],
  boy: [['arab', 0.65], ['african', 0.35]],
  player: [['arab', 1]]
};
/** One of a table's entries by its weight, picked by t in 0..1: entries [name, weight] */
function weighted(entries, t) {
  let left = t * entries.reduce((sum, e) => sum + e[1], 0);
  for (const [name, w] of entries) if ((left -= w) < 0) return name;
  return entries[entries.length - 1][0];
}

// The cut of what people wear, packed per person into the bits of one float (an integer below 2^24: exact in fp32)
const TOP = { BARE: 0, SHIRT: 1, COAT: 2 }; // nothing, a shirt, or a striped or plain coat crossed over at the front (qaba, zabun)
const HEADWEAR = { NONE: 0, CAP: 1, STIFF_CAP: 2, TURBAN: 3, HUNG: 4, WOUND: 5, VEIL: 6 };
const AGAL = { NONE: 0, CORD: 1, LOBED: 2 };
const PATTERN = { PLAIN: 0, CHECKED: 1, STRIPED: 2 };
// [field, bits] from the lowest up
const LOOK_BITS = [['top', 2], ['head', 3], ['agal', 2], ['beard', 2], ['cloth', 2], ['chequered', 1], ['woman', 1], ['belt', 1],
  ['wizar', 1], ['cloaked', 1], ['sandals', 1], ['shaved', 1], ['slit', 1], ['paleAgal', 1], ['worked', 1], ['soft', 1], ['girl', 1]]; // worked: embroidered in gold thread; soft: the face and the headcloth of a woman or a child
const LOOK_FIELD = {};
LOOK_BITS.reduce((at, [name, bits]) => ((LOOK_FIELD[name] = { at, mask: 2 ** bits - 1 }), at + bits), 0);
const packLook = (look) => LOOK_BITS.reduce((code, [name]) => {
  const { at, mask } = LOOK_FIELD[name];
  return code + (Number(look[name] || 0) & mask) * 2 ** at;
}, 0);

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
// A colour in one float, exact in fp32: 8 bits per channel of the square root of its linear value (fine steps in the
// darks), red lowest
function packColor(hex) {
  const ch = (shift) => Math.round(Math.sqrt(srgbToLinear(((hex >> shift) & 255) / 255)) * 255);
  return ch(16) + ch(8) * 256 + ch(0) * 65536;
}
const unpackColor = (f) => {
  const b = floor(f.div(65536.0));
  const rg = f.sub(b.mul(65536.0));
  const g = floor(rg.div(256.0));
  const c = vec3(rg.sub(g.mul(256.0)), g, b).div(255.0);
  return c.mul(c);
};

/** What a person looks like, all from the seed: their cut (LOOK_BITS), colours (hex) and the measures of the clothes (m) */
function dressPerson(seed, outfit) {
  const lane = (salt) => prand(seed, salt);
  const pick = (palette, salt) => palette[Math.min(palette.length - 1, Math.floor(lane(salt) * palette.length))];
  const origin = weighted(OUTFITS[outfit], lane(11)), people = ORIGIN[origin];
  const look = {
    outfit, origin,
    top: TOP.SHIRT, head: HEADWEAR.NONE, agal: AGAL.NONE, cloth: PATTERN.PLAIN, beard: weighted(people.beards, lane(13)), slit: lane(23) < 0.6,
    skin: pick(people.skin, 17), hair: pick(BLACK_HAIR, 3), topColor: pick(COTTON, 29), scarf: pick(HEADCLOTHS, 67), accent: pick(BELTS, 71),
    cloak: pick(WOOL, 47), second: pick(CHEQUERS, 53),
    robeHem: 0.24 + lane(61) * 0.12, robeWidth: 1.36 + lane(97) * 0.22, // the shirt, to the shin, and metres round it
    sleeve: 0.5, cuff: 0.066 + lane(41) * 0.014, // how long the sleeves are, and how wide at the end
    cloakHem: 0, cloakWidth: 1.8, legHem: 0,
    loose: 0.24 + lane(43) * 0.12, // how much wider than the body the shirt hangs at the waist
    beardLength: 0.35 + lane(5) * 0.4, wear: 0.35 + lane(7) * 0.35, fold: lane(83)
  };
  const wear = (head, extra = {}) => Object.assign(look, { head }, extra);
  const chequered = (share) => { look.chequered = lane(59) < share; };
  const rolled = () => { look.sleeve = 0.27 + lane(37) * 0.14; look.cuff = 0.07 + lane(41) * 0.012; };
  const belted = (share) => { look.belt = lane(19) < share; };
  const wizar = (hem) => Object.assign(look, {
    wizar: true, robeColor: pick(WIZARS, 31), robeHem: hem + lane(61) * 0.12, robeWidth: 1.12 + lane(97) * 0.14,
    cloth: lane(73) < 0.62 ? PATTERN.CHECKED : PATTERN.PLAIN
  });

  if (outfit === 'townsman') {
    const cover = lane(53);
    chequered(0.75);
    if (cover < 0.5) wear(HEADWEAR.WOUND);
    else if (cover < 0.72) wear(HEADWEAR.HUNG, { agal: AGAL.CORD, paleAgal: lane(2) < 0.4 });
    else if (cover < 0.88) wear(HEADWEAR.TURBAN, { scarf: pick(TURBANS, 67) });
    else wear(HEADWEAR.CAP, { scarf: 0xcabb9b });
    belted(0.45);
    if (lane(37) < 0.4) rolled();
    if (lane(79) < 0.18) Object.assign(look, { cloaked: true, cloakHem: 0.2 });
  } else if (outfit === 'merchant') {
    // The cloak over a finer shirt or the striped coat, the headcloth hanging under a thick agal
    chequered(0.55);
    wear(HEADWEAR.HUNG, { agal: lane(2) < 0.7 ? AGAL.LOBED : AGAL.CORD });
    Object.assign(look, {
      cloaked: true, cloakHem: 0.13 + lane(61) * 0.05, cloakWidth: 1.85 + lane(97) * 0.2, robeHem: 0.16 + lane(61) * 0.05, belt: lane(19) < 0.7,
      sandals: lane(77) < 0.6, wear: 0.12 + lane(7) * 0.15, sleeve: 0.52, cuff: 0.085, beard: BEARD.FULL, beardLength: 0.6 + lane(5) * 0.6
    });
    if (lane(31) < 0.55) Object.assign(look, { top: TOP.COAT, cloth: PATTERN.STRIPED, topColor: pick(STRIPED, 29) });
    if (lane(3) < 0.4) look.hair = 0x6e665d;
  } else if (outfit === 'captain') {
    chequered(0.7);
    wear(lane(53) < 0.6 ? HEADWEAR.HUNG : HEADWEAR.WOUND, { agal: lane(2) < 0.35 ? AGAL.LOBED : AGAL.CORD, paleAgal: lane(2) > 0.55 });
    if (look.head !== HEADWEAR.HUNG) look.agal = AGAL.NONE;
    Object.assign(look, { belt: true, accent: 0x5b2f26, beard: BEARD.FULL, beardLength: 0.6 + lane(5) * 0.4, wear: 0.3 + lane(7) * 0.2 });
    if (lane(37) < 0.5) rolled();
    if (lane(79) < 0.4) Object.assign(look, { cloaked: true, cloakHem: 0.22, cloak: 0x3b2a1e });
  } else if (outfit === 'boatman') {
    look.topColor = pick(WORK_COTTON, 29);
    chequered(0.55);
    wear(lane(53) < 0.55 ? HEADWEAR.WOUND : HEADWEAR.TURBAN);
    if (look.head === HEADWEAR.TURBAN) look.scarf = pick(TURBANS, 67);
    rolled();
    if (lane(79) < 0.55) wizar(0.24); else Object.assign(look, { belt: lane(19) < 0.8, robeHem: 0.34 + lane(61) * 0.14 });
    look.wear = 0.55 + lane(7) * 0.4;
  } else if (outfit === 'diver') {
    // "encumbered with little clothing" (Harrison, p. 74): the cloth round the waist, seldom a shirt
    const cover = lane(53);
    look.topColor = pick(WORK_COTTON, 29);
    if (lane(79) < 0.78) look.top = TOP.BARE;
    rolled();
    wizar(0.36);
    if (cover < 0.5) wear(HEADWEAR.TURBAN, { scarf: pick(TURBANS, 67) });
    else if (cover < 0.72) wear(HEADWEAR.CAP, { scarf: 0xbba884 });
    else look.shaved = lane(41) < 0.5;
    look.wear = 0.6 + lane(7) * 0.4;
    look.beardLength *= 0.6;
  } else if (outfit === 'porter') {
    look.topColor = pick(WORK_COTTON, 29);
    if (lane(79) < 0.3) look.top = TOP.BARE;
    rolled();
    wizar(0.32);
    if (lane(53) < 0.7) wear(HEADWEAR.TURBAN, { scarf: pick(TURBANS, 67) }); else wear(HEADWEAR.CAP, { scarf: 0xa99474 });
    look.wear = 0.7 + lane(7) * 0.3;
    look.beardLength *= 0.7;
  } else if (outfit === 'elder') {
    chequered(0.3);
    wear(lane(53) < 0.45 ? HEADWEAR.TURBAN : HEADWEAR.WOUND);
    Object.assign(look, {
      hair: pick([0xa59c8c, 0x8b8378, 0xb9b1a2], 3), beard: BEARD.FULL, beardLength: 0.9 + lane(5) * 0.6, robeHem: 0.18 + lane(61) * 0.06,
      belt: lane(19) < 0.4, cloaked: lane(79) < 0.6, cloakHem: 0.17, cloak: pick([0x4d3826, 0x5e4a33, 0x2a1f18], 47)
    });
  } else if (outfit === 'indianTrader') {
    // A guess from what traders of Kutch and Sindh wore at home: a long pale coat to the knee over wide cotton legs, and a
    // small stiff cap or a tight turban
    Object.assign(look, {
      top: TOP.COAT, topColor: pick([0xd3c6ab, 0xcfc1a2, 0xb9a98c], 29), robeHem: 0.44 + lane(61) * 0.06, robeWidth: 1.2, loose: 0.13,
      sleeve: 0.53, cuff: 0.046, legHem: 0.12, sandals: true, wear: 0.15
    });
    if (lane(53) < 0.6) wear(HEADWEAR.STIFF_CAP, { scarf: pick([0x1f1a1a, 0x5a2326, 0x6e5a2f], 67) });
    else wear(HEADWEAR.TURBAN, { scarf: pick([0x7b3034, 0xd3c7ac, 0xa8763a], 67) });
  } else if (outfit === 'european' || outfit === 'passer' || outfit === 'lady') {
    // From Europe, for js/chapters/buyer.js: the plain body under a jacket of blue-grey linen, or under the dark coats of a winter in Paris. What
    // one sees of their clothes, and their hats, are things of their own (js/coats.js, suit() and hats() in js/paris.js)
    Object.assign(look, { top: TOP.SHIRT, topColor: 0x66717d, robeHem: 0.83, robeWidth: 1.08, loose: 0.06, sleeve: 0.2, cuff: 0.043, legHem: 0.045, hair: 0x2b1d14, wear: 0.05, slit: false });
    if (outfit !== 'european') Object.assign(look, { topColor: outfit === 'lady' ? 0x141b30 : 0x2b2a2c, robeHem: 0.9, robeWidth: 0.72, loose: 0 });
    if (outfit === 'lady') Object.assign(look, { beard: BEARD.NONE, legHem: 0.03 });
  } else if (outfit === 'woman') {
    // Wrapped from the crown of the head to the feet, the face behind a veil: "Women do not veil strictly as they do in the
    // towns farther north" (Harrison, p. 103, of Oman; so in a town like this they did)
    Object.assign(look, {
      woman: true, head: HEADWEAR.VEIL, beard: BEARD.NONE, cloaked: true, cloak: pick(WOMEN, 47), cloakHem: 0.07 + lane(61) * 0.04,
      cloakWidth: 1.72 + lane(97) * 0.2, robeHem: 0.09, robeWidth: 1.35, topColor: pick([0x2c3654, 0x5a2a30, 0x232a42, 0x4a3a2c], 29), loose: 0.16, wear: 0.3
    });
    look.scarf = pick([0x34323c, 0x3a3f55, 0x3b3436], 67);
  } else if (outfit === 'shorewoman' || outfit === 'wife') {
    // On the shore among themselves: a wide dress to the ground with sleeves that fall open, a dark cloth over head and breast, on some
    // the cloak hung over the shoulders, and the face bare. (In the months without men "women went about unveiled": see README)
    const cover = lane(53);
    Object.assign(look, {
      soft: true, beard: BEARD.NONE, topColor: pick(DRESSES, 29), scarf: pick([0x16151b, 0x1c1a22, 0x1d2234, 0x241a1e], 67), second: 0x6d5430, worked: lane(23) < 0.6, slit: false,
      robeHem: 0.07 + lane(61) * 0.03, robeWidth: 1.66 + lane(97) * 0.26, loose: 0.26 + lane(43) * 0.1, sleeve: 0.555, cuff: 0.1 + lane(41) * 0.045, wear: 0.25 + lane(7) * 0.3
    });
    wear(cover < 0.5 ? HEADWEAR.WOUND : HEADWEAR.HUNG);
    if (cover > 0.34 && cover < 0.62) Object.assign(look, { cloaked: true, cloak: pick(WOMEN, 47), cloakHem: 0.1 + lane(61) * 0.05, cloakWidth: 1.9 });
    if (outfit === 'wife') Object.assign(look, { head: HEADWEAR.HUNG, topColor: 0x512c2c, scarf: 0x191a24, worked: true, cloaked: false, skin: 0xa67c5a, cuff: 0.135, loose: 0.3, robeWidth: 1.8, wear: 0.35, fold: 0.62 });
  } else if (outfit === 'girl') {
    // The bukhnaq, a hood of thin black stuff edged with gold thread, over a bright dress
    Object.assign(look, {
      soft: true, beard: BEARD.NONE, topColor: pick(CHILDREN, 29), scarf: pick([0x17161b, 0x211a2a, 0x2a1b20], 67), second: 0x8f6a33, worked: true, slit: false,
      robeHem: 0.15 + lane(61) * 0.08, robeWidth: 1.5, loose: 0.22, sleeve: 0.48, cuff: 0.085, wear: 0.4
    });
    wear(HEADWEAR.HUNG, { girl: true });
  } else if (outfit === 'boy') {
    Object.assign(look, { soft: true, beard: BEARD.NONE, topColor: pick([...COTTON, 0x8f9aa2, 0xa9875c], 29), robeHem: 0.24 + lane(61) * 0.1, robeWidth: 1.4, loose: 0.24, sleeve: 0.44, cuff: 0.07, wear: 0.6 + lane(7) * 0.4 });
    if (lane(53) < 0.45) wear(HEADWEAR.CAP, { scarf: pick([0xc6b691, 0x8a5b41, 0x4c566a], 67) }); else look.shaved = lane(53) > 0.78;
  } else {
    // The player: a young man come down to the shore to sign on
    Object.assign(look, {
      topColor: 0xb8ac94, head: HEADWEAR.HUNG, agal: AGAL.CORD, scarf: 0xdcd7ca, chequered: true, second: 0x74201d, belt: true, accent: 0x5f3228,
      beard: BEARD.STUBBLE, skin: 0x936a4a, sleeve: 0.42, cuff: 0.069, robeHem: 0.27, robeWidth: 1.42, loose: 0.27, wear: 0.6, fold: 0.3
    });
  }
  look.robeColor ??= look.topColor;
  if (look.head === HEADWEAR.HUNG && outfit !== 'player' && !look.soft) look.scarf = pick(WHITE_CLOTHS, 67);
  if (look.cloaked) look.loose = Math.min(look.loose, 0.12); // (held in by the cloak over it)
  else look.cloakHem = 0; // (no hem, no cloak: the shader folds it away)
  return look;
}

// The people one meets again: the same in every chapter, whatever chance would have given them. as: [outfit, seeds ...] they stand in the
// casts with (no seeds: whoever wears it); wears: what they have on and look like themselves (fields of dressPerson); face: see FACE_KEYS in head.js
const KNOWN = {
  diver: { as: [['player'], ['diver', 929]], wears: { skin: 0x936a4a, hair: 0x14110f, beard: BEARD.STUBBLE },
    face: { noseLong: 0.1, noseWide: -0.2, noseHigh: 0.4, lips: 0.1, wide: -0.1, jaw: -0.15, chin: 0.25, brow: 0.1, thin: 0.55, eyes: 0.35, mouthWide: 0.05, skull: 0, age: 0.25 } },
  wife: { as: [['wife']], wears: {},
    face: { noseLong: 0, noseWide: -0.3, noseHigh: 0.15, lips: 0.2, wide: -0.4, jaw: -0.5, chin: -0.1, brow: -1, thin: 0.15, eyes: 0.8, mouthWide: -0.1, skull: 0, age: 0.12 } },
  daughter: { as: [['girl', 1359]], wears: { skin: 0xa0744f, topColor: 0x8a4a3a, robeColor: 0x8a4a3a },
    face: { noseLong: -0.7, noseWide: -0.1, noseHigh: -1.3, lips: 0.1, wide: 0.2, jaw: -0.95, chin: -0.95, brow: -1.4, thin: -0.55, eyes: 1.4, mouthWide: -0.7, skull: -0.3, age: -0.36 } },
  boy: { as: [['boy', 1331]], wears: { skin: 0x9b7150, head: HEADWEAR.CAP },
    face: { noseLong: -0.6, noseWide: 0.35, noseHigh: -1.3, lips: 0.1, wide: 0.25, jaw: -0.85, chin: -0.8, brow: -1.3, thin: -0.55, eyes: 1.3, mouthWide: -0.6, skull: 0.5, age: -0.5 } },
  captain: { as: [['captain', 401, 811, 1302]], wears: { skin: 0x9b7150, hair: 0x1b1613, beard: BEARD.FULL, beardLength: 0.8, head: HEADWEAR.WOUND, agal: AGAL.NONE, chequered: true, scarf: 0xc3b8a2, second: 0x22222c },
    face: { noseLong: 0.3, noseWide: 0.05, noseHigh: 0.65, lips: 0, wide: 0.3, jaw: 0.5, chin: 0.2, brow: 0.35, thin: -0.05, eyes: 0.15, mouthWide: 0.1, skull: 0, age: 0.7 } },
  merchant: { as: [['merchant', 907]], wears: { skin: 0xa67c5a, hair: 0x231b15, beard: BEARD.FULL, beardLength: 0.95 },
    face: { noseLong: 0.2, noseWide: 0.1, noseHigh: 0.25, lips: 0.2, wide: 0.55, jaw: 0.3, chin: -0.3, brow: -0.2, thin: -0.95, eyes: 0.45, mouthWide: 0.15, skull: 0.1, age: 0.72 } },
  singer: { as: [['boatman', 1310]], wears: { skin: 0x674b39, hair: 0x14110f, beard: BEARD.FULL, beardLength: 0.4, head: HEADWEAR.TURBAN, scarf: 0xd3c7ac },
    face: { noseLong: -0.2, noseWide: 0.85, noseHigh: -0.5, lips: 0.85, wide: 0.15, jaw: 0.2, chin: 0.1, brow: 0, thin: -0.1, eyes: 0.45, mouthWide: 0.45, skull: 0, age: 0.42 } },
  elder: { as: [['elder', 702, 707, 1323]], wears: { skin: 0x9b7150, hair: 0xb0a797, beard: BEARD.FULL, beardLength: 1.2, head: HEADWEAR.WOUND, chequered: false, scarf: 0xd2cab9 },
    face: { noseLong: 0.5, noseWide: -0.1, noseHigh: 0.55, lips: -0.1, wide: -0.1, jaw: 0, chin: 0.1, brow: 0.25, thin: 0.4, eyes: 0.1, mouthWide: 0.1, skull: 0, age: 1 } },
  friend: { as: [['diver', 937]], wears: { skin: 0x745541, hair: 0x14110f, beard: BEARD.FULL, beardLength: 0.35, head: HEADWEAR.CAP, scarf: 0xbba884 },
    face: { noseLong: -0.1, noseWide: 0.45, noseHigh: 0, lips: 0.5, wide: 0.1, jaw: 0.35, chin: 0.3, brow: 0.05, thin: 0.1, eyes: 0.5, mouthWide: 0.35, skull: 0, age: 0.2 } },
  hauler: { as: [['boatman', 913]], wears: { skin: 0x855d40, hair: 0x1b1613, beard: BEARD.FULL, beardLength: 0.55, head: HEADWEAR.TURBAN, scarf: 0x7b3f34 }, // (he who holds the diver's rope)
    face: { noseLong: 0.35, noseWide: 0, noseHigh: 0.35, lips: 0, wide: -0.2, jaw: 0.4, chin: 0.4, brow: 0.3, thin: 0.5, eyes: 0.05, mouthWide: 0.1, skull: 0, age: 0.46 } }
};
const knownAs = (outfit, seed) => Object.values(KNOWN).find(({ as }) => as.some(([o, ...seeds]) => o === outfit && (!seeds.length || seeds.includes(seed))));

/** That look packed into 4 vec4s of the pose buffer, so the shaders only unpack the colours each body part needs */
function packPerson(look) {
  return [
    packColor(look.skin), packColor(look.hair), packColor(look.topColor), packColor(look.scarf),
    packColor(look.robeColor), packColor(look.cloak), packColor(look.accent), packColor(look.second),
    packLook(look), look.sleeve, look.cuff, look.legHem,
    look.cloakHem, look.cloakWidth, look.wear, look.fold
  ];
}

// ============================================================================
// 4. THE MATERIAL: GPU SKINNING, HANGING CLOTH & PAINTED DETAIL
// ============================================================================
// hairlineAt() in the shader
const hairlineNode = (s) => smoothstep(0.42, 0.74, s).mul(0.092).add(1.604)
  .add(max(float(1.0).sub(s.div(0.24).mul(s.div(0.24))), 0.0).mul(0.026))
  .sub(smoothstep(0.1, 0.8, s.negate()).mul(0.05));
// Triangle wave 0..1..0 with period 1 (a cheap stand-in for sin in fragment patterns)
const wave = (x) => abs(fract(x).sub(0.5)).mul(2.0);
// v rotated by unit quaternion q
const qrot = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2.0));

// Worn cotton as it hangs: a tile of 1.2 m round the body by 1.4 m down it, made once. R, G: slope of the folds; B: how open to
// the light (dark in the valleys between them); A: stains and wear. The mip chain takes care of the distance.
const CLOTH = { n: 512, across: 1.2, down: 1.4 }, OLD = 0.52; // (the age, see FACE_KEYS, from which a face has lines)
let _cloth = null, _weave = null, _faces = null;
const faces = () => (_faces ||= faceTile(CLOTH.n));
function weave() {
  if (_weave) return _weave;
  const { n, across, down } = CLOTH, h = new Float32Array(n * n), random = mulberry32(1912);
  const at = (x, y) => (((y % n) + n) % n) * n + (((x % n) + n) % n);
  // Smooth noise that repeats with the tile, cells across by cells down
  const gradients = (across, down) => {
    const turn = Float32Array.from({ length: across * down }, () => random() * Math.PI * 2);
    return { across, down, c: turn.map(Math.cos), s: turn.map(Math.sin) };
  };
  const noise = ({ across, down, c, s }, x, y) => {
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, f = u * u * u * (u * (u * 6 - 15) + 10), g = v * v * v * (v * (v * 6 - 15) + 10);
    const i0 = ((i % across) + across) % across, i1 = (i0 + 1) % across, j0 = ((j % down) + down) % down * across, j1 = (j0 / across + 1) % down * across;
    const a = c[j0 + i0] * u + s[j0 + i0] * v, b = c[j0 + i1] * (u - 1) + s[j0 + i1] * v, d = c[j1 + i0] * u + s[j1 + i0] * (v - 1), e = c[j1 + i1] * (u - 1) + s[j1 + i1] * (v - 1);
    return lerp(lerp(a, b, f), lerp(d, e, f), g) * 1.5;
  };
  // Cloth that hangs lies in pipes, round on top and pinched between: long ones, slighter ones across their backs, and creases every
  // way where it was folded, sat on and slept in. How deep they are changes from place to place, so that no two are alike
  const bends = gradients(3, 3), deep = gradients(4, 3), pipes = gradients(8, 1), slight = gradients(19, 2), crumpled = gradients(10, 8), fine = gradients(29, 23);
  const stains = [[4, 0.5], [9, 0.32], [33, 0.22]].map(([cells, high]) => ({ field: gradients(cells, cells), cells, high }));
  const wear = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, bend = noise(bends, u * 3, v * 3), much = 0.75 + 0.8 * noise(deep, u * 4, v * 3), b = bend * 0.034;
      const crease = noise(crumpled, u * 10 + bend, v * 8 + u * 10 - bend);
      h[y * n + x] = 0.047 * clamp01(much + 0.1) * Math.sqrt(noise(pipes, (u + b) * 8, v) ** 2 + 0.0035)
        + 0.016 * clamp01(1.3 - much) * Math.sqrt(noise(slight, (u + b * 0.6) * 19, v * 2) ** 2 + 0.004)
        + 0.0052 * Math.sqrt(crease * crease + 0.004) + 0.0008 * noise(fine, u * 29 + bend * 2, v * 23);
      // (stains are large: every other point takes that of its neighbour)
      if (x & 1) wear[y * n + x] = wear[y * n + x - 1];
      else for (const { field, cells, high } of stains) wear[y * n + x] += high * (0.5 + 0.75 * noise(field, u * cells, v * cells));
    }
  }
  // The surroundings' mean height (5 cm to each side, and 14 mm): lower than that lies in the shade of the folds beside it
  const meanOver = (box) => {
    const mean = new Float32Array(h);
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const from = mean.slice();
      for (let a = 0; a < n; a++) {
        let sum = 0;
        for (let b = -box; b <= box; b++) sum += from[dx ? at(b, a) : at(a, b)];
        for (let b = 0; b < n; b++) {
          mean[dx ? a * n + b : b * n + a] = sum / (box * 2 + 1);
          sum += from[dx ? at(b + box + 1, a) : at(a, b + box + 1)] - from[dx ? at(b - box, a) : at(a, b - box)];
        }
      }
    }
    return mean;
  };
  const mean = meanOver(22), close = meanOver(6);
  const data = new Uint8Array(n * n * 4), byte = (v) => Math.round(255 * clamp01(v));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x, su = (h[at(x + 1, y)] - h[at(x - 1, y)]) / (2 * across / n), sv = (h[at(x, y + 1)] - h[at(x, y - 1)]) / (2 * down / n);
      data[i * 4] = byte(su * 0.5 + 0.5);
      data[i * 4 + 1] = byte(sv * 0.5 + 0.5);
      data[i * 4 + 2] = byte(0.72 + (h[i] - mean[i]) / 0.03 + (h[i] - close[i]) / 0.011);
      data[i * 4 + 3] = byte(wear[i]);
    }
  }
  return (_weave = data);
}
// The other layers are the skin of a face, young and old (engine/head.js), so that all cost one look into one texture
function clothTexture() {
  if (_cloth) return _cloth;
  const { n } = CLOTH, all = new Uint8Array(n * n * 12);
  [weave(), ...faces()].forEach((layer, i) => all.set(layer, n * n * 4 * i));
  _weave = _faces = null;
  _cloth = new THREE.DataArrayTexture(all, n, n, 3);
  _cloth.wrapS = _cloth.wrapT = THREE.RepeatWrapping;
  _cloth.magFilter = THREE.LinearFilter;
  _cloth.minFilter = THREE.LinearMipmapLinearFilter;
  _cloth.generateMipmaps = true;
  _cloth.anisotropy = 4;
  _cloth.needsUpdate = true;
  return _cloth;
}

/**
 * The looks of the instance: the packed colours (unpack them with unpackColor once picked per part) and the cut, as 0/1
 * masks: `is.top(TOP.SHIRT)`, `is.head(...)`, and the one-bit fields with `flag`
 */
function personLook(pose, base) {
  const [a0, a1, a2, a3] = [0, 1, 2, 3].map((i) => pose.element(base.add(LOOKS + i)));
  const bits = uint(a2.x);
  const field = (name) => bits.shiftRight(uint(LOOK_FIELD[name].at)).bitAnd(uint(LOOK_FIELD[name].mask));
  const is = Object.fromEntries(['top', 'head', 'agal', 'beard', 'cloth'].map((name) => [name, (v) => float(field(name).equal(uint(v)))]));
  return {
    skin: a0.x, hair: a0.y, top: a0.z, scarf: a0.w, robe: a1.x, cloak: a1.y, accent: a1.z, second: a1.w,
    sleeve: a2.y, cuff: a2.z, legHem: a2.w, cloakHem: a3.x, cloakWidth: a3.y, wear: a3.z, fold: a3.w,
    is, flag: (name) => float(field(name)),
    scarfed: step(HEADWEAR.HUNG - 0.5, float(field('head')))
  };
}

const foldAt = varyingProperty('float', 'personFold'); // above 0 on the back of a large fold, below between two
const flesh = property('float', 'personFlesh'); // 1 for skin
const comesThrough = property('vec3', 'personThrough'); // the share of the sun that comes out again on the side away from it
/** Daylight as on anything rough, and what of the sun shines through thin cloth from behind, or comes back out of skin beside the lit side */
class PersonLight extends THREE.PhysicalLightingModel {
  direct(input, builder) {
    super.direct(input, builder);
    const { lightDirection, lightColor, reflectedLight } = input, facing = dot(normalView, lightDirection);
    reflectedLight.directDiffuse.addAssign(lightColor.mul(comesThrough).mul(mix(smoothstep(0.3, -0.65, facing), smoothstep(-0.45, 0.08, facing).mul(smoothstep(0.5, 0.08, facing)), flesh)).mul(1 / Math.PI));
  }
}
/** Gives a person's material that light. Whether a point on the far side gets any is asked nearer to the sun, outside the person's own shadow */
function lightThrough(mat) {
  mat.setupLightingModel = () => new PersonLight();
  const away = smoothstep(0.12, -0.12, dot(normalWorldGeometry, skyUniforms.uSunDir));
  mat.receivedShadowPositionNode = positionWorld.add(skyUniforms.uSunDir.mul(away.mul(0.75)));
}

/** How wet somebody is at a height (m) who has been in the water up to `wet` of their size (0..1); it soaks a little higher */
const wetTo = (wet, height) => smoothstep(0.06, -0.06, height.sub(wet.mul(1.9)).add(0.1));
/**
 * Material for one crowd mesh. `pose` is its storage buffer (STRIDE vec4s per instance). The vertex stage picks the shape each
 * part takes on this person, skins it with two bones and hangs shirts, wizars and cloaks round the legs. The near level
 * (`detail` 1) paints the cut of the clothes, the face and the folds in the fragment stage; the far one shades its colours in
 * the vertex stage and takes only the folds from the texture.
 */
function createPersonMaterial(pose, detail = 1, shade = false, last = 0, lean = false) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  const skinAttr = attribute('skin', 'vec4'), behind = detail ? step(FROM_BEHIND - 0.5, skinAttr.w) : float(0.0);
  const who = detail ? select(behind.greaterThan(0.5), int(last).sub(int(instanceIndex)), int(instanceIndex)) : int(instanceIndex);
  const base = who.mul(STRIDE);
  const look = personLook(pose, base);
  const posAttr = attribute('position', 'vec3');
  const extraAttr = attribute('extra', 'vec4');
  const partId = detail ? skinAttr.w.sub(behind.mul(FROM_BEHIND)) : skinAttr.w;
  const face = faceNodes((i) => pose.element(base.add(FACE + i)));
  const isPart = (id) => step(abs(partId.sub(id)), 0.25);
  const P = Object.fromEntries(Object.entries(PART).map(([name, id]) => [name, isPart(id)]));
  const inside = step(extraAttr.w, -0.5); // the inner side of a cloak
  const robe = pose.element(base.add(ROBE)), build = pose.element(base.add(BUILD));
  const yes = (mask) => mask.greaterThan(0.5);

  mat.positionNode = Fn(() => {
    const skin = vec4(skinAttr.xyz, partId).toVar(), extra = extraAttr.toVar(), pos = posAttr.toVar();
    const loose = build.x.toVar(), woman = build.y.toVar(), girth = build.z.toVar(), beard = build.w.toVar();
    const bone = (b) => {
      const i = base.add(int(b).mul(2));
      return [pose.element(i).toVar(), pose.element(i.add(1)).toVar()];
    };
    const place = ([rot, move], p) => qrot(rot, p).mul(move.w).add(move.xyz);
    // The way an arm hangs in the bind pose, and how long a sleeve is once its end has fallen back: a wide one to the elbow of an arm held up
    const armWay = (side) => vec3(side.mul(Math.sin(ARM_BIND_ABDUCTION)), -Math.cos(ARM_BIND_ABDUCTION), 0.0);
    const fallenBack = (cut, end, up) => mix(cut, min(cut, 0.315), smoothstep(0.15, 0.8, up).mul(smoothstep(0.052, 0.085, end)));
    const outP = vec3(0.0).toVar(), outN = vec3(0.0, 1.0, 0.0).toVar();
    const morphA = attribute('morphA', 'vec3'), morphB = attribute('morphB', 'vec3'), bindN = attribute('normal', 'vec3');
    const otherN = attribute('normalA', 'vec3');
    const robed = step(0.02, robe.x).toVar();
    foldAt.assign(0.0);

    If(skin.w.lessThan(PART.AGAL + 0.5).or(skin.w.greaterThan(PART.EYE - 0.5)), () => {
      // The body and what sits on it closely, on two bones
      const bare = look.is.top(TOP.BARE).toVar();
      const other = P.BODY.mul(bare).add(P.HEAD.add(P.STRAND).mul(beard)).add(P.CAP.mul(look.is.head(HEADWEAR.STIFF_CAP)))
        .add(P.SCARF.add(P.TAIL).mul(look.is.head(HEADWEAR.WOUND)))
        .add(P.AGAL.mul(look.is.agal(AGAL.LOBED))).add(P.HAND.mul(select(pos.x.greaterThan(0.0), pose.element(base.add(LAP)).z, pose.element(base.add(LAP)).w))).toVar();
      // (the head's second shape is the face of women and children; its normal lies packed where other parts have their second bone)
      const fair = P.HEAD.mul(look.flag('soft')).toVar();
      const p = pos.add(morphA.mul(other)).add(morphB.mul(mix(woman, fair, P.HEAD)).mul(P.STRAND.oneMinus())).toVar();
      const n = mix(bindN, otherN, clamp(other, 0.0, 1.0)).toVar();
      If(fair.greaterThan(0.5), () => { n.assign(openNormal(skin.y)); });
      skin.y.assign(mix(skin.y, skin.x, P.HEAD));
      p.subAssign(bindN.mul(P.HAIR.mul(step(0.5, float(1.0).sub(look.is.head(HEADWEAR.NONE)))).mul(smoothstep(1.655, 1.68, pos.y)).mul(0.0062))); // (pressed flat under a cap)
      // (over a cloak it lies further out)
      p.addAssign(vec3(extra.x, 0.35, extra.y).mul(P.SCARF.mul(look.is.head(HEADWEAR.HUNG)).mul(look.flag('cloaked')).mul(smoothstep(1.5, 1.45, pos.y)).mul(0.024)));
      If(skin.w.lessThan(PART.ARM + 0.5), () => {
        // A shirt hangs straight from the chest and the shoulder blades, drawn in where a belt or the wizar holds it. Nobody sees
        // the legs inside a robe: they shrink to a line there
        const held = max(look.flag('belt'), look.flag('wizar')).mul(smoothstep(0.1, 0.015, abs(pos.y.sub(1.035))));
        const hang = loose.mul(smoothstep(1.45, 1.2, pos.y)).mul(float(1.0).sub(held)).add(smoothstep(1.5, 1.47, pos.y).mul(0.035));
        const cloth = P.BODY.mul(float(1.0).sub(bare)).toVar();
        const seat = P.BODY.mul(robed).mul(smoothstep(1.035, 0.985, pos.y)).mul(loose.add(0.2));
        const trousers = P.LEG.mul(step(0.01, look.legHem)).mul(smoothstep(look.legHem.sub(0.01), look.legHem.add(0.01), pos.y))
          .mul(smoothstep(0.75, 0.5, pos.y).mul(0.75).add(0.05));
        // (an arm is thinner inside a sleeve; below a cloak's it is the shirt's)
        const cloaked = look.flag('cloaked'), cut = fallenBack(mix(look.sleeve, 0.4, cloaked), mix(look.cuff, 0.118, cloaked), qrot(bone(skin.y)[0], armWay(sign(pos.x))).y);
        const sleeved = P.ARM.mul(max(float(1.0).sub(bare), cloaked))
          .mul(mix(smoothstep(cut.sub(0.02), cut.sub(0.1), extra.z).mul(-0.35), 0.22, cloaked.mul(step(0.34, extra.z))));
        const out = girth.sub(1.0).mul(P.ARM.mul(smoothstep(0.36, 0.54, extra.z)).oneMinus()).add(cloth.mul(hang)).sub(seat).add(trousers).add(sleeved);
        const from = mix(robe.x.add(0.03), 0.13, pose.element(base.add(LAP)).x);
        const hidden = P.LEG.mul(robed).mul(smoothstep(from, from.add(0.1), pos.y));
        p.addAssign(vec3(extra.x.mul(mix(1.0, 0.72, cloth)), 0.0, extra.y.mul(mix(1.0, 1.12, cloth))).mul(mix(out, float(-1.0), hidden)));
        // (cloth hanging from the chest faces straight out: the light must not break where the robe takes over)
        n.y.assign(mix(n.y, 0.02, cloth.mul(step(0.05, loose)).mul(smoothstep(1.36, 1.24, pos.y)).mul(0.9)));
      });
      if (detail) {
        If(P.HEAD.add(P.EYE).add(P.STRAND).greaterThan(0.5), () => {
          shapeFace(p, n, face, { lids: extra.xy.mul(P.EYE.oneMinus()), jaw: extra.z, ball: P.EYE, ear: P.HEAD.mul(step(0.95, extra.w)), scarfed: look.scarfed, hooded: look.scarfed.mul(look.flag('soft')), inner: P.HEAD.mul(step(abs(extra.w.sub(0.3)), 0.01)) });
        });
      }
      n.assign(mix(n, vec3(p.x, 0.0, p.z.add(0.012)).mul(10.0), P.SCARF.mul(woman)));
      const a = bone(skin.x), b = bone(skin.y);
      // (a hanging headcloth goes over from the head to the shoulders in one even slant, so that its folds run straight down and break only where they come to lie; beside the face it stays with the head longer)
      const share = mix(skin.z, smoothstep(1.625, 1.47, pos.y.add(smoothstep(-0.01, 0.05, pos.z).mul(0.05))), P.SCARF.mul(look.is.head(HEADWEAR.HUNG))).toVar();
      outN.assign(normalize(mix(qrot(a[0], n), qrot(b[0], n), share)));
      outP.assign(mix(place(a, p), place(b, p), share));
      // The corner of a headcloth down the back swings as the hem of the robe does
      const corner = P.SCARF.mul(look.is.head(HEADWEAR.HUNG)).mul(smoothstep(1.46, 1.2, pos.y)).mul(smoothstep(0.02, -0.1, pos.z)).add(P.SHAYLA.mul(smoothstep(1.44, 1.2, pos.y)));
      outP.addAssign(vec3(robe.z, 0.0, robe.w).mul(corner).mul(0.55));
      // (the shawl of a woman lies on her upper arms and goes up with them)
      If(yes(P.SHAYLA), () => {
        const over = bone(select(pos.x.greaterThan(0.0), float(LIMB.upperArm[0]), float(LIMB.upperArm[1]))), lies = smoothstep(0.03, 0.22, abs(pos.x)).mul(smoothstep(1.5, 1.42, pos.y)).mul(0.5);
        outP.assign(mix(outP, place(over, p), lies));
        outN.assign(normalize(mix(outN, qrot(over[0], n), lies)));
        outP.addAssign(outN.mul(smoothstep(1.49, 1.42, pos.y)).mul(0.007)); // (clear of the gold on the dress)
      });
      foldAt.assign(length(extra.xy).sub(1.02).mul(8.0).mul(P.SCARF).mul(look.is.head(HEADWEAR.HUNG)).mul(smoothstep(1.7, 1.55, pos.y)).mul(1.25).add(length(extra.xy).sub(1.13).mul(9.0).min(0.35).mul(P.TURBAN)));
      // What this person does not wear or show lies folded away to a point
      const turban = look.is.head(HEADWEAR.TURBAN), wound = look.is.head(HEADWEAR.WOUND);
      // (hairs by their kind; the fewer the brows of women and children have)
      const kind = floor(extra.w), of = (k) => step(abs(kind.sub(k)), 0.25), full = look.is.beard(BEARD.FULL);
      const hairShown = of(KIND.BEARD).mul(full).add(of(KIND.MOUSTACHE).mul(max(full, look.is.beard(BEARD.MOUSTACHE))))
        .add(of(KIND.BROW).mul(step(morphB.x, mix(1.0, 0.62, look.flag('soft')).add(face.age.min(0.0).mul(0.5))))).add(of(KIND.LASH));
      const shown = float(1.0).sub(P.SCARF.mul(float(1.0).sub(look.scarfed))).sub(P.TURBAN.mul(float(1.0).sub(turban)))
        .sub(P.TAIL.mul(float(1.0).sub(turban).sub(wound.mul(look.flag('soft').oneMinus())))).sub(P.AGAL.mul(look.is.agal(AGAL.NONE)))
        .sub(P.HAIR.mul(max(look.scarfed, look.flag('shaved'))))
        .sub(P.CAP.mul(float(1.0).sub(look.is.head(HEADWEAR.CAP)).sub(look.is.head(HEADWEAR.STIFF_CAP)))).sub(P.ARM.add(P.HAND).mul(woman)).sub(P.STRAND.mul(hairShown.oneMinus()))
        .sub(P.SCARF.mul(look.flag('soft'))).sub(P.SHAYLA.mul(look.flag('soft').mul(look.scarfed).oneMinus()));
      outP.assign(mix(pose.element(base.add(1)).xyz, outP, step(0.5, shown)));
    }).ElseIf(skin.w.lessThan(PART.SLEEVE + 0.5), () => {
      // A sleeve, as long and as wide as it is cut: the shirt's, or a cloak's that shows the shirt's below it. It is a tube wider than the arm:
      // it lies on the shoulder and along the top of the arm, all it is wider hangs below; on a hanging arm it falls flat along it, at a bent
      // elbow it gathers, and when the arm is raised its loose end falls back to the elbow
      const t = extra.z, side = extra.x, wide = look.flag('cloaked').toVar(), way = armWay(side);
      const over = bone(skin.x), fore = bone(skin.y), overWay = qrot(over[0], way).toVar(), foreWay = qrot(fore[0], way).toVar();
      const bent = dot(overWay, foreWay).oneMinus().clamp(0.0, 1.0).toVar(), end = mix(look.cuff, 0.118, wide).toVar();
      const len = fallenBack(mix(look.sleeve, 0.4, wide), end, foreWay.y).toVar(), d = mix(float(-0.05), len, t).toVar();
      const round = pos.sub(way.mul(t)).toVar(), about = extra.w.mul(Math.PI * 2).toVar(), seed = look.fold.mul(29.0).add(side).toVar(), loose = smoothstep(0.02, 0.2, d).toVar();
      const upper = step(0.15, d).toVar();
      const a = bone(mix(float(BONE.CHEST), skin.x, upper)), b = bone(mix(skin.x, skin.y, upper));
      const w = mix(smoothstep(-0.05, 0.07, d).mul(0.6).add(0.4), smoothstep(0.235, 0.375, d), upper).toVar(), size = over[1].w;
      const along = normalize(mix(qrot(a[0], way), qrot(b[0], way), w)).toVar(), ringN = normalize(mix(qrot(a[0], round), qrot(b[0], round), w)).toVar();
      // How wide the arm is, and how much wider the cloth; how far this stretch of the arm is from hanging straight down
      const held = look.flag('soft').mul(look.scarfed).mul(smoothstep(0.2, 0.02, d)).toVar(); // (a woman's headcloth presses it down)
      const cap = float(0.03).sub(d).div(0.086).clamp(0.0, 0.95).toVar(), dome = cap.mul(cap).oneMinus().sqrt().toVar(); // (over the shoulder it closes in a dome)
      const arm = mix(float(0.0635), 0.0445, smoothstep(0.0, 0.2, d)).mul(dome).mul(girth).add(wide.mul(0.006)).sub(held.mul(0.01)).toVar();
      const slack = max(mix(float(0.062), end, smoothstep(0.03, 0.33, d)).sub(arm), 0.0).mul(smoothstep(-0.02, 0.07, d)).toVar(), high = smoothstep(-0.1, 0.55, along.y).toVar(); // (it grows out of the shoulder of the shirt)
      slack.mulAssign(high.mul(-0.38).add(1.0)); // (raised, half of it has slid down and lies in folds round the upper arm)
      const level = float(1.0).sub(along.y.mul(along.y)).toVar(), under = smoothstep(-0.35, 1.0, ringN.y.negate()).toVar(), falls = slack.mul(max(level, high.mul(0.75))).mul(wide.mul(-0.6).add(2.4)).toVar();
      // Folds: down the arm where it hangs, across it where the cloth hangs from it, and pushed together inside the elbow
      const a1 = about.mul(3.0).add(d.mul(5.0)).add(seed), a2 = about.mul(5.0).sub(d.mul(9.0)).add(seed.mul(1.7)), c1 = d.mul(46.0).add(seed.mul(2.0)).add(sin(about.add(seed)).mul(0.9)), c2 = d.mul(73.0).add(seed.mul(3.1)).sub(sin(about.mul(2.0)).mul(0.7));
      const pipes = level.mul(-0.7).add(1.0).mul(loose).mul(slack.mul(0.16).add(0.0022)).toVar(), hung = under.mul(level).mul(slack.mul(0.2).add(0.001)).toVar();
      const inside1 = max(smoothstep(-0.5, 0.8, dot(ringN, foreWay.sub(overWay))), high).mul(max(bent.mul(0.8).add(0.2), high)).mul(exp(d.sub(0.3).div(0.085).mul(d.sub(0.3).div(0.085)).negate())).mul(0.0062).toVar(), c3 = d.mul(105.0).add(sin(about.mul(2.0).add(seed)).mul(1.1));
      const ruck = sin(a1).mul(0.6).add(sin(a2).mul(0.45)).toVar(), drapes = sin(c1).mul(0.6).add(sin(c2).mul(0.4)).toVar();
      const flat = mix(float(0.3), 0.9, round.z.mul(round.z)).mul(mix(float(1.0), 0.1, max(level, high))); // (hanging it is wide from front to back and lies against the body)
      const p = vec3(side.mul(SHOULDER[0]), SHOULDER[1], SHOULDER[2]).add(way.mul(d)).sub(vec3(side.mul(float(0.05).sub(d).div(0.086).clamp(0.0, 1.2).pow(2.0)).mul(0.05), 0.0, 0.0)).sub(vec3(side.mul(0.02), 0.017, 0.0).mul(held)).toVar();
      outP.assign(mix(place(a, p), place(b, p), w).add(ringN.mul(arm.add(slack.mul(flat)).add(ruck.mul(pipes)).add(drapes.mul(hung)).add(sin(c3).mul(inside1))).mul(size)));
      outP.y.subAssign(falls.mul(under).mul(size));
      foldAt.assign(mix(ruck.mul(loose), drapes, under.mul(level)).mul(0.8).add(sin(c3).mul(inside1).mul(110.0)));
      // The way it faces: straight out from the arm, level where it hangs down from it, and turned by the folds
      const across = cross(along, ringN).toVar(), under1 = ringN.y.negate().add(0.35).div(1.35).clamp(0.0, 1.0), steep = under1.mul(under1.oneMinus()).mul(6.0 / 1.35);
      const skirt = across.mul(arm.add(slack.mul(flat))).add(vec3(0.0, falls.mul(steep).mul(across.y), 0.0)).toVar();
      ringN.assign(normalize(cross(skirt, along)));
      ringN.subAssign(across.mul(cos(a1).mul(1.8).add(cos(a2).mul(2.25)).mul(pipes).div(arm.add(slack.mul(0.5)))));
      ringN.subAssign(along.mul(cos(c1).mul(27.6).add(cos(c2).mul(29.2)).mul(hung).add(cos(c3).mul(105.0).mul(inside1))).mul(0.8));
      ringN.subAssign(along.mul(cap.div(dome)));
      outN.assign(normalize(ringN).mul(mix(1.0, -1.0, skin.z)));
      const none = max(look.is.top(TOP.BARE).mul(float(1.0).sub(wide)), woman);
      outP.assign(mix(outP, pose.element(base.add(1)).xyz, none));
    }).Else(() => {
      // Shirts from the waist, wizars and cloaks. Around the hips they follow the pelvis; below, each ring runs round both legs
      // like a band round two rollers: a point facing `dir` lies on whichever leg is further that way, or between them. So the
      // legs never come through, the hem opens with the stride and closes as the feet pass, and a lap forms on who sits. The
      // cloth is as long round the legs as it is wide: the further apart they are, the closer it lies on them.
      const cloak = P.CLOAK.toVar(), hem = mix(robe.x, look.cloakHem, cloak).toVar();
      If(hem.greaterThan(0.02), () => {
        const pelvis = bone(BONE.PELVIS), t = extra.z.toVar(), up1 = vec3(0.0, 1.0, 0.0);
        const low = max(float(1.0).sub(cloak), step(0.001, t)).toVar(); // (not a row of the cloak's shoulders)
        const dir = vec3(extra.x, 0.0, extra.y).add(morphB.mul(cloak.mul(low).mul(woman))).toVar();
        const y = mix(mix(float(ROBE_TOP), 1.0, cloak), hem, t).toVar(), s = pelvis[1].w, wetHem = smoothstep(0.85, -0.1, y.sub(face.wet.mul(1.9)).add(0.1)).mul(smoothstep(0.02, 0.1, face.wet)).toVar(); // (cloth is drawn in little by little towards the water)
        const inner = inside.mul(cloak).toVar();

        // The upper edge: the hips' oval, or the shoulders of a cloak
        const held = max(look.flag('belt'), look.flag('wizar')).mul(float(1.0).sub(cloak)).toVar();
        const width = loose.mul(mix(float(1.0), smoothstep(0.02, 0.16, t), held)).add(girth).toVar();
        const edge = mix(smoothstep(0.0, 0.1, t).mul(0.055).add(0.99), 1.06, held); // (flush with the shirt above it, or under a belt)
        const oval = vec3(extra.x.mul(0.156), y, extra.y.mul(0.0985))
          .mul(vec3(width.sub(1.0).mul(0.72).add(edge), 1.0, width.sub(1.0).mul(1.12).add(edge)));
        const shape = pos.add(morphB.mul(woman)).toVar();
        const lowShape = vec3(dir.x.mul(mix(0.222, 0.23, woman)), y, dir.z.mul(mix(0.15, 0.165, woman)))
          .mul(vec3(float(1.0).sub(inner.mul(0.06)), 1.0, float(1.0).sub(inner.mul(0.06))));
        const upperP = mix(oval, mix(shape, lowShape, low), cloak).toVar();
        const slope = mix(smoothstep(1.4, 1.5, shape.y).mul(0.11), smoothstep(1.62, 1.77, shape.y).mul(0.2), woman);
        const facing0 = mix(vec3(extra.x.mul(0.62), 0.0, extra.y), vec3(shape.x, slope, shape.z), cloak).toVar();
        // (only a woman's cloak hangs from the head)
        const ofHead = step(abs(skin.y.sub(BONE.HEAD)), 0.5), w = skin.z.mul(mix(1.0, woman, ofHead)).toVar();
        const a = bone(skin.x), b = bone(skin.y), top = mix(place(a, upperP), place(b, upperP), w).toVar();
        const topN = normalize(mix(qrot(a[0], facing0), qrot(b[0], facing0), w)).toVar();
        outP.assign(top);
        outN.assign(topN);

        If(low.greaterThan(0.5), () => {
          const lap = pose.element(base.add(LAP)).toVar(), dirP = qrot(pelvis[0], dir).toVar(), upP = qrot(pelvis[0], up1).toVar();
          // Folds, deeper towards the hem; they shift as the cloth swings
          const angle = atan(dir.x, dir.z).toVar();
          const phase = look.fold.mul(37.0).add(cloak.mul(2.0)).add(robe.z.add(robe.w).mul(t).mul(5.0)).toVar();
          // (three waves, each stronger on one side than on the other, so that wide pipes stand beside narrow ones and flat stretches)
          const waves = [[4, 1, 0.8, 0], [7, -1.7, 0.75, 1.9], [11, 2.3, 0.5, 4.1]].map(([n, k, high, at]) => {
            const a = angle.mul(n).add(phase.mul(k)).add(t.mul((at - 2) * 0.3)), much = sin(angle.add(phase).add(at)).mul(0.45).add(0.62).mul(high);
            return [sin(a).mul(much), cos(a).mul(much).mul(n)];
          });
          const fold = waves[0][0].add(waves[1][0]).add(waves[2][0]).toVar(), turn = waves[0][1].add(waves[1][1]).add(waves[2][1]).toVar();
          if (shade) fold.assign(fold.mul(0.3).sub(0.55)); // (the figure that casts the shadows has too few points for these folds: it stays in their valleys)
          const facing = vec3(topN).toVar();

          If(lap.x.greaterThan(0.5), () => {
            // Sitting cross-legged. The cloth lies over thighs, knees and shins as they are, sinks in between them, falls steeply from what holds it up
            // and ends on the ground in folds. So a row of it is a line round the seat, from the waist (0) to where the hem lies (1), and its height
            // is that of a cover over four round limbs. A cloak falls from the shoulders behind and lies round all of it
            const ground = lap.y.add(0.012), middle = place(pelvis, vec3(0.0, HIP_Y, 0.0)).toVar(), limbs = [0, 1].flatMap((k) => {
              const hip = place(pelvis, vec3(SIDES[k] * HIP_X, HIP_Y, 0.0)).toVar(), knee = place(bone(LIMB.thigh[k]), vec3(SIDES[k] * HIP_X, 0.5, 0.0)).toVar(), foot = place(bone(LIMB.shin[k]), vec3(SIDES[k] * HIP_X, 0.1, 0.0)).toVar();
              return [{ a: hip, b: knee, ra: 0.088, rb: 0.07 }, { a: knee, b: foot, ra: 0.066, rb: 0.052 }];
            });
            const most = (a, b, k) => { const h = max(float(k).sub(abs(a.sub(b))), 0.0).div(k); return max(a, b).add(h.mul(h).mul(k * 0.25)); };
            const cover = (at) => limbs.reduce((high, { a, b, ra, rb }) => {
              const way = b.xz.sub(a.xz), u = clamp(dot(at.sub(a.xz), way).div(max(dot(way, way), 1e-4)), 0.0, 1.0).toVar(), off = length(at.sub(mix(a.xz, b.xz, u)));
              const tent = mix(a.y, b.y, u).add(mix(float(ra), float(rb), u).add(0.02).sub(sqrt(off.mul(off).div(s.mul(s)).add(0.0144)).sub(0.12).mul(3.0)).mul(s));
              return most(high, tent, 0.07).toVar();
            }, ground.add(0.004));
            // How far out the hem lies: beyond the knees, the feet and the seat, round
            const reach = [limbs[0].b, limbs[2].b, limbs[1].b, limbs[3].b].reduce((far, p) => most(far, dot(p.xz.sub(middle.xz), dirP.xz).div(s), 0.09).toVar(), float(0.105));
            const long = smoothstep(0.0, 0.52, float(ROBE_TOP).sub(hem)).toVar(), goes = smoothstep(0.02, 1.0, t).mul(0.45).add(t.mul(0.55)).mul(long).toVar();
            const line = middle.xz.add(dirP.xz.mul(reach.add(0.15).add(fold.mul(0.034)).add(sin(angle.mul(2.0).add(phase)).mul(0.02)).mul(s)));
            const at = mix(top.xz, line, goes).toVar(), lies = goes.mul(goes).toVar(), down = smoothstep(0.7, 0.97, goes).oneMinus().toVar(), high = mix(ground.add(0.004), cover(at), down).toVar(); // (wherever a knee stands, the hem lies)
            const slant = (by) => cover(at.add(by)).sub(cover(at.sub(by))).div(0.024), wall = vec2(slant(vec2(0.012, 0.0)), slant(vec2(0.0, 0.012))).mul(down.mul(0.7).add(0.3)).toVar();
            const spread = t.mul(fold.mul(0.02).add(0.13)).mul(mix(1.0, 0.85, inner));
            const heap = ground.add(cloak.mul(mix(0.016, 0.006, inner))).add(float(1.0).sub(t).mul(0.05)).add(fold.mul(0.007));
            const back = vec3(top.x.add(dirP.x.mul(spread)), max(top.y.sub(t.mul(0.6)), heap), top.z.add(dirP.z.mul(spread)));
            const below = smoothstep(0.0, 0.16, t);
            outP.assign(mix(top, mix(vec3(at.x, max(high.add(fold.mul(lies.mul(0.011).add(goes.mul(goes.oneMinus()).mul(0.045))).mul(s)), ground), at.y), back, cloak), below));
            foldAt.assign(fold.mul(smoothstep(0.1, 0.6, goes)).mul(0.75));
            facing.assign(normalize(mix(topN, normalize(mix(vec3(wall.x.negate(), 0.75, wall.y.negate()), vec3(dirP.x, t.mul(1.2), dirP.z), cloak)), below)));
            outN.assign(normalize(facing.sub(cross(vec3(0.0, 1.0, 0.0), dirP).mul(turn).mul(mix(lies.mul(0.09).add(goes.mul(goes.oneMinus()).mul(0.13)), 0.05, cloak)))));
          }).Else(() => {
            // Each leg at this height: the middle of the thigh or the shin, and the ring half way to square with it
            const shinShare = smoothstep(0.63, 0.37, y).toVar(), below0 = max(float(0.5).sub(y), 0.0).toVar();
            const leg = (k) => {
              const thigh = bone(LIMB.thigh[k]), shin = bone(LIMB.shin[k]), c = vec3(SIDES[k] * HIP_X, y, 0.004);
              const upL = normalize(mix(qrot(thigh[0], up1), qrot(shin[0], up1), shinShare)).toVar();
              // (all but square with it when it is folded up, sitting or squatting)
              const folded = max(float(0.6).sub(dot(upL, upP)), 0.0).mul(4.0).add(1.0);
              // Below the knee the cloth hangs from whatever holds it out: on the side the knee is ahead of the foot it falls straight down
              // from the knee, on the other it lies on the calf, and between them it spans
              const on = mix(place(thigh, c), place(shin, c), shinShare).toVar();
              // A long skirt spans from the hip straight to its hem: only where the leg stands out of that line does it bulge, and on the other side it does not follow the knee in
              const hip = place(thigh, vec3(SIDES[k] * HIP_X, HIP_Y, 0.004)).toVar(), end = place(shin, vec3(SIDES[k] * HIP_X, hem, 0.004)).toVar(), u = float(HIP_Y).sub(y).div(max(float(HIP_Y).sub(hem), 0.1)).toVar();
              const aside = on.sub(mix(hip, end, u)).toVar(), wideOff = length(aside.xz).toVar(), taut = smoothstep(0.42, 0.24, hem).mul(smoothstep(0.0, 0.2, u)).mul(smoothstep(0.55, 0.8, qrot(thigh[0], up1).y)).toVar();
              on.subAssign(aside.mul(taut).mul(smoothstep(0.75, -0.1, dot(dirP.xz, aside.xz).div(max(wideOff, 1e-3))).mul(0.7).add(0.3)));
              const knee = place(shin, vec3(SIDES[k] * HIP_X, 0.5, 0.004));
              const free = knee.sub(vec3(0.0, below0.mul(s), 0.0)).sub(on).toVar(), far = length(free.xz).toVar();
              const lean = normalize(mix(upL, normalize(hip.sub(end)), taut)).toVar(), hangs = smoothstep(-0.35, 0.6, dot(dirP.xz, free.xz).div(max(far, 1e-4))).mul(smoothstep(0.0, 0.07, far)).mul(smoothstep(0.0, 0.1, below0)).mul(mix(0.88, 0.45, wetHem)).mul(taut.mul(-0.5).add(1.0)).toVar();
              return {
                c: on.add(free.mul(hangs)).toVar(), end, taut, out: far,
                dir: normalize(mix(mix(qrot(thigh[0], dir), qrot(shin[0], dir), shinShare).mul(folded), dirP, hangs).add(dirP)).toVar(), up: normalize(mix(lean, upP, hangs)).toVar(),
                rise: qrot(thigh[0], up1).y, below: below0
              };
            };
            const L = leg(0), R = leg(1), apart = L.c.sub(R.c).toVar(), gap = max(length(apart), 1e-4).toVar();
            const left = clamp(dot(L.dir.add(R.dir), apart).div(gap).mul(0.5).add(0.5), 0.0, 1.0).toVar();
            const tight = mix(0.062, 0.098, smoothstep(0.48, 0.95, y));
            const round = mix(girth.mul(1.04), mix(mix(robe.y, min(robe.y, look.cloakWidth.mul(0.9)), look.flag('cloaked')), look.cloakWidth, cloak), smoothstep(-0.02, 0.82, t));
            // (what it needs to reach round a bent leg it has less to spare; wet it clings)
            const slack = max(round.sub(gap.add(max(L.out, R.out).mul(0.7)).div(s).mul(2.0)).div(Math.PI * 2).sub(tight), 0.0).mul(wetHem.mul(-0.72).add(1.0)).toVar();
            // (a long skirt is no balloon: from the hips it widens evenly to its hem, and stands out no further on the way)
            const wideHem = mix(mix(robe.y, min(robe.y, look.cloakWidth.mul(0.9)), look.flag('cloaked')), look.cloakWidth, cloak), spare = max(wideHem.sub(length(L.end.sub(R.end)).div(s).mul(2.0)).div(Math.PI * 2).sub(0.062), 0.0);
            slack.assign(mix(slack, min(slack, spare.mul(t).add(0.022)), L.taut.mul(smoothstep(0.02, 0.3, t))));
            const d = normalize(mix(R.dir, L.dir, left)).toVar();
            // (the wind, and the walk, lay it against the legs on one side and fill it on the other)
            const drawn = vec3(robe.z, 0.0, robe.w), pull = length(drawn).toVar(), lee = dot(d, drawn).div(pull.add(1e-4)).mul(min(pull.mul(10.0), 1.0)).mul(t).toVar();
            slack.mulAssign(float(1.0).sub(smoothstep(-0.1, -0.9, lee).mul(0.7)).add(smoothstep(0.2, 1.0, lee).mul(0.35)));
            const bent = smoothstep(0.25, 0.75, float(1.0).sub(L.rise.add(R.rise).mul(0.5))).toVar();
            slack.mulAssign(bent.mul(smoothstep(0.0, 0.16, max(L.below, R.below))).mul(-0.62).add(1.0)); // (from the knees of who sits it falls close to the shins)
            const depth = min(slack.mul(0.5).add(0.004), mix(look.flag('cloaked').mul(-0.021).add(0.037), 0.034, cloak)).mul(smoothstep(0.0, 0.36, t)).toVar();
            // (drawn tight by a long step it still hangs a little wider than the legs)
            const wide = abs(dir.x).mul(max(float(0.045).sub(slack), 0.0)).mul(smoothstep(0.1, 0.7, t)).mul(wetHem.oneMinus());
            const over = cloak.mul(mix(0.04, 0.028, inner));
            const legs = mix(R.c, L.c, left).add(d.mul(tight.add(slack).add(wide).add(over).add(fold.mul(depth)).mul(s))).toVar();
            // Between the knees of who sits or squats it sags into the lap
            legs.y.subAssign(left.mul(float(1.0).sub(left)).mul(gap).mul(bent).mul(smoothstep(-0.6, 0.1, d.y)).mul(1.5));
            foldAt.assign(fold.mul(smoothstep(0.004, 0.018, depth)));
            // (no hem hangs level: it dips where a fold comes forward and on one side)
            legs.y.addAssign(fold.mul(-0.007).add(sin(angle.add(phase.mul(2.1))).mul(0.013)).mul(t).mul(t));
            // A robe to the ankles comes to lie on the feet and breaks there: it stands out over the instep and is pushed together above it
            const breaks = smoothstep(0.17, 0.1, hem).mul(cloak.oneMinus()).mul(bent.oneMinus()).mul(look.flag('cloaked').mul(-0.6).add(1.0)).mul(smoothstep(-0.2, 0.7, dir.z)).toVar(), low1 = smoothstep(0.84, 1.0, t);
            const bulge = exp(t.sub(0.9).div(0.045).mul(t.sub(0.9).div(0.045)).negate()).mul(fold.mul(0.4).add(0.7)).mul(0.016);
            legs.addAssign(d.mul(low1.mul(0.032).add(bulge).mul(breaks).mul(s)));
            legs.y.addAssign(breaks.mul(low1).mul(0.028).mul(s));
            const below = mix(smoothstep(0.99, 0.8, y), smoothstep(0.0, 0.3, t), cloak).toVar();
            outP.assign(mix(top, legs, below));
            // the hem trails behind the body, a cloak's further
            outP.addAssign(vec3(robe.z, 0.0, robe.w).mul(t.mul(t)).mul(below).mul(cloak.mul(0.5).add(1.0)).mul(wetHem.mul(-0.6).add(1.0)));
            // (it leans with the thighs only gradually, or the light would break where it leaves the torso)
            const up = normalize(mix(upP, mix(R.up, L.up, left), smoothstep(1.0, 0.55, y))).toVar();
            // (each ring is an oval, longer the way the legs are apart: it faces less that way than its points lie)
            const axis = apart.div(gap), long = gap.mul(0.5);
            const away = d.sub(axis.mul(dot(d, axis)).mul(long.div(long.add(tight.add(slack).mul(s)))));
            facing.assign(normalize(mix(topN, normalize(away), below)));
            outN.assign(normalize(facing.sub(up.mul(dot(facing, up))).sub(cross(up, facing).mul(turn).mul(depth).mul(5.6))));
          });
        });
        outN.mulAssign(mix(1.0, -1.0, inner));
      }).Else(() => {
        outP.assign(pose.element(base.add(1)).xyz);
      });
    });
    // (what only casts the shadows stays under the surface of the finer figure, or the light would break along its edges)
    // (its lips further still: they threw a step with a corner on the finer ones)
    if (shade) outP.subAssign(outN.mul(smoothstep(PART.HEAD + 0.5, PART.HEAD + 1.5, skin.w).mul(0.012).add(0.004).add(P.HEAD.mul(smoothstep(0.045, 0.06, pos.z)).mul(smoothstep(1.6, 1.58, pos.y)).mul(0.01))));
    normalLocal.assign(outN);
    // (the result has to read outN, if only for a test that never passes: three.js takes a variable read by nothing but
    // the assignment to normalLocal for dead code, drops what the branches assign to it and lights the bind pose)
    return select(outN.x.greaterThan(2.0), vec3(0.0), outP);
  })();

  // How high in the bind pose a point of cloth hangs, whatever its length (a sleeve: how far down the arm)
  const height = select(yes(P.ROBE), mix(float(ROBE_TOP), robe.x, extraAttr.z),
    select(yes(P.CLOAK), select(extraAttr.z.greaterThan(0.001), mix(float(1.0), look.cloakHem, extraAttr.z), posAttr.y),
    select(yes(P.SLEEVE), extraAttr.z.mul(mix(look.sleeve, 0.4, look.flag('cloaked'))), posAttr.y)));
  // Where each part takes its folds from the texture, and how deep they are (0: bare skin). Down the body they run on from the
  // shirt into the robe; they wind round sleeves and turbans
  const vCloth = varying(vertexStage(Fn(() => {
    const round = max(extraAttr.w, 0.0), y = height.div(CLOTH.down);
    const at = vec2(round, y).toVar(), deep = float(0.9).toVar();
    If(yes(P.SLEEVE.add(P.ARM)), () => {
      const down = select(yes(P.ARM), extraAttr.z, height), side = sign(select(yes(P.SLEEVE), extraAttr.x, posAttr.x)); // (a sleeve's points are only directions)
      at.assign(vec2(round.add(side.mul(0.21)), down.mul(0.85).add(sin(round.mul(Math.PI * 2)).mul(0.03)).add(side.mul(0.3))));
      deep.mulAssign(max(P.SLEEVE, look.flag('cloaked')));
    }).ElseIf(yes(P.TURBAN), () => {
      // (whole tiles round it, here and for sleeves, or the light would jump where the ring closes)
      at.assign(vec2(posAttr.y.mul(2.6).add(sin(round.mul(Math.PI * 2).add(0.9)).mul(0.11)), round));
      deep.assign(1.15);
    }).ElseIf(yes(P.SCARF.add(P.TAIL)), () => {
      // (hanging it falls in pleats; wound round the head and the neck they run round with it)
      const wound = look.is.head(HEADWEAR.WOUND).mul(P.SCARF);
      at.assign(mix(vec2(round, y.mul(0.9)), vec2(posAttr.y.mul(1.7).add(sin(round.mul(Math.PI * 2)).mul(0.06)), round.mul(2.0)), wound).add(0.37));
      deep.assign(mix(1.05, 0.42, look.is.head(HEADWEAR.HUNG).mul(P.SCARF)));
    }).ElseIf(yes(P.SHAYLA), () => {
      at.assign(vec2(round.mul(0.9), extraAttr.z.mul(0.42)).add(0.21));
      deep.assign(mix(0.55, 0.95, smoothstep(0.62, 0.8, extraAttr.z)));
    }).ElseIf(yes(P.CLOAK), () => {
      at.assign(vec2(round.mul(1.1), y.mul(0.8)).add(vec2(0.13, 0.41)));
      deep.assign(0.8);
    }).ElseIf(yes(P.BODY), () => {
      deep.assign(smoothstep(1.5, 1.47, posAttr.y).mul(float(1.0).sub(look.is.top(TOP.BARE))));
    }).ElseIf(partId.lessThan(PART.HAIR + 0.5).or(partId.greaterThan(PART.EYE - 0.5)), () => {
      deep.assign(P.LEG.mul(step(0.01, look.legHem)).mul(0.8));
    }).ElseIf(yes(max(P.CAP, P.AGAL)), () => { deep.assign(0.0); });
    // (the face lies flat round the head on a tile of its own: without a line up to forty-five, then deeper from year to year)
    const onFace = P.HEAD.add(P.EYE).add(P.STRAND);
    return mix(vec3(at.add(vec2(look.fold.mul(5.3), look.fold.mul(8.9))), deep),
      vec3(atan(posAttr.x, posAttr.z.add(0.012)).mul(0.1 / SKIN.size).add(0.5), posAttr.y.sub(SKIN.y).div(SKIN.size), P.HEAD.mul(smoothstep(OLD, 1.0, face.age).mul(mix(0.42, 0.3, look.flag('soft'))).add(0.3))), onFace);
  })()), 'vPersonCloth');
  const vFace = varying(P.HEAD.add(P.EYE).add(P.STRAND).mul(step(OLD, face.age).add(1.0)), 'vPersonFace');
  const cloth = texture(clothTexture(), vCloth.xy).depth(int(vFace.add(0.5))).toVar();

  // Soft contact shading where the body closes in on itself and one cloth lies under another: worked out per vertex from the
  // bind pose, it occludes the light of the sky and the ground, and a little of the sun
  const contactShade = (() => {
    const q = posAttr, side = sign(q.x), gx = extraAttr.x.mul(side);
    const under = float(1.0).sub(look.flag('cloaked').mul(smoothstep(0.03, 0.12, abs(q.x))).mul(0.45)); // the shirt under a cloak
    const waist = max(look.flag('belt'), look.flag('wizar'));
    const torso = float(1.0)
      .sub(smoothstep(0.115, 0.165, abs(q.x)).mul(smoothstep(1.43, 1.33, q.y)).mul(smoothstep(1.1, 1.26, q.y)).mul(0.45))
      .sub(smoothstep(1.51, 1.56, q.y).mul(smoothstep(-0.02, 0.03, q.z)).mul(0.5))
      .sub(smoothstep(0.93, 0.85, q.y).mul(0.3)).sub(smoothstep(0.045, 0.0, abs(q.y.sub(1.075))).mul(waist).mul(0.22)).mul(under);
    const leg = float(1.0).sub(smoothstep(0.01, -0.035, gx).mul(smoothstep(0.4, 0.9, q.y)).mul(0.5))
      .sub(smoothstep(robe.x.sub(0.22), robe.x.add(0.05), q.y).mul(step(0.02, robe.x)).mul(0.55));
    const foot = smoothstep(0.0, 0.03, q.y).mul(0.5).add(0.5);
    const arm = float(1.0).sub(smoothstep(0.012, -0.03, gx).mul(smoothstep(0.35, 0.03, extraAttr.z)).mul(0.5))
      .sub(smoothstep(0.03, -0.02, extraAttr.z.sub(look.sleeve)).mul(float(1.0).sub(look.is.top(TOP.BARE))).mul(0.35));
    const front = smoothstep(0.045, 0.07, q.z);
    const covered = max(look.scarfed, look.is.head(HEADWEAR.TURBAN));
    const ex = abs(q.x).sub(EYE.x), ey = q.y.sub(EYE.y);
    const head = float(1.0)
      .sub(smoothstep(1.0, 0.25, length(vec2(ex.add(0.003).div(0.023), ey.sub(0.006).div(0.0135)))).mul(front).mul(detail ? 0.22 : 0.4)) // the sockets (near by they are modelled deep enough)
      .sub(smoothstep(0.02, 0.0, length(vec2(q.x.mul(0.62), q.y.sub(1.5785)))).mul(front).mul(detail ? 0.26 : 0.42).mul(look.flag('soft').mul(-0.55).add(1.0))) // under the nose
      .sub(smoothstep(0.02, 0.0, length(vec2(q.x.mul(0.6), q.y.sub(1.5445)))).mul(front).mul(0.22)) // and under the lip
      .sub(smoothstep(1.531, 1.512, q.y).mul(0.5))
      .sub(exp(q.z.add(0.019).div(0.012).mul(q.z.add(0.019).div(0.012)).add(q.y.sub(1.611).div(0.024).mul(q.y.sub(1.611).div(0.024))).negate()).mul(smoothstep(0.055, 0.066, abs(q.x))).mul(step(extraAttr.w, 0.9)).mul(0.6)) // behind the ear
      .sub(smoothstep(1.65, 1.685, q.y).mul(covered).mul(0.4))
      .sub(smoothstep(0.056, 0.076, abs(q.x)).mul(look.scarfed).mul(0.45))
      .sub(smoothstep(0.1, 0.5, extraAttr.w).mul(smoothstep(0.95, 0.7, extraAttr.w)).mul(0.6));
    const eye = float(1.0).sub(smoothstep(-0.001, 0.0062, ey).mul(0.62)).sub(smoothstep(0.008, 0.0128, abs(ex)).mul(0.4)).sub(smoothstep(0.3, 0.6, extraAttr.w).mul(0.25)); // in the shade of the lids
    const scarf = mix(0.6, 1.0, max(look.flag('woman'), smoothstep(0.03, 0.08, abs(q.x).add(max(q.z.negate(), 0.0)))))
      .mul(float(1.0).sub(smoothstep(0.03, 0.0, abs(q.y.sub(1.51))).mul(0.2)));
    const sleeve = mix(float(1.0).sub(smoothstep(0.1, 0.0, extraAttr.z).mul(0.2)), 0.34, skinAttr.z);
    const robeS = float(1.0).sub(extraAttr.z.mul(0.12)).sub(smoothstep(0.09, 0.0, extraAttr.z).mul(waist).mul(0.3))
      .mul(float(1.0).sub(look.flag('cloaked').mul(smoothstep(0.25, 0.6, float(1.0).sub(max(extraAttr.y, 0.0)))).mul(0.5)));
    return P.BODY.mul(torso).add(P.LEG.mul(leg)).add(P.FOOT.mul(foot)).add(P.ARM.mul(arm)).add(P.HAND).add(P.HEAD.mul(head)).add(P.EYE.mul(eye)).add(P.STRAND.mul(0.92)).add(P.SHAYLA.mul(mix(1.0, 0.3, inside)).mul(float(1.0).sub(smoothstep(0.018, 0.0, abs(q.y.sub(1.492))).mul(0.3))))
      .add(P.HAIR.mul(0.85)).add(P.CAP).add(P.SCARF.mul(scarf))
      .add(P.TURBAN).add(P.TAIL).add(P.AGAL.mul(0.95)).add(P.SLEEVE.mul(sleeve)).add(P.ROBE.mul(robeS)).add(P.CLOAK.mul(mix(1.0, 0.4, inside)));
  })();

  // With the sun low behind somebody the last points of an outline would face it, and draw a hard bright thread round face, hands and clothes:
  // where a surface turns away from the eye it is lit a little more as if it faced it. (Most on a phone, which draws neither shadows nor smooth edges)
  const softEdge = (n) => Fn(() => { const N = n.toVar(), away = float(1.0).sub(clamp(dot(N, positionViewDirection), 0.0, 1.0)); return normalize(N.add(positionViewDirection.mul(away.mul(away).mul(lean ? 0.75 : 0.4)))); })();
  // What the sunlit ground throws back up, as surfaces.js adds it to the walls
  const glow = (col) => col.mul(color(0xffdcae)).mul(skyUniforms.uBounce).mul(0.22).mul(float(1.0).sub(max(normalWorldGeometry.y, 0.0)));

  if (!detail) {
    const vFar = varying(vertexStage(Fn(() => {
      // One of the person's colours per vertex, picked packed and unpacked once
      const q = posAttr, { is, flag } = look;
      const bare = is.top(TOP.BARE);
      const neck = select(q.y.greaterThan(1.495), look.skin, select(yes(bare), look.skin, look.top));
      const hairline = hairlineNode(normalize(vec2(q.x, q.z.add(0.01))).y);
      const jaw = mix(1.577, 1.604, smoothstep(0.028, 0.066, abs(q.x)));
      const hairy = max(step(hairline, q.y).mul(float(1.0).sub(look.scarfed)), step(q.y, jaw).mul(step(-0.03, q.z)).mul(is.beard(BEARD.FULL)));
      const sleeveCol = select(yes(flag('cloaked')), look.cloak, look.top);
      const packed = select(partId.lessThan(0.5), neck,
        select(partId.lessThan(1.5), select(look.legHem.greaterThan(0.01), look.top, look.skin),
          select(partId.lessThan(2.5), look.skin, select(partId.lessThan(3.5), select(yes(flag('cloaked')), look.top, look.skin),
            select(partId.lessThan(4.5), look.skin, select(partId.lessThan(5.5), select(yes(hairy), look.hair, look.skin),
              select(partId.lessThan(6.5), look.hair, select(partId.lessThan(10.5), look.scarf,
                select(partId.lessThan(12.5), sleeveCol, select(partId.lessThan(13.5), look.robe, select(partId.lessThan(14.5), look.cloak, look.scarf)))))))))));
      const col = unpackColor(packed).toVar();
      // Chequers, checks and stripes blend into the cloth from here
      col.assign(mix(col, unpackColor(look.second), P.SCARF.add(P.TAIL).mul(flag('chequered')).mul(float(1.0).sub(is.head(HEADWEAR.TURBAN)))
        .mul(mix(0.53, 0.26, is.head(HEADWEAR.HUNG)))));
      col.assign(mix(col, col.mul(0.7), P.ROBE.mul(is.cloth(PATTERN.CHECKED))));
      col.assign(mix(col, col.mul(vec3(0.86, 0.82, 0.8)), P.BODY.add(P.ROBE).add(P.SLEEVE.mul(float(1.0).sub(flag('cloaked'))))
        .mul(is.cloth(PATTERN.STRIPED)).mul(float(1.0).sub(bare))));
      col.assign(mix(col, mix(color(0x15120f), color(0xb7a98c), flag('paleAgal')), P.AGAL));
      col.assign(mix(col, unpackColor(look.accent), P.BODY.add(P.ROBE).mul(flag('belt')).mul(smoothstep(0.035, 0.02, abs(height.sub(1.045))))));
      // (eyes, brows, nose and mouth are only shades here)
      return vec4(col.mul(mix(contactShade.mul(0.5).add(0.5), contactShade.mul(1.1).sub(0.1).max(0.1), P.HEAD)), mix(float(0.9), 0.6, step(vCloth.z, 0.01)));
    })()), 'vPersonFar');
    const tone = mix(float(1.0), cloth.z.mul(0.92).add(0.3), min(vCloth.z, 1.0)).mul(clamp(foldAt.mul(0.24).add(0.96), 0.62, 1.1)).toVar();
    mat.colorNode = Fn(() => {
      flesh.assign(step(vCloth.z, 0.01));
      comesThrough.assign(vFar.xyz.mul(mix(vec3(0.17, 0.06, 0.03), vec3(0.3, 0.26, 0.2), min(vCloth.z, 1.0))));
      return vFar.xyz.mul(tone);
    })();
    lightThrough(mat);
    mat.roughnessNode = vFar.w;
    mat.emissiveNode = glow(vFar.xyz.mul(tone));
    mat.normalNode = softEdge(normalView);
    return mat;
  }

  // Varyings are what a crowd of skinned characters pays for most (every vertex writes them, every fragment reads them), so
  // only the bind-pose position (+ contact shading), the way out, how far down and round the part, the height the cloth hangs
  // at, and the part with the instance (flat) are passed: the fragment stage reads the person's looks itself.
  const vWho = varying(who.add(int(partId).mul(4096)), 'vPersonWho');
  const vLocal = varying(vertexStage(vec4(posAttr, contactShade)), 'vPersonLocal');
  const vExtra = varying(vertexStage(vec4(extraAttr.xyz, height)), 'vPersonExtra');
  const vRound = varying(extraAttr.w, 'vPersonRound');
  const fLook = personLook(pose, vWho.bitAnd(4095).mul(STRIDE));
  const part = float(vWho.shiftRight(12)).toVar();
  const q = vLocal.xyz, occlusion = vLocal.w, along = vExtra.z, hang = vExtra.w;
  const fPart = (id) => step(abs(part.sub(id)), 0.25);
  const fFace = (i) => pose.element(vWho.bitAnd(4095).mul(STRIDE).add(FACE + i)), fLive = faceNodes(fFace); // (read where it is asked for)
  const open1 = step(part, 0.5).mul(step(float(1.489).sub(smoothstep(0.02, 0.06, q.z).mul(0.012)), q.y)); // (above the collar)
  const fSkin = clamp(open1.add(fPart(PART.FOOT)).add(fPart(PART.HAND)).add(fPart(PART.HEAD)).add(step(vCloth.z, 0.02).mul(step(part, PART.ARM + 0.5))), 0.0, 1.0);

  // (arms and what is on the head count as at their own height)
  const soaked = wetTo(fLive.wet, select(part.greaterThan(PART.LEG + 1.5).and(part.lessThan(PART.HAND + 0.5)).or(fPart(PART.SLEEVE).greaterThan(0.5)), float(1.05), select(part.lessThan(1.5).or(part.greaterThan(PART.ROBE - 0.5).and(part.lessThan(PART.CLOAK + 0.5))), hang, q.y))).toVar();
  const albedo = Fn(() => {
    // The branches depend on the part and the outfit, the same for every fragment of a stretch of cloth or skin, so one that
    // is not taken costs next to nothing
    const { is, flag } = fLook;
    const fwY = max(fwidth(q.y), 0.0004).toVar(), px = max(fwidth(vCloth.x), fwidth(vCloth.y)).toVar();
    const fine = smoothstep(0.004, 0.0015, fwY).toVar(); // 1 within arm's reach .. 0 from a few metres
    const skin = unpackColor(fLook.skin).toVar(), out = vec3(skin).toVar();
    const woven = float(0.0).toVar(); // how much of this is cloth
    const front = smoothstep(0.02, 0.06, q.z).toVar();
    const covered = flag('soft').mul(is.head(HEADWEAR.HUNG)).toVar(); // a woman's or a girl's cloth is drawn across the throat

    // The cloth of a shirt, a coat or a wizar: plain, checked or striped. x: 0..1 round it, y: metres down it
    const patterned = (col, x, y, turns) => {
      If(yes(is.cloth(PATTERN.CHECKED)), () => {
        const a = wave(x.mul(turns)), b = wave(y.mul(17.0)), sharp = max(px.mul(26.0), 0.03);
        const bars = smoothstep(float(0.62).sub(sharp), float(0.62).add(sharp), a)
          .add(smoothstep(float(0.62).sub(sharp), float(0.62).add(sharp), b)).mul(0.5);
        const thin = smoothstep(0.93, 0.98, float(1.0).sub(a)).add(smoothstep(0.93, 0.98, float(1.0).sub(b))).mul(0.3).mul(fine);
        col.assign(col.mul(mix(vec3(1.0), vec3(0.42, 0.4, 0.43), bars.add(thin))));
      }).ElseIf(yes(is.cloth(PATTERN.STRIPED)), () => {
        const at = x.mul(turns.mul(2.2)).toVar(), seen = smoothstep(0.75, 0.3, fwidth(at));
        col.assign(col.mul(mix(vec3(0.86, 0.82, 0.8), mix(vec3(1.03), vec3(0.6, 0.43, 0.38), smoothstep(0.62, 0.8, wave(at))), seen)));
      });
    };

    If(part.lessThan(0.5), () => {
      If(yes(is.top(TOP.BARE)), () => {
        // A bare chest, and the hollow of the breastbone and the navel
        const nipple = smoothstep(0.012, 0.008, length(vec2(abs(q.x).sub(0.088), q.y.sub(1.342)))).mul(front);
        const navel = smoothstep(0.009, 0.004, length(vec2(q.x, q.y.sub(1.075).mul(0.7)))).mul(front);
        const x = abs(q.x).toVar();
        const middle = smoothstep(0.016, 0.0, x).mul(smoothstep(1.06, 1.14, q.y)).mul(smoothstep(1.46, 1.36, q.y)).mul(0.08);
        const line = (y, wide, dark) => smoothstep(wide, 0.0, abs(q.y.sub(y))).mul(front).mul(dark);
        const breast = line(x.sub(0.075).mul(x.sub(0.075)).mul(6.0).add(1.3), 0.03, 0.2).mul(smoothstep(0.0, 0.03, x));
        const collarbone = line(float(1.452).add(x.mul(0.09)), 0.012, 0.16).mul(smoothstep(0.012, 0.03, x));
        const ribs = line(float(1.225).sub(x.mul(0.55)), 0.022, 0.12).mul(smoothstep(0.03, 0.06, x));
        out.assign(skin.mul(float(1.0).sub(nipple.mul(0.28)).sub(navel.mul(0.45)).sub(middle).sub(breast).sub(collarbone).sub(ribs)));
      }).Else(() => {
        const col = unpackColor(fLook.top).toVar();
        If(yes(is.top(TOP.COAT)), () => patterned(col, vRound, q.y, float(30.0)));
        // The neck: a round opening with a slit down the breast, or the crossed edges of a coat
        const collar = float(1.489).sub(front.mul(0.012)).toVar();
        const slit = smoothstep(0.0, 0.0025, q.y.sub(1.375).mul(0.13).sub(abs(q.x.sub(0.004)))).mul(front).mul(flag('slit'))
          .mul(is.top(TOP.SHIRT));
        const seam = smoothstep(0.004, 0.0015, abs(abs(q.x.sub(0.004)).sub(max(q.y.sub(1.37), 0.0).mul(0.13).add(0.004))))
          .mul(step(1.36, q.y)).mul(front).mul(is.top(TOP.SHIRT)).mul(0.3);
        const lap = q.x.add(q.y.sub(1.2).mul(0.36)).toVar(); // the left side of a coat over the right
        const coat = is.top(TOP.COAT).mul(front);
        const vee = smoothstep(0.0, 0.003, min(lap.sub(0.035), q.y.sub(1.3).mul(0.36).sub(q.x))).mul(coat);
        const edge = smoothstep(0.006, 0.002, abs(lap.sub(0.03))).mul(coat).mul(step(1.05, q.y));
        const band = smoothstep(0.004, 0.0015, abs(q.y.sub(collar).add(0.01))).mul(0.25);
        col.mulAssign(float(1.0).sub(seam).sub(band).sub(edge.mul(0.4)));
        col.assign(mix(col, color(0xcfc1a2).mul(0.85), vee));
        // A cloth wound round the waist, its folds running round
        const beltAt = q.y.sub(q.x.mul(0.05));
        const belt = smoothstep(0.004, -0.002, abs(beltAt.sub(1.05)).sub(0.03)).mul(flag('belt')).toVar();
        const winds = wave(beltAt.mul(38.0).add(sin(vRound.mul(19.0)).mul(0.2)).add(vRound.mul(3.0))).mul(0.4).add(0.72);
        col.assign(mix(col, unpackColor(fLook.accent).mul(winds), belt));
        // Gold thread round the neck and down the breast of a woman's dress
        If(yes(flag('worked')), () => {
          const x = abs(q.x).toVar(), stitch = wave(q.y.mul(62.0)).mul(wave(q.x.mul(62.0).add(0.25))), seen = fine.mul(0.55).add(0.2);
          const panel = smoothstep(0.05, 0.047, x).mul(smoothstep(1.2, 1.206, q.y)).mul(front), lines = smoothstep(0.006, 0.003, abs(x.sub(0.041))).mul(panel);
          const ring = smoothstep(0.016, 0.013, collar.sub(q.y)).mul(0.8);
          col.assign(mix(col, color(GOLD), max(max(lines, ring), panel.mul(smoothstep(0.35, 0.62, stitch).mul(seen).add(0.12)))));
        });
        const bare = max(smoothstep(-0.0015, 0.0015, q.y.sub(collar)), slit).toVar();
        out.assign(mix(col, mix(skin, unpackColor(fLook.scarf).mul(0.45), covered).mul(mix(1.0, 0.72, slit.mul(smoothstep(1.478, 1.462, q.y)))), bare));
        woven.assign(float(1.0).sub(bare));
      });
    }).ElseIf(part.lessThan(1.5), () => {
      // Legs: bare, or in wide cotton
      const knee = smoothstep(0.035, 0.0, abs(q.y.sub(0.5))).mul(smoothstep(0.0, 0.04, vExtra.y));
      const shinBone = smoothstep(0.01, 0.0, abs(vExtra.x)).mul(step(0.0, vExtra.y)).mul(smoothstep(0.12, 0.2, q.y))
        .mul(smoothstep(0.46, 0.4, q.y));
      const covered = smoothstep(-0.002, 0.002, q.y.sub(fLook.legHem)).mul(step(0.01, fLook.legHem)).toVar();
      const dust = smoothstep(0.36, 0.06, q.y).mul(cloth.w.mul(0.5).add(0.25)); // of the street
      out.assign(mix(mix(skin.mul(float(1.0).sub(knee.mul(0.12)).add(shinBone.mul(0.08))), color(0xa58d6c), dust), unpackColor(fLook.top),
        covered));
      woven.assign(covered);
    }).ElseIf(part.lessThan(2.5), () => {
      // Bare feet, dusty, the toes apart; or on some a sandal: a sole, a strap over the instep and one between the toes
      const x = abs(q.x).sub(HIP_X).mul(sign(q.x)), toes = smoothstep(0.137, 0.15, q.z);
      const apart = smoothstep(0.32, 0.06, wave(x.div(0.0185).add(0.5))).mul(toes).mul(step(abs(x), 0.04));
      const nail = smoothstep(0.35, 0.2, wave(x.div(0.0185))).mul(smoothstep(0.168, 0.172, q.z)).mul(smoothstep(0.186, 0.182, q.z))
        .mul(step(0.012, q.y));
      const foot = mix(skin.mul(cloth.w.mul(0.4).add(0.72)), color(0xa58d6c), smoothstep(0.36, 0.0, q.y).mul(cloth.w.mul(0.5).add(0.25)).add(smoothstep(0.03, 0.0, q.y).mul(0.25)))
        .mul(float(1.0).sub(apart.mul(0.5)).add(nail.mul(0.22))).toVar();
      If(yes(flag('sandals')), () => {
        const strap = max(smoothstep(0.014, 0.011, abs(q.z.sub(0.062))),
          smoothstep(0.006, 0.004, abs(x.sub(0.012))).mul(step(0.06, q.z)).mul(step(q.z, 0.15)));
        foot.assign(mix(foot, color(LEATHER), max(strap.mul(step(0.02, q.y)), smoothstep(0.016, 0.012, q.y))));
      });
      // (long narrow trousers are European: under them socks, or boots, no bare feet)
      foot.assign(mix(foot, unpackColor(fLook.top).mul(0.4), step(0.03, fLook.legHem).mul(step(fLook.legHem, 0.05))));
      out.assign(foot);
    }).ElseIf(part.lessThan(3.5), () => {
      // Arms: bare, or in the shirt where a cloak has the sleeve
      const covered = max(flag('cloaked').mul(smoothstep(0.5, 0.495, along)),
        step(along, fLook.sleeve.sub(0.05)).mul(float(1.0).sub(is.top(TOP.BARE)))).toVar();
      const elbow = smoothstep(0.035, 0.0, abs(along.sub(0.3))).mul(smoothstep(0.0, -0.02, vExtra.y));
      out.assign(mix(skin.mul(float(1.0).sub(elbow.mul(0.14))), unpackColor(fLook.top), covered));
      out.assign(mix(out, unpackColor(fLook.cloak), flag('cloaked').mul(step(along, 0.3))));
      woven.assign(covered);
    }).ElseIf(part.lessThan(4.5), () => {
      // Hands: the palm paler, rosier towards the tips, the joints of the fingers darker on their backs, the nails
      const palm = smoothstep(-0.1, 0.65, vExtra.x).toVar(), back = palm.oneMinus(), t = along.sub(0.5).mul(2.0).toVar();
      const joint = smoothstep(0.075, 0.0, min(abs(t.sub(0.45)), abs(t.sub(0.76)))).mul(step(0.0, t)), nail = smoothstep(0.85, 0.88, t).mul(smoothstep(0.985, 0.96, t)).mul(smoothstep(-0.35, -0.7, vExtra.x));
      out.assign(mix(skin, color(0xbb8f72), palm.mul(0.5)).mul(mix(vec3(1.0), vec3(1.04, 0.93, 0.9), smoothstep(0.5, 1.0, along).mul(0.6))).mul(float(1.0).sub(joint.mul(back.mul(0.12).add(0.08)))));
      out.assign(mix(out, color(0xc09a83), nail.mul(0.4)));
    }).ElseIf(part.lessThan(5.5), () => {
      out.assign(paintFace(skin));
    }).ElseIf(part.lessThan(6.5), () => {
      // Close-cropped hair, thinning towards its edge
      const curl = cloth.w.mul(0.5).add(wave(q.x.mul(170.0)).mul(wave(q.y.mul(150.0).add(q.z.mul(110.0)))).mul(fine)).mul(0.5);
      const lock = atan(q.x, q.z.add(0.02)).mul(33.0).add(q.y.mul(46.0)).toVar(), thin = smoothstep(0.72, 1.0, along.add(wave(lock).mul(wave(lock.mul(0.37).add(0.3)).mul(0.7).add(0.3)).sub(0.3).mul(smoothstep(0.45, 0.2, fwidth(lock))).mul(0.3)));
      out.assign(mix(unpackColor(fLook.hair).mul(curl.add(0.75)), skin.mul(1.08), thin.mul(mix(0.05, 0.3, smoothstep(0.45, 0.75, normalize(vec2(q.x, q.z.add(0.01))).y)))));
    }).ElseIf(part.lessThan(7.5), () => {
      // Caps: a skullcap quilted in rings and ribs, or a stiff one with its band
      const ribs = wave(atan(q.x, q.z.add(0.0125)).mul(26 / (2 * Math.PI))).mul(wave(q.y.mul(110.0))).mul(fine);
      const rim = smoothstep(0.003, 0.0, abs(q.y.sub(1.7))).mul(0.3);
      out.assign(unpackColor(fLook.scarf).mul(float(1.0).sub(ribs.mul(0.22)).sub(rim)));
      woven.assign(0.4);
    }).ElseIf(part.lessThan(PART.TAIL + 0.5), () => {
      // Headcloths: plain, or the fine two-coloured chequers of the photograph with a striped border; and turbans, whose cloth
      // runs round the head in slanting bands
      const col = unpackColor(fLook.scarf).toVar(), turban = is.head(HEADWEAR.TURBAN).toVar(), end = fPart(PART.TAIL);
      If(yes(flag('chequered').mul(float(1.0).sub(turban))), () => {
        // (knots of a few millimetres in a net, drawn askew by the folds; from a few steps away only their mean is left)
        const x = vRound.mul(mix(104.0, 23.0, end)).add(cloth.x.sub(0.5).mul(4.0)), y = q.y.mul(165.0).add(cloth.x.sub(0.5).mul(5.0)).add(cloth.w.mul(3.0)), seen = smoothstep(0.0034, 0.0012, fwY);
        const net = min(wave(x), wave(y)), knot = max(wave(x), wave(y));
        const mark = max(smoothstep(0.62, 0.8, knot).mul(0.85), smoothstep(0.35, 0.55, net)).toVar();
        const large = smoothstep(0.2, 0.0, min(wave(x.mul(0.125)), wave(y.mul(0.125)))).mul(seen.mul(0.05).add(0.03));
        const border = smoothstep(0.02, 0.0, abs(along.sub(0.955)).sub(0.012)).mul(0.5);
        col.assign(mix(col, unpackColor(fLook.second), max(mix(cloth.w.mul(0.3).add(0.46), mark.mul(0.82), seen).add(large), border)));
      });
      If(yes(is.head(HEADWEAR.HUNG).mul(float(1.0).sub(end))), () => {
        // Hanging it shows its pattern: white, checked in lines two or three centimetres apart that hold together over a few metres; each is
        // drawn as wide as a pixel at least and as much paler, so that nothing flickers. Along the hem two stripes and a pale fringe
        const s = vRound.mul(Math.PI * 2), about = s.sub(sin(s.sub(FRONT)).mul(HUNG_WARP)).div(Math.PI * 2), down = q.y.sub(length(q.xz)).mul(37.0);
        const line = (x, wide) => { const w = max(fwidth(x), 0.02), half = max(w, wide); return smoothstep(half.add(w), half.sub(w).max(0.0), abs(fract(x).sub(0.5))).mul(float(wide).div(half)); };
        const x = about.mul(30.0).toVar(), across = line(x, 0.13), along2 = line(down, 0.15), dot2 = line(x.add(0.5), 0.12).mul(line(down.add(0.5), 0.12));
        const check = max(across, along2).mul(0.74).add(across.mul(along2).mul(0.2)).add(dot2.mul(0.85)).mul(flag('chequered'));
        const hem = line(along.mul(15.0).add(0.78), 0.09).mul(step(0.92, along)).add(line(along.mul(15.0).add(0.98), 0.05).mul(step(0.92, along))).mul(0.75);
        const threads = smoothstep(0.984, 0.99, along).mul(smoothstep(0.35, 0.65, wave(about.mul(150.0)))).mul(0.4);
        col.assign(mix(unpackColor(fLook.scarf), unpackColor(fLook.second), max(check, hem)).mul(float(1.0).sub(threads)));
        col.assign(mix(col, unpackColor(fLook.second), covered.mul(front).mul(smoothstep(0.0045, 0.003, abs(q.y.sub(1.6905)))).mul(0.75))); // (the hem over the brow)
      });
      const bands = wave(q.y.mul(31.0).add(vRound.mul(4.0)).add(cloth.w.mul(0.8))).toVar();
      col.mulAssign(float(1.0).sub(smoothstep(0.3, 0.0, bands).mul(0.1).mul(fPart(PART.TURBAN))));
      out.assign(col);
      woven.assign(1.0);
    }).ElseIf(part.lessThan(PART.AGAL + 0.5), () => {
      // Wool wound over a core, hairy in the light; a lobed one is tied off between its lobes
      const wound = wave(along.mul(190.0).add(vRound.mul(2.0))).mul(fine).mul(0.35);
      const tied = smoothstep(0.35, 0.05, abs(sin(along.mul(Math.PI * 9.0)))).mul(is.agal(AGAL.LOBED)).mul(0.5);
      out.assign(mix(color(0x15120f), color(0xb7a98c), flag('paleAgal')).mul(float(1.1).sub(wound)).mul(float(1.0).sub(tied)));
      woven.assign(0.5);
    }).ElseIf(part.lessThan(PART.SLEEVE + 0.5), () => {
      // Sleeves, their end hemmed or rolled up in a thick band
      const ofCloak = flag('cloaked').toVar(), col = unpackColor(select(yes(ofCloak), fLook.cloak, fLook.top)).toVar();
      If(yes(is.top(TOP.COAT).mul(float(1.0).sub(ofCloak))), () => { patterned(col, vRound, hang, float(9.0)); });
      const short = step(fLook.sleeve, 0.415).mul(float(1.0).sub(ofCloak));
      const roll = smoothstep(0.045, 0.04, hang.sub(fLook.sleeve).negate()).mul(short);
      const rolls = wave(fLook.sleeve.sub(hang).mul(46.0)).mul(0.3).add(0.8);
      const edge = smoothstep(0.018, 0.014, float(1.0).sub(along)).mul(0.22);
      col.mulAssign(mix(float(1.0).sub(edge), rolls, roll));
      const down = float(1.0).sub(along).mul(fLook.sleeve), worked = flag('worked').mul(float(1.0).sub(ofCloak));
      col.assign(mix(col, color(GOLD).mul(wave(vRound.mul(34.0)).mul(0.5).add(0.85)), worked.mul(max(smoothstep(0.02, 0.016, down), smoothstep(0.004, 0.002, abs(down.sub(0.033)))))));
      out.assign(col);
      woven.assign(1.0);
    }).ElseIf(part.lessThan(PART.ROBE + 0.5), () => {
      // The skirts of a shirt, or the wizar: a cloth wrapped round and tucked in, its free edge running down the front
      const col = unpackColor(fLook.robe).toVar(), wizar = flag('wizar').toVar();
      patterned(col, vRound, hang, mix(float(30.0), 13.0, wizar));
      const angle = atan(vExtra.x, vExtra.y).toVar();
      const edge = smoothstep(0.05, 0.015, abs(angle.add(0.32).sub(along.mul(0.25)))).mul(max(wizar, is.top(TOP.COAT)));
      const hem = smoothstep(0.012, 0.009, abs(hang.sub(pose.element(vWho.bitAnd(4095).mul(STRIDE).add(ROBE)).x).sub(0.014))).mul(0.14);
      const tuck = smoothstep(0.045, 0.03, float(ROBE_TOP).sub(hang)).mul(wizar);
      const winds = wave(hang.mul(48.0).add(vRound.mul(2.0))).mul(0.4).add(0.7);
      col.mulAssign(float(1.0).sub(edge.mul(0.3)).sub(hem).mul(mix(float(1.0), winds, tuck)));
      const belt = smoothstep(0.004, -0.002, abs(hang.sub(1.05)).sub(0.03)).mul(flag('belt'));
      col.assign(mix(col, unpackColor(fLook.accent).mul(winds), belt));
      col.assign(mix(col, color(GOLD), flag('worked').mul(smoothstep(0.985, 0.988, along)).mul(0.7)));
      out.assign(col);
      woven.assign(1.0);
    }).ElseIf(part.greaterThan(PART.SHAYLA - 0.5), () => {
      // A woman's headcloth, thin and dark; that of a girl is edged with gold thread round the face and down the breast
      const col = unpackColor(fLook.scarf).toVar(), edge = min(vRound, float(1.0).sub(vRound)).toVar(), hem = max(smoothstep(0.978, 0.984, along), smoothstep(0.007, 0.004, abs(along.sub(0.955))));
      const wide = mix(0.03, 0.013, smoothstep(0.66, 0.7, along)), gold = smoothstep(wide, wide.mul(0.75), edge).mul(step(-0.0001, vRound)).mul(smoothstep(0.2, 0.212, along)).mul(flag('girl')).toVar();
      col.mulAssign(float(1.0).sub(smoothstep(0.02, 0.0, edge).mul(step(-0.0001, vRound)).mul(0.2)).mul(cloth.z.sub(0.75).mul(1.6).add(1.25).clamp(0.6, 2.0))); // (light lies on the folds of thin cloth, even of black)
      col.assign(mix(col, color(GOLD).mul(wave(along.mul(150.0)).mul(fine).mul(0.4).add(0.42)), max(gold.mul(0.7), hem.mul(0.4).mul(flag('worked')))));
      out.assign(col);
      woven.assign(1.0);
    }).ElseIf(part.greaterThan(PART.STRAND - 0.5), () => {
      // A hair: darker at its root, each a little lighter or darker than the next
      const lash = step(KIND.BROW - 0.25, floor(vRound)).mul(step(floor(vRound), KIND.LASH + 0.25)); // (the brows of an old man turn grey last)
      const kind = floor(vRound), tip = fract(vRound).mul(2.0).toVar(), grown = mix(mix(unpackColor(fLook.hair), beardHair(), step(kind, KIND.MOUSTACHE + 0.25)), min(unpackColor(fLook.hair), vec3(0.03, 0.022, 0.017)), lash.mul(0.8)).mul(tip.mul(0.5).add(0.7));
      // (so fine that what is behind it shows through, the more the nearer its tip: the skin at the brows, the beard itself in a beard)
      const brow = step(abs(kind.sub(KIND.BROW)), 0.25), beard = step(kind, KIND.MOUSTACHE + 0.25);
      out.assign(mix(grown, unpackColor(fLook.skin).mul(0.85), brow.mul(tip.mul(0.5).add(0.3)).add(beard.mul(tip.mul(0.22).add(0.06)))));
    }).ElseIf(part.greaterThan(PART.EYE - 0.5), () => {
      out.assign(mix(eyeColour(q, fLive.gazeYaw, fLive.gazePitch, flag('soft'), smoothstep(0.0008, 0.00045, fwY)).colour, vec3(0.62, 0.54, 0.41), step(0.3, vRound)));
    }).Else(() => {
      // Cloaks: loose wool, a man's worked along the edges and round the neck in gold and scarlet thread
      const col = unpackColor(fLook.cloak).toVar(), outside = step(-0.0001, vRound).toVar();
      const rim = min(min(vRound, float(1.0).sub(vRound)).mul(1.5),
        step(0.5, along).add(smoothstep(1.512, 1.46, q.y).mul(0.06)).add(step(q.y, 1.44))).toVar();
      const gold = smoothstep(0.017, 0.014, rim).mul(outside).mul(float(1.0).sub(flag('woman')));
      const thread = wave(hang.mul(160.0)).mul(fine).mul(0.5).add(0.7);
      col.assign(mix(col, color(GOLD).mul(thread), gold));
      const seam = smoothstep(0.02, 0.0, rim).mul(outside).mul(flag('woman')).mul(0.3);
      out.assign(col.mul(float(1.0).sub(seam)));
      woven.assign(1.0);
    });

    // Folds and creases darken the cloth, stains and the dust of the street settle on it towards the hem
    const wear = fLook.wear;
    const tone = mix(float(1.0), cloth.z.mul(0.92).add(0.31), min(vCloth.z, 1.0))
      .mul(mix(float(1.0), cloth.w.mul(0.9).add(0.55), wear.mul(0.6))).mul(clamp(foldAt.mul(0.24).add(0.96), 0.62, 1.1)).toVar();
    // (it is gathered where a belt or the wizar ties it)
    const tied = max(flag('belt'), flag('wizar')).mul(max(fPart(PART.BODY), fPart(PART.ROBE))).mul(smoothstep(0.2, 0.02, abs(hang.sub(1.045))));
    tone.mulAssign(float(1.0).sub(tied.mul(smoothstep(0.45, 0.0, wave(vRound.mul(31.0).add(sin(vRound.mul(13.0).add(fLook.fold.mul(9.0))).mul(0.9)).add(cloth.w.mul(1.2))))).mul(0.24)));
    const soiled = smoothstep(0.42, 0.75, cloth.w).mul(wear).mul(mix(0.4, 0.12, fPart(PART.SCARF)))
      .add(smoothstep(0.75, 0.12, hang).mul(step(PART.SLEEVE + 0.5, part)).mul(wear).mul(0.4));
    out.assign(mix(out.mul(mix(mix(vec3(0.84, 0.8, 0.79), vec3(1.0, 0.94, 0.91), cloth.w), vec3(1.0), fPart(PART.HEAD).add(step(PART.HAND + 1.5, part)).min(1.0))), mix(out, out.mul(color(0xb08a5c)).mul(1.5), soiled).mul(tone), woven));
    // Cloth catches light at grazing angles (fibres standing off the surface)
    const grazing = float(1.0).sub(clamp(dot(normalView, positionViewDirection), 0.0, 1.0));
    out.mulAssign(grazing.mul(grazing).mul(grazing).mul(0.25).mul(woven).mul(soaked.oneMinus()).add(1.0));
    out.mulAssign(mix(vec3(1.0), mix(vec3(0.86), vec3(0.5, 0.49, 0.48), woven), soaked)); // (wet cloth is dark)
    // (light scattered under the skin comes back out redder than its surface: a little, so that the sky does not leave it grey)
    return out.mul(mix(vec3(1.0, 0.99, 0.975), vec3(1.0), woven)).mul(occlusion.mul(0.45).add(0.55));
  })().toVar();

  // The hair of a beard, grey at the chin first and at the temples last (an old man's is grey already)
  function beardHair() {
    const hair = unpackColor(fLook.hair), grey = vec3(0.4, 0.37, 0.34), chin = smoothstep(0.045, 0.008, abs(q.x)).mul(smoothstep(1.558, 1.538, q.y)).mul(0.65);
    return mix(hair, max(hair, grey), smoothstep(0.5, 0.8, fLive.age).mul(chin.add(0.16)));
  }

  // The skin of a face, its lips, the shadow of a beard under the hairs, and what lies inside lids and mouth
  function paintFace(skin) {
    const { is, flag } = fLook, hair = unpackColor(fLook.hair).toVar(), bearded = beardHair().toVar();
    const hairline = hairlineNode(normalize(vec2(q.x, q.z.add(0.01))).y), soft = flag('soft').toVar();
    const cropped = cloth.w.sub(0.5).mul(1.1).add(cloth.z.sub(0.75).mul(1.4)).add(0.45).clamp(0.0, 1.0).toVar(); // (no two places alike)
    // (the strands of a beard go where they are finer than the points of the screen)
    const strandAt = atan(q.x, q.z.add(0.02).max(0.001)).mul(33.0).add(q.y.mul(46.0)).add(cropped.mul(4.0)).toVar(), shown = smoothstep(0.45, 0.2, fwidth(strandAt)).toVar();
    const lock = atan(q.x, q.z.add(0.02)).mul(33.0).add(q.y.mul(46.0)).toVar();
    // (it thins out over a finger's breadth: nobody's hair ends in a line)
    const hairy = smoothstep(hairline.sub(0.017), hairline.add(0.011), q.y.add(cropped.sub(0.4).mul(0.009)).add(wave(lock).mul(wave(lock.mul(0.37).add(0.3)).mul(0.7).add(0.3)).sub(0.3).mul(shown).mul(0.01))).mul(float(1.0).sub(fLook.scarfed)).toVar();
    // (a small child has little hair yet: thin and soft, the skin shows through)
    const babe = smoothstep(0.55, 1.0, fLive.age.negate()).toVar(), front1 = normalize(vec2(q.x, q.z.add(0.01))).y;
    // (it lies from a whorl at the crown down to all sides, dense up there and hardly any over the temples)
    const wisp = atan(q.x.sub(0.008), q.z.add(0.04)).mul(230 / (2 * Math.PI)).add(q.y.mul(40.0)).add(cropped.mul(3.0)).toVar(), wisps = mix(float(0.5), wave(wisp).mul(0.6).add(wave(wisp.mul(2.0)).mul(0.4)), smoothstep(0.8, 0.25, fwidth(wisp))).toVar();
    const down = smoothstep(-0.018, 0.04, q.y.sub(smoothstep(-0.1, 1.1, front1).mul(0.08).add(1.6)).add(wisps.sub(0.5).mul(0.012))).mul(mix(0.68, 1.0, smoothstep(1.66, 1.735, q.y.sub(q.z.mul(0.3))))).mul(wisps.mul(0.5).add(0.68)).min(0.96).mul(float(1.0).sub(fLook.scarfed));
    hairy.assign(mix(hairy, down, babe));
    const col = skin.mul(1.08).toVar(), u = abs(q.x).toVar(), blood = cloth.w.sub(0.5).toVar();
    // Blood under light skin reddens it, sun and its lack show on dark skin as lighter and darker; the brow stays paler under a cloth
    const light = smoothstep(0.03, 0.3, skin.y).toVar(), rosy = soft.mul(0.5).add(1.0);
    col.mulAssign(mix(vec3(1.0), mix(vec3(0.97, 0.92, 0.9), vec3(1.05, 0.8, 0.74), light), clamp(blood.mul(1.7).mul(rosy), 0.0, 1.0)));
    col.mulAssign(mix(vec3(1.0), vec3(0.88, 0.83, 0.81), clamp(blood.mul(-2.4), 0.0, 1.0)));
    col.mulAssign(cloth.z.sub(0.75).mul(vCloth.z).add(1.0));
    const ear = step(0.95, vRound).toVar();
    If(ear.lessThan(0.5), () => {
      const lips = lipMask(q).toVar(), front = smoothstep(0.045, 0.07, q.z).toVar();
      // The shadow of a beard, in one piece from the chin up the jaw to the sideburns, thinner towards its edge and with gaps
      const ragged = cropped.sub(0.4).mul(0.012).add(cloth.z.sub(0.75).mul(0.006)), jawLine = mix(1.569, 1.6015, smoothstep(0.03, 0.068, u)).add(ragged);
      const back = smoothstep(-0.034, -0.008, q.z.add(q.y.sub(1.56).mul(0.25)).add(ragged));
      const sideburn = smoothstep(-0.002, 0.009, q.z).mul(smoothstep(0.036, 0.018, q.z.add(ragged))).mul(smoothstep(1.66, 1.61, q.y)).mul(smoothstep(0.05, 0.06, u)).mul(0.85);
      const jaw = max(smoothstep(jawLine.add(0.008), jawLine.sub(0.014), q.y).mul(back), sideburn).mul(lips.oneMinus()).mul(is.beard(BEARD.MOUSTACHE).oneMinus());
      const lipY = q.y.add(u.mul(u).mul(9.0)).add(ragged.mul(0.5)), moustache = smoothstep(1.565, 1.5695, lipY).mul(smoothstep(1.5815, 1.5755, lipY)).mul(smoothstep(0.036, 0.028, u)).mul(front).mul(lips.oneMinus());
      const strands = mix(float(0.5), wave(strandAt), shown).toVar();
      const amount = max(jaw, moustache).mul(mix(strands.mul(0.16).add(0.8), mix(0.14, 0.36, cropped), is.beard(BEARD.STUBBLE))).mul(is.beard(BEARD.NONE).oneMinus()).toVar();
      col.assign(mix(col, bearded.mul(strands.mul(0.7).add(0.55)), amount));
      col.assign(mix(col, col.mul(mix(vec3(0.79, 0.69, 0.67), vec3(0.82, 0.67, 0.64), light)).mul(soft.mul(vec3(0.2, -0.05, -0.06)).add(1.0)), lips.mul(0.8)));
      col.mulAssign(float(1.0).sub(smoothstep(0.0012, 0.0002, abs(q.y.sub(1.5605).sub(u.mul(u)))).mul(smoothstep(0.027, 0.022, u)).mul(front).mul(0.5)));
      col.mulAssign(float(1.0).sub(smoothstep(0.0042, 0.0018, length(vec2(u.sub(mix(0.0063, 0.0068, soft)).mul(0.95), q.y.sub(mix(1.5822, 1.5888, soft))))).mul(smoothstep(0.086, 0.09, q.z)).mul(mix(0.8, 0.5, soft)))); // the nostrils
      const cx = u.sub(0.0252).div(0.0042), cy = q.y.sub(1.5608).div(0.003);
      col.mulAssign(float(1.0).sub(exp(cx.mul(cx).add(cy.mul(cy)).negate()).mul(front).mul(0.34))); // the corners of the mouth
      // The edges of the lids, darkened in men by the sun, in women with kohl; the wet inside of them
      const ex = u.sub(EYE.x), near = smoothstep(0.62, 1.0, max(vExtra.x, vExtra.y)).mul(front);
      col.mulAssign(float(1.0).sub(near.mul(lean ? mix(0.55, 0.8, soft) : mix(0.42, 0.68, soft))));
      const bx = ex.add(0.0005).div(0.0205), browY = float(1.6434).add(bx.add(1.0).mul(0.5).mul(2.2).sin().mul(0.0062)).sub(bx.add(1.0).mul(0.5).pow(2.0).mul(0.0068));
      const brow = smoothstep(mix(0.0066, 0.0038, soft), 0.0006, abs(q.y.sub(browY))).mul(smoothstep(1.08, 0.72, abs(bx))).mul(front).mul(babe.mul(-0.72).add(1.0));
      col.assign(mix(col, min(hair, vec3(0.03, 0.022, 0.017)), brow.mul(lean ? mix(0.95, 0.85, soft) : mix(0.8, 0.66, soft)).mul(cropped.mul(0.5).add(0.7)).min(1.0)));
      const wet = smoothstep(0.03, 0.28, vRound).mul(front), mouth = smoothstep(0.32, 0.55, vRound).toVar();
      col.assign(mix(col, skin.mul(vec3(0.92, 0.66, 0.6)), wet.mul(0.5)));
      col.assign(mix(col, vec3(0.055, 0.012, 0.01), mouth));
    }).Else(() => { // ears, with more blood in them
      col.assign(skin.mul(1.08).mul(mix(vec3(0.97, 0.91, 0.89), vec3(1.04, 0.85, 0.8), light)));
      hairy.assign(0.0);
    });
    return mix(col, hair.mul(mix(cropped.mul(0.5).add(0.72), wisps.mul(0.9).add(0.5), babe)), hairy);
  }

  mat.colorNode = Fn(() => {
    steady.assign(0.75); // (under water the net of light plays only faintly on people)
    // Through one thickness of cotton (a hem, a sleeve, the headcloth) comes most, through wool next to nothing; skin glows red
    const thin = fPart(PART.ROBE).mul(smoothstep(0.15, 0.75, along)).mul(0.36).add(fPart(PART.SLEEVE).mul(0.26)).add(fPart(PART.SCARF).mul(smoothstep(1.6, 1.4, q.y)).mul(0.34))
      .add(fPart(PART.TAIL).mul(0.4)).add(fPart(PART.SHAYLA).mul(0.2)).add(fPart(PART.CLOAK).mul(0.12)).add(0.05);
    // (an ear with the sun behind it glows as cloth does)
    const ear = fPart(PART.HEAD).mul(step(0.95, vRound)).toVar(), hairs = fPart(PART.STRAND).add(fPart(PART.EYE));
    flesh.assign(fSkin.mul(ear.oneMinus()));
    comesThrough.assign(albedo.mul(mix(vec3(0.95, 0.82, 0.62).mul(thin).mul(cloth.z.mul(cloth.z).mul(1.5).add(0.1)), mix(vec3(0.13, 0.052, 0.028), vec3(0.1, 0.034, 0.018), ear), fSkin)).mul(hairs.oneMinus()));
    return albedo;
  })();
  lightThrough(mat);
  mat.emissiveNode = glow(albedo);
  mat.aoNode = occlusion;
  // (feet and shins are dry and dusty, a face and hands shine a little)
  // (the forehead, the nose and the lips more than the cheeks; the eyes are wet)
  mat.roughnessNode = Fn(() => {
    const onHead = fPart(PART.HEAD), oily = smoothstep(0.032, 0.006, abs(q.x)).mul(smoothstep(0.05, 0.08, q.z)).mul(onHead);
    const skin = mix(float(0.6), 0.82, fPart(PART.FOOT).add(fPart(PART.LEG)))
      .sub(oily.mul(0.03)).add(onHead.mul(smoothstep(1.68, 1.7, q.y)).mul(0.2)).add(onHead.mul(cloth.z.sub(0.75).mul(-0.3).add(0.05))).sub(lipMask(q).mul(onHead).mul(0.13));
    const wet = onHead.mul(smoothstep(0.05, 0.3, vRound)).mul(step(vRound, 0.9));
    return mix(mix(mix(float(0.94).sub(fPart(PART.SHAYLA).mul(0.26)), mix(skin, 0.3, wet), fSkin), 0.85, fPart(PART.STRAND)), mix(float(0.09), 0.35, step(0.3, vRound)), fPart(PART.EYE)).mul(mix(float(1.0), mix(float(0.5), 0.6, fSkin), soaked)).clamp(0.05, 1.0);
  })();
  // The slopes of the folds turned into a normal: Mikkelsen's surface gradient from the screen's derivatives, as in shading.js,
  // but with the slope known, not differenced
  mat.normalNode = Fn(() => {
    const slope = cloth.xy.mul(2.0).sub(1.0).mul(mix(vec2(CLOTH.across, CLOTH.down), vec2(SKIN.size), step(0.5, vFace))).mul(vCloth.z).toVar();
    const uvX = vCloth.xy.dFdx(), uvY = vCloth.xy.dFdy(), dpdx = positionView.dFdx(), dpdy = positionView.dFdy();
    const r1 = dpdy.cross(normalView), r2 = normalView.cross(dpdx), det = dpdx.dot(r1);
    const grad = det.sign().mul(dot(slope, uvX).mul(r1).add(dot(slope, uvY).mul(r2)));
    return softEdge(det.abs().mul(normalView).sub(grad).normalize());
  })();
  return mat;
}

// ============================================================================
// 5. CROWD: ONE INSTANCED, SKINNED DRAW PER LEVEL OF DETAIL
// ============================================================================
class PersonCrowd {
  /**
   * maxCount: most people drawn at once; beyond farDistance (m) people use the far level of detail, and within frontDistance the first
   * `front` of them a finer head. Those are written from the end of the near ones' buffer, which their mesh reads backwards: the same material, no pipeline more
   */
  constructor(maxCount, { farDistance = 13, frontDistance = 3.5, front = 4, shadows = 60, lean = false } = {}) {
    Object.assign(this, { farDistance, frontDistance, updates: 0 });
    front = Math.min(front, maxCount);
    const level = (detail, shade = false) => {
      const room = maxCount + (detail ? front : 0), pose = attributeArray(room * STRIDE, 'vec4').toReadOnly();
      return { pose, detail, material: createPersonMaterial(pose, detail, shade, room - 1, lean), count: 0, max: maxCount };
    };
    // The last draws only the shadows of all of them, with the simple figure: layer 1 is seen by the sun's cameras alone (sky.js)
    const near = level(1);
    this.front = { ...near, detail: 2, max: front, last: maxCount + front - 1 };
    this.lods = [near, this.front, level(0), ...(shadows ? [level(0, true)] : [])];
    this.shadows = shadows ? this.lods[3] : null;
    this.shadeTo = shadows; // m from the eye to which people have one
    this.lods.forEach((l, i) => {
      const mesh = l.mesh = new THREE.Mesh(buildPersonGeometry(l.detail, lean), l.material);
      mesh.name = ['PeopleNear', 'PeopleInFront', 'PeopleFar', 'PeopleShadows'][i];
      mesh.count = 1; // one (folded away) person in the first pictures, so that the pipelines are built up front
      mesh.frustumCulled = false;
      mesh.castShadow = i === 3;
      mesh.receiveShadow = i !== 3;
      if (i === 3) mesh.layers.set(1);
      mesh.matrixAutoUpdate = false;
    });
    this.meshes = this.lods.map((l) => l.mesh);
  }

  begin() {
    for (const l of this.lods) l.count = 0;
  }

  /** seen: false for somebody outside the picture, whose shadow may still fall into it */
  add(rig, distance = 0, seen = true) {
    const { lods: [near, front, far], shadows } = this;
    const level = !seen ? null : distance > this.farDistance ? far : distance < this.frontDistance && front.count < front.max ? front : near;
    for (const l of [level, distance < this.shadeTo ? shadows : null]) {
      if (!l || l.count >= l.max) continue;
      l.pose.value.array.set(rig.pose, (l.last === undefined ? l.count : l.last - l.count) * STRIDE * 4);
      l.count++;
    }
  }

  end() {
    const warm = ++this.updates > 2, size = STRIDE * 4;
    for (const l of this.lods) {
      l.mesh.count = warm ? l.count : Math.max(1, l.count);
      l.mesh.visible = l.mesh.count > 0;
      const attr = l.pose.value;
      if (l !== this.front) attr.clearUpdateRanges();
      if (!l.count) continue;
      attr.addUpdateRange(l.last === undefined ? 0 : (l.last - l.count + 1) * size, l.count * size);
      attr.needsUpdate = true;
    }
  }
}

// ============================================================================
// 6. PERSON RIG: PLANTED FOOTSTEPS, TWO-BONE IK & A GAIT THAT FOLLOWS THE FEET
// ============================================================================
// Reference walk (% of the gait cycle from heel strike): the knee bends ~15-20 degrees taking the weight, straightens
// by mid-stance, bends ~40 degrees while the heel rises before toe-off at ~60% and peaks near 60 degrees early in the
// swing. The pelvis rides highest over the stance foot and lowest just after each heel strike, ~4 cm apart.
const GAIT = {
  dutyWalk: 0.6, // share of the gait cycle each foot spends on the ground (a walk always has a foot down)
  dutyRun: 0.35, // ...and jogging/running (both feet off the ground in flight)
  minCadence: 1.05, // gait cycles per second stepping on the spot or settling to rest
  startCadence: 0.74,
  turnRate: 3.4, // rad/s standing, turning on the spot...
  walkTurnRate: 7, // ...and walking (the body faces where it goes within a step)
  spread: 0.074, // each foot's distance from the line of travel
  toeOut: 0.08,
  heelStrike: -0.28, // foot pitch at heel strike (toes up) and toe-off (heel up)
  toeOffWalk: 0.72,
  toeOffRun: 0.98,
  heelRoll: 0.14, // share of the stance spent rolling onto the sole, and when the heel comes up
  heelOffWalk: 0.44,
  heelOffRun: 0.34,
  landLeadWalk: 0.36, // feet land this share of the stance's travel ahead of the hips
  landLeadRun: 0.35,
  bob: 0.025, // walking pelvis dip after each heel strike at a 0.72 m step (m, for a 1.75 m person)
  maxDrop: 0.12, // planted feet never pull the pelvis lower than this below standing height (the foot slips instead)
  armLag: 0.06, // s the arm swing trails the legs
  // Turning: quicker, shorter steps the sharper the turn; hurried steps when a planted foot is left out of reach;
  // feet stay on their own side of each other; a lean into the turn
  turnQuicken: 0.4,
  turnShorten: 0.45,
  footGap: 0.1, // closest the ankles pass side by side (m)
  maxBank: 0.1
};
// Standing: weight rests on one leg for a while (hips shifted over it and tilted up on its side, the other knee
// loose), then moves to the other or settles on both
const IDLE = { shift: 0.052, roll: 0.075, turn: 0.07, drop: 0.009, minHold: 2.8, maxHold: 8.5 };
const HEEL = new THREE.Vector3(0, -ANKLE_H, -0.07); // heel contact, from the ankle
const TOE_JOINT = new THREE.Vector3(0, 0.02 - ANKLE_H, 0.135);

const wrap = (a) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clampAbs = (x, m) => (x < -m ? -m : x > m ? m : x);
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (dt, tau) => 1 - Math.exp(-dt / tau); // share of the way a first-order lag covers in dt
let _easeDt = -1;
let _e03 = 0, _e045 = 0, _e07 = 0, _e10 = 0, _e12 = 0, _e15 = 0, _e22 = 0, _e35 = 0;
function syncEase(dt) {
  if (dt === _easeDt) return;
  _easeDt = dt;
  _e03 = ease(dt, 0.03);
  _e045 = ease(dt, 0.045);
  _e07 = ease(dt, GAIT.armLag);
  _e10 = ease(dt, 0.1);
  _e12 = ease(dt, 0.12);
  _e15 = ease(dt, 0.15);
  _e22 = ease(dt, 0.22);
  _e35 = ease(dt, 0.35);
}
const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
// Highest a hip at (hx, hz) can be with a leg of length `reach` down to the ankle at (ax, ay, az)
const reachTop = (ax, ay, az, hx, hz, reach) => {
  const dx = ax - hx;
  const dz = az - hz;
  return ay + Math.sqrt(Math.max(0, reach * reach - (dx * dx + dz * dz)));
};

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qPelvis = new THREE.Quaternion();
const _qChest = new THREE.Quaternion();
const _qUpper = new THREE.Quaternion();
const _qRoot = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pelvis = new THREE.Vector3();
const _chest = new THREE.Vector3();
const _root = new THREE.Vector3();
const _shoulder = new THREE.Vector3();
const _hip = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _target = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _front = new THREE.Vector3();
const _bx = new THREE.Vector3();
const _by = new THREE.Vector3();
const _bz = new THREE.Vector3();
const _ux = new THREE.Vector3();
const _m = new THREE.Matrix4();
const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const qX = (out, a) => out.setFromAxisAngle(AX, a);
const qY = (out, a) => out.setFromAxisAngle(AY, a);
const qZ = (out, a) => out.setFromAxisAngle(AZ, a);

function makeFoot(side) {
  return {
    side,
    swing: false,
    // planted: ground point under the ankle (foot flat), heading
    px: 0, py: 0, pz: 0, yaw: 0,
    // current ankle, foot pitch (+ heel up), toe bend (relative), heading while swinging, ground contact 0..1,
    // stance progress (0 at the ends, 1 at mid-stance)
    ax: 0, ay: 0, az: 0, pitch: 0, toe: 0, swingYaw: 0, contact: 1, stance: 0,
    // swing progress, lift-off state (world + body-relative rx/ry/rz), landing target and the ankle at touchdown
    w: 0, w0: 0, lx: 0, ly: 0, lz: 0, rx: 0, ry: 0, rz: 0, lyaw: 0, lpitch: 0, ltoe: 0, lground: 0,
    tx: 0, ty: 0, tz: 0, tyaw: 0, ex: 0, ey: 0, ez: 0
  };
}

// Ankle of a foot standing at ground point (px, py, pz) heading `yaw`, pitched by `pitch` about `pivot` (heel or toe
// joint, from the ankle) for a person of scale s
function ankleAt(px, py, pz, yaw, pitch, pivot, s, out) {
  const pyl = pivot.y * s;
  const pzl = pivot.z * s;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const forward = pzl - pyl * sp - pzl * cp;
  return out.set(px + Math.sin(yaw) * forward, py + pyl + ANKLE_H * s - pyl * cp + pzl * sp, pz + Math.cos(yaw) * forward);
}

// What busy hands do, [left, right]: where the palm is, [out, up, forward] in the bind pose, and the way the elbow points; an
// arm without an entry swings with the walk. The hands clasped behind the back, folded arms, a hand on the hip as the
// boatman in the photograph has it, a cloak held together, a load on the head
const HANDS = {
  hang: { at: [0.26, 0.815, 0.05] },
  behind: [{ at: [0.0, 1.0, -0.19], elbow: [1, 0, -0.5], grip: 0.6 }, { at: [0.03, 1.02, -0.205], elbow: [1, 0, -0.5], grip: 0.35 }],
  folded: [{ at: [-0.1, 1.215, 0.17], elbow: [0.75, -1, 0.1] }, { at: [-0.115, 1.255, 0.195], elbow: [0.75, -1, 0.1] }],
  hip: [{ at: [0.185, 1.03, 0.04], elbow: [1, 0.1, -0.45], grip: 0.5 }, null],
  belt: [{ at: [0.055, 1.05, 0.17], elbow: [1, -0.25, -0.35] }, { at: [0.045, 1.07, 0.185], elbow: [1, -0.25, -0.35] }],
  staff: [null, { at: [0.27, 1.12, 0.25], elbow: [0.6, -1, -0.5], grip: 0.9 }],
  hold: [{ at: [0.05, 1.2, 0.185], elbow: [1, -0.5, -0.2] }, null],
  head: [null, { at: [0.172, 1.868, 0.068], elbow: [0.9, -0.12, 0.75], grip: 0.1 }],
  heads: [{ at: [0.172, 1.868, 0.068], elbow: [0.9, -0.12, 0.75], grip: 0.12 }, { at: [0.172, 1.872, 0.06], elbow: [0.9, -0.12, 0.7], grip: 0.08 }],
  basket: [null, { at: [0.225, 1.87, 0.05], elbow: [1, -0.05, 0.4], grip: 0.15 }],
  baskets: [{ at: [0.225, 1.87, 0.05], elbow: [1, -0.05, 0.4], grip: 0.15 }, { at: [0.225, 1.875, 0.05], elbow: [1, -0.05, 0.4], grip: 0.1 }],
  bundle: [null, { at: [0.2, 1.87, 0.17], elbow: [1, 0.05, 0.4] }],
  bundles: [{ at: [0.24, 1.87, 0.17], elbow: [1, 0.05, 0.4] }, { at: [0.2, 1.87, 0.17], elbow: [1, 0.05, 0.4] }],
  raise: [{ at: [0.27, 1.84, 0.27], elbow: [1, -0.35, 0.1], grip: 0.05 }, { at: [0.26, 1.86, 0.25], elbow: [1, -0.35, 0.1], grip: 0.08 }],
  plead: [{ at: [0.09, 1.29, 0.31], elbow: [0.8, -1, -0.2] }, { at: [0.1, 1.31, 0.31], elbow: [0.8, -1, -0.2] }],
  shade: [null, { at: [0.045, 1.67, 0.17], elbow: [1, -0.1, 0.35], grip: 0.05 }],
  breast: [null, { at: [-0.05, 1.3, 0.14], elbow: [1, -0.4, 0] }]
};
const LOADED = new Set(['head', 'heads', 'basket', 'baskets', 'bundle', 'bundles']); // (who has something on the head keeps it still)
// Sitting and squatting: pelvis [over the seat, forward], how far the pelvis and the chest lean, ankles [out, up, forward, lying on
// its edge], the way the knees point, hands [out, up, forward] and elbows. Metres over the seat, the mat or the ground
const REST = {
  bench: {
    pelvis: [0.12, 0], tilt: -0.12, chest: 0.05, feet: [[0.11, 0, 0.44], [0.13, 0, 0.39]], knee: [0.25, 1, 0.8],
    hands: [[0.15, 0.185, 0.33], [0.15, 0.185, 0.31]], elbow: [0.7, -0.5, -0.6]
  },
  benchForward: {
    pelvis: [0.12, 0], tilt: 0.12, chest: 0.44, feet: [[0.15, 0, 0.42], [0.16, 0, 0.37]], knee: [0.4, 1, 0.8],
    hands: [[0.03, 0.2, 0.44], [0.0, 0.225, 0.46]], elbow: [0.8, -0.6, -0.1]
  },
  benchTucked: {
    pelvis: [0.12, 0], tilt: -0.1, chest: 0.1, feet: [[-0.08, 0.075, 0.27, true], [0.12, 0, 0.42]], knee: [0.8, 0.6, 0.8],
    hands: [[0.24, 0.22, 0.27], [0.13, 0.185, 0.3]], elbow: [0.8, -0.5, -0.5]
  },
  crossLegged: {
    pelvis: [0.115, -0.08], tilt: -0.06, chest: 0.12, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45],
    hands: [[0.23, 0.235, 0.24], [0.23, 0.235, 0.25]], elbow: [0.9, -0.5, -0.4]
  },
  crossLeggedLap: {
    pelvis: [0.115, -0.08], tilt: 0, chest: 0.2, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45],
    hands: [[0.03, 0.2, 0.24], [0.02, 0.22, 0.26]], elbow: [1, -0.4, -0.3]
  },
  squat: {
    pelvis: [0.215, -0.17], tilt: 0.34, chest: 0.5, feet: [[0.12, 0, 0.05], [0.125, 0, 0.02]], knee: [0.34, 1, 0.75],
    hands: [[0.03, 0.38, 0.43], [0.02, 0.4, 0.45]], elbow: [0.9, -0.35, 0]
  },
  squatReach: {
    pelvis: [0.215, -0.17], tilt: 0.4, chest: 0.6, feet: [[0.13, 0, 0.05], [0.13, 0, 0.0]], knee: [0.4, 1, 0.7],
    hands: [[0.17, 0.42, 0.36], [0.05, 0.17, 0.5]], elbow: [0.9, -0.3, 0]
  }
};

class PersonRig {
  /**
   * @param {object} o - who it is and what they wear, see dress()
   */
  constructor(o = {}) {
    this.pose = new Float32Array(STRIDE * 4);
    this.dress(o);
    this.placed = false;
    this.x = 0;
    this.z = 0;
    this.yaw = 0;
    this.vx = 0;
    this.vz = 0;
    this.tvx = 0; // velocity as footsteps plan with it: it follows the path round corners at once
    this.tvz = 0;
    this.speed = 0;
    this.gait = 0; // how much of the walking motion shows (0 standing .. 1 walking)
    this.run = 0;
    this.phase = 0; // gait cycle: the left heel strikes at 0, the right at 0.5
    this.pelvisY = 0;
    this.basePelvisY = 0;
    this.standY = 0; // pelvis height standing straight on the ground under the feet (eased)
    this.pelvisYaw = 0;
    this.pelvisRoll = 0;
    this.pelvisTilt = 0.035;
    this.sway = 0; // pelvis shift to the left of the line of travel
    this.spreadF = 0; // how far the left foot is ahead of the right (per metre of height)
    this.thighSplit = 0; // actual solved knee/ankle split driving contralateral arm & pelvis counter-rotation
    this.arm = 0; // smoothed contralateral arm drive
    this.yawRate = 0; // smoothed body turn rate (rad/s)
    this.back = 0; // backward motion blend (0 forward .. 1 backward)
    this.headTurn = 0; // the head leads into turns
    this.bank = 0; // lean into the turn (rad, + to the right)
    this.lean = 0; // standing weight: +1 on the left leg .. -1 on the right
    this.leanTarget = 0;
    this.leanCount = 0;
    this.time = this.seed * 7.3;
    this.leanAt = this.time + IDLE.minHold * prand(this.seed + 0.5);
    this.speaking = 0; // how much the hands of somebody talking move
    this.mood = null; // 'smile' | 'worry' | 'sing' | 'call' | 'talk', see feel()
    this.wet = 0; // 0..1, how far up the clothes are wet, as a share of the height
    this.grip = null; // [left, right], 0 the hand open .. 1 closed (null: as `manner`, `hold[i].grip` or a hand at rest has it)
    this.blinkAt = 1 + 3 * prand(this.seed, 71); // (s, when the eyes next close, and when they next look elsewhere)
    this.glanceAt = 0.5 + 2 * prand(this.seed, 72);
    this.eyeYaw = this.eyePitch = this.glanceYaw = this.glancePitch = this.wantYaw = this.wantPitch = 0;
    this.gazeYaw = this.gazePitch = this.heed = 0; // where the head turns besides, see look()
    this.filled = 0; // how far the shoulders have risen with the breath (m)
    this.headAt = new THREE.Vector3(); // the head's joint and rotation, for what is carried on it
    this.headQ = new THREE.Quaternion();
    this.feet = [makeFoot(1), makeFoot(-1)];
    this.trailX = this.trailZ = 0; // how far the hem of a robe hangs behind the body (m), and how fast that changes
    this.trailVx = this.trailVz = 0;
  }

  /**
   * Makes the rig somebody (else): only while nobody sees it, the body changes too.
   * @param {object} o - seed (what they look like), outfit (one of OUTFITS), scale (height / 1.75 m), girth (build, ~0.9-1.1),
   *   armSwing & stride (gait personality, ~1), stoop (how bent the back is, radians), manner (what the hands do, see HANDS), headScale (children: how much larger the head is than it would be),
   *   wears: what is cut otherwise than the outfit has it (fields of dressPerson()), face: the same for the face (FACE_KEYS, age: below 0
   *   for a child that has just learnt to walk), sunk: how deep the head sits between the shoulders (m),
   *   who: one of KNOWN by name, whatever the seed
   */
  dress({ seed = 0, outfit = 'townsman', scale = 1, girth = 1, armSwing = 1, stride = 1, stoop = 0, manner = 'hang', headScale = 1, wears = null, face = null, sunk = 0, who = null } = {}) {
    Object.assign(this, { seed, s: scale, girth, armSwing, stoop, manner, headScale, sunk, hold: null });
    const known = KNOWN[who] || knownAs(outfit, seed), look = Object.assign(dressPerson(seed, outfit), known?.wears, wears);
    face ??= known?.face;
    // a robe to the ankles keeps the steps shorter
    this.stride = look.robeHem < 0.22 ? stride * 0.9 : stride;
    this.pose.set(packPerson(look), LOOKS * 4);
    const { shape, age } = faceOf(look, (salt) => prand(seed, salt));
    if (face) FACE_KEYS.forEach((k, i) => { shape[i] = face[k] ?? shape[i]; });
    this.pose.set(shape, FACE * 4);
    this.pose[LIVE.age] = face?.age ?? age;
    this.soft = look.soft;
    this.pose.set([this.hem = look.robeHem, look.robeWidth, 0, 0], ROBE * 4);
    this.pose.set([look.loose, look.woman ? 1 : 0, girth, look.beard === BEARD.FULL ? look.beardLength : 0, 0], BUILD * 4);
    this.placed = false;
  }

  /** How far down the arm the sleeves reach (m) and how wide they end: they slide back when somebody stretches out their arms */
  cuffs(long, wide) {
    this.pose[LOOKS * 4 + 9] = long;
    this.pose[LOOKS * 4 + 10] = wide;
  }

  get legLength() {
    return (THIGH + SHIN) * this.s;
  }

  // Pelvis height standing straight over feet at ground height y
  standingHeight(y) {
    return y + ANKLE_H * this.s + this.legLength * 0.997 + (PELVIS_Y - HIP_Y) * this.s;
  }

  // Standing still at (x, z) facing yaw, feet side by side on the ground
  reset(x, z, yaw, ground) {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.vx = this.vz = this.tvx = this.tvz = this.speed = 0;
    this.trailX = this.trailZ = this.trailVx = this.trailVz = 0;
    this.gait = this.run = this.sway = 0;
    this.yawRate = this.back = 0;
    this.pelvisYaw = this.pelvisRoll = this.spreadF = this.thighSplit = this.arm = this.headTurn = this.bank = this.lean = 0;
    this.pelvisTilt = 0.025;
    this.phase = prand(this.seed, 75); // (nobody walks in step with the next one)
    this.pose[LAP * 4] = 0;
    for (const foot of this.feet) {
      this.restPoint(foot, x, z, yaw, _v);
      foot.px = _v.x;
      foot.pz = _v.z;
      foot.py = ground(_v.x, _v.z);
      foot.yaw = foot.swingYaw = yaw + foot.side * GAIT.toeOut;
      foot.swing = false;
      foot.w = foot.w0 = foot.pitch = foot.toe = foot.stance = 0;
      foot.contact = 1;
      this.plant(foot, 0, HEEL);
      foot.rx = foot.ax - x;
      foot.ry = foot.ay - foot.py;
      foot.rz = foot.az - z;
    }
    this.pelvisY = this.basePelvisY = this.standY = this.standingHeight((this.feet[0].py + this.feet[1].py) * 0.5);
    this.placed = true;
    this.solve();
  }

  restPoint(foot, x, z, yaw, out) {
    const d = foot.side * GAIT.spread * this.s;
    return out.set(x + Math.cos(yaw) * d, 0, z - Math.sin(yaw) * d);
  }

  // Ankle of the planted foot, pitched by `pitch` about `pivot`
  plant(foot, pitch, pivot) {
    ankleAt(foot.px, foot.py, foot.pz, foot.yaw, pitch, pivot, this.s, _v);
    foot.ax = _v.x;
    foot.ay = _v.y;
    foot.az = _v.z;
    foot.pitch = pitch;
  }

  /**
   * Walk the body to ground position (x, z), turning towards `heading`. `ground(x, z)` gives the walking surface's height
   * anywhere around.
   */
  update(dt, x, z, heading, ground) {
    const dx = x - this.x;
    const dz = z - this.z;
    if (!this.placed || dx * dx + dz * dz > 9) {
      this.reset(x, z, heading, ground);
      return;
    }
    dt = Math.min(Math.max(dt, 1e-4), 0.1);
    this.time += dt;

    syncEase(dt);
    // Body velocity (smoothed), heading and how much walking & running show; the body leans into turns
    const rvx = (x - this.x) / dt;
    const rvz = (z - this.z) / dt;
    this.vx += (rvx - this.vx) * _e10;
    this.vz += (rvz - this.vz) * _e10;
    this.tvx += (rvx - this.tvx) * _e03;
    this.tvz += (rvz - this.tvz) * _e03;
    this.x = x;
    this.z = z;
    const speed = (this.speed = Math.sqrt(this.vx * this.vx + this.vz * this.vz));
    const yawErr = wrap(heading - this.yaw);
    const yawStep = clampAbs(yawErr, lerp(GAIT.turnRate, GAIT.walkTurnRate, this.gait) * dt);
    this.yaw = wrap(this.yaw + yawStep);
    this.yawRate += ((yawStep / dt) - this.yawRate) * _e10;
    const headLead = 0.6 * wrap(heading - this.yaw) + 0.16 * this.yawRate;
    this.headTurn += (clampAbs(headLead, 0.75) - this.headTurn) * _e15;
    this.bank += (clampAbs(-0.55 * speed * this.yawRate / 9.81, GAIT.maxBank) - this.bank) * _e15;
    const fwdVel = this.vx * Math.sin(this.yaw) + this.vz * Math.cos(this.yaw);
    const backTarget = speed > 0.12 ? smooth(-0.08, -0.45, fwdVel / speed) : 0;
    this.back += (backTarget - this.back) * _e15;
    this.gait += (Math.min(1, speed / 0.9) - this.gait) * _e22;
    this.run += (smooth(2.0, 3.1, speed) - this.run) * _e22;
    this.updateLean();
    this.updateTrail(dt, rvx, rvz);

    this.updateGait(dt, x, z, heading, yawErr, ground);
    this.feel(dt);
    this.solve();
  }

  // Standing weight shifts from leg to leg every few seconds (deterministic per person)
  updateLean() {
    if (this.time >= this.leanAt) {
      const n = ++this.leanCount;
      const r = prand(this.seed * 3.71 + n * 1.13);
      const side = this.leanTarget ? -Math.sign(this.leanTarget) : r < 0.5 ? 1 : -1;
      this.leanTarget = r < 0.18 ? 0 : side * (0.55 + 0.45 * prand(this.seed * 5.3 + n * 2.71));
      this.leanAt = this.time + lerp(IDLE.minHold, IDLE.maxHold, prand(this.seed * 1.9 + n * 0.77));
    }
    this.lean += (this.leanTarget * (1 - this.gait) - this.lean) * _e35;
  }

  // How the robe hangs, for the shader: trailing behind, and stirred by the breeze off the land
  hangRobe(breeze = 1) {
    const o = ROBE * 4, t = this.time;
    // (a stronger breath of wind comes over a square now and then and reaches one after the other)
    const gust = Math.max(0, Math.sin((t - this.seed * 7.3) * 0.42 - (this.x + this.z) * 0.16)) ** 3;
    this.pose[o] = this.hem;
    this.pose[o + 2] = this.trailX + breeze * (0.012 + 0.032 * gust + 0.01 * Math.sin(t * 1.3 + this.x) + 0.006 * Math.sin(t * 3.7));
    this.pose[o + 3] = this.trailZ + breeze * (0.004 + 0.008 * Math.sin(t * 1.1 + this.z + 1));
  }

  // The hem of a robe swings like a pendulum hung from the hips: it is left behind when the body sets off, hangs back a
  // little in the wind of walking and swings on when it stops
  updateTrail(dt, vx, vz) {
    const h = Math.min(dt, 0.04);
    const max = 0.11 * this.s;
    this.trailVx += (-46 * this.trailX - 7 * this.trailVx - 1.3 * vx) * h;
    this.trailVz += (-46 * this.trailZ - 7 * this.trailVz - 1.3 * vz) * h;
    this.trailX = clampAbs(this.trailX + this.trailVx * h, max);
    this.trailZ = clampAbs(this.trailZ + this.trailVz * h, max);
  }

  updateGait(dt, x, z, heading, yawErr, ground) {
    const s = this.s;
    const g = this.gait;
    const run = this.run;
    const speed = this.speed;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const duty = lerp(GAIT.dutyWalk, GAIT.dutyRun, run);
    const turnSignal = Math.max(Math.abs(yawErr), Math.abs(this.yawRate) * 0.35);
    const turning = smooth(0.15, 1.2, turnSignal); // how sharp a turn the body is making
    const settleSq = (0.07 * s) * (0.07 * s);

    // Cadence: the walking gait cycle shortens with speed (step length ~0.68 m at 1.45 m/s); running scales from
    // ~1.45 Hz jogging to ~2.1 Hz sprinting so ground contact sweep stays matched to leg length while flight lengthens.
    let f = 0;
    if (speed > 0.08) {
      const walkF = Math.pow(speed, 0.48) / (1.12 * s * this.stride);
      const runF = (1.42 + 0.12 * Math.max(0, speed - 2.4)) / Math.sqrt(s);
      const turnQ = GAIT.turnQuicken * (1 - 0.65 * run);
      f = Math.max(GAIT.startCadence, lerp(walkF, runF, run)) * (1 + turnQ * turning);
    } else {
      let unsettled = false;
      let anySwing = false;
      const stopSettleSq = (0.12 * s) * (0.12 * s);
      for (const foot of this.feet) {
        this.restPoint(foot, x, z, this.yaw, _v);
        const fdx = foot.px - _v.x;
        const fdz = foot.pz - _v.z;
        const tolSq = this.gait > 0.05 ? stopSettleSq : settleSq;
        if (foot.swing) anySwing = true;
        if (foot.swing
          || fdx * fdx + fdz * fdz > tolSq
          || Math.abs(wrap(foot.yaw - this.yaw - foot.side * GAIT.toeOut)) > 0.25) unsettled = true;
      }
      if (unsettled) f = anySwing ? GAIT.minCadence * 1.25 : GAIT.minCadence;
    }
    // turning on the spot in quick steps of ~45-60 degrees
    if (Math.abs(yawErr) > 0.12 || Math.abs(this.yawRate) > 0.35) {
      f = Math.max(f, GAIT.minCadence * (1 + 0.6 * turning));
    }
    // Only hurry cadence when a planted foot is genuinely stranded sideways or far out of reach round a corner
    const reach = this.legLength * 0.997;
    if (f > 0 && run < 0.5) {
      for (const foot of this.feet) {
        if (foot.swing) continue;
        const hx = x + cosY * foot.side * HIP_X * s;
        const hz = z - sinY * foot.side * HIP_X * s;
        const drop = this.standY - (reachTop(foot.ax, foot.ay, foot.az, hx, hz, reach) + (PELVIS_Y - HIP_Y) * s);
        f *= 1 + 1.5 * (1 - run * 2) * smooth(0.14 * s, 0.22 * s, drop);
      }
    }

    // Advance the cycle: feet lift off when their phase passes the duty factor, land when it wraps
    const prev = this.phase;
    this.phase = (this.phase + f * dt) % 1;
    const tSwing = f > 0 ? (1 - duty) / f : 0.4;
    const tStance = f > 0 ? duty / f : 0.6;
    const turningInPlace = Math.abs(yawErr) > 0.12 || Math.abs(this.yawRate) > 0.35;
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      const other = this.feet[1 - i];
      const lp0 = (prev + i * 0.5) % 1;
      const lp = (this.phase + i * 0.5) % 1;
      if (f > 0 && foot.swing && lp < lp0) {
        this.touchDown(foot);
      } else if (f > 0 && !foot.swing && lp >= duty && lp >= lp0) {
        // When stopping, don't start an extra micro-step if this foot is already settled near rest
        let needLift = speed > 0.14 || turningInPlace || other.swing;
        if (!needLift) {
          this.restPoint(foot, x, z, this.yaw, _v);
          const fdx = foot.px - _v.x;
          const fdz = foot.pz - _v.z;
          const stopSettleSq = (0.15 * s) * (0.15 * s);
          needLift = fdx * fdx + fdz * fdz > stopSettleSq
            || Math.abs(wrap(foot.yaw - this.yaw - foot.side * GAIT.toeOut)) > 0.25;
        }
        if (needLift) this.liftOff(foot, x, z, 0);
      }
      if (foot.swing) this.swingFoot(foot, other, clamp01((lp - duty) / (1 - duty)), tSwing, tStance, x, z, heading, turning, ground);
      else this.stanceFoot(foot, clamp01(lp / duty), x, z);
    }

    // Pelvis: sways over the foot carrying the weight (or the leg the person stands on), turns with the stride and
    // drops on the side of the swinging leg
    const left = this.feet[0];
    const right = this.feet[1];
    const idle = 1 - g;
    const zl = (left.ax - x) * sinY + (left.az - z) * cosY;
    const zr = (right.ax - x) * sinY + (right.az - z) * cosY;
    const spreadF = (zl - zr) / s;
    const latL = (left.ax - x) * cosY - (left.az - z) * sinY;
    const latR = (right.ax - x) * cosY - (right.az - z) * sinY;
    const cSum = left.contact + right.contact;
    const weightLat = cSum > 0.01 ? (left.contact * latL + right.contact * latR) / cSum : 0;
    // (with a load on the head the hips do all of it, and what is above them stays where it is)
    const carries = LOADED.has(this.manner) ? 1 : 0, hips = 1 + 0.6 * carries + (this.soft ? 0.3 : 0);
    const swayTarget = weightLat * 0.4 * (1 + 0.2 * carries) * g * (1 - run * 0.65) - this.bank * 0.45 * s
      + (IDLE.shift * this.lean + 0.004 * Math.sin(this.time * 0.7)) * s * idle;
    this.sway += (swayTarget - this.sway) * _e12;
    const activeSplit = this.thighSplit || spreadF;
    const targetPelvisYaw = clampAbs(-0.13 * (1 + 0.35 * carries) * activeSplit * g, 0.17) + IDLE.turn * this.lean * idle;
    this.pelvisYaw += (targetPelvisYaw - this.pelvisYaw) * _e07;
    const targetPelvisRoll = 0.05 * hips * g * (left.contact - right.contact) * (1 - run * 0.55) + IDLE.roll * this.lean * idle;
    this.pelvisRoll += (targetPelvisRoll - this.pelvisRoll) * _e10;
    const fwdLean = 1 - 1.15 * this.back;
    const targetPelvisTilt = 0.025 + (0.02 * g + 0.055 * run) * fwdLean;
    this.pelvisTilt += (targetPelvisTilt - this.pelvisTilt) * _e15;
    this.spreadF = spreadF;
    const turnArm = Math.sin(2 * Math.PI * this.phase) * 0.22 * smooth(0.4, 2.2, Math.abs(this.yawRate)) * (1 - g);
    this.arm += (activeSplit + turnArm - this.arm) * _e045;
    this.setPelvisRotation();

    // Height: walking follows Contact -> Down (~13% phase) -> Passing -> Up (~38% phase); running follows spring-mass
    // mechanics (lowest at mid-stance compression, highest in aerial flight).
    const stepWeights = left.contact + right.contact;
    const footGround = stepWeights > 0.01 ? (left.contact * left.py + right.contact * right.py) / stepWeights : (left.py + right.py) * 0.5;
    const groundAvg = lerp(footGround, ground(x, z), 0.35 * g + 0.35 * run);
    this.standY += (this.standingHeight(groundAvg) - this.standY) * ease(dt, 0.085);
    const stepRatio = f > 0 ? Math.min(1.2, speed / (2 * f * 0.72 * s)) : 0;
    const walkWave = 0.5 + 0.5 * Math.cos(4 * Math.PI * (this.phase - 0.13));
    const walkDrop = s * g * GAIT.bob * (1 - 0.45 * carries) * stepRatio * walkWave;
    const runWave = 0.5 + 0.5 * Math.cos(4 * Math.PI * (this.phase - duty * 0.45));
    const runDrop = s * (0.014 + 0.036 * runWave);
    let y = this.standY - lerp(walkDrop, runDrop, run) - IDLE.drop * s * Math.abs(this.lean) * idle;

    // ...never higher than the legs reach: planted feet hold the hips down during support, releasing smoothly at
    // push-off as the leg enters aerial flight so trailing feet never yank the pelvis downward mid-air.
    const lowest = this.standY - GAIT.maxDrop * s;
    const k = s * (0.004 + 0.03 * Math.max(g, run)); // smooth where the constraints hand over in a stride
    const swingRelease = 1.4 + 4.0 * run;
    const landPrep = lerp(0.55, 4.0, run);
    const runAir = run * s;
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      this.hipOffset(i, _v);
      const hx = x + cosY * this.sway + _v.x;
      const hz = z - sinY * this.sway + _v.z;
      if (foot.swing) {
        const w = foot.w;
        const tRem = (1 - w) * tSwing;
        const flightFree = runAir * (0.18 + 0.25 * smooth(0, 0.1, w)) * (1 - 0.85 * smooth(0.9, 1, w));
        const fromLiftOff = reachTop(foot.ax, foot.ay, foot.az, hx, hz, reach) + flightFree + swingRelease * s * w * w;
        const toLanding = reachTop(foot.ex, foot.ey, foot.ez, hx + this.tvx * tRem, hz + this.tvz * tRem, reach) + flightFree
          + landPrep * s * (1 - w) * (1 - w);
        const swingFloor = this.standingHeight(Math.min(foot.lground, foot.ty)) - GAIT.maxDrop * s;
        y = smin(y, Math.max(Math.min(lowest, swingFloor), Math.min(fromLiftOff, toLanding) - _v.y), k);
      } else {
        const stanceRelease = (0.018 * g + 0.18 * run) * s * smooth(0.45, 1.0, 1 - foot.contact)
          + 0.03 * run * s * (1 - smooth(0, 0.28, foot.stance));
        const stanceFloor = this.standingHeight(foot.py) - GAIT.maxDrop * s;
        y = smin(y, Math.max(Math.min(lowest, stanceFloor), reachTop(foot.ax, foot.ay, foot.az, hx, hz, reach) + stanceRelease - _v.y), k);
      }
    }
    this.basePelvisY += (y - this.basePelvisY) * _e045;
    this.pelvisY = this.basePelvisY;
  }

  touchDown(foot) {
    foot.swing = false;
    foot.w0 = 0;
    foot.px = foot.tx;
    foot.py = foot.ty;
    foot.pz = foot.tz;
    foot.yaw = foot.tyaw;
  }

  liftOff(foot, x, z, w0 = 0) {
    foot.swing = true;
    foot.w0 = w0;
    foot.lx = foot.ax;
    foot.ly = foot.ay;
    foot.lz = foot.az;
    foot.rx = foot.ax - x;
    foot.rz = foot.az - z;
    foot.lyaw = foot.yaw;
    foot.lpitch = foot.pitch;
    foot.ltoe = foot.toe;
    foot.lground = foot.py;
  }

  // Stance (u: 0 contact .. 1 push-off): forward walks roll heel-to-toe with early heel rise before opposite contact;
  // runs cushion onto midfoot and drive off the ball of the foot; backward steps roll forefoot-to-heel
  stanceFoot(foot, u, x, z) {
    const g = this.gait;
    const run = this.run;
    const stepScale = smooth(0.15, 1.35, this.speed);
    const heelOff = lerp(GAIT.heelOffWalk, GAIT.heelOffRun, run);
    const toeOff = lerp(GAIT.toeOffWalk, GAIT.toeOffRun, run);
    const strikePitch = GAIT.heelStrike * g * (1 - run * 0.52);
    let fPitch = 0;
    if (u < GAIT.heelRoll) {
      const t = 1 - u / GAIT.heelRoll;
      fPitch = strikePitch * t * t;
    } else if (u > heelOff) {
      const t = (u - heelOff) / (1 - heelOff);
      fPitch = toeOff * g * (0.45 + 0.55 * stepScale) * Math.pow(t, lerp(1.22, 1.35, run));
    }
    // Backward walk/jog: ball-of-foot touchdown (positive pitch) -> flat -> slight heel rock (negative pitch)
    let bPitch = 0;
    if (u < 0.26) {
      const t = 1 - u / 0.26;
      bPitch = 0.24 * g * (0.5 + 0.5 * stepScale) * t * t;
    } else if (u > 0.72) {
      const t = (u - 0.72) / 0.28;
      bPitch = -0.08 * g * (1 - run * 0.5) * t * t;
    }
    const pitch = lerp(fPitch, bPitch, this.back);
    this.plant(foot, pitch, pitch > 0 ? TOE_JOINT : HEEL);
    foot.rx = foot.ax - x;
    foot.rz = foot.az - z;
    foot.toe = pitch > 0 ? -pitch : 0;
    foot.swingYaw = foot.yaw;
    // running, a foot carries the body only until mid-stance; behind the hips the leg drives push-off
    foot.contact = 1 - 0.75 * smooth(lerp(GAIT.heelOffWalk, 0.32, run), lerp(1, 0.65, run), u) * Math.max(g, run);
    foot.stance = Math.sin(Math.PI * u);
  }

  // Swing (w: 0 toe-off .. 1 touchdown) carried smoothly in body-relative space towards the future foothold on the
  // path, folding the heel high in running recovery, driving the front knee forward, and retracting into contact
  swingFoot(foot, other, rawW, tSwing, tStance, x, z, heading, turning, ground) {
    const s = this.s;
    const g = this.gait;
    const run = this.run;
    const w = foot.w0 !== 0 ? clamp01((rawW - foot.w0) / Math.max(0.05, 1 - foot.w0)) : rawW;
    foot.w = w;
    foot.stance = 0;
    const tRem = (1 - rawW) * tSwing;
    const yawPred = this.yaw + clampAbs(wrap(heading - this.yaw) + this.yawRate * tRem * 0.35, lerp(GAIT.turnRate, GAIT.walkTurnRate, g) * tRem);
    const sn = Math.sin(yawPred);
    const cs = Math.cos(yawPred);
    const lat = foot.side * GAIT.spread * s;
    const baseLead = lerp(GAIT.landLeadWalk, GAIT.landLeadRun, run);
    const leadShare = lerp(baseLead, 0.56, this.back) * (1 - GAIT.turnShorten * turning);
    const leadTime = tStance * leadShare;
    foot.tx = x + this.tvx * (tRem + leadTime) + cs * lat;
    foot.tz = z + this.tvz * (tRem + leadTime) - sn * lat;
    // left of the other foot for the left foot, right for the right (in the body's predicted frame)
    const gap = GAIT.footGap * s;
    const across = ((foot.tx - other.ax) * cs - (foot.tz - other.az) * sn) * foot.side;
    if (!other.swing && across < gap) {
      foot.tx += cs * foot.side * (gap - across);
      foot.tz -= sn * foot.side * (gap - across);
    }
    foot.ty = ground(foot.tx, foot.tz);
    foot.tyaw = yawPred + foot.side * GAIT.toeOut;

    const stepScale = smooth(0.15, 1.35, this.speed);
    const fStrike = GAIT.heelStrike * g * (1 - run * 0.52);
    const bStrike = 0.22 * g * (0.5 + 0.5 * stepScale);
    const strike = lerp(fStrike, bStrike, this.back);
    ankleAt(foot.tx, foot.ty, foot.tz, foot.tyaw, strike, strike > 0 ? TOE_JOINT : HEEL, s, _v);
    foot.ex = _v.x;
    foot.ey = _v.y;
    foot.ez = _v.z;

    // Body-relative horizontal Hermite swing: brief toe-off follow-through, energetic mid-swing knee drive, and active
    // terminal retraction (pawback) into touchdown without backward mid-air skating or forward goose-stepping
    const futX = x + this.tvx * tRem;
    const futZ = z + this.tvz * tRem;
    const r1x = foot.ex - futX;
    const r1z = foot.ez - futZ;
    const drx = r1x - foot.rx;
    const drz = r1z - foot.rz;
    const v0Scale = lerp(0.26, 0.08, run) * (1 - 0.65 * this.back);
    const m0x = clampAbs(-this.vx * tSwing * v0Scale, Math.abs(drx) * 0.45 + 0.04 * s);
    const m0z = clampAbs(-this.vz * tSwing * v0Scale, Math.abs(drz) * 0.45 + 0.04 * s);
    const m1Scale = lerp(0.32, 0.58, run) * (1 - 0.55 * this.back);
    const m1x = clampAbs(-this.vx * tSwing * m1Scale, Math.abs(drx) * 1.05 + 0.04 * s);
    const m1z = clampAbs(-this.vz * tSwing * m1Scale, Math.abs(drz) * 1.05 + 0.04 * s);
    const w2 = w * w;
    const w3 = w2 * w;
    const h00 = 2 * w3 - 3 * w2 + 1;
    const h10 = w3 - 2 * w2 + w;
    const h01 = -2 * w3 + 3 * w2;
    const h11 = w3 - w2;
    foot.ax = x + h00 * foot.rx + h10 * m0x + h01 * r1x + h11 * m1x;
    foot.az = z + h00 * foot.rz + h10 * m0z + h01 * r1z + h11 * m1z;

    // Vertical swing: walking lifts early via knee flexion and arcs smoothly onto the heel at w=1; running folds the
    // heel up in recovery while ramping down through late swing so the foot opens naturally towards the ground
    const stepDown = foot.ty < foot.lground - 0.02;
    const walkEY = stepDown ? smooth(0.36, 1, w) : smooth(0, 0.96, w);
    const eY = lerp(walkEY, w2 * (3 - 2 * w), run);
    const stepLen = Math.hypot(drx, drz);
    const liveRun = smooth(1.8, 3.2, this.speed) * run;
    const runClear = 0.18 * (1 - 0.45 * this.back) * s;
    const stepChange = Math.max(0, foot.ty - foot.lground) * 1.15 + Math.max(0, foot.lground - foot.ty) * 0.25;
    const walkClear = (0.022 + 0.036 * Math.min(1, stepLen / (0.8 * s))) * s;
    const walkBump = 0.72 * Math.sin(Math.PI * Math.pow(w, 0.72)) + 0.28 * Math.sin(Math.PI * w);
    const runBump = Math.sin(Math.PI * Math.pow(w, 0.68)) * (1 - 0.22 * w2);
    foot.ay = lerp(foot.ly, foot.ey, eY) + lerp(walkClear * walkBump, runClear * runBump, liveRun) + stepChange * Math.sin(Math.PI * w);

    // swing round the planted foot rather than through it
    const pass = ((foot.ax - other.ax) * cs - (foot.az - other.az) * sn) * foot.side;
    const along = Math.abs((foot.ax - other.ax) * sn + (foot.az - other.az) * cs);
    if (!other.swing && pass < gap) {
      const out = (gap - pass) * Math.sin(Math.PI * w) * (1 - smooth(0.12 * s, 0.3 * s, along));
      foot.ax += cs * foot.side * out;
      foot.az -= sn * foot.side * out;
    }

    // Base swing foot pitch from push-off to touchdown (refined against actual shin angle in solve())
    const midLift = lerp(-0.12 * (1 - run), 0.06, this.back) * g * Math.sin(Math.PI * w);
    foot.pitch = foot.lpitch * (1 - smooth(0, 0.5, w)) + strike * smooth(0.55, 1, w) + midLift;
    foot.toe = lerp(foot.ltoe, 0, smooth(0, 0.3, w));
    const eYaw = w2 * (3 - 2 * w);
    foot.swingYaw = foot.lyaw + wrap(foot.tyaw - foot.lyaw) * eYaw;
    const solePitch = Math.sin(foot.pitch);
    const minAnkleY = ground(foot.ax, foot.az) + ANKLE_H * s + Math.max(solePitch * 0.14 * s, -solePitch * 0.08 * s);
    if (foot.ay < minAnkleY) foot.ay = minAnkleY;
    foot.contact = Math.max(0.25 * (1 - smooth(0, 0.2, w)), smooth(0.82, 1, w));
  }

  setPelvisRotation() {
    qY(_qPelvis, this.yaw + this.pelvisYaw);
    _qPelvis.multiply(qZ(_q, this.pelvisRoll + this.bank)).multiply(qX(_q, this.pelvisTilt));
  }

  // Hip joint relative to the pelvis joint (out.y < 0: the hips are below it)
  hipOffset(i, out) {
    const j = BIND;
    return out.copy(j[LIMB.thigh[i]]).sub(j[BONE.PELVIS]).multiplyScalar(this.s).applyQuaternion(_qPelvis);
  }

  // Joint `child` of a bone rotated by q whose joint `parent` is at parentPos
  jointFrom(parent, child, q, parentPos, out) {
    const j = BIND;
    return out.copy(j[child]).sub(j[parent]).multiplyScalar(this.s).applyQuaternion(q).add(parentPos);
  }

  writeBone(b, q, p, s = this.s) {
    _v2.copy(BIND[b]).applyQuaternion(q).multiplyScalar(s);
    const o = b * 8;
    const a = this.pose;
    a[o] = q.x;
    a[o + 1] = q.y;
    a[o + 2] = q.z;
    a[o + 3] = q.w;
    a[o + 4] = p.x - _v2.x;
    a[o + 5] = p.y - _v2.y;
    a[o + 6] = p.z - _v2.z;
    a[o + 7] = s;
  }

  // Foot at `ankle` rotated by qFoot, toes bent by `toeBend` (+ down) at the ball of the foot
  writeFoot(i, ankle, qFoot, toeBend) {
    this.writeBone(LIMB.foot[i], qFoot, ankle);
    this.jointFrom(LIMB.foot[i], LIMB.toe[i], qFoot, ankle, _v);
    _q2.copy(qFoot).multiply(qX(_q, toeBend));
    this.writeBone(LIMB.toe[i], _q2, _v);
  }

  // Bone rotation whose +Y points `up` (from the child joint to this one) and +Z towards `front`
  basis(up, front, out) {
    _by.copy(up).normalize();
    _bz.copy(front).addScaledVector(_by, -front.dot(_by));
    if (_bz.lengthSq() < 1e-8) {
      if (Math.abs(_by.z) < 0.9) _bz.set(0, 0, 1).addScaledVector(_by, -_by.z);
      else _bz.set(0, 1, 0).addScaledVector(_by, -_by.y);
    }
    _bz.normalize();
    _bx.crossVectors(_by, _bz);
    _m.makeBasis(_bx, _by, _bz);
    return out.setFromRotationMatrix(_m);
  }

  /**
   * Two-bone IK from `root` towards `target`, the middle joint bending towards `pole`. Writes both bones (+Z towards
   * `front`, keeping the lower segment on the upper segment's hinge axis, then turned back by the limb's bind-pose tilt
   * about Z) and returns the end joint reached (in _ankle).
   */
  limb(upper, lower, root, target, l1, l2, pole, front, tilt = 0, soft = 0) {
    _dir.subVectors(target, root);
    const length = _dir.length();
    _dir.divideScalar(length || 1);
    const maxLen = l1 + l2;
    let dist;
    if (soft > 0) {
      const margin = maxLen * soft;
      const free = maxLen * (1 - soft * 1.15);
      dist = length <= free
        ? length
        : free + margin * (1 - Math.exp(-(length - free) / margin));
    } else {
      dist = Math.min(maxLen * 0.9999, length);
    }
    dist = Math.max(Math.abs(l1 - l2) + 1e-3, Math.min(maxLen * 0.9999, dist));
    _bend.copy(pole).addScaledVector(_dir, -pole.dot(_dir));
    if (_bend.lengthSq() < 1e-8) _bend.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    _bend.normalize();
    const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
    _knee.copy(root).addScaledVector(_dir, l1 * cosA).addScaledVector(_bend, l1 * Math.sqrt(Math.max(0, 1 - cosA * cosA)));
    _ankle.copy(root).addScaledVector(_dir, dist);
    this.basis(_v2.subVectors(root, _knee), front, _qUpper);
    _ux.copy(_bx);
    if (tilt) _qUpper.multiply(qZ(_q, -tilt));
    this.writeBone(upper, _qUpper, root);

    // Lower segment shares the upper segment's lateral hinge axis (_ux), preventing 180° twist flips on high kicks
    _by.subVectors(_knee, _ankle).normalize();
    _bz.crossVectors(_ux, _by);
    if (_bz.lengthSq() < 1e-8) {
      this.basis(_v2.subVectors(_knee, _ankle), front, _q2);
    } else {
      _bz.normalize();
      _bx.crossVectors(_by, _bz);
      _m.makeBasis(_bx, _by, _bz);
      _q2.setFromRotationMatrix(_m);
    }
    if (tilt) _q2.multiply(qZ(_q, -tilt));
    this.writeBone(lower, _q2, _knee);
    return _ankle;
  }

  // Leg from the hip to the ankle target, knee towards the foot's heading, with soft full-extension cushion
  solveLeg(i, hip, ankleTarget, footYaw) {
    const s = this.s;
    _pole.set(Math.sin(footYaw) + Math.sin(this.yaw), 0, Math.cos(footYaw) + Math.cos(this.yaw));
    _front.set(Math.sin(footYaw), 0, Math.cos(footYaw)).addScaledVector(_pole, 0.5);
    return this.limb(LIMB.thigh[i], LIMB.shin[i], hip, ankleTarget, THIGH * s, SHIN * s, _pole, _front, 0, 0.012);
  }

  // The hand of arm i to `at` and its elbow the way of `pole`, both [out, up, forward]: in the bind pose's chest (q, origin: the
  // chest's rotation and joint), or in the frame q round `origin` (metres before scaling)
  reachTo(i, at, pole, q, origin, chest = true) {
    const s = this.s, side = SIDES[i];
    _target.set(side * at[0], at[1], at[2]);
    if (chest) _target.sub(BIND[BONE.CHEST]);
    _target.multiplyScalar(s).applyQuaternion(q).add(origin);
    _pole.set(side * pole[0], pole[1], pole[2]).applyQuaternion(q);
    _front.set(side * -0.35, 0, 1).applyQuaternion(_qChest);
    this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder).y += this.filled * this.s;
    this.limb(LIMB.upperArm[i], LIMB.forearm[i], _shoulder, _target, UPPER_ARM * s, (FOREARM + 0.07) * s, _pole, _front,
      side * ARM_BIND_ABDUCTION);
  }

  /**
   * Asleep on the back: the joint of the head at `at`, the feet towards yaw, rolled by `roll` to the left (rad), the face turned `face`
   * further that way, the eyes shut. hands: [left, right], each [out, up, ahead] in the bind pose
   */
  lie(dt, at, yaw, roll, face, hands, covered = false) {
    const s = this.s, by = (b) => _v3.copy(BIND[b]);
    Object.assign(this, { x: at.x, z: at.z, yaw, gait: 0, speed: 0, placed: false, posture: null });
    this.time += dt;
    this.pose.set([0, at.y], LAP * 4);
    this.feel(dt);
    this.pose[LIVE.blink] = 1;
    this.hangRobe(0);
    if (covered) this.pose[ROBE * 4] = 0; // (under a blanket nobody needs a skirt, and it would come through)
    qY(_qRoot, yaw).multiply(qX(_q, -Math.PI / 2)).multiply(qY(_q, roll));
    _qChest.copy(_qRoot);
    this.headAt.copy(at);
    this.headQ.copy(_qRoot).multiply(qY(_q, face)).multiply(qX(_q, 0.08));
    this.writeBone(BONE.HEAD, this.headQ, at, s * this.headScale);
    _chest.copy(at).sub(by(BONE.HEAD).sub(BIND[BONE.CHEST]).multiplyScalar(s).applyQuaternion(_qRoot));
    _pelvis.copy(_chest).sub(by(BONE.CHEST).sub(BIND[BONE.PELVIS]).multiplyScalar(s).applyQuaternion(_qRoot));
    this.writeBone(BONE.CHEST, _qRoot, _chest);
    this.writeBone(BONE.PELVIS, _qRoot, _pelvis);
    for (let i = 0; i < 2; i++) {
      for (const b of [LIMB.thigh[i], LIMB.shin[i], LIMB.foot[i], LIMB.toe[i]]) this.writeBone(b, _qRoot, this.jointFrom(BONE.PELVIS, b, _qRoot, _pelvis, _v));
      this.reachTo(i, hands[i], [1, -0.3, -0.2], _qChest, _chest);
    }
  }

  /** Where the elbow is, in the world */
  elbowAt(i, out) {
    const o = LIMB.forearm[i] * 8, a = this.pose;
    return out.copy(BIND[LIMB.forearm[i]]).multiplyScalar(a[o + 7]).applyQuaternion(_q.fromArray(a, o)).add(_v.fromArray(a, o + 4));
  }

  /** Where the palm of hand i is, in the world */
  handAt(i, out) {
    const o = LIMB.forearm[i] * 8, a = this.pose, d = UPPER_ARM + FOREARM + 0.07;
    out.set(SIDES[i] * (SHOULDER[0] + Math.sin(ARM_BIND_ABDUCTION) * d), SHOULDER[1] - Math.cos(ARM_BIND_ABDUCTION) * d, SHOULDER[2]);
    return out.multiplyScalar(this.s).applyQuaternion(_q.fromArray(a, o)).add(_v.fromArray(a, o + 4));
  }

  // What the hands do instead of swinging: true if this arm is taken care of
  busyHand(i) {
    const { manner, time } = this;
    if (manner === 'talk') {
      // Speaking with the hands: now one, now both, rising from the belt to the breast and opening towards the other
      const beat = time * (0.8 + 0.25 * prand(this.seed + 2)) + this.seed + i * 1.9,
        up = this.speaking * smooth(0.1, 0.75, Math.sin(beat) * 0.6 + 0.35 * Math.sin(beat * 2.7 + i));
      const from = i ? HANDS.belt[1].at : HANDS.hang.at, to = [0.2 + 0.035 * Math.sin(time * 2.3 + i),
        1.17 + 0.05 * Math.sin(time * 3.1 + i * 2), 0.33 + 0.03 * Math.sin(time * 1.9)];
      this.reachTo(i, from.map((v, k) => lerp(v, to[k], up)), [0.7, -0.8, -0.45], _qChest, _chest);
      return true;
    }
    const hand = this.hold ? this.hold[i] : HANDS[manner]?.[i]; // (hold: the same, moved from picture to picture by a chapter)
    if (!hand) return false;
    this.reachTo(i, hand.at, hand.elbow, _qChest, _chest);
    return true;
  }

  // Breathing, everybody at a pace of their own: how far the chest leans back with it (radians); the shoulders rise as it fills
  breath(much) {
    const in1 = Math.sin(this.time * (1.35 + 0.5 * prand(this.seed, 76)) + this.seed);
    this.filled = 0.0045 * (0.5 + 0.5 * in1) * (0.4 + 0.6 * much);
    return -0.012 * in1 * much;
  }

  // The head turned towards what the person looks at, `level` radians of pitch when at nothing in particular
  writeHead(level) {
    const loaded = LOADED.has(this.manner), idle = loaded ? 0 : 1 - this.gait, wander = Math.sin(this.time * 0.37 + this.seed) * 0.2 * idle * idle * (1 - this.heed);
    qY(_qa, this.yaw + this.headTurn + wander + this.gazeYaw).multiply(qX(_q,
      level + this.gazePitch + 0.012 * idle * Math.sin(this.time * 0.9 + this.seed * 3)));
    this.jointFrom(BONE.CHEST, BONE.HEAD, _qChest, _chest, this.headAt).y -= this.sunk * this.s;
    this.headQ.copy(_qa);
    this.writeBone(BONE.HEAD, _qa, this.headAt, this.s * this.headScale);
  }

  // What the face does: the mood, blinking, and eyes that get there before the head does
  feel(dt) {
    const p = this.pose, t = this.time, k = ease(dt, 0.22), { mood } = this;
    const calm = 0.1 * Math.sin(t * 0.21 + this.seed * 1.7), speaks = mood === 'talk' || (!mood && this.speaking > 0.35);
    // (somebody who talks moves his lips a little and closes them between the words)
    const voice = Math.max(0, 0.4 * Math.sin(t * 9.1 + this.seed) + 0.3 * Math.sin(t * 14.7) + 0.45 * Math.sin(t * 1.9 + this.seed * 3));
    const smile = mood === 'smile' ? 0.95 + calm : mood === 'worry' ? -0.45 : mood === 'sing' ? 0.3 : 0.22 + calm + 0.45 * Math.max(0, -p[LIVE.age]); // (a small child looks content when nothing is the matter)
    const worry = mood === 'worry' ? 1 : mood === 'call' ? 0.55 : mood === 'sing' ? 0.45 : 0.06 * Math.sin(t * 0.33 + this.seed);
    const open = mood === 'sing' ? 0.38 + 0.3 * Math.sin(t * 2.1 + this.seed * 0.7) + 0.16 * Math.sin(t * 5.3) : mood === 'call' ? 0.72 + 0.25 * Math.sin(t * 3.7 + this.seed) : speaks ? 0.3 * voice : 0;
    p[LIVE.smile] += (smile - p[LIVE.smile]) * k;
    p[LIVE.worry] += (worry - p[LIVE.worry]) * k;
    p[LIVE.open] += (open - p[LIVE.open]) * ease(dt, speaks ? 0.05 : 0.12);
    if (t > this.blinkAt + 0.17) this.blinkAt = t + 1.4 + 4.6 * prand(this.seed, Math.floor(t * 10) % 997);
    const shut = 1 - Math.abs((t - this.blinkAt) / 0.085 - 1);
    p[LIVE.blink] = clamp01(shut * 1.5);
    if (t > this.glanceAt) {
      const n = Math.floor(t * 10) % 991, rests = prand(this.seed, n) < 0.45, far = this.heed > 0.3 ? 0.035 : rests ? 0.04 : 0.24;
      this.glanceAt = t + 0.6 + 2.6 * prand(this.seed, n + 0.3);
      this.glanceYaw = (prand(this.seed, n + 0.6) - 0.5) * 2 * far;
      this.glancePitch = (prand(this.seed, n + 0.9) - 0.62) * far * 0.7;
    }
    const quick = ease(dt, 0.035);
    this.eyeYaw += (clampAbs(this.wantYaw - this.gazeYaw + this.glanceYaw, 0.62) - this.eyeYaw) * quick;
    // (up they turn only a little, or the white would show under them: the head does the rest)
    this.eyePitch += (Math.max(-0.14, Math.min(0.4, this.wantPitch - this.gazePitch - this.glancePitch)) - this.eyePitch) * quick;
    p[LIVE.gazeYaw] = this.eyeYaw;
    p[LIVE.gazePitch] = -this.eyePitch;
    p[LIVE.wet] = this.wet;
    // The hands: closed round what they hold, half closed at rest and running, never quite still
    for (let i = 0; i < 2; i++) {
      const own = this.hold ? this.hold[i]?.grip : this.placed ? HANDS[this.manner]?.[i]?.grip : this.posture?.grip;
      const to = this.grip?.[i] ?? own ?? (this.manner === 'talk' ? 0.3 - 0.35 * this.speaking * Math.sin(t * 1.7 + i * 2 + this.seed) : lerp(0.14 + 0.22 * prand(this.seed, 74 + i), 0.62, this.run) + 0.04 * Math.sin(t * 0.7 + i + this.seed));
      p[LAP * 4 + 2 + i] += (clamp01(to) - p[LAP * 4 + 2 + i]) * ease(dt, 0.12);
    }
  }

  /** Look at a point `turn` radians to the left of straight ahead and `up` over the level; heed: 0 nothing .. 1 all attention */
  look(dt, turn, up, heed) {
    const k = ease(dt, 0.35);
    this.heed += (heed - this.heed) * k;
    // (the eyes go the whole way at once, the head follows most of it)
    this.wantYaw = heed > 0.05 ? turn : 0;
    this.wantPitch = heed > 0.05 ? -up : 0;
    this.gazeYaw += (clampAbs(turn, 1.15) * heed - this.gazeYaw) * k;
    this.gazePitch += (clampAbs(-up, 0.5) * heed - this.gazePitch) * k;
  }

  // Bones of the whole body from the feet, pelvis and gait state (world space)
  solve() {
    const s = this.s;
    const g = this.gait;
    const run = this.run;
    const yaw = this.yaw;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const idle = 1 - g;
    const fwdLean = 1 - 1.15 * this.back;
    this.hangRobe();
    this.setPelvisRotation();
    _pelvis.set(this.x + cosY * this.sway, this.pelvisY, this.z - sinY * this.sway);
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);

    // Solve legs first so actual world knee & ankle separation drives zero-lag contralateral arm & chest motion
    let kneeSplit = 0;
    let ankleSplit = 0;
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i];
      const footYaw = foot.swing ? foot.swingYaw : foot.yaw;
      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      const ankle = this.solveLeg(i, _hip, _target.set(foot.ax, foot.ay, foot.az), footYaw);
      const sign = i === 0 ? 1 : -1;
      kneeSplit += sign * ((_knee.x - this.x) * sinY + (_knee.z - this.z) * cosY);
      ankleSplit += sign * ((ankle.x - this.x) * sinY + (ankle.z - this.z) * cosY);
      let pitch = foot.pitch;
      if (foot.swing) {
        const shinFwd = (_knee.x - ankle.x) * Math.sin(footYaw) + (_knee.z - ankle.z) * Math.cos(footYaw);
        const shinPitch = Math.atan2(shinFwd, _knee.y - ankle.y);
        const followW = Math.sin(Math.PI * foot.w) * (0.5 + 0.5 * run) * (1 - 0.55 * this.back);
        pitch = lerp(pitch, shinPitch * 0.9 + 0.12 * run * (1 - this.back), followW);
        pitch = Math.max(shinPitch - 0.42, Math.min(shinPitch + 0.6, pitch));
      }
      this.writeFoot(i, ankle, qY(_qa, footYaw).multiply(qX(_q, pitch)), foot.toe);
    }
    this.thighSplit = clampAbs(0.62 * (kneeSplit / (THIGH * s)) + 0.38 * (ankleSplit / (0.62 * s)), 1.35);

    // Chest counter-rotates against the pelvis and leans into the walk or run; the head stays level
    const breathe = this.breath(idle);
    _qChest.copy(_qPelvis)
      .multiply(qY(_q, -1.75 * this.pelvisYaw * (1 - 0.35 * idle)))
      .multiply(qX(_q, 0.012 + this.stoop + (0.018 * g + 0.065 * run) * fwdLean + breathe))
      .multiply(qZ(_q, (-0.8 - 0.35 * idle) * this.pelvisRoll));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    this.writeHead(0.015 * idle + 0.4 * this.stoop - 0.02 * run * (1 - this.back));

    // Arms: busy hands, or a relaxed pendulum in the walk and an energetic pump in the run
    const armSignal = lerp(this.arm, this.thighSplit, 0.65 * g);
    const armScale = this.armSwing * Math.max(g, 0.35 * smooth(0.4, 2.2, Math.abs(this.yawRate)));
    const fwdRun = run * (1 - 0.6 * this.back);
    for (let i = 0; i < 2; i++) {
      if (this.busyHand(i)) continue;
      const side = SIDES[i];
      const drive = -side * armSignal * armScale;
      const posD = 0.5 * (drive + Math.sqrt(drive * drive + 0.015));
      const negD = posD - drive;
      const flex = lerp(drive * 0.46, -0.03 + posD * 0.58 - negD * 0.64, fwdRun) + idle * 0.03;
      const abduction = 0.11 + (this.girth - 1) * 0.35 + run * 0.06 + this.back * run * 0.05;
      const crossIn = -side * (0.05 * g + 0.16 * fwdRun) * Math.min(1.1, posD);
      this.jointFrom(BONE.CHEST, LIMB.upperArm[i], _qChest, _chest, _shoulder).y += this.filled * this.s;
      _qUpper.copy(_qChest)
        .multiply(qZ(_q, side * (abduction - ARM_BIND_ABDUCTION)))
        .multiply(qY(_q, crossIn))
        .multiply(qX(_q, -flex));
      this.writeBone(LIMB.upperArm[i], _qUpper, _shoulder);
      const elbow = lerp(0.2 * idle + 0.1 * g + 0.42 * posD, 1.14 + posD * 0.38 - negD * 0.1, fwdRun);
      this.jointFrom(LIMB.upperArm[i], LIMB.forearm[i], _qUpper, _shoulder, _v);
      this.writeBone(LIMB.forearm[i], _q2.copy(_qUpper).multiply(qX(_q, -elbow)), _v);
    }
  }

  /**
   * Sitting, squatting or holding on to something at (x, z), facing `yaw`, on something at height y; `way`: one of the postures
   * REST by name, or an object like them (its numbers may change from picture to picture: a hand that hauls, a rider that sways;
   * `lap`: the robe lies over crossed legs; `head`: how far the head is bowed), `ground` the height under the feet of somebody on a bench
   */
  rest(dt, x, y, z, yaw, way, ground = y) {
    const posture = REST[way] || way, s = this.s, { pelvis, tilt, chest, feet, knee, hands, elbow } = posture;
    this.time += dt;
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.gait = this.speed = this.headTurn = 0;
    this.placed = false; // (walking starts afresh from here)
    this.pose.set([posture.lap ?? (typeof way === 'string' && way.startsWith('crossLegged')) ? 1 : 0, y], LAP * 4);
    this.posture = posture;
    this.trailX = this.trailZ = 0;
    this.feel(dt);
    this.hangRobe(0);
    const breathe = this.breath(1), sway = Math.sin(this.time * 0.29 + this.seed * 2) * 0.02;
    const local = (out, side, [lx, ly, lz], from) => {
      out.set(side * lx * s, 0, lz * s).applyQuaternion(_qRoot);
      return out.set(out.x + x, from + ly * s, out.z + z);
    };
    qY(_qRoot, yaw);
    _qPelvis.copy(_qRoot).multiply(qX(_q, tilt));
    local(_pelvis, 1, [0, pelvis[0], pelvis[1]], y);
    this.pelvisY = _pelvis.y;
    this.writeBone(BONE.PELVIS, _qPelvis, _pelvis);
    _qChest.copy(_qRoot).multiply(qZ(_q, sway)).multiply(qX(_q, chest + breathe));
    this.writeBone(BONE.CHEST, _qChest, this.jointFrom(BONE.PELVIS, BONE.CHEST, _qPelvis, _pelvis, _chest));
    this.writeHead(posture.head ?? 0.03 + chest * 0.15);
    for (let i = 0; i < 2; i++) {
      const side = SIDES[i], [fx, fy, fz, lies] = feet[i];
      this.jointFrom(BONE.PELVIS, LIMB.thigh[i], _qPelvis, _pelvis, _hip);
      local(_target, side, [fx, fy + (lies ? 0 : ANKLE_H), fz], lies ? y : ground);
      _pole.set(side * knee[0], knee[1], knee[2]).applyQuaternion(_qRoot);
      _front.copy(_pole);
      const ankle = this.limb(LIMB.thigh[i], LIMB.shin[i], _hip, _target, THIGH * s, SHIN * s, _pole, _front);
      // (a foot tucked under lies on its outer edge, the toes to the other side)
      if (lies) this.basis(_v2.set(0, 0.45, 1).applyQuaternion(_qRoot), _front.set(-side, 0.05, -0.25).applyQuaternion(_qRoot), _qa);
      else { qY(_qa, yaw + side * 0.22); if (posture.point) _qa.multiply(qX(_q, posture.point)); } // (whoever swims points the toes, rad down)
      this.writeFoot(i, ankle, _qa, 0);
      if (this.manner === 'talk' && this.busyHand(i)) continue;
      const [hx, hy, hz] = hands[i], still = 0.006 * Math.sin(this.time * 0.8 + i * 2 + this.seed);
      this.reachTo(i, [hx, hy + still, hz], elbow, _qRoot, _root.set(x, y, z), false);
    }
  }
}

/** What all of them are made of, piece by piece: who builds a chapter can call these one after the other and let the page breathe between them */
const pieces = (lean) => [weave, faces, clothTexture, () => buildPersonGeometry(1, lean), () => buildPersonGeometry(2, lean), () => buildPersonGeometry(0, lean)];

export { OUTFITS, PersonCrowd, PersonRig, pieces };
