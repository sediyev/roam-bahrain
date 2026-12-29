import * as THREE from 'three/webgpu';
import {
  If, abs, cameraPosition, clamp, diffuseColor, dot, exp, float, length, max, min, mix, normalWorld, normalWorldGeometry, output, positionView, positionWorld, pow, property, renderGroup,
  screenUV, sin, smoothstep, texture, uniform, vec2, vec3
} from 'three/tsl';
import { PHONE } from '../stage.js';

// What the water does to everything seen in it: it swallows red first, then green, fills with its own blue-green light, and the waves
// over it draw a moving net of sunlight on whatever lies below. It takes the place of the haze in the air (sky.js asks for it in every
// material, so that going under needs no new shaders). In the air it costs one comparison of a uniform.
//
// The sea bed's own things (bank.js) that are not drawn with the scene's haze ask for the same water by hand: waterLight, haze, veil.

const shared = (value) => uniform(value).setGroup(renderGroup);
const under = shared(0); // 0 in the air, 1 as soon as any part of the picture may be under water
const water = {
  level: shared(0), // the height of the surface over the eyes
  near: shared(0.08), // m from the eye to the picture's near plane: what of it dips below the level sees the water
  clock: shared(0), // s
  gain: shared(1), // how far the eyes have opened to the lesser light
  faint: shared(0), // 0 .. 1: how near one is to the end of the breath: the picture closes in from its edges
  beat: shared(0), // 0 .. 1 .. 0 with every beat of the heart
  sun: shared(new THREE.Vector3(0.08, 0.98, 0.12).normalize()), // towards the sun as it stands seen from below, bent by the surface
  stream: shared(new THREE.Vector2(0, 0)) // m the water has carried the light's pattern along (the current moves the waves too)
};

// By channel, per metre: what a ray of sight loses, and what the daylight loses on its way down. Clear water of the open Gulf, a
// little greener than an ocean's. The eye makes up for part of the red, as a photographer would: the bottom is not all blue
const loss = shared(new THREE.Vector3(0.24, 0.108, 0.092)), sink = shared(new THREE.Vector3(0.084, 0.036, 0.024));
// The water's own light: looking down, straight ahead, up, and towards the sun
const abyss = shared(new THREE.Color(0.008, 0.11, 0.17)), side = shared(new THREE.Color(0.045, 0.44, 0.56)), above = shared(new THREE.Color(0.11, 0.6, 0.74)), beam = shared(new THREE.Color(0.85, 1.5, 1.45));

/** A material may say how much of the flicker it lets go (0 .. 1), as rough hide does: assign it where its colour is worked out */
const steady = property('float', 'steady');
/** And m by which the net of light lies elsewhere on it, as on a bottom seen through water that shimmers (js/spring.js) */
const swims = property('vec2', 'swims');

let _net = null;
/**
 * The nets of light that waves throw: light falling evenly through a wavy surface, gathered where it lands (mean 1, stored as a
 * quarter), in r and g two that have nothing to do with each other. Tiles.
 */
function netTexture() {
  if (_net) return _net;
  const N = 256, M = 768, data = new Uint8Array(N * N * 4), turn = new Float32Array(4096).map((_, i) => Math.sin(i / 4096 * Math.PI * 2));
  let seed = 71;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let channel = 0; channel < 2; channel++) {
    // (long low waves: the light is just drawn together to a line where it lands. Steeper ones fold it over itself, into plates with straight edges)
    const waves = Array.from({ length: 12 }, () => {
      const k = 1.6 + 5 * rand() ** 1.3, way = rand() * Math.PI * 2, x = Math.round(Math.cos(way) * k), y = Math.round(Math.sin(way) * k), l = Math.hypot(x, y) || 1;
      return { x, y, from: Math.floor(rand() * 4096), a: 0.021 / l }; // (how far a crest bends the light aside, in tiles)
    });
    const sum = new Float32Array(N * N);
    for (let j = 0; j < M; j++) {
      for (let i = 0; i < M; i++) {
        const u = i / M, v = j / M;
        let x = u, y = v;
        for (const w of waves) {
          const s = turn[Math.floor((w.x * u + w.y * v + 64) * 4096 + w.from) & 4095] * w.a;
          x += s * w.x;
          y += s * w.y;
        }
        const px = (x + 4) * N - 0.5, py = (y + 4) * N - 0.5, ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
        const a = (iy & 255) * N, b = ((iy + 1) & 255) * N, c = ix & 255, d = (ix + 1) & 255;
        sum[a + c] += (1 - fx) * (1 - fy);
        sum[a + d] += fx * (1 - fy);
        sum[b + c] += (1 - fx) * fy;
        sum[b + d] += fx * fy;
      }
    }
    const mean = M * M / (N * N);
    for (let k = 0; k < N * N; k++) data[k * 4 + channel] = Math.min(255, sum[k] / mean * 64);
  }
  for (let k = 0; k < N * N; k++) data[k * 4 + 3] = 255;
  _net = new THREE.DataTexture(data, N, N);
  _net.wrapS = _net.wrapT = THREE.RepeatWrapping;
  _net.magFilter = THREE.LinearFilter;
  _net.minFilter = THREE.LinearMipmapLinearFilter;
  _net.generateMipmaps = true;
  _net.needsUpdate = true;
  return _net;
}

/** The net of light at p (m on the surface, where the sun's rays that end there came in); blur: levels of the mipmaps. About 1 in the mean */
const net = (p, blur, tile = 1) => {
  const o = p.sub(water.stream).div(tile), t = water.clock;
  // Thin curved lines round soft dark cells: one net, which wavers and is brighter where the lines of the other cross it
  const q = o.add(vec2(sin(o.y.mul(1.9).add(o.x.mul(0.7)).add(t.mul(0.9))), sin(o.x.mul(2.1).sub(o.y.mul(0.6)).sub(t.mul(0.8)))).mul(0.1)).mul(tile).toVar();
  const a = texture(netTexture(), q.div(3.1 * tile).add(vec2(0.021, 0.034).mul(t).div(tile))).level(blur).r;
  const b = texture(netTexture(), vec2(q.x.mul(0.6).sub(q.y.mul(0.8)), q.x.mul(0.8).add(q.y.mul(0.6))).div(4.3 * tile).add(vec2(-0.027, 0.016).mul(t).div(tile))).level(blur).g;
  return a.mul(b.min(0.38).mul(2.6).add(0.35)).mul(4.7);
};

/** Where the sunlight that reaches a point under water has passed the surface */
const entry = (p) => p.xz.add(water.sun.xz.div(water.sun.y).mul(water.level.sub(p.y)));

/** The shafts of sunlight between the eye and what it sees `dist` metres off along dir: brighter and darker than the mean, around 0 */
const shafts = (dir, dist) => {
  const sum = float(0).toVar(), steps = PHONE ? [[2.2, 0.36], [4.8, 0.4], [9.5, 0.34]] : [[1.5, 0.2], [2.8, 0.26], [4.6, 0.28], [7.4, 0.28], [11.5, 0.24], [17, 0.18]];
  for (const [at, weight] of steps) {
    const p = cameraPosition.add(dir.mul(at)).toVar(), deep = water.level.sub(p.y);
    sum.addAssign(net(entry(p), 2.6, 2.6).sub(0.93).mul(weight).mul(smoothstep(at * 0.8, at * 1.15, dist)).mul(smoothstep(-0.1, 0.8, deep)).mul(exp(deep.mul(-0.085))));
  }
  return sum;
};

/** The water's own light in the direction dir, as far as one can see */
const waterLight = (dir) => {
  const up = dir.y, s = max(dot(dir, water.sun), 0).toVar(), deep = max(water.level.sub(cameraPosition.y), 0);
  const c = mix(mix(abyss, side, smoothstep(-1.0, 0.12, up)), above, pow(smoothstep(-0.05, 1.0, up), 1.6)).toVar();
  c.addAssign(beam.mul(pow(s, 7.0).mul(0.3).add(pow(s, 50.0).mul(0.55))));
  return c.mul(exp(sink.mul(deep).mul(-0.75)));
};

/** Something of this colour seen through `dist` metres of water */
const haze = (colour, dist, dir) => {
  const clear = exp(loss.mul(dist).negate()).toVar(), light = waterLight(dir).toVar();
  const s = shafts(dir, dist), sunny = beam.mul(exp(sink.mul(max(water.level.sub(cameraPosition.y), 0)).mul(-0.75))).mul(smoothstep(-0.95, 0.5, dir.y).mul(0.2).add(0.03));
  return max(colour.mul(clear).add(light.mul(vec3(1).sub(clear))).add(sunny.mul(s)), vec3(0));
};

/** What the eyes make of it: the light they have opened to, and the dark that closes in when the breath runs out */
const veil = (colour) => {
  const from = length(screenUV.sub(vec2(0.5, 0.48)).mul(vec2(1.5, 1.7)));
  const shut = smoothstep(water.faint.mul(-1.05).add(1.35), water.faint.mul(-0.62).add(0.62), from).oneMinus().mul(smoothstep(0.0, 0.25, water.faint)).mul(water.beat.mul(0.16).add(0.84));
  const grey = mix(colour, vec3(dot(colour, vec3(0.25, 0.6, 0.15))), water.faint.mul(0.4));
  return grey.mul(shut.oneMinus()).mul(water.gain).mul(water.beat.mul(water.faint).mul(0.22).add(1));
};

/** 1 where the picture looks out from under the surface, 0 above it: the water line that passes over the eyes. dir, dist: to what is seen */
const wet = (dir, dist) => {
  const lens = dir.y.mul(water.near).mul(dist).div(max(positionView.z.negate(), 0.01)), ripple = sin(screenUV.x.mul(9.0).add(water.clock.mul(2.1))).mul(0.004);
  return smoothstep(-0.003, 0.003, water.level.add(ripple).sub(cameraPosition.y).sub(lens));
};

/** air: the picture through the haze; dist: metres to what is seen, dir: the way there */
function throughWater(air, dist, dir) {
  const out = vec3(air).toVar();
  If(under.greaterThan(0.5), () => {
    const deep = max(water.level.sub(positionWorld.y), 0).toVar(), up = normalWorld.y.toVar(), day = exp(sink.mul(deep).negate()).toVar();
    // The sun's part flickers under the net of light, more on what looks up; the deeper, the softer the net
    const sharp = clamp(deep.mul(0.085).add(dist.mul(0.045)), 0.0, 3.0), sky = smoothstep(-0.55, 0.85, up).toVar();
    // (close under the surface it also runs over what stands upright: a boat's side, a man at his rope)
    const shallow = exp(deep.mul(-0.5)).mul(float(1).sub(abs(normalWorldGeometry.y))).toVar(); // (the plain normal: a rough one would tear the net)
    const flicker = mix(float(1), net(entry(positionWorld).add(vec2(deep.mul(shallow).mul(1.6), 0)).add(swims), sharp), smoothstep(0.05, 1.2, deep).mul(sky.mul(0.6).add(0.28)).mul(exp(deep.mul(-0.03))).add(shallow.mul(0.55)).min(1).mul(float(1).sub(steady))).toVar();
    // (on skin the low sun draws no hard edges down here: it comes from all over the surface, and wraps round an arm)
    // (in the sun's own colour, not the water's: the water takes its share on the way down, and brown skin stays warm)
    const wrapped = diffuseColor.rgb.mul(vec3(2.6, 2.0, 1.65)).mul(pow(dot(normalWorld, water.sun).mul(0.5).add(0.5), 1.6)).mul(0.95);
    const lit = mix(output.rgb, wrapped, steady.mul(0.8)).mul(day).mul(flicker).mul(sky.mul(0.86).add(0.14).add(shallow.mul(0.5))).toVar();
    // Light comes from all sides down here, most of it from above, and a little is thrown back by the sand
    lit.addAssign(max(diffuseColor.rgb, vec3(0.05)).add(0.012).mul(mix(abyss, mix(side, above.mul(1.35), max(up, 0)).add(vec3(0.07, 0.02, 0.0)), smoothstep(-1.15, 0.3, up))).mul(day).mul(flicker.mul(0.35).add(0.65)).mul(1.15));
    // The pale bottom shines back at skin from below: without it an arm one looks up along would be black
    lit.addAssign(diffuseColor.rgb.mul(vec3(0.6, 0.5, 0.36)).mul(day).mul(steady).mul(smoothstep(0.55, -0.7, up)));
    // What is near and turns away from the eye takes on the water's own light: the soft rim on an arm, a rope, a shell
    const rim = pow(float(1).sub(abs(dot(normalWorld, dir))), 2.5).mul(exp(dist.mul(-0.55))).mul(sky.mul(0.6).add(0.4));
    lit.addAssign(mix(side, above, sky).mul(day).mul(flicker.mul(0.5).add(0.5)).mul(rim).mul(0.3));
    out.assign(mix(out, veil(haze(lit, dist, dir)), wet(dir, dist)));
  });
  return out;
}

const setUnder = (on) => { under.value = on ? 1 : 0; };

export { netTexture, setUnder, under, throughWater, water, waterLight, haze, veil, wet, net, entry, loss, sink, abyss, side, above, beam, steady, swims };
