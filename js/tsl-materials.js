import * as THREE from 'three/webgpu';
import {
  Fn,
  float,
  vec2,
  vec3,
  vec4,
  mat3,
  color,
  uniform,
  attribute,
  varying,
  positionGeometry,
  positionLocal,
  positionWorld,
  positionView,
  positionViewDirection,
  normalLocal,
  normalWorld,
  normalWorldGeometry,
  normalView,
  normalViewGeometry,
  modelNormalMatrix,
  frontFacing,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  screenSize,
  uv,
  time,
  sin,
  cos,
  abs,
  floor,
  fract,
  mod,
  min,
  max,
  clamp,
  mix,
  step,
  smoothstep,
  dot,
  length,
  normalize,
  reflect,
  pow,
  log2,
  exp2,
  sign,
  fwidth,
  texture,
  mrt,
  If,
  sqrt,
  specularColor,
  specularColorBlended,
  specularF90
} from 'three/tsl';
import { mulberry32 } from './random.js';
import { roadMap, shoreMap, coastMap, KERB, LANES } from './ground-maps.js';

// Procedural city materials: facades and interiors, vegetation, roads, water and lighting effects.

// Shared live uniforms controlled by lighting / time-of-day presets
const cityUniforms = {
  uSunColor: uniform(new THREE.Color(0xffca92)),
  uSkyTopColor: uniform(new THREE.Color(0x2c568c)),
  uSkyHorizonColor: uniform(new THREE.Color(0xebd1b5)),
  uSkySunDir: uniform(new THREE.Vector3(-0.66, 0.34, -0.67).normalize()),
  uInteriorGlow: uniform(0.78),
  uCanyonBounce: uniform(0.52)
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
 * Filter-Width Anti-Aliased Filled Band (ported from CityGenerator.js)
 * Wrapped in Fn() so its inputs are evaluated once into variables before fwidth (inlined at each call: a WGSL function
 * can't take the derivatives of its caller's values).
 */
const lineAA = Fn(([coord, halfWidth]) => {
  const c = float(coord).toVar();
  const hw = float(halfWidth).toVar();
  const aa = fwidth(c).max(0.0001).toVar();
  const effHw = max(hw, aa.mul(0.5)).toVar();
  const cov = smoothstep(effHw.add(aa), effHw.sub(aa), abs(c));
  return cov.mul(min(float(1.0), hw.div(effHw)));
});

/**
 * Filter-Width Anti-Aliased Repeating Grid Line (ported from CityGenerator.js & SidewalkGenerator.js)
 */
const gridLine = Fn(([coord, period, halfWidth]) => {
  const p = float(period).toVar();
  const g = float(coord).div(p).toVar();
  const d = float(0.5).sub(abs(fract(g).sub(0.5))).toVar();
  const aa = fwidth(g).max(0.0001).toVar();
  const hw = float(halfWidth).div(p).toVar();
  const effHw = max(hw, aa.mul(0.5)).toVar();
  const cov = smoothstep(effHw.add(aa), effHw.sub(aa), d);
  return cov.mul(min(float(1.0), hw.div(effHw)));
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

// Share of [x - s, x + s] covered by the non-repeating interval [a, b].
const boxCoverage = Fn(([x, a, b, s]) => {
  const xv = float(x).toVar();
  const sv = max(float(s), 0.001).toVar();
  return clamp(min(xv.add(sv), b).sub(max(xv.sub(sv), a)).div(sv.mul(2.0)), 0.0, 1.0);
}).setLayout({
  name: 'boxCoverage',
  type: 'float',
  inputs: [{ name: 'x', type: 'float' }, { name: 'a', type: 'float' }, { name: 'b', type: 'float' }, { name: 's', type: 'float' }]
});

// Keep distant lit windows in 1–2 pixel clusters. Adjacent world-anchored scales cross-fade, and
// the half-width inset leaves room for filtering at cell edges while preserving mean brightness.
const distantWindowLight = Fn(([grid, fw, probability, seed, lod]) => {
  const light = float(probability).toVar();
  If(cityUniforms.uInteriorGlow.greaterThan(0.5).and(lod.greaterThan(0.0)), () => {
    const level = log2(max(max(fw.x, fw.y).mul(4.0), 2.0)).toVar();
    const scale = exp2(floor(level)).toVar();
    const cluster = (size) => {
      const p = grid.div(size).toVar();
      const width = fw.div(size).toVar();
      const lit = step(float(1.0).sub(probability), hash2D(floor(p).add(vec2(seed, 73.1))));
      const coverage = filteredPulse(fract(p.x), 0.25, 0.75, width.x)
        .mul(filteredPulse(fract(p.y), 0.25, 0.75, width.y));
      return lit.mul(coverage).mul(4.0);
    };
    const clustered = mix(cluster(scale), cluster(scale.mul(2.0)), smoothstep(0.0, 1.0, fract(level)));
    light.assign(mix(probability, clustered, smoothstep(0.5, 1.2, cityUniforms.uInteriorGlow)));
  });
  return light;
});

/**
 * Share of the sky a surface sees (aoNode), by its height alone: the city is low and its streets are wide, so they lie
 * nearly open and only the foot of the walls is a little darker. Screen-space AO adds the real corners.
 */
const canyonSkyAONode = Fn(() => mix(float(0.86), float(1.0), smoothstep(0.0, 9.0, positionWorld.y)));

// The frame that cracks, utility cuts and sidewalk flags are laid in: world xz turned to the city's main street
// headings. Streets run at any angle, but 72% of their length lies within 20 degrees of one of its axes.
const STREET_TURN = 19.7 * Math.PI / 180;
const streetFrame = (xz) => vec2(
  xz.x.mul(Math.cos(STREET_TURN)).sub(xz.y.mul(Math.sin(STREET_TURN))),
  xz.x.mul(Math.sin(STREET_TURN)).add(xz.y.mul(Math.cos(STREET_TURN)))
);

// Camera-independent facade frame: the view/world normal round trip can change the dominant axis on 45-degree
// walls. Resolve near-ties in the vertex shader and keep that choice flat across each face.
const facadeNormalVertex = normalize(modelNormalMatrix.mul(normalLocal));
const facadeWorldNormal = varying(facadeNormalVertex, 'vFacadeWorldNormal').normalize();
const facadeAlongZ = varying(
  step(abs(facadeNormalVertex.z).sub(0.0001), abs(facadeNormalVertex.x)),
  'vFacadeAlongZ'
).setInterpolation(THREE.InterpolationSamplingType.FLAT, THREE.InterpolationSamplingMode.EITHER);

// Walls on a street have shops or a solid ground floor with entrances, the other outer walls (`side`) plain windows down
// to the ground, courtyards (`rear`) the same; the ones against a neighbour (`lotLine`) are plain cement render.
const WALL_KINDS = { shop: 0, front: 1, side: 2, rear: 3, lotLine: 4 };

// The shops: the name on their sign bands and awnings (a 64 px row each of the label atlas, white on clear) and the
// word on their blade signs (js/storefront-details.js)
const STOREFRONTS = [
  ['CORNER MARKET', 'DELI'], ['COFFEE & BAKERY', 'CAFE'], ['BOOKS & RECORDS', 'BOOKS'], ['NEIGHBORHOOD DELI', 'DELI'],
  ['CLEANERS', 'CLEANERS'], ['FLOWERS', 'FLOWERS'], ['HARDWARE', 'HARDWARE'], ['PIZZA', 'PIZZA'],
  ['NAIL SALON', 'NAILS'], ['WINE & LIQUORS', 'WINE'], ['PHARMACY', 'PHARMACY'], ['BAGELS', 'BAGELS'],
  ['LAUNDROMAT', 'LAUNDRY'], ['OPTICIAN', 'OPTICAL'], ['SHOE REPAIR', 'SHOES'], ['THAI KITCHEN', 'THAI']
].map(([name, blade]) => ({ name, blade }));
let _storefrontSignTexture;

function getStorefrontSignTexture() {
  if (_storefrontSignTexture) return _storefrontSignTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 64 * STOREFRONTS.length;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.font = '700 32px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  STOREFRONTS.forEach(({ name }, i) => ctx.fillText(name, 256, i * 64 + 32, 464));
  _storefrontSignTexture = new THREE.CanvasTexture(canvas);
  return _storefrontSignTexture;
}

// The shop name in `row` of the label atlas, at u (0..1 left to right) and v (0..1 down the letters)
function storefrontLabel(row, u, v) {
  const rows = STOREFRONTS.length;
  return texture(getStorefrontSignTexture(), vec2(u.clamp(0, 1), float(1).sub(row.add(v.clamp(0, 1)).div(rows))));
}

// Shop signs, backlit awnings and the lights under them come on with the evening: 0 by day and at golden hour (an
// uInteriorGlow of 0.24 and 0.48), 1 from twilight on (1.25 and 1.55)
const SHOP_NIGHT = [0.5, 1.4];
const shopNightFactor = () => smoothstep(SHOP_NIGHT[0], SHOP_NIGHT[1], cityUniforms.uInteriorGlow);

// The value of `values` at t (0..1), stepping through them in equal shares: colours (hex) or nodes
const pickNode = (t, values, make = color) => values.map((v) => typeof v === 'number' ? make(v) : v)
  .reduce((acc, v, i) => mix(acc, v, step(i / values.length, t)));

// The front of one shop (a quad of building-footprints.js). wall: metres from its left end seen from the street, its
// width and the height of its top; shop: who keeps it (building-details.js shopAt): a seed for the hashes that pick its
// door side, frame, base and sign, its name, whether it is lit and whether an awning carries its name instead of the
// sign band; y: world height. The glass shows the shop behind it, and the dark ones pull their roll-down gates in the
// evening. Returns a mat3: colour, emission, and roughness, metalness & relief.
function storefront(wall, shop, y) {
  const x = wall.x, width = wall.y, top = wall.z;
  const fw = vec2(fwidth(x), fwidth(y)).toVar();
  // Walls too narrow for a shop are left as dark panels
  const mask = step(2.4, width);

  // One branch works out all of the outputs at once
  return Fn(() => {
    const out = mat3(vec3(0.07, 0.068, 0.064), vec3(0), vec3(0.55, 0, 0)).toVar();
    If(mask.greaterThan(0.001), () => {
      // Whole again after interpolation: the hashes would turn its rounding errors into noise
      const id = vec2(floor(shop.x.add(0.5)), 0);
      const lit = shop.z;
      const choice = hash2D(id.add(vec2(3.1, 17.2)));
      const style = hash2D(id.add(vec2(5.3, 71.9)));
      const signPick = hash2D(id.add(vec2(61.7, 2.9)));
      const gatePick = hash2D(id.add(vec2(91.7, 13.3)));
      const band = (p, a, b, w) => boxCoverage(p, a, b, w.mul(0.5));
      const night = shopNightFactor();

      // The door at one end; the display window fills the rest, split into panes of about 2 m under a row of transoms
      const doorRight = step(0.5, choice);
      const doorX = mix(float(0.24), width.sub(1.36), doorRight);
      const door = band(x, doorX, doorX.add(1.12), fw.x);
      const spanA = mix(doorX.add(1.18), float(0.18), doorRight);
      const spanB = mix(width.sub(0.18), doorX.sub(0.06), doorRight);
      const paneW = spanB.sub(spanA).div(max(floor(spanB.sub(spanA).div(2.1).add(0.5)), 1));
      const paneBar = float(0.028).div(paneW);
      const mullion = filteredPulse(fract(x.sub(spanA).div(paneW).add(0.5)), float(0.5).sub(paneBar), float(0.5).add(paneBar), fw.x.div(paneW))
        .mul(band(x, spanA.add(0.1), spanB.sub(0.1), fw.x));
      const inDisplay = band(x, spanA, spanB, fw.x);
      const display = inDisplay.mul(band(y, 0.58, 2.46, fw.y)).mul(float(1).sub(mullion));
      const lightW = width.sub(0.36).div(max(floor(width.sub(0.36).div(1.25).add(0.5)), 1));
      const lightBar = float(0.022).div(lightW);
      const transomBar = filteredPulse(fract(x.sub(0.18).div(lightW).add(0.5)), float(0.5).sub(lightBar), float(0.5).add(lightBar), fw.x.div(lightW));
      const transom = band(x, 0.18, width.sub(0.18), fw.x).mul(band(y, 2.53, 2.86, fw.y)).mul(float(1).sub(transomBar));
      const doorPane = band(x, doorX.add(0.09), doorX.add(1.03), fw.x).mul(band(y, 0.36, 2.38, fw.y));
      const handle = band(x, doorX.add(0.85), doorX.add(0.89), fw.x).mul(band(y, 1.05, 1.46, fw.y));
      const kickplate = door.mul(band(y, 0.23, 0.34, fw.y));
      const glazing = max(max(display, transom), doorPane).mul(float(1).sub(handle)).clamp(0, 1);
      const bulkhead = inDisplay.mul(band(y, 0, 0.58, fw.y));
      const housing = band(y, 2.88, 2.99, fw.y);
      // The sign band fills the rest of the shop front, up to a thin coping
      const signTop = top.sub(0.08);
      const signPanel = band(x, 0.1, width.sub(0.1), fw.x).mul(band(y, 2.99, signTop, fw.y));

      // Roll-down gates: shops that stay dark close at their own moment of the evening (time-of-day changes animate
      // uInteriorGlow, so the gates come down one after another), and vacant ones stay shut all day
      const dark = float(1).sub(lit);
      const vacant = dark.mul(step(gatePick, 0.25));
      const closeAt = mix(0.55, 1.35, fract(gatePick.mul(7.31)));
      const lowered = max(vacant, dark.mul(smoothstep(closeAt.sub(0.06), closeAt.add(0.06), cityUniforms.uInteriorGlow)));
      const gateBottom = mix(float(2.88), float(0.22), lowered);
      const gate = band(x, 0.1, width.sub(0.1), fw.x).mul(band(y, gateBottom, 2.88, fw.y)).toVar();
      const slats = filteredPulse(fract(y.sub(gateBottom).div(0.095)), 0, 0.2, fw.y.div(0.095));
      const seen = glazing.mul(float(1).sub(gate)).toVar();

      // Anodised aluminium, dark bronze or black steel frames, or painted wood; polished granite, stone, a panel or
      // tiles under the windows
      const paint = pickNode(fract(style.mul(7.7)), [0x24432f, 0x5c1f1d, 0x1f2c46, 0xcfc6ae]);
      const frameColor = pickNode(style, [0xa3a7a9, 0xa3a7a9, 0x3b3027, 0x1b1d1f, paint, paint]);
      const frameRough = pickNode(style, [0.34, 0.34, 0.38, 0.42, 0.56, 0.56], float);
      const frameMetal = pickNode(style, [0.85, 0.85, 0.75, 0.55, 0, 0], float);
      const basePick = fract(style.mul(13.7));

      // Sign bands: dark, red, green or blue with gold or white letters, or cream with black or red; most open shops
      // light their letters at night
      const signBg = pickNode(signPick, [0x121314, 0x173a2a, 0x7c1518, 0x15274b, 0xe4dac2, 0x2a2a2e]);
      const lightSign = step(4 / 6, signPick).mul(float(1).sub(step(5 / 6, signPick)));
      const inkPick = step(0.5, fract(signPick.mul(13.1)));
      const ink = mix(mix(color(0xd8b25c), color(0xf2efe6), inkPick), mix(color(0x1b1b1b), color(0x9c1c1c), inkPick), lightSign);
      const signGlow = lit.mul(step(0.35, fract(signPick.mul(5.3)))).mul(float(1).sub(lightSign));
      // Under an awning the band is a plain fascia: the awning carries the name
      const lettered = float(1).sub(shop.w);
      const border = signPanel.mul(step(0.5, fract(signPick.mul(3.7)))).mul(lettered)
        .mul(float(1).sub(band(x, 0.15, width.sub(0.15), fw.x).mul(band(y, 3.035, signTop.sub(0.045), fw.y))));
      // The name, centred on the band in the atlas's 8:1 proportions: up to 0.62 m tall, narrower shops get smaller ones
      const textW = min(min(signTop.sub(3.09), 0.62).mul(8), width.mul(0.82));
      const textH = textW.div(8);
      const signUV = vec2(x.sub(width.mul(0.5)).div(textW).add(0.5), y.sub(signTop.add(2.99).mul(0.5)).div(textH).add(0.5));
      const signLod = log2(max(fw.x.mul(512).div(textW), fw.y.mul(64).div(textH)));
      const signMask = band(signUV.x, 0, 1, fw.x.div(textW))
        .mul(band(signUV.y, 0, 1, fw.y.div(textH))).mul(float(1).sub(smoothstep(4, 6, signLod))).mul(lettered);
      const signInk = float(0).toVar();
      If(signMask.greaterThan(0.001), () => {
        const row = floor(shop.y.mul(STOREFRONTS.length));
        signInk.assign(storefrontLabel(row, signUV.x, float(1).sub(signUV.y)).level(signLod.clamp(0, 5)).a.mul(signMask));
      });

      // Granite speckle and tile grout under the windows, averaged away before they get smaller than a pixel
      const base = pickNode(basePick, [0x16171a, 0x6f6c67, frameColor.mul(0.85), 0xd6cfbd]).toVar();
      If(bulkhead.greaterThan(0.001), () => {
        const fine = float(1).sub(smoothstep(0.004, 0.015, max(fw.x, fw.y)));
        const speckle = noise2D(vec2(x, y).mul(70)).sub(0.5).mul(fine).mul(step(basePick, 0.5));
        const grout = max(filteredPulse(fract(x.div(0.15)), 0, 0.08, fw.x.div(0.15)), filteredPulse(fract(y.div(0.15)), 0, 0.08, fw.y.div(0.15)))
          .mul(step(0.75, basePick));
        base.assign(mix(base.mul(speckle.mul(0.7).add(1)), color(0x8f8a80), grout));
      });
      const frame = mix(frameColor, color(0x9a9c98), max(handle, kickplate));
      const hood = mix(frameColor, color(0x7d8082), 0.6);
      const signFace = mix(signBg, ink, max(signInk, border));
      const surface = mix(mix(mix(frame, base, bulkhead), hood, housing), signFace, signPanel);

      const gateFinish = fract(gatePick.mul(3.3));
      const gateColor = vec3(0).toVar();
      If(gate.greaterThan(0.001), () => {
        const steel = pickNode(gateFinish, [0x8b8e8d, 0x8b8e8d, 0x74777a, 0x2f4a3a, 0x6e2a24, 0x2c3f5c]);
        const rise = y.sub(gateBottom);
        const grime = smoothstep(1.2, 0.0, rise).mul(0.3).add(noise2D(vec2(x.mul(0.8), y.mul(3.0)).add(id)).mul(0.15));
        const ribbed = mix(steel, steel.mul(0.55), slats).mul(float(1).sub(grime));
        // Graffiti, kept off the bottom bar: marker tags scribbled in patches (iso-lines of noise) on most gates, and
        // a bubble-letter piece (filled noise blobs with a dark outline) on a third of them
        const wall = band(y, 0.45, 2.3, fw.y).mul(band(x, 0.3, width.sub(0.3), fw.x));
        const where = vec2(x, y).add(id.mul(17.0));
        const patch = smoothstep(0.5, 0.58, noise2D(where.mul(vec2(0.9, 1.6)))).mul(band(y, 0.8, 2.0, fw.y));
        const scribble = noise2D(where.mul(vec2(4.5, 7.5)));
        const tag = float(1).sub(smoothstep(0.03, 0.055, abs(scribble.sub(0.5)))).mul(patch).mul(step(0.3, fract(gatePick.mul(11.7))));
        const blob = noise2D(where.mul(vec2(0.9, 1.5)).add(5.3));
        const piece = step(0.67, fract(gatePick.mul(5.9)));
        const fill = smoothstep(0.62, 0.65, blob).mul(piece);
        const outline = smoothstep(0.57, 0.6, blob).mul(piece).sub(fill).max(0);
        const tagCol = pickNode(fract(gatePick.mul(31.7)), [0x111111, 0x111111, 0xeeeeee, 0x2a62c9, 0xc22a2a]);
        const pieceCol = pickNode(fract(gatePick.mul(23.1)), [0xe0478f, 0x3fa7e0, 0xf2c230, 0x5bc85b, 0xeeeeee]);
        const painted = mix(mix(mix(ribbed, pieceCol, fill.mul(wall)), color(0x121212), outline.mul(wall)), tagCol, tag.mul(wall));
        gateColor.assign(mix(painted, color(0x3a3c3d), band(rise, 0, 0.07, fw.y)));
      });
      // Finish the opaque parts first, so that few of their values stay live through the glass
      const opaque = mix(surface, gateColor, gate).toVar();
      const signEmission = ink.mul(signInk).mul(signGlow).mul(night).mul(1.6).mul(float(1).sub(gate)).toVar();
      const glassRough = float(0.06).add(float(1).sub(smoothstep(0.3, 0.9, y)).mul(0.14));
      const baseRough = pickNode(basePick, [0.16, 0.3, frameRough, 0.32], float);
      const baseMetal = pickNode(basePick, [0.02, 0.02, frameMetal, 0.02], float);
      const flatRough = mix(mix(mix(frameRough, baseRough, bulkhead), float(0.5), signPanel), glassRough, seen);
      const flatMetal = mix(mix(mix(frameMetal, baseMetal, bulkhead), float(0.05), signPanel), float(0.02), seen);
      const gateMetal = mix(float(0.6), float(0.1), step(0.5, gateFinish));
      const finish = vec3(mix(flatRough, float(0.48), gate), mix(flatMetal, gateMetal, gate),
        mix(float(1).sub(glazing).mul(0.008).add(handle.mul(0.004)).add(housing.mul(0.012)), float(0.014).sub(slats.mul(0.008)), gate)).toVar();

      // How much of its light the glass reflects rather than lets through: a tenth face on, most of it at grazing angles
      const view = normalize(positionWorld.sub(cameraPosition));
      const grazing = float(1).sub(abs(dot(view, facadeWorldNormal))).clamp(0, 1);
      const sheen = grazing.mul(grazing).mul(grazing).mul(0.72).add(0.1);
      const glassColor = vec3(0).toVar();
      const glassEmission = vec3(0).toVar();
      If(seen.greaterThan(0.001), () => {
        const n = facadeWorldNormal;
        const light = mix(color(0xffd49a), color(0xe0edee), step(0.58, choice));
        const room = color(0x343330).toVar();
        const fixture = float(0).toVar();
        // Fine displays disappear before becoming subpixel; distant shops keep their average light level.
        const detail = float(1).sub(smoothstep(0.06, 0.20, max(fw.x, fw.y)));
        If(detail.greaterThan(0.001), () => {
          const ray = positionWorld.sub(cameraPosition);
          const inward = max(abs(dot(ray, n)), 0.1);
          const dx = dot(ray, vec3(n.z, 0, n.x.negate())).div(inward);
          const dy = ray.y.div(inward);
          const ox = x.sub(width.mul(0.5)), oy = y.sub(1.55);
          const tx = width.mul(0.5).sub(ox.mul(sign(dx))).div(max(abs(dx), 0.001));
          const ty = float(1.55).sub(oy.mul(sign(dy))).div(max(abs(dy), 0.001));
          const depth = min(min(tx, ty), 3.6);
          const px = x.add(dx.mul(depth)), py = y.add(dy.mul(depth));
          const onSide = step(tx, min(ty, 3.6));
          const onHorizontal = step(ty, min(tx, 3.6));
          const ceiling = onHorizontal.mul(step(0, dy));
          const floorMask = onHorizontal.mul(float(1).sub(step(0, dy)));
          const back = float(1).sub(max(onSide, onHorizontal));
          const roomFw = fw.mul(float(1).add(float(3.6).div(inward)));
          const shelfY = py.div(0.55);
          const shelves = filteredPulse(fract(shelfY), 0.05, 0.13, roomFw.y.div(0.55))
            .mul(band(py, 0.5, 2.3, roomFw.y)).mul(band(px, 0.3, width.sub(0.3), roomFw.x)).mul(back);
          const goodsX = px.div(0.28);
          const goodsSeed = hash2D(vec2(floor(goodsX), floor(shelfY)).add(choice.mul(31)));
          const goods = filteredPulse(fract(goodsX), 0.12, 0.88, roomFw.x.div(0.28))
            .mul(filteredPulse(fract(shelfY), 0.14, goodsSeed.mul(0.28).add(0.5), roomFw.y.div(0.55)))
            .mul(band(py, 0.5, 2.3, roomFw.y)).mul(back).mul(step(0.3, choice));
          const wallColor = mix(color(0x716557), color(0x596462), choice);
          const shell = mix(mix(wallColor, color(0x33302b), floorMask), color(0x9b9689), ceiling);
          const stock = mix(color(0x88654a), color(0x617b80), goodsSeed);
          const stocked = mix(mix(shell, stock, goods), color(0x30251b), shelves);
          // A counter sits nearer the glass than the rear shelves, so they shift at different rates as we pass.
          const displayX = x.add(dx.mul(1.3)), displayY = y.add(dy.mul(1.3));
          const counter = band(displayY, 0.65, 1.10, fw.y.mul(1.5))
            .mul(band(displayX, 0.2, width.sub(0.2), fw.x.mul(1.5))).mul(step(1.3, depth)).mul(float(1).sub(door));
          const furnished = mix(stocked, color(0x453a2d), counter.mul(0.82));
          // Merchandise on a platform just behind the display window, nearer still, in two shops out of three
          const showX = x.add(dx.mul(0.45)), showY = y.add(dy.mul(0.45));
          const showFw = fw.mul(1.2);
          const platform = band(showY, 0.5, 0.8, showFw.y);
          const slot = showX.sub(spanA).div(0.26);
          const itemSeed = hash2D(vec2(floor(slot), choice.mul(57)));
          const itemW = itemSeed.mul(0.25).add(0.1);
          const item = filteredPulse(fract(slot), float(0.5).sub(itemW), float(0.5).add(itemW), showFw.x.div(0.26))
            .mul(band(showY, 0.8, fract(itemSeed.mul(7.3)).mul(0.32).add(0.88), showFw.y)).mul(step(0.25, itemSeed));
          const dressed = step(0.35, fract(choice.mul(9.1)));
          const showcase = max(platform, item).mul(band(showX, spanA.add(0.05), spanB.sub(0.05), showFw.x)).mul(inDisplay).mul(dressed);
          const goodsCol = pickNode(fract(itemSeed.mul(13.7)), [0x8c3b2e, 0x2f5d74, 0xc49a45, 0x3e6b3a, 0x6b4a7a, 0xcfc4ae]);
          const wares = mix(color(0x2b2522), goodsCol.mul(showY.sub(0.8).mul(1.5).add(0.6).clamp(0.6, 1)), item);
          const edgeShade = smoothstep(0, 0.5, min(px, width.sub(px))).mul(0.35).add(0.65);
          const shaded = mix(furnished.mul(edgeShade), wares, showcase);
          room.assign(mix(room, shaded.mul(mix(0.58, 1, lit)), detail));
          const lamp = band(px, width.mul(0.18), width.mul(0.82), roomFw.x)
            .mul(band(depth, 0.65, 0.82, roomFw.y)).mul(ceiling);
          const backLight = band(py, 2.45, 2.52, roomFw.y).mul(back)
            .mul(band(px, 0.5, width.sub(0.5), roomFw.x));
          fixture.assign(max(lamp, backLight).mul(detail).mul(float(1).sub(showcase)));
        });
        const interior = mix(room.mul(light).mul(mix(0.35, 0.95, lit)), light, fixture.mul(lit));
        const interiorGlow = lit.mul(float(0.55).add(fixture.mul(2.2)));
        // The glass lets less of the interior through at grazing angles. Its reflection of the street is a featureless
        // blur (pavement below, the daylit facades across at eye level, the sky higher up), so the glass of dark shops
        // is not black by day; any windows or rooflines in it would match none of the real buildings opposite. SSR adds
        // the real street where it is on screen. Shop walls are vertical, so the reflected ray climbs as the view ray does.
        const rise = view.y;
        const daylight = float(1).sub(night);
        const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, smoothstep(0.4, 0.9, rise));
        const street = mix(color(0x45443f), color(0x5f5148), smoothstep(-0.25, 0.05, rise)).mul(daylight);
        const reflected = mix(street, sky, smoothstep(0.45, 0.85, rise));
        glassColor.assign(interior.mul(float(1).sub(sheen)));
        // Shops are lit by day as well as by night, so their interiors still read through the glass by day
        glassEmission.assign(interior.mul(interiorGlow).mul(float(1).sub(sheen)).mul(max(cityUniforms.uInteriorGlow, 0.62))
          .add(reflected.mul(sheen).mul(0.9)));
      });

      // The gate covers the glass (seen is zero under it)
      out.assign(mat3(mix(opaque, glassColor, seen), glassEmission.mul(seen).add(signEmission), finish));
    });
    return out;
  })().toVar();
}

// Shop floors (the ground floor of every shop wall, split off by building-footprints.js) are drawn with this material
// alone, so the facade shaders above them never carry the storefront's code.
function createStorefrontMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial();
  const shop = storefront(attribute('shopWall', 'vec3'), attribute('shop', 'vec4'), positionWorld.y);
  mat.colorNode = shop.element(0);
  mat.emissiveNode = shop.element(1);
  mat.roughnessNode = shop.element(2).x;
  mat.metalnessNode = shop.element(2).y;
  const detailFade = float(1).sub(smoothstep(18, 140, length(positionWorld.sub(cameraPosition))));
  mat.normalNode = bumpNormal(shop.element(2).z.mul(detailFade));
  mat.aoNode = canyonSkyAONode();
  return mat;
}

const _carPaintCache = new Map();

// Gloss paint (the bicycle's frame) with Fresnel reflections and a sharp sun highlight.
function createCarPaintMaterial(baseHex) {
  if (_carPaintCache.has(baseHex)) return _carPaintCache.get(baseHex);
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.56,
    roughness: 0.11
  });

  const cBase = color(baseHex);

  mat.colorNode = Fn(() => {
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const sunDir = normalize(cityUniforms.uSkySunDir);
    const reflectDir = reflect(viewDir.negate(), normalWorld);
    const fresnel = pow(clamp(float(1.0).sub(abs(dot(viewDir, normalWorld))), 0.0, 1.0), 2.2);
    const envCol = mix(cityUniforms.uSkyHorizonColor, color(0xffffff), clamp(reflectDir.y.mul(0.55).add(0.5), 0.0, 1.0));
    const clearcoatSpec = pow(max(dot(reflectDir, sunDir), 0.0), 36.0).mul(0.55);
    return mix(cBase, envCol, fresnel.mul(0.48)).add(cityUniforms.uSunColor.mul(clearcoatSpec));
  })();

  _carPaintCache.set(baseHex, mat);
  return mat;
}

// Sunlight shining through leaves (Barré-Brisebois & Bouchard's fast translucency approximation): looking against
// the light, a leaf glows with the light it lets through. It takes the direct light's colour, so shadows (the crown's
// own included) dim it like the sunlit side. Materials set `translucencyNode` (vec3, 0 where nothing shines through).
class FoliageLightingModel extends THREE.PhysicalLightingModel {
  direct(lightData, builder) {
    const { lightDirection, lightColor, reflectedLight } = lightData;
    const translucency = builder.material.translucencyNode;
    if (translucency) {
      const scatter = normalize(lightDirection.add(normalView.mul(0.3)));
      const through = pow(clamp(dot(positionViewDirection, scatter.negate()), 0.0, 1.0), 3.0);
      reflectedLight.directDiffuse.addAssign(lightColor.mul(translucency).mul(through));
    }
    super.direct(lightData, builder);
  }
}

class TreeNodeMaterial extends THREE.MeshStandardNodeMaterial {
  static get type() {
    return 'TreeNodeMaterial';
  }

  constructor(parameters) {
    super(parameters);
    this.translucencyNode = null;
  }

  setupLightingModel() {
    return new FoliageLightingModel();
  }
}

// Prevailing wind (xz): the shamal, blowing from the north-west
const TREE_WIND = vec2(0.86, 0.51);

/**
 * Instanced street & park tree material (js/trees.js): bark tubes and alpha-tested leaf cards in ONE draw per mesh.
 * Geometry attributes:
 * - uv: leaf-atlas coordinates on the cards; on the bark (metres round the stem, metres along it)
 * - normal: on the cards, crown-shell normals (out from the crown centre, blended with the card face), so a crown
 *   shades as one leafy volume and both sides of a card light alike (the back faces keep them unflipped)
 * - aTree (vec4): x = 1 on leaf cards / 0 on bark, y = crown occlusion (0 deep inside .. 1 on the outer shell),
 *   z = sway weight (0 on the trunk .. 1 at the twig tips & cards), w = per-card random (leaf flutter phase)
 * - aTreeData (instanced vec4): rgb = per-tree linear foliage tint, w = species index + per-tree random fraction
 *   (species 0 London plane: flaking camouflage bark, 1 honey locust & 2 elm: dark furrowed bark)
 * Leaf atlas texels: r = leaf brightness, g = per-leaf hue jitter, b = twig / stalk mask, a = coverage (its mipmaps
 * keep the coverage, so distant crowns stay full).
 * Shading: per-tree tint with sun-yellowed & cooler leaves, deep leaves darker and occluded from the sky, sunlight
 * shining through the leaves toward the camera (FoliageLightingModel), alpha-to-coverage leaf edges on the MSAA scene
 * pass (alpha-tested in the shadow maps: dappled shadows). Wind: gusts rolling across the city sway the crowns
 * (shadows follow), branches bob and leaves flutter.
 */
function createTreeMaterial(leafAtlas) {
  const mat = new TreeNodeMaterial({
    side: THREE.DoubleSide,
    alphaToCoverage: true,
    metalness: 0.0,
    roughness: 0.8
  });

  const aTree = attribute('aTree', 'vec4');
  const aData = attribute('aTreeData', 'vec4');
  const isLeaf = aTree.x;
  const crownAO = aTree.y;
  const rnd = fract(aData.w);
  const species = floor(aData.w);
  const leaf = texture(leafAtlas, uv());

  // Wind. positionLocal is already instanced (world space); positionGeometry is the tree's own frame (metres)
  mat.positionNode = Fn(() => {
    const p = positionLocal;
    const g = positionGeometry;
    const phase = rnd.mul(6.2832);
    // gusts rolling downwind across the city
    const gust = sin(time.mul(0.5).sub(dot(p.xz, TREE_WIND).mul(0.045))).mul(0.5).add(0.5);
    const strength = gust.mul(gust).mul(0.7).add(0.3);
    // the whole tree bends with height, leaning downwind and rocking across it
    const h = g.y.div(11.0);
    const bend = h.mul(h);
    const lean = sin(time.mul(0.85).add(phase)).mul(0.45).add(0.55).mul(strength).mul(0.2);
    const rock = sin(time.mul(0.67).add(phase.mul(1.7))).mul(0.06).mul(strength);
    const sway = vec3(TREE_WIND.x.mul(lean).sub(TREE_WIND.y.mul(rock)), 0.0, TREE_WIND.y.mul(lean).add(TREE_WIND.x.mul(rock))).mul(bend);
    // branches bob, the phase flowing smoothly through the crown so joints stay together
    const bob = sin(time.mul(2.1).add(g.x.mul(0.9)).add(g.z.mul(0.7)).add(phase)).mul(0.05).mul(aTree.z).mul(strength);
    // leaves flutter, every card on its own
    const flutter = sin(time.mul(8.0).add(aTree.w.mul(37.0)).add(g.y.mul(2.0))).mul(0.03).mul(isLeaf).mul(aTree.z).mul(strength.add(0.25));
    return p.add(sway).add(vec3(0.0, bob, 0.0)).add(normalLocal.mul(flutter));
  })();

  // Coverage: leaf cards from the atlas; bark is opaque from outside (its back faces are dropped)
  const alpha = mix(float(frontFacing), leaf.a, isLeaf);
  mat.alphaTest = 0.5;

  mat.colorNode = Fn(() => {
    // Leaves: per-tree tint x atlas brightness, a share of sun-yellowed and of cooler leaves, brown twigs & stalks,
    // darker deep in the crown
    const tint = aData.xyz;
    const base = tint.mul(leaf.r.mul(1.4));
    const warm = smoothstep(0.62, 1.0, leaf.g).mul(0.55);
    const cool = smoothstep(0.38, 0.0, leaf.g).mul(0.45);
    const leafCol = mix(mix(base, base.mul(vec3(1.25, 1.08, 0.5)), warm), base.mul(vec3(0.8, 0.92, 1.05)), cool);
    const foliage = mix(leafCol, color(0x4a3b2c), leaf.b).mul(crownAO.mul(0.45).add(0.55));

    // Bark (uv in metres): furrowed grey-brown ridges, or the London plane's olive bark flaking to cream & tan
    const bu = uv();
    const n1 = noise2D(vec2(bu.x.mul(5.0), bu.y.mul(1.1)).add(rnd.mul(17.0)));
    const n2 = noise2D(bu.mul(vec2(3.2, 1.9)).add(rnd.mul(31.0)));
    const ridge = float(1.0).sub(abs(n1.sub(0.5).mul(2.0)));
    const furrowed = mix(color(0x2e261f), color(0x5c5043), smoothstep(0.35, 0.9, ridge));
    const planeBark = mix(mix(color(0x645e4b), color(0x948c73), smoothstep(0.56, 0.66, n2)), color(0x4a3f31), smoothstep(0.3, 0.22, n2));
    const bark = mix(furrowed, planeBark, step(species, 0.5)).mul(crownAO.mul(0.4).add(0.6));

    return vec4(mix(bark, foliage, isLeaf), alpha);
  })();

  mat.roughnessNode = mix(float(0.93), float(0.72).sub(leaf.r.mul(0.1)), isLeaf);

  // Card normals are crown-shell normals on both faces: no back-face flip
  mat.normalNode = normalViewGeometry;

  // Sky light: street-canyon occlusion, deep inside the crown far less
  mat.aoNode = canyonSkyAONode().mul(crownAO.mul(0.75).add(0.25));

  // Light through the leaves: yellow-green, strongest out on the thin shell
  mat.translucencyNode = aData.xyz.mul(vec3(1.0, 1.2, 0.45)).mul(leaf.r.mul(1.5)).mul(crownAO.mul(0.8).add(0.2)).mul(isLeaf);

  return mat;
}

/**
 * Black Cast-Iron Park Fence TSL Material for flat fence strips.
 * uv.x = metres along the fence, uv.y = 0 (ground) .. 1 (top). Filtered coverage keeps sub-pixel ironwork stable.
 */
function createIronFenceMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.55,
    roughness: 0.5,
    side: THREE.DoubleSide,
    alphaToCoverage: true
  });

  mat.colorNode = Fn(() => {
    const u = uv().x;
    const v = uv().y;
    const fw = fwidth(uv()).max(0.0001).toVar();
    const picketCoord = u.div(0.13);
    const postCoord = u.div(2.6).add(0.5);
    const picket = filteredPulse(fract(picketCoord), 0.4, 0.6, fw.x.div(0.13))
      .mul(clamp(float(0.985).sub(v).div(fw.y).add(0.5), 0.0, 1.0));
    const post = filteredPulse(fract(postCoord), 0.483, 0.517, fw.x.div(2.6));
    const rails = filteredPulse(v, 0.872, 0.928, fw.y).add(filteredPulse(v, 0.098, 0.142, fw.y));
    const vertical = clamp(picket.add(post), 0.0, 1.0);
    // Keep fractional coverage for the multisampled scene pass; alpha testing would erase distant pickets.
    const alpha = float(1.0).sub(float(1.0).sub(vertical).mul(float(1.0).sub(rails)));
    return vec4(color(0x171a17), alpha);
  })();

  return mat;
}

/**
 * Park Lamppost Glass Globe: milky white by day, warm glow (bloom) at dusk & night.
 */
function createParkLampGlobeMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: 0xece8dc,
    roughness: 0.35,
    metalness: 0.0
  });
  mat.emissiveNode = Fn(() => {
    const night = smoothstep(0.35, 1.3, cityUniforms.uInteriorGlow);
    return color(0xffd6a0).mul(night.mul(2.6).add(0.05));
  })();
  return mat;
}

/**
 * Warm pool of lamplight on the paving under a park lamppost: additive, depth-tested flat decal (uv radial falloff),
 * fading in with the dusk/night interior-glow uniform and fully off by day.
 */
function createParkLampPoolMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  mat.colorNode = Fn(() => {
    const night = smoothstep(0.35, 1.3, cityUniforms.uInteriorGlow);
    const r = length(uv().sub(0.5)).mul(2.0);
    const falloff = pow(clamp(float(1.0).sub(r), 0.0, 1.0), 2.2);
    return color(0xffc890).mul(falloff.mul(night).mul(0.32));
  })();
  mat.opacityNode = float(1.0);
  mat.mrtNode = _transparentEffectMRT; // SSR keeps seeing the walks & lawns underneath
  return mat;
}

/**
 * Concentric Cast-Iron Sidewalk Tree Pit Grate TSL Material (ported from StreetTreeGenerator.js)
 */
function createTreeGrateMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.45,
    roughness: 0.68
  });

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const r = length(positionLocal.xz);
    const concentricSlots = smoothstep(0.35, 0.52, fract(r.mul(11.0)));
    const radialRibs = smoothstep(0.25, 0.45, abs(sin(positionLocal.x.mul(14.0)).mul(cos(positionLocal.z.mul(14.0)))));
    return mix(color(0x141312), color(0x3b3936), max(concentricSlots, radialRibs));
  })();

  return mat;
}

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
 * One family of cracks in the asphalt: lines running along v, one in each band `spacing` metres wide across u, set at
 * random in its band, meandering over metres, jagged over centimetres, and broken into runs. One in five carries a band
 * of tar sealant 3-6 cm wide, the rest are open cracks 2-6 mm wide. fu & fv are the pixel's world-space footprint along
 * u & v; each line is box-filtered for the footprint across it (its jagged course tilts it a little off the axis), so a
 * crack running away from the camera stays sharp far down the street while one crossing the view thins & fades before it
 * can alias. Returns (open crack, sealant) coverage.
 */
function crackFamily(u, v, fu, fv, spacing, seed) {
  const band = floor(u.div(spacing)).toVar();
  const line = tableCell(vec2(band, seed)).toVar();
  const bend = tableNoise(vec2(v.mul(0.22), band.mul(7.13).add(seed))).toVar();
  const course = bend.x.sub(0.5).mul(spacing * 0.1)
    .add(tableNoise(vec2(v.mul(3.1), band.mul(3.71).add(seed + 0.5))).y.sub(0.5).mul(0.05));
  const dist = abs(u.sub(band.add(line.x.mul(0.6).add(0.2)).mul(spacing)).sub(course));
  const run = smoothstep(0.52, 0.6, bend.w);
  const sealed = step(0.8, line.y);
  const halfWidth = mix(line.z.mul(0.002).add(0.001), line.z.mul(0.015).add(0.015), sealed);
  const across = fu.add(fv.mul(0.3));
  const effWidth = max(halfWidth, across.mul(0.6));
  const cover = float(1.0).sub(smoothstep(effWidth, effWidth.add(across), dist)).mul(halfWidth.div(effWidth)).mul(run);
  return vec2(cover.mul(float(1.0).sub(sealed)), cover.mul(sealed));
}

/**
 * The asphalt's relief as octaves of footprint-filtered value noise (frequency in cells a metre, height in metres, lattice
 * turn in radians): the stones of a coarse, sun-dried surface course, 8-45 mm across. Value noise of height (n - 0.5) * a
 * over cells 1 / f m across has an RMS slope of 0.384 a f along each axis (measured). An octave shades through the bump
 * while its cells span a few pixels (asphaltReliefResolved), and hands its slope variance over to the specular roughness
 * as they shrink below that (asphaltReliefUnresolved): nearer Nyquist, the screen-space derivatives behind the bump would
 * turn it into steep, sparkling noise.
 */
const ASPHALT_RELIEF = [
  { f: 23.0, a: 0.0016, turn: 1.1 },
  { f: 55.0, a: 0.0016, turn: 2.3 },
  { f: 120.0, a: 0.0024, turn: 0.7 }
];
const ASPHALT_RELIEF_GONE = 0.5 / ASPHALT_RELIEF[0].f; // m a pixel: beyond this no octave is left in the bump
// How much of octave i the pixel resolves along the short & the long axes of its footprint (fwidth of world xz)
const reliefCellsPerPixel = (i, extent) => extent.mul(ASPHALT_RELIEF[i].f);
const asphaltReliefResolved = (i, foot) => float(1.0).sub(smoothstep(0.2, 0.5, reliefCellsPerPixel(i, min(foot.x, foot.y))));
const asphaltReliefUnresolved = (i, foot) =>
  smoothstep(0.2, 0.5, reliefCellsPerPixel(i, foot.x)).add(smoothstep(0.2, 0.5, reliefCellsPerPixel(i, foot.y))).mul(0.5);
// Its octave i at world xz, given the gradients of xz across the pixel (gx, gy)
function asphaltReliefOctave(i, xz, gx, gy) {
  const { f, turn } = ASPHALT_RELIEF[i];
  const c = Math.cos(turn) * f, s = Math.sin(turn) * f;
  const turned = (v) => vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));
  return tableNoiseFiltered(turned(xz).add(13.7 * i), turned(gx), turned(gy)).x.sub(0.5).mul(ASPHALT_RELIEF[i].a);
}

// What the map says of the ground at a point (ground-maps.js: roadMap), at world xz
const mapUV = (map, xz) => vec2(xz.x.sub(map.x0).div(map.width), xz.y.sub(map.z0).div(map.depth));
const fromByte = (v, { least, most }) => v.mul(most - least).add(least);

/**
 * Dry asphalt under a strong sun: bleached to a pale grey in the side streets and on the parking lots, still dark on the
 * highways, which are resurfaced now and then. Along the main roads the tyres keep the same tracks darker and smoother
 * than the rest, and oil drips between them. Wind blows sand off the bare plots over everything: a thin film that gathers
 * along the kerbs. Few repairs: a utility-cut patch here and there, now and then a manhole cover, thin cracks where the
 * sun has made the binder brittle. Where the lanes, the kerbs and the highways are comes from a small texture baked from
 * the map (ground-maps.js); all noise comes from the noise table: the roadway covers most of the screen, and a texture
 * fetch costs a fraction of the four hashes behind each noise2D value. What is finer than a pixel is skipped.
 * The stones' relief (ASPHALT_RELIEF) shades through `bumpNormal` where the pixel resolves it; where it is finer than the
 * pixel its slopes widen the specular lobe instead.
 * Lane markings are separate geometry built from the road network (js/road-paint.js).
 */
function createRoadSurfaceMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.88 });

  const cNew = color(0x3e3f41); // the binder still black
  const cBleached = color(0x84827e); // oxidised, the stones showing through
  const cPatch = color(0x55565a);
  const cSealant = color(0x3a3a3b);
  const cIron = color(0x55504a);
  const cSand = color(0xbcae97);

  const xz = positionWorld.xz;
  const footprint = fwidth(xz);
  const pixelSize = length(footprint); // the long axis of the pixel's footprint
  const street = streetFrame(xz);
  const map = roadMap();
  const here = texture(map.texture, mapUV(map, xz));
  const lot = step(0.1, positionWorld.y); // parking lots and drives lie on the blocks, above the streets
  const newness = here.z.mul(float(1.0).sub(lot));
  const lane = fromByte(here.x, LANES);
  const tracks = here.y.mul(float(1.0).sub(lot));
  const kerb = fromByte(here.w, KERB);
  // Slow changes over tens of metres (the paving of another year, dust), and over a stride or so
  const broad = tableNoise(xz.mul(0.041).add(71.0));
  const mottle = tableNoise(xz.mul(0.62).add(41.0));

  // One 13 m cell in eight has a utility-cut patch (x: metres to its edge, negative inside), one in seven a manhole
  // cover (y: how much of the pixel it covers, z: its pattern)
  const repairs = Fn(() => {
    const px = float(pixelSize).toVar();
    const cell = floor(street.div(13.0)).toVar();
    const dice = tableCell(cell).toVar();
    const out = vec3(10.0, 0.0, 0.0).toVar();
    If(dice.x.greaterThan(0.86), () => {
      const centre = cell.add(0.5).add(dice.yz.sub(0.5).mul(0.35)).mul(13.0);
      const long = dice.w.mul(2.6).add(0.7);
      const narrow = fract(dice.w.mul(7.31)).mul(1.1).add(0.35);
      const half = mix(vec2(narrow, long), vec2(long, narrow), step(0.5, fract(dice.w.mul(3.17))));
      const q = abs(street.sub(centre)).sub(half);
      out.x.assign(max(q.x, q.y));
    }).ElseIf(dice.x.lessThan(0.14), () => {
      const q = street.sub(cell.add(dice.yz.mul(0.6).add(0.2)).mul(13.0)).toVar();
      const r = length(q).toVar();
      const boss = abs(fract(q.div(0.06)).sub(0.5));
      const pattern = smoothstep(0.42, 0.3, max(boss.x, boss.y)).mul(step(r, 0.3));
      out.y.assign(smoothstep(px.add(0.36), float(0.36).sub(px.mul(0.25)), r));
      out.z.assign(mix(pattern, float(0.5), smoothstep(0.008, 0.02, px)).mul(float(1.0).sub(smoothstep(0.012, px.add(0.012), abs(r.sub(0.32))))));
    });
    return out;
  })();
  const patchCover = smoothstep(pixelSize, pixelSize.negate(), repairs.x);
  const cover = repairs.y;

  // Cracks across the carriageway & along it, thinned out where the asphalt is new and gone in the patches
  const cracks = Fn(() => {
    const foot = vec2(fwidth(street)).toVar();
    const out = vec2(0.0).toVar();
    If(min(foot.x, foot.y).lessThan(0.2), () => {
      out.assign(max(
        crackFamily(street.y, street.x, foot.y, foot.x, 6.5, 11.0),
        crackFamily(street.x, street.y, foot.x, foot.y, 7.5, 151.0)
      ));
    });
    return out;
  })().mul(float(1.0).sub(patchCover)).mul(float(1.0).sub(newness)).mul(float(1.0).sub(cover));
  const crack = cracks.x;
  const tarSnake = cracks.y;

  // Drips of oil from parked & queueing cars: ragged dark blots a hand or two across
  const oil = Fn(() => {
    const px = float(pixelSize).toVar();
    const cell = floor(xz.div(2.5)).toVar();
    const dice = tableCell(cell.add(vec2(17.0, 233.0))).toVar();
    return fadedDetail(dice.x.greaterThan(0.72).and(px.lessThan(0.3)), 0.0, () => {
      const ragged = tableNoise(xz.mul(5.0)).z.sub(0.5).mul(0.8).add(1.0);
      const dist = length(xz.sub(cell.add(dice.yz.mul(0.6).add(0.2)).mul(2.5))).mul(ragged);
      const radius = dice.w.mul(0.22).add(0.08);
      return smoothstep(radius.add(px), radius.mul(0.3), dist).mul(smoothstep(0.35, 0.7, broad.w)).mul(smoothstep(0.3, 0.1, px));
    });
  })();

  // Two dark tracks 1.6 m apart in every lane, and the thin dark line of drips between them
  const across = fract(lane).sub(0.5).mul(3.5);
  const aa = fwidth(lane).mul(1.75);
  const wheels = smoothstep(aa.add(0.42), 0.08, abs(abs(across).sub(0.82))).mul(tracks);
  const drips = smoothstep(aa.add(0.35), 0.0, abs(across)).mul(tracks);

  // Sand along the kerbs: a ragged band that peters out over a metre or two, wider in the quiet streets, and a film
  // over everything there
  const reach = mix(float(1.15), float(0.5), tracks).mul(broad.y.add(0.1));
  const ragged = mottle.x.sub(0.5).mul(0.7).add(tableNoise(xz.mul(3.7)).w.sub(0.5).mul(0.5));
  const drift = smoothstep(reach, reach.mul(0.15), kerb.add(ragged)).mul(step(-1.9, kerb)).mul(float(1.0).sub(lot));
  const film = smoothstep(0.35, 0.8, broad.z.mul(0.7).add(mottle.y.mul(0.3))).mul(mix(float(0.3), float(0.1), max(tracks, newness)));
  const dust = max(drift.mul(float(0.62).sub(tracks.mul(0.2))), film);

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    // The grain of the aggregate in two octaves, filtered like a texture (tableNoiseFiltered) so that it reaches far down
    // the street, on lattices turned off the world's axes & off each other so that it reads as an even speckle
    const gx = vec2(xz.dFdx()).toVar();
    const gy = vec2(xz.dFdy()).toVar();
    const coarse = (v) => vec2(v.x.mul(0.8).sub(v.y.mul(0.6)), v.x.mul(0.6).add(v.y.mul(0.8))).mul(21.0);
    const fine = (v) => vec2(v.x.mul(0.93).add(v.y.mul(0.37)), v.y.mul(0.93).sub(v.x.mul(0.37))).mul(52.0);
    const grain = tableNoiseFiltered(coarse(xz), coarse(gx), coarse(gy)).x.sub(0.5).mul(0.55)
      .add(tableNoiseFiltered(fine(xz).add(17.0), fine(gx), fine(gy)).z.sub(0.5));

    const age = float(0.86).sub(newness.mul(0.72)).add(lot.mul(0.16))
      .add(broad.x.sub(0.5).mul(0.24)).add(mottle.z.sub(0.5).mul(0.12)).add(grain.mul(float(0.3).sub(newness.mul(0.12))))
      .sub(wheels.mul(0.13)).sub(drips.mul(0.08));
    const asphalt = mix(cNew, cBleached, clamp(age, 0.0, 1.25));
    const patched = mix(asphalt, cPatch.mul(grain.mul(0.3).add(1.0)), patchCover.mul(0.75));
    const worn = mix(patched, cSealant, tarSnake).mul(float(1.0).sub(crack.mul(0.7))).mul(float(1.0).sub(oil.mul(0.4)));
    const ironed = mix(worn, cIron.mul(repairs.z.mul(0.9).add(0.45)), cover);
    return mix(ironed, cSand.mul(grain.mul(0.16).add(1.0)), dust);
  })();

  mat.roughnessNode = Fn(() => {
    // The stones' faces, widened by the slope variance of the relief too fine for the pixel: GGX alpha^2 grows by twice
    // the per-axis slope variance of each octave the pixel cannot resolve (it shades through the bump where it can)
    const foot = vec2(footprint).toVar();
    let unresolved = float(0.0);
    for (let i = 0; i < ASPHALT_RELIEF.length; i++) {
      const slope = 0.384 * ASPHALT_RELIEF[i].a * ASPHALT_RELIEF[i].f;
      unresolved = unresolved.add(asphaltReliefUnresolved(i, foot).mul(2.0 * slope * slope));
    }
    const micro = float(0.72).sub(wheels.mul(0.1)).sub(newness.mul(0.05));
    const asphalt = sqrt(sqrt(pow(micro, 4.0).add(unresolved)));
    const road = asphalt.sub(oil.mul(0.2)).sub(tarSnake.mul(0.2)).sub(cover.mul(0.2));
    return mix(road, float(0.96), dust);
  })();

  // Relief via bumpNormal: the stones (filtered for the pixel; dust fills them), crack grooves and the step at a patch
  mat.normalNode = Fn(() => {
    const px = float(pixelSize).toVar();
    const gx = vec2(xz.dFdx()).toVar();
    const gy = vec2(xz.dFdy()).toVar();
    const foot = vec2(footprint).toVar();
    const stones = fadedDetail(min(foot.x, foot.y).lessThan(ASPHALT_RELIEF_GONE), 0.0, () => {
      let relief = float(0.0);
      for (let i = 0; i < ASPHALT_RELIEF.length; i++) {
        relief = relief.add(asphaltReliefOctave(i, xz, gx, gy).mul(asphaltReliefResolved(i, foot)));
      }
      return relief;
    });
    const ramp = max(float(0.012), px.mul(2.0));
    const height = stones.mul(float(1.0).sub(max(dust.mul(0.6), cover)))
      .sub(crack.mul(0.003).mul(smoothstep(0.03, 0.006, px)))
      .add(smoothstep(ramp, ramp.negate(), repairs.x).mul(0.004));
    return bumpNormal(height);
  })();

  return mat;
}

/**
 * Road markings built from the road network (js/road-paint.js): vertex-coloured strips whose `paint` attribute
 * holds (metres along the strip, pattern period, duty cycle) and `side` the offset from the strip's centre line.
 * Strips thinner than ~1.5 px are widened on screen and faded to match (phone-wire AA) and dashes are box-filtered,
 * so distant markings fade out smoothly instead of breaking up and flickering. Worn.
 */
let _roadPaintMaterial = null;

function createRoadPaintMaterial() {
  if (_roadPaintMaterial) return _roadPaintMaterial;
  const mat = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    metalness: 0.0
  });
  mat.mrtNode = _transparentEffectMRT; // the passes behind the picture keep seeing the asphalt underneath

  const paint = attribute('paint', 'vec3');
  const side = attribute('side', 'vec2');
  const sideOffset = vec3(side.x, 0.0, side.y);

  // How much to widen the strip so it is at least 1.5 px wide on screen (1 when it already is)
  const widen = Fn(() => {
    const toClip = (p) => cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p, 1.0)));
    const edge = toClip(positionGeometry).toVar();
    const centre = toClip(positionGeometry.sub(sideOffset)).toVar();
    const halfWidthPx = length(edge.xy.div(edge.w).sub(centre.xy.div(centre.w)).mul(screenSize).mul(0.5));
    const inFront = step(0.05, min(edge.w, centre.w));
    return clamp(float(0.75).div(max(halfWidthPx, 0.001)), 1.0, 16.0).mul(inFront).max(1.0);
  })();
  mat.positionNode = positionGeometry.add(sideOffset.mul(widen.sub(1.0)));

  // Exact box filter of the dashes (on for `duty` of each period) over the pixel footprint
  const t = paint.x.div(paint.y);
  const footprint = max(fwidth(t), 0.0001);
  const duty = paint.z;
  const onSoFar = (x) => floor(x).mul(duty).add(clamp(fract(x).sub(float(1.0).sub(duty).mul(0.5)), 0.0, duty));
  const dashes = onSoFar(t.add(footprint.mul(0.5))).sub(onSoFar(t.sub(footprint.mul(0.5)))).div(footprint);

  const xz = positionWorld.xz;
  const camDist = length(positionWorld.sub(cameraPosition));
  const detail = smoothstep(70.0, 15.0, camDist);
  const distFade = smoothstep(1650.0, 1300.0, camDist);
  const wear = Fn(() => {
    const w = float(0.5).toVar();
    If(detail.greaterThan(0.001), () => {
      w.assign(mix(float(0.5), noise2D(xz.mul(0.8)).mul(0.6).add(noise2D(xz.mul(2.3)).mul(0.4)), detail));
    });
    return w;
  })();
  mat.opacityNode = dashes.mul(varying(float(1.0).div(widen))).mul(smoothstep(0.1, 0.6, wear).mul(0.4).add(0.55)).mul(distFade);

  mat.roughnessNode = float(0.7);
  mat.aoNode = canyonSkyAONode();

  _roadPaintMaterial = mat;
  return mat;
}

/**
 * Pavements: interlocking concrete blocks of 10 x 20 cm in pinkish red and grey, or pale tiles, laid square to the
 * block's longest kerb. uv = metres along that kerb and across it, u shifted by the paving's kind times PAVING_SHIFT:
 * - 0: herringbone in faded pinkish red, 1: herringbone in grey and sand, 2: basket weave, red with grey bands
 * - 3: pale stone tiles of 40 cm with a darker band every few metres (the corniche, the towers, squares)
 * Rows of blocks a pixel can't resolve settle to their mean. Dust fills the joints and lies in the corners.
 */
const PAVING_SHIFT = 2048;
const PAVING = { red: 0, grey: 1, basket: 2, tiles: 3 };
function createSidewalkMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.86 });

  const cRed = color(0xa4867d), cRedPale = color(0xb8a298);
  const cGrey = color(0x9f9b94), cSandy = color(0xb8ab98);
  const cTile = color(0xbfb7a9), cTileDark = color(0x968f85);
  const cSand = color(0xc4b8a2);

  const kind = floor(uv().x.div(PAVING_SHIFT).add(0.5));
  const isKind = (k) => step(abs(kind.sub(k)), 0.5);
  const tiles = isKind(PAVING.tiles), basket = isKind(PAVING.basket);
  const p = vec2(uv().x.sub(kind.mul(PAVING_SHIFT)), uv().y);
  const pixelSize = length(fwidth(positionWorld.xz));

  // The block under the pixel: x = metres to its nearest edge, yz = which one, w = 1 if it lies along the kerb
  const laid = Fn(() => {
    const q = p.div(0.1).toVar();
    const cell = floor(q).toVar();
    // Herringbone: along each row the cells repeat every four, two of a block lying down, two of upright ones
    const turn = mod(cell.x.sub(cell.y), 4.0).toVar();
    const lying = step(turn, 1.5);
    const herringbone = cell.sub(vec2(step(0.5, turn).mul(lying), step(1.5, turn).sub(step(2.5, turn))));
    // Basket weave: squares of two blocks side by side, turned from one to the next
    const square = floor(q.div(2.0)).toVar();
    const lyingPair = mod(square.x.add(square.y), 2.0);
    const pair = mix(vec2(cell.x, square.y.mul(2.0)), vec2(square.x.mul(2.0), cell.y), lyingPair);
    const along = mix(lying, lyingPair, basket);
    const corner = mix(mix(herringbone, pair, basket), floor(q.div(4.0)).mul(4.0), tiles).toVar();
    const size = mix(mix(vec2(1.0, 2.0), vec2(2.0, 1.0), along), vec2(4.0), tiles);
    const inside = q.sub(corner);
    const edge = min(min(inside.x, size.x.sub(inside.x)), min(inside.y, size.y.sub(inside.y)));
    return vec4(edge.mul(0.1), corner, along);
  })().toVar();
  // Its joint, 4 mm and two chamfers wide, at least a pixel, fading to its share of the surface
  const jointWidth = float(0.006);
  const joint = Fn(() => {
    const px = float(pixelSize).toVar();
    const wide = max(jointWidth, px.mul(0.5)).toVar();
    return smoothstep(wide.add(px.mul(0.5)), wide.mul(0.5), laid.x).mul(jointWidth.div(wide)).mul(smoothstep(0.12, 0.04, px));
  })();
  const broad = tableNoise(positionWorld.xz.mul(0.057).add(29.0));
  const mottle = tableNoise(positionWorld.xz.mul(0.73).add(11.0));

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const px = float(pixelSize).toVar();
    const dice = mix(vec4(0.5), tableCell(laid.yz.add(vec2(3.0, 91.0))), smoothstep(0.16, 0.05, px)).toVar();
    // Rows of grey across the red ones, and of darker tiles along the pale ones
    const band = filteredPulse(p.x.div(mix(float(4.8), float(6.0), tiles)), 0.0, mix(float(0.125), float(0.0667), tiles),
      fwidth(p.x).div(5.0));
    const red = mix(cRed, cRedPale, dice.x);
    const grey = mix(cGrey, cSandy, dice.y.mul(0.8));
    const blocks = mix(red, grey, max(isKind(PAVING.grey), basket.mul(band)));
    const laidColor = mix(blocks, mix(cTile, cTileDark, band.mul(0.8)), tiles);
    const tone = dice.z.sub(0.5).mul(0.16).add(broad.x.sub(0.5).mul(0.16)).add(mottle.x.sub(0.5).mul(0.1)).add(1.0);
    const dirt = smoothstep(0.62, 0.85, mottle.y.mul(0.6).add(broad.y.mul(0.4))).mul(0.18);
    const worn = laidColor.mul(tone).mul(float(1.0).sub(dirt));
    const dust = smoothstep(0.35, 0.75, broad.z.mul(0.65).add(mottle.z.mul(0.35))).mul(0.4);
    return mix(mix(worn, cSand, dust), cSand.mul(0.5), joint.mul(0.75));
  })();

  mat.roughnessNode = mix(float(0.88), float(0.7), tiles);

  // Chamfered edges, each block a hair out of true
  mat.normalNode = Fn(() => {
    const px = float(pixelSize).toVar();
    const bevel = fadedDetail(px.lessThan(0.012), 0.0, () =>
      smoothstep(0.0, max(float(0.012), px.mul(2.0)), laid.x).mul(0.004).mul(smoothstep(0.012, 0.004, px)));
    const grain = fadedDetail(px.lessThan(0.008), 0.0, () =>
      tableNoise(positionWorld.xz.mul(61.0)).x.sub(0.5).mul(0.0012).mul(smoothstep(0.008, 0.003, px)));
    return bumpNormal(bevel.add(grain));
  })();

  return mat;
}

/** Kerbstones: plain pale cast concrete in lengths of a metre, dusty at the foot of the face towards the road */
function createCurbMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.84 });

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const { x, y, z } = positionWorld;
    const tone = tableNoise(positionWorld.xz.mul(0.8));
    const concrete = mix(color(0xa8a296), color(0xc4beb1), tone.x.mul(0.7).add(tone.y.mul(0.3)));
    const topFace = smoothstep(0.5, 0.85, normalWorldGeometry.y);
    // Measured along the face, which runs at any angle
    const along = x.mul(normalWorldGeometry.z).sub(z.mul(normalWorldGeometry.x));
    const joints = gridLine(along, 1.0, 0.005).mul(float(1.0).sub(topFace));
    const foot = smoothstep(0.09, 0.0, y.add(tone.z.mul(0.05))).mul(float(1.0).sub(topFace));
    return mix(concrete, color(0xb8a98c), foot.mul(0.7)).mul(float(1.0).sub(joints.mul(0.4)));
  })();

  return mat;
}

/**
 * Tileable wind-wave texture shared by every water surface, synthesised once on the CPU: a random-phase directional
 * wind-sea spectrum (k^-4 saturation range above a spectral peak, cos² spreading) inverse-FFT'd to height & slopes.
 * RGBA half-float: R,G = slope (dh/du, dh/dv in tile units, unit RMS), B = squared slope, A = height (unit RMS).
 * The box-filtered mip chain is averaged in float, so trilinear / anisotropic sampling returns the mean slope AND the
 * mean squared slope over each pixel footprint: their difference is the slope variance of waves too small to resolve,
 * which createWaterMaterial turns into GGX roughness (LEAN mapping) instead of letting them shimmer.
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

// Wind waves: [tile size (m), rotation (rad), RMS slope], incommensurate scales & angles so that no pattern repeats. The
// sea around the islands is shallow and sheltered: a light chop, no swell.
const WAVE_LAYERS = [
  [61.0, 0.0, 0.03],
  [23.3, 1.93, 0.038],
  [8.7, 4.07, 0.046],
  [3.3, 2.71, 0.05]
];
// How far off (m) the city's reflection in the water is looked up along the reflected ray, and at which mip level of the
// shore map: cones that widen with the distance, so that nothing between two steps is missed
const SKYLINE_STEPS = [[28, 0.5], [85, 1.7], [240, 3.0], [680, 4.4]];

/**
 * The sea: turquoise over the sand of the shallows, deep blue-green farther out, with sandbanks and beds of seagrass
 * between them. How far off the shore is comes from two small textures (ground-maps.js), a fine one around the city and a
 * coarse one for the whole country, which run into each other.
 * - Wave normals from 4 rotated, scaled & drifting samples of the LEAN wave texture whose energy follows slowly drifting
 *   wind patches and dies down near the shores; the slope variance below each pixel footprint (plus always-unresolved
 *   capillary ripples) becomes GGX roughness, so crisp chop near the piers turns into a soft glitter path towards the
 *   horizon and from the air, without shimmer or visible tiling.
 * - Seen from above the light comes from the sand and the water itself, at grazing angles from the mirrored sky (F0 =
 *   0.02). `sky` is the environment map, mirrored at its full brightness.
 * - The skyline stands in the water too, as the shore map knows it: a darker band by day, streaks of light at night,
 *   the longer and brighter the taller what stands on the shore.
 */
function createWaterMaterial(sky = null) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.25 });
  mat.envMap = sky;
  mat.envMapIntensity = 0.9;

  const waveTex = getWaterWaveTexture();
  const xz = positionWorld.xz;
  const near = shoreMap(), far = coastMap();

  // Metres to the nearest shore (x), and how much of it the fine map knows (y)
  const shore = Fn(() => {
    const at = mapUV(near, xz).toVar();
    const inFine = smoothstep(0.0, 0.04, min(min(at.x, at.y), min(float(1.0).sub(at.x), float(1.0).sub(at.y)))).toVar();
    const coarse = texture(far.texture, mapUV(far, xz)).x;
    return vec2(max(mix(coarse, texture(near.texture, at).level(0).x, inFine), 0.0), inFine);
  })().toVar();
  const camDist = length(positionWorld.sub(cameraPosition));

  // vec4(mean slope x, mean slope z, unresolved slope variance, crest height)
  const waves = Fn(() => {
    const t = time;
    // Wind patches drifting with the breeze: large-scale wave energy that reads from the air and hides tiling
    const gustA = tableNoise(xz.mul(0.0047).add(vec2(t.mul(0.011), t.mul(-0.007)))).x;
    const gustB = tableNoise(xz.mul(0.0135).add(vec2(t.mul(-0.009), t.mul(0.013))).add(31.7)).y;
    const gust = smoothstep(0.18, 0.82, gustA.mul(0.62).add(gustB.mul(0.38)));
    const energy = mix(float(0.45), float(1.3), gust).mul(mix(float(0.55), float(1.1), smoothstep(10.0, 700.0, shore.x))).toVar();

    const slope = vec2(0.0, 0.0).toVar();
    const variance = energy.mul(energy).mul(0.0014).toVar(); // capillary ripples, always below a pixel
    const crest = float(0.0).toVar();
    for (const [L, rot, sigma] of WAVE_LAYERS) {
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const speed = (0.8 * Math.sqrt(L / 9)) / L; // ~phase speed of the tile's dominant waves, in tiles per second
      const at = vec2(xz.x.mul(c).sub(xz.y.mul(s)), xz.x.mul(s).add(xz.y.mul(c))).div(L)
        .add(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(t));
      const smp = texture(waveTex, at);
      const amp = energy.mul(sigma);
      slope.addAssign(vec2(smp.x.mul(c).add(smp.y.mul(s)), smp.y.mul(c).sub(smp.x.mul(s))).mul(amp));
      variance.addAssign(max(smp.z.sub(dot(smp.xy, smp.xy)), 0.0).mul(amp.mul(amp)));
      crest.addAssign(smp.w.mul(sigma));
    }
    return vec4(slope, variance, crest.mul(5.0));
  })().toVar();

  const waterNormal = normalize(vec3(waves.x.negate(), 1.0, waves.y.negate()));
  mat.normalNode = cameraViewMatrix.transformDirection(waterNormal);
  // GGX alpha ≈ RMS slope of the unresolved waves (Beckmann m), roughness = sqrt(alpha)
  mat.roughnessNode = clamp(pow(waves.z, 0.25), 0.08, 0.65);

  mat.colorNode = Fn(() => {
    // The sand reaches farther out in some places than in others, and rises to banks here and there; beds of seagrass
    // darken the rest
    const broad = tableNoise(xz.mul(0.0019).add(7.3)).toVar();
    const patches = tableNoise(xz.mul(0.0087).add(3.1)).toVar();
    const off = shore.x;
    const reach = broad.x.mul(190.0).add(patches.x.mul(90.0)).add(45.0);
    const shallow = exp2(off.div(reach).negate());
    const bank = smoothstep(0.6, 0.8, broad.y.mul(0.7).add(patches.y.mul(0.3))).mul(smoothstep(6000.0, 1500.0, off)).mul(0.55);
    const seagrass = smoothstep(0.5, 0.75, patches.z.mul(0.5).add(broad.w.mul(0.5))).mul(0.3);
    const light = max(shallow, bank).mul(float(1.0).sub(seagrass)).toVar();
    const deep = mix(color(0x14333c), color(0x1a3f47), broad.z);
    const teal = mix(deep, color(0x2f5c5d), smoothstep(0.08, 0.45, light));
    const turquoise = mix(teal, color(0x5d8077), smoothstep(0.45, 0.95, light));
    const beach = mix(turquoise, color(0x98a08a), exp2(off.div(3.5).negate()).mul(0.6));
    // (by night the glow of the sky, stronger here than the real one, would make the sand shine)
    const lit = float(1.0).sub(smoothstep(1.0, 1.5, cityUniforms.uInteriorGlow).mul(0.65));
    return beach.mul(clamp(waves.w, -1.5, 2.5).mul(0.05).add(1.0)).mul(lit);
  })();

  // The skyline along the reflected ray: rgb = its light (tinted), w = how much of the mirrored sky it hides
  const viewDir = normalize(cameraPosition.sub(positionWorld));
  const fresnel = pow(float(1.0).sub(clamp(dot(waterNormal, viewDir), 0.0, 1.0)), 5.0).mul(0.98).add(0.02);
  const skyline = Fn(() => {
    const out = vec4(0.0).toVar();
    const ray = reflect(viewDir.negate(), waterNormal).toVar();
    const flat = max(length(ray.xz), 0.01);
    const rise = max(ray.y, 0.0).div(flat).toVar();
    const heading = ray.xz.div(flat).toVar();
    const spread = sqrt(waves.z).mul(2.0).add(0.03).toVar(); // how far the ripples in the pixel scatter the ray
    const known = shore.y.toVar();
    const start = vec2(xz).toVar();
    If(rise.lessThan(1.5).and(known.greaterThan(0.01)).and(camDist.lessThan(4500.0)), () => {
      const night = smoothstep(0.6, 1.3, cityUniforms.uInteriorGlow).toVar();
      const day = cityUniforms.uSkyHorizonColor.mul(mix(float(0.5), float(0.03), night)).toVar();
      for (const [distance, level] of SKYLINE_STEPS) {
        const at = start.add(heading.mul(distance)).toVar();
        const there = texture(near.texture, mapUV(near, at)).level(level).toVar(); // y height, z light, w built share
        const top = there.y.div(max(there.w, 0.02));
        const up = rise.mul(distance);
        const below = smoothstep(top.add(spread.mul(distance)).add(2.0), top.mul(0.5), up);
        const open = float(1.0).sub(out.w).toVar(); // not hidden by what stands nearer
        If(night.greaterThan(0.0), () => {
          // Windows, lamps and signs, a few metres wide on the shore: each stands in the water as a streak towards the
          // viewer, so they are looked up at one and the same distance from the camera all along it
          const away = exp2(floor(log2(camDist.add(distance)).mul(2.0)).mul(0.5));
          const spots = tableNoise(cameraPosition.xz.add(heading.mul(away)).mul(0.13).add(distance)).toVar();
          const warm = mix(vec3(1.0, 0.55, 0.22), vec3(1.0, 0.80, 0.55), spots.y);
          const tint = mix(warm, vec3(0.45, 0.85, 1.0), smoothstep(0.72, 0.85, spots.z).mul(0.6));
          const lights = there.z.mul(smoothstep(0.4, 0.95, spots.x).mul(2.0).add(0.08)).mul(night);
          out.addAssign(vec4(tint.mul(lights).mul(below).mul(open), 0.0));
        });
        const cover = below.mul(smoothstep(0.02, 0.3, there.w)).mul(open).toVar();
        out.addAssign(vec4(day.mul(cover), cover));
      }
      out.mulAssign(known);
    });
    return out;
  })().toVar();

  mat.setupSpecular = function () {
    specularColor.assign(vec3(0.02));
    specularColorBlended.assign(vec3(0.02));
    specularF90.assign(float(1.0).sub(skyline.w.mul(0.9)));
  };
  mat.emissiveNode = skyline.xyz.mul(fresnel);

  return mat;
}

/**
 * Lawns kept alive by sprinklers: a dusty green, yellowed and thin where the water doesn't reach, down to bare sandy
 * soil in places.
 */
function createParkLawnMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.9 });
  const xz = positionWorld.xz;

  mat.colorNode = Fn(() => {
    const px = length(fwidth(xz)).toVar();
    const broad = tableNoise(xz.mul(0.043).add(9.0));
    const patch = tableNoise(xz.mul(0.31).add(3.0));
    const tufts = fadedDetail(px.lessThan(0.5), 0.5, () => mix(float(0.5), tableNoise(xz.mul(2.3).add(5.0)).x, smoothstep(0.5, 0.15, px)));
    const blades = fadedDetail(px.lessThan(0.08), 0.5, () => mix(float(0.5), tableNoise(xz.mul(17.0)).y, smoothstep(0.08, 0.02, px)));
    // (summed over the scales, so that the edges of the patches are frayed)
    const watered = broad.x.mul(0.5).add(patch.x.mul(0.25)).add(tufts.mul(0.17)).add(blades.mul(0.08));
    const green = mix(color(0x474e33), color(0x6a704d), patch.y.mul(0.35).add(tufts.mul(0.3)).add(blades.mul(0.35)));
    const dry = mix(color(0x8e8459), color(0xaa9d76), blades.mul(0.6).add(tufts.mul(0.4)));
    const grass = mix(green, dry, smoothstep(0.55, 0.39, watered).mul(0.8));
    return mix(grass, color(0xb7a98d), smoothstep(0.36, 0.29, watered).mul(0.85));
  })();

  mat.normalNode = Fn(() => {
    const px = length(fwidth(xz)).toVar();
    return bumpNormal(fadedDetail(px.lessThan(0.1), 0.0, () => tableNoise(xz.mul(9.0)).z.mul(0.012).mul(smoothstep(0.1, 0.03, px))));
  })();

  // Grass is a canopy of blades that shadow each other, not a flat dielectric: at grazing angles a plain F0 = 0.04 /
  // F90 = 1 Fresnel mirrors the sky and turns lawns teal, so weaken the specular and cap its grazing rise
  mat.setupSpecular = function () {
    specularColor.assign(vec3(0.025));
    specularColorBlended.assign(vec3(0.025));
    specularF90.assign(0.3);
  };

  return mat;
}

// Transparent decal/effect planes & sprites preserve the underlying road/scene G-buffer in MRT (zero RGB & zero alpha on normal,
// ssrRough & specular)
const _transparentEffectMRT = mrt({
  normal: vec4(0.0, 0.0, 0.0, 0.0),
  ssrRough: vec4(0.0, 0.0, 0.0, 0.0),
  specular: vec4(0.0, 0.0, 0.0, 0.0)
});

/**
 * Soft Rounded-Rectangle Under-Vehicle Contact Shadow (Ambient Occlusion) TSL Material
 */
function createContactShadowMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: false
  });

  const shadowOpacity = Fn(() => {
    const uvCentered = uv().sub(vec2(0.5, 0.5)).mul(2.0);
    const p = abs(uvCentered);
    // Rounded-box SDF in normalized [-1, 1]^2 quad coords with smooth falloff to 0 before quad edges
    const q = p.sub(vec2(0.64, 0.70));
    const d = length(max(q, vec2(0.0, 0.0))).add(min(max(q.x, q.y), 0.0));
    const chassisAO = smoothstep(0.30, -0.14, d);
    const coreAO = smoothstep(0.76, 0.12, p.x).mul(smoothstep(0.82, 0.16, p.y));
    // Extra contact darkening directly under the 4 tires
    const wheelPatch = smoothstep(0.22, 0.0, length(p.sub(vec2(0.68, 0.56)).mul(vec2(1.4, 1.0))));
    return clamp(chassisAO.mul(0.72).add(coreAO.mul(0.18)).add(wheelPatch.mul(0.18)), 0.0, 0.88);
  })();

  mat.colorNode = Fn(() => color(0x020305))();
  mat.opacityNode = shadowOpacity;
  // Smoothly occlude wet-road SSR under the vehicle footprint proportional to shadow opacity (0 at quad edges)
  mat.mrtNode = mrt({
    normal: vec4(0.0, 0.0, 0.0, 0.0),
    ssrRough: vec4(0.0, 1.0, 0.0, shadowOpacity.mul(0.88)),
    specular: vec4(0.0, 0.0, 0.0, 0.0)
  });

  return mat;
}

export {
  cityUniforms,
  tableNoise,
  tableNoiseFiltered,
  tableCell,
  bumpNormal,
  fadedDetail,
  WALL_KINDS,
  filteredPulse,
  boxCoverage,
  hash2D,
  noise2D,
  tableNoise,
  tableNoiseFiltered,
  tableCell,
  bumpNormal,
  distantWindowLight,
  canyonSkyAONode,
  facadeWorldNormal,
  facadeAlongZ,
  STOREFRONTS,
  storefrontLabel,
  SHOP_NIGHT,
  shopNightFactor,
  createStorefrontMaterial,
  createCarPaintMaterial,
  createTreeMaterial,
  createIronFenceMaterial,
  createParkLampGlobeMaterial,
  createParkLampPoolMaterial,
  createTreeGrateMaterial,
  createRoadSurfaceMaterial,
  createRoadPaintMaterial,
  createSidewalkMaterial,
  PAVING,
  PAVING_SHIFT,
  createCurbMaterial,
  createWaterMaterial,
  createParkLawnMaterial,
  createContactShadowMaterial,
  _transparentEffectMRT as transparentEffectMRT
};
