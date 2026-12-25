import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { offsetOutline, polygonArea, splitByGrid } from './polygon.js';

// Static geometry merged into one mesh per material, so that a whole set of parts costs one draw call per material in
// every pass

/**
 * Collects static parts per material. Each part's geometry is copied (non-indexed) and transformed by its matrix,
 * keeping position & normal (and uv with keepUV). The merged mesh casts / receives shadows if any of its parts does,
 * or if build() is told so for all of them.
 */
function createPartCollector({ keepUV = false } = {}) {
  const buckets = new Map();
  const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const add = (material, geometry, matrix = null, castShadow = false, receiveShadow = false) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && !(keepUV && key === 'uv')) g.deleteAttribute(key);
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    if (matrix) g.applyMatrix4(matrix);
    let b = buckets.get(material);
    if (!b) buckets.set(material, (b = { geometries: [], castShadow: false, receiveShadow: false }));
    b.geometries.push(g);
    b.castShadow ||= castShadow;
    b.receiveShadow ||= receiveShadow;
  };
  const matrixOf = (x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0) =>
    m.compose(p.set(x, y, z), q.setFromEuler(e.set(rx, ry, rz)), s.set(sx, sy, sz)).clone();
  return {
    add,
    matrixOf,
    // Box with its base centre at (x, y, z)
    box(material, x, y, z, w, h, d, ry = 0) {
      add(material, unitBox, matrixOf(x, y, z, w, h, d, 0, ry, 0));
    },
    build(parent, { castShadow = false, receiveShadow = false } = {}) {
      for (const [material, b] of buckets) {
        const merged = b.geometries.length === 1 ? b.geometries[0] : mergeGeometries(b.geometries, false);
        if (!merged) continue;
        const mesh = new THREE.Mesh(merged, material);
        mesh.castShadow = castShadow || b.castShadow;
        mesh.receiveShadow = receiveShadow || b.receiveShadow;
        parent.add(mesh);
      }
    }
  };
}

/**
 * Merges the static meshes in rootGroup (not instanced, with position, normal & uv) that share a material into one mesh
 * per material, except for excludeMaterials and materials only one mesh uses.
 */
function batchStaticGroupMeshes(rootGroup, excludeMaterials = null) {
  rootGroup.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(rootGroup.matrixWorld).invert();
  const buckets = new Map();
  rootGroup.traverse((obj) => {
    if (!obj.isMesh || obj.isInstancedMesh || !obj.geometry || !obj.material) return;
    if (excludeMaterials && excludeMaterials.has(obj.material)) return;
    const attrs = obj.geometry.attributes;
    if (!attrs.position || !attrs.normal || !attrs.uv) return;
    if (!buckets.has(obj.material)) buckets.set(obj.material, []);
    buckets.get(obj.material).push(obj);
  });
  const parts = createPartCollector({ keepUV: true });
  for (const [material, meshes] of buckets) {
    if (meshes.length < 2) continue;
    for (const mesh of meshes) {
      parts.add(material, mesh.geometry, new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld), mesh.castShadow, mesh.receiveShadow);
      if (mesh.parent) mesh.parent.remove(mesh);
    }
  }
  parts.build(rootGroup);
}

/** A geometry from flat position, normal & (if any) uv and index arrays */
function geometryFromArrays(pos, nor, uv = null, index = null) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (index) g.setIndex(pos.length / 3 <= 65535 ? new THREE.Uint16BufferAttribute(index, 1) : new THREE.Uint32BufferAttribute(index, 1));
  return g;
}

/**
 * Collects the surfaces of the ground, any size, into one mesh per material and square chunk of `chunk` metres: flat
 * polygons, cut along a grid of `cell` metres (a whole divisor of `chunk`), and profiles swept along outlines (kerbs,
 * quays). The meshes of a chunk share one bounding sphere, so the renderer takes them as equally far away and draws them
 * in the order of `materials`: with what lies on top first, nothing hidden below it is shaded.
 */
function createSurfaceChunks(materials, { chunk = 512, cell = 128 } = {}) {
  const chunks = new Map(); // 'ix,iz' -> Map(material -> { pos, nor, uv, index })
  const bufferAt = (material, x, z, withUV) => {
    const key = `${Math.floor(x / chunk)},${Math.floor(z / chunk)}`;
    let buffers = chunks.get(key);
    if (!buffers) chunks.set(key, (buffers = new Map()));
    let b = buffers.get(material);
    if (!b) buffers.set(material, (b = { pos: [], nor: [], uv: withUV ? [] : null, index: [] }));
    return b;
  };

  /**
   * Polygon { outer, holes } of { x, z } points at height y, facing up, or `down`. `material` may be a function that
   * picks it from the centre of a triangle; `uv` is [u, v] for the whole polygon, or a function of its points.
   */
  function flat(material, { outer, holes = [] }, y, { uv = null, down = false } = {}) {
    const pts = [outer, ...holes].flat();
    const contour = (ring) => ring.map((p) => new THREE.Vector2(p.x, p.z));
    const placed = new Map(); // buffer -> each point's vertex in it, shared by the triangles around the point
    for (const face of THREE.ShapeUtils.triangulateShape(contour(outer), holes.map(contour))) {
      const area = polygonArea(face.map((i) => pts[i]));
      if (area === 0) continue;
      const corners = area > 0 === down ? face : [face[0], face[2], face[1]];
      const triangle = corners.map((i) => pts[i]);
      splitByGrid(triangle, cell, (piece) => {
        let x = 0, z = 0;
        for (const p of piece) { x += p.x / piece.length; z += p.z / piece.length; }
        const b = bufferAt(typeof material === 'function' ? material(x, z) : material, x, z, !!uv);
        const add = (p) => {
          b.pos.push(p.x, y, p.z);
          b.nor.push(0, down ? -1 : 1, 0);
          if (uv) b.uv.push(...(typeof uv === 'function' ? uv(p) : uv));
          return b.pos.length / 3 - 1;
        };
        let vertices;
        if (piece === triangle) {
          let shared = placed.get(b);
          if (!shared) placed.set(b, (shared = new Map()));
          vertices = corners.map((i) => {
            if (!shared.has(i)) shared.set(i, add(pts[i]));
            return shared.get(i);
          });
        } else vertices = piece.map(add);
        for (let k = 2; k < vertices.length; k++) b.index.push(vertices[0], vertices[k - 1], vertices[k]);
      });
    }
  }

  /**
   * Sweeps a profile along the outline pts (see offsetOutline for its outside): [metres outward, height] from the outer
   * foot over the top to the inner one, with sharp edges. `skip(i)` leaves out the stretch from point i to the next one,
   * `cap` is a convex outline in the same coordinates and order that closes the ends of an open line.
   */
  function sweep(material, pts, closed, profile, { skip = null, cap = null } = {}) {
    const lines = profile.map(([d]) => (d ? offsetOutline(pts, d, closed) : pts));
    const n = pts.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      if (skip?.(i)) continue;
      const j = (i + 1) % n;
      const a = pts[i], c = pts[j];
      const l = Math.hypot(c.x - a.x, c.z - a.z);
      if (l < 1e-6) continue;
      const outX = (c.z - a.z) / l, outZ = (a.x - c.x) / l;
      const b = bufferAt(material, (a.x + c.x) / 2, (a.z + c.z) / 2, false);
      for (let k = 0; k + 1 < profile.length; k++) {
        const [d0, y0] = profile[k], [d1, y1] = profile[k + 1];
        const w = Math.hypot(d1 - d0, y1 - y0);
        const out = (y1 - y0) / w, up = (d0 - d1) / w;
        const v = b.pos.length / 3;
        for (const [p, y] of [[lines[k][i], y0], [lines[k + 1][i], y1], [lines[k + 1][j], y1], [lines[k][j], y0]]) {
          b.pos.push(p.x, y, p.z);
          b.nor.push(outX * out, up, outZ * out);
        }
        // at a sharp corner the moved line may run backwards, underneath its neighbours
        const forward = (line) => (line[j].x - line[i].x) * (c.x - a.x) + (line[j].z - line[i].z) * (c.z - a.z) > 0;
        if (forward(lines[k + 1])) b.index.push(v, v + 1, v + 2);
        if (forward(lines[k])) b.index.push(v, v + 2, v + 3);
      }
    }
    if (closed || !cap) return;
    for (const end of [0, n - 1]) {
      const a = pts[end], c = pts[end ? end - 1 : 1];
      const l = Math.hypot(c.x - a.x, c.z - a.z) || 1;
      const nx = (a.x - c.x) / l, nz = (a.z - c.z) / l; // off the end
      const b = bufferAt(material, a.x, a.z, false);
      const v = b.pos.length / 3;
      const s = end ? 1 : -1; // the outside is to the line's right, so seen from the two ends it changes sides
      for (const [d, y] of cap) {
        b.pos.push(a.x + nz * d * s, y, a.z - nx * d * s);
        b.nor.push(nx, 0, nz);
      }
      for (let k = 2; k < cap.length; k++) b.index.push(v, ...(end ? [v + k - 1, v + k] : [v + k, v + k - 1]));
    }
  }

  /** The convex pieces of a polygon as above, cut along a grid of `size` metres: for what is not flat (js/flyovers.js) */
  function split({ outer, holes = [] }, size, emit) {
    const pts = [outer, ...holes].flat(), contour = (ring) => ring.map((p) => new THREE.Vector2(p.x, p.z));
    for (const face of THREE.ShapeUtils.triangulateShape(contour(outer), holes.map(contour))) splitByGrid(face.map((i) => pts[i]), size, emit);
  }

  /** Adds ready triangles without uv to the chunk of (x, z): flat x, y, z positions and normals, and their corners' `index` */
  function add(material, x, z, positions, normals, index) {
    const b = bufferAt(material, x, z, false), first = b.pos.length / 3;
    b.pos.push(...positions);
    b.nor.push(...normals);
    for (const i of index) b.index.push(first + i);
  }

  /** Adds the meshes to `parent`, all receiving shadows, in slices (js/slices.js) */
  function* build(parent, name) {
    const first = new Map(); // material -> its first mesh, which compiles their shared pipeline
    for (const buffers of chunks.values()) {
      const box = new THREE.Box3();
      const meshes = materials.filter((m) => buffers.has(m)).map((material) => {
        const b = buffers.get(material);
        const mesh = new THREE.Mesh(geometryFromArrays(b.pos, b.nor, b.uv, b.index), material);
        mesh.geometry.computeBoundingBox();
        box.union(mesh.geometry.boundingBox);
        mesh.name = name;
        mesh.receiveShadow = true;
        if (first.has(material)) mesh.userData.sharesPipelineWith = first.get(material);
        else first.set(material, mesh);
        return mesh;
      });
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      for (const mesh of meshes) {
        mesh.geometry.boundingSphere = sphere;
        parent.add(mesh);
      }
      yield;
    }
    chunks.clear();
  }

  return { flat, sweep, split, add, build };
}

export { createPartCollector, batchStaticGroupMeshes, geometryFromArrays, createSurfaceChunks };
