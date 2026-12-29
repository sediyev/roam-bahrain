import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cameraViewMatrix, cos, cross, dot, exp, float, fract, length, max, mix, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, step, texture,
  uniform, uv, varying, vec2, vec3
} from 'three/tsl';
import { Growth, flatless, relief, tone } from './bank.js';
import { RUDDER, hullOf } from './boats.js';
import { tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { netTexture, steady, water } from './engine/underwater.js';
import { PHONE } from './stage.js';

// What belongs to the boat's side in the chapter of the spring: its planks as a diver sees them from below, the last jar on its deck, the
// hair and the peg on a diver's nose, what lies in the dark of its half deck, and the water that a sea cow's tail throws up and leaves behind.

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), TAU = Math.PI * 2, many = (desk, phone) => (PHONE ? phone : desk), lerp = (a, b, t) => a + (b - a) * t;

/** Round where a sheet closes: one normal for all points at one place */
function rounded(g) {
  const n = g.attributes.normal, p = g.attributes.position, seen = new Map();
  for (let i = 0; i < p.count; i++) { const key = `${Math.round(p.getX(i) * 4000)},${Math.round(p.getY(i) * 4000)},${Math.round(p.getZ(i) * 4000)}`, s = seen.get(key) || [0, 0, 0, []]; s[0] += n.getX(i); s[1] += n.getY(i); s[2] += n.getZ(i); s[3].push(i); seen.set(key, s); }
  for (const [x, y, z, list] of seen.values()) { const l = Math.hypot(x, y, z) || 1; for (const i of list) n.setXYZ(i, x / l, y / l, z / l); }
  return g;
}

// --- The hull from below ---------------------------------------------------------------------------------------------------------------

/**
 * Planks, keel and rudder under water, a finger's breadth outside the boat's own hull. (Boats of the Gulf were smeared below the water line
 * with lime and fat against the worm; in the third month at sea much of it has come off, and weed hangs from the seams.)
 */
function createKeel(type = 'sambuk') {
  const hull = hullOf(type), g = new Growth(), long = many(72, 40), high = many(14, 8), rand = mulberry32(19), plank = tone(0xffffff), bar = tone(0xb09a80);
  const skin = (t, s, side, out = 0.022) => { const p = hull.at(t, s, side), n = hull.normal(t, s, side); return [p[0] + n[0] * out, p[1] + n[1] * out, p[2] + n[2] * out]; };
  for (const side of [1, -1]) g.sheet(high, long, (u, v) => { const t = side > 0 ? u : 1 - u; return skin(t, v * Math.max(0.05, hull.level(t, 0.16)), side); }, { tint: plank });
  // The keel under them, up into the stem, and the blade of the rudder
  const line = [...Array.from({ length: 13 }, (_, i) => { const t = i / 12, p = hull.at(t, 0); return [p[0], p[1] - 0.05]; }), ...Array.from({ length: 6 }, (_, i) => { const s = (i + 1) / 6 * hull.level(1, 0.3), p = hull.at(1, s); return [p[0] + 0.05, p[1] - 0.02]; })];
  const ring = [[-0.075, 0.1], [-0.07, -0.09], [0.07, -0.09], [0.075, 0.1], [-0.075, 0.1]];
  g.sheet(line.length - 1, 4, (u, v) => { const i = Math.round(v * (line.length - 1)), a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), [w, h] = ring[4 - Math.round(u * 4)]; return [line[i][0] - (b[1] - a[1]) / l * h, line[i][1] + (b[0] - a[0]) / l * h, w]; }, { tint: bar });
  const f = (q) => { const [a, b] = q < 0.5 ? [RUDDER[0], RUDDER[1]] : [RUDDER[1], RUDDER[2]], k = q < 0.5 ? q * 2 : q * 2 - 1; return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)]; };
  for (const side of [1, -1]) g.sheet(6, 4, (u, v) => { const [x, y] = f(v * 0.72), back = side > 0 ? 1 - u : u; return [x - 0.12 - back * 0.74 * (1 - 0.25 * Math.abs(v - 0.3)), y - 0.13 * back * (1 - v), side * (0.062 - 0.03 * back)]; }, { tint: bar });
  // Weed that hangs from the seams and the keel
  for (let i = 0; i < many(420, 130); i++) {
    const t = 0.04 + 0.92 * rand(), side = rand() < 0.5 ? 1 : -1, s = rand() ** 1.6 * hull.level(t, 0.02) * 0.98, at = skin(t, s, side, 0.02), l = 0.05 + 0.17 * rand() ** 2, w = 0.004 + 0.007 * rand(), a = rand() * TAU, turn = [Math.cos(a) * w, Math.sin(a) * w], green = tone([0x6c7a34, 0x55602c, 0x7c6a3c][Math.floor(rand() * 3)]);
    g.sheet(3, 1, (u, v) => { const k = (u - 0.5) * 2 * (1 - v * v * 0.85); return [at[0] + turn[0] * k + 0.02 * Math.sin(v * 4 + a), at[1] - l * v, at[2] + turn[1] * k]; }, { tint: green, sway: (p) => 0.02 + Math.max(0, at[1] - p[1]) });
  }
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.9, side: THREE.DoubleSide }), tint = attribute('aTint', 'vec4');
  mat.name = 'Keel';
  mat.positionNode = Fn(() => { const p = positionGeometry.toVar(), k = tint.w, t = water.clock; return p.add(vec3(sin(t.mul(1.1).add(p.x.mul(2.1))).mul(k).mul(0.4), 0, sin(t.mul(0.9).add(p.x.mul(1.3)).add(p.z)).mul(k).mul(0.35))); })();
  const G = varying(positionGeometry), hair = varying(tint.w), paint = varying(tint.xyz);
  const wood = Fn(() => {
    // u along the boat, v round the hull; a plank is a hand and a half wide
    const p = G, v = abs(p.z).add(p.y).add(1).toVar(), row = v.mul(5.2).toVar(), n = fract(row).toVar(), own = row.sub(n).toVar();
    const seam = smoothstep(0.07, 0.015, abs(n.sub(0.5)).oneMinus().sub(0.5)).toVar(), butt = smoothstep(0.012, 0.004, abs(fract(p.x.mul(0.31).add(own.mul(0.37))).sub(0.5))), grain = tableNoise(vec2(p.x.mul(1.3), row.mul(5))).toVar();
    const big = tableNoise(vec2(p.x.mul(0.55), v.mul(0.8).add(p.z.sign().mul(3)))).toVar(), small = tableNoise(vec2(p.x.mul(4.1), v.mul(5.3))).toVar(), dots = tableNoise(vec2(p.x.mul(23), v.mul(23).add(p.z.sign()))).toVar();
    const c = mix(vec3(0.03, 0.021, 0.014), vec3(0.075, 0.052, 0.033), grain.x).mul(fract(own.mul(0.618)).mul(0.5).add(0.72)).toVar();
    c.assign(mix(c, vec3(0.2, 0.19, 0.155), smoothstep(0.5, 0.62, big.x.mul(0.6).add(small.y.mul(0.4))).mul(0.55)));
    c.assign(mix(c, vec3(0.045, 0.062, 0.02), smoothstep(0.46, 0.66, big.y.mul(0.55).add(small.x.mul(0.45))).mul(0.8)));
    c.assign(mix(c, vec3(0.2, 0.185, 0.15), smoothstep(0.7, 0.8, dots.x).mul(smoothstep(0.45, 0.6, big.z)).mul(0.6)));
    c.mulAssign(max(seam, butt).mul(0.75).oneMinus());
    return mix(c.mul(paint), paint.mul(0.5), smoothstep(0.0, 0.01, hair));
  })();
  mat.colorNode = Fn(() => { steady.assign(0.5); return wood; })();
  // (the pale sand throws light up against it, by which one sees its planks)
  // (the farther away, the more the water takes from the difference between plank and growth: so much more of it is put in)
  const off = smoothstep(0.8, 5, length(positionWorld.sub(cameraPosition)));
  mat.emissiveNode = mix(wood.mul(vec3(1.3, 2.0, 1.8)), wood.mul(vec3(5.2, 7.4, 6.6)).sub(vec3(0.1, 0.17, 0.15)).max(0), off);
  const mesh = new THREE.Mesh(rounded(g.geometry()), mat);
  mesh.name = 'Keel';
  // Round the hull the skin of the water climbs and breaks: from below a band of silver, torn at its outer edge
  const line2 = [], lie = [], index = [], n2 = many(110, 60);
  for (const side of [1, -1]) for (let i = 0; i <= n2; i++) {
    const t = i / n2, s = Math.max(0.05, hull.level(t, 0.0)), p = hull.at(t, s, side), q = hull.normal(t, s, side), l = Math.hypot(q[0], q[2]) || 1, first = line2.length / 3;
    for (let j = 0; j < 4; j++) { const o = 0.01 + 0.42 * (j / 3) ** 1.3; line2.push(p[0] + q[0] / l * o, -0.05, p[2] + q[2] / l * o); lie.push(i / n2 * 11, j / 3); }
    if (i < n2) for (let j = 0; j < 3; j++) index.push(first + j, first + j + 1, first + j + 4, first + j + 1, first + j + 5, first + j + 4);
  }
  const b = new THREE.BufferGeometry();
  b.setAttribute('position', new THREE.Float32BufferAttribute(line2, 3));
  b.setAttribute('normal', new THREE.Float32BufferAttribute(line2.map((_, i) => (i % 3 === 1 ? -1 : 0)), 3));
  b.setAttribute('aLie', new THREE.Float32BufferAttribute(lie, 2));
  b.setIndex(index);
  const skin2 = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }), on = attribute('aLie', 'vec2'), T = water.clock;
  skin2.name = 'WaterLine';
  skin2.positionNode = positionGeometry.add(vec3(0, sin(on.x.mul(5).add(T.mul(1.7))).mul(0.018).add(sin(on.x.mul(11).sub(T.mul(2.3))).mul(0.01)), 0));
  const rough = tableNoise(vec2(on.x.mul(1.3).add(T.mul(0.21)), on.y.mul(0.8).sub(T.mul(0.35)))).toVar(), lace = texture(netTexture(), vec2(on.x.mul(0.5), on.y.mul(0.19).sub(T.mul(0.05)))).r;
  skin2.colorNode = mix(vec3(0.32, 0.72, 0.74), vec3(1.35, 1.5, 1.42), smoothstep(0.2, 0.62, lace.add(rough.y.mul(0.35)).sub(on.y.mul(0.2))));
  skin2.opacityNode = smoothstep(0.25, 0.7, rough.x.mul(0.8).add(float(1).sub(on.y).mul(0.75))).mul(smoothstep(1.0, 0.55, on.y)).mul(0.85);
  flatless(skin2);
  const edge = new THREE.Mesh(b, skin2);
  edge.name = 'WaterLine';
  edge.renderOrder = 4;
  mesh.add(edge);
  return mesh;
}

// --- The last jar ----------------------------------------------------------------------------------------------------------------------

/** Turned on the wheel, its wall as thick as a finger, on a low stand of poles; h high, its foot at the origin, `up` over it */
function createJar(h, up) {
  const g = new Growth(), n = many(64, 32), clay = tone(0xb08a62), pole = tone(0x7c6143), cord = tone(0xa88a5a);
  const line = [[0.02, 0], [0.09, 0.002], [0.115, 0.018], [0.17, 0.075], [0.245, 0.18], [0.3, 0.29], [0.333, 0.41], [0.342, 0.52], [0.325, 0.63], [0.283, 0.73], [0.225, 0.81], [0.178, 0.86], [0.158, 0.9], [0.158, 0.935], [0.176, 0.968], [0.194, 0.985], [0.199, 0.995], [0.193, 1.003], [0.18, 1.0], [0.152, 0.965], [0.138, 0.92], [0.142, 0.87], [0.19, 0.81], [0.25, 0.72], [0.3, 0.6], [0.31, 0.45], [0.27, 0.27], [0.17, 0.1], [0.08, 0.035], [0.002, 0.03]];
  const curve = new THREE.CatmullRomCurve3(line.map(([r, y]) => V(r, y, 0)), false, 'centripetal'), P = curve.getSpacedPoints(many(84, 44));
  g.sheet(P.length - 1, n, (u, v) => {
    const a = -u * TAU, p = P[Math.round(v * (P.length - 1))], hand = 1 + 0.012 * Math.sin(a * 2 + 1) + 0.006 * Math.sin(a * 3 + p.y * 9) + 0.0035 * Math.sin(p.y * 150);
    return [Math.cos(a) * p.x * h * hand, up + p.y * h + 0.006 * Math.sin(a + 0.5) * p.y, Math.sin(a) * p.x * h * hand];
  }, { tint: (u, v) => clay.map((c) => c * (v < 0.55 ? 1 : lerp(0.85, 0.5, (v - 0.55) / 0.45))), sort: 1 });
  // (its stand: four poles, two hoops of rope that hold them)
  const wide = 0.262 * h;
  for (let i = 0; i < 4; i++) { const a = i * TAU / 4 + 0.6; g.stalk(Array.from({ length: 7 }, (_, k) => { const t = k / 6, r = lerp(wide + 0.055, wide + 0.028, t); return [Math.cos(a) * r + 0.004 * Math.sin(t * 5 + i), t * (up + 0.3 * h), Math.sin(a) * r]; }), () => 0.021, many(12, 8), { tint: pole }); }
  for (const [y, r] of [[up + 0.05 * h, wide + 0.02], [up + 0.21 * h, wide + 0.012], [0.09, wide + 0.032]]) g.sheet(many(48, 24), 7, (u, v) => { const a = v * TAU, b = u * TAU; return [Math.cos(a) * (r + 0.011 * Math.cos(b)), y + 0.011 * Math.sin(b), Math.sin(a) * (r + 0.011 * Math.cos(b))]; }, { tint: cord });
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.82, side: THREE.DoubleSide }), sort = varying(attribute('aSort', 'float')), tint = attribute('aTint', 'vec4'), G = varying(positionGeometry);
  mat.name = 'LastJar';
  const round = vec2(G.x.add(G.z.mul(0.7)), G.y).toVar(), big = tableNoise(round.mul(1.9)).toVar(), small = tableNoise(round.mul(vec2(9, 23))).toVar(), fine = tableNoise(round.mul(vec2(60, 71))).toVar(), high = G.y.sub(up).div(h).toVar();
  // Damp shows through from the belly down; where it dries, salt has drawn a pale line
  const damp = smoothstep(0.52, 0.36, high.add(big.x.sub(0.5).mul(0.3))).toVar(), salt = smoothstep(0.05, 0.0, abs(high.add(big.x.sub(0.5).mul(0.3)).sub(0.54))).mul(small.x).toVar();
  const c = tint.xyz.mul(big.y.mul(0.35).add(small.y.mul(0.3)).add(fine.x.mul(0.25)).add(0.55)).toVar();
  mat.colorNode = mix(c.mul(fine.y.mul(0.4).add(0.8)), mix(mix(c, c.mul(vec3(0.62, 0.55, 0.48)), damp), vec3(0.62, 0.57, 0.47), salt.mul(0.35)), sort);
  mat.roughnessNode = mix(float(0.86), 0.6, damp.mul(sort));
  mat.normalNode = relief(small.z.mul(0.0011).add(fine.x.mul(0.0005)).add(sin(G.y.mul(330).add(big.z.mul(4))).mul(0.0002)), 0.5);
  const mesh = new THREE.Mesh(rounded(g.geometry()), mat);
  mesh.name = 'LastJar';
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** The peg of horn that closes a diver's nose, in the space of his head's joint */
function createPeg(material) {
  const g = new Growth(), horn = tone(0x5a4632);
  for (const s of [1, -1]) g.stalk(Array.from({ length: 6 }, (_, i) => { const t = i / 5; return [s * (0.0125 * Math.sin(Math.min(1, t * 1.25) * 1.9) + 0.001), 0.0725 + 0.004 * t, 0.142 - 0.034 * t]; }), (v) => 0.0042 - 0.0012 * v, 7, { tint: horn });
  const mesh = new THREE.Mesh(g.geometry(), material);
  mesh.name = 'NosePeg';
  return mesh;
}

// --- The water a tail throws -----------------------------------------------------------------------------------------------------------

/**
 * Drops and strings of water, light behind them, and the rings they leave: throwOff(at, v, size, seconds, how long drawn out), ring(i, at, age,
 * size, slope along x and z). update(dt, how high the sea is at x, z)
 */
function createSplash() {
  const count = many(420, 170), plane = new THREE.PlaneGeometry(1, 1), g = new THREE.InstancedBufferGeometry(), data = new Float32Array(count * 8), woven = new THREE.InstancedInterleavedBuffer(data, 8), way = new Float32Array(count * 5); // way: v, age, life
  for (const key of ['position', 'normal', 'uv']) g.setAttribute(key, plane.attributes[key]);
  g.setIndex(plane.index);
  woven.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aAt', new THREE.InterleavedBufferAttribute(woven, 4, 0));
  g.setAttribute('aGo', new THREE.InterleavedBufferAttribute(woven, 4, 4));
  g.instanceCount = count;
  const at = attribute('aAt', 'vec4'), go = attribute('aGo', 'vec4'), sun = uniform(V(0, 1, 0)), mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  mat.name = 'Thrown';
  mat.positionNode = Fn(() => {
    const eye = cameraPosition.sub(at.xyz).toVar(), l = max(length(go.xyz), 0.05).toVar(), along = go.xyz.div(l).toVar(), side = normalize(cross(along, eye).add(vec3(1e-5, 0, 0)));
    return at.xyz.add(side.mul(positionGeometry.x.mul(at.w))).add(along.mul(positionGeometry.y.mul(at.w.add(l.mul(go.w)))));
  })();
  const q = uv().sub(0.5).mul(2), r = length(vec2(q.x, max(abs(q.y).sub(0.55), 0).div(0.45))), to = varying(normalize(at.xyz.sub(cameraPosition))), lit = pow(max(dot(to, sun), 0), 5).toVar();
  // (a drop shows the bright sky upside down: light below, dark above, and against the sun it burns)
  mat.colorNode = mix(vec3(0.3, 0.36, 0.38), vec3(0.95, 0.9, 0.8), smoothstep(0.5, -0.6, q.y)).add(vec3(3.4, 2.5, 1.4).mul(lit).mul(smoothstep(0.9, 0.1, r)));
  mat.opacityNode = smoothstep(1.0, 0.6, r).mul(lit.mul(0.5).add(0.45));
  flatless(mat);
  const drops = new THREE.Mesh(g, mat);
  drops.name = 'Thrown';
  drops.frustumCulled = false;
  drops.renderOrder = 8;
  // The rings: a round net of points that rises and falls with them
  const rows = many(56, 30), sides = many(72, 40), position = [0, 0, 0], index = [], d = new THREE.InstancedBufferGeometry(), rings = new THREE.InstancedInterleavedBuffer(new Float32Array(16), 8);
  for (let i = 1; i <= rows; i++) for (let j = 0; j < sides; j++) { const a = j / sides * TAU, s = (i / rows) ** 1.25; position.push(Math.cos(a) * s, 0, Math.sin(a) * s); }
  for (let j = 0; j < sides; j++) { index.push(0, 1 + (j + 1) % sides, 1 + j); for (let i = 0; i < rows - 1; i++) { const a = 1 + i * sides + j, b = 1 + i * sides + (j + 1) % sides; index.push(a, b, a + sides, b, b + sides, a + sides); } }
  d.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  d.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  d.setIndex(index);
  rings.setUsage(THREE.DynamicDrawUsage);
  d.setAttribute('aRing', new THREE.InterleavedBufferAttribute(rings, 4, 0));
  d.setAttribute('aLie', new THREE.InterleavedBufferAttribute(rings, 4, 4));
  d.instanceCount = 2;
  const FAR = 4.4, ring = attribute('aRing', 'vec4'), lie = attribute('aLie', 'vec4'), pool = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.15, transparent: true, depthWrite: false });
  pool.name = 'Rings';
  /** How high the water stands r from the middle, T after the body has gone down */
  const high = (r, T) => {
    const train = (T2, a, l) => { const c = T2.mul(0.95), off = r.sub(c).add(0.35); return sin(r.sub(c).mul(TAU / l)).mul(exp(off.mul(off).div(-0.32))).mul(a).mul(smoothstep(0, 0.35, T2)).div(r.mul(0.7).add(0.55)).mul(exp(T2.mul(-0.22))); };
    return train(T, 0.038, 0.5).add(train(T.sub(0.75).max(0), 0.032, 0.42)).add(train(T.sub(1.7).max(0), 0.024, 0.38)).add(exp(r.mul(r).mul(-5)).mul(sin(T.mul(4.2))).mul(exp(T.mul(-1.6))).mul(0.09));
  };
  const from = varying(vec3(positionGeometry.xz.mul(FAR).mul(lie.x), lie.x)), age = varying(ring.w);
  pool.positionNode = Fn(() => { const p = positionGeometry.xz.mul(FAR).mul(lie.x).toVar(), r = length(p); return vec3(p.x, high(r.div(lie.x), ring.w).mul(lie.x).add(dot(p, lie.yz)).add(0.03).add(r.mul(0.004)), p.y).add(ring.xyz); })();
  const R = length(from.xy).div(from.z).toVar(), slope = high(R.add(0.02), age).sub(high(R.sub(0.02), age)).div(0.04).toVar(), dir = from.xy.div(max(length(from.xy), 0.01)), small = tableNoise(positionWorld.xz.mul(2.3).add(vec2(water.clock.mul(0.4), water.clock.mul(-0.3)))).xy.sub(0.5).add(tableNoise(positionWorld.xz.mul(7.1).sub(vec2(water.clock.mul(0.7), 0))).xy.sub(0.5).mul(0.6)).mul(smoothstep(0.1, 1.6, R).mul(0.24).add(0.09)).toVar();
  // Foam lies as lace: thin threads round holes that grow as it dies (the threads of the net of light, much smaller)
  const spun = from.xy.add(tableNoise(from.xy.mul(1.3).add(age.mul(0.1))).xy.sub(0.5).mul(0.35)).toVar(), threads = max(smoothstep(0.2, 0.5, texture(netTexture(), spun.div(0.58)).r), smoothstep(0.24, 0.5, texture(netTexture(), vec2(spun.x.mul(0.6).sub(spun.y.mul(0.8)), spun.x.mul(0.8).add(spun.y.mul(0.6))).div(0.33)).g).mul(0.8)).toVar();
  const patches = tableNoise(from.xy.mul(0.9).add(vec2(age.mul(0.06), 3))).x.mul(0.7).add(tableNoise(from.xy.mul(2.3)).y.mul(0.3)), white = threads.mul(smoothstep(0.3, 0.6, patches.add(smoothstep(0.9, 0.1, R).mul(0.3)))).mul(smoothstep(1.5, 0.45, R)).mul(smoothstep(0, 0.25, age)).mul(smoothstep(4.2, 1.2, age)).toVar();
  pool.colorNode = mix(vec3(0.012, 0.05, 0.055), vec3(0.8, 0.83, 0.82), white.mul(0.8));
  pool.roughnessNode = mix(float(0.15), 0.85, white);
  pool.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(dir.x.mul(slope).negate().add(small.x), 1, dir.y.mul(slope).negate().add(small.y))));
  pool.opacityNode = max(smoothstep(0.01, 0.16, abs(slope)).mul(0.8), max(white, smoothstep(0.85, 0.35, R).mul(0.75).mul(smoothstep(0, 0.4, age)))).mul(smoothstep(FAR, FAR * 0.7, R)).mul(step(0.001, age));
  const pools = new THREE.Mesh(d, pool);
  pools.name = 'Rings';
  pools.frustumCulled = false;
  pools.receiveShadow = true;
  pools.renderOrder = 6;
  // Sheets: what runs off the hind edge of a tail hangs under it like a torn curtain. Each row is the water that left the edge a little earlier
  const C = many(30, 18), W = many(12, 8), KEEP = 40, STEP = 0.042, sheets = new THREE.BufferGeometry(), cloth = new Float32Array(2 * C * W * 3), wetAt = new Float32Array(2 * C * W * 3), knit = [], was = [0, 1].map(() => ({ at: new Float32Array(KEEP * C * 3), much: new Float32Array(KEEP), time: new Float32Array(KEEP).fill(-9), n: 0, clock: 0 }));
  for (let i = 0; i < 2; i++) for (let r2 = 0; r2 < W; r2++) for (let c = 0; c < C; c++) { const k = (i * W + r2) * C + c; wetAt[k * 3] = c / (C - 1) * 2 - 1 + i * 7; wetAt[k * 3 + 1] = r2 / (W - 1); if (r2 < W - 1 && c < C - 1) knit.push(k, k + C, k + 1, k + 1, k + C, k + C + 1); }
  sheets.setAttribute('position', new THREE.BufferAttribute(cloth, 3).setUsage(THREE.DynamicDrawUsage));
  sheets.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(cloth.length).fill(0.577), 3));
  sheets.setAttribute('aWet', new THREE.BufferAttribute(wetAt, 3).setUsage(THREE.DynamicDrawUsage));
  sheets.setIndex(knit);
  const run = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }), wetness = attribute('aWet', 'vec3'), T3 = water.clock;
  run.name = 'Curtain';
  const strand = tableNoise(vec2(wetness.x.mul(15), wetness.y.mul(0.9).sub(T3.mul(1.1)))).x.mul(0.55).add(tableNoise(vec2(wetness.x.mul(47), wetness.y.mul(2.6).sub(T3.mul(2.1)))).y.mul(0.45)).toVar(), hangs = smoothstep(mix(float(0.22), 0.62, wetness.y), mix(float(0.5), 0.74, wetness.y), strand.add(wetness.z.sub(1).mul(0.3))).toVar();
  const seen2 = varying(normalize(positionWorld.sub(cameraPosition))), lit2 = pow(max(dot(seen2, sun), 0), 3);
  run.colorNode = mix(vec3(0.15, 0.2, 0.2), vec3(0.72, 0.66, 0.55), smoothstep(0.5, 0.8, strand)).add(vec3(2.2, 1.6, 0.9).mul(lit2));
  run.opacityNode = hangs.mul(smoothstep(0, 0.12, wetness.z)).mul(smoothstep(1, 0.7, wetness.y)).mul(mix(float(0.26), 0.72, smoothstep(0.52, 0.78, strand)));
  flatless(run);
  const curtain = new THREE.Mesh(sheets, run);
  curtain.name = 'Curtain';
  curtain.frustumCulled = false;
  curtain.renderOrder = 7;
  const group = new THREE.Group(), edgeAt = V();
  group.add(pools, curtain, drops);
  let next = 0;
  const it = {
    group, sun,
    /** Water off tail i: edge(u, out) gives its hind edge, u from tip to tip; much: 0 to 1; down to `level` */
    sheet(i, dt, much, level, edge) {
      const h = was[i];
      h.clock += dt;
      if (h.clock - h.time[h.n] > 0.012) { h.n = (h.n + 1) % KEEP; h.time[h.n] = h.clock; h.much[h.n] = much; for (let c = 0; c < C; c++) { edge(c / (C - 1) * 2 - 1, edgeAt); const k = (h.n * C + c) * 3; h.at[k] = edgeAt.x; h.at[k + 1] = edgeAt.y; h.at[k + 2] = edgeAt.z; } }
      let f = h.n, steps = 0;
      for (let r2 = 0; r2 < W; r2++) {
        const late = r2 * STEP, drop = 4.4 * late * late;
        while (steps < KEEP - 1 && h.clock - h.time[f] < late) { f = (f + KEEP - 1) % KEEP; steps++; }
        const full = steps < KEEP - 1 && h.clock - h.time[f] < 1 ? h.much[f] : 0;
        for (let c = 0; c < C; c++) { const k = ((i * W + r2) * C + c) * 3, q = (f * C + c) * 3, y = h.at[q + 1] - drop; cloth[k] = h.at[q]; cloth[k + 1] = Math.max(level, y); cloth[k + 2] = h.at[q + 2]; wetAt[k + 2] = h.at[q + 1] > level + 0.01 && y > level - 0.05 ? full : 0; }
      }
      sheets.attributes.position.needsUpdate = sheets.attributes.aWet.needsUpdate = true;
    },
    clear() { cloth.fill(-90); for (let k = 2; k < wetAt.length; k += 3) wetAt[k] = 0; for (const h of was) { h.time.fill(-9); h.much.fill(0); h.clock = 0; } sheets.attributes.position.needsUpdate = sheets.attributes.aWet.needsUpdate = true; data.fill(0); way.fill(0); for (let i = 0; i < count; i++) data[i * 8 + 1] = -90; woven.needsUpdate = true; rings.array.fill(0); rings.array[1] = rings.array[9] = -90; rings.needsUpdate = true; },
    throwOff(p, v, size, life, drawn = 0.012) {
      const i = next, k = i * 8, w = i * 5;
      next = (next + 1) % count;
      data[k] = p.x; data[k + 1] = p.y; data[k + 2] = p.z; data[k + 3] = size; data[k + 7] = drawn;
      way[w] = v.x; way[w + 1] = v.y; way[w + 2] = v.z; way[w + 3] = 0; way[w + 4] = life;
    },
    ring(i, p, seconds, size = 1, sx = 0, sz = 0) { const a = rings.array, k = i * 8; a[k] = p.x; a[k + 1] = p.y; a[k + 2] = p.z; a[k + 3] = seconds; a[k + 4] = size; a[k + 5] = sx; a[k + 6] = sz; rings.needsUpdate = true; },
    update(dt, level) {
      for (let i = 0; i < count; i++) {
        const k = i * 8, w = i * 5;
        if (way[w + 4] <= 0) continue;
        way[w + 3] += dt;
        way[w + 1] -= 9.81 * dt;
        for (let j = 0; j < 3; j++) { data[k + j] += way[w + j] * dt; data[k + 4 + j] = way[w + j]; }
        if (way[w + 3] > way[w + 4] || data[k + 1] < level - 0.03) { way[w + 4] = 0; data[k + 1] = -90; }
      }
      woven.needsUpdate = true;
    }
  };
  it.clear();
  return it;
}

// --- Hair and cloth that float ----------------------------------------------------------------------------------------------------------

/** Dyed cotton and hair in the water: what is free of it swings after every movement */
function floatingMaterial(name, swing) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.92, side: THREE.DoubleSide }), tint = attribute('aTint', 'vec4'), t = water.clock, p = positionGeometry, k = tint.w;
  mat.name = name;
  mat.positionNode = p.add(vec3(sin(t.mul(1.9).add(p.y.mul(swing)).add(p.x.mul(31))), sin(t.mul(1.3).add(p.z.mul(swing)).add(1.7)).mul(0.5), sin(t.mul(1.55).add(p.y.mul(swing * 0.8)).add(p.x.mul(17)).add(0.6))).mul(k));
  mat.colorNode = Fn(() => { steady.assign(0.6); return tint.xyz.mul(tableNoise(vec2(p.x.mul(60), p.y.mul(90))).x.mul(0.6).add(0.7)); })();
  return mat;
}

/** Short hair that stands off a diver's head in the water, in the space of his head's joint */
function createHair() {
  const g = new Growth(), rand = mulberry32(27), black = tone(0x17100c);
  for (let i = 0; i < many(520, 210); i++) {
    const a = rand() * TAU, y = 1 - 1.12 * rand(), s = Math.sqrt(Math.max(0, 1 - y * y)), d = [Math.cos(a) * s, y, Math.sin(a) * s];
    if (d[2] > 0.5 && y < 0.72) continue; // (the forehead)
    const l = 0.024 + 0.03 * rand(), w = 0.0016 + 0.0012 * rand(), at = [d[0] * 0.077, 0.147 + d[1] * 0.086, -0.008 + d[2] * 0.097], turn = rand() * TAU, side = [Math.cos(turn) * w, 0, Math.sin(turn) * w], lean = [(rand() - 0.5) * 0.9, 0.25 + 0.5 * rand(), -0.35 - 0.5 * rand()];
    g.sheet(many(4, 2), 1, (u, v) => { const k = (u - 0.5) * 2 * (1 - v * 0.8); return [0, 1, 2].map((j) => at[j] + (d[j] * (0.75 - 0.25 * v) + lean[j] * v * 0.7) * l * v + side[j] * k); }, { tint: black, sway: (p) => 0.0025 + 0.2 * Math.max(0, Math.hypot(p[0] / 0.077, (p[1] - 0.147) / 0.086, (p[2] + 0.008) / 0.097) - 1) * 0.08 });
  }
  const mesh = new THREE.Mesh(g.geometry(), floatingMaterial('FloatingHair', 60));
  mesh.name = 'FloatingHair';
  mesh.frustumCulled = false;
  return mesh;
}

/** What closes his waistband (whoever floats head down shows its inside), and the loose end of the cloth, that streams behind it */
function createSash() {
  const g = new Growth(), blue = tone(0x27304a), rows = many(20, 12);
  g.sheet(many(10, 6), many(20, 14), (u, v) => { const a = -u * TAU, b = v * Math.PI; return [Math.cos(a) * Math.sin(b) * 0.156, Math.cos(b) * 0.05, Math.sin(a) * Math.sin(b) * 0.12]; }, { tint: tone(0x1c1a22), sway: () => 0 });
  for (const [x, z, long, wide, way] of [[0.15, 0.03, 0.5, 0.075, 0.5], [0.12, 0.09, 0.34, 0.055, 0.9]]) g.sheet(rows, 5, (u, v) => { const k = (u - 0.5) * wide * (1 + 0.35 * Math.sin(v * 3)), s = long * v; return [x + 0.05 * v + 0.13 * v * v * way + 0.02 * Math.sin(v * 7), 0.02 - s * 0.92 + k * 0.3, z + k + 0.05 * Math.sin(v * 5 + x * 20) * v + 0.012 * Math.sin(u * 9 + v * 8) * v]; }, { tint: (u, v) => blue.map((c) => c * (Math.abs(v - 0.9) < 0.03 ? 2.6 : 1)), sway: (p) => 0.075 * Math.max(0, 0.02 - p[1]) / long });
  const mesh = new THREE.Mesh(g.geometry(), floatingMaterial('Sash', 13));
  mesh.name = 'Sash';
  mesh.frustumCulled = false;
  return mesh;
}

// --- Under the half deck ------------------------------------------------------------------------------------------------------------------

/**
 * Where the half deck goes on under the poop, and one would only look into the dark: boards at its end, ropes hung on pegs, bundles, and the
 * mat and the blanket of a man who sleeps there, his head at `head` (the boat's metres) and his feet towards +z. material: the boat's own
 */
function createStow(material, head, floor) {
  const m = new Masonry({ x: 0, z: 0 }), rand = mulberry32(8), rope = look(0x94794f, KIND.rope, { extra: 0.2 }), dark = (k) => look([0x5a4430, 0x634b34, 0x4d3a29][k % 3], KIND.wood, { extra: 0.45, shade: 0.8 });
  for (let k = 0, z = -1.62; z < 1.62; k++) { const w = 0.15 + 0.05 * rand(); m.box(-3.885 + 0.008 * (k % 2), z + w / 2, 0, 0.012, w / 2 - 0.004, floor, floor + 0.62, dark(k)); z += w; }
  for (const y of [0.14, 0.48]) m.box(-3.865, 0, 0, 0.018, 1.6, floor + y - 0.03, floor + y + 0.03, dark(1));
  // Ropes: each hung over its peg in some turns
  for (const [z, r, y, turns] of [[-0.02, 0.13, 0.37, 5], [0.34, 0.1, 0.4, 4], [-0.62, 0.12, 0.38, 4], [0.92, 0.12, 0.38, 5]]) {
    m.tube([[-3.86, floor + y + r * 0.92, z], [-3.78, floor + y + r * 0.95, z]], 0.012, 6, dark(0));
    m.tube(Array.from({ length: turns * 14 + 1 }, (_, i) => { const a = i / 14 * TAU, q = r * (1 + 0.06 * Math.sin(i * 0.37 + z * 9)); return [-3.835 + 0.05 * (i / (turns * 14)), floor + y + Math.cos(a) * q * 1.12 - 0.02, z + Math.sin(a) * q * 0.8]; }), 0.0095, 5, rope);
  }
  // Bundles: a man's clothes tied up in a cloth, a sack
  for (const [x, z, r, hex] of [[-3.66, -1.0, 0.17, 0x7c5b48], [-3.7, -1.34, 0.15, 0x8d8468]]) m.skin(Array.from({ length: 9 }, (_, i) => Array.from({ length: 21 }, (_, j) => { const t = i / 8, a = -j / 20 * TAU, q = r * Math.sin(Math.PI * (0.08 + 0.88 * t)) ** 0.55 * (1 + 0.07 * Math.sin(a * 5 + z * 7) * t + 0.04 * Math.sin(a * 3)); return [x + Math.cos(a) * q, floor + 0.05 + (t * 1.5 - 0.05) * r + 0.02 * Math.sin(a * 2) * t, z + Math.sin(a) * q * 1.15]; })), look(hex, KIND.cloth, { extra: 0.7 }));
  // His mat, a rolled cloth under his head, and the blanket: over the chest, the knees and the feet
  const mat = look(0xa99060, KIND.matting, { extra: 0.5 }), x = head.x, z0 = head.z;
  m.box(x, z0 + 0.62, 0, 0.27, 0.9, floor, floor + 0.022, mat);
  m.tube([[x - 0.17, floor + 0.075, z0 - 0.02], [x, floor + 0.062, z0 - 0.03], [x + 0.17, floor + 0.075, z0 - 0.01]], (t) => 0.06 - 0.008 * Math.cos(t * 9), many(16, 9), look(0x8a7a5e, KIND.cloth, { extra: 0.6 }));
  const n = many(46, 24), k = many(26, 14), bump = (v, a, w) => Math.exp(-(((v - a) / w) ** 2));
  m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => {
    const u = i / n, v = 1 - j / k * 2, over = Math.max(0, 1 - Math.abs(v * 1.35) ** 2.6), high = 0.21 - 0.08 * u + 0.17 * bump(u, 0.5, 0.13) * bump(v, 0.25, 0.42) + 0.07 * bump(u, 0.95, 0.05) * bump(v, 0, 0.35), fold = 0.016 * Math.sin(v * 9 - u * 14) + 0.01 * Math.sin(v * 17 + u * 23);
    return [x + v * (0.32 + 0.03 * Math.sin(u * 11)), floor + 0.028 + over * high + fold * (0.3 + over), z0 + 0.3 + u * 1.32 + 0.02 * Math.sin(v * 7)];
  })), look(0x6e3f33, KIND.cloth, { extra: 0.55 }), { both: true });
  const mesh = meshOf(m, material, 'Stow');
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

export { createHair, createJar, createKeel, createPeg, createSash, createSplash, createStow };
