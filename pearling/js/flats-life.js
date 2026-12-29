import * as THREE from 'three/webgpu';
import { abs, attribute, cameraPosition, cos, float, max, mix, normalize, positionLocal, positionWorld, sin, smoothstep, uv, vec2, vec3 } from 'three/tsl';
import { KIND, Masonry, boxRing, lerp, look, meshOf, outlineCollider, pt, roundCollider, wallCollider } from './engine/shapes.js';
import { skyUniforms, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { smooth } from './land.js';
import { FORT, SPRING, bed, mirrorMaterial, noise, tide } from './flats.js';
import { fence, hut } from './props.js';
import { PHONE } from './stage.js';

// What stands and lives on the flat: the ruined fort, the fish trap, the spring, birds, and the water splashing from under feet and
// hooves. js/chapters/crossing.js puts people, animals and boats to them.

const TAU = Math.PI * 2, UP = new THREE.Vector3(0, 1, 0);

/** A stone of about s metres as it lies on the sand */
function stone(m, x, z, y, s, turn, style, seed) {
  const n = 7, c = Math.cos(turn), d = Math.sin(turn);
  m.foot = y - 3;
  m.skin([[1, -0.3], [1.08, 0.12], [0.86, 0.48], [0.4, 0.6], [0.03, 0.62]].map(([q, up], row) => Array.from({ length: n + 1 }, (_, j) => {
    const b = (j % n) / n * TAU, w = s * q * (0.6 + 0.8 * noise(Math.sin(b) * 1.8 + seed * 3.7 + row * 0.4, Math.cos(b) * 1.8 + seed)), u = Math.sin(b) * w * 1.35, v = Math.cos(b) * w;
    return [x + u * c - v * d, y + up * s, z + u * d + v * c];
  })), style, { closed: true });
}

// ---- The fort ----

/**
 * The fort of Bu Mahir, ruined since the bombardment of 1868: a square of about 26 m with a round tower at each corner, its walls
 * low and breached. How much stood in 1912 is not known in detail; which walls are whole here is a guess, except that the outline
 * is that of farLandmarks() in lane.js, which this one takes the place of.
 */
function fort(m) {
  const rand = mulberry32(1868), colliders = [], y0 = 0.95, coat = (extra) => look(0xc9b793, KIND.plaster, { extra }), bare = look(0xb39f7b, KIND.stone, { extra: 0.8 });
  const inside = look(0xb9a683, KIND.plaster, { extra: 0.9, shade: 0.8 }), ring = boxRing(FORT.x, FORT.z, FORT.turn, 13, 13), high = [4.2, 2.6, 3.4, 4.4];
  m.foot = y0;
  const ragged = (s, salt) => (noise(s * 0.55 + salt * 7, salt * 3) - 0.5) * 1.1 + (noise(s * 2.1 + salt, 5 + salt) - 0.5) * 0.5;
  // How much of each wall has gone: [from, to (m along it), down to]
  const BREACH = [[[19.5, 22.5, 1.5]], [[7, 15.5, 0.55], [18, 21, 1.4]], [[4, 6.5, 1.2], [14, 21.5, 0.35]], [[9, 13, 1.7]]];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % 4], l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l, nx = dz, nz = -dx, thick = 1.05, gate = i === 0;
    const top = (s) => {
      let h = high[i] + Math.min(0, ragged(s, i + 1) * (i === 0 || i === 3 ? 0.9 : 1.6));
      for (const [from, to, down] of BREACH[i]) h = lerp(down + 0.5 * noise(s * 1.7, i + 9), h, 1 - smooth(from - 1.6, from + 0.8, s) * (1 - smooth(to - 0.8, to + 1.6, s)));
      return h;
    };
    const at = (s, out) => pt(a.x + dx * s + nx * out, a.z + dz * s + nz * out), n = 34, from = gate ? [0, 10.4, 15.6, l] : [0, l];
    for (let part = 0; part < from.length; part += 2) {
      const [s0, s1] = [from[part], from[part + 1]], k = Math.max(2, Math.round((s1 - s0) / l * n));
      let start = null;
      for (let j = 0; j < k; j++) {
        const u = lerp(s0, s1, j / k), v = lerp(s0, s1, (j + 1) / k), hu = y0 + top(u), hv = y0 + top(v), worn = Math.min(top(u), top(v)) < high[i] * 0.62;
        m.wall(at(u, 0.5), at(v, 0.5), y0 - 1.2, [hu, hv], coat(worn ? 0.98 : 0.74), { from: u, lean: 0.035 });
        m.wall(at(u, 0.5 - thick), at(v, 0.5 - thick), y0 - 1.2, [hu - 0.12, hv - 0.12], inside, { from: u, back: true });
        m.face3([[at(u, 0.5).x, hu, at(u, 0.5).z], [at(v, 0.5).x, hv, at(v, 0.5).z], [at(v, 0.5 - thick).x, hv - 0.12, at(v, 0.5 - thick).z], [at(u, 0.5 - thick).x, hu - 0.12, at(u, 0.5 - thick).z]], [0, 1, 0], bare,
          [[u, 0], [v, 0], [v, thick], [u, thick]]);
        start ??= u;
        // (one collider for each stretch that is too high to step over)
        const over = Math.min(top(u), top(v)) > 0.7;
        if (over && j + 1 < k) continue;
        if (v - start > 0.5) colliders.push(wallCollider(at(start, 0.5), at(over ? v : u, 0.5), thick, y0 - 1, y0 + high[i]));
        start = over ? null : v;
      }
      for (const [s, back] of [[s0, true], [s1, false]]) if (gate && s > 1 && s < l - 1) m.wall(at(s, 0.5), at(s, 0.5 - thick), y0 - 1, [y0 + top(s), y0 + top(s) - 0.12], bare, { back });
    }
    if (gate) {
      // The gate house, its arch open to the court
      const g0 = at(10.4, 1.15), g1 = at(15.6, 1.15), up = [y0 + 5.0, y0 + 4.7], open = { at: 2.6, w: 2.1, spring: y0 + 1.9, rise: 0.75, kind: 'pointed', depth: 2.4, sides: inside };
      m.facade(g0, g1, y0 - 0.1, up[1], [open], coat(0.72));
      m.facade(at(10.4, -1.25), at(15.6, -1.25), y0 - 0.1, up[1], [{ ...open, depth: 0.02 }], inside, { back: true });
      for (const [s, back] of [[10.4, true], [15.6, false]]) m.wall(at(s, 1.15), at(s, -1.25), y0 - 0.5, up[1], coat(0.8), { back });
      m.flat([g0, g1, at(15.6, -1.25), at(10.4, -1.25)], up[1], bare);
      m.merlons(at(10.5, 1.15), at(13.8, 1.15), up[1] - 0.02, { pitch: 0.9, width: 0.72, height: 0.6, thick: 0.4, shape: 'round' }, coat(0.8));
      for (const [s, w] of [[11, 1.2], [15, 1.2]]) colliders.push(outlineCollider(boxRing(at(s, 0).x, at(s, 0).z, FORT.turn, w / 2, 1.2), y0 - 1, y0 + 5));
    }
    if (i === 3) m.merlons(at(15, 0.5), at(22, 0.5), [y0 + top(15) - 0.3, y0 + top(22) - 0.3], { pitch: 0.95, width: 0.75, height: 0.75, thick: 0.4, shape: 'round' }, coat(0.8));
  });
  // The towers: [height, how much of it has slid down, on which side]
  ring.forEach((c, i) => {
    const [h, fall, side] = [[7.5, 1.1, 2.2], [3.4, 2.2, 0.6], [5.6, 2.6, 4.4], [4.6, 1.5, 5.6]][i], n = 26, rows = 9, thick = 0.95;
    const top = (a) => y0 + h - fall * smooth(0.2, 1, 0.5 + 0.5 * Math.cos(a - side)) - (noise(a * 2.3 + i * 9, i) - 0.5) * 0.7, r = (y) => 3.45 - 0.5 * smooth(-0.2, 1, (y - y0) / h) + 0.05 * Math.sin(y * 2.3 + i);
    const P = (a, y, inner = 0) => [c.x + Math.sin(a) * (r(y) - inner), y, c.z + Math.cos(a) * (r(y) - inner)], turn = (j) => j / n * TAU;
    const line = (q, inner) => Array.from({ length: n + 1 }, (_, j) => { const a = turn(j % n); return P(a, lerp(y0 - 1.3, top(a), q), inner); }), round = (i2, j) => [turn(j) * 3.1, i2 / rows * (h + 1.3)];
    m.skin(Array.from({ length: rows + 1 }, (_, q) => line(q / rows, 0)), coat(i === 1 || i === 2 ? 0.92 : 0.7), { closed: true, at: round });
    m.skin(Array.from({ length: 4 }, (_, q) => line(1 - q / 3 * 0.75, thick)), inside, { closed: true, at: round });
    m.skin([line(1, 0), line(1, thick)], bare, { closed: true, at: (q, j) => [turn(j) * 3.1, q * thick] });
    m.lathe(c.x, c.z, [[r(y0 + h * 0.45) - 0.4, y0 + h * 0.45], [0, y0 + h * 0.5]], 12, look(0xa8946f, KIND.stone, { extra: 0.9, shade: 0.45 }), { hard: true }); // what has fallen into it
    for (let k = 0; k < 5; k++) {
      const a = k * 1.25 + i, y = y0 + h * 0.55;
      if (y > top(a) - 0.6) continue;
      const q = P(a, y, -0.02), t = [Math.cos(a), 0, -Math.sin(a)], w = 0.09; // loopholes
      m.face3([[q[0] - t[0] * w, y - 0.3, q[2] - t[2] * w], [q[0] + t[0] * w, y - 0.3, q[2] + t[2] * w], [q[0] + t[0] * w, y + 0.3, q[2] + t[2] * w], [q[0] - t[0] * w, y + 0.3, q[2] - t[2] * w]], [Math.sin(a), 0, Math.cos(a)], look(0x2a2118, KIND.dark));
    }
    colliders.push(roundCollider(c.x, c.z, 3.4, y0 - 1, y0 + h));
  });
  // What came down lies at the foot of it
  const heap = (x, z, r, h, seed) => {
    const n = 12, rows = [1, 0.72, 0.42, 0.12].map((q) => Array.from({ length: n + 1 }, (_, j) => {
      const a = (j % n) / n * TAU, k = r * q * (0.8 + 0.45 * noise(Math.cos(a) * 1.5 + seed, Math.sin(a) * 1.5 + seed)), X = x + Math.sin(a) * k, Z = z + Math.cos(a) * k;
      return [X, bed(X, Z) - 0.05 + h * (1 - q) * (0.75 + 0.5 * noise(a * 2 + seed, q * 5)), Z];
    }));
    m.skin(rows, bare, { closed: true });
  };
  const [A, B, C, D] = ring, along = (p, q, t, out) => { const l = Math.hypot(q.x - p.x, q.z - p.z); return [lerp(p.x, q.x, t) + (q.z - p.z) / l * out, lerp(p.z, q.z, t) - (q.x - p.x) / l * out]; };
  [[A, B, 0.8, 1.2, 1.9, 0.9], [B, C, 0.42, 0.9, 3.4, 1.0], [B, C, 0.75, 1.3, 1.8, 0.6], [C, D, 0.2, 1, 1.9, 0.7], [C, D, 0.68, 0.8, 3.6, 0.9], [D, A, 0.42, 1.3, 2.2, 0.8]].forEach(([p, q, t, out, r, h], i) => heap(...along(p, q, t, out), r, h, i * 3.3 + 1));
  for (let i = 0; i < (PHONE ? 60 : 120); i++) {
    const t = rand() * 4, side = Math.floor(t), [x, z] = along(ring[side], ring[(side + 1) % 4], t - side, 0.8 + rand() * rand() * 7), s = 0.08 + rand() * rand() * 0.34;
    stone(m, x, z, bed(x, z) - s * 0.1, s, rand() * 3, bare, i);
  }
  m.foot = y0;
  // Two low walls of rooms in the court
  for (const [u, v, turn, l, h] of [[-5.5, 3, 0, 4.2, 1.6], [4.5, 5.2, Math.PI / 2, 3.4, 1.1]]) {
    const c = Math.cos(FORT.turn), d = Math.sin(FORT.turn);
    m.box(FORT.x + u * c - v * d, FORT.z + u * d + v * c, FORT.turn + turn, l, 0.35, y0 - 0.5, y0 + h, coat(0.95), { top: bare });
  }
  return colliders;
}

// ---- The fish trap ----

const TRAP = { x: 262, z: 528, turn: 2.95 }; // the middle of its heart; its point looks out to sea
/**
 * A hadra: fences of palm ribs on the flat that the fish follow when the water falls, along a leader into a heart-shaped yard and from
 * there into a chamber at its point. The form is that of the traps still set off Bahrain. Lorimer names them among the island's fisheries.
 */
function trap(m) {
  const rand = mulberry32(33), c = Math.cos(TRAP.turn), d = Math.sin(TRAP.turn), at = (u, v) => [TRAP.x + u * c - v * d, TRAP.z + u * d + v * c], colliders = [];
  const heart = (e) => [[-1.5, 1.4], [-4.6, 2.2], [-6.4, 4.4], [-5.9, 7.2], [-3.1, 8.9], [0.8, 8.6], [4.6, 6.4], [7.8, 3.4], [9.8, 0.9]].map(([u, v]) => at(u, v * e));
  const room = Array.from({ length: 15 }, (_, i) => { const a = Math.PI + 0.42 + i / 14 * (TAU - 0.84); return at(12.4 + Math.cos(a) * 2.7, Math.sin(a) * 2.7); });
  const lines = [heart(1), heart(-1), room, [at(-3.2, 0), at(-15, 0.7), at(-29, -0.8), at(-43, 0.6)]];
  lines.forEach((points, which) => {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, 0, z))), l = curve.getLength(), n = Math.round(l / (PHONE ? 0.2 : 0.13)), all = curve.getSpacedPoints(n);
    const tall = which === 3 ? 1.35 : 1.75;
    all.forEach((p, i) => {
      if (rand() < 0.06) return;
      const post = i % (PHONE ? 11 : 17) === 0, y = bed(p.x, p.z), h = tall * (post ? 1.12 : 0.8 + rand() * 0.26), lx = (rand() - 0.5) * 0.16, lz = (rand() - 0.5) * 0.16, r = post ? 0.03 : 0.011 + rand() * 0.006;
      m.foot = y;
      const s = look([0x8d7650, 0x7c6846, 0x9b8560, 0x6d5b40][Math.floor(rand() * 4)], KIND.pole, { extra: 0.5 });
      m.tube([[p.x, y - 0.2, p.z], [p.x + lx, y + h, p.z + lz]], (t) => r * (1.15 - 0.5 * t), post ? 5 : 3, s, { caps: false });
    });
    const twine = look(0x6f5a3b, KIND.pole, { extra: 0.6 });
    for (const up of [0.4, 0.82]) {
      const some = curve.getSpacedPoints(Math.round(l / 0.9));
      m.tube(some.map((p, i) => [p.x + (rand() - 0.5) * 0.03, bed(p.x, p.z) + tall * up + Math.sin(i * 1.3) * 0.03, p.z + (rand() - 0.5) * 0.03]), 0.014, 4, twine, { caps: false });
    }
    const way = curve.getSpacedPoints(Math.max(3, Math.round(l / 3)));
    for (let i = 0; i + 1 < way.length; i++) colliders.push(wallCollider(way[i], way[i + 1], 0.12, -1, 1));
  });
  return colliders;
}

// ---- The spring ----

/** Fresh water that wells up through the sea bed inside a ring of stones; there were many around Bahrain, and the town drank from some of them */
function spring(m) {
  const rand = mulberry32(7), { x, z, r } = SPRING;
  for (let i = 0; i < 34; i++) {
    const row = i < 20 ? 0 : 1, a = (row ? i - 20 : i) / (row ? 14 : 20) * TAU + rand() * 0.2;
    if (Math.abs(a - 1.1) < 0.35) continue; // (where the water runs off)
    const k = r + 0.12 + row * 0.1 + rand() * 0.22, X = x + Math.sin(a) * k, Z = z + Math.cos(a) * k;
    stone(m, X, Z, bed(X, Z) + row * 0.13, 0.13 + rand() * 0.12, rand() * 3, look([0x7a6c55, 0x5f553f, 0x877759][i % 3], KIND.stone, { extra: 0.85, shade: 0.8 }), i);
  }
}

/** A goat skin lying full of water or nearly, its neck tied: at { x, y, z, turn } */
function waterSkin(m, { x, y, z, turn = 0 }, { full = 1, seed = 1 } = {}) {
  const c = Math.cos(turn), d = Math.sin(turn), n = 9, hide = look([0x33241a, 0x45301f, 0x2b2019][seed % 3], KIND.plain, { extra: 0.55 });
  const put = (u, up, v) => [x + u * c - v * d, y + up, z + u * d + v * c];
  m.foot = y;
  m.skin([-0.42, -0.36, -0.22, 0, 0.2, 0.32, 0.4, 0.47].map((u, i) => {
    const w = [0.02, 0.1, 0.17, 0.185, 0.15, 0.08, 0.035, 0.03][i];
    return Array.from({ length: n + 1 }, (_, j) => { const a = -(j % n) / n * TAU; return put(u, w * (0.72 * full + 0.62 * full * Math.sin(a)), Math.cos(a) * w * (1.3 - 0.2 * full)); });
  }), hide, { closed: true });
  for (const [u, v] of [[-0.26, 0.15], [-0.26, -0.15], [0.2, 0.13], [0.2, -0.13]]) m.tube([put(u, 0.06, v), put(u * 1.25, 0.02, v * 1.7)], (t) => 0.028 - 0.014 * t, 4, hide); // the legs, tied off
}

// ---- The village ----

// Lorimer counts some 500 houses and huts on Halat Abu Mahur, as he calls the spit, an island at high water. Most were huts of palm branches
const HUTS = [
  [406.4, 897, -1.45], [407.6, 908.6, -1.7], [404.6, 921.4, -1.9], [402.8, 884.6, -1.2],
  [409.5, 891.2, -1.35], [414.4, 908.6, -1.6], [412.6, 903.0, -1.5], [417.7, 915.9, -1.75], [410.2, 916.8, -1.85], [412.5, 925.7, -1.8], [406.8, 929.6, -2.0], [418.7, 929.2, -1.7], [414.1, 935.4, -1.9], [421.4, 922.4, -1.5],
  [411.2, 876.4, -1.1], [416.2, 872.5, -1.2], [417.4, 879.8, -1.4], [417.9, 865.4, -1.0], [422.9, 869.6, -1.3], [424.4, 861.7, -1.2], [422.8, 853.9, -1.1], [429.4, 856.3, -1.3], [428.2, 844.5, -1.0], [423.8, 877.8, -1.5],
  [426.1, 904.6, -1.4], [421.7, 911.2, -1.6], [429.3, 911.2, -1.5], [426.8, 917.3, -1.7], [425.1, 934.4, -1.8], [434.2, 850.4, -1.2], [431.0, 836.2, -1.0]
];
const FENCES = [[409.2, 899.8, 0.15], [410.0, 905.4, 1.62], [411.4, 912.6, 0.1], [408.2, 924.2, 0.2], [413.4, 919.8, 1.5], [413.6, 881.8, 0.25], [411.6, 870.6, 0.5], [419.6, 903.4, 1.6], [420.2, 933.0, 0.1], [418.6, 859.0, 0.4]];

/** The huts behind the landing, few shapes many times over, and doors and shutters for the stone houses that look this way */
function village(material) {
  const group = new THREE.Group(), n = PHONE ? 20 : HUTS.length, kinds = [[4.6, 3.1, 82], [4.1, 3, 85], [5, 3.3, 88]], colliders = [];
  const many = (name, places, build) => {
    const m = new Masonry({ x: 0, z: 0 });
    build(m);
    const mesh = new THREE.InstancedMesh(m.geometry(), material, places.length);
    places.forEach(([x, z, turn], i) => mesh.setMatrixAt(i, _m.compose(_p.set(x, bed(x, z) - 0.04, z), _q.setFromAxisAngle(UP, turn), _one.set(1, 0.95 + 0.1 * noise(i * 3.1, 2.2), 1))));
    Object.assign(mesh, { name, castShadow: !PHONE, receiveShadow: true });
    mesh.computeBoundingSphere();
    group.add(mesh);
  };
  kinds.forEach(([w, d, seed], k) => {
    const places = HUTS.slice(0, n).filter((_, i) => i % 3 === k);
    many(`Huts${k}`, places, (m) => hut(m, { x: 0, y: 0, z: 0, turn: 0 }, { w, d, seed }));
    for (const [x, z, turn] of places) colliders.push(outlineCollider(boxRing(x, z, -turn, w / 2 + 0.15, d / 2 + 0.15), bed(x, z) - 1, bed(x, z) + 2.3));
  });
  many('Fences', FENCES, (m) => fence(m, { x: -2.9, y: 0, z: 0 }, { x: 2.9, y: 0, z: 0 }, { h: 1.75, seed: 6 }));
  for (const [x, z, turn] of FENCES) { const c = Math.cos(turn) * 2.9, d = -Math.sin(turn) * 2.9; colliders.push(wallCollider(pt(x - c, z - d), pt(x + c, z + d), 0.2, bed(x, z) - 1, bed(x, z) + 1.7)); }

  // [from, to, door at (m along)]: the walls of the town's plots (plots.js) that one sees from the water
  const m = new Masonry({ x: 425, z: 890 }), wood = look(0x5b432c, KIND.wood, { extra: 0.5 }), dark = look(0x231b13, KIND.dark), rim = look(0xd6c7a6, KIND.plaster, { extra: 0.4 });
  for (const [a, b, door] of [[pt(414, 898.5), pt(412, 885), 5.2], [pt(446.5, 893.5), pt(414, 898.5), 24.5], [pt(412, 885), pt(432, 882), 6.6], [pt(442.5, 924), pt(440.5, 943), 8], [pt(412, 967), pt(409, 958), 4.2], [pt(409, 958), pt(423.5, 952.5), 6]]) {
    const l = Math.hypot(b.x - a.x, b.z - a.z), dx = (b.x - a.x) / l, dz = (b.z - a.z) / l, nx = dz, nz = -dx, at = (s, out) => pt(a.x + dx * s + nx * out, a.z + dz * s + nz * out), turn = Math.atan2(dz, dx);
    const plate = (s, w, y0, y1, out, style) => { const c = at(s, out / 2); m.box(c.x, c.z, turn, w / 2, out / 2, y0, y1, style, { top: style }); };
    const y = bed(at(door, 0.3).x, at(door, 0.3).z);
    m.foot = y;
    plate(door, 1.5, y - 0.3, y + 2.3, 0.07, rim);
    plate(door, 1.12, y - 0.2, y + 2.05, 0.1, wood);
    plate(door, 0.05, y - 0.2, y + 2.05, 0.13, dark);
    for (let s = 2; s < l - 1.5; s += 2.9) {
      if (Math.abs(s - door) < 1.5) continue;
      plate(s, 0.62, y + 2.35, y + 3.25, 0.05, rim);
      plate(s, 0.36, y + 2.48, y + 3.12, 0.07, dark);
    }
    for (let s = 1; s < l; s += 5.2) { const p = at(s, 0), q = at(s, 0.75); m.tube([[p.x, y + 3.55, p.z], [q.x, y + 3.42, q.z]], 0.06, 5, wood); }
  }
  group.add(meshOf(m, material, 'Doors'));
  return { group, colliders };
}

// ---- Birds ----

const _color = new THREE.Color();
/** Builds small animals from tubes and thin plates, with a colour at each corner and how far out on a wing it is */
class Shape {
  constructor() { Object.assign(this, { position: [], normal: [], tint: [], flap: [], index: [] }); }

  corner(p, n, hex, flap = 0) {
    this.position.push(...p);
    this.normal.push(...n);
    _color.setHex(hex);
    this.tint.push(_color.r, _color.g, _color.b);
    this.flap.push(flap);
    return this.flap.length - 1;
  }

  /** rings: [[z, y, half width, half height] ...]; paint(up: -1 below .. 1 above, t: 0 .. 1 along it) => colour */
  body(rings, sides, paint, x = 0) {
    const rows = rings.map(([z, y, w, h = w], i) => Array.from({ length: sides + 1 }, (_, j) => {
      const a = j / sides * TAU, before = rings[Math.max(0, i - 1)], after = rings[Math.min(rings.length - 1, i + 1)], run = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1;
      const dz = (after[0] - before[0]) / run, dy = (after[1] - before[1]) / run, c = Math.cos(a), s = Math.sin(a);
      return this.corner([x + s * w, y + c * h * dz, z - c * h * dy], [s, c * dz, -c * dy], paint(c * dz - 0 * dy, i / (rings.length - 1)));
    }));
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < sides; j++) this.index.push(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j], rows[i + 1][j + 1], rows[i][j + 1]);
  }

  /** A pair of wings from strips [[span, z at the front, z at the back, y, colour in front, colour behind] ...] */
  wings(strips) {
    for (const e of [1, -1]) {
      for (const up of [1, -1]) {
        const at = strips.map(([x, front, back, y, one, two]) => [this.corner([x * e, y + up * 0.002, front], [0, up, 0], one, x), this.corner([x * e, y + up * 0.002, (front + back) / 2], [0, up, 0], two, x), this.corner([x * e, y + up * 0.002, back], [0, up, 0], two, x)]);
        for (let i = 0; i + 1 < at.length; i++) {
          for (let k = 0; k < 2; k++) {
            const [a, b, c, d] = [at[i][k], at[i][k + 1], at[i + 1][k + 1], at[i + 1][k]];
            if (e * up > 0) this.index.push(a, d, c, a, c, b); else this.index.push(a, c, d, a, b, c);
          }
        }
      }
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('aTone', new THREE.Float32BufferAttribute(this.tint, 3));
    g.setAttribute('aFlap', new THREE.Float32BufferAttribute(this.flap, 1));
    g.setIndex(this.index);
    return g;
  }
}

// Metres, the bird looking along +z with its feet at the origin. Each kind on the ground (one or two ways) and in the air
const KINDS = {
  // Small waders in winter dress stay on the Gulf's flats into May: grey-brown above, white below
  wader: {
    ground: [(s) => {
      const paint = (up, t) => (up < -0.1 ? 0xe9e2d5 : t > 0.8 ? 0x8d7d69 : 0x7a6a57);
      s.body([[-0.1, 0.098, 0.004], [-0.07, 0.104, 0.018, 0.014], [-0.03, 0.108, 0.031, 0.03], [0.015, 0.114, 0.034, 0.035], [0.045, 0.128, 0.024, 0.026], [0.056, 0.15, 0.016, 0.018], [0.066, 0.163, 0.017, 0.017], [0.083, 0.161, 0.009, 0.009]], 6, paint);
      s.body([[0.08, 0.16, 0.005], [0.115, 0.151, 0.002]], 3, () => 0x1f1a16);
      for (const e of [-1, 1]) s.body([[0.006, 0.085, 0.0035], [-0.004, 0.045, 0.003], [0.004, 0, 0.003]], 3, () => 0x2b2722, e * 0.013);
    }],
    air: (s) => {
      s.body([[-0.11, 0, 0.012, 0.004], [-0.07, 0, 0.02, 0.013], [-0.02, 0, 0.03, 0.028], [0.03, 0.002, 0.028, 0.028], [0.065, 0.008, 0.016, 0.017], [0.085, 0.008, 0.008, 0.008], [0.12, 0.004, 0.002, 0.002]], 6, (up, t) => (t > 0.85 ? 0x1f1a16 : up < 0 ? 0xeee8dc : 0x7a6a57));
      s.wings([[0.015, 0.04, -0.035, 0.01, 0x7a6a57, 0xe4dccd], [0.1, 0.055, -0.02, 0.014, 0x6f604f, 0xe4dccd], [0.21, 0.005, -0.025, 0.01, 0x3a322b, 0x4b4138]]);
    }
  },
  gull: {
    ground: [(s) => {
      const paint = (up, t) => (t < 0.12 ? 0x26231f : up > 0.05 && t < 0.62 ? 0xa9a9a6 : 0xeeeae1);
      s.body([[-0.26, 0.165, 0.008], [-0.18, 0.175, 0.03, 0.022], [-0.08, 0.185, 0.062, 0.058], [0.03, 0.195, 0.068, 0.07], [0.09, 0.225, 0.048, 0.055], [0.115, 0.27, 0.034, 0.036], [0.135, 0.297, 0.034, 0.033], [0.165, 0.297, 0.018, 0.017]], 7, paint);
      s.body([[0.16, 0.296, 0.009], [0.215, 0.285, 0.003]], 4, () => 0x6e2a1e);
      for (const e of [-1, 1]) s.body([[0.0, 0.14, 0.006], [0.0, 0.0, 0.005], [0.035, 0.002, 0.004]], 3, () => 0x7c3324, e * 0.025);
    }],
    air: (s) => {
      s.body([[-0.24, 0, 0.05, 0.004], [-0.16, 0, 0.035, 0.02], [-0.06, 0, 0.052, 0.05], [0.05, 0, 0.052, 0.052], [0.12, 0.012, 0.034, 0.035], [0.16, 0.014, 0.025, 0.026], [0.185, 0.01, 0.008, 0.009], [0.225, 0, 0.003, 0.003]], 7, (up, t) => (t > 0.8 ? 0x6e2a1e : 0xeeeae1));
      s.wings([[0.03, 0.08, -0.07, 0.02, 0xa9a9a6, 0xb6b5b1], [0.2, 0.12, -0.03, 0.035, 0xa9a9a6, 0xc4c2bc], [0.36, 0.08, -0.04, 0.035, 0xd8d5cd, 0xc4c2bc], [0.52, -0.02, -0.075, 0.025, 0x201d1a, 0x2a2724]]);
    }
  },
  flamingo: {
    ground: [false, true].map((feeds) => (s) => {
      const pink = (up, t) => (t < 0.3 ? 0xd98b8a : up > 0.3 ? 0xf0cfc4 : 0xeabfb4);
      s.body([[-0.27, 0.72, 0.012], [-0.18, 0.74, 0.06, 0.05], [-0.04, 0.76, 0.095, 0.1], [0.1, 0.79, 0.085, 0.092], [0.18, 0.82, 0.045, 0.05]], 8, pink);
      const neck = feeds ? [[0.17, 0.82, 0.032], [0.27, 0.86, 0.024], [0.36, 0.76, 0.02], [0.38, 0.55, 0.018], [0.36, 0.33, 0.018], [0.36, 0.2, 0.02], [0.34, 0.14, 0.034], [0.31, 0.1, 0.03]]
        : [[0.17, 0.82, 0.032], [0.26, 0.86, 0.024], [0.29, 0.96, 0.02], [0.24, 1.08, 0.018], [0.2, 1.2, 0.018], [0.23, 1.3, 0.02], [0.28, 1.33, 0.034], [0.33, 1.31, 0.028]];
      s.body(neck, 6, () => 0xeec9bf);
      s.body(feeds ? [[0.32, 0.1, 0.02], [0.27, 0.075, 0.018], [0.22, 0.09, 0.006]] : [[0.32, 1.31, 0.02], [0.365, 1.285, 0.018], [0.375, 1.235, 0.006]], 5, (up, t) => (t > 0.6 ? 0x1d1716 : 0xdfa79f));
      for (const e of [-1, 1]) s.body([[0.02, 0.7, 0.014], [0.05 * e, 0.36, 0.011], [0.03 * e, 0.0, 0.009], [0.03 * e + 0.05, 0.0, 0.008]], 4, () => 0xc98479, e * 0.045);
    }),
    air: (s) => {
      s.body([[-0.9, 0, 0.006], [-0.5, 0, 0.011], [-0.24, 0, 0.03], [-0.1, 0, 0.085, 0.08], [0.06, 0, 0.085, 0.085], [0.17, 0, 0.035], [0.45, -0.02, 0.018], [0.72, -0.05, 0.018], [0.8, -0.05, 0.03], [0.86, -0.07, 0.016], [0.9, -0.1, 0.005]], 7, (up, t) => (t < 0.2 ? 0xc98479 : t > 0.92 ? 0x1d1716 : 0xeec9bf));
      s.wings([[0.05, 0.13, -0.12, 0.03, 0xd96d72, 0x1f1a1a], [0.3, 0.17, -0.1, 0.05, 0xcf5b64, 0x1f1a1a], [0.55, 0.12, -0.1, 0.05, 0xcf5b64, 0x1f1a1a], [0.78, 0.0, -0.09, 0.03, 0x1f1a1a, 0x1f1a1a]]);
    }
  },
  // The reef heron in its dark dress
  heron: {
    ground: [(s) => {
      const slate = (up, t) => (up > 0.4 ? 0x566069 : 0x454d56);
      s.body([[-0.2, 0.3, 0.01], [-0.12, 0.33, 0.045, 0.035], [-0.02, 0.37, 0.065, 0.065], [0.07, 0.42, 0.05, 0.055], [0.11, 0.47, 0.028]], 7, slate);
      s.body([[0.1, 0.46, 0.028], [0.15, 0.53, 0.02], [0.13, 0.6, 0.017], [0.1, 0.67, 0.016], [0.13, 0.72, 0.019], [0.17, 0.72, 0.02], [0.2, 0.715, 0.011]], 6, (up, t) => (t < 0.7 && up < -0.5 ? 0xc9c4b8 : 0x4a525b));
      s.body([[0.195, 0.716, 0.009], [0.31, 0.7, 0.003]], 4, () => 0xa08a4e);
      for (const e of [-1, 1]) s.body([[0, 0.31, 0.009], [-0.02 * e, 0.16, 0.007], [0.01, 0, 0.006], [0.05, 0, 0.005]], 4, () => 0x5b5a3a, e * 0.03);
    }],
    air: (s) => {
      s.body([[-0.5, 0, 0.004], [-0.22, 0, 0.012], [-0.1, 0, 0.05, 0.045], [0.04, 0, 0.055, 0.06], [0.14, -0.01, 0.045, 0.055], [0.2, 0.02, 0.02], [0.235, 0.015, 0.01], [0.34, 0, 0.003]], 7, (up, t) => (t < 0.2 ? 0x5b5a3a : t > 0.9 ? 0xa08a4e : 0x4a525b));
      s.wings([[0.04, 0.09, -0.12, 0.03, 0x566069, 0x3f464e], [0.24, 0.13, -0.1, 0.045, 0x525b64, 0x3a4149], [0.46, 0.05, -0.12, 0.03, 0x3a4149, 0x2c3238]]);
    }
  }
};
// How they fly: beats a second, how far the wing goes, m/s, height of a flight, how near one may come, how fast they walk, from how far one sees them on the ground (m)
const HABITS = {
  wader: { beat: 8.5, stroke: 0.85, speed: 11, high: 2.2, shy: 17, run: 0.9, seen: 120 },
  gull: { beat: 2.9, stroke: 0.55, speed: 8.5, high: 7, shy: 13, run: 0.25, seen: 200 },
  flamingo: { beat: 2.4, stroke: 0.5, speed: 11, high: 9, shy: 46, run: 0.12, seen: 480 },
  heron: { beat: 2.1, stroke: 0.55, speed: 7, high: 3.4, shy: 19, run: 0.08, seen: 170 }
};

let _feathers = null;
function feathers() {
  if (_feathers) return _feathers;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.85 }), out = attribute('aFlap', 'float'), beat = attribute('aBeat', 'vec2');
  mat.name = 'Feathers';
  // The outer half of the wing comes after the inner one
  const lift = out.mul(sin(beat.x)).add(max(out.sub(0.12), 0).mul(sin(beat.x.sub(1.1))).mul(0.7)).mul(beat.y);
  mat.positionNode = positionLocal.add(vec3(0, lift, 0));
  mat.colorNode = attribute('aTone', 'vec3');
  mat.emissiveNode = attribute('aTone', 'vec3').mul(skyUniforms.uSunColor).mul(smoothstep(0.02, 0.1, out)).mul(0.12); // (light through the wing)
  return (_feathers = { mat, twin: mirrorMaterial(attribute('aTone', 'vec3').mul(0.55), mat.positionNode) });
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _one = new THREE.Vector3();
/**
 * Birds in flocks: [{ kind, n, spots: [[x, z] ...] where they feed, one after the other as they are put up, spread (m), seed }], and
 * gulls that never land: [{ x, z, r, y } ...]
 */
/** Birds in the air stay so far from the eye: closer, one sees what they are made of. It moves p out to there, straight away from it */
const ROOM = 12;
function keepOff(p, eye) {
  const far = p.distanceTo(eye);
  if (far < ROOM) { p.sub(eye).multiplyScalar(ROOM / Math.max(far, 0.01)).add(eye); p.y = Math.max(p.y, eye.y + 1.5); }
  return p;
}

class Birds {
  constructor(flocks, soaring) {
    this.group = new THREE.Group();
    this.meshes = {};
    const many = {};
    for (const f of flocks) many[f.kind] = (many[f.kind] || 0) + f.n;
    many.gull = (many.gull || 0) + soaring.length;
    const { mat, twin } = feathers();
    for (const [kind, n] of Object.entries(many)) {
      const make = (build, name) => {
        const s = new Shape();
        build(s);
        const mesh = new THREE.InstancedMesh(s.geometry(), mat, n);
        mesh.geometry.setAttribute('aBeat', new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage));
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.name = name;
        mesh.frustumCulled = false;
        mesh.castShadow = !PHONE;
        mesh.count = 0;
        this.group.add(mesh);
        return mesh;
      };
      this.meshes[kind] = { ground: KINDS[kind].ground.map((b, i) => make(b, `${kind}${i}`)), air: make(KINDS[kind].air, `${kind}Air`) };
    }
    this.image = twin;
    this.flocks = flocks.map((f) => {
      const rand = mulberry32(f.seed || 1), { spread = 5 } = f;
      return {
        ...f, ...HABITS[f.kind], at: 0, up: false, rand,
        birds: Array.from({ length: f.n }, () => {
          const a = rand() * TAU, r = Math.sqrt(rand()) * spread, b = { ox: Math.cos(a) * r, oz: Math.sin(a) * r * 0.7, size: 0.92 + rand() * 0.16, phase: rand() * TAU, wait: rand() * 3, goes: 0, yaw: rand() * TAU, way: rand() < 0.5 ? 0 : 1, t: 1, late: 0, x: 0, z: 0, x0: 0, z0: 0 };
          b.x = b.tx = f.spots[0][0] + b.ox;
          b.z = b.tz = f.spots[0][1] + b.oz;
          return b;
        })
      };
    });
    this.soaring = soaring.map((g, i) => ({ ...g, phase: i * 2.4, pace: 0.8 + (i * 0.37 % 1) * 0.4 }));
  }

  put(mesh, x, y, z, yaw, pitch, bank, size, beat, stroke) {
    const i = mesh.count++;
    _q.setFromEuler(_e.set(-pitch, yaw, bank));
    _p.set(x, y, z);
    if (stroke) keepOff(_p, this.eye); // (in the air)
    mesh.setMatrixAt(i, _m.compose(_p, _q, _one.setScalar(size)));
    mesh.geometry.attributes.aBeat.setXY(i, beat, stroke);
  }

  /** Puts the flock up and sends it to the next place that is not near the walker */
  start(f, walker) {
    let best = -1, far = 0;
    f.spots.forEach(([x, z], i) => {
      if (i === f.at) return;
      const d = Math.hypot(x - walker.x, z - walker.z) + (i === (f.at + 1) % f.spots.length ? 30 : 0);
      if (d > far) { far = d; best = i; }
    });
    if (best < 0) return;
    f.at = best;
    const [x, z] = f.spots[best];
    for (const b of f.birds) {
      const away = Math.hypot(b.x - walker.x, b.z - walker.z);
      Object.assign(b, { t: 0, late: 0.03 * away + f.rand() * 0.5, x0: b.x, z0: b.z, tx: x + b.ox, tz: z + b.oz, high: f.high * (0.75 + f.rand() * 0.6) });
      b.long = Math.hypot(b.tx - b.x0, b.tz - b.z0) / f.speed * (0.94 + f.rand() * 0.14) + 1;
    }
    f.side = f.rand() < 0.5 ? -1 : 1;
    f.up = true;
  }

  update(dt, elapsed, walker, camera) {
    this.eye = camera.position;
    for (const { ground, air } of Object.values(this.meshes)) { for (const g of ground) g.count = 0; air.count = 0; }
    for (const f of this.flocks) {
      const mesh = this.meshes[f.kind], [hx, hz] = f.spots[f.at];
      if (!f.up && walker && Math.hypot(hx - walker.x, hz - walker.z) < Math.max(ROOM, f.shy + f.birds.length * 0.12)) this.start(f, walker);
      const seen = f.up || Math.hypot(hx - camera.position.x, hz - camera.position.z) < f.seen;
      let flying = 0;
      for (const b of f.birds) {
        if (b.t < 1) {
          flying++;
          if (b.late > 0) b.late -= dt;
          else {
            // Up in a bend and down again, all of them along nearly the same way
            b.t = Math.min(1, b.t + dt / b.long);
            const e = b.t, s = e * e * (3 - 2 * e) * 0.5 + e * 0.5, dx = b.tx - b.x0, dz = b.tz - b.z0, out = Math.sin(s * Math.PI) * 0.24 * f.side, wob = Math.sin(elapsed * 1.7 + b.phase) * 0.5 * Math.sin(s * Math.PI);
            const x = b.x0 + dx * s - dz * out + wob, z = b.z0 + dz * s + dx * out + wob * 0.6, y0 = Math.max(bed(x, z), tide.value);
            const up = Math.min(1, e * 4.5, (1 - e) * 4), y = y0 + 0.1 + b.high * up * up * (3 - 2 * up) + Math.sin(elapsed * 2.3 + b.phase * 2) * 0.12 * up;
            if (Math.hypot(x - b.x, z - b.z) > 1e-4) b.yaw = Math.atan2(x - b.x, z - b.z);
            b.x = x;
            b.z = z;
            const glide = f.kind === 'gull' || f.kind === 'heron' ? 0.55 + 0.45 * Math.sin(elapsed * 0.9 + b.phase) : 1;
            this.put(mesh.air, x, y, z, b.yaw, e < 0.2 ? 0.3 : e > 0.85 ? 0.1 : 0.02, Math.cos(s * Math.PI) * 0.12 * f.side, b.size, elapsed * f.beat * TAU + b.phase, f.stroke * lerp(0.35, 1, e < 0.2 ? 1 : glide));
            continue;
          }
        } else if ((b.wait -= dt) < 0) {
          // They run a little and stop to pick at something
          b.goes = f.kind === 'wader' ? 0.4 + f.rand() * 1.1 : 1 + f.rand() * 3;
          b.wait = b.goes + (f.kind === 'heron' ? 6 : 1) * (0.6 + f.rand() * 2.6);
          const [x, z] = f.spots[f.at], home = Math.hypot(b.x - x - b.ox, b.z - z - b.oz);
          b.yaw = home > 4 ? Math.atan2(x + b.ox - b.x, z + b.oz - b.z) : b.yaw + (f.rand() - 0.5) * 2.6;
          if (f.kind === 'flamingo' && f.rand() < 0.3) b.way = 1 - b.way;
        }
        const goes = b.goes > 0;
        if (goes) {
          b.goes -= dt;
          b.x += Math.sin(b.yaw) * f.run * dt;
          b.z += Math.cos(b.yaw) * f.run * dt;
        }
        const pick = !goes && f.kind === 'wader' ? Math.max(0, Math.sin(elapsed * 5 + b.phase * 3)) ** 3 * -0.5 : 0, g = mesh.ground[b.way % mesh.ground.length];
        if (seen) this.put(g, b.x, bed(b.x, b.z), b.z, b.yaw, pick, 0, b.size, 0, 0);
      }
      if (f.up && !flying) f.up = false;
    }
    for (const g of this.soaring) {
      const a = elapsed * g.pace * 5.5 / g.r + g.phase, wide = 1 + 0.35 * Math.sin(elapsed * 0.13 + g.phase), x = g.x + Math.cos(a) * g.r * wide, z = g.z + Math.sin(a) * g.r, beats = smooth(-0.1, 0.5, Math.sin(elapsed * 0.42 + g.phase * 2));
      this.put(this.meshes.gull.air, x, g.y + Math.sin(elapsed * 0.31 + g.phase) * 1.2, z, Math.atan2(-Math.sin(a) * wide, Math.cos(a)), 0.02, -0.3 * (6 / g.r), 1, elapsed * 2.7 * TAU + g.phase, 0.08 + 0.42 * beats);
    }
    for (const { ground, air } of Object.values(this.meshes)) {
      for (const g of [...ground, air]) {
        g.visible = g.count > 0;
        g.instanceMatrix.needsUpdate = true;
        g.geometry.attributes.aBeat.needsUpdate = true;
      }
    }
  }
}

// ---- Splashing ----

const RINGS = 64, DROPS = PHONE ? 60 : 110;
/** Rings that run out over the water from hooves and feet, and drops thrown up */
class Splashes {
  constructor() {
    this.group = new THREE.Group();
    const plane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), wave = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false }), age = attribute('aAge', 'vec2');
    this.ages = new THREE.InstancedBufferAttribute(new Float32Array(RINGS * 2), 2).setUsage(THREE.DynamicDrawUsage);
    plane.setAttribute('aAge', this.ages);
    // Two or three low waves run out together, broken by the ripples that are there already, and are gone after half a metre. The flank that
    // leans away from the eye mirrors the sky a little higher up, the other the dark water; and where one leans to the sun it glitters
    const from = uv().sub(0.5).mul(vec2(2, -2)).toVar(), r = from.length().toVar(), out = from.div(max(r, 0.001)).toVar(), lead = age.x.sqrt().mul(0.8), torn = tableNoise(positionWorld.xz.mul(4.3)).toVar(), ragged = r.add(torn.x.sub(0.5).mul(0.16));
    const packet = smoothstep(0.24, 0, abs(r.sub(lead))).mul(smoothstep(1, 0.7, r)).mul(smoothstep(0.36, 0.62, torn.y)).toVar(), slope = cos(ragged.sub(lead).mul(34)).mul(packet).toVar(), eye = normalize(positionWorld.xz.sub(cameraPosition.xz));
    const tilt = slope.mul(out.dot(eye)).toVar(), glint = smoothstep(0.55, 0.95, slope.mul(out.dot(skyUniforms.uSunDir.xz)).negate());
    wave.colorNode = mix(mix(vec3(0.08, 0.11, 0.11), mix(skyUniforms.uHorizon, vec3(0.3, 0.38, 0.5), 0.45).mul(0.72), smoothstep(-0.12, 0.12, tilt)), skyUniforms.uSunColor.mul(1.2), glint.mul(0.6));
    wave.opacityNode = abs(tilt).mul(0.34).add(glint.mul(0.3)).mul(float(1).sub(age.x).pow(1.6)).mul(age.y).clamp(0, 0.4);
    wave.name = 'SplashRings';
    this.rings = new THREE.InstancedMesh(plane, wave, RINGS);
    const drop = new THREE.MeshStandardNodeMaterial({ color: 0xdfe3e2, roughness: 0.12, metalness: 0, transparent: true, opacity: 0.75, depthWrite: false });
    drop.name = 'SplashDrops';
    this.drops = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0), drop, DROPS);
    for (const [mesh, n] of [[this.rings, RINGS], [this.drops, DROPS]]) {
      mesh.frustumCulled = false;
      mesh.renderOrder = 6;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < n; i++) mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
      this.group.add(mesh);
    }
    this.ring = Array.from({ length: RINGS }, () => ({ t: 1, long: 1, x: 0, z: 0, wide: 1, much: 0 }));
    this.drop = Array.from({ length: DROPS }, () => ({ t: 1, long: 1, x: 0, y: -9, z: 0, vx: 0, vy: 0, vz: 0, r: 0.01 }));
    this.nextRing = this.nextDrop = 0;
    this.rand = mulberry32(5);
  }

  depth(x, z) { return tide.value - bed(x, z); }

  /** Something steps into the water at (x, z), going (vx, vz) m/s; much: 0 .. 1 */
  step(x, z, vx, vz, much, drops = 0) {
    const deep = this.depth(x, z), { rand } = this;
    if (deep < 0.004) return;
    const r = this.ring[this.nextRing++ % RINGS];
    Object.assign(r, { t: 0, long: 0.8 + much * 0.6, x, z, wide: 0.26 + much * 0.3, much: Math.min(1, 0.3 + much) * Math.min(1, deep / 0.02) });
    const n = Math.round(drops * Math.min(1, deep / 0.05));
    for (let i = 0; i < n; i++) {
      const d = this.drop[this.nextDrop++ % DROPS], a = rand() * TAU, out = 0.3 + rand() * 1.1 * much;
      Object.assign(d, { t: 0, long: 0.35 + rand() * 0.3, x: x + Math.cos(a) * 0.05, y: tide.value + 0.01, z: z + Math.sin(a) * 0.05, vx: vx * 0.45 + Math.cos(a) * out, vz: vz * 0.45 + Math.sin(a) * out, vy: 0.8 + rand() * 1.9 * much, r: 0.006 + rand() * rand() * 0.012, ring: 0 });
    }
  }

  /** A drop that falls from a wet jar, and the small ring where it lands */
  drip(x, y, z, vx, vz) { Object.assign(this.drop[this.nextDrop++ % DROPS], { t: 0, long: 2, x, y, z, vx, vz, vy: 0, r: 0.0042, ring: 0.09 }); }

  update(dt) {
    this.ring.forEach((r, i) => {
      if (r.t >= 1) { if (r.t < 9) { r.t = 9; this.rings.setMatrixAt(i, _m.makeScale(0, 0, 0)); } return; }
      r.t = Math.min(1, r.t + dt / r.long);
      this.rings.setMatrixAt(i, _m.makeScale(r.wide, 1, r.wide).setPosition(r.x, tide.value + 0.006, r.z));
      this.ages.setXY(i, r.t, r.much);
    });
    this.drop.forEach((d, i) => {
      if (d.t >= 1) { if (d.t < 9) { d.t = 9; this.drops.setMatrixAt(i, _m.makeScale(0, 0, 0)); } return; }
      d.t = Math.min(1, d.t + dt / d.long);
      d.vy -= 9.8 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      if (d.y < tide.value) { d.t = 1; if (d.ring) this.step(d.x, d.z, 0, 0, d.ring); }
      this.drops.setMatrixAt(i, _m.makeScale(d.r, d.r * (1 + Math.abs(d.vy) * 0.6), d.r).setPosition(d.x, d.y, d.z));
    });
    this.rings.instanceMatrix.needsUpdate = this.drops.instanceMatrix.needsUpdate = this.ages.needsUpdate = true;
  }
}

// ---- What lies about ----

/** Shells, stones and tufts of weed on the sand near the camera: always the same ones at the same place */
class Litter {
  constructor(material) {
    this.reach = PHONE ? 15 : 22;
    this.cell = PHONE ? 1.5 : 1.15;
    const m = new Masonry({ x: 0, z: 0 }), tuft = new Masonry({ x: 0, z: 0 }), rand = mulberry32(12), pale = look(0xbfb29b, KIND.plain, { extra: 0.35 }), inner = look(0xe9e0d2, KIND.plain, { extra: 0.6 });
    // A valve of a cockle, lying on its edge
    const n = 8;
    m.skin([1, 0.8, 0.45, 0.05].map((q, i) => Array.from({ length: n + 1 }, (_, j) => { const a = (j % n) / n * TAU; return [Math.sin(a) * q * 0.03, [0, 0.009, 0.016, 0.019][i] + Math.cos(a) * 0.003, Math.cos(a) * q * 0.026 * (1 + 0.1 * (j % 2))]; })), pale, { closed: true, both: false });
    m.skin([1, 0.5].map((q) => Array.from({ length: 6 }, (_, j) => { const a = j / 5 * TAU; return [0.055 + Math.sin(a) * q * 0.014, 0.004 + (1 - q) * 0.008, 0.02 + Math.cos(a) * q * 0.012]; })), inner, { closed: true });
    // Leaves of sea grass, matted
    tuft.casting = false;
    for (let i = 0; i < 22; i++) {
      const a = 0.4 + (rand() - 0.5) * 1.5, l = 0.09 + rand() * 0.16, x = (rand() - 0.5) * 0.26 - l * 0.4, z = (rand() - 0.5) * 0.12, w = 0.004 + rand() * 0.003, c = Math.cos(a), d = Math.sin(a), b = c * Math.cos(0.5) - d * Math.sin(0.5), e = d * Math.cos(0.5) + c * Math.sin(0.5);
      const s = look([0x55512c, 0x6b5f38, 0x474a28, 0x857448][i % 4], KIND.plain, { extra: 0.5 }), y = [0.004, 0.008 + rand() * 0.012, 0.003], X = x + c * l * 0.55, Z = z + d * l * 0.55;
      tuft.face3([[x - d * w, y[0], z + c * w], [x + d * w, y[0], z - c * w], [X + d * w, y[1], Z - c * w], [X - d * w, y[1], Z + c * w]], [0, 1, 0], s);
      tuft.face3([[X - d * w, y[1], Z + c * w], [X + d * w, y[1], Z - c * w], [X + b * l * 0.5, y[2], Z + e * l * 0.5]], [0, 1, 0], s);
    }
    this.group = new THREE.Group();
    const side = Math.ceil(this.reach * 2 / this.cell);
    this.meshes = [m, tuft].map((g, i) => {
      const mesh = new THREE.InstancedMesh(g.geometry(), material, side * side);
      mesh.name = ['Shells', 'Tufts'][i];
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    });
    this.side = side;
    this.at = null;
  }

  update(camera) {
    const { cell, side } = this, I = Math.floor(camera.position.x / cell - side / 2), J = Math.floor(camera.position.z / cell - side / 2), key = `${I},${J}`;
    if (this.at === key) return;
    this.at = key;
    for (const mesh of this.meshes) mesh.count = 0;
    for (let j = J; j < J + side; j++) {
      for (let i = I; i < I + side; i++) {
        const a = noise(i * 1.37 + 0.5, j * 1.91 + 0.5), b = noise(i * 3.3 + 17.5, j * 2.7 + 3.5), c = noise(i * 5.1 + 7.5, j * 4.3 + 11.5);
        const x = (i + a) * cell, z = (j + b) * cell, h = bed(x, z);
        if (h > 0.3 || h < -0.8) continue;
        const kind = c < 0.32 ? 0 : c > 0.68 && (h < -0.3 || h > 0) ? 1 : -1;
        if (kind < 0) continue;
        const mesh = this.meshes[kind], s = 0.7 + a * 1.1;
        mesh.setMatrixAt(mesh.count++, _m.makeRotationY(b * 17).scale(_one.setScalar(s)).setPosition(x, h, z));
      }
    }
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true;
  }
}

export { Birds, Litter, keepOff, Splashes, TRAP, fort, spring, trap, village, waterSkin };
