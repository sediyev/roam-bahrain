import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AIRPORT, CAUSEWAY, CIRCUIT, DECK, GRID, KERB, PAVED, START_LINE, TREE, causewayBridges, causewayHeight, circuitHeight, circuitSurface, course,
  gridSlot, onCourse, sightHeight, treeHeight, unpack
} from '../js/south-map.js';
import { distToSegment, pointInPolygon } from '../js/polygon.js';
import { LapClock, createLapTimer, lapTime } from '../js/lap-timer.js';

const { points, length, step, kerbs } = course();
const at = (s, d = 0) => {
  const p = points[((Math.round(s / step) % points.length) + points.length) % points.length];
  return { x: p.x + p.nx * d, z: p.z + p.nz * d, half: p.half };
};

test('the race track is as long as published, runs clockwise through 15 corners and is 14 to 22 m wide', () => {
  assert.ok(Math.abs(length - 5412) < 15, `${length} m`);
  const round = points.reduce((sum, p) => sum + p.bend * step, 0);
  assert.ok(round > 5.6 && round < 6.6, 'once round to the right');
  assert.equal(kerbs.filter((k) => !k.exit).length, 15);
  for (const { half } of points) assert.ok(half >= 7 && half <= 11);
  for (const p of points) assert.ok(Math.abs(p.bend) < 1 / 16, 'no kink');
});

test('the course keeps clear of the mapped walls and stands and inside its ring', () => {
  const lines = CIRCUIT.walls.map((list) => unpack(CIRCUIT, list)), ring = unpack(CIRCUIT, CIRCUIT.ring);
  for (const p of points) {
    for (const line of lines) {
      for (let i = 0; i + 1 < line.length; i++) {
        assert.ok(distToSegment(p.x, p.z, line[i].x, line[i].z, line[i + 1].x, line[i + 1].z) > p.half + 1.5, `a wall at ${p.x}, ${p.z}`);
      }
    }
    for (const side of [-1, 1]) assert.ok(pointInPolygon(ring, p.x + p.nx * side * (p.half + 2), p.z + p.nz * side * (p.half + 2)));
  }
  for (const list of [...Object.values(CIRCUIT.stands), ...CIRCUIT.hospitality]) {
    const stand = unpack(CIRCUIT, list);
    for (const p of points) assert.ok(!pointInPolygon(stand, p.x, p.z));
  }
});

test('the grid stands behind the start line on the track, facing the first corner', () => {
  for (let n = 0; n < GRID.slots; n++) {
    const slot = gridSlot(n), on = onCourse(slot.x, slot.z);
    assert.equal(circuitSurface(slot.x, slot.z), 'track');
    const behind = START_LINE - on.s;
    assert.ok(((behind + length) % length) > 0 && ((behind + length) % length) < 170, `slot ${n}`);
    const ahead = at(on.s + 30);
    const turn = Math.atan2(ahead.x - slot.x, ahead.z - slot.z) - slot.heading;
    assert.ok(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) < 0.2);
  }
});

test('the circuit has one level ground, kerbs that rise a hand from it, and tells what lies there', () => {
  const kerb = kerbs[0], k = points[(kerb.from + Math.round(kerb.count / 2)) % points.length], over = kerb.side * (k.half + 0.6);
  assert.equal(circuitHeight(k.x, k.z), PAVED + 0.02);
  assert.ok(circuitHeight(k.x + k.nx * over, k.z + k.nz * over) > PAVED + 0.02 + KERB.height * 0.8);
  assert.equal(circuitSurface(k.x + k.nx * over, k.z + k.nz * over), 'kerb');
  assert.equal(circuitHeight(0, 0), null);
  assert.equal(circuitSurface(0, 0), null);
  const pit = at(0, 13.3);
  assert.equal(circuitSurface(pit.x, pit.z), 'pit');
  for (const kind of ['sand', 'grass', 'traps']) assert.ok(CIRCUIT[kind].length);
});

test('the bridges leave the banks at road level and rise without steps', () => {
  const [island, coast] = causewayBridges();
  assert.ok(Math.abs(island.to - island.from - 3334) < 20 && Math.abs(coast.to - coast.from - 934) < 20, 'as long as published, or nearly');
  for (const bridge of [island, coast]) {
    for (const line of bridge.lines) {
      let before = 0;
      for (let x = bridge.from + 0.5; x < bridge.to; x += 5) {
        const i = Math.max(1, line.findIndex((p) => p.x >= x)), a = line[i - 1], b = line[i], z = a.z + (b.z - a.z) * (x - a.x) / (b.x - a.x);
        const y = causewayHeight(x, z);
        assert.ok(Math.abs(y - before) < 5 * 0.03, 'no more than 3 in 100');
        assert.equal(causewayHeight(x, z + 40), null);
        before = y;
      }
      assert.ok(before < 0.05);
    }
  }
  const land = unpack(CAUSEWAY, CAUSEWAY.island);
  assert.ok(Math.min(...land.map((p) => p.x)) <= DECK.border, 'the island reaches the border');
});

test('the Tree of Life stands on top of its mound, inside the wall', () => {
  const top = treeHeight(TREE.x, TREE.z);
  assert.ok(top > TREE.ground + 3);
  for (let a = 0; a < 6.3; a += 0.2) {
    let before = top;
    for (let r = 2; r < 56; r += 2) {
      const y = treeHeight(TREE.x + Math.cos(a) * r, TREE.z + Math.sin(a) * r);
      if (y === null) break;
      assert.ok(Math.abs(y - before) < 2 * 0.2, 'one can walk up');
      before = y;
    }
  }
  assert.equal(treeHeight(TREE.centre.x + TREE.radius + 1, TREE.centre.z), null);
});

test('sightHeight answers for every sight and nowhere else', () => {
  const { x, z } = gridSlot();
  assert.equal(sightHeight(x, z), circuitHeight(x, z));
  assert.equal(sightHeight(TREE.x, TREE.z), treeHeight(TREE.x, TREE.z));
  assert.equal(sightHeight(-22000, 5801), causewayHeight(-22000, 5801));
  assert.equal(sightHeight(5802, -4080), PAVED + 0.02, 'on the runway');
  for (const p of [[0, 0], [7000, -7700], [328, -551], [5400, -3560]]) assert.equal(sightHeight(...p), null);
});

test('the airfield is cut into pieces that cover it once', () => {
  const area = (list) => Math.abs(unpack(AIRPORT, list).reduce((s, p, i, all) => { const q = all[(i + 1) % all.length]; return s + p.x * q.z - q.x * p.z; }, 0) / 2);
  const total = area(AIRPORT.ring), rest = AIRPORT.rest.reduce((s, [outer, ...holes]) => s + area(outer) - holes.reduce((h, hole) => h + area(hole), 0), 0);
  const [a, b] = unpack(AIRPORT, AIRPORT.runway), runway = Math.hypot(b.x - a.x, b.z - a.z) * 60;
  const sum = rest + runway + [...AIRPORT.sand, ...AIRPORT.aprons].reduce((s, list) => s + area(list), 0);
  assert.ok(Math.abs(sum / total - 1) < 0.01, `${sum} of ${total}`);
});

test('a lap counts from the start line, driven all the way round, and no shortcut does', () => {
  const clock = new LapClock(), dt = 0.05, speed = 50;
  let s = START_LINE - 5, result, laps = 0, seconds = 0;
  for (; laps < 1 && seconds < 200; seconds += dt, s += speed * dt) {
    const i = s / step, a = points[Math.floor(i) % points.length], b = points[(Math.floor(i) + 1) % points.length], t = i - Math.floor(i);
    result = clock.step(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, dt);
    if (result.done) laps++;
  }
  assert.ok(Math.abs(result.last - length / speed) < 0.4, `${result.last} s`);
  assert.equal(result.best, result.last);

  // Over the line, to and fro in front of it, and over it again
  const cheat = new LapClock();
  for (const s of [60, 66, 72, 78, 84, 78, 72, 66, 60, 66, 72, 78]) cheat.step(at(s).x, at(s).z, 0.2);
  assert.equal(cheat.laps, 0);
  // A teleport to the last corner doesn't help
  for (const s of [80, 90, length - 30, length - 10, 10, 40, 66, 72, 80]) cheat.step(at(s).x, at(s).z, 0.5);
  assert.equal(cheat.laps, 0);
});

test('lap times read like lap times', () => {
  assert.equal(lapTime(92.347), '1:32.35');
  assert.equal(lapTime(59.999), '1:00.00');
  assert.equal(lapTime(null), '-:--.--');
});

test('the lap times show on the track only, and stay for a moment when the car runs wide', () => {
  const before = globalThis.document;
  globalThis.document = { createElement: () => ({ setAttribute() {}, textContent: '' }) };
  const { element, clock, update } = createLapTimer({ append() {} });
  globalThis.document = before;
  /** Some seconds at one place; whether the times show then */
  const stay = (place, seconds) => {
    for (let t = 0; t < seconds; t += 0.1) update(place, 0.1);
    return !element.hidden;
  };
  const ground = [];
  for (const p of points) for (const d of [-60, -45, 45, 60]) {
    const place = { x: p.x + p.nx * d, z: p.z + p.nz * d };
    if (circuitSurface(place.x, place.z) === 'asphalt') ground.push(place);
  }
  assert.ok(ground.length > 100);
  assert.ok(ground.every((place) => !stay(place, 0.1)), 'not on the paving around the track');

  const wide = [12, 14, 16, 18, 20].map((d) => at(2300, d)).find(({ x, z }) => !['track', 'kerb', 'pit'].includes(circuitSurface(x, z)));
  for (const s of [60, 66, 72, 78]) assert.ok(stay(at(s), 0.1), 'on the track');
  assert.match(element.textContent, /^Lap 0:00\.\d\d  Last -/);
  assert.ok(stay(at(0, 13.3), 0.1), 'in the pit lane');
  assert.ok(stay(wide, 2), 'still there after a slip');
  assert.ok(!stay(wide, 2), 'gone after a while');
  assert.ok(stay(at(2300), 0.1), 'back at once with the track');

  assert.ok(!stay({ x: 0, z: 0 }, 0.1), 'gone at once elsewhere');
  stay(at(2300), 0.1);
  assert.ok(!stay(null, 0.1), 'and on foot');

  // A lap goes on through the sand, but not from far off
  for (const s of [60, 66, 72, 78]) stay(at(s), 0.1);
  stay(at(90, 14), 5);
  assert.ok(clock.lap > 5);
  stay(at(90, 60), 0.1);
  assert.equal(clock.lap, null);
});
