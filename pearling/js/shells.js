import * as THREE from 'three/webgpu';
import { Fn, abs, attribute, cameraPosition, clamp, color, cos, dot, float, floor, fract, fwidth, mix, normalWorld, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, vec2, vec3 } from 'three/tsl';
import { bumpNormal, tableCell, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// Pearl oysters close up: the Gulf's small one (Lorimer's mahharah, Pinctada radiata), 6 to 7 cm across, brown and scaly outside, inside
// mother-of-pearl with a dark rim "like smoked pearl". In metres; the hinge lies along x at the origin, the shell opens towards +z.
// Where the two valves meet y is 0; every valve is made hollow side down and the lower one is turned over.

// How far the edge is from the beak (m), every 10 degrees from one end of the straight hinge over the lips to the other
const OUTLINE = [0.0284, 0.027, 0.0276, 0.0322, 0.0388, 0.0449, 0.0513, 0.0568, 0.0603, 0.0614, 0.0608, 0.0581, 0.0534, 0.0478, 0.0425, 0.0381, 0.0346, 0.0326, 0.0331];
/** The same in the direction a (rad from +z), smoothly */
function edge(a) {
  const u = Math.min(17.9999, Math.max(0, (a / Math.PI + 0.5) * 18)), i = Math.floor(u), t = u - i, at = (k) => OUTLINE[Math.min(18, Math.max(0, k))], [p, q, r, s] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
  return q + 0.5 * t * (r - p + t * (2 * p - 5 * q + 4 * r - s + t * (3 * (q - r) + s - p)));
}
const RINGS = 13, ROWS = 17; // growth scales from beak to lip, and the rows they stand in
/** Which ring a place belongs to: the rings run a little unevenly, and in the rows each reaches farther out (shellMaterial says the same) */
const ringAt = (a, v) => v * RINGS * (0.62 + 0.38 * v) + 0.55 * Math.sin(v * 9.4 + 0.6) + 0.3 * Math.sin(v * 21 + a * 1.6) + 0.34 * Math.sin(a * 4.2 + 0.7) + 0.24 * Math.sin(a * 9.5 + v * 5 + 2.1);
const rowAt = (a) => Math.pow(Math.abs(Math.cos(a * ROWS / 2 + 0.8 + 0.5 * Math.sin(a * 3.1))), 5);
/** The small spines of the lip, two to a row of scales, no two alike (0 .. 1) */
const spineAt = (a) => Math.pow(Math.abs(Math.cos(a * ROWS + 1.6 + Math.sin(a * 3.1) + 0.5 * Math.sin(a * 8.3))), 6) * (0.62 + 0.38 * Math.sin(a * 23 + 1.7) * Math.sin(a * 9.1));
/** How high a valve is over the plane between the two, as a share of its depth */
const domeAt = (a, v) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(Math.pow(v, 0.6) * 2 - 1), 2.5)), 0.78) * Math.pow(Math.max(0, Math.cos(a)), 0.34);

/** One valve, hollow side down; n sectors, m rings; seed makes its edge. aShell: the direction (-0.5 .. 0.5), how far out (0 .. 1), 1 inside */
function valve(n, m, high, seed) {
  const rand = mulberry32(seed), phase = [rand() * 6, rand() * 6, rand() * 6], size = 0.97 + rand() * 0.06, position = [], face = [], index = [], close = n > 60;
  const at = (i, j, inside) => {
    const t = i / n * 2 - 1, a = Math.PI / 2 * (0.6 * t + 0.4 * Math.sin(t * Math.PI / 2)), v = j / m;
    const rough = 1 + 0.012 * Math.sin(a * 7 + phase[0]) + 0.007 * Math.sin(a * 19 + phase[1]), row = rowAt(a), ring = ringAt(a, v) + row * 0.42, step = ring - Math.floor(ring);
    let r = edge(a) * size * rough * v, y = high * domeAt(a, v);
    if (inside) {
      const thick = 0.0017 * (1 - 0.72 * v) * smooth(0, 0.12, v);
      y = Math.max(0.00005, y * 0.965 - thick);
      r *= 0.992;
    } else {
      // Scale over scale: each rises towards its edge, where it stands off and ends
      const grown = smooth(0.12, 0.6, v), lift = close ? (0.0002 + 0.0012 * grown * (0.35 + 0.65 * row)) * Math.pow(step, 1.7) * (1 - smooth(0.93, 1, step)) : 0;
      const lump = 0.0007 * Math.sin(a * 5.3 + v * 7 + phase[2]) * Math.sin(v * 9 + phase[0]) * grown;
      y = Math.max(0.0005, y + lump + lift);
      // The youngest scales stick out over the lip
      r += edge(a) * (0.008 + 0.085 * spineAt(a) * (0.8 + 0.2 * Math.sin(a * 31 + phase[1])) * Math.pow(Math.max(0, Math.cos(a)), 0.4)) * smooth(0.94, 1, v);
      y += 0.0011 * spineAt(a) * smooth(0.95, 1, v);
    }
    return [Math.sin(a) * r, y, Math.cos(a) * r, a / Math.PI, v, inside];
  };
  for (const inside of [0, 1]) {
    const from = position.length / 3;
    for (let j = 0; j <= m; j++) for (let i = 0; i <= n; i++) { const p = at(i, j, inside); position.push(p[0], p[1], p[2]); face.push(p[3], p[4], p[5]); }
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < n; i++) {
        const a = from + j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
        if (inside) index.push(a, b, c, b, d, c); else index.push(a, c, b, b, c, d);
      }
    }
  }
  // The rim closes the thickness between outside and inside
  const w = (n + 1) * (m + 1), last = m * (n + 1), g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aShell', new THREE.Float32BufferAttribute(face, 3));
  g.setIndex([...index]);
  g.computeVertexNormals(); // (before the rim is added, so that it does not round off the edge)
  for (let i = 0; i < n; i++) index.push(last + i, w + last + i, last + i + 1, last + i + 1, w + last + i, w + last + i + 1);
  g.setIndex(index);
  return g;
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const TURN = Math.PI * 2;
let _material = null;
function shellMaterial() {
  if (_material) return _material;
  const mat = (_material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide }));
  mat.name = 'Shell';
  const q = attribute('aShell', 'vec3'), a = q.x.mul(Math.PI).toVar(), v = q.y, inside = smoothstep(0.4, 0.6, q.z).toVar(), p = positionGeometry.xz.mul(1000 / 34).toVar();
  const cloud = tableNoise(p.mul(1.1).add(0.37)).toVar(), fine = tableNoise(p.mul(6.5)).toVar(), grain = tableNoise(p.mul(31)).toVar(); // patches of 3 cm, 5 mm and 1 mm
  const row = pow(abs(cos(a.mul(ROWS / 2).add(0.8).add(sin(a.mul(3.1)).mul(0.5)))), 5).toVar();
  const step = fract(v.mul(RINGS).mul(v.mul(0.38).add(0.62)).add(sin(v.mul(9.4).add(0.6)).mul(0.55)).add(sin(v.mul(21).add(a.mul(1.6))).mul(0.3)).add(sin(a.mul(4.2).add(0.7)).mul(0.34)).add(sin(a.mul(9.5).add(v.mul(5)).add(2.1)).mul(0.24)).add(row.mul(0.42))).toVar();
  const rim = smoothstep(0.79, 0.845, v.add(cloud.x.sub(0.5).mul(0.05)).add(sin(a.mul(3).add(1)).mul(0.012))).toVar(); // beyond the mother-of-pearl
  const seam = smoothstep(0.045, 0.0, abs(v.sub(0.815).add(cloud.x.sub(0.5).mul(0.05)).add(sin(a.mul(3).add(1)).mul(0.012)))).toVar(); // where it begins: bronze and green
  const look = normalize(cameraPosition.sub(positionWorld)), facing = abs(dot(look, normalWorld)).toVar();
  // Where the muscle held on
  const scar = vec2(p.x.sub(0.3).div(0.27), p.y.sub(0.86).div(0.2)).length().add(cloud.z.sub(0.5).mul(0.25)).toVar();
  const crust = smoothstep(0.735, 0.79, tableNoise(p.mul(5.2).add(3.1)).z.mul(0.68).add(cloud.y.mul(0.16)).add(grain.x.mul(0.16))).toVar();
  // White dots: the coiled tubes of tiny worms, one to a cell of 2.4 mm, here and there
  const cell = p.mul(15).add(cloud.yz.mul(0.6)).toVar(), one = tableCell(floor(cell)).toVar(), off = fract(cell).sub(0.5).sub(one.xy.sub(0.5).mul(0.5)).length().toVar();
  const worm = smoothstep(one.z.mul(0.14).add(0.17), one.z.mul(0.14).add(0.11), off).mul(smoothstep(0.76, 0.8, one.w.mul(0.62).add(cloud.z.mul(0.5)))).mul(smoothstep(0.6, 0.2, fwidth(cell.x).add(fwidth(cell.y)))).toVar(); // (from afar they would only glitter)
  mat.colorNode = Fn(() => {
    // Outside: brown and olive, with redder and paler rays from the beak; the thin edge of each scale is like straw, the beak worn pale
    const out = mix(mix(color(0x2f261d), color(0x574a3b), fine.x), color(0x3f4229), smoothstep(0.35, 0.7, tableNoise(p.mul(1.7).add(2.2)).w).mul(0.6)).toVar();
    out.assign(mix(out, color(0x4a2a20), smoothstep(0.1, 0.9, sin(a.mul(8.5).add(cloud.y.mul(4))).mul(0.5).add(0.5)).mul(fine.w.mul(0.5).add(0.25))));
    out.assign(mix(out, color(0x7d6f58), row.mul(smoothstep(0.2, 0.6, v)).mul(0.36)));
    const film = smoothstep(0.45, 0.68, cloud.w.mul(0.6).add(fine.w.mul(0.4))).toVar(); // green weed, a thin film of it
    const worn = smoothstep(0.4, 0.62, tableNoise(p.mul(4.2).add(1.9)).y).toVar(); // here and there the scales are broken off
    out.mulAssign(mix(1, smoothstep(0.0, 0.22, step).mul(0.6).add(0.4), worn.mul(0.75).add(0.25))); // (in the shade of the scale before it)
    out.mulAssign(sin(v.mul(210).add(cloud.y.mul(16)).add(fine.x.mul(3))).mul(0.05).add(1)); // fine lines of growth
    out.assign(mix(out, color(0x8f8167), smoothstep(0.35, 0.95, step).mul(grain.x.mul(0.9)).mul(worn).mul(smoothstep(0.15, 0.7, v).mul(0.6).add(0.15))));
    out.mulAssign(grain.y.mul(0.6).add(0.7).mul(cloud.z.mul(0.5).add(0.75)));
    out.assign(mix(out, color(0x9b8850), smoothstep(0.42, 0.12, v.add(cloud.z.sub(0.5).mul(0.35)).add(fine.z.sub(0.5).mul(0.22))).mul(grain.x.mul(0.3).add(0.35)))); // the oldest part, near the beak, is bald and yellow
    out.assign(mix(out, color(0x5a261c), smoothstep(0.72, 1.0, v.add(fine.x.sub(0.5).mul(0.12))).mul(0.6))); // the youngest scales are wine red
    out.assign(mix(out, color(0x98947f), crust.mul(grain.z.mul(0.5).add(0.3)))); // lime of worms and barnacles
    out.assign(mix(out, color(0xb9b3a0).mul(smoothstep(0.0, 0.1, abs(off.sub(0.09))).mul(0.35).add(0.65)), worm.mul(0.9)));
    out.assign(mix(out, color(0x3c4a26).mul(grain.w.mul(0.8).add(0.6)), film.mul(0.45)));
    out.assign(mix(out, color(0x744a48), smoothstep(0.6, 0.7, tableNoise(p.mul(4.7).add(7.7)).x.mul(0.65).add(grain.y.mul(0.35))).mul(0.26))); // a crust of red weed
    // Inside: silver, bright and dark as the sky stands in it; rose, violet and green come where it is youngest, towards the rim
    const wave = facing.mul(1.35).add(cloud.x.mul(0.9)).add(v.mul(1.5)).add(fine.y.mul(0.14)), sheen = cos(vec3(wave, wave.add(0.36), wave.add(0.7)).mul(TURN)).mul(0.5).add(0.5);
    const young = smoothstep(0.42, 0.8, v.add(cloud.w.sub(0.5).mul(0.3))), pearl = color(0xd9d8d6).mul(mix(vec3(1), sheen.mul(vec3(0.6, 0.5, 0.62)).add(vec3(0.66, 0.7, 0.68)), young.mul(0.62).add(0.14))).toVar();
    pearl.mulAssign(sin(v.mul(96).add(cloud.z.mul(3)).add(fine.x.mul(2))).mul(0.005).add(1).mul(fine.w.mul(0.12).add(0.94)));
    pearl.mulAssign(mix(0.62, 1.0, smoothstep(0.02, 0.42, v)));
    pearl.assign(mix(pearl, pearl.mul(vec3(0.87, 0.83, 0.8)), smoothstep(1.08, 0.7, scar)));
    pearl.mulAssign(smoothstep(0.16, 0.0, abs(scar.sub(0.98))).mul(fine.z).mul(-0.24).add(1));
    // Beyond it the shell is horn: wine red and brown, with paler rays where the spines stand
    const dark = mix(color(0x2a120d), color(0x5c2f20), fine.x.mul(0.5).add(smoothstep(0.84, 1.0, v).mul(0.5))).mul(sin(a.mul(120).add(cloud.y.mul(9))).mul(0.1).add(0.95)).toVar();
    dark.assign(mix(dark, color(0x8d6a49), smoothstep(0.1, 0.95, row).mul(fine.y.mul(0.35).add(0.22)).mul(smoothstep(0.8, 0.9, v))));
    const within = mix(pearl, dark, rim).toVar();
    within.assign(mix(within, mix(color(0x6d6a3a), color(0x3f6a5c), fine.z), seam.mul(0.55)));
    return mix(out, within, inside);
  })();
  mat.roughnessNode = mix(mix(float(0.92), float(0.62), smoothstep(0.7, 0.95, step)), mix(float(0.23).add(fine.x.mul(0.1)), float(0.34), rim), inside);
  mat.metalnessNode = inside.mul(rim.oneMinus()).mul(0.6);
  mat.normalNode = bumpNormal(mix(grain.x.mul(0.00022).add(fine.x.mul(0.0005)).add(crust.mul(grain.y.mul(0.0005).add(0.0003))).add(worm.mul(0.0004)), sin(v.mul(96).add(cloud.z.mul(3))).mul(0.00001).add(cloud.y.mul(0.0024)).add(fine.z.mul(0.00014)).add(sin(a.mul(17).add(cloud.x.mul(7))).mul(v).mul(0.00016)), inside));
  return mat;
}

let _hinge = null;
const hinge = () => {
  if (_hinge) return _hinge;
  _hinge = new THREE.MeshStandardNodeMaterial({ roughness: 0.55 });
  const n = tableNoise(positionGeometry.xz.mul(vec2(260, 1500)));
  _hinge.colorNode = mix(color(0x4c3928), color(0x8c6e4a), n.x.mul(0.8)).mul(smoothstep(0.0155, 0.009, abs(positionGeometry.x)).mul(0.35).add(0.65));
  return _hinge;
};

const DEPTH = [0.0098, 0.0125]; // of the upper and of the lower valve
/** The floor of the lower valve under a place */
const floorAt = (a, v) => -Math.max(0, DEPTH[1] * domeAt(a, v) * 0.965 - 0.0017 * (1 - 0.72 * v));
const MUSCLE = [0.0098, 0.0288], bell = (d, w) => Math.exp(-d * d / (w * w));
/** The frill along the edge of the mantle (-1 .. 1): feelers of every length, none like the next */
const frillAt = (a) => 0.42 * Math.sin(a * 137 + 3 * Math.sin(a * 11)) + 0.33 * Math.sin(a * 83 + 2 * Math.sin(a * 7.3 + 1)) + 0.25 * Math.sin(a * 31 + 1.4);
/** The animal at a place in the lower valve: how high its skin is, and what one sees there { y, tone } */
function fleshAt(a, v, tone = null) {
  const r = edge(a) * v, x = Math.sin(a) * r, z = Math.cos(a) * r, floor = floorAt(a, v);
  // The mantle covers the whole inside, thin near the lip, in folds
  let y = floor + 0.0012 + 0.0016 * smooth(0.86, 0.3, v) + 0.00035 * Math.sin(v * 34 + Math.sin(a * 5) * 1.6) * smooth(0.45, 0.75, v) * (1 - smooth(0.84, 0.9, v));
  // The body lies under the hinge
  const body = bell(Math.hypot((x + 0.004) / 1.5, z - 0.0145), 0.0085);
  y += 0.0062 * body;
  // Two pairs of gills sweep round the muscle from the hinge to the lips, finely ribbed across
  const gx = x - 0.004, gz = z - 0.02, turn = Math.atan2(gx, gz), far = Math.hypot(gx, gz), reach = smooth(-2.45, -2.0, turn) * (1 - smooth(0.85, 1.35, turn)), middle = 0.0215 + 0.0035 * Math.cos(turn) - 0.002 * Math.sin(turn);
  let gill = 0, plate = 0;
  for (const [at, wide, high] of [[middle, 0.0062, 0.0034], [middle - 0.0046, 0.0052, 0.0046]]) {
    const s = (far - at) / wide, h = Math.abs(s) < 1 ? Math.pow(1 - Math.abs(s) ** 3, 0.6) * (1 - 0.35 * s) : 0;
    if (h * high * reach > gill) { gill = h * high * reach; plate = s; }
  }
  const rib = Math.sin(turn * 150 + Math.sin(far * 900) * 0.4);
  y += gill + (gill > 0.0004 ? 0.00012 * rib : 0);
  // The muscle that closes the shell: a stout round pillar, cut through by the knife
  const m = Math.hypot(x - MUSCLE[0], (z - MUSCLE[1]) * 1.12), pillar = 1 - smooth(0.0066, 0.0078, m);
  y = y * (1 - pillar) + pillar * (-0.0012 + 0.00016 * Math.sin(x * 5200 + Math.sin(z * 2900) * 2) * Math.sin(z * 4700 + Math.sin(x * 3100)) - 0.0006 * (m / 0.0078) ** 2) - 0.0011 * bell(m - 0.0089, 0.0011);
  // The edge of the mantle: a dark frill
  const frill = smooth(0.8, 0.9, v), wave = frillAt(a);
  y += frill * (0.0011 + 0.0006 * wave) * (1 - smooth(0.96, 1, v)) + 0.0005 * Math.sin(a * 23 + v * 9) * smooth(0.55, 0.8, v) * (1 - frill);
  if (tone) {
    const put = (c, k) => { tone[0] += (c.r - tone[0]) * k; tone[1] += (c.g - tone[1]) * k; tone[2] += (c.b - tone[2]) * k; };
    tone[0] = FLESH.mantle.r; tone[1] = FLESH.mantle.g; tone[2] = FLESH.mantle.b;
    put(FLESH.body, Math.min(1, body * 1.25));
    if (gill > 0.0002) { put(FLESH.gill, 0.85 * smooth(0.0002, 0.0014, gill)); put(FLESH.shade, 0.22 * (0.5 - 0.5 * rib) + 0.4 * smooth(0.6, 1, Math.abs(plate))); }
    put(FLESH.shade, 0.55 * bell(m - 0.0088, 0.0011));
    put(FLESH.muscle, pillar);
    put(FLESH.shade, pillar * (0.1 * (0.5 + 0.5 * Math.sin(x * 5200 + Math.sin(z * 2900) * 2) * Math.sin(z * 4700 + Math.sin(x * 3100))) + 0.16 * smooth(0.0045, 0.0076, m)));
    const stain = 0.5 + 0.5 * Math.sin(a * 17 + 1.2 * Math.sin(a * 41)); put(FLESH.edge, smooth(0.7 - 0.05 * stain, 0.88, v + 0.018 * wave) * 0.92);
    put(FLESH.spot, smooth(0.83, 0.86, v) * (1 - smooth(0.88, 0.92, v)) * smooth(0.55, 1, Math.sin(a * 67 + Math.sin(a * 19) * 3)) * 0.5);
    put(FLESH.veil, 0.5 * (1 - smooth(0.0002, 0.0014, gill)) * (1 - pillar) * smooth(0.3, 0.75, v) * (0.5 + 0.5 * Math.sin(a * 9 + v * 6)));
  }
  return y;
}
const FLESH = { mantle: new THREE.Color(0xb9a283), body: new THREE.Color(0x8d7a48), gill: new THREE.Color(0x94714f), muscle: new THREE.Color(0xd9c8a4), shade: new THREE.Color(0x3d2a1c), edge: new THREE.Color(0x1a100b), spot: new THREE.Color(0xa87c40), veil: new THREE.Color(0x857d70) };
/** How high the animal lies at x, z in the lower valve */
const fleshOver = (x, z) => { const a = Math.atan2(x, z); return fleshAt(a, Math.hypot(x, z) / edge(a)); };

/** The animal in its lower valve: mantle, gills and muscle, soft and wet */
function meat(n = PHONE ? 200 : 380, m = PHONE ? 44 : 76) {
  const position = [], tones = [], index = [], tone = [0, 0, 0];
  for (let j = 0; j <= m; j++) {
    for (let i = 0; i <= n; i++) {
      const a = (i / n - 0.5) * Math.PI * 0.965, v = 0.015 + 0.955 * Math.pow(j / m, 0.8), frill = smooth(0.82, 0.96, v), y = fleshAt(a, v, tone);
      const r = edge(a) * v * (1 - frill * (0.04 - 0.034 * frillAt(a)));
      position.push(Math.sin(a) * r, y, Math.cos(a) * r + 0.0004);
      tones.push(...tone);
      if (i < n && j < m) { const p = j * (n + 1) + i; index.push(p, p + n + 1, p + 1, p + 1, p + n + 1, p + n + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aTone', new THREE.Float32BufferAttribute(tones, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: THREE.DoubleSide });
  mat.name = 'Oyster';
  const tint = attribute('aTone', 'vec3'), at = positionGeometry.xz, broad = tableNoise(at.mul(190)), small = tableNoise(at.mul(1100));
  mat.colorNode = tint.mul(broad.x.sub(0.5).mul(0.42).add(small.y.sub(0.5).mul(0.22)).add(1)).mul(mix(vec3(1), vec3(1.08, 0.94, 0.8), smoothstep(0.4, 0.7, tableNoise(at.mul(330)).z)));
  mat.roughnessNode = float(0.1).add(small.x.mul(0.14));
  mat.normalNode = bumpNormal(small.z.mul(0.0002).add(broad.y.mul(0.0011)));
  mat.emissiveNode = tint.mul(vec3(0.05, 0.034, 0.022)); // (light goes into it and comes out again)
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Meat';
  mesh.receiveShadow = true;
  return mesh;
}

const TONES = { white: 0xf1ece4, rose: 0xf0dcd4, cream: 0xf0e2c4, grey: 0xb9b9b8, yellow: 0xe6cd92 };
let _pearl = null;
/** A pearl; `crooked` ones are not round. It is as small as it was: 2 mm is a seed */
function pearlMesh({ kind, size, tone }, seed = 1) {
  if (!_pearl) {
    _pearl = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.2 });
    _pearl.name = 'Pearl';
    const tint = attribute('color', 'vec3'), look = normalize(cameraPosition.sub(positionWorld)), away = float(1).sub(clamp(dot(look, normalWorld), 0, 1)).toVar();
    const p = positionGeometry.mul(1000), up = normalWorld.y, over = away.mul(1.15).add(tableNoise(p.xz.mul(0.35).add(p.y.mul(0.2))).x.mul(0.35));
    // The skin of a pearl is never one even white: rose and green come and go in it as it turns
    const orient = cos(vec3(over, over.add(0.33), over.add(0.67)).mul(TURN)).mul(0.5).add(0.5);
    _pearl.colorNode = tint.mul(0.56).mul(mix(vec3(1), orient.mul(0.4).add(0.72), smoothstep(0.1, 0.7, away).mul(0.75))).mul(mix(1, 0.8, pow(away, 2)));
    // Light that comes back from under the skin, and the sky and the hand that stand in it upside down
    _pearl.emissiveNode = tint.mul(mix(vec3(0.03, 0.021, 0.017), vec3(0.085, 0.09, 0.105), smoothstep(-0.2, 0.75, up))).add(vec3(0.1, 0.06, 0.055).mul(pow(away, 2.2)).mul(smoothstep(0.98, 0.8, away)));
  }
  const g = new THREE.SphereGeometry(size / 2000, 48, 32), at = g.attributes.position, c = new THREE.Color(TONES[tone]), rand = mulberry32(seed * 31 + 7), [p, q] = [rand() * 6, rand() * 6];
  const shade = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) {
    if (kind === 'crooked') {
      const x = at.getX(i), y = at.getY(i), z = at.getZ(i), k = 1 + 0.16 * Math.sin(x * 2400 / size + p) + 0.13 * Math.sin(z * 2000 / size + y * 1500 / size + q);
      at.setXYZ(i, x * k * 1.15, y * k * 0.82, z * k);
    }
    c.toArray(shade, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(shade, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, _pearl);
  mesh.name = 'Pearl';
  mesh.castShadow = true;
  return mesh;
}

/** An oyster that can be opened: { group, open(rad), upper, lower }. The lower valve lies hollow side up */
const made = new Map();
function createOyster({ seed = 1 } = {}) {
  const [n, m] = PHONE ? [104, 56] : [184, 96], kind = seed % 4, group = new THREE.Group(), mat = shellMaterial();
  if (!made.has(kind)) made.set(kind, [valve(n, m, DEPTH[0], kind + 11), valve(n, m, DEPTH[1], kind + 11)]);
  const [upper, lower] = made.get(kind).map((g) => new THREE.Mesh(g, mat));
  lower.scale.y = -1;
  for (const o of [upper, lower]) { o.castShadow = o.receiveShadow = true; o.name = 'Valve'; o.userData.held = true; }
  // The dark band along the hinge that holds the two together
  const band = new THREE.Mesh(new THREE.CapsuleGeometry(0.0011, 0.029, 4, 10, 6).rotateZ(Math.PI / 2).scale(1, 0.42, 1), hinge());
  band.position.set(0.004, 0, 0.0002);
  const lid = new THREE.Group();
  lid.add(upper);
  group.add(lid, lower, band);
  return { group, upper, lower, lid, open(angle) { lid.rotation.x = -angle; } };
}

/** The crooked knife (mufaliqa), its handle along x and its edge towards +z, as it lies in a right hand's 'knife' pose */
function crookedKnife() {
  const group = new THREE.Group();
  const wood = new THREE.MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0 }), iron = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0.5, side: THREE.DoubleSide });
  const grain = tableNoise(positionGeometry.zy.mul(90).add(positionGeometry.x.mul(vec2(9, 4))));
  wood.colorNode = mix(color(0x4a2f1b), color(0x7a5532), grain.x);
  const worn = tableNoise(positionGeometry.xz.mul(vec2(70, 420))), rust = tableNoise(positionGeometry.xz.mul(130).add(0.4)), out = smoothstep(0.06, 0.11, positionGeometry.x);
  iron.colorNode = mix(mix(color(0x86807a), color(0xb9b4ac), worn.y), color(0x5d4634), smoothstep(0.52, 0.72, rust.x.mul(0.7).add(worn.x.mul(0.3))).mul(out.mul(-0.6).add(0.85)));
  iron.roughnessNode = float(0.34).add(worn.x.mul(0.16)).add(rust.y.mul(0.1));
  const handle = new THREE.Mesh(new THREE.LatheGeometry([[0.0001, -0.062], [0.0085, -0.06], [0.0118, -0.045], [0.0098, -0.01], [0.0105, 0.03], [0.0086, 0.05], [0.0001, 0.051]].map(([r, y]) => new THREE.Vector2(r, y)), 14).rotateZ(-Math.PI / 2), wood);
  const outline = new THREE.Shape();
  outline.moveTo(0.044, -0.004);
  outline.bezierCurveTo(0.075, -0.007, 0.102, -0.002, 0.12, 0.018); // the back, bent over towards the edge
  outline.bezierCurveTo(0.106, 0.012, 0.084, 0.009, 0.066, 0.0095);
  outline.lineTo(0.044, 0.0045);
  const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(outline, { depth: 0.0006, bevelEnabled: true, bevelThickness: 0.0005, bevelSize: 0.0012, bevelSegments: 1, curveSegments: 10 }).rotateX(Math.PI / 2), iron);
  for (const o of [handle, blade]) { o.castShadow = o.receiveShadow = true; o.name = 'Knife'; group.add(o); }
  return group;
}

/** Many closed shells in a heap, as one mesh: places [{ x, y, z, turn, tip, seed, size }] */
function shellHeap(places, { half = false, far = false } = {}) { // (far: one that nobody sees from close by)
  const forms = [1, 2, 3].map((seed) => DEPTH.map((d) => valve(...(far ? (PHONE ? [14, 4] : [16, 5]) : PHONE ? [18, 6] : [26, 8]), d, seed))), M = new THREE.Matrix4(), E = new THREE.Euler(), Q = new THREE.Quaternion(), N = new THREE.Matrix3();
  const position = [], normal = [], face = [], index = [], v = new THREE.Vector3();
  places.forEach(({ x, y, z, turn = 0, tip = 0, lean = 0, size = 1 }, k) => {
    const [up, low] = forms[k % 3];
    for (const [g, flip] of half ? [[up, 1]] : [[up, 1], [low, -1]]) {
      M.compose(v.set(x, y, z), Q.setFromEuler(E.set(tip, turn, lean, 'YXZ')), new THREE.Vector3(size, size * flip, size));
      N.getNormalMatrix(M);
      const from = position.length / 3, p = g.attributes.position, no = g.attributes.normal, f = g.attributes.aShell;
      for (let i = 0; i < p.count; i++) {
        position.push(...v.fromBufferAttribute(p, i).applyMatrix4(M).toArray());
        normal.push(...v.fromBufferAttribute(no, i).applyMatrix3(N).normalize().toArray());
        face.push(f.getX(i), f.getY(i), f.getZ(i));
      }
      const id = g.index.array;
      for (let i = 0; i < id.length; i += 3) index.push(from + id[i], from + id[i + (flip > 0 ? 1 : 2)], from + id[i + (flip > 0 ? 2 : 1)]);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aShell', new THREE.Float32BufferAttribute(face, 3));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, shellMaterial());
  mesh.name = 'Shells';
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** How far a place is from the closed shell (m; less than 0 inside), nearly: for fitting a hand round it (tests/lab) */
function outOf(x, y, z) {
  const a = Math.atan2(x, z), e = edge(a), r = Math.hypot(x, z), v = r / e;
  if (Math.abs(a) > Math.PI / 2) return Math.hypot(Math.max(0, Math.abs(x) - 0.028), y, z);
  return v < 1 ? (Math.abs(y) - Math.max(0.0008, DEPTH[y < 0 ? 1 : 0] * domeAt(a, v))) * 0.85 : Math.hypot((v - 1) * e, Math.max(0, Math.abs(y) - 0.0008));
}

export { createOyster, crookedKnife, fleshOver, outOf, meat, pearlMesh, shellHeap };

/** For tests/studio.html?show=shells: closed, half open, open with a pearl, and a heap, at eye height */
export function demo() {
  const group = new THREE.Group();
  [0, 0.35, 0.85].forEach((o, i) => {
    const oyster = createOyster({ seed: i + 1 });
    oyster.open(o * 2);
    if (i) oyster.group.add(meat());
    if (i === 2) { const p = pearlMesh({ kind: 'round', size: 5, tone: 'white' }); p.position.set(0.012, 0.0005, 0.045); oyster.group.add(p); }
    oyster.group.position.set(3.98 + i * 0.1, 2.6, 0);
    group.add(oyster.group);
  });
  [['seed', 2], ['crooked', 5], ['round', 5], ['great', 9.5]].forEach(([kind, size], i) => {
    const p = pearlMesh({ kind, size, tone: ['white', 'yellow', 'cream', 'rose'][i] }, i);
    p.position.set(4.02 + i * 0.02, 2.6, 0.09);
    group.add(p);
  });
  const rand = mulberry32(4);
  group.add(shellHeap(Array.from({ length: 40 }, () => { const r = Math.sqrt(rand()) * 0.13; const a = rand() * 6.28; return { x: 4.42 + Math.sin(a) * r, y: 2.6 + 0.08 * (1 - r / 0.13) * rand(), z: Math.cos(a) * r, turn: rand() * 6.28, tip: (rand() - 0.5) * 0.9, lean: (rand() - 0.5) * 0.9, size: 0.85 + rand() * 0.3 }; })));
  return { group };
}
