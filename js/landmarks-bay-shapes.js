import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, time, positionWorld, normalWorldGeometry, cameraPosition,
  abs, clamp, dot, floor, fract, fwidth, max, min, mix, mod, normalize, pow, reflect, smoothstep, step
} from 'three/tsl';
import { cityUniforms, filteredPulse, hash2D, shopNightFactor, tableNoise } from './tsl-materials.js';
import { photoSurface, photoNormal } from './photo-surface.js';
import { Faces } from './marassi-shapes.js';

// What the landmarks of the waterfront (js/landmarks-bay.js, -arcapita.js, -lagoon.js) are drawn with: a frame to place a
// plan in, flat and smooth faces in one geometry, and the one material they all share.
//
// The material tells its surfaces apart by a vertex attribute, like the one of Marassi:
//   aTint  the colour, and in w how much of the floodlight reaches the face at night
//   aFace  two coordinates that count panels, panes or bands across and storeys up, the kind of surface (SURFACE) and
//          one value more, see there
// What is painted here settles to its mean as it shrinks below a pixel.

const SURFACE = {
  plain: 0, // render, concrete, painted metal
  stone: 1, // slabs of stone; w: how much they differ from each other
  gold: 2, // sheets of coloured metal; w: how much they differ
  glass: 3, // storeys of panes behind a floor edge; w: share of the rooms lit at night, above 2.5 all of them
  curtain: 3.3, // the same as one smooth sheet, its panes parted by thin dark lines only; the bluer, the better a mirror
  foyer: 4, // a tall glass wall with a timber one behind it: panes across, 0 .. 1 up; w: how bright inside
  weave: 5, // bands woven over and under each other, one band per unit; w: their width as a share of it
  water: 6, // pools, in metres
  green: 7, // planting
  lamp: 8 // shines at night; w: how bright
};

/** A plan turned by `turn` about (x, z): u runs along (cos, sin), v along (-sin, cos) */
function frame(x, z, turn) {
  const cs = Math.cos(turn), sn = Math.sin(turn);
  const at = (u, v) => ({ x: x + u * cs - v * sn, z: z + u * sn + v * cs });
  return {
    x, z, turn, at,
    /** Flat lists u, v, u, v ... -> an outline that runs the way Faces wants it, its outside to the left */
    ring(flat) {
      const out = [];
      let area = 0;
      for (let i = 0; i < flat.length; i += 2) {
        const j = (i + 2) % flat.length;
        area += flat[i] * flat[j + 1] - flat[j] * flat[i + 1];
        out.push(at(flat[i], flat[i + 1]));
      }
      return area < 0 ? out.reverse() : out;
    }
  };
}

class BayFaces extends Faces {
  constructor(centre) {
    super(centre);
    this.beam = null; // share of the floodlight that reaches a height, or null for all of it
  }

  add(corners, n, surface, at = null, extras = null) {
    const from = this.position.length / 3;
    super.add(corners, n, surface, at, extras);
    if (!this.beam) return;
    for (let i = from; i < this.position.length / 3; i++) this.tint[i * 4 + 3] *= this.beam(this.position[i * 3 + 1]);
  }

  /** How many corners there are by now, for shade() */
  get corners() { return this.position.length / 3; }

  /** Takes light off the faces added since there were `from` corners; `left`: the share left at each corner, in turn */
  shade(from, left) {
    for (let i = from; i < this.corners; i++) {
      for (let k = 0; k < 3; k++) this.tint[i * 4 + k] *= left[(i - from) % left.length];
    }
  }

  /** A piece of a curved face, with a normal of its own at each corner */
  patch(corners, normals, surface, at = null) {
    const from = this.normal.length, mean = [0, 1, 2].map((k) => normals.reduce((sum, n) => sum + n[k], 0));
    this.add(corners, mean, surface, at);
    normals.forEach((n, i) => n.forEach((value, k) => { this.normal[from + i * 3 + k] = value; }));
  }

  /** The walls of an outline up through the heights `ys`, with its panels counted `w` across and `h` up */
  walls(ring, ys, surface, w = 1, h = 1) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const across = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / w));
      for (let k = 0; k + 1 < ys.length; k++) {
        this.wall(a, b, ys[k], ys[k + 1], surface, { at: [0, across, ys[k] / h, ys[k + 1] / h] });
      }
    }
  }

  /** A round post with `sides` faces, without its ends */
  post(x, z, r, y0, y1, surface, sides = 8) {
    const p = Array.from({ length: sides }, (_, i) => [Math.cos(i / sides * Math.PI * 2), Math.sin(i / sides * Math.PI * 2)]);
    for (let i = 0; i < sides; i++) {
      const a = p[i], b = p[(i + 1) % sides];
      this.patch([[a, y0], [b, y0], [b, y1], [a, y1]].map(([d, y]) => [x + d[0] * r, y, z + d[1] * r]),
        [a, b, b, a].map((d) => [d[0], 0, d[1]]), surface);
    }
  }
}

let _material = null;

/** The material of everything in these modules */
function bayMaterial() {
  if (_material) return _material;
  const mat = new THREE.MeshStandardNodeMaterial();
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec4');

  const surface = Fn(() => {
    const at = face.xy.toVar(), kind = face.z.toVar(), extra = face.w.toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar(), wide = max(px.x, px.y).toVar();
    const cell = floor(at).toVar(), q = fract(at).toVar();
    const night = shopNightFactor().toVar();
    const p = positionWorld.toVar(), normal = normalWorldGeometry.toVar();
    const blotch = tableNoise(vec2(p.x.add(p.z.mul(0.37)), p.y.mul(0.8).add(p.z)).mul(0.11)).toVar();
    const dice = hash2D(cell.add(11.7)).toVar(), single = smoothstep(1.0, 0.4, wide).toVar(); // panels that still tell

    const base = vec3(tint.rgb).toVar();
    const albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.82).toVar(), metal = float(0.0).toVar(), flood = float(1.0).toVar();
    // Pale walls in the shade glow with the light off the sunlit ground
    const bounce = base.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(0.3)
      .mul(float(1.0).sub(max(normal.y, 0.0))).toVar();

    // Glass mirrors the sky or, where it leans over, the ground (the environment adds its share through the metalness)
    const toEye = normalize(cameraPosition.sub(p)).toVar();
    const fresnel = pow(float(1.0).sub(clamp(abs(dot(toEye, normal)), 0.0, 1.0)), 4.0).toVar();
    const sheer = step(abs(kind.sub(SURFACE.curtain)), 0.1).toVar(); // (its panes hang a little differently each)
    const up = reflect(toEye.negate(), normal).y.add(dice.sub(0.5).mul(single).mul(sheer).mul(0.09)).toVar();
    const sky = mix(mix(cityUniforms.uSkyHorizonColor.mul(0.42), cityUniforms.uSkyHorizonColor, smoothstep(-0.12, 0.02, up)),
      cityUniforms.uSkyTopColor, clamp(up.mul(1.4), 0.0, 1.0)).toVar();
    const warm = color(0xffc987);

    If(kind.lessThan(SURFACE.plain + 0.5), () => {
      albedo.assign(base.mul(blotch.x.mul(0.1).add(0.94)));
      light.assign(bounce);
    }).ElseIf(kind.lessThan(SURFACE.stone + 0.5), () => {
      // Courses in running bond; the grain of the stone stands upright, and where stones differ much, some are stained
      const x = at.x.add(mod(cell.y, 2.0).mul(0.5)).toVar(), own = hash2D(vec2(floor(x), cell.y.add(11.7))).toVar();
      const grain = tableNoise(vec2(p.x.add(p.z).mul(2.1), p.y.mul(0.35))).toVar();
      const tone = mix(float(0.5), own, single).sub(0.5).mul(extra).mul(0.3).add(1.0);
      const stain = mix(float(0.45), own, single).mul(grain.y).mul(blotch.z.add(0.4)).mul(extra).mul(extra).toVar();
      const joint = max(filteredPulse(fract(x), 0.0, 0.03, px.x), filteredPulse(q.y, 0.0, 0.045, px.y));
      albedo.assign(base.mul(tone).mul(grain.x.mul(0.1).add(blotch.x.mul(0.08)).add(0.91))
        .mul(mix(vec3(1.0), vec3(0.62, 0.48, 0.36), stain)).mul(float(1.0).sub(joint.mul(0.26))));
      light.assign(bounce);
      rough.assign(0.74);
    }).ElseIf(kind.lessThan(SURFACE.gold + 0.5), () => {
      const joints = max(filteredPulse(q.x, 0.0, 0.03, px.x), filteredPulse(q.y, 0.0, 0.03, px.y));
      const tone = mix(float(0.5), dice, single).sub(0.5).mul(extra).toVar();
      albedo.assign(base.mul(tone.mul(0.5).add(1.0)).mul(float(1.0).sub(joints.mul(0.55))));
      light.assign(bounce.mul(0.8));
      rough.assign(tone.mul(0.25).add(0.4));
      metal.assign(0.72);
    }).ElseIf(kind.lessThan(SURFACE.glass + 0.5), () => {
      const edge = filteredPulse(q.y, 0.0, mix(float(0.17), float(0.06), sheer), px.y).toVar();
      const mullion = filteredPulse(q.x, 0.0, 0.06, px.x).toVar();
      const deep = base.mul(mix(float(0.5), dice, single).mul(0.3).add(0.85));
      const mirror = mix(float(0.2), min(base.z.add(0.14), 0.55), sheer);
      const pane = mix(deep, sky, fresnel.mul(mix(float(0.7), float(0.45), sheer)).add(mirror));
      const line = mix(base.mul(1.25).add(0.05), base.mul(0.3), sheer);
      albedo.assign(mix(mix(pane, base.mul(0.5), mullion.mul(0.6)), line, edge.mul(0.75)));
      // Some floors work late; rooms merge into their mean
      const share = extra.mul(hash2D(vec2(cell.y, 7.1)).mul(1.2).add(0.4));
      const lit = mix(min(extra, 1.0), step(hash2D(vec2(floor(at.x.mul(0.5)), cell.y.add(41.3))), share), single);
      light.assign(mix(warm, color(0xe4ecff), hash2D(vec2(cell.y, 19.4)).mul(0.7)).mul(lit).mul(dice.mul(0.4).add(0.5))
        .mul(float(1.0).sub(max(edge, mullion))).mul(night));
      rough.assign(mix(float(0.13), float(0.5), edge));
      metal.assign(mix(float(0.55), float(0.7), sheer).mul(float(1.0).sub(edge)));
      flood.assign(edge.mul(float(1.0).sub(sheer)));
    }).ElseIf(kind.lessThan(SURFACE.foyer + 0.5), () => {
      // Clear glass on glass fins, with two joints across. Behind it a timber wall that curves back and forth, so its
      // lamps light it unevenly; more lamps in the ceiling
      const fin = filteredPulse(q.x, 0.0, 0.04, px.x).toVar();
      const across = max(filteredPulse(at.y, 0.38, 0.388, px.y), filteredPulse(at.y, 0.71, 0.718, px.y)).toVar();
      const slat = at.x.mul(3.0), slats = filteredPulse(fract(slat), 0.0, 0.72, px.x.mul(3.0)).mul(0.35).add(0.65);
      const bend = tableNoise(vec2(at.x.mul(0.21), 0.5)).x.toVar();
      const timber = mix(color(0x8a5c38), color(0xb98d61), hash2D(vec2(floor(slat), 3.0)).mul(0.6)).mul(slats).toVar();
      const inside = timber.mul(smoothstep(0.02, 0.1, at.y)).mul(bend.mul(1.1).add(0.25)).toVar();
      const lamps = filteredPulse(at.y, 0.93, 0.965, px.y).mul(filteredPulse(q.x, 0.38, 0.62, px.x));
      // It mirrors the bright horizon under the roof's edge, higher up the dim roof itself; each pane a little differently
      const under = mix(sky.mul(color(0xb4ccd4)), color(0x4a443a), smoothstep(0.22, 0.5, up));
      const share = fresnel.mul(0.6).add(hash2D(vec2(cell.x, 5.3)).mul(0.14)).add(bend.mul(0.14)).add(0.13);
      const pane = mix(mix(base, inside, 0.1), under, share);
      albedo.assign(mix(pane, color(0x9fb4b8), fin.mul(0.45)).mul(float(1.0).sub(across.mul(0.4))));
      light.assign(inside.mul(color(0xffdcae)).mul(at.y.mul(0.6).add(0.7)).add(warm.mul(lamps).mul(1.6)).mul(extra)
        .mul(float(1.0).sub(max(fin, across).mul(0.8))).mul(night.mul(1.45).add(0.05)));
      rough.assign(0.08);
      metal.assign(0.3);
    }).ElseIf(kind.lessThan(SURFACE.weave + 0.5), () => {
      const half = extra.mul(0.5), odd = mod(cell.x.add(cell.y), 2.0).toVar();
      const along = filteredPulse(q.x, half.negate().add(0.5), half.add(0.5), px.x).toVar(); // the bands that run up
      const over = filteredPulse(q.y, half.negate().add(0.5), half.add(0.5), px.y).toVar(); // and those across
      const crest = (t, on) => mix(float(1.0).sub(abs(t.sub(0.5)).mul(0.5)), abs(t.sub(0.5)).mul(0.9).add(0.55), on);
      const a = crest(q.y, odd), b = crest(q.x, float(1.0).sub(odd));
      const top = mix(along, along.mul(float(1.0).sub(over)), odd), below = over.mul(float(1.0).sub(top));
      const solid = clamp(top.add(below), 0.0, 1.0).toVar();
      albedo.assign(base.mul(mix(vec3(0.13), vec3(mix(b, a, top.div(solid.max(0.01)))), solid)));
      light.assign(bounce.mul(solid).mul(0.8));
      rough.assign(mix(float(0.7), float(0.42), solid));
      metal.assign(solid.mul(0.6));
      flood.assign(solid);
    }).ElseIf(kind.lessThan(SURFACE.water + 0.5), () => {
      const drift = time.mul(0.35);
      const wave = tableNoise(at.mul(1.7).add(drift)).x.add(tableNoise(at.mul(2.9).sub(drift)).y).mul(0.5).toVar();
      const net = smoothstep(0.09, 0.0, abs(wave.sub(0.5))).mul(smoothstep(0.5, 0.1, wide)).toVar();
      albedo.assign(mix(base.mul(net.mul(0.5).add(0.9)), sky, fresnel.mul(0.7).add(0.06)));
      light.assign(base.mul(night).mul(net.mul(0.7).add(0.55)).mul(extra));
      rough.assign(0.12);
    }).ElseIf(kind.lessThan(SURFACE.green + 0.5), () => {
      albedo.assign(mix(base.mul(0.55), base.mul(1.35), tableNoise(p.xz.mul(0.9)).x.mul(0.6).add(blotch.y.mul(0.4))));
      rough.assign(0.95);
    }).Else(() => {
      light.assign(base.mul(mix(float(0.1), extra, night)));
      rough.assign(0.4);
    });
    light.addAssign(base.mul(color(0xffe6c4)).mul(tint.w).mul(night).mul(flood).mul(step(kind, SURFACE.lamp - 0.5)));
    return mat4(vec4(albedo, rough), vec4(light, metal), vec4(0.0), vec4(0.0));
  })().toVar();

  // The grain of concrete and stone, where the device is given it
  const grain = photoSurface('plaster', 0.5)?.toVar(), grained = step(face.z, SURFACE.stone + 0.5);
  if (grain) mat.normalNode = photoNormal(grain, grained);
  mat.colorNode = grain ? surface.element(0).xyz.mul(mix(float(1.0), grain.w, grained)) : surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  mat.metalnessNode = surface.element(1).w;
  _material = mat;
  return mat;
}

export { SURFACE, frame, BayFaces, bayMaterial };
