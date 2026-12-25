const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData, areaIndex, finish } = require('./helpers/areas.cjs');

// What makes an area come and go: work in slices, the ground over the border of two areas, textures by area, and that
// nothing of an area stays with the renderer while its shaders do
const read = (name) => readFileSync(join(__dirname, `../js/${name}.js`), 'utf8');

test('long work goes on in slices of about the time given, and gives the same as all at once', () => {
  let now = 0;
  const { Slicer, finish, inSlices } = loadModule(read('slices'), { globals: { performance: { now: () => now } } });
  const turned = [];
  function* steps() {
    let sum = 0;
    yield 'adding';
    yield* inSlices([1, 2, 3, 4, 5, 6, 7], 2, (n, i) => { sum += n * i; now += 3; });
    return sum;
  }
  assert.equal(finish(steps()), 112);
  assert.equal(finish('no steps at all'), 'no steps at all');
  const slicer = new Slicer(steps(), (run) => { turned.push('in'); run(); turned.push('out'); });
  let bits = 0;
  while (!slicer.step(7)) {
    bits++;
    assert.equal(slicer.said, 'adding');
  }
  assert.deepEqual([bits, slicer.value, slicer.longest, slicer.longestIn, slicer.spent], [1, 112, 6, 'adding', 21]);
  assert.deepEqual(turned, ['in', 'out', 'in', 'out'], 'every bit in its own surroundings');
  assert.ok(slicer.step(7), 'and that was all');
});

// ---------------------------------------------------------------------------------------------------------------------
// Two areas side by side
// ---------------------------------------------------------------------------------------------------------------------
const polygon = loadModule(read('polygon'));
const NORTH = { id: 'north', name: 'North', minX: 0, maxX: 600, minZ: 0, maxZ: 400 };
const SOUTH = { id: 'south', name: 'South', minX: 100, maxX: 700, minZ: 400, maxZ: 800 }; // (they share x 100 to 600)
const FAR = { id: 'far', name: 'Far', minX: 3000, maxX: 3400, minZ: 0, maxZ: 400 };
const flat = (...points) => points.flat();
// All land, but for the sea along the east of both, the shore running over the border at x = 500. Its outlines were cut
// and simplified apart: they miss each other by a few centimetres
const land = {
  north: flat([0, 0], [450, 0], [500, 399.97], [0, 399.97]),
  south: flat([100, 400.04], [500, 400.04], [470, 800], [100, 800]),
  far: flat([3000, 0], [3400, 0], [3400, 400], [3000, 400])
};
const geo = (id) => ({
  land: [[land[id]]], decks: [], ground: [[land[id]]], blocks: [], grounds: [], roads: [], beaches: [], parks: [], signals: [], crossings: [], lamps: [],
  roadGraph: { nodes: [], links: [], names: [''] }, landmarks: {}
});
const config = (area) => {
  const index = areaIndex([NORTH, SOUTH, FAR], { far: Object.fromEntries(Object.keys(land).map((id) => [id, { land: [[land[id]]] }])) });
  return loadModule(read('city-config'), { imports: { './bahrain-geodata.js': { ...areaData(geo(area.id), area), AREAS: index.AREAS }, './polygon.js': polygon } });
};

test('areas that touch know their common border, from both sides', () => {
  const { touching, zoneAt } = config(NORTH), plain = (list) => list.map(({ zone, axis, at, from, to }) => [zone.id, axis, at, from, to]);
  assert.deepEqual(plain(touching(NORTH)), [['south', 'z', 400, 100, 600]]);
  assert.deepEqual(plain(touching(SOUTH)), [['north', 'z', 400, 100, 600]]);
  assert.deepEqual(plain(touching(FAR)), []);
  assert.equal(zoneAt(50, 399).id, 'north');
  assert.equal(zoneAt(50, 401), null, 'beside the southern one');
  assert.equal(zoneAt(650, 401).id, 'south');
});

test('the ground goes on over the common border, for whichever of the two is loaded', () => {
  for (const area of [NORTH, SOUTH]) {
    const { groundDistance, clampToGround, onGround } = config(area), name = area.id;
    let last = null;
    for (let z = 300; z <= 500; z += 0.5) { // through the slit between the outlines, too
      assert.ok(groundDistance(300, z) > 90, `${name}: an edge at 300, ${z}`);
      const d = groundDistance(470, z); // to the shore
      assert.ok(d > 12 && d < 30, `${name}: ${d} m from the shore at ${z}`);
      if (last !== null) assert.ok(Math.abs(d - last) < 0.6, `${name}: jumps from ${last} to ${d} at ${z}`);
      last = d;
      assert.equal(clampToGround(300, z, 1).moved, false, `${name}: free to go on at ${z}`);
    }
    // the shore is one on both sides of it
    for (const z of [380, 399, 401, 420]) {
      assert.ok(onGround(480, z) && !onGround(515, z), `${name}: the shore at ${z}`);
      assert.ok(clampToGround(515, z, 1).x < 500, name);
    }
    // where the other one has no part of the border, it is an edge as ever
    const [x, inside, outside] = area === NORTH ? [50, 390, 410] : [650, 410, 390];
    assert.ok(!onGround(x, outside), `${name}: nothing beyond the edge at ${x}`);
    if (area === NORTH) assert.ok(groundDistance(x, inside) < 10.1 && groundDistance(x, inside) > 9);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The graphics card's share
// ---------------------------------------------------------------------------------------------------------------------
test('one material finds the textures of the area each mesh belongs to', () => {
  const disposed = [];
  class DataTexture { constructor(data, width, height) { this.image = { data, width, height }; this.isDataTexture = true; } dispose() { disposed.push(this); } }
  let ask = null;
  const { AreaTexture } = loadModule(read('area-textures'), { imports: {
    'three/webgpu': { DataTexture, Vector4: class { constructor(...v) { this.v = v; } } },
    'three/tsl': { texture: (value) => ({ value }), uniform: (value) => ({ value, onObjectUpdate(update) { ask = update; return this; } }) }
  } });
  const maps = new AreaTexture(), of = (area) => { const place = ask({ object: { userData: { area } } }); return [maps.node.value, place?.v]; };
  assert.doesNotThrow(() => of('north'), 'before there is any');
  const north = new DataTexture([1], 1, 1), south = new DataTexture([2], 1, 1), again = new DataTexture([3], 1, 1);
  maps.set('north', north, [1, 2, 3, 4]);
  maps.set('south', south, [5, 6, 7, 8]);
  assert.deepEqual(of('north'), [north, [1, 2, 3, 4]]);
  assert.deepEqual(of('south'), [south, [5, 6, 7, 8]]);
  assert.deepEqual(of('north'), [north, [1, 2, 3, 4]], 'side by side');
  maps.drop('north');
  assert.deepEqual(disposed, [north]);
  assert.equal(north.image.data, undefined, 'its pixels are not kept');
  maps.set('south', again, [0, 0, 1, 1]);
  assert.deepEqual([disposed.at(-1), of('south')[0]], [south, again]);
  maps.drop('nowhere');
  assert.equal(disposed.length, 2);
});

/** js/world.js with stand-ins for everything it builds, which note what they are asked for */
function world() {
  const calls = [], note = (name, result) => (...args) => { calls.push([name, ...args.filter((a) => typeof a === 'string')]); return result; };
  const laying = (name, make) => function* lay(root) { yield; calls.push([name]); return make?.(root) ?? {}; };
  class Group { constructor() { this.children = []; this.userData = {}; } add(...o) { for (const c of o) { this.children.push(c); c.parent = this; } } remove(o) { this.children = this.children.filter((c) => c !== o); }
    clear() { this.children = []; } traverse(f) { f(this); for (const c of this.children) (c.traverse ? c.traverse(f) : f(c)); } updateMatrixWorld() {} }
  const mesh = (more) => ({ isMesh: true, userData: {}, geometry: { gone: 0, dispose() { this.gone++; } }, events: [], dispatchEvent(e) { this.events.push(e.type); }, removeFromParent() {}, ...more });
  const module = loadModule(read('world'), { globals: { console }, imports: {
    'three/webgpu': { Group },
    './bahrain-geodata.js': { openArea: function* open(id) { yield; calls.push(['open', id]); }, closeArea: note('close'), forgetPlans: note('forget') },
    './city-config.js': { AREA: { id: 'north' }, BLOCKS: [], blockAt: () => null },
    './tsl-materials.js': { makeAreaTextures: function* make() { yield; return { signSpans: [] }; }, dropAreaTextures: note('dropAreaTextures') },
    './city-grid.js': { layCityGrid: laying('cityGrid', (root) => { root.add(mesh()); return { sidewalks: [], footprints: [], colliders: ['quay'], roadPaint: {} }; }) },
    './buildings.js': { layCityBlocks: laying('blocks', (root) => { root.add(mesh({ isInstancedMesh: true, dispose() { this.events.push('dispose'); } })); return { colliders: ['house'], allBlocks: [], update() {}, updateLights() {}, setDetail() {} }; }) },
    './street-details.js': { layStreetDetails: laying('streetDetails', () => ({ colliders: [], footprints: ['lamp'], treeField: { sites: [] }, update() {}, setDetail() {} })) },
    './road-network.js': { layRoadNetwork: laying('network', () => ({ crossings: [] })) },
    './pedestrian-routes.js': { layPedestrianRoutes: laying('routes') },
    './traffic-signals.js': { laySignals: laying('signals', () => ({ colliders: ['signal'] })) },
    './street-signs.js': { layStreetSigns: laying('signs', () => ({ colliders: [] })), dropLettering: note('dropLettering') },
    './road-paint.js': { layRoadPaint: laying('roadPaint') }, './bahrain-map.js': { layMap: laying('map') },
    './scene-culling.js': { layCulling: laying('culling', () => 'the set'), startCulling: note('startCulling'), dropCulling: note('dropCulling') },
    './ground.js': { raiseGround: note('raiseGround'), dropGround: note('dropGround') }, './thrift.js': { leaveOutSmallThings() {} },
    './terrain.js': { settle: laying('settle') }
  } });
  return { ...module, calls, mesh, scene: new Group() };
}

test('a world is built out of sight, says how far it is, and goes with everything that was made for it', () => {
  const { layWorld, showWorld, dropWorld, STAGES, calls, mesh, scene } = world();
  const model = { colliders: ['tower'], surfaces: ['sand'], update(elapsed) { calls.push(['model', String(elapsed)]); } };
  const broken = { id: 'broken', build() { throw new Error('the city can do without it'); } };
  const modules = [{ id: 'plain', build(root) { root.add(mesh()); return model; } }, { id: 'in slices', build: function* build(root) { yield; root.add(mesh()); return {}; } }];
  const kit = { scene, streetLights: {}, storeLights: {}, shadow: null, smallThings: true }, said = [];
  const { error } = console;
  console.error = () => {};
  const steps = layWorld(kit, 'north', { geo: null }, [...modules, broken]);
  let made = null;
  for (;;) {
    const { done, value } = steps.next();
    assert.equal(scene.children.length, 0, 'nobody sees it being built');
    if (done) { made = value; break; }
    if (value) said.push(value);
  }
  console.error = error;
  assert.deepEqual(said, Object.keys(STAGES), 'every stage has its share of the bar');
  assert.ok(Math.abs(Object.values(STAGES).reduce((sum, { share }) => sum + share, 0) - 1) < 1e-9);
  for (const thing of ['house', 'tower', 'quay', 'signal']) assert.ok(made.colliders.includes(thing), thing);
  assert.deepEqual([...made.surfaces], ['sand']);
  made.update(5, { x: 0, z: 0 }, {}, true);
  assert.deepEqual(calls.at(-1), ['model', '5']);

  showWorld(kit, made);
  assert.deepEqual(scene.children, [made.root]);
  assert.ok(calls.some(([name, id]) => name === 'raiseGround' && id === 'north'));
  const meshes = [];
  made.root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  assert.equal(meshes.length, 4);
  finish(dropWorld(kit, made));
  assert.equal(scene.children.length, 0);
  for (const m of meshes) assert.deepEqual([m.geometry.gone, m.events], [1, ['dispose']], 'the renderer is told of every mesh, once');
  for (const name of ['dropCulling', 'dropGround', 'dropAreaTextures', 'dropLettering', 'close']) assert.ok(calls.some(([n]) => n === name), name);
});

test('shaders outlive the area they were made for, each kept once', () => {
  const { keepShaders } = world();
  const state = (vertexShader, fragmentShader) => ({ vertexShader, fragmentShader, usedTimes: 1 });
  const states = new Map([['a', state('v1', 'f1')], ['b', state('v1', 'f2')], ['c', state('v1', 'f1')]]);
  const pipeline = { usedTimes: 2 }, program = { usedTimes: 1 };
  const renderer = { _nodes: { nodeBuilderCache: states }, _pipelines: { caches: new Map([['p', pipeline]]), programs: { vertex: new Map([['v1', program]]), fragment: new Map() } } };
  keepShaders(renderer);
  keepShaders(renderer);
  assert.deepEqual([...states.values()].map((s) => s.usedTimes), [2, 2, 1], 'of equal ones the first');
  assert.deepEqual([pipeline.usedTimes, program.usedTimes], [3, 2]);
  assert.doesNotThrow(() => keepShaders({}), 'another three.js: then they are made again');
});
