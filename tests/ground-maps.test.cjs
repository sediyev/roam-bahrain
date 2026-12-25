const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const { areaIndex, finish } = require('./helpers/areas.cjs');

// js/ground-maps.js on a small made-up city, read back the way the texture unit does: bilinear between the cells' middles

const toHalf = (v) => {
  if (v < 0) return 0x8000 + toHalf(-v);
  if (!(v > 0)) return 0;
  const e = Math.floor(Math.log2(v));
  return e < -14 ? Math.round(v * 2 ** 24) : ((e + 15) << 10) + Math.round((v / 2 ** e - 1) * 1024);
};
const fromHalf = (h) => (h >> 15 ? -fromHalf(h & 0x7fff) : h >> 10 ? 2 ** ((h >> 10) - 15) * (1 + (h & 1023) / 1024) : (h & 1023) * 2 ** -24);
class DataTexture {
  constructor(data, width, height, format) { this.image = { data, width, height }; this.channels = format === 'red' ? 1 : 4; }
}
const THREE = {
  DataTexture, DataUtils: { toHalfFloat: toHalf }, LinearFilter: 1, LinearMipmapLinearFilter: 2,
  RGBAFormat: 'rgba', RedFormat: 'red', UnsignedByteType: 'byte', HalfFloatType: 'half'
};

const rect = (minX, maxX, minZ, maxZ) => [{ x: minX, z: minZ }, { x: maxX, z: minZ }, { x: maxX, z: maxZ }, { x: minX, z: maxZ }];
// The first area is land up to x = 700, with the sea beyond; the country goes on to the west and south of it, and has an
// island in the east. A highway of three lanes runs east at z = 200 between two blocks, a side street north at x = 300.
// A second, smaller area lies 5 km to the north-east, all of it land, with one street east at z = -5100
const ZONES = [{ id: 'first', minX: 0, maxX: 1000, minZ: 0, maxZ: 400 }, { id: 'second', minX: 4000, maxX: 4300, minZ: -5200, maxZ: -5000 }];
const areas = {
  first: {
    land: rect(0, 700, 0, 400), blocks: [rect(20, 296, 20, 194), rect(304, 640, 20, 194), rect(20, 640, 206, 380)],
    ROADS: [
      { rank: 0, w: 10.5, oneWay: true, pts: [{ x: 0, z: 200 }, { x: 700, z: 200 }] },
      { rank: 6, w: 7, oneWay: false, pts: [{ x: 300, z: 200 }, { x: 300, z: 0 }] }
    ]
  },
  second: {
    land: rect(4000, 4300, -5200, -5000), blocks: [rect(4010, 4290, -5190, -5105), rect(4010, 4290, -5095, -5010)],
    ROADS: [{ rank: 4, w: 10, oneWay: false, pts: [{ x: 4000, z: -5100 }, { x: 4300, z: -5100 }] }]
  }
};
const polygon = loadModule(readFileSync(join(__dirname, '../js/polygon.js'), 'utf8'));
const boxes = (...list) => Object.fromEntries(['x', 'z', 'w', 'd', 'h', 'turn', 'look'].map((key, k) => [key, Float32Array.from(list, (b) => b[k] || 0)]));
// What is on the maps of an area while it is the loaded one: its own streets and shores, the outlines and buildings of all
const mapsOf = (AREA) => loadModule(readFileSync(join(__dirname, '../js/ground-maps.js'), 'utf8'), { imports: {
  'three/webgpu': THREE,
  './city-config.js': {
    AREA, onZoneBorder: polygon.boxLookups(ZONES).onBorder, GROUND: [{ outer: areas[AREA.id].land, holes: [] }],
    BLOCKS: areas[AREA.id].blocks.map((poly) => ({ poly })), ROADS: areas[AREA.id].ROADS,
    toPolygon: ([outer, ...holes]) => ({ outer, holes })
  },
  './areas-geodata.js': areaIndex(ZONES, {
    far: { first: { count: 1, land: [[areas.first.land]] }, second: { land: [[areas.second.land]] } }, boxes: { count: 1, ...boxes([665, 205, 50, 50, 200]) }
  }),
  './country-geodata.js': { COUNTRY: {
    // (the first is cut along the zone's border from z = 0 to 400; above and below that its edge is a shore)
    land: [[[[-3000, -500], [1.5, -500], [1.5, 0], [1.5, 400], [1.5, 3000], [-3000, 3000]].map(([x, z]) => ({ x, z }))], [[...rect(1200, 1700, 0, 400)]]],
    ...boxes([1300, 200, 20, 20, 8])
  } }
} });
const maps = mapsOf(ZONES[0]), roadMap = finish(maps.roadMap()), shoreMap = finish(maps.shoreMap());

// As mapUV in tsl-materials.js
function reader({ texture: { image: { data, width, height }, channels }, x0, z0, width: w, depth }) {
  const value = (i, j, k) => {
    const v = data[(Math.min(height - 1, Math.max(0, j)) * width + Math.min(width - 1, Math.max(0, i))) * channels + k];
    return data instanceof Uint8Array || Object.prototype.toString.call(data) === '[object Uint8Array]' ? v / 255 : fromHalf(v);
  };
  return (x, z) => Array.from({ length: channels }, (_, k) => {
    const u = ((x - x0) / w) * width - 0.5, v = ((z - z0) / depth) * height - 0.5;
    const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j;
    return (value(i, j, k) * (1 - s) + value(i + 1, j, k) * s) * (1 - t) + (value(i, j + 1, k) * (1 - s) + value(i + 1, j + 1, k) * s) * t;
  });
}
const near = (value, expected, tolerance, message) => assert.ok(Math.abs(value - expected) <= tolerance, `${message}: ${value}, not ${expected}`);

test('the asphalt knows its lanes, its age and the way to the kerb between the cells too', () => {
  const at = reader(roadMap);
  const { KERB, LANES } = maps;
  const lane = (x, z) => at(x, z)[0] * (LANES.most - LANES.least) + LANES.least;
  const kerb = (x, z) => at(x, z)[3] * (KERB.most - KERB.least) + KERB.least;
  // driving east, the right is south: lane 0 starts at the left (north) edge
  for (const x of [101.3, 517.9]) {
    for (const off of [-5, -3.5, -1.2, 0, 2.2, 4.9]) near(lane(x, 200 + off), off / 3.5 + 1.5, 0.05, `lane ${off} m off the middle`);
    for (const off of [2.1, 3.3, 4.6, 5.8]) {
      near(kerb(x, 200 - off), 6 - off, 0.1, 'to the kerb on the left');
      near(kerb(x, 200 + off), 6 - off, 0.1, 'to the kerb on the right');
    }
    assert.ok(kerb(x, 230) <= KERB.least + 0.05, 'on a block');
  }
  const [, tracks, newness] = at(150, 200);
  assert.ok(tracks > 0.5 && newness > 0.5, 'a highway');
  assert.deepEqual(at(300, 100).slice(1, 3), [0, 0], 'a side street: bleached, without tracks');
});

test('the second area has a map of its own, and neither reads beyond its border', () => {
  const map = finish(mapsOf(ZONES[1]).roadMap()), at = reader(map), first = reader(roadMap);
  const { KERB, LANES } = maps;
  assert.deepEqual([map.x0, map.z0, map.width, map.depth], [4000, -5200, 300, 200]);
  for (const [x, off] of [[4050, 3], [4122.3, 2], [4270, -3.5]]) {
    const [lane, tracks, newness, kerb] = at(x, -5100 + off);
    near(lane * (LANES.most - LANES.least) + LANES.least, off / 3.65 + 1, 0.06, 'the lane');
    near(kerb * (KERB.most - KERB.least) + KERB.least, 5 - Math.abs(off), 0.12, 'to the kerb');
    assert.ok(tracks > 0.3 && newness > 0 && newness < 0.2);
  }
  // at the borders the cells beyond are more of the same: the open water of the first zone, the block of the second
  for (const z of [30, 200, 390]) near(first(999.9, z)[3], 1, 1e-9, 'no kerb at the eastern border');
  near(at(4000.1, -5150)[3], at(4001.9, -5150)[3], 0.02, 'the western border');
});

test('the sea knows how far off the shore is, near the city and all over the country', () => {
  const shore = reader(shoreMap), coast = reader(maps.coastMap());
  for (const x of [703, 712, 730]) near(shore(x, 200)[0], x - 700, 1, `${x - 700} m off the quay`);
  near(shore(950, 200)[0], 250, 15, 'between the quay and the island');
  near(shore(1187, 200)[0], 13, 1, 'close to the island');
  assert.equal(shore(300, 200)[0], -40, 'on land');
  assert.equal(shore(1, 200)[0], -40, 'no shore along the border of the zone');
  // The coarse map says the same where the sea is wide
  for (const [x, z] of [[-1000, -2400], [300, -2000], [1450, 1700]]) {
    near(coast(x, z)[0], shore(x, z)[0], shore(x, z)[0] * 0.08 + 30, `both maps at ${x}, ${z}`);
  }
  near(coast(-20000, 10000)[0], Math.hypot(17000, 7000), 900, 'far out');
  // The shores of an area that isn't loaded are on both
  assert.equal(coast(4150, -5100)[0] < 60, true, 'the other area is land');
  const other = reader(finish(mapsOf(ZONES[1]).shoreMap()));
  assert.equal(other(4150, -5100)[0], -40);
  near(other(4310, -5100)[0], 10, 14, 'its own quay');
  near(other(3000, -2700)[0], Math.hypot(1000, 2300), 300, 'the wide sea');
});

test('what stands on the shore is there to be mirrored, the tower brighter than the house', () => {
  const at = reader(shoreMap);
  const [, height, light, built] = at(665, 205), house = at(1300, 200), empty = at(500, 100);
  assert.ok(built > 0.5 && height / built > 150, `a tower of ${height / built} m`);
  assert.ok(house[3] > 0 && house[1] / house[3] < 12 && light > house[2] * 8);
  assert.deepEqual(empty.slice(1), [0, 0, 0]);
});
