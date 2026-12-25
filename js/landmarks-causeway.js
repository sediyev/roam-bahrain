import * as THREE from 'three/webgpu';
import { KIND, Shapes, walk, lineColliders, boxCollider, showNear } from './south-materials.js';
import { look, outlineCollider } from './marassi-shapes.js';
import { CAUSEWAY, DECK, causewayBridges, causewayHeight, deckHeight, unpack } from './south-map.js';
import { distToSegment } from './polygon.js';

// King Fahd Causeway, the Bahraini half: its two bridges between the coast at Al Jasra, the island Umm an Nasan and the
// island in the middle of the sea on which the border runs, and there the two towers, the passport canopies and the closed
// barriers at which the player's world ends. Courses, lengths and canopies come from the map (js/south-map.js); published
// are 934 and 3334 m for the bridges, two decks of 11.6 m, and 65 m for the towers, whose shape was measured in a photograph.

const FAR = 6000; // m from the ends of a part beyond which it is not drawn
const SEABED = -7;
const plain = (hex, flood = 0.2, polish = 0) => look(hex, KIND.plain, polish, flood);
const LOOKS = {
  road: look(0x5c5b59, KIND.track, DECK.half - 0.1, 0.34),
  line: look(0xe4e1da, KIND.soil, 0.2, 0.4),
  concrete: plain(0xbdb7aa, 0.16),
  girder: plain(0xaaa497, 0.1),
  pier: plain(0xa39c8d, 0.08),
  wet: plain(0x5d594f, 0.02),
  rail: plain(0xc4c6c4, 0.3, 0.6),
  mast: plain(0x8d9190, 0.1, 0.5),
  lamp: look(0xffe2b4, KIND.lamp, 6),
  shaft: plain(0x9b9a95, 0.34),
  slot: look(0x23292d, KIND.glass, 0.7),
  rib: plain(0xe3e2dc, 0.55, 0.2),
  cabin: look(0x202a31, KIND.glass, -0.9),
  roof: plain(0xded8ca, 0.4),
  white: plain(0xe4e2db, 0.42),
  blue: plain(0x24578c, 0.4),
  under: look(0xfff1d8, KIND.lamp, 1.6),
  booth: look(0x2a3338, KIND.glass, 0.9),
  bar: look(0xb8231c, KIND.checks, 0, 0.5),
  kerb: look(0xd9a520, KIND.checks, 0, 0.3)
};

// Points of a line at most `most` metres apart
function dense(line, most) {
  const out = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / most));
    for (let k = 0; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, z: a.z + (b.z - a.z) * k / n });
  }
  return [...out, line[line.length - 1]];
}

// ---------------------------------------------------------------------------------------------------------------------
// A bridge: two decks side by side, each a hollow girder on a row of round piers standing in the sea
// ---------------------------------------------------------------------------------------------------------------------
function buildBridge(bridge, f, near, colliders) {
  const h = DECK.half, outer = h + 0.35, bottom = -2.9;
  const lines = bridge.lines.map((points) => walk(dense(points, 26)));
  for (const line of lines) {
    const lift = (i) => deckHeight(bridge, line[i].x);
    f.sweep(line, [[-h, 0.02, -h], [h, 0.02, h]], LOOKS.road, { lift });
    // Parapets with a rail on them, then the girder under the deck
    for (const s of [-1, 1]) {
      f.sweep(line, s < 0 ? [[-outer, -0.45], [-outer, 0.82], [-h, 0.82], [-h, 0.02]] : [[h, 0.02], [h, 0.82], [outer,
        0.82], [outer, -0.45]], LOOKS.concrete, { lift });
      near.casting = false;
      near.sweep(line, [[s * (h + 0.16), 1.12], [s * (h + 0.16), 1.2]], LOOKS.rail, { lift });
      near.sweep(line, [[s * (h + 0.16), 1.2], [s * (h + 0.16), 1.12]], LOOKS.rail, { lift });
      near.casting = true;
    }
    f.sweep(line, [[-outer, -0.45], [-3.3, -0.95], [-2.7, bottom], [2.7, bottom], [3.3, -0.95], [outer, -0.45]].reverse(),
      LOOKS.girder, { lift });
    for (let i = 0; i + 1 < line.length; i += 2) {
      const part = line.slice(i, i + 3), y = Math.min(...part.map((p) => deckHeight(bridge, p.x))),
        top = Math.max(...part.map((p) => deckHeight(bridge, p.x)));
      for (const s of [-1, 1]) {
        const edge = [part[0], part[part.length - 1]].map((p) => ({ x: p.x + p.nx * s * (h + 0.18),
          z: p.z + p.nz * s * (h + 0.18) }));
        colliders.push(...lineColliders(edge, 0.2, y - 3, top + 1.1));
      }
    }
    // Piers every 50 m, their feet dark and wet
    const count = Math.round(line[line.length - 1].s / DECK.span);
    for (let k = 1; k < count; k++) {
      const p = at(line, line[line.length - 1].s * k / count), y = deckHeight(bridge, p.x) + bottom;
      f.turned(p.x, p.z, [[1.75, SEABED], [1.75, -1.5]], LOOKS.wet, { sides: 12 });
      f.turned(p.x, p.z, [[1.75, -1.5], [1.75, y - 0.9], [2.5, y - 0.35], [2.5, y + 0.03]], LOOKS.pier, { sides: 12 });
      // The joint in the deck above it
      near.sweep([at(line, p.s - 0.15), at(line, p.s + 0.15)], [[-h, 0.03], [h, 0.03]], LOOKS.wet,
        { lift: () => deckHeight(bridge, p.x) });
    }
    // Dashes between the lanes and the line along the shoulder
    near.casting = false;
    for (let s = 6; s < line[line.length - 1].s - 6; s += 12) {
      const pair = [at(line, s), at(line, s + 4)];
      near.sweep(pair, [[-0.07, 0.034], [0.07, 0.034]], LOOKS.line, { lift: (i) => deckHeight(bridge, pair[i].x) });
    }
    near.casting = true;
  }
  // Lamps between the decks, an arm over each
  const [a, b] = lines, total = a[a.length - 1].s;
  for (let k = 0; k < Math.round(total / 50); k++) {
    const s = total * (k + 0.5) / Math.round(total / 50), p = at(a, s), q = at(b, b[b.length - 1].s * s / total),
      x = (p.x + q.x) / 2, z = (p.z + q.z) / 2;
    lamp(f, x, z, p.nx, p.nz, deckHeight(bridge, x), [-1, 1]);
  }
}

// The point s metres along a line
function at(line, s) {
  const i = Math.max(1, Math.min(line.length - 1, line.findIndex((p) => p.s >= s))), a = line[i - 1], b = line[i],
    t = (s - a.s) / (b.s - a.s || 1);
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, nx: a.nx + (b.nx - a.nx) * t, nz: a.nz + (b.nz - a.nz) * t,
    s };
}

function lamp(f, x, z, nx, nz, y, sides) {
  const casting = f.casting;
  f.casting = false;
  f.tube([[x, y - 1, z], [x, y + 11, z]], [0.14, 0.08], LOOKS.mast, 5);
  for (const s of sides) {
    const px = x + nx * s * 2.6, pz = z + nz * s * 2.6;
    f.bar([x, y + 10.9, z], [px, y + 11.3, pz], 0.045, LOOKS.mast);
    f.add([[-0.6, -0.16], [0.6, -0.16], [0.6, 0.16], [-0.6, 0.16]].map(([u, v]) => [px + nx * u - nz * v, y + 11.2,
      pz + nz * u + nx * v]), [0, -1, 0], LOOKS.lamp);
    f.add([[-0.62, -0.18], [0.62, -0.18], [0.62, 0.18], [-0.62, 0.18]].map(([u, v]) => [px + nx * u - nz * v, y + 11.32,
      pz + nz * u + nx * v]), [0, 1, 0], LOOKS.mast);
  }
  f.casting = casting;
}

// ---------------------------------------------------------------------------------------------------------------------
// The towers of the two countries: a slim shaft, from 43 m up a basket of white ribs that opens like a palm, over it the
// round restaurant. Heights and radii after a photograph, scaled by the 65 m that are published
// ---------------------------------------------------------------------------------------------------------------------
function buildTower(f, x, z, colliders) {
  const sides = 28;
  // The round building at its foot
  f.turned(x, z, [[20.4, 0], [20.4, 5.4]], LOOKS.cabin, { sides: 40, panes: 56, at: (i) => i * 1.4 });
  f.turned(x, z, [[20.6, 5.3], [21.4, 5.4], [21.4, 6.3], [20.8, 6.3], [4, 7.6]], LOOKS.white, { sides: 40 });
  for (let k = 0; k < 14; k++) {
    const a = k / 14 * Math.PI * 2;
    f.bar([x + Math.cos(a) * 20.9, 0, z + Math.sin(a) * 20.9], [x + Math.cos(a) * 20.9, 5.4, z + Math.sin(a) * 20.9], 0.3,
      LOOKS.shaft);
  }
  f.turned(x, z, [[3.8, 5], [3.8, 53]], LOOKS.shaft, { sides });
  // Slots of light up the shaft
  for (let k = 0; k < 4; k++) {
    const a = k / 4 * Math.PI * 2 + 0.5, nx = Math.cos(a), nz = Math.sin(a), c = 3.84;
    const pt = (u, y) => [x + nx * c - nz * u, y, z + nz * c + nx * u];
    f.add([pt(-0.55, 9), pt(0.55, 9), pt(0.55, 41.5), pt(-0.55, 41.5)], [nx, 0, nz], LOOKS.slot, [[0, 0], [1, 0], [1, 13],
      [0, 13]]);
  }
  // The ribs: up along the shaft, then out to a level rim
  const rib = (t) => [3.95 + 19.4 * (1 - Math.cos(t * Math.PI / 2)), 42.6 + 13.4 * Math.sin(t * Math.PI / 2)], ribs = 24,
    steps = 6;
  const pt = (a, r, y) => [x + Math.cos(a) * r, y, z + Math.sin(a) * r];
  for (let k = 0; k < ribs; k++) {
    const a = k / ribs * Math.PI * 2, turn = Math.PI * 2 / ribs;
    f.tube(Array.from({ length: steps + 1 }, (_, i) => pt(a, ...rib(i / steps))), [0.2, 0.19, 0.18, 0.16, 0.14, 0.12,
      0.08], LOOKS.rib, 5);
    // A second one leaves it half way and ends between it and the next
    f.tube([0.42, 0.62, 0.82, 1].map((t, i) => pt(a + turn * 0.5 * (i / 3) ** 0.8, ...rib(t))), [0.12, 0.12, 0.1, 0.07],
      LOOKS.rib, 4);
  }
  for (const t of [0.3, 0.5, 0.68, 0.84]) {
    const [r, y] = rib(t);
    f.tube(Array.from({ length: 33 }, (_, k) => pt(k / 32 * Math.PI * 2, r, y)), 0.09, LOOKS.rib, 4);
  }
  // The restaurant under its shallow cone
  f.turned(x, z, [[3.8, 50.6], [8.2, 52.9], [8.4, 53.6]], LOOKS.white, { sides });
  f.turned(x, z, [[8.4, 53.6], [10.8, 59.2]], LOOKS.cabin, { sides, panes: 36, at: (i) => i * 1.5 });
  f.turned(x, z, [[10.8, 59.1], [11.9, 59.3], [11.9, 59.8], [1.8, 63.2]], LOOKS.roof, { sides });
  f.turned(x, z, [[1.8, 63.1], [1.8, 65], [0, 65]], LOOKS.shaft, { sides: 14 });
  const ring = (r) => Array.from({ length: 14 }, (_, k) => ({ x: x + Math.cos(k / 7 * Math.PI) * r,
    z: z + Math.sin(k / 7 * Math.PI) * r }));
  colliders.push(outlineCollider(ring(21), 0, 7), outlineCollider(ring(3.9), 0, 52), outlineCollider(ring(10), 50, 65),
    outlineCollider(ring(21), 53.5, 56.2));
}

// ---------------------------------------------------------------------------------------------------------------------
// The passport halls: flat roofs over the lanes, with a booth at each mapped desk
// ---------------------------------------------------------------------------------------------------------------------
function buildCanopies(f, near, colliders) {
  const lanes = CAUSEWAY.lanes.map((list) => unpack(CAUSEWAY, list));
  const clear = (x, z) => lanes.reduce((least, line) => {
    for (let i = 0; i + 1 < line.length; i++) least = Math.min(least, distToSegment(x, z, line[i].x, line[i].z,
      line[i + 1].x, line[i + 1].z));
    return least;
  }, Infinity);
  for (const list of CAUSEWAY.roofs) {
    const ring = unpack(CAUSEWAY, list);
    f.prism(ring, 6.3, 7.3, LOOKS.white);
    for (let i = 0; i < ring.length; i++) f.wall(ring[i], ring[(i + 1) % ring.length], 6.45, 6.75, LOOKS.blue,
      { out: 0.03 });
    f.flat(ring, 6.3, LOOKS.concrete, { below: true });
    if (ring.length > 6) continue;
    // Columns and lights on a grid that follows the roof and leaves the lanes free
    const [a, b, , d] = ring, lu = Math.hypot(b.x - a.x, b.z - a.z), lv = Math.hypot(d.x - a.x, d.z - a.z),
      nu = Math.max(2, Math.round(lu / 11)), nv = Math.max(2, Math.round(lv / 11));
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
      const s = 0.04 + 0.92 * i / nu, t = 0.04 + 0.92 * j / nv, x = a.x + (b.x - a.x) * s + (d.x - a.x) * t,
        z = a.z + (b.z - a.z) * s + (d.z - a.z) * t;
      if (clear(x, z) > 2.6) {
        f.tube([[x, 0, z], [x, 6.35, z]], 0.22, LOOKS.white, 7);
        colliders.push(boxCollider(x, z, 0, 0.22, 0.22, 0, 6.3));
      }
      if (i < nu && j < nv) {
        const x1 = x + (b.x - a.x) / nu / 2, z1 = z + (b.z - a.z) / nu / 2, ux = (b.x - a.x) / lu, uz = (b.z - a.z) / lu;
        near.add([[-1.4, -0.12], [1.4, -0.12], [1.4, 0.12], [-1.4, 0.12]].map(([u, v]) => [x1 + ux * u - uz * v, 6.27,
          z1 + uz * u + ux * v]), [0, -1, 0], LOOKS.under);
      }
    }
  }
  for (const { x, z } of unpack(CAUSEWAY, CAUSEWAY.booths)) {
    // On the island to the left of its lane
    let best = null;
    for (const line of lanes) for (let i = 0; i + 1 < line.length; i++) {
      const d = distToSegment(x, z, line[i].x, line[i].z, line[i + 1].x, line[i + 1].z);
      if (!best || d < best.d) best = { d, a: line[i], b: line[i + 1] };
    }
    const turn = Math.atan2(best.b.z - best.a.z, best.b.x - best.a.x), cs = Math.cos(turn), sn = Math.sin(turn);
    booth(f, near, x + sn * 3.1, z - cs * 3.1, turn, colliders);
  }
}

function booth(f, near, x, z, turn, colliders) {
  if (colliders.some((c) => x > c.minX - 1.2 && x < c.maxX + 1.2 && z > c.minZ - 1.2 && z < c.maxZ + 1.2 &&
    c.maxX - c.minX < 8)) return;
  f.box(x, z, turn, 3.6, 0.95, 0, 0.2, LOOKS.kerb, { at: 1 });
  f.box(x, z, turn, 1.3, 0.75, 0.2, 1.1, LOOKS.blue);
  f.box(x, z, turn, 1.26, 0.71, 1.1, 2.35, LOOKS.booth, { at: 0.9 });
  f.box(x, z, turn, 1.6, 1.05, 2.35, 2.6, LOOKS.white);
  colliders.push(boxCollider(x, z, turn, 3.6, 0.95, 0, 0.6), boxCollider(x, z, turn, 1.3, 0.8, 0, 2.6));
}

/**
 * The border, where the player's world ends: at the waist of the island a check post stands across the road, its red and
 * white barriers down, and a fence on either side of it runs into the sea.
 */
function buildBorder(f, near, colliders) {
  const x = DECK.border + 8, island = unpack(CAUSEWAY, CAUSEWAY.island);
  // How far the land reaches here
  const crossings = [];
  island.forEach((a, i) => {
    const b = island[(i + 1) % island.length];
    if ((a.x > x) !== (b.x > x)) crossings.push(a.z + (b.z - a.z) * (x - a.x) / (b.x - a.x));
  });
  const z0 = Math.min(...crossings) - 6, z1 = Math.max(...crossings) + 6;
  const roads = [CAUSEWAY.north, CAUSEWAY.south, ...CAUSEWAY.lanes].flatMap((list) => {
    const line = unpack(CAUSEWAY, list), out = [];
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i], b = line[i + 1];
      if ((a.x > x) !== (b.x > x)) out.push(a.z + (b.z - a.z) * (x - a.x) / (b.x - a.x));
    }
    return out;
  });
  const middle = roads.length ? roads.reduce((s, z) => s + z, 0) / roads.length : (z0 + z1) / 2, half = 17;
  // The roof over the lanes and the booths under it
  f.box(x, middle, 0, 6, half + 2, 6, 6.9, LOOKS.white, { bottom: true });
  f.box(x, middle, 0, 6.04, half + 2.04, 6.15, 6.45, LOOKS.blue, { top: null });
  for (let k = 0; k <= 5; k++) {
    const z = middle - half + k * half * 2 / 5;
    f.tube([[x - 3.5, 0, z], [x - 3.5, 6.05, z]], 0.2, LOOKS.white, 7);
    f.tube([[x + 3.5, 0, z], [x + 3.5, 6.05, z]], 0.2, LOOKS.white, 7);
    booth(f, near, x, z, 0, colliders);
    colliders.push(boxCollider(x + 3.5, z, 0, 0.25, 0.25, 0, 6));
    if (k === 5) continue;
    // The barrier over the lane, down
    const next = z + half * 2 / 5;
    f.box(x + 4.4, z + 0.9, 0, 0.18, 0.18, 0, 1.15, LOOKS.blue);
    for (const [y, t] of [[0.95, 0.07], [0.55, 0.035]]) {
      const a = [x + 4.4, y, z + 0.9], b = [x + 4.4, y, next - 0.7], n = (next - z - 1.6) / 0.6;
      for (const s of [-1, 1]) {
        f.add([[a[0] + s * t, y - t, a[2]], [a[0] + s * t, y - t, b[2]], [a[0] + s * t, y + t, b[2]], [a[0] + s * t,
          y + t, a[2]]], [s, 0, 0], LOOKS.bar, [[0, 0.5], [n, 0.5], [n, 0.5], [0, 0.5]]);
      }
      f.add([[a[0] - t, y + t, a[2]], [a[0] + t, y + t, a[2]], [a[0] + t, y + t, b[2]], [a[0] - t, y + t, b[2]]], [0, 1,
        0], LOOKS.bar, [[0, 0.5], [0, 0.5], [n, 0.5], [n, 0.5]]);
    }
    near.add([[x - 2, 5.97, z + 2.6], [x + 2, 5.97, z + 2.6], [x + 2, 5.97, z + 3], [x - 2, 5.97, z + 3]], [0, -1, 0],
      LOOKS.under);
  }
  // Concrete blocks before the fence, and the fence
  for (const [from, to] of [[z0, middle - half - 1.4], [middle + half + 1.4, z1]]) {
    const n = Math.max(1, Math.round(Math.abs(to - from) / 3.2)), step = (to - from) / n;
    for (let k = 0; k < n; k++) {
      const z = from + step * (k + 0.5);
      f.bar([x + 1.4, 0.4, z - step * 0.46], [x + 1.4, 0.4, z + step * 0.46], [0.3, 0.4], LOOKS.concrete, true);
      f.bar([x, 0, z], [x, 3, z], 0.05, LOOKS.mast);
      for (const y of [0.6, 1.2, 1.8, 2.4, 2.95]) f.bar([x, y, z - step / 2], [x, y, z + step / 2], 0.018, LOOKS.mast);
    }
  }
  colliders.push(boxCollider(x, (z0 + z1) / 2, 0, 0.5, (z1 - z0) / 2, 0, 3.2), boxCollider(x, middle, 0, 6, half + 2, 6,
    7));
}

/** Builds the causeway; the colliders have the shape of js/buildings.js, outlines with a bottom and a top */
function buildCauseway(scene) {
  const root = new THREE.Group(), colliders = [], shown = [];
  root.name = 'Causeway';
  const place = (name, x, z, reach, build) => {
    const group = new THREE.Group(), body = new Shapes(x, z), near = new Shapes(x, z);
    build(body, near);
    group.position.set(x, 0, z);
    const parts = [body.mesh(`Causeway${name}`), near.mesh(`Causeway${name}Near`, { shadow: false })];
    group.add(...parts);
    root.add(group);
    shown.push(showNear(group, FAR + reach, [{ mesh: parts[1], reach: 420 }]));
  };
  for (const bridge of causewayBridges()) {
    const x = Math.round((bridge.from + bridge.to) / 2), z = Math.round(bridge.lines[0].reduce((s, p) => s + p.z,
      0) / bridge.lines[0].length);
    const long = bridge.to - bridge.from > 2000;
    place(long ? 'Bridge4' : 'Bridge5', x, z, (bridge.to - bridge.from) / 2, (f, near) => buildBridge(bridge, f, near,
      colliders));
  }
  place('Island', -24850, 5550, 0, (f, near) => {
    buildTower(f, -24679.5, 5401, colliders);
    buildTower(f, -25399, 5580, colliders);
    buildCanopies(f, near, colliders);
    buildBorder(f, near, colliders);
  });
  scene.add(root);
  return {
    group: root,
    colliders,
    surfaces: [{ height: causewayHeight, reach: () => 0, drivable: true }],
    update(_elapsed, camera) { for (const show of shown) show(camera); }
  };
}

export { buildCauseway };
