import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, attribute, cameraPosition, clamp, cross, dot, float, floor, fract, length, max, min, mix, mrt, normalize, positionGeometry, positionWorld, renderGroup, smoothstep, step, uniform, varying, vec2, vec3, vec4
} from 'three/tsl';
import { mulberry32 } from './engine/random.js';
import { skyUniforms, tableNoise } from './engine/shading.js';
import { heightAt } from './land.js';

// The light under the palm mats of the souq. Old mats are full of holes: the sun comes through in spots, on the ground, on the
// walls and on whoever walks there. That is worked out where the light arrives (engine/sky.js) and not in a shadow map, so it is
// the same on phones, which have none, and finer than a shadow map could draw. The mats themselves throw no shadow, then.

const FROM = [22, -6], TO = [44, -11], LONG = Math.hypot(TO[0] - FROM[0], TO[1] - FROM[1]), WAY = [(TO[0] - FROM[0]) / LONG, (TO[1] - FROM[1]) / LONG]; // the straight piece of the lane (lane.js) under them
const START = 39.05; // metres along the lane at FROM
const COVERS = [[39.6, 44], [45, 48.6], [50.6, 55.4], [56, 59.2]], HIGH = 3.45, HALF = 2.05;
const roofY = heightAt((FROM[0] + TO[0]) / 2, (FROM[1] + TO[1]) / 2) + HIGH;

/** Holes and thin places in the mats, 0 .. 1, at metres [along the lane, across it] */
const holes = (at) => {
  const wide = tableNoise(at.mul(vec2(1.7, 2.6))), small = tableNoise(at.mul(vec2(4.6, 6.4)).add(wide.zw)); // (a little longer than wide: the sun stands low)
  return smoothstep(0.6, 0.76, wide.x.mul(0.42).add(small.y.mul(0.58))).max(smoothstep(0.86, 0.97, small.x).mul(0.8));
};
/** x: 1 below a mat, y: how much sun gets through it there. The sun is taken to stand higher than it does, or its spots would lie 16 m off */
const under = (where = positionWorld) => Fn(() => {
  const out = vec2(0.0).toVar(), p = vec3(where).toVar(), below = float(roofY).sub(p.y).toVar();
  const q = p.xz.add(slant().mul(below)).sub(vec2(...FROM)).toVar(), at = vec2(dot(q, vec2(...WAY)), dot(q, vec2(-WAY[1], WAY[0]))).toVar();
  If(below.greaterThan(0.3).and(below.lessThan(HIGH + 0.6)).and(abs(at.y).lessThan(HALF + 0.3)).and(at.x.greaterThan(0.0)).and(at.x.lessThan(21.0)), () => {
    let off = float(99.0);
    for (const [a, b] of COVERS) off = min(off, abs(at.x.sub((a + b) / 2 - START)).sub((b - a) / 2));
    const ragged = tableNoise(at.mul(3.0)).z.mul(0.3);
    out.assign(vec2(smoothstep(0.0, 0.16, max(off, abs(at.y).sub(HALF)).negate().sub(ragged.sub(0.12))).mul(smoothstep(0.3, 0.7, below)), holes(at)));
  });
  // Over the yard at noon hangs a mat of its own
  const spot = p.xz.sub(vec2(YARD.x, YARD.z)).toVar();
  If(uYard.mul(step(dot(spot, spot), 4.0)).greaterThan(0.01), () => {
    const sun = skyUniforms.uSunDir;
    out.assign(vec2(uYard, ribs(spot.add(sun.xz.div(max(sun.y, 0.2)).mul(float(1.9).sub(p.y))))));
  });
  return out;
})();
/** A mat of palm ribs over the place in the yard where they count (chapters/women.js), when it hangs there: narrow stripes of sun between the ribs, spots where a leaf is gone */
const YARD = { x: -900.35, z: 700.4 }, uYard = uniform(0);
const ribs = (at) => {
  const turned = vec2(at.x.mul(0.86).add(at.y.mul(0.5)), at.y.mul(0.86).sub(at.x.mul(0.5))).toVar(), bent = turned.x.add(tableNoise(turned.mul(vec2(0.5, 0.4))).x.mul(0.09)).div(0.058).toVar(), rib = floor(bent), off = abs(fract(bent).sub(0.5)).mul(2.0);
  const wide = smoothstep(0.35, 0.8, tableNoise(vec2(rib.mul(0.137), turned.y.mul(0.55))).y).mul(0.72).add(0.06), cords = smoothstep(0.02, 0.05, abs(fract(turned.y.div(0.37)).sub(0.5)).mul(0.37));
  return smoothstep(wide.add(0.16), wide.sub(0.16), off).mul(smoothstep(0.0, 0.3, wide)).mul(cords).max(smoothstep(0.7, 0.86, tableNoise(at.mul(3.1)).x));
};

/** The sun's way from the mats to the ground, metres to the side for each down: a little from the north too, so that its beams are seen from within the lane */
const slant = () => { const sun = skyUniforms.uSunDir; return sun.xz.div(max(sun.xz.length(), 0.01)).mul(min(sun.xz.length().div(max(sun.y, 0.05)), 0.85)).add(vec2(WAY[1], -WAY[0]).mul(0.25)); };

/** Dust in the air of the lane shows the light that falls through the bigger holes: thin beams, one draw call. Those without a hole at their upper end have no width */
function createBeams(count = 140) {
  const rand = mulberry32(12), position = [], place = [], index = [];
  for (let i = 0; i < count; i++) {
    const [a, b] = COVERS[i % COVERS.length], along = a - START + 0.2 + (b - a - 0.4) * rand(), across = (rand() * 2 - 1) * (HALF - 0.15), wide = 0.06 + 0.12 * rand() ** 2;
    for (const flat of [0, 1]) {
      const first = position.length / 3;
      for (const [u, v] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { position.push(u, v, flat); place.push(along, across, wide); }
      index.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aBeam', new THREE.Float32BufferAttribute(place, 3));
  g.setIndex(index);
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
  mat.name = 'Beams';
  const beam = attribute('aBeam', 'vec3'), corner = positionGeometry, much = varying(smoothstep(0.45, 0.95, holes(beam.xy))), flat = slant();
  mat.positionNode = Fn(() => {
    const top = vec3(float(FROM[0]).add(beam.x.mul(WAY[0])).sub(beam.y.mul(WAY[1])), roofY - 0.14, float(FROM[1]).add(beam.x.mul(WAY[1])).add(beam.y.mul(WAY[0]))), down = vec3(flat.x.negate(), -1.0, flat.y.negate()).toVar();
    const side = normalize(cross(down, vec3(0, 1, 0))).toVar(), over = normalize(cross(side, down)), w = mix(side, over, corner.z).mul(corner.x).mul(beam.z).mul(corner.y.mul(0.7).add(1.0)).mul(step(0.02, much));
    return top.add(down.mul(corner.y.mul(HIGH - 0.16))).add(w);
  })();
  const across = varying(corner.x), along = varying(corner.y), dust = tableNoise(positionWorld.xy.add(positionWorld.zz).mul(1.7)).x;
  const soft = float(1.0).sub(across.mul(across)), close = smoothstep(1.2, 3.2, length(positionWorld.sub(cameraPosition)));
  mat.colorNode = vec4(skyUniforms.uSunColor.mul(1.1), soft.mul(soft).mul(much).mul(dust.mul(0.6).add(0.7)).mul(float(1.0).sub(along.mul(0.55))).mul(close).mul(0.15));
  mat.mrtNode = mrt({ normal: vec4(0.0), matter: vec4(0.0) }); // (nothing: engine/fine.js would else shade the corners by the beams' normals, not by those of what lies behind)
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Beams';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return mesh;
}

/**
 * The sunlight as it arrives: the light's colorNode, made from the one it had. facing: of the surface it falls on. Trodden sand is no table: each grain
 * and footprint stands up to a low sun, so that such ground is far brighter in it than a flat one, and the shadows on it are the deeper. And the
 * spots of sun under the mats are drawn as if it stood high (see under()), so they have to be as bright as from up there too
 */
const throughCovers = (color, where, facing = null) => {
  const u = under(where).toVar(), down = slant(), from = normalize(vec3(down.x, 1.0, down.y)), sun = skyUniforms.uSunDir;
  const rough = facing ? clamp(float(0.17).div(max(sun.y, 0.05)), 0.0, 1.15).mul(smoothstep(0.45, 0.95, facing.y)).add(1.0) : float(1.0);
  const more = facing ? clamp(max(dot(facing, from), 0.0).div(max(dot(facing, sun), 0.07)), 0.3, 6.5).mul(2.3) : float(1.6);
  return color.mul(mix(rough, u.y.mul(more).add(0.03), u.x));
};

/** Is there a mat over a place in the lane? 0 or 1, for engine/daylight.js */
const matOver = (x, z) => {
  const dx = x - FROM[0], dz = z - FROM[1], along = dx * WAY[0] + dz * WAY[1] + START, across = dz * WAY[0] - dx * WAY[1];
  return Math.abs(across) < HALF + 0.2 && COVERS.some(([a, b]) => along > a && along < b) ? 1 : 0;
};

const sunColor = uniform(new THREE.Color()).setGroup(renderGroup); // (where the light has no colorNode of its own yet)

export { COVERS, YARD, createBeams, matOver, throughCovers, sunColor, uYard, under };
