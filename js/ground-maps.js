import * as THREE from 'three/webgpu';
import { ZONES, LAND, GROUND, BLOCKS, ROADS, onZoneBorder, toPolygon } from './city-config.js';
import { REAL_BUILDINGS } from './building-geodata.js';
import { COUNTRY } from './country-geodata.js';

// Small textures that tell the ground's shaders where they are: for the asphalt, how far off the kerb is and where the
// lanes of the main roads run; for the sea, how far off the shore is and what stands on it. Made once from the map, at
// the first question. Each is { texture, x0, z0, width, depth }: the corner and size (m) of what it covers. One that holds
// several zones side by side is laid out for the first one; `shifts` [{ minX, maxX, minZ, maxZ, u, v }] says how far the
// others were moved to their place in it.

const lazy = (make) => {
  let value = null;
  return () => (value ??= make());
};

function toTexture(data, cols, rows, format, type, cell, x0, z0, mipmaps) {
  const texture = new THREE.DataTexture(data, cols, rows, format, type);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.generateMipmaps = mipmaps;
  texture.needsUpdate = true;
  return { texture, x0, z0, width: cols * cell, depth: rows * cell };
}

/**
 * Calls each(cell, along, across) for every cell of a grid whose centre lies within `reach` metres of the segment from a
 * to b: metres along it from a (unclamped) and to its right, looking from a to b.
 */
function cellsBeside(grid, ax, az, bx, bz, reach, each) {
  const { x0, z0, cell, cols, rows } = grid;
  const l = Math.hypot(bx - ax, bz - az);
  if (l < 1e-6) return;
  const dx = (bx - ax) / l, dz = (bz - az) / l;
  const j0 = Math.max(0, Math.ceil((Math.min(az, bz) - reach - z0) / cell - 0.5));
  const j1 = Math.min(rows - 1, Math.floor((Math.max(az, bz) + reach - z0) / cell - 0.5));
  for (let j = j0; j <= j1; j++) {
    const z = z0 + (j + 0.5) * cell;
    let from = Math.min(ax, bx) - reach, to = Math.max(ax, bx) + reach;
    if (Math.abs(dz) > 0.02) { // the part of the row beside a slanting line
      const middle = ax + ((z - az) * dx) / dz, side = reach / Math.abs(dz);
      from = Math.max(from, middle - side);
      to = Math.min(to, middle + side);
    }
    const i1 = Math.min(cols - 1, Math.floor((to - x0) / cell - 0.5));
    for (let i = Math.max(0, Math.ceil((from - x0) / cell - 0.5)); i <= i1; i++) {
      const x = x0 + (i + 0.5) * cell;
      each(j * cols + i, (x - ax) * dx + (z - az) * dz, (z - az) * dx - (x - ax) * dz, l);
    }
  }
}

/** Sets `value` in `out` for the cells whose centres lie in the polygon of these rings (the outline and its holes) */
function fill({ x0, z0, cell, cols, rows }, rings, out, value) {
  const crossings = []; // by row, where the edges cross the line through its middle
  let first = rows, last = -1;
  for (const ring of rings) {
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      let a = ring[k], b = ring[i];
      if (a.z > b.z) [a, b] = [b, a];
      const j0 = Math.max(0, Math.ceil((a.z - z0) / cell - 0.5)), j1 = Math.min(rows - 1, Math.ceil((b.z - z0) / cell - 0.5) - 1);
      if (j1 < j0) continue;
      const slope = (b.x - a.x) / (b.z - a.z);
      for (let j = j0; j <= j1; j++) (crossings[j] ??= []).push(a.x + (z0 + (j + 0.5) * cell - a.z) * slope);
      first = Math.min(first, j0);
      last = Math.max(last, j1);
    }
  }
  for (let j = first; j <= last; j++) {
    const xs = crossings[j];
    if (!xs) continue;
    if (xs.length > 2) xs.sort((a, b) => a - b);
    else if (xs[0] > xs[1]) xs.reverse();
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - x0) / cell - 0.5)), i1 = Math.min(cols - 1, Math.floor((xs[k + 1] - x0) / cell - 0.5));
      if (i1 >= i0) out.fill(value, j * cols + i0, j * cols + i1 + 1);
    }
  }
}

/** Metres from every cell to the nearest one of the land, to 4%: a chamfer transform, in two sweeps. On land: -`inland` */
function distanceTo(land, { cols, rows, cell }, inland) {
  const d = new Float32Array(land.length), side = 0.96 * cell, corner = 1.36 * cell;
  for (let c = 0; c < d.length; c++) d[c] = land[c] ? 0 : 1e6;
  // (the outermost cells keep out of it; that far off nobody can tell)
  for (let j = 1; j < rows - 1; j++) {
    for (let c = j * cols + 1; c < (j + 1) * cols - 1; c++) {
      if (d[c] > 0) d[c] = Math.min(d[c], d[c - 1] + side, d[c - cols] + side, d[c - cols - 1] + corner, d[c - cols + 1] + corner);
    }
  }
  for (let j = rows - 2; j > 0; j--) {
    for (let c = (j + 1) * cols - 2; c > j * cols; c--) {
      if (d[c] > 0) d[c] = Math.min(d[c], d[c + 1] + side, d[c + cols] + side, d[c + cols - 1] + corner, d[c + cols + 1] + corner);
    }
  }
  // (the shore runs about halfway between the middles of the last cell on land and the first off it)
  for (let c = 0; c < d.length; c++) d[c] = land[c] ? -inland : Math.max(d[c] - cell / 2, cell / 4);
  return d;
}

/** Makes the distances (m) in `d` exact for the cells within `reach` of one of the edges [a, b], keeping their sign */
function sharpen(grid, d, edges, reach) {
  const best = new Float32Array(d.length).fill(reach * reach);
  for (const [a, b] of edges) {
    cellsBeside(grid, a.x, a.z, b.x, b.z, reach, (c, along, across, l) => {
      const beyond = along < 0 ? along : along > l ? along - l : 0;
      const off = beyond * beyond + across * across;
      if (off < best[c]) best[c] = off;
    });
  }
  for (let c = 0; c < d.length; c++) if (best[c] < reach * reach) d[c] = Math.sign(d[c]) * Math.sqrt(best[c]);
}
const edgesOf = (rings) => rings.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));

// ---------------------------------------------------------------------------------------------------------------------
// Roads
// ---------------------------------------------------------------------------------------------------------------------
const ROAD_CELL = 4;
const KERB = { least: -2, most: 4 }; // m from the kerb, the range of the texture's alpha
const LANES = { least: -1, most: 5 }; // lanes from the left edge of the roadway, the range of its red
// By the map's road rank: how black the asphalt still is (the highways are resurfaced, side streets hardly ever), and
// how much traffic keeps to the same tracks in it
const NEWNESS = [0.9, 0.8, 0.45, 0.22, 0.08];
const TRACKS = [0.8, 0.9, 1, 0.9, 0.6];

/**
 * RGBA8, by channel: the lane across the main road here (LANES), how deep the wheel tracks are along it (0 at junctions,
 * where every road has its own), how new the asphalt is, and the distance to the nearest kerb or quay (KERB), which is
 * negative on the pavement. Straight kerbs and lanes come out exactly in between its cells too, being linear.
 */
const roadMap = lazy(() => {
  // The zones side by side, with a few cells in between that carry on what is at their edges
  const GAP = 8, parts = ZONES.map(roadCells);
  const cols = parts.reduce((sum, p) => sum + p.cols + GAP, -GAP), rows = Math.max(...parts.map((p) => p.rows));
  const data = new Uint8Array(cols * rows * 4), texels = new Uint32Array(data.buffer), shifts = [], [{ x0, z0 }] = parts;
  let left = 0;
  parts.forEach((part, k) => {
    const cells = new Uint32Array(part.data.buffer), right = left + part.cols;
    for (let j = 0; j < rows; j++) {
      const at = j * cols, row = Math.min(j, part.rows - 1) * part.cols;
      texels.fill(cells[row], at + Math.max(0, left - GAP / 2), at + left);
      texels.set(cells.subarray(row, row + part.cols), at + left);
      texels.fill(cells[row + part.cols - 1], at + right, at + Math.min(cols, right + GAP / 2));
    }
    if (k) shifts.push({ ...ZONES[k], u: (left - (part.x0 - x0) / ROAD_CELL) / cols, v: -(part.z0 - z0) / ROAD_CELL / rows });
    left = right + GAP;
  });
  return { ...toTexture(data, cols, rows, THREE.RGBAFormat, THREE.UnsignedByteType, ROAD_CELL, x0, z0, true), shifts };
});

function roadCells(zone) {
  const grid = {
    x0: zone.minX, z0: zone.minZ, cell: ROAD_CELL,
    cols: Math.ceil((zone.maxX - zone.minX) / ROAD_CELL), rows: Math.ceil((zone.maxZ - zone.minZ) / ROAD_CELL)
  };
  const { cols, rows } = grid, n = cols * rows;

  // The kerbs
  const reach = KERB.most + ROAD_CELL / 2;
  const kerb = new Float32Array(n).fill(reach);
  for (const { poly } of BLOCKS) fill(grid, [poly], kerb, -reach);
  sharpen(grid, kerb, edgesOf([...BLOCKS.map((b) => b.poly), ...GROUND.flatMap((p) => [p.outer, ...p.holes])]), reach);

  // The main roads: whichever each cell lies deepest in
  const depth = new Float32Array(n).fill(1.35), lane = new Float32Array(n), newness = new Float32Array(n), tracks = new Float32Array(n);
  const owner = new Int32Array(n).fill(-1);
  ROADS.forEach(({ rank, w, oneWay, pts }, road) => {
    if (rank >= NEWNESS.length) return;
    const lanes = !oneWay ? 2 : w < 7.5 ? 1 : w < 9.9 ? 2 : 3; // as in road-network.js
    const wide = Math.min(3.65, w / lanes), half = w / 2;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1];
      cellsBeside(grid, a.x, a.z, b.x, b.z, half * 1.35, (c, along, across, l) => {
        const beyond = Math.max(-along, 0, along - l), deep = Math.sqrt(across * across + beyond * beyond) / half;
        if (deep >= depth[c]) return;
        depth[c] = deep;
        lane[c] = across / wide + lanes / 2;
        newness[c] = NEWNESS[rank];
        tracks[c] = TRACKS[rank];
        owner[c] = road;
      });
    }
  });

  const data = new Uint8Array(n * 4);
  const byte = (v, { least, most }) => Math.round(255 * Math.min(1, Math.max(0, (v - least) / (most - least))));
  for (let j = 0, c = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++, c++) {
      if (owner[c] < 0) {
        data[c * 4 + 3] = kerb[c] === reach ? 255 : kerb[c] === -reach ? 0 : byte(kerb[c], KERB);
        continue;
      }
      // Where the next cell counts its lanes from another line, the filter would run through all of them in between
      const parts = (q) => owner[q] !== owner[c] && Math.abs(lane[q] - lane[c]) > ROAD_CELL / 2.5;
      const seam = (i && parts(c - 1)) || (i + 1 < cols && parts(c + 1)) || (j && parts(c - cols)) || (j + 1 < rows && parts(c + cols));
      data[c * 4] = byte(lane[c], LANES);
      data[c * 4 + 1] = seam ? 0 : Math.round(tracks[c] * 255);
      data[c * 4 + 2] = Math.round(newness[c] * 255);
      data[c * 4 + 3] = byte(kerb[c], KERB);
    }
  }
  return { data, ...grid };
}

// ---------------------------------------------------------------------------------------------------------------------
// The sea
// ---------------------------------------------------------------------------------------------------------------------
const SHORE_CELL = 20;
const SHORE_MARGIN = 2600; // m around the zones: as far as one sees where the water meets the land
const COAST_CELL = 250; // the rest of the country

const countryLand = lazy(() => COUNTRY.land.map(toPolygon));

/**
 * The water around the zones and between them, RGBA16F: metres to the nearest shore (negative on land); what stands there, for its reflection:
 * heights (m) and night lights (about 0.2 for a house, 1 for a tower) times the share of the cell built over, and that
 * share itself, so that all of them can be averaged.
 */
const shoreMap = lazy(() => {
  const x0 = Math.min(...ZONES.map((b) => b.minX)) - SHORE_MARGIN, z0 = Math.min(...ZONES.map((b) => b.minZ)) - SHORE_MARGIN;
  const cols = Math.ceil((Math.max(...ZONES.map((b) => b.maxX)) + SHORE_MARGIN - x0) / SHORE_CELL);
  const rows = Math.ceil((Math.max(...ZONES.map((b) => b.maxZ)) + SHORE_MARGIN - z0) / SHORE_CELL);
  const grid = { x0, z0, cell: SHORE_CELL, cols, rows }, n = cols * rows;
  const land = [...LAND, ...countryLand()];
  const mask = new Uint8Array(n);
  for (const p of land) fill(grid, [p.outer, ...p.holes], mask, 1);
  // (the country's fine outlines meet the coarse ones 1.5 km out with a slit in between: no water)
  for (let c = cols; c < n - cols; c++) if (!mask[c] && ((mask[c - 1] && mask[c + 1]) || (mask[c - cols] && mask[c + cols]))) mask[c] = 1;
  const d = distanceTo(mask, grid, 40);
  sharpen(grid, d, shoreEdges(), 40);

  const height = new Float32Array(n), light = new Float32Array(n), built = new Float32Array(n);
  const stand = (x, z, area, h, glow) => {
    const i = Math.floor((x - x0) / SHORE_CELL), j = Math.floor((z - z0) / SHORE_CELL);
    if (i < 0 || j < 0 || i >= cols || j >= rows) return;
    // spread over as many cells as the building covers
    const share = area / (SHORE_CELL * SHORE_CELL), r = Math.min(3, Math.floor(Math.sqrt(share) / 2));
    const part = Math.min(1, share / (2 * r + 1) ** 2);
    for (let q = Math.max(0, j - r); q <= Math.min(rows - 1, j + r); q++) {
      for (let p = Math.max(0, i - r); p <= Math.min(cols - 1, i + r); p++) {
        height[q * cols + p] += h * part;
        light[q * cols + p] += glow * part;
        built[q * cols + p] += part;
      }
    }
  };
  for (const { minX, maxX, minZ, maxZ, height: h } of REAL_BUILDINGS) {
    stand((minX + maxX) / 2, (minZ + maxZ) / 2, (maxX - minX) * (maxZ - minZ) * 0.8, h, 0.12 + Math.min(h, 200) / 90);
  }
  for (let i = 0; i < COUNTRY.x.length; i++) {
    const h = COUNTRY.h[i];
    stand(COUNTRY.x[i], COUNTRY.z[i], COUNTRY.w[i] * COUNTRY.d[i], h, 0.12 + h / 90);
  }
  for (const { rank, pts } of ROADS) { // the lamps along the main roads
    if (rank > 3) continue;
    for (let k = 0; k + 1 < pts.length; k++) {
      const steps = Math.ceil(Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].z - pts[k].z) / SHORE_CELL);
      for (let s = 0; s < steps; s++) {
        const i = Math.floor((pts[k].x + ((pts[k + 1].x - pts[k].x) * s) / steps - x0) / SHORE_CELL);
        const j = Math.floor((pts[k].z + ((pts[k + 1].z - pts[k].z) * s) / steps - z0) / SHORE_CELL);
        light[j * cols + i] += 0.15;
      }
    }
  }

  const half = THREE.DataUtils.toHalfFloat;
  const data = new Uint16Array(n * 4);
  for (let c = 0; c < n; c++) {
    data[c * 4] = half(Math.min(d[c], 30000));
    data[c * 4 + 1] = half(height[c]);
    data[c * 4 + 2] = half(light[c]);
    data[c * 4 + 3] = half(built[c]);
  }
  return toTexture(data, cols, rows, THREE.RGBAFormat, THREE.HalfFloatType, SHORE_CELL, x0, z0, true);
});

/** The edges of the land that are shore. (Along the zones' borders the country's land overlaps them by 1.5 m.) */
const shoreEdges = lazy(() => edgesOf([...LAND, ...countryLand()].flatMap((p) => [p.outer, ...p.holes]))
  .filter(([a, b]) => !onZoneBorder(a, b, 0, 2)));

/** Metres to the nearest shore over the whole country, R16F, negative on land */
const coastMap = lazy(() => {
  const grid = { x0: -28000, z0: -12000, cell: COAST_CELL, cols: 224, rows: 352 };
  const { x0, z0, cols, rows } = grid;
  const mask = new Uint8Array(cols * rows);
  for (const p of [...LAND, ...countryLand()]) fill(grid, [p.outer, ...p.holes], mask, 1);
  const d = distanceTo(mask, grid, 300);
  sharpen(grid, d, shoreEdges(), 300);
  const data = new Uint16Array(d.length);
  for (let c = 0; c < d.length; c++) data[c] = THREE.DataUtils.toHalfFloat(Math.min(d[c], 30000));
  return toTexture(data, cols, rows, THREE.RedFormat, THREE.HalfFloatType, COAST_CELL, x0, z0, false);
});

export { roadMap, shoreMap, coastMap, KERB, LANES };
