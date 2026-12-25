const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Extract createWaterMaterial directly from js/tsl-materials.js and evaluate its nodes numerically: what the sea looks
// like by day and at night from different heights and angles, close to a shore and far out.
const source = readFileSync(join(__dirname, '../js/tsl-materials.js'), 'utf8');
const sliceBetween = (startToken, endToken) => {
  const s = source.indexOf(startToken);
  assert.ok(s >= 0, `found ${startToken}`);
  const e = source.indexOf(endToken, s);
  assert.ok(e > s, `found ${endToken}`);
  return source.slice(s, e);
};

const mapSrc = sliceBetween('const mapUV = ', 'const fromByte');
const waterFnSrc = sliceBetween('const WAVE_LAYERS = [', '/**\n * Lawns');

const SEA = -2.2;
const env = {
  posWorld: [-450, SEA, -1350], camPos: [-600, 18, -1350], waves: [0.04, -0.03, 0.015, 0.2], time: 1.5, glow: 0.24,
  noise: [0.5, 0.5, 0.5, 0.5], // what every layer of the noise table says
  shore: 300, // m to the nearest shore
  city: [0, 0, 0] // of what stands along the reflected ray: height and light, times the share built over; that share
};

const arr = (v) => (v instanceof TNode ? v.eval() : typeof v === 'number' ? [v] : v);
const broadcast = (a, b, fn) => {
  const va = arr(a), vb = arr(b);
  const n = Math.max(va.length, vb.length);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = fn(va[i % va.length], vb[i % vb.length]);
  return out;
};
const smoothstepScalar = (e0, e1, x) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

class TNode {
  constructor(fn) {
    this._fn = typeof fn === 'function' ? fn : () => fn;
  }
  eval() { return this._fn(); }
  get x() { return new TNode(() => [this.eval()[0]]); }
  get y() { return new TNode(() => [this.eval()[1]]); }
  get z() { return new TNode(() => [this.eval()[2]]); }
  get w() { return new TNode(() => [this.eval()[3]]); }
  get xy() { return new TNode(() => this.eval().slice(0, 2)); }
  get xyz() { return new TNode(() => this.eval().slice(0, 3)); }
  get zw() { return new TNode(() => this.eval().slice(2, 4)); }
  get xz() { return new TNode(() => { const v = this.eval(); return [v[0], v[2]]; }); }
  add(b) { return new TNode(() => broadcast(this, b, (x, y) => x + y)); }
  sub(b) { return new TNode(() => broadcast(this, b, (x, y) => x - y)); }
  mul(b) { return new TNode(() => broadcast(this, b, (x, y) => x * y)); }
  div(b) { return new TNode(() => broadcast(this, b, (x, y) => x / y)); }
  negate() { return new TNode(() => this.eval().map((x) => -x)); }
  lessThan(b) { return new TNode(() => broadcast(this, b, (x, y) => (x < y ? 1 : 0))); }
  level() { return this; }
  greaterThan(b) { return new TNode(() => broadcast(this, b, (x, y) => (x > y ? 1 : 0))); }
  and(b) { return new TNode(() => broadcast(this, b, (x, y) => (x > 0 && y > 0 ? 1 : 0))); }
  toVar() {
    if (!inside) return this; // of the whole material: worked out anew for every question
    let slot = this.eval().slice();
    const variable = new TNode(() => slot);
    variable.assign = (rhs) => { slot = arr(rhs).slice(); };
    variable.addAssign = (rhs) => { slot = broadcast(slot, rhs, (x, y) => x + y); };
    variable.mulAssign = (rhs) => { slot = broadcast(slot, rhs, (x, y) => x * y); };
    return variable;
  }
}

const wrap = (v) => (v instanceof TNode ? v : new TNode(Array.isArray(v) ? v : [v]));
const unary = (fn) => (a) => new TNode(() => arr(a).map(fn));

let inside = 0;
function Fn(builder) {
  const fn = (...args) => new TNode(() => {
    inside++;
    try { return arr(args.length ? builder(args) : builder()); } finally { inside--; }
  });
  fn.setLayout = () => fn;
  return fn;
}

const sandbox = {
  Math,
  Infinity,
  THREE: {
    MeshStandardNodeMaterial: class {
      constructor(opts) { Object.assign(this, opts); }
    }
  },
  cityUniforms: { uInteriorGlow: new TNode(() => [env.glow]), uSkyHorizonColor: new TNode(() => [0.67, 0.72, 0.74]) },
  getWaterWaveTexture: () => 'waves',
  shoreMaps: { node: 'shore', place: new TNode(() => [-5000, -5000, 1 / 10000, 1 / 10000]) },
  coastMap: () => ({ texture: 'coast', x0: -30000, z0: -30000, width: 90000, depth: 90000 }),
  tableNoise: () => new TNode(() => env.noise),
  specularColor: { assign: (v) => { env.f0 = arr(v); } },
  specularColorBlended: { assign() {} },
  specularF90: { assign: (v) => { env.f90 = arr(v); } },
  If: (condition, body) => { if (arr(condition)[0]) body(); },
  positionWorld: new TNode(() => env.posWorld),
  cameraPosition: new TNode(() => env.camPos),
  raisedCameraPosition: new TNode(() => env.camPos),
  cameraViewMatrix: { transformDirection: (n) => n },
  time: new TNode(() => [env.time]),
  Fn,
  float: (v) => wrap(v),
  vec2: (...args) => new TNode(() => args.flatMap((a) => arr(a)).slice(0, 2)),
  vec3: (...args) => new TNode(() => {
    const flat = args.flatMap((a) => arr(a));
    return flat.length === 1 ? [flat[0], flat[0], flat[0]] : flat.slice(0, 3);
  }),
  vec4: (...args) => new TNode(() => {
    const flat = args.flatMap((a) => arr(a));
    return flat.length === 1 ? [flat[0], flat[0], flat[0], flat[0]] : flat.slice(0, 4);
  }),
  reflect: (i, n) => new TNode(() => {
    const vi = arr(i), vn = arr(n), d = vi.reduce((sum, v, k) => sum + v * vn[k], 0);
    return vi.map((v, k) => v - 2 * d * vn[k]);
  }),
  length: (v) => new TNode(() => [Math.hypot(...arr(v))]),
  sqrt: (v) => new TNode(() => arr(v).map(Math.sqrt)),
  exp2: (v) => new TNode(() => arr(v).map((x) => 2 ** x)),
  log2: (v) => new TNode(() => arr(v).map(Math.log2)),
  color: (hex) => wrap([((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]),
  sin: unary(Math.sin),
  cos: unary(Math.cos),
  abs: unary(Math.abs),
  floor: unary(Math.floor),
  fract: unary((x) => x - Math.floor(x)),
  min: (a, b) => new TNode(() => broadcast(a, b, Math.min)),
  max: (a, b) => new TNode(() => broadcast(a, b, Math.max)),
  clamp: (v, lo, hi) => new TNode(() => broadcast(broadcast(v, lo, Math.max), hi, Math.min)),
  mix: (a, b, t) => new TNode(() => {
    const va = arr(a), vb = arr(b), vt = arr(t);
    const n = Math.max(va.length, vb.length);
    return Array.from({ length: n }, (_, i) => va[i % va.length] * (1 - vt[i % vt.length]) + vb[i % vb.length] * vt[i % vt.length]);
  }),
  step: (edge, x) => new TNode(() => broadcast(edge, x, (e, v) => (v < e ? 0 : 1))),
  smoothstep: (e0, e1, x) => new TNode(() => {
    const v0 = arr(e0), v1 = arr(e1), vx = arr(x);
    const n = Math.max(v0.length, v1.length, vx.length);
    return Array.from({ length: n }, (_, i) => smoothstepScalar(v0[i % v0.length], v1[i % v1.length], vx[i % vx.length]));
  }),
  dot: (a, b) => new TNode(() => {
    const va = arr(a), vb = arr(b);
    let s = 0;
    for (let i = 0; i < va.length; i++) s += va[i] * vb[i];
    return [s];
  }),
  normalize: (v) => new TNode(() => {
    const va = arr(v), len = Math.hypot(...va) || 1;
    return va.map((x) => x / len);
  }),
  pow: (a, b) => new TNode(() => broadcast(a, b, Math.pow)),
  texture: (map) => new TNode(() => (map === 'waves' ? env.waves : map === 'coast' ? [env.shore] : [env.shore, ...env.city]))
};
const waterMat = vm.runInNewContext(`${mapSrc}\n${waterFnSrc}\ncreateWaterMaterial('sky');`, sandbox);

const at = (changes, node) => {
  const saved = { ...env };
  Object.assign(env, changes);
  try { return waterMat[node].eval(); } finally { Object.assign(env, saved); }
};
const above = (changes) => ({ camPos: [env.posWorld[0], SEA + 60, env.posWorld[2]], ...changes });
const across = (changes) => ({ camPos: [env.posWorld[0] - 400, SEA + 6, env.posWorld[2]], ...changes });
const brightness = ([red, green, blue]) => 0.21 * red + 0.72 * green + 0.07 * blue;
const NIGHT = 1.55;

test('the shallows are turquoise, the open sea is a deep blue-green', () => {
  const at30 = at(above({ shore: 30 }), 'colorNode'), at300 = at(above({ shore: 300 }), 'colorNode'), at5000 = at(above({ shore: 5000 }), 'colorNode');
  assert.ok(brightness(at30) > brightness(at300) * 1.2 && brightness(at300) > brightness(at5000) * 1.2, 'darker the farther out');
  for (const [red, green, blue] of [at30, at300, at5000]) assert.ok(green > red && blue > red && green < blue * 1.2, `blue-green: ${[red, green, blue]}`);
  assert.ok(Math.max(...at5000) < 0.35, 'dark: what lights the open sea up is the sky it reflects');
  const [red, , blue] = at(above({ shore: 1 }), 'colorNode');
  assert.ok(red / blue > (at30[0] / at30[2]) * 1.15, 'sand shows through at the very edge');
  const flat = at(above({ waves: [0, 0, 0, 0] }), 'colorNode'), crest = at(above({ waves: [0, 0, 0, 6] }), 'colorNode');
  assert.ok(crest[1] > flat[1], 'sunlit crests let more light through');
});

test('no seam where the fine map of the shore ends and the coarse one of the country goes on', () => {
  let previous = null;
  for (let x = 4000; x < 5400; x += 20) {
    const now = at({ posWorld: [x, SEA, 0], camPos: [x, 60, 0] }, 'colorNode');
    if (previous) now.forEach((v, k) => assert.ok(Math.abs(v - previous[k]) < 0.01));
    previous = now;
  }
});

test('waves tilt the surface and those too small to see make it rougher', () => {
  const normal = at(above(), 'normalNode');
  assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-9 && normal[1] > 0.95 && normal[1] < 1, `close to upright: ${normal}`);
  const calm = at(above({ waves: [0, 0, 0, 0] }), 'roughnessNode')[0], rough = at(above({ waves: [0, 0, 1, 0] }), 'roughnessNode')[0];
  assert.ok(calm >= 0.08 && rough > calm && rough <= 0.65, `roughness ${calm} to ${rough}`);
  const steep = (n) => Math.hypot(n[0], n[2]);
  assert.ok(steep(at(above({ shore: 5 }), 'normalNode')) < steep(at(above({ shore: 2000 }), 'normalNode')) * 0.8, 'calmer by the shore');
});

test('the lights of the shore stand in the water at night, brighter by the towers, and nothing glows by day or far out', () => {
  const light = (changes) => brightness(at(across({ glow: NIGHT, noise: [0.8, 0.5, 0.5, 0.5], ...changes }), 'emissiveNode'));
  const houses = light({ city: [8 * 0.5, 0.2 * 0.5, 0.5] }), towers = light({ city: [180 * 0.5, 2 * 0.5, 0.5] });
  assert.ok(houses > 0.002 && towers > houses * 4, `houses ${houses}, towers ${towers}`);
  assert.equal(light({ city: [0, 0, 0] }), 0, 'an empty shore is dark');
  assert.ok(brightness(at({ ...above({ glow: NIGHT, city: [90, 1, 0.5] }) }, 'emissiveNode')) < towers * 0.05, 'not looking straight down');
  assert.equal(light({ city: [90, 1, 0.5], posWorld: [20000, SEA, 0], camPos: [19600, SEA + 6, 0] }), 0, 'beyond the map of the shore');
  // By day the skyline only hides some of the mirrored sky
  const mirrored = (city) => { at(across({ city }), 'emissiveNode'); Object.assign(env, { city }); waterMat.setupSpecular(); Object.assign(env, { city: [0, 0, 0] }); return env.f90[0]; };
  assert.equal(mirrored([0, 0, 0]), 1);
  assert.ok(mirrored([90, 1, 0.5]) < 0.6);
});
