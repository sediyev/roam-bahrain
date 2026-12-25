const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData, areaIndex } = require('./helpers/areas.cjs');

const source = readFileSync(join(__dirname, '../js/bahrain-map.js'), 'utf8');

class Path2D {
  rings = [];
  moveTo(x, z) { this.rings.push([[x, z]]); }
  lineTo(x, z) { this.rings.at(-1).push([x, z]); }
  closePath() {}
}

const { boxLookups } = loadModule(readFileSync(join(__dirname, '../js/polygon.js'), 'utf8'));
// What city-config.js says of its zones, the first of them being loaded
function zones(ZONES) {
  const { at, nearest, onBorder } = boxLookups(ZONES);
  return { ZONES, AREA: ZONES[0], zoneAt: at, inZone: (x, z) => at(x, z) !== null, nearestZone: nearest, onZoneBorder: onBorder };
}

// An empty map, 20 km wide, for the tests of the viewport and its input
const square = (r) => [-r, -r, r, -r, r, r, -r, r];
const ZONE = { id: 'here', minX: -10000, maxX: 10000, minZ: -10000, maxZ: 10000 };
const EMPTY = {
  './bahrain-geodata.js': areaData({ roadGraph: { nodes: [], links: [] } }, ZONE),
  './areas-geodata.js': areaIndex([ZONE]),
  './country-geodata.js': { COUNTRY: { cell: 1000, cells: [], land: [[square(10000)]], roads: [] } },
  './city-config.js': {
    ...zones([ZONE]),
    GROUND: [], BLOCKS: [], GROUNDS: [], ROADS: [], DISTRICTS: [], LANDMARKS: [], FAR_LANDMARKS: [],
    clampToGround: (x, z) => ({ x, z }),
    nearestRoads: () => [],
    getLocationLabel: (x, z) => `${x}, ${z}`,
    isTypingInField: () => false
  }
};
// The real zone in a country that is one big rectangle around it
const REAL = {
  './country-geodata.js': { COUNTRY: { cell: 1000, cells: [], land: [[[-25000, -11000, 25000, -11000, 25000, 60000, -25000, 60000]]], roads: [] } }
};
test.before(async () => {
  REAL['./city-config.js'] = await import('../js/city-config.js');
  REAL['./bahrain-geodata.js'] = await import('../js/bahrain-geodata.js');
  REAL['./areas-geodata.js'] = await import('../js/areas-geodata.js');
});
const goTo = (id) => REAL['./bahrain-geodata.js'].loadArea(id);
test.beforeEach(() => goTo('manama'));

test('surveyed building courtyards remain holes in the map footprint layer', () => {
  const { footprintLayers } = loadModule(source + '\nexport { footprintLayers };', {
    globals: { Path2D },
    imports: EMPTY
  });
  const ring = (x0, z0, x1, z1) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
  const layers = footprintLayers([{ footprints: [{ h: 120, pts: ring(0, 0, 20, 20), holes: [ring(5, 5, 15, 15)] }] }]);
  const [tile] = layers.tones[2].tiles.values();
  const areas = tile.path.rings.map((r) => r.reduce((sum, p, i) => {
    const q = r[(i + 1) % r.length];
    return sum + p[0] * q[1] - q[0] * p[1];
  }, 0) / 2);
  assert.deepEqual(areas, [400, -100], 'opposite winding cuts the courtyard out under the nonzero fill rule');
});

for (const [width, height, dpr] of [[500, 300, 1], [320, 180, 1.5], [1920, 1080, 2]]) {
  test(`map clicks match rendered world positions at ${width}x${height}, DPR ${dpr}`, () => {
    const window = { innerWidth: width, innerHeight: height, devicePixelRatio: dpr };
    const { BahrainMapSystem } = loadModule(source, { globals: { window, document: {}, performance: { now: () => 0 } }, imports: EMPTY });
    const map = Object.create(BahrainMapSystem.prototype);
    // Capture the production render viewport; drawing primitives are irrelevant to coordinate conversion.
    const context = new Proxy({}, { get: () => () => {} });
    let view;
    Object.assign(map, {
      fullCanvas: { clientWidth: width, clientHeight: height },
      fullCtx: context,
      fullStatic: { getContext: () => context },
      isFullMapOpen: true,
      viewCenterX: 200,
      viewCenterZ: -300,
      viewZoom: 0.5,
      controllerManager: { getActiveEntity: () => ({ position: { x: 200, z: -300 }, heading: 0 }) },
      renderFullMapStatic: (_context, viewport) => { view = viewport; }
    });
    map.resizeFullCanvas();
    map.renderFullMap();

    for (const point of [{ x: 200, z: -300 }, { x: 325, z: -375 }]) {
      // Convert the renderer's centred coordinates through the canvas backing store to CSS pixels.
      const screenX = (view.toX(point.x) + view.w / 2) * view.dpr * width / map.fullCanvas.width;
      const screenY = (view.toY(point.z) + view.h / 2) * view.dpr * height / map.fullCanvas.height;
      const clicked = map.screenToWorld(screenX, screenY, width, height);
      // The pixel budget can yield a fractional DPR; integer backing sizes may round by less than one pixel.
      const tolerance = 1 / (view.s * view.dpr);
      assert.ok(Math.abs(clicked.x - point.x) < tolerance, `clicked x ${clicked.x} should match drawn x ${point.x}`);
      assert.ok(Math.abs(clicked.z - point.z) < tolerance, `clicked z ${clicked.z} should match drawn z ${point.z}`);
    }
  });
}

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    dispatch(type, event = {}) {
      for (const listener of listeners.get(type) || []) listener(event);
    }
  };
}

function classList() {
  const names = new Set();
  return {
    add: (name) => names.add(name),
    remove: (name) => names.delete(name),
    contains: (name) => names.has(name),
    toggle(name, enabled) { if (enabled) names.add(name); else names.delete(name); }
  };
}

function mapHarness({ imports = EMPTY, activeMode = 'car', position = { x: 1000, z: 2000 } } = {}) {
  const window = { ...eventTarget(), innerWidth: 200, innerHeight: 200 };
  const canvas = {
    ...eventTarget(), style: {}, clientWidth: 200, clientHeight: 200,
    getContext: () => ({}),
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 200 })
  };
  const controls = eventTarget();
  const wrapper = { classList: classList() };
  const zoomIn = eventTarget(), zoomOut = eventTarget(), viewAll = eventTarget();
  const hoverInfo = { textContent: '', classList: classList() };
  const elements = {
    'fullmap-canvas': canvas, 'fullmap-canvas-wrap': wrapper,
    'fullmap-modal': { classList: classList() },
    'map-zoom-in': zoomIn, 'map-zoom-out': zoomOut, 'map-view-all': viewAll, 'fullmap-hover-info': hoverInfo,
    'map-pick': { hidden: true }, 'map-pick-name': {}, 'map-pick-sub': {}, 'map-pick-go': eventTarget(), 'map-pick-close': eventTarget()
  };
  const document = {
    ...eventTarget(), hidden: false,
    getElementById: (id) => elements[id] || null,
    querySelectorAll: () => []
  };
  const captured = new Set();
  canvas.setPointerCapture = (id) => captured.add(id);
  canvas.hasPointerCapture = (id) => captured.has(id);
  canvas.releasePointerCapture = (id) => {
    captured.delete(id);
    canvas.dispatch('lostpointercapture', { pointerId: id });
  };
  const clock = { now: 1000 };
  const { BahrainMapSystem } = loadModule(source, {
    globals: { window, document, Path2D, performance: { now: () => clock.now }, requestAnimationFrame: () => 0 }, imports
  });
  const teleports = [], toggles = [], flights = [];
  const controllerManager = { activeMode, getActiveEntity: () => ({ position, type: activeMode }) };
  const map = new BahrainMapSystem({
    controllerManager,
    onTeleport: (x, z) => teleports.push([x, z]),
    onToggle: (open) => toggles.push(open),
    onFly: () => {
      flights.push(1);
      controllerManager.activeMode = 'helicopter';
    }
  });
  // Exercise the real viewport/input state without drawing the map's geographic layers.
  map.renderFullMap = () => {};
  map.toggleFullMap(true);
  map.viewZoom = 1;
  return {
    map, canvas, controls, wrapper, window, document, captured, teleports, toggles, flights, zoomIn, zoomOut, viewAll, hoverInfo, clock, elements,
    pointer(target, type, id, x = 110, y = 120, pointerType = 'touch', button = 0) {
      const event = { pointerId: id, clientX: x, clientY: y, pointerType, button, timeStamp: clock.now += 10, preventDefault() {} };
      (captured.has(id) ? canvas : target).dispatch(type, event);
      window.dispatch(type, event);
    }
  };
}

test('unrelated touches cannot move or release the map pan', () => {
  const h = mapHarness();
  assert.equal(h.canvas.style.touchAction, 'none');
  h.pointer(h.canvas, 'pointerdown', 1);
  h.pointer(h.controls, 'pointerdown', 2);
  h.pointer(h.controls, 'pointermove', 2, 190);
  h.pointer(h.controls, 'pointerup', 2);
  assert.equal(h.map.viewCenterX, 1000);
  assert.equal(h.map.isPanning, true);
  assert.equal(h.map.picked, null);

  h.pointer(h.controls, 'pointermove', 1, 130);
  assert.equal(h.map.viewCenterX, 980);
  h.pointer(h.controls, 'pointerup', 1, 130);
  assert.equal(h.map.isPanning, false);
  assert.equal(h.wrapper.classList.contains('is-panning'), false);
  assert.equal(h.teleports.length, 0);
  assert.equal(h.map.picked, null);
});

test('a mouse drag is not joined by other pointers', () => {
  const h = mapHarness();
  h.pointer(h.canvas, 'pointerdown', 1, 110, 120, 'mouse');
  h.pointer(h.canvas, 'pointerdown', 3);
  h.pointer(h.canvas, 'pointermove', 3, 190);
  h.pointer(h.canvas, 'pointercancel', 3);
  assert.equal(h.map.pinch, null);
  assert.equal(h.map.viewCenterX, 1000);
  assert.equal(h.map.isPanning, true);
  h.pointer(h.canvas, 'pointerup', 1, 110, 120, 'mouse');
  assert.equal(h.teleports.length, 1, 'and still ends as the click it was');
});

test('a mouse click teleports once and releases capture', () => {
  const h = mapHarness();
  h.pointer(h.canvas, 'pointerdown', 1, 110, 120, 'mouse');
  h.pointer(h.canvas, 'pointerup', 1, 110, 120, 'mouse');
  assert.deepEqual(h.teleports, [[1000, 2000]]);
  assert.equal(h.map.waypoint.name, '1000, 2000');
  assert.equal(h.captured.size, 0);
  assert.equal(h.map.isPanning, false);
});

test('a tap shows the place with a button, which goes there and closes the map', () => {
  const h = mapHarness();
  const before = h.map.waypoint;
  h.pointer(h.canvas, 'pointerdown', 1, 160);
  h.pointer(h.canvas, 'pointerup', 1, 166);
  assert.equal(h.teleports.length, 0, 'a stray tap leaves the player where he is');
  assert.equal(h.elements['map-pick'].hidden, false);
  assert.equal(h.elements['map-pick-name'].textContent, '1056, 2000');
  assert.equal(h.elements['map-pick-go'].textContent, 'Go here');
  assert.deepEqual([h.map.waypoint.x, h.map.waypoint.z], [1056, 2000], 'the route leads there meanwhile');
  h.elements['map-pick-close'].dispatch('click');
  assert.equal(h.elements['map-pick'].hidden, true);
  assert.equal(h.map.waypoint, before);
  h.clock.now += 1000;
  h.pointer(h.canvas, 'pointerdown', 2);
  h.pointer(h.canvas, 'pointerup', 2);
  // (the first tap, low on the screen, moved the map up from under the panel)
  assert.ok((h.map.picked.z - h.map.viewCenterZ) * h.map.viewZoom < 0);
  h.elements['map-pick-go'].dispatch('click');
  assert.deepEqual(h.teleports, [[1000, 2030]]);
  assert.equal(h.map.isFullMapOpen, false);
  assert.equal(h.map.picked, null);
});

test('a place without streets is offered by helicopter', () => {
  const h = mapHarness();
  h.map.pick(20000, 0, 'Far');
  assert.equal(h.elements['map-pick-go'].textContent, 'Fly here');
  h.map.goToPick();
  assert.equal(h.flights.length, 1);
  assert.deepEqual(h.teleports, [[10000, 0]], 'as far as the country goes');
});

test('two fingers zoom about the point between them, a third is ignored and the last one goes on panning', () => {
  const h = mapHarness();
  h.pointer(h.canvas, 'pointerdown', 1, 90);
  h.pointer(h.canvas, 'pointerdown', 2, 170);
  const between = h.map.pointAt(130, 120);
  h.pointer(h.canvas, 'pointerdown', 3, 20);
  h.pointer(h.canvas, 'pointermove', 3, 60);
  assert.equal(h.map.viewZoom, 1);
  h.pointer(h.canvas, 'pointermove', 1, 50);
  h.pointer(h.canvas, 'pointermove', 2, 210);
  assert.equal(h.map.viewZoom, 2);
  const after = h.map.pointAt(130, 120);
  assert.ok(Math.hypot(after.x - between.x, after.z - between.z) < 1e-6, 'the place between the fingers stays there');
  h.pointer(h.canvas, 'pointerup', 1, 50);
  assert.equal(h.map.isPanning, true);
  const x = h.map.viewCenterX;
  h.pointer(h.canvas, 'pointermove', 2, 190);
  assert.equal(h.map.viewCenterX, x + 10);
  h.clock.now += 500;
  h.pointer(h.canvas, 'pointerup', 2, 190);
  assert.equal(h.map.picked, null, 'a pinch is no tap');
  assert.equal(h.map.motion, null, 'a finger that rested leaves the map at rest');
  assert.equal(h.captured.size, 0);
});

test('a double tap zooms in about the finger and picks nothing', () => {
  const h = mapHarness();
  const at = h.map.pointAt(150, 90);
  for (const id of [1, 2]) {
    h.pointer(h.canvas, 'pointerdown', id, 150, 90);
    h.pointer(h.canvas, 'pointerup', id, 150, 90);
  }
  assert.equal(h.map.picked, null);
  h.clock.now += 300;
  h.map.stepMotion(h.clock.now);
  assert.ok(Math.abs(h.map.viewZoom - 2.2) < 1e-9);
  const now = h.map.pointAt(150, 90);
  assert.ok(Math.hypot(now.x - at.x, now.z - at.z) < 1e-6);
  assert.equal(h.map.motion, null);
});

test('a map let go in motion glides on, slows down and stops; a touch halts it without picking', () => {
  const h = mapHarness();
  const fling = (id) => {
    h.pointer(h.canvas, 'pointerdown', id, 150);
    for (let i = 1; i <= 5; i++) h.pointer(h.canvas, 'pointermove', id, 150 - i * 10);
    h.pointer(h.canvas, 'pointerup', id, 100);
  };
  fling(1);
  assert.equal(h.map.viewCenterX, 1050);
  let last = 1050, step = Infinity;
  for (let i = 0; i < 200 && h.map.motion; i++) {
    h.map.stepMotion(h.clock.now += 16);
    assert.ok(h.map.viewCenterX - last <= step + 1e-9);
    step = h.map.viewCenterX - last;
    last = h.map.viewCenterX;
  }
  assert.equal(h.map.motion, null);
  assert.ok(last > 1100 && last < 1500, `glided to ${last}`);
  fling(2);
  h.pointer(h.canvas, 'pointerdown', 3);
  h.pointer(h.canvas, 'pointerup', 3);
  assert.equal(h.map.motion, null);
  assert.equal(h.map.picked, null);
});

test('found places keep clear of the keyboard and get the button too', () => {
  const h = mapHarness({ imports: REAL });
  h.map.touch = true;
  h.map.hiddenBelow = 80;
  h.map.search('Riffa');
  assert.equal(h.map.picked.name, 'Riffa');
  const y = (h.map.picked.z - h.map.viewCenterZ) * h.map.viewZoom;
  assert.ok(Math.abs(y + 40) < 1e-6, `${y} px from the middle`);
  h.map.search('road 1704');
  assert.equal(h.map.picked.name, 'Road 1704');
  h.map.search('no such place');
  assert.equal(h.map.picked, null);
  assert.equal(h.elements['map-pick'].hidden, true);
});

for (const type of ['touch', 'mouse']) for (const interruption of ['pointercancel', 'lostpointercapture', 'blur', 'hidden', 'close']) {
  test(`${interruption} cancels a map ${type === 'mouse' ? 'click' : 'tap'} without teleporting or leaving a drag active`, () => {
    const h = mapHarness();
    h.pointer(h.canvas, 'pointerdown', 1, 110, 120, type);
    if (interruption === 'blur') h.window.dispatch('blur');
    else if (interruption === 'hidden') {
      h.document.hidden = true;
      h.document.dispatch('visibilitychange');
    } else if (interruption === 'close') h.map.toggleFullMap(false);
    else if (interruption === 'lostpointercapture') h.canvas.releasePointerCapture(1);
    else h.pointer(h.canvas, interruption, 1, 110, 120, type);
    h.pointer(h.canvas, 'pointerup', 1, 110, 120, type);
    assert.equal(h.teleports.length, 0);
    assert.equal(h.map.picked, null);
    assert.equal(h.map.isPanning, false);
    assert.equal(h.captured.size, 0);
    assert.equal(h.wrapper.classList.contains('is-panning'), false);
    if (interruption === 'close') {
      assert.deepEqual(h.toggles, [true, false]);
      h.map.toggleFullMap(true);
      h.map.viewZoom = 1;
    }
    h.pointer(h.canvas, 'pointerdown', 2, 110, 120, type);
    h.pointer(h.canvas, 'pointerup', 2, 110, 120, type);
    assert.equal(type === 'mouse' ? h.teleports.length : Number(!!h.map.picked), 1);
  });
}

test('a pointer released outside the map or far from its start does not teleport', () => {
  const h = mapHarness();
  for (const type of ['mouse', 'touch']) {
    h.pointer(h.canvas, 'pointerdown', 1, 205, 120, type);
    h.pointer(h.controls, 'pointerup', 1, 215, 120, type);
    h.pointer(h.canvas, 'pointerdown', 2, 110, 120, type);
    h.pointer(h.canvas, 'pointerup', 2, 130, 120, type);
    assert.equal(h.teleports.length, 0);
    assert.equal(h.map.picked, null);
  }
});

test('mouse hover and zoom buttons remain available without a pan', () => {
  const h = mapHarness();
  h.pointer(h.canvas, 'pointermove', 1, 120, 130, 'mouse');
  assert.equal(h.hoverInfo.textContent, '1010, 2010 · Click to teleport here');
  h.pointer(h.canvas, 'pointermove', 2, 180, 130);
  assert.equal(h.hoverInfo.textContent, '1010, 2010 · Click to teleport here', 'untracked touch does not update hover');
  h.zoomIn.dispatch('click');
  assert.equal(h.map.viewZoom, 1.45);
  h.zoomOut.dispatch('click');
  assert.equal(h.map.viewZoom, 1);
});

test('the map opens on the player and pans and zooms no further than the country', () => {
  const h = mapHarness({ position: { x: 1000, z: 2000 } });
  h.map.setView(5, 5, 1);
  h.map.toggleFullMap(true);
  assert.deepEqual([h.map.viewCenterX, h.map.viewCenterZ], [1000, 2000]);
  assert.ok(h.map.viewZoom >= 0.4 && h.map.viewZoom <= 1, 'close enough to show the neighbourhood');
  h.map.setView(1e6, -1e6, 1e6);
  assert.deepEqual([h.map.viewCenterX, h.map.viewCenterZ], [10000, -10000]);
  const closest = h.map.viewZoom;
  h.map.setView(0, 0, 1e-9);
  assert.ok(h.map.viewZoom > 0 && h.map.viewZoom < closest);
});

// What a search leaves: its status text and the streets it lit up
function search(h, text) {
  h.map.search(text);
  return { text: h.hoverInfo.textContent, streets: [...h.map.searchHits].map((s) => s.name), x: h.map.viewCenterX, z: h.map.viewCenterZ };
}

test('streets are found by number and name in both languages, however they are spelled', () => {
  const h = mapHarness({ imports: REAL });
  for (const text of ['Road 1704', 'road 1704', 'Rd 1704', '1704', 'طريق ١٧٠٤']) {
    const found = search(h, text);
    assert.deepEqual(found.streets, ['Road 1704'], text);
    const near = REAL['./city-config.js'].nearestRoads(found.x, found.z, 150).some(({ road }) => road.name === 'Road 1704');
    assert.ok(near, `${text} brings the street into view`);
  }
  for (const text of ['king faisal highway', 'King Faisal Hwy', 'شارع الملك فيصل']) {
    assert.deepEqual(search(h, text).streets, ['King Faisal Highway'], text);
  }
  assert.ok(search(h, 'sheikh hamad').streets.includes('Shaikh Hamad Causeway'));
});

test('two streets find their corner', () => {
  const h = mapHarness({ imports: REAL });
  const { nearestRoads } = REAL['./city-config.js'];
  for (const text of ['Government Avenue & Isa Al Kabeer Avenue', 'isa al kabeer ave and government ave']) {
    const found = search(h, text);
    assert.deepEqual(found.streets.sort(), ['Government Avenue', 'Isa Al Kabeer Avenue'], text);
    const names = nearestRoads(found.x, found.z, 30).map(({ road }) => road.name);
    assert.ok(names.includes('Government Avenue') && names.includes('Isa Al Kabeer Avenue'), `${text} goes to the corner`);
  }
});

test('landmarks, neighbourhoods and towns are found, unknown names say so and clearing restores the hint', () => {
  const h = mapHarness({ imports: REAL });
  h.hoverInfo.textContent = 'hint';
  const { LANDMARKS, FAR_LANDMARKS, DISTRICTS } = REAL['./city-config.js'];
  const places = [...LANDMARKS, ...FAR_LANDMARKS, ...DISTRICTS];
  for (const { name } of places) {
    const found = search(h, name);
    // (a neighbourhood may share its name with the short one of the landmark in it)
    const centred = places.find((p) => p.name === found.text && Math.hypot(p.x - found.x, p.z - found.z) < 1);
    assert.ok(centred && [centred.name, centred.short].includes(name), `${name} finds ${found.text}`);
  }
  assert.equal(search(h, 'Riffa').text, 'Riffa');
  const missing = search(h, '5th & 42nd');
  assert.match(missing.text, /^Nothing called/);
  assert.equal(missing.streets.length, 0);
  assert.equal(search(h, '').text, 'hint');
});

test('streets of the other areas are found too, as a point to go to; of equal names that of the loaded area comes first', async () => {
  const { AREAS } = REAL['./areas-geodata.js'], [name, , x, z] = AREAS.streets.marassi.find(([n]) => !AREAS.streets.manama.some(([m]) => m.includes(n)));
  const h = mapHarness({ imports: REAL }), found = search(h, name);
  assert.deepEqual([found.text.split(' · ')[0], found.x, found.z, found.streets], [name, x, z, []], 'from Manama, a place on the map');
  await goTo('marassi');
  assert.deepEqual(search(mapHarness({ imports: REAL }), name).streets, [name], 'once there, the whole street lights up');
  const shared = AREAS.streets.manama.find(([n]) => AREAS.streets.marassi.some(([m]) => m === n));
  if (shared) assert.deepEqual(search(mapHarness({ imports: REAL }), shared[0]).streets, [shared[0]]);
});

test('map clicks land the helicopter anywhere and everyone else on the ground inside the nearest zone', async () => {
  const { ZONES, zoneAt, nearestZone, onGround } = REAL['./city-config.js'], byId = (id) => ZONES.find((zone) => zone.id === id);
  const [manama, marassi] = ZONES;
  const gulf = { x: -600, z: -800 }, isaTown = { x: -2780, z: 6690 }, abroad = { x: 1e5, z: 1e5 }, amwaj = { x: 8820, z: -6020 };
  assert.equal(onGround(gulf.x, gulf.z), false);
  for (const activeMode of ['person', 'car', 'cyclist']) {
    // (in an area that isn't loaded, where the ground is shows only on arrival: js/main.js, teleportTo)
    for (const loaded of [marassi, manama]) {
      await goTo(loaded.id);
      const { map } = mapHarness({ imports: REAL, activeMode });
      for (const [point, zone] of [[gulf, manama], [isaTown, byId('jidhafs')], [abroad, byId('treeoflife')], [amwaj, byId('amwaj')], [{ x: 7300, z: -7300 }, marassi]]) {
        const { x, z } = map.landingPoint(point);
        assert.equal(zoneAt(x, z), zone, `${activeMode} lands in ${zone.name}`);
        assert.equal(nearestZone(point.x, point.z), zone);
        assert.equal(onGround(x, z), zone === loaded, `${activeMode} lands on the ground`);
      }
    }
    const { map } = mapHarness({ imports: REAL, activeMode });
    assert.match(map.describe(isaTown), /Only the helicopter goes there$/);
    assert.match(map.describe(amwaj), /Click to teleport here$/);
  }
  const { map } = mapHarness({ imports: REAL, activeMode: 'helicopter' });
  for (const point of [gulf, isaTown]) {
    const { x, z } = map.landingPoint(point);
    assert.deepEqual({ x, z }, point);
  }
  assert.ok(map.landingPoint(abroad).x <= 25000, 'the helicopter stays over the country');
  assert.match(map.describe(isaTown), /^Isa Town .*Click to teleport here$/);
});

test('the GPS route follows the streets to the waypoint, the helicopter flies straight', () => {
  const { blockAt, onGround, TELEPORT_LOCATIONS } = REAL['./city-config.js'];
  const { map } = mapHarness({ imports: REAL });
  const [bab, museum] = ['bab', 'museum'].map((id) => TELEPORT_LOCATIONS[id].arrive());
  map.waypoint = { x: museum.x, z: museum.z, name: '' };
  const from = { x: bab.x, z: bab.z };
  const route = map.routeFrom({ position: from, type: 'car' });
  let length = 0;
  for (let i = 1; i < route.length; i++) length += Math.hypot(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z);
  const direct = Math.hypot(museum.x - bab.x, museum.z - bab.z);
  assert.ok(length > direct && length < direct * 2.5, `${Math.round(length)} m along the streets for ${Math.round(direct)} m`);
  for (const { x, z } of route.slice(1, -1)) assert.ok(onGround(x, z) && !blockAt(x, z), `(${x}, ${z}) is on the roadway`);
  assert.equal(map.routeFrom({ position: from, type: 'helicopter' }).length, 2);
});

test('no route leads from one zone to the other: the line to the waypoint is straight there', async () => {
  const { TELEPORT_LOCATIONS } = REAL['./city-config.js'], arrive = (id) => TELEPORT_LOCATIONS[id].arrive();
  const bab = arrive('bab');
  await goTo('marassi');
  const galleria = arrive('galleria'), marassibeach = arrive('marassibeach');
  const { map } = mapHarness({ imports: REAL });
  const from = (place) => map.routeFrom({ position: { x: place.x, z: place.z }, type: 'car' });
  map.waypoint = { x: galleria.x, z: galleria.z, name: '' };
  assert.equal(from(bab).length, 2);
  assert.ok(from(marassibeach).length > 5, 'but there are streets within Marassi');
  map.waypoint = { x: bab.x, z: bab.z, name: '' };
  assert.equal(from(marassibeach).length, 2);
});

test('the view-all button shows the zone the player is in, the next ones, all of the country, and round again', () => {
  const { ZONES } = REAL['./city-config.js'], ids = ZONES.map((zone) => zone.id);
  const shown = ({ map }) => ZONES.find((b) => Math.abs(map.viewCenterX - (b.minX + b.maxX) / 2) < 1 && Math.abs(map.viewCenterZ - (b.minZ + b.maxZ) / 2) < 1)?.id ?? 'country';
  for (const [position, first] of [[{ x: 0, z: 0 }, 'manama'], [{ x: 6500, z: -7500 }, 'marassi'], [{ x: 5700, z: -2000 }, 'arad']]) {
    const h = mapHarness({ imports: REAL, position }), seen = [];
    for (let i = 0; i < ids.length + 2; i++) {
      h.viewAll.dispatch('click');
      seen.push(shown(h));
      const zone = ZONES.find((b) => b.id === seen[i]);
      if (zone) assert.ok(200 / h.map.viewZoom >= Math.max(zone.maxX - zone.minX, zone.maxZ - zone.minZ), 'all of it');
    }
    assert.equal(seen[0], first);
    assert.equal(seen.at(-1), first, 'and round again');
    assert.deepEqual(seen.slice(0, -1).sort(), [...ids, 'country'].sort(), 'everything once');
    assert.equal(seen[ids.length - ids.indexOf(first)], 'country', 'after the last of the zones');
  }
});
