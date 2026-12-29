import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraWorldMatrix, clamp, color, dot, float, floor, fract, fwidth, max, min, mix, modelWorldMatrixInverse, mrt, normalLocal, normalView, normalWorldGeometry, normalize, positionGeometry, property,
  sin, smoothstep, time, uniform, varying, varyingProperty, vec2, vec3, vec4
} from 'three/tsl';
import { BOATS, HELM, RIGS, RUDDER, YARD_SLING, boatGeometry, deckHeight, hullProfile, railAt, rudderGeometry, wheelGeometry, yardGeometry, yardSag } from './boats.js';
import { createPeople } from './people.js';
import { bumpNormal, hash2D, skyUniforms, tableNoise } from './engine/shading.js';
import { KIND, Masonry, look } from './engine/shapes.js';
import { periodMaterial } from './engine/surfaces.js';
import { Trail } from './sea.js';
import { PHONE } from './stage.js';

// The boat of the story, the sambuk one sails and dives from. Everything aboard is a child of `frame`, whose metres are the boat's
// own: the bow along +x, starboard +z, height 0 the water line.
//
// Under sail (sail: 'set') it is alive: steer() moves it by wind and helm, its lateen sails, ropes, wheel and rudder follow. The sails
// (Sails) and how they hang (Rig) also serve the other boats of the fleet (chapters/sail.js).

const clamp1 = (v, a = -1, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (a, b, x) => { const t = clamp1((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const near = (dt, seconds) => 1 - Math.exp(-dt / seconds);

// --- The sails ------------------------------------------------------------------------------------------------------------------

// Cotton in strips of 18 inches sewn together along the after edge (Lorimer), cream and never washed. Light comes through it
const STRIP = 0.46, TIE = 0.62; // m: a strip's width, and between the ties at the yard
const through = property('vec3', 'clothThrough'); // the share of the sun that comes out on the other side

/** Daylight as on anything rough, and what of the sun shines through the cloth from behind */
class ClothLight extends THREE.PhysicalLightingModel {
  direct(input, builder) {
    super.direct(input, builder);
    const { lightDirection, lightColor, reflectedLight } = input;
    reflectedLight.directDiffuse.addAssign(lightColor.mul(through).mul(max(dot(normalView, lightDirection).negate(), 0)).mul(1 / Math.PI));
  }
}

let _cloth = null;
/**
 * The material of sails and flags, whose geometry is a flat grid (u from the fore end to the peak, v from the yard to the foot). All
 * else is in the instance: aA, aB: the ends of its head on the yard, and in w how deep it bellies (m, less than 0 to the other side)
 * and how much it shakes; aT, aC: tack and clew, a seed and the width at the foot (m); aLee: out of its plane, and the sag of the
 * yard (m); aUp: up in its plane, and 1 for a flag that streams from A .. T; aTone: its colour and how fresh the wind is.
 */
function clothMaterial() {
  if (_cloth) return _cloth;
  const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  mat.name = 'Cloth';
  const [A, B, T, C, lee, up, tone] = ['aA', 'aB', 'aT', 'aC', 'aLee', 'aUp', 'aTone'].map((name) => attribute(name, 'vec4'));
  const belly = A.w, shake = B.w, seed = T.w, width = C.w, sag = lee.w, flag = up.w, fresh = tone.w, PI = Math.PI;

  const at = (u, v) => {
    // The head follows the yard, drawn up to it at every tie
    const ties = floor(width.div(TIE).add(0.5)), head = mix(A.xyz, B.xyz, u).add(up.xyz.mul(sag.mul(u).mul(u.oneMinus()).sub(sin(u.mul(ties).mul(PI)).abs().mul(0.055).mul(flag.oneMinus()))));
    const p = mix(head, mix(T.xyz, C.xyz, u), v).toVar();
    // Fullest above the middle; at the foot and the after edge, where only the corners hold it, it stands out as well
    const round = sin(u.pow(0.85).mul(PI)).mul(sin(v.mul(2.3))), leech = smoothstep(0.55, 1.0, u).mul(sin(v.mul(PI))).mul(0.34);
    // Shaking: the wind comes at its fore edge from both sides, and waves run aft through it
    const loose = v.mul(1.25).sub(v.mul(v).mul(0.4)).mul(smoothstep(0.9, 0.0, u).mul(0.75).add(0.25));
    const wave = sin(u.mul(9).sub(time.mul(9.5)).add(v.mul(3)).add(seed)).mul(0.5).add(sin(u.mul(20).sub(time.mul(17)).sub(v.mul(5))).mul(0.24)).add(sin(v.mul(9).add(time.mul(6)).add(seed)).mul(0.16));
    const flutter = sin(v.mul(24).sub(time.mul(13)).add(seed)).mul(smoothstep(0.86, 1.0, u)).add(sin(u.mul(31).sub(time.mul(11))).mul(smoothstep(0.9, 1.0, v)).mul(0.7)).mul(0.022).mul(fresh);
    const breath = sin(time.mul(1.3).add(seed)).mul(0.05).add(sin(time.mul(0.47).add(seed.mul(2))).mul(0.06)).mul(fresh).add(1);
    const sail = belly.mul(breath).mul(round.add(leech)).add(shake.mul(loose).mul(wave).mul(1.05)).add(flutter);
    const stream = sin(u.mul(7.5).sub(time.mul(8.2)).add(v.mul(1.4)).add(seed)).mul(u.pow(0.7)).mul(belly).add(sin(u.mul(15).sub(time.mul(13.5))).mul(u).mul(belly).mul(0.3));
    p.addAssign(lee.xyz.mul(mix(sail, stream, flag)));
    // What bellies out is missing below: the foot is drawn up in an arch
    p.addAssign(up.xyz.mul(belly.abs().mul(0.3).mul(sin(u.mul(PI))).mul(v.mul(v)).mul(flag.oneMinus())));
    return p;
  };
  const place = (shade) => Fn(() => {
    const { x: u, y: v } = positionGeometry, e = 0.012, p = at(u, v).toVar();
    const du = at(min(u.add(e), 1), v).sub(at(max(u.sub(e), 0), v)), dv = at(u, min(v.add(e), 1)).sub(at(u, max(v.sub(e), 0)));
    normalLocal.assign(normalize(du.cross(dv)));
    // (its shadow falls from a little behind it, or it would lie on the sail itself and no light come through)
    if (shade) p.subAssign(normalize(modelWorldMatrixInverse.mul(vec4(skyUniforms.uSunDir, 0)).xyz).mul(0.45));
    return p;
  })();
  mat.positionNode = place(false);
  mat.castShadowPositionNode = place(true);

  const uv = varying(positionGeometry.xy, 'vClothUv'), size = varying(vec2(width, mix(A.xyz, B.xyz, 0.5).sub(mix(T.xyz, C.xyz, 0.5)).length()), 'vClothSize');
  const own = varying(vec2(seed, flag), 'vClothOwn').round(), tint = varying(tone.xyz, 'vClothTone');
  const metres = uv.mul(size);
  const strip = floor(metres.x.div(STRIP)), beside = fract(metres.x.div(STRIP)).sub(0.5).abs().oneMinus().sub(0.5).mul(STRIP); // m to the next seam
  const surface = Fn(() => {
    const px = max(fwidth(metres.x), 1e-4).toVar(), py = max(fwidth(metres.y), 1e-4), wide = max(px, py).toVar(), sail = own.y.oneMinus();
    const h = hash2D(vec2(strip, own.x)).toVar(), h2 = hash2D(vec2(strip.add(31), own.x.add(7))).toVar();
    const cloud = tableNoise(metres.mul(vec2(0.7, 0.32)).add(own.x)).toVar(), grain = tableNoise(metres.mul(vec2(9, 5))).toVar();
    // Every strip has its own age; some have been let in from an older sail
    const base = tint.mul(h.mul(0.17).add(0.88)).toVar();
    base.assign(mix(base, base.mul(color(0xe2c795)), smoothstep(0.62, 0.95, h2).mul(0.75).mul(sail)));
    base.mulAssign(cloud.x.sub(0.5).mul(0.2).add(1).add(grain.x.sub(0.5).mul(0.07)));
    // Salt and dust from the foot upwards, tar off the ropes along the yard
    const dirt = smoothstep(0.55, 1.05, uv.y.add(cloud.y.sub(0.5).mul(0.5))).mul(0.5).add(smoothstep(0.1, 0.0, uv.y).mul(0.35)).mul(cloud.z.mul(0.7).add(0.4)).mul(sail);
    base.assign(mix(base, base.mul(color(0xb08d5c)).mul(1.15), dirt));
    // Two layers of cloth where the strips overlap, and where a length ends; a patch here and there
    const seam = smoothstep(max(px, 0.012).add(0.02), 0.012, beside).mul(min(float(1), float(0.045).div(px)));
    const joint = fract(metres.y.div(5.1).add(h.mul(7.3))).mul(5.1).toVar(), across = smoothstep(0.045, 0.03, joint.sub(0.05).abs()).mul(min(float(1), float(0.06).div(py)));
    const cell = floor(metres.y.div(1.35)), odd = hash2D(vec2(strip.add(cell.mul(13)), own.x.add(3))), inside = fract(metres.y.div(1.35)).sub(0.5).abs();
    const patch = smoothstep(0.945, 0.95, odd).mul(smoothstep(0.36, 0.34, inside)).toVar();
    const double = clamp(seam.add(across).mul(sail).add(patch.mul(sail)), 0, 1).toVar();
    base.mulAssign(double.mul(-0.09).add(1).sub(patch.mul(sail).mul(0.07)));
    // The rope along its edges
    const edge = min(min(uv.x, uv.x.oneMinus()).mul(size.x), uv.y.oneMinus().mul(size.y)), rope = smoothstep(max(px, py).add(0.036), 0.03, edge).mul(sail).toVar();
    base.assign(mix(base, color(0x82693f).mul(sin(metres.x.add(metres.y).mul(120)).mul(0.2).add(0.9)), rope));
    const weave = tableNoise(metres.mul(vec2(150, 60))).x.sub(0.5).mul(smoothstep(0.012, 0.003, wide));
    // (hand spun yarn is thick in one place and thin in the next: streaks a finger wide along both ways of the weave, and they show most against the light)
    const yarn = tableNoise(metres.mul(vec2(46, 1.3)).add(own.x)).x.add(tableNoise(metres.mul(vec2(2.3, 41)).add(own.x)).y).sub(1).mul(smoothstep(0.034, 0.008, wide)).mul(sail).toVar();
    base.mulAssign(weave.mul(0.22).add(yarn.mul(0.2)).add(1));
    // Two rows of stitches hold every seam
    const stitch = smoothstep(0.004, 0.002, beside.sub(0.016).abs()).mul(smoothstep(0.42, 0.48, fract(metres.y.mul(46)))).mul(smoothstep(0.006, 0.002, wide)).mul(sail);
    base.mulAssign(stitch.mul(-0.4).add(1));
    // (what comes through is warmer, and less of it where the cloth lies double)
    through.assign(base.mul(color(0xffe7bd)).mul(double.mul(-0.5).add(1)).mul(rope.oneMinus()).mul(mix(float(0.62), float(0.5), own.y)));
    return base;
  })();
  mat.colorNode = surface;
  mat.roughnessNode = float(0.93);
  mat.normalNode = Fn(() => {
    // Puckered along the seams, drawn into folds that run out from the corners where it is made fast
    const sail = own.y.oneMinus(), clew = vec2(uv.x.oneMinus(), uv.y.oneMinus()).mul(size).toVar(), tack = vec2(uv.x, uv.y.oneMinus()).mul(size).toVar();
    const fold = (p, k) => tableNoise(vec2(p.y.atan(p.x.add(0.05)).mul(k), p.length().mul(0.12).add(own.x))).x.mul(smoothstep(4.6, 0.3, p.length())).mul(smoothstep(0.0, 0.9, p.length()));
    const close = smoothstep(0.05, 0.012, fwidth(metres.x));
    const pucker = sin(metres.y.mul(38).add(tableNoise(metres.mul(vec2(3, 1.5))).y.mul(9))).mul(smoothstep(0.12, 0.0, beside)).mul(0.0022).mul(close);
    const slack = tableNoise(metres.mul(vec2(1.05, 0.36)).add(own.x)).x.mul(0.045).add(tableNoise(metres.mul(vec2(3.2, 1.1))).y.mul(0.012));
    const ridge = smoothstep(0.03, 0.0, beside).mul(0.003).mul(close);
    return bumpNormal(slack.add(fold(clew, 6.5).add(fold(tack, 5.5)).mul(0.05)).add(pucker).add(ridge).mul(sail));
  })();
  mat.setupLightingModel = () => new ClothLight();
  // Where the sun runs along the sail it gives next to no light, and its shadow, however far it is moved, still lies on it in spots
  mat.receivedShadowNode = Fn(([shadow]) => mix(shadow, 1, smoothstep(0.24, 0.08, dot(normalWorldGeometry, skyUniforms.uSunDir).abs())));
  return (_cloth = mat);
}

const PARTS = ['aA', 'aB', 'aT', 'aC', 'aLee', 'aUp', 'aTone'], STRIDE = PARTS.length * 4;
const COTTON = new THREE.Color(0xe6dcc4), RED = new THREE.Color(0x9c1f17);
const _p = new THREE.Vector3();

/** So many sails and flags in one mesh, each a grid of columns x rows faces. set() places one */
class Sails {
  constructor(count, columns, rows, { shadows = true } = {}) {
    const geometry = new THREE.InstancedBufferGeometry(), position = [], index = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) position.push(i / columns, j / rows, 0);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const a = j * (columns + 1) + i, b = a + 1, c = a + columns + 1, d = c + 1;
        index.push(a, b, d, a, d, c);
      }
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(position.length), 3));
    geometry.setIndex(index);
    this.data = new THREE.InstancedInterleavedBuffer(new Float32Array(count * STRIDE), STRIDE);
    this.data.setUsage(THREE.DynamicDrawUsage);
    PARTS.forEach((name, i) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.data, 4, i * 4)));
    geometry.instanceCount = count;
    this.mesh = new THREE.Mesh(geometry, clothMaterial());
    this.mesh.name = 'Sails';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = true;
  }

  put(i, part, v, w, matrix, way = false) {
    if (matrix) way ? _p.copy(v).transformDirection(matrix) : _p.copy(v).applyMatrix4(matrix); else _p.copy(v);
    const { array } = this.data, k = i * STRIDE + part * 4;
    array[k] = _p.x; array[k + 1] = _p.y; array[k + 2] = _p.z; array[k + 3] = w;
  }

  tone(i, c, fresh) {
    const { array } = this.data, k = i * STRIDE + 24;
    array[k] = c.r; array[k + 1] = c.g; array[k + 2] = c.b; array[k + 3] = fresh;
  }

  /** The sail of a Rig; matrix: from the boat's metres into those of the mesh */
  sail(i, rig, { shake = 0, fresh = 1, seed = 1, matrix = null } = {}) {
    this.put(i, 0, rig.head, rig.belly, matrix);
    this.put(i, 1, rig.peak, shake, matrix);
    this.put(i, 2, rig.tack, seed, matrix);
    this.put(i, 3, rig.clew, rig.width, matrix);
    this.put(i, 4, rig.side, rig.sag, matrix, true);
    this.put(i, 5, rig.up, 0, matrix, true);
    this.tone(i, COTTON, fresh);
    this.data.needsUpdate = true;
  }

  /** A flag on a pole: its upper corner at the hoist, the way it streams, its length and height (m); limp: 0 streaming .. 1 hanging down */
  flag(i, at, way, long, high, { limp = 0.15, seed = 1, matrix = null } = {}) {
    const c = Math.cos(limp * 1.4) * long, down = Math.sin(limp * 1.4) * long;
    this.put(i, 0, _a.copy(at), long * 0.075, matrix);
    this.put(i, 1, _a.set(at.x + way.x * c, at.y - down, at.z + way.z * c), 0, matrix);
    this.put(i, 2, _a.set(at.x, at.y - high, at.z), seed, matrix);
    this.put(i, 3, _a.set(at.x + way.x * c * 0.97, at.y - high - down * 1.06, at.z + way.z * c * 0.97), long, matrix);
    this.put(i, 4, _a.set(-way.z, 0, way.x), 0, matrix, true);
    this.put(i, 5, _a.set(0, 1, 0), 1, matrix, true);
    this.tone(i, RED, 1);
    this.data.needsUpdate = true;
  }
}
const _a = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();

/** How a lateen sail hangs from its mast. spec: a rig of boats.js (RIGS) */
class Rig {
  constructor(spec, { reach = 0.92, foot = 0 } = {}) {
    this.spec = spec;
    this.reach = reach; // how far up the mast the yard is hoisted
    this.foot = foot; // m the foot of the sail is carried higher than spec says
    for (const name of ['sling', 'head', 'peak', 'tack', 'clew', 'side', 'up', 'way']) this[name] = new THREE.Vector3();
    this.matrix = new THREE.Matrix4(); // of the yard (yardGeometry)
    this.belly = 0;
    this.sag = spec.yard * 0.035 * 2.25 * 0.94 ** 2;
    this.set(0.3, 1);
  }

  /** On the yard, q from its fore end to its peak */
  on(q, out) { const { yard } = this.spec; return out.copy(this.sling).addScaledVector(this.way, (YARD_SLING - q) * yard).addScaledVector(this.up, yardSag(q, yard)); }

  /** swing: how far its after part stands out from amidships (rad, > 0 to starboard); full: how much wind is in it, -1 (taken aback) .. 1 */
  set(swing, full) {
    const { spec, reach, foot } = this, { yard } = spec, c = Math.cos(swing), s = Math.sin(swing), side = clamp1(swing / 0.22), k = yard / 14.6;
    const rake = (spec.head[0] - spec.foot[0]) / (spec.head[1] - spec.foot[1]), mast = (y) => spec.foot[0] + (y - spec.foot[1]) * rake, out = ease(0.35, 1.15, Math.abs(swing));
    const high = lerp(spec.foot[1], spec.head[1], reach), off = (spec.radius + 0.13) * side;
    this.side.set(s, 0, c);
    this.sling.set(mast(high) + s * off, high, c * off);
    this.way.set(0.636 * c, -0.7717, -0.636 * s);
    this.up.crossVectors(this.side, this.way);
    this.on(0.02, this.head);
    this.on(0.96, this.peak);
    // The tack is carried over to the weather bow as the yard comes round square; the clew flies out and up
    const [tx, ty] = spec.tack, [cx, cy] = spec.clew, y = cy + foot, r = mast(y) - cx;
    this.tack.set(lerp(tx, tx - 1.75 * k, out), ty + foot * 0.5 - 0.45 * k * out, lerp(off * 0.4, -side * 0.95 * k, out));
    this.clew.set(mast(y) - r * Math.cos(swing * 0.95), y + 1.0 * k * ease(0.1, 1.3, Math.abs(swing)), r * Math.sin(swing * 0.95) + off);
    this.width = this.tack.distanceTo(this.clew);
    this.belly = side * full * k * lerp(0.95, 1.7, out);
    this.matrix.makeBasis(this.way, this.up, this.side).setPosition(this.sling);
  }
}

/** How far a lateen sail stands out when it is trimmed well for wind from `a` radians off the bow */
const trimFor = (a) => clamp1((a - 0.72) * 0.72, 0.2, 1.2);
/** How well a boat sails with the wind that far off the bow: nothing close to it, best with the wind over the quarter */
const DRIVE = [[0, 0], [0.62, 0], [0.8, 0.16], [0.96, 0.55], [1.2, 0.76], [1.57, 0.92], [2.1, 1], [2.55, 0.96], [3.15, 0.88]];
function driveAt(a) {
  let i = 0;
  while (i < DRIVE.length - 2 && a > DRIVE[i + 1][0]) i++;
  const [p, q] = [DRIVE[i], DRIVE[i + 1]];
  return lerp(p[1], q[1], clamp1((a - p[0]) / (q[0] - p[0]), 0, 1));
}

/** The motion of a boat under sail, by itself: sail, speed and heading. For the boat one steers and those that sail with it */
class Sailing {
  constructor() { Object.assign(this, { swing: 0.4, lee: 1, shake: 0, full: 1, speed: 0, rate: 0, heel: 0, ease: 0, gybing: 0, off: 1.5 }); }

  /** off: where the wind comes from, seen from the bow (rad, > 0 over the starboard side); force: 0 .. 1; sheet: -1 eased .. 1 hauled in */
  update(dt, off, force, sheet = 0) {
    this.off = off;
    const a = Math.abs(off), side = off > 0 ? -1 : 1;
    if (side !== this.lee && a < Math.PI - 0.24) { this.lee = side; this.gybing = 1; } // (the sail goes over only once the wind has plainly gone round)
    this.gybing = Math.max(0, this.gybing - dt / 2.2);
    if (sheet) this.ease = clamp1(this.ease - sheet * dt * 0.35, -0.4, 0.6); else this.ease *= Math.exp(-dt / 6); // (left alone, the crew trims)
    const best = trimFor(a), want = this.lee * clamp1(best + this.ease, 0.2, 1.25), pace = this.gybing > 0 ? 1.15 : 0.4;
    this.swing += clamp1(want - this.swing, -pace * dt, pace * dt) * Math.min(1, Math.abs(want - this.swing) * 4 + 0.05);
    // How the wind meets the cloth: along it and it shakes, from the wrong side and it is taken aback
    const meets = side === this.lee || a > 2 ? (side === this.lee ? a : 2 * Math.PI - a) - Math.abs(this.swing) * Math.sign(this.swing * this.lee || 1) : -0.4;
    const shake = (1 - ease(0.5, 0.79, meets)) * Math.min(1, force * 1.6), k = near(dt, 0.35);
    this.shake += (shake - this.shake) * k;
    this.full += ((ease(0.42, 0.86, meets) * (0.45 + 0.55 * force)) - this.full) * near(dt, 0.5);
    return driveAt(a) * force * (1 - 0.75 * this.shake) * Math.exp(-(((Math.abs(this.swing) - best) / 0.62) ** 2));
  }
}

// --- Ropes and spray ----------------------------------------------------------------------------------------------------------

const SIDES = 5, PIECES = 7, RING = SIDES + 1, ROPE_POINTS = (PIECES + 1) * RING;
/** Ropes whose ends move: one mesh, drawn anew every picture */
class Ropes {
  constructor(count, material) {
    const m = new Masonry({ x: 0, z: 0 }), rope = look(0x94794f, KIND.rope, { extra: 0.2 });
    for (let i = 0; i < count; i++) m.tube(Array.from({ length: PIECES + 1 }, (_, k) => [0, k, i]), 0.02, SIDES, rope, { caps: false });
    this.mesh = new THREE.Mesh(m.geometry(), material);
    Object.assign(this.mesh, { name: 'Ropes', frustumCulled: false, castShadow: true, receiveShadow: true });
    this.position = this.mesh.geometry.attributes.position;
    this.normal = this.mesh.geometry.attributes.normal;
    this.face = this.mesh.geometry.attributes.aFace;
    this.position.setUsage(THREE.DynamicDrawUsage);
    this.normal.setUsage(THREE.DynamicDrawUsage);
    this.known = 0;
    this.next = 0;
  }

  /** From a to b, hanging `sag` metres through, r thick */
  draw(a, b, sag = 0, r = 0.02) {
    const p = this.position.array, n = this.normal.array, first = this.next++ * ROPE_POINTS;
    const wx = b.x - a.x, wy = b.y - a.y, wz = b.z - a.z, l = Math.hypot(wx, wy, wz) || 1, flat = Math.hypot(wx, wz);
    const sx = flat > 0.01 * l ? -wz / flat : 1, sz = flat > 0.01 * l ? wx / flat : 0; // to its side, level
    const ux = -wy * sz / l, uy = (wx * sz - wz * sx) / l, uz = wy * sx / l; // and square to both
    for (let i = 0; i <= PIECES; i++) {
      const t = i / PIECES, x = a.x + wx * t, y = a.y + wy * t - sag * 4 * t * (1 - t), z = a.z + wz * t;
      for (let k = 0; k <= SIDES; k++) {
        const j = first + i * RING + k, c = _turn[k * 2], s = _turn[k * 2 + 1], nx = sx * c + ux * s, ny = uy * s, nz = sz * c + uz * s;
        p[j * 3] = x + nx * r; p[j * 3 + 1] = y + ny * r; p[j * 3 + 2] = z + nz * r;
        n[j * 4] = nx * 127; n[j * 4 + 1] = ny * 127; n[j * 4 + 2] = nz * 127;
        if (this.known < 3) this.face.array[j * 2 + 1] = t * l;
      }
    }
  }

  begin() { this.next = 0; }

  end() {
    this.position.needsUpdate = this.normal.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, this.next * PIECES * SIDES * 6);
    if (this.known < 3) { this.known++; this.face.needsUpdate = true; }
  }
}
const _turn = Float32Array.from({ length: RING * 2 }, (_, i) => (i % 2 ? Math.sin : Math.cos)(-(i >> 1) / SIDES * Math.PI * 2));

/** For what floats in the air and is no surface: engine/fine.js would else take its way of facing for that of what lies behind, and shade it dark */
const airy = (mat) => { if (!PHONE) mat.mrtNode = mrt({ normal: vec4(0), matter: vec4(0) }); return mat; };

/** Water thrown up by the bow: soft drops that fly and fall by themselves once they are thrown. Everything in the boat's metres */
class Spray {
  constructor(count = PHONE ? 60 : 130) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.data = new THREE.InstancedInterleavedBuffer(new Float32Array(count * 8).fill(-1000), 8);
    this.data.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aFrom', new THREE.InterleavedBufferAttribute(this.data, 4, 0));
    geometry.setAttribute('aFlies', new THREE.InterleavedBufferAttribute(this.data, 4, 4));
    geometry.instanceCount = count;
    this.clock = uniform(0);
    this.bright = uniform(1); // (of the day: water thrown up in the dusk does not shine)
    const from = attribute('aFrom', 'vec4'), flies = attribute('aFlies', 'vec4'), mat = airy(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    mat.name = 'Spray'; // (light added to what is behind: ordinary blending left dark squares round the drops where edges are smoothed)
    const age = this.clock.sub(from.w), life = flies.w.mul(0.55).add(0.6), t = clamp(age.div(life), 0, 1);
    const wide = mix(float(0.07), float(0.3), t.sqrt()).mul(flies.w.mul(0.8).add(0.5)).mul(t.lessThan(1).select(1, 0));
    // (turned to whichever camera draws it)
    const faces = modelWorldMatrixInverse.mul(cameraWorldMatrix.mul(vec4(positionGeometry.xy, 0, 0))).xyz;
    mat.positionNode = from.xyz.add(flies.xyz.mul(age)).add(vec3(0, -4.4, 0).mul(age.mul(age))).add(faces.mul(wide));
    const at = varying(positionGeometry.xy, 'vSprayAt'), own = varying(vec2(from.w.mul(7.31).add(flies.x.mul(3)), t), 'vSprayOwn');
    mat.colorNode = skyUniforms.uSunColor.mul(0.3).add(vec3(0.5, 0.52, 0.54)).mul(this.bright);
    mat.opacityNode = Fn(() => {
      // Drops that thin out as they fall, in a little mist; nothing of it reaches the edge of the square
      const round = smoothstep(0.98, 0.3, at.length()).toVar(), grain = tableNoise(at.mul(4.3).add(own.x)).x.mul(0.42).add(tableNoise(at.mul(15).add(own.x.mul(1.7))).y.mul(0.58));
      const low = mix(float(0.3), float(0.62), own.y).add(round.oneMinus().mul(0.3));
      return smoothstep(low, low.add(0.4), grain).mul(0.6).add(own.y.oneMinus().mul(0.26)).mul(round).mul(own.y.oneMinus().sqrt());
    })();
    this.mesh = new THREE.Mesh(geometry, mat);
    Object.assign(this.mesh, { name: 'Spray', frustumCulled: false, renderOrder: 7 });
    this.count = count;
    this.next = 0;
  }

  throw(x, y, z, vx, vy, vz, size) {
    const k = this.next * 8;
    this.data.array.set([x, y, z, this.clock.value, vx, vy, vz, size], k);
    this.next = (this.next + 1) % this.count;
    this.data.needsUpdate = true;
  }

  update(dt) {
    this.clock.value += dt;
  }
}

/** The thin sheet of water that curls away on both sides of the stem where it dips: whole at the hull, torn into drops at its edge. In the boat's metres */
class Curl {
  constructor(beams) {
    const across = PHONE ? 12 : 26, up = PHONE ? 5 : 9, position = [], index = [];
    for (const e of [1, -1]) {
      const first = position.length / 3;
      for (let j = 0; j <= up; j++) for (let i = 0; i <= across; i++) position.push(i / across, j / up, e);
      for (let j = 0; j < up; j++) for (let i = 0; i < across; i++) { const a = first + j * (across + 1) + i, c = a + across + 1; index.push(a, a + 1, c, a + 1, c + 1, c); }
    }
    const geometry = new THREE.BufferGeometry(), force = (this.force = uniform(0)), low = (this.low = uniform(0)), speed = (this.speed = uniform(0)), clock = (this.clock = uniform(0));
    this.bright = uniform(1);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setIndex(index);
    const mat = airy(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })), g = positionGeometry, at = varying(g, 'vCurlAt'), rise = varyingProperty('float', 'vCurlRise');
    mat.name = 'Curl';
    // Every line from the hull to the edge is the way of the water that left there one after the other: v tells how long ago
    mat.positionNode = Fn(() => {
      const n = tableNoise(vec2(g.x.mul(1.3).sub(clock.mul(0.5)).add(g.y.mul(0.2)), g.z.mul(3).add(clock.mul(0.23)))), s = force.mul(g.x.oneMinus().pow(0.6)).mul(n.x.mul(0.9).add(0.55)).toVar(), t = g.y.mul(0.5).mul(s.mul(0.35).add(0.65)).toVar();
      const ripple = n.y.sub(0.5).mul(0.22).mul(g.y);
      rise.assign(float(0.03).add(s.mul(2.7).add(0.35).mul(t)).sub(t.mul(t).mul(4.9)).add(ripple.mul(s)));
      return vec3(float(5.62).sub(g.x.mul(2.3)).sub(speed.mul(0.42).mul(t)), low.add(rise), g.z.mul(mix(float(beams[0]), float(beams[1]), g.x).mul(0.93).add(s.mul(1.9).add(0.7).mul(t)).add(ripple)));
    })();
    // (white in threads that run with the water, clear between them)
    const run = vec2(at.x.mul(5).add(at.z.mul(3)), at.y.mul(1.1).sub(clock.mul(1.9))), threads = smoothstep(0.3, 0.78, tableNoise(run.mul(vec2(7.4, 1.3)).add(9)).x).toVar();
    mat.colorNode = skyUniforms.uSunColor.mul(0.26).add(vec3(0.48, 0.52, 0.54)).mul(threads.mul(0.75).add(0.7)).mul(this.bright);
    mat.opacityNode = Fn(() => {
      const veins = tableNoise(run.mul(vec2(1.7, 0.6))).x, drops = tableNoise(run.mul(vec2(5.3, 4.1))).y, n = veins.mul(0.5).add(drops.mul(0.5)).toVar();
      const torn = at.y.mul(0.42).add(at.x.mul(0.12)).add(0.08), film = smoothstep(torn, torn.add(0.2), n);
      // (it is lost in the foam before it touches the water: where the two would cut each other one saw strips of paper)
      return film.mul(threads.mul(0.45).add(0.4)).mul(smoothstep(1, 0.55, at.y)).mul(smoothstep(1, 0.7, at.x)).mul(smoothstep(0.02, 0.22, rise)).mul(smoothstep(0.03, 0.35, force)).mul(0.85);
    })();
    this.mesh = new THREE.Mesh(geometry, mat);
    Object.assign(this.mesh, { name: 'Curl', frustumCulled: false, renderOrder: 7 });
    this.mesh.userData.force = force;
  }
}

// --- The boat -----------------------------------------------------------------------------------------------------------------

/**
 * sail: 'set' | 'hoisted' | 'lowered'; crew: a cast for people.js in the boat's metres (facing PI / 2 looks to the bow)
 *
 * With the sails set there is besides: steer(), `sailing` (Sailing: how the sail stands, whether it shakes ...), `walker` (null, or whom
 * people.js shows as the visitor, in the boat's metres), `trail` (for sea.wakes) and `sheet`: where the crew has hold of the main
 * sheet, and where it comes from (the block on the lee rail)
 */
function createVessel({ type = 'sambuk', sail = 'set', crew = [], anchored = false } = {}) {
  const frame = new THREE.Group(), material = periodMaterial({ moving: true }), live = sail === 'set' && type === 'sambuk';
  frame.name = 'Vessel';
  const part = (geometry, name) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    frame.add(mesh);
    return mesh;
  };
  const hull = part(boatGeometry(type, live ? 'live' : sail, 0, anchored, true).near, type);
  const deckAt = (x, z) => deckHeight(type, x, z);
  const people = crew.length ? createPeople(crew, { heightAt: deckAt, material, frame }) : null;
  if (people) frame.add(people.group);
  const { length, beam } = BOATS[type];
  const vessel = {
    frame, hull, people, deckAt, length, beam, profile: hullProfile(type), walker: null,
    x: 0, z: 0, turn: 0, heave: 0, pitch: 0, roll: 0, // turn: the bearing of the bow, 0 = +x, PI / 2 = +z; roll > 0: over to starboard
    speed: 0, run: 0, // m/s, and metres sailed
    /** Lets the sea lift, pitch and roll it; heel: rad the wind presses it over */
    ride(dt, sea, heel = 0) {
      const c = Math.cos(this.turn), s = Math.sin(this.turn), at = (along, across) => sea.heightAt(this.x + c * along - s * across, this.z + s * along + c * across, 7);
      const fore = (at(5, 0) + at(2.5, 0)) / 2, aft = (at(-5, 0) + at(-2.5, 0)) / 2, right = at(0, 2), left = at(0, -2), k = 1 - Math.exp(-dt / 0.35);
      this.heave += ((fore + aft + right + left) / 4 - this.heave) * k;
      this.pitch += (Math.atan2(fore - aft, 7.5) * 0.8 - this.pitch) * k;
      this.roll += (heel - Math.atan2(right - left, 4) * 0.6 - this.roll) * k;
    },
    update(dt, elapsed, camera, sea) {
      frame.position.set(this.x, this.heave, this.z);
      frame.rotation.set(this.roll, -this.turn, this.pitch, 'YZX');
      frame.updateMatrixWorld(true);
      rigging?.(dt, camera);
      sea?.setHull(this);
      people?.update(dt, elapsed, camera, this.walker);
    }
  };
  const rigging = live ? setSail(vessel, part, material) : null;
  return vessel;
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const SMALL = 5.6; // m, the yard of the mizzen: its sail is carried over the heads of those on the poop
/** Everything on a sambuk that moves under sail. Returns what brings it up to date before a picture */
function setSail(vessel, part, material) {
  const { frame } = vessel, [mainSpec, mizzenSpec] = RIGS.sambuk;
  const main = new Rig(mainSpec), mizzen = new Rig({ ...mizzenSpec, yard: SMALL, tack: [-2.6, 3.5], clew: [-5.9, 3.9] }, { reach: 0.94 });
  const yards = [part(yardGeometry(mainSpec.yard, true), 'Yard'), part(yardGeometry(SMALL, true), 'Yard')];
  for (const y of yards) y.matrixAutoUpdate = false;
  const wheel = part(wheelGeometry(), 'Wheel'), rudder = part(rudderGeometry(), 'Rudder');
  wheel.position.set(...HELM);
  rudder.matrixAutoUpdate = false;
  const foot = V(RUDDER[0][0], RUDDER[0][1], 0), post = V(RUDDER[3][0] - RUDDER[0][0], RUDDER[3][1] - RUDDER[0][1], 0).normalize();
  const cloth = new Sails(3, 66, 24), ropes = new Ropes(24, material), spray = new Spray(), curl = new Curl([railAt('sambuk', 5.3)[2], railAt('sambuk', 3.6)[2]]), sailing = new Sailing(), trail = new Trail(vessel);
  frame.add(cloth.mesh, ropes.mesh, spray.mesh, curl.mesh);

  // Where the ropes are made fast
  const topOf = ({ head, foot: f }) => { const l = Math.hypot(head[0] - f[0], head[1] - f[1]); return V(head[0] - (head[0] - f[0]) / l * 0.4, head[1] - (head[1] - f[1]) / l * 0.4, 0); };
  const top = topOf(mainSpec), small = topOf(mizzenSpec);
  const rail = (x, e, up = 0.05) => { const [, y, z] = railAt('sambuk', x); return V(x, y + up, e * z); };
  const shrouds = [[top, 1.6, V(1.5, 0.9, 0.16)], [top, 0.5, V(1.42, 0.7, 0.2)], [top, -0.6, V(1.34, 0.5, 0.17)], [small, -4.5, V(-4.45, 1.55, 0.13)], [small, -5.3, V(-4.5, 1.45, 0.1)]]
    .flatMap(([head, x, mast], i) => [1, -1].map((e) => ({ head: head.clone().add(V(0, -0.1 * (i % 3), 0.07 * e)), foot: rail(x, e), mast: mast.clone().setZ(mast.z * e), e })));
  const quarter = [rail(-3.72, -1, 0.12), rail(-3.72, 1, 0.12)], stern = [rail(-6.95, -1, 0.42), rail(-6.95, 1, 0.42)], aft = [rail(-6.6, -1, 0.42), rail(-6.6, 1, 0.42)], bits = [rail(4.6, -1), rail(4.6, 1)];
  const stem = V(7.35, 2.3, 0), belay = V(-3.95, 1.45, 0), hold = V(-3.0, 1.6, 0), from = quarter[1].clone(), hung = V(), peak = V(), slack = V();
  const flagAt = V(), flagWay = V(1, 0, 0), blown = V();
  let lee = 1, wind = null, flagTurn = 0, dip = 0;

  Object.assign(vessel, {
    sailing, trail, helm: 0, sheet: { hold, from },
    /**
     * One step of sailing. helm: -1 hard to port .. 1 to starboard; sheet: -1 eased .. 1 hauled in (0: the crew trims it); wind:
     * { from: the bearing it comes from (rad, as `turn`), speed: 0 .. 1 a good breeze }; depth: of the water (m), if it may be shallow
     */
    steer(dt, { helm = 0, sheet = 0, wind: w, sea, depth = 9 }) {
      wind = w;
      vessel.helm += clamp1(helm - vessel.helm, -dt * 1.5, dt * 1.5);
      const off = wrap(w.from - vessel.turn), a = Math.abs(off), drive = sailing.update(dt, off, w.speed, sheet), aground = ease(1.35, 0.95, depth);
      const pace = 5.3 * drive * (1 - 0.8 * aground);
      vessel.speed += (pace - vessel.speed) * near(dt, aground > 0.3 ? 0.9 : pace > vessel.speed ? 4 : 5.5);
      // With the bow in the wind she falls off by herself; but whoever wants to go round through it can, the crew helps with an oar
      const stuck = ease(0.95, 0.6, a) * ease(1.6, 0.5, vessel.speed), through = vessel.helm * Math.sign(off) > 0.4;
      const rate = vessel.helm * (Math.max(0.05 + 0.031 * vessel.speed, stuck * 0.15)) - (through ? 0 : stuck * Math.sign(off) * 0.16);
      sailing.rate += (rate - sailing.rate) * near(dt, 0.7);
      vessel.turn = wrap(vessel.turn + sailing.rate * dt);
      const c = Math.cos(vessel.turn), s = Math.sin(vessel.turn), go = vessel.speed * dt, leeway = 0.1 * w.speed * Math.sin(a) * sailing.lee * dt;
      vessel.x += c * go - s * leeway;
      vessel.z += s * go + c * leeway;
      vessel.run += go;
      const press = w.speed * w.speed * (0.03 + 0.15 * Math.sin(Math.min(a, 2.6)) ** 1.5) * (1 - 0.65 * sailing.shake), t = sea.time;
      sailing.heel += (sailing.lee * press - sailing.rate * vessel.speed * 0.07 - sailing.heel) * near(dt, 1.1);
      // (she is never quite still: the chop of the harbour, and the pull of the sail)
      const chop = 0.35 + 0.65 * w.speed;
      vessel.ride(dt, sea, sailing.heel + chop * (0.012 * Math.sin(t * 1.23) + 0.007 * Math.sin(t * 0.71 + 1)));
      vessel.pitch += chop * 0.006 * Math.cos(t * 1.61) * dt * 3;
      trail.at(vessel.x, vessel.z, vessel.turn, vessel.speed);
      splash(dt, sea, c, s);
    }
  });

  const beamAt = [railAt('sambuk', 5.3)[2], railAt('sambuk', 3.8)[2]]; // (the drops start outside the rail, or they would fly through the hull)
  /** The bow throws up water as it goes along, and much more where it comes down on a swell */
  function splash(dt, sea, c, s) {
    const at = 5.6, under = sea.heightAt(vessel.x + c * at, vessel.z + s * at) - (vessel.heave + Math.sin(vessel.pitch) * at), falls = (under - dip) / Math.max(dt, 1e-3);
    dip = under;
    const v = vessel.speed, hit = Math.max(0, falls - 0.3) * (v > 1 ? 1 : 0), much = Math.min(PHONE ? 46 : 80, (PHONE ? 7 : 14) * Math.max(0, v - 1.6) + hit * 90), all = much * dt;
    const force = Math.min(1.25, 0.1 * Math.max(0, v - 1.4) + hit * 1.5);
    curl.force.value = Math.max(force, curl.force.value * Math.exp(-dt / 0.5));
    curl.low.value += (Math.min(0.5, under * 0.7) - curl.low.value) * near(dt, 0.15);
    curl.speed.value = v;
    for (let n = Math.floor(all + Math.random()) + Math.floor(Math.random() * Math.min(1, all) + 0.5) * Math.floor(hit * 5); n-- > 0;) {
      const e = Math.random() < 0.5 ? 1 : -1, r = Math.random(), k = 0.5 + Math.min(1.5, hit * 1.9); // (a low curl all the time, a burst where she comes down)
      spray.throw(5.3 - r * 1.5, under * 0.6 + 0.12, e * (beamAt[0] + (beamAt[1] - beamAt[0]) * r + 0.1), -v * 0.5 + Math.random() * 1.1, (1.2 + Math.random() * 1.7) * k, e * (0.9 + Math.random() * 1.7) * k, Math.random() * Math.min(1, 0.12 + hit));
    }
  }

  return (dt, camera) => {
    wind ||= { from: vessel.turn + 2, speed: 0.7 };
    const { swing, shake, full } = sailing, breeze = wind.speed;
    const tremble = shake * 0.03 * Math.sin(performance.now() / 90);
    main.set(swing + tremble, full);
    mizzen.set(swing * 0.93 + 0.03 * sailing.lee, full * 0.92);
    lee += (sailing.lee - lee) * near(dt, 0.9);
    cloth.sail(0, main, { shake, fresh: breeze, seed: 3 });
    cloth.sail(1, mizzen, { shake: shake * 0.6, fresh: breeze, seed: 12 });
    // The flag streams with the wind one feels aboard: the true one, less the boat's own way
    blown.set(-Math.cos(wind.from) * breeze * 6.5 - Math.cos(vessel.turn) * vessel.speed, 0, -Math.sin(wind.from) * breeze * 6.5 - Math.sin(vessel.turn) * vessel.speed);
    const force = blown.length();
    flagTurn += wrap(Math.atan2(blown.z, blown.x) - vessel.turn - flagTurn) * near(dt, 0.5);
    flagWay.set(Math.cos(flagTurn), 0, Math.sin(flagTurn));
    mizzen.on(0.985, flagAt); // (at the peak of the after yard, over the helmsman)
    cloth.flag(2, flagAt, flagWay, 1.35, 0.8, { limp: 0.12 + 0.75 * ease(3.4, 0.4, force), seed: 5 });
    yards[0].matrix.copy(main.matrix);
    yards[1].matrix.copy(mizzen.matrix);
    wheel.rotation.x = vessel.helm * 2.6;
    rudder.matrix.makeTranslation(foot.x, foot.y, 0).multiply(_m.makeRotationAxis(post, vessel.helm * 0.55)).multiply(_m.makeTranslation(-foot.x, -foot.y, 0));

    // Shrouds stand on the weather side; those to leeward are let go and brought in to the mast, out of the way of the sail
    ropes.begin();
    for (const { head, foot: low, mast, e } of shrouds) {
      const slackened = ease(-0.35, 0.75, lee * e);
      ropes.draw(head, slack.lerpVectors(low, mast, slackened), 0.02 + 0.35 * Math.sin(slackened * Math.PI) + 0.1 * slackened, 0.021);
    }
    for (const [rig, head] of [[main, top], [mizzen, small]]) ropes.draw(head, hung.copy(rig.sling).addScaledVector(rig.up, 0.1), 0, 0.026);
    // Tacks and sheets, and the ropes from the peak that keep the yard from flying up
    const q = lee > 0 ? 1 : 0, taut = 0.02 + shake * 0.35;
    from.lerpVectors(quarter[0], quarter[1], (clamp1(lee * 1.6) + 1) / 2);
    from.y += 0.5 * (1 - Math.abs(clamp1(lee * 1.6)));
    hold.set(-3.02, 1.62, lee * 0.55);
    ropes.draw(main.tack, Math.abs(main.tack.z) > 0.55 ? bits[1 - q] : stem, 0.01, 0.024);
    ropes.draw(main.clew, from, taut, 0.021);
    ropes.draw(slack.copy(main.clew).setY(main.clew.y - 0.05), hung.copy(from).setX(from.x + 0.12), taut * 1.15, 0.021);
    ropes.draw(from, hold, 0.02, 0.021);
    ropes.draw(hold, hung.set(-2.98, 1.5, lee * -0.45), 0.03, 0.021);
    ropes.draw(hung, slack.set(-2.75, 0.8, -0.62), 0.12, 0.021);
    main.on(0.975, peak);
    for (const e of [1, -1]) ropes.draw(peak, stern[(e + 1) / 2], e === (lee > 0 ? 1 : -1) ? 0.9 : 0.12, 0.016);
    ropes.draw(mizzen.tack, belay, 0.02, 0.017);
    ropes.draw(mizzen.clew, aft[q], taut * 0.4, 0.017);
    // The tail of the halyard, which the man there keeps hold of
    ropes.draw(hung.set(-1.86, 1.75, 0.02), slack.set(-2.12, 1.02, 0.03), 0, 0.017);
    ropes.end();
    if (camera) { spray.update(dt); curl.clock.value = spray.clock.value; curl.bright.value = spray.bright.value; }
  };
}

export { COTTON, RED, Rig, Sailing, Sails, Spray, createVessel, driveAt, trimFor };
