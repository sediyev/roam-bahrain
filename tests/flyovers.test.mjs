import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as geodata from '../js/bahrain-geodata.js';
import * as city from '../js/city-config.js';
import * as flyovers from '../js/flyovers.js';
import * as polygon from '../js/polygon.js';

const require = createRequire(import.meta.url);
const { loadModule } = require('./helpers/module.cjs');
const { areaData } = require('./helpers/areas.cjs');
const read = (name) => readFileSync(new URL(`../js/${name}`, import.meta.url), 'utf8');
const { ON_GROUND, DECK, createRaised, draped, layFlyovers, profileOf } = flyovers;

// ---------------------------------------------------------------------------------------------------------------------
// A flyover made up for the test, along x: 100 m of ramp on earth, 100 m of bridge 7 m up over a road, and down again; and a
// slip road that leaves it on the bridge and runs beside it
// ---------------------------------------------------------------------------------------------------------------------
const box = (x0, x1, z0, z1) => [x0, z0, x1, z0, x1, z1, x0, z1];
const made = {
  roadGraph: {
    nodes: [0, 0, 100, 0, 200, 0, 300, 0, 150, -80, 150, 80],
    links: [
      [0, 1, 0, 10, 3, 1, [], [0, 175, 350, 525, 700]], [1, 2, 0, 10, 3, 1, [], [700, 700, 700]], [2, 3, 0, 10, 3, 1, [], [700, 525, 350, 175, 0]],
      [4, 5, 0, 8, 1, 0, []]
    ],
    names: ['']
  },
  flyovers: {
    decks: [[box(0, 300, -5.4, 5.4)]], solid: [[box(0, 100, -5.4, 5.4)], [box(200, 300, -5.4, 5.4)]],
    edges: [[1, [0, -5.4, 100, -5.4]], [0, [100, -5.4, 200, -5.4]], [1, [200, -5.4, 300, -5.4]], [1, [300, 5.4, 200, 5.4]], [0, [200, 5.4, 100, 5.4]], [1, [100, 5.4, 0, 5.4]],
      [2, [100, -5.4, 100, 5.4]], [2, [200, 5.4, 200, -5.4]]],
    piers: [[120, 0, 0, 5]]
  }
};
const own = loadModule(read('flyovers.js'), { imports: { './bahrain-geodata.js': areaData(made), './city-config.js': { WATER_LEVEL: -2.2, onGround: () => true }, './polygon.js': polygon } });

/** js/ground.js over it: the kerb islands as `blockAt` says, the mapped ground west of x = 400, and these surfaces */
function groundWith(surfaces, blockAt = () => null) {
  const AREA = { id: 'here', minX: -1e4, maxX: 1e4, minZ: -1e4, maxZ: 1e4 };
  const groundDistance = (x) => 400 - x;
  const clampToGround = (x, z, margin) => (400 - x >= margin ? { x, z, moved: false, nx: 0, nz: 0 } : { x: 400 - margin, z, moved: true, nx: -1, nz: 0 });
  const ground = loadModule(read('ground.js'), { imports: {
    './city-config.js': { AREA, SIDEWALK_HEIGHT: 0.22, blockAt, clampToGround, groundDistance, touching: () => [], zoneAt: () => AREA },
    './bahrain-geodata.js': areaData({}, AREA), './country.js': { countryRoofAt: () => 0 }, './flyovers.js': own
  } });
  ground.raiseGround('here', surfaces);
  return ground;
}

test('a road on a ramp has its height anywhere on the deck, and none beside it', () => {
  const R = own.RAISED;
  for (const [x, z, h] of [[50, 0, 3.5], [50, 4.9, 3.5], [150, -3, 7], [250, 0, 3.5]]) assert.ok(Math.abs(R.at(x, z) - h) < 1e-6, `${R.at(x, z)} at ${x}, ${z}`);
  assert.equal(R.at(50, 5.6), null);
  assert.equal(R.at(150, 60), null, 'the road below has none');
  const { dx, dz } = R.probe(50, 0);
  assert.ok(Math.abs(dx - 0.07) < 1e-9 && Math.abs(dz) < 1e-9, 'it rises along the road');
  assert.ok(R.room(50, 4, 3) > 1 && R.room(50, 5, 3) < 0.1 && R.room(50, 0, 3) === 3, 'metres to the parapets');
  assert.ok(R.isSolid(50, 0) && !R.isSolid(150, 0));
});

test('who comes from above stands on the deck, who comes from below passes under it', () => {
  const { groundHeight, headroomAt } = groundWith([], (x, z) => Math.abs(z) > 20);
  assert.equal(groundHeight(150, 0, 7), 7);
  assert.equal(groundHeight(150, 0, 6.8), 7, 'a wheel a little lower on a slope');
  assert.equal(groundHeight(150, 0, 30), 7, 'falling or landing on it');
  assert.equal(groundHeight(150, 0, 0), 0);
  assert.equal(groundHeight(150, 0, 0.22), 0);
  assert.equal(groundHeight(150, 0), 0, 'without a height, the ground below');
  assert.equal(groundHeight(50, 0, 0), 3.5, 'there is nothing below a ramp on earth');
  assert.equal(groundHeight(150, 30, 0), 0.22, 'the kerb islands beside it');
  assert.ok(Math.abs(headroomAt(150, 0, 0) - (7 - own.DECK)) < 1e-9);
  assert.equal(headroomAt(150, 0, 7), Infinity);
  assert.equal(headroomAt(50, 0, 3.5), Infinity);
});

test('ground that a model shapes wins over the map\'s kerb islands and roads, and null leaves it to them', () => {
  const hill = { height: (x) => (x < -100 ? 12 : null), reach: () => 0 };
  const { groundHeight, groundReach } = groundWith([hill], () => ({}));
  assert.equal(groundHeight(-150, 0), 12);
  assert.equal(groundHeight(-50, 0), 0.22);
  assert.equal(groundReach(-150, 0), 0);
  // (a surface need not say how far one may walk)
  assert.equal(groundWith([{ height: () => null }]).groundReach(0, 0), 0);
});

test('a surface that is drivable carries cars where the map has no ground, another one does not', () => {
  // A causeway 10 m wide from the shore at x = 400 out to sea, along z = 50
  const height = (x, z) => (x > 380 && x < 900 && Math.abs(z - 50) < 5 ? 3 : null);
  const causeway = groundWith([{ height, reach: () => 0, drivable: true }]), beach = groundWith([{ height, reach: () => 0 }]);
  assert.equal(causeway.groundHeight(600, 50, 3), 3);
  assert.ok(causeway.standingDistance(600, 50, 3) >= 1);
  assert.ok(causeway.standingDistance(400, 50, 3) >= 1, 'no edge where it meets the land');
  assert.ok(Math.abs(causeway.standingDistance(600, 54.6, 3) - 0.4) < 0.1, 'to its edge');
  assert.ok(causeway.standingDistance(600, 60, 3) < 0 && beach.standingDistance(600, 50, 3) < 0);
  // Back onto it from just over its edge, and not to the shore 200 m away
  const back = causeway.clampToStanding(600, 55.5, 3, 0.6);
  assert.ok(back.moved && Math.abs(back.x - 600) < 1 && back.z < 54.6 && back.z > 53 && back.nz < -0.9, JSON.stringify(back));
  assert.equal(beach.clampToStanding(600, 50, 3, 0.6).x, 399.4);
  assert.equal(causeway.clampToStanding(600, 50, 3, 0.6).moved, false);
});

test('the flyover is built whole: asphalt on top, its underside where one can go below, all of it facing out', () => {
  const parts = [], asphalt = {}, concrete = {};
  const surfaces = {
    split: ({ outer }, size, emit) => polygon.splitByGrid(outer, size, emit),
    add: (material, _x, _z, positions, normals, index) => parts.push({ material, positions, normals, index })
  };
  const colliders = [], steps = own.layFlyovers(surfaces, { asphalt, concrete }, own.RAISED);
  for (let r = steps.next(); ; r = steps.next()) if (r.done) { colliders.push(...r.value); break; }
  let top = 0, below = 0;
  for (const { material, positions: P, normals: N, index } of parts) {
    assert.ok(P.every(Number.isFinite) && P.length === N.length);
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = index.slice(i, i + 3).map((k) => P.slice(k * 3, k * 3 + 3)), n = N.slice(index[i] * 3, index[i] * 3 + 3);
      const e = b.map((v, k) => v - a[k]), f = c.map((v, k) => v - a[k]);
      const w = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], area = Math.hypot(...w) / 2;
      assert.ok(area < 1e-6 || (w[0] * n[0] + w[1] * n[1] + w[2] * n[2]) / (2 * area) > 0.05, `wound the way it faces: ${JSON.stringify([a, b, c, n])}`);
      if (material === asphalt) { top += area; assert.ok(n[1] > 0.99); }
      else if (n[1] < -0.99 && a[1] > 5.9) below += area;
    }
  }
  assert.ok(Math.abs(top - 300 * 10.8) < 15, `${top.toFixed(0)} m² of road`);
  assert.ok(below > 100 * 10.8 - 80 && below < 100 * 10.8 + 400, `${below.toFixed(0)} m² of underside`);
  // One can walk under the bridge, but for the pier and the earth at its ends, and nowhere through a ramp
  const free = (x, z, y = 0.22) => !colliders.some((c) => c.minY < y + 1.8 && c.maxY > y && (() => {
    const { cx, cz, hx, hz, cs, sn } = c.obb, dx = x - cx, dz = z - cz;
    return Math.abs(dx * cs - dz * sn) < hx + 0.3 && Math.abs(dx * sn + dz * cs) < hz + 0.3;
  })());
  assert.ok(free(150, 0) && free(150, 5.2) && free(150, -8));
  assert.ok(!free(120, 0) && !free(50, 5.4) && !free(100, 0) && !free(200, 3));
  assert.ok(!free(150, 5.2, 7) && !free(50, -5.2, 3.5) && free(150, 0, 7), 'the parapets on top');
});

// ---------------------------------------------------------------------------------------------------------------------
// The real ones
// ---------------------------------------------------------------------------------------------------------------------
const linkPoints = (link) => {
  const { nodes } = geodata.GEO.roadGraph, [a, b, , , , , inner] = link;
  return profileOf(link, nodes) || Array.from({ length: inner.length / 2 + 2 }, (_, i, flat = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]]) => ({ x: flat[i * 2], z: flat[i * 2 + 1], h: 0 }));
};
/** The colliders of an area's flyovers */
function build() {
  const steps = layFlyovers({ split() {}, add() {} }, {}, flyovers.RAISED);
  for (let r = steps.next(); ; r = steps.next()) if (r.done) return r.value;
}

// (how many there are is known of these two; other areas may have none)
const atLeast = (zone, manama, marassi) => ({ manama, marassi })[zone.id] ?? 0;
for (const zone of city.ZONES) {
  test(`ramps are never steep, and flyovers high enough for a bus (${zone.name})`, async () => {
    await geodata.loadArea(zone.id);
    const { links } = geodata.GEO.roadGraph;
    let raised = 0, steepest = 0;
    for (const link of links) {
      if (!link[7]) continue;
      raised++;
      const pts = linkPoints(link);
      assert.ok(pts.every(({ h }) => h >= 0 && h < 15));
      for (let i = 0; i + 1 < pts.length; i++) {
        const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
        if (l > 2) steepest = Math.max(steepest, Math.abs(pts[i + 1].h - pts[i].h) / l);
      }
    }
    assert.ok(raised >= atLeast(zone, 60, 2), `${raised} links`);
    // Between two roads there is a gap or there is none, but no splinters of parapet in the middle of the way
    for (const [, ...holes] of geodata.GEO.flyovers.decks) for (const flat of holes) {
      const ring = Array.from({ length: flat.length / 2 }, (_, i) => ({ x: flat[i * 2], z: flat[i * 2 + 1] })), size = Math.abs(polygon.polygonArea(ring));
      assert.ok(size > 10, `a hole of ${size.toFixed(1)} m² at ${ring[0].x}, ${ring[0].z}`);
    }
    assert.ok(steepest < 0.09, `${(steepest * 100).toFixed(1)}%`);
    // Over every road that passes below a deck
    let passes = 0;
    for (const link of links) {
      const pts = linkPoints(link);
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1], n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 3);
        if (link[4] === 0) continue;
        for (let k = 0; k < n; k++) {
          const t = k / n, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t, h = a.h + (b.h - a.h) * t, deck = flyovers.RAISED.at(x, z);
          if (h > ON_GROUND || deck === null || deck < 1.5) continue;
          passes++;
          assert.ok(!flyovers.RAISED.isSolid(x, z) && deck - DECK > 3.6, `${(deck - DECK).toFixed(1)} m of clearance at ${x.toFixed(0)}, ${z.toFixed(0)}`);
        }
      }
    }
    assert.ok(passes >= atLeast(zone, 150, 3), `${passes} places looked at`);
  });

  test(`no wall, pier or parapet stands on a road, on the ground or on a deck (${zone.name})`, async () => {
    await geodata.loadArea(zone.id);
    const colliders = build(), cells = new Map(), key = (x, z) => `${Math.floor(x / 32)},${Math.floor(z / 32)}`;
    assert.ok(colliders.length >= atLeast(zone, 1000, 20));
    for (const c of colliders) {
      for (let x = Math.floor(c.minX / 32); x <= Math.floor(c.maxX / 32); x++) for (let z = Math.floor(c.minZ / 32); z <= Math.floor(c.maxZ / 32); z++) {
        const k = `${x},${z}`;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(c);
      }
    }
    let looked = 0;
    for (const link of geodata.GEO.roadGraph.links) {
      if (!link[4]) continue;
      const pts = linkPoints(link), reach = Math.min(link[3] / 2 - 0.5, 3);
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(l / 2);
        for (let k = 0; k < n; k++) for (const side of [-reach, 0, reach]) {
          const t = k / n, x = a.x + (b.x - a.x) * t - ((b.z - a.z) / l) * side, z = a.z + (b.z - a.z) * t + ((b.x - a.x) / l) * side, y = a.h + (b.h - a.h) * t;
          for (const c of cells.get(key(x, z)) || []) {
            const { cx, cz, hx, hz, cs, sn } = c.obb, dx = x - cx, dz = z - cz;
            if (c.maxY < y + 0.3 || c.minY > y + 3.4) continue;
            looked++;
            assert.ok(Math.abs(dx * cs - dz * sn) > hx || Math.abs(dx * sn + dz * cs) > hz, `at ${x.toFixed(1)}, ${z.toFixed(1)}, ${y.toFixed(1)} m high`);
          }
        }
      }
    }
    assert.ok(looked >= atLeast(zone, 1000, 100), `${looked}`);
  });
}

test('a deck goes on over the border between two areas, over its whole width and at the same height', async () => {
  const within = ({ minX, maxX, minZ, maxZ }, x, z) => x >= minX && x <= maxX && z >= minZ && z <= maxZ;
  // Across the end of every raised road that is cut there: { x, z, h }, on either side of the border
  const places = new Map();
  for (const zone of city.ZONES) {
    await geodata.loadArea(zone.id);
    const { nodes, links } = geodata.GEO.roadGraph, own = [];
    for (const link of links) {
      if (!link[7] || !link[4]) continue;
      const pts = linkPoints(link);
      for (const [n, a, b] of [[link[0], pts[0], pts[1]], [link[1], pts.at(-1), pts.at(-2)]]) {
        const x = nodes[n * 2], z = nodes[n * 2 + 1], l = Math.hypot(b.x - a.x, b.z - a.z), next = city.touching(zone).find((t) => Math.abs((t.axis === 'x' ? x : z) - t.at) < 0.3 && within(t.zone, x, z));
        if (!next || a.h < 1) continue;
        for (let side = 0.5 - link[3] / 2; side < link[3] / 2; side += 0.5) own.push({ x: x - ((b.z - a.z) / l) * side, z: z + ((b.x - a.x) / l) * side, h: a.h });
      }
    }
    places.set(zone.id, own);
  }
  let looked = 0;
  for (const zone of city.ZONES) {
    if (![zone, ...city.touching(zone).map((t) => t.zone)].some(({ id }) => places.get(id).length)) continue;
    await geodata.loadArea(zone.id);
    for (const { x, z, h } of [zone, ...city.touching(zone).map((t) => t.zone)].flatMap(({ id }) => places.get(id))) {
      if (!within(zone, x, z)) continue;
      const deck = flyovers.RAISED.at(x, z);
      looked++;
      assert.ok(deck !== null && Math.abs(deck - h) < 0.5, `${deck} instead of ${h.toFixed(1)} m at ${x.toFixed(1)}, ${z.toFixed(1)} (${zone.name})`);
    }
  }
  assert.ok(looked > 50, `${looked}`);
});

test('the parapets follow the road closely, with no more points than that takes', async () => {
  await geodata.loadArea('manama');
  const { RAISED } = flyovers;
  let points = 0, metres = 0, off = 0;
  for (const [kind, flat] of RAISED.edges) {
    if (kind === 2) continue;
    const pts = draped(Array.from({ length: flat.length / 2 }, (_, i) => ({ x: flat[i * 2], z: flat[i * 2 + 1] })), RAISED);
    points += pts.length;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const l = Math.hypot(b.x - a.x, b.z - a.z);
      metres += l;
      const middle = RAISED.probe((a.x + b.x) / 2, (a.z + b.z) / 2).h;
      if (Math.abs(middle - (a.h + b.h) / 2) > 0.1) off++;
    }
  }
  // (where two roads part, one parapet goes over into the other's across what they differ in height)
  assert.ok(off < 40, `${off} pieces off the road`);
  assert.ok(metres > 15000 && points < metres / 4, `${points} points on ${metres.toFixed(0)} m`);
});

test('drivers on a flyover stay on it at any speed, and those below pass under it', async () => {
  await geodata.loadArea('manama');
  const { RAISED } = flyovers, colliders = build();
  const ground = loadModule(read('ground.js'), { imports: { './city-config.js': city, './bahrain-geodata.js': geodata, './country.js': { countryRoofAt: () => 0 }, './flyovers.js': flyovers } });
  ground.raiseGround('manama');
  const eventTarget = () => ({ addEventListener() {}, removeEventListener() {} });
  const { ThirdPersonControllerManager } = loadModule(read('controllers.js'), { globals: { window: eventTarget(), document: { ...eventTarget(), hidden: false } }, imports: {
    'three/webgpu': {}, './city-config.js': city, './ground.js': ground, './tsl-materials.js': {}, './cars.js': {}, './helicopter.js': {}, './pedestrians.js': {},
    './vehicle-lights.js': {}, './building-collision.js': loadModule(read('building-collision.js'))
  } });
  const controller = Object.create(ThirdPersonControllerManager.prototype);
  controller.keys = {};
  controller.setColliders(colliders);
  const pivot = () => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
  const drive = (x, y, z, heading, speed, left, seconds) => {
    const car = { type: 'car', position: { x, y, z }, heading, speed, vx: 0, vz: 0, angularVel: 0, steerAngle: 0, pitchVel: 0, rollVel: 0, heaveY: 0, heaveVel: 0, wheelSpin: 0,
      wheels: [], chassisPivot: pivot(), mesh: pivot(), lastStand: null };
    controller.entities = { car };
    controller.activeMode = 'car';
    Object.assign(controller.keys, { forward: 1, backward: 0, left, right: 0 });
    let least = Infinity, most = -Infinity;
    for (let t = 0; t < seconds; t += 1 / 30) {
      controller.updateCar(1 / 30);
      const deck = RAISED.at(car.position.x, car.position.z);
      least = Math.min(least, deck === null ? -Infinity : car.position.y - deck);
      most = Math.max(most, car.position.y);
    }
    return { least, most, car };
  };
  // At the parapets of Al Fatih Highway, from its middle and at every angle
  let n = 0;
  for (let s = 0; s < 12; s++) {
    const x = 1300 + s * 22, z = -1497 + s * 21.2, h = RAISED.at(x, z);
    if (h === null) continue;
    for (const turn of [-1.2, -0.5, 0, 0.5, 1.2]) {
      n++;
      const { least } = drive(x, h, z, 0.8 + turn, 36, s % 2, 1.5);
      assert.ok(least > -0.5, `from ${x}, ${z}: ${least} m below the road`);
    }
  }
  assert.ok(n > 25, `${n}`);
  // King Faisal Highway below it
  const { most, car } = drive(1386 - 45, 0, -1411 + 45, Math.atan2(1, -1), 30, 0, 3);
  assert.ok(Math.hypot(car.position.x - 1341, car.position.z + 1366) > 60, 'it got through');
  assert.ok(most < 0.4, `${most} m high`);
});
