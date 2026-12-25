import { KIND, Masonry, look, roundCollider, assemble, outlineCollider, edgesOf } from './heritage-shapes.js';
import { heritageMaterial } from './heritage-materials.js';

// Al Fateh Grand Mosque in Juffair, modelled by hand on its mapped outline: the prayer hall under its great ribbed
// fibreglass dome, the two minarets, the three domed gateways and the courtyard behind the eastern one.
//
// Drawn in the mosque's own frame, in metres: u runs from the qibla wall (0) to the eastern gateway (100), v across it,
// south positive, 0 on the axis. The heights and what the map leaves out come from one photograph taken from a tower to
// the east, whose camera was worked out from six mapped corners (they fit to half a metre): the dome is 25 m wide and
// its crown 43 m high, the minarets stand by the qibla wall and are 70 m high without their finials.
const AXIS = { x: 2229.94, z: 1681.29, ux: 0.91204, uz: -0.41009 };
const P = (u, v) => ({ x: AXIS.x + u * AXIS.ux - v * AXIS.uz, z: AXIS.z + u * AXIS.uz + v * AXIS.ux });
const rect = (u0, u1, v0, v1) => [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)]; // its edges look north, east, south, west
const CENTRE = P(45, 0);
const FLOOR = 0.235; // the courtyard's marble, just over the kerb islands (0.22)
const both = [1, -1];

const SAND = 0xcdb084;
const L = {
  wall: look(SAND, KIND.plaster, { extra: 0.12, flood: 0.8 }),
  pale: look(0xdac297, KIND.plaster, { extra: 0.1, flood: 0.85 }),
  dim: look(0xb99c70, KIND.plaster, { flood: 0.5, shade: 0.6 }),
  band: look(0xa87452, KIND.plaster, { flood: 0.6 }), // the terracotta course under every parapet
  roof: look(0xc4ab84, KIND.paving, { shade: 1 }),
  dome: look(0xd3ccb8, KIND.dome, { extra: 0.75, flood: 0.95 }),
  smallDome: look(0xd2b88d, KIND.dome, { extra: 0, flood: 0.85 }),
  screen: look(0x7d6a4c, KIND.window, { extra: 0.75 }),
  glow: look(0x7d6a4c, KIND.window, { extra: 1 }),
  door: look(0x6b4526, KIND.wood, { flood: 0.25 }),
  dark: look(0x5d4d38, KIND.plaster, { shade: 0.3 }),
  marble: look(0xe2dccb, KIND.paving, {}),
  gold: look(0xb08a3c, KIND.dome, { flood: 0.9 }),
  lamp: look(0xffd9a0, KIND.lamp, { extra: 0.6 })
};

// Floodlights stand on the ground and on the roofs: bright at the foot of what they light, less above
function beam([, y]) {
  const from = (h, reach, strength) => (y >= h - 0.5 ? strength * Math.exp(-(y - h) / reach) : 0);
  return Math.min(1, Math.max(from(0, 8, 0.85), from(16, 9, 0.6), from(26, 22, 0.8), 0.16));
}

/** A block with its parapet: a terracotta course below the top and the roof behind the parapet; faces: openings by side */
function block(f, near, ring, y0, top, faces = {}, { wall = L.wall, band = true, roof = 0.9, sides = 'nesw' } = {}) {
  edgesOf(ring).forEach(({ a, b, length }, i) => {
    const side = 'nesw'[i];
    if (!sides.includes(side)) return;
    const openings = faces[side];
    if (openings?.length) f.facade(a, b, y0, top, openings.map((o) => ({ ...o, at: o.at ?? length / 2 })), wall);
    else f.wall(a, b, y0, top, wall);
    if (!band) return;
    if (y0 === 0 && !openings?.some((o) => (o.sill ?? 0) < 2.4)) f.wall(a, b, 2.05, 2.3, L.pale,
      { out: 0.07 }); // the plinth's edge
    f.wall(a, b, top - 0.95, top - 0.6, L.band, { out: 0.1 });
    f.wall(a, b, top - 0.32, top + 0.06, L.pale, { out: 0.16 });
    // The dentils under the course, near by
    const n = Math.round(length / 0.8), dx = (b.x - a.x) / length, dz = (b.z - a.z) / length;
    for (let k = 0; k < n; k++) {
      const m = (k + 0.5) * length / n, w = 0.2;
      const at = (d) => ({ x: a.x + dx * (m + d), z: a.z + dz * (m + d) });
      near.wall(at(-w), at(w), top - 1.4, top - 0.95, L.band, { out: 0.1 });
    }
  });
  if (roof) f.flat(ring, top - roof, L.roof);
  if (band) f.flat(ring.map((p, i) => ({ x: p.x + (P(0, [-1, -1, 1, 1][i]).x - P(0, 0).x) * 0.16,
    z: p.z + (P(0, [-1, -1, 1, 1][i]).z - P(0, 0).z) * 0.16 })), top + 0.06, L.pale,
    { holes: roof ? [ringIn(ring, 0.45)] : [] });
  if (roof) for (const { a, b } of edgesOf(ringIn(ring, 0.45))) f.wall(a, b, top - roof, top + 0.06, L.pale, { back: true });
}

// A rectangle's ring d metres farther in
function ringIn(ring, d) {
  const mid = (i, j) => ({ x: ring[j].x - ring[i].x, z: ring[j].z - ring[i].z,
    l: Math.hypot(ring[j].x - ring[i].x, ring[j].z - ring[i].z) });
  const u = mid(0, 1), v = mid(0, 3), s = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  return ring.map((p, i) => ({ x: p.x + (u.x / u.l * s[i][0] + v.x / v.l * s[i][1]) * d,
    z: p.z + (u.z / u.l * s[i][0] + v.z / v.l * s[i][1]) * d }));
}

// Openings spread evenly over a wall `length` long
const row = (length, n, pitch, o) => Array.from({ length: n }, (_, i) => ({ ...o, at: length / 2 + (i - (n - 1) / 2) * pitch }));

/** A small smooth dome on a low drum, with its finial */
function smallDome(f, at, r, y) {
  f.lathe(at.x, at.z, [[r + 0.25, y], [r + 0.25, y + 0.5]], 24, L.pale);
  f.lathe(at.x, at.z, [[r + 0.25, y + 0.5], [r, y + 0.5]], 24, L.pale, { hard: true });
  const profile = [];
  for (let i = 0; i <= 9; i++) {
    const a = i / 9 * Math.PI / 2;
    profile.push([Math.cos(a) * r, y + 0.5 + Math.sin(a) * r * 1.05]);
  }
  f.lathe(at.x, at.z, profile, 24, L.smallDome);
  finial(f, at, y + 0.5 + r * 1.05, 0.45);
}

/** Gilt balls on a rod and the crescent, open to the sky; k: its size */
function finial(f, at, y, k) {
  const ball = (h, r) => {
    f.lathe(at.x, at.z, [[0, h - r], [r * 0.8, h - r * 0.6], [r, h], [r * 0.8, h + r * 0.6], [0, h + r]], 8, L.gold);
  };
  f.lathe(at.x, at.z, [[0.16 * k, y - 0.2], [0.1 * k, y + 4.2 * k]], 5, L.gold);
  ball(y + 0.9 * k, 0.62 * k);
  ball(y + 2 * k, 0.45 * k);
  ball(y + 2.9 * k, 0.32 * k);
  // Two arcs that meet in the horns, seen from both sides
  const n = 9, c = y + 4.9 * k, point = (r, h, i) => {
    const a = (0.62 + i / (n - 1) * 1.76) * Math.PI;
    return [at.x + AXIS.uz * Math.cos(a) * r * -1, c + h + Math.sin(a) * r, at.z + AXIS.ux * Math.cos(a) * r];
  };
  for (let i = 0; i + 1 < n; i++) {
    const q = [point(0.8 * k, 0, i), point(0.8 * k, 0, i + 1), point(0.62 * k, 0.17 * k, i + 1), point(0.62 * k, 0.17 * k, i)];
    for (const s of both) f.face3(q, [AXIS.ux * s, 0, AXIS.uz * s], L.gold);
  }
}

function prayerHall(f, near) {
  const TOP = 26.4, HALF = 26.4;
  const window = { w: 1.4, sill: 18.6, spring: 20.75, rise: 0.7, depth: 0.45, fill: L.screen, eyes: 5, steps: 6 };
  const side = (length) => [...row(length, 10, 2.45, window),
    ...both.flatMap((s) => row(length, 2, 2.4, window).map((o) => ({ ...o, at: o.at + s * 20 })))];
  // The qibla wall is closed up to the windows, with tall blind arches; the other three stand behind the terrace
  const blind = { sill: 2.4, spring: 13.6, rise: 1.05, w: 2.1, depth: 0.4, fill: L.pale, sides: L.dim, eyes: 2, steps: 10 };
  const niches = [-22.5, -18.6, -7, -3.5, 0, 3.5, 7, 18.6, 22.5].map((v) => ({ ...blind, at: HALF + v }));
  block(f, near, rect(2.8, 47, -HALF, HALF), 0, TOP, { n: row(44.2, 6, 2.45, window), e: side(HALF * 2),
    s: row(44.2, 6, 2.45, window), w: [...side(HALF * 2), ...niches] });
  // Piers either side of the middle, before the eastern wall and the qibla wall, and at the corners of the flanks
  for (const s of both) {
    const v = [s * 10, s * 15].sort((a, b) => a - b);
    block(f, near, rect(46.9, 51.6, ...v), 14, TOP - 0.2, {}, { sides: 'nes' });
    block(f, near, rect(0, 2.9, ...v), 0, TOP - 0.2, {}, { sides: 'nsw' });
    const w = [s * HALF, s * 31.5].sort((a, b) => a - b), open = s > 0 ? 'esw' : 'new';
    for (const u of [8, 37.5]) block(f, near, rect(u + (u < 9 ? 6 : 0), u + 7 + (u < 9 ? 6 : 0), ...w), 0, TOP + 0.4, {},
      { sides: open });
  }
  // The terrace round it
  block(f, near, rect(46.9, 50.9, -27, 27), 14, 19, {}, { sides: 'nes', roof: 1.1 });

  // The drum with its twelve small windows, and the dome: 32 ribs that end in a scalloped edge over the drum
  const c = P(28.5, 0);
  f.lathe(c.x, c.z, [[13.4, TOP - 1], [13.4, TOP + 0.5]], 48, L.pale);
  f.lathe(c.x, c.z, [[13.4, TOP + 0.5], [12.25, TOP + 0.5]], 48, L.roof, { hard: true });
  f.lathe(c.x, c.z, [[12.1, TOP + 0.5], [12.1, 29.2]], 64, L.pale);
  for (let i = 0; i < 12; i++) {
    const a = (i + 0.5) / 12 * Math.PI * 2, n = { x: Math.cos(a), z: Math.sin(a) };
    const q = (d) => ({ x: c.x + n.x * 12.2 - n.z * d, z: c.z + n.z * 12.2 + n.x * d });
    f.wall(q(0.55), q(-0.55), TOP + 0.9, 28.7, L.glow, { scale: 4 });
  }
  const profile = [[12.1, 28.9], [12.42, 29.5], [12.5, 30.4]];
  for (let i = 1; i <= 13; i++) {
    const a = i / 13 * Math.PI / 2;
    profile.push([12.5 * Math.pow(Math.cos(a), 0.96) * (i === 13 ? 0 : 1), 30.4 + 12.8 * Math.sin(a)]);
  }
  f.lathe(c.x, c.z, profile, 128, L.dome, { ribs: 32, lobes: 32, scallop: 0.022 });
  finial(f, c, 43.1, 1);
}

function galleries(f, near, colliders) {
  // The low aisles along both flanks: arches with timber lattices
  const arch = { w: 2.1, sill: 1.1, spring: 5.2, rise: 1.05, depth: 0.7, fill: L.screen, eyes: 7 };
  for (const s of both) {
    const v = [s * 26.4, s * 38.9].sort((a, b) => a - b), face = row(43.4, 9, 3.7,
      arch).map((o) => ({ ...o, at: o.at + 2.4 * s }));
    block(f, near, rect(6.9, 50.3, ...v), 0, 9.2, { [s > 0 ? 's' : 'n']: face }, { sides: s > 0 ? 'sw' : 'nw' });
    // The gateways on both sides: a porch open to the front and to the east, under a dome of its own
    const g = [s * 33.6, s * 41.6].sort((a, b) => a - b);
    const front = { w: 5, spring: 8.2, rise: 2.5, depth: 1.6, sides: L.dim, fill: L.door, eyes: 14, steps: 12 };
    const flank = { w: 3, spring: 8.6, rise: 1.5, depth: 1.2, sides: L.dim, fill: L.glow, eyes: 9 };
    block(f, near, rect(50.3, 59.6, ...g), 0, 15.6, { [s > 0 ? 's' : 'n']: [front], e: [flank] },
      { sides: s > 0 ? 'esw' : 'new' });
    smallDome(f, P(54.95, s * 37.6), 3.4, 15.6);
  }
  colliders.push(outlineCollider(rect(0, 50.3, -38.9, 38.9), 0, 9), outlineCollider(rect(50.3, 59.6, -41.6, 41.6), 0, 16),
    outlineCollider(rect(0, 51.6, -31.5, 31.5), 9, 26.5), roundCollider(P(28.5, 0).x, P(28.5, 0).z, 11, 26, 40));
}

function minaret(f, near, at) {
  const H = 2.8, ring = (h) => [[-h, -h], [h, -h], [h, h], [-h, h]].map(([u, v]) => ({
    x: at.x + u * AXIS.ux - v * AXIS.uz, z: at.z + u * AXIS.uz + v * AXIS.ux
  }));
  f.prism(ring(3.15), 0, 9.6, L.wall, L.pale);
  f.prism(ring(3), 9.6, 10.4, L.band, L.pale);
  // Each side of the shaft has two tall slots, with a little balcony between them
  const slot = { at: H, w: 0.95, depth: 0.5, rise: 0.47, steps: 6, sides: L.dim, fill: L.dark };
  for (const { a, b } of edgesOf(ring(H))) {
    f.facade(a, b, 10.4, 57.6, [{ ...slot, sill: 16, spring: 33 }, { ...slot, sill: 41, spring: 54 }], L.wall);
    f.wall(a, b, 56.2, 56.7, L.band, { out: 0.12 });
    const m = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, away = Math.atan2(m.z - at.z, m.x - at.x);
    f.lathe(m.x, m.z, [[0.1, 36.6], [0.55, 37.4], [1.15, 38.2], [1.15, 39.3], [1, 39.3], [1, 38.4], [0.05, 38.4]], 8, L.pale,
      { from: away - Math.PI / 2, to: away + Math.PI / 2, hard: true });
  }
  // The muezzin's gallery on its corbels, open between small columns, and the cap over it
  f.lathe(at.x, at.z, [[3.1, 57], [3.35, 57.9], [3.35, 58.4], [3.75, 59.2], [3.75, 59.7], [4.05, 60.4], [4.05, 61.3]], 16,
    L.pale, { hard: true });
  f.lathe(at.x, at.z, [[4.05, 61.3], [3.8, 61.3], [3.8, 60.5], [2, 60.5]], 16, L.wall, { hard: true });
  f.lathe(at.x, at.z, [[2.1, 60.4], [2.1, 63.6]], 12, L.glow, { ribs: 40 });
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    f.lathe(at.x + Math.cos(a) * 3.75, at.z + Math.sin(a) * 3.75, [[0.16, 61.3], [0.16, 63.5]], 5, L.pale);
  }
  f.lathe(at.x, at.z, [[2.1, 63.4], [4.1, 63.4], [4.25, 64], [4.25, 64.9], [2.4, 65.1], [2.4, 66.4], [2.6, 66.5]], 16,
    L.pale, { hard: true });
  f.lathe(at.x, at.z, [[2.5, 66.4], [2.72, 67], [2.72, 67.6], [2.35, 68.7], [1.6, 69.6], [0.75, 70.3], [0, 70.7]], 20,
    L.smallDome);
  finial(f, at, 70.6, 0.85);
}

function eastWing(f, near, colliders) {
  const TOP = 12.9;
  const window = { w: 1.95, sill: 2.5, spring: 8.3, rise: 0.98, depth: 0.8, sides: L.dim, fill: L.screen, eyes: 7 };
  const door = { w: 2.7, sill: 0.3, spring: 6.4, rise: 1.35, depth: 2.6, sides: L.dim, fill: L.glow, eyes: 11 };
  for (const s of both) {
    const v = [s * 10.6, s * 32.4].sort((a, b) => a - b), south = s > 0;
    // (openings are measured from the start of each edge: the front's runs south, the court's sides run along it)
    const front = Array.from({ length: 6 }, (_, k) => 9.7 + 3.6 * k).filter((d) => d > 10.6)
      .map((d) => ({ ...window, at: south ? d - 10.6 : 32.4 - d }));
    const court = row(17, 4, 3.9, door).map((o) => ({ ...o, at: o.at + (south ? -2 : 2) }));
    block(f, near, rect(65.5, 88, ...v), 0, TOP, { e: front, [south ? 'n' : 's']: court,
      [south ? 's' : 'n']: row(22.5, 5, 3.6, window), w: row(21.8, 5, 3.9, { ...window, sill: 1 }) });
    // The piece between the court and the gateway
    const link = [s * 7.2, s * 10.6].sort((a, b) => a - b);
    block(f, near, rect(84, 88, ...link), 0, TOP, { e: [{ ...window, at: south ? 1.95 : 1.45, w: 1.4 }] },
      { sides: 'ew', roof: 0.5 });
    colliders.push(outlineCollider(rect(65.5, 88, ...v), 0, TOP), outlineCollider(rect(84, 88, ...link), 0, TOP));
  }

  // The lane and the court behind the wing: marble, and the three great arches of the hall's front
  f.casting = false;
  f.flat(rect(59.6, 65.5, -33.6, 33.6), FLOOR, L.marble);
  f.flat(rect(65.5, 84, -10.6, 10.6), FLOOR, L.marble);
  f.flat(rect(84, 98.4, -3.2, 3.2), FLOOR, L.marble);
  f.casting = true;
  const great = { spring: 8.6, depth: 2.2, sides: L.dim, fill: L.door };
  const small = { ...window, sill: 1, spring: 7.2, w: 2.2 };
  block(f, near, rect(50.3, 59.6, -33.6, 33.6), 0, 16.5, {
    e: [{ ...great, at: 33.6, w: 6, rise: 3, eyes: 16, steps: 12 },
      ...both.map((s) => ({ ...great, at: 33.6 + s * 7.3, w: 4.4, rise: 2.3, eyes: 12, steps: 10 })),
      ...both.flatMap((s) => [14, 18.4, 22.8, 27.2].map((d) => ({ ...small, at: 33.6 + s * d })))]
  }, { sides: 'ew' });

  // The eastern gateway: an arch one walks through, framed by two mouldings, under its dome
  const G = 15.2, ring = rect(84, 98.4, -7.2, 7.2);
  const gate = { w: 6.4, spring: 8.8, rise: 3.2, steps: 16 };
  const [n, e, south, w] = edgesOf(ring);
  f.facade(e.a, e.b, 0, G, [{ ...gate, at: 7.2, w: 8, spring: 8.8, rise: 4, depth: 0.45 }], L.wall);
  f.facade(P(97.95, -4.05), P(97.95, 4.05), 0, 12.9,
    [{ ...gate, at: 4.05, w: 7.2, rise: 3.6, depth: 0.45, sides: L.pale }], L.band);
  f.facade(P(97.5, -3.7), P(97.5, 3.7), 0, 12.5, [{ ...gate, at: 3.7, depth: 13.5, sides: L.dim }], L.pale);
  f.facade(w.a, w.b, 0, G, [{ ...gate, at: 7.2, depth: 0.2 }], L.wall);
  for (const side of [n, south]) f.wall(side.a, side.b, 0, G, L.wall);
  block(f, near, ring, G - 1.4, G + 0.02, {}, { roof: 0.4 });
  // Lamps under the vault
  for (const u of [87, 91, 95]) f.lathe(P(u, 0).x, P(u, 0).z, [[0, 9.9], [0.35, 10.2], [0.35, 10.7], [0, 11]], 8, L.lamp);
  smallDome(f, P(91.2, 0), 5, G);
  for (const s of both) colliders.push(outlineCollider(rect(84, 98.4, ...[s * 3.2, s * 7.2].sort((a, b) => a - b)), 0, G));
  colliders.push(outlineCollider(rect(84, 98.4, -7.2, 7.2), 9, 20));
}

/** Date palms along the forecourt's edge and in the garden to the north-east, as sites for createTreeField() (js/trees.js) */
function fatehPalms() {
  const sites = [];
  const plant = (u, v) => {
    const { x, z } = P(u, v), n = sites.length;
    sites.push({ x: Math.round(x * 10) / 10, y: 0.22, z: Math.round(z * 10) / 10, scale: 0.95 + (n * 7 % 11) * 0.016,
      species: 0, variant: n % 2, tier: 1 });
  };
  // (clear of the ring road and the footpaths)
  for (const s of both) for (let u = -3; u <= 60; u += 9) if (s < 0 || u !== 15) plant(u, s * 56);
  for (let v = -47; v <= 47; v += 9.4) {
    if (Math.abs(v) < 12) continue;
    if (v > -45) plant(120, v);
    plant(-14, v);
  }
  return sites;
}

/** The mosque: { group, colliders, update(elapsed, camera) } */
function buildFateh(scene) {
  const f = new Masonry(CENTRE), near = new Masonry(CENTRE), colliders = [];
  f.beam = near.beam = beam;
  near.casting = false;
  prayerHall(f, near);
  galleries(f, near, colliders);
  eastWing(f, near, colliders);
  for (const s of both) minaret(f, near, P(9.9, s * 35.6));
  const { group, update } = assemble('Fateh', CENTRE, { body: f, near }, heritageMaterial(), { detail: 260, far: 9000 });
  scene.add(group);
  return { group, colliders, update, trees: fatehPalms() };
}

export { buildFateh, fatehPalms, P as fatehPoint };
