import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, meshOf, pt, boxRing, edgesOf, outlineCollider, ringOf } from './engine/shapes.js';
import { periodMaterial } from './engine/surfaces.js';
import { mulberry32 } from './engine/random.js';
import { house, plainHouse, windTower, LIME } from './houses.js';
import { heightAt, inland } from './land.js';
import { PLACES } from './shore-1902.js';
import { plots } from './plots.js';
import { createDrifts } from './ground.js';
import { LANE } from './way.js';
import { PHONE } from './stage.js';

// The lane from the souq by the Siyadi shops down to the boats, and the town around it.
//
// Documented: the shops of the Siyadi family stood here in 1912 (built about 1860, in the 1880s and about 1905); the Fakhro
// storehouses stood on the shore beside them; the shore is that of 1902. Inferred: the course of the lane, from today's.
// Imagined: every single house front.
const WIDTH = 4.1;

/** The lane as a line one can walk along: at(s, side) is the point s metres from its start, `side` metres to the south of it */
const lane = (() => {
  const lengths = [0];
  for (let i = 1; i < LANE.length; i++) lengths.push(lengths[i - 1] + Math.hypot(LANE[i][0] - LANE[i - 1][0], LANE[i][1] - LANE[i - 1][1]));
  const way = (i) => {
    const [a, b] = [LANE[i], LANE[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  // At a bend the offset lines meet on the line that halves it
  const corner = (i, side) => {
    const u = way(Math.max(0, i - 1)), v = way(Math.min(LANE.length - 2, i)), n = [-(u[1] + v[1]), u[0] + v[0]], l = (n[0] * n[0] + n[1] * n[1]) / 2;
    return pt(LANE[i][0] + n[0] / l * side, LANE[i][1] + n[1] / l * side);
  };
  const at = (s, side = 0) => {
    let i = 0;
    while (i < LANE.length - 2 && s > lengths[i + 1]) i++;
    const t = (s - lengths[i]) / (lengths[i + 1] - lengths[i]), a = corner(i, side), b = corner(i + 1, side);
    return pt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
  };
  const direction = (s) => {
    let i = 0;
    while (i < LANE.length - 2 && s > lengths[i + 1]) i++;
    return way(i);
  };
  /** The corners of a plot between s0 and s1, its front `front` metres off the middle, `depth` deep; side: 1 south, -1 north */
  const plot = (side, s0, s1, depth, front = WIDTH / 2) => {
    const bends = lengths.filter((s) => s > s0 + 0.5 && s < s1 - 0.5), line = [s0, ...bends, s1];
    return [...line.map((s) => at(s, side * front)), ...line.reverse().map((s) => at(s, side * (front + depth)))];
  };
  /** How far along the lane (x, z) is, and how far beside it */
  const nearest = (x, z) => {
    let s = 0, off = Infinity;
    for (let t = 0; t <= lengths.at(-1); t += 1.5) { const p = at(t), d = Math.hypot(p.x - x, p.z - z); if (d < off) { off = d; s = t; } }
    return { s, off };
  };
  /** The next point to go to from (x, z) for whoever wants to get to `to`: along the lane as long as one is in it, or it leads there */
  const route = (x, z, to) => {
    const here = nearest(x, z), there = nearest(to.x, to.z), goal = there.off < 6 ? there.s : 0;
    if (here.off > 6 || Math.abs(here.s - goal) < 5) return to;
    return at(here.s + Math.sign(goal - here.s) * Math.min(7, Math.abs(goal - here.s)));
  };
  return { at, direction, plot, nearest, route, length: lengths.at(-1) };
})();

// The houses along the lane, from the sea inwards: from and to (m along it), how deep, and what stands there. The gaps are alleys
const HOUSES = [
  // North side
  { side: -1, from: 15, to: 37, depth: 17, front: 3.4, plan: { storeys: 1, heights: [5], parapet: 0.8, weather: 0.78, color: 0xc9b897, seed: 11, doors: [5, 15.5], door: { width: 2.7, height: 3.1 }, sea: { doors: [4.2, 11.5] } } }, // the storehouse
  { side: -1, from: 39.2, to: 57, depth: 9, plan: { storeys: 1, heights: [3.7], parapet: 0.7, weather: 0.72, seed: 12, shops: [{ u: 1.9 }, { u: 5.4 }, { u: 8.9, open: false }, { u: 12.4 }, { u: 15.9 }] } },
  { side: -1, from: 57, to: 71, depth: 15, plan: { storeys: 2, heights: [4.1, 3.7], parapet: 1.25, weather: 0.42, color: 0xe0d5bd, seed: 23, doors: [6.6], door: { width: 1.7, height: 2.6 }, fret: true } },
  { side: -1, from: 73.2, to: 90, depth: 14, plan: { storeys: 1, heights: [4.2], weather: 0.7, seed: 14, doors: [4.4], tower: true } },
  { side: -1, from: 90, to: 104, depth: 12, plan: { storeys: 2, weather: 0.55, seed: 15, doors: [8] } },
  { side: -1, from: 104, to: 119, depth: 12, plan: { storeys: 1, weather: 0.8, seed: 16, doors: [5] } },
  // South side
  { side: 1, from: 18, to: 30.5, depth: 10, front: 3.2, plan: { storeys: 1, heights: [3.6], parapet: 0.75, weather: 0.68, seed: 31, shops: [{ u: 3.4, width: 2.6 }], doors: [8.8], sea: { shops: [{ u: 2.8, width: 2.8 }, { u: 7.2, width: 2.8 }] } } }, // the coffee house
  { side: 1, from: 32.6, to: 47, depth: 8, plan: { storeys: 1, heights: [3.8], parapet: 0.65, weather: 0.82, color: 0xccbb9b, seed: 32, shops: [{ u: 2 }, { u: 5.5 }, { u: 9 }, { u: 12.4, open: false }] } }, // Siyadi shops, the older
  { side: 1, from: 47, to: 62.5, depth: 9, plan: { storeys: 2, heights: [3.8, 3.4], parapet: 0.9, weather: 0.5, color: 0xd9ccb0, seed: 33, shops: [{ u: 2.1 }, { u: 5.7 }, { u: 9.3 }, { u: 13 }] } }, // ...and the younger, with rooms over them
  { side: 1, from: 64.8, to: 79, depth: 14, plan: { storeys: 1, heights: [4.3], weather: 0.85, seed: 34, doors: [7] } },
  { side: 1, from: 79, to: 97, depth: 14, plan: { storeys: 2, weather: 0.5, seed: 35, doors: [5.2] } },
  { side: 1, from: 99, to: 119, depth: 13, plan: { storeys: 1, weather: 0.65, seed: 36, doors: [9] } }
];

const near2 = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);

/** Ways between the houses that lead nowhere: their far ends are walled up, with the town's roofs behind */
function closing(m, side, s0, s1, depth, front) {
  const a = lane.at(s0, side * (front + depth)), b = lane.at(s1, side * (front + depth)), mid = pt((a.x + b.x) / 2, (a.z + b.z) / 2), l = near2(a, b) + 1.5;
  const ring = boxRing(mid.x, mid.z, Math.atan2(b.z - a.z, b.x - a.x), l / 2, 0.3), y = heightAt(mid.x, mid.z);
  m.foot = y;
  m.prism(ring, y - 0.4, y + 3.1, look(LIME[3], KIND.plaster, { extra: 0.8 }));
  return outlineCollider(ring, y - 1, y + 3.1);
}

function createLane() {
  const material = periodMaterial(), centre = { x: 45, z: -15 }, body = new Masonry(centre), detail = new Masonry(centre), colliders = [], shops = [], outlines = [], feet = [];
  const group = new THREE.Group();
  group.name = 'Lane';
  for (const { side, from, to, depth, front = WIDTH / 2, plan } of HOUSES) {
    const ring = lane.plot(side, from, to, depth, front);
    outlines.push(ring);
    // What an edge looks at tells what it shows: the lane, or an alley and the shore, or the back yards
    const middle = (from + to) / 2, towards = lane.at(middle, 0);
    const fronts = ({ a, b, length }) => {
      const p = pt((a.x + b.x) / 2, (a.z + b.z) / 2), nx = (b.z - a.z) / length, nz = (a.x - b.x) / length;
      const [dx, dz] = lane.direction(Math.min(Math.max(middle, 0), lane.length)), across = Math.abs(nx * -dz + nz * dx);
      if (across > 0.6) return near2(p, towards) < front + (to - from) / 2 + 1 && (towards.x - p.x) * nx + (towards.z - p.z) * nz > 0 ? 'lane' : 'side';
      return nx < -0.7 ? 'sea' : 'side';
    };
    if (plan.tower) {
      const c = lane.at(middle - 3, side * (front + 4)), [dx, dz] = lane.direction(middle);
      plan.tower = [c.x, c.z, Math.atan2(dz, dx)];
    }
    const built = house(body, detail, ring, plan, { ground: heightAt, fronts });
    // Where sand lies against the walls: before the fronts, and a little way into the alleys
    for (const e of edgesOf(ringOf(ring))) {
      const line = (from, to) => feet.push([[from.x, from.z], [to.x, to.z]]), into = (p, q) => pt(p.x + (q.x - p.x) * Math.min(1, 5 / e.length), p.z + (q.z - p.z) * Math.min(1, 5 / e.length));
      const inFront = (p) => lane.nearest(p.x, p.z).off < front + 0.5;
      if (fronts(e) !== 'side') line(e.a, e.b); else if (inFront(e.a)) line(e.a, into(e.a, e.b)); else if (inFront(e.b)) line(into(e.b, e.a), e.b);
    }
    colliders.push(...built.colliders);
    for (const q of built.shops) {
      shops.push(q);
      const c = boxRing(q.opening.ledge.x, q.opening.ledge.z, q.w.turn, q.opening.w / 2 + 0.35, 0.36);
      colliders.push(outlineCollider(c, q.y - 0.5, q.y + 0.48));
      const half = q.opening.w / 2 + 0.34;
      feet.push([[-half, 0], [-half, 0.6], [-half + 0.12, 0.71], [half - 0.12, 0.71], [half, 0.6], [half, 0]].map(([along, out]) => { const p = q.w.at(q.u + along, out); return [p.x, p.z]; }));
    }
  }
  for (const [side, s0, s1, depth, front] of [[-1, 37, 39.2, 9, 2.05], [-1, 71, 73.2, 13, 2.05], [1, 30.5, 32.6, 8, 2.05], [1, 62.5, 64.8, 9, 2.05], [1, 97, 99, 12, 2.05]]) {
    colliders.push(closing(body, side, s0, s1, depth, front));
  }
  // The lane goes on into the town, but not for us: a gate between two houses
  const end = lane.at(118.5), [ex, ez] = lane.direction(118);
  const gate = boxRing(end.x, end.z, Math.atan2(ex, -ez), WIDTH / 2 + 0.6, 0.3), gy = heightAt(end.x, end.z);
  body.foot = gy;
  body.prism(gate, gy - 0.4, gy + 4.2, look(LIME[0], KIND.plaster, { extra: 0.7 }));
  colliders.push(outlineCollider(gate, gy - 1, gy + 4.2));

  for (const [name, m] of [['LaneWalls', body], ['LaneDetail', detail]]) group.add(meshOf(m, material, name));
  group.add(createDrifts(feet, heightAt, 5, { every: PHONE ? 0.9 : 0.55 }));
  return { group, colliders, shops, outlines };
}

/** A plot cut into houses if it is too big for one */
function parcels(ring, rand) {
  if (ring.length !== 4) return [ring];
  const [a, b, c, d] = ring, n = Math.max(1, Math.round(near2(a, b) / 11.5)), k = Math.max(1, Math.round(near2(b, c) / 11.5));
  if (n * k === 1) return [ring];
  const at = (u, v) => pt((a.x + (b.x - a.x) * u) * (1 - v) + (d.x + (c.x - d.x) * u) * v, (a.z + (b.z - a.z) * u) * (1 - v) + (d.z + (c.z - d.z) * u) * v);
  const cuts = (m) => Array.from({ length: m + 1 }, (_, i) => (i === 0 || i === m ? i / m : (i + (rand() - 0.5) * 0.3) / m)), us = cuts(n), vs = cuts(k), out = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) if (rand() < 0.94) out.push([at(us[i], vs[j]), at(us[i + 1], vs[j]), at(us[i + 1], vs[j + 1]), at(us[i], vs[j + 1])]);
  return out;
}

/** The rest of the town, simply: everything on today's outlines that does not stand in the way of the lane */
function createTown(outlines) {
  const material = periodMaterial(), group = new THREE.Group(), colliders = [], cells = new Map(), rand = mulberry32(5), feet = [], trim = new Masonry({ x: 20, z: 0 });
  group.name = 'Town';
  const xs = LANE.map((p) => p[0]);
  trim.casting = false;
  const free = (ring, c) => {
    if (c.x > Math.min(...xs) - 12 && c.x < 125 && c.z > -100 && c.z < 60) {
      for (const p of [...ring, c]) for (let s = 0; s <= 119; s += 4) if (near2(p, lane.at(s)) < (s < 14 ? 13 : 8.5)) return false;
      for (const o of outlines) {
        const minX = Math.min(...o.map((p) => p.x)), maxX = Math.max(...o.map((p) => p.x)), minZ = Math.min(...o.map((p) => p.z)), maxZ = Math.max(...o.map((p) => p.z));
        if (ring.some((p) => p.x > minX - 1 && p.x < maxX + 1 && p.z > minZ - 1 && p.z < maxZ + 1)) return false;
        const rx = ring.map((p) => p.x), rz = ring.map((p) => p.z);
        if (o.some((p) => p.x > Math.min(...rx) - 1 && p.x < Math.max(...rx) + 1 && p.z > Math.min(...rz) - 1 && p.z < Math.max(...rz) + 1)) return false;
      }
    }
    return inland(c.x, c.z) > 11;
  };
  const kept = [];
  const build = (ring, i) => {
    const c = pt(ring.reduce((sum, p) => sum + p.x, 0) / ring.length, ring.reduce((sum, p) => sum + p.z, 0) / ring.length), away = Math.hypot(c.x - 40, c.z + 12);
    if (!free(ring, c)) return;
    kept.push({ ...c, r: Math.max(...ring.map((p) => near2(p, c))) });
    let nearest = Infinity;
    for (let s = 0; s <= 119; s += 7) nearest = Math.min(nearest, near2(c, lane.at(s)));
    const aside = !PHONE && nearest > 42 && c.x > 12; // (computers: too far from the lane and the beach for their shadows to be seen)
    const size = away < 260 ? 130 : 520, key = `${away < 260 ? 'n' : 'f'}${Math.floor(c.x / size)},${Math.floor(c.z / size)}${aside && away < 88 ? 'a' : ''}`;
    if (!cells.has(key)) cells.set(key, new Masonry({ x: (Math.floor(c.x / size) + 0.5) * size, z: (Math.floor(c.z / size) + 0.5) * size }));
    const m = cells.get(key);
    m.casting = away < 88 && !aside; // (a whole cell of the town throws shadows or none: those further in fall on nothing one sees)
    // The row that looks at the beach is seen from near by: doors, stairs, niches, washing; one of its houses has a wind tower
    const beach = c.x < 40 && c.z > -64 && c.z < 58 && inland(c.x, c.z) < (PHONE ? 33 : 37) && ring.length === 4;
    const collider = plainHouse(m, ring, i + 1, heightAt, away, { beach, tower: beach && Math.hypot(c.x + 7, c.z + 38) < 2, colliders, feet, trim });
    if (away < 150) colliders.push(collider);
    if (rand() < 0.006 && away > 60) windTower(m, c.x, c.z, 0.3, collider.maxY - 0.6, look(LIME[i % 6], KIND.plaster, { extra: 0.5 }), { half: 1.3, height: 4.6, rand });
  };
  // Today's sheds and shop blocks are bigger than any house was: they are cut up into houses of about 11 m
  let count = 0;
  for (const ring of plots()) for (const part of parcels(ring, rand)) build(part, ++count);
  // Near the lane, where the plots of today do not fit, houses fill the ground at random
  for (let u = -8; u < 16; u++) {
    for (let v = -9; v < 9; v++) {
      const x = 45 + u * 11.5 * 0.976 + v * 11.5 * 0.219 + rand() * 2, z = -15 - u * 11.5 * 0.219 + v * 11.5 * 0.976 + rand() * 2, hu = 4 + rand() * 1.4, hv = 4 + rand() * 1.4;
      if (kept.every((k) => Math.hypot(k.x - x, k.z - z) > k.r * 0.85 + Math.max(hu, hv))) build(boxRing(x, z, -0.22 + (rand() - 0.5) * 0.1, hu, hv), ++count);
    }
  }
  for (const [key, m] of cells) group.add(meshOf(m, material, `Town_${key}`));
  if (trim.index.length) group.add(meshOf(trim, material, 'TownTrim'));
  if (feet.length) group.add(createDrifts(feet, heightAt, 9, { much: 3, every: PHONE ? 1.4 : 0.8 }));
  group.add(farLandmarks(material));
  return { group, colliders };
}

/** What stands out over the roofs and across the water */
function farLandmarks(material) {
  const group = new THREE.Group(), white = look(0xe8dfcb, KIND.plaster, { extra: 0.2 }), old = look(0xc2ae8b, KIND.stone, { extra: 0.7 });
  // The minaret of the Siyadi mosque, a plain cone of about 10 m (the mosque was rebuilt in 1910)
  const [mx, mz] = PLACES.siyadiMosque, my = heightAt(mx, mz), mosque = new Masonry({ x: mx, z: mz });
  mosque.foot = my;
  mosque.casting = false;
  mosque.lathe(mx, mz, [[1.7, my], [1.05, my + 8.2], [1.25, my + 8.3], [1.25, my + 8.7], [0.9, my + 8.75], [0.85, my + 9.8], [0.5, my + 10.5], [0, my + 11]], 14, white, { hard: true });
  // The wind tower of Shaikh Isa bin Ali, the ruler
  const [sx, sz] = PLACES.shaikhIsa;
  windTower(mosque, sx, sz, 0.1, heightAt(sx, sz) + 7.5, white, { half: 1.8, height: 6, rand: mulberry32(8) });
  // The fort of Bu Mahir at the end of its spit: a square of low walls with round towers, ruined since 1868. Contemporary
  // accounts do not agree on how many of the towers still stood
  const [fx, fz] = PLACES.buMahir, fy = Math.max(0.6, heightAt(fx, fz)), fort = new Masonry({ x: fx, z: fz });
  fort.foot = fy;
  fort.casting = false;
  const ring = boxRing(fx, fz, 0.2, 13, 13);
  ring.forEach((p, i) => {
    fort.prism(boxRing((p.x + ring[(i + 1) % 4].x) / 2, (p.z + ring[(i + 1) % 4].z) / 2, 0.2 + (i % 2) * Math.PI / 2, 13, 0.6), fy - 1.5, fy + [4.2, 2.6, 3.4, 4.4][i], old);
    fort.lathe(p.x, p.z, [[3.4, fy - 1.5], [2.9, fy + [7.5, 3.4, 5.6, 4.6][i]], [0, fy + [7.5, 3.4, 5.6, 4.6][i]]], 14, old, { hard: true });
  });
  // Manama across the harbour, about 3.5 km off: a low line of houses with date gardens behind it
  const far = new Masonry({ x: -3300, z: 1700 }), rand = mulberry32(77);
  far.casting = false;
  for (let i = 0; i < 260; i++) {
    const t = i / 260, x = -4100 + t * 1500 + rand() * 10, z = 1480 + t * 420 + rand() * 90, h = 5 + rand() * 6;
    far.prism(boxRing(x, z, rand(), 6 + rand() * 9, 5 + rand() * 6), -1, h, white, white);
  }
  const palms = look(0x5a6247, KIND.plain);
  for (let i = 0; i < 420; i++) {
    const t = rand(), x = -5200 + t * 3600, z = 1650 + t * 500 + rand() * 260, h = 9 + rand() * 6;
    far.lathe(x, z, [[2, 1], [6 + rand() * 5, h - (PHONE ? 2 : 3)], ...(PHONE ? [] : [[4, h]]), [0, h + 1.5]], 4, palms);
  }
  far.prism([pt(-6500, 1500), pt(-4100, 1470), pt(-2500, 1900), pt(-2300, 3200), pt(-6500, 3200)], -2, 1.2, look(0xcbb48e, KIND.plain));
  for (const m of [mosque, fort, far]) group.add(meshOf(m, material, 'Far'));
  return group;
}

export { LANE, WIDTH, lane, createLane, createTown };
