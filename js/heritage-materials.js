import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, positionWorld, normalWorldGeometry,
  abs, floor, fract, fwidth, max, mix, smoothstep, step
} from 'three/tsl';
import { cityUniforms, filteredPulse, hash2D, shopNightFactor, tableNoise } from './tsl-materials.js';
import { KIND } from './heritage-shapes.js';

// The one material of the historic and religious landmarks (js/landmarks-fateh.js, -fort.js, -riffa.js, -muharraq.js).
// A vertex attribute tells lime plaster, coral stone, domes, wood and the rest apart (KIND in js/heritage-shapes.js), so
// that a landmark is a few draw calls and all of them together one shader:
//   aTint  the colour, and in w how much of the floodlight reaches the point at night
//   aFace  two coordinates in metres, boards, lattice eyes or ribs
//   aKind  the kind, its extra value and how much daylight gets there (rooms and arcades are darker)
// What is painted here settles to its mean as it shrinks below a pixel.

let _built = null;

function heritageMaterial() {
  if (_built) return _built;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'Heritage';
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec2'), more = attribute('aKind', 'vec4');

  const surface = Fn(() => {
    const at = face.toVar(), kind = more.x.mul(255.0).toVar(), extra = more.y.toVar(), shade = more.z.toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar(), wide = max(px.x, px.y).toVar();
    const p = positionWorld.toVar(), normal = normalWorldGeometry.toVar();
    const night = shopNightFactor().toVar();
    // Weather: broad blotches, and finer ones that only tell near by. Along the wall, or over the ground
    const lie = at.add(vec2(p.x.add(p.z).mul(0.002), 0.0)).toVar();
    const blotch = tableNoise(lie.mul(0.13)).toVar(), grain = tableNoise(lie.mul(1.7)).toVar();
    const near = smoothstep(0.5, 0.05, wide).toVar();
    const base = vec3(tint.rgb).toVar(), albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.9).toVar(), flood = float(1.0).toVar();
    const warm = color(0xffc987);

    If(kind.lessThan(KIND.plaster + 0.5), () => {
      // Hand-laid render: soft clouds, the courses of the wall behind it telling through and rain streaks where it is old
      const streak = tableNoise(vec2(at.x.mul(1.1), at.y.mul(0.09))).z.sub(0.5).mul(0.16);
      const course = tableNoise(vec2(at.x.mul(0.5), at.y.mul(2.6))).y.sub(0.5).mul(0.2).mul(smoothstep(0.5, 0.12, px.y));
      const trowel = grain.x.sub(0.5).mul(near).mul(extra.mul(0.12).add(0.05));
      const cloud = blotch.x.sub(0.5).mul(extra.mul(0.13).add(0.06)).add(blotch.w.sub(0.5).mul(0.06));
      albedo.assign(base.mul(cloud.add(streak.add(course).mul(extra)).add(trowel).add(1.0)));
    }).ElseIf(kind.lessThan(KIND.stone + 0.5), () => {
      // Uneven courses about 0.27 m high of blocks of any length, their mortar washed out
      const row = at.y.div(0.27).add(tableNoise(at.mul(0.45)).w.mul(0.9)).toVar(), course = floor(row).toVar();
      const along = at.x.div(0.46).add(hash2D(vec2(course, 3.0)).mul(7.0)).add(tableNoise(vec2(at.x.mul(0.6), course.mul(3.7))).x.mul(1.3)).toVar();
      const block = vec2(floor(along), course).toVar();
      const pr = px.y.div(0.27).toVar(), pa = px.x.div(0.46).toVar();
      const joint = max(filteredPulse(fract(row), 0.0, grain.x.mul(0.1).add(0.05), pr), filteredPulse(fract(along), 0.0, 0.06, pa)).toVar();
      const seen = smoothstep(1.2, 0.3, max(pr, pa)).toVar();
      const tone = hash2D(block.add(11.0)).sub(0.5).mul(seen).mul(0.2);
      const worn = smoothstep(0.62, 0.85, grain.y.mul(0.5).add(blotch.y.mul(0.5)).add(extra.mul(0.12))).mul(near);
      // Patches of the lime that once covered it
      const lime = smoothstep(0.56, 0.7, blotch.z.mul(0.7).add(grain.w.mul(0.3))).mul(extra).toVar();
      const cloud = blotch.x.sub(0.5).mul(0.3).add(grain.z.sub(0.5).mul(0.2).mul(near));
      albedo.assign(base.mul(tone.add(cloud).add(1.0)).mul(float(1.0).sub(joint.mul(float(0.24).mul(float(1.0).sub(lime.mul(0.8))))))
        .mul(float(1.0).sub(worn.mul(0.2))).mul(lime.mul(0.14).add(1.0)));
      rough.assign(0.95);
    }).ElseIf(kind.lessThan(KIND.dome + 0.5), () => {
      const rib = abs(fract(at.x).sub(0.5)).mul(2.0).toVar(); // 1 in the groove between two ribs
      const groove = mix(float(0.12), smoothstep(0.62, 1.0, rib), smoothstep(0.7, 0.2, px.x));
      albedo.assign(base.mul(float(1.0).sub(groove.mul(extra).mul(0.4))).mul(blotch.x.mul(0.07).add(0.965)));
      rough.assign(0.55);
    }).ElseIf(kind.lessThan(KIND.wood + 0.5), () => {
      const board = floor(at.x), gap = filteredPulse(fract(at.x), 0.0, 0.07, px.x);
      const rail = filteredPulse(fract(at.y.mul(1.1)), 0.0, 0.13, px.y.mul(1.1));
      const stud = rail.mul(filteredPulse(fract(at.x.mul(1.0)), 0.4, 0.62, px.x)).mul(near);
      const veins = tableNoise(vec2(at.x.mul(6.0), at.y.mul(0.7))).x.sub(0.5).mul(near).mul(0.3);
      albedo.assign(base.mul(hash2D(vec2(board, 5.0)).mul(0.2).add(0.86).add(veins)).mul(float(1.0).sub(gap.mul(0.55)))
        .mul(rail.mul(0.16).add(1.0)));
      albedo.assign(mix(albedo, color(0x8a7550), stud.mul(0.7)));
      rough.assign(0.7);
    }).ElseIf(kind.lessThan(KIND.window + 0.5), () => {
      // A lattice of small eyes over the dark of a room; its lamps shine through at night
      const q = fract(at), eye = filteredPulse(q.x, 0.16, 1.0, px.x).mul(filteredPulse(q.y, 0.16, 1.0, px.y)).toVar();
      albedo.assign(mix(base, base.mul(0.22), eye.mul(0.9)));
      light.assign(warm.mul(eye).mul(extra).mul(night).mul(blotch.z.mul(0.4).add(0.75)));
      flood.assign(float(1.0).sub(eye));
      rough.assign(mix(float(0.8), float(0.35), eye));
    }).ElseIf(kind.lessThan(KIND.fret + 0.5), () => {
      // Eight-pointed stars between crosses, cut through the plaster
      const q = abs(fract(at).sub(0.5)).toVar(), blur = max(px.x, px.y);
      const square = max(q.x, q.y), diamond = q.x.add(q.y).mul(0.7071), star = max(square.min(diamond.mul(1.08)), float(0.0));
      const hole = smoothstep(float(0.3).add(blur), float(0.3).sub(blur), star).toVar();
      const corner = vec2(0.5).sub(q), cross = corner.x.min(corner.y).max(corner.x.max(corner.y).sub(0.2));
      const cut = mix(max(hole, smoothstep(float(0.06).add(blur), float(0.06).sub(blur), cross)), float(0.36), smoothstep(0.35, 0.8, blur)).toVar();
      albedo.assign(base.mul(float(1.0).sub(cut.mul(extra))));
      light.assign(warm.mul(cut).mul(extra).mul(night).mul(0.7));
      flood.assign(float(1.0).sub(cut.mul(extra)));
    }).ElseIf(kind.lessThan(KIND.paving + 0.5), () => {
      const slab = at.div(1.2).toVar(), ps = px.div(1.2);
      const joint = max(filteredPulse(fract(slab.x), 0.0, 0.025, ps.x), filteredPulse(fract(slab.y), 0.0, 0.025, ps.y));
      const tone = hash2D(floor(slab)).sub(0.5).mul(0.09).mul(smoothstep(0.8, 0.2, max(ps.x, ps.y)));
      albedo.assign(base.mul(tone.add(1.0).add(blotch.x.sub(0.5).mul(0.14))).mul(float(1.0).sub(joint.mul(0.3))));
      rough.assign(0.8);
    }).ElseIf(kind.lessThan(KIND.earth + 0.5), () => {
      const drift = tableNoise(p.xz.mul(0.045)).toVar(), patch = tableNoise(p.xz.mul(0.31)).toVar(), grit = tableNoise(p.xz.mul(4.1)).toVar();
      const close = smoothstep(0.35, 0.05, max(fwidth(p.x), fwidth(p.z))).toVar();
      const loose = float(1.0).sub(extra).toVar(); // paths are trodden smooth
      const tone = drift.x.sub(0.5).mul(0.3).add(patch.x.sub(0.5).mul(0.24)).add(grit.x.sub(0.5).mul(close).mul(0.3)).mul(loose.mul(0.75).add(0.25));
      const stones = smoothstep(0.72, 0.8, grit.y).mul(close).mul(loose);
      const scrub = smoothstep(0.6, 0.86, patch.y.mul(0.55).add(drift.z.mul(0.45))).mul(loose); // dry saltbush
      albedo.assign(base.mul(tone.add(1.0)));
      albedo.assign(mix(albedo, base.mul(1.25), stones.mul(0.5)));
      albedo.assign(mix(albedo, mix(color(0x6d6a45), color(0x7d4a33), grit.z), scrub.mul(0.5).mul(smoothstep(0.35, 0.65, grit.x).mul(0.8).add(0.2))));
      rough.assign(0.97);
    }).ElseIf(kind.lessThan(KIND.lamp + 0.5), () => {
      light.assign(base.mul(mix(float(0.1), float(2.6), night)).mul(extra));
      rough.assign(0.4);
    }).Else(() => {
      const tuft = tableNoise(p.xz.mul(1.3)).x.mul(0.6).add(blotch.y.mul(0.4));
      albedo.assign(mix(base.mul(0.6), base.mul(1.3), tuft));
    });
    // Pale walls in the shade glow with the light off the sunlit ground, less where little daylight gets to
    albedo.mulAssign(shade.mul(0.75).add(0.25));
    light.addAssign(albedo.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(0.3).mul(shade).mul(float(1.0).sub(max(normal.y, 0.0)))
      .mul(step(kind, KIND.fret + 0.5)));
    // Floodlights at night (their reach is worked out where the walls are built)
    light.addAssign(albedo.mul(color(0xffd9a4)).mul(tint.w).mul(1.25).mul(night).mul(flood));
    return mat4(vec4(albedo, rough), vec4(light, 0.0), vec4(0.0), vec4(0.0));
  })().toVar();

  mat.colorNode = surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  _built = mat;
  return mat;
}

export { heritageMaterial };
