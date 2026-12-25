import { KIND, Masonry, look, wallCollider, roundCollider, assemble, outlineCollider, edgesOf, pt,
  lerp } from './heritage-shapes.js';
import { heritageMaterial } from './heritage-materials.js';

// Riffa Fort, the fort of Sheikh Salman bin Ahmed Al Fateh, on the edge of the cliff over the Hunanaiya valley: a square
// of sand-coloured plastered walls with two round towers and two square ones, three courts and one-storey rooms inside.
//
// The outlines of walls, towers and rooms come from the open map data (Overture: OpenStreetMap), the heights, the
// battlements and the gate in the side of the northern tower from one photograph taken from the east. The fronts towards
// the courts are judgement, after houses of the time.
const CENTRE = { x: -1262, z: 12884 };
const FLOOR = 0.235; // the courts, just over the kerb islands (0.22)
const ring = (...flat) => flat.reduce((out, v, i) => (i % 2 ? out : [...out, pt(v, flat[i + 1])]), []);

// The corners of the walls: east, south, west, north (the outer face)
const E = pt(-1227.6, 12893.1), S = pt(-1268.6, 12920.2), W = pt(-1295.4, 12876.6), N = pt(-1256.2, 12850.6);
const ROUND = [pt(-1227, 12894.3), pt(-1295.5, 12877)];
const NORTH_TOWER = ring(-1257.8, 12848.2, -1252.6, 12844.7, -1247, 12853.2, -1252.2, 12856.7);
const SOUTH_TOWER = ring(-1269.9, 12915.7, -1265.9, 12921.8, -1269.9, 12924.4, -1274.2, 12918.1);
// One-storey rooms round the courts, as mapped, and the range along the north-western wall
const ROOMS = [
  { y: 4.2, ring: ring(-1256.1, 12887.1, -1249, 12898.9, -1263.7, 12907.6, -1270.7, 12895.8) },
  { y: 4.4, ring: ring(-1246.8, 12876.3, -1234.5, 12894.5, -1244.1, 12900.9, -1256.4, 12882.7) },
  { y: 3.9, ring: ring(-1282.3, 12902.5, -1270.7, 12896.3, -1267.2, 12902.7, -1277.6, 12911.4) },
  { y: 4, ring: ring(-1289.8, 12874.3, -1263.6, 12856.8, -1260.8, 12861.1, -1287, 12878.6) }
];
const WALL = 5.1, THICK = 0.9;

const L = {
  wall: look(0xc3a177, KIND.plaster, { extra: 0.75, flood: 0.85 }),
  room: look(0xceb088, KIND.plaster, { extra: 0.6, flood: 0.45 }),
  roof: look(0xc4a985, KIND.earth, { extra: 0.6 }),
  floor: look(0xbba27b, KIND.earth, { extra: 0.35, flood: 0.1 }),
  door: look(0x5f4128, KIND.wood, { flood: 0.25 }),
  dark: look(0x3f3224, KIND.plaster, { shade: 0.3 }),
  inside: look(0xa88c66, KIND.plaster, { extra: 0.5, shade: 0.4, flood: 0.2 }),
  screen: look(0x6b5236, KIND.window, { extra: 0.7 }),
  pole: look(0x5a4430, KIND.wood, { flood: 0.2 })
};
const beam = ([, y]) => Math.max(0.15, Math.exp(-Math.max(0, y - 0.5) / 5.5));

/** Openings in a face `length` metres long: a row of doors, or whatever `o` describes, about `pitch` metres apart */
const spread = (length, pitch, o) => {
  const n = Math.max(1, Math.floor(length / pitch));
  return Array.from({ length: n }, (_, i) => ({ ...o, at: length * (i + 0.5) / n }));
};

/** The ends of the mangrove poles that carry a flat roof, along a wall below its parapet */
function poles(near, a, b, y) {
  const l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.floor(l / 0.7), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
  for (let i = 0; i < n; i++) {
    const m = (i + 0.5) * l / n, x = a.x + dx * m + dz * 0.16, z = a.z + dz * m - dx * 0.16;
    near.box(x, z, Math.atan2(dz, dx), 0.055, 0.17, y - 0.05, y + 0.06, L.pole, { bottom: true });
  }
}

/** Rooms under a flat roof behind a parapet, doors on every side */
function rooms(f, near, colliders, { ring: r, y }) {
  const door = { w: 1.25, sill: FLOOR, spring: 2.15, rise: 0.62, depth: 0.35, fill: L.door, eyes: 6, sides: L.inside };
  for (const { a, b, length } of edgesOf(r)) {
    f.facade(a, b, 0, y, length > 5 ? spread(length, 3.6, door) : [], L.room);
    poles(near, a, b, y - 0.85);
  }
  f.flat(r, y - 0.45, L.roof);
  const mid = r.reduce((m, p) => pt(m.x + p.x / r.length, m.z + p.z / r.length), pt(0, 0));
  const inner = r.map((p) => pt(lerp(p.x, mid.x, 0.05), lerp(p.z, mid.z, 0.05)));
  f.strip(r, inner, y, L.room);
  for (const { a, b } of edgesOf(inner)) f.wall(a, b, y - 0.45, y, L.room, { back: true });
  colliders.push(outlineCollider(r, 0, y));
}

/** A square tower: plain up to a course, slits high up, a flat top behind a low parapet */
function squareTower(f, r, top, gate = -1) {
  edgesOf(r).forEach(({ a, b, length }, i) => {
    if (gate >= 0 && i === gate + 1) { // this side stands on the fort's wall
      f.wall(a, b, WALL, top, L.wall);
      return;
    }
    const slits = [-1, 0, 1].map((k) => ({ at: length / 2 + k * Math.min(1.5, length * 0.24), w: 0.5, sill: top - 3,
      spring: top - 2, rise: 0, depth: 0.4, fill: L.dark, sides: L.inside }));
    const arch = { at: length - 1.9, w: 1.9, spring: 1.75, rise: 0.75, kind: 'pointed', depth: 0.5, sides: L.inside, steps: 10 };
    // The gate's room behind it
    if (gate >= 0) f.facade(a, b, 0, 3.3, i === gate ? [{ ...arch, depth: 0.02 }] : [], L.inside, { back: true, out: -0.5 });
    f.facade(a, b, 0, top, i === gate ? [arch, ...slits] : slits, L.wall);
    f.wall(a, b, top - 0.75, top - 0.6, L.wall, { out: 0.1 });
    f.wall(a, b, top - 0.2, top, L.wall, { out: 0.08 });
  });
  f.flat(r, top - 0.02, L.roof);
  if (gate >= 0) f.flat(r, 3.3, L.inside, { below: true });
}

function buildRiffa(scene) {
  const f = new Masonry(CENTRE), near = new Masonry(CENTRE), colliders = [];
  f.beam = near.beam = beam;
  near.casting = false;

  // The four walls: battlements like a row of humps, and a stretch near each square tower raised for a room with three windows
  const small = { w: 0.95, spring: 1.75, rise: 0.35, depth: 0.25, fill: L.door, eyes: 5, sides: L.inside };
  const raised = 6.7, high = [-1, 0, 1];
  for (const [a, b, from, to, doors] of [
    [E, S, 0.62, 0.8, [0.12, 0.66]], [S, W, 0.12, 0.3, []], [W, N, 0.66, 0.84, []],
      [N, E, 0.3, 0.48, []] // (rings run E, S, W, N)
  ]) {
    const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l,
      at = (d, depth = 0) => pt(a.x + dx * d - dz * depth, a.z + dz * d + dx * depth);
    const [u0, u1] = [l * from, l * to], passage = a === N ? 2.9 : 0;
    const openings = doors.map((t) => ({ ...small, at: t * l }));
    // The way in from the northern tower pierces the wall beside the corner
    if (passage) openings.push({ at: passage, w: 1.9, spring: 1.75, rise: 0.75, kind: 'pointed', depth: THICK,
      sides: L.inside, steps: 10 });
    f.facade(a, b, 0, WALL, openings, L.wall);
    f.facade(at(0, THICK), at(l, THICK), 0, WALL, passage ? [{ ...openings[openings.length - 1], depth: 0.05 }] : [],
      L.wall, { back: true });
    f.face3([at(0), at(l), at(l, THICK), at(0, THICK)].map((p) => [p.x, WALL, p.z]), [0, 1, 0], L.wall);
    f.facade(at(u0), at(u1), WALL, raised,
      high.map((k) => ({ at: (u1 - u0) / 2 + k * 1.25, w: 0.75, sill: 5.35, spring: 6.15, rise: 0, depth: 0.3,
        fill: L.screen, eyes: 4, sides: L.inside })), L.wall);
    f.wall(at(u0, 3.4), at(u1, 3.4), 3.5, raised, L.wall, { back: true });
    f.wall(at(u0, 3.4), at(u0), WALL, raised, L.wall);
    f.wall(at(u1), at(u1, 3.4), WALL, raised, L.wall);
    f.face3([at(u0), at(u1), at(u1, 3.4), at(u0, 3.4)].map((p) => [p.x, raised, p.z]), [0, 1, 0], L.roof);
    const humps = { pitch: 0.95, width: 0.84, height: 0.62, thick: 0.5, shape: 'round' };
    f.merlons(at(0), at(u0), WALL, humps, L.wall);
    f.merlons(at(u1), at(l), WALL, humps, L.wall);
    const d0 = passage - 0.95, d1 = passage + 0.95;
    for (const [p, q] of passage ? [[0, d0], [d1, l]] : [[0, l]]) colliders.push(wallCollider(at(p), at(q), THICK, 0,
      WALL + 0.6));
    if (passage) colliders.push(wallCollider(at(d0), at(d1), THICK, 2.6, WALL + 0.6));
  }

  // The gate is an arch in the south-eastern face of the northern tower; inside, the way turns through the wall
  const [t0, t1, t2, t3] = NORTH_TOWER;
  squareTower(f, NORTH_TOWER, 9.4, 2);
  const step = (p, q, d) => {
    const l = Math.hypot(q.x - p.x, q.z - p.z);
    return pt(p.x + (q.x - p.x) * d / l, p.z + (q.z - p.z) * d / l);
  };
  // (the tower is hollow round the passage: its other walls stop the player)
  for (const [p, q] of [[t0, t1], [t1, t2], [t2, step(t2, t3, 3.35)], [step(t3, t2, 0.95),
    t3]]) colliders.push(wallCollider(p, q, 0.5, 0, 9.4));
  colliders.push(outlineCollider(NORTH_TOWER, 2.6, 9.4));
  squareTower(f, SOUTH_TOWER, 9.2);
  colliders.push(outlineCollider(SOUTH_TOWER, 0, 9.2));

  // The round towers, leaning in, with slits under a crown of points
  for (const { x, z } of ROUND) {
    f.lathe(x, z, [[3.35, 0], [3.2, 2.6], [3.02, 5.6], [2.95, 8.5]], 28, L.wall, { ribs: 21 });
    f.flat(Array.from({ length: 28 }, (_, i) => pt(x + Math.cos(i / 28 * Math.PI * 2) * 2.95,
      z + Math.sin(i / 28 * Math.PI * 2) * 2.95)), 8.45, L.roof);
    f.merlonRing(x, z, 2.95, 8.45, { width: 0.66, height: 0.62, thick: 0.35, shape: 'step' }, L.wall, 26);
    for (let k = 0; k < 8; k++) {
      const a = (k + 0.5) / 8 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a),
        p = (d) => pt(x + c * 3.06 - s * d, z + s * 3.06 + c * d);
      f.wall(p(0.13), p(-0.13), 5.2, 6.4, L.dark);
    }
    colliders.push(roundCollider(x, z, 3.2, 0, 9));
  }

  for (const block of ROOMS) rooms(f, near, colliders, block);
  // Walls with doorways part the three courts
  for (const [a, b, doors] of [[pt(-1270.7, 12895.8), pt(-1283.4, 12895.5), [0.5]],
    [pt(-1256.1, 12887.1), pt(-1271.6, 12868.4), [0.3, 0.75]]]) {
    const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l, thick = 0.5,
      back = [pt(a.x - dz * thick, a.z + dx * thick), pt(b.x - dz * thick, b.z + dx * thick)];
    const ways = doors.map((t) => ({ at: t * l, w: 1.7, spring: 2, rise: 0.75, kind: 'pointed', depth: thick,
      sides: L.room, steps: 8 }));
    f.facade(a, b, 0, 3.3, ways, L.room);
    f.facade(...back, 0, 3.3, ways.map((w) => ({ ...w, depth: 0.02 })), L.room, { back: true });
    f.face3([a, b, back[1], back[0]].map((p) => [p.x, 3.3, p.z]), [0, 1, 0], L.room);
    const ends = [0, ...ways.flatMap((w) => [w.at - 0.85, w.at + 0.85]), l], at = (d) => pt(a.x + dx * d, a.z + dz * d);
    for (let i = 0; i < ends.length; i += 2) colliders.push(wallCollider(at(ends[i]), at(ends[i + 1]), thick, 0, 3.3));
  }
  f.casting = false;
  f.flat([N, E, S, W], FLOOR, L.floor);
  f.casting = true;
  f.flat(NORTH_TOWER, FLOOR + 0.005, L.floor);

  const { group, update } = assemble('Riffa', CENTRE, { body: f, near }, heritageMaterial(), { detail: 220, far: 6000 });
  scene.add(group);
  return { group, colliders, update };
}

export { buildRiffa };
