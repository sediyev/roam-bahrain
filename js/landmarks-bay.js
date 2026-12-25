import * as THREE from 'three/webgpu';
import { look, edgesOf, boxRing, outlineCollider, inset } from './marassi-shapes.js';
import { polygonArea } from './polygon.js';
import { SURFACE, BayFaces, bayMaterial, frame } from './landmarks-bay-shapes.js';
import { buildMuseum, buildTheatre } from './landmarks-lagoon.js';

// Four landmarks of the waterfront, modelled by hand on their mapped places: here the Four Seasons Hotel and the United
// Tower at Bahrain Bay, in js/landmarks-lagoon.js the National Museum and the National Theatre. Their entries in the
// building data have the style `landmark` (tools/data/bahrain/building-looks.csv), like those of js/landmarks.js.
//
// Each has a mesh that is always drawn and one with what only shows from near; the theatre also has a woven roof painted
// on a plane for the distance. All share one material (js/landmarks-bay-shapes.js).
//
// What the two towers rest on: a photograph of the bay taken from the top of the Financial Harbour. Its camera was worked
// out from the quays on the map, and gives the hotel 197 m, give or take 5: that fits the 201.5 m of its architects (SOM)
// and rules out the 269.7 m of the map. The same photograph gives the United Tower's plan and half a turn between the
// ground and the roof, to within a pixel, as the lists of twisted towers have it.

const pairs = (list) => list.slice(1).map((b, i) => [list[i], b]);
const steps = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

// ---------------------------------------------------------------------------------------------------------------------
// FOUR SEASONS HOTEL BAHRAIN BAY
// ---------------------------------------------------------------------------------------------------------------------

// Two blank slabs clad in pale stone stand 32 m apart. Between them hang the 17 floors of rooms, with nothing under them
// but the lobby and nothing over them but the sky, up to the two floors of restaurants that join the slabs near the top.
// From the architects: the height, the number of floors, the void between. The storeys' levels are scaled from the parts
// on the map. Local frame: u across the slabs' faces towards the city, v from one slab to the other.
const HOTEL = {
  ...frame(617.9, -1458.7, 0.643),
  height: 201.5, slab: { v: 21.9, half: 5.65, depth: 21.45 }, inner: 16.25,
  lobby: 17, rooms: [37, 105], floors: 17, sky: [164, 174.5]
};

const H = {
  slab: look(0xd3bd9f, SURFACE.stone, 0.45, 1),
  roof: look(0xb9ae9b),
  glass: look(0x3c545e, SURFACE.glass, 0.34),
  sky: look(0x46606a, SURFACE.glass, 2.5),
  shop: look(0x3a4a4e, SURFACE.glass, 1.4),
  band: look(0xe4dfd2, 0, 0, 0.28),
  soffit: look(0xcdb692, 0, 0, 0.7),
  bronze: look(0x7a5532, SURFACE.gold, 0.5, 0.4),
  white: look(0xe8e3d8, 0, 0, 0.3),
  wall: look(0xdccfb8, SURFACE.stone, 0.4, 0.3),
  timber: look(0x8a6440, 0, 0, 0.25),
  deck: look(0xd3c4a8, SURFACE.stone, 0.4, 0.12),
  lawn: look(0x647a3c, SURFACE.green),
  pool: look(0x3fa3a8, SURFACE.water, 1),
  beacon: look(0xff2a18, SURFACE.lamp, 3),
  lamp: look(0xffd9a0, SURFACE.lamp, 1.6)
};

function buildHotel(colliders) {
  const { at, turn, slab, inner, height, rooms, floors, sky, lobby } = HOTEL;
  const body = new BayFaces(HOTEL), near = new BayFaces(HOTEL);
  const box = (f, u0, u1, v0, v1, y0, y1, surface, options) => {
    const { x, z } = at((u0 + u1) / 2, (v0 + v1) / 2);
    f.box(x, z, turn, (u1 - u0) / 2, (v1 - v0) / 2, y0, y1, surface, options);
  };
  const block = (u0, u1, v0, v1, y0, y1) =>
    colliders.push(outlineCollider(HOTEL.ring([u0, v0, u1, v0, u1, v1, u0, v1]), y0, y1));
  /** A pane of the glass between the slabs, on both sides of the building */
  const fronts = (u, y0, y1, surface, storeys) => {
    for (const s of [1, -1]) {
      body.wall(at(s * u, -s * inner), at(s * u, s * inner), y0, y1, surface, { at: [0, 20, 0, storeys] });
    }
  };

  // The slabs. At night lamps at their foot send cones of light up the stone, which run into each other higher up
  const cone = (t, y) => 0.03 + 0.4 * Math.exp(-y / 62) * (1 + 0.8 * Math.exp(-y / 34) * Math.cos(t * Math.PI * 2));
  for (const s of [1, -1]) {
    const middle = at(0, s * slab.v), ring = boxRing(middle.x, middle.z, turn, slab.depth, slab.half);
    for (const { a, dx, dz, length } of edgesOf(ring)) {
      const p = (t) => ({ x: a.x + dx * length * t, z: a.z + dz * length * t });
      const cones = Math.round(length / 10.7), parts = cones * 4;
      const levels = [0, 5, 12, 22, 36, 54, 78, 108, 140, 170, height];
      for (let i = 0; i < parts; i++) for (const [y0, y1] of pairs(levels)) {
        const t = [i / parts, (i + 1) / parts], from = body.tint.length;
        body.wall(p(t[0]), p(t[1]), y0, y1, H.slab, { at: [t[0] * length / 3.6, t[1] * length / 3.6, y0 / 2.4, y1 / 2.4] });
        [[0, y0], [1, y0], [1, y1], [0, y1]].forEach(([c, y], k) => {
          body.tint[from + k * 4 + 3] *= cone(t[c] * cones + 0.5, y);
        });
      }
    }
    const top = inset(ring, 0.5);
    body.strip(ring, top, height, H.band);
    for (const { a, b } of edgesOf(top)) body.wall(a, b, height - 1.2, height, H.band, { back: true });
    body.flat(top, height - 1.2, H.roof);
    colliders.push(outlineCollider(ring, 0, height));
    const { x, z } = at(-16, s * slab.v);
    body.box(x, z, turn, 0.35, 0.35, height, height + 0.9, H.beacon);
  }

  // The rooms: 17 floors behind glass, their edges and the walls between them standing out
  const deep = 17.2, storey = (rooms[1] - rooms[0]) / floors;
  fronts(deep, rooms[0], rooms[1], H.glass, floors);
  box(body, -deep - 0.7, deep + 0.7, -inner, inner, rooms[0] - 1.1, rooms[0], H.soffit, { bottom: true, top: null });
  box(body, -deep - 0.7, deep + 0.7, -inner, inner, rooms[1], rooms[1] + 1.4, H.band, { top: H.roof });
  block(-deep - 0.7, deep + 0.7, -inner, inner, rooms[0] - 1.1, rooms[1] + 1.4);
  for (const s of [1, -1]) {
    for (let i = 1; i < floors; i++) {
      const y = rooms[0] + i * storey, u = s * (deep + 0.35);
      box(near, u - 0.35, u + 0.35, -inner, inner, y - 0.25, y + 0.2, H.band, { bottom: true });
    }
    for (let i = 0; i <= 10; i++) {
      const v = (-1 + i / 5) * (inner - 0.12), u = s * (deep + 0.3);
      box(near, u - 0.3, u + 0.3, v - 0.12, v + 0.12, rooms[0], rooms[1], H.band, { top: null });
    }
  }

  // The restaurants that join the slabs: a deep glass box, wider than the rooms below, with a terrace on it
  const wide = 19.6;
  fronts(wide, sky[0], sky[1], H.sky, 2);
  box(body, -wide - 1, wide + 1, -inner, inner, sky[0] - 1.6, sky[0], H.soffit, { bottom: true, top: null });
  box(body, -wide - 1, wide + 1, -inner, inner, sky[1], sky[1] + 1.5, H.band, { top: H.deck });
  box(body, -7, 7, -9, 9, sky[1] + 1.5, sky[1] + 5, H.sky, { top: H.roof });
  block(-wide - 1, wide + 1, -inner, inner, sky[0] - 1.6, sky[1] + 1.5);
  block(-7, 7, -9, 9, sky[1] + 1.5, sky[1] + 5);
  for (const s of [1, -1]) {
    const middle = (sky[0] + sky[1]) / 2, u = s * (wide + 0.5);
    box(near, u - 0.5, u + 0.5, -inner, inner, middle - 0.35, middle + 0.35, H.band, { bottom: true });
    for (let i = 0; i <= 8; i++) {
      const v = (-1 + i / 4) * (inner - 0.15);
      box(near, u - 0.45, u + 0.45, v - 0.15, v + 0.15, sky[0], sky[1], H.band, { top: null });
    }
  }

  // The lobby at their foot. Its bronze gate reaches out over the drive, where the cars pull up
  fronts(15, 0, lobby, H.shop, 3);
  box(body, -15.6, 15.6, -inner, inner, lobby, lobby + 1.2, H.band, { top: H.lawn, bottom: true });
  block(-15.6, 15.6, -inner, inner, 0, lobby + 1.2);
  box(body, -28, -15, -10, 10, 11, 12.4, H.bronze, { bottom: true });
  block(-28, -15, -10, 10, 11, 12.4);
  for (const s of [1, -1]) {
    box(body, -22.5, -15, s * 10 - 0.6, s * 10 + 0.6, 0, 11, H.bronze, { top: null });
    block(-22.5, -15, s * 10 - 0.6, s * 10 + 0.6, 0, 11);
    for (let i = 0; i < 5; i++) {
      box(near, -26.5 + i * 2.6, -26.3 + i * 2.6, s * 5 - 2.6, s * 5 + 2.6, 10.86, 11, H.lamp, { bottom: true });
    }
    const u = 15.35; // piers along the glass
    for (let i = s > 0 ? 0 : 1; i <= 6; i++) for (const side of [1, -1]) {
      box(near, side * u - 0.35, side * u + 0.35, s * i * 2.7 - 0.2, s * i * 2.7 + 0.2, 0, lobby, H.bronze, { top: null });
    }
  }

  hotelGrounds(body, near, colliders);
  return { name: 'FourSeasons', centre: HOTEL, body, near, reach: 750 };
}

// The low buildings and the pools on the hotel's island. Their outlines are the map's but for the pools; their heights are
// judgement, after the photograph, in which nothing but the slabs rises above the palms.
const PODIUM = [ // outline, height
  [[554, -1414.5, 581.5, -1450, 606.5, -1431, 579, -1395.5], 9],
  [[612, -1499, 625.5, -1516.5, 615, -1525, 650.5, -1570.5, 661, -1562.5, 692.5, -1538, 643, -1475], 8.5],
  [[620, -1505.5, 655.5, -1551.5, 682.5, -1530.5, 646.5, -1485], 13],
  [[598.5, -1560, 627.5, -1597.5, 654.5, -1577, 625, -1539.5], 8],
  [[637, -1598, 644, -1606, 654, -1597, 646.5, -1589.5], 6.5], [[499.5, -1346, 503, -1354.5, 517.5, -1349.5, 514.5, -1341], 4.8]
];
const VILLAS = [
  [475.5, -1407.5, 496.5, -1435, 507.5, -1426.5, 486, -1399],
  [486.5, -1392.5, 511.5, -1424.5, 523.5, -1415, 498.5, -1383],
  [504, -1382, 539.5, -1427.5, 549.5, -1420, 514, -1374.5],
  [525, -1382, 550, -1414, 560, -1406, 535.5, -1374]
];
const CABANAS = [ // x, z, turn
  [519.3, -1358.3, 0.7], [525, -1364, 0.5], [554.5, -1368.2, 0.34], [557.5, -1373, 0.72], [561.8, -1376.7, 0.95],
  [566.3, -1379.2, 1.2], [571.5, -1380.2, 1.5], [577, -1380.7, 1.6]
];
const POOLS = [ // round: a radius; long: a turn, half the length and half the breadth
  { x: 578, z: -1361, r: 10.5 },
  { x: 606, z: -1406.5, turn: 0.927 + Math.PI, hu: 17, hv: 4.2 },
  { x: 607, z: -1367, turn: -0.35, hu: 9, hv: 5.5 }
];

function hotelGrounds(body, near, colliders) {
  const flatRing = (flat) => frame(0, 0, 0).ring(flat);
  for (const [flat, height] of PODIUM) {
    const ring = flatRing(flat), glass = inset(ring, 0.9), low = Math.min(4.6, height - 1.4);
    // Glass between stone piers under a deep stone band, planted on top
    body.walls(glass, [0, low], H.shop, 1.8, low);
    body.walls(ring, [low, height], H.wall, 2.4, 1.2);
    body.flat(ring, low, H.soffit, { below: true });
    const top = inset(ring, 0.6);
    body.strip(ring, top, height, H.band);
    for (const { a, b } of edgesOf(top)) body.wall(a, b, height - 0.8, height, H.band, { back: true });
    body.flat(top, height - 0.8, H.lawn);
    for (const { a, dx, dz, length, nx, nz } of edgesOf(ring)) {
      const n = Math.max(1, Math.round(length / 5.4));
      for (let i = 0; i <= n; i++) {
        const t = 0.5 + (length - 1) * i / n;
        near.box(a.x + dx * t - nx * 0.45, a.z + dz * t - nz * 0.45, Math.atan2(dz, dx), 0.5, 0.45, 0, low, H.wall, { top: null });
      }
    }
    colliders.push(outlineCollider(ring, 0, height));
  }
  for (const flat of VILLAS) {
    const ring = flatRing(flat), height = 9;
    body.walls(ring, [0, height - 0.4], H.white, 3, 3);
    // Glass between white walls on the long sides, timber screens under the pergola at the ends
    for (const { a, length, dx, dz, nx, nz } of edgesOf(ring)) {
      const p = (t, out) => ({ x: a.x + dx * t + nx * out, z: a.z + dz * t + nz * out });
      const n = Math.max(1, Math.round(length / 6.2)), bay = length / n;
      for (let i = 0; i < n; i++) {
        body.wall(p(i * bay + 0.8, 0.06), p((i + 1) * bay - 0.8, 0.06), 0.3, height - 1.7, H.shop, { at: [0, 3, 0, 2] });
      }
      if (length < 20) for (let i = 0; i <= 14; i++) {
        const q = p(0.4 + (length - 0.8) * i / 14, 1.5);
        near.box(q.x, q.z, Math.atan2(dz, dx), 0.12, 0.3, 3.4, height - 0.4, H.timber, { top: null });
      }
    }
    const eaves = inset(ring, -1.9);
    body.walls(eaves, [height - 0.4, height], H.white, 3, 3);
    body.flat(eaves, height - 0.4, H.soffit, { below: true });
    body.flat(eaves, height, H.white);
    colliders.push(outlineCollider(ring, 0, height));
  }
  // Cabanas: a roof on four posts, with a back wall
  for (const [x, z, turn] of CABANAS) {
    const f = frame(x, z, turn);
    body.box(x, z, turn, 2.1, 2.1, 2.8, 3.05, H.white, { bottom: true });
    const back = f.at(0, -1.8);
    body.box(back.x, back.z, turn, 1.9, 0.08, 0.2, 2.8, H.white, { top: null });
    for (const u of [-1.9, 1.9]) {
      const post = f.at(u, 1.9);
      near.box(post.x, post.z, turn, 0.09, 0.09, 0.2, 2.8, H.timber, { top: null });
    }
    const bed = f.at(0, -0.6);
    near.box(bed.x, bed.z, turn, 1.2, 0.9, 0.2, 0.7, H.white);
    colliders.push(outlineCollider(boxRing(back.x, back.z, turn, 1.9, 0.2), 0, 2.8),
      outlineCollider(boxRing(x, z, turn, 2.1, 2.1), 2.8, 3.05));
  }
  // Pools with a broad stone edge, level with the lawn (at 0.22) but for what keeps the planes apart
  for (const { x, z, r, turn = 0, hu, hv } of POOLS) {
    const round = (_, i) => ({ x: x + Math.cos(i / 28 * Math.PI * 2) * r, z: z + Math.sin(i / 28 * Math.PI * 2) * r });
    const water = r ? Array.from({ length: 28 }, round) : boxRing(x, z, turn, hu, hv);
    const rim = inset(water, -2.2);
    body.strip(rim, water, 0.27, H.deck);
    body.walls(rim, [0, 0.27], H.deck, 2, 1);
    body.flat(water, 0.24, H.pool);
    colliders.push(outlineCollider(inset(water, -0.3), 0, 0.9)); // nobody walks on the water, and no palm grows in it
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// UNITED TOWER
// ---------------------------------------------------------------------------------------------------------------------

// An octagon of four broad and four narrow sides, which turns half round from the ground to the roof, counter-clockwise
// on the way up: from the map, the lists of twisted towers and the photograph above. The bright lines along its corners and
// the blank box of the car park are in the photograph too; the car park's foot and the canopy are judgement. The narrow
// sides are `narrow` metres from the axis; `start` is the bearing of one at the ground, where the plan falls on the
// outline of the map.
const TOWER = {
  x: 142.9, z: -1416.2, height: 189.2, floors: 48, twist: Math.PI, start: 58.4 * Math.PI / 180,
  narrow: 24.6, half: 5.3, // half the breadth of a narrow side
  podium: 30
};
const BREADTH = [2 * TOWER.half, Math.SQRT2 * (TOWER.narrow - TOWER.half)]; // m, of a narrow side and of a broad one

const T = {
  glass: look(0x4d6a80, SURFACE.glass, 0.3),
  narrow: look(0x6d8391, SURFACE.glass, 0.18),
  trim: look(0xd9dee0, 0, 0, 0.85),
  fin: look(0x9fb0ba, 0, 0, 0.12),
  roof: look(0x8f979b),
  wall: look(0xd2cabb, SURFACE.stone, 0.25, 0.22),
  panel: look(0x33485c, SURFACE.glass, 0.12),
  base: look(0x3a4347, SURFACE.glass, 1.2),
  band: look(0xe2ddd2, 0, 0, 0.3),
  shutter: look(0x4a4f52)
};

/** Corner i of the plan at height y, [x, z], `out` metres farther from the axis than it is */
function towerCorner(i, y, out = 0) {
  const { x, z, narrow, half, start, twist, height } = TOWER;
  const a = start + twist * y / height + Math.floor(i / 2) * Math.PI / 2;
  const u = narrow, v = i % 2 ? half : -half, k = 1 + out / Math.hypot(u, v);
  return [x + (u * Math.cos(a) - v * Math.sin(a)) * k, z - (u * Math.sin(a) + v * Math.cos(a)) * k];
}

function buildUnitedTower(colliders) {
  const { height, floors, twist, podium } = TOWER, storey = height / floors;
  const body = new BayFaces(TOWER), near = new BayFaces(TOWER);
  const corner = towerCorner, mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const lean = twist / height; // the walls turn this much a metre, so away from their middle they lean

  for (let i = 0; i < 8; i++) {
    const broad = i % 2 === 1, parts = broad ? 4 : 2, surface = broad ? T.glass : T.narrow, panes = broad ? 16 : 6;
    for (let k = 0; k < floors; k++) {
      const y = [k * storey, (k + 1) * storey], a = y.map((h) => corner(i, h)), b = y.map((h) => corner((i + 1) % 8, h));
      // Outwards, and up or down with how far the wall leans at t along it
      const normal = (row, t) => {
        const dx = b[row][0] - a[row][0], dz = b[row][1] - a[row][1], l = Math.hypot(dx, dz);
        const n = [-dz / l, 0, dx / l], [mx, mz] = mix(a[row], b[row], 0.5);
        const s = n[0] * (mx - TOWER.x) + n[2] * (mz - TOWER.z) < 0 ? -1 : 1, d = (t - 0.5) * l * lean, w = Math.hypot(1, d);
        return [n[0] * s / w, d / w, n[2] * s / w];
      };
      for (let j = 0; j < parts; j++) {
        const t = [j / parts, (j + 1) / parts], order = [[0, 0], [0, 1], [1, 1], [1, 0]]; // row, end
        const points = order.map(([row, c]) => { const [x, z] = mix(a[row], b[row], t[c]); return [x, y[row], z]; });
        body.patch(points, order.map(([row, c]) => normal(row, t[c])), surface, order.map(([row, c]) => [t[c] * panes, k + row]));
      }
      // Near: the edge of each floor stands out as a fin
      if (k) {
        const o = [0.05, 0.42].map((d) => [corner(i, y[0], d), corner((i + 1) % 8, y[0], d)]), n = normal(0, 0.5);
        const q = (r, c, h) => [o[r][c][0], y[0] + h, o[r][c][1]];
        near.casting = false;
        near.add([q(1, 0, 0), q(1, 1, 0), q(1, 1, 0.3), q(1, 0, 0.3)], n, T.fin);
        near.add([q(0, 0, 0.3), q(0, 1, 0.3), q(1, 1, 0.3), q(1, 0, 0.3)], [0, 1, 0], T.fin);
        near.add([q(0, 0, 0), q(0, 1, 0), q(1, 1, 0), q(1, 0, 0)], [0, -1, 0], T.fin);
      }
      // The bright line that winds up along each corner
      const e = y.map((h, row) => {
        const c = corner(i, h, 0.5);
        const [l, r] = [mix(a[row], corner((i + 7) % 8, h), 0.55 / BREADTH[+!broad]), mix(a[row], b[row], 0.55 / BREADTH[+broad])]
          .map(([px, pz]) => {
            const dx = px - TOWER.x, dz = pz - TOWER.z, k = 1 + 0.45 / Math.hypot(dx, dz); // a little proud of the glass
            return [TOWER.x + dx * k, h, TOWER.z + dz * k];
          });
        return [l, [c[0], h, c[1]], r];
      });
      for (const c of [0, 1]) {
        const m = [(e[0][c][0] + e[0][c + 1][0]) / 2 - TOWER.x, 0, (e[0][c][2] + e[0][c + 1][2]) / 2 - TOWER.z];
        body.add([e[0][c], e[0][c + 1], e[1][c + 1], e[1][c]], m.map((v) => v / Math.hypot(...m)), T.trim);
      }
    }
  }
  // The roof lies behind a parapet
  const ringAt = (y, out = 0) => oriented(steps(0, 7, 7).map((i) => { const [x, z] = corner(i, y, out); return { x, z }; }));
  const rim = ringAt(height, 0.45), inner = ringAt(height, -0.8);
  body.strip(rim, inner, height, T.trim);
  for (const { a, b } of edgesOf(rim)) body.wall(a, b, height - 1.2, height, T.trim);
  for (const { a, b } of edgesOf(inner)) body.wall(a, b, height - 3, height, T.fin, { back: true });
  body.flat(inner, height - 3, T.roof);
  body.box(TOWER.x, TOWER.z, TOWER.start, 9, 9, height - 3, height - 0.4, T.roof);
  // Slabs of the turning plan, each round what its floors sweep
  for (const [y0, y1] of pairs(steps(0, height, 24))) colliders.push(outlineCollider(ringAt((y0 + y1) / 2, 0.6), y0, y1));

  // The car park round two of its sides, a blank box over a glazed foot, a dark glass panel in a pale frame on the south
  const ring = frame(0, 0, 0).ring([
    136.9, -1387.6, 142.9, -1416.2, 163.7, -1435.7, 159.5, -1458.4, 106, -1449.9, 110.2, -1421.4, 115.8, -1383
  ]);
  const hidden = ({ a, b }) => [a, b].some((p) => Math.hypot(p.x - TOWER.x, p.z - TOWER.z) < 1);
  for (const edge of edgesOf(ring)) {
    if (hidden(edge)) continue;
    const { a, b, length, dx, dz, nx, nz } = edge, south = nz > 0.8;
    const p = (t, out = 0) => ({ x: a.x + dx * t + nx * out, z: a.z + dz * t + nz * out });
    body.wall(p(0, -0.6), p(length, -0.6), 0, 4.8, T.base, { at: [0, Math.round(length / 1.6), 0, 1] });
    body.wall(a, b, 4.8, podium, T.wall, { at: [0, Math.round(length / 4), 1, Math.round(podium / 4)] });
    body.add([p(0, -0.6), p(length, -0.6), b, a].map((c) => [c.x, 4.8, c.z]), [0, -1, 0], T.band);
    body.wall(p(-0.3, 0.3), p(length + 0.3, 0.3), podium - 1.6, podium + 0.8, T.band);
    body.add([p(0, -0.5), p(length, -0.5), p(length + 0.3, 0.3), p(-0.3, 0.3)].map((c) => [c.x, podium + 0.8, c.z]), [0, 1, 0], T.band);
    body.wall(p(0, -0.5), p(length, -0.5), podium - 0.4, podium + 0.8, T.band, { back: true });
    if (south) body.wall(p(6, 0.12), p(length - 1.5, 0.12), 7, podium - 4, T.panel, { at: [0, 7, 0, 5] });
    else {
      const at = [0, Math.round(length / 2), 0, 1];
      body.wall(p(length * 0.12, 0.12), p(length * 0.88, 0.12), podium - 4.4, podium - 2.6, T.panel, { at });
    }
    for (let t = 1; t < length; t += 5.9) {
      const { x, z } = p(t, -0.35);
      near.box(x, z, Math.atan2(dz, dx), 0.45, 0.35, 0, 4.8, T.wall, { top: null });
    }
  }
  body.flat(ring, podium - 0.4, T.roof);
  colliders.push(outlineCollider(ring, 0, podium + 0.8));
  body.box(110.6, -1421.4, 1.45, 3.4, 0.12, 0, 4.2, T.shutter); // the way in for the cars

  // A white canopy round the doors on the side of the street
  const N = 14, arc = (r, y) => steps(0.1, 1.6, N).map((t) => [TOWER.x + Math.cos(t) * r, y, TOWER.z + Math.sin(t) * r]);
  const [lo, li, to, ti] = [arc(30.5, 4.6), arc(24, 4.6), arc(30.5, 5.3), arc(24, 5.3)];
  for (let i = 0; i < N; i++) {
    const t = 0.1 + 1.5 * (i + 0.5) / N;
    body.add([ti[i], ti[i + 1], to[i + 1], to[i]], [0, 1, 0], T.band);
    body.add([li[i], li[i + 1], lo[i + 1], lo[i]], [0, -1, 0], T.band);
    body.add([lo[i], lo[i + 1], to[i + 1], to[i]], [Math.cos(t), 0, Math.sin(t)], T.band);
    if (i % 3 === 1) body.post(TOWER.x + Math.cos(t) * 29.4, TOWER.z + Math.sin(t) * 29.4, 0.22, 0, 4.6, T.band);
  }
  for (let i = 0; i < N; i += 2) {
    const quad = [li[i], li[i + 2], lo[i + 2], lo[i]].map(([x, , z]) => ({ x, z }));
    colliders.push(outlineCollider(oriented(quad), 4.6, 5.3));
  }
  return { name: 'UnitedTower', centre: TOWER, body, near, reach: 620 };
}

/** An outline the way Faces wants it */
const oriented = (ring) => (polygonArea(ring) < 0 ? [...ring].reverse() : ring);

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Builds the four landmarks. `update(elapsed, camera)` picks the detail; the colliders have the shape of buildings.js:
 * outlines with a bottom and a top.
 */
function buildBayLandmarks(scene) {
  const group = new THREE.Group();
  group.name = 'LandmarksBay';
  const colliders = [], material = bayMaterial();
  const built = [buildHotel, buildUnitedTower, buildMuseum, buildTheatre].map((build) => build(colliders));
  const parts = built.map(({ name, centre, reach, ...faces }) => {
    const meshes = {};
    for (const kind of ['body', 'near', 'far']) {
      if (!faces[kind]) continue;
      const mesh = meshes[kind] = new THREE.Mesh(faces[kind].geometry(), material);
      mesh.name = name + { body: '', near: 'Near', far: 'Far' }[kind];
      mesh.position.set(centre.x, 0, centre.z);
      mesh.receiveShadow = true;
      if (kind !== 'body') mesh.userData.ownVisibility = true; // (scene-culling.js)
      group.add(mesh);
    }
    // The shadow is that of the body and the details, whichever of them shows
    const { body, near, far } = meshes, cast = new THREE.BufferGeometry();
    cast.setAttribute('position', new THREE.Float32BufferAttribute([...faces.body.cast, ...faces.near.cast], 3));
    body.castShadow = true;
    body.userData.shadowStandIn = cast;
    if (far) far.visible = false;
    return { near, far, x: centre.x, z: centre.z, reach };
  });
  scene.add(group);
  return {
    group,
    colliders,
    update(_elapsed, { position: eye }) {
      for (const { near, far, x, z, reach } of parts) {
        near.visible = Math.hypot(eye.x - x, eye.z - z) < reach;
        if (far) far.visible = !near.visible;
      }
    }
  };
}

export { buildBayLandmarks, HOTEL, TOWER };
