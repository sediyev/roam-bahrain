import * as THREE from 'three/webgpu';
import { CENTRE } from './marassi-shapes.js';
import { marassiMaterial, signMaterial, SIGN } from './marassi-materials.js';
import { buildMall, buildBlocks } from './marassi-buildings.js';
import { buildBeach } from './marassi-beach.js';
import { beachHeight, beachReach, marassiPalms } from './marassi-map.js';

// Marassi Al Bahrain at Diyar Al Muharraq, modelled by hand on its mapped outlines: the mall Marassi Galleria, the hotels
// and flats round it, and the beach. Everything built shares one material (js/marassi-materials.js) and stands in a
// handful of merged meshes. Real balconies and small things exist near the camera only.

const FAR = 4000; // m from the district's middle beyond which nothing is drawn
const DETAIL = 620; // m from a part's nearest side within which its balconies are real
const BEACH = 1500; // m within which the beach's furniture is drawn

/** The name over the entrances: Arabic above English, on one plane each */
function signMesh(signs) {
  const position = [], normal = [], uv = [], index = [];
  for (const { x, z, nx, nz, y, width } of signs) {
    const height = width / SIGN.ratio, ux = nz, uz = -nx; // to the right for who looks at it
    for (const [top, v] of [[y + height * 0.98, 0.5], [y - height * 0.02, 0]]) {
      const base = position.length / 3;
      for (const [s, t] of [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]]) {
        position.push(x + ux * s * width - CENTRE.x, top - height * (1 - t), z + uz * s * width - CENTRE.z);
        normal.push(nx, 0, nz);
        uv.push(s + 0.5, v + t * 0.5);
      }
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, signMaterial());
  mesh.name = 'MarassiName';
  return mesh;
}

/**
 * Builds the district, in slices. `update(elapsed, camera)` picks what is drawn; the colliders have the shape of buildings.js:
 * outlines with a bottom and a top; for `trees` and `surfaces` see landmark-modules.js.
 */
function* buildMarassi(scene) {
  const group = new THREE.Group();
  group.name = 'Marassi';
  group.position.set(CENTRE.x, 0, CENTRE.z);
  const colliders = [], signs = [], material = marassiMaterial();

  const parts = [];
  for (const [name, buildFaces] of [['Galleria', () => buildMall(colliders, signs)], ['Residences', () => buildBlocks(colliders)]]) {
    const faces = buildFaces();
    yield;
    const [body, near, far] = ['body', 'near', 'far'].map((kind) => {
      const mesh = new THREE.Mesh(faces[kind].geometry(), material);
      mesh.name = `Marassi${name}_${kind}`;
      mesh.receiveShadow = true;
      group.add(mesh);
      return mesh;
    });
    // Shadows come from what is solid, the slabs and the set-back walls, not from the fronts painted for the distance
    const solid = new THREE.BufferGeometry();
    solid.setAttribute('position', new THREE.Float32BufferAttribute([...faces.body.cast, ...faces.near.cast], 3));
    body.castShadow = near.castShadow = true;
    body.userData.shadowStandIn = solid;
    near.userData.shadowStandIn = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    far.visible = false;
    near.userData.ownVisibility = far.userData.ownVisibility = true; // (scene-culling.js)
    parts.push({ near, far, box: new THREE.Box3().copy(near.geometry.boundingBox) });
    yield;
  }

  const names = signMesh(signs);
  const beach = buildBeach();
  colliders.push(...beach.colliders);
  beach.things.userData.shadowStandIn = true;
  beach.things.userData.ownVisibility = true;
  group.add(names, beach.sand, beach.things, ...beach.near.map((n) => n.mesh));
  scene.add(group);

  const eye = new THREE.Vector3();
  return {
    group,
    colliders,
    trees: marassiPalms(),
    surfaces: [{ height: beachHeight, reach: beachReach }],
    update(_elapsed, camera) {
      eye.copy(camera.position).sub(group.position);
      const away = eye.length();
      group.visible = away < FAR;
      if (!group.visible) return;
      for (const { near, far, box } of parts) {
        const close = box.distanceToPoint(eye) < DETAIL;
        near.visible = close;
        far.visible = !close;
      }
      const shore = away < BEACH;
      beach.things.visible = shore;
      for (const things of beach.near) {
        if (shore) things.update(camera.position);
        else things.hide();
      }
    }
  };
}

export { buildMarassi };
