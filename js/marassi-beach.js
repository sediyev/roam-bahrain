import * as THREE from 'three/webgpu';
import { MAP, DECK, SAND, marassiPalms } from './marassi-map.js';
import { SURFACE, sandMaterial, marassiMaterial } from './marassi-materials.js';
import { createParkLampPoolMaterial } from './tsl-materials.js';
import { CENTRE, Faces, look, points, edgesOf, boxRing, outlineCollider } from './marassi-shapes.js';
import { LOOKS as L } from './marassi-buildings.js';
import { distToSegment, pointInPolygon } from './polygon.js';
import { mulberry32 } from './random.js';

// The beach of Marassi Al Bahrain: the sand that falls into the sea along the mapped shore, the breakwaters' boulders,
// loungers under parasols, the mapped beach huts, the promenade's low wall, lamps, planters, kiosks and shade sails.
// Shore, breakwaters, huts and the edge of the sand are the map's; what stands on it is typical, not recorded.

const GROUND = 0.22, SEABED = -3.4;
const LOUNGERS = 300; // m, how far off they are drawn
const C = {
  canvas: look(0xf1ece0, SURFACE.render),
  frame: look(0xa9845a, SURFACE.render),
  cushion: look(0xeee8da, SURFACE.render),
  board: look(0x9b7a55, SURFACE.slats),
  stone: look(0xd5c9b2, SURFACE.render, 0, 0.1),
  rock: look(0xa89c88, SURFACE.render),
  wetRock: look(0x5f5a4d, SURFACE.render),
  red: look(0xb8402c, SURFACE.render),
  lamp: look(0xffd9a0, SURFACE.lamp, 2.4),
  bronze: L.bronze,
  plant: L.plant,
  net: look(0xe9e6dc, SURFACE.slats)
};

// A curve of points every `step` metres along a flat line, its corners rounded a little
function along(flat, step) {
  const pts = points(flat), out = [];
  let left = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
    let s = left;
    for (; s < l; s += step) out.push({ x: a.x + (b.x - a.x) * s / l, z: a.z + (b.z - a.z) * s / l });
    left = s - l;
  }
  if (left > step / 2) out.pop();
  out.push(pts[pts.length - 1]);
  return out;
}

// Outward normals of a line of points, averaged over `reach` neighbours, so that strips laid beside it don't fold
function normalsOf(line, reach) {
  return line.map((_, i) => {
    const a = line[Math.max(0, i - reach)], b = line[Math.min(line.length - 1, i + reach)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: (b.z - a.z) / l, z: (a.x - b.x) / l };
  });
}

function sandMesh() {
  const position = [], normal = [], index = [];
  for (const flat of MAP.sand) {
    const line = along(flat, 4), out = normalsOf(line, 6), cols = SAND.length, base = position.length / 3, n = line.length;
    line.forEach((p, i) => {
      SAND.forEach(([d, y], k) => {
        // The ends dive under the breakwaters
        const end = Math.min(i, n - 1 - i) * 4, sink = d > 0 ? Math.max(0, 1 - end / 10) * 0.5 : 0;
        const [d0, y0] = SAND[Math.max(0, k - 1)], [d1, y1] = SAND[Math.min(cols - 1, k + 1)], slope = (y0 - y1) / (d1 - d0), s = Math.hypot(1, slope);
        position.push(p.x + out[i].x * d - CENTRE.x, y - sink, p.z + out[i].z * d - CENTRE.z);
        normal.push(out[i].x * slope / s, 1 / s, out[i].z * slope / s);
        if (i && k) {
          const a = base + (i - 1) * cols + k - 1, b = a + cols;
          index.push(a, b, a + 1, b, b + 1, a + 1);
        }
      });
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, sandMaterial());
  mesh.name = 'MarassiSand';
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------------------------------------------------------------
// Small things, each built once round the origin
// ---------------------------------------------------------------------------------------------------------------------

const origin = { x: 0, z: 0 };
const piece = (build) => { const f = new Faces(origin); build(f); return f.geometry(); };

const lounger = (f, x) => {
  f.box(x, 0.35, 0, 0.32, 0.65, 0.24, 0.36, C.cushion);
  f.box(x, 0.2, 0, 0.27, 0.9, 0, 0.24, C.frame, { top: null });
  for (const up of [1, -1]) {
    f.add([[x - 0.32, 0.34, -0.3], [x + 0.32, 0.34, -0.3], [x + 0.32, 0.82, -0.88], [x - 0.32, 0.82, -0.88]], [0, 0.77 * up, 0.64 * up], C.cushion);
  }
};
/** Two loungers facing +z, a square parasol between them */
const loungerSet = () => piece((f) => {
  lounger(f, -0.85);
  lounger(f, 0.85);
  f.box(0, -0.25, 0, 0.03, 0.03, 0, 2.55, C.frame, { top: null });
  parasol(f);
});
const parasol = (f) => {
  const r = 1.45, eaves = 2.15, tip = [0, 2.75, -0.25];
  const corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, z]) => [x, eaves, z - 0.25]);
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4], n = [(p[0] + q[0]) / r / 2 * 0.38, 0.92, ((p[2] + q[2]) / 2 + 0.25) / r * 0.38];
    f.add([p, q, tip], n, C.canvas);
    f.add([p, q, tip], n.map((v) => -v), L.dim);
  });
};

/** A beach hut 3 m square, open to +z: timber posts, a flat roof, curtains, a day bed */
const hut = () => piece((f) => {
  for (const x of [-1.4, 1.4]) for (const z of [-1.4, 1.4]) f.box(x, z, 0, 0.07, 0.07, 0, 2.5, C.frame, { top: null });
  f.box(0, 0, 0, 1.65, 1.65, 2.5, 2.68, C.canvas, { bottom: true });
  for (const x of [-1.42, 1.42]) {
    for (const s of [1, -1]) f.add([[x, 0.1, -1.4], [x, 0.1, 0.3], [x, 2.5, 0.1], [x, 2.5, -1.4]], [s, 0, 0], C.canvas);
  }
  for (const s of [1, -1]) f.add([[-1.4, 0.1, -1.42], [1.4, 0.1, -1.42], [1.4, 2.5, -1.42], [-1.4, 2.5, -1.42]], [0, 0, s], C.canvas);
  f.box(0, -0.35, 0, 1.15, 0.85, 0.05, 0.45, C.cushion);
});

/** A lamp on the promenade, knee high */
const bollard = () => piece((f) => {
  f.box(0, 0, 0, 0.09, 0.09, 0, 0.72, C.bronze, { top: null });
  f.box(0, 0, 0, 0.085, 0.085, 0.72, 0.86, C.lamp, { top: null });
  f.box(0, 0, 0, 0.1, 0.1, 0.86, 0.92, C.bronze);
});

/** A boulder: twenty faces knocked out of shape */
const boulder = () => piece((f) => {
  const random = mulberry32(12), g = new THREE.IcosahedronGeometry(1, 0), at = g.attributes.position, moved = new Map();
  const corner = (i) => {
    const key = [at.getX(i), at.getY(i), at.getZ(i)].map((v) => Math.round(v * 100)).join();
    if (!moved.has(key)) {
      const k = 0.78 + random() * 0.34;
      moved.set(key, [at.getX(i) * k, Math.max(-0.7, Math.min(0.62, at.getY(i) * k)), at.getZ(i) * k]);
    }
    return moved.get(key);
  };
  for (let i = 0; i < at.count; i += 3) {
    const [p, q, r] = [corner(i), corner(i + 1), corner(i + 2)], u = q.map((v, k) => v - p[k]), w = r.map((v, k) => v - p[k]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
    if (l > 1e-4) f.add([p, q, r], n.map((v) => v / l), C.rock);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Where they go
// ---------------------------------------------------------------------------------------------------------------------

const UP = new THREE.Vector3(0, 1, 0);
/** Collects placements: position in the world, turn about y (0 faces +z), scale (one number or three), colour */
class Placements {
  constructor() { this.items = []; }
  put(x, y, z, turn, scale = 1, hex = null, tilt = null) {
    const s = Array.isArray(scale) ? scale : [scale, scale, scale];
    const q = new THREE.Quaternion().setFromAxisAngle(UP, turn);
    if (tilt) q.multiply(tilt);
    this.items.push({
      matrix: new THREE.Matrix4().compose(new THREE.Vector3(x - CENTRE.x, y, z - CENTRE.z), q, new THREE.Vector3(...s)),
      hex, x, y, z
    });
  }
}

const inRings = (rings, x, z) => rings.some((r) => pointInPolygon(r, x, z));
const toRing = (ring, x, z) => ring.reduce((d, p, i) => { const q = ring[(i + 1) % ring.length]; return Math.min(d, distToSegment(x, z, p.x, p.z, q.x, q.z)); }, Infinity);

function furnish() {
  const random = mulberry32(2024), sets = new Placements(), huts = new Placements(), lamps = new Placements(), rocks = new Placements(), glow = new Placements();
  const still = new Faces(), colliders = [];
  const beaches = MAP.beach.map(points), edge = MAP.promenade.map(points);
  const houses = MAP.pavilions.map(points);
  const taken = []; // [x, z, radius]
  const free = (x, z, r) => taken.every(([a, b, c]) => Math.hypot(a - x, b - z) > r + c);
  const facing = (nx, nz) => Math.atan2(nx, nz); // the turn that looks along (nx, nz)

  // Beach huts where the map has them, looking at the water
  const shore = MAP.sand.flatMap((flat) => { const line = along(flat, 6), out = normalsOf(line, 3); return line.map((p, i) => ({ ...p, n: out[i] })); });
  const seaward = (x, z) => shore.reduce((best, p) => { const d = Math.hypot(p.x - x, p.z - z); return d < best.d ? { d, p } : best; }, { d: Infinity }).p.n;
  for (let i = 0; i < MAP.cabanas.length; i += 3) {
    const [x, z, turn] = MAP.cabanas.slice(i, i + 3), n = seaward(x, z), want = facing(n.x, n.z);
    // The mapped square's side that comes nearest to the sea
    const t = [0, 1, 2, 3].map((k) => -turn + k * Math.PI / 2).sort((a, b) => Math.cos(b - want) - Math.cos(a - want))[0];
    huts.put(x, GROUND, z, t);
    taken.push([x, z, 2.4]);
    colliders.push(outlineCollider(boxRing(x, z, turn, 1.6, 1.6), 0, 2.9));
  }
  for (const { x, y, z } of marassiPalms()) {
    taken.push([x, z, 0.9]);
    if (y > DECK) still.box(x, z, 0.4, 1, 1, DECK, y + 0.05, C.stone, { top: C.plant }); // on a pool deck: in a tub
  }

  // A boardwalk from Cipriani's side down to the water, and mats on the other ways across the sand
  const walk = (flat, half) => {
    for (const e of edgesOf(points(flat), false)) {
      const m = { x: (e.a.x + e.b.x) / 2, z: (e.a.z + e.b.z) / 2 };
      still.add(boxRing(m.x, m.z, Math.atan2(e.dz, e.dx), e.length / 2 + 0.3, half).map((p) => [p.x, GROUND + 0.05, p.z]), [0, 1, 0], C.board,
        [[0, 0], [e.length / 0.16, 0], [e.length / 0.16, 1], [0, 1]]);
      for (let s = 0; s <= e.length; s += 2) taken.push([e.a.x + e.dx * s, e.a.z + e.dz * s, 1.4]);
    }
  };
  walk([7068, -7658, 7090, -7628, 7117, -7611, 7170, -7597, 7202, -7588], 1);

  // Lifeguards, a volleyball net
  for (const [x, z] of [[7122, -7748], [7058, -7602], [6885, -7296]]) {
    const n = seaward(x, z);
    tower(still, x, z, Math.atan2(n.x, -n.z));
    colliders.push(outlineCollider(boxRing(x, z, Math.atan2(n.x, -n.z), 1.2, 1.2), 0, 5));
    taken.push([x, z, 5]);
  }
  net(still, 7030, -7612, 0.9);
  taken.push([7030, -7612, 9]);
  houses.forEach((ring) => { for (const e of edgesOf(ring)) for (let s = 0; s < e.length; s += 3) taken.push([e.a.x + e.dx * s, e.a.z + e.dz * s, 2.2]); });

  // Rows of loungers along the water, in groups with ways between them
  MAP.sand.forEach((flat, b) => {
    const line = along(flat, 4.7), out = normalsOf(line, 4);
    line.forEach((p, i) => {
      if (i % 9 > 6 || i < 5 || i > line.length - 6) return;
      const sand = (Math.floor(i / 9) + b) % 2;
      for (const d of [6.5, 13]) {
        const n = out[i], x = p.x - n.x * d, z = p.z - n.z * d;
        const ring = beaches.find((r) => pointInPolygon(r, x, z));
        if (!ring || toRing(ring, x, z) < 3 || !free(x, z, 2) || random() < 0.04) continue;
        sets.put(x, GROUND, z, facing(n.x, n.z) + (random() - 0.5) * 0.1, 1, sand ? 0xd9c39c : null);
        taken.push([x, z, 1.9]);
      }
    });
  });
  // and round the pools
  for (let i = 0; i < MAP.pools.length; i += 5) {
    const [x, z, turn, hu, hv] = MAP.pools.slice(i, i + 5), cs = Math.cos(turn), sn = Math.sin(turn);
    for (let u = -hu + 2; u < hu - 1; u += 4) {
      for (const v of [-hv - 1.9, hv + 1.9]) sets.put(x + u * cs - v * sn, DECK + 0.05, z + u * sn + v * cs, facing(sn * Math.sign(v), -cs * Math.sign(v)), 1, i % 2 ? 0xd9c39c : null);
    }
  }

  // The low wall between promenade and sand, open where paths come through and every 45 m, with a step and lamps
  const ways = points(MAP.ways);
  let run = 0;
  for (const line of edge) {
    for (const e of edgesOf(line, false)) {
      const pieces = Math.max(1, Math.round(e.length / 6));
      for (let k = 0; k < pieces; k++) {
        const s0 = e.length * k / pieces, s1 = e.length * (k + 1) / pieces, x = e.a.x + e.dx * (s0 + s1) / 2, z = e.a.z + e.dz * (s0 + s1) / 2;
        run += s1 - s0;
        const turn = Math.atan2(e.dz, e.dx), half = (s1 - s0) / 2;
        const open = run % 45 < 6 || ways.some((w) => Math.hypot(w.x - x, w.z - z) < 4.5);
        if (open) { // timber laid to the sand
          still.box(x - e.nx, z - e.nz, turn, half, 1.6, 0, GROUND + 0.06, C.board, { at: 6 });
          continue;
        }
        still.box(x, z, turn, half + 0.05, 0.2, 0, GROUND + 0.45, C.stone);
        still.box(x - e.nx * 0.42, z - e.nz * 0.42, turn, half, 0.25, 0, GROUND + 0.14, C.stone);
        colliders.push(outlineCollider(boxRing(x, z, turn, half + 0.05, 0.2), 0, GROUND + 0.45));
        if (Math.round(run / 6) % 2) {
          lamps.put(x + e.nx * 0.75, GROUND, z + e.nz * 0.75, 0);
          glow.put(x + e.nx * 0.75, GROUND + 0.04, z + e.nz * 0.75, 0, 8);
        }
        // Planting behind the wall in places
        if (Math.round(run / 6) % 5 === 1) {
          const px = x + e.nx * 1.9, pz = z + e.nz * 1.9;
          if (inRings(beaches, px, pz)) continue;
          still.box(px, pz, turn, 1.7, 0.45, 0, GROUND + 0.5, C.stone, { top: C.plant });
        }
      }
    }
  }

  // Kiosks and shade sails on the open paving
  for (const [x, z, t] of [[7008, -7672, 0.4], [6939, -7624, 1], [7189, -7946, 0.9], [6872, -7449, 1]]) {
    kiosk(still, x, z, t);
    colliders.push(outlineCollider(boxRing(x, z, t, 1.6, 1.3), 0, 3));
  }
  for (const [x, z, t, s] of [[7158, -7880, 0.7, 5.5], [7166, -7888, 0.8, 5], [7152, -7871, 0.6, 5], [6921, -7541, 1, 4.5], [6928, -7533, 1, 4.5], [7050, -7672, 0.58, 4.5], [7060, -7678, 0.58, 4.5], [6893, -7487, 1, 4.5]]) {
    sail(still, x, z, t, s);
  }

  // Light from the shops on the paving before them
  const fronts = edgesOf(points(MAP.mall.ring)).filter((_, i) => MAP.mall.edges[i] !== 'i').map((e) => [e, 5.5]);
  for (const name of ['shores', 'bay', 'vista']) for (const e of edgesOf(points(MAP[name].podium))) fronts.push([e, 3.5]);
  for (const [e, d] of fronts) {
    const n = Math.floor(e.length / 6);
    for (let j = 0; j < n; j++) {
      const s = e.length * (j + 0.5) / n;
      glow.put(e.a.x + e.dx * s + e.nx * d, GROUND + 0.04, e.a.z + e.dz * s + e.nz * d, 0, 13);
    }
  }

  // Breakwaters: a slope of rubble all round, boulders over it
  MAP.rocks.forEach((flat) => {
    const line = along(flat, 5.5), out = normalsOf(line, 1);
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i], b = line[i + 1], n = out[i], m = out[i + 1];
      const row = (p, q, d, y) => [p.x + q.x * d, y, p.z + q.z * d];
      const up = [(n.x + m.x) * 0.3, 0.8, (n.z + m.z) * 0.3];
      still.add([row(a, n, -0.8, 0.3), row(b, m, -0.8, 0.3), row(b, m, 3, -1.3), row(a, n, 3, -1.3)], up, C.rock);
      still.add([row(a, n, 3, -1.3), row(b, m, 3, -1.3), row(b, m, 6.5, SEABED), row(a, n, 6.5, SEABED)], up, C.wetRock);
    }
    const fine = along(flat, 1.95), side = normalsOf(fine, 2);
    fine.forEach((p, i) => {
      for (const d of [0.2, 2.1, 3.9]) {
        if (random() < 0.14) continue;
        const away = d + (random() - 0.5) * 1.2, s = 0.55 + random() ** 2 * 0.75, y = 0.12 - Math.max(0, away) * 0.55;
        const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(random() - 0.5, 0, random() - 0.5).normalize(), random() * 0.9);
        rocks.put(p.x + side[i].x * away, y, p.z + side[i].z * away, random() * 6.28, [s * (0.9 + random() * 0.5), s * 0.85, s], y < -1.45 ? 0x8a8474 : random() < 0.4 ? 0xe6dfd0 : null, tilt);
      }
    });
  });
  return { sets, huts, lamps, rocks, glow, still, colliders };
}

/** A lifeguard's lookout: a hut on stilts with a ladder, a red flag on it. turn: its u axis along the shore */
function tower(f, x, z, turn) {
  const cs = Math.cos(turn), sn = Math.sin(turn), at = (u, v) => [x + u * cs - v * sn, z + u * sn + v * cs];
  for (const u of [-1, 1]) for (const v of [-1, 1]) f.box(...at(u, v), turn, 0.08, 0.08, 0, 2.1, C.frame, { top: null });
  f.box(x, z, turn, 1.45, 1.45, 2.1, 2.25, C.frame, { bottom: true });
  f.box(...at(0, 0.45), turn, 1.1, 0.8, 2.25, 4.1, C.canvas, { top: null });
  f.box(x, z, turn, 1.6, 1.6, 4.1, 4.25, C.red, { bottom: true });
  f.box(...at(0, 1.9), turn, 0.5, 0.45, 0, 1.1, C.frame);
  f.box(...at(1.4, 1.4), turn, 0.03, 0.03, 2.25, 6.2, C.bronze);
  const [px, pz] = at(1.45, 1.4), [qx, qz] = at(2.4, 1.4);
  for (const s of [1, -1]) f.add([[px, 5.5, pz], [qx, 5.5, qz], [qx, 6.15, qz], [px, 6.15, pz]], [-sn * s, 0, cs * s], C.red);
}

function net(f, x, z, turn) {
  const cs = Math.cos(turn), sn = Math.sin(turn), at = (u) => [x + u * cs, z + u * sn];
  for (const u of [-4.75, 4.75]) f.box(...at(u), turn, 0.05, 0.05, 0, 2.55, C.bronze);
  const [ax, az] = at(-4.7), [bx, bz] = at(4.7);
  for (const s of [1, -1]) f.add([[ax, 1.65, az], [bx, 1.65, bz], [bx, 2.45, bz], [ax, 2.45, az]], [-sn * s, 0, cs * s], C.net, [[0, 0], [94, 0], [94, 1], [0, 1]]);
}

function kiosk(f, x, z, turn) {
  f.box(x, z, turn, 1.5, 1.2, 0, 1.1, C.board, { at: 6, top: C.canvas });
  f.box(x, z, turn, 1.4, 1.1, 1.1, 2.6, L.shop, { at: 0.7 });
  f.box(x, z, turn, 2.3, 2, 2.6, 2.85, C.canvas, { bottom: true });
}

/** A square sail, two corners high and two low, on four leaning masts */
function sail(f, x, z, turn, r) {
  const corners = [[-r, -r, 4.6], [r, -r, 3], [r, r, 4.6], [-r, r, 3]].map(([u, v, y]) => {
    const px = x + u * Math.cos(turn) - v * Math.sin(turn), pz = z + u * Math.sin(turn) + v * Math.cos(turn);
    f.box(px, pz, turn, 0.07, 0.07, 0, y + 0.1, C.bronze);
    return [px, y, pz];
  });
  for (const tri of [[0, 1, 2], [0, 2, 3]]) {
    for (const s of [1, -1]) f.add(tri.map((i) => corners[i]), [0, s, 0], s > 0 ? C.canvas : L.dim);
  }
}

// ---------------------------------------------------------------------------------------------------------------------

const _p = new THREE.Vector3();

/**
 * Instances that are drawn only within `range` metres of the camera, and from `from` metres on: whenever it has moved a
 * few metres, those in reach are packed to the front of the buffers. casts: the geometry of their shadows.
 */
class Nearby {
  constructor(name, geometry, { items }, range, { from = 0, material = marassiMaterial(), casts = null, receives = true } = {}) {
    this.items = items;
    this.range = range;
    this.from = from;
    this.last = new THREE.Vector3(Infinity, 0, 0);
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    if (items.some((i) => i.hex !== null)) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(items.length * 3).fill(1), 3);
    mesh.name = name;
    mesh.castShadow = !!casts;
    mesh.receiveShadow = receives;
    mesh.userData.ownVisibility = true; // (scene-culling.js)
    if (casts) mesh.userData.shadowStandIn = casts; // the shape that throws the shadows, everywhere at once (scene-culling.js)
    const c = new THREE.Color();
    this.colours = items.map((i) => (i.hex === null ? [1, 1, 1] : c.setHex(i.hex).toArray()));
    this.mesh = mesh;
    this.fill(items.map((_, i) => i)); // all of them, for the shader compiler and the shadows' first look
  }

  fill(chosen) {
    const { mesh, items, colours } = this;
    chosen.forEach((i, k) => {
      items[i].matrix.toArray(mesh.instanceMatrix.array, k * 16);
      mesh.instanceColor?.array.set(colours[i], k * 3);
    });
    mesh.count = chosen.length;
    mesh.visible = chosen.length > 0;
    if (!mesh.visible) return;
    const box = new THREE.Box3();
    for (const i of chosen) box.expandByPoint(_p.setFromMatrixPosition(items[i].matrix));
    mesh.boundingSphere = box.getBoundingSphere(mesh.boundingSphere || new THREE.Sphere());
    mesh.boundingSphere.radius += 4;
    for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
      if (!attribute) continue;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, chosen.length * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  hide() {
    this.mesh.visible = false;
    this.last.x = Infinity; // look again on the way back
  }

  update({ x, y, z }) {
    if (Math.hypot(x - this.last.x, y - this.last.y, z - this.last.z) < 10) return;
    this.last.set(x, y, z);
    const r2 = this.range ** 2, f2 = this.from ** 2, chosen = [];
    this.items.forEach((item, i) => {
      const d2 = (item.x - x) ** 2 + (item.y - y) ** 2 + (item.z - z) ** 2;
      if (d2 < r2 && d2 >= f2) chosen.push(i);
    });
    this.fill(chosen);
  }
}

let _poolOfLight = null; // (made once, like the others in marassi-materials.js)
/** { meshes: the sand and what stands still, near: [Nearby], colliders } */
function buildBeach() {
  const { sets, huts, lamps, rocks, glow, still, colliders } = furnish();
  const things = new THREE.Mesh(still.geometry(), marassiMaterial());
  things.name = 'MarassiPromenade';
  things.castShadow = things.receiveShadow = true;
  const pool = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), shade = piece(parasol), cabin = hut();
  const near = [
    new Nearby('MarassiLoungers', loungerSet(), sets, LOUNGERS, { casts: shade }),
    new Nearby('MarassiParasols', shade, sets, 1400, { from: LOUNGERS }), // all that shows from afar
    new Nearby('MarassiHuts', cabin, huts, 900, { casts: cabin }),
    new Nearby('MarassiLamps', bollard(), lamps, 260),
    new Nearby('MarassiBoulders', boulder(), rocks, 190),
    new Nearby('MarassiLight', pool, glow, 450, { material: _poolOfLight ??= createParkLampPoolMaterial(), receives: false })
  ];
  return { sand: sandMesh(), things, near, colliders };
}

export { buildBeach };
