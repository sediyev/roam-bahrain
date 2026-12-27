import * as THREE from 'three/webgpu';
import {
  abs,
  cameraViewMatrix,
  float,
  Fn,
  fwidth,
  max,
  mix,
  normalize,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  step,
  texture,
  vec2,
  vec3,
  vec4
} from 'three/tsl';
import { thrift } from './thrift.js';
import { tableNoise } from './tsl-materials.js';

// The grain of real walls for the landmarks: photographed plaster and coral stone from Poly Haven (polyhaven.com, CC0),
// each as one picture of 512 x 512 in textures/. Red and green hold the slope along the wall and up it, blue half the
// lightness against its surroundings, so the colour stays the model's own. A picture is fetched when the first landmark
// asks for it; until it is there, and on phones and tablets for good (js/thrift.js), the wall is plain.

const SURFACES = { // metres the picture spans
  plaster: 2,
  coral: 1.3
};
const _pictures = new Map();

function picture(name) {
  if (_pictures.has(name)) return _pictures.get(name);
  // Neutral until the photograph has come
  const map = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;
  const node = texture(map);
  const loader = new THREE.TextureLoader();
  loader.load(new URL(`../textures/${name}.jpg`, import.meta.url).href, (photo) => {
    photo.wrapS = photo.wrapT = THREE.RepeatWrapping;
    photo.colorSpace = THREE.NoColorSpace;
    photo.anisotropy = 8;
    node.value = photo;
    map.dispose();
  }, undefined, () => console.warn(`[landmarks] no picture of ${name}, its walls stay plain`));
  _pictures.set(name, node);
  return node;
}

/**
 * What the photograph adds at this point of a wall or floor: vec4(slope in world space, lightness around 1), or null
 * where the device is spared it. Two samples of different size and turn, so that no repeat shows. `strength` scales both.
 * place: the point's own coordinates in metres, along the wall and up it (or x and z where it lies). Curved walls need
 * them: this far from the origin the smallest turn of the normal would move the picture by metres.
 */
function photoSurface(name, strength = 1, place = null) {
  if (!thrift.smallThings) return null;
  const map = picture(name), size = SURFACES[name];
  return Fn(() => {
    const p = positionWorld, n = normalWorldGeometry;
    const lying = step(0.75, abs(n.y)).toVar();
    const along = mix(normalize(vec3(n.z.negate(), 0, n.x).add(vec3(1e-4, 0, 0))), vec3(1, 0, 0), lying).toVar();
    const up = mix(vec3(0, 1, 0), vec3(0, 0, -1), lying).toVar();
    const at = (place ? place.mul(vec2(1, lying.mul(-2).add(1))) : vec2(p.dot(along), p.dot(up))).toVar();
    // Where the picture is only a few pixels wide it would show as a weave: there the wall is plain
    const wide = fwidth(at).div(size), seen = smoothstep(0.12, 0.03, max(wide.x, wide.y));
    const a = map.sample(at.div(size)), b = map.sample(vec2(at.y.negate(), at.x).div(size * 1.37).add(0.31));
    const other = smoothstep(0.35, 0.65, tableNoise(at.mul(0.23)).z);
    // The second lies on its side: its slope along is up here, its slope up points back
    const s = mix(a.xyz, vec3(b.y.oneMinus(), b.x, b.z), other).toVar();
    const slope = s.xy.sub(0.5).mul(seen).mul(-2 * strength);
    return vec4(along.mul(slope.x).add(up.mul(slope.y)), s.z.mul(2).sub(1).mul(seen).mul(strength).add(1));
  })();
}

/** The normal of a wall with that slope, in view space, for a material's normalNode; `share` fades it (0 to 1) */
const photoNormal = (detail, share = float(1)) => normalize(cameraViewMatrix.mul(vec4(normalWorldGeometry.sub(detail.xyz.mul(share)), 0)).xyz);

export { photoSurface, photoNormal };
