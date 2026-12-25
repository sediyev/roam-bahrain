import * as THREE from 'three/webgpu';

// Small flat-shaded solids with painted faces, gathered into one geometry of a few bytes per vertex: the buildings'
// fittings (roof-details.js), merged by chunk of the city or as the shape of an instanced mesh.
//
// Every face carries a colour, a `kind` (0..255) for the material to tell surfaces apart, and `uv` in metres: across
// the face from its middle and down from its top edge.

const NO_UV = [0, 0, 0, 0];
const UV_RANGE = 64; // uv holds -32..32 m across and 0..64 m down, in 1 mm steps (unorm16)
// Colours are stored as their square roots, which keeps the steps of 8 bits fine in the dark tones
const packed = (v) => Math.round(Math.sqrt(Math.max(0, Math.min(1, v))) * 255);

class Solids {
  constructor(room = 256) {
    this.count = 0; // vertices
    this.triangles = 0;
    this.positions = new Float32Array(room * 3);
    this.normals = new Int8Array(room * 4);
    this.paints = new Uint8Array(room * 4);
    this.uvs = new Uint16Array(room * 2);
    this.indices = new Uint32Array(room * 3);
    this.rgbk = [255, 255, 255, 0];
  }

  /** Sets what the next faces are painted with. `color`: a THREE.Color */
  paint(color, kind = 0, shade = 1) {
    this.rgbk = [packed(color.r * shade), packed(color.g * shade), packed(color.b * shade), kind];
    return this;
  }

  vertex(x, y, z, nx, ny, nz, u = 0, v = 0) {
    const i = this.count++, p = i * 3, q = i * 4;
    if (p === this.positions.length) this.grow('positions', 'normals', 'paints', 'uvs');
    const { positions, normals, paints, uvs, rgbk } = this;
    positions[p] = x;
    positions[p + 1] = y;
    positions[p + 2] = z;
    normals[q] = Math.round(nx * 127);
    normals[q + 1] = Math.round(ny * 127);
    normals[q + 2] = Math.round(nz * 127);
    paints[q] = rgbk[0];
    paints[q + 1] = rgbk[1];
    paints[q + 2] = rgbk[2];
    paints[q + 3] = rgbk[3];
    uvs[i * 2] = Math.max(0, Math.min(1, u / UV_RANGE + 0.5)) * 65535;
    uvs[i * 2 + 1] = Math.max(0, Math.min(1, v / UV_RANGE)) * 65535;
    return i;
  }

  triangle(a, b, c) {
    const i = this.triangles++ * 3;
    if (i + 3 > this.indices.length) this.grow('indices');
    this.indices[i] = a;
    this.indices[i + 1] = b;
    this.indices[i + 2] = c;
  }

  grow(...keys) {
    for (const key of keys) {
      const grown = new this[key].constructor(this[key].length * 2);
      grown.set(this[key]);
      this[key] = grown;
    }
  }

  /**
   * A flat face with corners a, b, c, d ([x, y, z]), anticlockwise seen from its front: a and b its lower edge, left
   * and right, if it stands. `uv`: [left, right, top, bottom] in metres.
   */
  quad(a, b, c, d, uv = NO_UV) {
    const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2], vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const i = this.vertex(a[0], a[1], a[2], nx, ny, nz, uv[0], uv[3]);
    this.vertex(b[0], b[1], b[2], nx, ny, nz, uv[1], uv[3]);
    this.vertex(c[0], c[1], c[2], nx, ny, nz, uv[1], uv[2]);
    this.vertex(d[0], d[1], d[2], nx, ny, nz, uv[0], uv[2]);
    this.triangle(i, i + 1, i + 2);
    this.triangle(i, i + 2, i + 3);
  }

  /** An upright face from y0 to y1 over the ground points a and b ({ x, z }), left and right seen from its front */
  upright(a, b, y0, y1) {
    const dx = b.x - a.x, dz = b.z - a.z, length = Math.sqrt(dx * dx + dz * dz) || 1;
    const nx = -dz / length, nz = dx / length, half = length / 2, high = y1 - y0;
    const i = this.vertex(a.x, y0, a.z, nx, 0, nz, -half, high);
    this.vertex(b.x, y0, b.z, nx, 0, nz, half, high);
    this.vertex(b.x, y1, b.z, nx, 0, nz, half, 0);
    this.vertex(a.x, y1, a.z, nx, 0, nz, -half, 0);
    this.triangle(i, i + 1, i + 2);
    this.triangle(i, i + 2, i + 3);
  }

  /** A face at height y looking up, its corners { x, z } anticlockwise seen from above (from +x towards -z) */
  level(a, b, c, d, y) {
    const i = this.vertex(a.x, y, a.z, 0, 1, 0);
    this.vertex(b.x, y, b.z, 0, 1, 0);
    this.vertex(c.x, y, c.z, 0, 1, 0);
    this.vertex(d.x, y, d.z, 0, 1, 0);
    this.triangle(i, i + 1, i + 2);
    this.triangle(i, i + 2, i + 3);
  }

  /** A box on (x, y, z), the middle of its foot, turned by ry like an Object3D; `faces`: any of '+x -x +z -z +y -y' */
  box({ x, y, z, w, h, d, ry = 0 }, faces = '+x -x +z -z +y') {
    const cs = Math.cos(ry), sn = Math.sin(ry);
    const at = (u, v, t) => [x + u * cs + v * sn, y + t, z - u * sn + v * cs];
    const p = w / 2, q = d / 2;
    if (faces.includes('+x')) this.quad(at(p, q, 0), at(p, -q, 0), at(p, -q, h), at(p, q, h), [-q, q, 0, h]);
    if (faces.includes('-x')) this.quad(at(-p, -q, 0), at(-p, q, 0), at(-p, q, h), at(-p, -q, h), [-q, q, 0, h]);
    if (faces.includes('+z')) this.quad(at(-p, q, 0), at(p, q, 0), at(p, q, h), at(-p, q, h), [-p, p, 0, h]);
    if (faces.includes('-z')) this.quad(at(p, -q, 0), at(-p, -q, 0), at(-p, -q, h), at(p, -q, h), [-p, p, 0, h]);
    if (faces.includes('+y')) this.quad(at(-p, q, h), at(p, q, h), at(p, -q, h), at(-p, -q, h));
    if (faces.includes('-y')) this.quad(at(-p, -q, 0), at(p, -q, 0), at(p, q, 0), at(-p, q, 0));
  }

  /**
   * A solid of revolution round (x, z): `profile` is [radius, height] pairs from the bottom up, `sides` its corners,
   * the first at the angle `ry`. `smooth` rounds it, else it is a prism.
   */
  lathe(x, z, profile, sides, ry = 0, smooth = false) {
    const angle = (i) => ry + (i / sides) * Math.PI * 2;
    for (let k = 0; k + 1 < profile.length; k++) {
      const [r0, y0] = profile[k], [r1, y1] = profile[k + 1];
      const slope = (m) => { // outward and up, between the strips below and above corner m of the profile
        const [ra, ya] = profile[Math.max(0, m - 1)], [rb, yb] = profile[Math.min(profile.length - 1, m + 1)];
        const l = Math.hypot(yb - ya, ra - rb) || 1;
        return [(yb - ya) / l, (ra - rb) / l];
      };
      const n0 = slope(k), n1 = slope(k + 1);
      for (let i = 0; i < sides; i++) {
        const p = angle(i), q = angle(i + 1), high = y1 - y0;
        const at = (a, r, y) => [x + Math.cos(a) * r, y, z + Math.sin(a) * r];
        if (!smooth) {
          this.quad(at(q, r0, y0), at(p, r0, y0), at(p, r1, y1), at(q, r1, y1), [0, 0, 0, high]);
          continue;
        }
        const add = (a, r, y, [out, up], v) => this.vertex(...at(a, r, y), Math.cos(a) * out, up, Math.sin(a) * out, 0, v);
        const o = add(q, r0, y0, n0, high);
        add(p, r0, y0, n0, high);
        add(p, r1, y1, n1, 0);
        add(q, r1, y1, n1, 0);
        if (r0) this.triangle(o, o + 1, o + 2);
        if (r1) this.triangle(o, o + 2, o + 3);
      }
    }
  }

  build() {
    const g = new THREE.BufferGeometry(), n = this.count;
    g.setAttribute('position', new THREE.BufferAttribute(this.positions.slice(0, n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.normals.slice(0, n * 4), 4, true));
    g.setAttribute('paint', new THREE.BufferAttribute(this.paints.slice(0, n * 4), 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uvs.slice(0, n * 2), 2, true));
    const indices = this.indices.subarray(0, this.triangles * 3);
    g.setIndex(new THREE.BufferAttribute(n <= 65535 ? new Uint16Array(indices) : indices.slice(), 1));
    // From the corners of its box: near enough, and quicker than measuring every vertex
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n * 3; i++) {
      const v = this.positions[i], k = i % 3;
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
    g.boundingBox = new THREE.Box3(new THREE.Vector3(...lo), new THREE.Vector3(...hi));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    return g;
  }
}

export { Solids, UV_RANGE, packed };
