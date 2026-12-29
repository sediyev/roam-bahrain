import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, mat4, color, attribute, normalView, normalWorldGeometry, positionGeometry, positionView, positionWorld,
  abs, cos, cross, dFdx, dFdy, dot, floor, fract, length, max, min, mix, sign, sin, smoothstep, step
} from 'three/tsl';
import { filteredPulse, skyUniforms, tableCell, tableNoise } from './shading.js';
import { GRAIN, SLOPE, TILE, grainAt, grainTexture } from './grain.js';
import { KIND } from './shapes.js';
import { PHONE } from '../stage.js';

// The one material of everything built: walls, boats, mats, baskets. A vertex attribute tells them apart (KIND in
// shapes.js), so that a whole street is a few draw calls and one shader:
//   aTint  the colour, and in w how much sunlight comes through it
//   aFace  two coordinates, metres or pattern repeats
//   aKind  the kind, its extra value, how much daylight gets there, and the height over the ground (in tens of metres)
// What is painted here settles to its mean as it shrinks below a pixel. The relief comes with its slopes, from the tiles of grain.js or
// worked out beside the pattern; only what is wide and soft is taken from the pixels next to it, which would show at an edge.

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

const SPOUT = { every: 3.7, astray: 0.8 }; // m: where the spouts are along a wall, for the masons (houses.js) and for the streaks below them
/** The places of the spouts on a wall whose own metres run from `from` over `length`; extra: that of its plaster */
function spoutsOn(from, length, extra) {
  const out = [];
  for (let n = Math.floor(from / SPOUT.every) - 1; n * SPOUT.every < from + length; n++) { const u = (n + 0.5) * SPOUT.every + Math.sin(n * 2.1 + extra) * SPOUT.astray - from; if (u > 0.5 && u < length - 0.5) out.push(u); }
  return out;
}

const _built = {};
/** moving: for what travels or swings (a boat under sail, a donkey): its pattern stays on it instead of on the place it passes */
/** own: not the one all others share, for a place with lights of its own */
function periodMaterial({ moving = false, own = false } = {}) {
  if (_built[moving] && !own) return _built[moving];
  grainTexture(); // (now, in a step of the building, and not with the first picture)
  const mat = new THREE.MeshStandardNodeMaterial();
  mat.name = moving ? 'PeriodMoving' : 'Period';
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec2'), more = attribute('aKind', 'vec4');

  const surface = Fn(() => {
    const at = face.toVar(), kind = more.x.mul(255.0).toVar(), extra = more.y.toVar(), shade = more.z.toVar(), up = more.w.mul(10.0).toVar();
    const gx = dFdx(at).toVar(), gy = dFdy(at).toVar(), px = max(abs(gx).add(abs(gy)), vec2(1e-4)).toVar(), wide = max(px.x, px.y).toVar();
    const p = vec3(moving ? positionGeometry : positionWorld).toVar(), normal = normalWorldGeometry.toVar();
    // So that no two walls weather alike: each house (by its age, `extra`) and each place begins somewhere else on the tiles
    const age0 = floor(extra.mul(255.0).add(0.5)).toVar(), lie = at.add(vec2(age0.mul(1.37).add(p.x.mul(0.11)).add(p.z.mul(0.09)), age0.mul(0.83))).toVar();
    const blotch = tableNoise(lie.mul(0.21)).toVar(), grain = tableNoise(lie.mul(1.9)).toVar();
    const age = blotch.x.mul(0.5).add(blotch.y.mul(0.22)).add(grain.w.mul(0.2)).toVar(), ageing = vec2(dFdx(age), dFdy(age)).toVar(); // how far the render has gone; it changes slowly, so that its slope may come from the pixels beside
    const near = smoothstep(0.03, 0.004, wide).toVar(); // 1 within arm's reach .. 0 across the street
    const base = vec3(tint.rgb).toVar(), albedo = vec3(base).toVar(), light = vec3(0.0).toVar();
    const rough = float(0.92).toVar(), through = float(1.0).toVar(), metal = float(0.0).toVar(), relief = float(0.0).toVar(); // relief: metres, what has no slope of its own
    const slope = vec2(0.0).toVar(), lip = float(0.0).toVar(); // slope: metres up for each step along `at`; lip: the same along the edge of what has come off
    const is = (k) => kind.lessThan(k + 0.5);
    // A look into a tile of grain.js: at `q` in tiles, whose step for each of `at` is `k`. x y the slope for each step of `at`, z the height 0 .. 1, w the tone around 0
    // (A telephone takes one sample per point: the fine lines of planks, looked up sharp, beat against the rows of points and turn into dots)
    const blur = (layer) => (PHONE && layer === GRAIN.wood ? 1.8 : 1);
    const look = (layer, q, k) => { const g = grainAt(layer, q, gx.mul(k).mul(blur(layer)), gy.mul(k).mul(blur(layer))).toVar(); return vec4(g.xy.sub(128 / 255).mul(255 / 127 * SLOPE).mul(k).mul(vec2(...TILE[layer])), g.z, g.w.sub(128 / 255)); };
    const lens = (layer, k = 1, off = 0) => { const [u, v] = TILE[layer]; return look(layer, lie.mul(vec2(k / u, k / v)).add(off), vec2(k / u, k / v)); };

    If(is(KIND.stone), () => {
      // Lumps and slabs of coral from the shallows, set in lime mortar; render hides them where it has not come off
      const bare = float(1.0).toVar(), coat = vec3(base).toVar(), hidden = float(0.0).toVar(), lime = vec4(0.0).toVar(), coatRough = float(0.9).toVar();
      If(is(KIND.plaster), () => {
        lime.assign(lens(GRAIN.lime));
        const wave = lens(GRAIN.lime, 0.23, 0.37).toVar(); // the wall itself was never level
        const far = smoothstep(0.004, 0.02, wide).toVar(), tone = mix(lime.w, wave.w.mul(0.3), far).toVar(); // (from afar the small tile would be seen to come again)
        // How far the render has gone: more near the foot, where salt damp rises, and under the parapet
        const foot = up.add(blotch.z.sub(0.5).mul(1.3)).add(grain.z.sub(0.5).mul(0.5)).add(lime.w.mul(0.3)).toVar(), damp = smoothstep(1.0, 0.05, foot).toVar();
        // Weather does not strike at random. A wall that knows its roof (tint.w: its height in tens of metres) suffers under the spouts, along the wet line of the roof and at its foot, and stays whole between
        const roof = tint.w.mul(10.0).toVar(), knows = step(0.05, tint.w).toVar(), below = roof.sub(up).toVar(), line = floor(at.x.div(SPOUT.every)).toVar();
        const aside = at.x.sub(line.add(0.5).mul(SPOUT.every)).sub(sin(line.mul(2.1).add(age0)).mul(SPOUT.astray)).add(grain.x.sub(0.5).mul(0.16)).toVar(), fall = smoothstep(-0.12, 0.25, below).mul(knows).toVar();
        const wet = smoothstep(max(below, 0.0).mul(0.05).add(0.2), 0.02, abs(aside)).mul(fall).mul(smoothstep(5.0, 0.6, below).mul(0.75).add(0.25)).toVar(), beside = smoothstep(0.75, 0.12, abs(aside)).mul(fall).toVar();
        const weak = beside.mul(smoothstep(1.7, 0.1, up).mul(0.1).add(smoothstep(1.8, 0.2, below).mul(0.075))).add(smoothstep(0.34, 0.0, abs(below.add(0.05))).mul(knows).mul(0.05)).sub(knows.mul(smoothstep(0.7, 1.5, up)).mul(smoothstep(0.35, 1.0, below)).mul(0.045)).toVar();
        const rag = tableNoise(lie.mul(6.7)).toVar(); // (their edges are eaten, also from afar)
        const gone = age.add(weak).add(damp.mul(extra.mul(0.12).add(0.12))).add(wave.z.sub(0.5).mul(0.13)).add(rag.x.sub(0.5).mul(0.075)).add(lime.z.sub(0.5).mul(0.03)).add(lime.w.mul(0.05)).sub(mix(float(0.93), float(0.6), extra)).toVar();
        through.assign(0.0);
        const soft = max(wide.mul(0.16), 0.0032).add(far.mul(0.02)).toVar(), step3 = (from) => smoothstep(soft.negate(), soft, gone.add(from)).toVar();
        bare.assign(step3(0));
        const thin = step3(0.034).toVar(), rise = (from) => { const q = gone.add(from).div(soft).toVar(); return max(float(1.0).sub(q.mul(q)), 0.0).mul(0.75).div(soft); };
        lip.assign(rise(0).mul(-0.02).add(rise(0.034).mul(-0.0035)).mul(smoothstep(0.05, 0.012, wide)));
        // Two coats: the lime wash that everybody sees, and the rougher, browner one under it, where the first has flaked off
        // Rain runs down in dark streaks from the parapet and the spouts, and washes the lime thin between them
        const run = tableNoise(vec2(lie.x.mul(3.1).add(lime.w.mul(0.3)), at.y.mul(0.09))).toVar();
        const rain = smoothstep(0.56, 0.95, run.x.mul(0.6).add(blotch.w.mul(0.4))).mul(smoothstep(0.6, 2.6, up)).mul(extra.mul(0.8).add(0.12)).mul(tone.mul(1.2).add(0.8)).toVar();
        const wash = base.mul(blotch.w.sub(0.5).mul(extra.mul(0.26).add(0.12)).add(run.y.sub(0.5).mul(extra.mul(0.16).add(0.03))).add(tone.mul(0.34)).add(grain.x.sub(0.5).mul(0.07)).add(1.03)).toVar();
        // (mended here and there with a lime of another day)
        const mended = smoothstep(0.0, far.mul(0.1).add(0.014), blotch.z.mul(0.6).add(grain.y.mul(0.32)).add(rag.y.sub(0.5).mul(0.07)).add(lime.w.mul(0.05)).sub(0.61)).toVar();
        wash.assign(mix(wash, mix(wash, color(0xe6dcc6), 0.34), mended.mul(far.mul(-0.6).add(1.0))));
        const under = base.mul(color(0xddceb8)).mul(tone.mul(0.7).add(grain.x.sub(0.5).mul(0.24)).add(1.0));
        coat.assign(mix(wash, under, thin.mul(0.7)));
        coat.assign(mix(coat, coat.mul(color(0xa8906c)), rain.min(1.0).mul(0.75)));
        coat.mulAssign(beside.mul(smoothstep(3.0, 0.5, below)).mul(0.07).add(1.0)); // (washed pale beside the streak, dark with dust and algae in it)
        coat.assign(mix(coat, coat.mul(color(0x8f7c5c)), wet.mul(run.y.mul(0.7).add(0.45)).min(1.0).mul(sin(line.mul(4.7).add(age0)).mul(0.24).add(0.46))));
        // The colour of the street climbs the foot of a wall, and what splashes there; the damp leaves a rim of salt where it ends
        coat.assign(mix(coat, coat.mul(color(0xab9674)), smoothstep(1.0, -0.1, foot).mul(0.95)));
        coat.assign(mix(coat, color(0xe9e2d2), smoothstep(0.09, 0.0, abs(foot.sub(0.82))).mul(smoothstep(0.4, 0.8, grain.y)).mul(smoothstep(0.35, 0.9, shade)).mul(0.34)));
        // Dust lies in the hollows, the ridges are rubbed pale. The broken edge of the render shows its white inside
        coat.mulAssign(mix(smoothstep(0.2, 0.62, lime.z), float(0.75), far).mul(0.16).add(0.87));
        coat.mulAssign(float(1.0).add(smoothstep(soft.mul(7.0), 0.0, gone.negate()).mul(0.2)));
        hidden.assign(smoothstep(0.03, 0.0, gone).mul(bare)); // (the coat is as thick as a finger and throws a shade on the stones behind it)
        If(near.greaterThan(0.01), () => {
          const sand = lens(GRAIN.lime, 6.3, 0.19);
          slope.addAssign(sand.xy.mul(near).mul(0.42));
          coat.mulAssign(sand.w.mul(near).mul(0.4).add(1.0));
        });
        // Hair cracks, wandering down the wall and breaking off (never closing to a ring)
        const crack = smoothstep(0.011, 0.002, abs(fract(at.x.mul(0.31).add(at.y.mul(0.07)).add(blotch.w.mul(0.9)).add(grain.w.mul(0.2)).add(lime.w.mul(0.05))).sub(0.5))).mul(smoothstep(0.5, 0.68, blotch.y.mul(0.5).add(grain.y.mul(0.5)))).mul(smoothstep(0.02, 0.006, wide));
        coat.mulAssign(float(1.0).sub(crack.mul(0.4)));
        slope.addAssign(lime.xy.mul(mix(float(1.0), float(1.5), thin)).add(wave.xy.mul(far.mul(-0.32).add(0.62))));
        coatRough.assign(mix(float(0.9), float(0.97), thin).sub(lime.w.mul(0.14)));
      });
      albedo.assign(coat);
      rough.assign(coatRough);
      If(bare.greaterThan(0.003), () => {
        const s = lens(GRAIN.coral).toVar(), whose = tableNoise(lie.mul(1.1).add(40.0)).toVar();
        // The mortar stands high in places, so that only the heads of the stones look out of it, and is washed out in others
        const level = whose.z.mul(0.42).add(grain.y.mul(0.24)).add(0.1).sub(extra.mul(0.2)).toVar(), joint = smoothstep(0.05, -0.05, s.z.sub(level)).toVar(), clay = s.w.sub(0.5).toVar();
        const stone = mix(color(0x7d7467), color(0xcdc0a3), s.w.mul(1.3).add(whose.x.sub(0.5).mul(0.5)).add(0.5).clamp(0, 1)).mul(mix(vec3(0.97, 1.0, 1.0), vec3(1.05, 0.98, 0.87), whose.y)).toVar();
        const head = stone.toVar();
        stone.mulAssign(smoothstep(-0.12, 0.3, s.z.sub(level.min(0.24))).mul(0.6).add(0.4)); // (little light gets between the stones)
        stone.assign(mix(stone, color(0xb9a88c).mul(whose.w.mul(0.3).add(0.74)).mul(clay.mul(0.16).add(1.08)).mul(smoothstep(0.0, 0.3, level.add(s.z.mul(0.3))).mul(0.4).add(0.6)).min(head.mul(0.66)), joint)); // (it lies deeper than their heads: never brighter than they are)
        albedo.assign(mix(albedo, stone.mul(hidden.mul(-0.5).add(1.0)), bare));
        slope.assign(mix(slope, s.xy.mul(joint.mul(-0.75).add(1.0)), bare));
        rough.assign(mix(rough, float(0.95), bare));
      });
    }).ElseIf(is(KIND.wood), () => {
      // What boats go through (tint.w, from boats.js): 0.2 planks of a hull, 0.4 its bottom under tallow, 0.6 a deck, 0.8 a rail
      const use = tint.w.toVar(), isHull = step(0.1, use).mul(step(use, 0.3)).toVar(), isBottom = step(0.3, use).mul(step(use, 0.5)).toVar(), isDeck = step(0.5, use).mul(step(use, 0.7)).toVar(), isRail = step(0.7, use).toVar();
      through.assign(0.0);
      at.x.addAssign(isDeck.mul(sin(at.x.mul(2.4)).mul(0.2).add(sin(at.x.mul(1.13)).mul(0.24)))); // (no two planks of a deck are as wide)
      const board = floor(at.x).toVar(), f = fract(at.x).toVar(), own = tableCell(vec2(board, 5.0)).toVar(), seen = smoothstep(0.5, 0.12, px.x).toVar(), gap = filteredPulse(f, 0.0, 0.035, px.x).toVar();
      const g = look(GRAIN.wood, vec2(f.mul(0.55).add(own.x), at.y.div(2.4).add(own.y.mul(7.0))), vec2(0.55, 1 / 2.4)).toVar();
      const worn = smoothstep(0.42, 0.75, grain.y.mul(0.5).add(blotch.x.mul(0.5)).add(g.w.mul(0.2))).toVar(), silver = mix(base, color(0xa39a8a), extra.mul(worn.mul(0.5).add(0.45)).mul(0.85)).toVar();
      // Sun, salt and hands: the ridges of the grain bleach and are rubbed, the pores and cracks stay dark
      const seam = gap.mul(mix(float(0.72), smoothstep(0.3, 0.6, grain.z).mul(0.4).add(0.34), isHull)).toVar();
      albedo.assign(silver.mul(own.z.sub(0.5).mul(0.3).add(g.w.mul(isDeck.mul(-0.36).add(0.92))).add(blotch.y.sub(0.5).mul(0.24)).add(1.0).max(0.12)).mul(float(1.0).sub(seam)));
      albedo.mulAssign(smoothstep(0.1, 0.0, min(f, float(1.0).sub(f))).mul(seen).mul(-0.22).add(1.0));
      slope.assign(g.xy.mul(vec2(mix(0.9, 1.5, extra), 1.0)));
      slope.x.addAssign(smoothstep(0.075, 0.0, f).sub(smoothstep(0.925, 1.0, f)).mul(seen).mul(0.09)); // (the edges of the boards are not sharp)
      If(near.greaterThan(0.01), () => { const h = look(GRAIN.wood, vec2(at.x.mul(2.3).add(own.w), at.y.mul(1.7)), vec2(2.3, 1.7)); albedo.mulAssign(h.w.mul(near).mul(0.5).add(1.0)); slope.addAssign(h.xy.mul(near).mul(0.16)); });
      rough.assign(mix(float(0.5), float(0.88), extra).sub(g.w.mul(0.35)).add(worn.sub(0.5).mul(0.16)).clamp(0.3, 1.0));
      If(use.greaterThan(0.1), () => {
        // Each plank is of another tree and ends somewhere: three to four metres of it, then the next
        const way = at.y.div(3.4).add(own.y.mul(5.0)).toVar(), piece = tableCell(vec2(board.add(31.0), floor(way))).toVar(), butt = filteredPulse(fract(way), 0.0, 0.0035, px.y.div(3.4)).toVar();
        const tone = piece.x.sub(0.5).mul(mix(float(0.42), float(0.13), isBottom)).toVar(), warm = piece.y.sub(0.5).mul(0.12).toVar();
        albedo.mulAssign(vec3(tone.add(1.0).add(warm), tone.add(1.0), tone.add(1.0).sub(warm)));
        albedo.mulAssign(float(1.0).sub(butt.mul(0.6).mul(float(1.0).sub(isRail))));
        slope.x.addAssign(piece.z.sub(0.5).mul(0.07).mul(seen).mul(float(1.0).sub(isRail)));
        const lie2 = tableNoise(at.mul(vec2(0.45, 0.9)).add(3.3)).toVar(), smear = tableNoise(at.mul(vec2(3.1, 0.55)).add(8.1)).toVar();
        // Iron nails, two to every frame, and the rust that weeps from some of them
        const frames = at.y.div(0.37).toVar(), nail = tableCell(vec2(board.mul(3.0).add(7.0), floor(frames))).toVar(), across = fract(frames).sub(0.5).sub(nail.x.sub(0.5).mul(0.2)).mul(0.37).toVar();
        const low = f.sub(0.17).sub(nail.y.sub(0.5).mul(0.06)).mul(0.2).toVar(), top = f.sub(0.83).sub(nail.z.sub(0.5).mul(0.06)).mul(0.2).toVar();
        const head = (up) => smoothstep(0.014, 0.008, length(vec2(across, up))), tear = (up) => smoothstep(0.016, 0.003, abs(across.add(up.mul(nail.w.sub(0.5)).mul(0.2)))).mul(smoothstep(-0.17, -0.01, up)).mul(step(up, 0.004));
        const iron = max(head(low), head(top)).mul(smoothstep(0.009, 0.003, px.y)).mul(float(1.0).sub(isRail)).mul(float(1.0).sub(isBottom)).toVar();
        const weeps = max(tear(low), tear(top).mul(1.1)).mul(smoothstep(0.35, 0.8, nail.w)).mul(isHull.add(isBottom.mul(0.45))).mul(smoothstep(0.012, 0.004, px.y)).toVar();
        albedo.assign(mix(albedo, color(0x5a2f17).mul(0.8), weeps.min(1.0).mul(0.62)));
        albedo.assign(mix(albedo, color(0x33261d), iron.mul(0.85)));
        // Shark oil, rubbed in with a rag: it lies dark and shining here, dried out there; salt has bloomed on what the spray reaches
        const oil = smoothstep(0.38, 0.64, lie2.x.mul(0.6).add(smear.x.mul(0.4))).mul(isHull).toVar(), salt = smoothstep(0.5, 0.78, lie2.y.mul(0.5).add(smear.y.mul(0.35)).add(grain.x.mul(0.15))).mul(isHull.add(isRail.mul(0.35))).toVar();
        albedo.mulAssign(oil.mul(-0.24).add(1.0));
        albedo.assign(mix(albedo, color(0xc9c1b0), salt.mul(float(1.0).sub(oil.mul(0.7))).mul(0.3)));
        rough.assign(mix(rough, float(0.34), oil.mul(0.75)));
        rough.assign(mix(rough, float(0.92), salt.mul(0.6)));
        // Tallow and lime, smeared on with the hand, rubbed thin by sand and weed until the wood looks through
        const thinned = smoothstep(0.5, 0.72, smear.x.mul(0.5).add(lie2.z.mul(0.35)).add(g.w.mul(0.3)).add(0.02)).mul(isBottom).toVar();
        albedo.assign(mix(albedo, color(0x6d5a45).mul(g.w.mul(0.9).add(1.0)), thinned.mul(0.42)));
        albedo.mulAssign(smear.y.sub(0.5).mul(isBottom).mul(0.2).add(1.0));
        slope.addAssign(smear.zw.sub(0.5).mul(vec2(0.5, 0.12)).mul(isBottom).mul(near));
        rough.assign(mix(rough, mix(float(0.55), float(0.85), thinned), isBottom));
        // A deck: pale and smooth where feet go, grey and rough where they do not, dark where something wet has lain, white dust of shells in the grain
        const path = smoothstep(0.36, 0.6, tableNoise(vec2(at.x.mul(0.085), at.y.mul(0.13)).add(1.7)).x.mul(0.7).add(lie2.w.mul(0.3))).mul(isDeck).toVar(), damp = smoothstep(0.6, 0.67, tableNoise(at.mul(vec2(0.17, 1.0)).mul(0.62).add(5.9)).y.mul(0.72).add(grain.y.mul(0.28))).mul(isDeck).toVar();
        const dust = smoothstep(0.52, 0.8, tableNoise(at.mul(vec2(0.17, 1.0)).mul(0.8).add(21.3)).z.mul(0.7).add(grain.w.mul(0.3))).mul(isDeck).mul(float(1.0).sub(damp)).toVar();
        albedo.assign(mix(albedo, mix(base, vec3(dot(base, vec3(0.33))), 0.25).mul(g.w.mul(0.45).add(1.14)), path.mul(0.6)));
        albedo.assign(mix(albedo, color(0xd8d1c0), dust.mul(smoothstep(0.25, -0.1, g.w).mul(0.5).add(0.2)).mul(0.6)));
        albedo.mulAssign(damp.mul(-0.42).add(1.0));
        rough.assign(mix(rough, float(0.62), path.mul(0.6)));
        rough.assign(mix(rough, float(0.2), damp.mul(0.85)));
        slope.mulAssign(isDeck.mul(-0.4).add(1.0).mul(float(1.0).sub(path.mul(0.45))).mul(float(1.0).sub(damp.mul(0.5)))); // (feet have worn the ridges down)
        // A rail: forty years of hands and ropes have polished it
        const held = smoothstep(0.3, 0.62, lie2.x.mul(0.55).add(grain.x.mul(0.45))).mul(isRail).toVar();
        albedo.assign(mix(albedo, base.mul(vec3(0.98, 0.85, 0.7)).mul(g.w.mul(0.5).add(0.98)), held.mul(0.6)));
        rough.assign(mix(rough, float(0.36), held.mul(0.8)));
        slope.mulAssign(held.mul(-0.4).add(1.0));
      });
    }).ElseIf(is(KIND.pole), () => {
      const g = look(GRAIN.wood, vec2(at.x.mul(0.8).add(p.x.mul(0.31)), at.y.div(1.7).add(p.z.mul(0.27))), vec2(0.8, 1 / 1.7)).toVar(), knots = smoothstep(0.7, 0.85, tableNoise(vec2(at.x.mul(3.0), at.y.mul(1.4).add(p.z))).x);
      albedo.assign(base.mul(g.w.mul(extra.mul(0.7).add(0.7)).add(grain.x.sub(0.5).mul(0.3)).add(1.0).max(0.15)).mul(float(1.0).sub(knots.mul(0.34))));
      slope.assign(g.xy.mul(extra.mul(1.6).add(0.9)));
      rough.assign(0.88);
    }).ElseIf(is(KIND.rope), () => {
      const q = fract(at.x.mul(2.0).add(at.y.mul(14.0))).toVar(), side = q.mul(2.0).sub(1.0).toVar(), seen = smoothstep(0.03, 0.008, px.y).toVar(), hair = tableNoise(vec2(at.x.mul(38.0).sub(at.y.mul(60.0)), at.y.mul(170.0))).x.sub(0.5).mul(near);
      albedo.assign(mix(base, color(0x2a221b), extra.mul(0.7)).mul(mix(float(0.8), float(1.12).sub(side.mul(side).mul(0.62)), seen)).mul(hair.mul(0.7).add(1.0)));
      slope.assign(vec2(2.0, 14.0).mul(side.mul(-0.011)).mul(seen));
    }).ElseIf(is(KIND.matting), () => {
      // Strips of palm leaf, each over two and under two, in bands sewn together. No band has the colour of the next; age bleaches and
      // stains them, and wears them thin, until the light comes through in points
      const strip = at.mul(24.0).toVar(), cell = floor(strip).toVar(), over = step(0.5, fract(cell.x.sub(cell.y).mul(0.25)));
      const seen = smoothstep(0.5, 0.15, wide.mul(24.0)).toVar(), who = tableCell(cell).toVar();
      const q = abs(fract(strip).sub(0.5)).mul(2.0).toVar(), hump = mix(q.x, q.y, over).toVar();
      const fibre = tableNoise(mix(vec2(strip.x.mul(6.0), strip.y.mul(0.7)), vec2(strip.x.mul(0.7), strip.y.mul(6.0)), over)).x.sub(0.5).mul(near);
      const leaf = who.x.sub(0.5).mul(0.46).add(1.0).add(fibre.mul(0.34)).sub(hump.mul(hump).mul(hump).mul(0.5));
      const band = at.x.mul(1.35).toVar(), seam = filteredPulse(fract(band), 0.0, 0.035, px.x.mul(1.35)), own = tableCell(vec2(floor(band), 9.0)).toVar();
      const along = tableNoise(vec2(at.x.mul(6.0), at.y.mul(0.7))).toVar(), stain = smoothstep(0.52, 0.75, blotch.x.mul(0.5).add(grain.x.mul(0.5))).toVar();
      const old = mix(base, color(0x8f8a7c), extra.mul(blotch.y.mul(0.5).add(own.x.mul(0.5)))).mul(own.y.mul(0.3).add(0.82)).mul(along.x.mul(0.3).add(0.85));
      albedo.assign(old.mul(mix(float(0.86), leaf, seen)).mul(float(1.0).sub(stain.mul(extra).mul(0.5))).mul(float(1.0).sub(seam.mul(0.3))));
      const w = sign(fract(strip).sub(0.5)).mul(q).mul(seen).mul(-0.3);
      slope.assign(vec2(w.x.mul(float(1.0).sub(over)), w.y.mul(over)).add(lens(GRAIN.lime, 0.8).xy.mul(0.8)));
      rough.assign(who.y.mul(0.16).add(0.66).add(extra.mul(0.16)));
      // Overhead: dark where two mats lie on each other or dirt has gathered, bright where one is worn, and the sky itself through the holes
      const fine = tableNoise(lie.mul(11.0)).z, thin = along.y.mul(0.34).add(grain.y.mul(0.33)).add(fine.mul(0.33)).toVar(), lifted = step(0.2, tint.w).mul(smoothstep(-0.2, -0.6, normal.y));
      through.assign(thin.mul(1.9).sub(0.16).mul(float(1.0).sub(stain.mul(0.55))).mul(mix(float(0.85), float(1.15).sub(hump.mul(hump).mul(0.75)), seen)));
      // Where it has torn, each strip has broken at another place: they stick out into the hole at all lengths, and thin towards their ends
      const torn = tableNoise(at.mul(vec2(1.5, 0.62)).add(5.0)).x.mul(0.56).add(tableNoise(at.mul(vec2(4.3, 2.1)).add(90.0)).y.mul(0.28)).add(tableNoise(at.mul(vec2(11.0, 7.0)).add(40.0)).z.mul(0.16)).add(extra.mul(0.03)).toVar(), TORN = 0.735;
      const frays = smoothstep(TORN - 0.09, TORN + 0.05, torn).toVar(), gone = (own, off) => smoothstep(TORN - 0.012, TORN + 0.012, torn.add(own.sub(0.5).mul(0.17)).add(off.sub(0.55).max(0).mul(frays).mul(0.34)));
      const slit = gone(tableCell(vec2(cell.x, 31.0)).x, q.x).mul(gone(tableCell(vec2(cell.y, 77.0)).y, q.y)).toVar();
      const hole = slit.max(step(0.9, who.z).mul(smoothstep(0.66, 0.92, q.x)).mul(smoothstep(0.66, 0.92, q.y)).mul(smoothstep(0.4, 0.6, thin)).mul(seen)).mul(lifted);
      albedo.mulAssign(frays.mul(-0.3).add(1)); // (single strips against the sky are dark)
      albedo.mulAssign(float(1.0).sub(hole));
      light.assign(skyUniforms.uHorizon.mul(vec3(0.66, 0.84, 1.06)).mul(hole).mul(0.6));
    }).ElseIf(is(KIND.thatch), () => {
      const f = at.x.mul(15.0).add(tableNoise(vec2(at.x.mul(2.0), at.y.mul(0.9))).x.mul(1.4)).toVar(), side = fract(f).mul(2.0).sub(1.0).toVar(), rib = abs(side);
      const seen = smoothstep(0.6, 0.2, px.x.mul(15.0)).toVar(), who = tableCell(vec2(floor(f), 2.0)).toVar();
      const leaf = tableNoise(vec2(f.mul(5.0), at.y.mul(2.2))).x.sub(0.5);
      const dry = mix(base, color(0x8f7f62), extra.mul(0.7));
      albedo.assign(dry.mul(mix(float(0.78), who.x.mul(0.5).add(0.55).mul(float(1.2).sub(rib.mul(rib).mul(0.8))).add(leaf.mul(0.5)), seen)));
      slope.x.assign(side.mul(-0.45).add(who.y.sub(0.5).mul(0.3)).add(leaf.mul(0.9).mul(near)).mul(seen));
      rough.assign(who.z.mul(0.2).add(0.72));
    }).ElseIf(is(KIND.cloth), () => {
      const fine = mix(float(1.7), float(0.8), extra).toVar(), w = look(GRAIN.weave, at.mul(fine.div(TILE[GRAIN.weave][0])), vec2(1.0).mul(fine.div(TILE[GRAIN.weave][0]))).toVar();
      const crease = lens(GRAIN.lime, 0.9, 0.4).toVar();
      albedo.assign(base.mul(w.w.mul(0.75).add(crease.w.mul(0.16)).add(1.0)).mul(blotch.x.sub(0.5).mul(extra.mul(0.3).add(0.06)).add(1.0)).mul(grain.y.sub(0.5).mul(extra).mul(0.16).add(1.0)));
      through.assign(w.w.mul(1.5).add(1.0));
      // Sacks cut open and sewn together against the sun: each has another colour, and dirt sits in the seams
      If(extra.greaterThan(0.97).and(tint.w.greaterThan(0.1)), () => {
        const sewn = at.div(vec2(0.62, 0.94)).toVar(), row = floor(sewn.y), whose = tableCell(vec2(floor(sewn.x.add(row.mul(0.37))), row)).toVar(), dirt = tableNoise(at.mul(vec2(2.9, 5.3)).add(grain.xy)).toVar();
        const joint = max(filteredPulse(fract(sewn.x.add(row.mul(0.37))), 0.0, 0.03, px.x.div(0.62)), filteredPulse(fract(sewn.y), 0.0, 0.02, px.y.div(0.94))).toVar();
        albedo.mulAssign(whose.x.mul(0.26).add(0.84).mul(dirt.y.mul(0.36).add(0.8)).mul(float(1.0).sub(joint.mul(0.26))));
        albedo.assign(mix(albedo, albedo.mul(color(0xa88f6c)), smoothstep(0.5, 0.95, dirt.x.mul(0.6).add(blotch.z.mul(0.4))).mul(0.6)));
        through.mulAssign(whose.y.mul(0.5).add(0.5).mul(dirt.z.mul(0.4).add(0.72)).mul(float(1.0).sub(joint.mul(0.5))));
      });
      slope.assign(w.xy.mul(0.9).add(crease.xy.mul(1.1)));
    }).ElseIf(is(KIND.basket), () => {
      const s = at.mul(34.0).toVar(), c = floor(s).toVar(), over = step(0.5, fract(c.x.add(c.y).mul(0.5))), seen = smoothstep(0.5, 0.15, wide.mul(34.0)).toVar(), who = tableCell(c).toVar();
      const q = abs(fract(s).sub(0.5)).mul(2.0).toVar(), hump = mix(q.x, q.y, over).toVar();
      const band = step(0.62, fract(at.y.mul(4.3))).mul(over).mul(extra);
      albedo.assign(base.mul(mix(float(0.85), who.x.mul(0.36).add(0.95).sub(hump.mul(hump).mul(hump).mul(0.6)), seen)).mul(blotch.x.mul(0.2).add(grain.x.mul(0.2)).add(0.8)));
      albedo.assign(mix(albedo, albedo.mul(color(0x7a2f24)).mul(1.6), band));
      const w = sign(fract(s).sub(0.5)).mul(q).mul(seen).mul(-0.36);
      slope.assign(vec2(w.x.mul(float(1.0).sub(over)), w.y.mul(over)));
      rough.assign(who.y.mul(0.2).add(0.7));
    }).ElseIf(is(KIND.clay), () => {
      const turn = sin(at.y.mul(160.0)).mul(near).mul(0.03), g = look(GRAIN.lime, vec2(at.x.mul(0.05).add(p.x.mul(0.31)), at.y.mul(0.7).add(p.z.mul(0.27))), vec2(0.05, 0.7)).toVar(), cloud = tableNoise(vec2(at.x.mul(0.31).add(p.x), at.y.mul(3.4).add(p.z))).toVar();
      const wet = extra.mul(smoothstep(0.35, 0.6, cloud.x.mul(0.6).add(cloud.z.mul(0.2)).add(at.y.mul(-0.1)).add(0.12))).toVar(), bloom = smoothstep(0.5, 0.85, cloud.y.mul(0.7).add(g.w.mul(0.5)).add(0.15)); // (salts that the water has left on the outside)
      albedo.assign(base.mul(cloud.w.sub(0.5).mul(0.36).add(turn).add(g.w.mul(0.6)).add(1.0)).mul(float(1.0).sub(wet.mul(0.42))));
      albedo.assign(mix(albedo, color(0xcfc2a8), bloom.mul(0.26).mul(float(1.0).sub(wet))));
      slope.assign(vec2(g.x.mul(0.5), g.y.mul(0.5).add(cos(at.y.mul(160.0)).mul(near).mul(0.07))));
      rough.assign(mix(float(0.9), float(0.5), extra).sub(g.w.mul(0.2)));
    }).ElseIf(is(KIND.metal), () => {
      const g = lens(GRAIN.lime, 1.9).toVar(), dull = extra.mul(blotch.x.mul(0.4).add(grain.y.mul(0.4)).add(g.w.mul(0.8)).add(0.12)).clamp(0, 1).toVar();
      albedo.assign(mix(base, base.mul(color(0x6b5a44)), dull));
      slope.assign(g.xy.mul(extra.mul(0.24).add(0.05))); // (beaten by hand)
      rough.assign(mix(float(0.24), float(0.7), dull).sub(g.w.mul(0.2)).clamp(0.12, 1));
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
      albedo.assign(base.mul(float(1.0).sub(cut.mul(extra).mul(0.85))).mul(blotch.x.mul(0.14).add(grain.x.mul(0.1)).add(0.87)));
      relief.assign(cut.mul(-0.02));
    }).ElseIf(is(KIND.plain), () => {
      const g = lens(GRAIN.lime, 3.0).toVar();
      albedo.assign(base.mul(grain.x.sub(0.5).mul(0.2).add(g.w.mul(near.mul(0.5).add(0.15))).add(1.0)));
      slope.assign(g.xy.mul(float(1.0).sub(extra)).mul(0.34));
      rough.assign(mix(float(0.92), float(0.35), extra).sub(g.w.mul(0.12)));
    }).ElseIf(is(KIND.dark), () => {
      albedo.assign(base.mul(0.3));
      rough.assign(1.0);
    }).ElseIf(is(KIND.roof), () => {
      const g = lens(GRAIN.sand, 0.6).toVar(), c = lens(GRAIN.coral, 0.36, 0.3).toVar(), crack = smoothstep(0.26, 0.12, c.z).mul(extra).mul(smoothstep(0.05, 0.01, wide));
      albedo.assign(base.mul(blotch.x.sub(0.5).mul(0.34).add(grain.y.sub(0.5).mul(0.2)).add(g.w.mul(0.4)).add(1.0)).mul(float(1.0).sub(crack.mul(0.4))));
      slope.assign(g.xy.mul(0.8));
    }).ElseIf(is(KIND.flame), () => {
      light.assign(base.mul(extra).mul(grain.x.mul(0.8).add(0.8)).mul(5.0));
    }).Else(() => {
      // Earth of a yard, trodden by bare feet for years: beaten hard and pale where people go, loose sand, ash and straw beside it. extra: how loose
      const far = lens(GRAIN.sand, 0.31, 0.6).toVar(), g = lens(GRAIN.sand, 1.07).toVar(), hard = smoothstep(0.62, 0.4, grain.x.mul(0.45).add(blotch.y.mul(0.35)).add(far.z.mul(0.2)).add(extra.mul(0.3)).sub(0.1)).toVar();
      albedo.assign(base.mul(mix(vec3(0.98, 0.93, 0.85), vec3(1.06), hard)).mul(blotch.x.sub(0.5).mul(0.3).add(grain.z.sub(0.5).mul(0.24)).add(far.w.mul(0.4)).add(g.w.mul(mix(0.75, 0.42, hard))).add(1.0)));
      albedo.mulAssign(smoothstep(0.15, 0.6, g.z).mul(0.24).add(0.8));
      const swept = tableNoise(lie.mul(vec2(2.1, 17.0)).add(grain.zw)).x.sub(0.5).mul(hard).mul(smoothstep(0.03, 0.01, wide)).toVar(); // (the broom's strokes)
      albedo.mulAssign(swept.mul(0.16).add(1.0));
      slope.assign(g.xy.mul(mix(float(0.62), float(0.2), hard)).add(far.xy.mul(0.5)));
      If(near.greaterThan(0.01), () => { const s = lens(GRAIN.sand, 5.3, 0.2); slope.addAssign(s.xy.mul(near).mul(mix(float(0.12), float(0.05), hard))); albedo.mulAssign(s.w.mul(near).mul(0.7).add(1.0)); });
      // Straw
      const cell = floor(at.mul(6.5)).toVar(), who = tableCell(cell.add(17.0)).toVar(), q = fract(at.mul(6.5)).sub(0.5).sub(who.xy.sub(0.5).mul(0.4)).toVar(), a = who.z.mul(6.28), cs = cos(a), sn = sin(a), along = q.x.mul(cs).add(q.y.mul(sn)), off = q.y.mul(cs).sub(q.x.mul(sn)).add(along.mul(along).mul(0.6));
      const straw = smoothstep(0.03, 0.014, abs(off)).mul(smoothstep(0.34, 0.28, abs(along))).mul(step(who.w, extra.mul(0.3).add(float(1.0).sub(hard).mul(0.22)))).mul(near);
      albedo.assign(mix(albedo, base.mul(color(0xffe2a0)).mul(1.25), straw.mul(0.75)));
      rough.assign(mix(float(0.97), float(0.86), hard));
    });
    // Little daylight gets under roofs and into corners; pale walls in the shade glow with the light off the sunlit ground
    albedo.mulAssign(shade.mul(0.75).add(0.25));
    light.addAssign(albedo.mul(color(0xffdcae)).mul(skyUniforms.uBounce).mul(0.24).mul(shade).mul(float(1.0).sub(max(normal.y, 0.0))).mul(float(1.0).sub(step(KIND.flame - 0.5, kind).mul(step(kind, KIND.flame + 0.5)))));
    // The sun behind matting and cloth
    light.addAssign(base.mul(skyUniforms.uSunColor).mul(tint.w).mul(through).mul(max(dot(normal, skyUniforms.uSunDir).negate(), 0.0)).mul(1.3));
    return mat4(vec4(albedo, rough), vec4(light, metal), vec4(relief, vec2(dot(slope, gx), dot(slope, gy)).add(ageing.mul(lip)), 0.0), vec4(0.0));
  })().toVar();

  mat.colorNode = surface.element(0).xyz;
  mat.roughnessNode = surface.element(0).w;
  mat.emissiveNode = surface.element(1).xyz;
  mat.metalnessNode = surface.element(1).w;
  mat.normalNode = Fn(() => {
    // How the height changes from this pixel to the next ones, turned into the slope of the surface (after Mikkelsen)
    const n = normalView.toVar(), over = positionView.dFdx().toVar(), down = positionView.dFdy().toVar(), r1 = cross(down, n).toVar(), r2 = cross(n, over).toVar(), det = dot(over, r1).toVar();
    const h = surface.element(2).toVar(), across = h.yz.add(vec2(dFdx(h.x), dFdy(h.x))).toVar();
    return n.mul(abs(det)).sub(r1.mul(across.x).add(r2.mul(across.y)).mul(sign(det))).normalize();
  })();
  if (!own) _built[moving] = mat;
  return mat;
}

export { periodMaterial, spoutsOn };
