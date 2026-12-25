const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { makeLine, linePoint } = require('./helpers/road-lines.cjs');
const { loadModule } = require('./helpers/module.cjs');
const { vehicleContact } = loadModule(readFileSync(join(__dirname, '../js/vehicle-physics.js'), 'utf8'));

const source = ['traffic.js', 'pedestrian-system.js']
  .map((file) => readFileSync(join(__dirname, '../js', file), 'utf8')).join('\n');
// No flyover: everybody on one level
const LEVEL_ROADS = { together: () => true, rise() {}, edgeHeight: () => 0, curveHeight: () => 0 };
function trafficFunction(name, context) {
  const match = source.match(new RegExp(`  function ${name}\\([^]*?\\n  \\}`));
  assert.ok(match, `${name} is present`);
  return vm.runInNewContext(`(${match[0].trim()})`, context);
}

// One car 18 m before the line of a junction with lights, everything else it asks about made up
function intersectionHarness() {
  const n = { signal: true, in: [], ring: -1 };
  const exit = { lanes: [0], ring: -1, len: 100, crossOut: 'out', outAt: [0] };
  const edge = { to: n, axisIndex: 0, signal: true, occ: [[]], opposite: null, crossIn: 'in', inAt: [0], len: 100, ring: -1 };
  const car = { edge, move: { to: exit, out: [0], turn: 'S' }, lane: 0, s: 80, speed: 4,
    driver: { b: 3 }, half: 2.25, wait: 0, commit: null, isPolice: false };
  const state = { phase: 'red', pedestrians: null, space: true, conflict: false, player: false };
  const context = {
    LOOKAHEAD: 70, clock: 10,
    phaseOf: () => state.phase,
    canStopBefore: () => true,
    stopAt: () => -3,
    ahead: () => null,
    connector: () => ({ len: 20 }),
    conflicts: () => [{}],
    waitingPoint: () => 6,
    mustYield: () => state.conflict,
    playerOn: () => state.player,
    pedestrianOn: (c) => state.pedestrians === c,
    timeTo: () => 1,
    room: () => state.space,
    roomBeyond: () => true,
    ringRoom: () => true,
    elsewhere: (v) => v.move,
    claim: () => {},
    mergingAhead: () => null
  };
  return { car, state, mayEnter: trafficFunction('mayEnter', context), signalAhead: trafficFunction('signalAhead', context) };
}

test('police pass red and amber signals while ordinary cars stop', () => {
  const { car, state, mayEnter, signalAhead } = intersectionHarness();
  for (const phase of ['red', 'amber']) {
    state.phase = phase;
    car.isPolice = false;
    assert.equal(mayEnter(car, 18), false);
    assert.equal(signalAhead(car, car.edge, 18), -3);
    car.isPolice = true;
    assert.equal(mayEnter(car, 18), true);
    assert.equal(signalAhead(car, car.edge, 18), 0);
  }
});

test('on green, a car waits at the line for people, the player, others\' right of way and room to leave the junction', () => {
  const { car, state, mayEnter } = intersectionHarness();
  state.phase = 'green';
  assert.equal(mayEnter(car, 18), true);
  assert.equal(car.yielding, false);
  for (const [key, value] of [['pedestrians', 'in'], ['pedestrians', 'out'], ['player', true], ['conflict', true], ['space', false]]) {
    const before = state[key];
    state[key] = value;
    assert.equal(mayEnter(car, 18), false, `${key} ${value}`);
    state[key] = before;
  }
  // turning, it pulls into the junction all the same and waits there for the people on its way out
  car.move.turn = 'L';
  state.pedestrians = 'out';
  assert.equal(mayEnter(car, 18), true);
  assert.ok(car.yielding && car.yieldAt === 6);
});

test('police running a red yield to fast cross traffic regardless of how long they waited', () => {
  const node = { users: [], ring: -1 };
  const car = { edge: { axisIndex: 0, signal: true, priority: 0, to: node }, wait: 20, half: 2.25, speed: 4, driver: { a: 1.6 } };
  const side = { axisIndex: 1, signal: true, priority: 0, to: node, len: 100 };
  const across = { edge: side, lane: 0 };
  const other = { half: 2.25, speed: 10, wait: 0, held: -Infinity, driver: { a: 1.6 } };
  const next = { v: other, d: 5 };
  const context = {
    clock: 50, phaseOf: (e) => (e === side ? 'green' : 'red'), nextOf: () => next,
    conflicts: () => [{ c: across, from: 4, to: 8, otherFrom: 4, otherTo: 8, merges: false }],
    goesFirst: () => true, // (even so)
    presses: () => false, along: (u) => u.cs
  };
  context.timeTo = vm.runInNewContext(source.match(/const timeTo = ([^\n]*);/)[1]);
  const mustYield = trafficFunction('mustYield', context);
  assert.equal(mustYield(car, {}, -3), true);
  next.d = 85; // still far off
  assert.equal(mustYield(car, {}, -3), false);
  next.d = 5;
  context.phaseOf = () => 'red'; // held at a red itself
  assert.equal(mustYield(car, {}, -3), false);
  // already crossing its way
  Object.assign(other, { way: across, cs: 1 });
  node.users.push(other);
  assert.equal(mustYield(car, {}, -3), true);
});

test('a stream passing through does not keep a waiting car from its turn for ever', () => {
  const node = { users: [], ring: -1 };
  const car = { edge: { priority: 0, to: node }, wait: 0, half: 2.25, speed: 4, driver: { a: 1.6 } };
  const side = { priority: 1, to: node, len: 100 };
  const waiting = { half: 2.25, speed: 0, wait: 30, held: 50, kept: -Infinity, keptSince: 0, driver: { a: 1.6 } };
  const context = {
    clock: 50, KEPT: 5, phaseOf: () => 'green', nextOf: () => ({ v: waiting, d: 1 }),
    conflicts: () => [{ c: { edge: side, lane: 0 }, from: 4, to: 8, otherFrom: 4, otherTo: 8, merges: false }],
    goesFirst: () => false, presses: () => true, along: (u) => u.cs
  };
  context.timeTo = vm.runInNewContext(source.match(/const timeTo = ([^\n]*);/)[1]);
  const mustYield = trafficFunction('mustYield', context);
  assert.equal(mustYield(car, {}, -3), false, 'it is held at its line and could not go anyway');
  Object.assign(waiting, { kept: 50, keptSince: 47 });
  assert.equal(mustYield(car, {}, -3), false, 'kept by someone passing for a moment');
  waiting.keptSince = 40;
  assert.equal(mustYield(car, {}, -3), true, 'kept by one after another: the next one lets it go');
});

test('cars wait for people on and about to step onto a crossing, not for those back on the sidewalk', () => {
  const context = { clock: 0, walkOn: () => true };
  const pedestrianOn = trafficFunction('pedestrianOn', context);
  const person = { dir: 1, coord: 3, speed: 1.4, v: 1.4, avoidUntil: -1 };
  const c = { len: 10, marked: true, vehicles: 0, walkers: [person] };
  assert.equal(pedestrianOn(c, 5, 0, 3), true, 'walking into the lane');
  person.coord = 10.4;
  assert.equal(pedestrianOn(c, 9, 0, 3), false, 'up on the sidewalk, just past the lane');
  Object.assign(person, { coord: -0.4, waiting: true, waited: 5 });
  assert.equal(pedestrianOn(c, 5, 0, 3), true, 'waiting to cross');
  // a car standing on the crossing: others hold back for a while, then not, then again, so both get their turn
  c.vehicles = 1;
  const holds = [5, 20, 35, 50].map((waited) => { person.waited = waited; return pedestrianOn(c, 5, 0, 3); });
  assert.deepEqual(holds, [true, false, true, false]);
});

test('where ways cross, whoever has the right of way goes first, then straight on before turning, then the first there', () => {
  const context = { SIGNAL_TIMING: { cycle: 60 }, canStopBefore: () => true, clock: 0 };
  for (const name of ['TURNS', 'order', 'PATIENCE', 'presses', 'yields']) {
    context[name] = vm.runInNewContext(`(${source.match(new RegExp(`const ${name} = ([^\\n]*?);`))[1]})`, context);
  }
  const goesFirst = trafficFunction('goesFirst', context);
  const node = { ring: -1 };
  const way = (priority, turn) => ({ edge: { priority, to: node }, move: { turn } });
  const first = (a, b, da = 10, db = 10, va = {}, vb = {}) => {
    const v = { edge: a.edge, wait: 0, speed: 8, blinkPhase: 0, ...va }, u = { edge: b.edge, wait: 0, speed: 8, blinkPhase: 1, ...vb };
    assert.notEqual(goesFirst(v, a, da, u, b, db), goesFirst(u, b, db, v, a, da), 'one of the two');
    return goesFirst(v, a, da, u, b, db);
  };
  assert.equal(first(way(0, 'L'), way(1, 'S')), true, 'the major road');
  assert.equal(first(way(1, 'L'), way(1, 'S')), false, 'straight on before turning left');
  assert.equal(first(way(1, 'S'), way(1, 'S'), 6, 9), true, 'the nearer one');
  assert.equal(first(way(1, 'S'), way(1, 'S'), 1, 1, { speed: 0, wait: 3 }, { speed: 0, wait: 8 }), false, 'who has waited longer');
  assert.equal(first(way(1, 'S'), way(0, 'S'), 1, 30, { speed: 0, wait: 25 }), true, 'let out after a long wait');
  assert.equal(first(way(1, 'L'), way(0, 'S'), 1, 1, { speed: 0, wait: 25 }, { speed: 0, wait: 6 }), true, '...by those standing, too');
  assert.equal(first(way(1, 'L'), way(0, 'S'), 1, 1, { speed: 0, wait: 25 }, { speed: 0, wait: 40 }), false, '...unless they have for longer');
  assert.equal(first(way(0, 'S'), { edge: { priority: 1, to: { ring: 0 } }, move: { turn: 'R' } }, 10, 1, {}, { speed: 0, wait: 99 }), true,
    'never onto a roundabout before those on it');
});

function populationContext() {
  const context = {
    ...LEVEL_ROADS,
    Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
    hasView: true, camX: 0, camY: 10, camZ: 0, visible: () => true,
    focusX: 0, focusZ: 0, player: { active: false },
    clock: 0, linePoint, spot: { x: 0, z: 0, dx: 0, dz: 0 }, shares: [], wanted: 0,
    VEHICLE_SPAWN_DISTANCE: 250, PED_SPAWN_DISTANCE: 150, NEAR_RADIUS: 350, PED_AVOID_INTERVAL: 0.12, SPACING: 33, BUSY: {},
    nearEdges: [], nearCrossings: [], nearSpots: [{}], track: {}, KERB: 1.2, APRON: 2, QUEUE_GAP: 0.62,
    atCurb: () => {}, laneClear: () => true,
    place: (v, e, lane, s) => Object.assign(v, { edge: e, lane, s })
  };
  context.nearView = trafficFunction('nearView', context);
  context.lanePoint = (e, i, s, out) => linePoint(e.line, s, e.lanes[i], out);
  // spawnPed's neighbours: the busyness-weighted sidewalk pick & spot, the crowd check and the neighbour grid
  Object.assign(context, { spawnSpot: () => ({}), crowdDensity: () => 1, crowdAt: () => 0, gridAdd: () => {}, somebodyAt: (x, z) => ({ x, z }) });
  return context;
}

// A street of one lane along +z from (0, z)
function straightEdge(z, len = 20, lanes = [0]) {
  return { line: makeLine([{ x: 0, z }, { x: 0, z: z + len }]), len, lanes, occ: lanes.map(() => []), rank: 5, ring: -1,
    minX: 0, maxX: 0, minZ: z, maxZ: z + len };
}
const near = (context, ...edges) => {
  context.nearEdges.splice(0, Infinity, ...edges);
  context.shares.splice(0, Infinity, ...edges.map((_, i) => i + 1));
};

test('cars replenish the road ahead while nearby visible spawning stays blocked', () => {
  const context = populationContext();
  near(context, straightEdge(140));
  const spawnVehicle = trafficFunction('spawnVehicle', context);
  const car = { half: 2.25 };
  assert.equal(spawnVehicle(car, 100, 350, true), false);
  near(context, straightEdge(290));
  assert.equal(spawnVehicle(car, 100, 350, true), true);
  assert.equal(290 + car.s, 300);
  near(context, straightEdge(140));
  context.visible = () => false;
  assert.equal(spawnVehicle(car, 100, 350, true), true);
});

test('nobody appears on a roundabout, and buses only on wide main roads', () => {
  const context = populationContext();
  const spawnVehicle = trafficFunction('spawnVehicle', context);
  near(context, { ...straightEdge(120, 40), ring: 0 });
  assert.equal(spawnVehicle({ half: 2.25 }, 100, 350, false), false);
  const bus = { half: 6, bus: true };
  near(context, straightEdge(120, 60, [-1.7, 1.7]));
  assert.equal(spawnVehicle(bus, 100, 350, false), false, 'a side street');
  near(context, { ...straightEdge(120, 60, [-1.7, 1.7]), rank: 3 });
  assert.equal(spawnVehicle(bus, 100, 350, false), true);
  near(context, { ...straightEdge(120, 60), rank: 3 });
  assert.equal(spawnVehicle(bus, 100, 350, false), false, 'a single lane');
});

test('pedestrians replenish visible sidewalks ahead without appearing nearby', () => {
  const context = populationContext();
  let z = 100;
  context.sidewalkTrack = () => {
    Object.assign(context.track, { ax: 0, az: z - 10, ux: 0, uz: 1, len: 20, node: null });
    return 10;
  };
  const spawnPed = trafficFunction('spawnPed', context);
  const ped = { crossesStreets: false, speed: 1.4, rig: { dress(who) { this.who = who; } } };
  assert.equal(spawnPed(ped, 60, 280, true), false);
  z = 220;
  assert.equal(spawnPed(ped, 60, 280, true), true);
  assert.deepEqual([ped.rig.who.x, ped.rig.who.z], [ped.x, ped.z], 'dressed for the place it appears at');
  assert.equal(ped.z, 220);
  assert.equal(ped.v, ped.speed);
});

test('long roads are available near their ends and spawn only in the local section', () => {
  const context = populationContext();
  const edge = straightEdge(100, 2000);
  Object.assign(context, { edges: [edge, straightEdge(2000)], network: { crossings: [{ ax: 0, az: 90 }, { ax: 0, az: 900 }] },
    nearX: Infinity, nearZ: Infinity });
  context.around = vm.runInNewContext(`(${source.match(/const around = ([^\n]*);/)[1]})`, context);
  trafficFunction('refreshNear', context)();
  assert.deepEqual(context.nearEdges, [edge]);
  assert.equal(context.nearCrossings.length, 1);
  // (as many cars as the street within reach has room for)
  assert.ok(Math.abs(context.wanted - (2 * 350 * 0.3) / 33) < 1e-9);
  const car = { half: 2.25 };
  context.Math.random = () => 0.1;
  assert.equal(trafficFunction('spawnVehicle', context)(car, 0, 350, false), true);
  assert.ok(100 + car.s <= 350);
  assert.ok(car.s >= car.half + 5);
});

// Drivers dodging the player: noticing late, as people do, getting out of the way the player leaves, and re-judging as
// the player moves. Closed loop: the production react() deciding, steer() turning the car down a straight road (and
// back onto it), the car braking or speeding up as it decided, and the player keeping on or swerving
const avoidConsts = ['CAR_DRIVER', 'AVOID_NOTICE', 'AVOID_MARGIN', 'AVOID_HOLD', 'AVOID_STEP', 'AVOID_REACH', 'AVOID_SWITCH',
  'AVOID_TURN', 'AVOID_BRAKE', 'SPIN_FRICTION', 'LOOK'].map((name) => source.match(new RegExp(`^ *const ${name} = .*$`, 'm'))?.[0])
  .concat(['bendA', 'bendB', 'at', 'danger', 'course', 'lanePoint'].map((name) => source.match(new RegExp(`^  const ${name} = .*$`, 'm'))?.[0]));
assert.ok(avoidConsts.every(Boolean), 'dodging constants are present');

function dodgeHarness({ road = (x) => Math.abs(x) <= 6.65, others = [] } = {}) {
  const context = { ...LEVEL_ROADS, clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)), clock: 0, LOOKAHEAD: 70, connector() {}, curvePoint() {}, linePoint,
    network: { isRoadClear: (x, z) => road(x, z) } };
  vm.runInNewContext(avoidConsts.join('\n').replace(/^\s*const /gm, 'var '), context);
  for (const name of ['react', 'calm', 'predictPlayer', 'assess', 'spread', 'dodge', 'clearTo', 'steer', 'previewPoint',
    'pathPoint', 'locate']) context[name] = trafficFunction(name, context);
  context.player = { active: true, x: 0, z: 0, vx: 0, vz: 0, fx: 0, fz: 1, heading: 0, yawRate: 0, halfW: 0.86, halfL: 2.18 };
  // a car heading +z (its right is -x) down the middle of the road at 12 m/s
  const edge = { line: makeLine([{ x: 0, z: 0 }, { x: 0, z: 5000 }]), len: 5000, lanes: [0] };
  const car = { half: 2.25, halfL: 2.18, halfWidth: 0.86, axle: 1.38, driver: context.CAR_DRIVER, edge, lane: 0, s: 0,
    conn: null, trail: null, speed: 12, dl: 0, dlv: 0, delta: 0, yaw: 0, nose: 0, yawRate: 0, yawVel: 0, yawOffset: 0,
    tx: 0, tz: 1, x: 0, z: 0, vx: 0, vz: 0, move: { out: [0], to: null }, impactTime: 0, shaken: 0, reaction: 0.8 };
  context.calm(car);
  car.lastDanger = -Infinity;
  context.vehicles = [car, ...others];
  context.locate(car);
  // the player from (x, z) heading `heading` at `speed`, turning at `turn` rad/s from `turnAt` s, for `seconds` at 60 Hz:
  // the closest the two boxes come (< 0: they hit), and where the player ended up
  const run = ({ x, z, heading, speed = 14, turn = 0, turnAt = 0, seconds = 3.5, onFrame }) => {
    let closest = Infinity;
    for (let k = 0; k < seconds * 60; k++) {
      const yawRate = context.clock >= turnAt ? turn : 0;
      Object.assign(context.player, { x, z, heading, fx: Math.sin(heading), fz: Math.cos(heading),
        vx: Math.sin(heading) * speed, vz: Math.cos(heading) * speed, yawRate });
      context.react(car, 1 / 60);
      if (car.panic) car.speed = Math.max(0, car.speed + car.panicAcc / 60);
      car.s += car.speed * Math.cos(car.nose) / 60;
      context.steer(car, 1 / 60);
      context.locate(car);
      for (const o of others) o.z += o.speed / 60;
      if (onFrame) onFrame(car, context);
      context.clock += 1 / 60;
      heading += yawRate / 60;
      x += Math.sin(heading) * speed / 60;
      z += Math.cos(heading) * speed / 60;
      closest = Math.min(closest, boxGap(car, { x, z, heading }));
    }
    return { closest, x, z };
  };
  return { context, car, run };
}

// The same car and a player standing still at (x, z), the production edgePast() deciding whether it gets past. The car
// creeps when it may, for `seconds`; returns the closest the two came and where the car got to
function standoffHarness(options) {
  const { context, car } = dodgeHarness(options);
  for (const name of ['STANDOFF', 'EDGE_ASIDE']) {
    context[name] = vm.runInNewContext(source.match(new RegExp(`^const ${name} = ([^;]*);`, 'm'))[1]);
  }
  Object.assign(context, { contactA: {}, contactB: {}, vehicleHit: {}, vehicleContact });
  for (const name of ['relateToPlayer', 'playerGap', 'passes', 'edgePast']) context[name] = trafficFunction(name, context);
  Object.assign(car, { speed: 0, wait: 0, near: false, past: false });
  const stand = ({ x, z, heading = 0, seconds = 30 }) => {
    Object.assign(context.player, { x, z, heading, fx: Math.sin(heading), fz: Math.cos(heading), still: 2 });
    let closest = Infinity;
    for (let k = 0; k < seconds * 60; k++) {
      context.relateToPlayer(car);
      context.edgePast(car);
      car.speed = car.past ? 1.2 : 0;
      car.wait = car.past ? 0 : car.wait + 1 / 60;
      context.player.still += 1 / 60;
      car.s += car.speed * Math.cos(car.nose) / 60;
      context.steer(car, 1 / 60);
      context.locate(car);
      closest = Math.min(closest, boxGap(car, { x, z, heading }));
      if (car.s > z + 6) break;
    }
    return closest;
  };
  return { context, car, stand };
}

// Gap between the car's box and the player's (the SAT separation; < 0 overlapping)
function boxGap(car, p) {
  const a = { x: car.x, z: car.z, s: Math.sin(car.yaw), c: Math.cos(car.yaw) };
  const b = { x: p.x, z: p.z, s: Math.sin(p.heading), c: Math.cos(p.heading) };
  const half = (o, ax, az) => 0.86 * Math.abs(ax * o.c - az * o.s) + 2.18 * Math.abs(ax * o.s + az * o.c);
  let gap = -Infinity;
  for (const o of [a, b]) {
    for (const [ax, az] of [[o.c, -o.s], [o.s, o.c]]) {
      gap = Math.max(gap, Math.abs((a.x - b.x) * ax + (a.z - b.z) * az) - half(a, ax, az) - half(b, ax, az));
    }
  }
  return gap;
}

test('drivers notice a player about to hit them only shortly before, and react later still', () => {
  const { context, car, run } = dodgeHarness();
  // head-on at 12 + 14 m/s from 72 m: about 2.6 s to impact, noticed 2.2 s before, acted on 0.8 s after that
  let noticed = null, reacted = null;
  run({ x: 0, z: 72, heading: Math.PI, seconds: 2, onFrame: (v, c) => {
    if (noticed === null && v.alarm > 0) noticed = c.clock;
    if (reacted === null && v.panic) reacted = c.clock;
  } });
  assert.ok(noticed > 0.25 && noticed < 0.6, `noticed at ${noticed} s`); // (contact due at 2.6 s, seen 2.2 s before)
  assert.ok(Math.abs(reacted - noticed - car.reaction) < 0.05, `reacted at ${reacted} s`);
  assert.ok(car.warning, 'sounding its horn');
  assert.ok(context.assess(car).time < 1.3, 'about a second before impact');
});

test('head-on, a driver brakes and swerves right and misses; hit from behind, it floors it and pulls aside', () => {
  const head = dodgeHarness();
  const h = head.run({ x: 0, z: 55, heading: Math.PI, seconds: 1.4 });
  assert.ok(head.car.evade > 1.5, `to the right (${head.car.evade.toFixed(2)} m)`);
  assert.equal(head.car.panicAcc, -head.context.AVOID_BRAKE, 'braking, but not so hard it can\'t swerve');
  assert.ok(head.run({ x: h.x, z: h.z, heading: Math.PI, seconds: 2 }).closest > 0, 'missed');
  const rear = dodgeHarness();
  const r = rear.run({ x: 0.4, z: -25, heading: 0, speed: 24 });
  assert.ok(rear.car.speed > 12, 'sped up');
  assert.ok(r.closest > 0, 'missed');
});

test('drivers swerve away from the side the player is on, and around a car beside them', () => {
  // the player 0.6 m to its right (-x): left
  const right = dodgeHarness();
  assert.ok(right.run({ x: -0.6, z: 55, heading: Math.PI }).closest > 0);
  assert.ok(right.car.dl < -0.5 || right.car.evade < 0);
  // head-on with a car keeping pace in the lane on its right: left, not into that car
  const beside = { x: -3.4, z: 0, yaw: 0, yawOffset: 0, speed: 12, vx: 0, vz: 0, half: 2.25, halfWidth: 0.86, edge: {} };
  const h = dodgeHarness({ others: [beside] });
  let leftmost = 0;
  const { closest } = h.run({ x: 0, z: 55, heading: Math.PI, onFrame: (v) => { leftmost = Math.max(leftmost, -v.dl); } });
  assert.ok(leftmost > 1, `swerved left (${leftmost.toFixed(2)} m)`);
  assert.ok(closest > 0 && boxGap(h.car, { x: beside.x, z: beside.z, heading: 0 }) > 0, 'missed both');
});

test('a player swerving late the way the driver went is not driven into', () => {
  // head-on, the curb close on the car's right: it goes left; the player swerves late (just after the driver has
  // made up its mind) to its own right (the car's left), then the other way. Either way the driver keeps re-judging,
  // and they miss
  for (const turn of [-0.9, 0.9]) {
    const { car, run } = dodgeHarness({ road: (x) => x >= -2.55 && x <= 8 });
    let first = 0;
    const { closest } = run({ x: 0, z: 55, heading: Math.PI, turn, turnAt: 1.1, onFrame: (v) => {
      if (!first && v.evadeSide) first = v.evadeSide;
    } });
    assert.equal(first, -1, 'went left first (no room on the right)');
    assert.ok(closest > 0, `missed the player swerving ${turn < 0 ? 'its own right' : 'its own left'} (${closest.toFixed(2)} m)`);
    assert.ok(Math.abs(car.dl) < 3.6 + 0.6, 'stayed on the road');
  }
});

test('a player crossing its way: the driver stands on the brakes and stops short', () => {
  const { car, run } = dodgeHarness();
  const { closest } = run({ x: 28, z: 26, heading: -Math.PI / 2, speed: 12 });
  assert.ok(closest > 0, `missed (${closest.toFixed(2)} m)`);
  assert.ok(car.speed < 4, `nearly stopped (${car.speed.toFixed(1)} m/s)`);
});

test('with no way out a driver holds its line and stands on the brakes', () => {
  const { car, run } = dodgeHarness({ road: (x) => Math.abs(x) <= 1.6 });
  run({ x: 0, z: 55, heading: Math.PI, seconds: 1.3 });
  assert.ok(car.panic);
  assert.equal(car.panicAcc, -car.driver.bMax);
  assert.ok(Math.abs(car.evade - car.dl) < 1e-9 && Math.abs(car.dl) < 0.2, 'kept to its line');
});

test('a player passing in the next lane or going away is no threat', () => {
  const { context, car } = dodgeHarness();
  Object.assign(context.player, { x: -3.6, z: -10, vx: 0, vz: 20, fx: 0, fz: 1, heading: 0 });
  assert.equal(context.assess(car).time, Infinity);
  Object.assign(context.player, { x: 0, z: 10, vx: 0, vz: 20 });
  assert.equal(context.assess(car).time, Infinity);
});

test('a car edges past a player standing half in its way, and waits behind one it can\'t get past', () => {
  // (its right is -x)
  const half = standoffHarness();
  const closest = half.stand({ x: 1.3, z: 8 });
  assert.ok(half.car.s > 13, `got past (at ${half.car.s.toFixed(1)} m)`);
  assert.ok(closest > 0, `without touching (${closest.toFixed(2)} m)`);
  // not before it has stood for a while
  const soon = standoffHarness();
  soon.stand({ x: 1.3, z: 8, seconds: 4 });
  assert.equal(soon.car.s, 0);
  for (const [name, options, spot] of [
    ['in the middle of its lane', {}, { x: 0, z: 8 }],
    ['across it', {}, { x: 1.3, z: 8, heading: Math.PI / 2 }],
    ['with the kerb on the free side', { road: (x) => x > -1.5 }, { x: 1.3, z: 8 }]
  ]) {
    const { car, stand } = standoffHarness(options);
    assert.ok(stand(spot) > 0 && car.s < 5, `${name}: it stays put (at ${car.s.toFixed(1)} m)`);
  }
});

test('beside a standing player a car drives on, unless its side would swing into it', () => {
  // its front past the player already, off its lane: back into it only once it is clear
  const { car, stand } = standoffHarness();
  car.dl = 1.9;
  car.s = 8;
  car.x = -1.9;
  car.z = 8;
  const closest = stand({ x: 0.2, z: 5.5 });
  assert.ok(car.s > 11, `drove on (at ${car.s.toFixed(1)} m)`);
  assert.ok(closest > 0, `${closest.toFixed(2)} m`);
});

test('a car stops behind a player standing in its lane rather than swerving, if it has the room to brake', () => {
  const h = dodgeHarness();
  h.context.playerGap = trafficFunction('playerGap', h.context);
  Object.assign(h.car, { speed: 8, pRight: 0, pWide: 0.86, pLong: 2.18 });
  const notice = (z) => {
    Object.assign(h.context.player, { x: 0, z, still: 3 });
    h.car.pAhead = z;
    h.context.calm(h.car);
    for (let k = 0; k < 90; k++) h.context.react(h.car, 1 / 60);
    return h.car.panic;
  };
  assert.equal(notice(20), false);
  assert.equal(notice(8), true, 'no longer if it is too close');
});

test('a car does not pull into a junction the player is crossing', () => {
  const { context, car } = dodgeHarness();
  Object.assign(context, { STANDOFF: 5, passes: () => false, EDGE_ASIDE: [],
    curvePoint: (c, s, out) => Object.assign(out, { x: 0, z: 5 + s, dx: 0, dz: 1 }) });
  const playerOn = trafficFunction('playerOn', context), way = { len: 20 };
  const put = (x, z, heading, speed, still = 0) => Object.assign(context.player, { x, z, heading, fx: Math.sin(heading),
    fz: Math.cos(heading), vx: Math.sin(heading) * speed, vz: Math.cos(heading) * speed, yawRate: 0, still });
  put(1, 14, Math.PI / 2, 0);
  assert.equal(playerOn(car, way), true, 'standing across its way');
  put(-12, 14, Math.PI / 2, 8);
  assert.equal(playerOn(car, way), true, 'about to cross it');
  put(12, 14, Math.PI / 2, 8);
  assert.equal(playerOn(car, way), false, 'gone past');
  put(0, 14, 0, 8);
  assert.equal(playerOn(car, way), false, 'driving on ahead of it, it is one to follow');
  put(1, 14, Math.PI / 2, 0, 9);
  assert.equal(playerOn(car, way), true, 'standing there for good, with no way past');
  context.passes = () => true;
  assert.equal(playerOn(car, way), false, '...or with one');
});

test('a turning player is expected on its arc', () => {
  const { context } = dodgeHarness();
  // at 10 m/s turning 0.5 rad/s (a 20 m radius) from heading +z: a quarter turn takes pi s
  Object.assign(context.player, { x: 0, z: 0, vx: 0, vz: 10, fx: 0, fz: 1, heading: 0, yawRate: 0.5 });
  const p = context.predictPlayer(Math.PI, {});
  assert.ok(Math.abs(p.x - 20) < 1e-6 && Math.abs(p.z - 20) < 1e-6, `at (${p.x}, ${p.z})`);
  assert.ok(Math.abs(p.fx - 1) < 1e-6 && Math.abs(p.fz) < 1e-6, 'heading +x');
});

// Steering: cars turn only as fast as their front wheels turn them, the wheels as fast as a person turns them
function steeringHarness() {
  const consts = ['CAR_DRIVER', 'BUS_DRIVER', 'SPIN_FRICTION', 'LOOK'].map((name) => source.match(new RegExp(`^ *const ${name} = .*$`, 'm'))?.[0])
    .concat(['bendA', 'bendB', 'at', 'lanePoint'].map((name) => source.match(new RegExp(`^  const ${name} = .*$`, 'm'))?.[0]));
  assert.ok(consts.every(Boolean), 'steering constants are present');
  const context = { ...LEVEL_ROADS, clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)), connector() {}, curvePoint() {}, linePoint };
  vm.runInNewContext(consts.join('\n').replace(/^\s*const /gm, 'var '), context);
  for (const name of ['steer', 'previewPoint', 'pathPoint', 'locate']) {
    context[name] = trafficFunction(name, context);
  }
  const edge = { line: makeLine([{ x: 0, z: 0 }, { x: 0, z: 5000 }]), len: 5000, lanes: [-1.8, 1.8] };
  const car = (speed, extra = {}) => {
    const v = { half: 2.25, axle: 1.38, driver: context.CAR_DRIVER, edge, lane: 0, s: 10, conn: null, trail: null,
      speed, dl: 0, dlv: 0, delta: 0, evade: 0, yaw: 0, nose: 0, yawRate: 0, yawVel: 0, tx: 0, tz: 1, x: 0, z: 0,
      move: { out: [0, 1], to: null }, ...extra };
    context.locate(v);
    return v;
  };
  // drive v on for `seconds` at 60 Hz, as drive() moves it along its path; the fastest it turns and turns the wheel
  const run = (v, seconds) => {
    let yawRate = 0, wheelRate = 0;
    for (let k = 0; k < seconds * 60; k++) {
      const { yaw, delta } = v;
      v.s += v.speed * Math.cos(v.nose) / 60;
      context.steer(v, 1 / 60);
      context.locate(v);
      yawRate = Math.max(yawRate, Math.abs(v.yaw - yaw) * 60);
      wheelRate = Math.max(wheelRate, Math.abs(v.delta - delta) * 60);
    }
    return { yawRate, wheelRate };
  };
  return { context, car, run };
}

test('a lane change is steered: the car turns only as fast as its wheels let it, and settles in its lane', () => {
  const { context, car, run } = steeringHarness();
  const v = car(12, { dl: 3.6 }); // (just changed lanes: 3.6 m right of its new lane's centre)
  const { yawRate, wheelRate } = run(v, 6);
  assert.ok(wheelRate <= context.CAR_DRIVER.steerRate + 1e-9, `wheel turned at ${wheelRate}`);
  assert.ok(yawRate * 12 <= 1.3 * context.CAR_DRIVER.aLat + 0.05, `turned at ${yawRate} rad/s`);
  assert.ok(Math.abs(v.dl) < 0.1 && Math.abs(v.yaw) < 0.02, 'in its lane, heading down it');
});

test('a panicking driver yanks the wheel, but the car still turns only as fast as the tyres grip', () => {
  const { context, car, run } = steeringHarness();
  const v = car(12, { evade: -2.2 });
  const { yawRate, wheelRate } = run(v, 1.5);
  assert.ok(wheelRate <= 3.5 * context.CAR_DRIVER.steerRate + 1e-9);
  assert.ok(yawRate * 12 <= context.CAR_DRIVER.grip + 0.05, `turned at ${yawRate} rad/s`);
  assert.ok(v.dl < -1.5, 'well out of the way after 1.5 s');
});

test('a standing car does not turn, however far it is off its line', () => {
  const { car, run } = steeringHarness();
  const v = car(0, { dl: 2 });
  run(v, 2);
  assert.equal(v.yaw, 0);
  assert.equal(v.dl, 2);
});

test('drivers stop short of someone lying in their way, not of someone off to the side', () => {
  const fallen = [];
  const fallenGap = trafficFunction('fallenGap', { pedestrianSystem: { fallen }, LOOKAHEAD: 70, LEVEL: 2.5, Math });
  const car = { x: 0, y: 0, z: 0, yaw: 0, half: 2.25, halfWidth: 0.9 };
  assert.equal(fallenGap(car), Infinity, 'nobody down');
  fallen.push({ x: 0.5, z: 20 });
  const gap = fallenGap(car);
  assert.ok(Math.abs(gap - (20 - 2.25 - 1.1)) < 1e-9, `stops a body's length short (${gap})`);
  fallen[0].x = 4; // lying on the sidewalk beside the lane
  assert.equal(fallenGap(car), Infinity);
  fallen[0].x = 0; fallen[0].z = -10; // behind it
  assert.equal(fallenGap(car), Infinity);
  fallen[0].z = 20;
  car.y = 7.5; // passing over them on a flyover
  assert.equal(fallenGap(car), Infinity);
});
