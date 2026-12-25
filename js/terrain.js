import * as THREE from 'three/webgpu';
import {
  cameraPosition, cameraViewMatrix, cameraWorldMatrix, modelWorldMatrix, positionLocal, positionView, positionWorld, renderGroup,
  shadowPositionWorld, texture, uniform, vec3, vec4, wgslFn
} from 'three/tsl';
import {
  CELL, COLS, HEIGHTS, RAISED, ROWS, X0, Z0, bendTriangles, isRaised, liftOfView, mayRise, terrainHeight, terrainRange, terrainSlope
} from './relief.js';

// The hills of Bahrain. The coast and the cities of the north lie at 0; the middle of the island rises to the cliffs of
// Riffa and to Jebel Ad Dukhan.
//
// THE GAME DOES NOT KNOW THEM. Streets, traffic, people, colliders, cameras and sounds go on in a flat world, whose y is the
// height above the ground: that is what every position in JavaScript means, and also positionWorld and cameraPosition in the
// shaders, by which walls find their floors and kerbs their feet. Only at the very end what is drawn is lifted:
//
//   - every vertex by the height of the ground below it, in one place for all materials and also in the shadow maps
//     (setupPositionView below). So cars follow the slopes and houses stand on them. Things are sheared by that, not turned:
//     upright stays upright, level lines run along with the ground. Hence tools/build-terrain.py keeps the slopes gentle
//     wherever there are streets and houses.
//   - the camera by the height of the ground below the player it follows or, on its own, below itself (raiseView), and
//     with it the lamps' light, the spheres by which things out of view are left out, and the sun's shadow cameras.
//
// Where the ground is flat this costs a comparison a vertex, and nothing is any different from a game without hills.
//
// WHAT LIES ON THE GROUND has to bend where the ground does. The height between the nodes of the lattice is not curved but
// level in triangles, so a surface that is cut along their sides lies exactly on it, whatever its size, and a road marking a
// few millimetres above the asphalt stays there. settle() cuts the meshes of an area that way, js/country.js its own.
//
// A material's `onTerrain` says it otherwise: false, it stays where it is (the sky, the sea); a node, the vec2 of the x and z
// whose height counts for all of it (the plain houses of the country, each of them level, and the helicopter: liftWhole).

/** The sphere (centre x, y, z, `radius`) that holds what is drawn of a sphere of the flat world. Itself where that is flat */
const _raised = new THREE.Sphere();
function raisedSphere(sphere) {
  const { center: { x, y, z }, radius: r } = sphere;
  if (!mayRise(x - r, x + r, z - r, z + r)) return sphere;
  const [low, high] = terrainRange(x - r, x + r, z - r, z + r);
  if (high === 0) return sphere;
  _raised.center.set(x, y + (low + high) / 2, z);
  _raised.radius = r + (high - low) / 2;
  return _raised;
}

// ---------------------------------------------------------------------------------------------------------------------
// Heights in the shaders
// ---------------------------------------------------------------------------------------------------------------------

const heightMap = (() => {
  const map = new THREE.DataTexture(HEIGHTS, COLS, ROWS, THREE.RedFormat, THREE.FloatType);
  map.name = 'Terrain';
  map.needsUpdate = true;
  return map;
})();
const heights = texture(heightMap);

const liftCode = wgslFn(`fn terrainLift( heights: texture_2d<f32>, p: vec2f ) -> f32 {
  if ( p.y < select( ${RAISED.east}.0, ${RAISED.west}.0, p.x < ${RAISED.split} ) || p.y > ${RAISED.maxZ}
    || p.x < ${RAISED.minX} || p.x > ${RAISED.maxX} ) { return 0; }
  let q = ( p - vec2f( ${X0}, ${Z0} ) ) / ${CELL}; let c = vec2i( floor( q ) ); let v = fract( q.y );
  let odd = ( c.x + c.y ) & 1; let u = abs( f32( odd ) - fract( q.x ) );
  let a = textureLoad( heights, c + vec2i( odd, 0 ), 0 ).x; let d = textureLoad( heights, c + vec2i( 1 - odd, 1 ), 0 ).x;
  let b = textureLoad( heights, c + select( vec2i( odd, 1 ), vec2i( 1 - odd, 0 ), u > v ), 0 ).x;
  return a + max( u, v ) * ( b - a ) + min( u, v ) * ( d - b );
}`.replace(/\n\s+/g, ' '));
/** terrainHeight() for the shaders, of a vec2 of world x, z */
const terrainLift = (p) => liftCode({ heights, p });

// Metres the camera that is drawn with is lifted by. (The sun's shadow cameras have their true places)
const cameraLift = uniform(0).setGroup(renderGroup).onRenderUpdate(({ camera }) => (camera === view.camera ? view.lift : 0));
/** Where the camera is in the lifted world, for what isn't lifted itself, like the sea */
const raisedCameraPosition = cameraPosition.add(vec3(0, cameraLift, 0));

/** World height of a pixel where it is drawn. It follows from the view, which spares a number from vertex to pixel */
const raisedHeight = cameraWorldMatrix.mul(vec4(positionView, 1)).y.add(cameraLift);

// Only what is drawn in this scene is on the ground: not the passes over the whole picture, nor the sky's own scene
const lifted = (builder) => Boolean(builder.scene?.userData.terrain) && builder.material.onTerrain !== false;

// Where a vertex is, seen from the camera. The way from one to the other is taken before it is turned into the view: tens of
// kilometres from the middle of the world, products with the whole matrix are off by millimetres, and that is all there is
// between the asphalt, its markings and the sand beside them
const flatPositionView = THREE.NodeMaterial.prototype.setupPositionView;
THREE.NodeMaterial.prototype.setupPositionView = function (builder) {
  if (!lifted(builder)) return flatPositionView.call(this, builder);
  const world = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const at = this.onTerrain?.isNode ? this.onTerrain : world.xz;
  return cameraViewMatrix.mul(vec4(world.sub(cameraPosition).add(vec3(0, terrainLift(at).sub(cameraLift), 0)), 0)).xyz;
};

// Whether a place lies in the shadow is asked where it is drawn
THREE.ShadowNode.prototype.setupShadowPosition = function ({ context, material, scene }) {
  const own = material.receivedShadowPositionNode || context.shadowPositionWorld;
  shadowPositionWorld.assign(own || (scene?.userData.terrain && material.onTerrain !== false
    ? vec3(positionWorld.x, raisedHeight, positionWorld.z) : positionWorld));
};

// ---------------------------------------------------------------------------------------------------------------------
// The view, for the time in which the scene is culled and drawn
// ---------------------------------------------------------------------------------------------------------------------
const view = { raised: false, lift: 0, lamps: null, scene: null, camera: null };
const liftOfCamera = () => view.lift;

const inFlatFrustum = THREE.Frustum.prototype.intersectsSphere;
THREE.Frustum.prototype.intersectsSphere = function (sphere) {
  return inFlatFrustum.call(this, view.raised ? raisedSphere(sphere) : sphere);
};

/** Puts what `scene` draws on the ground, as seen by `camera`. To be called before any of its shaders is made */
function standOnTerrain(scene, camera) {
  scene.userData.terrain = true;
  Object.assign(view, { scene, camera });
  // Its matrixWorld stays in the flat world, and with it cameraPosition; what it sees is seen from where it is lifted to
  const update = camera.updateMatrixWorld;
  camera.updateMatrixWorld = function (force) {
    update.call(this, force);
    const { elements: e } = this.matrixWorldInverse;
    if (view.lift) for (let k = 0; k < 3; k++) e[12 + k] -= e[4 + k] * view.lift;
  };
}

/** Has all meshes below `root` lifted together, by the ground below `position`. They must not share materials with others */
function liftWhole(root, position) {
  const place = uniform(new THREE.Vector2()).onRenderUpdate((_, { value }) => value.set(position.x, position.z));
  root.traverse((o) => { if (o.isMesh) o.material.onTerrain = place; });
}

/** From here to lowerView() the camera and all lamps are where they are drawn */
function raiseView(camera, player = null) {
  const near = mayRise(camera.position.x, camera.position.x, camera.position.z, camera.position.z);
  view.lift = near ? liftOfView(camera.position, player) : 0;
  view.raised = true;
  if (near) camera.updateMatrixWorld();
  if (near) moveLamps(1);
}
function lowerView(camera) {
  if (!view.raised) return;
  view.raised = false;
  moveLamps(-1);
  if (!view.lift) return;
  view.lift = 0;
  camera.updateMatrixWorld();
}

// The lamps that shine from a place, with what those point at (they are there for good, see js/world.js)
const moved = [];
function moveLamps(sign) {
  if (sign < 0) {
    for (const { elements, by } of moved) elements[13] -= by;
    moved.length = 0;
    return;
  }
  if (!view.lamps) {
    view.lamps = [];
    view.scene.traverse((o) => { if (o.isPointLight || o.isSpotLight) view.lamps.push(o); });
  }
  for (const lamp of view.lamps) {
    if (!(lamp.intensity > 0)) continue;
    const { elements } = lamp.matrixWorld, by = terrainHeight(elements[12], elements[14]);
    if (!by) continue;
    for (const o of lamp.target ? [lamp, lamp.target] : [lamp]) {
      o.matrixWorld.elements[13] += by;
      moved.push({ elements: o.matrixWorld.elements, by });
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Meshes that lie on the ground
// ---------------------------------------------------------------------------------------------------------------------

/** The normal (x, y, z) of a surface as it is once the ground below it has lifted it. Writes to `out`, a Vector3 */
const _slope = { x: 0, z: 0 };
function tilt(x, z, out) {
  terrainSlope(x, z, _slope);
  return _slope.x || _slope.z ? out.set(out.x - _slope.x * out.y, out.y, out.z - _slope.z * out.y).normalize() : out;
}

/**
 * Makes the static meshes below `root` bend with the ground and turns their normals, in slices (js/slices.js). To be called
 * once, when they are all there. Instances are small things that need no cutting.
 */
function* settle(root) {
  root.updateMatrixWorld(true);
  const meshes = [], done = new Map(), box = new THREE.Box3();
  root.traverse((o) => {
    if (o.isMesh && !o.isInstancedMesh && !o.geometry.isInstancedBufferGeometry && o.material.onTerrain === undefined) meshes.push(o);
  });
  for (const mesh of meshes) {
    const { geometry } = mesh;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    box.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
    if (!isRaised(box.min.x, box.max.x, box.min.z, box.max.z)) continue;
    // (the same shape in two places is bent in two ways)
    const place = mesh.matrixWorld.elements.join(), before = done.get(geometry);
    const known = before?.find((entry) => entry.place === place);
    if (known) mesh.geometry = known.geometry;
    else {
      mesh.geometry = bent(geometry, mesh.matrixWorld);
      if (before) before.push({ place, geometry: mesh.geometry });
      else done.set(geometry, [{ place, geometry: mesh.geometry }]);
    }
    if (mesh.userData.shadowStandIn?.isBufferGeometry) mesh.userData.shadowStandIn = bent(mesh.userData.shadowStandIn, mesh.matrixWorld);
    yield;
  }
}

// A copy of the geometry of a mesh, cut to the lattice, with its normals turned
const _p = new THREE.Vector3(), _n = new THREE.Vector3();
function bent(geometry, matrix) {
  const { position } = geometry.attributes, { index } = geometry, count = position.count, total = index ? index.count : count;
  const us = new Float64Array(count), vs = new Float64Array(count); // each vertex's place in cells of the lattice
  for (let k = 0; k < count; k++) {
    _p.fromBufferAttribute(position, k).applyMatrix4(matrix);
    us[k] = (_p.x - X0) / CELL;
    vs[k] = (_p.z - Z0) / CELL;
  }
  const from = geometry.drawRange.start, ranges = geometry.groups.length ? geometry.groups.map((g) => [g.start, Math.min(total, g.start + g.count)])
    : [[from, Math.min(total, from + geometry.drawRange.count)]];
  const { order, starts, corner, share } = bendTriangles(us, vs, index ? (k) => index.getX(k) : (k) => k, ranges), added = corner.length / 3;
  const made = new THREE.BufferGeometry();
  geometry.groups.forEach((group, k) => made.addGroup(starts[k], (starts[k + 1] ?? order.length) - starts[k], group.materialIndex));

  // The value of new vertex v in a list with `n` numbers a vertex. What is the same all over a triangle has to stay exactly
  // so: the numbers of designs, seeds
  const between = (list, n, i, v) => {
    const a = list[corner[v * 3] * n + i], b = list[corner[v * 3 + 1] * n + i], c = list[corner[v * 3 + 2] * n + i];
    return a === b && b === c ? a : a * share[v * 3] + b * share[v * 3 + 1] + c * share[v * 3 + 2];
  };
  for (const [name, source] of Object.entries(geometry.attributes)) {
    const n = source.itemSize, held = source.isInterleavedBufferAttribute ? source.data : source, Kind = held.array.constructor;
    const array = new Kind((count + added) * n), whole = Kind !== Float32Array;
    if (held === source) array.set(source.array.subarray(0, count * n));
    else for (let v = 0; v < count; v++) for (let i = 0; i < n; i++) array[v * n + i] = held.array[v * held.stride + source.offset + i];
    for (let v = 0; v < added; v++) {
      for (let i = 0; i < n; i++) {
        const value = between(array, n, i, v);
        array[(count + v) * n + i] = whole ? Math.round(value) : value;
      }
    }
    made.setAttribute(name, new THREE.BufferAttribute(array, n, source.normalized));
  }
  const { normal } = made.attributes;
  if (normal) {
    const toWorld = new THREE.Matrix3().getNormalMatrix(matrix), back = new THREE.Matrix3().setFromMatrix4(matrix).transpose();
    for (let v = 0; v < count + added; v++) {
      _n.fromBufferAttribute(normal, v).applyMatrix3(toWorld).normalize();
      if (Math.abs(_n.y) < 1e-3) continue; // a wall stays one
      const u = v < count ? us[v] : between(us, 1, 0, v - count), w = v < count ? vs[v] : between(vs, 1, 0, v - count);
      tilt(X0 + u * CELL, Z0 + w * CELL, _n).applyMatrix3(back).normalize();
      normal.setXYZ(v, _n.x, _n.y, _n.z);
    }
  }
  made.setIndex(new THREE.BufferAttribute(count + added <= 65535 ? Uint16Array.from(order) : order, 1));
  made.name = geometry.name;
  made.userData = geometry.userData;
  // The spheres a mesh was given on purpose (all chunks of the ground share one, js/batching.js) go with it
  made.boundingSphere = geometry.boundingSphere;
  made.boundingBox = geometry.boundingBox;
  return made;
}

export {
  cameraLift, liftOfCamera, liftWhole, lowerView, raiseView, raisedCameraPosition, raisedHeight, raisedSphere, settle,
  standOnTerrain, terrainHeight, terrainLift
};
