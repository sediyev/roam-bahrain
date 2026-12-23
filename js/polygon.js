// Geometry on the ground plane: polygons are arrays of { x, z } points, in either winding, not closed

// The outlines of the largest blocks have a thousand points and are asked about a hundred thousand times while the city is
// built: their edges are kept by bands of z, so that a test looks only at those that can cross its line. Nobody changes
// an outline once it is made.
const LONG_RING = 48; // points from which on that pays
const bandsOf = new WeakMap(); // pts -> { z0, height, edges: per band [ax, az, bx, bz, ...] }
function layBands(pts) {
  const { minZ, maxZ } = polygonBounds(pts), n = Math.ceil(pts.length / 4), height = (maxZ - minZ) / n || 1;
  const edges = Array.from({ length: n + 1 }, () => []);
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if (a.z === b.z) continue; // never crosses
    const last = Math.floor((Math.max(a.z, b.z) - minZ) / height);
    for (let k = Math.floor((Math.min(a.z, b.z) - minZ) / height); k <= last; k++) edges[k].push(a.x, a.z, b.x, b.z);
  }
  const bands = { z0: minZ, height, edges: edges.map((list) => Float64Array.from(list)) };
  bandsOf.set(pts, bands);
  return bands;
}

/** Is (x, z) inside polygon pts (even-odd rule)? */
function pointInPolygon(pts, x, z) {
  let inside = false;
  if (pts.length >= LONG_RING) {
    const { z0, height, edges } = bandsOf.get(pts) || layBands(pts), band = edges[Math.floor((z - z0) / height)];
    if (!band) return false; // above or below it all
    for (let i = 0; i < band.length; i += 4) {
      const az = band[i + 1], bz = band[i + 3];
      if ((az > z) !== (bz > z) && x < ((band[i + 2] - band[i]) * (z - az)) / (bz - az) + band[i]) inside = !inside;
    }
    return inside;
  }
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Signed area of polygon pts: positive when it winds from +x towards +z */
function polygonArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j].x * pts[i].z - pts[i].x * pts[j].z;
  return a * 0.5;
}

/** { minX, maxX, minZ, maxZ } of polygon pts */
function polygonBounds(pts) {
  const b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.maxX = Math.max(b.maxX, p.x);
    b.minZ = Math.min(b.minZ, p.z);
    b.maxZ = Math.max(b.maxZ, p.z);
  }
  return b;
}

/** Distance from (px, pz) to the segment from (ax, az) to (bx, bz) */
function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2)) : 0;
  const cx = ax + dx * t - px;
  const cz = az + dz * t - pz;
  return Math.sqrt(cx * cx + cz * cz);
}

/**
 * Outline pts moved `d` metres to its outside, with mitred corners at most twice as far out. The outside is that of a
 * polygon with positive area; an open line's (closed = false) lies on the same hand, and its ends stay square.
 */
function offsetOutline(pts, d, closed = true) {
  const n = pts.length;
  const normal = (a, b) => {
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: (b.z - a.z) / l, z: (a.x - b.x) / l };
  };
  return pts.map((p, i) => {
    const before = closed || i > 0 ? normal(pts[(i + n - 1) % n], p) : null;
    const after = closed || i < n - 1 ? normal(p, pts[(i + 1) % n]) : null;
    const a = before || after, b = after || before;
    const k = d / Math.max(0.5, 1 + a.x * b.x + a.z * b.z);
    return { x: p.x + (a.x + b.x) * k, z: p.z + (a.z + b.z) * k };
  });
}

/** Cuts convex polygon pts along the line where its `axis` ('x' or 'z') is `at`: [the part below, the part above] */
function cutConvex(pts, axis, at) {
  const below = [], above = [];
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    let a = pts[j], b = pts[i];
    if ((a[axis] < at && b[axis] > at) || (a[axis] > at && b[axis] < at)) {
      // from the same end whichever way the edge runs, so that polygons sharing it are cut at the very same point
      if (a.x > b.x || (a.x === b.x && a.z > b.z)) [a, b] = [b, a];
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      const p = axis === 'x' ? { x: at, z: a.z + (b.z - a.z) * t } : { x: a.x + (b.x - a.x) * t, z: at };
      below.push(p);
      above.push(p);
    }
    const p = pts[i];
    if (p[axis] <= at) below.push(p);
    if (p[axis] >= at) above.push(p);
  }
  return [below, above];
}

/** Calls emit(piece) with the parts of convex polygon pts in each square of a `cell` metre grid (pts itself if in one) */
function splitByGrid(pts, cell, emit) {
  const { minX, maxX, minZ, maxZ } = polygonBounds(pts);
  const slice = (piece, axis, lo, hi, next) => {
    let rest = piece;
    for (let k = Math.floor(lo / cell) + 1; k * cell < hi; k++) {
      const [below, above] = cutConvex(rest, axis, k * cell);
      if (below.length > 2) next(below);
      rest = above;
    }
    if (rest.length > 2) next(rest);
  };
  slice(pts, 'x', minX, maxX, (column) => slice(column, 'z', minZ, maxZ, emit));
}

export { pointInPolygon, polygonArea, polygonBounds, distToSegment, offsetOutline, splitByGrid };
