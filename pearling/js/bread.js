import * as THREE from 'three/webgpu';
import { Fn, attribute, cameraViewMatrix, cos, dot, exp, faceDirection, float, floor, max, min, mix, modelNormalMatrix, normalView, normalWorld, positionGeometry, positionLocal, sin, smoothstep, texture, uniform, varying, vec2, vec3 } from 'three/tsl';
import { createHand } from './hands.js';
import { bumpNormal, skyUniforms, tableNoise } from './engine/shading.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// Thin bread on a hot iron plate, by the hands of the one who bakes it. A handful of wet dough is rubbed round and round over the iron, and what
// sticks to it is the bread: a skin no thicker than blotting paper (Harrison, The Arab at Home: "great round pancakes a foot and half in
// diameter and about the thickness of blotting paper"). It dries, browns, comes off at the edge, and is held up against the light.
//
// In the baker's own metres: the middle of the plate is the origin, x to the right, y up, z towards oneself.

const V = (x, y, z) => new THREE.Vector3(x, y, z), TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t, ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); }, span = (a, b, t) => ease((t - a) / (b - a));
const near = (dt, s) => 1 - Math.exp(-dt / s);

const PLATE = 0.235, R = 0.2, N = 96; // m: the iron, the bread; points across the map of it
const BOWL = V(0.33, -0.1, -0.06), STACK = V(-0.375, -0.115, 0.02);
const BEND = 0.045; // m, how tightly the bread bends where it leaves the iron
const TOP = 0.31; // m, how high she holds it up

/** What lies on the iron: how thick, and how far baked, painted by the hand as it goes over it */
class Film {
  constructor(full = false) {
    this.data = new Uint8Array(N * N * 4);
    this.thick = new Float32Array(N * N);
    this.heat = new Float32Array(N * N);
    this.map = new THREE.DataTexture(this.data, N, N);
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    const r = mulberry32(77);
    this.edge = Array.from({ length: 5 }, (_, i) => [r() * TAU, (0.045 + 0.02 * r()) / (1 + i * 0.6)]);
    this.clear();
    if (full) { for (let k = 0; k < N * N; k++) if (this.inside[k] > 0) { this.thick[k] = 0.62; this.heat[k] = 0.62; } this.show(); }
  }

  /** Where the bread may reach: a circle nobody drew with a compass, drawn out a little at the two places where she will take hold of it */
  rim(a) {
    const r = this.edge.reduce((s, [p, k], i) => s + k * Math.sin(a * (i + 2) + p), 0.92), off = Math.abs(Math.atan2(Math.sin(a + Math.PI / 2), Math.cos(a + Math.PI / 2)));
    return r + (0.985 - r) * Math.exp(-(((off - 0.6) / 0.3) ** 2));
  }

  clear() {
    this.thick.fill(0);
    this.heat.fill(0);
    if (!this.inside) {
      this.inside = new Float32Array(N * N);
      this.all = 0;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const x = (i + 0.5) / N * 2 - 1, z = (j + 0.5) / N * 2 - 1, d = this.rim(Math.atan2(z, x)) - Math.hypot(x, z);
        this.inside[j * N + i] = clamp(d * 14);
        if (d > 0) this.all++;
      }
    }
    this.share = 0;
    this.show();
  }

  /** The dough goes over (x, z), in shares of the bread's half width */
  rub(x, z, much) {
    const reach = 0.33, i0 = Math.max(0, Math.floor((x - reach + 1) / 2 * N)), i1 = Math.min(N - 1, Math.ceil((x + reach + 1) / 2 * N)), j0 = Math.max(0, Math.floor((z - reach + 1) / 2 * N)), j1 = Math.min(N - 1, Math.ceil((z + reach + 1) / 2 * N));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * N + i;
      if (!this.inside[k]) continue;
      const u = ((i + 0.5) / N * 2 - 1 - x) / reach, v = ((j + 0.5) / N * 2 - 1 - z) / reach, q = 1 - u * u - v * v;
      if (q <= 0) continue;
      const most = (0.52 + 0.2 * Math.sin(i * 0.7 + j * 0.31) * Math.sin(j * 0.53)) * this.inside[k];
      if (this.thick[k] < most) this.thick[k] += (most - this.thick[k]) * Math.min(1, much * q * 1.6);
    }
  }

  bake(dt, speed) {
    let covered = 0;
    for (let k = 0; k < N * N; k++) {
      const t = this.thick[k];
      if (t <= 0.02) continue;
      if (t > 0.12) covered++;
      this.heat[k] = Math.min(1, this.heat[k] + dt * speed * (1.25 - t * 0.6));
    }
    this.share = covered / this.all;
    this.show();
  }

  show() {
    for (let k = 0, i = 0; k < N * N; k++, i += 4) { this.data[i] = this.thick[k] * 255; this.data[i + 1] = this.heat[k] * 255; this.data[i + 3] = 255; }
    this.map.needsUpdate = true;
  }
}

// Seen from so near, two things of a texture show: its filter counts in 256 steps, which a bump turns into a mosaic, and its cells lie in rows.
// So the wide dents are worked out, the noise is bent out of its rows, and the map of the bread is read with a cubic curve
const dents = (p, k) => sin(p.x.mul(k).add(sin(p.y.mul(k * 0.73)).mul(1.4))).mul(sin(p.y.mul(k * 0.91).add(sin(p.x.mul(k * 0.67).add(1.7)).mul(1.3))));
const bent = (p, k, turn, by) => tableNoise(vec2(p.x.mul(Math.cos(turn)).sub(p.y.mul(Math.sin(turn))), p.x.mul(Math.sin(turn)).add(p.y.mul(Math.cos(turn)))).mul(k).add(by));
const cubic = (map, at) => Fn(() => {
  const c = at.mul(N).sub(0.5).toVar(), i = floor(c).toVar(), t = c.sub(i).toVar(), u = t.oneMinus().toVar();
  const w0 = u.mul(u).mul(u).div(6), w1 = t.mul(t).mul(t.mul(3).sub(6)).add(4).div(6), w3 = t.mul(t).mul(t).div(6), g0 = w0.add(w1).toVar(), g1 = g0.oneMinus().toVar();
  const a = i.sub(0.5).add(w1.div(g0)).div(N).toVar(), b = i.add(1.5).add(w3.div(g1)).div(N).toVar();
  return mix(mix(texture(map, b).level(0), texture(map, vec2(a.x, b.y)).level(0), g0.x), mix(texture(map, vec2(b.x, a.y)).level(0), texture(map, a).level(0), g0.x), g0.y);
})();

/** The bread: H how high its far edge has been lifted (m), swing: how it sways */
function breadMaterial(film, { lies = false } = {}) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: THREE.DoubleSide }), H = uniform(0), sway = uniform(0), hand = uniform(new THREE.Vector4(9, 9, 0, 0));
  mat.name = 'Bread';
  const p = positionGeometry, q = p.xz.div(R), at = q.mul(0.5).add(0.5), n = varying(vec3(0, 1, 0), 'vBread');
  // (those on the tray have places of their own, one over the other)
  mat.positionNode = lies ? positionLocal.add(vec3(0, tableNoise(p.xz.mul(14)).x.sub(0.5).mul(0.005).add(tableNoise(p.xz.mul(5)).y.sub(0.5).mul(0.008)), 0)) : Fn(() => {
    const s = p.z.add(R).toVar(), rho = min(H, BEND).toVar(), up = max(H.sub(rho), 0).toVar(), arc = rho.mul(Math.PI / 2).toVar(), k = q.x.mul(q.x).toVar();
    // It hangs from its far edge; what has not been lifted yet still sticks to the iron
    const foot = min(float(-R).add(up).add(arc).sub(rho), float(R).sub(rho)).toVar(), out = max(s.sub(up).sub(arc), 0).toVar(), on = min(max(s.sub(up), 0), arc).toVar(), turn = on.div(max(rho, 0.0001)).toVar();
    const down = min(s, up), y = H.sub(down).sub(sin(turn).mul(rho)), z = foot.add(rho.mul(float(1).sub(turn.cos()))).add(out), loose = smoothstep(0.0, 0.12, y).toVar();
    // Between the two hands it sags, and outside them it droops; folds hang down from where it is held
    const g = p.x.div(GRAB).toVar(), high = smoothstep(0.02, 0.2, H).mul(smoothstep(0.02, 0.1, y)).toVar(), below = s.sub(RIM).max(0).toVar();
    const sag = g.mul(g).oneMinus().max(0).mul(exp(below.mul(-5.5))).mul(0.05).add(g.abs().sub(1).max(0).mul(0.05)).mul(high).toVar();
    const drape = sin(g.mul(4.4).add(0.6)).mul(smoothstep(0.0, 0.16, below)).mul(0.022).add(sin(g.abs().mul(9).sub(below.mul(16))).mul(0.006).mul(smoothstep(0.015, 0.07, below))).mul(high).toVar(), held = smoothstep(0.0, 0.07, g.abs().sub(1).mul(GRAB).abs().add(below)).toVar();
    const wave = sin(p.x.mul(31).add(s.mul(9)).add(sway.mul(5))).mul(0.006).add(sin(p.x.mul(17).sub(s.mul(23)).add(sway.mul(3.1))).mul(0.007)).add(sin(sway.mul(2)).mul(s).mul(0.05));
    const blister = tableNoise(p.xz.mul(14)).x.sub(0.5).mul(0.0022).add(smoothstep(0.86, 1.0, q.length()).mul(texture(film.map, at).level(0).g).mul(0.006).mul(sin(p.x.mul(90).add(p.z.mul(70))).add(1)));
    n.assign(vec3(p.x.mul(31).add(s.mul(9)).add(sway.mul(5)).cos().mul(-0.18).mul(loose).sub(cos(g.mul(4.4).add(0.6)).mul(smoothstep(0.0, 0.16, below)).mul(0.85).mul(high)), turn.sin(), turn.cos().mul(H.greaterThan(0.001).select(1, 0)).add(sin(sway.mul(2)).mul(0.12).mul(loose))).add(vec3(0, out.greaterThan(0).select(1, 0), 0)).normalize());
    return vec3(p.x.mul(high.mul(-0.05).add(1)), y.add(blister).add(0.0016).sub(sag), z.add(wave.mul(loose).mul(held)).add(drape));
  })();
  const m = cubic(film.map, at).toVar();
  const all = Fn(() => {
    const thick = m.r.toVar(), heat = m.g.toVar(), a = bent(p.xz, 21, 0.6, vec2(sin(p.z.mul(67)), sin(p.x.mul(59).add(1))).mul(0.45)).toVar(), b = bent(p.xz, 57, 1.1, a.zw.sub(0.5).mul(3)).toVar(), c = bent(p.xz, 170, 0.35, b.zw.sub(0.5).mul(2.6)).toVar();
    // Streaks the fingers left, wet and grey at first; then it turns dull and pale, and brown wherever it is thin or stands off from the iron
    const dry = smoothstep(0.1, 0.36, heat.add(a.y.sub(0.5).mul(0.14))).toVar(), col = mix(vec3(0.47, 0.4, 0.29), vec3(0.74, 0.6, 0.39), dry).toVar();
    col.mulAssign(b.x.sub(0.5).mul(0.22).add(c.x.sub(0.5).mul(0.14)).add(1));
    const spot = smoothstep(0.36, 0.92, a.x.mul(0.5).add(b.y.mul(0.5)).add(heat.sub(0.5).mul(0.3))).mul(smoothstep(0.34, 0.7, heat)).toVar(), dot2 = smoothstep(0.62, 0.86, b.z.mul(0.6).add(c.y.mul(0.4)).add(heat.sub(0.5).mul(0.25))).mul(smoothstep(0.42, 0.75, heat));
    col.assign(mix(col, vec3(0.47, 0.25, 0.09), spot.mul(0.72)));
    col.assign(mix(col, vec3(0.16, 0.075, 0.03), dot2.mul(0.75)));
    col.assign(mix(col, vec3(0.36, 0.18, 0.07), smoothstep(0.4, 0.14, thick).mul(smoothstep(0.35, 0.75, heat)).mul(0.8)));
    // (a film so thin lets the iron show through while it lies there)
    const see = smoothstep(0.02, 0.4, thick.add(b.w.sub(0.5).mul(0.16)));
    col.assign(mix(vec3(0.035, 0.028, 0.024), col, lies ? float(1) : max(see, smoothstep(0.02, 0.1, H))));
    // (what is baked and dry on the tray has no sun behind it: its own warm brown)
    if (lies) col.mulAssign(mix(vec3(1.08, 0.88, 0.62), vec3(0.8, 0.52, 0.28), smoothstep(0.8, 0.97, q.length())));
    // (nothing throws a shadow on it in the version for phones: held up it takes in less light there)
    if (PHONE && !lies) col.mulAssign(mix(vec3(1), vec3(0.8, 0.69, 0.55), smoothstep(0.02, 0.2, H)));
    const shade = PHONE ? smoothstep(0.62, 0.14, q.sub(hand.xy).length()).mul(hand.z).mul(0.62).oneMinus() : float(1);
    return vec3(col).mul(shade);
  })().toVar();
  mat.colorNode = all;
  mat.opacityNode = m.r.add(tableNoise(p.xz.mul(90)).x.sub(0.5).mul(0.05));
  mat.alphaTest = 0.05;
  mat.roughnessNode = mix(float(0.34), float(0.86), smoothstep(0.12, 0.34, m.g));
  const view = cameraViewMatrix.transformDirection(modelNormalMatrix.mul(n)).normalize().toVar();
  mat.normalNode = Fn(() => {
    const e = bumpNormal(dents(p.xz, 173).mul(0.0003).add(dents(p.zx, 391).mul(0.00012)).add(tableNoise(p.xz.mul(190)).x.mul(0.0003)).add(m.r.mul(0.0012))).sub(normalView);
    return view.mul(faceDirection).add(e).normalize();
  })();
  // Held up against the sun it glows through and through, darker where it is thicker or burnt
  const lit = dot(modelNormalMatrix.mul(n).normalize(), skyUniforms.uSunDir).abs();
  mat.emissiveNode = all.mul(vec3(1.25, 0.86, 0.46)).mul(skyUniforms.uSunColor).mul(smoothstep(0.05, 0.2, H)).mul(lit.mul(0.8).add(0.2)).mul(mix(float(1.5), float(0.75), m.r)).mul(1.5);
  return Object.assign(mat, { H, sway, hand });
}

function disc() {
  const rows = PHONE ? 14 : 24, sides = PHONE ? 44 : 72, g = new THREE.RingGeometry(0.0001, R, sides, rows).rotateX(-Math.PI / 2);
  return g;
}

/** The iron plate, seasoned black by years of bread: fine scratches in circles where it is rubbed clean, ash that has blown on to it, dust of flour, a dull shine at the rim */
function plateMesh(hand) {
  const mat = new THREE.MeshStandardNodeMaterial(), p = positionGeometry, r = p.xz.length().div(PLATE);
  mat.name = 'Iron';
  const broad = bent(p.xz, 15, 0.7, 0).toVar(), mid = bent(p.xz, 52, 1.2, broad.zw.sub(0.5).mul(0.8)).toVar(), fine = bent(p.xz, 210, 0.4, mid.zw.sub(0.5)).toVar(), dust = bent(p.xz, 640, 1.0, fine.zw).toVar();
  // (each hand that scours has its own middle, so the circles cross)
  const ring = (x, z, k, by) => { const q = p.xz.sub(vec2(x, z)); return tableNoise(vec2(q.length().mul(k), q.x.add(q.y.mul(0.6)).mul(11).add(by))); };
  const s1 = ring(0.012, -0.02, 1100, 3).toVar(), s2 = ring(-0.03, 0.025, 760, 17).toVar(), s3 = ring(0.05, 0.03, 1400, 31).toVar();
  const lines = smoothstep(0.68, 0.94, s1.x).mul(smoothstep(0.35, 0.6, broad.y)).add(smoothstep(0.7, 0.95, s2.y).mul(smoothstep(0.62, 0.4, broad.x))).add(smoothstep(0.74, 0.96, s3.z).mul(smoothstep(0.4, 0.7, mid.y)).mul(0.8)).clamp(0, 1).toVar();
  const rim = smoothstep(0.86, 0.985, r).toVar(), ash = smoothstep(0.5, 0.82, broad.z.mul(0.5).add(mid.x.mul(0.3)).add(fine.x.mul(0.2)).add(smoothstep(0.55, 1.0, r).mul(0.16))).toVar(), flour = smoothstep(0.7, 0.86, dust.x.mul(0.6).add(mid.w.mul(0.4))).mul(smoothstep(0.45, 0.62, broad.w)).toVar();
  const shade = PHONE ? smoothstep(0.55, 0.12, p.xz.div(R).sub(hand.xy).length()).mul(hand.z).mul(0.6).oneMinus() : float(1);
  mat.colorNode = mix(mix(mix(vec3(0.03, 0.026, 0.024), vec3(0.052, 0.042, 0.035), mid.z), vec3(0.12, 0.108, 0.098), lines.mul(0.55).add(rim.mul(0.45))), vec3(0.2, 0.175, 0.15), ash.mul(0.42).mul(fine.y.mul(0.6).add(0.6)).clamp(0, 1)).add(vec3(0.42, 0.37, 0.29).mul(flour).mul(0.5)).mul(shade);
  mat.metalnessNode = float(0.72).sub(ash.mul(0.5)).sub(flour.mul(0.6)).clamp(0, 1);
  mat.roughnessNode = float(0.56).add(mid.y.sub(0.5).mul(0.16)).sub(lines.mul(0.14)).sub(rim.mul(0.12)).add(ash.mul(0.26)).add(flour.mul(0.3)).clamp(0.3, 1);
  mat.normalNode = bumpNormal(dents(p.xz, 31).mul(0.0002).add(fine.x.mul(0.00012)).sub(lines.mul(0.00007)).add(flour.mul(0.00025)));
  const profile = [[0.0001, 0.0], [0.09, -0.0006], [0.17, -0.0024], [0.214, -0.005], [0.229, -0.009], [PLATE, -0.0135], [0.2345, -0.0175], [0.222, -0.018], [0.1, -0.0145], [0.0001, -0.0135]].map(([x, y]) => new THREE.Vector2(x, y));
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(profile.reverse(), PHONE ? 48 : 80), mat);
  return Object.assign(mesh, { name: 'Iron', castShadow: true, receiveShadow: true });
}

/** A wide sleeve that has slipped back to the elbow, dark red with a worked border, and two bangles: in the forearm's own metres, along -z from the wrist */
function sleeve(m, seed) {
  const cloth = look(0x5a2c2b, KIND.cloth, { extra: 0.28, glow: 0.12 }), band = look(0x8c6a33, KIND.cloth, { extra: 0.2, glow: 0.08 }), silver = look(0xb9b2a6, KIND.metal, { extra: 0.28 }), rand = mulberry32(seed), p = [rand() * 6, rand() * 6, rand() * 6], n = PHONE ? 34 : 84;
  const ring = (z, wide, sag) => Array.from({ length: n + 1 }, (_, j) => {
    const a = -j / n * TAU, fold = 1 + 0.1 * Math.sin(a * 3 + p[0] + z * 13) + 0.08 * Math.sin(a * 5 + p[1] - z * 21 + 0.6 * Math.sin(a * 2)) + 0.022 * Math.sin(a * 9 + p[2] + z * 31)
      + clamp((-0.115 - z) / 0.1) * (0.11 * (1 - Math.abs(Math.sin(a * 1.5 + z * 9 + p[2]))) ** 3 + 0.09 * (1 - Math.abs(Math.sin(a * 2 - z * 13 + p[0]))) ** 3); // (creases that run up from the hem to the elbow)
    return [Math.cos(a) * wide * fold * 0.92, Math.sin(a) * wide * fold - sag * (1 - Math.sin(a)) * 0.5, z + 0.012 * Math.sin(a * 2 + p[0]) - 0.03 * Math.sin(a) + 0.007 * Math.sin(a * 3 + p[0] + 1) + 0.006 * Math.sin(a * 5 + p[1])];
  });
  // (from far inside, where it is dark, out to the hem: that is turned in and sewn, a round edge as thick as three layers of cloth)
  const lining = look(0x3a1d1c, KIND.cloth, { extra: 0.28, shade: 0.7 }), inner = [[-0.3, 0.062, 0.02], [-0.22, 0.062, 0.028], [-0.165, 0.064, 0.038], [-0.132, 0.067, 0.047], [-0.119, 0.0692, 0.05]].map((r) => ring(...r));
  const hem = [[-0.119, 0.0692, 0.05], [-0.1145, 0.0702, 0.0512], [-0.1122, 0.072, 0.052], [-0.1121, 0.0742, 0.0528], [-0.114, 0.0762, 0.0535], [-0.118, 0.0772, 0.0538], [-0.121, 0.0764, 0.0536], [-0.1225, 0.0757, 0.0533], [-0.127, 0.0759, 0.0525], [-0.133, 0.0752, 0.05]].map((r) => ring(...r));
  const rows = [[-0.133, 0.0752, 0.05], [-0.1345, 0.0738, 0.0495], [-0.147, 0.0732, 0.046], [-0.165, 0.071, 0.039], [-0.2, 0.0715, 0.034], [-0.235, 0.069, 0.026], [-0.28, 0.074, 0.026], [-0.33, 0.071, 0.02], [-0.42, 0.078, 0.02], [-0.56, 0.084, 0.02], [-0.75, 0.095, 0.02], [-1.0, 0.105, 0.02], [-1.3, 0.12, 0.02]].map((r) => ring(...r));
  m.skin(inner, lining, { both: true, closed: true });
  m.skin(hem, band, { both: true, closed: true });
  m.skin(rows, cloth, { both: true, closed: true });
  for (const [z, r, tilt] of [[-0.036, 0.0315, 0.12], [-0.047, 0.033, -0.08]]) m.tube(Array.from({ length: 29 }, (_, i) => { const a = i / 28 * TAU; return [Math.cos(a) * r, Math.sin(a) * r * 0.82 - 0.002, z + Math.sin(a) * r * tilt]; }), 0.0024, 6, silver, { caps: false });
}

/** Single grains of rice, `n` of them, each where at(i) says ([x, y, z]), lying as they fell */
function grains(m, n, at, rand) {
  const tones = [0xe6d9ba, 0xd6c59c, 0xf0e6cc].map((c) => look(c, KIND.plain, { extra: 0.2 })), w = 0.00058;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = at(i), turn = rand() * 3.2, a = Math.cos(turn), b = Math.sin(turn), long = 0.0018, up = (rand() - 0.5) * 0.0009;
    m.skin([-1, 1].map((e) => [[1, 0], [-0.5, 0.8], [-0.5, -0.8], [1, 0]].map(([side, h]) => [x + e * a * long - b * w * side, y + 0.0004 + e * up + h * w, z + e * b * long + a * w * side])), tones[i % 3], { closed: true });
  }
}

/** A handful of wet dough */
function dough(size, seed) {
  const g = new THREE.SphereGeometry(size, 22, 14), at = g.attributes.position, v = V(0, 0, 0);
  for (let i = 0; i < at.count; i++) {
    v.fromBufferAttribute(at, i);
    const k = 1 + 0.09 * Math.sin(v.x * 70 / size * 0.04 + seed) * Math.sin(v.z * 3 / size + seed * 2) + 0.05 * Math.sin(v.y * 5 / size + v.x * 4 / size);
    at.setXYZ(i, v.x * k, v.y * k * 0.72, v.z * k);
  }
  g.computeVertexNormals();
  return g;
}
function doughMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.42 }), p = positionGeometry, a = tableNoise(p.xz.add(p.y).mul(40)), b = tableNoise(p.xy.add(p.z).mul(130));
  mat.name = 'Dough';
  mat.colorNode = vec3(0.6, 0.5, 0.35).mul(a.x.mul(0.24).add(b.x.mul(0.16)).add(0.8));
  mat.roughnessNode = a.y.mul(0.35).add(0.3);
  mat.normalNode = bumpNormal(a.x.mul(0.003).add(b.x.mul(0.0006)));
  mat.emissiveNode = vec3(0.6, 0.42, 0.24).mul(skyUniforms.uSunColor).mul(smoothstep(-0.7, 0.2, dot(normalWorld, skyUniforms.uSunDir)).mul(smoothstep(0.7, 0.0, dot(normalWorld, skyUniforms.uSunDir)))).mul(0.1);
  return mat;
}

/** What stands round the fire: three stones, embers and ash, palm ribs with their ends in it, the bowl of dough and the tray for the bread */
function hearth(material) {
  const m = new Masonry({ x: 0, z: 0 }), rand = mulberry32(41), stone = look(0x6f6353, KIND.stone, { extra: 0.85, shade: 0.8 }), soot = look(0x2c2622, KIND.plain, { extra: 0.1 }), ash = look(0x6a6259, KIND.plain), coal = look(0xff6a18, KIND.flame, { extra: 0.16 }), black = look(0x14110f, KIND.plain, { extra: 0.2 }), G = -0.17;
  m.foot = G;
  const lump = (x, z, y, rx, ry, rz, s, k) => {
    const n = 14, f = (a, b) => 1 + 0.13 * Math.sin(a * 2 + k) + 0.09 * Math.sin(a * 3 + b * 4 + k * 2) + 0.05 * Math.sin(a * 7 - b * 5 + k);
    m.skin(Array.from({ length: 9 }, (_, i) => { const b = lerp(0.05, Math.PI - 0.05, i / 8); return Array.from({ length: n + 1 }, (_, j) => { const a = -j / n * TAU, w = f(a === -TAU ? 0 : a, b); return [x + Math.sin(b) * Math.cos(a) * rx * w, y - Math.cos(b) * ry * w, z + Math.sin(b) * Math.sin(a) * rz * w]; }); }), s, { closed: true });
  };
  for (let i = 0; i < 3; i++) { const a = i / 3 * TAU + 0.52, x = Math.cos(a) * 0.185, z = Math.sin(a) * 0.185; lump(x, z, G + 0.06, 0.066, 0.076, 0.056, stone, i * 2.1); }
  m.skin([[0.31, -0.002], [0.24, 0.004], [0.17, 0.013], [0.09, 0.02], [0.004, 0.022]].map(([r, y]) => Array.from({ length: 41 }, (_, j) => { const a = -(j % 40) / 40 * TAU, w = 1 + 0.09 * Math.sin(a * 3 + 1) + 0.05 * Math.sin(a * 7 + r * 30) + 0.03 * Math.sin(a * 13); return [Math.cos(a) * r * w, G + y + 0.004 * Math.sin(a * 5 + r * 60), Math.sin(a) * r * w]; })), ash, { closed: true });
  for (let i = 0; i < 30; i++) { const a = rand() * TAU, r = 0.15 * Math.sqrt(rand()); lump(Math.cos(a) * r, Math.sin(a) * r, G + 0.03 + 0.016 * rand(), 0.016 + 0.012 * rand(), 0.011, 0.013, i % 3 ? coal : black, i); }
  // Ribs of palm leaves, burning at one end, that are pushed in as they shorten
  for (const [a, long, lift, seed] of [[2.55, 0.44, 0.02, 1], [2.32, 0.5, 0.035, 2], [2.78, 0.38, 0.03, 3], [0.62, 0.4, 0.03, 4], [0.42, 0.46, 0.02, 5]]) {
    const P = (t) => [Math.cos(a) * lerp(0.07, long, t) + 0.01 * Math.sin(t * 4 + seed), G + lerp(0.045, lift, t), Math.sin(a) * lerp(0.07, long, t)];
    m.tube([0, 0.12, 0.24].map(P), 0.0105, 6, black);
    m.tube([0.24, 0.5, 0.78, 1].map(P), (t) => 0.0115 - 0.002 * t, 7, look([0x8f7446, 0xa08551, 0x7b6238][seed % 3], KIND.pole, { extra: 0.55 }));
  }
  for (let i = 0; i < 14; i++) { const a = rand() * TAU, r = 0.24 + 0.2 * rand(); lump(Math.cos(a) * r, Math.sin(a) * r, G + 0.003, 0.012 * rand() + 0.004, 0.005, 0.008, i % 2 ? soot : ash, i); }
  // The bowl
  const bowl = look(0x9a6c4a, KIND.clay, { extra: 0.6 });
  m.lathe(BOWL.x, BOWL.z, [[0.03, G], [0.062, G + 0.004], [0.098, G + 0.034], [0.116, G + 0.075], [0.12, G + 0.088], [0.112, G + 0.09]], 34, bowl);
  m.lathe(BOWL.x, BOWL.z, [[0.112, G + 0.09], [0.104, G + 0.072], [0.085, G + 0.04], [0.01, G + 0.028]].reverse(), 34, look(0x7d583e, KIND.clay, { extra: 0.8, shade: 0.7 }), { inside: true });
  // A round tray of plaited palm leaf, a cloth on it
  m.lathe(STACK.x, STACK.z, [[0.01, STACK.y - 0.012], [0.19, STACK.y - 0.014], [0.232, STACK.y - 0.002], [0.238, STACK.y + 0.004], [0.228, STACK.y + 0.002], [0.188, STACK.y - 0.008], [0.01, STACK.y - 0.006]], 40, look(0xb39a66, KIND.basket, { extra: 0.5 }));
  return meshOf(m, material, 'Hearth');
}

// What the fingers do: spread over the dough and pressing it down, and holding the edge of a bread between finger tips
const RUB = { thumb: [0.12, 0.3, -0.2, 0.3, 0.3], index: [-0.08, 0.34, 0.42, 0.24], middle: [-0.01, 0.42, 0.44, 0.24], ring: [0.05, 0.46, 0.46, 0.26], little: [0.12, 0.5, 0.46, 0.28] };
const HOLD = { thumb: [0.506, 0.412, -0.602, 0.299, 0.035], index: [0.186, 0.581, 0.482, 0.804], middle: [-0.08, 0.595, 0.899, 0.573], ring: [0.02, 0.62, 0.7, 0.4], little: [0.04, 0.55, 0.62, 0.35] };
// (fitted so that the thumb meets two fingers with the thickness of a bread between them; in the right hand's metres: where, and the way from the thumb to the fingers)
const MEET = V(0.016, -0.0572, 0.1085), THROUGH = V(-0.19, -0.74, 0.65).normalize();
const SIZE = 1; // (a woman's hand is small as it is: see hands.js)
const GRAB = 0.112, RIM = 0.045; // m: how far to each side of the middle they hold it, and how far below its highest point that is

/**
 * The bakery: { group, right, left, film, take(), rub(dt, at), play(...) }. material: for what stands there; worn: for the sleeves.
 */
function createBakery(material, worn) {
  const group = new THREE.Group(), film = new Film(), done = new Film(true), skin = breadMaterial(film), flat = breadMaterial(done, { lies: true }), bread = new THREE.Mesh(disc(), skin), plate = plateMesh(skin.hand), dress = [new Masonry({ x: 0, z: 0 }), new Masonry({ x: 0, z: 0 })];
  group.name = 'Bakery';
  Object.assign(bread, { name: 'Bread', castShadow: true, receiveShadow: true, frustumCulled: false });
  const stack = new THREE.InstancedMesh(bread.geometry, flat, 9);
  Object.assign(stack, { name: 'Breads', castShadow: true, receiveShadow: true, frustumCulled: false, count: 0 });
  const _m = new THREE.Matrix4(), _e = new THREE.Euler(), _q = new THREE.Quaternion(), _s = V(1, 1, 1);
  for (let i = 0; i < 9; i++) stack.setMatrixAt(i, _m.compose(V(STACK.x + 0.012 * Math.sin(i * 2.3), STACK.y + 0.004 + i * 0.0052, STACK.z + 0.012 * Math.cos(i * 1.7)), _q.setFromEuler(_e.set(0.012 * Math.sin(i * 1.3), i * 1.9, 0.014 * Math.cos(i * 2.1))), _s.set(1 - 0.02 * (i % 3), 1, 1 - 0.03 * (i % 2))));
  const stuff = hearth(material), wet = doughMaterial(), mass = new THREE.Mesh(dough(0.088, 1), wet), ball = new THREE.Mesh(dough(0.05, 2.4), wet);
  mass.position.set(BOWL.x, -0.118, BOWL.z);
  mass.scale.set(1.08, 0.72, 1.08);
  const right = createHand(-1, { who: 'woman' }), left = createHand(1, { who: 'woman' });
  right.dust = left.dust = 0.3;
  [right, left].forEach((h, i) => {
    h.group.scale.setScalar(SIZE);
    sleeve(dress[i], 5 + i * 8);
    const cloth = meshOf(dress[i], worn, 'Sleeve');
    cloth.frustumCulled = false;
    cloth.castShadow = true;
    h.bones[0].add(cloth);
  });
  // (the ball sits in the hollow of the hand)
  right.group.add(ball);
  ball.position.set(0.006, -0.037, 0.082);
  for (const o of [mass, ball]) o.castShadow = o.receiveShadow = true;
  group.add(plate, bread, stack, stuff, mass, right.group, left.group);

  let stage = 'rest', t = 0, turn = 0, wide = 0, whole = 0, heat = 0, H = 0, sway = 0, count = 0;
  const on = V(0, 0, 0), to = V(0, 0, 0), wrist = [V(0.36, 0.02, 0.2), V(-0.34, -0.04, 0.4)], goal = [V(0, 0, 0), V(0, 0, 0)], angle = [[0, 0, 0], [0, 0, 0]], aim = [[0, 0, 0], [0, 0, 0]], pose = ['rest', 'rest'], elbow = [V(0.4, 0.06, 0.62), V(-0.42, 0.04, 0.66)], _w = V(0, 0, 0);
  const lay = (i, x, y, z, pitch, yaw, roll, how) => { goal[i].set(x, y, z); aim[i][0] = pitch; aim[i][1] = yaw; aim[i][2] = roll; pose[i] = how; };
  const REST_L = () => lay(1, -0.27, -0.1, 0.43, 0.15, Math.PI - 0.55, 0.1, 'rest');
  /** Both hands at the far edge of the bread, wherever it is */
  const local = new THREE.Matrix4(), world = new THREE.Matrix4(), turned = new THREE.Quaternion(), tip = V(0, 0, 0), U = V(0, 0, 0), W = V(0, 0, 0), X = V(0, 0, 0);
  /** A frame from the way through the sheet and the way from the wrist to where it is held */
  const framed = (m, u, w) => { X.crossVectors(u, w).normalize(); w.crossVectors(X, u); return m.makeBasis(u, w, X); };
  const atEdge = (H, base) => {
    // Where the sheet is at the two places (as in breadMaterial)
    const s = RIM, rho = Math.min(H, BEND), up = Math.max(H - rho, 0), arc = rho * Math.PI / 2, foot = Math.min(-R + up + arc - rho, R - rho), on = clamp(s - up, 0, arc), turn = on / Math.max(rho, 1e-4), k = span(0.02, 0.2, H);
    const y = H - Math.min(s, up) - Math.sin(turn) * rho, z = foot + rho * (1 - Math.cos(turn)) + Math.max(s - up - arc, 0);
    for (let i = 0; i < 2; i++) {
      const e = i ? -1 : 1, by = MEET.clone().setX(MEET.x * e), through = THROUGH.clone().setX(THROUGH.x * e);
      framed(local, U.copy(through), W.copy(by).normalize());
      // (the thumb on her side, the fingers behind it, the wrists below and outside)
      framed(world, U.set(0.1 * e, lerp(-0.8, -0.22, k), -1).normalize(), W.set(-0.72 * e, lerp(0.05, 0.42, k), lerp(-0.6, -0.34, k)).normalize());
      turned.setFromRotationMatrix(world.multiply(local.transpose()));
      _e.setFromQuaternion(turned, 'YXZ');
      tip.copy(by).multiplyScalar(SIZE).applyQuaternion(turned);
      const yaw = _e.y < 0 ? _e.y + TAU : _e.y;
      lay(i, base.x + e * GRAB * (1 - 0.05 * k) - tip.x, base.y + y + 0.002 - tip.y, base.z + z - tip.z, _e.x, yaw, _e.z, HOLD);
    }
  };
  const ZERO = V(0, 0, 0), away = V(STACK.x, STACK.y + 0.006, STACK.z), base = V(0, 0, 0);

  return {
    group, right, left, film, bread, plate,
    get stage() { return stage; }, get t() { return t; }, get share() { return film.share; }, get heat() { return heat; }, get count() { return count; }, get height() { return H; },
    /** Where the dough is, for sounds and steam */
    get at() { return on; },
    /** The next handful out of the bowl; the first one is in the hand already */
    take() { stage = 'takes'; t = 0; turn = 0; wide = 0; whole = 0; heat = 0; H = 0; film.clear(); bread.position.set(0, 0, 0); bread.visible = true; ball.visible = true; ball.scale.setScalar(1); },
    lift() { stage = 'lifts'; t = 0; },
    /** finger: where on the plate somebody leads the hand (x, z in metres) or null; helps: it goes round by itself, that many times as fast */
    update(dt, { finger = null, helps = 0 } = {}) {
      t += dt;
      sway += dt * 2.2;
      REST_L();
      if (stage === 'rest') lay(0, 0.27, -0.09, 0.41, 0.15, Math.PI + 0.55, -0.1, 'rest');
      if (stage === 'takes') {
        const k = span(0.28, 1.0, t);
        on.set(0.0, 0, 0.0);
        lay(0, lerp(BOWL.x + 0.015, 0.03, k), lerp(-0.055, 0.052, k) + 0.09 * Math.sin(Math.PI * k), lerp(BOWL.z + 0.07, 0.07, k), lerp(-0.3, 0.12, k), Math.PI + 0.42, 0, k < 0.4 ? 'grip' : RUB);
        if (t > 1.05) { stage = 'rubs'; t = 0; }
      }
      if (stage === 'rubs') {
        if (finger) {
          to.set(finger.x, 0, finger.z);
          const l = Math.hypot(to.x, to.z) / (R * 0.86);
          if (l > 1) to.divideScalar(l);
        } else if (helps) {
          turn += dt * helps * lerp(9.5, 6, wide);
          wide = Math.min(1, wide + dt * helps * 0.24);
          const r = lerp(0.012, R * 0.78, Math.sqrt(wide));
          to.set(Math.sin(turn) * r, 0, Math.cos(turn) * r);
        }
        const x0 = on.x, z0 = on.z, k = near(dt, 0.05);
        on.x += (to.x - on.x) * k;
        on.z += (to.z - on.z) * k;
        const far = Math.hypot(on.x - x0, on.z - z0), n = Math.max(1, Math.ceil(far / 0.02));
        if (far > 0.0004 || t < 0.2) for (let i = 1; i <= n; i++) film.rub(lerp(x0, on.x, i / n) / R, lerp(z0, on.z, i / n) / R, Math.min(1, dt * 9 / n + far * 6));
        // (what is left of the ball gets smaller; when nearly all is covered the last gaps close under the next round)
        ball.scale.setScalar(lerp(1, 0.55, clamp(film.share)));
        const push = clamp(far / Math.max(dt, 1e-3) / 0.9), lean = Math.atan2(on.x - x0, on.z - z0);
        lay(0, on.x + 0.03, 0.058, on.z + 0.076, 0.16 + 0.05 * Math.cos(lean) * push, Math.PI + 0.42 + 0.35 * on.x / R, 0.06 * Math.sin(lean) * push, RUB);
        heat = 0;
        if (film.share > 0.93) { stage = 'bakes'; t = 0; for (let i = 0; i < 40; i++) film.rub(Math.sin(i * 2.4) * Math.sqrt(i / 40) * 0.92, Math.cos(i * 2.4) * Math.sqrt(i / 40) * 0.92, 0.5); }
      }
      if (stage === 'bakes') {
        heat = clamp(t / 2.4);
        const k = span(0.0, 0.7, t);
        lay(0, lerp(on.x + 0.03, 0.2, k), lerp(0.05, 0.1, k), lerp(on.z + 0.074, 0.27, k), lerp(0.12, -0.1, k), Math.PI + 0.42, 0, k < 0.5 ? RUB : 'rest');
        ball.visible = t < 0.5;
      }
      if (stage === 'rubs' || stage === 'bakes' || (stage === 'lifts' && t < 0.4)) film.bake(dt, stage === 'rubs' ? 0.1 : 0.3);
      if (stage === 'lifts') {
        // To the far edge, up against the light, there for a moment, and over onto the others
        ball.visible = false;
        const up = span(0.45, 1.6, t), over = span(2.5, 3.2, t), down = span(3.05, 3.7, t);
        H = TOP * up + 0.05 * Math.sin(Math.PI * over) - (TOP) * down;
        H = Math.max(0, H);
        base.lerpVectors(ZERO, away, over);
        base.y += 0.05 * span(1.5, 2.2, t) * (1 - down);
        bread.position.copy(base);
        atEdge(H, base);
        if (t > 3.7) { stage = 'laid'; t = 0; count++; stack.count = Math.min(9, count); bread.visible = false; H = 0; }
      }
      if (stage === 'laid') atEdge(0.03 * (1 - ease(t * 2)), away);
      skin.H.value = H;
      bread.castShadow = H > 0.01; // (what lies on the iron has none)
      skin.sway.value = sway;
      const holds = stage === 'lifts' && t > 0.42 && t < 3.66, quick = stage === 'rubs' ? 0.035 : stage === 'lifts' ? lerp(0.1, 0.004, clamp((t - 0.2) / 0.24)) : 0.13;
      [right, left].forEach((h, i) => {
        wrist[i].lerp(goal[i], near(dt, quick));
        for (let k = 0; k < 3; k++) angle[i][k] += (aim[i][k] - angle[i][k]) * near(dt, holds ? 0.004 : 0.09);
        h.group.position.copy(wrist[i]);
        h.group.rotation.set(angle[i][0], angle[i][1], angle[i][2], 'YXZ');
        h.pose(pose[i], near(dt, holds ? 0.03 : 0.09));
        h.group.updateWorldMatrix(true, true);
        h.elbow(group.localToWorld(_w.copy(elbow[i]).add({ x: wrist[i].x * 0.35, y: Math.max(0, wrist[i].y) * 0.3, z: 0 })), i ? 0.2 : -0.2);
      });
      const press = clamp(1 - (wrist[0].y - 0.05) / 0.12);
      skin.hand.value.set((wrist[0].x - 0.03) / R, (wrist[0].z - 0.045) / R, press, 0);
    },
    /** Breads on a tray of their own, for another place */
    pile(n) { const o = new THREE.InstancedMesh(bread.geometry, flat, 9); for (let i = 0; i < 9; i++) { stack.getMatrixAt(i, _m); _m.elements[12] -= STACK.x; _m.elements[13] -= STACK.y; _m.elements[14] -= STACK.z; o.setMatrixAt(i, _m); } return Object.assign(o, { name: 'Pile', castShadow: true, receiveShadow: true, frustumCulled: false, count: n }); },
    stacked(n) { count = n; stack.count = Math.min(9, n); },
    dispose() { for (const f of [film, done]) f.map.dispose(); for (const m of [skin, flat, wet, plate.material]) m.dispose(); right.dispose(); left.dispose(); }
  };
}

export { BOWL, HOLD, PLATE, R, SIZE, STACK, clamp, createBakery, ease, grains, lerp, near, sleeve, span };
