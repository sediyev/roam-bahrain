import * as THREE from 'three/webgpu';
import { KIND, look, lerp, pt, boxRing, edgesOf, outlineCollider, ringOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';

// Houses of coral stone, lime and gypsum as the merchants and captains of Muharraq built them: thin stone piers with panels
// between them, flat roofs on mangrove poles whose ends stick out of the walls, wooden spouts, few windows to the lane below
// and shuttered ones above. After the houses of the Pearling Path (UNESCO nomination file 1364, 2011); which house looked
// how in 1912 is a guess unless lane.js says otherwise.

const LIME = [0xd9ccb0, 0xd0c1a2, 0xe0d5bd, 0xc9b897, 0xd6c6a6, 0xccbb9b];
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
  const s = look(POLE, KIND.pole, { extra: 0.6 });
  for (let u = from + rand() * 0.2; u < to; u += pitch * (0.8 + rand() * 0.4)) {
    if (rand() < 0.06) continue;
    const out = reach * (0.55 + rand() * 0.8), p = w.at(u, -0.05), q = w.at(u, out), h = y + (rand() - 0.5) * 0.05;
    m.tube([[p.x, h, p.z], [q.x, h, q.z]], 0.045 + rand() * 0.02, 6, s);
  }
}

/** A wooden channel that throws the rain off the roof */
function spout(m, w, u, y, rand) {
  const p = w.at(u, 0.33);
  m.box(p.x, p.z, w.turn, 0.07, 0.42 + rand() * 0.1, y - 0.06, y + 0.05, look(TEAK[3], KIND.wood, { extra: 0.9 }), { bottom: true });
}

/** A two-leaved door of thick planks in a carved frame, with a post down the middle and rows of iron studs */
function door(m, w, u, y, { width = 1.5, height = 2.3, rand, color = TEAK[Math.floor(rand() * 3)], depth = 0.22 }) {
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
    for (let i = 0; i < 8; i++) {
      const p = w.at(lerp(l + 0.12, r - 0.12, i / 7), -depth + 0.045);
      m.lathe(p.x, p.z, [[0.028, y + height * t - 0.02], [0.02, y + height * t + 0.02], [0, y + height * t + 0.028]], 5, iron);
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
    const open = rand() < 0.4 ? 0.5 + rand() * 1.8 : rand() * 0.08, hinge = w.at(u + side * half, -depth + 0.04);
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
  return { at: u, w: width, sill: y, spring: y + height, depth: 0.25, fill: dark };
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

/** Raised piers with a rail over them, as they divide every wall of any pretension */
function piers(m, w, y0, y1, count, s, { rail = true, out = 0.07, width = 0.3, clear = [] } = {}) {
  for (let i = 0; i <= count; i++) {
    const u = Math.min(w.l - width / 2, Math.max(width / 2, w.l * i / count)), p = w.at(u, out / 2 - 0.02);
    if (clear.some((o) => Math.abs(o.at - u) < o.w / 2 + width / 2 + 0.05)) continue; // (none before a door)
    m.box(p.x, p.z, w.turn, width / 2, out / 2 + 0.02, y0, y1, s);
  }
  if (rail) {
    const p = w.at(w.l / 2, out / 2 - 0.02);
    m.box(p.x, p.z, w.turn, w.l / 2, out / 2 + 0.02, y1 - 0.22, y1, s, { bottom: true });
  }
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

/** The roof of a house behind its parapet, y1 being the roof and `rise` the parapet over it */
function roof(m, ring, y1, rise, s, thick = 0.28) {
  m.flat(ring, y1, look(0xbca883, KIND.roof, { extra: 0.5 }));
  const inner = ring.map((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const u = [p.x - a.x, p.z - a.z], v = [b.x - p.x, b.z - p.z], lu = Math.hypot(...u) || 1, lv = Math.hypot(...v) || 1;
    // (inwards along both neighbouring walls; sharp corners are cut off)
    const nx = -(u[1] / lu + v[1] / lv), nz = u[0] / lu + v[0] / lv, l = Math.max(0.6, (nx * nx + nz * nz) / 2);
    return pt(p.x + nx / l * thick, p.z + nz / l * thick);
  });
  m.strip(ring, inner, y1 + rise, s);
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
  const color = plan.color ?? LIME[Math.floor(rand() * LIME.length)], s = look(color, KIND.plaster, { extra: plan.weather ?? 0.35 + rand() * 0.4 });
  const pier = look(color, KIND.plaster, { extra: (plan.weather ?? 0.5) * 0.7 });
  const tops = heights.slice(0, plan.storeys).reduce((list, h) => [...list, (list.at(-1) ?? foot) + h], []), y1 = tops.at(-1), rise = plan.parapet ?? 1.05;
  const shops = [];
  m.foot = near.foot = foot;
  for (const { a, b, length } of edgesOf(ring)) {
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
      for (let u = 1.2 + rand() * 2; u < length - 0.6; u += 3.4 + rand() * 2) spout(near, w, u, y1 + 0.06, rand);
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
    m.facade(a, b, y - 0.4, y1 + rise, openings, s);
    if (openings.some((o) => o.ledge)) for (const [part, from] of [[m, first], [near, start]]) deepen(part, from, w, a);
  }
  roof(m, ring, y1, rise, s);
  if (plan.tower) windTower(m, ...plan.tower, y1, s, { rand });
  return { colliders: [outlineCollider(ring, y - 1, y1 + rise)], shops, foot, top: y1 };
}

/** A house among hundreds, seen over the roofs: walls, parapet, a row of openings, now and then a room on the roof */
function plainHouse(m, outline, seed, ground, detail) {
  const rand = mulberry32(seed), ring = ringOf(outline), c = ring.reduce((o, p) => ({ x: o.x + p.x / ring.length, z: o.z + p.z / ring.length }), { x: 0, z: 0 });
  const foot = ground(c.x, c.z), y0 = foot - 0.6, storeys = rand() < 0.36 ? 2 : 1, y1 = foot + 3.7 * storeys + rand() * 0.6, rise = 0.5 + rand() * 0.7;
  const s = look(LIME[Math.floor(rand() * LIME.length)], rand() < 0.1 ? KIND.stone : KIND.plaster, { extra: 0.35 + rand() * 0.45 });
  m.foot = foot;
  for (const { a, b } of edgesOf(ring)) {
    const w = along(a, b);
    m.wall(a, b, y0, y1 + rise, s);
    if (!detail || w.l < 3) continue;
    for (let u = 1.2 + rand(); u < w.l - 0.8; u += 2.2 + rand() * 1.8) {
      if (rand() < 0.3) continue;
      const h = storeys > 1 && rand() < 0.6 ? foot + 4.2 : foot + 2.3, half = 0.22 + rand() * 0.2;
      m.wall(w.at(u - half, 0.01), w.at(u + half, 0.01), h, h + (h > foot + 3 ? 1.5 : 0.55), dark);
    }
  }
  if (detail) roof(m, ring, y1, rise, s);
  else m.flat(ring, y1 + rise * 0.4, look(0xbca883, KIND.roof));
  if (rand() < 0.3 && Math.min(...edgesOf(ring).map((e) => e.length)) > 6) {
    m.prism(boxRing(c.x, c.z, Math.atan2(ring[1].z - ring[0].z, ring[1].x - ring[0].x), 1.8 + rand(), 1.6 + rand() * 0.6), y1, y1 + 2.9, s, look(0xbca883, KIND.roof));
  }
  return outlineCollider(ring, y0, y1 + rise);
}

export { house, plainHouse, windTower, along, deepen, poleEnds, LIME, TEAK, POLE, GYPSUM, dark };
