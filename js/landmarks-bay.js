import * as THREE from 'three/webgpu';
import { look, edgesOf, boxRing, outlineCollider, inset } from './marassi-shapes.js';
import { polygonArea } from './polygon.js';
import { SURFACE, BayFaces, bayMaterial, frame } from './landmarks-bay-shapes.js';
import { buildArcapita, arcapitaHeight } from './landmarks-arcapita.js';
import { buildMuseum, buildTheatre, courtFloor, courtTrees } from './landmarks-lagoon.js';

// Five landmarks of the waterfront, modelled by hand on their mapped places: here the Four Seasons Hotel and the United
// Tower at Bahrain Bay, in js/landmarks-arcapita.js the headquarters of Arcapita beside them, in js/landmarks-lagoon.js
// the National Museum and the National Theatre. Their entries in the building data have the style `landmark`
// (tools/data/bahrain/building-looks.csv), like those of js/landmarks.js.
//
// Each has a mesh that is always drawn and one with what only shows from near; the theatre also has a woven roof painted
// on a plane for the distance. All share one material (js/landmarks-bay-shapes.js).
//
// What the two towers rest on: the 201.5 m of the hotel's architects (SOM) and four photographs. Two are aerial views
// whose cameras were worked out from the map: one from the top of the Financial Harbour, which gives the hotel 197 m,
// give or take 5, and rules out the 269.7 m of the map, and the United Tower half a turn between the ground and the
// roof; one of 2023 from the north-east, for the hotel's gate, halls and planting. A view along the canal shows how
// high the rooms and the restaurants hang between the slabs, and that the slabs' narrow ends are of glass.

const pairs = (list) => list.slice(1).map((b, i) => [list[i], b]);
const steps = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

// ---------------------------------------------------------------------------------------------------------------------
// FOUR SEASONS HOTEL BAHRAIN BAY
// ---------------------------------------------------------------------------------------------------------------------

// Two slabs clad in pale stone stand 32 m apart, blank but for their narrow ends, which are of glass. Between them, set
// far back, hang the floors of rooms, with nothing under them but the lobby and nothing over them but the sky, up to
// the two floors of restaurants that join the slabs near the top. Every third floor a dark gap parts the glass. Local
// frame: u across the slabs' faces towards the city, v from one slab to the other.
const HOTEL = {
  ...frame(617.9, -1458.7, 0.643),
  height: 201.5, slab: { v: 21.9, half: 5.65, depth: 21.45 }, inner: 16.25,
  lobby: 17, deep: 13, rooms: [42, 123.4], floors: 21, sky: [170, 181.4],
  gate: { u: [-50.8, -21.45], v: [-2, 32], y: [11.7, 14.3] } // the canopy over the drive
};

const H = {
  slab: look(0xdac9b3, SURFACE.stone, 0.34, 1),
  roof: look(0xb9ae9b),
  end: look(0x2b3844, SURFACE.curtain, 0.05),
  rooms: look(0x2e3a45, SURFACE.curtain, 0.16),
  sky: look(0x2e3a45, SURFACE.curtain, 0.6),
  shop: look(0x3a4a4e, SURFACE.glass, 1.4),
  gap: look(0x14181a),
  band: look(0xe4dfd2, 0, 0, 0.28),
  soffit: look(0x9a8c78, 0, 0, 0.2),
  gate: look(0xd8c8ac, SURFACE.stone, 0.2, 0.45),
  white: look(0xddd3c0, 0, 0, 0.3),
  wall: look(0xdfd4bf, SURFACE.stone, 0.12, 0.3),
  tan: look(0xc9baa0),
  timber: look(0x8a6440, 0, 0, 0.25),
  deck: look(0xd3c4a8, SURFACE.stone, 0.4, 0.12),
  pool: look(0x3fa3a8, SURFACE.water, 1),
  beacon: look(0xff2a18, SURFACE.lamp, 3),
  lamp: look(0xffd9a0, SURFACE.lamp, 1.6)
};

function buildHotel(colliders) {
  const { at, turn, slab, inner, height, deep, rooms, floors, sky, lobby, gate } = HOTEL;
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

  // The slabs. At night lamps at their foot send cones of light up the stone, which run into each other higher up; more
  // of them line the sides that look at each other, all the way up
  const cone = (t, y) => 0.03 + 0.4 * Math.exp(-y / 62) * (1 + 0.8 * Math.exp(-y / 34) * Math.cos(t * Math.PI * 2));
  const levels = [0, 5, 12, 22, 36, 54, 78, 108, 140, 170, height], trim = 0.55, crown = 0.7;
  for (const s of [1, -1]) {
    const middle = at(0, s * slab.v), ring = boxRing(middle.x, middle.z, turn, slab.depth, slab.half);
    for (const { a, dx, dz, length, nx, nz } of edgesOf(ring)) {
      const p = (t, out = 0) => ({ x: a.x + dx * length * t + nx * out, z: a.z + dz * length * t + nz * out });
      const stone = (t0, t1, y0, y1, light) => {
        const from = body.corners;
        body.wall(p(t0), p(t1), y0, y1, H.slab, { at: [t0 * length / 3.6, t1 * length / 3.6, y0 / 2.4, y1 / 2.4] });
        [[t0, y0], [t1, y0], [t1, y1], [t0, y1]].forEach(([t, y], k) => { body.tint[(from + k) * 4 + 3] *= light(t, y); });
      };
      if (length < 2 * slab.half + 1) {
        // An end: glass from top to bottom, a little behind its stone edges
        const e = trim / length, back = -0.35, top = height - crown;
        for (const [t0, t1] of [[0, e], [1 - e, 1]]) for (const [y0, y1] of pairs(levels)) stone(t0, t1, y0, y1, () => 0.2);
        stone(e, 1 - e, top, height, () => 0.2);
        body.wall(p(e, back), p(1 - e, back), 0, top, H.end, { at: [0, 7, 0, 51] });
        body.wall(p(e, back), p(e), 0, top, H.slab);
        body.wall(p(1 - e), p(1 - e, back), 0, top, H.slab);
        continue;
      }
      const facing = (nx * (HOTEL.x - middle.x) + nz * (HOTEL.z - middle.z)) > 0;
      const cones = Math.round(length / 10.7), parts = facing ? 6 : cones * 4;
      for (let i = 0; i < parts; i++) for (const [y0, y1] of pairs(levels)) {
        stone(i / parts, (i + 1) / parts, y0, y1, facing
          ? (t, y) => 0.3 + 0.35 * Math.abs(t * 2 - 1) - 0.1 * y / height
          : (t, y) => cone(t * cones + 0.5, y));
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

  // The rooms, and above the gap the restaurants: boxes of dark glass, a dark line after every third floor
  const storey = (rooms[1] - rooms[0]) / floors;
  for (const [[y0, y1], surface, storeys] of [[rooms, H.rooms, floors], [sky, H.sky, 2]]) {
    fronts(deep, y0, y1, surface, storeys);
    box(body, -deep, deep, -inner, inner, y0 - 1.1, y0, H.soffit, { bottom: true, top: null });
    box(body, -deep, deep, -inner, inner, y1, y1 + 1.2, H.gap, { top: H.roof });
    block(-deep, deep, -inner, inner, y0 - 1.1, y1 + 1.2);
    for (const s of [1, -1]) {
      for (let i = 3; i < storeys; i += 3) {
        const y = y0 + i * storey, u = s * (deep + 0.05);
        box(body, u - 0.05, u + 0.05, -inner, inner, y - 0.3, y + 0.3, H.gap, { top: null });
      }
      // Near: a thin fin on every other joint of the glass
      for (let i = 1; i < 20; i += 2) {
        const v = (-1 + i / 10) * inner, u = s * (deep + 0.1);
        box(near, u - 0.12, u + 0.12, v - 0.035, v + 0.035, y0, y1, H.gap, { top: null });
      }
    }
  }
  box(body, -7, 7, -9, 9, sky[1] + 1.2, sky[1] + 4.6, H.sky, { top: H.roof });
  block(-7, 7, -9, 9, sky[1] + 1.2, sky[1] + 4.6);

  // The lobby at their foot, with piers along its glass
  fronts(15, 0, lobby, H.shop, 3);
  box(body, -15.6, 15.6, -inner, inner, lobby, lobby + 1.2, H.band, { top: H.roof, bottom: true });
  block(-15.6, 15.6, -inner, inner, 0, lobby + 1.2);
  for (const s of [1, -1]) for (let i = s > 0 ? 0 : 1; i <= 6; i++) for (const side of [1, -1]) {
    const u = side * 15.35, v = s * i * 2.7;
    box(near, u - 0.35, u + 0.35, v - 0.2, v + 0.2, 0, lobby, H.gate, { top: null });
  }
  // Before it the canopy under which the cars pull up: a deep stone frame on two posts, its ceiling of timber, with a
  // skylight
  {
    const { u: [u0, u1], v: [v0, v1], y: [y0, y1] } = gate, post = 1.9;
    box(body, u0, u1, v0, v1, y0, y1, H.gate, { top: H.tan });
    const from = body.corners;
    box(body, u0 + 0.8, u1, v0 + 0.8, v1 - 0.8, y0 - 0.02, y0, H.timber, { top: null, bottom: true });
    body.shade(from, [0.7]);
    box(body, u0 + 8, u1 - 6, v1 - 10, v1 - 6.5, y1, y1 + 0.03, H.gap);
    block(u0, u1, v0, v1, y0, y1);
    for (const v of [v0, v1 - post]) {
      box(body, u0, u0 + post, v, v + post, 0, y0, H.gate, { top: null });
      block(u0, u0 + post, v, v + post, 0, y0);
    }
    for (let i = 0; i < 5; i++) for (const v of [v0 + 8, v1 - 8]) {
      box(near, u0 + 4 + i * 5, u0 + 4.2 + i * 5, v - 5, v + 5, y0 - 0.06, y0 - 0.03, H.lamp, { bottom: true });
    }
  }

  hotelGrounds(body, near, colliders);
  return { name: 'FourSeasons', centre: HOTEL, body, near, reach: 750 };
}

// The low buildings and the pools on the hotel's island. Their outlines are the map's but for the pools; how high the
// halls are, their blank walls and the ribbon of windows in the lower one are in the aerial photograph.
const PODIUM = [ // outline, height, and the heights between which it has windows, if any
  [[554, -1414.5, 581.5, -1450, 606.5, -1431, 579, -1395.5], 9, [0.4, 4.4]],
  [[612, -1499, 625.5, -1516.5, 615, -1525, 650.5, -1570.5, 661, -1562.5, 692.5, -1538, 643, -1475], 8.5, [4.6, 7.4]],
  [[620, -1505.5, 655.5, -1551.5, 682.5, -1530.5, 646.5, -1485], 14],
  [[598.5, -1560, 627.5, -1597.5, 654.5, -1577, 625, -1539.5], 11],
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
  for (const [flat, height, windows] of PODIUM) {
    // Blank stone with a joint half way up; the windows lie deep in it, in the shade of their lintel
    const ring = flatRing(flat), glass = inset(ring, 0.7);
    if (windows) {
      const [y0, y1] = windows;
      body.walls(ring, [0, y0], H.wall, 2.4, 1.2);
      body.walls(ring, [y1, height], H.wall, 2.4, 1.2);
      const from = body.corners;
      body.walls(glass, [y0, y1], H.shop, 1.8, y1);
      body.shade(from, [1, 1, 0.4, 0.4]);
      body.strip(ring, glass, y0, H.wall);
      body.flat(ring, y1, H.soffit, { below: true });
      for (const { a, dx, dz, length, nx, nz } of edgesOf(ring)) {
        const n = Math.max(1, Math.round(length / 5.4));
        for (let i = 0; i <= n; i++) {
          const t = 0.5 + (length - 1) * i / n;
          const x = a.x + dx * t - nx * 0.45, z = a.z + dz * t - nz * 0.45;
          near.box(x, z, Math.atan2(dz, dx), 0.18, 0.4, y0, y1, H.wall, { top: null });
        }
      }
    } else {
      body.walls(ring, [0, height * 0.52], H.wall, 2.4, 1.2);
      body.walls(ring, [height * 0.52 + 0.12, height], H.wall, 2.4, 1.2);
      body.walls(inset(ring, 0.12), [height * 0.52, height * 0.52 + 0.12], H.gap);
    }
    const top = inset(ring, 0.6);
    body.strip(ring, top, height, H.band);
    for (const { a, b } of edgesOf(top)) body.wall(a, b, height - 0.8, height, H.band, { back: true });
    body.flat(top, height - 0.8, H.tan);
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

// The island's shore from the pier in the north-east round to the beach, as on the map, in stretches: between them the
// bridge comes ashore and piers begin
const SHORE = [
  [677.5, -1427, 688, -1441, 698.6, -1460.8, 705, -1480.7, 708.8, -1501.2, 711.2, -1530.3, 709, -1548.9, 703.3, -1566.7, 694.6,
    -1583.8, 683, -1598.1, 668, -1610.8, 652.9, -1619.5, 638.6, -1625.1, 626, -1628],
  [604, -1628.9, 583.4, -1625.7, 559.5, -1617.6, 537.1, -1606.1, 516.5, -1591.6, 499, -1575.5],
  [487, -1561, 480, -1551],
  [472.5, -1541, 462.3, -1527.3, 453.9, -1512.8, 448.2, -1497, 444.6, -1478.8, 443, -1458.5, 444.4, -1438.3, 448.9, -1418.5, 456.2,
    -1399.5, 461.1, -1390.5, 467, -1383]
];
/** Along each stretch of the shore, about every `step` metres: [x, z, inland (dx, dz)] */
const alongShore = (step) => SHORE.map((flat) => {
  const line = [];
  for (let i = 0; i < flat.length; i += 2) line.push({ x: flat[i], z: flat[i + 1] });
  const edges = edgesOf(line, false), total = edges.reduce((sum, e) => sum + e.length, 0);
  const n = Math.max(1, Math.round(total / step));
  return steps(0, total, n).map((s) => {
    let k = 0;
    while (k < edges.length - 1 && s > edges[k].length) s -= edges[k++].length;
    const { a, dx, dz, nx, nz } = edges[k];
    return [a.x + dx * s, a.z + dz * s, nx, nz];
  });
});

// Where the trees of the island's beds stand (x, z, ...): scattered over what the map leaves free between the drives,
// the halls, the pools and its own trees, close together towards the shore as in the aerial photograph
const GROVE = [
  450, -1465, 450, -1456, 451, -1471, 451, -1451, 452, -1477, 452, -1445, 453, -1483, 453, -1436, 456, -1493, 458,
  -1460, 459, -1506, 460, -1497, 461, -1437, 462, -1468, 463, -1511, 463, -1447, 463, -1404, 464, -1486, 465, -1520,
  466, -1414, 467, -1475, 468, -1398, 469, -1432, 470, -1525, 470, -1454, 471, -1441, 473, -1464, 474, -1530, 474,
  -1419, 474, -1385, 475, -1392, 477, -1502, 479, -1541, 481, -1480, 482, -1371, 483, -1520, 483, -1509, 483, -1384,
  484, -1536, 486, -1548, 488, -1454, 489, -1553, 489, -1528, 492, -1376, 492, -1366, 493, -1513, 494, -1476, 495,
  -1553, 495, -1495, 495, -1361, 496, -1558, 497, -1565, 500, -1462, 501, -1542, 502, -1531, 504, -1554, 507, -1569,
  507, -1521, 507, -1489, 508, -1501, 511, -1366, 513, -1454, 516, -1582, 516, -1512, 518, -1494, 519, -1430, 521,
  -1587, 523, -1475, 523, -1445, 525, -1563, 525, -1550, 528, -1486, 528, -1456, 532, -1569, 532, -1536, 534, -1577,
  534, -1500, 536, -1557, 538, -1439, 540, -1358, 543, -1548, 546, -1525, 546, -1473, 547, -1581, 547, -1513, 547,
  -1375, 548, -1487, 549, -1353, 551, -1586, 551, -1444, 552, -1544, 552, -1534, 552, -1382, 556, -1573, 556, -1497,
  557, -1354, 558, -1589, 561, -1563, 561, -1441, 562, -1531, 562, -1510, 563, -1454, 567, -1614, 567, -1595, 568,
  -1580, 569, -1557, 569, -1503, 569, -1392, 572, -1601, 572, -1524, 575, -1574, 577, -1595, 581, -1580, 581, -1530,
  582, -1519, 583, -1598, 583, -1570, 584, -1550, 585, -1620, 588, -1602, 588, -1375, 589, -1559, 590, -1592, 591,
  -1618, 593, -1598, 596, -1551, 596, -1539, 596, -1517, 597, -1621, 599, -1591, 599, -1382, 604, -1599, 605, -1622,
  607, -1536, 608, -1585, 614, -1607, 615, -1384, 621, -1380, 622, -1606, 622, -1386, 627, -1393, 630, -1408, 631,
  -1401, 632, -1388, 633, -1415, 634, -1422, 637, -1619, 639, -1431, 639, -1408, 639, -1397, 641, -1443, 645, -1427,
  645, -1403, 646, -1616, 648, -1433, 649, -1439, 649, -1419, 652, -1449, 652, -1406, 656, -1425, 656, -1419, 657,
  -1437, 659, -1461, 659, -1444, 662, -1588, 662, -1432, 663, -1449, 664, -1424, 665, -1574, 665, -1487, 665, -1418,
  667, -1584, 667, -1476, 668, -1456, 668, -1441, 668, -1430, 671, -1577, 673, -1585, 673, -1472, 674, -1444, 675,
  -1502, 676, -1478, 676, -1463, 677, -1432, 678, -1487, 679, -1454, 679, -1437, 681, -1468, 682, -1568, 682, -1492,
  682, -1462, 682, -1446, 683, -1481, 684, -1503, 685, -1584, 686, -1562, 686, -1451, 687, -1576, 687, -1509, 687,
  -1476, 687, -1469, 688, -1515, 689, -1457, 690, -1486, 691, -1493, 692, -1573, 692, -1520, 692, -1463, 693, -1554,
  694, -1567, 694, -1501, 694, -1469, 697, -1507, 697, -1481, 698, -1562, 698, -1486, 699, -1518, 700, -1553, 701,
  -1501, 702, -1513, 702, -1495, 704, -1542, 704, -1535, 704, -1528, 705, -1519
];

/** The island's planting, as sites for createTreeField() (js/trees.js): a tall hedge over the sea wall and dark round trees */
function hotelTrees() {
  const FICUS = 2, CLIPPED = 3, GHAF = 4, sites = [];
  const plant = (x, z, form) => {
    const own = Math.abs(Math.sin(x * 12.9 + z * 78.2));
    sites.push({ x, y: 0.22, z, tier: 1, scale: 0.92 + own * 0.36, yaw: own * 6, ...form(own) });
  };
  for (const line of alongShore(7)) for (const [x, z, ix, iz] of line.slice(0, -1)) {
    plant(x + ix * 2.2 - iz * 3.5, z + iz * 2.2 + ix * 3.5, (own) =>
      ({ species: CLIPPED, variant: 1, scale: 1.75 + own * 0.35, sx: 1.25, yaw: Math.atan2(-iz, ix) }));
  }
  for (let i = 0; i < GROVE.length; i += 2) {
    plant(GROVE[i], GROVE[i + 1], (own) => (own > 0.85 ? { species: GHAF } : { species: FICUS, sx: 1.25, sz: 1.25 }));
  }
  return sites;
}

// ---------------------------------------------------------------------------------------------------------------------
// UNITED TOWER
// ---------------------------------------------------------------------------------------------------------------------

// An octagon of four broad and four narrow sides, which turns half round from the ground to the roof, counter-clockwise
// on the way up: from the map, the lists of twisted towers and the photographs above. They show it as one smooth sheet of
// sky-blue glass: only the light on the sides tells its corners, and thin dark joints the floors. The blank box of the car
// park is in them too; its foot and the canopy are judgement. The narrow sides are `narrow` metres from the axis; `start`
// is the bearing of one at the ground, where the plan falls on the outline of the map.
const TOWER = {
  x: 142.9, z: -1416.2, height: 189.2, floors: 48, twist: Math.PI, start: 58.4 * Math.PI / 180,
  narrow: 24.6, half: 5.3, // half the breadth of a narrow side
  podium: 30
};

const T = {
  glass: look(0x4a80b4, SURFACE.curtain, 0.3),
  pale: look(0x83a8c4, SURFACE.curtain, 0.2), // the narrow sides, which take on more of the bright haze
  cap: look(0x9fb3c2),
  back: look(0x8c989f),
  roof: look(0x8f979b),
  wall: look(0xc9c7c1, SURFACE.stone, 0.12, 0.22),
  panel: look(0x33485c, SURFACE.glass, 0.12),
  base: look(0x3a4347, SURFACE.glass, 1.2),
  band: look(0xd9d6cf, 0, 0, 0.3),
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
    const broad = i % 2 === 1, parts = broad ? 4 : 2, panes = broad ? 18 : 7;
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
        body.patch(points, order.map(([row, c]) => normal(row, t[c])), broad ? T.glass : T.pale,
          order.map(([row, c]) => [t[c] * panes, k + row]));
      }
    }
  }
  // The roof lies behind a parapet
  const ringAt = (y, out = 0) => oriented(steps(0, 7, 7).map((i) => { const [x, z] = corner(i, y, out); return { x, z }; }));
  const rim = ringAt(height), inner = ringAt(height, -0.8);
  body.strip(rim, inner, height, T.cap);
  for (const { a, b } of edgesOf(inner)) body.wall(a, b, height - 3, height, T.back, { back: true });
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
 * Builds the landmarks, in slices (js/slices.js). `update(elapsed, camera)` picks the detail; the colliders have the shape of
 * buildings.js: outlines with a bottom and a top; for `trees` and `surfaces` see landmark-modules.js.
 */
function* buildBayLandmarks(scene) {
  const group = new THREE.Group();
  group.name = 'LandmarksBay';
  const colliders = [], material = bayMaterial(), parts = [];
  yield;
  for (const build of [buildHotel, buildUnitedTower, buildArcapita, buildMuseum, buildTheatre]) {
    const { name, centre, reach, ...faces } = build(colliders);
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
    parts.push({ near, far, x: centre.x, z: centre.z, reach });
    yield;
  }
  scene.add(group);
  return {
    group,
    colliders,
    trees: [...hotelTrees(), ...courtTrees()],
    bare: [courtFloor()],
    surfaces: [{ height: arcapitaHeight, reach: () => 0 }],
    update(_elapsed, { position: eye }) {
      for (const { near, far, x, z, reach } of parts) {
        near.visible = Math.hypot(eye.x - x, eye.z - z) < reach;
        if (far) far.visible = !near.visible;
      }
    }
  };
}

export { buildBayLandmarks, HOTEL, TOWER };
