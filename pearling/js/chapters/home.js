import * as THREE from 'three/webgpu';
import { createFleet } from '../boats.js';
import { Fires, branchGeometry, thin } from '../fire.js';
import { groundMaterial } from '../ground.js';
import { Homecoming } from '../homecoming.js';
import { heightAt, shoreX } from '../land.js';
import { lane } from '../lane.js';
import { createPeople } from '../people.js';
import * as goods from '../props.js';
import { PHONE } from '../stage.js';
import { Spray } from '../vessel.js';
import { Masonry, meshOf, roundCollider } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';

// The day the fleet comes home, played as the diver's wife. The sails are called out in the lanes, the women and children gather on the
// beach, burning palm branches are held to the sea, and the song `tawb, tawb, ya bahar` (repent, repent, O sea) asks it to give the men
// back. The song is handed down in Bahrain and in Kuwait, the fire most clearly in Kuwait; how it went from one moment to the next, and
// everybody one meets here, is imagined.

const WEST = -Math.PI / 2, UP = new THREE.Vector3(0, 1, 0), LENS = { focus: 9, blur: 0 }; // (tale.lens: what is behind those one looks at is soft)
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => { const k = clamp(t); return k * k * (3 - 2 * k); }, near = (dt, s) => 1 - Math.exp(-dt / s), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);
/** A place on the beach: `up` metres from the water's edge */
const beach = (z, up) => ({ x: shoreX(z) + up, z });

const FIRE = beach(5, 6.2), HEAP = beach(9.2, 7.4), EDGE = beach(8, -1.5), JOIN = beach(7, 9), DIPS = 3;
const BEAT = 2.6; // rad/s: the time the song is clapped in, by the clock of the sea (as aboard, see sound.js)

// How a branch is held: the right hand (out, up, ahead of the body, m), and how steeply the branch points up (rad)
const HELD = { at: [0.23, 1.17, 0.36], tilt: 1.12 }, TO_FIRE = { at: [0.13, 0.98, 0.52], tilt: 0.02 }, TO_SEA = { at: [0.1, 0.9, 0.55], tilt: -0.62 }, CAST = { at: [0.2, 1.5, 0.5], tilt: 0.5 };

// Her boat's comes in last. out: how far off they are when one first sees them; wait: how near they come before the rite is over
const FLEET = [
  { type: 'jalbut', ...beach(-7, -21), turn: 0.14, out: 205, bend: -24, wait: 58 },
  { type: 'batil', ...beach(25, -25), turn: -0.12, out: 246, bend: 34, wait: 82 },
  { type: 'sambuk', ...beach(9.5, -21), turn: 0.03, out: 290, bend: 12, wait: 104 },
  { type: 'sambuk', x: -96, z: -34, turn: 0.5, out: 262, bend: -26, flag: true, size: 1.08, free: true, pace: 3.0 },
  { type: 'jalbut', x: -112, z: 40, turn: 0.1, out: 300, bend: 40, free: true, pace: 2.9 },
  { type: 'batil', x: -150, z: 4, turn: 0.2, out: 330, bend: -20, free: true, pace: 2.8 },
  { type: 'sambuk', x: -176, z: -74, turn: 0.4, out: 330, bend: -50, free: true, pace: 2.7 },
  { type: 'jalbut', x: -204, z: 82, turn: 0, out: 330, bend: 60, free: true, pace: 2.7 }
].slice(0, PHONE ? 7 : 8);
const [FIRST, THIRD, HIS] = [0, 1, 2];

export async function create(tale) {
  const { walker, camera, hud, input, sea, sky } = tale, group = new THREE.Group(), material = periodMaterial(), town = await tale.town();
  const cast = [], who = {}, colliders = [...town.colliders];
  const add = (id, outfit, seed, place, facing, more = {}) => { who[id] = cast.length; cast.push({ outfit, seed, pose: 'stand', x: place.x, z: place.z, facing, ...more }); };

  // Women with fire along the water, those who sing behind them, the old ones on a mat, and children everywhere
  // (three of them have gone in up to their ankles, where she sees them against the light)
  const row = [[-6.2, 0.4], [-1.8, 0.7], [2.9, -5.2], [5.7, -2.6], [11.2, -3.4], [15.4, 0.5], [19.6, 0.8]].map(([z, up], i) => ({ id: `fire${i}`, at: beach(z, up) }));
  row.forEach(({ id, at }, i) => add(id, 'shorewoman', 1201 + i * 3, at, WEST + 0.12 * Math.sin(i * 2.1)));
  const choir = [[-9.6, 3.4], [-6.2, 3.0], [-3.0, 3.9], [0.4, 3.5], [12.4, 4.3], [15.2, 3.4], [18.4, 4.2], [21.8, 3.0]];
  choir.forEach(([z, up], i) => add(`sings${i}`, i === 5 ? 'woman' : 'shorewoman', 1241 + i * 5, beach(z, up), WEST + 0.2 * Math.sin(i * 1.7)));
  add('old0', 'shorewoman', 1291, beach(12.2, 9.6), WEST + 0.2, { pose: 'crossLegged' });
  add('old1', 'woman', 1292, beach(13.4, 9.9), WEST - 0.1, { pose: 'crossLegged' });
  [[2.9, 5.2, 'boy', 0.62], [3.6, 9.4, 'girl', 0.7], [10.8, 2.0, 'boy', 0.72], [14.4, 1.7, 'girl', 0.6], [-2.6, 1.9, 'boy', 0.66], [17.6, 6.4, 'girl', 0.74]].forEach(([z, up, outfit, size], i) => add(`child${i}`, outfit, 1301 + i, beach(z, up), WEST + 0.5 * Math.sin(i * 2.7), { size }));
  // Those who wait for the first boat: a mother, a wife and a child
  add('wait0', 'shorewoman', 1321, beach(-13.6, 1.5), WEST + 0.1);
  add('wait1', 'elder', 1323, beach(-14.6, 2.1), WEST + 0.2);
  add('wait2', 'girl', 1324, beach(-12.9, 1.9), WEST, { size: 0.64 });
  // They come down the lane with her: her daughter, the boy who shouted, neighbours
  const from = lane.at(33, 0.3), down = (s, side) => lane.at(s, side);
  add('daughter', 'girl', 1359, down(32, 1.0), WEST, { size: 0.66 });
  add('caller', 'boy', 1331, down(17, 0.5), Math.PI / 2, { size: 0.7 });
  add('near0', 'shorewoman', 1333, down(27.5, -0.8), WEST);
  add('near1', 'shorewoman', 1336, down(24, 0.9), WEST);
  add('near2', 'boy', 1337, down(25.4, -0.2), WEST, { size: 0.6 });
  // The men of the three boats, out of sight until they jump into the water; he is the last
  const crews = [[FIRST, 4], [THIRD, 4], [HIS, 4]].flatMap(([boat, n]) => Array.from({ length: n }, (_, i) => ({ id: `man${boat}${i}`, boat, i })));
  for (const { id, boat, i } of crews) add(id, ['diver', 'boatman', 'diver', 'porter'][i], 1351 + boat * 7 + i, FLEET[boat], Math.PI / 2, i % 2 ? { load: 'bundle', bears: true } : {});
  add('he', 'player', 1912, FLEET[HIS], Math.PI / 2);

  await tale.step('Gathering on the beach');
  const crowd = createPeople(cast, { heightAt, material, outfit: 'wife' }), person = (id) => crowd.people[who[id]], he = person('he'), daughter = person('daughter');
  for (const { id } of crews) { const p = person(id); p.hidden = true; if (!p.role.bears) p.rig.manner = 'hang'; }
  he.hidden = true;

  await tale.step('Laying the fire');
  // What the beach keeps when the boats are gone
  const shore = new Masonry({ x: -8, z: 5 }), put = (make, place, options, r = 0) => {
    make(shore, { ...place, y: heightAt(place.x, place.z), turn: options.turn || 0 }, options);
    if (r) colliders.push(roundCollider(place.x, place.z, r, heightAt(place.x, place.z) - 0.5, heightAt(place.x, place.z) + 1));
  };
  put(goods.mat, beach(12.8, 9.8), { w: 2.6, d: 1.7, turn: 1.4, seed: 61 });
  put(goods.nets, beach(-13, 12), { turn: 0.6, seed: 23 }, 0.8);
  put(goods.shells, beach(-33, 6), { r: 2.1, h: 0.6, seed: 21 }, 1.5);
  put(goods.shells, beach(25, 9), { r: 1.5, h: 0.42, seed: 22 }, 1.0);
  put(goods.poles, beach(-24, 13), { n: 14, length: 3.6, turn: 1.4, seed: 20 }, 0.9);
  put(goods.hut, beach(36, 16), { w: 4.4, d: 3.2, turn: -1.2, seed: 38 }, 2.2);
  put(goods.hut, beach(-46, 17), { w: 5, d: 3.2, turn: -1.7, seed: 39 }, 2.4);
  for (const [z, up, h] of [[15.6, 9.2, 0.62], [16.3, 9.8, 0.55]]) put(goods.jar, beach(z, up), { h, seed: 31 + up }, 0.3);
  put(goods.basket, beach(14.9, 10.4), { r: 0.32, h: 0.24, fill: 'dates', seed: 37 }, 0.3);
  put(goods.firewood, { x: FIRE.x + 2.5, z: FIRE.z - 1.9 }, { turn: 0.7, seed: 6 }, 0.55);
  const things = meshOf(shore, material, 'Shore'), small = createFleet([
    { type: 'mashuwah', ...beach(31, 2.6), turn: Math.PI - 0.4, state: 'beached', sail: 'none', seed: 2 }, { type: 'mashuwah', ...beach(-20, 3), turn: Math.PI + 0.3, state: 'beached', sail: 'none', seed: 12 }
  ], { heightAt, material });
  colliders.push(...small.colliders, roundCollider(FIRE.x, FIRE.z, 0.75, 0, 3));

  await tale.step('Bringing in the fleet');
  const boats = new Homecoming(FLEET, periodMaterial({ moving: true })), spray = new Spray(PHONE ? 40 : 72);

  // Fire: the one on the beach, a branch in every hand that has one, and hers
  const fires = new Fires({ fires: 11, lamps: PHONE ? 2 : 3, sparks: PHONE ? 46 : 80, smoke: PHONE ? 26 : 40 }), at3 = (p, up) => new THREE.Vector3(p.x, heightAt(p.x, p.z) + up, p.z);
  const hearth = fires.add({ at: at3(FIRE, 0.12), high: 1.05, wide: 0.36, strong: 0.8, tongues: 9, lamp: 30 });
  const torches = row.map(() => Object.assign(fires.add({ high: 0.44, wide: 0.17, tongues: 4, smokes: 0.5 }), { along: new THREE.Vector3(0, 1, 0) }));
  const hers = Object.assign(fires.add({ high: 0.5, wide: 0.19, tongues: 5, lamp: 9 }), { along: new THREE.Vector3(0, 1, 0) });
  const line = fires.add({ at: at3(beach(-2, 0.3), 1.7), high: 0.1, tongues: 0, smokes: 0, lamp: 16 }); // (what the row of branches gives together)
  fires.lamps[0].fire = hearth;
  fires.lamps[1].fire = hers;
  if (fires.lamps[2]) fires.lamps[2].fire = line;
  const heap = 9, branches = new THREE.InstancedMesh(branchGeometry(), material, row.length + 1 + heap);
  Object.assign(branches, { name: 'Branches', frustumCulled: false, castShadow: true, receiveShadow: true });
  branches.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _d = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), NONE = new THREE.Matrix4().makeScale(0, 0, 0);
  const lay = (i, foot, way, size = 1) => branches.setMatrixAt(i, _m.compose(foot, _q.setFromUnitVectors(UP, way), _s.setScalar(size)));
  for (let i = 0; i < heap; i++) {
    const a = 0.5 + 0.33 * Math.sin(i * 2.3) + (i % 2) * 0.35, p = { x: HEAP.x + 0.35 * Math.sin(i * 1.9), z: HEAP.z - 0.55 + 0.3 * Math.cos(i * 2.9) };
    lay(row.length + 1 + i, at3(p, 0.03 + 0.035 * i), _d.set(Math.sin(a) * 0.98, 0.05 + 0.03 * Math.sin(i * 5), Math.cos(a) * 0.98).normalize());
  }
  thin(spray.mesh.material); // (against the bright water its squares would show)
  group.add(crowd.group, things, small.group, boats.group, spray.mesh, fires.group, branches);

  // --- Who goes where --------------------------------------------------------------------------------------------------------------
  /** Sends somebody along points ({ x, z }), `speed` m/s on dry sand, after `wait` s; then() when they are there */
  // Whoever stands in the water is mirrored in it (sea.js draws them there, dark against the evening)
  const seenIn = Array.from({ length: 8 }, () => ({ x: 0, z: 0, wide: 0.36, high: 1.6, color: new THREE.Color() })), mirrored = [], DARK = [[0.07, 0.036, 0.04], [0.042, 0.03, 0.045], [0.11, 0.03, 0.026], [0.06, 0.05, 0.055]];
  const intoWater = () => {
    mirrored.length = 0;
    const add = (x, z, high, tone) => {
      if (mirrored.length >= seenIn.length || heightAt(x, z) > 0.06 || Math.hypot(x - camera.position.x, z - camera.position.z) > 32) return;
      const f = seenIn[mirrored.length], [r, g, b] = DARK[tone % 4], k = 1 - 0.55 * sun;
      f.x = x; f.z = z; f.wide = high * 0.21; f.high = high + Math.min(0, heightAt(x, z)); f.color.setRGB(r * k, g * k, b * k); mirrored.push(f);
    };
    add(walker.x, walker.z, 1.6, 2);
    for (let i = 0; i < crowd.people.length; i++) {
      const p = crowd.people[i], depth = -heightAt(p.x, p.z);
      if (depth > 0) p.wet = Math.max(p.wet, (depth + 0.16) / 1.7); // (who only stands there is wet as well, a hand higher than the water)
      if (!p.hidden) add(p.x, p.z, 1.62 * (p.role.size || 1), i);
    }
    tale.sea.setFigures(mirrored);
  };
  const send = (p, points, { speed = 1.2, wait = 0, then = null } = {}) => { p.goes = { points, i: 0, speed, wait, then }; };
  const turnTo = (p, to, dt, slow = 0.25) => { p.facing += wrap(to - p.facing) * near(dt, slow); };
  const KEEPS = [3, 4, 1]; // (these hold up their branches for the boats when the others have thrown theirs)
  const going = (dt) => {
    for (const p of crowd.people) {
      const g = p.goes;
      if (!g) { if (p.turns !== undefined) turnTo(p, p.turns, dt, 0.5); continue; }
      if ((g.wait -= dt) > 0) continue;
      if (p.hidden) { p.hidden = false; p.fresh = 0; g.first?.(); }
      const to = g.points[g.i], dx = to.x - p.x, dz = to.z - p.z, d = Math.hypot(dx, dz), depth = Math.max(0, -heightAt(p.x, p.z)), pace = g.speed * (1 - 0.42 * clamp(depth / 0.8));
      p.wet = Math.max(p.wet, depth / 1.7); // (what the sea has reached stays wet)
      if (d < 0.12) { if (++g.i >= g.points.length) { p.goes = null; g.then?.(); } continue; }
      const step = Math.min(d, pace * dt);
      p.x += dx / d * step;
      p.z += dz / d * step;
      turnTo(p, Math.atan2(dx, dz), dt, 0.18);
      // Water flies up round the legs of who wades
      if (depth > 0.12 && Math.random() < dt * 5) spray.throw(p.x + (Math.random() - 0.5) * 0.4, 0.05, p.z + (Math.random() - 0.5) * 0.4, dx / d * 0.7, 1.1 + Math.random() * 0.8, dz / d * 0.7, 0.35 + Math.random() * 0.3);
    }
  };
  /** Over the side of the boat into the sea */
  const jump = (p, boat, i) => {
    const s = boats.spot(boat, 1.6 - i * 1.25, (i % 2 ? 1 : -1) * (boat.wide / 2 + 0.55), 0);
    p.x = s.x;
    p.z = s.z;
    p.facing = boat.home.turn + Math.PI / 2;
    let up = 1.5;
    p.ground = (x, z) => heightAt(x, z) + up;
    p.falls = (dt) => {
      up = Math.max(0, up - dt * 3.6);
      if (up > 0) return;
      p.falls = null;
      p.ground = heightAt;
      for (let k = 0; k < 9; k++) spray.throw(p.x + (Math.random() - 0.5) * 0.6, 0.05, p.z + (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 1.6, 1.8 + Math.random() * 1.6, (Math.random() - 0.5) * 1.6, 0.6 + Math.random() * 0.5);
      tale.sound?.cue('splash', { at: new THREE.Vector3(p.x, 0, p.z), strength: 1 });
    };
  };
  /** A man goes ashore to those who wait for him, and they to him: they stop an arm's length apart, his hand on his heart */
  const comesTo = (id, boat, i, others, wait) => {
    const p = person(id), to = others.map(person), meet = beach(to[0].z, 0.2 + 0.5 * (i % 2)), start = boats.boats[boat];
    send(p, [beach((to[0].z + start.z) / 2, -7), { x: meet.x - 0.6, z: meet.z }], {
      speed: 1.25, wait,
      then: () => {
        p.other = to[0];
        p.turns = bearing(p, to[0]);
        if (!p.role.bears) p.rig.manner = 'breast';
      }
    });
    p.goes.first = () => jump(p, start, i);
    to.forEach((w, k) => send(w, [{ x: meet.x + 0.62 + k * 0.5, z: meet.z + k * 0.75 }], { speed: w.role.size ? 2.0 : 0.9, wait: wait + 9.5 + k * 0.8, then: () => { w.other = p; w.turns = bearing(w, p); if (!w.role.size) { w.rig.hold = null; w.rig.manner = 'breast'; } } }));
  };

  // --- What her hand does ------------------------------------------------------------------------------------------------------------
  const pose = { at: [...HELD.at], tilt: HELD.tilt }, hold = [null, { at: pose.at, elbow: [1, -0.75, -0.25] }], hand = new THREE.Vector3(), way = new THREE.Vector3(), tip = new THREE.Vector3();
  const toward = (goal, k) => { for (let i = 0; i < 3; i++) pose.at[i] += (goal.at[i] - pose.at[i]) * k; pose.tilt += (goal.tilt - pose.tilt) * k; };
  const direction = (yaw, tilt, out) => out.set(Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt));
  /** A branch in somebody's right hand, and the fire at its end */
  const carried = (i, rig, tilt, fire, size) => {
    rig.handAt(1, hand);
    direction(rig.yaw + 0.05, tilt, way);
    lay(i, _p.copy(hand).addScaledVector(way, -0.34 * size), way, size);
    fire.at.copy(hand).addScaledVector(way, 0.86 * size);
    fire.along.copy(way);
  };
  // Those of the others: they dip when a wave comes, one after the other, and throw what is left of them into the sea at the end
  const bearers = row.map(({ id }, i) => ({ p: person(id), at: [...HELD.at], tilt: HELD.tilt, own: i * 0.45 + (i % 3) * 0.3, lit: 0, done: 0, flies: null }));
  for (const b of bearers) b.p.rig.hold = [null, { at: b.at, elbow: [1, -0.75, -0.25] }];
  const thrown = (from, way, speed) => ({ p: from.clone(), way: way.clone(), v: new THREE.Vector3(way.x * speed, 2.0, way.z * speed), t: 0, wet: false });
  const flying = (f, i, fire, size, dt) => {
    f.t += dt;
    if (!f.wet) {
      f.v.y -= 9.8 * dt;
      f.p.addScaledVector(f.v, dt);
      f.way.y -= 1.5 * dt;
      f.way.normalize();
      if (f.p.y < 0.03) { f.wet = true; f.at = f.t; f.p.y = 0.03; fires.steam(f.p, 1.6); tale.sound?.cue('hiss', { at: f.p }); }
    } else {
      f.way.y *= Math.exp(-dt * 5);
      f.p.x += 0.1 * dt;
      f.p.y = 0.03 + 0.02 * Math.sin(f.t * 2 + i);
      fire.strong = Math.max(0, fire.strong - dt / 5);
    }
    lay(i, _p.copy(f.p).addScaledVector(f.way, -1.0 * size), f.way.normalize(), size);
    fire.at.copy(f.p).addScaledVector(f.way, 0.1);
    fire.along.copy(f.way);
  };

  // --- The story ----------------------------------------------------------------------------------------------------------------------
  let step = 'call', t = 0, all = 0, sun = 0, sunTo = 0.1, dips = 0, act = null, hisses = 0, own = null, looked = -1, gaze = 0, begun = false, dark = false, met = 0, still = 0, free = 0;
  const said = new Set(), queue = [], target = new THREE.Vector3(), seen = new THREE.Vector3();
  /** Says something once, after what is being said; now: at once, instead of it */
  const tell = (id, text, now = false) => {
    if (said.has(id)) return;
    said.add(id);
    if (now) { queue.length = 0; free = 0; }
    queue.push(text);
  };
  const talk = (dt) => {
    free -= dt;
    if (free > 0 || !queue.length || hud.reading) return;
    const text = queue.shift(), seconds = 2.8 + text.length * 0.052;
    hud.say(text, seconds);
    free = seconds + 0.4;
  };
  const go = (next) => { step = next; t = 0; hud.offer(''); };
  const mark = (place, up, word) => hud.mark(at3(place, up), word);
  const by = (place, r) => Math.hypot(walker.x - place.x, walker.z - place.z) < r;
  /** Turns her, and the view with her, unless somebody looks round */
  const face = (to, dt) => {
    if (walker.speed > 0.15 || walker.auto) return;
    walker.heading += wrap(to - walker.heading) * near(dt, 0.4);
    if (walker.calm > 0.5) { walker.yaw += wrap(to - walker.yaw) * near(dt, 0.8); walker.pitch += (-0.05 - walker.pitch) * near(dt, 1); }
  };

  // Where she looks for him, one after the other: a boat, those who come ashore, and at last his boat
  const LOOKS = [
    { at: () => boats.spot(boats.boats[FIRST], 0, 0, 2.4, seen), fov: 30, ready: () => boats.boats[FIRST].down > 0.15, text: 'The first boat lets its sail down. You know every sail of this shore, and it is not his.' },
    { at: () => seen.copy(person(`man${FIRST}0`).rig.headAt), fov: 24, ready: () => !person(`man${FIRST}2`).hidden, text: 'Men jump into the sea and wade ashore with their bundles. You look from face to face. Not he.' },
    { at: () => boats.spot(boats.boats[THIRD], 0, 0, 2.2, seen), fov: 28, ready: () => boats.boats[THIRD].down > 0.5, text: 'The second boat. They have grown thin, and burnt black by the sun. He is not among them.' },
    { at: () => seen.copy(person('wait0').rig.headAt), fov: 22, ready: () => boats.boats[HIS].left < 9, text: 'The first boat is empty now. One family has waited longer than all the others. Nobody has told them yet.' }
  ];

  // Now and then the picture is taken from elsewhere: along the water to the women with the fire, and across the two who have found each other
  const SHOTS = {
    row: { eye: () => _s3.set(walker.x - 3.9, 1.05, walker.z - 3.4), at: () => _t3.set(walker.x + 1.2, 1.28, walker.z + 1.0), fov: 56 },
    pair: {
      // From behind his shoulder: her face, and on the beach the fires and the families
      eye: () => { const dx = he.x - walker.x, dz = he.z - walker.z, d = Math.hypot(dx, dz) || 1, e = dx > 0 ? 1 : -1; return _s3.set((he.x + walker.x) / 2 + dx / d * 1.7 + dz / d * 3.0 * e, 1.3, (he.z + walker.z) / 2 + dz / d * 1.7 - dx / d * 3.0 * e); },
      at: () => _t3.set((he.x + walker.x) / 2, 1.12, (he.z + walker.z) / 2), fov: 54
    }
  };
  let shot = null, shown = null, seenBy = 0;
  const _s3 = new THREE.Vector3(), _t3 = new THREE.Vector3(), stand = new THREE.Vector3(), aim = new THREE.Vector3();

  const story = (dt) => {
    shot = null;
    if (step === 'call') {
      if (t > 1.2) tell('call', 'A boy comes running up from the beach: “The sails! The sails are in sight!”');
      if (t > 8) tell('months', 'He left in May. The little one has learned to walk since then.');
      if (by(JOIN, 3.2)) hud.offer('Join them', 'women');
      else hud.offer('');
      if (by(JOIN, 3.2) && input.acted()) {
        go('take');
        hud.goal('Take a palm branch');
        mark(HEAP, 0.7, 'Branches');
        tell('far', 'Far out, against the light, there are sails. Nobody can tell yet whose they are.', true);
        sunTo = 0.3;
      }
    } else if (step === 'take') {
      if (t > 1.5) face(bearing(walker, HEAP), dt);
      if (by(HEAP, 2.3)) hud.offer('Take a branch', 'branch'); else hud.offer('');
      if (by(HEAP, 2.3) && input.acted()) {
        own = 'hand';
        pose.at = Object.assign(pose.at, [0.2, 0.55, 0.5]);
        pose.tilt = 0.2;
        tale.sound?.cue('cloth');
        go('light');
        hud.goal('Light it at the fire');
        mark(FIRE, 1.7, 'The fire');
      }
    } else if (step === 'light') {
      const close = by(FIRE, 2.5);
      if (act) {
        face(bearing(walker, FIRE), dt);
        act.t += dt;
        toward(act.t < 1.5 ? TO_FIRE : HELD, near(dt, 0.3));
        if (act.t > 1.0) hers.strong = Math.min(1, hers.strong + dt * 0.9);
        if (act.t > 1.0 && !act.lit) { act.lit = true; tale.sound?.cue('catch', { at: hers.at }); }
        if (act.t > 2.4) {
          act = null;
          go('carry');
          hud.goal('Carry it to the water');
          mark(EDGE, 1.0, 'The sea');
          sunTo = 0.45;
        }
      } else {
        hud.offer(close ? 'Light it' : '', 'fire');
        if (close && input.acted()) { act = { t: 0 }; hud.offer(''); hud.goal(''); hud.mark(null); walker.auto = null; }
      }
    } else if (step === 'carry') {
      if (by(EDGE, 1.7)) {
        go('sea');
        hud.goal('');
        hud.mark(null);
        walker.auto = null;
        tell('rite', 'The women sing to the sea: “Tawb, tawb, ya bahar!” Repent, repent, O sea.', true);
      }
    } else if (step === 'sea') {
      face(WEST - 0.06, dt);
      // The second and third time one sees them from the sea, the town behind
      if (dips >= 2 && !act?.last) shot = SHOTS.row;
      if (act) {
        act.t += dt;
        const last = act.last;
        toward(last ? (act.t < 0.55 ? { at: [0.3, 1.2, 0.1], tilt: 1.7 } : CAST) : act.t < 1.55 ? TO_SEA : HELD, near(dt, last ? 0.16 : 0.3));
        if (last && act.t > 0.85 && own === 'hand') { direction(walker.heading, 0.35, way); own = thrown(hers.at, way, 4.4); }
        if (!last) {
          if (act.t > 0.95 && !act.wet) { act.wet = true; fires.steam(hers.at.clone().setY(0.05), 1); tale.sound?.cue('hiss', { at: hers.at }); }
          hers.strong += ((act.t > 0.95 && act.t < 1.7 ? 0.35 : 1 - 0.14 * dips) - hers.strong) * near(dt, 0.25);
        }
        if (act.t > (last ? 2.2 : 2.5)) {
          act = null;
          if (last) {
            go('landing');
            sunTo = 1;
            hud.goal('Look for him');
            fires.lamps[1].fire = torches[KEEPS[0]];
            for (const [i, wait] of [[FIRST, 0], [THIRD, 5], [HIS, 11]]) boats.boats[i].after = wait;
            tell('song', 'Now one hears them. The men are singing too, and a drum beats over the water.', true);
          }
        }
      } else if (t > 1.0) {
        const last = dips >= DIPS;
        hud.offer(last ? 'Give it to the sea' : dips ? 'Once more' : 'Hold it to the sea', 'sea');
        if (input.acted()) {
          dips++;
          act = { t: 0, last };
          hud.offer('');
          if (dips === 1) tell('why', 'All summer it has had the men. Now fire is held to it, wave after wave, until it gives them back.', true);
          if (dips === DIPS) sunTo = 0.62;
        }
      }
    } else if (step === 'landing') {
      face(WEST - 0.06, dt);
      for (const i of [FIRST, THIRD, HIS]) { const b = boats.boats[i]; if (!b.free && t > b.after) b.free = true; }
      const next = LOOKS[looked + 1];
      if (looked >= 0) still += dt;
      const looking = looked >= 0 && still < 5.2;
      gaze += ((looking ? 1 : 0) - gaze) * near(dt, 0.45);
      if (looking) target.lerp(LOOKS[looked].at(), near(dt, 0.5));
      if (next && !looking && next.ready()) {
        hud.offer(looked < 0 ? 'Look for him' : 'Look again', 'look');
        if (input.acted()) {
          looked++;
          still = 0;
          hud.offer('');
          if (gaze < 0.05) { camera.getWorldDirection(target).multiplyScalar(24).add(camera.position); }
          tell(`look${looked}`, next.text, true);
        }
      } else if (!looking) hud.offer('');
      if (!he.hidden && !looking && (looked >= LOOKS.length - 1 || t > 62)) {
        go('him');
        looked = LOOKS.length;
        tell('him', 'There, the last one, up to his knees in the water. That is how he walks.', true);
        hud.goal('Go to him');
        hud.mark(() => seen.copy(he.rig.headAt).setY(he.rig.headAt.y + 0.45), 'He');
      }
    } else if (step === 'him') {
      gaze += ((t < 3.2 ? 1 : 0) - gaze) * near(dt, 0.5);
      if (t < 3.2) target.lerp(seen.copy(he.rig.headAt), near(dt, 0.4));
      const far = Math.hypot(he.x - walker.x, he.z - walker.z);
      if (t > 9.5) tell('names', 'The water is still warm from the day. All around you people call out names.');
      if (t > 2.4 && !met) {
        hud.offer(far < 9 || heightAt(walker.x, walker.z) < 0.4 ? 'Go to him' : '', 'heart');
        if (input.acted() || t > 14) { met = 1; hud.offer(''); hud.goal(''); hud.mark(null); walker.auto = () => (Math.hypot(he.x - walker.x, he.z - walker.z) > 1.35 ? { x: he.x, z: he.z } : null); }
      }
      if (met === 1 && far < 1.7) {
        met = 2;
        he.goes = null;
        t = 0;
        walker.auto = null;
        go('greet');
        he.other = { get x() { return walker.x; }, get z() { return walker.z; }, y: walker.y };
        he.rig.manner = 'breast';
        he.mood = daughter.mood = crowd.player.mood = 'smile';
        send(daughter, [{ x: he.x + Math.cos(he.facing) * 0.55, z: he.z - Math.sin(he.facing) * 0.55 }], { speed: 2.3, wait: 0.5, then: () => { daughter.other = he; daughter.turns = bearing(daughter, he); he.rig.hold = [{ at: [0.42, 1.02, 0.2], elbow: [1, -0.4, 0] }, { at: [-0.05, 1.3, 0.14], elbow: [1, -0.4, 0] }]; } });
        tell('greet', 'He puts his hand on his heart. “Peace be upon you.” “And upon you. God be praised that you are safe.”', true);
        tell('no more', 'More is not said on the beach. But everybody sees that the child does not let go of his hand.');
      }
    } else if (step === 'greet') {
      shot = SHOTS.pair;
      face(bearing(walker, he), dt);
      turnTo(he, bearing(he, walker), dt, 0.5);
      if (t > 15.5 && !dark) { dark = true; hud.dim(1, 2.6); }
      if (t > 18.3 && dark === true) { dark = 'over'; tale.next(); }
    }
  };

  /** The men go over the side as each boat comes to rest */
  const landed = new Set(), land = () => {
    const [a, b, c] = [boats.boats[FIRST], boats.boats[THIRD], boats.boats[HIS]], none = (id) => !landed.has(id) && landed.add(id);
    if (a.left < 0.8 && none('a')) {
      comesTo(`man${FIRST}0`, FIRST, 0, ['fire0', 'sings0'], 0.2);
      comesTo(`man${FIRST}1`, FIRST, 1, ['sings1'], 1.5);
      comesTo(`man${FIRST}2`, FIRST, 2, ['fire2', 'child4'], 3.2);
      comesTo(`man${FIRST}3`, FIRST, 3, ['sings2'], 5.4);
      // Those who wait at the edge go a little further out, and look
      send(person('wait0'), [beach(-12.6, -0.4)], { speed: 0.6, wait: 9 });
    }
    if (b.left < 0.8 && none('b')) {
      comesTo(`man${THIRD}0`, THIRD, 0, ['fire6', 'child5'], 0.2);
      comesTo(`man${THIRD}1`, THIRD, 1, ['fire5', 'sings6'], 1.8);
      comesTo(`man${THIRD}2`, THIRD, 2, ['sings5', 'child3'], 3.6);
      comesTo(`man${THIRD}3`, THIRD, 3, ['sings7'], 5.2);
    }
    if (c.left < 0.8 && none('c')) {
      comesTo(`man${HIS}0`, HIS, 0, ['near0'], 0.2);
      comesTo(`man${HIS}1`, HIS, 1, ['sings4', 'child2'], 1.4);
      comesTo(`man${HIS}2`, HIS, 2, ['near1', 'near2'], 2.9);
      comesTo(`man${HIS}3`, HIS, 3, ['sings3'], 4.2);
      // He comes last
      send(he, [beach(9.0, -10), beach(8.3, -5.2)], { speed: 1.2, wait: 4.6 });
      he.goes.first = () => jump(he, c, 4);
    }
  };

  const others = (dt, time) => {
    const cycle = Math.sin(time * BEAT), claps = Math.abs(cycle), sings = step !== 'call' || by(JOIN, 14);
    // The choir: some clap, some lift their hands to the sky and let them sink with the line
    choir.forEach((_, i) => {
      const p = person(`sings${i}`);
      p.mood = p.goes || p.other ? 'smile' : sings ? 'sing' : null;
      if (p.goes || p.other || p.role.outfit === 'woman') return;
      const lifts = i % 3 === 1, up = 0.5 + 0.5 * Math.sin(time * BEAT / 4 + i * 0.35);
      p.rig.hold ||= [0, 1].map(() => ({ at: [0.02, 1.25, 0.36], elbow: [1, -0.6, -0.1] }));
      for (const h of p.rig.hold) { h.at[0] = lifts ? 0.15 + 0.1 * up : 0.012 + 0.12 * claps; h.at[1] = lifts ? lerp(1.18, 1.72, up) : 1.27 + 0.02 * up; h.at[2] = lifts ? 0.36 - 0.06 * up : 0.35; }
      p.turns = WEST + 0.12 * Math.sin(time * 0.3 + i);
    });
    bearers.forEach((b, i) => {
      const { p } = b, fire = torches[i], size = 0.94;
      // Lit one after the other, the first of them before she comes
      const from = i < 3 ? 0 : 6 + i * 3.2;
      if (all > from && !b.done) b.lit = Math.min(1, b.lit + dt * 0.7);
      if (b.flies) return void flying(b.flies, i, fire, size, dt);
      if (b.gone) return;
      const dip = step === 'landing' || step === 'him' || step === 'greet' ? 0 : ease((Math.sin(time * BEAT / 4 - b.own) - 0.55) / 0.4), throws = step === 'landing' && t > 2 + b.own * 2.2 && !KEEPS.includes(i);
      const goal = throws ? CAST : { at: HELD.at.map((v, k) => lerp(v, TO_SEA.at[k], dip)), tilt: lerp(HELD.tilt + 0.08 * Math.sin(time * 1.3 + i), TO_SEA.tilt, dip) };
      for (let k = 0; k < 3; k++) b.at[k] += (goal.at[k] - b.at[k]) * near(dt, 0.22);
      b.tilt += (goal.tilt - b.tilt) * near(dt, 0.22);
      if (throws && (b.done += dt) > 0.7) { direction(p.rig.yaw, 0.4, way); b.flies = thrown(fire.at, way, 3.8); p.rig.hold = null; return; }
      if (dip > 0.9 && !b.wet) { b.wet = true; fires.steam(_p.copy(fire.at).setY(0.05), 0.7); if (hisses < time) { hisses = time + 1.2; tale.sound?.cue('hiss', { at: fire.at, strength: 0.45 }); } }
      if (dip < 0.2) b.wet = false;
      fire.strong = b.lit * (dip > 0.85 ? 0.45 : 0.95);
      carried(i, p.rig, b.tilt, fire, size);
    });
    line.strong = torches.reduce((sum, f) => sum + f.strong, 0) / torches.length;
    // The daughter stays at her mother's side
    if (!met) {
      const s = Math.sin(walker.heading), c = Math.cos(walker.heading), ahead = step === 'sea' || step === 'light' ? -0.1 : 1.15, to = { x: walker.x + s * ahead + c * 0.66, z: walker.z + c * ahead - s * 0.66 }, far = Math.hypot(to.x - daughter.x, to.z - daughter.z);
      if (far > 0.35) { const k = Math.min(1, Math.min(3.0, far * 2.2) * dt / far); daughter.x += (to.x - daughter.x) * k; daughter.z += (to.z - daughter.z) * k; if (far > 0.8) turnTo(daughter, Math.atan2(to.x - daughter.x, to.z - daughter.z), dt, 0.2); }
      if (far < 0.8) turnTo(daughter, walker.heading, dt, 0.5);
    }
    for (const id of ['child0', 'child1']) { const p = person(id); p.turns = bearing(p, FIRE) + 0.4 * Math.sin(time * 0.4 + p.x); }
    return sings;
  };

  const drum = new THREE.Vector3(), voices = at3(beach(3, 3), 1.5), birds = new THREE.Vector3(-60, 6, 20);
  const listen = () => {
    const { sound } = tale;
    if (!sound) return;
    const close = 1 - clamp((Math.hypot(walker.x - voices.x, walker.z - voices.z) - 6) / 46), after = step === 'him' || step === 'greet';
    sound.set('women', (begun ? 0.12 + 0.88 * close : 0) * (after ? 0.25 : step === 'landing' ? 0.7 : 1), { at: voices });
    sound.set('fire', 0.75 * hearth.strong, { at: hearth.at });
    // The song of the men, first a breath of it over the water, then louder with every boat's length
    const b = boats.boats[HIS], a = boats.boats[FIRST], lead = a.left > 1 ? a : b;
    drum.set(lead.x, 2, lead.z);
    sound.set('song', step === 'landing' ? clamp(0.25 + t / 26) * (b.left > 1 ? 1 : 0.4) : step === 'sea' ? 0.1 + 0.05 * dips : after ? 0.12 : 0, { at: drum });
    sound.set('gulls', 0.3, { at: birds });
    sound.set('souq', 0);
  };

  return {
    group, pad: 'walk', route: (x, z, to) => (x < 3 ? to : lane.route(x, z, { x: 1, z: -0.8 })),
    boats, fires, // (for the tests)
    enter() {
      tale.shade(colliders);
      fires.shine([...new Set([groundMaterial(), sea.mesh.material, material, ...crowd.group.children.map((o) => o.material)])].filter((m) => m?.isMeshStandardNodeMaterial), sky.sunLight, sky.hemiLight);
      const d = lane.direction(30);
      walker.enter({ colliders, heightAt, may: (x, z) => heightAt(x, z) > (met || step === 'him' ? -0.4 : -0.17) && Math.abs(z) < 60, start: { x: from.x, z: from.z, facing: Math.atan2(-d[0], -d[1]) } });
      walker.first = false;
      sea.setLift(0.07);
      for (const b of bearers.slice(0, 3)) b.lit = 1;
      branches.setMatrixAt(row.length, NONE);
    },
    begin() {
      begun = true;
      hud.goal('Go down to the beach');
      mark(JOIN, 1.9, 'The beach');
      tale.sound?.cue('shout', { at: person('caller').rig.headAt });
      const shoreward = (side, ...end) => [16, 9, 4].map((s) => lane.at(s, side)).concat(end);
      send(person('caller'), [lane.at(31, 1.1), lane.at(36, 0.4)], { speed: 2.9 });
      send(person('near0'), shoreward(-0.7, beach(5.2, 6), beach(5.4, 2.6)), { speed: 1.75, wait: 2.6, then: () => { person('near0').turns = WEST; } });
      send(person('near1'), shoreward(0.8, beach(11.6, 7), beach(11.9, 3.0)), { speed: 1.65, wait: 2.0, then: () => { person('near1').turns = WEST; } });
      send(person('near2'), shoreward(0.1, beach(9.9, 6), beach(9.6, 2.8)), { speed: 2.4, wait: 3.0, then: () => { person('near2').turns = WEST; } });
    },
    update(dt, elapsed) {
      walker.update(dt);
      const time = sea.time;
      if (begun) { t += dt; all += dt; }
      // The sun goes down as the story goes on, no faster than one can watch it
      sun += clamp(sunTo - sun, 0, dt / 70);
      tale.light?.('evening', 'afterglow', sun);
      if (begun) { story(dt); land(); talk(dt); }
      going(dt);
      intoWater();
      others(dt, time);
      for (const p of crowd.people) p.falls?.(dt);
      LENS.blur = 0;
      // Looking for him, one sees nothing else
      const wide = camera.aspect < 1 ? 74 : 62;
      if (gaze > 0.002) {
        const k = ease(gaze), fov = step === 'landing' ? LOOKS[Math.max(0, looked)]?.fov ?? 30 : 26;
        camera.position.lerp(_p.set(walker.x, walker.y + 1.62, walker.z), k);
        camera.getWorldDirection(_d).multiplyScalar(Math.max(4, target.distanceTo(camera.position))).add(camera.position).lerp(target, k);
        camera.lookAt(_d);
        LENS.focus = Math.max(1, camera.position.distanceTo(target));
        LENS.blur = 0.6 * k;
        camera.fov = lerp(wide, fov * (camera.aspect < 1 ? 1.25 : 1), k);
        camera.updateProjectionMatrix();
      } else if (seenBy < 0.002 && camera.fov !== wide) { camera.fov = wide; camera.updateProjectionMatrix(); }
      // (whoever steers or looks round has the view back)
      const wants = shot && walker.speed < 0.2 && walker.calm > 1 ? 1 : 0;
      seenBy += clamp(wants - seenBy, -dt / 1.1, dt / 1.5);
      if (seenBy > 0.002) {
        const k = ease(seenBy), last = shot || shown;
        if (shot) { if (shown !== shot || !wants) stand.copy(shot.eye()); stand.lerp(shot.eye(), near(dt, 0.8)); aim.lerp(shot.at(), shown === shot ? near(dt, 0.6) : 1); shown = shot; }
        camera.getWorldDirection(_d).multiplyScalar(5).add(camera.position).lerp(aim, k);
        // (round them, not through them)
        camera.position.lerp(stand, k);
        camera.position.y += Math.sin(Math.PI * k) * 0.5;
        camera.position.z -= Math.sin(Math.PI * k) * 1.4;
        camera.lookAt(_d);
        LENS.focus = camera.position.distanceTo(aim);
        LENS.blur = 0.28 * k;
        camera.fov = lerp(wide, last.fov * (camera.aspect < 1 ? 1.2 : 0.85), k);
        camera.updateProjectionMatrix();
      }
      tale.lens(LENS);
      const lit = gaze > 0.5 && step !== 'greet', was = walker.first;
      walker.first = was || lit;
      crowd.player.hold = own === 'hand' ? hold : null;
      if (met === 2) crowd.player.manner = 'breast';
      crowd.behind = seenBy < 0.5;
      crowd.update(dt, elapsed, camera, walker);
      walker.first = was;
      // Hers
      if (own === 'hand') { if (!act && step !== 'sea') toward(HELD, near(dt, 0.35)); if (!act && step === 'sea') toward(HELD, near(dt, 0.35)); if (lit) branches.setMatrixAt(row.length, NONE); else carried(row.length, crowd.player, pose.tilt, hers, 1); } else if (own) flying(own, row.length, hers, 1, dt);
      branches.instanceMatrix.needsUpdate = true;
      boats.update(dt, sea, camera);
      small.update(dt, elapsed, camera);
      // (the darker it gets, the wider the fire is seen to shine)
      hearth.lamp = lerp(14, 80, ease(sun * 1.3));
      hers.lamp = lerp(6, 16, sun);
      line.lamp = lerp(10, 28, sun);
      for (const i of KEEPS) torches[i].lamp = lerp(10, 26, sun);
      spray.bright.value = lerp(0.8, 0.2, ease(sun * 1.6));
      fires.update(dt, time);
      spray.update(dt);
      listen();
    },
    leave() {
      fires.dark();
      sea.setLift(0);
      walker.first = false;
      walker.auto = null;
      sea.wakes.clear();
      camera.fov = camera.aspect < 1 ? 74 : 62;
      camera.updateProjectionMatrix();
      crowd.player.hold = null;
    }
  };
}
