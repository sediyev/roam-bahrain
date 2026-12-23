import { polygonBoxOverlaps } from './building-collision.js';
import { distToSegment } from './polygon.js';
import { STYLE } from './building-styles.js';
import { WALL_KINDS } from './tsl-materials.js';
import { SIGNS, TRADES, GOODS, genericSign, shopCell, cellKey, shopKey, REAL_SHOPS, boardSpan } from './shop-signs.js';

// Shop walls split into equal shops of about 5 m, narrow as those of the souq are: addShopFronts draws each with the
// storefront material, and the canopies and projecting signs (storefront-details.js) hang on the same shops
const shopsAlong = (wallLength) => Math.max(Math.round(wallLength / 5), 1);
// How far a canopy reaches out over the pavement
const AWNING_PROJECTION = 1.4;

// ---------------------------------------------------------------------------------------------------------------------
// Which walls face a street: the map knows no fronts, so they come from the drivable roads around each building
// ---------------------------------------------------------------------------------------------------------------------
const STREET_CELL = 32;
const FRONT_REACH = 14; // farthest a street front stands from its kerb (m): across a forecourt
const SHOP_REACH = 7; // shops stand at the pavement, or behind a strip of parked cars
const SHOP_WALL = 2.8; // shortest wall with a shop front (m)
// Share of the buildings with shops, by the neighbourhood and the street in front: lanes too narrow for traffic to
// pass, residential streets and through roads (unclassified and up). Houses have some on the through roads alone.
const SHOP_SHARE = {
  souq: { lane: 0.95, residential: 0.95, through: 1 },
  old: { lane: 0.25, residential: 0.5, through: 0.9 },
  midrise: { lane: 0, residential: 0.12, through: 0.75 },
  towers: { lane: 0, residential: 0.1, through: 0.35 },
  waterfront: { lane: 0, residential: 0, through: 0.2 },
  suburb: { lane: 0, residential: 0, through: 0.3 },
  house: { lane: 0, residential: 0, through: 0.3 }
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

const NO_SHOPS = new Set([STYLE.glass, STYLE.dark, STYLE.silver, STYLE.hall, STYLE.mosque, STYLE.landmark]);

const ringArea = (ring) => Math.abs(ring.reduce((n, a, i) => {
  const c = ring[(i + 1) % ring.length];
  return n + a.x * c.z - c.x * a.z;
}, 0)) / 2;
const footprintArea = (p) => ringArea(p.outer) - p.holes.reduce((n, ring) => n + ringArea(ring), 0);

// Names a wall by its middle: the same from either end, however its ring winds
const wallKey = (ax, az, bx, bz) => (ax + bx) + ',' + (az + bz);

// The middles of the shops along a wall from a to c
function shopMiddles(a, c, length) {
  const units = shopsAlong(length);
  return Array.from({ length: units }, (_, i) => ({ x: a.x + (c.x - a.x) * (i + 0.5) / units, z: a.z + (c.z - a.z) * (i + 0.5) / units }));
}

/**
 * The outer walls of building b that face a street, by wallKey: { kind, awning, area }. `kind`: WALL_KINDS.shop where
 * the ground floor is let, else `front`, with an entrance (a building away from the streets has it on its longest wall);
 * `awning`: whether something can hang there without reaching over the traffic; `area`: which trades keep shops there
 * (shopAt). `faced`: see createStreetIndex; `district`: city-config.js districtOf its centre; `pick` (0..1) decides
 * whether the building has shops, though a wall with a shop the map knows always has; `builtAt(x, z)`: whether another
 * building stands there.
 */
function streetWalls(b, { faced, district, pick, builtAt }) {
  const walls = new Map();
  let longest = 0, entrance = null;
  // Shops take the ground floor of ordinary buildings of two storeys and up: no halls, malls or office towers
  const area = b.polygons.reduce((n, p) => n + footprintArea(p), 0);
  const quarter = district.id === 'souq' ? 'souq' : district.kind;
  const share = b.height >= 6 && !NO_SHOPS.has(b.style) && area > 20 && area < (b.height < 12 ? 1200 : 4000)
    && (b.style === STYLE.villa ? SHOP_SHARE.house : SHOP_SHARE[quarter]);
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
      const shops = share && street.gap <= SHOP_REACH && length >= SHOP_WALL
        && (pick < share[street.kind] || shopMiddles(a, c, length).some((p) => REAL_SHOPS.has(shopKey(p.x, p.z))));
      walls.set(key, { kind: shops ? WALL_KINDS.shop : WALL_KINDS.front, area: quarter === 'souq' ? 0 : quarter === 'old' ? 1 : 2,
        awning: shops && (street.kind === 'lane' || street.gap >= AWNING_PROJECTION) });
    });
  }
  if (!walls.size && entrance) walls.set(entrance, { kind: WALL_KINDS.front, awning: false });
  return walls;
}

/**
 * Who keeps the shop whose middle on its wall is x, z, so that its front (addShopFronts) and what hangs on it
 * (storefront-details.js) agree. `area`: 0 the souq, 1 the rest of the old town, else elsewhere. `shop` tells shops
 * apart; `sign`: its number in SIGNS; `board`: the colours of its sign (BOARDS); `goods`: what it is full of (GOODS);
 * `closes`: the cityUniforms.uInteriorGlow at which its shutter comes down (0 for the few that stay shut all day, 9 for
 * those open past midnight); `seed` (0..999) decides the rest of its look, and `look` packs the choices for the shader.
 */
function shopAt(x, z, area = 2) {
  const ix = shopCell(x), iz = shopCell(z), shop = cellKey(ix, iz);
  let h = Math.imul(ix, 0x9e3779b1) ^ Math.imul(iz, 0x85ebca77);
  const next = () => {
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  const pick = next(), real = REAL_SHOPS.get(shop), sign = real ?? genericSign(Math.min(area, 2), pick);
  const trade = TRADES[SIGNS[sign].kind];
  const seed = Math.floor(next() * 1000), board = trade.boards[Math.floor(next() * trade.boards.length)];
  // The shutters come down between the evening (1.25) and midnight (1.55), one after another
  const hours = next(), closes = real === undefined && hours > 0.92 ? 0 : hours < trade.late ? 9 : 1.29 + next() * 0.23;
  const { arabic, english } = SIGNS[sign], open = next() < trade.open * (area === 0 ? 1 : 0.6);
  // Packed for the storefront material: goods, board, whether the shop is open to the street and the sign has one line
  const look = trade.goods + 8 * board + (open ? 128 : 0) + (arabic && english ? 0 : 256);
  return { shop, sign, seed, board, goods: trade.goods, look, closes };
}

/**
 * Adds the fronts of the shops on the wall from a to b (left to right seen from the street, nx, nz its outward normal)
 * to the storefront mesh `cell`, up to `top`: a quad for the wall and a sign board standing out from it, each in its
 * depth. `shopWall`: metres from the shop's left end, its width, the top of its front, and the part: 0 the wall, 1 to 2
 * up the face of the board, 3 to 4 out along its underside, 5 its other sides; `shop`: seed, sign, look and closing.
 */
function addShopFronts(cell, a, b, nx, nz, top, area) {
  const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz), units = shopsAlong(length), width = length / units;
  const tx = dx / length, tz = dz / length;
  const shops = shopMiddles(a, b, length).map((p) => shopAt(p.x, p.z, area));
  const depth = (shop) => shop ? 0.14 + (shop.seed % 5) * 0.05 : 0;
  shops.forEach((shop, unit) => {
    const { seed, sign, look, closes } = shop;
    // A corner of a face with the normal mx, my, mz: metres along, up and out of the wall
    const corner = (mx, my, mz, u, y, out, part) => {
      const s = unit * width + u;
      cell.positions.push(a.x + tx * s + nx * out, y, a.z + tz * s + nz * out);
      cell.normals.push(mx, my, mz);
      cell.walls.push(u, width, top, part);
      cell.shops.push(seed, sign, look, closes);
    };
    // From the lower left corner of a face, seen from outside, to its upper right one
    const face = (mx, my, mz, u0, y0, out0, part0, u1, y1, out1, part1, flat) => {
      const o = cell.positions.length / 3;
      corner(mx, my, mz, u0, y0, out0, part0);
      corner(mx, my, mz, u1, y0, flat ? out0 : out1, part0);
      corner(mx, my, mz, u0, y1, flat ? out1 : out0, part1);
      corner(mx, my, mz, u1, y1, out1, part1);
      cell.indices.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
    };
    const [low, high] = boardSpan(top, seed % 3), out = depth(shop), w = width;
    face(nx, 0, nz, 0, 0.22, 0, 0, w, top, 0, 0);
    face(nx, 0, nz, 0, low, out, 1, w, high, out, 2);
    face(0, -1, 0, 0, low, 0, 3, w, low, out, 4, true);
    face(0, 1, 0, 0, high, out, 5, w, high, 0, 5, true);
    // The end of a board shows where the next one is not as deep
    if (out > depth(shops[unit - 1])) face(-tx, 0, -tz, 0, low, 0, 5, 0, high, out, 5);
    if (out > depth(shops[unit + 1])) face(tx, 0, tz, w, low, out, 5, w, high, 0, 5);
  });
}

function boxCorners(x, z, w, d, cs, sn) {
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([u, v]) =>
    ({ x: x + u * cs + v * sn, z: z - u * sn + v * cs }));
}

// The canopies and projecting signs of the shops on b.walls (streetWalls). `groundFloor`: the height of the building's shop
// fronts. Returns the space the canopies take up, for the neighbours'. What stands on the roofs and hangs on the upper
// walls: roof-placements.js.
function addBuildingDetails(b, detail, { rand, neighbours, groundFloor }) {
  const streetReserves = [];
  const edges = b.polygons.flatMap((polygon) => polygon.outer.map((a, i, ring) => {
    const c = ring[(i + 1) % ring.length], dx = c.x - a.x, dz = c.z - a.z;
    const length = Math.hypot(dx, dz);
    return { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2, nx: dz / length, nz: -dx / length, length, polygon, a, c,
      wall: b.walls.get(wallKey(a.x, a.z, c.x, c.z)) };
  })).filter((edge) => edge.length >= 4).sort((a, b) => b.length - a.length);
  if (!edges.length || b.height < 6) return streetReserves;

  function blocked(x, z, w, d, cs, sn) {
    return neighbours.some((r) => r.polygons.some((p) => polygonBoxOverlaps(p, x, z, w / 2, d / 2, cs, sn)));
  }

  let count = 0;
  for (const e of edges) {
    if (!e.wall?.awning) continue;
    const d = e.length / shopsAlong(e.length) - 0.45, most = e.wall.area === 0 ? 10 : 6, cs = e.nx, sn = -e.nz;
    for (const { x, z } of shopMiddles(e.a, e.c, e.length)) {
      if (rand() > (e.wall.area === 0 ? 0.6 : 0.4)) continue;
      if (count >= most) break;
      // Keep them clear of the walls and canopies across a narrow lane
      if (blocked(x + e.nx * 1.25, z + e.nz * 1.25, 2.4, d + 0.4, cs, sn)) continue;
      // A canopy over the sign board, as wide as the shop, with or without a sign that sticks out under it at one end;
      // x/z is the centre of its footprint
      const w = AWNING_PROJECTION, shop = shopAt(x, z, e.wall.area), form = rand();
      const canopy = form < 0.45 ? 'steel' : form < 0.72 ? 'cloth' : null;
      const item = {
        x: x + e.nx * w / 2, y: groundFloor + 0.3, z: z + e.nz * w / 2, w, d, ry: Math.atan2(sn, cs), ...shop, canopy,
        colorIdx: Math.floor(rand() * 8), blade: !canopy || rand() < 0.4 ? (rand() < 0.5 ? -1 : 1) : 0,
        // Lamps and cloth hang from the canopies of the souq
        hangs: canopy && e.wall.area === 0 && (shop.goods === GOODS.lamps || shop.goods === GOODS.cloth)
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
    if (count >= most) break;
  }
  return streetReserves;
}

export { createStreetIndex, streetWalls, wallKey, addBuildingDetails, addShopFronts, boxCorners, shopsAlong, shopMiddles, shopAt,
  AWNING_PROJECTION };
