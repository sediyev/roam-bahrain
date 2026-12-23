import * as THREE from 'three/webgpu';

// Spatial culling for the static geometry. Much of the zone's street furniture is built as a handful of instanced
// meshes spanning all of it (bounding spheres ~6 km across), which three.js can never cull: every frame the GPU would
// transform every lamp post and signal three times (the view and both sun shadow cascades). This module, run once after
// the city is built (main.js):
// 1. Splits the instanced meshes of small props into spatial chunks, each culled by the view frustum and hidden beyond
//    the distance where its props shrink below a pixel or two (updateSceneCulling, every frame).
// 2. Gives the big static shadow casters (buildings, street furniture) position-only stand-ins cut into cells, on
//    a layer only the shadow cascade cameras render (they cull the cells outside the ~300 m the cascades cover); the
//    originals stop casting. The stand-ins share one material per face side, so a cell costs one draw.
// 3. Splits the remaining large batches into cells for view-frustum culling, keeping their full draw distance.
// Plain meshes come in chunks from their builders and are never split here. Those with a userData.cullDistance (m) are
// hidden beyond it like the props: the country's buildings and roads (country.js), whose land is drawn at any distance.
// 4. Spares the renderer most of the walk through these thousands of objects, which it makes three times a frame (it took
//    a fifth of the frame's script): what is static and casts nothing is tested here against the view's frustum, by
//    spheres laid out beforehand, and left out of the shadow passes as a whole, like the stand-ins of the view's.
//    Everything that casts is on SHADOW_PROXY_LAYER too, the only one the shadow cameras see. A mesh that its builder shows
//    and hides itself (userData.ownVisibility), like the near and far fronts of the landmarks, is left to it.
// 5. The ground and the buildings of a full-detail zone (userData.zone) give way to its low-detail stand-in from country.js
//    once the camera is so far from it that the haze leaves a sixth of them.

const SHADOW_PROXY_LAYER = 3;
// Distance at which an instance of typical size s (m) is culled: about s / d * 1100 px tall on a 1300 px viewport
const CULL_PER_METRE = 1100;
const CULL_MIN = 300; // never closer: the shadow cascades reach ~300 m at street level
const CULL_MAX = 2000; // beyond this the props are kept at any distance
const PROXY_CELL = 250; // the far cascade spans ~400 m at street level, the near one ~80 m: they see a few cells each
const ZONE_AWAY = 4500; // m from a zone's border; the zones lie farther apart
const STATIC_CELL = 1000;
const SKYLINE_FROM = 800; // merged meshes drawn further than this are part of the skyline
const LAND_DISTANCE = 4000; // ...or than this, of the country around (country.js)

const _m = new THREE.Matrix4();
const _wm = new THREE.Matrix4();
const _size = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();

const triangleCount = (geo) => (geo.index ? geo.index.count : geo.attributes.position.count) / 3;

// Typical size of an instance: sqrt(middle x largest of its extents), so thin poles count by their length and flat
// decals by their area. The 90th percentile, so the larger instances of a mesh set its cull distance.
function instanceSize(mesh) {
  const geo = mesh.geometry;
  if (!geo.boundingBox) geo.computeBoundingBox();
  geo.boundingBox.getSize(_size);
  const e = mesh.instanceMatrix.array;
  const n = mesh.count;
  const step = Math.max(1, Math.floor(n / 1024));
  const sizes = [];
  for (let i = 0; i < n; i += step) {
    const o = i * 16;
    const d = [
      Math.hypot(e[o], e[o + 1], e[o + 2]) * _size.x,
      Math.hypot(e[o + 4], e[o + 5], e[o + 6]) * _size.y,
      Math.hypot(e[o + 8], e[o + 9], e[o + 10]) * _size.z
    ].sort((p, q) => p - q);
    sizes.push(Math.sqrt(d[1] * d[2]));
  }
  sizes.sort((p, q) => p - q);
  return sizes[Math.floor(sizes.length * 0.9)] || 0;
}

function isStaticMesh(o) {
  return o.isMesh && !o.isSkinnedMesh && o.visible && o.frustumCulled !== false && !o.morphTargetInfluences;
}

function copyObjectState(dst, src) {
  dst.name = src.name;
  dst.castShadow = src.castShadow;
  dst.receiveShadow = src.receiveShadow;
  dst.renderOrder = src.renderOrder;
  dst.layers.mask = src.layers.mask;
  dst.visible = src.visible;
  dst.userData = { ...src.userData };
  dst.position.copy(src.position);
  dst.quaternion.copy(src.quaternion);
  dst.scale.copy(src.scale);
  dst.matrixAutoUpdate = src.matrixAutoUpdate;
  dst.matrix.copy(src.matrix);
  if (Object.prototype.hasOwnProperty.call(src, 'onBeforeRender')) dst.onBeforeRender = src.onBeforeRender;
  if (Object.prototype.hasOwnProperty.call(src, 'onAfterRender')) dst.onAfterRender = src.onAfterRender;
}

// One InstancedMesh per `cell` x `cell` m square of the instances' positions, sharing the source's vertex data and
// material (so the same shader pipeline) with its per-instance data split up
function chunkInstancedMesh(mesh, cell) {
  const n = mesh.count;
  const src = mesh.instanceMatrix.array;
  const cells = new Map();
  for (let i = 0; i < n; i++) {
    const key = Math.floor(src[i * 16 + 12] / cell) + ',' + Math.floor(src[i * 16 + 14] / cell);
    let ids = cells.get(key);
    if (!ids) cells.set(key, (ids = []));
    ids.push(i);
  }
  const geo0 = mesh.geometry;
  if (!geo0.boundingSphere) geo0.computeBoundingSphere();
  if (!geo0.boundingBox) geo0.computeBoundingBox();
  const attrs = Object.entries(geo0.attributes);
  const chunks = [];
  for (const ids of cells.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setIndex(geo0.index);
    for (const [name, a] of attrs) {
      if (!a.isInstancedBufferAttribute) {
        geo.setAttribute(name, a);
        continue;
      }
      const s = a.itemSize;
      const arr = new a.array.constructor(ids.length * s);
      ids.forEach((id, j) => arr.set(a.array.subarray(id * s, id * s + s), j * s));
      geo.setAttribute(name, new THREE.InstancedBufferAttribute(arr, s, a.normalized, a.meshPerAttribute));
    }
    for (const g of geo0.groups) geo.addGroup(g.start, g.count, g.materialIndex);
    geo.setDrawRange(geo0.drawRange.start, geo0.drawRange.count);
    geo.boundingSphere = geo0.boundingSphere;
    geo.boundingBox = geo0.boundingBox;

    const chunk = new THREE.InstancedMesh(geo, mesh.material, ids.length);
    ids.forEach((id, j) => chunk.instanceMatrix.array.set(src.subarray(id * 16, id * 16 + 16), j * 16));
    if (mesh.instanceColor) {
      const c = mesh.instanceColor.array;
      const arr = new Float32Array(ids.length * 3);
      ids.forEach((id, j) => arr.set(c.subarray(id * 3, id * 3 + 3), j * 3));
      chunk.instanceColor = new THREE.InstancedBufferAttribute(arr, 3);
    }
    copyObjectState(chunk, mesh);
    chunk.computeBoundingSphere();
    chunks.push(chunk);
  }
  return chunks;
}

// A caster can stand in as bare positions only if its material neither moves its vertices nor cuts holes in it
function proxyableMaterial(mat) {
  return !!mat && !Array.isArray(mat) && !mat.transparent && !(mat.alphaTest > 0) && !mat.alphaMap &&
    !mat.positionNode && !mat.castShadowPositionNode && !mat.castShadowNode && !mat.alphaTestNode &&
    !mat.maskNode && !mat.maskShadowNode && !mat.depthNode && !mat.displacementMap;
}

function replaceWithChunks(mesh, cell) {
  const parent = mesh.parent;
  const chunks = chunkInstancedMesh(mesh, cell);
  parent.remove(mesh);
  chunks.forEach((chunk, k) => {
    parent.add(chunk);
    // Shader precompile: every chunk shares the first chunk's pipeline (main.js).
    if (k > 0) chunk.userData.sharesPipelineWith = chunks[0];
    chunk.updateMatrixWorld(true);
  });
  return chunks;
}

/**
 * Sets up the culling of the static city under `roots` (Object3Ds). `shadow` is the SunLightShadow whose cascade
 * cameras render the shadow stand-ins (none are made without it). Per-frame culling runs in updateSceneCulling().
 */
function setupSceneCulling(scene, roots, shadow = null) {
  scene.updateMatrixWorld(true);
  const culled = [];

  // 1. Small props & pre-chunked decals: chunked & distance culled
  const chunkable = [];
  const largeMeshes = [];
  const pushCulled = (mesh, sphere, cullDist) => {
    const maxDist = cullDist + sphere.radius;
    culled.push({
      mesh,
      x: sphere.center.x,
      y: sphere.center.y,
      z: sphere.center.z,
      r: sphere.radius,
      d: cullDist,
      maxDistSq: maxDist * maxDist
    });
  };
  for (const root of roots) {
    root.traverse((o) => {
      if (!isStaticMesh(o)) return;
      if (!o.isInstancedMesh) {
        if (o.userData.cullDistance > 0) {
          if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
          const sphere = o.geometry.boundingSphere.clone().applyMatrix4(o.matrixWorld);
          pushCulled(o, sphere, o.userData.cullDistance);
        }
        return;
      }
      if (o.count < 32 || o.count !== o.instanceMatrix.count) return;
      if (o.count * triangleCount(o.geometry) < 8000) return;
      if (!o.boundingSphere) o.computeBoundingSphere();
      if (o.boundingSphere.radius < 800) return;
      chunkable.push(o);
    });
  }
  for (const mesh of chunkable) {
    // unlit (glowing) props, like signal lenses & lamp bulbs, read from much further away at night; a mesh may also
    // set its own (userData.cullDistance)
    const glow = mesh.material.isMeshBasicNodeMaterial || mesh.material.type === 'MeshBasicNodeMaterial' ? 3 : 1;
    const cullDist = mesh.userData.cullDistance ?? Math.max(CULL_MIN, instanceSize(mesh) * CULL_PER_METRE * glow);
    if (cullDist > CULL_MAX) {
      largeMeshes.push(mesh);
      continue;
    }
    const cell = Math.min(600, Math.max(250, cullDist * 0.5));
    for (const chunk of replaceWithChunks(mesh, cell)) {
      const sphere = chunk.boundingSphere.clone().applyMatrix4(chunk.matrixWorld);
      pushCulled(chunk, sphere, cullDist);
    }
  }

  // 2. Shadow stand-ins for the big static casters
  const cams = [];
  if (shadow && typeof shadow.getCamera === 'function') {
    const count = typeof shadow.getViewportCount === 'function' ? shadow.getViewportCount() : 2;
    for (let i = 0; i < count; i++) {
      const cam = shadow.getCamera(i);
      if (cam && cam.layers) cams.push(cam);
    }
  }
  if (cams.length) {
    const instancedBySig = new Map(); // geometry signature + face side -> { geometry, material, cells: Map(key -> [matrices]) }
    const triCells = new Map(); // face side -> Map(key -> number[] world positions)
    const proxyMaterials = new Map();
    const proxyMaterial = (side) => {
      let m = proxyMaterials.get(side);
      if (!m) {
        m = new THREE.MeshBasicNodeMaterial({ side: side.side, color: 0x000000 });
        m.shadowSide = side.shadowSide;
        m.name = 'ShadowProxy';
        proxyMaterials.set(side, m);
      }
      return m;
    };
    const sideKeys = new Map();
    const sideOf = (mat) => {
      const k = mat.side + ',' + mat.shadowSide;
      let s = sideKeys.get(k);
      if (!s) sideKeys.set(k, (s = { side: mat.side, shadowSide: mat.shadowSide }));
      return s;
    };
    const cellKey = (x, z) => Math.floor(x / PROXY_CELL) + ',' + Math.floor(z / PROXY_CELL);

    const sources = [];
    for (const root of roots) {
      root.traverse((o) => {
        if (!o.castShadow || !isStaticMesh(o) || !proxyableMaterial(o.material)) return;
        if (o.isInstancedMesh && o.count !== o.instanceMatrix.count) return;
        // Opt-ins (userData.shadowStandIn: true, or a coarser BufferGeometry to cast with): pre-chunked casters
        // (building-footprints.js) are big together, but each chunk falls under the size limits; and thin props
        // (street-details.js) cast the same shadow with far fewer triangles
        if (o.userData.shadowStandIn) {
          sources.push(o);
          return;
        }
        const tris = triangleCount(o.geometry) * (o.isInstancedMesh ? o.count : 1);
        if (tris < 8000) return;
        let radius;
        if (o.isInstancedMesh) {
          if (!o.boundingSphere) o.computeBoundingSphere();
          radius = o.boundingSphere.radius;
        } else {
          if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
          radius = o.geometry.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis();
        }
        if (radius > 350) sources.push(o);
      });
    }

    for (const o of sources) {
      const side = sideOf(o.material);
      const geo = o.userData.shadowStandIn?.isBufferGeometry ? o.userData.shadowStandIn : o.geometry;
      if (o.isInstancedMesh) {
        const pos = geo.attributes.position;
        if (!geo.boundingBox) geo.computeBoundingBox();
        const bb = geo.boundingBox;
        const sig = [pos.count, geo.index ? geo.index.count : -1, bb.min.toArray().map((v) => v.toFixed(3)), bb.max.toArray().map((v) => v.toFixed(3)), side.side, side.shadowSide].join('|');
        let entry = instancedBySig.get(sig);
        if (!entry) {
          const g = new THREE.BufferGeometry();
          g.setIndex(geo.index);
          g.setAttribute('position', pos);
          entry = { geometry: g, material: proxyMaterial(side), cells: new Map() };
          instancedBySig.set(sig, entry);
        }
        const e = o.instanceMatrix.array;
        for (let i = 0; i < o.count; i++) {
          _wm.multiplyMatrices(o.matrixWorld, _m.fromArray(e, i * 16));
          const key = cellKey(_wm.elements[12], _wm.elements[14]);
          let list = entry.cells.get(key);
          if (!list) entry.cells.set(key, (list = []));
          list.push(..._wm.elements);
        }
      } else {
        let bySide = triCells.get(side);
        if (!bySide) triCells.set(side, (bySide = new Map()));
        const pos = geo.attributes.position;
        const idx = geo.index;
        const start = geo.drawRange.start;
        const end = Math.min(idx ? idx.count : pos.count, start + geo.drawRange.count);
        for (let t = start; t + 2 < end; t += 3) {
          const i0 = idx ? idx.getX(t) : t;
          const i1 = idx ? idx.getX(t + 1) : t + 1;
          const i2 = idx ? idx.getX(t + 2) : t + 2;
          _a.fromBufferAttribute(pos, i0).applyMatrix4(o.matrixWorld);
          _b.fromBufferAttribute(pos, i1).applyMatrix4(o.matrixWorld);
          _c.fromBufferAttribute(pos, i2).applyMatrix4(o.matrixWorld);
          const key = cellKey((_a.x + _b.x + _c.x) / 3, (_a.z + _b.z + _c.z) / 3);
          let list = bySide.get(key);
          if (!list) bySide.set(key, (list = []));
          list.push(_a.x, _a.y, _a.z, _b.x, _b.y, _b.z, _c.x, _c.y, _c.z);
        }
      }
      o.castShadow = false;
    }

    const proxies = new THREE.Group();
    proxies.name = 'ShadowProxies';
    scene.add(proxies);
    const firstProxy = new Map(); // material + kind -> the stand-in that compiles their shared pipeline
    const addProxy = (mesh) => {
      mesh.name = 'ShadowProxy';
      mesh.layers.set(SHADOW_PROXY_LAYER);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      mesh.userData.shadowProxy = true;
      const kind = mesh.material.uuid + (mesh.isInstancedMesh ? ':i' : ':m');
      if (firstProxy.has(kind)) mesh.userData.sharesPipelineWith = firstProxy.get(kind);
      else firstProxy.set(kind, mesh);
      proxies.add(mesh);
    };
    for (const entry of instancedBySig.values()) {
      for (const list of entry.cells.values()) {
        const n = list.length / 16;
        const mesh = new THREE.InstancedMesh(entry.geometry, entry.material, n);
        mesh.instanceMatrix.array.set(list);
        mesh.computeBoundingSphere();
        addProxy(mesh);
      }
    }
    for (const [side, bySide] of triCells) {
      for (const list of bySide.values()) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(list, 3));
        g.computeBoundingSphere();
        addProxy(new THREE.Mesh(g, proxyMaterial(side)));
      }
    }
  }

  // Preserve the shadow stand-ins above before splitting their visible geometry.
  // These large objects stay visible at any distance and need no per-frame distance checks.
  for (const mesh of largeMeshes) {
    if (!mesh.castShadow) replaceWithChunks(mesh, STATIC_CELL);
  }

  Object.assign(state, { culled, still: [], all: culled, zones: new Map(), running: false });
  if (cams.length) separateCasters(scene, roots, cams);
  const zoneOf = new Map();
  for (const root of roots) root.traverse((o) => {
    if (!o.userData.zone) return;
    if (!state.zones.has(o.userData.zone)) state.zones.set(o.userData.zone, { away: false, detail: [], standIns: [] });
    const zone = state.zones.get(o.userData.zone), standIn = o.name === 'ZoneFromAfar';
    zone[standIn ? 'standIns' : 'detail'].push(o);
    if (!standIn) zoneOf.set(o, zone);
  });
  for (const c of state.all) c.zone = zoneOf.get(c.mesh);
}

// culled, still: what updateSceneCulling() hides and shows, by distance only or by the view too ({ mesh, x, y, z, r: its
// sphere, maxDistSq, d, zone: the one it is a detail of }); zones: zone -> { away, detail: [its meshes], standIns: [the
// groups drawn instead] }; running: past the warm-up frame, which draws everything
const state = { culled: [], still: [], all: [], zones: new Map(), running: false };

// Step 4 above: under each root, what is static and casts nothing goes into a group of its own, hidden while the shadow
// maps are drawn
function separateCasters(scene, roots, cams) {
  const casts = (o) => {
    let found = false;
    o.traverse((child) => { found ||= child.castShadow; });
    return found;
  };
  scene.traverse((o) => { if (o.castShadow) o.layers.enable(SHADOW_PROXY_LAYER); });
  for (const cam of cams) cam.layers.set(SHADOW_PROXY_LAYER);

  const distances = new Map(state.culled.map((c) => [c.mesh, c])), shadowless = [];
  for (const root of roots) {
    const group = new THREE.Group();
    group.name = `${root.name}Shadowless`;
    for (const o of root.children.filter((child) => isStaticMesh(child) && !casts(child))) {
      group.add(o);
      if (o.userData.ownVisibility) continue;
      let entry = distances.get(o);
      if (!entry) {
        const bounded = o.isInstancedMesh ? o : o.geometry;
        if (!bounded.boundingSphere) bounded.computeBoundingSphere();
        const { center: { x, y, z }, radius } = bounded.boundingSphere.clone().applyMatrix4(o.matrixWorld);
        entry = { mesh: o, x, y, z, r: radius, maxDistSq: Infinity };
      }
      state.still.push(entry);
    }
    if (!group.children.length) continue;
    root.add(group);
    group.updateMatrixWorld(true);
    shadowless.push(group);
  }
  const still = new Set(state.still);
  state.culled = state.culled.filter((c) => !still.has(c));
  state.all = [...state.culled, ...state.still];

  const proxies = scene.getObjectByName('ShadowProxies');
  const standIns = proxies.children.map((mesh) => {
    const { center: { x, y, z }, radius } = mesh.isInstancedMesh ? mesh.boundingSphere : mesh.geometry.boundingSphere;
    return { mesh, x, y, z, r: radius };
  });
  shadowless.push(...scene.children.filter((o) => o !== proxies && o.visible && !casts(o)));
  let hidden = null; // those of them that a shadow pass has hidden: what was hidden before it stays so
  const show = (forShadows) => {
    if (!state.running) return;
    proxies.visible = forShadows;
    if (forShadows && !hidden) {
      hidden = shadowless.filter((o) => o.visible);
      for (const o of hidden) o.visible = false;
    } else if (!forShadows && hidden) {
      for (const o of hidden) o.visible = true;
      hidden = null;
    }
  };
  // (a shadow pass begins while the view's is under way, whose list of objects is complete by then)
  scene.onBeforeRender = (_renderer, _scene, camera) => {
    const forShadows = cams.includes(camera);
    show(forShadows);
    if (!forShadows || !state.running) return;
    const inView = viewTest(camera);
    for (const s of standIns) s.mesh.visible = inView(s);
  };
  scene.onAfterRender = (_renderer, _scene, camera) => { if (cams.includes(camera)) show(false); };
}

/**
 * Draws the props and the country's buildings and roads only up to a share of their distances (quality.js). What is made
 * to be seen from afar, like the parapets and minarets on the roofs and the lines on the roads, gives up less.
 */
function setCullingReach({ props = 1, land = 1 }) {
  for (const c of state.all) {
    if (!c.d) continue; // drawn at any distance
    const share = c.d > LAND_DISTANCE ? land : c.d > SKYLINE_FROM && !c.mesh.isInstancedMesh ? Math.sqrt(props) : props;
    c.maxDistSq = (c.d * share + c.r) ** 2;
  }
}

/**
 * Lets go of the vertex data and indices of the static meshes under `roots` in JavaScript once the GPU has them: nothing
 * reads them again (whoever needs geometry later, like the colliders, keeps its own), and a lost GPU device means a new
 * page. Instances keep theirs: they get rewritten or go to the shaders in ways of their own. The large canvases that signs
 * were lettered on go the same way. Returns the function to call after a frame, when what it uploaded can go.
 */
function releaseUploads(renderer, roots) {
  const { backend } = renderer, done = [], lettered = [], releasable = new WeakSet();
  const holder = (attribute) => (attribute.isInterleavedBufferAttribute ? attribute.data : attribute);
  for (const root of roots) {
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      for (const attribute of [o.geometry.index, ...Object.values(o.geometry.attributes)]) {
        if (attribute && !attribute.isInstancedBufferAttribute && attribute.usage !== THREE.DynamicDrawUsage) releasable.add(holder(attribute));
      }
    });
  }
  for (const method of ['createAttribute', 'createIndexAttribute']) {
    const create = backend[method].bind(backend);
    backend[method] = (attribute) => {
      create(attribute);
      const held = holder(attribute);
      if (releasable.delete(held)) done.push(held);
    };
  }
  const updateTexture = backend.updateTexture.bind(backend);
  backend.updateTexture = (texture, options) => {
    updateTexture(texture, options);
    if (texture.isCanvasTexture && texture.image.width * texture.image.height > 1e6) lettered.push(texture);
  };
  return () => {
    // (an empty array of the same kind: the renderer still asks for the type of the numbers)
    for (const held of done) held.array = new held.array.constructor(0);
    for (const texture of lettered) {
      const canvas = texture.image, { width, height } = canvas;
      texture.image = { width, height };
      canvas.width = canvas.height = 1; // gives its pixels back at once
    }
    done.length = lettered.length = 0;
  };
}

// Whether a sphere { x, y, z, r } reaches between the four sides of a camera's view
function viewTest(camera) {
  const e = _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
  // The planes left, right, below and above, as rows of the matrix: w + x, w - x, w + y, w - y
  const plane = (row, sign) => {
    const a = e[3] + sign * e[row], b = e[7] + sign * e[4 + row], c = e[11] + sign * e[8 + row], l = Math.hypot(a, b, c);
    return [a / l, b / l, c / l, (e[15] + sign * e[12 + row]) / l];
  };
  const [p0, p1, p2, p3] = [plane(0, 1), plane(0, -1), plane(1, 1), plane(1, -1)];
  const within = (p, s) => p[0] * s.x + p[1] * s.y + p[2] * s.z + p[3] >= -s.r;
  return (s) => within(p0, s) && within(p1, s) && within(p2, s) && within(p3, s);
}

// Per frame (after the warm-up frame, which must see everything): hide the chunks beyond their cull distance and, of
// those that cast no shadows, the ones out of `camera`'s view (its near and far plane aside)
function updateSceneCulling({ x, y, z }, camera) {
  state.running = true;
  for (const [{ minX, maxX, minZ, maxZ }, zone] of state.zones) {
    const away = Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ)) > ZONE_AWAY;
    if (away === zone.away) continue;
    zone.away = away;
    for (const o of zone.detail) o.visible = !away;
    for (const o of zone.standIns) o.visible = away;
  }
  for (const c of state.culled) {
    const dx = c.x - x;
    const dy = c.y - y;
    const dz = c.z - z;
    c.mesh.visible = !c.zone?.away && dx * dx + dy * dy + dz * dz < c.maxDistSq;
  }
  if (!camera) return;
  camera.updateMatrixWorld();
  const inView = viewTest(camera);
  for (const s of state.still) {
    const dx = s.x - x;
    const dy = s.y - y;
    const dz = s.z - z;
    s.mesh.visible = !s.zone?.away && dx * dx + dy * dy + dz * dz < s.maxDistSq && inView(s);
  }
}

export { setupSceneCulling, updateSceneCulling, setCullingReach, releaseUploads, SHADOW_PROXY_LAYER };
