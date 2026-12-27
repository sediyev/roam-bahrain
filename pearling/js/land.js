import * as THREE from 'three/webgpu';
import { ARAD, HALAH, NORTH, TOWN_SHORE } from './shore-1902.js';

// The lie of the land and of the sea bed in 1902, worked out from how far a point is from the shore. The mean sea is at
// height 0; the town stands about 2 m over it.

const ISLANDS = [[...TOWN_SHORE, ...NORTH], HALAH, ARAD].map((ring) => {
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  return { ring, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
});
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Metres to the shore: above 0 on land, below it at sea */
function inland(x, z) {
  let best = Infinity, land = false;
  for (const { ring, minX, maxX, minZ, maxZ } of ISLANDS) {
    const bx = Math.max(minX - x, 0, x - maxX), bz = Math.max(minZ - z, 0, z - maxZ);
    if (bx * bx + bz * bz > best) continue;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, az] = ring[j], [cx, cz] = ring[i], dx = cx - ax, dz = cz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      const ex = ax + dx * t - x, ez = az + dz * t - z;
      best = Math.min(best, ex * ex + ez * ez);
      if ((az > z) !== (cz > z) && x < dx * (z - az) / dz + ax) inside = !inside;
    }
    land ||= inside;
  }
  return Math.sqrt(best) * (land ? 1 : -1);
}

// Gentle unevenness of beach and lanes
const swell = (x, z) => Math.sin(x * 0.21 + Math.sin(z * 0.13) * 1.7) * Math.sin(z * 0.17 + 1.3) * 0.5 + Math.sin(x * 0.53 + z * 0.41) * 0.2;

/** Height of the ground, or of the sea bed, `d` metres inland at (x, z) */
function heightAtDistance(d, x, z) {
  if (d >= 0) return 1.75 * smooth(-4, 21, d) - 0.095 + 0.75 * smooth(20, 190, d) + swell(x, z) * 0.07 * smooth(0, 6, d);
  // East and south of the town lies a flat that nearly dries at low water; the west side falls away to the anchorage
  const flat = smooth(140, 420, x + z * 0.25);
  const west = -0.055 * Math.min(-d, 14) - 0.028 * Math.min(Math.max(-d - 14, 0), 70) - 1.6 * smooth(60, 420, -d);
  const east = -0.5 * smooth(0, 30, -d) - 2.4 * smooth(330, 620, -d);
  return (west + (east - west) * flat) + swell(x * 0.4, z * 0.4) * 0.1 * smooth(0, 25, -d) - 0.03;
}
const heightAt = (x, z) => heightAtDistance(inland(x, z), x, z);

// The same for the shaders: height in r, metres inland in g; a fine map around the lane and a coarse one for the rest. A place of
// another chapter brings its own: sample(x, z) => [height, metres inland]
const FINE = { x0: -200, z0: -150, size: 300, n: 300 }, COARSE = { x0: -3400, z0: -3400, size: 6400, n: 400 };
function heightMap({ x0, z0, size, n, sample = null }) {
  const data = new Float32Array(n * n * 4), step = size / n;
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k += 4) {
      const x = x0 + (i + 0.5) * step, z = z0 + (j + 0.5) * step, [h, d] = sample ? sample(x, z) : [null, inland(x, z)];
      data[k] = h ?? heightAtDistance(d, x, z);
      data[k + 1] = d;
      data[k + 3] = 1;
    }
  }
  const half = Uint16Array.from(data, THREE.DataUtils.toHalfFloat);
  const map = new THREE.DataTexture(half, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export { heightAt, heightAtDistance, heightMap, inland, FINE, COARSE, smooth };
