import { polygonContains, polygonBoxOverlaps } from './building-collision.js';
import { distToSegment } from './polygon.js';
import { STYLE } from './building-styles.js';
import { WALL_KINDS } from './tsl-materials.js';

// Shop walls split into equal shops of about 7.5 m: building-footprints.js draws each with the storefront material,
// and the awnings hang on the same shops
const shopsAlong = (wallLength) => Math.max(Math.round(wallLength / 7.5), 1);
// How far an awning reaches out over the sidewalk
const AWNING_PROJECTION = 1.4;

// ---------------------------------------------------------------------------------------------------------------------
// Which walls face a street: the map knows no fronts, so they come from the drivable roads around each building
// ---------------------------------------------------------------------------------------------------------------------
const STREET_CELL = 32;
const FRONT_REACH = 14; // farthest a street front stands from its kerb (m): across a forecourt
const SHOP_REACH = 5; // shops stand at the sidewalk
const SHOP_WALL = 3; // shortest wall with a shop front (m)
// Share of the buildings with shops, by the neighbourhood and the street in front: lanes too narrow for traffic to
// pass, residential streets and through roads (unclassified and up)
const SHOP_SHARE = {
  souq: { lane: 0.85, residential: 0.85, through: 0.95 },
  old: { lane: 0.25, residential: 0.4, through: 0.75 },
  midrise: { lane: 0, residential: 0.2, through: 0.7 }
};

/**
 * Finds the street a wall looks onto. `roadGraph`: GEO.roadGraph, `roads`: city-config.js ROADS (for their ranks).
 * Returns faced(x, z, nx, nz): the nearest street in front of the wall's middle (x, z) with the outward normal
 * (nx, nz): { gap, kind }, `gap` the metres from the wall to its kerb, or null beyond FRONT_REACH.
 */
function createStreetIndex({ nodes, links, names }, roads) {
  const ranks = new Map();
  for (const { name, rank } of roads) if (name) ranks.set(name, Math.min(rank, ranks.get(name) ?? Infinity));
  const cells = new Map();
  for (const [a, b, name, width, lanes, , inner] of links) {
    const rank = ranks.get(names[name]) ?? (width >= 8 ? 5 : 6);
    const kind = !lanes ? 'lane' : rank <= 5 ? 'through' : 'residential';
    const line = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    const reach = width / 2 + FRONT_REACH;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const [ax, az, bx, bz] = line.slice(i, i + 4);
      const segment = { ax, az, bx, bz, half: width / 2, kind };
      const x1 = (Math.max(ax, bx) + reach) / STREET_CELL, z1 = (Math.max(az, bz) + reach) / STREET_CELL;
      for (let ix = Math.floor((Math.min(ax, bx) - reach) / STREET_CELL); ix <= x1; ix++) {
        for (let iz = Math.floor((Math.min(az, bz) - reach) / STREET_CELL); iz <= z1; iz++) {
          const key = ix * 100000 + iz;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(segment);
        }
      }
    }
  }
  return (x, z, nx, nz) => {
    let street = null, gap = FRONT_REACH;
    for (const s of cells.get(Math.floor(x / STREET_CELL) * 100000 + Math.floor(z / STREET_CELL)) || []) {
      const d = distToSegment(x, z, s.ax, s.az, s.bx, s.bz) - s.half;
      if (d >= gap) continue;
      // In front of the wall: from a little way out, the street is closer by most of that way
      if (distToSegment(x + nx, z + nz, s.ax, s.az, s.bx, s.bz) - s.half > d - 0.7) continue;
      gap = d;
      street = s;
    }
    return street && { gap: Math.max(0, gap), kind: street.kind };
  };
}

const OFFICE_TOWERS = new Set([STYLE.glass, STYLE.dark, STYLE.silver, STYLE.hall, STYLE.mosque, STYLE.landmark]);

const ringArea = (ring) => Math.abs(ring.reduce((n, a, i) => {
  const c = ring[(i + 1) % ring.length];
  return n + a.x * c.z - c.x * a.z;
}, 0)) / 2;
const footprintArea = (p) => ringArea(p.outer) - p.holes.reduce((n, ring) => n + ringArea(ring), 0);

// Names a wall by its middle: the same from either end, however its ring winds
const wallKey = (ax, az, bx, bz) => (ax + bx) + ',' + (az + bz);

/**
 * The outer walls of building b that face a street, by wallKey: { kind, awning }. `kind`: WALL_KINDS.shop where the
 * ground floor is let, else `front`, with an entrance (a building away from the streets has it on its longest wall);
 * `awning`: whether one can hang there without reaching over the traffic. `faced`: see createStreetIndex;
 * `district`: city-config.js districtOf its centre; `pick` (0..1) decides whether the building has shops;
 * `builtAt(x, z)`: whether another building stands there.
 */
function streetWalls(b, { faced, district, pick, builtAt }) {
  const walls = new Map();
  let longest = 0, entrance = null;
  // Shops take the ground floor of ordinary buildings of two storeys and up: no villas (low, off the through roads),
  // halls, malls or office towers
  const area = b.polygons.reduce((n, p) => n + footprintArea(p), 0);
  const share = b.height >= 6 && !OFFICE_TOWERS.has(b.style) && area > 30 && area < (b.height < 12 ? 1200 : 4000)
    && SHOP_SHARE[district.id === 'souq' ? 'souq' : district.kind];
  const villa = district.kind !== 'old' && b.height < 9;
  for (const { outer } of b.polygons) {
    outer.forEach((a, i) => {
      const c = outer[(i + 1) % outer.length], dx = c.x - a.x, dz = c.z - a.z, length = Math.hypot(dx, dz);
      if (length < 1.5) return;
      const key = wallKey(a.x, a.z, c.x, c.z);
      if (length > longest) { longest = length; entrance = key; }
      const x = (a.x + c.x) / 2, z = (a.z + c.z) / 2, nx = dz / length, nz = -dx / length;
      const street = faced(x, z, nx, nz);
      if (!street) return;
      for (let d = 1; d < street.gap; d += 3) if (builtAt(x + nx * d, z + nz * d)) return;
      const shops = share && street.gap <= SHOP_REACH && length >= SHOP_WALL && pick < share[street.kind]
        && !(villa && street.kind !== 'through');
      walls.set(key, { kind: shops ? WALL_KINDS.shop : WALL_KINDS.front,
        awning: shops && (street.kind === 'lane' || street.gap >= AWNING_PROJECTION) });
    });
  }
  if (!walls.size && entrance) walls.set(entrance, { kind: WALL_KINDS.front, awning: false });
  return walls;
}

// Who keeps the shop centred at x, z on its wall, so that its storefront (building-footprints.js) and the awning hung
// on it (storefront-details.js) agree. `shop` tells shops apart (their middles on a quarter-metre grid), `namePick`
// (0..1) chooses the name, `seed` (0..999) the rest of the look, and lit shops keep their lights on day and night while
// the others pull their roll-down gates in the evening. `namePick` sits in the middle of one of 4096 bins, so the
// shader's float maths picks the same name as JS.
function shopAt(x, z) {
  const ix = Math.round(x * 4), iz = Math.round(z * 4);
  let h = Math.imul(ix, 0x9e3779b1) ^ Math.imul(iz, 0x85ebca77);
  const next = () => {
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  return { shop: ix + ',' + iz, namePick: (Math.floor(next() * 4096) + 0.5) / 4096, seed: Math.floor(next() * 1000),
    lit: next() < 0.72 };
}

function boxCorners(x, z, w, d, cs, sn) {
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([u, v]) =>
    ({ x: x + u * cs + v * sn, z: z - u * sn + v * cs }));
}

// Corners alone miss concave notches and holes enclosed by the rectangle.
function containsBox(polygon, x, z, w, d, cs, sn) {
  if (!boxCorners(x, z, w, d, cs, sn).every((p) => polygonContains(polygon, p.x, p.z))) return false;
  const hx = w / 2, hz = d / 2;
  for (const ring of [polygon.outer, ...polygon.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const ax = (a.x - x) * cs - (a.z - z) * sn, az = (a.x - x) * sn + (a.z - z) * cs;
      const bx = (b.x - x) * cs - (b.z - z) * sn, bz = (b.x - x) * sn + (b.z - z) * cs;
      if (Math.abs(ax) < hx && Math.abs(az) < hz) return false;
      for (const u of [-hx, hx]) {
        const t = (u - ax) / (bx - ax);
        if (t >= 0 && t <= 1 && Math.abs(az + (bz - az) * t) < hz) return false;
      }
      for (const v of [-hz, hz]) {
        const t = (v - az) / (bz - az);
        if (t >= 0 && t <= 1 && Math.abs(ax + (bx - ax) * t) < hx) return false;
      }
    }
  }
  return true;
}

// Roof ledges and air conditioners, and the awnings of the shops on b.walls (streetWalls). `groundFloor`: the height of
// the building's shop fronts, the top of its storefronts. Returns the space the awnings take up, for the neighbours'.
function addBuildingDetails(b, detail, { masonry, rand, neighbours, groundFloor }) {
  const roofY = b.height + 0.22;
  const streetReserves = [];
  const edges = b.polygons.flatMap((polygon) => polygon.outer.map((a, i, ring) => {
    const c = ring[(i + 1) % ring.length], dx = c.x - a.x, dz = c.z - a.z;
    const length = Math.hypot(dx, dz);
    return { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2, nx: dz / length, nz: -dx / length, length, polygon,
      awning: b.walls.get(wallKey(a.x, a.z, c.x, c.z))?.awning };
  })).filter((edge) => edge.length >= 4).sort((a, b) => b.length - a.length);
  if (!edges.length || b.height < 6) return streetReserves;

  function blocked(x, z, w, d, cs, sn, roof = false) {
    return neighbours.some((r) => (!roof || (r.polygons !== b.polygons && (r.height ?? Infinity) > roofY - 0.1))
      && r.polygons.some((p) => polygonBoxOverlaps(p, x, z, w / 2, d / 2, cs, sn)));
  }

  if (masonry) {
    for (const e of edges.slice(0, 16)) {
      const x = e.x - e.nx * 0.1, z = e.z - e.nz * 0.1;
      const cs = -e.nz, sn = -e.nx;
      if (blocked(x, z, e.length - 0.1, 0.65, cs, sn, true)) continue;
      detail.cornices.push({ x, y: roofY, z, w: e.length - 0.1, h: 0.55, d: 0.65, ry: Math.atan2(sn, cs) });
    }
  }

  const polygon = b.polygons.reduce((a, c) => footprintArea(a) > footprintArea(c) ? a : c);
  const edge = edges.find((e) => e.polygon === polygon);
  if (edge) {
    const cs = -edge.nz, sn = -edge.nx, ry = Math.atan2(sn, cs);
    const us = polygon.outer.map((p) => (p.x - b.cx) * cs - (p.z - b.cz) * sn);
    const vs = polygon.outer.map((p) => (p.x - b.cx) * sn + (p.z - b.cz) * cs);
    const minU = Math.min(...us), maxU = Math.max(...us), minV = Math.min(...vs), maxV = Math.max(...vs);
    const occupied = [];
    function roofSpot(w, d) {
      if (maxU - minU < w + 1 || maxV - minV < d + 1) return null;
      for (let i = 0; i < 8; i++) {
        const u = minU + w / 2 + 0.5 + rand() * (maxU - minU - w - 1);
        const v = minV + d / 2 + 0.5 + rand() * (maxV - minV - d - 1);
        const x = b.cx + u * cs + v * sn, z = b.cz - u * sn + v * cs;
        if (!containsBox(polygon, x, z, w + 0.6, d + 0.6, cs, sn) || blocked(x, z, w, d, cs, sn, true)
          || occupied.some((p) => polygonBoxOverlaps(p, x, z, w / 2 + 0.3, d / 2 + 0.3, cs, sn))) continue;
        occupied.push({ outer: boxCorners(x, z, w, d, cs, sn), holes: [] });
        return { x, y: roofY, z, ry };
      }
      return null;
    }
    if (rand() < 0.35) {
      const w = 2.4 + rand() * 2.6, d = 2.4 + rand() * 2.6, spot = roofSpot(w, d);
      if (spot) detail.hvacUnits.push({ ...spot, w, d, h: masonry ? 2.4 : 3.4 });
    }
  }

  let count = 0;
  for (const e of edges) {
    if (!e.awning) continue;
    const units = shopsAlong(e.length), unit = e.length / units;
    for (let i = 0; i < units && count < 4; i++) {
      if (rand() > 0.3) continue;
      const u = (i + 0.5) * unit - e.length / 2, d = Math.min(8.5, unit - 0.5);
      const x = e.x - e.nz * u, z = e.z + e.nx * u, cs = e.nx, sn = -e.nz;
      // Keep them clear of the walls and awnings across a narrow lane
      if (blocked(x + e.nx * 1.25, z + e.nz * 1.25, 2.4, d + 0.4, cs, sn)) continue;
      // A shed awning hung at the top of the shop front, as wide as the shop; x/z is the centre of its footprint
      const w = AWNING_PROJECTION;
      const item = {
        x: x + e.nx * w / 2, y: groundFloor - 0.05, z: z + e.nz * w / 2, w, d, ry: Math.atan2(sn, cs), ...shopAt(x, z),
        colorIdx: Math.floor(rand() * 8), stripes: rand() < 0.25, backlit: rand() < 0.35,
        // Half of them also hang a projecting blade sign at one end of the shop
        blade: rand() < 0.5 ? (rand() < 0.5 ? -1 : 1) : 0
      };
      detail.awnings.push(item);
      const outer = boxCorners(item.x, item.z, item.w, item.d, cs, sn);
      const xs = outer.map((p) => p.x), zs = outer.map((p) => p.z);
      const reserve = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs),
        height: 0, polygons: [{ outer, holes: [] }] };
      streetReserves.push(reserve);
      neighbours.push(reserve);
      count++;
    }
    if (count === 4) break;
  }
  return streetReserves;
}

export { createStreetIndex, streetWalls, wallKey, addBuildingDetails, shopsAlong, shopAt, AWNING_PROJECTION };
