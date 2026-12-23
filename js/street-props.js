import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Models of the street furniture, drawn as instances by street-details.js. All stand on y = 0 and face +z.

function colored(geometry, hex) {
  const color = new THREE.Color(hex);
  const values = new Float32Array(geometry.attributes.position.count * 3);
  for (let i = 0; i < values.length; i += 3) color.toArray(values, i);
  geometry.setAttribute('color', new THREE.BufferAttribute(values, 3));
  return geometry;
}

const box = (width, height, depth, x, y, z, color) => colored(new THREE.BoxGeometry(width, height, depth).translate(x, y, z), color);
const tube = (top, bottom, height, x, y, z, color, segments = 8) =>
  colored(new THREE.CylinderGeometry(top, bottom, height, segments).translate(x, y + height / 2, z), color);

function merged(geometries) {
  const result = mergeGeometries(geometries);
  for (const geometry of geometries) geometry.dispose();
  return result;
}

/**
 * Street lamp pieces: `pole` (1 m tall, its foot 1 m in radius, to be scaled), `arm` (from the origin along +x, to be
 * scaled), the luminaire's `housing` and `lens` (along x), and the globe lamp of the parks and promenades, `post` and
 * `globe`.
 */
export function createLampParts() {
  return {
    pole: merged([
      new THREE.CylinderGeometry(1.35, 1.5, 0.09, 8, 1, false).translate(0, 0.045, 0),
      new THREE.CylinderGeometry(0.55, 1, 0.92, 8, 1, true).translate(0, 0.54, 0)
    ]),
    arm: new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0, 0),
    housing: new THREE.SphereGeometry(1, 14, 4, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.7, 0.2, 0.3),
    lens: new THREE.CircleGeometry(1, 16).rotateX(Math.PI / 2).scale(0.6, 1, 0.24).translate(0, -0.005, 0),
    post: merged([
      new THREE.CylinderGeometry(0.11, 0.16, 0.85, 10).translate(0, 0.425, 0),
      new THREE.CylinderGeometry(0.065, 0.085, 2.75, 10).translate(0, 2.22, 0),
      new THREE.CylinderGeometry(0.14, 0.07, 0.16, 10).translate(0, 3.62, 0)
    ]),
    globe: new THREE.SphereGeometry(0.23, 8, 6).translate(0, 3.84, 0)
  };
}

function bench() {
  const wood = 0x8a6a48, steel = 0x3b4046, parts = [];
  for (const z of [-0.12, 0.02, 0.16, 0.3]) parts.push(box(1.8, 0.04, 0.11, 0, 0.45, z, wood));
  for (const y of [0.62, 0.76]) parts.push(box(1.8, 0.1, 0.035, 0, y, -0.22 - (y - 0.6) * 0.2, wood));
  for (const x of [-0.72, 0.72]) {
    parts.push(box(0.05, 0.43, 0.05, x, 0.215, 0.28, steel), box(0.05, 0.84, 0.05, x, 0.42, -0.2, steel));
    parts.push(box(0.05, 0.04, 0.5, x, 0.41, 0.04, steel));
  }
  return merged(parts);
}

function planter() {
  const parts = [
    colored(new THREE.CylinderGeometry(0.85, 0.74, 0.55, 4).rotateY(Math.PI / 4).translate(0, 0.275, 0), 0xc9bda6),
    box(1.08, 0.03, 1.08, 0, 0.555, 0, 0x3a2c1f)
  ];
  for (const [x, z, r, color] of [[-0.24, -0.2, 0.36, 0x4c6b2f], [0.24, -0.14, 0.34, 0x56763a], [0.02, 0.24, 0.35, 0x44622a]]) {
    parts.push(colored(new THREE.SphereGeometry(r, 7, 5).scale(1, 0.85, 1).translate(x, 0.72, z), color));
  }
  return merged(parts);
}

/** The other pieces, by the kinds of street-placements.js FURNITURE, with vertex colours */
export function createFurnitureParts() {
  return {
    bench: bench(),
    planter: planter(),
    bin: merged([
      tube(0.23, 0.21, 0.78, 0, 0.06, 0, 0x5b6a60, 10),
      tube(0.25, 0.25, 0.07, 0, 0.84, 0, 0x2f3533, 10),
      tube(0.12, 0.12, 0.06, 0, 0, 0, 0x2f3533)
    ]),
    bollard: merged([
      tube(0.07, 0.08, 0.86, 0, 0, 0, 0x767c80),
      colored(new THREE.SphereGeometry(0.07, 8, 2, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.86, 0), 0x767c80)
    ]),
    hydrant: merged([ // a plain pillar hydrant with two outlets
      tube(0.15, 0.15, 0.05, 0, 0, 0, 0x8f1d18),
      tube(0.1, 0.11, 0.62, 0, 0.05, 0, 0xb3261e),
      tube(0.05, 0.13, 0.12, 0, 0.67, 0, 0xb3261e),
      colored(new THREE.CylinderGeometry(0.055, 0.055, 0.32, 8).rotateZ(Math.PI / 2).translate(0, 0.5, 0), 0xc9a227)
    ])
  };
}
