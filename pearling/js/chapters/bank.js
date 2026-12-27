import * as THREE from 'three/webgpu';
import { createVessel } from '../vessel.js';
import { createFleet } from '../boats.js';
import { createHand, soaked } from '../hands.js';
import { createBank, inBag, CENTRE } from '../bank.js';
import { setUnder, water } from '../engine/underwater.js';
import { KIND, Masonry, look, meshOf } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';

// The fourth chapter: three dives on the pearl bank, seen with the diver's own eyes.
//
// How it was done (Lorimer, Gazetteer, appendix C; Harrison, The Arab at Home, ch. 4): the diver goes down on a stone of 10 to 14 lb
// with a loop for his foot, on a rope of its own (zaibal), a horn clip (fatam) on his nose, leather stalls (khabat) on his
// fingers, a net bag (diyin) round his neck. A second rope (ida) goes round his waist to his partner, the saib, who hauls up first the
// stone and then, at a pull, the man. Between dives he rests in the water at a rope that hangs from an oar lashed out over the side. Three to
// twenty shells come up at a time, sometimes none.
//
// The world is the boat's own metres: it lies at anchor at (0, 0) with its bow along +x, the visitor on its starboard side (+z).

// deep: m of water; rock: how much of the bed is reef; shells: oysters lying about; breath: s; current: m/s
const DIVES = [
  { deep: 13.2, seed: 31, rock: 0.55, shells: 170, breath: 60, current: [0, 0] },
  { deep: 12.7, seed: 13, rock: 0.3, shells: 105, breath: 58, current: [-0.2, 0.1] },
  { deep: 15, seed: 19, rock: 0.75, shells: 230, breath: 54, current: [0.03, 0] }
];
const REST = new THREE.Vector3(1.76, 0.2, 4.02), OARS = [-3.3, -0.75, 1.95], OUT = 3.55; // where one floats between dives; the oars, and how far they reach over the water
const FULL = 20; // shells the bag holds
const REACH = 1.35, ROPE = 13; // m: an arm's length and a push from the bottom; and how far from the stone the rope lets one go
const EYE = 0.62; // m over the bottom, stretched out along it

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t, ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const toward = (dt, s) => 1 - Math.exp(-dt / s), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const UP = V(0, 1, 0), HALF = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);
// How an oyster lies in the hand that has picked it up, by the hand's own axes: the way to the fingertips, and its turn
const TIPS = V(0, -0.34, 0.94).normalize(), FLAT = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(-1, 0, 0), TIPS.clone().negate(), V(0, 0.94, 0.34).normalize()));

// Postures of the others (see PersonRig.rest): at a rope in the water, bent over the bottom, and at the rail
const HANGING = { pelvis: [0.9, 0], tilt: 0.02, chest: 0.05, feet: [[0.07, -0.04, 0.04], [0.09, -0.02, -0.12]], knee: [0.15, 0.2, 1], hands: [[0.03, 1.66, 0.27], [0.02, 1.47, 0.27]], elbow: [0.7, -1, 0.1], head: -0.25 };
const BENT = { pelvis: [0.36, -0.28], tilt: 1.32, chest: 1.5, feet: [[0.1, 0.34, -1.02], [0.13, 0.2, -0.9]], knee: [0.3, -1, 0.3], hands: [[0.16, 0.03, 0.46], [0.13, 0.05, 0.52]], elbow: [0.9, 0.3, -0.3], head: -0.5 }; // (stretched out along the bottom, the feet a little up)
const HAULING = { pelvis: [0.86, -0.16], tilt: 0.3, chest: 0.62, feet: [[0.13, 0, 0.0], [0.13, 0, -0.34]], knee: [0.2, 0.3, 1], hands: [[0.07, 0.98, 0.5], [0.05, 0.86, 0.56]], elbow: [0.9, -0.6, -0.4], head: 0.55 };
// The visitor's own body, leaning back on the stone
const OWN = { pelvis: [0.93, 0.05], tilt: -0.2, chest: -0.12, feet: [[0.02, 0.02, 0.5], [0.05, 0.05, 0.42]], knee: [0.12, 0.3, 1], hands: [[0.24, 0.8, -0.3], [0.24, 0.8, -0.3]], elbow: [0.8, -0.3, -1], head: -0.7 };
const copy = (way) => JSON.parse(JSON.stringify(way));
/** out = a changed into b by k */
const blend = (out, a, b, k) => {
  for (const key in a) if (typeof a[key] === 'number') out[key] = lerp(a[key], b[key], k); else a[key].forEach((v, i) => { if (typeof v === 'number') out[key][i] = lerp(v, b[key][i], k); else v.forEach((w, j) => { out[key][i][j] = lerp(w, b[key][i][j], k); }); });
};

const countOf = (n) => (n === 1 ? '1 shell' : `${n} shells`);
/** What the saib says to a full or an empty bag */
function verdict(n, dive, spilled) {
  if (spilled) return `Your saib hauled you up himself. “You stayed too long, I counted.” Half of the bag was lost on the way. ${n ? `${countOf(n)} are left.` : 'Nothing is left in it.'}`;
  if (!n) return '“Nothing,” says your saib. “That happens. Get your breath back.”';
  if (n < 6) return `“${countOf(n)},” says your saib. “A thin place. The boat will be moved.”`;
  if (n < 13) return `“${countOf(n)},” says your saib, and empties the bag into the basket.`;
  return `“${countOf(n)}.” Your saib shows the bag to the man beside him.`;
}

function crewOf(places) {
  const cast = places.map((x, i) => ({ outfit: i === 2 ? 'boatman' : ['boatman', 'porter'][i % 2], seed: [913, 946, 958][i], pose: 'custom', way: copy(HAULING), x, z: 1.22, y: 0.62, facing: 0, saib: true }));
  cast.push({ outfit: 'captain', seed: 811, pose: 'crossLegged', x: -4.6, z: -0.5, facing: 0.5 });
  // Two at their ropes, two at work (they come and go), and the visitor's own body, seen when one looks down along it
  for (const i of [0, 1]) cast.push({ outfit: 'diver', seed: [921, 933][i], pose: 'custom', way: copy(HANGING), x: OARS[i] + 0.12, z: OUT - 0.28, y: -1.36, facing: 2.6, rests: true });
  for (const i of [0, 1]) cast.push({ outfit: 'diver', seed: [937, 929][i], pose: 'custom', way: copy(HANGING), x: [-6.4, 7.6][i], z: [6.6, 4.6][i], y: -1.36, facing: [0.45, -0.5][i], works: true, at: [21, 50][i], home: [[-6.4, 6.6], [7.6, 4.6]][i] });
  cast.push({ outfit: 'diver', seed: 929, pose: 'custom', way: copy(OWN), x: REST.x, z: REST.z, y: -1.5, facing: 0, own: true });
  return cast;
}

/** The oars, lashed across the rail and reaching over the water */
function oars(material) {
  const m = new Masonry({ x: 0, z: 0 }), pole = look(0x8b6a43, KIND.pole, { extra: 0.4 }), rope = look(0x8a7048, KIND.rope), blade = look(0x9a7a50, KIND.wood, { extra: 0.5 });
  for (const side of [1, -1]) {
    OARS.forEach((x, i) => {
      const y = 1.13 + i * 0.015, z = (v) => side * v, tilt = 0.03 * (i - 1);
      m.tube([[x - tilt, y + 0.06, z(0.35)], [x, y, z(1.8)], [x + tilt, y - 0.05, z(OUT + 0.35)]], (t) => 0.036 - 0.011 * t, 9, pole);
      // A blade nailed on, round as a plate, standing on edge
      const rows = [-1, 1].map((s) => Array.from({ length: 13 }, (_, j) => { const t = j / 12 * 2 - 1; return [x + tilt * 1.2 + 0.012, y - 0.05 + s * 0.13 * Math.sqrt(Math.max(0.03, 1 - t * t)), z(OUT + 0.42 + t * 0.24)]; }));
      m.skin(rows, blade, { both: true });
      for (const at of [1.72, 1.8, 1.88]) m.tube(Array.from({ length: 11 }, (_, j) => { const a = j / 10 * Math.PI * 2; return [x + Math.cos(a) * 0.046, y + Math.sin(a) * 0.046 - 0.004, z(at + 0.012 * Math.sin(a))]; }), 0.009, 5, rope, { caps: false });
      if (side > 0) m.tube(Array.from({ length: 11 }, (_, j) => { const a = j / 10 * Math.PI * 2; return [x + Math.cos(a) * 0.034, y - 0.045 + Math.sin(a) * 0.034, OUT + 0.01 * Math.sin(a * 2)]; }), 0.009, 5, rope, { caps: false });
    });
  }
  return meshOf(m, material, 'Oars');
}

export async function create(tale) {
  const { sea, sky, camera, input, hud, record } = tale, group = new THREE.Group();
  const cast = crewOf([OARS[0] + 0.5, OARS[1] + 0.45, REST.x + 0.05]), vessel = createVessel({ sail: 'hoisted', crew: cast, anchored: true }), { frame } = vessel;
  frame.add(oars(periodMaterial({ moving: true })));
  await tale.step('Anchoring the other boats');
  const others = createFleet([
    { type: 'sambuk', x: -210, z: -150, turn: 0.12, state: 'anchored', sail: 'furled', seed: 6 },
    { type: 'batil', x: 60, z: -330, turn: -0.08, state: 'anchored', sail: 'furled', seed: 9 },
    { type: 'jalbut', x: -150, z: 210, turn: 0.2, state: 'anchored', sail: 'furled', seed: 3 }
  ], { heightAt: () => -14, material: periodMaterial({ moving: true }) });
  await tale.step('Growing the pearl bank');
  const bank = createBank({ sky, hull: { x: 0, z: 0, length: 11.4, beam: 3.7 } }), { ropes, oysters, bubbles, swimmers, bag } = bank;
  group.add(frame, others.group, bank.group);
  await tale.step('Letting down the ropes');
  const right = createHand(-1, { upper: true }), left = createHand(1, { upper: true }), hands = [right, left];
  for (const h of hands) {
    group.add(h.group);
    h.mesh.castShadow = h.above.castShadow = false; // (seen from this near they are half of all triangles)
    h.idle = { p: V(), q: new THREE.Quaternion() };
  }
  const people = vessel.people.people, saibs = people.filter((p) => p.role.saib), workers = people.filter((p) => p.role.works), resting = people.filter((p) => p.role.rests), own = people.find((p) => p.role.own);

  // --- The state of things
  const eye = REST.clone(), before = REST.clone(), speed = V(), stone = V(REST.x, -1.4, REST.z - 0.3), waist = V(), saibHands = V(), foot = V();
  let stage = 'rest', t = 0, dive = 0, n = 0, bagged = [], breath = 1, down = 0, yaw = 0.12, pitch = 0.42, body = 0, roll = 0, silent = 9, spilled = false, heart = 0, target = null, seek = null, lately = 9, taking = null, step = 0, stoneUp = 0, said = 0, told = 0, warm = 3, asked = false, sun = 0, puff = 3, lean = 0, bagUp = 0, total = 0, dives = 0;
  const flow = V(), falling = [];
  const to = (name) => { stage = name; t = 0; };
  const place = () => DIVES[Math.min(dive, DIVES.length - 1)];

  // Scratch
  const a = V(), b = V(), c = V(), d = V(), f = V(), r = V(), u = V(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), m4 = new THREE.Matrix4(), sag = V(), corner = V(), ahead = V(), side = V(), grip = V(), from = V(), way = V(), point = V(), euler = new THREE.Euler();
  const turned = (x, y, z, order = 'XYZ') => euler.set(x, y, z, order);

  /** Lays the hand's place and turn towards (p, q), k of the way there */
  const put = (hand, p, turn, k) => { hand.group.position.lerp(p, k); hand.group.quaternion.slerp(turn, k); };
  /** A hand closed round a rope at `at` that runs along `up`; fingers: the way they point before they close */
  const hold = (hand, at, up, fingers, k) => {
    const s = hand.side < 0 ? 1 : -1; // (the thumb is up in both)
    f.copy(fingers).addScaledVector(up, -fingers.dot(up)).normalize();
    // (it lies slantwise across the palm, so that the wrist need not break)
    r.copy(up).multiplyScalar(Math.cos(0.5)).addScaledVector(f, -Math.sin(0.5)).normalize();
    f.addScaledVector(r, -f.dot(r)).normalize();
    r.multiplyScalar(s);
    u.crossVectors(f, r);
    q.setFromRotationMatrix(m4.makeBasis(r, u, f));
    put(hand, a.copy(at).addScaledVector(u, 0.034).addScaledVector(f, -0.083), q, k);
  };
  /** Where an elbow is, by the camera's metres: aside, down and ahead */
  const elbow = (hand, x, y, z) => hand.elbow(corner.set(hand.side < 0 ? x : -x, y, z).applyQuaternion(camera.quaternion).add(camera.position));
  const inView = (x, y, z, out) => out.set(x, y, z).applyQuaternion(camera.quaternion).add(camera.position);

  const moor = () => {
    bank.moor(place());
    foot.set(CENTRE.x, 0, CENTRE.z);
    foot.y = bank.height(foot.x, foot.z);
    flow.set(place().current[0], 0, place().current[1]);
    bank.drift.value.set(flow.x * 1.6, flow.z * 1.6);
    bank.swell.value = 0.07;
    falling.length = 0;
  };

  const rest = () => {
    to('rest');
    asked = false;
    n = 0;
    bagged = [];
    spilled = false;
    bagUp = 0;
    breath = 1;
    hud.count('');
    hud.breath(null);
    hud.goal(dive ? 'Dive again' : 'Dive for oysters');
    hud.offer('Dive', 'dive');
    tale.pad(null);
    hud.say('');
  };

  const plunge = () => {
    to('sinks');
    tale.sound?.cue('breath');
    hud.offer('');
    hud.goal('');
    dives++;
    down = 0;
    spilled = false;
    breath = 1;
    silent = 9;
    hud.say('You press the horn clip onto your nose and put your foot in the loop. The stone does the rest.', 5);
  };

  const rise = (forced) => {
    to('rises');
    tale.pad(null);
    hud.other('');
    seek = null;
    pull = 0;
    tale.sound?.cue('rope', { strength: forced ? 1 : 0.8 });
    hud.offer('');
    hud.goal('');
    target = taking = null;
    silent = 9;
    spilled = forced && n > 0;
    hud.say(forced ? 'The rope pulls tight round your waist. Your saib has counted, and he hauls you up.' : 'One pull at the rope, and your saib hauls you up.', 4);
    if (!spilled) return;
    // Half of the bag is lost on the way
    const lost = bagged.splice(Math.floor(bagged.length / 2));
    n = bagged.length;
    lost.forEach((o, i) => falling.push({ o, wait: 0.5 + i * 0.13, p: null, v: V() }));
  };

  const surfaced = () => {
    to('breathes');
    record.dives.push({ shells: n, seconds: Math.round(down) });
    record.shells += n;
    total += n;
    said = 0;
    hud.breath(null);
    hud.count('');
  };

  const finish = () => {
    to('ends');
    hud.goal('');
    hud.say(total ? `${countOf(total)} from your own hands today. The heap on deck stays closed until tomorrow at sunrise. Then everybody opens shells, and the captain watches.` : 'Not one shell from your hands today. The others have brought some, and tomorrow at sunrise everybody opens them together.', 9);
    hud.offer('Go on');
  };

  /** The shell to swim to: near, rather ahead than behind, and not beyond the rope */
  const nearest = () => {
    let best = null, least = Infinity;
    for (const o of oysters.list) {
      if (o.taken || Math.hypot(o.x - foot.x, o.z - foot.z) > ROPE - 1) continue;
      const x = o.x - eye.x, z = o.z - eye.z, far = Math.hypot(x, z), cost = far + 0.9 * Math.abs(wrap(Math.atan2(-x, -z) - yaw));
      if (cost < least) { least = cost; best = o; }
    }
    return best;
  };

  /** The nearest shell in the middle of the view, or near a touch */
  const inReach = (tap = null) => {
    let best = null, least = tap ? 0.3 : 0.46;
    camera.getWorldDirection(d);
    for (const o of oysters.list) {
      if (o.taken) continue;
      a.set(o.x, o.y, o.z).sub(camera.position);
      const far = a.length();
      if (far > REACH * (tap ? 1.35 : 1)) continue;
      let off;
      if (tap) { b.set(o.x, o.y, o.z).project(camera); off = Math.hypot((b.x - tap.x) * camera.aspect, b.y - tap.y) * 0.7; }
      else off = a.angleTo(d) + far * 0.05 - (o === target ? 0.05 : 0);
      if (off < least) { least = off; best = o; }
    }
    return best;
  };

  const take = (o) => {
    o.taken = true;
    taking = { o, t: 0, from: V(), q: o.q.clone(), eye: V() };
    // One draws oneself up to it, so that the arm need not be longer than an arm
    a.set(o.x - eye.x, 0, o.z - eye.z);
    const far = a.length() || 1, near = Math.min(far, 0.5);
    taking.eye.set(o.x - a.x / far * near, Math.max(o.y + 0.43, bottom(o.x - a.x / far * near, o.z - a.z / far * near) - 0.16), o.z - a.z / far * near);
    taking.yaw = far > 0.12 ? Math.atan2(-a.x, -a.z) : yaw;
    taking.pitch = -Math.atan2(taking.eye.y - o.y, near) + 0.16;
    hud.offer('');
    target = seek = null;
  };

  /** How high the eyes may go down at (x, z): over the bed, and over the larger rocks on it */
  const bottom = (x, z) => {
    let y = bank.height(x, z) + EYE;
    for (const s of bank.life.solids) { const far = Math.hypot(s.x - x, s.z - z); if (far < s.r + 0.45) y = Math.max(y, lerp(s.top + 0.42, y, ease((far - s.r * 0.6) / (s.r * 0.4 + 0.45)))); }
    return y;
  };

  /** The other divers: down on the stone, about the bottom, up again, and some rest */
  const work = (p, dt, elapsed) => {
    const { role } = p, way = role.way, T = [7.5, 30, 38, 52], [hx, hz] = role.home, bed = bank.height(hx, hz);
    let s = (elapsed + role.at) % T[3], y, k = 0;
    const seen = water.level.value - eye.y > 0.2;
    if (s < T[0]) { y = lerp(-1.36, bed + 0.12, ease(s / T[0])); role.air = 0.5; }
    else if (s < T[1]) {
      const e = s - T[0], g = Math.min(1, (T[1] - s) / 1.5);
      k = ease(e / 1.5) * ease(g);
      y = bed + 0.08;
      p.x = hx + Math.sin(e * 0.21) * 1.6 * k;
      p.z = hz + Math.sin(e * 0.13 + 1) * 1.2 * k - 0.84 * k;
      p.facing = role.facing + 0.9 * Math.sin(e * 0.17) * k;
      y = lerp(y, bank.height(p.x, p.z) + 0.05, k);
      role.air = 4;
    } else if (s < T[2]) { y = lerp(bed + 0.1, -1.36, ease((s - T[1]) / (T[2] - T[1]))); role.air = 0.22; }
    else { y = -1.36 + sea.heightAt(p.x, p.z); role.air = 0; }
    blend(way, HANGING, BENT, k);
    if (k > 0.5) { const w = elapsed * 2.2 + role.at; way.hands[0][2] = 0.42 + 0.14 * Math.sin(w); way.hands[1][2] = 0.5 - 0.14 * Math.sin(w); way.hands[1][1] = 0.05 + 0.12 * Math.max(0, Math.sin(w * 0.7)); }
    role.bent = k;
    role.y = y;
    if (seen && role.air && (role.next = (role.next || 0) - dt) < 0) { role.next = role.air * (0.6 + Math.random() * 0.8); bubbles.burst(a.set(p.x, y + 1.5 - k * 0.9, p.z), role.air < 1 ? 3 : 5, 0.07, 0.011); }
    return s;
  };

  /** All the ropes, from hand to hand */
  const tieRopes = (elapsed) => {
    const world = (x, y, z, out) => frame.localToWorld(out.set(x, y, z));
    OARS.forEach((x, i) => { world(x, 1.08 + i * 0.015, OUT, a); b.set(a.x + 0.06 * Math.sin(elapsed * 0.7 + i), -1.7, a.z + 0.07 * Math.sin(elapsed * 0.9 + i * 2)); ropes.set(i, a, b, null, 0.0115); });
    // The visitor's own: the stone's rope and the one round the waist
    ropes.set(3, b.copy(stone).setY(stone.y + 0.27), world(OARS[2] + 0.06, 1.08, OUT + 0.12, c), sag.set(flow.x * 1.2, 0, flow.z * 1.2), 0.0085);
    const s = saibs[2];
    s.rig.handAt(1, saibHands);
    world(saibHands.x, saibHands.y, saibHands.z, saibHands);
    ropes.set(4, waist, saibHands, sag.set(flow.x * 2, 0, flow.z * 2).multiplyScalar(stage === 'rises' ? 0.1 : 1), 0.0085);
    resting.forEach((p, i) => { saibs[i].rig.handAt(1, c); world(c.x, c.y, c.z, c); a.set(p.x, p.role.y + 1.0, p.z); ropes.set(5 + i, a, c, sag.set(0.1, -0.15, 0.1), 0.0085); });
    workers.forEach((p, i) => {
      const { role } = p, [hx, hz] = role.home;
      world(i ? 4.1 : -4.4, 1.25, i ? 1.35 : 1.5, c);
      const k = role.bent || 0;
      a.set(p.x - Math.sin(p.facing) * 0.24 * k, role.y + lerp(0.95, 0.44, k), p.z - Math.cos(p.facing) * 0.24 * k);
      ropes.set(7 + i * 2, a, c, sag.set(0.15 + flow.x * 1.5, 0, 0.25 + flow.z * 1.5), 0.0085);
      const s = (elapsed + role.at) % 52, bed = bank.height(hx, hz), y = s < 7.5 ? role.y + 0.1 : s < 10 ? bed + 0.1 : Math.min(-1.3, bed + 0.1 + (s - 10) * 1.1);
      a.set(hx, y, hz);
      bank.setStone(1 + i, a.x, a.y, a.z, i);
      ropes.set(8 + i * 2, a.setY(a.y + 0.27), c.setX(c.x + 0.4), null, 0.0085);
    });
    // The anchor cable: the boat's own ends just under the surface; from there it hangs in a long curve to the bed
    a.set(16.1, -1.95, 0.1);
    b.set(47, bank.height(47, 3), 3);
    ropes.set(11, a, b, sag.set(0, -3.4, 0), 0.02);
    // The cords by which the bag hangs round the neck
    for (const side of [1, -1]) {
      bag.localToWorld(a.set(side * 0.1, 0, 0.02));
      inView(side * 0.13, -0.3, 0.05, b);
      if (bagUp > 0) b.copy(a).setY(a.y + 0.3);
      ropes.set(side > 0 ? 12 : 13, a, b, null, 0.004);
    }
    if (bagUp > 0) { bag.localToWorld(a.set(0, 0.28, 0)); ropes.set(14, a, saibHands, null, 0.005); } else ropes.set(14, waist, waist, null, 0);
  };

  /** Where both hands are, and what the right one is doing */
  const useHands = (dt, elapsed) => {
    const quick = toward(dt, 0.09), pose = toward(dt, 0.08);
    camera.getWorldDirection(d);
    ahead.copy(d).setY(0).normalize();
    side.crossVectors(ahead, UP);
    if (stage === 'rest' || stage === 'breathes' || stage === 'ends') {
      // One hand at the rope from the oar, the other lies on the water
      const x = OARS[2], z = OUT, far = Math.hypot(x - eye.x, z - eye.z);
      f.set(x - eye.x, 0, z - eye.z).normalize();
      a.set(x + 0.03, 0.27 + eye.y - REST.y, z + 0.02);
      const seen = f.dot(ahead) > -0.2;
      if (seen && far < 0.9) { hold(right, grip.copy(a), UP, point.copy(f), quick); right.pose('rope', pose); }
      else { put(right, inView(0.26, -0.3, -0.36, a), q2.copy(camera.quaternion).multiply(HALF), quick); right.pose('rest', pose); }
      elbow(right, 0.36, -0.42, -0.02);
      inView(-0.3, 0, -0.36, a).setY(water.level.value - 0.035 + 0.012 * Math.sin(elapsed * 2.1));
      q2.setFromAxisAngle(UP, yaw + Math.PI - 0.35).multiply(q.setFromAxisAngle(r.set(1, 0, 0), 0.12 + 0.06 * Math.sin(elapsed * 1.7)));
      put(left, a, q2, quick);
      left.pose('rest', pose);
      elbow(left, 0.4, -0.45, 0.1);
    } else if (stage === 'sinks' || stage === 'rises') {
      from.copy(stage === 'sinks' ? stone : waist);
      if (stage === 'sinks') frame.localToWorld(way.set(OARS[2] + 0.06, 1.08, OUT + 0.12)); else way.copy(saibHands);
      way.sub(from).normalize();
      hands.forEach((h, i) => {
        // (hand over hand on the way up)
        const beat = stage === 'rises' ? ((t * 0.55 + i * 0.5) % 1) : 0, move = stage === 'rises' ? ease((beat - 0.62) / 0.38) : 0;
        const high = stage === 'sinks' ? (i ? -0.24 : -0.03) : 0.46 - 0.34 * Math.min(1, beat / 0.62) + 0.34 * move;
        // (no further off than an arm reaches: near the surface the rope leads away to the rail)
        const flat = Math.hypot(way.x, way.z), at = grip.copy(from).addScaledVector(way, Math.min((eye.y + high - from.y) / Math.max(0.2, way.y), 0.32 / Math.max(flat, 0.01)));
        f.copy(at).sub(eye).setY(0).normalize();
        const seen = f.dot(ahead) > 0.1, letGo = stage === 'sinks' && ((i && t > 2.2) || t > 99);
        if (seen && !letGo) { hold(h, at, way, point.copy(f).addScaledVector(side, i ? 0.35 : -0.35), quick); h.pose(move > 0.05 && move < 0.95 ? 'reach' : 'rope', pose); }
        else { put(h, inView(i ? -0.34 : 0.3, -0.36, -0.34, a), q2.copy(camera.quaternion).multiply(HALF), toward(dt, 0.2)); h.pose('rest', pose); }
        elbow(h, 0.34, -0.42, 0.02);
      });
    } else {
      // Along the bottom: the arms reach out in turn and draw one on
      const glide = clamp(speed.length() / 0.5);
      hands.forEach((h, i) => {
        const w = step * 2.6 + i * Math.PI, fore = Math.sin(w), lift = Math.max(0, Math.cos(w));
        const narrow = Math.min(1, camera.aspect * 0.8), x = (0.2 + i * 0.11 + 0.05 * glide * lift) * narrow + 0.02;
        inView((i ? -1 : 1) * x, -0.185 - 0.025 * (1 - glide) + 0.05 * glide * lift + 0.006 * Math.sin(elapsed * 1.3 + i), -0.41 - 0.11 * fore * glide, a);
        // Not through the floor
        a.y = Math.max(a.y, bank.ground(a.x, a.z) + 0.05);
        q2.copy(camera.quaternion).multiply(HALF).multiply(q.setFromEuler(turned(0.34 - 0.2 * lift * glide, (i ? -1 : 1) * 0.28, (i ? 1 : -1) * 0.25)));
        h.idle.p.copy(a);
        h.idle.q.copy(q2);
      });
      const busy = taking && taking.t < 1.02;
      put(left, left.idle.p, left.idle.q, toward(dt, 0.11));
      left.pose(glide > 0.3 ? 'reach' : 'rest', pose);
      elbow(left, 0.36, -0.42, 0.04);
      if (!busy) {
        put(right, right.idle.p, right.idle.q, toward(dt, 0.12));
        right.pose(target ? 'reach' : glide > 0.3 ? 'reach' : 'rest', pose);
        elbow(right, 0.36, -0.42, 0.04);
      } else {
        const { o } = taking, T = taking.t, reach = ease(T / 0.36), home = ease((T - 0.56) / 0.4), twist = ease((T - 0.38) / 0.16) - home;
        // Fingers ahead and down, the palm over the shell; then a twist, and back to the mouth of the bag
        b.set(o.x, o.y, o.z);
        f.copy(b).sub(inView(0.2, -0.22, 0, a)).normalize().addScaledVector(UP, -0.35).normalize();
        u.copy(UP).addScaledVector(ahead, 0.45).addScaledVector(side, twist * 0.75);
        u.addScaledVector(f, -u.dot(f)).normalize();
        r.crossVectors(u, f);
        q.setFromRotationMatrix(m4.makeBasis(r, u, f));
        a.copy(b).addScaledVector(u, 0.052).addScaledVector(f, -0.092);
        if (T < 0.56) { put(right, a, q, toward(dt, 0.075 - 0.05 * reach)); taking.from.copy(right.group.position); right.pose(T < 0.3 ? 'reach' : 'grip', toward(dt, 0.05)); }
        else {
          bag.localToWorld(c.set(0.03, 0.12, 0.0));
          // (it goes on in the line of the arm and dips from there, else the wrist would have to break)
          f.copy(c).sub(inView(0.36, -0.3, 0.02, b)).normalize().addScaledVector(UP, -0.42).normalize();
          u.copy(UP).addScaledVector(side, 0.25 - 0.5 * twist);
          u.addScaledVector(f, -u.dot(f)).normalize();
          r.crossVectors(u, f);
          q2.setFromRotationMatrix(m4.makeBasis(r, u, f));
          a.set(0.004, -0.05, 0.09).applyQuaternion(q2);
          put(right, c.sub(a), q2, toward(dt, 0.085));
          right.pose(T > 0.93 ? 'open' : 'grip', toward(dt, 0.05));
        }
        elbow(right, 0.36, -0.36, 0.02);
      }
    }
  };

  /** The bag hangs from the neck and swings; its shells go with it */
  const carryBag = (dt, elapsed) => {
    const under = stage !== 'rest' && stage !== 'ends', narrow = Math.min(1, camera.aspect * 0.75);
    if (bagUp > 0) {
      const k = ease(bagUp);
      a.lerpVectors(b.set(eye.x + 0.05, eye.y - 0.1, eye.z - 0.45), saibHands, k);
      a.z += 0.25 * Math.sin(k * Math.PI);
      bag.position.lerp(a, toward(dt, 0.08));
      bag.quaternion.slerp(q.identity(), toward(dt, 0.3));
      bag.visible = bagUp < 0.99;
      bag.scale.y += (1 - bag.scale.y) * toward(dt, 0.15);
    } else {
      inView(-0.13 * narrow, stage === 'bottom' ? -0.18 : -0.3, stage === 'bottom' ? -0.43 : -0.3, a);
      // (near the bottom it lies on it, drawn together)
      const ground = bank.ground(a.x, a.z);
      a.y = Math.max(a.y, ground + 0.1);
      bag.scale.y += (clamp((a.y - ground) / 0.28, 0.35, 1) - bag.scale.y) * toward(dt, 0.15);
      bag.position.copy(a);
      q.setFromEuler(turned(0.12 + 0.05 * Math.sin(elapsed * 1.1) + speed.length() * 0.35, yaw, 0.06 * Math.sin(elapsed * 0.9) + roll, 'YXZ'));
      bag.quaternion.slerp(q, toward(dt, 0.25));
      bag.visible = under || warm > 0; // (drawn once with the first pictures, so that nothing needs building in the middle of a dive)
    }
    bag.updateMatrixWorld(true);
    bagged.forEach((o, k) => {
      if (o.drop < 1) o.drop = Math.min(1, o.drop + dt / 0.55);
      inBag(k, a, q);
      if (o.drop < 1 && o.left) { const { drop } = o, w = ease(drop); a.set(lerp(o.left.p.x, a.x, w), lerp(o.left.p.y, a.y, drop * drop), lerp(o.left.p.z, a.z, w)); q.copy(q2.copy(o.left.q).slerp(q, w)); }
      bag.localToWorld(a);
      oysters.place(o.index, a, q2.copy(bag.quaternion).multiply(q), bag.visible ? o.size : 0);
    });
    for (const f of falling) {
      if ((f.wait -= dt) > 0 || !f.p) { inBag(8 + falling.indexOf(f) % 8, a, q); bag.localToWorld(a); if (f.wait <= 0) { f.p = a.clone(); f.v.set((Math.random() - 0.5) * 0.4, 0.1, (Math.random() - 0.5) * 0.4); } oysters.place(f.o.index, a, q, f.o.size); continue; }
      f.v.y = lerp(f.v.y, -0.55, toward(dt, 0.3));
      f.p.addScaledVector(f.v, dt);
      oysters.place(f.o.index, f.p, q.setFromEuler(turned(f.wait * 3, f.o.x, f.wait * 2)), f.p.y > foot.y - 1 ? f.o.size : 0);
    }
  };

  /** What one hears: the boat and its song over the water, one's own heart below it (js/sound.js) */
  const BOAT = { x: 0.8, y: 1.0, z: 1.6 };
  let headUnder = false, pull = 0, pouring = 0, scarce = 0;
  const listen = (dt) => {
    const { sound } = tale;
    if (!sound) return;
    const deep = water.level.value - eye.y, wet = stage === 'sinks' || stage === 'bottom' || stage === 'rises', under = wet ? clamp((deep + 0.08) / 0.16) : 0, idle = stage === 'rest' || stage === 'ends';
    sound.set('under', under);
    sound.set('water', wet ? 0.1 : 0.3, { at: BOAT });
    sound.set('creak', 0.35, { at: BOAT });
    sound.set('wind', 0.12);
    sound.set('song', idle ? 0.22 : 0.1, { at: BOAT });
    // Slow as long as there is air, then faster; it calms down again at the rope
    sound.set('heart', wet ? 0.2 + 0.8 * clamp((0.6 - breath) / 0.6) * under : stage === 'breathes' ? 0.35 * clamp(1 - t / 6) : 0, { phase: heart % 1, rate: 1.15 + 1.1 * scarce });
    if (under > 0.5 && !headUnder) { headUnder = true; sound.cue('dive'); sound.cue('bubbles', { strength: 0.9 }); }
    if (under < 0.5 && headUnder) { headUnder = false; sound.cue('surface'); }
    // The saib hauls arm over arm
    if (stage === 'rises' && Math.floor(t * 1.1) > pull) { pull = Math.floor(t * 1.1); sound.cue('rope', { strength: 0.3 }); }
    // The bag is emptied: a few shells, one after another
    if (pouring > 0) { const left = Math.ceil(pouring / 0.13); pouring -= dt; if (Math.ceil(Math.max(0, pouring) / 0.13) < left) sound.cue('shell', { at: BOAT, strength: 0.7 }); }
  };

  /** Air or water: what is drawn, and what the water is told */
  const waters = (dt, elapsed) => {
    const level = sea.heightAt(eye.x, eye.z), deep = level - eye.y, wet = deep > -0.4 && stage !== 'rest' && stage !== 'ends', under = deep > 0.35;
    const showing = warm > 0 || wet;
    water.level.value = level;
    water.clock.value = elapsed;
    setUnder(showing);
    bank.below.visible = showing;
    sea.mesh.visible = sky.sky.visible = others.group.visible = warm > 0 || !under;
    // The picture's near plane a little further off while the eyes go through the surface, so that one sees the line pass
    const near = wet && !under ? 0.11 : 0.08;
    if (camera.near !== near) { camera.near = near; camera.updateProjectionMatrix(); }
    water.near.value = near;
    soaked.value = clamp(soaked.value + (wet && deep > 0 ? dt * 4 : -dt * 0.4));
    // The eyes open to the lesser light and close to the greater one
    sun += ((under ? clamp(deep / 12) : 0) - sun) * toward(dt, 1.3);
    water.gain.value = 1 + 0.55 * sun;
    water.stream.value.x += flow.x * dt;
    water.stream.value.y += flow.z * dt;
    const low = scarce = under || stage === 'bottom' ? clamp((0.3 - breath) / 0.3) : 0;
    water.faint.value += (low - water.faint.value) * toward(dt, 0.4);
    heart += dt * (1.15 + 1.1 * low);
    const beat = heart % 1;
    water.beat.value = Math.exp(-((beat - 0.12) ** 2) / 0.004) + 0.55 * Math.exp(-((beat - 0.36) ** 2) / 0.005);
    if (warm > 0) warm--;
  };

  return {
    group, bank, // (bank: for the pictures of tests/look.cjs)
    enter() {
      const bed = { n: 4, sample: () => [-14, -4000] };
      sea.setBed({ x0: -600, z0: -600, size: 1200, ...bed }, { x0: -9000, z0: -9000, size: 18000, ...bed });
      sea.setSwell(0.25);
      tale.shade([], { x: 4000, z: 4000 }); // (the phones' map of the houses' shade takes whatever lies deeper than 4 m for shaded: out of the way with it)
      water.faint.value = water.beat.value = 0;
      moor();
      this.update(0.016, 1);
      warm = 3;
    },
    begin() {
      rest();
      hud.say('You hang at a rope in the water. Above you at the rail stands your saib, the man who holds your other rope.', 7);
    },
    update(dt, elapsed) {
      t += dt;
      const go = input.read(), { taps } = input;
      let act = input.acted();
      vessel.ride(dt, sea);
      vessel.update(dt, elapsed, camera, sea);
      others.update(dt, elapsed, camera);
      const level = sea.heightAt(eye.x, eye.z);

      // --- The view: one's own, and when nobody turns it, it finds its way back to what matters
      if (Math.abs(go.right) + Math.abs(go.down) > 0.0005) silent = 0; else silent += dt;
      yaw = wrap(yaw - go.right);
      pitch = clamp(pitch - go.down, -1.35, 1.4);
      const guide = (toYaw, toPitch, s, after = 1.5) => { if (silent < after) return; const k = toward(dt, s); if (toYaw !== null) yaw += wrap(toYaw - yaw) * k; pitch += (toPitch - pitch) * k; };

      if (stage === 'rest') {
        eye.lerp(a.set(REST.x + 0.03 * Math.sin(elapsed * 0.5), level + 0.2 + 0.015 * Math.sin(elapsed * 1.3), REST.z + 0.04 * Math.sin(elapsed * 0.37)), toward(dt, 0.25));
        if (act && !hud.reading) plunge();
        else if (t > 45 && !asked) { asked = true; hud.say('When you are ready, take a breath and go down.'); }
      } else if (stage === 'sinks') {
        // Slowly through the surface, then fast
        const end = foot.y + EYE + 0.55, go = t < 0.5 ? 0 : t < 1.7 ? 0.42 : 1.95 + 0.25 * (place().deep - 13), left = eye.y - end;
        speed.y += (-Math.min(go, Math.max(0.12, left * 1.5)) - speed.y) * toward(dt, t < 1.7 ? 0.2 : 0.55);
        eye.y += speed.y * dt;
        const k = clamp((REST.y - eye.y) / (REST.y - end));
        eye.x = lerp(REST.x, foot.x, ease(k)) + flow.x * k;
        eye.z = lerp(REST.z, foot.z, ease(k)) + flow.z * k;
        if (t < 2) guide(0.1, 0.02, 0.3); else if (k < 0.72) guide(1.85, -0.42 - 0.2 * Math.sin(k * 4), 1.5); else guide(1.95, -0.3, 0.9);
        if (level - eye.y > 0.1) { if (!down) { bubbles.burst(a.set(eye.x - Math.sin(yaw) * 0.9, eye.y - 0.5, eye.z - Math.cos(yaw) * 0.9), 70, 0.6, 0.01, 0.5); hud.breath(1); } down += dt; }
        if (left < 0.06 || t > 14) {
          to('bottom');
          stoneUp = 0;
          speed.set(0, 0, 0);
          lately = 0;
          tale.pad('swim');
          hud.goal('Gather oysters');
          hud.say(dive === 0 ? 'Shells lie all around you.'
            : dive === 1 ? 'There is a current here. It pushes you along the bank.' : 'It is deeper here, and darker. The shells lie close together.', 6);
          if (dive === 1) said = -14; else said = -9;
        }
      } else if (stage === 'bottom') {
        down += dt;
        const effort = 1 + 0.12 * clamp(speed.length());
        breath = Math.max(0, breath - dt * effort / place().breath);
        lately += dt;
        if (taking) {
          const T = (taking.t += dt), k = toward(dt, 0.13);
          eye.x += (taking.eye.x - eye.x) * k;
          eye.y += (taking.eye.y - eye.y) * k;
          eye.z += (taking.eye.z - eye.z) * k;
          speed.multiplyScalar(Math.exp(-dt / 0.15));
          if (T < 0.6) { yaw += wrap(taking.yaw - yaw) * toward(dt, 0.28); pitch += (taking.pitch - pitch) * toward(dt, 0.28); }
          if (T > 0.95 && !taking.done) {
            taking.done = true;
            taking.o.drop = 0;
            bagged.push(taking.o);
            n++;
            hud.count(countOf(n));
            tale.sound?.cue('shell', { strength: 0.6 });
            if (n === FULL) hud.say('The bag is full.');
          }
          if (T > 1.02) { taking = null; lately = 0; }
        } else {
          // Whoever asks for a shell while none is near swims to one by himself, until he steers
          if (Math.hypot(go.side, go.ahead) > 0.15) seek = null;
          if (seek) {
            const x = seek.x - eye.x, z = seek.z - eye.z, far = Math.hypot(x, z), turn = wrap(Math.atan2(-x, -z) - yaw);
            if (far > 0.12) yaw += turn * toward(dt, 0.3);
            pitch += (-Math.atan2(eye.y - seek.y, Math.max(0.5, far)) - pitch) * toward(dt, 0.5);
            go.ahead = Math.abs(turn) < 0.7 ? 1 : 0.2;
            silent = 0;
          } else if (silent > 0.6 && go.ahead > -0.4) yaw -= Math.sign(go.side) * Math.max(0, Math.abs(go.side) - 0.25) * 1.6 * dt; // (one thumb is enough)
          // Hands on the bottom, one draws oneself along and glides
          const s = Math.sin(yaw), co = Math.cos(yaw), pace = 0.95, k = toward(dt, 0.42);
          a.set((-s * go.ahead + co * go.side) * pace, 0, (-co * go.ahead - s * go.side) * pace);
          speed.x += (a.x - speed.x) * k;
          speed.z += (a.z - speed.z) * k;
          speed.y = 0;
          step += speed.length() * dt;
          eye.x += (speed.x + flow.x * 0.8) * dt;
          eye.z += (speed.z + flow.z * 0.8) * dt;
          const dx = eye.x - foot.x, dz = eye.z - foot.z, far = Math.hypot(dx, dz);
          if (far > ROPE) { eye.x = foot.x + dx / far * ROPE; eye.z = foot.z + dz / far * ROPE; if (told < dives) { told = dives; hud.say('The rope lets you go no further.', 3); } }
          eye.y += (bottom(eye.x, eye.z) + 0.02 * Math.sin(elapsed * 0.9) - eye.y) * toward(dt, 0.4);
          target = n < FULL ? inReach() : null;
          if (seek && (target === seek || Math.hypot(seek.x - eye.x, seek.y - eye.y, seek.z - eye.z) < REACH * 1.02)) target = seek;
          if (target) lately = 0;
          const tapped = taps.length && n < FULL ? inReach(taps[0]) : null;
          const full = n >= FULL, up = input.second();
          hud.offer(full ? 'Go up' : seek ? '' : 'Take', full ? 'up' : 'shell');
          hud.other(full ? '' : 'Go up', 'up', breath < 0.3);
          if (tapped) take(tapped);
          else if (target && (act || seek === target)) take(target);
          else if (up || (full && act)) rise(false);
          else if (act) seek = nearest();
          if (swimmers.passing) guide(null, -0.14, 1.2, 1.5); else guide(null, -0.4, 1.6, 4);
        }
        if (stage === 'bottom' && breath <= 0) rise(true);
        // Something larger passes, once in every dive, where one is looking
        if (said < 0 && (said += dt) >= 0) {
          said = 0;
          const s = -Math.sin(yaw), co = -Math.cos(yaw), at = (ahead, side, up) => [eye.x + s * ahead - co * side, eye.y + up, eye.z + co * ahead + s * side];
          if (dive === 2) swimmers.send('shark', at(9.5, -15, 0.9), at(8.5, 15, 1.4), 19, 1.5); else swimmers.send('ray', at(6.5, 10, 0.5), at(3.4, -11, 0.7), 15, 1.2);
          hud.say(dive === 2 ? 'At the edge of the blue something large swims by. It does not come nearer.' : 'A spotted ray comes past, close over the bottom.', 6);
        }
        if ((puff -= dt) < 0) { puff = 5 + Math.random() * 4; bubbles.burst(inView(0, 0.02, -0.2, a), 4, 0.03, 0.006); tale.sound?.cue('bubbles', { strength: 0.35 }); }
      } else if (stage === 'rises') {
        down += dt;
        const rest = level + 0.2 - eye.y;
        speed.y += (Math.min(2.15, Math.max(0.35, rest * 1.6)) - speed.y) * toward(dt, 0.6);
        eye.y += speed.y * dt;
        const k = clamp((eye.y - foot.y) / (REST.y - foot.y)), pull = toward(dt, 1.4);
        eye.x += (lerp(foot.x, REST.x, k) - eye.x) * pull;
        eye.z += (lerp(foot.z, REST.z, k) - eye.z) * pull;
        breath = Math.max(0, breath - dt / place().breath * 0.5);
        if (rest > 2.2) guide(rest > 4 ? Math.atan2(-(REST.x - eye.x), -(1.4 - eye.z)) : 0.1, 0.82, 0.9, 0.8); else guide(0.12, 0.35, 0.6, 0.8);
        if ((puff -= dt) < 0) { puff = 0.22; bubbles.burst(a.set(eye.x, eye.y + 2.6, eye.z - 0.5), 5, 0.9, 0.009); }
        if (rest < 0.05 || t > 16) surfaced();
      } else if (stage === 'breathes') {
        eye.lerp(a.set(REST.x, level + 0.21 + 0.03 * Math.sin(elapsed * 3), REST.z), toward(dt, 0.3));
        speed.set(0, 0, 0);
        guide(0.12, 0.42, 0.9, 1);
        bagUp = clamp((t - 0.9) / 1.6);
        if (t > 2.6 && !said) { said = 1; pouring = Math.min(n, 9) * 0.13; hud.say(verdict(n, dive, spilled), 7); }
        if (t > 6.5 && !hud.reading && said === 1) {
          said = 2;
          dive++;
          if (dive >= DIVES.length) finish();
          else {
            moor();
            hud.page({
              over: dive === 1 ? 'The second dive' : 'The last dive', title: dive === 1 ? 'A little further on' : 'Deeper water',
              text: [dive === 1 ? 'The captain has let out some cable, and the boat lies over another part of the bank. The tide has begun to run.' : 'The boat has moved to the edge of the bank. Your ears tell you before your feet do that it is deeper here.'],
              choices: [['Go down again', true], ['Climb aboard', false]]
            }).then((again) => { if (stage === 'breathes') { if (again) rest(); else finish(); } });
          }
        }
      } else if (stage === 'ends') {
        eye.lerp(a.set(REST.x, level + 0.2, REST.z), toward(dt, 0.3));
        guide(0.12, 0.42, 0.9, 1);
        if ((act && t > 0.5) || t > 14) { to('gone'); hud.offer(''); tale.next(); }
      }

      hud.breath(['bottom', 'rises'].includes(stage) || (stage === 'sinks' && down > 0) ? breath : null);

      // --- Where the stone and the waist are
      body += wrap(yaw - body) * toward(dt, 0.8);
      if (stage === 'sinks') stone.lerp(a.set(eye.x - Math.sin(body) * 0.27, eye.y - 1.66, eye.z - Math.cos(body) * 0.27), t < 0.8 ? toward(dt, 0.2) : 1);
      else if (stage === 'bottom') { stone.y = Math.max(stone.y, bank.height(stone.x, stone.z) + 0.24); if (t > 1.6) { stone.y += (stoneUp = Math.min(1.5, stoneUp + dt)) * dt; const k = toward(dt, 0.9); stone.x += (OARS[2] - stone.x) * k; stone.z += (OUT - stone.z) * k; } if (stone.y > -1.2) stone.y = -1.2; }
      else if (stage === 'rises') { stoneUp = 1.6; stone.y = Math.min(-1.2, stone.y + stoneUp * dt); }
      else stone.lerp(a.set(OARS[2] + 0.3, -1.3, OUT + 0.05), toward(dt, 0.6));
      bank.setStone(0, stone.x, stone.y, stone.z, 0.4);
      const flat = stage === 'bottom' ? 1 : 0;
      lean += (flat - lean) * toward(dt, 0.6);
      const front = lerp(0.27, -0.5, lean);
      waist.set(eye.x - Math.sin(body) * front, eye.y - lerp(0.6, 0.12, lean), eye.z - Math.cos(body) * front);

      // (one's own body, for whoever looks down along it on the way)
      own.hidden = stage !== 'sinks' || t < 1.2 || pitch > -0.35;
      if (!own.hidden) { own.x = eye.x + Math.sin(body) * 0.27; own.z = eye.z + Math.cos(body) * 0.27; own.facing = body + Math.PI; own.role.y = eye.y - 1.6; }

      // --- The others
      for (const p of workers) work(p, dt, elapsed);
      resting.forEach((p, i) => { p.role.y = -1.36 + sea.heightAt(p.x, p.z) + 0.02 * Math.sin(elapsed * 1.1 + i * 2); });
      saibs.forEach((p, i) => {
        // Hand over hand when he hauls, else he feels the rope
        const { way } = p.role, haul = (i === 2 && stage === 'rises') || (i !== 2 && Math.sin(elapsed * 0.13 + i * 2) > 0.75) ? 1 : 0;
        p.role.haul = (p.role.haul || 0) + (haul - (p.role.haul || 0)) * toward(dt, 0.4);
        const w = elapsed * 5 + i, k = p.role.haul;
        way.hands[0][1] = 0.98 + 0.17 * Math.sin(w) * k + 0.012 * Math.sin(elapsed * 0.9 + i);
        way.hands[1][1] = 0.86 - 0.17 * Math.sin(w) * k;
        way.hands[0][2] = 0.5 - 0.1 * Math.sin(w) * k;
        way.hands[1][2] = 0.56 + 0.1 * Math.sin(w) * k;
        way.chest = 0.62 - 0.12 * k + 0.05 * Math.sin(w * 0.5) * k;
        p.facing = 0.12 * Math.sin(elapsed * 0.2 + i * 2);
      });

      // --- The eyes
      roll += (clamp(-speed.x * Math.cos(yaw) + speed.z * Math.sin(yaw), -1, 1) * 0.06 * flat - roll) * toward(dt, 0.5);
      camera.position.copy(eye);
      camera.quaternion.setFromEuler(turned(pitch, yaw, roll + 0.008 * Math.sin(elapsed * 0.7), 'YXZ'));
      camera.updateMatrixWorld();
      // What one carries comes along; only then does each thing find its place in its own time
      before.subVectors(eye, before);
      for (const h of hands) h.group.position.add(before);
      bag.position.add(before);
      before.copy(eye);
      waters(dt, elapsed);
      listen(dt);
      bank.update(dt, elapsed, camera.position);
      oysters.update(dt, eye, target);
      carryBag(dt, elapsed);
      useHands(dt, elapsed);
      if (taking && taking.t > 0.34 && !taking.done) {
        // The shell goes with the hand
        const { o } = taking, k = ease((taking.t - 0.34) / 0.14);
        taking.hold ||= right.group.quaternion.clone().invert().multiply(o.q);
        // It turns until it lies flat under the palm, its hinge at the fingertips
        q.copy(right.group.quaternion).multiply(q2.copy(taking.hold).slerp(FLAT, k));
        right.group.localToWorld(a.set(0.04, -0.05, 0.1).addScaledVector(TIPS, o.size * 0.5));
        b.set(o.x, o.y, o.z).lerp(a, ease((taking.t - 0.34) / 0.12));
        if (taking.t < 0.44) a.copy(b.lerp(c.set(o.x, o.y, o.z), 1 - ease((taking.t - 0.34) / 0.1)));
        oysters.place(o.index, a, q, o.size);
        // Where the hand lets go of it, by the bag's own axes
        o.left = { p: bag.worldToLocal(a.clone()), q: bag.quaternion.clone().invert().multiply(q) };
      }
      tieRopes(elapsed);
    },
    leave() {
      setUnder(false);
      sea.mesh.visible = sky.sky.visible = true;
      soaked.value = water.faint.value = water.beat.value = 0;
      water.gain.value = 1;
      water.stream.value.set(0, 0);
      camera.near = 0.08;
      camera.updateProjectionMatrix();
      for (const h of hands) h.dispose();
    }
  };
}
