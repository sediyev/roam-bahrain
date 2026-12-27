import { Masonry, look, archLine, assemble, lerp, outlineCollider, roundCollider } from './heritage-shapes.js';
import { FACE, STRAPS, BANDS, fatehMaterial } from './fateh-material.js';

// Al Fateh Grand Mosque in Juffair, modelled by hand on its mapped outline: the prayer hall under its great ribbed
// fibreglass dome, the two minarets, the domed porch in the east with the court behind it, a domed gateway on either side,
// and what stands right round them: the forecourt with its lamps and the garden wall in the north.
//
// Drawn in the mosque's own frame, in metres: u runs from the qibla wall (0) to the porch (100), v across it, south
// positive, 0 on the axis. The sizes were measured in three photographs whose cameras were worked out from mapped corners:
// one from the forecourt (it fits to a pixel, about 5 cm), one from a tower in the east and one from the highway in the
// west. Where two of them show the same thing they agree to about 0.3 m. The flanks, the inside and the court are guesses.
const AXIS = { x: 2229.94, z: 1681.29, ux: 0.91204, uz: -0.41009 };
const P = (u, v) => ({ x: AXIS.x + u * AXIS.ux - v * AXIS.uz, z: AXIS.z + u * AXIS.uz + v * AXIS.ux });
const frameOf = (x, z) => [(x - AXIS.x) * AXIS.ux + (z - AXIS.z) * AXIS.uz, (z - AXIS.z) * AXIS.ux - (x - AXIS.x) * AXIS.uz];
const CENTRE = P(45, 0);
const GROUND = 0.22; // the forecourt
const FLOOR = 1.12; // the mosque stands six steps higher
const both = [1, -1];
const clamp01 = (t) => Math.min(1, Math.max(0, t));

const L = {
  wall: look(0xe6cfb3, FACE.stone, { flood: 0.8 }),
  pale: look(0xe6d8c2, FACE.plain, { flood: 0.85 }), // mouldings and merlons
  red: look(0x97564a, FACE.plain, { flood: 0.6 }), // the courses under every parapet
  panel: look(0xa56e62, FACE.plain, { flood: 0.6 }), // behind the ornaments
  cream: look(0xecdac2, FACE.plain, { flood: 0.7 }),
  crest: look(0xdac3ae, FACE.crest, { extra: 1, flood: 0.8 }),
  corbels: look(0xdcc4a4, FACE.crest, { flood: 0.7 }),
  roof: look(0xd0bd9d, FACE.stone, {}),
  dome: look(0xe6dfcf, FACE.dome, { flood: 0.95 }),
  smallDome: look(0xe2d2ba, FACE.plain, { extra: 0.15, flood: 0.85 }),
  lattice: look(0xb7a68c, FACE.lattice, { extra: 0.75, flood: 0.6 }),
  hall: look(0x1d1712, FACE.plain, { extra: 0.3 }), // the dark of the rooms behind open doors
  teak: look(0x6d4628, FACE.plain, { extra: 0.4 }),
  marble: look(0xeae4d6, FACE.plain, { extra: 0.35, flood: 0.4 }),
  floor: look(0xcfc2ab, FACE.stone, { flood: 0.3 }),
  forecourt: look(0xada08b, FACE.pavers, {}),
  bronze: look(0x2c332d, FACE.plain, { extra: 0.6, flood: 0.4 }),
  iron: look(0x191d1b, FACE.plain, { extra: 0.55 }),
  steel: look(0x9aa19e, FACE.plain, { extra: 0.5 }),
  gilt: look(0xb98a35, FACE.plain, { extra: 0.6, flood: 0.3 }),
  amber: look(0x9a7222, FACE.lamp, { extra: 1 }),
  globe: look(0xf3ead2, FACE.lamp, { extra: 0.8 })
};

// Floodlights stand on the ground and on the roofs: bright at the foot of what they light, less above
function beam([, y]) {
  const from = (h, reach, strength) => (y >= h - 0.5 ? strength * Math.exp(-(y - h) / reach) : 0);
  return Math.min(1, Math.max(from(0, 8, 0.85), from(14, 9, 0.6), from(25, 22, 0.8), 0.16));
}

/** The wall a .. b: its length and direction, the way it faces, and at(m, out, y), m metres along it and `out` before it */
function facing(a, b) {
  const length = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / length, dz = (b.z - a.z) / length;
  return { length, dx, dz, n: [dz, 0, -dx], at: (m, out, y) => [a.x + dx * m + dz * out, y, a.z + dz * m - dx * out] };
}

/** Masonry whose hollows are dark: `lit(p, n)` is the share of the daylight that reaches a corner */
class Stonework extends Masonry {
  constructor(centre) {
    super(centre);
    this.lit = null;
    this.beam = beam;
  }

  vertex(p, n, s, u, v) {
    const i = super.vertex(p, n, s, u, v);
    if (this.lit) this.kind[i * 4 + 2] = Math.round(this.kind[i * 4 + 2] * clamp01(this.lit(p, n)));
    return i;
  }

  under(lit, draw) {
    const before = this.lit;
    this.lit = lit;
    draw();
    this.lit = before;
  }

  // What lies back from the wall is the darker the deeper and the higher up it is: the light comes from the ground
  facade(a, b, y0, y1, openings, s, options = {}) {
    const { n: [nx,, nz] } = options.back ? facing(b, a) : facing(a, b);
    const top = Math.max(...openings.map((o) => o.spring + (o.rise ?? 0))), outside = this.lit;
    this.under((p, n) => {
      const depth = (a.x - p[0]) * nx + (a.z - p[2]) * nz;
      if (depth < 0.02) return outside ? outside(p, n) : 1;
      return 1 - Math.min(0.68, depth * 0.44) * lerp(0.3, 1, clamp01((p[1] - y0) / (top - y0)));
    }, () => {
      super.facade(a, b, y0, y1, openings, s, options);
      for (const { at, pane, depth } of openings) if (pane) this.pane(a, b, { at, ...pane }, depth - 0.04);
    });
  }

  /** A window with an arched head, `depth` metres behind the wall a .. b: a lattice of stars `size` metres apart */
  pane(a, b, { at, w, sill, spring, rise, kind = 'round', steps = 8, size = 0.55 }, depth) {
    const wall = facing(a, b), line = archLine(w, sill, spring, rise, kind, steps), eyes = Math.max(1, Math.round(w / size)) / w;
    this.sheet(line.map(([u, y]) => wall.at(at + u, -depth, y)), line.slice(2).map((_, i) => [0, i + 1, i + 2]), wall.n,
      L.lattice, line.map(([u, y]) => [(u + w / 2) * eyes, (y - sill) * eyes]));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Blocks: r = [u0, u1, v0, v1], their sides n, e, s, w

const grown = ([u0, u1, v0, v1], d) => [u0 - d, u1 + d, v0 - d, v1 + d];
const ringOf = ([u0, u1, v0, v1]) => [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)];
const mirrored = ([u0, u1, v0, v1], s) => (s > 0 ? [u0, u1, v0, v1] : [u0, u1, -v1, -v0]);
const flip = { n: 's', s: 'n', e: 'e', w: 'w' };
const sidesFor = (sides, s) => (s > 0 ? sides : [...sides].map((k) => flip[k]).join(''));
/** One side of a block: its ends a and b, and at(q), the metres from a to the place whose u or v is q */
function side([u0, u1, v0, v1], k) {
  return {
    n: { a: P(u0, v0), b: P(u1, v0), length: u1 - u0, at: (q) => q - u0 },
    e: { a: P(u1, v0), b: P(u1, v1), length: v1 - v0, at: (q) => q - v0 },
    s: { a: P(u1, v1), b: P(u0, v1), length: u1 - u0, at: (q) => u1 - q },
    w: { a: P(u0, v1), b: P(u0, v0), length: v1 - v0, at: (q) => v1 - q }
  }[k];
}
const along = ({ a, b, length }, m) => ({ x: lerp(a.x, b.x, m / length), z: lerp(a.z, b.z, m / length) });
/** The stretch of a side between two places on it, in the direction in which the side runs */
function stretch(edge, from, to) {
  const [m, n] = [edge.at(from), edge.at(to)].sort((p, q) => p - q);
  return { a: along(edge, m), b: along(edge, n), length: n - m };
}

/** A slender pale bar on a wall (facing()) from m0 to m1 along it, that stands `out` metres before it; `back`: where it ends */
function bar(near, { n, dx, dz, at }, [m0, m1], [y0, y1], out, back = 0, capped = false) {
  near.face3([at(m0, out, y0), at(m1, out, y0), at(m1, out, y1), at(m0, out, y1)], n, L.pale);
  for (const [m, s] of [[m0, -1], [m1, 1]]) {
    near.face3([at(m, out, y0), at(m, back, y0), at(m, back, y1), at(m, out, y1)], [dx * s, 0, dz * s], L.pale);
  }
  if (capped) near.face3([at(m0, out, y1), at(m1, out, y1), at(m1, back, y1), at(m0, back, y1)], [0, 1, 0], L.pale);
}

const CREST = 0.63; // the merlons, over the ledge they stand on
const PITCH = 0.91; // from fin to fin
/**
 * The top of a wall, from below: a row of corbels (corbels), a fascia with one course of red or two (courses), a ledge,
 * and on it a low parapet of red niches between pale fins (crest), whose highest point is `top`. The fins are drawn near by;
 * `gaps`: stretches [from, to] of the side that something else covers.
 */
function crown(f, near, r, k, top, { courses = 2, corbels = courses > 1, crest = true, gaps = [] }) {
  const ledge = crest ? top - CREST : top, foot = ledge - (courses > 1 ? 1.45 : 1.16);
  const at = (d) => side(grown(r, d), k), strip = (d, y0, y1, s) => f.wall(at(d).a, at(d).b, y0, y1, s);
  const level = (d0, d1, y, s, below = false) => {
    const p = at(d0), q = at(d1);
    f.face3([p.a, p.b, q.b, q.a].map(({ x, z }) => [x, y, z]), [0, below ? -1 : 1, 0], s);
  };
  if (corbels) {
    const { length, n, at: q } = facing(at(0).a, at(0).b), pairs = Math.round(length / 0.62);
    f.under(([, y]) => (y > foot - 0.1 ? 0.55 : 0.85), () => f.face3([q(0, 0, foot - 0.6), q(length, 0, foot - 0.6),
      q(length, 0.2, foot), q(0, 0.2, foot)], n, L.corbels, [[0, 0], [pairs, 0], [pairs, 1], [0, 1]]));
  }
  f.under(() => 0.45, () => level(0, 0.26, foot, L.pale, true));
  strip(0.26, foot, ledge - 0.24, L.pale);
  for (let i = 0; i < courses; i++) strip(0.28, ledge - 0.36 - i * 0.44, ledge - 0.24 - i * 0.44, L.red);
  strip(0.34, ledge - 0.24, ledge, L.pale);
  level(0.34, crest ? 0.14 : -0.25, ledge, L.pale);
  if (!crest) return;
  const { a, b, length } = at(0.14), wall = facing(a, b), n = Math.max(1, Math.round(length / PITCH));
  f.face3([wall.at(0, 0, ledge), wall.at(length, 0, ledge), wall.at(length, 0, top - 0.13), wall.at(0, 0, top - 0.13)], wall.n,
    L.crest, [[0, 0], [n, 0], [n, 1], [0, 1]]);
  level(0.14, -0.25, top - 0.13, L.pale);
  // The fins stand out from it and over it
  const w = 0.085, hidden = gaps.map((gap) => gap.map(side(r, k).at).sort((p, q) => p - q));
  for (let i = 0; i <= n; i++) {
    const m = Math.min(length - w, Math.max(w, i * length / n));
    if (hidden.some(([p, q]) => m - 0.14 > p && m - 0.14 < q)) continue;
    bar(near, wall, [m - w, m + w], [ledge, top], 0.17, -0.12, true);
  }
}

/**
 * A block with its walls and parapets. faces: openings by side, as for facade() but with `on`, the u or v of their middle;
 * trim: as for crown(), or null for none; roof: how far below the top it lies, or null
 */
function block(f, near, r, y0, top, { faces = {}, sides = 'nesw', trim = {}, roof = 1.3, gaps = {} } = {}) {
  const { courses = 2, crest = true } = trim || {}, ledge = crest ? top - CREST : top;
  const eaves = trim ? ledge - (courses > 1 ? ((trim.corbels ?? true) ? 2.05 : 1.45) : 1.16) : top;
  for (const k of sides) {
    const edge = side(r, k), { a, b } = edge, high = trim ? eaves - 0.55 : eaves;
    if (faces[k]?.length) f.facade(a, b, y0, high, faces[k].map((o) => ({ ...o, at: edge.at(o.on) })), L.wall);
    else f.wall(a, b, y0, high, L.wall);
    if (!trim) continue;
    f.under(([, y]) => (y > high + 0.1 ? 0.58 : 1), () => f.wall(a, b, high, eaves, L.wall)); // in the shade of the fascia
    crown(f, near, r, k, top, { ...trim, gaps: gaps[k] });
    if (roof !== null) { // the inner side of the parapet
      const inner = side(grown(r, -0.25), k);
      f.wall(inner.a, inner.b, top - roof, trim.crest === false ? top : top - 0.13, L.pale, { back: true });
    }
  }
  if (roof !== null) f.flat(ringOf(r), top - roof, L.roof);
}

// Openings spread evenly to both sides of `middle`
const row = (middle, n, pitch, o) => Array.from({ length: n }, (_, i) => ({ ...o, on: middle + (i - (n - 1) / 2) * pitch }));

/** Slender mouldings rise from the springing of the arches to the fascia, on either side of each, near by */
function fillets(near, r, k, openings, top) {
  const edge = side(r, k), wall = facing(edge.a, edge.b);
  for (const o of openings) for (const s of both) {
    const m = edge.at(o.on) + s * (o.w / 2 + 0.1);
    bar(near, wall, [m - 0.06, m + 0.06], [o.spring - 0.9, top], 0.09);
  }
}

/**
 * A panel of ornament on a side between two places on it: cream strokes on red that run to and fro, after the square
 * lettering there. It is only a pattern and says nothing.
 */
function ornament(f, near, r, k, from, to, seed = 0, y0 = 3.13, y1 = 5.2) {
  const { a, b, length } = stretch(side(r, k), from, to), ROWS = 13, h = (y1 - y0 - 0.34) / ROWS;
  f.wall(a, b, y0, y1, L.panel, { out: 0.03 });
  const n = Math.round((length - 0.3) / 0.26) * 2 + 1, w = (length - 0.3) / n; // (an odd number of columns)
  const x = (i) => ({ x: lerp(a.x, b.x, (0.15 + i * w) / length), z: lerp(a.z, b.z, (0.15 + i * w) / length) });
  const stroke = (i0, j0, i1, j1) => near.wall(x(i0), x(i1), y0 + 0.17 + j0 * h, y0 + 0.17 + j1 * h, L.cream, { out: 0.05 });
  // One line folded into a block of m by l cells, both odd, standing up or lying down
  const fold = (i, j, m, l, upright, turned) => {
    const [across, long] = upright ? [m, l] : [l, m];
    const cells = (p, q, p1, q1) => (upright ? stroke(i + p, j + q, i + p1, j + q1) : stroke(i + q, j + p, i + q1, j + p1));
    for (let p = 0; p < across; p += 2) {
      cells(p, 0, p + 1, long);
      const end = (p / 2 + turned) % 2 ? 0 : long - 1;
      if (p + 2 < across) cells(p + 1, end, p + 2, end + 1);
    }
  };
  for (let i = 0, unit = seed; i < n; unit++) {
    const left = n - i, m = left < 10 ? left : 5 + unit % 2 * 2, low = [5, 13, 7][unit % 3];
    fold(i, 0, m, low, unit % 3 > 0, unit);
    if (low < ROWS) fold(i, low + 1, m, ROWS - 1 - low, unit % 3 === 0, unit + 1);
    i += m + 1;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Domes

/** Balls on a rod and the closed ring of a crescent, open to the sky; k: its size */
function finial(f, at, y, k) {
  const turned = (profile, sides) => f.lathe(at.x, at.z, profile, sides, L.bronze);
  const ball = (h, r) => turned([[0, h - r], [r * 0.85, h - r * 0.5], [r * 0.85, h + r * 0.5], [0, h + r]], 7);
  turned([[0.14 * k, y - 0.2], [0.08 * k, y + 3 * k]], 5);
  ball(y + 0.8 * k, 0.5 * k);
  ball(y + 2 * k, 0.32 * k);
  const n = 12, c = y + 3.5 * k, point = (r, i) => {
    const a = i / n * Math.PI * 2, h = r < 0.5 * k ? 0.1 * k : 0; // (thicker below)
    return [at.x + AXIS.uz * Math.cos(a) * r, c + h + Math.sin(a) * r, at.z - AXIS.ux * Math.cos(a) * r];
  };
  for (let i = 0; i < n; i++) {
    const q = [point(0.6 * k, i), point(0.6 * k, i + 1), point(0.44 * k, i + 1), point(0.44 * k, i)];
    for (const s of both) f.face3(q, [AXIS.ux * s, 0, AXIS.uz * s], L.bronze);
  }
}

/** A smooth dome of radius r whose half sphere begins at height y */
function smallDome(f, at, r, y) {
  const profile = [[r + 0.12, y - 1.2], [r + 0.12, y - 0.12], [r, y]];
  for (let i = 1; i <= 7; i++) {
    const a = i / 7 * Math.PI / 2;
    profile.push([i === 7 ? 0 : Math.cos(a) * r, y + Math.sin(a) * r]);
  }
  f.lathe(at.x, at.z, profile, 28, L.smallDome);
  finial(f, at, y + r, 0.78);
}

function greatDome(f) {
  const c = P(28.5, 0), R = 12.4, ROUND = 28.2, FOOT = 27.25;
  f.lathe(c.x, c.z, [[12.15, 24.9], [12.15, FOOT]], 48, L.wall, { ribs: 76 });
  for (let i = 0; i < 12; i++) { // small windows in the drum
    const a = (i + 0.5) / 12 * Math.PI * 2, n = { x: Math.cos(a), z: Math.sin(a) };
    const q = (d) => ({ x: c.x + n.x * 12.2 - n.z * d, z: c.z + n.z * 12.2 + n.x * d });
    f.wall(q(0.5), q(-0.5), 25.4, 26.8, L.lattice, { scale: 2 });
  }
  const profile = [[12.15, FOOT], [R, FOOT + 0.05]];
  for (let i = 0; i <= 13; i++) {
    const a = i / 13 * Math.PI / 2;
    profile.push([i === 13 ? 0 : R * Math.cos(a), ROUND + 12.3 * Math.sin(a)]);
  }
  f.lathe(c.x, c.z, profile, 72, L.dome, { ribs: STRAPS });
  finial(f, c, 40.45, 1.05);
}

// ---------------------------------------------------------------------------------------------------------------------
// The prayer hall on its terrace, high over the rest

const HALL = [6.2, 48.5, -22.6, 22.6];
const TERRACE = [2.75, 54.2, -25.75, 25.75];
function* prayerHall(f, near) {
  const window = { w: 1.5, sill: 19, spring: 20.6, rise: 0.85, kind: 'pointed', steps: 8, depth: 0.35, fill: L.lattice,
    eyes: 3 };
  const ends = both.flatMap((s) => [16.7, 19.1].map((v) => ({ ...window, on: s * v })));
  const front = [...row(0, 8, 2.44, window), ...ends];
  const flank = [...row(28.5, 8, 2.44, window), ...[8.6, 11, 46.3].map((on) => ({ ...window, on }))];
  const between = both.map((s) => [s * 10.2, s * 14.8]), blocks = [[13, 17.5], [39.5, 44]];
  block(f, near, HALL, 17, 26.2, { faces: { n: flank, e: front, s: flank, w: front },
    gaps: { e: between, w: between, n: blocks, s: blocks } });
  yield;
  // Two great piers before the eastern wall and the qibla wall, and lesser ones on the flanks
  const plain = { corbels: false };
  for (const s of both) {
    block(f, near, mirrored([48.5, 56.8, 10.2, 14.8], s), 13, 25.95, { sides: 'nes', trim: plain });
    block(f, near, mirrored([0.2, 6.2, 10.2, 14.8], s), 0, 25.95, { sides: 'nsw', trim: plain });
    for (const [u0, u1] of blocks) {
      block(f, near, mirrored([u0, u1, 22.6, 28.6], s), 6, 25.7, { sides: sidesFor('esw', s), trim: plain });
    }
  }
  yield;
  // The terrace round the hall. Its western side reaches down to the ground, an arcade between the piers
  const pane = { w: 2.2, sill: 3, spring: 10.8, rise: 1.1 };
  const arch = { w: 4, spring: 12.5, rise: 2, depth: 2.4, fill: L.wall, steps: 12, pane };
  const arcade = [...row(0, 4, 5.14, arch), ...[-23.3, -18.4, 18.4, 23.3].map((on) => ({ ...arch, w: 3.9, on }))];
  block(f, near, TERRACE, 0, 18.45, { faces: { w: arcade }, sides: 'w', trim: { crest: false }, roof: null });
  block(f, near, TERRACE, 7, 18.45, { sides: 'nes', trim: { crest: false }, roof: null });
  f.flat(ringOf(TERRACE), 17.6, L.roof, { holes: [ringOf(HALL)] });
  fillets(near, TERRACE, 'w', arcade, 16.4);
  yield;
  greatDome(f);
}

// ---------------------------------------------------------------------------------------------------------------------
// The minarets: square below, octagons above, long latticed slits and the muezzin's lantern

function minaret(f, at) {
  const LOW = 3.05, HIGH = 2.7, CUT = 0.8, M = LOW - CUT, T = HIGH * Math.tan(Math.PI / 8); // half widths, and of their sides
  const slit = (on, w, sill, spring, pane) => [{ at: on, w, sill, spring, rise: w / 2, steps: 6, depth: 0.35, fill: L.wall,
    pane: { ...pane, rise: pane.w / 2, steps: 6, size: 0.42 } }];
  for (let k = 0; k < 4; k++) {
    // q(across, out), p(across, out, y): points before the side that looks along the k-th direction
    const c = Math.cos(k * Math.PI / 2), s = Math.sin(k * Math.PI / 2);
    const nx = AXIS.ux * c - AXIS.uz * s, nz = AXIS.uz * c + AXIS.ux * s, away = Math.atan2(nz, nx);
    const q = (m, d) => ({ x: at.x + nx * d - nz * m, z: at.z + nz * d + nx * m });
    const p = (m, d, y) => [q(m, d).x, y, q(m, d).z];
    const front = (corners, uv) => f.face3(corners.map((v) => p(...v)), [nx, 0, nz], L.wall, uv);
    const corner = (corners, uv) => f.face3(corners.map((v) => p(...v)), [nx - nz, 0, nz + nx], L.wall, uv);
    f.facade(q(-M, LOW), q(M, LOW), 0, 33, slit(M, 1.8, 10.5, 30.1, { w: 0.92, sill: 10.8, spring: 30 }), L.wall);
    for (const e of both) {
      front([[e * M, LOW, 0], [e * LOW, LOW, 0], [e * LOW, LOW, 27.2], [e * M, LOW, 28.2]], [[0, 0], [CUT, 0], [CUT, 27.2], [0, 28.2]]);
    }
    // Its corner, cut off from 27 m up, and the shoulders over which the square becomes an octagon
    corner([[LOW, LOW, 27.2], [M, LOW, 28.2], [LOW, M, 28.2]], [[0.5, 0], [0, 1], [1, 1]]);
    corner([[M, LOW, 28.2], [LOW, M, 28.2], [LOW, M, 33], [M, LOW, 33]], [[0, 1], [1.1, 1], [1.1, 5.8], [0, 5.8]]);
    front([[-M, LOW, 33], [M, LOW, 33], [T, HIGH, 35.9], [-T, HIGH, 35.9]], [[0, 0], [4.5, 0], [3.4, 2.9], [1.1, 2.9]]);
    corner([[M, LOW, 33], [LOW, M, 33], [HIGH, T, 35.9], [T, HIGH, 35.9]], [[0.5, 0], [1.6, 0], [2.2, 2.9], [0, 2.9]]);
    f.facade(q(-T, HIGH), q(T, HIGH), 35.9, 56.3, slit(T, 1.3, 39.1, 52, { w: 0.8, sill: 39.1, spring: 51.8 }), L.wall);
    corner([[T, HIGH, 35.9], [HIGH, T, 35.9], [HIGH, T, 56.3], [T, HIGH, 56.3]], [[0, 0], [2.24, 0], [2.24, 20.4], [0, 20.4]]);
    // A little balcony under each upper slit
    const w = 0.92, o = HIGH + 0.8, y0 = 37.7, y1 = 39.1, foot = q(0, HIGH);
    f.wall(q(-w, o), q(w, o), y0, y1, L.wall);
    for (const e of both) {
      f.face3([p(e * w, HIGH, y0), p(e * w, o, y0), p(e * w, o, y1), p(e * w, HIGH, y1)], [-nz * e, 0, nx * e], L.wall);
    }
    f.face3([p(-w, HIGH, y1), p(w, HIGH, y1), p(w, o, y1), p(-w, o, y1)], [0, 1, 0], L.pale);
    f.under(() => 0.6, () => f.lathe(foot.x, foot.z, [[0.05, 36], [0.4, 36.6], [0.45, 36.9], [0.85, 37.4], [0.9, y0]], 6,
      L.wall, { from: away - Math.PI / 2, to: away + Math.PI / 2 }));
  }
  // Two rows of corbels carry the gallery: a parapet and a lantern with twelve arches round the stair's dark head
  const from = Math.atan2(AXIS.uz, AXIS.ux) + Math.PI / 12, R = 3.25;
  const ring = (profile, s) => f.lathe(at.x, at.z, profile, 12, s, { from, to: from + Math.PI * 2, ribs: 60, hard: true });
  f.under(() => 0.7, () => {
    ring([[2.85, 56.1], [3.4, 56.95]], L.corbels);
    ring([[3.5, 57.1], [4, 57.9]], L.corbels);
    ring([[3.4, 56.95], [3.5, 57.1]], L.pale);
  });
  ring([[4.04, 57.9], [4.04, 59.6], [3.1, 59.6]], L.pale);
  const corners = Array.from({ length: 13 }, (_, i) => from + i / 12 * Math.PI * 2)
    .map((a) => ({ x: at.x + Math.cos(a) * R, z: at.z + Math.sin(a) * R }));
  for (let i = 0; i < 12; i++) {
    f.facade(corners[i], corners[i + 1], 59.6, 62.5, [{ at: R * Math.sin(Math.PI / 12), w: 0.84, spring: 61.2, rise: 0.5, steps: 4,
      depth: 0.4 }], L.pale);
  }
  f.lathe(at.x, at.z, [[2.1, 59.6], [2.1, 62.5]], 8, L.hall);
  f.lathe(at.x, at.z, [[3.2, 62.2], [3.86, 62.6], [3.92, 64], [2.3, 64.35], [1.8, 64.7], [1.78, 66], [2.15, 66.5], [2.12, 66.85]],
    20, L.pale, { hard: true });
  f.lathe(at.x, at.z, [[2.02, 66.8], [2, 67.5], [1.72, 68.3], [1.1, 69], [0, 69.4]], 20, L.smallDome);
  finial(f, at, 69.35, 0.85);
}

// ---------------------------------------------------------------------------------------------------------------------
// The low parts round the hall

const PORCH = [84, 98.4, -7.3, 7.3], SLAB = [98.4, 100.3, -5.35, 5.35], WING = [63.2, 88, 10.6, 32.95];
const GATEWAY = [48.3, 59.6, 33, 39.7], GATE_SLAB = [50.3, 57.6, 39.7, 41.5];
const bay = { w: 2.56, spring: 8.1, rise: 1.12, depth: 1, fill: L.wall, steps: 10,
  pane: { w: 1.66, sill: 2.2, spring: 7.85, rise: 0.82 } };

const CROSSING = [124.5, 37]; // where two of the forecourt's mauve bands meet, u, v
/** A level floor laid square to the mosque */
function paving(f, ring, y, s, holes) {
  const first = f.position.length / 3;
  f.flat(ring, y, s, { holes });
  for (let i = first; i < f.position.length / 3; i++) { // (whole bands added: tables of noise like positive places)
    const [u, v] = frameOf(f.position[i * 3] + CENTRE.x, f.position[i * 3 + 2] + CENTRE.z);
    f.face[i * 2] = u - CROSSING[0] + 0.27 + 20 * BANDS;
    f.face[i * 2 + 1] = v - CROSSING[1] + 0.27 + 20 * BANDS;
  }
}

/** Six steps of marble between two walls, from the forecourt up to the floor: from (u, v) `run` metres towards (du, dv) */
function steps(f, u, v, du, dv, run, half) {
  const n = 6, rise = (FLOOR - GROUND) / n, tread = run / n;
  const q = (d, w, y) => { const g = P(u + du * d - dv * w, v + dv * d + du * w); return [g.x, y, g.z]; };
  const front = [-(du * AXIS.ux - dv * AXIS.uz), 0, -(du * AXIS.uz + dv * AXIS.ux)];
  for (let i = 0; i < n; i++) {
    const y0 = GROUND + i * rise, y1 = y0 + rise, d = i * tread, e = i === n - 1 ? run + 0.05 : d + tread;
    f.under(([, y]) => (y > y0 + 0.01 ? 0.9 : 0.6), () => (
      f.face3([q(d, -half, y0), q(d, half, y0), q(d, half, y1), q(d, -half, y1)], front, L.marble)));
    f.face3([q(d, -half, y1), q(d, half, y1), q(e, half, y1), q(e, -half, y1)], [0, 1, 0], L.marble);
  }
}

/** One side of a room, seen from inside, whose light falls from `low` at the floor to `high` under the ceiling */
function within(f, r, k, ceiling, openings, low, high) {
  const edge = side(r, k), holes = openings.map((o) => ({ ...o, at: edge.length - edge.at(o.on) }));
  f.under(([, y]) => lerp(low, high, clamp01(y / ceiling)), () => f.facade(edge.b, edge.a, 0, ceiling, holes, L.wall));
}

/** The low aisles along both flanks and the gateways at their eastern ends, open to the front and to the side */
function flanks(f, near, s) {
  const aisle = mirrored([6.9, 50.3, 25.75, 38.7], s), out = s > 0 ? 's' : 'n', one = { courses: 1 };
  const arch = { ...bay, w: 2.4, spring: 5.5, rise: 1.05, depth: 1.5, pane: { w: 1.5, sill: 1.6, spring: 5.2, rise: 0.75 } };
  const arcade = row(29.8, 9, 3.5, arch);
  block(f, near, aisle, 0, 9.4, { sides: `${out}w`, faces: { [out]: arcade }, trim: one });
  fillets(near, aisle, out, arcade, 7.6);

  const main = mirrored(GATEWAY, s), slab = mirrored(GATE_SLAB, s), sides = sidesFor('esw', s), T = 15.1, CEILING = 11;
  const east = { on: s * 36.22, w: 3.25, spring: 8.25, rise: 1.65, steps: 12, depth: 1.6 };
  const front = { on: 53.95, w: 4.3, spring: 8, rise: 2.2, steps: 14 };
  block(f, near, main, 0, T, { sides, trim: one, faces: { e: [east], [out]: [{ ...front, depth: 0 }] },
    gaps: { [out]: [[50.3, 57.6]] } });
  block(f, near, slab, 0, T, { sides, trim: one, faces: { [out]: [{ ...front, depth: 3.4 }] } });
  // The room behind the arches: dim, with a lamp of bronze hanging in it and the aisle beyond
  const inside = mirrored([50.3, 58, 33, 38.1], s), room = (k, openings) => within(f, inside, k, CEILING, openings, 0.62, 0.3);
  room('e', [{ ...east, depth: 0 }]);
  room(out, [{ ...front, depth: 0 }]);
  room(flip[out], [{ on: 54, w: 3, sill: FLOOR, spring: 5.2, rise: 1.5, depth: 0.5, fill: L.hall }]);
  room('w', [{ on: s * 35.5, w: 3, sill: FLOOR, spring: 7, rise: 1.5, depth: 0.8, fill: L.wall }]);
  f.under(() => 0.3, () => f.flat(ringOf(inside), CEILING, L.wall, { below: true }));
  f.under(() => 0.75, () => paving(f, ringOf(mirrored([50.3, 58.1, 33, 39.6], s)), FLOOR, L.floor));
  steps(f, 59.6, s * 36.22, -1, 0, 1.55, 1.62);
  steps(f, 53.95, s * 41.5, 0, -s, 1.9, 2.15);
  const lamp = P(54.2, s * 35.6);
  near.lathe(lamp.x, lamp.z, [[0.03, CEILING], [0.04, 8.6], [0.62, 6.1], [0.62, 5.8]], 8, L.bronze);
  smallDome(f, P(54, s * 36.1), 3.5, 15.45);
  ornament(f, near, main, 'e', s * 37.95, s * 39.66, 0);
  ornament(f, near, main, 'e', s * 32.95, s * 34.5, 2);
  ornament(f, near, slab, 'e', s * 39.72, s * 41.48, 1);
  ornament(f, near, slab, out, 56.2, 57.58, 2);
  ornament(f, near, slab, out, 50.32, 51.7, 0);
}

/** Either half of the wing in front, and between them the court, whose end is the front of the hall's vestibule */
function wing(f, near, s) {
  const r = mirrored(WING, s), link = mirrored([84, 88, 7.3, 32.95], s), out = s > 0 ? 's' : 'n', inner = flip[out], T = 12.55;
  const front = row(s * 18.58, 6, 3.58, bay), flank = row(73.95, 6, 3.1, bay);
  const door = { w: 2.7, sill: FLOOR, spring: 6.8, rise: 1.35, depth: 1.6, fill: L.teak, steps: 10,
    pane: { w: 2.5, sill: 4.4, spring: 6.8, rise: 1.25 } };
  block(f, near, link, 0, T, { sides: 'e', faces: { e: front }, trim: { courses: 1 }, roof: null });
  block(f, near, r, 0, T, { sides: `${out}w${inner}`, trim: { courses: 1 }, gaps: { w: [r.slice(2)] }, faces: {
    [out]: flank, [inner]: row(73.6, 4, 3.9, door),
    w: row(s * 21.8, 5, 3.9, { ...bay, spring: 7, pane: { ...bay.pane, spring: 6.8 } }) } });
  const back = side(grown(link, -0.25), 'e'), joint = mirrored([84, 88, 7.3, 10.6], s);
  f.wall(back.a, back.b, T - 1.3, T - 0.13, L.pale, { back: true });
  f.flat(ringOf(joint), T - 1.3, L.roof);
  f.wall(side(joint, 'w').a, side(joint, 'w').b, 0, T - 0.13, L.wall);
  fillets(near, link, 'e', front, 10.7);
  fillets(near, r, out, flank, 10.7);
  // Bins stand about, in green and steel
  for (const [u, v] of [[93.5, 34.4], [104.5, 14.5]]) {
    const p = P(u, s * v);
    near.box(p.x, p.z, 0.4, 0.2, 0.16, GROUND + 0.45, GROUND + 1.15, look(0x2c4a3c, FACE.plain, { extra: 0.4 }));
    near.box(p.x, p.z + 0.22, 0.4, 0.03, 0.03, GROUND, GROUND + 1.3, L.steel);
  }
}

function court(f, near) {
  // The vestibule of the hall: three great arches with doors of teak under lattices, and smaller ones along the lane
  const great = { spring: 7.7, depth: 2, fill: L.teak, sill: FLOOR };
  const small = { w: 2.3, sill: FLOOR, spring: 7, rise: 1.1, depth: 0.8, fill: L.wall,
    pane: { w: 1.5, sill: 2.4, spring: 6.7, rise: 0.75 } };
  block(f, near, [50.3, 59.6, -33, 33], 0, 14.6, { sides: 'ew', trim: { courses: 1 }, gaps: { w: [[-33, 33]] }, faces: { e: [
    { ...great, on: 0, w: 6, rise: 3.1, steps: 14, pane: { w: 5.7, sill: 5, spring: 7.7, rise: 2.95, steps: 14 } },
    ...both.map((s) => ({ ...great, on: s * 7.3, w: 4.4, rise: 2.3, steps: 12,
      pane: { w: 4.1, sill: 5, spring: 7.7, rise: 2.15, steps: 12 } })),
    ...both.flatMap((s) => [14, 18.4, 22.8, 27.2].map((v) => ({ ...small, on: s * v })))] } });
  f.casting = false;
  paving(f, ringOf([59.6, 63.2, -31.1, 31.1]), FLOOR, L.floor);
  paving(f, ringOf([63.2, 84, -10.6, 10.6]), FLOOR, L.floor);
  for (const s of both) steps(f, 61.4, s * 32.95, 0, -s, 1.9, 1.8);
  f.casting = true;
}

/** The porch: a hall under a dome, open in three great arches, and in a fourth the dark passage to the court */
function porch(f, near) {
  const T = 15.75, CEILING = 13.3, room = [88, 96.5, -5.4, 5.4], one = { courses: 1 };
  const front = { on: 0, w: 6.7, spring: 8.95, rise: 3.38, steps: 18, depth: 0 }, flank = { ...front, on: 92.8, w: 6.6, spring: 8.9 };
  const door = { on: 0, w: 5.7, spring: 8, rise: 2.85, steps: 14, depth: 0.9 };
  const passage = { on: 0, w: 3, spring: 4.8, rise: 1.5, depth: 0 };
  const deep = [{ ...flank, depth: 1.9 }];
  block(f, near, PORCH, 0, T, { trim: one, faces: { n: deep, s: deep, e: [front], w: [passage] }, gaps: { e: [[-5.35, 5.35]] } });
  block(f, near, SLAB, 0, T, { sides: 'nes', trim: one, faces: { e: [{ ...front, depth: 3.8 }] } });
  const panels = both.map((s) => ({ on: s * 4.12, w: 1.7, sill: 2.3, spring: 7.7, rise: 0.85, depth: 0.25, fill: L.wall }));
  const openings = { n: [flank], s: [flank], e: [front], w: [door, ...panels] };
  for (const k of 'nsew') within(f, room, k, CEILING, openings[k], 0.85, 0.42);
  const dark = side([84, 87.1, -2.9, 2.9], 'e');
  f.facade(dark.a, dark.b, 0, 10.9, [{ ...passage, at: 2.9, depth: 3.1 }], L.hall);
  f.under(() => 0.4, () => f.flat(ringOf(room), CEILING, L.wall, { below: true }));
  f.casting = false;
  f.under(() => 0.85, () => paving(f, ringOf([84, 98.4, -5.4, 5.4]), FLOOR, L.floor));
  f.casting = true;
  steps(f, 100.3, 0, -1, 0, 1.9, 3.35);
  for (const s of both) {
    steps(f, 92.8, s * 7.3, 0, -s, 1.9, 3.3);
    const out = s > 0 ? 's' : 'n';
    ornament(f, near, PORCH, out, 96.15, 98.37, 0);
    ornament(f, near, PORCH, 'e', s * 5.4, s * 7.27, 1);
    ornament(f, near, SLAB, out, 98.43, 100.27, 2);
    ornament(f, near, SLAB, 'e', s * 3.4, s * 5.32, 0);
    ornament(f, near, PORCH, out, 88.05, 89.45, 2);
  }
  const lamp = P(92.4, 0);
  near.lathe(lamp.x, lamp.z, [[0.04, CEILING], [0.05, 10.4], [0.9, 7.6], [0.9, 7.2], [0, 7.1]], 10, L.bronze);
  near.lathe(lamp.x, lamp.z, [[0.93, 7.25], [0.93, 7.5]], 10, L.amber);
  smallDome(f, P(93.1, 0), 4.8, 16.15);
}

// ---------------------------------------------------------------------------------------------------------------------
// The forecourt, its lamps and the garden wall

// The mapped paving round the mosque, x, z
const FORECOURT = [
  [2203.5, 1664.7], [2199.4, 1664.4], [2199, 1664.8], [2195.7, 1716], [2196.1, 1716.4], [2204.3, 1716.7], [2203.9, 1729.8],
  [2195.7, 1729.5], [2195.3, 1732], [2313, 1733.9], [2313, 1740.1], [2313.4, 1740.5], [2363, 1740.8], [2363.4, 1740.4],
  [2364.2, 1668.3], [2363, 1661.2], [2359.4, 1655.4], [2357.8, 1651.7], [2356.6, 1645.2], [2356.6, 1642.4], [2357.2, 1638.4],
  [2358.9, 1633.6], [2360.9, 1630.1], [2365.4, 1624.8], [2367.5, 1623.2], [2367.4, 1600.9], [2367, 1600.5], [2286, 1600.3],
  [2204.3, 1598.8], [2201, 1637.2], [2205.5, 1637.9]
];
// Half of what stands on it, from the qibla wall to the porch, u, v
const FOOTPRINT = [
  [0.3, 10.3], [0.3, 14.7], [2.85, 14.7], [2.85, 25.7], [7, 25.7], [7, 38.6], [48.4, 38.6], [50.4, 41.4], [57.5, 41.4],
  [59.5, 39.6], [59.5, 32.8], [87.9, 32.8], [87.9, 7.2], [98.3, 7.2], [100.2, 5.3]
];
// The lamps, u, v: the first five after the photograph from the forecourt, the next five after the one from the air
const LAMPS = [
  [127, 34.4], [118.3, 24.8], [109, 20.6], [99.3, 40.4], [47, 47], [120.8, 57.5], [132.2, -22], [115.6, -29.5], [109, -19.6],
  [82, -44.7], [75, 47], [20, 47], [47, -47], [20, -47]
];
const FENCE = { from: [2206.5, 1599.55], to: [2362.5, 1601.05], pitch: 3.63 }; // the garden wall, x, z

function forecourt(f) {
  const hole = [...FOOTPRINT, ...FOOTPRINT.map(([u, v]) => [u, -v]).reverse()].map(([u, v]) => P(u, v));
  f.casting = false;
  paving(f, FORECOURT.map(([x, z]) => ({ x, z })), GROUND + 0.016, L.forecourt, [hole]);
  f.casting = true;
}

/** A cast-iron post with four lanterns of amber glass */
function lampPost(near, { x, z }) {
  const G = GROUND, turn = Math.atan2(AXIS.uz, AXIS.ux) + 0.5;
  near.lathe(x, z, [[0.26, G], [0.24, G + 0.3], [0.13, G + 0.5], [0.12, G + 1.2], [0.055, G + 1.4]], 6, L.iron);
  near.lathe(x, z, [[0.065, G + 1.4], [0.045, G + 3.85]], 5, L.iron);
  near.lathe(x, z, [[0.045, G + 3.85], [0.1, G + 3.95], [0, G + 4.35]], 5, L.iron);
  const square = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
  for (let i = 0; i < 4; i++) {
    const a = turn + i * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
    // d metres out along the arm, w beside it, y up; and the direction (d, y, w) there
    const q = (d, w, y) => [x + c * d - s * w, G + y, z + s * d + c * w], way = (d, y, w) => [c * d - s * w, y, s * d + c * w];
    const arm = (d0, y0, d1, y1) => {
      const l = Math.hypot(d1 - d0, y1 - y0), t = 0.028, nd = -(y1 - y0) / l * t, ny = (d1 - d0) / l * t;
      const at = (end, across, w) => q((end ? d1 : d0) + nd * across, w * t, (end ? y1 : y0) + ny * across);
      for (const e of both) {
        near.face3([at(0, -1, e), at(1, -1, e), at(1, 1, e), at(0, 1, e)], way(0, 0, e), L.iron);
        near.face3([at(0, e, -1), at(1, e, -1), at(1, e, 1), at(0, e, 1)], way(nd * e, ny * e, 0), L.iron);
      }
    };
    arm(0, 3.6, 0.72, 3.82);
    arm(0.72, 3.8, 0.72, 4.18);
    // A lantern: rings of four corners, one over the other
    const ring = (r, y) => square.map(([d, w]) => q(0.72 + d * r, w * r, y));
    const shell = (r0, y0, r1, y1, s) => {
      const lo = ring(r0, y0), hi = ring(r1, y1);
      square.forEach(([d, w], j) => {
        const k = (j + 1) % 4, [e, v] = square[k];
        near.face3([lo[j], lo[k], hi[k], hi[j]], way((d + e) / 2, 0.2, (w + v) / 2), s);
      });
    };
    near.face3(ring(0.09, 4.18), [0, -1, 0], L.iron);
    shell(0.09, 4.18, 0.17, 4.62, L.amber);
    shell(0.18, 4.6, 0.06, 4.8, L.iron);
    shell(0.06, 4.8, 0.005, 5, L.iron);
  }
}

/** The garden wall along the lawn in the north: pale piers with globes, a red course and gilded railings between them */
function gardenWall(near) {
  const [a, b] = [FENCE.from, FENCE.to].map(([x, z]) => ({ x, z })), { length, dx, dz, at: point } = facing(a, b);
  const n = Math.round(length / FENCE.pitch), step = length / n, G = GROUND - 0.1;
  const at = (m) => ({ x: a.x + dx * m, z: a.z + dz * m });
  // A strip on both faces of it, from m0 to m1 along it, `out` metres from its middle; y0, y1: also [at m0, at m1]
  const strip = (m0, m1, y0, y1, s, out) => {
    for (const e of both) near.wall(at(m0), at(m1), y0, y1, s, { out: out * e, back: e < 0 });
  };
  strip(0, length, G, G + 0.85, L.wall, 0.13);
  strip(0, length, G + 0.34, G + 0.44, L.red, 0.145);
  const top = G + 0.85;
  near.face3([point(0, 0.13, top), point(length, 0.13, top), point(length, -0.13, top), point(0, -0.13, top)], [0, 1, 0], L.pale);
  for (const h of [0.95, 1.52]) strip(0, length, G + h, G + h + 0.04, L.iron, 0.012);
  for (let i = 0; i <= n; i++) {
    const m = i * step, p = at(m);
    near.box(p.x, p.z, Math.atan2(dz, dx), 0.24, 0.24, G, G + 1.95, L.pale);
    strip(m - 0.25, m + 0.25, G + 1.55, G + 1.68, L.red, 0.25);
    near.lathe(p.x, p.z, [[0.05, G + 1.95], [0.05, G + 2.1]], 4, L.iron);
    near.lathe(p.x, p.z, [[0, G + 2.08], [0.17, G + 2.18], [0.17, G + 2.32], [0, G + 2.44]], 6, L.globe);
    if (i === n) continue;
    // The gilded railing: two bars that cross each other three times between the piers
    const w = (step - 0.52) / 6;
    for (let k = 0; k < 6; k++) for (const e of both) {
      const y0 = G + 1.255 - (k % 2 ? -1 : 1) * e * 0.23, y1 = G * 2 + 2.51 - y0, m0 = m + 0.26 + k * w, h = 0.035;
      strip(m0, m0 + w, [y0 - h, y1 - h], [y0 + h, y1 + h], L.gilt, 0.01);
    }
  }
}

/** Date palms and shrubs on the lawn along the garden wall, as sites for createTreeField() (js/trees.js) */
function fatehGarden() {
  const PALM = 0, FICUS = 2, CLIPPED = 3, sites = [], along = Math.PI / 2;
  const plant = (x, z, species, rest) => sites.push({ x, y: GROUND, z, scale: 1, tier: 1, species, ...rest });
  for (let i = 0; i < 17; i++) {
    const x = 2209 + i * 9.4, k = i * 7 % 11;
    plant(x, 1596.6 + (k % 3) * 0.3, PALM, { variant: k % 3 ? 1 : 0, scale: 0.95 + k * 0.016 });
    if (i % 3 === 1) plant(x + 4.7, 1597.2, FICUS, { scale: 0.62 + k * 0.01 });
    else plant(x + 4.7, 1597.4, CLIPPED, { variant: 0, scale: 0.85 });
    for (const d of [2.3, 7]) plant(x + d, 1594.2, CLIPPED, { variant: 1, yaw: along, scale: 1.12 });
  }
  return sites;
}

// ---------------------------------------------------------------------------------------------------------------------

// Where the floor is higher than the ground: [u0, u1, v0, v1] on both sides of the axis, level or, with `up`, the direction
// [du, dv] in which its steps rise from one end to the other
const FLOORS = [
  { at: [98.4, 100.3, 0, 3.4], up: [-1, 0] }, { at: [84, 98.4, 0, 5.4] }, { at: [89.4, 96.2, 5.4, 7.3], up: [0, -1] }, // the porch
  { at: [63.2, 84, 0, 10.7] }, { at: [59.6, 63.2, 0, 31.05] }, { at: [59.6, 63.2, 31.05, 33], up: [0, -1] }, // the court, the lane
  { at: [50.3, 58.05, 33, 39.6] }, { at: [58.05, 59.6, 34.5, 37.9], up: [-1, 0] }, { at: [51.7, 56.2, 39.6, 41.5], up: [0, -1] }
];
/** Height of the mosque's floors and steps at (x, z), or null beside them, for js/ground.js */
function fatehHeight(x, z) {
  const [u, w] = frameOf(x, z), v = Math.abs(w);
  if (u < 50 || u > 101 || v > 42) return null;
  for (const { at: [u0, u1, v0, v1], up } of FLOORS) {
    if (u < u0 || u > u1 || v < v0 || v > v1) continue;
    return up ? lerp(GROUND, FLOOR, up[0] ? (u1 - u) / (u1 - u0) : (v1 - v) / (v1 - v0)) : FLOOR;
  }
  return null;
}

// What one cannot walk through
function walls() {
  const list = [], box = (r, y0, y1) => list.push(outlineCollider(ringOf(r), y0, y1));
  const pair = (r, y0, y1) => { for (const s of both) box(mirrored(r, s), y0, y1); };
  box([0.2, 50.3, -25.75, 25.75], 0, 18);
  box([50.3, 59.6, -33, 33], 0, 14.5);
  box([6.2, 56.8, -22.6, 22.6], 14.5, 26);
  pair([6.9, 50.3, 25.75, 38.7], 0, 9.3);
  pair([13, 44, 22.6, 28.6], 9.3, 25.6);
  pair(WING, 0, 12.5);
  pair([84, 87.1, 1.5, 10.6], 0, 12.5);
  pair([87.1, 88, 2.85, 10.6], 0, 12.5);
  box(PORCH, 12.4, 16);
  pair([88, 89.5, 5.4, 7.3], 0, 12.4);
  pair([96.1, 98.4, 3.35, 7.3], 0, 12.4);
  pair([98.4, 100.3, 3.35, 5.35], 0, 15.7);
  // The gateways, round the room inside
  pair([48.3, 50.3, 33, 39.7], 0, 15);
  pair([58, 59.6, 33, 34.6], 0, 15);
  pair([58, 59.6, 37.85, 39.7], 0, 15);
  pair([50.3, 51.8, 38.1, 41.5], 0, 15);
  pair([56.1, 58, 38.1, 41.5], 0, 15);
  pair(GATEWAY, 11, 15.4);
  const dome = P(28.5, 0);
  list.push(roundCollider(dome.x, dome.z, 11.6, 26, 38));
  for (const s of both) list.push(outlineCollider(ringOf(mirrored([6.85, 12.95, 32.55, 38.65], s)), 0, 64));
  for (const [u, v] of LAMPS) box([u - 0.2, u + 0.2, v - 0.2, v + 0.2], 0, 4);
  const { from, to } = FENCE, corners = [[from, -0.2], [to, -0.2], [to, 0.2], [from, 0.2]];
  list.push(outlineCollider(corners.map(([[x, z], d]) => ({ x, z: z + d })), 0, 2));
  return list;
}

/** The mosque, in slices (js/slices.js): { group, colliders, trees, bare, surfaces, update(elapsed, camera) } */
function* buildFateh(scene) {
  const f = new Stonework(CENTRE), near = new Stonework(CENTRE);
  near.casting = false;
  yield* prayerHall(f, near);
  yield;
  for (const s of both) {
    minaret(f, P(9.9, s * 35.6));
    flanks(f, near, s);
    wing(f, near, s);
    yield;
  }
  court(f, near);
  yield;
  porch(f, near);
  forecourt(f);
  yield;
  for (const [u, v] of LAMPS) lampPost(near, P(u, v));
  gardenWall(near);
  yield;
  const { group, update } = assemble('Fateh', CENTRE, { body: f, near }, fatehMaterial(), { detail: 260, far: 9000 });
  scene.add(group);
  // The forecourt has its own lamps and is otherwise empty
  const bare = [outlineCollider(FORECOURT.map(([x, z]) => ({ x, z })), GROUND, GROUND + 8)];
  return { group, colliders: walls(), update, trees: fatehGarden(), bare, surfaces: [{ height: fatehHeight, reach: () => 0 }] };
}

export { buildFateh, fatehHeight, P as fatehPoint };
