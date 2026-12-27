import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, uniform, renderGroup, positionView, normalView, texture, dot, floor, fract, sin, step, mix, max, min, clamp
} from 'three/tsl';
import { mulberry32 } from './random.js';

// Noise, bump mapping and the wind-wave texture shared by all the shaders here. Taken over from Roam Bahrain
// (js/tsl-materials.js), so that this version stands on its own.

// What the time of day (sky.js) tells every material; in the render group, so that they are uploaded once a frame
const skyUniforms = {
  uSunColor: uniform(new THREE.Color(0xffca92)).setGroup(renderGroup),
  uSunDir: uniform(new THREE.Vector3(0.9, 0.2, -0.3).normalize()).setGroup(renderGroup),
  uHorizon: uniform(new THREE.Color(0xebd1b5)).setGroup(renderGroup),
  uBounce: uniform(0.52).setGroup(renderGroup), // what sunlit sand and pale walls throw into the shade
  uLamps: uniform(0).setGroup(renderGroup) // 0 by day .. 1 when the oil lamps are lit
};

// The leaf helpers below with a layout (setLayout) are WGSL functions, built once per shader; without one, a Fn's body
// is built again into the shader at every call.

// Deterministic 2D -> [0, 1) hash: fract(sin(dot(p, k)) * 43758.5) on the input wrapped (exactly) into [0, 1024), so
// sin's argument stays below ~1e5. Unwrapped, it reaches the millions for centimetre detail a few hundred metres from
// the origin, where sin loses its precision and the hash breaks down into rows & stripes of repeats.
const hash2D = Fn(([p]) => {
  return hashWrapped(fract(vec2(p).mul(1.0 / 1024.0)).mul(1024.0));
}).setLayout({ name: 'hash2D', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });
const hashWrapped = (q) => fract(sin(dot(q, vec2(12.9898, 78.233))).mul(43758.5453));

// Smooth 2D value noise in TSL (its lattice wraps every 1024 cells, like hash2D's: the cell is wrapped once and its far
// corners wrap round to 0 with it, so the noise stays continuous across the wrap)
const noise2D = Fn(([p]) => {
  const pv = vec2(p).toVar();
  const i = floor(pv).toVar();
  const f = fract(pv).toVar();
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0))).toVar();
  const i0 = fract(i.mul(1.0 / 1024.0)).mul(1024.0).toVar();
  const i1 = i0.add(1.0).mul(step(i0, vec2(1022.5))).toVar();
  const a = hashWrapped(i0);
  const b = hashWrapped(vec2(i1.x, i0.y));
  const c = hashWrapped(vec2(i0.x, i1.y));
  const d = hashWrapped(i1);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}).setLayout({ name: 'noise2D', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

// Value noise from a table: 256 x 256 random lattice values in four independent channels, interpolated by the texture
// unit (the fade applied to the coordinates first): one fetch for what noise2D works out from four hashes, and four
// layers at once. The lattice repeats every 256 cells, wrapped exactly so the coordinates stay small. The filtering's
// fixed-point weights step in 1/256ths of a cell: fine for tones & masks, too coarse for bump relief (which keeps
// noise2D). tableCell: one cell's four values, unfiltered (cells are whole numbers).
const NOISE_TABLE = 256;
let _noiseTable = null;
function noiseTable() {
  if (_noiseTable) return _noiseTable;
  const data = new Uint8Array(NOISE_TABLE * NOISE_TABLE * 4);
  let seed = 0x2545f491;
  for (let i = 0; i < data.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = seed >>> 24;
  }
  _noiseTable = new THREE.DataTexture(data, NOISE_TABLE, NOISE_TABLE, THREE.RGBAFormat);
  _noiseTable.wrapS = _noiseTable.wrapT = THREE.RepeatWrapping;
  _noiseTable.magFilter = THREE.LinearFilter;
  // Mipmaps & anisotropy for tableNoiseFiltered; every other lookup reads level 0
  _noiseTable.minFilter = THREE.LinearMipmapLinearFilter;
  _noiseTable.generateMipmaps = true;
  _noiseTable.anisotropy = 16;
  _noiseTable.needsUpdate = true;
  return _noiseTable;
}
const tableNoise = Fn(([p]) => {
  const pv = vec2(p).toVar();
  const i = floor(pv);
  const f = pv.sub(i);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return texture(noiseTable(), fract(i.mul(1.0 / NOISE_TABLE)).add(u.add(0.5).mul(1.0 / NOISE_TABLE))).level(0);
});
const tableCell = (i) => texture(noiseTable(), fract(vec2(i).mul(1.0 / NOISE_TABLE)).add(0.5 / NOISE_TABLE)).level(0);
// The same noise filtered for the pixel's footprint by the texture unit, trilinear & anisotropic from the gradients of p
// across the pixel (gx, gy): it settles to its mean as its cells shrink below a pixel, and at grazing angles keeps its
// detail along the footprint's short axis, as a texture would, instead of fading out with the long one. The gradients
// need uniform control flow (take them first); the lookup itself can go in a branch.
const tableNoiseFiltered = Fn(([p, gx, gy]) => {
  const pv = vec2(p).toVar();
  const i = floor(pv);
  const f = pv.sub(i);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return texture(noiseTable(), fract(i.mul(1.0 / NOISE_TABLE)).add(u.add(0.5).mul(1.0 / NOISE_TABLE)))
    .grad(vec2(gx).mul(1.0 / NOISE_TABLE), vec2(gy).mul(1.0 / NOISE_TABLE));
});

/**
 * Mikkelsen's Surface-Gradient Hardware Derivative Bump Mapping (ported from CityGeneratorUtils.js)
 * Wrapped in Fn() so `height` is evaluated once into a scalar parameter before dFdx/dFdy!
 */
const bumpNormal = Fn(([height]) => {
  const h = float(height).toVar();
  const dpdx = positionView.dFdx();
  const dpdy = positionView.dFdy();
  const r1 = dpdy.cross(normalView);
  const r2 = normalView.cross(dpdx);
  const det = dpdx.dot(r1);
  const grad = det.sign().mul(h.dFdx().mul(r1).add(h.dFdy().mul(r2)));
  return det.abs().mul(normalView).sub(grad).normalize();
});

/**
 * Box-Filtered Periodic Pulse: fraction of a footprint `w` wide around `x` where fract() lies in [a, b].
 * Exact anti-aliasing that settles to the mean coverage (b - a) once a period shrinks below a pixel, so facade grids
 * don't shimmer or moiré at distance & grazing angles. Pass the in-cell coordinate (fract) for precision.
 */
const filteredPulse = Fn(([x, a, b, w]) => {
  const p = float(x).toVar();
  const lo = float(a).toVar();
  const hi = float(b).toVar();
  const hw = max(float(w), 0.0001).mul(0.5).toVar();
  const integral = (t) => floor(t).mul(hi.sub(lo)).add(clamp(fract(t), lo, hi).sub(lo));
  return integral(p.add(hw)).sub(integral(p.sub(hw))).div(hw.mul(2.0));
}).setLayout({
  name: 'filteredPulse',
  type: 'float',
  inputs: [{ name: 'x', type: 'float' }, { name: 'a', type: 'float' }, { name: 'b', type: 'float' }, { name: 'w', type: 'float' }]
});

/**
 * `detail()` where `active` holds, else `flat`, the value the detail's own fade settles to: texture that the pixel
 * footprint or the distance has faded out is skipped instead of computed and multiplied by zero. Call inside a Fn, with
 * every input that is shared with other code or takes derivatives already in a variable.
 */
function fadedDetail(active, flat, detail) {
  const out = float(flat).toVar();
  If(active, () => {
    out.assign(detail());
  });
  return out;
}

/**
 * Tileable wind-wave texture shared by every water surface, synthesised once on the CPU: a random-phase directional
 * wind-sea spectrum (k^-4 saturation range above a spectral peak, cos² spreading) inverse-FFT'd to height & slopes.
 * RGBA half-float: R,G = slope (dh/du, dh/dv in tile units, unit RMS), B = squared slope, A = height (unit RMS).
 * The box-filtered mip chain is averaged in float, so trilinear / anisotropic sampling returns the mean slope AND the
 * mean squared slope over each pixel footprint: their difference is the slope variance of waves too small to resolve,
 * which sea.js turns into GGX roughness (LEAN mapping) instead of letting them shimmer.
 */
let _waterWaveTexture = null;

// In-place 2D inverse FFT (unnormalised, n = power of two) on separate real / imaginary arrays
function fft2DInverse(re, im, n) {
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const fft1D = () => {
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = ar[i]; ar[i] = ar[j]; ar[j] = t;
        t = ai[i]; ai[i] = ai[j]; ai[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const wr = Math.cos((2 * Math.PI) / len);
      const wi = Math.sin((2 * Math.PI) / len);
      for (let i = 0; i < n; i += len) {
        let cr = 1;
        let ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k;
          const b = a + half;
          const tr = ar[b] * cr - ai[b] * ci;
          const ti = ar[b] * ci + ai[b] * cr;
          ar[b] = ar[a] - tr; ai[b] = ai[a] - ti;
          ar[a] += tr; ai[a] += ti;
          const nr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = nr;
        }
      }
    }
  };
  for (let pass = 0; pass < 2; pass++) { // rows, then columns
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) { const idx = pass === 0 ? r * n + c : c * n + r; ar[c] = re[idx]; ai[c] = im[idx]; }
      fft1D();
      for (let c = 0; c < n; c++) { const idx = pass === 0 ? r * n + c : c * n + r; re[idx] = ar[c]; im[idx] = ai[c]; }
    }
  }
}

function getWaterWaveTexture() {
  if (_waterWaveTexture) return _waterWaveTexture;
  const N = 256;
  const size = N * N;
  const rand = mulberry32(0x2f6b9d1);
  const gRe = new Float64Array(size);
  const gIm = new Float64Array(size);
  for (let i = 0; i < size; i++) { // complex Gaussian white noise (Box-Muller)
    const r = Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-9)));
    const a = 2 * Math.PI * rand();
    gRe[i] = r * Math.cos(a);
    gIm[i] = r * Math.sin(a);
  }

  const sRe = new Float64Array(size); // slope field packed as dh/du + i dh/dv
  const sIm = new Float64Array(size);
  const hRe = new Float64Array(size); // height field
  const hIm = new Float64Array(size);
  const kPeak = 5.0; // spectral peak (cycles per tile)
  const kCut = 56.0; // soft high cut, well inside Nyquist so slopes stay resolved at mip 0
  const windU = Math.cos(0.3);
  const windV = Math.sin(0.3);
  for (let y = 0; y < N; y++) {
    const ky = y < N / 2 ? y : y - N;
    for (let x = 0; x < N; x++) {
      const kx = x < N / 2 ? x : x - N;
      const k = Math.hypot(kx, ky);
      if (k < 1 || k > N / 2 - 2) continue;
      const c = (kx * windU + ky * windV) / k;
      const spread = 0.22 + c * c; // mostly along the wind axis, with some cross-sea
      const amp = Math.sqrt(spread * Math.exp(-1.25 * (kPeak / k) ** 2 - (k / kCut) ** 2)) / (k * k);
      const i = y * N + x;
      const m = ((N - y) % N) * N + ((N - x) % N); // index of -k: H(-k) = conj(H(k)) keeps both fields real
      const aRe = (gRe[i] + gRe[m]) * amp;
      const aIm = (gIm[i] - gIm[m]) * amp;
      hRe[i] = aRe;
      hIm[i] = aIm;
      sRe[i] = -kx * aIm - ky * aRe; // FFT⁻¹(i·kx·H − ky·H) = dh/du + i·dh/dv (up to 2π, normalised below)
      sIm[i] = kx * aRe - ky * aIm;
    }
  }
  fft2DInverse(sRe, sIm, N);
  fft2DInverse(hRe, hIm, N);

  let s2 = 0;
  let h2 = 0;
  for (let i = 0; i < size; i++) {
    s2 += sRe[i] * sRe[i] + sIm[i] * sIm[i];
    h2 += hRe[i] * hRe[i];
  }
  const sNorm = 1 / Math.sqrt(s2 / size);
  const hNorm = 1 / Math.sqrt(h2 / size);

  let w = N;
  let level = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    const sx = sRe[i] * sNorm;
    const sy = sIm[i] * sNorm;
    level[i * 4] = sx;
    level[i * 4 + 1] = sy;
    level[i * 4 + 2] = sx * sx + sy * sy;
    level[i * 4 + 3] = hRe[i] * hNorm;
  }
  const toHalf = THREE.DataUtils.toHalfFloat;
  const mipmaps = [];
  for (;;) {
    const data = new Uint16Array(level.length);
    for (let i = 0; i < level.length; i++) data[i] = toHalf(level[i]);
    mipmaps.push({ data, width: w, height: w });
    if (w === 1) break;
    const h = w >> 1;
    const next = new Float32Array(h * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < h; x++) {
        for (let c = 0; c < 4; c++) {
          const a = (2 * y * w + 2 * x) * 4 + c;
          next[(y * h + x) * 4 + c] = 0.25 * (level[a] + level[a + 4] + level[a + w * 4] + level[a + w * 4 + 4]);
        }
      }
    }
    level = next;
    w = h;
  }

  const tex = new THREE.DataTexture(mipmaps[0].data, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mipmaps = mipmaps;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = false;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  _waterWaveTexture = tex;
  return tex;
}

export { skyUniforms, hash2D, noise2D, tableNoise, tableCell, tableNoiseFiltered, bumpNormal, filteredPulse, fadedDetail, getWaterWaveTexture };
