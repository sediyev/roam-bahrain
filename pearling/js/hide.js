import * as THREE from 'three/webgpu';
import { Fn, abs, dot, length, max, min, normalView, normalize, positionView, texture, vec3 } from 'three/tsl';
import { N, SLOPE, field, noise, pack, pits } from './engine/grain.js';
import { mulberry32 } from './engine/random.js';

// Hides from a hand's breadth away: a sea cow's (wrinkles across the body, a pit for every hair, the pale scratches of other animals'
// tusks), and a goat's that has been made into a water skin (stubble that all lies one way, creases, worn places). Worked out once as
// heights in metres on tiles that fit onto themselves, with their slopes, as engine/grain.js does it for walls.

const HIDE = { sea: 0, goat: 1 }, SIZE = [0.52, 0.24]; // metres of a tile
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); }, M = N - 1;

/** Furrows where a noise passes its middle; they fade out where the other noise is low, so that none runs back into itself */
const furrows = (h, n, live, wide, deep, tone, tint) => { for (let k = 0; k < h.length; k++) { const q = (1 - smooth(0, wide, Math.abs(n[k]))) * smooth(-0.16, 0.2, live[k]); h[k] -= deep * q; tone[k] += tint * q; } };
/** Long thin strokes; f(k, how near its middle line 0 .. 1) */
const strokes = (rand, many, long, wide, way, f) => {
  for (let n = 0; n < many; n++) {
    let x = rand() * N, y = rand() * N, a = way(rand);
    const l = long[0] + (long[1] - long[0]) * rand() ** 2, w = wide[0] + (wide[1] - wide[0]) * rand(), bow = (rand() - 0.5) * 0.02, much = 0.4 + 0.6 * rand(), R = Math.ceil(w) + 1;
    for (let j = 0; j < l; j++) {
      x += Math.cos(a); y += Math.sin(a); a += bow / 3;
      const thin = Math.sin(Math.PI * (j + 0.5) / l) ** 0.5, i0 = Math.floor(x), j0 = Math.floor(y);
      for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) { const q = 1 - Math.hypot(i0 + u - x, j0 + v - y) / (w * thin + 0.35); if (q > 0) f(((j0 + v) & M) * N + ((i0 + u) & M), q * much, n); }
    }
  }
};

function sea() {
  const rand = mulberry32(131), h = noise(rand, [[5, 6, 0.0042], [13, 15, 0.0026], [37, 34, 0.0011], [90, 96, 0.0006], [220, 220, 0.0003]]), tone = noise(rand, [[4, 5, 0.5], [11, 9, 0.5], [31, 35, 0.34], [128, 128, 0.26], [256, 256, 0.2]]);
  // (u runs along the body, v up its side: the folds go round it)
  furrows(h, noise(rand, [[19, 4, 0.6], [43, 11, 0.4], [90, 40, 0.12]]), noise(rand, [[9, 7, 0.7], [21, 15, 0.3]]), 0.035, 0.0011, tone, -0.3);
  furrows(h, noise(rand, [[33, 12, 0.6], [70, 30, 0.35]]), noise(rand, [[12, 9, 0.7], [27, 21, 0.3]]), 0.03, 0.0006, tone, -0.16);
  pits(h, rand, 620, 1.2, 2.6, 0.0009, tone, 0);
  pits(tone, rand, 620, 1, 2.2, 0.5);
  const line = field();
  strokes(rand, 46, [30, 230], [0.5, 1.1], (r) => (r() - 0.5) * 1.6 + (r() < 0.25 ? 1.4 : 0), (k, q) => { line[k] = Math.max(line[k], q); });
  for (let k = 0; k < h.length; k++) { tone[k] += line[k] * 1.1; h[k] += line[k] * 0.0002; }
  return [h, tone];
}

function goat() {
  const rand = mulberry32(177), h = noise(rand, [[4, 5, 0.0022], [11, 10, 0.0012], [29, 31, 0.0005], [200, 200, 0.00007]]), tone = noise(rand, [[3, 4, 0.7], [9, 8, 0.5], [40, 44, 0.3], [160, 160, 0.2]]);
  // Creases that branch, as in an old boot
  furrows(h, noise(rand, [[8, 5, 0.7], [17, 12, 0.3], [60, 50, 0.08]]), noise(rand, [[7, 8, 0.8], [19, 16, 0.3]]), 0.02, 0.0005, tone, -0.34);
  furrows(h, noise(rand, [[25, 21, 0.7], [57, 52, 0.3]]), noise(rand, [[10, 11, 0.8], [23, 26, 0.3]]), 0.022, 0.00025, tone, -0.18);
  // What the knife left of the hair: short, stiff, lying towards the tail, thin where the skin is rubbed bare
  const bare = noise(rand, [[4, 4, 0.7], [10, 11, 0.4]]);
  strokes(rand, 9000, [5, 15], [0.35, 0.7], (r) => Math.PI / 2 + (r() - 0.5) * 0.7, (k, q, n) => { if (bare[k] > 0.12) return; h[k] += q * 0.00016; tone[k] += q * (n % 5 ? -0.55 : 0.75); });
  return [h, tone];
}

let _hides = null;
function hides() {
  if (_hides) return _hides;
  const data = new Uint8Array(N * N * 8);
  [sea, goat].forEach((make, i) => pack(make(), [SIZE[i], SIZE[i]], data, N * N * 4 * i));
  _hides = new THREE.DataArrayTexture(data, N, N, 2);
  _hides.wrapS = _hides.wrapT = THREE.RepeatWrapping;
  _hides.magFilter = THREE.LinearFilter;
  _hides.minFilter = THREE.LinearMipmapLinearFilter;
  _hides.generateMipmaps = true;
  _hides.anisotropy = 8;
  _hides.needsUpdate = true;
  return _hides;
}

/** One look at a hide, p in metres on it: xy slope (0.5: none), z height, w tone (0.5: the mean) */
const hideAt = (layer, p) => texture(hides(), p.div(SIZE[layer])).depth(layer);
/** How a height changes across the pixel and down it, by what hideAt gave for p; `much`: how deep */
const steepAt = (look, p, much = 1) => { const s = look.xy.sub(0.502).mul(2 * SLOPE * much); return [dot(s, p.dFdx()), dot(s, p.dFdy())]; };
/** The normal `plain` leaned by heights whose change across and down the pixel is known. (Heights told apart from pixel to pixel would show the squares of 2 x 2 in which they are worked out) */
const leaned = (across, down, plain = normalView, most = 1) => Fn(() => {
  const n = vec3(plain).toVar(), dx = positionView.dFdx().toVar(), dy = positionView.dFdy().toVar(), r1 = dy.cross(n).toVar(), r2 = n.cross(dx).toVar(), det = dx.dot(r1).toVar();
  const slope = r1.mul(across).add(r2.mul(down)).mul(det.sign()).div(max(abs(det), 1e-12)).toVar();
  return normalize(n.sub(slope.mul(min(1, max(length(slope), 1e-6).reciprocal().mul(most)))));
})();

export { HIDE, hideAt, leaned, steepAt };
