import * as THREE from 'three/webgpu';
import { BLOCKS, ROADS, SIDEWALK_HEIGHT, blockAt } from './city-config.js';
import { roadNear } from './street-placements.js';
import { RAISED } from './flyovers.js';
import { polygonArea } from './polygon.js';
import { finish, inSlices } from './slices.js';

// Painted kerbs: stones of black and white in turn along the main roads, of black and yellow round the roundabouts and
// signalled junctions, where nobody may stop. Drawn as strips of road paint (road-paint.js) a few millimetres in front of
// the kerbs of city-grid.js and on top of them; elsewhere the concrete stays bare.

const WHITE = new THREE.Color(0xdedbd0);
const YELLOW = new THREE.Color(0xe0a51c);
const PAINTED = 3; // the lowest rank of road (js/road-network.js: 0 motorway .. 7 living street) with painted kerbs
const JUNCTION = 5; // ...and with yellow ones where it meets others
const NO_STOPPING = 16; // m round a junction
const PERIOD = 2; // m: a light stone and a dark one
const TOP = 0.2; // m of the kerb's top that is painted
const LIFT = 0.006; // m off the stone: enough not to flicker, too little to see
const PIECE = 10; // m of kerb looked at at a time

/** Paints the kerbs beside the roads of `network` with a `builder` of strips; `blackGaps`: its flag for two-coloured ones */
const paintKerbs = (builder, network, blackGaps) => finish(layKerbPaint(builder, network, blackGaps));
/** The same in slices (js/slices.js) */
function* layKerbPaint({ quad }, { nodes }, blackGaps) {
  // Most kerbs are nowhere near anything painted: cells of 32 m that hold some, with the junctions around them
  const near = new Map(), cell = (x, z) => Math.floor(x / 32) * 4096 + Math.floor(z / 32);
  const mark = (x, z, reach, junction = null) => {
    for (let i = -Math.ceil(reach / 32); i <= Math.ceil(reach / 32); i++) {
      for (let j = -Math.ceil(reach / 32); j <= Math.ceil(reach / 32); j++) {
        const key = cell(x + i * 32, z + j * 32);
        if (!near.has(key)) near.set(key, []);
        if (junction) near.get(key).push(junction);
      }
    }
  };
  for (const { rank, pts, raised } of ROADS) {
    if (rank <= PAINTED && !raised) pts.slice(1).forEach((b, i) => {
      const a = pts[i], n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 24);
      for (let k = 0; k <= n; k++) mark(a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n, 16);
    });
  }
  for (const n of nodes) {
    if (!n.signal && !(n.ring >= 0)) continue;
    const reach = (n.ring >= 0 ? 6 : n.reach) + NO_STOPPING;
    mark(n.x, n.z, reach, { x: n.x, z: n.z, reach });
  }
  const colorAt = (x, z, ox, oz) => {
    if (RAISED?.isSolid(x + ox * 0.3, z + oz * 0.3)) return null; // no kerb but the wall of a ramp
    const junctions = near.get(cell(x, z));
    if (!junctions) return null;
    const beside = roadNear(x, z, 14);
    if (!beside || beside.distance > 1.8 || beside.road.rank > JUNCTION) return null;
    if (junctions.some((j) => Math.hypot(j.x - x, j.z - z) < j.reach)) return YELLOW;
    return beside.road.rank <= PAINTED ? WHITE : null;
  };

  yield* inSlices(BLOCKS, 20, ({ poly, kind }) => {
    if (kind === 'pier') return;
    const turn = Math.sign(polygonArea(poly)) || 1;
    let s = 0; // m round the block: the stones run on past the corners
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length], length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < 0.02) return;
      const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length, ox = dz * turn, oz = -dx * turn; // (out over the road)
      const start = s;
      s += length;
      // No kerb where two halves of a block meet
      if (length > 0.5 && blockAt((a.x + b.x) / 2 + ox * 0.15, (a.z + b.z) / 2 + oz * 0.15)) return;
      const n = Math.ceil(length / PIECE);
      for (let k = 0, from = 0, color; k <= n; k++) {
        const t = ((k + 0.5) / n) * length, next = k < n ? colorAt(a.x + dx * t, a.z + dz * t, ox, oz) : undefined;
        if (k && next !== color) {
          if (color) stones(from, (k / n) * length, color);
          from = (k / n) * length;
        }
        color = next;
      }

      function stones(t0, t1, color) {
        const at = (t, out) => [a.x + dx * t + ox * out, a.z + dz * t + oz * out];
        const strip = (out, y, side, normal) => {
          const [ax, az] = at(t0, out), [bx, bz] = at(t1, out);
          const phase = (start + t0) % PERIOD;
          quad(ax, y, az, bx, y, bz, ...side, 1, color, PERIOD, blackGaps + 0.5, phase, phase + t1 - t0, ...normal);
        };
        // (each wound so that it faces out)
        strip(LIFT, SIDEWALK_HEIGHT / 2, [0, (SIDEWALK_HEIGHT / 2) * turn, 0], [ox, 0, oz]);
        strip(-TOP / 2, SIDEWALK_HEIGHT + LIFT, [(-dz * TOP) / 2, 0, (dx * TOP) / 2], [0, 1, 0]);
      }
    });
  });
}

export { paintKerbs, layKerbPaint };
