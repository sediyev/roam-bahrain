import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, lerp, meshOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';

// What stands, lies and hangs in the lanes and on the shore of Muharraq. Every builder adds faces to a Masonry `m` that it is
// given, so that a street full of things is one draw call: (m, at, options), at = { x, y, z, turn }, its front along +z at
// turn 0. `seed` makes each piece its own: size, colour, lean, wear.
//
// Sources: "Lorimer" is J. G. Lorimer's Gazetteer of the Persian Gulf (1908 and 1915, facts of about 1905), "Harrison" is
// P. W. Harrison, The Arab at Home (1924; in Bahrain from 1910). What no source describes is said to be a guess.

const TAU = Math.PI * 2;
const clamp = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => clamp(v) ** 2 * (3 - 2 * clamp(v));

// ---- The kit ----

/** Chance for one thing: R() from 0 to 1, R.of(a, b) between two numbers, R.pick(list) */
function chance(seed, salt) {
  const R = mulberry32(Math.floor(seed * 1009) + salt * 7919);
  R.of = (a, b) => a + (b - a) * R();
  R.pick = (list) => list[Math.floor(R() * list.length)];
  return R;
}

// The strips in surfaces.js are drawn for walls and roofs seen from afar; mats and baskets here are plaited finer
const WEAVE = 1.7;
const _c = new THREE.Color();
/** A colour a little lighter or darker, warmer or colder: no two things came out of one dye or one kiln */
function tone(hex, R, by = 0.12) {
  const light = 1 + R.of(-by, by) * 1.6, warm = R.of(-by, by) * 0.5;
  _c.setHex(hex);
  _c.setRGB(_c.r * light * (1 + warm), _c.g * light, _c.b * light * (1 - warm));
  return _c.getHex();
}

/** A place to build in: P(x, y, z) in its own metres => a point of the world; P.at(...) a place within it */
function frame(matrix) {
  const v = new THREE.Vector3(), P = (x, y, z) => v.set(x, y, z).applyMatrix4(matrix).toArray();
  P.way = (x, y, z) => v.set(x, y, z).transformDirection(matrix).toArray();
  P.at = (x, y, z, turn = 0, pitch = 0, roll = 0) => frame(matrix.clone().multiply(new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(pitch, turn, roll, 'YXZ')).setPosition(x, y, z)));
  /** The same as an `at` for another builder */
  P.spot = (x, y, z, turn = 0) => {
    const [X, Y, Z] = P(x, y, z), [dx, , dz] = P.way(0, 0, 1);
    return { x: X, y: Y, z: Z, turn: Math.atan2(dx, dz) + turn };
  };
  return P;
}
const place = ({ x, y, z, turn = 0 }) => frame(new THREE.Matrix4().makeRotationY(turn).setPosition(x, y, z));

/** Takes daylight from what was built since vertex `first`: share(x, y, z) in the world, 0 .. 1 */
function dim(m, first, share) {
  for (let i = first; i < m.position.length / 3; i++) {
    const [x, y, z] = m.position.slice(i * 3, i * 3 + 3);
    m.kind[i * 4 + 2] = Math.round(m.kind[i * 4 + 2] * clamp(share(x + m.centre.x, y, z + m.centre.z)));
  }
}
const vertices = (m) => m.position.length / 3;

/** Use: the colour runs lighter and darker over it, in patches about `size` metres wide */
function wear(m, first, R, much = 0.2, size = 0.2) {
  const p = R.of(0, 40), f = 3 / size;
  for (let i = first; i < vertices(m); i++) {
    const [x, y, z] = m.position.slice(i * 3, i * 3 + 3);
    const k = 1 + much * (Math.sin(x * f + p + Math.sin(z * f * 0.7)) * Math.sin(z * f * 1.1 + y * f * 0.6 + p * 2) + 0.5 * Math.sin((x - z) * f * 2.3 + y * f * 1.7 + p));
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.min(255, Math.round(m.tint[i * 4 + c] * k));
  }
}

const DUST = look(0xc6ac80).tint;
/** What stands on the ground gets less daylight at its foot and takes on the colour of the street there */
function rest(m, first, ground, { over = 0.2, dark = 0.5, dust = 0.4 } = {}) {
  dim(m, first, (x, y) => lerp(dark, 1, smooth((y - ground) / over)));
  for (let i = first; i < vertices(m); i++) {
    const much = dust * (1 - smooth((m.position[i * 3 + 1] - ground) / over));
    for (let k = 0; k < 3; k++) m.tint[i * 4 + k] = Math.round(lerp(m.tint[i * 4 + k], DUST[k], much));
  }
}

/**
 * A shape round the y axis of P: profile [[radius, height] ...], up the outside and, if wanted, down the inside. bend moves
 * each point: (x, y, z, row, bearing) => [x, y, z], which is what keeps pots and baskets from looking turned on a lathe.
 * fine: how much smaller than in surfaces.js its weave is drawn; flat: laid on from above, as on a heap, and not wound round.
 */
function spun(m, P, profile, sides, s, bend = (x, y, z) => [x, y, z], { fine = 1, flat = false } = {}) {
  const girth = Math.max(...profile.map(([r]) => r)) * TAU;
  let up = 0;
  const ups = profile.map(([r, y], i) => (up += i ? Math.hypot(r - profile[i - 1][0], y - profile[i - 1][1]) : 0));
  const rows = profile.map(([r, y], i) => Array.from({ length: sides + 1 }, (_, j) => {
    // (the seam of the weave is at the back; no row shrinks to a point, for it would have no normal)
    const a = (j % sides) / sides * TAU + Math.PI, k = Math.max(r, 0.002);
    return bend(Math.sin(a) * k, y, Math.cos(a) * k, i, a);
  }));
  const at = flat ? (i, j) => [rows[i][j][0] * fine, rows[i][j][2] * fine] : (i, j) => [j / sides * girth * fine, ups[i] * fine];
  m.skin(rows.map((row) => line(P, row)), s, { closed: true, at });
}

/** Turns the round of `spun` into a rounded square: bales, sacks, bundles */
const squared = (x, z, sharp = 5) => {
  const r = Math.hypot(x, z) || 1, k = 1 / ((Math.abs(x) / r) ** sharp + (Math.abs(z) / r) ** sharp) ** (1 / sharp);
  return [x * k, z * k];
};

const RINGS = { 1: [[1, 0]], 2: [[0.89, -0.46], [0.89, 0.46]] }, HALF = { 1: [[1, -0.2]], 2: [[1, -0.1], [0.76, 0.6]] };
/**
 * A small lump of half sizes [rx, ry, rz], its poles on the y axis: a date, a lime, a stone, a pearl. rough: how uneven;
 * half: only the upper side, for what lies in a heap. s: a surface, or (y from -1 to 1) => surface.
 */
function lump(m, P, [rx, ry, rz], s, { sides = 5, rings = 1, rough = 0, half = false, R = null } = {}) {
  const at = typeof s === 'function' ? s : () => s;
  const put = (x, y, z, u) => {
    const n = [x / rx, y / ry, z / rz], l = Math.hypot(...n) || 1, k = rough ? 1 + R.of(-rough, rough) : 1;
    return m.vertex(P(x * rx * k, y * ry * k, z * rz * k), P.way(...n.map((v) => v / l)), at(y), u * rx * 4, y * ry);
  };
  const rows = (half ? HALF : RINGS)[rings].map(([r, y]) => {
    const ring = Array.from({ length: sides }, (_, k) => put(Math.sin(k / sides * TAU) * r, y, Math.cos(k / sides * TAU) * r, k / sides));
    return [...ring, ring[0]];
  });
  const top = put(0, half ? 0.85 : 1, 0, 0.5), last = rows[rows.length - 1];
  for (let k = 0; k < sides; k++) {
    m.triangle(last[k], last[k + 1], top);
    for (let i = 1; i < rows.length; i++) {
      m.triangle(rows[i - 1][k], rows[i - 1][k + 1], rows[i][k + 1]);
      m.triangle(rows[i - 1][k], rows[i][k + 1], rows[i][k]);
    }
  }
  if (half) return;
  const foot = put(0, -1, 0, 0.5);
  for (let k = 0; k < sides; k++) m.triangle(foot, rows[0][k + 1], rows[0][k]);
}

/**
 * A piece of sawn or adzed wood, x0 .. x1 and so on in P, its corners a little out. grain: the axis its fibres run along;
 * board: metres to a plank across it. The underside only if asked for.
 */
function block(m, P, [x0, x1], [y0, y1], [z0, z1], s, R, { grain = 'x', board = 0.3, off = 0.003, under = false } = {}) {
  const c = [];
  for (let i = 0; i < 8; i++) c.push([(i & 1 ? x1 : x0) + R.of(-off, off), (i & 2 ? y1 : y0) + R.of(-off, off), (i & 4 ? z1 : z0) + R.of(-off, off)]);
  const along = 'xyz'.indexOf(grain), start = Math.floor(R() * 30) + 0.1;
  const faces = [[[0, 1, 3, 2], [0, 0, -1]], [[4, 5, 7, 6], [0, 0, 1]], [[0, 2, 6, 4], [-1, 0, 0]], [[1, 3, 7, 5], [1, 0, 0]], [[2, 3, 7, 6], [0, 1, 0]]];
  if (under) faces.push([[0, 1, 5, 4], [0, -1, 0]]);
  for (const [corners, n] of faces) {
    const flat = n.findIndex((v) => v !== 0), across = [0, 1, 2].find((k) => k !== flat && k !== along);
    const low = [x0, y0, z0][across];
    m.face3(corners.map((i) => P(...c[i])), P.way(...n), s, corners.map((i) => [start + (c[i][across] - low) / board, c[i][along]]));
  }
}

/** A flat scrap seen from both sides: a leaf end, a fin, a page */
function scrap(m, corners, s, at = null) {
  const [a, b, c] = corners.map((p) => new THREE.Vector3(...p)), n = b.sub(a).cross(c.sub(a)).normalize();
  if (n.lengthSq() < 0.5) return;
  const casting = m.casting;
  m.face3(corners, n.toArray(), s, at);
  m.casting = false; // (one side throws the shadow)
  m.face3(corners, n.negate().toArray(), s, at);
  m.casting = casting;
}

/**
 * Leaf ends that stick out of the edge a .. b (world points) towards `way`, about `every` metres, `reach` = [least, most] long.
 * face: the only side they are seen from; both sides without it.
 */
function fray(m, a, b, way, every, reach, s, R, { wide = 0.018, face = null } = {}) {
  const edge = b.map((v, i) => v - a[i]), l = Math.hypot(...edge), n = Math.max(1, Math.round(l / every)), d = edge.map((v) => v / l);
  for (let i = 0; i < n; i++) {
    const t = (i + R()) / n, long = lerp(...reach, R() ** 1.8), half = wide * R.of(0.4, 1), side = R.of(-0.5, 0.5) * long;
    const p = a.map((v, k) => v + edge[k] * t), w = way.map((v) => v + R.of(-0.25, 0.25)), at = [[t * l, 0], [t * l + half * 2, 0], [t * l + half, long]];
    const corners = [p.map((v, k) => v - d[k] * half), p.map((v, k) => v + d[k] * half), p.map((v, k) => v + w[k] * long + d[k] * side)];
    if (face) m.face3(corners, face, s, at); else scrap(m, corners, s, at);
  }
}

const line = (P, points) => points.map((p) => P(...p));
/** A cord that lies on something and is only seen from the side `up(point)`, half its width given: a third of a tube's triangles */
function tape(m, points, half, s, up = () => [0, 1, 0]) {
  const pairs = points.map((p, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)], n = new THREE.Vector3(...up(p)).normalize();
    const side = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(n).normalize().multiplyScalar(half), w = side.toArray();
    return [1, -1].map((e) => m.vertex(p.map((v, k) => v + w[k] * e), n.toArray(), s, e, i * 0.1));
  });
  for (let i = 1; i < pairs.length; i++) {
    const [[a, b], [c, d]] = [pairs[i - 1], pairs[i]];
    m.triangle(a, c, d);
    m.triangle(a, d, b);
  }
}
/** A smooth way of n pieces through a few points: ropes, handles */
const curve = (points, n) => new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))).getPoints(n).map((p) => p.toArray());
/** A loop or ring of rope or metal about (x, y, z) in P, upright across `turn` */
const ring = (x, y, z, r, turn = 0, n = 8, tall = 1) => Array.from({ length: n + 1 }, (_, i) => {
  const a = i / n * TAU, u = Math.sin(a) * r;
  return [x + u * Math.cos(turn), y + Math.cos(a) * r * tall, z - u * Math.sin(turn)];
});

const ROPE = 0x9a7d50;
/** Rope laid down in rings, one on the other, with a loose end */
function coil(m, P, r, thick, turns, R, hex = ROPE) {
  const n = Math.round(turns * 12), points = [], drift = R.of(0, TAU);
  for (let i = 0; i <= n; i++) {
    const a = i / 12 * TAU, lap = i / 12, k = r * (1 - 0.07 * (lap % 3) + 0.06 * Math.sin(a * 0.31 + drift));
    points.push([Math.sin(a) * k + 0.012 * Math.sin(lap * 2.4 + drift), thick * (0.9 + 1.25 * lap * (1 - 0.05 * lap)), Math.cos(a) * k * 0.94]);
  }
  const [x, , z] = points[0];
  points.unshift([x + r * 0.9, thick * 0.9, z + r * R.of(0.2, 0.8)], [x + r * 0.35, thick * 0.9, z + r * 0.12]);
  m.tube(line(P, points), thick, 3, look(tone(hex, R), KIND.rope, { extra: R.of(0, 0.4) }));
}

/** A dead fish along x, its nose to +x, on its side: `long` metres */
function fish(m, P, long, R, dry = 0) {
  const back = look(tone(dry ? 0x6d5d48 : 0x59666a, R), KIND.plain, { extra: dry ? 0.3 : 0.95 }), first = vertices(m), sides = 6;
  // (the axis of `spun` becomes the fish's length: its belly to +z, its back to -z)
  spun(m, P.at(0, 0, 0, 0, 0, -Math.PI / 2), [[0.18, -0.4], [0.9, -0.1], [1, 0.18], [0.72, 0.36], [0.08, 0.48]].map(([r, y]) => [r * long * 0.15, y * long]), sides,
    look(tone(dry ? 0xa3906f : 0xabb0ac, R), KIND.plain, { extra: dry ? 0.25 : 1 }), (x, y, z) => [x * 0.36, y, z]);
  for (let i = first; i < vertices(m); i++) {
    const up = -Math.cos((i - first) % (sides + 1) / sides * TAU + Math.PI);
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.round(lerp(m.tint[i * 4 + c], back.tint[c], clamp(up * 1.2)));
  }
  scrap(m, line(P, [[-long * 0.36, 0, 0], [-long * 0.54, 0.004, long * 0.12], [-long * 0.47, 0, 0], [-long * 0.54, 0.004, -long * 0.12]]), back);
  scrap(m, line(P, [[long * 0.16, 0.002, -long * 0.1], [-long * 0.08, 0.002, -long * 0.18], [-long * 0.2, 0.002, -long * 0.06]]), back);
}

/** A meal on a round tray of tinned copper: a hill of rice with fish on it */
export function meal(m, at, { r = 0.33, seed = 1 } = {}) {
  const R = chance(seed, 31), P = place(at), tin = look(0xb49a72, KIND.metal, { extra: 0.55 }), rice = look(0xcfbd96, KIND.plain, { extra: 0.1 }), n = 26;
  spun(m, P, [[0.02, 0.004], [r * 0.9, 0.004], [r, 0.03], [r * 1.02, 0.036]], 30, tin);
  spun(m, P, [[r * 1.02, 0.036], [r * 0.985, 0.03], [r * 0.88, 0.011], [0.02, 0.011]], 30, tin);
  const hill = (t, a) => { const k = 0.79 * r * t * (1 + 0.05 * Math.sin(a * 3 + 1) + 0.03 * Math.sin(a * 7)), y = 0.012 + 0.1 * (1 - t ** 2.4) * (1 + 0.1 * Math.sin(a * 2 + 2) * t); return [Math.cos(a) * k, y + 0.003 * Math.sin(a * 13 + t * 29) * t, Math.sin(a) * k]; };
  m.skin([0.03, 0.2, 0.4, 0.6, 0.78, 0.92, 1].map((t) => Array.from({ length: n + 1 }, (_, j) => P(...hill(t, j / n * TAU)))), rice, { closed: true });
  for (let i = 0; i < 240; i++) { // (grains, or it would be a stone)
    const a = R.of(0, TAU), t = Math.sqrt(R()) * 1.12, [x, y, z] = hill(Math.min(t, 1), a), o = t > 1 ? t : 1;
    lump(m, P.at(x * o, y + 0.001, z * o, R.of(0, 3), R.of(-0.5, 0.5)), [0.0062, 0.0026, 0.0026], look(tone(0xdccba4, R, 0.08), KIND.plain), { sides: 4, rings: 1 });
  }
  for (const [x, z, turn, long] of [[-0.03, -0.05, 0.4, 0.3], [0.04, 0.055, 0.55, 0.27]]) fish(m, P.at(x, 0.128, z, turn, 0, 0.03), long, R, 1);
}

/** One valve of a pearl oyster, hinge at the back, `r` metres: rough outside (up), mother-of-pearl inside */
function valve(m, P, r, R, open) {
  const n = 6, rim = Array.from({ length: n }, (_, k) => {
    const a = (k + 0.5) / n * TAU, q = r * (Math.cos(a) < -0.6 ? 0.72 : R.of(0.9, 1.08));
    return P(Math.sin(a) * q, 0, Math.cos(a) * q);
  });
  const crown = P(0, r * 0.3, -r * 0.2), up = P.way(0, 1, 0);
  const outside = look(tone(0x877a68, R, 0.22), KIND.plain, { extra: 0.05 });
  const inside = look(tone(0xd9cfc0, R, 0.08), KIND.plain, { extra: 1 });
  for (const [s, sign] of open ? [[inside, -1], [outside, 1]] : [[outside, 1]]) {
    const first = vertices(m), nrm = (x, y, z) => P.way(x * sign, y * sign, z * sign);
    m.vertex(sign > 0 ? crown : crown.map((v, i) => v - up[i] * r * 0.05), nrm(0, 1, 0), s, 0, 0);
    rim.forEach((p, k) => {
      const a = (k + 0.5) / n * TAU;
      m.vertex(p, nrm(Math.sin(a) * 0.55, 0.83, Math.cos(a) * 0.55), s, k * 0.02, r);
    });
    for (let k = 0; k < n; k++) {
      const a = first + 1 + k, b = first + 1 + (k + 1) % n;
      if (sign > 0) m.triangle(first, a, b); else m.triangle(first, b, a);
    }
  }
}

/** A pearl oyster of good size kept for its mother-of-pearl: one half open on the other, the hinge at the back */
export function keepsake(m, at, { r = 0.068, seed = 1 } = {}) {
  const R = chance(seed, 33), P = place(at);
  for (const Q of [P.at(0, 0, 0, 0, Math.PI), P.at(0, 0.004, 0, 0, 0.95)]) {
    const n = 18, pearl = look(0xe8e0d6, KIND.shell, { extra: 1 }), rough = look(0x6f665a, KIND.plain, { extra: 0.1 }), rim = (a) => r * (1 + 0.05 * Math.sin(a * 5) + 0.03 * Math.sin(a * 9)) * (Math.cos(a) < -0.55 ? 0.8 : 1);
    const cup = (lift) => [0.02, 0.35, 0.65, 0.88, 1].map((t) => Array.from({ length: n + 1 }, (_, j) => { const a = j / n * TAU, q = rim(a) * t; return Q(Math.sin(a) * q, lift + r * 0.2 * (1 - t * t), r * 0.9 + Math.cos(a) * q); }));
    m.skin(cup(0.003), rough, { closed: true });
    m.skin(cup(0).map((row) => [...row].reverse()), pearl, { closed: true });
  }
}

// ---- Shade ----

/**
 * Palm-leaf mats over a lane or before a shop, on battens that go the short way across it and are tied up at the corners.
 * That bazaar lanes were shaded so is known from photographs of the Gulf's towns; the lashing is a guess. shadow: false where
 * covers.js works out their shade.
 */
export function matCover(m, corners, { seed = 1, sag = 0.25, age = 0.5, poles: props = [], shadow = true } = {}) {
  const R = chance(seed, 1), far = (p, q) => Math.hypot(...p.map((v, i) => v - q[i]));
  const across = far(corners[0], corners[1]) + far(corners[3], corners[2]) <= far(corners[1], corners[2]) + far(corners[0], corners[3]);
  let [a, b, c, d] = across ? corners : [...corners.slice(1), corners[0]];
  if ((b[2] - a[2]) * (d[0] - a[0]) < (b[0] - a[0]) * (d[2] - a[2])) [a, b, c, d] = [b, a, d, c]; // (so that the upper side is the front)
  const span = (far(a, b) + far(d, c)) / 2, length = (far(b, c) + far(a, d)) / 2, n = Math.min(6, Math.max(2, Math.round(length / 1.25)));
  const dents = Array.from({ length: n + 1 }, () => R.of(0.55, 1.2)), phase = R.of(0, TAU);
  // u from side to side, v along the lane: the battens give a little, the mats sink between them
  const batten = (v) => dents[Math.round(clamp(v) * n)];
  const over = (u, v) => {
    const k = 4 * clamp(u) * (1 - clamp(u)), between = Math.abs(Math.sin(v * n * Math.PI));
    const y = sag * (0.42 * k * batten(v) + between * (0.22 + 0.4 * k)) + 0.018 * Math.sin(u * 9 + v * 13 + phase);
    return [0, 1, 2].map((i) => lerp(lerp(a[i], b[i], u), lerp(d[i], c[i], u), v) - (i === 1 ? y : 0));
  };
  const outU = [0, 1, 2].map((i) => (b[i] - a[i]) / span), outV = [0, 1, 2].map((i) => (d[i] - a[i]) / length);
  const columns = Math.min(6, Math.max(3, Math.round(span / 0.7)));
  const piece = (u0, u1, v0, v1, nu, nv, s, below, skew, lift) => m.skin(Array.from({ length: nv + 1 }, (_, i) => Array.from({ length: nu + 1 },
    (_, j) => {
      // (no edge is straight, and none lies flat)
      const e = i === 0 || i === nv ? 1 : 0, u = lerp(u0, u1, j / nu) + (j === 0 || j === nu ? 0.05 * Math.sin(i * 2.6 + v0 * 31) / span : 0);
      const v = lerp(v0, v1, i / nv) + skew * (u - 0.5) + e * 0.045 * Math.sin(j * 2.2 + v0 * 40 + i) / length, p = over(u, v);
      return [p[0], p[1] + lift - e * 0.03 * Math.sin(u * 17 + v * 5), p[2]];
    })), s, { both: true, back: below, at: (i, j) => [lerp(u0, u1, j / nu) * span * WEAVE, lerp(v0, v1, i / nv) * length * WEAVE] });
  const torn = age > 0.25 ? Math.floor(R() * n) : -1, casting = m.casting;
  m.casting = shadow;
  for (let i = 0; i < n; i++) {
    const old = clamp(age + R.of(-0.3, 0.3)), hex = tone(R.pick([0xa38d63, 0xb09c70, 0x8f7c5a]), R), sacking = i !== torn && R() < 0.22; // (here and there an old sack or a piece of sail does instead)
    const top = sacking ? look(tone(R.pick([0xcdbb95, 0xb8a47c]), R), KIND.cloth, { extra: 1, glow: 0.32 }) : look(hex, KIND.matting, { extra: old, glow: 0.3 });
    const below = sacking ? { ...top, glow: 92, shade: 165 } : look(hex, KIND.matting, { extra: old, glow: 0.42, shade: 0.62 });
    const u0 = R.of(-0.03, 0.05), u1 = 1 - R.of(-0.03, 0.05), v0 = i / n - R.of(0.02, 0.09) / length, v1 = (i + 1) / n + R.of(-0.12, 0.08) / length;
    const from = vertices(m), skew = R.of(-0.09, 0.09) / length, lift = 0.028 + (i % 2) * 0.014, put = (...w) => piece(...w, top, below, skew, lift);
    if (i === torn) {
      // Rotted through beside a batten: three pieces of mat round the hole
      const h0 = R.of(0.25, 0.5), h1 = h0 + R.of(0.12, 0.2), low = lerp(v0, v1, R.of(0.35, 0.6));
      put(u0, h0, v0, v1, 2, 3);
      put(h1, u1, v0, v1, 2, 3);
      put(h0, h1, v0, low, 1, 2);
      fray(m, over(h0, low), over(h1, low), [outV[0], -0.5, outV[2]], 0.07, [0.03, 0.16], below, R);
      fray(m, over(h1, low), over(h1, v1), [-outU[0], -0.4, -outU[2]], 0.09, [0.03, 0.12], below, R);
    } else put(u0, u1, v0, v1, columns, 3);
    wear(m, from, R, 0.13, 0.9);
    if (i === (torn + 1) % n) {
      const u = R.of(0.25, 0.6), v = lerp(v0, v1, R.of(0.2, 0.45)), sew = tone(0x9a8d74, R);
      piece(u, u + 0.5 / span, v, v + 0.42 / length, 2, 1, look(sew, KIND.matting, { extra: 1, glow: 0.2 }), look(sew, KIND.matting, { extra: 1, shade: 0.7, glow: 0.2 }), 0.03, lift + 0.02);
    }
    fray(m, over(u0, v0), over(u0, v1), [-outU[0], -0.25, -outU[2]], 0.11, [0.02, 0.17], below, R, { wide: 0.009, face: [0, -1, 0] });
    fray(m, over(u1, v0), over(u1, v1), [outU[0], -0.25, outU[2]], 0.11, [0.02, 0.17], below, R, { wide: 0.009, face: [0, -1, 0] });
  }
  for (const [v, sign] of [[0, -1], [1, 1]]) {
    const at = (u) => { const p = over(u, v); return [p[0], p[1] + 0.02, p[2]]; };
    const loose = look(0x9c8762, KIND.matting, { extra: age, glow: 0.3 });
    for (let i = 0; i < 3; i++) fray(m, at(i / 3), at((i + 1) / 3), [outV[0] * sign * 0.45, -1, outV[2] * sign * 0.45], 0.1, [0.02, 0.26], loose, R, { wide: 0.012 });
  }
  m.casting = casting;
  const wood = () => look(tone(0x6f6152, R), KIND.pole, { extra: R.of(0.4, 0.9), shade: 0.7 });
  for (let i = 0; i <= n; i++) {
    const v = lerp(0.012, 0.988, i / n), e0 = R.of(-0.02, 0.02), e1 = 1 + R.of(-0.02, 0.02);
    m.tube([0, 0.33, 0.67, 1].map((t) => { const p = over(lerp(e0, e1, t), v); return [p[0], p[1] - 0.012, p[2]]; }), (t) => lerp(0.028, 0.02, t), 3, wood(), { caps: false });
  }
  const rope = look(tone(ROPE, R), KIND.rope, { extra: 0.2 });
  for (const [p, u, v] of [[a, 0.07, 0.015], [b, 0.93, 0.015], [c, 0.93, 0.985], [d, 0.07, 0.985]]) {
    const q = over(u, v);
    m.tube([[p[0], p[1] + 0.05, p[2]], q, [q[0] + R.of(-0.04, 0.04), q[1] - R.of(0.15, 0.4), q[2] + R.of(-0.04, 0.04)]], 0.008, 3, rope, { caps: false });
  }
  for (const [x, z, ground] of props) {
    // The height of the mats over the pole's foot, found by looking for it
    let best = Infinity, y = 0;
    for (let i = 0; i <= 160; i++) {
      const p = over((i % 13) / 12, Math.floor(i / 13) / 12), l = Math.hypot(p[0] - x, p[2] - z);
      if (l < best) { best = l; y = p[1]; }
    }
    const first = vertices(m), lean = () => R.of(-0.05, 0.05);
    m.foot = ground;
    const up = y + R.of(0.08, 0.22), knots = R.of(0, 9);
    m.tube(Array.from({ length: 7 }, (_, i) => [x + lean() * (1 - i / 6), lerp(ground - 0.1, up, i / 6), z + lean() * (1 - i / 6)]), (t) => lerp(0.043, 0.03, t) * (1 + 0.09 * Math.sin(t * 23 + knots)), 6, wood());
    wear(m, first, R, 0.2, 0.3);
    m.tube(ring(x, y - 0.02, z, 0.045, 0, 5, 0.6).map(([px, py]) => [px, y - 0.03 + (py - y) * 0.4, z + (py - y + 0.02) * 1.4]), 0.012, 3, rope, { caps: false });
    rest(m, first, ground);
  }
}

// ---- Baskets, sacks, jars ----

/** Something square and soft along x, half sizes [x, y, z]: a bale, a bolt of cloth. rows: [along -1 .. 1, how full 0 .. 1] */
function parcel(m, P, [rx, ry, rz], rows, sides, s, R, loose = 0.02, fine = 1) {
  const p = R.of(0, TAU);
  spun(m, P.at(0, 0, 0, 0, 0, -Math.PI / 2), rows.map(([along, full]) => [full, along * rx]), sides, s, (x, y, z, i, a) => {
    const [sx, sz] = squared(x, z, 6), k = 1 + loose * Math.sin(a * 2 + p + i * 1.7);
    return [sx * k * ry, y * (1 + loose * Math.sin(a + p)), sz * k * rz];
  }, { fine });
}

const FOLDED = [[-1, 0.02], [-1, 0.96], [1, 0.96], [1, 0.02]]; // (rows for it: a length of cloth, folded)
const DYES = [0x3c4658, 0x70473c, 0xc6bca4, 0x957c56, 0x6b5f52, 0x676b5b, 0xb5a892, 0x7a5f58];
const SACKING = 0.45; // (its threads are drawn for sails)
const FILLS = {
  dates: 0x6a4228, rice: 0xcdc2ab, limes: 0x8c8c50, onions: 0xa0705a, shell: 0xa89c88, charcoal: 0x2c2825, fish: 0x5c5342, cloth: 0x7c5a4c
};

/** The heap in the mouth of a basket or sack, `r` wide at height y in P, and single things on it, for about `deal` triangles */
function heap(m, P, r, y, rise, fill, R, deal) {
  const hex = FILLS[fill];
  const p0 = R.of(0, TAU), top = (x, z) => y + rise * (1 - (Math.hypot(x, z) / r) ** 1.7) + (fill === 'rice' ? 0.003 : 0.012) * Math.sin(x * 60 + p0) * Math.sin(z * 55);
  // (the pattern of shell heaps, at another size and without its shine, draws any heap of small things)
  const grain = { shell: 2.4, limes: 2.7, onions: 2, dates: 3.6, charcoal: 2 }[fill];
  const bed = look(tone(hex, R, 0.06), grain ? KIND.shell : fill === 'rice' ? KIND.plain : KIND.cloth, { extra: fill === 'shell' ? 0.45 : 0, shade: { rice: 1, limes: 0.45, onions: 0.45 }[fill] ?? 0.8 });
  spun(m, P, [[r, 0], [r * 0.64, 0], [r * 0.3, 0], [0, 0]], 9, bed, (x, _, z) => [x, top(x, z), z], { fine: grain ?? 1, flat: true });
  // Spread evenly but not in rows: a sunflower's order with some disorder in it
  const spread = (n, one, lift = 0) => {
    for (let i = 0; i < n; i++) {
      const q = r * 0.93 * Math.sqrt((i + 0.5) / n), a = i * 2.39996 + p0 + R.of(-0.25, 0.25), x = Math.sin(a) * q, z = Math.cos(a) * q;
      one(P.at(x, top(x, z) + lift, z, R.of(0, TAU), R.of(-0.3, 0.3), R.of(-0.3, 0.3)), i);
    }
  };
  if (fill === 'dates') {
    spread(Math.floor(deal / 10), (Q) => lump(m, Q.at(0, 0, 0, 0, 0, Math.PI / 2), [0.012, 0.022, 0.012], look(tone(R.pick([0x6b4224, 0x80522c, 0x4c2c18]), R), KIND.plain, { extra: 0.85 })), 0.004);
  } else if (fill === 'limes' || fill === 'onions') {
    // (fruit came from Oman, so perhaps limes; some have dried brown)
    const size = r * (fill === 'limes' ? 0.15 : 0.19), skins = fill === 'limes' ? [0x8a8c4a, 0x76803e, 0xa09a58, 0x6e5c40] : [0x96664c, 0x82503e, 0xa9835c];
    spread(Math.floor(deal / 15), (Q) => {
      const hex2 = tone(R.pick(skins), R), light = look(hex2, KIND.plain, { extra: 0.6 }), dark = look(hex2, KIND.plain, { extra: 0.3, shade: 0.4 }), k = size * R.of(0.85, 1.15);
      lump(m, Q, [k, k * 0.92, k], (y) => (y < 0 ? dark : light), { half: true, rings: 2 });
    }, size * 0.35);
  } else if (fill === 'charcoal') {
    spread(Math.floor(deal / 10), (Q) => lump(m, Q.at(0, 0, 0, 0, 0, R.of(0.6, 1.6)), [R.of(0.018, 0.03), R.of(0.03, 0.06), R.of(0.016, 0.03)], look(tone(0x231f1c, R), KIND.plain, { extra: R.of(0, 0.5) }), { rough: 0.25, R }), 0.01);
  } else if (fill === 'shell') {
    spread(Math.floor(deal / 12), (Q, i) => valve(m, Q.at(0, 0.012, 0, 0, i % 2 ? Math.PI : 0, 0), R.of(0.032, 0.05), R, true), 0.004);
  } else if (fill === 'fish') {
    const n = Math.floor(deal / 50);
    for (let i = 0; i < n; i++) {
      const x = R.of(-0.3, 0.3) * r, z = lerp(-0.6, 0.6, (i + 0.5) / n) * r;
      fish(m, P.at(x, top(x, z) + 0.022, z, (i % 2 ? Math.PI : 0) + R.of(-0.35, 0.35), 0, R.of(-0.12, 0.12)), r * R.of(1.35, 1.65), R);
    }
  } else if (fill === 'cloth') {
    for (let i = 0; i < 2; i++) {
      const Q = P.at(R.of(-0.15, 0.15) * r, y + rise * 0.7 + i * 0.05, R.of(-0.15, 0.15) * r, R.of(0, TAU), 0, R.of(-0.12, 0.12));
      parcel(m, Q, [r * 0.62, 0.028, r * 0.42], FOLDED, 8, look(tone(R.pick(DYES), R), KIND.cloth, { extra: 0.6 }), R, 0.07);
    }
  }
}

/** A soft basket plaited of palm leaf, with two rope ears */
export function basket(m, at, { r = 0.25, h = 0.2, fill = null, seed = 1 } = {}) {
  const R = chance(seed, 2), P = place(at), first = vertices(m), p = R.of(0, TAU), q = R.of(0, TAU), lean = R.of(-0.07, 0.07), soft = R.of(0.03, 0.07);
  m.foot = at.y;
  // (soft: it bags where the load pushes and the rim runs up and down)
  const bag = (x, y, z, i, a) => {
    const t = y / h, k = 1 + soft * t * Math.sin(2 * a + p) + soft * 0.5 * Math.sin(3 * a + q);
    return [x * k + lean * y, y * (1 + soft * 1.6 * Math.sin(2 * a + p + 1.3) * (t > 0.6 ? 1 : 0)), z * k];
  };
  const profile = [[0.74 * r, 0], [0.94 * r, 0.18 * h], [r, 0.62 * h], [1.05 * r, 0.93 * h], [1.03 * r, 1.03 * h], [0.93 * r, h], [0.88 * r, 0.6 * h]];
  if (!fill) profile.push([0.68 * r, 0.09 * h], [0.004, 0.07 * h]);
  const hex = tone(R.pick([0xb39d70, 0xa38d66, 0xbfac82]), R);
  spun(m, P, profile, ['limes', 'onions', 'fish'].includes(fill) ? 12 : 14, look(hex, KIND.basket, { extra: R() < 0.4 ? R.of(0.4, 0.9) : 0 }), bag, { fine: WEAVE });
  wear(m, first, R, 0.16, r);
  dim(m, first, (x, y, z) => (Math.hypot(x - at.x, z - at.z) < r * 0.9 && y < at.y + h * 0.9 && y > at.y + h * 0.05 ? 0.45 : 1));
  const rope = look(tone(ROPE, R), KIND.rope, { extra: 0.1 }), turn = R.of(0, TAU);
  for (const side of [1, -1]) {
    const flop = R.of(-0.5, 1), w = 0.3;
    m.tube(line(P, [-1, -0.7, -0.25, 0.25, 0.7, 1].map((t) => {
      const a = turn + (side > 0 ? 0 : Math.PI) + t * w, up = (1 - t * t) * r * 0.42, k = r * (1.0 + (1 - t * t) * 0.35 * flop);
      return [Math.sin(a) * k + lean * h, h * 0.93 + up * (1 - Math.abs(flop) * 0.4), Math.cos(a) * k];
    })), 0.009, 3, rope, { caps: false });
  }
  if (fill) heap(m, P, r * 0.9, h * 0.84, h * (fill === 'fish' ? 0.12 : R.of(0.2, 0.42)), fill, R, { limes: 140, onions: 140, fish: 150 }[fill] ?? 110);
  rest(m, first, at.y, { over: h * 0.6 });
}

/** A coarse sack, tied up or with its mouth rolled down over what is in it */
export function sack(m, at, { fill = 'rice', open = true, seed = 1 } = {}) {
  const R = chance(seed, 3), P = place(at), first = vertices(m), h = R.of(0.5, 0.68), r = R.of(0.19, 0.25), p = R.of(0, TAU);
  const lean = R.of(-0.2, 0.2), slump = R.of(0.02, 0.09), sides = 14;
  m.foot = at.y;
  const s = look(tone(R.pick([0xa39273, 0x958568, 0xb0a081]), R), KIND.cloth, { extra: 1, glow: 0.05 });
  const body = [[0.8, 0], [1.02, 0.05], [1.1, 0.2], [1.09, 0.42], [1.0, 0.62]];
  const profile = open ? [...body, [0.96, 0.74], [1.1, 0.74], [1.12, 0.8], [1.0, 0.84], [0.9, 0.76]]
    : [...body, [0.78, 0.8], [0.34, 0.92], [0.15, 0.95], [0.27, 1.02], [0.36, 1.1], [0.1, 1.0]];
  const shape = (x, y, z, i, a) => {
    const t = y / h, [sx, sz] = squared(x, z, lerp(4, 2, clamp(t * 1.3)));
    // Wrinkles that gather towards the string, and the load that sinks to one side
    const pleat = open ? 0.012 * Math.sin(a * 5 + i) : (i > 4 ? 0.16 : 0.02) * (Math.round(a / TAU * sides) % 2 ? 1 : -1);
    const k = 1 + slump * Math.sin(a * 2 + p + t * 2.4) + slump * 0.6 * Math.sin(a * 3 - t * 5 + p) + pleat;
    return [sx * k + lean * y * t, y * (1 + 0.05 * Math.sin(a + p) * t), sz * k * 0.86];
  };
  spun(m, P, profile.map(([k, y]) => [k * r, y * h]), sides, s, shape, { fine: SACKING });
  // Dirt, and less light in the folds under the string
  wear(m, first, R, 0.2, 0.16);
  if (!open) for (let i = first + 15 * 5; i < vertices(m); i++) if ((i - first) % 15 % 2) m.kind[i * 4 + 2] = Math.round(m.kind[i * 4 + 2] * 0.62);
  const rope = look(tone(ROPE, R), KIND.rope, { extra: 0.4 });
  if (open) {
    heap(m, P.at(lean * h * 0.6, 0, 0), r * 0.9, h * 0.765, h * R.of(0.05, 0.13), fill, R, 100);
  } else {
    m.tube(line(P, ring(lean * h * 0.9, 0, 0, 0.15 * r + 0.012, 0, 7).map(([x, y, z]) => [x, h * 0.95 + (x - lean * h * 0.9) * 0.2, z + y * 0.86])), 0.009, 3, rope, { caps: false });
    m.tube(line(P, [[lean * h * 0.9 + 0.03, h * 0.95, 0.03], [lean * h + 0.09, h * 0.9, 0.08], [lean * h + 0.12, h * 0.78, 0.13]]), 0.006, 3, rope, { caps: false });
  }
  rest(m, first, at.y);
}

/**
 * A water jar of porous clay: what sweats through it cools the rest. With `stand`, the wooden one that carpenters made for
 * such jars (Harrison: "water stands for the water jars"), a lid and a bowl to drink from; its form is a guess.
 */
export function jar(m, at, { h = 0.7, stand = false, seed = 1 } = {}) {
  const R = chance(seed, 4), P = place(at), first = vertices(m), foot = stand ? 0.32 : 0, p = R.of(0, TAU), out = R.of(0.006, 0.02);
  const Q = P.at(0, foot, 0, 0, stand ? 0 : R.of(-0.05, 0.05), stand ? 0 : R.of(-0.05, 0.05)), fat = R.of(0.92, 1.08);
  m.foot = at.y;
  const clay = look(tone(R.pick([0xb29c7c, 0xbfae92, 0xa98e70]), R), KIND.clay, { extra: R.of(0.5, 1) });
  spun(m, Q, [[0.1, 0], [0.175, 0.07], [0.29, 0.27], [0.345, 0.48], [0.335, 0.63], [0.25, 0.79], [0.165, 0.87], [0.15, 0.91], [0.185, 0.965], [0.195, 0.99],
    [0.17, 1], [0.135, 0.93], [0.13, 0.84]].map(([r, y]) => [r * h * fat, y * h]), 14, clay,
  (x, y, z, i, a) => [x * (1 + out * Math.sin(a * 2 + p)), y + out * 0.5 * h * Math.sin(a + p) * (i > 7 ? 1 : 0), z * (1 + out * Math.sin(a * 3))]);
  dim(m, first, (x, y, z) => (y > at.y + foot + h * 0.8 && y < at.y + foot + h * 0.95 && Math.hypot(x - at.x, z - at.z) < h * 0.142 * fat ? 0.2 : 1));
  // The water shows through from the belly down
  for (let i = first; i < vertices(m); i++) {
    const wet = 1 - 0.3 * smooth((foot + h * 0.62 - (m.position[i * 3 + 1] - at.y) + 0.05 * Math.sin(i * 1.7 + p)) / (h * 0.3));
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.round(m.tint[i * 4 + c] * wet);
  }
  if (stand) {
    const wood = look(tone(0x705840, R), KIND.wood, { extra: R.of(0.3, 0.8) }), w = h * 0.4, up = foot + h * 0.4;
    for (const [i, k] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const leg = P.at(i * w, 0, k * w, 0, k * 0.05, -i * 0.05);
      block(m, leg, [-0.022, 0.022], [0, up + R.of(0.02, 0.05)], [-0.022, 0.022], wood, R, { grain: 'y' });
    }
    for (const k of [-1, 1]) {
      for (const [y, t] of [[up - 0.06, 0.024], [0.13, 0.018]]) {
        block(m, P, [-w - 0.03, w + 0.03], [y, y + t * 2], [k * (w - 0.015) - t * 0.6, k * (w - 0.015) + t * 0.6], wood, R, { under: true });
        block(m, P, [k * (w - 0.015) - t * 0.6, k * (w - 0.015) + t * 0.6], [y - 0.02, y + t * 2 - 0.02], [-w, w], wood, R, { grain: 'z', under: true });
      }
    }
    // The jar's point stands on two cross pieces, over a bowl that catches the drops
    for (const k of [-1, 1]) block(m, P, [k * 0.07 - 0.02, k * 0.07 + 0.02], [foot - 0.03, foot + 0.02], [-w, w], wood, R, { grain: 'z', under: true });
    const lid = P.at(0, foot + h, 0, R.of(0, 3), 0.02, 0.02);
    spun(m, lid, [[h * 0.2, 0], [h * 0.215, 0.012], [h * 0.2, 0.024], [0.004, 0.026]], 9, look(tone(0x7a5a3c, R), KIND.plain, { extra: 0.2 }));
    bowl(m, lid.at(0.02, 0.025, 0.01), 0.062, 0.045, look(tone(0xc79a7e, R), KIND.metal, { extra: 0.35 }), 9);
    bowl(m, P.at(0.02, 0, 0), 0.12, 0.075, look(tone(0xb8a68a, R), KIND.clay), 12);
  }
  rest(m, first, at.y);
}

/** An open bowl, r wide and h high in P */
function bowl(m, P, r, h, s, sides = 10) {
  const first = vertices(m);
  spun(m, P, [[r * 0.45, 0], [r * 0.85, h * 0.45], [r, h], [r * 0.93, h], [r * 0.7, h * 0.4], [0.003, h * 0.14]], sides, s);
  for (let i = first + (sides + 1) * 4; i < vertices(m); i++) m.kind[i * 4 + 2] = Math.round(m.kind[i * 4 + 2] * 0.6);
}

// ---- The coffee house ----

/** A coffee pot, `tall` metres, its beak to +x: wide foot, narrow waist, a lid like a little dome */
function dallah(m, P, tall, s, R) {
  const k = tall, out = R.of(0.94, 1.06);
  spun(m, P, [[0.2, 0], [0.255, 0.07], [0.245, 0.2], [0.14, 0.44], [0.13, 0.52], [0.185, 0.67], [0.17, 0.71], [0.06, 0.835], [0.02, 0.87], [0.036, 0.92], [0.004, 1]]
    .map(([r, y]) => [r * k * out, y * k]), 9, s);
  m.tube(line(P, [[0.1, 0.5], [0.23, 0.535], [0.32, 0.61], [0.37, 0.72]].map(([x, y]) => [x * k, y * k, 0])), (t) => lerp(0.062, 0.012, t ** 0.8) * k, 5, s, { caps: false });
  m.tube(line(P, [[-0.17, 0.65], [-0.3, 0.655], [-0.35, 0.5], [-0.31, 0.3], [-0.24, 0.17]].map(([x, y]) => [x * k, y * k, 0])), 0.019 * k, 4, s, { caps: false });
}

/**
 * The hearth where coffee is made. Harrison: a man of standing has ten or a dozen pots, "three must be used to make coffee
 * properly", those of Hasa squat and with a heavy spout; the beans are roasted in "a long-handled, little, round frying-pan"
 * and pounded there and then in a mortar, the pestle ringing like a bell. The low clay box round the fire is a guess.
 */
export function coffee(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 5), P = place(at), first = vertices(m), L = 0.5, D = 0.31;
  m.foot = at.y;
  const mud = look(tone(0xa8947a, R), KIND.clay, { extra: 0.35 });
  spun(m, P, [[1.03, 0], [1.02, 0.1], [0.98, 0.17], [0.9, 0.185], [0.81, 0.165], [0.78, 0.07]], 16, mud, (x, y, z, i, a) => {
    const [sx, sz] = squared(x, z, 6), k = 1 + 0.015 * Math.sin(a * 3 + i);
    // (the wall is as thick on the short side as on the long one)
    return [sx * k * L, y + 0.012 * Math.sin(a * 2 + 1) * (i > 1 ? 1 : 0), sz * k * D - Math.sign(sz) * (i > 3 ? 0.03 : 0)];
  });
  dim(m, first, (x, y, z) => (y > at.y + 0.08 && Math.hypot(x - at.x, z - at.z) < 0.4 && y < at.y + 0.172 ? 0.4 : 1));
  wear(m, first, R, 0.2, 0.3);
  const ash = look(0x9a9088, KIND.plain, { extra: 0, shade: 0.8 });
  spun(m, P, [[1, 0.06], [0.55, 0.085], [0.2, 0.1], [0.003, 0.1]], 10, ash, (x, y, z, i, a) => [x * 0.42, y + 0.01 * Math.sin(a * 3 + i * 2), z * 0.23]);
  for (let i = 0; i < 13; i++) {
    const hot = i < 7, a = R.of(0, TAU), q = hot ? R.of(0, 0.09) : R.of(0.08, 0.2);
    const s = hot ? look(R.pick([0xff5a1c, 0xe8380e, 0xff7a2a]), KIND.flame, { extra: R.of(0.1, 0.32) }) : look(0x2a2522, KIND.plain);
    lump(m, P.at(Math.sin(a) * q * 1.4, 0.1 + R.of(0, 0.015), Math.cos(a) * q * 0.7, a, 0, R.of(-0.3, 0.3)), [R.of(0.025, 0.045), 0.02, 0.022], s, { rough: 0.2, half: true, R });
  }
  const metals = [0xd9bd84, 0xc79a7e, 0xd2b478];
  [[-0.27, 0.075, 0.02, 0.37], [0.25, 0.08, 0.03, 0.31], [0.03, 0.105, -0.1, 0.26]].forEach(([x, y, z, tall], i) => {
    const Q = P.at(x, y, z, R.of(-0.9, 0.5), 0, R.of(-0.03, 0.03)), from = vertices(m);
    dallah(m, Q, tall * R.of(0.95, 1.05), look(tone(metals[i], R, 0.08), KIND.metal, { extra: R.of(0.2, 0.5) }), R);
    // Soot from the fire up to the waist
    dim(m, from, (px, py) => lerp(0.35, 1, smooth((py - at.y - y - 0.01) / (tall * 0.35))));
  });
  // Before it: cups without handles on a copper tray, the mortar and the roasting pan
  const tray = P.at(R.of(-0.25, -0.12), 0, 0.62, R.of(0, 3)), copper = look(tone(0xd8b893, R), KIND.metal, { extra: 0.35 });
  spun(m, tray, [[0.17, 0], [0.2, 0.022], [0.206, 0.024], [0.185, 0.012], [0.003, 0.01]], 14, copper);
  const china = look(0xd8d0be, KIND.plain, { extra: 0.95 });
  for (const [x, z, y] of [[0.07, 0.05, 0], [-0.06, 0.09, 0], [-0.09, -0.03, 0], [0.03, -0.09, 0]]) {
    spun(m, tray.at(x, 0.011 + y, z, 0, R.of(-0.08, 0.08), R.of(-0.08, 0.08)), [[0.015, 0], [0.028, 0.02], [0.034, 0.045], [0.03, 0.044], [0.004, 0.012]], 6, china);
  }
  const brass = look(tone(0xcdb27c, R), KIND.metal, { extra: 0.35 }), pot = P.at(0.33, 0, 0.55);
  spun(m, pot, [[0.066, 0], [0.05, 0.035], [0.058, 0.09], [0.08, 0.175], [0.066, 0.175], [0.03, 0.06]], 9, brass);
  m.tube(line(pot, [[-0.02, 0.07, 0], [0.075, 0.3, 0.03]]), (t) => lerp(0.017, 0.012, t), 5, brass);
  const pan = P.at(0.12, 0.012, 0.74, R.of(0.4, 0.9));
  spun(m, pan, [[0.055, 0], [0.075, 0.022], [0.068, 0.02], [0.003, 0.006]], 9, look(0x37302a, KIND.metal, { extra: 1 }));
  m.tube(line(pan, [[0.07, 0.02, 0], [0.24, 0.035, 0], [0.4, 0.012, 0]]), 0.007, 3, look(0x37302a, KIND.metal, { extra: 1 }));
  rest(m, first, at.y, { over: 0.09, dark: 0.7, dust: 0.25 });
}

/** The high-backed bench of the coffee houses, here with sides and a mat to sit on. Known from later photographs; joints a guess */
export function settle(m, at, { w = 2.2, seed = 1 } = {}) {
  const R = chance(seed, 6), P = place(at), first = vertices(m), d = 0.62, seat = 0.45, high = R.of(1.05, 1.16), x = w / 2;
  m.foot = at.y;
  const hex = tone(R.pick([0x715840, 0x806a50, 0x655645]), R, 0.08), grey = R.of(0.35, 0.85), s = look(hex, KIND.wood, { extra: grey }), t = 0.03;
  const cut = (xs, ys, zs, grain, off = 0.004) => block(m, P, xs, ys, zs, s, R, { grain, off, under: ys[0] > 0.02 });
  const legs = w > 1.6 ? [-1, 0, 1] : [-1, 1];
  for (const i of legs) {
    const c = i * (x - t), tall = i ? seat + 0.27 : seat - 0.02;
    cut([c - t, c + t], [0, high + (i ? 0.05 : 0)], [-d / 2, -d / 2 + 2 * t], 'y');
    cut([c - t, c + t], [0, tall], [d / 2 - 2 * t, d / 2], 'y');
    cut([c - t * 0.6, c + t * 0.6], [seat - 0.1, seat - 0.03], [-d / 2, d / 2], 'z');
    if (!i) continue;
    lump(m, P.at(c, high + 0.075, -d / 2 + t), [0.028, 0.035, 0.028], s, { sides: 6, rings: 2 });
    cut([c - t * 1.3, c + t * 1.3], [tall, tall + 0.035], [-d / 2 + t, d / 2 + 0.03], 'z');
    for (let k = 1; k < 4; k++) cut([c - 0.012, c + 0.012], [seat, tall], [lerp(-d / 2, d / 2, k / 4) - 0.016, lerp(-d / 2, d / 2, k / 4) + 0.016], 'y');
  }
  cut([-x, x], [seat - 0.08, seat - 0.01], [d / 2 - 0.05, d / 2 - 0.015], 'x');
  cut([-x, x], [seat + 0.07, seat + 0.125], [-d / 2 + 0.012, -d / 2 + 0.045], 'x');
  cut([-x, x], [high - 0.09, high - 0.015], [-d / 2 + 0.01, -d / 2 + 0.05], 'x');
  cut([-x + 0.05, x - 0.05], [0.1, 0.14], [-d / 2 + 0.01, -d / 2 + 0.045], 'x');
  for (let i = 0; i < 6; i++) {
    const z = lerp(-d / 2 + 0.04, d / 2 - 0.07, i / 5), sink = R.of(-0.004, 0.004);
    cut([-x + 0.01, x - 0.01], [seat - 0.015, seat + 0.012 + sink], [z - 0.036, z + 0.036], 'x', 0.005);
  }
  const n = Math.round(w / 0.17), gone = Math.floor(R() * n * 1.6); // now and then a slat is missing
  for (let i = 0; i < n; i++) {
    const c = lerp(-x + 0.13, x - 0.13, i / (n - 1));
    if (i !== gone) cut([c - 0.019, c + 0.019], [seat + 0.11, high - 0.06], [-d / 2 + 0.02, -d / 2 + 0.036], 'y', 0.005);
  }
  rest(m, first, at.y);
  // The mat hangs over the front edge and is worn thin where people sit
  const half = x * R.of(0.62, 0.86), c = R.of(-0.1, 0.1) * w, old = tone(R.pick([0xb09a6e, 0x96785e, 0xa08c66]), R), wavy = R.of(0, TAU);
  const s2 = look(old, KIND.matting, { extra: R.of(0.3, 0.8) });
  m.skin([[0.35, d / 2 + 0.022], [seat + 0.02, d / 2 + 0.015], [seat + 0.024, 0.12], [seat + 0.024, -d / 2 + 0.07]].map(([y, z], i) => Array.from({ length: 7 }, (_, j) => {
    const px = c + lerp(-half, half, j / 6);
    return P(px + 0.02 * Math.sin(i + wavy), y + (i ? 0.006 : 0.03) * Math.sin(px * 6 + wavy + i), z + (i ? 0 : 0.012 * Math.sin(px * 9 + wavy)));
  })), s2, { both: true, at: (i, j) => [lerp(-half, half, j / 6) * WEAVE, [0, 0.12, 0.3, 0.7][i] * WEAVE] });
  fray(m, P(c - half, 0.355, d / 2 + 0.026), P(c + half, 0.355, d / 2 + 0.026), P.way(0, -1, 0.1), 0.05, [0.02, 0.09], s2, R, { wide: 0.009, face: P.way(0, 0, 1) });
}

/** A mat on the ground, its corners curled by the sun */
export function mat(m, at, { w = 2, d = 1.2, seed = 1 } = {}) {
  const R = chance(seed, 7), P = place(at), p = R.of(0, TAU), curl = [0, 0, 0, 0].map(() => R() ** 2 * 0.14), nx = 9, nz = 6;
  m.foot = at.y;
  const s = look(tone(R.pick([0xb09a6e, 0xbaa679, 0xa08468]), R), KIND.matting, { extra: R.of(0.15, 0.7) });
  const Y = (u, v) => {
    const corner = curl.reduce((sum, high, i) => sum + high * clamp(1 - Math.hypot((u - (i & 1)) * w, (v - (i >> 1)) * d) / 0.42) ** 2, 0);
    return 0.02 + corner + 0.009 * Math.sin(u * 11 + p) * Math.sin(v * 7 + p * 2);
  };
  const point = (u, v) => P((u - 0.5) * w + 0.03 * Math.sin(v * 5 + p), Y(u, v), (0.5 - v) * d + 0.03 * Math.sin(u * 6 + p));
  m.skin(Array.from({ length: nz + 1 }, (_, i) => Array.from({ length: nx + 1 }, (_, j) => point(j / nx, i / nz))), s,
    { both: true, back: { ...s, shade: 90 }, at: (i, j) => [j / nx * w * WEAVE, i / nz * d * WEAVE] });
  for (const [u, way] of [[0, -1], [1, 1]]) {
    for (let i = 0; i < 3; i++) fray(m, point(u, i / 3), point(u, (i + 1) / 3), P.way(way, 0.02, 0), 0.045, [0.01, 0.07], s, R, { wide: 0.008, face: P.way(0, 1, 0) });
  }
}

// ---- Trade ----

/** Bales in sacking with bolts of cloth on them; cotton and silk piece goods came from India (Lorimer) */
export function bales(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 8), P = place(at), first = vertices(m);
  m.foot = at.y;
  const sacking = () => look(tone(R.pick([0xa39273, 0x94866b, 0xb0a081]), R), KIND.cloth, { extra: 1 }), h = R.of(0.19, 0.22);
  const bale = (x, y, z, turn, long) => {
    const Q = P.at(x, y + h, z, turn), rope = look(tone(ROPE, R), KIND.rope, { extra: 0.35 }), size = [long, h, 0.26];
    parcel(m, Q, size, [[-0.99, 0.02], [-1, 0.72], [-0.9, 0.97], [-0.45, 0.965], [0, 1.03], [0.45, 0.965], [0.9, 0.97], [1, 0.72], [0.99, 0.02]], 12, sacking(), R, 0.035, SACKING);
    for (const k of [-0.45, 0.45]) {
      m.tube(line(Q, Array.from({ length: 11 }, (_, i) => {
        const a = i / 10 * TAU, [sy, sz] = squared(Math.sin(a), Math.cos(a), 6);
        return [k * long + 0.01 * Math.sin(a), sy * h * 0.99, sz * 0.26 * 0.99];
      })), 0.011, 3, rope, { caps: false });
    }
  };
  bale(-0.02, 0, 0.02, R.of(-0.06, 0.06), 0.44);
  bale(R.of(-0.06, 0.06), 0, -0.56, R.of(-0.1, 0.1), 0.42);
  wear(m, first, R, 0.18, 0.22);
  // On the front one two piles of folded cloth, one length pulled down to be shown
  [-0.22, 0.21].forEach((x, pile) => {
    let y = h * 2 + 0.008;
    const n = pile ? 3 + Math.floor(R() * 2) : 4 + Math.floor(R() * 3);
    for (let i = 0; i < n; i++) {
      const t = R.of(0.022, 0.042), Q = P.at(x + R.of(-0.02, 0.02), y + t, 0.03 + R.of(-0.03, 0.03), R.of(-0.12, 0.12) + Math.PI / 2, 0, 0), hex = tone(R.pick(DYES), R);
      const s = look(hex, KIND.cloth, { extra: R.of(0.1, 0.8) }), size = [R.of(0.19, 0.24), t, R.of(0.16, 0.19)];
      parcel(m, Q, size, FOLDED, 8, s, R, 0.05);
      y += t * 1.93;
      if (i !== n - 1 || pile) continue;
      const px = R.of(0.1, 0.13);
      m.skin([[0.12, 0.315], [h * 2 - 0.05, 0.325], [y - 0.025, 0.31], [y + 0.012, 0.25], [y + 0.012, 0.02]].map(([sy, sz], r) => Array.from({ length: 6 }, (_, j) =>
        P(x + lerp(-px, px, j / 5) * (r < 2 ? 1.25 : 1), sy + (r ? 0 : 0.03 * Math.sin(j * 1.3)), sz + (r < 3 ? 0.014 * Math.sin(j * 2.1 + r) : 0)))), s, { both: true });
    }
  });
  // On the back one another bale's worth, laid crosswise
  let y = h * 2 + 0.01;
  for (let i = 0; i < 3; i++) {
    const t = R.of(0.04, 0.06), s = look(tone(R.pick(DYES), R), KIND.cloth, { extra: R.of(0.2, 0.9) });
    parcel(m, P.at(R.of(-0.05, 0.05), y + t, -0.55 + R.of(-0.04, 0.04), R.of(-0.15, 0.15)), [R.of(0.32, 0.4), t, R.of(0.17, 0.21)], FOLDED, 8, s, R, 0.05);
    y += t * 1.95;
  }
  rest(m, first, at.y);
}

/** Between two points [x, y, z]: lengths of cloth, new rope, a net or fish drying over a line; drop: how far they hang down */
export function hanging(m, a, b, { drop = 0.9, kind = 'cloth', seed = 1 } = {}) {
  const R = chance(seed, 9), l = Math.hypot(b[0] - a[0], b[2] - a[2]), sag = 0.05 * l, turn = Math.atan2(a[2] - b[2], b[0] - a[0]);
  const P = place({ x: a[0], y: a[1], z: a[2], turn }), rise = b[1] - a[1], Y = (x) => rise * x / l - sag * 4 * (x / l) * (1 - x / l);
  m.tube(line(P, Array.from({ length: 9 }, (_, i) => [i / 8 * l, Y(i / 8 * l), 0])), 0.008, 3, look(tone(ROPE, R), KIND.rope, { extra: 0.2 }), { caps: false });
  if (kind === 'cloth') {
    let x = 0.06 * l;
    while (x < l * 0.86) {
      const w = Math.min(R.of(0.5, 0.95), l * 0.95 - x), long = drop * R.of(0.7, 1.05), cols = 9, rows = 5, p = R.of(0, TAU), deep = R.of(0.035, 0.065);
      const s = look(tone(R.pick(DYES), R), KIND.cloth, { extra: R.of(0.1, 0.7), glow: 0.4 }), pinch = R.of(0.02, 0.12), from = vertices(m);
      const fold = (u, down) => deep * (0.35 + down) * Math.sin(u * 15 + p + down * 0.9);
      m.skin(Array.from({ length: rows + 1 }, (_, i) => Array.from({ length: cols + 1 }, (_, j) => {
        const u = j / cols, down = 1 - i / rows, px = x + w * (u + pinch * (0.5 - u) * (1 - down));
        return P(px, Y(px) + 0.01 - down * long * (1 + 0.04 * Math.sin(u * 5 + p)), fold(u, down) + 0.012);
      })), s, { both: true });
      // Less light in the folds, on each side in those that go in there
      const count = (rows + 1) * (cols + 1);
      for (let k = 0; k < count * 2; k++) {
        const down = 1 - Math.floor(k % count / (cols + 1)) / rows, wave = Math.sin(k % count % (cols + 1) / cols * 15 + p + down * 0.9) * (k < count ? 1 : -1);
        m.kind[(from + k) * 4 + 2] = Math.round(255 * lerp(1, 0.62 + 0.38 * wave, 0.35 + 0.4 * down));
      }
      // What hangs down behind the line
      m.skin([0, 1].map((t) => Array.from({ length: 6 }, (_, j) => {
        const u = 1 - j / 5, px = x + w * u, down = (1 - t) * 0.42;
        return P(px, Y(px) + 0.012 - down * long, Math.min(fold(u, down), fold(u - 0.1, down), fold(u + 0.1, down)) - 0.03 * (1 - t) - 0.008);
      })), s, { both: true });
      x += w + R.of(0.05, 0.3);
    }
  } else if (kind === 'rope') {
    const n = Math.max(1, Math.round(l / 0.6));
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5 + R.of(-0.2, 0.2)) * l / n, long = drop * R.of(0.6, 1), s = look(tone(R.pick([0x9a7d50, 0xa98e5e, 0x7f6238]), R), KIND.rope, { extra: R.of(0, 0.5) });
      for (let k = 0; k < 3; k++) {
        const wide = R.of(0.06, 0.1), high = long * R.of(0.46, 0.5), twist = R.of(-0.5, 0.5);
        m.tube(line(P, ring(x + (k - 1) * 0.016, Y(x) - high + 0.015, (k - 1) * 0.02, 1, 0, 15).map(([rx, ry, rz]) => {
          const u = rx - x - (k - 1) * 0.016, v = (ry - (Y(x) - high + 0.015));
          return [x + (k - 1) * 0.016 + u * wide * (1 - v * 0.55), Y(x) - high + 0.015 + v * high, rz + u * wide * twist * (1 - v) * 0.5];
        })), 0.011, 3, s, { caps: false });
      }
      m.tube(line(P, ring(x, Y(x) - long * 0.3, 0, 0.05, 0, 6).map(([rx, ry, rz]) => [rx, Y(x) - long * 0.3 + (rx - x) * 0.3, rz + (ry - Y(x) + long * 0.3) * 0.9])), 0.01, 3, s, { caps: false });
    }
  } else if (kind === 'net') {
    // Diamond meshes, gathered on the line and heavy at the foot. The cords are drawn far thicker and wider apart than real
    // ones: at walking distance that is what a net looks like
    const s = look(tone(0x5e4f3c, R), KIND.plain), p = R.of(0, TAU), n = Math.round(l / 0.13), slope = drop / 0.95;
    const hang = (u, t, x = lerp(0.04, 0.96, clamp(u / l)) * l) => P(x, Y(x) - t * drop * (0.88 + 0.12 * Math.sin(x * 4.1 + p)), 0.05 * Math.sin(x * 8 + p) * (0.3 + t) + 0.03 * Math.sin(x * 19 + t * 3));
    for (let i = -Math.round(slope / 0.13 * 0.9); i < n; i++) {
      const x0 = i / n * l;
      for (const lean of [1, -1]) {
        const start = lean > 0 ? x0 : l - x0, points = [];
        for (let k = 0; k <= 4; k++) {
          const x = start + lean * slope * 0.9 * k / 4;
          if (x > 0.02 * l && x < 0.98 * l) points.push(hang(x, k / 4));
        }
        if (points.length > 1) m.tube(points, 0.0035, 3, s, { caps: false });
      }
    }
    m.tube(Array.from({ length: 10 }, (_, i) => hang(lerp(0.04, 0.96, i / 9) * l, 1)), 0.009, 3, s, { caps: false });
    for (let i = 0; i < Math.round(l / 0.3); i++) {
      const [x, y, z] = hang((i + 0.5) / Math.round(l / 0.3) * l, 1);
      lump(m, place({ x, y, z, turn }).at(0, 0, 0, 0, 0, Math.PI / 2), [0.022, 0.045, 0.022], look(tone(0x8a7354, R), KIND.plain));
    }
  } else if (kind === 'fish') {
    // Split, salted and dried: fish went inland and overseas so
    const n = Math.max(2, Math.round(l / 0.2)), string = look(ROPE, KIND.rope);
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5 + R.of(-0.25, 0.25)) * l / n, long = Math.min(drop, R.of(0.24, 0.42)), tie = R.of(0.04, 0.1);
      m.tube(line(P, [[x, Y(x), 0], [x, Y(x) - tie - long * 0.08, 0.004]]), 0.003, 3, string, { caps: false });
      fish(m, P.at(x, Y(x) - tie - long * 0.5, 0.01, R.of(-0.9, 0.9), 0, -Math.PI / 2).at(0, 0, 0, 0, Math.PI / 2 + R.of(-0.2, 0.2)), long, R, 1);
    }
  }
}

// What stands on a shop's two shelves: [what, colours, how many]
const WARES = {
  cloth: ['bolt', DYES, 8], rope: ['roll', [0x9a7d50, 0x7f6238], 6], gear: ['roll', [0x8a7048, 0x6d5535], 6], jars: ['pot', [0xb07a52, 0x9d6b48, 0xc09468], 7], coffee: ['pot', [0x9a7040, 0x8b6a3f, 0xc7b28a], 7],
  pearls: ['chest', [0x5b3c25, 0x7a2f28, 0x4a5140], 4], dates: ['roll', [0xa38a5c, 0x8d7549], 6], rice: ['roll', [0xb8a683, 0xa8946c], 6], baskets: ['tub', [0xb49a62, 0xa58b58], 6], mats: ['roll', [0xb49a62, 0x9f8a5e], 6]
};
/** Wares on the shelves at the back of a shop, w wide (the shelves are houses.js'): coarse, for nobody sees them close */
export function shelves(m, at, { w = 2.3, trade = 'dates', seed = 1 } = {}) {
  const R = chance(seed, 31), P = place(at), [what, hues, count] = WARES[trade] || WARES.dates;
  for (const up of [0.785, 1.335]) {
    let x = -w / 2 + R.of(0.08, 0.2);
    for (let i = 0; i < count && x < w / 2 - 0.16; i++) {
      const hex = tone(R.pick(hues), R), size = R.of(0.8, 1.15);
      if (what === 'bolt') {
        const wide = R.of(0.13, 0.2), high = R.of(0.16, 0.42);
        block(m, P, [x, x + wide], [up, up + high], [-0.1, 0.16], look(hex, KIND.cloth, { extra: 0.4 }), R, { off: 0.012 });
        x += wide + 0.012;
      } else if (what === 'chest') {
        block(m, P, [x, x + 0.4 * size], [up, up + 0.24 * size], [-0.12, 0.16], look(hex, KIND.wood, { extra: 0.3 }), R, { off: 0.006 });
        x += 0.4 * size + R.of(0.06, 0.2);
      } else if (what === 'roll') {
        const r = 0.09 * size;
        spun(m, P.at(x + r, up + r, 0, 0, Math.PI / 2), [[r * 0.4, 0.17], [r * 0.95, 0.165], [r, 0.12], [r, -0.12]].reverse(), 7, look(hex, trade === 'rice' ? KIND.cloth : KIND.matting, { extra: 0.5 }));
        x += r * 2 + 0.03;
      } else {
        const r = (what === 'tub' ? 0.15 : 0.1) * size, tall = (what === 'tub' ? 0.18 : 0.3) * size;
        const shape = what === 'tub' ? [[r * 0.8, 0], [r, tall], [r * 0.9, tall], [r * 0.7, tall * 0.3]] : [[r * 0.55, 0], [r, tall * 0.4], [r * 0.85, tall * 0.68], [r * 0.36, tall * 0.84], [r * 0.5, tall]];
        spun(m, P.at(x + r, up, R.of(-0.03, 0.05)), shape, 7, look(hex, what === 'tub' ? KIND.basket : trade === 'coffee' && R() < 0.6 ? KIND.metal : KIND.clay, { extra: 0.5 }));
        x += r * 2 + R.of(0.02, 0.12);
      }
    }
  }
}

/**
 * What a shop shows outside, over its bench, `high` metres up to the beam: a strip of sacking against the low sun, on two sticks,
 * and wares on nails and cords. Bazaars of the time were hung full of them (photographs of Baghdad, 1932, show the same); which hung where is a guess.
 */
export function front(m, at, { w = 2.3, high = 2.05, trade = 'dates', seed = 1 } = {}) {
  const R = chance(seed, 37), P = place(at), cord = look(tone(ROPE, R), KIND.rope, { extra: 0.2 });
  if (seed % 3 !== 1) {
    const reach = R.of(0.75, 0.95), drop = R.of(0.24, 0.4), half = w / 2 + R.of(0.05, 0.2), p = R.of(0, TAU), n = 6;
    const y = (t) => high + 0.27 - drop * t - 0.09 * Math.sin(t * Math.PI), s = look(tone(R.pick([0xb7a98d, 0x9a8a6c, 0x7d5a45, 0x8f8d80]), R), KIND.cloth, { extra: 1, glow: 0.24 });
    const row = (t, hang = 0) => Array.from({ length: n + 1 }, (_, j) => { const u = j / n * 2 - 1; return P(u * half * (1 + 0.03 * t), y(t) - 0.05 * t * (1 - u * u) * 1.4 - hang * (1 + 0.3 * Math.sin(j * 2.3 + p)) + 0.012 * Math.sin(j * 1.9 + p), 0.05 + reach * t + (hang ? 0.012 * Math.sin(j * 3.1 + p) : 0)); });
    const first = vertices(m);
    m.skin([row(1, 0.13), row(1), row(0.5), row(0)], s, { both: true, back: { ...s, shade: 150 } });
    wear(m, first, R, 0.16, 0.5);
    const wood = look(tone(0x75654f, R), KIND.pole, { extra: 0.6 });
    for (const e of [-1, 1]) m.tube([P(e * half * 0.97, high - 0.55, 0.03), P(e * half, y(1) + 0.02, 0.06 + reach)], 0.017, 4, wood, { caps: false });
    m.tube([P(-half * 1.05, y(1) - 0.01, 0.05 + reach), P(half * 1.05, y(1) + 0.015, 0.05 + reach)], 0.016, 4, wood, { caps: false });
  }
  // Wares between the opening and the next shop
  for (const e of [-1, 1]) {
    const x = e * (w / 2 + R.of(0.1, 0.32)), top = high - R.of(0.02, 0.2), z = 0.19;
    if (R() < 0.25) continue;
    if (trade === 'cloth' || trade === 'rice') {
      const wide = R.of(0.2, 0.3), long = R.of(0.7, 1.15), s = look(tone(R.pick(DYES), R), KIND.cloth, { extra: 0.5 }), p = R.of(0, TAU);
      m.skin([1, 0.5, 0].map((t) => Array.from({ length: 6 }, (_, j) => P(x + (j / 5 - 0.5) * wide * 2 * (0.8 + t * 0.25), top - t * long * (1 + 0.05 * Math.sin(j * 2 + p)), z + 0.03 * Math.sin(j * 2.6 + p) * (0.4 + t)))), s, { both: true });
    } else if (trade === 'baskets' || trade === 'mats' || trade === 'dates') {
      for (let i = 0; i < 3; i++) {
        const r = R.of(0.13, 0.19);
        spun(m, P.at(x + R.of(-0.05, 0.05), top - 0.12 - i * 0.36, z, 0, Math.PI / 2), [[r, 0.05], [r * 0.9, 0.0], [r * 0.6, -0.03], [0.004, -0.035]].reverse(), 9, look(tone(R.pick([0xb49a62, 0xa88f5a]), R), KIND.basket, { extra: 0.7 }), undefined, { fine: WEAVE });
      }
    } else if (trade === 'coffee' || trade === 'jars') {
      for (let i = 0; i < 4; i++) {
        const r = R.of(0.07, 0.15);
        spun(m, P.at(x + (i % 2 - 0.5) * 0.24, top - 0.08 - i * 0.24, z, 0, Math.PI / 2), [[r, 0.03], [r * 0.92, 0.0], [r * 0.5, -0.006], [0.004, -0.008]].reverse(), 10, look(tone(R.pick([0xa86f45, 0xb08a4a]), R), KIND.metal, { extra: 0.55 }));
      }
    } else {
      for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) m.tube(line(P, ring(x + (i - 0.5) * 0.16, top - 0.3, z + k * 0.025, 0.13 + k * 0.012, 0, 9, 1.9)), 0.014, 3, look(tone(R.pick([0x9a7d50, 0x7f6238]), R), KIND.rope, { extra: 0.3 }), { caps: false });
    }
    m.tube([P(x, top + 0.06, z - 0.1), P(x, top - 0.04, z)], 0.006, 3, cord, { caps: false });
  }
}

/**
 * A pearl dealer's things on his chest. Lorimer: pearls are sorted by "a series of perforated bowls, called Tus ... made of
 * brass or copper", which "fit into one another, so as to form a nest or pile", four of them as a rule; weights are of agate
 * or brass, agate the more esteemed; Harrison: the captain keeps them in "a little bag made of red flannel". The chest, the
 * scales' foot (they may have been held in the hand) and the ledger are guesses.
 */
export function merchantTray(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 10), P = place(at), first = vertices(m), x = 0.41, z = 0.24, h = 0.27;
  m.foot = at.y;
  const wood = look(tone(0x543a28, R, 0.08), KIND.wood, { extra: 0.12 }), brass = look(tone(0xc6aa74, R, 0.06), KIND.metal, { extra: 0.4 });
  const put = (Q, xs, ys, zs, s, options) => block(m, Q, xs, ys, zs, s, R, { off: 0.0015, ...options });
  put(P, [-x, x], [0.02, h - 0.045], [-z, z], wood, { board: 0.11 });
  put(P, [-x - 0.012, x + 0.012], [h - 0.045, h], [-z - 0.012, z + 0.012], wood, { board: 0.17, under: true });
  for (const i of [-1, 1]) {
    for (const k of [-1, 1]) put(P, [i * (x - 0.03) - 0.035, i * (x - 0.03) + 0.035], [0, 0.03], [k * (z - 0.03) - 0.035, k * (z - 0.03) + 0.035], wood);
    put(P, [i * 0.23 - 0.018, i * 0.23 + 0.018], [0.02, h - 0.047], [z, z + 0.004], brass);
    put(P, [i * 0.23 - 0.018, i * 0.23 + 0.018], [h - 0.046, h + 0.003], [-z - 0.014, z + 0.016], brass);
    put(P, [i > 0 ? x - 0.045 : -x - 0.003, i > 0 ? x + 0.003 : -x + 0.045], [0.022, h - 0.047], [z - 0.02, z + 0.003], brass);
  }
  // The red cloth, down over the front edge, wrinkled
  const red = look(tone(0x74382e, R, 0.05), KIND.cloth, { extra: 0.35 }), p = R.of(0, TAU), wide = 0.2;
  const rows = [[h - 0.13, z + 0.024], [h - 0.05, z + 0.024], [h + 0.007, z + 0.018], [h + 0.008, z - 0.1], [h + 0.008, z - 0.22], [h + 0.008, -z + 0.07]];
  m.skin(rows.map(([y, pz], i) => Array.from({ length: 9 }, (_, j) => {
    const t = lerp(-1, 1, j / 8), ripple = Math.sin(t * 9 + p + i) * 0.5 + 0.5;
    return P(t * wide * (1 + 0.05 * Math.sin(i * 2 + p)), y + (i > 2 ? 0.005 * ripple : i ? 0 : 0.012 * Math.sin(t * 4 + p)), pz + (i < 2 ? 0.01 * ripple : 0));
  })), red, { both: true });
  const pearl = (Q, r) => lump(m, Q, [r, r * R.of(0.85, 1), r], look(R.pick([0xf2eadb, 0xeadfcb, 0xf0e2d6, 0xe3dccf]), KIND.plain, { extra: 1 }), { half: true, rings: 1 });
  [[-0.1, z - 0.07, 12, 0.0028, 0.028], [0.01, z - 0.05, 9, 0.0038, 0.027], [0.11, z - 0.08, 5, 0.0052, 0.026], [0.02, z - 0.16, 4, 0.0065, 0.05]].forEach(([px, pz, n, r, wideHeap]) => {
    for (let i = 0; i < n; i++) {
      const a = R.of(0, TAU), q = Math.sqrt(R()) * wideHeap;
      pearl(P.at(px + Math.sin(a) * q, h + 0.0155, pz + Math.cos(a) * q), r * R.of(0.8, 1.15));
    }
  });
  // Sieves: three left in the nest and one out, with pearls that would not go through
  const nest = P.at(-0.29, h + 0.002, 0.02, R.of(0, 3)), sieve = [[0.5, 0], [0.86, 0.2], [0.98, 0.55], [1, 0.72], [0.95, 0.72], [0.82, 0.26], [0.5, 0.07], [0.003, 0.06]];
  const holes = (Q, r, y, n) => {
    const dark = look(0x1c130b, KIND.plain);
    for (let i = 0; i < n; i++) {
      const q = r * Math.sqrt((i + 0.5) / n), a = i * 2.39996, k = r * 0.075, hx = Math.sin(a) * q, hz = Math.cos(a) * q;
      m.face3([[hx - k, hz], [hx, hz + k], [hx + k, hz], [hx, hz - k]].map(([u, v]) => Q(u, y, v)), Q.way(0, 1, 0), dark);
    }
  };
  spun(m, nest, sieve.map(([r, y]) => [r * 0.078, y * 0.078]), 12, brass);
  for (const [i, r] of [[1, 0.067], [2, 0.057]]) {
    spun(m, nest.at(0, 0.006 + i * 0.009, 0, 0, R.of(-0.04, 0.04), R.of(-0.04, 0.04)), (i < 2 ? sieve.slice(2, 6) : sieve.slice(2)).map(([sr, y]) => [sr * r, y * r]), 12, look(tone(0xab8660, R), KIND.metal, { extra: 0.35 }));
  }
  holes(nest.at(0, 0.0295, 0), 0.027, 0, 14);
  const out = P.at(-0.31, h + 0.006, 0.165, R.of(-0.3, 0.3), 0.16, 0.1);
  spun(m, out, sieve.map(([r, y]) => [r * 0.062, y * 0.055]), 12, brass);
  holes(out, 0.027, 0.0048, 14);
  for (let i = 0; i < 6; i++) pearl(out.at(R.of(-0.018, 0.018), 0.005, R.of(0, 0.028)), 0.0045);
  // The scales, a grain out of balance
  const scales = P.at(0.27, h, -0.05, R.of(-0.25, 0.25)), tip = R.of(0.012, 0.022), high = 0.235, arm = 0.105, thread = look(0x7a2a22, KIND.rope);
  spun(m, scales, [[0.042, 0], [0.04, 0.01], [0.007, 0.022], [0.0045, 0.12], [0.009, 0.135], [0.0045, 0.15], [0.002, high + 0.02]], 6, brass);
  m.tube(line(scales, [[-arm, high + tip, 0.008], [-arm * 0.4, high + tip * 0.3 + 0.007, 0.008], [arm * 0.4, high - tip * 0.3 + 0.007, 0.008], [arm, high - tip, 0.008]]), 0.0034, 4, brass);
  for (const side of [-1, 1]) {
    const top = high - side * tip, pan = scales.at(side * arm, top - 0.13, 0.008);
    spun(m, pan, [[0.02, 0], [0.037, 0.009], [0.035, 0.009], [0.002, 0.002]], 10, brass);
    for (let k = 0; k < 3; k++) m.tube(line(pan, [[Math.sin(k * 2.1) * 0.036, 0.009, Math.cos(k * 2.1) * 0.036], [0, 0.13, 0]]), 0.001, 3, thread, { caps: false });
  }
  [0.011, 0.0095, 0.008, 0.0065, 0.0055].forEach((r, i) => {
    const Q = P.at(0.21 + i * 0.031, h + 0.001, 0.12 + 0.01 * Math.sin(i), R.of(0, 2));
    lump(m, Q.at(0, r * 0.3, 0), [r, r * 1.3, r], i % 2 ? look(0x84523a, KIND.plain, { extra: 1 }) : brass, { sides: 6, rings: 2, half: true }); // (agate, brass)
  });
  // A ledger leans on the chest; the red bag lies on the lid
  const leather = look(tone(0x5a2418, R), KIND.plain, { extra: 0.55 }), book = P.at(x + 0.035, 0, 0.12, 0.35, 0, 0.16);
  put(book, [0, 0.006], [0, 0.24], [-0.085, 0.085], leather);
  put(book, [0.006, 0.028], [0.004, 0.234], [-0.08, 0.08], look(0xcdbd98, KIND.plain));
  put(book, [0.028, 0.034], [0, 0.24], [-0.085, 0.085], leather);
  const bag = P.at(0.31, h, 0.18, 0.6);
  spun(m, bag, [[0.02, 0], [0.031, 0.01], [0.027, 0.026], [0.009, 0.042], [0.016, 0.054], [0.003, 0.05]], 8, red, (bx, y, bz, i, a) => [bx * (1 + 0.12 * Math.sin(a * 4)) + y * 0.4, y, bz]);
  rest(m, first, at.y, { over: 0.1, dust: 0.25 });
}

// ---- Pearling ----

/**
 * What a diver takes to sea. Lorimer: a small bag of coir matting (diyin) hung from the neck, "a stone or lead sinker
 * weighing 10 to 14 lbs" with a noose for the foot, one rope to go down by and another to be hauled up by. The skin of
 * drinking water is from general descriptions of the boats.
 */
export function gear(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 11), P = place(at), first = vertices(m);
  m.foot = at.y;
  [[-0.5, 0.18, 0.12], [-0.2, 0.36, -0.75]].forEach(([x, z, tip], i) => {
    const r = R.of(0.14, 0.17), h = r * 1.55, p = R.of(0, TAU), Q = P.at(x, i ? r * 0.75 : 0, z, R.of(-0.6, 0.6), i ? 1.25 : 0, tip * 0.4), from = vertices(m);
    spun(m, Q, [[0.004, 0.01], [0.62, 0.02], [0.96, 0.3], [0.97, 0.7], [0.87, 1], [0.81, 0.98], [0.86, 0.6], [0.5, 0.14], [0.004, 0.1]].map(([k, y]) => [k * r, y * h]), 12,
      look(tone(0x7a6748, R), KIND.basket, { extra: 0 }), (bx, y, bz, row, a) => [bx * (1 + 0.1 * Math.sin(a * 2 + p)) + 0.06 * y, y * (1 + 0.06 * Math.sin(a * 2 + p)), bz * (1 - 0.14 * y / h)], { fine: WEAVE * 1.4 });
    for (let v = from + 13 * 6; v < vertices(m); v++) m.kind[v * 4 + 2] = Math.round(m.kind[v * 4 + 2] * 0.42); // the inside
    const [ex, ey, ez] = Q(r * 0.85, h * 0.96, 0), [fx, fy, fz] = Q(-r * 0.85, h * 0.96, 0), down = (y) => Math.max(at.y + 0.012, y);
    m.tube(curve([[ex, ey, ez], ...[0.2, 0.5, 0.8].map((t) => {
      const [ox, , oz] = P.way(0, 0, 1), k = Math.sin(t * Math.PI) * 0.24;
      return [lerp(ex, fx, t) + ox * k, i ? down(0) : down(lerp(ey, fy, t) - 0.08 * Math.sin(t * Math.PI)), lerp(ez, fz, t) + oz * k];
    }), [fx, fy, fz]], 8), 0.009, 3, look(tone(ROPE, R), KIND.rope, { extra: 0.5 }), { caps: false });
  });
  const rope = look(tone(0x8a6c42, R), KIND.rope, { extra: 0.5 });
  [[0.12, 0.42, 0], [0.4, 0.5, 1], [0.27, 0.23, 2]].forEach(([x, z, i]) => {
    const r = R.of(0.072, 0.085), Q = P.at(x, r * 0.72, z, R.of(0, TAU), Math.PI / 2 + R.of(-0.12, 0.12), 0);
    lump(m, Q, [r, r * R.of(1.35, 1.6), r * 0.8], look(tone(R.pick([0x8f8674, 0x9d927c, 0x7c7568]), R), KIND.plain, { extra: 0.12 }), { sides: 7, rings: 2, rough: 0.08, R });
    // Bound round its waist; above it the noose the diver puts his foot in
    m.tube(line(Q, ring(0, 0, 0, 1.03, 0, 9).map(([u, v]) => [u * r, r * 0.35 + 0.01 * u, v * r * 0.82])), 0.009, 3, rope, { caps: false });
    if (i < 2) m.tube(line(Q, curve([[-r * 0.6, r * 0.36, -0.5 * r], [-0.09, r * 1.9, -r * 0.4], [-0.06, r * 3.1, r * 0.1], [0.06, r * 3.2, r * 0.25], [0.09, r * 2, -r * 0.1], [r * 0.6, r * 0.36, -0.5 * r]], 11)), 0.01, 3, rope, { caps: false });
  });
  coil(m, P.at(-0.12, 0, -0.18), 0.2, 0.013, 2.9, R);
  coil(m, P.at(0.42, 0, -0.16, 2), 0.16, 0.011, 2.3, R, 0x7f6540);
  // A goat's skin of water, tied at neck and legs
  const skin = P.at(-0.62, 0.115, -0.3, 1.1 + R.of(-0.3, 0.3)), hide = look(tone(0x4d3b2d, R), KIND.plain, { extra: 0.4 });
  spun(m, skin.at(0, 0, 0, 0, 0, -Math.PI / 2), [[0.02, -0.4], [0.045, -0.34], [0.09, -0.3], [0.135, -0.18], [0.145, 0.02], [0.12, 0.2], [0.05, 0.3], [0.024, 0.34], [0.04, 0.41], [0.004, 0.4]], 8, hide,
    (x, y, z, i, a) => [x * 0.78 + 0.02 * Math.sin(y * 9), y, z * (1.16 + 0.05 * Math.sin(y * 21 + a))]);
  for (const [x, side] of [[-0.24, 1], [-0.24, -1], [0.2, 1], [0.2, -1]]) m.tube(line(skin, [[x, -0.02, side * 0.12], [x * 1.12, 0.0, side * 0.19], [x * 1.2, 0.03, side * 0.23]]), (t) => lerp(0.04, 0.014, t), 4, hide);
  m.tube(line(skin, ring(0.32, 0, 0, 0.032, Math.PI / 2, 6)), 0.007, 3, rope, { caps: false });
  rest(m, first, at.y, { over: 0.1 });
}

/**
 * A heap of net with its floats, and a dome-shaped trap of palm ribs. Lorimer has fish taken "both with nets and in tidal
 * weirs"; the trap is the gargur of living memory, then woven of palm ribs and not of wire.
 */
export function nets(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 12), P = place(at), first = vertices(m), p = R.of(0, TAU), q = R.of(0, TAU), rx = R.of(0.62, 0.78), rz = R.of(0.46, 0.56), high = R.of(0.26, 0.34);
  m.foot = at.y;
  // It was let down in folds, round and round: `fold` is 1 on their backs and 0 between them
  const fold = (a, t) => 0.5 + 0.5 * Math.sin(a - t * 12.5 + 1.1 * Math.sin(a * 2 + p));
  const heapAt = (a, t, lift = 0) => {
    const k = t * (1 + 0.09 * Math.sin(a * 3 + q)), inner = Math.min(1, t), up = high * (1 - inner ** 2.2) * (0.86 + 0.3 * t * Math.sin(a * 2 + q));
    return [Math.sin(a) * k * rx, Math.max(0.006, up + 0.075 * fold(a, t) * (t < 0.98 ? 1 : 0)) + lift, Math.cos(a) * k * rz];
  };
  const rows = [1.04, 0.92, 0.77, 0.62, 0.47, 0.32, 0.16, 0];
  spun(m, P, rows.map((t) => [t, 0]), 16, look(tone(0x8a7b64, R), KIND.basket), (x, y, z, i, a) => heapAt(a, Math.hypot(x, z)), { fine: 2, flat: true });
  for (let i = first; i < vertices(m); i++) {
    const j = i - first, a = (j % 17) / 16 * TAU + Math.PI, t = rows[Math.floor(j / 17)];
    m.kind[i * 4 + 2] = Math.round(255 * lerp(0.1, 0.95, fold(a, t)));
  }
  // Mesh by mesh (drawn wider than they are) over the heap, and to one side out over the ground
  const cord = look(tone(0x94836a, R), KIND.plain), side = R.of(-0.5, 0.5), out = ([x, , z]) => [(x - at.x) * 0.9, 0.6, (z - at.z) * 0.9];
  for (let i = 0; i < 30; i++) {
    const twist = i % 2 ? 1.7 : -1.7, a0 = i / 30 * TAU, end = R.of(0.12, 0.4);
    tape(m, line(P, Array.from({ length: 7 }, (_, k) => heapAt(a0 + twist * k / 6, lerp(1.06, end, k / 6), 0.018))), 0.0035, cord, out);
  }
  const flat = (a, t) => { const e = 1.42 + 0.09 * Math.sin(a * 5 + p), [x, , z] = heapAt(a, lerp(0.95, e, t)); return P(x, 0.012 + 0.012 * t * (1 - t), z); };
  for (let i = 0; i < 24; i++) {
    const a0 = side + lerp(-1.1, 1.1, (i >> 1) / 11), twist = i % 2 ? 0.55 : -0.55;
    tape(m, [0, 1 / 3, 2 / 3, 1].map((t) => flat(a0 + twist * t, t)), 0.0035, cord);
  }
  tape(m, Array.from({ length: 13 }, (_, i) => flat(side + lerp(-1.65, 1.65, i / 12), 1)), 0.006, cord);
  const edge = Array.from({ length: 13 }, (_, i) => { const t = i / 12; return heapAt(q + t * 4.4, 0.9 - 0.5 * t + 0.06 * Math.sin(t * 9), 0.02); });
  m.tube(line(P, edge), 0.009, 3, look(tone(ROPE, R), KIND.rope, { extra: 0.4 }), { caps: false });
  edge.forEach(([x, y, z], i) => {
    if (i % 2) return;
    lump(m, P.at(x, y + 0.02, z, p + i, 0, Math.PI / 2 + R.of(-0.3, 0.3)), [0.03, R.of(0.045, 0.065), 0.028], look(tone(0xa3917a, R), KIND.plain), { sides: 6 });
  });
  // The trap: ribs from the crown to the ground, rings tied to them, and the way in, wide outside and narrow within
  const r = R.of(0.38, 0.44), T = P.at(rx + r + 0.28, 0, R.of(-0.15, 0.15), R.of(-0.5, 0.3)), rib = look(tone(0xa08c68, R), KIND.pole, { extra: 0.3 });
  const dome = (a, t) => [Math.sin(a) * r * Math.sin(t * Math.PI / 2) ** 0.8, r * 1.12 * Math.cos(t * Math.PI / 2) + 0.012, Math.cos(a) * r * Math.sin(t * Math.PI / 2) ** 0.8];
  for (let i = 0; i < 12; i++) m.tube(line(T, [0.04, 0.3, 0.62, 1].map((t) => dome(i / 12 * TAU + 0.2 * (1 - t), t))), 0.0065, 3, rib, { caps: false });
  for (const t of [0.22, 0.48, 0.75, 1]) m.tube(line(T, Array.from({ length: 13 }, (_, i) => { const [x, y, z] = dome(i / 12 * TAU, t); return [x * 1.015, y, z * 1.015]; })), t === 1 ? 0.011 : 0.0055, 3, rib, { caps: false });
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * TAU, w = 0.13, c = [0, r * 0.42, r * 0.9];
    m.tube(line(T, [[c[0] + Math.sin(a) * w, c[1] + Math.cos(a) * w, c[2] + 0.05], [Math.sin(a) * 0.055, c[1] + Math.cos(a) * 0.055, r * 0.2]]), 0.0055, 3, rib, { caps: false });
  }
  m.tube(line(T, ring(0, r * 0.42, r * 0.95, 0.135, 0, 8)), 0.009, 3, rib, { caps: false });
  rest(m, first, at.y, { over: 0.12 });
}

/**
 * Opened shells. Lorimer: on the banks only the best three or four in a hundred were kept, for the trade in
 * mother-of-pearl; the rest went back into the sea. That a heap ashore would be a trader's stock is a guess.
 */
export function shells(m, at, { r = 1.6, h = 0.5, seed = 1 } = {}) {
  const R = chance(seed, 13), P = place(at), p = R.of(0, TAU), q = R.of(0, TAU), first = vertices(m);
  m.foot = at.y;
  // Tipped out here and there, never into one neat cone
  const edge = (a) => 0.94 + 0.09 * Math.sin(a * 2 + p) + 0.06 * Math.sin(a * 5 + q) + 0.03 * Math.sin(a * 9);
  const tips = [[0.12, p, 0.86, 0.86], [0.42, p + 2, 0.62, 0.8], [0.46, p + 4.4, 0.55, 0.62]].map(([far, a, wide, up]) => [Math.sin(a) * far * r, Math.cos(a) * far * r, wide * r, up]);
  const Y = (x, z) => {
    const humps = tips.map(([cx, cz, wide, up]) => up * (1 - smooth(Math.hypot(x - cx, z - cz) / wide))), out = Math.hypot(x, z) / r / edge(Math.atan2(x, z));
    const y = Math.max(...humps) * 0.8 + humps.reduce((sum, v) => sum + v, 0) * 0.17 + 0.035 * Math.sin(x * 8 + q) * Math.sin(z * 7 + p);
    return h * y * smooth(2.6 - 2.6 * out) + 0.03 * smooth(4 - 4 * out) - 0.02 * clamp(out * 4 - 3.6);
  };
  spun(m, P, [[1.06, 0], [0.9, 0], [0.74, 0], [0.58, 0], [0.42, 0], [0.26, 0], [0.11, 0], [0, 0]].map(([k, y]) => [k * r, y]), 18, look(tone(0xb0a593, R, 0.05), KIND.shell, { extra: 0.4 }),
    (x, y, z, i, a) => [x * edge(a), Y(x * edge(a), z * edge(a)), z * edge(a)], { fine: 1.9, flat: true });
  wear(m, first, R, 0.2, 0.5);
  rest(m, first, at.y, { over: h * 0.34, dark: 0.8, dust: 0.85 });
  const loose = vertices(m);
  const n = Math.round(88 * Math.min(1.25, r / 1.2));
  for (let i = 0; i < n; i++) {
    // Whole ones on the heap, and strewn over its edge so that it has none
    const t = i < n * 0.45 ? Math.sqrt(R()) * 0.8 : 0.78 + R() ** 1.5 * 0.7, a = R.of(0, TAU), x = Math.sin(a) * t * r, z = Math.cos(a) * t * r, size = R.of(0.034, 0.062) * (R() < 0.12 ? 1.6 : 1);
    const up = R() < 0.6, y = Math.max(0, Y(x, z)) + size * (up ? 0.34 : 0.16);
    valve(m, P.at(x, y, z, R.of(0, TAU), (up ? Math.PI : 0) + R.of(-0.55, 0.55), R.of(-0.45, 0.45)), size, R, up || i % 2 === 0);
  }
  rest(m, loose, at.y, { over: 0.05, dark: 0.7, dust: 0.3 });
}

/** Mangrove poles for roofs: they came by the score, boats "bring rafters from Zanzibar" to Bahrain (Lorimer) */
export function poles(m, at, { n = 14, length = 3.4, seed = 1 } = {}) {
  const R = chance(seed, 14), P = place(at), first = vertices(m), thick = 0.043, bear = 0.055;
  m.foot = at.y;
  // Two pieces of wood under them, so that they stay dry
  for (const x of [-0.32, 0.3]) m.tube(line(P, [[x * length, bear * 0.55, -0.46], [x * length + 0.05, bear * 0.55, 0.46]]), bear * 0.6, 5, look(tone(0x7a6248, R), KIND.pole, { extra: 0.7 }));
  let left = n, row = Math.ceil((Math.sqrt(8 * n + 1) - 1) / 2) + 1, y = bear * 1.15 + thick;
  while (left > 0) {
    const here = Math.min(left, row);
    for (let i = 0; i < here; i++) {
      const z = (i - (here - 1) / 2) * thick * 2.08, r = thick * R.of(0.78, 1.08), long = length * R.of(0.86, 1.06), slip = R.of(-0.16, 0.16), bow = R.of(-0.035, 0.035), skew = R.of(-0.03, 0.03);
      const bark = look(tone(R.pick([0x84705c, 0x937e66, 0x6f6051]), R), KIND.pole, { extra: R.of(0.5, 1) }), core = look(tone(0xb0906c, R), KIND.plain, { extra: 0.1 });
      const flip = R() < 0.35 ? -1 : 1, bend = R.of(0, TAU), points = Array.from({ length: 7 }, (_, k) => {
        const t = k / 6 - 0.5, off = bow * (1 - 4 * t * t) + 0.012 * Math.sin(t * 11 + bend);
        return [t * long + slip, y + off * 0.5, z + off + skew * t];
      });
      m.tube(line(P, points), (t) => r * lerp(1.08, 0.74, flip > 0 ? t : 1 - t) * (1 + 0.07 * Math.sin(t * 27 + bend)), 6, bark, { caps: false });
      for (const [e, sign] of [[0, -1], [6, 1]]) {
        const [cx, cy, cz] = points[e], k = r * ((sign > 0) === (flip > 0) ? 0.74 : 1.08);
        m.face3(Array.from({ length: 6 }, (_, j) => P(cx + sign * 0.002, cy + Math.cos(j / 6 * TAU) * k, cz + Math.sin(j / 6 * TAU) * k)), P.way(sign, 0, 0), core);
      }
    }
    left -= here;
    row -= 1;
    y += thick * 1.76;
  }
  wear(m, first, R, 0.22, 0.35);
  rest(m, first, at.y, { over: 0.16 });
}

/** A grapnel with four arms, on the beach with its coir rope */
export function anchor(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 15), P = place(at), first = vertices(m), k = R.of(0.92, 1.1), reach = 0.34 * k, long = 1.15 * k;
  m.foot = at.y;
  // It lies on two of its arms and on the ring at the other end. Its own y axis is the shank, from the crown up
  const lie = Math.asin((reach * 0.72 - 0.03) / long), A = P.at(-long / 2, reach * 0.72, 0, 0, 0, -Math.PI / 2 - lie).at(0, 0, 0, Math.PI / 4);
  const iron = look(tone(0x5b3a28, R, 0.08), KIND.metal, { extra: 1 }), rust = look(tone(0x6e3d24, R, 0.08), KIND.plain, { extra: 0.1 });
  m.tube(line(A, [[0, -0.05, 0], [0, long * 0.4, 0], [0, long * 0.8, 0], [0, long, 0]]), (t) => lerp(0.03, 0.02, t), 7, iron);
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * TAU, at4 = (r, y) => [Math.sin(a) * r, y, Math.cos(a) * r], side = [Math.cos(a), 0, -Math.sin(a)];
    m.tube(line(A, [at4(0.005, 0.0), at4(reach * 0.45, 0.0), at4(reach * 0.84, 0.09), at4(reach, 0.24 * k)]), (t) => lerp(0.024, 0.011, t), 5, iron);
    const f = (u, r, y) => A(...at4(r, y).map((v, j) => v + side[j] * u));
    scrap(m, [f(-0.045, reach * 0.9, 0.13 * k), f(0.045, reach * 0.9, 0.13 * k), f(0, reach * 1.03, 0.29 * k)], rust);
  }
  spun(m, A, [[0.03, -0.04], [0.045, 0], [0.03, 0.04]], 7, rust);
  m.tube(line(A, ring(0, long + 0.035, 0, 0.055, 0.6, 9)), 0.0085, 4, iron, { caps: false });
  const rope = look(tone(ROPE, R), KIND.rope, { extra: 0.3 }), x = long / 2 + 0.03;
  m.tube(line(P, [[x - 0.04, 0.05, -0.03], [x + 0.02, 0.055, 0.02], [x + 0.12, 0.02, 0.1], [x + 0.2, 0.016, 0.26], [x + 0.1, 0.016, 0.45]]), 0.016, 5, rope, { caps: false });
  coil(m, P.at(x - 0.12, 0, 0.55, R.of(-0.5, 0.5)), 0.24, 0.016, 4.3, R);
  rest(m, first, at.y, { over: 0.1 });
}

/** The porters' way of carrying: two loads slung from a pole. Labourers "who carry burdens in the bazaar" are in Harrison; the sling is a guess */
export function barrow(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 16), P = place(at), first = vertices(m), half = 0.62, h = 0.27, r = 0.25;
  m.foot = at.y;
  const load = R.pick([['dates', 'rice'], ['fish', 'fish'], ['charcoal', 'charcoal'], ['onions', 'limes']]), rope = look(tone(ROPE, R), KIND.rope, { extra: 0.3 });
  [-1, 1].forEach((side, i) => {
    const x = side * half, top = 0.4 + (i ? 0.03 : 0);
    basket(m, P.spot(x, 0, 0, R.of(0, 3)), { r, h, fill: load[i], seed: seed * 13 + i });
    // The slings have gone slack with the load on the ground
    for (let k = 0; k < 4; k++) {
      const a = k / 4 * TAU + 0.6, bulge = 1.12;
      m.tube(line(P, [[x + Math.sin(a) * r * 0.8, 0.012, Math.cos(a) * r * 0.8], [x + Math.sin(a) * r * 1.06, h * 0.6, Math.cos(a) * r * 1.06], [x + Math.sin(a) * r * bulge * 0.92, h * 1.12, Math.cos(a) * r * bulge * 0.92], [x + 0.02 * k, top, 0]]),
        0.008, 3, rope, { caps: false });
    }
    m.tube(line(P, ring(x + 0.03, top - 0.005, 0, 0.034, Math.PI / 2, 6)), 0.01, 3, rope, { caps: false });
  });
  m.tube(line(P, [[-1.02, 0.385, 0.03], [-0.4, 0.402, 0], [0.3, 0.42, 0], [1.03, 0.452, -0.03]]), (t) => 0.028 - 0.012 * (2 * t - 1) ** 2, 6, look(tone(0x8a6c48, R), KIND.pole, { extra: 0.25 }));
  rest(m, first, at.y);
}

/** A kerosene lamp on a hook at at.y: such lanterns were for sale in every bazaar (Harrison). Lit, for the last of the night */
export function lantern(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 17), P = place(at).at(0, -0.42, 0, R.of(0, 3), 0, R.of(-0.03, 0.03));
  const tin = look(tone(R.pick([0x9a9484, 0xb39c68, 0x857f73]), R), KIND.metal, { extra: 0.7 }), sooty = look(0x6a6054, KIND.metal, { extra: 1 });
  spun(m, P, [[0.07, 0], [0.076, 0.012], [0.074, 0.048], [0.045, 0.062], [0.028, 0.066], [0.026, 0.085], [0.044, 0.09], [0.042, 0.098], [0.01, 0.1]], 10, tin);
  // The glass is not drawn, only the wires that bulge round it and the flame
  lump(m, P.at(0, 0.128, 0), [0.011, 0.03, 0.007], look(0xffa040, KIND.flame, { extra: 0.75 }), { sides: 6, rings: 2 });
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * TAU, on = (r, y) => [Math.sin(a) * r, y, Math.cos(a) * r];
    m.tube(line(P, [on(0.042, 0.098), on(0.058, 0.13), on(0.056, 0.17), on(0.043, 0.222)]), 0.0014, 3, tin, { caps: false });
  }
  m.tube(line(P, ring(0, 0, 0, 0.0585, 0, 10).map(([x, z]) => [x, 0.145, z])), 0.0014, 3, tin, { caps: false });
  spun(m, P, [[0.004, 0.225], [0.044, 0.22], [0.052, 0.232], [0.037, 0.25], [0.031, 0.272], [0.047, 0.278], [0.03, 0.3], [0.004, 0.306]], 10, sooty);
  for (const side of [-1, 1]) m.tube(line(P, curve([[side * 0.066, 0.03, 0], [side * 0.088, 0.075, 0], [side * 0.084, 0.2, 0], [side * 0.03, 0.264, 0]], 6)), 0.005, 4, tin, { caps: false });
  m.tube(line(P, curve([[-0.084, 0.2, 0], [-0.07, 0.31, 0], [0, 0.375, 0], [0.07, 0.31, 0], [0.084, 0.2, 0]], 10)), 0.0024, 3, sooty, { caps: false });
  m.tube(line(P, [[0, 0.37, 0], [0.004, 0.425, 0]]), 0.004, 3, sooty, { caps: false });
}

/** Fuel: palm ribs and brushwood tied in bundles, some of it loose. Firewood came from Persia; palm fronds were "the principal fuel" (Harrison) */
export function firewood(m, at, { seed = 1 } = {}) {
  const R = chance(seed, 18), P = place(at), first = vertices(m), rope = look(tone(ROPE, R), KIND.rope, { extra: 0.3 });
  m.foot = at.y;
  const stick = (Q, x, y, z, long, r, turn) => {
    const s = look(tone(R.pick([0x8a775e, 0xa08d70, 0x76675a, 0xb09f7e]), R), KIND.pole, { extra: R.of(0.4, 1) }), c = Math.cos(turn) * long / 2, d = Math.sin(turn) * long / 2, up = R.of(-0.03, 0.03);
    m.tube(line(Q, [[x - c, y - up, z - d], [x + R.of(-0.02, 0.02), y + R.of(-0.015, 0.015), z + R.of(-0.02, 0.02)], [x + c, y + up, z + d]]), (t) => r * lerp(1.1, 0.7, t), 4, s);
  };
  [[0, 0.13, 0.18, 0.05], [0.07, 0.13, -0.17, -0.12], [-0.04, 0.37, 0.02, 0.42]].forEach(([x, y, z, turn], b) => {
    const Q = P.at(x, y, z, turn + R.of(-0.05, 0.05)), n = b === 2 ? 12 : 13, r = 0.135;
    for (let i = 0; i < n; i++) {
      const q = r * Math.sqrt((i + 0.5) / n), a = i * 2.39996;
      stick(Q, R.of(-0.07, 0.07), Math.cos(a) * q, Math.sin(a) * q, R.of(0.75, 1.0), R.of(0.014, 0.026), R.of(-0.05, 0.05));
    }
    m.tube(line(Q, ring(R.of(-0.05, 0.05), 0, 0, r * 1.12, Math.PI / 2, 8)), 0.011, 3, rope, { caps: false });
  });
  for (let i = 0; i < 6; i++) stick(P, R.of(-0.3, 0.4), 0.025, R.of(0.36, 0.6), R.of(0.35, 0.7), R.of(0.013, 0.024), R.of(-0.7, 0.7));
  rest(m, first, at.y);
}

// ---- Palm fronds ----

const FROND = [0xa3906a, 0x948160, 0xb09d78, 0x887860], RIBS = 1.5; // (the ribs, too, are drawn wider than palm ribs are)
/**
 * A screen of palm fronds lashed upright, w long from the origin of P along +x, looking along +z. Y(x): the ground; tuft:
 * how far leaf ends stand up over it.
 */
function screen(m, P, w, h, R, { both = false, Y = () => 0, tuft = 0.3, rails = [0.18, 0.52, 0.86], hex = tone(R.pick(FROND), R) } = {}) {
  const n = Math.max(2, Math.round(w / 0.29)), p = R.of(0, TAU), old = R.of(0.2, 0.7), s = look(hex, KIND.thatch, { extra: old, glow: 0.1 }), first = vertices(m);
  const tops = Array.from({ length: n + 1 }, () => R.of(-0.07, 0.04)), out = Array.from({ length: n + 1 }, () => R.of(-0.025, 0.025));
  const X = (j) => j / n * w, wave = (x, t) => 0.035 * Math.sin(x * 1.9 + p) * t + 0.03 * Math.sin(x * 3.1 + p * 2) * Math.sin(t * Math.PI);
  m.skin([0, 0.45, 1].map((t, i) => Array.from({ length: n + 1 }, (_, j) => P(X(j), Y(X(j)) - 0.03 + t * (h + tops[j]), wave(X(j), t) + (i === 1 ? out[j] : 0)))), s,
    { both, at: (i, j) => [(X(j) + p) * RIBS, [0, 0.45, 1][i] * h * RIBS] });
  // Bundle by bundle fresher or older
  const age = tops.map(() => R.of(0.62, 1.2));
  for (let i = first; i < vertices(m); i++) for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.min(255, Math.round(m.tint[i * 4 + c] * age[(i - first) % (n + 1)]));
  if (tuft) {
    for (let j = 0; j < n; j++) {
      const a = P(X(j), Y(X(j)) + h + tops[j] - 0.06, wave(X(j), 1)), b = P(X(j + 1), Y(X(j + 1)) + h + tops[j + 1] - 0.06, wave(X(j + 1), 1));
      fray(m, a, b, [0, 1, 0], 0.05, [0.08, 0.12 + tuft], look(tone(hex, R), KIND.thatch, { extra: old, glow: 0.12 }), R, { wide: 0.024 });
    }
  }
  const rib = look(tone(0x8a7350, R), KIND.pole, { extra: 0.4 });
  for (const t of rails) {
    for (const side of both ? [1, -1] : [1]) {
      m.tube(line(P, [0, 0.35, 0.7, 1].map((u) => [u * w, Y(u * w) + t * h + R.of(-0.03, 0.03), wave(u * w, t) + side * 0.028])), 0.015, 4, rib, { caps: false });
    }
  }
}

/** A post of date-palm wood or a rough pole, dug in */
function post(m, P, x, z, foot, h, r, R) {
  m.tube(line(P, [[x + R.of(-0.03, 0.03), foot - 0.1, z], [x + R.of(-0.05, 0.05), foot + h * 0.45, z + R.of(-0.03, 0.03)], [x + R.of(-0.03, 0.03), foot + h, z]]), (t) => r * lerp(1.12, 0.88, t), 6,
    look(tone(0x877967, R), KIND.pole, { extra: R.of(0.5, 1) }));
}

/** The "date-stick hut" that divers lived in (Harrison): palm fronds on posts, the door an opening with darkness in it */
export function hut(m, at, { w = 4, d = 3, seed = 1 } = {}) {
  const R = chance(seed, 19), P = place(at), first = vertices(m), h = R.of(1.8, 1.98), x = w / 2, z = d / 2, pitched = R() < 0.7, hex = tone(R.pick(FROND), R, 0.08);
  m.foot = at.y;
  const door = R.of(-0.22, 0.22) * w, half = R.of(0.36, 0.43), high = 1.62, rails = [0.2, 0.55, 0.88], wall = (Q, long, tall = h, more = {}) => screen(m, Q, long, tall, R, { tuft: 0, rails, hex, ...more });
  wall(P.at(-x, 0, z), door - half + x);
  wall(P.at(door + half, 0, z), x - door - half);
  wall(P.at(door - half, high, z), half * 2, h - high, { rails: [0.1] });
  wall(P.at(x, 0, z, Math.PI / 2), d);
  wall(P.at(x, 0, -z, Math.PI), w);
  wall(P.at(-x, 0, -z, -Math.PI / 2), d);
  for (const [px, pz] of [[-x, z], [x, z], [x, -z], [-x, -z], [door - half, z], [door + half, z]]) post(m, P, px, pz + Math.sign(pz) * 0.02, 0, h + R.of(-0.05, 0.08), 0.05, R);
  wear(m, first, R, 0.14, 0.5);
  rest(m, first, at.y, { over: 0.35, dust: 0.45 });
  // The mat that closes the door at night, rolled up over it
  const roll = high + 0.06;
  m.tube(line(P, [[door - half - 0.04, roll, z + 0.09], [door, roll - 0.02, z + 0.1], [door + half + 0.06, roll + 0.01, z + 0.09]]), 0.055, 7, look(tone(0xa08c66, R), KIND.matting, { extra: 0.6 }));
  // The inside: dark walls that look inwards, as the outer ones have no back
  const black = look(0x3c2f20, KIND.dark), i = 0.09, box = [[-x + i, z - i], [x - i, z - i], [x - i, -z + i], [-x + i, -z + i]];
  for (const [a, b, n] of [[1, 2, [-1, 0, 0]], [2, 3, [0, 0, 1]], [3, 0, [1, 0, 0]]]) {
    m.face3([P(box[a][0], 0, box[a][1]), P(box[b][0], 0, box[b][1]), P(box[b][0], h, box[b][1]), P(box[a][0], h, box[a][1])], P.way(...n), black);
  }
  m.face3(box.map(([bx, bz]) => P(bx, h - 0.02, bz)), P.way(0, -1, 0), black);
  // (the floor is lit as if it looked down, or the sky would shine on it)
  const floor = box.map(([bx, bz]) => m.vertex(P(bx, 0.02, bz), [0, -1, 0], look(0x7a6548, KIND.dark)));
  m.triangle(floor[0], floor[1], floor[2]);
  m.triangle(floor[0], floor[2], floor[3]);

  const leaf = (k = 0) => look(tone(hex, R, 0.1), KIND.thatch, { extra: 0.35 + k, glow: 0.05 }), over = 0.28;
  if (pitched) {
    const ridge = h + d * R.of(0.2, 0.27), eave = 0.3;
    for (const Q of [P, P.at(0, 0, 0, Math.PI)]) {
      const p = R.of(0, TAU), n = 9, slope = (u, t, lift) => {
        const px = lerp(-x - over, x + over, u), sag = 0.05 * Math.sin(t * Math.PI) + 0.05 * Math.sin(u * Math.PI);
        return Q(px, lerp(h - 0.13, ridge, t) - sag + lift + 0.03 * Math.sin(px * 2.3 + p + t * 3), lerp(z + eave, 0, t) + 0.03 * Math.sin(px * 3.7 + p) * (1 - t));
      };
      // Two courses of fronds, the upper over the lower, each with its ends hanging loose
      for (const [t0, t1, lift, both, long] of [[0, 0.72, 0, true, 0.34], [0.5, 1, 0.055, false, 0.24]]) {
        const s = leaf(R.of(0, 0.4)), face = Q.way(0, 0.4, 0.9);
        m.skin([t0, (t0 + t1) / 2, t1].map((t) => Array.from({ length: n + 1 }, (_, j) => slope(j / n, t, lift))), s,
          { both, back: { ...s, shade: 110 }, at: (i, j) => [lerp(-x, x, j / n) * RIBS, i * 0.6 * RIBS] });
        for (let j = 0; j < n; j += 3) fray(m, slope(j / n, t0, lift + 0.01), slope((j + 3) / n, t0, lift + 0.01), Q.way(0, -0.75, 0.65), 0.055, [0.06, long], s, R, { wide: 0.026, face });
      }
      for (const u of [0, 1]) fray(m, slope(u, 0.05, 0), slope(u, 1, 0), Q.way(u ? 1 : -1, -0.25, 0.2), 0.15, [0.06, 0.26], leaf(), R, { wide: 0.025 });
      for (const u of [0.22, 0.52, 0.8]) m.tube([0.02, 0.5, 1].map((t) => slope(u + 0.02 * t, t, t > 0.4 ? 0.085 : 0.03)), 0.009, 3, look(tone(ROPE, R), KIND.rope), { caps: false });
    }
    m.tube(line(P, [0, 0.25, 0.5, 0.75, 1].map((u) => [lerp(-x - over, x + over, u), ridge + 0.02 - 0.05 * Math.sin(u * Math.PI), 0.02 * Math.sin(u * 9)])), 0.075, 6, leaf(0.2));
    for (const side of [-1, 1]) {
      const g = leaf(), up = (pz) => lerp(ridge - 0.04, h - 0.02, Math.abs(pz) / z);
      m.face3([[-z, h - 0.05], [z, h - 0.05], [0, up(0)]].map(([pz, y]) => P(side * (x - 0.01), y, pz)), P.way(side, 0, 0), g, [[0, h], [d, h], [z, ridge]]);
    }
  } else {
    // A flat roof: poles, mats over them, and stones and spars against the wind
    const n = 7, p = R.of(0, TAU), Y = (u, v) => h + 0.09 - 0.07 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI) + 0.02 * Math.sin(u * 13 + v * 9 + p), out = 0.2;
    const top = (u, v) => P(lerp(-x - out, x + out, u), Y(u, v), lerp(z + out, -z - out, v));
    const s = look(tone(0xa8966f, R), KIND.matting, { extra: 0.7 });
    m.skin(Array.from({ length: 5 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => top(j / n, i / 4))), s, { both: true, back: { ...s, shade: 110 } });
    for (const [a, b, way] of [[[0, 0], [1, 0], [0, -1, 0.2]], [[1, 1], [0, 1], [0, -1, -0.2]], [[1, 0], [1, 1], [0.2, -1, 0]], [[0, 1], [0, 0], [-0.2, -1, 0]]]) fray(m, top(...a), top(...b), P.way(...way), 0.065, [0.05, 0.24], leaf(0.3), R, { wide: 0.024, face: P.way(way[0], 0.2, way[2]) });
    for (let k = 0; k <= 4; k++) {
      const px = lerp(-x + 0.12, x - 0.12, k / 4) + R.of(-0.08, 0.08);
      m.tube(line(P, [[px, h + 0.02, z + R.of(0.25, 0.42)], [px + R.of(-0.04, 0.04), h, -z - R.of(0.25, 0.42)]]), 0.036, 6, look(tone(0x877967, R), KIND.pole, { extra: 0.7 }));
    }
    for (const v of [0.12, 0.85]) m.tube(line(P, [0, 0.5, 1].map((u) => [lerp(-x, x, u) * 1.02, Y(u, v) + 0.03, lerp(z, -z, v) + R.of(-0.1, 0.1)])), 0.024, 5, look(tone(0x8a7350, R), KIND.pole, { extra: 0.5 }));
    for (let k = 0; k < 5; k++) {
      const u = R.of(0.1, 0.9), v = R.of(0.15, 0.85), [sx, sy, sz] = [lerp(-x, x, u), Y(u, v) + 0.05, lerp(z, -z, v)];
      lump(m, P.at(sx, sy, sz, R.of(0, 3)), [R.of(0.08, 0.13), 0.06, R.of(0.07, 0.1)], look(tone(0xa89a80, R), KIND.plain), { sides: 6, rings: 2, half: true, rough: 0.15, R });
    }
  }
}

/** A fence of palm fronds between { x, z, y } points; it can be seen from both sides, and its front is on the left of who walks from b to a */
export function fence(m, a, b, { h = 1.8, seed = 1 } = {}) {
  const R = chance(seed, 20), l = Math.hypot(b.x - a.x, b.z - a.z), P = place({ ...a, turn: Math.atan2(a.z - b.z, b.x - a.x) }), first = vertices(m);
  const Y = (x) => (b.y - a.y) * x / l, n = Math.max(1, Math.round(l / 1.7));
  m.foot = Math.min(a.y, b.y);
  for (let i = 0; i < n; i++) {
    // Panel by panel: of different age and height, the one leaning a little on the next
    const x0 = i / n * l, w = l / n + 0.04, Q = P.at(x0, 0, R.of(-0.02, 0.02), 0, R.of(-0.05, 0.05)), tall = h * R.of(0.9, 1.04);
    screen(m, Q, w, tall, R, { both: true, Y: (x) => Y(x0 + x), tuft: R.of(0.15, 0.4), rails: [0.22, 0.75] });
  }
  for (let i = 0; i <= n; i++) post(m, P, i / n * l, 0.06, Y(i / n * l), h * R.of(0.92, 1.12), 0.04, R);
  for (let i = first; i < vertices(m); i++) {
    const t = clamp(((m.position[i * 3] + m.centre.x - a.x) * (b.x - a.x) + (m.position[i * 3 + 2] + m.centre.z - a.z) * (b.z - a.z)) / (l * l));
    m.kind[i * 4 + 2] = Math.round(m.kind[i * 4 + 2] * lerp(0.6, 1, smooth((m.position[i * 3 + 1] - lerp(a.y, b.y, t)) / 0.35)));
  }
}

// ---- The studio page ----

/** Everything in rows with room to walk between, for tests/studio.html?show=props */
export function demo({ heightAt, material }) {
  const m = new Masonry({ x: 14, z: -7 }), at = (x, z, turn = 0) => ({ x, y: heightAt(x, z), z, turn });
  const fills = ['dates', 'rice', 'limes', 'onions', 'shell', 'charcoal', 'fish', 'cloth', null];
  fills.forEach((fill, i) => basket(m, at(7 + i * 0.72, -2 - (i % 2) * 0.25, i), { fill, seed: i + 1, r: 0.21 + (i % 3) * 0.03, h: 0.17 + (i % 4) * 0.025 }));
  ['rice', 'dates', 'charcoal', 'onions'].forEach((fill, i) => sack(m, at(14 + i * 0.65, -2.1, i * 0.7), { fill, open: true, seed: i + 1 }));
  for (let i = 0; i < 3; i++) sack(m, at(17 + i * 0.52, -2.2 + (i % 2) * 0.2, i * 1.3), { open: false, seed: i + 5 });
  jar(m, at(19.3, -2), { stand: true, seed: 1 });
  for (let i = 0; i < 3; i++) jar(m, at(20.2 + i * 0.62, -2.1 + (i % 2) * 0.2), { h: 0.5 + i * 0.12, seed: i + 2 });

  coffee(m, at(7.6, -5), { seed: 1 });
  settle(m, at(10.2, -5.6), { seed: 1 });
  settle(m, at(12.3, -4.4, -Math.PI / 2), { w: 1.5, seed: 2 });
  mat(m, at(14.6, -5), { seed: 1 });
  merchantTray(m, at(14.5, -5.1), { seed: 1 });
  mat(m, at(17, -5, 0.3), { w: 1.6, d: 1, seed: 2 });
  bales(m, at(19.2, -5), { seed: 1 });
  bales(m, at(20.7, -5.1, 0.2), { seed: 2 });

  gear(m, at(7.6, -8.4), { seed: 1 });
  nets(m, at(9.7, -8.6), { seed: 1 });
  shells(m, at(14, -8.8), { seed: 1 });
  anchor(m, at(17.4, -8.6, 0.3), { seed: 1 });
  barrow(m, at(19.8, -8.6, 0.15), { seed: 1 });
  firewood(m, at(22, -8.6), { seed: 1 });
  poles(m, at(24.6, -8.6, 0.1), { seed: 1 });

  hut(m, at(8.5, -14.5), { seed: 3 });
  hut(m, at(24.5, -14.5, -0.15), { w: 3.6, d: 2.8, seed: 2 });
  fence(m, at(11.4, -14), at(15.8, -14.3), { seed: 1 });
  const line3 = (x, z, up) => { const p = at(x, z); return [x, p.y + up, z]; };
  for (const [i, kind] of ['cloth', 'net', 'rope', 'fish'].entries()) {
    const a = line3(16.6 + i * 1.7 - (i > 1 ? 3.4 : 0), i > 1 ? -12.6 : -14, 1.95), b = line3(18 + i * 1.7 - (i > 1 ? 3.4 : 0), i > 1 ? -12.6 : -14, 1.9);
    hanging(m, a, b, { kind, drop: kind === 'fish' ? 0.5 : 1, seed: i + 1 });
    for (const [px, py, pz] of [a, b]) post(m, place({ x: px, y: py - 1.95, z: pz }), 0, 0, 0, 2.05, 0.035, chance(i + px, 21));
  }
  // Mats over the bales and the dealer's place, on poles, with a lamp under them
  const roof = [line3(13, -3.7, 2.45), line3(18, -3.6, 2.5), line3(18, -6.8, 2.75), line3(13, -6.9, 2.7)];
  matCover(m, roof, { seed: 1, poles: [[13.15, -3.8], [15.5, -3.75], [17.85, -3.7], [13.15, -6.8], [17.85, -6.7]].map(([x, z]) => [x, z, heightAt(x, z)]) });
  lantern(m, { ...at(16.2, -5.3), y: heightAt(16.2, -5.3) + 2.25 }, { seed: 1 });
  const group = new THREE.Group();
  group.add(meshOf(m, material, 'Things'));
  return { group };
}

/** A few fish side by side, as they come out of the trap: chapters/women.js */
export function catchOf(m, at, { n = 3, long = 0.2, seed = 1 } = {}) {
  const R = chance(seed, 51), P = place(at);
  for (let i = 0; i < n; i++) fish(m, P.at((i - (n - 1) / 2) * 0.012, 0.014, (i - (n - 1) / 2) * long * 0.36, R.of(-0.16, 0.16), 0, R.of(-0.04, 0.04)), long * R.of(0.86, 1.08), R);
}
