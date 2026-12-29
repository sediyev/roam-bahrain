import * as THREE from 'three/webgpu';
import { clamp, lerp } from './bread.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// Children asleep on a mat under the stars, a cotton sheet over them that rises and falls with their breath, the lamp on their cheeks.
//
// They lie along the x axis: the head at `at`, the feet towards +x, in the yard's metres.

const TAU = Math.PI * 2, bump = (x, at, wide) => Math.exp(-(((x - at) / wide) ** 2));

/** The sheet over somebody s times as big as a grown person: turned back over the chest, a knee drawn up under it, folds from one to the other */
function sheet(m, at, s, tint, seed) {
  const rand = mulberry32(seed), r = Array.from({ length: 12 }, () => rand() * TAU), long = 1.36 * s, n = PHONE ? 30 : 64, k = PHONE ? 22 : 44, y0 = 0.045;
  const cloth = look(tint, KIND.cloth, { extra: 0.35, glow: 0.05 }), lining = look(0xb9ab90, KIND.cloth, { extra: 0.35, glow: 0.05 });
  const point = (u, v, lift = 0) => {
    // u: from the chest to beyond the feet, v: across, -1 .. 1 (to the south); the knee lies over to the south
    const x = u * long, wide = lerp(0.36, 0.42, u) * s * 1.15, knee = bump(u, 0.46, 0.13), z = v * wide;
    const rise = (0.225 - 0.09 * u) * s, body = Math.max(0, 1 - Math.abs(v * 1.55 + 0.05) ** 2.4) * (1 - clamp((u - 0.84) / 0.12) ** 2) + 0.55 * bump(u, 0.81, 0.045) * bump(v, -0.12, 0.3), bent = knee * bump(v, 0.32, 0.36);
    // Folds: drawn from the shoulder to the knee, from the knee to the feet, and small ones where it lies on the mat
    const pull = Math.sin((v * 7.5 - u * 9.0) + r[0]) * bump(u, 0.24, 0.17) + 0.8 * Math.sin((v * 9 + u * 13) + r[1]) * bump(u, 0.63, 0.14) + 0.5 * Math.sin(v * 17 - u * 21 + r[2]) * bump(u, 0.45, 0.4);
    const edge = clamp((Math.abs(v) - 0.72) / 0.28), lies = edge * (0.5 + 0.5 * Math.sin(u * 31 + r[3] + (v > 0 ? 2 : 0))) * 0.05 * s + 0.004;
    const y = y0 + body * rise + bent * 0.17 * s + 0.024 * s * pull * Math.min(1, body + bent + 0.25) * (1 - edge) + lies + 0.0035 * Math.sin(u * 47 + v * 29 + r[4]) + lift;
    return [at.x + 0.27 * s + x, y, at.z + z + 0.035 * s * Math.sin(u * 9 + r[5]) + 0.012 * Math.sin(u * 27 + r[6]) * edge];
  };
  m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => point(i / n, 1 - j / k * 2))).reverse(), cloth, { both: true });
  // Turned back at the top: a hand's breadth of its other side
  m.skin(Array.from({ length: 7 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => { const t = i / 6, v = 1 - j / k * 2, p = point(0.012 + 0.1 * t, v * 0.985, 0.011 * Math.sin(Math.PI * Math.min(1, t * 1.15 + 0.12)) + 0.002); p[0] -= 0.012 * Math.sin(v * 8 + r[7]) * t; return p; })).reverse(), lining, { both: true });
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

/** A pillow with the hollow a head has made in it */
function pillow(m, at, s, tint, seed) {
  const n = PHONE ? 18 : 32, P = (i, j) => { const u = i / n * 2 - 1, v = j / n * 2 - 1, full = Math.max(0, (1 - Math.abs(u) ** 3.4) * (1 - Math.abs(v) ** 3.4)) ** 0.5, hollow = Math.exp(-((u - 0.05) ** 2 * 3.2 + (v * 1.5) ** 2 * 1.3)); return [at.x - 0.03 * s + u * 0.2 * s * 1.2, 0.03 + (0.115 * full - 0.062 * hollow + 0.006 * Math.sin(u * 13 + v * 5 + seed) * full) * s * 1.25, at.z + v * 0.27 * s * 1.2]; };
  m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => P(i, n - j))), look(tint, KIND.cloth, { extra: 0.4, glow: 0.04 }), { both: true });
}

/** girl and boy: people (js/people.js) who lie down as long as `on(true)`; at(x, y, z) gives a place in the world */
export function createSleepers(material, girl, boy, at) {
  const group = new THREE.Group(), PLACES = [{ p: girl, x: 0.86, z: -1.43, tint: 0x6f7f86, seed: 7 }, { p: boy, x: 0.94, z: -0.87, tint: 0x8c5444, seed: 21 }], locks = new Masonry({ x: 0, z: 0 });
  group.name = 'Asleep';
  hair(locks);
  const plaits = Object.assign(meshOf(locks, material, 'Hair'), { castShadow: true, receiveShadow: true, frustumCulled: false }), covers = PLACES.map(({ p, x, z, tint, seed }) => {
    const m = new Masonry({ x: 0, z: 0 }), k = p.rig.s;
    sheet(m, { x: 0, z: 0 }, k, tint, seed);
    pillow(m, { x: 0, z: 0 }, Math.max(0.56, k), seed === 7 ? 0x8b4a35 : 0xa99778, seed);
    const o = Object.assign(meshOf(m, material, 'Sheet'), { castShadow: true, receiveShadow: true });
    o.position.set(x, 0, z);
    group.add(o);
    return o;
  });
  const head = new THREE.Vector3(), was = PLACES.map(({ p }) => p.update);
  let clock = 0;
  return {
    group, plaits,
    on(yes) {
      group.visible = plaits.visible = yes;
      PLACES.forEach(({ p, x, z }, i) => {
        p.update = was[i];
        // (a girl takes off her hood to sleep)
        if (p === girl) p.rig.dress({ ...p.o, wears: yes ? { head: 0, shaved: true } : null });
        if (!yes) return;
        const small = p === boy, k = p.rig.s, there = at(x, 0, z);
        Object.assign(p, { x: there.x, z: there.z, hidden: false, way: p.way || {}, gaze: null, mood: null });
        // (asleep they are no longer asked where they look or sit)
        p.update = (dt) => {
          const breath = Math.sin(clock * (small ? 2.0 : 1.55) + i * 2);
          head.set(there.x, 0.043 + (small ? 0.1 : 0.115) * k * 1.1 + 0.004 * breath, there.z);
          p.rig.lie(dt, head, Math.PI / 2, small ? 0.5 : 0.22, small ? 0.45 : 0.62, small ? [[0.1, 1.06, 0.19], [0.36, 1.2, 0.04]] : [[0.06, 1.13, 0.2], [0.26, 1.0, 0.02]]);
        };
      });
    },
    update(dt) {
      if (!group.visible) return;
      clock += dt;
      covers.forEach((o, i) => { o.scale.y = 1 + 0.022 * Math.sin(clock * (i ? 2.0 : 1.55) + i * 2); });
      const { rig } = girl;
      plaits.quaternion.copy(rig.headQ);
      plaits.scale.setScalar(rig.s * rig.headScale);
      plaits.position.set(0, -1.52, 0.012).multiplyScalar(rig.s * rig.headScale).applyQuaternion(rig.headQ).add(rig.headAt);
    }
  };
}
