import * as THREE from 'three/webgpu';
import {
  Fn, cameraPosition, cameraViewMatrix, modelWorldMatrix, positionLocal, clamp, color, cos, dot, exp, float, length, max, mix, min, normalize, positionWorld, pow, sin,
  smoothstep, specularColor, specularColorBlended, specularF90, texture, time, vec2, vec3, vec4, uniform
} from 'three/tsl';
import { getWaterWaveTexture, tableNoise } from './engine/shading.js';
import { COARSE, FINE, heightMap } from './land.js';

// The sea: in the shelter of the islands a light chop over sand and beds of weed, clear enough in the shallows to see the
// bottom, with small waves running up the beach; outside them a swell that lifts the boats as well (heightAt).

// Wind waves: [tile size (m), rotation (rad), RMS slope]
const WAVES = [[61, 0, 0.018], [23.3, 1.93, 0.024], [8.7, 4.07, 0.032], [3.3, 2.71, 0.04]];

// The swell of the north-west wind: [length (m), bearing it runs to (rad from +x towards +z), height of the crest at strength 1 (m), phase]
const SWELL = [[34, 0.86, 0.3, 0], [19, 0.5, 0.15, 1.7], [11.5, 1.25, 0.075, 4.1]].map(([l, way, a, phase]) => {
  const k = Math.PI * 2 / l;
  return { x: Math.cos(way) * k, z: Math.sin(way) * k, a, phase, w: Math.sqrt(9.81 * k) };
});

function createSea(environment) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, transparent: true });
  mat.name = 'Sea';
  mat.envMap = environment;
  mat.envMapIntensity = 1.0;
  const tide = uniform(0);
  const home = { fine: { ...FINE, map: heightMap(FINE) }, coarse: { ...COARSE, map: heightMap(COARSE) } }, waveTex = getWaterWaveTexture();
  const fine = texture(home.fine.map), coarse = texture(home.coarse.map), fineAt = uniform(new THREE.Vector3()), coarseAt = uniform(new THREE.Vector3());
  const clock = uniform(0), strength = uniform(0);
  // The hull of the boat one is aboard of: no water inside it. x, z of its middle; the way its bow points; half its length and beam there
  const hullAt = uniform(new THREE.Vector2(1e6, 0)), hullWay = uniform(new THREE.Vector2(1, 0)), hullHalf = uniform(new THREE.Vector2(6, 1.8));
  const xz = positionWorld.xz, away = length(positionWorld.sub(cameraPosition)).toVar();

  // x: how deep it is, y: how far the shore
  const bed = Fn(() => {
    const at = xz.sub(fineAt.xy).div(fineAt.z).toVar(), edge = min(min(at.x, at.y), min(at.x.oneMinus(), at.y.oneMinus()));
    const far = coarse.sample(xz.sub(coarseAt.xy).div(coarseAt.z)).level(0).xy;
    return mix(far, fine.sample(at).level(0).xy, smoothstep(0.0, 0.05, edge));
  })().toVar();
  const off = bed.y.negate();
  // Each small wave runs up the sand and back
  const lap = sin(time.mul(0.9).add(off.mul(0.55)).add(tableNoise(xz.mul(0.11)).x.mul(5.0))).toVar();
  const depth = positionWorld.y.sub(bed.x).add(lap.mul(0.035).mul(smoothstep(12.0, 0.0, off))).toVar();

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
  // The swell lifts the surface itself, near enough to be seen moving
  const calm = (p) => smoothstep(320.0, 90.0, length(p.sub(cameraPosition.xz))).mul(strength);
  const phase = (p, s) => p.x.mul(s.x).add(p.y.mul(s.z)).sub(clock.mul(s.w)).add(s.phase);
  mat.positionNode = Fn(() => {
    const p = positionLocal.add(modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz).xz.toVar(), up = float(0).toVar();
    for (const s of SWELL) up.addAssign(sin(phase(p, s)).mul(s.a));
    return positionLocal.add(vec3(0, up.mul(calm(p)), 0));
  })();
  const lean = Fn(() => {
    const slope = vec2(0).toVar();
    for (const s of SWELL) slope.addAssign(vec2(s.x, s.z).mul(cos(phase(xz, s)).mul(s.a)));
    return slope.mul(calm(xz));
  })().toVar();
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(waves.x.add(lean.x).negate(), 1, waves.y.add(lean.y).negate())));
  mat.maskNode = Fn(() => {
    const d = xz.sub(hullAt).toVar(), along = d.dot(hullWay).div(hullHalf.x).abs(), across = d.x.mul(hullWay.y).sub(d.y.mul(hullWay.x)).abs();
    return across.greaterThan(hullHalf.y.mul(float(1).sub(along.mul(along).mul(along)).max(0)));
  })();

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

  // Rings around the camera that widen outwards: on one huge triangle the depth is so coarse that hulls stand half a metre out
  // of the water, and the swell needs its corners
  const radii = [0], sides = 96;
  for (let r = 1.2; r < 14000; r = Math.max(r + 1.4, r * 1.085)) radii.push(r);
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
  mesh.frustumCulled = false;

  const sea = {
    mesh, tide: 0, strength: 0, time: 0,
    setTide(metres) { sea.tide = tide.value = mesh.position.y = metres; },
    /** How strong the swell is: 0 in the harbour, 1 a fresh breeze out at sea */
    setSwell(s) { sea.strength = strength.value = s; },
    /** Which sea bed lies under the water, as maps of land.js: { x0, z0, size, n, sample(x, z) => [height, metres inland] }; none: Muharraq's */
    setBed(near = null, wide = null) {
      for (const [node, at, bed] of [[fine, fineAt, near], [coarse, coarseAt, wide || (near ? null : home.coarse)]]) {
        const it = bed || (node === fine ? home.fine : home.coarse);
        it.map ||= heightMap(it);
        node.value = it.map;
        at.value.set(it.x0, it.z0, it.size);
      }
    },
    /** Keeps the water out of a hull whose middle is at (x, z) and whose bow points `turn` from +x towards +z; null: no hull */
    setHull(hull) {
      if (!hull) return void hullAt.value.set(1e6, 0);
      hullAt.value.set(hull.x, hull.z);
      hullWay.value.set(Math.cos(hull.turn), Math.sin(hull.turn));
      hullHalf.value.set(hull.length / 2, hull.beam / 2);
    },
    /** The surface at (x, z) now, near the camera */
    heightAt(x, z) {
      let up = 0;
      for (const s of SWELL) up += Math.sin(x * s.x + z * s.z - sea.time * s.w + s.phase) * s.a;
      return sea.tide + up * sea.strength;
    },
    update(dt, camera) {
      sea.time += dt;
      clock.value = sea.time;
      mesh.position.x = camera.position.x;
      mesh.position.z = camera.position.z;
    }
  };
  sea.setBed();
  return sea;
}

export { createSea };
