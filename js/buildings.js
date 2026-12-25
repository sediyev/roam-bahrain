import * as THREE from 'three/webgpu';
import { AREA, ROADS, SPAWN, districtOf } from './city-config.js';
import { createStorefrontMaterial } from './tsl-materials.js';
import { facadeBuckets, facadeOf } from './facade-materials.js';
import { STYLE } from './building-styles.js';
import { GEO } from './bahrain-geodata.js';
import { REAL_BUILDINGS } from './building-geodata.js';
import { addBuildingDetails, boxCorners, createStreetIndex, streetWalls } from './building-details.js';
import { layBuildingFootprints } from './building-footprints.js';
import { polygonContains } from './building-collision.js';
import { createStorefrontDetails } from './storefront-details.js';
import { polygonBounds } from './polygon.js';
import { placeFixtures } from './roof-placements.js';
import { createRoofDetails } from './roof-details.js';
import { mulberry32 } from './random.js';
import { inSlices } from './slices.js';

// The buildings of an area. Mapped footprints define buildings and collisions; architectural details stream around the player.

/**
 * Spatial 2D quadtree for range queries around the active player/camera position.
 */
class Quadtree {
  constructor(bounds, capacity = 6, maxDepth = 6, depth = 0) {
    this.bounds = bounds; // { minX, maxX, minZ, maxZ }
    this.capacity = capacity;
    this.maxDepth = maxDepth;
    this.depth = depth;
    this.items = [];
    this.divided = false;
    this.nw = null;
    this.ne = null;
    this.sw = null;
    this.se = null;
  }

  containsPoint(x, z) {
    const b = this.bounds;
    return x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
  }

  intersectsCircle(cx, cz, radius) {
    const b = this.bounds;
    const closestX = Math.max(b.minX, Math.min(cx, b.maxX));
    const closestZ = Math.max(b.minZ, Math.min(cz, b.maxZ));
    const dx = cx - closestX;
    const dz = cz - closestZ;
    return (dx * dx + dz * dz) <= (radius * radius);
  }

  subdivide() {
    const b = this.bounds;
    const midX = (b.minX + b.maxX) * 0.5;
    const midZ = (b.minZ + b.maxZ) * 0.5;
    const nextDepth = this.depth + 1;

    this.nw = new Quadtree({ minX: b.minX, maxX: midX, minZ: b.minZ, maxZ: midZ }, this.capacity, this.maxDepth, nextDepth);
    this.ne = new Quadtree({ minX: midX, maxX: b.maxX, minZ: b.minZ, maxZ: midZ }, this.capacity, this.maxDepth, nextDepth);
    this.sw = new Quadtree({ minX: b.minX, maxX: midX, minZ: midZ, maxZ: b.maxZ }, this.capacity, this.maxDepth, nextDepth);
    this.se = new Quadtree({ minX: midX, maxX: b.maxX, minZ: midZ, maxZ: b.maxZ }, this.capacity, this.maxDepth, nextDepth);
    this.divided = true;

    for (const item of this.items) {
      this._insertIntoChildren(item);
    }
    this.items.length = 0;
  }

  _insertIntoChildren(item) {
    if (this.nw.containsPoint(item.cx, item.cz)) return this.nw.insert(item);
    if (this.ne.containsPoint(item.cx, item.cz)) return this.ne.insert(item);
    if (this.sw.containsPoint(item.cx, item.cz)) return this.sw.insert(item);
    if (this.se.containsPoint(item.cx, item.cz)) return this.se.insert(item);
    return false;
  }

  insert(item) {
    if (!this.containsPoint(item.cx, item.cz)) return false;

    if (!this.divided) {
      if (this.items.length < this.capacity || this.depth >= this.maxDepth) {
        this.items.push(item);
        return true;
      }
      this.subdivide();
    }
    return this._insertIntoChildren(item);
  }

  queryRange(cx, cz, radius, found = []) {
    if (!this.intersectsCircle(cx, cz, radius)) return found;

    const rSq = radius * radius;
    if (!this.divided) {
      for (let i = 0; i < this.items.length; i++) {
        const item = this.items[i];
        const dx = item.cx - cx;
        const dz = item.cz - cz;
        if (dx * dx + dz * dz <= rSq) {
          found.push(item);
        }
      }
      return found;
    }

    this.nw.queryRange(cx, cz, radius, found);
    this.ne.queryRange(cx, cz, radius, found);
    this.sw.queryRange(cx, cz, radius, found);
    this.se.queryRange(cx, cz, radius, found);
    return found;
  }
}

let _storefrontMaterial = null; // all areas share it

/**
 * Builds the buildings of the present area, in slices (js/slices.js). `signSpans`: from makeAreaTextures() in tsl-materials.js,
 * `storeLights`: from createStoreLights() in storefront-details.js.
 */
function* layCityBlocks(scene, { signSpans, storeLights }) {
  const group = new THREE.Group();
  group.name = 'CityBlocks';
  const colliders = [];

  // Stream nearby architectural details.
  const quadtree = new Quadtree({
    minX: AREA.minX - 50, maxX: AREA.maxX + 50, minZ: AREA.minZ - 50, maxZ: AREA.maxZ + 50
  }, 6, 10);
  const allBlocks = [];

  // Everything that takes up room, by 128 m cell: the buildings, then the awnings hung on them
  const buildingReserves = [];
  const reserveCells = new Map();
  function addReserve(r) {
    const index = buildingReserves.length;
    buildingReserves.push(r);
    for (let ix = Math.floor(r.x0 / 128); ix <= Math.floor(r.x1 / 128); ix++) {
      for (let iz = Math.floor(r.z0 / 128); iz <= Math.floor(r.z1 / 128); iz++) {
        const key = ix + ',' + iz;
        if (!reserveCells.has(key)) reserveCells.set(key, []);
        reserveCells.get(key).push(index);
      }
    }
  }
  for (const b of REAL_BUILDINGS) addReserve({
    x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ, height: b.height + 0.22, polygons: b.polygons
  });
  function nearbyReserves(b, padding = 0) {
    const minX = b.minX - padding, maxX = b.maxX + padding;
    const minZ = b.minZ - padding, maxZ = b.maxZ + padding;
    const found = new Set();
    for (let ix = Math.floor(minX / 128); ix <= Math.floor(maxX / 128); ix++) {
      for (let iz = Math.floor(minZ / 128); iz <= Math.floor(maxZ / 128); iz++) {
        for (const index of reserveCells.get(ix + ',' + iz) || []) {
          const r = buildingReserves[index];
          if (r.x0 < maxX && r.x1 > minX && r.z0 < maxZ && r.z1 > minZ) found.add(index);
        }
      }
    }
    return Array.from(found, (index) => buildingReserves[index]);
  }
  const builtAt = (x, z) => (reserveCells.get(Math.floor(x / 128) + ',' + Math.floor(z / 128)) || []).some((index) => {
    const r = buildingReserves[index];
    return x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1 && r.polygons.some((p) => polygonContains(p, x, z));
  });

  yield;
  const faced = createStreetIndex(GEO.roadGraph, ROADS);
  const surveyed = [];
  const detailsToPlace = [];
  yield;
  yield* inSlices(REAL_BUILDINGS, 50, (b) => {
    const seed = Math.round(b.cx * 31 + b.cz * 17);
    const rand = mulberry32(seed);
    const tone = rand();
    const pick = mulberry32(seed ^ 0x53544f52)();
    const walls = streetWalls(b, { faced, builtAt, pick, district: districtOf(b.cx, b.cz) });
    const record = { ...b, tone, walls, seed: Math.abs(seed) % 1000, facade: facadeOf(b, seed) };
    surveyed.push(record);
    const detail = {
      cx: b.cx, cz: b.cz, minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ,
      awnings: [], footprints: []
    };
    const top = b.height + 0.22;
    // Landmarks have models and colliders of their own (landmarks.js); here they only take up their room
    const landmark = b.style === STYLE.landmark;
    for (const polygon of b.polygons) {
      const xs = polygon.outer.map((p) => p.x), zs = polygon.outer.map((p) => p.z);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
      if (!landmark) colliders.push({ minX, maxX, minZ, maxZ, minY: 0, maxY: top, polygon });
      detail.footprints.push({ h: top, pts: polygon.outer, holes: polygon.holes });
    }
    allBlocks.push(detail);
    if (!landmark) detailsToPlace.push({ b: record, detail, rand, groundFloor: record.facade.ground });
  });
  yield* inSlices(detailsToPlace, 50, ({ b, detail, rand, groundFloor }) => {
    const neighbours = nearbyReserves(b, 6);
    for (const reserve of addBuildingDetails(b, detail, { rand, neighbours, groundFloor })) addReserve(reserve);
    quadtree.insert(detail);
  });
  // Shop walls draw their ground floor with the storefront material, as high as each building's own
  const footprints = yield* layBuildingFootprints(facadeBuckets(surveyed, (b) => nearbyReserves(b, 2)), _storefrontMaterial ??= createStorefrontMaterial());
  for (const mesh of footprints.children) mesh.userData.zone = AREA; // (see scene-culling.js)
  group.add(footprints);

  // ============================================================================
  // STREAMED ARCHITECTURAL DETAILS
  // ============================================================================
  // Ground-floor shop awnings and projecting blade signs, hung on the shops the storefront material paints, and the
  // lights under the nearest awnings
  const MAX_AWNINGS = 1800;
  const storefrontDetails = createStorefrontDetails(group, { maxAwnings: MAX_AWNINGS, spans: signSpans, spots: storeLights });

  // Everything on the roofs and on the upper walls: parapets, water tanks, balconies, minarets
  const roofRecords = [];
  yield* inSlices(detailsToPlace, 50, ({ b, detail, groundFloor }, i) => {
    detail.record = i;
    const rand = mulberry32(Math.round(b.cx * 31 + b.cz * 17) ^ 0x526f6f66);
    roofRecords.push({ b, fixtures: placeFixtures(b, { neighbours: nearbyReserves(b, 6), storey: groundFloor, street: faced, rand }) });
  });
  const roofDetails = yield* createRoofDetails(group, roofRecords);
  // The helicopter flies round the minarets and domes, which stand far above the traffic
  for (const { fixtures: { dome, minaret } } of roofRecords) {
    const tower = (x, z, w, ry, minY, maxY) => {
      const outer = boxCorners(x, z, w, w, Math.cos(ry), Math.sin(ry));
      colliders.push({ ...polygonBounds(outer), minY, maxY, polygon: { outer, holes: [] } });
    };
    if (minaret) tower(minaret.x, minaret.z, minaret.size * 1.2, minaret.ry, minaret.y, minaret.y + minaret.h * 1.07);
    if (dome) tower(dome.x, dome.z, dome.r * 1.7, dome.ry, dome.y, dome.y + dome.r * 1.5);
  }

  buildingReserves.length = 0; // (the functions below would keep them)
  reserveCells.clear();

  // ============================================================================
  // STREAMING AROUND THE PLAYER / CAMERA
  // ============================================================================
  let lastStreamX = Infinity;
  let lastStreamZ = Infinity;
  const STREAM_RADIUS = 640; // High-detail architectural radius around player in meters
  let streamReach = 1; // the share of it that quality.js allows

  function update(focusX, focusZ, force = false) {
    const dx = focusX - lastStreamX;
    const dz = focusZ - lastStreamZ;
    if (!force && (dx * dx + dz * dz) < 324) {
      // Player moved less than 18m since last Quadtree stream update
      return;
    }
    lastStreamX = focusX;
    lastStreamZ = focusZ;

    const nearbyBlocks = quadtree.queryRange(focusX, focusZ, STREAM_RADIUS * streamReach);
    // Closest blocks first, by their nearest wall, so if any pool hits capacity they always win
    for (const blk of nearbyBlocks) {
      blk.distance = Math.hypot(Math.max(blk.minX - focusX, 0, focusX - blk.maxX),
        Math.max(blk.minZ - focusZ, 0, focusZ - blk.maxZ));
    }
    nearbyBlocks.sort((a, b) => a.distance - b.distance);

    let awningBlocks = 0, awningsLeft = true;
    storefrontDetails.begin();
    roofDetails.begin();
    for (const blk of nearbyBlocks) {
      roofDetails.add(blk.record, blk.distance);
      const collectNearLights = blk.awnings.length > 0 && awningBlocks++ < 20;
      for (let i = 0; i < blk.awnings.length && awningsLeft; i++) {
        awningsLeft = storefrontDetails.add(blk.awnings[i], collectNearLights);
      }
    }
    storefrontDetails.end();
    roofDetails.end();
  }

  update(SPAWN.x, SPAWN.z, true);

  scene.add(group);
  return {
    group,
    colliders,
    allBlocks,
    update,
    updateLights: storefrontDetails.updateLights,
    // How far the details reach and how many shop lights there are, as shares of the most; the next update() follows
    setDetail({ reach, lights }) {
      storefrontDetails.setLights(lights);
      if (reach === streamReach) return;
      streamReach = reach;
      roofDetails.setReach(reach);
      lastStreamX = Infinity;
    }
  };
}

export { layCityBlocks };
