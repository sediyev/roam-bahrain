import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, uv, texture, time, positionWorld, normalWorldGeometry,
  cameraPosition,
  abs, clamp, dot, exp2, floor, fract, fwidth, max, min, mix, normalize, pow, reflect, sin, smoothstep, step
} from 'three/tsl';
import { cityUniforms, filteredPulse, hash2D, shopNightFactor, tableNoise, transparentEffectMRT } from './tsl-materials.js';
import { WATER_LEVEL } from './city-config.js';

// The materials of Marassi Al Bahrain (js/marassi.js): one for everything built, one for the sand, one for the lettering.
//
// The built one tells its surfaces apart by a vertex attribute, so that a whole district is a handful of draw calls:
//   aTint  the colour, and in w how much of the floodlight reaches the face at night
//   aFace  two coordinates that count panes, bays, bars or metres and storeys, the kind of surface (SURFACE) and one
//          value more: how open a fret is, how brightly a shop is lit, the share of coloured panels
// What is painted here settles to its mean as it shrinks below a pixel.

const SURFACE = {
  render: 0, // rendered walls, stone, plain metal
  fret: 1, // white panels cut to a key pattern over dark glass, 16 units wide each; w: how open
  glass: 2, // shop windows and glazed roofs: panes across, storeys up; w: how bright inside
  rooms: 3, // the set-back wall of a flat or hotel room behind its balcony: bays across, storeys up
  facade: 4, // a whole front with its balconies on one plane, for the distance; w: share of coloured panels
  slats: 5, // upright slats of timber or gilt metal
  rail: 6, // glass balustrade
  decks: 7, // the open levels of a car park: bays across, levels up
  roof: 8, // roofs and terraces, in metres
  cars: 9, // the car park's top deck, in metres
  plant: 10, // planting
  pool: 11, // water
  lamp: 12 // shines at night
};
const FRET_PANEL = 16; // bars across a panel

// The openings of the fret: courses three units high, cut into blocks four units wide that are shifted against each other
// from course to course; in most of them one upright slot stands among level ones. Wide at the foot of a panel, they get
// shorter, narrower and fewer towards its top. px: the pixel's footprint
const fretOpening = Fn(([at, open, px]) => {
  const course = floor(at.y.div(3.0)).toVar();
  const x = at.x.add(floor(hash2D(vec2(course, 7.3)).mul(4.0))).toVar();
  const block = floor(x.div(4.0)).toVar();
  const p = vec2(x.sub(block.mul(4.0)), at.y.sub(course.mul(3.0))).toVar();
  const upright = floor(hash2D(vec2(block, course.add(31.0))).mul(4.7)).toVar(); // its place in the block; 4: none
  const standing = step(abs(p.x.sub(upright).sub(0.5)), 0.5).toVar(), beyond = step(upright.add(1.0), p.x).toVar();
  const start = mix(vec2(beyond.mul(upright.add(1.0)), floor(p.y)), vec2(upright, 0.0), standing).toVar();
  const size = mix(vec2(mix(upright, float(3.0).sub(upright), beyond), 1.0), vec2(1.0, 3.0), standing).toVar();
  const q = p.sub(start).toVar();
  const bar = mix(float(0.42), float(0.17), open).toVar();
  const end = min(mix(float(1.1), float(0.17), open), max(size.x, size.y).mul(0.5).sub(0.3)).toVar();
  const lo = mix(vec2(end, bar), vec2(bar, end), standing).toVar();
  const hi = size.sub(lo);
  const half = max(px.mul(0.5), vec2(0.001)).toVar();
  const cover = max(min(q.add(half), hi).sub(max(q.sub(half), lo)), vec2(0.0)).div(half.mul(2.0)).toVar();
  const share = min(open.mul(1.5).add(0.2), 1.0).toVar();
  const cut = step(hash2D(vec2(block.mul(5.0).add(start.x), course.mul(3.0).add(start.y))), share);
  const near = min(cover.x, 1.0).mul(min(cover.y, 1.0)).mul(cut);
  const mean = float(1.0).sub(bar.mul(2.0)).mul(float(1.0).sub(end.mul(0.75))).mul(share);
  return mix(near, mean, smoothstep(0.45, 1.1, max(px.x, px.y)));
}).setLayout({
  name: 'marassiFret', type: 'float',
  inputs: [{ name: 'at', type: 'vec2' }, { name: 'open', type: 'float' }, { name: 'px', type: 'vec2' }]
});

let _built = null;

/** The material of everything built */
function marassiMaterial() {
  if (_built) return _built;
  const mat = new THREE.MeshStandardNodeMaterial();
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec4');

  const surface = Fn(() => {
    const at = face.xy.toVar(), kind = face.z.toVar(), extra = face.w.toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar();
    const wide = max(px.x, px.y).toVar();
    const cell = floor(at).toVar(), q = fract(at).toVar();
    const night = shopNightFactor().toVar(), glow = cityUniforms.uInteriorGlow.toVar();
    const p = positionWorld.toVar(), normal = normalWorldGeometry.toVar();
    const blotch = tableNoise(vec2(p.x.add(p.z.mul(0.37)), p.y.mul(0.8).add(p.z)).mul(0.11)).toVar();

    const base = vec3(tint.rgb).toVar();
    const albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.85).toVar(), metal = float(0.0).toVar(), flood = float(1.0).toVar();

    // Glass mirrors the sky it faces (the environment adds its share through the metalness)
    const toEye = normalize(cameraPosition.sub(p)).toVar();
    const fresnel = pow(float(1.0).sub(clamp(abs(dot(toEye, normal)), 0.0, 1.0)), 4.0).toVar();
    const up = reflect(toEye.negate(), normal).y;
    const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, clamp(up.mul(1.3).add(0.1), 0.0, 1.0)).toVar();
    const pane = (deep, share = 0.1) => mix(deep, sky, fresnel.mul(0.7).add(share));
    const white = color(0xe6dfd0), warm = color(0xffc987);

    // Rooms: a glazed door as wide as most of the bay, curtains half drawn in some, lit in about a third at night
    const rooms = (wall, shade) => {
      const dice = hash2D(cell.add(17.3)).toVar(), dice2 = hash2D(cell.add(vec2(5.1, 91.7))).toVar();
      const seen = smoothstep(0.9, 0.35, wide).toVar(); // single rooms still tell
      const door = filteredPulse(q.x, 0.08, 0.84, px.x).mul(filteredPulse(q.y, 0.03, 0.8, px.y)).toVar();
      const frame = filteredPulse(q.x, 0.44, 0.475, px.x).mul(door);
      const curtain = mix(float(0.3), step(q.x, dice2.mul(0.7).add(0.1)).mul(step(dice, 0.6)), seen).toVar();
      const inside = mix(color(0x20282c), color(0xb9ad98), curtain.mul(0.7));
      const lit = mix(float(0.25), step(0.74, hash2D(cell.add(41.9))), seen);
      const tone = mix(warm, color(0xffe7c4), dice2);
      albedo.assign(mix(wall, pane(inside, 0.08), door).mul(shade).mul(float(1.0).sub(frame.mul(0.4))));
      light.assign(tone.mul(door).mul(lit).mul(curtain.mul(0.5).add(0.5)).mul(night.mul(0.85)));
      rough.assign(mix(float(0.85), float(0.2), door));
      metal.assign(door.mul(0.35));
      return door;
    };

    If(kind.lessThan(SURFACE.render + 0.5), () => {
      albedo.assign(base.mul(blotch.x.mul(0.1).add(0.94)).mul(mix(float(0.86), float(1.0), smoothstep(0.0, 1.4, p.y))));
      // White walls in the shade glow with the light off the sunlit ground
      light.assign(base.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(0.34)
        .mul(float(1.0).sub(max(normal.y, 0.0))));
    }).ElseIf(kind.lessThan(SURFACE.fret + 0.5), () => {
      const panel = floor(at.x.div(FRET_PANEL)).toVar();
      const open = clamp(extra, 0.0, 1.0);
      const joint = filteredPulse(fract(at.x.div(FRET_PANEL)), 0.0, 0.012, px.x.div(FRET_PANEL));
      const hole = fretOpening(at, open, px).toVar();
      // Behind most panels lies dark glass, behind others the wall itself
      const walled = step(hash2D(vec2(panel, 3.7)), 0.34).toVar();
      const behind = mix(pane(color(0x17222b), 0.05), color(0x9c8f78).mul(0.7), walled);
      albedo.assign(mix(base.mul(blotch.x.mul(0.07).add(0.95)), behind, hole).mul(float(1.0).sub(joint.mul(0.45))));
      light.assign(warm.mul(hole).mul(mix(float(1.5), float(0.75), walled)).mul(night)
        .add(base.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(0.28).mul(float(1.0).sub(hole))));
      flood.assign(float(1.0).sub(hole));
      rough.assign(mix(float(0.7), float(0.3), hole));
    }).ElseIf(kind.lessThan(SURFACE.glass + 0.5), () => {
      const frame = max(filteredPulse(q.x, 0.0, 0.05, px.x), filteredPulse(q.y, 0.0, 0.07, px.y)).toVar();
      const shop = floor(at.x.mul(0.34)).toVar(), goods = hash2D(vec2(shop, 9.1)).toVar(), tone = hash2D(cell.add(3.7)).toVar();
      // What stands in a shop's window, and the lamps along its ceiling
      const thing = floor(at.x.mul(2.0)), aside = abs(fract(at.x.mul(2.0)).sub(0.5)).toVar();
      const height = hash2D(vec2(thing, cell.y.add(4.0))).mul(0.24).add(0.16).sub(aside.mul(aside).mul(0.5)).toVar();
      const near = smoothstep(0.6, 0.2, px.x.mul(2.0)).mul(step(0.9, extra)).toVar();
      const figure = smoothstep(height, height.sub(0.03), q.y).mul(smoothstep(0.42, 0.34, aside)).mul(step(hash2D(vec2(thing, 2.6)), 0.42));
      const stands = mix(smoothstep(0.55, 0.05, q.y).mul(0.4), figure.mul(0.45), near).toVar();
      const inside = mix(mix(color(0x6c6256), color(0x4d5a5e), goods), color(0x2a2724), stands.mul(0.8));
      const deep = mix(base.mul(tone.mul(0.25).add(0.8)), inside, extra.mul(0.6));
      albedo.assign(mix(pane(deep, 0.14), color(0xb9b2a4), frame.mul(0.8)));
      const lamps = smoothstep(0.78, 0.96, q.y).mul(0.7);
      light.assign(mix(warm, color(0xffe9cf), goods).mul(goods.mul(0.35).add(0.4)).mul(extra)
        .mul(float(1.0).sub(stands.mul(0.75))).mul(smoothstep(-0.2, 0.9, q.y).mul(0.6).add(0.5).add(lamps))
        .mul(float(1.0).sub(frame.mul(0.9))).mul(night.add(0.04)));
      rough.assign(0.14);
      metal.assign(float(0.45).mul(float(1.0).sub(frame)));
    }).ElseIf(kind.lessThan(SURFACE.rooms + 0.5), () => {
      // Darker under the slab above, where the sky doesn't reach
      const deep = smoothstep(1.05, 0.35, q.y).mul(0.3).add(0.62);
      rooms(base, mix(deep, float(0.8), smoothstep(0.35, 0.8, px.y)));
    }).ElseIf(kind.lessThan(SURFACE.facade + 0.5), () => {
      rooms(white, float(0.7));
      const fin = filteredPulse(fract(at.x.mul(0.5)), 0.0, 0.035, px.x.mul(0.5));
      const slab = filteredPulse(q.y, 0.0, 0.1, px.y).toVar();
      const rail = filteredPulse(q.y, 0.1, 0.4, px.y).toVar();
      const half = at.x.mul(2.4), column = floor(half);
      const there = mix(step(hash2D(vec2(column, cell.y.add(63.0))), extra), extra, smoothstep(0.35, 0.8, px.x.mul(2.4)));
      const panel = there.mul(float(1.0).sub(slab)).toVar();
      albedo.assign(mix(albedo, pane(color(0x8fa09f), 0.25), rail.mul(0.8)));
      albedo.assign(mix(albedo, mix(base, white, step(0.5, hash2D(vec2(column, 5.0))).mul(0.85)), panel));
      // Seen from the side, the fins and slabs hide what lies behind them
      const aside = smoothstep(0.75, 0.15, abs(dot(toEye, normal))).mul(0.6);
      albedo.assign(mix(albedo, white, max(max(slab, fin), aside)));
      light.mulAssign(float(1.0).sub(rail.mul(0.35)).mul(float(1.0).sub(slab)).mul(float(1.0).sub(panel.mul(0.8))));
      rough.assign(mix(rough, float(0.75), max(slab, panel)));
      metal.mulAssign(float(1.0).sub(max(slab, panel)));
      flood.assign(max(max(slab, panel), aside).mul(0.75).add(0.25));
    }).ElseIf(kind.lessThan(SURFACE.slats + 0.5), () => {
      const slat = filteredPulse(q.x, 0.0, 0.62, px.x);
      albedo.assign(mix(base.mul(0.3), base.mul(hash2D(vec2(cell.x, 1.0)).mul(0.24).add(0.88)), slat));
      light.assign(base.mul(slat).mul(cityUniforms.uCanyonBounce).mul(0.12));
      rough.assign(0.6);
    }).ElseIf(kind.lessThan(SURFACE.rail + 0.5), () => {
      const top = filteredPulse(clamp(at.y, 0.0, 0.999), 0.94, 1.0, px.y);
      const post = filteredPulse(q.x, 0.0, 0.03, px.x);
      albedo.assign(mix(pane(base, 0.22), color(0xc9c4b8), max(top, post.mul(0.6))));
      light.assign(warm.mul(night).mul(0.15));
      rough.assign(0.15);
      metal.assign(0.3);
    }).ElseIf(kind.lessThan(SURFACE.decks + 0.5), () => {
      const edge = filteredPulse(q.y, 0.0, 0.38, px.y).toVar();
      const pillar = filteredPulse(q.x, 0.0, 0.06, px.x).toVar();
      const solid = max(edge, pillar).toVar();
      // Car roofs just over the edge, and the lamps under the ceiling at night
      const car = filteredPulse(q.y, 0.38, 0.55, px.y).mul(filteredPulse(fract(at.x.mul(3.0)), 0.12, 0.88, px.x.mul(3.0)))
        .mul(step(hash2D(vec2(floor(at.x.mul(3.0)), cell.y)), 0.7));
      const paint = mix(color(0x8c8c8a), color(0x4c5154), hash2D(vec2(floor(at.x.mul(3.0)), cell.y.add(9.0))));
      albedo.assign(mix(mix(color(0x2f2d2a), paint.mul(0.55), car), base, solid));
      const lamp = filteredPulse(q.y, 0.78, 0.92, px.y).mul(filteredPulse(fract(at.x.mul(2.0)), 0.3, 0.7, px.x.mul(2.0)));
      light.assign(color(0xfff1d6).mul(night).mul(lamp.mul(1.3).add(0.22)).mul(float(1.0).sub(solid)));
      flood.assign(solid);
    }).ElseIf(kind.lessThan(SURFACE.roof + 0.5), () => {
      const joint = max(filteredPulse(fract(at.x.div(6.0)), 0.0, 0.012, px.x.div(6.0)),
        filteredPulse(fract(at.y.div(6.0)), 0.0, 0.012, px.y.div(6.0)));
      albedo.assign(base.mul(blotch.x.mul(0.2).add(blotch.y.mul(0.12)).add(0.82)).mul(float(1.0).sub(joint.mul(0.3))));
    }).ElseIf(kind.lessThan(SURFACE.cars + 0.5), () => {
      // Rows of bays 2.5 m wide either side of an aisle, two thirds of them taken
      const row = at.y.div(16.5).toVar(), across = fract(row).mul(16.5).toVar();
      const back = step(8.25, across).toVar(), deep = mix(across, float(16.5).sub(across), back).toVar(); // from the row's edge
      const bay = at.x.div(2.5).toVar(), id = vec2(floor(bay), floor(row).mul(2.0).add(back)).toVar();
      const x = fract(bay).mul(2.5).toVar();
      const line = filteredPulse(fract(bay), 0.0, 0.05, px.x.div(2.5)).mul(step(deep, 5.0));
      const dice = hash2D(id.add(23.0)).toVar();
      const inBay = step(0.3, x).mul(step(x, 2.2)).mul(step(0.35, deep)).mul(step(deep, 4.8)).toVar();
      const parked = inBay.mul(step(dice, 0.66)).mul(float(1.0).sub(smoothstep(1.5, 4.0, wide))).toVar();
      const glassy = max(step(1.3, deep).mul(step(deep, 1.8)), step(3.4, deep).mul(step(deep, 3.8)));
      const paint = mix(mix(color(0xe9e8e4), color(0x9b9c9c), step(0.36, dice)), color(0x2a2d31), step(0.52, dice));
      const ground = base.mul(blotch.x.mul(0.25).add(0.82));
      albedo.assign(mix(mix(ground, color(0xe3dfd2), line.mul(0.7)), mix(paint, color(0x1d2226), glassy), parked));
    }).ElseIf(kind.lessThan(SURFACE.plant + 0.5), () => {
      const tuft = tableNoise(p.xz.mul(0.9)).x.mul(0.6).add(blotch.y.mul(0.4));
      albedo.assign(mix(base.mul(0.55), base.mul(1.35), tuft));
      rough.assign(0.95);
    }).ElseIf(kind.lessThan(SURFACE.pool + 0.5), () => {
      const drift = time.mul(0.35);
      const wave = tableNoise(at.mul(1.7).add(drift)).x.add(tableNoise(at.mul(2.9).sub(drift)).y).mul(0.5).toVar();
      const net = smoothstep(0.09, 0.0, abs(wave.sub(0.5))).mul(smoothstep(0.5, 0.1, wide));
      albedo.assign(pane(base.mul(net.mul(0.5).add(0.9)), 0.06));
      light.assign(base.mul(night).mul(net.mul(0.7).add(0.55)));
      rough.assign(0.12);
    }).Else(() => {
      light.assign(base.mul(mix(float(0.1), extra, night)));
      rough.assign(0.4);
    });
    // Floodlights on what is painted white, from the ground up
    light.addAssign(base.mul(color(0xffe2b8)).mul(tint.w).mul(night).mul(flood).mul(exp2(p.y.div(-9.0)).mul(0.85).add(0.3))
      .mul(step(kind, SURFACE.lamp - 0.5)));
    return mat4(vec4(albedo, rough), vec4(light, metal), vec4(glow, 0.0, 0.0, 0.0), vec4(0.0));
  })().toVar();

  mat.colorNode = surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  mat.metalnessNode = surface.element(1).w;
  _built = mat;
  return mat;
}

let _sand = null;

/**
 * The beach where it runs into the sea: pale sand like that of the flat ground behind it, darker where the waves wet it,
 * with a line of foam that comes and goes.
 */
function sandMaterial() {
  if (_sand) return _sand;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0 });
  const p = positionWorld;
  const surface = Fn(() => {
    const drift = tableNoise(p.xz.mul(0.019)).toVar(), blotch = tableNoise(p.xz.mul(0.37)).toVar();
    const grain = tableNoise(p.xz.mul(2.3)).toVar(), pixel = max(fwidth(p.x), fwidth(p.z)).toVar();
    const grit = mix(tableNoise(p.xz.mul(17.0)).x, float(0.5), smoothstep(0.012, 0.04, pixel)).toVar();
    const tone = smoothstep(0.34, 0.66, drift.x.mul(0.5).add(blotch.x.mul(0.2)).add(grain.x.mul(0.2)).add(grit.mul(0.1)));
    const dry = mix(color(0xc6b594), color(0xded0b2), tone).mul(grain.y.mul(0.12).add(0.87)).mul(grit.mul(0.16).add(0.98));
    // A swell every eleven seconds or so, not everywhere at once
    const run = sin(time.mul(0.57).add(drift.y.mul(9.0)).add(p.x.add(p.z).mul(0.021))).mul(0.5).add(0.5);
    const line = float(WATER_LEVEL + 0.06).add(run.mul(0.26)).add(blotch.z.mul(0.09)).toVar();
    const y = p.y.toVar(), blur = max(fwidth(y), 0.004).toVar();
    const wet = smoothstep(WATER_LEVEL + 0.62, WATER_LEVEL + 0.3, y.add(blotch.y.mul(0.16))).toVar();
    const under = smoothstep(line.add(blur), line.sub(blur), y).toVar(); // the thin sheet of the wave on the sand
    const foam = smoothstep(line.add(0.012).add(blur), line, y).mul(smoothstep(line.sub(0.075).sub(blur), line, y))
      .mul(smoothstep(0.25, 0.6, grain.z)).toVar();
    const sheet = mix(dry.mul(mix(vec3(1.0), vec3(0.6, 0.57, 0.53), wet)), color(0x8d9f93), under.mul(0.45));
    return vec4(mix(sheet, color(0xeeece4), foam.mul(0.8)), mix(float(0.95), float(0.28), max(wet.mul(0.7), under)));
  })().toVar();
  mat.colorNode = surface.xyz;
  mat.roughnessNode = surface.w;
  return (_sand = mat);
}

// The mall's name in plain letters, one line each in Arabic and English
const SIGN = { width: 1024, height: 256, ratio: 8 }; // ratio: of one line
const ARABIC_FACE = '"Noto Kufi Arabic", "Geeza Pro", "Segoe UI", Tahoma, "Noto Sans Arabic", "DejaVu Sans", Arial, sans-serif';
const LATIN_FACE = '"Avenir Next", "Segoe UI", "Helvetica Neue", Arial, "Liberation Sans", sans-serif';

let _sign = null;

/** The letters over the entrances: dark bronze by day, lit from inside at night. uv.y 0.5 .. 1: Arabic, 0 .. 0.5: English */
function signMaterial() {
  if (_sign) return _sign;
  const canvas = document.createElement('canvas');
  canvas.width = SIGN.width;
  canvas.height = SIGN.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, SIGN.width, SIGN.height);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const line = (text, rtl, y, size) => {
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.font = `${rtl ? 700 : 500} ${size}px ${rtl ? ARABIC_FACE : LATIN_FACE}`;
    ctx.fillText(text, SIGN.width / 2, y, SIGN.width - 40);
  };
  line('مراسي جاليريا', true, 62, 92);
  line('Marassi Galleria', false, 194, 104);
  const map = new THREE.CanvasTexture(canvas);
  map.anisotropy = 8;
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.5, metalness: 0.2, transparent: true, depthWrite: false });
  mat.mrtNode = transparentEffectMRT;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = mat.polygonOffsetUnits = -2;
  const ink = texture(map, uv()).r;
  mat.colorNode = color(0x4a3b2a);
  mat.opacityNode = smoothstep(0.2, 0.65, ink);
  mat.emissiveNode = color(0xffe9c8).mul(shopNightFactor()).mul(1.7);
  return (_sign = mat);
}

export { SURFACE, FRET_PANEL, SIGN, marassiMaterial, sandMaterial, signMaterial };
