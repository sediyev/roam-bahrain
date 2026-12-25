import { polygonContains, polygonBoxOverlaps } from './building-collision.js';
import { polygonArea } from './polygon.js';
import { STYLE } from './building-styles.js';
import { wallKey } from './building-details.js';

// What stands on the roofs and hangs on the walls of every building, by its style: parapets, stair rooms, water tanks,
// dishes, cooling units, clotheslines, balconies and timber bays, and the domes and minarets of the mosques. Only
// places and sizes: roof-details.js turns them into geometry.
//
// A placement is { x, y, z, w, d, h, ry }: the middle of its foot, and its size along its own x and z axes, turned by
// ry like an Object3D. On a wall, x points outward and w is how far it reaches out.

const PARAPET_THICKNESS = 0.2;
const OVER_THE_SIDEWALK = 3; // nothing on the walls hangs lower (m)
const OVER_THE_ROAD = 3.5; // nor, where it may reach out over traffic, than this
// Compass bearings of the satellites the dishes look at, seen from Bahrain: most are at 26 degrees east (Arabsat), the
// others further west (13 east, 7 west)
const SATELLITES = [226, 226, 226, 240, 253];

// How often and how much, by style. A single number is a chance or share. `parapet`: height from .. to (m); `roomSize`:
// width, depth and height from .. to of a stair or lift room; what comes in numbers: least, most and the roof area (m2)
// that adds one more.
const RECIPES = {
  [STYLE.villa]: { parapet: [0.9, 1.1], room: 0.72, roomSize: [2.2, 3, 2.6, 3.8, 2.3, 2.6],
    tanks: [0.8, 1.6, 260], dishes: [0, 1.4, 420], units: [0, 1.6, 240], wallUnits: 0.14, laundry: 0.14, shade: 0.1 },
  [STYLE.old]: { parapet: [0.95, 1.2], room: 0.6, roomSize: [2.1, 2.9, 2.5, 3.8, 2.3, 2.6],
    tanks: [0.6, 1.8, 190], dishes: [0, 1.5, 230], units: [0, 2, 180], wallUnits: 0.24, laundry: 0.2, shade: 0.16,
    balconies: 0.26, bays: 0.16 },
  [STYLE.flats]: { parapet: [1, 1.2], room: 0.96, roomSize: [2.8, 4.2, 4, 6, 2.7, 3.4],
    tanks: [1, 2.4, 210], dishes: [1, 2, 210], units: [1, 3, 140], wallUnits: 0.18, laundry: 0.16, shade: 0.08,
    balconies: 0.55 },
  [STYLE.office]: { parapet: [0.9, 1.2], room: 0.9, roomSize: [3.4, 5, 4, 6.5, 3, 3.8],
    tanks: [0, 2, 400], dishes: [0, 1, 500], chillers: [1, 2, 260], wallUnits: 0.05, frame: 0.2 },
  [STYLE.tower]: { parapet: [1.1, 1.3], room: 1, roomSize: [4, 6.5, 5, 8, 3.2, 4.4],
    tanks: [0, 2, 300], dishes: [0, 1, 400], chillers: [1, 3, 220], frame: 0.14 },
  [STYLE.glass]: { parapet: [0.7, 0.9], room: 1, roomSize: [4, 7, 5, 9, 3, 4.2], chillers: [2, 3, 200] },
  [STYLE.dark]: { parapet: [0.7, 0.9], room: 1, roomSize: [4, 7, 5, 9, 3, 4.2], chillers: [2, 3, 200] },
  [STYLE.silver]: { parapet: [0.9, 1.1], room: 1, roomSize: [4, 6.5, 5, 8, 3, 4.2], chillers: [1, 3, 220], frame: 0.1 },
  [STYLE.hall]: { parapet: [0.9, 1.2], room: 0.6, roomSize: [3, 5, 4, 6, 2.6, 3.4], tanks: [0, 2, 900], chillers: [1, 2, 420] },
  [STYLE.mosque]: { parapet: [0.8, 0.9], units: [0, 2, 300] }
};
const MOST = { tanks: 10, dishes: 8, units: 14, chillers: 14 };
const UNIT = { w: 0.34, d: 0.84, h: 0.6 }; // the outdoor unit of a split air conditioner

// Is the whole box inside the polygon? It is if its middle is and no wall runs through it, which corners alone would miss:
// a concave notch, or a courtyard smaller than the box.
function containsBox(polygon, x, z, w, d, cs, sn) {
  if (!polygonContains(polygon, x, z)) return false;
  const hx = w / 2, hz = d / 2;
  for (let r = -1; r < polygon.holes.length; r++) {
    const ring = r < 0 ? polygon.outer : polygon.holes[r];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j].x - x) * cs - (ring[j].z - z) * sn, az = (ring[j].x - x) * sn + (ring[j].z - z) * cs;
      const bx = (ring[i].x - x) * cs - (ring[i].z - z) * sn, bz = (ring[i].x - x) * sn + (ring[i].z - z) * cs;
      if (Math.max(ax, bx) <= -hx || Math.min(ax, bx) >= hx || Math.max(az, bz) <= -hz || Math.min(az, bz) >= hz) continue;
      // Which stretch of the wall lies between the box's sides, then between its ends?
      const dx = bx - ax, dz = bz - az;
      let lo = 0, hi = 1;
      for (const [half, start, along] of [[hx, ax, dx], [hz, az, dz]]) {
        if (!along) continue;
        const s = (-half - start) / along, t = (half - start) / along;
        lo = Math.max(lo, Math.min(s, t));
        hi = Math.min(hi, Math.max(s, t));
      }
      if (hi > lo) return false;
    }
  }
  return true;
}

// Do two boxes { x, z, hx, hz, cs, sn } (middle, half sizes, cosine & sine of the turn) come nearer than `gap`? By the
// sides of both: they are apart if one of those four directions tells them apart.
function boxesMeet(a, b, gap) {
  const dx = b.x - a.x, dz = b.z - a.z, reach = a.hx + a.hz + b.hx + b.hz + gap;
  if (dx * dx + dz * dz > reach * reach) return false;
  const c = Math.abs(a.cs * b.cs + a.sn * b.sn), s = Math.abs(a.sn * b.cs - a.cs * b.sn);
  return Math.abs(dx * a.cs - dz * a.sn) < a.hx + gap + b.hx * c + b.hz * s
    && Math.abs(dx * a.sn + dz * a.cs) < a.hz + gap + b.hx * s + b.hz * c
    && Math.abs(dx * b.cs - dz * b.sn) < b.hx + gap + a.hx * c + a.hz * s
    && Math.abs(dx * b.sn + dz * b.cs) < b.hz + gap + a.hx * s + a.hz * c;
}

// Do any of `list` ({ polygons, x0, x1, z0, z1 }, see buildings.js addReserve) reach into the box?
function hits(list, x, z, w, d, cs, sn) {
  const r = Math.hypot(w, d) / 2;
  return list.some((n) => !(n.x0 > x + r || n.x1 < x - r || n.z0 > z + r || n.z1 < z - r)
    && n.polygons.some((p) => polygonBoxOverlaps(p, x, z, w / 2, d / 2, cs, sn)));
}

/** The rings of a polygon wound so that (dz, -dx) of every edge points away from the building, into a courtyard too */
function wallRings({ outer, holes }) {
  return [outer, ...holes].map((ring, i) => ((polygonArea(ring) > 0) === (i === 0) ? ring : [...ring].reverse()));
}

/**
 * The parapet around a polygon: its stretches { a, b, ia, ib, nx, nz }, from outer corner a to b along the wall and from
 * ia to ib along its inner face, `thickness` further in, mitred at the corners. The stretches `covered(a, b)` by the wall
 * of a taller neighbour are left out, and the ones beside them run on into that wall.
 */
function parapetStretches(polygon, covered = () => false, thickness = PARAPET_THICKNESS) {
  const stretches = [];
  for (const ring of wallRings(polygon)) {
    const pts = ring.filter((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return p.x !== q.x || p.z !== q.z;
    });
    const n = pts.length;
    if (n < 3) continue;
    const edges = pts.map((a, i) => {
      const b = pts[(i + 1) % n], length = Math.hypot(b.x - a.x, b.z - a.z);
      return { a, b, nx: (b.z - a.z) / length, nz: (a.x - b.x) / length, t: covered(a, b) ? 0 : thickness };
    });
    // The inner corner between two edges: where the lines at their depths meet, no further in than a blunt mitre
    const corner = (e, f, own) => {
      const p = f.a, det = e.nx * f.nz - e.nz * f.nx;
      if (Math.abs(det) < 0.08) return { x: p.x - own.nx * own.t, z: p.z - own.nz * own.t };
      let x = (e.nz * f.t - f.nz * e.t) / det, z = (f.nx * e.t - e.nx * f.t) / det;
      const far = Math.hypot(x, z) / (3 * thickness);
      if (far > 1) { x /= far; z /= far; }
      return { x: p.x + x, z: p.z + z };
    };
    edges.forEach((e, i) => {
      if (!e.t) return;
      const ia = corner(edges[(i + n - 1) % n], e, e), ib = corner(e, edges[(i + 1) % n], e);
      stretches.push({ a: e.a, b: e.b, ia, ib, nx: e.nx, nz: e.nz });
    });
  }
  return stretches;
}

/** The middle of the widest place in a polygon { x, z, r }: how far it is from the nearest wall, on a metre grid */
function widestPlace(polygon) {
  const xs = polygon.outer.map((p) => p.x), zs = polygon.outer.map((p) => p.z);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const best = { x: 0, z: 0, r: 0 };
  const step = Math.max(1, Math.hypot(maxX - minX, maxZ - minZ) / 60);
  for (let x = minX + step / 2; x < maxX; x += step) {
    for (let z = minZ + step / 2; z < maxZ; z += step) {
      if (!polygonContains(polygon, x, z)) continue;
      let r = Infinity;
      for (const ring of [polygon.outer, ...polygon.holes]) {
        for (let i = 0, j = ring.length - 1; i < ring.length && r > best.r; j = i++) {
          const a = ring[j], b = ring[i], dx = b.x - a.x, dz = b.z - a.z;
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
          r = Math.min(r, Math.hypot(a.x + dx * t - x, a.z + dz * t - z));
        }
      }
      if (r > best.r) Object.assign(best, { x, z, r });
    }
  }
  return best;
}

/**
 * The free room on the roof of `polygon` at height `top`, beside its parapet and the parts of `taller` buildings that
 * stand on it. Every place given out is taken from then on: { x, y, z, w, d, ry } or null.
 */
function roofPlan(polygon, top, taller, rand) {
  const walls = wallRings({ outer: polygon.outer, holes: [] })[0].map((a, i, ring) => {
    const c = ring[(i + 1) % ring.length], length = Math.hypot(c.x - a.x, c.z - a.z) || 1;
    return { a, c, length, nx: (c.z - a.z) / length, nz: (a.x - c.x) / length };
  });
  const taken = [];
  const take = (x, z, w, d, cs, sn) => taken.push({ x, z, hx: w / 2, hz: d / 2, cs, sn });
  const spot = { x: 0, z: 0, hx: 0, hz: 0, cs: 1, sn: 0 };
  // Is there room for a w x d box at (x, z), `gap` from all that stands there already?
  const free = (x, z, w, d, cs, sn, gap = 0.3) => {
    if (!containsBox(polygon, x, z, w + 0.5, d + 0.5, cs, sn) || hits(taller, x, z, w + 0.4, d + 0.4, cs, sn)) return false;
    Object.assign(spot, { x, z, hx: w / 2, hz: d / 2, cs, sn });
    return !taken.some((p) => boxesMeet(p, spot, gap));
  };
  const put = (x, z, w, d, ry, gap) => {
    const cs = Math.cos(ry), sn = Math.sin(ry);
    if (!free(x, z, w, d, cs, sn, gap)) return null;
    take(x, z, w, d, cs, sn);
    return { x, y: top, z, w, d, ry };
  };

  // Square to the longest wall
  const longest = walls.reduce((p, q) => (q.length > p.length ? q : p));
  const cs = -longest.nz, sn = -longest.nx, ry = Math.atan2(sn, cs);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of polygon.outer) {
    const u = p.x * cs - p.z * sn, v = p.x * sn + p.z * cs;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  return {
    walls, ry, take, free, put,
    // Along the inside of a wall, w across it and d along it, the x axis pointing out over the parapet
    byWall(w, d, tries = 6, gap = 0.3) {
      for (let i = 0; i < tries; i++) {
        const wall = walls[Math.floor(rand() * walls.length)];
        if (wall.length < d + 0.6) continue;
        const s = 0.3 + d / 2 + rand() * (wall.length - d - 0.6), inset = w / 2 + 0.26;
        const place = put(wall.a.x - wall.nz * s - wall.nx * inset, wall.a.z + wall.nx * s - wall.nz * inset, w, d,
          Math.atan2(-wall.nz, wall.nx), gap);
        if (place) return place;
      }
      return null;
    },
    anywhere(w, d, tries = 8, gap = 0.3) {
      if (maxU - minU < w + 0.6 || maxV - minV < d + 0.6) return null;
      for (let i = 0; i < tries; i++) {
        const u = minU + w / 2 + 0.3 + rand() * (maxU - minU - w - 0.6), v = minV + d / 2 + 0.3 + rand() * (maxV - minV - d - 0.6);
        const place = put(u * cs + v * sn, v * cs - u * sn, w, d, ry, gap);
        if (place) return place;
      }
      return null;
    }
  };
}

/**
 * Everything on building b ({ polygons, height, style, walls }: see buildings.js). `neighbours`: what else takes up
 * room around it ({ polygons, height }, b's own polygons among them), `storey`: the height of its storeys,
 * `street(x, z, nx, nz)`: see building-details.js createStreetIndex, `rand`: its random numbers.
 */
function placeFixtures(b, { neighbours, storey, street, rand }) {
  const top = b.height + 0.22;
  const found = { top, parapet: 0, stretches: [], merlons: false, rooms: [], frames: [], shades: [], tanks: [], dishes: [], units: [],
    chillers: [], balconies: [], bays: [], laundry: [], dome: null, minaret: null };
  const recipe = RECIPES[b.style];
  if (!recipe) return found;
  const taller = neighbours.filter((n) => n.polygons !== b.polygons && n.height > top - 0.1);
  const areas = b.polygons.map(({ outer, holes }) =>
    Math.abs(polygonArea(outer)) - holes.reduce((sum, ring) => sum + Math.abs(polygonArea(ring)), 0));
  const area = Math.max(...areas), main = b.polygons[areas.indexOf(area)];

  // Sheds and kiosks only get an upstand round the roof, the battlements go on mosques and now and then on an old house
  const shed = area < 16 || b.height < 3;
  found.parapet = shed ? 0.3 : recipe.parapet[0] + rand() * (recipe.parapet[1] - recipe.parapet[0]);
  found.merlons = b.style === STYLE.mosque || (b.style === STYLE.old && !shed && rand() < 0.015);
  const higher = taller.filter((n) => n.height >= top + found.parapet - 0.05);
  const covered = (a, c) => {
    if (!higher.length) return false;
    const dx = c.x - a.x, dz = c.z - a.z, length = Math.hypot(dx, dz), n = Math.max(2, Math.ceil(length / 1.5));
    for (let i = 0; i <= n; i++) {
      const s = 0.1 + (length - 0.2) * i / n;
      const x = a.x + (dx * s + dz * 0.3) / length, z = a.z + (dz * s - dx * 0.3) / length;
      if (!higher.some((r) => r.polygons.some((p) => polygonContains(p, x, z)))) return false;
    }
    return true;
  };
  for (const polygon of b.polygons) found.stretches.push(...parapetStretches(polygon, covered));
  if (shed) return found;

  const roof = roofPlan(main, top, taller, rand);
  if (b.style === STYLE.mosque) placeMosque(found, b, roof, { main, area, taller, street });
  placeOnRoof(found, b, roof, recipe, area, rand);
  if (recipe.wallUnits || recipe.balconies || recipe.bays) placeOnWalls(found, b, recipe, { neighbours, storey, street, rand });
  return found;
}

function placeOnRoof(found, b, roof, recipe, area, rand) {
  const { top } = found;
  const between = (a, c) => a + rand() * (c - a);
  // How many of `what` this roof carries
  const count = (what) => {
    if (!recipe[what]) return 0;
    const [least, most, per] = recipe[what];
    return Math.min(MOST[what], Math.round(between(least, most) + area / per * between(0.4, 1)));
  };
  // Calls make(x, z) for `n` things side by side, `pitch` apart along the z axis of one place
  const row = (place, n, pitch, make) => {
    for (let i = 0; i < n; i++) {
      const s = (i - (n - 1) / 2) * pitch;
      make(place.x + Math.sin(place.ry) * s, place.z + Math.cos(place.ry) * s);
    }
  };

  // Stair rooms, one to a part of a large roof. Stairs come up along an outer wall more often than not, the machine
  // rooms of lifts in the middle
  if (recipe.roomSize && area >= 34 && rand() < recipe.room) {
    for (let left = Math.min(4, 1 + Math.floor(area / 420 * between(0.6, 1))); left > 0; left--) {
      const [w0, w1, d0, d1, h0, h1] = recipe.roomSize, h = between(h0, h1);
      let w = between(w0, w1), d = between(d0, d1), spot = null;
      for (let i = 0; i < 4 && !spot; i++) {
        spot = rand() < (recipe.chillers ? 0.25 : 0.7) ? roof.byWall(w, d) : roof.anywhere(w, d);
        if (i > 1) { w = Math.max(1.9, w * 0.85); d = Math.max(2.3, d * 0.85); }
      }
      if (!spot) break;
      // The door looks away from the wall behind it, or along the roof
      found.rooms.push({ ...spot, h, door: rand() < 0.75 ? 0 : 1, hue: rand(), lamp: rand() < 0.12,
        window: rand() < 0.4, lit: rand() < 0.35 });
    }
  }
  for (let left = count('chillers'), i = 0; left > 0 && i < 6; i++) {
    const w = between(2, 2.6), d = between(2.6, 4.2), n = Math.min(left, 1 + Math.floor(rand() * 4)), pitch = d + 0.9;
    const place = roof.anywhere(w, n * pitch - 0.9);
    if (!place) continue;
    row(place, n, pitch, (x, z) => found.chillers.push({ x, y: top, z, w, d, h: between(1.7, 2.3), ry: place.ry }));
    left -= n;
  }
  // Water tanks stand in rows of two or three, often on top of the stair room, where the pressure is best
  for (let left = count('tanks'), i = 0; left > 0 && i < 6; i++) {
    const w = between(1.05, 1.45), h = w * between(1, 1.25) + 0.35, pitch = w + 0.25, ivory = rand() < 0.35;
    const room = found.rooms[i];
    let n = Math.min(left, 1 + Math.floor(rand() * 3)), place = null, y = top;
    if (room && room.w > w + 0.4 && room.d > pitch + 0.3 && rand() < 0.45) {
      place = room;
      n = Math.min(n, Math.floor((room.d - 0.3) / pitch));
      y += room.h;
    } else place = rand() < 0.6 ? roof.byWall(w, n * pitch - 0.25) : roof.anywhere(w, n * pitch - 0.25);
    if (!place) continue;
    row(place, n, pitch, (x, z) => found.tanks.push({ x, y, z, w, d: w, h, ry: place.ry, ivory }));
    left -= n;
  }
  for (let left = count('units'), i = 0; left > 0 && i < 5; i++) {
    const n = Math.min(left, 1 + Math.floor(rand() * 4)), pitch = UNIT.d + 0.3, w = UNIT.w, d = n * pitch - 0.3;
    const place = rand() < 0.7 ? roof.byWall(w, d) : roof.anywhere(w, d);
    if (!place) continue;
    // Their fans look into the roof
    row(place, n, pitch, (x, z) => found.units.push({ x, y: top + 0.12, z, ...UNIT, ry: place.ry + Math.PI, age: rand() }));
    left -= n;
  }
  for (let left = count('dishes'), i = 0; left > 0 && i < 12; i++) {
    // A few of the big old ones among the small, high enough to look over the parapet
    const size = rand() < 0.1 ? between(1.5, 2) : between(0.8, 1.15), foot = size * 1.05;
    const place = rand() < 0.75 ? roof.byWall(foot, foot, 3, 0.1) : roof.anywhere(foot, foot, 3, 0.1);
    if (!place) continue;
    const bearing = SATELLITES[Math.floor(rand() * SATELLITES.length)] + between(-3.5, 3.5);
    // y is its middle, on a mast; its x axis points at the satellite: east is +x, south +z, and ry turns x towards -z
    found.dishes.push({ x: place.x, y: top + between(0.75, 1.25) + size * 0.2, z: place.z, w: size, d: size, h: size,
      ry: (90 - bearing) * Math.PI / 180, age: rand() });
    left--;
  }
  if (rand() < (recipe.laundry ?? 0)) {
    const place = roof.anywhere(1.5, between(2.6, 4.2), 4);
    if (place) found.laundry.push({ ...place, h: 1.7, hue: rand() });
  }
  if (rand() < (recipe.shade ?? 0)) {
    const place = roof.byWall(between(2.2, 3), between(2.6, 4.5), 5) || roof.anywhere(2.4, 3, 4);
    if (place) found.shades.push({ ...place, h: between(2.1, 2.4), hue: rand() });
  }
  // The frame of a sign that is gone, along the longest front
  if (area > 150 && b.height > 14 && rand() < (recipe.frame ?? 0)) {
    const front = roof.walls.filter((w) => w.length > 9 && b.walls?.has(wallKey(w.a.x, w.a.z, w.c.x, w.c.z)))
      .sort((p, q) => q.length - p.length)[0];
    const place = front && roof.put((front.a.x + front.c.x) / 2 - front.nx * 0.95, (front.a.z + front.c.z) / 2 - front.nz * 0.95,
      1.3, Math.min(front.length - 3, between(7, 16)), Math.atan2(-front.nz, front.nx), 0.1);
    if (place) found.frames.push({ ...place, h: between(2.8, 4.2) });
  }
}

// Where the facade shaders draw the windows of building b, so that what hangs on the walls goes with them: the height of
// the first floor above the ground, how many floors there are from there up, and the bays along a wall
function windowGrid(b, top, storey) {
  if (b.facade) { // see facade-materials.js facadeOf
    const { ground, storey: high, parapet, bay } = b.facade;
    return { first: ground, storey: high, floors: Math.round((top - parapet - ground) / high),
      along(length) {
        const bays = Math.max(1, Math.round(length / bay));
        return { pier: 0, bays, bay: length / bays };
      } };
  }
  return { first: storey, storey, floors: Math.floor((top + 0.05) / storey) - 1,
    along(length) {
      const pier = Math.min(1.2, length * 0.2), bays = Math.max(1, Math.round((length - pier * 2) / 2.6));
      return { pier, bays, bay: (length - pier * 2) / bays };
    } };
}

// Air conditioners under the windows of the upper floors, balconies or bays on some of the fronts, one above the other
function placeOnWalls(found, b, recipe, { neighbours, storey, street, rand }) {
  const balconies = b.height >= 7 && rand() < (recipe.balconies ?? 0);
  const timber = !balconies && b.height >= 6 && rand() < (recipe.bays ?? 0);
  // The looks of this building's: railed or rendered, some of them closed with aluminium windows
  const railed = rand() < 0.45, closed = rand() < 0.5 ? 0 : rand() * 0.5, depth = timber ? 0.6 : 1 + rand() * 0.3;
  const every = rand() < 0.45 && !timber ? 1 : 2, share = rand() < 0.3 ? 0 : recipe.wallUnits * (0.6 + 0.8 * rand());
  const windows = windowGrid(b, found.top, storey);
  let left = 60;
  const hung = []; // the columns of balconies and bays, and the units: they must not meet in the corners of the walls
  const solid = neighbours.filter((n) => n.height > 0);
  // Is a box w deep and d wide in front of the wall at (x, z) clear of every building, whatever its height?
  const open = (x, z, nx, nz, w, d) => !hits(solid, x + nx * (w / 2 + 0.05), z + nz * (w / 2 + 0.05), w, d, nx, -nz);
  for (const polygon of b.polygons) {
    for (const [k, ring] of wallRings(polygon).entries()) for (let i = 0; i < ring.length && left > 0; i++) {
      const a = ring[i], c = ring[(i + 1) % ring.length], length = Math.hypot(c.x - a.x, c.z - a.z);
      if (length < 3) continue;
      const nx = (c.z - a.z) / length, nz = (a.x - c.x) / length, ry = Math.atan2(-nz, nx);
      const { pier, bays, bay } = windows.along(length);
      const front = (balconies || timber) && !k && b.walls?.has(wallKey(a.x, a.z, c.x, c.z));
      const wide = Math.min(bay - 0.35, 3.4), phase = Math.floor(rand() * 2);
      for (let j = 0; j < bays && left > 0; j++) {
        const s = pier + (j + 0.5) * bay, x = a.x - nz * s, z = a.z + nx * s;
        const px = x + nx * depth / 2, pz = z + nz * depth / 2;
        // With room for the same across a lane
        const projecting = front && wide > 1.4 && (j + phase) % every === 0 && open(x, z, nx, nz, depth * 2 + 0.8, wide + 0.1)
          && !hung.some((p) => p.wall !== a && boxesMeet(p, { x: px, z: pz, hx: depth / 2, hz: wide / 2, cs: nx, sn: -nz }, 0.1));
        if (projecting) hung.push({ x: px, z: pz, hx: depth / 2, hz: wide / 2, cs: nx, sn: -nz, wall: a });
        const lowest = projecting && street(x, z, nx, nz)?.gap < depth + 0.6 ? OVER_THE_ROAD : OVER_THE_SIDEWALK;
        let clear = null; // for an air conditioner, looked up when the first is due
        for (let floor = 1; floor <= windows.floors && left > 0; floor++) {
          const y = windows.first + (floor - 1) * windows.storey;
          // How far they reach down: to the slab, or the brackets of a closed one
          const shut = projecting && !timber && rand() < closed;
          if (projecting && y - (timber ? 0 : shut ? 0.5 : 0.18) >= lowest) {
            if (timber && floor > 2) continue;
            left--;
            if (timber) {
              found.bays.push({ x: px, y: y + 0.35, z: pz, w: depth, d: Math.min(wide, 2.2), h: windows.storey * 0.72, ry,
                timber, lit: rand() });
            } else if (shut) {
              found.bays.push({ x: px, y: y - 0.16, z: pz, w: depth, d: wide, h: windows.storey - 0.38, ry,
                timber, lit: rand() });
            } else found.balconies.push({ x: px, y, z: pz, w: depth, d: wide, h: 1, ry, railed });
          } else if (y - 0.3 >= OVER_THE_SIDEWALK && rand() < share) { // with its drain pipe
            clear ??= open(x, z, nx, nz, 1, Math.max(1, bay - 0.6));
            const along = (rand() - 0.5) * Math.max(0, bay - 1.5), out = UNIT.w / 2 + 0.04;
            const ux = x + nx * out - nz * along, uz = z + nz * out + nx * along;
            const box = { x: ux, z: uz, hx: UNIT.w / 2, hz: UNIT.d / 2, cs: nx, sn: -nz };
            if (!clear || hung.some((p) => p.wall !== a && boxesMeet(p, box, 0.1))) continue;
            left--;
            hung.push({ ...box, wall: a });
            found.units.push({ x: ux, y: y + 0.12, z: uz, ...UNIT, ry, age: rand() });
          }
        }
      }
    }
  }
}

// A dome over the widest part of the prayer hall and a minaret in a corner, the nearest one to a street
function placeMosque(found, b, roof, { main, area, taller, street }) {
  const { top } = found, { walls, ry } = roof;
  const hall = widestPlace(main), r = Math.min(hall.r * 0.62, 7.5);
  if (r > 1.5) {
    found.dome = { x: hall.x, y: top, z: hall.z, r, ry };
    roof.take(hall.x, hall.z, r * 2.5, r * 2.5, Math.cos(ry), Math.sin(ry));
  }
  const size = Math.max(1.9, Math.min(3.6, Math.sqrt(area) * 0.13));
  let best = null;
  walls.forEach((e, i) => {
    const f = walls[(i + 1) % walls.length];
    // In a right-angled outer corner, its foot between the outer and the inner face of the parapet
    if (e.nx * f.nz - e.nz * f.nx < 0.6 || e.length < size + 0.8 || f.length < size + 0.8) return;
    const turn = Math.atan2(-e.nz, e.nx), cs = Math.cos(turn), sn = Math.sin(turn), inset = size / 2 + 0.1;
    const x = f.a.x - (e.nx + f.nx) * inset, z = f.a.z - (e.nz + f.nz) * inset;
    if (!roof.free(x, z, size - 0.5, size - 0.5, cs, sn, 0.5) || hits(taller, x, z, size + 0.6, size + 0.6, cs, sn)) return;
    const gap = Math.min(...[e, f].map((w) => street((w.a.x + w.c.x) / 2, (w.a.z + w.c.z) / 2, w.nx, w.nz)?.gap ?? 20));
    if (!best || gap < best.gap) best = { x, z, turn, gap };
  });
  if (!best) return;
  // Two to three times as high as the hall
  found.minaret = { x: best.x, y: top, z: best.z, size, ry: best.turn, h: Math.max(size * 6.5, b.height * 1.35) };
  roof.take(best.x, best.z, size, size, Math.cos(best.turn), Math.sin(best.turn));
}

export { placeFixtures, parapetStretches, containsBox, widestPlace, PARAPET_THICKNESS, UNIT };
