import * as THREE from 'three/webgpu';

// The domes and minarets of the mosques (placed by roof-placements.js), after the Yateem Mosque by the Bab: a pointed
// dome on a drum with a ring of little windows, and a square tower that turns octagonal at a corbelled balcony, with an
// open lantern, a small dome and a crescent on top.

const BRONZE = new THREE.Color(0x6b5a35);

// Radius and height of a pointed dome of radius r over y, from its foot to its tip
const domeProfile = (r, y, height, steps = 7) => Array.from({ length: steps + 1 }, (_, i) => {
  const t = i / steps;
  return [i === steps ? 0 : r * Math.pow(1 - Math.pow(t, 2.15), 0.62), y + height * t];
});

/** Arched openings, dark by day and lit at night, on the sides of a prism: `width` x `height`, `out` from its axis */
function openings(solids, x, z, out, y, width, height, sides, ry, paint) {
  solids.paint(...paint);
  for (let i = 0; i < sides; i++) {
    const a = ry + ((i + 0.5) / sides) * Math.PI * 2, cs = Math.cos(a), sn = Math.sin(a), h = width / 2;
    const at = (s, t) => [x + cs * out + sn * s, y + t, z + sn * out - cs * s];
    const spring = height - h;
    solids.quad(at(-h, 0), at(h, 0), at(h, spring), at(-h, spring));
    solids.quad(at(-h, spring), at(h, spring), at(h * 0.45, height * 0.95), at(-h * 0.45, height * 0.95));
  }
}

/** Bronze balls on a spike and the crescent above them, `size` metres high in all, turned to face along ry */
function finial(solids, x, y, z, size, ry) {
  solids.paint(BRONZE);
  const s = size, ball = (h, r) => [[0, h - r], [r * 0.9, h - r * 0.45], [r * 0.9, h + r * 0.45], [0.02 * s, h + r]];
  solids.lathe(x, z, [[0.045 * s, 0], [0.02 * s, 0.1 * s], ...ball(0.17 * s, 0.075 * s), ...ball(0.31 * s, 0.06 * s),
    ...ball(0.43 * s, 0.045 * s), [0.015 * s, 0.62 * s]].map(([r, h]) => [r, y + h]), 6, 0, true);
  // A ring, thick below and open above
  const cs = Math.cos(ry), sn = Math.sin(ry), radius = 0.17 * s, cy = y + 0.8 * s, steps = 9;
  const at = (i, [along, across]) => {
    const turn = Math.PI * (0.32 + 1.36 * i / steps); // clockwise from the top
    const r = radius + along * 0.05 * s * (0.3 + Math.sin(Math.PI * i / steps));
    const u = Math.sin(turn) * r, w = across * 0.025 * s;
    return [x + u * cs + w * sn, cy + Math.cos(turn) * r, z - u * sn + w * cs];
  };
  const around = [[-1, 0], [0, 1], [1, 0], [0, -1]];
  for (let i = 0; i < steps; i++) around.forEach((p, k) => {
    const q = around[(k + 1) % 4];
    solids.quad(at(i, q), at(i, p), at(i + 1, p), at(i + 1, q));
  });
}

// Both take how to paint their parts, [color, kind] each: `wall` and `smooth` (domes) are render, `glow` is render bathed
// in green light at night, `arch` openings, `lamp` the lantern and `rail` the railing of the balcony
function addDome(solids, { x, y, z, r, ry }, { wall, smooth, arch }) {
  const base = 0.12 * r, drum = 0.42 * r, foot = y + base + drum;
  solids.paint(...wall);
  // A low square base, an octagon and the round drum
  solids.box({ x, y, z, w: r * 2.3, h: base + 0.5, d: r * 2.3, ry });
  solids.lathe(x, z, [[1.06, y], [1.06, foot - 0.1 * r], [1.12, foot - 0.04 * r], [1.12, foot], [0.98, foot + 0.02 * r]]
    .map(([out, up]) => [out * r, up]), 24, ry);
  solids.paint(...smooth);
  solids.lathe(x, z, domeProfile(r * 0.98, foot + 0.02 * r, r * 1.02), 24, ry, true);
  openings(solids, x, z, r * 1.06 * Math.cos(Math.PI / 24) + 0.03, y + base + 0.55, r * 0.13, drum * 0.55, 24, ry, arch);
  finial(solids, x, foot + r * 0.98, z, Math.max(1.6, r * 0.42), ry);
}

function addMinaret(solids, { x, y, z, size, h, ry }, { wall, smooth, glow, arch, rail, lamp }) {
  const half = size / 2, square = half * Math.SQRT2, turn = -ry + Math.PI / 4, eighth = -ry + Math.PI / 8;
  const at = (t) => y + h * t;
  // Prisms with 4 and 8 corners, by the distance of their sides
  const prism4 = (steps) => solids.lathe(x, z, steps.map(([d, t]) => [d * square, at(t)]), 4, turn);
  const prism8 = (steps) => solids.lathe(x, z, steps.map(([d, t]) => [d * half / Math.cos(Math.PI / 8), at(t)]), 8, eighth);
  solids.paint(...wall);
  prism4([[1, 0], [1, 0.06], [1.05, 0.065], [1.05, 0.08], [1, 0.085]]);
  solids.paint(...glow);
  prism4([[1, 0.085], [1, 0.5]]);
  // The corbels spread from the square to the octagon of the balcony, in three steps
  prism8([[1.02, 0.47], [1.1, 0.5], [1.1, 0.515], [1.2, 0.53], [1.2, 0.545], [1.34, 0.565], [1.34, 0.58]]);
  solids.paint(...wall);
  prism8([[1.34, 0.58], [0.82, 0.58]]);
  // Its railing, seen from both sides
  const r = 1.3 * half / Math.cos(Math.PI / 8), top = at(0.58) + 1.05;
  solids.paint(...rail);
  solids.lathe(x, z, [[r, at(0.58)], [r, top]], 8, eighth);
  solids.lathe(x, z, [[r - 0.05, top], [r - 0.05, at(0.58)]], 8, eighth);
  solids.lathe(x, z, [[r, top], [r - 0.05, top]], 8, eighth);
  // Two octagons, the upper one an open lantern under a small dome
  solids.paint(...glow);
  prism8([[0.82, 0.58], [0.82, 0.745], [0.92, 0.765], [0.92, 0.78]]);
  solids.paint(...wall);
  prism8([[0.92, 0.78], [0.66, 0.78]]);
  solids.paint(...lamp);
  prism8([[0.66, 0.78], [0.66, 0.875]]);
  solids.paint(...wall);
  prism8([[0.66, 0.875], [0.76, 0.89], [0.76, 0.9], [0.66, 0.9]]);
  const cap = half * 0.68;
  solids.paint(...smooth);
  solids.lathe(x, z, domeProfile(cap, at(0.9), h * 0.1, 6), 16, 0, true);
  openings(solids, x, z, half * 0.82 + 0.03, at(0.6), half * 0.3, h * 0.11, 8, eighth, arch);
  openings(solids, x, z, half * 0.66 + 0.03, at(0.79), half * 0.26, h * 0.075, 8, eighth, lamp);
  finial(solids, x, at(0.995), z, Math.max(1.5, h * 0.075), ry);
}

/** A row of stepped merlons along a stretch of parapet { a, b, ia, ib, nx, nz } whose top is at y */
function addMerlons(solids, { a, b, nx, nz }, y, thickness, pitch = 1.25, height = 0.55) {
  const length = Math.hypot(b.x - a.x, b.z - a.z), n = Math.floor((length - 0.5) / pitch);
  const ry = Math.atan2(-nz, nx), step = length / n;
  for (let i = 0; i < n; i++) {
    const s = (i + 0.5) * step;
    const x = a.x - nz * s - nx * thickness / 2, z = a.z + nx * s - nz * thickness / 2;
    solids.box({ x, y, z, w: thickness, h: height * 0.62, d: 0.72, ry }, '+x -x +z -z +y');
    solids.box({ x, y: y + height * 0.62, z, w: thickness, h: height * 0.38, d: 0.36, ry }, '+x -x +z -z +y');
  }
}

export { addDome, addMinaret, addMerlons };
