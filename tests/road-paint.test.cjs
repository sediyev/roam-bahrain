const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaData, finish } = require('./helpers/areas.cjs');
const { makeLine, linePoint } = require('./helpers/road-lines.cjs');
const random = loadModule(readFileSync(join(__dirname, '../js/random.js'), 'utf8'));

// Minimal Three.js math/object stub sufficient for road-paint.js and scene-culling.js
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  applyMatrix4(m) {
    const e = m.elements;
    const x = this.x, y = this.y, z = this.z;
    this.x = e[0] * x + e[4] * y + e[8] * z + e[12];
    this.y = e[1] * x + e[5] * y + e[9] * z + e[13];
    this.z = e[2] * x + e[6] * y + e[10] * z + e[14];
    return this;
  }
}

class Matrix4 {
  constructor() { this.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
  copy(m) { this.elements = m.elements.slice(); return this; }
  fromArray(a, o = 0) { this.elements = Array.from(a.slice(o, o + 16)); return this; }
  multiplyMatrices(a, b) {
    const ae = a.elements, be = b.elements, te = this.elements;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        te[j * 4 + i] = ae[i] * be[j * 4] + ae[i + 4] * be[j * 4 + 1] + ae[i + 8] * be[j * 4 + 2] + ae[i + 12] * be[j * 4 + 3];
      }
    }
    return this;
  }
  getMaxScaleOnAxis() { return 1; }
}

class Sphere {
  constructor(center = new Vector3(), radius = 0) { this.center = center; this.radius = radius; }
  clone() { return new Sphere(new Vector3(this.center.x, this.center.y, this.center.z), this.radius); }
  applyMatrix4(m) {
    this.center.applyMatrix4(m);
    return this;
  }
}

class BufferAttribute {
  constructor(array, itemSize) {
    this.array = ArrayBuffer.isView(array) ? array : new Float32Array(array);
    this.itemSize = itemSize;
    this.count = this.array.length / itemSize;
  }
  getX(i) { return this.array[i * this.itemSize]; }
}
class Float32BufferAttribute extends BufferAttribute {
  constructor(array, itemSize) { super(new Float32Array(array), itemSize); }
}
class Uint16BufferAttribute extends BufferAttribute {
  constructor(array, itemSize) { super(new Uint16Array(array), itemSize); this.isUint16 = true; }
}
class Uint32BufferAttribute extends BufferAttribute {
  constructor(array, itemSize) { super(new Uint32Array(array), itemSize); this.isUint32 = true; }
}

class BufferGeometry {
  constructor() {
    this.attributes = {};
    this.index = null;
    this.boundingSphere = null;
    this.groups = [];
    this.drawRange = { start: 0, count: Infinity };
  }
  setAttribute(name, attr) { this.attributes[name] = attr; return this; }
  setIndex(idx) {
    this.index = idx instanceof BufferAttribute ? idx : new Uint32BufferAttribute(idx, 1);
    return this;
  }
  computeBoundingSphere() {
    const pos = this.attributes.position.array;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      minX = Math.min(minX, pos[i]); maxX = Math.max(maxX, pos[i]);
      minY = Math.min(minY, pos[i + 1]); maxY = Math.max(maxY, pos[i + 1]);
      minZ = Math.min(minZ, pos[i + 2]); maxZ = Math.max(maxZ, pos[i + 2]);
    }
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    let r2 = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const dx = pos[i] - cx, dy = pos[i + 1] - cy, dz = pos[i + 2] - cz;
      r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
    }
    this.boundingSphere = new Sphere(new Vector3(cx, cy, cz), Math.sqrt(r2));
  }
}

class Object3D {
  constructor() {
    this.name = '';
    this.children = [];
    this.parent = null;
    this.visible = true;
    this.frustumCulled = true;
    this.castShadow = false;
    this.receiveShadow = false;
    this.renderOrder = 0;
    this.layers = { mask: 1, set(l) { this.mask = 1 << l; }, enable(l) { this.mask |= 1 << l; } };
    this.userData = {};
    this.position = new Vector3();
    this.quaternion = { x: 0, y: 0, z: 0, w: 1, copy() {} };
    this.scale = new Vector3(1, 1, 1);
    this.matrixAutoUpdate = true;
    this.matrix = new Matrix4();
    this.matrixWorld = new Matrix4();
  }
  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }
  remove(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) { this.children.splice(i, 1); child.parent = null; }
  }
  updateMatrixWorld() {
    this.matrixWorld.elements[12] = this.position.x;
    this.matrixWorld.elements[13] = this.position.y;
    this.matrixWorld.elements[14] = this.position.z;
    for (const c of this.children) c.updateMatrixWorld();
  }
  traverse(fn) {
    fn(this);
    for (const c of this.children) c.traverse(fn);
  }
}

class Group extends Object3D {
  constructor() { super(); this.isGroup = true; }
}
class Scene extends Object3D {}
class Mesh extends Object3D {
  constructor(geometry, material) {
    super();
    this.isMesh = true;
    this.geometry = geometry;
    this.material = material;
  }
}

const THREE = {
  Color: class { constructor(hex) { this.r = ((hex >> 16) & 255) / 255; this.g = ((hex >> 8) & 255) / 255; this.b = (hex & 255) / 255; } },
  Vector3,
  Matrix4,
  BufferAttribute,
  Float32BufferAttribute,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  BufferGeometry,
  Object3D,
  Group,
  Scene,
  Mesh
};

const sharedMat = { name: 'RoadPaintMat', transparent: true };
const roadPaintSrc = readFileSync(join(__dirname, '../js/road-paint.js'), 'utf8');
const sceneCullingSrc = readFileSync(join(__dirname, '../js/scene-culling.js'), 'utf8');

const { buildRoadPaint, createRoadPaintChunkBuilder, yieldRule } = loadModule(roadPaintSrc, {
  filename: 'road-paint.js',
  imports: {
    'three/webgpu': THREE,
    './road-network.js': { CROSSWALK: 3.8, heightOn: () => 0, linePoint },
    './tsl-materials.js': { createRoadPaintMaterial: () => sharedMat },
    './kerb-paint.js': { layKerbPaint: function* layKerbPaint() {} } // (street-signs.test.mjs paints the real ones)
  }
});

const { setupSceneCulling, updateSceneCulling } = loadModule(sceneCullingSrc, {
  filename: 'scene-culling.js',
  imports: { 'three/webgpu': THREE }
});

// A straight street along +x from (x, z), as the road network describes it: `lanes` [ahead, against] by their offsets
// to the right of someone driving that way. Its edges end 3 m before the junctions, where others of rank `main` have the
// right of way; `ends` adds to them.
function street(x, z, len, { w = 14, lanes = [[-3.5, 0, 3.5], []], rank = 3, main = 3, ends = [{}, {}], ...more } = {}) {
  const line = makeLine([{ x, z }, { x: x + len, z }]);
  const edges = lanes.map((offsets, back) => !offsets.length ? null : {
    line: back ? makeLine([{ x: x + len - 3, z }, { x: x + 3, z }]) : makeLine([{ x: x + 3, z }, { x: x + len - 3, z }]),
    len: len - 6, half: w / 2, lanes: offsets, rank, priority: 0, signal: false, crossIn: null, slip: false,
    to: { ring: -1, in: [{ rank: main, priority: 0 }] },
    moves: [{ turn: 'S', out: offsets.map((_, i) => i) }], ...ends[back]
  });
  return { line, w, half: w / 2, lanes: lanes.map((o) => o.length), offsets: lanes, rank, ring: -1, slip: false, stops: [3, 3], edges, ...more };
}

// What gets painted on it: { ax, az, bx, bz, w, yellow, period, duty, taper }
function painted(streets, crossings = [], kerb = 7) {
  const marks = [];
  buildRoadPaint(new Scene(), { paintEdges: streets, crossings, isRoadClear: (x, z, clear) => Math.abs(z) < kerb - clear }, {
    strip3D: (ax, ay, az, bx, by, bz, w, col, period, duty, phase, side, taper) =>
      marks.push({ ax, az, bx, bz, w, yellow: col.b < 0.5, period, duty, taper }),
    build: function* build() { return new Group(); }
  });
  return marks;
}
const lengthways = (m) => Math.abs(m.bz - m.az) < 0.01;
const between = (marks, z0, z1) => marks.filter((m) => lengthways(m) && m.az > z0 && m.az < z1);

test('a two-way street gets a white centre line, unbroken on main roads and broken on the others', () => {
  for (const [rank, solid] of [[3, true], [5, false]]) {
    const marks = painted([street(0, 0, 100, { rank, lanes: [[1.8], [1.8]] })]);
    assert.ok(marks.length && marks.filter((m) => m.yellow).every((m) => Math.abs(m.az) > 6), 'yellow along the kerbs at most');
    const centre = between(marks, -0.1, 0.1);
    assert.deepEqual([centre[0].ax, centre.at(-1).bx], [3, 97], 'from stop line to stop line');
    assert.ok(centre.every((m) => (m.duty === 1) === solid));
    const others = [...between(marks, -7, -0.1), ...between(marks, 0.1, 7)];
    assert.ok(others.every((m) => m.yellow) && (others.length > 0) === solid, 'and that on the main roads only');
  }
});

test('residential streets have no markings, but for the stop line at the lights', () => {
  assert.equal(painted([street(0, 0, 100, { rank: 6, lanes: [[1.8], [1.8]], ends: [{ priority: 1 }, {}] })]).length, 0);
  const [line, ...rest] = painted([street(0, 0, 100, { rank: 6, lanes: [[1.8], [1.8]], ends: [{ signal: true }, {}] })]);
  assert.ok(rest.length === 0 && !lengthways(line) && line.duty === 1);
});

test('streets too narrow for traffic and roundabouts stay bare', () => {
  assert.equal(painted([street(0, 0, 100, { w: 4.6, lanes: [[], []] })]).length, 0);
  assert.equal(painted([street(0, 0, 100, { ring: 0, lanes: [[0], []] })]).length, 0);
});

test('lanes are parted by broken lines, unbroken before the lights, and the main roads have yellow edges', () => {
  const city = painted([street(0, 0, 200, { rank: 4, ends: [{ signal: true }, {}] })]);
  for (const o of [-1.75, 1.75]) {
    const line = between(city, o - 0.1, o + 0.1);
    assert.deepEqual(line.map((m) => m.duty < 1), [true, false]);
    assert.ok(Math.abs(line[1].bx - line[1].ax - 22) < 0.01 && line[1].bx === 197);
  }
  assert.equal(city.filter((m) => m.yellow).length, 0);
  for (const [rank, period] of [[1, 12], [3, 9]]) {
    const road = painted([street(0, 0, 200, { rank })]);
    assert.deepEqual(road.filter((m) => m.yellow).map((m) => m.az.toFixed(2)).sort(), ['-6.65', '6.65']);
    const [dashed] = between(road, 1.6, 1.9);
    assert.ok(dashed.period === period && Math.abs(dashed.period * dashed.duty - 3) < 1e-9, '3 m of line, longer gaps on the highways');
  }
});

test('stop lines are where the cars stop, over their own side of the road; others give way at a broken line', () => {
  const at = (marks) => marks.filter((m) => !lengthways(m));
  const signal = at(painted([street(0, 0, 100, { lanes: [[1.8], [1.8]], ends: [{ signal: true }, {}] })]));
  assert.equal(signal.length, 1);
  assert.ok(Math.abs(signal[0].ax - 97.2) < 0.01 && signal[0].duty === 1);
  assert.ok(Math.min(signal[0].az, signal[0].bz) >= 0 && Math.max(signal[0].az, signal[0].bz) > 6, 'from the centre line to the kerb');
  const minor = at(painted([street(0, 0, 100, { lanes: [[1.8], [1.8]], ends: [{ priority: 1 }, {}] })]));
  assert.equal(minor.length, 1);
  assert.ok(minor[0].duty < 1);
  assert.equal(at(painted([street(0, 0, 100, { lanes: [[1.8], [1.8]] })])).length, 0, 'none on the main road');
  const side = at(painted([street(0, 0, 100, { rank: 5, lanes: [[1.8], [1.8]], ends: [{ priority: 1 }, {}] })]));
  assert.ok(side.length === 1 && side[0].duty === 1, 'a side street stops at a main road');
});

test('who gives way: by the lights, at roundabouts, onto better roads; side streets among themselves have no rule', () => {
  const edge = (rank, main, more = {}) => ({ rank, priority: 1, signal: false, to: { ring: -1, in: [{ rank, priority: 1 }, { rank: main, priority: 0 }] }, ...more });
  assert.equal(yieldRule(edge(6, 2, { signal: true })), 'signal');
  assert.equal(yieldRule(edge(6, 2, { priority: 0 })), null);
  assert.equal(yieldRule(edge(6, 2)), 'stop');
  assert.equal(yieldRule(edge(6, 4)), 'giveway');
  assert.equal(yieldRule(edge(3, 2)), 'giveway');
  assert.equal(yieldRule(edge(6, 6)), null);
  assert.equal(yieldRule(edge(6, 6, { to: { ring: 0, in: [] } })), 'giveway');
});

test('arrows show each lane the ways its cars may go', () => {
  const moves = [{ turn: 'L', out: [0, -1] }, { turn: 'S', out: [0, 1] }];
  const marks = painted([street(0, 0, 60, { lanes: [[-1.8, 1.8], []], ends: [{ moves }, {}] })]);
  const heads = marks.filter((m) => m.taper < 1);
  // the left lane (z < 0): ahead and left; the right one: ahead
  assert.deepEqual(heads.map((m) => [m.az < 0 ? 'left' : 'right', lengthways(m) ? 'S' : m.bz < m.az ? 'L' : 'R'].join(' ')).sort(),
    ['left L', 'left S', 'right S']);
  assert.ok(heads.filter(lengthways).every((m) => m.bx > m.ax), 'pointing ahead');
});

test('marked crossings are zebras of whole stripes from kerb to kerb, others are not painted', () => {
  const crossing = { ax: 50, az: -7, bx: 50, bz: 7, len: 14, marked: true };
  const [zebra, ...rest] = painted([], [crossing, { ...crossing, ax: 80, bx: 80, marked: false }]);
  assert.equal(rest.length, 0);
  assert.deepEqual([zebra.az, zebra.bz], [-7, 7]);
  assert.ok(Math.abs(14 / zebra.period - Math.round(14 / zebra.period)) < 1e-9 && zebra.duty === 0.5);
  assert.ok(zebra.w > 3);
});

test('buildRoadPaint splits markings into spatial chunks that cull with distance, with padded bounds', () => {
  const scene = new Scene();
  // Two streets 3.2 km apart in Z -> must land in 2 separate spatial chunks
  const network = {
    paintEdges: [street(100, -1600, 170), street(100, 1600, 170)],
    crossings: [],
    isRoadClear: () => true
  };

  const group = buildRoadPaint(scene, network);
  assert.equal(group.children.length, 2, 'distant blocks split into separate spatial chunks');

  const [c0, c1] = group.children;
  assert.equal(c0.material, sharedMat);
  assert.equal(c1.material, sharedMat);
  assert.equal(c0.receiveShadow, true);
  assert.equal(c0.userData.cullDistance, 1650);
  assert.ok(c0.geometry.boundingSphere.radius > 80 + 16, 'boundingSphere includes screen-space widen padding');

  // Verify scene-culling hides distant road-paint chunks and keeps nearby ones visible
  setupSceneCulling(scene, [group], null);
  updateSceneCulling({ x: 180, y: 10, z: -1600 });
  assert.equal(c0.visible, true, 'nearby chunk stays visible');
  assert.equal(c1.visible, false, 'chunk 3.2 km away is distance-culled');

  updateSceneCulling({ x: 180, y: 10, z: 1600 });
  assert.equal(c0.visible, false);
  assert.equal(c1.visible, true);
});

test('createRoadPaintChunkBuilder subdivides long strips across cells with continuous dash phase and ramp height', () => {
  const builder = createRoadPaintChunkBuilder('ShoreHighwayMarkings', { cellSize: 450 });
  // 700 m sloped highway stripe from y=0.012 to y=7.012 with period=12, duty=0.25, phase=3.5
  builder.strip3D(0, 0.012, 0, 0, 7.012, 700, 0.15, { r: 1, g: 1, b: 1 }, 12, 0.25, 3.5, 1);
  const group = finish(builder.build());
  assert.equal(group.children.length, 2, '700 m run spans two 450 m cells after 200 m subdivision');

  // Collect all 4-vertex quads in Z order and verify continuous u (paint.x) and y ramp
  const quads = [];
  for (const chunk of group.children) {
    const pos = chunk.geometry.attributes.position.array;
    const pnt = chunk.geometry.attributes.paint.array;
    for (let v = 0; v < pos.length / 3; v += 4) {
      quads.push({
        y0: pos[v * 3 + 1],
        z0: pos[v * 3 + 2],
        y1: pos[(v + 2) * 3 + 1],
        z1: pos[(v + 2) * 3 + 2],
        u0: pnt[v * 3],
        u1: pnt[(v + 2) * 3]
      });
    }
  }
  quads.sort((a, b) => a.z0 - b.z0);
  assert.equal(quads.length, 4, 'ceil(700 / 200) = 4 sub-quads');
  const { normal, side } = group.children[0].geometry.attributes;
  assert.deepEqual([...normal.array.slice(0, 4)], [0, 127, 0, 0], 'facing up');
  assert.equal(side.itemSize, 3);
  assert.ok(Math.abs(quads[0].u0 - 3.5) < 1e-5);
  assert.ok(Math.abs(quads[3].u1 - 703.5) < 1e-4);
  assert.ok(Math.abs(quads[3].y1 - 7.012) < 1e-4);
  for (let i = 1; i < quads.length; i++) {
    assert.ok(Math.abs(quads[i].z0 - quads[i - 1].z1) < 1e-4, 'seamless Z join');
    assert.ok(Math.abs(quads[i].y0 - quads[i - 1].y1) < 1e-4, 'seamless Y ramp');
    assert.ok(Math.abs(quads[i].u0 - quads[i - 1].u1) < 1e-4, 'continuous dash phase');
  }
});

test('road paint keeps the colour of its vertices and fades out before its chunk is culled', () => {
  const env = {
    posWorld: [0, 0.012, 0],
    camPos: [0, 4, 20],
    paint: [3.0, 12.0, 1.0]
  };

  const arr = (v) => (v instanceof TNode ? v.eval() : typeof v === 'number' ? [v] : v);
  const broadcast = (a, b, fn) => {
    const va = arr(a), vb = arr(b), n = Math.max(va.length, vb.length);
    return Array.from({ length: n }, (_, i) => fn(va[i % va.length], vb[i % vb.length]));
  };
  const smoothstepScalar = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  class TNode {
    constructor(fn) {
      this._fn = typeof fn === 'function' ? fn : () => fn;
      // (methods it doesn't evaluate give nodes that are never evaluated)
      return new Proxy(this, { get: (target, key) => (key in target ? target[key] : inert) });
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
    max(b) { return new TNode(() => broadcast(this, b, Math.max)); }
    greaterThan(b) { return new TNode(() => broadcast(this, b, (x, y) => (x > y ? 1 : 0))); }
    toVar() {
      let slot = this.eval().slice();
      const v = new TNode(() => slot);
      v.assign = (rhs) => { slot = arr(rhs).slice(); };
      return v;
    }
  }
  const wrap = (v) => (v instanceof TNode ? v : new TNode(Array.isArray(v) ? v : [v]));
  const unary = (fn) => (a) => new TNode(() => arr(a).map(fn));

  // The shader nodes the road paint uses evaluate numerically; everything else the module builds is never evaluated
  const inert = new Proxy(function () {}, {
    get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : inert), apply: () => inert, construct: () => inert
  });
  const orInert = (stub) => new Proxy(stub, { get: (target, key) => (key in target ? target[key] : inert) });
  const tsl = {
    uniform: (value) => {
      const node = new TNode(() => [typeof node.value === 'number' ? node.value : 0]);
      node.value = value;
      return node;
    },
    positionGeometry: wrap([0, 0.012, 0]),
    positionWorld: new TNode(() => env.posWorld),
    cameraPosition: new TNode(() => env.camPos),
    cameraProjectionMatrix: { mul: (v) => v },
    cameraViewMatrix: { mul: (v) => v },
    screenSize: wrap([1920, 1080]),
    attribute: (name) => (name === 'paint' ? new TNode(() => env.paint) : wrap([0.065, 0.0, 0.0])),
    varying: (v) => v,
    Fn: (builder) => Object.assign((...args) => new TNode(() => arr(args.length ? builder(args) : builder())), { setLayout() { return this; } }),
    If: (cond, body) => { if (arr(cond)[0] > 0) body(); return { ElseIf() { return this; }, Else() { return this; } }; },
    float: wrap,
    vec2: (...args) => new TNode(() => args.flatMap(arr).slice(0, 2)),
    vec3: (...args) => new TNode(() => { const f = args.flatMap(arr); return f.length === 1 ? [f[0], f[0], f[0]] : f.slice(0, 3); }),
    vec4: (...args) => new TNode(() => args.flatMap(arr).slice(0, 4)),
    sin: unary(Math.sin),
    floor: unary(Math.floor),
    fract: unary((x) => x - Math.floor(x)),
    min: (a, b) => new TNode(() => broadcast(a, b, Math.min)),
    max: (a, b) => new TNode(() => broadcast(a, b, Math.max)),
    clamp: (v, lo, hi) => new TNode(() => broadcast(broadcast(v, lo, Math.max), hi, Math.min)),
    mix: (a, b, t) => new TNode(() => {
      const va = arr(a), vb = arr(b), vt = arr(t), n = Math.max(va.length, vb.length);
      return Array.from({ length: n }, (_, i) => va[i % va.length] * (1 - vt[i % vt.length]) + vb[i % vb.length] * vt[i % vt.length]);
    }),
    step: (e, x) => new TNode(() => broadcast(e, x, (a, b) => (b < a ? 0 : 1))),
    smoothstep: (e0, e1, x) => new TNode(() => {
      const v0 = arr(e0), v1 = arr(e1), vx = arr(x), n = Math.max(v0.length, v1.length, vx.length);
      return Array.from({ length: n }, (_, i) => smoothstepScalar(v0[i % v0.length], v1[i % v1.length], vx[i % vx.length]));
    }),
    dot: (a, b) => new TNode(() => { const va = arr(a), vb = arr(b); return [va.reduce((s, x, i) => s + x * vb[i], 0)]; }),
    length: (v) => new TNode(() => [Math.hypot(...arr(v))]),
    fwidth: () => wrap([0.01])
  };

  const { createRoadPaintMaterial } = loadModule(readFileSync(join(__dirname, '../js/tsl-materials.js'), 'utf8'), {
    imports: {
      './thrift.js': { thrift: { lightShaders: false }, thriftyCanvas: (canvas) => canvas },
      'three/webgpu': orInert({ MeshStandardNodeMaterial: class { constructor(o) { Object.assign(this, o); } } }),
      'three/tsl': orInert(tsl),
      './city-config.js': orInert({}),
      './random.js': random,
      './area-textures.js': { AreaTexture: class { node = wrap([0]); place = wrap([0, 0, 1, 1]); } },
      './ground-maps.js': orInert({}),
      './terrain.js': orInert({ terrainLift: () => wrap([0]), cameraLift: wrap([0]) }),
      './shop-signs.js': orInert({})
    }
  });
  const m1 = createRoadPaintMaterial();

  // At 120 m
  env.camPos = [0, 8, 120];
  const opMid = m1.opacityNode.eval()[0];
  assert.ok(opMid > 0, 'visible at 120 m');
  assert.deepEqual(m1.colorNode.eval(), [1, 1, 1], 'the colour of its vertices');

  // Smoothly fades to 0 by the 1,650 m chunk cull distance
  env.camPos = [0, 40, 1660];
  assert.equal(m1.opacityNode.eval()[0], 0, 'fades cleanly to zero before chunk cull distance');

  // Painted kerbs: a duty of 2 more paints the gaps in black, just as opaque; they are gone long before
  env.camPos = [0, 2, 20];
  const stone = (along) => {
    env.paint = [along, 2, 2.5];
    return { shade: m1.colorNode.eval()[0], opacity: m1.opacityNode.eval()[0] };
  };
  const light = stone(1), dark = stone(2);
  assert.ok(light.shade > 0.99 && dark.shade < 0.05 && dark.opacity === light.opacity && dark.opacity > 0.5);
  env.camPos = [0, 2, 570];
  assert.equal(stone(1).opacity, 0);
});
