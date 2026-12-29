import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, color, cos, dFdx, dFdy, dot, exp, float, floor, fract, length, mat4, max, min, mix,
  modelWorldMatrix, mrt, normalize, normalWorldGeometry, positionLocal, positionWorld, pow, sin, smoothstep, specularColor, specularColorBlended, specularF90, texture, time,
  uniform, varyingProperty, vec2, vec3, vec4
} from 'three/tsl';
import { getWaterWaveTexture, hash2D, skyUniforms, tableNoise, tableNoiseFiltered } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { heightAt, heightAtDistance, heightMap, inland, smooth } from './land.js';
import { PLACES } from './shore-1902.js';
import { PHONE } from './stage.js';

// The flat between the town and the spit of Bu Mahir, which falls dry at low water: its bed, the wet sand and the water that is left
// on it, and the mirror images in both.
//
// Where the shore runs and that the flat dries is from the chart of 1902 (shore-1902.js). The runnels, pools and banks on it, the
// way across and the landing are imagined.

const lerp = (a, b, t) => a + (b - a) * t;
const START = { x: 292, z: 318 }, LANDING = { x: 378, z: 902 }, FORT = { x: PLACES.buMahir[0], z: PLACES.buMahir[1], turn: 0.2 };
const FLAT = -0.5; // m, the height of the sand between hollows and banks
const SPRING = { x: 331, z: 652, r: 1.7 }; // where fresh water comes up through the sand

// ---- The bed ----

const LATTICE = (() => { const r = mulberry32(1902); return Float32Array.from({ length: 65536 }, r); })();
/** Smooth noise 0 .. 1 over a lattice of cells of one metre */
function noise(x, z) {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  const at = (p, q) => LATTICE[((q & 255) << 8) | (p & 255)];
  return lerp(lerp(at(i, j), at(i + 1, j), a), lerp(at(i, j + 1), at(i + 1, j + 1), a), b);
}

// The map of all this: a square of `size` metres. How far a place is from the shore takes long to work out and changes
// slowly, so that it is kept for every 5 m
const AREA = { x0: -140, z0: 60, size: 1060 };
const far = { n: 213, step: 5, d: null };
function toShore(x, z) {
  const i = (x - AREA.x0) / far.step, j = (z - AREA.z0) / far.step;
  if (i < 0 || j < 0 || i >= far.n - 1 || j >= far.n - 1) return inland(x, z);
  if (!far.d) {
    far.d = new Float32Array(far.n * far.n);
    for (let q = 0; q < far.n; q++) for (let p = 0; p < far.n; p++) far.d[q * far.n + p] = inland(AREA.x0 + p * far.step, AREA.z0 + q * far.step);
  }
  const p = Math.floor(i), q = Math.floor(j), k = q * far.n + p, u = i - p, v = j - q;
  return lerp(lerp(far.d[k], far.d[k + 1], u), lerp(far.d[k + far.n], far.d[k + far.n + 1], u), v);
}

/** A line through [z, x] pairs, z rising: x at z */
const through = (list) => (z) => {
  let i = 1;
  while (i < list.length - 1 && list[i][0] < z) i++;
  const [a, b] = [list[i - 1], list[i]], t = Math.min(1, Math.max(0, (z - a[0]) / (b[0] - a[0])));
  return lerp(a[1], b[1], t * t * (3 - 2 * t) * 0.6 + t * 0.4);
};
// Where the flat ends and the bed goes down: to the anchorage in the west, and (from the chart) in the east
const WEST = through([[180, 212], [320, 206], [450, 198], [600, 226], [740, 276], [830, 330], [885, 374], [925, 380], [965, 352], [1050, 366], [1130, 480]]);
const EAST = through([[-20, 966], [180, 969], [330, 912], [465, 827], [590, 680], [700, 536], [790, 505], [900, 488], [1015, 476], [1060, 425]]);
/** Metres beyond the edge of the flat, below 0 on it */
const beyond = (x, z) => Math.max(WEST(z) + 7 * Math.sin(z * 0.043) + 3 * Math.sin(z * 0.13 + 1) - x, x - EAST(z), z - 1072);

/** The way people take across: x at z. The same is in the shader below */
const way = (z) => {
  const t = Math.min(1, Math.max(0, (z - START.z) / 590)), e = t * t * (3 - 2 * t);
  return START.x + 88 * (0.55 * e + 0.45 * t) + 7 * Math.sin(t * 8.5) * (1 - t) + 1.8 * Math.sin(z * 0.071) - 1.8 * Math.sin(START.z * 0.071);
};

// Runnels that wind across the flat to the sea in the west: z in the middle, how they wind, half their width and depth (m)
const RUNNELS = [
  { z: 372, lean: 0.1, a: 9, l: 31, p: 0.4, w: 6.5, deep: 0.19 }, { z: 462, lean: -0.12, a: 7, l: 23, p: 2.1, w: 2.6, deep: 0.1 },
  { z: 548, lean: 0.16, a: 11, l: 37, p: 4.2, w: 5, deep: 0.15 }, { z: 612, lean: 0.05, a: 5, l: 17, p: 1.1, w: 2, deep: 0.09 },
  { z: 702, lean: 0.2, a: 9, l: 29, p: 3.4, w: 5.5, deep: 0.17 }, { z: 768, lean: 0.12, a: 6, l: 21, p: 5.6, w: 2.4, deep: 0.1 },
  { z: 838, lean: 0.22, a: 6, l: 26, p: 0.9, w: 4.2, deep: 0.14 }
];
function runnels(x, z) {
  let out = 0;
  for (const r of RUNNELS) {
    const at = r.z + r.lean * (330 - x) + r.a * Math.sin(x / r.l + r.p) + r.a * 0.35 * Math.sin(x / r.l * 2.7 + r.p * 3), off = z - at;
    if (Math.abs(off) > r.w * 4) continue;
    const slope = r.a / r.l * Math.cos(x / r.l + r.p) + r.a * 0.35 * 2.7 / r.l * Math.cos(x / r.l * 2.7 + r.p * 3) - r.lean, d = off / Math.sqrt(1 + slope * slope);
    const wide = r.w * lerp(1.5, 0.75, smooth(210, 430, x)), q = d / wide;
    out -= r.deep * lerp(1.25, 0.5, smooth(230, 440, x)) * Math.exp(-q * q * q * q) - 0.03 * Math.exp(-((Math.abs(q) - 1.7) ** 2) * 5);
  }
  return out;
}

const SHELLS = [[352, 436, 16, 5], [300, 505, 22, 4], [365, 610, 14, 4.5], [296, 742, 24, 5], [372, 792, 12, 4], [262, 604, 26, 5]]; // banks of broken shell: x, z, half their length and width

// Where feet, water and boats have hollowed it out: the yard and the chamber of the fish trap, the berth of the small boat; x, z, r, depth
const HOLLOWS = [[262, 528, 8, 0.09], [250, 530.4, 3.6, 0.2], [373, 910, 5.5, 0.3]];

/** What grows and lies on the bed: above 0 weed, below 0 broken shell */
function cover(x, z) {
  let shell = 0;
  for (const [sx, sz, a, b] of SHELLS) {
    const u = (x - sx) / a, v = (z - sz - 3 * Math.sin((x - sx) / a * 2)) / b;
    shell = Math.max(shell, 1 - smooth(0.3, 1.15, Math.sqrt(u * u + v * v) + (noise(x / 3.1, z / 2.3) - 0.5) * 0.7));
  }
  const weed = smooth(0.62, 0.86, noise(x / 33 + 7, z / 13 + 3) * 0.6 + noise(x / 9, z / 5) * 0.4 + 0.08 * smooth(-90, 0, beyond(x, z)));
  const off = Math.abs(x - way(z));
  return weed * smooth(2, 9, off) * (1 - shell) - shell;
}

/** Height of the sea bed and the land (m over the mean sea), the same for hooves, water and picture */
function bed(x, z) {
  const d = toShore(x, z), D = beyond(x, z);
  let h;
  if (d >= 0) h = heightAtDistance(d, x, z);
  else {
    // Long low bars and hollows across the way, so that what is left of the water lies in streaks
    const bars = (noise(x / 47 + 11, z / 11.5) - 0.5) * 0.105 + (noise(x / 15 + 31, z / 6.1 + 9) - 0.5) * 0.06 + (noise(x / 4.3, z / 2.9 + 5) - 0.5) * 0.026;
    const rill = 0.045 * (1 - smooth(0, 0.16, Math.abs(noise(x / 23 + 3, z / 15 + 50) - 0.5))); // a net of smaller runnels
    const calm = 1 - smooth(-10, 60, D), heap = Math.max(0, -cover(x, z)) * 0.055;
    const level = FLAT + (bars - rill + runnels(x, z)) * calm + heap - 0.5 * smooth(0, 34, D) - 2.4 * smooth(16, 95, D) - 2.6 * smooth(90, 420, D);
    const q = Math.max(0, 1 + d / 21);
    h = lerp(level, 0, q * q);
  }
  for (const [hx, hz, hr, deep] of HOLLOWS) {
    const q = ((x - hx) ** 2 + (z - hz) ** 2) / (hr * hr);
    if (q < 4) h -= deep * Math.exp(-q * q * 1.5);
  }
  // The fort stands on a knoll of its own rubble
  const fx = x - FORT.x, fz = z - FORT.z, r = Math.sqrt(fx * fx + fz * fz) + (noise(x / 7, z / 7) - 0.5) * 7, k = 1 - smooth(19, 41, r);
  if (k > 0 && h < 1.05) h = lerp(h, 1.05 + (noise(x / 5, z / 5) - 0.5) * 0.12, k);
  // The spring has washed up a ring of sand around itself
  const s = Math.hypot(x - SPRING.x, z - SPRING.z);
  if (s < 9) h += 0.085 * Math.exp(-(((s - 3.1) / 1.4) ** 2)) - 0.2 * (1 - smooth(0.7, 2.4, s));
  return h;
}
/** 1 where the ground's own shader draws the water as well .. 0 where the sea takes over */
const own = (x, z) => 1 - smooth(3, 15, beyond(x, z));

let _map = null;
/** For the shaders: the height over FLAT in r, its square in g (what mipmaps leave of the two tells how uneven a place is), the cover in b, own() in a */
function bedMap() {
  if (_map) return _map;
  const n = 768, step = AREA.size / n, data = new Uint16Array(n * n * 4), half = THREE.DataUtils.toHalfFloat;
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k += 4) {
      const x = AREA.x0 + (i + 0.5) * step, z = AREA.z0 + (j + 0.5) * step, h = bed(x, z) - FLAT;
      data[k] = half(h);
      data[k + 1] = half(h * h);
      data[k + 2] = half(h > -0.6 && h < 0.5 ? cover(x, z) : 0);
      data[k + 3] = half(own(x, z));
    }
  }
  _map = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  _map.magFilter = THREE.LinearFilter;
  _map.minFilter = THREE.LinearMipmapLinearFilter;
  _map.generateMipmaps = true;
  _map.anisotropy = 16;
  _map.needsUpdate = true;
  return _map;
}

/** The two maps for sea.setBed(): over the flat the sea hides, because the sand draws its water itself */
let _beds = null;
function seaBeds() {
  if (_beds) return _beds;
  const near = {
    ...AREA, n: 424,
    sample(x, z) {
      const h = bed(x, z), D = beyond(x, z), o = own(x, z);
      return [lerp(h, 0.5, o), -Math.max(Math.min(12, (-0.42 - h) * 20), D * 0.8)];
    }
  };
  // (farther out no sand is drawn: the flats there lie deeper than they do, or the sea would be foam all over)
  const wide = { x0: -3400, z0: -3400, size: 6400, n: 180, sample(x, z) { const h = heightAt(x, z); return [h < 0 ? Math.min(h, -1.1) : h, inland(x, z)]; } };
  for (const m of [near, wide]) m.map = heightMap(m);
  return (_beds = { near, wide });
}

// ---- Wet sand ----

const tide = uniform(-0.51); // where the water stands on the flat; setTide() below
const mapAt = (p) => p.sub(vec2(AREA.x0, AREA.z0)).div(AREA.size);
/** The surface one sees at p, sand or water (vertex shaders) */
const surfaceAt = Fn(([p]) => {
  const m = texture(bedMap(), mapAt(p)).level(0), h = m.r.add(FLAT);
  return mix(h, max(h, tide), m.a);
});
const wayAt = (z) => {
  const t = clamp(z.sub(START.z).div(590), 0, 1), e = t.mul(t).mul(float(3).sub(t.mul(2)));
  return e.mul(0.55).add(t.mul(0.45)).mul(88).add(sin(t.mul(8.5)).mul(t.oneMinus()).mul(7)).add(sin(z.mul(0.071)).mul(1.8)).add(START.x - 1.8 * Math.sin(START.z * 0.071));
};

// Small waves on pools: [tile (m), rotation, RMS slope]
const WAVES = [[13, 0.4, 0.014], [4.7, 2.3, 0.02], [1.7, 4.4, 0.022]];
// Ripple marks in the sand: [length (m), bearing of the way across them, height (m)]
const RIPPLES = [[0.11, 1.25, 0.0055], [0.62, 1.72, 0.008]];

function wetSand(environment) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'WetSand';
  mat.envMap = environment;
  mat.envMapIntensity = 1.0;
  // The rings around the camera take their height from the map; where water stands, that of the water
  const lie = varyingProperty('vec2', 'vLie');
  mat.positionNode = Fn(() => {
    const p = positionLocal.add(modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz).xz.toVar(), e = 1.4;
    const h = (x, z) => surfaceAt(p.add(vec2(x, z)));
    lie.assign(vec2(h(e, 0).sub(h(-e, 0)), h(0, e).sub(h(0, -e))).div(2 * e));
    return vec3(positionLocal.x, surfaceAt(p), positionLocal.z);
  })();

  const xz = positionWorld.xz;
  // [colour, roughness] and [slope x, z, how much water, ...]: worked out together
  const all = Fn(() => {
    const gx = dFdx(xz).toVar(), gy = dFdy(xz).toVar(), wide = max(length(gx), length(gy)).toVar();
    const m = texture(bedMap(), mapAt(xz)).toVar(), h = m.r.add(FLAT).toVar(), land = smoothstep(-0.36, -0.1, h).toVar();
    const near = smoothstep(0.16, 0.03, wide).toVar();
    // What the map is too coarse for. `loose`: how uneven the sand is within this pixel (variance, m2)
    const lump = tableNoiseFiltered(xz.mul(0.47), gx.mul(0.47), gy.mul(0.47)).toVar(), small = tableNoiseFiltered(xz.mul(1.9), gx.mul(1.9), gy.mul(1.9)).toVar();
    const loose = max(m.g.sub(m.r.mul(m.r)), 0).add(0.000012).toVar();
    const fine = lump.x.sub(0.5).mul(0.03).add(small.y.sub(0.5).mul(0.012)).toVar(), slope = vec2(0).toVar(), rough2 = float(0).toVar();
    const patch = tableNoise(xz.mul(0.093)).toVar(), broad = tableNoise(xz.mul(0.021)).toVar();
    // Ripple marks: rows with bends and forks; a pixel that covers several of them takes their mean height and more roughness
    RIPPLES.forEach(([l, turn, tall], i) => {
      const k = Math.PI * 2 / l, dir = vec2(Math.cos(turn), Math.sin(turn)), bend = tableNoise(xz.mul(i ? 0.13 : 0.41).add(i * 17)).toVar();
      const phase = dot(xz, dir).mul(k).add(bend.x.sub(0.5).mul(i ? 8 : 34)).add(bend.y.sub(0.5).mul(i ? 3 : 16)).toVar();
      const blur = length(vec2(dot(gx, dir), dot(gy, dir))).mul(k).toVar(), seen = smoothstep(i ? 1.9 : 2.6, 0.4, blur).toVar();
      // (no crest runs on for ever: each fades after a metre or so and another begins beside it)
      const along = dot(xz, vec2(dir.y.negate(), dir.x)), crest = tableNoise(vec2(along.div(l * 9), phase.div(Math.PI * 2 * 1.7))).x.mul(i ? 0.5 : 0.9).add(i ? 0.7 : 0.45);
      const here = smoothstep(i ? 0.46 : 0.36, i ? 0.72 : 0.64, i ? patch.y : patch.z.mul(0.55).add(broad.w.mul(0.45)).add(0.06)).mul(crest).mul(float(1).sub(land)).mul(smoothstep(-0.5, -0.1, m.b)).mul(tall).toVar();
      fine.addAssign(sin(phase).add(sin(phase.mul(2).add(0.7)).mul(0.22)).mul(here).mul(seen));
      slope.addAssign(dir.mul(cos(phase).add(cos(phase.mul(2).add(0.7)).mul(0.44)).mul(here.mul(seen).mul(k))));
      loose.addAssign(here.mul(here).mul(float(1).sub(seen)).mul(0.5));
      rough2.addAssign(here.mul(k).mul(here.mul(k)).mul(float(1).sub(seen)).mul(0.25));
    });
    // The way across: hoof marks and bare feet, the older ones washed out, some of them full of water
    const side = xz.x.sub(wayAt(xz.y)).toVar(), trodden = smoothstep(2.6, 0.4, side.abs()).mul(float(1).sub(land.mul(0.6))).toVar();
    const bits = float(0).toVar(), dark = float(0).toVar();
    If(near.greaterThan(0.01), () => {
      for (const [pitch, salt] of [[vec2(2.3, 2.05), 0], [vec2(1.7, 1.55), 40]]) {
        const p = vec2(side, xz.y).mul(pitch).add(salt).toVar(), c = floor(p).toVar(), who = hash2D(c).toVar(), foot = hash2D(c.add(9)).toVar();
        const q = fract(p).sub(0.5).sub(vec2(hash2D(c.add(3)), hash2D(c.add(5))).sub(0.5).mul(0.5)).div(pitch).toVar();
        const r = length(q.div(mix(vec2(0.052, 0.062), vec2(0.045, 0.115), foot.greaterThan(0.55).select(1, 0)))).toVar();
        const much = smoothstep(0.35, 0.42, who.add(trodden.mul(0.7)).sub(0.65)).mul(near).mul(hash2D(c.add(13)).mul(0.6).add(0.4)).toVar();
        const rim = smoothstep(0.75, 1.0, r).mul(smoothstep(1.45, 1.05, r));
        fine.addAssign(smoothstep(1.05, 0.5, r).mul(-0.028).add(rim.mul(0.003)).mul(much));
        dark.addAssign(smoothstep(1.1, 0.7, r).mul(much).mul(0.22));
        slope.addAssign(normalize(q.add(1e-5)).mul(smoothstep(0.55, 0.8, r).mul(smoothstep(1.1, 0.85, r)).mul(0.3).sub(smoothstep(1.05, 1.2, r).mul(smoothstep(1.5, 1.3, r)).mul(0.07))).mul(much));
      }
      // Worm casts, small heaps of coiled sand, and the holes of sand crabs with the pellets they roll around them
      const p = xz.mul(2.2).toVar(), c = floor(p).toVar(), who = hash2D(c.add(21)).toVar(), q = fract(p).sub(0.5).sub(vec2(hash2D(c.add(23)), hash2D(c.add(25))).sub(0.5).mul(0.6)).div(2.2).toVar();
      const r = length(q).toVar(), cast = smoothstep(0.8, 0.82, who).mul(near).mul(smoothstep(0.35, 0.6, patch.x)).toVar(), hole = smoothstep(0.2, 0.18, who).mul(near).mul(smoothstep(0.45, 0.7, patch.w)).toVar();
      const coil = sin(r.mul(520).add(sin(q.x.mul(210)).mul(2.5))).mul(0.5).add(0.5);
      const heap = smoothstep(0.034, 0.008, r.add(small.z.sub(0.5).mul(0.012))).mul(cast).toVar();
      fine.addAssign(heap.mul(0.02));
      slope.addAssign(normalize(q.add(1e-5)).mul(smoothstep(0.036, 0.022, r).mul(smoothstep(0.004, 0.012, r)).mul(-0.8)).mul(cast));
      dark.addAssign(heap.mul(coil).mul(0.35).add(smoothstep(0.012, 0.007, r).mul(hole).mul(0.85)));
      const pellet = tableNoise(xz.mul(95)).x;
      bits.assign(smoothstep(0.62, 0.7, pellet).mul(smoothstep(0.1, 0.03, r)).mul(smoothstep(0.012, 0.02, r)).mul(hole));
    });

    // Weed left lying, combed by the ebb, and banks of broken shell
    const comb = tableNoiseFiltered(xz.mul(vec2(1.3, 3.4)), gx.mul(vec2(1.3, 3.4)), gy.mul(vec2(1.3, 3.4))).toVar(), hair = tableNoiseFiltered(xz.mul(vec2(7, 23)), gx.mul(vec2(7, 23)), gy.mul(vec2(7, 23))).toVar();
    const wrack = smoothstep(0.12, 0.02, h.sub(0.1).add(lump.x.sub(0.5).mul(0.22)).abs()).mul(0.62); // (the last high tide left a line of it on the beach)
    const weed = smoothstep(0.42, 0.72, m.b.add(wrack).add(comb.x.sub(0.5).mul(0.75)).add(hair.y.sub(0.5).mul(0.45))).toVar();
    const grit = tableNoiseFiltered(xz.mul(17), gx.mul(17), gy.mul(17)).toVar(), dust = tableNoiseFiltered(xz.mul(61), gx.mul(61), gy.mul(61)).toVar();
    const shell = smoothstep(0.3, 0.8, m.b.negate().add(comb.y.sub(0.5).mul(0.4)).add(grit.x.sub(0.5).mul(0.35))).toVar();
    fine.addAssign(weed.mul(hair.x.mul(0.02).add(0.004)).add(shell.mul(grit.y.mul(0.014).add(0.006))));

    // How far the water stands over the sand here, and what share of the pixel is under it
    const over = tide.sub(h).sub(fine).toVar(), s = max(loose.sqrt().mul(1.1), 0.0035).toVar();
    const pool = smoothstep(s.negate(), s, over).mul(m.a).toVar(); // standing water
    const film = smoothstep(float(-0.095).sub(s), float(-0.02).add(s), over).mul(float(1).sub(weed.mul(0.75))).mul(float(1).sub(shell.mul(0.6))).toVar(); // sand full to the brim: it shines
    const damp = smoothstep(-0.42, -0.1, over.add(patch.x.sub(0.5).mul(0.12))).toVar();
    const deep = max(over, 0).toVar();

    // Small waves, stronger where it is deeper. The flood comes in from the west
    const gust = smoothstep(0.3, 0.75, tableNoise(xz.mul(0.017).add(vec2(time.mul(-0.03), time.mul(0.011)))).x);
    const force = smoothstep(0.004, 0.16, deep).mul(0.85).add(0.15).mul(gust.mul(0.9).add(0.35)).mul(pool).toVar(), waves = vec2(0).toVar();
    for (const [L, turn, sigma] of WAVES.slice(PHONE ? 1 : 0)) {
      const c = Math.cos(turn), d = Math.sin(turn), speed = 0.55 * Math.sqrt(L / 9) / L;
      const w = texture(getWaterWaveTexture(), vec2(xz.x.mul(c).sub(xz.y.mul(d)), xz.x.mul(d).add(xz.y.mul(c))).div(L).add(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(time))), a = force.mul(sigma);
      waves.addAssign(vec2(w.x.mul(c).add(w.y.mul(d)), w.y.mul(c).sub(w.x.mul(d))).mul(a));
      rough2.addAssign(max(w.z.sub(dot(w.xy, w.xy)), 0).mul(a.mul(a)));
    }

    // Its colours
    const sand = mix(color(0xa8916d), color(0xbba57f), patch.x.mul(0.6).add(broad.y.mul(0.4))).toVar();
    sand.assign(mix(sand, mix(color(0xb59c74), color(0xc8b088), patch.x.mul(0.5).add(lump.x.mul(0.5))), land));
    sand.mulAssign(small.x.sub(0.5).mul(0.14).add(grit.z.sub(0.5).mul(0.2)).add(dust.x.sub(0.5).mul(0.3)).add(1));
    sand.assign(mix(sand, mix(color(0xe6dfd0), color(0x8f8068), dust.z), shell.mul(grit.w.mul(0.75).add(0.2)).add(bits.mul(0.5))));
    sand.mulAssign(float(1).sub(dark).mul(float(1).sub(trodden.mul(0.12))));
    const mud = sand.mul(mix(color(0x9c8a72), color(0x8a8676), broad.z)).mul(0.95); // (wet sand is darker, and greyer where it never dries)
    const c = mix(sand, mix(sand.mul(0.7), mud.mul(0.68), film.max(pool)), damp).toVar();
    c.assign(mix(c, mix(color(0x3f3a22), color(0x7d6d42), hair.z.mul(0.7).add(comb.z.mul(0.3))).mul(damp.mul(-0.2).add(1.1)), weed.mul(0.82)));
    const murk = exp(deep.mul(-3.2)).oneMinus();
    c.assign(mix(c, mix(color(0x7fa392), color(0x2f6a68), smoothstep(0.1, 0.9, deep)).mul(0.8), murk.mul(pool)));
    const rough = mix(mix(float(0.95), float(0.52), damp), float(0.17), film).toVar();
    rough.assign(mix(rough, float(0.62), weed.mul(0.8)));
    rough.assign(mix(rough, float(0.055), pool));
    // Water levels the sand's own relief; a film only softens it
    const lay = lie.mul(float(1).sub(pool)).add(slope.mul(mix(float(1), float(0.4), film)).mul(float(1).sub(pool))).add(waves);
    const uneven = small.zw.sub(0.5).mul(mix(0.1, 0.34, land)).add(lump.zw.sub(0.5).mul(land).mul(0.16)).add(dust.yz.sub(0.5).mul(0.22).mul(near)).mul(float(1).sub(film.max(pool)));
    rough.assign(pow(pow(rough, 4).add(rough2.mul(float(1).sub(film.mul(0.75))).mul(1.5)), 0.25).clamp(0.05, 1));
    return mat4(vec4(c, rough), vec4(lay.add(uneven), pool, film), vec4(0), vec4(0));
  })().toVar();
  mat.colorNode = all.element(0).xyz;
  mat.roughnessNode = all.element(0).w;
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(all.element(1).x.negate(), 1, all.element(1).y.negate())));
  mat.setupSpecular = function () {
    specularColor.assign(vec3(0.02));
    specularColorBlended.assign(vec3(0.02));
    specularF90.assign(1);
  };
  return mat;
}

/** Rings that go with the camera, fine at its feet and coarse far off */
function sandMesh(environment) {
  const radii = [0], sides = PHONE ? 96 : 144;
  for (let r = 0.7; r < 1000; r = Math.max(r + 0.6, r * (PHONE ? 1.075 : 1.06))) radii.push(r);
  const geometry = new THREE.RingGeometry(0, 1, sides, radii.length - 1).rotateX(-Math.PI / 2), at = geometry.attributes.position;
  for (let i = 0; i < at.count; i++) {
    const ring = Math.floor(i / (sides + 1)), turn = (i % (sides + 1)) / sides * Math.PI * 2;
    at.setXYZ(i, Math.cos(turn) * radii[ring], 0, -Math.sin(turn) * radii[ring]);
  }
  const mesh = new THREE.Mesh(geometry, wetSand(environment));
  mesh.name = 'Flat';
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = -2; // before the mirror images (below) and everything that stands on it
  return mesh;
}

// ---- Mirror images ----

// What stands on the flat shows in the wet sand upside down. Each thing is drawn a second time, turned over at the surface under it,
// and only where the sand already lies in front of it: so it needs no picture of its own. How strongly it shows is what a
// film of water reflects at that angle, and nothing where the sand is dry.
const MIRROR = { blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, transparent: false, depthWrite: false, depthFunc: THREE.GreaterDepth, side: THREE.BackSide, fog: true };

function mirrorMaterial(tone, positionNode = null) {
  const mat = new THREE.MeshBasicNodeMaterial(MIRROR), level = varyingProperty('float', 'vLevel');
  mat.name = 'Mirrored';
  if (positionNode) mat.positionNode = positionNode;
  mat.vertexNode = Fn(() => {
    const p = positionWorld.toVar(), y = min(surfaceAt(p.xz), tide.add(0.12)).toVar(); // (what stands higher up shows in the water below it)
    level.assign(y);
    return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(p.x, y.mul(2).sub(p.y), p.z, 1));
  })();
  mat.colorNode = tone;
  mat.opacityNode = Fn(() => {
    // Where the ray from the eye to the mirrored point goes through the surface
    const up = max(positionWorld.y.sub(level), 0), eye = max(cameraPosition.y.sub(level), 0.05), at = mix(cameraPosition.xz, positionWorld.xz, eye.div(eye.add(up))).toVar();
    const m = texture(bedMap(), mapAt(at)), over = tide.sub(m.r.add(FLAT)).toVar(), run = length(positionWorld.xz.sub(cameraPosition.xz)), rise = eye.add(up).div(length(vec2(run, eye.add(up))));
    const film = smoothstep(-0.1, -0.02, over.add(tableNoise(at.mul(0.47)).x.sub(0.5).mul(-0.03))), glass = pow(rise.oneMinus(), 5).mul(0.98).add(0.02);
    const streaks = tableNoise(at.mul(vec2(1.1, 4.3))).x.mul(0.35).add(0.75).clamp(0, 1);
    const soft = run.mul(up).div(eye.add(up)).div(15).add(1).reciprocal(); // (the farther a thing is from its image, the more the fine unevenness of the sand smears it)
    return film.mul(m.a).mul(glass).mul(streaks).mul(soft).mul(smoothstep(-0.02, 0.03, positionWorld.y.sub(level)));
  })();
  if (!PHONE) mat.mrtNode = mrt({ normal: cameraViewMatrix.transformDirection(vec3(0, 1, 0)) });
  return mat;
}
const _images = new Map();
/** Lit simply: the pattern of the surface would not be seen */
function imageOf(mesh) {
  const { colorNode, positionNode } = mesh.material, things = !!mesh.geometry.attributes.aTint, key = things && !positionNode ? 'things' : mesh.material;
  if (!_images.has(key)) {
    const light = skyUniforms.uSunColor.mul(max(dot(normalWorldGeometry, skyUniforms.uSunDir), 0)).add(vec3(0.42, 0.36, 0.3));
    _images.set(key, mirrorMaterial(things ? attribute('aTint', 'vec4').rgb.mul(light) : vec3(colorNode).mul(0.6), positionNode));
  }
  return _images.get(key);
}

/** Gives every mesh in `object` its mirror image, and returns them: who does so to something that outlives the chapter takes them off again */
function mirror(object, material = null) {
  const found = [], images = [];
  object.traverse((o) => { if (o.isMesh && !o.userData.mirror && (o.layers.mask & 1) && !o.material.transparent) found.push(o); });
  for (const o of found) {
    const mat = material || imageOf(o), twin = o.isInstancedMesh ? new THREE.InstancedMesh(o.geometry, mat, 1) : new THREE.Mesh(o.geometry, mat);
    if (o.isInstancedMesh) twin.instanceMatrix = o.instanceMatrix;
    Object.defineProperty(twin, 'count', { get: () => o.count, set() {} });
    twin.name = `${o.name}Mirrored`;
    twin.userData.mirror = true;
    twin.renderOrder = -1;
    twin.frustumCulled = o.frustumCulled;
    o.add(twin);
    images.push(twin);
  }
  return images;
}

/** How the sand slopes at p because of ripple marks number i, as wetSand() draws them (their fading into the beach is left out) */
const rippleAt = (p, i) => {
  const [l, turn, tall] = RIPPLES[i], k = Math.PI * 2 / l, dir = vec2(Math.cos(turn), Math.sin(turn)), bend = tableNoise(p.mul(i ? 0.13 : 0.41).add(i * 17)).toVar(), patch = tableNoise(p.mul(0.093)).toVar();
  const phase = dot(p, dir).mul(k).add(bend.x.sub(0.5).mul(i ? 8 : 34)).add(bend.y.sub(0.5).mul(i ? 3 : 16)).toVar();
  const crest = tableNoise(vec2(dot(p, vec2(dir.y.negate(), dir.x)).div(l * 9), phase.div(Math.PI * 2 * 1.7))).x.mul(i ? 0.5 : 0.9).add(i ? 0.7 : 0.45);
  const here = smoothstep(i ? 0.46 : 0.36, i ? 0.72 : 0.64, i ? patch.y : patch.z.mul(0.55).add(tableNoise(p.mul(0.021)).w.mul(0.45)).add(0.06)).mul(crest).mul(tall * k);
  return dir.mul(cos(phase).add(cos(phase.mul(2).add(0.7)).mul(0.44)).mul(here));
};

/**
 * People against the light show in wet sand as one dark shape each. It begins at the soles, whole and darkest there. A slope of the sand turns the
 * mirrored ray aside, by the more the farther the sand is from who stands there: so the ripple marks that bend the light of the sun bend the
 * shape as well (the long ones, in the vertices) and cut it into bands (the short ones, in the pixels). The first layer drawn puts its pixels
 * out of reach of the next one, so that sleeves and folds do not show through each other; `under`, to be drawn after them, gives the sand its
 * depth back. Returns { images, under }
 */
function silhouettes(objects, sand) {
  const far = varyingProperty('float', 'vFar'), whole = new Map(), images = [];
  const material = (cloth) => {
    const mat = new THREE.MeshBasicNodeMaterial({ ...MIRROR, depthWrite: true, side: THREE.DoubleSide });
    mat.name = 'Silhouette';
    if (cloth.positionNode) mat.positionNode = cloth.positionNode;
    mat.vertexNode = Fn(() => {
      const p = positionWorld.toVar(), y = min(surfaceAt(p.xz), tide.add(0.12)).toVar(), real = max(p.y.sub(y), 0).toVar(), to = normalize(p.xz.sub(cameraPosition.xz)).toVar(), aside = vec2(to.y.negate(), to.x);
      // (the dark under the hem reaches down to the feet: there one looks up into the robe)
      const up = real.mul(smoothstep(0.0, 0.3, real).mul(0.9).add(0.1)).toVar(), eye = max(cameraPosition.y.sub(y), 0.05), at = mix(cameraPosition.xz, p.xz, eye.div(eye.add(up))).toVar(), away = length(p.xz.sub(at)).toVar();
      const slope = rippleAt(at, 1).mul(0.55).add(vec2(sin(up.mul(17).sub(time.mul(2.1)).add(p.x)), sin(up.mul(23).add(time.mul(2.7)).add(p.z))).mul(0.006)).toVar();
      far.assign(max(up.sub(dot(slope, to).mul(away).mul(1.5).mul(smoothstep(0.02, 0.5, up))), 0));
      const q = p.xz.sub(aside.mul(dot(slope, aside).mul(away).mul(2)));
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(q.x, y.sub(far).sub(0.004), q.y, 1));
    })();
    mat.depthNode = float(1);
    mat.colorNode = mix(vec3(0.09, 0.037, 0.025), vec3(0.25, 0.105, 0.05), smoothstep(0.05, 1.5, far));
    mat.opacityNode = Fn(() => {
      const eye = max(cameraPosition.y.sub(tide), 0.05), at = mix(cameraPosition.xz, positionWorld.xz, eye.div(eye.add(far))).toVar(), run = length(at.sub(cameraPosition.xz)).toVar(), rise = eye.div(length(vec2(run, eye))), away = length(positionWorld.xz.sub(at)).toVar();
      const m = texture(bedMap(), mapAt(at)), film = smoothstep(-0.17, -0.05, tide.sub(m.r.add(FLAT))), to = normalize(at.sub(cameraPosition.xz)).toVar(), aside = vec2(to.y.negate(), to.x);
      // Where there are no ripple marks the water still trembles, in rows across the line of sight that seem the closer together the farther away they are
      const across = dot(at, aside), rows = tableNoise(vec2(across.mul(1.6).add(time.mul(0.13)), run.mul(5.2).add(time.mul(0.21)))).x.mul(0.6).add(tableNoise(vec2(across.mul(4.3), run.mul(17).sub(time.mul(0.33)))).y.mul(0.4)).sub(0.5).toVar();
      const slope = rippleAt(at, 0).mul(smoothstep(17.0, 7.0, run)).mul(0.3).add(aside.mul(rows.mul(0.2))).add(to.mul(rows.mul(0.16))).toVar();
      const sideways = dot(slope, aside).mul(away).mul(2).abs(), higher = far.add(dot(slope, to).mul(away).mul(2));
      const seen = smoothstep(0.4, 0.03, sideways).mul(smoothstep(-0.16, 0.05, higher)).mul(smoothstep(2.1, 1.3, higher)).mul(0.92).add(smoothstep(0.9, 0.0, far).mul(0.08));
      // (even from above it is dark at the soles, and it frays there instead of starting along a line)
      const glass = mix(rise.mul(-1.25).add(1.2).clamp(0, 1), float(1), smoothstep(0.55, 0.0, far).mul(0.75)), start = smoothstep(-0.006, 0.022, far.add(rows.mul(0.035)));
      return film.mul(m.a).mul(glass).mul(seen).mul(start).mul(mix(float(0.96), float(0.7), smoothstep(0.0, 1.3, far))).clamp(0, 0.95);
    })();
    if (!PHONE) mat.mrtNode = mrt({ normal: cameraViewMatrix.transformDirection(vec3(0, 1, 0)) });
    return mat;
  }, found = [];
  for (const object of objects) object.traverse((o) => { if (o.isMesh && (o.layers.mask & 1) && !o.material.transparent) found.push(o); });
  for (const o of found) {
    if (!whole.has(o.material)) whole.set(o.material, material(o.material));
    const twin = o.isInstancedMesh ? new THREE.InstancedMesh(o.geometry, whole.get(o.material), 1) : new THREE.Mesh(o.geometry, whole.get(o.material));
    if (o.isInstancedMesh) twin.instanceMatrix = o.instanceMatrix;
    Object.defineProperty(twin, 'count', { get: () => o.count, set() {} });
    Object.assign(twin, { name: `${o.name}Mirrored`, renderOrder: -1.8, frustumCulled: o.frustumCulled });
    twin.userData.mirror = true;
    o.add(twin);
    images.push(twin);
  }
  const bare = new THREE.MeshBasicNodeMaterial({ colorWrite: false, fog: false });
  bare.name = 'SandAgain';
  bare.positionNode = sand.material.positionNode;
  return { images, under: Object.assign(new THREE.Mesh(sand.geometry, bare), { name: 'SandAgain', frustumCulled: false, renderOrder: -1.6 }) };
}

function setTide(metres) { tide.value = metres; }

export { FLAT, FORT, LANDING, SPRING, START, WEST, bed, beyond, mirror, mirrorMaterial, noise, own, sandMesh, seaBeds, setTide, silhouettes, tide, toShore, way };
