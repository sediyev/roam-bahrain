const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
let TELEPORT_LOCATIONS, LANDMARKS, zoneAt, blockAt, onGround, clampToGround, GEO;
const arrivals = {}; // where each of them leads to: only the area itself knows (js/city-config.js)
/** Loads an area, and what city-config.js says of it */
async function goTo(area) {
  const data = await import('../js/bahrain-geodata.js');
  await data.loadArea(area);
  ({ TELEPORT_LOCATIONS, LANDMARKS, zoneAt, blockAt, onGround, clampToGround } = await import('../js/city-config.js'));
  ({ GEO } = data);
}
test.before(async () => {
  await goTo('manama');
  const { ZONES } = await import('../js/city-config.js');
  for (const area of ZONES.map((zone) => zone.id).reverse()) { // (Manama last: it is the one that is loaded then)
    await goTo(area);
    for (const [name, place] of Object.entries(TELEPORT_LOCATIONS)) if (place.area === area) arrivals[name] = place.arrive();
  }
});

// The mapped carriageway nearest to a point: { dist, width, name, dir, dx, dz } with (dx, dz) along the line
function carriagewayAt(x, z) {
  const { nodes, links, names } = GEO.roadGraph;
  let best = { dist: Infinity };
  for (const [a, b, name, width, , dir, inner] of links) {
    const pts = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    for (let i = 2; i < pts.length; i += 2) {
      const ax = pts[i - 2], az = pts[i - 1], lx = pts[i] - ax, lz = pts[i + 1] - az, len = Math.hypot(lx, lz) || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * lx + (z - az) * lz) / (len * len)));
      const dist = Math.hypot(ax + lx * t - x, az + lz * t - z);
      if (dist < best.dist) best = { dist, width, name: names[name], dir, dx: lx / len, dz: lz / len };
    }
  }
  return best;
}

// These lead to the sight itself, not to a street: the wall of Bahrain Fort, the race track, the gate of the Tree of Life
const AT_THE_SIGHT = { fort: 'fort', racetrack: 'bic', treegate: 'tree' };

test('every teleport button has a destination on a real roadway, heading along its traffic', async () => {
  const buttons = [...read('index.html').matchAll(/data-teleport="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(Object.keys(TELEPORT_LOCATIONS).sort(), buttons.sort());
  assert.deepEqual(Object.keys(arrivals).sort(), buttons, 'each is in one of the areas');
  let area = null;
  for (const [name, { x, z, heading }] of Object.entries(arrivals)) {
    if (area !== TELEPORT_LOCATIONS[name].area) await goTo(area = TELEPORT_LOCATIONS[name].area);
    assert.ok(Number.isFinite(heading), `${name} has a heading`);
    assert.equal(zoneAt(x, z).id, area, `${name} is inside its area`);
    assert.ok(onGround(x, z), `${name} stays out of the water`);
    assert.equal(blockAt(x, z), null, `${name} lands off the kerb islands`);
    if (name in AT_THE_SIGHT) {
      const { x: sx, z: sz, w, d } = LANDMARKS.find((l) => l.id === AT_THE_SIGHT[name]);
      assert.ok(Math.hypot(sx - x, sz - z) < Math.max(w, d) / 2 + 300, `${name} is by its sight`);
      continue;
    }
    const road = carriagewayAt(x, z);
    assert.ok(road.dist < road.width / 2, `${name} lands within the carriageway`);
    const along = Math.sin(heading) * road.dx + Math.cos(heading) * road.dz;
    assert.ok((road.dir ? along * road.dir : Math.abs(along)) > 0.9, `${name} doesn't face the traffic or the kerb`);
  }
});

test('arrivals at the landmarks are close by, with the gate and the twin towers in view', () => {
  const sights = { bab: 'bab', bwtc: 'bwtc', harbour: 'bfh_east', bahrainbay: 'fourseasons', avenues: 'avenues', museum: 'museum', souq: 'goldcity', galleria: 'galleria' };
  for (const [name, id] of Object.entries(sights)) {
    const { x, z, heading } = arrivals[name];
    const sight = LANDMARKS.find((l) => l.id === id);
    const distance = Math.hypot(sight.x - x, sight.z - z);
    assert.ok(distance > 15 && distance < (name === 'galleria' ? 380 : 320), `${name} arrives ${Math.round(distance)} m from it`); // (a mall 420 m long)
    // The mall and the museum are passed on the main road right beside them; the others lie ahead
    const ahead = ((sight.x - x) * Math.sin(heading) + (sight.z - z) * Math.cos(heading)) / distance;
    assert.ok(ahead > (name === 'avenues' || name === 'museum' ? -0.05 : 0.7), `${name} is ahead or abreast (${ahead.toFixed(2)})`);
  }
});

test('the arrival at Marassi Beach is on the coast road, the beach ahead', () => {
  const { x, z, heading } = arrivals.marassibeach, { ring } = LANDMARKS.find((l) => l.id === 'marassibeach');
  const ahead = ring.map((p) => ({ d: Math.hypot(p.x - x, p.z - z), cos: ((p.x - x) * Math.sin(heading) + (p.z - z) * Math.cos(heading)) / Math.hypot(p.x - x, p.z - z) }));
  assert.ok(ahead.every((p) => p.cos > 0.75), 'all of it is in front');
  assert.ok(Math.min(...ahead.map((p) => p.d)) < 200);
});

test('preset and map teleports share arrival resets and mark the resolved landing point', async () => {
  await goTo('manama');
  const main = read('js/main.js');
  const start = main.indexOf('  function headingAlongStreet(');
  const end = main.indexOf('  const openMapBtn', start);
  const handlers = new Map();
  const calls = [];
  let arrive = null; // what is to happen behind the curtain, once the other area is there
  const landed = { x: -305.7, z: 5210 };
  let map;
  const environment = {
    TELEPORT_LOCATIONS, zoneAt, clampToGround,
    travel: { here: { id: 'manama' }, go: (area, place) => { calls.push(['curtain', area]); arrive = place; } },
    controllerManager: {
      activeMode: 'car',
      teleportActiveTo: (...args) => { calls.push(['teleport', ...args]); return landed; }
    },
    touchControls: { reset: () => calls.push(['touch']) },
    gamepadControls: { reset: () => calls.push(['gamepad']) },
    cameraSystem: { resetForTeleport: () => calls.push(['camera']) },
    selectCamera: (...args) => calls.push(['selectCamera', ...args]),
    getLocationLabel: (x, z) => `${x}, ${z}`,
    nearestRoads: () => [{ dx: 0.6, dz: 0.8 }],
    world: { allBlocks: [] },
    BahrainMapSystem: class {
      constructor(options) { this.onTeleport = options.onTeleport; map = this; }
    },
    teleportButtons: Object.keys(TELEPORT_LOCATIONS).map((key) => ({
      getAttribute: () => key,
      addEventListener: (_event, handler) => handlers.set(key, handler)
    })),
    closePopovers: () => {}
  };
  vm.runInNewContext(main.slice(start, end), environment);
  for (const [name, { area }] of Object.entries(TELEPORT_LOCATIONS)) {
    calls.length = 0;
    handlers.get(name)();
    const point = arrivals[name];
    if (area !== 'manama') {
      assert.deepEqual(calls, [['curtain', area]], 'nobody arrives before the area is there');
      calls.length = 0;
      await goTo(area);
      arrive();
      await goTo('manama');
    }
    assert.deepEqual(calls, [
      ['teleport', point.x, point.z, point.heading], ['touch'], ['gamepad'], ['camera'], ['selectCamera', 'chase', true]
    ]);
    assert.equal(map.waypoint.x, landed.x);
    assert.equal(map.waypoint.z, landed.z);
  }
  map.waypoint = { x: 100, z: 200, name: 'inside a building' };
  calls.length = 0;
  map.onTeleport(100, 200);
  assert.ok(Math.abs(calls[0][3] - Math.atan2(0.6, 0.8)) < 1e-9, 'arrivals by map face along the street');
  assert.equal(map.waypoint.x, landed.x, 'map marker follows the safe position returned by the controller');
  assert.equal(map.waypoint.z, landed.z);
  assert.equal(map.waypoint.name, `${landed.x}, ${landed.z}`);

  // To a place in another area: which area shows on the map, the ground there only once it is loaded
  calls.length = 0;
  const shore = LANDMARKS.find((l) => l.id === 'marassibeach');
  map.onTeleport(shore.x + 400, shore.z);
  assert.deepEqual(calls, [['curtain', 'marassi']]);
  await goTo('marassi');
  assert.equal(onGround(shore.x + 400, shore.z), false);
  arrive();
  const [, x, z] = calls[1];
  assert.ok(onGround(x, z) && Math.hypot(x - shore.x, z - shore.z) < 400, 'not in the sea');
});
