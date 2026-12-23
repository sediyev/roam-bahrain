import * as THREE from 'three/webgpu';
import { offsetOutline } from './polygon.js';

// The tools the models of Marassi Al Bahrain are drawn with (js/marassi-buildings.js, js/marassi-beach.js): flat faces
// collected into one geometry with the attributes of js/marassi-materials.js.

// The models are built around this point, so that the graphics card reckons with small numbers 10 km from the origin
const CENTRE = { x: 7000, z: -7700 };

const _c = new THREE.Color();
/** A surface: colour, kind (SURFACE), the kind's extra value and how much floodlight it gets at night (0 .. 1) */
function look(hex, kind = 0, extra = 0, flood = 0) {
  _c.setHex(hex);
  return { tint: [_c.r, _c.g, _c.b, flood].map((v) => Math.round(v * 255)), kind, extra };
}

/** Flat lists x, z, x, z ... -> [{ x, z }] */
function points(flat) {
  const out = [];
  for (let i = 0; i < flat.length; i += 2) out.push({ x: flat[i], z: flat[i + 1] });
  return out;
}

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

class Faces {
  constructor(centre = CENTRE) {
    this.centre = centre;
    this.position = [];
    this.normal = [];
    this.tint = [];
    this.face = [];
    this.index = [];
    this.cast = []; // corners of the triangles that throw shadows
    this.casting = true;
  }

  /**
   * A convex face with its corners [x, y, z] in order round it, looking along `n`. `at`: the coordinates [across, up] of
   * each corner; `extra`: the kind's extra value at each, else that of the surface.
   */
  add(corners, n, { tint, kind, extra }, at = null, extras = null) {
    const [a, b, c] = corners, base = this.position.length / 3;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const along = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2];
    const { position, index, cast } = this, [nx, ny, nz] = n, [r, g, blue, flood] = tint;
    for (let i = 0; i < corners.length; i++) {
      const p = corners[i];
      position.push(p[0] - this.centre.x, p[1], p[2] - this.centre.z);
      this.normal.push(nx, ny, nz);
      this.tint.push(r, g, blue, flood);
      this.face.push(at ? at[i][0] : 0.5, at ? at[i][1] : 0.5, kind, extras ? extras[i] : extra);
    }
    for (let i = 2; i < corners.length; i++) {
      const j = base + (along < 0 ? i : i - 1), k = base + (along < 0 ? i - 1 : i);
      index.push(base, j, k);
      if (!this.casting) continue;
      for (const v of [base * 3, j * 3, k * 3]) cast.push(position[v], position[v + 1], position[v + 2]);
    }
  }

  /**
   * An upright face over the line a .. b, looking to the outside of a ring that runs that way, or to its inside (back).
   * y0, y1: heights, or pairs of them where the ends differ; at: [across at a, at b, up at y0, at y1]
   */
  wall(a, b, y0, y1, surface, { at = null, out = 0, back = false, extras = null } = {}) {
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 0.02) return;
    let nx = (b.z - a.z) / l, nz = (a.x - b.x) / l;
    const [a0, b0] = Array.isArray(y0) ? y0 : [y0, y0], [a1, b1] = Array.isArray(y1) ? y1 : [y1, y1];
    const ox = nx * out, oz = nz * out;
    if (back) { nx = -nx; nz = -nz; }
    this.add([[a.x + ox, a0, a.z + oz], [b.x + ox, b0, b.z + oz], [b.x + ox, b1, b.z + oz], [a.x + ox, a1, a.z + oz]], [nx, 0, nz],
      surface, at && [[at[0], at[2]], [at[1], at[2]], [at[1], at[3]], [at[0], at[3]]], extras);
  }

  /** The flat area inside a ring at height y, seen from above or below; its coordinates are metres along `turn` */
  flat(ring, y, surface, { turn = 0, below = false } = {}) {
    const cs = Math.cos(turn), sn = Math.sin(turn);
    const triangles = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p.x, p.z)), []);
    for (const tri of triangles) {
      const corners = tri.map((i) => [ring[i].x, y, ring[i].z]);
      this.add(corners, [0, below ? -1 : 1, 0], surface, corners.map(([x, , z]) => {
        const px = x - CENTRE.x + 1000, pz = z - CENTRE.z + 1000;
        return [px * cs + pz * sn, pz * cs - px * sn];
      }));
    }
  }

  /** The strip between two rings of as many corners, at one height: a slab's or a parapet's top */
  strip(outer, inner, y, surface, below = false) {
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length, along = { x: outer[j].x - outer[i].x, z: outer[j].z - outer[i].z };
      if (along.x * (inner[j].x - inner[i].x) + along.z * (inner[j].z - inner[i].z) <= 0) continue; // a short edge, crossed over
      this.add([[outer[i].x, y, outer[i].z], [outer[j].x, y, outer[j].z], [inner[j].x, y, inner[j].z], [inner[i].x, y, inner[i].z]],
        [0, below ? -1 : 1, 0], surface);
    }
  }

  /** A box turned by `turn` (its long side u along (cos, sin)), half sizes hu, hv; `at`: metres as coordinates */
  box(x, z, turn, hu, hv, y0, y1, surface, { top = surface, bottom = false, at = false } = {}) {
    const ring = boxRing(x, z, turn, hu, hv);
    for (const { a, b, length } of edgesOf(ring)) {
      this.wall(a, b, y0, y1, surface, { at: at && [0, length * at, 0, 1] });
    }
    const corners = ring.map((p) => [p.x, y1, p.z]);
    if (top) this.add(corners, [0, 1, 0], top, [[0, 0], [hu * 2, 0], [hu * 2, hv * 2], [0, hv * 2]]);
    if (bottom) this.add(corners.map(([px, , pz]) => [px, y0, pz]), [0, -1, 0], surface);
  }

  /** A whole outline drawn up between two heights with its roof */
  prism(ring, y0, y1, surface, roof = surface, turn = 0) {
    for (const { a, b } of edgesOf(ring)) this.wall(a, b, y0, y1, surface);
    this.flat(ring, y1, roof, { turn });
  }

  geometry() {
    const g = new THREE.BufferGeometry(), many = this.position.length / 3 > 65535;
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('aTint', new THREE.BufferAttribute(Uint8Array.from(this.tint), 4, true));
    g.setAttribute('aFace', new THREE.Float32BufferAttribute(this.face, 4));
    g.setIndex(new THREE.BufferAttribute(many ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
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

/** The ring `d` metres farther in */
const inset = (ring, d) => offsetOutline(ring, -d);

export { CENTRE, Faces, look, points, edgesOf, boxRing, outlineCollider, inset };
