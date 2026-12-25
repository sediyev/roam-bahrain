const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData } = require('./helpers/areas.cjs');

// js/city-grid.js and js/batching.js run unchanged on stand-ins for three.js: enough of its geometry to measure what is
// built, and a plain ear clipper for its triangulation. Once on a small made-up city whose every area is known, once on
// the real outlines (without triangulating them) for the shore, the bridges and the parking lots.

const read = (file) => readFileSync(join(__dirname, '../js', file), 'utf8');
const polygon = loadModule(read('polygon.js'));
const { polygonArea, pointInPolygon, distToSegment } = polygon;

const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
/** Triangles (indices into contour, then holes) of a polygon with holes, each hole joined to the outline by a slit */
function triangulateShape(contour, holes) {
  const pts = [contour, ...holes].flat();
  const area = (ids) => ids.reduce((s, i, k) => s + cross({ x: 0, y: 0 }, pts[i], pts[ids[(k + 1) % ids.length]]), 0);
  const ring = (from, n, sign) => {
    const ids = Array.from({ length: n }, (_, i) => from + i);
    return area(ids) * sign > 0 ? ids : ids.reverse();
  };
  let outline = ring(0, contour.length, 1), start = contour.length;
  const inner = holes.map((h) => { const r = ring(start, h.length, -1); start += h.length; return r; });
  const crosses = (a, b, c, d) => cross(a, b, c) * cross(a, b, d) < -1e-9 && cross(c, d, a) * cross(c, d, b) < -1e-9;
  while (inner.length) {
    let best = null;
    for (const hole of inner) for (const [i, p] of outline.entries()) for (const [j, q] of hole.entries()) {
      const d = Math.hypot(pts[p].x - pts[q].x, pts[p].y - pts[q].y);
      if (best && d >= best.d) continue;
      if ([outline, ...inner].some((r) => r.some((v, k) => crosses(pts[p], pts[q], pts[v], pts[r[(k + 1) % r.length]])))) continue;
      best = { d, hole, i, j };
    }
    const { hole, i, j } = best;
    inner.splice(inner.indexOf(hole), 1);
    outline = [...outline.slice(0, i + 1), ...hole.slice(j), ...hole.slice(0, j + 1), ...outline.slice(i)];
  }
  const faces = [];
  while (outline.length > 2) {
    const ear = outline.findIndex((b, i) => {
      const a = outline.at(i - 1), c = outline[(i + 1) % outline.length];
      return cross(pts[a], pts[b], pts[c]) >= 0 && !outline.some((v) => v !== a && v !== b && v !== c &&
        cross(pts[a], pts[b], pts[v]) > 0 && cross(pts[b], pts[c], pts[v]) > 0 && cross(pts[c], pts[a], pts[v]) > 0);
    });
    assert.ok(ear >= 0, 'the test triangulator found no ear');
    faces.push([outline.at(ear - 1), outline[ear], outline[(ear + 1) % outline.length]]);
    outline.splice(ear, 1);
  }
  return faces;
}

class BufferAttribute {
  constructor(array, itemSize) { this.array = Float64Array.from(array); this.itemSize = itemSize; this.count = array.length / itemSize; }
  setXYZ(i, x, y, z) { this.array.set([x, y, z], i * 3); }
}
class BufferGeometry {
  constructor() { this.attributes = {}; this.index = null; }
  setAttribute(name, a) { this.attributes[name] = a; }
  setIndex(a) { this.index = a; }
  computeBoundingBox() {
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    this.attributes.position.array.forEach((v, i) => {
      box.min[i % 3] = Math.min(box.min[i % 3], v);
      box.max[i % 3] = Math.max(box.max[i % 3], v);
    });
    this.boundingBox = box;
  }
}
class Box3 {
  constructor() { this.min = [Infinity, Infinity, Infinity]; this.max = [-Infinity, -Infinity, -Infinity]; }
  union(b) { this.min = this.min.map((v, i) => Math.min(v, b.min[i])); this.max = this.max.map((v, i) => Math.max(v, b.max[i])); }
  getBoundingSphere(sphere) {
    sphere.center = this.min.map((v, i) => (v + this.max[i]) / 2);
    sphere.radius = Math.hypot(...this.min.map((v, i) => this.max[i] - v)) / 2;
    return sphere;
  }
}
class Group {
  constructor() { this.children = []; this.position = {}; this.userData = {}; }
  add(...objects) { this.children.push(...objects); }
}
class Mesh extends Group { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
class PlaneGeometry extends BufferGeometry {
  constructor(w, h, nx, ny) { super(); this.setAttribute('position', new BufferAttribute(new Array((nx + 1) * (ny + 1) * 3).fill(0), 3)); }
  rotateX() { return this; }
}
const three = (triangulate) => ({
  BufferGeometry, Float32BufferAttribute: BufferAttribute, Uint16BufferAttribute: BufferAttribute, Uint32BufferAttribute: BufferAttribute,
  Box3, Group, Mesh, PlaneGeometry, Sphere: class {}, Color: class {}, Vector2: class { constructor(x, y) { this.x = x; this.y = y; } },
  MeshStandardNodeMaterial: class { constructor(p) { Object.assign(this, p); } }, ShapeUtils: { triangulateShape: triangulate }
});
// Any chain of node calls; the functions given to Fn do run
const node = new Proxy(() => {}, { get: () => node, apply: () => node });
const tsl = new Proxy({}, {
  get: () => node,
  getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true, value: node }),
  has: () => true
});
const nodes = Object.fromEntries(/import \{([^}]+)\} from 'three\/tsl'/.exec(read('city-grid.js'))[1].split(',').map((k) => [k.trim(), tsl[k]]));
nodes.Fn = (body) => Object.assign((...args) => { body(args); return node; }, { setLayout() { return this; } });

const MATERIALS = { RoadSurface: 'asphalt', Sidewalk: 'sidewalk', Curb: 'curb', Water: 'water', ParkLawn: 'lawn' };
const PAVING = { red: 0, grey: 1, basket: 2, tiles: 3 }, PAVING_SHIFT = 2048;
const plain = (value) => JSON.parse(JSON.stringify(value));

/** buildCityGrid on a city (the exports of city-config.js): what it returns, its triangles and the strips it painted */
function build(city, triangulate) {
  const strips = [];
  const THREE = three(triangulate);
  const batching = loadModule(read('batching.js'), { imports: {
    'three/webgpu': THREE, 'three/addons/utils/BufferGeometryUtils.js': { mergeGeometries() {} }, './polygon.js': polygon
  } });
  const { buildCityGrid, getStreetGroundHeight } = loadModule(read('city-grid.js'), { imports: {
    'three/webgpu': THREE, 'three/tsl': nodes, './bahrain-geodata.js': areaData(), './city-config.js': city, './polygon.js': polygon, './batching.js': batching,
    './tsl-materials.js': {
      ...Object.fromEntries(Object.entries(MATERIALS).map(([k, name]) => [`create${k}Material`, () => ({ name })])),
      ...Object.fromEntries(['tableNoise', 'tableNoiseFiltered', 'tableCell', 'bumpNormal', 'fadedDetail', 'weathered'].map((k) => [k, node])), PAVING, PAVING_SHIFT
    },
    './road-paint.js': { createRoadPaintChunkBuilder: () => ({ strip3D: (...args) => strips.push(args) }) }
  } });
  const scene = new Group();
  const result = buildCityGrid(scene);
  const triangles = [];
  for (const mesh of result.group.children) {
    if (mesh.name === 'Sea') continue;
    const { attributes: { position, normal }, index, boundingSphere } = mesh.geometry;
    assert.ok([...position.array, ...normal.array].every(Number.isFinite));
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [...position.array.slice(index.array[i + k] * 3, index.array[i + k] * 3 + 3)]);
      const n = [...normal.array.slice(index.array[i] * 3, index.array[i] * 3 + 3)];
      const e = b.map((v, k) => v - a[k]), f = c.map((v, k) => v - a[k]);
      const w = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
      const area = Math.hypot(...w) / 2;
      if (area < 1e-9) continue;
      for (const p of [a, b, c]) assert.ok(Math.hypot(...p.map((v, k) => v - boundingSphere.center[k])) <= boundingSphere.radius + 1e-6);
      triangles.push({ material: mesh.material.name, a, b, c, n, area, facing: (w[0] * n[0] + w[1] * n[1] + w[2] * n[2]) / (2 * area) });
    }
  }
  return { ...result, scene, strips, triangles, getStreetGroundHeight };
}

const rect = (minX, maxX, minZ, maxZ) => [{ x: minX, z: minZ }, { x: maxX, z: minZ }, { x: maxX, z: maxZ }, { x: minX, z: maxZ }];
const near = (value, expected, tolerance, message) => assert.ok(Math.abs(value - expected) <= tolerance, `${message ?? ''} ${value}, not ${expected}`);

// Land on the west side of a zone of 400 x 300 m, up to a shore at x = 150, a square lagoon in it, an island from x = 200
// on, a bridge between them at z 100 to 112 and a jetty at z 200. The blocks: an L, one in two halves, one on the island.
function smallCity() {
  const { polygonBounds } = polygon, zones = polygon.boxLookups([{ minX: 0, maxX: 400, minZ: 0, maxZ: 300 }]);
  const block = (id, kind, poly, paving) => ({ id, kind, poly, paving, area: polygonArea(poly), ...polygonBounds(poly) });
  const L = [[20, 20], [140, 20], [140, 60], [60, 60], [60, 90], [20, 90]].map(([x, z]) => ({ x, z }));
  const inL = [[20.25, 20.25], [139.75, 20.25], [139.75, 59.75], [59.75, 59.75], [59.75, 89.75], [20.25, 89.75]].map(([x, z]) => ({ x, z }));
  const BLOCKS = [
    block(0, 'block', L, [inL]),
    block(1, 'block', rect(20, 50, 220, 280), [rect(20.25, 49.75, 220.25, 279.75)]),
    block(2, 'block', rect(50, 90, 220, 280), [rect(50.25, 89.75, 220.25, 279.75)]),
    block(3, 'park', rect(230, 300, 50, 250), [rect(230.25, 299.75, 50.25, 249.75)]),
    block(4, 'pier', rect(150, 180, 200, 203), [rect(150.25, 179.75, 200.25, 202.75)])
  ];
  const GROUNDS = [['dirt', rect(23, 137, 23, 57)], ['grass', rect(233, 297, 53, 247)], ['parking', rect(53, 87, 223, 277)], ['paved', rect(23, 47, 223, 277)]]
    .map(([kind, poly]) => ({ kind, poly }));
  const lagoon = rect(100, 120, 140, 160);
  const west = rect(0, 150, 0, 300), island = rect(200, 320, 30, 270), deck = rect(150, 200, 100, 112);
  const outer = [[0, 0], [150, 0], [150, 100], [200, 100], [200, 30], [320, 30], [320, 270], [200, 270], [200, 112], [150, 112],
    [150, 199.6], [180.4, 199.6], [180.4, 203.4], [150, 203.4], [150, 300], [0, 300]].map(([x, z]) => ({ x, z }));
  const GROUND = [{ outer, holes: [lagoon, rect(149, 150.5, 105, 106)] }]; // the second hole: a slip in the roadway
  return {
    SIDEWALK_HEIGHT: 0.22, WATER_LEVEL: -2.2, nearestZone: zones.nearest, onZoneBorder: zones.onBorder, beachAt: () => null,
    LAND: [{ outer: west, holes: [lagoon] }, { outer: island, holes: [] }], DECKS: [{ outer: deck, holes: [] }], GROUND, DRAWN: GROUND, BLOCKS, GROUNDS,
    onGround: (x, z, margin = 0) => pointInPolygon(outer, x, z) && !pointInPolygon(lagoon, x, z) ||
      margin < 0 && outer.some((p, i) => distToSegment(x, z, p.x, p.z, outer[(i + 1) % outer.length].x, outer[(i + 1) % outer.length].z) <= -margin),
    blockAt: (x, z) => BLOCKS.find((b) => pointInPolygon(b.poly, x, z)) ?? null,
    groundKindAt: (x, z) => GROUNDS.find((g) => pointInPolygon(g.poly, x, z))?.kind ?? null,
    districtOf: (x) => ({ kind: x > 200 ? 'waterfront' : 'old' })
  };
}

test('the surfaces of a small city cover its outlines exactly and face up and out', () => {
  const city = smallCity();
  const { triangles, group, scene, sidewalks, footprints, colliders, strips, getStreetGroundHeight } = build(city, triangulateShape);
  const top = (material, y) => triangles.filter((t) => t.material === material && t.n[1] > 0.99 && Math.abs(t.a[1] - y) < 1e-9)
    .reduce((sum, t) => sum + t.area, 0);
  assert.equal(group.name, 'CityGrid');
  assert.deepEqual(scene.children, [group]);
  for (const t of triangles) assert.ok(t.facing > 0.999, `${t.material} at ${t.a} faces ${t.facing}`);

  // the roadway: everything but the lagoon; the slip in it is filled
  near(top('asphalt', 0), polygonArea(city.GROUND[0].outer) - 400, 1e-6, 'asphalt');
  // kerbs: the ring round each paving; where the two halves of a block meet, paving lies on it
  const paving = city.BLOCKS.slice(0, 4).reduce((sum, b) => sum + polygonArea(b.paving[0]), 0);
  const kerbs = city.BLOCKS.slice(0, 4).reduce((sum, b) => sum + b.area, 0) - paving;
  near(top('sidewalk', 0.22), paving, 1e-6, 'paving');
  near(top('sidewalk', 0.226), 2 * 0.26 * 60, 1e-6, 'paving where the halves meet');
  near(top('curb', 0.22), kerbs, 1e-6, 'kerbs');
  const walls = triangles.filter((t) => t.material === 'curb' && t.n[1] === 0);
  near(walls.reduce((sum, t) => sum + t.area, 0), (380 + (180 - 60) + (200 - 60) + 540) * 0.24, 1e-6, 'kerb faces');
  assert.ok(!walls.some((t) => [t.a, t.b, t.c].every((p) => p[0] === 50)), 'no kerb between the halves');
  // on the blocks: bare and grown ground a little above the paving, nothing extra for paved yards
  near(triangles.filter((t) => t.n[1] > 0.99 && t.material === undefined && t.a[1] > 0.22 && t.a[1] < 0.24).reduce((s, t) => s + t.area, 0), 114 * 34, 1e-6);
  near(top('lawn', 0.233), 64 * 194, 1e-6, 'lawn');
  near(top('asphalt', 0.23), 34 * 54, 1e-6, 'parking');

  assert.equal(footprints.length, 0);
  assert.deepEqual(plain(sidewalks.map((s) => [s.minX, s.maxX, s.minZ, s.maxZ, s.curb, s.block.id])),
    city.BLOCKS.map((b) => [b.minX, b.maxX, b.minZ, b.maxZ, true, b.id]));
  assert.ok(sidewalks.every((s, i) => s.polygon === city.BLOCKS[i].poly));
  assert.deepEqual([[30, 30], [5, 5], [170, 106], [110, 150], [160, 50]].map((p) => getStreetGroundHeight(...p)), [0.22, 0, 0, -2.2, -2.2]);

  // the bridge: a wall along either side of the deck and none across the road
  assert.equal(colliders.length, 2);
  for (const [c, z] of [[colliders.find((k) => k.maxZ < 106), 100], [colliders.find((k) => k.minZ > 106), 112]]) {
    assert.ok(c.minZ < z && c.maxZ > z && c.maxZ - c.minZ < 0.5);
    assert.ok(c.minX > 149 && c.minX < 152 && c.maxX > 198 && c.maxX < 201);
    assert.deepEqual([c.minY, c.maxY], [0, 0.9]);
    assert.ok(pointInPolygon(c.polygon.outer, 175, z) && c.polygon.holes.length === 0);
  }
  // rows of bays: whole ones, inside the lot
  assert.ok(strips.length >= 3);
  for (const [ax, y, az, bx, , bz, w, , period, duty] of strips) {
    assert.deepEqual([w, period, y > 0.23], [5, 2.5, true]);
    near(duty * period, 0.1, 1e-9);
    const l = Math.hypot(bx - ax, bz - az), sx = (az - bz) / l * 2.5, sz = (bx - ax) / l * 2.5;
    near(((l - 0.2) / 2.5) % 1, 0, 1e-6);
    for (const [x, z] of [[ax + sx, az + sz], [ax - sx, az - sz], [bx + sx, bz + sz], [bx - sx, bz - sz]]) {
      assert.ok(x > 52.8 && x < 87.2 && z > 222.8 && z < 277.2, `a bay outside the lot at ${x}, ${z}`);
    }
  }
});

test('pavements are laid along their block, in blocks inland and in pale tiles by the water', () => {
  const { group } = build(smallCity(), triangulateShape);
  const uvs = new Map(); // 'x,z' -> [u, v] of each corner of the paving
  for (const mesh of group.children) {
    if (mesh.material?.name !== 'sidewalk') continue;
    const { position, uv } = mesh.geometry.attributes;
    assert.equal(uv.count, position.count, 'every corner has its place in the pattern');
    for (let i = 0; i < uv.count; i++) uvs.set(`${position.array[i * 3]},${position.array[i * 3 + 2]}`, [uv.array[i * 2], uv.array[i * 2 + 1]]);
  }
  const kindAt = (x, z) => Math.floor(uvs.get(`${x},${z}`)[0] / PAVING_SHIFT + 0.5);
  assert.equal(kindAt(20.25, 20.25), PAVING.red);
  assert.equal(kindAt(230.25, 50.25), PAVING.tiles, 'a park on the island');
  // metres stay metres, along the block's longest side (x for the L, z on the island) and across it
  const step = (a, b) => uvs.get(b).map((v, k) => Math.abs(v - uvs.get(a)[k]));
  step('20.25,20.25', '139.75,20.25').forEach((v, k) => near(v, [119.5, 0][k], 1e-9));
  step('230.25,50.25', '230.25,249.75').forEach((v, k) => near(v, [199.5, 0][k], 1e-9));
});

test('quays stand along the water, under the bridge too, and not where the land goes on', () => {
  const { triangles } = build(smallCity(), triangulateShape);
  const feet = triangles.filter((t) => t.material === undefined && Math.abs(t.n[1]) < 0.2 && Math.min(t.a[1], t.b[1], t.c[1]) < -3);
  const wallNear = (x, z) => feet.some((t) => [[t.a, t.b], [t.b, t.c], [t.c, t.a]].some(([p, q]) => distToSegment(x, z, p[0], p[2], q[0], q[2]) < 0.7));
  for (const [x, z] of [[150, 50], [150, 250], [260, 30], [320, 150], [110, 140], [100, 150]]) assert.ok(wallNear(x, z), `shore at ${x}, ${z}`);
  assert.ok(wallNear(150, 106) && wallNear(200, 106), 'the ends of the bridge');
  assert.ok(wallNear(150, 201.5), 'the root of the jetty');
  for (const [x, z] of [[0, 150], [75, 0], [75, 300]]) assert.ok(!wallNear(x, z), `the zone's border at ${x}, ${z}`);
  // the bridge (its parapets hang over the edges) and the jetty have an underside
  const below = triangles.filter((t) => t.n[1] < -0.99);
  near(below.filter((t) => t.a[1] === -0.9 && t.a[2] > 99.99 && t.a[2] < 112.01).reduce((sum, t) => sum + t.area, 0), 600 + 2 * 50 * 0.7, 2);
  assert.ok(below.some((t) => t.a[1] === -0.55));
});

test('along a beach the ground just ends: no quay, no rubble, no kerb', () => {
  const city = smallCity(), sand = rect(290, 321, 60, 240);
  city.beachAt = (x, z, reach = 0) => (x > 290 - reach && x < 320 + reach && z > 60 - reach && z < 240 + reach ? { outer: sand } : null);
  // the park on the island reaches the shore there
  const [park] = city.BLOCKS.filter((b) => b.kind === 'park');
  Object.assign(park, { poly: rect(230, 320, 50, 250), paving: [rect(230.25, 319.75, 50.25, 249.75)], maxX: 320 });
  const { triangles } = build(city, triangulateShape);
  const upright = (material, x, z) => triangles.some((t) => t.material === material && Math.abs(t.n[1]) < 0.5 &&
    [[t.a, t.b], [t.b, t.c], [t.c, t.a]].some(([p, q]) => distToSegment(x, z, p[0], p[2], q[0], q[2]) < 0.7));
  const quayNear = (x, z) => triangles.some((t) => t.material === undefined && Math.min(t.a[1], t.b[1], t.c[1]) < -3 && Math.abs(t.n[1]) < 0.9 &&
    [[t.a, t.b], [t.b, t.c], [t.c, t.a]].some(([p, q]) => distToSegment(x, z, p[0], p[2], q[0], q[2]) < 5.5));
  for (const z of [80, 150, 220]) {
    assert.ok(!quayNear(320, z), `a wall on the beach at ${z}`);
    assert.ok(!upright('curb', 320, z), `a kerb on the beach at ${z}`);
  }
  assert.ok(quayNear(320, 32) && quayNear(260, 30), 'the quay goes on beside it');
  assert.ok(upright('curb', 230, 150), 'and so does the kerb');
});

test('the real shore: parapets on both sides of every bridge, off its roadway', async () => {
  const { loadArea } = await import('../js/bahrain-geodata.js');
  for (const area of ['marassi', 'manama']) {
    await loadArea(area);
    await checkShore(area === 'manama');
  }
});

async function checkShore(all) {
  const city = await import('../js/city-config.js');
  const { GEO } = await import('../js/bahrain-geodata.js');
  const { colliders, sidewalks, strips, getStreetGroundHeight } = build(city, () => []);
  assert.equal(sidewalks.length, city.BLOCKS.length);

  const edgeDistance = (ring, x, z) => Math.min(...ring.map((p, i) => distToSegment(x, z, p.x, p.z, ring[(i + 1) % ring.length].x, ring[(i + 1) % ring.length].z)));
  for (const { outer } of city.DECKS) {
    const beside = colliders.filter((c) => c.polygon.outer.some((p) => edgeDistance(outer, p.x, p.z) < 0.6));
    assert.ok(beside.length >= 2, `a bridge at ${outer[0].x}, ${outer[0].z} has ${beside.length} parapets`);
  }
  const { nodes, links, names } = GEO.roadGraph;
  let checked = 0;
  for (const [a, b, name, width, , , inner] of links) {
    const pts = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [ax, az, bx, bz] = pts.slice(i, i + 4);
      for (let s = 0, n = Math.ceil(Math.hypot(bx - ax, bz - az) / 2); s <= n; s++) {
        const x = ax + (bx - ax) * s / n, z = az + (bz - az) * s / n;
        for (const c of colliders) {
          if (x < c.minX - 8 || x > c.maxX + 8 || z < c.minZ - 8 || z > c.maxZ + 8) continue;
          checked++;
          const ring = c.polygon.outer;
          assert.ok(!pointInPolygon(ring, x, z) && edgeDistance(ring, x, z) > width / 2 - 0.3, `a parapet on ${names[name]} at ${x}, ${z}`);
        }
      }
    }
  }
  if (all && city.DECKS.length) assert.ok(checked > 1000, `${checked} looked at`);

  if (all) assert.ok(strips.length > 200, `${strips.length} rows of bays`);
  for (const [ax, , az, bx, , bz] of strips) assert.equal(city.groundKindAt((ax + bx) / 2, (az + bz) / 2), 'parking');
  for (const b of city.BLOCKS.slice(0, 200)) assert.equal(getStreetGroundHeight(b.poly[0].x + (b.paving[0][0].x - b.poly[0].x) * 2, b.poly[0].z + (b.paving[0][0].z - b.poly[0].z) * 2), 0.22);
  assert.equal(getStreetGroundHeight(-1000, -1300), city.WATER_LEVEL);
  assert.equal(getStreetGroundHeight(nodes[0], nodes[1]), 0);
}

test('splitByGrid cuts triangles into cells without gaps, and neighbours at the same points', () => {
  const a = { x: -31.7, z: 12.9 }, b = { x: 411.3, z: 77.1 }, c = { x: 95.2, z: 390.4 }, d = { x: 500.5, z: 401.7 };
  const cut = (triangle) => {
    const pieces = [];
    polygon.splitByGrid(triangle, 64, (piece) => pieces.push(piece));
    for (const piece of pieces) {
      const { minX, maxX, minZ, maxZ } = polygon.polygonBounds(piece);
      assert.equal(Math.floor(minX / 64), Math.ceil(maxX / 64) - 1);
      assert.equal(Math.floor(minZ / 64), Math.ceil(maxZ / 64) - 1);
    }
    near(pieces.reduce((sum, p) => sum + polygonArea(p), 0), polygonArea(triangle), 1e-6);
    return pieces;
  };
  const onEdge = (pieces) => [...new Set(pieces.flat().filter((p) => distToSegment(p.x, p.z, b.x, b.z, c.x, c.z) < 1e-9).map((p) => `${p.x},${p.z}`))].sort();
  const shared = onEdge(cut([a, b, c]));
  assert.ok(shared.length > 8);
  assert.deepEqual(onEdge(cut([d, c, b])), shared);
  const small = [{ x: 1, z: 1 }, { x: 5, z: 1 }, { x: 1, z: 9 }];
  polygon.splitByGrid(small, 64, (piece) => assert.equal(piece, small));
});

test('offsetOutline moves outlines outward with mitred corners', () => {
  assert.deepEqual(plain(polygon.offsetOutline(rect(0, 10, 0, 6), 1)), rect(-1, 11, -1, 7));
  assert.deepEqual(plain(polygon.offsetOutline(rect(0, 10, 0, 6), -1)), rect(1, 9, 1, 5));
  assert.deepEqual(plain(polygon.offsetOutline([{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 5 }], 1, false)), [{ x: 0, z: -1 }, { x: 11, z: -1 }, { x: 11, z: 5 }]);
  const spike = polygon.offsetOutline([{ x: 0, z: 0 }, { x: 100, z: 1 }, { x: 0, z: 2 }], 1);
  assert.ok(Math.hypot(spike[1].x - 100, spike[1].z - 1) <= 2.01);
});
