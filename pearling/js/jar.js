import { KIND, look } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';

// The water jar the women carry: turned on a wheel, the grooves of the potter's fingers round it, of a clay that lets a little water through.

const TAU = Math.PI * 2;

/** Its foot at the origin, 45 cm high; sides: how round; the tone runs darker below, where it sweats, and in streaks where water has slopped over the lip */
export function waterJar(m, sides = 36, seed = 3) {
  const first = m.position.length / 3, clay = look(0xb07a55, KIND.clay, { extra: 0.4 }), fine = sides > 26;
  const body = [[0.03, 0], [0.09, 0.015], [0.13, 0.065], [0.155, 0.12], [0.172, 0.17], [0.175, 0.21], [0.168, 0.265], [0.15, 0.31], [0.11, 0.35], [0.08, 0.375], [0.066, 0.395]], profile = [];
  body.forEach(([r, y], i) => {
    const next = body[i + 1], n = next ? (fine ? 4 : 2) : 1, p = body[Math.max(0, i - 1)], q = body[Math.min(body.length - 1, i + 2)];
    for (let k = 0; k < n; k++) {
      // (a smooth line through the points, and on it the grooves)
      const t = k / n, on = (c) => (next ? 0.5 * (2 * body[i][c] + (next[c] - p[c]) * t + (2 * p[c] - 5 * body[i][c] + 4 * next[c] - q[c]) * t * t + (3 * body[i][c] - p[c] - 3 * next[c] + q[c]) * t ** 3) : body[i][c]);
      const h = on(1);
      profile.push([on(0) + (fine && i > 1 ? 0.0011 * Math.sin(h * 210) : 0), h]);
    }
  });
  profile.push([0.062, 0.41], [0.066, 0.424], [0.077, 0.436], [0.083, 0.445], [0.079, 0.452], [0.069, 0.449], [0.058, 0.43], [0.052, 0.405]);
  m.lathe(0, 0, profile, sides, clay, { ribs: 1.1 });
  for (const e of [-1, 1]) m.tube([[e * 0.064, 0.408, 0], [e * 0.09, 0.414, 0], [e * 0.115, 0.402, 0], [e * 0.131, 0.375, 0], [e * 0.138, 0.342, 0], [e * 0.139, 0.312, 0]], (t) => 0.0105 + 0.003 * Math.abs(t - 0.5), fine ? 8 : 5, clay, { caps: false });
  const rand = mulberry32(seed), runs = Array.from({ length: 9 }, () => ({ a: rand() * TAU, w: 0.07 + 0.16 * rand(), to: 0.06 + 0.3 * rand() * rand() + 0.06, much: 0.25 + 0.25 * rand() }));
  for (let i = first; i < m.position.length / 3; i++) {
    const [x, y, z] = m.position.slice(i * 3, i * 3 + 3), a = Math.atan2(z, x);
    let wet = 0.24 * Math.min(1, Math.max(0, (0.27 + 0.02 * Math.sin(a * 3 + 1) + 0.012 * Math.sin(a * 7) - y) / 0.09));
    for (const r of runs) { const off = Math.abs(((a - r.a + Math.PI * 5) % TAU) - Math.PI + 0.1 * Math.sin(y * 31 + r.a)); wet = Math.max(wet, r.much * Math.min(1, Math.max(0, 1.5 - off / r.w)) * Math.min(1, Math.max(0, (y - r.to) / 0.05))); }
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.round(m.tint[i * 4 + c] * (1 - wet));
  }
}
