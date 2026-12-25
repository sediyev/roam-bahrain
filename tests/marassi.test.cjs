const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { finish } = require('./helpers/areas.cjs');

// Just enough of three.js to build the district's geometry
const node = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : node), apply: () => node, set: () => true });
const tsl = new Proxy({}, { get: (_, name) => (name === 'Fn' ? () => Object.assign(() => node, { setLayout: () => () => node }) : node) });
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { return Object.assign(this, { x, y, z }); }
  copy({ x, y, z }) { return this.set(x, y, z); }
  sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() { const l = this.length() || 1; return this.set(this.x / l, this.y / l, this.z / l); }
  setFromMatrixPosition(m) { return this.set(...m.at); }
}
class Box3 {
  constructor() { this.min = new Vector3(Infinity, Infinity, Infinity); this.max = new Vector3(-Infinity, -Infinity, -Infinity); }
  copy(b) { this.min.copy(b.min); this.max.copy(b.max); return this; }
  expandByPoint(p) { for (const k of ['x', 'y', 'z']) { this.min[k] = Math.min(this.min[k], p[k]); this.max[k] = Math.max(this.max[k], p[k]); } return this; }
  distanceToPoint(p) { return Math.hypot(...['x', 'y', 'z'].map((k) => Math.max(this.min[k] - p[k], 0, p[k] - this.max[k]))); }
  getBoundingSphere(s) { s.radius = Math.hypot(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z) / 2; return s; }
}
class Attribute {
  constructor(array, itemSize) { this.array = Array.isArray(array) ? Float32Array.from(array) : array; this.itemSize = itemSize; }
  get count() { return this.array.length / this.itemSize; }
  getX(i) { return this.array[i * this.itemSize]; }
  getY(i) { return this.array[i * this.itemSize + 1]; }
  getZ(i) { return this.array[i * this.itemSize + 2]; }
  clearUpdateRanges() {}
  addUpdateRange() {}
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; return this; }
  setIndex(index) { this.index = Array.isArray(index) ? new Attribute(new Uint32Array(index), 1) : index; }
  computeBoundingSphere() {}
  computeBoundingBox() {
    const p = this.attributes.position;
    this.boundingBox = new Box3();
    for (let i = 0; i < p.count; i++) this.boundingBox.expandByPoint({ x: p.getX(i), y: p.getY(i), z: p.getZ(i) });
  }
  rotateX() { return this; }
}
class Mesh {
  constructor(geometry, material) { Object.assign(this, { geometry, material, userData: {}, visible: true, position: new Vector3(), count: 1 }); }
}
const area = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const THREE = {
  Vector2: class { constructor(x, y) { this.x = x; this.y = y; } }, Vector3, Box3, Sphere: class {}, BufferGeometry: Geometry,
  Quaternion: class { setFromAxisAngle() { return this; } multiply() { return this; } },
  Matrix4: class { compose(p) { this.at = [p.x, p.y, p.z]; return this; } toArray(out, i) { out.set(this.at, i + 12); } },
  Color: class { setHex(hex) { [this.r, this.g, this.b] = [16, 8, 0].map((s) => ((hex >> s) & 255) / 255); return this; } toArray() { return [this.r, this.g, this.b]; } },
  Float32BufferAttribute: Attribute, BufferAttribute: Attribute, InstancedBufferAttribute: Attribute,
  PlaneGeometry: class extends Geometry { constructor() { super(); this.setAttribute('position', new Attribute(new Float32Array(12), 3)); this.setIndex([0, 1, 2, 0, 2, 3]); } },
  IcosahedronGeometry: class extends Geometry { constructor() { super(); this.setAttribute('position', new Attribute(new Float32Array(180).map((_, i) => Math.sin(i * 2.3)), 3)); } },
  Group: class { constructor() { this.children = []; this.position = new Vector3(); this.visible = true; } add(...c) { this.children.push(...c); } },
  Mesh,
  InstancedMesh: class extends Mesh { constructor(g, m, count) { super(g, m); this.count = count; this.instanceMatrix = new Attribute(new Float32Array(count * 16), 16); } },
  MeshStandardNodeMaterial: class {}, CanvasTexture: class {},
  ShapeUtils: {
    triangulateShape(ring) { // ears
      const left = ring.map((_, i) => i), out = [];
      const sign = Math.sign(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p.x * q.y - q.x * p.y; }, 0));
      while (left.length > 3) {
        const k = left.findIndex((_, j) => {
          const [a, b, c] = [-1, 0, 1].map((d) => left[(j + d + left.length) % left.length]), [p, q, r] = [ring[a], ring[b], ring[c]];
          return area(p, q, r) * sign > 0 && left.every((i) => [a, b, c].includes(i) ||
            [area(p, q, ring[i]), area(q, r, ring[i]), area(r, p, ring[i])].some((v) => v * sign < 0));
        });
        assert.ok(k >= 0, 'the outline crosses itself');
        out.push([left[(k - 1 + left.length) % left.length], left[k], left[(k + 1) % left.length]]);
        left.splice(k, 1);
      }
      return [...out, left];
    }
  }
};
const context = { fillRect() {}, fillText() {} };
const globals = { document: { createElement: () => ({ getContext: () => context }) } };
const loaded = { 'three/webgpu': THREE, 'three/tsl': tsl, './tsl-materials.js': new Proxy({}, { get: () => node, has: () => true }), './city-config.js': { WATER_LEVEL: -2.2 } };
for (const name of ['random', 'polygon', 'building-collision', 'marassi-map', 'marassi-materials', 'marassi-shapes', 'marassi-buildings', 'marassi-beach', 'marassi']) {
  loaded[`./${name}.js`] = loadModule(readFileSync(join(__dirname, `../js/${name}.js`), 'utf8'), { imports: loaded, globals, filename: name });
}
const { MAP, DECK, SAND, beachAt, beachHeight, beachReach, marassiPalms } = loaded['./marassi-map.js'];
const { points, boxRing } = loaded['./marassi-shapes.js'];
const { pointInPolygon, polygonArea } = loaded['./polygon.js'];
const { polygonContact } = loaded['./building-collision.js'];

let added = null;
const marassi = finish(loaded['./marassi.js'].buildMarassi({ add(o) { added = o; } }));
const triangles = (m) => (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3 * m.count;
const see = (x, y, z) => {
  marassi.update(0, { position: new Vector3(x, y, z) });
  const drawn = marassi.group.visible ? marassi.group.children.filter((m) => m.visible) : [];
  return { calls: drawn.length, triangles: drawn.reduce((s, m) => s + triangles(m), 0), names: drawn.map((m) => m.name) };
};
const blocked = (x, y, z, radius = 0.4) => marassi.colliders.some((c) => y > c.minY && y < c.maxY &&
  x > c.minX - 1 && x < c.maxX + 1 && z > c.minZ - 1 && z < c.maxZ + 1 && polygonContact(c.polygon, x, z, { radius }, null));

test('the sand falls from the flat ground into the sea, and people may walk down to the water only', () => {
  for (let i = 2; i < SAND.length; i++) assert.ok(SAND[i][0] > SAND[i - 1][0] && SAND[i][1] <= SAND[i - 1][1]);
  assert.ok(SAND.every(([, y]) => y < 0.22), 'starts under the flat ground');
  for (const flat of MAP.sand) {
    const n = flat.length, k = Math.floor(n / 4) * 2, [ax, az, bx, bz] = flat.slice(k, k + 4), l = Math.hypot(bx - ax, bz - az);
    const at = (d) => [(ax + bx) / 2 + (bz - az) / l * d, (az + bz) / 2 + (ax - bx) / l * d];
    assert.equal(beachHeight(...at(-3)), null, 'the flat ground is not its business');
    let last = 0.22;
    for (let d = 0.5; d < 24; d += 0.5) {
      const h = beachHeight(...at(d));
      assert.ok(h !== null && h <= last && last - h < 0.35, `${h} at ${d} m`);
      last = h;
    }
    assert.ok(last < -2.5, `only ${last}`);
    assert.equal(beachAt(...at(-20)), null);
    const reach = beachReach(...at(2)), foot = beachHeight(...at(reach));
    assert.ok(foot > -2.2 && foot < -1.6, `they stop at ${foot}`);
    assert.ok(beachReach(flat[0], flat[1]) < 0.5, 'none at the end of a beach');
  }
  assert.equal(beachReach(0, 0), 0);
  assert.equal(beachHeight(0, 0), null);
});

test('it is built of sound faces: finite, unit normals, wound the way they look', () => {
  assert.equal(added, marassi.group);
  assert.equal(marassi.group.name, 'Marassi');
  for (const mesh of marassi.group.children) {
    const { attributes, index } = mesh.geometry, p = attributes.position, n = attributes.normal;
    assert.ok(p.array.every(Number.isFinite), mesh.name);
    if (!n || !index) continue;
    let wrong = 0;
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => index.array[i + k]), v = (k) => [p.getX(k), p.getY(k), p.getZ(k)];
      const [A, B, C] = [v(a), v(b), v(c)], u = B.map((x, k) => x - A[k]), w = C.map((x, k) => x - A[k]);
      const face = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      if (face[0] * n.getX(a) + face[1] * n.getY(a) + face[2] * n.getZ(a) < -1e-3) wrong++;
      assert.ok(Math.abs(Math.hypot(n.getX(a), n.getY(a), n.getZ(a)) - 1) < 0.2, `${mesh.name}: normal`);
    }
    assert.ok(wrong === 0, `${mesh.name}: ${wrong} of ${index.count / 3} faces look the wrong way`);
  }
});

test('it stays within its budget near by, and is gone from 4 km', () => {
  for (let x = 6500; x <= 7400; x += 150) {
    for (let z = -8150; z <= -7050; z += 150) {
      const { calls, triangles: n } = see(x, 2, z);
      assert.ok(calls <= 14 && n < 90000, `${calls} calls, ${n} triangles at ${x}, ${z}`);
    }
  }
  const far = see(7000, 150, -5200);
  assert.ok(far.triangles < 25000 && far.calls <= 8, `${far.triangles} from 2.5 km`);
  assert.ok(far.names.includes('MarassiGalleria_far') && !far.names.includes('MarassiGalleria_near'));
  assert.equal(see(0, 2, 0).calls, 0, 'nothing from Manama');
  assert.ok(see(7100, 2, -7650).names.includes('MarassiLoungers'), 'back again');
});

test('walls hold, the pool decks and the ways to the beach stay open', () => {
  for (const [x, z] of [[6760, -7700], [6660, -7680], [7060, -7920], [7010, -7780], [6590, -7870], [6820, -7435]]) assert.ok(blocked(x, 1.5, z), `${x}, ${z}`);
  for (let i = 0; i < MAP.pools.length; i += 5) {
    const [x, z] = MAP.pools.slice(i);
    assert.ok(blocked(x, 5, z) && !blocked(x, DECK + 1.5, z, 4), 'air over the pool');
  }
  for (let i = 0; i < MAP.ways.length; i += 2) assert.ok(!blocked(MAP.ways[i], 0.4, MAP.ways[i + 1], 0.6), 'a path through the wall');
  const huts = MAP.cabanas.length / 3;
  assert.ok(marassi.colliders.length > huts + 100);
});

test('palms stand on the ground or clear of the decks, never in a pool or a wall', () => {
  const pools = [0, 5, 10].map((i) => { const [x, z, turn, a, b] = MAP.pools.slice(i, i + 5); return boxRing(x, z, turn, a, b); });
  const palms = marassiPalms();
  assert.ok(palms.length > 80);
  for (const { x, y, z, scale, species } of palms) {
    assert.ok(scale > 0.5 && scale < 1.4 && (species === 0 || species === 1));
    assert.ok(y === 0.22 || y > DECK + 0.7);
    assert.ok(pools.every((r) => !pointInPolygon(r, x, z)));
    assert.ok(!blocked(x, y + 0.5, z, 0.3), `a palm in a wall at ${x}, ${z}`);
  }
});

test('outlines run the way the builders expect', () => {
  const rings = [MAP.mall, MAP.parking, MAP.eastWing, MAP.southWing].map((r) => { assert.equal(r.edges.length * 2, r.ring.length); return r.ring; });
  for (const flat of [...rings, MAP.shores.tower, MAP.bay.deck, MAP.vista.podium, MAP.cipriani, ...MAP.boulevard, ...MAP.pavilions, ...MAP.beach]) {
    assert.ok(polygonArea(points(flat)) > 0);
  }
});
