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
  atan,
  texture,
  mrt,
  If,
  sqrt,
  specularColor,
  specularColorBlended,
  specularF90
} from 'three/tsl';
import { WATER_LEVEL } from './city-config.js';
import { mulberry32 } from './random.js';

// Procedural city materials: facades and interiors, vegetation, roads, water and lighting effects.

// Shared live uniforms controlled by lighting / time-of-day presets
const cityUniforms = {
  uSunColor: uniform(new THREE.Color(0xffca92)),
  uSkyTopColor: uniform(new THREE.Color(0x2c568c)),
  uSkyHorizonColor: uniform(new THREE.Color(0xebd1b5)),
  uSkySunDir: uniform(new THREE.Vector3(-0.66, 0.34, -0.67).normalize()),
  uInteriorGlow: uniform(0.78),
  uRoadWetness: uniform(0.38),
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
// The same noise interpolated in full precision from the cell's four corners, smooth enough for bump relief
const tableNoiseFine = Fn(([p]) => {
  const pv = vec2(p).toVar();
  const i = floor(pv).toVar();
  const f = pv.sub(i);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0))).toVar();
  const a = tableCell(i), b = tableCell(i.add(vec2(1.0, 0.0)));
  const c = tableCell(i.add(vec2(0.0, 1.0))), d = tableCell(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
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

// Pointy-top hexagon cell of p (in hex units): x = distance to the cell edge (0 at the joint .. 0.5 at the centre),
// yz = cell id
const hexCell = Fn(([p]) => {
  const pv = vec2(p).toVar();
  const r = vec2(1.0, 1.7320508);
  const h = vec2(0.5, 0.8660254);
  const a = mod(pv, r).sub(h).toVar();
  const b = mod(pv.sub(h), r).sub(h).toVar();
  const gv = mix(b, a, step(dot(a, a), dot(b, b))).toVar();
  const q = abs(gv);
  const edge = float(0.5).sub(max(dot(q, vec2(0.5, 0.8660254)), q.x));
  return vec3(edge, pv.sub(gv));
});

// Joint mask (1 in the joints) of the park / plaza paving style at world xz
const pavingJoints = Fn(([style, wx, wz]) => {
  const hex = hexCell(vec2(wx, wz).div(0.21));
  const hexAA = fwidth(hex.x).max(0.0001);
  const hexJoint = smoothstep(hexAA.add(0.035), float(0.035).sub(hexAA), hex.x);
  const offG = mod(floor(wz.div(0.45)), 2.0).mul(0.45);
  const granJoint = max(gridLine(wx.add(offG), 0.9, 0.01), gridLine(wz, 0.45, 0.01));
  const blueJoint = max(gridLine(wx, 0.6, 0.012), gridLine(wz, 0.6, 0.012));
  const isGranite = step(0.5, style).mul(float(1.0).sub(step(1.5, style)));
  return mix(mix(hexJoint, granJoint, isGranite), blueJoint, step(1.5, style));
});

/**
 * Park Paths & Pedestrian Plaza Paving TSL Material: one shared material (one batched draw call) whose
 * paving style is picked per mesh through its uv.x:
 * - 0: hexagonal asphalt paver blocks (charcoal 20 cm hexes with sanded joints)
 * - 1: light-grey granite plaza pavers in running bond with scattered dark pavers
 * - 2: Bluestone & granite square slabs (fountain & monument plazas)
 */
function createParkPavingMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.0,
    roughness: 0.86
  });

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const style = uv().x;
    const camDist = length(positionWorld.sub(cameraPosition));
    const detail = smoothstep(170.0, 12.0, camDist);
    const grime = noise2D(vec2(wx.mul(0.35), wz.mul(0.35)));
    const grit = noise2D(vec2(wx.mul(13.0), wz.mul(13.0))).sub(0.5).mul(0.06).mul(detail);
    const joints = pavingJoints(style, wx, wz).mul(detail);

    // 0: charcoal hex asphalt pavers with per-block tone
    const hexTone = hash2D(hexCell(vec2(wx, wz).div(0.21)).yz);
    const hexCol = mix(color(0x41413e), color(0x5c5b57), hexTone);

    // 1: granite running bond, 15% darker pavers
    const rowG = floor(wz.div(0.45));
    const idG = vec2(floor(wx.add(mod(rowG, 2.0).mul(0.45)).div(0.9)), rowG);
    const granCol = mix(
      mix(color(0x9d9c95), color(0xbab9b1), hash2D(idG)),
      color(0x6a6964),
      step(0.85, hash2D(idG.add(vec2(17.3, 5.1))))
    );

    // 2: bluestone squares
    const blueCol = mix(color(0x62686d), color(0x878b8c), hash2D(floor(vec2(wx, wz).div(0.6))));

    const isGranite = step(0.5, style).mul(float(1.0).sub(step(1.5, style)));
    const base = mix(mix(hexCol, granCol, isGranite), blueCol, step(1.5, style));
    return base.mul(grime.mul(0.18).add(0.91)).add(grit).mul(float(1.0).sub(joints.mul(0.42)));
  })();

  mat.roughnessNode = Fn(() => {
    const style = uv().x;
    return mix(mix(float(0.9), float(0.72), step(0.5, style)), float(0.78), step(1.5, style));
  })();

  mat.normalNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const camDist = length(positionWorld.sub(cameraPosition));
    const detail = smoothstep(110.0, 10.0, camDist);
    const grain = noise2D(vec2(wx.mul(5.0), wz.mul(5.0))).sub(0.5).mul(0.0025);
    return bumpNormal(grain.sub(pavingJoints(uv().x, wx, wz).mul(0.006)).mul(detail));
  })();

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

// Post-rain puddle field (organic standing rainwater pools) shared by every road surface channel
function roadPuddleField(wx, wz) {
  const nMacro = tableNoise(vec2(wx.mul(0.095), wz.mul(0.075))).x;
  const nMid = tableNoise(vec2(wx.mul(0.25).add(19.4), wz.mul(0.22).add(11.8))).y;
  const nDetail = tableNoise(vec2(wx.mul(0.68).sub(7.3), wz.mul(0.68).add(29.1))).z;
  return nMacro.mul(0.52).add(nMid.mul(0.34)).add(nDetail.mul(0.14));
}

/**
 * Wetness masks over a puddle field, driven by cityUniforms.uRoadWetness (0 = bone dry … 1 = right after a downpour):
 * x = damp stains (darker, satin), y = standing water (mirror-smooth; none on a dry day), z = wet film over everything.
 * Water collects in the field's highest (lowest-lying) spots first, so pools appear, grow & merge as wetness rises;
 * `drainage` raises the water line for better-drained surfaces such as the crowned sidewalk flags.
 */
function roadWetMasks(field, drainage = 0.0) {
  const w = cityUniforms.uRoadWetness;
  const level = mix(float(0.86), float(0.56), clamp(w.sub(0.1).div(0.55), 0.0, 1.0)).add(drainage);
  const damp = smoothstep(level.sub(0.09), level.sub(0.015), field);
  const puddle = smoothstep(level, level.add(0.022), field).mul(smoothstep(0.1, 0.22, w));
  const film = smoothstep(0.2, 0.8, w);
  return vec3(damp, puddle, film);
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
 * Wear & repairs of the asphalt at xz (streetFrame), `px` metres a pixel, given the two noise-table entries of its 11 m
 * patch cell (patchCell) and how worn the surface is there (roadWorn): x = signed distance to the edge of a rectangular
 * utility-cut patch (m, < 0 inside), y = pothole depth (0 .. 1 at the bottom of the bowl), z = 1 where the 11 m cell has
 * a patch. Potholes are only traced in their cells.
 */
const patchCell = (wxz) => floor(wxz.div(11.0));
// Worn stretches (0 .. 1): about a quarter of the roadway, in patches a block or so across
const roadWorn = (wxz) => smoothstep(0.5, 0.78, tableNoise(wxz.mul(0.045).add(71.0)).x);
const roadWear = Fn(([wxz, px, pa, pb, worn]) => {
  // Rectangular utility-cut patches (power, water & sewer trenches): one 11 m cell in two, kept inside its cell. Some
  // are squarish cuts, others long narrow trenches running along the street or across it
  const pCell = patchCell(wxz);
  const hasPatch = step(0.5, pa.x);
  const trench = step(0.6, pa.y);
  const alongX = step(0.5, pa.z);
  const pCentre = pCell.add(0.5).add(vec2(pa.w, pb.x).sub(0.5).mul(mix(float(0.4), float(0.08), trench))).mul(11.0);
  const cutHalf = vec2(pb.y.mul(1.8).add(0.6), pb.z.mul(1.4).add(0.5));
  const trenchLong = pb.w.mul(2.0).add(2.4);
  const trenchNarrow = fract(pa.x.mul(7.31).add(pb.w.mul(3.17))).mul(0.25).add(0.3);
  const trenchHalf = mix(vec2(trenchNarrow, trenchLong), vec2(trenchLong, trenchNarrow), alongX);
  const pHalf = mix(cutHalf, trenchHalf, trench);
  const pq = abs(wxz.sub(pCentre)).sub(pHalf);
  const patchDist = max(pq.x, pq.y);

  // Potholes, mostly in the worn stretches: a ragged bowl a hand or two across
  const hCell = floor(wxz.div(7.0)).toVar();
  const ha = tableCell(hCell.add(vec2(53.0, 211.0))).toVar();
  const hCentre = hCell.add(ha.xy.mul(0.6).add(0.2)).mul(7.0);
  const pothole = float(0.0).toVar();
  If(ha.z.greaterThanEqual(float(0.975).sub(worn.mul(0.12))), () => {
    const hRadius = ha.w.mul(0.24).add(0.12);
    const hDist = length(wxz.sub(hCentre)).mul(tableNoise(wxz.mul(6.0)).w.sub(0.5).mul(0.5).add(1.0));
    pothole.assign(smoothstep(hRadius.add(px), hRadius.mul(0.35), hDist));
  });

  return vec3(patchDist, pothole, hasPatch);
});

/**
 * One family of cracks: lines running along v, one in each band `spacing` metres wide across u, set at random in its
 * band, meandering over metres, jagged over centimetres, and broken into runs (`runShare` of the line's length).
 * `sealedShare` of the lines carry a band of tar sealant 3-6 cm wide, the rest are open cracks 2-6 mm wide. fu & fv
 * are the pixel's world-space footprint along u & v; each line is box-filtered for the footprint across it (its jagged
 * course tilts it a little off the axis). Returns (open crack, sealant) coverage.
 */
function crackFamily(u, v, fu, fv, spacing, seed, sealedShare, runShare) {
  const band = floor(u.div(spacing)).toVar();
  const line = tableCell(vec2(band, seed)).toVar();
  const course = tableNoise(vec2(v.mul(0.22), band.mul(7.13).add(seed))).x.sub(0.5).mul(spacing * 0.1)
    .add(tableNoise(vec2(v.mul(3.1), band.mul(3.71).add(seed + 0.5))).y.sub(0.5).mul(0.04))
    .add(tableNoise(vec2(v.mul(17.0), band.mul(1.37).add(seed + 0.25))).z.sub(0.5).mul(0.012));
  const dist = abs(u.sub(band.add(line.x.mul(0.6).add(0.2)).mul(spacing)).sub(course));
  const run = smoothstep(0.5 - runShare * 0.5, 0.56 - runShare * 0.5, tableNoise(vec2(v.mul(0.14), band.mul(5.31).add(seed + 0.75))).w);
  const sealed = step(1.0 - sealedShare, line.y);
  const halfWidth = mix(line.z.mul(0.002).add(0.001), line.z.mul(0.015).add(0.015), sealed);
  const across = fu.add(fv.mul(0.3));
  const effWidth = max(halfWidth, across.mul(0.6));
  const cover = float(1.0).sub(smoothstep(effWidth, effWidth.add(across), dist)).mul(halfWidth.div(effWidth)).mul(run);
  return vec2(cover.mul(float(1.0).sub(sealed)), cover.mul(sealed));
}

/**
 * Cracks in the asphalt at xz (streetFrame), `foot` the pixel's footprint along that x & z (fwidth), `worn` how worn the
 * surface is (roadWorn). Asphalt cracks across the carriageway as it shrinks in the cold (transverse cracks, every
 * several metres) and along it at the joints between paving passes & in the wheel paths (longitudinal), and the city
 * seals the wider cracks with tar ("tar snakes"): each kind is a family of lines along one axis of the street frame.
 * Worn stretches have also broken up into blocks a metre or so across (block cracking).
 * Returns (open crack, sealant) coverage. Each line is filtered for the footprint across it, so a crack running away
 * from the camera stays sharp far down the street while one crossing the view thins & fades before it can alias.
 */
const roadCracks = Fn(([wxz, foot, worn]) => {
  const out = vec2(0.0).toVar();
  If(min(foot.x, foot.y).lessThan(0.3), () => {
    const alongX = crackFamily(wxz.y, wxz.x, foot.y, foot.x, 6.5, 11.0, 0.55, 0.45);
    const alongZ = crackFamily(wxz.x, wxz.y, foot.x, foot.y, 7.5, 151.0, 0.55, 0.45);
    out.assign(max(alongX, alongZ));
    If(worn.greaterThan(0.001).and(min(foot.x, foot.y).lessThan(0.03)), () => {
      const blocksX = crackFamily(wxz.y, wxz.x, foot.y, foot.x, 1.3, 83.0, 0.0, 0.7);
      const blocksZ = crackFamily(wxz.x, wxz.y, foot.x, foot.y, 1.1, 197.0, 0.0, 0.7);
      out.x.assign(max(out.x, max(blocksX.x, blocksZ.x).mul(worn)));
    });
  });
  return out;
});

/**
 * The asphalt's relief as octaves of footprint-filtered value noise (frequency in cells a metre, height in metres, lattice
 * turn in radians): the megatexture of a worn surface (ravelled patches & dips a few centimetres across) and the
 * macrotexture of its stones (5-11 mm across, ~0.8 mm RMS height & ~0.26 RMS slope: an aged, coarse surface course).
 * Value noise of height (n - 0.5) * a over cells 1 / f m across has an RMS slope of 0.384 a f along each axis (measured).
 * An octave shades through the bump while its cells span a few pixels (asphaltReliefResolved), and hands its slope
 * variance over to the specular roughness as they shrink below that (asphaltReliefUnresolved): nearer Nyquist, the
 * screen-space derivatives behind the bump would turn it into steep, sparkling noise.
 */
const ASPHALT_RELIEF = [
  { f: 8.5, a: 0.005, turn: 0.3 },
  { f: 19.0, a: 0.0022, turn: 1.1 },
  { f: 36.0, a: 0.0016, turn: 2.3 },
  { f: 90.0, a: 0.003, turn: 0.7 },
  { f: 200.0, a: 0.002, turn: 1.9 }
];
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

/**
 * Roadway Asphalt with physically based reflectances: weathered asphalt (aggregate in an oxidised
 * binder) averages about 9% (fresh blacktop 4-5%, only in the newer patches), and the cast-iron manhole covers are bare
 * metal where tyres polish them. The stones' relief (ASPHALT_RELIEF) shades through `bumpNormal` where the pixel
 * resolves it; where it is finer than the pixel its slopes widen the specular lobe (GGX roughness) instead, and the
 * diffuse is rough (EON, energy-preserving Oren-Nayar): the stones shadow each other under a low sun and the surface
 * brightens with the sun behind the viewer. Footprint-filtered aggregate grain, wear & repairs (transverse, longitudinal & block cracks, tar snakes, tar-sealed utility-cut
 * patches & trenches, potholes, oil drips, exposed stone chips, a gentle swell of the paving; see roadWear &
 * roadCracks) & post-rain wetness (upgraded with techniques from CityGenerator.js `createRoadMaterial`).
 * cityUniforms.uRoadWetness drives damp stains, a faint wet sheen & standing puddles (roadWetMasks): bone dry at
 * midday, a few small pools at golden hour, glossy stains & pools mirroring the lights at night. Water's Fresnel rides
 * on metalness (as for the rivers), so puddles reflect the street through SSR at grazing angles yet only darken seen
 * from above.
 * Its noise all comes from the noise table (tableNoise, tableNoiseFiltered, tableCell; tableNoiseFine for the relief):
 * the roadway covers most of the screen, and a texture fetch costs a fraction of the four hashes behind each noise2D
 * value.
 * Lane markings are separate geometry built from the road network (js/road-paint.js).
 */
function createRoadSurfaceMaterial() {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.0,
    roughness: 0.65
  });

  // Albedos: weathered asphalt between its dark binder & its exposed stone (9% on average), utility-cut patches either
  // fresh blacktop or old & greyer, black tar sealant; cast iron (bare & polished: its specular colour as a metal) and
  // the grime packed around its pattern
  const cAsphaltDark = color(0x3e4043);
  const cAsphaltLight = color(0x6a6c70);
  const cOldPatch = color(0x77787a);
  const cFreshPatch = color(0x3b3c3f);
  const cSealant = color(0x343537);
  const cIron = color(0x7a7875);
  const cGrime = color(0x3b3631);

  // World size of a pixel (the long axis of its footprint), and its footprint along x & z
  const pixelSize = length(fwidth(positionWorld.xz));
  const footprint = fwidth(positionWorld.xz);
  // Utility-cut patches & potholes, and the cracks, shared by every channel below (see roadWear, roadCracks)
  const streetXZ = streetFrame(positionWorld.xz);
  const pCell = patchCell(streetXZ);
  const patchA = tableCell(pCell), patchB = tableCell(pCell.add(vec2(101.0, 37.0)));
  const worn = roadWorn(positionWorld.xz);
  const wear = roadWear(streetXZ, pixelSize, patchA, patchB, worn);
  const patchDist = wear.x;
  const pothole = wear.y;
  const hasPatch = wear.z;
  const patchCover = smoothstep(pixelSize, pixelSize.negate(), patchDist).mul(hasPatch);
  // The tar sealing the saw-cut edge of each patch, a few centimetres wide
  const sealWidth = max(float(0.022), pixelSize.mul(0.75));
  const patchSeal = float(1.0).sub(smoothstep(sealWidth, sealWidth.add(pixelSize), abs(patchDist))).mul(float(0.022).div(sealWidth)).mul(hasPatch);
  // Fresh patches are darker & tighter than the roadway, old ones paler & greyer
  const patchFresh = step(0.55, patchB.x);
  // Cracks & tar snakes, none in the (newer) patches
  const cracks = roadCracks(streetXZ, fwidth(streetXZ), worn).mul(float(1.0).sub(patchCover));
  const crack = cracks.x;
  const tarSnake = cracks.y;
  // Exposed light stone chips in the worn surface: one candidate stone per 2.4 cm cell of a lattice turned off the
  // cracks' frame, jittered in its cell, two in five showing, each its own size, elongation, heading & shade (8-14 mm
  // across); they settle to their average where they shrink to a pixel
  const chipCell = 0.024;
  const chips = Fn(() => {
    const px = float(pixelSize).toVar();
    return fadedDetail(px.lessThan(0.012), 0.036, () => {
      const wxz = positionWorld.xz;
      const q = vec2(wxz.x.mul(0.8).sub(wxz.y.mul(0.6)), wxz.x.mul(0.6).add(wxz.y.mul(0.8))).div(chipCell);
      const cell = floor(q).toVar();
      const ca = tableCell(cell), cb = tableCell(cell.add(vec2(127.0, 61.0)));
      const v = fract(q).sub(ca.xy.mul(0.4).add(0.3)).toVar();
      const shape = ca.z.toVar();
      const heading = shape.mul(Math.PI * 7.0);
      const dir = vec2(cos(heading), sin(heading));
      const along = dot(v, dir);
      const across = dot(v, vec2(dir.y, dir.x.mul(-1.0)));
      const radius = ca.w.mul(0.13).add(0.17);
      const d = length(vec2(along, across.mul(shape.mul(0.6).add(1.0)))).sub(radius);
      const aa = px.div(chipCell);
      const stone = smoothstep(aa.mul(0.5), aa.mul(-0.5), d).mul(step(0.6, cb.x));
      const tone = cb.y.mul(0.6).add(0.4);
      return mix(float(0.036), stone.mul(tone), smoothstep(0.012, 0.006, px));
    });
  })();
  // Oil & coolant drips from parked & idling cars: ragged dark blots a hand or two across, one 2.5 m cell in three
  const oilDrip = Fn(() => {
    const px = float(pixelSize).toVar();
    const oilCell = floor(positionWorld.xz.div(2.5)).toVar();
    const oil = tableCell(oilCell.add(vec2(17.0, 233.0))).toVar();
    return fadedDetail(oil.x.greaterThanEqual(0.66), 0.0, () => {
      const oilCentre = oilCell.add(oil.yz.mul(0.6).add(0.2)).mul(2.5);
      const oilDist = length(positionWorld.xz.sub(oilCentre)).mul(tableNoise(positionWorld.xz.mul(5.0)).z.sub(0.5).mul(0.8).add(1.0));
      const oilRadius = oil.w.mul(0.25).add(0.1);
      return smoothstep(oilRadius.add(px), oilRadius.mul(0.3), oilDist).mul(fract(oil.x.mul(5.37)).mul(0.6).add(0.4));
    });
  })();

  // Cast-iron manhole covers, one 14 m cell in three: a 66 cm cover seated in a steel frame ring,
  // with a raised pattern (a waffle of square bosses, or concentric rings & spokes) inside a plain rim, and two pick
  // holes. Tyres polish the raised faces & the frame to bare iron; grime packs the recesses.
  // x = coverage of cover & frame, y = bare polished iron (settling to its share where the pattern shrinks below a
  // pixel), z = relief (m) relative to the cover's face
  const mhCell = floor(positionWorld.xz.div(14.0));
  const mh = tableCell(mhCell.add(vec2(71.0, 149.0)));
  const mhCentre = mhCell.add(mh.xy.mul(0.6).add(0.2)).mul(14.0);
  const mhOffset = positionWorld.xz.sub(mhCentre);
  const mhDist = length(mhOffset);
  const manhole = Fn(() => {
    const px = float(pixelSize).toVar();
    const r = float(mhDist).toVar();
    const out = vec3(0.0).toVar();
    If(mh.z.greaterThanEqual(0.66).and(r.lessThan(px.add(0.4))), () => {
      const aa = max(px, float(0.002));
      const inside = smoothstep(aa.mul(0.5).add(0.4), aa.mul(-0.5).add(0.4), r);
      const frame = smoothstep(0.33, aa.add(0.33), r);
      const rim = smoothstep(0.285, aa.add(0.285), r);
      const seam = float(1.0).sub(smoothstep(0.004, aa.add(0.004), abs(r.sub(0.33))));
      // The pattern in the cover's own frame, turned at random
      const turn = mh.w.mul(Math.PI * 2.0);
      const c = cos(turn), s = sin(turn);
      const q = vec2(mhOffset.x.mul(c).sub(mhOffset.y.mul(s)), mhOffset.x.mul(s).add(mhOffset.y.mul(c))).toVar();
      const edge = aa.div(0.05).mul(0.5);
      const boss = abs(fract(q.div(0.05)).sub(0.5));
      const waffle = smoothstep(edge.add(0.32), float(0.32).sub(edge), max(boss.x, boss.y));
      const ringEdge = aa.div(0.045).mul(0.5);
      const ring = smoothstep(ringEdge.add(0.28), float(0.28).sub(ringEdge), abs(fract(r.div(0.045)).sub(0.5)));
      const spokeAngle = fract(atan(q.y, q.x).mul(12.0 / (Math.PI * 2.0)));
      const spokeDist = float(0.5).sub(abs(spokeAngle.sub(0.5))).mul(r).mul(Math.PI * 2.0 / 12.0);
      const spoke = smoothstep(aa.mul(0.5).add(0.008), aa.mul(-0.5).add(0.008), spokeDist);
      const rings = max(ring, spoke.mul(step(0.06, r)));
      const pattern = mix(waffle, rings, step(0.5, fract(mh.w.mul(13.7))));
      const raised = mix(float(0.5), pattern, smoothstep(0.02, 0.008, px));
      const pick = float(1.0).sub(smoothstep(0.012, aa.add(0.012), min(length(q.sub(vec2(0.24, 0.0))), length(q.add(vec2(0.24, 0.0))))));
      const polished = max(raised, max(rim, frame.mul(0.85))).mul(float(1.0).sub(seam)).mul(float(1.0).sub(pick));
      const relief = polished.mul(0.004).sub(seam.mul(0.008)).sub(pick.mul(0.012));
      out.assign(vec3(inside, polished, relief));
    });
    return out;
  })();
  const isManhole = manhole.x;
  const mhPolish = manhole.y;

  // Puddle field & wetness masks shared by every channel below (each node is generated once per fragment); potholes
  // hold water first
  const puddleField = roadPuddleField(positionWorld.x, positionWorld.z).add(pothole.mul(0.45));
  const wet = roadWetMasks(puddleField);
  const damp = wet.x;
  const puddle = wet.y;
  const film = wet.z;
  const viewDir = normalize(cameraPosition.sub(positionWorld));
  const waterFresnel = pow(float(1.0).sub(clamp(viewDir.y, 0.0, 1.0)), 5.0).mul(0.98).add(0.02);

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const camDist = length(positionWorld.sub(cameraPosition)).toVar();
    const detail = smoothstep(240.0, 22.0, camDist).toVar();

    // Asphalt is even at the scale of metres; its texture is the grain of the aggregate, filtered like a texture
    // (tableNoiseFiltered) so that it reaches far down the street. Two-scale aggregate grit, faint patchwork pours &
    // mottling, and oily wear stains (the grit in two octaves on lattices turned off the world axes & off each other,
    // so that it reads as an even speckle rather than as the lattice's blocks)
    const gx = vec2(positionWorld.xz.dFdx()).toVar();
    const gy = vec2(positionWorld.xz.dFdy()).toVar();
    const grit = (v) => vec2(v.x.mul(0.8).sub(v.y.mul(0.6)), v.x.mul(0.6).add(v.y.mul(0.8))).mul(14.0);
    const fineGrit = (v) => vec2(v.x.mul(0.93).add(v.y.mul(0.37)), v.y.mul(0.93).sub(v.x.mul(0.37))).mul(33.0);
    const microAggregate = tableNoiseFiltered(grit(positionWorld.xz), grit(gx), grit(gy)).x
      .add(tableNoiseFiltered(fineGrit(positionWorld.xz).add(17.0), fineGrit(gx), fineGrit(gy)).z.sub(0.5));
    const fineGrain = tableNoiseFiltered(positionWorld.xz.mul(3.2), gx.mul(3.2), gy.mul(3.2)).y;
    const patchNoise = tableNoise(vec2(wx.mul(0.18), wz.mul(0.18))).z;
    const oilyStain = fadedDetail(camDist.lessThan(240.0), 0.0, () =>
      smoothstep(0.58, 0.84, tableNoise(vec2(wx.mul(0.42), wz.mul(0.42))).w).mul(detail));
    // Binder-rich (dark) & ravelled, aggregate-exposed (pale) mottling a stride or so across
    const mottle = tableNoise(vec2(wx.mul(0.9), wz.mul(0.9)).add(41.0)).x.mul(0.65).add(tableNoise(vec2(wx.mul(2.3), wz.mul(2.3)).add(7.0)).y.mul(0.35));

    const baseAsphalt = mix(
      cAsphaltDark,
      cAsphaltLight,
      microAggregate.sub(0.5).mul(0.3).add(fineGrain.sub(0.5).mul(0.16)).add(patchNoise.sub(0.5).mul(0.08))
        .add(smoothstep(0.3, 0.7, mottle).sub(0.5).mul(0.08)).add(0.45)
    )
      .mul(float(1.0).sub(oilyStain.mul(0.18)));

    // Utility-cut patches with their tar-sealed edges, stone chips, tar snakes, oil drips, cracks & potholes
    const patchCol = mix(mix(baseAsphalt, cOldPatch, 0.45).mul(1.08), cFreshPatch, patchFresh);
    const repaired = mix(baseAsphalt, patchCol, patchCover)
      .mul(float(1.0).sub(patchSeal.mul(0.5)))
      .add(chips.mul(0.065).mul(float(1.0).sub(patchCover.mul(patchFresh))).mul(float(1.0).sub(max(tarSnake, crack))))
      .mul(float(1.0).sub(oilDrip.mul(0.45)))
      .mul(float(1.0).sub(pothole.mul(0.4)));
    // Sealant over its cracks; an open crack is a shadowed slot, dark but for the sky it lets in
    const sealedCracked = mix(repaired, cSealant, tarSnake).mul(float(1.0).sub(crack.mul(0.75)));

    // Water filling the pores darkens the surface: damp stains & pools most, the overall wet film a little
    const wetDarkening = mix(mix(float(1.0), float(0.72), damp), float(0.6), puddle).mul(mix(float(1.0), float(0.8), film));
    return mix(sealedCracked, mix(cGrime, cIron, mhPolish), isManhole).mul(wetDarkening);
  })();

  mat.roughnessNode = Fn(() => {
    // The micro roughness of the stones' traffic-polished faces & of the binder (rougher where the binder has
    // oxidised & ravelled), widened by the slope variance of the relief too fine for the pixel: GGX alpha^2 grows by
    // twice the per-axis slope variance of each octave the pixel cannot resolve (it shades through the bump where it can)
    const foot = vec2(footprint).toVar();
    let unresolved = float(0.0);
    for (let i = 0; i < ASPHALT_RELIEF.length; i++) {
      const slope = 0.384 * ASPHALT_RELIEF[i].a * ASPHALT_RELIEF[i].f;
      unresolved = unresolved.add(asphaltReliefUnresolved(i, foot).mul(2.0 * slope * slope));
    }
    const micro = float(0.58).add(worn.mul(0.06)).add(tableNoise(positionWorld.xz.mul(0.7).add(5.0)).w.sub(0.5).mul(0.1));
    const asphalt = sqrt(sqrt(pow(micro, 4.0).add(unresolved)));
    // Tar sealant is a smooth film of bitumen, oil satin, fresh patches a little tighter, potholes & cracks rougher.
    // Bare iron is polished by the traffic, the grime around it rough.
    const dry = mix(asphalt, float(0.45), max(patchSeal, tarSnake))
      .sub(oilDrip.mul(0.15))
      .sub(patchCover.mul(patchFresh).mul(0.06))
      .add(pothole.mul(0.1))
      .add(crack.mul(0.1));
    const road = mix(dry, mix(float(0.88), float(0.56), mhPolish), isManhole);
    // The wet film only takes the edge off the asphalt's mattness (a soft sheen, too rough for SSR); real gloss is kept
    // for the damp stains and the standing water
    const filmed = mix(road, float(0.68), film.mul(0.7));
    const wetRough = mix(filmed, float(0.4), damp.mul(0.85));
    return mix(wetRough, float(0.1), puddle);
  })();

  // Bare iron is a metal. Water's Fresnel (F0 = 0.02): weights SSR & trades diffuse for reflection in pools (fully),
  // damp stains (partly) and the wet film (barely)
  const waterMetal = clamp(waterFresnel.mul(1.6), 0.0, 0.85).mul(max(puddle, max(damp.mul(0.35), film.mul(0.15))));
  mat.metalnessNode = mix(waterMetal, mhPolish, isManhole.mul(float(1.0).sub(puddle)));

  // Rough diffuse (EON): the pores & stone flanks between the stones shadow & mask each other; tar sealant is
  // smoother, and water filling the texture levels it
  mat.diffuseRoughnessNode = float(0.4).mul(float(1.0).sub(tarSnake.mul(0.6)))
    .mul(float(1.0).sub(max(puddle, max(damp.mul(0.8), film.mul(0.5)))));

  // Relief via bumpNormal (from CityGenerator.js): a gentle swell & sag of the paving, shallow ruts & ripples, the
  // megatexture & the stones (ASPHALT_RELIEF, filtered for the pixel: where it cannot resolve them they flatten here
  // and roughen the specular instead; a film of water partly fills them), stone chips, crack grooves, raised patches
  // with their tar seals, tar-snake beads, pothole bowls and the manhole covers' frames, patterns, seams & pick holes.
  // Steps ramp over >= 2 px so no edge sparkles. Flattens to mirror-smooth 0.0 inside standing rainwater puddles so SSR
  // reflections stay crisp!
  mat.normalNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const px = float(pixelSize).toVar();
    const coarseFade = smoothstep(0.12, 0.035, px).toVar();
    const midFade = smoothstep(0.035, 0.012, px).toVar();
    const ramp = max(float(0.012), px.mul(2.0));
    const gx = vec2(positionWorld.xz.dFdx()).toVar();
    const gy = vec2(positionWorld.xz.dFdy()).toVar();

    const swell = tableNoiseFine(vec2(wx.mul(0.55), wz.mul(0.55)).add(23.0)).x.sub(0.5).mul(0.02)
      .add(tableNoiseFine(vec2(wx.mul(1.9), wz.mul(1.9))).y.sub(0.5).mul(0.005));
    const ripples = fadedDetail(px.lessThan(0.3), 0.0, () =>
      tableNoiseFine(vec2(wx.mul(3.6), wz.mul(3.6)).add(61.0)).z.sub(0.5).mul(0.004).mul(smoothstep(0.3, 0.1, px)));
    const foot = vec2(footprint).toVar();
    let relief = float(0.0);
    for (let i = 0; i < ASPHALT_RELIEF.length; i++) {
      relief = relief.add(asphaltReliefOctave(i, positionWorld.xz, gx, gy).mul(asphaltReliefResolved(i, foot)));
    }
    const chipRelief = chips.mul(0.0015).mul(midFade);
    const snakeBead = tarSnake.mul(0.0018);
    const crackGroove = crack.mul(0.003).mul(smoothstep(0.03, 0.006, px));
    const patchStep = smoothstep(ramp, ramp.negate(), patchDist).mul(hasPatch).mul(0.004);
    const sealBead = float(1.0).sub(smoothstep(0.0, max(float(0.03), ramp), abs(patchDist))).mul(hasPatch).mul(0.0015);
    const bowl = pothole.mul(0.03);
    // The cover sits a few millimetres below the asphalt in its frame
    const manholeRelief = manhole.z.sub(0.004).mul(coarseFade);

    const height = swell.add(ripples).add(relief.mul(float(1.0).sub(film.mul(0.5)))).add(chipRelief).add(snakeBead)
      .sub(crackGroove).add(patchStep).add(sealBead).sub(bowl);
    return bumpNormal(mix(height, manholeRelief, isManhole).mul(float(1.0).sub(puddle)));
  })();

  mat.emissiveNode = Fn(() => {
    const roadFresnel = pow(clamp(float(1.0).sub(abs(viewDir.y)), 0.0, 1.0), 2.3);
    const skyMirror = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, 0.40).mul(0.10);
    return skyMirror.mul(max(puddle, film.mul(0.35))).mul(roadFresnel).mul(cityUniforms.uInteriorGlow).mul(0.07);
  })();

  return mat;
}

/**
 * Road markings built from the road network (js/road-paint.js): vertex-coloured strips whose `paint` attribute
 * holds (metres along the strip, pattern period, duty cycle) and `side` the offset from the strip's centre line.
 * Strips thinner than ~1.5 px are widened on screen and faded to match (phone-wire AA) and dashes are box-filtered,
 * so distant markings fade out smoothly instead of breaking up and flickering. Worn, and dark & glossy in puddles.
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
  mat.mrtNode = _transparentEffectMRT; // SSR keeps seeing the asphalt (and its puddles) underneath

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

  // Standing-water puddle mask is zero when uRoadWetness <= 0.1 (e.g. midday); evaluate once and share across channels
  const puddle = Fn(() => {
    const p = float(0.0).toVar();
    If(cityUniforms.uRoadWetness.greaterThan(0.1), () => {
      p.assign(roadWetMasks(roadPuddleField(positionWorld.x, positionWorld.z)).y);
    });
    return p;
  })();
  const film = smoothstep(0.2, 0.8, cityUniforms.uRoadWetness);
  mat.colorNode = vec3(mix(float(1.0), float(0.72), puddle).mul(mix(float(1.0), float(0.86), film)));
  mat.roughnessNode = mix(mix(float(0.62), float(0.42), film), float(0.2), puddle);
  mat.aoNode = canyonSkyAONode();

  _roadPaintMaterial = mat;
  return mat;
}

/**
 * Concrete Sidewalk Flags: 1.5 m squares with filter-width anti-aliased 6 mm tooled joints (rounded `bumpNormal`
 * grooves, trowelled margins & joint grime), per-flag tone, paler replacement flags, slightly heaved flags, hairline
 * cracks, flattened chewing gum, weathering stains & Post-Rain Damp Patches
 * that follow cityUniforms.uRoadWetness like the roadway (better drained: fewer, smaller pools)
 * (Ported from SidewalkGenerator.js)
 */
function createSidewalkMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.0,
    roughness: 0.88
  });

  const cConcreteA = color(0xa7a197);
  const cConcreteB = color(0x8e887e);
  const cGumOld = color(0x77756f);
  const cGumNew = color(0x34332f);

  // Damp patches & pools on the flags, shared by every channel below (own field; drains better than the roadway)
  const swField = noise2D(vec2(positionWorld.x.mul(0.14).add(7.4), positionWorld.z.mul(0.14).sub(13.1))).mul(0.65)
    .add(noise2D(vec2(positionWorld.x.mul(0.38), positionWorld.z.mul(0.38))).mul(0.35));
  const swWet = roadWetMasks(swField, 0.06);
  const swPuddle = swWet.y.mul(smoothstep(0.5, 0.9, normalWorldGeometry.y));
  const swFresnel = pow(float(1.0).sub(clamp(normalize(cameraPosition.sub(positionWorld)).y, 0.0, 1.0)), 5.0).mul(0.98).add(0.02);
  const pixelSize = length(fwidth(positionWorld.xz));

  // Flags poured in place: the flag, where in it (-0.5 .. 0.5) and how far to its tooled joints (m)
  const FLAG = 1.5;
  const wxz = streetFrame(positionWorld.xz);
  const flagCoord = wxz.div(FLAG);
  const flagId = floor(flagCoord);
  const flagHash = hash2D(flagId);
  const flagLocal = fract(flagCoord).sub(0.5);
  const edgeDist = float(0.5).sub(max(abs(flagLocal.x), abs(flagLocal.y))).mul(FLAG);
  // One flag in seven is a newer, paler replacement that hasn't collected the grime & gum of its neighbours yet
  const replaced = step(0.86, flagHash);
  // 6 mm tooled joints filled with dirt, the grime that collects either side of them and the smooth trowelled margin the
  // jointing tool leaves beyond that (filter-width anti-aliased: each settles to its mean once below a pixel)
  const gridBand = (halfWidth) => max(gridLine(wxz.x, FLAG, halfWidth), gridLine(wxz.y, FLAG, halfWidth));
  const joints = gridBand(0.003);
  const jointGrime = gridBand(0.018);
  const tooledBand = gridBand(0.045).sub(jointGrime).max(0.0);

  // Flattened chewing gum: a dark fresh blob here and there, grey ghosts of older ones, thickest on busy stretches.
  // Only traced where blobs can show, and only the cells that have one
  const gumCell = 0.32;
  const gumCoord = wxz.div(gumCell);
  const gumId = floor(gumCoord);
  const gum = Fn(() => {
    const px = float(pixelSize).toVar();
    const notReplaced = float(1.0).sub(replaced.mul(0.8)).toVar();
    const coord = vec2(gumCoord).toVar();
    const id = vec2(gumId).toVar();
    return fadedDetail(px.lessThan(0.04), 0.0, () => {
      const gumDensity = smoothstep(0.3, 0.8, noise2D(wxz.mul(0.07).add(5.3))).mul(0.4).add(0.12).mul(notReplaced);
      return fadedDetail(hash2D(id.add(vec2(7.7, 3.3))).greaterThanEqual(float(1.0).sub(gumDensity)), 0.0, () => {
        const gumCentre = vec2(hash2D(id.add(vec2(11.3, 2.9))), hash2D(id.add(vec2(23.9, 17.4)))).mul(0.6).add(0.2);
        const gumRadius = hash2D(id.add(vec2(4.1, 31.7))).mul(0.011).add(0.006);
        const gumWobble = noise2D(coord.mul(9.0)).sub(0.5).mul(0.35).add(1.0);
        const gumDist = length(fract(coord).sub(gumCentre)).mul(gumCell).mul(gumWobble);
        const gumAA = max(px, 0.001);
        return smoothstep(gumRadius.add(gumAA), gumRadius.sub(gumAA.mul(0.5)), gumDist).mul(smoothstep(0.04, 0.015, px));
      });
    });
  })();
  const gumAge = hash2D(gumId.add(vec2(19.1, 0.7)));

  // Hairline settlement cracks across about one flag in eight, wandering a little
  const crackAngle = hash2D(flagId.add(vec2(5.5, 1.3))).mul(Math.PI);
  const crackOffset = hash2D(flagId.add(vec2(8.8, 6.2))).sub(0.5).mul(0.6);
  const crackWander = noise2D(wxz.mul(7.0)).sub(0.5).mul(0.02).add(noise2D(wxz.mul(1.7).add(3.7)).sub(0.5).mul(0.07));
  const crackDist = dot(flagLocal, vec2(cos(crackAngle), sin(crackAngle))).sub(crackOffset).mul(FLAG).add(crackWander);
  const hasCrack = step(0.875, hash2D(flagId.add(vec2(41.7, 9.2)))).mul(float(1.0).sub(replaced));
  const crack = lineAA(crackDist, 0.0012).mul(hasCrack).mul(smoothstep(0.004, 0.02, edgeDist));

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const px = float(pixelSize).toVar();
    const camDist = length(positionWorld.sub(cameraPosition)).toVar();
    const detail = smoothstep(190.0, 16.0, camDist).toVar();

    // Pour-to-pour tone, broad traffic-worn & weathered stains, and fine exposed aggregate
    const tone = noise2D(vec2(wx.mul(0.48), wz.mul(0.48)));
    const stainField = noise2D(vec2(wx.mul(0.8), wz.mul(0.8)).add(17.0)).mul(0.65).add(noise2D(vec2(wx.mul(2.6), wz.mul(2.6))).mul(0.35));
    const stain = smoothstep(0.52, 0.86, stainField).mul(mix(float(0.24), float(0.08), replaced));
    const grit = fadedDetail(px.lessThan(0.07).and(camDist.lessThan(190.0)), 0.0, () =>
      noise2D(vec2(wx.mul(14.0), wz.mul(14.0))).sub(0.5).mul(0.07).mul(detail).mul(smoothstep(0.07, 0.02, px)));
    // Cloudy trowel & curing mottling a hand or two across
    const mottle = fadedDetail(px.lessThan(0.15), 0.0, () =>
      noise2D(vec2(wx.mul(3.1), wz.mul(3.1)).add(41.0)).mul(0.6).add(noise2D(vec2(wx.mul(7.3), wz.mul(7.3))).mul(0.4))
        .sub(0.5).mul(0.12).mul(smoothstep(0.15, 0.05, px)));
    const aggregate = fadedDetail(px.lessThan(0.02), 0.0, () =>
      noise2D(vec2(wx.mul(55.0), wz.mul(55.0))).sub(0.5).mul(0.08).mul(smoothstep(0.02, 0.006, px)));

    const flagTone = flagHash.sub(0.5).mul(0.2).add(1.0).mul(mix(float(1.0), float(1.1), replaced));
    const concrete = mix(cConcreteB, cConcreteA, tone)
      .mul(flagTone)
      .mul(float(1.0).sub(stain))
      .mul(mottle.add(1.0))
      .add(grit.add(aggregate).mul(0.6))
      .mul(tooledBand.mul(0.06).add(1.0))
      .mul(float(1.0).sub(jointGrime.mul(0.18)));

    const withGum = mix(concrete, mix(cGumNew, cGumOld, gumAge), gum.mul(mix(float(0.9), float(0.45), gumAge)));
    const withJoints = withGum.mul(float(1.0).sub(joints.mul(0.55).mul(detail))).mul(float(1.0).sub(crack.mul(0.45)));

    // Post-rain damp patches, pools & the overall wet film darken the flags
    return withJoints
      .mul(mix(float(1.0), float(0.72), max(swWet.x, swPuddle)))
      .mul(mix(float(1.0), float(0.8), swWet.z));
  })();

  mat.roughnessNode = Fn(() => {
    const dry = float(0.9).sub(flagHash.mul(0.06)).sub(tooledBand.mul(0.1)).sub(gum.mul(0.25));
    const wetRough = mix(dry, float(0.55), max(swWet.z, swWet.x.mul(0.7)));
    return mix(wetRough, float(0.2), swPuddle);
  })();

  // Water's Fresnel (F0 = 0.02) on pools & the wet film, as for the roadway
  mat.metalnessNode = clamp(swFresnel.mul(1.6), 0.0, 0.85).mul(max(swPuddle, swWet.z.mul(0.3)));

  // 6 mm tooled joint grooves with rounded edges, flags heaved a little out of true by tree roots & frost, hairline
  // cracks, gum blobs and concrete grain via bumpNormal. Edges ramp over >= 2 px so nothing sparkles along the joints.
  mat.normalNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const px = float(pixelSize).toVar();
    const camDist = length(positionWorld.sub(cameraPosition)).toVar();
    const detail = smoothstep(140.0, 14.0, camDist);
    const rampPx = px.mul(2.0);

    const groove = float(1.0).sub(smoothstep(0.003, max(float(0.012), rampPx), edgeDist)).mul(0.006).mul(smoothstep(0.02, 0.006, px));
    const tiltAngle = hash2D(flagId.add(vec2(2.3, 13.1))).mul(Math.PI * 2.0);
    const tiltSlope = hash2D(flagId.add(vec2(29.3, 3.7))).mul(0.012).mul(float(1.0).sub(replaced));
    const tilt = dot(flagLocal, vec2(cos(tiltAngle), sin(tiltAngle))).mul(FLAG).mul(tiltSlope)
      .mul(smoothstep(0.0, max(float(0.06), px.mul(3.0)), edgeDist));
    // The whole relief fades out with distance, so its grain is skipped beyond that
    const grain = fadedDetail(camDist.lessThan(140.0), 0.0, () => noise2D(vec2(wx.mul(4.5), wz.mul(4.5))).sub(0.5).mul(0.003));
    const pores = fadedDetail(px.lessThan(0.012), 0.0, () =>
      noise2D(vec2(wx.mul(38.0), wz.mul(38.0))).sub(0.5).mul(0.0008).mul(smoothstep(0.012, 0.004, px)));
    const height = grain.add(pores).add(tilt).sub(groove).sub(crack.mul(0.0015)).add(gum.mul(0.0008))
      .mul(detail).mul(float(1.0).sub(swPuddle));
    return bumpNormal(height);
  })();

  return mat;
}

/**
 * Curbstone TSL Material (ported from SidewalkGenerator.js `createCurbMaterial`)
 * Pale cast concrete with joints every 1.5 m across its road-facing vertical face, grimier than the top, and
 * `bumpNormal` grain.
 */
function createCurbMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.06,
    roughness: 0.72
  });

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const camDist = length(positionWorld.sub(cameraPosition)).toVar();
    const detail = smoothstep(180.0, 16.0, camDist).toVar();

    const tone = noise2D(vec2(wx.mul(0.6), wz.mul(0.6)));
    const speckle = fadedDetail(camDist.lessThan(180.0), 0.0, () =>
      noise2D(vec2(wx.mul(18.0), wz.mul(18.0))).sub(0.5).mul(0.06).mul(detail));
    const stone = mix(color(0x8f8b7f), color(0xaaa598), tone).add(speckle);

    const topFace = smoothstep(0.5, 0.85, normalWorldGeometry.y);
    // Measured along the face, which runs at any angle
    const along = wx.mul(normalWorldGeometry.z).sub(wz.mul(normalWorldGeometry.x));
    const joints = gridLine(along, 1.5, 0.005).mul(detail).mul(float(1.0).sub(topFace));
    const wetFilm = smoothstep(0.2, 0.8, cityUniforms.uRoadWetness); // rain-darkened, like the roadway's film
    return mix(stone.mul(0.8), stone, topFace).mul(float(1.0).sub(joints.mul(0.42))).mul(mix(float(1.0), float(0.78), wetFilm));
  })();

  mat.roughnessNode = mix(float(0.72), float(0.5), smoothstep(0.2, 0.8, cityUniforms.uRoadWetness));

  mat.normalNode = Fn(() => {
    const wx = positionWorld.x;
    const wz = positionWorld.z;
    const camDist = length(positionWorld.sub(cameraPosition)).toVar();
    const grain = fadedDetail(camDist.lessThan(120.0), 0.0, () =>
      noise2D(vec2(wx.mul(5.5), wz.mul(5.5))).sub(0.5).mul(0.0022).mul(smoothstep(120.0, 12.0, camDist)));
    return bumpNormal(grain);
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

/**
 * The Gulf, its Creeks & the Fountains: Physically Based Shallow Sea Water TSL Material
 * - Wave normals (normalNode) from 4 rotated, scaled & drifting samples of the LEAN wave texture whose energy follows
 *   slowly drifting wind patches; the slope variance below each pixel footprint (plus always-unresolved capillary
 *   ripples) becomes GGX roughness, so crisp chop near the piers turns into a soft glitter path towards the horizon
 *   and from the air, without shimmer or visible tiling.
 * - Murky, sediment-laden green-grey body colour lit as a diffuse volume. Metalness carries the water's Fresnel
 *   (F0 = 0.02): it hands the transmitted share to the body colour and weights the pipeline's SSR, so reflections come
 *   only from the sky IBL, the sun's GGX specular and SSR (no painted-in glint).
 * - Ponds & fountains (well above the sea) get finer, calmer ripples and a greener, duller body.
 */
function createWaterMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.0,
    roughness: 0.25
  });

  const waveTex = getWaterWaveTexture();
  const pond = smoothstep(WATER_LEVEL + 1.0, WATER_LEVEL + 2.0, positionWorld.y);

  // [tile size (m), rotation (rad), RMS slope]: incommensurate scales & angles so no pattern repeats
  const LAYERS = [
    [61.0, 0.0, 0.052],
    [23.3, 1.93, 0.06],
    [8.7, 4.07, 0.064],
    [3.3, 2.71, 0.064]
  ];

  // vec4(mean slope x, mean slope z, unresolved slope variance, crest height)
  const waves = Fn(() => {
    const p = positionWorld.xz;
    const t = time;
    const q = p.mul(mix(float(1.0), float(2.6), pond)); // sheltered ponds: finer ripples

    // Wind patches drifting with the breeze: large-scale wave energy that reads from the air and hides tiling
    const gustA = noise2D(p.mul(0.0047).add(vec2(t.mul(0.011), t.mul(-0.007))));
    const gustB = noise2D(p.mul(0.0135).add(vec2(t.mul(-0.009), t.mul(0.013))).add(31.7));
    const gust = smoothstep(0.18, 0.82, gustA.mul(0.62).add(gustB.mul(0.38)));
    const energy = mix(float(0.45), float(1.3), gust).mul(mix(float(1.0), float(0.42), pond)).toVar();

    const slope = vec2(0.0, 0.0).toVar();
    const variance = energy.mul(energy).mul(0.0022).toVar(); // capillary ripples, always below a pixel
    const crest = float(0.0).toVar();
    for (const [L, rot, sigma] of LAYERS) {
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const speed = (0.8 * Math.sqrt(L / 9)) / L; // ~phase speed of the tile's dominant waves, in tiles per second
      const uv = vec2(q.x.mul(c).sub(q.y.mul(s)), q.x.mul(s).add(q.y.mul(c))).div(L)
        .add(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(t));
      const smp = texture(waveTex, uv);
      const amp = energy.mul(sigma);
      slope.addAssign(vec2(smp.x.mul(c).add(smp.y.mul(s)), smp.y.mul(c).sub(smp.x.mul(s))).mul(amp));
      variance.addAssign(max(smp.z.sub(dot(smp.xy, smp.xy)), 0.0).mul(amp.mul(amp)));
      crest.addAssign(smp.w.mul(sigma));
    }
    return vec4(slope, variance, crest.mul(4.0));
  })();

  const slope = waves.xy;
  const variance = waves.z;
  // Fountain rims & other non-horizontal faces keep their own normal
  const flatTop = smoothstep(0.5, 0.9, normalWorldGeometry.y);
  const waterNormal = normalize(mix(normalWorldGeometry, vec3(slope.x.negate(), 1.0, slope.y.negate()), flatTop));
  mat.normalNode = cameraViewMatrix.transformDirection(waterNormal);

  // GGX alpha ≈ RMS slope of the unresolved waves (Beckmann m), roughness = sqrt(alpha); murkier ponds a touch duller
  mat.roughnessNode = clamp(pow(variance, 0.25).add(pond.mul(0.05)), 0.08, 0.65);

  const viewDir = normalize(cameraPosition.sub(positionWorld));
  const fresnel = pow(float(1.0).sub(clamp(dot(waterNormal, viewDir), 0.0, 1.0)), 5.0).mul(0.98).add(0.02);
  mat.metalnessNode = clamp(fresnel.mul(1.6), 0.0, 0.9);

  // Silty shallows: deep blue-green grey ↔ olive grey; thin sunlit crests transmit a greener tint
  mat.colorNode = Fn(() => {
    const silt = noise2D(positionWorld.xz.mul(0.0031).add(7.3));
    const body = mix(color(0x162d2c), color(0x2e3f36), smoothstep(0.25, 0.85, silt));
    const lake = mix(color(0x24321f), color(0x33402a), silt);
    const crestTint = smoothstep(0.6, 2.4, waves.w).mul(0.35).add(1.0);
    return mix(body, lake, pond).mul(crestTint);
  })();

  return mat;
}

/**
 * Park Lawn: Multi-Octave Turf, Clover & Mowing Stripes TSL Material
 */
function createParkLawnMaterial(isMeadow = false) {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness: 0.0,
    roughness: 0.86
  });

  const cGrassDeep = color(isMeadow ? 0x2c5c28 : 0x224c20);
  const cGrassMid = color(isMeadow ? 0x457d36 : 0x36682c);
  const cGrassSun = color(0x6b9c3e);

  mat.colorNode = Fn(() => {
    const wp = positionWorld.xz;
    const macroPatch = noise2D(wp.mul(0.06));
    const midClover = noise2D(wp.mul(0.35));
    const microBlade = noise2D(wp.mul(3.8));
    const mowStripe = sin(wp.x.mul(0.55).add(wp.y.mul(0.25))).mul(0.5).add(0.5);

    const baseLawn = mix(
      cGrassDeep,
      cGrassMid,
      macroPatch.mul(0.45).add(midClover.mul(0.35)).add(mowStripe.mul(0.20))
    );
    return mix(baseLawn, cGrassSun, microBlade.mul(0.38));
  })();

  mat.normalNode = Fn(() => {
    const wp = positionWorld.xz;
    const camDist = length(positionWorld.sub(cameraPosition));
    const detail = smoothstep(85.0, 10.0, camDist);
    const turf = noise2D(wp.mul(7.5)).sub(0.5).mul(0.008);
    return bumpNormal(turf.mul(detail));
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
  createParkPavingMaterial,
  createIronFenceMaterial,
  createParkLampGlobeMaterial,
  createParkLampPoolMaterial,
  createTreeGrateMaterial,
  createRoadSurfaceMaterial,
  createRoadPaintMaterial,
  createSidewalkMaterial,
  createCurbMaterial,
  createWaterMaterial,
  createParkLawnMaterial,
  createContactShadowMaterial,
  _transparentEffectMRT as transparentEffectMRT
};
