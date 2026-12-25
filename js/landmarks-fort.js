import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, wallCollider, assemble, outlineCollider, edgesOf, lerp, pt } from './heritage-shapes.js';
import { heritageMaterial } from './heritage-materials.js';
import { offsetOutline, splitByGrid } from './polygon.js';
import { FORT, FLOOR, BRIDGE, WALL, PATH, ringOf, hillAt, fortHeight } from './fort-map.js';
import { prand } from './random.js';

// Qal'at al-Bahrain, the Bahrain Fort: the hill, the dry moat with its bridge, the outer walls with their Portuguese
// bastions, the older walls and round towers inside, the ruins in the courts and the excavations beside the moat. The
// plan and the ground's height are in js/fort-map.js. How high the walls stand, their colour and the broken edge of the
// inner wall come from one photograph taken from the excavations; how the ruins look inside is judgement.

const CENTRE = { x: -5530, z: 80 };
const HILL_CELL = FORT.hill.cell;

const L = {
  stone: look(0xb99b73, KIND.stone, { extra: 0.5, flood: 0.85 }),
  outer: look(0xb5966c, KIND.stone, { extra: 0.6, flood: 0.95 }),
  coping: look(0xc3a67d, KIND.plaster, { extra: 0.5, flood: 0.5 }),
  ruin: look(0xbfa27a, KIND.stone, { extra: 0.9, flood: 0.35 }),
  crumbled: look(0xb89d77, KIND.plaster, { extra: 1, flood: 0.2 }),
  render: look(0xcbb189, KIND.plaster, { extra: 0.9, flood: 0.4 }),
  bank: look(0xb0926a, KIND.stone, { extra: 1, flood: 0.25 }),
  earth: look(0xc7ad86, KIND.earth),
  floor: look(0xc3a981, KIND.earth, { extra: 0.45, flood: 0.18 }),
  path: look(0xd4c3a3, KIND.earth, { extra: 1 }),
  tread: look(0xc0a47b, KIND.stone, { extra: 0.4, flood: 0.3 }),
  shadow: look(0xa88f69, KIND.plaster, { extra: 0.6, shade: 0.4, flood: 0.25 }),
  dark: look(0x4a3c2b, KIND.plaster, { shade: 0.35 }),
  iron: look(0x3a3632, KIND.plaster, { flood: 0.1 }),
  rope: look(0xd9ccb0, KIND.plaster, { flood: 0.1 }),
  wood: look(0x6e4c2e, KIND.wood, { flood: 0.3 }),
  post: look(0xd8cfbd, KIND.plaster, { extra: 0.3, flood: 0.06 }),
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
 * Walls along a ring: outer face from `foot` up to each edge's top (0: a gap), its foot `lean` farther out for every
 * metre of height; inner face from `inside` up. The wall is `thick` metres deep.
 */
function rampart(f, colliders, ring, tops, thick, foot, inside, { lean = 0.05, s = L.stone, guard = 0 } = {}) {
  const n = ring.length, height = 8, outer = offsetOutline(ring, lean * height / 2 + 0.1), inner = offsetOutline(ring, -thick);
  let from = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, top = tops[i], a = ring[i], b = ring[j], l = Math.hypot(b.x - a.x, b.z - a.z), start = from;
    from += l;
    if (!top) continue;
    const nx = (b.z - a.z) / l, nz = (a.x - b.x) / l;
    f.face3([[outer[i].x, foot, outer[i].z], [outer[j].x, foot, outer[j].z], [b.x, top, b.z], [a.x, top, a.z]], [nx, lean, nz], s,
      [[start, foot], [from, foot], [from, top], [start, top]]);
    const low = typeof inside === 'function' ? inside((a.x + b.x) / 2 - nx * (thick + 0.8),
      (a.z + b.z) / 2 - nz * (thick + 0.8)) : inside;
    f.wall(inner[i], inner[j], low, top, s, { back: true, from: start });
    f.face3([[a.x, top, a.z], [b.x, top, b.z], [inner[j].x, top, inner[j].z], [inner[i].x, top, inner[i].z]], [0, 1, 0], L.coping,
      [[start, 0], [from, 0], [from, thick], [start, thick]]);
    // The step down to a lower neighbour
    for (const [k, p, q, sign] of [[(i + n - 1) % n, a, inner[i], -1], [j, b, inner[j], 1]]) {
      const below = tops[k] || low;
      if (below < top - 0.02) f.face3([[p.x, below, p.z], [q.x, below, q.z], [q.x, top, q.z], [p.x, top, p.z]],
        [-nz * sign, 0, nx * sign], s, [[0, below], [thick, below], [thick, top], [0, top]]);
    }
    colliders.push(wallCollider(a, b, thick, foot - 1, top + guard));
    // Where the wall turns towards its inside, the two stretches leave a wedge open
    const c = ring[(j + 1) % n], lc = Math.hypot(c.x - b.x, c.z - b.z);
    if (tops[j] && (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x) < 0) {
      const wedge = [b, pt(b.x - nx * thick, b.z - nz * thick), inner[j],
        pt(b.x - (c.z - b.z) / lc * thick, b.z + (c.x - b.x) / lc * thick)];
      colliders.push(outlineCollider(wedge, foot - 1, Math.min(top, tops[j]) + guard));
    }
  }
  return inner;
}

/** What is left of a wall `thick` metres deep along a line: its top crumbled, by up to `broken` of its height */
function ruin(f, colliders, line, height, y, thick, s, broken = 0.45) {
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 0.3) continue;
    const dx = (b.x - a.x) / l, dz = (b.z - a.z) / l, n = Math.max(1, Math.round(l / 1.3)), end = thick * 0.45;
    // Its two sides and its top at each step along it
    const at = Array.from({ length: n + 1 }, (_, k) => {
      const m = k === 0 ? -end : k === n ? l + end : (k + (prand(a.x + k, a.z, 1) - 0.5) * 0.5) * l / n, x = a.x + dx * m,
        z = a.z + dz * m;
      const half = thick / 2 * (0.9 + 0.2 * prand(x, z, 2)), chunk = Math.round(prand(x, z, 3) * 4) / 4;
      const h = y + height * (1 - broken * (0.7 * chunk + 0.3 * prand(Math.round(x / 4), Math.round(z / 4), 4)));
      return { m, h, sides: [1, -1].map((side) => pt(x + dz * half * side, z - dx * half * side)) };
    });
    at.forEach((p, k) => {
      const q = at[k + 1], [r, t] = p.sides;
      if (k === 0 || k === n) f.face3([[r.x, y - 0.2, r.z], [t.x, y - 0.2, t.z], [t.x, p.h, t.z], [r.x, p.h, r.z]],
        [k ? dx : -dx, 0, k ? dz : -dz], s, [[0, y], [thick, y], [thick, p.h], [0, p.h]]);
      if (!q) return;
      f.wall(p.sides[0], q.sides[0], y - 0.2, [p.h, q.h], s, { from: p.m });
      f.wall(p.sides[1], q.sides[1], y - 0.2, [p.h, q.h], s, { back: true, from: p.m });
      f.face3([[r.x, p.h, r.z], [q.sides[0].x, q.h, q.sides[0].z], [q.sides[1].x, q.h, q.sides[1].z], [t.x, p.h, t.z]],
        [0, 1, 0], L.crumbled, [[p.m, 0], [q.m, 0], [q.m, thick], [p.m, thick]]);
    });
    colliders.push(wallCollider(at[0].sides[0], at[n].sides[0], thick, y - 1, y + height));
  }
}

/** Posts with a rope between them along a line; people are kept out of the strip `deep` metres behind it too */
function fence(near, colliders, line, { gap = null, spacing = 3.4, deep = 0.15 } = {}) {
  const post = (p) => near.box(p.x, p.z, 0.4, 0.09, 0.09, p.y - 0.1, p.y + 0.95, L.post);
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
        for (const back of [false, true]) near.wall(u, v, [y0 - 0.05, y1 - 0.05], [y0, y1], L.rope, { back });
      }
      colliders.push(wallCollider(p, q, deep, 0, Math.max(p.y, q.y) + 1.4));
    }
  }
}

function buildHill(f, near, colliders) {
  const moat = ringOf(FORT.moat), pit = ringOf(FORT.pit), site = ringOf(FORT.site);
  drape(f, site, L.earth, { holes: [moat, pit] });
  // The walks over the hill
  for (const flat of FORT.paths) {
    const line = ringOf(flat), left = offsetOutline(line, PATH, false), right = offsetOutline(line, -PATH, false);
    for (let i = 0; i + 1 < line.length; i++) drape(f, [left[i], left[i + 1], right[i + 1], right[i]], L.path, { lift: 0.06 });
  }
  // The sides of what was dug: the moat's far bank and the trench of the excavations
  for (const [ring, y, lean] of [[moat, FLOOR.moat, 0.22], [pit, FLOOR.pit, 0.35]]) {
    const foot = offsetOutline(ring, -1.2);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length, points = onHill(ring[i], ring[j]),
        l = Math.hypot(ring[j].x - ring[i].x, ring[j].z - ring[i].z);
      const n = [(ring[i].z - ring[j].z) / l, lean, (ring[j].x - ring[i].x) / l]; // towards the middle
      for (let k = 0; k + 1 < points.length; k++) {
        const [p, q] = [points[k], points[k + 1]], low = (o) => [lerp(foot[i].x, foot[j].x, o.t), y,
          lerp(foot[i].z, foot[j].z, o.t)];
        const [yp, yq] = [hillAt(p.x, p.z), hillAt(q.x, q.z)];
        f.face3([low(p), low(q), [q.x, yq, q.z], [p.x, yp, p.z]], n, L.bank,
          [[p.t * l, y], [q.t * l, y], [q.t * l, yq], [p.t * l, yp]]);
      }
    }
    f.casting = false;
    f.flat(foot, y, L.floor, { holes: ring === moat ? [offsetOutline(ringOf(FORT.outline), 0.2)] : [] });
    f.casting = true;
  }
  const bridge = [BRIDGE.to[0], BRIDGE.to[1] - 0.4, 2.1], rim = offsetOutline(moat, 1);
  fence(near, colliders, [...rim, rim[0]], { gap: bridge, deep: 1 });
  const edge = offsetOutline(pit, 0.8);
  fence(near, colliders, [...edge, edge[0]], { deep: 0.8 });
}

function buildWalls(f, near, colliders) {
  const outline = ringOf(FORT.outline), tops = FORT.outlineTops, height = (x, z) => (fortHeight(x, z) ?? FLOOR.walk) - 0.05;
  rampart(f, colliders, outline, tops, WALL.outer, FLOOR.moat, height, { lean: 0.07, s: L.outer, guard: 0.95 });
  rampart(f, colliders, ringOf(FORT.inner), FORT.innerTops, WALL.inner, FLOOR.low - 0.1, FLOOR.yard - 0.1, { lean: 0.03 });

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

function buildRuins(f, near, colliders) {
  const { yard, low, pit } = FORT.ruins;
  for (const [h, ...line] of yard) ruin(f, colliders, ringOf(line), h, FLOOR.yard, 0.75, h > 2.7 ? L.render : L.ruin,
    h > 2.7 ? 0.2 : 0.45);
  for (const [h, ...line] of low) ruin(f, colliders, ringOf(line), h, FLOOR.low, 0.8, L.ruin, 0.4);
  for (const [h, ...line] of pit) ruin(f, colliders, ringOf(line), h, FLOOR.pit, 0.65, L.ruin, 0.6);
  // The rooms along the northern wall that were built up again: pointed arches under a flat roof
  const { ring, height } = FORT.range, [nw, ne, se, sw] = ringOf(ring), top = FLOOR.yard + height,
    l = Math.hypot(se.x - sw.x, se.z - sw.z);
  const bay = l / 6, arch = { w: bay * 0.62, sill: FLOOR.yard, spring: FLOOR.yard + 2, rise: 1.1, kind: 'pointed',
    depth: 0.7, sides: L.render, steps: 10 };
  f.facade(se, sw, FLOOR.yard, top, Array.from({ length: 6 }, (_, k) => ({ ...arch, at: bay * (k + 0.5) })), L.render);
  f.wall(ne, se, FLOOR.yard, top, L.render);
  f.wall(sw, nw, FLOOR.yard, top, L.render);
  f.flat([nw, ne, se, sw], top, L.floor);
  f.flat([nw, ne, se, sw], top - 0.5, L.shadow, { below: true });
  f.flat([nw, ne, se, sw], FLOOR.yard + 0.03, L.shadow);
  f.wall(nw, ne, FLOOR.yard, top - 0.4, L.shadow, { back: true, out: -0.4 });
  colliders.push(outlineCollider([nw, ne, se, sw], FLOOR.yard - 1, top));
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
  const [x, z] = FORT.turret, y = 16.7;
  f.lathe(x, z, [[1.05, y], [1.05, y + 2.9], [1.16, y + 3], [1.16, y + 3.2], [1.02, y + 3.2], [0.92, y + 3.7],
    [0.62, y + 4.15], [0, y + 4.35]], 14, L.render);
  for (let k = 0; k < 5; k++) {
    const a = k / 5 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), p = (d) => pt(x + c * 1.07 - s * d, z + s * 1.07 + c * d);
    f.wall(p(0.14), p(-0.14), y + 1.5, y + 2.3, L.dark);
  }
  // The flag: five white points on red
  const [fx, fz] = FORT.flag, foot = FLOOR.yard, top = foot + 15, wide = 4.4, high = 2.6;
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
    quad(1, 0, v0, v1, L.white, 1.75);
    for (const d of [1, -1]) {
      f.face3([wave(1, v0), wave(1.75, v0), wave(1.75, m)], n.map((c) => c * d), L.red);
      f.face3([wave(1, v1), wave(1.75, v1), wave(1.75, m)], n.map((c) => c * d), L.red);
    }
  }
  for (let u = 1.75; u < wide; u += 0.66) quad(u, Math.min(wide, u + 0.66), 0, 1, L.red);

  // Iron posts and two rails on the outer walls where one walks along them
  const outline = ringOf(FORT.outline), line = offsetOutline(outline, -0.35);
  edgesOf(line).forEach(({ a, b, length, dx, dz }, i) => {
    const top = FORT.outlineTops[i];
    if (!top) return;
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

/** The fort on its hill: { group, colliders, update(elapsed, camera) }; its ground is fortHeight() in js/fort-map.js */
function buildFort(scene) {
  const hill = new Masonry(CENTRE), f = new Masonry(CENTRE), near = new Masonry(CENTRE), colliders = [];
  hill.beam = f.beam = near.beam = beam;
  near.casting = false;
  buildHill(hill, near, colliders);
  buildWalls(f, near, colliders);
  buildGate(f, near, colliders);
  buildRuins(f, near, colliders);
  buildThings(f, near);
  const { group, update } = assemble('Fort', CENTRE, { hill, body: f, near }, heritageMaterial(), { detail: 260, far: 9000 });
  scene.add(group);
  return { group, colliders, update, surfaces: [{ height: fortHeight, reach: () => 0 }] };
}

export { buildFort, fortHeight };
