import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, positionWorld, normalWorldGeometry, cameraPosition,
  abs, clamp, dot, floor, fract, fwidth, max, min, mix, normalize, pow, reflect, smoothstep, step
} from 'three/tsl';
import { cityUniforms, filteredPulse, hash2D, shopNightFactor, tableNoise } from './tsl-materials.js';
import { Faces } from './marassi-shapes.js';

// What the sights across the country share (js/landmarks-circuit.js, -tree.js, -causeway.js, -airport.js): one material
// for everything built and for the ground of their own, and the tools their shapes are drawn with.
//
// The material tells its surfaces apart by the vertex attributes of js/marassi-shapes.js, so that a whole sight is a
// handful of draw calls and all of them together are one shader to translate:
//   aTint  the colour, and in w how much of the floodlight reaches the face at night
//   aFace  two coordinates that count panes, seats, slats or metres, the kind of surface (KIND) and one value more
// What is painted settles to its mean as it shrinks below a pixel.

const KIND = {
  plain: 0, // render, concrete, painted metal, canvas; w: how polished, 0 .. 1, or how much light shines through, 0 .. -1
  glass: 1, // panes across, storeys up; w: how brightly lit inside at night, room by room, or as one hall if negative
  track: 2, // the race track and runways: metres from the middle, metres along; w: half its width, or 0 without lines
  soil: 3, // sand, gravel, grass, plain asphalt and concrete in the open; w: how coarse
  checks: 4, // the tint and white by turns, a unit each way: kerbs, tyre walls, start line, red and white barriers
  seats: 5, // rows of seats: seats across, rows up; w: the share that is taken
  slats: 6, // level louvres, one a unit; w: how much of each is open
  lamp: 7 // shines at night
};

const FLOOD = 0xfff0d8; // the floodlights' colour

let _material = null;

/** The one material of the sights */
function southMaterial() {
  if (_material) return _material;
  const mat = new THREE.MeshStandardNodeMaterial();
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec4');

  const surface = Fn(() => {
    const at = face.xy.toVar(), kind = face.z.toVar(), extra = face.w.toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar();
    const wide = max(px.x, px.y).toVar();
    const cell = floor(at).toVar(), q = fract(at).toVar();
    const night = shopNightFactor().toVar();
    const p = positionWorld.toVar(), normal = normalWorldGeometry.toVar();
    const patches = tableNoise(vec2(p.x.add(p.y.mul(0.31)), p.z.add(p.y.mul(0.83))).mul(0.13)).toVar();
    const base = vec3(tint.rgb).toVar(), white = color(0xdedad2);
    const albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.86).toVar(), metal = float(0.0).toVar(), lit = float(1.0).toVar();
    // Walls in the shade glow with the light off the sunlit ground
    const bounce = base.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(float(1.0).sub(max(normal.y,
      0.0))).toVar();

    If(kind.lessThan(KIND.plain + 0.5), () => {
      albedo.assign(base.mul(patches.x.mul(0.1).add(0.94)));
      const polish = max(extra, 0.0).toVar(), through = max(extra.negate(), 0.0);
      light.assign(bounce.mul(0.32).add(base.mul(cityUniforms.uSkyHorizonColor).mul(through).mul(float(1.0).sub(night))));
      rough.assign(mix(float(0.86), float(0.32), polish));
      metal.assign(polish.mul(0.35));
    }).ElseIf(kind.lessThan(KIND.glass + 0.5), () => {
      const frame = max(filteredPulse(q.x, 0.0, 0.05, px.x), filteredPulse(q.y, 0.0, 0.09, px.y)).toVar();
      const toEye = normalize(cameraPosition.sub(p)).toVar();
      const fresnel = pow(float(1.0).sub(clamp(abs(dot(toEye, normal)), 0.0, 1.0)), 4.0);
      const up = reflect(toEye.negate(), normal).y;
      const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, clamp(up.mul(1.3).add(0.1), 0.0, 1.0));
      const dice = hash2D(cell.add(11.7)).toVar(), seen = smoothstep(0.9, 0.35, wide);
      albedo.assign(mix(mix(base.mul(dice.mul(0.3).add(0.8)), sky, fresnel.mul(0.7).add(0.12)), color(0xa9a89f),
        frame.mul(0.7)));
      const on = mix(float(0.42), step(0.42, dice).mul(dice.mul(0.5).add(0.25)).add(0.1), seen);
      const inside = mix(on, dice.mul(0.12).add(0.4), step(extra, 0.0));
      light.assign(mix(color(0xffcf96), color(0xfff0dc), dice).mul(inside).mul(abs(extra)).mul(float(1.0).sub(frame))
        .mul(q.y.mul(0.5).add(0.5)).mul(night.mul(0.95).add(0.02)));
      rough.assign(mix(float(0.16), float(0.5), frame));
      metal.assign(float(0.45).mul(float(1.0).sub(frame)));
      lit.assign(frame);
    }).ElseIf(kind.lessThan(KIND.track + 0.5), () => {
      const across = abs(at.x).toVar();
      const drift = tableNoise(vec2(at.x.mul(0.21), at.y.mul(0.012))).toVar();
      const grain = mix(tableNoise(p.xz.mul(3.1)).x, float(0.5), smoothstep(0.15, 0.6, wide));
      // The rubber laid down on the line, which wanders from side to side, and the paving's seam in the middle
      const lineAt = drift.y.sub(0.5).mul(extra).mul(1.1);
      const rubber = smoothstep(4.6, 1.2, abs(at.x.sub(lineAt))).mul(step(0.5, extra)).mul(drift.x.mul(0.5).add(0.5));
      const seam = filteredPulse(clamp(across.div(0.12), 0.0, 1.0), 0.0, 0.99,
        px.x.div(0.12)).mul(0.12).mul(smoothstep(0.12, 0.05, px.x));
      albedo.assign(base.mul(patches.y.mul(0.16).add(grain.mul(0.2)).add(0.82)).mul(float(1.0).sub(rubber.mul(0.34)).sub(seam)));
      // White lines 20 cm wide along both edges: their share of the pixel
      const from = extra.sub(0.45), half = px.x.mul(0.5);
      const share = clamp(min(across.add(half), from.add(0.2)).sub(max(across.sub(half), from)), 0.0,
        1.0).div(px.x).min(1.0);
      albedo.assign(mix(albedo, white, share.mul(step(0.5, extra)).mul(0.9)));
      rough.assign(mix(float(0.92), float(0.72), rubber));
    }).ElseIf(kind.lessThan(KIND.soil + 0.5), () => {
      const drift = tableNoise(p.xz.mul(0.017)).toVar(), clods = tableNoise(p.xz.mul(1.1)).toVar();
      const stones = mix(tableNoise(p.xz.mul(5.3)).y, float(0.5), smoothstep(0.1, 0.4, wide)).toVar();
      const grit = mix(tableNoise(p.xz.mul(19.0)).x, float(0.5), smoothstep(0.015, 0.06, wide));
      const tone = drift.x.sub(0.5).mul(0.5).add(patches.x.sub(0.5).mul(0.32)).add(clods.x.sub(0.5).mul(0.2)).add(stones.sub(0.5).mul(0.26))
        .add(grit.sub(0.5).mul(0.34));
      albedo.assign(base.mul(tone.mul(extra).add(1.0)));
      rough.assign(0.95);
    }).ElseIf(kind.lessThan(KIND.checks + 0.5), () => {
      // One where the two halves of the pattern agree: the product of two square waves
      const wave = (v, w) => filteredPulse(fract(v.mul(0.5)), 0.0, 0.5, w.mul(0.5)).mul(2.0).sub(1.0);
      const even = wave(at.x, px.x).mul(wave(at.y, px.y)).mul(0.5).add(0.5);
      albedo.assign(mix(base, white, even).mul(patches.x.mul(0.16).add(0.86)));
      light.assign(bounce.mul(0.2));
      rough.assign(0.7);
    }).ElseIf(kind.lessThan(KIND.seats + 0.5), () => {
      const seat = filteredPulse(q.x, 0.1, 0.9, px.x).mul(filteredPulse(q.y, 0.12, 0.88, px.y));
      const dice = hash2D(cell.add(3.3)).toVar(), dice2 = hash2D(cell.add(vec2(71.0, 5.0))).toVar();
      const crowd = mix(mix(color(0xeeeae2), color(0xb33a34), step(0.45, dice2)), color(0x2c3440), step(0.7, dice2));
      const near = smoothstep(0.8, 0.3, wide);
      const taken = mix(extra, step(dice, extra), near);
      const people = mix(color(0xa58f86), crowd, near);
      albedo.assign(mix(base.mul(0.45), mix(base.mul(dice.mul(0.16).add(0.9)), people, taken.mul(0.85)), seat));
      light.assign(bounce.mul(0.15));
    }).ElseIf(kind.lessThan(KIND.slats + 0.5), () => {
      const gap = filteredPulse(q.y, 0.0, extra, px.y);
      albedo.assign(mix(base, color(0x23211f), gap.mul(0.85)));
      light.assign(bounce.mul(0.3).mul(float(1.0).sub(gap)));
      lit.assign(float(1.0).sub(gap.mul(0.8)));
      rough.assign(0.55);
    }).Else(() => {
      light.assign(base.mul(mix(float(0.06), extra, night)));
      rough.assign(0.4);
    });
    // The floodlights stand high all round: the ground gets their full light, walls about a quarter
    light.addAssign(albedo.mul(color(FLOOD)).mul(tint.w).mul(night).mul(lit).mul(max(normal.y, 0.0).mul(1.9).add(0.6))
      .mul(patches.z.mul(0.12).add(0.94)).mul(step(kind, KIND.lamp - 0.5)));
    return mat4(vec4(albedo, rough), vec4(light, metal), vec4(0.0), vec4(0.0));
  })().toVar();

  mat.colorNode = surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  mat.metalnessNode = surface.element(1).w;
  _material = mat;
  return mat;
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const TAU = Math.PI * 2;

/** Flat faces with the round, swept and stretched shapes the sights are made of. Points are [x, y, z] in the world. */
class Shapes extends Faces {
  constructor(x, z) {
    super({ x, z });
  }

  /** As in Faces, but `n` may have any length */
  add(corners, n, surface, at = null, extras = null) {
    const l = Math.hypot(...n) || 1;
    super.add(corners, [n[0] / l, n[1] / l, n[2] / l], surface, at, extras);
  }

  /** A face whose corners have normals of their own, so that round things look round; it looks along their sum */
  round(corners, normals, surface, at = null) {
    const n = normals.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]);
    const first = this.normal.length;
    this.add(corners, n, surface, at);
    normals.forEach((v, i) => { for (let k = 0; k < 3; k++) this.normal[first + i * 3 + k] = v[k]; });
  }

  /** Both sides of a thin sheet */
  sheet(corners, n, surface, at = null) {
    this.add(corners, n, surface, at);
    this.add(corners, [-n[0], -n[1], -n[2]], surface, at);
  }

  /** A bar with a square section between two points, `half` thick either way (or [level, upright]) */
  bar(a, b, half, surface, ends = false) {
    const [h, v] = Array.isArray(half) ? half : [half, half];
    _a.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    _b.set(0, 1, 0);
    if (Math.abs(_a.y) > 0.99) _b.set(0, 0, 1);
    _c.crossVectors(_a, _b).normalize();
    _b.crossVectors(_c, _a);
    const at = (p, s, t) => [p[0] + _c.x * s * h + _b.x * t * v, p[1] + _c.y * s * h + _b.y * t * v,
      p[2] + _c.z * s * h + _b.z * t * v];
    const sides = [[1, 1, 1, -1, _c.x, _c.y, _c.z], [-1, -1, -1, 1, -_c.x, -_c.y, -_c.z], [-1, 1, 1, 1, _b.x, _b.y, _b.z],
      [1, -1, -1, -1, -_b.x, -_b.y, -_b.z]];
    for (const [s, t, s2, t2, nx, ny, nz] of sides) this.add([at(a, s, t), at(a, s2, t2), at(b, s2, t2), at(b, s, t)],
      [nx, ny, nz], surface);
    if (!ends) return;
    for (const [p, k] of [[a, -1], [b, 1]]) this.add([at(p, -1, -1), at(p, 1, -1), at(p, 1, 1), at(p, -1, 1)], [_a.x * k,
      _a.y * k, _a.z * k], surface);
  }

  /** A round pole or pipe through points, `radius` one number or one for each point */
  tube(points, radius, surface, sides = 6) {
    const r = (i) => (Array.isArray(radius) ? radius[i] : radius);
    let before = null;
    points.forEach((p, i) => {
      const from = points[Math.max(0, i - 1)], to = points[Math.min(points.length - 1, i + 1)];
      _a.set(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize();
      if (!before) _b.set(...(Math.abs(_a.y) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
      else _b.set(...before.u);
      _b.addScaledVector(_a, -_b.dot(_a)).normalize();
      _c.crossVectors(_a, _b);
      const ring = [], normals = [];
      for (let k = 0; k <= sides; k++) {
        const c = Math.cos(k / sides * TAU), s = Math.sin(k / sides * TAU);
        const n = [_b.x * c + _c.x * s, _b.y * c + _c.y * s, _b.z * c + _c.z * s];
        normals.push(n);
        ring.push([p[0] + n[0] * r(i), p[1] + n[1] * r(i), p[2] + n[2] * r(i)]);
      }
      if (before) {
        for (let k = 0; k < sides; k++) {
          this.round([before.ring[k], before.ring[k + 1], ring[k + 1], ring[k]],
            [before.normals[k], before.normals[k + 1], normals[k + 1], normals[k]], surface);
        }
      }
      before = { ring, normals, u: [_b.x, _b.y, _b.z] };
    });
  }

  /**
   * A shape turned about an upright axis: profile [[radius, height], ...] upward along its outside. `at(i)`: the
   * coordinate up at each of its points; across, a turn counts `panes`. from, to: the share of the turn that is drawn.
   */
  turned(x, z, profile, surface, { sides = 32, panes = sides, at = null, from = 0, to = 1 } = {}) {
    for (let i = 0; i + 1 < profile.length; i++) {
      const [r0, y0] = profile[i], [r1, y1] = profile[i + 1], l = Math.hypot(r1 - r0, y1 - y0) || 1;
      const out = (y1 - y0) / l, up = (r0 - r1) / l;
      const point = (k, r, y) => { const a = (from + (to - from) * k / sides) * TAU;
        return [x + Math.cos(a) * r, y, z + Math.sin(a) * r]; };
      const normal = (k) => { const a = (from + (to - from) * k / sides) * TAU;
        return [Math.cos(a) * out, up, Math.sin(a) * out]; };
      for (let k = 0; k < sides; k++) {
        const a0 = k / sides * panes, a1 = (k + 1) / sides * panes, v0 = at ? at(i) : 0.5, v1 = at ? at(i + 1) : 0.5;
        const corners = [point(k, r0, y0), point(k + 1, r0, y0), point(k + 1, r1, y1), point(k, r1, y1)];
        const normals = [normal(k), normal(k + 1), normal(k + 1), normal(k)], coords = [[a0, v0], [a1, v0], [a1, v1],
          [a0, v1]];
        const keep = r0 < 1e-3 ? [0, 2, 3] : r1 < 1e-3 ? [0, 1, 2] : [0, 1, 2, 3]; // a point at the axis
        this.round(keep.map((c) => corners[c]), keep.map((c) => normals[c]), surface, keep.map((c) => coords[c]));
      }
    }
  }

  /**
   * A strip along a line of { x, z, nx, nz (to its right), s (metres along) }: a section [[metres to the right, height, across], ...]
   * from left to right as seen from above. `lift(i)` raises it. Coordinates: across from the section, and s * along.
   */
  sweep(line, section, surface, { closed = false, along = 1, lift = null, flip = false, length = 0 } = {}) {
    for (let k = 0; k + 1 < section.length; k++) {
      const [d0, y0, a0 = 0.5] = section[k], [d1, y1, a1 = 0.5] = section[k + 1], l = Math.hypot(d1 - d0, y1 - y0) || 1;
      const side = (flip ? 1 : -1) * (y1 - y0) / l, up = (flip ? -1 : 1) * (d1 - d0) / l;
      for (let i = 0; i < line.length - (closed ? 0 : 1); i++) {
        const a = line[i], b = line[(i + 1) % line.length], ha = lift ? lift(i) : 0,
          hb = lift ? lift((i + 1) % line.length) : 0;
        const sa = a.s * along, sb = (closed && i === line.length - 1 ? length : b.s) * along;
        const pt = (p, d, y) => [p.x + p.nx * d, y, p.z + p.nz * d], n = (p) => [p.nx * side, up, p.nz * side];
        this.round([pt(a, d0, y0 + ha), pt(b, d0, y0 + hb), pt(b, d1, y1 + hb), pt(a, d1, y1 + ha)], [n(a), n(b), n(b),
          n(a)], surface,
          [[a0, sa], [a0, sb], [a1, sb], [a1, sa]]);
      }
    }
  }

  /** The area inside a ring of { x, z } without its holes, as ground at height y: it throws no shadow */
  ground(ring, y, surface, holes = []) {
    const casting = this.casting, vectors = (list) => list.map((p) => new THREE.Vector2(p.x, p.z)), all = [ring,
      ...holes].flat();
    this.casting = false;
    for (const corners of THREE.ShapeUtils.triangulateShape(vectors(ring), holes.map(vectors))) {
      this.add(corners.map((i) => [all[i].x, y, all[i].z]), [0, 1, 0], surface);
    }
    this.casting = casting;
  }

  /** The mesh with the shared material, in the group whose place is this.centre */
  mesh(name, { shadow = true } = {}) {
    const mesh = new THREE.Mesh(this.geometry(), southMaterial());
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = shadow && this.cast.length > 0;
    if (mesh.castShadow) {
      mesh.userData.shadowStandIn = new THREE.BufferGeometry().setAttribute('position',
        new THREE.Float32BufferAttribute(this.cast, 3));
    }
    for (const list of [this.position, this.normal, this.tint, this.face, this.index, this.cast]) list.length = 0;
    return mesh;
  }
}

/** Points along a line of { x, z } with the unit normal to its right (x east, z south) and the metres along it */
function walk(points, closed = false) {
  let s = 0;
  return points.map((p, i) => {
    const n = points.length, a = closed ? points[(i + n - 1) % n] : points[Math.max(0, i - 1)];
    const b = closed ? points[(i + 1) % n] : points[Math.min(n - 1, i + 1)];
    if (i) s += Math.hypot(p.x - points[i - 1].x, p.z - points[i - 1].z);
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: p.x, z: p.z, nx: -(b.z - a.z) / l, nz: (b.x - a.x) / l, s };
  });
}

/** Thin colliders along a line of { x, z }, one for each stretch, in the shape js/controllers.js takes */
function lineColliders(line, half, minY, maxY) {
  const out = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 0.2) continue;
    out.push(boxCollider((a.x + b.x) / 2, (a.z + b.z) / 2, Math.atan2(b.z - a.z, b.x - a.x), length / 2 + half * 0.5,
      half, minY, maxY));
  }
  return out;
}

/** A box turned so that its long side `hu` runs along (cos turn, sin turn) */
function boxCollider(x, z, turn, hu, hv, minY, maxY) {
  const cs = Math.cos(turn), sn = Math.sin(turn);
  const outer = [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv]].map(([u, v]) => ({ x: x + u * cs - v * sn,
    z: z + u * sn + v * cs }));
  const ex = Math.abs(cs) * hu + Math.abs(sn) * hv, ez = Math.abs(sn) * hu + Math.abs(cs) * hv;
  return { minX: x - ex, maxX: x + ex, minZ: z - ez, maxZ: z + ez, minY, maxY, polygon: { outer, holes: [] } };
}

/** Where a sight is drawn from: shows `group` within `far` metres of its middle, and the parts marked near within their own reach */
function showNear(group, far, near = []) {
  const eye = new THREE.Vector3();
  for (const { mesh } of near) mesh.userData.ownVisibility = true; // (js/scene-culling.js)
  return (camera) => {
    eye.copy(camera.position).sub(group.position);
    group.visible = Math.hypot(eye.x, eye.z) < far;
    if (!group.visible) return;
    for (const { mesh, reach } of near) mesh.visible = mesh.geometry.boundingBox.distanceToPoint(eye) < reach;
  };
}

/** A frame along the long side of an outline that faces the course: at(u along it, v away from the track, y) */
function frameOf(ring, towards) {
  let best = null;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], length = Math.hypot(b.x - a.x, b.z - a.z);
    const middle = Math.hypot((a.x + b.x) / 2 - towards.x, (a.z + b.z) / 2 - towards.z);
    if (length > 20 && (!best || (length > best.length * 0.8 && middle < best.middle))) best = { a, b, length, middle };
  });
  return frame(best.a, best.b, ring);
}
// From a to b, v to the side on which `ring` lies
function frame(a, b, ring) {
  const length = Math.hypot(b.x - a.x, b.z - a.z), ux = (b.x - a.x) / length, uz = (b.z - a.z) / length;
  const cx = ring.reduce((s, p) => s + p.x, 0) / ring.length - a.x, cz = ring.reduce((s, p) => s + p.z,
    0) / ring.length - a.z;
  const side = cx * -uz + cz * ux > 0 ? 1 : -1, vx = -uz * side, vz = ux * side;
  const depth = Math.max(...ring.map((p) => (p.x - a.x) * vx + (p.z - a.z) * vz));
  const at = (u, v, y) => [a.x + ux * u + vx * v, y, a.z + uz * u + vz * v];
  return { length, depth, at, dir: (u, v, y) => [ux * u + vx * v, y, uz * u + vz * v], turn: Math.atan2(uz, ux), ux, uz,
    vx, vz };
}

// A quad in a frame from corners [u, v, y], looking along [u, v, y]
const quad = (f, fr, corners, n, surface, coords) => f.add(corners.map((c) => fr.at(...c)), fr.dir(...n), surface,
  coords);
// A block in a frame; `faces` leaves some out: f(ront), b(ack), s(ides), t(op), u(nderside)
function block(f, fr, [u0, u1], [v0, v1], [y0, y1], surface, faces = 'fbst', units = null) {
  const [mu, mv] = units ? [(u1 - u0) / units[0], (v1 - v0) / units[0]] : [1, 1], h = units ? (y1 - y0) / units[1] : 1;
  const c = (m) => [[0, 0], [m, 0], [m, h], [0, h]];
  if (faces.includes('f')) quad(f, fr, [[u0, v0, y0], [u1, v0, y0], [u1, v0, y1], [u0, v0, y1]], [0, -1, 0], surface,
    c(mu));
  if (faces.includes('b')) quad(f, fr, [[u0, v1, y0], [u1, v1, y0], [u1, v1, y1], [u0, v1, y1]], [0, 1, 0], surface,
    c(mu));
  if (faces.includes('s')) {
    quad(f, fr, [[u0, v0, y0], [u0, v1, y0], [u0, v1, y1], [u0, v0, y1]], [-1, 0, 0], surface, c(mv));
    quad(f, fr, [[u1, v0, y0], [u1, v1, y0], [u1, v1, y1], [u1, v0, y1]], [1, 0, 0], surface, c(mv));
  }
  if (faces.includes('t')) quad(f, fr, [[u0, v0, y1], [u1, v0, y1], [u1, v1, y1], [u0, v1, y1]], [0, 0, 1], surface);
  if (faces.includes('u')) quad(f, fr, [[u0, v0, y0], [u1, v0, y0], [u1, v1, y0], [u0, v1, y0]], [0, 0, -1], surface);
}

/**
 * A tent: canvas stretched from a mast's ring down to an edge. edge(t): [x, y, z] of the edge at the share t of a turn;
 * the canvas hangs in the curve such roofs have, steep at the mast and flat at the edge. above, under: how its sides look.
 */
function tent(f, [x, top, z], edge, { ring = 0.5, rings = 7, sides = 20, hang = 2.3, above, under }) {
  const point = (i, k) => {
    const e = edge((k % sides) / sides), t = i / rings, dx = e[0] - x, dz = e[2] - z, l = Math.hypot(dx, dz),
      r = (ring + (l - ring) * t) / l;
    return [x + dx * r, e[1] + (top - e[1]) * (1 - t) ** hang, z + dz * r];
  };
  const grid = Array.from({ length: rings + 1 }, (_, i) => Array.from({ length: sides }, (__, k) => point(i, k)));
  const normal = (i, k) => {
    const a = grid[Math.max(0, i - 1)][k], b = grid[Math.min(rings, i + 1)][k], c = grid[i][(k + sides - 1) % sides],
      d = grid[i][(k + 1) % sides];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
      l = Math.hypot(...n) * (n[1] < 0 ? -1 : 1) || 1;
    return n.map((q) => q / l);
  };
  const normals = grid.map((row, i) => row.map((_, k) => normal(i, k)));
  for (let i = 0; i < rings; i++) {
    for (let k = 0; k < sides; k++) {
      const m = (k + 1) % sides, at = [[i, k], [i, m], [i + 1, m], [i + 1, k]];
      f.round(at.map(([a, b]) => grid[a][b]), at.map(([a, b]) => normals[a][b]), above);
      f.round(at.map(([a, b]) => grid[a][b]), at.map(([a, b]) => normals[a][b].map((q) => -q)), under);
    }
  }
}

export {
  KIND, southMaterial, Shapes, walk, lineColliders, boxCollider, showNear, frame, frameOf, quad, block, tent
};
