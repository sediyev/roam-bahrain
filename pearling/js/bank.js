import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cameraViewMatrix, cameraWorldMatrix, color, cos, cross, dot, float, floor, fract, frontFacing, fwidth, length, max, min, mix, mod, mrt, normalView, normalize,
  pmremTexture, positionGeometry, positionLocal, positionView, positionWorld, pow, select, sin, smoothstep, sqrt, step, texture, uniform, uv, varying, normalGeometry, normalWorldGeometry, vec2, vec3, vec4
} from 'three/tsl';
import { getWaterWaveTexture, tableCell, tableNoise } from './engine/shading.js';
import { mulberry32, prand } from './engine/random.js';
import { haze, veil, water, waterLight, wet } from './engine/underwater.js';
import { PHONE } from './stage.js';

// The pearl bank: the sea bed thirteen metres down with its oysters and what lives among them, the shoals, the surface seen from below,
// and the ropes, stones and bubbles between the two. How water treats light is in engine/underwater.js; what happens here is in
// chapters/bank.js.
//
// What rests on a source: pearl oysters of the Gulf (Pinctada radiata, 5 to 8 cm) sit in clumps on low reef rock and on sand with a crust
// over it (Lorimer's hairat), often with their mouths open, and close when somebody comes near. The animals and plants are common
// ones of the Gulf's offshore banks. Their arrangement is made up.

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const lerp = (a, b, t) => a + (b - a) * t, clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const many = (desk, phone) => (PHONE ? phone : desk);
const TAU = Math.PI * 2;

// --- The lie of the bed ----------------------------------------------------------------------------------------------------------

const valueNoise = (x, z, k) => {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v);
  return lerp(lerp(prand(i, j, k), prand(i + 1, j, k), s), lerp(prand(i, j + 1, k), prand(i + 1, j + 1, k), s), t);
};
const layers = (x, z, k, n) => { let sum = 0, a = 0.5, all = 0; for (let i = 0; i < n; i++) { sum += valueNoise(x, z, k + i) * a; all += a; a *= 0.5; x = x * 2.03 + 3.1; z = z * 2.03 - 1.7; } return sum / all; };

const CENTRE = { x: 1, z: 5 }, REACH = 62; // the middle of what one sees, and how far it goes before the haze has swallowed everything

/** The bed under one mooring of the boat: how deep, and how much of it is rock */
function layOf({ deep, seed, rock: much }) {
  const ox = prand(seed, 1) * 300, oz = prand(seed, 2) * 300;
  const rock = (x, z) => smooth(0.57 - much * 0.26, 0.72 - much * 0.26, layers((x + ox) * 0.17, (z + oz) * 0.17, 11, 3) + 0.08 * Math.exp(-((x - CENTRE.x) ** 2 + (z - CENTRE.z) ** 2) / 60));
  const height = (x, z) => {
    const r = rock(x, z), broad = layers((x + ox) * 0.05, (z + oz) * 0.05, 31, 2) - 0.5, rough = layers((x + ox) * 0.7, (z + oz) * 0.7, 51, 3);
    // Ledges: the reef lies in low steps, broken along their edges
    const s = layers((x + ox) * 0.23, (z + oz) * 0.23, 71, 2) * 5, step = (Math.floor(s) + smooth(0.45, 1, s % 1)) / 5;
    return -deep + broad * 1.1 + r * (0.14 + 0.34 * step + 0.34 * (rough - 0.35)) + 0.05 * (rough - 0.5);
  };
  return { rock, height };
}

function bedMesh() {
  // Close together under the diver, wide apart in the haze
  const n = many(178, 116), at = (i) => { const t = i / (n - 1) * 2 - 1; return Math.sinh(t * 4.1) / Math.sinh(4.1) * REACH; };
  const g = new THREE.BufferGeometry(), index = [];
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
  g.setAttribute('aRock', new THREE.BufferAttribute(new Float32Array(n * n), 1));
  for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) { const a = j * n + i; index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1); }
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, bedMaterial());
  mesh.name = 'Bed';
  mesh.receiveShadow = true;
  mesh.userData.lay = (lay) => {
    const p = g.attributes.position, r = g.attributes.aRock;
    for (let j = 0, k = 0; j < n; j++) {
      for (let i = 0; i < n; i++, k++) {
        const x = CENTRE.x + at(i), z = CENTRE.z + at(j);
        p.setXYZ(k, x, lay.height(x, z), z);
        r.setX(k, lay.rock(x, z));
      }
    }
    p.needsUpdate = r.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingSphere();
  };
  return mesh;
}

/** A bump from a height in metres like shading.js's bumpNormal, but never steeper than `most`: on small broken stones the plain one leaves black edges */
const relief = (height, most = 0.8) => Fn(() => {
  const h = float(height).toVar(), dx = positionView.dFdx().toVar(), dy = positionView.dFdy().toVar(), r1 = dy.cross(normalView).toVar(), r2 = normalView.cross(dx).toVar(), det = dx.dot(r1).toVar();
  const slope = h.dFdx().mul(r1).add(h.dFdy().mul(r2)).mul(det.sign()).div(max(abs(det), 1e-12)).toVar();
  return normalize(normalView.sub(slope.mul(min(1, float(most).div(max(length(slope), 1e-6))))));
})();

/** Noise without the squares of a single table: two of them, turned against each other (four numbers around 0.5) */
const clouds = (p) => tableNoise(p).mul(0.56).add(tableNoise(vec2(p.x.mul(1.34).sub(p.y.mul(1.71)), p.x.mul(1.71).add(p.y.mul(1.34))).add(7.3)).mul(0.44));

function bedMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.95 });
  mat.name = 'SeaBed';
  const p = positionWorld.xz.toVar(), rock = attribute('aRock', 'float');
  const both = Fn(() => {
    const px = max(fwidth(p.x), fwidth(p.y)), near = smoothstep(0.02, 0.003, px).toVar(), mid = smoothstep(0.12, 0.02, px).toVar();
    const broad = tableNoise(p.mul(0.31)).toVar(), patch = clouds(p.mul(1.7)).toVar(), lump = clouds(p.mul(7.3)).toVar(), grit = clouds(p.mul(34)).toVar(), sandy = tableNoise(p.mul(140)).toVar(), dust = tableNoise(p.yx.mul(290)).toVar();
    const bit = tableNoise(vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.y.mul(0.8).sub(p.x.mul(0.6))).mul(83)).toVar();
    const crust = smoothstep(0.3, 0.7, rock.add(lump.x.sub(0.5).mul(0.9)).add(patch.y.sub(0.5).mul(0.6))).toVar();
    // Sand: ripples a hand apart, coarse shell grit in the hollows
    const way = p.x.mul(0.86).add(p.y.mul(0.5)).add(broad.x.mul(1.6)).add(patch.x.mul(0.3)), wave = abs(fract(way.mul(4.6)).sub(0.5)).mul(2).toVar(), ripple = wave.mul(wave).mul(float(3).sub(wave.mul(2))).mul(smoothstep(0.75, 0.3, broad.z)).toVar();
    // (each grain of broken shell in its own cell: its place, how long and how wide, pale or dark)
    const cell = vec2(p.x.mul(0.6).sub(p.y.mul(0.8)), p.x.mul(0.8).add(p.y.mul(0.6))).mul(74).toVar(), one = tableCell(floor(cell)).toVar(), lies = one.w.mul(41), off = fract(cell).sub(0.5).sub(one.xy.sub(0.5).mul(0.5)).toVar();
    const grain = smoothstep(1, 0.7, length(vec2(off.x.mul(cos(lies)).add(off.y.mul(sin(lies))).mul(0.62), off.y.mul(cos(lies)).sub(off.x.mul(sin(lies))))).div(max(one.z.sub(0.42).mul(0.5), 0.001))).mul(near).toVar(), bits = grain.mul(step(0.5, one.w)), dark = grain.sub(bits);
    const sand = mix(color(0xaa9670), color(0xd8c8a4), ripple.mul(0.5).add(patch.z.mul(0.5))).mul(sandy.x.mul(0.5).add(dust.x.mul(0.5)).sub(0.5).mul(near).mul(0.6).add(1)).toVar();
    sand.assign(mix(sand, color(0xf0e6d2), bits.mul(0.55)));
    sand.assign(mix(sand, color(0x5a4c38), dark.mul(0.42)));
    sand.assign(mix(sand, color(0x857648), smoothstep(0.45, 0.72, patch.w.mul(0.6).add(broad.y.mul(0.4))).mul(0.45))); // a film of weed
    // Rock: old coral, bored through, under a turf of brown and olive, with crusts of pink lime
    const turf = smoothstep(0.36, 0.66, patch.x.mul(0.45).add(lump.x.mul(0.35)).add(grit.x.mul(0.2))).toVar(), holes = smoothstep(0.52, 0.76, lump.y.mul(0.45).add(grit.y.mul(0.55))).toVar();
    const stone = mix(color(0x64533a), color(0xad9871), lump.w.mul(0.45).add(grit.w.mul(0.55))).toVar();
    stone.assign(mix(stone, color(0xa87a78), smoothstep(0.52, 0.68, patch.z.mul(0.5).add(lump.z.mul(0.5))).mul(0.35)));
    stone.assign(mix(stone, mix(color(0x433c20), color(0x80693a), grit.z), turf.mul(0.85)));
    stone.assign(mix(stone, color(0xcfc0a0), smoothstep(0.55, 0.8, grit.y.mul(0.65).add(bit.x.mul(0.35))).mul(turf.mul(0.7).oneMinus()).mul(0.4)));
    stone.mulAssign(holes.mul(0.6).oneMinus().mul(mix(float(1), sandy.z.mul(0.55).add(bit.w.mul(0.5)).add(dust.z.mul(0.6)).add(0.18), near.mul(0.85))));
    const tone = mix(sand, stone, crust).mul(broad.w.mul(0.35).add(0.82)).toVar();
    // (where rock and sand meet, the sand lies in the rock's shade)
    tone.mulAssign(smoothstep(0.0, 0.2, abs(crust.sub(0.3))).mul(0.3).add(0.7));
    const high = mix(ripple.mul(0.012).mul(mid).add(sandy.y.mul(0.0008).mul(near)), lump.x.mul(0.06).add(patch.y.mul(0.08)).add(grit.x.mul(0.012).mul(mid)).add(0.03), crust);
    return vec4(tone, high);
  })().toVar();
  mat.colorNode = both.xyz;
  mat.normalNode = relief(both.w);
  return mat;
}

// --- What grows on it -----------------------------------------------------------------------------------------------------------------

/** Collects surfaces: tint and, in its fourth number, how far each point goes with the water; what sort of skin it has */
class Growth {
  constructor() { this.position = []; this.tint = []; this.sort = []; this.index = []; }

  point(p, tint, sway = 0, sort = 0) {
    this.position.push(p[0], p[1], p[2]);
    this.tint.push(tint[0], tint[1], tint[2], sway);
    this.sort.push(sort);
    return this.position.length / 3 - 1;
  }

  /** f(u, v) => [x, y, z] over rows x columns; the front is where the columns run to the right as the rows rise */
  sheet(rows, columns, f, { tint, sway = () => 0, sort = 0 }) {
    const first = this.position.length / 3;
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) { const p = f(j / columns, i / rows); this.point(p, typeof tint === 'function' ? tint(j / columns, i / rows, p) : tint, sway(p), sort); }
    for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) { const a = first + i * (columns + 1) + j, b = a + 1, c = a + columns + 1; this.index.push(a, b, c, b, c + 1, c); }
  }

  /** A round stalk through points */
  stalk(points, radius, sides, options) {
    const P = points.map((p) => V(...p)), n = P.length;
    this.sheet(n - 1, sides, (u, v) => {
      const i = Math.round(v * (n - 1)), way = P[Math.min(n - 1, i + 1)].clone().sub(P[Math.max(0, i - 1)]).normalize(), side = V(way.y, -way.x, 0.01).normalize(), up = way.clone().cross(side), a = -u * TAU, r = radius(v);
      return P[i].clone().addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).toArray();
    }, options);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 4));
    g.setAttribute('aSort', new THREE.Float32BufferAttribute(this.sort, 1));
    g.setIndex(this.index);
    g.computeVertexNormals();
    return g;
  }
}

const _c = new THREE.Color();
const tone = (hex, k = 1) => { _c.setHex(hex); return [_c.r * k, _c.g * k, _c.b * k]; };
const SORT = { plain: 0, stone: 1, maze: 2, pores: 3, rope: 4, sinker: 5 }; // (sinker: stone that travels)

/** A lump: a ball pushed about by noise, flat below */
const lump = (g, rows, columns, r, seed, options, squash = 0.7, rough = 0.35) => g.sheet(rows, columns, (u, v) => {
  const a = -u * TAU, b = lerp(-0.45, Math.PI / 2, v), x = Math.cos(a) * Math.cos(b), y = Math.sin(b), z = Math.sin(a) * Math.cos(b);
  const k = r * (1 + rough * (layers(x * 1.6 + seed * 3 + 9, z * 1.6 + y * 2.3 + 9, seed, 2) - 0.5) * 2);
  return [x * k, y * k * squash, z * k];
}, options);

/** A broken stone: a block with many faces, worn by everything that bores and grows in it */
const block = (g, rows, columns, seed, options, squash, rough = 0.3) => {
  const rand = mulberry32(seed), faces = Array.from({ length: 24 }, () => { const y = rand() * 1.5 - 0.5, a = rand() * TAU, r = Math.sqrt(Math.max(0, 1 - y * y)); return [Math.cos(a) * r, y, Math.sin(a) * r, 0.6 + rand() * 0.36]; });
  g.sheet(rows, columns, (u, v) => {
    const a = -u * TAU, b = lerp(-0.5, Math.PI / 2, v), x = Math.cos(a) * Math.cos(b), y = Math.sin(b), z = Math.sin(a) * Math.cos(b);
    let k = Math.exp(-1.2 * 9);
    for (const f of faces) { const d = f[0] * x + f[1] * y + f[2] * z; if (d > 0.05) k += Math.exp(-9 * Math.min(1.2, f[3] / d)); }
    const r = -Math.log(k) / 9 * (1 + rough * (layers(x * 2.1 + 9 + seed, z * 2.1 + y * 2.9 + 9, seed, 3) - 0.5) * 2);
    return [x * r, y * r * squash, z * r];
  }, options);
};

const LIFE = {
  // Broken pieces of old coral and dead shells
  rubble: {
    count: [1300, 420], rock: [0, 1], size: [0.02, 0.075], spread: 0.7, sink: 0.3, shadow: false, tints: [0xffffff, 0xd8cdb4, 0xb7a68a, 0xc9b1a5], tilt: 1.2,
    make(g) { block(g, 3, 7, 3, { tint: (u, v) => tone(0xa89a7c, 0.6 + 0.4 * v), sort: SORT.stone }, 0.6); }
  },
  rock: {
    count: [130, 64], rock: [0.25, 1], size: [0.12, 0.5], spread: 0.68, sink: 0.1, tints: [0xffffff, 0xd9c7a8, 0xbfae95], tilt: 0.5, solid: 0.85,
    make(g) { block(g, many(15, 8), many(26, 14), 5, { tint: (u, v) => tone(0x877555, 0.35 + 0.65 * smooth(0, 0.45, v)), sort: SORT.stone }, 0.62, 0.22); }
  },
  brain: {
    count: [26, 14], rock: [0.4, 1], size: [0.14, 0.46], spread: 0.78, sink: 0.18, tints: [0xa08c62, 0x8d8764, 0xa8845c, 0x94846a], tilt: 0.2, solid: 0.95, clear: 1.4,
    make(g) { lump(g, many(14, 9), many(26, 16), 1, 8, { tint: (u, v) => tone(0xffffff, 0.4 + 0.6 * smooth(0, 0.45, v)), sort: SORT.maze }, 0.78, 0.14); }
  },
  tubes: {
    count: [40, 16], rock: [0.3, 1], size: [0.7, 1.35], spread: 0.76, sink: 0, tints: [0xb8622c, 0xb58a35, 0x6f4a63, 0x9a4b34], tilt: 0.15,
    make(g) {
      const rand = mulberry32(41);
      for (let k = 0; k < 5; k++) {
        const a = k * 1.26 + rand(), r = k ? 0.05 + rand() * 0.035 : 0, h = 0.1 + rand() * 0.12, w = 0.02 + rand() * 0.013, lean = 0.25 * rand();
        const outline = [[0.7, 0], [0.95, 0.2], [1, 0.55], [1.12, 0.88], [1.02, 1], [0.78, 0.985], [0.6, 0.7], [0.5, 0.4]], n = outline.length - 1;
        g.sheet(n, many(12, 8), (u, v) => {
          const [q, y] = outline[Math.round(v * n)], b = -u * TAU;
          return [Math.cos(a) * (r + lean * h * y) + Math.cos(b) * w * q, y * h - 0.01, Math.sin(a) * (r + lean * h * y) + Math.sin(b) * w * q];
        }, { tint: (u, v) => tone(0xffffff, v > 0.75 ? 0.22 : 0.5 + 0.5 * v), sort: SORT.pores });
      }
    }
  },
  sponge: {
    count: [44, 18], rock: [0.3, 1], size: [0.06, 0.17], spread: 0.76, sink: 0.15, tints: [0x9c4f2c, 0x86603a, 0x63484c, 0x9a7a4a], tilt: 0.2, shadow: false,
    make(g) { lump(g, many(8, 6), many(16, 10), 1, 12, { tint: (u, v) => tone(0xffffff, 0.5 + 0.5 * v), sort: SORT.pores }, 1.05, 0.8); }
  },
  whip: {
    count: [40, 16], rock: [0.25, 1], size: [0.7, 1.3], spread: 0.74, sink: 0, tints: [0xb4512c, 0xc58a35, 0xa03b30, 0xd0c4a6], tilt: 0.12, shadow: false,
    make(g) {
      const rand = mulberry32(17), grow = (from, way, length, deep) => {
        const points = [from], n = many(7, 5);
        for (let i = 1; i <= n; i++) {
          way = [way[0] * 0.86 + (rand() - 0.5) * 0.12, way[1] + 0.12, way[2] * 0.86 + (rand() - 0.5) * 0.12];
          const l = Math.hypot(...way), p = points[i - 1];
          points.push([p[0] + way[0] / l * length / n, p[1] + way[1] / l * length / n, p[2] + way[2] / l * length / n]);
        }
        g.stalk(points, (v) => (deep ? 0.0036 : 0.0048) * (1 - 0.45 * v), 4, { tint: (u, v) => tone(0xffffff, deep ? 0.9 : 0.55 + 0.4 * v), sway: (p) => Math.max(0, p[1]) ** 1.6 });
        if (deep < 2) for (let k = 0; k < 2 - deep + many(1, 0); k++) { const p = points[1 + Math.floor(rand() * (n - 3))], a = rand() * TAU; grow(p, [Math.cos(a) * 0.9, 0.5, Math.sin(a) * 0.9], length * (0.45 + rand() * 0.3), deep + 1); }
      };
      grow([0, -0.02, 0], [0.05, 1, 0.05], 0.62, 0);
    }
  },
  // Brown weed (Sargassum): stalks with leaves and little bladders
  weed: {
    count: [150, 60], rock: [0.2, 1], size: [0.5, 1.25], spread: 0.7, sink: 0, tints: [0x7a6227, 0x6a5a2a, 0x8d6f2f, 0x5f5a2e], tilt: 0.15, shadow: false,
    make(g) {
      const rand = mulberry32(23);
      for (let k = 0; k < many(5, 4); k++) {
        const a = rand() * TAU, lean = 0.2 + rand() * 0.5, h = 0.2 + rand() * 0.17, bent = (t) => [Math.cos(a) * lean * h * t * t + Math.cos(a) * 0.015, h * t * (1 - 0.18 * lean * t) - 0.01, Math.sin(a) * lean * h * t * t + Math.sin(a) * 0.015];
        g.stalk([0, 0.33, 0.66, 1].map(bent), () => 0.0022, 3, { tint: tone(0xb09a70), sway: (p) => p[1] * 1.5 });
        for (let i = 0; i < many(11, 7); i++) {
          const t = 0.12 + 0.88 * (i + rand() * 0.6) / many(11, 7), p = bent(t), b = rand() * TAU, up = 0.3 + rand() * 0.9, l = 0.035 + rand() * 0.032, w = 0.006 + rand() * 0.004, shade = 0.5 + 0.6 * t * (0.7 + 0.5 * rand());
          const way = [Math.cos(b), up, Math.sin(b)], q = Math.hypot(...way), side = [-Math.sin(b), 0, Math.cos(b)];
          g.sheet(2, 1, (u, v) => { const s = (u - 0.5) * 2 * w * [0.35, 1.2, 0.1][Math.round(v * 2)]; return [0, 1, 2].map((c) => p[c] + way[c] / q * l * v + side[c] * s - (c === 1 ? 0.018 * v * v : 0)); }, { tint: tone(0xffffff, shade), sway: (r) => r[1] * 1.5 + 0.012 });
        }
      }
    }
  },
  // Short tufts all over the rock
  turf: {
    count: [2000, 560], rock: [0.3, 1], size: [0.5, 1.5], spread: 0.4, sink: 0, tints: [0x7a6530, 0x6b6232, 0x8f7438, 0x5c5a34, 0x93603f], tilt: 0.3, shadow: false,
    make(g) {
      for (let i = 0; i < many(17, 11); i++) {
        const a = i * 2.4, r = 0.03 * Math.sqrt(prand(i, 1)), l = 0.014 + 0.024 * prand(i, 2), x = Math.cos(a) * r, z = Math.sin(a) * r, lean = 0.15 + prand(i, 3) * 0.6, w = 0.0011 + 0.0012 * prand(i, 4);
        g.sheet(1, 1, (u, v) => { const s = (u - 0.5) * 2 * w * (1 - 0.7 * v); return [x + Math.cos(a) * l * lean * v - Math.sin(a) * s, l * v - 0.004, z + Math.sin(a) * l * lean * v + Math.cos(a) * s]; }, { tint: (u, v) => tone(0xffffff, 0.6 + 0.5 * v), sway: (p) => Math.max(0, p[1]) * 0.8 });
      }
    }
  },
  // Coral of blunt fingers in a clump
  fingers: {
    count: [46, 20], rock: [0.4, 1], size: [0.7, 1.5], spread: 0.66, sink: 0, tints: [0xc2a878, 0xa88f6a, 0xb99a86, 0x9c9468], tilt: 0.25, shadow: false,
    make(g) {
      const n = many(13, 8);
      for (let i = 0; i < n; i++) {
        const t = Math.sqrt(i / n), a = i * 2.4, r = 0.075 * t, h = 0.085 * (1 - 0.45 * t * t) * (0.8 + 0.4 * prand(i, 6)), w = 0.0125 + 0.004 * prand(i, 7), lean = 0.9 * t;
        const to = (v) => [Math.cos(a) * (r + lean * h * v), h * v * (1 - 0.2 * t) - 0.01, Math.sin(a) * (r + lean * h * v)];
        g.stalk([0, 0.35, 0.68, 0.88, 0.97, 1].map(to), (v) => w * [1.1, 1, 0.98, 0.86, 0.6, 0.06][Math.round(v * 5)], many(7, 5), { tint: (u, v) => tone(0xffffff, 0.35 + 0.75 * v), sort: SORT.pores });
      }
    }
  },
  star: {
    count: [14, 8], rock: [0, 0.6], size: [0.06, 0.11], spread: 0.6, sink: -0.05, tints: [0xb5562f, 0xa8803f, 0x8a3f38], tilt: 0.05, shadow: false,
    make(g) {
      g.sheet(4, 40, (u, v) => {
        const a = u * TAU, arm = Math.pow(0.5 + 0.5 * Math.cos(a * 5), 1.7), r = v * (0.26 + 0.74 * arm), ridge = Math.pow(0.5 + 0.5 * Math.cos(a * 5), 6);
        return [Math.cos(-a) * r, 0.22 * (1 - v) * (0.5 + 0.7 * ridge) * (1 - 0.3 * v) + 0.03 * (1 - v), Math.sin(-a) * r];
      }, { tint: (u, v) => tone(0xffffff, 0.75 + 0.25 * Math.sin(u * TAU * 5) ** 2), sort: SORT.pores });
      for (let i = 0; i < g.index.length; i += 3) [g.index[i], g.index[i + 1]] = [g.index[i + 1], g.index[i]];
    }
  },
  urchin: {
    count: [16, 8], rock: [0.3, 1], size: [0.8, 1.2], spread: 0.7, sink: 0, tints: [0xffffff, 0xd6bfd8], tilt: 0.1, shadow: false,
    make(g) {
      lump(g, 5, 9, 0.035, 3, { tint: tone(0x1b1518), sort: SORT.pores }, 0.9, 0.05);
      const n = many(90, 46);
      for (let i = 0; i < n; i++) {
        const y = lerp(-0.1, 1, (i + 0.5) / n), a = i * 2.39996, r = Math.sqrt(Math.max(0, 1 - y * y)), l = 0.1 + 0.05 * prand(i, 5), way = [Math.cos(a) * r, y, Math.sin(a) * r];
        const s = V(...way).cross(V(0.3, 0.8, 0.5)).normalize(), t = V(...way).cross(s), foot = (k) => [0, 1, 2].map((c) => way[c] * 0.03 + (s.getComponent(c) * Math.cos(k * 2.094) + t.getComponent(c) * Math.sin(k * 2.094)) * 0.0021);
        const tip = g.point(way.map((c) => c * l), tone(0x3a2a34)), feet = [0, 1, 2].map((k) => g.point(foot(k), tone(0x120e12)));
        for (let k = 0; k < 3; k++) g.index.push(feet[k], feet[(k + 1) % 3], tip);
      }
    }
  }
};

const swell = uniform(0), drift = uniform(new THREE.Vector2(0, 0)); // how far weed swings with the swell, and the current that lays it over

/** The winding ridges of a brain coral, a tile that repeats: whatever is close together strengthens itself, whatever is a little further off is held down */
let _maze = null;
function mazeTexture() {
  if (_maze) return _maze;
  const n = 128, wrap = n - 1, a = new Float32Array(n * n), b = new Float32Array(n * n), c = new Float32Array(n * n), rand = mulberry32(77);
  // (two running means, one along each way)
  const mean = (from, to, r) => {
    const w = 1 / (2 * r + 1), way = (src, out, dx, dy) => { for (let j = 0; j < n; j++) { let sum = 0; for (let k = -r; k <= r; k++) { const q = k & wrap; sum += src[dx ? j * n + q : q * n + j]; } for (let i = 0; i < n; i++) { out[dx ? j * n + i : i * n + j] = sum * w; const add = (i + r + 1) & wrap, off = (i - r) & wrap; sum += dx ? src[j * n + add] - src[j * n + off] : src[add * n + j] - src[off * n + j]; } } };
    way(from, c, 1, 0);
    way(c, to, 0, 1);
  };
  const near = new Float32Array(n * n);
  for (let i = 0; i < a.length; i++) a[i] = rand() - 0.5;
  for (let step = 0; step < 26; step++) {
    mean(a, near, 1);
    mean(near, near, 1);
    mean(near, b, 3);
    mean(b, b, 2);
    for (let i = 0; i < a.length; i++) a[i] = Math.tanh((near[i] - b[i]) * 5);
  }
  mean(a, near, 1);
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < a.length; i++) { const v = smooth(-0.75, 0.75, near[i]) * 255; data.set([v, v, v, 255], i * 4); }
  _maze = new THREE.DataTexture(data, n, n);
  _maze.wrapS = _maze.wrapT = THREE.RepeatWrapping;
  _maze.magFilter = THREE.LinearFilter;
  _maze.minFilter = THREE.LinearMipmapLinearFilter;
  _maze.generateMipmaps = true;
  _maze.anisotropy = 8;
  _maze.needsUpdate = true;
  return _maze;
}

function lifeMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: THREE.DoubleSide });
  mat.name = 'Reef';
  const tint = attribute('aTint', 'vec4'), sort = attribute('aSort', 'float'), g = positionGeometry;
  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar(), turn = water.clock.mul(0.85).add(p.x.mul(0.5)).add(p.z.mul(0.35)), small = sin(water.clock.mul(2.3).add(p.x.mul(5)).add(p.z.mul(4))).mul(0.02);
    const push = vec2(sin(turn), sin(turn.mul(0.8).add(1.3)).mul(0.5)).mul(swell).add(drift).add(small).mul(tint.w);
    return p.add(vec3(push.x, dot(push, push).mul(-1.2), push.y));
  })();
  const skin = Fn(() => {
    // Laid on from the side each face looks to, in the world's metres so that a large stone is no coarser than a small one
    const travels = step(3.5, sort), P = mix(positionWorld, positionGeometry, travels).toVar(), way = abs(mix(normalWorldGeometry, normalGeometry, travels)).toVar();
    const p = select(way.y.greaterThan(max(way.x, way.z)), P.xz, select(way.x.greaterThan(way.z), P.zy, P.xy)).toVar();
    const most = max(way.x, max(way.y, way.z)), least = min(way.x, min(way.y, way.z)), edge = smoothstep(0.08, 0.26, most.mul(2).add(least).sub(way.x).sub(way.y).sub(way.z)); // (0 where one side passes into the next)
    const px = fwidth(positionWorld.x).add(fwidth(positionWorld.y)).add(fwidth(positionWorld.z)).toVar(), near = smoothstep(0.02, 0.003, px).toVar();
    const n0 = clouds(p.mul(5.3)).toVar(), n1 = clouds(p.mul(21)).toVar(), n2 = clouds(p.mul(77)).toVar();
    const c = vec3(tint.rgb).toVar(), high = float(0).toVar();
    const is = (k) => step(abs(sort.sub(k)), 0.5), stone = is(SORT.stone).add(is(SORT.sinker).mul(0.6)).toVar(), maze = is(SORT.maze), pores = is(SORT.pores), rope = is(SORT.rope);
    // Old stone under turf and crusts, bored through
    const holes = smoothstep(0.5, 0.82, n1.x.mul(0.35).add(n2.x.mul(0.65))), old = c.mul(n1.w.mul(0.6).add(n2.w.mul(0.6)).add(0.35)).toVar();
    old.assign(mix(old, color(0xa87a78), smoothstep(0.5, 0.64, n0.y.mul(0.5).add(n1.y.mul(0.5))).mul(0.45)));
    old.assign(mix(old, mix(color(0x3f3d24), color(0x7b6b3c), n2.z), smoothstep(0.34, 0.68, n0.x.mul(0.45).add(n1.z.mul(0.3)).add(n2.x.mul(0.25))).mul(0.7)));
    old.mulAssign(holes.mul(0.55).mul(near).oneMinus());
    // Brain coral: ridges that wind about, of one breadth everywhere
    const ridge = texture(mazeTexture(), p.mul(6.4).add(n0.xy.sub(0.5).mul(0.24))).r.toVar();
    c.assign(mix(c, old, min(stone, 1)));
    c.assign(mix(c, c.mul(ridge.mul(0.5).add(0.5)).mul(n0.z.mul(0.5).add(0.75)), maze));
    c.assign(mix(c, c.mul(smoothstep(0.5, 0.72, n2.z).mul(near).mul(-0.6).add(1)).mul(n1.x.mul(0.6).add(0.7)), pores));
    c.assign(mix(c, c.mul(abs(fract(P.x.add(P.y.mul(1.7)).add(P.z.mul(0.6)).mul(58)).sub(0.5)).mul(near).mul(1.1).add(0.6)), rope));
    high.assign(is(SORT.stone).mul(n1.z.mul(0.022).add(n0.z.mul(0.04))).add(maze.mul(ridge).mul(0.0026)).add(pores.mul(n2.z.mul(0.0025).add(n1.x.mul(0.012)))).mul(smoothstep(0.05, 0.008, px)).mul(edge));
    return vec4(c, high);
  })().toVar();
  mat.colorNode = skin.xyz;
  mat.normalNode = relief(skin.w);
  mat.roughness = 0.9;
  return mat;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = V(), _s = V(), _n = V(), _up = V(0, 1, 0), _e = new THREE.Euler();

/** Everything that grows, one mesh to a sort; lay(lay, rand) strews it anew */
function createLife(material) {
  const group = new THREE.Group(), kinds = Object.entries(LIFE).map(([name, spec]) => {
    const g = new Growth();
    spec.make(g);
    const mesh = new THREE.InstancedMesh(g.geometry(), material, spec.count[PHONE ? 1 : 0]);
    mesh.name = name;
    mesh.castShadow = spec.shadow !== false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.setColorAt(0, _c.setHex(0xffffff));
    group.add(mesh);
    return { spec, mesh };
  });
  return {
    group, solids: [],
    lay(lay, seed) {
      const rand = mulberry32(seed * 977 + 13), solids = (this.solids = []);
      for (const { spec, mesh } of kinds) {
        for (let i = 0; i < mesh.count; i++) {
          let x, z, tries = 0;
          do {
            const a = rand() * TAU, r = (spec.clear || 0.3) + 24 * Math.pow(rand(), spec.spread + 0.35);
            x = CENTRE.x + Math.cos(a) * r;
            z = CENTRE.z + Math.sin(a) * r;
            const k = lay.rock(x, z);
            if (k >= spec.rock[0] && k <= spec.rock[1]) break;
          } while (++tries < 14);
          const size = lerp(spec.size[0], spec.size[1], rand() ** 1.7), y = lay.height(x, z), e = 0.12;
          _n.set(lay.height(x - e, z) - lay.height(x + e, z), 2 * e, lay.height(x, z - e) - lay.height(x, z + e)).normalize().lerp(_up, 0.4).normalize();
          _q.setFromUnitVectors(_up, _n).multiply(_q2.setFromEuler(_e.set((rand() - 0.5) * spec.tilt, rand() * TAU, (rand() - 0.5) * spec.tilt, 'YXZ')));
          const wide = size * (0.85 + rand() * 0.35);
          mesh.setMatrixAt(i, _m.compose(_p.set(x, y - spec.sink * size, z), _q, _s.set(wide, size * (0.85 + rand() * 0.3), size)));
          mesh.setColorAt(i, _c.setHex(spec.tints[Math.floor(rand() * spec.tints.length)]).multiplyScalar(0.8 + rand() * 0.35));
          if (spec.solid && size > 0.2) solids.push({ x, z, r: wide * spec.solid, top: y + size * 0.6 });
        }
        mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
      }
    }
  };
}

// --- Oysters ----------------------------------------------------------------------------------------------------------------------------

const turned = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));

/** One oyster 1 across, its hinge at the origin and its mouth upwards; the two valves are told apart by aValve */
function oysterGeometry() {
  const columns = many(14, 10), rows = many(6, 4), position = [], valve = [], index = [];
  for (const side of [1, -1]) {
    const first = position.length / 3;
    for (let i = 0; i <= rows; i++) {
      for (let j = 0; j <= columns; j++) {
        const a = (j / columns - 0.5) * Math.PI * 0.98, v = i / rows, edge = (0.98 * Math.pow(Math.cos(a), 0.55) * (1 - 0.1 * Math.abs(Math.sin(a))) + 0.4 * Math.abs(Math.sin(a)) ** 3) * (1 + 0.05 * Math.sin(j * 2.6 + side) * v), r = edge * v;
        const dome = (side > 0 ? 0.2 : 0.13) * Math.pow(Math.max(0, 1 - Math.abs(v * 1.7 - 0.7) ** 2.4), 0.65);
        position.push(Math.sin(a) * r * 1.02, Math.cos(a) * r, side * (dome + 0.004));
        valve.push(side, a, v);
      }
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) { const a = first + i * (columns + 1) + j, b = a + 1, c = a + columns + 1; if (side > 0) index.push(a, b, c, b, c + 1, c); else index.push(a, c, b, b, c, c + 1); }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aValve', new THREE.Float32BufferAttribute(valve, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function oysterMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.85, side: THREE.DoubleSide });
  mat.name = 'Oysters';
  const at = attribute('aAt', 'vec4'), turn = attribute('aTurn', 'vec4'), state = attribute('aState', 'vec4'), valve = attribute('aValve', 'vec3'); // state: how far open (rad), how much it is pointed out, its own number, its tint
  const hinge = (v) => { const a = state.x.mul(valve.x), c = cos(a), s = sin(a); return vec3(v.x, v.y.mul(c).sub(v.z.mul(s)), v.y.mul(s).add(v.z.mul(c))); };
  mat.positionNode = turned(turn, hinge(positionGeometry).mul(at.w)).add(at.xyz);
  const normal = varying(turned(turn, hinge(attribute('normal', 'vec3'))));
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(normal));
  const own = varying(state), a = valve.y, v = valve.z, shape = vec2(a.mul(2).add(own.z.mul(17)), v.mul(3).add(own.z.mul(9)));
  mat.colorNode = Fn(() => {
    const cloud = tableNoise(shape.mul(1.3)).toVar(), fine = tableNoise(shape.mul(5.2)).toVar();
    // Scale over scale from the hinge outwards, rays across them, and whatever has settled there: weed, lime and a pink crust
    const ring = fract(v.mul(6.5).add(cloud.x.mul(1.2))), ray = smoothstep(0.35, 0.9, sin(a.mul(15).add(cloud.y.mul(4))).mul(0.5).add(0.5));
    const c = mix(color(0x6a4c30), color(0x9a7850), fine.x).toVar();
    c.assign(mix(c, color(0xc4a06c), ray.mul(0.45)));
    c.mulAssign(smoothstep(0, 0.4, ring).mul(0.55).add(0.55));
    c.assign(mix(c, color(0x67663a), smoothstep(0.5, 0.75, cloud.z).mul(0.45)));
    c.assign(mix(c, color(0xb08a70), smoothstep(0.64, 0.8, cloud.w).mul(0.5)));
    c.assign(mix(c, color(0xc2ad84), smoothstep(0.9, 1.0, v).mul(0.6))); // the thin new edge
    // Inside, where one stands open: the dark mantle, and mother-of-pearl behind it
    return mix(mix(color(0xcfd2c4), color(0x2a2420), smoothstep(0.55, 0.8, v)), c.mul(own.w), step(0.5, frontFacing.toFloat()));
  })();
  // The one in reach: a little more light than its neighbours, most along its edge
  mat.emissiveNode = vec3(0.85, 1.0, 0.72).mul(own.y).mul(pow(v, 3).mul(0.9).add(0.16));
  return mat;
}

/** The oysters of the place that can be gathered. Each: { x, y, z, size, open, taken } */
function createOysters() {
  const max = 300, geometry = oysterGeometry(), make = (name, n) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(max * n), n); a.setUsage(THREE.DynamicDrawUsage); geometry.setAttribute(name, a); return a; };
  const at = make('aAt', 4), turn = make('aTurn', 4), state = make('aState', 4), mesh = new THREE.Mesh(geometry, oysterMaterial());
  mesh.name = 'Oysters';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  const list = [], place = (i, p, q, size) => { at.setXYZW(i, p.x, p.y, p.z, size); turn.setXYZW(i, q.x, q.y, q.z, q.w); at.needsUpdate = turn.needsUpdate = true; };
  return {
    mesh, list, place,
    lay(lay, seed, count, solids) {
      const rand = mulberry32(seed * 613 + 29);
      list.length = 0;
      let guard = 0;
      while (list.length < count && guard++ < 4000) {
        // In clumps on the rock and along its edge
        const a = rand() * TAU, r = 0.7 + 14.5 * Math.pow(rand(), 0.72), cx = CENTRE.x + Math.cos(a) * r, cz = CENTRE.z + Math.sin(a) * r, k = lay.rock(cx, cz);
        if (k < 0.18 + rand() * 0.3 || solids.some((s) => Math.hypot(s.x - cx, s.z - cz) < s.r + 0.08)) continue; // (nor inside a coral)
        const n = 1 + Math.floor(rand() ** 1.8 * 5.5);
        for (let i = 0; i < n && list.length < count; i++) {
          const b = rand() * TAU, d = i ? 0.035 + 0.05 * Math.sqrt(i) * (0.6 + rand() * 0.6) : 0, x = cx + Math.cos(b) * d, z = cz + Math.sin(b) * d, size = 0.056 + 0.03 * rand();
          const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((rand() - 0.5) * 1.7, rand() * TAU, (rand() - 0.5) * 1.5, 'YXZ'));
          list.push({ index: list.length, x, z, y: lay.height(x, z) - size * 0.16, size, q, open: rand() < 0.6 ? 0.05 + rand() * 0.07 : 0, gap: 0, glow: 0, taken: false });
        }
      }
      geometry.instanceCount = list.length;
      for (const o of list) {
        o.gap = o.open;
        place(o.index, o, o.q, o.size);
        state.setXYZW(o.index, o.gap, 0, prand(o.index, seed), 0.75 + 0.5 * prand(o.index, seed, 3));
      }
      state.needsUpdate = true;
    },
    /** They shut when somebody comes near, and open again long after */
    update(dt, eye, wanted) {
      for (const o of list) {
        const near = !o.taken && Math.hypot(o.x - eye.x, o.y - eye.y, o.z - eye.z) < 0.95 + 0.5 * prand(o.index, 7), gap = near || o.taken ? 0 : o.open, glow = o === wanted ? 1 : 0;
        if (Math.abs(o.gap - gap) > 1e-3 || Math.abs(o.glow - glow) > 1e-3) {
          o.gap += (gap - o.gap) * (1 - Math.exp(-dt / (near ? 0.16 : 3)));
          o.glow += (glow - o.glow) * (1 - Math.exp(-dt / 0.14));
          state.setX(o.index, o.gap);
          state.setY(o.index, o.glow * (0.8 + 0.2 * Math.sin(water.clock.value * 4)));
          state.needsUpdate = true;
        }
      }
    }
  };
}

// --- What swims ---------------------------------------------------------------------------------------------------------------------------

/**
 * Bodies 1 long, head towards +z: aTone the colour, aFlex how far each point goes sideways with the beat of the tail and up and
 * down with the beat of wings
 */
class Body {
  constructor() { this.position = []; this.tone = []; this.flex = []; this.index = []; }
  point(p, c, side, up = 0) { this.position.push(...p); this.tone.push(...c); this.flex.push(side, up); return this.position.length / 3 - 1; }
  /** Rings from nose to tail: [z, half width, half height, middle height] */
  hull(rings, sides, paint, bend) {
    const first = this.position.length / 3;
    rings.forEach(([z, w, h, y = 0]) => { for (let j = 0; j <= sides; j++) { const a = j / sides * TAU, s = Math.sin(a), c = Math.cos(a); this.point([c * w, y + s * h, z], paint(z, s, c), bend(z)); } });
    for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j < sides; j++) { const a = first + i * (sides + 1) + j, b = a + 1, c = a + sides + 1; this.index.push(a, c, b, b, c, c + 1); }
  }
  fin(points, c, bend, flap = () => 0) {
    const ids = points.map((p) => this.point(p, c, bend(p[2]), flap(p)));
    for (let i = 1; i + 1 < ids.length; i++) this.index.push(ids[0], ids[i], ids[i + 1]);
  }
  geometry(max) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('aTone', new THREE.Float32BufferAttribute(this.tone, 3));
    g.setAttribute('aFlex', new THREE.Float32BufferAttribute(this.flex, 2));
    g.setIndex(this.index);
    g.computeVertexNormals();
    for (const name of ['aAt', 'aGo', 'aLook']) { const a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(name, a); }
    g.instanceCount = max;
    return g;
  }
}

const tail = (z) => smooth(0.25, -0.5, z) ** 1.4;
function fishBody() {
  const b = new Body(), back = tone(0x4d5a52), side = tone(0xd2d6cf), belly = tone(0xf2f0e6);
  const paint = (z, s, c) => { const t = s > 0.35 ? back : s > -0.4 ? side : belly, line = Math.abs(s - 0.18) < 0.14 && z < 0.36 ? 0.55 : 1, eye = z > 0.36 && z < 0.43 && Math.abs(s - 0.35) < 0.3 ? 0.12 : 1; return t.map((v) => v * line * eye); };
  b.hull([[0.5, 0.004, 0.006, -0.01], [0.45, 0.03, 0.05, -0.005], [0.39, 0.047, 0.088], [0.28, 0.06, 0.13], [0.1, 0.062, 0.155], [-0.08, 0.05, 0.135], [-0.24, 0.028, 0.08], [-0.35, 0.012, 0.036], [-0.39, 0.006, 0.034]], many(10, 6), paint, tail);
  const fin = tone(0xb9b48c);
  b.fin([[0, 0, -0.37], [0, 0.17, -0.54], [0, 0.03, -0.45], [0, -0.03, -0.45], [0, -0.16, -0.53]], fin, tail);
  b.fin([[0, 0.12, 0.2], [0, 0.21, 0.1], [0, 0.19, -0.1], [0, 0.075, -0.25]], fin, tail);
  b.fin([[0, -0.12, -0.02], [0, -0.2, -0.08], [0, -0.07, -0.25]], fin, tail);
  for (const s of [1, -1]) b.fin([[s * 0.05, -0.03, 0.25], [s * 0.13, -0.08, 0.13], [s * 0.1, -0.1, 0.12]], fin, tail);
  return b;
}
function sharkBody() {
  const b = new Body(), dark = tone(0x5c6058), pale = tone(0xc9c8ba), paint = (z, s) => (s > -0.15 ? dark : pale), bend = (z) => smooth(0.4, -0.5, z) ** 1.6 * 0.9;
  b.hull([[0.5, 0.012, 0.008, 0.006], [0.47, 0.035, 0.02, 0.003], [0.4, 0.056, 0.042], [0.28, 0.068, 0.064], [0.12, 0.07, 0.074], [-0.04, 0.056, 0.062], [-0.2, 0.034, 0.04], [-0.32, 0.018, 0.024], [-0.4, 0.01, 0.016]], many(14, 8), paint, bend);
  b.fin([[0, 0.066, 0.13], [0, 0.11, 0.06], [0, 0.172, 0.0], [0, 0.12, 0.005], [0, 0.066, 0.005]], dark, bend);
  b.fin([[0, 0.012, -0.36], [0, 0.07, -0.44], [0, 0.185, -0.56], [0, 0.08, -0.485], [0, 0.0, -0.43], [0, -0.075, -0.475], [0, -0.012, -0.4]], dark, bend);
  b.fin([[0, 0.034, -0.2], [0, 0.062, -0.25], [0, 0.028, -0.26]], dark, bend);
  for (const s of [1, -1]) b.fin([[s * 0.05, -0.03, 0.24], [s * 0.21, -0.075, 0.08], [s * 0.19, -0.075, 0.07], [s * 0.05, -0.035, 0.13]], dark, bend);
  return b;
}
/** A spotted eagle ray: a disc like two wings, a blunt head, a whip of a tail; 1 is its breadth */
function rayBody() {
  const b = new Body(), n = many(26, 16), m = many(12, 8), back = tone(0x5c5f57), spot = tone(0xdedcc8), pale = tone(0xd4d0c0);
  const front = (u) => 0.27 - 0.36 * Math.pow(u, 1.25) - 0.05 * Math.sin(u * Math.PI), rear = (u) => -0.23 + 0.03 * u - 0.05 * Math.sin(u * Math.PI) + 0.1 * u ** 3;
  for (const top of [1, -1]) {
    const first = b.position.length / 3;
    for (let i = 0; i <= n; i++) {
      const x = (i / n * 2 - 1) * 0.5, u = Math.abs(x) * 2;
      for (let j = 0; j <= m; j++) {
        const v = j / m, z = lerp(front(u), rear(u), v), thick = 0.052 * Math.exp(-u * u * 6) * Math.sin(Math.PI * clamp01(v * 0.96 + 0.02)) ** 0.7 + 0.012 * (1 - u) * Math.sin(Math.PI * v), mark = top > 0 && prand(Math.round(x * 26), Math.round(z * 26), 3) > 0.66;
        b.point([x, thick * top, z], top > 0 ? (mark ? spot : back) : pale, 0, u ** 1.7 * 0.62);
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = first + i * (m + 1) + j, c = a + m + 1; if (top > 0) b.index.push(a, a + 1, c, a + 1, c + 1, c); else b.index.push(a, c, a + 1, a + 1, c, c + 1); }
  }
  b.hull([[0.4, 0.012, 0.01, -0.01], [0.375, 0.045, 0.022, -0.005], [0.32, 0.06, 0.036, 0], [0.24, 0.07, 0.045, 0], [0.1, 0.07, 0.045, 0]], 10, (z, s) => (s > -0.2 ? back : pale), () => 0);
  b.hull([[-0.2, 0.012, 0.012], [-0.5, 0.006, 0.006], [-0.95, 0.003, 0.003], [-1.35, 0.0015, 0.0015]], 5, () => back, (z) => smooth(-0.2, -1.4, z) * 0.35);
  return b;
}

function swimmerMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.42, side: THREE.DoubleSide });
  mat.name = 'Swimmers';
  const at = attribute('aAt', 'vec4'), go = attribute('aGo', 'vec4'), look = attribute('aLook', 'vec4'), flex = attribute('aFlex', 'vec2'); // go: the way it swims and where in the beat of its tail it is; look: tint and how hard it beats
  const f = normalize(go.xyz), right = normalize(cross(vec3(0, 1, 0), f)), up = cross(f, right), out = (v) => right.mul(v.x).add(up.mul(v.y)).add(f.mul(v.z));
  mat.positionNode = Fn(() => {
    const p = positionGeometry.toVar();
    p.x.addAssign(sin(go.w.add(p.z.mul(4.2))).mul(flex.x).mul(look.w).mul(0.13));
    p.y.addAssign(sin(go.w.sub(abs(p.x).mul(2.6))).mul(flex.y).mul(look.w).mul(0.34));
    return out(p).mul(at.w).add(at.xyz);
  })();
  const n = attribute('normal', 'vec3'), swing = cos(go.w.add(positionGeometry.z.mul(4.2))).mul(flex.x).mul(look.w).mul(0.5);
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(varying(out(vec3(n.x, n.y, n.z.sub(n.x.mul(swing)))))));
  mat.colorNode = attribute('aTone', 'vec3').mul(varying(look.xyz));
  return mat;
}

/** Shoals round the dive, which part before the diver; and the ray and the shark, which pass where they are sent */
function createSwimmers() {
  const group = new THREE.Group(), material = swimmerMaterial(), mesh = (body, max, name) => {
    const o = new THREE.Mesh(body.geometry(max), material);
    o.name = name;
    o.frustumCulled = false;
    group.add(o);
    return o;
  };
  const per = many(84, 40), shoals = [
    { tint: [0.92, 1.0, 1.0], size: 0.105, wide: [1.5, 0.65, 1.0], high: 1.35, far: 3.6, pace: 0.34, from: 0.4 },
    { tint: [1.05, 0.86, 0.3], size: 0.17, wide: [1.5, 0.5, 1.2], high: 0.85, far: 5.2, pace: -0.24, from: 2.6 },
    { tint: [0.8, 0.95, 1.05], size: 0.1, wide: [2.4, 0.9, 1.6], high: 3.4, far: 9, pace: 0.2, from: 4.4 }
  ], fish = mesh(fishBody(), per * shoals.length, 'Fish'), all = [];
  const { aAt, aGo, aLook } = fish.geometry.attributes;
  shoals.forEach((s, k) => {
    for (let i = 0; i < per; i++) {
      const r = (q) => prand(i, k, q), a = r(1) * TAU, d = Math.sqrt(r(2)), n = k * per + i;
      all.push({ s, n, off: [Math.cos(a) * d * s.wide[0], (r(3) - 0.5) * 2 * s.wide[1], Math.sin(a) * d * s.wide[2]], x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, beat: r(4) * 6, size: s.size * (0.75 + 0.5 * r(5)), own: r(6) });
      aLook.setXYZW(n, ...s.tint.map((c) => c * (0.8 + 0.35 * r(7))), 1);
    }
  });
  const ray = mesh(rayBody(), 1, 'Ray'), shark = mesh(sharkBody(), 1, 'Shark'), passing = [];
  ray.visible = shark.visible = false;
  let floor = () => -13;
  const put = (o, x, y, z, size, gx, gy, gz, beat, hard) => {
    const a = o.geometry.attributes;
    a.aAt.setXYZW(0, x, y, z, size);
    a.aGo.setXYZW(0, gx, gy, gz, beat);
    a.aLook.setXYZW(0, 1, 1, 1, hard);
    a.aAt.needsUpdate = a.aGo.needsUpdate = a.aLook.needsUpdate = true;
  };
  put(ray, 0, -60, 0, 1, 0, 0, 1, 0, 1);
  put(shark, 0, -60, 0, 1, 0, 0, 1, 0, 1);
  return {
    group, ray, shark,
    get passing() { return passing.length > 0; },
    lay(lay) {
      floor = lay.height;
      passing.length = 0;
      ray.visible = shark.visible = false;
      for (const f of all) { const p = this.middle(f.s, 0); f.x = p[0] + f.off[0]; f.y = p[1] + f.off[1]; f.z = p[2] + f.off[2]; }
    },
    middle(s, time) {
      const a = s.from + time * s.pace / s.far * 2, r = s.far * (1 + 0.22 * Math.sin(time * 0.13 + s.from)), x = CENTRE.x + Math.cos(a) * r, z = CENTRE.z + Math.sin(a) * r;
      return [x, floor(x, z) + s.high + 0.3 * Math.sin(time * 0.21 + s.from), z];
    },
    /** Sends the ray or the shark from one place to another ([x, y, z] in the world), in so many seconds */
    send(which, from, to, seconds, bow = 0) {
      const o = which === 'shark' ? shark : ray;
      o.visible = true;
      passing.push({ o, from: V(...from), to: V(...to), seconds, t: 0, bow, beat: 0, which });
    },
    update(dt, time, eye) {
      const middles = shoals.map((s) => this.middle(s, time)), k = 1 - Math.exp(-dt / 0.55);
      for (const f of all) {
        const m = middles[f.s === shoals[0] ? 0 : f.s === shoals[1] ? 1 : 2], t = time * 0.23 + f.own * 9, tx = m[0] + f.off[0] * (1 + 0.25 * Math.sin(t)), ty = m[1] + f.off[1] * (1 + 0.3 * Math.sin(t * 1.3)), tz = m[2] + f.off[2] * (1 + 0.25 * Math.cos(t * 0.9));
        let ax = (tx - f.x) * 0.9, ay = (ty - f.y) * 0.7, az = (tz - f.z) * 0.9;
        const top = 0.75 + f.own * 0.2, l = Math.hypot(ax, ay, az);
        if (l > top) { ax *= top / l; ay *= top / l; az *= top / l; }
        // Out of the diver's way: aside and a little ahead of him, quick
        const dx = f.x - eye.x, dy = f.y - eye.y, dz = f.z - eye.z, d = Math.hypot(dx, dy, dz) || 1;
        let quick = k;
        if (d < 1.9) { const push = (1.9 - d) * 2.4; ax += dx / d * push; ay += dy / d * push * 0.6; az += dz / d * push; quick = 1 - Math.exp(-dt / 0.13); }
        f.vx += (ax - f.vx) * quick;
        f.vy += (ay - f.vy) * quick;
        f.vz += (az - f.vz) * quick;
        f.x += f.vx * dt;
        f.y = Math.max(f.y + f.vy * dt, m[1] - 2.2);
        f.z += f.vz * dt;
        const speed = Math.hypot(f.vx, f.vy, f.vz);
        f.beat += dt * (5 + speed * 17);
        aAt.setXYZW(f.n, f.x, f.y, f.z, f.size);
        aGo.setXYZW(f.n, f.vx, f.vy * 0.6, f.vz + 1e-4, -f.beat);
      }
      aAt.needsUpdate = aGo.needsUpdate = true;
      for (let i = passing.length - 1; i >= 0; i--) {
        const p = passing[i];
        p.t += dt / p.seconds;
        if (p.t >= 1) { p.o.visible = false; passing.splice(i, 1); continue; }
        const way = _p.copy(p.to).sub(p.from), length = way.length(), a = p.bow * Math.sin(p.t * Math.PI), slope = p.bow * Math.cos(p.t * Math.PI) * Math.PI / length, sx = -way.z / length, sz = way.x / length;
        const beat = p.which === 'shark' ? 2.6 : 1.9;
        p.beat += dt * beat;
        put(p.o, lerp(p.from.x, p.to.x, p.t) + sx * a, Math.max(lerp(p.from.y, p.to.y, p.t), p.low = Math.max((p.low ?? -99) - dt * 0.1, floor(lerp(p.from.x, p.to.x, p.t) + sx * a, lerp(p.from.z, p.to.z, p.t) + sz * a) + (p.which === 'shark' ? 0.75 : 0.5))) + 0.12 * Math.sin(p.t * 9), lerp(p.from.z, p.to.z, p.t) + sz * a, p.which === 'shark' ? 2.3 : 1.35, way.x / length + sx * slope, way.y / length, way.z / length + sz * slope, -p.beat, p.which === 'shark' ? 0.8 : 1);
      }
    }
  };
}

// --- The water itself --------------------------------------------------------------------------------------------------------------------

const toSight = () => { const v = positionWorld.sub(cameraPosition).toVar(), d = length(v).toVar(); return { d, dir: v.div(max(d, 0.001)).toVar() }; };

/** Where there is nothing to see but water */
function domeMesh() {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false });
  mat.name = 'Deep';
  mat.maskNode = Fn(() => { const { d, dir } = toSight(); return wet(dir, d).greaterThan(0.5); })();
  mat.colorNode = Fn(() => { const { dir } = toSight(); return veil(haze(vec3(0), float(400), dir)); })();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 20), mat);
  mesh.name = 'Deep';
  mesh.renderOrder = 4; // (after the sky, before the sea)
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * The surface from below. Within about 49 degrees of straight up the whole sky shows, drawn together into a bright round window (Snell's);
 * beyond, the surface is a mirror of the deep. The waves break both up. hull: { x, z, length, beam } of the boat, whose upper
 * part darkens what one sees through the window beside it
 */
function ceilingMesh(sky, hull) {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  mat.name = 'Ceiling';
  const waves = getWaterWaveTexture(), sun = uniform(V(0, 1, 0)), xz = positionWorld.xz;
  mat.maskNode = Fn(() => { const { d, dir } = toSight(); return wet(dir, d).greaterThan(0.5); })();
  mat.colorNode = Fn(() => {
    const { d, dir } = toSight(), slope = vec2(0).toVar(), rough = float(0.0004).toVar();
    for (const [size, turn, amount] of [[13, 0.4, 0.034], [4.7, 2.3, 0.05], [1.7, 4.4, 0.05]]) {
      const c = Math.cos(turn), s = Math.sin(turn), speed = 0.7 * Math.sqrt(size / 9) / size;
      const at = vec2(xz.x.mul(c).sub(xz.y.mul(s)), xz.x.mul(s).add(xz.y.mul(c))).div(size).add(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(water.clock)), w = texture(waves, at);
      slope.addAssign(vec2(w.x.mul(c).add(w.y.mul(s)), w.y.mul(c).sub(w.x.mul(s))).mul(amount));
      rough.addAssign(max(w.z.sub(dot(w.xy, w.xy)), 0).mul(amount * amount));
    }
    const n = normalize(vec3(slope.x.negate(), 1, slope.y.negate())).toVar(), c = max(dot(dir, n), 0.001).toVar(), k = float(1).sub(float(1).sub(c.mul(c)).mul(1.777)).toVar(), root = sqrt(max(k, 0)).toVar();
    const out = normalize(dir.mul(1.333).add(n.mul(root.sub(c.mul(1.333))))).toVar(), soft = sqrt(rough).mul(0.9).add(0.012);
    const open = smoothstep(soft.negate(), soft, k).mul(float(1).sub(pow(float(1).sub(root), 5).mul(0.98)).mul(0.98)).toVar();
    // Through the window: the sky, the sun shivered into sparks, and the boat's side
    const through = pmremTexture(sky.envRenderTarget.texture, vec3(out.x, max(out.y, 0.02), out.z), float(0.1)).rgb.mul(1.15).toVar(), near = max(dot(out, sun), 0).toVar();
    through.addAssign(vec3(1.0, 0.95, 0.85).mul(pow(near, 900).mul(70).add(pow(near, 90).mul(3.2)).add(pow(near, 12).mul(0.45))));
    const side = float(0).toVar();
    for (const high of [0.35, 0.95]) {
      const q = xz.add(out.xz.mul(high).div(max(out.y, 0.06))).sub(vec2(hull.x, hull.z)), along = abs(q.x.div(hull.length * 0.56)), across = abs(q.y.div(hull.beam * (0.5 + high * 0.12)));
      side.assign(max(side, smoothstep(0.04, -0.1, across.sub(float(1).sub(along.mul(along).mul(along))))));
    }
    through.assign(mix(through, vec3(0.05, 0.035, 0.025), side.mul(0.94)));
    const back = dir.sub(n.mul(c.mul(2))).toVar(), mirror = waterLight(normalize(vec3(back.x, min(back.y, -0.02), back.z))).mul(1.12);
    return veil(haze(mix(mirror, through, open), d, dir));
  })();
  const mesh = new THREE.Mesh(new THREE.RingGeometry(0, 295, 48, 5).rotateX(Math.PI / 2), mat);
  mesh.name = 'Ceiling';
  mesh.frustumCulled = false;
  mesh.userData.sun = sun;
  return mesh;
}

/** The corner of a small flat thing that always faces the eye */
const facing = (corner) => cameraWorldMatrix.mul(vec4(corner.x, corner.y, 0, 0)).xyz;

/** Leaves the normals of what lies behind as they are, or the shading of corners draws a dark ring round every speck */
const flatless = (mat) => { if (!PHONE) mat.mrtNode = mrt({ normal: vec4(0) }); };

/** What drifts in the water: specks at every distance, those close to the eye large and out of focus */
function snowMesh() {
  const count = many(900, 380), box = 9, g = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1), seeds = new Float32Array(count * 4), rand = mulberry32(9);
  for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, plane.attributes[name]);
  g.setIndex(plane.index);
  for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  g.instanceCount = count;
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  mat.name = 'Snow';
  const seed = attribute('aSeed', 'vec4'), t = water.clock;
  const middle = Fn(() => {
    const p = seed.xyz.mul(box).add(vec3(sin(t.mul(0.31).add(seed.w.mul(40))).mul(0.12), t.mul(seed.w.mul(-0.02).sub(0.008)), cos(t.mul(0.27).add(seed.w.mul(70))).mul(0.12))).add(vec3(water.stream.x, 0, water.stream.y));
    return mod(p.sub(cameraPosition).add(box / 2), box).sub(box / 2);
  })().toVar('snowAt');
  const far = length(middle), blur = smoothstep(1.3, 0.25, far), size = seed.w.mul(seed.w).mul(0.0034).add(0.0021).mul(blur.mul(blur).mul(3.4).add(1));
  mat.positionNode = middle.add(cameraPosition).add(facing(positionGeometry.xy.mul(size).mul(2)));
  const shown = varying(float(0.75).div(blur.mul(blur).mul(9).add(1)).mul(smoothstep(4.4, 2.0, far)).mul(smoothstep(0.14, 0.3, far)).mul(smoothstep(0.02, 0.3, water.level.sub(middle.y.add(cameraPosition.y)))));
  const r = length(uv().sub(0.5)).mul(2);
  mat.colorNode = Fn(() => veil(mix(waterLight(vec3(0, 0.6, 0.8)), vec3(0.9, 1.1, 1.0), 0.35).mul(1.25)))();
  mat.maskNode = r.lessThan(1);
  mat.opacityNode = smoothstep(1.0, 0.35, r).mul(shown);
  flatless(mat);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Snow';
  mesh.frustumCulled = false;
  mesh.renderOrder = 20;
  return mesh;
}

/** Air: rises, wavers, flattens and grows. burst(at, how many, how wide, how large) */
function createBubbles() {
  const count = many(190, 90), g = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1), at = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
  for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, plane.attributes[name]);
  g.setIndex(plane.index);
  at.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aAt', at);
  g.instanceCount = count;
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false }), b = attribute('aAt', 'vec4');
  mat.name = 'Bubbles';
  mat.positionNode = b.xyz.add(facing(positionGeometry.xy.mul(vec2(1.12, 0.86)).mul(b.w).mul(2)));
  const p = uv().sub(0.5).mul(2), r = length(p).toVar(), { d, dir } = toSight();
  // A drop of air shows the bright surface in its upper half, the deep in the lower one, and shines at its rim
  mat.colorNode = Fn(() => {
    const light = mix(waterLight(vec3(0, -0.4, 0.9)).mul(0.8), waterLight(vec3(0, 1, 0)).mul(1.5).add(0.25), smoothstep(-0.35, 0.75, p.y.add(r.mul(0.2)))), glint = smoothstep(0.28, 0.06, length(p.sub(vec2(0.18, 0.5))));
    return veil(haze(light.add(glint.mul(3.5)), d, dir));
  })();
  mat.opacityNode = smoothstep(1.0, 0.9, r).mul(pow(r, 5).mul(0.65).add(0.2).add(smoothstep(0.1, 0.9, p.y).mul(0.3))).mul(step(0.0001, varying(b.w))).mul(smoothstep(0.2, 0.5, d));
  mat.maskNode = r.lessThan(1);
  flatless(mat);
  const mesh = new THREE.Mesh(g, mat), list = Array.from({ length: count }, (_, i) => ({ i, x: 0, y: 0, z: 0, size: 0, life: 0, turn: i * 1.7, up: 0 }));
  mesh.name = 'Bubbles';
  mesh.frustumCulled = false;
  mesh.renderOrder = 21;
  let next = 0;
  return {
    mesh,
    burst(p, n, wide, size = 0.008, delay = 0) {
      for (let k = 0; k < n; k++) {
        const o = list[next = (next + 1) % count], r = Math.random;
        Object.assign(o, { x: p.x + (r() - 0.5) * wide * 2, y: p.y + (r() - 0.5) * wide * 1.4, z: p.z + (r() - 0.5) * wide * 2, size: size * (0.35 + r() ** 3 * 1.6), life: 9, up: 0.2, wait: delay * r() });
      }
    },
    update(dt, level) {
      for (const o of list) {
        if (o.life <= 0) { if (o.size) { o.size = 0; at.setW(o.i, 0); } continue; }
        if (o.wait > 0) { o.wait -= dt; at.setW(o.i, 0); continue; }
        o.life -= dt;
        o.up += (0.22 + 9 * o.size - o.up) * Math.min(1, dt * 5);
        o.turn += dt * (5 + o.up * 9);
        o.x += Math.sin(o.turn) * dt * 0.07;
        o.z += Math.cos(o.turn * 0.83) * dt * 0.07;
        o.y += o.up * dt;
        o.size *= 1 + dt * 0.035;
        if (o.y > level - 0.02) o.life = 0;
        at.setXYZW(o.i, o.x, o.y, o.z, o.life > 0 ? o.size : 0);
      }
      at.needsUpdate = true;
    }
  };
}

// --- Ropes -----------------------------------------------------------------------------------------------------------------------------------

/** Ropes between two points, all of them one mesh. set(i, from, to, sag: how far its middle hangs aside, radius) */
function createRopes(count) {
  const steps = 22, sides = many(7, 5), g = new THREE.InstancedBufferGeometry(), position = [], index = [];
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= sides; j++) position.push(Math.cos(j / sides * TAU), Math.sin(j / sides * TAU), i / steps);
  for (let i = 0; i < steps; i++) for (let j = 0; j < sides; j++) { const a = i * (sides + 1) + j, c = a + sides + 1; index.push(a, c, a + 1, a + 1, c, c + 1); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(position, 3));
  g.setIndex(index);
  const make = (name, n) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(count * n), n); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(name, a); return a; };
  const from = make('aFrom', 3), to = make('aTo', 3), hang = make('aHang', 4);
  g.instanceCount = count;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.92 });
  mat.name = 'Ropes';
  const A = attribute('aFrom', 'vec3'), B = attribute('aTo', 'vec3'), H = attribute('aHang', 'vec4'), t = positionGeometry.z;
  const way = normalize(B.sub(A).add(H.xyz.mul(float(4).sub(t.mul(8)))).add(vec3(0, 1e-5, 0))), side = normalize(cross(way, select(abs(way.y).greaterThan(0.8), vec3(1, 0, 0), vec3(0, 1, 0)))), up = cross(side, way);
  const round = side.mul(positionGeometry.x).add(up.mul(positionGeometry.y));
  mat.positionNode = mix(A, B, t).add(H.xyz.mul(t.mul(float(1).sub(t)).mul(4))).add(round.mul(H.w));
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(varying(round)));
  const along = varying(t.mul(length(B.sub(A)))), turn = varying(positionGeometry.xy);
  mat.colorNode = Fn(() => {
    const twist = abs(fract(along.mul(17).add(turn.x.mul(0.35)).add(turn.y.mul(0.2))).sub(0.5)).mul(2), seen = smoothstep(0.05, 0.01, fwidth(along)), n = tableNoise(vec2(along.mul(7), turn.x));
    return mix(color(0x6b5534), color(0xa88c5c), mix(float(0.55), smoothstep(0.1, 0.7, twist), seen).mul(n.x.mul(0.5).add(0.6)));
  })();
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Ropes';
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  return {
    mesh,
    set(i, a, b, sag = null, radius = 0.009) {
      from.setXYZ(i, a.x, a.y, a.z);
      to.setXYZ(i, b.x, b.y, b.z);
      hang.setXYZW(i, sag?.x || 0, sag?.y || 0, sag?.z || 0, radius);
      from.needsUpdate = to.needsUpdate = hang.needsUpdate = true;
    }
  };
}

/** The sinker a diver stands on: a pierced stone, a loop of rope over it for the foot; its hole is the origin */
function stoneGeometry() {
  const g = new Growth(), n = many(9, 7), rope = { tint: tone(0xa48a5c), sort: SORT.rope };
  g.sheet(n, many(14, 10), (u, v) => {
    const a = -u * TAU, y = lerp(-0.235, 0.015, v), r = 0.08 * Math.pow(Math.sin(Math.PI * clamp01(v * 0.94 + 0.03)), 0.42) * (1.08 - 0.35 * v) * (1 + 0.05 * Math.sin(a * 3 + v * 4));
    return [Math.cos(a) * r, y, Math.sin(a) * r * 0.82];
  }, { tint: tone(0x9a907c), sort: SORT.sinker });
  g.stalk(Array.from({ length: 13 }, (_, i) => { const a = i / 12 * TAU - Math.PI / 2; return [Math.cos(a) * 0.085, 0.13 + Math.sin(a) * 0.145, 0.004 * Math.sin(a * 2)]; }), () => 0.0062, 6, rope);
  return g.geometry();
}

const BAG = { wide: 0.098, deep: 0.27 };
const bagAt = (v) => BAG.wide * (v < 0.42 ? 1 + 0.26 * Math.sin(v / 0.42 * Math.PI / 2) : 1.26 * Math.sqrt(Math.max(0, 1 - ((v - 0.42) / 0.58) ** 2))); // its half width, from the hoop (0) down to the bottom (1)

/** The diver's bag (diyin): a net of coir on a hoop, round his neck. Its hoop is the origin, it hangs down along -y */
function bagMesh(material) {
  const g = new Growth(), cord = { tint: tone(0xb0956a), sort: SORT.rope }, n = many(15, 11), steps = 9;
  g.stalk(Array.from({ length: 25 }, (_, i) => { const a = i / 24 * TAU; return [Math.cos(a) * BAG.wide, 0.004 * Math.sin(a * 2), Math.sin(a) * BAG.wide]; }), (v) => 0.0062 + 0.0008 * Math.sin(v * 160), 6, cord);
  for (const way of [1, -1]) {
    for (let k = 0; k < n; k++) {
      g.stalk(Array.from({ length: steps + 1 }, (_, i) => { const v = i / steps, a = (k + way * v * 3.1) / n * TAU, r = bagAt(v) + 0.001 * way; return [Math.cos(a) * r, -v * BAG.deep, Math.sin(a) * r]; }), () => 0.0016, 3, cord);
    }
  }
  const mesh = new THREE.Mesh(g.geometry(), material);
  mesh.name = 'Bag';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  return mesh;
}

/** Where the shell number k lies in the bag (its own metres) */
function inBag(k, out, turn) {
  const layer = Math.floor(k / 4), v = Math.max(0.1, 0.66 - layer * 0.125), a = k * 2.4 + layer, r = Math.max(0, bagAt(v) - 0.038) * (0.55 + 0.45 * prand(k, 3));
  turn.setFromEuler(_e.set(prand(k, 1) * 2.4 - 1.2, a, prand(k, 2) * 2 - 1, 'YXZ'));
  return out.set(Math.cos(a) * r, -v * BAG.deep, Math.sin(a) * r);
}

/** Everything of the bank. hull: { x, z, length, beam } of the boat overhead */
function createBank({ sky, hull }) {
  const group = new THREE.Group(), below = new THREE.Group(), reef = lifeMaterial(), life = createLife(reef), bed = bedMesh(), oysters = createOysters(), swimmers = createSwimmers();
  const dome = domeMesh(), ceiling = ceilingMesh(sky, hull), snow = snowMesh(), bubbles = createBubbles(), ropes = createRopes(18), bag = bagMesh(reef);
  const stones = new THREE.InstancedMesh(stoneGeometry(), reef, 5);
  stones.name = 'Stones';
  stones.frustumCulled = false;
  stones.castShadow = stones.receiveShadow = true;
  stones.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  for (let i = 0; i < stones.count; i++) stones.setColorAt(i, _c.setHex(0xffffff));
  below.add(bed, life.group, swimmers.group, dome, ceiling, snow, bubbles.mesh);
  group.add(below, oysters.mesh, ropes.mesh, stones, bag);
  group.name = 'Bank';
  ceiling.userData.sun.value.copy(sky.sunLight.position).normalize();
  // The sun as it stands seen from under the surface
  const s = ceiling.userData.sun.value, k = Math.hypot(s.x, s.z) / 1.333;
  water.sun.value.set(s.x / 1.333, Math.sqrt(1 - k * k), s.z / 1.333);
  const it = {
    group, below, life, oysters, swimmers, bubbles, ropes, stones, bag, dome, ceiling, swell, drift,
    lay: null,
    /** Another mooring: { deep, seed, rock, shells } */
    moor(place) {
      it.lay = layOf(place);
      bed.userData.lay(it.lay);
      life.lay(it.lay, place.seed);
      oysters.lay(it.lay, place.seed, place.shells, life.solids);
      swimmers.lay(it.lay);
    },
    height: (x, z) => it.lay.height(x, z),
    /** The same with the larger stones and corals, for whatever must not pass through them */
    ground(x, z) {
      let y = it.lay.height(x, z);
      for (const s of life.solids) { const far = Math.hypot(s.x - x, s.z - z) / s.r; if (far < 1) y = Math.max(y, lerp(y, s.top, Math.sqrt(1 - far * far))); }
      return y;
    },
    setStone(i, x, y, z, turn = 0, tip = 0) {
      stones.setMatrixAt(i, _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(tip, turn, 0, 'YXZ')), _s.set(1, 1, 1)));
      stones.instanceMatrix.needsUpdate = true;
    },
    /** eye: where the camera is */
    update(dt, elapsed, eye) {
      dome.position.copy(eye);
      ceiling.position.set(eye.x, water.level.value, eye.z);
      swimmers.update(dt, elapsed, eye);
      bubbles.update(dt, water.level.value);
    }
  };
  return it;
}

export { createBank, inBag, CENTRE };
