import * as THREE from 'three/webgpu';
import { color, smoothstep, mix } from 'three/tsl';
import { SPAWN } from './city-config.js';
import { cityUniforms, createTreeGrateMaterial } from './tsl-materials.js';
import { createTreeField, createClearance } from './trees.js';
import { REAL_TREES } from './tree-geodata.js';
import { placeTrees, PIT } from './tree-placements.js';
import { FURNITURE, createSpots, placeLamps, placeFurniture } from './street-placements.js';
import { createLampParts, createFurnitureParts } from './street-props.js';

// Street lamps with their pools of light, the furniture of the parks, plazas and waterfront, and the trees: instanced
// where street-placements.js and tree-placements.js put them. (Traffic signals: traffic-signals.js.)

const POLE_RADIUS = 0.13; // at the foot
const TREE_CLEARANCE = 2.2; // m between a lamp post and a trunk
// Luminaires light the road as spotlights, the globe lamps of the parks and promenades as point lights
const SPOT_POWER = { main: 88, street: 60, twin: 98 };
const GLOBE = { y: 4.02, color: 0xffe0aa, intensity: 30, dist: 14.5 };

// The lights nearest to and ahead of the camera, out of thousands, share these (ClusteredLighting in main.js holds 256)
const SPOT_POOL = 36;
const POINT_POOL = 48;
const SPOT_DIST = 115;
const POINT_DIST = 110;
const LIGHT_CELL = 128;

/**
 * Builds the street furniture and the trees clear of `colliders` (the buildings and what else stands on the ground).
 * Returns { group, footprints, treeField, update(camera) }; `footprints`: ground rectangles pedestrians keep clear of.
 */
function buildStreetDetails(scene, colliders = []) {
  const group = new THREE.Group();
  group.name = 'StreetDetails';

  const clear = createClearance(colliders);
  // Is the square of half width r round (x, z) free of buildings up to `height`?
  const room = (x, z, r, height) => clear({ min: { x: x - r, y: 0.3, z: z - r }, max: { x: x + r, y: height, z: z + r } });

  // Everything here stands on the kerb islands or beside the roadway: only pedestrians have to go round it
  const footprints = [];
  const addFootprint = (x, z, hx, hz) => {
    footprints.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, pedestrianOnly: true });
  };

  const lamps = placeLamps(room);
  const posts = createSpots();
  for (const { x, z } of lamps) {
    posts.add(x, z);
    addFootprint(x, z, POLE_RADIUS * 1.5, POLE_RADIUS * 1.5);
  }

  // Mapped trees, thinned out where a lamp has their place
  const treeSites = placeTrees(REAL_TREES, (x, z) => posts.near(x, z, TREE_CLEARANCE).length === 0);
  const treeField = createTreeField(scene, treeSites, colliders, SPAWN);
  group.add(treeField.group);
  buildTreePits(group, treeSites.filter((t) => t.pitRot !== undefined && treeField.sites.has(t)));

  const furniture = placeFurniture(room, [
    ...lamps.map(({ x, z }) => ({ x, z, r: 0.4 })),
    ...[...treeField.sites].map(({ x, z }) => ({ x, z, r: 0.8 }))
  ]);
  for (const { kind, x, z, yaw } of furniture) {
    const { hx, hz } = FURNITURE[kind], cs = Math.abs(Math.cos(yaw)), sn = Math.abs(Math.sin(yaw));
    addFootprint(x, z, cs * hx + sn * hz, sn * hx + cs * hz);
  }

  const { spotSites, pointSites } = buildFurniture(group, lamps, furniture);
  const updateLights = createLightPools(scene, spotSites, pointSites);
  console.info(`[streetDetails] ${lamps.length} street lamps, ${furniture.length} pieces of furniture, ` +
    `${treeField.stats.trees} trees`);

  scene.add(group);
  return {
    group, footprints, treeField,
    update(camera) {
      if (!camera) return;
      treeField.update(camera.position);
      updateLights(camera);
    }
  };
}

// One instanced mesh per kind of part (scene-culling.js cuts them into chunks). Returns where the lights hang.
function buildFurniture(group, lamps, furniture) {
  const poleMetal = new THREE.MeshStandardNodeMaterial({ color: 0x3b4046, roughness: 0.45, metalness: 0.78 });
  const furnitureMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.68, metalness: 0.12 });
  // Luminaire lens and globe: pale diffuser by day, warm white after dusk
  const glow = (day, night, level) => {
    const material = new THREE.MeshBasicNodeMaterial();
    material.colorNode = mix(color(day), color(night).mul(level), smoothstep(0.4, 1.1, cityUniforms.uInteriorGlow));
    return material;
  };

  const dummy = new THREE.Object3D();
  const matrix = (x, y, z, yaw = 0, sx = 1, sy = 1, sz = 1) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };
  const addInstances = (name, geometry, material, matrices) => {
    if (!matrices.length) return;
    const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = !material.isMeshBasicNodeMaterial;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    group.add(mesh);
  };

  const poles = [], arms = [], heads = [], spotSites = [], pointSites = [];
  for (const lamp of lamps) {
    const { x, y, z, height } = lamp;
    poles.push(matrix(x, y, z, 0, POLE_RADIUS, height, POLE_RADIUS));
    for (const { dx, dz, length } of lamp.arms) {
      const yaw = Math.atan2(-dz, dx), hx = x + dx * (length + 0.3), hz = z + dz * (length + 0.3), hy = y + height - 0.3;
      arms.push(matrix(x, hy + 0.12, z, yaw, length, 0.09, 0.09));
      heads.push(matrix(hx, hy, hz, yaw));
      // Aimed a little farther out, at the middle of the carriageway
      spotSites.push({ x: hx, y: hy - 0.06, z: hz, tx: hx + dx * 0.8, tz: hz + dz * 0.8, power: SPOT_POWER[lamp.kind] });
    }
  }
  const byKind = new Map();
  for (const { kind, x, y, z, yaw } of furniture) {
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(matrix(x, y, z, yaw));
    if (kind === 'post') pointSites.push({ ...GLOBE, x, y: y + GLOBE.y - 0.2, z });
  }

  const lampParts = createLampParts();
  addInstances('LampPoles', lampParts.pole, poleMetal, poles);
  addInstances('LampArms', lampParts.arm, poleMetal, arms);
  addInstances('LampHeads', lampParts.housing, poleMetal, heads);
  addInstances('LampLenses', lampParts.lens, glow(0x8f918c, 0xfff1d6, 2.1), heads);
  const globes = byKind.get('post') || [];
  addInstances('GlobeLampPosts', lampParts.post, poleMetal, globes);
  addInstances('GlobeLamps', lampParts.globe, glow(0xd4d2c8, 0xffe4b0, 1.95), globes);
  for (const [kind, geometry] of Object.entries(createFurnitureParts())) {
    addInstances(`Furniture_${kind}`, geometry, furnitureMaterial, byKind.get(kind) || []);
  }
  return { spotSites, pointSites };
}

// Kerbed beds with cast-iron grates round the trees that stand in paving, turned along the kerb
function buildTreePits(group, trees) {
  if (!trees.length) return;
  const width = PIT.across * 2, length = PIT.along * 2, dummy = new THREE.Object3D();
  const layers = [
    {
      geometry: new THREE.BoxGeometry(width, 0.1, length),
      y: 0.21,
      material: new THREE.MeshStandardNodeMaterial({ color: 0x8d877b, roughness: 0.88 })
    },
    {
      geometry: new THREE.BoxGeometry(width - 0.35, 0.1, length - 0.35),
      y: 0.215,
      material: new THREE.MeshStandardNodeMaterial({ color: 0x3b2f21, roughness: 0.96 })
    },
    { geometry: new THREE.RingGeometry(0.24, 0.82, 12, 1).rotateX(-Math.PI / 2), y: 0.272, material: createTreeGrateMaterial() }
  ];
  for (const { geometry, y, material } of layers) {
    const mesh = new THREE.InstancedMesh(geometry, material, trees.length);
    mesh.name = 'TreePits';
    mesh.receiveShadow = true;
    trees.forEach((t, i) => {
      dummy.position.set(t.x, y, t.z);
      dummy.rotation.set(0, t.pitRot, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    // Their spread would keep these low boxes drawn at any distance (scene-culling.js)
    mesh.computeBoundingSphere();
    mesh.userData.cullDistance = 700;
    group.add(mesh);
  }
}

/** Pools of real lights for the lamps round the camera after dusk. Returns the per-frame update(camera). */
function createLightPools(scene, spotSites, pointSites) {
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
  const rest = (light) => {
    light.intensity = 0;
    light.position.set(0, -1000, 0);
  };
  spots.forEach(rest);
  points.forEach(rest);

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
    const cutoff = active.length > pool.length ? active[pool.length]._effDist : range;
    pool.forEach((light, i) => {
      const s = active[i];
      if (!s) return rest(light);
      light.position.set(s.x, s.y, s.z);
      set(light, s, level * (1 - THREE.MathUtils.smoothstep(s._effDist, cutoff * 0.62, cutoff)));
    });
  }
  const setSpot = (spot, s, level) => {
    spot.target.position.set(s.tx, 0, s.tz);
    spot.target.updateMatrixWorld();
    spot.intensity = s.power * level;
  };
  const setPoint = (point, s, level) => {
    point.color.setHex(s.color);
    point.distance = s.dist;
    point.intensity = s.intensity * level;
  };

  const activeSpots = [], activePoints = [];
  return (camera) => {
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
}

export { buildStreetDetails };
