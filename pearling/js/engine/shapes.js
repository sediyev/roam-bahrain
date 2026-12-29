import * as THREE from 'three/webgpu';

// What everything built here is drawn with: walls with real arches cut into them, poles, ropes, curved skins, turned
// shapes, collected into one geometry with the attributes of surfaces.js. Taken over from Roam Bahrain
// (js/heritage-shapes.js) and extended for boats, matting and cloth.
//
// Metres; x east, z south, y up from the mean sea. Outlines are lists of { x, z }; they run so that the outside is on the left
// of who walks along them (use `ringOf` when unsure).

// How a face is drawn; `extra` (0 .. 1) means something else for each. The coordinates `at` / u, v are metres unless said
const KIND = {
  plaster: 0, // lime render over coral stone; extra: how weathered (bare stone shows in patches from about 0.5)
  stone: 1, // bare coral rubble and slabs in lime mortar; extra: how washed out the mortar is
  wood: 2, // planks: u boards across (a whole number = a seam), v metres along the grain; extra: 0 oiled .. 1 silvered by the sun
  pole: 3, // a round mangrove or date-palm pole: u 0..1 round it, v metres along; extra: how barky
  rope: 4, // coir rope: u 0..1 round it, v metres along; extra: how tarred
  matting: 5, // woven palm-leaf mats (thin: light shines through); extra: how old and grey
  thatch: 6, // palm fronds lashed upright (barasti huts, fences): u metres across, v metres up; extra: how dry
  cloth: 7, // cotton, sails, awnings, bales (thin: light shines through); extra: how coarse
  basket: 8, // plaited palm-leaf baskets; extra: how dark the pattern in it is
  clay: 9, // unglazed jars; extra: how damp and dark
  metal: 10, // copper, brass, iron: the colour says which; extra: how tarnished
  shell: 11, // heaps of oyster shells; extra: how much mother-of-pearl shows
  fret: 12, // carved gypsum screens: u, v pattern repeats; extra: how open
  plain: 13, // one colour (dates, rice, coffee, leather...); extra: how smooth and shiny
  dark: 14, // the inside of a room seen through its door
  roof: 15, // flat roofs of rammed mud; extra: how cracked
  flame: 16, // embers and lamp flames: shine by themselves; extra: how brightly
  earth: 17 // the floor of a yard, beaten hard by feet; extra: how loose, with straw on it
};

/** The edges of a ring with positive area: { a, b, length, dx, dz along it, nx, nz outward } */
function edgesOf(ring, closed = true) {
  const out = [];
  for (let i = 0; i < ring.length - (closed ? 0 : 1); i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1e-6, dx = (b.x - a.x) / length, dz = (b.z - a.z) / length;
    out.push({ a, b, length, dx, dz, nx: dz, nz: -dx });
  }
  return out;
}

function boxRing(x, z, turn, hu, hv) {
  const cs = Math.cos(turn), sn = Math.sin(turn);
  return [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv]].map(([u, v]) => ({ x: x + u * cs - v * sn, z: z + u * sn + v * cs }));
}

/** An outline as a collider between two heights, in the shape js/buildings.js makes them */
function outlineCollider(ring, minY, maxY) {
  const xs = ring.map((p) => p.x), zs = ring.map((p) => p.z);
  return {
    minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs), minY, maxY,
    polygon: { outer: ring.map(({ x, z }) => ({ x, z })), holes: [] }
  };
}

const _c = new THREE.Color();
/**
 * A surface: its colour, KIND, extra value, how much daylight gets there (`shade`: 1 in the open, 0.4 deep under a roof)
 * and how much light comes through it when the sun is behind (`glow`, for matting and cloth)
 */
function look(hex, kind = 0, { extra = 0, shade = 1, glow = 0 } = {}) {
  _c.setHex(hex);
  const byte = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return { tint: [_c.r, _c.g, _c.b].map(byte), kind, extra: byte(extra), shade: byte(shade), glow: byte(glow) };
}

const lerp = (a, b, t) => a + (b - a) * t;
const pt = (x, z) => ({ x, z });
/** The outline of an arched opening, up one side and down the other, from its middle at u = 0: [[u, y] ...] */
function archLine(w, sill, spring, rise, kind = 'round', steps = 8) {
  const line = [[-w / 2, sill], [-w / 2, spring]];
  if (rise > 0) {
    for (let i = 1; i < steps; i++) {
      const t = i / steps, a = Math.PI * t;
      // Pointed: two arcs that meet in the middle; round: half an ellipse
      const y = kind === 'pointed' ? Math.pow(Math.sin(Math.min(t, 1 - t) * Math.PI), 0.78) : Math.sin(a);
      line.push([-Math.cos(a) * w / 2, spring + rise * y]);
    }
  }
  line.push([w / 2, spring], [w / 2, sill]);
  return line;
}

/** Collects faces for one merged geometry round `centre`, near which the graphics card reckons with small numbers */
class Masonry {
  constructor(centre) {
    this.centre = centre;
    this.position = [];
    this.normal = [];
    this.tint = [];
    this.face = [];
    this.kind = [];
    this.index = [];
    this.cast = []; // corners of the triangles that throw shadows
    this.casting = true;
    this.foot = 0; // the ground's height where this is being built: dirt and damp climb up from there
  }

  get triangles() { return this.index.length / 3; }

  vertex([x, y, z], [nx, ny, nz], s, u = 0, v = 0) {
    this.position.push(x - this.centre.x, y, z - this.centre.z);
    this.normal.push(nx, ny, nz);
    this.tint.push(...s.tint, s.glow);
    this.face.push(u, v);
    this.kind.push(s.kind, s.extra, s.shade, Math.round(255 * Math.min(1, Math.max(0, (y - this.foot) / 10))));
    return this.position.length / 3 - 1;
  }

  triangle(a, b, c) {
    const p = this.position;
    this.index.push(a, b, c);
    if (this.casting) for (const i of [a, b, c]) this.cast.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  }

  /** A convex face, its corners in order round it, looking along n; at: its coordinates at each corner */
  face3(corners, n, s, at = null) {
    const [a, b, c] = corners;
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const front = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2] >= 0;
    const first = this.position.length / 3;
    corners.forEach((p, i) => this.vertex(p, n, s, at ? at[i][0] : 0.5, at ? at[i][1] : 0.5));
    for (let i = 2; i < corners.length; i++) this.triangle(first, first + (front ? i - 1 : i), first + (front ? i : i - 1));
  }

  /** Triangles between points of one plane that looks along n; at: the coordinates of each */
  sheet(points, triangles, n, s, at) {
    const first = this.position.length / 3;
    points.forEach((p, i) => this.vertex(p, n, s, ...at[i]));
    for (const [i, j, k] of triangles) {
      const [a, b, c] = [points[i], points[j], points[k]];
      const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const front = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2] >= 0;
      this.triangle(first + i, first + (front ? j : k), first + (front ? k : j));
    }
  }

  /**
   * An upright face over the line a .. b, looking to the outside of a ring that runs that way, or to its inside (back).
   * y0, y1: heights, or pairs of them where the ends differ; from: metres along the wall at a
   */
  wall(a, b, y0, y1, s, { out = 0, back = false, from = 0, scale = 1, lean = 0 } = {}) {
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 0.02) return;
    let nx = (b.z - a.z) / l, nz = (a.x - b.x) / l;
    const [a0, b0] = Array.isArray(y0) ? y0 : [y0, y0], [a1, b1] = Array.isArray(y1) ? y1 : [y1, y1];
    const ox = nx * out, oz = nz * out;
    if (back) { nx = -nx; nz = -nz; }
    const la = lean * (a1 - a0), lb = lean * (b1 - b0); // how far the foot stands out
    this.face3([[a.x + ox + nx * la, a0, a.z + oz + nz * la], [b.x + ox + nx * lb, b0, b.z + oz + nz * lb],
      [b.x + ox, b1, b.z + oz], [a.x + ox, a1, a.z + oz]], [nx, 0, nz], s,
    [[from * scale, a0 * scale], [(from + l) * scale, b0 * scale], [(from + l) * scale, b1 * scale], [from * scale, a1 * scale]]);
  }

  /** The flat area inside a ring, less its holes, at height y (or y(x, z)) */
  flat(ring, y, s, { below = false, holes = [], scale = 1 } = {}) {
    const v2 = (r) => r.map((p) => new THREE.Vector2(p.x, p.z));
    const all = [...ring, ...holes.flat()], up = typeof y === 'function' ? y : () => y;
    this.sheet(all.map((p) => [p.x, up(p.x, p.z), p.z]), THREE.ShapeUtils.triangulateShape(v2(ring), holes.map(v2)),
      [0, below ? -1 : 1, 0], s,
      all.map((p) => [(p.x - this.centre.x + 500) * scale, (p.z - this.centre.z + 500) * scale]));
  }

  /** The strip between two rings of as many corners, at one height: a parapet's top */
  strip(outer, inner, y, s) {
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length;
      this.face3([[outer[i].x, y, outer[i].z], [outer[j].x, y, outer[j].z], [inner[j].x, y, inner[j].z],
        [inner[i].x, y, inner[i].z]],
        [0, 1, 0], s);
    }
  }

  /** A box turned by `turn` (its long side u along (cos, sin)), half sizes hu, hv */
  box(x, z, turn, hu, hv, y0, y1, s, { top = s, bottom = false } = {}) {
    const ring = boxRing(x, z, turn, hu, hv);
    for (const { a, b } of edgesOf(ring)) this.wall(a, b, y0, y1, s);
    const cap = (y) => ring.map((p) => [p.x, y, p.z]);
    const at = [[0, 0], [hu * 2, 0], [hu * 2, hv * 2], [0, hv * 2]];
    if (top) this.face3(cap(y1), [0, 1, 0], top, at);
    if (bottom) this.face3(cap(y0), [0, -1, 0], s, at);
  }

  /** A whole outline drawn up between two heights with its roof */
  prism(ring, y0, y1, s, roof = s) {
    let from = 0;
    for (const { a, b, length } of edgesOf(ring)) {
      this.wall(a, b, y0, y1, s, { from });
      from += length;
    }
    if (roof) this.flat(ring, y1, roof);
  }

  /**
   * The wall a .. b with openings cut into it: { at: metres from a to its middle, w, sill, spring, rise, kind: 'round' |
   * 'pointed', steps, depth, fill: surface at the back of the recess (none: open), sides: surface of the reveal,
   * eyes: lattice eyes or boards across the fill, up: how many to a metre of its height }. Openings that reach down to y0 have no sill. from: metres along the wall at a
   */
  facade(a, b, y0, y1, openings, s, { out = 0, back = false, from = 0, crest = [] } = {}) { // (crest: [[u, metres over y1] ...], where its upper edge rises and falls)
    const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
    let nx = dz, nz = -dx;
    const ox = a.x + nx * out, oz = a.z + nz * out;
    if (back) { nx = -nx; nz = -nz; }
    const P = (u, y, d = 0) => [ox + dx * u - nx * d, y, oz + dz * u - nz * d], n = [nx, 0, nz];
    const lines = openings.map((o) => archLine(o.w, o.sill ?? y0, o.spring, o.rise ?? 0, o.kind,
      o.steps).map(([u, y]) => [u + o.at, y]));
    // Openings that stand on the ground notch the outline, the others are holes in it
    const grounded = lines.filter((line) => line[0][1] <= y0 + 1e-6).sort((p, q) => p[0][0] - q[0][0]);
    const outline = [[0, y0], ...grounded.flat(), [l, y0], [l, y1], ...crest.map(([u, h]) => [u, y1 + h]).reverse(), [0, y1]];
    const holes = lines.filter((line) => !grounded.includes(line));
    const v2 = (line) => line.map(([u, y]) => new THREE.Vector2(u, y)), all = [...outline, ...holes.flat()];
    this.sheet(all.map((p) => P(...p)), THREE.ShapeUtils.triangulateShape(v2(outline), holes.map(v2)), n, s, from ? all.map(([u, y]) => [u + from, y]) : all);
    openings.forEach((o, k) => {
      const line = lines[k], depth = o.depth ?? 0.3, sides = o.sides || s, sill = o.sill ?? y0;
      for (let i = 0; i < line.length - (sill > y0 + 1e-6 ? 0 : 1); i++) {
        const p = line[i], q = line[(i + 1) % line.length];
        // The reveal looks towards the middle of the opening
        const ex = q[0] - p[0], ey = q[1] - p[1], e = Math.hypot(ex, ey) || 1, mx = ey / e, my = -ex / e;
        this.face3([P(...p), P(...q), P(...q, depth), P(...p, depth)], [dx * mx, my, dz * mx], sides,
          [[0, p[1]], [0, q[1]], [depth, q[1]], [depth, p[1]]]);
      }
      if (!o.fill) return;
      const eyes = (o.eyes ?? 6) / o.w;
      this.sheet(line.map((p) => P(...p, depth)), THREE.ShapeUtils.triangulateShape(v2(line), []), n, o.fill,
        line.map(([u, y]) => [(u - o.at + o.w / 2) * eyes, (y - sill) * (o.up ?? eyes)]));
    });
  }

  /**
   * A shape turned round the axis at (x, z): profile [[radius, height] ...] from the bottom up. from, to: its bearing in
   * radians, a whole turn unless given. Smooth round it; `hard`: with edges between the rows of the profile.
   */
  lathe(x, z, profile, sides, s, { from = 0, to = Math.PI * 2, hard = false, ribs = sides, inside = false, scallop = 0,
    lobes = 0 } = {}) {
    const sign = inside ? -1 : 1;
    // (scallop: how far the flutes of a ribbed dome cut in, `lobes` of them)
    const radius = (r, a) => r * (1 - scallop * Math.pow(Math.abs(Math.cos(a * lobes / 2)), 6));
    const row = (r, y, nr, ny, v) => Array.from({ length: sides + 1 }, (_, i) => {
      const t = i / sides, a = lerp(from, to, t), c = Math.cos(a), d = Math.sin(a), k = scallop ? radius(r, a) : r;
      return this.vertex([x + c * k, y, z + d * k], [c * nr * sign, ny * sign, d * nr * sign], s, t * ribs, v);
    });
    const slope = (i, j) => {
      const dr = profile[j][0] - profile[i][0], dy = profile[j][1] - profile[i][1], l = Math.hypot(dr, dy) || 1;
      return [dy / l, -dr / l];
    };
    let up = 0, below = null;
    profile.forEach(([r, y], i) => {
      if (i) up += Math.hypot(r - profile[i - 1][0], y - profile[i - 1][1]);
      const before = i ? slope(i - 1, i) : slope(0, 1), after = i < profile.length - 1 ? slope(i, i + 1) : before;
      let here;
      if (hard) here = below && row(r, y, ...before, up);
      else {
        const m = [before[0] + after[0], before[1] + after[1]], l = Math.hypot(...m) || 1;
        here = row(r, y, m[0] / l, m[1] / l, up);
      }
      if (below) {
        for (let k = 0; k < sides; k++) {
          const [a, b, c, d] = [below[k], below[k + 1], here[k + 1], here[k]];
          if (profile[i - 1][0] > 1e-4) inside ? this.triangle(a, b, c) : this.triangle(a, c, b);
          if (r > 1e-4) inside ? this.triangle(a, c, d) : this.triangle(a, d, c);
        }
      }
      below = hard && i < profile.length - 1 ? row(r, y, ...after, up) : here;
    });
  }

  /**
   * Battlements along a .. b on the wall's top at height y. shape: 'round' (a row of humps), 'step' (stepped and
   * pointed) or 'point' (narrow, like arrow heads); thick: how deep they are, inwards
   */
  merlons(a, b, y, { pitch = 1.1, width = 0.9, height = 0.6, thick = 0.35, shape = 'round', out = 0 }, s) {
    const l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.round(l / pitch)), dx = (b.x - a.x) / l,
      dz = (b.z - a.z) / l;
    const nx = dz, nz = -dx, w = Math.min(width, l / n) / 2;
    const y0 = Array.isArray(y) ? y : [y, y];
    const half = {
      round: [[1, 0], [0.98, 0.35], [0.76, 0.72], [0.4, 0.94], [0, 1]],
      step: [[1, 0], [1, 0.38], [0.62, 0.38], [0.62, 0.7], [0.3, 0.7], [0, 1]],
      point: [[1, 0], [1, 0.45], [0, 1]]
    }[shape];
    const line = [...half.map(([u, v]) => [-u, v]), ...half.slice(0, -1).reverse()];
    for (let i = 0; i < n; i++) {
      const m = (i + 0.5) * l / n, foot = lerp(y0[0], y0[1], m / l);
      const P = ([u, v], d) => [a.x + dx * (m + u * w) + nx * (out - d), foot + v * height,
        a.z + dz * (m + u * w) + nz * (out - d)];
      for (const [d, sign] of [[0, 1], [thick, -1]]) {
        // (a fan from the middle of the foot: the stepped one is not convex)
        for (let k = 0; k + 1 < line.length; k++) {
          if (Math.abs(line[k][1] + line[k + 1][1]) < 1e-6) continue;
          this.face3([P([0, 0], d), P(line[k], d), P(line[k + 1], d)], [nx * sign, 0, nz * sign], s,
            [[m, foot], [m + line[k][0] * w, foot + line[k][1] * height],
            [m + line[k + 1][0] * w, foot + line[k + 1][1] * height]]);
        }
      }
      for (let k = 0; k + 1 < line.length; k++) {
        const [p, q] = [line[k], line[k + 1]], ex = (q[0] - p[0]) * w, ey = (q[1] - p[1]) * height, e = Math.hypot(ex, ey) || 1;
        this.face3([P(p, 0), P(q, 0), P(q, thick), P(p, thick)], [-dx * ey / e, ex / e, -dz * ey / e], s,
          [[0, 0], [e, 0], [e, thick], [0, thick]]);
      }
    }
  }

  /** The same round a circle */
  merlonRing(x, z, r, y, options, s, sides = 24) {
    const at = (i) => pt(x + Math.cos(i / sides * Math.PI * 2) * r, z + Math.sin(i / sides * Math.PI * 2) * r);
    for (let i = 0; i < sides; i++) this.merlons(at(i), at(i + 1), y, { ...options, pitch: 100 }, s);
  }

  /**
   * A curved skin through rows of points [[x, y, z] ...], all rows of one length, smooth across it: hulls, hanging mats,
   * sails, bales. at(i, j): its coordinates [u, v] at row i, point j (metres along the rows and across them unless given).
   * The front is the side from which row 0 is at the bottom and the points run to the right; both: the back too.
   */
  skin(rows, s, { at = null, both = false, back = s, closed = false } = {}) {
    const R = rows.length, C = rows[0].length, sub = (a, c) => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
    const us = rows.map((row) => row.reduce((o, p, j) => (o.push(j ? o[j - 1] + Math.hypot(...sub(p, row[j - 1])) : 0), o), []));
    const vs = rows[0].map((_, j) => rows.reduce((o, row, i) => (o.push(i ? o[i - 1] + Math.hypot(...sub(row[j], rows[i - 1][j])) : 0), o), []));
    const normal = (i, j) => {
      const wrap = (q) => (closed ? (q + C - 1) % (C - 1) : Math.min(C - 1, Math.max(0, q)));
      const e = sub(rows[i][wrap(j + 1)], rows[i][wrap(j - 1)]), f = sub(rows[Math.min(R - 1, i + 1)][j], rows[Math.max(0, i - 1)][j]);
      const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...n) || 1;
      return n.map((v) => v / l);
    };
    for (const side of both ? [1, -1] : [1]) {
      const first = this.position.length / 3, casting = this.casting;
      if (side < 0) this.casting = false; // (one side throws the shadow)
      rows.forEach((row, i) => row.forEach((p, j) => {
        const n = normal(i, j).map((v) => v * side);
        this.vertex(side < 0 ? p.map((v, q) => v + n[q] * 0.004) : p, n, side < 0 ? back : s, ...(at ? at(i, j) : [us[i][j], vs[j][i]]));
      }));
      for (let i = 0; i + 1 < R; i++) {
        for (let j = 0; j + 1 < C; j++) {
          const a = first + i * C + j, c = a + 1, d = a + C, e = d + 1;
          if (side > 0) { this.triangle(a, c, e); this.triangle(a, e, d); } else { this.triangle(a, e, c); this.triangle(a, d, e); }
        }
      }
      this.casting = casting;
    }
  }

  /** A round pole, spar or rope along points [[x, y, z] ...]; radius: metres, or (t 0..1 along it) => metres */
  tube(points, radius, sides, s, { caps = true } = {}) { // (caps 'far': only the last end is closed, the first is stuck in a wall)
    const V = (p) => new THREE.Vector3(...p), P = points.map(V), n = P.length, r = typeof radius === 'function' ? radius : () => radius;
    const way = P.map((_, i) => P[Math.min(n - 1, i + 1)].clone().sub(P[Math.max(0, i - 1)]).normalize());
    let side = new THREE.Vector3(0, 1, 0).cross(way[0]);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize();
    let along = 0;
    const rings = P.map((p, i) => {
      if (i) along += p.distanceTo(P[i - 1]);
      side.addScaledVector(way[i], -side.dot(way[i])).normalize();
      const up = way[i].clone().cross(side), first = this.position.length / 3, R = r(i / (n - 1));
      for (let k = 0; k <= sides; k++) {
        const a = k / sides * Math.PI * 2, d = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
        this.vertex([p.x + d.x * R, p.y + d.y * R, p.z + d.z * R], d.toArray(), s, k / sides, along);
      }
      return first;
    });
    for (let i = 0; i + 1 < n; i++) {
      for (let k = 0; k < sides; k++) {
        const a = rings[i] + k, c = rings[i + 1] + k;
        this.triangle(a, a + 1, c + 1);
        this.triangle(a, c + 1, c);
      }
    }
    if (!caps) return;
    for (const [i, sign] of caps === 'far' ? [[n - 1, 1]] : [[0, -1], [n - 1, 1]]) {
      const d = way[i].clone().multiplyScalar(sign), up = way[i].clone().cross(side), R = r(i ? 1 : 0), p = P[i];
      if (R < 0.004) continue;
      // (the last `side` is near enough for the first end too: the cap only has to close it)
      const q = i ? side : new THREE.Vector3(0, 1, 0).cross(way[0]).lengthSq() < 1e-4 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0).cross(way[0]).normalize();
      const w = i ? up : way[0].clone().cross(q);
      this.face3(Array.from({ length: sides }, (_, k) => {
        const a = k / sides * Math.PI * 2;
        return [p.x + (q.x * Math.cos(a) + w.x * Math.sin(a)) * R, p.y + (q.y * Math.cos(a) + w.y * Math.sin(a)) * R, p.z + (q.z * Math.cos(a) + w.z * Math.sin(a)) * R];
      }), d.toArray(), s);
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry(), many = this.position.length / 3 > 65535, n = this.position.length / 3;
    const normal = new Int8Array(n * 4);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) normal[i * 4 + k] = Math.round(this.normal[i * 3 + k] * 127);
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
    g.setAttribute('aTint', new THREE.BufferAttribute(Uint8Array.from(this.tint), 4, true));
    g.setAttribute('aFace', new THREE.Float32BufferAttribute(this.face, 2));
    g.setAttribute('aKind', new THREE.BufferAttribute(Uint8Array.from(this.kind), 4, true));
    g.setIndex(new THREE.BufferAttribute(many ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }

  /** Only what throws shadows */
  shadow() {
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(this.cast, 3));
  }
}

/** The four corners of a stretch of wall `thick` metres thick with a .. b along its outer face, as a collider */
function wallCollider(a, b, thick, minY, maxY) {
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1, nx = (b.z - a.z) / l * thick, nz = (a.x - b.x) / l * thick;
  return outlineCollider([a, b, pt(b.x - nx, b.z - nz), pt(a.x - nx, a.z - nz)], minY, maxY);
}

/** A round collider: an outline with `sides` corners */
function roundCollider(x, z, r, minY, maxY, sides = 12) {
  return outlineCollider(Array.from({ length: sides }, (_, i) => pt(x + Math.cos(i / sides * Math.PI * 2) * r,
    z + Math.sin(i / sides * Math.PI * 2) * r)), minY, maxY);
}

/** The outline, turned round if it runs the wrong way for `prism`, `wall` and `facade` to look outwards */
function ringOf(points) {
  const area = points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + p.x * q.z - q.x * p.z;
  }, 0);
  return area > 0 ? points : [...points].reverse();
}

/** A mesh of what was collected, at its place, throwing and taking shadows; null if there is nothing in it */
function meshOf(masonry, material, name = '') {
  if (!masonry.index.length) return null;
  const mesh = new THREE.Mesh(masonry.geometry(), material);
  mesh.name = name;
  mesh.position.set(masonry.centre.x, 0, masonry.centre.z);
  mesh.castShadow = masonry.cast.length > 0;
  mesh.receiveShadow = true;
  return mesh;
}

export { KIND, Masonry, look, archLine, wallCollider, roundCollider, outlineCollider, ringOf, meshOf, pt, lerp, boxRing, edgesOf };
