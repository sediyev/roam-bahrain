import { look, edgesOf, boxRing, outlineCollider, inset } from './marassi-shapes.js';
import { SURFACE, BayFaces, frame } from './landmarks-bay-shapes.js';
import { prand } from './random.js';

// The two landmarks of culture by the lagoon at the eastern end of Manama, for js/landmarks-bay.js: the Bahrain National
// Museum and the Bahrain National Theatre.
//
// They rest on the outlines of the map and on two photographs, of the museum across the lagoon and of both from Muharraq,
// whose cameras were worked out from corners and towers on the map. What the photographs show was measured with them:
// heights to about half a metre, places to about one. The museum's northern end, its side towards the city and the court
// before its entrance come from photographs taken there, measured by eye. The map does not have the court's piers: their
// number and spacing are the photographs', their place is judged from what one sees through them. The theatre's side
// towards the city is judgement.

const D2R = Math.PI / 180;

// ---------------------------------------------------------------------------------------------------------------------
// BAHRAIN NATIONAL MUSEUM
// ---------------------------------------------------------------------------------------------------------------------

// A long low wing, and four square halls that stand at 45 degrees to it, three in a row towards the lagoon and one on the
// side of the city, south of the entrance. All are clad in travertine, without windows. The three halls are of one
// height: seen from Muharraq their edges make one line, though from close by the nearest looks much the tallest. Up to
// `cut` their corners are cut off; over that the walls flare out to the full square again.
// Local frame: u along the wing towards the south-south-east, v away from the lagoon.
const MUSEUM = { ...frame(2273.6, -775, 67.78 * D2R), wing: 7.6, foyer: 7, hall: 18.4, cut: 13.4, flare: 14.75, corner: 1.8 };
const HALLS = [ // u, v, turn, half a side
  { u: -34.9, v: -18.8, turn: -47.7, half: 14.75 }, { u: 0.7, v: -19.9, turn: -44.5, half: 14 },
  { u: 35.75, v: -20.1, turn: 47.3 - 90, half: 13.45 }, { u: 17.25, v: 31, turn: 46.1 - 90, half: 12.9 }
];
// Bays of grey steel in the recesses between the halls, with a stone pier beside each
const BAYS = [{ u: -13.7, v: -29.6, pier: [-21, -28.4] }, { u: 22.5, v: -29.6, pier: [15.2, -28.4] }];
// The court before the entrance: rows of stone piers on three sides, `bays` between them, that carry a pale canopy; behind
// them, `deep` metres out, steel posts with woven screens. It is open towards the south.
const COURT = { door: -44, u: -54.5, v: 47, bay: 4.2, bays: 5, deep: 3, pier: [0.36, 1.15, 5.7],
  paved: [-60, 19.9, -9, 72.5] };

const M = {
  stone: look(0xe2d3bf, SURFACE.stone, 0.8, 0.22),
  roof: look(0xbdb09c),
  glass: look(0x2b353a, SURFACE.glass, 2.5),
  steel: look(0x8d918d, 0, 0, 0.3),
  screen: look(0xc6c6be, SURFACE.weave, 0.8, 0.3),
  joint: look(0x7d6a57),
  canopy: look(0xd8d2c6, 0, 0, 0.5),
  brass: look(0xb99d7a, SURFACE.weave, 0.78, 0.35),
  post: look(0x8f8a80, 0, 0, 0.3),
  paving: look(0x8c8075, SURFACE.stone, 0.35, 0.1),
  line: look(0xd6cdbd, 0, 0, 0.1),
  pot: look(0x2438b8, 0, 0, 0.25),
  soil: look(0x5b4a3a),
  trunk: look(0x6d5b49),
  leaves: look(0x4a5a33, SURFACE.green),
  eave: look(0x2f3436)
};
const COURSE = [1.05, 0.63]; // m, the breadth and the height of a stone

/** A wall of stone over the line a .. b: from and to, metres along it at the height y0 and at y1 */
function stoneWall(f, a, b, from, to, y0, y1) {
  const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
  const corners = [[from[0], y0], [to[0], y0], [to[1], y1], [from[1], y1]];
  f.add(corners.map(([t, y]) => [a.x + dx * t, y, a.z + dz * t]), [dz, 0, -dx], M.stone,
    corners.map(([t, y]) => [t / COURSE[0], y / COURSE[1]]));
}

/** Upright walls of stone round an outline that end in a plain edge, with the roof out of sight behind it */
function stoneBlock(f, ring, y0, y1, deep = 1.2) {
  for (const { a, b, length } of edgesOf(ring)) stoneWall(f, a, b, [0, 0], [length, length], y0, y1);
  const back = inset(ring, 0.4);
  f.strip(ring, back, y1, M.stone);
  for (const { a, b } of edgesOf(back)) f.wall(a, b, y1 - deep, y1, M.roof, { back: true });
  f.flat(back, y1 - deep, M.roof);
}

function buildMuseum(colliders) {
  const body = new BayFaces(MUSEUM), near = new BayFaces(MUSEUM);
  const { at, turn, wing, foyer, hall, cut, flare, corner } = MUSEUM;
  body.beam = near.beam = (y) => 0.25 + 0.75 * Math.exp(-y / 7); // floodlit from the ground

  for (const { u, v, turn: own, half } of HALLS) {
    const { x, z } = at(u, v), ring = boxRing(x, z, turn + own * D2R, half, half), edges = edgesOf(ring);
    stoneBlock(body, ring, flare, hall);
    const foot = [];
    edges.forEach(({ a, b, dx, dz, length }, i) => {
      stoneWall(body, a, b, [corner, corner], [length - corner, length - corner], 0, cut);
      stoneWall(body, a, b, [corner, 0], [length - corner, length], cut, flare);
      // The cut corner at the end of this wall, and the facet by which the stone comes out over it
      const next = edges[(i + 1) % 4];
      const p = { x: b.x - dx * corner, z: b.z - dz * corner }, q = { x: b.x + next.dx * corner, z: b.z + next.dz * corner };
      const wide = corner * Math.SQRT2, nx = (dz + next.dz) / Math.SQRT2, nz = -(dx + next.dx) / Math.SQRT2;
      stoneWall(body, p, q, [0, 0], [wide, wide], 0, cut);
      const rise = flare - cut, out = corner / Math.SQRT2, n = Math.hypot(rise, out);
      body.add([[p.x, cut, p.z], [q.x, cut, q.z], [b.x, flare, b.z]], [nx * rise / n, -out / n, nz * rise / n], M.stone,
        [[0, 0], [wide / COURSE[0], 0], [wide / COURSE[0] / 2, 2.4]]);
      foot.push(p, q);
    });
    // Two joints run the whole height of each wall
    for (const { a, dx, dz, nx, nz, length } of edges) for (const t of [0.27, 0.73]) {
      const p = (d) => ({ x: a.x + dx * (length * t + d) + nx * 0.02, z: a.z + dz * (length * t + d) + nz * 0.02 });
      near.wall(p(-0.02), p(0.02), 0, hall - 1.2, M.joint);
    }
    colliders.push(outlineCollider(foot, 0, cut), outlineCollider(ring, cut, hall));
  }

  // The wing, and the foyer between it and the halls, both lower
  const long = MUSEUM.ring([-84, -2, 77.3, -2, 77.3, 19.7, -84, 19.7]);
  const middle = MUSEUM.ring([-48, -1, -48, -11.2, -47, -24.8, 20, -24.8, 47.2, -13, 47.2, -1]);
  stoneBlock(body, long, 0, wing, 0.8);
  stoneBlock(body, middle, 0, foyer, 0.8);
  colliders.push(outlineCollider(long, 0, wing), outlineCollider(middle, 0, foyer));
  // Doors and tall slits: [u, half the breadth, foot, head] on the side of the lagoon (those south of the halls by
  // judgement) and on that of the city, where the widest is the entrance
  const opening = (v, way) => ([u, half, y0, y1]) => {
    const ends = [at(u - half, v), at(u + half, v)];
    if (way > 0) ends.reverse();
    body.wall(...ends, y0, y1, M.glass, { at: [0, Math.max(1, Math.round(half)), 0, 1] });
  };
  [[-50.6, 0.9, 0.2, 4], [-68, 0.5, 0.3, 4.9], [-72.6, 0.5, 0.3, 4.9], [55, 1.5, 0.2, 4],
    [66, 1.5, 0.2, 4]].forEach(opening(-2.05, -1));
  [[COURT.door, 2.6, 0.2, 3.5], [-35, 0.55, 0.3, 5.1], [-20, 0.55, 0.3, 5.1],
    [-7.7, 0.55, 0.3, 5.1]].forEach(opening(19.75, 1));
  // The foyer's northern front: doors of glass beside the wing, at the hall a strip of glass under a dark slanting eave
  body.wall(at(-48.06, -1.2), at(-48.06, -7.5), 0.2, 4.1, M.glass, { at: [0, 4, 0, 1] });
  body.wall(at(-48.06, -10.2), at(-48.06, -11.2), 0, foyer, M.glass, { at: [0, 1, 0, 2] });
  const eave = (u, v, y) => { const p = at(u, v); return [p.x, y, p.z]; }, [cs, sn] = [Math.cos(turn), Math.sin(turn)];
  const [p, q, r] = [[-11.4, foyer - 0.1], [-2.6, foyer], [-11.4, foyer + 1.6]].map(([v, y]) => [eave(-48.3, v, y),
    eave(-46.5, v, y)]);
  body.add([p[0], q[0], r[0]], [-cs, 0, -sn], M.eave);
  body.add([q[0], q[1], r[1], r[0]], [-sn * 0.179, 0.984, cs * 0.179], M.eave);
  body.add([p[1], q[1], r[1]], [cs, 0, sn], M.eave);
  // The stone comes out in a point over the entrance
  const prow = MUSEUM.ring([-48.6, 19.7, -43.7, 24.9, -38.9, 19.7]);
  for (const { a, b, length } of edgesOf(prow)) stoneWall(body, a, b, [0, 0], [length, length], 3.7, wing);
  body.flat(prow, wing, M.roof);
  body.flat(prow, 3.7, M.canopy, { below: true });
  colliders.push(outlineCollider(prow, 3.7, wing));

  for (const { u, v, pier } of BAYS) {
    const box = (f, u0, u1, d0, d1, y0, y1, surface, options) => { // d: out from the plane of the bay
      const { x, z } = at((u0 + u1) / 2, v - (d0 + d1) / 2);
      f.box(x, z, turn, (u1 - u0) / 2, Math.abs(d1 - d0) / 2, y0, y1, surface, options);
    };
    // A box of dark glass; in front of it four posts and between them panels woven of aluminium, doors under them
    box(body, u - 3.8, u + 3.5, -4.6, -0.5, 0, 13.9, M.glass, { top: M.steel, at: 0.6 });
    for (let i = 0; i < 4; i++) box(body, u - 3.5 + i * 2.33 - 0.12, u - 3.5 + i * 2.33 + 0.12, -0.5, 0.25, 0, 12.9, M.steel);
    for (let i = 0; i < 3; i++) for (let k = 0; k < 4; k++) {
      const u0 = u - 3.5 + i * 2.33 + 0.16, y0 = 2.8 + k * 2.28;
      body.wall(at(u0, v), at(u0 + 2.01, v), y0 + 0.05, y0 + 2.2, M.screen, { at: [0, 12, 0, 13] });
      box(near, u0, u0 + 2.01, -0.1, 0.1, y0 - 0.06, y0 + 0.06, M.steel, { bottom: true });
    }
    box(near, u - 3.5, u + 3.5, -0.08, 0.08, 12.2, 12.36, M.steel, { bottom: true });
    const block = [[-3.8, -4.6], [3.5, -4.6], [3.5, 0.25], [-3.8, 0.25]].flatMap(([a, d]) => [u + a, v - d]);
    colliders.push(outlineCollider(MUSEUM.ring(block), 0, 13.9));
    const { x, z } = at(...pier), ring = boxRing(x, z, turn + 45 * D2R, 2.35, 2.35);
    stoneBlock(body, ring, 0, 14.8, 0.3);
    colliders.push(outlineCollider(ring, 0, 14.8));
  }
  buildCourt(near, colliders);
  return { name: 'NationalMuseum', centre: MUSEUM, body, near, reach: 520 };
}

/** The court before the museum's entrance */
function buildCourt(f, colliders) {
  const { at, turn } = MUSEUM, { u: U, v: V, bay, bays, deep, door, pier: [half, thick, high], paved } = COURT,
    side = bay * bays;
  const box = (u0, u1, v0, v1, y0, y1, surface, options) => {
    const { x, z } = at((u0 + u1) / 2, (v0 + v1) / 2);
    f.box(x, z, turn, Math.abs(u1 - u0) / 2, Math.abs(v1 - v0) / 2, y0, y1, surface, options);
  };
  const solid = (u0, u1, v0, v1, y0, y1) => {
    colliders.push(outlineCollider(MUSEUM.ring([u0, v0, u1, v0, u1, v1, u0, v1]), y0, y1));
  };
  // Each row by a point s metres along it and d metres out of the court: towards the museum, north and west
  const rows = [(s, d) => [U + s, V - d], (s, d) => [U - d, V + s], (s, d) => [U + s, V + side + d]];
  rows.forEach((place, row) => {
    const point = (s, d, y) => { const { x, z } = at(...place(s, d)); return [x, y, z]; };
    const block = (s0, s1, d0, d1, y0, y1, surface, options) => {
      const [[u0, v0], [u1, v1]] = [place(s0, d0), place(s1, d1)];
      box(u0, u1, v0, v1, y0, y1, surface, options);
    };
    const [o, a, b] = [point(0, 0, 0), point(1, 0, 0), point(0, 1, 0)];
    const along = [a[0] - o[0], 0, a[2] - o[2]], out = [b[0] - o[0], 0, b[2] - o[2]];
    for (let i = 0; i <= bays; i++) {
      const s = i * bay;
      if (row !== 1 || (i > 0 && i < bays)) { // (its corners belong to the other two)
        // A pier of stone, cut off aslant at the top on its outer side
        const outline = [[0, 0], [thick, 0], [thick, high - 1.3], [thick * 0.4, high], [0, high]];
        for (const e of [1, -1]) {
          f.add(outline.map(([d, y]) => point(s + e * half, d, y)), along.map((k) => k * e), M.stone,
            outline.map(([d, y]) => [d / COURSE[0], y / COURSE[1]]));
        }
        for (let k = 1; k < 5; k++) { // (all but its foot)
          const [d0, y0] = outline[k], [d1, y1] = outline[(k + 1) % 5], l = Math.hypot(d1 - d0, y1 - y0);
          const n = [(y1 - y0) / l, (d0 - d1) / l], wide = 2 * half / COURSE[0], ys = [y0, y1].map((y) => y / COURSE[1]);
          f.add([point(s - half, d0, y0), point(s + half, d0, y0), point(s + half, d1, y1), point(s - half, d1, y1)],
            [out[0] * n[0], n[1], out[2] * n[0]], M.stone, [[0, ys[0]], [wide, ys[0]], [wide, ys[1]], [0, ys[1]]]);
        }
        const [[u0, v0], [u1, v1]] = [place(s - half, 0), place(s + half, thick)];
        solid(u0, u1, v0, v1, 0, high);
      }
      // A post of steel on a foot of stone
      block(s - 0.3, s + 0.3, deep - 0.3, deep + 0.3, 0, 1.9, M.stone, { at: 0.95 });
      block(s - 0.1, s + 0.1, deep - 0.1, deep + 0.1, 1.9, 4.85, M.post, { top: null });
      const [[u0, v0], [u1, v1]] = [place(s - 0.3, deep - 0.3), place(s + 0.3, deep + 0.3)];
      solid(u0, u1, v0, v1, 0, 1.9);
      if (i === bays) break;
      // Between two posts three woven screens, seen from both sides, and over them three plates of the canopy
      for (let k = 0; k < 3; k++) {
        const w = (bay - 0.3) / 3, s0 = s + 0.15 + k * w + 0.05,
          ends = [s0, s0 + w - 0.1].map((t) => at(...place(t, deep)));
        for (const back of [false, true]) f.wall(...ends, 2, 4.4, M.brass, { at: [0, 7, 0, 14], back });
        block(s + k * bay / 3 + 0.05, s + (k + 1) * bay / 3 - 0.05, 0.5, deep + 0.35, 4.85, 5.15, M.canopy,
          { bottom: true });
      }
      for (const y of [1.93, 4.4]) block(s + 0.1, s + bay - 0.1, deep - 0.05, deep + 0.05, y, y + 0.08, M.post,
        { bottom: true });
    }
    const [[u0, v0], [u1, v1]] = [place(-0.1, 0.5), place(side + 0.1, deep + 0.35)];
    solid(u0, u1, v0, v1, 4.85, 5.2);
    const [[p0, q0], [p1, q1]] = [place(0, deep - 0.1), place(side, deep + 0.1)];
    solid(p0, p1, q0, q1, 1.95, 4.85);
  });

  // The canopy goes round the corners
  for (const [v0, v1] of [[V - deep - 0.35, V - 0.5], [V + side + 0.5, V + side + deep + 0.35]]) {
    box(U - deep - 0.35, U, v0, v1, 4.85, 5.15, M.canopy, { bottom: true });
    solid(U - deep - 0.35, U, v0, v1, 4.85, 5.2);
  }

  // Brown paving with pale bands: one from the entrance, and others across it and aslant from pier to pier
  f.casting = false;
  const [pu0, pv0, pu1, pv1] = paved;
  f.flat(MUSEUM.ring([pu0, pv0, pu1, pv0, pu1, pv1, pu0, pv1]), 0.24, M.paving, { turn });
  const band = (u0, v0, u1, v1, w = 0.16) => {
    const l = Math.hypot(u1 - u0, v1 - v0), [nu, nv] = [(v1 - v0) / l * w, (u0 - u1) / l * w];
    f.flat(MUSEUM.ring([u0 + nu, v0 + nv, u1 + nu, v1 + nv, u1 - nu, v1 - nv, u0 - nu, v0 - nv]), 0.255, M.line);
  };
  band(door, 25, door, pv1, 0.22);
  for (let v = V - 4 * bay; v < pv1; v += bay * 2) band(pu0, v, pu1, v);
  const aslant = V - 0.8 - pv0 - 0.4;
  for (let u = door - aslant; u + aslant < pu1; u += bay * 2) {
    if (u > pu0) band(u, pv0 + 0.4, u + aslant, V - 0.8);
    if (u > pu0) band(u + aslant, pv0 + 0.4, u, V - 0.8);
  }
  f.casting = true;

  // A low seat of eight stones, and a slab of stone that closes the court's open side in part
  const corners = Array.from({ length: 8 }, (_, i) => (i + 0.5) * Math.PI / 4);
  const seat = MUSEUM.ring(corners.flatMap((a) => [-37.5 + Math.cos(a) * 2, V + side / 2 + Math.sin(a) * 2]));
  f.prism(seat, 0, 0.72, M.stone);
  colliders.push(outlineCollider(seat, 0, 0.72));
  box(-31.2, -30.7, V + 12, V + 16.4, 0, 4.9, M.stone, { at: 0.95 });
  solid(-31.2, -30.7, V + 12, V + 16.4, 0, 4.9);

  // Blue pots with little trees, before the piers and along the way to the entrance. (The street trees of js/trees.js
  // keep away from everything solid, pots too, so these are drawn here.)
  const inside = [[-52.6, 4.2], [-52.8, 10.5], [-52.4, 16.6], [-48.4, 19], [-40, 19.2], [-35.8, 18.6], [-39.6, 2],
    [-48.6, 2.2]];
  const pots = [...inside.map(([u, v]) => [u, V + v]), [-27.5, 31], [-19, 33.5], [-54, 30.5]];
  pots.forEach(([u, v], i) => {
    const { x, z } = at(u, v), r = 0.5 + 0.12 * (i % 3), top = 1 + 0.12 * (i % 3), sides = 10;
    const turned = (j) => [Math.cos(j / sides * Math.PI * 2), Math.sin(j / sides * Math.PI * 2)];
    const ring = (k, y) => Array.from({ length: sides }, (_, j) => [x + turned(j)[0] * k, y, z + turned(j)[1] * k]);
    const [low, rim, soil] = [ring(r * 0.78, 0), ring(r, top), ring(r * 0.9, top - 0.05)];
    for (let j = 0; j < sides; j++) {
      const n = (j + 1) % sides, [a, b] = [j, n].map((k) => [turned(k)[0], 0, turned(k)[1]]);
      f.patch([low[j], low[n], rim[n], rim[j]], [a, b, b, a], M.pot);
      f.add([rim[j], rim[n], soil[n], soil[j]], [0, 1, 0], M.pot);
    }
    f.add(soil, [0, 1, 0], M.soil);
    colliders.push(outlineCollider(boxRing(x, z, turn, r * 0.85, r * 0.85), 0, top));
    // The crown: rings of points on a ball, each pushed in or out a little
    const high = 0.62 + 0.14 * prand(i, 1), wide = 0.72 + 0.22 * prand(i, 2), middle = top + 0.75 + high, rows = 6;
    f.post(x, z, 0.05, top - 0.1, middle, M.trunk, 5);
    const leaf = (j, k) => {
      const a = k / rows * Math.PI, [c, d] = turned(j % sides), bump = 0.74 + 0.5 * prand(j % sides, k, i);
      const n = [c * Math.sin(a), -Math.cos(a), d * Math.sin(a)], m = [wide, high, wide];
      return { n, p: n.map((v, e) => [x, middle, z][e] + v * m[e] * (k % rows ? bump : 1)) };
    };
    for (let k = 0; k < rows; k++) for (let j = 0; j < sides; j++) {
      const ring = [leaf(j, k), leaf(j + 1, k), leaf(j + 1, k + 1), leaf(j, k + 1)];
      const face = k === 0 ? ring.slice(1) : k === rows - 1 ? ring.slice(0, 3) : ring;
      f.patch(face.map(({ p }) => p), face.map(({ n }) => n), M.leaves, face.map(({ p }) => [p[0] + p[2], p[1]]));
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// BAHRAIN NATIONAL THEATRE
// ---------------------------------------------------------------------------------------------------------------------

// A thin roof of 129 m by 76 m on one row of slim columns near its edge. Under its southern end, towards the museum, the
// foyer: a box of glass 11 m high, far back from the edge. Under the northern one the stage and the workshops behind walls
// of ribbed stone with small windows and a band of glass on top. Through the roof rises the shell of the auditorium,
// curved like a hull: `profile` is its outline from the side, low towards the museum, highest near the other end, where it
// ends in a cut. Its plan is the map's, and the photograph has it in the same place to within a metre.
// The roof is woven of aluminium bands after the palm roofs of old, say the architects (Architecture-Studio), and the
// shell clad in gold-coloured steel, which looks bronze in the shade. No photograph shows the weave: its size is judgement.
// Local frame: u along the roof towards the museum, v away from the sea.
const THEATRE = {
  ...frame(2313.45, -952.275, 68.56 * D2R),
  roof: { u: 64.4, v: 37.9, y: 11.8, pitch: 3.22, band: 2.2, lift: 0.24, half: 0.4 }, glass: 11, stone: 9.8,
  columns: { u: [-60.9, 58.1], v: 32.4, bays: [22, 12] },
  profile: [[21.3, 13.2], [20.1, 16.1], [18.5, 18.5], [16.9, 20.1], [10.6, 21.6], [0.5, 23.1], [-6.6, 24.2], [-14, 24.8],
    [-21.5, 25.1], [-29.1, 25.1], [-36.9, 24.9], [-38.1, 21.4], [-39.2, 18.1], [-40.3, 13.1]],
  halfWidth: (u) => 15.6 - Math.max(0, u - 4.4) * 0.16
};
const FOYER = [4.2, -20.7, 43.6, -20.7, 43.6, 20.7, 4.2, 20.7], STAGE = [-57, -30.8, 4.2, -30.8, 4.2, 31.8, -57, 31.8];
const SHELL = [21.3, 12.9, 4.4, 15.6, -40.3, 15.6, -40.3, -15.6, 4.4, -15.6, 21.3, -12.9];

const G = {
  foyer: look(0x1a4552, SURFACE.foyer, 1),
  clerestory: look(0x24363d, SURFACE.foyer, 0.25),
  stone: look(0xc6bfb4, SURFACE.stone, 0.2, 0.22),
  window: look(0x20262a, SURFACE.glass, 0.7),
  dark: look(0x33312e),
  shell: look(0x5f4229, SURFACE.gold, 0.35, 0.3),
  hull: look(0x9a9ea3, 0, 0, 0.12), // the pale sheets on its back and its bow
  frame: look(0xc4c1b6, 0, 0, 0.22),
  band: look(0xd0bb8c, SURFACE.gold, 0.25, 0.1),
  under: look(0xcdb786, SURFACE.gold, 0.25, 0.4), // lit from the foyer
  woven: look(0xd0bb8c, SURFACE.weave, 0.7, 0.1),
  wovenUnder: look(0xcdb786, SURFACE.weave, 0.7, 0.38),
  column: look(0x969d9f, 0, 0, 0.36),
  floor: look(0xcfc5b2, SURFACE.stone, 0.25, 0.12)
};

const inPlan = (flat, u, v, margin = 0) => { // is (u, v) inside a plan, or within `margin` of it?
  let inside = false, near = false;
  for (let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2) {
    const [ax, az, bx, bz] = [flat[j], flat[j + 1], flat[i], flat[i + 1]], dx = bx - ax, dz = bz - az;
    if ((az > v) !== (bz > v) && u < ax + (v - az) * dx / dz) inside = !inside;
    const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - az) * dz) / (dx * dx + dz * dz)));
    near ||= Math.hypot(ax + dx * t - u, az + dz * t - v) < margin;
  }
  return inside || near;
};

function buildTheatre(colliders) {
  const body = new BayFaces(THEATRE), near = new BayFaces(THEATRE), far = new BayFaces(THEATRE);
  const { at, turn, roof, glass, stone } = THEATRE;
  const box = (f, u0, u1, v0, v1, y0, y1, surface, options) => {
    const { x, z } = at((u0 + u1) / 2, (v0 + v1) / 2);
    f.box(x, z, turn, (u1 - u0) / 2, (v1 - v0) / 2, y0, y1, surface, options);
  };

  const foyer = THEATRE.ring(FOYER), stage = THEATRE.ring(STAGE);
  for (const { a, b, length } of edgesOf(foyer)) {
    body.wall(a, b, 0, glass, G.foyer, { at: [0, Math.round(length / 1.9), 0, 1] });
  }
  for (const { a, b, length } of edgesOf(stage)) {
    body.wall(a, b, 0, stone, G.stone, { at: [0, Math.round(length / 2.4), 0, 28] });
    body.wall(a, b, stone, glass, G.clerestory, { at: [0, Math.round(length / 1.9), 0.42, 0.66], out: -0.25 });
  }
  body.strip(stage, inset(stage, 0.3), stone, G.stone);
  for (const ring of [foyer, stage]) {
    body.flat(ring, glass, G.dark);
    colliders.push(outlineCollider(ring, 0, glass + 0.2));
  }
  // The windows of the side towards the sea, where the photograph has them; the other side has the same, by judgement
  const upper = [-16, -21.4, -24.7, -26.9, -30.2, -32.3, -36.6, -41, -43.2, -49, -51.5];
  const windows = [...upper.map((u) => [u, 0.55, 6.25, 7.55]), // u, half the breadth, foot, head
    ...[-18.2, -21.4, -26.9, -30.2, -32.3, -36.6, -41].map((u) => [u, 0.55, 1.45, 2.75]),
    [-1.4, 3.2, 1.6, 2.9], [-9.5, 0.55, 0.2, 2.8], [-13.8, 0.55, 0.2, 2.8], [-16, 0.85, 0.2, 2.8]];
  for (const [u, half, y0, y1] of windows) for (const [v, s] of [[-30.84, 1], [31.84, -1]]) {
    body.wall(at(u - half * s, v), at(u + half * s, v), y0, y1, G.window, { at: [0, Math.max(1, Math.round(half)), 0, 1] });
  }
  box(body, -57.06, -57, -9, 9, 0.2, 5, G.dark, { top: null }); // the stage door, for lorries

  // The auditorium's shell
  const { profile, halfWidth } = THEATRE, base = roof.y, cos = Math.cos(turn), sin = Math.sin(turn);
  const outline = [[profile[0][0], base], ...profile, [profile.at(-1)[0], base]];
  const point = (u, v, y) => { const { x, z } = at(u, v); return [x, y, z]; };
  const runs = outline.slice(1).map(([u1, h1], i) => { // from one point of the outline to the next
    const [u0, h0] = outline[i], l = Math.hypot(u1 - u0, h1 - h0);
    return { u0, h0, u1, h1, nu: (h1 - h0) / l, ny: (u0 - u1) / l };
  });
  runs.forEach((run, i) => {
    const { u0, h0, u1, h1 } = run, w0 = halfWidth(u0), w1 = halfWidth(u1);
    // Back, bow and cut, across the whole width; round where the outline bends little
    const normal = (other) => {
      const round = other && run.nu * other.nu + run.ny * other.ny > 0.8 ? 1 : 0;
      const nu = run.nu + round * (other?.nu ?? 0), ny = run.ny + round * (other?.ny ?? 0), l = Math.hypot(nu, ny);
      return [nu / l * cos, ny / l, nu / l * sin];
    };
    const n0 = normal(runs[i - 1]), n1 = normal(runs[i + 1]);
    body.patch([point(u0, -w0, h0), point(u0, w0, h0), point(u1, w1, h1), point(u1, -w1, h1)], [n0, n0, n1, n1],
      u1 < -37 ? G.shell : G.hull, [[0, i], [12, i], [12, i + 1], [0, i + 1]]);
    if (u0 - u1 < 1e-6) return;
    for (const s of [1, -1]) { // the sides, in long level sheets
      const side = [[u0, w0, base], [u1, w1, base], [u1, w1, h1], [u0, w0, h0]];
      body.add(side.map(([u, w, y]) => point(u, s * w, y)), [-sin * s, 0, cos * s], G.shell,
        side.map(([, , y]) => [0.5, y / 0.5]));
    }
  });
  for (const v of [-16.2, 15.6]) box(body, -41, 22, v, v + 0.6, base, 13, G.frame); // its foot on the roof
  for (const [u0, u1, top] of [[-40.4, -36.5, 25], [-36.5, 1, 25.2], [1, 13, 23], [13, 19, 21], [19, 21.4, 16.5]]) {
    const w0 = halfWidth(u0), w1 = halfWidth(u1);
    colliders.push(outlineCollider(THEATRE.ring([u0, -w0, u1, -w1, u1, w1, u0, w0]), 0, top));
  }

  // The roof: a slim pale frame round bands that pass over and under each other
  const { u: U, v: V, y, pitch, band, lift, half } = roof;
  for (const s of [1, -1]) {
    box(body, -U, U, s * V - 0.4, s * V + 0.4, y - half, y + half, G.frame, { bottom: true });
    box(body, s * U - 0.4, s * U + 0.4, -V, V, y - half, y + half, G.frame, { bottom: true });
  }
  const free = (u, v) => !inPlan(SHELL, u, v), open = (u, v) => !inPlan(FOYER, u, v) && !inPlan(STAGE, u, v);
  const weave = (length, breadth, place, odd) => {
    const n = Math.round(length * 2 / pitch), m = Math.round(breadth * 2 / pitch), p = length * 2 / n, q = breadth * 2 / m;
    for (let j = 0; j < m; j++) {
      const v = -breadth + (j + 0.5) * q, height = (i) => ((i + j + odd) % 2 ? lift : -lift);
      // Level across each crossing, sloping between two; one point is half way down the slope at the roof's edge
      const line = [[-length, 0]];
      for (let i = 0; i < n; i++) {
        const c = -length + (i + 0.5) * p;
        line.push([c - p * 0.27, height(i)], [c + p * 0.27, height(i)]);
      }
      line.push([length, 0]);
      for (let i = 0; i + 1 < line.length; i++) {
        const [a, h0] = line[i], [b, h1] = line[i + 1], c = place((a + b) / 2, v);
        if (!free(...c)) continue;
        const corners = (d) => [[a, -1], [b, -1], [b, 1], [a, 1]].map(([t, side], k) => {
          const w = at(...place(t, v + side * band / 2));
          return [w.x, y + (k === 0 || k === 3 ? h0 : h1) + d, w.z];
        });
        const slope = (h1 - h0) / (b - a), [o, e] = [at(...place(0, 0)), at(...place(1, 0))], steep = Math.hypot(1, slope);
        const up = [(o.x - e.x) * slope / steep, 1 / steep, (o.z - e.z) * slope / steep];
        near.casting = false; // shadows are drawn with the faces that look away from the sun
        near.add(corners(0.03), up, G.band);
        if (!open(...c)) continue;
        near.casting = true;
        near.add(corners(-0.03), up.map((n) => -n), G.under);
      }
    }
  };
  weave(U, V, (t, v) => [t, v], 0);
  weave(V, U, (t, u) => [u, t], 1);
  // From afar: the same painted on a plane
  far.casting = false;
  for (const [h, below] of [[y + 0.2, false], [y - 0.2, true]]) {
    const corners = [[-U, -V], [U, -V], [U, V], [-U, V]].map(([u, v]) => { const p = at(u, v); return [p.x, h, p.z]; });
    const [n, m] = [Math.round(U * 2 / pitch), Math.round(V * 2 / pitch)];
    far.add(corners, [0, below ? -1 : 1, 0], below ? G.wovenUnder : G.woven, [[0, 0], [n, 0], [n, m], [0, m]]);
  }
  colliders.push(...roofColliders());

  // Slim round columns, one row all round, and on the roof over each an arm that holds its edge
  const { u: [c0, c1], v: cv, bays: [nu, nv] } = THEATRE.columns, places = [];
  for (let i = 0; i <= nu; i++) for (const s of [1, -1]) places.push([c0 + (c1 - c0) * i / nu, s * cv, 0, s]);
  for (let j = 1; j < nv; j++) for (const s of [1, -1]) places.push([s > 0 ? c1 : c0, -cv + 2 * cv * j / nv, s, 0]);
  for (const [u, v, du, dv] of places) {
    const p = at(u, v);
    body.post(p.x, p.z, 0.16, 0, y - half, G.column);
    colliders.push(outlineCollider(boxRing(p.x, p.z, turn, 0.16, 0.16), 0, y));
    const reach = du ? U - Math.abs(u) : V - cv, m = [u + du * reach / 2, v + dv * reach / 2];
    const [hu, hv] = du ? [reach / 2 + 0.3, 0.09] : [0.09, reach / 2 + 0.3];
    box(near, m[0] - hu, m[0] + hu, m[1] - hv, m[1] + hv, y + 0.3, y + half + 0.22, G.frame);
  }

  // Pale paving under the roof, just above the quay
  near.casting = false;
  near.beam = null;
  const paving = boxRing(THEATRE.x, THEATRE.z, turn, U - 1.6, V - 1.2);
  near.flat(paving, 0.24, G.floor, { turn });
  return { name: 'NationalTheatre', centre: THEATRE, body, near, far, reach: 480 };
}

/** The roof as a lid with a hole for the shell: four boxes round it, so that a helicopter can land on it */
function roofColliders() {
  const { roof: { u: U, v: V, y, half } } = THEATRE;
  return [[-U, -40.4, -V, V], [21.4, U, -V, V], [-40.4, 21.4, -V, -15.6], [-40.4, 21.4, 15.6, V]].map(([u0, u1, v0, v1]) =>
    outlineCollider(THEATRE.ring([u0, v0, u1, v0, u1, v1, u0, v1]), y - half, y + half));
}

export { buildMuseum, buildTheatre, MUSEUM, THEATRE, COURT };
