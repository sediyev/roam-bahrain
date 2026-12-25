import * as THREE from 'three/webgpu';
import { Fn, attribute, float, fract, max, mix, mod, step, uniform } from 'three/tsl';
import { SIDEWALK_HEIGHT, SIGNAL_TIMING } from './city-config.js';
import { edgeHeight, linePoint } from './road-network.js';
import {
  PALE_STEEL, STEEL, beam, box, colored, createPropChunks, createStreetMaterial, merged, ngon, plate, shadowOf, tube
} from './street-props.js';
import { hashPos } from './random.js';
import { finish } from './slices.js';

// The traffic lights: for every approach that stops for them (edges with `signal`, see js/road-network.js) a pole on the
// kerb beside its stop line, with a mast arm over the lanes of a wider road, and one across the junction, both facing the
// traffic; and a pedestrian signal at either end of the crossings there. They show what the cars and people obey: the
// phases of SIGNAL_TIMING, on the shared clock, by the same axisIndex (0 the main road's phase, 1 the other's).

const INSET = 0.55; // m from the kerb to a pole
const ROOM = 0.24; // half width of the place it takes
const KERB_REACH = 4.6; // m from the middle of the nearest lane: a kerb further off is not beside it
const ARM = 7.5; // m, the longest
const ARM_Y = 6.35;
const HEAD_Y = 6.05; // on the arm
const LOW_HEAD_Y = 3.6; // on the pole
const WALK_Y = 2.55;
const FAR = 60; // m from the stop line to the lights across the junction
const SHARED = 1.6; // m: poles closer together are one
const DECK = SIDEWALK_HEIGHT;

const LENS_R = 0.15;
const LENS_Y = [0.4, 0, -0.4]; // red, amber, green
const LENS_Z = 0.13;
const WALK_LENS_Y = [0.15, -0.15]; // the red man standing, the green one walking
const WALK_LENS_Z = 0.112;
const UNLIT = 0.045; // of its colour, a dark lens

/**
 * Every lamp of the signals in one material: its colour, and in `phase` when it burns, [from, steady, until]: seconds into
 * the cycle, and for how long after that steadily and then blinking.
 */
function createLampMaterial(clock) {
  const material = new THREE.MeshBasicNodeMaterial();
  const phase = attribute('phase', 'vec3');
  material.colorNode = Fn(() => {
    const t = mod(clock.sub(phase.x).add(SIGNAL_TIMING.cycle), SIGNAL_TIMING.cycle);
    const steady = float(1.0).sub(step(phase.y, t));
    const blinking = float(1.0).sub(step(phase.z, t)).mul(step(0.5, fract(clock)));
    return attribute('color', 'vec4').rgb.mul(mix(UNLIT, 1.4, max(steady, blinking)));
  })();
  return material;
}

/** `phase` as above of the red, amber and green lamps, and of the red and green man beside the traffic on `axis` */
function phasesOf(axis) {
  const { cycle, avenueAmber, avenueRed, streetAmber, walk } = SIGNAL_TIMING;
  const [from, amber, red] = axis ? [avenueRed, streetAmber, cycle] : [0, avenueAmber, avenueRed];
  const steady = (start, end) => [start, end - start, 0];
  return {
    traffic: [steady(red % cycle, (red % cycle) + cycle - (red - from)), steady(amber, red), steady(from, amber)],
    walk: [steady(amber, amber + cycle - (amber - from)), [from, walk, amber - from]]
  };
}

/** A figure about 0.24 m tall, standing or walking, as flat outlines */
function person(walking) {
  const limb = (x0, y0, x1, y1, w) => {
    const l = Math.hypot(x1 - x0, y1 - y0), nx = ((y1 - y0) / l) * w, ny = (-(x1 - x0) / l) * w;
    return [[x0 - nx, y0 - ny], [x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny]].reverse();
  };
  const head = ngon(8, 0.024).map(([x, y]) => [x, y + 0.092]);
  if (!walking) {
    return [head, limb(0, 0.062, 0, -0.03, 0.027), limb(-0.016, -0.02, -0.016, -0.115, 0.011), limb(0.016, -0.02, 0.016, -0.115, 0.011),
      limb(-0.038, 0.058, -0.04, -0.03, 0.008), limb(0.038, 0.058, 0.04, -0.03, 0.008)];
  }
  return [head, limb(-0.002, 0.062, 0.004, -0.03, 0.021), limb(0.002, -0.02, -0.045, -0.112, 0.012), limb(0.006, -0.02, 0.03, -0.066, 0.012),
    limb(0.03, -0.062, 0.034, -0.115, 0.01), limb(-0.004, 0.055, -0.05, 0.0, 0.009), limb(0.004, 0.055, 0.05, 0.01, 0.009)];
}

/** The pieces, facing +z: `head` (origin at its centre) and its lamps per axis, `walk` and its figures per axis */
function createSignalModels() {
  const black = 0x15171a, white = 0xe9e9e4, hood = [];
  for (const y of LENS_Y) { // open below
    const visor = new THREE.CylinderGeometry(LENS_R + 0.03, LENS_R + 0.03, 0.22, 10, 1, true, Math.PI / 2 - 0.35, Math.PI + 0.7);
    const inside = visor.clone().scale(0.97, 1, 0.97);
    inside.index.array.reverse();
    inside.attributes.normal.array.forEach((v, i, a) => { a[i] = -v; });
    for (const g of [visor, inside]) hood.push(colored(g.rotateX(Math.PI / 2).translate(0, y, LENS_Z + 0.1), black));
  }
  const lamps = (shapes, phases) => {
    const parts = shapes.map(([geometry, hex], i) => {
      const n = geometry.attributes.position.count, phase = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) phase.set(phases[i], k * 3);
      geometry.setAttribute('phase', new THREE.BufferAttribute(phase, 3));
      return colored(geometry, hex);
    });
    for (const g of parts) g.deleteAttribute('normal');
    return merged(parts);
  };
  const sheet = (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  const disc = (y) => new THREE.CircleGeometry(LENS_R, 14).translate(0, y, LENS_Z);
  const man = (walking, y) => merged(person(walking).map((outline) => plate(outline, WALK_LENS_Z, 0).translate(0, y, 0)));
  const axes = [0, 1].map(phasesOf);
  return {
    // A black board with a white border on its front behind the three lamps
    head: merged([
      box(0.74, 1.5, 0.02, 0, 0, 0, black), plate(sheet(0.74, 1.5), 0.012, white), plate(sheet(0.66, 1.42), 0.017, black),
      box(0.4, 1.24, 0.13, 0, 0, 0.055, black), ...hood
    ]),
    lamps: axes.map(({ traffic }) => lamps([[disc(LENS_Y[0]), 0xff2a22], [disc(LENS_Y[1]), 0xffa512], [disc(LENS_Y[2]), 0x19f07a]], traffic)),
    walk: merged([
      box(0.32, 0.64, 0.2, 0, 0, 0, black), box(0.34, 0.02, 0.12, 0, 0.32, 0.15, black), box(0.34, 0.02, 0.12, 0, 0.01, 0.15, black)
    ]),
    men: axes.map(({ walk }) => lamps([[man(false, WALK_LENS_Y[0]), 0xff2a22], [man(true, WALK_LENS_Y[1]), 0x19f07a]], walk))
  };
}

/**
 * Finds places for poles on the kerbs of `network`: { standsAt(x, z): is there room for one, beside(e, s, o, side, most,
 * inset) } , the latter a place on the kerb to the right (side 1) or left of lane offset `o` of edge e, near s metres
 * along it: { x, z, dx, dz (e's direction there), out (m from the middle of the lane) }, or null.
 */
function createKerbside({ onSidewalk, kerbDistance, walkable, raised }) {
  const p = { x: 0, z: 0, dx: 0, dz: 1 };
  const standsAt = (x, z) => onSidewalk(x, z) && kerbDistance(x, z, 0.4) > 0.35 && walkable(x - ROOM, x + ROOM, z - ROOM, z + ROOM);
  function beside(e, s, o, side, most = KERB_REACH, insets = [INSET, INSET + 0.5, INSET + 1], accept = standsAt) {
    for (const back of [0, 1, 2, 3, 4.5, 6, -5.5, -7]) { // (or beyond the crossing)
      const at = s - back * Math.sign(s - e.len / 2 || 1);
      if (edgeHeight(e, at) > 0.3) continue; // no kerb beside a flyover, but for that of the road below
      linePoint(e.line, at, o, p);
      const rx = -p.dz * side, rz = p.dx * side;
      let out = 1;
      while (out < most && !onSidewalk(p.x + rx * out, p.z + rz * out)) out += 0.15;
      if (out >= most) continue;
      for (const inset of insets) {
        const x = p.x + rx * (out + inset), z = p.z + rz * (out + inset);
        if (accept(x, z, p.dx, p.dz)) return { x, z, dx: p.dx, dz: p.dz, out: out + inset };
      }
    }
    return null;
  }
  // Does a flyover pass over (x, z)? Nothing taller than its clearance fits there
  const covered = (x, z) => raised?.any ? raised.at(x, z) !== null : false;
  return { standsAt, beside, covered };
}

/**
 * Where everything goes, from the network alone: { poles: [{ x, z, height, arm }], heads: [{ x, y, z, nx, nz (the way it
 * faces), axis, edge }], walks: [{ x, y, z, nx, nz, axis }] (axis: of the traffic people walk alongside) }
 */
function placeSignals(network) {
  const { edges, crossings } = network, { standsAt, beside, covered } = createKerbside(network);
  const poles = [], heads = [], walks = [];
  const near = (x, z, r) => poles.find((q) => Math.hypot(q.x - x, q.z - z) < r);
  function pole(x, z, height) {
    let q = near(x, z, SHARED);
    if (!q) poles.push((q = { x, z, height, arm: null }));
    q.height = Math.max(q.height, height);
    return q;
  }

  // A head on the pole itself, in front of it as the traffic sees it, unless one there already tells them the same
  function lowHead(q, nx, nz, edge) {
    const axis = edge.axisIndex;
    if (heads.some((h) => h.pole === q && h.y === LOW_HEAD_Y && h.axis === axis && h.nx * nx + h.nz * nz > 0.85)) return;
    heads.push({ x: q.x + nx * 0.1, y: LOW_HEAD_Y, z: q.z + nz * 0.1, nx, nz, axis, edge, pole: q });
  }

  const approaches = edges.filter((e) => e.signal && e.moves.length);
  for (const e of approaches) {
    const n = e.lanes.length;
    let at = null, side = 1; // (where the pole stands: 1 on the right)
    // (at the widest junctions, without any island, the kerb is a long way off)
    for (const [where, most] of [[1, KERB_REACH], [-1, KERB_REACH], [1, 9], [-1, 9], [1, 15], [-1, 15]]) {
      at ||= beside(e, e.len, e.lanes[(side = where) > 0 ? n - 1 : 0], side, most);
      if (at) break;
    }
    if (!at) continue;
    // over the lanes, if more than one: from the pole to the middle of them
    const reach = at.out + (e.lanes[n - 1] - e.lanes[0]) / 2;
    const over = n > 1 && reach <= ARM && ![0, reach / 2, reach + 0.5].some((d) => covered(at.x + at.dz * side * d, at.z - at.dx * side * d));
    const q = pole(at.x, at.z, over ? ARM_Y + 0.4 : LOW_HEAD_Y + 0.75);
    lowHead(q, -at.dx, -at.dz, e);
    if (!over || q.arm) continue;
    const ax = at.dz * side, az = -at.dx * side;
    q.arm = { ax, az, len: reach + 0.3 };
    q.height = ARM_Y + 0.4;
    heads.push({
      x: q.x + ax * reach - at.dx * 0.08, y: HEAD_Y, z: q.z + az * reach - at.dz * 0.08,
      nx: -at.dx, nz: -at.dz, axis: e.axisIndex, edge: e, pole: q
    });
  }

  // Across the junction, where the traffic going straight on (or most nearly so) leaves it
  for (const e of approaches) {
    const stop = linePoint(e.line, e.len, (e.lanes[0] + e.lanes[e.lanes.length - 1]) / 2, { x: 0, z: 0, dx: 0, dz: 1 });
    const on = e.moves.filter((m) => m.turn !== 'U').sort((a, b) => Math.abs(a.bend) - Math.abs(b.bend))[0];
    if (!on) continue;
    const f = on.to;
    let best = null;
    for (const at of [beside(f, 1, f.lanes[f.lanes.length - 1], 1), beside(f, 1, f.lanes[0], -1)]) {
      if (!at) continue;
      const ahead = (at.x - stop.x) * stop.dx + (at.z - stop.z) * stop.dz, off = Math.abs((at.x - stop.x) * stop.dz - (at.z - stop.z) * stop.dx);
      if (ahead < 8 || ahead > FAR || off > ahead * 0.7) continue;
      if (!best || off < best.off) best = { at, off };
    }
    if (!best) continue;
    const { at } = best, q = near(at.x, at.z, 4) || pole(at.x, at.z, LOW_HEAD_Y + 0.75);
    const l = Math.hypot(stop.x - q.x, stop.z - q.z);
    lowHead(q, (stop.x - q.x) / l, (stop.z - q.z) / l, e);
  }

  // Pedestrian signals, facing across the road, beside the crossing
  for (const c of crossings) {
    if (!c.signal) continue;
    for (const [x, z, way] of [[c.ax, c.az, -1], [c.bx, c.bz, 1]]) {
      const ox = c.ux * way, oz = c.uz * way; // away from the road
      let q = near(x + ox * INSET, z + oz * INSET, 3);
      for (const along of [1.7, -1.7, 2.3, -2.3]) {
        const px = x + ox * INSET - oz * along, pz = z + oz * INSET + ox * along;
        if (!q && standsAt(px, pz)) q = pole(px, pz, WALK_Y + 0.35);
      }
      if (q) walks.push({ x: q.x - ox * 0.17, y: WALK_Y, z: q.z - oz * 0.17, nx: -ox, nz: -oz, axis: 1 - c.axisIndex, pole: q, crossing: c });
    }
  }
  return { poles, heads, walks };
}

/** A pole `height` tall, its foot 0.1 m in the ground: plain grey, or `striped` black and white as high as people reach */
function createPole(height, striped) {
  const parts = [box(0.34, 0.12, 0.34, 0, 0.02, 0, STEEL, 0.8)], STRIPE = 0.4, stripes = striped ? 6 : 0;
  for (let i = 0; i < stripes; i++) parts.push(tube(0.075, 0.075, STRIPE, 0, i * STRIPE, 0, i % 2 ? 0xe6e5df : 0x1d1f21, 0, 10, true));
  parts.push(tube(0.055, 0.075, height - stripes * STRIPE + 0.1, 0, stripes * STRIPE - (striped ? 0 : 0.1), 0, PALE_STEEL, 0.8, 10, true));
  parts.push(tube(0.02, 0.06, 0.05, 0, height, 0, STEEL, 0.8));
  return merged(parts);
}

// The traffic's time, which the lamps of all signals go by: to be set every frame
const signalClock = uniform(0);
let _lampMaterial = null; // all areas share it

/** The signals of `network`: see laySignals */
const buildTrafficSignals = (scene, network) => finish(laySignals(scene, network));
const drawSignals = (scene, places) => finish(layPlacedSignals(scene, places));

/** Builds the signals of `network` in slices (js/slices.js). Returns { group, colliders (one per pole), clock: signalClock } */
function* laySignals(scene, network) {
  const places = placeSignals(network);
  yield;
  return yield* layPlacedSignals(scene, places);
}

/** Builds what placeSignals() gives */
function* layPlacedSignals(scene, { poles, heads, walks }) {
  const group = new THREE.Group();
  group.name = 'TrafficSignals';
  const models = createSignalModels();
  const bodies = createPropChunks('SignalPosts', createStreetMaterial(), { cell: 480, cullDistance: 700 });
  // (lit, they read from farther away)
  const lamps = createPropChunks('SignalLamps', _lampMaterial ??= createLampMaterial(signalClock), { cell: 480, cullDistance: 1000, castShadow: false });

  const poleModels = new Map();
  for (const { x, z, height, arm } of poles) {
    // The poles of one junction are all of a kind
    const striped = hashPos(Math.round(x / 90), 7, Math.round(z / 90)) < 0.4, key = `${height.toFixed(2)},${striped}`;
    if (!poleModels.has(key)) poleModels.set(key, [createPole(height - DECK, striped), shadowOf([[0.13, height, 0.13, 0, height / 2, 0]])]);
    const [model, shadow] = poleModels.get(key);
    bodies.add(model, x, DECK, z, 0, shadow);
    if (arm) bodies.add(beam([0, 0, 0], [arm.len, 0.12, 0], 0.06, 0.04, PALE_STEEL, 0.8, 8), x, ARM_Y, z, Math.atan2(-arm.az, arm.ax));
  }
  const place = (items, body, faces, shadow) => {
    for (const { x, y, z, nx, nz, axis } of items) {
      const yaw = Math.atan2(nx, nz);
      bodies.add(body, x, y, z, yaw, shadow);
      lamps.add(faces[axis], x, y, z, yaw);
    }
  };
  place(heads, models.head, models.lamps, shadowOf([[0.74, 1.5, 0.05, 0, 0, 0]]));
  place(walks, models.walk, models.men, shadowOf([[0.32, 0.64, 0.2, 0, 0, 0]]));
  yield* bodies.build(group);
  yield* lamps.build(group);

  const colliders = poles.map(({ x, z, height }) => ({ minX: x - 0.12, maxX: x + 0.12, minZ: z - 0.12, maxZ: z + 0.12, minY: 0, maxY: height }));
  scene.add(group);
  return { group, colliders, clock: signalClock };
}

export { signalClock, buildTrafficSignals, laySignals, createKerbside, drawSignals, placeSignals };
