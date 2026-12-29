import * as THREE from 'three/webgpu';
import { AnalyticLightNode } from 'three/webgpu';
import { PHONE } from '../stage.js';
import { Fn, float, max, min, mix, normalWorld, normalWorldGeometry, positionWorld, renderGroup, smoothstep, texture, uniform, vec3, vec4 } from 'three/tsl';

// The light in the shade. In a lane one sees only a strip of the sky, under the mats hardly any, and what fills the shade there comes from
// the patches of sun on the ground and from fronts that stand in it: warm, from below or from one side. The sky's own light is the same
// everywhere to three.js. So for each place on a grid round the town it is worked out once, from the same obstacles as the houses' shade
// (engine/shade.js), how much of the sky it sees, and how much sunlight comes back to it, and from where. On phones and computers alike;
// a point then costs one look into a small texture.

const SIZE = 192, CELL = 0.8, WAYS = 12, STEPS = [1, 2, 3, 4, 5.5, 7.5, 10, 14, 19]; // points a side, m between them; cells along each way
const BOUNCE = 0.55, LIME = new THREE.Color(1, 0.92, 0.78); // of the sun that falls on lime and sand comes back, and its colour
const MUCH = 0.62;
const USUAL = 0.62, OPENS = 1.9; // as bright as it is in the open, and how much further than there the eye opens at most
const _way = new THREE.Vector3();

class Daylight {
  constructor() {
    this.data = new Uint8Array(SIZE * SIZE * 4).fill(128);
    this.map = new THREE.DataTexture(this.data, SIZE, SIZE, THREE.RGBAFormat);
    this.map.minFilter = this.map.magFilter = THREE.LinearFilter;
    this.map.needsUpdate = true;
    this.corner = uniform(new THREE.Vector2(1e6, 1e6)).setGroup(renderGroup);
    this.sun = uniform(new THREE.Color()).setGroup(renderGroup); // the sunlight that comes back from what it falls on, in the colour of lime
    this.on = uniform(0).setGroup(renderGroup);
    this.wide = uniform(0).setGroup(renderGroup); // (what open land throws back)
    const uv = positionWorld.xz.add(normalWorld.xz.mul(0.7)).sub(this.corner).div(SIZE * CELL), edge = min(min(uv.x, uv.y), min(uv.x.oneMinus(), uv.y.oneMinus()));
    const seen = mix(vec4(1, this.wide, 0.5, 0.5), texture(this.map, uv), smoothstep(0, 0.06, edge).mul(this.on));
    /** How much of the sky, 0 .. 1 */
    this.open = mix(seen.x, 1, smoothstep(4, 9, positionWorld.y)); // (high up a wall one sees over the roofs)
    /** The bright ground, as a shining thing mirrors it */
    this.back = this.sun.mul(seen.y);
    /** The sunlight that is thrown back to here */
    this.thrown = Fn(() => {
      // (the flanks of the joints in a floor or a bench lie hidden behind the stones beside them: there the light asks for the way of the whole surface)
      const n = mix(normalWorld, normalWorldGeometry, smoothstep(0.5, 0.92, normalWorldGeometry.y).mul(0.8)).toVar();
      const at = seen.toVar(), way = vec3(at.z.sub(0.5).mul(2), -0.55, at.w.sub(0.5).mul(2)), from = max(n.dot(way), 0);
      // (what looks up sees little of it but, in a narrow lane, the fronts and the lit undersides of the mats above it)
      return this.sun.mul(at.y).mul(from.mul(1.3).add(smoothstep(0.9, -0.1, n.y).mul(0.38)).add(mix(PHONE ? 0.08 : 0.25, 0.03, smoothstep(0, 0.6, at.x))));
    })();
    this.eye = 1;
    this.fresh = true;
  }

  /** covers: mats over the lane, places (x, z) => how much light they take (0: none); sun: the direction towards it */
  build(colliders, sun, centre, { heightAt, covered }) {
    this.on.value = colliders.length ? 1 : 0;
    this.fresh = true;
    this.wide.value = colliders.length || (centre && centre.x < 3000) ? Math.max(0.22, sun.y) * 1.2 * MUCH : 0; // (the pearl banks have no land: chapters/bank.js puts their middle far out)
    if (!colliders.length) return;
    const { x, z } = centre || { x: 35, z: -10 };
    const N = SIZE, X0 = x - N * CELL / 2, Z0 = z - N * CELL / 2, tall = new Float32Array(N * N).fill(-99), ground = new Float32Array(N * N), lit = new Float32Array(N * N), high = new Float32Array(N * N), mats = new Float32Array(N * N);
    this.corner.value.set(X0, Z0);
    this.at0 = [X0, Z0];
    const clamp = (v) => Math.min(N - 1, Math.max(0, v));
    for (const { minX, maxX, minZ, maxZ, maxY, polygon: { outer } } of colliders) {
      for (let j = clamp(Math.floor((minZ - Z0) / CELL)); j <= clamp(Math.ceil((maxZ - Z0) / CELL)); j++) {
        const pz = Z0 + (j + 0.5) * CELL;
        for (let i = clamp(Math.floor((minX - X0) / CELL)); i <= clamp(Math.ceil((maxX - X0) / CELL)); i++) {
          const px = X0 + (i + 0.5) * CELL, k = j * N + i;
          if (tall[k] >= maxY) continue;
          let inside = false;
          for (let a = 0, b = outer.length - 1; a < outer.length; b = a++) {
            const p = outer[a], q = outer[b];
            if ((p.z > pz) !== (q.z > pz) && px < (q.x - p.x) * (pz - p.z) / (q.z - p.z) + p.x) inside = !inside;
          }
          if (inside) tall[k] = maxY;
        }
      }
    }
    const flat = Math.hypot(sun.x, sun.z) || 1e-3, sx = sun.x / flat, sz = sun.z / flat, rise = Math.max(0.02, sun.y / flat) * CELL;
    // Does the sun reach the ground here, and the walls 2.6 m above it?
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i, g = ground[k] = heightAt(X0 + (i + 0.5) * CELL, Z0 + (j + 0.5) * CELL);
        if (tall[k] > g + 1.2) continue;
        let a = 1, b = 1;
        for (let s = 1; s < 60 && a + b; s++) {
          const n = Math.round(i + sx * s), m = Math.round(j + sz * s);
          if (n < 0 || m < 0 || n >= N || m >= N) break;
          const top = tall[m * N + n] - g;
          if (top > rise * s + 0.15) a = 0;
          if (top > rise * s + 2.6) b = 0;
          if (rise * s > 14) break;
        }
        mats[k] = covered?.(X0 + (i + 0.5) * CELL, Z0 + (j + 0.5) * CELL) ?? 0;
        lit[k] = a * Math.max(0.22, sun.y); // (ground: worn paths lie rough, and take more of a low sun than a flat table would)
        if (mats[k]) lit[k] = 0.24 * mats[k]; // (through the holes, see covers.js)
        high[k] = b;
      }
    }
    const { data } = this, ways = Array.from({ length: WAYS }, (_, w) => [Math.cos((w + 0.5) / WAYS * 2 * Math.PI), Math.sin((w + 0.5) / WAYS * 2 * Math.PI)]);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i, g = ground[k];
        let sky = 0, much = lit[k] * 1.2, bx = 0, bz = 0;
        for (const [dx, dz] of ways) {
          let steep = 0;
          for (const s of STEPS) {
            const n = Math.round(i + dx * s), m = Math.round(j + dz * s);
            if (n < 0 || m < 0 || n >= N || m >= N) break;
            const o = m * N + n, up = tall[o] - g;
            if (up > 1.4) {
              steep = Math.max(steep, (up - 0.9) / (s * CELL));
              // A front: does the sun stand on it, and high enough over the ground?
              const back = Math.max(0, -(dx * sx + dz * sz)), before = Math.round(j + dz * (s - 1)) * N + Math.round(i + dx * (s - 1)), e = high[before] * back * 3.2 / (1 + s * CELL * 0.45) / WAYS * (1 - mats[k] * 0.35);
              much += e;
              bx += dx * e;
              bz += dz * e;
              break;
            }
            const e = lit[o] * 2.4 / (1 + (s * CELL) ** 2 * 0.22) / WAYS;
            much += e;
            bx += dx * e * 0.8;
            bz += dz * e * 0.8;
          }
          sky += 1 / (1 + steep * steep);
        }
        const l = Math.max(much, 1e-3);
        data[k * 4] = 255 * Math.min(1, sky / WAYS) * (1 - 0.68 * mats[k]);
        data[k * 4 + 1] = 255 * Math.min(1, much * MUCH);
        data[k * 4 + 2] = 127.5 + 127.5 * bx / l;
        data[k * 4 + 3] = 127.5 + 127.5 * bz / l;
      }
    }
    // Inside the houses stands what is just before their walls, which look into both when the texture is smoothed
    const inside = (k) => tall[k] > ground[k] + 1.2;
    for (let j = 1; j < N - 1; j++) {
      for (let i = 1; i < N - 1; i++) {
        const k = j * N + i;
        if (!inside(k)) continue;
        let n = 0, sum = [0, 0, 0, 0];
        for (const o of [k - 1, k + 1, k - N, k + N, k - N - 1, k - N + 1, k + N - 1, k + N + 1]) if (!inside(o)) { n++; for (let c = 0; c < 4; c++) sum[c] += data[o * 4 + c]; }
        if (n) for (let c = 0; c < 4; c++) data[k * 4 + c] = sum[c] / n;
      }
    }
    this.map.needsUpdate = true;
  }

  /** How bright it is at a place, 0 .. 1, as the eye gets used to it: outside of the grid 1 */
  at(x, z) {
    if (!this.on.value) return 1;
    const i = Math.round((x - this.at0[0]) / CELL - 0.5), j = Math.round((z - this.at0[1]) / CELL - 0.5);
    if (i < 1 || j < 1 || i >= SIZE - 1 || j >= SIZE - 1) return 1;
    let sum = 0;
    for (const k of [j * SIZE + i, j * SIZE + i + 1, j * SIZE + i - 1, (j + 1) * SIZE + i, (j - 1) * SIZE + i]) sum += this.data[k * 4] * 0.6 + this.data[k * 4 + 1] * 0.4;
    return sum / 5 / 255;
  }

  /** How much the eye has opened: who rides from the sun into a lane sees little at first, and who comes out of it is dazzled for a moment */
  look(camera, dt) {
    const { x, z } = camera.position, way = camera.getWorldDirection(_way), here = this.at(x, z) * 0.45 + this.at(x + way.x * 4, z + way.z * 4) * 0.55;
    const want = this.sun.value.r > 0.01 ? Math.min(OPENS, Math.max(1, (USUAL / Math.max(here, 0.01)) ** 0.5)) : 1;
    this.eye = this.fresh ? want : this.eye + (want - this.eye) * (1 - Math.exp(-dt / (want > this.eye ? 2.4 : 1.1)));
    this.fresh = false;
    return this.eye;
  }

  setSun(color, intensity) { this.sun.value.copy(color).multiplyScalar(intensity * BOUNCE).multiply(LIME); }
}

/** The light of the sky and of the ground, as three's HemisphereLight, but as much of it as gets to a place, and with what the sun throws back */
class HemiDaylight extends THREE.HemisphereLight {
  constructor(field) { super(0xffffff, 0xffffff, 1); this.field = field; }
}

class HemiDaylightNode extends AnalyticLightNode {
  static get type() { return 'HemiDaylightNode'; }

  constructor(light = null) {
    super(light);
    this.groundColorNode = uniform(new THREE.Color()).setGroup(renderGroup);
  }

  update(frame) {
    super.update(frame);
    this.groundColorNode.value.copy(this.light.groundColor).multiplyScalar(this.light.intensity);
  }

  setup(builder) {
    const { field } = this.light, up = normalWorld.y.mul(0.5).add(0.5), open = field.open;
    // (from below comes what the ground throws back: in the open that of the whole land, in a lane that of its own patches of sun)
    const above = this.colorNode.mul(open).mul(mix(vec3(0.76, 0.95, 1.3), vec3(1), open)), // (what is left between high walls is the blue overhead, not the pale rim)
      below = this.groundColorNode.mul(mix(float(0.3), 1, open));
    builder.context.irradiance.addAssign(above.mul(up).add(below.mul(up.oneMinus())).add(field.thrown));
    // What shines mirrors it: the sky above and the ground below, with an edge as soft as the surface is dull. In an eye that is the light one sees it by
    builder.context.lightingModel.indirectRadiance((direction, roughness) => {
      const dull = roughness.mul(roughness), t = dull.mul(2).div(dull.add(1)), high = direction.y, wide = t.mul(t).mul(high.mul(high).oneMinus()).add(1e-4);
      return mix(below.add(field.back), above, high.div(high.mul(high).add(wide).sqrt().mul(2)).add(0.5).saturate()).div(Math.PI);
    }, builder);
  }
}

export { Daylight, HemiDaylight, HemiDaylightNode };
