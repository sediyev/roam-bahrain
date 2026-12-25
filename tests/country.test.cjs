const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData, areaIndex } = require('./helpers/areas.cjs');

const source = readFileSync(join(__dirname, '../js/country.js'), 'utf8');

// Just enough of three.js to hold the geometry
class Attribute {
  constructor(array, itemSize) { this.array = Float32Array.from(array); this.itemSize = itemSize; }
  setUsage() { return this; }
}
class BufferGeometry {
  constructor() { this.attributes = {}; this.index = null; }
  setAttribute(name, attribute) { this.attributes[name] = attribute; return this; }
  setDrawRange(start, count) { this.drawRange = { start, count }; }
  setIndex(index) { this.index = Array.isArray(index) ? { array: index } : index; return this; }
  computeBoundingSphere() {}
}
class BoxGeometry extends BufferGeometry {
  constructor() { super(); this.setIndex(Array.from({ length: 36 }, (_, i) => i)); this.attributes = { position: {}, normal: {} }; }
  translate() { return this; }
}
class Mesh {
  constructor(geometry, material) {
    Object.assign(this, { geometry, material, userData: {}, castShadow: false, receiveShadow: false, position: { set(x, y, z) { Object.assign(this, { x, y, z }); } } });
  }

  updateMatrixWorld() {}
}
const THREE = {
  BufferGeometry,
  BoxGeometry,
  InstancedBufferGeometry: class extends BufferGeometry { isInstancedBufferGeometry = true; },
  Float32BufferAttribute: Attribute,
  Uint16BufferAttribute: Attribute,
  InstancedBufferAttribute: Attribute,
  Mesh,
  Group: class { children = []; add(...children) { this.children.push(...children); } },
  MeshStandardNodeMaterial: class { uuid = String(Math.random()); },
  DataTexture: class {},
  Vector2: class { constructor(x, y) { this.x = x; this.y = y; } },
  Vector3: class { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  Sphere: class { constructor(center, radius) { this.center = center; this.radius = radius; } },
  ShapeUtils: { triangulateShape: (ring) => ring.slice(2).map((_, i) => [0, i + 1, i + 2]) }, // convex pieces only
  InterpolationSamplingType: {},
  InterpolationSamplingMode: {}
};
const node = new Proxy(() => {}, { get: () => node, apply: () => node }); // any shader expression
const tsl = new Proxy({}, { get: (_, name) => (name === 'Fn' ? () => node : node) });

let config, polygon, real, styles, areas, relief;
test.before(async () => {
  const fetchURL = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(readFileSync(new URL(String(url))));
  config = await import('../js/city-config.js');
  polygon = await import('../js/polygon.js');
  areas = await import('../js/areas-geodata.js');
  styles = await import('../js/building-styles.js');
  relief = await import('../js/relief.js');
  ({ COUNTRY: real } = await import('../js/country-geodata.js'));
  globalThis.fetch = fetchURL;
});

// `index`: what is known of the areas; without it, that they are bare of land and buildings
const load = (COUNTRY, index = areaIndex(config.ZONES)) => loadModule(source, {
  filename: 'country.js',
  globals: { performance, console: { info() {} } },
  imports: {
    'three/webgpu': THREE,
    'three/tsl': tsl,
    './tsl-materials.js': { cityUniforms: node, filteredPulse: node, tableNoise: node, tableNoiseFiltered: node },
    './terrain.js': { raisedHeight: node },
    './thrift.js': { thrift: { smallThings: true } },
    './relief.js': relief,
    './country-geodata.js': { COUNTRY },
    './areas-geodata.js': index,
    './building-styles.js': styles,
    './city-config.js': config,
    './polygon.js': polygon
  }
});
const country = ({ buildings = [], land = [], roads = [] }) => ({
  ...Object.fromEntries(['x', 'z', 'w', 'd', 'h', 'turn'].map((key, k) => [key, Float32Array.from(buildings, (b) => b[k])])),
  land,
  roads
});
const rectangle = (x0, z0, x1, z1) => [x0, z0, x1, z0, x1, z1, x0, z1];
const corners = ({ x, z, w, d, turn }, i, grow = 0) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
  const a = u * (w[i] / 2 + grow), b = v * (d[i] / 2 + grow), c = Math.cos(turn[i]), s = Math.sin(turn[i]);
  return [x[i] + a * c - b * s, z[i] + a * s + b * c];
});

test('roofs cover their turned boxes up to the corners, and the highest one counts', () => {
  const data = country({ buildings: [
    [8000, 9000, 40, 10, 8, Math.PI / 6], // its long side points 30 degrees from east towards south
    [8000, 9000, 6, 6, 21, 0],
    [8125, 9125, 300, 200, 12, 1] // reaches over many cells of the lookup
  ] });
  const { countryRoofAt } = load(data);
  for (const i of [0, 2]) {
    for (const [x, z] of corners(data, i, -0.05)) assert.ok(Math.abs(countryRoofAt(x, z) - data.h[i]) < 0.01);
    for (const [x, z] of corners(data, i, 0.05)) assert.ok(countryRoofAt(x, z) < data.h[i] - 0.01);
  }
  assert.ok(countryRoofAt(8000 + 17 * Math.cos(Math.PI / 6), 9000 + 17 * Math.sin(Math.PI / 6)) > 7, 'along the long side');
  assert.equal(countryRoofAt(8000 + 17 * Math.cos(Math.PI / 6), 9000 - 17 * Math.sin(Math.PI / 6)), 0, 'not mirrored');
  assert.ok(Math.abs(countryRoofAt(8000, 9000) - 21) < 0.5);
  assert.equal(countryRoofAt(1e6, 0), 0);
});

test('no building of the country reaches into a full-detail zone', () => {
  const before = real.x.length;
  load(real);
  assert.equal(real.x.length, before);
  for (const { minX, maxX, minZ, maxZ } of config.ZONES) for (let i = 0; i < real.x.length; i++) {
    assert.ok(real.w[i] > 1 && real.d[i] > 1, `building ${i} keeps some width`);
    const points = corners(real, i), xs = points.map((p) => p[0]), zs = points.map((p) => p[1]);
    const apart = Math.max(minX - Math.max(...xs), Math.min(...xs) - maxX, minZ - Math.max(...zs), Math.min(...zs) - maxZ);
    assert.ok(apart > -0.01, `building ${i} ends ${-apart} m inside the zone`);
  }
});

test('the ground is land where the outlines say so, exactly up to the shore, and the causeways are ground too', () => {
  const { countryGroundAt } = load(real);
  const land = real.land.map(config.toPolygon);
  const { WATER_LEVEL } = config;
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let wet = 0, dry = 0;
  for (let i = 0; i < 1500; i++) {
    const ring = land[Math.floor(random() * land.length)].outer, p = ring[Math.floor(random() * ring.length)];
    const x = p.x + (random() - 0.5) * 40, z = p.z + (random() - 0.5) * 40;
    if (config.inZone(x, z)) continue;
    const onLand = land.some((l) => polygon.pointInPolygon(l.outer, x, z) && !l.holes.some((h) => polygon.pointInPolygon(h, x, z)));
    const onRoad = () => real.roads.some(([, width, line]) => {
      for (let k = 0; k + 3 < line.length; k += 2) {
        if (polygon.distToSegment(x, z, line[k], line[k + 1], line[k + 2], line[k + 3]) <= width / 2) return true;
      }
      return false;
    });
    const height = countryGroundAt(x, z);
    if (onLand) { dry++; assert.equal(height, 0); } else { wet++; assert.equal(height, onRoad() ? 0 : WATER_LEVEL); }
  }
  assert.ok(wet > 300 && dry > 300);
  assert.equal(countryGroundAt(-90000, 0), WATER_LEVEL);
});

test('every building is drawn once, in a chunk whose sphere holds it and which small ones leave first', () => {
  const buildings = [];
  for (let i = 0; i < 400; i++) buildings.push([4000 + (i % 20) * 300, 3000 + Math.floor(i / 20) * 300, 14, 12, i % 40 ? 7 : 90, i * 0.1 % 1.5]);
  const [manama, marassi] = config.ZONES;
  buildings.push([manama.maxX + 60, 0, 20, 20, 9, 0], [marassi.minX - 60, -8000, 20, 20, 9, 0]);
  const data = country({ buildings });
  const { group } = load(data).buildCountry({ add() {} });
  assert.equal(group.name, 'Country');
  const chunks = group.children.filter((mesh) => mesh.name === 'CountryBuildings');
  const drawn = new Map();
  for (const { geometry, userData, castShadow, receiveShadow } of chunks) {
    const { countryBox: box, countryLook: look } = geometry.attributes, { center, radius } = geometry.boundingSphere;
    assert.equal(geometry.index.array.length, 30, 'five faces: nobody sees the bottom');
    assert.equal(box.array.length, geometry.instanceCount * 4);
    for (let k = 0; k < box.array.length; k += 4) {
      const [x, z, w, d] = box.array.slice(k, k + 4), [h, turn] = look.array.slice(k, k + 2);
      drawn.set(`${x},${z}`, { h, cullDistance: userData.cullDistance });
      const one = { x: [x], z: [z], w: [w], d: [d], turn: [turn] };
      for (const [cx, cz] of corners(one, 0)) assert.ok(Math.hypot(cx - center.x, h - center.y, cz - center.z) < radius + 0.01);
      const near = config.zoneDistance(x, z) < 400;
      assert.equal(castShadow, near, 'only the zones\' neighbours cast shadows');
      assert.equal(receiveShadow, near);
    }
  }
  assert.equal(drawn.size, buildings.length);
  const distances = [...drawn.values()];
  const small = distances.find((b) => b.h < 8).cullDistance, tall = distances.find((b) => b.h > 80).cullDistance;
  assert.ok(small >= 5000 && tall > small * 1.5, 'visible across several kilometres');
  const first = chunks.find((mesh) => !mesh.receiveShadow && !mesh.userData.sharesPipelineWith);
  for (const mesh of chunks) if (mesh !== first && !mesh.receiveShadow) assert.equal(mesh.userData.sharesPipelineWith, first);
});

test('land is tiled without gaps, slopes into the sea at its shores and carries the roads over water', () => {
  const edge = config.ZONES[0].maxX - 1.5; // where the zone takes over
  const road = [2, 10, [6000, 1000, 9000, 1000]]; // from the land out to sea
  const data = country({ land: [[rectangle(edge, -500, 7300, 1300)]], roads: [road] });
  const { group } = load(data).buildCountry({ add() {} });
  let flat = 0;
  const feet = [];
  for (const { name, geometry } of group.children.filter((mesh) => mesh.geometry)) {
    const p = geometry.attributes.position.array, normal = geometry.attributes.normal.array, index = geometry.index.array;
    if (geometry.isInstancedBufferGeometry) continue;
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
      const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const area = Math.hypot(...cross) / 2;
      if (area < 1e-6) continue;
      const facing = (cross[0] * normal[a] + cross[1] * normal[a + 1] + cross[2] * normal[a + 2]) / (2 * area);
      assert.ok(facing > 0.95, `${name}: faces the way its normal points (${facing})`);
      if (name !== 'CountryLand') continue;
      if (normal[a + 1] < 0.99) continue;
      flat += area;
      assert.ok(Math.max(...[u[0], u[2], v[0], v[2]].map(Math.abs)) < 1280.1, 'no huge triangles');
    }
    if (name === 'CountryLand') for (let k = 0; k < p.length; k += 3) if (p[k + 1] < config.WATER_LEVEL) feet.push([p[k], p[k + 2]]);
    if (name === 'CountryRoads') for (let k = 1; k < p.length; k += 3) assert.ok(p[k] < 0 && p[k] > -0.03, 'between the land and the zone\'s ground');
  }
  assert.ok(Math.abs(flat / ((7300 - edge) * 1800) - 1) < 1e-4);
  assert.ok(feet.some(([x]) => x > 7304 && x < 7306), 'a shore in the east');
  assert.ok(feet.every(([x]) => x > edge - 0.01), 'none towards the zone');
  assert.ok(feet.some(([x, z]) => Math.abs(x - 9000) < 0.1 && Math.abs(z - 1005) < 0.1), 'an embankment under the road');
});

test('a zone seen from afar has its land and a box for every building, hidden until then', () => {
  const [manama, marassi] = config.ZONES, { STYLE } = styles;
  // x, z, width, depth, turn, height and look, one area after the other
  const list = [
    [100, 200, 30, 12, 0.4, 20, STYLE.flats], [400, -300, 40, 40, 0, 180, STYLE.glass], [0, 0, 20, 8, 0, 14, STYLE.landmark],
    [6500, -7700, 60, 14, 1, 7, STYLE.villa]
  ];
  const far = Object.fromEntries(config.ZONES.map(({ id }) => [id, { ...areas.AREAS.far[id], count: { manama: 3, marassi: 1 }[id] || 0 }]));
  const boxes = Object.fromEntries(['x', 'z', 'w', 'd', 'turn', 'h', 'look'].map((key, k) => [key, Float32Array.from(list, (b) => b[k])]));
  const module = load(country({}), areaIndex(config.ZONES, { far, boxes: { count: 4, ...boxes } }));
  const { group } = module.buildCountry({ add() {} });
  const away = group.children.filter((child) => child.name === 'ZoneFromAfar');
  assert.deepEqual(away.map((g) => g.userData.zone), config.ZONES);
  const boxesIn = (g) => g.children.filter((mesh) => mesh.name === 'CountryBuildings').flatMap(({ geometry: { attributes: { countryBox: a, countryLook: b } } }) =>
    Array.from({ length: a.array.length / 4 }, (_, i) => [...a.array.slice(i * 4, i * 4 + 4), ...b.array.slice(i * 4, i * 4 + 2)]));
  const outside = ({ minX, maxX, minZ, maxZ }, x, z) => Math.max(minX - x, x - maxX, minZ - z, z - maxZ);
  const drawn = away.map((g) => {
    assert.equal(g.visible, false);
    const land = g.children.find((mesh) => mesh.name === 'CountryLand').geometry.attributes.position.array;
    for (let k = 0; k < land.length; k += 3) if (land[k + 1] > -0.1) assert.ok(outside(g.userData.zone, land[k], land[k + 2]) < 0.2);
    return boxesIn(g);
  });
  assert.deepEqual(drawn.map((some) => some.length), config.ZONES.map((zone) => (zone === manama ? 2 : zone === marassi ? 1 : 0)), 'the landmark is drawn as it is while its area is loaded');
  const landmarks = group.children.filter((child) => child.name === 'LandmarksFromAfar');
  assert.deepEqual(landmarks.map((g) => [g.userData.zone, g.visible, boxesIn(g).length]), config.ZONES.map((zone) => [zone, false, zone === manama ? 1 : 0]));
  const same = (box, expected) => box.forEach((v, k) => assert.ok(Math.abs(v - expected[k]) < (k === 4 ? 0.21 : 0.01), `${box}, not ${expected}`));
  same(drawn[0].find((b) => b[0] === 100), [100, 200, 30, 12, 20, 0.4]);
  same(drawn[1][0], [6500, -7700, 60, 14, 7, 1]);
  assert.ok(Math.abs(module.countryRoofAt(400, -300) - 180) < 0.21, 'there are roofs to land on while the area is not loaded');
});

// (a load tidies up the buildings' arrays in place: each of these gets its own)
const fresh = () => ({ ...real, ...Object.fromEntries(['x', 'z', 'w', 'd', 'h', 'turn'].map((key) => [key, real[key].slice(0, 2000)])) });

test('the hills lie under the exact ground, by less than can be seen from where they show', () => {
  const { group } = load(fresh()).buildCountry({ add() {} });
  const { terrainHeight } = relief, chunks = group.children.filter((mesh) => mesh.name === 'CountryHills');
  let triangles = 0, above = 0, deepest = 0;
  for (const { geometry: { attributes: { position: { array: p } }, index: { array: index } } } of chunks) {
    for (let k = 0; k < index.length; k += 3) {
      triangles++;
      const at = [0, 1, 2].map((c) => index[k + c] * 3), middle = (axis) => at.reduce((sum, v) => sum + p[v + axis] / 3, 0);
      const drawn = at.reduce((sum, v) => sum + (p[v + 1] + terrainHeight(p[v], p[v + 2])) / 3, 0);
      const off = drawn - terrainHeight(middle(0), middle(2));
      if (off > 0) above = Math.max(above, off);
      deepest = Math.min(deepest, off);
    }
  }
  assert.ok(triangles > 5000 && triangles < 90000, `${triangles} triangles`);
  assert.equal(above, 0, `${above} m above`);
  assert.ok(deepest > -2.4, `${deepest} m`);
});

test('the exact ground goes with the camera and is not there where the land is flat', () => {
  const { group, update } = load(fresh()).buildCountry({ add() {} }), { terrainHeight } = relief;
  const ground = group.children.find((mesh) => mesh.name === 'CountryGround'), scrub = group.children.find((mesh) => mesh.name === 'DesertScrub');
  update({ x: 0, y: 3, z: 0 });
  assert.ok(!ground.visible && !scrub.visible);
  update({ x: -4250, y: 3, z: 22000 });
  assert.ok(ground.visible && scrub.visible && scrub.geometry.instanceCount > 100);
  const { attributes: { position: { array: p } }, index: { array: index }, drawRange } = ground.geometry;
  let raised = 0;
  for (let k = 0; k < drawRange.count; k += 3) {
    const at = [0, 1, 2].map((c) => index[k + c] * 3), corner = (v) => [p[v] + ground.position.x, p[v + 2] + ground.position.z];
    const [x, z] = [0, 1].map((axis) => at.reduce((sum, v) => sum + corner(v)[axis] / 3, 0));
    const mean = at.reduce((sum, v) => sum + terrainHeight(...corner(v)) / 3, 0);
    assert.ok(Math.abs(mean - terrainHeight(x, z)) < 1e-3, 'its triangles are the lattice\'s');
    if (mean > 0) raised++;
  }
  assert.ok(raised > 1000);
  const bush = scrub.geometry.attributes.scrub.array;
  for (let k = 0; k < scrub.geometry.instanceCount; k++) {
    assert.equal(config.inZone(bush[k * 4], bush[k * 4 + 1]), false);
    assert.ok(Math.hypot(bush[k * 4] + 4250, bush[k * 4 + 1] - 22000) < 240);
  }
});
