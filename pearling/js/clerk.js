import * as THREE from 'three/webgpu';
import { cameraPosition, dot, float, mix, normalWorld, normalize, positionWorld, smoothstep, uniform, vec3 } from 'three/tsl';
import { createHand } from './hands.js';
import { KIND, Masonry, look, lerp } from './engine/shapes.js';

// The two hands of the merchant's clerk over the red cloth: they pour, shake, take a pearl between two fingers and lay weights on the
// scales. Whoever tells a hand where to go gives the place of what it holds, and the way its fingers and its thumb point.
//
// Everything in the metres of the room (js/upper-room.js).

const TAU = Math.PI * 2, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), V = (x, y, z) => new THREE.Vector3(x, y, z);
const ease = (t) => { t = clamp(t); return t * t * t * (t * (6 * t - 15) + 10); };

// How thumb and forefinger meet over something small: its size, five angles of the thumb, four of the forefinger, and where it is held, in
// the metres of the right hand. Fitted to the skin of js/hands.js, so that both pads touch it: when the hands change, fit them again
const GRIPS = [
  [0.007, [0.357, 0.339, -0.312, 0.09, 0.039], [0.154, 0.455, 0.862, 0.578], [0.0249, -0.0485, 0.1063]],
  [0.0095, [0.345, 0.289, -0.242, 0.065, 0.108], [0.099, 0.487, 0.778, 0.604], [0.0265, -0.0495, 0.1059]],
  [0.0115, [0.341, 0.283, -0.225, 0.095, 0.032], [0.245, 0.501, 0.765, 0.657], [0.024, -0.0488, 0.1042]]
];
// How the best one is shown: by the very tips, the other fingers closed out of the way. touch: where thumb and forefinger lie on it. (Only two
// fingertips are in that picture; root: the way from there back along each. And there the hand is drawn as small as makes the pearl 10.5 mm to it, or they would hide the window)
const SHOWS = {
  size: 0.0105, at: new THREE.Vector3(0.0221, -0.0477, 0.1044), touch: [new THREE.Vector3(0.737, 0.629, -0.247), new THREE.Vector3(-0.326, -0.333, 0.885)], root: [new THREE.Vector3(0, 0.88, 0.47), new THREE.Vector3(-0.55, 0.31, -0.77)],
  pose: { thumb: [0.251, 0.294, -0.126, 0.071, 0.198], index: [0.197, 0.428, 0.907, 0.528], middle: [0, 1.35, 1.6, 0.9], ring: [0, 1.45, 1.6, 0.9], little: [0, 1.5, 1.55, 0.9] }
};
/** { pose, at } for something of this size (m) between two fingers */
function grip(size) {
  const i = size > GRIPS[1][0] ? 1 : 0, [a, b] = [GRIPS[i], GRIPS[i + 1]], t = clamp((size - a[0]) / (b[0] - a[0])), mid = (k) => a[k].map((v, n) => lerp(v, b[k][n], t));
  return { pose: { thumb: mid(1), index: mid(2), middle: [0, 0.62, 0.7, 0.35], ring: [0.03, 0.5, 0.6, 0.3], little: [0.08, 0.36, 0.5, 0.25] }, at: V(...mid(3)) };
}
const PINCH = grip(0.0095);
const POSE = {
  pinch: PINCH.pose,
  // Opened a little, before and after
  near: { thumb: [0.3, 0.2, -0.45, 0.2, 0.02], index: [0.15, 0.36, 0.72, 0.5], middle: [0.03, 0.5, 0.62, 0.35], ring: [0.03, 0.44, 0.56, 0.3], little: [0.08, 0.32, 0.46, 0.25] },
  // Round the rim of a bowl: the thumb on it, four fingers below
  rim: { thumb: [0.3, 0.3, -0.5, 0.2, 0.05], index: [0.12, 0.46, 0.84, 0.56], middle: [0.02, 0.5, 0.84, 0.52], ring: [-0.02, 0.52, 0.82, 0.5], little: [-0.02, 0.5, 0.74, 0.46] },
  bag: { thumb: [0.34, 0.42, -0.5, 0.3, 0.42], index: [-0.02, 0.86, 0.8, 0.46], middle: [0, 0.9, 0.84, 0.48], ring: [0.02, 0.94, 0.86, 0.5], little: [0.05, 0.96, 0.8, 0.48] },
  lies: { thumb: [0.12, 0.25, -0.1, 0.25, 0.25], index: [0.02, 0.24, 0.32, 0.2], middle: [0, 0.3, 0.38, 0.22], ring: [-0.02, 0.36, 0.42, 0.24], little: [0.02, 0.4, 0.44, 0.26] }
};
const BAG = V(0.004, -0.05, 0.078); // the middle of the bag in the right hand

/** A sleeve of thin cotton, from the wrist to behind the elbow, along -z */
function sleeve(material) {
  const m = new Masonry({ x: 0, z: 0 }), n = 28, rows = [];
  m.casting = false;
  for (let i = 0; i <= 26; i++) {
    const t = i / 26, z = -0.075 - t * 0.29, r = 0.043 + 0.02 * t + (i < 2 ? -0.0015 : 0);
    rows.push(Array.from({ length: n + 1 }, (_, j) => {
      const a = -j / n * TAU, fold = 0.0032 * Math.sin(z * 120 + 2.2 * Math.sin(a * 2 + 0.6)) * (0.4 + t) + 0.0024 * Math.sin(a * 5 + z * 40), sag = -0.016 * Math.max(0, -Math.sin(a)) * (0.35 + t);
      return [Math.cos(a) * (r + fold), Math.sin(a) * (r + fold) * 0.94 + sag, z];
    }));
  }
  const cotton = look(0xb3a58a, KIND.cloth, { extra: 0.35 }), at = { at: (i, j) => [j / n * 0.3, i / 26 * 0.29], closed: true };
  m.skin(rows, cotton, at);
  m.skin([rows[0], rows[0].map(([x, y, z]) => [x * 0.94, y * 0.94, z - 0.003]), rows[3].map(([x, y, z]) => [x * 0.9, y * 0.9, z])], look(0x5f5646, KIND.cloth, { extra: 0.35 }), at);
  return finish(m, material, 'Sleeve');
}
function finish(m, material, name) {
  for (let i = 0; i < m.position.length / 3; i++) { m.tint[i * 4 + 3] = 255; if (!m.kind[i * 4 + 2]) m.kind[i * 4 + 2] = 205; }
  const mesh = new THREE.Mesh(m.geometry(), material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** The bag the pearls came in: soft cotton dyed with indigo, gathered at its neck; the mouth points to -y */
function bag(material) {
  const m = new Masonry({ x: 0, z: 0 }), n = 40, rows = [], shape = [[0.052, 0.002], [0.05, 0.016], [0.042, 0.027], [0.026, 0.034], [0.008, 0.034], [-0.01, 0.029], [-0.024, 0.021], [-0.031, 0.0165], [-0.036, 0.0165], [-0.043, 0.021], [-0.051, 0.0255], [-0.05, 0.0225], [-0.04, 0.0155], [-0.028, 0.012]];
  m.casting = false;
  shape.forEach(([y, r], i) => rows.push(Array.from({ length: n + 1 }, (_, j) => {
    const a = j / n * TAU, neck = Math.exp(-(((y + 0.034) / 0.018) ** 2)), k = 1 + 0.17 * neck * Math.sin(a * 11 + 0.6 * Math.sin(a * 3)) + 0.05 * Math.sin(a * 4 + y * 60) + 0.03 * Math.sin(a * 7 - y * 90);
    return [Math.cos(a) * r * k, y + 0.0025 * Math.sin(a * 3 + i) * (i ? 1 : 0), Math.sin(a) * r * k];
  })));
  m.skin(rows, look(0x1c2a5e, KIND.cloth, { extra: 0.25 }), { at: (i, j) => [j / n * 0.16, i * 0.012], closed: true });
  m.tube(Array.from({ length: 25 }, (_, j) => { const a = j / 24 * TAU; return [Math.cos(a) * 0.0178, -0.0335 + 0.0008 * Math.sin(a * 5), Math.sin(a) * 0.0178]; }), 0.0012, 6, look(0xcaa35a, KIND.rope), { caps: false });
  return finish(m, material, 'Bag');
}

const _m = new THREE.Matrix4(), _x = V(0, 0, 0), _y = V(0, 0, 0), _z = V(0, 0, 0), _p = V(0, 0, 0), _q = new THREE.Quaternion();

class Worker {
  /** side: -1 the right hand, 1 the left one */
  constructor(side, { material, skin, parent, elbow }) {
    this.side = side;
    this.hand = createHand(side, { who: 'woman', caps: false }); // (a young clerk who has never pulled a rope: a slender hand without veins)
    this.group = this.hand.group;
    this.hand.mesh.material = skin(this.hand.mesh.material);
    this.sleeve = sleeve(material);
    this.hand.bones[0].add(this.sleeve);
    this.elbow = elbow; // where it is, in the room
    this.reach = elbow.clone(); // and where it goes
    this.hold = PINCH.at.clone(); // what of the hand holds something, in its own metres
    this.roll = 0;
    this.from = { p: V(0, 0, 0), q: new THREE.Quaternion(), a: V(0, 0, 0), s: 1 };
    this.goal = null;
    this.t = this.long = 1;
    this.arc = 0;
    this.then = null;
    this.space = parent;
    parent.add(this.group);
  }

  /**
   * Goes to { at: V or () => V, fingers: the way they point, thumb: the way the back of the thumb's side looks, pose, anchor: what of the
   * hand comes to be there } within so many seconds, over a hill `arc` high
   */
  go(goal, seconds, { arc = 0, then = null } = {}) {
    this.from.p.copy(this.group.position);
    this.from.q.copy(this.group.quaternion);
    this.from.a.copy(this.hold);
    this.from.s = this.group.scale.x;
    this.goal = goal;
    this.t = 0;
    this.long = Math.max(seconds, 1e-3);
    this.arc = arc;
    this.then = then;
  }

  get there() { return this.t >= 1; }

  update(dt) {
    const { goal, group } = this;
    if (!goal) return;
    this.t = Math.min(1, this.t + dt / this.long);
    const k = ease(this.t), at = typeof goal.at === 'function' ? goal.at() : goal.at;
    _z.set(...goal.fingers).normalize();
    _x.set(...goal.thumb).multiplyScalar(-this.side); // (the thumb of the right hand is at +x)
    _y.crossVectors(_z, _x).normalize();
    _x.crossVectors(_y, _z);
    _q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
    const a = goal.anchor || PINCH.at, size = goal.scale || 1;
    _p.set(a.x * -this.side, a.y, a.z).multiplyScalar(size).applyQuaternion(_q).negate().add(at);
    this.hold.lerpVectors(this.from.a, a, k);
    group.scale.setScalar(lerp(this.from.s, size, k));
    this.elbow.lerp(this.reach, 1 - Math.exp(-dt / 0.35));
    group.quaternion.slerpQuaternions(this.from.q, _q, k);
    group.position.lerpVectors(this.from.p, _p, k);
    group.position.y += Math.sin(Math.PI * k) * this.arc;
    this.hand.pose(goal.pose || POSE.pinch, 1 - Math.exp(-dt / (goal.quick || 0.09)));
    group.updateMatrixWorld();
    this.hand.elbow(this.space.localToWorld(_p.copy(this.elbow)), this.roll);
    if (this.t >= 1 && this.then) { const f = this.then; this.then = null; f(); }
  }

  /** Where what it holds is, in the room */
  held(out) { return this.space.worldToLocal(this.group.localToWorld(out.set(this.hold.x * -this.side, this.hold.y, this.hold.z))); }

  /** At once */
  put(goal) { this.go(goal, 1e-3); this.update(1); this.hand.pose(goal.pose || POSE.pinch); }

  dispose() { this.hand.dispose(); }
}

/** Both hands: { left, right, bag, pinch(size), update(dt), dispose() } */
function createClerk(room) {
  // Held into the light the thin edges of the fingers glow red
  const near = uniform(0), away = float(1).sub(dot(normalize(normalWorld), normalize(cameraPosition.sub(positionWorld))).abs()), glow = vec3(0.85, 0.12, 0.045).mul(smoothstep(0.35, 0.96, away).pow(2)).mul(near.mul(0.4).add(0.1));
  let own = null;
  const skin = (from) => { if (!own) { own = from.clone(); own.lightsNode = room.free; own.colorNode = from.colorNode.mul(mix(vec3(0.95, 0.66, 0.5), vec3(1), near)); own.emissiveNode = from.emissiveNode ? from.emissiveNode.mul(near.oneMinus()).mul(vec3(0.5, 0.36, 0.28)).add(glow) : glow; } return own; };
  const o = { material: room.material, skin, parent: room.group };
  const right = new Worker(-1, { ...o, elbow: V(0.36, 0.44, 0.34) }), left = new Worker(1, { ...o, elbow: V(-0.36, 0.44, 0.34) }), red = bag(room.material);
  red.position.copy(BAG);
  right.group.add(red);
  return {
    left, right, bag: red, near,
    pinch: grip,
    /** The bag lies on the cloth, or is in the hand */
    lay(at) { if (at) { room.group.add(red); red.position.set(...at); red.rotation.set(1.42, 0.5, 0.9, 'YXZ'); } else { right.group.add(red); red.position.copy(BAG); red.rotation.set(0, 0, 0); } },
    /** The mouth of the bag */
    mouth(out) { return right.group.localToWorld(out.copy(BAG).add(_p.set(0, -0.046, 0))).sub(room.group.position); },
    update(dt) { left.update(dt); right.update(dt); },
    dispose() { left.dispose(); right.dispose(); }
  };
}

/** The buyer's case: calf over wood, a brass catch, dark velvet in it with a hollow for one pearl. { group, lid(k): 1 open .. 0 shut, bed } */
function createCase(material) {
  const group = new THREE.Group(), lid = new THREE.Group(), calf = look(0x4a2110, KIND.plain, { extra: 0.75 }), velvet = look(0x1b1734, KIND.cloth, { extra: 0.6 }), brass = look(0xd9a550, KIND.metal, { extra: 0.2 }), W = 0.062, D = 0.044, H = 0.021;
  const half = (top) => {
    const m = new Masonry({ x: 0, z: 0 }), y = (v) => (top ? H * 0.8 - v : v), n = 44, ring = (w, d, h) => Array.from({ length: n + 1 }, (_, j) => { const a = j / n * TAU * (top ? -1 : 1), c = Math.cos(a), s = Math.sin(a), k = 1 / (Math.abs(c) ** 7 + Math.abs(s) ** 7) ** (1 / 7); return [c * k * w, y(h), s * k * d + (top ? D : 0)]; });
    m.casting = false;
    const h = top ? H * 0.8 : H, along = { at: (i, j) => [j / n * 0.22, i * 0.012] };
    m.skin([ring(W * 0.02, D * 0.02, 0), ring(W - 0.004, D - 0.004, 0), ring(W - 0.001, D - 0.001, 0.0012), ring(W, D, 0.004), ring(W, D, h - 0.0015), ring(W - 0.0008, D - 0.0008, h), ring(W - 0.004, D - 0.004, h)], calf, along);
    // The velvet: padded, sinking to the middle
    const rows = []; for (let i = 0; i <= 16; i++) { const t = i / 16, q = 1 - t * 0.985, r = Math.hypot((W - 0.004) * q, (D - 0.004) * q); rows.push(ring((W - 0.004) * q, (D - 0.004) * q, h - 0.001 - (top ? 0.004 : 0.0028) * Math.sin(Math.min(1, t * 4) * Math.PI / 2) + 0.0042 * Math.sin(Math.min(1, t * 1.25) * Math.PI) - (top ? 0 : 0.0052 * Math.exp(-((r / 0.0095) ** 2))))); }
    m.skin(rows, velvet, { at: (i, j) => [j / n * 0.05, i * 0.004] });
    for (const x of [-0.03, 0.03]) m.box(x, top ? 2 * D : -D, 0, 0.007, 0.0012, y(h) - 0.0055, y(h) + 0.0035, brass);
    if (top) m.box(0, 0.0005, 0, 0.0065, 0.0014, -0.004, 0.006, brass); else m.lathe(0, D + 0.001, [[0.003, H - 0.009], [0.0035, H - 0.006], [0, H - 0.004]], 12, brass);
    return finish(m, material, 'Case');
  };
  const lower = half(false), upper = half(true);
  upper.position.set(0, 0, -2 * D); // (the hinge is the lid's own middle; shut, it lies over the lower half)
  upper.rotation.y = 0;
  lid.position.set(0, H, -D);
  upper.position.set(0, 0, 0);
  lid.add(upper);
  group.add(lower, lid);
  return { group, bed: new THREE.Vector3(0, H - 0.0075, 0), lid(k) { lid.rotation.x = -k * 1.95; } };
}

/**
 * The cloth over the two hands: a square one, thrown over them cornerwise, so that its folds run from the knuckles down to the point that
 * hangs towards the eye. `rods` are what lies under it: [x, y, z, r, x2, y2, z2]. { mesh, spread(p, turn), step(dt, rods), show() }
 */
function createShawl(material, { side = 0.6, n = 42, eye = [0.1, 0.7, 1], floor }) {
  const w = n + 1, count = w * w, at = new Float32Array(count * 3), old = new Float32Array(count * 3), g = new THREE.BufferGeometry(), index = [], face = new Float32Array(count * 2), links = [], d = side / n, id = (i, j) => j * w + i;
  const tint = new Uint8Array(count * 4), kind = new Uint8Array(count * 4), cotton = look(0xc9bb9f, KIND.cloth, { extra: 0.2 }), indigo = look(0x23305a, KIND.cloth, { extra: 0.2 }), madder = look(0x7c2420, KIND.cloth, { extra: 0.2 });
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    // Undyed cotton with a border of indigo, a thin red line within it, and small sprigs all over
    const k = id(i, j), hem = Math.min(i, j, n - i, n - j), sprig = hem > 5 && ((i % 8 === 1 && j % 8 === 1) || (i % 8 === 5 && j % 8 === 5));
    tint.set([...(hem === 1 || hem === 2 ? indigo : hem === 4 || sprig ? madder : cotton).tint, 215], k * 4);
    kind.set([KIND.cloth, 38, 150, 0], k * 4);
    face.set([i * d, j * d], k * 2);
    if (i < n && j < n) index.push(...((i + j) % 2 ? [k, k + w, k + 1, k + 1, k + w, k + w + 1] : [k, k + w, k + w + 1, k, k + w + 1, k + 1]));
    const link = (a, b, stiff) => { if (a >= 0 && a <= n && b <= n) links.push([k, id(a, b), Math.hypot(a - i, b - j) * d, stiff]); };
    link(i + 1, j, 0.5); link(i, j + 1, 0.5); link(i + 1, j + 1, 0.16); link(i - 1, j + 1, 0.16); link(i + 2, j, 0.035); link(i, j + 2, 0.035);
  }
  const A = Uint16Array.from(links, (l) => l[0] * 3), B = Uint16Array.from(links, (l) => l[1] * 3), L = Float32Array.from(links, (l) => l[2]), S = Float32Array.from(links, (l) => l[3]), size = count * 3;
  g.setAttribute('position', new THREE.BufferAttribute(at, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(size), 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 4, true));
  g.setAttribute('aFace', new THREE.BufferAttribute(face, 2));
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 4, true));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, material);
  mesh.name = 'Shawl';
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  let rest = 0, age = 0;
  /** Out of what lies under it. Cotton hardly slides on skin and sleeves: most of the way along them is taken back */
  const push = (rods) => {
    const grip = Math.min(0.96, 0.45 + age * 0.4); // (it finds its folds first, then it stays where it lies)
    for (const [x, y, z, r, ex, ey, ez] of rods) {
      const ux = ex - x, uy = ey - y, uz = ez - z, uu = ux * ux + uy * uy + uz * uz + 1e-9, x0 = Math.min(x, ex) - r, x1 = Math.max(x, ex) + r, y0 = Math.min(y, ey) - r, y1 = Math.max(y, ey) + r, z0 = Math.min(z, ez) - r, z1 = Math.max(z, ez) + r;
      for (let k = 0; k < size; k += 3) {
        const ax = at[k], ay = at[k + 1], az = at[k + 2];
        if (ay < y0 || ax < x0 || ax > x1 || az < z0 || az > z1 || ay > y1) continue;
        const t = Math.min(1, Math.max(0, ((ax - x) * ux + (ay - y) * uy + (az - z) * uz) / uu)), px = ax - x - ux * t, py = Math.abs(ay - y - uy * t) + r * 0.12, pz = az - z - uz * t, dd = px * px + py * py + pz * pz;
        if (dd >= r * r || dd < 1e-10) continue;
        const f = r / Math.sqrt(dd) - 1;
        at[k] += px * f; at[k + 1] = y + uy * t + py * (f + 1); at[k + 2] += pz * f; // (never out below: it was thrown over them)
        const vx = at[k] - old[k], vy = at[k + 1] - old[k + 1], vz = at[k + 2] - old[k + 2], out = (vx * px + vy * py + vz * pz) / dd;
        at[k] -= (vx - px * out) * grip; at[k + 1] -= (vy - py * out) * grip; at[k + 2] -= (vz - pz * out) * grip;
      }
    }
    for (let k = 1; k < size; k += 3) if (at[k] < floor) { at[k] = floor; at[k - 1] = old[k - 1]; at[k + 1] = old[k + 1]; }
  };
  const one = (rods, h) => {
    for (let k = 0; k < size; k++) { const v = (at[k] - old[k]) * 0.96; old[k] = at[k]; at[k] += v - (k % 3 === 1 ? 9.8 * h * h : 0); }
    for (let round = 0; round < 4; round++) {
      for (let l = 0; l < A.length; l++) {
        const a = A[l], b = B[l], x = at[b] - at[a], y = at[b + 1] - at[a + 1], z = at[b + 2] - at[a + 2], q = Math.sqrt(x * x + y * y + z * z) || 1e-6, f = (q - L[l]) / q * S[l];
        at[a] += x * f; at[a + 1] += y * f; at[a + 2] += z * f; at[b] -= x * f; at[b + 1] -= y * f; at[b + 2] -= z * f;
      }
      if (round === 1 || round === 3) push(rods);
    }
  };
  return {
    mesh,
    /** Held out flat over a point, in slight waves round it, about to fall */
    spread(p, turn) {
      const c = Math.cos(turn), s = Math.sin(turn);
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        const a = (i - n / 2) * d, b = (j - n / 2) * d, q = Math.hypot(a, b), g2 = Math.atan2(b, a), k = id(i, j) * 3, close = 1 - 0.1 * Math.min(1, q / 0.2);
        at[k] = p.x + (a * c - b * s) * close; at[k + 1] = p.y + 0.2 * q * Math.sin(g2 * 9 + 1.3 * Math.sin(g2 * 2 + 0.6)) * Math.min(1, q * 6) - 0.35 * q * q; at[k + 2] = p.z + (a * s + b * c) * close;
      }
      old.set(at);
      rest = age = 0;
    },
    step(dt, rods) {
      const h = 1 / 60;
      for (rest = Math.min(rest + dt, 0.05); rest >= h; rest -= h) { one(rods, h); age += h; }
    },
    show() {
      g.attributes.position.needsUpdate = true;
      g.computeVertexNormals();
      // In the valleys of the folds there is less light: how far each knot lies below the ones round it, near by and farther off
      const normal = g.attributes.normal.array;
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        const k = id(i, j) * 3;
        let deep = 0;
        for (const f of [2, 4]) { const l = id(Math.max(0, i - f), j) * 3, e = id(Math.min(n, i + f), j) * 3, t = id(i, Math.max(0, j - f)) * 3, b = id(i, Math.min(n, j + f)) * 3; for (let q = 0; q < 3; q++) deep += ((at[l + q] + at[e + q] + at[t + q] + at[b + q]) / 4 - at[k + q]) * normal[k + q] / f; }
        if (normal[k] * eye[0] + normal[k + 1] * eye[1] + normal[k + 2] * eye[2] < 0) deep = -deep;
        const open = Math.min(1, Math.max(0.3, 0.88 - deep * 62)), soft = k / 3 * 4;
        kind[soft + 2] += (175 * open - kind[soft + 2]) * 0.3; tint[soft + 3] += (245 * open - tint[soft + 3]) * 0.3;
      }
      g.attributes.aKind.needsUpdate = g.attributes.aTint.needsUpdate = true;
    }
  };
}

export { BAG, PINCH, POSE, SHOWS, createCase, createClerk, createShawl, ease, finish };
