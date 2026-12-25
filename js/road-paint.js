import * as THREE from 'three/webgpu';
import { CROSSWALK, heightOn, linePoint } from './road-network.js';
import { createRoadPaintMaterial } from './tsl-materials.js';
import { layKerbPaint } from './kerb-paint.js';
import { finish, inSlices } from './slices.js';

// Road markings generated from the drivable road network (js/road-network.js), so the paint matches where traffic
// actually drives and stops: white lane and centre lines, stop lines at the lights and stop signs and broken ones where
// traffic gives way, zebra crossings, arrows on the approaches with a lane for each way on, and the yellow lines along
// the edges of the main roads. The residential streets and the lanes of the old town have none. The painted kerbs beside
// the roads (kerb-paint.js) are drawn with the same strips.

const WHITE = new THREE.Color(0xe6e2d6);
const YELLOW = new THREE.Color(0xe8ad22);
const HEIGHT = 0.012; // above the asphalt
const RAISED_HEIGHT = 0.03; // ...of a ramp, whose surface is made of pieces
const PAINT_CELL_SIZE = 1200;
const PAINT_CULL_DISTANCE = 1650;
const PAINT_MAX_SEGMENT = 200;
const BLACK_GAPS = 2; // added to the duty of a strip whose gaps are painted too, in black (createRoadPaintMaterial)
const WIDEN_SPHERE_PAD = 16; // createRoadPaintMaterial widens thin distant strips up to 16x in screen space

// Spatial chunk builder shared by the streets' markings and those of the parking lots (js/city-grid.js), so off-screen
// and distant (> 1.65 km) road paint is culled instead of transforming the vertices of the whole city every frame.
function createRoadPaintChunkBuilder(name, { cellSize = PAINT_CELL_SIZE, cullDistance = PAINT_CULL_DISTANCE } = {}) {
  const cells = new Map();

  // From a to b, reaching (sx, sy, sz) to both sides, facing along (nx, ny, nz)
  function pushQuad(ax, ay, az, bx, by, bz, sx, sy, sz, taper, col, period, duty, u0, u1, nx = 0, ny = 1, nz = 0) {
    const mx = (ax + bx) * 0.5;
    const mz = (az + bz) * 0.5;
    const key = (Math.floor(mx / cellSize) << 16) ^ (Math.floor(mz / cellSize) & 0xffff);
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = { position: [], normal: [], side: [], paint: [], colors: [], index: [] }));
    const i = cell.position.length / 3;
    for (const [x, y, z, s, u] of [[ax, ay, az, -1, u0], [ax, ay, az, 1, u0], [bx, by, bz, taper, u1], [bx, by, bz, -taper, u1]]) {
      cell.position.push(x + sx * s, y + sy * s, z + sz * s);
      cell.normal.push(nx * 127, ny * 127, nz * 127, 0);
      cell.side.push(sx * s, sy * s, sz * s);
      cell.paint.push(u, period, duty);
      cell.colors.push(Math.round(col.r * 255), Math.round(col.g * 255), Math.round(col.b * 255), 255);
    }
    cell.index.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  // A strip w wide from a to b (at b `taper` times that), with a dash pattern (period, duty cycle) running along it
  function strip3D(ax, ay, az, bx, by, bz, w, col, period = 1, duty = 1, phase = 0, flow = 1, taper = 1) {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) return;
    const sx = ((az - bz) / len) * w * 0.5;
    const sz = ((bx - ax) / len) * w * 0.5;
    const parts = Math.max(1, Math.ceil(len / PAINT_MAX_SEGMENT));
    for (let k = 0; k < parts; k++) {
      const t0 = k / parts;
      const t1 = (k + 1) / parts;
      pushQuad(
        ax + (bx - ax) * t0,
        ay + (by - ay) * t0,
        az + (bz - az) * t0,
        ax + (bx - ax) * t1,
        ay + (by - ay) * t1,
        az + (bz - az) * t1,
        sx,
        0,
        sz,
        taper,
        col,
        period,
        duty,
        phase + len * t0 * flow,
        phase + len * t1 * flow
      );
    }
  }

  function build() {
    const group = new THREE.Group();
    group.name = name;
    const material = createRoadPaintMaterial();
    let first = null;

    for (const cell of cells.values()) {
      if (!cell.index.length) continue;
      const vertCount = cell.position.length / 3;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(cell.position, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(cell.normal), 4, true));
      geometry.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(cell.colors), 4, true));
      geometry.setAttribute('side', new THREE.Float32BufferAttribute(cell.side, 3));
      geometry.setAttribute('paint', new THREE.Float32BufferAttribute(cell.paint, 3));
      geometry.setIndex(
        vertCount <= 65535
          ? new THREE.Uint16BufferAttribute(cell.index, 1)
          : new THREE.Uint32BufferAttribute(cell.index, 1)
      );
      geometry.computeBoundingSphere();
      if (geometry.boundingSphere) geometry.boundingSphere.radius += WIDEN_SPHERE_PAD;

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `${name}Chunk`;
      mesh.receiveShadow = true;
      mesh.renderOrder = -1; // under the other see-through ground effects (contact shadows, headlight beams)
      mesh.userData.cullDistance = cullDistance;
      if (first) mesh.userData.sharesPipelineWith = first;
      else first = mesh;
      group.add(mesh);
    }
    // The geometry holds its own copies: drop the cells' arrays (the city grid keeps this builder for the session)
    cells.clear();
    return group;
  }

  return { strip3D, quad: pushQuad, build };
}

const LINE = 0.13; // m wide
const EDGE_LINE = 0.16;
const LANE_DASH = [9, 1 / 3]; // 3 m of line, 6 m of gap
const FAST_DASH = [12, 1 / 4]; // ...and 9 m of gap on the highways
const SOLID_BEFORE = 22; // m before the lights: no more changing lanes
// The lowest ranks (js/road-network.js: 0 motorway .. 7 living street) with ...
const HIGHWAY = 1;
const EDGED = 3; // yellow edge lines
const MAIN = 4; // an unbroken centre line
const MARKED = 5; // any markings at all
const STEP = 3; // m between the places a line is checked for a kerb

/**
 * Who goes first where edge e ends, as its sign and its line on the road tell: 'signal'; 'stop', out of a side street onto
 * a main road; 'giveway', on other roads and at roundabouts; or null, on the main road and among side streets.
 */
function yieldRule(e) {
  if (e.signal) return 'signal';
  if (!(e.priority > 0)) return null;
  if (e.to.ring >= 0) return 'giveway';
  const main = Math.min(...e.to.in.map((f) => (f.priority > 0 ? Infinity : f.rank)));
  if (main > MAIN) return e.rank < main ? 'giveway' : null;
  return e.rank >= MARKED && main <= EDGED ? 'stop' : 'giveway';
}

const buildRoadPaint = (scene, network, sharedBuilder) => finish(layRoadPaint(scene, network, sharedBuilder));
/** The same in slices (js/slices.js) */
function* layRoadPaint(scene, network, sharedBuilder = null) {
  const builder = sharedBuilder || createRoadPaintChunkBuilder('RoadMarkings');
  const { isRoadClear, raised } = network;
  const p = { x: 0, z: 0, dx: 0, dz: 1 }, q = { ...p };

  // (`ha`, `hb`: how high the road runs at either end)
  function strip(ax, az, bx, bz, w, col, period = 1, duty = 1, phase = 0, taper = 1, ha = 0, hb = ha) {
    builder.strip3D(ax, ha + (ha ? RAISED_HEIGHT : HEIGHT), az, bx, hb + (hb ? RAISED_HEIGHT : HEIGHT), bz, w, col, period, duty, phase, 1, taper);
  }
  // The road's height where street or edge `e` runs past (x, z): of the raised road there, if that is the one meant
  const heightOf = (e, x, z) => {
    const profile = e.profile || e.street?.profile;
    const deck = profile ? raised.at(x, z) : null;
    return deck !== null && Math.abs(deck - heightOn(profile, x, z)) < 1 ? deck : 0;
  };

  // Along line L from s0 to s1, `o` metres to the right of it, in as few straight pieces as follow its bends (the
  // dashes run on through them); not over a kerb, and only where s suits
  function trace(L, s0, s1, o, col, [period, duty] = [1, 1], { width = LINE, step = STEP, suits = null, street = null } = {}) {
    const places = [s0];
    for (let i = 0; i < L.n; i++) if (L.s[i] > s0 + 0.05 && L.s[i] < s1 - 0.05) places.push(L.s[i]);
    places.push(s1);
    let run = [];
    const draw = () => {
      for (let i = 0; i + 1 < run.length;) {
        const a = run[i];
        let to = i + 1;
        for (let j = i + 2; j < run.length; j++) {
          const b = run[j], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
          let off = 0;
          for (let k = i + 1; k < j; k++) off = Math.max(off, Math.abs((run[k].x - a.x) * (b.z - a.z) - (run[k].z - a.z) * (b.x - a.x)) / l);
          // (on a ramp it follows the road's profile, too)
          if (a.h || b.h) for (let k = i + 1; k < j; k++) off = Math.max(off, 4 * Math.abs(a.h + ((b.h - a.h) * (run[k].s - a.s)) / (b.s - a.s) - run[k].h));
          if (off > 0.04) break;
          to = j;
        }
        strip(a.x, a.z, run[to].x, run[to].z, width, col, period, duty, a.s % period, 1, a.h, run[to].h);
        i = to;
      }
      run = [];
    };
    for (let i = 0; i + 1 < places.length; i++) {
      const n = Math.max(1, Math.ceil((places[i + 1] - places[i]) / step));
      for (let k = i ? 1 : 0; k <= n; k++) {
        const s = places[i] + ((places[i + 1] - places[i]) * k) / n;
        linePoint(L, s, o, p);
        const h = street?.profile ? heightOf(street, p.x, p.z) : 0;
        if ((!suits || suits(s)) && isRoadClear(p.x, p.z, 0.12, h)) run.push({ x: p.x, z: p.z, s, h });
        else draw();
      }
    }
    draw();
  }

  // From the middle of the road out to the kerb: how far to the right of L (or, with side -1, left) the roadway reaches
  // at s, `from` metres to the right being on it
  function reach(L, s, from, side, most, h = 0) {
    let o = from;
    while ((o + side * 0.2) * side < most) {
      linePoint(L, s, o + side * 0.2, p);
      if (!isRoadClear(p.x, p.z, 0.1, h)) break;
      o += side * 0.2;
    }
    return o;
  }

  // An arrow 4 m long on the road, its tip at s, for the ways on (turns) of a lane
  function arrow(e, L, s, o, turns) {
    linePoint(L, s, o, p);
    const { x, z, dx, dz } = p, up = heightOf(e, x, z), back = up ? heightOf(e, x - dx * 4, z - dz * 4) : 0;
    const height = (b) => up + ((back - up) * b) / 4;
    // (back from the tip, to the right)
    const at = (b, r) => [x - dx * b - dz * r, z - dz * b + dx * r];
    const straight = turns.has('S');
    strip(...at(4, 0), ...at(straight ? 1.3 : 2.1, 0), 0.16, WHITE, 1, 1, 0, 1, back, height(straight ? 1.3 : 2.1));
    if (straight) strip(...at(1.35, 0), ...at(0, 0), 0.6, WHITE, 1, 1, 0, 0.04, height(1.35), up);
    for (const [turn, side] of [['L', -1], ['U', -1], ['R', 1]]) {
      if (!turns.has(turn) || (turn === 'U' && turns.has('L'))) continue;
      const b = straight ? 2.6 : 1.5; // (below the head of the arrow straight on)
      strip(...at(b + 0.5, 0), ...at(b, 0.36 * side), 0.16, WHITE, 1, 1, 0, 1, height(b));
      strip(...at(b, 0.3 * side), ...at(b, 1.05 * side), 0.62, WHITE, 1, 1, 0, 0.04, height(b));
    }
  }

  // Where edge e's traffic stops (or gives way), and what its lanes are for
  function approach(e, left) {
    const L = e.line, s = e.len + 0.2, right = e.lanes[e.lanes.length - 1];
    const marked = !!e.crossIn?.marked, rule = yieldRule(e), up = e.street?.profile ? heightOf(e, e.end.x, e.end.z) : 0;
    if (rule || marked) {
      // (a turning lane runs beside others on the same roadway: across just that)
      const from = left ?? reach(L, s, e.lanes[0], -1, e.slip ? 1.8 - e.lanes[0] : e.half + 1, up);
      const to = reach(L, s, right, 1, e.slip ? right + 1.8 : e.half + 1, up);
      const a = linePoint(L, s, from + 0.1, {}), b = linePoint(L, s, to, {});
      if (rule === 'signal' || rule === 'stop') strip(a.x, a.z, b.x, b.z, 0.4, WHITE, 1, 1, 0, 1, up);
      else strip(a.x, a.z, b.x, b.z, 0.3, WHITE, 0.9, 0.6, 0, 1, up);
    }
    if (e.lanes.length < 2 || e.len < 24 || !e.moves.some((m) => m.turn !== 'S')) return;
    e.lanes.forEach((o, i) => {
      const turns = new Set(e.moves.filter((m) => m.out[i] >= 0).map((m) => m.turn));
      for (const back of e.len > 75 ? [5, 38] : [5]) if (turns.size) arrow(e, L, e.len - back, o, turns);
    });
  }

  yield* inSlices(network.paintEdges, 40, (s) => {
    const [n0, n1] = s.lanes, [ahead, against] = s.edges || [];
    // (at the lights even a side street has its stop line)
    const lights = [ahead, against].some((e) => e?.signal);
    if (!(n0 + n1) || s.ring >= 0 || (s.rank > MARKED && !lights)) return;
    const L = s.line, s0 = s.stops[0], s1 = L.len - s.stops[1];
    // the gap between the lanes either way: where the centre line runs
    const middle = n0 && n1 ? (Math.min(...s.offsets[0]) + Math.max(...s.offsets[1].map((o) => -o))) / 2 : null;
    const dash = s.rank <= HIGHWAY ? FAST_DASH : LANE_DASH;
    if (s1 - s0 > 4 && s.rank <= MARKED) {
      if (middle !== null && s.w >= 5.8) trace(L, s0, s1, middle, WHITE, s.rank <= MAIN ? undefined : LANE_DASH, { street: s });
      // between lanes going the same way
      for (const [offsets, sign, edge] of [[s.offsets[0], 1, ahead], [s.offsets[1], -1, against]]) {
        for (let k = 0; k + 1 < offsets.length; k++) {
          const o = (sign * (offsets[k] + offsets[k + 1])) / 2;
          const solid = edge?.signal ? Math.min(SOLID_BEFORE, (s1 - s0) / 2) : 0;
          trace(L, sign > 0 ? s0 : s0 + solid, sign > 0 ? s1 - solid : s1, o, WHITE, dash, { street: s });
          if (solid) trace(L, sign > 0 ? s1 - solid : s0, sign > 0 ? s1 : s0 + solid, o, WHITE, undefined, { street: s });
        }
      }
      // Yellow along the kerbs; where the opposite carriageway runs beside this one without a kerb between them, white
      if (s.rank <= EDGED && !s.slip) {
        for (const side of [-1, 1]) {
          const kerb = (at) => {
            linePoint(L, at, side * (s.half + 0.9), q);
            return !isRoadClear(q.x, q.z, 0.1, s.profile ? heightOn(s.profile, q.x, q.z) : 0);
          };
          trace(L, s0, s1, side * (s.half - 0.35), YELLOW, undefined, { width: EDGE_LINE, step: 2 * STEP, suits: kerb, street: s });
          if (side < 0 && !(n0 && n1)) trace(L, s0, s1, -(s.half - 0.2), WHITE, undefined, { step: 2 * STEP, suits: (at) => !kerb(at), street: s });
        }
      }
    }
    if (ahead?.moves.length) approach(ahead, middle);
    if (against?.moves.length) approach(against, middle === null ? null : -middle);
  });

  // Zebra crossings, kerb to kerb, in whole stripes
  for (const c of network.crossings) {
    if (c.marked) strip(c.ax, c.az, c.bx, c.bz, CROSSWALK - 0.2, WHITE, c.len / Math.round(c.len / 1.1), 0.5);
  }

  yield* layKerbPaint(builder, network, BLACK_GAPS);

  const group = builder.build();
  scene.add(group);
  return group;
}

export { buildRoadPaint, layRoadPaint, createRoadPaintChunkBuilder, yieldRule };
