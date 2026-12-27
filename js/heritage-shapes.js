import * as THREE from 'three/webgpu';
import { boxRing, edgesOf, outlineCollider } from './marassi-shapes.js';

// The tools the historic and religious landmarks are drawn with (js/landmarks-fateh.js, -fort.js, -riffa.js,
// -muharraq.js): walls with real arches cut into them, thick walls along a line, battlements, domes and round towers,
// collected into one geometry with the attributes of js/heritage-materials.js.
//
// Rings run so that their area is positive (js/polygon.js): the outside is on the left of who walks along them.

// How a face is drawn; `extra` means something else for each
const KIND = {
  plaster: 0, // lime render, gypsum; extra: how weathered
  stone: 1, // courses of cut stone, in metres along and up; extra: how worn
  dome: 2, // a smooth shell with ribs: ribs round it, metres up; extra: how deep the ribs show
  wood: 3, // planks: boards across, metres up
  window: 4, // a latticed window: lattice eyes across and up; extra: how bright inside at night
  fret: 5, // carved gypsum: pattern repeats across and up; extra: how open
  paving: 6, // slabs, in metres
  earth: 7, // trodden ground with grit, in metres; extra: 1 on paths
  lamp: 8, // shines at night, as bright as extra says
  plant: 9 // lawn and hedges
};

const _c = new THREE.Color();
/** A surface: colour, KIND, its extra value (0 .. 1), how much floodlight it gets at night and how much light by day */
function look(hex, kind = 0, { extra = 0, flood = 0, shade = 1 } = {}) {
  _c.setHex(hex);
  return { tint: [_c.r, _c.g, _c.b].map((v) => Math.round(v * 255)), flood, kind, extra: Math.round(extra * 255),
    shade: Math.round(shade * 255) };
}

const lerp = (a, b, t) => a + (b - a) * t;
const pt = (x, z) => ({ x, z });
/** The outline of an arched opening, up one side and down the other, from its middle at u = 0: [[u, y] ...] */
function archLine(w, sill, spring, rise, kind = 'round', steps = 8) {
  const line = [[-w / 2, sill], [-w / 2, spring]];
  if (rise > 0) {
    for (let i = 1; i < steps; i++) {
      const t = i / steps, a = Math.PI * t;
      // Pointed: two arcs that meet in the middle; round: half an ellipse; keel: curved below, straight up to the point
      let y = kind === 'pointed' ? Math.pow(Math.sin(Math.min(t, 1 - t) * Math.PI), 0.78) : Math.sin(a);
      if (kind === 'keel') y = 1 - 0.62 * Math.abs(Math.cos(a)) - 0.38 * Math.cos(a) ** 6;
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
    this.beam = () => 1; // how much of the floodlight reaches a point [x, y, z]
  }

  get triangles() { return this.index.length / 3; }

  vertex([x, y, z], [nx, ny, nz], s, u = 0, v = 0) {
    this.position.push(x - this.centre.x, y, z - this.centre.z);
    this.normal.push(nx, ny, nz);
    this.tint.push(...s.tint, Math.round(255 * Math.min(1, s.flood && s.flood * this.beam([x, y, z]))));
    this.face.push(u, v);
    this.kind.push(s.kind, s.extra, s.shade, 0);
    return this.position.length / 3 - 1;
  }

  triangle(a, b, c) {
    const p = this.position;
    this.index.push(a, b, c);
    if (this.casting) for (const i of [a, b, c]) this.cast.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  }

  /** A convex face, its corners in order round it, looking along n (of any length); at: its coordinates at each corner */
  face3(corners, n, s, at = null) {
    const size = Math.hypot(...n);
    if (Math.abs(size - 1) > 1e-6) n = n.map((v) => v / size); // it is packed into bytes, which a longer one overflows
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
   * 'pointed' | 'keel', steps, depth, fill: surface at the back of the recess (none: open), sides: surface of the reveal,
   * eyes: lattice eyes across the fill }. Openings that reach down to y0 have no sill.
   */
  facade(a, b, y0, y1, openings, s, { out = 0, back = false } = {}) {
    const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
    let nx = dz, nz = -dx;
    const ox = a.x + nx * out, oz = a.z + nz * out;
    if (back) { nx = -nx; nz = -nz; }
    const P = (u, y, d = 0) => [ox + dx * u - nx * d, y, oz + dz * u - nz * d], n = [nx, 0, nz];
    const lines = openings.map((o) => archLine(o.w, o.sill ?? y0, o.spring, o.rise ?? 0, o.kind,
      o.steps).map(([u, y]) => [u + o.at, y]));
    // Openings that stand on the ground notch the outline, the others are holes in it
    const grounded = lines.filter((line) => line[0][1] <= y0 + 1e-6).sort((p, q) => p[0][0] - q[0][0]);
    const outline = [[0, y0], ...grounded.flat(), [l, y0], [l, y1], [0, y1]];
    const holes = lines.filter((line) => !grounded.includes(line));
    const v2 = (line) => line.map(([u, y]) => new THREE.Vector2(u, y)), all = [...outline, ...holes.flat()];
    this.sheet(all.map((p) => P(...p)), THREE.ShapeUtils.triangulateShape(v2(outline), holes.map(v2)), n, s, all);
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
        line.map(([u, y]) => [(u - o.at + o.w / 2) * eyes, (y - sill) * eyes]));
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

  /** What throws shadows, as a stand-in for js/scene-culling.js */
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

/**
 * Puts a landmark into the scene: `parts` { name: Masonry }. 'body' is always drawn, 'near' within `detail` metres of the
 * landmark. Returns { group, update }
 */
function assemble(name, centre, parts, material, { detail = 450, far = 6000 } = {}) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(centre.x, centre.y || 0, centre.z);
  const box = new THREE.Box3(), near = [];
  for (const [kind, masonry] of Object.entries(parts)) {
    if (!masonry.index.length) continue;
    const mesh = new THREE.Mesh(masonry.geometry(), material);
    mesh.name = `${name}_${kind}`;
    mesh.receiveShadow = true;
    if (masonry.cast.length) {
      mesh.castShadow = true;
      mesh.userData.shadowStandIn = masonry.shadow(); // (scene-culling.js)
    }
    if (kind.startsWith('near')) {
      mesh.userData.ownVisibility = true;
      near.push(mesh);
    } else box.union(mesh.geometry.boundingBox);
    group.add(mesh);
  }
  const eye = new THREE.Vector3();
  return {
    group,
    update(_elapsed, camera) {
      const away = box.distanceToPoint(eye.copy(camera.position).sub(group.position));
      group.visible = away < far;
      for (const mesh of near) mesh.visible = away < detail;
    }
  };
}

/** Lifts a landmark that was built on flat ground at height 0 by y metres, with its colliders */
function raise(landmark, y) {
  for (const group of landmark.groups || [landmark.group]) group.position.y += y;
  for (const c of landmark.colliders) {
    c.minY += y;
    c.maxY += y;
  }
  return landmark;
}

export { KIND, Masonry, look, archLine, wallCollider, roundCollider, assemble, raise, pt, lerp, boxRing, edgesOf,
  outlineCollider };
