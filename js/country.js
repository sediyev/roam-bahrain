import * as THREE from 'three/webgpu';
import {
  Fn,
  float,
  vec2,
  vec3,
  attribute,
  texture,
  varying,
  vertexStage,
  positionWorld,
  positionGeometry,
  normalGeometry,
  normalLocal,
  cameraPosition,
  sin,
  cos,
  abs,
  floor,
  fract,
  max,
  min,
  mix,
  step,
  smoothstep,
  dot,
  length,
  fwidth,
  select,
  If,
  normalize,
  normalWorldGeometry,
  normalViewGeometry,
  cameraViewMatrix
} from 'three/tsl';
import { cityUniforms, filteredPulse, tableNoise, tableNoiseFiltered } from './tsl-materials.js';
import { raisedHeight } from './terrain.js';
import { AREAS, FAR_BOXES } from './areas-geodata.js';
import { COUNTRY } from './country-geodata.js';
import { STYLE as LOOK } from './building-styles.js';
import { AREA, ZONES, WATER_LEVEL, groundKindAt, nearestZone, onZoneBorder, rasterize, toPolygon, zoneAt, zoneDistance } from './city-config.js';
import { thrift } from './thrift.js';
import { CELL, COLS, ROWS, X0, Z0, bendsAlong, cutToLattice, isRaised, mayRise, nodeAt, terrainHeight, terrainSlope, toneAt } from './relief.js';
import { polygonArea, distToSegment } from './polygon.js';

// The rest of Bahrain in low detail, around the full-detail zones: land with sloping shores, the main roads and every
// building as a turned box. All of it is static, cut into chunks that the view frustum culls; each chunk of buildings
// or roads carries the distance beyond which it is not drawn (userData.cullDistance, see scene-culling.js). A zone that is
// not loaded, or far from the camera, is drawn in the same way: the groups 'ZoneFromAfar' stand in for its ground and
// buildings then, made from what js/areas-geodata.js knows of all of them.
//
// THE HILLS. All of this is laid out flat and lifted when it is drawn (js/terrain.js), so its triangles have to end where
// the ground bends. Where it does not, the land is made of a few large ones. In the hilly tiles it consists of three layers:
//   - 'CountryHills', as few triangles as keep within HILLS.error of the ground, and a little lower than that, so
//     that they never cover a road;
//   - 'CountryGround', a square of the lattice itself that goes with the camera and lies exactly on the ground, as the
//     roads and the detailed areas next to it do. It hides the first one as far as the difference can be seen;
//   - the lattice's cells that a shore or the border of a detailed area crosses, cut to it, with the rest of the land.

const LAND_Y = -0.03; // the zones' own ground is at 0 and overlaps the land here by 1.5 m
const SHORE_FOOT_Y = -3; // under water
const SHORE_RUN = 5; // m from the land's edge to the foot of its shore
const ROAD_Y = -0.006; // the widest roads; the others up to 1 cm lower
const ROAD_BENDS = 0.07; // m the roads may leave the ground between two points in the hills...
const ROAD_LIFT = 0.12; // ...where they lie that much higher, but for the last metres before a zone
const NEAR = 400; // up to here from a zone the buildings cast shadows into it, and its own fall on the ground here
const DETAIL_CUT = 1500; // m from a zone where the data's land polygons change from fine to coarse

// Buildings by apparent size, sqrt(height x longer side): how far they are drawn, and how big their chunks are.
// Most are villas of 6 to 8 m, a pixel and a half tall 5 km away and mostly lost in the haze there; of a tower 15 km away
// the haze leaves a hundredth. The ground takes over the colour and the night lights of those not drawn
// (createLandMaterial).
const SIZE_CLASSES = [
  { upTo: 14, cullDistance: 5500, chunk: 2000 },
  { upTo: 30, cullDistance: 9500, chunk: 3000 },
  { upTo: Infinity, cullDistance: 15000, chunk: 6000 }
];
const LAND_TILE = 32 * CELL; // (a power of two, for the hills)
// error, below: m, as above; around: cells from the camera to the end of the exact ground; chunk: tiles in a row of a mesh;
// cull: m beyond which nothing is seen of them in the haze
const HILLS = { error: 0.8, below: 0.95, around: 24, chunk: 8, cull: 30000 };
const NEAR_CHUNK = 500;
const ROAD_CHUNK = 3000;
const ROAD_CULL = { main: 9500, minor: 5000 }; // rank up to 3 (secondary) and the others

// ---------------------------------------------------------------------------------------------------------------------
// The buildings' boxes, tidied up
// ---------------------------------------------------------------------------------------------------------------------
const BOXES = (() => {
  const { x, z, w, d, turn, h } = COUNTRY;
  for (let i = 0; i < x.length; i++) {
    // The sources overlap here and there (a tower and its parts, a house mapped twice): whole-metre heights would put
    // their roofs in one plane, where they flicker
    h[i] += (((i * 0.618034) % 1) - 0.5) * 0.4;

    // A building whose middle lies outside a zone may still reach into it, over its streets: cut that end off
    if (zoneDistance(x[i], z[i]) > 400) continue;
    const zone = nearestZone(x[i], z[i]);
    const c = Math.cos(turn[i]), s = Math.sin(turn[i]);
    const ex = (c * w[i] + s * d[i]) / 2, ez = (s * w[i] + c * d[i]) / 2;
    if (x[i] + ex <= zone.minX || x[i] - ex >= zone.maxX || z[i] + ez <= zone.minZ || z[i] - ez >= zone.maxZ) continue;
    const outX = Math.max(zone.minX - x[i], x[i] - zone.maxX), outZ = Math.max(zone.minZ - z[i], z[i] - zone.maxZ);
    const nx = outX >= outZ ? Math.sign(x[i] - zone.minX) : 0, nz = outX >= outZ ? 0 : Math.sign(z[i] - zone.minZ);
    const inside = nx ? ex - outX : ez - outZ;
    // along whichever of its sides loses the smaller part of it
    const alongW = c * nx + s * nz, alongD = c * nz - s * nx;
    if (Math.abs(alongW) * w[i] >= Math.abs(alongD) * d[i]) {
      const cut = inside / Math.abs(alongW) + 0.05, shift = Math.sign(alongW) * cut / 2;
      w[i] -= cut; x[i] += c * shift; z[i] += s * shift;
    } else {
      const cut = inside / Math.abs(alongD) + 0.05, shift = Math.sign(alongD) * cut / 2;
      d[i] -= cut; x[i] -= s * shift; z[i] += c * shift;
    }
  }
  return { x, z, w, d, turn, h, count: x.length };
})();

// The boxes of each zone, { x, z, w, d, turn, h, look, count }, views into FAR_BOXES. The heights of these, too, are set
// a little apart
const ZONE_BOXES = (() => {
  FAR_BOXES.h.forEach((_, i, h) => { h[i] += (((i * 0.618034) % 1) - 0.5) * 0.4; });
  let first = 0;
  return new Map(ZONES.map((zone) => {
    const { count } = AREAS.far[zone.id], end = first + count, part = (key) => FAR_BOXES[key].subarray(first, end);
    const boxes = { count, ...Object.fromEntries(['x', 'z', 'w', 'd', 'turn', 'h', 'look'].map((key) => [key, part(key)])) };
    first = end;
    return [zone, boxes];
  }));
})();

// ---------------------------------------------------------------------------------------------------------------------
// Lookups. One grid of 125 m cells over the whole country holds, per cell, whether its centre is land, the edges of the
// land that cross it, the road decks over water and the buildings reaching into it. Built at the first question.
// ---------------------------------------------------------------------------------------------------------------------
const GRID = { x0: -28000, z0: -12000, cell: 125, cols: 448, rows: 704 };
const colOf = (x) => Math.floor((x - GRID.x0) / GRID.cell);
const rowOf = (z) => Math.floor((z - GRID.z0) / GRID.cell);
/** Calls add(cell) for every cell of a grid that the line from a to b (widened by r) may touch */
function along({ x0, z0, cell, cols, rows }, ax, az, bx, bz, r, add) {
  const colAt = (x) => Math.floor((x - x0) / cell), rowAt = (z) => Math.floor((z - z0) / cell);
  const j0 = Math.max(0, rowAt(Math.min(az, bz) - r)), j1 = Math.min(rows - 1, rowAt(Math.max(az, bz) + r));
  for (let j = j0; j <= j1; j++) {
    let t0 = 0, t1 = 1;
    if (Math.abs(bz - az) > 1e-6) {
      const p = (z0 + j * cell - r - az) / (bz - az), q = (z0 + (j + 1) * cell + r - az) / (bz - az);
      t0 = Math.max(0, Math.min(p, q));
      t1 = Math.min(1, Math.max(p, q));
      if (t0 > t1) continue;
    }
    const xa = ax + (bx - ax) * t0, xb = ax + (bx - ax) * t1;
    const i1 = Math.min(cols - 1, colAt(Math.max(xa, xb) + r + 0.01));
    for (let i = Math.max(0, colAt(Math.min(xa, xb) - r - 0.01)); i <= i1; i++) add(j * cols + i);
  }
}
function cellAt(x, z) {
  const i = colOf(x), j = rowOf(z);
  return i < 0 || j < 0 || i >= GRID.cols || j >= GRID.rows ? -1 : j * GRID.cols + i;
}
const lazy = (make) => {
  let value = null;
  return () => (value ??= make());
};

const _slope = { x: 0, z: 0 };

const LAND = COUNTRY.land.map(toPolygon);
const ringsOf = (polygon) => [polygon.outer, ...polygon.holes];

const groundIndex = lazy(() => {
  const { x0, z0, cell, cols, rows } = GRID;
  const land = rasterize(LAND, x0, z0, cols, rows, cell); // 1 where a cell's centre is on land
  const push = (map, c, ...values) => {
    const list = map.get(c);
    if (list) list.push(...values);
    else map.set(c, values);
  };
  const edges = new Map(); // cell -> [ax, az, bx, bz, ...]
  for (const polygon of LAND) {
    for (const ring of ringsOf(polygon)) {
      for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
        const a = ring[l], b = ring[k];
        along(GRID, a.x, a.z, b.x, b.z, 0, (c) => push(edges, c, a.x, a.z, b.x, b.z));
      }
    }
  }
  const index = { land, edges, decks: new Map(), overWater: new Set() };

  // Causeways and bridges: road segments (road x 4096 + segment) with water under them
  COUNTRY.roads.forEach(([, width, line], road) => {
    for (let k = 0; k + 3 < line.length; k += 2) {
      const ax = line[k], az = line[k + 1], bx = line[k + 2], bz = line[k + 3];
      const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / 25);
      let wet = false;
      for (let s = 0; s <= steps && !wet; s++) wet = !landAt(index, ax + (bx - ax) * s / steps, az + (bz - az) * s / steps);
      if (!wet) continue;
      index.overWater.add(road * 4096 + k / 2);
      along(GRID, ax, az, bx, bz, width / 2, (c) => push(index.decks, c, ax, az, bx, bz, width / 2));
    }
  });
  return index;
});

// The land's edges crossed on the way from the cell's centre, whose side is known, to the point
function landAt({ land, edges }, x, z) {
  const c = cellAt(x, z);
  if (c < 0) return false;
  let inside = land[c] === 1;
  const list = edges.get(c);
  if (!list) return inside;
  const cx = GRID.x0 + (c % GRID.cols + 0.5) * GRID.cell, cz = GRID.z0 + (Math.floor(c / GRID.cols) + 0.5) * GRID.cell;
  const dx = x - cx, dz = z - cz;
  for (let k = 0; k < list.length; k += 4) {
    const ax = list[k], az = list[k + 1], bx = list[k + 2], bz = list[k + 3];
    if (((ax - cx) * dz - (az - cz) * dx > 0) === ((bx - cx) * dz - (bz - cz) * dx > 0)) continue;
    const ex = bx - ax, ez = bz - az;
    if (((cx - ax) * ez - (cz - az) * ex > 0) !== ((x - ax) * ez - (z - az) * ex > 0)) inside = !inside;
  }
  return inside;
}

/** Height of the ground at (x, z) outside the zones: 0 on land and on the roads over water, WATER_LEVEL on the sea */
function countryGroundAt(x, z) {
  const index = groundIndex();
  if (landAt(index, x, z)) return 0;
  const decks = index.decks.get(cellAt(x, z));
  if (decks) {
    for (let k = 0; k < decks.length; k += 5) {
      if (distToSegment(x, z, decks[k], decks[k + 1], decks[k + 2], decks[k + 3]) <= decks[k + 4]) return 0;
    }
  }
  return WATER_LEVEL;
}

// All boxes, those of the zones after the country's
const boxOf = (i) => (i < BOXES.count ? [BOXES, i] : [FAR_BOXES, i - BOXES.count]);
// Buildings by cell: those of cell c are ids[start[c]] to ids[start[c + 1] - 1]. `built`: the share of each cell that
// buildings cover, 0 to 255
const buildingIndex = lazy(() => {
  const { cols, rows, cell } = GRID;
  const count = BOXES.count + FAR_BOXES.count;
  const start = new Uint32Array(cols * rows + 1), covered = new Float32Array(cols * rows);
  const spans = new Uint16Array(count * 4);
  for (let i = 0; i < count; i++) {
    const [{ x, z, w, d, turn }, k] = boxOf(i), c = Math.cos(turn[k]), s = Math.sin(turn[k]);
    const ex = (c * w[k] + s * d[k]) / 2, ez = (s * w[k] + c * d[k]) / 2;
    const i0 = spans[i * 4] = Math.max(0, colOf(x[k] - ex)), i1 = spans[i * 4 + 1] = Math.min(cols - 1, colOf(x[k] + ex));
    const j0 = spans[i * 4 + 2] = Math.max(0, rowOf(z[k] - ez)), j1 = spans[i * 4 + 3] = Math.min(rows - 1, rowOf(z[k] + ez));
    const share = (w[k] * d[k]) / ((i1 - i0 + 1) * (j1 - j0 + 1));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) { start[j * cols + k + 1]++; covered[j * cols + k] += share; }
  }
  for (let c = 0; c < cols * rows; c++) start[c + 1] += start[c];
  const ids = new Uint32Array(start[cols * rows]), at = start.slice();
  for (let i = 0; i < count; i++) {
    for (let j = spans[i * 4 + 2]; j <= spans[i * 4 + 3]; j++) {
      for (let k = spans[i * 4]; k <= spans[i * 4 + 1]; k++) ids[at[j * cols + k]++] = i;
    }
  }
  const built = Uint8Array.from(covered, (area) => Math.min(255, Math.round((area / (cell * cell)) * 255)));
  return { start, ids, built };
});

/** Height of the roof over the ground at (x, z) as it is drawn from afar, 0 where there is no building */
function countryRoofAt(x, z) {
  const c = cellAt(x, z);
  if (c < 0) return 0;
  const { start, ids } = buildingIndex();
  let top = 0;
  for (let k = start[c]; k < start[c + 1]; k++) {
    const [boxes, i] = boxOf(ids[k]);
    const w = boxes.w[i], d = boxes.d[i], dx = x - boxes.x[i], dz = z - boxes.z[i];
    // (it is level where the ground is not)
    const roof = boxes.h[i] + terrainHeight(boxes.x[i], boxes.z[i]) - terrainHeight(x, z);
    if (roof <= top || (dx * dx + dz * dz) * 4 > w * w + d * d) continue;
    const cs = Math.cos(boxes.turn[i]), sn = Math.sin(boxes.turn[i]);
    if (Math.abs(dx * cs + dz * sn) * 2 <= w && Math.abs(dz * cs - dx * sn) * 2 <= d) top = roof;
  }
  return top;
}

// ---------------------------------------------------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------------------------------------------------
const toLinear = (c) => Math.pow(c, 2.2);
const srgb = (r, g, b) => vec3(toLinear(r), toLinear(g), toLinear(b));

// Hash on a lattice that wraps every 1024 cells, which keeps sin's argument small tens of km out
const hash = Fn(([p]) => fract(sin(dot(fract(vec2(p).mul(1 / 1024)).mul(1024), vec2(12.9898, 78.233))).mul(43758.5453)));

// 0 by day, about 0.75 at dusk, 1 at night
const nightFactor = () => smoothstep(0.7, 1.45, cityUniforms.uInteriorGlow);

// A value the same all over a face, passed on exactly: interpolated, the seed of a hash would vary in its last digits
const flat = (node, name) =>
  varying(vertexStage(node), name).setInterpolation(THREE.InterpolationSamplingType.FLAT, THREE.InterpolationSamplingMode.EITHER);

// North of the first of these z the land keeps the plain look it has round Manama, south of the second it is all desert
const DESERT = [2600, 4600];

// How the ground slopes (xy), how light it is next to the ordinary desert (z, 1 for that) and how green (w), by the nodes
// of the lattice (js/relief.js). A slope is stored as its root, so that gentle ones keep their steps; neutral at the rim
const groundMap = lazy(() => {
  const data = new Uint8Array(COLS * ROWS * 4), root = (v) => Math.round(128 + 127 * Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v))));
  for (let j = 0, k = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++, k += 4) {
      const { bright, leaves } = toneAt(i, j), east = nodeAt(i + 1, j) - nodeAt(i - 1, j), south = nodeAt(i, j + 1) - nodeAt(i, j - 1);
      data[k] = east ? root(east / (2 * CELL)) : 128;
      data[k + 1] = south ? root(south / (2 * CELL)) : 128;
      data[k + 2] = Math.min(255, Math.round(bright * 128));
      data[k + 3] = Math.round(leaves * 255);
    }
  }
  const map = new THREE.DataTexture(data, COLS, ROWS, THREE.RGBAFormat, THREE.UnsignedByteType);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 8;
  map.needsUpdate = true;
  return map;
});

/**
 * Pale sand in the tones of the zones' bare plots (city-grid.js), greyer and trodden between the houses, down to the wet
 * foot of the shores. From where the villas are no longer drawn, built-up land takes the tone of their roofs. Its street
 * lights and windows glow at night.
 * In the south it is the limestone desert: as light, dark or green as satellites see it, gravel plains and stones, dry
 * wadis, and beds of rock where it is steep. The light falls on it by the lattice's slopes, however coarse the triangles.
 */
function createLandMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  const { x0, z0, cell, cols, rows } = GRID;
  const builtTexture = new THREE.DataTexture(buildingIndex().built, cols, rows, THREE.RedFormat, THREE.UnsignedByteType);
  builtTexture.magFilter = builtTexture.minFilter = THREE.LinearFilter;
  builtTexture.needsUpdate = true;

  const wp = positionWorld;
  const built = texture(builtTexture, vec2(wp.x.sub(x0).div(cols * cell), wp.z.sub(z0).div(rows * cell))).r.toVar();
  const dist = length(wp.sub(cameraPosition)).toVar();
  const wide = tableNoise(wp.xz.mul(0.0017)).toVar(), drift = tableNoise(wp.xz.mul(0.019)).toVar();
  const patches = tableNoise(wp.xz.mul(0.13)).toVar();
  const near = smoothstep(900, 200, dist);

  const tone = smoothstep(0.2, 0.8, mix(wide.x, drift.x, near.mul(0.6).add(0.25)));
  // Bare rock and gravel flats show darker through the sand in the open desert
  const flats = smoothstep(0.55, 0.8, wide.y.mul(0.7).add(drift.y.mul(0.3))).mul(0.25);
  const sand = mix(srgb(0.665, 0.61, 0.525), srgb(0.80, 0.745, 0.65), tone).mul(float(1).sub(flats));
  const lots = mix(srgb(0.62, 0.59, 0.53), srgb(0.72, 0.685, 0.62), tone);
  const plain = mix(sand, lots, smoothstep(0.02, 0.2, built).mul(0.8)).mul(mix(float(1), patches.x.mul(0.22).add(0.89), near));

  // The desert: its colour, and in `slope` how much its surface leans towards x and z
  const map = texture(groundMap(), wp.xz.sub(vec2(X0, Z0)).div(CELL).add(0.5).div(vec2(COLS, ROWS))).toVar();
  const lean = map.xy.mul(255).sub(128).div(127), slope = lean.mul(abs(lean)).toVar();
  const gx = wp.xz.dFdx().toVar(), gy = wp.xz.dFdy().toVar(), height = raisedHeight.toVar();
  const layer = (frequency, x, z) => tableNoiseFiltered(wp.xz.mul(frequency).add(vec2(x, z)), gx.mul(frequency), gy.mul(frequency));
  const desert = Fn(() => {
    const out = vec3(plain).toVar(), wild = smoothstep(...DESERT, wp.z).toVar();
    If(wild.greaterThan(0), () => {
      const open = wild.mul(smoothstep(0.3, 0.05, built)).toVar();
      const mid = tableNoise(wp.xz.mul(0.053).add(17)).toVar(), clods = layer(0.9, 5, 3).toVar(), grit = layer(4.1, 0, 9).toVar();
      out.mulAssign(mix(float(1), map.z.mul(255 / 128), wild.sub(smoothstep(0.05, 0.3, built).mul(0.6)).max(0)));
      // Farms, golf and gardens; low bushes too small to draw one by one
      const green = smoothstep(0.55, 0.75, map.w.mul(0.75).add(mid.w.mul(0.45)).add(patches.y.mul(0.2)).add(clods.y.mul(0.1)))
        .mul(smoothstep(0.08, 0.3, map.w));
      out.assign(mix(out, mix(srgb(0.40, 0.40, 0.26), srgb(0.31, 0.35, 0.20), patches.w), green.mul(0.85)));
      // Wadis: winding beds a few metres wide, washed pale, with darker gravel along them
      const bed = abs(tableNoise(wp.xz.mul(0.0037).add(drift.xy.mul(0.09))).z.sub(0.5));
      out.mulAssign(float(1).sub(smoothstep(0.045, 0.02, bed).sub(smoothstep(0.014, 0.004, bed).mul(1.5)).mul(0.13).mul(open).mul(near)));
      // A pavement of dark stones on the flats, sand blown between them
      const fine = layer(15, 3, 1).toVar(), gravel = clods.x.sub(0.5).mul(0.2).add(grit.x.sub(0.5).mul(0.3)).add(fine.y.sub(0.5).mul(0.5)).add(layer(41, 7, 2).x.sub(0.5).mul(0.4));
      const stony = smoothstep(0.42, 0.66, mid.y.mul(0.55).add(drift.z.mul(0.45))).toVar();
      const stones = smoothstep(0.57, 0.74, grit.y).mul(stony).mul(0.14).add(smoothstep(0.6, 0.78, fine.x).mul(stony.mul(0.16).add(0.07)));
      out.mulAssign(float(1).add(gravel.mul(stony.mul(0.5).add(0.5)).sub(stones).mul(open)));
      // Beds of limestone where it is steep, weathered dark and washed pale by turns, rubble below them
      const steep = length(slope).add(mid.x.sub(0.5).mul(0.12)), rock = smoothstep(0.1, 0.22, steep).mul(wild).toVar();
      // (seen from far they are too even for real ones, and only their mean is left)
      const beds = tableNoise(vec2(height.mul(0.55).add(drift.x.mul(2.5)), dot(wp.xz, vec2(0.021, 0.017)))).toVar(), shows = smoothstep(1500, 250, dist).toVar();
      const ledge = mix(float(0.5), smoothstep(0.3, 0.75, beds.x.mul(0.6).add(clods.z.mul(0.25)).add(mid.y.mul(0.15))), shows.mul(0.85).add(0.15));
      out.assign(mix(out, mix(srgb(0.49, 0.43, 0.355), srgb(0.79, 0.725, 0.61), ledge).mul(grit.z.mul(0.4).add(0.8)), rock.mul(0.9)));
      // What is too small for the lattice: swells some twenty metres long, gullies and ledges, stones close by
      const rough = mid.zw.sub(0.5).mul(0.11).mul(open).add(drift.zw.sub(0.5).mul(0.05).mul(open))
        .add(clods.zw.sub(0.5).mul(rock.mul(0.6).add(open.mul(0.07)))).add(grit.zw.sub(0.5).mul(rock.mul(0.5).add(open.mul(stony.mul(0.07).add(0.05)))))
        .add(fine.zw.sub(0.5).mul(open.mul(0.16)));
      slope.addAssign(rough.mul(rock.mul(1.2).add(1)));
      slope.addAssign(slope.mul(beds.y.sub(0.5)).mul(rock).mul(shows)); // steps between the beds
    });
    return out;
  })().toVar();

  const undrawn = smoothstep(SIZE_CLASSES[0].cullDistance - 500, SIZE_CLASSES[0].cullDistance + 1500, dist);
  const col = mix(desert, srgb(0.78, 0.74, 0.67), undrawn.mul(min(built.mul(2), 0.8)));
  const wet = smoothstep(WATER_LEVEL + 0.9, WATER_LEVEL + 0.1, wp.y);
  mat.colorNode = mix(col, srgb(0.56, 0.52, 0.42), wet.mul(0.8));
  mat.roughnessNode = mix(float(0.95), float(0.5), wet);
  const up = normalWorldGeometry;
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(up.x.sub(slope.x.mul(up.y)), up.y, up.z.sub(slope.y.mul(up.y)))));

  // Lamps along the side streets, which have no ribbons of their own: pools of light close by, their mean farther off
  const pools = smoothstep(0.35, 1, tableNoise(wp.xz.mul(1 / 21)).z);
  const lamps = mix(pools, float(0.22), smoothstep(500, 1600, dist)).add(undrawn.mul(0.25));
  mat.emissiveNode = vec3(1, 0.68, 0.36).mul(smoothstep(0.05, 0.35, built)).mul(lamps).mul(nightFactor().mul(0.14));
  return mat;
}

/** Dusty asphalt with lane lines and, at night, the light of its lamps. road = m across from the middle, m along, half width, lanes */
function createRoadMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 });
  // Raised a little with the distance (0.15 m a km, less than a pixel): far away the depth buffer can't tell the few
  // centimetres to the land below
  const away = length(positionGeometry.sub(cameraPosition));
  mat.positionNode = positionGeometry.add(vec3(0, max(away.sub(300), 0).mul(0.00015), 0));

  const road = attribute('road', 'vec4');
  const across = road.x, along = road.y, half = road.z, lanes = road.w;
  const fwAcross = fwidth(across).toVar();
  const fwAlong = fwidth(along).toVar();
  const lane = across.add(half).sub(0.5).div(half.mul(2).sub(1)).mul(lanes).toVar(); // 0 to lanes between the edge lines
  const lineHalf = lanes.mul(0.07).div(half.mul(2));
  const isInner = step(0.5, lane).mul(step(lane, lanes.sub(0.5)));
  const dashes = filteredPulse(along.div(9), 0, 0.35, fwAlong.div(9));
  const inner = filteredPulse(lane.add(0.5), float(0.5).sub(lineHalf), float(0.5).add(lineHalf), fwidth(lane)).mul(isInner).mul(dashes);
  const edge = smoothstep(fwAcross.add(0.07), 0.07, abs(abs(across).sub(half.sub(0.5)))).mul(min(float(0.14).div(max(fwAcross, 0.001)), 1));
  const dust = tableNoise(positionWorld.xz.mul(0.045)).x;
  const verge = smoothstep(0.7, 1, abs(across).div(half)); // sand blown along the sides
  // The wide roads are resurfaced more often, the others bleached by the sun
  const bleached = mix(srgb(0.49, 0.485, 0.47), srgb(0.345, 0.345, 0.35), smoothstep(3.6, 5.1, half));
  const asphalt = mix(bleached, srgb(0.70, 0.65, 0.56), dust.mul(0.22).add(verge.mul(0.45)));
  mat.colorNode = mix(asphalt, srgb(0.86, 0.85, 0.82), max(inner, edge).mul(0.65));

  const t = fract(along.div(36)).sub(0.5);
  const pool = mix(smoothstep(0.55, 0, abs(t)).mul(0.65).add(0.35), float(0.65), smoothstep(8, 24, max(fwAlong, fwAcross)));
  mat.emissiveNode = vec3(1, 0.70, 0.40).mul(pool).mul(nightFactor().mul(0.22));
  return mat;
}

/**
 * The low bushes and stones of the open desert. Every instance has the shape of both, of which one is drawn: twigs with
 * their small leaves, spread like the fingers of a hand, or a lump. Attributes: part = 0 for the twigs, 1 for the lump, and a
 * number for each twig; instanced: scrub = (x, z, size, seed), the seed below 1 for a bush, above for a stone.
 */
function createScrubMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  const scrub = attribute('scrub', 'vec4'), part = attribute('part', 'vec2'), stone = step(1, scrub.w), seed = fract(scrub.w.mul(7.31)), pG = positionGeometry;
  const look = flat(vec3(stone, fract(scrub.w.mul(31.7)), fract(part.y.mul(7.7).add(seed))), 'vScrub');
  mat.positionNode = Fn(() => {
    const angle = seed.mul(6.283), c = cos(angle).toVar(), s = sin(angle).toVar();
    // They grow out of the ground towards the camera, and what isn't meant shrinks to nothing
    const away = length(vec2(scrub.x, scrub.y).sub(cameraPosition.xz));
    const size = scrub.z.mul(smoothstep(SCRUB.reach, SCRUB.reach * 0.8, away)).mul(step(abs(part.x.sub(stone)), 0.5)).toVar();
    const lump = sin(pG.x.mul(5).add(seed.mul(40))).mul(0.16).add(sin(pG.z.mul(6).add(seed.mul(70))).mul(0.16)).add(1);
    const long = fract(part.y.mul(3.3).add(seed.mul(5))).mul(0.55).add(0.6);
    const local = pG.mul(mix(vec3(long, long.mul(0.62), long), vec3(lump, lump.mul(0.6), lump), stone)).mul(size);
    const nG = normalGeometry;
    normalLocal.assign(vec3(nG.x.mul(c).sub(nG.z.mul(s)), nG.y, nG.x.mul(s).add(nG.z.mul(c))));
    return vec3(scrub.x.add(local.x.mul(c)).sub(local.z.mul(s)), local.y.sub(size.mul(0.06)), scrub.y.add(local.x.mul(s)).add(local.z.mul(c)));
  })();
  mat.normalNode = normalViewGeometry; // (the same on both sides of a twig)
  const grain = tableNoise(vec2(pG.x.add(pG.z.mul(0.6)).mul(5), pG.y.mul(4).add(pG.z.mul(3))).add(look.y.mul(90))).toVar();
  const leaves = mix(mix(srgb(0.47, 0.46, 0.33), srgb(0.35, 0.37, 0.24), look.y), srgb(0.56, 0.49, 0.38), step(0.8, look.y)).mul(look.z.mul(0.5).add(0.72));
  const pebble = mix(srgb(0.60, 0.545, 0.46), srgb(0.76, 0.70, 0.60), look.y).mul(grain.y.mul(0.35).add(0.8));
  mat.colorNode = mix(leaves, pebble, look.x).mul(smoothstep(-0.1, 0.5, pG.y).mul(0.55).add(0.45));
  return mat;
}

const STYLE = { villa: 0, block: 1, shed: 2, tower: 3 };

/**
 * The buildings: instanced unit boxes, turned and sized in the vertex shader. Rendered walls in white, cream and sand
 * with plain windows, sheds in pale sheet metal, glass towers; pale flat roofs behind a parapet; lit windows at night.
 * Windows settle to their mean as they shrink below a pixel. Instance attributes: countryBox = (x, z, w, d),
 * countryLook = (height, turn, seed 0 to 4095, style).
 */
function createBuildingMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0 });
  const box = attribute('countryBox', 'vec4');
  const look = attribute('countryLook', 'vec4');
  const pG = positionGeometry;
  const nG = normalGeometry;
  mat.onTerrain = box.xy; // level, at the height of the ground below their middle

  mat.positionNode = Fn(() => {
    const c = cos(look.y).toVar(), s = sin(look.y).toVar();
    const along = pG.x.mul(box.z), across = pG.z.mul(box.w);
    normalLocal.assign(vec3(nG.x.mul(c).sub(nG.z.mul(s)), nG.y, nG.x.mul(s).add(nG.z.mul(c))));
    return vec3(
      box.x.add(along.mul(c)).sub(across.mul(s)),
      mix(float(SHORE_FOOT_Y).sub(max(box.z, box.w).mul(0.06)), look.x, pG.y), // the walls reach below ground: some stand on piers, some on a slope
      box.y.add(along.mul(s)).add(across.mul(c))
    );
  })();

  // Per building, worked out once per vertex: size and seed, its style as four 0 / 1 weights, its colour
  const seedNode = look.z;
  const isStyle = (k) => step(abs(look.w.sub(k)), 0.5);
  const roll = (k) => fract(seedNode.mul(k).add(k));
  // The walls of the detailed zones (WALL_TINTS of building-styles.js, as often as there): white to cream, then sand,
  // rose beige and light grey
  const rendered = mix(
    mix(srgb(0.95, 0.93, 0.90), srgb(0.89, 0.83, 0.70), roll(0.6180)),
    mix(mix(srgb(0.83, 0.73, 0.57), srgb(0.87, 0.77, 0.67), step(0.4, roll(0.5698))), srgb(0.80, 0.79, 0.76), step(0.75, roll(0.5698))),
    step(0.66, roll(0.7549)).mul(0.9)
  );
  const sheet = mix(mix(srgb(0.82, 0.82, 0.80), srgb(0.74, 0.70, 0.62), step(0.5, roll(0.6180))), srgb(0.45, 0.54, 0.63), step(0.88, roll(0.5698)));
  const glazed = mix(srgb(0.44, 0.52, 0.57), srgb(0.74, 0.76, 0.75), roll(0.6180));
  const size = flat(vec3(box.z, look.x, box.w), 'vCountrySize');
  const seed = flat(seedNode, 'vCountrySeed');
  const style = flat(vec3(isStyle(STYLE.block), isStyle(STYLE.shed), isStyle(STYLE.tower)), 'vCountryStyle');
  const wall = mix(mix(rendered, sheet, isStyle(STYLE.shed)), glazed, isStyle(STYLE.tower));
  const tint = flat(wall.mul(roll(0.4503).mul(0.12).add(0.91)), 'vCountryTint');
  const pick = (villa, block, shed, tower) => select(style.x.greaterThan(0.5), float(block),
    select(style.y.greaterThan(0.5), float(shed), select(style.z.greaterThan(0.5), float(tower), float(villa))));

  // Whole window bays along each wall and whole floors up to the parapet
  const isRoof = step(0.5, nG.y).toVar();
  const isWall = float(1).sub(isRoof);
  const faceX = step(0.5, abs(nG.x));
  const wallW = mix(size.x, size.z, faceX);
  const y = positionWorld.y;
  const floors = max(floor(size.y.sub(0.9).div(pick(3.4, 3.3, 5.5, 3.8)).add(0.4)), 1).toVar();
  const gu = mix(pG.x, pG.z, faceX).add(0.5).mul(max(floor(wallW.div(pick(3.7, 3.1, 6, 1.6)).add(0.37)), 1)).toVar();
  const gv = y.div(size.y.sub(0.9).div(floors)).toVar();
  const fwU = fwidth(gu).toVar();
  const fwV = fwidth(gv).toVar();
  const halfW = pick(0.17, 0.22, 0.3, 0.44);
  const windows = filteredPulse(gu, float(0.5).sub(halfW), float(0.5).add(halfW), fwU)
    .mul(filteredPulse(gv, pick(0.32, 0.3, 0.66, 0.12), pick(0.74, 0.76, 0.86, 0.94), fwV))
    .mul(isWall)
    .mul(step(gv, floors).mul(step(0, gv))) // (on a slope some of what is below the ground shows)
    .toVar();
  const far = smoothstep(0.35, 1.2, max(fwU, fwV)).toVar();
  const cell = floor(vec2(gu, gv)).add(vec2(seed.mul(0.37).add(faceX.mul(7)).add(nG.x.add(nG.z).mul(3)), seed.mul(0.11)));
  const cellHash = hash(cell).toVar();

  // Parapet: the walls' own colour round the roof, and its shade on the roof beside it
  const roofEdge = min(float(0.5).sub(abs(pG.x)).mul(size.x), float(0.5).sub(abs(pG.z)).mul(size.z)).toVar();
  const fwEdge = fwidth(roofEdge).toVar();
  const parapet = smoothstep(fwEdge.add(0.3), 0.3, roofEdge).mul(min(float(0.6).div(max(fwEdge, 0.01)), 1));
  const roofTone = mix(srgb(0.73, 0.70, 0.65), srgb(0.84, 0.81, 0.74), fract(seed.mul(0.3247))); // screed, as in facade-materials.js
  const roof = mix(roofTone.mul(smoothstep(0.2, 1.6, roofEdge).mul(0.2).add(0.8)), tint, parapet);

  const stained = tint.mul(mix(float(0.8), float(1), smoothstep(-0.5, 5, y)));
  const glass = mix(vec3(0.022, 0.026, 0.03), vec3(0.045, 0.065, 0.08), style.z);
  mat.colorNode = mix(mix(stained, glass, windows), roof, isRoof);
  mat.roughnessNode = mix(float(0.88), float(0.14), windows);
  mat.metalnessNode = windows.mul(style.z).mul(0.6);

  // Night: lit windows, and shops along the foot of the blocks of flats
  const litShare = pick(0.2, 0.34, 0.06, 0.32);
  const lit = mix(step(cellHash, litShare).mul(fract(cellHash.mul(91.7)).mul(0.7).add(0.3)), litShare.mul(0.65), far);
  const shops = style.x.mul(step(y, 3.6)).mul(step(0, y)).mul(isWall).mul(mix(step(0.45, cellHash), float(0.55), far)).mul(0.5);
  const lamp = mix(vec3(1, 0.70, 0.42), vec3(0.88, 0.92, 0.95), step(0.7, fract(cellHash.mul(37.3))).mul(float(1).sub(far)));
  mat.emissiveNode = lamp.mul(windows.mul(lit).add(shops)).mul(nightFactor().mul(0.95).add(cityUniforms.uInteriorGlow.mul(0.06)));
  return mat;
}

// ---------------------------------------------------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------------------------------------------------

// Vertices and triangles collected for one mesh
const createParts = () => ({ position: [], normal: [], road: [], index: [] });
function toGeometry(parts) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(parts.position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(parts.normal, 3));
  if (parts.road.length) geometry.setAttribute('road', new THREE.Float32BufferAttribute(parts.road, 4));
  geometry.setIndex(parts.index);
  geometry.computeBoundingSphere();
  return geometry;
}

// Is the land's edge a cut in the data rather than a shore? 'zone' where a full-detail zone takes over (1.5 m inside
// it), 'detail' where fine polygons meet coarse ones
function cutAt(a, b) {
  if (onZoneBorder(a, b, 1.5, 0.2) || onZoneBorder(a, b, 0, 0.2)) return 'zone';
  const onCut = (p) => Math.abs(zoneDistance(p.x, p.z) - DETAIL_CUT) < 3;
  return onCut(a) && onCut(b) ? 'detail' : null;
}

// The part of a ring with coordinate `axis` in [from, to] (Sutherland & Hodgman)
function clipRing(ring, axis, from, to) {
  for (const [limit, sign] of [[from, 1], [to, -1]]) {
    const out = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j], b = ring[i], da = (a[axis] - limit) * sign, db = (b[axis] - limit) * sign;
      if ((da < 0) !== (db < 0)) {
        const t = da / (da - db), p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        p[axis] = limit;
        out.push(p);
      }
      if (db >= 0) out.push(b);
    }
    ring = out;
  }
  return ring;
}

// Calls add(rings, x, z) for the part of a polygon in each square of LAND_TILE m, whose corner is x, z
function tiles(polygon, add) {
  const cut = (rings, axis, each) => {
    let from = Infinity, to = -Infinity;
    for (const p of rings[0]) { from = Math.min(from, p[axis]); to = Math.max(to, p[axis]); }
    for (let k = Math.floor(from / LAND_TILE); k * LAND_TILE < to; k++) {
      const part = rings.map((ring) => clipRing(ring, axis, k * LAND_TILE, (k + 1) * LAND_TILE));
      if (part[0].length > 2) each(part.filter((ring) => ring.length > 2), k * LAND_TILE);
    }
  };
  cut(ringsOf(polygon), 'x', (column, x) => cut(column, 'z', (rings, z) => add(rings, x, z)));
}

// ---- The hills ------------------------------------------------------------------------------------------------------
const LATTICE = { x0: X0, z0: Z0, cell: CELL, cols: COLS - 1, rows: ROWS - 1 };
const hilly = (x, z) => isRaised(x, x + LAND_TILE, z, z + LAND_TILE);

// What of the land lies in each cell of the lattice: 0 nothing or not all, 1 all of it, 2 it is crossed by an outline
const cellsOfLand = lazy(() => {
  const { x0, z0, cell, cols, rows } = LATTICE;
  const near = LAND.filter(({ outer }) => outer.some((p) => p.x > x0) && outer.some((p) => p.x < x0 + cols * cell) && outer.some((p) => p.z > z0));
  const cells = rasterize(near, x0, z0, cols, rows, cell);
  for (const polygon of near) {
    for (const ring of ringsOf(polygon)) {
      for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
        along(LATTICE, ring[l].x, ring[l].z, ring[k].x, ring[k].z, 0, (c) => { cells[c] = 2; });
      }
    }
  }
  return cells;
});

/** Adds the corners [x, z] of a convex piece of level ground at height y. (Its slope is the material's business) */
function addPiece(parts, y, piece) {
  const base = parts.position.length / 3;
  for (const [x, z] of piece) {
    parts.position.push(x, y, z);
    parts.normal.push(0, 1, 0);
  }
  for (let k = 2; k < piece.length; k++) upward(parts, base, base + k - 1, base + k);
}
/** Adds level ground { rings } (points { x, z }) cut to the lattice */
function addBent(parts, y, rings) {
  const points = rings.flat(), contours = rings.map((ring) => ring.map((p) => new THREE.Vector2(p.x, p.z)));
  for (const face of THREE.ShapeUtils.triangulateShape(contours[0], contours.slice(1))) {
    cutToLattice(face.map((i) => [points[i].x, points[i].z]), (piece) => addPiece(parts, y, piece));
  }
}

// The parts of a polygon in those cells of a tile that an outline crosses. The others are drawn by hills() and exactGround()
function addEdgeCells(parts, rings, x, z) {
  const cells = cellsOfLand();
  for (let j = 0; j < LAND_TILE / CELL; j++) {
    const row = (z - Z0) / CELL + j, first = (x - X0) / CELL;
    if (!cells.subarray(row * LATTICE.cols + first, row * LATTICE.cols + first + LAND_TILE / CELL).includes(2)) continue;
    const band = rings.map((ring) => clipRing(ring, 'z', z + j * CELL, z + (j + 1) * CELL)).filter((ring) => ring.length > 2);
    for (let i = 0; band.length && i < LAND_TILE / CELL; i++) {
      if (cells[row * LATTICE.cols + first + i] !== 2) continue;
      const part = band.map((ring) => clipRing(ring, 'x', x + i * CELL, x + (i + 1) * CELL)).filter((ring) => ring.length > 2);
      if (part.length && Math.abs(polygonArea(part[0])) > 0.01) addBent(parts, LAND_Y, part);
    }
  }
}

/**
 * The hilly tiles in as few triangles as keep to the ground within HILLS.error. Every tile begins as two of them, each of
 * which is halved, from the middle of its longest side to the corner opposite, until it is good enough. Two that share a
 * longest side are halved together, also across the tiles' borders, so that there are no gaps. (Evans et al., "Right-
 * Triangulated Irregular Networks"; the order of the triangles in a tile follows Agafonkin's MARTINI.)
 */
function hills() {
  const cells = cellsOfLand(), size = LAND_TILE / CELL, halves = size * size * 2 - 2, tilesHere = [];
  for (let j = 0; j + size < ROWS; j += size) for (let i = 0; i + size < COLS; i += size) if (hilly(X0 + i * CELL, Z0 + j * CELL)) tilesHere.push([i, j]);
  // The corners of each triangle in a tile: the two ends of its longest side
  const ends = new Uint8Array(halves * 4);
  for (let n = 0; n < halves; n++) {
    let id = n + 2, ax = 0, az = 0, bx = 0, bz = 0, cx = 0, cz = 0;
    if (id & 1) bx = bz = cx = size;
    else ax = az = cz = size;
    while ((id >>= 1) > 1) {
      const mx = (ax + bx) >> 1, mz = (az + bz) >> 1;
      if (id & 1) { bx = ax; bz = az; ax = cx; az = cz; } else { ax = bx; az = bz; bx = cx; bz = cz; }
      cx = mx; cz = mz;
    }
    ends.set([ax, az, bx, bz], n * 4);
  }
  // How far off the ground the middle of a longest side would lie at the worst, at that node of the lattice. From the
  // smallest triangles up, all tiles at a time
  const errors = new Float32Array(COLS * ROWS), smallest = halves - size * size;
  for (let n = halves - 1; n >= 0; n--) {
    const ax = ends[n * 4], az = ends[n * 4 + 1], bx = ends[n * 4 + 2], bz = ends[n * 4 + 3];
    const mx = (ax + bx) >> 1, mz = (az + bz) >> 1, cx = mx + mz - az, cz = mz + ax - mx;
    for (const [i, j] of tilesHere) {
      const middle = (j + mz) * COLS + i + mx;
      let error = Math.abs((nodeAt(i + ax, j + az) + nodeAt(i + bx, j + bz)) / 2 - nodeAt(i + mx, j + mz));
      const errorAt = (x, z) => errors[(j + (z >> 1)) * COLS + i + (x >> 1)]; // (the middles of the two halves' longest sides)
      if (n < smallest) error = Math.max(error, errorAt(ax + cx, az + cz), errorAt(bx + cx, bz + cz));
      else {
        // (the smallest: two cells wide or, halved once more, half of one. Those that are not all land stay out)
        const whole = (x, z) => cells[(j + z) * LATTICE.cols + i + x] === 1;
        const west = Math.min(ax, bx, cx), north = Math.min(az, bz, cz), east = Math.max(ax, bx, cx) - 1, south = Math.max(az, bz, cz) - 1;
        if (!whole(west, north) || !whole(east, south) || !whole(west, south) || !whole(east, north)) error = Infinity;
      }
      if (error > errors[middle]) errors[middle] = error;
    }
  }
  let parts, vertices;
  const chunks = new Map(), y = LAND_Y - HILLS.below;
  const vertex = (i, j) => {
    const key = j * COLS + i;
    let v = vertices.get(key);
    if (v === undefined) {
      vertices.set(key, (v = parts.position.length / 3));
      parts.position.push(X0 + i * CELL, y, Z0 + j * CELL);
      parts.normal.push(0, 1, 0);
    }
    return v;
  };
  const add = (i, j, ax, az, bx, bz, cx, cz) => {
    const mx = (ax + bx) >> 1, mz = (az + bz) >> 1;
    if (Math.abs(ax - cx) + Math.abs(az - cz) > 1 && errors[(j + mz) * COLS + i + mx] > HILLS.error) {
      add(i, j, cx, cz, ax, az, mx, mz);
      add(i, j, bx, bz, cx, cz, mx, mz);
    } else if (Math.abs(ax - cx) + Math.abs(az - cz) > 1 || cells[(j + Math.min(az, bz)) * LATTICE.cols + i + Math.min(ax, bx)] === 1) {
      upward(parts, vertex(i + ax, j + az), vertex(i + bx, j + bz), vertex(i + cx, j + cz));
    }
  };
  for (const [i, j] of tilesHere) {
    const key = `${Math.floor(i / size / HILLS.chunk)},${Math.floor(j / size / HILLS.chunk)}`;
    if (!chunks.has(key)) chunks.set(key, { parts: createParts(), vertices: new Map() });
    ({ parts, vertices } = chunks.get(key));
    add(i, j, 0, 0, size, size, size, 0);
    add(i, j, size, size, 0, 0, 0, size);
  }
  return [...chunks.values()].map((chunk) => chunk.parts);
}

/** The square of the lattice around the camera: { mesh, update(eye) } */
function exactGround(material) {
  const n = HILLS.around * 2, cells = cellsOfLand(), size = LAND_TILE / CELL;
  const geometry = new THREE.BufferGeometry(), position = new Float32Array((n + 1) * (n + 1) * 3), normal = new Float32Array(position.length);
  const index = new THREE.Uint16BufferAttribute(new Uint16Array(n * n * 6), 1), mesh = new THREE.Mesh(geometry, material);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal.map((_, k) => (k % 3 === 1 ? 1 : 0)), 3));
  index.setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(index);
  for (let j = 0, v = 0; j <= n; j++) for (let i = 0; i <= n; i++, v += 3) { position[v] = i * CELL; position[v + 1] = LAND_Y; position[v + 2] = j * CELL; }
  mesh.name = 'CountryGround';
  mesh.receiveShadow = true;
  mesh.frustumCulled = false; // (it is always around the camera)
  mesh.visible = false;
  let atI = NaN, atJ = NaN;
  const update = ({ x, z }) => {
    // Moved on in steps of a few cells
    const i0 = Math.round((x - X0) / CELL / 8) * 8 - n / 2, j0 = Math.round((z - Z0) / CELL / 8) * 8 - n / 2;
    if (i0 === atI && j0 === atJ) return;
    atI = i0;
    atJ = j0;
    let k = 0;
    if (isRaised(X0 + i0 * CELL, X0 + (i0 + n) * CELL, Z0 + j0 * CELL, Z0 + (j0 + n) * CELL)) {
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = i0 + i, b = j0 + j;
          if (a < 0 || b < 0 || a >= LATTICE.cols || b >= LATTICE.rows || cells[b * LATTICE.cols + a] !== 1) continue;
          if (!hilly(X0 + Math.floor(a / size) * LAND_TILE, Z0 + Math.floor(b / size) * LAND_TILE)) continue;
          const v = j * (n + 1) + i, w = v + n + 1, corners = (a + b) & 1 ? [v, w, v + 1, v + 1, w, w + 1] : [v, w, w + 1, v, w + 1, v + 1];
          for (const c of corners) index.array[k++] = c;
        }
      }
    }
    mesh.visible = k > 0;
    geometry.setDrawRange(0, k);
    if (!k) return;
    index.needsUpdate = true;
    mesh.position.set(X0 + i0 * CELL, 0, Z0 + j0 * CELL);
    mesh.updateMatrixWorld(true);
  };
  return { mesh, update };
}

const zoneNear = (x, z) => ZONES.indexOf(nearestZone(x, z));

// The land: flat tops with shores sloping down into the water. near: by zone, what lies within DETAIL_CUT of it
function addLand(near, far) {
  for (const polygon of LAND) {
    const [first] = polygon.outer;
    addLandPolygon(polygon.outer.every((p) => zoneDistance(p.x, p.z) < DETAIL_CUT + 10) ? near[zoneNear(first.x, first.z)] : far, polygon);
  }
}
function addLandPolygon(parts, polygon, standIn = false) {
  // In tiles: the depth of a triangle that reaches from under the camera to the horizon is off by metres far away
  tiles(polygon, (rings, x, z) => {
    if (hilly(x, z)) return standIn ? addBent(parts, LAND_Y, rings) : addEdgeCells(parts, rings, x, z);
    const base = parts.position.length / 3;
    for (const p of rings.flat()) {
      parts.position.push(p.x, LAND_Y, p.z);
      parts.normal.push(0, 1, 0);
    }
    const contours = rings.map((ring) => ring.map((p) => new THREE.Vector2(p.x, p.z)));
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contours[0], contours.slice(1))) upward(parts, base + i, base + j, base + k);
  });

  ringsOf(polygon).forEach((ring, r) => {
    const n = ring.length;
    const out = (polygonArea(ring) > 0) === (r === 0) ? 1 : -1; // which side of an edge is water
    const edges = ring.map((a, i) => {
      const b = ring[(i + 1) % n];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return { a, b, nx: out * (b.z - a.z) / l, nz: -out * (b.x - a.x) / l, cut: cutAt(a, b) };
    });
    const quad = (e, ax, az, bx, bz, y, ny) => {
      if (y === LAND_Y && isRaised(Math.min(ax, bx) - 14, Math.max(ax, bx) + 14, Math.min(az, bz) - 14, Math.max(az, bz) + 14)) {
        return addBent(parts, y, [[e.a, { x: ax, z: az }, { x: bx, z: bz }, e.b]]);
      }
      const v = parts.position.length / 3;
      parts.position.push(e.a.x, LAND_Y, e.a.z, e.b.x, LAND_Y, e.b.z, ax, y, az, bx, y, bz);
      const k = Math.sqrt(1 - ny * ny);
      for (let i = 0; i < 4; i++) parts.normal.push(e.nx * k, ny, e.nz * k);
      if (out > 0) parts.index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
      else parts.index.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    };
    // where two edges of the shore meet, its foot lies on the mitre between them
    const foot = (p, e, other) => {
      let nx = e.nx, nz = e.nz;
      if (!other.cut) {
        const k = Math.max(0.4, 1 + e.nx * other.nx + e.nz * other.nz);
        nx = (e.nx + other.nx) / k;
        nz = (e.nz + other.nz) / k;
      }
      return [p.x + nx * SHORE_RUN, p.z + nz * SHORE_RUN];
    };
    const slope = SHORE_RUN / Math.hypot(SHORE_RUN, LAND_Y - SHORE_FOOT_Y);
    edges.forEach((e, i) => {
      if (e.cut === 'zone') return;
      // The two sides of the cut were simplified apart, up to 9 m: a level strip closes the gap
      if (e.cut) quad(e, e.a.x + e.nx * 14, e.a.z + e.nz * 14, e.b.x + e.nx * 14, e.b.z + e.nz * 14, LAND_Y, 1);
      else quad(e, ...foot(e.a, e, edges[(i + n - 1) % n]), ...foot(e.b, e, edges[(i + 1) % n]), SHORE_FOOT_Y, slope);
    });
  });
}

// Offsets of the right-hand kerb from each point of a line, mitred at its bends; the left-hand one mirrors it. At a
// zone's border the end is cut along it, to meet the road that goes on there.
function mitres(line, half) {
  const n = line.length / 2, out = [];
  const sideOf = (k) => {
    const dx = line[k * 2 + 2] - line[k * 2], dz = line[k * 2 + 3] - line[k * 2 + 1], l = Math.hypot(dx, dz) || 1;
    return [-dz / l, dx / l];
  };
  for (let i = 0; i < n; i++) {
    const a = sideOf(Math.max(0, i - 1)), b = sideOf(Math.min(n - 2, i));
    const k = Math.max(0.5, 1 + a[0] * b[0] + a[1] * b[1]);
    let sx = (a[0] + b[0]) / k, sz = (a[1] + b[1]) / k;
    if (i === 0 || i === n - 1) {
      const x = line[i * 2], z = line[i * 2 + 1];
      const zone = nearestZone(x, z);
      const onX = Math.min(Math.abs(x - zone.minX), Math.abs(x - zone.maxX)) < 0.2;
      const onZ = Math.min(Math.abs(z - zone.minZ), Math.abs(z - zone.maxZ)) < 0.2;
      if (zoneDistance(x, z) < 0.2) {
        if (onX && Math.abs(sz) > 0.35) { sx = 0; sz = 1 / sz; }
        else if (onZ && Math.abs(sx) > 0.35) { sx = 1 / sx; sz = 0; }
      }
    }
    out.push(sx * half, sz * half);
  }
  return out;
}

const roadLift = (x, z) => (mayRise(x, x, z, z) ? Math.min(1, zoneDistance(x, z) / 80, terrainHeight(x, z)) * ROAD_LIFT : 0);

// Adds a level triangle, facing up whichever way it winds: at a tight bend the inner kerb folds back over itself
function upward({ position: p, index }, a, b, c) {
  const up = (p[b * 3 + 2] - p[a * 3 + 2]) * (p[c * 3] - p[a * 3]) - (p[b * 3] - p[a * 3]) * (p[c * 3 + 2] - p[a * 3 + 2]) > 0;
  index.push(a, up ? b : c, up ? c : b);
}

// The roads [rank, width, line] as flat ribbons, one set of parts per chunk: chunkAt(rank, ax, az, bx, bz) gives the
// { parts, land } of a segment. The sides of those over water, wet(road, segment), go to the land's parts, as embankments,
// so that no road hangs in the air
function addRoads(roads, chunkAt, wet) {
  roads.forEach(([rank, width, line], road) => {
    const half = width / 2, lanes = Math.max(2, Math.round((width - 1) / 3.3)), y = ROAD_Y - rank * 0.0015;
    const side = mitres(line, half);
    let previous = null, along = 0, last = 0;
    for (let k = 0; k * 2 + 3 < line.length; k++) {
      const ax = line[k * 2], az = line[k * 2 + 1], bx = line[k * 2 + 2], bz = line[k * 2 + 3];
      const { parts, land } = chunkAt(rank, ax, az, bx, bz), length = Math.hypot(bx - ax, bz - az);
      const cross = (t) => { // both kerbs at a share of the way; returns the right-hand one's index
        const v = parts.position.length / 3, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const sx = side[k * 2] + (side[k * 2 + 2] - side[k * 2]) * t, sz = side[k * 2 + 1] + (side[k * 2 + 3] - side[k * 2 + 1]) * t;
        const high = y + roadLift(x, z), at = along + length * t;
        terrainSlope(x, z, _slope);
        const l = Math.hypot(_slope.x, 1, _slope.z);
        parts.position.push(x + sx, high, z + sz, x - sx, high, z - sz);
        for (let i = 0; i < 2; i++) parts.normal.push(-_slope.x / l, 1 / l, -_slope.z / l);
        parts.road.push(half, at, half, lanes, -half, at, half, lanes);
        return v;
      };
      if (parts !== previous) last = cross(0);
      previous = parts;
      for (const t of [...bendsAlong(ax, az, bx, bz, ROAD_BENDS), 1]) {
        const next = cross(t);
        upward(parts, last, next, last + 1);
        upward(parts, last + 1, next, next + 1);
        last = next;
      }
      along += length;

      if (!wet(road, k)) continue;
      const l = Math.hypot(bx - ax, bz - az) || 1, nx = -(bz - az) / l, nz = (bx - ax) / l;
      for (const s of [1, -1]) {
        const v = land.position.length / 3;
        const px = ax + s * side[k * 2], pz = az + s * side[k * 2 + 1], qx = bx + s * side[k * 2 + 2], qz = bz + s * side[k * 2 + 3];
        land.position.push(px, y, pz, qx, y, qz, px, SHORE_FOOT_Y, pz, qx, SHORE_FOOT_Y, qz);
        for (let i = 0; i < 4; i++) land.normal.push(s * nx, 0, s * nz);
        if (s > 0) land.index.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        else land.index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
      }
    }
  });
}

// The country's roads by chunk: [parts], each with its `kind`
function countryRoads(nearLand, farLand) {
  const { overWater } = groundIndex(), chunks = new Map();
  addRoads(COUNTRY.roads, (rank, ax, az, bx, bz) => {
    const near = Math.min(zoneDistance(ax, az), zoneDistance(bx, bz)) < NEAR;
    const kind = near ? 'near' : rank <= 3 ? 'main' : 'minor', zone = near ? zoneNear(ax, az) : 0;
    const key = near ? `${kind},${zone}` : `${kind},${Math.floor((ax + bx) / 2 / ROAD_CHUNK)},${Math.floor((az + bz) / 2 / ROAD_CHUNK)}`;
    let parts = chunks.get(key);
    if (!parts) chunks.set(key, (parts = Object.assign(createParts(), { kind })));
    return { parts, land: near ? nearLand[zone] : farLand };
  }, (road, k) => overWater.has(road * 4096 + k));
  return [...chunks.values()];
}

// How much grows and lies in the open desert: metres round the camera, steps in which it follows, one place to look at every
// `cell` metres
const SCRUB = { reach: 210, step: 30, cell: 6.5, most: 1500 };

// The country's roads by the cells of GRID, as [ax, az, bx, bz, half the width, ...], in the desert only
const desertRoads = lazy(() => {
  const cells = new Map();
  for (const [, width, line] of COUNTRY.roads) {
    for (let k = 0; k + 3 < line.length; k += 2) {
      const [ax, az, bx, bz] = line.slice(k, k + 4);
      if (Math.max(az, bz) < DESERT[0]) continue;
      along(GRID, ax, az, bx, bz, width / 2 + 2, (c) => {
        if (!cells.has(c)) cells.set(c, []);
        cells.get(c).push(ax, az, bx, bz, width / 2 + 1.5);
      });
    }
  }
  return cells;
});

/** Whether (x, z) is bare desert: neither town nor road nor garden, in the country or in the area that is loaded */
function isBare(x, z) {
  const zone = zoneAt(x, z);
  if (zone) return zone === AREA && BARE.has(groundKindAt(x, z));
  if (!landAt(groundIndex(), x, z) || countryRoofAt(x, z) !== 0) return false;
  const roads = desertRoads().get(cellAt(x, z)) || [];
  for (let k = 0; k < roads.length; k += 5) if (distToSegment(x, z, roads[k], roads[k + 1], roads[k + 2], roads[k + 3]) < roads[k + 4]) return false;
  return true;
}
const BARE = new Set(['dirt', 'sand']);

/** Bushes and stones around the camera, always the same ones at the same place: { mesh, update(eye) } */
function desertScrub() {
  const geometry = new THREE.InstancedBufferGeometry(), position = [0, 1, 0], normal = [0, 1, 0], part = [1, 0], index = [], AROUND = 7, TWIGS = 44;
  for (const [radius, y, turn] of [[0.62, 0.78, 0], [1, 0.3, 0.5], [0.85, 0, 0]]) {
    for (let i = 0; i < AROUND; i++) {
      const angle = (i + turn) / AROUND * Math.PI * 2, point = [Math.cos(angle) * radius, y, Math.sin(angle) * radius];
      position.push(...point);
      normal.push(...point); // (round, whatever its triangles)
      part.push(1, 0);
    }
  }
  for (let i = 0; i < AROUND; i++) {
    const j = (i + 1) % AROUND, [a, b, c] = [1, 1 + AROUND, 1 + AROUND * 2];
    index.push(0, a + j, a + i, a + i, a + j, b + i, a + j, b + j, b + i, b + i, b + j, c + j, b + i, c + j, c + i);
  }
  for (let i = 0; i < TWIGS; i++) {
    const v = position.length / 3, angle = i * 2.39996, rise = 0.1 + 0.85 * ((i * 0.618034) % 1), wide = 0.09; // (a sunflower's order)
    const x = Math.cos(angle), z = Math.sin(angle), out = Math.cos(rise * 1.45), up = Math.sin(rise * 1.45);
    const foot = 0.42 * (1 - rise) + 0.05;
    position.push(x * foot - z * wide, 0, z * foot + x * wide, x * foot + z * wide, 0, z * foot - x * wide, x * out, up, z * out);
    for (let k = 0; k < 3; k++) { normal.push(x * out, 0.35 + up, z * out); part.push(0, i / TWIGS); }
    index.push(v, v + 1, v + 2);
  }
  const places = new THREE.InstancedBufferAttribute(new Float32Array(SCRUB.most * 4), 4);
  places.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('part', new THREE.Float32BufferAttribute(part, 2));
  geometry.setAttribute('scrub', places);
  geometry.setIndex(index);
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, createScrubMaterial());
  mesh.name = 'DesertScrub';
  mesh.frustumCulled = mesh.visible = false;
  const roll = (i, j, k) => { // the same number between 0 and 1 for the same place
    const n = Math.sin(((i * 127.1 + j * 311.7 + k * 74.7) % 6283.185)) * 43758.5453;
    return n - Math.floor(n);
  };
  const share = thrift.lightShaders ? 0.5 : 1; // of them on phones
  let atX = NaN, atZ = NaN;
  const update = ({ x, y, z }) => {
    const cx = Math.round(x / SCRUB.step), cz = Math.round(z / SCRUB.step);
    if (cx === atX && cz === atZ) return;
    atX = cx;
    atZ = cz;
    let n = 0;
    if (z > DESERT[1] && y < SCRUB.reach) {
      const { cell, reach } = SCRUB, x0 = cx * SCRUB.step, z0 = cz * SCRUB.step;
      for (let j = Math.floor((z0 - reach) / cell); j * cell < z0 + reach && n < SCRUB.most; j++) {
        for (let i = Math.floor((x0 - reach) / cell); i * cell < x0 + reach && n < SCRUB.most; i++) {
          // In loose colonies some fifty metres across
          const colony = roll(Math.floor(i / 8), Math.floor(j / 8), 5), dice = roll(i, j, 1);
          if (dice > (0.06 + colony * colony * 0.55) * share) continue;
          const px = (i + roll(i, j, 2)) * cell, pz = (j + roll(i, j, 3)) * cell;
          if (Math.hypot(px - x0, pz - z0) > reach || !isBare(px, pz)) continue;
          const kind = roll(i, j, 4), stone = kind < 0.4 ? 1 : 0, size = stone ? 0.06 + kind * kind * 1.5 : 0.26 + (kind - 0.4) ** 2 * 1.9;
          places.array.set([px, pz, size, roll(i, j, 6) * 0.99 + stone], n++ * 4);
        }
      }
    }
    mesh.visible = n > 0;
    geometry.instanceCount = n;
    if (n) places.needsUpdate = true;
  };
  return { mesh, update };
}

// Unit box standing on y = 0, without its bottom
function createBoxGeometry() {
  const g = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  g.setIndex([...g.index.array].filter((_, i) => i < 18 || i >= 24)); // faces +x, -x, +y, -y, +z, -z of 6 indices
  return g;
}

function buildingStyle({ w, d, h: heights, look }, i, seed) {
  const h = heights[i], area = w[i] * d[i], style = look?.[i];
  if (style === undefined ? h > 45 && seed % 10 < 7 : style === LOOK.glass || style === LOOK.dark || style === LOOK.silver) return STYLE.tower;
  if (h > 11.5) return STYLE.block;
  return area > 900 ? STYLE.shed : STYLE.villa;
}

/** Those of `boxes` whose look is that of the landmarks, or all the others */
function byLandmark(boxes, landmarks) {
  const ids = [...boxes.look.keys()].filter((i) => (boxes.look[i] === LOOK.landmark) === landmarks);
  return { count: ids.length, ...Object.fromEntries(['x', 'z', 'w', 'd', 'turn', 'h', 'look'].map((key) => [key, ids.map((i) => boxes[key][i])])) };
}

// The buildings of each chunk: { near, cullDistance, count, box, look, sphere }. `standIn`: those of a zone
function buildingChunks(boxes, standIn = false) {
  const { x, z, w, d, turn, h, count } = boxes;
  const chunks = [], byKey = new Map(), chunkOf = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    const near = !standIn && zoneDistance(x[i], z[i]) < NEAR;
    const apparent = Math.sqrt(h[i] * Math.max(w[i], d[i]));
    const cls = SIZE_CLASSES.findIndex((c) => apparent < c.upTo);
    const size = near ? NEAR_CHUNK : SIZE_CLASSES[cls].chunk;
    const key = (Math.floor(x[i] / size) + 512) * 1024 + Math.floor(z[i] / size) + 512 + (near ? 3 : cls) * 1048576;
    let c = byKey.get(key);
    if (c === undefined) {
      byKey.set(key, (c = chunks.length));
      chunks.push({ near, cullDistance: 0, count: 0 });
    }
    chunkOf[i] = c;
    chunks[c].count++;
    chunks[c].cullDistance = Math.max(chunks[c].cullDistance, SIZE_CLASSES[near ? Math.min(cls, 1) : cls].cullDistance);
  }
  for (const c of chunks) {
    c.box = new Float32Array(c.count * 4);
    c.look = new Float32Array(c.count * 4);
    c.at = 0;
    c.min = [Infinity, Infinity];
    c.max = [-Infinity, -Infinity];
    c.top = 0;
  }
  for (let i = 0; i < count; i++) {
    const c = chunks[chunkOf[i]], o = c.at, r = Math.hypot(w[i], d[i]) / 2;
    c.at += 4;
    const seed = Math.imul(i, 0x9e3779b1) >>> 20;
    c.box[o] = x[i]; c.box[o + 1] = z[i]; c.box[o + 2] = w[i]; c.box[o + 3] = d[i];
    c.look[o] = h[i]; c.look[o + 1] = turn[i]; c.look[o + 2] = seed; c.look[o + 3] = buildingStyle(boxes, i, seed);
    c.min[0] = Math.min(c.min[0], x[i] - r); c.max[0] = Math.max(c.max[0], x[i] + r);
    c.min[1] = Math.min(c.min[1], z[i] - r); c.max[1] = Math.max(c.max[1], z[i] + r);
    c.top = Math.max(c.top, h[i]);
  }
  for (const c of chunks) {
    const middle = new THREE.Vector3((c.min[0] + c.max[0]) / 2, (c.top + SHORE_FOOT_Y) / 2, (c.min[1] + c.max[1]) / 2);
    c.sphere = new THREE.Sphere(middle, Math.hypot(c.max[0] - c.min[0], c.max[1] - c.min[1], c.top - SHORE_FOOT_Y) / 2);
  }
  return chunks;
}

/**
 * Builds the country around the full-detail zones. Returns { group ('Country'), update(eye): every frame }, no colliders. In it, a
 * group 'ZoneFromAfar' for each zone (userData.zone) is what scene-culling.js shows of it from far away or while it isn't
 * loaded, in the latter case with 'LandmarksFromAfar': the landmarks' own models are drawn at any distance once they are there.
 */
function buildCountry(scene) {
  const t0 = performance.now();
  const group = new THREE.Group();
  group.name = 'Country';
  const first = new Map(); // material and whether it receives shadows -> the mesh that compiles their shader (main.js)
  const add = (name, geometry, material, { near = false, cast = false, cullDistance = 0, parent = group } = {}) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.receiveShadow = near;
    mesh.castShadow = cast;
    if (cullDistance) mesh.userData.cullDistance = cullDistance;
    const key = material.uuid + near;
    if (first.has(key)) mesh.userData.sharesPipelineWith = first.get(key);
    else first.set(key, mesh);
    parent.add(mesh);
  };

  const nearLand = ZONES.map(createParts), farLand = createParts();
  addLand(nearLand, farLand);
  const roads = countryRoads(nearLand, farLand);
  const landMaterial = createLandMaterial(), ground = exactGround(landMaterial);
  for (const parts of nearLand) add('CountryLand', toGeometry(parts), landMaterial, { near: true });
  add('CountryLand', toGeometry(farLand), landMaterial);
  for (const parts of hills()) add('CountryHills', toGeometry(parts), landMaterial, { cullDistance: HILLS.cull });
  group.add(ground.mesh);
  const scrub = thrift.smallThings ? desertScrub() : null;
  if (scrub) group.add(scrub.mesh);
  const roadMaterial = createRoadMaterial();
  for (const parts of roads) {
    const near = parts.kind === 'near';
    add('CountryRoads', toGeometry(parts), roadMaterial, { near, cullDistance: ROAD_CULL[near ? 'main' : parts.kind] });
  }

  // Plain meshes over instanced geometries, whose shader is the same for any number of instances
  const buildingMaterial = createBuildingMaterial(), unitBox = createBoxGeometry();
  const addBuildings = (chunk, parent) => {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(unitBox.index);
    geometry.setAttribute('position', unitBox.attributes.position);
    geometry.setAttribute('normal', unitBox.attributes.normal);
    geometry.setAttribute('countryBox', new THREE.InstancedBufferAttribute(chunk.box, 4));
    geometry.setAttribute('countryLook', new THREE.InstancedBufferAttribute(chunk.look, 4));
    geometry.instanceCount = chunk.count;
    geometry.boundingSphere = chunk.sphere;
    add('CountryBuildings', geometry, buildingMaterial, { near: chunk.near, cast: chunk.near, cullDistance: chunk.cullDistance, parent });
  };
  for (const chunk of buildingChunks(BOXES)) addBuildings(chunk, group);

  for (const zone of ZONES) {
    const away = new THREE.Group(), landmarks = new THREE.Group(), land = createParts(), lines = createParts();
    away.name = 'ZoneFromAfar';
    landmarks.name = 'LandmarksFromAfar';
    away.userData = { zone };
    landmarks.userData = { zone };
    away.visible = landmarks.visible = false;
    const far = AREAS.far[zone.id], boxes = ZONE_BOXES.get(zone);
    for (const rings of [...far.land, ...far.decks]) addLandPolygon(land, toPolygon(rings), true);
    addRoads(far.roads, () => ({ parts: lines }), () => false);
    add('CountryLand', toGeometry(land), landMaterial, { parent: away });
    add('CountryRoads', toGeometry(lines), roadMaterial, { cullDistance: ROAD_CULL.main, parent: away });
    for (const chunk of buildingChunks(byLandmark(boxes, false), true)) addBuildings(chunk, away);
    for (const chunk of buildingChunks(byLandmark(boxes, true), true)) addBuildings(chunk, landmarks);
    group.add(away, landmarks);
  }

  scene.add(group);
  console.info(`[country] ${BOXES.count + FAR_BOXES.count} buildings in ${group.children.length} meshes built in ${(performance.now() - t0).toFixed(0)} ms`);
  return {
    group,
    update(eye) {
      ground.update(eye);
      scrub?.update(eye);
    }
  };
}

export { buildCountry, countryGroundAt, countryRoofAt };
