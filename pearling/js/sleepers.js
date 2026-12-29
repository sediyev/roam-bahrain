import * as THREE from 'three/webgpu';
import { clamp, lerp } from './bread.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// Children asleep on a mat under the stars, a cotton sheet over them that rises and falls with their breath, the lamp on their cheeks.
//
// The sheets are made with the neck at the origin and the feet towards +x.

const TAU = Math.PI * 2;

// What lies under the sheet, from the neck to beyond the feet: [how far along, the middle, half as wide as it is at half its height, how high], in metres.
// On the side: a shoulder, the waist, the hip, the knees drawn up in front (towards -z). On the back: chest, hands on the belly, one knee a little up, toes
const ASIDE = [[-0.02, 0, 0.082, 0.2], [0.05, 0, 0.088, 0.242], [0.15, -0.004, 0.09, 0.208], [0.25, 0.004, 0.096, 0.222], [0.35, -0.052, 0.108, 0.172], [0.45, -0.07, 0.1, 0.13], [0.54, -0.01, 0.08, 0.108], [0.61, 0.012, 0.06, 0.1], [0.67, 0.012, 0.05, 0.045], [0.74, 0, 0.05, 0.002]];
const ONBACK = [[-0.02, 0, 0.17, 0.2], [0.07, 0, 0.178, 0.212], [0.2, -0.01, 0.176, 0.206], [0.36, 0, 0.165, 0.182], [0.5, -0.015, 0.15, 0.182], [0.64, -0.03, 0.13, 0.2], [0.8, 0, 0.115, 0.136], [0.94, 0, 0.098, 0.156], [1.02, 0, 0.09, 0.07], [1.1, 0, 0.09, 0.002]];
// Where the cloth is drawn tight: [from x, z, to x, z, how wide, how high] of the few large folds that run from there
const PULLS = {
  side: [[0.07, -0.03, 0.035, -0.27, 0.017, 0.02], [0.08, -0.04, 0.13, -0.27, 0.021, 0.027], [0.08, -0.02, 0.36, -0.12, 0.018, 0.023], [0.25, -0.02, 0.2, -0.27, 0.019, 0.022], [0.36, -0.09, 0.29, -0.28, 0.02, 0.026], [0.41, -0.1, 0.46, -0.28, 0.021, 0.026], [0.27, 0.02, 0.6, 0.0, 0.017, 0.011], [0.06, 0.03, 0.1, 0.27, 0.024, 0.016], [0.25, 0.03, 0.3, 0.27, 0.026, 0.016], [0.6, 0.0, 0.66, -0.26, 0.022, 0.012]],
  back: [[0.05, -0.12, 0.14, -0.33, 0.026, 0.016], [0.06, 0.12, 0.12, 0.33, 0.026, 0.016], [0.1, -0.1, 0.58, -0.03, 0.026, 0.013], [0.1, 0.1, 0.5, 0.02, 0.024, 0.011], [0.62, -0.06, 0.52, -0.33, 0.028, 0.018], [0.65, -0.05, 0.76, -0.33, 0.028, 0.017], [0.66, 0, 0.92, 0.04, 0.022, 0.012], [0.94, 0.04, 0.86, 0.32, 0.026, 0.013], [0.4, 0.12, 0.42, 0.33, 0.028, 0.015]]
};

/** One cotton sheet over a sleeper who is k times as large as those above: its hem turned over below the chin, its sides tucked under */
function sheet(m, k, how, tint, seed) {
  const keys = how === 'side' ? ASIDE : ONBACK, rand = mulberry32(seed), r = Array.from({ length: 6 }, () => rand() * TAU), near = how === 'side' ? 0.265 : 0.34, long = keys[keys.length - 1][0] + 0.015, y0 = 0.038;
  // (a curve through all of them, without a kink)
  const body = (x) => { let i = 1; while (i < keys.length - 1 && keys[i][0] < x) i++; const at = (n) => keys[clamp(n, 0, keys.length - 1)], [o, a, b, c] = [at(i - 2), at(i - 1), at(i), at(i + 1)], w = b[0] - a[0], t = clamp((x - a[0]) / w); return a.map((v, n) => { const p = (b[n] - o[n]) / (b[0] - o[0]) * w, q = i === keys.length - 1 ? 0 : (c[n] - v) / (c[0] - a[0]) * w; return v + t * (p + t * (3 * (b[n] - v) - 2 * p - q + t * (2 * (v - b[n]) + p + q))); }); };
  const high = (x, z) => {
    const [, c, w, h] = body(x), q = Math.abs(z - c) / w, lies = h / (1 + q ** 3.3), edge = clamp((near - Math.abs(z)) / 0.03), end = clamp((long - x) / 0.03);
    let y = lies;
    for (const [ax, az, bx, bz, wide, much] of PULLS[how]) {
      const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), t = ((x - ax) * dx + (z - az) * dz) / (l * l), d = ((x - ax) * dz - (z - az) * dx) / l / (wide * lerp(0.7, 1.25, clamp(t)));
      if (t > -0.1 && t < 1.15) y += much * Math.min(1, (t + 0.1) * 3.5) * Math.min(1, (1.15 - t) * 6) * (Math.exp(-d * d) - 0.45 * Math.exp(-((d - 1.75) ** 2)));
    }
    y += 0.0016 * Math.sin(x * 61 + z * 37 + r[0]) + 0.0012 * Math.sin(z * 83 - x * 29 + r[1]);
    return Math.max(0.0035, y) * Math.sqrt(edge * (2 - edge)) * Math.sqrt(end * (2 - end));
  };
  // (off: so far above the cloth, along its own upright)
  const point = (x, z, off = 0) => {
    const e = 0.004, y = high(x, z), sx = (high(x + e, z) - y) / e, sz = (high(x, z + e) - y) / e, l = Math.hypot(sx, 1, sz);
    return [(x - sx / l * off) * k, y0 + (y + off / l) * k, (z - sz / l * off + 0.004 * Math.sin(x * 11 + r[2])) * k];
  };
  const cloth = look(tint, KIND.cloth, { extra: 0.35, glow: 0.05 }), lining = look(0xb7a88c, KIND.cloth, { extra: 0.35, glow: 0.05 }), line = look(0x5b2a26, KIND.cloth, { extra: 0.35, glow: 0.04 });
  const n = PHONE ? 34 : 92, w = PHONE ? 30 : 76, across = (j, count = w) => (1 - j / count * 2) * near, first = 0.0;
  m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: w + 1 }, (_, j) => point(lerp(first, long, i / n), across(j)))).reverse(), cloth, { both: true });
  // The hem, turned over: a round edge towards the chin, a hand's breadth of the paler side with two woven lines, the edge of the cloth
  const over = [[0.014, -0.002], [0.003, -0.0015], [-0.003, 0.002], [-0.0025, 0.0065], [0.004, 0.0095], [0.016, 0.0095], [0.032, 0.0085], [0.048, 0.0078], [0.062, 0.0074], [0.0665, 0.0062], [0.067, 0.0008]].map(([x, off]) => Array.from({ length: w + 1 }, (_, j) => point(first + x, across(j) * 0.997, off)));
  m.skin(over.reverse(), lining, { both: true });
  for (const x of [0.044, 0.053]) m.skin([[x + 0.0035, 0.0088], [x, 0.0089]].map(([a, off]) => Array.from({ length: w + 1 }, (_, j) => point(first + a, across(j) * 0.99, off))), line, { both: true });
}

/** Black hair combed to both sides of a parting, in the bind measures of engine/head.js, and two plaits: for a head that is bare otherwise */
function hair(m) {
  const n = PHONE ? 34 : 78, k = 12, rand = mulberry32(4), tone = Array.from({ length: n + 1 }, () => 0.75 + 0.6 * rand());
  for (const e of [1, -1]) {
    const first = m.position.length / 3, s = look(0x1d1410, KIND.plain, { extra: 0.05 });
    const point = (i, j) => {
      const q = i / n, th = (j / k) ** 0.9 * lerp(1.18, 1.36, Math.sin(q * Math.PI)), front = 1.02 - 0.62 * (j / k) ** 1.6, a = lerp(front, -2.02, q), swept = a - 0.25 * (j / k) ** 2 * (1 - q);
      const lies = 1 + (0.055 + 0.022 * Math.sin(q * 160) * (j / k) + 0.02 * Math.sin(q * 61 + j * 0.4)) * Math.min(1, j / 1.6 + 0.12) * Math.min(1, q * 14 + 0.35);
      return [e * Math.sin(th) * 0.0775 * lies, 1.667 + Math.cos(th) * Math.cos(swept) * 0.0865 * lies, -0.02 + Math.cos(th) * Math.sin(swept) * 0.098 * lies];
    }, rows = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => point(i, e > 0 ? j : k - j)));
    m.skin(rows.reverse(), s, { at: (i, j) => [i * 0.02, j * 0.1] });
    for (let i = first; i < m.position.length / 3; i++) for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.min(255, Math.round(m.tint[i * 4 + c] * tone[Math.floor((i - first) / (k + 1)) % (n + 1)]));
    // The plait, from behind the ear over the shoulder: three strands, each over the next
    const path = (t) => [e * lerp(0.052, 0.098, Math.sin(t * 2.2)), 1.6 - 0.25 * t, -0.075 + 0.13 * t * t + 0.02 * Math.sin(t * 5)];
    for (let q = 0; q < 3; q++) m.tube(Array.from({ length: PHONE ? 14 : 30 }, (_, i, all) => { const t = i / (PHONE ? 13 : 29), a = t * 21 + q * TAU / 3, [x, y, z] = path(t), w = 0.0085 * (1 - 0.45 * t); return [x + Math.cos(a) * w * 1.25, y, z + Math.sin(a * 2) * w * 0.55]; }), (t) => 0.0086 * (1 - 0.5 * t), 6, s);
  }
}

/** A pillow with the hollow a head has made in it; s: how large, x: where its middle is from the sleeper's neck */
function pillow(m, x, s, tint, seed) {
  const n = PHONE ? 18 : 34, P = (i, j) => { const u = i / n * 2 - 1, v = j / n * 2 - 1, full = Math.max(0, (1 - Math.abs(u) ** 3.4) * (1 - Math.abs(v) ** 3.4)) ** 0.5, hollow = Math.exp(-(u * u * 2.6 + v * v * 3.4)); return [x + u * 0.2 * s, 0.03 + (0.115 * full - 0.056 * hollow + (0.004 * Math.sin(u * 13 + v * 5 + seed) + 0.005 * Math.sin(Math.atan2(v, u) * 9 + seed) * Math.hypot(u, v)) * full) * s, v * 0.27 * s]; };
  m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => P(i, n - j))), look(tint, KIND.cloth, { extra: 0.4, glow: 0.04 }), { both: true });
}

/** What a sleeper lies on and under, for `meshOf`: the neck at the origin, the feet towards +x; on the side the face looks to -z */
export function bedding(m, { how, size, tint, cushion, seed }) {
  sheet(m, size / (how === 'side' ? 0.405 : 0.66), how, tint, seed);
  pillow(m, how === 'side' ? -0.1 : -0.11, how === 'side' ? 0.62 : 0.76, cushion, seed);
}

const _at = new THREE.Vector3(), _hip = new THREE.Vector3(), BREATH = { side: 2.0, back: 1.55 };
/** p (js/people.js) lies there asleep from now on, the feet towards `turn` (0: the south, a quarter: the east). clock() tells the time their breath goes by */
export function layDown(p, there, turn, how, clock) {
  const { rig } = p, k = rig.s, side = how === 'side';
  Object.assign(p, { x: there.x, z: there.z, hidden: false, way: p.way || {}, gaze: null, mood: null });
  p.update = (dt) => {
    const breath = Math.sin(clock() * BREATH[how] + there.x * 9);
    _at.set(there.x, side ? 0.126 : 0.134 + 0.002 * breath, there.z);
    rig.lie(dt, _at, turn, side ? 1.42 : 0.16, side ? 0.0 : 0.34, [[0.08, 0.98, 0.1], [0.08, 0.98, 0.1]]);
    // (their arms and legs are the sheet's affair: here they are drawn together in the breast and in the hip)
    for (let b = 3; b < 15; b++) rig.writeBone(b, rig.headQ, _hip.set(there.x + Math.sin(turn) * (b < 7 ? 0.2 : 0.5) * k, _at.y, there.z + Math.cos(turn) * (b < 7 ? 0.2 : 0.5) * k), 1e-4);
  };
  return p;
}
/** How much a chest has risen, 0.98 .. 1.02 */
export const rise = (time, how, x) => 1 + 0.022 * Math.sin(time * BREATH[how] + x * 9);

/** Lids that are shut, for a sleeper seen from near: a thin shell on each ball, under the lids of the face, which leave a slit; and the lashes. In the measures of a head at rest */
function shutEyes(material, skin, { wide = 0, age = 0 }) {
  const m = new Masonry({ x: 0, z: 0 }), lid = look(skin, KIND.plain, { extra: 0.3 }), lash = look(0x1c120d, KIND.plain, { extra: 0.1 }), grown = 1 + 0.24 * clamp(-age), r = 0.0122 * grown + (PHONE ? 0.0015 : 0.00045); // (the coarser balls of the phones stand out farther)
  for (const e of [1, -1]) {
    const x0 = e * 0.0315 * (1 + 0.045 * wide * grown), on = (a, up, k = 1) => [x0 + Math.sin(a) * Math.cos(up) * r * k, 1.627 + Math.sin(up) * r * k, 0.0652 + Math.cos(a) * Math.cos(up) * r * k];
    // (it takes the light nearly as flat as the cheek beside it, so that no ball stands out)
    const at = Array.from({ length: 11 }, (_, i) => Array.from({ length: 15 }, (_, j) => { const a = (j / 7 - 1) * 1.55, up = 1.25 - i * 0.25; return m.vertex(on(a, up), [Math.sin(a) * 0.45 + e * 0.25, Math.sin(up) * 0.45, 0.5 + 0.4 * Math.cos(a)], lid, a * r, up * r); }));
    for (let i = 0; i < 10; i++) for (let j = 0; j < 14; j++) { const [a, b, c, d] = [at[i][j], at[i][j + 1], at[i + 1][j + 1], at[i + 1][j]]; m.triangle(a, d, c); m.triangle(a, c, b); }
    m.tube(Array.from({ length: 13 }, (_, i) => { const t = i / 6 - 1; return on(t * 1.2, -0.42 + 0.34 * t * t, 1.015); }), (t) => 0.0008 * Math.sin(Math.PI * clamp(t, 0.12, 0.88)), 4, lash);
  }
  return Object.assign(meshOf(m, material, 'Lids'), { frustumCulled: false });
}

/** girl and boy: people (js/people.js) who lie down as long as `on(true)`; at(x, y, z) gives a place in the world */
export function createSleepers(material, girl, boy, at) {
  // The boy in front, on his side; behind him his sister on her back; their heads to the hut
  const group = new THREE.Group(), PLACES = [{ p: girl, x: 0.65, z: -0.82, how: 'back', tint: 0x55666f, cushion: 0x8b4a35, seed: 7 }, { p: boy, x: 1.72, z: -1.15, how: 'side', tint: 0x86493a, cushion: 0xa99778, seed: 21 }], locks = new Masonry({ x: 0, z: 0 });
  group.name = 'Asleep';
  hair(locks);
  const plaits = Object.assign(meshOf(locks, material, 'Hair'), { castShadow: true, receiveShadow: true, frustumCulled: false }), covers = PLACES.map(({ p, x, z, ...more }) => {
    const m = new Masonry({ x: 0, z: 0 });
    bedding(m, { ...more, size: p.rig.s });
    const o = Object.assign(meshOf(m, material, 'Sheet'), { castShadow: true, receiveShadow: true });
    o.position.set(x, 0, z);
    o.rotation.y = -Math.PI / 2;
    group.add(o);
    return o;
  });
  const lids = [shutEyes(material, 0x8f6446, { wide: 0.4 }), shutEyes(material, 0xb0835f, { wide: 1.6, age: -1 })], onHead = (o, { rig }) => {
    o.quaternion.copy(rig.headQ);
    o.scale.setScalar(rig.s * rig.headScale);
    o.position.set(0, -1.52, 0.012).multiplyScalar(rig.s * rig.headScale).applyQuaternion(rig.headQ).add(rig.headAt);
  };
  const was = PLACES.map(({ p }) => p.update), time = () => clock;
  let clock = 0;
  return {
    group, worn: [plaits, ...lids], boy: PLACES[1],
    /** How high the sheet over the boy is raised just now */
    get lift() { return rise(clock, 'side', at(PLACES[1].x, 0, 0).x); },
    on(yes) {
      group.visible = yes;
      for (const o of [plaits, ...lids]) o.visible = yes;
      PLACES.forEach(({ p, x, z, how }, i) => {
        p.update = was[i];
        // (a girl takes off her hood to sleep)
        if (p === girl) p.rig.dress({ ...p.o, wears: yes ? { head: 0, shaved: true } : null });
        if (yes) layDown(p, at(x, 0, z), 0, how, time);
      });
    },
    update(dt) {
      if (!group.visible) return;
      clock += dt;
      covers.forEach((o, i) => { o.scale.y = rise(clock, PLACES[i].how, at(PLACES[i].x, 0, 0).x); });
      onHead(plaits, girl);
      PLACES.forEach(({ p }, i) => onHead(lids[i], p));
    }
  };
}
