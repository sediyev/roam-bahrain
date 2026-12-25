import { LATTICE, bright, heights as HEIGHTS, leaves } from './terrain-geodata.js';

// How high the land lies, for JavaScript: numbers only, nothing is drawn here. js/terrain.js says what becomes of them.
// Everything is given in the flat world the game goes on in: x and z in metres. Heights are metres above the plain on which
// the coast and the cities of the north lie.

const { cell: CELL, x0: X0, z0: Z0, cols: COLS, rows: ROWS, raised: RAISED } = LATTICE;

/** Whether a rectangle may reach above the plain, at a glance */
const mayRise = (minX, maxX, minZ, maxZ) => maxX > RAISED.minX && minX < RAISED.maxX && minZ < RAISED.maxZ
  && maxZ > (minX < RAISED.split ? Math.min(RAISED.west, maxX > RAISED.split ? RAISED.east : Infinity) : RAISED.east);

const nodeAt = (i, j) => (i < 0 || j < 0 || i >= COLS || j >= ROWS ? 0 : HEIGHTS[j * COLS + i]);

/**
 * Height of the ground at (x, z) above the plain. Every cell of the lattice is two triangles; the diagonals between them
 * alternate like the squares of a chessboard, so that a coarser mesh can leave nodes out without gaps (js/country.js).
 */
function terrainHeight(x, z) {
  if (!mayRise(x, x, z, z)) return 0;
  const qx = (x - X0) / CELL, qz = (z - Z0) / CELL, i = Math.floor(qx), j = Math.floor(qz), odd = (i + j) & 1;
  const u = Math.abs(odd - (qx - i)), v = qz - j; // from the corner where the diagonal begins
  const a = nodeAt(i + odd, j), c = nodeAt(i + 1 - odd, j + 1), b = u > v ? nodeAt(i + 1 - odd, j) : nodeAt(i + odd, j + 1);
  return a + Math.max(u, v) * (b - a) + Math.min(u, v) * (c - b);
}

/** How the ground rises towards +x and +z at (x, z), smoothly from node to node: for the light on it. Writes to `out` */
function terrainSlope(x, z, out = { x: 0, z: 0 }) {
  out.x = out.z = 0;
  if (!mayRise(x - CELL, x + CELL, z - CELL, z + CELL)) return out;
  const qx = (x - X0) / CELL, qz = (z - Z0) / CELL, i = Math.floor(qx), j = Math.floor(qz), u = qx - i, v = qz - j;
  for (let k = 0; k < 4; k++) {
    const a = i + (k & 1), b = j + (k >> 1), share = (k & 1 ? u : 1 - u) * (k >> 1 ? v : 1 - v) / (2 * CELL);
    if (share === 0) continue;
    out.x += (nodeAt(a + 1, b) - nodeAt(a - 1, b)) * share;
    out.z += (nodeAt(a, b + 1) - nodeAt(a, b - 1)) * share;
  }
  return out;
}

/** How light the ground is at node i, j, next to the ordinary desert (1), and how green, 0 to 1. Known at every second node */
const TONES = (COLS + 1) >> 1, _tone = { bright: 0, leaves: 0 };
function toneAt(i, j) {
  const north = (j >> 1) * TONES, south = ((j + 1) >> 1) * TONES, west = i >> 1, east = (i + 1) >> 1;
  _tone.bright = (bright[north + west] + bright[north + east] + bright[south + west] + bright[south + east]) / 64;
  _tone.leaves = (leaves[north + west] + leaves[north + east] + leaves[south + west] + leaves[south + east]) / 28;
  return _tone;
}

// The lowest and highest ground in blocks of BLOCK x BLOCK cells
const BLOCK = 8, SIDE = BLOCK * CELL, BCOLS = Math.ceil((COLS - 1) / BLOCK), BROWS = Math.ceil((ROWS - 1) / BLOCK);
const LOW = new Float32Array(BCOLS * BROWS), HIGH = new Float32Array(BCOLS * BROWS);
for (let b = 0; b < BROWS; b++) {
  for (let a = 0; a < BCOLS; a++) {
    let low = Infinity, high = 0;
    for (let j = b * BLOCK; j <= Math.min(ROWS - 1, (b + 1) * BLOCK); j++) {
      for (let i = a * BLOCK; i <= Math.min(COLS - 1, (a + 1) * BLOCK); i++) {
        const h = HEIGHTS[j * COLS + i];
        if (h < low) low = h;
        if (h > high) high = h;
      }
    }
    LOW[b * BCOLS + a] = low;
    HIGH[b * BCOLS + a] = high;
  }
}

/** [lowest, highest] ground in a rectangle, or a little beyond either */
const _range = [0, 0];
function terrainRange(minX, maxX, minZ, maxZ) {
  _range[0] = _range[1] = 0;
  if (!mayRise(minX, maxX, minZ, maxZ)) return _range;
  const a0 = Math.floor((minX - X0) / SIDE), a1 = Math.floor((maxX - X0) / SIDE);
  const b0 = Math.floor((minZ - Z0) / SIDE), b1 = Math.floor((maxZ - Z0) / SIDE);
  let low = a0 < 0 || b0 < 0 || a1 >= BCOLS || b1 >= BROWS ? 0 : Infinity, high = 0;
  for (let b = Math.max(0, b0); b <= Math.min(BROWS - 1, b1); b++) {
    for (let a = Math.max(0, a0); a <= Math.min(BCOLS - 1, a1); a++) {
      low = Math.min(low, LOW[b * BCOLS + a]);
      high = Math.max(high, HIGH[b * BCOLS + a]);
    }
  }
  _range[0] = Math.min(low, high);
  _range[1] = high;
  return _range;
}

/** Whether any ground in the rectangle lies above the plain */
const isRaised = (minX, maxX, minZ, maxZ) => terrainRange(minX, maxX, minZ, maxZ)[1] > 0;

// ---------------------------------------------------------------------------------------------------------------------
// Cutting what lies on the ground
// ---------------------------------------------------------------------------------------------------------------------

// Where two triangles of the lattice meet at an angle, by node: 1 on the side towards +x, 2 on the one towards +z, 4 on the
// diagonal of the cell between them. tools/build-terrain.py sees to it that most of them don't
const ALONG_X = 1, ALONG_Z = 2, DIAGONAL = 4;
const BENDS = (() => {
  const out = new Uint8Array(COLS * ROWS), h = HEIGHTS;
  for (let j = 0; j < ROWS - 1; j++) {
    for (let i = 0; i < COLS - 1; i++) {
      const k = j * COLS + i, a = h[k], b = h[k + 1], c = h[k + COLS], d = h[k + COLS + 1];
      if (!a && !b && !c && !d) {
        // (level itself; its sides to the west and north are the neighbours' business but for these)
        if (j && (h[k - COLS] || h[k - COLS + 1])) out[k] |= ALONG_X;
        if (i && (h[k - 1] || h[k + COLS - 1])) out[k] |= ALONG_Z;
        continue;
      }
      const odd = (i + j) & 1;
      if (a + d !== b + c) out[k] |= DIAGONAL;
      // How the ground goes on from the side to either side of it
      if (j && (odd ? c - a : d - b) !== (odd ? a - h[k - COLS] : b - h[k - COLS + 1])) out[k] |= ALONG_X;
      if (i && (odd ? b - a : d - c) !== (odd ? a - h[k - 1] : c - h[k + COLS - 1])) out[k] |= ALONG_Z;
    }
  }
  return out;
})();

const SLIP = 1e-5; // cells: what is closer to a line than that lies on it

/** Whether anything that lies level in a rectangle has to bend with the ground, or may have to. All in cells of the lattice */
function bendsWithin(u0, u1, v0, v1) {
  const i0 = Math.max(0, Math.floor(u0 + SLIP)), i1 = Math.min(COLS - 2, Math.max(i0, Math.ceil(u1 - SLIP) - 1));
  const j0 = Math.max(0, Math.floor(v0 + SLIP)), j1 = Math.min(ROWS - 2, Math.max(j0, Math.ceil(v1 - SLIP) - 1));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const bend = BENDS[j * COLS + i];
      if (!bend) continue;
      if ((bend & ALONG_X && j > v0 + SLIP) || (bend & ALONG_Z && i > u0 + SLIP)) return true;
      if (!(bend & DIAGONAL)) continue;
      // The corners of the rectangle, as far as it lies in the cell, on both sides of the diagonal?
      const a = Math.max(0, u0 - i), b = Math.min(1, u1 - i), c = Math.max(0, v0 - j), d = Math.min(1, v1 - j);
      if ((i + j) & 1 ? a + c < 1 - SLIP && b + d > 1 + SLIP : a - d < -SLIP && b - c > SLIP) return true;
    }
  }
  return false;
}

// The four families of lines the lattice consists of. A point's place across them is u * `u` + v * `v`, and there is one
// every `step`; `cell(n, k)` is the node whose bend `side` lies on line n in the k-th row or column (`by`: 0 u, 1 v)
const FAMILIES = [
  { u: 1, v: 0, step: 1, by: 1, side: ALONG_Z, cell: (n, k) => k * COLS + n },
  { u: 0, v: 1, step: 1, by: 0, side: ALONG_X, cell: (n, k) => n * COLS + k },
  { u: 1, v: -1, step: 2, by: 0, side: DIAGONAL, cell: (n, k) => (k - n) * COLS + k },
  { u: 1, v: 1, step: 2, by: 0, side: DIAGONAL, cell: (n, k) => (n - 1 - k) * COLS + k }
];

/** Whether the ground bends along line n of a family within the convex outline `points` */
function bendsOn({ u, v, by, side, cell }, n, points) {
  let from = Infinity, to = -Infinity;
  for (let k = 0, l = points.length - 1; k < points.length; l = k++) {
    const p = points[l], q = points[k], a = p[0] * u + p[1] * v - n, b = q[0] * u + q[1] * v - n;
    if ((a < 0) === (b < 0) && a !== 0 && b !== 0) continue;
    const at = p[by] + (a === b ? 0 : (q[by] - p[by]) * a / (a - b));
    if (at < from) from = at;
    if (at > to) to = at;
  }
  // (a wall that stands on a line across this one meets it at a node: either side of that counts)
  const first = Math.floor(from + SLIP), last = Math.ceil(to - SLIP) - 1;
  for (let k = Math.min(first, last); k <= Math.max(first, last); k++) if (BENDS[cell(n, k)] & side) return true;
  return false;
}

/**
 * Cuts the convex outline `points` along the lines where the ground below it bends and calls each(piece) for every part;
 * where it is even that is the whole. A point is an array that begins with its place in cells of the lattice; its other
 * numbers are interpolated.
 */
function cutAlongBends(points, each) {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of points) {
    if (p[0] < u0) u0 = p[0];
    if (p[0] > u1) u1 = p[0];
    if (p[1] < v0) v0 = p[1];
    if (p[1] > v1) v1 = p[1];
  }
  if (!bendsWithin(u0, u1, v0, v1)) return each(points);
  // Cut in two along the bend nearest to the middle, and both parts again
  let best = null, line = 0, nearest = Infinity;
  for (const family of FAMILIES) {
    let from = Infinity, to = -Infinity;
    for (const p of points) {
      const at = p[0] * family.u + p[1] * family.v;
      if (at < from) from = at;
      if (at > to) to = at;
    }
    const { step } = family, middle = (from + to) / 2;
    for (let n = Math.ceil((from + SLIP) / step) * step; n < to - SLIP; n += step) {
      if (Math.abs(n - middle) >= nearest || !bendsOn(family, n, points)) continue;
      nearest = Math.abs(n - middle);
      best = family;
      line = n;
    }
  }
  if (!best) return each(points);
  const [below, above] = halve(points, best, line);
  if (below) cutAlongBends(below, each);
  if (above) cutAlongBends(above, each);
}

/** The same for points that begin with world x, z */
function cutToLattice(points, each) {
  const inCells = points.map(([x, z, ...rest]) => [(x - X0) / CELL, (z - Z0) / CELL, ...rest]);
  cutAlongBends(inCells, (piece) => each(piece.map(([u, v, ...rest]) => [X0 + u * CELL, Z0 + v * CELL, ...rest])));
}

// Numbers that keep coming, in one piece of memory: a million small arrays would keep the garbage collector busy for seconds
class Growing {
  constructor(Kind, size) { Object.assign(this, { array: new Kind(size), length: 0 }); }

  push(...values) {
    if (this.length + values.length > this.array.length) {
      const larger = new this.array.constructor(this.array.length * 2 + values.length);
      larger.set(this.array);
      this.array = larger;
    }
    for (const value of values) this.array[this.length++] = value;
  }
}

/**
 * Cuts triangles along the bends. `us`, `vs`: each vertex's place in cells of the lattice; indexAt(k): the k-th corner;
 * ranges: [[from, to]] of the corners to go through. Returns { order: the corners of the new triangles, starts: where those of
 * each range begin in it, corner and share: the new vertices, numbered after the old ones, as three of those each and how much
 * they have of them }
 */
function bendTriangles(us, vs, indexAt, ranges) {
  const count = us.length, corners = new Growing(Uint32Array, 256), shares = new Growing(Float64Array, 256);
  const order = new Growing(Uint32Array, ranges.reduce((sum, [from, to]) => sum + to - from, 0) + 256), starts = [];
  let added = 0;
  for (const [from, to] of ranges) {
    starts.push(order.length);
    for (let t = from; t + 2 < to; t += 3) {
      const a = indexAt(t), b = indexAt(t + 1), c = indexAt(t + 2), ua = us[a], ub = us[b], uc = us[c], va = vs[a], vb = vs[b], vc = vs[c];
      if (!bendsWithin(Math.min(ua, ub, uc), Math.max(ua, ub, uc), Math.min(va, vb, vc), Math.max(va, vb, vc))) {
        order.push(a, b, c);
        continue;
      }
      const whole = [[ua, va, 1, 0, 0], [ub, vb, 0, 1, 0], [uc, vc, 0, 0, 1]]; // its place and the shares of the three corners
      whole[0].id = a;
      whole[1].id = b;
      whole[2].id = c;
      cutAlongBends(whole, (piece) => {
        for (const p of piece) {
          if (p.id !== undefined) continue; // (a point on a seam comes twice)
          corners.push(a, b, c);
          shares.push(p[2], p[3], p[4]);
          p.id = count + added++;
        }
        for (let k = 2; k < piece.length; k++) order.push(piece[0].id, piece[k - 1].id, piece[k].id);
      });
    }
  }
  const used = (list) => list.array.slice(0, list.length);
  return { order: used(order), starts, corner: used(corners), share: used(shares) };
}

// Both sides of a line of a family: [below it, above it], null for a side without anything
function halve(points, { u, v }, n) {
  const count = points.length, off = new Array(count);
  let below = false, above = false;
  for (let k = 0; k < count; k++) {
    const d = off[k] = points[k][0] * u + points[k][1] * v - n;
    if (d < -SLIP) below = true;
    else if (d > SLIP) above = true;
  }
  if (!above) return [points, null];
  if (!below) return [null, points];
  const low = [], high = [];
  for (let k = 0, l = count - 1; k < count; l = k++) {
    const d = off[k], e = off[l];
    if ((e < -SLIP && d > SLIP) || (e > SLIP && d < -SLIP)) {
      // (from the same end whichever way round the outline goes, so that both sides of a seam get the same point)
      const [a, b, t] = e < d ? [points[l], points[k], e / (e - d)] : [points[k], points[l], d / (d - e)], point = new Array(a.length);
      for (let i = 0; i < a.length; i++) point[i] = a[i] === b[i] ? a[i] : a[i] + (b[i] - a[i]) * t;
      low.push(point);
      high.push(point);
    }
    if (d <= SLIP) low.push(points[k]);
    if (d >= -SLIP) high.push(points[k]);
  }
  return [low.length > 2 ? low : null, high.length > 2 ? high : null];
}

/**
 * Where a line from a to b on the ground has to bend to keep to it within `tolerance` metres: shares of the way, in order,
 * without its ends. None where the ground is even.
 */
function bendsAlong(ax, az, bx, bz, tolerance) {
  if (!mayRise(Math.min(ax, bx), Math.max(ax, bx), Math.min(az, bz), Math.max(az, bz))) return [];
  const at = [0], dx = bx - ax, dz = bz - az;
  const crossings = (from, step, add) => { // of the lines a whole number of cells from the lattice's corner
    if (!step) return;
    for (let k = Math.ceil(Math.min(from, from + step)); k <= Math.max(from, from + step); k++) add((k - from) / step);
  };
  const push = (t) => { if (t > 0 && t < 1) at.push(t); };
  const u = (ax - X0) / CELL, v = (az - Z0) / CELL, du = dx / CELL, dv = dz / CELL;
  crossings(u, du, push);
  crossings(v, dv, push);
  // The diagonals run one way in every other cell and the other way in those between
  crossings(u - v, du - dv, (t) => { if (!((Math.floor(u + du * t) + Math.floor(v + dv * t)) & 1)) push(t); });
  crossings(u + v, du + dv, (t) => { if ((Math.floor(u + du * t) + Math.floor(v + dv * t)) & 1) push(t); });
  at.push(1);
  at.sort((a, b) => a - b);
  const heights = at.map((t) => terrainHeight(ax + dx * t, az + dz * t)), kept = [];
  const keep = (from, to) => {
    let worst = tolerance, k = -1;
    for (let i = from + 1; i < to; i++) {
      const off = Math.abs(heights[i] - heights[from] - (heights[to] - heights[from]) * (at[i] - at[from]) / (at[to] - at[from]));
      if (off > worst) { worst = off; k = i; }
    }
    if (k < 0) return;
    keep(from, k);
    kept.push(at[k]);
    keep(k, to);
  };
  keep(0, at.length - 1);
  return kept;
}

/**
 * How far the camera at `eye` is lifted: with the player it follows, so that the picture of a car stands still while it
 * drives over a hill, on its own by the ground below it, and never under the ground.
 */
function liftOfView(eye, player) {
  const own = terrainHeight(eye.x, eye.z), apart = player ? Math.hypot(eye.x - player.x, eye.z - player.z) : Infinity;
  if (apart > 150) return own;
  const t = Math.min(1, Math.max(0, (apart - 50) / 100)), theirs = terrainHeight(player.x, player.z);
  return Math.max(theirs + (own - theirs) * t * t * (3 - 2 * t), own + Math.min(eye.y, 0.9) - eye.y);
}

export {
  CELL, COLS, ROWS, X0, Z0, RAISED, HEIGHTS, bendTriangles, bendsAlong, cutToLattice, isRaised, liftOfView, mayRise, nodeAt,
  terrainHeight, terrainRange, terrainSlope, toneAt
};
