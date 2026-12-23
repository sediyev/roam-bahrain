const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const { createPedestrianRoutes } = loadModule(readFileSync(join(__dirname, '../js/pedestrian-routes.js'), 'utf8'));

// Blocks (rectangles [x0, x1, z0, z1]) turned by `angle`, with obstacles standing on them, and crossings between them
// (each at a place x along the road between two of them)
function fixture({ rects, obstacles = [], cross = [], angle = 0, medians = [] }) {
  const cs = Math.cos(angle), sn = Math.sin(angle);
  const world = (x, z) => ({ x: x * cs - z * sn, z: x * sn + z * cs });
  const local = (x, z) => ({ x: x * cs + z * sn, z: -x * sn + z * cs });
  const blocks = rects.map(([x0, x1, z0, z1], i) => ({ // (inside to the right going round it, as the map's are)
    poly: [world(x0, z0), world(x1, z0), world(x1, z1), world(x0, z1)], rect: [x0, x1, z0, z1], median: medians.includes(i)
  }));
  const blockAt = (x, z) => {
    const p = local(x, z);
    return blocks.find(({ rect: [x0, x1, z0, z1] }) => p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1) || null;
  };
  const kerbDistance = (x, z, reach) => {
    const p = local(x, z);
    let best = reach;
    for (const { rect: [x0, x1, z0, z1] } of blocks) {
      const dx = Math.max(x0 - p.x, 0, p.x - x1), dz = Math.max(z0 - p.z, 0, p.z - z1);
      best = Math.min(best, dx || dz ? Math.hypot(dx, dz) : Math.min(p.x - x0, x1 - p.x, p.z - z0, z1 - p.z));
    }
    return best;
  };
  const walkable = (minX, maxX, minZ, maxZ) => {
    const p = local((minX + maxX) / 2, (minZ + maxZ) / 2), hx = (maxX - minX) / 2, hz = (maxZ - minZ) / 2;
    const ex = Math.abs(cs) * hx + Math.abs(sn) * hz, ez = Math.abs(sn) * hx + Math.abs(cs) * hz;
    return !obstacles.some(([x0, x1, z0, z1]) => p.x + ex > x0 && p.x - ex < x1 && p.z + ez > z0 && p.z - ez < z1);
  };
  const crossings = cross.map(([from, to, x]) => {
    const a = world(x, blocks[from].rect[3]), b = world(x, blocks[to].rect[2]), len = Math.hypot(b.x - a.x, b.z - a.z);
    return { ax: a.x, az: a.z, bx: b.x, bz: b.z, len, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len, a: { block: blocks[from] }, b: { block: blocks[to] } };
  });
  const routes = createPedestrianRoutes({ walkable, kerbDistance, crossings }, blocks, blockAt);
  return { routes, blocks, crossings, blockAt, walkable, kerbDistance, world, local };
}

const along = (t, s) => ({ x: t.ax + t.ux * s, z: t.az + t.uz * s });
const sum = (tracks) => tracks.reduce((s, t) => s + t.len, 0);
// Everybody on these tracks is on the block, clear of the kerb and of what stands there
function checkClear(f, block, tracks) {
  for (const t of tracks) {
    for (let s = 0; s <= t.len; s += 0.2) {
      const { x, z } = along(t, s);
      assert.equal(f.blockAt(x, z), block, `(${x.toFixed(1)}, ${z.toFixed(1)}) is on the block`);
      assert.ok(f.kerbDistance(x, z, 1) > 0.29, 'clear of the kerb');
      assert.ok(f.walkable(x - 0.25, x + 0.25, z - 0.25, z + 0.25), 'clear of obstacles');
    }
  }
}
// Follows a way on: each of its tracks begins where the last one ended
function follow(track, dir, path) {
  let at = along(track, dir > 0 ? track.len : 0);
  for (const { track: t, dir: d } of path) {
    const start = along(t, d > 0 ? 0 : t.len);
    assert.ok(Math.hypot(start.x - at.x, start.z - at.z) < 0.02, `no gap (${Math.hypot(start.x - at.x, start.z - at.z).toFixed(2)} m)`);
    at = along(t, d > 0 ? t.len : 0);
  }
  return path[path.length - 1];
}

for (const angle of [0, Math.PI / 6]) {
  test(`people walk right round a block along its kerb (${angle.toFixed(2)})`, () => {
    // a building 4.4 m from the kerb all round
    const f = fixture({ rects: [[0, 200, 0, 60]], obstacles: [[4.4, 195.6, 4.4, 55.6]], angle });
    const tracks = f.routes.around(f.blocks[0]);
    checkClear(f, f.blocks[0], tracks);
    assert.ok(sum(tracks) > 0.95 * 510 && sum(tracks) < 520, `${sum(tracks).toFixed(0)} m round`);
    assert.ok(tracks.length < 24, `in straight stretches (${tracks.length})`);
    // on and on, back to where it began
    let way = { track: tracks[0], dir: 1 }, walked = 0;
    do {
      walked += way.track.len;
      const on = f.routes.links(way.track, way.dir);
      assert.equal(on.length, 1);
      way = follow(way.track, way.dir, on[0]);
    } while (way.track !== tracks[0] && walked < 1000);
    assert.ok(Math.abs(walked - sum(tracks)) < 1e-6, 'all of it');
  });

  test(`people go round what stands on the sidewalk, on either side of it (${angle.toFixed(2)})`, () => {
    const obstacles = [[4.4, 195.6, 4.4, 55.6], [30, 36, 0, 2.3], [56, 62, 1.9, 4.4], [90, 90.4, 0.9, 1.3]];
    const f = fixture({ rects: [[0, 200, 0, 60]], obstacles, angle });
    const tracks = f.routes.around(f.blocks[0]);
    checkClear(f, f.blocks[0], tracks);
    assert.ok(sum(tracks) > 0.95 * 510, 'still all the way round');
    for (const t of tracks) assert.ok(f.routes.links(t, 1).length && f.routes.links(t, -1).length, 'no dead ends');
  });
}

test('a building out to the kerb ends the walk: nobody goes through it or over the road', () => {
  const f = fixture({ rects: [[0, 200, 0, 60]], obstacles: [[80, 120, -0.1, 60.1], [4.4, 195.6, 4.4, 55.6]] });
  const tracks = f.routes.around(f.blocks[0]);
  checkClear(f, f.blocks[0], tracks);
  const ends = tracks.flatMap((t) => [1, -1].filter((dir) => !f.routes.links(t, dir).length));
  assert.equal(ends.length, 4, 'two walks, each with two ends');
  const dead = tracks.find((t) => !f.routes.links(t, 1).length);
  assert.equal(f.routes.next(dead, 1, 500, 0), null);
});

test('crossings lead from one block to the next, on lines square to the road', () => {
  const f = fixture({ rects: [[0, 100, 0, 40], [0, 100, 50, 90]], cross: [[0, 1, 30]], angle: 0.4 });
  const lines = f.routes.across(f.crossings[0]);
  assert.equal(lines.length, 2);
  for (const t of lines) {
    assert.equal(t.node, f.crossings[0]);
    assert.ok(Math.abs(t.len - 14) < 1e-6, '10 m of road and 2 m of sidewalk at both ends');
    for (const dir of [1, -1]) {
      const on = f.routes.links(t, dir);
      assert.equal(on.length, 2, 'either way along the kerb');
      for (const path of on) assert.equal(follow(t, dir, path).track.block, f.blocks[dir > 0 ? 1 : 0]);
    }
  }
  // someone bound for the other block turns onto it, and gets there
  const goal = f.world(30, 85);
  const before = f.routes.around(f.blocks[0]).flatMap((t) => [1, -1].map((dir) => ({ t, dir })))
    .filter(({ t, dir }) => f.routes.links(t, dir).some((path) => path.at(-1).track.node));
  assert.ok(before.length >= 2);
  for (const { t, dir } of before) {
    const path = f.routes.next(t, dir, goal.x, goal.z, (way) => (way.at(-1).track.node ? -10 : 0));
    assert.ok(follow(t, dir, path).track.node);
  }
});

test('over a median, people go straight on to the next carriageway', () => {
  const f = fixture({ rects: [[0, 100, 0, 40], [0, 100, 50, 55], [0, 100, 65, 100]], medians: [1], cross: [[0, 1, 30], [1, 2, 34]] });
  assert.equal(f.routes.around(f.blocks[1]).length, 0, 'nobody strolls along it');
  for (const t of f.routes.across(f.crossings[0])) {
    const [path] = f.routes.links(t, 1);
    const last = follow(t, 1, path);
    assert.equal(last.track.node, f.crossings[1]);
    assert.equal(last.dir, 1);
    assert.equal(last.track.line, t.line, 'keeping to the same side');
  }
});

test('a crossing that ends at a wall is not used', () => {
  const f = fixture({ rects: [[0, 100, 0, 40], [0, 100, 50, 90]], cross: [[0, 1, 30]], obstacles: [[20, 40, 50.5, 90]] });
  assert.equal(f.routes.across(f.crossings[0]).length, 0);
});

test('people are spread evenly round the blocks, on their walks', () => {
  const f = fixture({ rects: [[0, 200, 0, 60]], obstacles: [[80, 120, -0.1, 4.4]] });
  assert.equal(f.routes.spots.length, 13);
  assert.ok(Math.abs(f.routes.spots.reduce((s, o) => s + o.length, 0) - 520) < 1e-6);
  let placed = 0;
  for (const { block, s, x, z } of f.routes.spots) {
    const at = f.routes.trackAt(block, s);
    if (!at) continue;
    placed++;
    const p = along(at.track, at.t);
    assert.ok(Math.hypot(p.x - x, p.z - z) < 4, 'next to the spot');
  }
  assert.ok(placed >= 11 && placed < 13, `all but where the building stands (${placed})`);
});
