const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
let TELEPORT_LOCATIONS, LANDMARKS, inZone, blockAt, onGround, GEO;
test.before(async () => {
  ({ TELEPORT_LOCATIONS, LANDMARKS, inZone, blockAt, onGround } = await import('../js/city-config.js'));
  ({ GEO } = await import('../js/bahrain-geodata.js'));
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

test('every teleport button has a destination on a real roadway, heading along its traffic', () => {
  const buttons = [...read('index.html').matchAll(/data-teleport="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(Object.keys(TELEPORT_LOCATIONS).sort(), buttons.sort());
  for (const [name, { x, z, heading }] of Object.entries(TELEPORT_LOCATIONS)) {
    assert.ok(Number.isFinite(heading), `${name} has a heading`);
    assert.ok(inZone(x, z), `${name} is inside a full-detail zone`);
    assert.ok(onGround(x, z), `${name} stays out of the water`);
    assert.equal(blockAt(x, z), null, `${name} lands off the kerb islands`);
    const road = carriagewayAt(x, z);
    assert.ok(road.dist < road.width / 2, `${name} lands within the carriageway`);
    const along = Math.sin(heading) * road.dx + Math.cos(heading) * road.dz;
    assert.ok((road.dir ? along * road.dir : Math.abs(along)) > 0.9, `${name} doesn't face the traffic or the kerb`);
  }
});

test('arrivals at the landmarks are close by, with the gate and the twin towers in view', () => {
  const sights = { bab: 'bab', bwtc: 'bwtc', harbour: 'bfh_east', bahrainbay: 'fourseasons', avenues: 'avenues', museum: 'museum', souq: 'goldcity', galleria: 'galleria' };
  for (const [name, id] of Object.entries(sights)) {
    const { x, z, heading } = TELEPORT_LOCATIONS[name];
    const sight = LANDMARKS.find((l) => l.id === id);
    const distance = Math.hypot(sight.x - x, sight.z - z);
    assert.ok(distance > 15 && distance < (name === 'galleria' ? 380 : 320), `${name} arrives ${Math.round(distance)} m from it`); // (a mall 420 m long)
    // The mall and the museum are passed on the main road right beside them; the others lie ahead
    const ahead = ((sight.x - x) * Math.sin(heading) + (sight.z - z) * Math.cos(heading)) / distance;
    assert.ok(ahead > (name === 'avenues' || name === 'museum' ? -0.05 : 0.7), `${name} is ahead or abreast (${ahead.toFixed(2)})`);
  }
});

test('the arrival at Marassi Beach is on the coast road, the beach ahead', () => {
  const { x, z, heading } = TELEPORT_LOCATIONS.marassibeach, { ring } = LANDMARKS.find((l) => l.id === 'marassibeach');
  const ahead = ring.map((p) => ({ d: Math.hypot(p.x - x, p.z - z), cos: ((p.x - x) * Math.sin(heading) + (p.z - z) * Math.cos(heading)) / Math.hypot(p.x - x, p.z - z) }));
  assert.ok(ahead.every((p) => p.cos > 0.75), 'all of it is in front');
  assert.ok(Math.min(...ahead.map((p) => p.d)) < 200);
});

test('preset and map teleports share arrival resets and mark the resolved landing point', () => {
  const main = read('js/main.js');
  const start = main.indexOf('  function headingAlongStreet(');
  const end = main.indexOf('  const openMapBtn', start);
  const handlers = new Map();
  const calls = [];
  const landed = { x: -305.7, z: 5210 };
  let map;
  const environment = {
    TELEPORT_LOCATIONS,
    controllerManager: {
      teleportActiveTo: (...args) => { calls.push(['teleport', ...args]); return landed; }
    },
    touchControls: { reset: () => calls.push(['touch']) },
    gamepadControls: { reset: () => calls.push(['gamepad']) },
    cameraSystem: { resetForTeleport: () => calls.push(['camera']) },
    selectCamera: (...args) => calls.push(['selectCamera', ...args]),
    getLocationLabel: (x, z) => `${x}, ${z}`,
    nearestRoads: () => [{ dx: 0.6, dz: 0.8 }],
    cityBlocks: { allBlocks: [] },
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
  for (const [name, point] of Object.entries(TELEPORT_LOCATIONS)) {
    calls.length = 0;
    handlers.get(name)();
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
});
