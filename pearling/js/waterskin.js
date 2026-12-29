import * as THREE from 'three/webgpu';
import {
  Fn, abs, atan, attribute, cameraPosition, cameraViewMatrix, cos, cross, dot, float, fract, fwidth, length, max, min, mix, normalize, normalGeometry, positionGeometry, positionWorld, pow, sin, smoothstep, step, uniform, uv, varying, vec2, vec3, vec4
} from 'three/tsl';
import { Growth, facing, flatless, relief, tone } from './bank.js';
import { HIDE, hideAt, leaned, steepAt } from './hide.js';
import { soaked } from './hands.js';
import { tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { steady, water } from './engine/underwater.js';
import { PHONE } from './stage.js';

// What sweet water is carried in: the skin of a goat, sewn up and greased, its legs tied off and its neck the mouth (Arabic: qirba); the ladle
// everybody drinks from; and the water itself, as it runs out of the skin into a jar.
//
//   const skins = createSkins(3);  skins.put(0, { at, turn, fill: 0 .. 1 })   the mouth is the origin, the body goes away from it along +y

const TAU = Math.PI * 2, many = (desk, phone) => (PHONE ? phone : desk), lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const LONG = 0.6;

/** Half the breadth of a full skin, and how far along it, for v from the mouth (0) to the hind end (1) */
const PROFILE = [[0, 0.036, 0], [0.05, 0.03, 0.02], [0.11, 0.025, 0.05], [0.17, 0.034, 0.085], [0.27, 0.085, 0.14], [0.38, 0.128, 0.22], [0.52, 0.149, 0.33], [0.66, 0.146, 0.43], [0.79, 0.12, 0.52], [0.89, 0.084, 0.572], [0.96, 0.04, 0.598], [1, 0.004, 0.602]];
const profile = (v) => { let i = 0; while (i < PROFILE.length - 2 && v > PROFILE[i + 1][0]) i++; const a = PROFILE[i], b = PROFILE[i + 1], t = (v - a[0]) / (b[0] - a[0]), s = t * t * (3 - 2 * t) * 0.4 + t * 0.6; return [lerp(a[1], b[1], s), lerp(a[2], b[2], t)]; };
// An empty skin hangs over: the line of its middle, bent
const BOW = (() => { const n = 60, out = [[0, 0, 0]]; let y = 0, z = 0; for (let i = 1; i <= n; i++) { const v = i / n, turn = 2.5 * smooth(0.16, 0.95, v), l = LONG * 0.94 / n; y += Math.cos(turn) * l; z += Math.sin(turn) * l; out.push([y, z, turn]); } return (along) => out[Math.min(n, Math.max(0, Math.round(along / LONG * n)))]; })();

function skinGeometry() {
  const full = new Growth(), limp = new Growth(), rows = many(66, 26), columns = many(64, 26), hide = tone(0xffffff), far = [];
  const wet = (u, v) => hide.map((c) => c * (0.8 + 0.3 * smooth(0.08, 0.4, v)));
  full.sheet(rows, columns, (u, v) => {
    const [r, y] = profile(v), a = -u * TAU, tuck = 0.13 * Math.cos(a * 8 + 1) * Math.exp(-(((v - 0.2) / 0.1) ** 2)) + 0.07 * Math.cos(a * 11) * smooth(0.86, 0.97, v), drawn = 0.02 * Math.exp(-(((v - 0.33) / 0.05) ** 2) - 4 * (1 - Math.abs(Math.cos(a)))) + 0.02 * Math.exp(-(((v - 0.85) / 0.05) ** 2) - 4 * (1 - Math.abs(Math.cos(a)))), k = r * (1 + tuck + 0.035 * Math.sin(a * 2 + v * 5) + 0.02 * Math.sin(a * 5 - v * 9)) + drawn;
    return [Math.cos(a) * k, y, Math.sin(a) * k * 0.93];
  }, { tint: wet });
  limp.sheet(rows, columns, (u, v) => {
    const [r, y] = profile(v), a = -u * TAU, [by, bz, turn] = BOW(y), x = Math.cos(a) * r * lerp(1, 1.22, smooth(0.15, 0.4, v)), flat = Math.sin(a) * r * lerp(0.93, 0.2, smooth(0.1, 0.32, v)) + smooth(0.16, 0.5, v) * (0.022 * Math.sin(x * 29 + v * 6) + 0.012 * Math.sin(v * 19 + x * 11) + 0.005 * Math.sin(x * 61 - v * 13) + 0.003 * Math.sin(x * 37 + v * 43));
    return [x, by - flat * Math.sin(turn), bz + flat * Math.cos(turn)];
  }, { tint: wet });
  for (let k = 0; k < full.position.length / 3; k++) far.push(Math.floor(k / (columns + 1)) / rows);
  // The four legs, cut short
  const cord = tone(0x9a7c4c);
  for (const [v, a, l, up] of [[0.33, 0.35, 0.075, -0.5], [0.33, Math.PI - 0.35, 0.075, -0.5], [0.85, 0.3, 0.07, 0.9], [0.85, Math.PI - 0.3, 0.07, 0.9]]) {
    const [r, y] = profile(v), out = (t, s, k, g) => {
      const at = Math.min(5, Math.floor(t * 6)), C = [0.04, 0.027, 0.0145, 0.0125, 0.021, 0.019, 0.001], q0 = t * 6 - at, c = lerp(C[at], C[at + 1], at === 5 ? 1 - Math.sqrt(1 - q0 * q0) : q0 * q0 * (3 - 2 * q0)), d = -0.03 + t * l * 1.25, b = s * TAU, wide = c * (1 + 0.09 * Math.cos(b * 5 + 1) * smooth(0.2, 0.4, t) + 0.04 * Math.sin(b * 2)), base = g ? [Math.cos(a) * r * 0.97, y, Math.sin(a) * r * 0.9] : [Math.cos(a) * r * 1.15, BOW(y)[0], BOW(y)[1]];
      const q = Math.hypot(1, up), w = [Math.cos(a) / q, up / q, Math.sin(a) / q], s1 = [-Math.sin(a), 0, Math.cos(a)], s2 = [w[1] * s1[2] - w[2] * s1[1], w[2] * s1[0] - w[0] * s1[2], w[0] * s1[1] - w[1] * s1[0]];
      return [0, 1, 2].map((i) => base[i] + w[i] * d + (s1[i] * Math.cos(b) + s2[i] * Math.sin(b)) * wide * k);
    };
    for (const g of [full, limp]) g.sheet(many(18, 12), many(16, 11), (u, t) => out(t, u, 1, g === full), { tint: () => hide.map((c) => c * 0.75) });
    // (tied off with cord)
    for (const g of [full, limp]) for (const t of [0.42, 0.5]) g.sheet(many(5, 3), many(16, 11), (u, k) => { const w = -k * TAU, p = out(t + 0.05 * Math.sin(w), u, 1 + 0.28 * (0.5 + 0.5 * Math.cos(w)), g === full); return p; }, { tint: cord, sway: () => 1 });
    while (far.length < full.position.length / 3) far.push(v);
  }
  // A cord round the neck, and the loop it is carried by
  for (const g of [full, limp]) for (const y of [0.044, 0.053]) g.sheet(many(6, 4), many(20, 12), (u, t) => { const a = -u * TAU, b = t * TAU; return [Math.cos(a) * (0.0275 + 0.005 * Math.cos(b)), y + 0.005 * Math.sin(b), Math.sin(a) * (0.0275 + 0.005 * Math.cos(b))]; }, { tint: cord, sway: () => 1 });
  while (far.length < full.position.length / 3) far.push(0.08);
  const normals = [full, limp].map((g) => {
    const o = g.geometry(), n = o.attributes.normal, p = o.attributes.position, seen = new Map();
    // (round, where the sheet closes)
    for (let i = 0; i < p.count; i++) { const key = [p.getX(i), p.getY(i), p.getZ(i)].map((v) => Math.round(v * 5000)).join(); const s = seen.get(key) || [0, 0, 0, []]; s[0] += n.getX(i); s[1] += n.getY(i); s[2] += n.getZ(i); s[3].push(i); seen.set(key, s); }
    for (const [x, y, z, list] of seen.values()) { const l = Math.hypot(x, y, z) || 1; for (const i of list) n.setXYZ(i, x / l, y / l, z / l); }
    return n.array;
  });
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(full.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normals[0], 3));
  g.setAttribute('aLimp', new THREE.Float32BufferAttribute(limp.position, 3));
  g.setAttribute('aLimpNormal', new THREE.BufferAttribute(normals[1], 3));
  g.setAttribute('aTint', new THREE.Float32BufferAttribute(full.tint, 4));
  g.setAttribute('aFar', new THREE.Float32BufferAttribute(far, 1));
  g.setIndex(full.index);
  return g;
}

const byQ = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));

/** max skins, all one mesh */
function createSkins(max) {
  const g = skinGeometry(), own = {}, mat = new THREE.MeshPhysicalNodeMaterial({ metalness: 0, side: THREE.DoubleSide });
  // (woven into one buffer: a mesh may have eight at most)
  const woven = new THREE.InstancedInterleavedBuffer(new Float32Array(max * 12), 12);
  woven.setUsage(THREE.DynamicDrawUsage);
  ['aAt', 'aTurn', 'aState'].forEach((name, i) => g.setAttribute(name, own[name] = new THREE.InterleavedBufferAttribute(woven, 4, i * 4)));
  g.instanceCount = max;
  mat.name = 'Skin';
  const at = attribute('aAt', 'vec4'), turn = attribute('aTurn', 'vec4'), state = attribute('aState', 'vec4'), tint = attribute('aTint', 'vec4'), far = attribute('aFar', 'float');
  // Sweet water is lighter than the sea's: it gathers in the end that floats highest, so a skin fills from there. state: fill, how much it shakes, a number of its own, 1 if it fills from the mouth's end (in the air)
  const fill = smoothstep(0, 1, state.x.mul(1.75).sub(mix(float(1).sub(far), far, state.w).mul(0.75))), shake = sin(water.clock.mul(9).add(far.mul(7)).add(state.z)).mul(state.y);
  mat.positionNode = Fn(() => {
    const p = mix(attribute('aLimp', 'vec3'), positionGeometry, fill).toVar();
    p.x.addAssign(sin(water.clock.mul(1.3).add(far.mul(3)).add(state.z)).mul(far).mul(float(1).sub(fill)).mul(0.035));
    p.assign(p.add(normalGeometry.mul(shake).mul(0.012)).add(vec3(shake.mul(far).mul(0.02), 0, 0)));
    return byQ(turn, p.mul(at.w)).add(at.xyz);
  })();
  const N = varying(byQ(turn, normalize(mix(attribute('aLimpNormal', 'vec3'), normalGeometry, fill)))), G = varying(positionGeometry), full = varying(fill), paint = varying(tint), one = varying(state.z), along = varying(far);
  // Round it and along it. (The pattern meets itself where the seam is)
  const cordy = step(0.5, paint.w), limp = float(1).sub(full).toVar(), round = vec2(atan(G.x, G.z.negate()).mul(0.12), G.y).add(one.mul(0.31)).toVar(), hair = hideAt(HIDE.goat, round).toVar(), steep = steepAt(hair, round, 1), wear = hideAt(HIDE.goat, vec2(round.y, round.x).mul(0.31).add(0.4)).toVar();
  const leather = Fn(() => {
    const p = G.toVar(), a = vec2(p.x.add(p.z.mul(0.7)), p.y).add(one.mul(3.1)).toVar(), px = fwidth(p.x).add(fwidth(p.y)).add(fwidth(p.z)).toVar(), near = smoothstep(0.006, 0.001, px).toVar();
    const cloud = tableNoise(a.mul(9)).toVar(), wrinkle = tableNoise(vec2(a.x.mul(36).add(cloud.x.mul(3)), a.y.mul(13))).toVar();
    // Wrinkles run along an empty skin; as it swells they are pulled flat, all but a few at the neck and by the legs
    const folds = smoothstep(0.16, 0, abs(wrinkle.x.sub(0.5).add(cloud.y.sub(0.5).mul(0.5)))).mul(limp.max(smoothstep(0.34, 0.12, along).mul(0.6)).mul(0.9).add(0.04)).toVar();
    // The seam down its belly, sewn with a thong
    const line = abs(p.x.add(cloud.x.sub(0.5).mul(0.008))).add(step(0, p.z).oneMinus()), on = near.mul(step(0.1, along)).mul(cordy.oneMinus()), seam = smoothstep(0.0045, 0.001, line).mul(on), beat = fract(p.y.mul(72)), stitch = smoothstep(0.012, 0.009, line).mul(smoothstep(0.42, 0.52, beat)).mul(smoothstep(0.98, 0.88, beat)).mul(on);
    // A pied goat's: brown, nearly black in places, one or two pale ones; hairs of another colour stand between
    const c = mix(vec3(0.15, 0.082, 0.045), vec3(0.4, 0.245, 0.135), smoothstep(0.25, 0.75, cloud.y.mul(0.6).add(wear.w.mul(0.4)))).toVar();
    // (where two colours meet, hair of one lies over the other: no edge, but a fringe)
    const fringe = hair.w.sub(0.5).mul(0.42).add(wear.w.sub(0.5).mul(0.3)).toVar();
    c.assign(mix(c, vec3(0.055, 0.036, 0.027), smoothstep(0.48, 0.74, cloud.x.add(fringe)).mul(0.8)));
    c.assign(mix(c, vec3(0.4, 0.31, 0.205), smoothstep(0.54, 0.86, cloud.z.add(fringe)).mul(0.62)));
    c.mulAssign(hair.w.sub(0.5).mul(1.7).add(1).max(0.25));
    c.mulAssign(float(1).sub(folds.mul(0.5)));
    c.assign(mix(c, vec3(0.42, 0.3, 0.17), stitch.mul(0.85)));
    c.mulAssign(float(1).sub(seam.mul(0.8)));
    c.assign(mix(c.mul(paint.xyz), paint.xyz.mul(wrinkle.y.mul(0.5).add(0.75)).mul(sin(p.y.mul(900).add(atan(p.x, p.z).mul(9))).mul(0.18).add(0.9)), cordy));
    return vec4(c, folds.mul(-0.0026).add(stitch.mul(0.0011)).sub(seam.mul(0.0018)));
  })().toVar();
  const seen = step(-0.35, dot(normalize(N), normalize(cameraPosition.sub(positionWorld)))).mul(2).sub(1); // (one also looks into the neck: there it is -1. The outline, where the rounded normal just turns away, is still the outside)
  mat.colorNode = Fn(() => { steady.assign(0.45); return leather.xyz.mul(seen.mul(0.35).add(0.65)); })();
  const deep = limp.mul(1.6).add(1).mul(cordy.oneMinus()).toVar();
  mat.normalNode = leaned(steep[0].mul(deep).add(leather.w.dFdx()), steep[1].mul(deep).add(leather.w.dFdy()), cameraViewMatrix.transformDirection(normalize(N)).mul(seen), 0.75);
  mat.roughnessNode = float(0.66).sub(hair.z.sub(0.5).mul(0.2));
  mat.clearcoatNode = mix(0.55, 0.16, soaked).mul(cordy.oneMinus()); // (greased, and wet: out of the water it shines)
  mat.clearcoatRoughnessNode = float(0.24);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Skins';
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  const it = {
    mesh,
    put(i, { at, turn, size = 1, fill = 0, shake = 0, air = 0 }) {
      own.aAt.setXYZW(i, at.x, at.y, at.z, size);
      own.aTurn.setXYZW(i, turn.x, turn.y, turn.z, turn.w);
      own.aState.setXYZW(i, fill, shake, i * 1.7, air);
      woven.needsUpdate = true;
    }
  };
  for (let i = 0; i < max; i++) it.put(i, { at: { x: 0, y: -90, z: 0 }, turn: { x: 0, y: 0, z: 0, w: 1 }, size: 0 });
  return it;
}

/** Water that lies still in a jar or a ladle: dark where one looks into it, the sky where it mirrors */
function stillMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.05 });
  mat.name = 'SweetStill';
  const p = positionWorld.xz, t = water.clock, stir = uniform(0.15);
  const wave = tableNoise(p.mul(13).add(vec2(t.mul(1.1), t.mul(-0.7)))).x.add(tableNoise(p.mul(31).sub(vec2(t.mul(1.9), t.mul(1.3)))).y.mul(0.5)).mul(stir).mul(0.02);
  // Clear to the bottom, over which the light runs in bright threads
  const v = tableNoise(p.mul(37).add(vec2(t.mul(0.5), t.mul(-0.36)))).toVar(), w = tableNoise(p.mul(59).add(v.xy.mul(0.8)).sub(vec2(t.mul(0.31), t.mul(0.44)))).toVar(), thread = smoothstep(0.07, 0, abs(v.x.sub(0.5))).add(smoothstep(0.05, 0, abs(w.y.sub(0.5))).mul(0.6)).toVar();
  const r = length(positionGeometry.xz), slant = float(1).sub(abs(normalize(cameraPosition.sub(positionWorld)).y)).toVar();
  mat.colorNode = mix(mix(vec3(0.075, 0.046, 0.026), vec3(0.02, 0.013, 0.009), smoothstep(0.35, 1, r)), vec3(0.4, 0.33, 0.22), thread.mul(0.34).mul(smoothstep(1, 0.6, r)).min(1));
  // (the sky in it: more the flatter one looks, broken by the ripples)
  mat.emissiveNode = vec3(0.34, 0.45, 0.5).mul(pow(slant, 1.6).mul(0.9).add(0.04)).mul(smoothstep(0.32, 0.7, tableNoise(p.mul(9).add(v.yz.mul(0.35)).add(vec2(t.mul(0.21), t.mul(0.13)))).x).mul(0.8).add(0.2));
  mat.normalNode = relief(wave, 0.6);
  mat.userData.stir = stir;
  return mat;
}

/** Half a coconut shell on a stick. The middle of its rim is the origin, the stick goes along +z and a little up; put(at, turn, how full) */
function createLadle(material, still) {
  const g = new Growth(), n = many(30, 24), shell = tone(0x4a3018), rim = tone(0x7a5a34);
  const bowl = (r, k) => (u, v) => { const a = -u * TAU, b = (1 - v) * Math.PI / 2; return [Math.cos(a) * r * Math.cos(b) * (1 + 0.02 * Math.sin(a * 3)), -Math.sin(b) * r * 0.86 * k, Math.sin(a) * r * Math.cos(b)]; };
  g.sheet(many(9, 6), n, bowl(0.062, 1), { tint: shell });
  g.sheet(many(9, 6), n, (u, v) => bowl(0.057, 1)(1 - u, v), { tint: shell.map((c) => c * 1.5) });
  g.sheet(1, n, (u, v) => { const a = -u * TAU, r = v ? 0.057 : 0.062; return [Math.cos(a) * r * (1 + 0.02 * Math.sin(a * 3)), 0.0006, Math.sin(a) * r]; }, { tint: rim });
  g.stalk(Array.from({ length: 9 }, (_, i) => { const t = i / 8; return [0.004 * Math.sin(t * 7), -0.012 + 0.13 * t * t + 0.03 * t, 0.05 + 0.4 * t]; }), (v) => 0.0085 - 0.002 * v, 7, { tint: tone(0x8a6a40) });
  const group = new THREE.Group(), mesh = new THREE.Mesh(g.geometry(), material), top = new THREE.Mesh(new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2), still);
  mesh.castShadow = true;
  group.name = 'Ladle';
  group.add(mesh, top);
  return { group, fill(k) { top.visible = k > 0.02; const y = -0.049 * (1 - k * 0.86); top.position.y = y; top.scale.setScalar(Math.max(0.004, 0.0565 * Math.sqrt(Math.max(0, 1 - (y / 0.049) ** 2)))); }, top };
}

/** Wood, shell and clay in the hand: colours by point, a little worn */
function plainMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.55, side: THREE.DoubleSide });
  mat.name = 'Ladle';
  const p = positionGeometry, n = tableNoise(vec2(p.x.mul(90).add(p.y.mul(40)), p.z.mul(14).add(p.y.mul(120)))), f = tableNoise(vec2(p.x.mul(430), p.z.mul(60).add(p.y.mul(500))));
  mat.colorNode = attribute('aTint', 'vec4').xyz.mul(n.x.mul(0.7).add(f.x.mul(0.35)).add(0.5));
  mat.normalNode = relief(n.x.mul(0.0008).add(f.y.mul(0.0003)), 0.5);
  return mat;
}

/** Water that falls: a rope of it that thins and breaks, and the drops where it lands. set(from, to, flow: 0 .. 1, how it leaves the mouth) */
function createStream() {
  const rows = 26, sides = many(12, 8), position = [], index = [];
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= sides; j++) { const a = j / sides * TAU; position.push(Math.cos(a), i / rows, Math.sin(a)); }
  for (let i = 0; i < rows; i++) for (let j = 0; j < sides; j++) { const a = i * (sides + 1) + j, c = a + sides + 1; index.push(a, a + 1, c, a + 1, c + 1, c); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((v, i) => (i % 3 === 1 ? 0 : v)), 3));
  g.setIndex(index);
  const from = uniform(new THREE.Vector3()), to = uniform(new THREE.Vector3()), leave = uniform(new THREE.Vector3()), flow = uniform(0), head = uniform(0), thick = uniform(1), t = water.clock;
  const mat = new THREE.MeshPhysicalNodeMaterial({ metalness: 0, roughness: 0.04, transparent: true, depthWrite: false });
  mat.name = 'Stream';
  const v = positionGeometry.y.mul(head), way = to.sub(from), line = (k) => from.add(way.mul(vec3(k, k.mul(k), k))).add(leave.mul(k.mul(float(1).sub(k))));
  const run = v.mul(5).sub(t.mul(9)), turn = varying(positionGeometry.xz), down = varying(v);
  const radius = mix(0.017, 0.0085, pow(v, 0.6)).mul(flow.mul(0.6).add(0.4)).mul(tableNoise(vec2(run.mul(1.7), 3)).x.sub(0.5).mul(v).mul(1.5).add(1)).mul(step(0.001, flow)).mul(thick);
  mat.positionNode = Fn(() => { const p = line(v).toVar(), sway = tableNoise(vec2(run, 9)).xy.sub(0.5).mul(v.mul(v)).mul(thick.mul(0.028)); return p.add(vec3(positionGeometry.x.mul(radius).mul(1.25).add(sway.x), 0, positionGeometry.z.mul(radius).add(sway.y))); })();
  const N = varying(vec3(positionGeometry.x, 0.08, positionGeometry.z)), ripple = tableNoise(vec2(turn.x.mul(2.2).add(down.mul(3)), down.mul(11).sub(t.mul(17)))).toVar(), fine = tableNoise(vec2(turn.y.mul(4).sub(down.mul(5)), down.mul(29).sub(t.mul(34)))).toVar();
  const n = normalize(cameraViewMatrix.transformDirection(normalize(N.add(vec3(ripple.x.sub(0.5), ripple.z.sub(0.5), ripple.y.sub(0.5)).mul(1.5)).add(vec3(fine.x.sub(0.5), 0, fine.y.sub(0.5)).mul(0.9))))), rim = pow(float(1).sub(abs(n.z)), 2);
  mat.colorNode = vec3(0.62, 0.78, 0.8);
  mat.normalNode = n;
  mat.emissiveNode = vec3(1.0, 0.95, 0.85).mul(smoothstep(0.68, 0.8, ripple.w.mul(0.6).add(fine.z.mul(0.4)))).mul(0.55);
  mat.opacityNode = rim.mul(0.6).add(0.2).add(smoothstep(0.55, 0.8, ripple.y).mul(0.4)).min(0.95);
  flatless(mat);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Stream';
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  // Drops that jump where it lands
  const count = many(46, 26), d = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1), seeds = new Float32Array(count * 4), rand = mulberry32(8);
  for (const key of ['position', 'normal', 'uv']) d.setAttribute(key, plane.attributes[key]);
  d.setIndex(plane.index);
  for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
  d.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  d.instanceCount = count;
  const wet = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false }), s = attribute('aSeed', 'vec4'), beat = t.div(s.x.mul(0.25).add(0.3)).add(s.y.mul(9)), k = fract(beat).toVar('dropT'), a = beat.sub(k).mul(2.4).add(s.z.mul(TAU)), up = s.w.mul(s.w).mul(0.16).add(0.03), middle = to.add(vec3(cos(a).mul(k).mul(s.z.mul(0.12).add(0.03)), k.mul(float(1).sub(k)).mul(4).mul(up), sin(a).mul(k).mul(s.z.mul(0.12).add(0.03))));
  wet.name = 'Drops';
  wet.positionNode = middle.add(facing(positionGeometry.xy.mul(s.y.mul(s.y).mul(0.0034).add(0.0014)).mul(flow.mul(2)).mul(step(0.98, head))));
  const q = uv().sub(0.5).mul(2), r = length(q);
  wet.colorNode = mix(vec3(0.35, 0.5, 0.55), vec3(2.2, 2.1, 1.9), smoothstep(0.5, 0.1, length(q.sub(vec2(-0.25, 0.35)))));
  wet.opacityNode = smoothstep(1.0, 0.8, r).mul(pow(r, 2).mul(0.5).add(0.4));
  flatless(wet);
  const drops = new THREE.Mesh(d, wet);
  drops.name = 'Drops';
  drops.frustumCulled = false;
  drops.renderOrder = 7;
  const group = new THREE.Group();
  group.add(mesh, drops);
  return { group, set(p, q, much, reached = 1, out = null, wide = 1) { thick.value = wide; from.value.copy(p); to.value.copy(q); flow.value = much; head.value = reached; leave.value.copy(out || from.value.clone().set(0, 0, 0)); group.visible = much > 0.001; } };
}

export { createSkins, createLadle, createStream, plainMaterial, stillMaterial };
