import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, positionWorld, normalWorldGeometry,
  abs, floor, fract, fwidth, max, min, mix, sin, smoothstep, step
} from 'three/tsl';
import { cityUniforms, filteredPulse, hash2D, shopNightFactor, tableNoise } from './tsl-materials.js';
import { photoSurface, photoNormal } from './photo-surface.js';

// The material of the Al Fateh Grand Mosque (js/landmarks-fateh.js): cut stone in fine courses, merlons, lattices of stars,
// the straps of the great dome and the paving of the forecourt. It reads the attributes js/heritage-shapes.js writes, but
// is a shader of its own: what the mosque alone needs would only have made that of the forts longer, and a phone in one
// part of the country translates the one it stands before.
//   aTint  the colour, and in w how much of the floodlight reaches the point at night
//   aFace  two coordinates in metres, or as FACE says
//   aKind  the kind (FACE), its extra value and how much daylight gets there
// What is painted here settles to its mean as it shrinks below a pixel.

const FACE = {
  stone: 0, // ashlar, in metres along and up
  plain: 1, // painted courses, marble, iron, doors; extra: how glossy
  crest: 2, // pairs of hollows along a parapet: pairs across, 0 to 1 up; extra: 1 for red niches, 0 between corbels
  lattice: 3, // stars and crosses cut through stone: stars across and up; extra: how bright inside at night
  dome: 4, // the great dome: straps round it, metres up its curve
  pavers: 5, // blocks with mauve bands, in metres from the crossing of two bands
  lamp: 6 // shines at night, as bright as extra says; amber glass by day
};
const STRAPS = 24; // of the great dome
const ROUND = 78; // metres round its widest part
const NET = 4.9; // metres up its curve where the straps split into the net of lobes
const BANDS = 6.45; // metres between the bands of the forecourt

let _built = null;

function fatehMaterial() {
  if (_built) return _built;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'Fateh';
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec2'), more = attribute('aKind', 'vec4');
  // The grain of the stone, where the device is given it
  const isStone = step(more.x.mul(255.0), FACE.stone + 0.5);
  const grain = photoSurface('plaster', 0.4)?.toVar();
  if (grain) mat.normalNode = photoNormal(grain, isStone.mul(0.7));

  const surface = Fn(() => {
    const at = face.toVar(), kind = more.x.mul(255.0).toVar(), extra = more.y.toVar(), shade = more.z.toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar(), blur = max(px.x, px.y).toVar();
    const p = positionWorld.toVar(), normal = normalWorldGeometry.toVar(), night = shopNightFactor().toVar();
    const base = vec3(tint.rgb).toVar(), albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.88).toVar(), flood = float(1.0).toVar();
    const blotch = tableNoise(at.mul(0.13).add(vec2(p.x.add(p.z).mul(0.002), 0.0))).toVar();

    If(kind.lessThan(FACE.stone + 0.5), () => {
      // Blocks of 1.1 by 0.55 m in running bond, hardly told apart, with hairline joints; faint runs of dust and a worn foot
      const row = at.y.div(0.55).toVar(), course = floor(row).toVar(), along = at.x.div(1.1).add(course.mul(0.5)).toVar();
      const size = px.div(vec2(1.1, 0.55)).toVar(), seen = smoothstep(0.7, 0.15, max(size.x, size.y)).toVar();
      const joint = max(filteredPulse(fract(row), 0.0, 0.028, size.y), filteredPulse(fract(along), 0.0, 0.014, size.x));
      const tone = hash2D(vec2(floor(along), course)).sub(0.5).mul(seen).mul(0.09);
      const runs = tableNoise(vec2(at.x.mul(0.9), at.y.mul(0.07))).y.sub(0.5).mul(0.09);
      const foot = smoothstep(1.6, 0.0, p.y.sub(0.2)).mul(blotch.z).mul(0.16);
      const worn = tone.add(runs).add(blotch.x.sub(0.5).mul(0.12)).sub(foot).add(1.0);
      albedo.assign(base.mul(worn).mul(float(1.0).sub(joint.mul(0.2))));
      if (grain) albedo.mulAssign(grain.w);
    }).ElseIf(kind.lessThan(FACE.plain + 0.5), () => {
      rough.assign(mix(float(0.9), float(0.3), extra));
    }).ElseIf(kind.lessThan(FACE.crest + 0.5), () => {
      const x = fract(at.x), niches = filteredPulse(x, 0.12, 0.47, px.x).add(filteredPulse(x, 0.55, 0.9, px.x));
      const niche = niches.mul(filteredPulse(at.y, 0.1, 0.9, px.y));
      albedo.assign(base.mul(mix(vec3(1.0), mix(vec3(0.5, 0.42, 0.35), vec3(0.38, 0.17, 0.17), extra), niche)));
    }).ElseIf(kind.lessThan(FACE.lattice + 0.5), () => {
      // Eight-pointed stars that touch, crosses between them and an octagon in each: straps over the dark of a hall
      const q = abs(fract(at).sub(0.5)).toVar(), square = max(q.x, q.y).toVar(), slant = q.x.add(q.y).mul(0.7071).toVar();
      const line = min(abs(min(square, slant).sub(0.345)), abs(max(square, slant).sub(0.17)));
      const strap = mix(smoothstep(float(0.05).add(blur.mul(0.6)), float(0.05).sub(blur.mul(0.6)), line), float(0.42),
        smoothstep(0.25, 0.6, blur)).toVar();
      albedo.assign(base.mul(mix(float(0.06), float(1.0), strap)));
      light.assign(color(0xffc987).mul(float(1.0).sub(strap)).mul(extra).mul(night).mul(blotch.z.mul(0.4).add(0.75)));
      flood.assign(strap);
      rough.assign(mix(float(0.35), float(0.85), strap));
    }).ElseIf(kind.lessThan(FACE.dome + 0.5), () => {
      // Straps run down from the crown between two grooves half a metre apart. Lower down they end in rows of pointed lobes
      const girth = max(normal.xz.length(), 0.05).mul(ROUND / STRAPS).toVar(); // metres from strap to strap
      const strap = abs(abs(fract(at.x).sub(0.5)).mul(girth).sub(0.25));
      const x = abs(fract(at.x.mul(2.0)).sub(0.5)).mul(2.0), y = abs(fract(at.y.sub(NET).div(4.0)).sub(0.5)).mul(2.0);
      const lobe = abs(x.sub(smoothstep(0.0, 1.0, y).add(sin(y.mul(Math.PI * 4)).mul(0.09))));
      const inNet = step(at.y, NET).toVar(), away = mix(strap, lobe.mul(girth).mul(0.25), inNet);
      const w = max(px.x.mul(girth), px.y.mul(0.4)).mul(0.7).toVar();
      const groove = smoothstep(float(0.055).add(w), float(0.055).sub(w).max(0.0), away).mul(smoothstep(0.5, 0.05, w));
      albedo.assign(base.mul(float(1.0).sub(groove.mul(0.5)).sub(inNet.mul(0.05))).mul(blotch.x.mul(0.08).add(0.96)));
      rough.assign(0.6);
    }).ElseIf(kind.lessThan(FACE.pavers + 0.5), () => {
      // Interlocking blocks: the long sides of the rows run in a zigzag
      const zigzag = abs(fract(at.x.div(0.22)).sub(0.5)).mul(0.24);
      const row = at.y.div(0.12).add(zigzag).toVar(), along = at.x.div(0.24).add(floor(row).mul(0.5)).toVar();
      const small = blur.div(0.12).toVar();
      const joint = max(filteredPulse(fract(row), 0.0, 0.11, small), filteredPulse(fract(along), 0.0, 0.06, small)).mul(0.3);
      const tone = hash2D(vec2(floor(along), floor(row))).sub(0.5).mul(smoothstep(0.7, 0.2, small)).mul(0.14);
      const grid = at.div(BANDS).toVar(), fine = px.div(BANDS).toVar();
      const band = max(filteredPulse(fract(grid.x), 0.0, 0.085, fine.x), filteredPulse(fract(grid.y), 0.0, 0.085, fine.y));
      albedo.assign(mix(base, base.mul(vec3(0.8, 0.65, 0.76)), band)
        .mul(tone.add(blotch.x.sub(0.5).mul(0.16)).add(1.0)).mul(float(1.0).sub(joint)));
    }).Else(() => {
      light.assign(base.mul(mix(float(0.12), float(2.6), night)).mul(extra));
      rough.assign(0.35);
    });
    // Where little daylight gets to it is darker, and pale walls in the shade glow with the light off the sunlit ground
    albedo.mulAssign(shade.mul(0.8).add(0.2));
    const upright = float(1.0).sub(max(normal.y, 0.0)).mul(step(kind, FACE.dome + 0.5));
    light.addAssign(albedo.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(0.3).mul(shade).mul(upright));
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

export { FACE, STRAPS, BANDS, fatehMaterial };
