import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { GEO, loadArea } from '../js/bahrain-geodata.js';
import { BLOCKS, ZONES, SIDEWALK_HEIGHT, SIGNAL_TIMING, TELEPORT_LOCATIONS, blockAt, groundDistance } from '../js/city-config.js';
import { buildRoadNetwork, curveHeight, edgeHeight, heightOn, linePoint } from '../js/road-network.js';
import { ON_GROUND } from '../js/flyovers.js';

const { loadModule } = createRequire(import.meta.url)('./helpers/module.cjs');
const { placeSignals } = loadModule(readFileSync(new URL('../js/traffic-signals.js', import.meta.url), 'utf8'), {
  imports: {
    'three/webgpu': {}, 'three/tsl': { uniform: () => ({}) }, './street-props.js': {}, './random.js': {},
    './city-config.js': { SIDEWALK_HEIGHT, SIGNAL_TIMING }, './road-network.js': { edgeHeight, linePoint }
  }
});

let network, nodes, edges, paintEdges, crossings, rings, connector, conflicts, curvePoint, onSidewalk, kerbDistance;
const point = { x: 0, z: 0, dx: 0, dz: 0 };
const lanePoint = (e, i, s) => linePoint(e.line, s, e.lanes[i], point);

// The streets driven along and the ways through the junctions, by cell: is there one within r m of (x, z)?
const CELL = 16;
let driven = new Map();
const note = (x, z) => {
  const k = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  if (driven.has(k)) driven.get(k).push(x, z);
  else driven.set(k, [x, z]);
};
function noteDriven() {
  driven = new Map();
  for (const e of edges) {
    for (let i = 0; i < e.lanes.length; i++) for (let s = 0; s <= e.len; s += 3) { lanePoint(e, i, s); note(point.x, point.z); }
    for (const m of e.moves) {
      m.out.forEach((j, i) => {
        if (j < 0) return;
        const c = connector(e, i, m.to, j);
        for (let s = 0; s <= c.len; s += 3) { curvePoint(c, s, point); note(point.x, point.z); }
      });
    }
  }
}

// Every area has a network of its own, and all of this holds for each; where something is counted, for that of Manama
const checks = [];
const inEveryArea = (name, check) => checks.push([name, check]);
let here = null;
async function goTo(zone) {
  if (here === zone) return;
  await loadArea((here = zone).id);
  const sidewalks = BLOCKS.map((block) => ({ minX: block.minX, maxX: block.maxX, minZ: block.minZ, maxZ: block.maxZ,
    polygon: block.poly, curb: true, block }));
  network = buildRoadNetwork(sidewalks, []);
  ({ nodes, edges, paintEdges, crossings, rings, connector, conflicts, curvePoint, onSidewalk, kerbDistance } = network);
  noteDriven();
}

function nearDriven(x, z, r) {
  for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++) {
    for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) {
      const list = driven.get(`${i},${j}`) || [];
      for (let k = 0; k < list.length; k += 2) if (Math.hypot(list[k] - x, list[k + 1] - z) < r) return true;
    }
  }
  return false;
}

// The map's links one gets back out of: over the edge of the map, or round to where one came from. Cars do not turn on the
// spot, so where a street ends, or goes on as a lane too narrow for two of them, there is no traffic
function linksLeadingOn({ minX, maxX, minZ, maxZ }) {
  const { nodes: flat, links } = GEO.roadGraph, ways = [], from = new Map(), into = new Map();
  const put = (map, k, way) => (map.has(k) ? map.get(k).push(way) : map.set(k, [way]));
  const atEdge = (n) => Math.min(flat[n * 2] - minX, maxX - flat[n * 2], flat[n * 2 + 1] - minZ, maxZ - flat[n * 2 + 1]) < 1.5;
  links.forEach(([a, b, , , lanes, dir], link) => {
    if (lanes && dir >= 0) ways.push({ link, a, b });
    if (lanes && dir <= 0) ways.push({ link, a: b, b: a });
  });
  for (const way of ways) { put(from, way.a, way); put(into, way.b, way); }
  const entries = ways.filter((w) => atEdge(w.a)), exits = ways.filter((w) => atEdge(w.b));
  const reach = (start, next) => {
    const seen = new Set([start]);
    for (const way of seen) for (const other of next(way)) seen.add(other);
    return seen;
  };
  // all that can be got to from one of the streets driven on, and got back from
  const [first] = edges.filter((e) => e.ring < 0).sort((p, q) => q.len - p.len), at = linePoint(first.line, first.len / 2, 0, { x: 0, z: 0, dx: 0, dz: 0 });
  let start = null, least = Infinity;
  for (const way of ways) {
    const [, , , , , , inner] = links[way.link], pts = [flat[way.a * 2], flat[way.a * 2 + 1], ...(links[way.link][0] === way.a ? inner : inner.toReversed().flatMap((v, i, l) => (i % 2 ? [v, l[i - 1]] : []))), flat[way.b * 2], flat[way.b * 2 + 1]];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [ax, az, bx, bz] = pts.slice(i, i + 4), l = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / l, uz = (bz - az) / l;
      const t = Math.max(0, Math.min(l, (at.x - ax) * ux + (at.z - az) * uz)), d = Math.hypot(ax + ux * t - at.x, az + uz * t - at.z) + 5 * (1 - ux * at.dx - uz * at.dz);
      if (d < least) { least = d; start = way; }
    }
  }
  const on = reach(start, (w) => [...(from.get(w.b) || []).filter((o) => o.link !== w.link), ...(atEdge(w.b) ? entries : [])]);
  const back = reach(start, (w) => [...(into.get(w.a) || []).filter((o) => o.link !== w.link), ...(atEdge(w.a) ? exits : [])]);
  return new Set([...on].filter((w) => back.has(w)).map((w) => w.link));
}

// Metres of the map's links that take traffic, and how much of that is driven on
function coverage(keep = () => true) {
  const { nodes: flat, links, names } = GEO.roadGraph;
  let all = 0, on = 0;
  for (const [link, [a, b, name, width, lanes, , inner]] of links.entries()) {
    if (!lanes || !keep(names[name] || '', link)) continue;
    const pts = [flat[a * 2], flat[a * 2 + 1], ...inner, flat[b * 2], flat[b * 2 + 1]];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [ax, az, bx, bz] = pts.slice(i, i + 4), l = Math.hypot(bx - ax, bz - az), n = Math.ceil(l / 5);
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        all += l / n;
        if (nearDriven(ax + (bx - ax) * t, az + (bz - az) * t, width / 2 + 0.5)) on += l / n;
      }
    }
  }
  return { all, share: on / all };
}

inEveryArea('traffic drives on all the streets wide enough for it that lead on somewhere, the main roads among them', ({ zone, manama, atLeast }) => {
  const { all, share } = coverage(), leading = linksLeadingOn(zone), open = coverage((_, link) => leading.has(link));
  assert.ok(all > atLeast(200e3), `${(all / 1000).toFixed(1)} km of streets`);
  assert.ok(open.share > 0.95, `${(open.share * 100).toFixed(1)}% of what leads on is driven on`);
  // How much that is, is up to the map: two thirds where most streets are culs-de-sac, or old lanes with a wide end
  assert.ok(open.all > all * 0.62, `${((open.all / all) * 100).toFixed(1)}% of the streets lead on`);
  if (manama || zone.id === 'marassi') assert.ok(share > 0.85, `${(share * 100).toFixed(1)}% driven on`);
  if (manama) for (const [name, least] of [['King Faisal Highway', 0.95], ['Al Fatih Highway', 0.95], ['Government Avenue', 0.95],
    ['Isa Al Kabeer Avenue', 0.85], ['Exhibitions Avenue', 0.95], ['Palace Avenue', 0.95], ['Shaikh Hamad Causeway', 0.95]]) {
    const road = coverage((n) => n.includes(name));
    assert.ok(road.all > 500, `${name} is on the map`);
    assert.ok(road.share > least, `${name}: ${(road.share * 100).toFixed(1)}%`);
  }
});

// (these are not on a street: at the fort's wall, on the race track, at the tree's gate)
const AT_THE_SIGHT = ['fort', 'racetrack', 'treegate'];
inEveryArea('every place to start from has traffic, Bahrain Bay and Reef Island too', ({ zone, manama }) => {
  const places = Object.entries(TELEPORT_LOCATIONS).filter(([id, t]) => t.area === zone.id && !AT_THE_SIGHT.includes(id)).map(([, t]) => t.arrive());
  assert.ok(places.length >= (manama ? 5 : zone.id === 'marassi' ? 2 : 1));
  for (const { name, x, z } of places) assert.ok(nearDriven(x, z, 8), `${name} (${x}, ${z})`);
});

inEveryArea('from everywhere traffic can get everywhere else in its zone, and nowhere outside, and every lane leads somewhere', ({ zone, manama }) => {
  const back = new Map(edges.map((e) => [e, []]));
  const entries = edges.filter((e) => e.entry), exits = edges.filter((e) => e.exit);
  assert.ok(exits.length && exits.every((e) => e.to.outside), 'streets end only at the edge of the map');
  for (const e of edges) for (const m of e.moves) back.get(m.to).push(e);
  const reach = (next) => {
    const seen = new Set([edges[0]]);
    for (const e of seen) for (const f of next(e)) seen.add(f);
    return seen;
  };
  for (const seen of [reach((e) => (e.exit ? entries : e.moves.map((m) => m.to))), reach((e) => (e.entry ? [...back.get(e), ...exits] : back.get(e)))]) {
    assert.equal(seen.size, edges.length);
  }
  // (400 edges in Marassi's 43 km)
  const { length } = manama ? edges.filter((e) => e.name === 'Government Avenue') : edges;
  assert.ok(length > (manama ? 10 : (coverage().all / 1000) * 5), `${zone.name} has a network: ${length}`);
  for (const e of edges) {
    if (!e.exit) e.lanes.forEach((_, i) => assert.ok(e.moves.some((m) => m.out[i] >= 0), `lane ${i} of ${e.name || 'a street'} at ${e.end.x | 0}, ${e.end.z | 0}`));
  }
});

inEveryArea('lanes keep the cars between the kerbs, on streets and through junctions', ({ zone, atLeast }) => {
  let n = 0, tight = 0;
  for (const e of edges) {
    for (let i = 0; i < e.lanes.length; i++) {
      for (let s = 0; s <= e.len; s += 3) {
        lanePoint(e, i, s);
        n++;
        const h = edgeHeight(e, s);
        // (a road that meets the border at an angle ends there with one side before it and the other beyond, on the deck next door)
        if (h > ON_GROUND && (point.x < zone.minX || point.x > zone.maxX || point.z < zone.minZ || point.z > zone.maxZ)) continue;
        if (h > ON_GROUND) { // between the parapets of its own deck
          const deck = network.raised.at(point.x, point.z);
          assert.ok(deck !== null && Math.abs(deck - h) < 0.7, `${e.name || 'a street'} is ${h.toFixed(1)} m high at ${point.x.toFixed(0)}, ${point.z.toFixed(0)}, its deck ${deck}`);
          if (network.raised.room(point.x, point.z, 1) < 0.95) tight++;
          continue;
        }
        assert.ok(!onSidewalk(point.x, point.z), `${e.name || 'a street'} at ${point.x.toFixed(0)}, ${point.z.toFixed(0)}`);
        if (kerbDistance(point.x, point.z, 1) < 0.95) tight++;
      }
    }
  }
  assert.ok(n > atLeast(80000), `${n}`);
  assert.ok(tight < n * 0.003, `${tight} of ${n} places without room for a car (1.9 m)`);
  let ways = 0, grazing = 0;
  for (const e of edges) {
    for (const m of e.moves) {
      m.out.forEach((j, i) => {
        if (j < 0) return;
        const c = connector(e, i, m.to, j);
        ways++;
        let room = 1;
        for (let s = 0; s <= c.len; s += 1) {
          curvePoint(c, s, point);
          if (curveHeight(c, s) > ON_GROUND) {
            const deck = network.raised.at(point.x, point.z);
            assert.ok(deck !== null && Math.abs(deck - curveHeight(c, s)) < 0.7, `the way over the deck at ${point.x.toFixed(0)}, ${point.z.toFixed(0)}: ${curveHeight(c, s).toFixed(1)} m high, the deck ${deck}`);
            room = Math.min(room, network.raised.room(point.x, point.z, 1));
            continue;
          }
          assert.ok(!onSidewalk(point.x, point.z), `the way over ${point.x.toFixed(0)}, ${point.z.toFixed(0)}`);
          room = Math.min(room, kerbDistance(point.x, point.z, 1));
        }
        if (room < 0.9) grazing++;
      });
    }
  }
  assert.ok(ways > atLeast(3000), `${ways}`);
  assert.ok(grazing <= Math.max(4, ways * 0.01), `${grazing} of ${ways} ways graze a kerb`);
});

inEveryArea('the streets\' bends leave a car room to turn (it needs a radius of about 4 m)', () => {
  let lanes = 0, tight = 0;
  const from = {}, to = {};
  for (const e of edges) {
    for (const o of e.lanes) {
      lanes++;
      for (let s = 1.5; s < e.len - 1.5; s += 0.5) {
        linePoint(e.line, s - 1.5, o, from);
        linePoint(e.line, s + 1.5, o, to);
        const bend = Math.abs(Math.atan2(from.dx * to.dz - from.dz * to.dx, from.dx * to.dx + from.dz * to.dz));
        if (Math.hypot(to.x - from.x, to.z - from.z) >= 4 * bend) continue;
        tight++;
        break;
      }
    }
  }
  assert.ok(tight < lanes * 0.006, `${tight} of ${lanes} lanes`);
});

inEveryArea('lanes going different ways do not overlap', () => {
  for (const e of edges) {
    for (let i = 1; i < e.lanes.length; i++) assert.ok(e.lanes[i] - e.lanes[i - 1] > 2.4, `${e.name}: ${e.lanes}`);
    if (e.opposite) assert.ok(e.lanes[0] + e.opposite.lanes[0] > 2.4, `${e.name}: ${e.lanes} / ${e.opposite.lanes}`);
  }
});

// Do two polylines [[x, z], ...] cross?
function cross(a, b) {
  const side = ([x, z], [ax, az], [bx, bz]) => (bx - ax) * (z - az) - (bz - az) * (x - ax);
  return a.slice(1).some((p, i) => b.slice(1).some((q, j) => side(p, b[j], q) * side(a[i], b[j], q) < 0 && side(q, a[i], p) * side(b[j], a[i], p) < 0));
}
/** Where two polylines cross first, or null */
function meeting(a, b) {
  const side = ([x, z], [ax, az], [bx, bz]) => (bx - ax) * (z - az) - (bz - az) * (x - ax);
  for (let i = 0; i + 1 < a.length; i++) for (let j = 0; j + 1 < b.length; j++) {
    const s = side(a[i], b[j], b[j + 1]), t = side(a[i + 1], b[j], b[j + 1]);
    if (s * t < 0 && side(b[j], a[i], a[i + 1]) * side(b[j + 1], a[i], a[i + 1]) < 0) return [0, 1].map((k) => a[i][k] + ((a[i + 1][k] - a[i][k]) * s) / (s - t));
  }
  return null;
}
const centreline = (e) => Array.from(e.line.x, (x, i) => [x, e.line.z[i]]);

inEveryArea('no road runs through another without a junction', ({ manama }) => {
  // (but for the flyovers, which pass well above it)
  let over = 0;
  const lines = edges.filter((e) => !e.opposite || e.id < e.opposite.id).map((e) => {
    const pts = centreline(e), xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
    return { e, pts, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
  });
  for (const [i, a] of lines.entries()) {
    for (const b of lines.slice(i + 1)) {
      if (a.minX > b.maxX || b.minX > a.maxX || a.minZ > b.maxZ || b.minZ > a.maxZ || a.e.street === b.e.street) continue;
      const at = meeting(a.pts, b.pts);
      if (!at) continue;
      const apart = Math.abs(heightOn(a.e.street.profile, ...at) - heightOn(b.e.street.profile, ...at));
      if (apart > 4) { over++; continue; }
      assert.fail(`${a.e.name} / ${b.e.name} at (${at.map(Math.round)}), ${apart.toFixed(1)} m apart`);
    }
  }
  if (manama) assert.ok(over > 20, `${over} times one road passes over another`);
});

inEveryArea('roads arriving side by side keep to their sides across a junction', ({ atLeast }) => {
  // (where they lead to the same roads, one's cars would drive through the other's: a few are left where there is no
  // other way to a road)
  let pairs = 0, across = 0;
  for (const n of nodes) {
    for (const a of n.in) {
      for (const b of n.in) {
        const dir = Math.hypot(a.end.dx, a.end.dz) * Math.hypot(b.end.dx, b.end.dz);
        if (a.id >= b.id || Math.hypot(a.end.x - b.end.x, a.end.z - b.end.z) > 14) continue;
        if ((a.end.dx * b.end.dx + a.end.dz * b.end.dz) / dir < 0.85) continue;
        pairs++;
        const ways = (e) => e.moves.flatMap((m) => m.out.map((j, i) => (j < 0 ? null : { m, j, c: connector(e, i, m.to, j) }))).filter(Boolean);
        const pts = ({ c }) => Array.from({ length: Math.ceil(c.len / 1.5) + 1 }, (_, k) => {
          curvePoint(c, Math.min(c.len, k * 1.5), point);
          return [point.x, point.z];
        });
        if (ways(a).some((p) => ways(b).some((q) => !(p.m.to === q.m.to && p.j === q.j) && cross(pts(p), pts(q))))) across++;
      }
    }
  }
  assert.ok(pairs > atLeast(40), `${pairs} pairs`);
  assert.ok(across <= pairs * 0.1, `${across} of ${pairs} cross`);
});

inEveryArea('lanes too narrow for two cars to pass carry no traffic, but people cross them', ({ manama }) => {
  const narrow = paintEdges.filter((s) => !(s.lanes[0] + s.lanes[1]));
  if (manama) assert.ok(narrow.length > 200, `${narrow.length}`);
  assert.ok(narrow.every((s) => !s.edges && s.w < 6));
  const over = crossings.filter((c) => !c.lanes.length && !c.node);
  if (manama) assert.ok(over.length > 500, `${over.length}`);
  assert.ok(over.every((c) => c.len < 12.5 && !c.marked && !c.signal));
});

// Degrees the way along these edges turns to the left (counterclockwise seen from above, x being east and z south)
function leftTurn(way) {
  let last = null, sum = 0;
  for (const e of way) {
    for (let s = 0; s <= e.len; s += 1) {
      linePoint(e.line, s, 0, point);
      const h = Math.atan2(point.dz, point.dx);
      if (last !== null) sum -= Math.atan2(Math.sin(h - last), Math.cos(h - last));
      last = h;
    }
  }
  return (sum * 180) / Math.PI;
}

inEveryArea('roundabouts are driven round counterclockwise by one lane, and traffic coming onto them gives way', ({ atLeast }) => {
  assert.ok(rings.length >= atLeast(20), `${rings.length} roundabouts`);
  let driven = 0;
  rings.forEach((_, r) => {
    const round = edges.filter((e) => e.ring === r);
    if (!round.length) return;
    driven++;
    // round from one of its edges back to the same one
    if (round.length === 1) { // at the end of a street, for turning round
      assert.ok(leftTurn([round[0]]) > 180, `at ${round[0].start.x | 0}, ${round[0].start.z | 0}`);
      return;
    }
    const way = [round[0]];
    for (let e = round[0]; way.length < 40;) {
      e = e.moves.find((m) => m.to.ring === r)?.to;
      assert.ok(e, 'it goes on round');
      if (e === way[0]) break;
      way.push(e);
    }
    assert.equal(way.length, round.length);
    for (const e of way) {
      assert.equal(e.lanes.length, 1);
      assert.equal(e.signal, false);
    }
    const turned = leftTurn([...way, way[0]]) - leftTurn([way[0]]);
    assert.ok(Math.abs(turned - 360) < 20, `once round to the left (${turned.toFixed(0)} deg)`);
    for (const e of round) {
      for (const f of e.to.in) if (f.ring !== r) assert.ok(f.priority > e.priority, `gives way at ${f.end.x | 0}, ${f.end.z | 0}`);
    }
  });
  assert.ok(driven >= atLeast(20), `${driven} of them driven on`);
});

inEveryArea('the lights of one crossroads are one: cars stop on the way in, never in the middle', ({ atLeast }) => {
  // every signal on the map stands in a junction with lights
  const lit = nodes.filter((n) => n.signal);
  assert.ok(lit.length >= atLeast(30));
  for (const [x, z] of GEO.signals) {
    if (!nearDriven(x, z, 20)) continue;
    const d = Math.min(...lit.map((n) => Math.hypot(n.x - x, n.z - z) - n.reach));
    assert.ok(d < 1, `the signal at ${x}, ${z} is ${d.toFixed(0)} m outside`);
  }
  // and those crossed one after another in one go (stop lines too close for a car in between) change together
  let close = 0;
  for (const e of edges) {
    if (!e.signal || !e.from.signal || e.len > 25) continue;
    for (const f of e.from.in) {
      const m = f.moves.find((q) => q.to === e);
      if (!f.signal || !m || m.turn !== 'S') continue;
      close++;
      assert.equal(f.axisIndex, e.axisIndex, `at ${e.start.x | 0}, ${e.start.z | 0}`);
    }
  }
  // no two streams going straight on over each other on the same green, but where three roads all cross each other: the
  // two phases there are can't part them all (drivers give way to each other then)
  let crossing = 0;
  const odd = new Set();
  for (const n of lit) {
    const cuts = new Map(n.in.map((e) => [e, new Set()]));
    for (const e of n.in) {
      for (const m of e.moves) {
        m.out.forEach((j, i) => {
          if (j < 0 || m.turn !== 'S' || !e.signal) return;
          for (const { c, merges } of conflicts(connector(e, i, m.to, j))) if (!merges && c.move.turn === 'S' && c.edge.signal) cuts.get(e).add(c.edge);
        });
      }
    }
    for (const e of n.in) {
      for (const m of e.moves) {
        m.out.forEach((j, i) => {
          if (j < 0 || m.turn !== 'S' || !e.signal) return;
          for (const { c, merges } of conflicts(connector(e, i, m.to, j))) {
            if (merges || c.move.turn !== 'S' || !c.edge.signal || c.edge === e) continue;
            const across = Math.abs(e.end.dx * c.edge.end.dz - e.end.dz * c.edge.end.dx);
            if (across < 0.7) continue;
            crossing++;
            if (c.edge.axisIndex !== e.axisIndex) continue;
            odd.add(n);
            assert.ok([...cuts.get(e)].some((o) => cuts.get(o).has(c.edge)), `at ${n.x | 0}, ${n.z | 0}`);
          }
        });
      }
    }
  }
  assert.ok(crossing >= atLeast(100), `${crossing}`);
  assert.ok(odd.size <= 3, `${odd.size} such junctions`);
});

inEveryArea('crossings run from kerb to kerb over the roadway, clear of the cars at the stop line', ({ atLeast }) => {
  assert.ok(crossings.filter((c) => c.marked).length >= atLeast(200));
  for (const c of crossings) {
    const at = (s) => [c.ax + c.ux * s, c.az + c.uz * s];
    assert.equal(blockAt(...at(-0.1)), c.a.block);
    assert.equal(blockAt(...at(c.len + 0.1)), c.b.block);
    for (let s = 0.5; s < c.len - 0.4; s += 1) assert.equal(blockAt(...at(s)), null, `at ${at(s).map(Math.round)}`);
  }
  let n = 0, over = 0;
  for (const e of edges) {
    if (!e.crossIn || !(e.signal || e.crossIn.marked)) continue;
    e.lanes.forEach((_, i) => {
      lanePoint(e, i, e.len);
      const c = e.crossIn, off = Math.abs((point.x - c.ax) * c.uz - (point.z - c.az) * c.ux);
      n++;
      if (off < 1.8) over++;
    });
  }
  assert.ok(n >= atLeast(150) && over <= Math.max(1, n * 0.05), `${over} of ${n} stop lines on their crossing`);
});

inEveryArea('the quick kerb index agrees with the exact outlines of the blocks', ({ zone }) => {
  let wrong = 0, inside = 0, seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 40000; k++) {
    const x = zone.minX + random() * (zone.maxX - zone.minX), z = zone.minZ + random() * (zone.maxZ - zone.minZ), block = blockAt(x, z);
    if (block) inside++;
    if (!!block !== onSidewalk(x, z)) wrong++;
  }
  assert.ok(inside > 5000);
  assert.ok(wrong <= 1, `${wrong} differ`);
});

inEveryArea('streets stay out of the sea', () => {
  let n = 0, wet = 0;
  for (const e of edges) {
    for (let s = 0; s <= e.len; s += 6) {
      lanePoint(e, e.lanes.length - 1, s);
      n++;
      if (edgeHeight(e, s) <= ON_GROUND && groundDistance(point.x, point.z) < 0) wet++;
    }
  }
  assert.ok(wet < n * 2e-3, `${wet} of ${n}`);
});

inEveryArea('traffic lights stand on the kerb and face the traffic they are for, showing it its own phase', ({ atLeast }) => {
  const { poles, heads, walks } = placeSignals(network);
  assert.ok(poles.length >= atLeast(250));
  for (const q of poles) {
    assert.ok(blockAt(q.x, q.z), `a pole on the road at ${q.x.toFixed(1)}, ${q.z.toFixed(1)}`);
    assert.ok(kerbDistance(q.x, q.z, 1) > 0.3);
  }
  for (let i = 0; i < poles.length; i++) for (let j = 0; j < i; j++) assert.ok(Math.hypot(poles[i].x - poles[j].x, poles[i].z - poles[j].z) > 0.5);
  const seen = new Set();
  for (const h of heads) {
    assert.equal(h.axis, h.edge.axisIndex);
    // towards the drivers waiting at the line, or, over the road, near it
    lanePoint(h.edge, 0, h.edge.len);
    assert.ok(h.nx * point.dx + h.nz * point.dz < -0.6, `at ${h.x.toFixed(0)}, ${h.z.toFixed(0)}`);
    seen.add(h.edge);
  }
  const approaches = edges.filter((e) => e.signal && e.moves.length);
  assert.ok(approaches.length >= atLeast(150));
  // (a lane for turning in the middle of the road may see those of the lanes beside it)
  const sees = (e) => {
    lanePoint(e, 0, e.len);
    return heads.some((h) => {
      const x = h.x - point.x, z = h.z - point.z, ahead = x * point.dx + z * point.dz, aside = Math.abs(x * point.dz - z * point.dx);
      return h.axis === e.axisIndex && h.nx * point.dx + h.nz * point.dz < -0.6 && ahead > -3 && ahead < 60 && aside < Math.max(10, ahead * 0.7);
    });
  };
  const without = approaches.filter((e) => !seen.has(e) && !sees(e));
  assert.ok(without.length <= Math.max(1, approaches.length * 0.06), `${without.length} of ${approaches.length} without`);
  // people see theirs across the road; it lets them go with the traffic alongside
  assert.ok(walks.length >= atLeast(200));
  for (const { crossing: c, axis, nx, nz } of walks) {
    assert.equal(axis, 1 - c.axisIndex);
    assert.ok(Math.abs(nx * c.ux + nz * c.uz) > 0.99);
  }
});

// A crossroads of two dual carriageways as the map has it: a node wherever two carriageways cross, 16 m apart, each
// with its lights. `turned` by some angle, out of the way of the real kerbs.
test('four carriageways crossing make one junction with two phases', () => {
  for (const turned of [0, 0.6]) {
    const cs = Math.cos(turned), sn = Math.sin(turned);
    const flat = [], links = [], world = (x, z) => [x * cs - z * sn, x * sn + z * cs];
    const node = (x, z) => flat.push(...world(x, z)) / 2 - 1;
    const c = [node(-8, -8), node(8, -8), node(8, 8), node(-8, 8)];
    // westbound at z -8, eastbound at z 8, southbound at x -8, northbound at x 8 (traffic keeps right)
    const road = (list, name) => { for (let i = 0; i + 1 < list.length; i++) links.push([list[i], list[i + 1], name, 9, 2, 1, []]); };
    const ends = { east: [node(200, 8), node(200, -8)], west: [node(-200, -8), node(-200, 8)], north: [node(8, -200), node(-8, -200)], south: [node(-8, 200), node(8, 200)] };
    road([ends.east[1], c[1], c[0], ends.west[0]], 0);
    road([ends.west[1], c[3], c[2], ends.east[0]], 0);
    road([ends.north[1], c[0], c[3], ends.south[0]], 1);
    road([ends.south[1], c[2], c[1], ends.north[0]], 1);
    for (const [a, b] of Object.values(ends)) links.push([a, b, 2, 9, 2, 1, []]); // (turning back at the far ends)
    const signals = c.map((i) => [flat[i * 2], flat[i * 2 + 1]]);
    const small = buildRoadNetwork([], [], { roadGraph: { nodes: flat, links, names: ['Main Road', 'Side Road', ''] }, signals });
    const lit = small.nodes.filter((n) => n.signal);
    assert.equal(lit.length, 1);
    assert.ok(Math.hypot(lit[0].x, lit[0].z) < 1);
    assert.equal(lit[0].in.length, 4);
    for (const e of lit[0].in) {
      assert.deepEqual(new Set(e.moves.map((m) => m.turn).filter((t) => t !== 'U')), new Set('SRL'), `${e.name}: ${e.moves.map((m) => m.turn)}`);
      assert.ok(e.signal);
      const far = Math.hypot(e.end.x, e.end.z);
      assert.ok(far > 12, `the stop line is outside the crossroads (${far.toFixed(1)} m)`);
    }
    const phase = (name) => new Set(lit[0].in.filter((e) => e.name === name).map((e) => e.axisIndex));
    assert.equal(phase('Main Road').size, 1);
    assert.equal(phase('Side Road').size, 1);
    assert.notDeepEqual(phase('Main Road'), phase('Side Road'));
  }
});

for (const zone of ZONES) {
  for (const [name, check] of checks) {
    test(`${name} (${zone.name})`, async () => {
      await goTo(zone);
      const manama = zone.id === 'manama';
      check({ zone, manama, atLeast: (n) => (manama ? n : 0) });
    });
  }
}
