import * as THREE from 'three/webgpu';
import {
  Fn, If, cameraPosition, clamp, cos, cross, depthToViewZ, diffuseColor, dot, exp, float, floor, fract, getViewPosition, interleavedGradientNoise, length, max, min, mix, mrt, negateOnBackSide, normalView, normalViewGeometry, normalize, output, pow, rtt, screenCoordinate, sin, smoothstep,
  sqrt, uniform, uv, vec2, vec3, vec4
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { sunArrives, sunAt } from './cascades.js';
import { FILL } from './sky.js';
import { throughCovers } from '../covers.js';
import { under } from './underwater.js';

// What only computers get, between the scene and the picture (engine/picture.js). The scene writes down, beside its light, which way
// each point faces, its own colour and how much of the sun falls on it. From these four pictures come
//
//   bounce    the light that sunlit sand and walls throw into the shade beside them, in their colour, and the shade in corners, under
//             eaves and between things that stand close, which takes away light of the sky but none of the sun's
//   contact   the thin shadow right where a foot, a basket or a rope touches the ground, too small for a shadow map
//   air       the sun in the dust: shafts between the houses and under the mats, with the shadows of what stands in them
//   lens      what is nearer or further than what one looks at is out of focus, where a chapter asks for it: tale.lens({ focus, blur })
//
// Each can fade out and then costs nothing (set()); no shader is built again for it. engine/stage.js turns them off where a computer
// cannot keep up. No picture is mixed with the ones before it: people, cloth and water move in their shaders, and it would smear.

const STEPS = 14, DEEP = 9, SEE = 75; // steps along a ray through the dust, m of dust over the ground (sky.js), m that are looked through
const TAPS = 26; // of the lens

function createFine({ renderer, camera, scenePass, sky }) {
  // Transparent decals blend into these by their alpha, so that the surface underneath keeps its own. (In the last number stands how much
  // of the sun does not arrive: so what one sees through water or smoke blends into it as well, and counts as in the shade)
  const matter = Fn((_, builder) => vec4(clamp(diffuseColor.rgb, 0, 1), builder.material.transparent ? output.a : clamp(sunArrives.oneMinus(), 0, 1)))();
  // (which way it faces with only a third of its grain and prints: a footprint is no valley that takes away the sky; and towards the eye
  // where one sees the back of it, as in a room or under a mat, which would else count as covered)
  const layers = mrt({ output, normal: normalize(mix(negateOnBackSide(normalViewGeometry), normalView, 0.35)), matter });
  layers.setBlendMode('normal', new THREE.BlendMode(THREE.MaterialBlending));
  layers.setBlendMode('matter', new THREE.BlendMode(THREE.MaterialBlending));
  scenePass.setMRT(layers);
  scenePass.getTexture('matter').type = THREE.UnsignedByteType;
  const light = scenePass.getTextureNode('output'), depth = scenePass.getTextureNode('depth'), normal = scenePass.getTextureNode('normal'), own = scenePass.getTextureNode('matter');

  const { sunLight } = sky, shadow = sunLight.shadow;
  const near = uniform(camera.near), far = uniform(camera.far), unproject = uniform(camera.projectionMatrixInverse), project = uniform(camera.projectionMatrix), toWorld = uniform(camera.matrixWorld);
  const sunView = uniform(new THREE.Vector3(0, 1, 0)), sunWorld = uniform(new THREE.Vector3(0, 1, 0)), sunColor = uniform(new THREE.Color()), dust = uniform(0), murk = uniform(0.007); // (what the air or the water swallows of all this, for each metre)
  const amount = { bounce: uniform(1), contact: uniform(1), air: uniform(1), lens: uniform(0) }, wanted = { bounce: 1, contact: 1, air: 1, lens: 0 };
  const strength = uniform(1); // of the light thrown back
  const shafts = uniform(3); // how much more of the sun the dust shows between shadows than the haze over the open ground reckons with
  const placeAt = (at, d) => getViewPosition(at, d, unproject);

  // Light thrown back, and shade
  const gi = ssgi(light, depth, normal, camera);
  gi.sliceCount.value = 2;
  gi.stepCount.value = 8;
  gi.radius.value = 9; // (a share of the picture, not metres: 9 is about a quarter of its width)
  gi.expFactor.value = 1.6;
  gi.thickness.value = 1.2;
  gi.giIntensity.value = 6.5;
  gi.aoIntensity.value = 1.4;
  gi.useTemporalFiltering = false;
  const able = renderer.hasFeature('rg11b10ufloat-renderable'); // (what it draws into; hardly any computer is without)
  // (one point in a hundred hits a small flame and would be a spark on the wall: none is brighter than the brightest beside it)
  const rough = rtt(able ? Fn(() => {
    const at = uv(), light = gi.getGINode(), step = vec2(1).div(vec2(light.size())), beside = (x, y) => light.sample(at.add(step.mul(vec2(x, y)))).rgb;
    return vec4(min(light.sample(at).rgb, max(max(beside(1, 0), beside(-1, 0)), max(beside(0, 1), beside(0, -1)))), gi.getAONode().r);
  })() : vec4(0, 0, 0, 1));
  const smooth = denoise(rough, { depth, normal, camera, alpha: true });

  // The sun in the dust
  const march = Fn(() => {
    const at = uv(), d = depth.sample(at).r, end = placeAt(at, d).toVar(), long = min(length(end), SEE).toVar(), way = toWorld.mul(vec4(normalize(end), 0)).xyz.toVar();
    const jitter = interleavedGradientNoise(screenCoordinate.xy).toVar(), sum = float(0).toVar(), forward = normalize(end).z.negate();
    for (let i = 0; i < STEPS; i++) {
      const s = float(i).add(jitter).div(STEPS).toVar(), t = s.pow(1.7).mul(long).toVar(), p = cameraPosition.add(way.mul(t)).toVar();
      const piece = s.pow(0.7).mul(1.7 / STEPS).mul(long), thick = exp(max(p.y, 0).div(-DEEP));
      const lit = sunAt(shadow, p, t.mul(forward)).mul(throughCovers(float(1), p));
      sum.addAssign(lit.mul(thick).mul(piece).mul(exp(t.mul(dust).mul(-1))));
    }
    const c = dot(way, sunWorld), g = 0.62, k = float(1 + g * g).sub(c.mul(2 * g)), phase = float((1 - g * g) / (4 * Math.PI)).div(k.mul(sqrt(k))).mul(0.8).add(0.016);
    // (against the sun it would lay white over all: it nears the brightness the sky may have there, and the sky itself has its haze already)
    const air = sunColor.mul(sum.mul(dust).mul(phase).mul(shafts)).mul(d.greaterThan(0.99999).select(0.35, 1)).toVar(), peak = max(max(air.r, air.g), air.b);
    return vec4(air.div(peak.div(sky.uGlare.mul(0.8)).add(1)), depthToViewZ(d, near, far, camera));
  })();
  const beams = rtt(march);
  const airy = rtt(Fn(() => {
    const at = uv(), step = vec2(1).div(vec2(beams.size())), here = beams.sample(at).toVar(), sum = here.rgb.mul(1.4).toVar(), all = float(1.4).toVar();
    for (let y = -2; y <= 2; y++) {
      for (let x = -2; x <= 2; x++) {
        if (!x && !y) continue;
        const other = beams.sample(at.add(step.mul(vec2(x, y)))), w = exp(other.a.sub(here.a).abs().div(here.a.abs().mul(0.06).add(0.2)).negate()).toVar();
        sum.addAssign(other.rgb.mul(w));
        all.addAssign(w);
      }
    }
    return vec4(sum.div(all), 1);
  })());

  // Right where things touch: a short way towards the sun through the picture's own depth
  const contactAt = Fn(([place, dist, facing]) => {
    const out = float(1).toVar(), N = 12, long = dist.mul(0.05).add(0.015).min(0.7).toVar(), jitter = interleavedGradientNoise(screenCoordinate.xy).toVar();
    for (let i = 0; i < N; i++) {
      const s = float(i).add(jitter).add(0.15).div(N).toVar(), p = place.add(sunView.mul(long.mul(s))).toVar(), q = project.mul(vec4(p, 1)).toVar(), at = q.xy.div(q.w).mul(vec2(0.5, -0.5)).add(0.5);
      const there = placeAt(at, depth.sample(at).r).toVar(), front = there.z.sub(p.z).toVar(); // how far in front of the ray the picture is there
      // (and it has to stand out of the surface itself: flat sand far away, a point of which is half a metre deep, must not shade itself)
      const above = smoothstep(dist.mul(0.0006).add(0.002), dist.mul(0.0018).add(0.008), dot(there.sub(place), facing));
      const hit = smoothstep(dist.mul(0.0012).add(0.002), dist.mul(0.0024).add(0.005), front).mul(smoothstep(long, long.mul(0.6), front)).mul(above);
      out.assign(min(out, float(1).sub(hit.mul(float(1).sub(s.mul(s))).mul(0.82))));
    }
    return out;
  });

  const color = rtt(Fn(() => {
    const at = uv(), all = light.sample(at).rgb.toVar(), d = depth.sample(at).r.toVar(), place = placeAt(at, d).toVar(), dist = length(place).toVar();
    If(d.lessThan(1), () => {
      const mine = own.sample(at).toVar(), falls = mine.a.oneMinus().toVar(), clear = exp(dist.mul(murk.negate())).toVar();
      // (some light gets everywhere: without the sun nothing is quite black)
      const sun = min(mine.rgb.mul(sunColor).mul(falls).mul(clear.div(Math.PI)), all.mul(0.88)).toVar(), rest = all.sub(sun).toVar();
      If(falls.greaterThan(0.01).and(dist.lessThan(45)).and(amount.contact.greaterThan(0)), () => {
        // How the surface lies there, from the nearer of the two points beside it each way: across the edge of a chin or a fold it would be nonsense, and leave a row of black dots
        const step = vec2(1).div(vec2(light.size())).toVar(), beside = (x, y) => { const q = at.add(step.mul(vec2(x, y))); return placeAt(q, depth.sample(q).r).toVar(); };
        const towards = (a, b) => a.z.sub(place.z).abs().lessThan(b.z.sub(place.z).abs()).select(place.sub(a), b.sub(place));
        const across = cross(towards(beside(-1, 0), beside(1, 0)), towards(beside(0, -1), beside(0, 1))).toVar(), facing = normalize(across).mul(dot(across, place).greaterThan(0).select(-1, 1)).toVar();
        sun.mulAssign(mix(1, contactAt(place, dist, facing), amount.contact.mul(smoothstep(45, 25, dist))));
      });
      // (it is worked out for every second point only: taken from the four beside this one, and from those above all that are as far
      // away as it is, or clothes get a pale line round them where they stand before a wall)
      const every = smooth.getTextureNode(), size = vec2(every.size()).toVar(), cell = at.mul(size).sub(0.5).toVar(), corner = floor(cell).toVar(), part = fract(cell).toVar();
      const thrown = vec4(0).toVar(), whole = float(0).toVar(), away = place.z.negate().toVar();
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const q = corner.add(vec2(x + 0.5, y + 0.5)).div(size).toVar(), off = depthToViewZ(depth.sample(q).r, near, far, camera).add(away).abs().div(away);
        const w = (x ? part.x : part.x.oneMinus()).mul(y ? part.y : part.y.oneMinus()).add(0.02).div(off.mul(25).add(0.15)).toVar();
        thrown.addAssign(every.sample(q).mul(w));
        whole.addAssign(w);
      }
      thrown.divAssign(whole);
      rest.mulAssign(mix(1, thrown.a, amount.bounce.mul(clear)));
      rest.addAssign(thrown.rgb.mul(mine.rgb).mul(amount.bounce.mul(strength).mul(clear)));
      all.assign(sun.add(rest));
    });
    all.addAssign(airy.sample(at).rgb.mul(amount.air));
    return vec4(max(all, 0), 1);
  })());

  // The lens: how blurred a point is, as a share of the picture's height; in front of what one looks at it is negative
  // (and never much more than the chapter asks for: whoever stands right before the camera is to stay a person)
  const focus = uniform(3), blur = uniform(0), tall = uniform(1);
  const spread = (z) => clamp(float(1).sub(focus.div(max(z, 0.05))).mul(blur), blur.mul(-1.2), 0.014).mul(amount.lens).mul(z.lessThan(500).select(1, 0)); // (stars stay points)
  const zAt = (at) => depthToViewZ(depth.sample(at).r, near, far, camera).negate();
  const half = rtt(Fn(() => vec4(min(color.sample(uv()).rgb, vec3(12)), spread(zAt(uv()))))());
  const lens = rtt(Fn(() => {
    const at = uv(), here = half.sample(at).toVar(), sum = here.rgb.toVar(), all = float(1).toVar(), front = float(0).toVar(), turn = interleavedGradientNoise(screenCoordinate.xy).mul(6.283).toVar();
    const reach = max(here.a.abs(), 0.009).toVar();
    for (let i = 0; i < TAPS; i++) {
      const r = Math.sqrt((i + 0.5) / TAPS), a = turn.add(i * 2.39996), far = reach.mul(r), o = half.sample(at.add(vec2(cos(a).div(tall), sin(a)).mul(far))).toVar();
      // (what is sharp behind must not run into what is blurred before it, nor the other way round)
      const wide = o.a.lessThan(0).select(o.a.negate(), min(o.a, max(here.a, 0))), w = smoothstep(far.mul(0.75), far.mul(1.05).add(0.0004), wide.add(0.0003)).toVar();
      sum.addAssign(o.rgb.mul(w));
      all.addAssign(w);
      front.addAssign(o.a.lessThan(-0.001).select(w, 0));
    }
    return vec4(sum.div(all), front.div(TAPS).mul(2.2).min(1));
  })());
  /** Laid over the sharp picture at its full size */
  const through = (sharp) => Fn(() => {
    const out = vec3(sharp.rgb).toVar();
    If(amount.lens.greaterThan(0), () => {
      const soft = lens.sample(uv()).toVar();
      out.assign(mix(out, soft.rgb, max(smoothstep(0.0009, 0.0036, spread(zAt(uv())).abs()), soft.a)));
    });
    return vec4(out, 1);
  })();

  let fresh = 3; // pictures in which all of them are drawn, wanted or not: so that every shader is built while one waits for the first chapter
  let small = false;
  const running = { bounce: [rough, smooth], air: [beams, airy], lens: [half, lens], contact: [] };
  return {
    color, through, amount, strength, shafts, gi,
    setScale(scale) {
      gi.resolutionScale = 0.5 * scale;
      rough.setResolutionScale(0.5 * scale);
      beams.setResolutionScale(0.5 * scale);
      airy.setResolutionScale(0.5 * scale);
      color.setResolutionScale(scale);
      half.setResolutionScale(0.5);
      lens.setResolutionScale(0.5);
    },
    /** Turns one of them on or off, with a short fade */
    set(name, on) { wanted[name] = on ? 1 : 0; },
    /** focus: m to what is sharp; blur: how open the lens is, 0 .. 1; plain: no light thrown back, for things as small as a pearl. Without anything: all sharp */
    lens({ focus: at = null, blur: much = 0, plain = false } = {}) {
      small = plain;
      if (small) amount.bounce.value = 0; // (at once: a chapter asks for it in the dark)
      wanted.lens = much > 0 ? 1 : 0;
      if (at) focus.value = at;
      if (much) blur.value = much * 0.012;
    },
    update(dt) {
      near.value = camera.near;
      far.value = camera.far;
      tall.value = camera.aspect;
      sunWorld.value.copy(sunLight.position).normalize();
      sunView.value.copy(sunWorld.value).transformDirection(camera.matrixWorldInverse);
      sunColor.value.copy(sunLight.color).multiplyScalar(sunLight.intensity);
      // (so near that a hand fills the picture, things are not as thick as walls: else it shades the deck half a metre behind it)
      const scale = wanted.lens ? Math.min(1, focus.value / 2.5) : 1;
      gi.thickness.value = 1.2 * scale;
      gi.radius.value = 9 * scale;
      murk.value = under.value ? 0.2 : 0.007;
      dust.value = under.value ? 0 : sky.uDust.value; // (under water the shafts are engine/underwater.js's)
      for (const [name, u] of Object.entries(amount)) {
        const to = name === 'air' && dust.value * sunLight.intensity === 0 || (name === 'bounce' && small) ? 0 : wanted[name];
        if (name === 'lens') u.value = to; // (the chapters open and close it softly themselves)
        else if (u.value !== to) u.value = to > u.value ? Math.min(to, u.value + dt * 2.5) : Math.max(to, u.value - dt * 2.5);
        for (const node of running[name]) node.autoUpdate = u.value > 0 || fresh > 0;
      }
      if (fresh) fresh--;
      sky.fill = 1 - (1 - FILL) * amount.bounce.value;
      sky.hemiLight.intensity = sky.hemi * sky.fill;
      sky.uShine.value = sky.shine * (1 - amount.air.value); // (what the haze reckons without shadows)
    }
  };
}

export { createFine };
