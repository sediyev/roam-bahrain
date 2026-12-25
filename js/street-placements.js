import { GEO, perArea } from './bahrain-geodata.js';
import {
  BLOCKS, GROUND, GROUNDS, ROADS, SIDEWALK_HEIGHT,
  beachAt, blockAt, groundKindAt, onGround, onZoneBorder, districtOf
} from './city-config.js';
import { polygonArea, distToSegment } from './polygon.js';
import { hashPos } from './random.js';
import { finish, inSlices } from './slices.js';
import { BUS_STOPS } from './street-geodata.js';
import { ON_GROUND, PARAPET, RAISED } from './flyovers.js';

// Where the street lamps, benches, skips, bus shelters and railings stand, worked out from the kerb outlines (BLOCKS), the roads and
// the ground cover. Pure geometry: street-details.js builds the meshes, tree-placements.js uses the kerb lookups. What is
// placed by a function place...() all at once, its lay...() places in slices (js/slices.js).

const LAMP_INSET = 0.6; // pole centre to kerb
const POLE_ROOM = 0.25; // half width a pole needs clear of buildings
const MAIN_RANK = 4; // tertiary roads and up are lit as main roads
const LAMPS = {
  main: { height: 9.9, arm: 2.2, spacing: 32 },
  street: { height: 7.5, arm: 1.65, spacing: 40 }, // narrow streets: lower, with a short arm
  twin: { height: 11.4, arms: [2.3, 3.4] }, // on medians, an arm towards each carriageway, as long as it takes up to that
  quad: { height: 14, arm: 1.2 } // on wide medians, a mast with a cross of four lamps
};
const MEDIAN_WIDTH = [1.6, 8, 14]; // m: narrower has no room for a pole, twins up to the second, masts up to the last
const LIGHT = { led: 0xfff4e2, sodium: 0xffb765 }; // the newer white lamps and the older orange ones
const SODIUM_SHARE = [0.1, 0.1, 0.15, 0.2, 0.3, 0.45, 0.5, 0.5]; // of the roads, by rank
const DOORWAY = 1.2; // kept clear beyond the rounded corners (3 m) of a junction
const SLIDES = [0, 3, -3, 6, -6, 9, -9]; // a lamp moves this far along its road when its place is taken

/** Things filed by the cell their (x, z) lies in, for "is anything near here?" */
function createSpots(cell = 16) {
  const cells = new Map();
  const key = (ix, iz) => ix * 100000 + iz;
  return {
    add(x, z, item = null) {
      const k = key(Math.floor(x / cell), Math.floor(z / cell));
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push({ x, z, item });
    },
    /** The spots within `radius` of (x, z) */
    near(x, z, radius) {
      const out = [];
      for (let ix = Math.floor((x - radius) / cell); ix <= Math.floor((x + radius) / cell); ix++) {
        for (let iz = Math.floor((z - radius) / cell); iz <= Math.floor((z + radius) / cell); iz++) {
          for (const s of cells.get(key(ix, iz)) || []) if ((s.x - x) ** 2 + (s.z - z) ** 2 < radius * radius) out.push(s);
        }
      }
      return out;
    }
  };
}

/** Segments { ax, az, bx, bz, ... } filed by the cells their bounds reach into */
function createSegmentIndex(segments, cell) {
  const cells = new Map();
  for (const s of segments) {
    for (let ix = Math.floor(Math.min(s.ax, s.bx) / cell); ix <= Math.floor(Math.max(s.ax, s.bx) / cell); ix++) {
      for (let iz = Math.floor(Math.min(s.az, s.bz) / cell); iz <= Math.floor(Math.max(s.az, s.bz) / cell); iz++) {
        const k = ix * 100000 + iz;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(s);
      }
    }
  }
  /** Calls fn(segment) for those near the box, some more than once */
  return (minX, maxX, minZ, maxZ, fn) => {
    for (let ix = Math.floor(minX / cell); ix <= Math.floor(maxX / cell); ix++) {
      for (let iz = Math.floor(minZ / cell); iz <= Math.floor(maxZ / cell); iz++) {
        for (const s of cells.get(ix * 100000 + iz) || []) fn(s);
      }
    }
  };
}

/**
 * The kerbs of `blocks`: edges with the unit normal (nx, nz) pointing onto their block and the direction (dx, dz). A
 * block that went round a yard was cut in two: `under(x, z)`, the block there, tells where such halves meet without one.
 */
const createKerbs = (blocks, under) => finish(layKerbs(blocks, under));
function* layKerbs(blocks, under = () => null) {
  const edges = [];
  yield* inSlices(blocks, 300, (block) => {
    const { poly } = block, turn = Math.sign(polygonArea(poly)) || 1;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j], b = poly[i], length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < 0.01) continue;
      const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length, nx = -dz * turn, nz = dx * turn;
      if (length > 0.5 && under((a.x + b.x) / 2 - nx * 0.15, (a.z + b.z) / 2 - nz * 0.15)) continue;
      edges.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, dx, dz, nx, nz, length, block });
    }
  });
  yield;
  const visit = createSegmentIndex(edges, 16);
  return {
    /** The nearest kerb within `radius`: { edge, distance, x, z } with (x, z) on it, or null */
    nearest(x, z, radius) {
      let best = null, distance = radius;
      visit(x - radius, x + radius, z - radius, z + radius, (e) => {
        const d = distToSegment(x, z, e.ax, e.az, e.bx, e.bz);
        if (d < distance) { distance = d; best = e; }
      });
      if (!best) return null;
      const t = Math.max(0, Math.min(best.length, (x - best.ax) * best.dx + (z - best.az) * best.dz));
      return { edge: best, distance, x: best.ax + best.dx * t, z: best.az + best.dz * t };
    },
    /** The kerbs crossed from (x, z) along the unit vector (dx, dz), nearest first: [{ t, edge }] */
    cast(x, z, dx, dz, range) {
      const hits = new Map(), ex = x + dx * range, ez = z + dz * range;
      visit(Math.min(x, ex), Math.max(x, ex), Math.min(z, ez), Math.max(z, ez), (e) => {
        const across = dx * e.dz - dz * e.dx;
        if (Math.abs(across) < 1e-6) return;
        const px = e.ax - x, pz = e.az - z;
        const t = (px * e.dz - pz * e.dx) / across, along = (px * dz - pz * dx) / across;
        if (t >= 0 && t <= range && along >= 0 && along <= e.length) hits.set(e, t);
      });
      return [...hits].map(([edge, t]) => ({ edge, t })).sort((p, q) => p.t - q.t);
    }
  };
}

// The kerbs of the present area
let kerbs = null;
perArea(() => layKerbs(BLOCKS, blockAt), (made) => { kerbs = made; });

let visitRoads = null;
perArea(() => createSegmentIndex(ROADS.filter((road) => !road.raised).flatMap((road) => road.pts.slice(1).map((b, i) => {
  const a = road.pts[i], length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { road, ax: a.x, az: a.z, bx: b.x, bz: b.z, dx: (b.x - a.x) / length, dz: (b.z - a.z) / length };
})), 32), (made) => { visitRoads = made; });

/** The road on the ground whose edge is nearest to (x, z), its centreline within `radius`: { road, distance to its edge, dx, dz }, or null */
function roadNear(x, z, radius = 24, accept = null) {
  let best = null, distance = Infinity;
  visitRoads(x - radius, x + radius, z - radius, z + radius, (s) => {
    const centre = distToSegment(x, z, s.ax, s.az, s.bx, s.bz), d = centre - s.road.w / 2;
    if (centre < radius && d < distance && (!accept || accept(s))) { distance = d; best = s; }
  });
  return best && { road: best.road, distance, dx: best.dx, dz: best.dz };
}

// Junctions (three roads or more meet) with the half width of their widest road; signal poles stand near the mapped ones
let junctions = null;
let crossings = null;
perArea((geo) => {
  const { nodes, links } = geo.roadGraph, roads = new Map(), junctions = createSpots(32), crossings = createSpots(32);
  for (const [a, b, , width, , , , heights] of links) {
    for (const n of [a, b]) {
      if (heights && heights[n === a ? 0 : heights.length - 1] > ON_GROUND * 100) continue; // (on a flyover)
      const at = roads.get(n) || { count: 0, half: 0 };
      roads.set(n, { count: at.count + 1, half: Math.max(at.half, width / 2) });
    }
  }
  const signals = new Set(geo.signals.map(([x, z]) => `${x},${z}`));
  for (const [n, { count, half }] of roads) {
    const x = nodes[n * 2], z = nodes[n * 2 + 1], signal = signals.has(`${x},${z}`);
    if (count > 2 || signal) junctions.add(x, z, half + 3 + DOORWAY + (signal ? 4 : 0));
  }
  for (const [x, z] of geo.crossings) crossings.add(x, z);
  return { junctions, crossings };
}, (made) => { ({ junctions, crossings } = made); });
const atCorner = (x, z) => junctions.near(x, z, 24).some((j) => Math.hypot(j.x - x, j.z - z) < j.item);

/** A polyline as at(s): the point and unit direction s metres along it */
function measure(pts) {
  const ends = [0];
  for (let i = 1; i < pts.length; i++) ends.push(ends[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return {
    length: ends[ends.length - 1],
    at(s) {
      let i = 1;
      while (i < pts.length - 1 && ends[i] < s) i++;
      const a = pts[i - 1], b = pts[i], length = ends[i] - ends[i - 1] || 1, t = (s - ends[i - 1]) / length;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: (b.x - a.x) / length, dz: (b.z - a.z) / length };
    }
  };
}

/** The colour of the lamps along a road, the same for all of it */
function lightOf({ name, rank, pts }) {
  let hash = name ? 0 : Math.round(pts[0].x * 7 + pts[0].z);
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 65521;
  return hashPos(hash, 3, rank) < SODIUM_SHARE[rank] ? LIGHT.sodium : LIGHT.led;
}

/**
 * Street lamps, first where they are mapped, then along the kerbs of every road, main roads first: both sides of wide
 * roads, alternate sides of narrow ones, twin-armed or with four heads on the medians. `room(x, z, r, height, from)`: is a
 * square of half width r free of buildings up to that height, `from` the ground or higher? Returns [{ kind, x, y, z,
 * height, color, arms: [{ dx, dz, length, aim }] }], (dx, dz) pointing over the road, `length` metres to the lamp and `aim` to the middle of its light.
 */
const placeLamps = (room) => finish(layLamps(room));
function* layLamps(room) {
  const lamps = [], spots = createSpots();
  const add = (kind, road, x, y, z, arms) => {
    for (const arm of arms) arm.aim ??= arm.length + 0.8; // a little farther out, at the middle of the carriageway
    lamps.push({ kind, x, y, z, height: LAMPS[kind].height, color: lightOf(road), arms });
    spots.add(x, z);
    return true;
  };
  const kindOn = (road) => (road.rank <= MAIN_RANK ? 'main' : 'street');
  const overRoad = (x, z) => !blockAt(x, z) && onGround(x, z, 0.5);
  // A pole 0.6 m inside the kerb with its arm square to it; `spare`: with this much room round it
  const besideKerb = (road, edge, kx, kz, apart, spare = 0) => {
    const x = kx + edge.nx * LAMP_INSET, z = kz + edge.nz * LAMP_INSET, kind = kindOn(road), { arm, height } = LAMPS[kind];
    if ([-2, 0, arm, arm + 2].some((d) => RAISED?.at(x - edge.nx * d, z - edge.nz * d) != null)) return false; // under a flyover, or into it
    const kerb = kerbs.nearest(x, z, 2);
    if (!kerb || kerb.distance < LAMP_INSET - 0.05 || blockAt(x, z) !== edge.block) return false;
    if (spots.near(x, z, apart).length || !room(x, z, POLE_ROOM + spare, height)) return false;
    if (!overRoad(x - edge.nx * (arm + 0.4), z - edge.nz * (arm + 0.4))) return false;
    return add(kind, road, x, SIDEWALK_HEIGHT, z, [{ dx: -edge.nx, dz: -edge.nz, length: arm }]);
  };

  for (const [x, z] of GEO.lamps) {
    const kerb = kerbs.nearest(x, z, 5), near = kerb && roadNear(kerb.x, kerb.z);
    if (near && near.distance < 2) besideKerb(near.road, kerb.edge, kerb.x, kerb.z, 8);
  }

  const besideRoad = (road, p, side, spare) => {
    const nx = -p.dz * side, nz = p.dx * side, kind = kindOn(road), apart = LAMPS[kind].spacing * 0.55;
    if (atCorner(p.x, p.z) || crossings.near(p.x, p.z, 4).length) return false;
    const [kerb, far] = kerbs.cast(p.x, p.z, nx, nz, road.w / 2 + 3 + MEDIAN_WIDTH[2]);
    if (!kerb || kerb.t > road.w / 2 + 3) {
      // A bridge has no kerbs: on the edge of its deck, a metre wider than the roadway
      const out = road.w / 2 + 0.55, x = p.x + nx * out, z = p.z + nz * out;
      if (blockAt(x, z) || !onGround(x, z, 0.2) || onGround(x, z, 1.6) || spots.near(x, z, apart).length) return false;
      if (roadNear(x, z)?.distance < 0.25 || !room(x, z, POLE_ROOM, LAMPS[kind].height, 1.1)) return false; // (above its parapet)
      return add(kind, road, x, 0, z, [{ dx: -nx, dz: -nz, length: LAMPS[kind].arm }]);
    }
    const { edge } = kerb;
    if (edge.nx * nx + edge.nz * nz < 0.85) return false; // a corner or a bay, not a kerb along this road
    const width = far && far.edge.block === edge.block ? far.t - kerb.t : Infinity;
    if (width <= MEDIAN_WIDTH[road.rank <= 3 ? 2 : 1]) {
      const parallel = (s) => s.road !== road && Math.abs(s.dx * p.dx + s.dz * p.dz) > 0.9;
      const beyond = roadNear(p.x + nx * (far.t + 2), p.z + nz * (far.t + 2), 16, parallel);
      if (beyond && beyond.distance < 0.5 && Math.min(road.w, beyond.road.w) >= 6) {
        if (width < MEDIAN_WIDTH[0]) return false;
        const t = kerb.t + width / 2, x = p.x + nx * t, z = p.z + nz * t, median = width > MEDIAN_WIDTH[1] ? 'quad' : 'twin';
        if (kerbs.nearest(x, z, width / 2 - 0.3)) return false; // at a pointed end
        if ([-4, 0, 4].some((d) => RAISED?.at(x + nx * d, z + nz * d) != null)) return false;
        if (spots.near(x, z, apart).length || !room(x, z, POLE_ROOM, LAMPS[median].height)) return false;
        const [least, most] = LAMPS.twin.arms;
        const length = median === 'quad' ? LAMPS.quad.arm : Math.min(most, Math.max(least, width / 2 + 1.3));
        const aims = [beyond.road.w, road.w].map((w) => width / 2 + Math.min(w / 2, 4));
        if (!overRoad(x + nx * aims[0], z + nz * aims[0]) || !overRoad(x - nx * aims[1], z - nz * aims[1])) return false;
        return add(median, road, x, SIDEWALK_HEIGHT, z, [{ dx: nx, dz: nz, length, aim: aims[0] }, { dx: -nx, dz: -nz, length, aim: aims[1] }]);
      }
    }
    const kx = p.x + nx * kerb.t, kz = p.z + nz * kerb.t;
    if (groundKindAt(kx + edge.nx * 3, kz + edge.nz * 3) === 'service') return false; // a driveway
    return besideKerb(road, edge, kx, kz, apart, spare);
  };

  yield* inSlices([...ROADS].sort((a, b) => a.rank - b.rank), 25, (road) => {
    const line = measure(road.pts), wide = road.w >= 9;
    if (line.length < 14 || road.raised) return;
    const n = Math.max(1, Math.round(line.length / LAMPS[kindOn(road)].spacing)), gap = line.length / n;
    // Beside a wall when there is no better place: with a metre to spare first
    const place = (s, side) => [0.75, 0].some((spare) => SLIDES.some((slide) =>
      s + slide >= 0 && s + slide <= line.length && besideRoad(road, line.at(s + slide), side, spare)));
    for (let k = 0; k < n; k++) {
      const side = k % 2 ? 1 : -1;
      if (wide) { // both sides, staggered
        place((k + 0.5) * gap, 1);
        place(k * gap, -1);
      } else if (!place((k + 0.5) * gap, side)) place((k + 0.5) * gap, -side);
    }
  });
  if (RAISED?.any) yield* lightFlyovers(add, room);
  return lamps;
}

// Along the flyovers and ramps, on their parapets, now on this side and now on the other
const RAISED_APART = 27; // m between two of these lamps, across the road as well
function* lightFlyovers(add, room) {
  const spots = createSpots(32), visit = createSegmentIndex(ROADS.filter((road) => road.raised).flatMap((road) =>
    road.pts.slice(1).map((b, i) => ({ road, ax: road.pts[i].x, az: road.pts[i].z, bx: b.x, bz: b.z }))), 32);
  const roadAt = (x, z) => {
    let best = null, least = Infinity;
    visit(x - 16, x + 16, z - 16, z + 16, (s) => {
      const d = distToSegment(x, z, s.ax, s.az, s.bx, s.bz) - s.road.w / 2;
      if (d < least) { least = d; best = s.road; }
    });
    return best;
  };
  yield* inSlices(RAISED.edges, 12, ([kind, flat]) => {
    if (kind === 2) return;
    const pts = Array.from({ length: flat.length / 2 }, (_, i) => ({ x: flat[i * 2], z: flat[i * 2 + 1] })), line = measure(pts);
    for (let s = 6; s < line.length - 4; s += 3) {
      const p = line.at(s), nx = -p.dz, nz = p.dx; // (the deck is on the left)
      const x = p.x + nx * (PARAPET.width / 2), z = p.z + nz * (PARAPET.width / 2), h = RAISED.probe(x, z)?.h ?? 0;
      if (h < 1.2 || spots.near(x, z, RAISED_APART).length) continue;
      const road = roadAt(x, z);
      if (!road || RAISED.at(x + nx * 3, z + nz * 3) === null) continue;
      const kind = road.rank <= MAIN_RANK ? 'main' : 'street', { arm, height } = LAMPS[kind];
      if (!room(x, z, POLE_ROOM, h + height, h + PARAPET.height + 0.2)) continue; // (its own parapet is no obstacle)
      add(kind, road, x, h, z, [{ dx: nx, dz: nz, length: arm }]);
      spots.add(x, z);
    }
  });
}

// Half extents of the furniture's footprints: across (x) and deep (z), facing +z
const FURNITURE = {
  bench: { hx: 0.9, hz: 0.35 },
  shade: { hx: 1.45, hz: 0.9, height: 3 }, // a bench under a canopy
  bin: { hx: 0.25, hz: 0.25 },
  planter: { hx: 0.62, hz: 0.62 },
  bollard: { hx: 0.08, hz: 0.08 },
  post: { hx: 0.2, hz: 0.2, height: 4.2 }, // globe lamp
  skip: { hx: 0.7, hz: 0.52 },
  shelter: { hx: 2.42, hz: 0.92, height: 3 } // at a bus stop
};
const BOLLARD_STEP = 1.8;
const SQUARE_STEP = 13; // grid of the plazas and lawns

const onBorder = (x, z) => onZoneBorder({ x, z }, { x, z }, 0, 1);

/**
 * Furniture of the parks, the plazas and the waterfront, bollards where a plaza meets a road, shelters at the bus stops
 * and waste skips along the residential streets.
 * `room` as for placeLamps(); `taken`: things to stay clear of, [{ x, z, r }]. Returns [{ kind, x, y, z, yaw }], facing
 * (sin yaw, cos yaw).
 */
const placeFurniture = (room, taken) => finish(layFurniture(room, taken));
function* layFurniture(room, taken = []) {
  const items = [], spots = createSpots();
  for (const t of taken) spots.add(t.x, t.z, t.r);
  const add = (kind, x, z, fx, fz) => {
    const { hx, hz, height = 1.5 } = FURNITURE[kind], r = Math.hypot(hx, hz), block = blockAt(x, z);
    if (!block) return false;
    const kerb = kerbs.nearest(x, z, r + 0.3);
    if (kerb && kerb.distance < Math.min(r, 0.3) + 0.15) return false;
    for (const [u, v] of [[-hx, -hz], [hx, -hz], [-hx, hz], [hx, hz]]) {
      if (blockAt(x + u * fz + v * fx, z - u * fx + v * fz) !== block) return false;
    }
    if (spots.near(x, z, r + 2).some((s) => Math.hypot(s.x - x, s.z - z) < s.item + r)) return false;
    if (!room(x, z, r + 0.2, height)) return false;
    items.push({ kind, x, y: SIDEWALK_HEIGHT, z, yaw: Math.atan2(fx, fz) });
    spots.add(x, z, r + (kind === 'bollard' ? 0.1 : 0.5));
    return true;
  };
  // A bench facing (fx, fz), now and then with a bin beside it
  const bench = (x, z, fx, fz) => {
    if (add('bench', x, z, fx, fz) && hashPos(x, 2, z) < 0.4) add('bin', x + fz * 1.9, z - fx * 1.9, fx, fz);
  };
  for (const place of [placeShelters, furnishWaterfront, furnishParks, furnishSquares, placeBollards, placeSkips]) yield* place(add, bench);
  return items;
}

// Where the ground ends in water in front of paving, a plaza or a lawn: lamps and benches looking out to sea, every
// other one in the shade
function* furnishWaterfront(add, bench) {
  const inviting = (x, z) => ['plaza', 'paved', 'grass'].includes(groundKindAt(x, z));
  for (const ring of GROUND.flatMap((p) => [p.outer, ...p.holes])) {
    const line = measure([...ring, ring[0]]);
    for (let s = 4, k = 0; s < line.length; s += 10, k++) {
      const p = line.at(s);
      if (onBorder(p.x, p.z) || beachAt(p.x, p.z, 1)) continue;
      const side = onGround(p.x - p.dz, p.z + p.dx, 0.5) ? 1 : -1, nx = -p.dz * side, nz = p.dx * side; // inland
      const block = blockAt(p.x + nx * 2, p.z + nz * 2);
      if (!block || block.kind === 'pier') continue;
      if (![5, 11, 17].some((d) => inviting(p.x + nx * d, p.z + nz * d))) continue;
      const x = p.x + nx * 1.9, z = p.z + nz * 1.9;
      if (k % 3 === 0) add('post', x, z, nx, nz);
      else if (k % 6 === 4) add('planter', x, z, nx, nz);
      else if (k % 3 !== 2 || !add('shade', x + nx * 0.3, z + nz * 0.3, -nx, -nz)) bench(x, z, -nx, -nz);
    }
    yield;
  }
}

// Benches just behind the sidewalk round the parks, looking onto it
function* furnishParks(_add, bench) {
  for (const block of BLOCKS) {
    if (!block.park) continue;
    const line = measure([...block.poly, block.poly[0]]);
    for (let s = 6; s < line.length; s += 18) {
      const p = line.at(s), kerb = kerbs.nearest(p.x, p.z, 0.5);
      if (!kerb || onBorder(p.x, p.z)) continue;
      const { nx, nz } = kerb.edge;
      bench(p.x + nx * 3.2, p.z + nz * 3.2, -nx, -nz);
    }
    yield;
  }
}

// Inside the plazas, the parks and the seaside lawns: a grid of lamps with a bench on either side, squared up with
// their edges, and planters on the plazas
function* furnishSquares(add, bench) {
  const isLawn = (x, z, block) => groundKindAt(x, z) === 'grass' && onGround(x, z, 2)
    && (block.park || (districtOf(x, z).kind === 'waterfront' && !roadNear(x, z, 26, (s) => s.road.rank <= 3)));
  const covers = new Map(); // block -> its plaza and lawn outlines
  for (const ground of GROUNDS) {
    if (ground.kind !== 'plaza' && ground.kind !== 'grass') continue;
    const block = blockAt(ground.poly[0].x, ground.poly[0].z);
    if (!block) continue;
    if (!covers.has(block)) covers.set(block, []);
    covers.get(block).push(ground);
  }
  for (const [block, grounds] of covers) {
    // The commonest direction of the outlines, modulo a right angle (in whole degrees). Edges along x or z are mostly
    // the generator's cuts between pieces
    const turns = new Float32Array(90);
    for (const { kind, poly } of grounds) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const dx = poly[i].x - poly[j].x, dz = poly[i].z - poly[j].z;
        if (!dx || !dz) continue;
        const degrees = ((Math.round(Math.atan2(dz, dx) * 180 / Math.PI) % 90) + 90) % 90;
        turns[degrees] += Math.hypot(dx, dz) * (kind === 'plaza' ? 3 : 1);
      }
    }
    const turn = turns.indexOf(Math.max(...turns)) * Math.PI / 180, ux = Math.cos(turn), uz = Math.sin(turn);
    const reach = Math.ceil(Math.hypot(block.maxX - block.minX, block.maxZ - block.minZ) / 2 / SQUARE_STEP);
    const mx = (block.minX + block.maxX) / 2, mz = (block.minZ + block.maxZ) / 2;
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        if (i % 2 && j % 2) continue;
        const x = mx + (i * ux - j * uz) * SQUARE_STEP, z = mz + (i * uz + j * ux) * SQUARE_STEP;
        if (x < block.minX || x > block.maxX || z < block.minZ || z > block.maxZ || blockAt(x, z) !== block) continue;
        const plaza = groundKindAt(x, z) === 'plaza';
        if (!plaza && !isLawn(x, z, block)) continue;
        const open = ([a, b]) => ['plaza', 'grass'].includes(groundKindAt(x + a, z + b));
        if (![[2.2, 0], [-2.2, 0], [0, 2.2], [0, -2.2]].every(open)) continue;
        if (i % 2 || j % 2) {
          if (plaza && hashPos(x, 8, z) < 0.6) add('planter', x, z, ux, uz);
          continue;
        }
        const along = (i + j) % 4 ? 1 : 0, fx = along ? ux : -uz, fz = along ? uz : ux;
        add('post', x, z, fx, fz);
        for (const way of [1, -1]) bench(x + fx * 2.2 * way, z + fz * 2.2 * way, fx * way, fz * way);
      }
    }
    yield;
  }
}

// Bollards where a plaza comes up to the kerb of a road
function* placeBollards(add) {
  yield* inSlices(BLOCKS, 10, (block) => {
    const line = measure([...block.poly, block.poly[0]]);
    for (let s = 1; s < line.length; s += BOLLARD_STEP) {
      const p = line.at(s), side = blockAt(p.x - p.dz, p.z + p.dx) === block ? 1 : -1, nx = -p.dz * side, nz = p.dx * side;
      if (groundKindAt(p.x + nx * 3.4, p.z + nz * 3.4) !== 'plaza') s += 6;
      else if (roadNear(p.x, p.z, 12)?.distance < 1.5) add('bollard', p.x + nx * 0.45, p.z + nz * 0.45, nx, nz);
    }
  });
}

// Shelters at the mapped bus stops, on the kerb beside them, looking onto the road
function* placeShelters(add) {
  for (const [sx, sz] of BUS_STOPS) {
    const kerb = kerbs.nearest(sx, sz, 16);
    if (!kerb) continue;
    const { dx, dz, nx, nz } = kerb.edge, back = FURNITURE.shelter.hz + 0.45;
    [0, 3, -3, 6, -6, 10, -10, 15, -15].some((slide) => {
      const x = kerb.x + dx * slide + nx * back, z = kerb.z + dz * slide + nz * back, road = roadNear(kerb.x + dx * slide, kerb.z + dz * slide);
      return road?.distance < 2 && !atCorner(x, z) && !crossings.near(x, z, 6).length && add('shelter', x, z, -nx, -nz);
    });
  }
  yield;
}

// Waste skips at the kerb of the residential streets
function* placeSkips(add) {
  yield* inSlices(ROADS, 60, (road) => {
    if (road.rank < 5 || road.w < 4.5 || road.raised) return;
    const line = measure(road.pts);
    for (let s = 20 + 30 * hashPos(road.pts[0].x, 5, road.pts[0].z), k = 0; s < line.length - 8; s += 95, k++) {
      const p = line.at(s), first = hashPos(p.x, 6, p.z) < 0.5 ? 1 : -1;
      if (atCorner(p.x, p.z) || crossings.near(p.x, p.z, 6).length) continue;
      [first, -first].some((side) => {
        const [kerb] = kerbs.cast(p.x, p.z, -p.dz * side, p.dx * side, road.w / 2 + 3);
        if (!kerb) return false;
        const { nx, nz } = kerb.edge, x = p.x - p.dz * side * kerb.t, z = p.z + p.dx * side * kerb.t;
        return add('skip', x + nx * 0.95, z + nz * 0.95, -nx, -nz);
      });
    }
  });
}

const RAILING = 2; // m, a panel
const RAILED = 55; // m from a junction or crossing: how far people would else walk over the road

/**
 * Railings on the medians of the main roads, near the junctions and crossings, with gaps at those: panels RAILING m long
 * as [{ x, z, dx, dz, length }], (x, z) their middle and (dx, dz) the way they run. `taken` as for placeFurniture().
 */
const placeRailings = (taken) => finish(layRailings(taken));
function* layRailings(taken = []) {
  const panels = [], spots = createSpots(), things = createSpots();
  for (const t of taken) things.add(t.x, t.z, t.r);
  yield* inSlices(ROADS, 60, (road) => {
    if (road.rank > 3 || road.w < 6 || road.raised) return;
    const line = measure(road.pts);
    const laid = [];
    let last = null;
    for (let s = 0; s <= line.length; s += RAILING) {
      const at = medianAt(road, line.at(s));
      if (at && last) {
        const length = Math.hypot(at.x - last.x, at.z - last.z), x = (at.x + last.x) / 2, z = (at.z + last.z) / 2;
        // (no second one along the median's other side)
        const apart = ({ item }) => (item.nx * at.nx + item.nz * at.nz < 0 ? 12 : 1.5);
        const free = !spots.near(x, z, 12).some((q) => Math.hypot(q.x - x, q.z - z) < apart(q))
          && !things.near(x, z, 2.4).some((t) => Math.hypot(t.x - x, t.z - z) < t.item + 1);
        // (nor from the tip of one median to that of the next)
        if (length > 1.5 && length < 2.5 && free && at.block === last.block && blockAt(x, z) === at.block) {
          panels.push({ x, z, dx: (at.x - last.x) / length, dz: (at.z - last.z) / length, length });
          laid.push([x, z, at]);
        }
      }
      last = at;
    }
    for (const spot of laid) spots.add(...spot);
  });
  return panels;

  // The place for a railing along the edge of the median to the left of p: its middle is the lamps' and the palms'
  function medianAt(road, p) {
    const nx = p.dz, nz = -p.dx;
    if (atCorner(p.x, p.z) || (!junctions.near(p.x, p.z, RAILED).length && !crossings.near(p.x, p.z, RAILED).length)) return null;
    const [kerb, far] = kerbs.cast(p.x, p.z, nx, nz, road.w / 2 + 2 + 9);
    if (!kerb || kerb.t > road.w / 2 + 2 || far?.edge.block !== kerb.edge.block) return null;
    const width = far.t - kerb.t;
    if (width < 1 || width > 9) return null;
    const beyond = roadNear(p.x + nx * (far.t + 1), p.z + nz * (far.t + 1), 16, (s) => s.road !== road);
    if (!beyond || beyond.distance > 0.5 || beyond.road.rank > MAIN_RANK) return null;
    const t = kerb.t + Math.min(0.6, width / 2), x = p.x + nx * t, z = p.z + nz * t;
    // (a crossing is mapped in the middle of a road, whose way over leads across this median too)
    const crossed = crossings.near(x, z, 18).some((c) => Math.abs((c.x - x) * p.dx + (c.z - z) * p.dz) < 4.5);
    return crossed || kerbs.nearest(x, z, 0.35) ? null : { x, z, nx, nz, block: kerb.edge.block };
  }
}

export { FURNITURE, MAIN_RANK, createSpots, createKerbs, kerbs, roadNear, placeLamps, placeFurniture, placeRailings, layLamps, layFurniture, layRailings };
