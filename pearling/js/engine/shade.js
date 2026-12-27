import * as THREE from 'three/webgpu';
import { float, max, min, normalWorld, positionWorld, renderGroup, smoothstep, texture, uniform } from 'three/tsl';

// The shade of the houses for phones, instead of the sun's shadow maps: with those an iPhone 17 gave up in Roam Bahrain, twice.
// Houses stand still and so does the sun, so it is enough to work out once, for every place on a grid, how high up the shade
// reaches there. After that a point's shade costs a single look into one texture. What moves casts none (people.js puts a soft
// spot under everybody's feet).

const SIZE = 640, CELL = 0.25;
const LOW = -4;

class HouseShade {
  constructor() {
    this.heights = new Float32Array(SIZE * SIZE).fill(LOW);
    this.map = new THREE.DataTexture(new Uint16Array(SIZE * SIZE).fill(THREE.DataUtils.toHalfFloat(LOW)), SIZE, SIZE, THREE.RedFormat, THREE.HalfFloatType);
    this.map.minFilter = this.map.magFilter = THREE.LinearFilter;
    this.map.needsUpdate = true;
    this.corner = uniform(new THREE.Vector2()).setGroup(renderGroup);
    this.color = uniform(new THREE.Color()).setGroup(renderGroup);
    // Looked up a little before the surface: a sunny front would else lie in the shade of its own house
    const at = positionWorld.add(normalWorld.mul(0.32));
    const uv = at.xz.sub(this.corner).div(SIZE * CELL), edge = min(min(uv.x, uv.y), min(float(1).sub(uv.x), float(1).sub(uv.y)));
    const lit = smoothstep(-0.12, 0.2, at.y.sub(texture(this.map, uv).r));
    /** The sun's light as it arrives: the light's colorNode */
    this.colorNode = this.color.mul(max(lit, smoothstep(0.01, 0, edge)));
  }

  /** The obstacles of the walk (shapes.js) are what casts shade; sun: the direction towards it; the map covers 160 m around (x, z) */
  build(colliders, sun, { x, z } = { x: 35, z: -10 }) {
    const { heights } = this, X0 = x - SIZE * CELL / 2, Z0 = z - SIZE * CELL / 2;
    this.corner.value.set(X0, Z0);
    heights.fill(LOW);
    for (const { minX, maxX, minZ, maxZ, maxY, polygon: { outer } } of colliders) {
      const clamp = (v) => Math.min(SIZE - 1, Math.max(0, v));
      for (let j = clamp(Math.floor((minZ - Z0) / CELL)); j <= clamp(Math.ceil((maxZ - Z0) / CELL)); j++) {
        const z = Z0 + (j + 0.5) * CELL;
        for (let i = clamp(Math.floor((minX - X0) / CELL)); i <= clamp(Math.ceil((maxX - X0) / CELL)); i++) {
          const x = X0 + (i + 0.5) * CELL, k = j * SIZE + i;
          if (heights[k] >= maxY) continue;
          let inside = false;
          for (let a = 0, b = outer.length - 1; a < outer.length; b = a++) {
            const p = outer[a], q = outer[b];
            if ((p.z > z) !== (q.z > z) && x < (q.x - p.x) * (z - p.z) / (q.z - p.z) + p.x) inside = !inside;
          }
          if (inside) heights[k] = maxY;
        }
      }
    }
    // From the sun's side to the other, row by row: the shade over a place is that of its neighbour towards the sun, a step lower
    const alongX = Math.abs(sun.x) >= Math.abs(sun.z), main = alongX ? sun.x : sun.z, cross = (alongX ? sun.z : sun.x) / Math.abs(main);
    const drop = sun.y / Math.abs(main) * CELL, shade = heights.slice(), index = (n, m) => (alongX ? m * SIZE + n : n * SIZE + m);
    const way = main > 0 ? -1 : 1, first = main > 0 ? SIZE - 2 : 1;
    for (let n = first; n >= 0 && n < SIZE; n += way) {
      for (let m = 0; m < SIZE; m++) {
        const from = Math.min(SIZE - 1, Math.max(0, m + cross)), m0 = Math.min(SIZE - 2, Math.floor(from)), f = from - m0;
        const above = shade[index(n - way, m0)] * (1 - f) + shade[index(n - way, m0 + 1)] * f - drop, k = index(n, m);
        if (above > shade[k]) shade[k] = above;
      }
    }
    const { data } = this.map.image;
    for (let k = 0; k < shade.length; k++) data[k] = THREE.DataUtils.toHalfFloat(Math.max(LOW, shade[k]));
    this.map.needsUpdate = true;
  }
}

export { HouseShade };
