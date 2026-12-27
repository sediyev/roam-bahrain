import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraViewMatrix, color, cos, dFdx, dFdy, dot, float, floor, Fn, fract, If, length, max, mix, normalize, normalWorldGeometry,
  positionWorld, sin, smoothstep, step, vec2, vec3, vec4
} from 'three/tsl';
import { noise2D, skyUniforms, tableCell, tableNoise, tableNoiseFiltered } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { under } from './covers.js';
import { heightAt as landAt } from './land.js';
import { LANE } from './way.js';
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
  let at = 0, step = PHONE ? 1.3 : 0.8;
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
  const mat = _ground = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'Ground';
  const xz = positionWorld.xz, y = positionWorld.y, place = attribute('aPlace', 'vec4');
  const gx = dFdx(xz).toVar(), gy = dFdy(xz).toVar(), wide = length(gx).mul(length(gy)).sqrt().mul(1.4).toVar(); // (between the long and the short side of the pixel)
  const turned = (v) => vec2(v.x.mul(66.0).add(v.y.mul(50.0)), v.y.mul(66.0).sub(v.x.mul(50.0))); // (askew, so that the grain has no rows)
  const near = smoothstep(0.03, 0.004, wide).toVar(), mid = smoothstep(0.25, 0.03, wide).toVar(), step2 = smoothstep(0.045, 0.012, wide).toVar();
  const broad = tableNoise(xz.mul(0.05)).toVar(), patch = tableNoise(xz.mul(0.43)).toVar(), grit = tableNoiseFiltered(xz.mul(5.3), gx.mul(5.3), gy.mul(5.3)).toVar();
  const crumb = tableNoiseFiltered(xz.mul(21.0), gx.mul(21.0), gy.mul(21.0)).toVar(), sand = tableNoiseFiltered(turned(xz), turned(gx), turned(gy)).toVar();
  // The sea comes up this far and leaves the sand dark; higher up lies the line of weed and broken shell of the last spring tide
  const wet = smoothstep(0.34, 0.06, y.add(patch.x.sub(0.5).mul(0.12)).add(broad.y.sub(0.5).mul(0.16))).toVar();
  const wrack = smoothstep(0.12, 0.0, y.sub(0.52).add(patch.y.sub(0.5).mul(0.3)).add(grit.x.sub(0.5).mul(0.14)).abs()).mul(smoothstep(0.47, 0.6, grit.y.mul(0.4).add(crumb.y.mul(0.35)).add(sand.y.mul(0.25)))).toVar();
  const town = smoothstep(1.35, 1.8, y).toVar(), inLane = place.z.toVar(), open = place.w.toVar();
  // Where most people walk the sand is beaten hard and pale; along the walls it lies loose, with what the wind and the brooms leave there
  const beside = abs(place.y.add(patch.w.sub(0.5).mul(0.9))).toVar(), beaten = smoothstep(1.25, 0.35, beside).mul(inLane).toVar();
  const loose = max(smoothstep(0.95, 1.7, beside).mul(inLane), float(1.0).sub(open).mul(1.6).min(1.0)).toVar();
  const metres = mix(xz.yx, place.xy, step(0.5, inLane)).toVar(); // (feet point along the lane, or along the shore)

  // Feet and hooves: x how deep the sand is pressed there, y z its slope along the ground
  const tread = Fn(() => {
    const out = vec3(0.0).toVar();
    If(step2.greaterThan(0.01), () => {
      for (const [long, across, turn, sx, sy] of [[0.46, 0.3, 0.0, 0.0, 0.0], [0.39, 0.34, 0.5, 0.31, 0.17]]) {
        const p = vec2(metres.x.div(long).add(sx), metres.y.div(across).add(sy)).toVar(), c = floor(p).toVar(), who = tableCell(c.add(turn * 50 + 3)).toVar(), more = tableCell(c.add(turn * 80 + 97)).toVar();
        const q = fract(p).sub(0.5).sub(who.xy.sub(0.5).mul(vec2(0.34, 0.44))).mul(vec2(long, across)).toVar(), a = who.z.sub(0.5).mul(1.1).add(turn), cs = cos(a).toVar(), sn = sin(a).toVar();
        const hoof = step(0.74, more.x), size = mix(vec2(0.118, 0.043), vec2(0.056, 0.05), hoof).mul(more.y.mul(0.3).add(0.85)).toVar();
        const foot = (o) => {
          const l = vec2(o.x.mul(cs).add(o.y.mul(sn)), o.y.mul(cs).sub(o.x.mul(sn))).div(size).toVar();
          l.y.assign(l.y.div(float(1.0).add(sin(l.x.mul(2.6).add(0.5)).mul(0.22)))); // (the heel narrower than the ball)
          const l2 = l.mul(l).toVar(), d = dot(l2, l2).sqrt().sqrt(); // (blunt at both ends)
          return smoothstep(1.12, 0.62, d).sub(smoothstep(0.95, 1.2, d).mul(smoothstep(1.75, 1.25, d)).mul(0.26));
        };
        const e = 0.012, h = foot(q).toVar(), old = smoothstep(0.32, 0.9, who.w).mul(more.z.mul(0.5).add(0.5)).toVar();
        out.addAssign(vec3(h, foot(q.add(vec2(e, 0))).sub(h).div(e), foot(q.add(vec2(0, e))).sub(h).div(e)).mul(old));
      }
      out.mulAssign(step2.mul(beaten.mul(-0.35).add(1.0)).mul(float(1.0).sub(wet.mul(0.6))));
    });
    return out;
  })().toVar();

  // Bits of shell and small stones, each with its shadow beside it, straw and droppings. x: how much there is, y: which
  const bits = Fn(() => {
    const out = vec4(0.0).toVar();
    If(near.greaterThan(0.01), () => {
      const p = xz.mul(13.0).toVar(), c = floor(p).toVar(), who = tableCell(c).toVar(), o = tableCell(c.add(61.0)).toVar(), q = fract(p).sub(0.5).sub(o.xy.sub(0.5).mul(0.56)).toVar();
      const r = who.y.mul(who.y).mul(0.14).add(0.045), stretched = vec2(1.0, o.z.mul(0.8).add(0.8)), many = step(who.x, patch.z.mul(0.2).add(loose.mul(0.16)).add(0.03));
      out.x.assign(smoothstep(r, r.mul(0.6), length(q.mul(stretched))).mul(many).mul(near));
      out.y.assign(smoothstep(r.mul(1.7), r.mul(0.7), length(q.add(skyUniforms.uSunDir.xz.mul(r).mul(0.9)).mul(stretched))).mul(many).mul(near)); // (its shadow)
      out.z.assign(who.z);
      // Straw and bits of palm leaf, where nobody treads
      const s = xz.mul(5.2).toVar(), sc = floor(s).toVar(), sw = tableCell(sc.add(17.0)).toVar(), sq = fract(s).sub(0.5).sub(sw.xy.sub(0.5).mul(0.4)).toVar(), a = sw.z.mul(6.28), cs = cos(a), sn = sin(a);
      const along = sq.x.mul(cs).add(sq.y.mul(sn)), off = sq.y.mul(cs).sub(sq.x.mul(sn)).add(along.mul(along).mul(0.6));
      out.w.assign(smoothstep(0.034, 0.016, abs(off)).mul(smoothstep(0.34, 0.28, abs(along))).mul(step(sw.w, loose.mul(0.5).add(town.mul(0.12)))).mul(near));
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
    const dung = smoothstep(0.66, 0.8, trod.y.mul(0.55).add(grit.w.mul(0.3)).add(crumb.w.mul(0.15))).mul(town);
    c.assign(mix(c, c.mul(color(0xb09a7c)), dung.mul(0.5)));
    c.mulAssign(swept.x.sub(0.5).mul(inLane).mul(0.2).add(patch.z.sub(0.5).mul(0.12)).add(grit.z.sub(0.5).mul(0.14)).add(crumb.x.sub(0.5).mul(0.26)).add(sand.x.sub(0.5).mul(0.34)).add(1.0));
    c.mulAssign(float(1.0).sub(tread.x.mul(mix(float(0.18), float(0.3), town)))); // (less light in a footprint, a pale rim round it)
    c.mulAssign(float(1.0).sub(bits.y.mul(0.5)));
    c.assign(mix(c, mix(color(0x857a68), color(0xe4dac6), step(0.45, bits.z)), bits.x.mul(0.85)));
    c.assign(mix(c, mix(color(0x8a6f42), color(0xdcc68c), patch.w), bits.w.mul(0.75)));
    c.assign(mix(c, color(0x5a4c34), wrack.mul(0.6)));
    c.assign(mix(c, c.mul(color(0xa08c70)).mul(1.05), wet));
    return c.mul(open);
  })();
  mat.roughnessNode = mix(float(0.96), float(0.34), wet);
  // Light off the walls of the lane; and, in the shade of the houses too, the paler spots under the holes of the mats
  const mats = under().toVar(), spot = mats.x.mul(mats.y).mul(0.17);
  mat.emissiveNode = mat.colorNode.mul(color(0xffdcae).mul(skyUniforms.uBounce).mul(town).mul(0.2).mul(mats.x.mul(-0.35).add(1.0)).add(skyUniforms.uSunColor.mul(spot)));
  // The slope is worked out and not taken from screen derivatives, which would show their pixels
  mat.normalNode = Fn(() => {
    const n = normalWorldGeometry.toVar();
    If(mid.greaterThan(0.01), () => {
      const waves = (p) => noise2D(p.mul(3.1)).mul(0.026).add(noise2D(p.mul(9.7)).mul(0.012));
      const e = 0.02, h = waves(xz).toVar(), much = mid.mul(float(1.0).sub(wet.mul(0.85))).toVar(), slope = vec2(waves(xz.add(vec2(e, 0))).sub(h), waves(xz.add(vec2(0, e))).sub(h)).div(e).toVar();
      // From along and across the lane back to east and south (over the few metres of a street its way hardly changes)
      const way = mix(vec2(0.0, 1.0), vec2(0.975, -0.222), step(0.5, inLane)), t = tread.yz.mul(-0.021);
      slope.addAssign(vec2(way.x.mul(t.x).add(way.y.mul(mix(float(1.0), float(-1.0), step(0.5, inLane))).mul(t.y)), way.y.mul(t.x).add(way.x.mul(t.y))));
      slope.addAssign(sand.yz.sub(0.5).mul(near).mul(0.26));
      slope.mulAssign(much);
      n.assign(normalize(n.sub(vec3(slope.x, 0, slope.y))));
    });
    return cameraViewMatrix.transformDirection(n);
  })();
  return mat;
}

/** Sand blown against the foot of a wall and trodden into the corner, for lines [[x, z] ...] whose open side is on the left: drifts(lines, y(x, z)) */
function createDrifts(lines, heightAt, seed = 5) {
  const rand = mulberry32(seed), position = [], normal = [], place = [], index = [];
  for (const line of lines) {
    let before = -1;
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(l / 0.55)), nx = (b[1] - a[1]) / l, nz = (a[0] - b[0]) / l;
      for (let k = 0; k <= n; k++) {
        const x = a[0] + (b[0] - a[0]) * k / n, z = a[1] + (b[1] - a[1]) * k / n, high = 0.035 + 0.1 * rand() * rand(), wide = 0.2 + 0.26 * rand(), first = position.length / 3;
        for (const [out, up, open] of [[-0.03, high, 0.42], [wide * 0.4, high * 0.42, 0.74], [wide, 0.004, 1]]) {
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
