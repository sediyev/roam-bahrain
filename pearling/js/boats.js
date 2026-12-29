import * as THREE from 'three/webgpu';
import { KIND, Masonry, boxRing, lerp, look, outlineCollider, pt, ringOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// The pearling boats off the beach and on it: sambuk, batil, jalbut and the little mashuwah.
//
// What rests on a source: sizes, stems, sterns and rig follow Commander Rowand's "Sailing Craft of the Persian Gulf" and the
// boat builders' tables in Lorimer's Gazetteer (vol. I, appendix F, about 1905): masts of single trees raking about 15
// degrees forward, a main yard about as long as the boat, slung at a third of its length, two or three pairs of shrouds of
// coir, topsides dark with shark oil, the bottom white with grease and whitewash; and on a photograph of pearling boats at
// Bahrain of about 1911 (thick bleached gunwales, sails lashed to their yards or hanging from them, ropes and gear all over).
// What is a guess: the lines between those measures, all carving and colours of the ornament, and where the gear lies.
//
// A boat's own metres: x forward, y up from the water it floats in, z to starboard.

const NEAR = 115, STEP_BACK = 8; // metres to where the simple boats begin, and how much nearer the detailed ones come back

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const spread = (a, b, n) => range(n + 1, (i) => lerp(a, b, i / n));
const add = (p, q, k = 1) => [p[0] + q[0] * k, p[1] + q[1] * k, p[2] + q[2] * k];
const mix3 = (p, q, t) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t), lerp(p[2], q[2], t)];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((c) => c / l); };
/** How finely something is made: far off, as one walks past it, or `close`, for the boat one lives on */
const CLOSE = 2, detail = (fine, far, near, close = near) => (fine === CLOSE ? close : fine ? near : far);

// --- Surfaces: the colours are guesses from the photograph's greys and from what teak, coir and cotton look like ---------------

const WOOD = {
  topside: 0x4b3526, wale: 0x33241a, gunwale: 0x8d7d68, inside: 0x6e5036, rib: 0x5d432d, deck: 0x9a8466, beam: 0x6b4f36, stem: 0x432c1c,
  bottom: 0xcdc4ad, weed: 0x5b5a40, spar: 0x6c5a47, red: 0x5a3024, green: 0x3b4a42, lime: 0xc4baa4
};
const wood = (hex, extra = 0.3, shade = 1, use = 0) => look(hex, KIND.wood, { extra, shade, glow: use });
/** What a timber has been through, told in the last value of its colour (surfaces.js): planks caulked, nailed and oiled, a bottom smeared with tallow, a deck walked on, a rail held by hands */
const USED = { hull: 0.2, tallow: 0.4, deck: 0.6, rail: 0.8 };
const ROPE = look(0x94794f, KIND.rope, { extra: 0.15 }), TARRED = look(0x7a6242, KIND.rope, { extra: 0.42 });
const SPAR = look(WOOD.spar, KIND.pole, { extra: 0.3 }), POLE = look(0x8d7859, KIND.pole, { extra: 0.6 });
const CANVAS = look(0xb3a88c, KIND.cloth, { extra: 0.8, glow: 0.05 }), IRON = look(0x3b332c, KIND.metal, { extra: 0.95 });
const CLAY = look(0xb48a63, KIND.clay, { extra: 0.6 }), MAT = look(0xb79c62, KIND.matting, { extra: 0.4, glow: 0.2 });
const DARK = look(0x2a2018, KIND.dark);

// --- Lines ------------------------------------------------------------------------------------------------------------------------

/** A smooth function through [[x, y] ...] */
function curve(points) {
  const last = points.length - 1;
  const slope = points.map((_, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(last, i + 1)];
    return (b[1] - a[1]) / (b[0] - a[0]);
  });
  return (x) => {
    let i = 0;
    while (i < last - 1 && x > points[i + 1][0]) i++;
    const [x0, y0] = points[i], [x1, y1] = points[i + 1], h = x1 - x0, t = clamp((x - x0) / h), u = 1 - t;
    return y0 * (1 + 2 * t) * u * u + slope[i] * h * t * u * u + y1 * t * t * (3 - 2 * t) - slope[i + 1] * h * t * t * u;
  };
}

/** A smooth line through [[x, y] ...], by the part 0 .. 1 of its length. x and y by themselves too, and `rise`: 0 .. 1 from its first y to its last */
function path(points) {
  const along = points.reduce((o, p, i) => (o.push(i ? o[i - 1] + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0), o), []);
  const all = along[along.length - 1], [x, y] = [0, 1].map((k) => curve(points.map((p, i) => [along[i] / all, p[k]]))), y0 = y(0), high = y(1) - y0;
  return Object.assign((s) => [x(s), y(s)], { x, y, rise: (s) => (y(s) - y0) / high });
}

/**
 * The planking between keel, stem, stern and gunwale. t runs along the strakes from stern (0) to stem (1), s up the frames
 * from the keel (0) to the gunwale (1), so that the strakes gather at the stem as planks do.
 */
class Hull {
  constructor({ stem, stern, sheer, half, section, fine = 1.3 }) {
    this.stem = path(stem);
    this.stern = path(stern);
    this.sheer = curve(sheer);
    this.half = curve(half);
    this.section = path(section);
    this.beam = Math.max(...half.map((p) => p[1]));
    this.fine = fine; // how much sooner the lower strakes draw in towards the ends
    this.keel = [stern[0][1], stem[0][1]];
    this.girth = this.beam + this.sheer(0.5) - stem[0][1]; // near enough, to share out the strakes
  }

  x(t, s) { return lerp(this.stern.x(s), this.stem.x(s), t); }

  y(t, s) {
    const foot = lerp(...this.keel, t), back = 1 - ease(0, 0.42, t), front = ease(0.6, 1, t);
    const up = this.stern.rise(s) * back + this.stem.rise(s) * front + this.section.y(s) * (1 - back - front);
    return foot + (this.sheer(t) - foot) * up;
  }

  z(t, s) {
    const n = clamp(this.half(t) / this.beam);
    return Math.max(0.045, this.beam * this.section.x(s) * Math.pow(n, 1 + this.fine * (1 - s)));
  }

  at(t, s, side = 1) { return [this.x(t, s), this.y(t, s), this.z(t, s) * side]; }

  /** Outwards */
  normal(t, s, side = 1) {
    const e = 0.004, a = this.at(clamp(t - e), s), b = this.at(clamp(t + e), s), c = this.at(t, clamp(s - e)), d = this.at(t, clamp(s + e));
    const n = unit(cross(add(b, a, -1), add(d, c, -1)));
    return [n[0], n[1], n[2] * side];
  }

  /** The s at which frame t reaches height y */
  level(t, y) {
    let lo = 0, hi = 1;
    if (this.y(t, 0) >= y) return 0;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (this.y(t, mid) < y) lo = mid; else hi = mid;
    }
    return hi;
  }

  /** The t of the frame that passes x at height y */
  frame(x, y) {
    let s = 0.8, t = 0;
    for (let i = 0; i < 7; i++) {
      t = clamp((x - this.stern.x(s)) / (this.stem.x(s) - this.stern.x(s)));
      s = this.level(t, y);
    }
    return t;
  }

  /** Half the width inside the planking */
  inside(x, y) {
    const t = this.frame(x, y);
    return Math.max(0.02, this.z(t, this.level(t, y)) - 0.07);
  }

  /** The gunwale's height at x */
  rail(x) { return this.sheer(this.frame(x, 9)); }
}

// --- Faces ------------------------------------------------------------------------------------------------------------------------

/** Rows of points with their normals; `paint` a surface or (i, j) => one, `at` (i, j) => [u, v]. The normals say where the front is */
function surface(m, rows, normals, paint, at) {
  const C = rows[0].length, first = m.position.length / 3, one = typeof paint === 'function' ? paint : () => paint;
  rows.forEach((row, i) => row.forEach((p, j) => m.vertex(p, normals[i][j], one(i, j), ...at(i, j))));
  let facing = 0;
  const cells = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    for (let j = 0; j + 1 < C; j++) {
      cells.push([i * C + j, i * C + j + 1, (i + 1) * C + j + 1, (i + 1) * C + j]);
      facing += dot(cross(add(rows[i][j + 1], rows[i][j], -1), add(rows[i + 1][j], rows[i][j], -1)), normals[i][j]);
    }
  }
  for (const [a, b, c, d] of cells) {
    if (facing > 0) { m.triangle(first + a, first + b, first + c); m.triangle(first + a, first + c, first + d); } else {
      m.triangle(first + a, first + c, first + b);
      m.triangle(first + a, first + d, first + c);
    }
  }
}

/** Part of the planking between the girths low(t) and high(t), on both sides; into: how far inside it lies (then it looks inwards) */
function strakes(m, hull, ts, low, high, n, paint, { boards = 1, into = 0 } = {}) {
  const f = (v, t) => (typeof v === 'function' ? v(t) : v);
  for (const side of [1, -1]) {
    const S = ts.map((t) => spread(f(low, t), f(high, t), n));
    const N = range(n + 1, (i) => ts.map((t, j) => hull.normal(t, S[j][i], side)));
    const P = range(n + 1, (i) => ts.map((t, j) => {
      const p = add(hull.at(t, S[j][i], side), N[i][j], -into);
      return into && p[2] * side < 0.012 ? [p[0], p[1], 0.012 * side] : p;
    }));
    const facing = into ? N.map((row) => row.map((v) => v.map((c) => -c))) : N;
    const colour = typeof paint === 'function' ? (i, j) => paint(ts[j], S[j][i], P[i][j]) : paint;
    surface(m, P, facing, colour, (i, j) => [S[j][i] * boards + (side > 0 ? 0 : 40), P[i][j][0] + 20]);
  }
}

/**
 * A timber of one section drawn along `points`; out, up: its two axes at each point (or one for all). The section is an open
 * line of [out, up], its corners hard, its front away from `core`
 */
function moulding(m, points, out, up, section, s, core = [0, 0]) {
  const axis = (v, i) => (Array.isArray(v[0]) ? v[i] : v);
  let along = 0;
  const v = points.map((p, i) => (along += i ? Math.hypot(...add(p, points[i - 1], -1)) : 0));
  for (let k = 0; k + 1 < section.length; k++) {
    const [a, b] = [section[k], section[k + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let n = [(b[1] - a[1]) / l, (a[0] - b[0]) / l];
    if (n[0] * (a[0] + b[0] - 2 * core[0]) + n[1] * (a[1] + b[1] - 2 * core[1]) < 0) n = [-n[0], -n[1]];
    const line = (q) => points.map((p, i) => add(add(p, axis(out, i), q[0]), axis(up, i), q[1]));
    const N = points.map((_, i) => unit(add(add([0, 0, 0], axis(out, i), n[0]), axis(up, i), n[1])));
    surface(m, [line(a), line(b)], [N, N], s, (i, j) => [k + 0.12 + i * 0.76, v[j]]);
  }
}

/** A squared timber from a to b, w across and h along `up` */
function beam(m, a, b, w, h, s, { up = [0, 1, 0], ends = true, boards = 1 } = {}) {
  const way = add(b, a, -1), l = Math.hypot(...way), d = unit(way), side = unit(cross(d, up)), top = unit(cross(side, d));
  const c = (p, i, j) => add(add(p, side, i * w / 2), top, j * h / 2);
  const long = (p, q, r, t, n, k) => m.face3([p, q, r, t], n, s, [[0.1, 0], [0.1, l], [k - 0.1, l], [k - 0.1, 0]]);
  long(c(a, -1, 1), c(b, -1, 1), c(b, 1, 1), c(a, 1, 1), top, boards);
  long(c(a, -1, -1), c(b, -1, -1), c(b, 1, -1), c(a, 1, -1), top.map((v) => -v), boards);
  for (const e of [1, -1]) long(c(a, e, -1), c(b, e, -1), c(b, e, 1), c(a, e, 1), side.map((v) => v * e), 1);
  if (!ends) return;
  for (const [p, e] of [[a, -1], [b, 1]]) {
    m.face3([c(p, -1, -1), c(p, 1, -1), c(p, 1, 1), c(p, -1, 1)], d.map((v) => v * e), s, [[0.1, 0], [0.9, 0], [0.9, 0.2], [0.1, 0.2]]);
  }
}

/** A board cut to the outline [[x, y] ...] that stands fore and aft amidships, `thick` through; grain: its bearing in radians */
function board(m, outline, thick, s, { grain = 0, wide = 0.3 } = {}) {
  const c = Math.cos(grain), d = Math.sin(grain), at = outline.map(([x, y]) => [(y * c - x * d + 9) / wide, x * c + y * d + 20]), h = thick / 2;
  const line = outline.map(([x, y]) => new THREE.Vector2(x, y)), cut = THREE.ShapeUtils.triangulateShape(line, []);
  for (const e of [1, -1]) m.sheet(outline.map(([x, y]) => [x, y, e * h]), cut, [0, 0, e], s, at);
  const turn = Math.sign(THREE.ShapeUtils.area(line));
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, n = [(q[1] - p[1]) / l * turn, (p[0] - q[0]) / l * turn, 0];
    m.face3([[...p, -h], [...q, -h], [...q, h], [...p, h]], n, s, [[0.1, 0], [0.1, l], [0.9, l], [0.9, 0]]);
  });
}

/** The outline of a board with a smooth edge up through `front` and back down through `back` */
const cutout = (front, back, n = 8) => [...spread(0, 1, n).map(path(front)), ...spread(0, 1, n).map(path(back))];

/** A rope from a to b that hangs `sag` metres through */
const rope = (m, a, b, { sag = 0, r = 0.014, n = sag ? 7 : 1, sides = 4, s = ROPE } = {}) => m.tube(spread(0, 1, n).map((t) => {
  const p = mix3(a, b, t);
  return [p[0], p[1] - sag * 4 * t * (1 - t), p[2]];
}), r, sides, s, { caps: false });

let aboard = 1; // how much rounder everything is made aboard the boat one sails on oneself, where one sits an arm's length away
/** Rope coiled down on the deck */
function coil(m, [x, y, z], r, turns, rand, s = ROPE) {
  const per = aboard > 1 ? (PHONE ? 14 : 26) : 9, n = turns * per, start = rand() * 6;
  m.tube(range(n + 1, (i) => {
    const t = i / per, a = start + t * Math.PI * 2, q = r * (1 - 0.16 * (t % 2)) * (1 + 0.05 * Math.sin(a * 0.5 + start));
    return [x + Math.cos(a) * q, y + 0.018 + 0.024 * t + 0.008 * Math.sin(a * 1.7), z + Math.sin(a) * q * 0.9];
  }), 0.018, aboard > 1 ? (PHONE ? 5 : 8) : 4, s);
}
const sides = (n) => Math.round(n * (PHONE ? 1 : aboard));

/** Turns of rope round a spar: one or two are a rope, more a band whose corded surface shows them */
function lashing(m, at, way, r, turns, s = ROPE) {
  const d = unit(way), side = unit(cross(d, [0.02, 1, 0.01])), up = cross(side, d);
  const round = (a, q, along) => add(add(add(at, d, along), side, Math.cos(a) * q), up, Math.sin(a) * q);
  if (turns < 2) {
    m.tube(range(Math.round(turns * 7) + 1, (i) => round(i / 7 * Math.PI * 2, r, (i / 7 - turns / 2) * 0.034)), 0.015, 3, s, { caps: false });
    return;
  }
  // (round a mast it needs more sides than round a yard, and must stand clear of the wood on the flats between its corners, or the mast looks through it in patches)
  const big = r > 0.12, n = !PHONE ? (big ? 14 : 8) : big ? 12 : aboard > 1 ? 8 : 6, out = big ? r / Math.cos(Math.PI / n) + 0.004 : r, rows = big && !PHONE ? [[-0.5, -0.03], [-0.47, 0], [0, 0.01], [0.47, 0], [0.5, -0.03]] : [[-0.5, 0], [0, 0.016], [0.5, 0]];
  const P = rows.map(([e, lift]) => range(n + 1, (k) => round(k / n * Math.PI * 2, out + lift, e * turns * 0.036)));
  surface(m, P, P.map(() => range(n + 1, (k) => add(round(k / n * Math.PI * 2, 1, 0), at, -1))), s, (i, j) => [(rows[i][0] + 0.5) * turns, j / n * r * 6]);
}

/** A pulley block */
const block = (m, [x, y, z], r) => {
  m.lathe(x, z, [[0.01, y - r * 1.5], [r * 0.8, y - r * 0.8], [r * 0.8, y + r * 0.8], [0.01, y + r * 1.5]], 6, wood(0x4a3422, 0.4));
};

// --- Sails and spars -----------------------------------------------------------------------------------------------------------

/** A sail rolled up under its yard: a long sausage of cloth, twisted and tied round every metre. yard: q (0 .. 1) => point */
function furled(m, yard, from, to, r, rand, fine) {
  const length = Math.hypot(...add(yard(to), yard(from), -1)), bays = Math.round(length / (fine ? 0.95 : 2.4)), sides = fine ? (r > 0.18 ? 14 : 10) : 5;
  const steps = fine ? [0, 0.12, 0.38, 0.66, 0.88] : [0, 0.5], swell = range(bays + 1, () => 0.6 + rand() * 0.7), twist = rand() * 6, spiral = 7 + rand() * 5;
  const taper = (q) => 0.4 + 0.6 * Math.pow(Math.sin(Math.PI * clamp(q * 0.93 + 0.05)), 0.55), rows = [], dim = [], qs = [];
  for (let b = 0; b < bays; b++) for (const k of steps) qs.push([(b + k) / bays, b, k]);
  qs.push([1, bays - 1, 1]);
  for (const [q, b, k] of qs) {
    const p = yard(lerp(from, to, q)), full = Math.pow(Math.sin(Math.PI * k), 0.5), thick = r * taper(q) * (0.74 + 0.26 * full * swell[b]);
    // Its weight hangs under the yard; the folds run along it and wind slowly round. (crease: 0 in the bottom of a fold .. 1)
    const crease = range(sides, (j) => (fine ? Math.pow(Math.abs(Math.sin(j / sides * Math.PI * 5 + q * spiral + twist + b * 0.35)), 0.7) : 0.8));
    dim.push(crease);
    rows.push(range(sides + 1, (j) => {
      const a = j / sides * Math.PI * 2, fold = 0.74 + 0.32 * crease[j % sides] + 0.09 * full * Math.sin(a * 2 - q * 31 + b * 2.4);
      return [p[0], p[1] - 0.05 - thick * (0.75 + 0.3 * full * swell[b]) + Math.sin(a) * thick * 1.15 * fold, p[2] - Math.cos(a) * thick * 0.95 * fold];
    }));
  }
  // (their front: away from the middle of each ring)
  const N = rows.map((row, i) => row.map((_, j) => {
    const J = (d) => (j + d + sides) % sides, A = rows[Math.min(rows.length - 1, i + 1)], B = rows[Math.max(0, i - 1)];
    const n = unit(cross(add(row[J(1)], row[J(-1)], -1), add(A[j], B[j], -1))), mid = row.slice(0, sides).reduce((o, p) => add(o, p, 1 / sides), [0, 0, 0]);
    return dot(n, add(row[j], mid, -1)) < 0 ? n.map((v) => -v) : n;
  }));
  const cloths = spread(0.45, 1, 4).map((shade) => look(0xb3a88c, KIND.cloth, { extra: 0.8, shade }));
  surface(m, rows, N, (i, j) => cloths[Math.round(dim[i][j % sides] * 4)], (i, j) => [j / sides * r * 6, qs[i][0] * length]);
  if (!fine) return;
  for (let b = 0; b <= bays; b++) {
    const q = lerp(from, to, b / bays), e = 0.004, p = yard(q), thick = r * taper(b / bays) * 0.74;
    lashing(m, [p[0], p[1] - thick * 0.55, p[2]], add(yard(q + e), yard(q - e), -1), thick * 1.25 + 0.035, 1, TARRED);
  }
}

/** Slack canvas that has come out of its lashings and hangs in folds from the yard between q0 and q1, as in the photograph */
function hanging(m, yard, q0, q1, drop, rand) {
  const n = 15, rows = 5, turn = rand() * 6, P = range(rows + 1, (i) => range(n, (j) => {
    const v = i / rows, u = j / (n - 1), gather = lerp(1, 0.42, Math.pow(v, 0.7)), p = yard(lerp(q0, q1, 0.35 + (u - 0.35) * gather));
    const deep = Math.sin(u * 21 + turn + v) * (0.03 + 0.1 * v) + Math.sin(u * 9 + turn) * 0.06 * v;
    return [p[0], lerp(p[1] - 0.06, yard(lerp(q0, q1, 0.35))[1] - drop * (0.8 + 0.25 * Math.sin(u * 5 + turn)), Math.pow(v, 1.15)), p[2] + deep];
  }));
  m.skin(P, CANVAS, { both: true, back: look(0x9d9279, KIND.cloth, { extra: 0.8 }) });
}

/**
 * A sail drawing or hung out to dry, between its yard (q0 .. q1), the tack and the clew: strips of cotton 18 inches wide
 * (Lorimer), sewn together along the after edge, each a little different in colour
 */
function spreadSail(m, yard, q0, q1, tack, clew, belly, rand, fine) {
  const foot = Math.hypot(...add(tack, clew, -1)), strips = fine ? Math.round(foot / 0.46) : 5, down = fine ? 9 : 4;
  const P = (u, v) => {
    const p = mix3(yard(lerp(q0, q1, u)), mix3(tack, clew, u), v), round = Math.sin(Math.PI * Math.pow(u, 0.8)) * Math.sin(Math.PI * Math.pow(v, 0.75));
    return [p[0], p[1] + Math.sin(Math.PI * u) * Math.pow(v, 6) * 0.35, p[2] + belly * round];
  };
  const N = (u, v) => {
    const e = 0.01, a = P(clamp(u - e), v), b = P(clamp(u + e), v), c = P(u, clamp(v - e)), d = P(u, clamp(v + e));
    return unit(cross(add(b, a, -1), add(d, c, -1)));
  };
  for (let k = 0; k < strips; k++) {
    const age = rand(), cloth = look([0xd9ceb4, 0xd2c5a6, 0xcabd9f, 0xddd4be][Math.floor(age * 4)], KIND.cloth, { extra: 0.55, glow: 0.42 });
    const us = [k / strips, (k + 1) / strips], vs = spread(0, 1, down);
    for (const e of [1, -1]) {
      const casting = m.casting;
      m.casting = casting && e > 0;
      surface(m, vs.map((v) => us.map((u) => add(P(u, v), N(u, v), e * 0.004))), vs.map((v) => us.map((u) => N(u, v).map((c) => c * e))), cloth,
        (i, j) => [us[j] * foot, vs[i] * 9]);
      m.casting = casting;
    }
    if (fine && k) m.tube(vs.map((v) => P(k / strips, v)), 0.007, 3, look(0xb3a586, KIND.cloth, { extra: 0.6 }), { caps: false });
  }
  const edge = (f) => m.tube(spread(0, 1, fine ? 12 : 3).map(f), 0.02, fine ? 4 : 3, ROPE, { caps: false });
  edge((t) => P(t, 1));
  edge((t) => P(1, t));
  edge((t) => P(0, t));
}

/**
 * A mast with its yard, sail and ropes. foot, head: [x, y]; yard: its length; set: 'lowered' (along the deck, its after
 * end on a crutch), 'hoisted' (hauled half up, the sail still lashed), 'set', 'none' or 'live' (no more than the mast and its
 * halyard: all that moves under sail is made by vessel.js); tack, clew: [x, y] where the sail's
 * corners are made fast; shrouds: the x of their feet; tackle: [x, y] of the lower halyard block
 */
function rig(m, hull, { foot, head, radius, yard: length, set, tack, clew, crutch, shrouds, tackle, side = 1 }, rand, fine) {
  const tall = head[1] - foot[1], onMast = (y) => [lerp(foot[0], head[0], (y - foot[1]) / tall), y, 0], way = unit([head[0] - foot[0], tall, 0]);
  const crook = fine ? 0.05 : 0; // (a mast is one tree, trimmed)
  m.tube(spread(0, 1, detail(fine, 1, 6, 12)).map((t) => {
    const p = onMast(lerp(foot[1], head[1], t));
    return [p[0] + Math.sin(t * 4.2) * crook, p[1], Math.sin(t * 5.1) * crook * 0.7];
  }), (t) => radius * lerp(1, 0.62, t), detail(fine, 5, 10, 16), SPAR);
  const top = add([head[0], head[1], 0], way, -0.35);
  if (fine) {
    // The thicker head with the sheave in it, through which the halyard runs
    m.tube([add(top, way, -0.2), add(top, way, 0.3), add(top, way, 0.42)], (t) => radius * (t > 0.9 ? 0.5 : 0.86), 8, SPAR);
    lashing(m, onMast(foot[1] + 1.15), way, radius * 1.02 + 0.01, 4, TARRED);
  }
  const r = fine ? 0.02 : 0.028, sides = fine ? 4 : 3;
  if (set !== 'live') shrouds.forEach((x, i) => {
    for (const e of [1, -1]) {
      const y = hull.rail(x), z = hull.inside(x, y) + 0.05, low = [x, y + 0.62, z * e * 0.93], a = add(top, [0, -0.12 * i, 0.06 * e]);
      rope(m, a, fine ? low : [x, y, z * e], { r, sides, s: TARRED });
      if (!fine) continue;
      block(m, low, 0.055);
      for (const d of [-0.05, 0.05]) rope(m, low, [x + d, y - 0.12, z * e], { r: 0.011, sides: 3 });
      lashing(m, [x, y - 0.03, z * e], [1, 0, 0], 0.1, 2);
    }
  });
  // The halyard: a pendant from the sheave down to a treble block, which stays the mast from aft
  const [hx, hy, hz = 0] = tackle, upper = mix3(top, [hx, hy, hz], set === 'lowered' ? 0.35 : 0.72), lower = [hx, hy + 0.25, hz];
  rope(m, top, fine ? upper : lower, { r: r * 1.15, sides, s: TARRED });
  if (fine) {
    block(m, upper, radius * 0.75);
    block(m, lower, radius * 0.75);
    for (const d of [-0.05, -0.017, 0.017, 0.05]) rope(m, add(upper, [0, -0.08, d]), add(lower, [0, 0.08, d]), { r: 0.011, sides: 3 });
  }
  if (set === 'none' || set === 'live') return;

  const off = side * (radius + 0.13), rests = [[tack[0] - 0.3, tack[1] + 0.1], crutch], slope = (rests[0][1] - crutch[1]) / (rests[0][0] - crutch[0]);
  let high = foot[1] + tall * (set === 'set' ? 0.92 : 0.56);
  if (set === 'lowered') for (let i = 0; i < 4; i++) high = crutch[1] + (onMast(high)[0] - crutch[0]) * slope;
  const sling = add(onMast(high), [0, 0, off]), third = set === 'lowered' ? (rests[0][0] - sling[0] + 0.5) / length : 0.34;
  const aim = set === 'set' ? unit([0.66, -0.8, 0]) : unit(add([rests[0][0], rests[0][1] + 0.2 * (set === 'hoisted'), off * 0.6], sling, -1));
  const droop = length * (set === 'lowered' ? 0.02 : 0.035);
  const yard = (q) => {
    const d = (third - q) * length;
    return [sling[0] + aim[0] * d, sling[1] + aim[1] * d - droop * Math.pow((q - third) * 1.5, 2), sling[2] + aim[2] * d];
  };
  // Two spars lashed together where they overlap, thinner towards the peak
  const thick = length * 0.0062;
  if (!fine) m.tube(spread(0, 1, 3).map(yard), (t) => thick * lerp(0.9, 0.5, t), 4, SPAR);
  else {
    m.tube(spread(0, 0.62, 6).map(yard), (t) => thick * lerp(0.72, 1, ease(0, 0.6, t)), 8, SPAR);
    m.tube(spread(0.38, 1, 6).map((q) => add(yard(q), [0, thick * 1.1, 0])), (t) => thick * lerp(0.95, 0.36, t), 8, SPAR);
    for (const q of [0.4, 0.46, 0.52, 0.58]) lashing(m, add(yard(q), [0, thick * 0.5, 0]), aim, thick * 1.75, 3, TARRED);
    // Coir matting where it chafes on the mast, and the rope that holds the two together
    m.tube([yard(third - 0.03), yard(third + 0.03)], thick * 1.5, 8, look(0x8f7a4e, KIND.matting, { extra: 0.7 }));
    for (const d of [-0.12, 0, 0.12]) {
      lashing(m, add(onMast(high + d), [0, 0, off * 0.45]), [way[0], way[1], 0.2 * d], Math.abs(off) * 0.55 + thick + 0.015, 1.2, TARRED);
    }
  }
  rope(m, top, add(sling, [0, 0.1, 0]), { r: r * 1.15, sides, s: TARRED });
  const atRail = (x, e) => [x, hull.rail(x), e * hull.inside(x, hull.rail(x))];
  if (set === 'set') {
    spreadSail(m, yard, 0.02, 0.96, [...tack, off * 0.4], [...clew, off * 2.2], side * length * 0.075, rand, fine);
    rope(m, [...clew, off * 2.2], atRail(clew[0] - 1.1, side), { r, sides });
  } else {
    furled(m, yard, 0.03, 0.93, length * 0.0165, rand, fine);
    if (fine && set === 'hoisted') hanging(m, yard, 0.1, 0.29, 1.5 + rand() * 0.5, rand);
    if (fine && set === 'lowered') hanging(m, yard, 0.5, 0.6, 0.55, rand);
    // The tack is made fast at the stem head
    rope(m, yard(0.02), [tack[0], tack[1] - 0.1, 0], { r, sides, sag: fine ? 0.08 : 0 });
  }
  // From the peak down to the poop
  if (set !== 'lowered') for (const e of fine ? [1, -1] : [1]) rope(m, yard(0.97), atRail(clew[0] - 0.6, e), { r: r * 0.85, sides: 3, sag: fine ? 0.5 : 0 });
  if (set === 'lowered' && fine) {
    const x = crutch[0], [, y, z] = yard(third + (sling[0] - x) / length), w = length * 0.005;
    for (const e of [1, -1]) beam(m, [x, hull.rail(x) - 0.4, z + e * 0.5], [x, y + 0.2, z - e * 0.14], w, w, wood(WOOD.beam, 0.6));
  }
}

// --- What a boat is made of -----------------------------------------------------------------------------------------------

/** Bottom, topsides, inner planking, keel, wales and gunwale */
function shell(m, hull, { white = 0.17, tint = WOOD.topside, boards, floor, timbers, stern, ornament }, fine) {
  const ts = spread(0, 1, detail(fine, 10, 25, 48)), wander = (t) => (fine ? 0.02 * Math.sin(t * 19) + 0.012 * Math.sin(t * 41 + 1) : 0);
  const line = (rise) => (t) => hull.level(t, white + rise * (1 + 14 * wander(t + 3)) + wander(t) + 0.16 * Math.pow(Math.abs(t - 0.45) * 2, 3));
  const count = boards ?? Math.round(hull.girth / 0.2), options = { boards: count };
  // Grease and whitewash, greyer and greener towards the keel and stained near the water
  strakes(m, hull, ts, 0, line(0), detail(fine, 2, 5, 7), (t, s, p) => {
    const old = clamp(0.3 + 0.5 * Math.sin(p[0] * 2.3 + s * 9) * Math.sin(p[0] * 0.9 + 1));
    return wood([0xc6c0b0, 0xbdb5a2, 0xaea791, 0x9f9983][Math.floor(clamp(old + (1 - s) * 0.5) * 3.99)], 0.1, 1, USED.tallow);
  }, options);
  strakes(m, hull, ts, line(0), line(0.09), 1, wood(WOOD.weed, 0.2), options);
  strakes(m, hull, ts, line(0.09), 1, detail(fine, 2, 4, 8), (t, s) => wood(tint, 0.05 + 0.5 * Math.pow(s, 3), 1, USED.hull), options);
  const deep = (t) => hull.level(t, floor - 0.05), bottom = hull.y(0.5, deep(0.5));
  strakes(m, hull, ts, deep, 1, detail(fine, 1, 3, 7), (t, s, p) => wood(WOOD.inside, 0.45, lerp(0.42, 1, ease(bottom, hull.sheer(t), p[1]))), { boards: count, into: 0.06 });

  const heavy = fine ? [[0.02, -0.07], [0.105, -0.045], [0.105, 0.045], [0.06, 0.085], [-0.105, 0.085], [-0.125, -0.05]] : [[0.1, -0.06], [0.1, 0.08], [-0.12, 0.08]];
  for (const e of [1, -1]) {
    // The thick gunwale, trodden and sat on until it is grey
    const level = ts.map((t) => { const n = hull.normal(t, 0.97, e); return unit([n[0], 0, n[2]]); });
    moulding(m, ts.map((t) => hull.at(t, 1, e)), level, [0, 1, 0], heavy, wood(WOOD.gunwale, 0.75, 1, USED.rail));
    if (!fine) continue;
    for (const s of ornament.wales) {
      const out = ts.map((t) => hull.normal(t, s, e)), up = out.map((n) => unit(cross(n, [e, 0, 0])));
      moulding(m, ts.map((t) => hull.at(t, s, e)), out, up, [[0, 0.06], [0.045, 0.045], [0.05, -0.04], [0, -0.055]], wood(WOOD.wale, 0.15), [-0.05, 0]);
    }
    // Frames show inside, roughly squared
    const frame = [[0, -0.045], [0.075, -0.04], [0.075, 0.04], [0, 0.045]];
    for (const t of timbers.flatMap(([a, b, n]) => spread(a, b, n))) {
      const S = spread(deep(t), 0.985, detail(fine, 2, 2, 6)), N = S.map((s) => hull.normal(t, s, e));
      moulding(m, S.map((s, i) => add(hull.at(t, s, e), N[i], -0.055)), N.map((v) => v.map((c) => -c)), [1, 0, 0], frame, wood(WOOD.rib, 0.35, 0.72));
    }
    if (ornament.strake) {
      // The painted strake under the gunwale: a row of teeth between two beads
      const [lo, hi, ground, teeth] = ornament.strake, out = (t) => hull.normal(t, (lo + hi) / 2, e), tt = spread(0, 0.985, 22), N = tt.map(out);
      const on = (t, s, off) => add(hull.at(t, s, e), out(t), off);
      surface(m, [lo, hi].map((s) => tt.map((t) => on(t, s, 0.012))), [N, N], wood(ground, 0.35), (i, j) => [i * 0.8 + 0.1, tt[j] * 14]);
      const count = Math.round((hull.stem(1)[0] - hull.stern(1)[0]) / 0.26), bite = wood(teeth, 0.5);
      for (let k = 0; k < count; k++) {
        const t = (q) => (k + q) / count * 0.985, a = lerp(lo, hi, 0.12), b = lerp(lo, hi, 0.86);
        const tooth = [on(t(0.06), a, 0.018), on(t(0.94), a, 0.018), on(t(0.5), b, 0.018)];
        m.face3(tooth, out(t(0.5)), bite, [[0.1, 0], [0.1, 0.2], [0.8, 0.1]]);
      }
      for (const s of [lo, hi]) {
        moulding(m, tt.map((t) => hull.at(t, s, e)), N, [0, 1, 0], [[0, 0.024], [0.028, 0.004], [0, -0.024]], wood(WOOD.wale, 0.3), [-0.05, 0]);
      }
    }
  }
  // Sternpost, keel and stem in one line, standing out from the planks
  const n = detail(fine, 3, 9, 18), up = spread(0, 1, n), post = up.map((q) => hull.stern(q * stern)).reverse(), bow = up.map((q) => hull.stem(q));
  const spine = [...post, ...bow], outward = spine.map((p, i) => {
    const a = spine[Math.max(0, i - 1)], b = spine[Math.min(spine.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[1] - a[1]) / l, (a[0] - b[0]) / l, 0];
  });
  const timber = [[-0.12, 0.075], [0.13, 0.065], [0.13, -0.065], [-0.12, -0.075]], limed = (i, j) => wood(spine[j][1] < white + 0.05 ? 0xb5ad93 : WOOD.stem, 0.2);
  moulding(m, spine.map((p) => [...p, 0]), outward, [0, 0, 1], timber, limed);
}

/** A planked deck from x0 to x1 at the height y(x), from side to side; its fore and after edges closed by beams */
function deck(m, hull, x0, x1, y, fine, { s = wood(WOOD.deck, 0.65, 1, USED.deck), edges = [1, 1], camber = 0.05 } = {}) {
  const f = typeof y === 'function' ? y : () => y, xs = spread(x0, x1, fine ? Math.max(3, Math.round((x1 - x0) / 0.5)) : 2), n = fine ? 4 : 2;
  const P = xs.map((x) => { const h = hull.inside(x, f(x)); return spread(-1, 1, n).map((k) => [x, f(x) + camber * (1 - k * k), k * h]); });
  surface(m, P, P.map((row) => row.map(() => [0, 1, 0])), s, (i, j) => [P[i][j][2] / 0.17 + 30, P[i][j][0] + 20]);
  if (!fine) return;
  for (const x of [x0, x1].filter((_, i) => edges[i])) {
    const h = hull.inside(x, f(x)), low = f(x) - 0.05;
    beam(m, [x, low, -h], [x, low, h], 0.13, 0.17, wood(WOOD.beam, 0.4));
  }
}

/** What closes the space under a deck, seen from the hold: dark between a few posts. way: 1 looks forward, -1 aft */
function gloom(m, hull, x, y0, y1, way, posts = 2) {
  const ys = spread(y0, y1, 3), P = ys.map((y) => { const h = hull.inside(x, y); return [[x, y, -h], [x, y, h]]; });
  surface(m, P, P.map(() => [[way, 0, 0], [way, 0, 0]]), DARK, (i, j) => [i, j]);
  for (const k of spread(-1, 1, posts + 1).slice(1, -1)) {
    const z = k * hull.inside(x, y1), front = x + way * 0.05;
    beam(m, [front, y0, z], [front, y1, z], 0.09, 0.08, wood(WOOD.beam, 0.4, 0.8), { up: [1, 0, 0] });
  }
}

/** The flat stern: planks across it, following its rake */
function transom(m, hull, tint, fine) {
  const S = spread(0, 1, fine ? 12 : 4), P = S.map((s) => { const [x, y, z] = hull.at(0, s); return spread(-1, 1, 4).map((k) => [x - 0.015, y, z * k]); });
  const N = S.map((s) => { const a = hull.stern(clamp(s - 0.02)), b = hull.stern(clamp(s + 0.02)); return unit([a[1] - b[1], b[0] - a[0], 0]); });
  surface(m, P, N.map((n) => range(5, () => n)), (i, j) => (P[i][j][1] < 0.12 ? wood(0xbdb59b, 0.25, 1, USED.tallow) : wood(tint, 0.25, 1, USED.hull)), (i, j) => [P[i][j][1] / 0.21 + 20, P[i][j][2] + 9]);
  if (!fine) return;
  // Its inside, over the deck, with three timbers up it
  const into = (p, n, d) => add(p, n, -d), I = P.map((row, i) => row.map((p) => into(p, N[i], 0.075)));
  surface(m, I, N.map((n) => range(5, () => n.map((v) => -v))), wood(WOOD.inside, 0.55), (i, j) => [P[i][j][1] / 0.21 + 40, P[i][j][2] + 9]);
  const inner = S.map((_, i) => i).filter((i) => P[i][0][1] > hull.stern(1)[1] * 0.45);
  for (const k of [-0.62, 0, 0.62]) {
    moulding(m, inner.map((i) => { const p = into(P[i][2], N[i], 0.075); return [p[0], p[1], P[i][4][2] * k]; }), inner.map((i) => N[i].map((v) => -v)), [0, 0, 1],
      [[0, -0.05], [0.08, -0.045], [0.08, 0.045], [0, 0.05]], wood(WOOD.rib, 0.45, 0.85));
  }
}

/** A point on the raking stern at height y, `out` metres behind it */
const onStern = (hull, y, z, out = 0.02) => { const s = hull.level(0, y), [x] = hull.stern(s); return [x - out, y, z]; };

/** An oar: a pole with a small blade tied to its end */
function oar(m, a, b, rand) {
  const d = unit(add(b, a, -1)), l = Math.hypot(...add(b, a, -1));
  m.tube([a, add(a, d, l * 0.5), add(b, d, -0.25)], (t) => lerp(0.032, 0.024, t), 5, look(0x7c6a50, KIND.pole, { extra: 0.35 }));
  const tilt = (rand() - 0.5) * 0.5;
  beam(m, add(b, d, -0.75), add(b, [0, 0.03, 0]), 0.2, 0.025, wood(0x8b7355, 0.7), { up: unit([0, 0.35 + tilt, 1]) });
}

/** `count` long oars a side, stowed along the rail from about x0 to x1 */
function oars(m, hull, count, x0, x1, rand) {
  for (const e of [1, -1]) {
    for (let k = 0; k < count; k++) {
      const end = (x) => [x + (rand() - 0.5) * 0.5, hull.rail(x) + 0.13 + 0.05 * (k % 2), e * (hull.inside(x, hull.rail(x)) - 0.05 - 0.095 * k)];
      oar(m, end(x0), end(x1), rand);
    }
  }
}

/** A big jar for drinking water, an open cask, a basket of dates, a rolled mat, a sinker stone, a sack: from the photograph and Lorimer's lists */
const GEAR = {
  jar: (m, x, y, z) => {
    const form = [[0.1, 0], [0.2, 0.16], [0.23, 0.3], [0.17, 0.46], [0.08, 0.54], [0.1, 0.6], [0.07, 0.6]];
    m.lathe(x, z, form.map(([r, h]) => [r, y + h]), sides(11), CLAY, { ribs: 1.4 });
  },
  cask: (m, x, y, z) => {
    const form = [[0.24, 0], [0.29, 0.2], [0.3, 0.35], [0.26, 0.62], [0.23, 0.62], [0.22, 0.5]];
    m.lathe(x, z, form.map(([r, h]) => [r, y + h]), sides(14), wood(0x6a4c31, 0.35), { ribs: 14, hard: true });
    for (const h of [0.12, 0.5]) m.lathe(x, z, [[0.292, y + h - 0.02], [0.3, y + h], [0.29, y + h + 0.03]], sides(14), IRON, { ribs: 2 });
    m.lathe(x, z, [[0.01, y + 0.5], [0.23, y + 0.5]], sides(14), look(0x2c3a38, KIND.plain, { extra: 1 }), { inside: true });
  },
  basket: (m, x, y, z) => {
    const form = [[0.17, 0], [0.24, 0.12], [0.25, 0.26], [0.22, 0.27], [0.21, 0.2]];
    m.lathe(x, z, form.map(([r, h]) => [r, y + h]), sides(11), look(0xa08350, KIND.basket, { extra: 0.15 }), { ribs: 1.5 });
    // (a plait sewn round the rim)
    if (aboard > 1) { const n = sides(12); m.tube(range(n + 1, (i) => [x + Math.cos(i / n * Math.PI * 2) * 0.238, y + 0.268 + 0.006 * Math.sin(i * 1.9), z + Math.sin(i / n * Math.PI * 2) * 0.238]), 0.017, PHONE ? 4 : 7, look(0xb0945e, KIND.rope), { caps: false }); }
    m.lathe(x, z, [[0.215, y + 0.2], [0.1, y + 0.25], [0.01, y + 0.26]], sides(9), look(0x4b2b1a, KIND.plain, { extra: 0.5 }));
  },
  mat: (m, x, y, z, a) => {
    const c = Math.cos(a) * 0.8, d = Math.sin(a) * 0.8;
    // (round, a little pressed, and one sees at its ends how it is rolled)
    m.tube(range(9, (i) => { const t = i / 4 - 1; return [x + c * t, y + 0.09 + 0.004 * Math.sin(i * 2.1 + a), z + d * t]; }), (t) => 0.09 + 0.003 * Math.sin(t * 23), 22, MAT);
    for (const e of [1, -1]) m.tube(range(40, (i) => { const b = i / 39 * Math.PI * 7, r = 0.012 + 0.071 * i / 39, w = Math.cos(b) * r; return [x + c * 1.006 * e - w * Math.sin(a), y + 0.09 + Math.sin(b) * r, z + d * 1.006 * e + w * Math.cos(a)]; }), 0.0042, 4, MAT);
  },
  stone: (m, x, y, z) => {
    m.lathe(x, z, [[0.01, y], [0.08, y + 0.02], [0.09, y + 0.1], [0.05, y + 0.2], [0.01, y + 0.22]], sides(7), look(0x8c8474, KIND.plain, { extra: 0.55 }));
  },
  sack: (m, x, y, z, a) => m.skin(range(8, (i) => range(sides(16) + 1, (j) => {
    // (tied up at one end, pressed flat by its weight, its seams drawn in)
    const b = j / sides(16) * Math.PI * 2, r = [0.23, 0.29, 0.305, 0.29, 0.25, 0.18, 0.09, 0.01][i] * (1 + 0.045 * Math.sin(b * 3 + a * 5) + 0.03 * Math.sin(b * 7 + i));
    const u = Math.cos(b) * r * 1.35, w = -Math.sin(b) * r * (1 - 0.18 * Math.cos(b)), up = [0, 0.05, 0.11, 0.18, 0.235, 0.275, 0.295, 0.3][i];
    return [x + u * Math.cos(a) - w * Math.sin(a), y + up * (1 + 0.1 * Math.sin(b * 2 + a)), z + u * Math.sin(a) + w * Math.cos(a)];
  })), look(0xb09c74, KIND.cloth, { extra: 0.95 }), { closed: true }),
  // Old sailcloth and nets thrown down in a heap
  heap: (m, x, y, z, a, wide = 0.9) => m.skin(range(9, (i) => range(27, (j) => {
    const b = j / 26 * Math.PI * 2, t = i / 8, r = Math.pow(1 - t, 0.75) * wide * (1 + 0.13 * Math.sin(b * 3 + a) + 0.08 * Math.sin(b * 5 + t * 5)) + 0.01;
    // Folds run down it, deeper towards the foot
    const u = Math.cos(b) * r, w = -Math.sin(b) * r * 0.62, up = 0.34 * Math.sin(t * 1.5) * (1 + 0.25 * Math.sin(b * 2 + a + t * 3)) + 0.035 * Math.sin(b * 9 + t * 7 + a) * Math.sin(t * 3.1);
    return [x + u * Math.cos(a) - w * Math.sin(a), y + up, z + u * Math.sin(a) + w * Math.cos(a)];
  })), look(0x8f866f, KIND.cloth, { extra: 1 }), { closed: true }),
  // The hearth: a box of sand with three stones, a pot over the ash
  hearth: (m, x, y, z, a) => {
    m.box(x, z, a, 0.46, 0.34, y, y + 0.34, wood(0x5c4530, 0.5), { top: look(0xa89878, KIND.plain) });
    const stone = [[0.06, 0.33], [0.07, 0.39], [0.01, 0.46]], pot = [[0.07, 0.45], [0.16, 0.5], [0.17, 0.6], [0.13, 0.68], [0.15, 0.71], [0.12, 0.66], [0.01, 0.65]];
    for (const k of [0, 2.1, 4.2]) m.lathe(x + Math.cos(k) * 0.15, z + Math.sin(k) * 0.15, stone.map(([r, h]) => [r, y + h]), 6, look(0x4a443c, KIND.plain));
    m.lathe(x, z, pot.map(([r, h]) => [r, y + h]), 12, look(0x7a5138, KIND.metal, { extra: 0.95 }));
  }
};

/** Cloth thrown over the rail to dry, over the side at x */
function drying(m, hull, x, wide, side, s) {
  const y = hull.rail(x) + 0.1, z = hull.inside(x, y - 0.1) + 0.07, n = 14;
  const fall = [[-0.14, -0.36], [-0.15, -0.12], [-0.1, 0], [0.11, 0], [0.17, -0.1], [0.17, -0.32], [0.18, -0.62]];
  const P = fall.map(([o, d]) => range(n + 1, (j) => {
    const hem = 1 + 0.12 * Math.sin(j * 0.4 + x) + 0.03 * Math.sin(j * 2.1), fold = d < 0 ? Math.sin(j * 1.35 + x) * 0.05 * Math.min(1, -d * 4) : 0;
    return [x + (j / n - 0.5) * wide * (1 + 0.2 * d), y + d * hem, side * (z + o + Math.abs(fold) * Math.sign(o))];
  }));
  m.skin(side > 0 ? P.reverse() : P, s, { both: true });
}

/** An awning over the poop ('aishali, Lorimer's word list) */
function awning(m, hull, x0, x1, y, s) {
  const half = (x) => hull.inside(x, hull.rail(x));
  m.skin(spread(0, 1, 6).map((u) => {
    const x = lerp(x0, x1, u), sag = 0.1 * Math.sin(Math.PI * u);
    return spread(-1, 1, 6).map((k) => [x, y + 0.24 * (1 - k * k) - sag - 0.05 * Math.sin(k * 5 + u * 7), k * (half(x) + 0.12)]);
  }), s, { both: true });
  for (const x of [x0, x1]) {
    const z = half(x);
    for (const e of [1, -1]) m.tube([[x, hull.rail(x) - 0.5, z * e * 0.97], [x, y + 0.05, z * e]], 0.028, 5, POLE);
    m.tube([[x, y + 0.02, -z - 0.12], [x, y + 0.24, 0], [x, y + 0.02, z + 0.12]], 0.022, 5, POLE);
  }
  m.tube([[x0, y + 0.22, 0], [x1, y + 0.22, 0]], 0.028, 5, POLE);
}

/** The steering wheel on the poop (Lorimer gives the bigger boats one) */
function wheel(m, x, y) {
  m.tube(range(17, (i) => [x, y + 0.62 + Math.sin(i / 8 * Math.PI) * 0.3, Math.cos(i / 8 * Math.PI) * 0.3]), 0.024, 5, wood(0x5a4028, 0.4), { caps: false });
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 4, c = Math.cos(a) * 0.42, d = Math.sin(a) * 0.42;
    beam(m, [x, y + 0.62 - d, -c], [x, y + 0.62 + d, c], 0.03, 0.03, wood(0x5a4028, 0.4), { up: [1, 0, 0] });
  }
  for (const d of [-0.2, 0.2]) beam(m, [x + d, y, 0], [x + d, y + 0.68, 0], 0.1, 0.07, wood(WOOD.beam, 0.4), { up: [1, 0, 0] });
  m.tube([[x - 0.26, y + 0.62, 0], [x + 0.24, y + 0.62, 0]], 0.055, 7, wood(0x5a4028, 0.4));
}

/** The privy: a seat of boards hung outside the poop rail (zuli in Lorimer's word list) */
function privy(m, hull, x, side) {
  const y = hull.rail(x) + 0.05, z = side * (hull.inside(x, y) + 0.1), s = wood(0x66543f, 0.7), w = z + side * 0.42;
  for (const d of [-0.26, 0.26]) {
    beam(m, [x + d, y - 0.35, z - side * 0.15], [x + d, y - 0.35, w], 0.06, 0.05, s);
    beam(m, [x + d, y - 0.38, w], [x + d, y + 0.3, w], 0.045, 0.045, s, { up: [1, 0, 0] });
    for (const h of [-0.12, 0.1, 0.27]) beam(m, [x + d, y + h, z], [x + d, y + h, w], 0.02, 0.1, s, { ends: false });
  }
  for (const h of [-0.12, 0.1, 0.27]) beam(m, [x - 0.3, y + h, w], [x + 0.3, y + h, w], 0.02, 0.1, s);
}

/** The anchor cable from the bow down through the water */
function cable(m, [x, y], r = 0.026, reach = 9.5) {
  const line = spread(0, 1, 14).map((t) => [x + reach * t * (0.4 + 0.6 * t), lerp(y, -2, 1 - Math.pow(1 - t, 1.9)), 0.12 * (1 - t) + 0.1]);
  m.tube(line, r, 5, TARRED);
}

// --- The types -----------------------------------------------------------------------------------------------------------------

const SECTION = [[0.03, 0], [0.4, 0.15], [0.77, 0.36], [0.95, 0.66], [1, 1]];

const TYPES = {
  // A cargo and pearling boat of about 50 feet: a plain low stem head, a square stern with an overhang, a poop and two masts.
  // (Lorimer: a small baghlah but for the stem head; 40 to 80 feet, the pearling shu'ai 35 to 62 by 11 to 16.)
  sambuk: {
    keel: 1.08, reach: 7.5, flags: true,
    hull: new Hull({
      stem: [[3.3, -0.92], [4.5, -0.66], [5.5, 0.0], [6.45, 0.95], [7.3, 1.95]],
      stern: [[-5.35, -0.98], [-5.55, -0.2], [-5.95, 0.65], [-6.6, 1.65], [-7.3, 2.65]],
      sheer: [[0, 2.65], [0.12, 2.22], [0.25, 1.72], [0.4, 1.24], [0.55, 1.04], [0.7, 1.12], [0.85, 1.45], [1, 1.95]],
      half: [[0, 1.2], [0.15, 1.68], [0.35, 2.08], [0.5, 2.12], [0.68, 1.92], [0.83, 1.3], [0.94, 0.52], [1, 0.05]],
      section: SECTION
    }),
    rigs: [{
      foot: [0.95, -0.7], head: [3.35, 10.4], radius: 0.16, yard: 14.6,
      tack: [7.4, 2.45], clew: [-3.4, 2.5], crutch: [-5.6, 3.1], shrouds: [1.6, 0.5, -0.6], tackle: [-3.4, 1.35]
    }, {
      foot: [-4.7, 0.6], head: [-3.5, 7.2], radius: 0.1, yard: 8,
      tack: [-2.3, 2.2], clew: [-6.6, 2.7], crutch: [-7, 3], shrouds: [-4.5, -5.3], tackle: [-6.4, 1.9], side: -1
    }],
    build(m, { hull, rigs: [main, mizzen] }, { set, variant, anchored }, rand, fine) {
      const live = set === 'live';
      const poop = (x) => lerp(1.32, 1.9, ease(-3.9, -7.6, x)), fore = (x) => lerp(0.72, 1.42, Math.pow(clamp((x - 2.6) / 4), 1.5));
      const tint = variant ? 0x3e2c20 : WOOD.topside;
      shell(m, hull, {
        tint, floor: 0.22, timbers: [[0.03, 0.22, 5], [0.25, 0.68, 13], [0.71, 0.93, 6]], stern: 0.36,
        ornament: { wales: [0.72], strake: [0.895, 0.965, variant ? WOOD.green : WOOD.red, variant ? 0x9a8b70 : 0x8f7d62] }
      }, fine);
      transom(m, hull, tint, fine);
      deck(m, hull, -2.4, 2.7, 0.22, fine, { s: wood(0x6f553b, 0.4, 0.55, USED.deck), edges: [0, 0], camber: 0 });
      deck(m, hull, -4, -2.3, 0.66, fine);
      deck(m, hull, -7.15, -3.9, poop, fine, { edges: [0, 1] });
      deck(m, hull, 2.6, 6.75, fore, fine, { edges: [1, 0] });
      gloom(m, hull, -2.3, 0.2, 0.62, 1);
      gloom(m, hull, -3.92, 0.66, 1.26, 1, 4);
      gloom(m, hull, 2.6, 0.2, 0.68, -1);
      // The plain stem head: a blade that carries on the line of the stem and is cut off square
      const blade = cutout([[6.55, 0.98], [7.15, 1.7], [7.72, 2.5]], [[7.38, 2.72], [6.95, 2.2], [6.4, 1.55]], fine ? 6 : 2);
      board(m, blade, 0.13, wood(WOOD.stem, 0.3), { grain: 0.9 });
      // (under sail the halyards come down out of the way of the men at the wheel and the sheet)
      rig(m, hull, { ...main, set, ...(live && { tackle: [-1.95, 0.75] }) }, rand, fine);
      rig(m, hull, { ...mizzen, set: set === 'none' || live ? set : 'hoisted', ...(live && { tackle: [-5.7, 2.0, -1.68] }) }, rand, fine);
      if (!live) rudder(m, RUDDER, 0.72, fine);
      if (!fine) return;
      carvedStern(m, hull, variant);
      if (live) return underWay(m, hull, { poop, fore }, rand);
      thwarts(m, hull, [-1.3, -0.2, 1.05, 1.9], 0.86);
      wheel(m, -5.9, 1.78);
      privy(m, hull, -5.7, 1);
      rails(m, hull, -6.9, -4.2, 0.42);
      tholes(m, hull, [-2, -1, 0, 2.7, 3.7]);
      oars(m, hull, 3, -2.8, 4.1, rand);
      GEAR.hearth(m, -3.1, 0.71, 0.75, 0.1);
      GEAR.cask(m, -3.15, 0.7, -0.85);
      GEAR.jar(m, -2.7, 0.7, -1.25);
      for (const [x, z] of [[-1.7, 0.5], [-1.65, 1.02], [-1.15, 0.72], [2.25, -0.7]]) GEAR.basket(m, x, 0.22, z);
      for (const [x, z, a] of [[0.3, -0.7, 0.3], [0.2, -0.05, 1.2], [-0.6, -0.75, 0.1]]) GEAR.sack(m, x, 0.22, z, a);
      GEAR.sack(m, 0.0, 0.46, -0.45, 0.8);
      GEAR.heap(m, -1.3, 0.2, -0.75, 0.3);
      GEAR.heap(m, 5.1, fore(5.1), 0.3, 1.2, 0.6);
      GEAR.sack(m, 1.6, 0.22, 0.75, 0.9);
      coil(m, [0.45, 0.24, 0.85], 0.34, 3, rand);
      GEAR.mat(m, -4.9, 1.44, 1.0, 0.1);
      GEAR.mat(m, -4.8, 1.43, -1.15, -0.05);
      for (const [x, z] of [[3.2, 1.2], [3.42, 1.25], [3.3, 1.02]]) GEAR.stone(m, x, 0.8, z);
      coil(m, [4.2, 0.95, 0.55], 0.36, 4, rand);
      coil(m, [3.4, 0.82, -0.8], 0.3, 3, rand, TARRED);
      coil(m, [-5.0, 1.48, 0.2], 0.24, 3, rand);
      drying(m, hull, variant ? -1.6 : 2.3, 0.9, variant ? 1 : -1, look(variant ? 0x5b4a3c : 0xc9bfa9, KIND.cloth, { extra: 0.6 }));
      if (variant) awning(m, hull, -6.8, -4.1, 3.35, MAT);
      if (anchored) cable(m, [6.7, 1.95]);
    }
  },

  // The fast, elegant one: a third of its length is keel, the stem overhangs far and ends in a big fiddle-shaped board, the
  // stern is pointed with a tall thin carved board on the post (Lorimer; 52 to 60 feet by 12 to 18). The outlines are guesses
  batil: {
    keel: 1.14, reach: 10.2, flags: true,
    hull: new Hull({
      stem: [[2.5, -0.98], [4.0, -0.78], [5.6, -0.2], [7.0, 0.7], [8.1, 1.62]],
      stern: [[-3.5, -1.04], [-4.9, -0.78], [-6.2, -0.2], [-7.1, 0.62], [-7.7, 1.62]],
      sheer: [[0, 1.62], [0.12, 1.28], [0.3, 0.96], [0.5, 0.84], [0.7, 0.96], [0.87, 1.28], [1, 1.62]],
      half: [[0, 0.05], [0.07, 0.52], [0.2, 1.24], [0.38, 1.88], [0.52, 1.98], [0.68, 1.76], [0.83, 1.06], [0.94, 0.38], [1, 0.05]],
      section: [[0.03, 0], [0.42, 0.18], [0.78, 0.42], [0.95, 0.7], [1, 1]], fine: 0.9
    }),
    rigs: [{
      foot: [1.0, -0.7], head: [3.5, 10.2], radius: 0.155, yard: 15.4,
      tack: [8.2, 2.1], clew: [-3.2, 1.9], crutch: [-5.8, 2.3], shrouds: [1.7, 0.6, -0.5], tackle: [-3.0, 0.7]
    }, {
      foot: [-4.4, 0.2], head: [-3.15, 6.6], radius: 0.095, yard: 8,
      tack: [-1.7, 1.5], clew: [-6.1, 1.8], crutch: [-6.6, 2.4], shrouds: [-4.2, -5.0], tackle: [-6.2, 1.1], side: -1
    }],
    build(m, { hull, rigs: [main, mizzen] }, { set, variant, anchored }, rand, fine) {
      const aft = (x) => lerp(0.56, 0.98, ease(-2.8, -7.2, x)), fore = (x) => lerp(0.56, 1.1, Math.pow(clamp((x - 2.8) / 4.4), 1.6));
      const tint = variant ? 0x54402e : 0x442f21;
      shell(m, hull, { tint, white: 0.15, floor: 0.2, timbers: [[0.08, 0.27, 5], [0.31, 0.67, 12], [0.7, 0.9, 5]], stern: 1, ornament: { wales: [0.7, 0.9] } }, fine);
      deck(m, hull, -2.9, 2.9, 0.2, fine, { s: wood(0x6f553b, 0.4, 0.55, USED.deck), edges: [0, 0], camber: 0 });
      deck(m, hull, -7.0, -2.8, aft, fine, { edges: [0, 1] });
      deck(m, hull, 2.8, 7.3, fore, fine, { edges: [1, 0] });
      gloom(m, hull, -2.8, 0.18, 0.5, 1);
      gloom(m, hull, 2.8, 0.18, 0.5, -1);
      heads(m, fine);
      rig(m, hull, { ...main, set }, rand, fine);
      rig(m, hull, { ...mizzen, set: set === 'none' ? set : 'hoisted' }, rand, fine);
      rudder(m, [[-4.9, -0.78], [-6.2, -0.2], [-7.1, 0.62], [-7.4, 1.1]], 0.55, fine);
      if (!fine) return;
      thwarts(m, hull, [-1.9, -0.8, 0.2, 1.1, 2.0], 0.7);
      wheel(m, -5.7, 0.86);
      privy(m, hull, -5.5, -1);
      tholes(m, hull, [-2.4, -1.4, -0.4, 0.9, 2.4, 3.4]);
      oars(m, hull, 4, -3.1, 3.9, rand);
      GEAR.hearth(m, 3.5, 0.62, -0.55, 0.05);
      GEAR.cask(m, -3.4, 0.62, 0.8);
      GEAR.jar(m, -3.45, 0.62, -0.9);
      GEAR.jar(m, -3.9, 0.64, -0.75);
      for (const [x, z] of [[-1.4, 0.6], [-1.35, 1.1], [0.65, -0.8], [0.6, -0.25], [1.55, 0.7]]) GEAR.basket(m, x, 0.2, z);
      for (const [x, z, a] of [[-0.3, 0.7, 0.2], [-0.35, 0.0, 1.4]]) GEAR.sack(m, x, 0.2, z, a);
      GEAR.mat(m, -4.8, 0.72, 0.7, 0.1);
      GEAR.mat(m, 2.3, 0.22, 0.2, 1.4);
      GEAR.heap(m, -1.6, 0.18, -0.7, 0.4);
      coil(m, [1.7, 0.22, -0.8], 0.32, 3, rand);
      for (const [x, z] of [[3.3, 1.0], [3.52, 1.05]]) GEAR.stone(m, x, 0.62, z);
      coil(m, [4.5, 0.75, 0.45], 0.36, 4, rand);
      coil(m, [5.3, 0.86, -0.25], 0.28, 3, rand, TARRED);
      coil(m, [-4.9, 0.74, -0.35], 0.26, 3, rand);
      drying(m, hull, variant ? 2.4 : -1.2, 1.0, variant ? -1 : 1, look(0xbfb196, KIND.cloth, { extra: 0.6 }));
      if (variant) awning(m, hull, -6.2, -3.8, 2.55, look(0xc6b68f, KIND.cloth, { extra: 0.9, glow: 0.3 }));
      if (anchored) cable(m, [7.4, 1.55]);
    }
  },

  // An upright straight stem, a flat stern, one mast and a bowsprit (Lorimer: jali or jalibut, 20 to 30 feet, half-decked at
  // Bahrain. This one is a little longer: a guess at one fitted out for pearling)
  jalbut: {
    keel: 0.92, reach: 5.0, flags: true,
    hull: new Hull({
      stem: [[4.2, -0.78], [4.52, -0.55], [4.68, 0.1], [4.86, 1.3]],
      stern: [[-4.1, -0.84], [-4.28, -0.2], [-4.55, 0.45], [-4.95, 1.24]],
      sheer: [[0, 1.24], [0.25, 0.98], [0.5, 0.86], [0.75, 0.98], [1, 1.32]],
      half: [[0, 0.88], [0.2, 1.25], [0.45, 1.45], [0.65, 1.36], [0.82, 0.92], [0.94, 0.36], [1, 0.05]],
      section: SECTION, fine: 1.5
    }),
    rigs: [{
      foot: [0.55, -0.5], head: [2.0, 7.7], radius: 0.12, yard: 10,
      tack: [4.9, 1.8], clew: [-3.0, 1.7], crutch: [-3.9, 2.1], shrouds: [1.0, 0.0], tackle: [-2.6, 0.65]
    }],
    build(m, { hull, rigs: [main] }, { set, variant, anchored }, rand, fine) {
      const aft = (x) => lerp(0.56, 0.68, ease(-2.4, -4.8, x)), fore = (x) => lerp(0.52, 0.82, ease(1.7, 4.6, x));
      const tint = variant ? 0x413228 : 0x523c2a;
      shell(m, hull, { tint, white: 0.14, floor: 0.18, timbers: [[0.05, 0.22, 4], [0.27, 0.66, 10], [0.7, 0.92, 5]], stern: 0.5, ornament: { wales: [0.8] } }, fine);
      transom(m, hull, tint, fine);
      deck(m, hull, -2.5, 1.8, 0.18, fine, { s: wood(0x6f553b, 0.4, 0.6, USED.deck), edges: [0, 0], camber: 0 });
      deck(m, hull, -4.7, -2.4, aft, fine, { edges: [0, 1] });
      deck(m, hull, 1.7, 4.45, fore, fine, { edges: [1, 0] });
      gloom(m, hull, -2.4, 0.16, 0.5, 1, 3);
      gloom(m, hull, 1.7, 0.16, 0.48, -1, 3);
      board(m, [[4.6, 1.2], [5.0, 1.2], [5.08, 1.78], [4.74, 1.78]], 0.13, wood(WOOD.stem, 0.4), { grain: 1.5 });
      m.tube([[3.4, 1.16, 0.12], [7.3, 1.98, 0.12]], (t) => lerp(0.075, 0.045, t), fine ? 8 : 4, SPAR);
      rig(m, hull, { ...main, set }, rand, fine);
      rope(m, [2.0, 7.4, 0], [7.2, 1.98, 0.12], { r: 0.016, sides: 3, s: TARRED });
      rudder(m, [[-4.1, -0.84], [-4.28, -0.2], [-4.55, 0.45], [-4.95, 1.24], [-5.08, 1.52]], 0.5, fine);
      if (!fine) return;
      lashing(m, [4.6, 1.42, 0.06], [1, 0.2, 0], 0.13, 4, TARRED);
      beam(m, [-5.3, 1.46, 0], [-3.7, 1.56, 0.12], 0.07, 0.07, wood(WOOD.beam, 0.5));
      thwarts(m, hull, [-1.5, -0.5, 0.65], 0.62);
      tholes(m, hull, [-1.9, -0.9, 0.1, 1.6]);
      oars(m, hull, 2, -2.5, 2.8, rand);
      GEAR.cask(m, -2.85, 0.62, 0.55);
      GEAR.jar(m, -2.8, 0.62, -0.55);
      GEAR.hearth(m, 2.2, 0.57, 0.5, 0.05);
      for (const [x, z] of [[-1.0, 0.5], [-1.05, -0.05], [0.1, 0.65]]) GEAR.basket(m, x, 0.18, z);
      GEAR.sack(m, 0.05, 0.18, -0.55, 0.4);
      GEAR.sack(m, 1.2, 0.18, 0.2, 1.3);
      GEAR.heap(m, -1.9, 0.16, 0.1, 1.5, 0.7);
      GEAR.mat(m, -3.5, 0.66, 0.45, 0.05);
      GEAR.stone(m, 2.1, 0.57, -0.7);
      GEAR.stone(m, 2.3, 0.57, -0.75);
      coil(m, [3.1, 0.68, -0.2], 0.3, 4, rand);
      coil(m, [-3.7, 0.69, -0.4], 0.24, 3, rand, TARRED);
      drying(m, hull, variant ? -0.4 : 0.9, 0.8, variant ? 1 : -1, look(variant ? 0xcfc6b2 : 0x4e4a44, KIND.cloth, { extra: 0.6 }));
      if (anchored) cable(m, [4.4, 1.3]);
    }
  },

  // A ship's boat and ferry of 20 feet: broad, square-sterned, with much sheer, half open, one mast and a tiller (Lorimer)
  mashuwah: {
    keel: 0.4, reach: 3.3, flags: false,
    hull: new Hull({
      stem: [[1.9, -0.3], [2.35, -0.2], [2.72, 0.2], [3.1, 0.92]],
      stern: [[-2.55, -0.33], [-2.68, -0.02], [-2.88, 0.36], [-3.1, 0.78]],
      sheer: [[0, 0.78], [0.25, 0.56], [0.5, 0.48], [0.75, 0.6], [1, 0.92]],
      half: [[0, 0.52], [0.2, 0.76], [0.45, 0.88], [0.65, 0.8], [0.82, 0.52], [0.94, 0.2], [1, 0.04]],
      section: [[0.04, 0], [0.45, 0.13], [0.78, 0.34], [0.95, 0.66], [1, 1]], fine: 1.2
    }),
    build(m, { hull }, { set, variant, anchored }, rand, fine) {
      const tint = variant ? 0x614b38 : 0x4b3626;
      shell(m, hull, { tint, white: 0.1, boards: 9, floor: 0.1, timbers: [[0.08, 0.9, 13]], stern: 0.5, ornament: { wales: [0.82] } }, fine);
      transom(m, hull, tint, fine);
      deck(m, hull, -2.8, 2.5, 0.1, fine, { s: wood(0x7d6548, 0.6, 0.75), edges: [0, 0], camber: 0 });
      deck(m, hull, -2.95, -2.15, 0.38, fine, { edges: [0, 1], camber: 0 });
      deck(m, hull, 1.85, 2.72, 0.5, fine, { edges: [1, 0], camber: 0 });
      if (set !== 'none') {
        rig(m, hull, {
          foot: [0.55, 0.05], head: [1.2, 4.3], radius: 0.06, yard: 5.4, set,
          tack: [3.1, 1.15], clew: [-1.8, 1.2], crutch: [-2.4, 1.15], shrouds: [0.3], tackle: [-1.2, 0.42]
        }, rand, fine);
      }
      rudder(m, [[-2.55, -0.33], [-2.68, -0.02], [-2.88, 0.36], [-3.18, 0.92]], 0.34, fine);
      if (!fine) return;
      thwarts(m, hull, [-1.3, -0.3, 0.6], 0.34, 0.24, 0.045);
      beam(m, [-3.2, 0.88, 0], [-2.2, 0.92, 0.05], 0.045, 0.045, wood(WOOD.beam, 0.5));
      tholes(m, hull, [-1.0, 0.0, 0.95]);
      for (let k = 0; k < 4; k++) {
        const y = 0.42 + 0.045 * (k % 2), z = (k - 1.5) * 0.11 - 0.2;
        oar(m, [-2.1 + rand() * 0.3, y, z - 0.03], [1.6 + rand() * 0.3, y + 0.02, z + 0.03], rand);
      }
      GEAR.basket(m, -0.8, 0.1, 0.4);
      GEAR.basket(m, 1.2, 0.1, 0.12);
      GEAR.stone(m, 1.6, 0.1, -0.2);
      coil(m, [2.25, 0.5, 0], 0.2, 3, rand);
      if (anchored) cable(m, [2.7, 0.92], 0.018, 5);
    }
  }
};

/** Where the sambuk's rudder hangs: the line of its post */
const RUDDER = [[-5.35, -0.98], [-5.55, -0.2], [-5.95, 0.65], [-6.2, 1.02]];
/** The middle of the sambuk's steering wheel under sail */
const HELM = [-5.98, 2.49, 0];

/** What stands and lies on a sambuk whose crew is at work: room to haul in, thwarts to sit on, the gear for the season stowed */
function underWay(m, hull, { poop, fore }, rand) {
  thwarts(m, hull, [-1.25, -0.15, 1.2, 2.05], 0.62, 0.24, 0.1);
  privy(m, hull, -5.7, 1);
  rails(m, hull, -6.9, -4.2, 0.42);
  tholes(m, hull, [-2, -1, 0, 2.7, 3.7]);
  oars(m, hull, 3, -2.2, 4.1, rand);
  // The frame the wheel turns in, and the lines from its drum out to the sides and aft to the rudder
  const [hx, hy] = HELM, deck = poop(hx) + 0.04, dark = wood(0x5a4028, 0.35);
  for (const x of [hx + 0.13, hx + 0.55]) {
    beam(m, [x, deck, 0], [x, hy + 0.1, 0], 0.13, 0.08, dark, { up: [1, 0, 0] });
    for (const e of [1, -1]) beam(m, [x, deck, e * 0.34], [x, deck + 0.42, e * 0.05], 0.06, 0.06, dark, { up: [1, 0, 0] });
    beam(m, [x, deck + 0.03, -0.42], [x, deck + 0.03, 0.42], 0.1, 0.08, dark);
  }
  for (const e of [1, -1]) {
    const x = hx + 0.34, side = [x, poop(x) + 0.09, e * 1.3];
    rope(m, [x, hy - 0.02, e * 0.095], side, { r: 0.012 });
    block(m, side, 0.05);
    rope(m, side, [-7.0, poop(-7) + 0.12, e * 0.8], { r: 0.012 });
  }
  // The compass in its box, where the helmsman looks down on it
  const cx = hx + 0.95, cy = poop(cx) + 0.04;
  m.box(cx, 0.42, 0, 0.17, 0.17, cy, cy + 0.44, wood(0x6b4527, 0.15), { top: wood(0x6b4527, 0.25) });
  m.lathe(cx, 0.42, [[0.125, cy + 0.44], [0.13, cy + 0.475], [0.115, cy + 0.48], [0.105, cy + 0.455]], 16, look(0xa07a3c, KIND.metal, { extra: 0.35 }), { hard: true });
  m.lathe(cx, 0.42, [[0.105, cy + 0.458], [0.01, cy + 0.459]], 16, look(0xd8ccb0, KIND.plain, { extra: 0.9 }));
  m.face3([[cx + 0.095, cy + 0.462, 0.42], [cx, cy + 0.462, 0.435], [cx - 0.095, cy + 0.462, 0.42], [cx, cy + 0.462, 0.405]], [0, 1, 0], look(0x2c211a, KIND.plain, { extra: 0.6 }));
  // Timber heads along the rail, with turns of rope on them
  for (const x of [-3.55, -2.7, 2.2, 4.6]) {
    for (const e of [1, -1]) {
      const y = hull.rail(x), z = e * hull.inside(x, y);
      beam(m, [x, y - 0.3, z], [x, y + 0.24, z], 0.11, 0.11, wood(WOOD.gunwale, 0.6), { up: [1, 0, 0] });
      lashing(m, [x, y + 0.13, z], [0, 1, 0.01], 0.085, 3);
    }
  }
  // The foot of the main halyard, a post in the hold, with its tail coiled down
  beam(m, [-1.95, 0.2, 0], [-1.95, 1.0, 0], 0.16, 0.14, wood(WOOD.beam, 0.45), { up: [1, 0, 0] });
  beam(m, [-1.95, 0.72, -0.28], [-1.95, 0.72, 0.28], 0.07, 0.07, wood(WOOD.beam, 0.5));
  coil(m, [-2.75, 0.72, -0.62], 0.27, 4, rand);
  coil(m, [-3.45, 0.72, 0.62], 0.25, 3, rand, TARRED);
  GEAR.cask(m, -2.72, 0.7, 1.42);
  GEAR.jar(m, -3.3, 0.7, -1.5);
  GEAR.jar(m, -2.85, 0.7, -1.48);
  // In the hold: dates and rice for the season, the baskets for the oysters, the divers' ropes and stones
  for (const [x, z] of [[-1.75, 1.3], [-0.72, 1.35], [-0.65, -1.4], [1.62, 1.25]]) GEAR.basket(m, x, 0.22, z);
  for (const [x, z, a] of [[0.35, -1.25, 0.3], [0.62, -0.75, 1.2], [0.42, 1.15, 0.1], [1.65, -1.05, 1.4], [2.4, 0.3, 1.5], [2.45, -0.35, 1.7]]) GEAR.sack(m, x, 0.22, z, a);
  GEAR.sack(m, 0.45, 0.46, -1.0, 0.8);
  GEAR.sack(m, 2.42, 0.47, 0.0, 1.45);
  coil(m, [-0.7, 0.24, 0.45], 0.3, 4, rand);
  GEAR.hearth(m, 3.25, fore(3.25), -0.85, 0.1);
  GEAR.heap(m, 5.35, fore(5.35) - 0.02, 0.38, 1.1, 0.5);
  for (const [x, z] of [[3.25, 1.2], [3.47, 1.27], [3.33, 1.03], [3.62, 1.08]]) GEAR.stone(m, x, fore(x) + 0.04, z);
  coil(m, [4.25, fore(4.25) + 0.03, 0.75], 0.32, 4, rand);
  anchor(m, [5.35, fore(5.35) + 0.1, -0.42]);
  GEAR.mat(m, -4.75, poop(-4.75) + 0.04, 1.42, 0.12);
  // A mat laid down on the poop for the captain
  m.flat(boxRing(-4.35, 0.95, 0.12, 0.62, 0.42), (x) => poop(x) + 0.062, MAT, { scale: 1 });
  drying(m, hull, 2.9, 0.9, -1, look(0xc9bfa9, KIND.cloth, { extra: 0.6 }));
}

/** The boat's grapnel, lying on deck: a shank and four arms of iron */
function anchor(m, [x, y, z]) {
  m.tube([[x - 0.62, y + 0.05, z - 0.06], [x + 0.55, y + 0.12, z + 0.05]], 0.028, 7, IRON);
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2 + 0.75, c = Math.cos(a), d = Math.sin(a);
    m.tube(spread(0, 1, 5).map((t) => [x + 0.55 - 0.3 * t * t, y + 0.12 + d * 0.3 * Math.sin(t * 1.5), z + 0.05 + c * 0.3 * Math.sin(t * 1.5)]), (t) => lerp(0.026, 0.009, t), 6, IRON);
  }
  m.tube(range(11, (i) => [x - 0.68 + 0.06 * Math.cos(i / 5 * Math.PI), y + 0.05, z - 0.06 + 0.06 * Math.sin(i / 5 * Math.PI)]), 0.011, 5, IRON, { caps: false });
}

/** Beams across the open hold; what stands in it is stowed between them */
function thwarts(m, hull, xs, y, w = 0.17, h = 0.13) {
  for (const x of xs) { const z = hull.inside(x, y) + 0.02; beam(m, [x, y, -z], [x, y, z], w, h, wood(WOOD.beam, 0.6)); }
}

/** Pegs in the gunwale for the oars, with their loops of rope */
function tholes(m, hull, xs) {
  for (const x of xs) {
    for (const e of [1, -1]) {
      const y = hull.rail(x) + 0.06, z = e * (hull.inside(x, y - 0.06) + 0.06);
      m.tube([[x, y, z], [x, y + 0.24, z]], 0.022, 5, wood(0x5d4630, 0.5));
      lashing(m, [x, y + 0.06, z], [0, 1, 0.01], 0.036, 2);
    }
  }
}

/** Open railings along the poop */
function rails(m, hull, x0, x1, h) {
  const xs = spread(x0, x1, 5), s = wood(0x7d6649, 0.7);
  for (const e of [1, -1]) {
    const foot = xs.map((x) => { const y = hull.rail(x); return [x, y + 0.05, e * (hull.inside(x, y) + 0.05)]; });
    foot.forEach((p, i) => {
      beam(m, p, add(p, [0, h, 0]), 0.055, 0.055, s, { up: [1, 0, 0] });
      if (i) beam(m, add(foot[i - 1], [0, h, 0]), add(p, [0, h, 0]), 0.09, 0.05, s, { ends: false });
    });
  }
}

/** The rudder, hung on the post that runs up through `line`: broad low down, limed like the bottom as far as the water */
function rudder(m, line, wide, fine) {
  const f = path(line), width = curve([[0, 0.72], [0.22, 1], [0.6, 0.66], [1, 0.34]]), water = spread(0, 1, 40).find((q) => f(q)[1] > 0.2);
  const front = (q) => [f(q)[0] - 0.14, f(q)[1]], back = (q) => [front(q)[0] - wide * width(q), front(q)[1] - 0.12 * (1 - q)], n = fine ? 4 : 1;
  for (const [a, b, s] of [[0, water, wood(0xa39b85, 0.3)], [water, 1, wood(WOOD.stem, 0.35)]]) {
    board(m, [...spread(a, b, n).map(front), ...spread(b, a, n).map(back)], 0.08, s, { grain: 1.75, wide: 0.24 });
  }
  if (!fine) return;
  for (const [x, y] of [f(0.2), f(0.62)]) beam(m, [x - 0.36, y, 0], [x + 0.1, y, 0], 0.17, 0.05, IRON);
}

/** Frames, a carved frieze and two small ports on the sambuk's stern. (That sterns were carved and had ports is known, not how) */
function carvedStern(m, hull, variant) {
  const aft = [-0.82, -0.57, 0], trim = wood(variant ? WOOD.green : WOOD.red, 0.3), pale = wood(0x67503a, 0.4);
  const band = [[0, 0.03], [0.045, 0.02], [0.045, -0.02], [0, -0.03]], half = (y) => hull.z(0, hull.level(0, y));
  for (const k of [0.95, -0.95]) moulding(m, spread(0.75, 2.6, 8).map((y) => onStern(hull, y, half(y) * k)), aft, [0, 0, 1], band, trim);
  for (const y of [1.2, 1.62, 2.5]) moulding(m, [-0.95, 0.95].map((k) => onStern(hull, y, k * half(y))), aft, [-0.57, 0.82, 0], band, trim);
  // A row of rosettes cut into the board between the lower two
  for (const z of [-0.66, -0.33, 0, 0.33, 0.66]) {
    const at = (a, r) => onStern(hull, 1.41 + Math.sin(a) * r, z + Math.cos(a) * r, 0.03);
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      m.face3([at(a, 0.02), at(a - 0.3, 0.08), at(a, 0.125), at(a + 0.3, 0.08)], unit(aft), pale, [[0.2, 0], [0.4, 0.1], [0.6, 0.2], [0.4, 0.1]]);
    }
  }
  for (const z of [-0.5, 0.5]) {
    const port = [[-0.17, 1.76], [0.17, 1.76], [0.17, 2.1], [0.1, 2.25], [0, 2.3], [-0.1, 2.25], [-0.17, 2.1]];
    const P = port.map(([w, y]) => onStern(hull, y, z + w, 0.035));
    m.face3(P, unit(aft), DARK);
    moulding(m, [...P, P[0]], aft, [0, 0, 1], [[0, 0.03], [0.03, 0.02], [0.03, -0.02], [0, -0.03]], trim);
  }
  // The taffrail over it
  const w = hull.z(0, 1) + 0.1;
  beam(m, onStern(hull, 2.68, -w, 0), onStern(hull, 2.68, w, 0), 0.2, 0.12, wood(WOOD.gunwale, 0.8, 1, USED.rail));
}

/** The fiddle-shaped stem head and the tall stern board of the batil, with lines of lime on them (what was carved there is a guess) */
function heads(m, fine) {
  const n = fine ? 12 : 4, dark = wood(WOOD.stem, 0.25);
  const bow = [[[7.0, 0.5], [8.0, 1.14], [8.9, 1.54], [9.5, 1.7], [10.02, 1.98], [10.3, 2.42]],
    [[10.14, 2.8], [9.68, 2.9], [9.26, 2.68], [8.98, 2.34], [8.4, 2.0], [7.3, 1.5]]];
  const stern = [[[-6.95, 0.75], [-7.35, 1.6], [-7.75, 2.5], [-7.95, 3.3], [-7.82, 3.72]],
    [[-8.12, 3.95], [-8.42, 3.7], [-8.4, 3.1], [-8.2, 2.3], [-7.8, 1.35], [-7.25, 0.55]]];
  board(m, cutout(...bow, n), 0.12, dark, { grain: 0.75 });
  board(m, cutout(...stern, n), 0.1, dark, { grain: 1.9 });
  if (!fine) return;
  const pale = look(WOOD.lime, KIND.plain, { extra: 0.2 });
  for (const e of [1, -1]) {
    const rim = (points, r = 0.017) => m.tube(spread(0, 1, 11).map((q) => [...path(points)(q), e * 0.062]), r, 3, pale, { caps: false });
    rim([[7.8, 1.24], [8.85, 1.7], [9.5, 1.88], [9.92, 2.14], [10.1, 2.44], [9.99, 2.66], [9.68, 2.73], [9.4, 2.56], [9.08, 2.18], [8.0, 1.62]]);
    rim([[9.42, 2.2], [9.62, 2.08], [9.84, 2.24], [9.86, 2.48], [9.68, 2.58], [9.48, 2.44], [9.42, 2.2]], 0.024);
    rim([[-7.5, 1.7], [-7.86, 2.55], [-8.03, 3.3], [-7.95, 3.68], [-8.12, 3.83], [-8.32, 3.66], [-8.28, 3.1], [-8.08, 2.35], [-7.72, 1.6]]);
    for (let k = 0; k < 5; k++) {
      const y = k * 0.28;
      rim([[-7.68 - k * 0.075, 2 + y], [-7.89 - k * 0.05, 2.16 + y], [-7.98 - k * 0.06, 1.98 + y]], 0.013);
    }
  }
}

// --- The fleet --------------------------------------------------------------------------------------------------------------------

const cache = new Map();
/** The two geometries of a boat, one to walk up to and one for the distance: { near, far }. own: one stands on it, among its ropes and baskets */
function geometryOf(type, set, variant, anchored, own = false) {
  const id = [type, set, variant, anchored, own].join();
  if (!cache.has(id)) {
    const make = (fine) => {
      const m = new Masonry({ x: 0, z: 0 });
      aboard = fine && own ? 2 : 1;
      TYPES[type].build(m, TYPES[type], { set, variant, anchored }, mulberry32(variant * 77 + type.length * 13 + 5), fine);
      return m.geometry();
    };
    cache.set(id, { near: make(set === 'live' ? CLOSE : true), far: make(false) });
  }
  return cache.get(id);
}

let _flag = null;
/** Plain red cotton on a pole, hanging in the light air of the morning; its foot is the origin */
function flagGeometry() {
  if (_flag) return _flag;
  const m = new Masonry({ x: 0, z: 0 });
  m.tube([[0, -0.6, 0], [0, 2.3, 0]], (t) => lerp(0.026, 0.017, t), 5, POLE);
  m.skin(spread(0, 1, 6).map((v) => range(12, (j) => {
    const u = j / 11;
    return [-u * 1.02 * (0.86 + 0.14 * v), 1.5 + v * 0.74 - u * u * 0.42 - u * 0.1 * (1 - v), Math.sin(u * 9 + v * 0.8) * 0.085 * Math.pow(u, 0.6)];
  })), look(0x7c211a, KIND.cloth, { extra: 0.7, glow: 0.22 }), { both: true });
  return (_flag = m.geometry());
}

const FLAG_AT = { sambuk: [-6.7, 2.5], batil: [-6.9, 1.35], jalbut: [-4.55, 1.2] };

/** A boat on the beach: its place, the poles and logs that hold it, and what a walker bumps into */
function beach(boat, matrix, heightAt, m, rand) {
  const { hull, keel } = TYPES[boat.type], out = new THREE.Vector3(), world = (p) => out.set(...p).applyMatrix4(matrix).toArray();
  const small = boat.type === 'mashuwah', poles = small ? [0.4, 0.62] : [0.26, 0.42, 0.6, 0.74], lie = (p, up) => [p[0], heightAt(p[0], p[2]) + up, p[2]];
  for (const e of [1, -1]) {
    for (const t of poles) {
      if (e !== boat.lean && t !== poles[1]) continue; // (most stand on the side to which it leans)
      const p = hull.at(t, 0.8, e), n = hull.normal(t, 0.8, e), a = world(add(p, n, 0.03));
      const b = lie(world(add(p, [n[0], 0, n[2]], 0.75 + p[1] * 0.35 + rand() * 0.3)), -0.15);
      m.tube([b, a, mix3(b, a, 1.12 + rand() * 0.1)], 0.042, 6, POLE);
    }
  }
  // Logs under the keel, on which it was hauled up
  for (const x of small ? [-1.4, 1.2] : [-2.6, 0.4, 2.2]) {
    const w = small ? 0.8 : 1.5;
    m.tube([[x + 0.1, -keel, w], [x, -keel, 0], [x - 0.1, -keel, -w]].map((p) => lie(world(p), 0.01)), 0.085, 7, POLE);
  }
  const side = (e) => (t) => { const [x, , z] = world(hull.at(t, 0.62, e)); return pt(x, z); }, y = matrix.elements[13];
  const ring = [...spread(0.02, 0.98, 9).map(side(1)), ...spread(0.98, 0.02, 9).map(side(-1))];
  return outlineCollider(ringOf(ring), y - 1.5, y + 2.5);
}

/** The cable of a beached boat and its grapnel, dug into the sand ahead of it (or out of sight in the water) */
function grapnel(m, matrix, bow, heightAt) {
  const v = new THREE.Vector3(...bow, 0).applyMatrix4(matrix), way = new THREE.Vector3(1, 0, 0).transformDirection(matrix);
  const x = v.x + way.x * 5.5 + way.z * 1.2, z = v.z + way.z * 5.5 - way.x * 1.2, y = heightAt(x, z);
  const ex = x - way.x * 0.75, ez = z - way.z * 0.75, ring = [ex, heightAt(ex, ez) + 0.03, ez];
  if (y > 0) {
    // It lies on two of its arms, dug in, with the ring down on the sand
    m.tube([[x, y + 0.17, z], ring], 0.028, 6, IRON);
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2 + 0.6, side = [-way.z * Math.cos(a), Math.sin(a), way.x * Math.cos(a)];
      const arm = (t) => add([x - way.x * 0.24 * t * t, y + 0.17 - 0.04 * t * t, z - way.z * 0.24 * t * t], side, 0.3 * Math.sin(t * 1.5));
      m.tube([0, 0.5, 0.85, 1].map(arm), (t) => lerp(0.026, 0.01, t), 5, IRON);
    }
  }
  const from = v.toArray(), low = ring[1];
  m.tube(spread(0, 1, 18).map((t) => {
    // (down from the bow in a slack curve, then lying on the sand)
    const p = mix3(from, ring, t * (0.45 + 0.55 * t)), snake = 0.22 * Math.sin(t * 8) * t * (1 - t) * 2;
    return [p[0] + snake * way.z, Math.max(heightAt(p[0], p[2]) + 0.02, low + (from[1] - low) * Math.pow(1 - t, 2.4)), p[2] - snake * way.x];
  }), 0.022, 5, TARRED);
}

/**
 * list: [{ type: 'sambuk' | 'jalbut' | 'batil' | 'mashuwah', x, z, turn: the bearing of the bow (0 = +x, PI / 2 = +z),
 * state: 'anchored' | 'beached', sail: 'furled' | 'set' | 'none', seed, cable: false leaves out the cable of a beached one }]
 */
export function createFleet(list, { heightAt, material }) {
  const group = new THREE.Group(), colliders = [], ashore = list.filter((b) => b.state === 'beached');
  const gear = ashore.length ? new Masonry({ x: ashore[0].x, z: ashore[0].z }) : null;
  const M = new THREE.Matrix4(), step = new THREE.Matrix4();
  const mesh = (geometry, name) => {
    const o = new THREE.Mesh(geometry, material);
    o.name = name;
    o.castShadow = o.receiveShadow = true;
    o.matrixAutoUpdate = false;
    group.add(o);
    return o;
  };
  const boats = list.map(({ type, x, z, turn = 0, state = 'anchored', sail = 'furled', seed = 1, cable: line = true }) => {
    const spec = TYPES[type], rand = mulberry32(seed * 7919 + 17), anchored = state === 'anchored', variant = rand() < 0.5 ? 1 : 0;
    const set = sail === 'furled' ? (rand() < 0.5 ? 'hoisted' : 'lowered') : sail;
    const { near, far } = geometryOf(type, set, variant, anchored);
    const boat = {
      type, x, z, turn, line, size: 0.93 + rand() * 0.14, phase: range(5, () => rand() * 6.28), lean: rand() < 0.5 ? 1 : -1,
      pace: 0.85 + rand() * 0.3, small: type === 'mashuwah' ? 1.7 : 1, reach: spec.reach + 6.5, anchored,
      near: mesh(near, type), far: mesh(far, type), flag: spec.flags && rand() < 0.4 ? mesh(flagGeometry(), 'Flag') : null
    };
    boat.near.visible = false;
    return boat;
  });

  /** Heave, roll, pitch and a slow swing round the anchor: small, in the shelter of the islands */
  const ride = (b, time) => {
    const t = time * b.pace, [p, q, r, s, w] = b.phase, turn = b.turn + 0.055 * Math.sin(t * 0.11 + p) + 0.02 * Math.sin(t * 0.27 + q);
    const x = b.x + (Math.cos(b.turn) - Math.cos(turn)) * b.reach, z = b.z + (Math.sin(b.turn) - Math.sin(turn)) * b.reach;
    M.makeTranslation(x, 0.028 * Math.sin(t * 1.25 + q) + 0.014 * Math.sin(t * 2.1 + r), z).multiply(step.makeRotationY(-turn));
    M.multiply(step.makeRotationZ(0.007 * b.small * Math.sin(t * 1.05 + s) + 0.004 * Math.sin(t * 1.9 + w)));
    M.multiply(step.makeRotationX(b.small * (0.021 * Math.sin(t * 1.45 / b.small ** 0.5 + w) + 0.011 * Math.sin(t * 0.83 + p))));
    return M.multiply(step.makeScale(b.size, b.size, b.size));
  };
  /** Still, its keel in the sand along the slope of the beach, leaning over onto its poles */
  const rest = (b) => {
    const { hull, keel } = TYPES[b.type], c = Math.cos(b.turn), d = Math.sin(b.turn), a = hull.stern(0)[0] * b.size, f = hull.stem(0)[0] * b.size;
    const ya = heightAt(b.x + c * a, b.z + d * a), yf = heightAt(b.x + c * f, b.z + d * f), pitch = Math.atan2(yf - ya, f - a);
    M.makeTranslation(b.x, lerp(ya, yf, -a / (f - a)) - 0.1, b.z).multiply(step.makeRotationY(-b.turn)).multiply(step.makeRotationZ(pitch));
    M.multiply(step.makeRotationX(b.lean * (b.type === 'mashuwah' ? 0.17 : 0.085))).multiply(step.makeTranslation(0, keel * b.size, 0));
    return M.multiply(step.makeScale(b.size, b.size, b.size));
  };
  const place = (b, matrix, time) => {
    for (const o of [b.near, b.far]) { o.matrix.copy(matrix); o.matrixWorldNeedsUpdate = true; }
    if (!b.flag) return;
    const [x, y] = FLAG_AT[b.type], sway = 0.5 * Math.sin(b.phase[0]) + 0.16 * Math.sin(time * 0.7 + b.phase[1]) + 0.05 * Math.sin(time * 2.3);
    b.flag.matrix.copy(matrix).multiply(step.makeTranslation(x, y, 0)).multiply(step.makeRotationY(sway));
    b.flag.matrixWorldNeedsUpdate = true;
  };
  for (const b of boats) {
    if (b.anchored) { place(b, ride(b, 0), 0); continue; }
    place(b, rest(b), 0);
    const matrix = b.near.matrix.clone();
    colliders.push(beach(b, matrix, heightAt, gear, mulberry32(Math.round(b.phase[2] * 1000))));
    const [x, y] = TYPES[b.type].hull.stem(1);
    if (b.line && b.type !== 'mashuwah') grapnel(gear, matrix, [x - 0.4, y + 0.08], heightAt);
  }
  if (gear) {
    const props = mesh(gear.geometry(), 'Props');
    props.matrix.makeTranslation(gear.centre.x, 0, gear.centre.z);
  }

  return {
    group, colliders,
    update(dt, elapsed, camera) {
      for (const b of boats) {
        if (b.anchored) place(b, ride(b, elapsed), elapsed); else if (b.flag) place(b, b.near.matrix, elapsed);
        const away = Math.hypot(b.x - camera.position.x, b.z - camera.position.z, camera.position.y);
        if (away < NEAR - STEP_BACK) b.near.visible = true; else if (away > NEAR) b.near.visible = false;
        b.far.visible = !b.near.visible;
      }
    }
  };
}

// --- Under sail: what vessel.js and the fleet at sea are put together from --------------------------------------------------

const pieces = new Map();
/** Makes something once: paint(m) into a new collection of faces */
function piece(id, paint) {
  if (!pieces.has(id)) {
    const m = new Masonry({ x: 0, z: 0 });
    paint(m);
    pieces.set(id, m.geometry());
  }
  return pieces.get(id);
}

/** The steering wheel, its hub at the origin and its axle along x: a rim, eight spokes with turned handles, and a drum for the lines */
const wheelGeometry = () => piece('wheel', (m) => {
  const s = wood(0x5f4229, 0.25), turn = (a, r, x = 0) => [x, Math.cos(a) * r, Math.sin(a) * r];
  for (const [r, x, w] of [[0.36, 0.014, 0.024], [0.36, -0.014, 0.024], [0.335, 0, 0.02]]) m.tube(range(33, (i) => turn(i / 16 * Math.PI, r, x)), w, 7, s, { caps: false });
  for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4, at = [0.05, 0.33, 0.37, 0.4, 0.45, 0.5, 0.545], wide = [0.017, 0.015, 0.02, 0.013, 0.021, 0.019, 0.009];
    m.tube(at.map((r) => turn(a, r)), (t) => wide[Math.round(t * 6)], 8, s);
  }
  lashing(m, turn(0, 0.43), turn(0, 1), 0.024, 2); // (the spoke that stands up when the rudder lies straight)
  m.tube([[-0.06, 0, 0], [0.06, 0, 0]], 0.075, 14, s);
  m.tube([[-0.08, 0, 0], [0.62, 0, 0]], 0.032, 9, wood(0x4a3322, 0.2));
  m.tube([[0.2, 0, 0], [0.48, 0, 0]], 0.075, 12, wood(0x6a4c31, 0.4));
  m.tube(range(57, (i) => [0.235 + i / 56 * 0.21, Math.cos(i / 4 * Math.PI) * 0.088, Math.sin(i / 4 * Math.PI) * 0.088]), 0.014, 4, ROPE);
});

/** The rudder by itself */
const rudderGeometry = () => piece('rudder', (m) => rudder(m, RUDDER, 0.72, true));

/**
 * A yard by itself: slung at the origin, a third of its `length` ahead along x and two behind, sagging towards both ends. It is
 * two spars lashed together, with the ties of the sail round it
 */
const YARD_SLING = 0.34;
const yardSag = (q, length) => -length * 0.035 * Math.pow((q - YARD_SLING) * 1.5, 2);
const yardGeometry = (length, fine) => piece(`yard${length},${fine}`, (m) => {
  const at = (q) => [(YARD_SLING - q) * length, yardSag(q, length), 0], thick = length * 0.0062, way = [-1, 0, 0];
  if (!fine) return m.tube(spread(0, 1, 5).map(at), (t) => thick * lerp(0.95, 0.45, t), 5, SPAR);
  m.tube(spread(0, 0.62, 12).map(at), (t) => thick * lerp(0.72, 1, ease(0, 0.6, t)), 12, SPAR);
  m.tube(spread(0.38, 1, 14).map((q) => add(at(q), [0, thick * 1.15, 0])), (t) => thick * lerp(0.95, 0.36, t), 12, SPAR);
  for (const q of [0.39, 0.44, 0.49, 0.54, 0.6]) lashing(m, add(at(q), [0, thick * 0.55, 0]), way, thick * 1.75, 4, TARRED);
  m.tube([at(YARD_SLING - 0.035), at(YARD_SLING), at(YARD_SLING + 0.035)], thick * 1.5, 12, look(0x8f7a4e, KIND.matting, { extra: 0.7 }));
  // One tie to every seam of the sail and a half, as vessel.js has its head cut
  const ties = Math.round(length * 0.94 / 0.62);
  for (let i = 0; i <= ties; i++) {
    const q = lerp(0.02, 0.96, i / ties), r = thick * (q > 0.38 && q < 0.62 ? 1.8 : lerp(1.08, 0.75, q));
    lashing(m, add(at(q), [0, q > 0.38 && q < 0.62 ? thick * 0.4 : q > 0.6 ? thick : 0, 0]), way, r, 1.3, ROPE);
  }
});

/** A man seen from another boat */
function man(m, x, y, z, facing, sits, cloth, rand) {
  const skin = look([0x6b4a33, 0x4f3524, 0x7d5a40][Math.floor(rand() * 3)], KIND.plain), dress = look(cloth, KIND.cloth, { extra: 0.6 }), white = look(rand() < 0.82 ? 0xcfc6b2 : 0x7d5046, KIND.cloth, { extra: 0.8 });
  const low = sits ? 0.12 : 0.78, c = Math.sin(facing), d = Math.cos(facing), at = (ahead, up, side) => [x + c * ahead - d * side, y + up, z + d * ahead + c * side];
  if (sits) m.tube([at(0, 0.12, 0), at(0.2, 0.3, 0), at(0.42, 0.08, 0)], 0.13, 5, dress);
  else for (const e of [0.09, -0.09]) m.tube([at(0, 0, e), at(0, low, e)], 0.075, 4, rand() < 0.5 ? dress : skin, { caps: false });
  const torso = [[0.17, low - 0.1], [0.19, low + 0.1], [0.17, low + 0.35], [0.2, low + 0.55], [0.07, low + 0.66]];
  m.lathe(x, z, torso.map(([r, h]) => [r, y + h]), 7, rand() < 0.35 ? skin : dress);
  m.lathe(x, z, [[0.05, 0.62], [0.09, 0.7], [0.1, 0.8]].map(([r, h]) => [r, y + low + h]), 6, skin);
  m.lathe(x, z, [[0.105, 0.765], [0.15, 0.79], [0.158, 0.835], [0.125, 0.885], [0.05, 0.905], [0, 0.9]].map(([r, h]) => [r, y + low + h]), 9, white);
  for (const e of [1, -1]) {
    const up = rand() * 0.35;
    m.tube([at(0, low + 0.52, 0.2 * e), at(0.16, low + 0.24 + up * 0.3, 0.27 * e), at(0.4, low + 0.2 + up, 0.12 * e)], 0.045, 4, skin, { caps: false });
  }
}

const CREW = { sambuk: [[-6.4, 0, 1], [-4.8, 1.0], [-3.2, -0.5, 1], [-2.7, 0.6, 1], [-1.2, -1.0], [-0.1, 0.9], [1.4, -0.8], [3.4, 0.6], [5.6, 0.1, 1]] };
CREW.batil = [...CREW.sambuk, [2.1, 0.9], [-1.9, 1.1]];
CREW.mashuwah = [[-1.35, 0.1], [0.9, -0.12]];
CREW.jalbut = [[-4.1, 0, 1], [-2.9, 0.5], [-1.5, -0.6], [0.3, 0.6], [2.6, -0.1, 1]];
/** A boat under sail as others see it, without its yards and sails: { near, far }. Men are aboard, and foam stands round the far one's bow */
function sailingGeometry(type, variant = 0) {
  const make = (fine) => piece([type, variant, fine].join(), (m) => {
    const rand = mulberry32(variant * 131 + type.length * 17 + 3), { hull } = TYPES[type], cottons = [0xc9bfa6, 0xb8a98a, 0x6b7280, 0x7b5a43, 0xd6cdb8];
    TYPES[type].build(m, TYPES[type], { set: 'none', variant, anchored: false }, rand, fine);
    for (const [x, z, stands] of CREW[type]) man(m, x, deckHeight(type, x), z, stands ? 1.57 + (rand() - 0.5) : rand() * 6, !stands, cottons[Math.floor(rand() * 5)], rand);
    if (fine) return;
    const foam = look(0xb4c3c3, KIND.plain), n = 22;
    for (const e of [1, -1]) {
      const line = (out, up) => range(n + 1, (i) => {
        const t = 1 - i / n * 0.98, bow = Math.pow(1 - i / n, 2.2), s = hull.level(t, 0), p = hull.at(t, s, e), rag = 0.5 + 0.5 * Math.sin(i * 2.4 + e) * Math.sin(i * 1.1);
        return [p[0], up ? 0.03 + 0.34 * bow + 0.08 * rag : -0.25, p[2] + e * (up ? 0.03 + 0.12 * rag : out + 0.35 * bow)];
      });
      m.skin(e > 0 ? [line(0.3, false), line(0, true)] : [line(0, true), line(0.3, false)], foam, { both: true });
    }
  });
  return { near: make(true), far: make(false) };
}

/** Red cotton on a pole, for the material of the sails (vessel.js) to blow about: its foot at the origin */
const flagPole = () => piece('pole', (m) => m.tube([[0, -0.7, 0], [0.02, 1.2, 0.01], [0, 3.1, 0]], (t) => lerp(0.032, 0.018, t), 7, POLE));

/**
 * How wide the hull is at every height, for the sea to stay out of it: a map of n x m points between x0 .. x1 and y0 .. y1 in the
 * boat's metres; red: half its breadth to the outside of the planks, green: metres to the nearer end of the boat, less than 0 beyond
 */
function hullProfile(type) {
  if (!pieces.has(`profile${type}`)) {
    const { hull } = TYPES[type], n = 96, rows = 24, x0 = -9, x1 = 9, y0 = -0.9, y1 = 1.4, data = new Uint16Array(n * rows * 4);
    const F = (points) => { const line = [...points].sort((a, b) => a[1] - b[1]); return (y) => {
      let i = 0;
      while (i < line.length - 2 && y > line[i + 1][1]) i++;
      const [a, b] = [line[i], line[i + 1]];
      return lerp(a[0], b[0], clamp((y - a[1]) / (b[1] - a[1] || 1)));
    }; };
    const stem = F(spread(0, 1, 20).map(hull.stem)), stern = F(spread(0, 1, 20).map(hull.stern));
    for (let j = 0; j < rows; j++) {
      const y = lerp(y0, y1, j / (rows - 1));
      for (let i = 0; i < n; i++) {
        const x = lerp(x0, x1, i / (n - 1)), t = hull.frame(x, y), half = y < hull.y(t, 0) ? 0 : hull.z(t, hull.level(t, y)), k = (j * n + i) * 4;
        data[k] = THREE.DataUtils.toHalfFloat(half);
        data[k + 1] = THREE.DataUtils.toHalfFloat(Math.min(stem(y) - x, x - stern(y)));
      }
    }
    const map = new THREE.DataTexture(data, n, rows, THREE.RGBAFormat, THREE.HalfFloatType);
    map.magFilter = map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    pieces.set(`profile${type}`, { map, x0, x1, y0, y1 });
  }
  return pieces.get(`profile${type}`);
}

const RIGS = Object.fromEntries(Object.entries(TYPES).map(([type, { rigs }]) => [type, rigs]));
const railAt = (type, x) => { const { hull } = TYPES[type], y = hull.rail(x); return [x, y, hull.inside(x, y)]; };
const hullOf = (type) => TYPES[type].hull; // the planking itself, for whoever sees it from below
export { FLAG_AT, HELM, hullOf, RIGS, RUDDER, YARD_SLING, flagPole, hullProfile, railAt, rudderGeometry, sailingGeometry, wheelGeometry, yardGeometry, yardSag };

/** Length and beam at the water line (m), for vessel.js */
export const BOATS = { sambuk: { length: 11.4, beam: 3.5 }, jalbut: { length: 8.9, beam: 2.4 }, batil: { length: 12, beam: 3.2 }, mashuwah: { length: 5, beam: 1.4 } };
/** { near, far } geometries of a boat in its own metres */
export const boatGeometry = geometryOf;
/** How high one stands aboard, over the water line, `x` metres before amidships: hold, half deck and poop as TYPES lays them */
export function deckHeight(type, x) {
  if (type === 'sambuk') return x < -3.9 ? lerp(1.32, 1.9, ease(-3.9, -7.6, x)) : x < -2.35 ? 0.66 : x < 2.62 ? 0.22 : lerp(0.72, 1.42, Math.pow(clamp((x - 2.6) / 4), 1.5));
  if (type === 'jalbut') return x < -2.4 ? lerp(0.56, 0.68, ease(-2.4, -4.8, x)) : x < 1.75 ? 0.18 : lerp(0.52, 0.82, ease(1.7, 4.6, x));
  return x < -2.15 ? 0.38 : x < 1.85 ? 0.1 : 0.5;
}

/** One of each, on the beach and off it, for the studio page */
export function demo({ heightAt, material }) {
  const west = Math.PI;
  return createFleet([
    { type: 'sambuk', x: -11, z: 13, turn: west + 0.25, state: 'beached', sail: 'furled', seed: 4 },
    { type: 'mashuwah', x: -16.5, z: 0.5, turn: west - 0.5, state: 'beached', sail: 'none', seed: 2 },
    { type: 'jalbut', x: -12, z: -12, turn: west - 0.2, state: 'beached', sail: 'none', seed: 5 },
    { type: 'batil', x: -17, z: -30, turn: 0.15, state: 'beached', sail: 'furled', seed: 11 },
    { type: 'mashuwah', x: -31, z: 3, turn: 2.2, state: 'anchored', sail: 'furled', seed: 8 },
    { type: 'jalbut', x: -46, z: 12, turn: 2.0, state: 'anchored', sail: 'furled', seed: 3 },
    { type: 'sambuk', x: -58, z: -14, turn: 2.3, state: 'anchored', sail: 'furled', seed: 6 },
    { type: 'batil', x: -62, z: 26, turn: 1.9, state: 'anchored', sail: 'furled', seed: 9 },
    { type: 'batil', x: -92, z: -30, turn: 2.1, state: 'anchored', sail: 'furled', seed: 12 },
    { type: 'jalbut', x: -110, z: 6, turn: 2.3, state: 'anchored', sail: 'set', seed: 14 },
    { type: 'sambuk', x: -150, z: 40, turn: 2.0, state: 'anchored', sail: 'set', seed: 21 },
    { type: 'sambuk', x: -160, z: -40, turn: 2.2, state: 'anchored', sail: 'furled', seed: 23 },
    { type: 'batil', x: -210, z: -5, turn: 2.1, state: 'anchored', sail: 'furled', seed: 31 }
  ], { heightAt, material });
}
