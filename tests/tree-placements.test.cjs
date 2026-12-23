const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { gunzipSync } = require('node:zlib');

// On the real blocks and roads; the mapped trees are read from their file, which Node's fetch cannot do
function mappedTrees() {
  const data = gunzipSync(readFileSync(join(__dirname, '../js/tree-geodata.bin.gz')));
  const points = new Float32Array(data.readUInt32LE(4) * 2);
  let at = 12;
  for (const axis of [0, 1]) {
    let value = 0;
    for (let i = axis; i < points.length; i += 2) {
      let n = 0, shift = 0, byte;
      do { byte = data[at++]; n |= (byte & 127) << shift; shift += 7; } while (byte > 127);
      value += (n >>> 1) ^ -(n & 1);
      points[i] = value / 2;
    }
  }
  return points;
}
const points = mappedTrees();
const load = async () => ({
  ...await import('../js/city-config.js'), ...await import('../js/street-placements.js'), ...await import('../js/tree-placements.js')
});
const clear = () => true;
const CROWN = 5.1; // m, radius of a crown at scale 1 but for a few stray twigs (trees.js)

test('nearly every mapped tree is planted, on its block and off the kerb', async () => {
  const { placeTrees, blockAt, kerbs, SIDEWALK_HEIGHT } = await load();
  assert.equal(points.length, 8095 * 2);
  const sites = placeTrees(points, clear);
  assert.ok(sites.length > 0.97 * points.length / 2, `${sites.length} trees`);
  for (const { x, y, z } of sites) {
    assert.ok(blockAt(x, z));
    assert.equal(y, SIDEWALK_HEIGHT);
    assert.equal(kerbs.nearest(x, z, 0.5), null);
  }
});

test('crowns are small and reach less than 2.5 m over the roadway', async () => {
  const { placeTrees, kerbs } = await load();
  const kinds = { kerb: 0, lawn: 0 };
  for (const site of placeTrees(points, clear)) {
    assert.ok(site.scale >= 0.45 && site.scale <= 0.8);
    assert.ok(site.species === 0 || site.species === 1);
    assert.ok(site.tier === 0 || site.tier === 1);
    const kerb = kerbs.nearest(site.x, site.z, 3);
    kinds[kerb ? 'kerb' : 'lawn']++;
    if (!kerb) continue;
    assert.ok(CROWN * site.scale * 1.1 * site.sx - kerb.distance < 2.5);
    // The crown's narrow side points across the road
    assert.ok(Math.abs(Math.sin(site.yaw) * kerb.edge.nx + Math.cos(site.yaw) * kerb.edge.nz) < 1e-9);
  }
  assert.ok(kinds.kerb > 2000 && kinds.lawn > 2000, JSON.stringify(kinds));
});

test('only trees in the paving beside main roads have a pit, whole on their sidewalk', async () => {
  const { placeTrees, blockAt, kerbs, roadNear, groundKindAt, PIT, MAIN_RANK } = await load();
  const pits = placeTrees(points, clear).filter((t) => t.pitRot !== undefined);
  assert.ok(pits.length > 100 && pits.length < 1000, `${pits.length} pits`);
  for (const { x, z, pitRot } of pits) {
    const block = blockAt(x, z), cs = Math.cos(pitRot), sn = Math.sin(pitRot), kerb = kerbs.nearest(x, z, 3);
    for (const u of [-PIT.across, PIT.across]) for (const v of [-PIT.along, PIT.along]) {
      assert.equal(blockAt(x + u * cs + v * sn, z - u * sn + v * cs), block); // as drawn: turned about y
    }
    assert.ok(roadNear(kerb.x, kerb.z).road.rank <= MAIN_RANK);
    assert.ok(['paved', 'plaza'].includes(groundKindAt(kerb.x + kerb.edge.nx * 3.2, kerb.z + kerb.edge.nz * 3.2)));
  }
});

test('trees make way for street furniture and are not planted on roads or in the sea', async () => {
  const { placeTrees, blockAt, onGround, ROADS } = await load();
  const some = points.slice(0, 200), [x, z] = some;
  const without = placeTrees(some, (px, pz) => Math.hypot(px - x, pz - z) > 1);
  assert.equal(without.length, placeTrees(some, clear).length - 1);
  const { x: rx, z: rz } = ROADS[0].pts[0];
  assert.equal(blockAt(rx, rz), null);
  assert.equal(onGround(1500, -2200), false);
  assert.deepEqual(placeTrees([rx, rz, 1500, -2200], clear), [], 'a road, open water');
});

test('placement is deterministic and leaves its input alone', async () => {
  const { placeTrees } = await load();
  const original = [...points], sites = placeTrees(points, clear);
  assert.deepEqual(placeTrees(points, clear), sites);
  assert.deepEqual([...points], original);
});
