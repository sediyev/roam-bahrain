const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { finish } = require('./helpers/areas.cjs');

const node = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : node), apply: () => node, set: () => true });
const tsl = new Proxy({}, { get: (_, name) => (name === 'Fn' ? () => () => node : node) });
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; return this; }
  computeBoundingSphere() {}
  translate() { return this; }
}
class Mesh {
  constructor(geometry, material) {
    Object.assign(this, { geometry, material, userData: {}, visible: true, rotation: {}, position: { set: (...p) => { this.at = p; } } });
  }
}
const THREE = {
  Color: class {
    constructor(hex) { this.hex = hex; }
    toArray() { return [16, 8, 0].map((s) => ((this.hex >> s) & 255) / 255); }
  },
  Vector3: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } },
  Sphere: class { constructor(center, radius) { Object.assign(this, { center, radius }); } },
  Matrix4: class { set(...e) { this.rows = e; } },
  Group: class { constructor() { this.children = []; } add(...c) { this.children.push(...c); } },
  BufferGeometry: Geometry,
  PlaneGeometry: class extends Geometry {},
  Float32BufferAttribute: class { constructor(array, itemSize) { this.array = Float32Array.from(array); this.itemSize = itemSize; } },
  Mesh,
  InstancedMesh: class extends Mesh {
    constructor(geometry, material, count) { super(geometry, material); this.count = count; this.matrices = []; this.instanceMatrix = { setUsage() {} }; }
    setMatrixAt(i, m) { this.matrices[i] = [...m.rows]; }
  },
  MeshStandardNodeMaterial: class {}
};
const collision = loadModule(readFileSync(join(__dirname, '../js/building-collision.js'), 'utf8'));
const materials = { cityUniforms: node, filteredPulse: node, shopNightFactor: node, tableNoise: () => node };
const { buildLandmarks } = loadModule(readFileSync(join(__dirname, '../js/landmarks.js'), 'utf8'), {
  imports: {
    'three/webgpu': THREE, 'three/tsl': tsl, './tsl-materials.js': materials, './photo-surface.js': { photoSurface: () => null, photoNormal: () => node }
  }
});
const { group, colliders, trees, update } = finish(buildLandmarks({ add() {} }));
const mesh = (name) => group.children.find((m) => m.name === name);

const blocked = (x, y, z, r = 0.5) => colliders.some((c) => y > c.minY && y < c.maxY && collision.polygonContact(c.polygon, x, z, { radius: r }, null));
// Local frames: the gate (x along its front, d towards the square) and the wind's channel between the towers
const gate = (x, d) => [3.7 + 0.8829 * x - 0.4696 * d, -1.65 - 0.4696 * x - 0.8829 * d];
const bearing = 330.5 * Math.PI / 180;
const channel = (across, up) => [583.5 + Math.cos(bearing) * across + Math.sin(bearing) * up, -619 + Math.sin(bearing) * across - Math.cos(bearing) * up];

test('one can drive and walk through Bab Al Bahrain but not through its walls', () => {
  for (let d = -12; d <= 12; d += 0.5) {
    for (const x of [-2.6, 0, 0.8, 2.6]) for (const y of [0.5, 2, 4]) assert.ok(!blocked(...[gate(x, d)].map(([a, b]) => [a, y, b])[0], 0.3), `street at ${x}, ${d}, ${y} m up`);
    for (const x of [-8.2, 8.2]) { const [a, b] = gate(x, d); assert.ok(!blocked(a, 1.2, b, 0.35), `footpath at ${x}, ${d}`); }
  }
  for (const x of [-20, -9.9, -6.2, 6.2, 9.9, 20]) { const [a, b] = gate(x, 5); assert.ok(blocked(a, 1, b), `wall at ${x}`); }
  const [a, b] = gate(0, 5);
  assert.ok(blocked(a, 8, b), 'the loggia hangs over the street');
});

test('the garden before Bab Al Bahrain grows on its island, off the roads and clear of the walls', async () => {
  const { blockAt } = await import('../js/city-config.js');
  assert.ok(trees.length > 20 && trees.length < 60, `${trees.length} plants`);
  for (const { x, z, species, variant } of trees) {
    const hedge = species === 3 && variant === 1;
    assert.ok(blockAt(x, z), `plant at ${x}, ${z}`);
    assert.ok(!blocked(x, 1, z, hedge ? 2.2 : 0.6), `in a wall at ${x}, ${z}`);
    // The view and the way through the middle stay open: the gate's axis crosses the garden between the hedges
    const across = (x - 3.7) * 0.8829 - (z + 1.65) * 0.4696;
    if (hedge) assert.ok(Math.abs(across) > 1.2, `hedge on the axis at ${x}, ${z}`);
  }
});

test('the Harbour towers lean back like sails, with a gap below the tip and the crown over cut corners', () => {
  const p = mesh('FinancialHarbour').geometry.attributes.position.array;
  // Along the west tower, from its upright end: how far the farthest point between two heights is
  const reach = (y0, y1) => {
    let far = 0, near = 0;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1] < y0 || p[i + 1] > y1) continue;
      const dx = p[i] + 296, dz = p[i + 2] + 415.6, along = dx * 0.4613 + dz * 0.8872, off = Math.abs(dz * 0.4613 - dx * 0.8872);
      if (off < 20) { far = Math.max(far, along); near = Math.min(near, along); }
    }
    return [near, far];
  };
  assert.ok(reach(0, 34)[1] > 68, 'the whole plan at the foot');
  assert.ok(reach(111, 113)[1] < 41 && reach(203, 205)[1] < 30, 'half of it and less higher up');
  assert.ok(Math.max(...p.filter((_, i) => i % 3 === 1)) > 259, 'the published height at the mast');
});

test('phones and tablets are spared the photographs of the walls', () => {
  const source = readFileSync(join(__dirname, '../js/photo-surface.js'), 'utf8').replaceAll('import.meta.url', "'https://example.org/js/photo-surface.js'");
  const asked = [];
  class TextureLoader { load(url) { asked.push(url); } }
  const three = { DataTexture: class {}, TextureLoader, RepeatWrapping: 1, NoColorSpace: '' };
  for (const [smallThings, pictures] of [[false, 0], [true, 1]]) {
    const { photoSurface } = loadModule(source, {
      globals: { URL }, imports: { 'three/webgpu': three, 'three/tsl': tsl, './thrift.js': { thrift: { smallThings } }, './tsl-materials.js': materials }
    });
    const detail = [photoSurface('plaster'), photoSurface('plaster')];
    assert.equal(detail.every((d) => d === null), !smallThings);
    assert.equal(asked.length, pictures, 'fetched once at most');
  }
  assert.match(asked[0], /textures\/plaster\.jpg$/);
});

test('a helicopter fits between the towers above and below each bridge', () => {
  for (let b = -60; b <= 60; b += 2) {
    for (const y of [30, 78, 117, 156, 200]) { const [x, z] = channel(0, b); assert.ok(!blocked(x, y, z, 4.5), `${b} m along the channel, ${y} m up`); }
  }
  for (const y of [60, 98, 136]) {
    for (const across of [-12, 0, 12]) { const [x, z] = channel(across, 0); assert.ok(blocked(x, y, z), `bridge at ${y} m`); }
  }
  // The towers taper: free air near the top where there is a wall at the foot
  const [x, z] = [555, -617];
  assert.ok(blocked(x, 22, z) && !blocked(x, 225, z));
});

test('the rotors turn steadily, out of step, facing the sea wind, and clear the towers', () => {
  const rotors = mesh('WorldTradeCenterRotors');
  assert.equal(rotors.count, 3);
  const angles = (t) => {
    update(t, { position: { x: 0, y: 2, z: 0 } });
    return rotors.matrices.map((m) => {
      const axis = [m[2], m[6], m[10]];
      assert.ok(axis[2] < -0.8 && axis[1] === 0, 'faces north-north-west');
      const column = (k) => [m[k], m[k + 4], m[k + 8]];
      const [a, b] = [column(0), column(1)], cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      cross.forEach((v, i) => assert.ok(Math.abs(v - axis[i]) < 1e-9, 'a turn, not a mirror image'));
      return Math.atan2(m[4], m[5]);
    });
  };
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const start = angles(10), next = angles(10 + 1 / 60);
  const steps = start.map((a, i) => wrap(next[i] - a));
  for (const s of steps) assert.ok(Math.abs(s) > 0.01 && Math.abs(s) < 0.04 && Math.sign(s) === Math.sign(steps[0]), 'slow, all the same way');
  const third = (a) => ((a % (2 * Math.PI / 3)) + 2 * Math.PI / 3) % (2 * Math.PI / 3);
  assert.ok(new Set(start.map((a) => third(a).toFixed(1))).size === 3, 'different phases');

  // No part of the towers within the disc a rotor sweeps
  const position = mesh('WorldTradeCenter').geometry.attributes.position.array;
  const near = mesh('WorldTradeCenterNear').geometry.attributes.position.array;
  for (const m of rotors.matrices) {
    const hub = [m[3], m[7], m[11]], axis = [m[2], m[6], m[10]];
    for (const p of [position, near]) for (let i = 0; i < p.length; i += 3) {
      const v = [p[i] - hub[0], p[i + 1] - hub[1], p[i + 2] - hub[2]], along = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
      if (Math.abs(along) > 0.5) continue;
      const r = Math.sqrt(Math.max(0, v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - along ** 2));
      assert.ok(r > 14.9 || r < 1, `something ${r.toFixed(1)} m from the hub`);
    }
  }
});

test('one level of detail of the World Trade Center shows at a time', () => {
  const near = mesh('WorldTradeCenterNear'), far = mesh('WorldTradeCenterFar');
  for (const [x, z] of [[560, -700], [560, -1100], [560, -2400]]) {
    update(1, { position: { x, y: 2, z } });
    assert.equal(near.visible, !far.visible);
    assert.equal(near.visible, Math.hypot(x - 583.5, z + 619) < 650);
  }
  assert.equal(near.material, far.material, 'the hidden one needs no pipeline of its own');
  assert.ok(mesh('WorldTradeCenter').userData.shadowStandIn.attributes.position, 'its shadow does not depend on the level');
});

test('the landmarks stay within their budget and their geometry is sound', () => {
  let triangles = 0;
  for (const m of group.children) {
    if (!m.geometry.attributes.position) continue; // the flag's plane is three.js's
    triangles += m.geometry.attributes.position.array.length / 9 * (m.count || 1);
    for (const a of Object.values(m.geometry.attributes)) assert.ok(a.array.every(Number.isFinite), m.name);
    const n = m.geometry.attributes.normal.array;
    for (let i = 0; i < n.length; i += 3) assert.ok(Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) < 1e-3, m.name);
  }
  assert.ok(triangles < 60000, `${triangles} triangles`);
  assert.ok(group.children.length <= 12);
});

test('every building the map leaves to this module has something standing in its place, off the roads', async () => {
  const { STYLE } = await import('../js/building-styles.js');
  const fetchURL = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(readFileSync(new URL(String(url))));
  const { REAL_BUILDINGS } = await import('../js/building-geodata.js');
  globalThis.fetch = fetchURL;
  const { GEO } = await import('../js/bahrain-geodata.js');
  const { zoneAt } = await import('../js/city-config.js');
  // (those of Marassi are modelled in marassi.js)
  const mapped = REAL_BUILDINGS.filter((b) => b.style === STYLE.landmark && [[0, 0], [583, -619], [-215, -420]].some(([x, z]) => Math.hypot(b.cx - x, b.cz - z) < 260));
  assert.equal(mapped.length, 6);
  for (const b of mapped) {
    for (const { outer } of b.polygons) {
      const x = outer.reduce((s, p) => s + p.x, 0) / outer.length, z = outer.reduce((s, p) => s + p.z, 0) / outer.length;
      assert.ok(blocked(x, 1, z, 4), `${b.height} m at ${x}, ${z}`);
    }
  }
  const { nodes, links } = GEO.roadGraph;
  for (const [a, b, , width, , , inner] of links) {
    const pts = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [ax, az, bx, bz] = pts.slice(i, i + 4), n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
      if (Math.min(...[[0, 0], [583, -619], [-215, -420]].map(([x, z]) => Math.hypot(ax - x, az - z))) > 260) continue;
      for (let k = 0; k <= n; k++) assert.ok(!blocked(ax + (bx - ax) * k / n, 1, az + (bz - az) * k / n, width / 2), `road at ${ax}, ${az}`);
    }
  }
});
