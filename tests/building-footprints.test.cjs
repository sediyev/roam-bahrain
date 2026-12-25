const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData } = require('./helpers/areas.cjs');

class Attribute {
  constructor(array, itemSize) { this.array = Float32Array.from(array); this.itemSize = itemSize; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; }
  setIndex(value) { this.index = value; }
  computeBoundingSphere() { this.bounded = true; }
}
class Mesh {
  constructor(geometry, material) { Object.assign(this, { geometry, material, userData: {} }); }
}
const signedArea = points => points.reduce((sum, p, i) => {
  const next = points[(i + 1) % points.length];
  return sum + p.x * next.y - next.x * p.y;
}, 0) / 2;
let triangulations;
const THREE = {
  Vector2: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    equals(p) { return this.x === p.x && this.y === p.y; }
  },
  Group: class { constructor() { this.children = []; } add(child) { this.children.push(child); } },
  BufferGeometry: Geometry, Float32BufferAttribute: Attribute, Mesh,
  Uint8BufferAttribute: class { constructor(array, itemSize, normalized) { this.array = Uint8Array.from(array); Object.assign(this, { itemSize, normalized }); } },
  Vector4: class { constructor(...v) { this.values = v; } },
  Color: class {
    constructor(hex) { [this.r, this.g, this.b] = [16, 8, 0].map(s => ((hex >> s & 255) / 255) ** 2.2); }
    setRGB(r, g, b) { return Object.assign(this, { r, g, b }); }
  },
  ShapeUtils: {
    isClockWise: points => signedArea(points) < 0,
    triangulateShape(outer, holes) {
      triangulations.push({ outer, holes });
      // Fixtures are convex; Three's triangulator returns counterclockwise indices, including for clockwise input.
      return holes.length ? [] : Array.from({ length: outer.length - 2 }, (_, i) => [0, i + 2, i + 1]);
    }
  }
};
const collision = loadModule(readFileSync(join(__dirname, '../js/building-collision.js'), 'utf8'));
const styles = loadModule(readFileSync(join(__dirname, '../js/building-styles.js'), 'utf8'));
const WALL_KINDS = { shop: 0, front: 1, side: 2, rear: 3, lotLine: 4 };
const polygons = loadModule(readFileSync(join(__dirname, '../js/polygon.js'), 'utf8'));
const signs = loadModule(readFileSync(join(__dirname, '../js/shop-signs.js'), 'utf8'),
  { imports: { './bahrain-geodata.js': areaData(), './shop-geodata.js': { SHOP_NAMES: [], SHOP_PLACES: [] } } });
const details = loadModule(readFileSync(join(__dirname, '../js/building-details.js'), 'utf8'), {
  imports: { './building-collision.js': collision, './building-styles.js': styles, './polygon.js': polygons,
    './shop-signs.js': signs, './tsl-materials.js': { WALL_KINDS } }
});
// Its data and layout; the shaders are not built here
const facades = loadModule(readFileSync(join(__dirname, '../js/facade-materials.js'), 'utf8'), {
  imports: { 'three/webgpu': THREE, 'three/tsl': { Fn: () => () => null }, './building-styles.js': styles,
    './random.js': loadModule(readFileSync(join(__dirname, '../js/random.js'), 'utf8')), './tsl-materials.js': { WALL_KINDS } }
});
const { STYLE } = styles;
const { createBuildingFootprints } = loadModule(readFileSync(join(__dirname, '../js/building-footprints.js'), 'utf8'), {
  imports: { 'three/webgpu': THREE, './tsl-materials.js': { WALL_KINDS }, './facade-materials.js': facades,
    './building-collision.js': collision, './building-details.js': details }
});
const p = (x, z) => ({ x, z });
const square = (x = 0) => [p(x, 0), p(x + 10, 0), p(x + 10, 10), p(x, 10)];
// The walls of a building whose every side faces a street, as building-details.js streetWalls describes them
const streetWalls = (polygons, kind) => new Map(polygons.flatMap(({ outer }) => outer.map((a, i) => {
  const c = outer[(i + 1) % outer.length];
  return [details.wallKey(a.x, a.z, c.x, c.z), { kind, awning: kind === WALL_KINDS.shop, area: 1 }];
})));
// Storeys of 3.5 m over a ground floor up to 3.8
const facade = { design: 1, paint: { r: 1, g: 0.25, b: 0.04 }, ground: 3.8,
  storey: 3.5, parapet: 0.9, bay: 3 };
const record = (outer, extra = {}) => {
  const b = { polygons: [{ outer, holes: [] }], height: 60, seed: 123, tone: 0.75, facade, ...extra };
  b.walls = streetWalls(b.polygons, WALL_KINDS.shop);
  const points = b.polygons.flatMap(p => p.outer);
  b.cx = (Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2;
  b.cz = (Math.min(...points.map(p => p.z)) + Math.max(...points.map(p => p.z))) / 2;
  return b;
};
const build = (records, getNeighbours) => {
  triangulations = [];
  return createBuildingFootprints([{ material: {}, records, getNeighbours }]);
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, `${actual} != ${expected}`);

test('arbitrary wall angles preserve dimensions, outward normals and facade attributes', () => {
  const angle = 0.43, c = Math.cos(angle), s = Math.sin(angle);
  const outer = square().map(({ x, z }) => p(x * c - z * s, x * s + z * c));
  const source = record(outer), saved = JSON.stringify(source);
  const mesh = build([source]).children[0], attrs = mesh.geometry.attributes;
  assert.equal(JSON.stringify(source), saved, 'winding normalization must not mutate map geometry');
  const cx = 5 * c - 5 * s, cz = 5 * s + 5 * c;
  for (let i = 0; i < 16; i += 4) {
    const a = attrs.position.array.slice(i * 3, i * 3 + 3);
    const b = attrs.position.array.slice((i + 1) * 3, (i + 1) * 3 + 3);
    const n = attrs.normal.array.slice(i * 3, i * 3 + 3);
    close(Math.hypot(b[0] - a[0], b[2] - a[2]), 10);
    close(a[1], 0.22);
    close(attrs.position.array[(i + 2) * 3 + 1], 60.22);
    assert.ok(n[0] * (a[0] - cx) + n[2] * (a[2] - cz) > 0, 'wall normal faces outside');
    const axis = Math.abs(n[0]) >= Math.abs(n[2]) ? 2 : 0;
    const u0 = attrs.facadeWall.array[i * 3], u1 = attrs.facadeWall.array[(i + 1) * 3];
    assert.ok((b[axis] - a[axis]) * (u1 - u0) > 0, 'window U follows the interior-map tangent');
    for (let j = i; j < i + 4; j++) {
      [10, 60, 60, 123.7].forEach((v, k) => close(attrs.box.array[j * 4 + k], v));
      close(attrs.facadeWall.array[j * 3 + 1], j < i + 2 ? 60 : 0);
      // Three whole bays, the storeys and the parapet; the colour as square roots, and the design
      [3, 3.8, 3.5, 0.9].forEach((v, k) => close(attrs.facadeGrid.array[j * 4 + k], v));
      assert.deepEqual([...attrs.facadePaint.array.slice(j * 4, j * 4 + 4)], [255, 128, 51, facade.design]);
    }
  }
  assert.equal(mesh.geometry.index.length, 30, 'eight wall triangles and two roof triangles share one mesh');
  assert.equal(mesh.castShadow, true);
  assert.equal(mesh.receiveShadow, true);
});

test('courtyard walls face the hole and pass the hole to roof triangulation', () => {
  const hole = [p(3, 3), p(7, 3), p(7, 7), p(3, 7)];
  const group = build([record([], { polygons: [{ outer: square().reverse(), holes: [hole.reverse()] }] })]);
  const attrs = group.children[0].geometry.attributes;
  for (let i = 16; i < 32; i++) {
    const x = attrs.position.array[i * 3], z = attrs.position.array[i * 3 + 2];
    const nx = attrs.normal.array[i * 3], nz = attrs.normal.array[i * 3 + 2];
    assert.ok(nx * (5 - x) + nz * (5 - z) > 0, 'courtyard wall normal faces the void');
    assert.equal(attrs.facadeWall.array[i * 3 + 2], WALL_KINDS.rear);
  }
  assert.ok(signedArea(triangulations[0].outer) < 0);
  assert.ok(signedArea(triangulations[0].holes[0]) > 0);
});

test('roof and wall triangle winding matches their normals, including closed rings', () => {
  const outer = square();
  outer.push(outer[0]);
  const mesh = build([record(outer)]).children[0], geometry = mesh.geometry;
  const positions = geometry.attributes.position.array, normals = geometry.attributes.normal.array;
  const indices = geometry.index;
  assert.equal(positions.length / 3, 20, 'four wall quads and four roof corners');
  let roofArea = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const u = [0, 1, 2].map(k => positions[b + k] - positions[a + k]);
    const v = [0, 1, 2].map(k => positions[c + k] - positions[a + k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(n.reduce((sum, value, k) => sum + value * normals[a + k], 0) > 0);
    if (normals[a + 1] === 1) { roofArea += n[1] / 2; close(positions[a + 1], 60.22); }
  }
  close(roofArea, 100);
});

const reserve = b => {
  const points = b.polygons.flatMap(p => p.outer);
  return { polygons: b.polygons, height: b.height + 0.22,
    x0: Math.min(...points.map(p => p.x)), x1: Math.max(...points.map(p => p.x)),
    z0: Math.min(...points.map(p => p.z)), z1: Math.max(...points.map(p => p.z)) };
};
const wallKinds = mesh => Array.from({ length: 4 }, (_, i) => mesh.geometry.attributes.facadeWall.array[i * 12 + 2]);

test('non-retail fronts keep their own treatment without changing courtyards or party walls', () => {
  const b = record(square(), { polygons: [{ outer: square(), holes: [[p(3, 3), p(7, 3), p(7, 7), p(3, 7)]] }] });
  const neighbours = () => [reserve(record(square(10), { height: 12 }))];
  const retail = build([b], neighbours).children[0].geometry;
  const residential = build([{ ...b, walls: streetWalls(b.polygons, WALL_KINDS.front) }], neighbours).children[0].geometry;
  for (let i = 0; i < 32; i++) {
    const kind = retail.attributes.facadeWall.array[i * 3 + 2];
    assert.equal(residential.attributes.facadeWall.array[i * 3 + 2], kind === 0 ? 1 : kind);
  }
  assert.deepEqual(residential.attributes.position.array, retail.attributes.position.array);
  assert.deepEqual(residential.index, retail.index);
});

test('only the walls on a street have shops or a front: the others are plain sides, whichever way the ring winds', () => {
  for (const outer of [square(), square().reverse()]) {
    const b = record(outer);
    b.walls = new Map([[details.wallKey(0, 0, 10, 0), { kind: WALL_KINDS.shop }], [details.wallKey(10, 10, 10, 0), { kind: WALL_KINDS.front }]]);
    const attrs = build([b]).children[0].geometry.attributes, kinds = {};
    for (let i = 0; i < 16; i += 4) {
      const nx = attrs.normal.array[i * 3], nz = attrs.normal.array[i * 3 + 2];
      kinds[`${Math.round(nx)},${Math.round(nz)}`] = attrs.facadeWall.array[i * 3 + 2];
    }
    assert.deepEqual(kinds, { '0,-1': WALL_KINDS.shop, '1,0': WALL_KINDS.front, '0,1': WALL_KINDS.side, '-1,0': WALL_KINDS.side });
  }
  const { walls, ...unmapped } = record(square());
  assert.deepEqual(wallKinds(build([unmapped]).children[0]), Array(4).fill(WALL_KINDS.side));
});

test('adjoining masonry walls are blank above lower roofs without adding triangles', () => {
  for (const angle of [0, 0.4]) for (const reversed of [false, true]) {
    const rotate = points => points.map(({ x, z }) => p(x * Math.cos(angle) - z * Math.sin(angle), x * Math.sin(angle) + z * Math.cos(angle)));
    const outer = rotate(square());
    if (reversed) outer.reverse();
    const b = record(outer), neighbour = record(rotate(square(10)), { height: 12 });
    const mesh = build([b], () => [reserve(b), reserve(neighbour)]).children[0];
    assert.equal(wallKinds(mesh).filter(k => k === WALL_KINDS.lotLine).length, 1);
    assert.equal(wallKinds(mesh).filter(k => k === WALL_KINDS.shop).length, 3);
    const attrs = mesh.geometry.attributes;
    for (let i = 0; i < 16; i++) if (attrs.facadeWall.array[i * 3 + 2] === WALL_KINDS.lotLine) close(attrs.box.array[i * 4 + 2], 48);
    assert.equal(mesh.geometry.index.length, 30);
  }
});

test('partial contacts and architectural props do not remove street-facing windows', () => {
  const b = record(square());
  const corner = record([p(10, 0), p(20, 0), p(20, 2), p(10, 2)]);
  const prop = { ...reserve(record(square(10))), height: 0 };
  const mesh = build([b], () => [reserve(b), reserve(corner), prop]).children[0];
  assert.deepEqual(wallKinds(mesh), [0, 0, 0, 0]);
  assert.deepEqual(wallKinds(build([b]).children[0]), [0, 0, 0, 0], 'materials without party-wall classification keep their facade');
  const tower = record(square(), { height: 120 });
  assert.deepEqual(wallKinds(build([tower], () => [reserve(record(square(10)))]).children[0]), [0, 0, 0, 0]);
});

test('party-wall sign clearance uses the tallest neighbor and leaves courtyard windows', () => {
  const b = record(square(), { polygons: [{ outer: square(), holes: [[p(3, 3), p(7, 3), p(7, 7), p(3, 7)]] }] });
  const low = record([p(10, 0), p(20, 0), p(20, 5), p(10, 5)], { height: 12 });
  const high = record([p(10, 5), p(20, 5), p(20, 10), p(10, 10)], { height: 24 });
  const court = record([p(3, 3), p(7, 3), p(7, 7), p(3, 7)], { height: 10 });
  const attrs = build([b], () => [reserve(low), reserve(high), reserve(court)]).children[0].geometry.attributes;
  let blankVertices = 0;
  for (let i = 0; i < 16; i++) if (attrs.facadeWall.array[i * 3 + 2] === WALL_KINDS.lotLine) {
    close(attrs.box.array[i * 4 + 2], 36);
    blankVertices++;
  }
  assert.equal(blankVertices, 4);
  for (let i = 16; i < 32; i++) assert.equal(attrs.facadeWall.array[i * 3 + 2], WALL_KINDS.rear);
});

test('shop walls draw their ground floor with the storefront material, read left to right from the street', () => {
  const shopMaterial = {}, facadeMaterial = {}, otherMaterial = {};
  const b = record(square(), { polygons: [{ outer: square(), holes: [[p(3, 3), p(7, 3), p(7, 7), p(3, 7)]] }] });
  const neighbour = record([p(10, 0), p(20, 0), p(20, 10), p(10, 10)], { height: 12 });
  const across = record(square(30), { facade: { ...facade, ground: 3.5 } });
  triangulations = [];
  const group = createBuildingFootprints([
    { material: facadeMaterial, records: [b], getNeighbours: () => [reserve(neighbour)] },
    { material: otherMaterial, records: [across] }
  ], shopMaterial);
  const shops = group.children.filter(mesh => mesh.material === shopMaterial);
  const walls = group.children.find(mesh => mesh.material === facadeMaterial).geometry.attributes;
  assert.equal(group.children.length, 3, 'one facade mesh per material and cell, one storefront mesh per cell');
  assert.equal(shops.length, 1);
  assert.equal(shops[0].renderOrder, -1, 'shop floors draw first and hide the walls behind them');
  assert.equal(shops[0].castShadow, true);
  const shop = shops[0].geometry.attributes;
  // The fronts themselves (part 0; the sign boards standing out from them are the rest of the mesh): three of b's walls
  // are shops (its party wall and courtyard keep their whole facade), then the other building's four, which end at its
  // own storey height
  const fronts = [];
  for (let v = 0; v < shop.shopWall.array.length / 4; v += 4) if (shop.shopWall.array[v * 4 + 3] === 0) fronts.push(v);
  assert.equal(fronts.length, 7 * details.shopsAlong(10));
  close(shop.position.array[(fronts.at(-1) + 2) * 3 + 1], 3.5);
  for (let w = 0; w < 4; w++) {
    const kind = walls.facadeWall.array[w * 12 + 2], bottom = walls.position.array[w * 12 + 1];
    close(bottom, kind === 0 ? 3.8 : 0.22);
    close(walls.facadeWall.array[w * 12 + 1], 60.22 - bottom);
  }
  for (const first of fronts.slice(0, 3)) {
    const v = (k) => shop.position.array.slice((first + k) * 3, (first + k) * 3 + 3), wall = shop.shopWall.array.slice(first * 4, first * 4 + 16);
    close(v(0)[1], 0.22);
    close(v(2)[1], 3.8);
    const width = Math.hypot(v(1)[0] - v(0)[0], v(1)[2] - v(0)[2]);
    close(width, 10 / details.shopsAlong(10));
    close(wall[1], width);
    close(wall[0], 0);
    close(wall[4], width);
    close(wall[2], 3.8);
    // Seen from outside (looking against the normal), the wall's metres run to the right
    const n = shop.normal.array.slice(first * 3, first * 3 + 3), dx = v(1)[0] - v(0)[0], dz = v(1)[2] - v(0)[2];
    assert.ok(dx * n[2] - dz * n[0] > 0);
  }
});

test('each shop front knows who keeps it, as the canopy and the sign hung on it do', () => {
  const angle = 0.6, rotate = ({ x, z }) => p(x * Math.cos(angle) - z * Math.sin(angle), x * Math.sin(angle) + z * Math.cos(angle));
  const b = record([p(0, 0), p(37, 0), p(37, 23), p(0, 23)].map(rotate));
  const shopMaterial = {};
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    let state = seed * 7919;
    const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
    const awnings = [];
    details.addBuildingDetails(b, { awnings }, { rand, neighbours: [b], groundFloor: facade.ground });
    triangulations = [];
    const group = createBuildingFootprints([{ material: {}, records: [b] }], shopMaterial);
    const shop = group.children.find(mesh => mesh.material === shopMaterial).geometry.attributes;
    const quads = [];
    for (let q = 0; q < shop.position.array.length / 12; q++) {
      const v = k => shop.position.array.slice((q * 4 + k) * 3, (q * 4 + k) * 3 + 3);
      if (shop.shopWall.array[q * 16 + 3] === 0) {
        quads.push({ x: (v(0)[0] + v(1)[0]) / 2, z: (v(0)[2] + v(1)[2]) / 2, shop: Array.from(shop.shop.array.slice(q * 16, q * 16 + 4)) });
      } else {
        assert.deepEqual(Array.from(shop.shop.array.slice(q * 16, q * 16 + 4)), quads.at(-1).shop, 'the board of the same shop');
      }
    }
    // 37 m walls hold seven shops and 23 m walls five
    assert.equal(quads.length, 24);
    for (const a of awnings) {
      const wx = a.x - Math.cos(a.ry) * a.w / 2, wz = a.z + Math.sin(a.ry) * a.w / 2;
      const quad = quads.find(q => Math.hypot(q.x - wx, q.z - wz) < 1e-3);
      assert.ok(quad, 'it hangs over the middle of a shop front');
      assert.deepEqual(quad.shop, Array.from(new Float32Array([a.seed, a.sign, a.look, a.closes])));
      checked++;
    }
  }
  assert.ok(checked > 20, 'exercise actual canopies');
});

test('every building gets whole storeys up to its parapet, a colour of its style and bays that fit its walls', () => {
  for (const [name, style] of Object.entries(STYLE)) for (let height = 4; height <= 120; height += height < 40 ? 1 : 16) {
    for (const seed of [1, 77, 4211, -90321]) {
      const f = facades.facadeOf({ style, tint: seed & 7, height }, seed), top = height + 0.22;
      const upper = (top - f.parapet - f.ground) / f.storey;
      assert.ok(Math.abs(upper - Math.round(upper)) < 1e-6 && upper > -1e-6, `${name} of ${height} m: ${upper} storeys`);
      if (upper > 0.5) assert.ok(f.storey > 2.2 && f.storey < (style === STYLE.mosque ? 14 : 9), `${name} of ${height} m: storeys of ${f.storey} m`);
      assert.ok(f.ground - 0.22 > 2.2 && f.ground < top && f.parapet > 0);
      assert.ok([f.paint.r, f.paint.g, f.paint.b].every(v => v >= 0 && v <= 1) && f.design >= 0 && f.design < facades.DESIGNS.length);
      assert.deepEqual(f, facades.facadeOf({ style, tint: seed & 7, height }, seed), 'the same on every visit');
    }
  }
  assert.equal(facades.baysAlong(1.5, 3), 0, 'no window in a wall too narrow for it');
  assert.equal(facades.baysAlong(2.5, 3), 1);
  assert.equal(facades.baysAlong(31, 3), 10);
});

test('neighbours of the same style and colour differ', () => {
  const looks = Array.from({ length: 40 }, (_, i) => facades.facadeOf({ style: STYLE.old, tint: 1, height: 9 }, i * 31));
  assert.ok(new Set(looks.map(f => f.design)).size >= 4);
  assert.equal(new Set(looks.map(f => f.bay.toFixed(2) + f.paint.r.toFixed(3))).size, 40);
});

test('landmarks are not drawn, curtain walls and rendered walls get a material each', () => {
  const buildings = Object.values(STYLE).map((style, i) => ({ style, tint: 0, height: 20, seed: i }));
  const [rendered, curtain] = facades.facadeBuckets(buildings, () => [], [{}, {}]).map(({ records }) => records.map(r => r.style).sort());
  assert.deepEqual([...curtain], [STYLE.glass, STYLE.dark, STYLE.silver].sort());
  assert.deepEqual([...rendered], Object.values(STYLE).filter(s => !curtain.includes(s) && s !== STYLE.landmark).sort());
});
