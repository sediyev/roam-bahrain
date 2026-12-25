const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData } = require('./helpers/areas.cjs');

const collision = loadModule(readFileSync(join(__dirname, '../js/building-collision.js'), 'utf8'));
const styles = loadModule(readFileSync(join(__dirname, '../js/building-styles.js'), 'utf8'));
const { STYLE } = styles;
const WALL_KINDS = { shop: 0, front: 1, side: 2, rear: 3, lotLine: 4 };
const signs = loadModule(readFileSync(join(__dirname, '../js/shop-signs.js'), 'utf8'), { imports: { './bahrain-geodata.js': areaData(), './shop-geodata.js':
  // One shop the map knows, its middle at 202.5, 0
  { SHOP_NAMES: [['', 'Pearl of the East', 'gold']], SHOP_PLACES: [810, 0, 0] } } });
const { addBuildingDetails, createStreetIndex, streetWalls, wallKey, shopsAlong, shopAt, addShopFronts, AWNING_PROJECTION } = loadModule(
  readFileSync(join(__dirname, '../js/building-details.js'), 'utf8'), { imports: {
    './building-collision.js': collision, './polygon.js': loadModule(readFileSync(join(__dirname, '../js/polygon.js'), 'utf8')),
    './building-styles.js': styles, './shop-signs.js': signs, './tsl-materials.js': { WALL_KINDS }
  } });
const ring = points => points.map(([x, z]) => ({ x, z }));
const square = (x, z, size) => ring([[x, z], [x + size, z], [x + size, z + size], [x, z + size]]);
const wallsOf = (outer, wall) => new Map(outer.map((a, i) => {
  const c = outer[(i + 1) % outer.length];
  return [wallKey(a.x, a.z, c.x, c.z), wall];
}));
// Shops with room for awnings on every side
const building = (outer, holes = []) => ({ cx: 20, cz: 20, height: 24, style: STYLE.old, polygons: [{ outer, holes }],
  walls: wallsOf(outer, { kind: WALL_KINDS.shop, awning: true, area: 1 }) });
const random = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
function details(b, seed = 1, neighbours = [b], rand = random(seed)) {
  const result = { awnings: [] };
  addBuildingDetails(b, result, { rand, neighbours, groundFloor: 3.8 });
  return result;
}
const overlaps = (polygon, item) => collision.polygonBoxOverlaps(polygon, item.x, item.z,
  item.w / 2, item.d / 2, Math.cos(item.ry), Math.sin(item.ry));

test('party walls block awnings while exposed walls keep theirs', () => {
  const b = building(square(0, 0, 40)), neighbour = building(square(40, 0, 40));
  neighbour.height = 40;
  let storefronts = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const d = details(b, seed * 104729, [b, neighbour]);
    for (const item of d.awnings) assert.equal(overlaps(neighbour.polygons[0], item), false);
    storefronts += d.awnings.length;
  }
  assert.ok(storefronts > 10, 'exposed storefronts must not all be discarded');
});

test('awnings hang centred on the storefront\'s shop units and fit inside them', () => {
  const rotate = ({ x, z }) => ({ x: x * Math.cos(0.6) - z * Math.sin(0.6), z: x * Math.sin(0.6) + z * Math.cos(0.6) });
  const outer = ring([[0, 0], [37, 0], [37, 23], [0, 23]]).map(rotate);
  const b = building(outer);
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    for (const a of details(b, seed * 104729).awnings) {
      // Back from the footprint's centre to the wall it hangs on, then along that wall from its first corner
      const nx = Math.cos(a.ry), nz = -Math.sin(a.ry), tx = Math.sin(a.ry), tz = Math.cos(a.ry);
      const px = a.x - nx * a.w / 2, pz = a.z - nz * a.w / 2;
      const edge = outer.map((p, i) => [p, outer[(i + 1) % outer.length]]).find(([p, q]) => {
        const length = Math.hypot(q.x - p.x, q.z - p.z);
        return Math.abs(((px - p.x) * (q.z - p.z) - (pz - p.z) * (q.x - p.x)) / length) < 1e-6;
      });
      assert.ok(edge, 'the awning must meet a wall of the footprint');
      const [p, q] = edge, length = Math.hypot(q.x - p.x, q.z - p.z);
      const unit = length / shopsAlong(length);
      const s = Math.abs((px - p.x) * tx + (pz - p.z) * tz);
      assert.ok(Math.abs(s / unit % 1 - 0.5) < 1e-6, 'centred on a shop');
      assert.ok(a.d <= unit - 0.4 && a.d > 2, 'no wider than its shop');
      assert.ok(Math.abs(a.y - 4.1) < 1e-6, 'hung over the sign board');
      const shop = shopAt(px, pz, 1);
      assert.deepEqual([a.shop, a.sign, a.board, a.seed, a.closes], [shop.shop, shop.sign, shop.board, shop.seed, shop.closes], 'the shop it hangs on');
      assert.ok([-1, 0, 1].includes(a.blade));
      assert.ok(a.canopy || a.blade, 'something to show');
      checked++;
    }
  }
  assert.ok(checked > 20, 'exercise actual awnings');
});

test('walls without shops, or too close to the traffic, have no awnings', () => {
  const b = building(square(0, 0, 40));
  let awnings = 0;
  for (const wall of [{ kind: WALL_KINDS.front, awning: false }, { kind: WALL_KINDS.shop, awning: false }]) {
    const bare = { ...b, walls: wallsOf(b.polygons[0].outer, wall) };
    for (let seed = 1; seed <= 40; seed++) {
      const retail = details(b, seed * 104729), plain = details(bare, seed * 104729);
      assert.equal(plain.awnings.length, 0);
      awnings += retail.awnings.length;
    }
  }
  assert.ok(awnings > 0);
});

test('seeded awnings are deterministic, bounded and leaves surveyed geometry untouched', () => {
  const b = building(square(0, 0, 200)), original = JSON.stringify(b);
  const d = details(b, 1234);
  assert.deepEqual(details(b, 1234), d);
  assert.equal(JSON.stringify(b), original);
  for (let seed = 1; seed <= 40; seed++) {
    const d = details(b, seed * 104729);
    assert.ok(d.awnings.length <= 6);
    for (const item of Object.values(d).flat()) assert.ok(Number.isFinite(item.x + item.y + item.z + item.ry));
  }
});

// A road 8 m wide along z = -9 (its kerb 5 m from walls at z = 0), a lane 3 m wide too narrow for two cars to pass
// along x = 43.5 (2 m from walls at x = 40), both running past the ends of the building
const roads = [{ name: 'Through Road', rank: 4 }, { name: 'Home Road', rank: 6 }];
const graph = (name) => ({ nodes: [-100, -9, 100, -9, 43.5, -100, 43.5, 100], names: ['', 'Through Road', 'Home Road'],
  links: [[0, 1, name, 8, 2, 0, []], [2, 3, 0, 3, 0, 0, [43.5, 0]]] });

test('a wall faces the nearest street in front of it, through its whole width', () => {
  const faced = createStreetIndex(graph(1), roads);
  assert.deepEqual({ ...faced(20, 0, 0, -1) }, { gap: 5, kind: 'through' });
  assert.deepEqual({ ...faced(40, 20, 1, 0) }, { gap: 2, kind: 'lane' });
  assert.equal(faced(20, 40, 0, 1), null, 'the back of the building');
  assert.equal(faced(20, 0, 0, 1), null, 'a street behind the wall');
  assert.equal(faced(20, 9.5, 0, -1), null, 'too far back');
  assert.equal(createStreetIndex(graph(2), roads)(20, 0, 0, -1).kind, 'residential');
});

test('shops open on the streets of the old town and through roads, never in halls or office towers', () => {
  const faced = createStreetIndex(graph(1), roads), quiet = createStreetIndex(graph(2), roads);
  const outer = ring([[10, 0], [40, 0], [40, 20], [10, 20]]);
  const street = wallKey(10, 0, 40, 0), lane = wallKey(40, 0, 40, 20);
  const walls = (extra = {}, options = {}) => streetWalls({ height: 12, style: STYLE.old, polygons: [{ outer, holes: [] }], ...extra },
    { faced, district: { id: 'x', kind: 'midrise' }, pick: 0.1, builtAt: () => false, ...options });
  const kinds = (map) => Object.fromEntries([...map].map(([key, wall]) => [key, wall.kind]));

  assert.deepEqual(kinds(walls()), { [street]: WALL_KINDS.shop, [lane]: WALL_KINDS.front }, 'the back and far side face no street');
  assert.equal(walls().get(street).awning, true);
  assert.deepEqual(kinds(walls({}, { district: { id: 'souq', kind: 'old' } })), { [street]: WALL_KINDS.shop, [lane]: WALL_KINDS.shop });
  assert.equal(walls({}, { pick: 0.95 }).get(street).kind, WALL_KINDS.front, 'not every building has shops');
  assert.equal(walls({ height: 7, style: STYLE.villa }, { faced: quiet, pick: 0 }).get(street).kind, WALL_KINDS.front, 'villas on residential streets');
  assert.equal(walls({ height: 7, style: STYLE.villa }).get(street).kind, WALL_KINDS.shop, 'some houses on through roads');
  assert.equal(walls({ height: 90, style: STYLE.glass }).get(street).kind, WALL_KINDS.front, 'office towers have a lobby');
  assert.equal(walls({ height: 8, polygons: [{ outer: ring([[-60, 0], [40, 0], [40, 60], [-60, 60]]), holes: [] }] })
    .get(wallKey(-60, 0, 40, 0)).kind, WALL_KINDS.front, 'halls');
  for (const kind of ['towers', 'waterfront']) {
    assert.equal(walls({}, { district: { id: 'y', kind }, pick: 0.5 }).get(street).kind, WALL_KINDS.front, `fewer in a ${kind} district`);
  }
  assert.equal(walls({}, { district: { id: 'y' }, pick: 0 }).get(street).kind, WALL_KINDS.front, 'none in a district of no known kind');
  // Another building between the wall and the street
  assert.deepEqual(kinds(walls({}, { builtAt: (x, z) => z < 0 })), { [lane]: WALL_KINDS.front });
  // Away from all streets the longest wall gets the entrance
  assert.deepEqual(kinds(walls({}, { faced: () => null })), { [street]: WALL_KINDS.front });
  // Where the kerb is closer than an awning reaches, the traffic would hit it
  const tight = walls({}, { faced: () => ({ gap: AWNING_PROJECTION - 0.2, kind: 'through' }) });
  assert.deepEqual({ ...tight.get(street) }, { kind: WALL_KINDS.shop, awning: false, area: 2 });
});

test('a wall with a shop the map knows is let whatever the building draws, and that front carries its name', () => {
  const faced = createStreetIndex(graph(1), roads);
  const wall = (x) => streetWalls({ height: 7, style: STYLE.villa, polygons: [{ outer: ring([[x, 0], [x + 30, 0], [x + 30, 20], [x, 20]]), holes: [] }] },
    { faced: () => ({ gap: 4, kind: 'residential' }), district: { id: 'x', kind: 'midrise' }, pick: 0.99, builtAt: () => false }).get(wallKey(x, 0, x + 30, 0));
  assert.equal(wall(200).kind, WALL_KINDS.shop);
  assert.equal(wall(300).kind, WALL_KINDS.front);
  const known = shopAt(202.5, 0, 2);
  assert.equal(signs.SIGNS[known.sign].english, 'Pearl of the East');
  assert.equal(known.goods, signs.GOODS.jewels);
  assert.ok(known.look & 256, 'one line on its board');
  assert.ok(shopAt(207.5, 0, 2).sign < signs.GENERIC_SIGNS.length, 'its neighbour is one of the trades');
  assert.equal(faced(202.5, 0, 0, -1), null);
});

test('every area has the trades that belong there, most of them open in the evening and shut at midnight', () => {
  const kinds = [0, 1, 2].map((area) => {
    const count = {};
    let evening = 0, midnight = 0;
    for (let i = 0; i < 4000; i++) {
      const shop = shopAt(1000 + (i % 63) * 5.3, 400 + Math.floor(i / 63) * 7.1, area);
      assert.ok(shop.sign >= 0 && shop.sign < signs.GENERIC_SIGNS.length && shop.board >= 0 && shop.board < signs.BOARDS.length);
      const kind = signs.SIGNS[shop.sign].kind;
      count[kind] = (count[kind] ?? 0) + 1;
      evening += shop.closes > 1.25;
      midnight += shop.closes > 1.55;
    }
    assert.ok(evening > 3400 && evening < 3900, 'a few stay shut all day');
    assert.ok(midnight > 100 && midnight < 1800, 'most shutters are down at midnight');
    return count;
  });
  assert.ok(kinds[0].gold > 400 && kinds[0].spices > 250 && kinds[0].textiles > 800, 'gold, spices and textiles in the souq');
  assert.ok(!kinds[2].spices || kinds[2].spices < kinds[0].spices / 3);
  assert.ok(!kinds[0].laundry && kinds[2].laundry > 200 && kinds[2].grocery > kinds[0].grocery, 'laundries and groceries elsewhere');
});

test('sign boards stand out from the fronts, closed on every side that shows', () => {
  const cell = { positions: [], normals: [], indices: [], walls: [], shops: [] };
  // Left to right seen from a street to the south (the wall's normal is +z)
  addShopFronts(cell, { x: 0, z: 0 }, { x: 20, z: 0 }, 0, 1, 3.8, 0);
  const at = (array, size, v) => array.slice(v * size, v * size + size);
  const quads = cell.positions.length / 12, parts = { wall: 0, face: 0, under: 0, other: 0 };
  assert.equal(cell.indices.length, quads * 6);
  let furthest = 0;
  for (let q = 0; q < quads; q++) {
    const [p0, p1, p2] = [0, 1, 2].map((k) => at(cell.positions, 3, q * 4 + k)), n = at(cell.normals, 3, q * 4);
    const u = p1.map((c, i) => c - p0[i]), w = p2.map((c, i) => c - p0[i]);
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    assert.ok(cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] > 0, 'every face looks outward');
    const [, width, top, part] = at(cell.walls, 4, q * 4);
    assert.equal(width, 5);
    assert.equal(top, 3.8);
    parts[part === 0 ? 'wall' : part === 1 ? 'face' : part === 3 ? 'under' : 'other']++;
    if (part === 0) continue;
    for (let k = 0; k < 4; k++) {
      const [, y, z] = at(cell.positions, 3, q * 4 + k);
      assert.ok(y >= signs.SHOP_FRONT.sill && y < 3.8 && z >= 0 && z < 0.4, 'the board hangs over the opening, clear of people');
      furthest = Math.max(furthest, z);
    }
  }
  assert.ok(furthest > 0.1);
  assert.deepEqual([parts.wall, parts.face, parts.under], [4, 4, 4]);
  assert.ok(parts.other >= 4 + 2, 'a top for each and an end wherever the depth changes');
});
