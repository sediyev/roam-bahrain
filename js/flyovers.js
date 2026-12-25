import { perArea } from './bahrain-geodata.js';
import { WATER_LEVEL, onGround } from './city-config.js';
import { distToSegment, insideOf, polygonArea, polygonBounds, splitByGrid } from './polygon.js';
import { finish, inSlices } from './slices.js';

// The roads above the ground: flyovers, bridges over water and the ramps up to them. tools/bahrain_levels.py worked out
// how high every road runs and where its deck, walls and piers are; here is who asks for it.
//
// RAISED, a live binding like the others of the present area, answers for a place: is there a raised road, how high is it,
// does it stand on earth between walls or can one go below it? At any place there is at most one road above the ground, so
// what lies there is told by two heights: that of the ground (js/ground.js) and that of the deck. Everybody else carries
// the height they are at and asks which of the two is theirs. The road network (js/road-network.js) keeps the profile of
// every road with it, as cars follow their road and not the place.
//
// GEO, on top of what js/bahrain-geodata.js describes:
//   roadGraph.links: the eighth item of a link that is raised anywhere: its heights in centimetres at places evenly spaced
//   from its start to its end.
//   flyovers.decks, .solid: [[outer, ...holes]], the raised roads from above, parapets included, and what of them stands on
//   earth. .edges: [kind, line], the parapets along them, the deck on the left: 0 of a bridge, 1 on the wall beside a ramp;
//   2: the wall under the deck where the earth ends. .piers: [x, z, direction of the road (rad), half the road's width].

const DECK = 1; // m from the road to the underside of the deck...
const STEP_UP = 1.3; // m below the road from which on one is on it rather than below it: less than under any deck one gets below
const ON_GROUND = 0.3; // m: up to this height a ramp has no parapet: it ends between the kerbs like any road
const PARAPET = { height: 0.85, width: 0.35, beam: 0.12 }; // beam: how far its foot stands out from the wall below it
const EDGE = 0.5; // m that a deck is wider than its road on either side , and a little to spare (PARAPET in tools/bahrain_levels.py)
const CELL = 16;

const key = (ix, iz) => ix * 100000 + iz;
const toPts = (flat) => Array.from({ length: flat.length / 2 }, (_, i) => ({ x: flat[i * 2], z: flat[i * 2 + 1] }));

/** Items filed under the cells their bounds, `r` metres larger, reach into, if `only(x, z)` has anything there */
function byCell(items, r = 0, only = null) {
  const cells = new Map();
  for (const item of items) {
    for (let ix = Math.floor((item.minX - r) / CELL); ix <= Math.floor((item.maxX + r) / CELL); ix++) {
      for (let iz = Math.floor((item.minZ - r) / CELL); iz <= Math.floor((item.maxZ + r) / CELL); iz++) {
        const k = key(ix, iz), list = cells.get(k);
        if (list) list.push(item);
        else if (!only || only((ix + 0.5) * CELL, (iz + 0.5) * CELL)) cells.set(k, [item]);
      }
    }
  }
  return (x, z) => cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
}

const boxed = (s) => Object.assign(s, { minX: Math.min(s.ax, s.bx), maxX: Math.max(s.ax, s.bx), minZ: Math.min(s.az, s.bz), maxZ: Math.max(s.az, s.bz) });
const outlined = (rings) => {
  const [outer, ...holes] = rings.map(toPts);
  return { outer, holes, ...polygonBounds(outer), inside: insideOf(outer), out: holes.map(insideOf) };
};
const holds = (list, x, z) => {
  if (list) for (const p of list) {
    if (x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ && p.inside(x, z) && !p.out.some((hole) => hole(x, z))) return true;
  }
  return false;
};

/** The points of a link with their metres from its start: [{ x, z, s }] */
function pointsOf([a, b, , , , , inner], nodes) {
  const pts = toPts([nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]]);
  let s = 0;
  pts.forEach((p, i) => { p.s = s += i ? Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0; });
  return pts;
}

/**
 * The profile of a link: its points, with more where its slope changes, [{ x, z, h (m) }], or null on the ground
 */
function profileOf(link, nodes) {
  const cm = link[7];
  if (!cm) return null;
  const pts = pointsOf(link, nodes), length = pts[pts.length - 1].s, n = cm.length - 1, out = [];
  const height = (s) => {
    const k = Math.min(n, (s / length) * n), i = Math.min(n - 1, Math.floor(k));
    return (cm[i] + (cm[i + 1] - cm[i]) * (k - i)) / 100;
  };
  pts.forEach((p, i) => {
    out.push({ x: p.x, z: p.z, h: height(p.s) });
    const q = pts[i + 1];
    if (!q) return;
    for (let k = Math.floor((p.s / length) * n) + 1; (k / n) * length < q.s - 0.05; k++) {
      const s = (k / n) * length, t = (s - p.s) / (q.s - p.s);
      if (s > p.s + 0.05) out.push({ x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, h: cm[k] / 100 });
    }
  });
  return out;
}

/** What is raised in an area, from its GEO: see RAISED */
function createRaised({ roadGraph, flyovers }) {
  const segments = [];
  if (flyovers) {
    let line = 0;
    for (const link of roadGraph.links) {
      const pts = profileOf(link, roadGraph.nodes);
      if (!pts) continue;
      const up = (i) => (pts[i]?.h ?? 0) > 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
        // (of the stretches on the ground, only what joins the foot of a ramp: farther on they may pass below a deck)
        if (l < 1e-4 || !(up(i) || up(i + 1) || up(i - 1) || up(i + 2))) continue;
        segments.push(boxed({ ax: a.x, az: a.z, bx: b.x, bz: b.z, ha: a.h, rise: b.h - a.h, ux: (b.x - a.x) / l, uz: (b.z - a.z) / l, l, half: link[3] / 2, line }));
      }
      line++;
    }
  }
  const { edges = [], piers = [] } = flyovers || {};
  const decks = (flyovers?.decks || []).map(outlined), solid = (flyovers?.solid || []).map(outlined);
  const nearSegments = byCell(segments, 11), nearDecks = byCell(decks, 0, nearSegments), nearSolid = byCell(solid, 0, nearSegments);

  // The road's height on the deck at (x, z), and how much it rises per metre along x and z. Where two roads merge it goes
  // over from the one's height to the other's, by how far inside of each the place is. (What is far below the highest is the
  // foot of a ramp beside or under this deck)
  const found = { h: 0, dx: 0, dz: 0 }, BESIDE = 0.5;
  const line = [], off = [], at = []; // of every road near: its number, the metres to the edge of its deck (less than 0 on it), its nearest segment and place
  function probe(x, z) {
    const list = nearSegments(x, z);
    if (!list) return null;
    let n = 0, inside = false;
    for (const s of list) {
      const px = x - s.ax, pz = z - s.az, along = px * s.ux + pz * s.uz, t = along < 0 ? 0 : along > s.l ? s.l : along;
      const ex = px - s.ux * t, ez = pz - s.uz * t, d = Math.sqrt(ex * ex + ez * ez) - s.half - EDGE;
      let i = 0;
      while (i < n && line[i] !== s.line) i++;
      if (i === n) { line[n] = s.line; off[n] = Infinity; at[n] ??= { s: null, t: 0 }; n++; }
      if (d < off[i]) { off[i] = d; at[i].s = s; at[i].t = t; }
      if (d < 0) inside = true;
    }
    let sum = 0, nearest = 0, top = -Infinity;
    found.h = found.dx = found.dz = 0;
    const height = ({ s, t }) => s.ha + (s.rise * t) / s.l;
    for (let i = 0; i < n; i++) {
      if (off[i] < off[nearest]) nearest = i;
      if (off[i] < 0) top = Math.max(top, height(at[i]));
    }
    for (let i = 0; i < n; i++) {
      if (inside ? off[i] >= 0 || height(at[i]) < top - BESIDE : i !== nearest) continue;
      const { s, t } = at[i], w = inside ? 1e-6 - off[i] / s.half : 1, slope = s.rise / s.l;
      sum += w;
      found.h += w * (s.ha + slope * t);
      found.dx += w * slope * s.ux;
      found.dz += w * slope * s.uz;
    }
    found.h /= sum; found.dx /= sum; found.dz /= sum;
    return found;
  }
  const deckAt = (x, z) => holds(nearDecks(x, z), x, z);

  // The parapets, for the distance to them
  const rails = edges.filter(([kind]) => kind < 2).flatMap(([, flat]) => toPts(flat).slice(1).map((b, i) =>
    boxed({ ax: flat[i * 2], az: flat[i * 2 + 1], bx: b.x, bz: b.z }))).filter((s) => (probe((s.ax + s.bx) / 2, (s.az + s.bz) / 2)?.h ?? 0) > ON_GROUND);
  const nearRails = byCell(rails, 3);

  return {
    any: segments.length > 0, decks, solid, edges, piers, probe,
    /** Height of the raised road at (x, z), or null */
    at: (x, z) => (segments.length && deckAt(x, z) ? probe(x, z)?.h ?? null : null),
    /** Does the raised road at (x, z) stand on earth, with nothing to go to below it? */
    isSolid: (x, z) => holds(nearSolid(x, z), x, z),
    /** Metres from (x, z) to the nearest parapet's inner side, `reach` (3 at most) if none is as near */
    room(x, z, reach) {
      let best = reach + PARAPET.width;
      const list = nearRails(x, z);
      if (list) for (const s of list) best = Math.min(best, distToSegment(x, z, s.ax, s.az, s.bx, s.bz));
      return best - PARAPET.width;
    }
  };
}

let RAISED = null;
perArea((geo) => createRaised(geo), (made) => { RAISED = made; });

/** The height of the raised road at (x, z) for somebody at height y: null if there is none, or it passes over them */
function deckFor(x, z, y) {
  const h = RAISED.at(x, z);
  if (h === null || h < 0.001) return null;
  return y >= h - STEP_UP || RAISED.isSolid(x, z) ? h : null; // (without a y, below)
}

/** The underside of a deck that one can go below at (x, z), or Infinity */
function deckAbove(x, z, y = 0) {
  const h = RAISED.at(x, z);
  return h === null || y >= h - STEP_UP || h < ON_GROUND || RAISED.isSolid(x, z) ? Infinity : h - DECK;
}

// ---------------------------------------------------------------------------------------------------------------------
// What one sees, and bumps into
// ---------------------------------------------------------------------------------------------------------------------
const TOP_CELL = 4; // m: the deck's surface follows its profile in pieces of this size
const BELOW_CELL = 16;
const FLATNESS = 0.012; // m that the pieces of a parapet may be off the road's profile
const SEABED = WATER_LEVEL - 1.2;

/** A line with as many points as it takes to follow the road's height: [{ x, z, h }] */
function draped(pts, raised) {
  const height = (p) => raised.probe(p.x, p.z)?.h ?? 0;
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(l / 3));
    const fine = Array.from({ length: n + 1 }, (_, k) => {
      const p = { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
      return { ...p, h: height(p) };
    });
    for (let k = 0; k < n;) {
      let to = k + 1;
      for (let j = k + 2; j <= Math.min(n, k + 9); j++) {
        let off = 0;
        for (let m = k + 1; m < j; m++) off = Math.max(off, Math.abs(fine[k].h + ((fine[j].h - fine[k].h) * (m - k)) / (j - k) - fine[m].h));
        if (off > FLATNESS) break;
        to = j;
      }
      out.push(fine[k]);
      k = to;
    }
    if (i + 2 === pts.length) out.push(fine[n]);
  }
  return out;
}

/** The points moved `d` metres off the deck, which is on the left of them */
function besideLine(pts, d) {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[i + 1] || p, e = i ? p : b, f = i ? a : p; // (the pieces before and after)
    const n0 = normalOf(f, e), n1 = i + 1 < pts.length ? normalOf(p, b) : n0, k = d / Math.max(0.5, 1 + n0.x * n1.x + n0.z * n1.z);
    return { x: p.x + (n0.x + n1.x) * k, z: p.z + (n0.z + n1.z) * k };
  });
}
function normalOf(a, b) {
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: (b.z - a.z) / l, z: (a.x - b.x) / l };
}

/** A box turned to the way (ux, uz) as a collider: `along` and `across` half its size */
function boxCollider(x, z, ux, uz, along, across, minY, maxY) {
  const ex = Math.abs(ux) * along + Math.abs(uz) * across, ez = Math.abs(uz) * along + Math.abs(ux) * across;
  return { minX: x - ex, maxX: x + ex, minZ: z - ez, maxZ: z + ez, minY, maxY, obb: { cx: x, cz: z, hx: along, hz: across, cs: ux, sn: -uz } };
}

const buildFlyovers = (surfaces, materials, raised) => finish(layFlyovers(surfaces, materials, raised));
/**
 * Adds the raised roads of the area to its `surfaces` (js/batching.js: createSurfaceChunks), in slices: their asphalt and
 * the concrete of decks, parapets, walls and piers. Returns the colliders.
 */
function* layFlyovers(surfaces, { asphalt, concrete }, raised = RAISED) {
  const colliders = [];
  if (!raised.any) return colliders;
  const probe = (x, z) => raised.probe(x, z);

  // The road, and the underside where one can get below it
  for (const { outer, holes } of raised.decks) {
    const pieces = [];
    surfaces.split({ outer, holes }, BELOW_CELL * 2, (piece) => pieces.push(piece));
    yield;
    yield* inSlices(pieces, 60, (piece) => {
      sheet(asphalt, piece, TOP_CELL, 0, 1);
      sheet(concrete, piece, BELOW_CELL, -DECK, -1, (part) => {
        const x = part.reduce((sum, p) => sum + p.x, 0) / part.length, z = part.reduce((sum, p) => sum + p.z, 0) / part.length;
        return !raised.isSolid(x, z) || part.some((p) => !raised.isSolid(p.x, p.z));
      });
    });
  }
  // A convex piece of the deck in cells of `size` metres, `above` the road, facing up (`way` 1) or down
  function sheet(material, piece, size, above, way, shows = () => true) {
    const pos = [], nor = [], index = [], placed = new Map(); // (cells share the points between them)
    const vertex = ({ x, z }) => {
      const at = `${x.toFixed(3)},${z.toFixed(3)}`;
      let v = placed.get(at);
      if (v === undefined) {
        placed.set(at, (v = pos.length / 3));
        const { h, dx, dz } = probe(x, z) || { h: 0, dx: 0, dz: 0 }, l = Math.hypot(dx, 1, dz) * way;
        pos.push(x, h + above, z);
        nor.push(-dx / l, 1 / l, -dz / l);
      }
      return v;
    };
    splitByGrid(piece, size, (part) => {
      if (!shows(part)) return;
      const turned = polygonArea(part) > 0 === way > 0, [first, ...rest] = part.map(vertex);
      for (let k = 1; k < rest.length; k++) index.push(first, ...(turned ? [rest[k], rest[k - 1]] : [rest[k - 1], rest[k]]));
    });
    const { x, z } = piece.reduce((sum, p) => ({ x: sum.x + p.x / piece.length, z: sum.z + p.z / piece.length }), { x: 0, z: 0 });
    if (index.length) surfaces.add(material, x, z, pos, nor, index);
  }

  // Parapets, walls, and what ends in the open under a deck
  yield* inSlices(raised.edges, 12, ([kind, flat]) => {
    const pts = draped(toPts(flat), raised);
    if (pts.length < 2) return;
    // Where the ramp is low its parapet rises from the ground
    const rail = pts.map(({ h }) => PARAPET.height * Math.max(0, Math.min(1, (h - 0.12) / 0.4)));
    const { width, beam } = PARAPET, foot = -0.1;
    const profile = kind === 2 ? [[0, () => foot], [0, (h) => Math.max(foot, h - DECK + 0.02)]]
      : [[0, kind ? () => foot : (h) => h - DECK], [0, (h) => Math.max(foot, h - 0.5)], [beam, (h) => Math.max(foot, h - 0.42)],
        [beam, (h, i) => h + rail[i]], [beam - 0.25, (h, i) => h + rail[i]], [-width, (h) => h - 0.06]];
    sweep(pts, profile);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
      const low = Math.min(a.h, b.h), high = Math.max(a.h, b.h);
      if (l < 0.02 || (kind < 2 && high < ON_GROUND)) continue;
      const ux = (b.x - a.x) / l, uz = (b.z - a.z) / l, half = kind === 2 ? 0.2 : (width + beam) / 2, inset = kind === 2 ? -0.2 : (beam - width) / 2;
      const x = (a.x + b.x) / 2 + uz * inset, z = (a.z + b.z) / 2 - ux * inset;
      const collider = boxCollider(x, z, ux, uz, l / 2, half, kind === 0 ? low - DECK : 0, kind === 2 ? high - DECK : high + PARAPET.height);
      colliders.push(collider);
    }
  });
  function sweep(pts, profile) {
    const lines = profile.map(([d]) => besideLine(pts, d));
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1], n = normalOf(a, b), pos = [], nor = [], index = [];
      for (let k = 0; k + 1 < profile.length; k++) {
        const y = [[k, i], [k + 1, i], [k + 1, i + 1], [k, i + 1]].map(([p, q]) => profile[p][1](pts[q].h, q));
        // (at the foot of a ramp a face may begin with no height at all: which way it faces, its higher end tells)
        const rise = Math.abs(y[1] - y[0]) > Math.abs(y[2] - y[3]) ? y[1] - y[0] : y[2] - y[3], w = Math.hypot(profile[k + 1][0] - profile[k][0], rise);
        if (w < 1e-3) continue;
        const out = rise / w, up = (profile[k][0] - profile[k + 1][0]) / w, v = pos.length / 3;
        [[k, i], [k + 1, i], [k + 1, i + 1], [k, i + 1]].forEach(([p, q], m) => {
          pos.push(lines[p][q].x, y[m], lines[p][q].z);
          nor.push(n.x * out, up, n.z * out);
        });
        index.push(v, v + 1, v + 2, v, v + 2, v + 3);
      }
      if (index.length) surfaces.add(concrete, (a.x + b.x) / 2, (a.z + b.z) / 2, pos, nor, index);
    }
  }

  // The piers: a column under the middle of the road with a head that carries it, on a plinth
  yield;
  for (const [x, z, angle, half] of raised.piers) {
    const h = probe(x, z)?.h ?? 0, top = h - DECK + 0.03, wet = !onGround(x, z);
    const ux = Math.cos(angle), uz = Math.sin(angle), wide = half > 4 ? 1.15 : 0.7;
    const head = Math.min(0.9, Math.max(0, top - 2.4)), base = wet ? SEABED : -0.1, plinth = wet ? WATER_LEVEL + 0.5 : 0.55;
    prism(x, z, ux, uz, [[0.55, wide, base], [0.55, wide, top - head]]);
    prism(x, z, ux, uz, [[0.8, wide + 0.3, base], [0.8, wide + 0.3, plinth - 0.12], [0.68, wide + 0.18, plinth]], true);
    if (head > 0.3) prism(x, z, ux, uz, [[0.6, wide, top - head], [0.65, half * 0.62, top - 0.4], [0.65, half * 0.62, top]]);
    colliders.push(boxCollider(x, z, ux, uz, 0.8, wide + 0.3, 0, plinth), boxCollider(x, z, ux, uz, 0.6, wide, 0, top));
  }
  // A block of rings [half along the road, half across it, height] on top of each other, with a lid or without
  function prism(x, z, ux, uz, rings, lid = false) {
    const pos = [], nor = [], index = [];
    const corner = ([along, across, y], k) => {
      const u = (k === 0 || k === 3 ? 1 : -1) * along, v = (k < 2 ? 1 : -1) * across;
      return [x + ux * u - uz * v, y, z + uz * u + ux * v];
    };
    const face = (corners, n) => {
      const v = pos.length / 3, [a, b, c] = corners;
      for (const p of corners) { pos.push(...p); nor.push(...n); }
      const e = b.map((q, i) => q - a[i]), f = c.map((q, i) => q - a[i]); // (wound so that it faces out)
      const facing = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2] > 0;
      index.push(...(facing ? [v, v + 1, v + 2, v, v + 2, v + 3] : [v, v + 2, v + 1, v, v + 3, v + 2]));
    };
    for (let r = 0; r + 1 < rings.length; r++) {
      const a = rings[r], b = rings[r + 1];
      for (let k = 0; k < 4; k++) {
        const j = (k + 1) % 4, side = k % 2 === 0 ? 1 : 0; // the faces across the road's way and along it
        const spread = side ? b[1] - a[1] : b[0] - a[0], l = Math.hypot(spread, b[2] - a[2]) || 1;
        const out = (b[2] - a[2]) / l, up = -spread / l, s = k < 2 ? 1 : -1;
        const [nx, nz] = side ? [-uz * s, ux * s] : [-ux * s, -uz * s];
        face([corner(a, j), corner(a, k), corner(b, k), corner(b, j)], [nx * out, up, nz * out]);
      }
    }
    if (lid) face([3, 2, 1, 0].map((k) => corner(rings[rings.length - 1], k)), [0, 1, 0]);
    surfaces.add(concrete, x, z, pos, nor, index);
  }
  return colliders;
}

export { DECK, ON_GROUND, PARAPET, RAISED, STEP_UP, buildFlyovers, createRaised, deckAbove, deckFor, draped, layFlyovers, profileOf };
