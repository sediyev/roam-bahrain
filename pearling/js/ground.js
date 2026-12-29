import * as THREE from 'three/webgpu';
import {
  abs, asin, attribute, cameraViewMatrix, clamp, color, cos, dFdx, dFdy, dot, exp, exp2, float, floor, Fn, fract, If, length, log2, max, mix, normalize, normalWorldGeometry,
  positionWorld, property, sin, smoothstep, step, vec2, vec3, vec4
} from 'three/tsl';
import { skyUniforms, tableCell, tableNoise } from './engine/shading.js';
import { GRAIN, SLOPE, TILE, grainAt, grainTexture } from './engine/grain.js';
import { mulberry32 } from './engine/random.js';
import { under } from './covers.js';
import { heightAt as landAt } from './land.js';
import { LANE } from './way.js';
import { LAP, lapPhase, raysAt, tide } from './sea.js';
import { PHONE } from './stage.js';

// The ground: lanes of trodden sand and crushed shell, the beach, and the sand under the shallows

/** Where a place lies in the lane: metres along it, metres to the south of its middle, and 1 in it .. 0 on the shore and in the yards */
function laneAt(x, z) {
  let s = 0, best = null, off = Infinity;
  for (let i = 0; i + 1 < LANE.length; i++) {
    const [ax, az] = LANE[i], dx = LANE[i + 1][0] - ax, dz = LANE[i + 1][1] - az, l = Math.hypot(dx, dz), t = ((x - ax) * dx + (z - az) * dz) / l, side = ((z - az) * dx - (x - ax) * dz) / l;
    const d = Math.hypot(Math.max(0, -t, t - l), side);
    if (d < off) { off = d; best = [s + t, side]; }
    s += l;
  }
  const ends = Math.min(1, Math.max(0, (best[0] - 9) / 9));
  return off < 4 ? [...best, ends] : [0, 0, 0];
}

/** A grid over the land around `centre`, its cells small near by and growing outwards; heights: another land than that of land.js */
function gridGeometry(rings, centre, heightAt) {
  const axis = [0];
  let at = 0, step = PHONE ? 1.7 : 0.8;
  while (at < rings) {
    if (at > 70) step *= PHONE ? 1.2 : 1.13;
    at += step;
    axis.push(at);
  }
  const line = [...axis.slice(1).reverse().map((v) => -v), ...axis], n = line.length;
  const position = new Float32Array(n * n * 3), normal = new Float32Array(n * n * 3), place = new Float32Array(n * n * 4), index = [], town = heightAt === landAt;
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k += 3) {
      const x = line[i] + centre.x, z = line[j] + centre.z, y = heightAt(x, z), e = 0.6;
      const near = Math.hypot(line[i], line[j]) < 160;
      const nx = near ? (heightAt(x - e, z) - heightAt(x + e, z)) / (2 * e) : 0, nz = near ? (heightAt(x, z - e) - heightAt(x, z + e)) / (2 * e) : 0;
      const l = Math.hypot(nx, 1, nz);
      position.set([x, y, z], k);
      normal.set([nx / l, 1 / l, nz / l], k);
      place.set([...(town && Math.abs(line[i]) < 90 && Math.abs(line[j]) < 90 ? laneAt(x, z) : [0, 0, 0]), 1], k / 3 * 4);
    }
  }
  for (let j = 0; j + 1 < n; j++) {
    for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      if (Math.max(...[a, b, c, d].map((v) => position[v * 3 + 1])) < -2.5) continue; // too deep to be seen
      index.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('aPlace', new THREE.BufferAttribute(place, 4));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
  return g;
}

let _ground = null;
/**
 * aPlace: metres along the lane, metres beside its middle, how much of a lane it is (0 on the open shore), and how much of the
 * sky the place sees (less at the foot of a wall)
 */
function groundMaterial() {
  if (_ground) return _ground;
  grainTexture(); // (now, and not with the first picture)
  const mat = _ground = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'Ground';
  const xz = positionWorld.xz, y = positionWorld.y, place = attribute('aPlace', 'vec4');
  const gx = dFdx(xz).toVar(), gy = dFdy(xz).toVar(), wide = length(gx).mul(length(gy)).sqrt().mul(1.4).toVar(); // (between the long and the short side of the pixel)
  const near = smoothstep(0.03, 0.004, wide).toVar(), mid = smoothstep(0.25, 0.03, wide).toVar(), step2 = smoothstep(0.045, 0.012, wide).toVar();
  const broad = tableNoise(xz.mul(0.05)).toVar(), patch = tableNoise(xz.mul(0.43)).toVar();
  // The tile of trodden sand (grain.js), turned and in several sizes, so that it is never seen to come again: x y the slope towards x and z, z height, w tone
  const lay = (k, turn, off) => {
    const c = Math.cos(turn) * k / TILE[GRAIN.sand][0], s = Math.sin(turn) * k / TILE[GRAIN.sand][0], way = (v) => vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));
    const g = grainAt(GRAIN.sand, way(xz).add(off), way(gx), way(gy)).toVar(), q = g.xy.sub(128 / 255).mul(255 / 127 * SLOPE).toVar();
    return vec4(q.x.mul(Math.cos(turn)).add(q.y.mul(Math.sin(turn))), q.y.mul(Math.cos(turn)).sub(q.x.mul(Math.sin(turn))), g.z, g.w.sub(128 / 255));
  };
  const heaps = lay(0.21, 0.7, 0.3).toVar(), dents = (PHONE ? lay(1, 2.2, 0) : mix(lay(1, 2.2, 0), lay(0.83, 0.35, 0.5), smoothstep(0.4, 0.6, patch.x))).toVar();
  const grit = Fn(() => { const out = vec4(0).toVar(); If(near.greaterThan(0.01), () => { out.assign(lay(4.6, 1.3, 0.2).mul(vec4(near, near, 1, near))); }); return out; })().toVar();
  // The sea comes up this far and leaves the sand dark; higher up lies the line of weed and broken shell of the last spring tide
  const rise = y.sub(tide).toVar(), uneven = patch.x.sub(0.5).mul(0.1).add(broad.y.sub(0.5).mul(0.16)).toVar();
  // Where the last wave has just run back the sand shines, and dulls again within a few seconds. (The beach falls 1 in 14 or so.) since: s since the water left this height
  const runs = lapPhase(xz, rise.mul(-14)).toVar(), high = rise.add(uneven.mul(0.1)).div(LAP).toVar(), since = fract(runs.sub(Math.PI).add(asin(clamp(high, -1, 1))).div(Math.PI * 2)).mul(Math.PI * 2 / 0.9);
  const film = max(max(exp(since.mul(-0.55)).mul(smoothstep(1.04, 0.94, high)), smoothstep(-0.35, 0.05, sin(runs).sub(high))), smoothstep(0.02, 0.0, rise)).toVar(); // (and what the water covers now, a little ahead of it)
  const wet = smoothstep(0.2, 0.09, rise.add(uneven.mul(0.7))).toVar(), damp = smoothstep(0.52, 0.12, rise.add(uneven).add(dents.z.sub(0.5).mul(0.1))).toVar();
  const strand = tableNoise(xz.mul(5.1).add(patch.zw.mul(3.0))).toVar(), hair = tableNoise(xz.mul(13.0).add(strand.xy.mul(2.2))).toVar();
  const lineAt = (h, w) => smoothstep(w, 0.0, abs(rise.sub(h).add(patch.y.sub(0.5).mul(0.24)).add(broad.x.sub(0.5).mul(0.2))));
  // (weed lies in strands and tufts, not in dots)
  const tuft = smoothstep(0.5, 0.74, strand.z.mul(0.5).add(patch.z.mul(0.2)).add(strand.w.mul(0.3))).mul(smoothstep(0.2, 0.04, abs(hair.x.sub(0.5))).mul(0.75).add(smoothstep(0.6, 0.8, hair.w).mul(0.5))).toVar();
  const wrack = lineAt(0.52, 0.16).add(lineAt(0.27, 0.05).mul(0.55)).mul(tuft).mul(smoothstep(0.02, 0.006, wide).mul(0.4).add(0.6)).clamp(0, 1).toVar();
  const town = smoothstep(1.35, 1.8, y).toVar(), inLane = place.z.toVar(), open = place.w.toVar();
  // Where most people walk the sand is beaten hard and pale; along the walls it lies loose, with what the wind and the brooms leave there
  const beside = abs(place.y.add(patch.w.sub(0.5).mul(0.9))).toVar(), beaten = smoothstep(1.25, 0.35, beside).mul(inLane).toVar();
  const loose = max(smoothstep(0.95, 1.7, beside).mul(inLane), float(1.0).sub(open).mul(1.6).min(1.0)).toVar();
  const metres = mix(xz.yx, place.xy, step(0.5, inLane)).toVar(); // (feet point along the lane, or along the shore)

  // People go where others went before: paths over the beach, and hardly a step beside them
  // (the way along the shore above the weed, the place before the lane, and paths that wander between)
  const shoreWay = smoothstep(0.26, 0.08, abs(rise.sub(0.78).add(broad.w.sub(0.5).mul(0.5)))).mul(0.85), square = exp(dot(xz.sub(vec2(-13, 1)), xz.sub(vec2(-13, 1))).mul(-0.008)).mul(0.8);
  const trodden = max(max(inLane.mul(0.8), max(shoreWay, square)).mul(patch.x.mul(0.7).add(0.62)).min(1), smoothstep(0.15, 0.04, abs(tableNoise(xz.mul(vec2(0.115, 0.05)).add(3.7)).x.sub(0.5))).mul(smoothstep(0.25, 0.5, patch.x.mul(0.5).add(broad.z.mul(0.5))))).toVar();
  // Feet and hooves: x how deep the sand is pressed there, y z its slope along the ground. On the beach the sand is dry and runs: shallow prints with a low rim on one side only, and few beside the paths
  const beach = float(1.0).sub(max(inLane, town)).toVar(), walked = mix(max(trodden, town.mul(0.5)), smoothstep(0.2, 0.7, trodden), beach).toVar();
  const tread = Fn(() => {
    const out = vec3(0.0).toVar();
    If(step2.greaterThan(0.01), () => {
      for (const [long, across, turn, sx, sy] of [[0.46, 0.3, 0.0, 0.0, 0.0], [0.39, 0.34, 0.5, 0.31, 0.17]]) {
        const p = vec2(metres.x.div(long).add(sx), metres.y.div(across).add(sy)).toVar(), c = floor(p).toVar(), who = tableCell(c.add(turn * 50 + 3)).toVar(), more = tableCell(c.add(turn * 80 + 97)).toVar();
        const q = fract(p).sub(0.5).sub(who.xy.sub(0.5).mul(vec2(0.34, 0.44))).mul(vec2(long, across)).toVar(), a = who.z.sub(0.5).mul(1.1).add(turn), cs = cos(a).toVar(), sn = sin(a).toVar();
        const hoof = step(0.74, more.x), size = mix(vec2(0.118, 0.043), vec2(0.056, 0.05), hoof).mul(more.y.mul(0.3).add(0.85)).toVar(), push = more.w.mul(6.283).toVar(), at = vec2(cos(push), sin(push)).toVar();
        const foot = (o) => {
          const l = vec2(o.x.mul(cs).add(o.y.mul(sn)), o.y.mul(cs).sub(o.x.mul(sn))).div(size).toVar();
          l.y.assign(l.y.div(float(1.0).add(sin(l.x.mul(2.6).add(0.5)).mul(0.16)))); // (the heel narrower than the ball)
          const l2 = l.mul(l).toVar(), d = dot(l2, l2).sqrt().sqrt().toVar(); // (blunt at both ends)
          // (what is pressed down there stands as a soft rim around it, and in the middle of a hoof the sand comes up again)
          return smoothstep(1.12, mix(float(0.5), float(0.25), beach), d).sub(smoothstep(1.05, 1.32, d).mul(smoothstep(2.0, 1.4, d)).mul(mix(float(0.42), smoothstep(-0.1, 0.9, l.dot(at).div(d)).mul(0.21), beach))).sub(smoothstep(0.6, 0.15, length(l.add(vec2(0.25, 0)))).mul(hoof).mul(0.45));
        };
        const e = 0.012, h = foot(q).toVar(), old = smoothstep(beach.mul(0.2).add(0.2), beach.mul(0.2).add(0.7), who.w).mul(more.z.mul(0.6).add(0.4)).mul(walked).toVar();
        out.addAssign(vec3(h, foot(q.add(vec2(e, 0))).sub(h).div(e), foot(q.add(vec2(0, e))).sub(h).div(e)).mul(old));
      }
      out.mulAssign(step2.mul(beaten.mul(-0.4).add(1.0)).mul(float(1.0).sub(max(wet.mul(0.8), damp.mul(0.45)))));
    });
    return out;
  })().toVar();

  // Whatever lies on the sand stays in the picture as long as it is not much smaller than a point of it, and its edge is never sharper than one
  const close = smoothstep(0.036, 0.028, wide).toVar(), seen = (r) => smoothstep(1.7, 0.6, wide.div(r)), inside = (d, r, soft) => { const w = max(float(soft), wide.div(r).mul(0.45)).toVar(); return smoothstep(w.add(1), float(1).sub(w), d); };
  // Bits of shell and small stones, each with its shadow beside it, straw and droppings. x: how much there is, y: which
  const bits = Fn(() => {
    const out = vec4(0.0).toVar();
    If(close.greaterThan(0.01), () => {
      const p = xz.mul(13.0).toVar(), c = floor(p).toVar(), who = tableCell(c).toVar(), o = tableCell(c.add(61.0)).toVar(), q = fract(p).sub(0.5).sub(o.xy.sub(0.5).mul(0.56)).toVar();
      const r = who.y.mul(who.y).mul(0.19).add(0.07).toVar(), stretched = vec2(1.0, o.z.mul(0.8).add(0.8)), many = step(who.x, patch.z.mul(0.26).add(loose.mul(0.24)).add(town.mul(0.1)).add(0.03)).mul(seen(r.div(13))).mul(close).toVar();
      out.x.assign(inside(length(q.mul(stretched)).div(r.mul(0.85)), r.div(13), 0.2).mul(many));
      out.y.assign(smoothstep(r.mul(1.7), r.mul(0.7), length(q.add(skyUniforms.uSunDir.xz.mul(r).mul(0.9)).mul(stretched))).mul(many)); // (its shadow)
      out.z.assign(who.z);
      // Straw and bits of palm leaf, where nobody treads
      const s = xz.mul(5.2).toVar(), sc = floor(s).toVar(), sw = tableCell(sc.add(17.0)).toVar(), sq = fract(s).sub(0.5).sub(sw.xy.sub(0.5).mul(0.4)).toVar(), a = sw.z.mul(6.28), cs = cos(a), sn = sin(a);
      const along = sq.x.mul(cs).add(sq.y.mul(sn)), off = sq.y.mul(cs).sub(sq.x.mul(sn)).add(along.mul(along).mul(sw.y.sub(0.5).mul(2.2)));
      const thick = max(float(0.02), wide.mul(5.2 * 0.55)).toVar(); // (thinner than a point of the picture it fades instead)
      out.w.assign(smoothstep(thick.mul(1.5), thick.mul(0.7), abs(off)).mul(float(0.042).div(thick).min(1)).mul(smoothstep(0.36, 0.28, abs(along))).mul(step(sw.w, loose.mul(0.5).add(town.mul(beaten.mul(-0.12).add(0.22))))).mul(close));
    });
    return out;
  })().toVar();
  // Stones from a pea to a fist, more of them along the walls. x how much, y their shadow, z w their round backs as a slope
  const hue = property('float', 'StoneHue');
  const stones = Fn(() => {
    const out = vec4(0.0).toVar();
    hue.assign(0.5);
    If(close.greaterThan(0.01), () => {
      const p = xz.mul(4.3).add(patch.xy.mul(0.7)).toVar(), c = floor(p).toVar(), who = tableCell(c.add(131.0)).toVar(), o = tableCell(c.add(173.0)).toVar(), q = fract(p).sub(0.5).sub(o.xy.sub(0.5).mul(0.5)).toVar(), a = o.z.mul(6.28), cs = cos(a).toVar(), sn = sin(a).toVar();
      const r = who.y.pow(3).mul(0.17).add(0.055).toVar(), across = o.w.mul(0.5).add(1.0).toVar(), turned = (v) => vec2(v.x.mul(cs).add(v.y.mul(sn)), v.y.mul(cs).sub(v.x.mul(sn)).mul(across)).div(r), blunt = (v) => { const w = abs(v).pow(2.7); return w.x.add(w.y).pow(1 / 2.7); };
      const l = turned(q).toVar(), d = blunt(l.add(sin(l.yx.mul(2.3).add(who.z.mul(20))).mul(0.09))).toVar(), there = step(who.x, loose.mul(0.3).add(patch.z.mul(0.15)).add(town.mul(0.13))).mul(seen(r.div(4.3))).mul(close).mul(wet.oneMinus()).toVar();
      hue.assign(who.w);
      out.x.assign(inside(d, r.div(4.3), 0.08).mul(there));
      out.y.assign(max(smoothstep(1.7, 0.7, blunt(turned(q.add(skyUniforms.uSunDir.xz.mul(r).mul(0.7))))), smoothstep(1.45, 0.95, d).mul(0.8)).mul(there));
      out.zw.assign(q.div(r).mul(smoothstep(0.2, 1.0, d)).mul(-0.85).mul(out.x));
    });
    return out;
  })().toVar();
  // Droppings of donkeys, a heap of balls that feet have scattered, and the stones of dates. x dung, y date stones, z w the slope
  const dirt = Fn(() => {
    const out = vec4(0.0).toVar();
    If(close.greaterThan(0.01).and(town.greaterThan(0.01)), () => {
      const p = xz.mul(0.8).toVar(), c = floor(p).toVar(), who = tableCell(c.add(211.0)).toVar(), far = length(fract(p).sub(0.5).sub(who.xy.sub(0.5).mul(0.6))).div(who.w.mul(0.09).add(0.07)).toVar();
      // (two layers of balls that lie over one another, or they would stand in rows)
      const here = step(who.z, 0.2).mul(smoothstep(1.35, 1.0, far)).toVar(), ball = (b, salt) => {
        const bc = floor(b).toVar(), own = tableCell(bc.add(salt)).toVar(), q = fract(b).sub(0.5).sub(own.xy.sub(0.5).mul(0.42)).div(own.z.mul(0.1).add(0.27)).toVar(), k = inside(length(q.mul(vec2(1, own.x.mul(0.5).add(0.9)))), float(0.016), 0.24).mul(step(far.mul(far).mul(0.9).add(0.08), own.w)).mul(here).toVar();
        out.zw.assign(mix(out.zw, q.mul(-0.8), k)); out.x.assign(max(out.x, k.mul(own.z.mul(0.35).add(0.65))));
      };
      ball(xz.mul(19.0), 29.0); ball(vec2(xz.x.mul(13.9).add(xz.y.mul(15.5)), xz.y.mul(13.9).sub(xz.x.mul(15.5))), 43.0);
      const s = xz.mul(6.7).toVar(), sc = floor(s).toVar(), sw = tableCell(sc.add(251.0)).toVar(), at = fract(s).sub(0.5).sub(sw.xy.sub(0.5).mul(0.6)).toVar(), a = sw.z.mul(6.28), cs = cos(a).toVar(), sn = sin(a).toVar(), l = vec2(at.x.mul(cs).add(at.y.mul(sn)).div(0.078), at.y.mul(cs).sub(at.x.mul(sn)).div(0.027)).toVar();
      out.y.assign(smoothstep(1.1, 0.8, length(l)).mul(smoothstep(0.0, 0.3, abs(l.y)).mul(0.4).add(0.6)).mul(step(sw.w, loose.mul(0.2).add(0.09))));
      out.mulAssign(vec4(close, seen(float(0.011)), close, close).mul(town));
    });
    return out;
  })().toVar();
  mat.colorNode = Fn(() => {
    const lane = mix(color(0xb39c78), color(0xc4ae89), broad.x).toVar(), beach = mix(color(0xcdb890), color(0xdccaa6), patch.x);
    lane.assign(mix(lane, color(0xc9b797), beaten.mul(0.55)));
    lane.assign(mix(lane, color(0xc7a978), loose.mul(0.6)));
    const c = vec3(mix(beach, lane, town)).toVar();
    // Trodden, damp and swept places, dung trodden flat and charcoal dust where people and donkeys pass
    const trod = tableNoise(xz.mul(1.35)).toVar(), swept = tableNoise(vec2(metres.x.mul(1.1), metres.y.mul(5.0))).toVar();
    c.mulAssign(float(1.0).sub(smoothstep(0.52, 0.8, trod.x.mul(0.55).add(broad.z.mul(0.45))).mul(town.mul(0.2).add(0.05))));
    const dung = smoothstep(0.66, 0.8, trod.y.mul(0.55).add(dents.w.mul(0.3)).add(grit.w.mul(0.2)).add(0.22)).mul(town);
    c.assign(mix(c, c.mul(color(0xb09a7c)), dung.mul(0.5)));
    c.mulAssign(swept.x.sub(0.5).mul(inLane).mul(0.2).add(patch.z.sub(0.5).mul(0.14)).add(heaps.w.mul(0.34)).add(dents.w.mul(0.5)).add(grit.w.mul(0.7)).add(1.0));
    c.mulAssign(smoothstep(0.12, 0.6, dents.z).mul(loose.mul(0.14).add(0.26)).add(0.8).mul(smoothstep(0.2, 0.6, heaps.z).mul(0.16).add(0.88))); // (less light in the hollows)
    // Sand is coarse and fine at every size one looks at it: grain as large as a few points of the picture, near and far
    const level = log2(max(wide, 1e-4).mul(1.5)).toVar(), low = floor(level).toVar(), grains = (k) => tableNoise(xz.div(exp2(k)).add(k.mul(17.3))), speck = mix(grains(low), grains(low.add(1)), smoothstep(0.2, 0.8, level.sub(low))).toVar();
    const coarse = smoothstep(0.1, 0.02, wide).mul(float(1.0).sub(max(wet.mul(0.8), film))).toVar();
    c.mulAssign(speck.x.sub(0.5).mul(0.4).sub(smoothstep(0.66, 0.78, speck.y).mul(0.2)).add(smoothstep(0.7, 0.8, speck.z).mul(0.16)).mul(coarse).mul(town.mul(0.3).add(inLane.mul(0.25)).add(0.45)).add(1.0));
    c.mulAssign(float(1.0).sub(tread.x.mul(tread.x.greaterThan(0).select(0.44, 0.34)))); // (dark in a print, light on its rim: in the shade it is all one sees of it)
    c.mulAssign(trodden.mul(float(1.0).sub(inLane)).mul(0.07).add(1.0)); // (a path is beaten paler)
    c.mulAssign(float(1.0).sub(bits.y.mul(0.5)));
    c.assign(mix(c, mix(color(0x7d674b), color(0xefe2c8), step(0.45, bits.z)), bits.x.mul(0.85)));
    c.mulAssign(float(1.0).sub(stones.y.mul(0.5)));
    c.assign(mix(c, mix(mix(color(0x7b6448), color(0xf0dfbf), hue), color(0x5d4c3b), smoothstep(0.86, 0.9, hue)).mul(grit.w.add(dents.w.mul(0.5)).add(1.0)), stones.x.mul(0.94)));
    c.assign(mix(c, mix(color(0x4d3d26), color(0x927a4c), hair.y.mul(0.5).add(dents.w).add(smoothstep(0.5, 1.0, dirt.x).mul(0.45))), smoothstep(0.0, 0.5, dirt.x).mul(0.92)));
    c.assign(mix(c, color(0x5e3d24), dirt.y.mul(0.9)));
    c.assign(mix(c, mix(color(0x6d542f), color(0xf3e0a8), step(0.38, hair.w)), bits.w.mul(0.85)));
    // Broken shell in the line of the tide, sand that dries from the top of its ripples downwards
    const crumbs = lineAt(0.3, 0.2).mul(smoothstep(0.57, 0.68, hair.y.mul(0.6).add(strand.w.mul(0.4)))).mul(near.mul(0.6).add(0.4));
    c.assign(mix(c, color(0xe9e0cd), crumbs.mul(0.5)));
    c.mulAssign(mix(vec3(1.0), vec3(0.74, 0.7, 0.66), damp.mul(dents.z.mul(-0.5).add(1.2)).clamp(0, 1)));
    c.mulAssign(mix(vec3(1.0), vec3(0.72, 0.7, 0.68), wet));
    c.assign(mix(c, mix(color(0x241f15), color(0x5c4c30), hair.z), wrack.mul(0.85)));
    // Under water the waves gather the sunlight into a net that runs over the bottom
    If(rise.lessThan(0.0).and(wide.lessThan(0.4)), () => { c.mulAssign(mix(float(1.0), raysAt(xz, rise.negate(), gx, gy), smoothstep(0.0, 0.12, rise.negate()).mul(0.62))); });
    return c.mul(open);
  })();
  mat.roughnessNode = mix(mix(mix(float(0.97), float(0.7), damp), float(0.42), wet), float(0.14), film).add(dents.w.mul(-0.12)).add(wrack.mul(0.25)).add(smoothstep(-0.09, -0.16, rise)).clamp(0.1, 1.0); // (what a wave that runs back lays bare shines too)
  // Light off the walls of the lane; and, in the shade of the houses too, the paler spots under the holes of the mats
  const mats = under().toVar(), spot = mats.x.mul(mats.y).mul(0.17);
  mat.emissiveNode = mat.colorNode.mul(color(0xffdcae).mul(skyUniforms.uBounce).mul(town).mul(0.2).mul(mats.x.mul(-0.35).add(1.0)).add(skyUniforms.uSunColor.mul(spot)));
  // The slope is worked out and not taken from screen derivatives, which would show their pixels
  mat.normalNode = Fn(() => {
    const n = normalWorldGeometry.toVar();
    If(mid.greaterThan(0.01), () => {
      const flat = float(1.0).sub(wet.mul(0.72)).sub(film.mul(0.18)).toVar(), much = mid.mul(flat).toVar(), slope = dents.xy.mul(loose.mul(0.35).sub(beaten.mul(0.3)).add(0.95)).add(heaps.xy.mul(loose.mul(0.7).add(0.85))).add(grit.xy.mul(0.45)).mul(stones.x.oneMinus()).add(stones.zw).add(dirt.zw).toVar();
      // The wind draws ripples on dry sand that nobody treads, and the water on what it covers
      const dry = smoothstep(0.42, 0.6, patch.w.mul(0.5).add(broad.w.mul(0.5))).mul(float(1.0).sub(max(town.mul(0.55), max(inLane, trodden)))).mul(float(1.0).sub(damp)).toVar(), below = smoothstep(-0.04, -0.2, rise).toVar();
      const bend = tableNoise(xz.mul(0.61)).toVar(), dir = vec2(0.93, 0.37), phase = xz.dot(dir).mul(58.0).add(bend.x.mul(21.0)).add(bend.y.mul(11.0)).add(patch.x.mul(15.0)).toVar(), seen = smoothstep(0.05, 0.014, wide);
      slope.addAssign(dir.mul(cos(phase).add(cos(phase.mul(2.0).add(0.7)).mul(0.4))).mul(max(dry, below.mul(0.6))).mul(bend.z.mul(0.6).add(0.4)).mul(seen).mul(0.24).div(flat));
      slope.addAssign(vec2(strand.x.sub(0.5), hair.y.sub(0.5)).mul(wrack).mul(1.4));
      // From along and across the lane back to east and south (over the few metres of a street its way hardly changes)
      const way = mix(vec2(0.0, 1.0), vec2(0.975, -0.222), step(0.5, inLane)), t = tread.yz.mul(beach.mul(0.012).sub(0.05));
      slope.addAssign(vec2(way.x.mul(t.x).add(way.y.mul(mix(float(1.0), float(-1.0), step(0.5, inLane))).mul(t.y)), way.y.mul(t.x).add(way.x.mul(t.y))));
      slope.mulAssign(much);
      n.assign(normalize(n.sub(vec3(slope.x, 0, slope.y))));
    });
    return cameraViewMatrix.transformDirection(n);
  })();
  return mat;
}

/** Sand blown against the foot of a wall and trodden into the corner, for lines [[x, z] ...] whose open side is on the left: drifts(lines, y(x, z)) */
function createDrifts(lines, heightAt, seed = 5, { much = 1, every = 0.55 } = {}) {
  const rand = mulberry32(seed), position = [], normal = [], place = [], index = [];
  for (const line of lines) {
    let before = -1;
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(l / every)), nx = (b[1] - a[1]) / l, nz = (a[0] - b[0]) / l;
      for (let k = 0; k <= n; k++) {
        const x = a[0] + (b[0] - a[0]) * k / n, z = a[1] + (b[1] - a[1]) * k / n, ends = Math.min(1, Math.min(k, n - k) * l / n / 1.3), heaped = much > 1 ? ends * Math.max(0, 0.5 + 0.5 * Math.sin(x * 0.9 + z * 0.7 + Math.sin(x * 0.37 - z * 0.53) * 2.2)) ** 2 * (much - 1) : 0; // (the wind heaps it here and leaves it out there)
        const high = 0.045 + 0.17 * rand() * rand() + 0.24 * heaped, wide = 0.27 + 0.4 * rand() + 1.1 * heaped, first = position.length / 3;
        for (const [out, up, open] of [[-0.03, high, 0.42], [wide * 0.4, high * 0.42, 0.8], [wide, 0.004, 1]]) {
          const X = x + nx * out, Z = z + nz * out, [s, side, w] = laneAt(X, Z), tilt = open < 1 ? high / wide * 0.9 : 0, m = Math.hypot(1, tilt);
          position.push(X, heightAt(X, Z) + up, Z);
          normal.push(nx * tilt / m, 1 / m, nz * tilt / m);
          place.push(s, side, w, open);
        }
        if (before >= 0) for (const j of [0, 1]) index.push(before + j, first + j, before + j + 1, before + j + 1, first + j, first + j + 1);
        before = first;
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aPlace', new THREE.Float32BufferAttribute(place, 4));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, groundMaterial());
  mesh.name = 'Drifts';
  mesh.receiveShadow = true;
  return mesh;
}

function createGround({ centre = { x: 10, z: -10 }, heights = landAt, reach = 2600, material = groundMaterial() } = {}) {
  const mesh = new THREE.Mesh(gridGeometry(reach, centre, heights), material);
  mesh.name = 'Ground';
  mesh.receiveShadow = true;
  return mesh;
}

export { createGround, createDrifts, groundMaterial };
