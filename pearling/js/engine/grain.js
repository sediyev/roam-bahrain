import * as THREE from 'three/webgpu';
import { texture } from 'three/tsl';
import { mulberry32 } from './random.js';

// What surfaces look like from a hand's breadth away: lime render with the strokes of the trowel, lumps of coral stone in their mortar,
// the grain of wood, trodden sand, the weave of canvas. Each is worked out once when the page loads, as a height in metres on a tile that
// fits onto itself, and kept with its slopes: so one look into it gives the relief, its light and its dirt, and the graphics card
// settles it to its mean where it is far away, so that nothing flickers.
//
// One texture with a layer for each: red and green: slope along u and v (0.5 = flat, SLOPE at the ends), blue: the height, 0 .. 1 between
// the lowest and the highest, alpha: a tone of its own (0.5 = the mean).

const N = 512, SLOPE = 1.6;
const GRAIN = { lime: 0, coral: 1, wood: 2, sand: 3, weave: 4 };
const TILE = [[2.6, 2.6], [2.8, 2.8], [1.0, 2.4], [1.7, 1.7], [0.055, 0.055]]; // metres of a tile along u and v (wood: u in boards' widths)

/** Smooth noise 0 .. 1 that fits onto itself: fx x fy cells on the tile, added to `out` with weight w */
function octave(out, fx, fy, w, rand) {
  const lattice = Float32Array.from({ length: fx * fy }, () => rand() * w), X = new Int32Array(N), X1 = new Int32Array(N), T = new Float32Array(N);
  for (let i = 0; i < N; i++) { const x = i / N * fx, c = Math.floor(x), f = x - c; X[i] = c; X1[i] = (c + 1) % fx; T[i] = f * f * (3 - 2 * f); }
  for (let j = 0, k = 0; j < N; j++) {
    const y = j / N * fy, c = Math.floor(y), f = y - c, t = f * f * (3 - 2 * f), a = c * fx, b = (c + 1) % fy * fx;
    for (let i = 0; i < N; i++, k++) {
      const p = X[i], q = X1[i], s = T[i], top = lattice[a + p] + (lattice[a + q] - lattice[a + p]) * s, low = lattice[b + p] + (lattice[b + q] - lattice[b + p]) * s;
      out[k] += top + (low - top) * t;
    }
  }
  return out;
}
const field = () => new Float32Array(N * N), M = N - 1;
/** Several octaves, their mean at 0 */
function noise(rand, list) {
  const out = field();
  let mean = 0;
  for (const [fx, fy, w] of list) { octave(out, fx, fy, w, rand); mean += w / 2; }
  for (let k = 0; k < out.length; k++) out[k] -= mean;
  return out;
}
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Small round holes (deep > 0) or grains (deep < 0), many of them, r texels wide */
function pits(h, rand, many, r0, r1, deep, tone = null, tint = 0) {
  for (let n = 0; n < many; n++) {
    const x = rand() * N, y = rand() * N, r = r0 + (r1 - r0) * rand() ** 2, d = deep * (0.4 + 0.6 * rand()), a = 0.7 + 0.6 * rand(), R = Math.ceil(r * 1.4), t = tint * (rand() - 0.5);
    for (let j = -R; j <= R; j++) {
      for (let i = -R; i <= R; i++) {
        const q = 1 - (i * i * a + j * j / a) / (r * r);
        if (q <= 0) continue;
        const k = ((Math.floor(y) + j) & M) * N + ((Math.floor(x) + i) & M);
        h[k] -= d * Math.sqrt(q);
        if (tone) tone[k] += t * Math.min(1, q * 3);
      }
    }
  }
}

/** Wide shallow hollows with a low rim */
function dents(h, rand, many, r0, r1, deep) {
  for (let n = 0; n < many; n++) {
    const x = Math.floor(rand() * N), y = Math.floor(rand() * N), r = r0 + (r1 - r0) * rand(), d = deep * (0.3 + 0.7 * rand()), a = 0.6 + 0.8 * rand(), t = rand() * Math.PI, c = Math.cos(t), s = Math.sin(t), R = Math.ceil(r * 1.7);
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) { const u = i * c + j * s, v = j * c - i * s, q = (u * u * a + v * v / a) / (r * r); if (q < 2.6) h[((y + j) & M) * N + ((x + i) & M)] -= d * Math.exp(-q * q * 1.4) * (1 - q * 0.75) + d * 0.1 * Math.exp(-((q - 1.5) ** 2) * 3) * -1.6; }
  }
}

/** Lime put on by hand: no part is quite level, each stroke of the board leaves its flat and a ridge at its edge; sand and small holes in it */
function lime() {
  const rand = mulberry32(31), h = noise(rand, [[4, 4, 0.016], [9, 8, 0.008], [21, 22, 0.0026]]), tone = noise(rand, [[7, 6, 0.34], [31, 29, 0.22], [128, 128, 0.2], [256, 256, 0.3]]), px = 2.6 / N;
  for (let n = 0; n < 190; n++) {
    const cx = rand() * N, cy = rand() * N, a = (rand() - 0.5) * 2.4 + (rand() < 0.5 ? Math.PI / 2 : 0), c = Math.cos(a), s = Math.sin(a), L = 24 + 34 * rand(), W = 9 + 12 * rand(), R = Math.ceil(L + W), bend = (rand() - 0.5) * 0.012;
    const base = h[(Math.floor(cy) & M) * N + (Math.floor(cx) & M)], tilt = (rand() - 0.5) * 0.05, way = (rand() - 0.5) * 0.02, t = (rand() - 0.5) * 0.12;
    for (let j = -R; j <= R; j++) {
      for (let i = -R; i <= R; i++) {
        const u = i * c + j * s, v = j * c - i * s + u * u * bend, m = Math.max(Math.abs(u) / L, Math.abs(v) / W);
        if (m > 1.12) continue;
        const k = ((Math.floor(cy) + j) & M) * N + ((Math.floor(cx) + i) & M), much = smooth(1, 0.8, m) * 0.62, ridge = smooth(0.8, 0.97, Math.abs(v) / W) * smooth(1.12, 1.0, m);
        h[k] += (base + (v * tilt + u * way) * px - h[k]) * much + ridge * 0.0011;
        tone[k] += t * much;
      }
    }
  }
  const grit = noise(rand, [[170, 170, 0.0011], [256, 256, 0.0015]]);
  for (let k = 0; k < h.length; k++) h[k] += grit[k];
  pits(h, rand, 900, 1.2, 4.5, 0.0024);
  pits(h, rand, 700, 1, 2.6, -0.0015, tone, 0.9);
  return [h, tone];
}

/** Lumps and slabs of coral from the shallows, larger and smaller ones, laid roughly in rows, with lime mortar between them */
function coral() {
  const rand = mulberry32(47), GX = 10, GY = 15, cells = [], bend = noise(rand, [[14, 16, 0.5], [37, 39, 0.3]]), bend2 = noise(rand, [[15, 14, 0.5], [35, 41, 0.3]]);
  for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) cells.push({ x: i + (j % 2) * 0.5 + 0.12 + rand() * 0.76, y: j + 0.18 + rand() * 0.64, size: rand() < 0.24 ? -0.26 : rand() * 0.2, tone: rand(), high: rand(), ax: (rand() - 0.5) * 0.2, ay: (rand() - 0.62) * 0.2, live: rand() });
  const h = field(), tone = field(), rough = noise(rand, [[38, 38, 0.02], [90, 90, 0.012], [180, 180, 0.007]]), mortar = noise(rand, [[18, 18, 0.016], [70, 70, 0.006], [220, 220, 0.004]]), px = 2.8 / N;
  for (let y = 0, k = 0; y < N; y++) {
    for (let x = 0; x < N; x++, k++) {
      const u = x / N * GX + bend[k] * 0.62, v = y / N * GY + bend2[k] * 0.62, ci = Math.floor(u), cj = Math.floor(v);
      let one = 9, two = 9, who = null, ox = 0, oy = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -2; i <= 1; i++) {
          const c = cells[((cj + j + GY) % GY) * GX + (ci + i + GX) % GX], dx = u - (c.x + ci + i - (ci + i + GX) % GX), dy = v - (c.y + cj + j - (cj + j + GY) % GY);
          const d = Math.sqrt(dx * dx * 1.05 + dy * dy * 0.92) + c.size;
          if (d < one) { two = one; one = d; who = c; ox = dx; oy = dy; } else if (d < two) two = d;
        }
      }
      const gap = two - one, dome = smooth(0.0, 0.3, gap);
      const stone = dome * (0.035 + 0.022 * who.high) + (ox * who.ax + oy * who.ay) * 0.17 * dome + rough[k] * (0.45 + who.live), fill = 0.0085 + mortar[k];
      const joint = smooth(0.0, 0.007, stone - fill);
      h[k] = joint > 0 ? Math.max(stone, fill) : fill;
      tone[k] = joint * ((who.tone - 0.5) * 0.7 + rough[k] * 7) + (1 - joint) * (0.16 + mortar[k] * 7);
    }
  }
  pits(h, rand, 5200, 1, 3.6, 0.0075, tone, 0); // coral is full of holes
  pits(tone, rand, 2600, 1, 3, 0.26);
  return [h, tone];
}

/** The grain of a plank along v, with a few knots and the cracks that drying leaves */
function wood() {
  const rand = mulberry32(83), warp = noise(rand, [[5, 3, 0.5], [11, 5, 0.22]]), h = field(), tone = field();
  const knots = Array.from({ length: 5 }, () => [rand() * N, rand() * N, 9 + 8 * rand()]);
  const rows = (many, w) => { const g = field(); octave(g, many, 3, w, rand); octave(g, many * 2, 7, w * 0.8, rand); return g; }, broad = rows(16, 0.5), narrow = rows(64, 0.55), hair = rows(170, 0.6);
  for (let y = 0, k = 0; y < N; y++) {
    for (let x = 0; x < N; x++, k++) {
      let push = warp[k] * 40, eye = 0;
      for (const [kx, ky, r] of knots) {
        const dx = ((x - kx + N * 1.5) % N) - N / 2, dy = (((y - ky + N * 1.5) % N) - N / 2) * 0.36, d = Math.hypot(dx, dy);
        if (d < r * 5) { push += Math.sign(dx) * r * Math.exp(-d / r) * 2.2; eye = Math.max(eye, smooth(r * 0.62, r * 0.3, d)); }
      }
      const at = y * N + ((Math.round(x + push) + N * 4) & M), g = broad[at] * 0.4 + narrow[at] * 0.5 + hair[at] * 0.55 - 0.78;
      tone[k] = g * 1.5 - eye * 0.6;
      h[k] = g * 0.0026 - eye * 0.0006;
    }
  }
  for (let n = 0; n < 46; n++) { // cracks along the grain
    let x = rand() * N;
    const y0 = Math.floor(rand() * N), l = 40 + 190 * rand() ** 2, wide = 0.8 + 1.1 * rand();
    for (let j = 0; j < l; j++) {
      x += (rand() - 0.5) * 0.5;
      const much = Math.sin(j / l * Math.PI);
      for (let i = -2; i <= 2; i++) { const q = Math.max(0, 1 - Math.abs(i) / (wide * much + 0.6)), k = ((y0 + j) & M) * N + ((Math.round(x) + i) & M); h[k] -= 0.0016 * q * much; tone[k] -= 0.5 * q * much; }
    }
  }
  return [h, tone];
}

/** Sand many have walked over: dents and small heaps, coarse grains, bits of shell and stone */
function sand() {
  const rand = mulberry32(59), h = noise(rand, [[7, 7, 0.02], [15, 16, 0.013], [33, 31, 0.007], [71, 73, 0.0032]]), tone = noise(rand, [[9, 9, 0.2], [64, 64, 0.16], [256, 256, 0.55]]);
  dents(h, rand, 150, 6, 22, 0.007); // of toes, heels and hooves, half blown away
  for (let k = 0; k < h.length; k++) h[k] += (rand() - 0.5) * 0.0011;
  pits(h, rand, 1500, 1, 2.4, -0.0016, tone, 1.1);
  pits(h, rand, 170, 1.6, 4.5, -0.0034, tone, 1.8);
  return [h, tone];
}

/** Canvas: threads over and under each other, no two of one thickness, here and there a slub */
function weave() {
  const rand = mulberry32(97), n = 32, step = N / n, warp = Array.from({ length: n }, () => [0.8 + 0.35 * rand(), rand() - 0.5]), weft = Array.from({ length: n }, () => [0.8 + 0.35 * rand(), rand() - 0.5]), h = field(), tone = field(), fuzz = noise(rand, [[128, 128, 0.3], [256, 256, 0.3]]), slub = noise(rand, [[8, 32, 0.5], [32, 8, 0.5]]);
  for (let y = 0, k = 0; y < N; y++) {
    for (let x = 0; x < N; x++, k++) {
      const i = Math.floor(x / step), j = Math.floor(y / step), u = (x / step - i) * 2 - 1, v = (y / step - j) * 2 - 1, over = (i + j) & 1;
      const a = warp[i], b = weft[j], up = Math.max(0, 1 - (u / a[0]) ** 2) * (over ? 1 - v * v * 0.55 : 0.42 - 0.3 * (1 - v * v)), side = Math.max(0, 1 - (v / b[0]) ** 2) * (over ? 0.42 - 0.3 * (1 - u * u) : 1 - u * u * 0.55);
      h[k] = Math.max(up, side) * 0.00042 * (1 + slub[k] * 0.5) + fuzz[k] * 0.00008;
      tone[k] = (up > side ? a[1] : b[1]) * 0.5 + fuzz[k] * 0.7 + (Math.max(up, side) - 0.62) * 0.9;
    }
  }
  return [h, tone];
}

/** Heights and tones of one layer, packed. (Only numbers: tests can look at it without a browser) */
function pack([h, tone], [wide, high], data, from) {
  let low = Infinity, top = -Infinity, mean = 0;
  for (let k = 0; k < h.length; k++) mean += tone[k] / h.length;
  for (let k = 0; k < h.length; k++) { if (h[k] < low) low = h[k]; if (h[k] > top) top = h[k]; }
  const sx = N / wide / 2 / SLOPE * 127, sy = N / high / 2 / SLOPE * 127, span = 255 / (top - low), byte = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let y = 0, k = 0, d = from; y < N; y++) {
    const up = ((y + 1) & M) * N, down = ((y - 1) & M) * N;
    for (let x = 0; x < N; x++, k++, d += 4) {
      data[d] = byte(128 + (h[y * N + ((x + 1) & M)] - h[y * N + ((x - 1) & M)]) * sx);
      data[d + 1] = byte(128 + (h[up + x] - h[down + x]) * sy);
      data[d + 2] = (h[k] - low) * span;
      data[d + 3] = byte(128 + (tone[k] - mean) * 127);
    }
  }
}

const MAKE = [lime, coral, wood, sand, weave];
const makeGrain = () => { const data = new Uint8Array(N * N * 4 * MAKE.length); MAKE.forEach((make, i) => pack(make(), TILE[i], data, N * N * 4 * i)); return data; };

let _grain = null;
function grainTexture() {
  if (_grain) return _grain;
  _grain = new THREE.DataArrayTexture(makeGrain(), N, N, MAKE.length);
  _grain.wrapS = _grain.wrapT = THREE.RepeatWrapping;
  _grain.magFilter = THREE.LinearFilter;
  _grain.minFilter = THREE.LinearMipmapLinearFilter;
  _grain.generateMipmaps = true;
  _grain.anisotropy = 8;
  _grain.needsUpdate = true;
  return _grain;
}

/** One look at a layer, at p in tiles; gx, gy: how p changes across the pixel (taken outside of any If) */
const grainAt = (layer, p, gx, gy) => texture(grainTexture(), p).depth(layer).grad(gx, gy);

export { GRAIN, N, SLOPE, TILE, dents, field, grainAt, grainTexture, makeGrain, noise, pack, pits };
