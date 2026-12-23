import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, color, uv, positionWorld, positionView, normalView, abs, dot, floor, fract, fwidth, length,
  min, mix, mod, sin, smoothstep
} from 'three/tsl';
import {
  SIDEWALK_HEIGHT,
  WATER_LEVEL,
  ZONE,
  LAND,
  DECKS,
  GROUND,
  BLOCKS,
  GROUNDS,
  onGround,
  blockAt
} from './city-config.js';
import {
  createCurbMaterial,
  createParkLawnMaterial,
  createParkPavingMaterial,
  createRoadSurfaceMaterial,
  createSidewalkMaterial,
  createWaterMaterial
} from './tsl-materials.js';
import { createRoadPaintChunkBuilder } from './road-paint.js';
import { createSurfaceChunks } from './batching.js';
import { distToSegment, offsetOutline, pointInPolygon, polygonArea, polygonBounds } from './polygon.js';

// The ground of Central Manama, from the outlines in city-config.js: the sea, the asphalt all roads share, the quays and
// bridges along the water, the raised blocks with their kerbs and what lies on them. Buildings, trees, street furniture
// and lane markings are built elsewhere; the land beyond the full-detail zone is in country.js.

const SEABED = WATER_LEVEL - 1.2; // how far down walls and piles are built
const SEA = { minX: -60000, maxX: 60000, minZ: -45000, maxZ: 107000 }; // the country and 30 km around it

// Profiles along the water's edge, [metres outward, height] from the outer foot over the top to the inner one (see
// createSurfaceChunks). The copings also cover the few decimetres by which the outlines of the ground and of the blocks
// and piers on it differ.
const COPING = SIDEWALK_HEIGHT + 0.12;
const QUAY = [[0.6, SEABED], [0.4, COPING], [-0.4, COPING], [-0.4, -0.02]];
const QUAY_CAP = [[0.6, SEABED], [0.4, COPING], [-0.4, COPING], [-0.4, SEABED]];
const PIER_BOTTOM = -0.55;
const PIER_EDGE = [[-0.5, PIER_BOTTOM], [0.1, PIER_BOTTOM], [0.1, COPING], [-0.5, COPING], [-0.5, 0]];
const PIER_CAP = PIER_EDGE.slice(1, 4).concat([[-0.5, PIER_BOTTOM]]);
const DECK_BOTTOM = -0.9;
const PARAPET = { outer: 0.2, inner: -0.15, height: 0.9 };
const PARAPET_EDGE = [[-0.5, DECK_BOTTOM], [PARAPET.outer, DECK_BOTTOM], [PARAPET.outer, PARAPET.height],
  [PARAPET.inner, PARAPET.height], [PARAPET.inner, -0.02]];
const PARAPET_CAP = [[PARAPET.outer, -0.02], ...PARAPET_EDGE.slice(2)];

const PAINT = new THREE.Color(0xe6e2d6);

// ---------------------------------------------------------------------------------------------------------------------
// Materials of the ground's own
// ---------------------------------------------------------------------------------------------------------------------

const OPEN_SKY = 0.86; // the share of the sky the ground sees, as for the streets and sidewalks (tsl-materials.js)

// Smooth value noise, 0 .. 1; its lattice wraps every 512 cells, so that sin keeps its precision far from the origin
const latticeHash = (cell) => fract(sin(dot(mod(cell, 512.0), vec2(12.9898, 78.233))).mul(43758.5453));
const groundNoise = Fn(([p]) => {
  const q = vec2(p).toVar();
  const i = floor(q).toVar();
  const f = fract(q).toVar();
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0))).toVar();
  return mix(
    mix(latticeHash(i), latticeHash(i.add(vec2(1.0, 0.0))), u.x),
    mix(latticeHash(i.add(vec2(0.0, 1.0))), latticeHash(i.add(vec2(1.0, 1.0))), u.x),
    u.y
  );
}).setLayout({ name: 'groundNoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });
// The noise with `frequency` cells a metre at the world's xz, its lattice turned by `angle`: every layer another way, so
// that no axis shows
const layer = (frequency, angle) => {
  const c = Math.cos(angle) * frequency, s = Math.sin(angle) * frequency;
  const { x, z } = positionWorld;
  return groundNoise(vec2(x.mul(c).sub(z.mul(s)), x.mul(s).add(z.mul(c))).add(angle * 37.0));
};

/**
 * Compacted sandy ground, as on vacant lots, yards and cemeteries: warm beige in drifts tens of metres across, blotches
 * and grit, darker where it is dirty and paler and smoother where cars keep crossing it. uv.x: 0 (grey-beige dirt with
 * dust and gravel) .. 1 (clean pale sand).
 */
function createSoilMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.95 });
  const pixel = length(fwidth(positionWorld.xz));
  const grit = layer(4.7, 0.6);
  const gravel = layer(29.0, 2.2).mul(0.55).add(layer(71.0, 1.1).mul(0.45));
  // Each layer fades out before its cells shrink below a pixel
  const gritShows = smoothstep(0.14, 0.04, pixel);
  const gravelShows = smoothstep(0.026, 0.008, pixel);
  // Where cars cross: winding bands along the level lines of a slow noise
  const crossed = smoothstep(0.075, 0.02, abs(layer(0.031, 1.2).sub(0.5)));
  const pale = uv().x;

  mat.colorNode = Fn(() => {
    const drift = layer(0.017, 0.5);
    const patch = layer(0.13, 1.9);
    const blotch = layer(0.83, 2.7);
    const tone = smoothstep(0.15, 0.85, drift.mul(0.45).add(patch.mul(0.3)).add(blotch.mul(0.25)));
    const dirt = mix(color(0x99876c), color(0xc6b394), tone); // meets the sand of country.js at the zone's border
    const sand = mix(color(0xb9a27d), color(0xd9c8a5), tone);
    const dirty = smoothstep(0.5, 0.8, patch.mul(0.55).add(blotch.mul(0.45))).mul(float(1.0).sub(pale.mul(0.7))).mul(0.2);
    const base = mix(dirt, sand, pale).mul(float(1.0).sub(dirty)).mul(crossed.mul(0.1).add(1.0));
    const smooth = float(1.0).sub(crossed.mul(0.6)).mul(float(1.0).sub(pale.mul(0.5)));
    const mottled = grit.sub(0.5).mul(0.3).mul(gritShows);
    const stones = gravel.sub(0.5).mul(0.55).mul(gravelShows);
    return base.mul(mottled.add(stones).mul(smooth).add(1.0));
  })();

  // The grit's relief, from its screen-space derivatives (Mikkelsen's surface gradient)
  mat.normalNode = Fn(() => {
    const height = grit.mul(0.011).mul(gritShows).add(gravel.mul(0.003).mul(gravelShows))
      .mul(float(1.0).sub(crossed.mul(0.5))).toVar();
    const dx = positionView.dFdx();
    const dy = positionView.dFdy();
    const r1 = dy.cross(normalView);
    const r2 = normalView.cross(dx);
    const det = dx.dot(r1);
    const gradient = det.sign().mul(height.dFdx().mul(r1).add(height.dFdy().mul(r2)));
    return det.abs().mul(normalView).sub(gradient).normalize();
  })();
  mat.aoNode = float(OPEN_SKY);
  return mat;
}

/** Cast concrete of quays, bridges and piles, stained dark along the waterline */
function createQuayMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0, roughness: 0.88 });
  mat.colorNode = Fn(() => {
    const concrete = mix(color(0x8f887b), color(0xb3aa9a), layer(0.21, 0.9).mul(0.6).add(layer(1.7, 2.1).mul(0.4)));
    const tide = smoothstep(WATER_LEVEL + 0.95, WATER_LEVEL + 0.35, positionWorld.y.add(layer(0.6, 1.4).mul(0.3)));
    return mix(concrete, color(0x3d4034), tide.mul(0.85));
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
    const board = latticeHash(vec2(plank, floor(uv().y.div(2.7).add(latticeHash(vec2(plank, 3.0))))));
    const wood = mix(color(0x7d6a52), color(0xa8957a), board).mul(layer(2.3, 0.7).mul(0.2).add(0.9));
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
// Holes of a square metre or two are slips between the outlines of a bridge and the land, in the middle of the road
const ground = GROUND.map((p) => ({ outer: p.outer, holes: p.holes.filter((h) => Math.abs(polygonArea(h)) > 5) }));
const lands = LAND.map(withBounds);
const decks = DECKS.map(withBounds);
const besideLand = (x, z, r) => lands.some((p) => inBounds(p.bounds, x, z, r) &&
  [p.outer, ...p.holes].some((ring) => besideRing(ring, x, z, r)));
// A pier too small to be part of GROUND would hang in the air (nobody can get to it either)
const piers = BLOCKS.filter((b) => b.kind === 'pier' && onGround(b.poly[0].x, b.poly[0].z, -1));

/** Does the edge from a to b run along the border of the zone, where country.js carries on? */
const onZoneBorder = (a, b) => [['x', ZONE.minX], ['x', ZONE.maxX], ['z', ZONE.minZ], ['z', ZONE.maxZ]]
  .some(([axis, at]) => Math.abs(a[axis] - at) < 0.05 && Math.abs(b[axis] - at) < 0.05);

/**
 * Outline `ring` as stretches of one kind, [{ kind, pts, closed }]: kindAt(x, z, outX, outZ) tells the kind at a point of
 * it, looked up every few metres, null for what is left out (like all edges along the zone's border).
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

/** The edge of GROUND along the water, as stretches of kind 'land', 'deck' (the sides of the bridges) and 'pier' */
function shoreline() {
  const kindAt = (x, z) => {
    const onDeck = decks.some((d) => inBounds(d.bounds, x, z, 0.6) && besideRing(d.outer, x, z, 0.6));
    if (onDeck && !besideLand(x, z, 0.6)) return 'deck';
    if (piers.some((p) => inBounds(p, x, z, 1) && besideRing(p.poly, x, z, 1)) && !besideLand(x, z, 0.4)) return 'pier';
    return 'land';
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
function buildShore(surfaces, quay) {
  const colliders = [];
  const pile = (x, z, r, top) => {
    const square = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([dx, dz]) => ({ x: x + dx, z: z + dz }));
    surfaces.sweep(quay, square, true, [[0, SEABED], [0, top]]);
  };

  for (const { kind, pts, closed } of shoreline()) {
    if (kind === 'land') {
      surfaces.sweep(quay, pts, closed, QUAY, { cap: QUAY_CAP });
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
  }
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

/** Kerbs and paving of every raised block, and the decks of the piers */
function buildBlocks(surfaces, { curb, sidewalk, jetty }) {
  for (const b of BLOCKS) {
    if (b.kind === 'pier') continue;
    const n = b.poly.length;
    // A block that went round a yard or a dead end was cut in two: no kerb where such halves meet
    const joins = new Set();
    b.poly.forEach((p, i) => {
      const q = b.poly[(i + 1) % n];
      const l = Math.hypot(q.x - p.x, q.z - p.z);
      const outX = (q.z - p.z) / l, outZ = (p.x - q.x) / l;
      if (l > 0.5 && blockAt((p.x + q.x) / 2 + outX * 0.15, (p.z + q.z) / 2 + outZ * 0.15)) joins.add(i);
    });
    const joined = (x, z) => [...joins].some((i) => {
      const p = b.poly[i], q = b.poly[(i + 1) % n];
      return distToSegment(x, z, p.x, p.z, q.x, q.z) < 0.3;
    });
    surfaces.sweep(curb, b.poly, true, [[0, -0.02], [0, SIDEWALK_HEIGHT]], { skip: (i) => joins.has(i) });
    const edging = joins.size ? (x, z) => (joined(x, z) ? sidewalk : curb) : curb;
    surfaces.flat(edging, { outer: b.poly, holes: b.paving }, SIDEWALK_HEIGHT);
    for (const outer of b.paving) surfaces.flat(sidewalk, { outer }, SIDEWALK_HEIGHT);
  }

  for (const { poly, area } of piers) {
    // Narrow ones are timber jetties
    const perimeter = poly.reduce((sum, p, i) => {
      const q = poly[(i + 1) % poly.length];
      return sum + Math.hypot(q.x - p.x, q.z - p.z);
    }, 0);
    if ((2 * area) / perimeter >= 5) {
      surfaces.flat(sidewalk, { outer: poly }, SIDEWALK_HEIGHT);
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
function buildSea() {
  const lines = (lo, hi) => {
    const out = [0];
    for (let at = 0, size = 1500; at < hi; size *= 1.5) out.push((at = Math.min(hi, at + size)));
    for (let at = 0, size = 1500; at > lo; size *= 1.5) out.unshift((at = Math.max(lo, at - size)));
    return out;
  };
  const xs = lines(SEA.minX, SEA.maxX), zs = lines(SEA.minZ, SEA.maxZ);
  const geometry = new THREE.PlaneGeometry(1, 1, xs.length - 1, zs.length - 1).rotateX(-Math.PI / 2);
  zs.forEach((z, j) => xs.forEach((x, i) => geometry.attributes.position.setXYZ(j * xs.length + i, x, 0, z)));
  const sea = new THREE.Mesh(geometry, createWaterMaterial());
  sea.name = 'Sea';
  sea.position.y = WATER_LEVEL;
  sea.renderOrder = 1; // after the land, which hides most of it
  return sea;
}

/**
 * Builds the ground and adds it to the scene. Returns { group, sidewalks, footprints, colliders, roadPaint }: the raised
 * blocks, which bound the roads; nothing else on the ground to keep clear of; the bridges' parapets; and the collector
 * road-paint.js adds the lane markings to, holding those of the parking lots.
 */
function buildCityGrid(scene) {
  const group = new THREE.Group();
  group.name = 'CityGrid';
  group.add(buildSea());

  const asphalt = createRoadSurfaceMaterial();
  const sidewalk = createSidewalkMaterial();
  const curb = createCurbMaterial();
  const soil = createSoilMaterial();
  const lawn = createParkLawnMaterial();
  const plaza = createParkPavingMaterial();
  const pitch = new THREE.MeshStandardNodeMaterial({ color: 0x47805a, roughness: 0.9 });
  pitch.aoNode = float(OPEN_SKY);
  const quay = createQuayMaterial();
  const jetty = createJettyMaterial();
  // From the top down: what a chunk draws first hides the rest
  const surfaces = createSurfaceChunks([quay, soil, lawn, plaza, pitch, jetty, sidewalk, curb, asphalt]);

  for (const polygon of ground) surfaces.flat(asphalt, polygon, 0);
  const colliders = buildShore(surfaces, quay);
  buildBlocks(surfaces, { curb, sidewalk, jetty });

  // What lies on the paving, [material, metres above it, uv]: above by enough not to flicker from afar, by less than
  // the shadows under people and cars (2 cm), and each a little higher than the last, as neighbours may overlap by a
  // decimetre. The sidewalk's own paving goes on under the 'paved' ones: nothing to add.
  const cover = {
    dirt: [soil, 0.008, [0, 0]],
    cemetery: [soil, 0.009, [0.45, 0]],
    sand: [soil, 0.009, [1, 0]],
    plaza: [plaza, 0.01, [1, 0]],
    parking: [asphalt, 0.01],
    service: [asphalt, 0.011],
    grass: [lawn, 0.013],
    pitch: [pitch, 0.013]
  };
  const roadPaint = createRoadPaintChunkBuilder('RoadMarkings');
  for (const { kind, poly } of GROUNDS) {
    if (!cover[kind]) continue;
    const [material, above, uvs] = cover[kind];
    surfaces.flat(material, { outer: poly }, SIDEWALK_HEIGHT + above, { uv: uvs });
    if (kind === 'parking') paintBays(roadPaint, poly, SIDEWALK_HEIGHT + above + 0.01);
  }

  surfaces.build(group, 'Ground');
  for (const mesh of group.children) if (mesh.material === quay) mesh.castShadow = true;
  scene.add(group);

  const sidewalks = BLOCKS.map((block) => ({
    minX: block.minX, maxX: block.maxX, minZ: block.minZ, maxZ: block.maxZ, polygon: block.poly, curb: true, block
  }));
  return { group, sidewalks, footprints: [], colliders, roadPaint };
}

/** Height of the ground at (x, z) in the full-detail zone: a block's paving, the roadway or the water */
function getStreetGroundHeight(x, z) {
  if (blockAt(x, z)) return SIDEWALK_HEIGHT;
  return onGround(x, z) ? 0 : WATER_LEVEL;
}

export { buildCityGrid, getStreetGroundHeight };
