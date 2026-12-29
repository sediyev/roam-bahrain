import * as THREE from 'three/webgpu';
import {
  Fn, abs, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, color, cos, dot, exp, float, fract, fwidth, length, log, max, min, mix, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, sqrt, step,
  texture, uniform, uv, varying, vec2, vec3, vec4, viewportSharedTexture, screenUV
} from 'three/tsl';
import { Growth, LIFE, SORT, ceilingMesh, clouds, createBubbles, createRopes, crusted, domeMesh, facing, fishBody, flatless, layers, lifeMaterial, lump, reefMap, relief, sandMap, smooth, snowMesh, swimmerMaterial, tone } from './bank.js';
import { tableNoise } from './engine/shading.js';
import { mulberry32, prand } from './engine/random.js';
import { haze, swims, veil, water, waterLight, wet } from './engine/underwater.js';
import { PHONE } from './stage.js';

// A spring of sweet water under the sea (Lorimer: kaukab): a shallow place of three fathoms, clean sand with a hole in it out of which the
// water wells and makes the sand dance, a meadow of seagrass round it, a few heads of coral with the fish that gather here. How water
// treats light is in engine/underwater.js, what grows on the stones comes from bank.js, what happens here is in chapters/spring.js.
//
// What rests on a source: the depth (“three fathoms, where the fresh water gushes up through the sand of the bottom with great force”,
// Buckingham, Travels in Assyria, Media, and Persia, 1829, p. 457); the seagrass flats round Bahrain, and the furrows a hand wide that dugongs leave in them when they feed.
// How this one place looks is made up.

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const lerp = (a, b, t) => a + (b - a) * t, clamp01 = (v) => Math.min(1, Math.max(0, v));
const many = (desk, phone) => (PHONE ? phone : desk);
const TAU = Math.PI * 2;

const VENT = V(1.6, -5.55, 7.6), REACH = 58; // the mouth of the spring, and how far the bed goes
// Heads of old coral at its edge: x, z, how wide
const HEADS = [[0.35, 10.2, 1.25], [1.9, 11.3, 0.8], [-1.3, 11.6, 0.75], [3.7, 9.9, 0.6], [3.3, 4.4, 0.6]];
// Where dugongs have fed: winding furrows through the grass, from, to, how far they swing
const FURROWS = [[-13, 9.6, -0.6, 7.3, 0.6], [-10, 6.0, -1.4, 6.4, 0.5], [-9, 14, -2.0, 9.2, 0.8], [-14, 11.5, -5, 11.0, 0.6], [4, 16, 9, 11, 0.6], [-7, 2.6, -1.2, 4.6, 0.4]];

// The way a mother and her calf come over the meadow, grazing: the furrow she leaves behind her opens as she goes (grazed: how far, 0 to 1)
const GRAZED = [[-8.6, 9.3], [-6.4, 9.0], [-4.2, 8.3], [-2.2, 7.9], [-0.6, 7.45], [0.22, 7.12]], grazed = uniform(0);
const TRAIL = new THREE.CatmullRomCurve3(GRAZED.map(([x, z]) => V(x, 0, z))).getSpacedPoints(60);
/** [how much of (x, z) lies in it, how far along it] */
const trailAt = (x, z) => {
  let near = 9, at = 2;
  if (x < 0.6 && x > -9.4 && z > 6.4 && z < 10.2) TRAIL.forEach((p, i) => { const d = Math.hypot(x - p.x, z - p.z); if (d < near) { near = d; at = i / 60; } });
  return [smooth(0.23, 0.13, near + 0.09 * (layers(x * 5, z * 5, 7, 2) - 0.5)) * smooth(0.985, 0.95, at), at];
};
const furrow = (x, z) => {
  let k = 0;
  FURROWS.forEach(([x0, z0, x1, z1, swing], i) => {
    const l = Math.hypot(x1 - x0, z1 - z0), t = ((x - x0) * (x1 - x0) + (z - z0) * (z1 - z0)) / (l * l);
    if (t < 0 || t > 1) return;
    const off = ((x - x0) * (z1 - z0) - (z - z0) * (x1 - x0)) / l - swing * Math.sin(t * l * 0.9 + i) - 0.12 * Math.sin(t * l * 3.1 + i * 2);
    k = Math.max(k, smooth(0.17, 0.08, Math.abs(off)) * smooth(0, 0.04, t) * smooth(1, 0.97, t));
  });
  return k;
};
const headAt = (x, z) => { let k = 0; for (const [hx, hz, r] of HEADS) k = Math.max(k, smooth(1.25, 0.5, Math.hypot(x - hx, z - hz) / r + (layers(x * 1.3 + 40, z * 1.3 + 40, 5, 2) - 0.5) * 0.7)); return k; };
/** How much grass grows at (x, z), 0 to 1 */
const meadow = (x, z) => {
  const r = Math.hypot(x - VENT.x, z - VENT.z), edge = (layers(x * 0.45 + 60, z * 0.45 + 60, 91, 3) - 0.5) * 3.4, patch = layers(x * 0.17 + 20, z * 0.17 + 20, 17, 2);
  return smooth(1.0, 1.7, r + edge * 0.36) * smooth(0.36, 0.5, patch + 0.12 * smooth(9, 3, r)) * (1 - headAt(x, z)) * (1 - furrow(x, z));
};
/** The bowl the spring has washed out of the rock under the sand: 1 at its edge, less within */
const bowlAt = (x, z) => { const dx = x - VENT.x, dz = z - VENT.z, a = Math.atan2(dz, dx); return Math.hypot(dx, dz) / (0.4 * (1 + 0.1 * Math.sin(a * 2 + 1) + 0.07 * Math.sin(a * 3 + 2.4) + 0.05 * Math.sin(a * 7) + 0.03 * Math.sin(a * 13 + 1))); };
const DEEP = 0.3;
const bowl = (q, x, z) => 0.05 * Math.exp(-(((q - 1.35) / 0.3) ** 2)) - DEEP * smooth(1.1, 0.7, q) + (q < 1.25 && q > 0.6 ? 0.07 * (layers(x * 9 + 5, z * 9 + 5, 83, 2) - 0.5) * smooth(1.25, 1.05, q) * smooth(0.6, 0.75, q) : 0) + 0.055 * Math.exp(-((q / 0.36) ** 2));
/** The bed: long low swells of sand, higher where grass holds it, and the bowl with its wall of rock */
const height = (x, z) => {
  const r = Math.hypot(x - VENT.x, z - VENT.z), far = smooth(1, 7, r), k = headAt(x, z);
  return VENT.y + 0.1 + (layers(x * 0.08 + 9, z * 0.08 + 9, 33, 2) - 0.5) * 1.5 * far + 0.09 * meadow(x, z) + 0.05 * (layers(x * 1.1 + 5, z * 1.1 + 5, 61, 2) - 0.5)
    + k * (0.1 + 0.22 * layers(x * 1.7 + 3, z * 1.7 + 3, 71, 2)) + (r < 1.4 ? bowl(bowlAt(x, z), x, z) : 0);
};

// --- The shimmer ---------------------------------------------------------------------------------------------------------------------

const strength = uniform(1); // how much the sweet water shimmers
const wide = (h) => max(h, 0).mul(0.16).add(0.17); // half the breadth of the rising water, h metres over the mouth
const LEAN = [0.052, -0.03]; // how the current bends it over: m aside for h x h
const TOP = 4.4; // m over the mouth, where it has mixed with the sea

/**
 * What a ray of sight meets of the rising water: { s: how far aside of its middle, by its half breadth (-1 .. 1), h: at what height over the
 * mouth, r: half its breadth there, env: how much of it the ray goes through (0 .. 1), n, m: eight numbers of noise that climb with it }.
 * The water keeps its likeness as it widens, so its pattern is laid on by the logarithm of its breadth.
 */
const column = (dir) => {
  const from = vec3(VENT.x, VENT.y, VENT.z).sub(cameraPosition).toVar(), level = length(from.xz), h0 = clamp(dir.y.mul(level).div(max(length(dir.xz), 0.1)).sub(from.y), 0, TOP).toVar();
  from.addAssign(vec3(LEAN[0], 0, LEAN[1]).mul(h0.mul(h0))); // (where its middle is at that height)
  const flat = max(dot(dir.xz, dir.xz), 0.012).toVar(), low = from.y.add(0.16).div(min(dir.y, -0.001));
  const t = min(dot(from.xz, dir.xz).div(flat), mix(float(60), low, step(dir.y, -0.001))).toVar(), q = dir.mul(t).sub(from).toVar();
  const h = max(q.y, 0).toVar(), r = wide(h).toVar(), s = q.x.mul(dir.z).sub(q.z.mul(dir.x)).div(sqrt(flat)).div(r).toVar();
  const env = smoothstep(1.0, 0.25, abs(s)).mul(smoothstep(TOP, 0.9, h)).mul(smoothstep(-0.17, -0.02, q.y)).mul(step(0.05, t)).toVar();
  const v = log(r).mul(3.4), clock = water.clock;
  const n = tableNoise(vec2(s.mul(1.15).add(sin(v.mul(1.7).sub(clock.mul(1.4))).mul(0.35)), v.mul(1.25).sub(clock.mul(1.15)))).toVar();
  const m = tableNoise(vec2(s.mul(3.3).add(n.x.mul(1.9)).add(7.3), v.mul(2.3).add(n.y.mul(1.5)).sub(clock.mul(2.9)))).toVar();
  return { s, h, r, env, n, m, t };
};

/** By how much something at p seems to stand elsewhere, seen through the rising water (m, in the world). For screens on which the picture itself cannot be bent */
const bent = Fn(([p]) => {
  const way = p.sub(cameraPosition).toVar(), d = length(way).toVar(), dir = way.div(max(d, 0.01)).toVar(), { s, env, n, m, t } = column(dir);
  const k = env.mul(strength).mul(smoothstep(-0.1, 0.25, d.sub(t))).mul(d.sub(t).max(0).mul(0.3).add(0.07)), off = n.zw.sub(0.5).add(m.xy.sub(0.5).mul(0.8)).add(vec2(s.mul(-0.35), 0)).mul(k).toVar();
  return vec3(dir.z.mul(off.x), off.y.mul(0.5), dir.x.negate().mul(off.x)).add(vec3(dir.x, 0, dir.z).mul(off.y));
});

/** The rising water itself: a soft brighter shaft, and on computers the picture behind it bent as by hot air */
function plumeMesh() {
  const rows = 22, sides = 28, position = [], index = [];
  for (let i = 0; i <= rows; i++) { const h = -0.14 + (i / rows) ** 1.5 * (TOP + 0.14), r = 0.19 + Math.max(0, h) * 0.17, up = Math.max(0, h) ** 2; for (let j = 0; j <= sides; j++) { const a = j / sides * TAU; position.push(VENT.x + LEAN[0] * up + Math.cos(a) * r, VENT.y + h, VENT.z + LEAN[1] * up + Math.sin(a) * r); } }
  for (let i = 0; i < rows; i++) for (let j = 0; j < sides; j++) { const a = i * (sides + 1) + j, c = a + sides + 1; index.push(a, c, a + 1, a + 1, c, c + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((v, i) => (i % 3 === 1 ? 0 : v)), 3));
  g.setIndex(index);
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.FrontSide });
  mat.name = 'SweetWater';
  const seen = Fn(() => {
    const way = positionWorld.sub(cameraPosition).toVar(), d = length(way).toVar(), dir = way.div(max(d, 0.01)).toVar(), { s, h, r, env, n, m, t } = column(dir);
    const near = smoothstep(0.12, 0.5, d), k = env.mul(strength).mul(near).toVar();
    // (no line is drawn into it: what one sees is how the things behind it tremble, and the light it carries up from the pale sand)
    const shaft = smoothstep(1.0, 0.1, abs(s)).mul(smoothstep(TOP, 0.1, h)).mul(m.x.sub(0.5).mul(0.9).add(n.z.sub(0.5).mul(0.8)).add(1)).mul(smoothstep(0.02, 0.3, k)).toVar(), glow = waterLight(vec3(0, 0.75, 0.6)).mul(0.9).add(vec3(0.34, 0.32, 0.22));
    if (PHONE) return vec4(glow, shaft.mul(strength).mul(near).mul(0.2).min(0.5));
    const off = n.zw.sub(0.5).mul(0.9).add(m.xy.sub(0.5)).add(vec2(s.mul(-0.55), 0)).mul(k.mul(smoothstep(0, 0.35, k))).mul(r.div(max(t, 0.4)).min(0.32)).mul(smoothstep(0.5, 2.6, t).mul(0.19).add(0.07)).toVar();
    const at = screenUV.add(vec2(off.x.mul(cameraProjectionMatrix.element(0).x), off.y.mul(cameraProjectionMatrix.element(1).y).negate())).clamp(0.002, 0.998);
    return vec4(viewportSharedTexture(at).rgb.mul(m.x.sub(0.5).add(n.z.sub(0.5)).mul(k).mul(0.34).add(1)).add(glow.mul(shaft).mul(0.075)), smoothstep(0.0, 0.01, k)); // (whole as soon as it begins, where it does not bend anything yet: else one would see things twice)
  })().toVar();
  mat.colorNode = seen.xyz;
  mat.opacityNode = seen.w;
  flatless(mat);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'SweetWater';
  mesh.renderOrder = 22; // (after bubbles and specks: it bends them too)
  mesh.frustumCulled = false;
  return mesh;
}

/** Grains of sand that dance in the mouth of the spring, and the haze of the finest ones over it. All in the vertex shader */
function dancingSand() {
  const count = many(1700, 460), g = quads(count, 'aSeed', (i, k) => prand(i, k, 77)), mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  mat.name = 'DancingSand';
  const seed = attribute('aSeed', 'vec4'), fog = step(0.95, seed.w), life = seed.z.mul(0.6).add(0.45).mul(mix(1, 3, fog)), beat = water.clock.div(life).add(seed.x.mul(17)), at = fract(beat).toVar('grainT'), turn = beat.sub(at).mul(2.399).add(seed.y.mul(TAU));
  // Like rice that boils: thrown up in the middle with the water, falling out of it at the side, rolling back down into the bowl
  const up = pow(seed.w.mul(1.05).min(1), 4).mul(0.34).add(0.03).mul(strength.mul(0.7).add(0.3)), high = at.mul(float(1).sub(at)).mul(4).mul(up), far = sqrt(seed.x).mul(0.13), out = far.add(sin(at.mul(Math.PI * 0.8)).mul(0.15).mul(seed.y.mul(0.8).add(0.3)));
  const wave = vec2(sin(water.clock.mul(7).add(seed.z.mul(40))), cos(water.clock.mul(6.1).add(seed.x.mul(50)))).mul(high.mul(0.09).add(0.002));
  const lies = smoothstep(0.24, 0.42, out).mul(DEEP).add(exp(out.mul(out).mul(-48)).mul(0.055)).add(0.107 - DEEP), middle = vec3(cos(turn).mul(out).add(wave.x), lies.add(high).add(fog.mul(0.08)), sin(turn).mul(out).add(wave.y)).add(vec3(VENT.x, VENT.y, VENT.z)).toVar('grainAt');
  const size = mix(seed.z.mul(0.0026).add(0.0017), seed.z.mul(0.08).add(0.07), fog);
  mat.positionNode = middle.add(facing(positionGeometry.xy.mul(size).mul(2)));
  const shown = varying(mix(smoothstep(0, 0.06, at).mul(smoothstep(1, 0.9, at)), sin(at.mul(Math.PI)).mul(0.16), fog)), tint = varying(mix(color(0xb39f76), color(0xfff6dc), seed.y.max(fog.mul(0.5)))), soft = varying(fog), r = length(uv().sub(0.5)).mul(2);
  mat.colorNode = Fn(() => { const way = positionWorld.sub(cameraPosition).toVar(), d = length(way).toVar(); return veil(haze(tint.mul(1.15), d, way.div(max(d, 0.01)))); })();
  mat.maskNode = r.lessThan(1);
  mat.opacityNode = mix(smoothstep(1.0, 0.7, r), smoothstep(1.0, 0.0, r), soft).mul(shown);
  flatless(mat);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'DancingSand';
  mesh.frustumCulled = false;
  mesh.renderOrder = 23; // (after the shimmer: in the mouth itself nothing is bent yet)
  return mesh;
}

/** Small squares, each with four numbers of its own */
function quads(count, name, f) {
  const g = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1), own = new Float32Array(count * 4);
  for (const key of ['position', 'normal', 'uv']) g.setAttribute(key, plane.attributes[key]);
  g.setIndex(plane.index);
  if (f) for (let i = 0; i < count; i++) for (let k = 0; k < 4; k++) own[i * 4 + k] = f(i, k);
  g.setAttribute(name, new THREE.InstancedBufferAttribute(own, 4));
  g.instanceCount = count;
  return g;
}

/** Clouds of sand and mud that something has stirred up: puff(at, how many, how wide, how large, the way they go) */
function createDust() {
  const count = many(120, 46), g = quads(count, 'aAt'), at = g.attributes.aAt, look = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2), mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  for (const a of [at, look]) a.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aLook', look);
  mat.name = 'Dust';
  const b = attribute('aAt', 'vec4'), l = varying(attribute('aLook', 'vec2')), p = uv().sub(0.5).mul(2), r = length(p).toVar();
  // (each cloud is drawn a little behind its place: else it would cut into whoever stirs it up, with a hard edge)
  const back = b.xyz.sub(cameraPosition), far = length(back);
  mat.positionNode = b.xyz.add(back.div(max(far, 0.01)).mul(min(far.mul(0.3), 0.42))).add(facing(positionGeometry.xy.mul(b.w).mul(2)));
  const billow = Fn(() => { const n = tableNoise(p.mul(1.7).add(l.y.mul(31))).toVar(); return n.x.mul(0.65).add(tableNoise(p.mul(3.9).add(n.yz.mul(1.3)).add(l.y.mul(57))).x.mul(0.35)); })().toVar();
  mat.colorNode = Fn(() => {
    const way = positionWorld.sub(cameraPosition).toVar(), d = length(way).toVar(), lit = smoothstep(-0.8, 0.9, p.y.add(p.x.mul(-0.4))).mul(0.6).add(0.55);
    const dir = way.div(max(d, 0.01)).toVar();
    // (above the water the same cloud is an animal's breath: white)
    return mix(vec3(0.92, 0.9, 0.86).mul(lit.mul(0.4).add(0.6)), veil(haze(color(0xb4a980).mul(lit).mul(billow.mul(1.1).add(0.42)), d, dir)), wet(dir, d));
  })();
  mat.maskNode = r.lessThan(1);
  mat.opacityNode = smoothstep(1.0, 0.1, r.add(billow.sub(0.5).mul(1.7))).mul(billow.mul(0.9).add(0.5)).mul(l.x).mul(smoothstep(0.15, 0.7, length(positionWorld.sub(cameraPosition))));
  flatless(mat);
  const mesh = new THREE.Mesh(g, mat), list = Array.from({ length: count }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, age: 9, life: 1, dense: 0 }));
  mesh.name = 'Dust';
  mesh.frustumCulled = false;
  mesh.renderOrder = 18;
  for (let i = 0; i < count; i++) look.setY(i, prand(i, 5));
  let next = 0;
  return {
    mesh,
    puff(p, n, wide, size, way = null, life = 4.5, dense = 0.5) {
      for (let k = 0; k < n; k++) {
        const r = Math.random;
        Object.assign(list[next = (next + 1) % count], { x: p.x + (r() - 0.5) * wide, y: p.y + r() * wide * 0.3, z: p.z + (r() - 0.5) * wide, vx: (way?.x || 0) + (r() - 0.5) * 0.12, vy: 0.05 + r() * 0.1 + (way?.y || 0), vz: (way?.z || 0) + (r() - 0.5) * 0.12, size: size * (0.6 + r() * 0.8), age: 0, life: life * (0.6 + 0.7 * r()), dense });
      }
    },
    update(dt) {
      for (let i = 0; i < count; i++) {
        const o = list[i];
        if (o.age >= o.life) { at.setW(i, 0); continue; }
        o.age += dt;
        const slow = Math.exp(-dt / 0.9), t = o.age / o.life;
        o.vx *= slow; o.vy = o.vy * slow - dt * 0.004; o.vz *= slow;
        o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt;
        at.setXYZW(i, o.x, o.y, o.z, o.size * (1 + 1.6 * Math.sqrt(t)));
        look.setX(i, o.dense * Math.min(1, t * 9) * (1 - t) ** 1.4);
      }
      at.needsUpdate = look.needsUpdate = true;
    }
  };
}

// --- The bed ---------------------------------------------------------------------------------------------------------------------------

function bedMesh() {
  const n = many(196, 122), at = (i) => { const t = i / (n - 1) * 2 - 1; return Math.sinh(t * 4.1) / Math.sinh(4.1) * REACH; }, position = [], more = [], trail = [], index = [];
  const point = (x, z) => { position.push(x, height(x, z), z); more.push(meadow(x, z), headAt(x, z), furrow(x, z), Math.min(3, bowlAt(x, z))); trail.push(...trailAt(x, z)); };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) point(VENT.x + at(i), VENT.z + at(j));
  const within = (i, j) => Math.max(...[[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => Math.hypot(at(i + a), at(j + b)))) < 0.92;
  for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) { const a = j * n + i; if (!within(i, j)) index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1); }
  // (the bowl is drawn finer, ring by ring)
  const rings = many(40, 22), sides = many(96, 52), first = position.length / 3;
  for (let i = 0; i <= rings; i++) { const r = 0.98 * (i / rings) ** 0.92; for (let j = 0; j < sides; j++) { const a = j / sides * TAU; point(VENT.x + Math.cos(a) * r, VENT.z + Math.sin(a) * r); } }
  for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) { const a = first + i * sides + j, b = first + i * sides + (j + 1) % sides; index.push(a, b, a + sides, b, b + sides, a + sides); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aMore', new THREE.Float32BufferAttribute(more, 4));
  g.setAttribute('aTrail', new THREE.Float32BufferAttribute(trail, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.93 });
  mat.name = 'SpringBed';
  const here = attribute('aMore', 'vec4'), path = attribute('aTrail', 'vec2');
  const both = Fn(() => {
    const p = positionWorld.xz.toVar();
    if (PHONE) { const off = bent(positionWorld).xz.toVar(); p.addAssign(off); swims.assign(off.mul(0.8)); } // (sand, rock and the net of light on them tremble together)
    const px = max(fwidth(positionWorld.x), fwidth(positionWorld.z)).toVar(), near = smoothstep(0.005, 0.001, px).toVar(), mid = smoothstep(0.1, 0.015, px).toVar(), away = p.sub(vec2(VENT.x, VENT.z)).toVar(), r = length(away).toVar();
    const broad = tableNoise(p.mul(0.37)).toVar(), patch = clouds(p.mul(1.9)).toVar(), bentBy = broad.xy.sub(0.5).mul(0.5);
    const s = texture(sandMap(), p.add(bentBy).div(1.1)).toVar(), grit = texture(sandMap(), vec2(p.x.mul(0.36).sub(p.y.mul(0.93)), p.x.mul(0.93).add(p.y.mul(0.36))).div(0.33)).toVar();
    // Ripples as the swell makes them: long sharp crests that part and join, softer troughs, some shell lying in them
    const way = p.x.mul(0.42).add(p.y.mul(0.9)).add(broad.x.mul(1.2)).add(patch.x.mul(0.16)), wave = abs(fract(way.mul(6.2)).sub(0.5)).mul(2).toVar();
    const calm = smoothstep(0.95, 1.7, r.add(patch.y.sub(0.5))).mul(smoothstep(0.86, 0.5, broad.z)).toVar(), ripple = pow(wave, 1.7).mul(calm).toVar();
    const sand = mix(color(0x7f6d4c), color(0xf0e2bf), s.r.add(grit.r.sub(0.55).mul(near).mul(0.65)).add(ripple.mul(0.2).mul(mid)).sub(0.08)).toVar();
    sand.assign(mix(sand, sand.mul(color(0xd8a090)).mul(1.15), max(s.b, grit.b.mul(near).mul(0.6)).mul(0.5)));
    sand.assign(mix(sand, color(0x9a8a5a), smoothstep(0.5, 0.8, patch.w.mul(0.6).add(broad.y.mul(0.4))).mul(0.3).mul(smoothstep(0.9, 2, r)))); // a film of weed
    // Where the water wells up the sand is washed clean and never lies still
    // (two layers that drift outwards by turns, each new when it is not seen)
    const t = water.clock, out = away.div(max(r, 0.03)), layer = (k, rate, own) => { const beat = t.mul(rate).add(own), f = fract(beat); return tableNoise(away.mul(k).sub(out.mul(f.mul(1.5))).add(beat.sub(f).mul(0.37)).add(own * 7)).mul(float(1).sub(abs(f.mul(2).sub(1)))); };
    const seethe = layer(15, 0.9, 0).x.add(layer(15, 0.9, 0.5).x).mul(0.6).add(layer(43, 1.7, 0.2).y.add(layer(43, 1.7, 0.7).y).mul(0.4)).toVar(), boil = smoothstep(0.72, 0.42, here.w.add(patch.z.sub(0.5).mul(0.2))).toVar();
    sand.assign(mix(sand, mix(color(0xa8946a), color(0xfff6dc), smoothstep(0.3, 0.62, seethe)), boil.mul(0.9)));
    sand.assign(mix(sand, sand.mul(1.14).add(0.03), smoothstep(1.5, 0.6, r).mul(boil.oneMinus()))); // (the clean sand it has thrown out)
    // Under the grass lie mud, roots and dead leaves; from afar the whole meadow is one dark green pelt
    // (fine noise cut off hard shows the grid of its table as rows of dots: the edge is soft, and turned out of the grid)
    const blades = clouds(vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.y.mul(0.8).sub(p.x.mul(0.6))).mul(13.7).add(patch.xy.mul(1.7))).toVar(), pelt = clouds(vec2(p.x.mul(0.6).sub(p.y.mul(0.8)), p.x.mul(0.8).add(p.y.mul(0.6))).mul(4.3)).toVar(), grass = smoothstep(0.12, 0.95, here.x.add(patch.x.sub(0.5).mul(0.6)).add(pelt.y.sub(0.5).mul(0.35))).toVar();
    const low = mix(color(0x2c2a14), color(0x6d6a33), blades.y.mul(0.3).mul(mid).add(pelt.x.mul(0.7)).add(0.1)).mul(s.r.mul(0.35).add(0.85)).toVar();
    low.assign(mix(low, color(0x8a7a44), smoothstep(0.55, 0.75, pelt.z).mul(0.35)));
    const ground = mix(sand, low, grass).toVar();
    ground.assign(mix(ground, sand.mul(0.86), here.z.mul(0.85)));
    const eaten = path.x.mul(smoothstep(0.004, -0.004, path.y.sub(grazed))).toVar(); // (what she has just grazed: bare, and churned up)
    ground.assign(mix(ground, sand.mul(blades.y.mul(0.3).add(0.72)), eaten.mul(0.9)));
    // Rock looks out round the coral
    const a = texture(reefMap(), p.add(bentBy).div(1.5)).toVar(), crust = smoothstep(0.4, 0.62, here.y.add(a.a.sub(0.3).mul(0.6)).add(patch.y.sub(0.5).mul(0.5))).toVar();
    ground.assign(mix(ground, crusted(a).mul(1.25), crust));
    ground.mulAssign(broad.w.mul(0.26).add(0.87));
    // The bowl: a wall of bare rock in layers, dark, with a little weed on its edge; the light does not get far down it
    const turn = atan(away.y, away.x).mul(0.4), up = positionWorld.y.sub(VENT.y), strata = clouds(vec2(turn.mul(3.1), up.mul(11).add(patch.x.mul(1.6)))).toVar(), knots = clouds(vec2(turn.mul(17), up.mul(23)).add(p.mul(5))).toVar();
    const wall = smoothstep(0.62, 0.74, here.w.add(knots.x.sub(0.5).mul(0.22))).mul(smoothstep(1.2, 1.08, here.w.add(knots.y.sub(0.5).mul(0.34)))).toVar();
    const rock = mix(color(0x3f392d), color(0x94876b), smoothstep(0.3, 0.72, strata.x.mul(0.55).add(knots.x.mul(0.45)))).toVar();
    const close = texture(reefMap(), vec2(turn.mul(1.05), up.add(strata.y.mul(0.05))).div(0.55)).toVar();
    rock.assign(mix(rock, crusted(close).mul(strata.x.mul(0.7).add(0.6)), 0.62));
    rock.assign(mix(rock, color(0x5b6a35), smoothstep(0.55, 0.7, knots.z).mul(smoothstep(0.9, 1.1, here.w)).mul(0.6)));
    ground.assign(mix(ground, rock, wall));
    ground.mulAssign(mix(float(1), mix(float(0.42), 1.12, boil), smoothstep(1.06, 0.8, here.w)));
    const high = mix(ripple.mul(0.03).mul(mid).add(s.a.mul(0.05)).add(grit.a.mul(near).mul(0.014)).add(boil.mul(seethe).mul(0.035)), a.a.mul(0.09), crust).add(wall.mul(strata.x.mul(0.05).add(knots.x.mul(0.02)).add(close.a.mul(0.011)))).sub(eaten.mul(0.02)).add(grass.mul(blades.x.mul(0.012).add(pelt.x.mul(0.05))).mul(mid)).mul(smoothstep(0.014, 0.0015, px).mul(0.55).add(0.08));
    return vec4(ground, high);
  })().toVar();
  mat.colorNode = both.xyz;
  mat.normalNode = relief(both.w, 0.75);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'SpringBed';
  mesh.receiveShadow = true;
  return mesh;
}

// --- The meadow ------------------------------------------------------------------------------------------------------------------------

const press = [0, 1].map(() => uniform(new THREE.Vector4(0, 99, 0, 0.01))); // what lies on the grass: x, y, z of its middle, and how far round it the leaves lie down

/** Narrow leaves in clumps, thick where one is, thinner towards the haze, where the bed's own colour takes over */
function grassMesh() {
  const blades = many(13, 8), steps = many(4, 2), count = many(5200, 1750), g = new THREE.InstancedBufferGeometry(), position = [], blade = [], index = [], rand = mulberry32(61);
  for (let b = 0; b < blades; b++) {
    const a = rand() * TAU, far = Math.sqrt(rand()) * 0.115, x = Math.cos(a) * far, z = Math.sin(a) * far, turn = rand() * TAU, lean = 0.12 + rand() * 0.55, long = 0.1 + 0.17 * rand() ** 0.8, w = 0.0022 + 0.0016 * rand(), shade = rand(), first = position.length / 3;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, bow = lean * long * t * t, wide = w * Math.sin(Math.PI * (0.22 + 0.7 * t)) ** 0.6;
      for (const s of i === steps ? [0] : [-1, 1]) {
        position.push(x + Math.cos(turn) * bow, long * (t - 0.22 * lean * t * t), z + Math.sin(turn) * bow);
        blade.push(-Math.sin(turn) * s * wide, Math.cos(turn) * s * wide, t, shade);
      }
    }
    for (let i = 0; i < steps; i++) { const p = first + i * 2; index.push(p, p + 1, p + 2); if (i < steps - 1) index.push(p + 1, p + 3, p + 2); }
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 4));
  g.setIndex(index);
  const put = new Float32Array(count * 4), own = new Float32Array(count * 4);
  let n = 0;
  for (let tries = 0; n < count && tries < count * 14; tries++) {
    const a = rand() * TAU, r = 0.95 + 17.5 * rand() ** 1.5, x = VENT.x + Math.cos(a) * r - 0.6, z = VENT.z + Math.sin(a) * r, k = meadow(x, z), [cut, far] = trailAt(x, z);
    // (it stands in thick tufts with thinner growth between)
    const thick = smooth(0.42, 0.66, layers(x * 1.35 + 12, z * 1.35 + 44, 23, 2));
    if (rand() > (k * 1.15 - 0.1) * (0.3 + 0.95 * thick)) continue;
    put.set([x, height(x, z) - 0.012, z, (0.66 + 0.5 * rand() + 0.42 * thick) * (0.55 + 0.45 * k) * (1 + smooth(5, 16, r) * 0.7)], n * 4);
    own.set([rand() * TAU, layers(x * 0.6 + 30, z * 0.6 + 30, 5, 2) * 0.65 + rand() * 0.35, cut, far], n * 4);
    n++;
  }
  g.setAttribute('aPut', new THREE.InstancedBufferAttribute(put, 4));
  g.setAttribute('aOwn', new THREE.InstancedBufferAttribute(own, 4));
  g.instanceCount = n;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.62, side: THREE.DoubleSide });
  mat.name = 'Seagrass';
  const at = attribute('aPut', 'vec4'), mine = attribute('aOwn', 'vec4'), b = attribute('aBlade', 'vec4'), c = cos(mine.x), q = sin(mine.x), turned = (v) => vec2(v.x.mul(c).sub(v.y.mul(q)), v.x.mul(q).add(v.y.mul(c)));
  mat.positionNode = Fn(() => {
    const t = b.z, far = length(at.xyz.sub(cameraPosition)).toVar(), across = turned(b.xy).toVar();
    // (never narrower than a good part of a pixel, or the meadow glitters)
    across.mulAssign(max(far.mul(many(0.00085, 0.0014)).div(max(length(across), 0.0004)), 1).mul(1.0));
    const eaten = smoothstep(0.004, -0.004, mine.w.sub(grazed)).mul(smoothstep(0.3, 0.6, mine.z)).mul(0.9).oneMinus().toVar(); // (grazed off behind the sea cow)
    across.mulAssign(eaten);
    const p = vec3(turned(positionGeometry.xz), 0).xzy.toVar(), high = positionGeometry.y.mul(at.w).mul(eaten).toVar();
    p.assign(vec3(p.x.mul(at.w), high, p.z.mul(at.w)).add(at.xyz));
    // The swell goes over it in long waves, each leaf a little late
    const w = water.clock, turn = w.mul(1.05).add(at.x.mul(0.55)).add(at.z.mul(0.3)).add(b.w.mul(0.7)), k = t.mul(t).mul(0.075).add(t.mul(0.02)).mul(at.w);
    p.addAssign(vec3(sin(turn).mul(k).add(sin(w.mul(2.7).add(at.x.mul(4)).add(b.w.mul(9))).mul(k).mul(0.16)), 0, sin(turn.mul(0.83).add(1.2)).mul(k).mul(0.6)));
    // The stream of the spring lays the nearest of it over, away from the bowl, and shakes it
    const from = p.xz.sub(vec2(VENT.x, VENT.z)).toVar(), r = max(length(from), 0.05).toVar(), blown = smoothstep(2.6, 0.95, r).mul(t).mul(t).mul(sin(w.mul(5.3).add(at.x.mul(9)).add(b.w.mul(5))).mul(0.12).add(1)).toVar();
    p.addAssign(vec3(from.x.div(r).mul(0.17), high.mul(-0.42), from.y.div(r).mul(0.17)).mul(blown));
    // It lies down under whoever is over it, and before one's own eyes
    for (const one of [...press, vec4(cameraPosition, 0.55)]) {
      const off = p.xz.sub(one.xz).toVar(), l = max(length(off), 0.02).toVar(), on = smoothstep(one.w, one.w.mul(0.35), l).mul(smoothstep(0.75, 0.25, one.y.sub(at.y))).mul(t).toVar();
      p.addAssign(vec3(off.x.div(l).mul(0.11), high.mul(-0.62), off.y.div(l).mul(0.11)).mul(on));
    }
    p.addAssign(vec3(across.x, 0, across.y).mul(at.w));
    if (PHONE) p.addAssign(bent(p).mul(t));
    return p;
  })();
  const along = varying(b.z), shade = varying(b.w), field = varying(mine.y);
  mat.colorNode = Fn(() => {
    const young = mix(color(0x5d7a2a), color(0x93a045), field), c = mix(color(0x3a4a1c), young, smoothstep(0.0, 0.6, along)).toVar();
    // Old leaves carry a brown fur of small weed towards their tips, and some are bleached
    c.assign(mix(c, color(0x8a7444), smoothstep(0.45, 1.0, along.add(shade.sub(0.5).mul(0.7))).mul(0.6)));
    c.assign(mix(c, color(0xb9b48a), step(0.86, shade).mul(0.55)));
    // (down in the tuft it is dark; the tips stand in the light, and it shines through them)
    c.assign(mix(c, color(0xb9c67a), smoothstep(0.55, 1.0, along).mul(field.mul(0.4).add(0.25))));
    return c.mul(smoothstep(-0.1, 0.8, along).mul(1.25).add(0.1)).mul(1.25);
  })();
  mat.normalNode = cameraViewMatrix.transformDirection(vec3(0, 1, 0)); // (the light goes through them)
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Seagrass';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

// --- Coral and fish --------------------------------------------------------------------------------------------------------------------

/** Heads of coral grown together, with what lives on them. Shapes from the pearl bank's reef, set by hand round HEADS */
function createHeads(material) {
  const group = new THREE.Group(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), p = V(), s = V(), n = V(), up = V(0, 1, 0), e = new THREE.Euler(), c = new THREE.Color();
  /** Domes with lobes, as Porites grows in the Gulf */
  const porites = { make(g) { const rand = mulberry32(12); lump(g, many(16, 9), many(30, 17), 0.8, 8, { tint: (u, v) => tone(0xffffff, 0.35 + 0.65 * smooth(0, 0.4, v)), sort: SORT.pores }, 0.72, 0.3); for (let i = 0; i < many(7, 5); i++) { const a = i * 2.4, r = 0.35 + 0.3 * rand(), from = g.position.length; lump(g, many(9, 6), many(17, 11), 0.34 + rand() * 0.16, 20 + i, { tint: (u, v) => tone(0xffffff, 0.42 + 0.6 * smooth(0, 0.4, v)), sort: SORT.pores }, 0.85, 0.24); for (let k = from; k < g.position.length; k += 3) { g.position[k] += Math.cos(a) * r; g.position[k + 1] += 0.18 + 0.34 * (1 - r); g.position[k + 2] += Math.sin(a) * r; } } } };
  const kinds = [
    ['porites', porites, many(9, 7), [0.42, 0.85], [0xb79b5f, 0xa69a5c, 0xc1a06a, 0x98905a], 0.1, 0.75, 0.12],
    ['brain', LIFE.brain, many(16, 9), [0.16, 0.42], [0xb39a63, 0x9a9258, 0xb48c58, 0xa3905e], 0.12, 0.95, 0.2],
    ['rock', LIFE.rock, many(46, 26), [0.1, 0.4], [0xffffff, 0xe2dac8, 0xc9c1ae], 0.12, 1.1, 0.6],
    ['sponge', LIFE.sponge, many(22, 10), [0.07, 0.17], [0xb0562c, 0x9a4a3a, 0x4c3f36, 0xc08a3a], 0.1, 0.9, 0.3],
    ['whip', LIFE.whip, many(18, 8), [0.6, 1.05], [0x8e3f28, 0x9a6a2c, 0x7c2f3a, 0x8e7f62], 0, 0.8, 0.15],
    ['valves', LIFE.valves, many(150, 60), [0.02, 0.05], [0xffffff, 0xf0e6d0, 0xe8dccb, 0xcdbca0], -0.1, 3.2, 1.0]
  ], rand = mulberry32(37);
  for (const [name, spec, count, size, tints, sink, spread, tilt] of kinds) {
    const g = new Growth();
    spec.make(g);
    const mesh = new THREE.InstancedMesh(g.geometry(), material, count);
    mesh.name = name;
    mesh.castShadow = name !== 'valves' && name !== 'whip';
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    for (let i = 0; i < count; i++) {
      // (the first stones lie half sunk round the bowl of the spring, the others about the coral)
      const rim = name === 'rock' && i < many(12, 8), [hx, hz, r] = rim ? [VENT.x, VENT.z, 0.52] : HEADS[Math.floor(rand() ** 1.5 * HEADS.length)], a = rim ? i * 2.399 + 0.4 : rand() * TAU, far = rim ? 0.42 + 0.16 * rand() : r * spread * Math.sqrt(rand()), x = hx + Math.cos(a) * far, z = hz + Math.sin(a) * far, k = (rim ? 0.07 + 0.1 * rand() : lerp(...size, rand() ** 1.4)) * (name === 'porites' ? r ** 0.7 : 1), y = height(x, z), d = 0.12;
      n.set(height(x - d, z) - height(x + d, z), 2 * d, height(x, z - d) - height(x, z + d)).normalize().lerp(up, 0.4).normalize();
      q.setFromUnitVectors(up, n).multiply(q2.setFromEuler(e.set((rand() - 0.5) * tilt, rand() * TAU, (rand() - 0.5) * tilt, 'YXZ')));
      const free = rim || Math.hypot(x - VENT.x, z - VENT.z) > 0.8 ? 1 : 0;
      mesh.setMatrixAt(i, m.compose(p.set(x, y - (rim ? 0.35 : sink) * k, z), q, s.set(k * (0.85 + rand() * 0.3), k * (0.85 + rand() * 0.3), k).multiplyScalar(free)));
      mesh.setColorAt(i, c.setHex(tints[Math.floor(rand() * tints.length)]).multiplyScalar(0.85 + rand() * 0.35));
    }
    group.add(mesh);
  }
  group.name = 'Heads';
  return group;
}

/** Fish that stand about the spring and drink of it, and part before whoever comes */
function createShoals() {
  // out: how far from the middle of the spring; high: m over its mouth; size; how fast they go round
  const kinds = [
    { n: many(56, 30), tint: [1.12, 0.92, 0.3], size: 0.135, out: [0.7, 1.8], high: [0.7, 2.3], pace: 0.3 },
    { n: many(46, 22), tint: [0.9, 1.0, 1.0], size: 0.1, out: [0.9, 2.6], high: [0.35, 1.3], pace: -0.22 },
    { n: many(16, 8), tint: [0.62, 0.74, 0.86], size: 0.25, out: [2.2, 4.2], high: [1.0, 2.4], pace: 0.12 },
    // Small ones that stand in the stream itself, their heads into it; and those that swim before a sea cow's nose, golden, as if they led her
    { n: many(13, 7), tint: [1.05, 1.0, 0.82], size: 0.075, out: [0.1, 0.3], high: [0.42, 1.7], pace: 0, stands: true },
    { n: many(6, 4), tint: [1.35, 1.05, 0.3], size: 0.1, out: [0, 1], high: [0, 1], pace: 0, leads: true }
  ], all = [], total = kinds.reduce((sum, k) => sum + k.n, 0), geometry = fishBody().geometry(total), mesh = new THREE.Mesh(geometry, swimmerMaterial()), { aAt, aGo, aLook } = geometry.attributes, press = V(0, -99, 0), lead = V(0, 0, 1);
  mesh.name = 'SpringFish';
  mesh.frustumCulled = false;
  let n = 0;
  kinds.forEach((k, which) => { for (let i = 0; i < k.n; i++, n++) { const r = (q) => prand(i, which, q + 20); all.push({ n, k, a: r(1) * TAU, out: lerp(...k.out, r(2)), high: lerp(...k.high, r(3)), own: r(4), size: k.size * (0.75 + 0.5 * r(5)), x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, beat: r(6) * 6, set: false }); aLook.setXYZW(n, ...k.tint.map((c) => c * (0.85 + 0.3 * r(7))), 1); } });
  return {
    mesh, press, lead, scare: 0, // press: where the sea cow is, lead: the way she goes
    update(dt, time, eye) {
      const calm = 1 - this.scare;
      for (const f of all) {
        const a = f.a + time * f.k.pace * (0.8 + 0.4 * f.own) + 0.5 * Math.sin(time * 0.31 + f.own * 9), out = f.out * (1 + 0.3 * Math.sin(time * 0.43 + f.own * 20)) + this.scare * 3.2, tx = VENT.x + Math.cos(a) * out, tz = VENT.z + Math.sin(a) * out * 0.9, ty = VENT.y + f.high * (1 + 0.25 * Math.sin(time * 0.37 + f.own * 14)) + this.scare * 0.5;
        if (f.k.leads) {
          const on = press.y > -50, k = 1 - Math.exp(-dt / (f.set && on ? 0.16 : 1e-4)), w = 1.25 + 0.4 * f.own, aside = 0.34 * Math.sin(f.a * 3 + time * 0.7), high = 0.16 + 0.34 * f.out + 0.05 * Math.sin(time * 1.3 + f.a);
          const x = press.x + lead.x * w + lead.z * aside, y = press.y + lead.y * w + high, z = press.z + lead.z * w - lead.x * aside;
          f.set = on;
          f.x += (x - f.x) * k; f.y += (y - f.y) * k; f.z += (z - f.z) * k;
          f.beat += dt * 13;
          aAt.setXYZW(f.n, f.x, f.y, f.z, on ? f.size : 0);
          aGo.setXYZW(f.n, lead.x + 0.12 * Math.sin(time * 1.1 + f.a), lead.y * 0.6, lead.z + 1e-4, -f.beat);
          continue;
        }
        if (!f.set) { f.set = true; f.x = tx; f.y = ty; f.z = tz; }
        let ax = (tx - f.x) * 1.1, ay = (ty - f.y) * 0.8, az = (tz - f.z) * 1.1, quick = 1 - Math.exp(-dt / 0.5);
        const l = Math.hypot(ax, ay, az), top = 0.6 + 0.2 * f.own + this.scare;
        if (l > top) { ax *= top / l; ay *= top / l; az *= top / l; }
        for (let i = 0; i < 3; i++) {
          // They keep away from a man, from a sea cow, and out of the rising water itself
          const who = i === 0 ? eye : i === 1 ? press : VENT, room = f.k.stands ? [0.8, 1.7, 0][i] : i === 0 ? 1.45 : i === 1 ? 1.7 : 0.62, dx = f.x - who.x, dy = i === 2 ? 0 : f.y - who.y, dz = f.z - who.z, d = Math.hypot(dx, dy, dz) || 1;
          if (d < room) { const k = (room - d) * 2.6; ax += dx / d * k; ay += dy / d * k * 0.6; az += dz / d * k; quick = 1 - Math.exp(-dt / 0.13); }
        }
        f.vx += (ax - f.vx) * quick; f.vy += (ay - f.vy) * quick; f.vz += (az - f.vz) * quick;
        f.x += f.vx * dt; f.y = Math.max(f.y + f.vy * dt, VENT.y + 0.22); f.z += f.vz * dt;
        const speed = Math.hypot(f.vx, f.vy, f.vz);
        f.beat += dt * (5 + speed * 17);
        aAt.setXYZW(f.n, f.x, f.y, f.z, f.size);
        if (f.k.stands && speed < 0.32) aGo.setXYZW(f.n, LEAN[0] * -3 + 0.05 * Math.sin(time * 0.9 + f.a), -0.05, LEAN[1] * -3 + 0.05 * Math.cos(time * 0.7 + f.a), -f.beat);
        else aGo.setXYZW(f.n, f.vx, f.vy * 0.5 + 0.03 * calm * Math.sin(time + f.own * 9), f.vz + 1e-4, -f.beat);
      }
      aAt.needsUpdate = aGo.needsUpdate = true;
    }
  };
}

/** Everything of the spring. hull: { x, z, length, beam } of the boat overhead */
async function createSpring({ sky, hull }) {
  const rest = () => new Promise((resolve) => setTimeout(resolve)), group = new THREE.Group(), below = new THREE.Group(), reef = lifeMaterial(), bed = bedMesh(); // (in pieces, so that the page can move in between)
  await rest();
  const grass = grassMesh();
  await rest();
  const heads = createHeads(reef), shoals = createShoals();
  await rest();
  const dome = domeMesh(), ceiling = ceilingMesh(sky, hull), snow = snowMesh(), bubbles = createBubbles(), dust = createDust(), ropes = createRopes(8), plume = plumeMesh(), sand = dancingSand();
  below.add(bed, grass, heads, shoals.mesh, dome, ceiling, snow, bubbles.mesh, dust.mesh, plume, sand);
  group.add(below, ropes.mesh);
  group.name = 'Spring';
  return {
    group, below, bubbles, dust, ropes, shoals, reef, press, strength, grazed, height, plume,
    /** The sun as it stands seen from under the surface */
    light() {
      const s = ceiling.userData.sun.value.copy(sky.sunLight.position).normalize(), k = Math.hypot(s.x, s.z) / 1.333;
      water.sun.value.set(s.x / 1.333, Math.sqrt(1 - k * k), s.z / 1.333);
    },
    update(dt, elapsed, eye) {
      dome.position.copy(eye);
      ceiling.position.set(eye.x, water.level.value, eye.z);
      shoals.update(dt, elapsed, eye);
      bubbles.update(dt, water.level.value);
      dust.update(dt);
    }
  };
}

export { createSpring, GRAZED, VENT, height, meadow };
