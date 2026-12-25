import { KIND, Masonry, look, wallCollider, roundCollider, assemble, outlineCollider, edgesOf, pt,
  lerp } from './heritage-shapes.js';
import { heritageMaterial } from './heritage-materials.js';

// Two landmarks of Muharraq on their mapped outlines (Overture: OpenStreetMap): Arad Fort, square, with a round tower at
// each corner and a dry trench round it, and the house of Sheikh Isa bin Ali in the old town, round four courts under
// its wind tower. No photograph was at hand for either: heights, gate and fronts are judgement, after descriptions.
const FLOOR = 0.235; // just over the kerb islands (0.22)

const L = {
  coral: look(0xc4a57b, KIND.plaster, { extra: 0.85, flood: 0.85 }),
  room: look(0xcdb088, KIND.plaster, { extra: 0.6, flood: 0.45 }),
  gypsum: look(0xe0d3b8, KIND.plaster, { extra: 0.4, flood: 0.55 }),
  relief: look(0xd0c1a3, KIND.plaster, { extra: 0.4, flood: 0.4, shade: 0.85 }),
  inside: look(0xa88c66, KIND.plaster, { extra: 0.5, shade: 0.4, flood: 0.2 }),
  hollow: look(0x6d5d47, KIND.plaster, { shade: 0.35, flood: 0.3 }),
  roof: look(0xc9b594, KIND.earth, { extra: 0.7 }),
  floor: look(0xc3ab84, KIND.earth, { extra: 0.5, flood: 0.1 }),
  trench: look(0xa58c66, KIND.earth, { extra: 0.2, flood: 0.2 }),
  door: look(0x65452a, KIND.wood, { flood: 0.3 }),
  dark: look(0x3f3224, KIND.plaster, { shade: 0.3 }),
  fret: look(0xe6dcc4, KIND.fret, { extra: 0.85, flood: 0.4 }),
  screen: look(0x6b5236, KIND.window, { extra: 0.8 }),
  pole: look(0x5a4430, KIND.wood, { flood: 0.2 }),
  lamp: look(0xffd9a0, KIND.lamp, { extra: 0.7 })
};
const beam = ([, y]) => Math.max(0.15, Math.exp(-Math.max(0, y - 0.5) / 6));
const mix2 = (p, q, t) => pt(lerp(p.x, q.x, t), lerp(p.z, q.z, t));

/** A wall with two faces between a and b (its outer face), and the ways through it: [{ at, w, spring, rise }] */
function wallWith(f, colliders, a, b, top, thick, ways, s, { sides = L.inside, more = [], y0 = 0 } = {}) {
  const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l,
    at = (d, depth = 0) => pt(a.x + dx * d - dz * depth, a.z + dz * d + dx * depth);
  const through = ways.map((w) => ({ kind: 'pointed', steps: 10, depth: thick, sides, ...w }));
  f.facade(a, b, y0, top, [...through, ...more], s);
  f.facade(at(0, thick), at(l, thick), y0, top, through.map((w) => ({ ...w, depth: 0.02 })), s, { back: true });
  f.face3([at(0), at(l), at(l, thick), at(0, thick)].map((p) => [p.x, top, p.z]), [0, 1, 0], s);
  const ends = [0, ...through.flatMap((w) => [w.at - w.w / 2, w.at + w.w / 2]), l];
  for (let i = 0; i < ends.length; i += 2) colliders.push(wallCollider(at(ends[i]), at(ends[i + 1]), thick, 0, top + 0.5));
  for (const w of through) colliders.push(wallCollider(at(w.at - w.w / 2), at(w.at + w.w / 2), thick, w.spring + w.rise,
    top + 0.5));
  return at;
}

/** The ends of the mangrove poles that carry a flat roof, along a wall below its parapet */
function poles(near, a, b, y, pitch = 0.7, reach = 0.17) {
  const l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.floor(l / pitch), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
  for (let i = 0; i < n; i++) {
    const m = (i + 0.5) * l / n;
    near.box(a.x + dx * m + dz * reach, a.z + dz * m - dx * reach, Math.atan2(dz, dx), 0.05, reach, y - 0.05, y + 0.05,
      L.pole, { bottom: true });
  }
}

/** Rooms under a flat roof behind a parapet; openings(i, length): what is in each side of the ring, null: no wall there */
function rooms(f, near, colliders, ring, top, openings, s = L.room, y0 = 0) {
  edgesOf(ring).forEach(({ a, b, length }, i) => {
    const o = openings(i, length);
    if (!o) return;
    f.facade(a, b, y0, top, o, s);
    poles(near, a, b, top - 0.95);
  });
  f.flat(ring, top - 0.5, L.roof);
  const mid = ring.reduce((m, p) => pt(m.x + p.x / ring.length, m.z + p.z / ring.length), pt(0, 0));
  const inner = ring.map((p) => {
    const d = Math.hypot(p.x - mid.x, p.z - mid.z);
    return mix2(p, mid, 0.4 / d);
  });
  f.strip(ring, inner, top, s);
  for (const { a, b } of edgesOf(inner)) f.wall(a, b, top - 0.5, top, s, { back: true });
  colliders.push(outlineCollider(ring, y0, top));
}
const spread = (length, pitch, o) => {
  const n = Math.max(1, Math.floor(length / pitch));
  return Array.from({ length: n }, (_, i) => ({ ...o, at: length * (i + 0.5) / n }));
};

// ---------------------------------------------------------------------------------------------------------------------
// Arad Fort
// ---------------------------------------------------------------------------------------------------------------------
const ARAD = { x: 5156, z: -2049 };
// The middles of the towers, north-west first, and the walls between them
const TOWERS = [pt(5124.5, -2067.7), pt(5170.8, -2083.4), pt(5189.1, -2033.7), pt(5139.6, -2015.6)];

function buildArad(scene) {
  const f = new Masonry(ARAD), near = new Masonry(ARAD), colliders = [];
  f.beam = near.beam = beam;
  near.casting = false;
  const TOP = 5.4, points = { pitch: 1.05, width: 0.72, height: 0.75, thick: 0.4, shape: 'point' };

  edgesOf(TOWERS).forEach(({ a, b, length, dx, dz, nx, nz }, i) => {
    const south = i === 2, out = 0.45, p = pt(a.x + nx * out, a.z + nz * out), q = pt(b.x + nx * out, b.z + nz * out),
      gate = { at: length / 2, w: 2.2, spring: 2, rise: 0.95 };
    const slits = [0.16, 0.3, 0.7, 0.84].map((t) => ({ at: t * length, w: 0.24, sill: 3.2, spring: 4.2, rise: 0,
      depth: 0.5, fill: L.dark, sides: L.inside }));
    wallWith(f, colliders, p, q, TOP, 1, south ? [gate] : [], L.coral, { more: slits });
    f.merlons(p, q, TOP, points, L.coral);
    // The hooded openings near the corners, from which the foot of the wall was covered: wedges that stand out like noses
    for (const t of [0.09, 0.13, 0.87, 0.91]) {
      const m = pt(p.x + dx * length * t, p.z + dz * length * t), w = 0.34, d = 0.5;
      const at = (u, v, y) => [m.x + dx * u + nx * v, y, m.z + dz * u + nz * v];
      for (const s of [1, -1]) f.face3([at(s * w, 0, 4.1), at(0, d, 4.35), at(0, d * 0.7, 5.2), at(s * w, 0, 5.4)],
        [dx * s + nx * 0.7, 0, dz * s + nz * 0.7], L.coral);
      f.face3([at(-w, 0, 4.1), at(w, 0, 4.1), at(0, d, 4.35)], [0, -1, 0], L.dark);
    }
    // The outer wall, low, beyond the trench
    const far = 3.7, low = 1.15, corner = (c, s) => pt(c.x + nx * far + dx * far * s, c.z + nz * far + dz * far * s);
    const [u, v] = [corner(a, -1), corner(b, 1)], l = Math.hypot(v.x - u.x, v.z - u.z);
    const parts = south ? [[0, l / 2 - 1.9], [l / 2 + 1.9, l]] : [[0, l]];
    for (const [d0, d1] of parts) {
      const [r, t] = [pt(u.x + dx * d0, u.z + dz * d0), pt(u.x + dx * d1, u.z + dz * d1)];
      wallWith(f, colliders, r, t, low, 0.7, [], L.coral);
      f.face3([[r.x, 0, r.z], [r.x - nx * 0.7, 0, r.z - nz * 0.7], [r.x - nx * 0.7, low, r.z - nz * 0.7], [r.x, low, r.z]],
        [-dx, 0, -dz], L.coral);
      f.face3([[t.x, 0, t.z], [t.x - nx * 0.7, 0, t.z - nz * 0.7], [t.x - nx * 0.7, low, t.z - nz * 0.7], [t.x, low, t.z]],
        [dx, 0, dz], L.coral);
    }
    if (!south) return;
    // The causeway to the gate, the frame round it and its open leaves
    const m = pt((p.x + q.x) / 2, (p.z + q.z) / 2), turn = Math.atan2(dz, dx);
    f.box(m.x + nx * 1.8, m.z + nz * 1.8, turn, 1.7, 1.8, 0, FLOOR + 0.03, L.floor);
    for (const s of [1, -1]) {
      f.box(m.x + dx * 1.65 * s + nx * 0.12, m.z + dz * 1.65 * s + nz * 0.12, turn, 0.3, 0.16, 0, 4.1, L.gypsum);
      f.box(m.x + dx * 1.02 * s - nx * 1.6, m.z + dz * 1.02 * s - nz * 1.6, turn + Math.PI / 2, 0.55, 0.05, 0.1, 2.6, L.door);
    }
    f.box(m.x + nx * 0.12, m.z + nz * 0.12, turn, 1.95, 0.2, 3.7, 4.2, L.gypsum);
    for (const s of [1, -1]) near.box(m.x + dx * 1.65 * s + nx * 0.34, m.z + dz * 1.65 * s + nz * 0.34, turn, 0.1, 0.07,
      2.4, 2.75, L.lamp);
  });

  for (const { x, z } of TOWERS) {
    f.lathe(x, z, [[2.85, 0], [2.65, 2.6], [2.45, 5.2], [2.5, 5.35], [2.5, 7.3]], 24, L.coral, { ribs: 17 });
    f.flat(Array.from({ length: 24 }, (_, i) => pt(x + Math.cos(i / 24 * Math.PI * 2) * 2.5,
      z + Math.sin(i / 24 * Math.PI * 2) * 2.5)), 7.25, L.roof);
    f.merlonRing(x, z, 2.5, 7.25, points, L.coral, 18);
    for (let k = 0; k < 7; k++) {
      const a = k / 7 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), p = (d) => pt(x + c * 2.53 - s * d, z + s * 2.53 + c * d);
      f.wall(p(0.11), p(-0.11), 5.7, 6.7, L.dark);
    }
    colliders.push(roundCollider(x, z, 2.75, 0, 8));
  }

  // The floor of trench and court
  const inside = (d) => {
    const n = TOWERS.length;
    return TOWERS.map((p, i) => {
      const a = TOWERS[(i + n - 1) % n], b = TOWERS[(i + 1) % n], la = Math.hypot(a.x - p.x, a.z - p.z),
        lb = Math.hypot(b.x - p.x, b.z - p.z);
      return pt(p.x + ((a.x - p.x) / la + (b.x - p.x) / lb) * d, p.z + ((a.z - p.z) / la + (b.z - p.z) / lb) * d);
    });
  };
  f.casting = false;
  f.flat(inside(-3.4), FLOOR - 0.005, L.trench);
  f.flat(inside(0.2), FLOOR, L.floor);
  f.casting = true;
  // Rooms along the northern and the western wall, a well and the footings of older rooms in the court
  const [nw, ne, , sw] = inside(0.6), [, ne2, se2, sw2] = inside(5.4), door = { w: 1.15, sill: FLOOR, spring: 2,
    rise: 0.55, depth: 0.35, fill: L.door, eyes: 6, sides: L.inside };
  const nwIn = inside(5.4)[0];
  rooms(f, near, colliders, [mix2(nw, ne, 0.12), mix2(nw, ne, 0.88), mix2(nwIn, ne2, 0.88), mix2(nwIn, ne2, 0.05)], 3.6,
    (i, l) => (i === 2 ? spread(l, 3.8, door) : []));
  rooms(f, near, colliders, [mix2(nwIn, sw2, 0.3), mix2(nwIn, sw2, 0.75), mix2(nw, sw, 0.75), mix2(nw, sw, 0.3)], 3.4,
    (i, l) => (i === 0 ? spread(l, 3.8, door) : []));
  const court = (s, t) => mix2(mix2(nwIn, ne2, s), mix2(sw2, se2, s), t);
  for (const [p, q] of [[[0.45, 0.3], [0.8, 0.3]], [[0.45, 0.3], [0.45, 0.55]], [[0.8, 0.3], [0.8, 0.55]],
    [[0.62, 0.3], [0.62, 0.55]], [[0.45, 0.55], [0.74, 0.55]]]) {
    const a = court(...p), b = court(...q), l = Math.hypot(b.x - a.x, b.z - a.z);
    f.box((a.x + b.x) / 2, (a.z + b.z) / 2, Math.atan2(b.z - a.z, b.x - a.x), l / 2 + 0.25, 0.28, 0, 0.62, L.coral);
  }
  const well = court(0.25, 0.7);
  f.lathe(well.x, well.z, [[0.95, 0.1], [0.95, 0.95], [0.65, 0.95], [0.65, 0.3], [0, 0.3]], 14, L.coral, { hard: true });
  colliders.push(roundCollider(well.x, well.z, 0.95, 0, 0.95, 8));

  const { group, update } = assemble('Arad', ARAD, { body: f, near }, heritageMaterial(), { detail: 220, far: 6000 });
  scene.add(group);
  return { group, colliders, update };
}

// ---------------------------------------------------------------------------------------------------------------------
// The house of Sheikh Isa bin Ali
// ---------------------------------------------------------------------------------------------------------------------
// Its frame: u along the street in the south, 0 .. 68 eastwards, v into the house, 0 .. 26 (the plot narrows to the east)
const HOUSE = { x: 3694.8, z: -2177.3, ux: 0.9657, uz: -0.2598 };
const Q = (u, v) => {
  const k = v / 26, deep = (28.3 - 5.6 * u / 68) * k, slant = (0.031 * (68 - u) - 0.031 * u) * k; // the short sides lean in
  return pt(HOUSE.x + (u + slant) * HOUSE.ux + deep * HOUSE.uz, HOUSE.z + (u + slant) * HOUSE.uz - deep * HOUSE.ux);
};
const HOME = Q(34, 13);
const plot = (u0, u1, v0, v1) => [Q(u0, v1), Q(u1, v1), Q(u1, v0), Q(u0, v0)]; // its edges look north, east, south, west

function buildIsaHouse(scene) {
  const f = new Masonry(HOME), near = new Masonry(HOME), colliders = [];
  f.beam = near.beam = beam;
  near.casting = false;
  const LOW = 5.2, HIGH = 9.4;

  // The street's front: plain, with tall blind niches, small screens high up and carved gypsum over the doors
  const street = (l) => spread(l, 3.4, null).flatMap(({ at }, k) => [
    { at, w: 1.7, sill: 0.9, spring: 3.4, rise: 0.75, kind: 'pointed', depth: 0.16, fill: L.relief, eyes: 2,
      sides: L.gypsum, steps: 8 },
    ...(k % 2 ? [] : [{ at: at + l / spread(l, 3.4, null).length / 2, w: 0.55, sill: 3.55, spring: 4.15, rise: 0,
      depth: 0.25, fill: L.screen, eyes: 5, sides: L.inside }])
  ]).filter((o) => o.at < l - 1);
  // A front on a court: carved doors under fan-shaped gypsum screens, and screens between them
  const court = (l) => (l < 2.4 ? [] : spread(l, 3.3, null).flatMap(({ at }) => [
    { at, w: 1.35, sill: FLOOR, spring: 2.35, rise: 0, depth: 0.32, fill: L.door, eyes: 7, sides: L.inside },
    { at, w: 1.35, sill: 2.55, spring: 2.62, rise: 0.66, depth: 0.22, fill: L.fret, eyes: 4, sides: L.gypsum, steps: 8 }
  ]));
  const sides = (spec) => (i, l) => ({ street, court, plain: () => [], none: () => null }[spec[i]](l));

  // The rooms round the courts; sides: north, east, south, west
  const way = [26.2, 28.8]; // the way in from the street
  rooms(f, near, colliders, plot(0, way[0], 0, 5.5), LOW, sides(['court', 'plain', 'street', 'street']), L.gypsum);
  rooms(f, near, colliders, plot(way[1], 68, 0, 5.5), LOW, sides(['court', 'street', 'street', 'plain']), L.gypsum);
  rooms(f, near, colliders, plot(0, 17, 20.5, 26), LOW, sides(['street', 'none', 'court', 'street']), L.gypsum);
  rooms(f, near, colliders, plot(17, 40, 20.5, 26), HIGH, sides(['street', 'plain', 'court', 'plain']), L.gypsum);
  rooms(f, near, colliders, plot(40, 68, 20.5, 26), LOW, sides(['street', 'street', 'court', 'none']), L.gypsum);
  rooms(f, near, colliders, plot(0, 5, 5.5, 20.5), LOW, sides(['none', 'court', 'none', 'street']), L.gypsum);
  rooms(f, near, colliders, plot(17, 21.5, 5.5, 20.5), LOW, sides(['none', 'court', 'none', 'court']), L.gypsum);
  rooms(f, near, colliders, plot(35, 40, 5.5, 20.5), HIGH, sides(['none', 'court', 'plain', 'court']), L.gypsum);
  rooms(f, near, colliders, plot(52, 56.5, 5.5, 20.5), LOW, sides(['none', 'court', 'none', 'court']), L.gypsum);
  rooms(f, near, colliders, plot(63.5, 68, 5.5, 20.5), LOW, sides(['none', 'street', 'none', 'court']), L.gypsum);
  // Windows with gypsum screens in the upper storey, over a course that marks its floor
  for (const [a, b] of [[Q(40, 20.5), Q(17, 20.5)], [Q(35, 5.5), Q(35, 20.5)], [Q(40, 20.5), Q(40, 5.5)],
    [Q(17, 26), Q(40, 26)]]) {
    const l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.floor(l / 2.3)), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
    f.wall(a, b, 5.1, 5.35, L.relief, { out: 0.08 });
    for (let k = 0; k < n; k++) {
      const m = l * (k + 0.5) / n, p = pt(a.x + dx * (m - 0.5), a.z + dz * (m - 0.5)),
        q = pt(a.x + dx * (m + 0.5), a.z + dz * (m + 0.5));
      f.face3([[p.x + dz * 0.03, 6, p.z - dx * 0.03], [q.x + dz * 0.03, 6, q.z - dx * 0.03],
        [q.x + dz * 0.03, 7.7, q.z - dx * 0.03], [p.x + dz * 0.03, 7.7, p.z - dx * 0.03]], [dz, 0, -dx], L.fret,
        [[0, 0], [3, 0], [3, 5], [0, 5]]);
    }
  }
  // The gate to the street: an arch over the open way, roofed as deep as the rooms
  const gate = { at: 0, w: 2.1, spring: 2.3, rise: 0.9 }, a = Q(way[0], 0), b = Q(way[1], 0),
    l = Math.hypot(b.x - a.x, b.z - a.z);
  wallWith(f, [], a, b, LOW + 0.7, 0.5, [{ ...gate, at: l / 2 }], L.gypsum);
  wallWith(f, [], Q(way[1], 5.5), Q(way[0], 5.5), LOW, 0.4, [{ ...gate, at: l / 2 }], L.gypsum);
  f.flat(plot(way[0], way[1], 0, 5.5), LOW - 0.4, L.roof);
  f.flat(plot(way[0], way[1], 0, 5.5), 3.4, L.inside, { below: true });
  colliders.push(outlineCollider(plot(way[0], way[1], 0, 5.5), 3.2, LOW));
  const lamp = Q(27.5, -0.3);
  near.box(lamp.x, lamp.z, 0, 0.12, 0.12, 3.5, 3.9, L.lamp);

  f.casting = false;
  f.flat(plot(5, 63.5, 5.5, 20.5), FLOOR, L.floor);
  f.flat(plot(way[0], way[1], 0, 5.5), FLOOR, L.floor);
  f.casting = true;

  windTower(f, near, Q(37.4, 23.2), HIGH - 0.5);
  colliders.push(outlineCollider(square(Q(37.4, 23.2), 2.3), HIGH - 1, 16));
  // A well and a bench in the middle courts
  const well = Q(28, 14);
  f.lathe(well.x, well.z, [[0.85, 0.1], [0.85, 0.9], [0.6, 0.9], [0.6, 0.3], [0, 0.3]], 14, L.gypsum, { hard: true });
  colliders.push(roundCollider(well.x, well.z, 0.85, 0, 0.9, 8));

  const { group, update } = assemble('IsaHouse', HOME, { body: f, near }, heritageMaterial(), { detail: 200, far: 5000 });
  scene.add(group);
  return { group, colliders, update };
}

// A square of half width h round p, along the house
const square = (p, h) => [[-h, h], [h, h], [h, -h], [-h, -h]].map(([u, v]) => pt(p.x + u * HOUSE.ux + v * HOUSE.uz,
  p.z + u * HOUSE.uz - v * HOUSE.ux));

/** The wind tower: tall slots on all four sides catch the wind, and two crossed walls send it down into the room below */
function windTower(f, near, p, y) {
  const h = 2.15, top = y + 6.4, sill = y + 1.6, ring = square(p, h);
  for (const { a, b, length } of edgesOf(ring)) {
    const slot = { w: 0.62, sill, spring: top - 1.25, rise: 0.31, depth: 0.42, steps: 6, sides: L.relief };
    f.facade(a, b, y, top, [-1.5, -0.5, 0.5, 1.5].map((k) => ({ ...slot, at: length / 2 + k * 0.94 })), L.gypsum);
    f.wall(a, b, sill - 0.35, sill - 0.15, L.gypsum, { out: 0.09 });
    f.wall(a, b, top - 0.55, top - 0.4, L.gypsum, { out: 0.09 });
    // Poles left in the masonry as scaffolding
    poles(near, a, b, sill + 2.1, 1.05, 0.42);
  }
  f.strip(square(p, h + 0.16), square(p, h - 0.4), top + 0.22, L.gypsum);
  for (const { a, b } of edgesOf(square(p, h + 0.16))) f.wall(a, b, top - 0.02, top + 0.22, L.gypsum);
  f.flat(square(p, h), top - 0.05, L.roof);
  f.flat(square(p, h - 0.3), sill, L.hollow);
  // The crossed walls inside
  for (const [i, j] of [[0, 2], [1, 3]]) {
    const inner = square(p, h - 0.35);
    for (const back of [false, true]) f.wall(inner[i], inner[j], sill, top - 0.4, L.hollow, { back });
  }
}

/** Both: { groups, colliders, update(elapsed, camera) } */
function buildMuharraq(scene) {
  const parts = [buildArad(scene), buildIsaHouse(scene)];
  return {
    groups: parts.map((p) => p.group),
    colliders: parts.flatMap((p) => p.colliders),
    update(elapsed, camera) { for (const p of parts) p.update(elapsed, camera); }
  };
}

export { buildMuharraq, buildArad, buildIsaHouse };
