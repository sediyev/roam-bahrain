const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { gunzipSync, gzipSync } = require('node:zlib');
const { loadModule } = require('./helpers/module.cjs');

const packed = (area) => readFileSync(join(__dirname, `../js/areas/${area}-buildings.bin.gz`)), compressed = packed('manama');
const { fetchData, unpackBuildings } = loadModule(readFileSync(join(__dirname, '../js/packed-data.js'), 'utf8').replace("await import('node:fs/promises')", 'null'), {
  globals: { Response, DecompressionStream, fetch: (url) => serve(url) }
});

let serve = null;
async function loadBuildings(bytes = compressed, status = 200) {
  serve = async (url) => {
    assert.equal(url.href, 'https://example.test/city/js/areas/manama-buildings.bin.gz');
    return new Response(bytes, { status });
  };
  return unpackBuildings(await fetchData(new URL('https://example.test/city/js/areas/manama-buildings.bin.gz')));
}
const { STYLES, WALL_TINTS } = loadModule(readFileSync(join(__dirname, '../js/building-styles.js'), 'utf8'));
const buildings = loadBuildings().then((manama) => [...manama, ...unpackBuildings(gunzipSync(packed('marassi')))]);

function area(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j].x * ring[i].z - ring[i].x * ring[j].z;
  }
  return sum / 2;
}

test('the compressed survey retains every footprint, courtyard and quantized dimension', async () => {
  const REAL_BUILDINGS = await buildings;
  assert.equal(REAL_BUILDINGS.length, 6957);
  assert.equal(REAL_BUILDINGS.filter((b) => b.cx < 5000).length, 6650, 'of them in central Manama');
  let holes = 0;
  for (const building of REAL_BUILDINGS) {
    assert.ok(Number.isInteger(building.height) && building.height >= 4 && building.height <= 270);
    assert.ok(STYLES[building.style] && building.tint < WALL_TINTS.length, 'A look building-styles.js knows.');
    const points = [];
    assert.ok(building.polygons.length > 0);
    for (const polygon of building.polygons) {
      holes += polygon.holes.length;
      assert.ok(area(polygon.outer) > 0, 'Exterior winds counterclockwise in x/z.');
      for (const hole of polygon.holes) assert.ok(area(hole) < 0, 'Courtyards wind clockwise.');
      for (const ring of [polygon.outer, ...polygon.holes]) {
        assert.ok(ring.length >= 3);
        for (let i = 0; i < ring.length; i++) {
          const point = ring[i], next = ring[(i + 1) % ring.length];
          assert.ok(Number.isInteger(point.x * 2) && Number.isInteger(point.z * 2));
          assert.ok(point.x !== next.x || point.z !== next.z, 'No duplicate closing or adjacent vertices.');
          points.push(point);
        }
      }
    }
    assert.equal(building.minX, Math.min(...points.map(p => p.x)));
    assert.equal(building.maxX, Math.max(...points.map(p => p.x)));
    assert.equal(building.minZ, Math.min(...points.map(p => p.z)));
    assert.equal(building.maxZ, Math.max(...points.map(p => p.z)));
    assert.equal(building.cx, (building.minX + building.maxX) / 2);
    assert.equal(building.cz, (building.minZ + building.maxZ) / 2);
  }
  assert.equal(holes, 38);
});

test('known towers stand where the map has them, at their real height', async () => {
  const REAL_BUILDINGS = await buildings;
  for (const [name, x, z, height] of [
    ['Bahrain World Trade Center, north tower', 551, -609.75, 240],
    ['Bahrain World Trade Center, south tower', 609.25, -644, 240],
    ['Bahrain Financial Harbour, west tower', -280, -384.75, 260],
    ['Bahrain Financial Harbour, east tower', -149.75, -450.5, 260],
    ['Four Seasons', 631, -1476, 270]
  ]) {
    const building = REAL_BUILDINGS.find(b => b.cx === x && b.cz === z);
    assert.ok(building, `${name} remains in the measured position.`);
    assert.equal(building.height, height);
  }
});

test('building data reports HTTP and gzip failures', async () => {
  await assert.rejects(loadBuildings(compressed, 404), /Map data request failed: 404 for manama-buildings/);
  await assert.rejects(loadBuildings(Buffer.from('not gzip')));
});

test('building data rejects damaged headers, truncated streams and trailing bytes', async () => {
  const data = gunzipSync(compressed);
  const badVersion = Buffer.from(data);
  badVersion[3]++;
  const badOffsets = Buffer.from(data);
  badOffsets.writeUInt32LE(data.length, 4);
  for (const invalid of [data.subarray(0, 8), badVersion, badOffsets,
    data.subarray(0, data.length - 1), Buffer.concat([data, Buffer.from([0])])]) {
    await assert.rejects(loadBuildings(gzipSync(invalid)), /Invalid building data/);
  }
});
