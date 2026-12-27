import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, wallCollider, assemble, outlineCollider, edgesOf, lerp, pt } from './heritage-shapes.js';
import { fortMaterial } from './fort-material.js';
import { offsetOutline, splitByGrid } from './polygon.js';
import { FORT, FLOOR, BRIDGE, WALL, PATH, ringOf, hillAt, fortHeight } from './fort-map.js';
import { prand } from './random.js';

// Qal'at al-Bahrain, the Bahrain Fort: the hill, the dry moat with its bridge, the outer walls with their Portuguese
// bastions, the older walls and round towers inside, the ruins in the courts and the excavations beside the moat. The
// plan and the ground's height are in js/fort-map.js. From photographs come the height and the broken edges of the walls
// on the side of the excavations, their batter and rounded tops, the hole, the door and the gun ports in them, the
// moat's bank, the arches in the court, the colours and how the ruins crumble; the northern side is judgement.
//
// The walls and the hill are always there. The dug-out rooms, which one sees from near by only, the rubble and the small
// things are in the near mesh.

const CENTRE = { x: -5530, z: 80 };
const HILL_CELL = FORT.hill.cell;

const L = {
  stone: look(0xb19984, KIND.stone, { extra: 0.35, flood: 0.85 }),
  outer: look(0xb29a83, KIND.stone, { extra: 0.45, flood: 0.95 }),
  coping: look(0xbda78f, KIND.plaster, { extra: 0.8, flood: 0.5 }),
  ruin: look(0xae967e, KIND.stone, { extra: 0.4, flood: 0.35 }),
  rubble: look(0xae947b, KIND.earth, { flood: 0.2 }),
  crumbled: look(0xac957b, KIND.stone, { extra: 0, flood: 0.2 }),
  render: look(0xbea288, KIND.plaster, { extra: 0.9, flood: 0.4 }),
  bank: look(0xad957c, KIND.earth, { flood: 0.25 }),
  earth: look(0xb0987e, KIND.earth),
  floor: look(0xb59c82, KIND.earth, { extra: 0.4, flood: 0.18 }),
  path: look(0xcfbfaa, KIND.earth, { extra: 1 }),
  tread: look(0xb8a088, KIND.stone, { extra: 0.3, flood: 0.3 }),
  shadow: look(0x9b836c, KIND.plaster, { extra: 0.6, shade: 0.3, flood: 0.25 }),
  dark: look(0x2e251c, KIND.plaster, { shade: 0.2 }),
  boulder: [0xb39c85, 0xa38c76, 0xc4b09a].map((hex) => look(hex, KIND.plaster, { extra: 0.8, flood: 0.15 })),
  iron: look(0x3a3632, KIND.plaster, { flood: 0.1 }),
  rope: look(0xcfc0a6, KIND.plaster, { flood: 0.1 }),
  wood: look(0x5f4630, KIND.wood, { flood: 0.3 }),
  post: look(0xd9c8aa, KIND.plaster, { extra: 0.3, flood: 0.06 }),
  white: look(0xf2f0ea, KIND.plaster, { flood: 1 }),
  red: look(0xb3182c, KIND.plaster, { flood: 1 }),
  lamp: look(0xffdca6, KIND.lamp, { extra: 0.8 })
};

// Floodlights lie along the bottom of the moat and on the walk inside
function beam([, y]) {
  return Math.min(1, Math.max(Math.exp(-Math.max(0, y - FLOOR.moat - 0.5) / 7),
    y > FLOOR.walk + 0.6 ? 0.8 * Math.exp(-(y - FLOOR.walk) / 6) : 0, 0.12));
}

// The hill's slope as a normal
function slopeAt(x, z) {
  const d = 6, nx = (hillAt(x - d, z) - hillAt(x + d, z)) / (2 * d), nz = (hillAt(x, z - d) - hillAt(x, z + d)) / (2 * d),
    l = Math.hypot(nx, 1, nz);
  return [nx / l, 1 / l, nz / l];
}

// The parts of convex polygon pts on either side of the diagonals of the hill's cells, on which its triangles meet
function splitDiagonal(pts, emit) {
  const at = (p) => p.x + p.z, lo = Math.min(...pts.map(at)), hi = Math.max(...pts.map(at));
  let rest = pts;
  for (let k = Math.floor(lo / HILL_CELL + 1e-6) + 1; k * HILL_CELL < hi - 1e-6; k++) {
    const c = k * HILL_CELL, below = [], above = [];
    for (let i = 0, j = rest.length - 1; i < rest.length; j = i++) {
      let a = rest[j], b = rest[i];
      if ((at(a) < c) !== (at(b) < c) && at(a) !== c && at(b) !== c) {
        if (a.x > b.x || (a.x === b.x && a.z > b.z)) [a, b] = [b, a];
        const t = (c - at(a)) / (at(b) - at(a)), p = pt(lerp(a.x, b.x, t), lerp(a.z, b.z, t));
        below.push(p);
        above.push(p);
      }
      if (at(rest[i]) <= c) below.push(rest[i]);
      if (at(rest[i]) >= c) above.push(rest[i]);
    }
    if (below.length > 2) emit(below);
    rest = above;
  }
  if (rest.length > 2) emit(rest);
}

/** Lays the area inside a ring, less its holes, over the hill, `lift` metres above it: exactly the ground hillAt() gives */
function drape(f, ring, s, { holes = [], lift = 0 } = {}) {
  const v2 = (r) => r.map((p) => new THREE.Vector2(p.x, p.z)), all = [...ring, ...holes.flat()], at = new Map();
  const vertex = (p) => {
    const key = `${p.x.toFixed(2)},${p.z.toFixed(2)}`;
    if (!at.has(key)) at.set(key, f.vertex([p.x, hillAt(p.x, p.z) + lift, p.z], slopeAt(p.x, p.z), s, p.x - CENTRE.x,
      p.z - CENTRE.z));
    return at.get(key);
  };
  for (const tri of THREE.ShapeUtils.triangulateShape(v2(ring), holes.map(v2))) {
    let corners = tri.map((i) => all[i]);
    const [a, b, c] = corners;
    if ((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x) > 0) corners = [c, b, a]; // seen from above
    splitByGrid(corners, HILL_CELL, (cell) => splitDiagonal(cell, (piece) => {
      const ids = piece.map(vertex);
      for (let i = 2; i < ids.length; i++) {
        if (ids[0] !== ids[i - 1] && ids[i - 1] !== ids[i] && ids[0] !== ids[i]) f.triangle(ids[0], ids[i - 1], ids[i]);
      }
    }));
  }
}

/** The points of an edge a .. b where the hill's triangles change, with both ends */
function onHill(a, b) {
  const cuts = [0, 1];
  for (const [p, q] of [[a.x, b.x], [a.z, b.z], [a.x + a.z, b.x + b.z]]) {
    for (let k = Math.ceil(Math.min(p, q) / HILL_CELL); k * HILL_CELL < Math.max(p,
      q); k++) cuts.push((k * HILL_CELL - p) / (q - p));
  }
  return cuts.sort((p, q) => p - q).filter((t, i, list) => !i || t - list[i - 1] > 1e-4).map((t) => ({ t,
    x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) }));
}

/**
 * A face between corners [x, y, z] in order round it that looks `toward` that way, with its own flat normal or one given
 * for each corner; at: the coordinates of each; shades: how much light gets to each, over what the surface has
 */
function patch(f, corners, toward, s, at, { shades = null, normals = null } = {}) {
  const [a, b, c, d = c] = corners, e = [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
    g = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
  let n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]];
  const l = Math.hypot(...n);
  if (l < 1e-5) return;
  const front = n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] >= 0, first = f.position.length / 3;
  n = n.map((v) => (front ? v : -v) / l);
  corners.forEach((p, i) => {
    f.vertex(p, normals ? normals[i] : n, s, ...at[i]);
    if (shades) f.kind[f.kind.length - 2] = Math.round(s.shade * Math.min(1, shades[i]));
  });
  for (let i = 2; i < corners.length; i++) f.triangle(first, first + (front ? i - 1 : i), first + (front ? i : i - 1));
}

/** Steps as high as a course or two in the slopes of a crest, as a wall crumbles: [[metres, height] ...] */
function stepped(flat) {
  const out = [[flat[0], flat[1]]];
  for (let i = 2; i < flat.length; i += 2) {
    const [s0, y0, s1, y1] = flat.slice(i - 2, i + 2), n = Math.max(Math.round(Math.abs(y1 - y0) / 0.3),
      Math.round((s1 - s0) / 1.7));
    for (let k = 0; k < n; k++) {
      const s = lerp(s0, s1, (k + 0.8 * prand(s0 + k, y0)) / n), y = lerp(y0, y1, (k + 1) / n) +
        (prand(s0, k, 5) - 0.5) * 0.16;
      out.push([s, out.at(-1)[1]], [s, k === n - 1 ? y1 : y]);
    }
    out.push([s1, y1]);
  }
  return out;
}
const pairsOf = (flat) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]);

/** What a crest leaves of a wall from `start` to `end` that would be `top` high: [[from, height, to, height] ...] */
function crestPieces(crest, start, end, top) {
  if (!crest || end <= crest[0][0] || start >= crest.at(-1)[0]) return [[0, top, end - start, top]];
  const out = [];
  const add = (s0, y0, s1, y1) => {
    const a = Math.max(s0, start), b = Math.min(s1, end);
    if (b - a < 0.01) return;
    const y = (v) => lerp(y0, y1, (v - s0) / (s1 - s0));
    out.push([a - start, y(a), b - start, y(b)]);
  };
  add(start, top, crest[0][0], top);
  for (let i = 1; i < crest.length; i++) add(...crest[i - 1], ...crest[i]);
  add(crest.at(-1)[0], top, end, top);
  return out;
}

/** A ring as it is drawn: its sharp corners between two high walls rounded off. [{ x, z, edge: that starts here,
 * arc: whether it is part of a corner, of: the corner it was made from }] */
function rounded(ring, tops, tall, sharp) {
  const out = [], n = ring.length;
  ring.forEach((p, i) => {
    const h = (i + n - 1) % n, a = ring[h], b = ring[(i + 1) % n], la = Math.hypot(p.x - a.x, p.z - a.z),
      lb = Math.hypot(b.x - p.x, b.z - p.z);
    const u = pt((p.x - a.x) / la, (p.z - a.z) / la), v = pt((b.x - p.x) / lb, (b.z - p.z) / lb);
    const turn = Math.atan2(u.x * v.z - u.z * v.x, u.x * v.x + u.z * v.z);
    if (tops[i] < tall || tops[h] < tall || turn < sharp) out.push({ ...p, edge: i });
    else {
      const d = Math.min(1.7, la * 0.36, lb * 0.36), from = pt(p.x - u.x * d, p.z - u.z * d),
        to = pt(p.x + v.x * d, p.z + v.z * d);
      const middle = pt((from.x + 2 * p.x + to.x) / 4, (from.z + 2 * p.z + to.z) / 4);
      out.push({ ...from, edge: h, arc: true, of: i }, { ...middle, edge: i, arc: true, of: i }, { ...to, edge: i, of: i });
    }
  });
  return out;
}

// How the top of a high wall curves in: metres below the top, metres in
const SHOULDER = [[1.7, 0], [0.85, 0.16], [0.28, 0.5], [0, 1.05]];

/**
 * Walls along a ring: outer face from `foot` up to each edge's top (0: a gap), its foot `lean` metres farther out; inner
 * face from `inside` up. The wall is thick(edge) metres deep. Walls higher than `tall` have rounded shoulders and, where
 * they turn more sharply than `sharp`, rounded corners. crest: heights that differ along the ring; cavity: a hole.
 */
function rampart(f, colliders, ring, tops, thick, foot, inside,
  { lean = 0.7, s = L.stone, guard = 0, tall = 13, sharp = 1, crest = null, cavity = null, deep = () => thick } = {}) {
  const starts = [0], lowOf = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], l = Math.hypot(b.x - a.x, b.z - a.z), nx = (b.z - a.z) / l,
      nz = (a.x - b.x) / l;
    starts.push(starts[i] + l);
    lowOf.push(typeof inside === 'function' ? inside((a.x + b.x) / 2 - nx * (thick + 0.8),
      (a.z + b.z) / 2 - nz * (thick + 0.8)) : inside);
    if (!tops[i]) return;
    const highest = Math.max(...crestPieces(crest, starts[i], starts[i + 1],
      tops[i]).flatMap(([, y0, , y1]) => [y0, y1]));
    colliders.push(wallCollider(a, b, deep(i), foot - 1, highest + guard));
    // Where the wall turns towards its inside, the two stretches leave a wedge open
    const j = (i + 1) % ring.length, c = ring[(j + 1) % ring.length], lc = Math.hypot(c.x - b.x, c.z - b.z);
    if (tops[j] && (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x) < 0) {
      const m = offsetOutline([a, b, c], -thick, false)[1];
      colliders.push(outlineCollider([b, pt(b.x - nx * thick, b.z - nz * thick), m,
        pt(b.x - (c.z - b.z) / lc * thick, b.z + (c.x - b.x) / lc * thick)], foot - 1, Math.min(tops[i], tops[j]) +
          guard));
    }
  });

  const line = rounded(ring, tops, tall, sharp), n = line.length, outer = offsetOutline(line, lean);
  // Inwards the points of a rounded corner meet in the ring's own, so that none of them cross
  const core = offsetOutline(ring, -thick), into = (d) => offsetOutline(line, -d).map((p, i) => {
    if (line[i].of === undefined) return p;
    const c = core[line[i].of], t = d / Math.max(thick, Math.hypot(c.x - line[i].x, c.z - line[i].z));
    return pt(lerp(line[i].x, c.x, t), lerp(line[i].z, c.z, t));
  });
  const inner = into(thick).map((p, i) => (line[i].of === undefined ? p : core[line[i].of])),
    rows = SHOULDER.map(([, d]) => (d ? into(d) : line));
  const edges = edgesOf(line), top = (i) => tops[line[i].edge], high = (i) => top(i) > tall;
  // Curved walls are lit as such: their corners share a normal
  const normalAt = (i, at) => {
    const e = edges[i], o = edges[at === i ? (i + n - 1) % n : at];
    const round = line[i].arc || line[at].arc || line[(at + n - 1) % n].arc;
    if (e.nx * o.nx + e.nz * o.nz < (round ? 0.5 : 0.9)) return [e.nx, 0, e.nz];
    const l = Math.hypot(e.nx + o.nx, e.nz + o.nz);
    return [(e.nx + o.nx) / l, 0, (e.nz + o.nz) / l];
  };
  // The corners at height y: the batter ends where the shoulder of the higher wall beside them begins
  const straight = (k) => (high(k) ? top(k) - SHOULDER[0][0] : top(k));
  const reach = line.map((_, i) => Math.max(straight(i), straight((i + n - 1) % n)) - foot);
  const corner = (i, y) => {
    const t = Math.min(1, (y - foot) / reach[i]);
    return pt(lerp(outer[i].x, line[i].x, t), lerp(outer[i].z, line[i].z, t));
  };
  const tilt = ([x, , z], k) => { const l = Math.hypot(1, k); return [x / l, k / l, z / l]; };
  const pieces = line.map((p, i) => (top(i) ? crestPieces(line[i].arc || high(i) ? null : crest, starts[p.edge],
    starts[p.edge] + edges[i].length, top(i)) : []));
  // The cut across the wall at its corner i, between heights y0 and y1, as one sees it from a lower neighbour
  const cap = (i, y0, y1, toward, shouldered) => {
    const crown = shouldered ? SHOULDER.map(([d], k) => [rows[k][i], y1 - d]).filter(([, y]) => y > y0) :
      [[corner(i, y1), y1]];
    const p = [[corner(i, y0), y0], ...crown, [inner[i], y1], [inner[i], y0]];
    patch(f, p.map(([q, y]) => [q.x, y, q.z]), toward, s,
      p.map(([q, y]) => [Math.hypot(q.x - line[i].x, q.z - line[i].z), y]));
  };
  for (let i = 0; i < n; i++) {
    if (!top(i)) continue;
    const j = (i + 1) % n, { length: l, dx, dz, nx, nz } = edges[i], H = top(i);
    const from = starts[line[i].edge] + (line[i].arc ? 0.3 : 0);
    const [na, nb] = [normalAt(i, i), normalAt(i, j)], out = [nx, 0.05, nz], low = lowOf[line[i].edge];
    // A point of the outer face, u metres along it
    const P = (u, y) => {
      const p = corner(i, y), q = corner(j, y);
      return [lerp(p.x, q.x, u / l), y, lerp(p.z, q.z, u / l)];
    };
    const on = (row, u, y) => [lerp(row[i].x, row[j].x, u / l), y, lerp(row[i].z, row[j].z, u / l)];
    const N = (u, k) => tilt([lerp(na[0], nb[0], u / l), 0, lerp(na[2], nb[2], u / l)], k);
    pieces[i].forEach(([u0, y0, u1, y1], k) => {
      const down = high(i) ? SHOULDER[0][0] : 0, [t0, t1] = [y0 - down, y1 - down];
      if (cavity && cavity.edge === line[i].edge) hole(f, P, l, foot, H, cavity, s, from, [nx, nz]);
      else patch(f, [P(u0, foot), P(u1, foot), P(u1, t1), P(u0, t0)], out, s,
        [[from + u0, foot], [from + u1, foot], [from + u1, t1], [from + u0, t0]],
        { shades: [0.72, 0.72, 1, 1], normals: [N(u0, 0.06), N(u1, 0.06), N(u1, 0.06), N(u0, 0.06)] });
      let crown = [P(u0, y0), P(u1, y1)];
      if (high(i)) {
        for (let r = 1; r < SHOULDER.length; r++) {
          const [d0] = SHOULDER[r - 1], [d1] = SHOULDER[r], k0 = [0.06, 0.4, 1.1][r - 1], k1 = [0.4, 1.1, 5][r - 1],
            v = [0, 0.86, 1.52, 2.14].map((a) => H - 1.7 + a);
          patch(f, [on(rows[r - 1], u0, H - d0), on(rows[r - 1], u1, H - d0), on(rows[r], u1, H - d1),
            on(rows[r], u0, H - d1)], out, s,
            [[from + u0, v[r - 1]], [from + u1, v[r - 1]], [from + u1, v[r]], [from + u0, v[r]]],
            { normals: [N(u0, k0), N(u1, k0), N(u1, k1), N(u0, k1)] });
        }
        crown = [on(rows.at(-1), u0, y0), on(rows.at(-1), u1, y1)];
      }
      patch(f, [on(inner, u0, low), on(inner, u1, low), on(inner, u1, y1), on(inner, u0, y0)], [-nx, 0, -nz], s,
        [[-from - u0, low], [-from - u1, low], [-from - u1, y1], [-from - u0, y0]], { shades: [0.72, 0.72, 1, 1] });
      patch(f, [...crown, on(inner, u1, y1), on(inner, u0, y0)], [0, 1, 0], L.coping,
        [[from + u0, 0], [from + u1, 0], [from + u1, thick], [from + u0, thick]]);
      // Where the crest breaks off
      const next = pieces[i][k + 1];
      if (next && Math.abs(next[1] - y1) > 0.02) {
        const [a, b] = [Math.min(next[1], y1), Math.max(next[1], y1)], sign = next[1] < y1 ? 1 : -1;
        patch(f, [P(u1, a), P(u1, b), on(inner, u1, b), on(inner, u1, a)], [dx * sign, 0, dz * sign], s,
          [[0, a], [0, b], [thick, b], [thick, a]]);
      }
    });
    // The step down to a lower neighbour
    for (const [k, at, sign] of [[(i + n - 1) % n, i, -1], [j, j, 1]]) {
      const y = sign < 0 ? pieces[i][0][1] : pieces[i].at(-1)[3], beside = pieces[k].length &&
        (sign < 0 ? pieces[k].at(-1)[3] : pieces[k][0][1]);
      const below = beside || low;
      if (below < y - 0.02) cap(at, below, y, [dx * sign, 0, dz * sign], high(i));
    }
  }
  return inner;
}

/** A wall along an open line, `thick` metres deep about it, from height foot up to its crest */
function crested(f, line, crest, thick, foot, s) {
  const sides = [thick / 2, -thick / 2].map((d) => offsetOutline(line, d, false));
  let from = 0;
  const cut = (a, b, y0, y1, toward) => patch(f, [[a.x, y0, a.z], [b.x, y0, b.z], [b.x, y1, b.z], [a.x, y1, a.z]],
    toward, s,
    [[0, y0], [thick, y0], [thick, y1], [0, y1]]);
  let before = null;
  edgesOf(line, false).forEach(({ length: l, dx, dz, nx, nz }, i) => {
    const on = (row, u, y) => [lerp(row[i].x, row[i + 1].x, u / l), y, lerp(row[i].z, row[i + 1].z, u / l)],
      P = (row, u) => pt(on(row, u, 0)[0], on(row, u, 0)[2]);
    const list = crestPieces(crest, from, from + l, crest.at(-1)[1]);
    list.forEach(([u0, y0, u1, y1], k) => {
      for (const [row, sign] of [[sides[0], 1], [sides[1], -1]]) {
        patch(f, [on(row, u0, foot), on(row, u1, foot), on(row, u1, y1), on(row, u0, y0)], [nx * sign, 0, nz * sign], s,
          [u0, u1, u1, u0].map((u, c) => [(from + u) * sign, [foot, foot, y1, y0][c]]), { shades: [0.7, 0.7, 1, 1] });
      }
      patch(f, [on(sides[0], u0, y0), on(sides[0], u1, y1), on(sides[1], u1, y1), on(sides[1], u0, y0)], [0, 1, 0],
        L.crumbled,
        [[from + u0, 0], [from + u1, 0], [from + u1, thick], [from + u0, thick]]);
      const y = before ?? foot;
      if (Math.abs(y - y0) > 0.02) cut(P(sides[0], u0), P(sides[1], u0), Math.min(y, y0), Math.max(y, y0),
        [y < y0 ? -dx : dx, 0, y < y0 ? -dz : dz]);
      before = y1;
      if (i === line.length - 2 && k === list.length - 1) cut(P(sides[0], u1), P(sides[1], u1), foot, y1, [dx, 0, dz]);
    });
    from += l;
  });
}

/** The outer face of a stretch of wall P(u, y), l metres long, with a ragged hole broken into it: a dark hollow behind */
function hole(f, P, l, foot, top, { at, y }, s, from, [nx, nz]) {
  const edge = [[-0.95, -0.2], [-0.8, 0.7], [-0.35, 0.95], [0, 1.4], [0.55, 1.2], [0.7, 0.5], [1, 0.1], [0.75, -0.7],
    [0.85, -1.2], [0.2, -1.5], [-0.35, -1.2], [-0.5, -0.6]].map(([u, v]) => [at + u, y + v]);
  const all = [[0, foot], [l, foot], [l, top], [0, top], ...edge],
    v2 = (list) => list.map(([u, v]) => new THREE.Vector2(u, v));
  f.sheet(all.map((p) => P(...p)), THREE.ShapeUtils.triangulateShape(v2(all.slice(0, 4)), [v2(edge)]), [nx, 0.05, nz],
    s, all.map(([u, v]) => [from + u, v]));
  const back = (u, v) => { const [x, h, z] = P(lerp(at, u, 0.6), lerp(y + 0.1, v, 0.6));
    return [x - nx * 0.9, h, z - nz * 0.9]; };
  edge.forEach((p, i) => {
    const q = edge[(i + 1) % edge.length], toward = P(at, y), m = P((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    const inwards = [toward[0] - m[0] + nx * 0.3, toward[1] - m[1], toward[2] - m[2] + nz * 0.3];
    patch(f, [P(...p), P(...q), back(...q), back(...p)], inwards, L.ruin,
      [p, q, [q[0], q[1] + 0.9], [p[0], p[1] + 0.9]], { shades: [0.7, 0.7, 0.12, 0.12] });
    patch(f, [P(at, y).map((v, k) => v - [nx, 0, nz][k] * 1.1), back(...p), back(...q)], [nx, 0, nz], L.ruin,
      [[at, y], p, q], { shades: [0.05, 0.12, 0.12] });
  });
}

/** A stone half sunk into the ground: five corners below, a blunt ridge above */
function boulder(f, x, y, z, r) {
  const R = (k) => prand(x, z, 20 + k), turn = R(0) * 6.28, s = L.boulder[Math.floor(R(1) * 3)], c = Math.cos(turn),
    d = Math.sin(turn);
  const at = (u, v, h) => [x + (u * c - v * d) * r, y + h * r, z + (u * d + v * c) * r];
  const foot = [[-1.1, -0.35], [-0.2, -0.85], [0.95, -0.5], [0.8, 0.65],
    [-0.5, 0.8]].map(([u, v], k) => at(u * (0.75 + 0.5 * R(2 + k)), v * (0.75 + 0.5 * R(7 + k)), -0.2));
  const [a, b] = [at(-0.45 - 0.2 * R(12), 0.25 - 0.4 * R(13), 0.45 + 0.4 * R(14)),
    at(0.4 + 0.25 * R(15), 0.3 - 0.6 * R(16), 0.3 + 0.6 * R(17))];
  for (const [p, q, t, w] of [[0, 1, a], [1, 2, b, a], [2, 3, b], [3, 4, a, b], [4, 0, a]]) {
    const m = pt((foot[p][0] + foot[q][0]) / 2 - x, (foot[p][2] + foot[q][2]) / 2 - z),
      corners = [foot[p], foot[q], t, ...(w ? [w] : [])];
    patch(f, corners, [m.x, 0.3 * r, m.z], s, corners.map((o, k) => [(k % 3 ? r : 0) + x - CENTRE.x, o[1]]),
      { shades: [0.5, 0.5, 1, 1] });
  }
}

/**
 * What is left of a wall `thick` metres deep along a line: broken off in steps, by up to `broken` of its height. With
 * `near`, the mesh for small things, its edges are knocked off, sand has drifted against it and stones lie about.
 * course, rag, slopes: how high a step is, how uneven its top, how many slope down; scale: below 1 the stones are larger.
 */
function ruin(f, colliders, line, height, y, thick, s, broken = 0.45,
  { near = null, step = 1.7, course = 0.22, rag = 0.2, slopes = 0.15, scale = 1 } = {}) {
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 0.3) continue;
    const dx = (b.x - a.x) / l, dz = (b.z - a.z) / l, n = Math.max(1, Math.round(l / step)), end = thick * 0.45;
    const at = Array.from({ length: n + 1 }, (_, k) => {
      const m = k === 0 ? -end : k === n ? l + end : (k + (prand(a.x + k, a.z, 1) - 0.5) * 0.7) * l / n;
      return { m, x: a.x + dx * m, z: a.z + dz * m,
        half: [0, 1].map((e) => thick / 2 * (0.82 + 0.36 * prand(a.x + k, a.z, 2 + e))),
        rim: near ? 0.5 + 0.35 * prand(a.x + k, a.z, 9) : 1, chip: near ? 0.08 + 0.24 * prand(a.x + k, a.z, 8) : 0,
        lift: [0, 1].map((e) => (near ? (prand(a.x + k, a.z, 11 + e) - 0.5) * 0.1 : 0)) };
    });
    // A point beside the middle line, d times as far out as the wall is thick there
    const P = (p, side, d, h) => [p.x + dz * side * p.half[(1 - side) / 2] * d, h,
      p.z - dx * side * p.half[(1 - side) / 2] * d];
    // Each piece stands as high as is left of it: its surroundings and a throw of its own. Some have all but gone; some
    // slope down to the next, others break off
    const left = Array.from({ length: n + 1 }, (_, k) => {
      const m = at[k].x + dx, q = at[k].z + dz, wide = prand(Math.round(m / 4.5), Math.round(q / 4.5), 4);
      const share = prand(m, q, 5) < broken * 0.28 ? 0.16 : 1 - broken * (0.6 * prand(m, q, 3) + 0.4 * wide);
      return y + Math.max(0.22, Math.round(height * share / course) * course);
    });
    const tops = Array.from({ length: n }, (_, k) => [left[k] + (prand(at[k].x, k, 6) - 0.5) * rag,
      (prand(at[k].x, k, 10) < slopes ? lerp(left[k], left[k + 1], 0.55 + 0.45 * prand(at[k].z, k)) : left[k]) +
        (prand(at[k].z, k, 7) - 0.5) * rag]);
    tops.forEach(([h0, h1], k) => {
      const p = at[k], q = at[k + 1], foot = near ? 1.12 : 1;
      // Where the knocked-off edge begins, and the uneven top
      const low = (o, side, h) => P(o, side, 1, h - o.chip),
        up = (o, side, h) => P(o, side, o.rim, h + o.lift[(1 - side) / 2]);
      for (const side of [1, -1]) {
        const toward = [dz * side, 0.1, -dx * side], u = (o) => o.m * side * scale;
        patch(f, [P(p, side, foot, y - 0.2), P(q, side, foot, y - 0.2), low(q, side, h1), low(p, side, h0)], toward, s,
          [[u(p), y * scale], [u(q), y * scale], [u(q), (h1 - q.chip) * scale], [u(p), (h0 - p.chip) * scale]],
            { shades: [0.55, 0.55, 1, 1] });
        if (near) patch(f, [low(p, side, h0), low(q, side, h1), up(q, side, h1), up(p, side, h0)], toward, L.crumbled,
          [[u(p), h0 - 0.2], [u(q), h1 - 0.2], [u(q), h1], [u(p), h0]]);
      }
      patch(f, [up(p, 1, h0), up(q, 1, h1), up(q, -1, h1), up(p, -1, h0)], [0, 1, 0], L.crumbled,
        [[p.m, 0], [q.m, 0], [q.m, thick], [p.m, thick]].map(([u, v]) => [(v + a.x) * 1.4, (u + v * 0.3) * 1.2]));
      // Its broken ends, down to the ground or to the next piece
      for (const [o, h, other, sign] of [[p, h0, tops[k - 1]?.[1], -1], [q, h1, tops[k + 1]?.[0], 1]]) {
        if (other > h - 0.03) continue;
        const base = other === undefined ? y - 0.2 : other - o.chip;
        patch(f, [P(o, 1, 1, base), P(o, -1, 1, base), up(o, -1, h), up(o, 1, h)], [dx * sign, 0.1, dz * sign], s,
          [[0, base], [thick, base], [thick, h], [0, h]], { shades: other ? null : [0.55, 0.55, 1, 1] });
      }
    });
    colliders.push(wallCollider(pt(a.x - dx * end + dz * thick / 2, a.z - dz * end - dx * thick / 2),
      pt(b.x + dx * end + dz * thick / 2, b.z + dz * end - dx * thick / 2), thick, y - 1, y + height));
    if (!near) continue;
    for (const side of [1, -1]) {
      // Sand against its foot, higher and lower
      const drift = at.map((p) => Math.max(0, prand(p.x, p.z, 12 + side) - 0.5) * 0.8);
      for (let k = 0; k < n; k++) {
        const [p, q, d, e] = [at[k], at[k + 1], drift[k], drift[k + 1]];
        if (d + e < 0.1) continue;
        patch(near, [P(p, side, 1, y + d * 0.8), P(q, side, 1, y + e * 0.8), P(q, side, 1 + e * 7, y - 0.02),
          P(p, side, 1 + d * 7, y - 0.02)],
          [dz * side, 1.5, -dx * side], L.floor, [[p.m, 0], [q.m, 0], [q.m, e * 2], [p.m, d * 2]],
            { shades: [0.8, 0.8, 1, 1] });
      }
    }
    for (let k = 0; k < n; k++) {
      const p = at[k], r = (j) => prand(p.x, p.z, 30 + j);
      if (r(0) < 0.6) boulder(near, p.x + dx * 0.5, tops[k][0] + 0.02, p.z + dz * 0.5, 0.12 + 0.17 * r(1));
      if (r(2) < 0.6) {
        const side = r(3) < 0.5 ? 1 : -1, d = thick / 2 + 0.25 + r(4) * 1.1;
        boulder(near, p.x + dz * side * d + dx * r(5), y, p.z - dx * side * d + dz * r(5), 0.1 + 0.24 * r(6) * r(7));
      }
    }
  }
}

/** Posts with a rope between them along a line; people are kept out of the strip `deep` metres behind it too */
function fence(near, colliders, line, { gap = null, spacing = 4.6, deep = 0.15 } = {}) {
  const post = (p) => near.box(p.x, p.z, 0.4, 0.085, 0.085, p.y - 0.1, p.y + 0.95, L.post);
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.round(l / spacing));
    const at = (k) => {
      const p = pt(lerp(a.x, b.x, k / n), lerp(a.z, b.z, k / n));
      return { ...p, y: hillAt(p.x, p.z) };
    };
    const last = i === line.length - 2 && line[0] !== b; // (a closed line ends where it began)
    const open = (p) => gap && Math.hypot(p.x - gap[0], p.z - gap[1]) < gap[2];
    for (let k = 0; k < n; k++) {
      const p = at(k), q = at(k + 1);
      if (!open(p)) post(p);
      if (last && k === n - 1) post(q);
      if (open(p) && open(q)) continue;
      // (a rope that hangs through: two flat pieces, seen from both sides)
      const m = pt((p.x + q.x) / 2, (p.z + q.z) / 2), sag = (p.y + q.y) / 2 + 0.55;
      for (const [u, v, y0, y1] of [[p, m, p.y + 0.82, sag], [m, q, sag, q.y + 0.82]]) {
        for (const back of [false, true]) near.wall(u, v, [y0 - 0.025, y1 - 0.025], [y0, y1], L.rope, { back });
      }
      colliders.push(wallCollider(p, q, deep, 0, Math.max(p.y, q.y) + 1.4));
    }
  }
}

/** What was dug: the moat, the excavations beside it, and the outline of both, which they share a side of */
function dug() {
  const moat = ringOf(FORT.moat), pit = ringOf(FORT.pit), same = (p) => (q) => p.x === q.x && p.z === q.z;
  const shared = (p, q) => [p, q].every((o) => moat.some(same(o)) && pit.some(same(o)));
  const first = moat.findIndex((p) => pit.some(same(p))), last = moat.findLastIndex((p) => pit.some(same(p)));
  const own = pit.filter((p) => !moat.some(same(p)));
  return { moat, pit, shared, both: [...moat.slice(0, first + 1), ...own, ...moat.slice(last)] };
}

/**
 * The sides of a pit, as the earth came down: rows of points [metres in, height(p), how far they stray], the first of
 * them the ring itself. Edges for which skip(p, q) holds are left out.
 */
function banks(f, ring, rows, skip = () => false) {
  const rings = rows.map(([d]) => (d ? offsetOutline(ring, -d) : ring));
  ring.forEach((a, i) => {
    const j = (i + 1) % ring.length, b = ring[j], l = Math.hypot(b.x - a.x, b.z - a.z);
    if (skip(a, b)) return;
    // Every few metres, and where the hill's triangles meet
    const cuts = onHill(a, b).map(({ t }) => t);
    for (let k = 1; k < l / 3.4; k++) cuts.push((k + (prand(a.x, k) - 0.5) * 0.5) / Math.ceil(l / 3.4));
    const at = cuts.sort((p, q) => p - q).filter((t, k, list) => !k || t - list[k - 1] > 0.02 || t === 1);
    const points = at.map((t) => rows.map(([d, height, stray], r) => {
      const p = pt(lerp(a.x, b.x, t), lerp(a.z, b.z, t)), R = (k) => (prand(p.x.toFixed(1), p.z.toFixed(1), k +
        r * 5) - 0.5) * 2 * stray;
      return [lerp(rings[r][i].x, rings[r][j].x, t) + R(1), height(p) + R(2) * 0.6,
        lerp(rings[r][i].z, rings[r][j].z, t) + R(3)];
    }));
    const inwards = [(a.z - b.z) / l, 0.5, (b.x - a.x) / l];
    for (let k = 0; k + 1 < points.length; k++) {
      let v = 0;
      for (let r = 1; r < rows.length; r++) {
        const [p, q, o, n] = [points[k][r - 1], points[k + 1][r - 1], points[k + 1][r], points[k][r]],
          high = Math.hypot(o[1] - q[1], rows[r][0] - rows[r - 1][0]);
        patch(f, [p, q, o, n], inwards, L.bank, [[at[k] * l, v], [at[k + 1] * l, v], [at[k + 1] * l, v + high],
          [at[k] * l, v + high]],
          { shades: [r === 1 ? 1 : 0.85, r === 1 ? 1 : 0.85, r === rows.length - 1 ? 0.6 : 0.85,
            r === rows.length - 1 ? 0.6 : 0.85] });
        v += high;
      }
    }
  });
}

function* buildHill(f, near, colliders) {
  const { moat, pit, shared, both } = dug(), site = ringOf(FORT.site), hill = ({ x, z }) => hillAt(x, z);
  drape(f, site, L.earth, { holes: [both] });
  // The walks over the hill
  for (const flat of FORT.paths) {
    const line = ringOf(flat), left = offsetOutline(line, PATH, false), right = offsetOutline(line, -PATH, false);
    for (let i = 0; i + 1 < line.length; i++) drape(f, [left[i], left[i + 1], right[i + 1], right[i]], L.path, { lift: 0.06 });
  }
  yield;
  // Loose earth slopes down to a rough low wall along the moat; the excavations were cut steeper
  banks(f, moat, [[0, hill, 0], [2.2, () => FLOOR.moat + 2.3, 0.3], [2.7, () => FLOOR.moat + 2, 0.12],
    [3, () => FLOOR.moat - 0.1, 0]], shared);
  banks(f, moat, [[0, () => FLOOR.pit, 0], [0.4, () => FLOOR.pit - 0.3, 0.1], [1, () => FLOOR.moat - 0.1, 0]],
    (p, q) => !shared(p, q));
  banks(f, pit, [[0, hill, 0], [0.5, (p) => lerp(hill(p), FLOOR.pit, 0.3), 0.25],
    [1, (p) => lerp(hill(p), FLOOR.pit, 0.45), 0.4],
    [1.8, () => FLOOR.pit - 0.1, 0.2]], shared);
  yield;
  f.casting = false;
  f.flat(moat, FLOOR.moat, L.floor, { holes: [offsetOutline(ringOf(FORT.outline), 0.2)] });
  f.flat(pit, FLOOR.pit, L.floor);
  f.casting = true;
  const bridge = [BRIDGE.to[0], BRIDGE.to[1] - 0.4, 2.1], rim = offsetOutline(both, 1);
  fence(near, colliders, [...rim, rim[0]], { gap: bridge, deep: 1 });
  // Stones that came to light: along the banks, and a heap of them at the excavations' south-western corner
  for (const [ring, d, y] of [[moat, 1.6, 3.6], [pit, 0.5, 1.2], [pit, 2.6, 0]]) {
    edgesOf(offsetOutline(ring, -d)).forEach(({ a, length, dx, dz }, i) => {
      if (shared(ring[i], ring[(i + 1) % ring.length])) return;
      const floor = ring === moat ? FLOOR.moat : FLOOR.pit;
      for (let u = 0.8; u < length; u += 1.8 + 4 * prand(a.x + u, a.z)) {
        const p = pt(a.x + dx * u, a.z + dz * u);
        boulder(near, p.x, y ? Math.min(hill(p) - 0.3, floor + y + prand(p.x, p.z) * 0.5) : floor, p.z, 0.14 +
          0.4 * prand(p.x, p.z, 1) ** 2);
      }
    });
  }
  for (let k = 0; k < 60; k++) {
    const a = prand(k, 1) * 6.28, d = 1.7 * Math.sqrt(prand(k, 2)), x = -5531.8 + Math.cos(a) * d * 1.4, z = 157.6 +
      Math.sin(a) * d;
    boulder(near, x, hillAt(x, z) + Math.max(0, 0.85 - d * 0.5), z, 0.2 + 0.26 * prand(k, 3));
  }
}

function* buildWalls(f, near, colliders) {
  const outline = ringOf(FORT.outline), tops = FORT.outlineTops, height = (x, z) => (fortHeight(x, z) ?? FLOOR.walk) - 0.05;
  rampart(f, colliders, outline, tops, WALL.outer, FLOOR.moat, height,
    { s: L.outer, guard: 0.95, crest: pairsOf(FORT.outerCrest),
    cavity: FORT.cavity });
  const inner = ringOf(FORT.inner), { edges: [e0, e1], back, crest } = FORT.setBack, hidden = back + WALL.inner;
  rampart(f, colliders, inner, FORT.innerTops, WALL.inner, FLOOR.low - 0.1, FLOOR.yard - 0.1,
    { lean: 0.25, tall: 18, sharp: 0.4,
    crest: stepped(FORT.innerCrest), deep: (i) => (i >= e0 && i < e1 ? hidden : WALL.inner) });
  // Its highest part stands back behind a ledge full of rubble
  const behind = offsetOutline(inner, -back - WALL.inner / 2).slice(e0, e1 + 2),
    [first, second] = [behind.at(-2), behind.at(-1)];
  behind[behind.length - 1] = pt(lerp(first.x, second.x, 0.5), lerp(first.z, second.z, 0.5));
  crested(f, [pt(lerp(inner[e0].x, behind[0].x, 0.2), lerp(inner[e0].z, behind[0].z, 0.2)), ...behind], stepped(crest),
    WALL.inner, FLOOR.yard - 0.1, L.outer);
  const ledge = [offsetOutline(inner, -WALL.inner + 0.05), offsetOutline(inner, -back - 0.1)].map((r) => r.slice(e0,
    e1 + 1));
  for (let i = 0; i + 1 < ledge[0].length; i++) {
    const [p, q, r, t] = [ledge[0][i], ledge[0][i + 1], ledge[1][i + 1], ledge[1][i]], y = FORT.innerTops[e0];
    f.face3([p, q, r, t].map((o) => [o.x, y, o.z]), [0, 1, 0], L.rubble,
      [p, q, r, t].map((o) => [o.x - CENTRE.x, o.z]));
    for (let k = 0; k < 7; k++) {
      const u = prand(i, k), v = 0.45 + 0.5 * prand(i, k, 1);
      boulder(near, lerp(lerp(p.x, q.x, u), lerp(t.x, r.x, u), v), y + 0.45 * v * prand(i, k, 2),
        lerp(lerp(p.z, q.z, u), lerp(t.z, r.z, u), v), 0.16 + 0.24 * prand(i, k, 3));
    }
  }
  yield;
  // What fell out of the hole in the outer wall
  const { edge, at: along } = FORT.cavity, [ha, hb] = [outline[edge], outline[edge + 1]],
    hl = Math.hypot(hb.x - ha.x, hb.z - ha.z);
  const [ux, uz] = [(hb.x - ha.x) / hl, (hb.z - ha.z) / hl], hx = ha.x + ux * along + uz * 0.35, hz = ha.z +
    uz * along - ux * 0.35;
  for (let k = 0; k < 7; k++) {
    const [p, q] = [k, k + 1].map((i) => { const a = i / 7 * Math.PI, d = 2 + 1.7 * prand(i, 9);
      return [hx + ux * Math.cos(a) * d * 1.2 + uz * Math.sin(a) * d, FLOOR.moat - 0.05, hz +
      uz * Math.cos(a) * d * 1.2 - ux * Math.sin(a) * d]; });
    patch(f, [[hx, FLOOR.moat + 1.5, hz], p, q], [uz, 1, -ux], L.rubble, [[k, 0], [k, 3.5], [k + 1, 3.5]],
      { shades: [1, 0.85, 0.85] });
  }
  for (let k = 0; k < 30; k++) {
    const a = prand(k, 5) * Math.PI, d = 0.3 + 3.4 * prand(k, 6);
    boulder(near, hx + ux * Math.cos(a) * d * 1.2 + uz * Math.sin(a) * d, FLOOR.moat + Math.max(0, 1.4 - d * 0.55),
      hz + uz * Math.cos(a) * d * 1.2 - ux * Math.sin(a) * d, 0.15 + 0.3 * prand(k, 7));
  }

  // Floors: the whole fort at the lower court's level, over it the walk between the walls, the main court and the bastions
  f.casting = false;
  f.flat(offsetOutline(outline, -0.3), FLOOR.low, L.floor);
  f.flat(ringOf(FORT.terrace), FLOOR.walk, L.floor, { holes: [offsetOutline(ringOf(FORT.inner), -0.4)] });
  f.flat(offsetOutline(ringOf(FORT.inner), -0.3), FLOOR.yard, L.floor);
  f.casting = true;
  for (const { ring, y } of FORT.platforms) {
    f.prism(ringOf(ring), FLOOR.low, y, L.stone, L.floor);
    colliders.push(outlineCollider(ringOf(ring), FLOOR.low, y - 0.95)); // (whoever comes up the stairs is above that)
  }
  // A breastwork where a bastion's platform ends over the walk
  for (const { y, line } of FORT.guards) {
    const points = ringOf(line);
    for (let i = 0; i + 1 < points.length; i++) {
      const [p, q] = [points[i], points[i + 1]], l = Math.hypot(q.x - p.x, q.z - p.z);
      f.box((p.x + q.x) / 2, (p.z + q.z) / 2, Math.atan2(q.z - p.z, q.x - p.x), l / 2 + 0.15, 0.22, FLOOR.walk - 0.2,
        y + 0.8, L.stone, { top: L.coping });
      const nx = (q.z - p.z) / l * 0.22, nz = (p.x - q.x) / l * 0.22;
      colliders.push(wallCollider(pt(p.x + nx, p.z + nz), pt(q.x + nx, q.z + nz), 0.44, FLOOR.walk - 1, y + 1.4));
    }
  }
  // The round towers of the older fort are solid up to their platforms
  for (const { ring, y } of FORT.towers) {
    f.prism(ringOf(ring), FLOOR.yard - 0.5, y, L.stone, L.floor);
    colliders.push(outlineCollider(ringOf(ring), FLOOR.yard - 2, y));
  }
  // Ramps, as flights of low steps
  for (const { ring, y0, y1 } of FORT.ramps) {
    const [a, b, c, d] = ringOf(ring), n = Math.max(1, Math.round((y1 - y0) / 0.25));
    const at = (p, q, t) => pt(lerp(p.x, q.x, t), lerp(p.z, q.z, t));
    for (let k = 0; k < n; k++) {
      const y = lerp(y0, y1, (k + 0.5) / n), low = k ? lerp(y0, y1, (k - 0.5) / n) : y0 - 0.2;
      const [p, q, r, s] = [at(a, d, k / n), at(b, c, k / n), at(b, c, (k + 1) / n), at(a, d, (k + 1) / n)];
      f.wall(p, q, low, y, L.tread);
      f.face3([p, q, r, s].map((o) => [o.x, y, o.z]), [0, 1, 0], L.floor, [[0, 0], [4, 0], [4, 1], [0, 1]]);
    }
    // Their cheeks, with a low wall on top
    for (const [p, q] of [[d, a], [c, b]]) {
      const l = Math.hypot(q.x - p.x, q.z - p.z), nx = (q.z - p.z) / l, nz = (p.x - q.x) / l, w = 0.22,
        high = [y1 + 0.55, y0 + 0.55];
      const [p1, q1, p2, q2] = [pt(p.x + nx * w, p.z + nz * w), pt(q.x + nx * w, q.z + nz * w),
        pt(p.x - nx * w, p.z - nz * w), pt(q.x - nx * w, q.z - nz * w)];
      f.wall(p1, q1, y0 - 0.2, high, L.stone);
      f.wall(p2, q2, y0 - 0.2, high, L.stone, { back: true });
      f.face3([[p1.x, high[0], p1.z], [q1.x, high[1], q1.z], [q2.x, high[1], q2.z], [p2.x, high[0], p2.z]], [0, 1, 0], L.coping);
      f.face3([[q1.x, y0 - 0.2, q1.z], [q2.x, y0 - 0.2, q2.z], [q2.x, high[1], q2.z], [q1.x, high[1], q1.z]],
        [(q.x - p.x) / l, 0, (q.z - p.z) / l], L.stone);
      // (in three pieces, as high as the flight there, so that one can stand on the floor it leads to)
      for (let k = 0; k < 3; k++) {
        const [u, v] = [at(p1, q1, k / 3), at(p1, q1, (k + 1) / 3)];
        colliders.push(wallCollider(u, v, w * 2, y0 - 1, lerp(y1, y0, k / 3) + 1));
      }
    }
  }
}

function buildGate(f, near, colliders) {
  // The gate between the lower court's wall and the eastern bastion, and the bridge that leads to it
  const outline = ringOf(FORT.outline), i = FORT.outlineTops.indexOf(0), a = outline[i], b = outline[i + 1],
    width = Math.hypot(b.x - a.x, b.z - a.z);
  const arch = { at: width / 2, w: width - 0.3, sill: FLOOR.low - 0.1, spring: 8.75, rise: 1.05, depth: WALL.outer, steps: 10 };
  const nx = (b.z - a.z) / width, nz = (a.x - b.x) / width, shift = (d) => [pt(a.x + nx * d, a.z + nz * d),
    pt(b.x + nx * d, b.z + nz * d)];
  f.facade(...shift(0.12), FLOOR.moat, 10.4, [arch], L.outer);
  f.facade(...shift(-WALL.outer), FLOOR.low - 0.1, 10.4, [{ ...arch, depth: 0.05 }], L.stone, { back: true });
  const [oa, ob] = shift(0.12), [ia, ib] = shift(-WALL.outer);
  f.face3([oa, ob, ib, ia].map((p) => [p.x, 10.4, p.z]), [0, 1, 0], L.coping);
  // The leaves of the door stand open against the reveal
  for (const [p, turn] of [[a, 1], [b, -1]]) {
    const e = pt(p.x + (b.x - a.x) / width * 0.22 * turn, p.z + (b.z - a.z) / width * 0.22 * turn);
    f.box(e.x - nx * 1.7, e.z - nz * 1.7, Math.atan2(nz, nx), 0.55, 0.05, FLOOR.low, 9.6, L.wood);
  }

  const { from, to, half, y0, y1 } = BRIDGE, l = Math.hypot(to[0] - from[0], to[1] - from[1]), dx = (to[0] - from[0]) / l,
    dz = (to[1] - from[1]) / l;
  const at = (d, side, y) => [from[0] + dx * d - dz * side, y, from[1] + dz * d + dx * side], yAt = (d) => lerp(y0, y1, d / l);
  f.face3([at(0, half, y0), at(l, half, y1), at(l, -half, y1), at(0, -half, y0)], [0, 1, 0], L.path,
    [[0, 0], [l, 0], [l, 3], [0, 3]]);
  for (const s of [1, -1]) {
    // One low arch over the moat's floor
    const p = at(0.4, s * half, 0), q = at(l, s * half, 0), pa = pt(p[0], p[2]), qa = pt(q[0], q[2]);
    const span = { at: l * 0.46, w: 4.6, sill: FLOOR.moat, spring: 4.4, rise: 1.7, depth: half * 2, steps: 12, sides: L.bank };
    if (s < 0) f.facade(pa, qa, FLOOR.moat, 7, [span], L.stone);
    else f.facade(qa, pa, FLOOR.moat, 7, [{ ...span, at: l - 0.4 - span.at, depth: 0.05 }], L.stone);
    f.wall(s < 0 ? pa : qa, s < 0 ? qa : pa, 6.9, s < 0 ? [yAt(0.4), y1] : [y1, yAt(0.4)], L.stone);
    // Its railing
    const n = 7;
    for (let k = 0; k <= n; k++) {
      const d = lerp(0.9, l - 0.2, k / n), [x, , z] = at(d, s * (half - 0.12), 0);
      near.box(x, z, 0, 0.03, 0.03, yAt(d), yAt(d) + 1.05, L.iron);
    }
    for (const h of [0.55, 1.05]) {
      const u = at(0.9, s * (half - 0.12), 0), v = at(l - 0.2, s * (half - 0.12), 0);
      for (const back of [false, true]) near.wall(pt(u[0], u[2]), pt(v[0], v[2]), [yAt(0.9) + h - 0.05, y1 + h - 0.05],
        [yAt(0.9) + h, y1 + h], L.iron, { back });
    }
    const u = at(-0.8, s * half, 0), v = at(l + 0.3, s * half, 0);
    colliders.push(wallCollider(pt(u[0], u[2]), pt(v[0], v[2]), 0.12 * s * -1, FLOOR.moat - 1, 8.5));
    // A stretch of fence from its end to that round the moat
    const w = at(l - 0.1, s * half, 0), e = at(l + 0.4, s * (half + 2.4), 0);
    fence(near, colliders, [pt(w[0], w[2]), pt(e[0], e[2])]);
  }
}

/** The block at the end of the eastern walk, as high as the bastion behind it, with the door that leads on */
function buildDoor(f, colliders) {
  const { from, to, at, w, depth } = FORT.door, l = Math.hypot(to[0] - from[0], to[1] - from[1]),
    dx = (to[0] - from[0]) / l, dz = (to[1] - from[1]) / l;
  const top = FORT.outlineTops[FORT.cavity.edge + 3], foot = FLOOR.walk - 0.1,
    P = (u, d) => pt(from[0] + dx * u - dz * d, from[1] + dz * u + dx * d);
  const door = { at: l - at, w, sill: foot, spring: FLOOR.walk + 1.9, rise: 0.95, steps: 10, depth, sides: L.shadow };
  f.facade(P(l, 0.05), P(0.4, 0.05), foot, top - 0.5, [door], L.outer);
  f.facade(P(0.4, -depth), P(l, -depth), foot, top - 0.5, [{ ...door, at: at - 0.4, depth: 0.05 }], L.outer);
  // Its rounded edge and its top
  const row = (u, d, y) => { const p = P(u, d); return [p.x, y, p.z]; }, n = [-dz, 0.8, dx];
  patch(f, [row(0.4, 0.05, top - 0.5), row(l, 0.05, top - 0.5), row(l, -0.6, top), row(0.4, -0.6, top)], n, L.outer,
    [[0, 0], [l, 0], [l, 0.8], [0, 0.8]]);
  patch(f, [row(0.4, -0.6, top), row(l, -0.6, top), row(l, -depth, top - 0.5), row(0.4, -depth, top - 0.5)], [0, 1, 0],
    L.coping, [[0, 0], [l, 0], [l, 2], [0, 2]]);
  for (const [a, b] of [[0, at - w / 2], [at + w / 2, l]]) colliders.push(outlineCollider([P(a, 0), P(a, -depth),
    P(b, -depth), P(b, 0)], foot - 1, top));
  colliders.push(outlineCollider([P(0, 0), P(0, -depth), P(l, -depth), P(l, 0)], FLOOR.walk + 2.85, top));
}

function* buildRuins(f, near, colliders) {
  const { yard, low, pit, dressed } = FORT.ruins;
  for (const [h, ...line] of yard) ruin(f, colliders, ringOf(line), h, FLOOR.yard, 0.75, h > 2.7 ? L.render : L.ruin,
    h > 2.7 ? 0.2 : 0.45);
  for (const [h, ...line] of low) ruin(f, colliders, ringOf(line), h, FLOOR.low, 0.8, L.ruin, 0.5);
  yield;
  near.casting = true;
  for (const [k, [h, ...line]] of pit.entries()) {
    if (k === pit.length >> 1) yield;
    ruin(near, colliders, ringOf(line), h, FLOOR.pit, 0.6 + 0.4 * prand(line[1], 3),
      prand(line[0], line[1]) < 0.2 ? L.render : L.ruin, 0.7, { near, step: 0.95, course: 0.29, rag: 0.07, slopes: 0.05 });
  }
  for (const [h, ...line] of dressed) ruin(near, colliders, ringOf(line), h, FLOOR.pit, 0.85, L.ruin, 0.4,
    { near, step: 1.9, course: 0.5, rag: 0.05,
    slopes: 0.1, scale: 0.56 });
  near.casting = false;
  yield;
  for (let k = 0; k < 420; k++) {
    const x = lerp(-5530, -5466, prand(k, 31)), z = lerp(112, 160, prand(k, 32));
    if (fortHeight(x, z) === FLOOR.pit) boulder(near, x, FLOOR.pit, z, 0.07 + 0.22 * prand(k, 33) ** 2);
  }
  // The rooms along the northern wall that were built up again: pointed arches under a flat roof
  const { ring, height } = FORT.range, [nw, ne, se, sw] = ringOf(ring), top = FLOOR.yard + height,
    l = Math.hypot(se.x - sw.x, se.z - sw.z);
  const bay = l / 6, arch = { w: bay * 0.62, sill: FLOOR.yard, spring: FLOOR.yard + 2, rise: 1.1, kind: 'keel',
    depth: 0.7, sides: L.render, steps: 10 };
  f.facade(se, sw, FLOOR.yard, top, Array.from({ length: 6 }, (_, k) => ({ ...arch, at: bay * (k + 0.5) })), L.render);
  f.wall(ne, se, FLOOR.yard, top, L.render);
  f.wall(sw, nw, FLOOR.yard, top, L.render);
  f.flat([nw, ne, se, sw], top, L.floor);
  f.flat([nw, ne, se, sw], top - 0.5, L.shadow, { below: true });
  f.flat([nw, ne, se, sw], FLOOR.yard + 0.03, L.shadow);
  f.wall(nw, ne, FLOOR.yard, top - 0.4, L.shadow, { back: true, out: -0.4 });
  colliders.push(outlineCollider([nw, ne, se, sw], FLOOR.yard - 1, top));
  // The passage along the eastern wall: pointed arches in a row across it
  const { x: west, arches } = FORT.passage, east = ringOf(FORT.inner).slice(15, 17);
  for (const z of arches) {
    const wall = lerp(east[0].x, east[1].x, (z - east[0].z) / (east[1].z - east[0].z)) - WALL.inner, l = wall - west,
      t = 0.35, crown = FLOOR.yard + 3.7;
    const gate = { at: l / 2, w: 2.5, sill: FLOOR.yard, spring: FLOOR.yard + 1.6, rise: 1.35, kind: 'keel', steps: 10,
      depth: t * 2, sides: L.render };
    f.facade(pt(west, z - t), pt(wall, z - t), FLOOR.yard, crown, [gate], L.ruin);
    f.facade(pt(wall, z + t), pt(west, z + t), FLOOR.yard, crown, [{ ...gate, depth: 0.05 }], L.ruin);
    f.wall(pt(west, z + t), pt(west, z - t), FLOOR.yard, crown, L.ruin);
    f.face3([[west, crown, z - t], [wall, crown, z - t], [wall, crown, z + t], [west, crown, z + t]], [0, 1, 0],
      L.crumbled, [[0, 0], [l, 0], [l, 0.7], [0, 0.7]]);
    for (const [a, b] of [[west, west + l / 2 - 1.25], [west + l / 2 + 1.25, wall]]) {
      colliders.push(outlineCollider([pt(a, z - t), pt(b, z - t), pt(b, z + t), pt(a, z + t)], FLOOR.yard - 1, crown));
    }
  }
  // The date press: low ridges side by side, between which the syrup ran off
  const [a, b, , d] = ringOf(FORT.press);
  for (let k = 0; k <= 8; k++) {
    const t = k / 8, p = pt(lerp(a.x, b.x, t), lerp(a.z, b.z, t)), q = pt(p.x + d.x - a.x, p.z + d.z - a.z);
    f.box((p.x + q.x) / 2, (p.z + q.z) / 2, Math.atan2(q.z - p.z, q.x - p.x), Math.hypot(q.x - p.x, q.z - p.z) / 2, 0.24,
      FLOOR.yard - 0.1, FLOOR.yard + 0.35, L.render);
  }
  for (const [flat, y, h] of [[FORT.pillars, FLOOR.yard, 2.4], [FORT.pitPillars, FLOOR.pit, 1.6]]) {
    for (const { x, z } of ringOf(flat)) {
      f.box(x, z, 0.1, 0.4, 0.4, y, y + h, L.render);
      colliders.push(outlineCollider([pt(x - 0.4, z - 0.4), pt(x + 0.4, z - 0.4), pt(x + 0.4, z + 0.4),
        pt(x - 0.4, z + 0.4)], y - 1, y + h));
    }
  }
  const [wx, wz] = FORT.well;
  f.lathe(wx, wz, [[0.95, FLOOR.yard - 0.1], [0.95, FLOOR.yard + 0.7], [0.65, FLOOR.yard + 0.7], [0.65, FLOOR.yard - 0.05],
    [0, FLOOR.yard - 0.05]], 14, L.render, { hard: true });
}

function buildThings(f, near) {
  // The watchman's turret on the south-western tower: a little round house with a dome and slits
  const [x, z] = FORT.turret, y = FORT.towers[1].y;
  f.lathe(x, z, [[0.5, y - 1], [1.1, y - 0.1], [1.1, y + 3.3], [1.2, y + 3.4], [1.2, y + 3.55], [1.08, y + 3.6],
    [0.95, y + 4.1],
    [0.62, y + 4.55], [0, y + 4.75]], 14, L.stone, { ribs: 14 * 0.49 });
  for (let k = 0; k < 5; k++) {
    const a = k / 5 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a),
      p = (d) => pt(x + c * 1.12 - s * d, z + s * 1.12 + c * d);
    f.wall(p(0.15), p(-0.15), y + 1.9, y + 2.7, L.dark);
  }
  // The flag: five white points on red
  const [fx, fz] = FORT.flag, foot = FLOOR.yard, top = foot + 16.4, wide = 3.2, high = 1.9;
  f.lathe(fx, fz, [[0.09, foot], [0.05, top + 0.1], [0, top + 0.2]], 6, L.white);
  const wave = (u, v) => [fx + u * 0.93, top - v * high - u * u * 0.03, fz + u * 0.32 + Math.sin(u * 2.1 + v) * 0.16];
  const n = [-0.33, 0, 0.94];
  const quad = (u0, u1, v0, v1, s, tip = null) => {
    const corners = tip ? [wave(u0, v0), wave(tip, (v0 + v1) / 2), wave(u0, v1)] : [wave(u0, v0), wave(u1, v0),
      wave(u1, v1), wave(u0, v1)];
    for (const d of [1, -1]) f.face3(corners, n.map((k) => k * d), s);
  };
  for (let k = 0; k < 5; k++) {
    const v0 = k / 5, v1 = (k + 1) / 5, m = (v0 + v1) / 2;
    quad(0, 1, v0, v1, L.white);
    quad(1, 0, v0, v1, L.white, 1.25);
    for (const d of [1, -1]) {
      f.face3([wave(1, v0), wave(1.25, v0), wave(1.25, m)], n.map((c) => c * d), L.red);
      f.face3([wave(1, v1), wave(1.25, v1), wave(1.25, m)], n.map((c) => c * d), L.red);
    }
  }
  for (let u = 1.25; u < wide; u += 0.65) quad(u, Math.min(wide, u + 0.65), 0, 1, L.red);

  // Gun slits and a wide port in the south-eastern round tower, a square one low in the south-western bastion, the holes
  // of the scaffolding in the wall between them
  // (points on an edge of a ring: u metres from `share` of the way along it, d metres out of the wall)
  const onEdge = (ring, k, share) => {
    const [a, b] = [ring[k], ring[k + 1]], l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l,
      dz = (b.z - a.z) / l;
    return (u, d) => pt(a.x + dx * (l * share + u) + dz * d, a.z + dz * (l * share + u) - dx * d);
  };
  const tower = ringOf(FORT.inner), rim = ringOf(FORT.outline);
  for (const [k, share, w, y0, y1] of [[37, 0.2, 1.5, 15.5, 16.1], [37, 0.8, 0.3, 15.9, 16.8],
    [38, 0.25, 0.3, 15.9, 16.8], [38, 0.75, 0.3, 15.9, 16.8], [39, 0.3, 0.3, 15.9, 16.8], [40, 0.4, 1.2, 15.5, 16.1]]) {
    const at = onEdge(tower, k, share);
    f.wall(at(-w / 2, 0.12), at(w / 2, 0.12), y0, y1, L.dark);
  }
  const port = onEdge(rim, 59, 0.45);
  f.wall(port(-0.75, 0.62), port(0.75, 0.62), 7.4, 8.7, L.coping);
  f.wall(port(-0.5, 0.64), port(0.5, 0.64), 7.6, 8.5, L.dark);
  for (let k = 0; k < 30; k++) {
    const at = onEdge(rim, 51 + Math.floor(k / 6), (k % 6 + 0.5 + 0.3 * prand(k, 4)) / 6), y = 8.9 + 0.2 * prand(k, 5);
    near.wall(at(-0.09, 0.26), at(0.09, 0.26), y, y + 0.16, L.dark);
  }

  // Iron posts and two rails along the edge of the walk between the walls
  const outline = ringOf(FORT.outline), line = offsetOutline(outline, -0.35);
  edgesOf(line).forEach(({ a, b, length, dx, dz }, i) => {
    const top = FORT.outlineTops[i];
    if (!((i > 32 && i < 41) || (i > 73 && i < 84) ||
      i > 96)) return; // (elsewhere the wall itself is a parapet, or nobody gets there)
    const n = Math.max(1, Math.round(length / 2.6));
    for (let k = 0; k < n; k++) near.box(a.x + dx * length * k / n, a.z + dz * length * k / n, 0, 0.03, 0.03, top,
      top + 0.95, L.iron);
    for (const h of [0.5, 0.95]) for (const back of [false, true]) near.wall(a, b, top + h - 0.045, top + h, L.iron, { back });
  });
  // Low lamps beside the walks up the hill
  for (const flat of FORT.paths) {
    const path = ringOf(flat), side = offsetOutline(path, PATH + 0.35, false);
    for (let i = 0; i + 1 < side.length; i++) {
      const a = side[i], b = side[i + 1], n = Math.floor(Math.hypot(b.x - a.x, b.z - a.z) / 14);
      for (let k = 0; k < n; k++) {
        const p = pt(lerp(a.x, b.x, (k + 0.5) / n), lerp(a.z, b.z, (k + 0.5) / n)), h = hillAt(p.x, p.z);
        near.box(p.x, p.z, 0, 0.09, 0.09, h - 0.2, h + 0.55, L.iron);
        near.box(p.x, p.z, 0, 0.1, 0.1, h + 0.55, h + 0.68, L.lamp);
      }
    }
  }
}

/**
 * The fort on its hill, built in slices: { group, colliders, update(elapsed, camera), surfaces }; its ground is
 * fortHeight() in js/fort-map.js
 */
function* buildFort(scene) {
  const hill = new Masonry(CENTRE), f = new Masonry(CENTRE), near = new Masonry(CENTRE), colliders = [];
  hill.beam = f.beam = near.beam = beam;
  near.casting = false;
  yield* buildHill(hill, near, colliders);
  yield;
  yield* buildWalls(f, near, colliders);
  buildGate(f, near, colliders);
  buildDoor(f, colliders);
  yield;
  yield* buildRuins(f, near, colliders);
  buildThings(f, near);
  yield;
  const { group, update } = assemble('Fort', CENTRE, { hill, body: f, near }, fortMaterial(),
    { detail: 260, far: 9000 });
  scene.add(group);
  return { group, colliders, update, surfaces: [{ height: fortHeight, reach: () => 0 }] };
}

export { buildFort, fortHeight };
