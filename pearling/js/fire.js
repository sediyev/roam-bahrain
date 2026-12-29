import * as THREE from 'three/webgpu';
import { Fn, attribute, cameraPosition, cameraViewMatrix, float, length, lights, max, min, mix, mrt, positionGeometry, sin, smoothstep, time, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { mulberry32 } from './engine/random.js';
import { skyUniforms, tableNoise } from './engine/shading.js';
import { PHONE } from './stage.js';
import { KIND, Masonry, look } from './engine/shapes.js';

// Fire on the beach: flames, sparks and smoke that turn to the eye, each drawn in one go however many fires burn, and lamps that carry
// their light onto people, sand and water. A burning thing is a `Burning`: where it burns, how high and how strongly.

const near = (dt, s) => 1 - Math.exp(-dt / s);
const FLAMES = 9; // the most tongues a fire has
const _v = new THREE.Vector3();

/** A square that turns to the eye, `count` times, with numbers of its own for each */
function squares(count, own) {
  const g = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(2, 1).translate(0, 0.5, 0);
  g.index = plane.index;
  g.setAttribute('position', plane.attributes.position);
  g.setAttribute('normal', plane.attributes.normal);
  g.setAttribute('uv', plane.attributes.uv);
  for (const [name, size] of Object.entries(own)) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
    a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute(name, a);
  }
  g.instanceCount = 0;
  return g;
}
const right = () => vec3(cameraViewMatrix.element(0).x, cameraViewMatrix.element(1).x, cameraViewMatrix.element(2).x);
const above = () => vec3(cameraViewMatrix.element(0).y, cameraViewMatrix.element(1).y, cameraViewMatrix.element(2).y);

/** Leaves alone what the picture knows of the surfaces behind it (phones do not ask: engine/fine.js) */
const thin = (m) => { if (!PHONE) m.mrtNode = mrt({ normal: vec4(0), matter: vec4(0) }); return m; };

/** Glows and covers a little: what is behind a flame is seen through it, but paler */
function glowing(name) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
  Object.assign(m, { name, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  return thin(m);
}

function flameMesh(count) {
  const g = squares(count, { fAt: 4, fMore: 4 }), m = glowing('Flames');
  const at = attribute('fAt', 'vec4'), more = attribute('fMore', 'vec4'); // where its foot is and how high it burns; seed, width, lean x and z
  m.positionNode = Fn(() => {
    const p = positionGeometry, up = p.y, lean = more.zw.mul(up.mul(up));
    return at.xyz.add(right().mul(p.x.mul(more.y))).add(vec3(lean.x, up.sub(0.08).mul(at.w), lean.y));
  })();
  const seen = Fn(() => {
    const x = uv().x.mul(2).sub(1), y = uv().y, seed = more.x.mul(17), slow = time.mul(1.35), tall = at.w.div(max(more.y, 0.02)).mul(0.5);
    const a = tableNoise(vec2(x.mul(1.1).add(seed), y.mul(1.3).mul(tall).sub(slow.mul(1.5)))).x.sub(0.5), b = tableNoise(vec2(x.mul(2.9).add(seed.mul(3)), y.mul(3.1).mul(tall).sub(slow.mul(3.4)))).y.sub(0.5);
    const c = tableNoise(vec2(x.mul(6.5).add(seed), y.mul(6).mul(tall).sub(slow.mul(6.0)))).z.sub(0.5);
    // It wavers the more the higher it is, and its tip is torn off now and then
    const bent = x.add(a.mul(1.15).add(b.mul(0.55)).mul(y.mul(1.25).add(0.05))), half = smoothstep(-0.06, 0.16, y).mul(y.oneMinus().max(0).pow(0.62)).mul(0.62).add(0.02);
    const off = bent.abs().div(half).add(y.mul(b.mul(1.5).add(c.mul(0.9)).add(a.mul(0.7)))).toVar();
    const body = smoothstep(1.0, 0.42, off).mul(smoothstep(1.0, 0.86, y)).mul(smoothstep(0.0, 0.07, y)).toVar(), core = smoothstep(0.78, 0.1, off.add(y.mul(0.72)).add(c.mul(0.3))).toVar();
    const col = mix(vec3(0.95, 0.13, 0.012), vec3(2.5, 0.72, 0.06), smoothstep(0.1, 0.8, body)).toVar();
    // Its heart is paler, in streaks that run upwards
    const streak = c.add(b.mul(0.6)).mul(1.4).add(0.72);
    col.assign(mix(col, vec3(4.6, 2.15, 0.36), core.mul(core.mul(0.4).add(0.6)).mul(streak.clamp(0.25, 1))));
    // (near the foot, where gas streams out of the leaf, it is thin and one sees through)
    return vec4(col, body.mul(smoothstep(0.0, 0.2, y).mul(0.35).add(0.65)));
  })().toVar();
  m.colorNode = seen.xyz.mul(seen.w);
  m.opacityNode = seen.w.mul(0.62);
  return mesh(g, m, 'Flames', 8);
}

function sparkMesh(count) {
  const g = squares(count, { sAt: 4 }), m = glowing('Sparks'), at = attribute('sAt', 'vec4'); // where, and how hot
  m.positionNode = Fn(() => {
    // (never smaller than a point one can see, only paler)
    // (near the eye a thin splinter that turns, not a ball)
    const p = positionGeometry, far = length(at.xyz.sub(cameraPosition)), r = max(min(float(0.0045), far.mul(0.0016)), far.mul(0.0008)).mul(vec2(sin(at.w.mul(90).add(at.x.mul(40))).mul(0.4).add(0.6), sin(at.w.mul(70).add(at.z.mul(60))).mul(0.4).add(0.8)));
    return at.xyz.add(right().mul(p.x.mul(r.x))).add(above().mul(p.y.mul(2).sub(1).mul(r.y)));
  })();
  const spot = smoothstep(1.0, 0.1, uv().sub(0.5).length().mul(2)), pale = min(float(1), float(0.0046).div(max(length(at.xyz.sub(cameraPosition)).mul(0.0008), 0.0001)));
  m.colorNode = mix(vec3(1.6, 0.22, 0.02), vec3(6.5, 2.1, 0.28), at.w).mul(spot).mul(pale.mul(0.75).add(0.25)).mul(smoothstep(0.0, 0.25, at.w));
  m.opacityNode = float(0);
  return mesh(g, m, 'Sparks', 9);
}

function smokeMesh(count, glow) {
  const g = squares(count, { pAt: 4, pMore: 4 }), at = attribute('pAt', 'vec4'), more = attribute('pMore', 'vec4'); // where and how wide; seed, how dense, how much steam it is, how much the fire lights it
  const m = thin(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false }));
  m.name = 'Smoke';
  m.positionNode = Fn(() => {
    const p = positionGeometry;
    return at.xyz.add(right().mul(p.x.mul(at.w))).add(above().mul(p.y.mul(2).sub(1).mul(at.w)));
  })();
  const seen = Fn(() => {
    const q = uv().sub(0.5).mul(2), seed = more.x.mul(23), n = tableNoise(q.mul(1.3).add(seed)).x.mul(0.6).add(tableNoise(q.mul(3.1).add(seed.mul(2)).sub(vec2(0, time.mul(0.25)))).y.mul(0.4)).toVar();
    const thick = smoothstep(1.0, 0.15, q.length().add(n.sub(0.5).mul(0.95))).mul(n.mul(0.7).add(0.5));
    // The sky lights it from above; low down the fire does, from below
    const sky = skyUniforms.uHorizon.mul(mix(vec3(0.27, 0.27, 0.3), vec3(0.9, 0.93, 1.0), more.z)), fire = vec3(1.5, 0.5, 0.12).mul(glow).mul(more.w).mul(smoothstep(0.8, -0.8, q.y));
    return vec4(sky.mul(n.mul(0.4).add(0.8)).add(fire), thick.mul(more.y));
  })().toVar();
  m.colorNode = seen.xyz;
  m.opacityNode = seen.w;
  return mesh(g, m, 'Smoke', 7);
}

function mesh(geometry, material, name, order) {
  const o = new THREE.Mesh(geometry, material);
  Object.assign(o, { name, frustumCulled: false, renderOrder: order }); // (after the sea, which is 5)
  return o;
}

class Fires {
  /** fires: how many burn at once at the most; lamps: how many of them light up what is around */
  constructor({ fires = 16, sparks = 70, smoke = 34, lamps = 2 } = {}) {
    this.list = [];
    this.lamps = Array.from({ length: lamps }, () => {
      const light = new THREE.PointLight(0xffffff, 1, 26, 1.9), tone = uniform(new THREE.Color(0, 0, 0));
      light.colorNode = tone;
      return { light, tone, fire: null, share: 0 };
    });
    this.glow = uniform(1);
    this.group = new THREE.Group();
    this.flames = flameMesh(fires * FLAMES);
    this.sparks = sparkMesh(sparks);
    this.smoke = smokeMesh(smoke, this.glow);
    this.group.add(this.smoke, this.flames, this.sparks);
    this.rand = mulberry32(1912);
    this.flying = Array.from({ length: sparks }, () => ({ left: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), all: 1 }));
    this.puffs = Array.from({ length: smoke }, () => ({ left: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), all: 1, wide: 1, dense: 1, steam: 0, lit: 0, seed: 0 }));
    this.wind = new THREE.Vector3(0.35, 0, 0.12); // m/s, a light air off the sea
  }

  /** A fire: { at: where, high: m, wide: m over which it burns, strong: 0 .. 1, tongues, lamp: how bright it is (cd), smokes } */
  add({ at = new THREE.Vector3(), high = 0.5, wide = 0.1, strong = 0, tongues = 3, lamp = 0, smokes = 1 } = {}) {
    const fire = { at, high, wide, strong, tongues: Math.min(FLAMES, tongues), lamp, smokes, was: at.clone(), drag: new THREE.Vector3(), seed: this.rand(), next: 0, spark: 0, along: null };
    this.list.push(fire);
    return fire;
  }

  /** A cloud of steam where fire meets water */
  steam(at, much = 1) {
    for (let i = 0; i < 4 * much; i++) this.puff(_v.copy(at).add({ x: (this.rand() - 0.5) * 0.3, y: 0.05, z: (this.rand() - 0.5) * 0.3 }), { steam: 1, dense: 0.34, wide: 0.13 + this.rand() * 0.12, all: 1.1 + this.rand() * 0.8, up: 0.75, lit: 0.4 });
  }

  puff(at, { steam = 0, dense = 0.2, wide = 0.15, all = 3.4, up = 0.85, lit = 1 }) {
    const p = this.puffs.reduce((a, b) => (b.left < a.left ? b : a)), { rand } = this;
    p.p.copy(at);
    p.v.set((rand() - 0.5) * 0.25, up * (0.8 + rand() * 0.4), (rand() - 0.5) * 0.25);
    Object.assign(p, { left: all, all, wide, dense, steam, lit, seed: rand() });
  }

  throwSpark(at, wide, push = 1) {
    const s = this.flying.find((f) => f.left <= 0), { rand } = this;
    if (!s) return;
    s.p.copy(at).add(_v.set((rand() - 0.5) * wide, 0.05, (rand() - 0.5) * wide));
    s.v.set((rand() - 0.5) * 0.9 * push, (1.0 + rand() * 1.4) * push, (rand() - 0.5) * 0.9 * push);
    s.left = s.all = 0.6 + rand() * 1.5;
  }

  /** The lamps as lights for a material: material.lightsNode = lights([sun, sky, ...]) */
  shine(materials, sun, hemi) {
    this.lit = materials.map((material) => [material, material.lightsNode ?? null]);
    const node = lights([sun, hemi, ...this.lamps.map((l) => l.light)]);
    for (const m of materials) { m.lightsNode = node; m.needsUpdate = true; }
  }

  /** Takes them back */
  dark() {
    for (const [m, before] of this.lit || []) { m.lightsNode = before; m.needsUpdate = true; }
    this.lit = null;
  }

  update(dt, t) {
    const { rand, wind, flames, sparks, smoke } = this, at = flames.geometry.attributes.fAt, more = flames.geometry.attributes.fMore, step = Math.min(dt, 0.05);
    let n = 0;
    for (const f of this.list) {
      if (f.strong <= 0.01) { f.was.copy(f.at); continue; }
      // Moved, a flame stays behind
      _v.copy(f.at).sub(f.was).divideScalar(Math.max(dt, 1e-3)).clampLength(0, 4);
      f.was.copy(f.at);
      f.drag.lerp(_v, near(dt, 0.12));
      const lx = wind.x * 0.42 - f.drag.x * 0.2, lz = wind.z * 0.42 - f.drag.z * 0.2, size = f.strong ** 0.6;
      for (let i = 0; i < f.tongues; i++) {
        const seed = (f.seed * 7.3 + i * 0.381) % 1, a = seed * 40 + i * 2.4, r = f.wide * Math.sqrt((i + 0.35) / f.tongues), lives = 0.86 + 0.14 * Math.sin(t * (5 + seed * 4) + a) + 0.1 * Math.sin(t * 11.3 + a * 2);
        const middle = 1 - 0.5 * (r / (f.wide || 1)) ** 2, high = f.high * size * lives * (f.tongues > 5 ? middle : 0.72 + 0.4 * seed), p = f.along ? _v.copy(f.along).multiplyScalar((i / Math.max(1, f.tongues - 1) - 0.5) * f.wide * 2).add(f.at) : _v.set(Math.cos(a) * r, 0, Math.sin(a) * r).add(f.at);
        at.setXYZW(n, p.x, p.y, p.z, high);
        more.setXYZW(n++, seed, Math.max(0.05, high * (f.tongues > 5 ? 0.36 : 0.3)), lx * high * 1.5 - (f.along ? 0 : Math.cos(a) * r * 0.55), lz * high * 1.5 - (f.along ? 0 : Math.sin(a) * r * 0.55));
      }
      f.next -= step * f.strong * f.smokes;
      if (f.next < 0) { f.next = 0.42 + rand() * 0.3; this.puff(_v.copy(f.at).setY(f.at.y + f.high * size * 0.75), { wide: 0.1 + f.wide * 0.35, dense: 0.13 + 0.05 * f.strong, all: 2.8 + rand() * 1.6, up: 0.9 }); }
      f.spark -= step * f.strong * (f.tongues > 5 ? 9 : f.tongues && 2.2);
      if (f.spark < 0) { f.spark = rand() * 2; this.throwSpark(f.at, f.wide * 1.4); }
    }
    flames.geometry.instanceCount = n;
    flames.visible = n > 0;
    at.needsUpdate = more.needsUpdate = true;

    const hot = sparks.geometry.attributes.sAt;
    n = 0;
    for (const s of this.flying) {
      if (s.left <= 0) continue;
      s.left -= step;
      s.v.x += ((wind.x - s.v.x) * 0.8 + Math.sin(t * 9 + s.all * 50) * 2.2) * step;
      s.v.z += ((wind.z - s.v.z) * 0.8 + Math.cos(t * 8 + s.all * 70) * 2.2) * step;
      s.v.y += (0.55 - s.v.y) * 0.7 * step;
      s.p.addScaledVector(s.v, step);
      hot.setXYZW(n++, s.p.x, s.p.y, s.p.z, Math.max(0, s.left / s.all));
    }
    sparks.geometry.instanceCount = n;
    sparks.visible = n > 0;
    hot.needsUpdate = true;

    const pAt = smoke.geometry.attributes.pAt, pMore = smoke.geometry.attributes.pMore;
    n = 0;
    for (const p of this.puffs) {
      if (p.left <= 0) continue;
      p.left -= step;
      const age = 1 - Math.max(0, p.left) / p.all;
      p.v.x += (wind.x * 1.6 - p.v.x) * 0.9 * step;
      p.v.z += (wind.z * 1.6 - p.v.z) * 0.9 * step;
      p.p.addScaledVector(p.v, step);
      pAt.setXYZW(n, p.p.x, p.p.y, p.p.z, p.wide * (1 + age * 4.6));
      pMore.setXYZW(n++, p.seed, p.dense * Math.min(1, age * 9) * (1 - age) ** 1.3, p.steam, p.lit * Math.max(0, 1 - age * 3.2));
    }
    smoke.geometry.instanceCount = n;
    smoke.visible = n > 0;
    pAt.needsUpdate = pMore.needsUpdate = true;

    // Each lamp goes to a fire of its own, or stands where several small ones burn together
    for (const l of this.lamps) {
      const f = l.fire, w = f ? f.lamp * f.strong ** 0.8 * (1 + 0.09 * Math.sin(t * 8.7 + f.seed * 9) + 0.07 * Math.sin(t * 14.3 + f.seed * 5) + 0.08 * Math.sin(t * 3.1) * Math.sin(t * 5.7)) : 0;
      l.tone.value.setRGB(w, w * 0.43, w * 0.12);
      if (!f) continue;
      l.light.position.copy(f.at).setY(f.at.y + f.high * (f.tongues > 5 ? 1.25 : 0.6)); // (well over the ground, or the sand beside it is all one sees)
      l.light.updateMatrixWorld();
    }
  }
}

/** A dry palm branch, its cut end at the origin and its tip up along y: the rib, bent a little, and its leaves folded along it */
function branchGeometry(seed = 3, long = 1.45) {
  const m = new Masonry({ x: 0, z: 0 }), rand = mulberry32(seed), rib = look(0x9a7b48, KIND.pole, { extra: 0.5 }), leaf = look(0xb39a62, KIND.plain, { extra: 0.4 }), n = 22;
  const at = (t) => [0.1 * Math.sin(t * 1.9) * t, t * long, 0.05 * t * t];
  m.tube(Array.from({ length: 7 }, (_, i) => at(i / 6)), (t) => 0.014 * (1 - t) + 0.004, 5, rib);
  for (let i = 0; i < n; i++) {
    const t = 0.34 + 0.64 * i / n, [x, y, z] = at(t);
    for (const e of [1, -1]) {
      const l = 0.3 * Math.sin(Math.PI * (0.18 + 0.78 * (t - 0.3) / 0.7)) * (0.8 + rand() * 0.4), out = 0.38 + rand() * 0.3, w = 0.0095, f = (rand() - 0.5) * 0.5;
      const tip = [x + e * l * out, y + l * (0.95 - 0.3 * out), z + l * f];
      m.skin([[[x, y - w, z], [x + e * l * 0.5 * out, y + l * 0.44 - w, z + l * f * 0.5], tip], [[x, y + w, z], [x + e * l * 0.5 * out, y + l * 0.44 + w, z + l * f * 0.5 + 0.004], [tip[0], tip[1] + 0.004, tip[2] + 0.002]]], leaf, { both: true });
    }
  }
  return m.geometry();
}

export { Fires, branchGeometry, thin };
