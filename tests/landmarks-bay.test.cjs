const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

// Just enough of three.js to build the landmarks' geometry
const node = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : node), apply: () => node, set: () => true });
const tsl = new Proxy({}, { get: (_, name) => (name === 'Fn' ? () => Object.assign(() => node, { setLayout: () => () => node }) : node) });
class Attribute {
  constructor(array, itemSize) { this.array = Array.isArray(array) ? Float32Array.from(array) : array; this.itemSize = itemSize; }
  get count() { return this.array.length / this.itemSize; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; return this; }
  setIndex(index) { this.index = index; }
  computeBoundingSphere() {}
  computeBoundingBox() {}
}
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const THREE = {
  Vector2: class { constructor(x, y) { this.x = x; this.y = y; } },
  Color: class { setHex(hex) { [this.r, this.g, this.b] = [16, 8, 0].map((s) => ((hex >> s) & 255) / 255); } },
  BufferGeometry: Geometry, Float32BufferAttribute: Attribute, BufferAttribute: Attribute,
  Group: class { constructor() { this.children = []; } add(...c) { this.children.push(...c); } },
  Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material, userData: {}, visible: true, position: { set: (x, y, z) => { this.at = [x, y, z]; } } }); } },
  MeshStandardNodeMaterial: class {}, CanvasTexture: class {},
  ShapeUtils: {
    triangulateShape(ring) { // ears
      const left = ring.map((_, i) => i), out = [];
      const sign = Math.sign(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p.x * q.y - q.x * p.y; }, 0));
      while (left.length > 3) {
        const k = left.findIndex((_, j) => {
          const [a, b, c] = [-1, 0, 1].map((d) => left[(j + d + left.length) % left.length]), [p, q, r] = [ring[a], ring[b], ring[c]];
          return cross(p, q, r) * sign > 0 && left.every((i) => [a, b, c].includes(i) ||
            [cross(p, q, ring[i]), cross(q, r, ring[i]), cross(r, p, ring[i])].some((v) => v * sign < 0));
        });
        assert.ok(k >= 0, 'the outline crosses itself');
        out.push([left[(k - 1 + left.length) % left.length], left[k], left[(k + 1) % left.length]]);
        left.splice(k, 1);
      }
      return [...out, left];
    }
  }
};
const loaded = { 'three/webgpu': THREE, 'three/tsl': tsl, './tsl-materials.js': new Proxy({}, { get: () => node, has: () => true }), './city-config.js': { WATER_LEVEL: -2.2 } };
for (const name of ['random', 'polygon', 'building-collision', 'marassi-shapes', 'landmarks-bay-shapes', 'landmarks-lagoon', 'landmarks-bay']) {
  loaded[`./${name}.js`] = loadModule(readFileSync(join(__dirname, `../js/${name}.js`), 'utf8'), { imports: loaded, filename: name });
}
const { polygonContact } = loaded['./building-collision.js'];
const { buildBayLandmarks, HOTEL, TOWER } = loaded['./landmarks-bay.js'];
const { MUSEUM, THEATRE, COURT } = loaded['./landmarks-lagoon.js'];
const { group, colliders, update } = buildBayLandmarks({ add() {} });
const mesh = (name) => group.children.find((m) => m.name === name);
const blocked = (x, y, z, radius = 0.4) => colliders.some((c) => y > c.minY && y < c.maxY &&
  x > c.minX - radius && x < c.maxX + radius && z > c.minZ - radius && z < c.maxZ + radius && polygonContact(c.polygon, x, z, { radius }, null));
const blockedAt = (plan, u, y, v, radius) => { const { x, z } = plan.at(u, v); return blocked(x, y, z, radius); };

test('a helicopter fits through the gate of the Four Seasons, and nothing else of it stands open', () => {
  for (let u = -60; u <= 60; u += 2) {
    for (const y of [115, 135, 155, 188]) for (const v of [-9, 0, 9]) assert.ok(!blockedAt(HOTEL, u, y, v, 4.5), `${u} m along, ${y} m up`);
  }
  for (const y of [5, 60, 100, 168]) assert.ok(blockedAt(HOTEL, 0, y, 0), `closed at ${y} m`);
  for (const v of [-HOTEL.slab.v, HOTEL.slab.v]) for (const y of [2, 110, 200]) assert.ok(blockedAt(HOTEL, 0, y, v), 'the slabs run all the way up');
  assert.ok(!blockedAt(HOTEL, 0, HOTEL.height + 3, 0));
  for (const v of [-6, 0, 6]) assert.ok(!blockedAt(HOTEL, -25, 1.5, v, 1.2), 'cars pull up under the bronze gate');
});

test('the United Tower turns half round, counter-clockwise on the way up, and its walls keep to its colliders', () => {
  const { array } = mesh('UnitedTower').geometry.attributes.position;
  const floor = TOWER.height / TOWER.floors;
  // The bearing of the outermost corner, taken modulo the quarter turns that look alike, floor by floor
  const bearing = (y) => {
    let far = 0, angle = 0;
    for (let i = 0; i < array.length; i += 3) {
      if (Math.abs(array[i + 1] - y) > 1e-3) continue;
      const r = Math.hypot(array[i], array[i + 2]);
      if (r > far + 1e-6 && r < 27) { far = r; angle = Math.atan2(-array[i + 2], array[i]); } // (y is up, z south: this is as seen from above)
    }
    return angle;
  };
  let turned = 0;
  for (let k = 9; k < TOWER.floors; k++) { // above the car park
    let step = (bearing((k + 1) * floor) - bearing(k * floor)) % (Math.PI / 2);
    if (step > Math.PI / 4) step -= Math.PI / 2;
    if (step < -Math.PI / 4) step += Math.PI / 2;
    if (Math.abs(step) < 0.2) { assert.ok(step > 0, `floor ${k}`); turned += step; }
  }
  assert.ok(turned > Math.PI * 0.55, `${turned} rad`);
  for (let i = 0; i < 360; i += 10) {
    const a = i * Math.PI / 180;
    for (const y of [20, 95, 180]) {
      assert.ok(blocked(TOWER.x + Math.cos(a) * 20, y, TOWER.z + Math.sin(a) * 20), 'solid within the broad sides');
      if (y > 40) assert.ok(!blocked(TOWER.x + Math.cos(a) * 28, y, TOWER.z + Math.sin(a) * 28), 'free beyond the corners');
    }
  }
});

test('one can walk all round under the roof of the theatre, between its columns', () => {
  const { roof } = THEATRE;
  let free = 0, columns = 0;
  for (let u = -roof.u + 1; u < roof.u; u += 0.5) {
    for (const s of [1, -1]) if (blockedAt(THEATRE, u, 1.2, s * (roof.v - 1.2), 0.35)) columns++; else free++;
  }
  assert.equal(columns, 0, 'nothing stands along the edge');
  assert.ok(free > 400);
  // The way from the edge to the glass is open somewhere between any two columns
  for (let v = -18; v <= 18; v += 6) {
    let u = roof.u - 0.5, side = v;
    while (u > 44.5) {
      const next = [0, 0.5, -0.5, 1, -1].map((d) => side + d).find((w) => !blockedAt(THEATRE, u - 0.5, 1.2, w, 0.35));
      assert.notEqual(next, undefined, `stuck at ${u}, ${side}`);
      side = next; u -= 0.5;
    }
  }
  assert.ok(blockedAt(THEATRE, 40, 1.5, 0) && blockedAt(THEATRE, -20, 1.5, 28) && blockedAt(THEATRE, 0, roof.y, -30), 'glass, stone and roof');
  for (const [u, h] of THEATRE.profile.slice(3, -3)) { // the shell above the roof, a hull that rises towards its cut
    assert.ok(blockedAt(THEATRE, u, h - 1, 0) && !blockedAt(THEATRE, u, h + 3.5, 0), `${u} m along`);
  }
  assert.ok(!blockedAt(THEATRE, 50, 8, 0, 1), 'high enough for anyone');
});

test('the museum keeps to its outline on the map and stands open nowhere', async () => {
  const solid = [[-70, 9], [0, 9], [70, 9], [-35, -19], [0.7, -20], [35.7, -20], [17, 31], [-17, -20], [19, -20], [-21, -28.4], [-13.7, -29]];
  for (const [u, v] of solid) assert.ok(blockedAt(MUSEUM, u, 2, v), `${u}, ${v}`);
  for (const [u, v] of [[-60, -8], [60, -8], [-20, 26], [0, -44], [-17, -36], [50, 26], [82, 9]]) assert.ok(!blockedAt(MUSEUM, u, 2, v), `${u}, ${v}`);
  for (const [u, v] of [[-34.9, -18.8], [0.7, -19.9], [35.75, -20.1]]) { // the three halls are of one height, the wing much lower
    assert.ok(blockedAt(MUSEUM, u, MUSEUM.hall - 0.2, v) && !blockedAt(MUSEUM, u, MUSEUM.hall + 0.2, v));
  }
  assert.ok(!blockedAt(MUSEUM, -70, MUSEUM.wing + 0.2, 9));
});

test('one can walk through the court of the museum, between its piers and under its screens, up to the entrance', () => {
  const { door, u, v, bay, bays, deep, pier } = COURT, side = bay * bays;
  for (let at = v + side + deep + 3; at > 20.4; at -= 0.25) for (const y of [0.3, 1.8]) {
    assert.ok(!blockedAt(MUSEUM, door, y, at), `blocked ${at} m out, ${y} m up`);
  }
  assert.ok(blockedAt(MUSEUM, door, 1, 19.4), 'the glass itself is closed');
  for (const row of [v - 0.5, v + side + 0.5]) assert.ok(blockedAt(MUSEUM, u + bay, 1, row), 'a pier');
  assert.ok(blockedAt(MUSEUM, door, 3, v - deep) && blockedAt(MUSEUM, door, 5, v - deep / 2), 'screens and canopy overhead');
  assert.ok(!blockedAt(MUSEUM, door, pier[2] + 0.5, v - deep / 2));
});

test('near and far detail take turns, and the landmarks stay within their budget', () => {
  const kinds = { FourSeasons: HOTEL, UnitedTower: TOWER, NationalMuseum: MUSEUM, NationalTheatre: THEATRE };
  for (const [name, { x, z }] of Object.entries(kinds)) {
    for (const away of [100, 900, 3000]) {
      update(0, { position: { x: x + away, y: 2, z } });
      assert.equal(mesh(`${name}Near`).visible, away === 100, name);
      if (mesh(`${name}Far`)) assert.equal(mesh(`${name}Far`).visible, away !== 100);
      assert.ok(mesh(name).visible);
    }
    assert.ok(mesh(name).userData.shadowStandIn.attributes.position.count > 100, 'its shadow does not depend on the detail');
  }
  assert.equal(new Set(group.children.map((m) => m.material)).size, 1, 'one shader for all');
  let triangles = 0;
  for (const m of group.children) {
    const { position, normal, aFace } = m.geometry.attributes;
    triangles += m.geometry.index.count / 3;
    for (const a of [position, normal, aFace]) assert.ok(a.array.every(Number.isFinite), m.name);
    for (let i = 0; i < normal.array.length; i += 3) assert.ok(Math.abs(Math.hypot(...normal.array.slice(i, i + 3)) - 1) < 1e-3, m.name);
  }
  assert.ok(triangles < 60000, `${triangles} triangles`);
  assert.ok(group.children.length <= 12);
});

test('nothing of them stands in the water or on a road one can drive through', async () => {
  const { GEO } = await import('../js/bahrain-geodata.js');
  const { groundDistance } = await import('../js/city-config.js');
  const low = colliders.filter((c) => c.minY < 3.5);
  for (const c of low) for (const p of c.polygon.outer) assert.ok(groundDistance(p.x, p.z) > 0.3, `${p.x}, ${p.z}`);
  const { nodes, links } = GEO.roadGraph;
  const garage = (n) => Math.hypot(nodes[n * 2] - 110.5, nodes[n * 2 + 1] + 1421.2) < 4; // the car park's way in ends in its wall
  for (const [a, b, , width, , , inner] of links) {
    if (garage(a) || garage(b)) continue;
    const pts = [nodes[a * 2], nodes[a * 2 + 1], ...inner, nodes[b * 2], nodes[b * 2 + 1]];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [ax, az, bx, bz] = pts.slice(i, i + 4), n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
      if (Math.min(...[HOTEL, TOWER, MUSEUM, THEATRE].map(({ x, z }) => Math.hypot(ax - x, az - z))) > 260) continue;
      for (let k = 0; k <= n; k++) for (const y of [1, 4]) assert.ok(!blocked(ax + (bx - ax) * k / n, y, az + (bz - az) * k / n, width / 2), `road at ${ax}, ${az}`);
    }
  }
});

test('every building the map leaves to these models has something standing in its place', async () => {
  const { STYLE } = await import('../js/building-styles.js');
  const fetchURL = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(readFileSync(new URL(String(url))));
  const { REAL_BUILDINGS } = await import('../js/building-geodata.js');
  globalThis.fetch = fetchURL;
  const near = ({ cx, cz }) => [HOTEL, TOWER, MUSEUM, THEATRE].some(({ x, z }) => Math.hypot(cx - x, cz - z) < 200);
  // (none before their rows are in tools/data/bahrain/building-looks.csv)
  for (const b of REAL_BUILDINGS.filter((b) => b.style === STYLE.landmark && near(b))) {
    for (const { outer } of b.polygons) {
      const x = outer.reduce((s, p) => s + p.x, 0) / outer.length, z = outer.reduce((s, p) => s + p.z, 0) / outer.length;
      assert.ok(blocked(x, 1, z, 5) || blocked(x, 2.9, z, 5), `${b.height} m at ${x}, ${z}`); // (of a cabana only roof and back)
    }
  }
});
