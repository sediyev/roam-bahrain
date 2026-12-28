import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, positionGeometry, positionWorld, normalWorldGeometry, uniform,
  abs, dot, floor, fract, fwidth, length, max, min, mix, sin, smoothstep, step
} from 'three/tsl';
import { bumpNormal, filteredPulse, hash2D, skyUniforms, tableCell, tableNoise } from './shading.js';
import { KIND } from './shapes.js';

// The one material of everything built: walls, boats, mats, baskets. A vertex attribute tells them apart (KIND in
// shapes.js), so that a whole street is a few draw calls and one shader:
//   aTint  the colour, and in w how much sunlight comes through it
//   aFace  two coordinates, metres or pattern repeats
//   aKind  the kind, its extra value, how much daylight gets there, and the height over the ground (in tens of metres)
// What is painted here settles to its mean as it shrinks below a pixel.

// The nearest and second nearest of points scattered one to a cell: the joints between lumps of coral stone
const lumps = Fn(([p]) => {
  const cell = floor(p).toVar(), q = fract(p).toVar(), one = float(9).toVar(), two = float(9).toVar(), who = float(0).toVar();
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const o = vec2(i, j), h = tableCell(cell.add(o)).toVar();
      const d = length(o.add(h.xy.mul(0.8).add(0.1)).sub(q)).toVar();
      If(d.lessThan(one), () => { two.assign(one); one.assign(d); who.assign(h.z); }).Else(() => { two.assign(min(two, d)); });
    }
  }
  return vec3(one, two.sub(one), who);
});

const _built = {};
/** moving: for what travels or swings (a boat under sail, a donkey): its pattern stays on it instead of on the place it passes */
/** own: not the one all others share, for a place with lights of its own */
function periodMaterial({ moving = false, own = false } = {}) {
  if (_built[moving] && !own) return _built[moving];
  const mat = new THREE.MeshStandardNodeMaterial();
  mat.name = moving ? 'PeriodMoving' : 'Period';
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec2'), more = attribute('aKind', 'vec4');

  const surface = Fn(() => {
    const at = face.toVar(), kind = more.x.mul(255.0).toVar(), extra = more.y.toVar(), shade = more.z.toVar(), up = more.w.mul(10.0).toVar();
    const px = max(fwidth(at), vec2(1e-4)).toVar(), wide = max(px.x, px.y).toVar();
    const p = vec3(moving ? positionGeometry : positionWorld).toVar(), normal = normalWorldGeometry.toVar();
    const lie = at.add(vec2(p.x.mul(0.31).add(p.z.mul(0.27)), 0.0)).toVar(); // so that no two walls weather alike
    const blotch = tableNoise(lie.mul(0.21)).toVar(), grain = tableNoise(lie.mul(1.9)).toVar(), fine = tableNoise(lie.mul(11.0)).toVar(), dust = tableNoise(vec2(lie.x.mul(41.0).add(lie.y.mul(29.0)), lie.y.mul(41.0).sub(lie.x.mul(29.0)))).toVar(); // (askew, so that its cells make no rows)
    const near = smoothstep(0.03, 0.004, wide).toVar(); // 1 within arm's reach .. 0 across the street
    const base = vec3(tint.rgb).toVar(), albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.92).toVar(), through = float(1.0).toVar(), metal = float(0.0).toVar(), relief = float(0.0).toVar(); // relief: metres
    const is = (k) => kind.lessThan(k + 0.5);

    If(is(KIND.stone), () => {
      // Lumps and slabs of coral from the shallows, set in lime mortar; render hides them where it has not come off
      const bent = at.add(vec2(grain.x, grain.y).sub(0.5).mul(0.24)).add(vec2(fine.x, fine.y).sub(0.5).mul(0.075)).toVar();
      const L = lumps(bent.mul(vec2(4.1, 6.6))).toVar();
      const seen = smoothstep(0.06, 0.008, wide).mul(0.8).add(0.2);
      const joint = smoothstep(0.3, 0.06, L.y.add(fine.w.sub(0.5).mul(0.16))).mul(seen).toVar(), gap = smoothstep(0.07, 0.0, L.y).mul(seen);
      const pores = smoothstep(0.5, 1.0, fine.x.mul(0.3).add(dust.z.mul(0.7))).mul(near).toVar(); // coral is full of holes
      const stone = mix(color(0x857a67), color(0xbcae93), L.z.mul(0.7).add(grain.w.mul(0.3))).mul(fine.y.mul(0.3).add(0.85)).mul(dust.w.sub(0.5).mul(near).mul(0.22).add(1.0)).mul(float(1.0).sub(pores.mul(0.3))).toVar();
      stone.assign(mix(stone, color(0xa8967a).mul(dust.x.mul(0.3).add(0.8)), joint.mul(0.7))); // lime mortar, here and there washed out
      stone.mulAssign(float(1.0).sub(gap.mul(smoothstep(0.4, 0.65, fine.z.add(extra.mul(kind).mul(0.2)))).mul(0.42)));
      const bare = float(1.0).toVar(), coat = vec3(base).toVar(), edge = float(0.0).toVar();
      If(is(KIND.plaster), () => {
        // How far the render has gone: more near the foot, where salt damp rises, and under the parapet
        const worn = blotch.x.mul(0.5).add(blotch.y.mul(0.22)).add(grain.w.mul(0.2)).add(fine.z.mul(0.08)).toVar();
        const foot = up.add(blotch.z.sub(0.5).mul(1.1)).add(grain.z.sub(0.5).mul(0.35)).toVar(), damp = smoothstep(1.0, 0.05, foot);
        const gone = worn.add(damp.mul(0.13)).sub(mix(float(0.92), float(0.55), extra)).toVar();
        const soft = max(fwidth(worn), 0.012);
        bare.assign(smoothstep(soft.negate(), soft, gone));
        edge.assign(smoothstep(0.045, 0.0, abs(gone.add(0.012)))); // (the coat is as thick as a finger: its edge lies in its own shade)
        // Rain runs down in narrow dark streaks from the parapet and the spouts, and washes the lime thin between them
        const run = tableNoise(vec2(lie.x.mul(3.3).add(fine.x.mul(0.12)), at.y.mul(0.11))).toVar(), wide = tableNoise(vec2(lie.x.mul(0.8), at.y.mul(0.24))).toVar();
        const rain = smoothstep(0.6, 0.92, run.x.mul(0.62).add(wide.z.mul(0.38))).mul(smoothstep(0.7, 2.4, up)).mul(extra.mul(0.75).add(0.12));
        const trowel = grain.x.sub(0.5).mul(0.15).add(fine.y.sub(0.5).mul(0.09)).add(dust.x.sub(0.5).mul(near).mul(0.24));
        coat.mulAssign(blotch.w.sub(0.5).mul(extra.mul(0.3).add(0.14)).add(run.y.sub(0.5).mul(extra.mul(0.24).add(0.06))).add(trowel).add(1.0));
        coat.assign(mix(coat, coat.mul(color(0xc0a988)), rain));
        // The colour of the street climbs the foot of a wall; what splashes and rubs against it leaves the lowest part grey
        coat.assign(mix(coat, coat.mul(color(0xbdac93)).mul(1.22), damp.mul(0.7)));
        // Hair cracks
        const crack = smoothstep(0.028, 0.004, abs(grain.w.sub(0.5).add(fine.w.sub(0.5).mul(0.34)))).mul(smoothstep(0.5, 0.75, blotch.y)).mul(smoothstep(0.02, 0.006, px.x.max(px.y)));
        coat.mulAssign(float(1.0).sub(crack.mul(0.34)));
        coat.mulAssign(float(1.0).sub(smoothstep(0.42, 0.0, foot).mul(0.2)));
      });
      albedo.assign(mix(coat, stone, bare).mul(float(1.0).sub(edge.mul(0.26))));
      relief.assign(bare.mul(float(-0.008).sub(joint.mul(0.007)).add(fine.z.mul(0.006)).sub(pores.mul(0.003))).add(grain.x.mul(0.012)).add(blotch.x.mul(0.03)).add(fine.x.mul(0.0026)).add(dust.y.mul(near).mul(0.0012)));
      rough.assign(0.95);
    }).ElseIf(is(KIND.wood), () => {
      const board = floor(at.x), gap = filteredPulse(fract(at.x), 0.0, 0.05, px.x);
      const veins = tableNoise(vec2(at.x.mul(9.0).add(board.mul(3.7)), at.y.mul(0.8))).x.sub(0.5).add(tableNoise(vec2(at.x.mul(31.0), at.y.mul(2.6))).y.sub(0.5).mul(near)).toVar();
      const own = hash2D(vec2(board, 5.0)).sub(0.5).mul(0.24);
      const silver = mix(base, color(0x9a9182), extra.mul(grain.y.mul(0.5).add(0.5)).mul(0.8));
      albedo.assign(silver.mul(own.add(veins.mul(0.42)).add(1.0)).mul(float(1.0).sub(gap.mul(0.62))));
      relief.assign(gap.mul(near).mul(-0.0012).add(veins.mul(0.0014)));
      rough.assign(mix(float(0.55), float(0.9), extra));
    }).ElseIf(is(KIND.pole), () => {
      const ring = tableNoise(vec2(at.x.mul(5.0).add(p.x), at.y.mul(3.1))).toVar(), knots = smoothstep(0.7, 0.85, tableNoise(vec2(at.x.mul(3.0), at.y.mul(1.4).add(p.z))).x);
      albedo.assign(base.mul(ring.x.sub(0.5).mul(extra.mul(0.6).add(0.25)).add(1.0)).mul(float(1.0).sub(knots.mul(0.3))));
      relief.assign(ring.y.mul(extra).mul(0.004));
      rough.assign(0.88);
    }).ElseIf(is(KIND.rope), () => {
      const twist = abs(fract(at.x.mul(2.0).add(at.y.mul(14.0))).sub(0.5)).mul(2.0), seen = smoothstep(0.03, 0.008, px.y);
      albedo.assign(mix(base, color(0x2a221b), extra.mul(0.7)).mul(mix(float(0.8), twist.mul(0.55).add(0.55), seen)));
      relief.assign(twist.mul(seen).mul(0.003));
    }).ElseIf(is(KIND.matting), () => {
      // Strips of palm leaf, each over two and under two, in bands sewn together. No band has the colour of the next; age bleaches and
      // stains them, and wears them thin, until the light comes through in points
      const strip = at.mul(24.0).toVar(), cell = floor(strip).toVar(), over = step(0.5, fract(cell.x.sub(cell.y).mul(0.25)));
      const seen = smoothstep(0.5, 0.15, max(px.x, px.y).mul(24.0)).toVar();
      const q = abs(fract(strip).sub(0.5)).mul(2.0).toVar(), hump = mix(q.x, q.y, over);
      const leaf = hash2D(cell).sub(0.5).mul(0.42).add(1.0).sub(hump.mul(hump).mul(0.42));
      const band = at.x.mul(1.35).toVar(), seam = filteredPulse(fract(band), 0.0, 0.035, px.x.mul(1.35)), own = tableCell(vec2(floor(band), 9.0)).toVar();
      const along = tableNoise(vec2(at.x.mul(6.0), at.y.mul(0.7))).toVar(), stain = smoothstep(0.52, 0.75, blotch.x.mul(0.5).add(grain.x.mul(0.5))).toVar();
      const old = mix(base, color(0x8f8a7c), extra.mul(blotch.y.mul(0.5).add(own.x.mul(0.5)))).mul(own.y.mul(0.3).add(0.82)).mul(along.x.mul(0.3).add(0.85));
      albedo.assign(old.mul(mix(float(0.86), leaf, seen)).mul(float(1.0).sub(stain.mul(extra).mul(0.5))).mul(float(1.0).sub(seam.mul(0.3))));
      relief.assign(hump.mul(seen).mul(-0.003));
      // Overhead: dark where two mats lie on each other or dirt has gathered, bright where one is worn, and the sky itself through the holes
      const thin = along.y.mul(0.34).add(grain.y.mul(0.33)).add(fine.z.mul(0.33)).toVar(), lifted = step(0.2, tint.w).mul(smoothstep(-0.2, -0.6, normal.y));
      through.assign(thin.mul(1.9).sub(0.16).mul(float(1.0).sub(stain.mul(0.55))).mul(mix(float(0.85), float(1.15).sub(hump.mul(hump).mul(0.75)), seen)));
      // (whole strips are missing, so that no hole is round)
      const lost = tableNoise(cell.mul(vec2(0.31, 0.12)).add(5.0)).toVar(), few = tableNoise(cell.mul(vec2(0.05, 0.21)).add(90.0)).toVar();
      const slit = smoothstep(0.735, 0.765, lost.x.mul(0.42).add(few.y.mul(0.34)).add(thin.mul(0.24)).add(extra.mul(0.045)));
      const hole = slit.max(step(0.9, hash2D(cell.add(31.0))).mul(smoothstep(0.66, 0.92, q.x)).mul(smoothstep(0.66, 0.92, q.y)).mul(smoothstep(0.4, 0.6, thin)).mul(seen)).mul(lifted);
      albedo.mulAssign(float(1.0).sub(hole));
      light.assign(skyUniforms.uHorizon.mul(vec3(0.72, 0.86, 1.04)).mul(hole).mul(0.85));
    }).ElseIf(is(KIND.thatch), () => {
      const f = at.x.mul(15.0).add(tableNoise(vec2(at.x.mul(2.0), at.y.mul(0.9))).x.mul(1.4)).toVar(), rib = abs(fract(f).sub(0.5)).mul(2.0);
      const seen = smoothstep(0.6, 0.2, px.x.mul(15.0)).toVar(), who = hash2D(vec2(floor(f), 2.0));
      const leaf = tableNoise(vec2(f.mul(2.0), at.y.mul(2.2))).x;
      const dry = mix(base, color(0x8f7f62), extra.mul(0.7));
      albedo.assign(dry.mul(mix(float(0.78), who.mul(0.4).add(0.55).mul(float(1.2).sub(rib.mul(rib).mul(0.75))).add(leaf.sub(0.5).mul(0.35)), seen)));
      relief.assign(rib.mul(seen).mul(-0.02));
    }).ElseIf(is(KIND.cloth), () => {
      const t = at.mul(mix(float(420.0), float(190.0), extra)).toVar(), seen = smoothstep(0.7, 0.2, max(px.x, px.y).mul(420.0));
      const thread = abs(fract(t.x).sub(0.5)).add(abs(fract(t.y).sub(0.5))).sub(0.5).mul(seen).mul(0.3);
      albedo.assign(base.mul(thread.add(1.0)).mul(blotch.x.sub(0.5).mul(extra.mul(0.3).add(0.06)).add(1.0)).mul(grain.y.sub(0.5).mul(extra).mul(0.16).add(1.0)));
      // Sacks cut open and sewn together against the sun: each has another colour, and dirt sits in the seams
      If(extra.greaterThan(0.97).and(tint.w.greaterThan(0.1)), () => {
        const sewn = at.div(vec2(0.62, 0.94)).toVar(), row = floor(sewn.y), whose = tableCell(vec2(floor(sewn.x.add(row.mul(0.37))), row)).toVar(), dirt = tableNoise(at.mul(vec2(2.9, 5.3)).add(grain.xy)).toVar();
        const joint = max(filteredPulse(fract(sewn.x.add(row.mul(0.37))), 0.0, 0.03, px.x.div(0.62)), filteredPulse(fract(sewn.y), 0.0, 0.02, px.y.div(0.94))).toVar();
        albedo.mulAssign(whose.x.mul(0.26).add(0.84).mul(dirt.y.mul(0.36).add(0.8)).mul(float(1.0).sub(joint.mul(0.26))));
        albedo.assign(mix(albedo, albedo.mul(color(0xa88f6c)), smoothstep(0.5, 0.95, dirt.x.mul(0.6).add(blotch.z.mul(0.4))).mul(0.6)));
        through.assign(whose.y.mul(0.5).add(0.5).mul(dirt.z.mul(0.4).add(0.72)).mul(float(1.0).sub(joint.mul(0.5))));
      });
      relief.assign(grain.x.mul(0.006));
    }).ElseIf(is(KIND.basket), () => {
      const s = at.mul(34.0).toVar(), c = floor(s).toVar(), over = step(0.5, fract(c.x.add(c.y).mul(0.5))), seen = smoothstep(0.5, 0.15, wide.mul(34.0)).toVar();
      const q = abs(fract(s).sub(0.5)).mul(2.0), hump = mix(q.x, q.y, over);
      const band = step(0.62, fract(at.y.mul(4.3))).mul(over).mul(extra);
      albedo.assign(base.mul(mix(float(0.85), hash2D(c).mul(0.3).add(0.95).sub(hump.mul(hump).mul(0.5)), seen)));
      albedo.assign(mix(albedo, albedo.mul(color(0x7a2f24)).mul(1.6), band));
      relief.assign(hump.mul(seen).mul(-0.003));
    }).ElseIf(is(KIND.clay), () => {
      const turn = sin(at.y.mul(160.0)).mul(near).mul(0.03);
      albedo.assign(base.mul(blotch.x.sub(0.5).mul(0.3).add(grain.y.sub(0.5).mul(0.16)).add(turn).add(1.0)).mul(float(1.0).sub(extra.mul(smoothstep(0.35, 0.6, grain.x.mul(0.4).add(blotch.z.mul(0.6)))).mul(0.45))));
      relief.assign(turn.mul(0.02));
      rough.assign(mix(float(0.9), float(0.5), extra));
    }).ElseIf(is(KIND.metal), () => {
      const dull = extra.mul(blotch.x.mul(0.6).add(grain.y.mul(0.5))).toVar();
      albedo.assign(mix(base, base.mul(color(0x6b5a44)), dull));
      relief.assign(grain.x.mul(0.004));
      rough.assign(mix(float(0.28), float(0.7), dull));
      metal.assign(mix(float(0.95), float(0.55), dull));
    }).ElseIf(is(KIND.shell), () => {
      const L = lumps(at.mul(9.0).add(vec2(grain.x, grain.y).mul(0.5))).toVar(), seen = smoothstep(0.12, 0.03, wide).toVar();
      const nacre = step(0.55, L.z).mul(extra).mul(seen).toVar();
      const ridged = fract(L.x.mul(7.0)).mul(0.25).mul(near);
      albedo.assign(mix(base.mul(L.z.mul(0.5).add(0.62).sub(ridged)), color(0xe9e2d6), nacre.mul(0.7)).mul(mix(float(1.0), smoothstep(0.0, 0.12, L.y).mul(0.55).add(0.45), seen)));
      relief.assign(L.y.mul(seen).mul(0.03));
      rough.assign(mix(float(0.9), float(0.28), nacre));
    }).ElseIf(is(KIND.fret), () => {
      // Eight-pointed stars between crosses, cut through the gypsum
      const q = abs(fract(at).sub(0.5)).toVar(), blur = wide;
      const star = min(max(q.x, q.y), q.x.add(q.y).mul(0.7071).mul(1.08)), hole = smoothstep(float(0.3).add(blur), float(0.3).sub(blur), star);
      const c = vec2(0.5).sub(q), cross = max(min(c.x, c.y), max(c.x, c.y).sub(0.2));
      const cut = mix(max(hole, smoothstep(float(0.06).add(blur), float(0.06).sub(blur), cross)), float(0.36), smoothstep(0.35, 0.8, blur));
      albedo.assign(base.mul(float(1.0).sub(cut.mul(extra).mul(0.85))).mul(blotch.x.mul(0.14).add(0.92)));
      relief.assign(cut.mul(-0.02));
    }).ElseIf(is(KIND.plain), () => {
      albedo.assign(base.mul(grain.x.sub(0.5).mul(0.2).add(fine.y.sub(0.5).mul(near).mul(0.35)).add(1.0)));
      relief.assign(fine.x.mul(0.003).mul(float(1.0).sub(extra)));
      rough.assign(mix(float(0.92), float(0.35), extra));
    }).ElseIf(is(KIND.dark), () => {
      albedo.assign(base.mul(0.3));
      rough.assign(1.0);
    }).ElseIf(is(KIND.roof), () => {
      const L = lumps(p.xz.mul(1.7).add(vec2(grain.x, grain.y).mul(0.3))).toVar();
      const crack = smoothstep(0.035, 0.0, L.y).mul(extra).mul(smoothstep(0.05, 0.01, wide));
      albedo.assign(base.mul(blotch.x.sub(0.5).mul(0.3).add(grain.y.sub(0.5).mul(0.2)).add(1.0)).mul(float(1.0).sub(crack.mul(0.35))));
      relief.assign(crack.mul(-0.006).add(grain.x.mul(0.01)));
    }).Else(() => {
      light.assign(base.mul(extra).mul(grain.x.mul(0.8).add(0.8)).mul(5.0));
    });
    // Little daylight gets under roofs and into corners; pale walls in the shade glow with the light off the sunlit ground
    albedo.mulAssign(shade.mul(0.75).add(0.25));
    light.addAssign(albedo.mul(color(0xffdcae)).mul(skyUniforms.uBounce).mul(0.24).mul(shade).mul(float(1.0).sub(max(normal.y, 0.0))).mul(step(kind, KIND.flame - 0.5)));
    // The sun behind matting and cloth
    light.addAssign(base.mul(skyUniforms.uSunColor).mul(tint.w).mul(through).mul(max(dot(normal, skyUniforms.uSunDir).negate(), 0.0)).mul(1.3));
    return mat4(vec4(albedo, rough), vec4(light, metal), vec4(relief, 0.0, 0.0, 0.0), vec4(0.0));
  })().toVar();

  mat.colorNode = surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  mat.metalnessNode = surface.element(1).w;
  mat.normalNode = bumpNormal(surface.element(2).x);
  if (!own) _built[moving] = mat;
  return mat;
}

export { periodMaterial };
