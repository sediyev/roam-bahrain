const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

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
// The zone is land up to x = 700, with the sea beyond; the country goes on to the west and south of it, and has an island
// in the east. A highway of three lanes runs east at z = 200 between two blocks, a side street north at x = 300.
const ZONE = { minX: 0, maxX: 1000, minZ: 0, maxZ: 400 };
const land = rect(0, 700, 0, 400);
const blocks = [rect(20, 296, 20, 194), rect(304, 640, 20, 194), rect(20, 640, 206, 380)];
const maps = loadModule(readFileSync(join(__dirname, '../js/ground-maps.js'), 'utf8'), { imports: {
  'three/webgpu': THREE,
  './city-config.js': {
    ZONE, LAND: [{ outer: land, holes: [] }], GROUND: [{ outer: land, holes: [] }],
    BLOCKS: blocks.map((poly) => ({ poly })),
    ROADS: [
      { rank: 0, w: 10.5, oneWay: true, pts: [{ x: 0, z: 200 }, { x: 700, z: 200 }] },
      { rank: 6, w: 7, oneWay: false, pts: [{ x: 300, z: 200 }, { x: 300, z: 0 }] }
    ],
    toPolygon: ([outer, ...holes]) => ({ outer, holes })
  },
  './building-geodata.js': { REAL_BUILDINGS: [{ minX: 640, maxX: 690, minZ: 180, maxZ: 230, height: 200 }] },
  './country-geodata.js': { COUNTRY: {
    land: [[[...rect(-3000, 1.5, -500, 3000)]], [[...rect(1200, 1700, 0, 400)]]],
    x: [1300], z: [200], w: [20], d: [20], h: [8]
  } }
} });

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
  const at = reader(maps.roadMap());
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

test('the sea knows how far off the shore is, near the city and all over the country', () => {
  const shore = reader(maps.shoreMap()), coast = reader(maps.coastMap());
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
});

test('what stands on the shore is there to be mirrored, the tower brighter than the house', () => {
  const at = reader(maps.shoreMap());
  const [, height, light, built] = at(665, 205), house = at(1300, 200), empty = at(500, 100);
  assert.ok(built > 0.5 && height / built > 150, `a tower of ${height / built} m`);
  assert.ok(house[3] > 0 && house[1] / house[3] < 12 && light > house[2] * 8);
  assert.deepEqual(empty.slice(1), [0, 0, 0]);
});
