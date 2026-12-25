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
  renderGroup,
  uniformArray,
  int,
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
  fwidth,
  texture,
  mrt,
  If,
  sqrt,
  specularColor,
  specularColorBlended,
  specularF90
} from 'three/tsl';
import { thrift, thriftyCanvas } from './thrift.js';
import { mulberry32 } from './random.js';
import { AreaTexture } from './area-textures.js';
import { roadMap, shoreMap, coastMap, KERB, LANES } from './ground-maps.js';
import { cameraLift, raisedCameraPosition, raisedHeight, terrainLift } from './terrain.js';
import { drawSigns, SIGN_CELL, SIGN_ROWS, BOARDS, GOODS, SHOP_FRONT } from './shop-signs.js';

// Procedural city materials: facades and interiors, vegetation, roads, water and lighting effects.

// Shared live uniforms controlled by lighting / time-of-day presets; in the render group, or every object in the city
// would compare its own copy of them every frame
const cityUniforms = {
  uSunColor: uniform(new THREE.Color(0xffca92)).setGroup(renderGroup),
  uSkyTopColor: uniform(new THREE.Color(0x2c568c)).setGroup(renderGroup),
  uSkyHorizonColor: uniform(new THREE.Color(0xebd1b5)).setGroup(renderGroup),
  uSkySunDir: uniform(new THREE.Vector3(-0.66, 0.34, -0.67).normalize()).setGroup(renderGroup),
  uInteriorGlow: uniform(0.78).setGroup(renderGroup),
  uCanyonBounce: uniform(0.52).setGroup(renderGroup)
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

// What the shared materials need of every area: where its kerbs and lanes are, how far off the shore is around it, and the
// lettering of its shop signs (shop-signs.js), three to a cell
const roadMaps = new AreaTexture(), shoreMaps = new AreaTexture(), signAtlases = new AreaTexture();

/** Makes these textures for the present area, `id`, in slices. Returns { signSpans }: how wide the letters of each shop sign are, as a share of its cell */
function* makeAreaTextures(id) {
  const placeOf = ({ x0, z0, width, depth }) => [x0, z0, 1 / width, 1 / depth];
  const road = yield* roadMap();
  roadMaps.set(id, road.texture, placeOf(road));
  yield;
  const shore = yield* shoreMap();
  shoreMaps.set(id, shore.texture, placeOf(shore));
  yield;
  const { canvas, spans } = drawSigns(), map = new THREE.CanvasTexture(thriftyCanvas(canvas));
  map.anisotropy = 8; // signs are mostly read along the street
  signAtlases.set(id, map, [SIGN_ROWS, 0, 0, 0]);
  return { signSpans: spans };
}

function dropAreaTextures(id) {
  for (const maps of [roadMaps, shoreMaps, signAtlases]) maps.drop(id);
}

// How much of a letter of `sign` covers the point at u (0..1 left to right) and v (0..1 down its cell). `across` and
// `down`: what u and v change by from pixel to pixel, vec2s for screen x and y; the caller may be inside a branch.
function signInk(sign, u, v, across, down) {
  const { columns } = SIGN_CELL, share = thrift.lightShaders ? 0.5 : 1; // (thriftyCanvas)
  const width = SIGN_CELL.width * share, height = SIGN_CELL.height * share;
  const cell = floor(sign.div(3).add(0.01)), row = floor(cell.div(columns).add(0.01));
  const rows = signAtlases.place.x;
  const at = vec2(cell.sub(row.mul(columns)).add(u.clamp(0, 1)).div(columns), float(1).sub(row.add(v.clamp(0, 1)).div(rows)));
  const dx = vec2(across.x.div(columns), down.x.div(rows)), dy = vec2(across.y.div(columns), down.y.div(rows));
  const texel = texture(signAtlases.node, at).grad(dx, dy);
  const channel = sign.sub(cell.mul(3));
  const letter = mix(mix(texel.r, texel.g, step(0.5, channel)), texel.b, step(1.5, channel));
  // Up close, where a texel covers several pixels, the edges are drawn sharper than the filter leaves them
  const texels = max(length(vec2(across.x.mul(width), down.x.mul(height))), length(vec2(across.y.mul(width), down.y.mul(height))));
  return letter.sub(0.5).mul(float(1).div(max(texels, 0.001)).clamp(1, 4)).add(0.5).clamp(0, 1)
    .mul(step(abs(u.sub(0.5)), 0.5)).mul(step(abs(v.sub(0.5)), 0.5)).mul(float(1).sub(smoothstep(8, 16, texels)));
}

// Shop signs, tubes and the lights under the canopies come on with the evening: 0 by day and at golden hour (an
// uInteriorGlow of 0.24 and 0.48), 1 from twilight on (1.25 and 1.55)
const SHOP_NIGHT = [0.5, 1.4];
const shopNightFactor = () => smoothstep(SHOP_NIGHT[0], SHOP_NIGHT[1], cityUniforms.uInteriorGlow);

// The value of `values` at t (0..1), stepping through them in equal shares: colours (hex) or nodes
const pickNode = (t, values, make = color) => values.map((v) => typeof v === 'number' ? make(v) : v)
  .reduce((acc, v, i) => mix(acc, v, step(i / values.length, t)));
// The colours of sign board number `board`: its face, the Arabic and the Latin letters (0 to 2 of BOARDS)
let _boardColors;
function boardColor(board, part) {
  _boardColors ??= uniformArray(BOARDS.flat().map((hex) => { const c = new THREE.Color(hex); return new THREE.Vector4(c.r, c.g, c.b, 1); }), 'vec4');
  return _boardColors.element(int(board.mul(3).add(part + 0.5))).rgb;
}

// What is behind the front of a shop: its colour (rgb) and how much of it is a lamp (a). Stock lines the back and the side
// walls and stands or hangs behind the window, three layers that shift against each other as we pass. `goods`: GOODS;
// x, y: metres on the front; width, open, choice: the shop; fw: the pixel's size there.
const shopInterior = Fn(([x, y, width, goods, open, choice, fw]) => {
  const is = (...kinds) => kinds.map((kind) => step(abs(goods.sub(kind)), 0.5)).reduce((a, b) => a.add(b));
  const band = (p, a, b, w) => boxCoverage(p, a, b, w.mul(0.5));
  const n = facadeWorldNormal;
  const ray = positionWorld.sub(cameraPosition);
  const inward = max(abs(dot(ray, n)), 0.1);
  const dx = dot(ray, vec3(n.z, 0, n.x.negate())).div(inward).toVar(), dy = ray.y.div(inward).toVar();
  const DEPTH = 3.8, CEILING = 2.72, FLOOR = 0.24;
  const tx = mix(x, width.sub(x), step(0, dx)).div(max(abs(dx), 0.001));
  const ty = mix(y.sub(FLOOR), float(CEILING).sub(y), step(0, dy)).div(max(abs(dy), 0.001));
  const depth = min(min(tx, ty), DEPTH).max(0).toVar();
  const px = x.add(dx.mul(depth)), py = y.add(dy.mul(depth)).toVar();
  const onSide = step(tx, min(ty, DEPTH)), onLevel = step(ty, min(tx, DEPTH));
  const ceiling = onLevel.mul(step(0, dy)), ground = onLevel.sub(ceiling), wall = float(1).sub(onLevel);
  const u = mix(px, depth.add(7), onSide).toVar(); // along the back or a side wall
  const roomFw = fw.mul(float(1).add(depth.div(inward))).toVar();

  // The walls: shelves of packets or jars, rails of cloth, jewels on velvet, or plain paint and tiles with a poster
  const seed = choice.mul(37);
  const shelfH = mix(mix(float(0.36), float(1.06), is(GOODS.cloth)), float(0.27), is(GOODS.jewels));
  const shelf = py.sub(0.3).div(shelfH);
  // Tins and jars on one shelf, wide boxes on the next
  const sizes = hash2D(vec2(floor(shelf), floor(u.div(1.45))).add(seed)).mul(0.22).add(0.11);
  const itemW = mix(mix(sizes, float(0.24), is(GOODS.cloth, GOODS.jewels)), sizes.mul(0.5).add(0.03),
    is(GOODS.sacks, GOODS.bottles)).toVar();
  const item = u.div(itemW);
  const itemSeed = hash2D(vec2(floor(item), floor(shelf)).add(seed)).toVar();
  const tall = mix(itemSeed.mul(0.45).add(0.45), float(0.93), is(GOODS.cloth));
  const lower = mix(float(0.08), float(1).sub(tall), is(GOODS.cloth));
  const stocked = filteredPulse(fract(item), 0.06, 0.94, roomFw.x.div(itemW))
    .mul(band(fract(shelf), lower, lower.add(tall).min(0.99), roomFw.y.div(shelfH))).mul(band(py, 0.35, 2.5, roomFw.y));
  const bright = pickNode(fract(itemSeed.mul(13.7)), [0xc8261f, 0xe9b01e, 0x1c5fae, 0xe8e2d2, 0x1f8a4c, 0xe46f1d, 0x6b2f86, 0x9ec6d8]);
  const earthy = pickNode(fract(itemSeed.mul(13.7)), [0xb5651d, 0xc9952c, 0x7c3b1a, 0x8c7a3a, 0xa33a1f, 0xd9c08a]);
  // Labels on the packets, folds in the cloth and necklaces laid out on velvet
  const at = fract(item).sub(0.5), rise = fract(shelf);
  const near = float(1).sub(smoothstep(0.012, 0.04, max(roomFw.x, roomFw.y))).toVar();
  const label = band(abs(at), -1, 0.3, roomFw.x.div(itemW)).mul(band(rise, 0.2, 0.42, roomFw.y.div(shelfH)));
  const pattern = mix(label.mul(0.55).add(0.9), abs(fract(at.mul(4).add(itemSeed)).sub(0.5)).mul(0.5).add(0.76), is(GOODS.cloth));
  const chain = abs(length(vec2(at.mul(1.1), rise.sub(0.62))).sub(0.3)), pendant = length(vec2(at.mul(1.1), rise.sub(0.27)));
  const necklace = max(float(1).sub(smoothstep(0.035, 0.075, chain)).mul(step(rise, 0.7)), float(1).sub(smoothstep(0.06, 0.1, pendant)));
  const scents = pickNode(fract(itemSeed.mul(13.7)), [0xd9a441, 0xf0dcae, 0x8c4a1f, 0xe8e4da, 0xa8455f, 0x5c3a78]);
  const velvet = mix(color(0x6d0f1c), color(0xe9dfc8), step(0.5, fract(choice.mul(9.7))));
  const jewels = mix(mix(velvet, color(0xf0b840), 0.3), mix(velvet, color(0xffcb4a), necklace), near);
  const colors = mix(mix(bright, earthy, is(GOODS.sacks, GOODS.lamps)), scents, is(GOODS.bottles));
  const stock = mix(colors.mul(mix(1, pattern, near)), jewels, is(GOODS.jewels));
  const plain = is(GOODS.seats, GOODS.desk);
  const tiles = max(filteredPulse(fract(u.div(0.25)), 0, 0.05, roomFw.x.div(0.25)), filteredPulse(fract(py.div(0.25)), 0, 0.05, roomFw.y.div(0.25)));
  const paint = mix(pickNode(choice, [0xd9d3c4, 0xbfd3d6, 0xe6dcb8, 0xcfd8c2]), color(0x9a978e), tiles.mul(is(GOODS.seats)).mul(0.6));
  const wallCell = u.div(1.25), wallSeed = hash2D(vec2(floor(wallCell), 5).add(seed)).toVar();
  const low = wallSeed.mul(0.4).add(1.15), high = fract(wallSeed.mul(5.3)).mul(0.35).add(1.75), wide = fract(wallSeed.mul(8.1)).mul(0.22).add(0.12);
  const poster = band(abs(fract(wallCell).sub(0.5)), -1, wide, roomFw.x.div(1.25)).mul(band(py, low, high, roomFw.y));
  const picture = band(abs(fract(wallCell).sub(0.5)), -1, wide.sub(0.05), roomFw.x.div(1.25)).mul(band(py, low.add(0.18), high.sub(0.06), roomFw.y));
  const posterColor = mix(color(0xe9e6dc), pickNode(fract(wallSeed.mul(13.7)), [0x9c4a3a, 0x3f6f9c, 0xcaa44e, 0x5d7f5c, 0x7f8fa0]), picture);
  const backing = mix(color(0x4a4239), velvet, is(GOODS.jewels));
  const walls = mix(mix(backing, stock, stocked), mix(paint, posterColor, poster), plain);
  const floorTiles = mix(color(0x8f8a7e), color(0x6f6a60), step(0.5, fract(px.div(0.6))).mul(0.5));
  const room = mix(mix(walls, floorTiles, ground), color(0xc9c8c0), ceiling).toVar();
  // Tubes run into the depth of the shop under its ceiling
  const lamp = band(fract(px.div(1.5)), 0.44, 0.56, roomFw.x.div(1.5)).mul(ceiling).toVar();
  room.mulAssign(mix(float(1), smoothstep(0, 0.45, min(min(px, width.sub(px)), depth.add(0.2))).mul(0.3).add(0.7), wall));

  // Tables and chairs, or a counter, halfway in
  const midX = x.add(dx.mul(1.5)), midY = y.add(dy.mul(1.5)), midFw = fw.mul(1.6);
  const table = max(band(midY, 0.9, 0.96, midFw.y), band(fract(midX.div(1.3)), 0.45, 0.55, midFw.x.div(1.3)).mul(band(midY, 0.24, 0.9, midFw.y)));
  const chairs = band(fract(midX.div(0.65).add(0.25)), 0.2, 0.75, midFw.x.div(0.65)).mul(band(midY, 0.62, 1.12, midFw.y));
  const counter = band(midY, 0.24, 1.2, midFw.y).mul(band(midX, width.mul(0.3), width.sub(0.15), midFw.x));
  const inside = step(1.5, depth);
  room.assign(mix(room, color(0x2f6fa6), chairs.mul(is(GOODS.seats)).mul(inside)));
  room.assign(mix(room, color(0xb9ab92), table.mul(is(GOODS.seats)).mul(inside)));
  const served = counter.mul(is(GOODS.desk, GOODS.jewels, GOODS.bottles)).mul(inside);
  room.assign(mix(room, pickNode(choice, [0x7a5a3c, 0xd8d4ca, 0x54606a]), served));

  // Right behind the window or in the doorway: a bench of wares, open sacks with a rounded heap, or cloth on hangers
  const back1 = mix(float(0.45), float(0.12), open), nearX = x.add(dx.mul(back1)), nearY = y.add(dy.mul(back1)), nearFw = fw.mul(1.2);
  const slotW = mix(float(0.26), float(0.46), is(GOODS.sacks)), slot = nearX.div(slotW), t = fract(slot).sub(0.5);
  const slotSeed = hash2D(vec2(floor(slot), 11).add(seed)).toVar();
  const heap = float(0.2).sub(t.mul(t).mul(0.8)).max(0);
  const bench = mix(float(0.78), float(0.55), is(GOODS.sacks));
  const wareTop = bench.add(mix(slotSeed.mul(0.3).add(0.12), heap, is(GOODS.sacks)));
  const ware = band(nearY, bench, wareTop, nearFw.y).mul(filteredPulse(fract(slot), 0.05, 0.95, nearFw.x.div(slotW)));
  const under = band(nearY, 0.24, bench, nearFw.y);
  const lines = band(nearX, 0.25, width.sub(mix(float(1.35), float(1.1), open)), nearFw.x).mul(step(back1, depth)).mul(float(1).sub(plain));
  const wareColor = mix(mix(pickNode(fract(slotSeed.mul(7.9)), [0xd8322a, 0xf0b71f, 0x2f7f3b, 0xe8e0cf, 0xe5761f, 0x2463a8]),
    pickNode(fract(slotSeed.mul(7.9)), [0xd99a1c, 0xb8431c, 0x8a6b2c, 0xe3c84a, 0x6f7a35, 0x7a3a22]), is(GOODS.sacks)),
  mix(velvet, color(0xf0c050), 0.5), is(GOODS.jewels, GOODS.bottles));
  const benchColor = mix(pickNode(fract(choice.mul(5.3)), [0x7d6a50, 0xa9a59a, 0x3f5f7a]), color(0xcbb78c), is(GOODS.sacks));
  room.assign(mix(mix(room, benchColor, under.mul(lines)), wareColor, ware.mul(lines)));
  const hangW = float(0.3), hang = nearX.div(hangW).add(3), hangSeed = hash2D(vec2(floor(hang), 23).add(seed)).toVar();
  const garment = band(nearY, hangSeed.mul(0.5).add(1.05), 2.36, nearFw.y).mul(filteredPulse(fract(hang), 0.04, 0.9, nearFw.x.div(hangW)))
    .mul(step(0.42, fract(hangSeed.mul(9.7)))).mul(is(GOODS.cloth)).mul(step(back1, depth));
  const fabric = pickNode(fract(hangSeed.mul(5.1)), [0xb01c4b, 0xe0a020, 0x15707c, 0xf0e6d6, 0x5a2a7a, 0x1d3e8c, 0x18181c, 0x1d7a46]);
  // Dresses, scarves and lengths of cloth, some of them patterned
  const folds = abs(fract(fract(hang).mul(3).add(hangSeed)).sub(0.5)).mul(0.5).add(0.75);
  const print = mix(1, step(0.5, fract(nearY.mul(9).add(nearX.mul(9)))).mul(0.45).add(0.7), step(0.6, fract(hangSeed.mul(31.3))));
  room.assign(mix(room, fabric.mul(mix(1, folds.mul(print), near)), garment));

  // Lanterns of coloured glass hang in three rows, one behind the other
  If(is(GOODS.lamps).greaterThan(0.5), () => {
    for (const [k, back] of [2.1, 1.1, 0.2].entries()) {
      const lx = x.add(dx.mul(back)), ly = y.add(dy.mul(back)), cell = lx.div(0.36).add(k * 0.37);
      const pick = hash2D(vec2(floor(cell), 41 + k * 7).add(seed)).toVar();
      const drop = float(2.3).sub(pick.mul(0.62)), radius = fract(pick.mul(17.3)).mul(0.05).add(0.08);
      const px2 = fract(cell).sub(0.5).mul(0.36), py2 = ly.sub(drop);
      const globe = smoothstep(radius.add(fw.x), radius.sub(fw.x), length(vec2(px2, py2.mul(1.15))));
      const chain = band(px2, -0.008, 0.008, fw.x).mul(step(0, py2));
      const glass = pickNode(fract(pick.mul(6.3)), [0xffb24a, 0xff6a3a, 0xffd98a, 0x57b0e8, 0xf4f0e0, 0x7fd06a, 0xd24a86]);
      const mosaic = fract(px2.mul(31)).sub(0.5).mul(fract(py2.mul(27)).sub(0.5)).mul(1.6).add(0.95);
      const visible = step(back, depth);
      room.assign(mix(room, color(0x3a2c1c), chain.mul(visible)));
      room.assign(mix(room, glass.mul(mosaic), globe.mul(visible)));
      lamp.assign(mix(lamp, float(0.55), globe.mul(visible)));
    }
  });
  return vec4(room, lamp);
});

// The front of one shop (building-details.js addShopFronts). wall: metres from its left end seen from the street, its
// width, the height of its top, and the part: the wall, the face of the sign board or its other sides; shop: a seed for the
// hashes, the number of its sign, its look (GOODS + 8 * BOARDS + 128 without a window + 256 with one line on the sign) and
// the uInteriorGlow at which its shutter comes down; y: world height. Returns a mat3: colour, emission, and roughness,
// metalness & relief.
function storefront(wall, shop, y) {
  const x = wall.x, width = wall.y, top = wall.z, part = wall.w;
  const fw = vec2(fwidth(x), fwidth(y)).toVar();
  const along = vec2(x.dFdx(), x.dFdy()).toVar(), up = vec2(y.dFdx(), y.dFdy()).toVar(), partFw = fwidth(part).toVar();

  // One branch works out all of the outputs at once
  return Fn(() => {
    const out = mat3(vec3(0.07, 0.068, 0.064), vec3(0), vec3(0.55, 0, 0)).toVar();
    // Whole again after interpolation: the hashes would turn its rounding errors into noise
    const seed = floor(shop.x.add(0.5)).toVar(), look = floor(shop.z.add(0.5)).toVar(), closes = shop.w;
    const single = step(255.5, look), open = step(127.5, look.sub(single.mul(256)));
    const rest = look.sub(single.mul(256)).sub(open.mul(128)).toVar();
    const board = floor(rest.div(8).add(0.01)).toVar(), goods = rest.sub(board.mul(8)).toVar();
    const id = vec2(seed, 0);
    const choice = hash2D(id.add(vec2(3.1, 17.2))).toVar(), style = hash2D(id.add(vec2(5.3, 71.9))).toVar();
    const gatePick = hash2D(id.add(vec2(91.7, 13.3))).toVar();
    const band = (p, a, b, w) => boxCoverage(p, a, b, w.mul(0.5));
    const glow = cityUniforms.uInteriorGlow, night = shopNightFactor();
    const shut = smoothstep(closes.sub(0.03), closes.add(0.03), glow).toVar();
    const kept = step(0.01, closes); // not one of those shut all day
    const face = boardColor(board, 0).toVar();
    // Boards stay lit until closing time, a third of them all night
    const shining = kept.mul(night).mul(max(float(1).sub(shut), step(0.68, fract(gatePick.mul(5.3))))).toVar();

    If(part.greaterThan(0.5), () => {
      // The sign board, a light box in an aluminium frame: Arabic above English
      const high = top.sub(0.04).sub(mod(seed, 3).mul(SHOP_FRONT.step)), low = min(max(high.sub(SHOP_FRONT.most), SHOP_FRONT.sill), high.sub(SHOP_FRONT.least));
      const height = high.sub(low), v = y.sub(low);
      const cellW = min(height.sub(0.12).mul(SIGN_CELL.width / SIGN_CELL.height), width.sub(0.16)), cellH = cellW.mul(SIGN_CELL.height / SIGN_CELL.width);
      const textV = float(0.5).sub(v.sub(height.mul(0.5)).div(cellH)).toVar();
      const ink = signInk(floor(shop.y.add(0.5)), x.sub(width.mul(0.5)).div(cellW).add(0.5), textV, along.div(cellW), up.negate().div(cellH));
      const letters = mix(boardColor(board, 1), boardColor(board, 2), step(0.61, textV).mul(float(1).sub(single)));
      const rim = float(1).sub(band(x, 0.04, width.sub(0.04), fw.x).mul(band(v, 0.035, height.sub(0.035), fw.y)));
      const dust = noise2D(vec2(x.mul(1.3), y.mul(5)).add(seed)).mul(0.1).add(0.9);
      const printed = mix(face, letters, ink).mul(dust);
      // Two rows of tubes behind the acrylic
      const tubes = abs(fract(v.div(height).mul(2)).sub(0.5)).mul(-0.5).add(1.1);
      const front = float(1).sub(step(2.5, part)), below = step(2.5, part).mul(float(1).sub(step(4.5, part)));
      // Under the board a tube or two light the pavement and the window, by day as well
      const strip = band(part, 3.45, 3.7, partFw).mul(filteredPulse(fract(x.div(1.35)), 0.04, 0.96, fw.x.div(1.35)))
        .mul(below).mul(step(0.35, fract(style.mul(9.1)))).mul(kept).mul(float(1).sub(shut));
      const metal = max(rim, float(1).sub(front));
      const casing = mix(color(0xb4b7b8), face.mul(0.75), step(0.5, fract(style.mul(4.3))).mul(float(1).sub(front)));
      out.assign(mat3(mix(mix(printed, casing, metal), color(0xf4f6f4), strip),
        mix(printed.mul(tubes).mul(shining.mul(0.9).add(0.07)).mul(float(1).sub(metal)), color(0xe8f2ff).mul(night.mul(1.6).add(0.9)), strip),
        vec3(mix(0.32, 0.45, metal), rim.mul(front).mul(0.8), rim.mul(0.006))));
    }).Else(() => {
      const { opening, sill } = SHOP_FRONT;
      // Piers of tiles, marble or paint at both ends, a step of concrete along the foot
      const pier = fract(choice.mul(5.7)).mul(0.1).add(0.12), wide = width.sub(pier.mul(2));
      const between = band(x, pier, width.sub(pier), fw.x);
      const foot = band(y, 0, 0.34, fw.y);
      const inFront = between.mul(band(y, 0.34, opening, fw.y)).toVar();

      // Behind glass: the door at one end, a window in panes of about 1.5 m over a tiled plinth, in aluminium
      const doorX = mix(pier.add(0.05), width.sub(pier).sub(0.95), step(0.5, choice));
      const door = band(x, doorX, doorX.add(0.9), fw.x);
      const doorPane = band(x, doorX.add(0.08), doorX.add(0.82), fw.x).mul(band(y, 0.44, opening - 0.09, fw.y));
      const panes = max(floor(wide.div(1.5).add(0.5)), 1), pane = fract(x.sub(pier).div(wide).mul(panes));
      const paneBar = float(0.03).mul(panes).div(wide);
      const glassX = filteredPulse(pane, paneBar, float(1).sub(paneBar), fw.x.mul(panes).div(wide));
      const sash = band(y, 0.76, 1.98, fw.y).add(band(y, 2.03, opening - 0.05, fw.y));
      const outside = band(x, doorX.sub(0.05), doorX.add(0.95), fw.x).oneMinus();
      const plinth = inFront.mul(outside).mul(band(y, 0.34, 0.72, fw.y)).mul(open.oneMinus());
      const handle = band(x, doorX.add(0.75), doorX.add(0.79), fw.x).mul(band(y, 1.05, 1.5, fw.y)).mul(open.oneMinus());
      const glazing = mix(max(glassX.mul(sash).mul(outside), doorPane).mul(handle.oneMinus()), float(1), open).mul(inFront).toVar();
      // A price list or an advertisement stuck on the glass of the door
      const notice = band(x, doorX.add(0.16), doorX.add(0.74), fw.x).mul(band(y, 0.7, 1.75, fw.y)).mul(open.oneMinus())
        .mul(step(0.62, fract(style.mul(6.1)))).mul(inFront).toVar();

      // Steel roller shutters: some stay down all day, most come down before midnight, each at its own moment (time-of-day
      // changes animate uInteriorGlow). Galvanised, grey, blue, or blue below cream as in the lanes of the souq.
      const gateBottom = mix(float(opening), float(0.3), shut);
      const gate = between.mul(band(y, gateBottom, opening, fw.y)).toVar();
      const housing = between.mul(band(y, opening, sill, fw.y));
      const steel = pickNode(gatePick, [0xb4b8b8, 0xb4b8b8, 0x959a9b, 0x2f6db0, 0x3f82c0, 0xc6c4b2]);
      const twoTone = step(5 / 6, gatePick), lowPart = float(1).sub(smoothstep(1.28, 1.31, y));
      const slats = filteredPulse(fract(y.sub(gateBottom).div(0.1)), 0, 0.24, fw.y.div(0.1));
      const gateColor = vec3(0).toVar();
      If(max(gate, housing).greaterThan(0.001), () => {
        const rust = smoothstep(0.52, 0.8, noise2D(vec2(x.mul(2.2), y.mul(0.7)).add(seed))).mul(0.22);
        const grime = smoothstep(1.3, 0.2, y).mul(0.22).add(noise2D(vec2(x.mul(0.8), y.mul(3)).add(seed)).mul(0.14));
        const painted = mix(steel, color(0x2d6fae), twoTone.mul(lowPart));
        gateColor.assign(mix(painted.mul(slats.mul(0.34).oneMinus()).mul(grime.oneMinus()), color(0x7a4f32), rust)
          .mul(band(y, 0.3, 0.38, fw.y).mul(0.4).oneMinus()));
      });

      // Aluminium as it is, white, bronze or gold anodised; tiles on the piers and the plinth
      const frame = pickNode(style, [0xb2b5b6, 0xb2b5b6, 0xb2b5b6, 0xeceae4, 0x5d4a3a, 0xa98d58]);
      const tile = pickNode(fract(choice.mul(11.3)), [0xe6e3da, 0xd8cbb0, 0xb79f82, 0xcfd6d8, 0x8c5a45, 0xece9e2]).toVar();
      const seams = max(filteredPulse(fract(x.div(0.2)), 0, 0.05, fw.x.div(0.2)), filteredPulse(fract(y.div(0.2)), 0, 0.05, fw.y.div(0.2)));
      const veins = noise2D(vec2(x, y).mul(9).add(seed)).sub(0.5).mul(0.1).add(1);
      const tiled = mix(tile.mul(veins), color(0x8f8b82), seams.mul(step(0.25, fract(choice.mul(7.7)))));
      const structure = mix(mix(tiled, frame, inFront.mul(plinth.oneMinus())), gateColor.mul(1.05), housing);
      const surface = mix(mix(structure, color(0x9b978d), foot), color(0xd6dadb), handle);
      const sheet = pickNode(fract(gatePick.mul(8.9)), [0xf3e24a, 0xf2efe6, 0xe44b32, 0x2f86c8]);
      const print = filteredPulse(fract(y.div(0.075)), 0.3, 0.75, fw.y.div(0.075)).mul(band(x, doorX.add(0.22), doorX.add(0.68), fw.x)).mul(band(y, 0.76, 1.5, fw.y));
      const opaque = mix(mix(surface, mix(sheet, color(0x2b2b2b), print.mul(0.6)), notice), gateColor, gate).toVar();
      const seen = glazing.mul(gate.oneMinus()).mul(notice.oneMinus()).toVar();
      const metal = max(inFront.mul(plinth.oneMinus()), housing).mul(notice.oneMinus());
      const glassRough = mix(float(0.07), float(0.6), open);
      const finish = vec3(mix(mix(mix(float(0.42), float(0.36), metal), float(0.5), gate), glassRough, seen),
        mix(mix(metal.mul(0.5), float(0.25), gate), float(0.02), seen),
        mix(glazing.oneMinus().mul(0.008).add(housing.mul(0.03)), float(0.013).sub(slats.mul(0.009)), max(gate, housing))).toVar();

      const glassColor = vec3(0).toVar(), glassEmission = vec3(0).toVar();
      If(seen.greaterThan(0.001), () => {
        // How much of its light the glass reflects rather than lets through: a tenth face on, most of it at grazing angles
        const view = normalize(positionWorld.sub(cameraPosition));
        const grazing = float(1).sub(abs(dot(view, facadeWorldNormal))).clamp(0, 1);
        const sheen = grazing.mul(grazing).mul(grazing).mul(0.66).add(0.08).mul(open.oneMinus());
        // Fluorescent white mostly, warmer over gold and lanterns
        const warm = max(max(step(abs(goods.sub(GOODS.jewels)), 0.5), step(abs(goods.sub(GOODS.lamps)), 0.5)), step(6.5, goods));
        const light = mix(pickNode(fract(choice.mul(3.9)), [0xf2f7ff, 0xe4f0ff, 0xfff0d2]), color(0xffeac2), warm);
        // Fine displays disappear before becoming subpixel; distant shops keep their average colour and light
        const average = mix(color(0x6e6353), color(0x86795c), choice);
        const inside = vec4(average, 0.06).toVar();
        const detail = float(1).sub(smoothstep(0.07, 0.24, max(fw.x, fw.y))).toVar();
        if (!thrift.lightShaders) {
          If(detail.greaterThan(0.001), () => {
            inside.assign(mix(inside, shopInterior(x, y, width, goods, open, choice, fw), detail));
          });
        }
        const room = inside.rgb.mul(light);
        // Shops are lit by day as well as by night, so their stock still reads through the glass by day
        const power = kept.mul(max(glow, 0.7));
        const lamplit = room.mul(inside.a.mul(3.4).add(0.62)).mul(power);
        // The reflection of the street is a featureless blur (pavement below, the sunlit walls across at eye level, the sky
        // higher up), so the glass of dark shops is not black by day; any windows or rooflines in it would match none of
        // the real buildings opposite. SSR adds the real street where it is on screen.
        const rise = view.y;
        const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, smoothstep(0.4, 0.9, rise));
        const street = mix(color(0x6a655a), color(0x9a8d78), smoothstep(-0.25, 0.05, rise)).mul(float(1).sub(night));
        const reflected = mix(street, sky, smoothstep(0.45, 0.85, rise));
        glassColor.assign(room.mul(mix(0.3, 0.85, kept)).mul(sheen.oneMinus()));
        glassEmission.assign(lamplit.mul(sheen.oneMinus()).add(reflected.mul(sheen).mul(0.9)));
      });

      // The shutter covers the glass (seen is zero under it)
      out.assign(mat3(mix(opaque, glassColor, seen), glassEmission.mul(seen), finish));
    });
    return out;
  })().toVar();
}

// Shop floors (the ground floor of every shop wall, split off by building-footprints.js) are drawn with this material
// alone, so the facade shaders above them never carry the storefront's code.
function createStorefrontMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial();
  const shop = storefront(attribute('shopWall', 'vec4'), attribute('shop', 'vec4'), positionWorld.y);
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
      // and what a leaf scatters evenly, seen from its shaded side
      const even = clamp(dot(normalView, lightDirection).negate(), 0.0, 1.0).mul(0.2);
      reflectedLight.directDiffuse.addAssign(lightColor.mul(translucency).mul(through.add(even)));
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
 * Instanced palm & street tree material (js/trees.js): trunks, fronds and alpha-tested leaf cards in ONE draw per mesh.
 * Geometry attributes:
 * - uv: leaf-atlas coordinates on the foliage; on the bark (metres round the stem, for palms the count of leaf bases
 *   round it; metres along it)
 * - normal: on the leaf cards, crown-shell normals (out from the crown centre, blended with the card face), so a crown
 *   shades as one leafy volume and both sides of a card light alike (the back faces keep them unflipped); fronds have
 *   their own, and their lower sides lie in their own shade
 * - aTree (vec4): x = 0 bark, 1 leaf card, 1.25 solid mass of leaves, 2 palm frond, 3 dead frond, 4 dates; y = crown occlusion (0 deep inside .. 1
 *   on the outer shell), z = sway weight (0 on the trunk .. 1 at the twig tips & cards, 2.4 at the tips of the fronds),
 *   w = per-card random (leaf flutter phase; which palms bear dates)
 * - aTreeData (instanced vec4): rgb = per-tree linear foliage tint, w = species index + per-tree random fraction
 *   (species 0 date palm: diamonds of old leaf bases, 1 fan palm: a fissured, faintly ringed stem, 2 & 3 ficus: smooth
 *   pale grey, 4 ghaf: dark furrowed bark)
 * Leaf atlas texels: r = leaf brightness, g = per-leaf hue jitter, b = twig / stalk mask, a = coverage (its mipmaps
 * keep the coverage, so distant crowns stay full).
 * Shading: per-tree tint with dry, yellowed & cooler leaves, deep leaves darker and occluded from the sky, sunlight
 * shining through the leaves toward the camera (FoliageLightingModel), alpha-to-coverage leaves on the MSAA scene
 * pass (cut out in the shadow maps: dappled shadows). Wind: gusts rolling across the city sway the crowns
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
  const isLeaf = step(0.5, aTree.x);
  const isSolid = step(1.1, aTree.x).sub(step(1.4, aTree.x));
  const isFrond = step(1.5, aTree.x);
  const isDry = step(2.5, aTree.x);
  const isDate = step(3.5, aTree.x);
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

  // Coverage: foliage from the atlas, dates on a third of the date palms; bark is opaque from outside (its back faces
  // are dropped)
  const fruiting = float(1.0).sub(isDate.mul(step(0.34, rnd)));
  const alpha = mix(float(frontFacing), max(leaf.a.mul(fruiting), isSolid), isLeaf);
  mat.maskShadowNode = alpha.greaterThan(0.5);
  // Leaves larger than a texel get an edge one pixel wide. Smaller ones cover a share of the pixel's samples: a cutoff
  // would dissolve the thin arms of a distant palm and leave a ball. (More than their share: the layers of a crown pick
  // the same samples, so the sky would show through them all.) Without samples to share out, cut off as well
  const coverage = ({ renderer }) => {
    const a = alpha.toVar();
    if (!(renderer.currentSamples > 0)) return step(0.5, a);
    const texels = fwidth(uv()).mul(leafAtlas.image.width).toVar();
    const edge = clamp(a.sub(0.5).div(max(fwidth(a), 0.0001)).add(0.5), 0.0, 1.0);
    return mix(edge, smoothstep(0.08, 0.68, a), smoothstep(2.0, 8.0, max(texels.x, texels.y)).mul(isLeaf));
  };

  mat.colorNode = Fn((builder) => {
    const covered = coverage(builder).toVar();
    covered.lessThan(0.1).discard();
    // Leaves: per-tree tint x atlas brightness, a share of dry yellowed and of cooler leaves, brown twigs & pale stalks,
    // darker deep in the crown
    const pigment = mix(mix(aData.xyz, color(0xb09468), isDry), color(0xd98a2e), isDate);
    const base = pigment.mul(leaf.r.mul(1.4));
    const warm = smoothstep(0.66, 1.0, leaf.g).mul(0.4);
    const cool = smoothstep(0.38, 0.0, leaf.g).mul(0.45);
    const leafCol = mix(mix(base, base.mul(vec3(1.3, 1.1, 0.7)), warm), base.mul(vec3(0.82, 0.92, 1.05)), cool);
    const stalk = mix(color(0x57493a), color(0xa3985f), isFrond).mul(leaf.r.mul(0.7).add(0.45));
    const foliage = mix(leafCol, stalk, leaf.b).mul(crownAO.mul(0.45).add(0.55)).toVar();

    // Bark, skipped where there is foliage
    const bu = uv().toVar();
    const footprint = fwidth(bu).toVar();
    const out = foliage.toVar();
    If(isLeaf.lessThan(0.5), () => {
      const n1 = noise2D(vec2(bu.x.mul(5.0), bu.y.mul(1.1)).add(rnd.mul(17.0)));
      const n2 = noise2D(bu.mul(vec2(3.2, 1.9)).add(rnd.mul(31.0)));
      const ridge = float(1.0).sub(abs(n1.sub(0.5).mul(2.0)));
      // Date palm: rows of leaf bases like the scales of a fir cone, each with a pale cut end at its upper corner and
      // the shadow of the next ones on its foot. s, t run along the diagonals of the lattice, up the stem
      const row = bu.y.div(0.17);
      const s = row.add(bu.x).add(n1.mul(0.28)).toVar(), t = row.sub(bu.x).add(n2.mul(0.28)).toVar();
      const cell = vec2(fract(s), fract(t));
      const rise = cell.x.add(cell.y).mul(0.5);
      const edge = min(min(cell.x, cell.y), min(cell.x.oneMinus(), cell.y.oneMinus()));
      const tone = hash2D(vec2(floor(s).add(floor(t)), mod(floor(s).sub(floor(t)), 18.0)));
      const scale = smoothstep(0.0, 0.24, edge).mul(smoothstep(0.0, 0.5, rise)).mul(tone.mul(0.6).add(0.55));
      const scales = mix(color(0x645541), color(0xab987d), scale).add(color(0x453b2c).mul(smoothstep(0.66, 0.9, rise)).mul(tone));
      // too fine to resolve: its mean
      const datePalm = mix(scales, color(0x8d7c63), smoothstep(0.14, 0.6, max(footprint.x, footprint.y.div(0.17))));
      const fanPalm = mix(color(0x776b5d), color(0xa4988a), smoothstep(0.35, 0.9, ridge)).mul(n2.mul(0.2).add(0.86));
      const smooth = mix(color(0x6a6256), color(0x9a9384), n2).mul(ridge.mul(0.3).add(0.76))
        .mul(noise2D(bu.mul(vec2(9.0, 38.0))).mul(0.24).add(0.88));
      const furrowed = mix(color(0x3a3128), color(0x6d6050), smoothstep(0.35, 0.9, ridge));
      const palm = mix(datePalm, fanPalm, step(0.5, species));
      out.assign(mix(palm, mix(smooth, furrowed, step(3.5, species)), step(1.5, species)).mul(crownAO.mul(0.4).add(0.6)));
    });
    return vec4(out, covered);
  })();

  mat.roughnessNode = mix(float(0.93), float(0.78).sub(leaf.r.mul(0.1)), isLeaf);

  // Card normals are crown-shell normals on both faces: no back-face flip. Fronds are flipped
  mat.normalNode = normalViewGeometry.mul(mix(float(1.0), float(frontFacing).mul(2.0).sub(1.0), isFrond));

  // Sky light: street-canyon occlusion, deep inside the crown far less
  mat.aoNode = canyonSkyAONode().mul(crownAO.mul(0.75).add(0.25));

  // Light through the leaves: yellow-green, strongest out on the thin shell; the leathery fronds let less through
  mat.translucencyNode = aData.xyz.mul(vec3(1.0, 1.1, 0.5)).mul(leaf.r).mul(crownAO.mul(0.8).add(0.2))
    .mul(isLeaf.sub(isFrond.mul(0.35))).mul(isDry.mul(0.7).oneMinus()).mul(isSolid.mul(0.8).oneMinus());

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
  mat.mrtNode = _transparentEffectMRT; // the passes behind the picture keep seeing the walks & lawns underneath
  return mat;
}

/**
 * Tree pits (street-details.js): dry, clodded soil inside an edge of pale concrete kerbstones, both dusty. uv.x: 0 soil,
 * 1 kerb; uv.y: metres along the kerb.
 */
function createTreePitMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.95 });

  mat.aoNode = canyonSkyAONode();

  mat.colorNode = Fn(() => {
    const p = positionWorld.xz;
    const blotch = noise2D(p.mul(2.3));
    const clods = mix(noise2D(p.mul(19.0)), float(0.5), smoothstep(12.0, 45.0, length(positionWorld.sub(cameraPosition))));
    const soil = mix(color(0x7a6549), color(0xb39a74), blotch.mul(0.6).add(clods.mul(0.4)));
    const joints = gridLine(uv().y, 0.5, 0.006);
    const kerb = color(0xbdb4a2).mul(blotch.mul(0.18).add(0.86)).mul(float(1.0).sub(joints.mul(0.4)));
    return mix(soil, kerb, step(0.5, uv().x));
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

// Where one of the maps of ground-maps.js holds what is at world xz; `place`: its corner and one over its size
const mapUV = (place, xz) => xz.sub(place.xy).mul(place.zw);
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
  const here = texture(roadMaps.node, mapUV(roadMaps.place, xz));
  const kerb = fromByte(here.w, KERB);
  // Parking lots and drives lie on the blocks, a kerb above the streets. What is higher is a raised road: like the others
  // up its ramp; from where another road may pass below it, whose lanes the map may hold, that of a highway without tracks
  const above = positionWorld.y;
  const lot = step(0.2, above).mul(step(above, 0.26)).mul(step(kerb, 0.0));
  const deck = smoothstep(3.0, 4.5, above);
  const newness = mix(here.z.mul(float(1.0).sub(lot)), float(0.8), deck);
  const lane = fromByte(here.x, LANES);
  const tracks = here.y.mul(float(1.0).sub(lot)).mul(float(1.0).sub(deck));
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
  const drift = smoothstep(reach, reach.mul(0.15), kerb.add(ragged)).mul(step(-1.9, kerb)).mul(step(above, 0.1)); // (none on the lots, nor on a deck from the kerbs below it)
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
  const sideOffset = attribute('side', 'vec3');

  // How much to widen the strip so it is at least 1.5 px wide on screen (1 when it already is)
  const widen = Fn(() => {
    const lift = vec3(0.0, terrainLift(positionGeometry.xz).sub(cameraLift), 0.0); // (as in js/terrain.js)
    const toClip = (p) => cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.sub(cameraPosition).add(lift), 0.0)).add(vec4(0.0, 0.0, 0.0, 1.0)));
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
  // A duty of 2 and more: the gaps are painted too, in black (kerb-paint.js)
  const twoColored = step(1.5, paint.z);
  const duty = paint.z.sub(twoColored.mul(2.0));
  const onSoFar = (x) => floor(x).mul(duty).add(clamp(fract(x).sub(float(1.0).sub(duty).mul(0.5)), 0.0, duty));
  const dashes = onSoFar(t.add(footprint.mul(0.5))).sub(onSoFar(t.sub(footprint.mul(0.5)))).div(footprint);

  const xz = positionWorld.xz;
  const camDist = length(positionWorld.sub(cameraPosition));
  const detail = smoothstep(70.0, 15.0, camDist);
  // (an evenly grey kerb long before that)
  const distFade = smoothstep(mix(float(1650.0), float(560.0), twoColored), mix(float(1300.0), float(380.0), twoColored), camDist);
  const wear = Fn(() => {
    const w = float(0.5).toVar();
    If(detail.greaterThan(0.001), () => {
      w.assign(mix(float(0.5), noise2D(xz.mul(0.8)).mul(0.6).add(noise2D(xz.mul(2.3)).mul(0.4)), detail));
    });
    return w;
  })();
  mat.opacityNode = mix(dashes, float(1.0), twoColored).mul(varying(float(1.0).div(widen))).mul(smoothstep(0.1, 0.6, wear).mul(0.4).add(0.55)).mul(distFade);

  // The dark stones between the white ones of a painted kerb
  mat.colorNode = vec3(mix(float(1.0), mix(float(0.035), float(1.0), dashes), twoColored));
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

  // Sand, lawns and parking lots lie on it, a few millimetres higher. From the air, where the corners of triangles are drawn
  // some millimetres off, it would show through them in patches: so it sinks by 0.1 m a km, which is less than a pixel
  mat.positionNode = positionGeometry.sub(vec3(0.0, max(length(positionGeometry.sub(cameraPosition)).sub(80.0), 0.0).mul(0.0001), 0.0));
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
  mat.onTerrain = false; // (js/terrain.js)
  mat.envMap = sky;
  mat.envMapIntensity = 0.9;

  const waveTex = getWaterWaveTexture();
  const xz = positionWorld.xz;
  const near = shoreMaps.place, far = coastMap();

  // Metres to the nearest shore (x), and how much of it the fine map knows (y)
  const shore = Fn(() => {
    const at = mapUV(near, xz).toVar();
    const inFine = smoothstep(0.0, 0.04, min(min(at.x, at.y), min(float(1.0).sub(at.x), float(1.0).sub(at.y)))).toVar();
    const coarse = texture(far.texture, mapUV(vec4(far.x0, far.z0, 1 / far.width, 1 / far.depth), xz)).x;
    return vec2(max(mix(coarse, texture(shoreMaps.node, at).level(0).x, inFine), 0.0), inFine);
  })().toVar();
  const camDist = length(positionWorld.sub(raisedCameraPosition));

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
  const viewDir = normalize(raisedCameraPosition.sub(positionWorld));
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
        const there = texture(shoreMaps.node, mapUV(near, at)).level(level).toVar(); // y height, z light, w built share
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

/**
 * The colour of bare ground, but where it is as steep as only a cliff is (js/terrain.js turns the normals of what lies on
 * one): beds of limestone, weathered dark and washed pale by turns, with rubble on them.
 */
const weathered = (ground) => {
  const n = normalWorldGeometry, steep = length(n.xz).div(max(n.y, 0.1));
  const rough = tableNoise(positionWorld.xz.mul(0.9)).toVar(), beds = tableNoise(vec2(raisedHeight.mul(0.55), dot(positionWorld.xz, vec2(0.021, 0.017)))).x;
  const ledge = smoothstep(0.35, 0.7, beds.mul(0.7).add(rough.z.mul(0.3)));
  const stones = tableNoise(positionWorld.xz.mul(3.7)).z.mul(0.35).add(tableNoiseFiltered(positionWorld.xz.mul(13), positionWorld.xz.dFdx().mul(13), positionWorld.xz.dFdy().mul(13)).y.mul(0.4)).add(0.62);
  const rock = mix(color(0x786957), color(0xcab99c), ledge).mul(stones);
  return mix(ground, rock, smoothstep(0.1, 0.22, steep.add(rough.x.sub(0.5).mul(0.06))).mul(0.9));
};

// Transparent decals and effects leave the normals of what lies underneath to the ambient occlusion pass
const _transparentEffectMRT = mrt({ normal: vec4(0.0, 0.0, 0.0, 0.0) });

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
  mat.mrtNode = _transparentEffectMRT;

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
  distantWindowLight,
  canyonSkyAONode,
  facadeWorldNormal,
  facadeAlongZ,
  makeAreaTextures,
  dropAreaTextures,
  signInk,
  boardColor,
  SHOP_NIGHT,
  shopNightFactor,
  createStorefrontMaterial,
  createCarPaintMaterial,
  createTreeMaterial,
  createIronFenceMaterial,
  createParkLampGlobeMaterial,
  createParkLampPoolMaterial,
  createTreePitMaterial,
  createRoadSurfaceMaterial,
  createRoadPaintMaterial,
  createSidewalkMaterial,
  PAVING,
  PAVING_SHIFT,
  createCurbMaterial,
  createWaterMaterial,
  createParkLawnMaterial,
  weathered,
  createContactShadowMaterial,
  _transparentEffectMRT as transparentEffectMRT
};
