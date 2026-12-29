import * as THREE from 'three/webgpu';
import {
  Fn, abs, atan, attribute, cameraPosition, cameraViewMatrix, cameraWorldMatrix, color, cos, cross, diffuseColor, dot, float, floor, fract, frontFacing, fwidth, length, max, min, mix, mod, mrt, normalView, normalize,
  pmremTexture, positionGeometry, positionLocal, positionView, positionWorld, pow, property, select, sin, smoothstep, sqrt, step, texture, uniform, uv, varying, normalGeometry, normalWorldGeometry, vec2, vec3, vec4
} from 'three/tsl';
import { getWaterWaveTexture, skyUniforms, tableNoise } from './engine/shading.js';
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
  // Reef in dark patches with lanes of pale sand winding between them, and a clearing of sand where the stone lands
  const rock = (x, z) => {
    const d = Math.hypot(x - CENTRE.x, z - CENTRE.z), whole = smooth(0.56 - much * 0.26, 0.66 - much * 0.26, layers((x + ox) * 0.17, (z + oz) * 0.17, 11, 3) + 0.13 * Math.exp(-((d - 3.2) ** 2) / 5));
    const lane = Math.abs(layers((x + ox) * 0.3 + 9, (z + oz) * 0.3, 91, 2) - 0.5) + 0.05 * (valueNoise((x + ox) * 1.6, (z + oz) * 1.6, 95) - 0.5);
    return whole * smooth(0.018, 0.075, lane) * smooth(0.45, 1.25, d + 0.5 * (valueNoise(x * 1.3 + ox, z * 1.3, 97) - 0.5));
  };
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
const relief = (height, most = 0.8, plain = normalView, step = null) => Fn(() => { // (step: how much it rises from one point of the picture to the next, where one knows it better than from the picture)
  const n = vec3(plain).toVar(), h = float(height).toVar(), dx = positionView.dFdx().toVar(), dy = positionView.dFdy().toVar(), r1 = dy.cross(n).toVar(), r2 = n.cross(dx).toVar(), det = dx.dot(r1).toVar();
  const slope = (step ? step.x : h.dFdx()).mul(r1).add((step ? step.y : h.dFdy()).mul(r2)).mul(det.sign()).div(max(abs(det), 1e-12)).toVar();
  return normalize(n.sub(slope.mul(min(1, float(most).div(max(length(slope), 1e-6))))));
})();

/** Where a thing under water asks the shadow map for the sun: a hand's breadth above itself. At its own edges it would else show the squares of the map, and water blurs the shadows of small things anyway */
const unshaded = () => positionWorld.add(normalWorldGeometry.mul(0.02)).add(vec3(0, 0.05, 0));

/** Noise without the squares of a single table: two of them, turned against each other (four numbers around 0.5) */
const clouds = (p) => tableNoise(p).mul(0.56).add(tableNoise(vec2(p.x.mul(1.34).sub(p.y.mul(1.71)), p.x.mul(1.71).add(p.y.mul(1.34))).add(7.3)).mul(0.44));

/**
 * A piece of the bottom seen from straight above, thrown together once and laid over the whole bank: dead shells, broken coral and
 * stones on one another with weed between them, or (sand) coarse sand with bits of shell in it. In r how light, in g how much weed,
 * in b how much pink lime and rust, in a the height, of 6 cm. `size` metres of it make one tile
 */
const HIGH = 0.06;
function strewn(size, seed, sand) {
  const n = many(1024, 512), wrap = n - 1, k = n / size, H = new Float32Array(n * n), light = new Float32Array(n * n), weed = new Float32Array(n * n), rust = new Float32Array(n * n), rand = mulberry32(seed);
  /** Noise that tiles, `cells` to a side, added to a layer */
  const cloud = (out, cells, amount) => {
    const grid = Float32Array.from({ length: cells * cells }, () => rand() - 0.5), at = new Uint16Array(n), on = new Float32Array(n);
    for (let i = 0; i < n; i++) { const q = i / n * cells, f = q - Math.floor(q); at[i] = Math.floor(q); on[i] = f * f * (3 - 2 * f); }
    for (let j = 0; j < n; j++) {
      const r = at[j] * cells, q = (at[j] + 1) % cells * cells, v = on[j];
      for (let i = 0; i < n; i++) { const c = at[i], d = c + 1 === cells ? 0 : c + 1, u = on[i], top = grid[r + c] + (grid[r + d] - grid[r + c]) * u, low = grid[q + c] + (grid[q + d] - grid[q + c]) * u; out[j * n + i] += (top + (low - top) * v) * amount * 2; }
    }
  };
  /** One piece, a by b metres in half, with an uneven outline, tipped; whatever lies higher covers it. bowl: a shell with its inside up */
  const piece = (a, b, high, tone, green, red, bowl) => {
    const x = Math.floor(rand() * n), y = Math.floor(rand() * n), turn = rand() * TAU, c = Math.cos(turn), q = Math.sin(turn), r = Math.ceil(Math.max(a, b) * k * 1.2), h1 = rand() * 6, h2 = rand() * 6, tx = (rand() - 0.5) * high * 0.9, ty = (rand() - 0.5) * high * 0.9, base = H[y * n + x] - high * 0.18, rays = rand() < 0.5 ? 0 : 0.1;
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) {
        const u = (i * c + j * q) / (a * k), v = (j * c - i * q) / (b * k), e = Math.sqrt(u * u + v * v) * (1 + 0.15 * Math.sin(u * 3.3 + h1) + 0.13 * Math.sin(v * 4.7 + h2));
        if (e >= 1) continue;
        const h = base + high * (bowl ? 0.3 + 0.7 * e * e : Math.sqrt(1 - e * e * e)) + tx * u + ty * v, at = ((y + j) & wrap) * n + ((x + i) & wrap);
        if (h <= H[at]) continue;
        H[at] = h;
        light[at] = tone * (1 + 0.09 * Math.sin(e * 21 + h1) + rays * Math.sin(Math.atan2(v, u + 0.9) * 26)) * (bowl ? 0.72 + 0.34 * e : 1);
        weed[at] *= green;
        rust[at] = red;
      }
    }
  };
  light.fill(sand ? 0.56 : 0.36);
  for (const [cells, amount] of sand ? [[9, 0.05], [90, 0.05], [340, 0.12]] : [[7, 0.1], [40, 0.1], [160, 0.12], [350, 0.12]]) cloud(light, cells, amount);
  for (const [cells, amount] of sand ? [[8, 0.002], [150, 0.0012]] : [[5, 0.012], [17, 0.008], [60, 0.005], [170, 0.0024]]) cloud(H, cells, amount);
  const many2 = (count) => Math.round(count * size * size), any = (from, to, more = 1) => from + (to - from) * rand() ** more;
  if (sand) {
    for (let i = 0; i < many2(2300); i++) piece(any(0.0016, 0.005, 2), any(0.0012, 0.003, 2), any(0.0008, 0.0024), rand() < 0.22 ? any(0.12, 0.35) : any(0.62, 1), 0, rand() < 0.12 ? 0.6 : 0, false);
    for (let i = 0; i < many2(34); i++) { const a = any(0.006, 0.019, 2); piece(a, a * any(0.55, 0.95), a * 0.3, any(0.55, 1), 0, rand() < 0.25 ? 0.5 : 0, rand() < 0.45); }
  } else {
    cloud(weed, 6, 0.55); cloud(weed, 15, 0.4); cloud(weed, 48, 0.3);
    for (let i = 0; i < weed.length; i++) weed[i] = smooth(-0.24, 0.2, weed[i]);
    cloud(rust, 9, 0.6); cloud(rust, 32, 0.5);
    for (let i = 0; i < rust.length; i++) rust[i] = smooth(0.16, 0.42, rust[i]);
    for (let i = 0; i < many2(20); i++) piece(any(0.026, 0.06, 1.6), any(0.016, 0.04, 1.6), any(0.016, 0.034), any(0.24, 0.46), 0.95, rand() < 0.3 ? 0.55 : 0, false);
    for (let i = 0; i < many2(280); i++) { const a = any(0.007, 0.026, 2.4), shell = rand() < 0.34; piece(a, a * any(0.3, 0.9), a * any(0.4, 0.75), shell ? any(0.4, 0.9, 1.5) : any(0.2, 0.52), shell ? 0.2 : 0.8, rand() < 0.28 ? any(0.3, 0.9) : 0, shell && rand() < 0.5); }
    for (let i = 0; i < many2(2300); i++) { const a = any(0.0022, 0.008, 1.8); piece(a, a * any(0.4, 0.95), a * 0.4, rand() < 0.2 ? any(0.55, 1) : any(0.14, 0.5), 0.45, rand() < 0.16 ? 0.7 : 0, false); }
    // Threads of weed, thick where it grows, combed roughly one way
    for (let i = 0; i < many2(30000); i++) {
      const x = rand() * n, y = rand() * n, there = weed[Math.floor(y) * n + Math.floor(x)];
      if (rand() > there * 1.1) continue;
      const a = rand() * TAU, l = any(0.004, 0.015) * k, tone = any(0.2, 0.75, 1.5), up = any(0.002, 0.007), low = H[Math.floor(y) * n + Math.floor(x)];
      for (let t = 0; t < l; t++) { const at = (Math.floor(y + Math.sin(a) * t) & wrap) * n + (Math.floor(x + Math.cos(a + t * 0.03) * t) & wrap); H[at] = Math.max(H[at], low + up * t / l); light[at] = tone * (0.6 + 0.6 * t / l); weed[at] = 1; }
    }
  }
  // Light finds its way badly into whatever lies lower than its surroundings
  const wide = new Float32Array(n * n), half = new Float32Array(n * n), r = Math.round(0.009 * k);
  for (let j = 0; j < n; j++) { let sum = 0; for (let i = -r; i <= r; i++) sum += H[j * n + (i & wrap)]; for (let i = 0; i < n; i++) { half[j * n + i] = sum; sum += H[j * n + ((i + r + 1) & wrap)] - H[j * n + ((i - r) & wrap)]; } }
  for (let i = 0; i < n; i++) { let sum = 0; for (let j = -r; j <= r; j++) sum += half[(j & wrap) * n + i]; for (let j = 0; j < n; j++) { wide[j * n + i] = sum / (2 * r + 1) ** 2; sum += half[((j + r + 1) & wrap) * n + i] - half[((j - r) & wrap) * n + i]; } }
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const cave = clamp01((wide[i] - H[i]) / 0.006), crest = clamp01((H[i] - wide[i]) / 0.012);
    data[i * 4] = clamp01(light[i] * (1 - 0.86 * cave) * (1 + 0.3 * crest)) * 255;
    data[i * 4 + 1] = weed[i] * 255;
    data[i * 4 + 2] = clamp01(rust[i]) * 255;
    data[i * 4 + 3] = clamp01(H[i] / HIGH + 0.3) * 255;
  }
  const map = new THREE.DataTexture(data, n, n);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = many(8, 4);
  map.needsUpdate = true;
  return map;
}
let _reef = null, _sand = null;
const reefMap = () => (_reef ??= strewn(1.5, 401, false)), sandMap = () => (_sand ??= strewn(1.1, 402, true));

/** Old reef as strewn() has it, in its colours: lime and dead shell, weed, pink crusts */
const crusted = (m) => {
  const c = mix(color(0x3a3122), color(0xd8c8a6), m.r).toVar();
  c.assign(mix(c, mix(color(0x4a2f2c), color(0xc78c86), m.r), m.b.mul(0.55)));
  return mix(c, mix(color(0x1f1c0c), color(0x9a8646), m.r.mul(1.25)), m.g.mul(0.82));
};

function bedMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.95 });
  mat.name = 'SeaBed';
  const p = positionWorld.xz.toVar(), rock = attribute('aRock', 'float'), spin = (a, v = p) => { const c = Math.cos(a), s = Math.sin(a); return vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c))); }, rises = property('vec2', 'vBedRises');
  const both = Fn(() => {
    const px = max(fwidth(p.x), fwidth(p.y)), near = smoothstep(0.006, 0.0012, px).toVar(), mid = smoothstep(0.12, 0.02, px).toVar();
    const broad = tableNoise(p.mul(0.31)).toVar(), patch = clouds(p.mul(1.7)).toVar(), bent = broad.xy.sub(0.5).mul(0.5);
    // The same strewn piece three times: as it is, much larger for what one sees from above, and small for what lies under the eyes
    const a = texture(reefMap(), p.add(bent).div(1.5)).toVar(), wide = texture(reefMap(), spin(2.1).sub(bent).div(6.3)).toVar(), fine = texture(reefMap(), spin(0.9).div(0.47)).toVar();
    const s = texture(sandMap(), p.add(bent).div(1.1)).toVar(), grit = texture(sandMap(), spin(1.2).div(0.31)).toVar();
    const rise = a.a.sub(0.3).add(wide.a.sub(0.3).mul(0.7)).toVar();
    // The sand lies in the hollows, and the higher pieces look out of it
    const crust = smoothstep(0.36, 0.47, rock.add(rise.mul(0.75)).add(patch.y.sub(0.5).mul(0.42))).toVar();
    const way = p.x.mul(0.86).add(p.y.mul(0.5)).add(broad.x.mul(1.6)).add(patch.x.mul(0.3)), wave = abs(fract(way.mul(4.6)).sub(0.5)).mul(2).toVar(), ripple = wave.mul(wave).mul(float(3).sub(wave.mul(2))).mul(smoothstep(0.75, 0.3, broad.z)).toVar();
    const sand = mix(color(0x75664a), color(0xf0e4c6), s.r.add(grit.r.sub(0.55).mul(near).mul(0.7)).add(ripple.mul(0.16)).sub(0.09)).toVar();
    // (coarse dark grain and broken shell gather in the troughs of the ripples, the fine pale sand lies on their backs)
    sand.assign(mix(sand, mix(color(0x5a4a34), color(0xc4b18c), grit.r.mul(1.2).sub(0.1).add(s.r.sub(0.55))), ripple.oneMinus().pow(2).mul(mid).mul(smoothstep(0.8, 0.45, broad.z)).mul(0.55)));
    sand.assign(mix(sand, sand.mul(color(0xc98f84)).mul(1.2), max(s.b, grit.b.mul(near).mul(0.6)).mul(0.6)));
    sand.assign(mix(sand, color(0x8d7c50), smoothstep(0.5, 0.78, patch.w.mul(0.6).add(broad.y.mul(0.4))).mul(0.3))); // a film of weed
    const stone = crusted(a).mul(fine.r.sub(0.36).mul(near).mul(1.3).add(1)).mul(wide.r.mul(1.7).add(0.3)).mul(smoothstep(0.12, 0.5, wide.a).mul(0.5).add(0.62)).toVar();
    // Whole patches lie under weed, others are bare and pale
    stone.assign(mix(stone, stone.mul(color(0x9a8a4a)).mul(1.15), smoothstep(0.45, 0.68, patch.x.mul(0.55).add(wide.g.mul(0.35)).add(0.1)).mul(0.75)));
    stone.assign(mix(stone, stone.mul(1.25).add(vec3(0.05, 0.042, 0.03)), smoothstep(0.62, 0.85, patch.z.add(a.r.sub(0.36).mul(0.5))).mul(0.6)));
    // Seen from further off the reef is a dark shape on the pale sand, darkest where the weed is thick, with bald heads of lime in it
    const thick = smoothstep(0.4, 0.62, broad.x.mul(0.6).add(patch.w.mul(0.4))).toVar();
    stone.mulAssign(mix(vec3(1.28, 1.2, 1.08), vec3(0.62, 0.58, 0.42), thick));
    // Crusts as wide as a hand or two lie on it, each with its own ragged edge: pink lime, ochre and rust sponges
    const rag = a.r.sub(0.36).mul(0.3).add(fine.r.sub(0.36).mul(near).mul(0.24)).toVar(), skin = clouds(p.mul(2.9).add(3.1)).toVar(), lies = (of, from, to, amount, least = 0.59) => stone.assign(mix(stone, mix(color(from), color(to), a.r.mul(0.9).add(fine.r.sub(0.36).mul(near).mul(0.5)).add(skin.w.sub(0.5).mul(0.6))), smoothstep(least, least + 0.05, of.add(rag)).mul(amount)));
    lies(skin.x, 0x6a363a, 0xd9a09a, 0.72); lies(skin.y, 0x6b3f17, 0xd29a50, 0.62); lies(skin.z, 0x7d7458, 0xcfc4a4, 0.5, 0.67);
    const tone = mix(sand, stone.mul(1.22), crust).mul(broad.w.mul(0.35).add(0.82)).toVar();
    tone.mulAssign(smoothstep(0.0, 0.16, abs(crust.sub(0.22))).mul(0.32).add(0.68)); // (where the two meet, the sand lies in the shade)
    const seen = smoothstep(0.012, 0.0015, px).mul(0.42).add(0.04).toVar();
    const heap = (hs, hg, ripples, ha, hw, hf, knolls, k) => mix(ripples.mul(0.03).mul(mid).add(hs.mul(HIGH)).add(hg.mul(near).mul(HIGH * 0.2)), ha.mul(HIGH * 1.6).add(hw.mul(HIGH * 5)).add(hf.mul(near).mul(HIGH * 0.24)).add(knolls.mul(0.05)).add(0.02), k);
    if (PHONE) return vec4(tone, seen.mul(heap(s.a, grit.a, ripple, a.a, wide.a, fine.a, patch.y, crust)));
    // The slope from the heights at this point, one to the right and one below, all worked out here: taken from the picture it comes in squares of two by two points
    const gx = p.dFdx().toVar(), gy = p.dFdy().toVar(), tall = (q) => {
      const of = (map, at, size, turn = 0) => texture(map, at.div(size)).grad(spin(turn, gx).mul(1.5 / size), spin(turn, gy).mul(1.5 / size)).a.toVar(), c = clouds(q.mul(1.7)).toVar();
      const ha = of(reefMap(), q.add(bent), 1.5), hw = of(reefMap(), spin(2.1, q).sub(bent), 6.3, 2.1), w = abs(fract(q.x.mul(0.86).add(q.y.mul(0.5)).add(broad.x.mul(1.6)).add(c.x.mul(0.3)).mul(4.6)).sub(0.5)).mul(2).toVar();
      const k = smoothstep(0.36, 0.47, rock.add(ha.sub(0.3).add(hw.sub(0.3).mul(0.7)).mul(0.75)).add(c.y.sub(0.5).mul(0.42)));
      return heap(of(sandMap(), q.add(bent), 1.1), of(sandMap(), spin(1.2, q), 0.31, 1.2), w.mul(w).mul(float(3).sub(w.mul(2))).mul(smoothstep(0.75, 0.3, broad.z)), ha, hw, of(reefMap(), spin(0.9, q), 0.47, 0.9), c.y, k);
    };
    rises.assign(vec2(tall(p.add(gx)), tall(p.add(gy))).sub(tall(p)).mul(seen));
    return vec4(tone, 0);
  })().toVar();
  mat.colorNode = both.xyz;
  mat.receivedShadowPositionNode = unshaded();
  mat.normalNode = relief(both.w, 0.5, normalView, PHONE ? null : rises);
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
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) { const p = f(j / columns, i / rows); this.point(p, typeof tint === 'function' ? tint(j / columns, i / rows, p) : tint, sway(p), typeof sort === 'function' ? sort(j / columns, i / rows) : sort); }
    for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) { const a = first + i * (columns + 1) + j, b = a + 1, c = a + columns + 1; this.index.push(a, b, c, b, c + 1, c); }
  }

  /** A round stalk through points; its sides are carried along the bends, so that it does not wring itself */
  stalk(points, radius, sides, options) {
    const P = points.map((p) => V(...p)), n = P.length, ways = P.map((_, i) => P[Math.min(n - 1, i + 1)].clone().sub(P[Math.max(0, i - 1)]).normalize()), beside = [V(ways[0].y, -ways[0].x, 0.01).normalize()];
    for (let i = 1; i < n; i++) beside.push(beside[i - 1].clone().addScaledVector(ways[i], -beside[i - 1].dot(ways[i])).normalize());
    this.sheet(n - 1, sides, (u, v) => {
      const i = Math.round(v * (n - 1)), side = beside[i], up = ways[i].clone().cross(side), a = -u * TAU, r = radius(v);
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

/** n points on a smooth line through a few given ones */
const curve = (points, n) => new THREE.CatmullRomCurve3(points.map((p) => V(...p)), false, 'centripetal').getPoints(n - 1).map((p) => p.toArray());

/** A head of coral as Porites builds it: round lobes grown into one another, flat below */
const lobes = (g, rows, columns, seed, options) => {
  const rand = mulberry32(seed), balls = Array.from({ length: 15 }, (_, i) => { const y = 0.05 + 0.92 * ((i + 0.5) / 15), a = i * 2.4 + rand() * 0.7, r = Math.sqrt(1 - y * y) * (0.5 + rand() * 0.14); return [Math.cos(a) * r, y * (0.34 + rand() * 0.16), Math.sin(a) * r, 0.27 + rand() * 0.14]; });
  g.sheet(rows, columns, (u, v) => {
    const a = -u * TAU, b = lerp(-0.4, Math.PI / 2, v), d = [Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)];
    let sum = Math.exp(0.42 * 26);
    for (const [x, y, z, r] of balls) { const along = x * d[0] + y * d[1] + z * d[2], off = r * r - (x * x + y * y + z * z - along * along); if (off > 0) sum += Math.exp(26 * (along + Math.sqrt(off))); }
    const k = Math.log(sum) / 26;
    return d.map((q) => q * k);
  }, options);
};

/** The outline of a pearl oyster, its hinge a straight edge at the origin and its mouth at y 1: u once along it, v from the hinge outwards */
const outlineOf = (u, way, v) => {
  const a = (u - 0.5) * Math.PI, c = Math.cos(a), q = Math.sin(a), r = 1 + way * 0.035 * Math.sin(u * 31) * v ** 3 + 0.03 * Math.sin(u * 13 + way);
  return [Math.sign(q) * Math.abs(q) ** 0.8 * 0.54 * (0.62 + 0.38 * v) * (v > 0 ? 1 : 0.86) * r * (v * 0.75 + 0.25), Math.abs(c) ** 0.62 * v * 0.99 * r + 0.02];
};

const LIFE = {
  // Broken pieces of old coral and dead shells
  rubble: {
    count: [1300, 420], rock: [0, 1], size: [0.02, 0.075], spread: 0.7, sink: 0.3, shadow: false, tints: [0xffffff, 0xd8cdb4, 0xb7a68a, 0xc9b1a5], tilt: 1.2,
    make(g) { block(g, 3, 7, 3, { tint: (u, v) => tone(0xa89a7c, 0.6 + 0.4 * v), sort: SORT.stone }, 0.6); }
  },
  // Single valves of dead oysters, some with the pale inside up
  valves: {
    count: [430, 150], rock: [0.02, 1], size: [0.026, 0.062], spread: 0.5, sink: -0.1, shadow: false, tints: [0xffffff, 0xd9cdb6, 0xa89478, 0x8a7a64, 0xe8dccb], tilt: 0.9,
    make(g) {
      const rows = many(3, 2), columns = many(12, 9);
      g.sheet(rows, columns, (u, v) => { const [x, y] = outlineOf(u, 0, v); return [x, 0.17 * (1 - (v * 1.5 - 0.5) ** 2) * v + 0.02, 0.5 - y]; }, { tint: (u, v) => tone(0xb5a68a, (0.72 + 0.4 * v) * (1 + 0.14 * Math.sin(u * 19))), sort: SORT.pores });
      for (let i = 0; i < g.index.length; i += 3) [g.index[i], g.index[i + 1]] = [g.index[i + 1], g.index[i]];
    }
  },
  rock: {
    count: [130, 64], rock: [0.25, 1], size: [0.12, 0.5], spread: 0.68, sink: 0.1, tints: [0xffffff, 0xe2dac8, 0xc9c1ae], tilt: 0.5, solid: 0.85,
    make(g) { block(g, many(13, 8), many(22, 14), 5, { tint: (u, v) => tone(0x877555, 0.35 + 0.65 * smooth(0, 0.45, v)), sort: SORT.stone }, 0.62, 0.22); }
  },
  // Coral of round lobes; `near` stands by hand: across, ahead and size, from where the stone lands
  dome: {
    count: [9, 6], rock: [0.4, 1], size: [0.3, 0.75], spread: 0.8, sink: 0.12, tints: [0xc2a468, 0xb39a5c, 0xc9ad7c, 0xa8985e], tilt: 0.14, solid: 0.8, clear: 3, near: [[-1.75, -2.1, 0.58]],
    make(g) { lobes(g, many(17, 12), many(34, 22), 9, { tint: (u, v) => tone(0xffffff, 0.3 + 0.7 * smooth(0, 0.45, v)), sort: SORT.pores }); }
  },
  // Coral in thin curled plates, one over the other like the leaves of a cabbage (Turbinaria), pale along the growing edge
  plates: {
    count: [9, 5], rock: [0.35, 1], size: [0.2, 0.42], spread: 0.8, sink: 0.06, tints: [0xb9964c, 0xa89048, 0xb08a58], tilt: 0.2, solid: 0.6, clear: 2.4, near: [[1.55, -2.6, 0.44], [-2.6, -3.9, 0.36]],
    make(g) {
      const rand = mulberry32(61), n = many(8, 6);
      for (let k = 0; k < n; k++) {
        const t = k / (n - 1), a0 = k * 2.4, open = 1.0 + 0.55 * rand(), long = lerp(1.0, 0.5, t) * (0.85 + 0.3 * rand()), rise = lerp(0.3, 0.95, t), foot = 0.1 * t, own = rand() * 9;
        g.sheet(many(6, 4), many(17, 10), (u, v) => {
          const q = u * 2 - 1, a = a0 - q * open, reach = long * (1 - 0.32 * Math.abs(q) ** 2.6) * (1 + 0.05 * Math.sin(q * 9 + own)), r = 0.06 + reach * v, wave = 0.085 * v * v * Math.sin(q * 6.2 + own) + 0.03 * v ** 3 * Math.sin(q * 15 + own * 2);
          return [Math.cos(a) * r, foot + reach * rise * (0.25 * v + 0.6 * v * v) + wave, Math.sin(a) * r];
        }, { tint: (u, v) => tone(0xffffff, (0.34 + 0.5 * v) * (v > 0.9 ? 1.75 : 1)), sort: SORT.pores });
      }
    }
  },
  // A sponge like a vase: thick walls with ribs, a round lip and the dark inside
  vase: {
    count: [12, 6], rock: [0.3, 1], size: [0.1, 0.24], spread: 0.74, sink: 0.05, tints: [0xd08a5c, 0xc08a80, 0xd8ac68, 0xb07a68], tilt: 0.22, clear: 2, near: [[0.5, -3.3, 0.24], [0.8, -3.42, 0.16], [-0.95, -2.5, 0.15]],
    make(g) {
      const outline = many([[0.3, 0], [0.36, 0.12], [0.44, 0.35], [0.52, 0.62], [0.56, 0.88], [0.57, 1.05], [0.55, 1.15], [0.49, 1.19], [0.42, 1.15], [0.38, 1.0], [0.33, 0.7], [0.2, 0.42], [0.02, 0.36]], [[0.3, 0], [0.42, 0.35], [0.56, 0.88], [0.55, 1.15], [0.46, 1.18], [0.38, 1.0], [0.02, 0.4]]), n = outline.length - 1;
      g.sheet(n, many(30, 14), (u, v) => {
        const [r0, y] = outline[Math.round(v * n)], a = -u * TAU, out = v < 0.5 ? 1 : 0.4, r = r0 * (1 + out * (0.07 * Math.cos(a * 9 + y * 1.5) + 0.05 * Math.sin(a * 2 + 1) + 0.03 * Math.sin(a * 5 + y * 6)));
        return [Math.cos(a) * r + 0.1 * y * y, y * (1 + 0.07 * Math.sin(a * 2 + 2) + 0.03 * Math.sin(a * 5)), Math.sin(a) * r];
      }, { tint: (u, v) => { const [r, y] = outline[Math.round(v * n)]; return tone(0xffffff, v > 0.62 ? 0.12 + 0.3 * smooth(0.6, 1.15, y) : (0.5 + 0.5 * y) * (1 + 0.16 * Math.cos(-u * TAU * 9 + y * 1.5))); }, sort: SORT.pores });
    }
  },
  brain: {
    count: [22, 13], rock: [0.4, 1], size: [0.14, 0.46], spread: 0.78, sink: 0.18, tints: [0xb39a63, 0x9a9258, 0xb48c58, 0xa3905e], tilt: 0.2, solid: 0.95, clear: 1.6, near: [[2.5, -1.2, 0.34]],
    make(g) { lump(g, many(15, 10), many(29, 18), 1, 8, { tint: (u, v) => tone(0xffffff, 0.4 + 0.6 * smooth(0, 0.45, v)), sort: SORT.maze }, 0.78, 0.14); }
  },
  tubes: {
    count: [30, 16], rock: [0.3, 1], size: [0.65, 1.3], spread: 0.76, sink: 0, tints: [0xc98a4a, 0xcfae62, 0xa8976a, 0xb87646], tilt: 0.25, near: [[-1.35, -1.35, 1.5], [1.15, -1.9, 1.7]],
    make(g) {
      // Chimneys of all heights grown together at the foot, each bent its own way, with a dark mouth
      const rand = mulberry32(41);
      for (let k = 0; k < many(8, 6); k++) {
        const a = k * 2.4 + rand(), r = k ? 0.022 + rand() * 0.05 : 0, h = 0.045 + rand() ** 1.5 * 0.13, w = 0.014 + rand() * 0.011, lean = 0.5 * rand(), bow = (rand() - 0.5) * 0.05, own = rand() * 9;
        const outline = [[1.35, 0], [1, 0.22], [0.92, 0.5], [1.08, 0.78], [1.06, 0.95], [0.86, 1], [0.6, 0.93], [0.45, 0.6]], n = outline.length - 1;
        g.sheet(n, many(10, 7), (u, v) => {
          const [q, y] = outline[Math.round(v * n)], b = -u * TAU, m = w * q * (1 + 0.17 * Math.sin(b * 2 + own + y * 5) + 0.1 * Math.sin(b * 3 - y * 9 + own)), bent = r + lean * h * y * y;
          return [Math.cos(a) * bent + Math.sin(a) * bow * y * y + Math.cos(b) * m, y * h * (1 + 0.05 * Math.sin(b + own)) - 0.01, Math.sin(a) * bent - Math.cos(a) * bow * y * y + Math.sin(b) * m];
        }, { tint: (u, v) => tone(0xffffff, v > 0.8 ? 0.14 : 0.5 + 0.75 * v), sort: SORT.pores });
      }
    }
  },
  sponge: {
    count: [44, 18], rock: [0.3, 1], size: [0.06, 0.17], spread: 0.76, sink: 0.15, tints: [0x9c5a30, 0x86603a, 0x4c3f36, 0x9a7a4a], tilt: 0.2, shadow: false,
    make(g) { lump(g, many(8, 6), many(16, 10), 1, 12, { tint: (u, v) => tone(0xffffff, 0.5 + 0.5 * v), sort: SORT.pores }, 1.05, 0.8); }
  },
  // A sea whip: long round rods that fork low down, curve up side by side and taper, with short soft twigs
  whip: {
    count: [36, 18], rock: [0.25, 1], size: [0.45, 1.0], spread: 0.74, sink: 0, tints: [0x9a4a2a, 0xa87432, 0x8a3f34, 0x9a8450], tilt: 0.12, shadow: false, thin: true, near: [[-0.75, -3.6, 0.95], [2.1, -3.3, 1.0]],
    make(g) {
      const rand = mulberry32(17), rod = (from, way, length, r, n, sides, light) => {
        const points = [from], bend = [(rand() - 0.5) * 0.34, 0, (rand() - 0.5) * 0.34];
        for (let i = 1; i <= 5; i++) {
          const l = Math.hypot(...way), p = points[i - 1];
          points.push(p.map((c, k) => c + way[k] / l * length / 5));
          way = [way[0] * 0.56 + bend[0] * (0.2 + 0.1 * i), way[1] + 0.34, way[2] * 0.56 + bend[2] * (0.2 + 0.1 * i)];
        }
        const line = curve(points, n);
        g.stalk(line, (v) => r * (1 - 0.7 * v) * (v > 0.99 ? 0.4 : 1), sides, { tint: (u, v) => tone(0xffffff, light * (0.6 + 0.5 * v)), sway: (p) => Math.max(0, p[1]) ** 1.6 });
        return line;
      };
      const twigs = (line, count) => { for (let k = 0; k < count; k++) { const a = rand() * TAU, i = Math.floor((0.25 + 0.65 * (k + rand()) / count) * (line.length - 1)); rod(line[i], [Math.cos(a), 0.7, Math.sin(a)], 0.035 + rand() * 0.05, 0.0026, 5, many(4, 3), 1.05); } };
      const main = rod([0, -0.02, 0], [0.05, 1, 0.05], 0.66, 0.0072, many(18, 9), many(7, 5), 0.85);
      twigs(main, many(6, 0));
      for (let k = 0; k < many(6, 4); k++) {
        const a = k * 2.4 + rand() * 0.6, at = main[Math.floor((0.12 + 0.09 * k) * (main.length - 1)) + 1];
        const line = rod(at, [Math.cos(a) * 1.1, 0.42, Math.sin(a) * 1.1], 0.5 - 0.045 * k + rand() * 0.08, 0.0056, many(12, 7), many(6, 4), 0.95);
        twigs(line, many(2, 0));
      }
    }
  },
  // Brown weed (Sargassum): stalks with long wavy leaves that hang over, and little bladders full of air
  weed: {
    count: [62, 52], rock: [0.2, 1], size: [0.55, 1.3], spread: 0.6, sink: 0, tints: [0xb0822f, 0x9a7830, 0xbc8c3a, 0x8f7d38], tilt: 0.15, shadow: false, thin: true, near: [[-0.72, -1.75, 1.2], [1.75, -1.75, 1.3], [0.15, -2.6, 1.1], [-1.5, -0.9, 1.1]],
    make(g) {
      const rand = mulberry32(23), sway = (p) => Math.max(0, p[1]) * 1.3, leaves = many(14, 9);
      for (let k = 0; k < many(5, 4); k++) {
        const a = k * 1.257 + rand() * 0.8, lean = 0.25 + rand() * 0.5, h = 0.22 + rand() * 0.2, snake = rand() * 6, x = Math.cos(a), z = Math.sin(a);
        const bent = (t) => { const out = 0.014 + lean * h * t * t, off = 0.02 * Math.sin(t * 5 + snake) * t; return [x * out - z * off, h * t * (1 - 0.2 * lean * t) - 0.01, z * out + x * off]; };
        g.stalk(Array.from({ length: many(9, 5) }, (_, i) => bent(i / many(8, 4))), (v) => 0.0021 * (1 - 0.6 * v), many(4, 3), { tint: tone(0xc8a878, 0.7), sway, sort: 0.2 });
        for (let i = 0; i < leaves; i++) {
          const t = 0.1 + 0.9 * (i + rand() * 0.6) / leaves, p = bent(t), b = i * 2.4 + rand(), rise = 0.35 + rand() * 0.75, l = (0.05 + rand() * 0.04) * (1 - 0.3 * t), w = 0.0052 + rand() * 0.0034, own = rand() * 6, turned = (rand() - 0.5) * 1.8, droop = 0.35 + rand() * 0.5, shade = 0.5 + 0.45 * t + 0.25 * rand();
          const out = [Math.cos(b), 0, Math.sin(b)], side = [-Math.sin(b), 0, Math.cos(b)];
          g.sheet(many(8, 3), many(2, 1), (u, v) => {
            // (out and up, over in a bow, broad in the middle, the edges in waves and out of step with each other)
            const q = (u - 0.5) * 2, wide = w * Math.sin(Math.PI * (0.07 + 0.9 * v ** 0.75)) ** 0.8 * (1 + 0.2 * Math.sin(v * 14 + own + q)), twist = turned * v, s = q * wide * Math.cos(twist), up = q * wide * Math.sin(twist) + Math.abs(q) * wide * 0.4 + 0.3 * w * Math.sin(v * 12 + own + q * 1.7) * v;
            const along = l * (v - 0.2 * droop * v * v), high = l * (rise * v - droop * v * v);
            return [p[0] + out[0] * along + side[0] * s, p[1] + high + up, p[2] + out[2] * along + side[2] * s];
          }, { tint: (u, v) => tone(0xffffff, shade * (0.72 + 0.4 * v)), sway: (r) => sway(r) + 0.012, sort: (u) => (PHONE ? 0.25 : u) });
          if (i % 3 === 1 && k < 4) { const c = p.map((q, j) => q + out[j] * 0.008 + (j === 1 ? 0.004 : 0)); g.sheet(many(4, 2), many(6, 4), (u, v) => { const e = -u * TAU, f = (v - 0.5) * Math.PI; return [c[0] + Math.cos(e) * Math.cos(f) * 0.0034, c[1] + Math.sin(f) * 0.0038, c[2] + Math.sin(e) * Math.cos(f) * 0.0034]; }, { tint: (u, v) => tone(0xe0c080, 0.7 + 0.5 * v), sway, sort: 0.25 }); }
        }
      }
    }
  },
  // Fans of thin weed curled at the rim, with pale rings (Padina)
  fans: {
    count: [84, 48], rock: [0.3, 1], size: [0.036, 0.085], spread: 0.5, sink: 0, tints: [0xc4a878, 0xb5976a, 0xd2bd92, 0xa88c62], tilt: 0.3, shadow: false, thin: true, near: [[0.62, -1.25, 0.08], [-0.35, -1.6, 0.085], [-1.05, -1.9, 0.09], [1.3, -1.5, 0.08], [0.72, -1.36, 0.06]],
    make(g) {
      const rand = mulberry32(29), rows = many(5, 2), columns = many(26, 7);
      for (let k = 0; k < many(5, 4); k++) {
        const a0 = k * 2.4 + rand(), open = 0.95 + 0.4 * rand(), r = 0.65 + 0.4 * rand(), lean = 0.25 + 0.5 * rand(), foot = [Math.cos(a0) * 0.12, 0, Math.sin(a0) * 0.12], own = rand() * 6;
        g.sheet(rows, columns, (u, v) => {
          const q = (u * 2 - 1) * open, reach = r * v * (1 - 0.14 * Math.abs(u * 2 - 1) ** 3 + 0.045 * Math.sin(q * 6 + own) + many(0.022, 0) * Math.sin(q * 13 + own * 3)), across = Math.sin(q) * reach, high = Math.cos(q) * reach, curl = lean * v * v + 0.22 * (Math.abs(q) ** 2) * v + 0.1 * v * v * Math.sin(q * 6 + own) + many(0.04, 0) * v ** 3 * Math.sin(q * 12 + own);
          return [foot[0] + Math.cos(a0) * r * curl - Math.sin(a0) * across, high * (1 - 0.3 * v * lean), foot[2] + Math.sin(a0) * r * curl + Math.cos(a0) * across];
        }, { tint: (u, v) => tone(0xffffff, 0.55 + 0.5 * v), sway: (p) => Math.max(0, p[1]) * 0.05, sort: (u, v) => 10 + v });
      }
    }
  },
  // Sea grass in the sand between the reefs: narrow ribbons, all combed one way
  ribbons: {
    count: [130, 54], rock: [0, 0.3], size: [0.6, 1.25], spread: 0.5, sink: 0, tints: [0x6f8a3c, 0x7f9444, 0x5f7a38, 0x8a8f48], tilt: 0.2, shadow: false, thin: true, clear: 1.2,
    make(g) {
      const rand = mulberry32(31);
      for (let k = 0; k < many(11, 7); k++) {
        const a = rand() * TAU, r = 0.07 * Math.sqrt(rand()), x = Math.cos(a) * r, z = Math.sin(a) * r, h = 0.09 + rand() * 0.11, lean = 0.3 + rand() * 0.9, b = a + (rand() - 0.5), turn = rand() * TAU, w = 0.0017 + rand() * 0.0009, own = rand() * 6;
        g.sheet(many(7, 4), 1, (u, v) => { const s = (u - 0.5) * 2 * w * (v > 0.99 ? 0.35 : 1), t = turn + v * 1.2, out = lean * h * v * v * 0.7, off = 0.006 * Math.sin(v * 6 + own); return [x + Math.cos(b) * out - Math.sin(b) * off + Math.cos(t) * s, h * v * (1 - 0.28 * lean * v) - 0.004, z + Math.sin(b) * out + Math.cos(b) * off + Math.sin(t) * s]; }, { tint: (u, v) => tone(0xffffff, 0.5 + 0.6 * v), sway: (p) => Math.max(0, p[1]) * 1.6, sort: 0.25 });
      }
    }
  },
  // Short tufts all over the rock
  turf: {
    count: [1250, 560], rock: [0.3, 1], size: [0.5, 1.4], spread: 0.4, sink: 0, tints: [0x7a6530, 0x6b6232, 0x8f7438, 0x5c5a34, 0x93603f], tilt: 0.3, shadow: false, thin: true,
    make(g) {
      for (let i = 0; i < many(17, 11); i++) {
        const a = i * 2.4, r = 0.03 * Math.sqrt(prand(i, 1)), l = 0.014 + 0.024 * prand(i, 2), x = Math.cos(a) * r, z = Math.sin(a) * r, lean = 0.15 + prand(i, 3) * 0.6, w = 0.0011 + 0.0012 * prand(i, 4);
        g.sheet(many(2, 1), 1, (u, v) => { const s = (u - 0.5) * 2 * w * (1 - 0.7 * v), out = l * lean * 1.5 * v * v; return [x + Math.cos(a) * out - Math.sin(a) * s, l * v * (1 - 0.3 * lean * v) - 0.004, z + Math.sin(a) * out + Math.cos(a) * s]; }, { tint: (u, v) => tone(0xffffff, 0.6 + 0.5 * v), sway: (p) => Math.max(0, p[1]) * 0.8, sort: 0.25 });
      }
    }
  },
  // Coral of blunt fingers in a clump, each forked once or twice, with pale tips
  fingers: {
    count: [46, 20], rock: [0.4, 1], size: [0.8, 1.9], spread: 0.66, sink: 0, tints: [0xd0ac62, 0xbb9450, 0xc8a270, 0xa89c50], tilt: 0.25, shadow: false, near: [[-0.2, -2.75, 2.1], [2.0, -2.0, 1.8]],
    make(g) {
      const n = many(10, 8), rand = mulberry32(43), finger = (from, way, long, w, sides, dark) => g.stalk([0, 0.3, 0.6, 0.86, 0.97, 1].map((v) => from.map((c, k) => c + way[k] * long * v + (k === 1 ? 0.16 * long * v * v : 0))), (v) => w * [1.12, 1, 0.94, 0.84, 0.58, 0.06][Math.round(v * 5)], sides, { tint: (u, v) => tone(0xffffff, dark + (1 - dark) * v + (v > 0.7 ? 0.3 : 0)), sort: SORT.pores });
      for (let i = 0; i < n; i++) {
        const t = Math.sqrt(i / n), a = i * 2.4, lean = 1.05 * t, l = Math.hypot(1, lean), way = [Math.cos(a) * lean / l, 1 / l, Math.sin(a) * lean / l], long = 0.095 * (1 - 0.3 * t * t) * (0.8 + 0.4 * rand()), from = [Math.cos(a) * 0.055 * t, -0.012, Math.sin(a) * 0.055 * t], w = 0.0105 + 0.003 * rand();
        finger(from, way, long, w, many(7, 5), 0.42);
        for (let k = 0; k < many(2, 0); k++) { const b = a + (k ? 1.3 : -1.1) + rand() * 0.6, s = 0.35 + 0.25 * k + 0.1 * rand(); finger(from.map((c, j) => c + way[j] * long * s), [Math.cos(b) * 0.75, 0.62, Math.sin(b) * 0.75], long * (0.42 + 0.2 * rand()), w * 0.74, 5, 0.7); }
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

/** A rope laid of three strands, wet: x how high the strand stands, y how light. turn: counts the strands that pass; hair: noise */
const strand = (turn, hair) => {
  const q = abs(fract(turn).sub(0.5)).mul(2).toVar(), seen = smoothstep(0.9, 0.35, fwidth(turn)), up = float(1).sub(q.mul(q)).toVar();
  return vec2(up.mul(seen), mix(float(0.78), smoothstep(0, 0.6, up).mul(0.5).add(0.45), seen).mul(hair.mul(0.8).add(0.6)));
};

function lifeMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: THREE.DoubleSide });
  mat.name = 'Reef';
  const tint = attribute('aTint', 'vec4'), sort = attribute('aSort', 'float'), g = positionGeometry;
  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar(), turn = water.clock.mul(0.85).add(p.x.mul(0.5)).add(p.z.mul(0.35)), small = sin(water.clock.mul(2.3).add(p.x.mul(5)).add(p.z.mul(4))).mul(0.02);
    const push = vec2(sin(turn), sin(turn.mul(0.8).add(1.3)).mul(0.5)).mul(swell).add(drift).add(small).mul(tint.w).mul(step(sort, 3.5));
    // Weed lies over before the diver, or its leaves would hang right before his eyes
    const off = p.xz.sub(cameraPosition.xz).toVar(), far = max(length(off), 0.05).toVar(), aside = smoothstep(1.05, 0.35, far).mul(min(tint.w.mul(5), 1)).mul(step(sort, 3.5));
    return p.add(vec3(push.x, dot(push, push).mul(-1.2), push.y)).add(vec3(off.x.div(far).mul(0.32), -0.16, off.y.div(far).mul(0.32)).mul(aside));
  })();
  const rises = property('vec2', 'vRises');
  const skin = Fn(() => {
    // Laid on from the side each face looks to, in the world's metres so that a large stone is no coarser than a small one
    const travels = step(3.5, sort), P = mix(positionWorld, positionGeometry, travels).toVar(), way = abs(mix(normalWorldGeometry, normalGeometry, travels)).toVar();
    const side = (v) => select(way.y.greaterThan(max(way.x, way.z)), v.xz, select(way.x.greaterThan(way.z), v.zy, v.xy)), p = side(P).toVar();
    // (how far p moves from one point of the picture to the next, along the side this point has chosen: where its neighbour looks to another side, the difference of the two would be a wild step)
    const gx = side(P.dFdx()).toVar(), gy = side(P.dFdy()).toVar();
    const most = max(way.x, max(way.y, way.z)), least = min(way.x, min(way.y, way.z)), edge = smoothstep(0.08, 0.26, most.mul(2).add(least).sub(way.x).sub(way.y).sub(way.z)); // (0 where one side passes into the next)
    const px = fwidth(positionWorld.x).add(fwidth(positionWorld.y)).add(fwidth(positionWorld.z)).toVar(), near = smoothstep(0.02, 0.003, px).toVar();
    const n0 = clouds(p.mul(5.3)).toVar(), n1 = clouds(p.mul(21)).toVar();
    const c = vec3(tint.rgb).toVar(), high = float(0).toVar();
    const is = (k) => step(abs(sort.sub(k)), 0.5), stone = is(SORT.stone).add(is(SORT.sinker).mul(0.6)).toVar(), maze = is(SORT.maze), pores = is(SORT.pores).toVar(), rope = is(SORT.rope).toVar();
    const n2 = clouds(p.mul(mix(float(77), float(230), pores))).toVar(), size = mix(float(0.85), float(0.3), pores).toVar(), at = p.add(n0.xy.mul(0.1)).div(size).toVar(), m = texture(reefMap(), at).grad(gx.mul(0.9).div(size), gy.mul(0.9).div(size)).toVar(), rough = m.a;
    // Old stone under turf and crusts, bored through
    const old = crusted(m).mul(mix(vec3(dot(c, vec3(0.3, 0.5, 0.2))), c, 0.4).mul(5.6)).mul(n1.w.mul(0.8).add(0.65)).toVar();
    old.assign(mix(old, old.mul(color(0x9a8a4a)).mul(1.5), smoothstep(0.36, 0.7, n0.x.mul(0.6).add(n1.x.mul(0.4))).mul(smoothstep(-0.2, 0.7, normalWorldGeometry.y)).mul(0.6))); // (weed likes the light)
    // Crusts of many colours, each with its own ragged edge: pink lime, ochre and rust sponges, dark green felt
    const rag = n1.y.sub(0.5).mul(0.5).add(m.r.sub(0.4).mul(0.24)), crust = (of, from, to, amount) => old.assign(mix(old, mix(color(from), color(to), m.r.mul(0.8).add(n2.x.mul(0.45))).mul(0.8), smoothstep(0.6, 0.64, of.add(rag)).mul(amount)));
    crust(n0.y, 0x5a2c30, 0xc98d8b, 0.62); crust(n0.z, 0x5f3513, 0xc58a44, 0.5); crust(n0.w, 0x14210f, 0x59703a, 0.6);
    // Brain coral: ridges that wind about, of one breadth everywhere
    const ridge = texture(mazeTexture(), p.mul(6.4).add(n0.xy.sub(0.5).mul(0.24))).grad(gx.mul(8), gy.mul(8)).r.toVar();
    c.assign(mix(c, old, min(stone, 1)));
    c.assign(mix(c, c.mul(ridge.mul(0.4).add(0.52)).mul(n0.z.mul(0.5).add(n1.x.mul(0.5)).add(0.4)), maze));
    c.assign(mix(c, mix(c, c.mul(m.r.mul(1.3).add(0.45)), 0.75).mul(smoothstep(0.52, 0.74, n2.z).mul(near).mul(-0.5).add(1)).mul(n1.x.mul(0.7).add(0.65)), pores));
    // Silt has settled on whatever looks up and does not move
    c.assign(mix(c, color(0x8f8262).mul(n2.z.mul(0.5).add(0.6)), smoothstep(0.62, 0.95, normalWorldGeometry.y).mul(smoothstep(0.42, 0.66, n0.x.mul(0.5).add(n1.z.mul(0.5)))).mul(min(stone.add(pores).add(maze), 1)).mul(travels.oneMinus()).mul(0.55)));
    // (a rope's fourth number counts its strands)
    const lay = strand(tint.w, n2.x);
    c.assign(mix(c, c.mul(lay.y), rope));
    c.assign(mix(c, c.mul(n2.y.mul(0.5).add(n1.y.mul(0.7)).add(0.4)), step(sort, 0.5)));
    high.assign(rope.mul(lay.x).mul(0.0011).add(is(SORT.stone).mul(rough.mul(HIGH * 0.5).mul(near).add(n0.z.mul(0.03))).add(maze.mul(ridge).mul(0.0017)).add(pores.mul(n2.z.mul(-0.0009).add(n1.x.mul(0.01)).add(rough.mul(HIGH * 0.12)))).mul(smoothstep(0.03, 0.004, px)).mul(max(edge, rope))));
    if (!PHONE) {
      // The slope from the heights at this point, one to the right and one below, all three worked out here. Taken from the picture itself it comes in squares of two by two points
      const tall = (q) => {
        const soft = 1.6, broad = clouds(q.mul(5.3)).toVar(), r = texture(reefMap(), q.add(broad.xy.mul(0.1)).div(size)).grad(gx.mul(soft).div(size), gy.mul(soft).div(size)).a.toVar();
        return is(SORT.stone).mul(r.mul(HIGH * 0.5).mul(near).add(broad.z.mul(0.03)))
          .add(maze.mul(texture(mazeTexture(), q.mul(6.4).add(broad.xy.sub(0.5).mul(0.24))).grad(gx.mul(9), gy.mul(9)).r).mul(0.0017))
          .add(pores.mul(clouds(q.mul(230)).z.mul(-0.0009).mul(smoothstep(0.009, 0.003, px)).add(clouds(q.mul(21)).x.mul(0.01)).add(r.mul(HIGH * 0.12))));
      };
      const here = tall(p).toVar();
      rises.assign(mix(vec2(tall(p.add(gx)), tall(p.add(gy))).sub(here).mul(smoothstep(0.03, 0.004, px)).mul(edge), vec2(high.dFdx(), high.dFdy()), rope));
    }
    return vec4(c, high);
  })().toVar();
  mat.colorNode = skin.xyz;
  mat.receivedShadowPositionNode = unshaded();
  // What is thin and sways lets the light through: its leaves are as bright as the light from above, whichever way they lie
  mat.normalNode = mix(relief(skin.w, 0.8, normalView, PHONE ? null : rises), normalize(cameraViewMatrix.transformDirection(vec3(0, 1, 0)).add(normalView.mul(1.1))), step(0.004, tint.w).mul(step(sort, 0.5)));
  mat.roughness = 0.9;
  return mat;
}

/** Leaves, blades and rods that go with the water: thin, so that the light from above shines through them. aSort: across the leaf, or 10 + how far out on a fan */
function thinMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.62, side: THREE.DoubleSide });
  mat.name = 'Weed';
  const tint = attribute('aTint', 'vec4'), sort = attribute('aSort', 'float'), root = attribute('aRoot', 'vec3'), g = positionGeometry;
  mat.positionNode = Fn(() => {
    // Every plant moves as one, each at its own time, and its leaves flutter a little on their own
    const p = positionLocal.toVar(), turn = water.clock.mul(0.85).add(root.x.mul(0.5)).add(root.z.mul(0.35)), small = vec2(sin(water.clock.mul(2.3).add(g.x.mul(60)).add(root.x.mul(5))), sin(water.clock.mul(1.9).add(g.z.mul(60)).add(root.z.mul(4)))).mul(0.022);
    const push = vec2(sin(turn.sub(p.y.sub(root.y).mul(1.6))), sin(turn.mul(0.8).add(1.3)).mul(0.5)).mul(swell).add(drift).add(small).mul(tint.w);
    // Before the diver a whole plant lies over, or it would hang right before his eyes
    const off = root.xz.sub(cameraPosition.xz).toVar(), far = max(length(off), 0.05).toVar(), aside = smoothstep(1.05, 0.35, far).mul(smoothstep(0.05, 0.16, far)).mul(min(tint.w.mul(4), 1));
    return p.add(vec3(push.x, dot(push, push).mul(-1.2), push.y)).add(vec3(off.x.div(far).mul(0.3), -0.14, off.y.div(far).mul(0.3)).mul(aside));
  })();
  const fan = step(5, sort), across = abs(sort.sub(0.5)).mul(2);
  mat.colorNode = Fn(() => {
    const n = clouds(g.xz.mul(31).add(g.y.mul(17)).add(root.xz.mul(3))).toVar(), c = tint.rgb.mul(n.x.mul(0.7).add(0.65)).toVar();
    const rib = smoothstep(0.3, 0.05, across), rings = sin(sort.mul(52).add(n.z.mul(3))).mul(0.5).add(0.5);
    c.mulAssign(mix(rib.mul(-0.32).add(across.mul(0.22)).add(0.95), rings.mul(rings).mul(0.42).add(0.72).mul(smoothstep(10.86, 10.98, sort).mul(0.5).add(1)), fan));
    // (what has settled on old leaves: pale specks of lime)
    return mix(c, vec3(dot(c, vec3(0.4, 0.5, 0.1)).add(0.2)), smoothstep(0.6, 0.72, n.y).mul(0.45));
  })();
  mat.normalNode = normalize(cameraViewMatrix.transformDirection(vec3(0, 1, 0)).mul(0.8).add(normalView.mul(1.1)));
  // Against the light it glows
  const against = smoothstep(-0.55, 0.95, dot(normalize(positionWorld.sub(cameraPosition)), water.sun)).toVar();
  mat.emissiveNode = diffuseColor.rgb.mul(vec3(1.3, 1.2, 0.6)).mul(skyUniforms.uSunColor).mul(against.mul(0.26).add(0.045));
  return mat;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = V(), _s = V(), _n = V(), _up = V(0, 1, 0), _e = new THREE.Euler();

/** Everything that grows, one mesh to a sort; lay(lay, rand) strews it anew */
function createLife(material) {
  const group = new THREE.Group(), thin = thinMaterial(), kinds = Object.entries(LIFE).map(([name, spec]) => {
    const g = new Growth();
    spec.make(g);
    const mesh = new THREE.InstancedMesh(g.geometry(), spec.thin ? thin : material, spec.count[PHONE ? 1 : 0]);
    if (spec.thin) mesh.geometry.setAttribute('aRoot', new THREE.InstancedBufferAttribute(new Float32Array(mesh.count * 3), 3));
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
      const rand = mulberry32(seed * 977 + 13), solids = (this.solids = []), hand = seed % 4 === 1 ? -1 : 1; // (what stands by hand is mirrored at another mooring)
      for (const { spec, mesh } of kinds) {
        for (let i = 0; i < mesh.count; i++) {
          let x, z, tries = 0;
          const near = spec.near?.[i];
          if (near) { x = CENTRE.x + near[0] * hand; z = CENTRE.z + near[1]; } else do {
            const a = rand() * TAU, r = (spec.clear || 0.3) + 24 * Math.pow(rand(), spec.spread + 0.35);
            x = CENTRE.x + Math.cos(a) * r;
            z = CENTRE.z + Math.sin(a) * r;
            const k = lay.rock(x, z);
            if (k >= spec.rock[0] && k <= spec.rock[1]) break;
          } while (++tries < 14);
          const by = rand() ** 1.7, size = near ? near[2] : lerp(spec.size[0], spec.size[1], by), y = lay.height(x, z), e = 0.12;
          _n.set(lay.height(x - e, z) - lay.height(x + e, z), 2 * e, lay.height(x, z - e) - lay.height(x, z + e)).normalize().lerp(_up, 0.4).normalize();
          _q.setFromUnitVectors(_up, _n).multiply(_q2.setFromEuler(_e.set((rand() - 0.5) * spec.tilt, rand() * TAU, (rand() - 0.5) * spec.tilt, 'YXZ')));
          const wide = size * (0.85 + rand() * 0.35);
          mesh.setMatrixAt(i, _m.compose(_p.set(x, y - spec.sink * size, z), _q, _s.set(wide, size * (0.85 + rand() * 0.3), size)));
          mesh.setColorAt(i, _c.setHex(spec.tints[Math.floor(rand() * spec.tints.length)]).multiplyScalar(0.8 + rand() * 0.35));
          if (spec.thin) mesh.geometry.attributes.aRoot.setXYZ(i, x, y, z);
          if (spec.solid && size > 0.2) solids.push({ x, z, r: wide * spec.solid, top: y + size * 0.6 });
        }
        mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
        if (spec.thin) mesh.geometry.attributes.aRoot.needsUpdate = true;
      }
    }
  };
}

// --- Oysters ----------------------------------------------------------------------------------------------------------------------------

const turned = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));

/** One oyster 1 across, its hinge at the origin and its mouth upwards; the two valves are told apart by aValve */
function oysterGeometry() {
  const columns = many(18, 12), rows = many(6, 5), position = [], valve = [], index = [];
  for (const side of [1, -1]) {
    const first = position.length / 3;
    for (let i = 0; i <= rows; i++) {
      for (let j = 0; j <= columns; j++) {
        // (scales stand off at three heights, each a step in the slope)
        const u = j / columns, v = (i / rows) ** 0.85, [x, y] = outlineOf(u, side, v), high = Math.pow(Math.max(0, 1 - Math.abs(v * 1.75 - 0.75) ** 2.6), 0.6), step = 0.022 * ((v * 3.4) % 1) * (v < 0.98 ? 1 : 0);
        const dome = (side > 0 ? 0.19 : 0.12) * high * (1 - 0.35 * Math.abs(u * 2 - 1) ** 3) + step;
        position.push(x, y, side * (dome + 0.006));
        valve.push(side, (u - 0.5) * Math.PI, v);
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
  // No two alike: longer or broader, one shoulder higher, the lips wavy and worn, the whole a little warped (both valves together)
  const grown = Fn(() => {
    const p = positionGeometry.toVar(), one = state.z, two = fract(one.mul(7.31)), three = fract(one.mul(23.7)), v = valve.z;
    p.x.mulAssign(one.mul(0.34).add(0.84));
    p.y.mulAssign(sin(valve.y.mul(two.mul(3).add(3)).add(one.mul(40))).mul(0.055).mul(v).add(1).add(p.x.mul(three.sub(0.5)).mul(0.55)));
    p.z.addAssign(sin(p.x.mul(5).add(two.mul(6))).mul(0.045).add(sin(p.x.mul(13).add(three.mul(6))).mul(0.022)).mul(v).mul(v));
    return p;
  })();
  mat.positionNode = turned(turn, hinge(grown).mul(at.w)).add(at.xyz);
  const normal = varying(turned(turn, hinge(attribute('normal', 'vec3'))));
  const own = varying(state), a = valve.y, v = valve.z, thing = varying(positionGeometry);
  const skin = Fn(() => {
    const shift = vec2(own.z.mul(17), own.z.mul(31)), cloud = tableNoise(thing.xy.mul(4).add(shift)).toVar(), fine = tableNoise(vec2(a.mul(9), v.mul(34)).add(shift)).toVar(), m = texture(reefMap(), thing.xy.mul(0.07).add(own.z.mul(5))).toVar();
    // Scale over scale from the hinge outwards, each with a torn edge, crossed by paler rays
    const ring = fract(v.mul(8.5).add(cloud.x.mul(1.1)).add(abs(sin(a.mul(11).add(own.z.mul(9)))).mul(0.35))).toVar(), ray = smoothstep(0.55, 0.95, sin(a.mul(13).add(cloud.y.mul(3))).mul(0.5).add(0.5));
    const c = mix(color(0x5a3d2c), color(0xc79c6c), fine.x.mul(0.5).add(ring.mul(0.5))).toVar();
    c.assign(mix(c, color(0xdcc494), ray.mul(fract(own.z.mul(5.7)).mul(0.6).add(0.4)).mul(0.6)));
    c.mulAssign(smoothstep(0.0, 0.22, ring).mul(smoothstep(1, 0.9, ring).mul(0.25).add(0.75)).mul(0.55).add(0.7));
    // Whatever has settled there: the same weed, lime and pink crust as on the rock around it, on some nearly everything
    const over = smoothstep(0.62, 0.36, cloud.z.add(v.sub(0.55).mul(0.3)).add(fract(own.z.mul(11.3)).sub(0.5).mul(0.35))).toVar();
    c.assign(mix(c, crusted(m).mul(1.45).add(0.012), over.mul(0.42))); // (not so much that one could not tell it from the stones)
    c.assign(mix(c, color(0x8f8262).mul(fine.w.mul(0.4).add(0.7)), smoothstep(0.3, 0.85, normalize(normal).y).mul(smoothstep(0.4, 0.62, cloud.w)).mul(0.6))); // (silt lies on what looks up)
    c.assign(mix(c, color(0xd8c698), smoothstep(0.88, 0.96, v.add(fine.y.sub(0.5).mul(0.09))).mul(0.7))); // the thin pale new edge
    c.mulAssign(smoothstep(-0.1, 0.45, v).mul(0.65).add(0.6)); // (its foot stands in the shade)
    // Inside, where one stands open: the dark mantle, and mother-of-pearl behind it
    const lip = ring.mul(smoothstep(1, 0.75, ring)).mul(smoothstep(0.03, 0.006, fwidth(v))), high = mix(lip.mul(0.02).add(ray.mul(0.006)).add(fine.x.mul(0.004)), m.a.mul(0.05).add(lip.mul(0.01)), over);
    return vec4(mix(mix(color(0x2a1c18), color(0xdad8ca), smoothstep(0.66, 0.84, v)), c.mul(own.w), step(0.5, frontFacing.toFloat())), high.mul(0.07));
  })().toVar();
  mat.colorNode = skin.xyz;
  mat.normalNode = relief(skin.w, 0.75, cameraViewMatrix.transformDirection(normalize(normal)).mul(step(0.5, frontFacing.toFloat()).mul(2).sub(1)));
  // The one in reach: a little more light than its neighbours, most along its edge
  mat.emissiveNode = vec3(0.85, 1.0, 0.72).mul(own.y).mul(pow(v, 3).mul(0.9).add(0.16));
  return mat;
}

const FIRST = [[0.28, -1.35], [-0.5, -1.15], [0.95, -1.05], [-0.15, -2.15]]; // m across and ahead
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
        // (the first few lie where the diver comes down, before his eyes)
        const a = rand() * TAU, r = 0.7 + 14.5 * Math.pow(rand(), 0.9), first = guard <= FIRST.length ? FIRST[guard - 1] : null, cx = CENTRE.x + (first ? first[0] : Math.cos(a) * r), cz = CENTRE.z + (first ? first[1] : Math.sin(a) * r), k = lay.rock(cx, cz);
        if ((!first && k < 0.18 + rand() * 0.3) || solids.some((s) => Math.hypot(s.x - cx, s.z - cz) < s.r + 0.08)) continue; // (nor inside a coral)
        const n = (first ? 4 : 1) + Math.floor(rand() ** 1.5 * (first ? 3 : 7.5));
        for (let i = 0; i < n && list.length < count; i++) {
          const b = rand() * TAU, d = i ? 0.03 + 0.045 * Math.sqrt(i) * (0.6 + rand() * 0.6) : 0, x = cx + Math.cos(b) * d, z = cz + Math.sin(b) * d, size = 0.056 + 0.03 * rand();
          const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((rand() - 0.5) * 1.7, rand() * TAU, (rand() - 0.5) * 1.5, 'YXZ'));
          list.push({ index: list.length, x, z, y: lay.height(x, z) - size * 0.16, size, q, open: rand() < 0.6 ? 0.03 + rand() * 0.055 : 0, gap: 0, glow: 0, taken: false });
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
  const along = varying(t.mul(length(B.sub(A)))), turn = varying(positionGeometry.xy), thick = varying(H.w), out = varying(round);
  const laid = Fn(() => {
    const n = mix(vec4(0.5), tableNoise(vec2(along.mul(60).add(atan(turn.y, turn.x).mul(1.2)), atan(turn.y, turn.x).mul(6).sub(along.mul(190)))), smoothstep(0.004, 0.0008, fwidth(along))), lay = strand(atan(turn.y, turn.x).div(TAU).mul(3).add(along.div(thick.mul(8.5)).mul(3)), n.x).toVar(), worn = tableNoise(vec2(along.mul(3), 0.5));
    return vec4(mix(color(0x4f3f28), color(0xa58d62), lay.y.mul(worn.x.mul(0.5).add(0.6))), lay.x.mul(thick).mul(0.26));
  })().toVar();
  mat.colorNode = laid.xyz;
  mat.normalNode = relief(laid.w, 0.9, cameraViewMatrix.transformDirection(normalize(out)));
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Ropes';
  mesh.frustumCulled = false;
  mesh.castShadow = false; // (thinner than the water leaves a shadow of: it fell as a line of dots)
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
  for (let k = g.tint.length / 4 - 13 * 7, i = 0; i < 13 * 7; i++, k++) g.tint[k * 4 + 3] = (i % 7) / 6 * 3 + Math.floor(i / 7) * 4;
  return g.geometry();
}

const BAG = { wide: 0.098, deep: 0.27 };
const bagAt = (v) => BAG.wide * (v < 0.42 ? 1 + 0.26 * Math.sin(v / 0.42 * Math.PI / 2) : 1.26 * Math.sqrt(Math.max(0, 1 - ((v - 0.42) / 0.58) ** 2))); // its half width, from the hoop (0) down to the bottom (1)

/** The diver's bag (diyin): a net of coir on a hoop, round his neck. Its hoop is the origin, it hangs down along -y */
function bagMesh(material) {
  const g = new Growth(), cord = tone(0x8f7650), n = many(15, 11), steps = many(12, 6), rand = mulberry32(5);
  /** A laid rope through points; long: its length in m, r its radius */
  const laid = (points, r, sides, long, tint) => { const from = g.tint.length / 4; g.stalk(points, typeof r === 'function' ? r : () => r, sides, { tint, sort: SORT.rope }); const rows = points.length - 1, thick = typeof r === 'function' ? r(0) : r; for (let i = 0; i <= rows; i++) for (let j = 0; j <= sides; j++) g.tint[(from + i * (sides + 1) + j) * 4 + 3] = j / sides * 3 + Math.round(long / (thick * 8.5)) * 3 * i / rows; };
  // A bent stick, wound with cord
  const round = many(36, 24), ring = (r, y = 0) => Array.from({ length: round + 1 }, (_, i) => { const a = i / round * TAU; return [Math.cos(a) * r * (1 + 0.018 * Math.sin(a * 2 + 1)), y + 0.003 * Math.sin(a * 2) + 0.0015 * Math.sin(a * 5), Math.sin(a) * r * (1 - 0.018 * Math.sin(a * 2 + 1))]; });
  laid(ring(BAG.wide), (v) => 0.0042 + 0.0005 * Math.sin(v * 40), many(8, 6), BAG.wide * TAU, tone(0x7c623e));
  const place = (turn, v, r = bagAt(v)) => { const a = turn / n * TAU, sag = 0.004 * Math.sin(a * 3 + v * 7); return [Math.cos(a) * (r + sag), -v * BAG.deep, Math.sin(a) * (r + sag)]; }, end = 5 / 6;
  const knot = (p, r) => g.sheet(2, 4, (u, v) => { const a = -u * TAU, b = (v - 0.5) * Math.PI; return [p[0] + Math.cos(a) * Math.cos(b) * r, p[1] + Math.sin(b) * r * 1.3, p[2] + Math.sin(a) * Math.cos(b) * r]; }, { tint: tone(0x86704c, 0.9), sort: SORT.plain });
  for (const way of [1, -1]) for (let k = 0; k < n; k++) laid(Array.from({ length: steps * 5 / 6 + 1 }, (_, i) => { const v = i / steps; return place(k + way * v * 3, v); }), 0.00125, 3, 0.3, cord.map((c) => c * (0.8 + 0.4 * rand())));
  // Knotted wherever two cords meet, and tied round the hoop
  for (let j = 0; j <= 5; j++) for (let k = 0; k < n; k++) knot(place(k + j * 0.5, j / 6), j ? 0.0027 : 0.0058);
  // Below, always three cords go together, and what is left of them is tied into one knot
  const least = Math.round(n / 3), low = 0.95;
  for (let k = 0; k < n; k++) laid([place(k + 0.5, end), place((k + 0.5) * 0.7 + (Math.floor(k / 3) * 3 + 1.5) * 0.3, 0.9), place(Math.min(Math.floor(k / 3), least - 1) * 3 + 1.5, low, bagAt(low) * 0.8)], 0.00125, 3, 0.06, cord);
  for (let k = 0; k < least; k++) { const p = place(k * 3 + 1.5, low, bagAt(low) * 0.8); knot(p, 0.0036); laid([p, [p[0] * 0.5, -BAG.deep * 0.985, p[2] * 0.5], [0, -BAG.deep, 0]], 0.0019, 4, 0.05, cord); }
  knot([0, -BAG.deep, 0], 0.0075);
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

export { createBank, inBag, CENTRE, Growth, LIFE, SORT, block, bagMesh, ceilingMesh, clouds, createBubbles, createRopes, crusted, domeMesh, facing, fishBody, flatless, layers, lifeMaterial, lump, reefMap, relief, sandMap, smooth, snowMesh, stoneGeometry, swimmerMaterial, tone };
