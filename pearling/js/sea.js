import * as THREE from 'three/webgpu';
import {
  Fn, cameraPosition, cameraViewMatrix, clamp, color, cos, dot, exp, float, length, max, mix, min, normalize, positionWorld, pow, sin,
  smoothstep, specularColor, specularColorBlended, specularF90, texture, time, vec2, vec3, vec4, uniform
} from 'three/tsl';
import { getWaterWaveTexture, tableNoise } from './engine/shading.js';
import { COARSE, FINE, heightMap } from './land.js';

// The sea in the shelter of the islands early in the day: a light chop over sand and beds of weed, clear enough in the
// shallows to see the bottom, with small waves running up the beach.

// Wind waves: [tile size (m), rotation (rad), RMS slope]
const WAVES = [[61, 0, 0.018], [23.3, 1.93, 0.024], [8.7, 4.07, 0.032], [3.3, 2.71, 0.04]];

function createSea(environment) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, transparent: true });
  mat.name = 'Sea';
  mat.envMap = environment;
  mat.envMapIntensity = 1.0;
  const tide = uniform(0);
  const fine = heightMap(FINE), coarse = heightMap(COARSE), waveTex = getWaterWaveTexture();
  const xz = positionWorld.xz, away = length(positionWorld.sub(cameraPosition)).toVar();

  // x: how deep it is, y: how far the shore
  const bed = Fn(() => {
    const at = xz.sub(vec2(FINE.x0, FINE.z0)).div(FINE.size).toVar(), edge = min(min(at.x, at.y), min(at.x.oneMinus(), at.y.oneMinus()));
    const far = texture(coarse, xz.sub(vec2(COARSE.x0, COARSE.z0)).div(COARSE.size)).level(0).xy;
    return mix(far, texture(fine, at).level(0).xy, smoothstep(0.0, 0.05, edge));
  })().toVar();
  const off = bed.y.negate();
  // Each small wave runs up the sand and back
  const lap = sin(time.mul(0.9).add(off.mul(0.55)).add(tableNoise(xz.mul(0.11)).x.mul(5.0))).toVar();
  const depth = tide.sub(bed.x).add(lap.mul(0.035).mul(smoothstep(12.0, 0.0, off))).toVar();

  // vec4(mean slope x, z, unresolved slope variance, crest height)
  const waves = Fn(() => {
    const gust = smoothstep(0.2, 0.8, tableNoise(xz.mul(0.0067).add(vec2(time.mul(0.011), time.mul(-0.007)))).x);
    const energy = mix(float(0.45), float(1.25), gust).mul(mix(float(0.35), float(1.15), smoothstep(4.0, 260.0, off))).toVar();
    const slope = vec2(0).toVar(), variance = energy.mul(energy).mul(0.0009).toVar(), crest = float(0).toVar();
    for (const [L, turn, sigma] of WAVES) {
      const c = Math.cos(turn), s = Math.sin(turn), speed = 0.7 * Math.sqrt(L / 9) / L;
      const at = vec2(xz.x.mul(c).sub(xz.y.mul(s)), xz.x.mul(s).add(xz.y.mul(c))).div(L).add(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(time));
      const w = texture(waveTex, at), amp = energy.mul(sigma);
      slope.addAssign(vec2(w.x.mul(c).add(w.y.mul(s)), w.y.mul(c).sub(w.x.mul(s))).mul(amp));
      variance.addAssign(max(w.z.sub(dot(w.xy, w.xy)), 0).mul(amp.mul(amp)));
      crest.addAssign(w.w.mul(sigma));
    }
    return vec4(slope, variance, crest.mul(6));
  })().toVar();
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(waves.x.negate(), 1, waves.y.negate())));

  // The last centimetres of a wave are foam, and leave a lace of it behind
  const foam = Fn(() => {
    const lace = tableNoise(xz.mul(3.3).add(time.mul(0.06))).x.mul(0.6).add(tableNoise(xz.mul(9.1).sub(time.mul(0.05))).y.mul(0.4));
    const line = smoothstep(0.075, 0.01, depth).mul(smoothstep(0.0, 0.012, depth)).mul(smoothstep(0.3, 0.55, lace));
    const second = smoothstep(0.75, 0.98, sin(time.mul(0.55).add(off.mul(0.9)).add(tableNoise(xz.mul(0.16)).z.mul(6.0)))).mul(smoothstep(9.0, 2.0, off)).mul(smoothstep(0.45, 0.62, lace)).mul(smoothstep(0.02, 0.12, depth));
    return clamp(line.mul(0.8).add(second.mul(0.45)), 0, 1);
  })().toVar();
  mat.roughnessNode = mix(clamp(pow(waves.z, 0.25), 0.08, 0.6), float(0.9), foam);

  const clear = exp(max(depth, 0).mul(-1.15)).toVar(); // how much of the bottom shows, looking straight down
  mat.colorNode = Fn(() => {
    const broad = tableNoise(xz.mul(0.011).add(7.3)), weed = smoothstep(0.52, 0.72, tableNoise(xz.mul(0.034)).z.mul(0.6).add(broad.x.mul(0.4))).mul(smoothstep(0.7, 1.6, depth));
    const shallow = mix(color(0x2f6a68), color(0x7fa392), exp(max(depth, 0).mul(-0.62)));
    const deep = mix(color(0x16414b), color(0x1d4d55), broad.y);
    const water = mix(shallow, deep, smoothstep(1.4, 5.0, depth)).mul(weed.mul(-0.38).add(1)).mul(clamp(waves.w, -1.5, 2.5).mul(0.05).add(1));
    return mix(water, color(0xf1ede2), foam);
  })();
  const view = normalize(cameraPosition.sub(positionWorld)), mirror = pow(float(1).sub(clamp(view.y, 0, 1)), 4.0);
  mat.opacityNode = Fn(() => {
    const body = float(1).sub(clear.mul(float(1).sub(mirror.mul(0.85))).mul(0.96));
    return max(body, foam).mul(smoothstep(0.0, 0.03, depth)).mul(1);
  })();
  mat.setupSpecular = function () {
    specularColor.assign(vec3(0.02));
    specularColorBlended.assign(vec3(0.02));
    specularF90.assign(1);
  };

  // Rings that widen outwards: on one huge triangle the depth is so coarse that hulls stand half a metre out of the water
  const radii = [0], sides = 48;
  for (let r = 6; r < 14000; r *= 1.32) radii.push(r);
  const geometry = new THREE.RingGeometry(0, 1, sides, radii.length - 1).rotateX(-Math.PI / 2), at = geometry.attributes.position;
  for (let i = 0; i < at.count; i++) {
    const ring = Math.floor(i / (sides + 1)), turn = (i % (sides + 1)) / sides * Math.PI * 2;
    at.setXYZ(i, Math.cos(turn) * radii[ring], 0, -Math.sin(turn) * radii[ring]);
  }
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = 'Sea';
  mesh.receiveShadow = true;
  mesh.renderOrder = 5;
  return { mesh, setTide(metres) { tide.value = metres; mesh.position.y = metres; } };
}

export { createSea };
