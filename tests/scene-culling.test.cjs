const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

// As much of three.js as the culling touches: objects stay where their geometry is (identity transforms), and cameras look
// along -z from where they stand
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
  fromBufferAttribute(a, i) { [this.x, this.y, this.z] = a.array.subarray(i * 3, i * 3 + 3); return this; }
  applyMatrix4() { return this; }
}
class Matrix4 {
  constructor(elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) { this.elements = elements; }
  multiplyMatrices({ elements: a }, { elements: b }) {
    this.elements = b.map((_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[(i % 4) + 4 * k] * b[(i - i % 4) + k], 0));
    return this;
  }
  getMaxScaleOnAxis() { return 1; }
}
class Sphere {
  constructor(center, radius) { Object.assign(this, { center, radius }); }
  clone() { return new Sphere(this.center, this.radius); }
  applyMatrix4() { return this; }
}
class Object3D {
  constructor() {
    Object.assign(this, { children: [], parent: null, visible: true, castShadow: false, frustumCulled: true, userData: {}, matrixWorld: new Matrix4() });
    this.layers = { mask: 1, set(n) { this.mask = 1 << n; }, enable(n) { this.mask |= 1 << n; } };
  }
  add(o) { o.parent?.remove(o); o.parent = this; this.children.push(o); }
  remove(o) { this.children.splice(this.children.indexOf(o), 1); o.parent = null; }
  traverse(f) { f(this); for (const c of [...this.children]) c.traverse(f); }
  getObjectByName(name) { let found; this.traverse((o) => { if (o.name === name) found ??= o; }); return found; }
  updateMatrixWorld() {}
  onBeforeRender() {}
  onAfterRender() {}
}
class BufferAttribute {
  constructor(array, itemSize) { Object.assign(this, { array: new Float32Array(array), itemSize, count: array.length / itemSize, usage: 1 }); }
}
class BufferGeometry {
  constructor() { Object.assign(this, { attributes: {}, index: null, boundingSphere: null, drawRange: { start: 0, count: Infinity } }); }
  setAttribute(name, a) { this.attributes[name] = a; }
  computeBoundingSphere() {
    const { array } = this.attributes.position, side = [0, 1, 2].map((k) => array.filter((_, i) => i % 3 === k));
    const [lo, hi] = [Math.min, Math.max].map((f) => side.map((v) => f(...v)));
    const middle = lo.map((v, k) => (v + hi[k]) / 2);
    this.boundingSphere = new Sphere(new Vector3(...middle), Math.hypot(...hi.map((v, k) => v - middle[k])));
  }
}
class Mesh extends Object3D {
  constructor(geometry, material) { super(); Object.assign(this, { geometry, material, isMesh: true }); }
}
class Material { constructor() { Object.assign(this, { side: 0, shadowSide: null, uuid: String(Material.n = (Material.n || 0) + 1) }); } }
const THREE = {
  Vector3, Matrix4, Mesh, BufferGeometry, Group: Object3D, InstancedMesh: class {}, DynamicDrawUsage: 2,
  Float32BufferAttribute: BufferAttribute, MeshBasicNodeMaterial: Material
};
const load = (raisedSphere = (sphere) => sphere) => loadModule(readFileSync(join(__dirname, '../js/scene-culling.js'), 'utf8'), {
  imports: { 'three/webgpu': THREE, './terrain.js': { raisedSphere } }
});

const look = (C, view) => C.updateSceneCulling(view.position, view);

function camera(x, y, z, { ortho = false } = {}) {
  // 90 degrees wide and high, or a box of 200 m
  const projectionMatrix = new Matrix4(ortho ? [0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, -0.001, 0, 0, 0, 0, 1] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -1, 0]);
  const cam = new Object3D();
  return Object.assign(cam, { projectionMatrix, position: new Vector3(x, y, z), matrixWorldInverse: new Matrix4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1]) });
}
const material = new Material();
// Many small triangles round a place
function lump(x, z, { cast = false, distance, triangles = 4 } = {}) {
  const at = Array.from({ length: triangles }, (_, i) => [x - 2, i % 3, z, x + 2, 0, z, x, 4, z + 2]).flat();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(at, 3));
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = cast;
  if (distance) mesh.userData.cullDistance = distance;
  if (cast) mesh.userData.shadowStandIn = cast === 'standIn';
  return mesh;
}
function city() {
  const C = load(), scene = new Object3D(), root = new Object3D(), lamps = new Object3D(), cars = new Object3D(), cascades = [camera(0, 0, 0, { ortho: true }), camera(0, 0, 0, { ortho: true })];
  root.name = 'City';
  const m = {
    ahead: lump(0, -50), behind: lump(0, 50), far: lump(0, -900, { distance: 300 }), house: lump(0, -80, { cast: 'standIn' }),
    otherHouse: lump(900, -80, { cast: 'standIn' }), car: lump(5, -20, { cast: true })
  };
  for (const o of [m.ahead, m.behind, m.far, m.house, m.otherHouse]) root.add(o);
  cars.add(m.car);
  for (const o of [root, cars, lamps]) scene.add(o);
  C.setupSceneCulling(scene, [root], { getViewportCount: () => 2, getCamera: (i) => cascades[i] });
  const shown = (o) => { for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; };
  return { C, scene, m, cascades, lamps, shown, proxies: scene.getObjectByName('ShadowProxies') };
}

test('everything is drawn in the warm-up frame, then only what the camera sees', () => {
  const { C, scene, m, shown, proxies, cascades } = city(), view = camera(0, 2, 0);
  scene.onBeforeRender(null, scene, view);
  assert.ok(Object.values(m).every(shown) && shown(proxies));
  look(C, view);
  scene.onBeforeRender(null, scene, view);
  assert.ok(shown(m.ahead) && shown(m.house));
  assert.ok(!shown(m.behind), 'behind the camera');
  assert.ok(!shown(m.far), 'beyond its distance');
  assert.ok(!shown(proxies), 'stand-ins are for the shadows only');
  look(C, camera(0, 2, -700));
  assert.ok(shown(m.far) && !shown(m.ahead));
  assert.ok(cascades.every((c) => c.layers.mask === 1 << C.SHADOW_PROXY_LAYER));
});

test('on a hill things are looked for where they are drawn', () => {
  const up = (sphere) => ({ center: { x: sphere.center.x, y: sphere.center.y + 100, z: sphere.center.z }, radius: sphere.radius });
  for (const [raise, seen] of [[up, true], [(sphere) => sphere, false]]) {
    const C = load(raise), scene = new Object3D(), root = new Object3D(), house = lump(0, -50);
    root.name = 'City';
    root.add(house);
    scene.add(root);
    C.setupSceneCulling(scene, [root], { getViewportCount: () => 1, getCamera: () => camera(0, 0, 0, { ortho: true }) });
    const view = camera(0, 102, 0); // (its place in the flat world is y 2, but this is what it sees: js/terrain.js)
    C.updateSceneCulling({ x: 0, y: 2, z: 0 }, view);
    assert.equal(house.visible, seen);
  }
});

test('a shadow pass sees what casts and nothing else, and leaves the view as it was', () => {
  const { C, scene, m, lamps, shown, proxies, cascades } = city(), view = camera(0, 2, 0);
  look(C, view);
  scene.onBeforeRender(null, scene, view);
  scene.onBeforeRender(null, scene, cascades[1]);
  assert.ok(shown(proxies) && shown(m.car));
  assert.ok(m.car.layers.mask & cascades[1].layers.mask, 'the shadow camera sees the car');
  assert.ok(!shown(m.ahead) && !shown(lamps));
  assert.deepEqual(proxies.children.map((o) => o.visible), [true, false], 'the stand-in within the cascade, not the one 900 m aside');
  scene.onAfterRender(null, scene, cascades[1]);
  assert.ok(shown(m.ahead) && !shown(m.behind) && !shown(proxies) && shown(lamps));
});

test('what builders show and hide themselves stays as they left it, through shadow passes too', () => {
  const C = load(), scene = new Object3D(), root = new Object3D(), district = new Object3D(), cascade = camera(0, 0, 0, { ortho: true });
  const fronts = lump(0, -50), other = lump(0, -60);
  fronts.userData.ownVisibility = true;
  root.name = 'City';
  for (const o of [fronts, other]) root.add(o);
  for (const o of [root, district]) scene.add(o);
  C.setupSceneCulling(scene, [root], { getViewportCount: () => 1, getCamera: () => cascade });
  const view = camera(0, 2, 0);
  for (const visible of [true, false, true]) {
    fronts.visible = district.visible = visible;
    look(C, view);
    scene.onBeforeRender(null, scene, view);
    assert.deepEqual([fronts.visible, district.visible, other.visible], [visible, visible, true]);
    for (let pass = 0; pass < 2; pass++) {
      scene.onBeforeRender(null, scene, cascade);
      assert.ok(!fronts.parent.visible && !district.visible);
      scene.onAfterRender(null, scene, cascade);
    }
    assert.deepEqual([fronts.visible, fronts.parent.visible, district.visible], [visible, true, visible]);
  }
});

test('the reach of props shrinks with the level, what is drawn at any distance stays', () => {
  const { C, m } = city(), view = camera(0, 2, -620);
  look(C, view);
  assert.ok(m.far.visible, '280 m away');
  C.setCullingReach({ props: 0.5 });
  look(C, view);
  assert.ok(!m.far.visible);
  look(C, camera(0, 2, 5000));
  assert.ok(m.ahead.visible);
  C.setCullingReach({});
  look(C, view);
  assert.ok(m.far.visible);
});

test('uploaded vertices leave JavaScript, instances and what changes stay', () => {
  const C = load(), root = new Object3D(), mesh = lump(0, 0), created = [];
  const instances = Object.assign(new BufferAttribute([1, 2, 3], 3), { isInstancedBufferAttribute: true });
  const moving = Object.assign(new BufferAttribute([1, 2, 3], 3), { usage: THREE.DynamicDrawUsage });
  mesh.geometry.setAttribute('offset', instances);
  mesh.geometry.setAttribute('moving', moving);
  mesh.geometry.index = Object.assign(new BufferAttribute([0, 1, 2], 1), { array: new Uint16Array([0, 1, 2]) });
  root.add(mesh);
  const backend = { createAttribute: (a) => created.push(a.array.length), createIndexAttribute: (a) => created.push(a.array.length), updateTexture() {} };
  const { add, flush } = C.releaseUploads({ backend }), { position } = mesh.geometry.attributes;
  add([root]);
  flush();
  assert.equal(position.array.length, 36, 'not before the GPU has it');
  for (const a of [position, instances, moving]) backend.createAttribute(a);
  backend.createIndexAttribute(mesh.geometry.index);
  assert.equal(position.array.length, 36, 'nor while the frame still needs it');
  flush();
  assert.deepEqual([position.array.length, position.count, position.array.constructor], [0, 12, Float32Array]);
  assert.ok(mesh.geometry.index.array instanceof Uint16Array && mesh.geometry.index.array.length === 0);
  assert.ok(instances.array.length === 3 && moving.array.length === 3);
  const canvas = { width: 2048, height: 1024 }, texture = { isCanvasTexture: true, image: canvas };
  backend.updateTexture(texture);
  flush();
  assert.deepEqual([canvas.width, texture.image.width, texture.image.height], [1, 2048, 1024]);
  // the meshes of the next area, too, once they are told about
  const later = new Object3D(), another = lump(500, 0);
  later.add(another);
  for (const told of [false, true]) {
    if (told) add([later]);
    backend.createAttribute(another.geometry.attributes.position);
    flush();
    assert.equal(another.geometry.attributes.position.array.length, told ? 0 : 36);
  }
});
