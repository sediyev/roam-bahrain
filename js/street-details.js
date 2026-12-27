import * as THREE from 'three/webgpu';
import { attribute, color, smoothstep, mix } from 'three/tsl';
import { SIDEWALK_HEIGHT, SPAWN } from './city-config.js';
import { cityUniforms, createTreePitMaterial } from './tsl-materials.js';
import { layTreeField, createClearance } from './trees.js';
import { REAL_TREES } from './tree-geodata.js';
import { placeTrees, PIT } from './tree-placements.js';
import { FURNITURE, createSpots, layLamps, layFurniture, layRailings } from './street-placements.js';
import {
  createFurnitureParts, createGlobeLamp, createLampModels, createPropChunks, createRailingMaterial, createRailingPanel, createStreetMaterial
} from './street-props.js';
import { hashPos } from './random.js';
import { inSlices } from './slices.js';

// Street lamps with their pools of light, the furniture of the streets, parks, plazas and the waterfront, and the trees,
// where street-placements.js and tree-placements.js put them. (Traffic signals: traffic-signals.js, signs: street-signs.js)

const POLE_RADIUS = 0.13; // at the foot
const TREE_CLEARANCE = 2.2; // m between a lamp post and a trunk
// Luminaires light the road as spotlights, the globe lamps of the parks and promenades as point lights
const SPOT_POWER = { main: 113, street: 77, twin: 140, quad: 210 };
const GLOBE = { y: 4.02, color: 0xffe0aa, intensity: 30, dist: 14.5 };

// The lights nearest to and ahead of the camera, out of thousands, share these (ClusteredLighting in main.js holds 256)
const SPOT_POOL = 36;
const POINT_POOL = 48;
const SPOT_DIST = 115;
const POINT_DIST = 110;
const LIGHT_CELL = 128;

// Lens and globe of the lamps: pale diffusers by day, alight after dusk. All areas share them, and the soil of the tree pits
const glow = (day, night) => {
  const lit = new THREE.MeshBasicNodeMaterial();
  lit.colorNode = mix(color(day), night, smoothstep(0.4, 1.1, cityUniforms.uInteriorGlow));
  return lit;
};
let _materials = null;
const sharedMaterials = () => (_materials ??= {
  lens: glow(0xa9aaa4, attribute('tint', 'vec3').mul(2.6)), globe: glow(0xd4d2c8, color(0xffe4b0).mul(1.95)), pit: createTreePitMaterial()
});

/**
 * Builds the street furniture and the trees of the present area clear of `colliders` (the buildings and what else stands on
 * the ground), in slices (js/slices.js). `trees`: sites the area's own models add to the mapped ones, as for
 * createTreeField(); `bare`: like colliders, the squares they furnish themselves. `streetLights`: from createStreetLights().
 * Returns { group, footprints, treeField, update(camera, lit) }; `footprints`: ground rectangles pedestrians keep clear of;
 * `lit`: whether this area has the use of the lights.
 */
function* layStreetDetails(scene, colliders, { trees = [], bare = [], streetLights }) {
  const group = new THREE.Group();
  group.name = 'StreetDetails';

  const clear = createClearance([...colliders, ...bare]);
  // Is the square of half width r round (x, z) free of buildings up to `height`, `from` just above the ground or higher?
  const room = (x, z, r, height, from = 0.3) => clear({ min: { x: x - r, y: from, z: z - r }, max: { x: x + r, y: height, z: z + r } });

  // Everything here stands on the kerb islands or beside the roadway: only pedestrians have to go round it
  const footprints = [];
  const addFootprint = (x, z, hx, hz) => {
    footprints.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, pedestrianOnly: true });
  };

  const lamps = yield* layLamps(room);
  yield;
  const posts = createSpots();
  for (const { x, y, z } of lamps) {
    if (y > 1) continue; // on a flyover
    posts.add(x, z);
    addFootprint(x, z, POLE_RADIUS * 1.5, POLE_RADIUS * 1.5);
  }

  // Mapped trees, thinned out where a lamp has their place
  const treeSites = [...placeTrees(REAL_TREES, (x, z) => posts.near(x, z, TREE_CLEARANCE).length === 0), ...trees];
  yield;
  const treeField = yield* layTreeField(scene, treeSites, colliders, SPAWN);
  group.add(treeField.group);
  buildTreePits(group, treeSites.filter((t) => t.pitRot !== undefined && treeField.sites.has(t)));

  yield;
  const furniture = yield* layFurniture(room, [
    ...lamps.map(({ x, z }) => ({ x, z, r: 0.4 })),
    ...[...treeField.sites].map(({ x, z }) => ({ x, z, r: 0.8 }))
  ]);
  for (const { kind, x, z, yaw } of furniture) {
    // (long ones in several pieces, so that what lies slantwise doesn't take up a whole square)
    const { hx, hz } = FURNITURE[kind], n = Math.ceil(hx / hz - 0.5);
    const cs = Math.cos(yaw), sn = Math.sin(yaw), ax = Math.abs(cs), az = Math.abs(sn);
    for (let k = 0; k < n; k++) {
      const u = ((2 * k + 1) / n - 1) * hx;
      addFootprint(x + u * cs, z - u * sn, (ax * hx) / n + az * hz, (az * hx) / n + ax * hz);
    }
  }
  yield;
  const railings = yield* layRailings([
    ...lamps.map(({ x, z }) => ({ x, z, r: 0.2 })),
    ...[...treeField.sites].map(({ x, z }) => ({ x, z, r: 0.3 }))
  ]);
  for (const { x, z, dx, dz, length } of railings) addFootprint(x, z, (Math.abs(dx) * length) / 2 + 0.05, (Math.abs(dz) * length) / 2 + 0.05);

  const { spotSites, pointSites } = yield* buildFurniture(group, lamps, furniture);
  yield* buildRailings(group, railings);
  const updateLights = createLightPools(streetLights, spotSites, pointSites);
  console.info(`[streetDetails] ${lamps.length} street lamps, ${furniture.length} pieces of furniture, ` +
    `${treeField.stats.trees} trees`);

  scene.add(group);
  return {
    group, footprints, treeField,
    update(camera, lit = true) {
      if (!camera) return;
      treeField.update(camera.position);
      if (lit) updateLights(camera);
    },
    // Shares of the distances at which the trees change their level of detail and of the number of lamps that light up
    setDetail({ trees, lights }) {
      treeField.setReach(trees);
      updateLights.share = lights;
    }
  };
}

// The lamps, an instanced mesh per kind of column and one for all their lenses (scene-culling.js cuts them into chunks),
// and the furniture, merged by place. Returns where the lights hang.
function* buildFurniture(group, lamps, furniture) {
  const material = createStreetMaterial(), { lens, globe } = sharedMaterials();

  const dummy = new THREE.Object3D();
  const matrix = (x, y, z, yaw = 0, sx = 1, sy = 1, sz = 1) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };
  const addInstances = (name, geometry, itsMaterial, matrices, cullDistance, shadow = null) => {
    if (!matrices.length) return;
    const mesh = new THREE.InstancedMesh(geometry, itsMaterial, matrices.length);
    mesh.name = name;
    mesh.userData.cullDistance = cullDistance;
    mesh.castShadow = mesh.receiveShadow = !!shadow;
    if (shadow) mesh.userData.shadowStandIn = shadow;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    group.add(mesh);
  };

  const models = createLampModels();
  const columns = { single: [], twin: [], quad: [] }, lenses = [], tints = [], spotSites = [], pointSites = [];
  const reach = (model) => model.heads[0].x, tint = new THREE.Color();
  yield* inSlices(lamps, 400, ({ kind, x, y, z, height, color: hex, arms }) => {
    // The model's arms run along +x; all of a street lamp is smaller, a twin's arms are as long as the median asks for
    const shape = columns[kind] ? kind : 'single', model = models[shape], [{ dx, dz, length }] = arms, yaw = Math.atan2(-dz, dx);
    const size = shape === 'single' ? length / reach(model) : 1, sx = shape === 'twin' ? length / reach(model) : size;
    columns[shape].push(matrix(x, y, z, yaw, sx, size, size));
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    for (const head of model.heads) {
      const hx = head.x * sx, hz = head.z * size;
      lenses.push(matrix(x + hx * cs + hz * sn, y + head.y * size, z - hx * sn + hz * cs, yaw + head.yaw, size, size, size));
      tint.setHex(hex).toArray(tints, tints.length);
    }
    for (const arm of arms) {
      spotSites.push({
        x: x + arm.dx * arm.length, y: y + height - 0.1, z: z + arm.dz * arm.length,
        tx: x + arm.dx * arm.aim, ty: y, tz: z + arm.dz * arm.aim, power: SPOT_POWER[kind], color: hex
      });
    }
  });
  addInstances('LampColumns', models.single.body, material, columns.single, 900, models.single.shadow);
  addInstances('LampTwins', models.twin.body, material, columns.twin, 1200, models.twin.shadow);
  addInstances('LampMasts', models.quad.body, material, columns.quad, 1200, models.quad.shadow);
  models.lens.setAttribute('tint', new THREE.InstancedBufferAttribute(new Float32Array(tints), 3));
  addInstances('LampLenses', models.lens, lens, lenses, 1900);
  yield;

  const parts = createFurnitureParts(), chunks = createPropChunks('Furniture', material), globes = [];
  for (const { kind, x, y, z, yaw } of furniture) {
    const pick = hashPos(x, 9, z);
    const { geometry, shadow } = parts[kind !== 'skip' ? kind : pick < 0.6 ? 'skipSteel' : pick < 0.8 ? 'skipBlue' : 'skipGreen'];
    chunks.add(geometry, x, y, z, yaw, shadow);
    if (kind !== 'post') continue;
    globes.push(matrix(x, y, z));
    pointSites.push({ ...GLOBE, x, y: y + GLOBE.y - 0.2, z });
  }
  yield* chunks.build(group);
  addInstances('GlobeLamps', createGlobeLamp().globe, globe, globes, 1200);
  return { spotSites, pointSites };
}

function* buildRailings(group, railings) {
  const chunks = createPropChunks('Railings', createRailingMaterial(), { cullDistance: 350, castShadow: false }), panel = createRailingPanel();
  for (const { x, z, dx, dz } of railings) chunks.add(panel, x, SIDEWALK_HEIGHT, z, Math.atan2(-dz, dx));
  yield* chunks.build(group);
}

// Beds of dry soil round the trees that stand in paving, edged with a low kerb: square and turned along the road, or
// round in the plazas
function buildTreePits(group, trees) {
  const { pit: material } = sharedMaterials(), dummy = new THREE.Object3D();
  for (const [sides, sites] of [[4, trees.filter((t) => !t.pitRound)], [14, trees.filter((t) => t.pitRound)]]) {
    if (!sites.length) continue;
    const mesh = new THREE.InstancedMesh(createPitGeometry(sides), material, sites.length);
    mesh.name = 'TreePits';
    mesh.receiveShadow = true;
    sites.forEach((t, i) => {
      dummy.position.set(t.x, SIDEWALK_HEIGHT, t.z);
      dummy.rotation.set(0, t.pitRot, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    // Their spread would keep these low edges drawn at any distance (scene-culling.js)
    mesh.computeBoundingSphere();
    mesh.userData.cullDistance = 420;
    group.add(mesh);
  }
}

// The kerb as a ring of `sides`, 7 cm high, with the soil inside it. uv.x: 0 soil, 1 kerb; uv.y: metres round the ring
function createPitGeometry(sides) {
  const outer = PIT / (sides === 4 ? Math.SQRT1_2 : 1), inner = outer * (1 - 0.12 / PIT), step = 2 * Math.PI / sides;
  const pos = [], nrm = [], uvs = [], idx = [];
  const point = (r, k, y) => [Math.sin((k + 0.5) * step) * r, y, Math.cos((k + 0.5) * step) * r];
  const quad = (a, b, c, d, n, length) => { // counter-clockwise from the front
    const at = pos.length / 3;
    pos.push(...a, ...b, ...c, ...d);
    for (const v of [0, length, length, 0]) {
      nrm.push(...n);
      uvs.push(1, v);
    }
    idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  for (let k = 0; k < sides; k++) {
    const m = (k + 1) * step, out = [Math.sin(m), 0, Math.cos(m)], length = 2 * outer * Math.sin(step / 2);
    const [a, b, c, d] = [outer, inner].flatMap((r) => [point(r, k, 0.07), point(r, k + 1, 0.07)]);
    quad(point(outer, k, 0), point(outer, k + 1, 0), b, a, out, length);
    quad(a, b, d, c, [0, 1, 0], length);
    quad(point(inner, k + 1, 0), point(inner, k, 0), c, d, out.map((v) => -v), length);
    const at = pos.length / 3;
    pos.push(0, 0.05, 0, ...point(inner, k, 0.02), ...point(inner, k + 1, 0.02));
    nrm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    uvs.push(0, 0, 0, 0, 0, 0);
    idx.push(at, at + 1, at + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(idx);
  return geometry;
}

/** The real lights the lamps share, there for good: a light more or less would change the shader of everything it could fall on */
function createStreetLights(scene) {
  const lights = new THREE.Group();
  lights.name = 'StreetClusteredLights';
  scene.add(lights);

  const spots = Array.from({ length: SPOT_POOL }, () => {
    // Street luminaire: a wide downward spread (0.96 rad half-angle) over both the road and the sidewalk
    const spot = new THREE.SpotLight(0xffe8c2, 0, 25, 0.96, 0.82, 1.25);
    lights.add(spot, spot.target);
    return spot;
  });
  const points = Array.from({ length: POINT_POOL }, () => {
    const point = new THREE.PointLight(0xffe4b4, 0, 12, 1.35);
    lights.add(point);
    return point;
  });
  spots.forEach(rest);
  points.forEach(rest);
  return { spots, points };
}
const rest = (light) => {
  light.intensity = 0;
  light.position.set(0, -1000, 0);
};

/** Hands those lights to the lamps round the camera after dusk. Returns the per-frame update(camera). */
function createLightPools({ spots, points }, spotSites, pointSites) {
  // Source positions are static. Query nearby cells instead of scanning the whole city every frame.
  const indexLights = (sites) => {
    const cells = new Map();
    for (const s of sites) {
      const key = Math.floor(s.x / LIGHT_CELL) + ',' + Math.floor(s.z / LIGHT_CELL);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(s);
    }
    return cells;
  };
  const spotCells = indexLights(spotSites), pointCells = indexLights(pointSites);

  // Those within `range` go to `active`, nearest first; what lies behind the camera counts as farther away
  function nearbyLights(cells, camera, range, active) {
    const { x: cx, y: cy, z: cz } = camera.position;
    const me = camera.matrixWorld.elements;
    const fwdX = -me[8], fwdZ = -me[10];
    let count = 0;
    for (let ix = Math.floor((cx - range) / LIGHT_CELL); ix <= Math.floor((cx + range) / LIGHT_CELL); ix++) {
      for (let iz = Math.floor((cz - range) / LIGHT_CELL); iz <= Math.floor((cz + range) / LIGHT_CELL); iz++) {
        for (const s of cells.get(ix + ',' + iz) || []) {
          const dx = s.x - cx, dz = s.z - cz;
          const d2 = dx * dx + dz * dz + cy * cy;
          if (d2 > range * range) continue;
          const effDist = Math.sqrt(d2) + Math.max(0, 6.0 - dx * fwdX - dz * fwdZ) * 2.8;
          if (effDist >= range) continue;
          s._effDist = effDist;
          active[count++] = s;
        }
      }
    }
    active.length = count;
    if (count > 1) active.sort((a, b) => a._effDist - b._effDist);
  }

  // Hands the pool to the nearest lights, faded out towards the first one that gets none
  function assign(pool, cells, camera, range, active, level, set) {
    nearbyLights(cells, camera, range, active);
    const most = Math.round(pool.length * updateLights.share);
    const cutoff = active.length > most ? active[most]._effDist : range;
    pool.forEach((light, i) => {
      const s = active[i];
      if (!s || i >= most) return rest(light);
      light.position.set(s.x, s.y, s.z);
      set(light, s, level * (1 - THREE.MathUtils.smoothstep(s._effDist, cutoff * 0.62, cutoff)));
    });
  }
  const setSpot = (spot, s, level) => {
    spot.target.position.set(s.tx, s.ty, s.tz);
    spot.target.updateMatrixWorld();
    spot.color.setHex(s.color);
    spot.intensity = s.power * level;
  };
  const setPoint = (point, s, level) => {
    point.color.setHex(s.color);
    point.distance = s.dist;
    point.intensity = s.intensity * level;
  };

  const activeSpots = [], activePoints = [];
  const updateLights = (camera) => {
    // Brighter towards night
    const level = Math.min(1.25, Math.max(0, (cityUniforms.uInteriorGlow.value - 0.36) * 1.15));
    if (level <= 0.001) {
      spots.forEach(rest);
      points.forEach(rest);
      return;
    }
    assign(spots, spotCells, camera, SPOT_DIST, activeSpots, level, setSpot);
    assign(points, pointCells, camera, POINT_DIST, activePoints, level, setPoint);
  };
  updateLights.share = 1; // of the lights that may shine (quality.js)
  return updateLights;
}

export { createStreetLights, layStreetDetails };
