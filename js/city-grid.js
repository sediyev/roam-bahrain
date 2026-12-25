import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, cameraViewMatrix, normalView, color, uv, positionWorld, abs, floor, fract,
  fwidth, length, max, min, mix, select, smoothstep
} from 'three/tsl';
import { perArea } from './bahrain-geodata.js';
import {
  SIDEWALK_HEIGHT,
  WATER_LEVEL,
  LAND,
  DECKS,
  DRAWN,
  BLOCKS,
  GROUNDS,
  beachAt,
  onGround,
  onZoneBorder,
  blockAt,
  groundKindAt,
  districtOf,
  AREA
} from './city-config.js';
import {
  PAVING,
  PAVING_SHIFT,
  bumpNormal,
  createCurbMaterial,
  createParkLawnMaterial,
  createRoadSurfaceMaterial,
  createSidewalkMaterial,
  createWaterMaterial,
  fadedDetail,
  tableCell,
  tableNoise,
  tableNoiseFiltered,
  weathered
} from './tsl-materials.js';
import { createRoadPaintChunkBuilder } from './road-paint.js';
import { createSurfaceChunks } from './batching.js';
import { distToSegment, offsetOutline, pointInPolygon, polygonArea, polygonBounds } from './polygon.js';
import { layFlyovers } from './flyovers.js';
import { finish, inSlices } from './slices.js';

// The ground of an area, from the outlines in city-config.js: the asphalt all roads share, the quays and low bridges along
// the water, the raised blocks with their kerbs and what lies on them, and over it the flyovers (flyovers.js), of the same
// asphalt and concrete; and the sea, which is there for good. Buildings, trees,
// street furniture and lane markings are built elsewhere; the land beyond the area is in country.js.

const SEABED = WATER_LEVEL - 1.2; // how far down walls and piles are built
const SEA = { minX: -60000, maxX: 60000, minZ: -45000, maxZ: 107000 }; // the country and 30 km around it

// Profiles along the water's edge, [metres outward, height] from the outer foot over the top to the inner one (see
// createSurfaceChunks). The copings also cover the few decimetres by which the outlines of the ground and of the blocks
// and piers on it differ.
const COPING = SIDEWALK_HEIGHT + 0.12;
const QUAY = [[0.6, SEABED], [0.4, COPING], [-0.4, COPING], [-0.4, -0.02]];
const QUAY_CAP = [[0.6, SEABED], [0.4, COPING], [-0.4, COPING], [-0.4, SEABED]];
// Where the land behind is bare or planted, a bank of rubble slopes into the water instead
const ROCKS = [[5.2, SEABED], [0.9, SIDEWALK_HEIGHT + 0.1], [-0.8, SIDEWALK_HEIGHT + 0.1], [-1.1, -0.02]];
const ROCKS_CAP = [[5.2, SEABED], [0.9, SIDEWALK_HEIGHT + 0.1], [-0.8, SIDEWALK_HEIGHT + 0.1], [-0.8, SEABED]];
const ROCKY = new Set(['dirt', 'sand', 'grass']);
const PIER_BOTTOM = -0.55;
const PIER_EDGE = [[-0.5, PIER_BOTTOM], [0.1, PIER_BOTTOM], [0.1, COPING], [-0.5, COPING], [-0.5, 0]];
const PIER_CAP = PIER_EDGE.slice(1, 4).concat([[-0.5, PIER_BOTTOM]]);
const DECK_BOTTOM = -0.9;
const PARAPET = { outer: 0.2, inner: -0.15, height: 0.9 };
const PARAPET_EDGE = [[-0.5, DECK_BOTTOM], [PARAPET.outer, DECK_BOTTOM], [PARAPET.outer, PARAPET.height],
  [PARAPET.inner, PARAPET.height], [PARAPET.inner, -0.02]];
const PARAPET_CAP = [[PARAPET.outer, -0.02], ...PARAPET_EDGE.slice(2)];

const KERB_TOP = 0.26; // m: how wide the kerbstones are, from the outlines of the blocks to those of their paving
const PAINT = new THREE.Color(0xe6e2d6);

// ---------------------------------------------------------------------------------------------------------------------
// Materials of the ground's own
// ---------------------------------------------------------------------------------------------------------------------

const OPEN_SKY = 0.86; // the share of the sky the ground sees, as for the streets and sidewalks (tsl-materials.js)

// The noise table at world xz with `frequency` cells a metre, its lattice turned by `angle`: every layer another way, so
// that no axis shows. `turned` does the same to a vector, for the gradients across a pixel.
const turned = (v, frequency, angle) => {
  const c = Math.cos(angle) * frequency, s = Math.sin(angle) * frequency;
  return vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));
};
const layer = (frequency, angle) => tableNoise(turned(positionWorld.xz, frequency, angle).add(angle * 37.0));
// The same, settling to its mean where its cells get too small for the pixel (gx, gy: the gradients of xz across it), and
// at grazing angles keeping what can still be seen across the view
const filteredLayer = (frequency, angle, gx, gy) =>
  tableNoiseFiltered(turned(positionWorld.xz, frequency, angle).add(angle * 37.0), turned(gx, frequency, angle), turned(gy, frequency, angle));

/**
 * Metres to the nearest of the winding lines along which people drive across open ground: a level line of a slow noise,
 * `size` metres a cell, whose height and slope come from the four corners of the cell (two such lines, xy).
 */
const drivenLines = Fn(([p]) => {
  const q = vec2(p).toVar();
  const i = floor(q).toVar();
  const f = q.sub(i).toVar();
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0))).toVar();
  const du = f.mul(float(1.0).sub(f)).mul(6.0).toVar();
  const a = tableCell(i).xy.toVar(), b = tableCell(i.add(vec2(1.0, 0.0))).xy.toVar();
  const c = tableCell(i.add(vec2(0.0, 1.0))).xy.toVar(), d = tableCell(i.add(vec2(1.0, 1.0))).xy.toVar();
  const height = mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  const slopeX = mix(b.sub(a), d.sub(c), u.y).mul(du.x);
  const slopeZ = mix(c.sub(a), d.sub(b), u.x).mul(du.y);
  const slope = max(slopeX.mul(slopeX).add(slopeZ.mul(slopeZ)).sqrt(), 0.05);
  return height.sub(0.5).div(slope);
});
const DRIVEN = 46.0; // m a cell

/**
 * Bare plots, yards and cemeteries: compacted sand, pale and greyish, in drifts tens of metres across, with blotches,
 * gravel, the ruts of cars that cut across and, on the wilder ones, a little scrub. uv.x: 0 (dirt with gravel and weeds)
 * .. 1 (clean pale sand).
 */
function createSoilMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.95 });
  const { xz } = positionWorld;
  const pixel = length(fwidth(xz));
  const pale = uv().x;
  const drift = layer(0.019, 0.5), blotch = layer(0.37, 1.9);
  const gx = xz.dFdx(), gy = xz.dFdy();
  const clods = filteredLayer(1.3, 2.7, gx, gy).x;
  const grit = filteredLayer(4.7, 0.6, gx, gy).x;
  // Stones a hand across, in drifts of their own
  const pebbles = smoothstep(0.58, 0.8, filteredLayer(13.0, 2.9, gx, gy).y).mul(smoothstep(0.35, 0.65, blotch.z));
  const gravel = filteredLayer(29.0, 2.2, gx, gy).y.mul(0.55).add(filteredLayer(71.0, 1.1, gx, gy).z.mul(0.45));

  // Ruts: two bands 1.7 m apart along each driven line, broken up where the ground is hard
  const ruts = Fn(() => {
    const px = float(pixel).toVar();
    const line = abs(drivenLines(turned(xz, 1 / DRIVEN, 1.2)).mul(DRIVEN)).toVar();
    const band = (d) => smoothstep(px.add(0.3), 0.06, abs(d.sub(0.85)));
    return max(band(line.x).mul(smoothstep(0.35, 0.6, drift.z)), band(line.y).mul(smoothstep(0.6, 0.35, drift.z)))
      .mul(smoothstep(0.25, 0.6, blotch.w).mul(0.6).add(0.4));
  })().toVar();

  // Scrub: grey-green tufts a hand to a metre across, in some corners only
  const weeds = Fn(() => {
    const q = turned(xz, 1 / 1.9, 0.9).toVar();
    const dice = tableCell(floor(q)).toVar();
    const show = dice.x.greaterThan(float(1.04).sub(smoothstep(0.5, 0.75, drift.w).mul(0.3))).and(pale.lessThan(0.3));
    return fadedDetail(show, 0.0, () => {
      const r = length(fract(q).sub(dice.yz.mul(0.5).add(0.25))).mul(layer(6.0, 0.3).x.mul(1.2).add(0.4)).mul(1.9);
      const size = dice.w.mul(0.3).add(0.12);
      return smoothstep(size.add(pixel), size.mul(0.5), r);
    });
  })();

  mat.colorNode = Fn(() => {
    // (summed over the scales, so that the edges of the patches are frayed)
    const frayed = clods.mul(0.17).add(grit.mul(0.12)).add(gravel.mul(0.09));
    const tone = smoothstep(0.34, 0.66, drift.x.mul(0.42).add(blotch.x.mul(0.2)).add(frayed));
    const dirt = mix(color(0xa99c86), color(0xc9bda6), tone); // meets the sand of country.js at the zone's border
    const sand = mix(color(0xc6b594), color(0xded0b2), tone);
    const dirty = smoothstep(0.52, 0.7, drift.y.mul(0.4).add(blotch.y.mul(0.22)).add(frayed))
      .mul(float(1.0).sub(pale.mul(0.7))).mul(0.2);
    const base = mix(dirt, sand, pale).mul(float(1.0).sub(dirty)).mul(float(1.0).sub(ruts.mul(0.2)));
    const smooth = float(1.0).sub(ruts.mul(0.6)).mul(float(1.0).sub(pale.mul(0.5)));
    const rough = grit.sub(0.5).mul(0.12).sub(pebbles.mul(0.16)).add(gravel.sub(0.5).mul(0.6));
    const ground = base.mul(rough.mul(smooth).add(1.0));
    return mix(ground, mix(color(0x6b6b46), color(0x8f8a5f), grit), weeds.mul(0.85));
  })();

  mat.normalNode = Fn(() => {
    // (only what is several pixels wide: nearer to one, the derivatives would turn it into sparkling noise)
    const coarse = grit.mul(0.009).add(pebbles.mul(0.008)).sub(ruts.mul(0.012)).mul(smoothstep(0.14, 0.04, pixel));
    return bumpNormal(coarse.add(gravel.mul(0.003).mul(smoothstep(0.026, 0.008, pixel))));
  })();
  mat.colorNode = weathered(mat.colorNode); // (rock where it is steep, js/terrain.js)
  mat.aoNode = float(OPEN_SKY);
  return mat;
}

/** The marks of the sea on what stands in it: a pale crust of salt, weed and wet below, up to where the tide comes */
function tideMarks(col, ragged) {
  const y = positionWorld.y.add(ragged.mul(0.3));
  const salt = smoothstep(WATER_LEVEL + 1.7, WATER_LEVEL + 1.0, y);
  const wet = smoothstep(WATER_LEVEL + 0.95, WATER_LEVEL + 0.45, y);
  return mix(mix(col, color(0xc9c3b6), salt.mul(0.5)), color(0x57584a), wet.mul(0.85));
}

/** A bank of quarried limestone, blocks of half a metre to a metre and the dark gaps between them */
function createRockMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.92 });
  const { xz } = positionWorld;
  const pixel = length(fwidth(xz));
  const shows = smoothstep(0.35, 0.1, pixel);

  // The stone under the pixel, the nearest of the four scattered around it: x = how far inside its edge (cells), y = its
  // shade, zw = which way its surface leans here: it is domed, and lies as it was dumped
  const stone = Fn(() => {
    const q = xz.div(vec2(0.95, 0.8)).toVar();
    const corner = floor(q.sub(0.5)).toVar();
    const nearest = float(9.0).toVar(), second = float(9.0).toVar(), look = vec3(0.0).toVar();
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const cell = corner.add(vec2(i, j));
      const dice = tableCell(cell).toVar();
      const from = q.sub(cell.add(dice.xy.mul(0.6).add(0.2))).toVar();
      const d = length(from).sub(dice.z.mul(0.25)).toVar();
      const closer = d.lessThan(nearest);
      second.assign(select(closer, nearest, min(second, d)));
      look.assign(select(closer, vec3(dice.w, from.mul(1.1).add(dice.yz.sub(0.5).mul(0.8))), look));
      nearest.assign(min(nearest, d));
    }
    return vec4(second.sub(nearest), look);
  })().toVar();

  mat.colorNode = Fn(() => {
    const rough = layer(3.1, 0.8), grain = layer(23.0, 1.7);
    const tone = mix(float(0.5), stone.y, shows).mul(0.6).add(rough.x.mul(0.25)).add(mix(float(0.5), grain.x, shows).mul(0.15));
    const face = mix(color(0xa0967f), color(0xcfc6b2), tone);
    const gap = mix(float(0.2), smoothstep(0.2, 0.03, stone.x.add(rough.z.sub(0.5).mul(0.12))), shows);
    return tideMarks(face.mul(float(1.0).sub(gap.mul(0.75))), rough.y);
  })();
  const lean = cameraViewMatrix.transformDirection(vec3(stone.z, 0.0, stone.w)).mul(length(stone.zw));
  mat.normalNode = normalView.add(lean.mul(shows)).normalize();
  mat.aoNode = float(OPEN_SKY);
  return mat;
}

/** Cast concrete of quays, bridges and piles, stained dark along the waterline */
function createQuayMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.88 });
  mat.colorNode = Fn(() => {
    const stain = layer(0.21, 0.9), rough = layer(1.7, 2.1);
    return tideMarks(mix(color(0xa39c8e), color(0xcac2b3), stain.x.mul(0.6).add(rough.x.mul(0.4))), rough.y);
  })();
  mat.aoNode = float(OPEN_SKY);
  return mat;
}

/** Weathered planks across a jetty; uv: metres along it and across it */
function createJettyMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.85 });
  const PLANK = 0.16;
  mat.colorNode = Fn(() => {
    const along = uv().x.div(PLANK).toVar();
    const blur = fwidth(along).toVar();
    const plank = floor(along);
    const board = tableCell(vec2(plank, floor(uv().y.div(2.7).add(tableCell(vec2(plank, 3.0)).y)))).x;
    const wood = mix(color(0x8a7a63), color(0xb3a48c), board).mul(layer(2.3, 0.7).x.mul(0.2).add(0.9));
    const toGap = min(fract(along), fract(along).oneMinus());
    const gap = float(1.0).sub(smoothstep(0.03, blur.add(0.06), toGap)).mul(smoothstep(0.7, 0.15, blur));
    return wood.mul(float(1.0).sub(gap.mul(0.7)));
  })();
  mat.aoNode = float(OPEN_SKY);
  return mat;
}

// ---------------------------------------------------------------------------------------------------------------------
// The water's edge
// ---------------------------------------------------------------------------------------------------------------------
const inBounds = (b, x, z, r = 0) => x >= b.minX - r && x <= b.maxX + r && z >= b.minZ - r && z <= b.maxZ + r;
const besideRing = (ring, x, z, r) => ring.some((p, i) => {
  const q = ring[(i + 1) % ring.length];
  return distToSegment(x, z, p.x, p.z, q.x, q.z) < r;
});
const withBounds = (polygon) => ({ ...polygon, bounds: polygonBounds(polygon.outer) });
let ground = [];
let lands = [];
let decks = [];
let piers = [];
perArea(() => ({
  // Holes of a square metre or two are slips between the outlines of a bridge and the land, in the middle of the road
  ground: DRAWN.map((p) => ({ outer: p.outer, holes: p.holes.filter((h) => Math.abs(polygonArea(h)) > 5) })),
  lands: LAND.map(withBounds),
  decks: DECKS.map(withBounds),
  // A pier too small to be part of GROUND would hang in the air (nobody can get to it either)
  piers: BLOCKS.filter((b) => b.kind === 'pier' && onGround(b.poly[0].x, b.poly[0].z, -1))
}), (made) => { ({ ground, lands, decks, piers } = made); });
const besideLand = (x, z, r) => lands.some((p) => inBounds(p.bounds, x, z, r) &&
  [p.outer, ...p.holes].some((ring) => besideRing(ring, x, z, r)));

/**
 * Outline `ring` as stretches of one kind, [{ kind, pts, closed }]: kindAt(x, z, outX, outZ) tells the kind at a point of
 * it, looked up every few metres, null for what is left out (like all edges along a zone's border, where country.js
 * carries on).
 */
function stretches(ring, kindAt) {
  const parts = []; // [a, b, kind] in turn
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 1e-6) return;
    if (onZoneBorder(a, b)) {
      parts.push([a, b, null]);
      return;
    }
    const n = Math.ceil(l / 4);
    const at = (t) => (t === 0 ? a : t === 1 ? b : { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    let from = 0, kind;
    for (let k = 0; k <= n; k++) {
      const m = at((k + 0.5) / n);
      const next = k < n ? kindAt(m.x, m.z, (b.z - a.z) / l, (a.x - b.x) / l) : undefined;
      if (k > 0 && next !== kind) {
        parts.push([at(from), at(k / n), kind]);
        from = k / n;
      }
      kind = next;
    }
  });
  const start = parts.findIndex((p, i) => p[2] !== parts[(i + parts.length - 1) % parts.length][2]);
  if (start < 0) return parts[0][2] ? [{ kind: parts[0][2], pts: parts.map((p) => p[0]), closed: true }] : [];
  const out = [];
  for (let k = 0, last = null; k < parts.length; k++) {
    const [a, b, kind] = parts[(start + k) % parts.length];
    if (!last || last.kind !== kind) out.push((last = { kind, pts: [a], closed: false }));
    last.pts.push(b);
  }
  return out.filter((s) => s.kind);
}

/**
 * The edge of GROUND along the water, as stretches of kind 'land', 'rocks', 'deck' (the sides of the bridges), 'pier' and
 * 'beach' ({ kind, pts, closed }). Going along pts, the water is on the left, as on a map with north up.
 */
function shoreline() {
  const kindAt = (x, z, outX, outZ) => {
    const onDeck = decks.some((d) => inBounds(d.bounds, x, z, 0.6) && besideRing(d.outer, x, z, 0.6));
    if (onDeck && !besideLand(x, z, 0.6)) return 'deck';
    if (piers.some((p) => inBounds(p, x, z, 1) && besideRing(p.poly, x, z, 1)) && !besideLand(x, z, 0.4)) return 'pier';
    if (beachAt(x - outX, z - outZ, 1)) return 'beach';
    return ROCKY.has(groundKindAt(x - outX * 5, z - outZ * 5)) ? 'rocks' : 'land';
  };
  // The outside of a hole is the water inside it
  return ground.flatMap((p) => [p.outer, ...p.holes.map((h) => [...h].reverse())]).flatMap((ring) => stretches(ring, kindAt));
}

/** The edge of LAND under the bridges and piers, which stands in the water like the rest of the shore */
function abutments() {
  const kindAt = (x, z, outX, outZ) => {
    const px = x + outX * 0.6, pz = z + outZ * 0.6;
    return decks.some((d) => inBounds(d.bounds, px, pz) && pointInPolygon(d.outer, px, pz)) ||
      piers.some((p) => inBounds(p, px, pz) && pointInPolygon(p.poly, px, pz)) ? 'land' : null;
  };
  return LAND.flatMap((p) => [p.outer, ...p.holes.map((h) => [...h].reverse())]).flatMap((ring) => stretches(ring, kindAt));
}

/** Points about `spacing` metres apart along an open line, none at its ends */
function pointsAlong(pts, spacing) {
  const lengths = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.z - pts[i].z));
  const total = lengths.reduce((sum, l) => sum + l, 0);
  const n = Math.round(total / spacing);
  const out = [];
  for (let k = 0, i = 0, before = 0; k < n; k++) {
    const s = (total * (k + 0.5)) / n;
    while (before + lengths[i] < s) before += lengths[i++];
    const t = (s - before) / lengths[i];
    out.push({ x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, z: pts[i].z + (pts[i + 1].z - pts[i].z) * t });
  }
  return out;
}

/** Quays, bridge parapets, jetty edges and what holds them up. Returns the parapets' colliders */
function* buildShore(surfaces, { quay, rock }) {
  const colliders = [];
  const pile = (x, z, r, top) => {
    const square = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([dx, dz]) => ({ x: x + dx, z: z + dz }));
    surfaces.sweep(quay, square, true, [[0, SEABED], [0, top]]);
  };

  const stretches = shoreline();
  yield;
  yield* inSlices(stretches, 20, ({ kind, pts, closed }) => {
    if (kind === 'beach') return; // no wall: the ground just ends there, at the top of the sand
    if (kind === 'land') {
      surfaces.sweep(quay, pts, closed, QUAY, { cap: QUAY_CAP });
    } else if (kind === 'rocks') {
      surfaces.sweep(rock, pts, closed, ROCKS, { cap: ROCKS_CAP });
    } else if (kind === 'pier') {
      surfaces.sweep(quay, pts, closed, PIER_EDGE, { cap: PIER_CAP });
      const line = offsetOutline(pts, -0.5, closed);
      for (const p of pointsAlong(closed ? [...line, line[0]] : line, 5)) pile(p.x, p.z, 0.16, PIER_BOTTOM);
    } else {
      surfaces.sweep(quay, pts, closed, PARAPET_EDGE, { cap: PARAPET_CAP });
      for (const p of pointsAlong(offsetOutline(pts, -1.4, closed), 18)) pile(p.x, p.z, 0.5, DECK_BOTTOM);
      const outer = [...offsetOutline(pts, PARAPET.outer, closed), ...offsetOutline(pts, PARAPET.inner, closed).reverse()];
      colliders.push({ ...polygonBounds(outer), minY: 0, maxY: PARAPET.height, polygon: { outer, holes: [] } });
    }
  });
  yield;
  for (const { pts, closed } of abutments()) surfaces.sweep(quay, pts, closed, [[0, SEABED], [0, -0.02]]);
  for (const deck of decks) surfaces.flat(quay, deck, DECK_BOTTOM, { down: true });
  for (const pier of piers) surfaces.flat(quay, { outer: pier.poly }, PIER_BOTTOM, { down: true });
  return colliders;
}

// ---------------------------------------------------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------------------------------------------------
/** The unit vector along the longest edge of an outline */
function longestDirection(pts) {
  let best = 0, dx = 1, dz = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const l = Math.hypot(q.x - p.x, q.z - p.z);
    if (l > best) { best = l; dx = (q.x - p.x) / l; dz = (q.z - p.z) / l; }
  });
  return { dx, dz };
}

/** The uv of paving of a kind (see createSidewalkMaterial) on the outline `poly`: metres along its longest edge and across */
function laidAlong(poly, kind) {
  const { dx, dz } = longestDirection(poly);
  const o = poly[0];
  return (p) => [(p.x - o.x) * dx + (p.z - o.z) * dz + PAVING[kind] * PAVING_SHIFT, (p.z - o.z) * dx - (p.x - o.x) * dz];
}

/** What a block's pavements are laid with: pale tiles by the towers and along the corniches, else blocks, red or grey */
function pavingOf({ id, kind, poly }) {
  const quarter = districtOf(poly[0].x, poly[0].z).kind;
  if (kind === 'median') return id % 3 ? 'red' : 'grey';
  if (kind === 'park' || quarter === 'towers' || quarter === 'waterfront') return 'tiles';
  return ['red', 'red', 'basket', 'grey', 'red'][id % 5];
}

/** Kerbs and paving of every raised block, and the decks of the piers */
function* buildBlocks(surfaces, { curb, sidewalk, jetty }) {
  yield* inSlices(BLOCKS, 10, (b) => {
    if (b.kind === 'pier') return;
    const n = b.poly.length;
    // A block that went round a yard or a dead end was cut in two: no kerb where such halves meet, nor along a beach
    const joins = new Set(), sands = new Set();
    b.poly.forEach((p, i) => {
      const q = b.poly[(i + 1) % n];
      const l = Math.hypot(q.x - p.x, q.z - p.z);
      const outX = (q.z - p.z) / l, outZ = (p.x - q.x) / l;
      if (l > 0.5 && blockAt((p.x + q.x) / 2 + outX * 0.15, (p.z + q.z) / 2 + outZ * 0.15)) joins.add(i);
      else if (beachAt((p.x + q.x) / 2 - outX, (p.z + q.z) / 2 - outZ, 1) && !onGround(p.x + outX * 2, p.z + outZ * 2)) sands.add(i);
    });
    surfaces.sweep(curb, b.poly, true, [[0, -0.02], [0, SIDEWALK_HEIGHT]], { skip: (i) => joins.has(i) || sands.has(i) });
    surfaces.flat(curb, { outer: b.poly, holes: b.paving }, SIDEWALK_HEIGHT);
    const laid = laidAlong(b.poly, pavingOf(b));
    for (const outer of b.paving) surfaces.flat(sidewalk, { outer }, SIDEWALK_HEIGHT, { uv: laid });
    // The kerb's top goes all the way round: where halves meet, the paving covers it
    for (const i of joins) {
      const p = b.poly[i], q = b.poly[(i + 1) % n];
      const l = Math.hypot(q.x - p.x, q.z - p.z), inX = ((p.z - q.z) / l) * KERB_TOP, inZ = ((q.x - p.x) / l) * KERB_TOP;
      const strip = [p, q, { x: q.x + inX, z: q.z + inZ }, { x: p.x + inX, z: p.z + inZ }];
      surfaces.flat(sidewalk, { outer: strip }, SIDEWALK_HEIGHT + 0.006, { uv: laid });
    }
  });

  for (const { poly, area } of piers) {
    // Narrow ones are timber jetties
    const perimeter = poly.reduce((sum, p, i) => {
      const q = poly[(i + 1) % poly.length];
      return sum + Math.hypot(q.x - p.x, q.z - p.z);
    }, 0);
    if ((2 * area) / perimeter >= 5) {
      surfaces.flat(sidewalk, { outer: poly }, SIDEWALK_HEIGHT, { uv: laidAlong(poly, 'tiles') });
      continue;
    }
    const { dx, dz } = longestDirection(poly);
    const o = poly[0];
    surfaces.flat(jetty, { outer: poly }, SIDEWALK_HEIGHT, {
      uv: (p) => [(p.x - o.x) * dx + (p.z - o.z) * dz, (p.z - o.z) * dx - (p.x - o.x) * dz]
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Parking lots
// ---------------------------------------------------------------------------------------------------------------------
const BAY = { width: 2.5, depth: 5, aisle: 6, line: 0.1 };

/** Paints rows of bays, back to back between aisles, along the longest side of a parking lot, wherever whole bays fit */
function paintBays(roadPaint, lot, y) {
  const { dx, dz } = longestDirection(lot);
  const at = (u, v) => ({ x: u * dx - v * dz, z: u * dz + v * dx });
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of lot) {
    const u = p.x * dx + p.z * dz, v = p.z * dx - p.x * dz;
    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
  }
  const inside = (u, v) => {
    const p = at(u, v);
    return pointInPolygon(lot, p.x, p.z);
  };
  const { width, depth, aisle, line } = BAY;
  const bays = Math.floor((maxU - minU) / width);
  const u0 = (minU + maxU - bays * width) / 2;
  for (let v = minV + 0.3, back = false; v + depth <= maxV; v += back ? depth : depth + aisle, back = !back) {
    // the lines between the bays: one strip as wide as the bays are deep, dashed once per bay
    let from = -1;
    for (let k = 0; k <= bays; k++) {
      const u = u0 + k * width;
      const fits = k < bays && [v, v + depth / 2, v + depth].every((w) => inside(u, w) && inside(u + width, w));
      if (fits && from < 0) from = k;
      if (fits || from < 0) continue;
      if (k - from > 1) {
        const a = at(u0 + from * width - line, v + depth / 2), b = at(u + line, v + depth / 2);
        // a dash lies in the middle of its period
        roadPaint.strip3D(a.x, y, a.z, b.x, y, b.z, depth, PAINT, width, line / width, width / 2 - line);
      }
      from = -1;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Everything together
// ---------------------------------------------------------------------------------------------------------------------
/** The open water, in cells that grow with the distance from the city: a single huge quad would interpolate the
 * waves' coordinates too coarsely where the player is */
function buildSea(scene) {
  const lines = (lo, hi) => {
    const out = [0];
    for (let at = 0, size = 1500; at < hi; size *= 1.5) out.push((at = Math.min(hi, at + size)));
    for (let at = 0, size = 1500; at > lo; size *= 1.5) out.unshift((at = Math.max(lo, at - size)));
    return out;
  };
  const xs = lines(SEA.minX, SEA.maxX), zs = lines(SEA.minZ, SEA.maxZ);
  const geometry = new THREE.PlaneGeometry(1, 1, xs.length - 1, zs.length - 1).rotateX(-Math.PI / 2);
  zs.forEach((z, j) => xs.forEach((x, i) => geometry.attributes.position.setXYZ(j * xs.length + i, x, 0, z)));
  const sea = new THREE.Mesh(geometry, createWaterMaterial(scene.environment));
  sea.name = 'Sea';
  sea.position.y = WATER_LEVEL;
  sea.renderOrder = 1; // after the land, which hides most of it
  scene.add(sea);
  return sea;
}

// The same for the ground of every area
let _materials = null;
function groundMaterials() {
  if (_materials) return _materials;
  const pitch = new THREE.MeshStandardNodeMaterial({ color: 0x5c7f58, roughness: 0.92 });
  pitch.aoNode = float(OPEN_SKY);
  return (_materials = {
    asphalt: createRoadSurfaceMaterial(), sidewalk: createSidewalkMaterial(), curb: createCurbMaterial(), soil: createSoilMaterial(),
    lawn: createParkLawnMaterial(), pitch, quay: createQuayMaterial(), rock: createRockMaterial(), jetty: createJettyMaterial()
  });
}

/**
 * Builds the ground of the present area and adds it to the scene. Returns { group, sidewalks, footprints, colliders,
 * roadPaint }: the raised blocks, which bound the roads; nothing else on the ground to keep clear of; the parapets,
 * walls and piers of the bridges; and the collector road-paint.js adds the lane markings to, holding those of the parking lots.
 */
const buildCityGrid = (scene) => finish(layCityGrid(scene));

/** The same in slices (js/slices.js) */
function* layCityGrid(scene) {
  const group = new THREE.Group();
  group.name = 'CityGrid';
  const { asphalt, sidewalk, curb, soil, lawn, pitch, quay, rock, jetty } = groundMaterials();
  // From the top down: what a chunk draws first hides the rest
  const surfaces = createSurfaceChunks([quay, rock, soil, lawn, pitch, jetty, sidewalk, curb, asphalt]);

  for (const polygon of ground) {
    surfaces.flat(asphalt, polygon, 0);
    yield;
  }
  const colliders = yield* buildShore(surfaces, { quay, rock });
  colliders.push(...yield* layFlyovers(surfaces, { asphalt, concrete: quay }));
  yield* buildBlocks(surfaces, { curb, sidewalk, jetty });

  // What lies on the paving, [material, metres above it, uv or the kind of paving]: above by enough not to flicker from afar, by less than
  // the shadows under people and cars (2 cm), and each a little higher than the last, as neighbours may overlap by a
  // decimetre. The sidewalk's own paving goes on under the 'paved' ones: nothing to add.
  const cover = {
    dirt: [soil, 0.008, [0, 0]],
    cemetery: [soil, 0.009, [0.45, 0]],
    sand: [soil, 0.009, [1, 0]],
    plaza: [sidewalk, 0.01, 'tiles'],
    parking: [asphalt, 0.01],
    service: [asphalt, 0.011],
    grass: [lawn, 0.013],
    pitch: [pitch, 0.013]
  };
  const roadPaint = createRoadPaintChunkBuilder('RoadMarkings');
  yield* inSlices(GROUNDS, 60, ({ kind, poly }) => {
    if (!cover[kind]) return;
    const [material, above, uvs] = cover[kind];
    const uv = typeof uvs === 'string' ? laidAlong(poly, uvs) : uvs;
    surfaces.flat(material, { outer: poly }, SIDEWALK_HEIGHT + above, { uv });
    if (kind === 'parking') paintBays(roadPaint, poly, SIDEWALK_HEIGHT + above + 0.01);
  });

  yield* surfaces.build(group, 'Ground');
  for (const mesh of group.children) {
    if (mesh.material === quay) mesh.castShadow = true;
    mesh.userData.zone = AREA; // (see scene-culling.js)
  }
  scene.add(group);

  const sidewalks = BLOCKS.map((block) => ({
    minX: block.minX, maxX: block.maxX, minZ: block.minZ, maxZ: block.maxZ, polygon: block.poly, curb: true, block
  }));
  return { group, sidewalks, footprints: [], colliders, roadPaint };
}

/** Height of the ground at (x, z) in a full-detail zone: a block's paving, the roadway or the water */
function getStreetGroundHeight(x, z) {
  if (blockAt(x, z)) return SIDEWALK_HEIGHT;
  return onGround(x, z) ? 0 : WATER_LEVEL;
}

export { buildSea, buildCityGrid, layCityGrid, getStreetGroundHeight, shoreline };
