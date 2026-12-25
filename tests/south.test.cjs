const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

// Just enough of three.js to build the sights' geometry
const node = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : node), apply: () => node, set: () => true });
const tsl = new Proxy({}, { get: (_, name) => (name === 'Fn' ? () => Object.assign(() => node, { setLayout: () => () => node }) : node) });
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { return Object.assign(this, { x, y, z }); }
  copy({ x, y, z }) { return this.set(x, y, z); }
  sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z); }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  addScaledVector(v, s) { return this.set(this.x + v.x * s, this.y + v.y * s, this.z + v.z * s); }
  crossVectors(a, b) { return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() { const l = this.length() || 1; return this.set(this.x / l, this.y / l, this.z / l); }
}
class Attribute {
  constructor(array, itemSize) { this.array = Array.isArray(array) ? Float32Array.from(array) : array; this.itemSize = itemSize; this.count = this.array.length / itemSize; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; return this; }
  setIndex(index) { this.index = index; }
  computeBoundingSphere() {}
  computeBoundingBox() { this.boundingBox = { distanceToPoint: () => 0 }; }
}
const THREE = {
  Vector2: class { constructor(x, y) { this.x = x; this.y = y; } }, Vector3, BufferGeometry: Geometry, Float32BufferAttribute: Attribute, BufferAttribute: Attribute,
  Color: class { setHex(hex) { [this.r, this.g, this.b] = [16, 8, 0].map((s) => ((hex >> s) & 255) / 255); return this; } },
  Group: class { constructor() { this.children = []; this.position = new Vector3(); this.visible = true; } add(...c) { this.children.push(...c); } },
  Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material, userData: {}, visible: true }); } },
  MeshStandardNodeMaterial: class {},
  ShapeUtils: { triangulateShape: (ring, holes) => [ring, ...holes].flatMap((r, k) => (k ? [] : r.slice(2).map((_, i) => [0, i + 1, i + 2]))) }
};
const loaded = { 'three/webgpu': THREE, 'three/tsl': tsl, './tsl-materials.js': new Proxy({}, { get: () => node, has: () => true }) };
for (const name of ['polygon', 'building-collision', 'marassi-shapes', 'south-map', 'south-materials', 'landmarks-circuit', 'landmarks-causeway', 'landmarks-airport']) {
  loaded[`./${name}.js`] = loadModule(readFileSync(join(__dirname, `../js/${name}.js`), 'utf8'), { imports: loaded, filename: name });
}
const M = loaded['./south-map.js'], { polygonContact } = loaded['./building-collision.js'];
const scene = { add() {} };
const built = { circuit: loaded['./landmarks-circuit.js'].buildCircuit(scene), causeway: loaded['./landmarks-causeway.js'].buildCauseway(scene), airport: loaded['./landmarks-airport.js'].buildAirport(scene) };

// Does a car standing at (x, z), its wheels at height y, touch a collider?
const contact = {};
function touches(colliders, x, z, heading, y = 0.26) {
  const sin = Math.sin(heading), cos = Math.cos(heading), body = { car: true, sin, cos, hx: 0.86, hz: 2.18, radius: 2.4, extX: 2.4, extZ: 2.4, bottom: 0, top: 1.8 };
  return colliders.some((c) => y < c.maxY && y + 1.8 > c.minY && x + 2.4 > c.minX && x - 2.4 < c.maxX && z + 2.4 > c.minZ && z - 2.4 < c.maxZ &&
    polygonContact(c.polygon, x, z, body, contact));
}
const meshes = (group) => group.children.flatMap((c) => (c.geometry ? [c] : meshes(c)));

test('each sight stays within its share of meshes and triangles, with sound numbers', () => {
  for (const [name, { group }] of Object.entries(built)) {
    const list = meshes(group);
    assert.ok(list.length <= 12, name);
    let triangles = 0;
    for (const { geometry: { attributes, index } } of list) {
      triangles += index.array.length / 3;
      for (const { array } of Object.values(attributes)) assert.ok(array.every(Number.isFinite), name);
      assert.ok(Math.max(...index.array.filter((_, i) => i % 97 === 0)) < attributes.position.count);
      const { array: n } = attributes.normal;
      for (let i = 0; i < n.length; i += 303) assert.ok(Math.hypot(n[i], n[i + 1], n[i + 2]) > 0.9, `${name} faces somewhere`);
    }
    assert.ok(triangles < 60000, `${name} ${triangles}`);
  }
});

test('all colliders are outlines with a bottom below their top', () => {
  for (const [name, { colliders }] of Object.entries(built)) {
    assert.ok(colliders.length > 50, name);
    for (const c of colliders) {
      assert.ok(c.minY < c.maxY && c.minX < c.maxX && c.minZ < c.maxZ && c.polygon.outer.length > 2 && Array.isArray(c.polygon.holes));
      assert.ok([c.minX, c.maxX, c.minZ, c.maxZ].every(Number.isFinite), name);
    }
  }
});

test('nothing stands on the track, its kerbs or in the pit lane', () => {
  const { points } = M.course();
  for (const p of points) {
    const heading = Math.atan2(p.nz, -p.nx), pit = M.pitAt(p.s);
    for (const d of [-p.half - 0.2, 0, p.half - 1.2, ...(pit === null ? [] : [pit])]) {
      assert.ok(!touches(built.circuit.colliders, p.x + p.nx * d, p.z + p.nz * d, heading), `${p.s.toFixed(0)} m along, ${d.toFixed(1)} m aside`);
    }
  }
});

test('the bridges are free to drive between parapets that hold', () => {
  for (const bridge of M.causewayBridges()) {
    for (const line of bridge.lines) {
      for (let x = bridge.from + 4; x < bridge.to - 4; x += 21) {
        const i = Math.max(1, line.findIndex((p) => p.x >= x)), a = line[i - 1], b = line[i], z = a.z + (b.z - a.z) * (x - a.x) / (b.x - a.x);
        const y = M.causewayHeight(x, z), heading = Math.atan2(b.x - a.x, b.z - a.z);
        for (const d of [-4, 0, 4]) assert.ok(!touches(built.causeway.colliders, x, z + d, heading, y), `${x}, ${d}`);
        for (const d of [-6, 6]) assert.ok(touches(built.causeway.colliders, x, z + d, heading, y), `an open parapet at ${x}, ${d}`);
      }
    }
  }
});

test('the border closes the island from shore to shore', () => {
  const island = M.unpack(M.CAUSEWAY, M.CAUSEWAY.island), x = M.DECK.border + 8, { pointInPolygon } = loaded['./polygon.js'];
  let closed = 0;
  for (let z = 5300; z < 5800; z += 1.5) {
    if (!pointInPolygon(island, x, z)) continue;
    closed++;
    assert.ok(touches(built.causeway.colliders, x, z, Math.PI / 2, 0), `open at ${z}`);
  }
  assert.ok(closed > 50);
});

test('the runway is clear and the forecourt has room to drive under the upper road', () => {
  const [a, b] = M.unpack(M.AIRPORT, M.AIRPORT.runway);
  for (let t = 0; t <= 1; t += 0.01) for (const d of [-20, 0, 20]) assert.ok(!touches(built.airport.colliders, a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t + d, 2.1));
  const fr = loaded['./landmarks-airport.js'].terminalFrame();
  for (let u = 14; u < 250; u += 3) {
    const [x, , z] = fr.at(u, -18.5, 0);
    assert.ok(!touches(built.airport.colliders, x, z, Math.atan2(fr.ux, fr.uz), 0), `a pillar in the way at ${u}`);
  }
});
