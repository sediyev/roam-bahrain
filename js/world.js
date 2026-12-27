import * as THREE from 'three/webgpu';
import { closeArea, forgetPlans, openArea } from './bahrain-geodata.js';
import { AREA, BLOCKS, blockAt } from './city-config.js';
import { dropAreaTextures, makeAreaTextures } from './tsl-materials.js';
import { layCityGrid } from './city-grid.js';
import { layCityBlocks } from './buildings.js';
import { layStreetDetails } from './street-details.js';
import { layRoadNetwork } from './road-network.js';
import { layPedestrianRoutes } from './pedestrian-routes.js';
import { laySignals } from './traffic-signals.js';
import { dropLettering, layStreetSigns } from './street-signs.js';
import { layRoadPaint } from './road-paint.js';
import { layMap } from './bahrain-map.js';
import { dropCulling, layCulling, startCulling } from './scene-culling.js';
import { dropGround, raiseGround } from './ground.js';
import { leaveOutSmallThings } from './thrift.js';
import { settle } from './terrain.js';

// An area in full detail: everything that is built from its data, as one object that can be built, shown and let go again.
//
// WHAT IS THERE FOR GOOD: the renderer, the sky, the sea, the low-detail country with a stand-in for every area
// (js/country.js), the traffic and the people, who move to the streets of whichever area is the present one (setNetwork), the
// players, the lights (their number is part of every shader), the map, the sound, and all materials with their shaders.
//
// WHAT COMES AND GOES: the ground, the buildings with their details, the hand-made models (js/landmark-modules.js), trees,
// lamps, furniture, signals, signs and markings, the road network, the colliders, the culling with the shadows' stand-ins,
// the textures that depend on the place (js/area-textures.js), and what the modules know of the area
// (js/bahrain-geodata.js). All meshes hang below one group, `root`, so nothing is forgotten when it goes.
//
// THE WAY THROUGH: layWorld() builds, in slices (js/slices.js), so that a computer can do it while the game goes on in the
// area next door, and a phone behind a curtain that shows how far it is. showWorld() puts it into the scene, dropWorld()
// lets go of it. js/travel.js decides when; the start of the game (js/main.js) goes the same way as every change later.

/** What layWorld() says it is about to do, with the usual share of the time it takes and what to tell the player */
const STAGES = {
  data: { share: 0.04, says: 'Unfolding the map...' },
  cityGrid: { share: 0.17, says: 'Building streets, parks and waterfronts...' },
  blocks: { share: 0.22, says: 'Generating building footprints and facades...' },
  streetDetails: { share: 0.18, says: 'Placing trees, streetlights and street furniture...' },
  network: { share: 0.22, says: 'Laying lanes and crossings...' },
  signals: { share: 0.06, says: 'Installing traffic signals...' },
  roadPaint: { share: 0.03, says: 'Adding road markings...' },
  culling: { share: 0.08, says: 'Preparing scene visibility and shadows...' }
};

/**
 * Opens the area `id` from its `files` (js/bahrain-geodata.js: fetchArea) and builds it. A generator that says which of the
 * STAGES it begins. `kit`, what is there for good and what the device is spared: { scene, streetLights, storeLights, shadow
 * (of the sun, or null), smallThings }. `modules`: from loadLandmarkModules(). Returns the world, not yet to be seen.
 */
function* layWorld(kit, id, files, modules) {
  yield 'data';
  if (files) yield* openArea(id, files); // (at the start it is open already)
  const area = AREA, root = new THREE.Group();
  root.name = 'Area';

  yield 'cityGrid';
  const { signSpans } = yield* makeAreaTextures(id);
  const cityGrid = yield* layCityGrid(root);

  yield 'blocks';
  const cityBlocks = yield* layCityBlocks(root, { signSpans, storeLights: kit.storeLights });
  const models = [];
  for (const { id: name, build } of modules) {
    yield;
    try {
      const made = build(root);
      models.push(typeof made?.next === 'function' ? yield* made : made);
    } catch (error) {
      console.error(`[landmarks] ${name}`, error); // the city can do without it
    }
  }
  const all = (key) => models.flatMap((model) => model[key] || []);
  const colliders = [...cityBlocks.colliders, ...all('colliders'), ...cityGrid.colliders];

  yield 'streetDetails';
  const streetDetails = yield* layStreetDetails(root, colliders, { trees: all('trees'), bare: all('bare'), streetLights: kit.streetLights });

  yield 'network';
  // What overhangs the street high enough for a bus to pass doesn't obstruct it
  const obstacles = [...cityGrid.footprints, ...streetDetails.footprints, ...colliders.filter((c) => (c.minY ?? 0) < 3.5)];
  const network = yield* layRoadNetwork(cityGrid.sidewalks, obstacles);
  network.walks = yield* layPedestrianRoutes(network, BLOCKS, blockAt);

  yield 'signals';
  // They stand where the network ended up with signalled junctions; the players bump into their poles too
  const signals = yield* laySignals(root, network);
  colliders.push(...signals.colliders);
  const signs = yield* layStreetSigns(root, network, { poles: signals.colliders, trees: [...streetDetails.treeField.sites] });
  colliders.push(...signs.colliders);

  yield 'roadPaint';
  yield* layRoadPaint(root, network, cityGrid.roadPaint);

  yield 'culling';
  if (!kit.smallThings) leaveOutSmallThings(root);
  yield* settle(root); // bends the ground, the walls and all that lies on them with the hills
  root.traverse((o) => { if (o.isMesh) o.userData.area = id; }); // (which textures it is drawn with)
  yield;
  const culling = yield* layCulling(kit.scene, [...root.children], kit.shadow, root);
  root.updateMatrixWorld(true);
  yield;
  yield* layMap(cityBlocks.allBlocks);
  forgetPlans(id);

  return {
    id, area, root, colliders, network, signals, culling,
    allBlocks: cityBlocks.allBlocks,
    surfaces: all('surfaces'),
    /** Every frame. `lit`: whether it has the use of the lights, which only one area at a time can have */
    update(elapsed, eye, camera, lit) {
      cityBlocks.update(eye.x, eye.z);
      if (lit) cityBlocks.updateLights(camera);
      for (const model of models) model.update?.(elapsed, camera);
      streetDetails.update(camera, lit);
    },
    /** What quality.js allows: how far details reach and how many lamps shine, as shares of the most */
    setDetail({ roofs, trees, lights }) {
      cityBlocks.setDetail({ reach: roofs, lights });
      streetDetails.setDetail({ trees, lights });
    }
  };
}

/** Puts a world into the scene, in place of its stand-in */
function showWorld({ scene }, world) {
  scene.add(world.root);
  world.root.updateMatrixWorld(true);
  startCulling(world.culling);
  raiseGround(world.id, world.surfaces);
}

/** Lets go of a world and of all that is known about its area, in slices. Also of one that was never shown. */
function* dropWorld({ scene }, world) {
  scene.remove(world.root);
  dropCulling(world.culling);
  dropGround(world.id);
  const meshes = [];
  world.root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  world.root.clear();
  let n = 0;
  for (const mesh of meshes) {
    disposeMesh(mesh);
    if (++n % 100 === 0) yield;
  }
  dropAreaTextures(world.id);
  dropLettering(world.id);
  closeArea(world.id);
}

/** For a world that was given up while it was being built */
function abandonWorld(id) {
  dropAreaTextures(id);
  dropLettering(id);
  closeArea(id);
}

// Whatever the renderer keeps about a mesh goes when this says so, and only then: it holds on to all it ever drew. (The
// materials stay, all areas share them)
function disposeMesh(mesh) {
  if (mesh.isInstancedMesh) mesh.dispose();
  else mesh.dispatchEvent({ type: 'dispose' });
  mesh.geometry.dispose();
  mesh.removeFromParent();
}

/**
 * Keeps the shaders of everything drawn so far. The renderer counts who uses a shader and throws it away with the last
 * one: without this, the first area's would go with it and the next one, which uses the same, would have them translated
 * again. To be called before a world is dropped. (Reaches into three.js r188: Nodes.nodeBuilderCache, Pipelines.caches and
 * .programs, all of whose entries have a `usedTimes`.)
 */
const kept = new Set(), keptCode = new Map(); // vertex shader -> its fragment shaders
function keepShaders(renderer) {
  const { _nodes: nodes, _pipelines: pipelines } = renderer;
  for (const state of nodes?.nodeBuilderCache?.values() || []) {
    // (materials that are made anew every time an area is built would pile up here: once per piece of code is enough)
    const { vertexShader, fragmentShader } = state;
    if (!keptCode.has(vertexShader)) keptCode.set(vertexShader, new Set());
    if (keptCode.get(vertexShader).has(fragmentShader)) continue;
    keptCode.get(vertexShader).add(fragmentShader);
    state.usedTimes++;
  }
  for (const entries of [pipelines?.caches, ...Object.values(pipelines?.programs || {})]) {
    for (const entry of entries?.values() || []) {
      if (kept.has(entry)) continue;
      kept.add(entry);
      entry.usedTimes++;
    }
  }
}

export { STAGES, layWorld, showWorld, dropWorld, abandonWorld, keepShaders };
