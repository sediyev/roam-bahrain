import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, lerp } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// What people from Europe wear over the plain bodies of engine/pedestrians.js: sleeves that crease where an arm bends, and for a winter in
// Paris the overcoat of a gentleman and the coat, fur and muff of a lady. Every piece is stiff and goes with one bone, in the metres of the
// body as it stands there with its arms hanging; where two pieces meet, one round end turns inside the other.

const TAU = Math.PI * 2, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), soft = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const bell = (x, a, w) => Math.exp(-(((x - a) / w) ** 2)), grid = (n, k, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k)));
const BONE = { pelvis: 0, chest: 1, upper: [3, 5], fore: [4, 6], shin: [8, 12], foot: [9, 13] }, HANG = 0.14, ELBOW = 0.3, FINE = PHONE ? 0.6 : 1;

/** Something that a person of a crowd wears, moving with one of its bones (0 the pelvis, 1 the chest, 4 and 6 the forearms): { mesh, update() } */
function wears(m, person, material, name, bone = 1, thick = 185) {
  for (let i = 0; i < m.position.length / 3; i++) { if (!m.shaded) m.tint[i * 4 + 3] = 255; if (!m.kind[i * 4 + 2]) m.kind[i * 4 + 2] = thick; }
  const mesh = new THREE.Mesh(m.geometry(), material), o = bone * 8;
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return { mesh, update() { const p = person.rig.pose; mesh.visible = !person.hidden; mesh.quaternion.set(p[o], p[o + 1], p[o + 2], p[o + 3]); mesh.position.set(p[o + 4], p[o + 5], p[o + 6]); mesh.scale.setScalar(p[o + 7]); } };
}

const piece = () => { const m = new Masonry({ x: 0, z: 0 }); m.casting = false; m.shaded = true; return m; };
/** A skin of rows whose folds are darker than what stands out: deep(i, j) 0 .. 1, by the shares of the rows and of the points in a row */
function laid(m, rows, s, deep = null, options = {}) {
  const from = m.position.length / 3;
  m.skin(rows, s, { at: (i, j) => [j * 0.018, i * 0.02], closed: true, both: true, ...options });
  const R = rows.length, C = rows[0].length;
  for (let i = from; i < m.position.length / 3; i++) { const q = (i - from) % (R * C), d = deep ? clamp(deep(Math.floor(q / C) / (R - 1), (q % C) / (C - 1))) : 0; m.tint[i * 4 + 3] = Math.round(255 * (1 - 0.72 * d)); for (let k = 0; k < 3; k++) m.tint[i * 4 + k] = Math.round(m.tint[i * 4 + k] * (1 - 0.45 * d)); }
}

/**
 * The two sleeves of a coat, each in two pieces that turn in one another at the elbow, with the folds that a bent arm presses into the cloth:
 * short and deep inside the elbow, drawn long over the point of it, a few where the sleeve is set in. wide: over the arm; long: to the wrist
 */
function sleeves(person, material, s0, { wide = 1, long = 0.522, cuff = 0.041, band = null } = {}) {
  const parts = [], n = Math.round(30 * FINE) + 2;
  [1, -1].forEach((side, k) => {
    const sin = Math.sin(HANG) * side, cos = -Math.cos(HANG), across = [cos * -1, sin]; // (out from the body, square to the arm)
    const ring = (d, r, fold) => Array.from({ length: n + 1 }, (_, j) => { const a = j / n * TAU, c = Math.cos(a), q = Math.sin(a), R = r + fold(a); return [side * 0.185 + sin * d + side * across[0] * c * R, 1.43 + cos * d + Math.abs(across[1]) * c * R * 1, -0.015 + q * R]; });
    // (a: 0 away from the body, a quarter round to the front, where the elbow bends)
    const inside = (a) => Math.max(0, Math.sin(a + 0.25)) ** 0.7, outside = (a) => Math.max(0, -Math.sin(a + 0.25)), wave = (d, a, seed) => Math.sin(d * 235 + 1.5 * Math.sin(a * 2 + seed) + seed);
    const press = (d, a) => 0.0075 * bell(d, ELBOW, 0.052) * inside(a) * wave(d, a, side) + 0.0035 * bell(d, ELBOW, 0.09) * outside(a) * Math.sin(a * 7 + d * 40) + 0.0055 * bell(d, 0.035, 0.05) * Math.sin(a * 5 + side + d * 60) * (0.4 + 0.6 * inside(a)) + 0.0022 * Math.sin(a * 3 + d * 21 + side) * soft(0.02, 0.12, d);
    const rows = (list) => list.map(([d, r]) => ring(d, r, (a) => press(d, a) * wide)), deep = (list) => (i, j) => { const d = list[Math.round(i * (list.length - 1))][0], a = j * TAU; return clamp(-press(d, a) / 0.0055) * 0.9 + 0.25 * bell(d, ELBOW, 0.02) * inside(a); };
    const dome = (middle, r, up, steps = 6) => Array.from({ length: steps }, (_, i) => { const q = i / steps * Math.PI / 2; return [middle - up * r * 0.96 * Math.cos(q), Math.max(0.001, r * Math.sin(q))]; });
    const many = (a, b, step2, f) => { const c = Math.max(2, Math.round((b - a) / step2 * FINE)); return Array.from({ length: c + 1 }, (_, i) => { const d = lerp(a, b, i / c); return [d, f(d)]; }); };
    const top = 0.0715 * wide, elbow = 0.0565 * wide;
    const upper = [...dome(0.012, top, 1), ...many(0.012, ELBOW, 0.008, (d) => lerp(top, elbow, soft(0, 0.24, d))), ...dome(ELBOW, elbow, -1).reverse()];
    const fore = [...dome(ELBOW, elbow * 0.985, 1), ...many(ELBOW, long, 0.008, (d) => lerp(elbow * 0.985, cuff, soft(ELBOW, long - 0.06, d))), [long + 0.001, cuff - 0.004], [long - 0.03, cuff - 0.006]];
    const a = piece(), b = piece();
    laid(a, rows(upper), s0, deep(upper)); laid(b, rows(fore), s0, deep(fore));
    if (band) { const strip = [[long - 0.062, cuff + 0.0035], [long - 0.06, cuff + 0.0062], [long + 0.001, cuff + 0.0052], [long + 0.003, cuff + 0.002], [long - 0.02, cuff - 0.004]]; laid(b, strip.map(([d, r]) => ring(d, r, () => 0)), band); }
    parts.push(wears(a, person, material, 'Sleeve', BONE.upper[k]), wears(b, person, material, 'Sleeve', BONE.fore[k]));
  });
  return parts;
}

/** The point at an angle round a trunk (0 the front, a quarter round to its left) on the row [height, half width, front, back, middle], `out` further out */
const round = ([y, w, f, b, c], a, out = 0, square = 2.3) => { const s = Math.sin(a), q = Math.cos(a), r = (Math.abs(s) ** square + Math.abs(q) ** square) ** (-1 / square); return [s * r * (w + out), y, c + q * r * ((q > 0 ? f : b) + out)]; };
const between = (rows, y) => { let i = 0; while (i < rows.length - 2 && y < rows[i + 1][0]) i++; const t = clamp((rows[i][0] - y) / (rows[i][0] - rows[i + 1][0])); return rows[i].map((v, k) => (k ? lerp(v, rows[i + 1][k], t) : y)); };
/** Cloth round a trunk from one height to another. folds(y, a): how far it stands out there (m) */
function shell(m, table, from, to, s0, folds = () => 0, { rows = 24, around = 64, turnIn = 0 } = {}) {
  const R = Math.round(rows * FINE) + 2, N = Math.round(around * FINE), list = Array.from({ length: R + 1 }, (_, i) => lerp(from, to, i / R)), all = list.map((y) => { const row = between(table, y); return Array.from({ length: N + 1 }, (_, j) => round(row, j / N * TAU, folds(y, j / N * TAU))); });
  if (turnIn) { const row = between(table, to); all.push(Array.from({ length: N + 1 }, (_, j) => { const p = round(row, j / N * TAU, folds(to, j / N * TAU) - 0.006); return [p[0], to + 0.002, p[2]]; }), Array.from({ length: N + 1 }, (_, j) => { const p = round(row, j / N * TAU, folds(to, j / N * TAU) - 0.009); return [p[0], to + turnIn, p[2]]; })); }
  laid(m, all, s0, (i, j) => { const k = Math.round(i * (all.length - 1)), y = list[Math.min(R, k)], a = j * TAU, h = folds(y, a), side = (folds(y, a + 0.13) + folds(y, a - 0.13)) / 2; return clamp((side - h) / 0.004) * 0.9 + (k > R + 1 ? 0.9 : 0); });
}
/** Fur along a closed line: a thick soft roll with tufts. line(j 0 .. 1) gives [x, y, z], outwards [x, z] is worked out from the middle of the body */
function roll(m, line, r, s0, seed, { around = 96, sides = 14, middle = [0, -0.01], flat = 1, up = false } = {}) {
  const N = Math.round(around * FINE), K = Math.round(sides * Math.max(FINE, 0.75)), rand = mulberry32(seed);
  laid(m, Array.from({ length: K + 1 }, (_, i) => Array.from({ length: N + 1 }, (_, j) => {
    const [x, y, z] = line(j / N), b = i / K * TAU, l = Math.hypot(x - middle[0], z - middle[1]) || 1, ox = up ? 0 : (x - middle[0]) / l, oz = up ? 1 : (z - middle[1]) / l, a = j / N * TAU;
    const tuft = 0.86 + 0.2 * Math.sin(a * 17 + i * 1.9) * Math.sin(a * 7 - i * 2.6 + seed) + (i && i < K && j && j < N ? (rand() - 0.5) * 0.3 : 0), R = r * tuft;
    return [x + ox * Math.cos(b) * R * flat, y + Math.sin(b) * R, z + oz * Math.cos(b) * R * flat];
  })), s0, (i, j) => 0.3 * (0.5 + 0.5 * Math.sin(j * TAU * 23 + i * 31)) + 0.25 * Math.max(0, -Math.sin(i * TAU)));
}
const disc = (m, [x, y, z], r, s0, out = [0, 0, 1]) => { const l = Math.hypot(out[0], out[2]), n = [out[0] / l, 0, out[2] / l]; laid(m, [0.001, 0.7, 1, 1].map((q, k) => Array.from({ length: 13 }, (_, j) => { const a = j / 12 * TAU, h = [0.005, 0.0055, 0.0035, -0.002][k]; return [x + n[2] * Math.cos(a) * r * q + n[0] * h, y + Math.sin(a) * r * q, z - n[0] * Math.cos(a) * r * q + n[2] * h]; })), s0); };

/** A leather shoe on each foot, for a lady with a heel */
function shoes(person, material, hex, heel) {
  const leather = look(hex, KIND.plain, { extra: 0.85 }), sole = look(0x0b0a09, KIND.plain, { extra: 0.3 });
  return [1, -1].map((side, k) => {
    const m = piece(), rows = [[-0.082, 0.012, 0.052], [-0.076, 0.028, 0.088], [-0.05, 0.036, 0.108], [-0.018, 0.0385, 0.112], [0.02, 0.0385, 0.1], [0.055, 0.042, 0.082], [0.09, 0.047, 0.063], [0.125, 0.0485, 0.05], [0.16, 0.044, 0.043], [0.19, 0.033, 0.038], [0.212, 0.016, 0.032], [0.218, 0.002, 0.024]];
    laid(m, rows.map(([z, w, top]) => Array.from({ length: 21 }, (_, j) => { const a = j / 20 * TAU, c = Math.cos(a), q = Math.sin(a), low = 0.006; return [side * 0.09 + Math.sign(c) * Math.abs(c) ** 0.7 * w + side * -0.006 * soft(0.05, 0.2, z), q > 0 ? low + 0.02 + (top - low - 0.02) * q ** 0.8 : low + 0.02 - 0.02 * Math.abs(q) ** 0.4, z]; })), leather, (i, j) => 0.6 * Math.max(0, -Math.sin(j * TAU)));
    laid(m, [[0.001, 0.012], [0, 0.03], [0, 0.034], [0.028, 0.03], [0.03, 0.002]].map(([y, r]) => Array.from({ length: 13 }, (_, j) => { const a = j / 12 * TAU; return [side * 0.09 + Math.cos(a) * r, y, (heel ? -0.055 : -0.045) + Math.sin(a) * r * 1.05]; })), sole);
    return wears(m, person, material, 'Shoe', BONE.foot[k]);
  });
}

// [height, half width, depth to the front, to the back, middle] of what is worn over the trunk
const LADY = [[1.505, 0.082, 0.07, 0.076, -0.018], [1.485, 0.128, 0.084, 0.088, -0.02], [1.455, 0.166, 0.098, 0.1, -0.019], [1.41, 0.181, 0.114, 0.106, -0.015], [1.35, 0.18, 0.13, 0.107, -0.008], [1.27, 0.167, 0.122, 0.1, -0.003], [1.2, 0.154, 0.108, 0.094, 0], [1.13, 0.149, 0.102, 0.091, 0], [1.06, 0.158, 0.105, 0.1, 0], [0.98, 0.18, 0.113, 0.123, -0.004], [0.9, 0.193, 0.12, 0.134, -0.006], [0.8, 0.193, 0.126, 0.134, -0.004], [0.65, 0.186, 0.13, 0.13, 0], [0.5, 0.186, 0.138, 0.136, 0], [0.38, 0.194, 0.148, 0.146, 0], [0.3, 0.2, 0.154, 0.152, 0]];
const SKIRT = [[0.62, 0.168, 0.118, 0.116, 0], [0.4, 0.158, 0.118, 0.116, 0], [0.2, 0.146, 0.116, 0.118, 0.002], [0.085, 0.144, 0.12, 0.122, 0.004]];
const MAN = [[1.512, 0.084, 0.072, 0.08, -0.018], [1.49, 0.14, 0.088, 0.094, -0.02], [1.462, 0.19, 0.104, 0.106, -0.019], [1.42, 0.203, 0.12, 0.112, -0.015], [1.34, 0.197, 0.13, 0.114, -0.009], [1.26, 0.186, 0.128, 0.111, -0.004], [1.18, 0.177, 0.122, 0.108, 0], [1.1, 0.176, 0.12, 0.109, 0], [1.0, 0.189, 0.126, 0.122, 0], [0.9, 0.201, 0.133, 0.137, -0.002], [0.75, 0.208, 0.143, 0.145, 0], [0.6, 0.214, 0.152, 0.152, 0], [0.46, 0.22, 0.16, 0.16, 0]];

/** The lady of that winter: a coat close at the waist, fur at the neck and the hem, a narrow skirt to the ankle, and a muff. A list of { mesh, update() } */
function ladyCoat(person, material, { cloth: hex = 0x1b2c58, skirt = 0x141b30, pelt = 0x2a1c14 } = {}) {
  const cloth = look(hex, KIND.cloth, { extra: 0.5 }), hair = look(pelt, KIND.cloth, { extra: 0.9 }), under = look(skirt, KIND.cloth, { extra: 0.4 }), jet = look(0x08080a, KIND.plain, { extra: 0.95 }), glove = look(0x1c1512, KIND.plain, { extra: 0.6 });
  // The trunk: seams that draw it in at the waist, and folds that are pulled together there
  const drawn = (y, a) => -0.0028 * [0.62, -0.62, 2.45, -2.45, Math.PI].reduce((sum, at) => sum + bell(Math.atan2(Math.sin(a - at), Math.cos(a - at)), 0, 0.045), 0) * soft(1.46, 1.36, y) + 0.0032 * bell(y, 1.14, 0.05) * Math.sin(a * 13 + y * 60) + 0.0025 * Math.sin(a * 5 + y * 22) * soft(1.3, 1.45, y);
  const fall = (y, a) => drawn(1.2, a) * soft(0.9, 1.08, y) + soft(1.02, 0.45, y) * (0.0095 * Math.sin(a * 6 + 0.9 + 0.5 * Math.sin(y * 5)) + 0.004 * Math.sin(a * 11 + y * 4)) - 0.012 * bell(a, 0.16, 0.05) * soft(1.0, 0.6, y);
  const top = piece(), low = piece(), narrow = piece();
  shell(top, LADY, 1.505, 1.055, cloth, drawn, { rows: 30, around: 72 });
  shell(low, LADY, 1.1, 0.3, cloth, fall, { rows: 34, around: 84, turnIn: 0.05 });
  // A belt of the same cloth, and the edge where the coat closes, a little to one side, with three large buttons of jet
  laid(low, [[1.142, 0.002], [1.14, 0.0065], [1.108, 0.0075], [1.105, 0.002]].map(([y, o]) => Array.from({ length: 65 }, (_, j) => round(between(LADY, y), j / 64 * TAU, o + 0.002))), look(hex, KIND.cloth, { extra: 0.9 }));
  laid(top, grid(24, 2, (i, j) => { const y = lerp(1.47, 1.08, i), a = lerp(0.1, 0.24, i) + (j - 0.5) * 0.09; return round(between(LADY, y), a, 0.0052 - 0.004 * j); }), cloth, (i, j) => j * 0.8, { closed: false });
  for (const y of [1.33, 1.24, 1.02]) { const row = between(LADY, y), a = 0.02; disc(y > 1.06 ? top : low, round(row, a, 0.006), 0.017, jet, [Math.sin(a), 0, Math.cos(a)]); }
  // Fur: a deep collar that lies on the shoulders and falls in front, a hem of it, and the muff in which both hands are
  roll(top, (j) => { const a = j * TAU, q = Math.cos(a); return [Math.sin(a) * 0.113, 1.503 - 0.056 * Math.max(0, q) ** 2 + 0.02 * Math.max(0, -q), -0.016 + q * 0.094]; }, 0.044, hair, 5, { sides: 18 });
  roll(low, (j) => round(between(LADY, 0.315), j * TAU, 0.004), 0.034, hair, 9, { around: 130 });
  shell(narrow, SKIRT, 0.62, 0.085, under, (y, a) => soft(0.5, 0.1, y) * (0.006 * Math.sin(a * 4 + 1) + 0.004 * Math.sin(a * 9 + y * 6)), { rows: 16, around: 48, turnIn: 0.03 });
  const muff = piece(), at = [0, 1.115, 0.2], ends = 0.135, N = Math.round(34 * FINE), K = Math.round(40 * FINE), rand = mulberry32(21);
  laid(muff, Array.from({ length: N + 1 }, (_, i) => { const u = (i / N - 0.5) * 2, r = 0.088 * Math.max(0.42, (1 - Math.abs(u) ** 5) ** 0.5); return Array.from({ length: K + 1 }, (_, j) => { const a = j / K * TAU, R = r * (0.93 + 0.13 * Math.sin(a * 9 + u * 11) * Math.sin(u * 17 + a * 4) + (j && j < K ? (rand() - 0.5) * 0.16 : 0)); return [at[0] + u * ends, at[1] + Math.sin(a) * R * 1.06, at[2] + Math.cos(a) * R]; }); }), hair, (i, j) => 0.3 * (0.5 + 0.5 * Math.sin(j * 70 + i * 41)) + 0.35 * Math.max(0, -Math.sin(j * TAU)));
  const parts = [wears(top, person, material, 'Coat', BONE.chest), wears(low, person, material, 'Coat', BONE.pelvis), wears(narrow, person, material, 'Skirt', BONE.pelvis), wears(muff, person, material, 'Muff', BONE.chest), ...sleeves(person, material, cloth, { wide: 0.98, long: 0.5, cuff: 0.043, band: hair }), ...shoes(person, material, 0x14100e, true)];
  // Gloves up to under the sleeves
  [1, -1].forEach((side, k) => { const g = piece(), sin = Math.sin(HANG) * side, cos = -Math.cos(HANG); laid(g, [[0.47, 0.036], [0.53, 0.033], [0.56, 0.032], [0.6, 0.034], [0.66, 0.03], [0.7, 0.014]].map(([d, r]) => Array.from({ length: 17 }, (_, j) => { const a = j / 16 * TAU; return [side * 0.185 + sin * d + Math.cos(a) * r * 0.8, 1.43 + cos * d, -0.015 + Math.sin(a) * r * 1.25]; })), glove); parts.push(wears(g, person, material, 'Glove', BONE.fore[k])); });
  person.rig.hold = [{ at: [0.075, 1.115, 0.19], elbow: [0.75, -1, -0.35], grip: 0.6 }, { at: [0.075, 1.115, 0.19], elbow: [0.75, -1, -0.35], grip: 0.6 }];
  return parts;
}

/** The gentleman of that winter: an overcoat to the knee with a collar of velvet, a white scarf, trousers with a crease, and an umbrella on which he leans */
function overcoat(person, material, { cloth: hex = 0x2b2a2c, trousers = 0x3a3b40, umbrella = true, walks = false, floor = 0 } = {}) {
  const cloth = look(hex, KIND.cloth, { extra: 0.5 }), velvet = look(0x07070a, KIND.cloth, { extra: 1 }), wool = look(trousers, KIND.cloth, { extra: 0.4 }), white = look(0xe6e2d8, KIND.cloth, { extra: 0.8 }), horn = look(0x0c0a09, KIND.plain, { extra: 0.8 });
  const back = (a) => Math.atan2(Math.sin(a - Math.PI), Math.cos(a - Math.PI));
  const shape = (y, a) => -0.0026 * (bell(back(a), 0, 0.03) + bell(Math.abs(back(a)), 0.95, 0.04)) + 0.0028 * Math.sin(a * 5 + y * 17) * soft(1.46, 1.38, y) + 0.003 * bell(y, 1.12, 0.05) * Math.sin(a * 11 + y * 50);
  // (behind it is open from the hips down, one side laid over the other)
  const fall = (y, a) => shape(1.0, a) * 0.6 + soft(1.0, 0.5, y) * (0.008 * Math.sin(a * 5 + 1.7) + 0.0045 * Math.sin(a * 9 + y * 4)) + (0.011 * soft(-0.02, 0.02, back(a)) * soft(0.9, 0.2, back(a)) - 0.004 * bell(back(a), -0.03, 0.03)) * soft(0.96, 0.8, y) - 0.012 * bell(a, 0.45, 0.035) * soft(1.0, 0.7, y) + (walks ? 0.075 * soft(0.95, 0.5, y) * Math.cos(a) ** 2 : 0);
  const top = piece(), low = piece();
  shell(top, MAN, 1.512, 1.04, cloth, shape, { rows: 30, around: 72 });
  shell(low, MAN, 1.09, 0.46, cloth, fall, { rows: 30, around: 88, turnIn: 0.05 });
  // The padded shoulders end in a seam; two rows of buttons, two more behind over the vent, flaps of pockets
  for (const side of [-1, 1]) {
    for (const y of [1.3, 1.19, 1.05]) disc(y > 1.06 ? top : low, round(between(MAN, y), side * 0.45, 0.004), 0.0125, horn, [Math.sin(side * 0.45), 0, Math.cos(side * 0.45)]);
    disc(low, round(between(MAN, 1.085), Math.PI + side * 0.42, 0.004), 0.0115, horn, [Math.sin(Math.PI + side * 0.42), 0, Math.cos(Math.PI + side * 0.42)]);
    laid(low, grid(4, 10, (i, j) => { const a = side * lerp(0.95, 1.75, j); return round(between(MAN, 0.985 - 0.058 * i), a, 0.013 - 0.004 * i + 0.002 * Math.sin(j * Math.PI)); }), cloth, (i) => (i > 0.9 ? 0.7 : 0), { closed: false });
    // Lapels, wide and pointed
    laid(top, grid(18, 5, (i, j) => { const y = lerp(1.27, 1.485, i), a = side * lerp(0.05 + 0.2 * i, 0.16 + 0.62 * soft(0, 0.72, i) * (i > 0.8 ? 1 - (i - 0.8) * 1.4 : 1), j); return round(between(MAN, y), a, 0.0085 + 0.004 * Math.sin(j * Math.PI)); }), cloth, (i, j) => (j > 0.9 ? 0.5 : 0), { closed: false });
  }
  // The collar of velvet, turned down behind and at the sides
  const turned = (y, r, drop) => Array.from({ length: 49 }, (_, j) => { const a = lerp(0.42, TAU - 0.42, j / 48), q = Math.cos(a); return [Math.sin(a) * r * 1.04, y - drop * Math.max(0, q) ** 1.3, -0.017 + q * r]; });
  laid(top, [turned(1.5, 0.078, 0.02), turned(1.548, 0.0765, 0.045), turned(1.5535, 0.082, 0.046), turned(1.543, 0.093, 0.044), turned(1.512, 0.109, 0.036), turned(1.488, 0.128, 0.028), turned(1.484, 0.124, 0.028)], velvet, (i, j) => (i > 0.9 ? 0.6 : 0), { closed: false });
  // A silk scarf, white, wound once and laid over itself in front
  roll(top, (j) => { const a = j * TAU, q = Math.cos(a); return [Math.sin(a) * 0.069, 1.535 - 0.028 * Math.max(0, q) + 0.012 * Math.max(0, -q), -0.013 + q * 0.066]; }, 0.0165, white, 31, { flat: 0.7, sides: 10, around: 80 });
  laid(top, grid(12, 6, (i, j) => { const y = lerp(1.52, 1.36, i), a = lerp(-0.34, 0.3, j) * (1 - 0.35 * i); return round(between(MAN, y), a, 0.004 + 0.006 * (1 - i) + 0.003 * Math.sin(j * 14 + i * 3)); }), white, (i, j) => 0.4 + 0.4 * Math.sin(j * 14 + i * 3 + Math.PI), { closed: false });
  const parts = [wears(top, person, material, 'Coat', BONE.chest), wears(low, person, material, 'Coat', BONE.pelvis), ...sleeves(person, material, cloth, { wide: 1.08, long: 0.535, cuff: 0.047 }), ...shoes(person, material, 0x0b0a0a, false)];
  // Trousers, pressed: a sharp edge before and behind, a break over the shoe
  [1, -1].forEach((side, k) => {
    const m = piece(), rows = [[0.56, 0.066, 0.076], [0.46, 0.064, 0.074], [0.34, 0.061, 0.074], [0.2, 0.058, 0.074], [0.11, 0.0575, 0.077], [0.075, 0.06, 0.084], [0.05, 0.061, 0.082], [0.052, 0.054, 0.074], [0.09, 0.052, 0.07]];
    laid(m, rows.map(([y, w, d], i) => Array.from({ length: 33 }, (_, j) => { const a = j / 32 * TAU, q = Math.cos(a), s = Math.sin(a), edge = Math.abs(q) ** 14 * 0.008; return [side * 0.09 + s * w, y + (i > 3 ? 0.014 * Math.max(0, q) : 0) - (i > 4 ? 0.012 * Math.max(0, -q) : 0), 0.0 + q * (d + edge) + 0.004 * bell(y, 0.1, 0.03) * Math.sin(a * 6)]; })), wool, (i, j) => 0.5 * Math.max(0, Math.abs(Math.sin(j * TAU)) - 0.3));
    parts.push(wears(m, person, material, 'Trousers', BONE.shin[k]));
  });
  if (umbrella) {
    // Rolled, its crook in his left hand, its tip on the pavement
    person.rig.hold = [{ at: [0.1, 0.93, 0.2], elbow: [1, -0.7, -0.5], grip: 0.95 }, null];
    const m = piece(), silk = look(0x0d0d11, KIND.cloth, { extra: 0.8 }), cane = look(0x4a2a16, KIND.plain, { extra: 0.8 }), pole = (list, s1, folds) => laid(m, list.map(([y, r]) => Array.from({ length: 17 }, (_, j) => { const a = j / 16 * TAU, R = r * (1 + (folds ? 0.13 * Math.sin(a * 5 + y * 14) : 0)); return [Math.cos(a) * R, y, Math.sin(a) * R]; })), s1, folds ? (i, j) => 0.5 - 0.5 * Math.sin(j * TAU * 5 + lerp(list[0][0], list[list.length - 1][0], i) * 14) : null);
    pole([[0, 0.002], [0.05, 0.005], [0.052, 0.009], [0.11, 0.012]], horn); pole(Array.from({ length: 14 }, (_, i) => [0.11 + i * 0.045, 0.013 + 0.018 * Math.sin(Math.PI * Math.min(1, i / 11)) ** 0.8]), silk, true); pole([[0.66, 0.009], [0.88, 0.0085]], cane);
    m.tube(Array.from({ length: 12 }, (_, i) => { const a = i / 11 * Math.PI * 1.15; return [0, 0.88 + Math.sin(a) * 0.045, 0.045 - Math.cos(a) * 0.045]; }), 0.0085, 8, cane);
    for (let i = 0; i < m.position.length / 3; i++) if (!m.tint[i * 4 + 3]) m.tint[i * 4 + 3] = 255;
    const stick = wears(m, person, material, 'Umbrella', BONE.pelvis), hand = new THREE.Vector3(), foot = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    stick.update = () => {
      const { mesh } = stick; mesh.visible = !person.hidden; person.rig.handAt(0, hand);
      // (it stands where it stands: only its upper end goes with him)
      if (!mesh.userData.stands) { mesh.userData.stands = true; foot.copy(hand).add(new THREE.Vector3(Math.sin(person.facing) * 0.09 + Math.cos(person.facing) * 0.05, 0, Math.cos(person.facing) * 0.09 - Math.sin(person.facing) * 0.05)); foot.y = floor; }
      mesh.position.copy(foot); hand.sub(foot); mesh.scale.setScalar(Math.max(0.7, hand.length() / 0.9)); mesh.quaternion.setFromUnitVectors(up, hand.normalize());
    };
    stick.floor = foot;
    parts.push(stick);
  }
  return parts;
}

export { ladyCoat, overcoat, sleeves, wears };
