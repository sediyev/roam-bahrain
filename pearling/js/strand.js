import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { periodMaterial } from './engine/surfaces.js';
import { mulberry32 } from './engine/random.js';
import { heightAt, inland, shoreX } from './land.js';
import { LANE } from './way.js';
import { PHONE } from './stage.js';

// What lies about on the beach before the lane: shells and weed where the tide left them, pebbles, ends of rope, straw and palm leaf, date
// stones, fish bones, sherds of jars, droppings of donkeys. All of it is one mesh, thick near the ways and thin farther off.

const SHELL = [0xe2d8c6, 0xcfc0a8, 0xb9a48a, 0xd8c3b4, 0xa89c8c], STONE = [0xb0a48e, 0xc2b59c, 0x94897a, 0xd0c4aa], WEED = [0x3a3320, 0x4b3f24, 0x2d2a1c], STRAW = [0xc9ab6a, 0xb39657, 0xd8c288];

/** One half of a shell or a flat stone: a low cap of n corners, tilted */
function cap(m, x, y, z, r, high, n, turn, s, long = 1, tilt = 0) {
  const c = Math.cos(turn), e = Math.sin(turn), rows = PHONE || r < 0.026 ? [[1, -0.004, 0.55, 0.83]] : [[1, -0.004, 0.75, 0.66], [0.68, high * 0.78, 0.45, 0.89]], own = Math.sin(turn * 37) * 0.18, rings = rows.map(([wide, up, out, high2]) => Array.from({ length: n }, (_, k) => {
    const a = k / n * Math.PI * 2, q = 1 + own * Math.sin(a * 2 + turn) + 0.09 * Math.sin(a * 3 + turn * 5), u = Math.cos(a) * r * long * wide * q, v = Math.sin(a) * r * wide * q;
    return m.vertex([x + u * c - v * e, y + up + tilt * v, z + u * e + v * c], [(Math.cos(a) * c - Math.sin(a) * e) * out, high2, (Math.cos(a) * e + Math.sin(a) * c) * out], s, k / n * r * 6, wide * r);
  }));
  const top = m.vertex([x, y + high * (PHONE ? 0.7 : 1), z], [0, 1, 0], s, r * 3, 0), last = rings.at(-1);
  if (rings.length > 1) for (let k = 0; k < n; k++) { const j = (k + 1) % n; m.triangle(rings[0][k], rings[1][k], rings[1][j]); m.triangle(rings[0][k], rings[1][j], rings[0][j]); }
  for (let k = 0; k < n; k++) m.triangle(last[k], top, last[(k + 1) % n]);
}

/** A leaf, a straw or a strand of weed: a narrow strip along points that lie on the sand */
function strip(m, points, wide, s) {
  let before = null;
  points.forEach(([x, y, z], i) => {
    const [ax, , az] = points[Math.max(0, i - 1)], [bx, , bz] = points[Math.min(points.length - 1, i + 1)], l = Math.hypot(bx - ax, bz - az) || 1, w = wide * (i && i < points.length - 1 ? 0.5 : 0.22), nx = -(bz - az) / l * w, nz = (bx - ax) / l * w;
    const p = m.vertex([x + nx, y, z + nz], [nx / w * 0.4, 0.9, nz / w * 0.4], s, 0, i * 0.1), q = m.vertex([x - nx, y, z - nz], [-nx / w * 0.4, 0.9, -nz / w * 0.4], s, wide, i * 0.1);
    if (before) { m.triangle(before[0], q, before[1]); m.triangle(before[0], p, q); }
    before = [p, q];
  });
}

export function createStrand() {
  const rand = mulberry32(1337), m = new Masonry({ x: -4, z: 5 }), pick = (list) => list[Math.floor(rand() * list.length)], much = PHONE ? 0.4 : 1;
  m.casting = false;
  const [[ax, az], [bx, bz]] = LANE;
  /** A place on the beach: `from` .. `to` metres up from the edge of the water, more of them near the end of the lane */
  const place = (from, to) => {
    const near = rand(), z = 3 + (rand() - 0.5) * (near < 0.7 ? 34 : 92), x = shoreX(z) + from + (to - from) * rand();
    return [x, z];
  };
  const land = (x, z) => heightAt(x, z) + 0.004, free = (x, z) => inland(x, z) > 0.3 && !(x > -1 && z > -26 && z < -2) && !(x > 2 && z > 1 && z < 12); // (not inside the two houses at the end of the lane)
  const many = (n, from, to, make) => { for (let i = 0; i < n * much; i++) { const [x, z] = place(from, to); if (free(x, z)) make(x, land(x, z), z); } };
  // The two lines of the tide: the last one, and the higher one of the last spring tide
  for (const [n, from, to] of [[300, 2.4, 4.6], [340, 6.0, 8.6]]) {
    many(n, from, to, (x, y, z) => cap(m, x, y, z, 0.015 + rand() * rand() * 0.045, 0.005 + rand() * 0.011, PHONE ? 4 : 5, rand() * 6, look(pick(SHELL), KIND.plain, { extra: 0.35 }), 1.1 + rand() * 0.5, (rand() - 0.5) * 0.5));
    many(n * (PHONE ? 0.24 : 0.7), from + 0.5, to - 0.7, (x, y, z) => { // a tangle of weed, dried flat, drawn out along the line the water stopped at
      const wide = 0.05 + rand() * 0.16;
      if (!PHONE) for (let k = 0; k < 2; k++) cap(m, x + (rand() - 0.5) * wide, y - 0.003, z + (rand() - 0.5) * wide * 1.6, wide * (0.2 + rand() * 0.25), 0.009, 7, 1.4 + (rand() - 0.5), look(pick(WEED), KIND.plain, { extra: 0.1 }), 1.7);
      const bits = PHONE ? 4 : 9, steps = PHONE ? 3 : 4;
      for (let k = 0; k < bits; k++) {
        const s = look(pick(WEED), KIND.plain, { extra: 0.2 }), l = wide * (0.5 + rand() * 0.9), curl = (rand() - 0.5) * 16, points = [];
        let a = 1.4 + (rand() - 0.5) * 2.4, u = x + (rand() - 0.5) * wide * 0.7, v = z + (rand() - 0.5) * wide * 1.8;
        for (let i = 0; i <= steps; i++) { points.push([u, y + 0.002 + Math.sin(i / steps * Math.PI) * rand() * 0.012, v]); u += Math.cos(a) * l / steps; v += Math.sin(a) * l / steps; a += curl * l / steps * (0.5 + rand()); }
        strip(m, points, 0.003 + rand() ** 2 * 0.008, s);
      }
    });
  }
  many(280, 2.5, 20, (x, y, z) => cap(m, x, y - 0.004, z, 0.015 + rand() ** 3 * 0.075, 0.01 + rand() * 0.024, PHONE ? 5 : 7, rand() * 6, look(pick(STONE), KIND.plain, { extra: 0.05 }), 1 + rand() * 0.6));
  many(330, 7, 21, (x, y, z) => { // straw and bits of palm leaf
    const a = rand() * 6.28, l = 0.05 + rand() ** 2 * 0.26, bend = (rand() - 0.5) * 0.4;
    strip(m, [[x, y + 0.004, z], [x + Math.cos(a) * l * 0.5, y + 0.012, z + Math.sin(a) * l * 0.5], [x + Math.cos(a + bend) * l, y + 0.004, z + Math.sin(a + bend) * l]], 0.006 + rand() * 0.012, look(pick(STRAW), KIND.plain, { extra: 0.2 }));
  });
  for (let i = 0; i < 900 * much; i++) { // trodden straw and fodder where the animals are tied up, before the lane
    const a = rand() * 6.28, r = 7.5 * Math.sqrt(rand()) * rand() ** 0.3, x = -8.5 + Math.cos(a) * r, z = 1 + Math.sin(a) * r * 1.4, b = rand() * 6.28, l = 0.03 + rand() ** 2 * 0.2;
    if (free(x, z)) strip(m, [[x, land(x, z) + 0.003, z], [x + Math.cos(b) * l, land(x, z) + 0.004 + rand() * 0.01, z + Math.sin(b) * l]], 0.005 + rand() * 0.008, look(pick(STRAW), KIND.plain, { extra: 0.2 }));
  }
  many(120, 6, 20, (x, y, z) => { // date stones, spat out in twos and threes
    for (let k = 0; k < 2; k++) cap(m, x + rand() * 0.12, y, z + rand() * 0.12, 0.0045, 0.006, 4, rand() * 6, look(0x7a5a38, KIND.plain, { extra: 0.5 }), 2.2);
  });
  many(26, 5, 18, (x, y, z) => { // sherds of water jars
    for (let k = 0; k < 3; k++) cap(m, x + (rand() - 0.5) * 0.3, y, z + (rand() - 0.5) * 0.3, 0.025 + rand() * 0.035, 0.012 + rand() * 0.02, 5, rand() * 6, look(0xb0805a, KIND.clay, { extra: 0.1 }), 1.3, (rand() - 0.5) * 0.6);
  });
  many(30, 4, 19, (x, y, z) => { // ends of rope, thrown away
    const a = rand() * 6.28, l = 0.25 + rand() * 0.6, bend = (rand() - 0.5) * 7, r = 0.007 + rand() * 0.006, points = [];
    let px = x, pz = z;
    for (let k = 0, n = PHONE ? 4 : 6; k <= n; k++) { points.push([px, heightAt(px, pz) + r, pz]); px += Math.cos(a + bend * k / n) * l / n; pz += Math.sin(a + bend * k / n) * l / n; }
    m.tube(points, r, PHONE ? 3 : 5, look(0x8b7046, KIND.rope, { extra: 0.2 }), { caps: false });
  });
  many(16, 3, 15, (x, y, z) => { // the backbone of a fish
    const a = rand() * 6.28, c = Math.cos(a), s = Math.sin(a), l = 0.1 + rand() * 0.16, bone = look(0xe6decb, KIND.plain, { extra: 0.4 });
    strip(m, [[x, y + 0.006, z], [x + c * l * 0.5, y + 0.012, z + s * l * 0.5], [x + c * l, y + 0.005, z + s * l]], 0.007, bone);
    for (let k = 1; k < (PHONE ? 4 : 7); k++) { const t = k / 7 * l, w = 0.03 * (1.15 - k / 7); strip(m, [[x + c * t - s * w, y + 0.003, z + s * t + c * w], [x + c * t, y + 0.012, z + s * t], [x + c * t + s * w, y + 0.003, z + s * t - c * w]], 0.004, bone); }
    cap(m, x - c * 0.02, y, z - s * 0.02, 0.018, 0.016, 5, a, bone, 1.6);
  });
  for (let i = 0; i < (PHONE ? 9 : 18); i++) { // droppings, along the way the donkeys go
    const t = -0.5 + rand() * 1.4, x = ax + (bx - ax) * t + (rand() - 0.5) * 5, z = az + (bz - az) * t + (rand() - 0.5) * 9;
    if (!free(x, z) || inland(x, z) < 6) continue;
    for (let k = 0, n = 3 + Math.floor(rand() * 5); k < n; k++) { const u = x + (rand() - 0.5) * 0.24, v = z + (rand() - 0.5) * 0.24; cap(m, u, land(u, v), v, 0.024, 0.03, 5, rand() * 6, look(rand() < 0.5 ? 0x6d5a3a : 0x55452d, KIND.plain, { extra: 0 }), 1.35); }
  }
  const mesh = meshOf(m, periodMaterial(), 'Strand');
  mesh.castShadow = false;
  return mesh;
}
