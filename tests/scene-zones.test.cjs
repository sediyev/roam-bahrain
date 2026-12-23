const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const nothing = class {};
const { setupSceneCulling, updateSceneCulling } = loadModule(readFileSync(join(__dirname, '../js/scene-culling.js'), 'utf8'), {
  imports: { 'three/webgpu': { Matrix4: nothing, Vector3: nothing } }
});

const object = (more) => ({ userData: {}, visible: true, children: [], traverse(fn) { fn(this); this.children.forEach((c) => c.traverse(fn)); }, ...more });
const zone = (minX, minZ) => ({ minX, maxX: minX + 1000, minZ, maxZ: minZ + 1000 });
/** A mesh with a cull distance of its own around x, 0 */
const chunk = (x, cullDistance) => object({
  isMesh: true, matrixWorld: {}, userData: { cullDistance },
  geometry: { boundingSphere: { clone: () => ({ applyMatrix4: () => ({ center: { x, y: 0, z: 0 }, radius: 10 }) }) } }
});

test('a zone far from the camera gives way to its stand-in, and comes back', () => {
  const zones = [zone(0, 0), zone(7000, 0)];
  const ground = zones.map((z) => object({ userData: { zone: z } }));
  const villas = [chunk(500, 5500), chunk(7500, 5500)];
  const standIns = zones.map((z, i) => object({ name: 'ZoneFromAfar', visible: false, userData: { zone: z }, children: [villas[i]] }));
  setupSceneCulling({ updateMatrixWorld() {} }, [object({ children: ground }), object({ children: standIns })]);
  const seen = (x, y = 3) => {
    updateSceneCulling({ x, y, z: 500 });
    return [...ground, ...standIns].map((o) => o.visible);
  };
  assert.deepEqual(seen(500), [true, false, false, true], 'from the first');
  assert.deepEqual(villas.map((v) => v.visible), [true, false], 'what is small is not drawn from there at all');
  assert.deepEqual(seen(4000, 380), [true, true, false, false], 'half way both are near enough');
  assert.deepEqual(seen(7500), [false, true, true, false], 'from the second');
  assert.deepEqual(seen(-20000), [false, false, true, true]);
  assert.deepEqual(seen(900), [true, false, false, true]);
});
