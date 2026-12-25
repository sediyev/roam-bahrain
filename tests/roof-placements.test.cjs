const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData } = require('./helpers/areas.cjs');

const load = (name, imports = {}) => loadModule(readFileSync(join(__dirname, `../js/${name}.js`), 'utf8'), { imports, filename: `${name}.js` });
const collision = load('building-collision'), polygon = load('polygon'), styles = load('building-styles');
const { STYLE } = styles;
const { boxCorners, wallKey } = load('building-details', { './building-collision.js': collision, './polygon.js': polygon,
  './building-styles.js': styles, './tsl-materials.js': { WALL_KINDS: {} },
  './shop-signs.js': load('shop-signs', { './bahrain-geodata.js': areaData(), './shop-geodata.js': { SHOP_NAMES: [], SHOP_PLACES: [] } }) });
const { placeFixtures, parapetStretches, containsBox, PARAPET_THICKNESS } = load('roof-placements', { './building-collision.js': collision,
  './polygon.js': polygon, './building-styles.js': styles, './building-details.js': { wallKey } });
const { Solids } = load('solids', { 'three/webgpu': {} });

const ring = (points) => points.map(([x, z]) => ({ x, z }));
const rect = (x, z, w, d = w) => ring([[x, z], [x + w, z], [x + w, z + d], [x, z + d]]);
const turned = (points, a) => points.map(({ x, z }) => ({ x: x * Math.cos(a) - z * Math.sin(a), z: x * Math.sin(a) + z * Math.cos(a) }));
const random = (seed) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const building = (outer, { holes = [], style = STYLE.old, height = 16, streets = true } = {}) => ({ height, style, polygons: [{ outer, holes }],
  walls: new Map(streets ? outer.map((a, i) => [wallKey(a.x, a.z, outer[(i + 1) % outer.length].x, outer[(i + 1) % outer.length].z), {}]) : []) });
const reserve = (b) => ({ polygons: b.polygons, height: b.height + 0.22 });
const place = (b, seed = 1, neighbours = [], street = () => ({ gap: 6, kind: 'residential' })) =>
  placeFixtures(b, { neighbours: [reserve(b), ...neighbours.map(reserve)], storey: 3.7, street, rand: random(seed * 104729) });
const ON_ROOF = ['rooms', 'frames', 'shades', 'tanks', 'dishes', 'chillers', 'laundry', 'units'];
const roofItems = (f) => ON_ROOF.flatMap((kind) => f[kind].filter((i) => i.y >= f.top).map((i) => ({ kind, ...i })));
const wallItems = (f) => [...f.balconies, ...f.bays, ...f.units.filter((i) => i.y < f.top)];
// A dish is round: any box of its size turns within it
const size = (i) => (i.kind === 'dishes' ? [i.w * 0.7, i.d * 0.7] : [i.w, i.d]);
const corners = (i) => boxCorners(i.x, i.z, ...size(i), Math.cos(i.ry), Math.sin(i.ry));
const overlaps = (p, i) => collision.polygonBoxOverlaps(p, i.x, i.z, size(i)[0] / 2 - 1e-6, size(i)[1] / 2 - 1e-6, Math.cos(i.ry), Math.sin(i.ry));
const shapes = [
  { outer: turned(rect(0, 0, 40), 0.6) },
  { outer: ring([[0, 0], [40, 0], [40, 14], [14, 14], [14, 40], [0, 40]]) },
  { outer: rect(0, 0, 40), holes: [rect(12, 12, 16)] }
];

test('parapets close all round any outline, courtyards included, with the wall on their outside', () => {
  for (const { outer, holes = [] } of shapes) for (const flip of [false, true]) {
    const shape = { outer: flip ? [...outer].reverse() : outer, holes: holes.map((h) => (flip ? [...h].reverse() : h)) };
    const stretches = parapetStretches(shape);
    assert.equal(stretches.length, outer.length + holes.flat().length);
    for (const s of stretches) {
      const next = stretches.find((t) => t.a === s.b);
      assert.ok(next, 'every stretch runs into another');
      assert.deepEqual({ ...next.ia }, { ...s.ib }, 'on the inside too');
      const mx = (s.a.x + s.b.x) / 2, mz = (s.a.z + s.b.z) / 2;
      assert.ok(!collision.polygonContains(shape, mx + s.nx * 0.01, mz + s.nz * 0.01), 'facing away from the building');
      for (const p of [s.ia, s.ib]) {
        const inset = -((p.x - s.a.x) * s.nx + (p.z - s.a.z) * s.nz);
        assert.ok(Math.abs(inset - PARAPET_THICKNESS) < 1e-9, 'as thick everywhere');
        assert.ok(collision.polygonContains(shape, p.x, p.z), 'on the roof');
      }
    }
  }
});

test('no parapet stands against the wall of a taller neighbour, and the ones beside it end at that wall', () => {
  const b = building(rect(0, 0, 20)), neighbour = building(rect(20, -5, 20, 30), { height: 24 });
  const { stretches } = place(b, 1, [neighbour]);
  assert.equal(stretches.length, 3);
  assert.ok(stretches.every((s) => s.nx < 0.5), 'the shared wall has none');
  const ends = stretches.flatMap((s) => [s.ia, s.ib]).filter((p) => p.x > 19);
  assert.equal(ends.length, 2);
  for (const p of ends) assert.equal(p.x, 20, 'closed against the neighbour');
  assert.equal(place(b, 1, [{ ...neighbour, height: 16 }]).stretches.length, 4, 'a neighbour of the same height hides nothing');
});

test('all that stands on a roof is carried by it, clear of the parapet and of each other', () => {
  let checked = 0;
  for (const shape of shapes) for (const style of [STYLE.villa, STYLE.old, STYLE.flats, STYLE.office, STYLE.hall]) {
    for (let seed = 1; seed <= 12; seed++) {
      const b = building(shape.outer, { ...shape, style }), f = place(b, seed);
      const items = roofItems(f);
      for (const [i, item] of items.entries()) {
        assert.ok(containsBox({ holes: [], ...shape }, item.x, item.z, ...size(item), Math.cos(item.ry), Math.sin(item.ry)), item.kind);
        for (const other of items.slice(i + 1)) {
          // Tanks may stand on a stair room
          const apart = item.kind !== 'dishes' && other.kind !== 'dishes' && (other.y >= item.y + item.h - 0.01 || item.y >= other.y + other.h - 0.01);
          assert.ok(apart || !overlaps({ outer: corners(item), holes: [] }, other), `${item.kind} and ${other.kind}`);
        }
        checked++;
      }
    }
  }
  assert.ok(checked > 500, 'exercise actual placements');
});

test('a courtyard smaller than the box that would cover it blocks the place', () => {
  const pierced = { outer: rect(0, 0, 40), holes: [rect(19.9, 19.9, 0.2)] };
  assert.equal(containsBox(pierced, 20, 20, 4, 4, 1, 0), false);
  assert.equal(containsBox(pierced, 10, 20, 4, 4, 1, 0), true);
  assert.equal(containsBox({ outer: rect(0, 0, 40), holes: [] }, 20, 20, 4, 4, 1, 0), true);
  assert.equal(containsBox({ outer: rect(0, 0, 40), holes: [] }, 39, 20, 4, 4, 1, 0), false);
});

test('roofs keep clear of a taller building that stands on them', () => {
  const taller = building(rect(20, 0, 40), { height: 40 });
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    for (const item of roofItems(place(building(rect(0, 0, 40), { style: STYLE.flats }), seed, [taller]))) {
      assert.equal(overlaps(taller.polygons[0], item), false);
      checked++;
    }
  }
  assert.ok(checked > 100);
});

test('what hangs on the walls is clear of the buildings, the traffic and the people', () => {
  const b = building(rect(0, 0, 40), { style: STYLE.flats }), across = building(rect(0, -2.4, 40, 1), { height: 8 });
  let units = 0, balconies = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const f = place(b, seed, [across]), hung = wallItems(f);
    for (const [i, item] of hung.entries()) {
      assert.ok(item.y >= 3, 'over the heads');
      assert.equal(overlaps(across.polygons[0], item) || overlaps(b.polygons[0], { ...item, x: item.x - Math.cos(item.ry) * -0.03, z: item.z - Math.sin(item.ry) * 0.03 }), false);
      for (const other of hung.slice(i + 1)) {
        if (other.y < item.y + item.h && item.y < other.y + other.h) assert.equal(overlaps({ outer: corners(item), holes: [] }, other), false);
      }
    }
    for (const item of [...f.balconies, ...f.bays]) {
      assert.ok(-Math.sin(item.ry) > -0.5, 'no balcony where there is no room for one opposite');
      balconies++;
    }
    units += f.units.filter((i) => i.y < f.top).length;
    // A street that passes right under them
    const tight = place(b, seed, [], () => ({ gap: 0.5, kind: 'through' }));
    for (const item of tight.balconies) assert.ok(item.y - 0.17 >= 3.5, 'high enough for a bus');
    for (const item of tight.bays) assert.ok(item.y - 0.1 * item.h >= 3.5, 'down to its brackets');
    // and none in the walls that face no street
    const back = place(building(rect(0, 0, 40), { style: STYLE.flats, streets: false }), seed);
    assert.equal(back.balconies.length + back.bays.length, 0);
  }
  assert.ok(units > 50 && balconies > 50);
});

test('units and balconies go with the storeys and bays of the facade', () => {
  const facade = { ground: 4.2, storey: 3.2, parapet: 0.8, bay: 3.5 };
  const b = { ...building(rect(0, 0, 40, 35), { style: STYLE.flats, height: 17.4 }), facade };
  let checked = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const f = place(b, seed);
    for (const item of f.balconies) {
      const floor = (item.y - facade.ground) / facade.storey;
      assert.ok(Math.abs(floor - Math.round(floor)) < 1e-9 && floor >= 0 && floor < 4, 'on one of the four upper floors');
      // The middle of a bay: the walls have 11 of 40 / 11 m and 10 of 3.5 m
      const onX = Math.abs(Math.sin(item.ry)) > 0.5, along = onX ? item.x / (40 / 11) : item.z / 3.5;
      assert.ok(Math.abs(along - Math.floor(along) - 0.5) < 1e-9, 'in front of a window');
      checked++;
    }
    for (const unit of wallItems(f)) assert.ok(unit.y + unit.h < f.top - facade.parapet, 'none in front of the parapet');
  }
  assert.ok(checked > 50);
});

test('a mosque has its dome over the hall and its minaret in a corner of the footprint', () => {
  for (const shape of shapes) {
    const b = building(shape.outer, { ...shape, style: STYLE.mosque, height: 9 }), { dome, minaret, merlons } = place(b);
    assert.ok(merlons);
    assert.ok(dome.r > 1.5 && minaret.size >= 1.9 && minaret.h > 9);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      assert.ok(collision.polygonContains(b.polygons[0], dome.x + Math.cos(a) * dome.r * 1.1, dome.z + Math.sin(a) * dome.r * 1.1));
    }
    assert.ok(containsBox(b.polygons[0], minaret.x, minaret.z, minaret.size, minaret.size, Math.cos(minaret.ry), Math.sin(minaret.ry)));
    assert.ok(Math.hypot(minaret.x - dome.x, minaret.z - dome.z) > dome.r + minaret.size / 2, 'beside each other');
  }
});

test('landmarks keep their own roofs, and sheds have nothing but an upstand', () => {
  const empty = (f) => Object.values(f).filter(Array.isArray).flat().length === 0;
  assert.ok(empty(place(building(rect(0, 0, 40), { style: STYLE.landmark }))));
  const shed = place(building(rect(0, 0, 3)));
  assert.equal(shed.stretches.length, 4);
  assert.ok(shed.parapet < 0.5 && empty({ ...shed, stretches: [] }));
});

test('the same building always gets the same fittings and keeps its outline', () => {
  const b = building(rect(0, 0, 60), { style: STYLE.flats }), original = JSON.stringify(b);
  assert.deepEqual(place(b, 7), place(b, 7));
  assert.notDeepEqual(place(b, 7), place(b, 8));
  assert.equal(JSON.stringify(b), original);
  for (const item of Object.values(place(b, 7)).filter(Array.isArray).flat()) {
    if ('ry' in item) assert.ok(Number.isFinite(item.x + item.y + item.z + item.ry + item.w + item.d + item.h));
  }
});

test('the faces of solids are wound for the side their normals point to', () => {
  const s = new Solids(4);
  s.box({ x: 1, y: 2, z: 3, w: 1, h: 2, d: 3, ry: 0.4 }, '+x -x +z -z +y -y');
  s.lathe(5, 5, [[1, 0], [1, 1], [0.5, 1.5], [0, 2]], 8, 0.1, true);
  s.lathe(9, 9, [[1, 0], [1.2, 1], [0.5, 1.5]], 4);
  for (const e of parapetStretches(shapes[2])) {
    s.upright(e.b, e.a, 0, 1);
    const k = (s.count - 1) * 4;
    assert.ok(s.normals[k] * e.nx + s.normals[k + 2] * e.nz > 126, 'the outer face looks out');
    s.level(e.a, e.ia, e.ib, e.b, 1);
  }
  const point = (i) => Array.from(s.positions.slice(i * 3, i * 3 + 3));
  for (let t = 0; t < s.triangles; t++) {
    const [i, j, k] = s.indices.slice(t * 3, t * 3 + 3), [a, b, c] = [i, j, k].map(point);
    const u = b.map((v, n) => v - a[n]), v = c.map((w, n) => w - a[n]);
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(normal[0] * s.normals[i * 4] + normal[1] * s.normals[i * 4 + 1] + normal[2] * s.normals[i * 4 + 2] > 0);
  }
});
