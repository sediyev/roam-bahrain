import * as THREE from 'three/webgpu';
import {
  cameraViewMatrix, color, dFdx, dFdy, float, floor, Fn, fract, If, length, max, mix, normalize, normalWorldGeometry,
  positionWorld, smoothstep, vec2, vec3
} from 'three/tsl';
import { hash2D, noise2D, skyUniforms, tableNoise, tableNoiseFiltered } from './engine/shading.js';
import { heightAt, inland } from './land.js';
import { PHONE } from './stage.js';

// The ground: lanes of trodden sand and crushed shell, the beach, and the sand under the shallows

/** A grid over the land around `centre`, its cells small near by and growing outwards; heights: another land than that of land.js */
function gridGeometry(rings, centre, heightAt) {
  const axis = [0];
  let at = 0, step = PHONE ? 1.1 : 0.8;
  while (at < rings) {
    if (at > 70) step *= 1.13;
    at += step;
    axis.push(at);
  }
  const line = [...axis.slice(1).reverse().map((v) => -v), ...axis], n = line.length;
  const position = new Float32Array(n * n * 3), normal = new Float32Array(n * n * 3), index = [];
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k += 3) {
      const x = line[i] + centre.x, z = line[j] + centre.z, y = heightAt(x, z), e = 0.6;
      const near = Math.hypot(line[i], line[j]) < 160;
      const nx = near ? (heightAt(x - e, z) - heightAt(x + e, z)) / (2 * e) : 0, nz = near ? (heightAt(x, z - e) - heightAt(x, z + e)) / (2 * e) : 0;
      const l = Math.hypot(nx, 1, nz);
      position.set([x, y, z], k);
      normal.set([nx / l, 1 / l, nz / l], k);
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
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
  return g;
}

function groundMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  mat.name = 'Ground';
  const xz = positionWorld.xz, y = positionWorld.y;
  const gx = dFdx(xz).toVar(), gy = dFdy(xz).toVar(), wide = length(gx).mul(length(gy)).sqrt().mul(1.4).toVar(); // (between the long and the short side of the pixel)
  const near = smoothstep(0.03, 0.004, wide).toVar(), mid = smoothstep(0.25, 0.03, wide).toVar();
  const broad = tableNoise(xz.mul(0.05)).toVar(), patch = tableNoise(xz.mul(0.43)).toVar(), grit = tableNoiseFiltered(xz.mul(5.3), gx.mul(5.3), gy.mul(5.3)).toVar();
  const crumb = tableNoiseFiltered(xz.mul(15.0), gx.mul(15.0), gy.mul(15.0)).toVar(), sand = tableNoiseFiltered(xz.mul(46.0), gx.mul(46.0), gy.mul(46.0)).toVar();
  // The sea comes up this far and leaves the sand dark; higher up lies the line of weed and broken shell of the last spring tide
  const wet = smoothstep(0.34, 0.06, y.add(patch.x.sub(0.5).mul(0.12)).add(broad.y.sub(0.5).mul(0.16))).toVar();
  const wrack = smoothstep(0.12, 0.0, y.sub(0.52).add(patch.y.sub(0.5).mul(0.3)).add(grit.x.sub(0.5).mul(0.14)).abs()).mul(smoothstep(0.47, 0.6, grit.y.mul(0.4).add(crumb.y.mul(0.35)).add(sand.y.mul(0.25)))).toVar();
  const town = smoothstep(1.35, 1.8, y).toVar();
  // Bits of shell and small stones, trodden in
  const bits = Fn(() => {
    const out = vec2(0.0).toVar();
    If(near.greaterThan(0.01), () => {
      const p = xz.mul(17.0).toVar(), c = floor(p), q = fract(p).sub(0.5), who = hash2D(c), r = hash2D(c.add(7.0)).mul(0.3).add(0.08);
      const here = smoothstep(r, r.mul(0.7), length(q.add(vec2(hash2D(c.add(3.0)), hash2D(c.add(5.0))).sub(0.5).mul(0.4)).mul(vec2(1.0, who.add(0.7)))));
      out.assign(vec2(here.mul(smoothstep(0.6, 0.62, who)).mul(near), hash2D(c.add(11.0))));
    });
    return out;
  })().toVar();
  mat.colorNode = Fn(() => {
    const lane = mix(color(0xb99f78), color(0xcbb48e), broad.x).toVar(), beach = mix(color(0xcdb890), color(0xdccaa6), patch.x);
    const c = vec3(mix(beach, lane, town)).toVar();
    // Trodden, damp and swept places, dung and charcoal dust where people and donkeys pass
    const trod = tableNoise(xz.mul(1.35)).toVar();
    c.mulAssign(float(1.0).sub(smoothstep(0.52, 0.8, trod.x.mul(0.55).add(broad.z.mul(0.45))).mul(town.mul(0.2).add(0.05))));
    c.mulAssign(float(1.0).sub(smoothstep(0.5, 0.95, trod.y.mul(0.6).add(grit.w.mul(0.4))).mul(town).mul(0.3)));
    c.mulAssign(patch.z.sub(0.5).mul(0.26).add(grit.z.sub(0.5).mul(0.16)).add(crumb.x.sub(0.5).mul(0.24)).add(sand.x.sub(0.5).mul(0.34)).add(1.0));
    c.assign(mix(c, mix(color(0xe9e2d4), color(0x8c7a60), bits.y), bits.x.mul(0.75)));
    c.assign(mix(c, color(0x5a4c34), wrack.mul(0.6)));
    c.assign(mix(c, c.mul(color(0xa08c70)).mul(1.05), wet));
    return c;
  })();
  mat.roughnessNode = mix(float(0.96), float(0.34), wet);
  mat.emissiveNode = mat.colorNode.mul(color(0xffdcae)).mul(skyUniforms.uBounce).mul(town).mul(0.2); // off the walls of the lane
  // Footprints and hoof marks near by. The slope is worked out from three heights: screen derivatives would show their pixels
  mat.normalNode = Fn(() => {
    const n = normalWorldGeometry.toVar();
    If(mid.greaterThan(0.01), () => {
      const tread = (p) => noise2D(p.mul(3.1)).mul(0.03).add(noise2D(p.mul(7.7)).mul(0.012)).add(noise2D(p.mul(23.0)).mul(near).mul(0.003));
      const e = 0.02, h = tread(xz).toVar(), much = mid.mul(float(1.0).sub(wet.mul(0.85))).toVar();
      const slope = vec2(tread(xz.add(vec2(e, 0))).sub(h), tread(xz.add(vec2(0, e))).sub(h)).div(e).mul(much);
      n.assign(normalize(n.sub(vec3(slope.x, 0, slope.y))));
    });
    return cameraViewMatrix.transformDirection(n);
  })();
  return mat;
}

function createGround({ centre = { x: 10, z: -10 }, heights = heightAt, reach = 2600, material = groundMaterial() } = {}) {
  const mesh = new THREE.Mesh(gridGeometry(reach, centre, heights), material);
  mesh.name = 'Ground';
  mesh.receiveShadow = true;
  return mesh;
}

export { createGround, groundMaterial };
