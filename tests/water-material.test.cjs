const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Extract createWaterMaterial and its noise directly from js/tsl-materials.js and evaluate its nodes numerically: what
// the sea looks like by day from different heights and angles, in the open and in raised ponds.
const source = readFileSync(join(__dirname, '../js/tsl-materials.js'), 'utf8');
const sliceBetween = (startToken, endToken) => {
  const s = source.indexOf(startToken);
  assert.ok(s >= 0, `found ${startToken}`);
  const e = source.indexOf(endToken, s);
  assert.ok(e > s, `found ${endToken}`);
  return source.slice(s, e);
};

const noiseSrc = sliceBetween('const hash2D = Fn(', 'const filteredPulse = Fn(');
const waterFnSrc = sliceBetween('function createWaterMaterial()', '/**\n * Park Lawn');

const SEA = -2.2;
const env = { posWorld: [-450, SEA, -1350], camPos: [-600, 18, -1350], normal: [0, 1, 0], waves: [0.04, -0.03, 0.015, 0.2], time: 1.5 };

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
  get xz() { return new TNode(() => { const v = this.eval(); return [v[0], v[2]]; }); }
  add(b) { return new TNode(() => broadcast(this, b, (x, y) => x + y)); }
  sub(b) { return new TNode(() => broadcast(this, b, (x, y) => x - y)); }
  mul(b) { return new TNode(() => broadcast(this, b, (x, y) => x * y)); }
  div(b) { return new TNode(() => broadcast(this, b, (x, y) => x / y)); }
  negate() { return new TNode(() => this.eval().map((x) => -x)); }
  greaterThan(b) { return new TNode(() => broadcast(this, b, (x, y) => (x > y ? 1 : 0))); }
  and(b) { return new TNode(() => broadcast(this, b, (x, y) => (x > 0 && y > 0 ? 1 : 0))); }
  toVar() {
    let slot = this.eval().slice();
    const variable = new TNode(() => slot);
    variable.assign = (rhs) => { slot = arr(rhs).slice(); };
    variable.addAssign = (rhs) => { slot = broadcast(slot, rhs, (x, y) => x + y); };
    return variable;
  }
}

const wrap = (v) => (v instanceof TNode ? v : new TNode(Array.isArray(v) ? v : [v]));
const unary = (fn) => (a) => new TNode(() => arr(a).map(fn));

function Fn(builder) {
  const fn = (...args) => new TNode(() => arr(args.length ? builder(args) : builder()));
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
  WATER_LEVEL: SEA,
  getWaterWaveTexture: () => ({}),
  positionWorld: new TNode(() => env.posWorld),
  cameraPosition: new TNode(() => env.camPos),
  normalWorldGeometry: new TNode(() => env.normal),
  cameraViewMatrix: { transformDirection: (n) => n },
  time: new TNode(() => [env.time]),
  Fn,
  float: (v) => wrap(v),
  vec2: (...args) => new TNode(() => args.flatMap((a) => arr(a)).slice(0, 2)),
  vec3: (...args) => new TNode(() => {
    const flat = args.flatMap((a) => arr(a));
    return flat.length === 1 ? [flat[0], flat[0], flat[0]] : flat.slice(0, 3);
  }),
  vec4: (...args) => new TNode(() => args.flatMap((a) => arr(a)).slice(0, 4)),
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
  texture: () => new TNode(() => env.waves)
};
const waterMat = vm.runInNewContext(`${noiseSrc}\n${waterFnSrc}\ncreateWaterMaterial();`, sandbox);

const at = (changes, node) => {
  const saved = { ...env };
  Object.assign(env, changes);
  try { return waterMat[node].eval(); } finally { Object.assign(env, saved); }
};
// Places over open water, in the bay, along the corniche and far out
const PLACES = [[-450, -1350], [330, -1130], [2450, 300], [900, -1050], [-20000, 40000]];
const above = ([x, z], y = SEA) => ({ posWorld: [x, y, z], camPos: [x, y + 60, z] });
const across = ([x, z], y = SEA) => ({ posWorld: [x, y, z], camPos: [x - 400, y + 6, z] });

test('the sea is a dark blue-green body of water everywhere', () => {
  for (const place of PLACES) {
    const [red, green, blue] = at(above(place), 'colorNode');
    assert.ok(green > red && green >= blue * 0.8, `greenish: ${[red, green, blue]}`);
    assert.ok(Math.max(red, green, blue) < 0.4 && red > 0, 'dark: what lights it up is the sky it reflects');
  }
  const flat = at({ ...above(PLACES[0]), waves: [0, 0, 0, 0] }, 'colorNode');
  const crest = at({ ...above(PLACES[0]), waves: [0, 0, 0, 6] }, 'colorNode');
  assert.ok(crest[1] > flat[1], 'sunlit crests let more light through');
});

test('the water mirrors the sky at grazing angles and lets you look in from above', () => {
  for (const place of PLACES) {
    const down = at(above(place), 'metalnessNode')[0], low = at(across(place), 'metalnessNode')[0];
    assert.ok(down < 0.08, `looking down (${down})`);
    assert.ok(low > 0.4 && low <= 0.9, `looking across (${low})`);
  }
});

test('waves tilt the surface and those too small to see make it rougher', () => {
  for (const place of PLACES) {
    const normal = at(above(place), 'normalNode');
    assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-9 && normal[1] > 0.95 && normal[1] < 1, `close to upright: ${normal}`);
    const calm = at({ ...above(place), waves: [0, 0, 0, 0] }, 'roughnessNode')[0];
    const rough = at({ ...above(place), waves: [0, 0, 1, 0] }, 'roughnessNode')[0];
    assert.ok(calm >= 0.08 && rough > calm && rough <= 0.65, `roughness ${calm} to ${rough}`);
  }
  // The side of a basin keeps its own normal
  assert.deepEqual(at({ ...above(PLACES[0]), normal: [1, 0, 0] }, 'normalNode').map((v) => Math.round(v * 1e6) / 1e6 + 0), [1, 0, 0]);
});

test('ponds above the sea are calmer and murkier than the sea', () => {
  const steep = (normal) => Math.hypot(normal[0], normal[2]);
  for (const place of PLACES) {
    assert.ok(steep(at(above(place, 1), 'normalNode')) < steep(at(above(place), 'normalNode')) * 0.6);
    assert.notDeepEqual(at(above(place, 1), 'colorNode'), at(above(place), 'colorNode'));
  }
});

test('the water gives off no light of its own', () => {
  assert.equal(waterMat.emissiveNode, undefined);
});
