const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

// js/travel.js among four made-up areas: north and south touch at z = 1000, north and east at the corner beyond which both lie, the island lies in the sea
const source = readFileSync(join(__dirname, '../js/travel.js'), 'utf8');
const zone = (id, minX, minZ) => ({ id, name: id.toUpperCase(), minX, maxX: minX + 1000, minZ, maxZ: minZ + 1000 });
const north = zone('north', 0, 0), south = zone('south', 0, 1000), east = zone('east', 1000, 900), island = zone('island', 6000, 0), ZONES = [north, south, east, island];
const zoneAt = (x, z) => ZONES.find((b) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) ?? null;
const touching = (area) => (area === north ? [{ zone: south, axis: 'z', at: 1000, from: 0, to: 1000 }, { zone: east, axis: 'x', at: 1000, from: 900, to: 1000 }]
  : area === south ? [{ zone: north, axis: 'z', at: 1000, from: 0, to: 1000 }] : []);

/** The game round a Travel: what happens is noted in `log`, `now` is the clock, `turned` the area the bindings are turned to */
function game({ alone = false, slices = 6 } = {}) {
  const g = { log: [], now: 0, turned: 'north', open: new Set(['north']), most: 1, broken: false, offline: false };
  const note = (...words) => { g.log.push(words.join(' ')); };
  const openArea = (id) => { g.open.add(id); g.most = Math.max(g.most, g.open.size); };
  const world = (id) => ({ id, area: ZONES.find((z) => z.id === id), root: { id }, colliders: [`house in ${id}`], update: (_t, _eye, _camera, lit) => note('update', id, lit), setDetail: (d) => note('detail', id, d.trees) });
  const { Travel, ...rules } = loadModule(source, {
    globals: { performance: { now: () => g.now }, console: { info() {}, warn() {}, error() {} }, setTimeout: (f) => setImmediate(f), clearTimeout: clearImmediate, requestAnimationFrame: (f) => setImmediate(f) },
    imports: {
      './slices.js': loadModule(readFileSync(join(__dirname, '../js/slices.js'), 'utf8'), { globals: { performance: { now: () => g.now } } }),
      './bahrain-geodata.js': {
        AREAS: { zones: ZONES }, areaById: (id) => ZONES.find((z) => z.id === id),
        enterArea: (id) => { assert.ok(g.open.has(id), `${id} is open`); g.turned = id; },
        isOpen: (id) => g.open.has(id),
        fetchArea: async (id, onProgress = () => {}) => { note('fetch', id); if (g.offline) throw new Error('offline'); onProgress(1); return {}; },
        withArea: (id, run) => { const before = g.turned; if (g.open.has(id)) g.turned = id; run(); g.turned = before; }
      },
      './city-config.js': { touching, zoneAt },
      './landmark-modules.js': { loadLandmarkModules: async (id) => [`models of ${id}`] },
      './world.js': {
        STAGES: { data: { share: 0.5, says: 'Unfolding' }, blocks: { share: 0.5, says: 'Building' } },
        layWorld: function* lay(_kit, id, _files, modules) {
          assert.deepEqual([...modules], [`models of ${id}`]);
          yield 'data';
          openArea(id);
          for (let i = 0; i < slices; i++) { g.now += 6; if (g.broken) throw new Error('broken'); yield i === 2 ? 'blocks' : undefined; }
          note('built', id);
          return world(id);
        },
        showWorld: (_kit, w) => note('show', w.id),
        dropWorld: function* drop(_kit, w) { yield; note('drop', w.id); g.open.delete(w.id); },
        abandonWorld: (id) => { note('abandon', id); g.open.delete(id); },
        keepShaders: () => note('keep shaders')
      }
    }
  });
  g.colliders = ['house in north'];
  g.travel = new Travel({
    kit: {}, renderer: {}, world: world('north'), alone,
    prepare: async (root) => note('prepare', root.id), settled: async () => { assert.equal(g.travel.frozen, false, 'frames are drawn'); },
    curtain: { show: (name) => note('curtain', name), progress(share) { assert.ok(share >= 0 && share <= 1); }, hide: () => note('curtain up') },
    on: {
      leave: () => { note('leave'); g.colliders = []; },
      arrive: (w, jumped) => { assert.equal(g.turned, w.id, 'all bindings are turned to it by then'); note('arrive', w.id, jumped); },
      colliders: (worlds) => { g.colliders = [...worlds].flatMap((w) => w.colliders); },
      settle: () => note('settle'), curtain() {}, failed: (area, stay) => note('failed', area.id, stay)
    }
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  /** Some frames of the game with the player at (x, z) */
  g.frames = async (n, x, z, { y = 0, flying = false, speed = 10, going = null } = {}) => {
    for (let i = 0; i < n; i++) {
      g.now += 16;
      g.travel.step({ x, y, z }, flying, speed, going);
      await tick();
    }
    while (g.travel.way) await g.travel.way;
  };
  g.said = () => g.log.splice(0);
  return Object.assign(g, { rules });
}

test('the area next door is built in slices while the game goes on, and takes over without a curtain', async () => {
  const g = game();
  await g.frames(20, 500, -100);
  assert.deepEqual(g.said(), [], 'far from the border nothing happens');
  await g.frames(4, 500, 600);
  assert.equal(g.turned, 'north', 'the game goes on in its own area between the slices');
  assert.ok(g.travel.busy);
  await g.frames(20, 500, 600);
  assert.deepEqual(g.said(), ['fetch south', 'built south', 'prepare south', 'show south']);
  assert.deepEqual([g.travel.here.id, g.turned, g.travel.busy], ['north', 'north', false]);
  assert.deepEqual(g.colliders, ['house in north', 'house in south'], 'one can drive on over there');
  g.travel.update(1, {}, {});
  assert.deepEqual(g.said(), ['update north true', 'update south false'], 'only one of them has the lights');
  // Over the border
  await g.frames(3, 500, 1005);
  assert.equal(g.travel.here.id, 'north', 'a few metres beyond it that does not count yet');
  await g.frames(1, 500, 1012);
  assert.deepEqual(g.said(), ['arrive south false']);
  await g.frames(3, 500, 995);
  assert.equal(g.travel.here.id, 'south', 'nor on the way back');
  await g.frames(1, 500, 985);
  assert.deepEqual(g.said(), ['arrive north false'], 'it was still there');
  // It goes when it is far enough away, and its shaders stay
  await g.frames(1, 500, 1500);
  await g.frames(8, 500, 1990);
  assert.deepEqual(g.said(), ['arrive south false'], 'north is 990 m away');
  await g.frames(8, 500, 2600, { flying: true, y: 400 });
  assert.deepEqual(g.said(), ['keep shaders', 'drop north']);
  assert.deepEqual([[...g.open], g.colliders], [['south'], ['house in south']]);
});

test('where several areas meet, the one the road leads to is built, however near another one is', async () => {
  const g = game(), eastwards = { going: { x: 25, z: 0 }, speed: 25 };
  await g.frames(20, 700, 950);
  assert.deepEqual(g.said(), ['fetch south', 'built south', 'prepare south', 'show south'], 'the nearest one');
  await g.frames(20, 790, 950, eastwards);
  assert.deepEqual(g.said(), [], 'the border is more than eight seconds away');
  await g.frames(20, 850, 950, eastwards);
  assert.deepEqual(g.said(), [], 'for a moment that may be a bend');
  await g.frames(40, 860, 950, eastwards);
  assert.deepEqual(g.said(), ['keep shaders', 'fetch east', 'drop south', 'built east', 'prepare east', 'show east']);
  await g.frames(40, 995, 950);
  assert.deepEqual(g.said(), [], 'nor does it change back when one stops there');
  await g.frames(2, 1012, 950, eastwards);
  assert.deepEqual(g.said(), ['arrive east false'], 'without a curtain');
});

test('who only cuts across the corner of an area does not change into it', async () => {
  const g = game({ alone: true }), going = { x: 20, z: 15 };
  await g.frames(1, 981, 1015, { going });
  await g.frames(1, 994, 1026, { going });
  assert.deepEqual(g.said(), [], 'in the south, but not for a second');
  await g.frames(1, 1006, 1035, { going });
  assert.equal(g.travel.here.id, 'east');
  assert.ok(!g.said().some((s) => /south/i.test(s)));
  // Out of the area and back into it, too; but not on and on along the border
  const h = game({ alone: true });
  await h.frames(1, 500, 1030, { going: { x: 20, z: -15 } });
  assert.deepEqual(h.said(), []);
  await h.frames(1, 500, 1030, { going: { x: 20, z: 0 } });
  assert.equal(h.travel.here.id, 'south');
});

test('back by teleport to the area one has just driven out of, which still stands', async () => {
  const g = game();
  await g.frames(20, 500, 900);
  await g.frames(2, 500, 1011);
  assert.equal(g.travel.here.id, 'south');
  g.said();
  assert.equal(await g.travel.go('north', () => g.log.push('there')), true);
  assert.equal(g.travel.here.id, 'north');
  const said = g.said();
  assert.ok(said.includes('there') && said.includes('arrive north true') && !said.some((s) => /^(fetch|built|failed)/.test(s)), said.join(', '));
  assert.deepEqual(g.colliders, ['house in north']);
  assert.deepEqual([...g.open], ['north'], 'the one left is let go');
});

test('who is faster than that gets a curtain for the rest of it, and goes on where they were', async () => {
  const g = game({ slices: 40 });
  await g.frames(4, 500, 950);
  assert.ok(g.travel.other && !g.travel.other.ready);
  await g.frames(1, 500, 1015);
  assert.deepEqual(g.said(), ['fetch south', 'curtain SOUTH', 'leave', 'keep shaders', 'drop north', 'built south', 'prepare south', 'show south', 'arrive south true', 'settle', 'curtain up']);
  assert.equal(g.travel.frozen, false);
});

test('a phone never holds two areas', async () => {
  const g = game({ alone: true });
  await g.frames(20, 500, 990);
  assert.deepEqual(g.said(), [], 'nothing is built ahead');
  await g.frames(3, 500, 1020);
  assert.deepEqual(g.said(), [], 'and the curtain falls a little later');
  await g.frames(1, 500, 1026);
  assert.deepEqual(g.said(), ['curtain SOUTH', 'fetch south', 'leave', 'keep shaders', 'drop north', 'built south', 'prepare south', 'show south', 'arrive south true', 'settle', 'curtain up']);
  assert.equal(g.most, 1);
  await g.travel.go('island', () => g.log.push('placed'));
  assert.equal(g.most, 1);
  assert.ok(g.said().indexOf('placed') > 0);
  assert.deepEqual([...g.open], ['island']);
});

test('on a bridge over the border a phone does not wait: over there nothing is under it yet', async () => {
  const g = game({ alone: true });
  await g.frames(1, 500, 1015);
  assert.equal(g.travel.here.id, 'north');
  await g.frames(1, 500, 999, { y: 7.4 });
  assert.equal(g.travel.here.id, 'north');
  await g.frames(1, 500, 1002, { y: 7.4 });
  assert.equal(g.travel.here.id, 'south');
});

test('in the helicopter nothing is loaded until it comes down over an area', async () => {
  for (const alone of [false, true]) {
    const g = game({ alone });
    await g.frames(20, 6500, 500, { flying: true, y: 350 });
    assert.deepEqual([g.said(), g.travel.here.id], [[], 'north'], 'high over the island its stand-in will do');
    await g.frames(30, 6500, 500, { flying: true, y: 200 });
    assert.deepEqual(g.said(), alone ? [] : ['fetch island', 'built island', 'prepare island', 'show island']);
    await g.frames(2, 6500, 500, { flying: true, y: 100 });
    assert.equal(g.travel.here.id, 'island');
    assert.equal(g.said().includes('curtain ISLAND'), alone, 'only a phone needs the curtain');
    await g.frames(5, 3500, 500, { flying: true, y: 100 });
    assert.equal(g.travel.here.id, 'island', 'over the sea it stays');
  }
  const low = game({ slices: 60 });
  await low.frames(3, 6500, 500, { flying: true, y: 100 });
  assert.deepEqual([low.said(), low.travel.here.id], [['fetch island'], 'north'], 'a computer goes on building it in the background');
  await low.frames(120, 6500, 500, { flying: true, y: 100 });
  assert.deepEqual([low.said().includes('curtain ISLAND'), low.travel.here.id], [false, 'island']);
});

test('without a connection one stays where one is, and it is not tried again at once', async () => {
  const g = game();
  g.offline = true;
  assert.equal(await g.travel.go('island'), false);
  assert.deepEqual(g.said(), ['curtain ISLAND', 'fetch island', 'failed island true', 'curtain up']);
  assert.deepEqual([[...g.open], g.travel.here.id, g.travel.frozen], [['north'], 'north', false]);
  await g.frames(30, 500, 700);
  assert.deepEqual(g.said(), ['fetch south'], 'once');
  await g.frames(5, 500, 1100);
  assert.deepEqual(g.said(), [], 'nor does every frame over there try');
  g.offline = false;
  g.now += 60000;
  await g.frames(2, 500, 1100);
  assert.equal(g.travel.here.id, 'south');
  assert.equal(await g.travel.go('north'), true, 'by teleport it is tried whatever was before');
});

test('an area that breaks while it is built is put away; without another one the game has to stop', async () => {
  const g = game();
  g.broken = true;
  await g.frames(6, 500, 700);
  assert.deepEqual(g.said(), ['fetch south', 'abandon south']);
  assert.deepEqual([[...g.open], g.travel.other, g.turned], [['north'], null, 'north']);
  await g.travel.go('island');
  assert.ok(g.said().includes('failed island false'));
});

test('two wishes at once are one journey, and one to where one is already is none', async () => {
  const g = game(), first = g.travel.go('island'), second = g.travel.go('south');
  assert.equal(first, second);
  await first;
  assert.equal(g.travel.here.id, 'island');
  g.said();
  let placed = 0;
  assert.equal(await g.travel.go('island', () => placed++), true);
  assert.deepEqual([placed, g.said()], [1, []]);
});
