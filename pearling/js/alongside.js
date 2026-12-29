import * as THREE from 'three/webgpu';
import { Fn, abs, attribute, cameraPosition, cameraViewMatrix, cos, cross, dot, exp, float, fract, length, max, mix, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, step, uniform, uv, varying, vec2, vec3 } from 'three/tsl';
import { Growth, flatless, relief, tone } from './bank.js';
import { RUDDER, hullOf } from './boats.js';
import { tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { steady, water } from './engine/underwater.js';
import { PHONE } from './stage.js';

// What belongs to the boat's side in the chapter of the spring: its planks as a diver sees them from below, the last jar on its deck, the
// peg on a diver's nose, and the water that a sea cow's tail throws up and leaves behind.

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
  mat.emissiveNode = vec3(-0.03, -0.11, -0.12); // (against the bright surface the eye sees a hull darker than the haze alone would leave it)
  const mesh = new THREE.Mesh(rounded(g.geometry()), mat);
  mesh.name = 'Keel';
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
  const froth = tableNoise(from.xy.mul(9).add(vec2(age.mul(0.3), 0))).x.mul(0.5).add(tableNoise(from.xy.mul(37)).y.mul(0.5)), white = smoothstep(0.52, 0.66, froth.add(smoothstep(0.75, 0.1, R).mul(0.2))).mul(smoothstep(0.95, 0.5, R)).mul(smoothstep(0, 0.2, age)).mul(smoothstep(2.6, 0.9, age)).toVar();
  pool.colorNode = mix(vec3(0.012, 0.05, 0.055), vec3(0.8, 0.83, 0.82), white.mul(0.8));
  pool.roughnessNode = mix(float(0.15), 0.85, white);
  pool.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(dir.x.mul(slope).negate().add(small.x), 1, dir.y.mul(slope).negate().add(small.y))));
  pool.opacityNode = max(smoothstep(0.01, 0.16, abs(slope)).mul(0.8), max(white, smoothstep(0.85, 0.35, R).mul(0.75).mul(smoothstep(0, 0.4, age)))).mul(smoothstep(FAR, FAR * 0.7, R)).mul(step(0.001, age));
  const pools = new THREE.Mesh(d, pool);
  pools.name = 'Rings';
  pools.frustumCulled = false;
  pools.receiveShadow = true;
  pools.renderOrder = 6;
  const group = new THREE.Group();
  group.add(pools, drops);
  let next = 0;
  const it = {
    group, sun,
    clear() { data.fill(0); way.fill(0); for (let i = 0; i < count; i++) data[i * 8 + 1] = -90; woven.needsUpdate = true; rings.array.fill(0); rings.array[1] = rings.array[9] = -90; rings.needsUpdate = true; },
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

export { createJar, createKeel, createPeg, createSplash };
