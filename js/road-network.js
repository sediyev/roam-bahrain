import { GEO } from './bahrain-geodata.js';
import { AREA, onGround } from './city-config.js';
import { ON_GROUND, RAISED, createRaised, profileOf } from './flyovers.js';
import { polygonBoxOverlaps } from './building-collision.js';
import { pointInPolygon, distToSegment } from './polygon.js';
import { finish, inSlices } from './slices.js';

// Drivable road network, from the mapped centrelines (GEO.roadGraph) and the kerbs of the raised blocks.
//
// The map's links become streets: chains of links without a junction in between, their bends rounded. Main roads are
// mapped as two parallel one-way carriageways with their own turning lanes, so one real crossroads is a cluster of map
// nodes: nodes too close together to queue between become one junction. Every street running between two junctions
// gives an edge per direction of travel, a (curved) centreline from the junction it leaves to the stop line it ends
// at, with its lanes as offsets to the right of it. Across a junction, vehicles follow curves from lane to lane
// (makeCurve). A roundabout stays what it is: a ring of short one-way edges with right of way over those joining it.
//
// Flyovers: where the map has heights (js/flyovers.js), streets carry their `profile` with them, and edges and the curves
// between them their heights, `h`: null on the ground. Two roads at different heights have no junction where they cross
// and know nothing of each other. A raised road is bounded by its parapets instead of the kerbs, and nobody crosses it on
// foot.
//
// Conventions: north = -z, east = +x, traffic keeps right. A direction (dx, dz) has its right at (-dz, dx).

const CROSSWALK = 2.5; // depth of the crossing between a junction and its stop lines
const CAR_ROOM = 7; // m: a street with less room to queue on than this is part of the junction around it
const LANE_WIDTH = 3.65; // at most
const LANE_APART = 2.9; // m between lane centres for two vehicles side by side
const LANE_PASS = 2.5; // ... of the two directions, where it is narrow
const STORAGE = 30; // m: vehicles queue on a street within a junction only if it has room for several
const MERGE_REACH = 45; // m: how far out two roads merging or forking are kept apart
const JUNCTION_SPAN = 42; // m: the largest unsignalled junction, and with signals (larger, the lights change before the
const SIGNAL_SPAN = 60; // last ones are across, and the queues grow)
const SPAN_MAX = 28; // m: the widest roadway people cross in one go
const SPAN_INFORMAL = 12.5; // ... where no crossing is marked
const EDGE_OF_MAP = 1.5; // m
const BETWEEN_LIGHTS = 25; // m between two lines with lights that are crossed in one go
const APART = 2.5; // m of height between two roads that have nothing to do with each other
// Speed limits by the map's road rank (0 motorway ... 7 living street), m/s: 80 km/h on the highways, 50 in the
// streets, and what one actually drives in the lanes of the old town
const LIMITS = [22.2, 22.2, 18, 14, 12.5, 10, 8.5, 6];
const SIDE_ACC = 3.5; // m/s²: sideways, in bends (traffic.js scales it for buses)

const DEG = Math.PI / 180;
const length = (x, z) => Math.sqrt(x * x + z * z); // (several times as fast as Math.hypot, where that counts)

// =====================================================================================================================
// Ground: kerbs and obstacles by cell
// =====================================================================================================================
const KERB_CELL = 16;
const key = (ix, iz) => (ix + 4096) * 8192 + iz + 4096;

function indexKerbs(sidewalks) {
  // The kerbs in each cell: { edges: [ax, az, bx, bz, ...], owners: [the sidewalk each belongs to], centre: the sidewalk at
  // its middle (undefined until asked for) }; of a cell without any, just the latter
  const cells = new Map();
  const areas = new Map();
  const put = (map, k, item) => {
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  };
  for (const s of sidewalks) {
    const P = s.polygon;
    for (let ix = Math.floor(s.minX / 128); ix <= Math.floor(s.maxX / 128); ix++) {
      for (let iz = Math.floor(s.minZ / 128); iz <= Math.floor(s.maxZ / 128); iz++) put(areas, key(ix, iz), s);
    }
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const a = P[j], b = P[i];
      for (let ix = Math.floor(Math.min(a.x, b.x) / KERB_CELL); ix <= Math.floor(Math.max(a.x, b.x) / KERB_CELL); ix++) {
        for (let iz = Math.floor(Math.min(a.z, b.z) / KERB_CELL); iz <= Math.floor(Math.max(a.z, b.z) / KERB_CELL); iz++) {
          const k = key(ix, iz);
          let c = cells.get(k);
          if (!c) cells.set(k, (c = { edges: [], owners: [], centre: undefined }));
          c.edges.push(a.x, a.z, b.x, b.z);
          c.owners.push(s);
        }
      }
    }
  }
  const none = [];
  // The sidewalk (one per block) at (x, z), or null on the roadway or over water: the one at the middle of the cell, but
  // for the kerbs crossed on the way from there
  function at(x, z) {
    const ix = Math.floor(x / KERB_CELL), iz = Math.floor(z / KERB_CELL), k = key(ix, iz);
    const cx = (ix + 0.4871) * KERB_CELL, cz = (iz + 0.5233) * KERB_CELL; // (on no kerb: these like round numbers)
    let c = cells.get(k);
    if (!c) cells.set(k, (c = { edges: none, owners: none, centre: undefined }));
    if (c.centre === undefined) {
      const list = areas.get(key(Math.floor(cx / 128), Math.floor(cz / 128))) || none;
      c.centre = list.find((s) => cx >= s.minX && cx <= s.maxX && cz >= s.minZ && cz <= s.maxZ && (s.block?.holds ? s.block.holds(cx, cz) : pointInPolygon(s.polygon, cx, cz))) || null;
    }
    const E = c.edges, dx = x - cx, dz = z - cz;
    let on = c.centre;
    for (let i = 0; i < E.length; i += 4) {
      const ax = E[i], az = E[i + 1], bx = E[i + 2], bz = E[i + 3];
      if (dx * (az - cz) - dz * (ax - cx) > 0 === dx * (bz - cz) - dz * (bx - cx) > 0) continue;
      const ex = bx - ax, ez = bz - az;
      if (ex * (cz - az) - ez * (cx - ax) > 0 === ex * (z - az) - ez * (x - ax) > 0) continue;
      flips.push(c.owners[i / 4]);
    }
    if (flips.length) {
      // (off one block and maybe onto another)
      const odd = (s) => flips.filter((o) => o === s).length % 2 === 1;
      if (on && odd(on)) on = null;
      if (!on) on = flips.find((s) => s !== c.centre && odd(s)) || null;
      flips.length = 0;
    }
    return on;
  }
  const flips = [];
  // Metres to the nearest kerb, `reach` if none is as near as that
  function distance(x, z, reach) {
    let best = reach;
    for (let ix = Math.floor((x - reach) / KERB_CELL); ix <= Math.floor((x + reach) / KERB_CELL); ix++) {
      for (let iz = Math.floor((z - reach) / KERB_CELL); iz <= Math.floor((z + reach) / KERB_CELL); iz++) {
        const E = cells.get(key(ix, iz))?.edges;
        if (E) for (let k = 0; k < E.length; k += 4) best = Math.min(best, distToSegment(x, z, E[k], E[k + 1], E[k + 2], E[k + 3]));
      }
    }
    return best;
  }
  return { at, distance };
}

// What bounds a street, asked as the kerbs are: these, and where it is raised the parapets. `heightAt(x, z)`: of the street
function boundsAt({ kerbs, raised, inside }, heightAt) {
  const beyond = {}; // (what one is on off the deck; but over the border the deck of the area next door goes on)
  const up = (x, z) => heightAt(x, z) > ON_GROUND;
  return {
    at: (x, z) => (up(x, z) ? (raised.at(x, z) === null && inside(x, z) ? beyond : null) : kerbs.at(x, z)),
    distance: (x, z, reach) => (up(x, z) ? Math.min(reach, Math.max(0, raised.room(x, z, Math.min(reach, 3)))) : kerbs.distance(x, z, reach))
  };
}

const OBSTACLE_CELL = 32;
function indexObstacles(obstacles) {
  const cells = new Map();
  for (const r of obstacles) {
    if (r.curb) continue;
    for (let ix = Math.floor(r.minX / OBSTACLE_CELL); ix <= Math.floor(r.maxX / OBSTACLE_CELL); ix++) {
      for (let iz = Math.floor(r.minZ / OBSTACLE_CELL); iz <= Math.floor(r.maxZ / OBSTACLE_CELL); iz++) {
        const k = key(ix, iz);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(r);
      }
    }
  }
  // Does r's real outline (a building's polygon, a turned box, else its bounds) reach into the box?
  function overlaps(r, minX, maxX, minZ, maxZ) {
    const x = (minX + maxX) / 2, z = (minZ + maxZ) / 2, hx = (maxX - minX) / 2, hz = (maxZ - minZ) / 2;
    if (r.polygon) return polygonBoxOverlaps(r.polygon, x, z, hx, hz);
    if (!r.obb) return true;
    const o = r.obb, ex = x - o.cx, ez = z - o.cz;
    const ac = Math.abs(o.cs), as = Math.abs(o.sn);
    return Math.abs(ex * o.cs - ez * o.sn) < o.hx + hx * ac + hz * as && Math.abs(ex * o.sn + ez * o.cs) < o.hz + hx * as + hz * ac;
  }
  return function blocked(minX, maxX, minZ, maxZ) {
    for (let ix = Math.floor(minX / OBSTACLE_CELL); ix <= Math.floor(maxX / OBSTACLE_CELL); ix++) {
      for (let iz = Math.floor(minZ / OBSTACLE_CELL); iz <= Math.floor(maxZ / OBSTACLE_CELL); iz++) {
        for (const r of cells.get(key(ix, iz)) || []) {
          if (r.minX < maxX && r.maxX > minX && r.minZ < maxZ && r.maxZ > minZ && overlaps(r, minX, maxX, minZ, maxZ)) return true;
        }
      }
    }
    return false;
  };
}

// =====================================================================================================================
// Lines
// =====================================================================================================================
// A polyline with its corners rounded, up to `room` metres off the corner, and further (a car needs a radius of over 4 m)
// where `clear(x, z)` says the kerbs leave room for it. `ease`: smooth what is too sharp to drive even then
const WIDE_ROOM = 5; // m off a corner, at most
function roundCorners(pts, room, clear, ease = true) {
  const P = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) > 0.05);
  const out = [P[0]];
  for (let i = 1; i + 1 < P.length; i++) {
    const a = P[i - 1], b = P[i], c = P[i + 1];
    const l0 = Math.hypot(b.x - a.x, b.z - a.z), l1 = Math.hypot(c.x - b.x, c.z - b.z);
    const ux = (b.x - a.x) / l0, uz = (b.z - a.z) / l0, vx = (c.x - b.x) / l1, vz = (c.z - b.z) / l1;
    const turn = Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz);
    const half = Math.abs(turn) / 2;
    if (half < 1 * DEG) { out.push(b); continue; }
    if (half > 80 * DEG) { out.push(b); continue; }
    // tangent length: an arc of radius r cuts the corner by r (1 / cos - 1) and leaves the lines r tan before it
    const most = Math.min(l0 * (i === 1 ? 0.9 : 0.49), l1 * (i + 2 === P.length ? 0.9 : 0.49));
    const n = Math.max(1, Math.ceil(Math.abs(turn) / (7 * DEG)));
    const side = Math.sign(turn); // centre to the right (+) or left
    for (let off = half > 20 * DEG ? Math.max(room, WIDE_ROOM) : room; ; off -= 0.5) {
      const t = Math.min(most, (Math.max(off, room) / (1 / Math.cos(half) - 1)) * Math.tan(half), 60), r = t / Math.tan(half);
      const sx = b.x - ux * t, sz = b.z - uz * t;
      const cx = sx - uz * r * side, cz = sz + ux * r * side;
      const arc = [];
      for (let k = 0; k <= n; k++) {
        const w = (turn * k) / n, cs = Math.cos(w), sn = Math.sin(w);
        const px = sx - cx, pz = sz - cz;
        arc.push({ x: cx + px * cs - pz * sn, z: cz + px * sn + pz * cs });
      }
      if (off > room && !arc.every((p) => clear(p.x, p.z))) continue;
      out.push(...arc);
      break;
    }
  }
  if (P.length > 1) out.push(P[P.length - 1]);
  const line = out.filter((p, i) => i === 0 || Math.hypot(p.x - out[i - 1].x, p.z - out[i - 1].z) > 0.02);
  return ease ? easeBends(line, room, clear) : line;
}

// Corners mapped as several little ones a few metres apart are still too sharp to drive then: these stretches get
// smoothed until a point of them has moved by `room`, or more where that is clear
function easeBends(pts, room, clear) {
  const L = makeLine(pts), tight = [];
  const p = { x: 0, z: 0, dx: 0, dz: 0 }, q = { x: 0, z: 0, dx: 0, dz: 0 };
  for (let i = 1; i + 1 < L.n; i++) {
    if (tight.length && L.s[i] < tight[tight.length - 1] + 1) continue;
    linePoint(L, Math.max(0, L.s[i] - 2), 0, p);
    linePoint(L, Math.min(L.len, L.s[i] + 2), 0, q);
    if (p.dx * q.dx + p.dz * q.dz < 0.84) tight.push(L.s[i]); // tighter than a radius of about 7 m
  }
  if (!tight.length) return pts;
  const out = [];
  let from = 0;
  const upTo = (s) => { for (let i = 0; i < L.n; i++) if (L.s[i] >= from && L.s[i] < s) out.push(pts[i]); };
  for (let k = 0; k < tight.length; k++) {
    let last = k;
    while (last + 1 < tight.length && tight[last + 1] - tight[last] < 16) last++;
    const s0 = Math.max(from, tight[k] - 9), s1 = Math.min(L.len, tight[last] + 9), n = Math.ceil((s1 - s0) / 0.75);
    const at = Array.from({ length: n + 1 }, (_, i) => { linePoint(L, s0 + ((s1 - s0) * i) / n, 0, p); return { x: p.x, z: p.z }; });
    let to = at;
    for (let round = 0; round < 80; round++) {
      const next = to.map((b, i) => (i % n ? { x: (to[i - 1].x + b.x + to[i + 1].x) / 3, z: (to[i - 1].z + b.z + to[i + 1].z) / 3 } : b));
      const off = (b, i) => length(b.x - at[i].x, b.z - at[i].z);
      if (next.some((b, i) => off(b, i) > room && (off(b, i) > WIDE_ROOM || !clear(b.x, b.z)))) break;
      to = next;
    }
    upTo(s0 - 0.05);
    out.push(...to);
    from = s1 + 0.05;
    k = last;
  }
  upTo(Infinity);
  return out;
}

/**
 * A line to measure along: points (x, z), distance s from its start, unit tangents (tx, tz) and the offset (nx, nz) of
 * a line 1 m to the right of it (longer than 1 at a corner, so that lines beside it keep their distance). And the box
 * around it.
 */
function makeLine(pts) {
  const n = pts.length, L = { n, len: 0 };
  for (const k of ['x', 'z', 's', 'tx', 'tz', 'nx', 'nz']) L[k] = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    L.x[i] = pts[i].x;
    L.z[i] = pts[i].z;
    if (i) L.s[i] = L.s[i - 1] + length(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  L.len = L.s[n - 1];
  L.minX = Math.min(...L.x); L.maxX = Math.max(...L.x); L.minZ = Math.min(...L.z); L.maxZ = Math.max(...L.z);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let ux = pts[i].x - pts[a].x, uz = pts[i].z - pts[a].z, vx = pts[b].x - pts[i].x, vz = pts[b].z - pts[i].z;
    const lu = length(ux, uz), lv = length(vx, vz);
    if (lu) { ux /= lu; uz /= lu; } else { ux = vx / lv; uz = vz / lv; }
    if (lv) { vx /= lv; vz /= lv; } else { vx = ux; vz = uz; }
    const l = length(ux + vx, uz + vz) || 1;
    const tx = (ux + vx) / l, tz = (uz + vz) / l;
    const miter = 1 / Math.max(0.5, tx * ux + tz * uz);
    L.tx[i] = tx; L.tz[i] = tz;
    L.nx[i] = -tz * miter; L.nz[i] = tx * miter;
  }
  return L;
}

/** Point and unit direction s metres along line L, `o` metres to the right of it; straight on beyond its ends */
function linePoint(L, s, o, out) {
  let lo = 0, hi = L.n - 1;
  const S = L.s;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (S[mid] <= s) lo = mid;
    else hi = mid;
  }
  const t = (s - S[lo]) / (S[hi] - S[lo] || 1), c = t < 0 ? 0 : t > 1 ? 1 : t;
  const over = s < 0 ? s : s > L.len ? s - L.len : 0;
  const dx = L.tx[lo] + (L.tx[hi] - L.tx[lo]) * c, dz = L.tz[lo] + (L.tz[hi] - L.tz[lo]) * c;
  const l = length(dx, dz) || 1;
  out.dx = dx / l;
  out.dz = dz / l;
  out.x = L.x[lo] + (L.x[hi] - L.x[lo]) * c + (L.nx[lo] + (L.nx[hi] - L.nx[lo]) * c) * o + out.dx * over;
  out.z = L.z[lo] + (L.z[hi] - L.z[lo]) * c + (L.nz[lo] + (L.nz[hi] - L.nz[lo]) * c) * o + out.dz * over;
  return out;
}

// The stretch of line L from s0 to s1, turned round if `back`
function cutLine(L, s0, s1, back) {
  const at = { x: 0, z: 0, dx: 0, dz: 0 };
  const pts = [];
  const add = (s) => { linePoint(L, s, 0, at); pts.push({ x: at.x, z: at.z }); };
  add(s0);
  for (let i = 0; i < L.n; i++) if (L.s[i] > s0 + 0.05 && L.s[i] < s1 - 0.05) pts.push({ x: L.x[i], z: L.z[i] });
  add(s1);
  return makeLine(back ? pts.reverse() : pts);
}

/** Height of a street with a profile { line, h } nearest to (x, z); 0 for one without */
function heightOn(profile, x, z) {
  if (!profile) return 0;
  const { line: L, h } = profile, { s } = nearestOn(L, x, z);
  let lo = 0, hi = L.n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (L.s[mid] <= s) lo = mid;
    else hi = mid;
  }
  return h[lo] + (h[hi] - h[lo]) * Math.max(0, Math.min(1, (s - L.s[lo]) / (L.s[hi] - L.s[lo] || 1)));
}
/** Heights of line L every SPEED_STEP metres, where the `profile` puts it on the deck; null if all of it is on the ground */
function heightsAlong(L, profile, raised) {
  if (!profile) return null;
  const p = { x: 0, z: 0, dx: 0, dz: 0 }, out = new Float32Array(Math.max(2, Math.ceil(L.len / SPEED_STEP) + 1));
  let most = 0;
  for (let k = 0; k < out.length; k++) {
    linePoint(L, Math.min(L.len, k * SPEED_STEP), 0, p);
    const guess = heightOn(profile, p.x, p.z), deck = raised.at(p.x, p.z);
    out[k] = deck !== null && Math.abs(deck - guess) < 1 ? deck : guess;
    most = Math.max(most, out[k]);
  }
  return most > 0.005 ? out : null;
}
/** The height s metres along an edge, and with `out` as { h, slope } also how much it rises per metre */
function edgeHeight({ h, len }, s, out = null) {
  if (!h) {
    if (out) out.h = out.slope = 0;
    return 0;
  }
  const n = h.length - 1, end = (n - 1) * SPEED_STEP, c = Math.max(0, Math.min(len, s));
  // (the last step is shorter)
  const i = c >= end ? n - 1 : Math.floor(c / SPEED_STEP), step = i === n - 1 ? Math.max(0.01, len - end) : SPEED_STEP;
  const t = Math.min(1, (c - i * SPEED_STEP) / step), y = h[i] + (h[i + 1] - h[i]) * t;
  if (out) { out.h = y; out.slope = (h[i + 1] - h[i]) / step; }
  return y;
}
/** The same along a curve across a junction */
function curveHeight({ h, s: S, n }, s, out = null) {
  if (!h) {
    if (out) out.h = out.slope = 0;
    return 0;
  }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (S[mid] <= s) lo = mid;
    else hi = mid;
  }
  const step = S[hi] - S[lo] || 1, y = h[lo] + (h[hi] - h[lo]) * Math.max(0, Math.min(1, (s - S[lo]) / step));
  if (out) { out.h = y; out.slope = (h[hi] - h[lo]) / step; }
  return y;
}

// =====================================================================================================================
// Streets: chains of the map's links without a junction in between
// =====================================================================================================================
const LINK_WIDTH = 7.6; // the map's slip roads and turning lanes: one lane

// Lanes each way: [along the link, against it], none on two-way lanes too narrow for two cars to pass
function laneCounts({ w, lanes, dir }) {
  if (!lanes) return [0, 0];
  if (dir === 0) return w >= 12.5 ? [2, 2] : [1, 1];
  return [w === LINK_WIDTH || w < 7.5 ? 1 : w < 9.9 ? 2 : 3, 0];
}

// Offsets of `count` lanes between two lines `left` and `right` metres to the right of the centreline
function laneOffsets(count, left, right) {
  const wide = Math.min(LANE_WIDTH, (right - left) / count), mid = (left + right) / 2;
  return Array.from({ length: count }, (_, i) => mid + (i - (count - 1) / 2) * wide);
}

// Lane offsets of every street, both ways: s.offsets = [along it, against it (to the right of someone driving that
// way)]. Where no median parts two carriageways, they overlap on the map: each keeps to its side of the middle.
function* layLanes(streets, kerbs) {
  const at = { x: 0, z: 0, dx: 0, dz: 0 };
  const cells = new Map();
  const samples = [];
  yield* inSlices(streets, 300, (s) => {
    const list = [];
    for (let i = 0, n = Math.max(1, Math.round(s.line.len / 5)); i < n; i++) {
      linePoint(s.line, ((i + 0.5) / n) * s.line.len, 0, at);
      const p = { s, x: at.x, z: at.z, dx: at.dx, dz: at.dz, h: heightOn(s.profile, at.x, at.z) };
      list.push(p);
      const k = key(Math.floor(p.x / 16), Math.floor(p.z / 16));
      if (cells.has(k)) cells.get(k).push(p);
      else cells.set(k, [p]);
    }
    samples.push(list);
  });
  yield* inSlices(streets, 60, (s, index) => {
    const reach = (side) => {
      const gaps = samples[index].map((p) => {
        let gap = s.half;
        const ix = Math.floor(p.x / 16), iz = Math.floor(p.z / 16);
        for (let i = ix - 1; i <= ix + 1; i++) {
          for (let j = iz - 1; j <= iz + 1; j++) {
            for (const q of cells.get(key(i, j)) || []) {
              if (q.s === s || Math.abs(p.dx * q.dx + p.dz * q.dz) < 0.94 || Math.abs(p.h - q.h) > APART) continue;
              const ex = q.x - p.x, ez = q.z - p.z, off = (-ex * p.dz + ez * p.dx) * side;
              if (Math.abs(ex * p.dx + ez * p.dz) >= 3 || off <= 0.5 || off >= s.half + q.s.half) continue;
              gap = Math.min(gap, off - Math.min(q.s.half, off / 2));
            }
          }
        }
        return gap;
      }).sort((a, b) => a - b);
      return gaps[Math.floor(gaps.length * 0.3)];
    };
    const left = s.oneWay ? reach(-1) : s.half, right = reach(1);
    if (!s.oneWay) {
      const across = Math.max(LANE_PASS, Math.min(left, right)); // (oncoming cars have to pass, whatever runs beside it)
      s.offsets = s.lanes.map((n) => laneOffsets(n, 0, across));
      keepOff(s, samples[index]);
      return;
    }
    // (roundabouts are driven in a single file: from an inner lane there would be no way out)
    const count = s.ring >= 0 ? 1 : Math.max(1, Math.min(s.lanes[0], Math.floor((left + right) / LANE_APART)));
    s.lanes = [count, 0];
    s.offsets = [laneOffsets(count, -left, right), []];
    keepOff(s, samples[index]);
  });

  // Where a kerb stands further out into the roadway than the map's width says, the lanes move over (all of them, all
  // the way: it is a matter of decimetres)
  function keepOff(s, list) {
    const across = [...s.offsets[0], ...s.offsets[1].map((o) => -o)], right = Math.max(...across), left = Math.min(...across);
    const bounds = s.bounds || kerbs;
    const free = (o) => {
      let least = 1.2;
      for (const p of list) {
        const x = p.x - p.dz * o, z = p.z + p.dx * o;
        least = Math.min(least, bounds.at(x, z) ? -bounds.distance(x, z, 2) : bounds.distance(x, z, least > 0 ? least : 0.01));
      }
      return least;
    };
    const r = free(right), l = free(left);
    if (Math.min(r, l) >= 1) return;
    const by = Math.max(-1.2, Math.min(1.2, r < l ? r - Math.min(1.2, (r + l) / 2) : Math.min(1.2, (r + l) / 2) - l));
    s.offsets = [s.offsets[0].map((o) => o + by), s.offsets[1].map((o) => o - by)];
  }
}

// The map's links as { a, b (nodes), pts, w, lanes: [along, against], rank, name, slip, ring, len }, one-way ones
// along their direction of travel. Their road's rank is the one of the named line of GEO.roads they were cut from.
function* readLinks({ roadGraph, roads = [] }) {
  const { nodes, links, names } = roadGraph;
  const cells = new Map();
  for (const [, , , , rank, flat] of roads) {
    for (let i = 0; i + 3 < flat.length; i += 2) {
      const [ax, az, bx, bz] = flat.slice(i, i + 4);
      for (let ix = Math.floor((Math.min(ax, bx) - 1) / 64); ix <= Math.floor((Math.max(ax, bx) + 1) / 64); ix++) {
        for (let iz = Math.floor((Math.min(az, bz) - 1) / 64); iz <= Math.floor((Math.max(az, bz) + 1) / 64); iz++) {
          const k = key(ix, iz);
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push([ax, az, bx, bz, rank]);
        }
      }
    }
  }
  const rankAt = (x, z, w) => {
    let best = 1.5, rank = w >= 10.6 ? 2 : w >= 9 ? 3 : w >= 7.6 ? 4 : 6;
    for (const [ax, az, bx, bz, r] of cells.get(key(Math.floor(x / 64), Math.floor(z / 64))) || []) {
      const d = distToSegment(x, z, ax, az, bx, bz);
      if (d < best) { best = d; rank = r; }
    }
    return rank;
  };
  yield;
  const out = [];
  yield* inSlices(links, 500, (link) => {
    let [a, b, name, w, lanes, dir, inner] = link, profile = profileOf(link, nodes);
    let pts = [{ x: nodes[a * 2], z: nodes[a * 2 + 1] }];
    for (let i = 0; i < inner.length; i += 2) pts.push({ x: inner[i], z: inner[i + 1] });
    pts.push({ x: nodes[b * 2], z: nodes[b * 2 + 1] });
    if (dir < 0) { [a, b] = [b, a]; pts = pts.reverse(); profile = profile?.reverse(); }
    let len = 0, mid = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      len += l;
      if (l > Math.hypot(pts[mid + 1].x - pts[mid].x, pts[mid + 1].z - pts[mid].z)) mid = i - 1;
    }
    const rank = rankAt((pts[mid].x + pts[mid + 1].x) / 2, (pts[mid].z + pts[mid + 1].z) / 2, w);
    out.push({
      a, b, pts, w, len, rank, name: names[name], ring: -1, profile,
      lanes: laneCounts({ w, lanes, dir }), oneWay: dir !== 0, slip: w === LINK_WIDTH && dir !== 0
    });
  });
  return out;
}

// Roundabouts: rounds of one-way links turning left all the way (counterclockwise from above, traffic keeping right),
// about as round as a circle and at most ~45 m across. Marks their links with their number and returns their lengths.
function findRings(links, nodeCount) {
  const out = Array.from({ length: nodeCount }, () => []);
  for (const l of links) if (l.oneWay && l.lanes[0]) out[l.a].push(l);
  const heading = (p, q) => Math.atan2(q.z - p.z, q.x - p.x);
  const rings = [];
  for (const first of links) {
    if (!first.oneWay || !first.lanes[0] || first.ring >= 0) continue;
    const path = [first], seen = new Set([first.a]);
    let len = first.len, l = first;
    while (l && l.b !== first.a && len < 145 && !seen.has(l.b)) {
      seen.add(l.b);
      const h = heading(l.pts[l.pts.length - 2], l.pts[l.pts.length - 1]);
      let next = null, least = 9;
      for (const m of out[l.b]) { // the leftmost way on
        const turn = Math.atan2(Math.sin(heading(m.pts[0], m.pts[1]) - h), Math.cos(heading(m.pts[0], m.pts[1]) - h));
        if (turn < least) { least = turn; next = m; }
      }
      if (next) { path.push(next); len += next.len; }
      l = next;
    }
    if (!l || l.b !== first.a || len >= 145) continue;
    const outline = path.flatMap((m) => m.pts.slice(0, -1));
    let area = 0;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) area += (outline[j].x * outline[i].z - outline[i].x * outline[j].z) / 2;
    if (-area * 4 * Math.PI < 0.9 * len * len) continue;
    for (const m of path) m.ring = rings.length;
    rings.push(len);
  }
  return rings;
}

// Join links end to end where nothing else meets them. `stays(node)`: keep a node there anyway. Streets: { a, b, line, w,
// half, lanes, oneWay, rank, name, slip, ring }
function* joinLinks(links, nodeCount, grounds, stays) {
  const { kerbs } = grounds;
  const ends = Array.from({ length: nodeCount }, () => []);
  for (const l of links) { ends[l.a].push({ l, end: 0 }); ends[l.b].push({ l, end: 1 }); }
  const through = (n) => {
    if (ends[n].length !== 2 || stays(n)) return false;
    const [p, q] = ends[n];
    if (p.l === q.l || p.l.oneWay !== q.l.oneWay || p.l.ring !== q.l.ring || p.l.slip !== q.l.slip || p.l.lanes[0] !== q.l.lanes[0]) return false;
    return !p.l.oneWay || p.end !== q.end;
  };
  const done = new Set(), streets = [];
  const chain = (start, l0) => {
    const parts = [];
    let n = start, l = l0;
    do {
      done.add(l);
      parts.push({ l, back: l.a !== n });
      n = l.a !== n ? l.a : l.b;
      if (!through(n)) break;
      l = ends[n][0].l === l ? ends[n][1].l : ends[n][0].l;
    } while (!done.has(l));
    let pts = [];
    for (const { l: m, back } of parts) {
      const p = back ? m.pts.slice().reverse() : m.pts;
      pts.push(...(pts.length ? p.slice(1) : p));
    }
    let high = null;
    if (parts.some(({ l: m }) => m.profile)) {
      high = [];
      for (const { l: m, back } of parts) {
        const p = m.profile || m.pts.map((q) => ({ ...q, h: 0 }));
        high.push(...(back ? p.slice().reverse() : p).slice(high.length ? 1 : 0));
      }
    }
    let a = start, b = n;
    if (l0.oneWay && parts[0].back) { [a, b] = [b, a]; pts = pts.reverse(); high = high?.reverse(); }
    const profile = high && { line: makeLine(high), h: high.map((p) => p.h) };
    const bounds = profile ? boundsAt(grounds, (x, z) => heightOn(profile, x, z)) : kerbs;
    const w = Math.min(...parts.map((p) => p.l.w)), main = parts.reduce((p, q) => (q.l.len > p.l.len ? q : p)).l;
    // (round a corner, a single lane may run anywhere between the kerbs, several only in the middle)
    const need = l0.lanes[0] + l0.lanes[1] === 1 ? 1.25 : w / 2 - 0.6;
    const clear = (x, z) => !bounds.at(x, z) && bounds.distance(x, z, need) >= need;
    // (a roundabout is as round as it can be: its ends held fast, easing it would only flatten it)
    const line = makeLine(roundCorners(pts, Math.max(0.4, Math.min(1.8, w / 2 - 1.2)), clear, l0.ring < 0));
    streets.push({
      a, b, line, w, half: w / 2, lanes: l0.lanes, oneWay: l0.oneWay, slip: l0.slip, ring: l0.ring, profile, bounds,
      rank: main.rank, name: main.name, stops: [1, 1], crossing: [null, null]
    });
  };
  for (let n = 0; n < nodeCount; n++) {
    if (!through(n)) for (const { l } of ends[n]) if (!done.has(l)) chain(n, l);
    if (n % 150 === 149) yield;
  }
  for (const l of links) if (!done.has(l)) chain(l.a, l); // a round without any junction
  return streets;
}

// The point of line L nearest to (x, z): { s, d (m), side (m to the right of L), end: beyond an end of it }
function nearestOn(L, x, z, from = 0, to = L.len) {
  const best = { s: 0, d: Infinity, side: 0, end: true };
  for (let i = 0; i + 1 < L.n; i++) {
    if (L.s[i + 1] < from || L.s[i] > to) continue;
    const l = L.s[i + 1] - L.s[i], ux = (L.x[i + 1] - L.x[i]) / l, uz = (L.z[i + 1] - L.z[i]) / l;
    const px = x - L.x[i], pz = z - L.z[i];
    const t = px * ux + pz * uz, c = t < 0 ? 0 : t > l ? l : t;
    const d = length(px - ux * c, pz - uz * c);
    if (d >= best.d) continue;
    best.d = d;
    best.s = L.s[i] + c;
    best.side = pz * ux - px * uz;
    best.end = (i === 0 && t < 0) || (i + 2 === L.n && t > l);
  }
  return best;
}

// =====================================================================================================================
// Junctions: map nodes with too little road between them for a car to wait on, as one
// =====================================================================================================================
const point = { x: 0, z: 0, dx: 0, dz: 0 };
// The point t metres into street s from one of its ends (0, 1) and o metres to the right, looking away from that end
function fromEnd(s, end, t, o, out) {
  if (!end) return linePoint(s.line, t, o, out);
  linePoint(s.line, s.line.len - t, -o, out);
  out.dx = -out.dx;
  out.dz = -out.dz;
  return out;
}

// Groups the ends of the streets into junctions { nodes, ends: [{ street, end }], signal, ring }, sets every street's
// `junctions` (at its ends), `trims` (m from its ends to where it is clear of the roads crossing or joining it there)
// and `inner` (too short to queue on: part of a junction)
function* groupJunctions(streets, pos, signals) {
  const parent = pos.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const groups = new Map(); // root -> junction
  const ringNodes = new Set();
  const join = (n, end) => {
    if (!groups.has(n)) groups.set(n, { nodes: [n], ends: [], signal: signals.has(n), ring: -1, stale: true });
    groups.get(n).ends.push(end);
  };
  for (const s of streets) {
    s.tracks = [...s.offsets[0], ...s.offsets[1].map((o) => -o)]; // lanes across it, to the right of its line
    s.trims = [1, 1];
    join(s.a, { street: s, end: 0 });
    join(s.b, { street: s, end: 1 });
    if (s.ring >= 0) for (const n of [s.a, s.b]) { ringNodes.add(n); groups.get(n).ring = s.ring; }
  }
  const width = (nodes) => {
    let most = 0;
    for (const a of nodes) for (const b of nodes) most = Math.max(most, Math.hypot(pos[a].x - pos[b].x, pos[a].z - pos[b].z));
    return most;
  };
  function unite(a, b, stretch = 1) {
    a = root(a);
    b = root(b);
    if (a === b) return false;
    const A = groups.get(a), B = groups.get(b);
    if (A.ring >= 0 || B.ring >= 0) return false;
    const nodes = [...A.nodes, ...B.nodes], signal = A.signal || B.signal;
    if (width(nodes) > (signal ? SIGNAL_SPAN : JUNCTION_SPAN) * stretch) return false;
    parent[b] = a;
    groups.set(a, { nodes, ends: [...A.ends, ...B.ends], signal, ring: -1, stale: true });
    groups.delete(b);
    return true;
  }
  const junctionOf = (s, end) => groups.get(root(end ? s.b : s.a));

  // Is street s, t metres from the end where it meets junction g, still in the way of q, another street there?
  // Of a road crossing it: any of its width on that road's; of one leaving the junction alongside: vehicles in their
  // lanes could touch
  const P = { x: 0, z: 0, dx: 0, dz: 0 }, C = { x: 0, z: 0, dx: 0, dz: 0 }, D = { x: 0, z: 0, dx: 0, dz: 0 };
  function meets(s, end, t, q, g) {
    const starts = junctionOf(q, 0) === g, stops = junctionOf(q, 1) === g;
    const from = starts ? 0 : q.line.len - 75, to = stops ? q.line.len : 75;
    fromEnd(s, end, t, 0, P);
    const near = nearestOn(q.line, P.x, P.z, from, to);
    if (near.d > s.half + q.half + 4) return false;
    linePoint(q.line, near.s, 0, D);
    const along = P.dx * D.dx + P.dz * D.dz;
    if (starts !== stops && q.ring < 0 && Math.abs(along) > 0.9) {
      if (along * (starts ? 1 : -1) < 0 || near.end) return false; // (the road going on beyond the junction)
      const flip = (end ? -1 : 1) * Math.sign(along);
      return s.tracks.some((a) => q.tracks.some((b) => Math.abs(near.side + a * flip - b) < LANE_APART));
    }
    for (const o of [0, s.half - 0.4, 0.4 - s.half]) {
      fromEnd(s, end, t, o, C);
      const n = nearestOn(q.line, C.x, C.z, from, to);
      if (!n.end && n.d < q.half - 0.2) return true;
    }
    return false;
  }
  function trim(s, end) {
    const g = junctionOf(s, end);
    if (s.ring >= 0) return Math.min(1, s.line.len * 0.2);
    let last = -1;
    const others = [...new Set(g.ends.map((e) => e.street))].filter((q) => q !== s);
    if (!others.length) return 1;
    for (let t = 0; t <= Math.min(MERGE_REACH, s.line.len) && t - last < 5; t += 1) if (others.some((q) => meets(s, end, t, q, g))) last = t;
    return last < 0 ? 0.8 : last + 1;
  }

  const ringEnd = (s) => ringNodes.has(s.a) || ringNodes.has(s.b);
  const free = streets.filter((s) => s.ring < 0 && !ringEnd(s)).sort((p, q) => p.line.len - q.line.len);
  for (const s of free) if (s.line.len < (signals.has(s.a) && signals.has(s.b) ? 36 : 12)) unite(s.a, s.b);
  yield;
  function* settle(taken) {
    for (let round = 0, changed = true; changed && round < 10; round++) {
      changed = false;
      const stale = [...groups.values()].filter((g) => g.stale);
      yield* inSlices(stale, 40, (g) => {
        g.stale = false;
        for (const { street, end } of g.ends) street.trims[end] = trim(street, end);
      });
      // (where that takes a larger junction than most, only once no car at all fits)
      for (const s of free) {
        const left = s.line.len - s.trims[0] - s.trims[1] - taken(s);
        if (left < CAR_ROOM && unite(s.a, s.b, round > 1 && left < 4 ? 1.6 : 1)) changed = true;
      }
    }
  }
  yield* settle(() => 0);
  // then, between two carriageways at the lights, those a crossing leaves no room on
  yield* settle((s) => (s.oneWay && (junctionOf(s, 0).signal || junctionOf(s, 1).signal) ? CROSSWALK + 2 : 0));
  for (const s of streets) {
    s.junctions = [junctionOf(s, 0), junctionOf(s, 1)];
    s.inner = s.junctions[0] === s.junctions[1] && s.ring < 0 && s.line.len - s.trims[0] - s.trims[1] < STORAGE;
  }
  return [...groups.values()];
}

// =====================================================================================================================
// Crossings: where people get from kerb to kerb, at the ends of the streets
// =====================================================================================================================
// One per street end (or one for two carriageways without a median between them), square to the street, just outside
// the junction: { ax, az, bx, bz (kerb to kerb), len, ux, uz, a, b (blocks), node, marked, signal, lanes: [] }, and more
// over the lanes too narrow for traffic (node null). Where one meets a street s: s.crossing[end] = { crossing, t (m from
// that end), at (m along the crossing), side (+1: the street's right, looking away from that end, is its way) }.
const LANE_CORNER = 4; // m along such a lane, from the kerb of the street it leaves
const LANE_CROSSED = 45; // m between the crossings of one
function* layCrossings(streets, junctions, lanes, { kerbs, raised, pos, marks, onWide }) {
  const crossings = [];
  // From (x, z) on the roadway towards (nx, nz) to the kerb there: metres, or Infinity beyond `most`
  const toKerb = (x, z, nx, nz, most) => {
    let d = 0;
    while (d <= most) {
      const px = x + nx * d, pz = z + nz * d;
      if (kerbs.at(px, pz)) return d;
      if (raised.isSolid(px, pz)) return Infinity; // the wall of a ramp
      d += Math.max(0.12, kerbs.distance(px, pz, 6) * 0.98);
    }
    return Infinity;
  };
  // Streets by cell, to find all of those a crossing leads across
  const cells = new Map();
  for (const s of streets) {
    for (let i = 0; i + 1 < s.line.n; i++) {
      const { x, z } = s.line;
      for (let ix = Math.floor(Math.min(x[i], x[i + 1]) / 32); ix <= Math.floor(Math.max(x[i], x[i + 1]) / 32); ix++) {
        for (let iz = Math.floor(Math.min(z[i], z[i + 1]) / 32); iz <= Math.floor(Math.max(z[i], z[i + 1]) / 32); iz++) {
          const k = key(ix, iz);
          if (!cells.has(k)) cells.set(k, new Set());
          cells.get(k).add(s);
        }
      }
    }
  }
  // Every street c leads across, as [street, end, { crossing, t, at, side }], or null if one can't stop for it: it has
  // to meet c shortly before or after a junction, and no other crossing there
  function across(c) {
    const found = new Set(), hits = [];
    for (let ix = Math.floor(Math.min(c.ax, c.bx) / 32); ix <= Math.floor(Math.max(c.ax, c.bx) / 32); ix++) {
      for (let iz = Math.floor(Math.min(c.az, c.bz) / 32); iz <= Math.floor(Math.max(c.az, c.bz) / 32); iz++) {
        for (const s of cells.get(key(ix, iz)) || []) found.add(s);
      }
    }
    for (const s of found) {
      const L = s.line;
      for (let i = 0; i + 1 < L.n; i++) {
        const ex = L.x[i + 1] - L.x[i], ez = L.z[i + 1] - L.z[i], qx = L.x[i] - c.ax, qz = L.z[i] - c.az;
        const det = c.ux * ez - c.uz * ex;
        if (Math.abs(det) < 1e-6) continue;
        const at = (qx * ez - qz * ex) / det, u = (qx * c.uz - qz * c.ux) / det;
        if (u < 0 || u > 1 || at < 0 || at > c.len) continue;
        if (s.profile && heightOn(s.profile, c.ax + c.ux * at, c.az + c.uz * at) > APART) continue; // passes overhead
        if (s.inner || s.ring >= 0) return null;
        const along = L.s[i] + u * (L.s[i + 1] - L.s[i]);
        const beyond = [along - s.trims[0], L.len - along - s.trims[1]]; // m past the junctions at its ends
        const end = beyond[0] < beyond[1] ? 0 : 1;
        if (beyond[end] < 0 || beyond[end] > 12 || beyond[1 - end] < 5 || s.crossing[end]) return null;
        hits.push([s, end, { crossing: c, t: end ? L.len - along : along, at, side: Math.sign(det) * (end ? 1 : -1) }]);
      }
    }
    return hits;
  }

  yield;

  // Those with signals first, then the marked ones, so that others make room for them
  const wanted = [];
  for (const g of junctions) {
    const ends = g.ends.filter(({ street }) => !street.inner && street.ring < 0);
    if (g.nodes.length === 1 && g.ends.length === 1) continue;
    const at = ({ street: s, end }) => ({ x: 0, z: 0, dx: 0, dz: 0, s, end, t: s.trims[end] + 0.3 + CROSSWALK / 2 });
    const places = ends.map(at).filter((p) => p.t < p.s.line.len - 1);
    for (const p of places) fromEnd(p.s, p.end, p.t, 0, p);
    // a crossing marked on the map belongs to the nearest end of a street there
    const zebra = new Set();
    for (const n of g.nodes) {
      if (!marks.has(n)) continue;
      const near = places.reduce((best, p) => {
        const d = Math.hypot(p.x - pos[n].x, p.z - pos[n].z);
        return d < best.d ? { d, p } : best;
      }, { d: 25, p: null }).p;
      if (near) zebra.add(near);
    }
    const only = g.nodes.length === 1 && marks.has(g.nodes[0]) && !g.signal && ends.length === 2; // nothing but a crossing
    for (const p of places) {
      const signal = g.signal && p.s.trims[p.end] < 25;
      if (zebra.has(p) || signal) wanted.push({ p, g, signal, marked: true });
      else if (!only && p.s.line.len - p.s.trims[0] - p.s.trims[1] > 12) wanted.push({ p, g, signal: false, marked: false });
    }
  }
  // A lane without traffic can be crossed anywhere: at both ends of it, and on the way
  for (const s of lanes) {
    const from = (onWide.get(s.a) || 0) + LANE_CORNER, to = s.line.len - (onWide.get(s.b) || 0) - LANE_CORNER;
    const n = Math.ceil((to - from) / LANE_CROSSED);
    for (let i = 0; i <= n && to > from; i++) {
      const p = { x: 0, z: 0, dx: 0, dz: 0, s, end: -1 };
      fromEnd(s, 0, from + ((to - from) * i) / n, 0, p);
      wanted.push({ p, g: null, signal: false, marked: false });
    }
  }
  yield;
  const rank = (w) => (w.signal ? 0 : w.marked ? 1 : 2);
  let looked = 0;
  for (const { p, g, signal, marked } of wanted.sort((a, b) => rank(a) - rank(b))) {
    if (++looked % 40 === 0) yield;
    const { s, end, x, z, dx, dz } = p;
    if (s.crossing[end] || heightOn(s.profile, x, z) > ON_GROUND) continue;
    const most = marked ? SPAN_MAX : SPAN_INFORMAL;
    const r = toKerb(x, z, -dz, dx, most), l = toKerb(x, z, dz, -dx, most - r);
    if (!(l + r <= most)) continue;
    const c = {
      ax: x + dz * l, az: z - dx * l, bx: x - dz * r, bz: z + dx * r, len: l + r, ux: -dz, uz: dx,
      a: null, b: null, node: g, marked, signal, lanes: []
    };
    c.a = kerbs.at(c.ax - c.ux * 0.15, c.az - c.uz * 0.15);
    c.b = kerbs.at(c.bx + c.ux * 0.15, c.bz + c.uz * 0.15);
    if (!c.a || !c.b) continue;
    // not another one right beside one there is
    const cx = (c.ax + c.bx) / 2, cz = (c.az + c.bz) / 2;
    const reach = marked ? 9 : 14;
    const close = (o) => {
      const ex = (o.ax + o.bx) / 2 - cx, ez = (o.az + o.bz) / 2 - cz;
      return ex * ex + ez * ez < reach * reach && Math.abs(o.ux * c.ux + o.uz * c.uz) > 0.8;
    };
    if (crossings.some(close)) continue;
    // ...nor one that runs over another (at a corner, their ends may meet)
    const into = (o) => {
      for (let d = 1.5; d <= c.len - 1.5; d++) {
        const ex = c.ax + c.ux * d - o.ax, ez = c.az + c.uz * d - o.az, t = Math.max(1.5, Math.min(o.len - 1.5, ex * o.ux + ez * o.uz));
        if (Math.hypot(ex - o.ux * t, ez - o.uz * t) < 1.5) return true;
      }
      return false;
    };
    if (crossings.some((o) => Math.abs(o.ax - cx) < 40 && Math.abs(o.az - cz) < 40 && into(o))) continue;
    const hits = across(c);
    if (!hits || (end < 0 ? hits.length : !hits.some(([q]) => q === s))) continue;
    for (const [q, qe, hit] of hits) q.crossing[qe] = hit;
    crossings.push(c);
  }
  return crossings;
}

// The speed bends leave on an edge, every SPEED_STEP metres from its start, braking for them in time (m/s)
const SPEED_STEP = 4;
function speedsAlong(e) {
  const n = Math.max(2, Math.ceil(e.len / SPEED_STEP) + 1), out = new Float32Array(n).fill(e.limit * 1.15);
  const p = { x: 0, z: 0, dx: 0, dz: 0 }, q = { x: 0, z: 0, dx: 0, dz: 0 };
  const right = Math.max(...e.lanes), left = Math.max(...e.lanes.map((o) => -o));
  for (let s = 0; s <= e.len; s += SPEED_STEP / 2) {
    const s0 = Math.max(0, s - 2), s1 = Math.min(e.len, s + 2);
    linePoint(e.line, s0, 0, p);
    linePoint(e.line, s1, 0, q);
    const turn = Math.atan2(p.dx * q.dz - p.dz * q.dx, p.dx * q.dx + p.dz * q.dz) / Math.max(1, s1 - s0);
    if (Math.abs(turn) < 0.005) continue;
    // (on the inside of the bend, a lane bends the more)
    const bend = Math.abs(turn) / Math.max(0.4, 1 - Math.abs(turn) * Math.max(0, turn > 0 ? right : left));
    const v = Math.sqrt(SIDE_ACC / bend);
    for (const i of [Math.floor(s / SPEED_STEP), Math.ceil(s / SPEED_STEP)]) if (i < n) out[i] = Math.min(out[i], v);
  }
  for (let i = n - 2; i >= 0; i--) out[i] = Math.min(out[i], Math.sqrt(out[i + 1] ** 2 + 2 * 2 * SPEED_STEP));
  return out;
}

// =====================================================================================================================
// The network
// =====================================================================================================================
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** The road network of the present area, or of `source`, all at once */
const buildRoadNetwork = (sidewalks, obstacles, source) => finish(layRoadNetwork(sidewalks, obstacles, source));

/** The same in slices (js/slices.js). `source`: as GEO, with the `zones` it lies in */
function* layRoadNetwork(sidewalks, obstacles, source = { ...GEO, zones: [AREA] }) {
  const kerbs = indexKerbs(sidewalks), raised = source.roadGraph === GEO?.roadGraph && RAISED || createRaised(source);
  yield;
  const blocked = indexObstacles(obstacles);
  // `h`: how high the road runs there
  const isRoadClear = (x, z, clear = 0.15, h = 0) => (h > ON_GROUND ? raised.at(x, z) !== null && raised.room(x, z, clear + 0.01) >= clear
    : !kerbs.at(x, z) && kerbs.distance(x, z, clear + 0.01) >= clear && onGround(x, z, clear) && (h > 0 || !raised.isSolid(x, z)));
  const onSidewalk = (x, z) => !!kerbs.at(x, z);
  const walkable = (minX, maxX, minZ, maxZ) => !blocked(minX, maxX, minZ, maxZ) && !raised.isSolid((minX + maxX) / 2, (minZ + maxZ) / 2) &&
    (onSidewalk((minX + maxX) / 2, (minZ + maxZ) / 2) || onGround((minX + maxX) / 2, (minZ + maxZ) / 2, Math.min(maxX - minX, maxZ - minZ) / 2));

  // 1. Streets and junctions
  const links = yield* readLinks(source);
  const flat = source.roadGraph.nodes;
  const pos = Array.from({ length: flat.length / 2 }, (_, i) => ({ x: flat[i * 2], z: flat[i * 2 + 1] }));
  const nodeAt = new Map(pos.map((p, i) => [`${p.x},${p.z}`, i]));
  const mapNode = ([x, z]) => nodeAt.get(`${x},${z}`) ?? pos.findIndex((p) => Math.hypot(p.x - x, p.z - z) < 0.6);
  const signals = new Set((source.signals || []).map(mapNode));
  const marks = new Set((source.crossings || []).map(mapNode));
  signals.delete(-1);
  marks.delete(-1);
  const rings = findRings(links, pos.length); // their lengths
  // Every zone of the map has a network of its own: no road leads from one to the other
  const zones = source.zones || [];
  const grounds = { kerbs, raised, inside: (x, z) => !zones.length || zones.some((b) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) };
  const zoneOf = ({ x, z }) => Math.max(0, zones.findIndex((b) => x > b.minX - 1 && x < b.maxX + 1 && z > b.minZ - 1 && z < b.maxZ + 1));
  const atEdge = (n) => zones.some((b) =>
    Math.abs(Math.min(pos[n].x - b.minX, b.maxX - pos[n].x, pos[n].z - b.minZ, b.maxZ - pos[n].z)) < EDGE_OF_MAP);
  // (a marked crossing between two junctions is a junction of its own: of the street with the people crossing it)
  const wide = links.filter((l) => l.lanes[0]);
  yield;
  const streets = yield* joinLinks(wide, pos.length, grounds, (n) => signals.has(n) || marks.has(n) || atEdge(n));
  yield;
  yield* layLanes(streets, kerbs);
  yield;
  // (those too narrow for traffic take no part in what follows: people cross them, that is all)
  const onWide = new Map();
  for (const l of wide) for (const n of [l.a, l.b]) onWide.set(n, Math.max(onWide.get(n) || 0, l.w / 2));
  const lanes = yield* joinLinks(links.filter((l) => !l.lanes[0]), pos.length, grounds, (n) => onWide.has(n));
  yield;
  const junctions = yield* groupJunctions(streets, pos, signals);
  yield;

  // 2. Crossings and stop lines
  const crossings = yield* layCrossings(streets, junctions, lanes, { kerbs, raised, pos, marks, onWide });
  yield;
  streets.forEach((s) => {
    if (s.inner) return;
    for (const end of [0, 1]) s.stops[end] = Math.max(s.trims[end] + 0.5, s.crossing[end] ? s.crossing[end].t + CROSSWALK / 2 + 1 : 0);
    const over = s.line.len - s.stops[0] - s.stops[1];
    const least = Math.min(4, s.line.len * 0.6);
    if (over < least) {
      // hardly any street left between two junctions: the stop lines give way, those at a roundabout last
      let lack = least - over;
      for (const end of s.junctions[0].ring >= 0 ? [1, 0] : [0, 1]) {
        const give = Math.min(lack, Math.max(0, s.stops[end] - 1));
        s.stops[end] -= give;
        lack -= give;
      }
    }
  });

  // 3. Nodes and edges: one edge per street and direction of travel, between the stop lines at its ends
  let nodes = junctions.map((g) => {
    const at = { x: 0, z: 0 };
    for (const n of g.nodes) { at.x += pos[n].x / g.nodes.length; at.z += pos[n].z / g.nodes.length; }
    const n = { id: 0, x: at.x, z: at.z, signal: g.signal, ring: g.ring, outside: g.nodes.some(atEdge), in: [], out: [], reach: 0 };
    for (const i of g.nodes) n.reach = Math.max(n.reach, Math.hypot(pos[i].x - n.x, pos[i].z - n.z));
    g.node = n;
    return n;
  });
  let edges = [];
  const at = { x: 0, z: 0, dx: 0, dz: 0 };
  yield;
  yield* inSlices(streets, 200, (s) => {
    s.edges = [null, null];
    if (s.inner) return;
    for (const back of [0, 1]) {
      if (!s.offsets[back].length) continue;
      const a = back ? 1 : 0, b = 1 - a;
      const line = cutLine(s.line, s.stops[0], s.line.len - s.stops[1], back === 1);
      const e = {
        id: 0, from: s.junctions[a].node, to: s.junctions[b].node, street: s, back, line, len: line.len, half: s.half,
        lanes: s.offsets[back], rank: s.rank, name: s.name, slip: s.slip, ring: s.ring, limit: s.ring >= 0 ? 8 : LIMITS[s.rank] || 10,
        start: linePoint(line, 0, 0, { x: 0, z: 0, dx: 0, dz: 0 }), end: linePoint(line, line.len, 0, { x: 0, z: 0, dx: 0, dz: 0 }),
        startNode: back ? s.b : s.a, endNode: back ? s.a : s.b, opposite: null, moves: [],
        inside: s.junctions[0] === s.junctions[1] && line.len < 60, // (a longer one is a way round the block)
        crossIn: s.crossing[b], crossOut: s.crossing[a], priority: 0, signal: false, axisIndex: 0, outAxis: 0
      };
      e.speeds = speedsAlong(e);
      e.h = heightsAlong(line, s.profile, raised);
      s.edges[back] = e;
      edges.push(e);
    }
    if (s.edges[1] && s.edges[0]) { s.edges[0].opposite = s.edges[1]; s.edges[1].opposite = s.edges[0]; }
  });
  // (a road that runs through a wider one with no junction between them passes over it on a bridge, on the map. Where it is
  // not raised here, nobody drives there)
  yield;
  const all = edges, bridges = new Set();
  yield* inSlices(all, 50, (e) => {
    if (!all.some((o) => o.lanes.length > e.lanes.length && o.street !== e.street && cutAcross(e.line, o.line, (x, z) =>
      Math.abs(heightOn(e.street.profile, x, z) - heightOn(o.street.profile, x, z)) < APART))) return;
    e.street.edges[e.back] = null;
    bridges.add(e);
  });
  edges = all.filter((e) => !bridges.has(e));

  // 4. Ways across the junctions: from the map node an edge arrives at, along the links inside the junction, to every
  //    edge leaving it
  const leaving = new Map(), within = new Map();
  const add = (map, n, item) => { if (map.has(n)) map.get(n).push(item); else map.set(n, [item]); };
  for (const e of edges) add(leaving, e.startNode, e);
  for (const s of streets) {
    if (!s.inner) continue;
    if (s.lanes[0]) add(within, s.a, { street: s, back: 0, to: s.b });
    if (s.lanes[1]) add(within, s.b, { street: s, back: 1, to: s.a });
  }
  yield* inSlices(edges, 100, (e) => {
    const reached = new Map([[e.endNode, { len: 0, path: [] }]]);
    const open = [e.endNode];
    while (open.length) {
      open.sort((p, q) => reached.get(p).len - reached.get(q).len);
      const n = open.shift(), r = reached.get(n);
      for (const w of within.get(n) || []) {
        const len = r.len + w.street.line.len;
        if (len > 140 || (reached.has(w.to) && reached.get(w.to).len <= len)) continue;
        reached.set(w.to, { len, path: [...r.path, w] });
        open.push(w.to);
      }
    }
    const h = Math.atan2(e.end.dz, e.end.dx);
    for (const [n, { path }] of reached) {
      for (const f of leaving.get(n) || []) {
        if (f === e || (f === e.opposite && !path.length && f.startNode === e.endNode)) continue;
        // the way it bends, all told, from arriving to leaving (left -, right +)
        let bend = 0, last = h, most = 0;
        const turnTo = (d) => { const a = wrap(Math.atan2(d.dz, d.dx) - last); bend += a; last += a; most = Math.max(most, Math.abs(a)); };
        for (const w of path) {
          const L = w.street.line;
          turnTo(fromEnd(w.street, w.back, 0, 0, at));
          fromEnd(w.street, w.back, L.len, 0, at);
          turnTo(at);
        }
        turnTo(f.start);
        const net = Math.abs(bend);
        if (net > 3.5 || (most > 2.6 && !path.length)) continue;
        if (f === e.opposite && net < 2) continue;
        const turn = net < 0.6 ? 'S' : bend > 0 ? (net > 2.7 ? null : 'R') : net > 2.6 ? 'U' : 'L';
        if (turn) e.moves.push({ to: f, turn, bend, path, out: new Array(e.lanes.length).fill(-1) });
      }
    }
  });

  // Curves from lane to lane are built on first use and kept with their move
  const connect = (e, m, i, j) => (m.curves[i * 8 + j] ??= makeCurve(e, m, i, j, grounds));
  const connector = (e, i, f, j) => connect(e, e.moves.find((m) => m.to === f), i, j);

  // 5. The lane each lane leads to: straight on, lane i keeps to lane i + k ahead, k chosen to use as many lanes there
  //    as possible with the least sideways shift; turns go from the lane nearest the turn into the lane nearest it.
  //    Lanes left with no way on (where the road ends or narrows) turn alongside the turn lane, or merge. Lanes always
  //    fan out in the order of the ways on, so no two paths from one approach cross.
  const inOrder = (e, m, i, j) => e.moves.every((o) => o.out.every((to, k) => {
    if (k === i || to < 0) return true;
    const right = o === m ? to - j : o.bend - m.bend; // lane k leads further right than i?
    return k < i ? right <= 0 : right >= 0;
  }));
  const shift = (e, i, f, j) => (f.start.x - e.end.x - f.start.dz * f.lanes[j]) * -e.end.dz +
    (f.start.z - e.end.z + f.start.dx * f.lanes[j]) * e.end.dx - e.lanes[i];
  const nearestLane = (e, i, f) => f.lanes.reduce((best, _, j) => (Math.abs(shift(e, i, f, j)) < Math.abs(shift(e, i, f, best)) ? j : best), 0);
  const fits = (m, c) => c.room > 0.9 && (m.turn !== 'U' || c.curv < 0.24); // (a car turns round in about 9 m)
  // Let lane i of e make move m into lane j of its edge (clamped to the lanes there), if the way is clear
  function link(e, m, i, j) {
    j = Math.max(0, Math.min(m.to.lanes.length - 1, j));
    if (m.out[i] < 0 && inOrder(e, m, i, j) && fits(m, connect(e, m, i, j))) m.out[i] = j;
    return m.out[i] >= 0;
  }
  function serveEveryLane(e) {
    const n = e.lanes.length;
    for (let i = 0; i < n; i++) {
      if (e.moves.some((m) => m.out[i] >= 0)) continue;
      const left = (m) => m.turn === 'L' || m.turn === 'U';
      const side = (m) => (left(m) ? i : n - 1 - i); // lanes between i and the turn's side of the road
      const turnLane = (m) => link(e, m, i, left(m) ? side(m) : m.to.lanes.length - 1 - side(m));
      e.moves.some((m) => m.turn !== 'S' && side(m) <= (n - 1) / 2 && turnLane(m)) ||
        e.moves.some((m) => m.turn === 'S' && link(e, m, i, nearestLane(e, i, m.to))) ||
        e.moves.some((m) => m.turn !== 'S' && turnLane(m)) ||
        e.moves.some((m) => m.to.lanes.some((_, j) => link(e, m, i, j)));
    }
    // Lanes still leading nowhere (every curve out of them grazes a kerb) go on to the nearest lane of the straightest
    // move anyway, so every lane always has a way on
    for (let i = 0; i < n; i++) {
      if (!e.moves.length || e.moves.some((m) => m.out[i] >= 0)) continue;
      const m = e.moves.reduce((p, q) => (Math.abs(q.bend) < Math.abs(p.bend) ? q : p));
      m.out[i] = nearestLane(e, i, m.to);
    }
    e.moves = e.moves.filter((m) => m.out.some((j) => j >= 0));
  }
  function assignLanes(e) {
    const n = e.lanes.length;
    for (const m of e.moves) { m.out.fill(-1); m.curves ||= []; }
    // the straightest first: where a road forks, the branch going most nearly straight on keeps most of its lanes
    for (const m of e.moves.slice().sort((p, q) => Math.abs(p.bend) - Math.abs(q.bend))) {
      const f = m.to;
      if (m.turn === 'L' || m.turn === 'U') link(e, m, 0, 0);
      else if (m.turn === 'R') link(e, m, n - 1, f.lanes.length - 1);
      else {
        let best = 0, bestScore = -Infinity;
        for (let k = 1 - n; k < f.lanes.length; k++) {
          const used = new Set();
          let score = 0;
          for (let i = 0; i < n; i++) {
            const j = Math.max(0, Math.min(f.lanes.length - 1, i + k));
            used.add(j);
            score -= Math.abs(shift(e, i, f, j));
          }
          score += 100 * used.size;
          if (score > bestScore) { bestScore = score; best = k; }
        }
        for (let i = 0; i < n; i++) link(e, m, i, i + best);
      }
    }
    serveEveryLane(e);
  }
  for (const e of edges) {
    // off a roundabout and straight back onto it is no way to go
    // (a short street that leads nowhere else is left out: it would only fill up with the queue for the roundabout)
    const on = e.moves.filter((m) => !(e.from.ring >= 0 && m.to.to.ring === e.from.ring && e.ring < 0));
    if (on.length || e.len < 60) e.moves = on;
  }
  for (const e of edges) {
    // nor is a street that leads nowhere but back here (the far side of a gap in the median, for turning round)
    const on = e.moves.filter((m) => !m.to.moves.length || m.to.moves.some((q) => q.to !== e));
    if (on.length) e.moves = on;
  }
  yield* inSlices(edges, 40, assignLanes);

  // Roads arriving at a junction side by side (a slip road next to the main one, the lanes for turning behind an
  // island) keep to their sides across it: into the same road they merge in the order they lie, and of two moves
  // that would cross, one is left out, as long as the road it leads to can still be reached. Otherwise each would hold up
  // all of the other's traffic.
  const beside = (a, b) => { // b to the right of a, going the same way
    if (a === b || a.ring >= 0 || b.ring >= 0 || a.end.dx * b.end.dx + a.end.dz * b.end.dz < 0.8) return false;
    const dx = b.end.x - a.end.x, dz = b.end.z - a.end.z, side = dz * a.end.dx - dx * a.end.dz;
    return side > 1 && side < 40 && Math.abs(dx * a.end.dx + dz * a.end.dz) < 45;
  };
  const crosses = (a, k, b, m) => k.out.some((q, i) => q >= 0 && m.out.some((j, l) => j >= 0 && !(k.to === m.to && q === j) &&
    cutAcross(connect(a, k, i, q), connect(b, m, l, j))));
  const lanesOf = (m) => m.out.filter((j) => j >= 0).length;
  function* keepSides(edges) {
    const into = new Map(), arriving = new Map();
    for (const e of edges) {
      add(arriving, e.to, e);
      for (const m of e.moves) into.set(m.to, (into.get(m.to) || 0) + 1);
    }
    yield* inSlices(arriving.values(), 60, (list) => {
      for (const a of list) for (const b of list) {
        if (!beside(a, b)) continue;
        for (const k of a.moves) {
          const m = b.moves.find((q) => q.to === k.to);
          if (!m || !crosses(a, k, b, m)) continue;
          // the lane they meet in: the better road keeps all of its own
          const from = Math.min(...m.out.filter((j) => j >= 0)), upTo = Math.max(...k.out);
          const at = a.lanes.length === b.lanes.length ? (from + upTo) >> 1 : a.lanes.length > b.lanes.length ? upTo : from;
          for (const [e, q, lane] of [[a, k, (j) => Math.min(j, at)], [b, m, (j) => Math.max(j, at)]]) {
            const out = q.out.map((j, i) => (j < 0 ? j : lane(j)));
            if (out.every((j, i) => j < 0 || fits(q, connect(e, q, i, j)))) q.out = out;
          }
        }
        // the pairs of moves that cross, the worst first (a's leading right, b's left): one of them goes
        const pairs = a.moves.flatMap((k) => b.moves.filter((m) => crosses(a, k, b, m)).map((m) => [k, m]))
          .sort((p, q) => q[0].bend - q[1].bend - p[0].bend + p[1].bend);
        for (const [k, m] of pairs) {
          if (!a.moves.includes(k) || !b.moves.includes(m)) continue;
          const over = k.bend + m.bend; // > 0: a's leads further over to b's side than b's to a's
          const crowd = crowding(k.to) - crowding(m.to);
          const first = Math.abs(over) > 0.6 ? over > 0 : crowd ? crowd > 0 : weight(a) > weight(b);
          first ? drop(list, a, k) || drop(list, b, m) : drop(list, b, m) || drop(list, a, k);
        }
      }
    });
    // Lanes leading to edge f for each it has
    function crowding(f) {
      let n = 0;
      for (const e of arriving.get(f.from)) for (const m of e.moves) if (m.to === f) n += lanesOf(m);
      return n / f.lanes.length;
    }
    // Takes move m from e, if all of e's lanes still lead somewhere and other ways lead to m's edge (going straight on,
    // from right beside e). Not the way most of a wider road's lanes go.
    function drop(list, e, m) {
      if (lanesOf(m) > 1 && lanesOf(m) >= Math.max(...e.moves.map(lanesOf))) return false;
      if (into.get(m.to) < 2 || m.out.some((j, i) => j >= 0 && !e.moves.some((k) => k !== m && k.out[i] >= 0))) return false;
      if (m.turn === 'S' && !list.some((q) => (beside(e, q) || beside(q, e)) && q.moves.some((k) => k.to === m.to))) return false;
      e.moves = e.moves.filter((k) => k !== m);
      into.set(m.to, into.get(m.to) - 1);
      return true;
    }
  }
  yield* keepSides(edges);

  // 6. Keep the largest strongly connected set of edges of every zone, so no vehicle can ever reach a dead end. What
  //    leaves over the edge of the map comes back somewhere along it.
  const kept = new Set();
  for (let zone = 0; zone < Math.max(1, zones.length); zone++) {
    const own = edges.filter((e) => zoneOf(e.from) === zone);
    const outside = { moves: own.filter((e) => e.from.outside).map((e) => ({ to: e })) };
    // (who can go on at the edge of the map does: e.exit below)
    const next = (e) => (e.to?.outside && !e.moves.length ? [outside] : e.moves.map((m) => m.to));
    for (const e of largestComponent([...own, outside], next)) kept.add(e);
  }
  edges = edges.filter((e) => kept.has(e));
  for (const e of edges) {
    const moves = e.moves.filter((m) => kept.has(m.to));
    if (moves.length !== e.moves.length) { e.moves = moves; assignLanes(e); }
    e.exit = !e.moves.length; // over the edge of the map
    e.entry = e.from.outside;
  }
  yield;
  yield* keepSides(edges);
  yield* inSlices(edges, 40, (e) => { for (const m of e.moves) layAbreast(e, m, connect, grounds); });
  edges.forEach((e, i) => (e.id = i));
  findLoops(edges);
  yield;
  for (const e of edges) { e.from.out.push(e); e.to.in.push(e); }
  nodes = nodes.filter((n) => n.in.length || n.out.length);
  nodes.forEach((n, i) => (n.id = i));
  for (const e of edges) if (e.opposite && !kept.has(e.opposite)) e.opposite = null;
  const ringMain = rings.map((_, r) => edges.filter((e) => e.to.ring === r && e.ring < 0)
    .reduce((p, q) => (p && weight(p) <= weight(q) ? p : q), null));
  yield;
  yield* inSlices(nodes, 100, (n) => rightOfWay(n, signals, ringMain[n.ring]));
  coordinate(nodes);
  yield;
  // Where the lanes meet the crossings, in metres along them: e.inAt / e.outAt per lane, and for people about to step
  // off a crossing's lanes: [{ edge, at, into (arriving at the junction) }]
  for (const e of edges) {
    e.inAt = e.lanes.map((o) => (e.crossIn ? e.crossIn.at - e.crossIn.side * o : 0));
    e.outAt = e.lanes.map((o) => (e.crossOut ? e.crossOut.at + e.crossOut.side * o : 0));
    e.inAt.forEach((at, lane) => e.crossIn?.crossing.lanes.push({ edge: e, lane, at, into: true }));
    e.outAt.forEach((at, lane) => e.crossOut?.crossing.lanes.push({ edge: e, lane, at, into: false }));
    e.crossIn = e.crossIn?.crossing || null;
    e.crossOut = e.crossOut?.crossing || null;
  }
  for (const c of crossings) {
    c.node = c.node && c.node.node;
    const into = c.lanes.find((l) => l.into), l = into || c.lanes[0];
    c.axisIndex = !l ? 0 : into ? l.edge.axisIndex : l.edge.outAxis;
    // people walk on the lights only where these hold all the traffic arriving over it
    c.signal = c.signal && c.lanes.every((q) => !q.into || (q.edge.signal && q.edge.axisIndex === c.axisIndex));
  }
  return {
    nodes, edges, paintEdges: [...streets.filter((s) => !s.inner), ...lanes], crossings, rings,
    connector, conflicts, linePoint, curvePoint, edgeHeight, curveHeight,
    walkable, onSidewalk, isRoadClear, kerbDistance: kerbs.distance, raised
  };
}

// e.loop: the shortest way round from e back to it, if it is one of a few short streets round an island or a tiny block
// (all full, nobody on them could go on: traffic.js leaves room there). As a list of edges, the same for all of them.
const LOOP_SPAN = 140; // m
function findLoops(edges) {
  const cost = (e) => e.len + 10; // (and the junction after it)
  for (const e of edges) e.loop = null;
  for (const e of edges) {
    if (e.ring >= 0 || e.loop) continue;
    let best = null, most = LOOP_SPAN;
    const search = (path, len) => {
      for (const { to } of path[path.length - 1].moves) {
        if (to === e) { best = path.slice(); most = len; return; }
        if (path.length < 5 && to.ring < 0 && len + cost(to) < most && !path.includes(to)) search([...path, to], len + cost(to));
      }
    };
    if (cost(e) < most) search([e], cost(e));
    if (best) for (const q of best) q.loop ||= best;
  }
}

// Who goes first at node n: by the lights (e.signal, on the phase of e.axisIndex: 0 the main road's, 1 the other's)
// and by priority where they don't decide (e.priority: 0 the main road, 1 those giving way to it; -1 whoever is still
// inside a large junction, or just off a roundabout). f.outAxis: the road (0, 1) an edge leaves along.
const weight = (e) => e.rank + (e.slip ? 4 : 0) - e.half / 20; // the less the more important
function rightOfWay(n, signals, ringMain) {
  if (!n.in.length) return;
  const heading = (e, d = e.end) => Math.atan2(d.dz, d.dx);
  const main = ringMain || n.in.reduce((p, q) => (weight(q) < weight(p) ? q : p));
  // angle between e's road and the main one, whichever way either goes
  const off = (e, d) => { const a = Math.abs(wrap(heading(e, d) - heading(main))); return Math.min(a, Math.PI - a); };
  let split = Math.PI / 4;
  const angles = n.in.map((e) => off(e)).sort((a, b) => a - b);
  for (let i = 1, gap = 0; i < angles.length; i++) {
    const mid = (angles[i] + angles[i - 1]) / 2;
    if (angles[i] - angles[i - 1] > gap && mid > 0.3 && mid < 1.25) { gap = angles[i] - angles[i - 1]; split = mid; }
  }
  for (const e of n.in) {
    const crosses = off(e) > split;
    e.axisIndex = crosses ? 1 : 0;
    // a slip road that only joins the road beside it gives way to it instead of waiting for the lights
    const joins = e.slip && !signals.has(e.endNode) && e.moves.every((m) => !m.path.length && m.turn !== 'L' && m.turn !== 'U');
    e.signal = n.signal && !e.inside && !joins && e.ring < 0;
    const minor = n.ring >= 0 ? e.ring < 0 : joins || (!n.signal && (crosses || e.rank > main.rank + 1 || (e.slip && !main.slip)));
    // (whoever comes off a roundabout has to get away from it)
    e.priority = e.inside || (e.from.ring >= 0 && e.ring < 0 && e.len < 30) ? -1 : minor ? 1 : 0;
  }
  if (n.signal && n.ring < 0) splitPhases(n.in.filter((e) => e.signal), main);
  for (const e of n.out) e.outAxis = off(e, e.start) > split ? 1 : 0;
}

// Roads meeting at odd angles: move those from one phase to the other whose ways across the junction cut straight
// through others of the same phase (left turns across oncoming traffic are fine: they wait for a gap)
function splitPhases(list, main) {
  const clash = new Map(list.map((e) => [e, new Map()]));
  for (const e of list) {
    for (const m of e.moves) {
      m.out.forEach((j, i) => {
        if (j < 0) return;
        for (const k of conflicts(m.curves[i * 8 + j])) {
          const o = k.c.edge;
          if (o === e || !o.signal || k.merges) continue;
          const turning = [m.turn, k.c.move.turn].filter((t) => t === 'L' || t === 'U').length;
          clash.get(e).set(o, (clash.get(e).get(o) || 0) + (turning === 0 ? 1 : turning === 1 ? 0.15 : 0.05));
        }
      });
    }
  }
  const cost = (e, phase) => [...clash.get(e)].reduce((sum, [o, c]) => sum + (o.axisIndex === phase ? c : 0), 0);
  for (let round = 0; round < 6; round++) {
    let best = null, gain = 0.8;
    for (const e of list) {
      const g = cost(e, e.axisIndex) - cost(e, 1 - e.axisIndex);
      if (e !== main && g > gain) { gain = g; best = e; }
    }
    if (!best) break;
    best.axisIndex = 1 - best.axisIndex;
  }
}

// Lights a short way apart change together for the road between them: where they wouldn't, the lesser junction's two
// phases trade places
function coordinate(nodes) {
  const links = [];
  for (const n of nodes) for (const e of n.in) if (e.signal && e.from.signal && !e.inside && e.len < 90) links.push(e);
  const group = new Map(nodes.map((n) => [n, [n]]));
  for (const e of links.sort((p, q) => p.len - q.len)) {
    const A = group.get(e.from), B = group.get(e.to);
    if (A === B) continue;
    const [large, small] = A.length >= B.length ? [A, B] : [B, A];
    if (e.outAxis !== e.axisIndex) {
      for (const n of small) {
        for (const o of n.in) o.axisIndex = 1 - o.axisIndex;
        for (const o of n.out) o.outAxis = 1 - o.outAxis;
      }
    }
    large.push(...small);
    for (const n of small) group.set(n, large);
  }
  // Out of one junction right into the next, where no car fits between the two lines: all ways on have the green of the
  // road that leads there, or the way across would end in the middle
  for (const e of links) {
    if (e.len > BETWEEN_LIGHTS) continue;
    const before = new Set(e.from.in.filter((f) => f.signal && f.moves.some((m) => m.to === e && m.turn === 'S')).map((f) => f.axisIndex));
    if (before.size === 1) [e.axisIndex] = before;
  }
}

// =====================================================================================================================
// Curves across the junctions
// =====================================================================================================================
const CURVE_STEP = 1.5;
const point0 = { x: 0, z: 0, dx: 0, dz: 0 }, point3 = { x: 0, z: 0, dx: 0, dz: 0 };

// The line from the end of lane i on edge e to the start of lane j on edge m.to: a quarter-circle-like arc round the
// corner for turns, an S-bend for lane shifts, or, where that would cut across an island or a corner, a smoothed line
// along the links it follows. With its sharpest bend (curv, 1 / tightest radius) and the room to the kerbs (m).
const SHAPES = [(e, m) => bezier(point0, point3, m, 1), (e, m, i, j) => alongLinks(e, m, i, j, 160),
  (e, m) => bezier(point0, point3, m, 0.7), (e, m, i, j) => alongLinks(e, m, i, j, 45), (e, m, i, j) => alongLinks(e, m, i, j, 12)];
function makeCurve(e, m, i, j, grounds, shapes = SHAPES) {
  const { kerbs, raised } = grounds;
  const f = m.to, h0 = edgeHeight(e, e.len), h1 = edgeHeight(f, 0), high = Math.max(h0, h1) > ON_GROUND;
  const bounds = high ? boundsAt(grounds, () => (h0 + h1) / 2) : kerbs;
  linePoint(e.line, e.len, e.lanes[i], point0);
  linePoint(f.line, 0, f.lanes[j], point3);
  let points = null, least = Infinity, curv = 0, room = 0;
  for (const shape of shapes) {
    const pts = shape(e, m, i, j);
    if (!pts) continue;
    const bend = sharpest(pts);
    let free = 2;
    for (let k = 1; k + 1 < pts.length && free > 0; k++) {
      const { x, z } = pts[k];
      free = Math.min(free, bounds.at(x, z) ? 0 : bounds.distance(x, z, free));
    }
    const cost = 10 * Math.max(0, 1 - free) + 2 * Math.max(0, 1.5 - free) + 20 * Math.max(0, bend - 0.16) + (free ? 0 : 20); // (never over a kerb)
    if (cost < least - 0.05) { points = pts; least = cost; curv = bend; room = free; }
    if (cost === 0) break;
  }
  if (!points) return null;
  const best = Object.assign(makeLine(points), { curv, room, cost: least });
  best.minX = Math.min(...best.x); best.maxX = Math.max(...best.x);
  best.minZ = Math.min(...best.z); best.maxZ = Math.max(...best.z);
  best.node = e.to;
  best.edge = e;
  best.lane = i;
  best.move = m;
  best.out = j;
  best.meets = null;
  best.h = null;
  if (h0 > 0.005 || h1 > 0.005) {
    let last = h0; // (a long one need not rise evenly: what goes on from the point before is the same deck)
    best.h = Float32Array.from({ length: best.n }, (_, k) => {
      const guess = h0 + (h1 - h0) * (best.s[k] / best.len), deck = raised.at(best.x[k], best.z[k]);
      return (last = deck !== null && Math.min(Math.abs(deck - guess), Math.abs(deck - last)) < 1 ? deck : guess);
    });
  }
  return best;
}

// The ways of all lanes that make move m of edge e: where two of them lead side by side into different lanes, but would
// come too close on the way (each took the shape that suits it best), they all take the shape that suits them all best
function layAbreast(e, m, connect, grounds) {
  const lanes = m.out.flatMap((j, i) => (j < 0 ? [] : [[i, j]]));
  const score = (ways) => ways.reduce((sum, c, k) => sum + c.cost + (k && c.out !== ways[k - 1].out && near(c, ways[k - 1]) ? 5 : 0), 0);
  let best = lanes.map(([i, j]) => connect(e, m, i, j));
  if (best.every((c) => c.cost === 0) && score(best) === 0) return;
  for (const shape of [...SHAPES, ...(lanes.length > 1 ? best.map((c) => () => alongside(c, e, m)) : [])]) {
    const ways = lanes.map(([i, j]) => makeCurve(e, m, i, j, grounds, [shape]));
    if (ways.every(Boolean) && score(ways) < score(best) - 0.05) best = ways;
  }
  for (const c of best) m.curves[c.lane * 8 + c.out] = c;
}
// The line beside way c, as far from it as the lanes are at either end
function alongside(c, e, m) {
  const at = { x: 0, z: 0, dx: 0, dz: 0 }, pts = [];
  const from = (point0.x - c.x[0]) * -e.end.dz + (point0.z - c.z[0]) * e.end.dx;
  const to = (point3.x - c.x[c.n - 1]) * -m.to.start.dz + (point3.z - c.z[c.n - 1]) * m.to.start.dx;
  for (let k = 0, n = Math.ceil(c.len / CURVE_STEP); k <= n; k++) {
    linePoint(c, (k / n) * c.len, from + ((to - from) * k) / n, at);
    pts.push({ x: at.x, z: at.z });
  }
  pts[0] = { x: point0.x, z: point0.z };
  pts[pts.length - 1] = { x: point3.x, z: point3.z };
  return pts;
}
// Do they come closer than two vehicles can pass?
function near(a, b) {
  for (let s = 0; s < a.len; s += 1.5) {
    linePoint(a, s, 0, point);
    if (nearestOn(b, point.x, point.z).d < TOUCH) return true;
  }
  return false;
}

// Do two lines cross, somewhere that `counts(x, z)`?
function cutAcross(a, b, counts = null) {
  if (a.minX > b.maxX || a.maxX < b.minX || a.minZ > b.maxZ || a.maxZ < b.minZ) return false;
  const side = (x, z, L, k) => (L.x[k + 1] - L.x[k]) * (z - L.z[k]) - (L.z[k + 1] - L.z[k]) * (x - L.x[k]);
  for (let i = 0; i + 1 < a.n; i++) {
    for (let j = 0; j + 1 < b.n; j++) {
      if (side(a.x[i], a.z[i], b, j) * side(a.x[i + 1], a.z[i + 1], b, j) >= 0) continue;
      const from = side(b.x[j], b.z[j], a, i), to = side(b.x[j + 1], b.z[j + 1], a, i), t = from / (from - to);
      if (from * to < 0 && (!counts || counts(b.x[j] + (b.x[j + 1] - b.x[j]) * t, b.z[j] + (b.z[j + 1] - b.z[j]) * t))) return true;
    }
  }
  return false;
}

// The sharpest bend of a line, over two of its segments: 1 / radius
function sharpest(pts) {
  let most = 0, last = 0, turn = 0, before = 0, l0 = 0, ux = 0, uz = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    let vx = pts[k + 1].x - pts[k].x, vz = pts[k + 1].z - pts[k].z;
    const l = length(vx, vz) || 1e-9;
    vx /= l; vz /= l;
    const next = k ? Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz) : 0; // the turn at point k
    if (k > 1) most = Math.max(most, Math.abs(last / 2 + turn + next / 2) / Math.max(0.5, before + l0));
    if (k + 2 === pts.length) most = Math.max(most, Math.abs(turn / 2 + next) / Math.max(0.5, l0 + l));
    last = turn; turn = next; before = l0; l0 = l; ux = vx; uz = vz;
  }
  return most;
}

function bezier(p, q, m, scale) {
  const cross = p.dx * q.dz - p.dz * q.dx, gx = q.x - p.x, gz = q.z - p.z;
  let k0, k3;
  if (m.turn === 'U' || Math.abs(m.bend) > 2.6) {
    const aside = Math.abs(gx * -p.dz + gz * p.dx), ahead = gx * p.dx + gz * p.dz;
    k0 = 0.667 * aside + Math.max(0, ahead);
    k3 = 0.667 * aside + Math.max(0, -ahead);
  } else if (Math.abs(cross) < 0.5) {
    k0 = k3 = Math.hypot(gx, gz) / 3;
  } else {
    const t = (gx * q.dz - gz * q.dx) / cross; // to where the two lines meet
    k0 = 0.552 * Math.abs(t);
    k3 = 0.552 * Math.hypot(gx - p.dx * t, gz - p.dz * t);
  }
  k0 *= scale;
  k3 *= scale;
  const x1 = p.x + p.dx * k0, z1 = p.z + p.dz * k0, x2 = q.x - q.dx * k3, z2 = q.z - q.dz * k3;
  const n = Math.max(6, Math.min(24, Math.ceil(Math.hypot(gx, gz) / CURVE_STEP))), pts = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, u = 1 - t;
    pts.push({
      x: u * u * u * p.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * q.x,
      z: u * u * u * p.z + 3 * u * u * t * z1 + 3 * u * t * t * z2 + t * t * t * q.z
    });
  }
  return pts;
}

function alongLinks(e, m, i, j, rounds) {
  const f = m.to, at = { x: 0, z: 0, dx: 0, dz: 0 }, raw = [];
  const add = () => { const q = raw[raw.length - 1]; if (!q || Math.hypot(at.x - q.x, at.z - q.z) > 0.3) raw.push({ x: at.x, z: at.z }); };
  const run = (s, back, from, to, o0, o1) => {
    for (let k = 0, n = Math.max(1, Math.ceil(Math.abs(to - from) / 3)); k <= n; k++) {
      const u = k / n;
      fromEnd(s, back, from + (to - from) * u, o0 + (o1 - o0) * u, at);
      add();
    }
  };
  const a = e.back ? 0 : 1; // the end of its street e arrives at
  const o0 = e.lanes[i], o1 = f.lanes[j];
  run(e.street, 1 - a, e.street.line.len - e.street.stops[a], e.street.line.len, o0, o0);
  let done = 0;
  const total = m.path.reduce((sum, w) => sum + w.street.line.len, 0);
  for (const w of m.path) {
    const next = done + w.street.line.len;
    run(w.street, w.back, 0, w.street.line.len, o0 + ((o1 - o0) * done) / total, o0 + ((o1 - o0) * next) / total);
    done = next;
  }
  run(f.street, f.back, 0, f.street.stops[f.back], o1, o1);
  if (raw.length < 3) return null;
  // evenly spaced, then smoothed with both ends (and the way they point) kept
  const L = makeLine(raw), n = Math.max(5, Math.ceil(L.len / CURVE_STEP)), X = new Float64Array(n + 1), Z = new Float64Array(n + 1);
  for (let k = 0; k <= n; k++) { linePoint(L, (k / n) * L.len, 0, at); X[k] = at.x; Z[k] = at.z; }
  const step = L.len / n;
  X[0] = point0.x; Z[0] = point0.z; X[n] = point3.x; Z[n] = point3.z;
  X[1] = X[0] + point0.dx * step; Z[1] = Z[0] + point0.dz * step;
  X[n - 1] = X[n] - point3.dx * step; Z[n - 1] = Z[n] - point3.dz * step;
  for (let r = 0; r < rounds; r++) {
    for (let k = 2; k < n - 1; k++) {
      X[k] += 0.5 * ((X[k - 1] + X[k + 1]) / 2 - X[k]);
      Z[k] += 0.5 * ((Z[k - 1] + Z[k + 1]) / 2 - Z[k]);
    }
  }
  return Array.from(X, (x, k) => ({ x, z: Z[k] }));
}

// Point and direction s metres along a curve
const curvePoint = (c, s, out) => linePoint(c, s, 0, out);

// Where curve c meets those of vehicles from other lanes across the same junction, closer than two vehicles can pass:
// [{ c (the other), from, to (m along c), otherFrom, otherTo, merges (into the same lane) }]
const TOUCH = 2.35;
function conflicts(c) {
  if (c.meets) return c.meets;
  c.meets = [];
  const n = Math.floor(c.len) + 1, X = new Float64Array(n), Z = new Float64Array(n); // c, every metre
  for (let s = 0; s < n; s++) { linePoint(c, s, 0, point); X[s] = point.x; Z[s] = point.z; }
  for (const e of c.node.in) {
    for (const m of e.moves) {
      m.out.forEach((j, i) => {
        if (j < 0 || (e === c.edge && i === c.lane)) return;
        const o = m.curves[i * 8 + j];
        if (o.minX > c.maxX + TOUCH || o.maxX < c.minX - TOUCH || o.minZ > c.maxZ + TOUCH || o.maxZ < c.minZ - TOUCH) return;
        let from = Infinity, to = -Infinity, otherFrom = Infinity, otherTo = -Infinity;
        for (let k = 0; k + 1 < o.n; k++) {
          const ax = o.x[k], az = o.z[k], l = o.s[k + 1] - o.s[k], ux = (o.x[k + 1] - ax) / l, uz = (o.z[k + 1] - az) / l;
          for (let s = 0; s < n; s++) {
            const px = X[s] - ax, pz = Z[s] - az, t = px * ux + pz * uz;
            if (t < -TOUCH || t > l + TOUCH) continue;
            const u = t < 0 ? 0 : t > l ? l : t, ex = px - ux * u, ez = pz - uz * u;
            if (ex * ex + ez * ez > TOUCH * TOUCH) continue;
            if (s < from) from = s;
            if (s > to) to = s;
            if (o.s[k] + u < otherFrom) otherFrom = o.s[k] + u;
            if (o.s[k] + u > otherTo) otherTo = o.s[k] + u;
          }
        }
        if (from > to) return;
        const merges = m.to === c.move.to && j === c.out;
        if (merges) { to = c.len; otherTo = o.len; }
        c.meets.push({ c: o, from, to, otherFrom, otherTo, merges });
      });
    }
  }
  return c.meets;
}

// The largest strongly connected set of `list` (a Set), going on from item e to the items next(e)
function largestComponent(list, next) {
  const index = new Map(list.map((e, i) => [e, i]));
  const succ = list.map((e) => next(e).map((f) => index.get(f)).filter((j) => j !== undefined));
  const pred = list.map(() => []);
  succ.forEach((s, i) => {
    for (const j of s) pred[j].push(i);
  });
  // Kosaraju: finishing order going forwards, then components going backwards from the last finished
  const visited = new Uint8Array(list.length);
  const order = [];
  for (let root = 0; root < list.length; root++) {
    if (visited[root]) continue;
    visited[root] = 1;
    const stack = [[root, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top[1] < succ[top[0]].length) {
        const j = succ[top[0]][top[1]++];
        if (!visited[j]) {
          visited[j] = 1;
          stack.push([j, 0]);
        }
      } else {
        order.push(top[0]);
        stack.pop();
      }
    }
  }
  const comp = new Int32Array(list.length).fill(-1);
  let best = -1;
  let bestSize = 0;
  for (let k = order.length - 1, c = 0; k >= 0; k--) {
    if (comp[order[k]] >= 0) continue;
    const stack = [order[k]];
    comp[order[k]] = c;
    let size = 0;
    while (stack.length) {
      const i = stack.pop();
      size++;
      for (const p of pred[i]) {
        if (comp[p] < 0) {
          comp[p] = c;
          stack.push(p);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = c;
    }
    c++;
  }
  return new Set(list.filter((_, i) => comp[i] === best));
}

export { buildRoadNetwork, layRoadNetwork, CROSSWALK, SPEED_STEP, curveHeight, edgeHeight, heightOn, linePoint };
