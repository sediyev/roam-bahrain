import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, cameraViewMatrix, normalWorldGeometry,
  abs, floor, fract, fwidth, length, max, min, mix, normalize, sign, smoothstep
} from 'three/tsl';
import { photoSurface } from './photo-surface.js';
import { cityUniforms, filteredPulse, shopNightFactor, tableCell, tableNoise } from './tsl-materials.js';
import { KIND } from './heritage-shapes.js';

// The material of the Bahrain Fort (js/landmarks-fort.js): coral stone laid in mortar, the lime render left on it, dug
// earth and rubble. It reads the same attributes as js/heritage-materials.js, but knows only the few kinds the fort
// has, in more detail, and lays the photographed grain of coral stone (js/photo-surface.js) over all of it. So its
// shader is no longer than the other, and the other landmarks do not pay for the fort's stones.
//   stone  extra: how much of the render is left (0 .. 1); the face coordinates are metres, or more where stones are small
//   plaster  extra: how rough and weathered; 0 for ropes, iron and the like, which stay plain
//   earth  extra: 1 on paths; where it stands steep it is rubble

const COURSE = 0.29, STONE = 0.42; // metres: how high the courses are and how long the stones, on average
let _built = null;

function fortMaterial() {
  if (_built) return _built;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'Fort';
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec2'), more = attribute('aKind', 'vec4');

  const surface = Fn(() => {
    const at = face.toVar(), kind = more.x.mul(255.0).toVar(), extra = more.y.toVar(), shade = more.z.toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar(), wide = max(px.x, px.y).toVar();
    const normal = normalWorldGeometry.toVar(), night = shopNightFactor().toVar();
    const photo = photoSurface('coral', 1, at)?.toVar();
    const near = smoothstep(0.3, 0.03, wide).toVar();
    // Three sizes of unevenness: metres, a step, a hand
    const broad = tableNoise(at.mul(vec2(0.17, 0.11))).toVar(), mid = tableNoise(at.mul(0.83)).toVar();
    const fine = tableNoise(at.mul(3.7)).toVar();
    const base = vec3(tint.rgb).toVar(), albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.93).toVar(), flood = float(1.0).toVar();
    const grain = float(0.0).toVar(),
      relief = vec2(0.0).toVar(); // how much of the photograph, and the slope of the stones

    If(kind.lessThan(KIND.plaster + 0.5), () => {
      const cloud = broad.x.sub(0.5).mul(0.3).add(mid.y.sub(0.5).mul(0.22)).add(fine.x.sub(0.5).mul(0.2).mul(near));
      const run = smoothstep(0.55, 0.9, broad.w).mul(mid.z).mul(0.2);
      albedo.assign(base.mul(cloud.sub(run).mul(extra).add(1.0)));
      grain.assign(extra.mul(0.7));
    }).ElseIf(kind.lessThan(KIND.stone + 0.5), () => {
      // The broken top of a wall is rubble: stones with dark gaps between them, and no render
      const top = smoothstep(0.35, 0.7, normal.y).toVar();
      // Courses of uneven height, nearly level, and stones of uneven length, rounded by the weather
      const lift = tableNoise(vec2(at.x.mul(0.05), at.y.mul(1.7))).toVar();
      const row = at.y.add(mid.x.sub(0.5).mul(0.11)).add(fine.x.sub(0.5).mul(0.05)).div(COURSE).add(lift.x.mul(1.3)).toVar();
      const course = floor(row).toVar(), v = fract(row).toVar();
      const long = tableNoise(vec2(at.x.mul(0.9), course.mul(3.7))).toVar();
      const run = at.x.add(fine.y.sub(0.5).mul(0.07)).div(STONE).add(course.mul(0.617)).add(long.x.mul(0.75)).toVar();
      const u = fract(run).toVar(), stone = tableCell(vec2(floor(run), course)).toVar();
      const blur = vec2(px.x.div(STONE), px.y.div(COURSE)).toVar(),
        seen = smoothstep(1.1, 0.35, max(blur.x, blur.y)).toVar();
      // How far in from the edge of the stone, a rectangle with round corners, in metres up to `round`
      const round = 0.09, gap = fine.z.mul(0.06).add(0.01).add(top.mul(0.02)), soft = max(wide, float(0.025));
      const edge = max(float(round).sub(vec2(min(u, u.oneMinus()).mul(STONE), min(v, v.oneMinus()).mul(COURSE))),
        0.0).toVar();
      const away = max(length(edge), 1e-4).toVar();
      const block = smoothstep(gap.mul(0.5), gap.add(soft), float(round).sub(away)).toVar();
      const heap = smoothstep(0.52, 0.4, fine.y.mul(0.65).add(mid.y.mul(0.35))); // no courses on top, but a heap
      const joint = mix(float(0.42), mix(block.oneMinus(), heap, top), seen).toVar();
      // The render that is left: whole fields of it, its edge frayed along the stones
      const left = broad.x.mul(0.62).add(mid.z.mul(0.24)).add(fine.w.mul(0.14)).add(extra.sub(0.5).mul(0.5));
      const render = smoothstep(0.5, 0.64, left).mul(top.oneMinus()).toVar(), bare = render.oneMinus().toVar();
      const tone = mix(stone.x, fine.x, top).sub(0.5).mul(0.58).mul(seen).add(broad.y.sub(0.5).mul(0.42)).add(mid.w.sub(0.5).mul(0.24)).toVar();
      // (one stone in four is a darker, browner one)
      const stones = base.mul(mix(vec3(1.0), vec3(0.74, 0.66, 0.58),
        smoothstep(0.68, 0.9, stone.y).mul(top.oneMinus()).mul(seen.mul(0.75).add(0.25))))
        .mul(tone.add(1.0));
      // Pale mortar, washed out in places: there the joints are dark, as where a stone is gone
      const washed = max(smoothstep(0.5, 0.68, broad.z.mul(0.55).add(mid.x.mul(0.45))), top).toVar();
      const mortar = base.mul(mix(vec3(1.2, 1.2, 1.19), vec3(0.6, 0.55, 0.5), washed));
      const lost = smoothstep(0.955, 0.965, stone.w).mul(seen).mul(block).mul(top.oneMinus());
      const wall = mix(mix(stones, mortar, joint.mul(near.mul(0.3).add(0.65))), base.mul(0.3), lost.mul(0.85));
      const lime = base.mul(vec3(1.13, 1.06, 0.99)).mul(tone.mul(0.6).add(1.0)).mul(joint.mul(-0.1).add(1.0));
      albedo.assign(mix(wall, lime, render));
      relief.assign(edge.div(away).mul(vec2(sign(u.sub(0.5)), sign(v.sub(0.5)))).mul(smoothstep(0.02, 0.08, away))
        .mul(bare.mul(0.8).add(0.1)).mul(seen).mul(top.oneMinus()).mul(0.45));
      grain.assign(bare.mul(0.45).add(0.4));
    }).ElseIf(kind.lessThan(KIND.wood + 0.5), () => {
      const plank = filteredPulse(fract(at.x), 0.0, 0.07, px.x);
      albedo.assign(base.mul(mid.x.sub(0.5).mul(0.3).add(1.0)).mul(float(1.0).sub(plank.mul(0.55))));
      rough.assign(0.75);
    }).ElseIf(kind.lessThan(KIND.earth + 0.5), () => {
      const loose = extra.oneMinus().toVar(), steep = smoothstep(0.86, 0.5, abs(normal.y)).toVar();
      const drift = broad.x.sub(0.5).mul(0.34).add(mid.x.sub(0.5).mul(0.4)).add(fine.x.sub(0.5).mul(near).mul(0.44));
      // Pebbles with their shadows, stones and hollows where the ground was cut, dry saltbush on the flat
      const pebble = smoothstep(0.7, 0.78, fine.y).mul(near).toVar(), under = smoothstep(0.3, 0.2, fine.y).mul(near);
      const hollow = smoothstep(0.52, 0.32, mid.y.mul(0.55).add(fine.z.mul(0.45))).mul(steep).toVar();
      const bush = smoothstep(0.6, 0.72, broad.w.mul(0.6).add(mid.w.mul(0.4))).mul(smoothstep(0.48, 0.7,
        fine.w)).mul(loose)
        .mul(steep.oneMinus());
      albedo.assign(base.mul(drift.mul(loose.mul(0.8).add(0.2)).add(1.0)).mul(steep.mul(-0.12).add(1.0)));
      albedo.mulAssign(pebble.mul(0.24).sub(under.mul(0.34)).mul(loose.mul(0.8).add(0.2)).add(1.0));
      albedo.mulAssign(hollow.mul(-0.4).add(1.0));
      albedo.assign(mix(albedo, mix(color(0x8a4f2f), color(0x7b7448), mid.z), bush.mul(0.7)));
      grain.assign(loose.mul(0.75).add(steep.mul(0.25)).add(0.1));
      rough.assign(0.97);
    }).Else(() => { // lamps
      light.assign(base.mul(mix(float(0.1), float(2.6), night)).mul(extra));
      rough.assign(0.4);
    });
    // (a few steps away the photograph is only unrest, which would hide the stones)
    grain.mulAssign(smoothstep(0.024, 0.003, wide).mul(0.7).add(0.2));
    if (photo) albedo.mulAssign(mix(float(1.0), photo.w, grain.mul(0.7)));
    // Walls in the shade glow with the light off the sunlit ground, less where little daylight gets to
    albedo.mulAssign(shade.mul(0.8).add(0.2));
    light.addAssign(albedo.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(0.3).mul(shade)
      .mul(float(1.0).sub(max(normal.y, 0.0))));
    // Floodlights at night (their reach is worked out where the walls are built)
    light.addAssign(albedo.mul(color(0xffd9a4)).mul(tint.w).mul(1.25).mul(night).mul(flood));
    // The slope: that of the stones (along the wall and up it) and of the photograph
    const along = vec3(normal.z.negate(), 0.0, normal.x);
    const slope = along.mul(relief.x).add(vec3(0.0, relief.y, 0.0))
      .add(vec3(relief.x, 0.0, relief.y).mul(smoothstep(0.6, 0.95, normal.y))).toVar();
    if (photo) slope.subAssign(photo.xyz.mul(grain).mul(1.3));
    return mat4(vec4(albedo, rough), vec4(light, 0.0), vec4(slope, 0.0), vec4(0.0));
  })().toVar();

  mat.colorNode = surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  // (photoNormal() of js/photo-surface.js with the slope of the stones, which phones get too)
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(normalWorldGeometry.add(surface.element(2).xyz), 0.0)).xyz);
  _built = mat;
  return mat;
}

export { fortMaterial };
