import * as THREE from 'three/webgpu';
import { smoothstep, uv, attributeArray } from 'three/tsl';
import { Beast, BONE, KINDS, LOOKS, STRIDE, anatomy, buildBody, coatMaterial, mirrored, smooth, table, tackMaterial } from './engine/quadruped.js';
import { prand } from './engine/random.js';
import { KIND, boxRing, look, outlineCollider } from './engine/shapes.js';
import { PHONE } from './stage.js';

// The animals of the town and what is strapped onto them. How they are shaped, coloured and move is in engine/quadruped.js.
//
// "An excellent kind of white donkey is bred" in Hasa, "which is now found also, and perhaps in its greatest perfection, in Bahrain" (Lorimer's
// gazetteer, before 1908): about two hundred of them, and two thousand of the common sort, which carried the water, the dates and the goods.
// One rode without stirrups on a stuffed pad, well back, with one rein to a halter.

const { lerp, clamp } = THREE.MathUtils;
const LOAD = { none: 0, saddle: 1, skins: 2, panniers: 3, jars: 4 };
const MAX = 40; // animals there can be at once, in all that is made here
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), near = (dt, seconds) => 1 - Math.exp(-dt / seconds);

// ============================================================================
// 1. SADDLES, HALTERS, LOADS
// ============================================================================
const plus = (a, b, t = 1) => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t], minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mean = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const inBetween = (from, to, n) => Array.from({ length: n + 1 }, (_, i) => lerp(from, to, i / n));

// The seat's middle (z), the ends of saddle and pad, and how thick they are
const SEATS = { donkey: { at: -0.17, back: -0.37, front: 0.07, thick: 0.05 }, horse: { at: -0.02, back: -0.25, front: 0.2, thick: 0.045 } };

/** Collects things laid on an animal's body, moved by the bones under them. fine: for close by; else into the mesh for afar, `far` with the number of a load */
class Tack {
  constructor(kind, far = null) {
    Object.assign(this, { kind, far, fine: !far, load: 0, body: KINDS[kind], ...anatomy(kind) });
    const { p, shares } = buildBody(kind, 'near').skin;
    this.skin = { p, shares };
    this.middle = table(this.body.trunk.map(([z, top, low]) => [z, lerp(low, top, 0.55)]));
    for (const name of ['position', 'normal', 'bone', 'weight', 'tint', 'face', 'more', 'index']) this[name] = [];
  }

  /** The bones that move the skin at p, and how much; stiff: 1 only the back does */
  shares([x, y, z], stiff = 0) {
    const { p, shares } = this.skin, best = [[9, 0], [9, 0], [9, 0]], ax = Math.abs(x), out = {};
    for (let i = 0; i < p.length; i++) {
      const d = (p[i][0] - ax) ** 2 + (p[i][1] - y) ** 2 + (p[i][2] - z) ** 2;
      if (d < best[2][0]) { best[2] = [d, i]; best.sort((a, b) => a[0] - b[0]); }
    }
    const sum = best.reduce((s, [d]) => s + 1 / (d + 1e-5), 0);
    for (const [d, i] of best) shares[i].forEach((w, b) => { if (w) { const to = x < 0 ? mirrored(b) : b; out[to] = (out[to] || 0) + w / (d + 1e-5) / sum * (1 - stiff); } });
    out[BONE.BACK] = (out[BONE.BACK] || 0) + stiff;
    return out;
  }

  /** s: a surface as look() makes them, with `woven` (see tackMaterial) and `mean`, its colour from afar */
  vertex(p, n, shares, s, u = 0, v = 0, shade = 1) {
    if (this.far) return this.far.vertex(p, n, shares, [...(s.mean || s.tint).map((c) => c / 255), s.shade / 255 * shade], [0, 0, 10 + this.load, 0]);
    this.position.push(...p);
    this.normal.push(...unit(n));
    const list = Object.entries(shares).map(([b, w]) => [Number(b), w]).filter(([, w]) => w > 0.004).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = list.reduce((a, [, w]) => a + w, 0) || 1, w = [0, 1, 2, 3].map((i) => Math.round((list[i]?.[1] || 0) / sum * 255));
    w[0] += 255 - w[0] - w[1] - w[2] - w[3];
    this.bone.push(...[0, 1, 2, 3].map((i) => list[i]?.[0] ?? 0));
    this.weight.push(...w);
    this.tint.push(...s.tint, s.glow);
    this.face.push(u, v);
    this.more.push(s.kind, s.extra, Math.round(s.shade * shade), Math.round((s.woven || 0) * 255));
    return this.position.length / 3 - 1;
  }

  triangle(a, b, c) { (this.far || this).index.push(a, b, c); }

  /** Smooth faces over rows of points, seen from the side `out` points to at the middle; shares and shade: of (i, j, point); at: coordinates */
  sheet(rows, s, shares, { closed = false, out = [0, 1, 0], shade = () => 1, at = null, scale = 1 } = {}) {
    const n = rows[0].length, m = rows.length, mi = m >> 1, mj = n >> 1, normal = (i, j) => {
      const a = closed && j === 0 ? n - 2 : Math.max(0, j - 1), b = closed && j === n - 1 ? 1 : Math.min(n - 1, j + 1), i0 = Math.max(0, i - 1), i1 = Math.min(m - 1, i + 1);
      return cross(minus(rows[i1][j], rows[i0][j]), minus(rows[i][b], rows[i][a]));
    };
    const mid = normal(mi, mj), way = typeof out === 'function' ? out(rows[mi][mj]) : out, sign = mid[0] * way[0] + mid[1] * way[1] + mid[2] * way[2] < 0 ? -1 : 1, ids = [];
    let v = 0;
    for (let i = 0; i < m; i++) {
      if (i) v += Math.hypot(...minus(rows[i][mj], rows[i - 1][mj])) * scale;
      let u = 0;
      ids.push(rows[i].map((p, j) => {
        if (j) u += Math.hypot(...minus(p, rows[i][j - 1])) * scale;
        const q = normal(i, j).map((x) => x * sign), [a, b] = at ? at(i, j, u, v) : [u, v];
        return this.vertex(p, Math.hypot(...q) < 1e-10 ? way : unit(q), shares(i, j, p), s, a, b, shade(i, j));
      }));
    }
    for (let i = 0; i + 1 < m; i++) for (let j = 0; j + 1 < n; j++) {
      const [a, b, c, d] = [ids[i][j], ids[i][j + 1], ids[i + 1][j + 1], ids[i + 1][j]];
      if (sign > 0) { this.triangle(a, c, b); this.triangle(a, d, c); } else { this.triangle(a, b, c); this.triangle(a, c, d); }
    }
  }

  /** A rope or a strap along points; r: its radius or [half width, half thickness] with `up`, the way its flat side looks at each point */
  line(points, r, s, shares, { sides = 5, up = null, taper = null, shade = null } = {}) {
    if (this.far) sides = 3;
    let along = 0, before = null;
    const flat = Array.isArray(r);
    this.sheet(points.map((p, i) => {
      const way = unit(minus(points[Math.min(points.length - 1, i + 1)], points[Math.max(0, i - 1)]));
      let a = up ? up(p, i) : before || (Math.abs(way[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0]);
      a = unit(plus(a, way, -(a[0] * way[0] + a[1] * way[1] + a[2] * way[2])));
      before = a;
      const b = cross(way, a), k = taper ? taper(i / (points.length - 1)) : 1;
      return Array.from({ length: sides + 1 }, (_, j) => { const w = -j / sides * Math.PI * 2 + (flat ? Math.PI / sides : 0); return plus(plus(p, a, Math.cos(w) * (flat ? r[1] : r) * k), b, Math.sin(w) * (flat ? r[0] : r) * k); });
    }), s, (i, j, p) => (typeof shares === 'function' ? shares(points[i], i / (points.length - 1)) : shares), {
      closed: true, out: (p) => { const c = points[points.length >> 1]; return minus(p, c); }, shade: shade || undefined,
      at: (i, j, u, v) => { if (j === 0) along += i ? Math.hypot(...minus(points[i], points[i - 1])) : 0; return s.kind === KIND.rope || s.kind === KIND.pole ? [j / sides, along] : flat ? [Math.cos(j / sides * Math.PI * 2) * r[0], along] : [j / sides * r * 6, along]; }
    });
  }

  /** Turned on a wheel: rows of [radius, height] round an upright axis through c; wide: how much wider along z than across */
  lathe(rows, c, s, shares, { round = 14, wide = 1, shade = undefined, inside = false } = {}) {
    const n = this.far ? Math.min(6, round) : round;
    this.sheet(rows.map(([r, y]) => Array.from({ length: n + 1 }, (_, j) => { const a = j / n * Math.PI * 2; return [c[0] + Math.sin(a) * r, c[1] + y, c[2] + Math.cos(a) * r * wide]; })), s, () => shares, { closed: true, shade, out: (p) => minus(inside ? [c[0], p[1] + 0.05, c[2]] : p, inside ? p : [c[0], c[1] + lerp(rows[0][1], rows[rows.length - 1][1], 0.5) - 0.05, c[2]]) });
  }

  /** The point of the body seen from its middle at z under the bearing a (0 up, PI / 2 to its left), `off` over the skin, and the way out there */
  on(z, a, off = 0) {
    const [, y0] = this.middle(z), dx = Math.sin(a), dy = Math.cos(a), f = this.whole;
    let r = 0.1;
    while (r < 0.7 && f(dx * r, y0 + dy * r, z) < 0) r += 0.02;
    let lo = r - 0.02, hi = r;
    for (let k = 0; k < 8; k++) { const m = (lo + hi) / 2; if (f(dx * m, y0 + dy * m, z) < 0) lo = m; else hi = m; }
    return [dx * (hi + off), y0 + dy * (hi + off), z];
  }

  /** The same round the head, at s along it (0 the poll, 1 the lips); a: 0 the brow, PI the jaw */
  head(s, a, off = 0) {
    const c = this.H(s, -0.04, 0), e = minus(this.H(s, 0.06, 0), c), l = Math.hypot(...e), up = e.map((v) => v / l), dir = [Math.sin(a), up[1] * Math.cos(a), up[2] * Math.cos(a)], f = this.whole;
    let r = 0.2;
    while (r > 0.02 && f(...plus(c, dir, r)) > 0) r -= 0.01;
    let lo = r, hi = r + 0.01;
    for (let k = 0; k < 7; k++) { const m = (lo + hi) / 2; if (f(...plus(c, dir, m)) < 0) lo = m; else hi = m; }
    return plus(c, dir, hi + off);
  }

  /** A pad or cloth over the back: zs: rings from back to front, as: bearings over it, off(z, a): how high over the skin */
  over(zs, as, off, s, { stiff = 0, shade, at } = {}) {
    this.sheet(zs.map((z, i) => as.map((a, j) => { const o = off(z, a, i, j); return this.on(z, a, o); })), s, (i, j, p) => this.shares(p, stiff), { shade, at });
  }

  /** A tuft of wool threads hanging from p */
  tassel(p, long, r, s, shares) {
    this.lathe([[r * 0.35, 0], [r * 0.8, -long * 0.12], [r * 0.5, -long * 0.22], [r * 0.85, -long * 0.5], [r * 1.1, -long], [r * 0.2, -long * 0.97]], p, s, shares, { round: 7, shade: (i) => [0.8, 1, 0.7, 0.95, 0.8, 0.5][i] });
  }

  geometry() {
    const g = new THREE.BufferGeometry(), bytes = (a) => new THREE.BufferAttribute(Uint8Array.from(a), 4, true);
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('aBone', new THREE.BufferAttribute(Uint8Array.from(this.bone), 4));
    g.setAttribute('aWeight', bytes(this.weight));
    g.setAttribute('aTint', bytes(this.tint));
    g.setAttribute('aFace', new THREE.Float32BufferAttribute(this.face, 2));
    g.setAttribute('aKind', bytes(this.more));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(this.index), 1));
    return g;
  }
}

const paint = (hex, kind, o = {}, woven = 0, mean = null) => ({ ...look(hex, kind, o), woven, mean: mean && look(mean).tint });
const ROPE = paint(0x8d7550, KIND.rope, { extra: 0.15 }), WOOL = paint(0xffffff, KIND.cloth, { extra: 0.7 }, 1, 0x7a4a38), STRIPED = paint(0xffffff, KIND.cloth, { extra: 0.8 }, 0.5, 0x7d5c4c), SACKING = paint(0xa08a66, KIND.cloth, { extra: 1 });
const RED = paint(0x7a2018, KIND.cloth, { extra: 0.6 }, 0.2), HIDE = paint(0x4a3324, KIND.plain, { extra: 0.62 }), PALM = paint(0xb59a68, KIND.basket, { extra: 0.25 }), CLAY = paint(0xa98364, KIND.clay, { extra: 0.4 });
const HEAD = { [BONE.HEAD]: 1 };

/** Round the head: a rope for a donkey, a woven band with tassels for a horse */
function halter(t) {
  if (t.far) return; // (thinner than a pixel from there)
  const horse = t.kind === 'horse', s = horse ? RED : ROPE, r = horse ? [0.011, 0.003] : 0.0065, off = horse ? 0.003 : 0.005, sides = horse ? 6 : 5, up = (p) => { const c = t.H(0.3, -0.03, 0); return [p[0] * 6, p[1] - c[1], p[2] - c[2]]; };
  const lay = (list) => t.line(list.map(([along, a]) => t.head(along, a, off)), r, s, HEAD, { sides, up: horse ? (p, i) => { const [along, a] = list[i]; return minus(t.head(along, a, 0.05), t.head(along, a, 0)); } : null });
  const nose = horse ? 0.56 : 0.58, ring = inBetween(0, Math.PI * 2, 16);
  lay(ring.map((a) => [nose + 0.05 * Math.cos(a), a]));
  for (const side of [1, -1]) {
    lay([[nose - 0.01, side * 1.75], [0.46, side * 1.72], [0.36, side * 1.75], [0.24, side * 1.7], [0.13, side * 1.55]]);
    lay([[0.13, side * 1.55], [0.06, side * 1.35], [0.01, side * 1.0], [-0.02, side * 0.55], [-0.03, 0]].map(([a, b]) => [Math.max(a, -0.03), b])); // behind the ears
    lay([[0.36, side * 1.75], [0.4, side * 2.2], [0.44, side * 2.7], [0.45, Math.PI * side]]); // under the jaw
    if (horse) lay([[0.13, side * 1.55], [0.13, side * 1.0], [0.135, side * 0.45], [0.135, 0]]);
    if (horse) for (const [along, a, long] of [[0.15, 1.45, 0.1], [nose, 1.75, 0.075]]) t.tassel(t.head(along, side * a, 0.012), long, 0.013, RED, HEAD);
  }
  if (horse) for (const x of [-0.6, 0, 0.6]) t.tassel(t.head(0.14, x, 0.01), 0.075, 0.011, paint(0x1d2338, KIND.cloth, { extra: 0.6 }), HEAD);
  t.tassel(t.head(nose, Math.PI, 0.004), horse ? 0.12 : 0.05, horse ? 0.016 : 0.01, horse ? RED : ROPE, HEAD);
}

/** One rope or band from the noseband to the hand: all of it lies where it is tied, its bones draw it out (see Beast.rein) */
function rein(t) {
  if (t.far) return;
  const at = t.H(0.64, -0.115, 0), n = 18, horse = t.kind === 'horse';
  const rows = inBetween(0, 1, n).map((u) => Array.from({ length: 6 }, (_, j) => { const a = -j / 5 * Math.PI * 2; return plus(at, [Math.cos(a) * 0.0075, Math.sin(a) * 0.0075, 0]); })), ids = [];
  rows.forEach((row, i) => { const u = i / n; ids.push(row.map((p, j) => t.vertex(p, minus(p, at), { [BONE.HEAD]: (1 - u) ** 2, [BONE.REIN]: 2 * u * (1 - u), [BONE.REIN_END]: u * u }, horse ? RED : ROPE, j / 5, u * 1.3))); });
  for (let i = 0; i < n; i++) for (let j = 0; j < 5; j++) { t.triangle(ids[i][j], ids[i][j + 1], ids[i + 1][j + 1]); t.triangle(ids[i][j], ids[i + 1][j + 1], ids[i + 1][j]); }
}

/** A cloth, on it a stuffed pad covered with carpet, a girth over both, a rope under the tail and a bundle behind */
function saddle(t) {
  const { back, front, thick, at } = SEATS[t.kind], horse = t.kind === 'horse', fine = t.fine;
  const zs = fine ? [back - 0.05, back - 0.045, ...inBetween(back - 0.02, front + 0.04, 9), front + 0.065, front + 0.07] : [back - 0.05, at, front + 0.07], wide = horse ? 1.62 : 1.5, as = fine ? [-wide - 0.02, ...inBetween(-wide, wide, 18), wide + 0.02] : [-wide, -0.75, 0, 0.75, wide];
  const last = zs.length - 1, end = as.length - 1, edge = (i, j) => i === 0 || j === 0 || i === last || j === end;
  t.over(zs, as, (z, a, i, j) => (fine && edge(i, j) ? -0.004 : 0.017 + 0.004 * Math.sin(z * 31 + a * 5)), STRIPED, { shade: (i, j) => (fine && Math.abs(as[j]) < 0.95 && zs[i] > back && zs[i] < front ? 0.55 : 1), at: (i, j, u, v) => [v, u] });
  // The pad: higher before and behind the rider, thin at its edge
  const over = (z, a) => {
    const v = (z - back) / (front - back), w = Math.abs(a) / 1.0, round = (1 - clamp(w, 0, 1) ** 5) ** 0.5 * (1 - Math.abs(v * 2 - 1) ** 7) ** 0.5;
    return 0.008 + round * (thick * (1 - 0.35 * w) + 0.034 * Math.exp(-(((v - 0.92) / 0.1) ** 2)) * (1 - 0.5 * w) + 0.03 * Math.exp(-(((v - 0.07) / 0.1) ** 2)) * (1 - 0.6 * w) + 0.004 * Math.sin(a * 13));
  };
  const pz = fine ? [0, 0.01, 0.035, 0.08, 0.15, 0.25, 0.38, 0.5, 0.62, 0.74, 0.84, 0.91, 0.96, 0.988, 1] : [0, 0.08, 0.5, 0.92, 1], pa = fine ? [-1, -0.985, -0.93, -0.82, -0.68, -0.54, -0.4, -0.26, -0.13, 0, 0.13, 0.26, 0.4, 0.54, 0.68, 0.82, 0.93, 0.985, 1] : [-1, -0.7, 0, 0.7, 1];
  t.over(pz.map((v) => lerp(back, front, v)), pa, over, WOOL, { stiff: 0.35, at: (i, j, u, v) => [v, u] });
  // The girth
  const gz = horse ? 0.09 : -0.02, round = inBetween(0, Math.PI * 2, fine ? 30 : 6), lay = (z, off) => round.map((a) => { const b = wrap(a); return t.on(z, b, off + (Math.abs(b) < 1 ? over(z, b) : Math.abs(b) < wide ? 0.018 : 0.003)); });
  t.line(lay(gz, 0.002), [0.028, 0.0045], paint(0xb09a78, KIND.cloth, { extra: 0.9 }), (p) => t.shares(p, 0.1), { sides: 6, up: (p) => [p[0], p[1] - t.middle(p[2])[1], 0] });
  if (!fine) return;
  // Tassels at the corners of the cloth
  for (const side of [1, -1]) for (const z of [back - 0.035, lerp(back, front, 0.33), lerp(back, front, 0.68), front + 0.055]) { const p = t.on(z, side * wide, 0.012); t.tassel(p, 0.085, 0.012, RED, t.shares(p)); }
  if (horse) return;
  // The rope that goes under the tail and keeps it all from sliding forward
  const { hip } = t.body.joints;
  for (const side of [1, -1]) t.line([[back + 0.02, 0.5], [back - 0.05, 0.42], [-0.45, 0.35], [-0.48, 0.31], [-0.51, 0.31], [-0.54, 0.35], [-0.565, 0.43], [-0.585, 0.6]].map(([z, a]) => t.on(z, side * a, 0.009)).concat([[side * 0.028, hip[1] + 0.03, -0.622]]), 0.006, ROPE, (p) => t.shares(p));
  // A roll of cloth tied on behind, hanging down a little on both sides
  const zc = back - 0.065, roll = [-1, -0.995, -0.93, ...inBetween(-0.8, 0.8, 8), 0.93, 0.995, 1].map((u) => { const p = t.on(zc, u * 0.95, 0.052); return p; }), shares = (p) => t.shares([p[0], p[1] - 0.05, p[2]], 0.3);
  t.line(roll, 0.056, paint(0x9b8a6d, KIND.cloth, { extra: 0.9 }), shares, { sides: 11, taper: (u) => (u === 0 || u === 1 ? 0.03 : 0.72 + 0.28 * (1 - Math.abs(u * 2 - 1) ** 4) + 0.05 * Math.sin(u * 23)) });
  for (const u of [-0.45, 0.45]) {
    const c = t.on(zc, u, 0.052), out = unit([Math.sin(u), Math.cos(u), 0]);
    t.line(inBetween(0, Math.PI * 2, 12).map((a) => plus(plus(c, out, Math.cos(a) * 0.058), [0, 0, 1], Math.sin(a) * 0.058)), 0.0055, ROPE, () => shares(c));
  }
}

/** A pad of sacking stuffed with straw, a channel down its middle, held by two ropes; and what hangs on both sides of it */
function pack(t, load) {
  const fine = t.fine, back = -0.36, front = 0.2, wide = 1.3, vs = fine ? [0, 0.012, 0.05, 0.13, 0.25, 0.38, 0.5, 0.62, 0.75, 0.87, 0.95, 0.988, 1] : [0, 0.12, 0.5, 0.88, 1], ws = fine ? [-1, -0.985, -0.93, -0.84, -0.7, -0.56, -0.42, -0.28, -0.14, 0, 0.14, 0.28, 0.42, 0.56, 0.7, 0.84, 0.93, 0.985, 1] : [-1, -0.8, -0.4, 0, 0.4, 0.8, 1];
  const over = (v, w) => 0.006 + (1 - Math.abs(w) ** 6) ** 0.5 * (1 - Math.abs(v * 2 - 1) ** 8) ** 0.5 * (0.034 + 0.05 * smooth(0, 0.35, Math.abs(w)) * (1 - 0.35 * smooth(0.6, 1, Math.abs(w))) + 0.006 * Math.sin(v * 17 + w * 9) * Math.sin(w * 14));
  t.over(vs.map((v) => lerp(back, front, v)), ws.map((w) => w * wide), (z, a) => over((z - back) / (front - back), a / wide), { ...SACKING, mean: look(0x9c8763).tint }, { stiff: 0.45 });
  const top = (z, a, off) => t.on(z, a, off + (Math.abs(a) < wide ? over((z - back) / (front - back), a / wide) : 0));
  if (fine) for (const z of [-0.24, 0.07]) t.line(inBetween(0, Math.PI * 2, 32).map((a) => top(z, wrap(a), 0.004)), 0.0075, ROPE, (p) => t.shares(p, 0.2));
  if (!load) return;
  const spine = { [BONE.BACK]: 1 };
  for (const side of [1, -1]) {
    const own = { [BONE.LOAD + (side > 0 ? 0 : 1)]: 1 }, hang = (from, to, r = 0.0075) => { if (fine) t.line([top(from[0], side * from[1], 0.008), top(from[0], side * 0.75, 0.014), mean(top(from[0], side * 1.0, 0.02), to, 0.5), to], r, ROPE, (p, u) => (u < 0.4 ? spine : own)); };
    if (load === 'skins') {
      // A goat's whole skin, full: the neck tied up in front, stumps where the legs were
      const c = [side * 0.375, 0.945, -0.05], girth = table([[0, 0.004], [0.012, 0.045], [0.05, 0.08], [0.14, 0.125], [0.35, 0.15], [0.6, 0.147], [0.8, 0.12], [0.9, 0.075], [0.955, 0.04], [0.99, 0.048], [1, 0.004]]);
      const row = (u) => { const [, r] = girth(u), y = c[1] + 0.02 - 0.05 * Math.sin(Math.PI * u) + (u > 0.85 ? (u - 0.85) * 0.75 : 0), m = fine ? 14 : 5; return Array.from({ length: m + 1 }, (_, j) => { const a = j / m * Math.PI * 2, low = Math.cos(a) < 0 ? 1.1 : 0.94; return [c[0] + Math.sin(a) * r * 0.92, y + Math.cos(a) * r * low, c[2] - 0.34 + u * 0.68]; }); };
      t.sheet((fine ? [0, 0.012, 0.04, 0.1, 0.18, 0.28, 0.4, 0.52, 0.64, 0.75, 0.84, 0.9, 0.955, 0.99, 1] : [0, 0.05, 0.35, 0.75, 1]).map((u) => row(u)), HIDE, () => own, { closed: true, out: (p) => minus(p, c), shade: (i, j) => 0.75 + 0.25 * Math.cos(j / (fine ? 14 : 5) * Math.PI * 2) });
      if (!fine) continue;
      for (const [z, y] of [[-0.24, -0.06], [0.17, -0.06]]) for (const x of [-0.05, 0.05]) t.line([[c[0] + x, c[1] + y, c[2] + z], [c[0] + x * 1.5, c[1] + y - 0.085, c[2] + z * 1.08], [c[0] + x * 1.6, c[1] + y - 0.125, c[2] + z * 1.12], [c[0] + x * 1.7, c[1] + y - 0.15, c[2] + z * 1.12]], 0.022, HIDE, own, { sides: 6, taper: (u) => [1, 0.8, 0.35, 0.6][Math.round(u * 3)] });
      t.line(inBetween(0, Math.PI * 2, 8).map((a) => [c[0] + Math.cos(a) * 0.043, c[1] + 0.1 + Math.sin(a) * 0.046, c[2] + 0.31]), 0.007, ROPE, own, { sides: 4 });
      for (const [z, k] of [[-0.24, 0.8], [0.07, 0.97]]) {
        const r = 0.152 * k, y = c[1] - 0.025;
        t.line(inBetween(0, Math.PI * 2, 16).map((a) => [c[0] + Math.sin(a) * r * 0.95, y + Math.cos(a) * r * (Math.cos(a) < 0 ? 1.1 : 0.95), z]), 0.0075, ROPE, own);
        hang([z, 0.1], [c[0] - side * 0.03, y + r * 0.93, z]);
      }
    } else if (load === 'panniers') {
      const c = [side * 0.4, 0.715, -0.06], walls = [[0.02, 0], [0.12, 0.004], [0.15, 0.06], [0.17, 0.18], [0.182, 0.3], [0.188, 0.375], [0.186, 0.385]];
      t.lathe(fine ? walls : [walls[1], walls[4], walls[6]], c, PALM, own, { round: 20, wide: 1.4 });
      t.lathe([[0.178, 0.385], [0.166, 0.3]], c, PALM, own, { round: 20, wide: 1.4, inside: true, shade: () => 0.6 });
      const green = paint(0x55612c, KIND.thatch, { extra: 0.35 }), heap = fine ? [[0.172, 0.33], [0.15, 0.385], [0.1, 0.425], [0.045, 0.44], [0.004, 0.444]] : [[0.18, 0.37], [0.004, 0.44]]; // cut lucerne
      t.lathe(heap.map(([r, y], i) => [r, y + 0.008 * Math.sin(i * 9)]), c, green, own, { round: 14, wide: 1.4 });
      if (fine) t.line(inBetween(0, Math.PI * 2, 24).map((a) => [c[0] + Math.sin(a) * 0.187, c[1] + 0.382, c[2] + Math.cos(a) * 0.187 * 1.4]), 0.009, paint(0x9c8354, KIND.rope), own);
      for (const z of [-0.2, 0.07]) hang([z, 0.1], [c[0] - side * 0.17, c[1] + 0.375, z], 0.009);
    } else {
      const c = [side * 0.395, 0.7, -0.06], jar = [[0.02, 0], [0.075, 0.01], [0.12, 0.07], [0.158, 0.16], [0.165, 0.23], [0.148, 0.31], [0.1, 0.375], [0.07, 0.4], [0.064, 0.43], [0.082, 0.46], [0.074, 0.466], [0.054, 0.44], [0.05, 0.4]];
      t.lathe(fine ? jar : [jar[1], jar[3], jar[5], jar[7], jar[9]], c, CLAY, own, { round: 20 });
      if (!fine) continue;
      // The net: ropes that cross each other round the jar, and one round its neck
      const r = table(jar.slice(1, 9).map(([a, y]) => [y, a]));
      for (const way of [1, -1]) for (let k = 0; k < 7; k++) t.line(inBetween(0.01, 0.4, 6).map((y) => { const a = k / 7 * Math.PI * 2 + way * y * 2.6; return [c[0] + Math.sin(a) * (r(y)[1] + 0.003), c[1] + y, c[2] + Math.cos(a) * (r(y)[1] + 0.003)]; }), 0.0048, ROPE, own, { sides: 3 });
      t.line(inBetween(0, Math.PI * 2, 14).map((a) => [c[0] + Math.sin(a) * 0.077, c[1] + 0.4, c[2] + Math.cos(a) * 0.077]), 0.009, ROPE, own);
      for (const z of [-0.12, 0.01]) hang([z, 0.1], [c[0] - side * 0.05, c[1] + 0.4, c[2] + (z + 0.055) * 0.8], 0.008);
    }
  }
}

// ============================================================================
// 2. ALL OF THEM TOGETHER: ONE LIST OF POSES, FEW SHAPES
// ============================================================================
const _shapes = new Map(), kept = (key, make) => { if (!_shapes.has(key)) _shapes.set(key, make()); return _shapes.get(key); };

/** The bodies: 'near', with nothing on, or 'far', with every load that kind may carry (those it has not fold away) */
const bodyShape = (kind, detail) => kept(`${kind} ${detail}`, () => {
  const { mesh } = buildBody(kind, detail);
  if (detail === 'far') {
    const t = new Tack(kind, mesh);
    for (const load of kind === 'horse' ? ['saddle'] : ['saddle', 'skins', 'panniers', 'jars']) {
      t.load = LOAD[load];
      if (load === 'saddle') saddle(t); else pack(t, load);
    }
  }
  return mesh.geometry();
});
const tackShape = (kind, load) => kept(`${kind} with ${load}`, () => {
  const t = new Tack(kind);
  halter(t);
  rein(t);
  if (load === 'saddle') saddle(t); else if (load !== 'none') pack(t, load === 'pad' ? null : load);
  return t.geometry();
});

let _herd = null;
/** What all of them share: the poses in one buffer, and three materials. The first place stays empty: who is drawn from there folds away */
function herd() {
  if (_herd) return _herd;
  const pose = attributeArray(MAX * STRIDE, 'vec4').toReadOnly();
  _herd = { pose: pose.value, used: 1, free: [], near: coatMaterial(pose, true), far: coatMaterial(pose, false), tack: tackMaterial(pose) };
  return _herd;
}

/** Gives the animal its place in the buffer */
function claim(beast) {
  const h = herd();
  if (!h.free.length && h.used >= MAX) throw new Error(`More than ${MAX - 1} animals`);
  beast.slot = h.free.pop() ?? h.used++;
  beast.pose = h.pose.array.subarray(beast.slot * STRIDE * 4, (beast.slot + 1) * STRIDE * 4);
}

/** Gives the place back, once its animal is not drawn any more */
function release(beast) {
  if (beast.slot) _herd.free.push(beast.slot);
  beast.slot = 0;
}

/** Its pose goes to the graphics card with the next picture */
function send({ slot }) {
  const { pose, used } = _herd;
  if (pose.updateRanges.length > 60) { pose.clearUpdateRanges(); pose.addUpdateRange(0, used * STRIDE * 4); } // (nothing was drawn for a while)
  pose.addUpdateRange(slot * STRIDE * 4, STRIDE * 4);
  pose.needsUpdate = true;
}

/** Draws one shape for up to `many` animals: begin(), add(slot) for each, end() */
class Troop {
  constructor(name, shape, material, many, { shadow = false } = {}) {
    const g = new THREE.BufferGeometry();
    for (const [k, a] of Object.entries(shape.attributes)) g.setAttribute(k, a);
    g.setIndex(shape.index);
    this.slots = new THREE.InstancedBufferAttribute(new Float32Array(many), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aSlot', this.slots);
    const mesh = this.mesh = new THREE.Mesh(g, material);
    Object.assign(mesh, { name, count: 1, frustumCulled: false, castShadow: shadow, receiveShadow: !shadow, matrixAutoUpdate: false });
    if (shadow) mesh.layers.set(1); // (only the sun's cameras see it, sky.js)
    this.count = this.updates = 0;
  }

  begin() { this.count = 0; }

  add(slot) {
    if (this.slots.array[this.count] !== slot) { this.slots.array[this.count] = slot; this.slots.needsUpdate = true; }
    this.count++;
  }

  end() {
    const { mesh } = this, warm = ++this.updates > 2; // (one that is folded away in the first pictures, so that the pipelines are built up front)
    if (!warm && !this.count) this.add(0);
    mesh.count = this.count;
    mesh.visible = this.count > 0;
  }
}

const _hue = new THREE.Color();
// [coat, points (mane, tail, legs), how much of them the legs have, pale parts, how much, stripe, dapples, darkest skin]
const COATS = {
  white: [0xcfc7b8, 0xc6bca9, 0.25, 0xe0d8ca, 0.5, 0.05, 0, 0x3b3230], grey: [0xa9a298, 0x5d554e, 0.12, 0xd9d2c6, 0.75, 0.55, 0, 0x2f2927],
  dun: [0x86725d, 0x3a2c23, 0.12, 0xc9bca8, 0.85, 0.85, 0, 0x2a2320], brown: [0x5d4838, 0x281d17, 0.2, 0xb3a28c, 0.85, 0.7, 0, 0x241d1a], ash: [0x8d857b, 0x3b342f, 0.1, 0xcdc4b6, 0.85, 0.8, 0, 0x2b2624],
  bay: [0x4a2f1f, 0x120d0b, 0.95, 0x6b4630, 0.35, 0, 0.12, 0x1c1614], dapple: [0xb4afa8, 0x57524f, 0.55, 0xd6d1c9, 0.4, 0, 0.85, 0x2c2828], chestnut: [0x68391f, 0x553019, 0.2, 0x8a5c3a, 0.3, 0, 0.1, 0x33231d]
};
const TINTS = [0xffffff, 0xf2d8c8, 0xd9c0b0, 0xe8e0ff, 0xffe2b0, 0xc9b8a8]; // of its cloths

/** Writes down what it looks like, once: coat, henna: [legs, mane and tail, flank], dust 0 .. 1 */
function dress(beast, { coat, seed = 1, load = 'none', henna = [0, 0, 0], dust = 0.5, shade = 0 }) {
  const [a, b, legs, pale, much, stripe, dapples, skin] = COATS[coat] || COATS.white, set = (i, hex, w, k = 1) => { _hue.setHex(hex); beast.pose.set([_hue.r * k, _hue.g * k, _hue.b * k, w], (LOOKS + i) * 4); };
  const own = 1 + (prand(seed, 41) - 0.5) * 0.22 + shade;
  set(0, a, dapples, own);
  set(1, b, legs, own);
  set(2, pale, much, own);
  set(3, skin, stripe);
  beast.pose.set([...henna, dust], (LOOKS + 4) * 4);
  beast.pose.set([0, 0, 0, load === 'pad' ? 0 : LOAD[load]], (LOOKS + 5) * 4);
  _hue.setHex(TINTS[Math.floor(prand(seed, 42) * TINTS.length)]);
  beast.pose.set([prand(seed, 43) * 10, _hue.r, _hue.g, _hue.b], (LOOKS + 6) * 4);
}

const _spot = new THREE.Matrix4(), _turn = new THREE.Quaternion(), _at = new THREE.Vector3(), _size = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
let _dark = null;
/** Soft dark spots for the ground under them, where no shadows are drawn */
class Spots {
  constructor(many) {
    if (!_dark) {
      _dark = new THREE.MeshBasicNodeMaterial({ color: 0x2a1c10, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      _dark.opacityNode = smoothstep(0.5, 0.05, uv().sub(0.5).length()).mul(0.5);
    }
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.15, 2.5).rotateX(-Math.PI / 2), _dark, many);
    Object.assign(this.mesh, { name: 'UnderAnimals', frustumCulled: false, count: 0 });
  }

  begin() { this.mesh.count = 0; }

  add({ x, z, yaw, size }, heightAt) {
    const f = 0.12 * size, px = x + Math.sin(yaw) * f, pz = z + Math.cos(yaw) * f, slope = Math.atan2(heightAt(px + Math.sin(yaw), pz + Math.cos(yaw)) - heightAt(px - Math.sin(yaw), pz - Math.cos(yaw)), 2);
    _turn.setFromAxisAngle(UP, yaw).multiply(_lean.setFromAxisAngle(SIDE, -slope));
    this.mesh.setMatrixAt(this.mesh.count++, _spot.compose(_at.set(px, heightAt(px, pz) + 0.02, pz), _turn, _size.setScalar(size)));
  }

  end() { this.mesh.instanceMatrix.needsUpdate = true; this.mesh.visible = this.mesh.count > 0; }
}
const _lean = new THREE.Quaternion(), SIDE = new THREE.Vector3(1, 0, 0);

// ============================================================================
// 3. THE ONE THAT IS RIDDEN
// ============================================================================
// eye and boom: where the rider sees from; the rest m/s and rad/s
const RIDES = {
  donkey: { eye: 2.06, boom: 4.2, radius: 0.45, walk: 1.45, trot: 3.2, run: 5.5, turn: 1.6, coat: 'white', henna: [0.75, 0.9, 0], saddle: 1.302, dust: 0.45 },
  horse: { eye: 2.2, boom: 4.5, radius: 0.5, walk: 1.6, trot: 3.7, run: 6.8, turn: 1.45, coat: 'dapple', henna: [0, 0, 0], saddle: 1.43, dust: 0.35 }
};
const _seat = new THREE.Vector3(), _hand = new THREE.Vector3();

/** A donkey or a horse one can ride; see the comment at Walker in walk.js. o: { heightAt, coat, seed, henna } */
export function createMount(kind = 'donkey', { heightAt, seed = 11, ...o } = {}) {
  const ride = { ...RIDES[kind], ...o }, beast = new Beast({ kind, seed, seat: SEATS[kind].at }), group = new THREE.Group(), seatAt = new THREE.Vector3(0, ride.saddle, SEATS[kind].at);
  claim(beast);
  dress(beast, { ...ride, seed, load: 'saddle' });
  const { near: hair, far: plain, tack } = herd(), troops = [new Troop('Mount', bodyShape(kind, 'near'), hair, 1), new Troop('MountTack', tackShape(kind, 'saddle'), tack, 1)];
  if (!PHONE) troops.push(new Troop('MountShadow', bodyShape(kind, 'far'), plain, 1, { shadow: true }));
  const spots = PHONE ? new Spots(1) : null, around = new THREE.Sphere(new THREE.Vector3(), 1.9);
  for (const t of troops) { t.mesh.boundingSphere = around; t.mesh.frustumCulled = true; t.begin(); t.add(beast.slot); t.end(); group.add(t.mesh); }
  if (spots) group.add(spots.mesh);
  let over = 0, seated = 0, ridden = 0;
  const ground = (x, z) => heightAt(x, z) + over, done = () => {
    around.center.set(beast.x, beast.groundY + 1, beast.z);
    send(beast);
    if (spots) { spots.begin(); spots.add(beast, heightAt); spots.end(); }
  };
  // Astride, the knees wide, bent and drawn up a little, as one rides without stirrups on a high pad; the rein in the left hand, the other on the thigh
  const ASTRIDE = {
    pelvis: [0.1, 0], tilt: -0.06, chest: 0.05, feet: [[0.25, -0.54, 0.15, 0], [0.25, -0.555, 0.17, 0]], knee: [0.7, 0.35, 1], hands: [[0.03, 0.2, 0.36], [0.19, 0.09, 0.24]], elbow: [0.9, -0.55, -0.5], head: 0
  };
  const still = JSON.parse(JSON.stringify(ASTRIDE));

  const mount = {
    group, beast, kind, radius: ride.radius, eye: ride.eye, boom: ride.boom, walk: ride.walk, trot: ride.trot, run: ride.run, turn: ride.turn, x: 0, z: 0, heading: 0,

    /** Goes where the walker is */
    place(dt, walker) {
      over = walker.y - heightAt(walker.x, walker.z);
      if (over < 0.12) over = 0; // (on a jetty it stands higher than the land)
      beast.wantLow = 0;
      beast.update(dt, walker.x, walker.z, walker.heading, ground);
      Object.assign(mount, { x: walker.x, z: walker.z, heading: walker.heading });
      ridden = 0.3;
      done();
    },

    /** Sits the rider on it: he goes with its back, a little late in the trot, and leans with the slope and the pace */
    seat(dt, rig) {
      beast.point(BONE.BACK, seatAt, _seat);
      const { trot, canter, go, clock, slope, rock, lean, groundY } = beast, T = trot * (1 - canter), P = Math.PI * 2, height = _seat.y - groundY, a = ASTRIDE;
      seated = seated ? seated + (height - seated) * near(dt, 0.11) : height;
      const y = _seat.y + clamp(seated - height, 0, 0.022) * T, sway = Math.sin(P * clock) * go;
      a.tilt = still.tilt + slope * -0.35 + rock * 0.4 + T * 0.03 + canter * 0.08 + go * (1 - T) * 0.035 * Math.sin(2 * P * (clock - 0.12)); // (in the walk the hips are pushed forward with each step of the hind legs, and the back gives)
      a.chest = still.chest + slope * -0.6 + T * 0.05 + canter * (0.16 + 0.07 * Math.sin(P * (clock - 0.3))) + go * 0.03 * Math.sin(2 * P * (clock - 0.02));
      const bounce = T * 0.012 * Math.sin(2 * P * (clock + 0.1)), swing = go * (0.022 + 0.012 * T + 0.035 * canter);
      for (let i = 0; i < 2; i++) {
        const foot = a.feet[i], hand = a.hands[i], f = still.feet[i], h = still.hands[i];
        foot[0] = f[0] + Math.abs(bounce) * 0.6;
        foot[1] = f[1] + bounce + slope * 0.1;
        foot[2] = f[2] - canter * 0.12 - T * 0.05 + swing * Math.sin(2 * P * clock + i * 1.3) - slope * 0.3;
        hand[1] = h[1] + bounce * 0.6 + (i ? 0 : canter * 0.03 + T * 0.02);
        hand[2] = h[2] + (i ? 0 : 0.03 * go * Math.sin(2 * P * (clock - 0.16)) + canter * 0.06);
      }
      a.head = -a.chest * 0.55 + 0.02 * sway;
      rig.rest(dt, _seat.x - Math.cos(beast.yaw) * lean * 0.3, y, _seat.z + Math.sin(beast.yaw) * lean * 0.3, beast.yaw, a, y);
      beast.hand = _hand.copy(rig.handAt(0, _hand));
      beast.rein();
    },

    /** Waits at (x, z), looking towards `facing` */
    stand(x, z, facing) {
      over = 0;
      beast.hand = null;
      seated = 0;
      beast.stand(x, z, facing, ground);
      Object.assign(mount, { x, z, heading: facing });
      done();
    },

    /** Keeps it alive while nobody rides */
    update(dt) {
      if (ridden > 0) { ridden -= dt; if (ridden <= 0) { beast.hand = null; seated = 0; } }
      beast.update(dt, mount.x, mount.z, mount.heading, ground);
      done();
    },

    /** For good: its place is for another now */
    dispose() { release(beast); }
  };
  mount.stand(0, 0, 0);
  return mount;
}

// ============================================================================
// 4. THE OTHERS
// ============================================================================
const FAR = 160, NEAR = PHONE ? 7 : 14; // m: nothing beyond, the plain shape beyond

/** One of the others: how big, what coat and what load, by kind and seed */
function build({ kind = 'donkey', load, coat, seed = 1, henna, size }) {
  const t = (salt) => prand(seed, salt + 60), pick = (list, salt) => list[Math.floor(t(salt) * list.length)];
  if (kind === 'horse') return { kind, size: size || 0.97 + 0.05 * t(1), load: load || 'none', coat: coat || pick(['bay', 'dapple', 'chestnut', 'bay'], 2), henna: henna || [0, 0, 0], dust: 0.3 + 0.3 * t(3) };
  if (kind === 'pack') return { kind: 'donkey', size: size || 0.85 + 0.09 * t(1), load: load || 'pad', coat: coat || pick(['dun', 'ash', 'brown', 'grey', 'dun'], 2), henna: henna || [0, 0, 0], dust: 0.7 + 0.3 * t(3) };
  return { kind, size: size || 0.96 + 0.05 * t(1), load: load === null ? 'none' : load || 'saddle', coat: coat || pick(['white', 'white', 'grey'], 2), henna: henna || pick([[0, 0, 0], [0.8, 0.9, 0], [0, 0.8, 0.85], [0.7, 0, 0]], 4), dust: 0.45 + 0.3 * t(3) };
}

class Animal {
  constructor(role, heightAt) {
    const o = build(role);
    Object.assign(this, { role, o, heightAt, x: role.x, z: role.z, facing: role.facing || 0, pace: 1, wait: 0, turning: 0, unseen: 9, time: 0 });
    this.beast = new Beast({ kind: o.kind, size: o.size, seed: role.seed || 1 });
    claim(this.beast);
    dress(this.beast, { ...o, seed: role.seed || 1 });
    if (role.path) {
      this.from = [0];
      for (let i = 1; i < role.path.length; i++) this.from.push(this.from[i - 1] + Math.hypot(role.path[i][0] - role.path[i - 1][0], role.path[i][1] - role.path[i - 1][1]));
      this.length = this.from[this.from.length - 1];
      this.done = prand(role.seed || 1, 91) * this.length;
      this.sense = prand(role.seed || 1, 92) < 0.5 ? 1 : -1;
      const p = this.at(this.done), q = this.at(this.done + this.sense * 0.5);
      Object.assign(this, { x: p.x, z: p.z, facing: Math.atan2(q.x - p.x, q.z - p.z) });
    }
    this.stand();
  }

  stand() {
    this.beast.stand(this.x, this.z, this.facing, this.heightAt);
    send(this.beast);
  }

  /** The point of its line d metres along */
  at(d, out = {}) {
    const { path } = this.role;
    d = clamp(d, 0, this.length);
    let i = 1;
    while (i < path.length - 1 && this.from[i] < d) i++;
    const [a, b] = [path[i - 1], path[i]], t = (d - this.from[i - 1]) / (this.from[i] - this.from[i - 1] || 1);
    out.x = lerp(a[0], b[0], t);
    out.z = lerp(a[1], b[1], t);
    return out;
  }

  /** Along its line, there and back in a bend, slower and in the end not at all where somebody stands in the way */
  walk(dt, others, visitor) {
    const { role, o } = this, s = Math.sin(this.facing), c = Math.cos(this.facing), speed = role.speed || 1.15;
    let pace = 1, aside = 0;
    const heed = (x, z, room) => {
      const dx = x - this.x, dz = z - this.z, ahead = dx * s + dz * c, left = dx * c - dz * s;
      if (ahead < -0.4 || ahead > 5 || Math.abs(left) > 1.35) return;
      if (Math.abs(left) < 1) pace = Math.min(pace, clamp((ahead - room) / 1.8, 0, 1));
      if (ahead > room) aside = left > 0 ? -0.7 : 0.7;
    };
    if (visitor) heed(visitor.x, visitor.z, visitor.mount ? 2.6 : 1.9);
    for (const a of others) if (a !== this) heed(a.x, a.z, 2.5);
    this.held = pace < 0.15 ? (this.held || 0) + dt : 0;
    if (this.held > 7) { this.sense *= -1; this.held = 0; } // (then it is led back)
    if (this.wait > 0) { this.wait -= dt; pace = 0; }
    this.pace += (pace - this.pace) * near(dt, pace < this.pace ? 0.35 : 0.9);
    this.aside = (this.aside || 0) + (aside - (this.aside || 0)) * near(dt, 1);
    const here = this.at(this.done, _here), lag = Math.hypot(here.x - this.x, here.z - this.z);
    if (lag < 1.6) this.done += this.sense * speed * this.pace * dt;
    if (this.done <= 0 || this.done >= this.length) {
      this.done = clamp(this.done, 0, this.length);
      this.sense = this.done > 0 ? -1 : 1;
      this.wait = 3 + 7 * prand(role.seed || 1, 93 + Math.floor(this.time));
    }
    const to = this.at(this.done + this.sense * 1.5, _to), dx = to.x + c * this.aside - this.x, dz = to.z - s * this.aside - this.z, off = wrap(Math.atan2(dx, dz) - this.facing), go = speed * this.pace * (1 - 0.45 * clamp(Math.abs(off) / 1.6, 0, 1));
    const rate = this.wait > 0 ? 0 : clamp(off * 1.6, -1, 1) * clamp(0.25 + this.pace, 0, 1);
    this.turning += (rate - this.turning) * near(dt, 0.25);
    this.facing = wrap(this.facing + this.turning * dt);
    this.x += Math.sin(this.facing) * go * dt;
    this.z += Math.cos(this.facing) * go * dt;
    this.size = o.size;
  }

  update(dt, others, visitor, awake) {
    this.time += dt;
    if (this.role.path) this.walk(dt, others, visitor);
    if (!awake) { this.unseen += dt; return; }
    if (this.unseen > 0.5 && this.role.path) this.stand(); // (nobody saw the steps in between)
    this.unseen = 0;
    const { beast } = this, close = visitor && Math.hypot(visitor.x - this.x, visitor.z - this.z);
    beast.lookAt = close && close < 4.5 && Math.sin(this.time * 0.35 + (this.role.seed || 1)) > -0.4 ? visitor : null;
    beast.update(dt, this.x, this.z, this.facing, this.heightAt);
    send(beast);
  }
}
const _here = {}, _to = {}, _view = new THREE.Vector3();

/**
 * The other animals: [{ kind: 'donkey' (a white one for riding, saddled unless load is null) | 'pack' | 'horse', load: 'skins' | 'panniers' | 'jars' for a
 * pack donkey, 'saddle' for a horse, coat (of COATS), seed, x, z, facing }] for those that stand, { path: [[x, z] ...], speed } for those that
 * are led along a line, there and back. colliders: of those that stand
 */
export function createAnimals(list, { heightAt }) {
  const animals = list.map((role) => new Animal(role, heightAt)), group = new THREE.Group(), n = animals.length, { near: hair, far: plain, tack } = herd(), troops = {};
  const troop = (key, name, shape, material, o) => { const t = troops[key] = new Troop(name, shape, material, n, o); group.add(t.mesh); };
  for (const { o: { kind, load } } of animals) {
    if (!troops[kind]) {
      troop(kind, 'AnimalsNear', bodyShape(kind, 'near'), hair);
      troop(`${kind} far`, 'AnimalsFar', bodyShape(kind, 'far'), plain);
      if (!PHONE) troop(`${kind} shadow`, 'AnimalsShadow', bodyShape(kind, 'far'), plain, { shadow: true });
    }
    if (!troops[`${kind} ${load}`]) troop(`${kind} ${load}`, 'AnimalsTack', tackShape(kind, load), tack);
  }
  const all = Object.values(troops), spots = PHONE ? new Spots(n) : null;
  if (spots) group.add(spots.mesh);
  const colliders = animals.filter((a) => !a.role.path).map((a) => {
    const f = 0.1 * a.o.size, y = heightAt(a.x, a.z), wide = ['skins', 'panniers', 'jars'].includes(a.o.load) ? 0.5 : 0.27;
    return outlineCollider(boxRing(a.x + Math.sin(a.facing) * f, a.z + Math.cos(a.facing) * f, -a.facing, wide * a.o.size, 0.88 * a.o.size), y - 1, y + 1.3);
  });

  return {
    group, colliders, animals,
    /** For good: their places are for others now */
    dispose() { for (const a of animals) release(a.beast); },
    update(dt, elapsed, camera, walker) {
      camera.getWorldDirection(_view);
      const { x: cx, y: cy, z: cz } = camera.position, half = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.hypot(1, camera.aspect));
      for (const t of all) t.begin();
      spots?.begin();
      for (const a of animals) {
        const dx = a.x - cx, dy = a.beast.groundY + 0.9 - cy, dz = a.z - cz, d = Math.hypot(dx, dy, dz), ahead = dx * _view.x + dy * _view.y + dz * _view.z;
        const seen = d < FAR && (d < 2.5 || Math.acos(clamp(ahead / d, -1, 1)) < half + Math.asin(Math.min(1, 2 / d))), shaded = !PHONE && d < 60; // (its shadow may fall into the picture when it does not)
        a.update(dt, animals, walker, (seen && (a.role.path || d < 45)) || (shaded && d < 20));
        const { kind, load } = a.o, { slot } = a.beast;
        if (seen && d < NEAR) { troops[kind].add(slot); troops[`${kind} ${load}`].add(slot); } else if (seen) troops[`${kind} far`].add(slot);
        if (shaded && !(a.unseen > 0 && a.role.path)) troops[`${kind} shadow`].add(slot);
        if (spots && seen && d < 60) spots.add(a.beast, heightAt);
        // Those on their way cannot be walked through either
        if (walker && a.role.path && d < 8) {
          const px = walker.x - a.x, pz = walker.z - a.z, s = Math.sin(a.facing), c = Math.cos(a.facing), along = clamp(px * s + pz * c, -0.75, 0.95), qx = px - s * along, qz = pz - c * along, far = Math.hypot(qx, qz) || 0.01, room = 0.55 + (walker.mount ? 0.3 : 0);
          if (far < room) { const nx = walker.x + qx / far * (room - far), nz = walker.z + qz / far * (room - far); if (!walker.may || walker.may(nx, nz)) { walker.x = nx; walker.z = nz; } }
        }
      }
      for (const t of all) t.end();
      spots?.end();
    }
  };
}

/** All kinds of them, for tests/studio.html?show=mounts */
export async function demo({ heightAt }) {
  const { PersonCrowd, PersonRig } = await import('./engine/pedestrians.js');
  const group = new THREE.Group(), row = [
    { kind: 'donkey', seed: 6, coat: 'white', henna: [0.8, 0.9, 0] }, { kind: 'horse', seed: 2, coat: 'bay' }, { kind: 'pack', load: 'skins', seed: 3 }, { kind: 'pack', load: 'panniers', seed: 5 }, { kind: 'pack', load: 'jars', seed: 9 }, { kind: 'horse', load: 'saddle', seed: 8, coat: 'dapple' }
  ].map((a, i) => ({ ...a, x: 2 + i * 1.7, z: -4 - i * 0.35, facing: 0.6 }));
  const others = createAnimals([...row, { kind: 'pack', load: 'panniers', seed: 12, path: [[4, 1.5], [16, -0.5]], speed: 1.25 }], { heightAt });
  // One that trots round with a rider, one that canters along the beach and back
  const crowd = new PersonCrowd(3, { farDistance: PHONE ? 7 : 12, shadows: !PHONE }), rides = [
    { mount: createMount('donkey', { heightAt }), at: (d) => [14 + 5.5 * Math.sin(d / 5.5), -13 + 5.5 * Math.cos(d / 5.5)], speed: 3.2 },
    { mount: createMount('horse', { heightAt, seed: 5 }), at: (d) => { const l = 16, r = 4, all = 2 * l + 2 * Math.PI * r, e = ((d % all) + all) % all; // a long oval
      if (e < l) return [5.5 + e, -20]; if (e < l + Math.PI * r) { const a = (e - l) / r; return [5.5 + l + Math.sin(a) * r, -20 - r + Math.cos(a) * r]; } if (e < 2 * l + Math.PI * r) return [5.5 + l - (e - l - Math.PI * r), -20 - 2 * r]; const a = (e - 2 * l - Math.PI * r) / r; return [5.5 - Math.sin(a) * r, -20 - r - Math.cos(a) * r]; }, speed: 5.8 }
  ].map((r, i) => ({ ...r, d: 0, rig: new PersonRig({ seed: 1912 + i * 7, outfit: i ? 'townsman' : 'player', scale: 0.97, girth: 0.97, armSwing: 1, stride: 1 }), walker: {} }));
  group.add(others.group, ...rides.map((r) => r.mount.group), ...crowd.meshes);
  return {
    group, others, rides, crowd,
    update(dt, elapsed, camera) {
      others.update(dt, elapsed, camera, null);
      crowd.begin();
      for (const r of rides) {
        r.d += r.speed * dt;
        const [x, z] = r.at(r.d), [nx, nz] = r.at(r.d + 0.05);
        Object.assign(r.walker, { x, z, y: heightAt(x, z), heading: Math.atan2(nx - x, nz - z) });
        r.mount.place(dt, r.walker);
        r.mount.seat(dt, r.rig);
        crowd.add(r.rig, camera.position.distanceTo(_at.set(x, 1, z)));
      }
      crowd.end();
    }
  };
}
