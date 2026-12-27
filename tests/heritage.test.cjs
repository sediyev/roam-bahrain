const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

// Just enough of three.js to build the landmarks: walls and colliders are real, areas are filled with one triangle fan
const node = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : node), apply: () => node, set: () => true });
const tsl = new Proxy({}, { get: (_, name) => (name === 'Fn' ? () => Object.assign(() => node, { setLayout: () => () => node }) : node) });
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { return Object.assign(this, { x, y, z }); }
  copy({ x, y, z }) { return this.set(x, y, z); }
  sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z); }
}
class Box3 {
  constructor() { this.min = new Vector3(Infinity, Infinity, Infinity); this.max = new Vector3(-Infinity, -Infinity, -Infinity); }
  add(p) { for (const k of ['x', 'y', 'z']) { this.min[k] = Math.min(this.min[k], p[k]); this.max[k] = Math.max(this.max[k], p[k]); } return this; }
  union(b) { return this.add(b.min).add(b.max); }
  distanceToPoint(p) { return Math.hypot(...['x', 'y', 'z'].map((k) => Math.max(this.min[k] - p[k], 0, p[k] - this.max[k]))); }
}
class Attribute {
  constructor(array, itemSize) { this.array = Array.isArray(array) ? Float32Array.from(array) : array; this.itemSize = itemSize; }
  get count() { return this.array.length / this.itemSize; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; return this; }
  setIndex(index) { this.index = index; }
  computeBoundingSphere() {}
  computeBoundingBox() {
    const { array } = this.attributes.position;
    this.boundingBox = new Box3();
    for (let i = 0; i < array.length; i += 3) this.boundingBox.add({ x: array[i], y: array[i + 1], z: array[i + 2] });
  }
}
class Group {
  constructor() { Object.assign(this, { children: [], position: new Vector3(), visible: true }); }
  add(...list) { this.children.push(...list); }
}
const THREE = {
  Vector2: class { constructor(x, y) { this.x = x; this.y = y; } }, Vector3, Box3, BufferGeometry: Geometry, Group, Float32BufferAttribute: Attribute, BufferAttribute: Attribute,
  Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material, userData: {}, visible: true }); } },
  Color: class { setHex(hex) { [this.r, this.g, this.b] = [16, 8, 0].map((s) => ((hex >> s) & 255) / 255); return this; } },
  MeshStandardNodeMaterial: class {},
  ShapeUtils: { triangulateShape: (ring) => ring.slice(2).map((_, i) => [0, i + 1, i + 2]) }
};
const loaded = { 'three/webgpu': THREE, 'three/tsl': tsl, './tsl-materials.js': new Proxy({}, { get: () => node, has: () => true }),
  './photo-surface.js': { photoSurface: () => null, photoNormal: () => node } };
for (const name of ['random', 'polygon', 'building-collision', 'marassi-shapes', 'heritage-shapes', 'heritage-materials', 'fort-material', 'fort-map', 'fateh-material', 'landmarks-fateh', 'landmarks-fort', 'landmarks-riffa', 'landmarks-muharraq']) {
  loaded[`./${name}.js`] = loadModule(readFileSync(join(__dirname, `../js/${name}.js`), 'utf8'), { imports: loaded, filename: name });
}
const { FORT, FLOOR, ringOf, hillAt, fortHeight } = loaded['./fort-map.js'];
const { polygonArea, pointInPolygon } = loaded['./polygon.js'];
const { polygonContact } = loaded['./building-collision.js'];
const { fatehPoint, fatehHeight } = loaded['./landmarks-fateh.js'];
const { finish } = loadModule(readFileSync(join(__dirname, '../js/slices.js'), 'utf8'), { globals: { performance }, filename: 'slices' });
const scene = { children: [], add(o) { this.children.push(o); } };
const built = {
  fateh: finish(loaded['./landmarks-fateh.js'].buildFateh(scene)), fort: finish(loaded['./landmarks-fort.js'].buildFort(scene)),
  riffa: loaded['./landmarks-riffa.js'].buildRiffa(scene), muharraq: loaded['./landmarks-muharraq.js'].buildMuharraq(scene)
};

const colliders = (x, z, y, list) => list.filter((c) => y < c.maxY && y + 1.9 > c.minY && x > c.minX - 0.5 && x < c.maxX + 0.5 && z > c.minZ - 0.5 && z < c.maxZ + 0.5);

/**
 * Walks straight from point to point as js/controllers.js moves the player: pushed out of the colliders and standing on
 * the ground. Returns how far it stayed from the last point, the steepest climb and the heights passed.
 */
function walk(list, points, ground = () => 0.22) {
  const step = 0.12;
  let [x, z] = points[0], y = ground(x, z), climb = 0;
  const heights = [y];
  for (const [tx, tz] of points.slice(1)) {
    for (let k = 0; k < 4000 && Math.hypot(tx - x, tz - z) > step * 2; k++) {
      const d = Math.hypot(tx - x, tz - z), from = [x, z];
      [x, z] = push(list, x + (tx - x) / d * step, z + (tz - z) / d * step, y);
      const h = ground(x, z);
      climb = Math.max(climb, Math.abs(h - y));
      y = h;
      if (Math.hypot(x - from[0], z - from[1]) < 0.01) return { left: Math.hypot(tx - x, tz - z), at: [x, z], climb, heights };
    }
    heights.push(y);
  }
  const [tx, tz] = points[points.length - 1];
  return { left: Math.hypot(tx - x, tz - z), at: [x, z], climb, heights };
}
const body = { car: false, radius: 0.48 }, contact = {};
function push(list, x, z, y) {
  for (const c of colliders(x, z, y, list)) {
    if (polygonContact(c.polygon, x, z, body, contact)) { x += contact.nx * contact.depth; z += contact.nz * contact.depth; }
  }
  return [x, z];
}

// In the mosque's own frame: metres from the qibla wall, and across
const mosque = (...points) => points.map(([u, v]) => Object.values(fatehPoint(u, v)));
const mosqueGround = (x, z) => fatehHeight(x, z) ?? 0.22;

test('the outlines of the fort run with their outside on the left', () => {
  for (const ring of [FORT.outline, FORT.inner, FORT.terrace, FORT.moat, FORT.pit, FORT.site, ...FORT.ramps.map((r) => r.ring), ...FORT.platforms.map((p) => p.ring), ...FORT.towers.map((t) => t.ring)]) {
    assert.ok(polygonArea(ringOf(ring)) > 0);
  }
  assert.equal(FORT.outlineTops.length, FORT.outline.length / 2);
  assert.equal(FORT.innerTops.length, FORT.inner.length / 2);
  assert.equal(FORT.hill.heights.length, FORT.hill.cols * FORT.hill.rows);
});

test('the hill rises out of the flat ground and the fort has its floors', () => {
  const site = ringOf(FORT.site);
  for (const { x, z } of site) assert.ok(hillAt(x, z) < 0.6, `the edge of the grounds at ${x}, ${z}`);
  assert.equal(fortHeight(0, 0), null, 'the rest of the country is not its business');
  assert.ok(Math.max(...FORT.hill.heights) / 10 > 9 && Math.max(...FORT.hill.heights) / 10 < 12);
  assert.equal(fortHeight(-5545, 60), FLOOR.yard);
  assert.equal(fortHeight(-5530, 0), FLOOR.moat);
  // Nothing jumps on the open hill, which cars and bicycles may use
  const open = (x, z) => pointInPolygon(site, x, z) && !pointInPolygon(ringOf(FORT.moat), x, z) && !pointInPolygon(ringOf(FORT.pit), x, z);
  for (let x = -5750; x < -5180; x += 7) {
    for (let z = -80; z < 295; z += 7) {
      if (open(x, z) && open(x + 1, z)) assert.ok(Math.abs(fortHeight(x + 1, z) - fortHeight(x, z)) < 0.75, `${x}, ${z}`);
    }
  }
});

test('one can walk over the bridge, through the gate and up into the main court', () => {
  const r = walk(built.fort.colliders, [[-5430.1, 101], [-5453, 91], [-5461.6, 83], [-5461.9, 75], [-5462.4, 66.2], [-5465.2, 62], [-5470, 60.3], [-5473.6, 51.9],
    [-5484.3, 51.8], [-5491.3, 56.3], [-5495.1, 57.1], [-5511.8, 55.4]], fortHeight);
  assert.ok(r.left < 0.5, `stuck at ${r.at}`);
  assert.ok(r.climb < 0.2);
  assert.equal(r.heights.at(-1), FLOOR.yard);
});

test('one can walk all round the walls, over the three bastions, and down again', () => {
  const r = walk(built.fort.colliders, [[-5484.3, 51.8], [-5491.3, 56.3], [-5494.3, 62.4], [-5501.1, 66.2], [-5503.1, 73.8], [-5500.7, 76.8], [-5514.1, 88.9],
    [-5540.5, 111.6], [-5551.3, 117.6], [-5571.3, 124.3], [-5565.2, 124.4], [-5550, 128.3], [-5571.3, 124.3], [-5604, 122.6], [-5616.6, 123.1], [-5620.8, 123.9],
    [-5629.1, 124.6], [-5626.5, 113.4], [-5621.7, 98.8], [-5619.7, 79], [-5611.2, 39.4], [-5611, 31.8], [-5611.5, 18.1], [-5601.6, 19.7], [-5587.1, 19],
    [-5562.6, 14.6], [-5555, 12.1], [-5544.3, 14], [-5524.5, 12.2], [-5516.9, 13.5], [-5501.8, 19.7], [-5497.3, 21.2], [-5503.7, 34.1], [-5504.7, 46.3],
    [-5496.4, 49.4], [-5484.3, 51.8]], fortHeight);
  assert.ok(r.left < 0.5, `stuck at ${r.at}`);
  assert.ok(r.climb < 0.2);
  for (const { y } of FORT.platforms) assert.ok(r.heights.includes(y), `the bastion at ${y} m`);
});

test('the door on the eastern walk and the arches along the eastern wall are open, the walls beside them are not', () => {
  const { from, to, at, depth } = FORT.door, l = Math.hypot(to[0] - from[0], to[1] - from[1]), dx = (to[0] - from[0]) / l, dz = (to[1] - from[1]) / l;
  const door = (u, d) => [from[0] + dx * u - dz * d, from[1] + dz * u + dx * d];
  const through = (u) => walk(built.fort.colliders, [door(u, 1.5), door(u, -depth - 1.5)], fortHeight).left;
  assert.ok(through(at) < 0.5);
  assert.ok(through(at - 2) > 0.5);
  const { x, arches } = FORT.passage, [north, south] = [arches[0] - 2.5, arches.at(-1) + 2.5];
  // (the passage grows wider towards the south)
  const middle = (z) => { const [a, b] = ringOf(FORT.inner).slice(15, 17); return (x + a.x + (b.x - a.x) * (z - a.z) / (b.z - a.z) - 1.2) / 2; };
  assert.ok(walk(built.fort.colliders, [south, ...arches.toReversed(), north].map((z) => [middle(z), z]), fortHeight).left < 0.5);
  assert.ok(walk(built.fort.colliders, [[x + 0.6, south], [x + 0.6, north]], fortHeight).left > 0.5);
});

test('nobody falls off the walls, into the moat or up a wall, wherever they wander', () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const starts = [[-5484.4, 51.8], [-5545, 60], [-5550.2, 128.3], [-5628.9, 124.6], [-5611.4, 18.3], [-5570, 14.5], [-5461.9, 80], [-5480, 200], [-5520, 100]]
    .map((at) => [at, built.fort, fortHeight]).concat(mosque([92.8, 0], [75, 0], [61.4, 20], [54, 36], [54, -36], [106, 6]).map((at) => [at, built.fateh, mosqueGround]));
  for (const [[sx, sz], { colliders: list }, height] of starts) {
    for (let w = 0; w < 6; w++) {
      let x = sx, z = sz, y = height(x, z), a = random() * 7;
      for (let k = 0; k < 2000; k++) {
        if (random() < 0.02) a = random() * 7;
        [x, z] = push(list, x + Math.cos(a) * 0.13, z + Math.sin(a) * 0.13, y);
        const h = height(x, z);
        if (h === null) break; // wandered off the hill
        assert.ok(Math.abs(h - y) < 0.4, `from ${y} to ${h} at ${x.toFixed(1)}, ${z.toFixed(1)}`);
        y = h;
      }
    }
  }
});

test('the mosque is entered over its steps from every side, and its domes and arches bar nobody below', () => {
  const inside = [[92.8, 0], [100, 60], [54, 36]];
  assert.deepEqual(inside.map(([u, v]) => fatehHeight(...mosque([u, v])[0])), [1.12, null, 1.12]);
  for (const s of [1, -1]) {
    // Up into the porch from the side and down in front; through the gateway beside the hall; along the lane into the court
    for (const way of [[[92.8, 14], [92.8, 0], [106, 0]], [[54, 48], [54, 36.2], [66, 36.2]], [[61.4, 40], [61.4, 20], [61.4, 0], [75, 0]]]) {
      const r = walk(built.fateh.colliders, mosque(...way.map(([u, v]) => [u, v * s])), mosqueGround);
      assert.ok(r.left < 0.5, `stuck at ${r.at}`);
      assert.ok(r.climb < 0.1, `a jump of ${r.climb}`);
      assert.equal(Math.max(...r.heights), 1.12);
    }
    // Not through its piers, the lattices of the windows or the hall
    for (const line of [[[104, 4.5], [92, 4.5]], [[90, 27.5], [80, 27.5]], [[66, 39], [54, 39]], [[70, 0], [40, 0]], [[-8, 12.5], [8, 12.5]], [[-8, 36], [8, 36]]]) {
      assert.ok(walk(built.fateh.colliders, mosque(...line.map(([u, v]) => [u, v * s])), mosqueGround).left > 0.5, `open at ${line}`);
    }
  }
});

test('the game puts no benches or lamps of its own on the forecourt of the mosque', () => {
  const [square] = built.fateh.bare, on = (u, v) => pointInPolygon(square.polygon.outer, ...mosque([u, v])[0]);
  for (const v of [-20, 0, 40]) assert.ok(on(115, v), `before the porch, ${v}`);
  assert.ok(square.minY < 0.3 && square.maxY > 5);
  assert.ok(!on(170, 0) && !on(60, 120), 'not beyond it');
});

test('the palms and hedges of the mosque stand clear of its walls, on the lawn', () => {
  assert.ok(built.fateh.trees.length > 20);
  for (const { x, z } of built.fateh.trees) assert.ok(z < 1599 && !colliders(x, z, 0.22, built.fateh.colliders).some((c) => pointInPolygon(c.polygon.outer, x, z)));
});

test('the gates of the mosque, Riffa Fort, Arad Fort and the house of Sheikh Isa are open', () => {
  // The way in, and a line across a wall beside it
  const ways = {
    mosque: [built.fateh, mosque([112, 0], [80, 0], [61.4, 0], [61.4, 25]), mosque([112, 20], [80, 20]), mosqueGround],
    riffa: [built.riffa, [[-1241, 12860], [-1249.8, 12856.9], [-1251.9, 12853.7], [-1253.3, 12852.1], [-1256.4, 12854.2], [-1258.5, 12858.5], [-1258.5, 12864], [-1262, 12873]],
      [[-1238.5, 12869.6], [-1246, 12874.7]]],
    arad: [built.muharraq, [[5170, -2012], [5164.2, -2025], [5160, -2040]], [[5180, -2015], [5170, -2042]]],
    house: [built.muharraq, [[3724, -2178], [3721.3, -2184.5], [3719.8, -2190.5], [3719, -2196]], [[3735, -2176], [3729, -2198]]]
  };
  for (const [name, [landmark, points, closed, ground]] of Object.entries(ways)) {
    const r = walk(landmark.colliders, points, ground);
    assert.ok(r.left < 0.5, `${name}: stuck at ${r.at}`);
    assert.ok(walk(landmark.colliders, closed, ground).left > 0.5, `${name}: open where there is a wall`);
  }
});

test('all faces have a direction of length one, or they come out black', () => {
  for (const m of scene.children.flatMap((g) => g.children)) {
    const { array, itemSize } = m.geometry.attributes.normal, unit = array.constructor.name === 'Int8Array' ? 127 : 1;
    let worst = 0;
    for (let i = 0; i < array.length; i += itemSize) worst = Math.max(worst, Math.abs(Math.hypot(array[i], array[i + 1], array[i + 2]) / unit - 1));
    assert.ok(worst < 0.03, `${m.name}: ${worst}`);
  }
});

test('every landmark is a few meshes of one material, with its small things near by only', () => {
  const groups = scene.children, materials = groups.map((g) => new Set(g.children.map((m) => m.material)));
  assert.ok(materials.every((m) => m.size === 1));
  assert.equal(new Set(materials.flatMap((m) => [...m])).size, 3, 'the fort and the great mosque have their own, the others share one');
  for (const group of groups) {
    assert.ok(group.children.length <= 3, group.name);
    const triangles = group.children.reduce((sum, m) => sum + m.geometry.index.array.length / 3, 0);
    assert.ok(triangles > 3000 && triangles < 60000, `${group.name}: ${triangles} triangles`);
    for (const m of group.children) {
      for (const [name, a] of Object.entries(m.geometry.attributes)) assert.ok(a.array.every(Number.isFinite), `${m.name}: ${name}`);
      if (m.name.endsWith('near')) assert.ok(m.userData.ownVisibility);
    }
  }
  const all = Object.values(built), near = () => groups.flatMap((g) => (g.visible ? g.children.filter((m) => m.visible && m.name.endsWith('near')) : []));
  for (const b of all) b.update(0, { position: new Vector3(-5460, 10, 80) });
  assert.deepEqual(near().map((m) => m.name), ['Fort_near']);
  for (const b of all) b.update(0, { position: new Vector3(0, 10, 0) });
  assert.equal(near().length, 0);
});

test('a landmark can be lifted onto a hill with its colliders', () => {
  const { raise } = loaded['./heritage-shapes.js'], c = { minY: 0, maxY: 5 }, group = new Group();
  raise({ group, colliders: [c] }, 7);
  assert.deepEqual([group.position.y, c.minY, c.maxY], [7, 7, 12]);
});
