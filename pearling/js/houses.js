import * as THREE from 'three/webgpu';
import { KIND, look, lerp, pt, boxRing, edgesOf, outlineCollider, ringOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { spoutsOn } from './engine/surfaces.js';
import { PHONE } from './stage.js';

// Houses of coral stone, lime and gypsum as the merchants and captains of Muharraq built them: thin stone piers with panels
// between them, flat roofs on mangrove poles whose ends stick out of the walls, wooden spouts, few windows to the lane below
// and shuttered ones above. After the houses of the Pearling Path (UNESCO nomination file 1364, 2011); which house looked
// how in 1912 is a guess unless lane.js says otherwise.

const LIME = [0xd9ccb0, 0xd0c1a2, 0xe0d5bd, 0xc9b897, 0xd6c6a6, 0xccbb9b, 0xe6ddcb, 0xc4b8a2, 0xbda988, 0xd8cbb8];
const TEAK = [0x5b3c25, 0x6a4a2f, 0x4d3422, 0x74583c, 0x5f4a38];
const POLE = 0x7a6248, GYPSUM = 0xe3d9c3;

const dark = look(0x2a2018, KIND.dark, { shade: 0.35 });

/** Works along one wall a .. b, whose outside is where shapes.js says: u metres along it, out metres in front of it */
function along(a, b) {
  const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l, nx = dz, nz = -dx;
  return { l, dx, dz, nx, nz, turn: Math.atan2(dz, dx), at: (u, out = 0) => pt(a.x + dx * u + nx * out, a.z + dz * u + nz * out) };
}

/** The ends of the roof poles, in a row that nobody measured */
function poleEnds(m, w, y, rand, { from = 0.3, to = w.l - 0.3, reach = 0.2, pitch = 0.46 } = {}) {
  const s = look(POLE, KIND.pole, { extra: 0.6 }), poles = [];
  for (let u = from + rand() * 0.2; u < to; u += pitch * (0.8 + rand() * 0.4)) {
    if (rand() < 0.06) continue;
    poles.push([u, reach * (0.55 + rand() * 0.8), y + (rand() - 0.5) * 0.05, 0.045 + rand() * 0.02]);
  }
  const n = PHONE ? Math.ceil(poles.length * 0.76) : poles.length; // (phones: fewer of them, a little farther apart)
  for (let i = 0; i < n; i++) {
    const [u0, out, h, r] = poles[i], u = PHONE ? from + (u0 - from) * poles.length / n : u0, p = w.at(Math.min(u, to), -0.05), q = w.at(Math.min(u, to), out);
    m.tube([[p.x, h, p.z], [q.x, h, q.z]], r, PHONE ? 5 : 6, s, { caps: 'far' });
  }
}

/** A wooden channel that throws the rain off the roof */
function spout(m, w, u, y, rand) {
  const p = w.at(u, 0.33);
  m.box(p.x, p.z, w.turn, 0.07, 0.42 + rand() * 0.1, y - 0.06, y + 0.05, look(TEAK[3], KIND.wood, { extra: 0.9 }), { bottom: true });
}

/** A two-leaved door of thick planks in a carved frame, with a post down the middle and rows of iron studs */
function door(m, w, u, y, { width = 1.5, height = 2.3, rand, color = TEAK[Math.floor(rand() * 3)], depth = 0.22, plain = false }) {
  const wood = look(color, KIND.wood, { extra: 0.35 }), frame = look(color, KIND.wood, { extra: 0.15 }), iron = look(0x4a4038, KIND.metal, { extra: 0.9 });
  const slab = (u0, u1, y0, y1, out, thick, s) => {
    const p = w.at((u0 + u1) / 2, out - thick / 2);
    m.box(p.x, p.z, w.turn, (u1 - u0) / 2, thick / 2, y0, y1, s);
  };
  const l = u - width / 2, r = u + width / 2;
  slab(l, r, y, y + height, -depth, 0.05, look(color, KIND.wood, { extra: 0.35 }));
  // The planks run upwards: their seams are drawn, the rails and the post stand out
  for (let i = 0; i < 6; i++) {
    if (i === 3) continue;
    const at = lerp(l, r, i / 6);
    slab(at - 0.008, at + 0.008, y, y + height, -depth + 0.012, 0.02, look(0x24180f, KIND.wood));
  }
  slab(u - 0.06, u + 0.06, y, y + height, -depth + 0.07, 0.09, frame);
  for (const t of [0.08, 0.36, 0.64, 0.92]) {
    slab(l + 0.02, r - 0.02, y + height * t - 0.05, y + height * t + 0.05, -depth + 0.035, 0.04, wood);
    if (!plain) for (let i = 0; i < 8; i++) {
      const p = w.at(lerp(l + 0.12, r - 0.12, i / 7), -depth + 0.045);
      m.lathe(p.x, p.z, PHONE ? [[0.03, y + height * t - 0.02], [0, y + height * t + 0.03]] : [[0.028, y + height * t - 0.02], [0.02, y + height * t + 0.02], [0, y + height * t + 0.028]], PHONE ? 4 : 5, iron);
    }
  }
  slab(l - 0.12, l + 0.02, y, y + height + 0.02, -0.02, 0.2, frame);
  slab(r - 0.02, r + 0.12, y, y + height + 0.02, -0.02, 0.2, frame);
  slab(l - 0.2, r + 0.2, y + height, y + height + 0.2, 0.03, 0.26, frame);
  slab(l - 0.1, r + 0.1, y + height + 0.2, y + height + 0.27, 0.06, 0.2, wood);
  const step = w.at(u, 0.22);
  m.box(step.x, step.z, w.turn, width / 2 + 0.25, 0.24, y - 0.5, y - 0.02, look(0xbfae90, KIND.stone, { extra: 0.3 }));
  return { at: u, w: width + 0.16, sill: y - 0.02, spring: y + height + 0.02, depth };
}

/** Two shutters over a dark room, ajar or closed, with bars across the lower half and a carved gypsum light above */
function shutters(m, w, u, y, { width = 0.95, height = 1.75, rand, light = true, depth = 0.16 }) {
  const wood = look(TEAK[Math.floor(rand() * TEAK.length)], KIND.wood, { extra: 0.6 }), half = width / 2;
  for (const side of [-1, 1]) {
    const ajar = rand() < 0.4, open = ajar && !PHONE ? 0.5 + rand() * 1.8 : rand() * 0.08, hinge = w.at(u + side * half, -depth + 0.04);
    const cx = -side * Math.cos(open) * half / 2, cz = Math.sin(open) * half / 2; // from the hinge: along the wall, out of it
    const x = hinge.x + w.dx * cx + w.nx * cz, z = hinge.z + w.dz * cx + w.nz * cz;
    m.box(x, z, w.turn + side * open, half / 2 - 0.01, 0.02, y + 0.02, y + height - 0.02, wood);
  }
  for (let i = 1; i < 6; i++) {
    const p = w.at(u - half + width * i / 6, -depth + 0.02);
    m.tube([[p.x, y, p.z], [p.x, y + height * 0.55, p.z]], 0.012, 5, look(0x5a4a3a, KIND.metal, { extra: 1 }), { caps: false });
  }
  if (light) {
    const p = w.at(u - half, 0.01), q = w.at(u + half, 0.01);
    m.wall(p, q, y + height + 0.12, y + height + 0.52, look(GYPSUM, KIND.fret, { extra: 1 }), { scale: 4.2 });
  }
  return { at: u, w: width, sill: y, spring: y + height, depth, fill: dark, sides: look(0xcdbd9e, KIND.plaster, { extra: 0.3, shade: 0.8 }) };
}

/** A small barred opening high in the wall: air, but no view in */
function slit(u, y, { width = 0.45, height = 0.6 } = {}) {
  // (many are shut with a board against the dust; on a phone all of them, for nothing is to be seen inside)
  return { at: u, w: width, sill: y, spring: y + height, depth: 0.25, fill: board(u * 7.3 + y), eyes: 3, up: 1 };
}

/** The board behind a small window: `own` any number of it, for its wood */
const board = (own) => { const k = Math.abs(Math.sin(own * 91.7)); return !PHONE && k < 0.3 ? dark : look(TEAK[Math.floor(k * 50) % TEAK.length], KIND.wood, { extra: 0.6 + (k * 7 % 0.3), shade: 0.7 }); };

/**
 * How the top of a parapet rises and falls along a wall of length l: no line was drawn, rain has eaten into it, and here and there it was
 * built up again. [[u, metres over its height] ...] without the ends, which are 0
 */
function crest(l, rand, { eaten = 0.3, raised = 0.3 } = {}) {
  const out = [], hole = rand() < 0.75 ? { at: l * (0.15 + rand() * 0.7), wide: 0.5 + rand() * 1.3, deep: eaten * (0.4 + rand() * 0.6) } : null, step = rand() < 0.45 && l > 5 ? { at: l * (0.1 + rand() * 0.5), wide: 1.4 + rand() * 2.4, high: raised * (0.6 + rand() * 0.6) } : null, wave = rand() * 6;
  const every = PHONE ? 2 : 0.7, n = Math.max(2, Math.round(l / every));
  for (let i = 1; i < n; i++) {
    const u = l * (i + (rand() - 0.5) * 0.5) / n, d = hole ? Math.abs(u - hole.at) / hole.wide : 9;
    out.push([u, Math.sin(u * 0.7 + wave) * 0.03 + (rand() - 0.5) * 0.035 - (d < 1 ? hole.deep * (1 - d * d) * (0.75 + rand() * 0.35) : 0) + (step && u > step.at && u < step.at + step.wide ? step.high : 0)]);
  }
  if (step) for (const [u, h] of [[step.at - 0.02, 0], [step.at + 0.02, step.high], [Math.min(l - 0.3, step.at + step.wide) - 0.02, step.high], [Math.min(l - 0.3, step.at + step.wide) + 0.02, 0]]) out.push([u, h]);
  return out.filter(([u]) => u > 0.25 && u < l - 0.25).sort((p, q) => p[0] - q[0]);
}

/**
 * A bench of rubble and gypsum along a wall, u metres along it, half its length: laid by hand and sat on for forty years, so its
 * edges are round, its front bellies out and its top is not quite level. top: its height over y
 */
function bench(m, w, u, half, y, top, rand, s) {
  const bent = Array.from({ length: 4 }, () => rand() * 6), corner = 0.13, deep = 0.7, plan = [[-half, 0], [-half, 0.3], [-half, deep - corner], [-half + corner * 0.35, deep - corner * 0.35], [-half + corner, deep]];
  for (let i = 1; i < 6; i++) plan.push([-half + corner + (half - corner) * 2 * i / 6, deep]);
  plan.push([half - corner, deep], [half - corner * 0.35, deep - corner * 0.35], [half, deep - corner], [half, 0.3], [half, 0]);
  // [height, how far in from the line on the ground, how much daylight]
  const rows = [[-0.35, -0.05, 0.6], [0.02, -0.035, 0.7], [0.16, 0.0, 0.86], [top - 0.1, 0.012, 1], [top - 0.035, 0.032, 1], [top - 0.006, 0.075, 1], [top, 0.17, 1]], first = m.position.length / 3;
  const points = rows.map(([h, inset], r) => plan.map(([a, out], j) => {
    const k = Math.sin(a * 2.3 + bent[0] + h * 5) * 0.5 + Math.sin(a * 5.9 + bent[1] - h * 9) * 0.3 + Math.sin(out * 7 + bent[2]) * 0.3, side = Math.max(-1, Math.min(1, a / (half - corner))), free = out > 0.05 ? 1 : 0;
    const p = w.at(u + a - side ** 9 * inset + k * 0.008, Math.max(out > 0.05 ? 0.02 : -0.02, out - free * inset * Math.min(1, out / deep * 1.1) + free * k * 0.016));
    return [p.x, y + h + (r > 2 ? Math.sin(a * 1.9 + bent[3]) * 0.007 + k * 0.006 : 0), p.z];
  }).reverse());
  const way = plan.reduce((list, p, i) => (list.push(i ? list[i - 1] + Math.hypot(p[0] - plan[i - 1][0], p[1] - plan[i - 1][1]) : u), list), []).reverse();
  m.skin(points, s, { at: (i, j) => [way[j], y + rows[i][0] - rows[i][1]] });
  for (let i = 0; i < rows.length; i++) for (let j = 0; j < plan.length; j++) m.kind[(first + i * plan.length + j) * 4 + 2] = Math.round(s.shade * rows[i][2]);
  m.sheet(points.at(-1), THREE.ShapeUtils.triangulateShape(points.at(-1).map((p) => new THREE.Vector2(p[0], p[2])), []), [0, 1, 0], s, points.at(-1).map((p, j) => { const [a, out] = plan[plan.length - 1 - j]; return [u + a, y + top + deep - out]; }));
}

/** Takes daylight from what was built since vertex `first` behind the front of wall w: the deeper in the room, the darker */
function deepen(m, first, w, a, { least = 0.16, reach = 2.2 } = {}) {
  for (let i = first; i < m.position.length / 3; i++) {
    const out = (m.position[i * 3] + m.centre.x - a.x) * w.nx + (m.position[i * 3 + 2] + m.centre.z - a.z) * w.nz;
    if (out < -0.06) m.kind[i * 4 + 2] = Math.round(m.kind[i * 4 + 2] * Math.max(least, 1 - (1 - least) * Math.sqrt(Math.min(1, -out / reach))));
  }
}

/** One shop: a raised floor behind a wide opening, with its folding boards beside it or shut. Returns its opening */
function shop(m, w, u, y, { width = 2.3, floor = 0.5, height = 2.05, deep = 2.4, open = true, rand }) {
  const wood = look(TEAK[Math.floor(rand() * TEAK.length)], KIND.wood, { extra: 0.7 }), top = y + floor + height;
  for (const h of [0.07, 0.2]) {
    const p = w.at(u - width / 2 - 0.25, 0.02), q = w.at(u + width / 2 + 0.25, 0.02);
    m.tube([[p.x, top + h, p.z], [q.x, top + h + (rand() - 0.5) * 0.03, q.z]], 0.07, 7, look(POLE, KIND.pole, { extra: 0.4 }));
  }
  const boards = (u0, turn, out, tall) => {
    const p = w.at(u0, out);
    m.box(p.x, p.z, w.turn + turn, 0.28, 0.025, y + floor + 0.01, y + floor + tall, wood);
  };
  // A frame round the opening, and the board on which the shutters stand
  const frame = look(TEAK[1], KIND.wood, { extra: 0.6, shade: 0.8 });
  for (const side of [-1, 1]) {
    const p = w.at(u + side * (width / 2 - 0.02), -0.02);
    m.box(p.x, p.z, w.turn, 0.065, 0.07, y + floor - 0.01, top + 0.02, frame);
  }
  const sill = w.at(u, -0.03);
  m.box(sill.x, sill.z, w.turn, width / 2 + 0.03, 0.075, y + floor - 0.05, y + floor + 0.03, frame);
  if (open) {
    boards(u - width / 2 - 0.2, 0.12, 0.12, height - 0.05);
    boards(u + width / 2 + 0.2, -0.16, 0.13, height - 0.05);
    // Shelves along the back
    const shelf = look(TEAK[3], KIND.wood, { extra: 0.6 });
    for (const h of [0.75, 1.3]) {
      const p = w.at(u, -deep + 0.2);
      m.box(p.x, p.z, w.turn, width / 2, 0.18, y + floor + h, y + floor + h + 0.035, shelf, { bottom: true });
    }
  } else {
    for (let i = 0; i < 4; i++) boards(u - width / 2 + width * (i + 0.5) / 4, 0, -0.1, height);
  }
  // A ledge of plastered stone to sit on in front, where the dealing is done
  const ledge = w.at(u, 0.36);
  bench(m, w, u, width / 2 + 0.35, y, floor - 0.02, rand, look([0xd6cbb3, 0xcabb9f, 0xd0c3a8][Math.floor(rand() * 3)], KIND.plaster, { extra: 0.44 }));
  return {
    at: u, w: width, sill: y + floor, spring: top, depth: open ? deep : 0.16, fill: look(0x8a7657, KIND.plaster, { extra: 0.5 }),
    sides: look(0x94866c, KIND.plaster, { extra: 0.5, shade: 0.55 }), ledge
  };
}

/** A post of masonry against a wall, half its width hu and `out` deep, with edges that hands and donkeys have rubbed off */
function post(m, w, u, hu, out, y0, y1, s, { rail = false } = {}) {
  const c = Math.min(0.022, out * 0.45), plan = [[u + hu, -0.04], [u + hu, out - c], [u + hu - c, out], [u - hu + c, out], [u - hu, out - c], [u - hu, -0.04]], line = plan.map(([a, o]) => w.at(a, o));
  for (let i = 0, from = u; i < 5; i++) { m.wall(line[i + 1], line[i], y0, y1, s, { from }); from += Math.hypot(line[i].x - line[i + 1].x, line[i].z - line[i + 1].z); }
  if (y1 > y0) m.face3(line.map((p) => [p.x, y1, p.z]), [0, 1, 0], s, plan);
  if (rail) m.face3(line.map((p) => [p.x, y0, p.z]), [0, -1, 0], s, plan);
}

/** Raised piers with a rail over them, as they divide every wall of any pretension */
function piers(m, w, y0, y1, count, s, { rail = true, out = 0.07, width = 0.3, clear = [] } = {}) {
  for (let i = 0; i <= count; i++) {
    const u = Math.min(w.l - width / 2, Math.max(width / 2, w.l * i / count));
    if (clear.some((o) => Math.abs(o.at - u) < o.w / 2 + width / 2 + 0.05)) continue; // (none before a door)
    post(m, w, u, width / 2, out, y0, y1, s);
  }
  if (rail) post(m, w, w.l / 2, w.l / 2, out, y1 - 0.22, y1, s, { rail: true });
}

/** A wind tower: four sides open to the wind high over the roof, with crossed walls inside that turn it down into the room */
function windTower(m, x, z, turn, y, s, { half = 1.5, height = 5.2, rand }) {
  const ring = boxRing(x, z, turn, half, half), sill = y + height * 0.42, top = y + height;
  for (const { a, b } of edgesOf(ring)) {
    const w = along(a, b), openings = [-1, 1].map((side) => ({ at: w.l / 2 + side * 0.62, w: 0.95, sill, spring: top - 0.85, rise: 0.4, kind: 'pointed', depth: 0.5, fill: look(0x5d4d3b, KIND.dark) }));
    m.facade(a, b, y - 0.3, top, openings, s);
    poleEnds(m, w, sill - 0.25, rand, { reach: 0.35, pitch: 0.75 });
    poleEnds(m, w, top - 0.3, rand, { reach: 0.35, pitch: 0.75 });
  }
  m.flat(ring, top, look(0xc0ad8a, KIND.roof, { extra: 0.4 }));
  m.box(x, z, turn, half + 0.1, half + 0.1, top, top + 0.14, s, { bottom: true });
}

/**
 * The corners of an outline as masons leave them and carts wear them: round. Returns how much each edge gives up at its beginning and
 * end, and draws the corners from y0 to y1; the wall's own metres run on round them. from: metres along the outline where each edge begins; row: metres from one unevenness to the next
 */
function corners(m, ring, y0, y1, s, from, rand, row = 0.55, r = 0.13) {
  const E = edgesOf(ring), n = E.length, cut = E.map(() => [0, 0]), round = [];
  for (let i = 0; i < n; i++) {
    const a = E[(i + n - 1) % n], b = E[i], dot = a.nx * b.nx + a.nz * b.nz, turn = a.dx * b.dz - a.dz * b.dx;
    if (turn < 0.2 || dot > 0.9 || Math.min(a.length, b.length) < 1.5) { round.push([ring[i]]); continue; } // (nearly straight on, or an inner corner)
    const half = Math.acos(Math.max(-1, Math.min(1, dot))) / 2, back = r * Math.tan(half), cx = ring[i].x - (a.nx + b.nx) / 2 * r / Math.cos(half) ** 2, cz = ring[i].z - (a.nz + b.nz) / 2 * r / Math.cos(half) ** 2;
    cut[(i + n - 1) % n][1] = cut[i][0] = back;
    const steps = PHONE ? 2 : 3, plan = Array.from({ length: steps + 1 }, (_, k) => { const t = k / steps, nx = a.nx * (1 - t) + b.nx * t, nz = a.nz * (1 - t) + b.nz * t, l = Math.hypot(nx, nz); return [nx / l, nz / l]; });
    const rows = Math.max(2, Math.round((y1 - y0) / (PHONE ? 1.1 : row))), wave = rand() * 6, first = m.position.length / 3, at0 = from[(i + n - 1) % n] + a.length - back;
    for (let j = 0; j <= rows; j++) {
      const y = y0 + (y1 - y0) * j / rows, swell = (Math.sin(j * 1.9 + wave) * 0.5 + rand() - 0.5) * 0.016;
      plan.forEach(([nx, nz], k) => { const R = r + (k > 0 && k < steps ? swell - 0.004 : 0); m.vertex([cx + nx * R, y, cz + nz * R], [nx, 0, nz], s, at0 + 2 * back * k / steps, y); });
    }
    for (let j = 0; j < rows; j++) for (let k = 0; k < steps; k++) { const p = first + j * (steps + 1) + k, q = p + 1, u = p + steps + 1, v = u + 1; m.triangle(p, v, q); m.triangle(p, u, v); }
    round.push(plan.map(([nx, nz]) => pt(cx + nx * r, cz + nz * r)));
  }
  return { cut, round };
}

/** The roof of a house behind its parapet, y1 being the roof and `rise` the parapet over it; crests: for each edge how its parapet rises and falls */
function roof(m, ring, y1, rise, s, thick = 0.28, round = null, crests = null) {
  m.flat(ring, y1, look(0xbca883, KIND.roof, { extra: 0.5 }));
  const inner = ring.map((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const u = [p.x - a.x, p.z - a.z], v = [b.x - p.x, b.z - p.z], lu = Math.hypot(...u) || 1, lv = Math.hypot(...v) || 1;
    // (inwards along both neighbouring walls; sharp corners are cut off)
    const nx = -(u[1] / lu + v[1] / lv), nz = u[0] / lu + v[0] / lv, l = Math.max(0.6, (nx * nx + nz * nz) / 2);
    return pt(p.x + nx / l * thick, p.z + nz / l * thick);
  });
  if (crests) {
    const top = y1 + rise;
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length], e = inner[i], f = inner[(i + 1) % ring.length], l = Math.hypot(q.x - p.x, q.z - p.z) || 1, a = round[i].at(-1), b = round[(i + 1) % ring.length][0];
      const c0 = Math.hypot(a.x - p.x, a.z - p.z), c1 = Math.hypot(b.x - q.x, b.z - q.z), line = [[c0, 0], ...crests[i], [l - c1, 0]];
      for (let k = 0; k + 1 < line.length; k++) {
        const [[u, g], [v, h]] = [line[k], line[k + 1]], t0 = k ? u / l : 0, t1 = k + 2 < line.length ? v / l : 1, at = (o, r, t) => pt(o.x + (r.x - o.x) * t, o.z + (r.z - o.z) * t), A = at(p, q, u / l), B = at(p, q, v / l), C = at(e, f, t1), D = at(e, f, t0);
        m.face3([[A.x, top + g, A.z], [B.x, top + h, B.z], [C.x, top + h, C.z], [D.x, top + g, D.z]], [0, 1, 0], s, [[u, 0], [v, 0], [v, thick], [u, thick]]);
        m.wall(D, C, y1, [top + g, top + h], s, { back: true, from: u });
      }
      if (round[i].length > 1) for (let k = 0; k + 1 < round[i].length; k++) m.face3([[round[i][k].x, top, round[i][k].z], [round[i][k + 1].x, top, round[i][k + 1].z], [e.x, top, e.z]], [0, 1, 0], s);
    });
    return;
  }
  // (where the corner is round, the strip fans out from the inner one)
  if (round) m.strip(round.flat(), round.flatMap((list, i) => list.map(() => inner[i])), y1 + rise, s); else m.strip(ring, inner, y1 + rise, s);
  for (let i = 0; i < inner.length; i++) m.wall(inner[i], inner[(i + 1) % inner.length], y1, y1 + rise, s, { back: true });
}

/**
 * A whole house on an outline. `fronts(edge)`: what a wall shows, 'lane', 'sea' (as plan.sea says) or 'side' (plain, a
 * few slits). ground(x, z): the height of the street.
 * plan: { storeys, heights, parapet, shops: [{ u, width, open }], doors: [u], fret, tower, weather, color, seed }
 */
function house(m, near, outline, plan, { ground, fronts }) {
  const rand = mulberry32(plan.seed || 1), ring = ringOf(outline), heights = plan.heights || [3.9, 3.5, 3.3];
  const ys = ring.map((p) => ground(p.x, p.z)), y = Math.min(...ys), foot = ys.reduce((a, b) => a + b) / ys.length;
  const color = plan.color ?? LIME[Math.floor(rand() * LIME.length)], high = heights.slice(0, plan.storeys).reduce((sum, h) => sum + h, 0), s = look(color, KIND.plaster, { extra: plan.weather ?? 0.35 + rand() * 0.4, glow: high / 10 });
  const pier = look(color, KIND.plaster, { extra: (plan.weather ?? 0.5) * 0.7, glow: high / 10 }), own = mulberry32((plan.seed || 1) + 700);
  const tops = heights.slice(0, plan.storeys).reduce((list, h) => [...list, (list.at(-1) ?? foot) + h], []), y1 = tops.at(-1), rise = plan.parapet ?? 1.05;
  const shops = [];
  m.foot = near.foot = foot;
  const E = edgesOf(ring), from = E.reduce((list, e, i) => [...list, (list[i] ?? 0) + e.length], [0]), { cut, round } = corners(m, ring, y - 0.4, y1 + rise, s, from, mulberry32((plan.seed || 1) + 900));
  const crests = E.map((e) => (plan.fret || e.length < 2 ? [] : crest(e.length, own, { eaten: 0.26, raised: 0.22 })));
  for (const [i, { a, b, length }] of E.entries()) {
    const kind = fronts({ a, b, length }), w = along(a, b), openings = [], start = near.position.length / 3;
    if (kind === 'lane' || (kind === 'sea' && plan.sea)) {
      const shown = kind === 'sea' ? plan.sea : plan;
      const bays = Math.max(1, Math.round(length / 2.9)), fits = (u, width) => u > width / 2 + 0.4 && u < length - width / 2 - 0.4;
      const mine = shown.shops?.filter((q) => fits(q.u, q.width ?? 2.3)) || [], gates = (shown.doors || []).filter((u) => fits(u, plan.door?.width ?? 1.5));
      for (const q of mine) {
        const o = shop(near, w, q.u, foot, { ...q, rand });
        openings.push(o);
        shops.push({ ...q, kind, w, y: foot, floor: q.floor ?? 0.5, opening: o });
      }
      for (const u of gates) openings.push(door(near, w, u, foot + 0.16, { rand, ...plan.door }));
      const gate = [...openings];
      const free = (u, half) => openings.every((o) => Math.abs(o.at - u) > o.w / 2 + half + 0.12);
      for (let i = 0; i < bays; i++) {
        const u = length * (i + 0.5) / bays;
        if (free(u, 0.3) && rand() < 0.75) openings.push(slit(u, foot + 2.45 + rand() * 0.15));
        for (let k = 1; k < tops.length; k++) {
          if (length > 2.2 && rand() < 0.86) openings.push(shutters(near, w, u, tops[k - 1] + 0.28, { rand, light: plan.fret ?? rand() < 0.5 }));
        }
      }
      piers(m, w, foot + (mine.length ? 2.9 : 0), tops[0], bays, pier, { rail: tops.length > 1 || rand() < 0.5, clear: mine.length ? [] : gate });
      for (let k = 1; k < tops.length; k++) piers(m, w, tops[k - 1], tops[k], bays, pier);
      tops.forEach((top) => poleEnds(near, w, top - 0.12, rand));
      for (const u of spoutsOn(from[i], length, s.extra)) spout(near, w, u, y1 + 0.06, rand);
      if (plan.fret) {
        // The parapet pierced between its piers
        piers(m, w, y1, y1 + rise, bays, pier, { out: 0.05 });
        for (let i = 0; i < bays; i++) near.wall(w.at(length * i / bays + 0.2, 0.012), w.at(length * (i + 1) / bays - 0.2, 0.012), y1 + 0.14, y1 + rise - 0.26, look(GYPSUM, KIND.fret, { extra: 1 }), { scale: 2.4 });
      }
    } else if (kind) {
      for (let u = 1.6 + rand(); u < length - 1; u += 2.6 + rand() * 1.6) if (rand() < 0.6) openings.push(slit(u, foot + 2.4, { height: 0.5 }));
      for (let k = 1; k < tops.length; k++) for (let u = 1.7 + rand(); u < length - 1.2; u += 3.4 + rand()) if (rand() < 0.5) openings.push(shutters(near, w, u, tops[k - 1] + 0.3, { rand, light: false }));
      poleEnds(near, w, y1 - 0.12, rand, { pitch: 0.7 });
    }
    openings.sort((p, q) => p.at - q.at);
    const first = m.position.length / 3;
    const [c0, c1] = cut[i];
    m.facade(w.at(c0), w.at(length - c1), y - 0.4, y1 + rise, openings.map((o) => ({ ...o, at: o.at - c0 })), s, { from: from[i] + c0, crest: crests[i].map(([u, h]) => [u - c0, h]) });
    if (openings.some((o) => o.ledge)) for (const [part, from] of [[m, first], [near, start]]) deepen(part, from, w, a);
  }
  roof(m, ring, y1, rise, s, 0.28, round, crests);
  if (plan.tower) windTower(m, ...plan.tower, y1, s, { rand });
  return { colliders: [outlineCollider(ring, y - 1, y1 + rise)], shops, foot, top: y1 };
}

/** A stair of rubble and gypsum up a wall to the roof, its first step at u0, going up along `way` (1 or -1) */
function stair(m, w, u0, way, y, top, s) {
  const n = Math.max(6, Math.round((top - y) / 0.23)), tread = 0.27, wide = 0.82;
  for (let i = 0; i < n; i++) {
    const h = y + (top - y) * (i + 1) / n, h0 = y + (top - y) * i / n, u = u0 + way * tread * i, v = u + way * (i === n - 1 ? 0.95 : tread), P = (a, out, k) => { const p = w.at(a, out); return [p.x, k, p.z]; };
    m.face3([P(u, wide, y - 0.4), P(v, wide, y - 0.4), P(v, wide, h), P(u, wide, h)], [w.nx, 0, w.nz], s, [[u, y - 0.4], [v, y - 0.4], [v, h], [u, h]]);
    m.face3([P(u, 0, h0 - 0.02), P(u, wide, h0 - 0.02), P(u, wide, h), P(u, 0, h)], [-way * w.dx, 0, -way * w.dz], s, [[0, h0], [wide, h0], [wide, h], [0, h]]);
    m.face3([P(u, 0, h), P(u, wide, h), P(v, wide, h), P(v, 0, h)], [0, 1, 0], s, [[u, 0], [u, wide], [v, wide], [v, 0]]);
    if (i === n - 1) m.face3([P(v, 0, y - 0.4), P(v, wide, y - 0.4), P(v, wide, h), P(v, 0, h)], [way * w.dx, 0, way * w.dz], s, [[0, y - 0.4], [wide, y - 0.4], [wide, h], [0, h]]);
  }
  const end = u0 + way * (tread * (n - 1) + 0.95), mid = w.at((u0 + end) / 2, wide / 2);
  return { from: Math.min(u0, end), to: Math.max(u0, end), top: end - way * 0.48, collider: outlineCollider(boxRing(mid.x, mid.z, w.turn, Math.abs(end - u0) / 2, wide / 2), y - 1, top) };
}

/** What makes a wall by the beach the wall of somebody's house: towards the sea a door with a bench beside it, elsewhere niches, a stair, a mat over the parapet */
function lived(m, trim, w, front, { foot, y1, rise, s, own, openings, colliders, crest }) {
  const clear = (u, half) => openings.every((o) => Math.abs(o.at - u) > o.w / 2 + half);
  if (front) {
    const u = w.l * 0.42;
    openings.push(door(trim, w, u, foot + 0.12, { width: 1.25, height: 2.05, rand: own, plain: PHONE }));
    const side = u + 2.35 < w.l - 0.8 ? 1 : -1, at = u + side * 1.75;
    trim.foot = foot - 0.45; // (rubbed clean by those who sit there: the dirt of the street does not climb it)
    bench(trim, w, at, 0.8, foot, 0.42, own, look(0xd2c6ac, KIND.plaster, { extra: 0.5 }));
    trim.foot = foot;
    const p = w.at(at, 0.36);
    colliders.push(outlineCollider(boxRing(p.x, p.z, w.turn, 0.8, 0.36), foot - 0.5, foot + 0.42));
  } else if (own() < 0.45 && w.l > 7.5 && y1 - foot < 5) {
    // The stair comes up where the parapet has a gap
    const way = own() < 0.5 ? 1 : -1, { from, to, top, collider } = stair(m, w, way > 0 ? 0.9 : w.l - 0.9, way, foot, y1 + 0.02, s);
    for (let i = openings.length - 1; i >= 0; i--) if (openings[i].at > from - 0.3 && openings[i].at < to + 0.3) openings.splice(i, 1);
    for (let i = crest.length - 1; i >= 0; i--) if (Math.abs(crest[i][0] - top) < 0.6) crest.splice(i, 1);
    crest.push([top - 0.5, 0], [top - 0.48, 0.02 - rise], [top + 0.48, 0.02 - rise], [top + 0.5, 0]);
    crest.sort((p, q) => p[0] - q[0]);
    colliders.push(collider);
  }
  // Blind niches, for lamps and pigeons, and to save stone
  const high = foot + 1.15, n = Math.floor((w.l - 1.4) / 1.25), first = own() * 0.6;
  if (own() < 0.7 && (front || !PHONE)) for (let i = 0; i < n; i++) { const u = 1.0 + first + i * 1.25; if (u < w.l - 0.7 && clear(u, 0.5) && !(front && Math.abs(u - w.l * 0.42) < 2.9)) openings.push({ at: u, w: 0.5, sill: high, spring: high + 0.62, rise: 0.26, kind: 'pointed', steps: 4, depth: 0.13, fill: { ...s, shade: 205 }, sides: s, eyes: 0.5 }); }
  if (own() < 0.5) {
    const u = w.l * (0.62 + own() * 0.2), half = 0.55 + own() * 0.25, top = y1 + rise + 0.05, drop = 0.7 + own() * 0.7, mat = look([0xc2a468, 0xb39761, 0x9c4a38, 0xc9b48c][Math.floor(own() * 4)], own() < 0.6 ? KIND.matting : KIND.cloth, { extra: 0.4, glow: 0.1 });
    const rows = [[-0.34, -0.4], [-0.3, 0], [-0.14, 0.02], [0.03, 0], [0.05, -drop * 0.5], [0.04, -drop]].map(([out, h], r) => Array.from({ length: 5 }, (_, j) => { const p = w.at(u - half + half * 2 * j / 4, out + (r > 3 ? 0.02 * Math.sin(j * 2.1 + r) : 0)); return [p.x, top + h + (r === 5 ? Math.sin(j * 1.7) * 0.04 : 0), p.z]; }));
    if (!crest.some(([a, h]) => Math.abs(a - u) < half + 0.3 && h > 0.02)) trim.skin(rows.reverse(), mat, { both: true });
  }
}

/** What stands and hangs on a roof: washing between two poles, a rolled mat, a water jar */
function onRoof(m, c, turn, y, rand) {
  const cs = Math.cos(turn), sn = Math.sin(turn), at = (u, v) => [c.x + u * cs - v * sn, c.z + u * sn + v * cs], half = 1.7 + rand() * 0.8, v = (rand() - 0.5) * 2, high = y + 2.05;
  const pole = look(POLE, KIND.pole, { extra: 0.5 }), sag = (t) => high - 0.08 - 0.22 * (1 - (2 * t - 1) ** 2);
  for (const side of [-1, 1]) { const [x, z] = at(side * half, v); m.tube([[x, y - 0.1, z], [x + side * 0.05, high, z]], 0.035, PHONE ? 4 : 5, pole); }
  m.tube(Array.from({ length: 7 }, (_, i) => { const [x, z] = at(-half + half * i / 3, v); return [x, sag(i / 6), z]; }), 0.008, 3, look(0x9a7f52, KIND.rope), { caps: false });
  for (let t = 0.1 + rand() * 0.1; t < 0.85;) {
    const wide = (0.5 + rand() * 0.75) / (half * 2), long = 0.7 + rand() * 0.7, blow = 0.12 + rand() * 0.22, wave = rand() * 6, cloth = look([0xe8e0cf, 0xddd3bd, 0x31405f, 0x7c2f28, 0xc9a24a, 0xe8e0cf][Math.floor(rand() * 6)], KIND.cloth, { extra: 0.35, glow: 0.45 });
    if (t + wide > 0.93) break;
    m.skin(Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, j) => { const q = t + wide * j / 4, down = r / 4, [x, z] = at(-half + half * 2 * q + Math.sin(down * 2 + wave) * 0.03, v + blow * down ** 1.6 + Math.sin(j * 1.9 + wave + down * 2) * 0.05 * down); return [x, sag(q) - long * down, z]; })), cloth, { both: true });
    t += wide + 0.03 + rand() * 0.09;
  }
  const [x, z] = at(-half * 0.4, -v * 0.5 - 1.3);
  m.lathe(x, z, [[0.12, y], [0.26, y + 0.22], [0.27, y + 0.4], [0.13, y + 0.6], [0.16, y + 0.68]], PHONE ? 7 : 10, look(0xb98d62, KIND.clay, { extra: 0.4 }));
}

/** A house among hundreds, seen over the roofs: walls, parapet, a row of openings, now and then a room on the roof; away: metres from the middle of the lane. Near by its windows are holes in the wall and its corners round */
function plainHouse(m, outline, seed, ground, away, { beach = false, tower = false, colliders = [], feet = [], trim = m } = {}) { // (trim: collects what is too small to throw a shadow worth its price)
  const detail = away < (PHONE ? 130 : 180), close = beach || away < (PHONE ? 50 : 110);
  const rand = mulberry32(seed), ring = ringOf(outline), c = ring.reduce((o, p) => ({ x: o.x + p.x / ring.length, z: o.z + p.z / ring.length }), { x: 0, z: 0 });
  const foot = ground(c.x, c.z), y0 = foot - 0.6, storeys = rand() < 0.36 ? 2 : 1, y1 = foot + 3.7 * storeys + rand() * 0.6, rise = 0.5 + rand() * 0.7;
  const own = mulberry32(seed + 900), s = look(LIME[Math.floor(rand() * LIME.length)], rand() < 0.1 && !beach ? KIND.stone : KIND.plaster, { extra: 0.35 + rand() * 0.45, glow: (y1 - foot) / 10 });
  m.foot = trim.foot = foot;
  const E = edgesOf(ring), from = E.reduce((list, e, i) => [...list, (list[i] ?? 0) + e.length], [0]), { cut, round } = close ? corners(m, ring, y0, y1 + rise, s, from, own, 1.4) : {};
  const crests = close ? E.map((e) => (e.length < 2 ? [] : crest(e.length, own, { eaten: Math.min(0.42, rise * 0.7), raised: 0.4 }))) : null, sea = beach ? E.reduce((k, e, i) => (e.length > 4 && e.nx < E[k].nx ? i : k), 0) : -1;
  for (const [i, { a, b }] of E.entries()) {
    const w = along(a, b), openings = [];
    if (!close) m.wall(a, b, y0, y1 + rise, s, { from: from[i] });
    if (detail && w.l >= 3) {
      for (let u = 1.2 + rand(); u < w.l - 0.8; u += 2.2 + rand() * 1.8) {
        if (rand() < 0.3) continue;
        const h = storeys > 1 && rand() < 0.6 ? foot + 4.2 : foot + 2.3, half = 0.22 + rand() * 0.2, high = h > foot + 3 ? 1.5 : 0.55;
        const shut = PHONE || high > 1 || own() < 0.6, fill = shut ? look(TEAK[Math.floor(own() * TEAK.length)], KIND.wood, { extra: 0.55 + own() * 0.3, shade: 0.75 }) : dark;
        if (i === sea && h < foot + 3 && Math.abs(u - w.l * 0.42) < 1.7) continue; // (the door is here)
        if (close) openings.push({ at: u, w: half * 2, sill: h, spring: h + high, depth: 0.2, fill, ...(shut && { eyes: 4, up: 1 }) });
        else m.wall(w.at(u - half, 0.01), w.at(u + half, 0.01), h, h + high, fill, { scale: 4 });
      }
    }
    if (beach && w.l > 5) lived(m, trim, w, i === sea, { foot, y1, rise, s, own, openings, colliders, crest: crests[i], from: from[i] });
    if (beach) feet.push([[a.x, a.z], [b.x, b.z]]);
    if (!close) continue;
    const [c0, c1] = cut[i];
    if (w.l < 0.3) m.wall(a, b, y0, y1 + rise, s, { from: from[i] });
    else { // (a little into the rounded corners, or the sky shows through between the two)
      const u0 = c0 - 0.02;
      m.facade(w.at(u0), w.at(w.l - c1 + 0.02), y0, y1 + rise, openings.map((o) => ({ ...o, at: o.at - u0 })), s, { from: from[i] + u0, crest: crests[i].map(([u, h]) => [u - u0, h]) });
    }
    if (w.l < 4) continue;
    if (!PHONE && (away < 42 || beach) && i % 2 === seed % 2) poleEnds(trim, w, y1 - 0.12, own, { pitch: 0.7 }); // (the poles lie across the room, so that two sides show their ends)
    if (s.kind === KIND.plaster && (beach || away < (PHONE ? 40 : 70))) for (const u of spoutsOn(from[i], w.l, s.extra)) spout(trim, w, u, y1 + 0.1, own);
  }
  if (beach) onRoof(trim, c, Math.atan2(E[sea].dz, E[sea].dx), y1, own);
  if (tower) windTower(m, c.x - E[sea].nx * 0.5, c.z - E[sea].nz * 0.5, Math.atan2(E[sea].dz, E[sea].dx), y1, s, { half: 1.35, height: 4.9, rand: own });
  if (detail) roof(m, ring, y1, rise, s, 0.28, round, crests);
  else m.flat(ring, y1 + rise * 0.4, look(0xbca883, KIND.roof));
  if (rand() < 0.3 && !beach && Math.min(...edgesOf(ring).map((e) => e.length)) > 6) {
    m.prism(boxRing(c.x, c.z, Math.atan2(ring[1].z - ring[0].z, ring[1].x - ring[0].x), 1.8 + rand(), 1.6 + rand() * 0.6), y1, y1 + 2.9, s, look(0xbca883, KIND.roof));
  }
  return outlineCollider(ring, y0, y1 + rise);
}

export { corners, house, plainHouse, windTower, along, deepen, poleEnds, LIME, TEAK, POLE, GYPSUM, dark };
