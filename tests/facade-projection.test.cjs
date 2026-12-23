const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Evaluate the production TSL expressions numerically, without a browser or Three dependency.
const f = Math.fround;
const values = (v) => v instanceof Node ? v.values : Array.isArray(v) ? v : [v];
function binary(a, b, op) {
  a = values(a); b = values(b);
  return new Node(Array.from({ length: Math.max(a.length, b.length) }, (_, i) => op(a[i % a.length], b[i % b.length])));
}
class Node {
  constructor(v) { this.values = values(v).map(f); }
  get x() { return new Node(this.values[0]); }
  get y() { return new Node(this.values[1]); }
  get z() { return new Node(this.values[2]); }
  add(v) { return binary(this, v, (a, b) => a + b); }
  sub(v) { return binary(this, v, (a, b) => a - b); }
  mul(v) { return binary(this, v, (a, b) => a * b); }
  negate() { return this.mul(-1); }
  div(v) { return binary(this, v, (a, b) => a / b); }
  normalize() { const length = Math.hypot(...this.values); return new Node(this.values.map(v => v / length)); }
  toVar() { return this; }
  setInterpolation(sampling, mode) { this.interpolation = { sampling, mode }; return this; }
}
const unary = (op) => (v) => new Node(values(v).map(op));
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]; // Row-major normal matrices in this harness.
function matrix(elements) {
  return { mul(v) {
    const a = values(v);
    return new Node([0, 3, 6].map(i => f(f(f(elements[i] * a[0]) + f(elements[i + 1] * a[1])) + f(elements[i + 2] * a[2]))));
  } };
}
const source = readFileSync(join(__dirname, '../js/tsl-materials.js'), 'utf8');
const frame = source.match(/const facadeNormalVertex =[\s\S]*?const facadeAlongZ =[\s\S]*?\.setInterpolation\([\s\S]*?\);/);
assert.ok(frame, 'the shared camera-independent facade frame must exist');
// The view ray in the frame of the wall, and the light's, from the module that paints the walls
const walls = readFileSync(join(__dirname, '../js/facade-materials.js'), 'utf8');
const raysStart = walls.indexOf('function wallRays()');
const rays = walls.slice(walls.indexOf('{', raysStart) + 1, walls.indexOf('\n}\n', raysStart));
assert.ok(raysStart > 0);
const buildFrame = vm.runInNewContext(`(function (normalLocal, modelNormalMatrix, normalWorldGeometry, cameraViewMatrix) {
  ${frame[0]}
  return {
    normal: facadeWorldNormal, axis: facadeAlongZ,
    rays(positionWorld, cameraPosition, cityUniforms) { ${rays} }
  };
})`, {
  sqrt: unary(Math.sqrt),
  clamp: (v, a, b) => new Node(values(v).map(x => Math.min(b, Math.max(a, x)))),
  vec2: (...v) => new Node(v.flatMap(values)),
  THREE: { InterpolationSamplingType: { FLAT: 'flat' }, InterpolationSamplingMode: { EITHER: 'either' } },
  normalize: v => v.normalize(),
  varying: v => new Node(v),
  abs: unary(Math.abs), sign: unary(Math.sign),
  step: (edge, v) => binary(edge, v, (a, b) => b < a ? 0 : 1),
  max: (a, b) => binary(a, b, Math.max),
  mix: (a, b, t) => binary(binary(a, t, (v, t) => v * (1 - t)), binary(b, t, (v, t) => v * t), (a, b) => a + b),
  vec3: (...v) => new Node(v.flatMap(values)),
  dot: (a, b) => new Node(values(a).reduce((sum, v, i) => sum + v * values(b)[i], 0))
});
const scalar = v => v.values[0];
const position = new Node([-204.25, 220, 5267.625]);
const eye = new Node([-130, 250, 5180]);

// Float32 rotation into and out of view space reproduces the old normalWorldGeometry round-trip.
function cameraMatrix(yaw) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(-0.38), sx = Math.sin(-0.38);
  const cz = Math.cos(0.03), sz = Math.sin(0.03);
  return [cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx,
    cx * sz, cx * cz, -sx,
    -sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx].map(f);
}
function roundTrip(normal, camera) {
  const transpose = [camera[0], camera[3], camera[6], camera[1], camera[4], camera[7], camera[2], camera[5], camera[8]];
  return matrix(transpose).mul(matrix(camera).mul(normal).normalize()).normalize();
}

for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
  test(`45-degree facade (${sx}, ${sz}) keeps its windows and room frame across camera rotations`, () => {
    // A tower's diagonal glass face that leans outwards a little, its x and z parts equal but for the rounding
    const normal = new Node([sx * 0.7068521976470947, -0.02683299221098423, sz * 0.7068521976470947]);
    const reference = buildFrame(normal, matrix(identity), normal, matrix(identity));
    const light = { uSkySunDir: new Node([0.3, 0.8, -0.5]).normalize() };
    const room = reference.rays(position, eye, light);
    const oldAxes = new Set();
    for (let i = 0; i < 720; i++) {
      const camera = cameraMatrix(i * Math.PI / 360);
      const unstable = roundTrip(normal, camera);
      oldAxes.add(Math.abs(unstable.values[0]) >= Math.abs(unstable.values[2]) ? 1 : 0);
      const actual = buildFrame(normal, matrix(identity), unstable, matrix(camera));
      assert.equal(scalar(actual.axis), 1, 'near-equal diagonal components have one deterministic tie-break');
      assert.deepEqual(actual.normal.values, reference.normal.values);
      const directions = actual.rays(position, eye, light);
      for (const key of ['tangent', 'dirZ', 'view', 'sun']) assert.deepEqual(directions[key].values, room[key].values);
      assert.ok(directions.tangent.values[2] > 0, 'the wall runs along world Z, as its bays do, whatever the camera');
    }
    assert.equal(oldAxes.size, 2, 'the fixture must expose the original camera-dependent axis flip');
    assert.equal(reference.axis.interpolation.sampling, 'flat', 'projection choice is constant across each triangle');
    assert.equal(reference.axis.interpolation.mode, 'either');
  });
}

test('the rays behind a wall run along the wall and up it as the pixel and the sun do', () => {
  for (const [nx, nz] of [[0, 1], [0, -1], [1, 0], [-1, 0], [0.6, 0.8], [-0.8, 0.6]]) {
    const frame = buildFrame(new Node([nx, 0, nz]), matrix(identity), null, null);
    const along = Math.abs(nx) > Math.abs(nz) ? [-nz * Math.sign(nx), nx * Math.sign(nx)] : [nz * Math.sign(nz), -nx * Math.sign(nz)];
    // The eye 4 m in front of the wall's point (0, 3, 0), 1 m to the left along the wall and 2 m below it
    const from = new Node([nx * 4 - along[0], 1, nz * 4 - along[1]]);
    const sun = [nx * 0.5 + along[0] * 0.25, 0.75, nz * 0.5 + along[1] * 0.25];
    const { tangent, view, sun: light } = frame.rays(new Node([0, 3, 0]), from, { uSkySunDir: new Node(sun) });
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} != ${b} on wall ${nx}, ${nz}`);
    near(tangent.values[0], along[0]); near(tangent.values[2], along[1]);
    near(view.values[0], 0.25); near(view.values[1], 0.5);
    near(light.values[0], 0.5); near(light.values[1], 1.5);
  }
});
