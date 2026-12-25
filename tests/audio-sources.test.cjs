const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

let city;
test.before(async () => {
  const config = await import('../js/city-config.js');
  const source = readFileSync(join(__dirname, '../js/audio-sources.js'), 'utf8');
  city = { ...config, ...loadModule(source, { imports: { './city-config.js': config } }) };
});

const pole = (x, z) => ({ minX: x - 0.2, maxX: x + 0.2, minZ: z - 0.2, maxZ: z + 0.2, minY: 0, maxY: 6 });

test('the nearest signal poles tick with the main road\'s WALK', () => {
  const sources = new city.CityAudioSources({
    controllerManager: { entities: {}, keys: {}, getActiveEntity: () => ({ type: 'car', speed: 0 }) },
    trafficSystem: { cars: [], buses: [], peds: [] },
    trafficSignals: { colliders: [pole(30, 0), pole(5, 5), pole(-8, 0), pole(200, 0)] }
  });
  const { walk, avenueRed } = city.SIGNAL_TIMING;
  const at = (elapsed) => sources.collect({ x: 0, y: 1.7, z: 0 }, elapsed).signals;
  assert.deepEqual([...at(1)].map((s) => [Math.round(s.x), Math.round(s.z)]), [[5, 5], [-8, 0]]);
  assert.ok([...at(walk - 0.1)].every((s) => s.walk), 'WALK at the start of the main road\'s green');
  assert.ok([...at(walk + 0.1)].every((s) => !s.walk));
  assert.ok([...at(avenueRed + 1)].every((s) => !s.walk), 'nor on the side road\'s green');
  assert.equal(sources.collect({ x: 1000, y: 1.7, z: 0 }, 1).signals.length, 0, 'out of earshot');
});
