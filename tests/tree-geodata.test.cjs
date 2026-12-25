const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { gunzipSync, gzipSync } = require('node:zlib');
const { loadModule } = require('./helpers/module.cjs');

const compressed = readFileSync(join(__dirname, '../js/areas/manama-trees.bin.gz'));
const { fetchData, unpackTrees } = loadModule(readFileSync(join(__dirname, '../js/packed-data.js'), 'utf8').replace("await import('node:fs/promises')", 'null'), {
  globals: { Response, DecompressionStream, Float32Array, fetch: (url) => serve(url) }
});
let serve = null;
async function loadTrees(bytes = compressed, status = 200) {
  serve = async (url) => {
    assert.equal(url.href, 'https://example.test/city/js/areas/manama-trees.bin.gz');
    return new Response(bytes, { status });
  };
  return unpackTrees(await fetchData(new URL('https://example.test/city/js/areas/manama-trees.bin.gz')));
}

test('mapped tree locations are unique, quantized and on the kerb islands of the full-detail zones', async () => {
  assert.ok(await loadTrees() instanceof Float32Array);
  const city = await import('../js/city-config.js'), { zoneAt } = city, { loadArea } = await import('../js/bahrain-geodata.js');
  const data = await import('../js/tree-geodata.js'), seen = new Set();
  let blockAt, REAL_TREES, total = 0;
  for (const zone of city.ZONES) {
    await loadArea(zone.id);
    ({ blockAt } = city);
    ({ REAL_TREES } = data);
    if (['manama', 'marassi'].includes(zone.id)) total += REAL_TREES.length / 2; // (counted in the first two areas)
    assert.ok(REAL_TREES.length > 40, `${REAL_TREES.length / 2} trees in ${zone.name}`);
    check(zone);
  }
  assert.equal(total, 9650);
  function onBorder({ minX, maxX, minZ, maxZ }, x, z) {
    return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
  }
  function check(zone) {
    for (let i = 0; i < REAL_TREES.length; i += 2) {
      const x = REAL_TREES[i], z = REAL_TREES[i + 1];
      assert.ok(Number.isInteger(x * 2) && Number.isInteger(z * 2));
      const key = `${x},${z}`;
      assert.ok(!seen.has(key), 'Quantized locations must not create duplicate trees.');
      seen.add(key);
      assert.ok(zoneAt(x, z) === zone || onBorder(zone, x, z), `the tree at ${key} is in another area`);
      assert.ok(blockAt(x, z), `the tree at ${key} stands on a roadway or in the water`);
    }
  }
});

test('tree generator filters and deduplicates locations, and signed deltas round trip', async () => {
  const bytes = execFileSync('python3', ['-B', '-c', `
import runpy, sys
m = runpy.run_path('tools/build-trees.py')
m['prepare'].__globals__['load_frame'] = lambda: (lambda x, z: (x, z), [(0, 0), (100, 0), (100, 100), (0, 100)])
def row(x, z, structure='Full', condition='Good'):
    return {'location': {'coordinates': [x, z]}, 'tpstructure': structure, 'tpcondition': condition}
points = m['prepare']([row(1.1, 2.1), row(1.2, 2.2), row(90, 80), row(3, 4, condition='Dead'),
    row(5, 6, structure='Stump'), row(-10, 5), row(float('nan'), 1)])
assert set(points) == {(2, 4), (180, 160)}
sys.stdout.buffer.write(m['pack']([(-8192, 127), (16385, -16385), (0, 0), (-1, 1)]))
`], { cwd: join(__dirname, '..') });
  assert.deepEqual(Array.from(await loadTrees(gzipSync(bytes))), [-4096, 63.5, 8192.5, -8192.5, 0, 0, -0.5, 0.5]);
});

test('tree data reports HTTP and gzip failures', async () => {
  await assert.rejects(loadTrees(compressed, 404), /Map data request failed: 404 for manama-trees/);
  await assert.rejects(loadTrees(Buffer.from('not gzip')));
});

test('tree data rejects damaged headers, truncated streams and trailing bytes', async () => {
  const data = gunzipSync(compressed);
  const badVersion = Buffer.from(data);
  badVersion[3]++;
  const badOffset = Buffer.from(data);
  badOffset.writeUInt32LE(data.length, 8);
  const badCount = Buffer.from(data);
  badCount.writeUInt32LE(data.length, 4);
  const overlong = Buffer.from(data);
  overlong.fill(128, 12, 17);
  for (const invalid of [data.subarray(0, 8), badVersion, badOffset, badCount, overlong,
    data.subarray(0, data.length - 1), Buffer.concat([data, Buffer.from([0])])]) {
    await assert.rejects(loadTrees(gzipSync(invalid)), /Invalid tree data/);
  }
});
