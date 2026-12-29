import * as THREE from 'three/webgpu';
import { clamp, ease, lerp, near, span } from './bread.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { PHONE } from './stage.js';

// The first steps: a child of a year, who has let go of what he held on to, and the hands he falls into. Nobody at one year walks as grown people
// do: the legs are short and bowed, the feet flat and far apart, the arms up like a rope dancer's, and each step is a fall that the next one catches.
//
// Places are the world's, in metres; the child goes from `from` to `to`, where the mother sits.

/** What a child of one year is, for PersonRig.dress(): a big round head, no neck, short thick limbs, the little hair there is, a shirt to the knees */
export const BABY = {
  outfit: 'boy', scale: 0.405, girth: 1.42, headScale: 1.98, sunk: 0.055,
  wears: { head: 0, shaved: true, slit: false, topColor: 0xcdbf9f, robeColor: 0xcdbf9f, robeHem: 0.43, robeWidth: 1.95, loose: 0.24, sleeve: 0.2, cuff: 0.092, wear: 0.45, skin: 0xb0835f, hair: 0x1f1612 },
  face: { noseLong: -1, noseWide: 0.5, noseHigh: -1.6, lips: 0.15, wide: 1.5, jaw: -0.4, chin: -0.4, brow: -1.6, thin: -1.4, eyes: 1.6, mouthWide: -1.3, skull: 1.4, age: -1 }
};
/** Her dress in the evening: sleeves of a width that slides back to the elbow when she stretches out her arms */
export const LONG = 0.5, SHORT = 0.29;

const V = (x, y, z) => new THREE.Vector3(x, y, z), _m = new THREE.Matrix4(), _p = V(0, 0, 0), _q = new THREE.Quaternion(), _s = V(1, 1, 1), _u = V(0, 0, 0), _w = V(0, 0, 0);
const SIDES = [1, -1], LEVEL = 0.8, FEET = 0.092; // how high the hips are (m in the rig's measures: grown people's are at 0.96), how far each foot stands out (m)

/** A place in the world as a hand's place in the measures of somebody who sits or stands: [out, up, ahead] */
export function reach(p, i, at, out) {
  const dx = at.x - p.x, dz = at.z - p.z, c = Math.cos(p.facing), s = Math.sin(p.facing), k = p.rig.s;
  out[0] = SIDES[i] * (dx * c - dz * s) / k;
  out[1] = at.y / k;
  out[2] = (dx * s + dz * c) / k;
  return out;
}

/** What lies on the ground of her dress when she sits for him: soft folds that run from the lap over the knees and out, a sewn hem with a border. x to her left, z ahead */
export function createSkirt(material) {
  const m = new Masonry({ x: 0, z: 0 }), n = PHONE ? 100 : 150, cloth = look(0x4b2626, KIND.cloth, { extra: 0.3, glow: PHONE ? 0 : 0.08 }), gold = look(0x7d5c2c, KIND.cloth, { extra: 0.2, glow: 0.04 }), dark = look(0x2a1616, KIND.cloth, { extra: 0.3 });
  // (thighs and shins under it: from, to, how thick)
  const limbs = [1, -1].flatMap((e) => [[e * 0.08, 0.13, 0.0, e * 0.29, 0.115, 0.25, 0.085], [e * 0.29, 0.1, 0.25, -e * 0.02, 0.06, 0.36, 0.06]]);
  const under = (x, z) => limbs.reduce((h, [ax, ay, az, bx, by, bz, r]) => { const dx = bx - ax, dz = bz - az, t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)), d = Math.hypot(x - ax - dx * t, z - az - dz * t) / r; return Math.max(h, (lerp(ay, by, t) + r * 0.8) / (1 + (d * 0.72) ** 3.4)); }, 0);
  const point = (a, t, off = 0) => {
    const front = Math.cos(a), R = lerp(0.36, 0.53, (front + 1) / 2) + 0.07 * Math.sin(a) ** 2 + 0.016 * Math.sin(a * 5 + 1) + 0.012 * Math.sin(a * 11 + 2.2 * Math.sin(a * 3)), r = lerp(0.03, R, t), x = Math.sin(a) * r, z = Math.cos(a) * r;
    const fold = (0.5 + 0.5 * Math.sin(a * 13 + 1.5 * Math.sin(a * 3 + 0.7) + t * 1.6)) ** 1.7 + 0.45 * (0.5 + 0.5 * Math.sin(a * 23 + 2 * Math.sin(a * 5) - t * 2.3)) ** 2, y = under(x, z) * (1 - clamp((t - 0.86) / 0.14) ** 2) + fold * 0.033 * span(0.2, 0.7, t) * (1 - 0.45 * span(0.8, 1, t)) + 0.13 * (1 - span(0, 0.45, t)) + 0.006;
    return [x, y + off, z];
  };
  const ring = (t, off = 0, k = 1) => Array.from({ length: n + 1 }, (_, j) => { const p = point(-(j % n) / n * 6.2832, t, off); return [p[0] * k, p[1], p[2] * k]; }), rows = PHONE ? 24 : 34;
  m.skin(Array.from({ length: rows + 1 }, (_, i) => ring(1 - i / rows * 1)), cloth, { both: true, closed: true });
  m.skin([ring(1, -0.006, 0.99), ring(1, -0.002, 1.006), ring(1, 0.003, 1.006), ring(0.992, 0.0045), ring(0.974, 0.0035)], gold, { both: true, closed: true });
  for (const t of [0.962, 0.948]) m.skin([ring(t, 0.0028), ring(t - 0.007, 0.0028)], t > 0.955 ? dark : gold, { both: true, closed: true });
  return Object.assign(meshOf(m, material, 'Skirt'), { castShadow: true, receiveShadow: true, visible: false });
}

/** Thin bangles of silver and glass that go with an arm of somebody: they hang at the wrist and ride up when the arm is lifted */
export function createBangles(material) {
  const m = new Masonry({ x: 0, z: 0 });
  [[0, 0x9a948a], [0.006, 0x5d1f1c], [0.012, 0x9a948a], [0.021, 0x2f4a44]].forEach(([y, tint], n) => {
    const r = 0.0335 + 0.0012 * (n % 2), ring = Array.from({ length: 7 }, (_, i) => { const a = i / 6 * 6.2832; return Array.from({ length: 29 }, (_, j) => { const b = -j / 28 * 6.2832, R = r + Math.cos(a) * 0.0019; return [Math.cos(b) * R, y + Math.sin(a) * 0.0019, Math.sin(b) * R * 0.86]; }); });
    m.skin(ring, look(tint, KIND.metal, { extra: 0.2 }), { closed: true });
  });
  const geometry = meshOf(m, material, 'Bangles').geometry, mesh = new THREE.InstancedMesh(geometry, material, 2);
  Object.assign(mesh, { name: 'Bangles', frustumCulled: false, castShadow: true, receiveShadow: true, visible: false });
  const down = V(0, -1, 0);
  return {
    mesh,
    /** Onto the arms of p; slide: how far up from the wrist (m) */
    on(p, slide = 0.03) {
      for (let i = 0; i < 2; i++) {
        const hand = p.rig.handAt(i, _p), elbow = p.rig.elbowAt(i, _u), k = p.rig.s;
        _w.copy(hand).sub(elbow).normalize();
        _q.setFromUnitVectors(down, _w);
        mesh.setMatrixAt(i, _m.compose(hand.addScaledVector(_w, -(0.088 + slide) * k), _q, _s.setScalar(k)));
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  };
}

/** Where they are on the ground, by the middle between them and the way to the one who looks on (rad from +x to +z) */
export const LOOK = 0.2;
export const PLACES = (x, z) => {
  const c = Math.cos(LOOK), n = Math.sin(LOOK), at = (right, near1) => ({ x: x + right * n + near1 * c, z: z - right * c + near1 * n });
  return { from: at(0.42, -0.12), to: at(-0.14, 0.02), her: at(-0.5, -0.02) };
};

/**
 * wife and son: people (js/people.js) in one yard; at(x, z) gives a place in the world. from, to: where he starts and where he ends (yard's metres),
 * her: { x, z, facing }. eye: from where one looks, so that both turn their faces a little that way.
 */
export function createSteps(wife, son, at, { from, to, her }) {
  const long = Math.hypot(to.x - from.x, to.z - from.z), way = Math.atan2(to.x - from.x, to.z - from.z), ahead = V(Math.sin(way), 0, Math.cos(way)), left = V(Math.cos(way), 0, -Math.sin(way));
  // Where the feet come down: [how far on, which foot, when it leaves the ground, when it stands again (s after he lets go)]
  const STEPS = [[0.17, 0, 0.9, 1.35], [0.25, 1, 1.85, 2.3], [0.44, 0, 2.95, 3.35], [0.62, 1, 4.25, 4.55], [0.8, 0, 4.6, 4.86], [0.93, 1, 4.9, 5.14], [0.97, 0, 5.2, 5.5]];
  const feet = [V(0, 0, 0), V(0, 0, 0)], hands = [V(0, 0, 0), V(0, 0, 0)], hers = [V(0, 0, 0), V(0, 0, 0)], home = at(0, 0), chest = V(0, 0, 0), sees = V(0, 0, 0), looks = V(0, 0, 0);
  const s = { t: 0, on: false, open: 0, caught: 0, done: 0, sleeve: LONG };
  const line = (d, out) => { out.set(home.x + lerp(from.x, to.x, d), 0, home.z + lerp(from.z, to.z, d)); return out; };
  // How far on he is, by the time since he let go: with every step a little, then all at once
  const gone = (t) => { let d = 0, was = 0; for (const [to1, , a, b] of STEPS) { d = lerp(was, to1, ease(clamp((t - a + 0.12) / (b - a + 0.22)))); if (t < b + 0.1) break; was = to1; } return d; };
  const small = { pelvis: [LEVEL, 0], tilt: 0.1, chest: -0.02, feet: [[0.1, 0, 0], [0.1, 0, 0]], knee: [0.45, 0.1, 1], hands: [[0.3, 1.2, 0.1], [0.3, 1.2, 0.1]], elbow: [1, -0.6, -0.2], head: 0 };
  // (she sits on her heels, her knees on the ground)
  const kneels = { lap: true, pelvis: [0.19, -0.14], tilt: 0.1, chest: 0.12, feet: [[0.07, 0.06, -0.22, true], [0.09, 0.055, -0.2, true]], knee: [0.14, 0.35, 1], hands: [[0.13, 0.25, 0.33], [0.13, 0.25, 0.36]], elbow: [0.8, -0.8, -0.35], head: 0.06 };
  const pose = (dt) => {
    const { t } = s, d = gone(t), walks = clamp((t - 0.7) / 0.4) * (1 - span(5.0, 5.6, t)), fall = span(4.45, 5.35, t), dip = Math.sin(Math.PI * clamp((t - 3.42) / 0.85)), rest = span(5.5, 6.6, t), quiet = 1 - span(4.3, 5.0, t);
    // He leans over the foot that stands, further than he meant to, and back again
    const unrest = 0.022 * Math.sin(s.clock * 2.3) * quiet;
    let sway = unrest;
    for (const [, f, a, b] of STEPS) if (t > a - 0.25 && t < b + 0.35) sway += (f ? 1 : -1) * 0.034 * Math.sin(Math.PI * clamp((t - a + 0.25) / (b - a + 0.6))) * quiet;
    line(d, _p).addScaledVector(left, sway).addScaledVector(ahead, 0.03 * fall);
    son.x = _p.x;
    son.z = _p.z;
    son.facing = way + s.turn + 0.11 * Math.sin(s.clock * 1.7) * quiet - 0.5 * sway;
    // The feet: planted, or on their way in a flat low curve
    for (let i = 0; i < 2; i++) {
      let was = i ? 0.035 : -0.02, now = was, k = 1;
      for (const [to1, f, a, b] of STEPS) if (f === i) { if (t < a) break; was = now; now = to1 + 0.02; k = clamp((t - a) / (b - a)); }
      line(lerp(was, now, ease(k)), feet[i]).addScaledVector(left, SIDES[i] * (FEET - 0.02 * fall));
      feet[i].y = 0.045 * Math.sin(Math.PI * k);
      reach(son, i, feet[i], son.way.feet[i]);
    }
    const y = son.way;
    y.pelvis[0] = LEVEL - 0.115 * dip - 0.05 * fall + 0.02 * Math.abs(Math.sin(s.clock * 2.3)) * quiet;
    y.pelvis[1] = -0.02 - 0.1 * dip + 0.13 * fall;
    y.tilt = 0.12 + 0.3 * dip + 0.16 * fall;
    y.chest = -0.03 + 0.42 * dip * (1 - fall) + 0.42 * fall - 0.14 * rest;
    y.head = -0.12 - 0.12 * fall - 0.16 * rest;
    // The arms go up and out, one higher than the other, whichever way he is about to fall; at last to her
    const free = span(0.1, 0.8, t);
    for (let i = 0; i < 2; i++) {
      const e = SIDES[i], w = 0.17 * Math.sin(s.clock * 2.3 + 0.7) * e * quiet - 2.4 * sway * e, h = y.hands[i];
      const x = lerp(0.36, 0.47, free), up = lerp(1.0, 1.24, free) + w - 0.1 * dip, on = lerp(0.24, 0.2, free) + 0.16 * dip;
      h[0] = lerp(x, 0.2, fall);
      h[1] = lerp(up, 1.12 + 0.1 * rest, fall);
      h[2] = lerp(on, 0.56, fall);
    }
    // Hers: in the lap, held out to him, then round his ribs, and she draws him in
    const open = s.open, take = span(4.75, 5.35, t), hold = span(5.6, 6.8, t);
    line(d, chest).addScaledVector(ahead, 0.05 * fall).setY(0.335);
    for (let i = 0; i < 2; i++) {
      const e = SIDES[i];
      // (her left is on his right; ribs: as far as the hands lie apart)
      _p.set(home.x + her.x, 0, home.z + her.z).addScaledVector(ahead, -0.5 - 0.035 * Math.sin(s.clock * 1.3 + i)).addScaledVector(left, -e * (0.15 + 0.01 * Math.sin(s.clock * 1.7))).setY(0.44 + 0.03 * i + 0.012 * Math.sin(s.clock * 2.1 + i * 2));
      _w.copy(chest).addScaledVector(left, -e * lerp(0.105, 0.075, hold)).addScaledVector(ahead, lerp(0.02, -0.075, hold)).add({ x: 0, y: i ? 0.02 * hold : 0.09 * hold, z: 0 });
      hers[i].copy(_p).lerp(_w, take);
      const h = wife.way.hands[i], lap = [0.13, 0.25, 0.33 + 0.03 * i];
      reach(wife, i, hers[i], hands[i].toArray(tmp));
      for (let c = 0; c < 3; c++) h[c] = lerp(lap[c], tmp[c], open);
    }
    wife.way.chest = lerp(0.12, lerp(0.34, lerp(0.42, 0.24, hold), take), open) + 0.01 * Math.sin(s.clock * 1.1);
    wife.way.head = 0.06 + 0.1 * hold;
    wife.rig.grip = [lerp(0.3, lerp(0.02, 0.24, take), open), lerp(0.3, lerp(0.02, 0.24, take), open)];
    son.rig.grip = [lerp(0.25, 0.4, fall), lerp(0.15, 0.4, fall)];
    s.sleeve += (lerp(LONG, SHORT, open * (1 - 0.25 * hold)) - s.sleeve) * near(dt, 0.18);
    wife.rig.cuffs(s.sleeve, lerp(0.088, 0.098, open));
    // They look at each other, but keep their faces a little to us: more with the eyes than with the head
    son.gaze = Object.assign(sees, wife.rig.headAt, { heed: 0.52 });
    sees.y += 0.012; // (from eye to eye: his are lower over his neck than hers)
    wife.gaze = Object.assign(looks, son.rig.headAt, { heed: 0.42 });
    looks.y -= 0.012;
    wife.mood = open > 0.4 ? 'smile' : null;
    son.mood = t > 2.4 && t < 4.4 ? null : t > 0.4 ? 'smile' : null;
  };
  const tmp = [0, 0, 0];
  Object.assign(s, {
    clock: 0, turn: 0, long,
    /** How far they are apart still, 1 .. 0 */
    get apart() { return 1 - gone(s.t); },
    /** From the start again; turn: how far he turns to the one who looks on (rad) */
    start(turn) { son.way = small; wife.way = kneels; Object.assign(s, { t: 0, on: false, open: 0, sleeve: LONG, clock: 0, turn }); pose(1); },
    go() { s.on = true; },
    update(dt) {
      s.clock += dt;
      s.open += ((s.on ? 1 : 0) - s.open) * near(dt, 0.35);
      if (s.on) s.t += dt;
      pose(dt);
    }
  });
  return s;
}
