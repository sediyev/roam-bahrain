import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as data from '../js/bahrain-geodata.js';
import * as city from '../js/city-config.js';
import * as roads from '../js/road-network.js';
import * as placements from '../js/street-placements.js';
import * as polygon from '../js/polygon.js';
import * as random from '../js/random.js';

const { loadModule } = createRequire(import.meta.url)('./helpers/module.cjs');
const { FAR_LANDMARKS, SIDEWALK_HEIGHT, blockAt } = city;
const { linePoint } = roads;
const THREE = { Color: class { constructor(hex) { this.hex = hex; } } };
const load = (name, imports) => loadModule(readFileSync(new URL(`../js/${name}`, import.meta.url), 'utf8'), {
  filename: name, imports: { 'three/webgpu': THREE, 'three/tsl': { uniform: () => ({}) }, './tsl-materials.js': {}, './street-props.js': {}, './random.js': {},
    './area-textures.js': { AreaTexture: class {} }, './bahrain-geodata.js': data, ...imports }
});

// The modules under test see the city as it is when they are loaded, so every area gets them anew
let kerbPaint, paint, signals, arabicDigits, findRoutes, labelOf, placeSigns, signedPlaces, wayOn;
function loadAll() {
  kerbPaint = load('kerb-paint.js', { './city-config.js': city, './street-placements.js': placements, './polygon.js': polygon });
  paint = load('road-paint.js', { './road-network.js': roads, './kerb-paint.js': kerbPaint });
  signals = load('traffic-signals.js', { './city-config.js': city, './road-network.js': roads });
  ({ arabicDigits, findRoutes, labelOf, placeSigns, signedPlaces, wayOn } = load('street-signs.js', {
    './city-config.js': city, './road-network.js': roads, './road-paint.js': paint, './traffic-signals.js': signals, './street-placements.js': placements,
    './random.js': random
  }));
}

let network, poles, signs, count;
const checks = [];
const inEveryArea = (name, check) => checks.push([name, check]);
let here = null;
async function goTo(zone) {
  if (here === zone) return;
  await data.loadArea((here = zone).id);
  loadAll();
  const sidewalks = city.BLOCKS.map((block) => ({ minX: block.minX, maxX: block.maxX, minZ: block.minZ, maxZ: block.maxZ, polygon: block.poly, curb: true, block }));
  network = roads.buildRoadNetwork(sidewalks, []);
  poles = signals.placeSignals(network).poles.map(({ x, z }) => ({ minX: x - 0.12, maxX: x + 0.12, minZ: z - 0.12, maxZ: z + 0.12 }));
  signs = placeSigns(network, { poles });
  count = {};
  for (const { kind } of signs) count[kind] = (count[kind] || 0) + 1;
}

/** The direction of e's traffic abreast of (x, z) and how far to the right of e's line that is */
function abreast(e, x, z) {
  const p = { x: 0, z: 0, dx: 0, dz: 0 };
  let best = Infinity, out = null;
  for (let s = 0; s <= e.len; s += 0.5) {
    linePoint(e.line, s, 0, p);
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < best) { best = d; out = { ...p, s, right: (x - p.x) * -p.dz + (z - p.z) * p.dx }; }
  }
  return out;
}

inEveryArea('there are signs of every kind', (zone, manama) => {
  const least = { panel: 50, flag: 60, names: 500, speed: 60, giveway: 200, stop: 30, noentry: 300, roundabout: 15, keepright: 6, crossing: 60 };
  if (manama) {
    assert.deepEqual(Object.keys(count).sort(), Object.keys(least).sort());
    for (const kind in least) assert.ok(count[kind] > least[kind] && count[kind] < 1500, JSON.stringify(count));
    return;
  }
  if (zone.id === 'marassi') { // a few hundred metres of new streets without a traffic light
    assert.ok(count.panel && count.flag && count.names > 10 && count.giveway > 30 && count.noentry > 50 && count.roundabout, JSON.stringify(count));
  }
  // Every area has what its streets call for
  const { edges, crossings } = network, streets = edges.filter((e) => e.ring < 0 && !e.slip && !e.exit);
  const kilometres = edges.reduce((sum, e) => sum + e.len, 0) / 1000;
  assert.ok(count.panel >= 2 && count.noentry > 5 && count.giveway > kilometres / 5, JSON.stringify(count));
  const plates = new Set(streets.filter((e) => e.rank < 7 && labelOf(e.name)?.en).map((e) => e.name));
  if (plates.size > 5) assert.ok(count.names > plates.size / 4, `${plates.size} named streets: ${JSON.stringify(count)}`);
  const called = {
    roundabout: streets.some((e) => e.to.ring >= 0 && e.len > 100 && e.rank <= 5),
    speed: streets.filter((e) => e.rank <= 3 && e.len > 200).length > 3,
    crossing: crossings.filter((c) => c.marked && !c.signal && c.lanes.some((l) => l.into && l.edge.rank <= 4)).length > 3,
    stop: streets.filter((e) => paint.yieldRule(e) === 'stop').length > 3
  };
  for (const kind in called) if (called[kind]) assert.ok(count[kind], `no ${kind}: ${JSON.stringify(count)}`);
});

inEveryArea('every sign faces the drivers it is for', () => {
  for (const s of signs) {
    if (s.kind === 'names') continue; // (read from all sides)
    const at = abreast(s.edge, s.x, s.z), towards = s.nx * at.dx + s.nz * at.dz;
    // (no entry: those who would drive into the street from its far end)
    assert.ok(s.kind === 'noentry' ? towards > 0.9 : towards < -0.9, `the ${s.kind} at ${s.x.toFixed(0)}, ${s.z.toFixed(0)}: ${towards}`);
    assert.ok(Math.abs(Math.hypot(s.nx, s.nz) - 1) < 1e-6);
    if (['stop', 'giveway', 'speed', 'roundabout', 'crossing', 'panel'].includes(s.kind)) assert.ok(at.right > 0, `the ${s.kind} stands on the right`);
    if (s.kind === 'keepright') assert.ok(at.right < 0, 'on the median');
  }
});

inEveryArea('they stand on the sidewalk, clear of the kerb, the signals and each other', () => {
  const spots = placements.createSpots();
  for (const s of signs) {
    for (const { x, z } of s.posts || [s]) {
      assert.ok(blockAt(x, z), `the ${s.kind} at ${x.toFixed(1)}, ${z.toFixed(1)} stands on the road`);
      assert.ok(network.kerbDistance(x, z, 1) > 0.34);
      for (const c of poles) assert.ok(Math.abs(c.minX - x) + Math.abs(c.minZ - z) > 2, `the ${s.kind} at ${x.toFixed(1)}, ${z.toFixed(1)} hides a signal`);
      assert.equal(spots.near(x, z, 0.7).filter((q) => q.item !== s).length, 0, `two signs at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      spots.add(x, z, s);
    }
    // The ends of a board at the junction are not out over the road, a panel ahead of it is over its own lanes
    if (s.kind === 'flag') for (const u of [-1, 1]) assert.ok(blockAt(s.x + s.nz * u * s.half, s.z - s.nx * u * s.half));
    if (s.kind === 'panel') {
      const over = abreast(s.edge, s.x - s.nz * s.arm, s.z + s.nx * s.arm), { lanes } = s.edge;
      assert.ok(over.right > lanes[0] - 0.6 && over.right < lanes[lanes.length - 1] + 0.6, `the panel at ${s.x.toFixed(0)}, ${s.z.toFixed(0)}`);
    }
  }
});

inEveryArea('nothing built up, no lamp and no tree is run into', () => {
  const [{ x, z }] = signs.filter((s) => s.kind === 'panel');
  const near = (px, pz) => Math.hypot(px - x, pz - z) < 60;
  const walled = { ...network, walkable: (minX, maxX, minZ, maxZ) => !near(minX, minZ) && network.walkable(minX, maxX, minZ, maxZ) };
  const inside = placeSigns(walled, { poles }).filter((s) => Math.hypot(s.x - x, s.z - z) < 59); // (a flag's two posts stand up to a metre from its middle)
  assert.equal(inside.length, 0, inside.map((s) => `${s.kind} ${(60 - Math.hypot(s.x - x, s.z - z)).toFixed(2)} m inside`).join());
  for (const s of placeSigns(network, { poles, trees: [{ x, z }] })) assert.ok(Math.hypot(s.x - x, s.z - z) >= 0.8);
});

inEveryArea('the way on turns towards where the roads lead, not as the crow flies', () => {
  // Eastwards to a crossroads; the place lies straight ahead, but the road ahead is closed and the one there leads off right
  const line = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0), pts = [x0, z0, x1, z1];
    return { id: 0, len, limit: 10, ring: -1, slip: false, rank: 3, moves: [], exit: false,
      line: null, pts, start: { x: x0, z: z0, dx: (x1 - x0) / len, dz: (z1 - z0) / len }, end: { x: x1, z: z1, dx: (x1 - x0) / len, dz: (z1 - z0) / len } };
  };
  const e = line(0, 0, 100, 0), left = line(100, -5, 100, -105), rightWay = line(100, 5, 100, 105), there = line(100, 105, 300, 0);
  const { makeLine } = createRequire(import.meta.url)('./helpers/road-lines.cjs');
  const edges = [e, left, rightWay, there];
  edges.forEach((f, i) => { f.id = i; f.line = makeLine([{ x: f.pts[0], z: f.pts[1] }, { x: f.pts[2], z: f.pts[3] }]); });
  e.moves = [{ to: left }, { to: rightWay }];
  rightWay.moves = [{ to: there }];
  const place = { id: 'shop', x: 300, z: 0, far: false };
  const cost = findRoutes({ edges }, [place]).get(place);
  assert.ok(cost[e.id] > cost[rightWay.id] && cost[rightWay.id] > cost[there.id] && cost[left.id] === Infinity);
  assert.equal(wayOn(e, cost).turn, 'R');
  // ...and to what lies beyond the map, over its edge
  left.exit = true;
  const far = { id: 'far', x: 100, z: -5000, far: true };
  assert.equal(wayOn(e, findRoutes({ edges }, [far]).get(far)).turn, 'L');
});

inEveryArea('the direction signs lead there: who follows the arrow arrives', (zone, manama) => {
  const places = signedPlaces(), byName = new Map(places.map((p) => [p.en, p])), routes = new Map(findRoutes(network, places));
  const offRoad = (e, place) => Math.min(...Array.from({ length: 21 }, (_, i) => {
    const p = linePoint(e.line, (e.len * i) / 20, 0, { x: 0, z: 0, dx: 0, dz: 0 });
    return Math.hypot(p.x - place.x, p.z - place.z);
  }));
  const distances = new Map(), nearest = (place) => {
    if (!distances.has(place)) distances.set(place, Math.min(...network.edges.map((e) => offRoad(e, place))));
    return distances.get(place);
  };
  let followed = 0, sideways = 0, sided = 0;
  for (const s of signs.filter((q) => q.kind === 'panel' || q.kind === 'flag')) {
    for (const { turn, en, ar } of s.rows || [s]) {
      assert.match(ar, /[\u0621-\u064a]/);
      assert.match(en, /^[A-Z]/);
      const place = byName.get(en);
      if (!place) { // a road, which one turns into
        assert.ok(s.edge.moves.some((m) => labelOf(m.to.name)?.en === en), en);
        continue;
      }
      const cost = routes.get(place), way = wayOn(s.edge, cost);
      assert.equal(way.turn, turn, `${en} at ${s.x.toFixed(0)}, ${s.z.toFixed(0)}`);
      let f = way.onto, metres = f.len;
      for (let k = 0; k < 400 && f.moves.length; k++) {
        const next = f.moves.reduce((best, m) => (cost[m.to.id] < cost[best.id] ? m.to : best), f);
        if (next === f) break;
        f = next;
        metres += f.len;
      }
      const away = place.far || place.zone !== city.zoneAt(s.x, s.z);
      if (away) assert.ok(f.exit, `${en}: over the edge of the zone`);
      else assert.ok(offRoad(f, place) < nearest(place) + 40, `${en} from ${s.x.toFixed(0)}, ${s.z.toFixed(0)}`);
      followed++;
      if (turn === 'S' || away) continue;
      // (to what lies ahead or behind, or a long way round, one may turn either way)
      const { x, z, dx, dz } = s.edge.end, across = (place.x - x) * -dz + (place.z - z) * dx, straight = Math.hypot(place.x - x, place.z - z);
      if (Math.abs(across) < 0.34 * straight || metres > 1.7 * straight) continue;
      sided++;
      if ((turn === 'R') === across > 0) sideways++;
    }
  }
  assert.ok(followed > (manama ? 150 : zone.id === 'marassi' ? 5 : 2), `${followed}`);
  assert.ok(sideways >= sided * 0.8, `${sideways} of ${sided} turns lead to the side the place lies on`);
});

inEveryArea('each zone has signs to its own places, and to the important ones beyond it', (zone, manama) => {
  for (const { x, z } of signs) assert.ok(x >= zone.minX && x <= zone.maxX && z >= zone.minZ && z <= zone.maxZ, `a sign at ${x}, ${z}, beyond the border`);
  const here = new Set(signs.flatMap((s) => (s.rows || (s.kind === 'flag' ? [s] : [])).map(({ en }) => en)));
  const places = signedPlaces(), signed = (list) => list.filter(({ en }) => here.has(en)), own = places.filter((p) => p.zone === zone);
  assert.ok(own.length, 'it has places to sign');
  // (Samaheej lies straight on from the junctions of the ring road, which only sign what one turns off for)
  if (zone.id !== 'galali') assert.ok(signed(own).length, `${[...here].join(', ')}: none of its own`);
  assert.ok(signed(places.filter((p) => p.zone !== zone)).length, `${[...here].join(', ')}: none beyond`);
  if (manama) {
    assert.ok(here.has('Financial Harbour') && !here.has('Manama') && !here.has('Marassi Galleria'));
    return;
  }
  assert.ok(here.has('Manama') || here.has('Bahrain Airport'), [...here].join(', '));
  if (zone.id === 'marassi') assert.ok(here.has('Marassi'));
  for (const en of ['Financial Harbour', 'Bab Al Bahrain', 'National Museum', 'Reef Island']) assert.ok(!here.has(en), en);
});

inEveryArea('the street plates name the streets that meet there and run along them', (_zone, manama) => {
  for (const { x, z, plates, edge: { end } } of signs.filter((s) => s.kind === 'names')) {
    assert.equal(plates.length, 2);
    assert.notEqual(plates[0].en + plates[0].ar, plates[1].en + plates[1].ar);
    for (const { en, ar, dx, dz } of plates) {
      assert.ok(ar || en);
      assert.ok(city.nearestRoads(x, z, 45).some(({ road }) => labelOf(road.name).ar === ar), `${en} is nowhere near ${x.toFixed(0)}, ${z.toFixed(0)}`);
      const there = city.nearestRoads(end.x, end.z, 24).filter(({ road }) => labelOf(road.name).ar === ar);
      assert.ok(there.some((r) => Math.abs(r.dx * dx + r.dz * dz) > 0.99), `${en} runs another way at ${x.toFixed(0)}, ${z.toFixed(0)}`);
      assert.ok(Math.abs(Math.hypot(dx, dz) - 1) < 1e-6);
    }
  }
  assert.equal(arabicDigits('طريق 1704'), 'طريق ١٧٠٤');
  if (!manama) return;
  assert.deepEqual({ ...labelOf('Road 1704') }, { en: 'Road 1704', ar: 'طريق ١٧٠٤' });
  assert.equal(labelOf('Shaik Isa Bin Salman Causeway').ar, 'جسر الشيخ عيسى بن سلمان');
  assert.ok(FAR_LANDMARKS.every(({ x, z }) => !city.inZone(x, z)), 'far places are those in no area');
});

inEveryArea('speed limits are what the traffic keeps to, stop and give way where it does', () => {
  for (const s of signs) {
    if (s.kind === 'speed') assert.ok([50, 60, 80].includes(s.value) && Math.abs(s.edge.limit * 3.6 - s.value) < 5.5);
    if (s.kind === 'stop') assert.equal(paint.yieldRule(s.edge), 'stop');
    if (s.kind === 'giveway') assert.ok(s.edge.priority > 0 && !s.edge.signal);
    if (s.kind === 'roundabout') assert.ok(s.edge.to.ring >= 0);
    if (s.kind === 'noentry') assert.ok(!s.edge.opposite);
    if (s.kind === 'crossing') {
      const { ax, az, ux, uz, len, marked, signal } = s.edge.crossIn, t = (s.x - ax) * ux + (s.z - az) * uz;
      const ahead = -((ax + ux * t - s.x) * s.nx + (az + uz * t - s.z) * s.nz);
      assert.ok(marked && !signal && t > -6 && t < len + 6 && ahead > -1.5 && ahead < 14, `the crossing is ${ahead.toFixed(1)} m ahead of its sign`);
    }
  }
});

inEveryArea('kerbs are painted along the main roads, yellow at the junctions, on the faces towards the road', (_zone, manama) => {
  const strips = [];
  kerbPaint.paintKerbs({ quad: (...args) => strips.push(args) }, network, 2);
  let yellow = 0, metres = 0;
  for (const [ax, y, az, bx, , bz, sx, sy, sz, taper, color, period, duty, u0, u1, nx, ny, nz] of strips) {
    const length = Math.hypot(bx - ax, bz - az), x = (ax + bx) / 2, z = (az + bz) / 2, rank = placements.roadNear(x, z, 16).road.rank;
    assert.ok(duty === 2.5 && taper === 1 && Math.abs(u1 - u0 - length) < 1e-6);
    // Wound to face along its normal: side x along
    const dx = (bx - ax) / length, dz = (bz - az) / length, faces = [sy * dz, sz * dx - sx * dz, -sy * dx];
    assert.ok(faces[0] * nx + faces[1] * ny + faces[2] * nz > 0.05);
    if (ny) {
      assert.ok(y > SIDEWALK_HEIGHT && y < SIDEWALK_HEIGHT + 0.012);
      continue;
    }
    assert.ok(!blockAt(x + nx * 0.01, z + nz * 0.01) && blockAt(x - nx * 0.05, z - nz * 0.05), `the kerb at ${x.toFixed(1)}, ${z.toFixed(1)}`);
    metres += length;
    if (color.hex === 0xe0a51c) {
      yellow += length;
      assert.ok(network.nodes.some((n) => (n.signal || n.ring >= 0) && Math.hypot(n.x - x, n.z - z) < 80));
    } else assert.ok(rank <= 4, `rank ${rank} at ${x.toFixed(0)}, ${z.toFixed(0)}`);
  }
  if (!manama) return;
  assert.ok(metres > 60000 && metres < 130000 && yellow > 3000 && yellow < metres * 0.25, `${metres} m, ${yellow} of it yellow`);
});

for (const zone of city.ZONES) {
  for (const [name, check] of checks) {
    test(`${name} (${zone.name})`, async () => {
      await goTo(zone);
      check(zone, zone.id === 'manama');
    });
  }
}
