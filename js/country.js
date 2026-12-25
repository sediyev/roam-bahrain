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
  select
} from 'three/tsl';
import { cityUniforms, filteredPulse, tableNoise } from './tsl-materials.js';
import { AREAS, FAR_BOXES } from './areas-geodata.js';
import { COUNTRY } from './country-geodata.js';
import { STYLE as LOOK } from './building-styles.js';
import { ZONES, WATER_LEVEL, nearestZone, onZoneBorder, rasterize, toPolygon, zoneDistance } from './city-config.js';
import { polygonArea, distToSegment } from './polygon.js';

// The rest of Bahrain in low detail, around the full-detail zones: land with sloping shores, the main roads and every
// building as a turned box. All of it is static, cut into chunks that the view frustum culls; each chunk of buildings
// or roads carries the distance beyond which it is not drawn (userData.cullDistance, see scene-culling.js). A zone that is
// not loaded, or far from the camera, is drawn in the same way: the groups 'ZoneFromAfar' stand in for its ground and
// buildings then, made from what js/areas-geodata.js knows of all of them.

const LAND_Y = -0.03; // the zones' own ground is at 0 and overlaps the land here by 1.5 m
const SHORE_FOOT_Y = -3; // under water
const SHORE_RUN = 5; // m from the land's edge to the foot of its shore
const ROAD_Y = -0.006; // the widest roads; the others up to 1 cm lower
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
const LAND_TILE = 1000;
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
function cellAt(x, z) {
  const i = colOf(x), j = rowOf(z);
  return i < 0 || j < 0 || i >= GRID.cols || j >= GRID.rows ? -1 : j * GRID.cols + i;
}
const lazy = (make) => {
  let value = null;
  return () => (value ??= make());
};

const LAND = COUNTRY.land.map(toPolygon);
const ringsOf = (polygon) => [polygon.outer, ...polygon.holes];

const groundIndex = lazy(() => {
  const { x0, z0, cell, cols, rows } = GRID;
  const land = rasterize(LAND, x0, z0, cols, rows, cell); // 1 where a cell's centre is on land
  // Calls add(cell) for every cell the line from a to b (widened by r) may touch
  const along = (ax, az, bx, bz, r, add) => {
    const j0 = Math.max(0, rowOf(Math.min(az, bz) - r)), j1 = Math.min(rows - 1, rowOf(Math.max(az, bz) + r));
    for (let j = j0; j <= j1; j++) {
      let t0 = 0, t1 = 1;
      if (Math.abs(bz - az) > 1e-6) {
        const p = (z0 + j * cell - r - az) / (bz - az), q = (z0 + (j + 1) * cell + r - az) / (bz - az);
        t0 = Math.max(0, Math.min(p, q));
        t1 = Math.min(1, Math.max(p, q));
        if (t0 > t1) continue;
      }
      const xa = ax + (bx - ax) * t0, xb = ax + (bx - ax) * t1;
      const i1 = Math.min(cols - 1, colOf(Math.max(xa, xb) + r + 0.01));
      for (let i = Math.max(0, colOf(Math.min(xa, xb) - r - 0.01)); i <= i1; i++) add(j * cols + i);
    }
  };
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
        along(a.x, a.z, b.x, b.z, 0, (c) => push(edges, c, a.x, a.z, b.x, b.z));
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
      along(ax, az, bx, bz, width / 2, (c) => push(index.decks, c, ax, az, bx, bz, width / 2));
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

/** Height of the roof over (x, z) as it is drawn from afar, 0 where there is no building */
function countryRoofAt(x, z) {
  const c = cellAt(x, z);
  if (c < 0) return 0;
  const { start, ids } = buildingIndex();
  let top = 0;
  for (let k = start[c]; k < start[c + 1]; k++) {
    const [boxes, i] = boxOf(ids[k]);
    const w = boxes.w[i], d = boxes.d[i], dx = x - boxes.x[i], dz = z - boxes.z[i];
    if (boxes.h[i] <= top || (dx * dx + dz * dz) * 4 > w * w + d * d) continue;
    const cs = Math.cos(boxes.turn[i]), sn = Math.sin(boxes.turn[i]);
    if (Math.abs(dx * cs + dz * sn) * 2 <= w && Math.abs(dz * cs - dx * sn) * 2 <= d) top = boxes.h[i];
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

/**
 * Pale sand in the tones of the zones' bare plots (city-grid.js), greyer and trodden between the houses, down to the wet
 * foot of the shores. From where the villas are no longer drawn, built-up land takes the tone of their roofs. Its street
 * lights and windows glow at night.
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
  let col = mix(sand, lots, smoothstep(0.02, 0.2, built).mul(0.8));
  col = col.mul(mix(float(1), patches.x.mul(0.22).add(0.89), near));
  const undrawn = smoothstep(SIZE_CLASSES[0].cullDistance - 500, SIZE_CLASSES[0].cullDistance + 1500, dist);
  col = mix(col, srgb(0.78, 0.74, 0.67), undrawn.mul(min(built.mul(2), 0.8)));
  const wet = smoothstep(WATER_LEVEL + 0.9, WATER_LEVEL + 0.1, wp.y);
  mat.colorNode = mix(col, srgb(0.56, 0.52, 0.42), wet.mul(0.8));
  mat.roughnessNode = mix(float(0.95), float(0.5), wet);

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

  mat.positionNode = Fn(() => {
    const c = cos(look.y).toVar(), s = sin(look.y).toVar();
    const along = pG.x.mul(box.z), across = pG.z.mul(box.w);
    normalLocal.assign(vec3(nG.x.mul(c).sub(nG.z.mul(s)), nG.y, nG.x.mul(s).add(nG.z.mul(c))));
    return vec3(
      box.x.add(along.mul(c)).sub(across.mul(s)),
      mix(float(SHORE_FOOT_Y), look.x, pG.y), // the walls reach below ground: some stand on piers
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
    .mul(step(gv, floors))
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
  const shops = style.x.mul(step(y, 3.6)).mul(isWall).mul(mix(step(0.45, cellHash), float(0.55), far)).mul(0.5);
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

// Calls add(rings) for the part of a polygon in each square of LAND_TILE m
function tiles(polygon, add) {
  const cut = (rings, axis, each) => {
    let from = Infinity, to = -Infinity;
    for (const p of rings[0]) { from = Math.min(from, p[axis]); to = Math.max(to, p[axis]); }
    for (let k = Math.floor(from / LAND_TILE); k * LAND_TILE < to; k++) {
      const part = rings.map((ring) => clipRing(ring, axis, k * LAND_TILE, (k + 1) * LAND_TILE));
      if (part[0].length > 2) each(part.filter((ring) => ring.length > 2));
    }
  };
  cut(ringsOf(polygon), 'x', (column) => cut(column, 'z', add));
}

const zoneNear = (x, z) => ZONES.indexOf(nearestZone(x, z));

// The land: flat tops with shores sloping down into the water. near: by zone, what lies within DETAIL_CUT of it
function addLand(near, far) {
  for (const polygon of LAND) {
    const [first] = polygon.outer;
    addLandPolygon(polygon.outer.every((p) => zoneDistance(p.x, p.z) < DETAIL_CUT + 10) ? near[zoneNear(first.x, first.z)] : far, polygon);
  }
}
function addLandPolygon(parts, polygon) {
  // In tiles: the depth of a triangle that reaches from under the camera to the horizon is off by metres far away
  tiles(polygon, (rings) => {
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
      const { parts, land } = chunkAt(rank, ax, az, bx, bz);
      const cross = (i) => { // both kerbs at point i; returns the right-hand one's index
        const v = parts.position.length / 3, x = line[i * 2], z = line[i * 2 + 1], sx = side[i * 2], sz = side[i * 2 + 1];
        parts.position.push(x + sx, y, z + sz, x - sx, y, z - sz);
        parts.normal.push(0, 1, 0, 0, 1, 0);
        parts.road.push(half, along, half, lanes, -half, along, half, lanes);
        return v;
      };
      if (parts !== previous) last = cross(k);
      previous = parts;
      along += Math.hypot(bx - ax, bz - az);
      const next = cross(k + 1);
      upward(parts, last, next, last + 1);
      upward(parts, last + 1, next, next + 1);
      last = next;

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
 * Builds the country around the full-detail zones. Returns { group } ('Country'), without colliders or an update. In it, a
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
  const landMaterial = createLandMaterial();
  for (const parts of nearLand) add('CountryLand', toGeometry(parts), landMaterial, { near: true });
  add('CountryLand', toGeometry(farLand), landMaterial);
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
    for (const rings of [...far.land, ...far.decks]) addLandPolygon(land, toPolygon(rings));
    addRoads(far.roads, () => ({ parts: lines }), () => false);
    add('CountryLand', toGeometry(land), landMaterial, { parent: away });
    add('CountryRoads', toGeometry(lines), roadMaterial, { cullDistance: ROAD_CULL.main, parent: away });
    for (const chunk of buildingChunks(byLandmark(boxes, false), true)) addBuildings(chunk, away);
    for (const chunk of buildingChunks(byLandmark(boxes, true), true)) addBuildings(chunk, landmarks);
    group.add(away, landmarks);
  }

  scene.add(group);
  console.info(`[country] ${BOXES.count + FAR_BOXES.count} buildings in ${group.children.length} meshes built in ${(performance.now() - t0).toFixed(0)} ms`);
  return { group };
}

export { buildCountry, countryGroundAt, countryRoofAt };
