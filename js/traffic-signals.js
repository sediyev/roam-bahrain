import * as THREE from 'three/webgpu';
import { Fn, color, float, fract, mix, mod, positionGeometry, step, uniform } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SIDEWALK_HEIGHT, SIGNAL_TIMING } from './city-config.js';
import { linePoint } from './road-network.js';

// The traffic lights: for every approach that stops for them (edges with `signal`, see js/road-network.js) a pole on the
// kerb beside its stop line, with an arm over the lanes of a wider road, and one across the junction, both facing the
// traffic; and a pedestrian signal at either end of the crossings there. They show what the cars and people obey: the
// phases of SIGNAL_TIMING, on the shared clock, by the same axisIndex (0 the main road's phase, 1 the other's).

const INSET = 0.55; // m from the kerb to a pole
const ROOM = 0.24; // half width of the place it takes
const KERB_REACH = 4.6; // m from the middle of the nearest lane: a kerb further off is not beside it
const ARM = 7.5; // m, the longest
const ARM_Y = 6.1;
const HEAD_Y = 5.42; // hanging from the arm
const LOW_HEAD_Y = 3.95; // on the pole
const WALK_Y = 3.15;
const FAR = 60; // m from the stop line to the lights across the junction
const SHARED = 1.6; // m: poles closer together are one
const DECK = SIDEWALK_HEIGHT;

// Signal head (origin at its centre): a black housing, a tunnel visor over each lens and a hanger, facing +z
const HEAD_W = 0.4, HEAD_H = 1.12, HEAD_D = 0.28;
const LENS_R = 0.145;
const LENS_Y = [0.36, 0, -0.36]; // red, amber, green

/** Red, amber and green lenses, told apart by their height on the head; `main`: on the main road's phase */
function createTrafficSignalLensMaterial(main, clock) {
  const { cycle, avenueAmber, avenueRed, streetAmber } = SIGNAL_TIMING;
  const mat = new THREE.MeshBasicNodeMaterial();
  mat.colorNode = Fn(() => {
    const t = mod(clock, cycle);
    const y = positionGeometry.y;
    const isRed = step(0.18, y);
    const isGreen = float(1.0).sub(step(-0.18, y));
    const isAmber = float(1.0).sub(isRed).mul(float(1.0).sub(isGreen));

    // Main road: green, then amber from avenueAmber, red from avenueRed. The other: red until avenueRed, then green,
    // amber from streetAmber
    const green = main ? float(1.0).sub(step(avenueAmber, t)) : step(avenueRed, t).mul(float(1.0).sub(step(streetAmber, t)));
    const amber = main ? step(avenueAmber, t).mul(float(1.0).sub(step(avenueRed, t))) : step(streetAmber, t);
    const red = main ? step(avenueRed, t) : float(1.0).sub(step(avenueRed, t));

    const lit = isRed.mul(red).add(isAmber.mul(amber)).add(isGreen.mul(green));
    const hue = mix(mix(color(0x18ff68), color(0xffaa10), isAmber), color(0xff2424), isRed);
    return mix(color(0x14181e), hue.mul(1.35), lit);
  })();
  return mat;
}

/** Pedestrian signal for walking alongside the main road's traffic (or the other's): WALK, a flashing hand, a steady hand */
function createWalkSignalMaterial(main, clock) {
  const { cycle, avenueAmber, avenueRed, streetAmber, walk } = SIGNAL_TIMING;
  const from = main ? 0 : avenueRed, until = (main ? avenueAmber : streetAmber) - from;
  const mat = new THREE.MeshBasicNodeMaterial();
  mat.colorNode = Fn(() => {
    const t = mod(clock.add(cycle - from), cycle);
    const isWalk = float(1.0).sub(step(walk, t));
    const isFlashing = step(walk, t).mul(float(1.0).sub(step(until, t)));
    const handLit = float(1.0).sub(isFlashing.mul(step(0.5, fract(t))));
    const hand = mix(color(0x14181e), color(0xff5518), handLit);
    return mix(hand, color(0xf4f9ff), isWalk);
  })();
  return mat;
}

/**
 * Where everything goes, from the network alone: { poles: [{ x, z, height, arm }], heads: [{ x, y, z, nx, nz (the way it
 * faces), axis, edge }], walks: [{ x, y, z, nx, nz, axis }] (axis: of the traffic people walk alongside) }
 */
function placeSignals({ edges, crossings, onSidewalk, kerbDistance, walkable }) {
  const poles = [], heads = [], walks = [];
  const p = { x: 0, z: 0, dx: 0, dz: 1 };

  const standsAt = (x, z) => onSidewalk(x, z) && kerbDistance(x, z, 0.4) > 0.35 && walkable(x - ROOM, x + ROOM, z - ROOM, z + ROOM);
  const near = (x, z, r) => poles.find((q) => Math.hypot(q.x - x, q.z - z) < r);
  function pole(x, z, height) {
    let q = near(x, z, SHARED);
    if (!q) poles.push((q = { x, z, height, arm: null }));
    q.height = Math.max(q.height, height);
    return q;
  }

  // A place on the kerb to the right (side 1) or left of lane `o` of edge e, near s: { x, z, dx, dz (e's direction there),
  // out (m from the middle of the lane) }, or null
  function beside(e, s, o, side, most = KERB_REACH) {
    for (const back of [0, 1, 2, 3, 4.5, 6, -5.5, -7]) { // (or beyond the crossing)
      linePoint(e.line, s - back * Math.sign(s - e.len / 2 || 1), o, p);
      const rx = -p.dz * side, rz = p.dx * side;
      let out = 1;
      while (out < most && !onSidewalk(p.x + rx * out, p.z + rz * out)) out += 0.15;
      if (out >= most) continue;
      for (const extra of [INSET, INSET + 0.5, INSET + 1]) {
        const x = p.x + rx * (out + extra), z = p.z + rz * (out + extra);
        if (standsAt(x, z)) return { x, z, dx: p.dx, dz: p.dz, out: out + extra };
      }
    }
    return null;
  }

  // A head on the pole itself, in front of it as the traffic sees it, unless one there already tells them the same
  function lowHead(q, nx, nz, edge) {
    const axis = edge.axisIndex;
    if (heads.some((h) => h.pole === q && h.y === LOW_HEAD_Y && h.axis === axis && h.nx * nx + h.nz * nz > 0.85)) return;
    heads.push({ x: q.x + nx * 0.3, y: LOW_HEAD_Y, z: q.z + nz * 0.3, nx, nz, axis, edge, pole: q });
  }

  const approaches = edges.filter((e) => e.signal && e.moves.length);
  for (const e of approaches) {
    const n = e.lanes.length;
    let at = null, side = 1; // (where the pole stands: 1 on the right)
    for (const [where, most] of [[1, KERB_REACH], [-1, KERB_REACH], [1, 9], [-1, 9]]) {
      at ||= beside(e, e.len, e.lanes[(side = where) > 0 ? n - 1 : 0], side, most);
      if (at) break;
    }
    if (!at) continue;
    // over the lanes, if more than one: from the pole to the middle of them
    const reach = at.out + (e.lanes[n - 1] - e.lanes[0]) / 2;
    const over = n > 1 && reach <= ARM;
    const q = pole(at.x, at.z, over ? ARM_Y + 0.4 : LOW_HEAD_Y + 0.75);
    lowHead(q, -at.dx, -at.dz, e);
    if (!over || q.arm) continue;
    const ax = at.dz * side, az = -at.dx * side;
    q.arm = { ax, az, len: reach + 0.3 };
    q.height = ARM_Y + 0.4;
    heads.push({ x: q.x + ax * reach, y: HEAD_Y, z: q.z + az * reach, nx: -at.dx, nz: -at.dz, axis: e.axisIndex, edge: e, pole: q });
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
      if (q) walks.push({ x: q.x - ox * 0.24, y: WALK_Y, z: q.z - oz * 0.24, nx: -ox, nz: -oz, axis: 1 - c.axisIndex, pole: q, crossing: c });
    }
  }
  return { poles, heads, walks };
}

/**
 * Builds them. Returns { group, colliders (one per pole), clock } : set clock.value to the traffic's time every frame.
 */
function buildTrafficSignals(scene, network) {
  const { poles, heads, walks } = placeSignals(network);
  const group = new THREE.Group();
  group.name = 'TrafficSignals';
  const clock = uniform(0);

  const metal = new THREE.MeshStandardNodeMaterial({ color: 0x3b4046, roughness: 0.45, metalness: 0.78 });
  const housing = new THREE.MeshStandardNodeMaterial({
    color: 0x16181a, roughness: 0.5, metalness: 0.2,
    side: THREE.DoubleSide // the tunnel visors are open half-tubes
  });
  const lenses = [true, false].map((main) => createTrafficSignalLensMaterial(main, clock));
  const panels = [true, false].map((main) => createWalkSignalMaterial(main, clock));

  const poleGeo = new THREE.CylinderGeometry(0.8, 1, 1, 12).translate(0, 0.5, 0);
  const armGeo = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0, 0);
  const headGeo = mergeGeometries([
    new THREE.BoxGeometry(HEAD_W, HEAD_H, HEAD_D),
    new THREE.BoxGeometry(0.07, 0.2, 0.07).translate(0, HEAD_H / 2 + 0.1, 0),
    ...LENS_Y.map((y) => new THREE.CylinderGeometry(LENS_R + 0.03, LENS_R + 0.03, 0.24, 14, 1, true, Math.PI / 2, Math.PI)
      .rotateX(Math.PI / 2).translate(0, y, HEAD_D / 2 + 0.12))
  ]);
  const lensGeo = mergeGeometries(LENS_Y.map((y) => new THREE.CircleGeometry(LENS_R, 18).translate(0, y, HEAD_D / 2 + 0.004)));
  const walkGeo = new THREE.BoxGeometry(0.34, 0.4, 0.24);
  const panelGeo = new THREE.PlaneGeometry(0.27, 0.31).translate(0, 0, 0.125);

  const dummy = new THREE.Object3D();
  function instances(name, geometry, material, items, place) {
    if (!items.length) return;
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    mesh.name = name;
    items.forEach((item, i) => {
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      place(item);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.castShadow = mesh.receiveShadow = !material.isMeshBasicNodeMaterial;
    group.add(mesh);
  }
  const facing = ({ x, y, z, nx, nz }) => {
    dummy.position.set(x, y, z);
    dummy.rotation.y = Math.atan2(nx, nz);
  };
  instances('SignalPoles', poleGeo, metal, poles, ({ x, z, height }) => {
    dummy.position.set(x, DECK - 0.1, z);
    dummy.scale.set(0.1, height - DECK + 0.1, 0.1);
  });
  instances('SignalArms', armGeo, metal, poles.filter((q) => q.arm), ({ x, z, arm }) => {
    dummy.position.set(x, ARM_Y, z);
    dummy.rotation.y = Math.atan2(-arm.az, arm.ax);
    dummy.scale.set(arm.len, 0.11, 0.11);
  });
  instances('SignalHeads', headGeo, housing, heads, facing);
  instances('WalkSignals', walkGeo, housing, walks, facing);
  for (const axis of [0, 1]) {
    instances('SignalLenses', lensGeo, lenses[axis], heads.filter((h) => h.axis === axis), facing);
    instances('WalkPanels', panelGeo, panels[axis], walks.filter((w) => w.axis === axis), facing);
  }

  const colliders = poles.map(({ x, z, height }) => ({ minX: x - 0.12, maxX: x + 0.12, minZ: z - 0.12, maxZ: z + 0.12, minY: 0, maxY: height }));
  scene.add(group);
  return { group, colliders, clock };
}

export { buildTrafficSignals, placeSignals };
