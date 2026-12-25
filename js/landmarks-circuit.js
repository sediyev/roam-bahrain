import * as THREE from 'three/webgpu';
import { KIND, Shapes, block, boxCollider, frame, frameOf, lineColliders, quad, showNear, tent,
  walk } from './south-materials.js';
import { look, outlineCollider } from './marassi-shapes.js';
import {
  CIRCUIT, FINISH_LINE, GRID, KERB, PAVED, PIT, START_LINE, circuitHeight, course, onCourse, pitAt, unpack
} from './south-map.js';

// Bahrain International Circuit at Sakhir: the Grand Prix track on its true course with kerbs, run-offs, walls and pit
// lane, the main grandstand, the pit building, the Sakhir Tower and the floodlight masts. Outlines and courses come
// from the map (js/south-map.js), the shapes of the tower and the grandstand from a photograph each.

const FAR = 5200; // m from the middle beyond which nothing is drawn
const GROUND = PAVED + 0.02; // where cars stand

const CREAM = 0xdccba4, CANVAS = 0xe9e2d0, WHITE = 0xe6e4de, CONCRETE = 0xb3aea4, STEEL = 0xc9cac8, DARK = 0x2a2c2e;
const plain = (hex, flood = 0.3, polish = 0) => look(hex, KIND.plain, polish, flood);
const LOOKS = {
  // (grey asphalt with the desert's dust on it, darker where it is newer)
  runoff: look(0x8f8a81, KIND.soil, 0.35, 0.42),
  sand: look(0xc9b48c, KIND.soil, 0.6, 0.3),
  gravel: look(0xc4b091, KIND.soil, 1.0, 0.42),
  grass: look(0x59603f, KIND.soil, 0.9, 0.24),
  letters: look(0xe2ddd2, KIND.soil, 0.25, 0.45),
  pit: look(0x6f6d69, KIND.soil, 0.3, 0.6),
  kerb: look(0xb8231c, KIND.checks, 0, 0.62),
  line: look(0xe4e1da, KIND.soil, 0.2, 0.62),
  chequer: look(0x17181a, KIND.checks, 0, 0.62),
  wall: plain(CONCRETE, 0.42),
  tyres: look(0xa92620, KIND.checks, 0, 0.42),
  post: plain(0x8f9292, 0.25, 0.4),
  stand: plain(CREAM, 0.34),
  deep: plain(0x8d816b, 0.12),
  canvas: plain(CANVAS, 0.4),
  below: plain(0xe3d9c2, 0.34, -0.42),
  white: plain(WHITE, 0.4, 0.2),
  steel: plain(STEEL, 0.4, 0.5),
  seats: look(0x2f3f73, KIND.seats, 0.05, 0.3),
  garage: look(0x24272a, KIND.glass, -1.3),
  glass: look(0x1f2a30, KIND.glass, 0.75),
  towerGlass: look(0x141a1e, KIND.glass, 0.5),
  louvre: look(WHITE, KIND.slats, 0.36, 0.5),
  red: plain(0xa3131c, 0.45),
  lamp: look(0xfff4e2, KIND.lamp, 7),
  start: look(0xd01512, KIND.lamp, 2.2),
  mast: plain(0xa9abaa, 0.25, 0.5)
};
const CLOTH = { above: LOOKS.canvas, under: LOOKS.below };

// The edge of a tent over a rectangle in a frame: its corners held high, the sides between them drawn in and hanging
function edgeOver(fr, [u, v], [hu, hv], corner, sag, pull = 0.1) {
  return (t) => {
    const a = t * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), k = 1 / Math.max(Math.abs(c), Math.abs(s)), du = c * k,
      dv = s * k;
    const out = Math.min(Math.abs(du), Math.abs(dv)) ** 1.6; // 1 in the corners, 0 in the middle of a side
    const shrink = 1 - pull * (1 - out);
    return fr.at(u + du * hu * shrink, v + dv * hv * shrink, corner - sag * (1 - out));
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The ground
// ---------------------------------------------------------------------------------------------------------------------
function layGround(f) {
  const { points, length, step, kerbs } = course(), n = points.length;
  const areas = (list, y, surface) => { for (const ring of list) f.ground(unpack(CIRCUIT, ring), y, surface); };
  f.casting = false;
  const outline = unpack(CIRCUIT, CIRCUIT.ring);
  // Every place has one surface only: two sheets a finger apart would flicker from the air. The map's pieces end at a
  // collar 12.5 m either side of the course; from there to the edges of the track the asphalt is fitted here.
  const edge = (side) => points.map((p) => ({ x: p.x + p.nx * p.half * side, z: p.z + p.nz * p.half * side }));
  const [outside, within] = CIRCUIT.collar.map((list) => unpack(CIRCUIT, list));
  f.ground(outside, PAVED, LOOKS.runoff, [edge(-1)]); // (it runs clockwise)
  f.ground(edge(1), PAVED, LOOKS.runoff, [within]);
  for (const [outer, ...holes] of CIRCUIT.rest) f.ground(unpack(CIRCUIT, outer), PAVED, LOOKS.runoff,
    holes.map((hole) => unpack(CIRCUIT, hole)));
  // (its edge down to the roads that end at it)
  outline.forEach((a, i) => f.wall(a, outline[(i + 1) % outline.length], -0.02, PAVED, LOOKS.wall));
  areas(CIRCUIT.sand, PAVED, LOOKS.sand);
  areas(CIRCUIT.traps, PAVED, LOOKS.gravel);
  areas(CIRCUIT.grass, PAVED, LOOKS.grass);
  areas(CIRCUIT.letters, PAVED + 0.04, LOOKS.letters);

  // The track, a strip whose coordinates are metres from its middle and along it
  const asphalt = (half) => look(0x5d5b58, KIND.track, half, 0.62);
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n], sb = i === n - 1 ? length : b.s, y = GROUND;
    const pt = (p, d) => [p.x + p.nx * d, y, p.z + p.nz * d];
    f.add([pt(a, -a.half), pt(b, -b.half), pt(b, b.half), pt(a, a.half)], [0, 1, 0], asphalt(a.half),
      [[-a.half, a.s], [-b.half, sb], [b.half, sb], [a.half, a.s]], [a.half, b.half, b.half, a.half]);
  }
  // Kerbs: blocks 2 m long, risen a little towards the track's side
  for (const { from, count, side } of kerbs) {
    const line = Array.from({ length: count + 1 }, (_, k) => {
      const p = points[(from + k) % n];
      return { x: p.x + p.nx * p.half * side, z: p.z + p.nz * p.half * side, nx: p.nx * side, nz: p.nz * side,
        s: k * step };
    });
    const section = [[-0.05, GROUND + 0.002], [0.45, GROUND + KERB.height], [KERB.width, PAVED + 0.02]];
    f.sweep(line, section, LOOKS.kerb, { along: 0.5, flip: false });
  }
  // The pit lane, beside the course
  const lane = pitLine(1);
  f.sweep(lane, [[-PIT.half, PAVED + 0.018], [PIT.half, PAVED + 0.018]], LOOKS.pit);
  f.sweep(lane, [[-PIT.half, PAVED + 0.026], [-PIT.half + 0.15, PAVED + 0.026]], LOOKS.line);
  // The apron between the pit lane and the garages, and the paddock behind the building
  f.casting = true;
}

/** The middle of the pit lane as a line in driving direction, every `every` samples */
function pitLine(every = 1, from = PIT.from, to = PIT.to) {
  const { points, step } = course(), n = points.length, out = [];
  for (let k = Math.ceil(from / step); k <= Math.floor(to / step); k += every) {
    const p = points[(k + n) % n], d = pitAt(p.s);
    if (d !== null) out.push({ x: p.x + p.nx * d, z: p.z + p.nz * d });
  }
  return walk(out);
}

// Lines on the track that are only worth drawing near by: start and finish, the grid, the pit boxes
function paintGround(f) {
  const { points, step } = course(), n = points.length, y = GROUND + 0.008;
  const at = (s) => {
    const k = Math.floor(s / step), t = s / step - k, a = points[(k + n) % n], b = points[(k + 1 + n) % n];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, nx: a.nx, nz: a.nz, half: a.half };
  };
  const strip = (s0, s1, d0, d1, surface, unit = 1) => {
    const a = at(s0), b = at(s1), pt = (p, d) => [p.x + p.nx * d, y, p.z + p.nz * d];
    f.add([pt(a, d0), pt(b, d0), pt(b, d1), pt(a, d1)], [0, 1, 0], surface, [[d0, s0], [d0, s1], [d1, s1],
      [d1, s0]].map(([u, v]) => [u / unit, v / unit]));
  };
  f.casting = false;
  const half = at(START_LINE).half;
  strip(START_LINE, START_LINE + 0.5, -half + 0.45, half - 0.45, LOOKS.line);
  strip(FINISH_LINE, FINISH_LINE + 1.6, -half + 0.45, half - 0.45, LOOKS.chequer, 0.8);
  for (let i = 0; i < GRID.slots; i++) {
    // A box open to the back: its front line and two short sides
    const s = START_LINE - 0.4 - i * GRID.gap, d = i % 2 ? GRID.aside : -GRID.aside;
    strip(s - 0.2, s, d - 1.35, d + 1.35, LOOKS.line);
    for (const e of [-1.35, 1.2]) strip(s - 1.6, s - 0.2, d + e, d + e + 0.15, LOOKS.line);
  }
  f.casting = true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Walls and fences
// ---------------------------------------------------------------------------------------------------------------------
function raiseWalls(f, near, colliders) {
  const { points } = course();
  for (const list of CIRCUIT.walls) {
    const line = walk(unpack(CIRCUIT, list));
    f.sweep(line, [[-0.18, PAVED], [-0.14, 1.25], [0.14, 1.25], [0.18, PAVED]], LOOKS.wall);
    colliders.push(...lineColliders(line, 0.2, 0, 1.3));
    // On the outside of the bends stacks of tyres stand before the wall, bound in red and white
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i], b = line[i + 1], mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, on = onCourse(mx, mz),
        length = b.s - a.s;
      if (!on || length < 3 || Math.abs(on.d) < 17) continue;
      const bend = [-12, -6, 0, 6].map((k) => points[(on.i + k + points.length) % points.length].bend).find((v) => Math.abs(v) > 1 / 120 && Math.sign(v) !== Math.sign(on.d));
      if (!bend) continue;
      const p = points[on.i], back = -Math.sign(on.d), ox = p.nx * back * 0.85, oz = p.nz * back * 0.85;
      const turn = Math.atan2(b.z - a.z, b.x - a.x);
      tyreWall(near, mx + ox, mz + oz, turn, length);
      colliders.push(boxCollider(mx + ox, mz + oz, turn, length / 2, 0.62, 0, 1.15));
    }
  }
  // Fences: posts and wires, 2.6 m high
  for (const list of CIRCUIT.fences) {
    const line = walk(unpack(CIRCUIT, list));
    wireFence(near, line, PAVED, 2.6, 8);
    colliders.push(...lineColliders(line, 0.12, 0, 2.6));
  }
  // The pit wall, with its fence
  const { points: all, step } = course(), n = all.length, wall = [];
  for (let k = Math.round(-236 / step); k <= Math.round(222 / step); k++) {
    const p = all[(k + n) % n], d = p.half + 0.7;
    wall.push({ x: p.x + p.nx * d, z: p.z + p.nz * d });
  }
  const line = walk(wall);
  f.sweep(line, [[-0.2, PAVED], [-0.2, 1.3], [0.2, 1.3], [0.2, PAVED]], LOOKS.white);
  wireFence(near, walk(wall.filter((_, i) => i % 3 === 0)), 1.3, 3.1, 9);
  colliders.push(...lineColliders(walk(wall.filter((_, i) => i % 4 === 0 || i === wall.length - 1)), 0.25, 0, 3));
}

function tyreWall(f, x, z, turn, length) {
  const cs = Math.cos(turn), sn = Math.sin(turn), h = length / 2, at = (u, v, y) => [x + u * cs - v * sn, y,
    z + u * sn + v * cs];
  const units = length / 2.4;
  for (const v of [-0.6, 0.6]) {
    f.add([at(-h, v, PAVED), at(h, v, PAVED), at(h, v, 1.15), at(-h, v, 1.15)], [-sn * Math.sign(v), 0,
      cs * Math.sign(v)], LOOKS.tyres,
      [[0, 0.5], [units, 0.5], [units, 0.5], [0, 0.5]]);
  }
  f.add([at(-h, -0.6, 1.15), at(h, -0.6, 1.15), at(h, 0.6, 1.15), at(-h, 0.6, 1.15)], [0, 1, 0], LOOKS.tyres, [[0, 0.5],
    [units, 0.5], [units, 0.5], [0, 0.5]]);
  for (const u of [-h, h]) f.add([at(u, -0.6, PAVED), at(u, 0.6, PAVED), at(u, 0.6, 1.15), at(u, -0.6, 1.15)],
    [cs * Math.sign(u), 0, sn * Math.sign(u)], LOOKS.tyres);
}

function wireFence(f, line, y0, y1, every) {
  const casting = f.casting;
  f.casting = false;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], length = b.s - a.s, posts = Math.max(1, Math.round(length / every));
    if (length < 0.4) continue;
    for (let k = 0; k < posts; k++) {
      const t = k / posts, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
      f.bar([x, y0, z], [x, y1, z], 0.04, LOOKS.post);
    }
    for (const t of [0.3, 0.65, 0.98]) {
      const y = y0 + (y1 - y0) * t;
      f.sheet([[a.x, y - 0.018, a.z], [b.x, y - 0.018, b.z], [b.x, y + 0.018, b.z], [a.x, y + 0.018, a.z]], [a.nx, 0,
        a.nz], LOOKS.post);
    }
  }
  f.casting = casting;
}

// ---------------------------------------------------------------------------------------------------------------------
// Stands
// ---------------------------------------------------------------------------------------------------------------------
// Rows of seats rising away from the track, each with its tread and the backs of its seats
function rows(f, fr, [u0, u1], v0, y0, count, deep, rise) {
  for (let i = 0; i < count; i++) {
    const v = v0 + i * deep, y = y0 + i * rise;
    quad(f, fr, [[u0, v, y], [u1, v, y], [u1, v + deep, y], [u0, v + deep, y]], [0, 0, 1], LOOKS.stand);
    quad(f, fr, [[u0, v + deep * 0.72, y], [u1, v + deep * 0.72, y], [u1, v + deep, y + 0.46], [u0, v + deep, y + 0.46]],
      [0, -0.9, 0.35], LOOKS.seats,
      [[u0 / 0.55, i], [u1 / 0.55, i], [u1 / 0.55, i + 1], [u0 / 0.55, i + 1]]);
  }
}

// The main grandstand: eight bays, each under a tent hung in a tower of its own after the old wind towers
function mainStand(f, near, colliders) {
  const ring = unpack(CIRCUIT, CIRCUIT.stands.main), fr = frameOf(ring, { x: -6500, z: 22370 }), { length: L,
    depth: D } = fr, bays = 8, bay = L / bays;
  const back = D - 1, LOW = 4.4, HIGH = 9.6, y0 = PAVED;
  block(f, fr, [0, L], [0.6, 1.4], [y0, 1.95], LOOKS.stand, 'fst');
  for (let b = 0; b < bays; b++) {
    const u0 = b * bay + 0.7, u1 = (b + 1) * bay - 0.7;
    rows(f, fr, [u0, u1], 1.4, 1.8, 16, 0.8, 0.325);
    rows(f, fr, [u0, u1], 14.3, 9.4, 12, 0.8, 0.375);
    // The boxes between the two tiers
    quad(f, fr, [[u0, 14.25, 7], [u1, 14.25, 7], [u1, 14.25, 9.4], [u0, 14.25, 9.4]], [0, -1, 0], LOOKS.glass, [[0, 0],
      [16, 0], [16, 1], [0, 1]]);
    // The wall between two bays: a stair
    for (const [v0, y1, count, deep, rise] of [[1.4, 1.8, 16, 0.8, 0.325], [14.3, 9.4, 12, 0.8, 0.375]]) {
      const v1 = v0 + count * deep, y2 = y1 + count * rise;
      quad(f, fr, [[u1, v0, y1], [u1 + 1.4, v0, y1], [u1 + 1.4, v1, y2], [u1, v1, y2]], [0, -rise, deep], LOOKS.stand);
    }
  }
  for (const u of [0, L]) { // the ends under the tiers
    const n = [u ? 1 : -1, 0, 0];
    quad(f, fr, [[u, 1.4, y0], [u, 24, y0], [u, 24, 7], [u, 14.3, 7]], n, LOOKS.stand);
    quad(f, fr, [[u, 1.4, y0], [u, 14.3, 7], [u, 14.3, 6.95], [u, 1.4, 1.9]], n, LOOKS.stand);
    quad(f, fr, [[u, 14.3, 7], [u, 24, 7], [u, 24, 14.8], [u, 14.3, 9.5]], n, LOOKS.stand);
  }
  // Behind: two decks on columns, pointed arches between them, rooms at the back of each deck
  block(f, fr, [0, L], [23.4, 24], [y0, 14.8], LOOKS.deep, 'b');
  for (let k = 0; k < 24; k++) {
    const u = (k + 0.5) * L / 24, w = L / 24;
    if (k % 3 !== 1) block(f, fr, [u - w * 0.36, u + w * 0.36], [23.9, 24.1], [HIGH + 0.3, HIGH + 3.4], LOOKS.glass, 'b',
      [1.6, 3.1]);
    block(f, fr, [u - w * 0.4, u + w * 0.4], [23.9, 24.1], [LOW + 0.3, LOW + 3.4], k % 3 ? LOOKS.stand : LOOKS.glass, 'b',
      [1.6, 3.1]);
  }
  for (const y of [LOW, HIGH]) {
    block(f, fr, [0, L], [24, back + 0.8], [y - 0.55, y], LOOKS.stand, 'bstu');
    for (const h of [0.45, 0.8, 1.1]) rail(near, fr, [0, L], back + 0.7, y + h);
  }
  block(f, fr, [0, L], [24, back + 0.2], [14.3, 14.9], LOOKS.stand, 'bstu');
  const columns = 48, gap = L / columns;
  for (let k = 0; k <= columns; k++) {
    const u = k * gap, w = k % 6 === 0 ? 0.62 : 0.32;
    block(f, fr, [Math.max(0, u - w), Math.min(L, u + w)], [back - 0.7, back + 0.2], [y0, 14.4], LOOKS.stand, 'fbs');
    if (k < columns && k % 6 !== 2 && k % 6 !== 3) arch(f, fr, u + gap / 2, gap / 2 - w * 0.5, back + 0.1, HIGH - 0.55,
      2.5);
  }
  // The roof
  for (let b = 0; b < bays; b++) {
    const u = (b + 0.5) * bay, v = D / 2 + 0.2;
    tent(f, fr.at(u, v, 22.8), edgeOver(fr, [u, v], [bay / 2 - 0.15, D / 2 + 4.6], 16.9, 1.5, 0.07), { ...CLOTH,
      ring: 1.1, rings: 7, sides: 24 });
    f.turned(...flat(fr.at(u, v, 0)), [[1.15, 22.7], [0.9, 23.6], [0.25, 24.6], [0, 25]], LOOKS.canvas, { sides: 12 });
    windTower(f, near, fr, u, v);
    // The struts that hold its corners out
    for (const s of [-1, 1]) for (const e of [-1, 1]) {
      f.tube([fr.at(u + s * 6, v + e * 9, 14.2), fr.at(u + s * (bay / 2 - 1), v + e * (D / 2 + 4.2), 16.6)], 0.16,
        LOOKS.white, 6);
    }
    colliders.push(tower(fr, u, v, 5, 15.5, 28.6));
  }
  colliders.push(outlineCollider(ring, 0, 15.2));
}
const flat = ([x, , z]) => [x, z];
const tower = (fr, u, v, half, y0, y1) => { const [x, , z] = fr.at(u, v, 0);
  return boxCollider(x, z, fr.turn, half, half, y0, y1); };

function rail(f, fr, [u0, u1], v, y, thick = 0.03) {
  const casting = f.casting;
  f.casting = false;
  f.bar(fr.at(u0, v, y), fr.at(u1, v, y), thick, LOOKS.steel);
  f.casting = casting;
}

// The spandrels of a pointed arch, `half` wide either way of u, hanging from y down by `drop` at its feet
function arch(f, fr, u, half, v, y, drop, thick = 0.3, surface = LOOKS.stand) {
  const steps = 5, h = (t) => y - 0.25 - (drop - 0.25) * (1 - Math.sqrt(1 - t ** 1.7)) ** 1.0;
  for (const s of [-1, 1]) for (let i = 0; i < steps; i++) {
    const a = i / steps, b = (i + 1) / steps, ya = h(a), yb = i === steps - 1 ? y - drop : h(b);
    for (const [dv, n] of [[0, -1], [thick, 1]]) {
      quad(f, fr, [[u + s * half * a, v + dv, ya], [u + s * half * b, v + dv, yb], [u + s * half * b, v + dv, y],
        [u + s * half * a, v + dv, y]], [0, n, 0], surface);
    }
    quad(f, fr, [[u + s * half * a, v, ya], [u + s * half * b, v, yb], [u + s * half * b, v + thick, yb],
      [u + s * half * a, v + thick, ya]], [-s * 0.6, 0, -0.8], surface);
  }
}

// Four round columns with cross beams, wires and a crown of arches
function windTower(f, near, fr, u, v) {
  const h = 4.3, top = 28.2;
  for (const s of [-1, 1]) for (const e of [-1, 1]) f.tube([fr.at(u + s * h, v + e * h, 11), fr.at(u + s * h, v + e * h,
    top + 0.7)], 0.36, LOOKS.white, 8);
  for (const y of [19.6, top - 0.25]) {
    for (const e of [-1, 1]) {
      f.bar(fr.at(u - h, v + e * h, y), fr.at(u + h, v + e * h, y), [0.22, 0.28], LOOKS.white);
      f.bar(fr.at(u + e * h, v - h, y), fr.at(u + e * h, v + h, y), [0.22, 0.28], LOOKS.white);
    }
  }
  const across = { ...fr, at: (p, q, y) => fr.at(q, p, y), dir: (p, q, y) => fr.dir(q, p, y) };
  for (const e of [-1, 1]) for (const s of [-0.5, 0.5]) {
    arch(f, fr, u + s * h, h / 2, v + e * h - 0.12, top - 0.4, 2, 0.24, LOOKS.white);
    arch(f, across, v + s * h, h / 2, u + e * h - 0.12, top - 0.4, 2, 0.24, LOOKS.white);
  }
  for (const y of [21.6, 23.2, 24.8]) {
    for (const e of [-1, 1]) {
      rail(near, fr, [u - h, u + h], v + e * h, y, 0.05);
      rail(near, across, [v - h, v + h], u + e * h, y, 0.05);
    }
  }
}

// An open stand of scaffolding: rows, a back and sides of louvred cladding
function openStand(f, near, key, towards, colliders) {
  const ring = unpack(CIRCUIT, CIRCUIT.stands[key]), fr = frameOf(ring, towards), { length: L, depth: D } = fr;
  const deep = 0.82, count = Math.floor((D - 2.2) / deep), rise = 0.42, low = 1.5, high = low + count * rise;
  const clad = look(0xd5d0c4, KIND.slats, 0.22, 0.3), parts = Math.max(1, Math.round(L / 28));
  for (let i = 0; i < parts; i++) rows(f, fr, [L * i / parts + 0.6, L * (i + 1) / parts - 0.6], 1.2, low, count, deep,
    rise);
  const slope = [[0, 1.2, low], [L, 1.2, low], [L, 1.2 + count * deep, high], [0, 1.2 + count * deep, high]];
  quad(f, fr, slope.map(([u, v, y]) => [u, v, y - 0.05]), [0, -rise, deep], LOOKS.stand);
  const v1 = 1.2 + count * deep;
  quad(f, fr, [[0, 1.1, PAVED], [L, 1.1, PAVED], [L, 1.1, low + 0.9], [0, 1.1, low + 0.9]], [0, -1, 0], clad, [[0, 0],
    [9, 0], [9, 7], [0, 7]]);
  quad(f, fr, [[0, v1, PAVED], [L, v1, PAVED], [L, v1, high + 1.1], [0, v1, high + 1.1]], [0, 1, 0], clad, [[0, 0],
    [9, 0], [9, 24], [0, 24]]);
  quad(f, fr, [[0, v1 - 0.05, high], [L, v1 - 0.05, high], [L, v1 - 0.05, high + 1.1], [0, v1 - 0.05, high + 1.1]], [0,
    -1, 0], clad, [[0, 0], [9, 0], [9, 3], [0, 3]]);
  for (const u of [0, L]) quad(f, fr, [[u, 1.1, PAVED], [u, v1, PAVED], [u, v1, high + 1.1], [u, 1.1, low + 0.9]],
    [u ? 1 : -1, 0, 0], clad, [[0, 0], [5, 0], [5, 24], [0, 6]]);
  colliders.push(outlineCollider(ring, 0, high + 1));
}

// ---------------------------------------------------------------------------------------------------------------------
// The pit building and the paddock
// ---------------------------------------------------------------------------------------------------------------------
function pitBuilding(f, near, colliders) {
  // Its long front over the pit lane, from the map
  const a = { x: -6486.9, z: 22515.9 }, b = { x: -6474.4, z: 22216.2 }, back = { x: -6449.7, z: 22208 };
  const fr = frame(a, b, [a, b, back]), L = fr.length, D = 25, bays = 36, w = L / bays, y0 = PAVED;
  // Garages: a dark, lit room behind each opening
  for (let i = 0; i < bays; i++) {
    const u0 = i * w, u1 = u0 + w;
    block(f, fr, [u0 - 0.35, u0 + 0.35], [0, 2.2], [y0, 4.7], LOOKS.white, 'fs');
    block(f, fr, [u0 + 0.35, u1 - 0.35], [2, 2.1], [y0, 4.1], i % 9 === 8 ? LOOKS.white : LOOKS.garage, 'f', [1.9, 3.9]);
  }
  block(f, fr, [L - 0.35, L + 0.35], [0, 2.2], [y0, 4.7], LOOKS.white, 'fbs');
  block(f, fr, [0, L], [0, 2.2], [4.1, 4.7], LOOKS.white, 'fu');
  // Two glazed floors behind balconies, the upper one set back
  block(f, fr, [-0.6, L + 0.6], [-1.3, D], [4.7, 5.35], LOOKS.white, 'fbstu');
  block(f, fr, [0, L], [1.3, D - 0.6], [5.35, 9], LOOKS.glass, 'fbs', [1.85, 3.65]);
  block(f, fr, [-0.6, L + 0.6], [-0.9, D], [9, 9.6], LOOKS.white, 'fbstu');
  block(f, fr, [4, L - 4], [5, D - 4], [9.6, 13], LOOKS.glass, 'fbs', [2.1, 3.4]);
  block(f, fr, [0, L], [2.1, D - 0.3], [y0, 4.7], LOOKS.stand, 'bs');
  for (const [y, v] of [[5.35, -1.2], [9.6, -0.8]]) for (const h of [0.4, 0.75, 1.1]) rail(near, fr, [-0.5, L + 0.5], v,
    y + h);
  // The roof: a thin plate held out over the pit lane by raking struts
  const slab = (v0, y1, v1, y2) => {
    quad(f, fr, [[-2, v0, y1], [L + 2, v0, y1], [L + 2, v1, y2], [-2, v1, y2]], [0, y1 - y2, v1 - v0], LOOKS.canvas);
    quad(f, fr, [[-2, v0, y1 - 0.35], [L + 2, v0, y1 - 0.35], [L + 2, v1, y2 - 0.35], [-2, v1, y2 - 0.35]], [0, y2 - y1,
      v0 - v1], LOOKS.below);
    quad(f, fr, [[-2, v0, y1 - 0.35], [L + 2, v0, y1 - 0.35], [L + 2, v0, y1], [-2, v0, y1]], [0, -1, 0], LOOKS.white);
    quad(f, fr, [[-2, v1, y2 - 0.35], [L + 2, v1, y2 - 0.35], [L + 2, v1, y2], [-2, v1, y2]], [0, 1, 0], LOOKS.white);
    for (const u of [-2, L + 2]) quad(f, fr, [[u, v0, y1 - 0.35], [u, v1, y2 - 0.35], [u, v1, y2], [u, v0, y1]],
      [u > 0 ? 1 : -1, 0, 0], LOOKS.white);
  };
  slab(-4.2, 15.6, D + 1, 13.5);
  for (let i = 0; i <= 18; i++) {
    const u = i * L / 18;
    f.tube([fr.at(u, 0.4, 9.6), fr.at(u, -3.2, 15.2)], 0.15, LOOKS.white, 6);
    f.tube([fr.at(u, 0.4, 9.6), fr.at(u, 5.6, 14.7)], 0.13, LOOKS.white, 6);
    f.tube([fr.at(u, D - 0.8, 9.6), fr.at(u, D - 0.8, 13.3)], 0.14, LOOKS.white, 6);
  }
  colliders.push(outlineCollider([a, b, ...[[L, D], [0, D]].map(([u, v]) => { const [x, , z] = fr.at(u, v, 0);
    return { x, z }; })], 0, 13.6));

  // Race control and the media centre at its southern end
  const c = { x: -6484.4, z: 22535 }, d = { x: -6483.7, z: 22563 }, e = { x: -6458, z: 22563 };
  for (const [p, q, r, deep, top, storeys] of [[c, d, e, 25, 21.6, 5], [{ x: -6484, z: 22563 },
    { x: -6485.1, z: 22589.8 }, e, 26, 12.4, 3]]) {
    const g = frame(p, q, [p, q, r]), h = (top - y0) / storeys;
    block(f, g, [0.4, g.length - 0.4], [0.6, deep - 0.4], [y0, top], LOOKS.glass, 'fbs', [1.9, h]);
    for (let s = 1; s <= storeys; s++) block(f, g, [-0.3, g.length + 0.3], [-0.5, deep + 0.3], [y0 + s * h - 0.5,
      y0 + s * h], LOOKS.white, s === storeys ? 'fbstu' : 'fbstu');
    for (const u of [0.3, g.length - 0.3]) block(f, g, [u - 0.5, u + 0.5], [0, deep], [y0, top], LOOKS.stand, 'fbs');
    colliders.push(outlineCollider([[0, 0], [g.length, 0], [g.length, deep], [0,
      deep]].map(([u, v]) => { const [x, , z] = g.at(u, v, 0); return { x, z }; }), 0, top));
  }

  // The teams' houses behind
  for (const list of CIRCUIT.hospitality) {
    const ring = unpack(CIRCUIT, list), g = frameOf(ring, { x: -6480, z: ring[0].z }), top = 7.6;
    block(f, g, [0.8, g.length - 0.8], [1, g.depth - 0.6], [y0, top], LOOKS.glass, 'fbs', [2, 3.68]);
    for (const y of [3.9, top]) block(f, g, [0, g.length], [0, g.depth], [y - 0.35, y + 0.1], LOOKS.white, 'fbstu');
    for (const u of [0.4, g.length - 0.4]) for (const v of [0.6, g.depth - 0.5]) block(f, g, [u - 0.4, u + 0.4], [v - 0.4,
      v + 0.4], [y0, top], LOOKS.white, 'fbs');
    colliders.push(outlineCollider(ring, 0, top + 0.1));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The Sakhir Tower: eight decks that grow towards the top, a crown of ten tents, two more over the entrance
// ---------------------------------------------------------------------------------------------------------------------
const VIP = { x: -6400.3, z: 21996.1, decks: 8, first: 6.4, storey: 4.25, r: [15.6, 19.6] };
function sakhirTower(f, near, colliders) {
  const { x, z, decks, first, storey } = VIP, y0 = PAVED, r = (i) => VIP.r[0] + (VIP.r[1] - VIP.r[0]) * i / (decks - 1),
    sides = 40;
  const glass = (i) => r(i) * 0.87, y = (i) => first + i * storey;
  f.turned(x, z, [[13.6, y0], [13.6, first]], LOOKS.towerGlass, { sides, panes: 60, at: (i) => i * 1.2 });
  f.turned(x, z, [[14.4, y0], [14.4, first]], LOOKS.stand, { sides: 22, from: 0.36, to: 0.9 });
  for (let i = 0; i < decks; i++) {
    // The louvred rim below each deck, the deck, and the glass that leans out to the next one
    f.turned(x, z, [[glass(i) - 0.2, y(i) - 1.0], [r(i) - 0.75, y(i) - 0.95], [r(i), y(i) - 0.12]], LOOKS.louvre, { sides,
      at: (k) => [0, 0, 5][k] });
    f.turned(x, z, [[r(i), y(i) - 0.12], [r(i), y(i)], [glass(i) - 0.6, y(i)]], LOOKS.white, { sides });
    if (i + 1 < decks) f.turned(x, z, [[glass(i), y(i)], [glass(i + 1) - 0.2, y(i + 1) - 0.95]], LOOKS.towerGlass,
      { sides, panes: 60, at: (k) => k + i * 3 });
    for (const h of [0.4, 0.75, 1.1]) ringRail(near, x, z, r(i) - 0.12, y(i) + h);
    near.casting = false;
    for (let k = 0; k < 28; k++) {
      const a = k / 28 * Math.PI * 2, px = x + Math.cos(a) * (r(i) - 0.12), pz = z + Math.sin(a) * (r(i) - 0.12);
      near.bar([px, y(i), pz], [px, y(i) + 1.1, pz], 0.03, LOOKS.steel);
    }
    near.casting = true;
  }
  const top = y(decks - 1);
  f.turned(x, z, [[8.6, top], [8.6, top + 3.6], [0, top + 3.6]], LOOKS.stand, { sides: 28 });
  const count = 10;
  for (let k = 0; k < count; k++) {
    const a0 = k / count * Math.PI * 2, wide = Math.PI / count, mid = 14.6, mx = x + Math.cos(a0) * mid,
      mz = z + Math.sin(a0) * mid;
    const edge = (t) => {
      const b = t * Math.PI * 2, c = Math.cos(b), s = Math.sin(b), m = 1 / Math.max(Math.abs(c), Math.abs(s)), du = c * m,
        dv = s * m;
      const out = Math.min(Math.abs(du), Math.abs(dv)) ** 1.5,
        radius = mid + du * (du > 0 ? 6.6 : 6.2) * (1 - 0.13 * (1 - out)),
        turn = a0 + dv * wide * (1 - 0.06 * (1 - out) * (Math.abs(dv) < 1 ? 1 : 0));
      return [x + Math.cos(turn) * radius, top + 3.5 - 0.55 * (1 - out) + (du > 0 ? 0.5 * du : 0),
        z + Math.sin(turn) * radius];
    };
    tent(f, [mx, top + 9, mz], edge, { ...CLOTH, ring: 0.16, rings: 7, sides: 16, hang: 2.5 });
    f.tube([[mx, top, mz], [mx, top + 8.8, mz], [mx, top + 12, mz]], [0.17, 0.14, 0.04], LOOKS.white, 6);
  }
  // The flag, five points of white on red
  const pole = top + 21;
  f.tube([[x, top + 3.6, z], [x, pole, z]], [0.22, 0.1], LOOKS.white, 8);
  flag(f, x, pole - 0.4, z, 8, 4.8);
  // The entrance
  for (const s of [-1, 1]) {
    const cx = x + s * 6.6, cz = z + 21.5;
    const edge = (t) => {
      const b = t * Math.PI * 2, c = Math.cos(b), e = Math.sin(b), m = 1 / Math.max(Math.abs(c), Math.abs(e)), du = c * m,
        dv = e * m, out = Math.min(Math.abs(du), Math.abs(dv)) ** 1.4;
      return [cx + du * 6.6 * (1 - (du * s > 0 ? 0.12 : 0) * (1 - out)), 5.9 - 0.5 * (1 - out),
        cz + dv * 7.4 * (1 - 0.12 * (1 - out))];
    };
    tent(f, [cx, 15.2, cz], edge, { ...CLOTH, ring: 0.2, rings: 7, sides: 20, hang: 2.2 });
    for (const e of [-1, 1]) f.tube([[cx + s * 6.4, y0, cz + e * 8.6], [cx + s * 6.4, 5.9, cz + e * 7.2]], 0.13,
      LOOKS.white, 6);
    f.tube([[cx, y0, cz], [cx, 15.4, cz]], 0.14, LOOKS.white, 6);
  }
  const outline = (radius) => Array.from({ length: 16 }, (_, k) => ({ x: x + Math.cos(k / 8 * Math.PI) * radius,
    z: z + Math.sin(k / 8 * Math.PI) * radius }));
  colliders.push(outlineCollider(outline(14.5), 0, first), outlineCollider(outline(18), first - 1, top + 6.5));
}

function ringRail(f, x, z, radius, y) {
  const casting = f.casting;
  f.casting = false;
  f.turned(x, z, [[radius, y - 0.03], [radius, y + 0.03]], LOOKS.steel, { sides: 28 });
  f.turned(x, z, [[radius, y + 0.03], [radius, y - 0.03]], LOOKS.steel, { sides: 28 });
  f.casting = casting;
}

function flag(f, x, top, z, width, height) {
  const at = (u, v) => [x + u * width, top - (1 - v) * height - u * u * 0.5,
    z + Math.sin(u * 7.5) * 0.28 * u * width * 0.4];
  const patch = (corners, surface) => f.sheet(corners.map(([u, v]) => at(u, v)), [0, 0, 1], surface);
  const hoist = 0.3, point = 0.42, cuts = [point, 0.56, 0.7, 0.85, 1];
  patch([[0, 0], [hoist, 0], [hoist, 1], [0, 1]], LOOKS.white);
  for (let k = 0; k < 5; k++) {
    const v0 = k / 5, v1 = (k + 1) / 5, vm = (v0 + v1) / 2;
    patch([[hoist, v0], [point, vm], [hoist, v1]], LOOKS.white);
    patch([[hoist, v0], [point, v0], [point, vm]], LOOKS.red);
    patch([[point, vm], [point, v1], [hoist, v1]], LOOKS.red);
    for (let c = 1; c < cuts.length; c++) patch([[cuts[c - 1], v0], [cuts[c], v0], [cuts[c], v1], [cuts[c - 1], v1]],
      LOOKS.red);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Masts, the start gantry
// ---------------------------------------------------------------------------------------------------------------------
function masts(f, colliders) {
  const HEIGHT = 30;
  f.casting = false;
  for (const { x, z } of unpack(CIRCUIT, CIRCUIT.masts)) {
    const on = onCourse(x, z), { points } = course();
    // It looks at the nearest stretch of the track, or else at the paddock
    const to = on ? points[on.i] : { x: -6430, z: 22400 }, l = Math.hypot(to.x - x, to.z - z) || 1, dx = (to.x - x) / l,
      dz = (to.z - z) / l;
    f.tube([[x, 0, z], [x, HEIGHT, z]], [0.3, 0.15], LOOKS.mast, 5);
    const at = (u, v, y) => [x + dz * u + dx * v, y, z - dx * u + dz * v];
    for (let row = 0; row < 2; row++) {
      const y = HEIGHT - 0.4 - row * 1.25;
      f.bar(at(-2.2, 0.1, y), at(2.2, 0.1, y), 0.07, LOOKS.mast);
      for (let k = 0; k < 4; k++) {
        const u = -1.8 + k * 1.2;
        f.add([at(u - 0.45, 0.55, y - 0.5), at(u + 0.45, 0.55, y - 0.5), at(u + 0.45, 0.2, y + 0.35), at(u - 0.45, 0.2,
          y + 0.35)], [dx, -0.5, dz], LOOKS.lamp);
        f.add([at(u - 0.45, 0.55, y - 0.5), at(u + 0.45, 0.55, y - 0.5), at(u + 0.45, 0.2, y + 0.35), at(u - 0.45, 0.2,
          y + 0.35)], [-dx, 0.5, -dz], LOOKS.mast);
      }
    }
    colliders.push(boxCollider(x, z, 0, 0.35, 0.35, 0, HEIGHT));
  }
  f.casting = true;
}

function startGantry(f, colliders) {
  const { points, step } = course(), p = points[Math.round((START_LINE + 14) / step)], d0 = -p.half - 3.2,
    d1 = p.half + 0.7;
  const at = (d, y, s = 0) => [p.x + p.nx * d + p.nz * s, y, p.z + p.nz * d - p.nx * s];
  for (const d of [d0, d1]) {
    f.bar(at(d, d === d1 ? 1.3 : PAVED), at(d, 7.6), 0.22, LOOKS.white);
    if (d === d0) colliders.push(boxCollider(at(d, 0)[0], at(d, 0)[2], 0, 0.4, 0.4, 0, 8));
  }
  for (const y of [6.4, 7.6]) for (const s of [-0.4, 0.4]) f.bar(at(d0, y, s), at(d1, y, s), 0.08, LOOKS.white);
  for (let k = 0; k < 12; k++) {
    const a = d0 + (d1 - d0) * k / 12, b = d0 + (d1 - d0) * (k + 1) / 12;
    f.bar(at(a, k % 2 ? 7.6 : 6.4, -0.4), at(b, k % 2 ? 6.4 : 7.6, -0.4), 0.05, LOOKS.white);
  }
  // Five pairs of lights over the grid, dark by day
  const dark = plain(DARK, 0.2);
  for (let k = 0; k < 5; k++) {
    const d = -2.4 + k * 1.2;
    f.add([at(d - 0.42, 5.1, -0.5), at(d + 0.42, 5.1, -0.5), at(d + 0.42, 6.4, -0.5), at(d - 0.42, 6.4, -0.5)], [-p.nz, 0,
      p.nx], dark);
    f.add([at(d - 0.42, 5.1, -0.3), at(d + 0.42, 5.1, -0.3), at(d + 0.42, 6.4, -0.3), at(d - 0.42, 6.4, -0.3)], [p.nz, 0,
      -p.nx], dark);
    for (const y of [5.45, 6.05]) {
      const ring = Array.from({ length: 8 }, (_, j) => at(d + Math.cos(j / 4 * Math.PI) * 0.2,
        y + Math.sin(j / 4 * Math.PI) * 0.2, -0.52));
      f.add(ring, [-p.nz, 0, p.nx], LOOKS.start);
    }
  }
}

/** Builds the circuit; the colliders have the shape of js/buildings.js, outlines with a bottom and a top */
function buildCircuit(scene) {
  const { x, z } = CIRCUIT, group = new THREE.Group(), colliders = [];
  group.name = 'Circuit';
  group.position.set(x, 0, z);
  const [ground, paint, walls, near, stands, rail, houses, lights] = Array.from({ length: 8 }, () => new Shapes(x, z));
  layGround(ground);
  paintGround(paint);
  raiseWalls(walls, near, colliders);
  mainStand(stands, rail, colliders);
  const T1 = { x: -6488, z: 21940 };
  openStand(stands, near, 'turn1', T1, colliders);
  openStand(stands, near, 'east', { x: -6310, z: 22320 }, colliders);
  for (const [key, to] of [['u1', { x: -6350, z: 21870 }], ['u2', { x: -6267, z: 21870 }], ['u3', { x: -6180, z: 21880 }],
    ['v1', { x: -6330, z: 22940 }], ['v2', { x: -6470, z: 23010 }]]) {
    openStand(stands, near, key, to, colliders);
  }
  pitBuilding(houses, rail, colliders);
  sakhirTower(houses, rail, colliders);
  masts(lights, colliders);
  startGantry(lights, colliders);
  const parts = {
    ground: ground.mesh('CircuitGround', { shadow: false }), walls: walls.mesh('CircuitWalls'),
      stands: stands.mesh('CircuitStands'),
    houses: houses.mesh('CircuitHouses'), lights: lights.mesh('CircuitLights'),
    paint: paint.mesh('CircuitPaint', { shadow: false }), near: near.mesh('CircuitFences'),
      rail: rail.mesh('CircuitRailings')
  };
  group.add(...Object.values(parts));
  scene.add(group);
  const show = showNear(group, FAR, [{ mesh: parts.paint, reach: 600 }, { mesh: parts.near, reach: 260 },
    { mesh: parts.rail, reach: 420 }]);
  return { group, colliders, surfaces: [{ height: circuitHeight, reach: () => 0 }], update(_elapsed, camera) { show(camera); } };
}

export { buildCircuit };
