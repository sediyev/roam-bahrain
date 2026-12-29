import { heightAt, inland } from './land.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// The edge of the town as the women see it when they come home over the flats: low houses of different heights, a wind tower, the minaret of
// a small mosque, date palms, huts, and boats drawn up on the beach. Only its outline against the haze counts, a hundred metres away.
//
// Which house stood where nobody has written down: all of this is imagined, and none of it is a building one could name.

const TAU = Math.PI * 2, lerp = (a, b, t) => a + (b - a) * t;

/** eye: { x, z } they start from, turn: the bearing of their way (rad, 0: +z) */
export function createFarShore(material, eye, turn) {
  const m = new Masonry({ x: eye.x, z: eye.z }), rand = mulberry32(1905), of = (a, b) => lerp(a, b, rand());
  /** A place d degrees left of their way, `back` metres behind the shoreline */
  const spot = (d, back) => {
    const a = turn + d * Math.PI / 180, dx = Math.sin(a), dz = Math.cos(a);
    let r = 40;
    while (r < 400 && inland(eye.x + dx * r, eye.z + dz * r) < 0) r += 1;
    const x = eye.x + dx * (r + back), z = eye.z + dz * (r + back);
    return { x, z, y: heightAt(x, z), dx, dz, a };
  };
  const lime = (dark = 0) => look([0xc4ad88, 0xb79c76, 0xd0bd9c, 0xab9270][Math.floor(rand() * 4)], KIND.plaster, { extra: of(0.2, 0.75) - dark });
  const hole = look(0x4d4034, KIND.dark);

  const house = (d, back, w, h, deep = 4) => {
    const p = spot(d, back), t = p.a + of(-0.22, 0.22), s = lime(), c = Math.cos(t), e = Math.sin(t), on = (u, v) => [p.x + c * u + e * v, p.z - e * u + c * v];
    m.box(p.x, p.z, t, w, deep, p.y - 0.6, p.y + h, s);
    // A parapet with gaps to look out through, a door or two, slits under the roof
    const n = Math.max(2, Math.round(w / 1.3));
    for (let i = 0; i < n; i++) if (rand() < 0.8) { const [x, z] = on(lerp(-w + 0.55, w - 0.55, i / (n - 1)), -deep + 0.16); m.box(x, z, t, of(0.42, 0.56), 0.16, p.y + h, p.y + h + of(0.45, 0.75), s); }
    const opening = (u, y0, y1, half) => { const [x, z] = on(u, -deep - 0.02); m.box(x, z, t, half, 0.03, p.y + y0, p.y + y1, hole); };
    opening(of(-w * 0.6, w * 0.6), -0.4, 1.95, 0.55);
    for (let u = -w + 1.1; u < w - 0.8; u += of(1.5, 2.8)) opening(u, h - 1.35, h - 0.75, 0.2);
    return { ...p, t, s, on };
  };
  const palm = (d, back, h, lean = of(-0.9, 0.9)) => {
    const p = spot(d, back), a0 = rand() * TAU, top = [p.x + p.dz * lean * 1.4, p.y + h, p.z - p.dx * lean * 1.4], n = PHONE ? 11 : 19;
    m.tube(Array.from({ length: 7 }, (_, i) => { const t = i / 6, q = t * t; return [lerp(p.x, top[0], q), p.y - 0.4 + (h + 0.4) * t, lerp(p.z, top[2], q)]; }), (t) => lerp(0.24, 0.14, t), 6, look(0x5f4d38, KIND.pole, { extra: 1 }), { caps: false });
    const leaf = look(0x4c5434, KIND.plain, { extra: 0.08 }), dry = look(0x7d6b45, KIND.plain, { extra: 0.05 });
    for (let i = 0; i < n; i++) {
      // Fronds: the young ones stand up, the older bow, the oldest hang down along the trunk; each a midrib with leaflets drooping on both sides
      const age = i / (n - 1), a = a0 + i * 2.4, up = lerp(1.25, -0.5, age), long = lerp(1.9, 2.9, Math.sin(age * 2.6)), fall = lerp(0.5, 1.5, age), c = Math.cos(a), e = Math.sin(a), k = PHONE ? 6 : 9;
      const rib = (t) => [Math.cos(up) * long * t * (1 - 0.18 * t), Math.sin(up) * long * t - fall * t * t * 1.15];
      for (const side of [1, -1]) {
        m.skin([0, 1].map((edge) => Array.from({ length: k + 1 }, (_, q) => { const t = q / k, [r, y] = rib(t), wide = edge * side * 0.5 * Math.sin(Math.PI * Math.min(1, t * 0.82 + 0.13)) * (q % 2 ? 1.12 : 0.72); return [top[0] + c * r - e * wide, top[1] + y - Math.abs(wide) * 0.75, top[2] + e * r + c * wide]; })), age > 0.86 ? dry : leaf, { both: true });
      }
    }
  };
  const hut = (d, back, w, h) => {
    const p = spot(d, back), t = p.a + of(-0.5, 0.5), c = Math.cos(t), e = Math.sin(t), reed = look(0x9a8258, KIND.thatch, { extra: 0.8 }), at = (u, y, v) => [p.x + c * u + e * v, p.y + y, p.z - e * u + c * v];
    m.box(p.x, p.z, t, w, 1.5, p.y - 0.4, p.y + h, reed, { top: null });
    for (const v of [-1, 1]) m.skin([[w + 0.3, 0], [w + 0.3, 1]].map(([, k]) => Array.from({ length: 5 }, (_, i) => at(lerp(-w - 0.3, w + 0.3, i / 4), k ? h + 0.95 + 0.06 * Math.sin(i * 2) : h - 0.12, k ? 0 : v * 1.75))), reed, { both: true });
  };
  /** A boat drawn up, leaning on props, its bow to the town; long: m; mast: the height of its mast, 0 when it has been taken down */
  const boat = (d, back, long, heel, mast, turned = 0.5) => {
    const p = spot(d, back), t = p.a + turned, c = Math.cos(t), e = Math.sin(t), wood = look(0x4a3a2b, KIND.wood, { extra: 0.75 }), cs = Math.cos(heel), sn = Math.sin(heel);
    const at = (u, y, v) => { const Y = y * cs + u * sn, U = u * cs - y * sn; return [p.x + c * U + e * v, p.y + 0.1 + Y, p.z - e * U + c * v]; }, half = long * 0.17;
    m.skin(Array.from({ length: 9 }, (_, i) => Array.from({ length: 19 }, (_, j) => {
      const u = j / 18 * 2 - 1, a = (i / 8 * 2 - 1) * 1.45, w = half * (1 - Math.abs(u) ** (u > 0 ? 2.2 : 3.2)), side = Math.sin(a) * w, deep = long * 0.13;
      return at(side, deep * (1 - Math.cos(a) * (1 - 0.35 * Math.abs(u) ** 4)) + long * 0.075 * u ** 4 * (u > 0 ? 1.35 : 0.7), (u + (u > 0 ? 0.12 * (1 - Math.cos(a)) * u : 0)) * long / 2);
    })), wood, { both: true });
    if (mast) m.tube([at(0, 0.1, 0.06 * long), at(0, mast * 0.5, 0.075 * long), at(0, mast, 0.1 * long)], (q) => lerp(0.1, 0.045, q), 6, wood);
    for (const [v, u] of [[-0.2, 1], [0.15, 1], [0.05, -1]]) m.tube([at(u * half * 1.7, -0.25, v * long), at(u * half * 0.8, long * 0.13, v * long * 0.9)], 0.045, 5, wood);
  };

  // From the right of the picture to the left; beside the sun (d about -23) it stays low
  house(-46, 14, 6.5, 4.4); house(-39.5, 9, 4.2, 3.2);
  const mosque = house(-33.5, 13, 4.6, 3.9, 5), [tx, tz] = mosque.on(3.9, -3.2), base = mosque.y;
  // The minaret: round, no higher than two houses, a gallery and a small dome
  m.lathe(tx, tz, [[0.95, base + 3.4], [0.9, base + 4.6], [0.82, base + 7.6], [1.12, base + 7.85], [1.14, base + 8.0], [1.14, base + 8.55], [1.06, base + 8.56], [0.62, base + 8.1], [0.58, base + 9.7], [0.72, base + 9.85], [0.66, base + 10.2], [0.42, base + 10.7], [0.08, base + 11.05], [0.05, base + 11.6]], PHONE ? 10 : 16, look(0xd6c7a8, KIND.plaster, { extra: 0.25 }), { ribs: 5 });
  palm(-41.5, 26, 8.4); palm(-37.4, 24, 7.2); palm(-36.5, 30, 9.2); palm(-29.6, 20, 6.8, 0.7);
  hut(-27.6, 7, 2.6, 1.9); hut(-21.4, 9, 2.2, 1.75);
  house(-24.6, 25, 5, 3.0); house(-17.4, 12, 3.6, 3.4);
  const rich = house(-13.6, 17, 5.2, 5.6, 5), [wx, wz] = rich.on(-2.4, 1.2);
  // The wind tower of a house that can pay for one: open to all four sides
  m.box(wx, wz, rich.t, 1.55, 1.55, rich.y + 5.4, rich.y + 7.6, rich.s, { top: null });
  for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]) { const c = Math.cos(rich.t), e = Math.sin(rich.t); m.box(wx + c * u * 1.33 + e * v * 1.33, wz - e * u * 1.33 + c * v * 1.33, rich.t, u && v ? 0.24 : 0.13, u && v ? 0.24 : 0.13, rich.y + 7.6, rich.y + 9.5, rich.s); }
  m.box(wx, wz, rich.t, 1.62, 1.62, rich.y + 9.5, rich.y + 9.95, rich.s, { bottom: true });
  palm(-19.7, 21, 7.7, -0.6); palm(-18.8, 27, 9.0, 0.5); palm(-9.4, 16, 7.4); palm(-8.6, 22, 8.8); palm(-7.6, 14, 6.4);
  house(-9.8, 9, 3.4, 2.7);
  boat(-30.6, -1.5, 8.5, 0.2, 7.2, 0.35); boat(-19.4, -2.5, 6.4, -0.32, 0, 1.0); boat(-11.4, -3, 9.5, 0.14, 8.2, -0.5);
  const o = meshOf(m, material, 'FarShore');
  o.receiveShadow = false;
  return o;
}
