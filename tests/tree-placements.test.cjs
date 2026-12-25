const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { gunzipSync } = require('node:zlib');
const { loadModule } = require('./helpers/module.cjs');

// On the real blocks and roads, with the mapped trees of both areas; most of it looks at Manama's
const { unpackTrees } = loadModule(readFileSync(join(__dirname, '../js/packed-data.js'), 'utf8').replace("await import('node:fs/promises')", 'null'));
const treesOf = (area) => unpackTrees(gunzipSync(readFileSync(join(__dirname, `../js/areas/${area}-trees.bin.gz`))));
const points = treesOf('manama');
const load = async () => ({
  ...await import('../js/city-config.js'), ...await import('../js/street-placements.js'), ...await import('../js/tree-placements.js')
});
const clear = () => true;
const DATE_PALM = 0, FAN_PALM = 1, GHAF = 4; // TREE_SPECIES in trees.js

test('nearly every mapped tree is planted, on its block and off the kerb', async () => {
  const { loadArea } = await import('../js/bahrain-geodata.js');
  let mapped = 0;
  for (const area of ['marassi', 'manama']) {
    await loadArea(area);
    const { placeTrees, blockAt, kerbs, SIDEWALK_HEIGHT } = await load(), points = treesOf(area);
    mapped += points.length / 2;
    const sites = placeTrees(points, clear);
    assert.ok(sites.length > 0.97 * points.length / 2, `${sites.length} trees`);
    for (const { x, y, z } of sites) {
      assert.ok(blockAt(x, z));
      assert.equal(y, SIDEWALK_HEIGHT);
      assert.equal(kerbs.nearest(x, z, 0.5), null);
    }
  }
  assert.equal(mapped, 9650);
});

test('palms are the commonest trees, above all along the main roads', async () => {
  const { placeTrees, blockAt, kerbs, groundKindAt } = await load();
  const sites = placeTrees(points, clear), share = (list, ...species) => list.filter((t) => species.includes(t.species)).length / list.length;
  for (const site of sites) {
    assert.ok(site.scale >= 0.4 && site.scale <= 1.25);
    assert.ok(Number.isInteger(site.species) && site.species >= 0 && site.species <= 4);
    assert.ok([0, 1, 2].includes(site.tier));
  }
  const medians = sites.filter((t) => blockAt(t.x, t.z).median), kerbside = sites.filter((t) => kerbs.nearest(t.x, t.z, 3));
  assert.ok(kerbside.length > 2000 && sites.length - kerbside.length > 2000);
  assert.ok(share(sites, DATE_PALM) > 0.5, `${share(sites, DATE_PALM)}`);
  assert.ok(share(medians, DATE_PALM, FAN_PALM) > 0.6, `${share(medians, DATE_PALM, FAN_PALM)}`);
  assert.ok(share(kerbside, DATE_PALM, FAN_PALM) > 0.6, `${share(kerbside, DATE_PALM, FAN_PALM)}`);
  const bare = sites.filter((t) => !kerbs.nearest(t.x, t.z, 3) && groundKindAt(t.x, t.z) === 'dirt');
  assert.ok(share(bare, GHAF) > 0.5, `${share(bare, GHAF)}`);
});

test('neighbours along a road are of one kind and nearly one height', async () => {
  const { placeTrees, kerbs, createSpots } = await load();
  const rows = placeTrees(points, clear).filter((t) => t.tier === 1), spots = createSpots();
  for (const site of rows) spots.add(site.x, site.z, site);
  let alike = 0, pairs = 0;
  for (const site of rows) {
    const { edge } = kerbs.nearest(site.x, site.z, 5);
    for (const { item } of spots.near(site.x, site.z, 14)) {
      // the next one along the same kerb
      if (item === site || Math.abs((item.x - site.x) * edge.nx + (item.z - site.z) * edge.nz) > 1) continue;
      pairs++;
      if (item.species === site.species && Math.abs(item.scale - site.scale) < 0.05) alike++;
    }
  }
  assert.ok(pairs > 3000 && alike / pairs > 0.85, `${alike} of ${pairs}`);
});

test('trees in the paving have a pit, whole on their block', async () => {
  const { placeTrees, blockAt, groundKindAt, kerbs } = await load();
  const sites = placeTrees(points, clear), pits = sites.filter((t) => t.pitRot !== undefined);
  assert.ok(pits.length > sites.length * 0.25 && pits.length < sites.length * 0.6, `${pits.length} pits for ${sites.length} trees`);
  for (const { x, z, pitRot } of pits) {
    const block = blockAt(x, z), cs = Math.cos(pitRot), sn = Math.sin(pitRot);
    assert.ok(!block.median);
    for (const u of [-0.75, 0.75]) for (const v of [-0.75, 0.75]) {
      const px = x + u * cs + v * sn, pz = z - u * sn + v * cs; // as drawn: turned about y
      assert.equal(blockAt(px, pz), block);
      assert.ok([null, 'paved', 'plaza'].includes(groundKindAt(px, pz)));
      assert.ok(!kerbs.nearest(px, pz, 0.05));
    }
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
