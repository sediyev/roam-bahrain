import * as THREE from 'three/webgpu';
import { createVessel } from '../vessel.js';
import { createHand, soaked } from '../hands.js';
import { createSpring, VENT, height } from '../spring.js';
import { createDugongs, wetness } from '../dugong.js';
import { createLadle, createSkins, createStream, plainMaterial, stillMaterial } from '../waterskin.js';
import { abyss, above, beam, loss, setUnder, side as sideways, sink, water } from '../engine/underwater.js';
import { KIND, Masonry, look, meshOf } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';
import { jar } from '../props.js';
import { PHONE } from '../stage.js';

// The chapter between the shells and the way home: the jars are empty, and the boat lies over a spring of sweet water in the sea bed.
//
// How it was done: “Pearl divers make use of the spring in the pearling season” (Lorimer, of the kaukab on Khor Fasht); a man dives “into
// the salt sea with a skin and can fill it with fresh water while he is submerged in salt water” (Ibn Majid, about 1500). Sweet water is
// about 3 in 100 lighter than the Gulf's, so a full skin pulls upwards below and is heavy only in the air. Who drinks first, the words
// and the meeting with the dugongs are made up; dugongs graze on the seagrass round these islands to this day.
//
// The world: under water the boat lies at (0, 0) with its bow along +x and the spring south of it. On deck everything is in the boat's
// own metres, and the boat has swung so that the evening sun comes over the stern.

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t, ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); }, span = (a, b, x) => ease((x - a) / (b - a));
const toward = (dt, s) => 1 - Math.exp(-dt / s), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const UP = V(0, 1, 0), HALF = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);

const SWUNG = 0.95; // rad: how the boat lies while one is on deck
const DECK = { x: -0.42, z: -0.04, up: 1.3 }, JAR = { x: -1.5, z: 0.2, h: 0.62 }; // where one kneels on deck, how high the eyes are; the last jar
const START = V(2.3, -1.5, 3.7), DOWN = V(2.2, VENT.y + 0.62, 7.2); // under water: where one begins to swim, and where one stops before the spring
const HIS = { x: 0.85, z: 8.15, facing: 2.2, y: height(0.85, 8.15) }; // where one's friend kneels, across the spring
const NECK = V(VENT.x, VENT.y + 0.2, VENT.z); // where the mouth of the skin is held
const FULL = 6.2; // s a skin takes to fill
const BREATH = 58; // s
const BEAM = new THREE.Color().setRGB(1.55, 1.3, 0.85); // the light of the low sun in the water

// Postures (see PersonRig.rest)
const SEATED = { pelvis: [0.115, -0.08], tilt: 0, chest: 0.16, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45], hands: [[0.1, 0.22, 0.26], [0.08, 0.24, 0.27]], elbow: [1, -0.5, -0.3], lap: true, head: 0.05 };
const SQUAT = { pelvis: [0.215, -0.17], tilt: 0.34, chest: 0.42, feet: [[0.12, 0, 0.05], [0.125, 0, 0.02]], knee: [0.34, 1, 0.75], hands: [[0.09, 0.46, 0.44], [0.07, 0.5, 0.45]], elbow: [0.9, -0.5, 0], head: 0.1 };
const LOOKOUT = { pelvis: [0.93, 0], tilt: 0, chest: 0.03, feet: [[0.1, 0, 0.03], [0.11, 0, -0.06]], knee: [0.15, 0.2, 1], hands: [[0.19, 0.88, 0.08], [0.045, 1.67, 0.17]], elbow: [1, -0.1, 0.35], head: -0.05 };
const HAULING = { pelvis: [0.86, -0.16], tilt: 0.3, chest: 0.62, feet: [[0.13, 0, 0.0], [0.13, 0, -0.34]], knee: [0.2, 0.3, 1], hands: [[0.07, 0.98, 0.5], [0.05, 0.86, 0.56]], elbow: [0.9, -0.6, -0.4], head: 0.55 };
const FALLING = { pelvis: [0.9, 0], tilt: 0.05, chest: 0.05, feet: [[0.09, -0.02, 0.1], [0.1, 0.1, -0.16]], knee: [0.2, 0.2, 1], hands: [[0.3, 1.72, 0.12], [0.26, 1.5, 0.3]], elbow: [1, -0.2, -0.2], head: 0.15 };
const SWIMMING = { pelvis: [0.9, 0], tilt: 1.95, chest: 2.05, feet: [[0.08, 1.42, -0.62], [0.1, 1.24, -0.72]], knee: [0.2, -0.4, 1], hands: [[0.14, 0.32, 0.92], [0.13, 0.3, 0.9]], elbow: [1, 0.2, -0.2], head: -0.7 };
const KNEELING = { pelvis: [0.42, -0.3], tilt: 1.05, chest: 1.12, feet: [[0.13, 0.22, -1.02], [0.16, 0.36, -0.94]], knee: [0.3, -1, 0.4], hands: [[0.05, 0.3, 0.5], [0.05, 0.24, 0.5]], elbow: [0.9, -0.3, -0.3], head: -0.55 };
const copy = (way) => JSON.parse(JSON.stringify(way));
/** out = a changed into b by k */
const blend = (out, a, b, k) => {
  for (const key in a) if (typeof a[key] === 'number') out[key] = lerp(a[key], b[key], k); else if (Array.isArray(a[key])) a[key].forEach((v, i) => { if (typeof v === 'number') out[key][i] = lerp(v, b[key][i], k); else v.forEach((w, j) => { if (typeof w === 'number') out[key][i][j] = lerp(w, b[key][i][j], k); }); });
};

const crew = () => [
  { name: 'elder', outfit: 'elder', seed: 702, pose: 'custom', way: copy(SEATED), x: -2.42, z: -0.5, facing: 1.32 },
  { name: 'captain', outfit: 'captain', seed: 811, pose: 'custom', way: copy(LOOKOUT), x: -4.75, z: 0.62, facing: -1.0 },
  { name: 'friend', outfit: 'diver', seed: 937, pose: 'custom', way: copy(SQUAT), x: -1.62, z: 1.18, facing: 2.35 },
  { name: 'lead', outfit: 'boatman', seed: 946, pose: 'custom', way: copy(HAULING), x: -3.35, z: 1.2, facing: 0 },
  { name: 'boatman', outfit: 'porter', seed: 958, pose: 'custom', way: copy(SEATED), x: -3.3, z: -0.72, facing: 1.0 },
  // The same two men again as they are in the water, and he who takes the skins from them
  { name: 'swimmer', outfit: 'diver', seed: 937, pose: 'custom', way: copy(FALLING), x: 1.2, z: 4.6, facing: 0.4, y: -1, wet: true },
  { name: 'own', outfit: 'diver', seed: 929, pose: 'custom', way: copy(FALLING), x: 2.6, z: 4.2, facing: 0.2, y: -1, wet: true },
  { name: 'saib', outfit: 'boatman', seed: 913, pose: 'custom', way: copy(HAULING), x: 2.0, z: 1.22, y: 0.62, facing: 0, wet: true }
];

export async function create(tale) {
  const { sea, sky, camera, input, hud } = tale, group = new THREE.Group();
  const cast = crew(), vessel = createVessel({ sail: 'hoisted', crew: cast, anchored: true }), { frame } = vessel, who = Object.fromEntries(vessel.people.people.map((p) => [p.role.name, p]));
  group.add(frame);
  await tale.step('Emptying the last jar');
  const m = new Masonry({ x: 0, z: 0 }), floor = vessel.deckAt(JAR.x, JAR.z);
  jar(m, { x: JAR.x, y: floor, z: JAR.z, turn: 0.4 }, { h: JAR.h, stand: true, seed: 7 });
  frame.add(meshOf(m, periodMaterial({ moving: true }), 'LastJar'));
  const MOUTH = V(JAR.x, floor + 0.32 + JAR.h, JAR.z); // of the jar
  const wood = plainMaterial(), still = stillMaterial(), ladle = createLadle(wood, still), stream = createStream(), skins = createSkins(4);
  const inJar = new THREE.Mesh(new THREE.CircleGeometry(JAR.h * 0.135, 24).rotateX(-Math.PI / 2), still);
  frame.add(inJar);
  group.add(ladle.group, stream.group, skins.mesh);
  const right = createHand(-1, { upper: true }), left = createHand(1, { upper: true }), hands = [right, left];
  for (const h of hands) { group.add(h.group); h.mesh.castShadow = h.above.castShadow = false; }
  await tale.step('Looking for the spring');
  const spring = await createSpring({ sky, hull: { x: 0, z: 0, length: 11.4, beam: 3.7 } }), { ropes, bubbles, dust, shoals, press } = spring;
  group.add(spring.group);
  await tale.step('Waiting for the sea cows');
  const herd = createDugongs(2);
  group.add(herd.mesh);

  // --- The state of things
  const eye = V(), before = V(), speed = V(), cow = { at: V(0, -60, 0), turn: new THREE.Quaternion(), size: 1, beat: 0, hard: 0.2, head: 0, look: 0, flap: [0, 0], sweep: [0, 0], arch: 0, breath: 0, x: 0, z: 0, heading: 0, nose: 0, tip: 0 }, calf = { ...cow, at: V(0, -60, 0), turn: new THREE.Quaternion(), size: 0.56, flap: [0, 0], sweep: [0, 0] };
  const mine = { at: V(), turn: new THREE.Quaternion(), fill: 0, shake: 0, size: 1 }, his = { at: V(), turn: new THREE.Quaternion(), fill: 0, shake: 0, size: 1 }, spare = { at: V(), turn: new THREE.Quaternion(), fill: 0, size: 1, air: 1 };
  let stage = 'wait', t = 0, yaw = 0, pitch = 0, roll = 0, silent = 9, fov = 0, onDeck = true, dive = 0, breath = 1, down = 0, filled = 0, holding = false, held = 0, idle = 0, warm = 4, sun = 0, heart = 0, scarce = 0, puff = 2, cut = 0, next = null, near = 0, told = 0, stream0 = 0, mud = 0, full = 0, sips = 0, stirred = 0, push = 0;
  const scoop = { at: V(), turn: new THREE.Quaternion(), full: 0.3, by: 0 }; // the ladle, in the boat's metres; by: 0 in one's own hand, 1 in the old man's

  // Scratch
  const a = V(), b = V(), c = V(), d = V(), f = V(), r = V(), u = V(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), m4 = new THREE.Matrix4(), corner = V(), way = V(), euler = new THREE.Euler(), aim = { yaw: 0, pitch: 0 }, sag = V(), eyeWorld = V();
  const turned = (x, y, z, order = 'XYZ') => euler.set(x, y, z, order);
  const say = (text, s) => hud.say(text, s);
  const once = (n, run) => { if (told < n) { told = n; run(); } };

  const put = (hand, p, turn, k) => { hand.group.position.lerp(p, k); hand.group.quaternion.slerp(turn, k); };
  /** A hand closed round something at `at` that runs along `up`; fingers: the way they point before they close */
  const hold = (hand, at, up, fingers, k) => {
    const s = hand.side < 0 ? 1 : -1;
    f.copy(fingers).addScaledVector(up, -fingers.dot(up)).normalize();
    r.copy(up).multiplyScalar(Math.cos(0.4)).addScaledVector(f, -Math.sin(0.4)).normalize();
    f.addScaledVector(r, -f.dot(r)).normalize();
    r.multiplyScalar(s);
    u.crossVectors(f, r);
    q.setFromRotationMatrix(m4.makeBasis(r, u, f));
    put(hand, a.copy(at).addScaledVector(u, 0.036).addScaledVector(f, -0.083), q, k);
  };
  const inView = (x, y, z, out) => out.set(x, y, z).applyQuaternion(camera.quaternion).add(camera.position);
  const elbow = (hand, x, y, z) => hand.elbow(inView(hand.side < 0 ? x : -x, y, z, corner));
  const world = (x, y, z, out) => frame.localToWorld(out.set(x, y, z));
  const lookAt = (p) => { const x = p.x - eye.x, y = p.y - eye.y, z = p.z - eye.z; aim.yaw = Math.atan2(-x, -z); aim.pitch = Math.atan2(y, Math.hypot(x, z)); return aim; };
  const seat = (p, x, z, facing, y) => { p.x = x; p.z = z; p.facing = facing; p.role.y = y; };
  const upright = () => innerWidth < innerHeight;

  const to = (name) => { stage = name; t = 0; idle = 0; told = 0; START_OF[name]?.(); };
  /** A cut: the picture goes dark for a moment, and what is done meanwhile is not seen */
  const cutTo = (name, seconds = 0.35) => { if (cut) return; cut = seconds; next = { name, seconds }; hud.offer(''); hud.dim(1, seconds); };

  const START_OF = {
    last() { onDeck = true; vessel.turn = SWUNG; scoop.by = 0; scoop.full = 0.32; hud.goal('Share the last water'); say('The last jar. The ladle scrapes on the bottom, and what comes up is one mouthful.', 6); },
    gives() { hud.offer(''); hud.goal(''); },
    marks() { say('The captain knows the place by two marks: a sandbank with birds on it, and behind it the tallest palm on the shore.', 7); },
    skin() { hud.goal('Take the skin'); hud.offer('Take the skin', 'skin'); say('“Three fathoms,” calls the man at the lead. Down there sweet water comes out of the sea bed.', 6); },
    ready() { hud.goal('Go down to the spring'); hud.offer('Jump', 'dive'); say('It is an empty goatskin. In Arabic one word, ayn, means an eye and a spring.', 7); },
    plunges() {
      onDeck = false;
      vessel.turn = 0;
      hud.goal('');
      hud.offer('');
      eye.set(3.9, VENT.y + 0.75, 9.6);
      lookAt(a.set(1.9, -0.9, 4.2));
      yaw = aim.yaw; pitch = aim.pitch;
      tale.sound?.cue('dive', { strength: 1 });
    },
    down() {
      dive++;
      eye.copy(START);
      if (dive > 1) eye.x += 0.3;
      speed.set(0, 0, 0);
      lookAt(a.set(VENT.x - 0.2, VENT.y + 0.9, VENT.z));
      yaw = aim.yaw + 0.25; pitch = -0.2;
      down = 0;
      filled = 0;
      breath = 1;
      hud.goal('Swim to the spring');
      hud.mark(a.clone().copy(VENT).setY(VENT.y + 0.7), dive === 1 ? 'The spring' : '');
      hud.offer('Swim down', 'dive');
      if (dive === 1) say('Shallow water, full of light. Look for the place where it trembles.', 5);
    },
    fills() {
      hud.mark(null);
      hud.goal('Fill the skin');
      hud.offer('Hold it there', 'skin');
      held = 0;
      say(dive === 1 ? 'It shivers like the air over a fire, and it is cooler than the sea. Hold the neck of the skin over it.' : 'Your friend holds his skin beside yours. Nobody has to hurry.', 6);
    },
    ties() { hud.goal(''); hud.offer('Tie it', 'knot'); say('Full. Sweet water floats on salt water, so the skin tugs upwards.', 5); },
    rises() { hud.offer(''); hud.goal(''); say('You let it pull you up.', 4); },
    air() { hud.breath(null); say('Out of the water the same skin weighs as much as a small boy.', 5); },
    meets() { hud.offer(''); hud.goal(''); say('All at once the fish are gone.', 3); near = 0; },
    follows() { hud.offer(''); },
    along() { say('They have to breathe, as you do.', 4); },
    blows() { hud.breath(null); },
    pours() { onDeck = true; vessel.turn = SWUNG; setUnder(false); full = 0; hud.goal('Fill the jar'); hud.offer('Pour', 'skin'); scoop.by = 1; scoop.full = 0; say('Four skins, and the jar will be full.', 4); },
    offered() { hud.goal('Drink'); hud.offer('Drink', 'ladle'); say('This time the oldest man gives the ladle to you first.', 5); },
    drinks() { hud.offer(''); hud.goal(''); },
    round() { say('One ladle goes round. Everybody drinks, and then everybody washes the salt off his face.', 6); }
  };

  /** The rest of the way in one's own time: the view goes back to what matters when nobody turns it */
  const guide = (dt, toYaw, toPitch, s, after = 1.4) => { if (silent < after) return; const k = toward(dt, s); if (toYaw !== null) yaw += wrap(toYaw - yaw) * k; if (toPitch !== null) pitch += (toPitch - pitch) * k; };

  /** Lays a dugong into the world by where it is, the way it goes, and how its nose is tipped (less than 0: down) */
  const lay = (o, x, y, z) => { o.at.set(x, y, z); o.turn.setFromEuler(turned(-o.nose, o.heading, o.tip, 'YXZ')); };

  /** The mother's way through the meadow, s: m along it */
  const WAY = new THREE.CatmullRomCurve3([V(-8.6, 0, 9.3), V(-6.4, 0, 9.0), V(-4.2, 0, 8.3), V(-2.2, 0, 7.9), V(-0.6, 0, 7.45), V(0.22, 0, 7.12)]);
  const OUT = new THREE.CatmullRomCurve3([V(0.22, VENT.y + 0.66, 7.12), V(1.1, VENT.y + 1.0, 6.2), V(2.1, VENT.y + 1.7, 5.2), V(3.6, VENT.y + 2.7, 4.8), V(5.2, VENT.y + 3.9, 5.4), V(6.6, -0.62, 6.6)]);
  const cows = (dt, elapsed) => {
    const seen = ['meets', 'follows', 'along', 'blows'].includes(stage) || (warm > 0 && warm < 3);
    herd.mesh.visible = seen;
    if (!seen) { press[0].value.y = press[1].value.y = 99; shoals.press.set(0, -99, 0); return; }
    wetness.value = stage === 'blows' ? 1 : 0;
    if (warm > 0) { cow.nose = calf.nose = 0; lay(cow, 0, VENT.y + 1, 9); lay(calf, 1, VENT.y + 1, 9); }
    else if (stage === 'meets') {
      // Grazing: a slow push with the tail now and then, the snout in the ground, a cloud behind it
      const k = ease(clamp((t - 0.6) / 11.5)), s = lerp(0.1, 1, k * 0.55 + clamp((t - 0.6) / 11.5) * 0.45), up = span(10.6, 12.2, t);
      WAY.getPointAt(clamp(s), a);
      WAY.getTangentAt(clamp(s), b);
      cow.heading = lerp(Math.atan2(b.x, b.z), Math.atan2(eye.x - a.x, eye.z - a.z) + 0.42, up * 0.8);
      cow.nose = lerp(-0.17 + 0.03 * Math.sin(elapsed * 0.9), 0.02, up);
      cow.head = lerp(0.42 + 0.07 * Math.sin(elapsed * 1.9), -0.04, up);
      cow.look = 0.1 * Math.sin(elapsed * 0.6) * (1 - up) - 0.22 * up;
      cow.beat -= dt * lerp(1.7, 1.1, up);
      cow.hard = lerp(0.24, 0.12, up);
      cow.arch = -0.12 * (1 - up);
      cow.tip = 0.05 * Math.sin(elapsed * 0.7);
      lay(cow, a.x, height(a.x, a.z) + lerp(0.4, 0.68, up) + 0.02 * Math.sin(elapsed * 1.1), a.z);
      cow.flap[0] = cow.flap[1] = -0.05 + 0.1 * Math.sin(elapsed * 0.8);
      cow.sweep[0] = 0.25 * Math.sin(elapsed * 0.9); cow.sweep[1] = -cow.sweep[0];
      if ((mud -= dt) < 0 && up < 0.5 && t < 11) { mud = 0.1; herd.snout(cow, c); c.y = height(c.x, c.z) + 0.05; dust.puff(c, 3, 0.3, 0.13, d.set(-b.x * 0.16, 0.07, -b.z * 0.16), 5, 0.4); }
      const s2 = clamp(s - 0.16 - 0.02 * Math.sin(elapsed * 0.3)) || 0.001;
      WAY.getPointAt(s2, a);
      WAY.getTangentAt(s2, b);
      calf.heading = Math.atan2(b.x, b.z) + 0.12 * Math.sin(elapsed * 0.5);
      calf.nose = 0.05 + 0.06 * Math.sin(elapsed * 0.7); calf.head = 0.1 + 0.1 * Math.sin(elapsed * 1.1); calf.look = -0.25 * up;
      calf.beat -= dt * 2.6; calf.hard = 0.32;
      lay(calf, a.x + b.z * 0.62, height(a.x, a.z) + 0.78 + 0.05 * Math.sin(elapsed * 0.8), a.z - b.x * 0.62);
    } else if (stage === 'follows' || stage === 'along') {
      const T = stage === 'follows' ? t : t + 5.2, s = clamp(0.5 * (T / 9) ** 2 + 0.5 * T / 9);
      for (const [o, late, off, far] of [[cow, 0, 0, 0], [calf, 0.13, 0.5, 0.25]]) {
        const k = clamp(s - late) || 0.0001;
        OUT.getPointAt(k, a);
        OUT.getTangentAt(k, b);
        const go = toward(dt, 0.7);
        o.heading += wrap(Math.atan2(b.x, b.z) - o.heading) * go;
        o.nose += (Math.asin(clamp(b.y, -1, 1)) * 0.95 - o.nose) * go;
        o.head += (0.12 - o.head) * go;
        o.look *= 1 - go;
        o.tip += ((T < 3 ? -0.3 : 0.1) - o.tip) * toward(dt, 1);
        o.beat -= dt * (o === cow ? 3.1 : 4.3);
        o.hard += (0.85 - o.hard) * go;
        o.arch *= 1 - go;
        o.flap[0] = o.flap[1] = -0.35; o.sweep[0] = -0.35; o.sweep[1] = -0.35;
        // (from where it stood it comes over onto the line)
        const in2 = o === calf ? span(0, 2.2, T) : 1;
        lay(o, lerp(o.at.x, a.x - b.z * off, in2), lerp(o.at.y, a.y + far, in2), lerp(o.at.z, a.z + b.x * off, in2));
      }
      if (T < 1.4 && (mud -= dt) < 0) { mud = 0.1; dust.puff(a.set(cow.at.x - 0.9, height(cow.at.x, cow.at.z) + 0.1, cow.at.z + 0.7), 3, 0.7, 0.2, d.set(-0.2, 0.1, 0.1), 5, 0.35); }
    } else if (stage === 'blows') {
      // Two snouts come out of the water, blow, and go under again
      for (const [o, i] of [[cow, 0], [calf, 1]]) {
        // (across the view from left to right, the calf on the far side); as they go down they turn away, and their tails stand over the water
        const T = t - i * 0.55, rise = span(0.1, 1.0, T), roll2 = span(2.4, 4.0, T), x = 6.2 + i * 0.75 - T * 0.32, z = 5.35 - i * 0.05 + T * 0.42, y = sea.heightAt(x, z);
        o.heading = -0.65 + 1.25 * span(2.2, 3.8, T); o.head = -0.06; o.look = 0; o.arch = 0.6 * roll2; o.hard = lerp(0.35, 0.12, roll2); o.beat -= dt * 2; o.tip = 0; o.flap[0] = o.flap[1] = 0.1; o.sweep[0] = o.sweep[1] = 0;
        o.nose = lerp(0.24, -0.62, roll2);
        o.breath = span(0.75, 0.95, T) * span(2.3, 1.9, T);
        lay(o, x, y - lerp(0.7, 0.17 * o.size, rise) - 0.22 * roll2 - 1.3 * span(3.7, 5.4, T), z);
      }
    }
    herd.put(0, cow);
    herd.put(1, calf);
    press[0].value.set(cow.at.x, cow.at.y - 0.25, cow.at.z, 0.95);
    press[1].value.set(calf.at.x, calf.at.y - 0.2, calf.at.z, 0.5);
    shoals.press.copy(cow.at);
  };

  /** Everybody: on deck, or in the water */
  const people = (dt, elapsed) => {
    const wet = !onDeck;
    for (const p of vessel.people.people) p.hidden = warm > 0 ? false : Boolean(p.role.wet) !== wet && !(wet && ['captain', 'boatman'].includes(p.role.name));
    const { elder, captain, friend, lead, swimmer, own, saib } = who;
    if (onDeck) {
      // The old man: holds out his hands, drinks, gives it back
      const w = elder.role.way, drink = stage === 'gives' ? span(1.5, 2.5, t) * span(5.4, 4.6, t) : stage === 'round' ? span(0.4, 1.4, t) * span(5.4, 4.6, t) : 0, ask = stage === 'last' ? 0.6 * span(2, 4, t) : stage === 'gives' ? span(0, 0.8, t) * span(6, 5.2, t) : stage === 'offered' || (stage === 'pours' && full >= 1) ? 1 : 0;
      const lay2 = (i, x, y, z) => { w.hands[i][0] += (x - w.hands[i][0]) * toward(dt, 0.22); w.hands[i][1] += (y - w.hands[i][1]) * toward(dt, 0.22); w.hands[i][2] += (z - w.hands[i][2]) * toward(dt, 0.22); };
      lay2(0, lerp(lerp(0.1, 0.07, ask), 0.05, drink), lerp(lerp(0.22, 0.52, ask), 0.68, drink), lerp(lerp(0.26, 0.42, ask), 0.2, drink));
      lay2(1, lerp(lerp(0.08, 0.05, ask), 0.09, drink), lerp(lerp(0.24, 0.5, ask), 0.66, drink), lerp(lerp(0.27, 0.45, ask), 0.24, drink));
      w.head = lerp(0.04, -0.3, drink);
      w.chest = lerp(0.16, lerp(0.26, 0.06, drink), Math.max(ask, drink));
      captain.role.way.head = -0.06 + 0.04 * Math.sin(elapsed * 0.4);
      captain.facing = -1.0 + 0.16 * Math.sin(elapsed * 0.23);
      // The lead goes up and down in the hands of the man at the rail
      const l = lead.role.way, sw = Math.sin(elapsed * 1.4);
      l.hands[0][1] = 0.98 + 0.12 * sw; l.hands[1][1] = 0.86 - 0.12 * sw;
      const offer = stage === 'skin' ? span(0, 0.8, t) : 0, h = friend.role.way, o = who.boatman.role.way;
      h.hands[0][1] = lerp(0.36, 0.58, offer); h.hands[1][1] = lerp(0.34, 0.6, offer); h.hands[0][2] = lerp(0.4, 0.5, offer); h.hands[1][2] = lerp(0.42, 0.52, offer);
      if (stage === 'round') {
        // The salt is washed off: both hands go up to the face and down over it
        for (const [W, off, y, z] of [[h, 0, 0.8, 0.42], [o, 1.7, 0.66, 0.22]]) { const s = 0.5 - 0.5 * Math.cos(t * 1.5 + off); for (const i of [0, 1]) { W.hands[i][0] = 0.055; W.hands[i][1] = lerp(y - 0.3, y, s); W.hands[i][2] = lerp(z + 0.08, z, s); } W.head = 0.15 * s; }
      }
      return;
    }
    // Hauling at the rail while a skin comes up
    const haul = stage === 'air' ? 1 : 0, g = saib.role.way, w = elapsed * 5;
    saib.role.haul = (saib.role.haul || 0) + (haul - (saib.role.haul || 0)) * toward(dt, 0.3);
    g.hands[0][1] = 0.98 + 0.15 * Math.sin(w) * saib.role.haul; g.hands[1][1] = 0.86 - 0.15 * Math.sin(w) * saib.role.haul;
    own.hidden = stage !== 'plunges' && warm <= 0;
    if (stage === 'plunges') {
      for (const [p, late, x, z] of [[own, 0.15, 2.5, 4.3], [swimmer, 0.75, 1.0, 4.7]]) {
        const T = t - late, deep = T < 0 ? 1.4 - 4 * (T + 0.6) ** 2 * (T > -0.6 ? 1 : 0) : 0.0, y = T < 0 ? deep : -1.7 * (1 - Math.exp(-T * 2.6)) - 0.42 * Math.max(0, T - 0.8), swim = span(1.1, 2.4, T);
        blend(p.role.way, FALLING, SWIMMING, swim);
        kick(p, elapsed, swim);
        seat(p, x - 0.25 * swim * T, z + 0.32 * Math.max(0, T - 1), 0.5 - 0.7 * (p === own ? 0 : -0.6), y - 0.9 - 0.25 * swim);
        if (T > 0 && !p.role.in) { p.role.in = true; bubbles.burst(a.set(x, -0.5, z), 46, 0.42, 0.017, 0.35); tale.sound?.cue('bubbles', { strength: 0.8 }); }
        if (T > 0 && T < 2.6 && (p.role.next = (p.role.next || 0) - dt) < 0) { p.role.next = 0.07; bubbles.burst(a.set(p.x, p.role.y + 0.5 + swim * 0.6, p.z), 3, 0.16, 0.012); }
      }
    } else {
      const p = swimmer, W = p.role.way;
      if (stage === 'down') {
        // He swims ahead, a little to the right
        const k = clamp((START.y - eye.y) / (START.y - DOWN.y));
        blend(W, SWIMMING, KNEELING, span(0.72, 1, k));
        kick(p, elapsed, 1 - span(0.72, 1, k));
        const e = span(0, 0.86, k + 0.06 * Math.min(1, t));
        seat(p, lerp(1.2, HIS.x, e), lerp(5.4, HIS.z, e), lerp(-0.1, HIS.facing, span(0.55, 1, k)), lerp(-3.1, HIS.y - 0.02, e));
      } else if (['fills', 'ties', 'meets'].includes(stage)) {
        // On the other side of the spring, so that one sees him through its shimmer; he is the first to hear the sea cows, and turns
        blend(W, KNEELING, KNEELING, 0);
        W.feet[0][1] = 0.22 + 0.05 * Math.sin(elapsed * 1.7); W.feet[1][1] = 0.36 + 0.05 * Math.sin(elapsed * 1.7 + 2);
        seat(p, HIS.x + 0.02 * Math.sin(elapsed * 0.7), HIS.z, HIS.facing + (stage === 'meets' ? 1.5 * span(0.1, 1.5, t) : 0), HIS.y + 0.02 * Math.sin(elapsed * 0.9));
        if ((p.role.next = (p.role.next || 1) - dt) < 0) { p.role.next = 3.5 + Math.random() * 3; bubbles.burst(a.set(p.x + 0.3, p.role.y + 0.75, p.z + 0.2), 4, 0.05, 0.008); }
      } else if (['rises', 'along', 'follows'].includes(stage)) {
        const k = stage === 'follows' ? 0 : t;
        blend(W, KNEELING, FALLING, span(0, 1.5, k));
        seat(p, HIS.x, HIS.z - 0.3 * k, HIS.facing + (stage === 'rises' ? 0 : 1.5), Math.min(-1.5, HIS.y + 0.28 * k * k));
      } else seat(p, 0.2 + 0.05 * Math.sin(elapsed), 3.6, 2.6, -1.36 + sea.heightAt(0.2, 3.6)), blend(W, FALLING, FALLING, 0), W.hands[0][1] = 1.35, W.hands[1][1] = 1.3;
    }
  };
  const kick = (p, elapsed, k) => { const s = Math.sin(elapsed * 6 + p.role.seed) * 0.16 * k, W = p.role.way; W.feet[0][2] += s; W.feet[1][2] -= s; W.feet[0][1] += s * 0.3; W.feet[1][1] -= s * 0.3; W.hands[0][0] += 0.1 * k * (1 + Math.sin(elapsed * 3)); W.hands[1][0] += 0.1 * k * (1 + Math.sin(elapsed * 3)); };

  /** The skins, the ladle and the ropes, and the hands at them */
  const things = (dt, elapsed) => {
    const quick = toward(dt, 0.09), pose = toward(dt, 0.09), { elder, friend, swimmer, saib } = who;
    let ownRope = false;
    right.group.visible = left.group.visible = true;
    skins.put(3, { ...spare, at: a.set(0, -90, 0), size: 0 });
    if (onDeck) {
      ladle.group.visible = true;
      const holdsSkin = stage === 'ready' || stage === 'pours' || (stage === 'skin' && t < -1);
      // The ladle: in the jar, in one's hand, at his mouth
      d.copy(MOUTH).add(V0.set(0.02, lerp(-0.26, 0.2, span(0.9, 2.4, stage === 'last' ? t : 9)), 0));
      if (stage === 'last') d.x += 0.1 * span(1.4, 2.8, t);
      const goes = stage === 'last' ? 0 : stage === 'gives' ? span(0.15, 1.25, t) : 1;
      const drink = stage === 'gives' ? span(2.2, 3.0, t) * span(5.2, 4.6, t) : stage === 'round' ? span(1.0, 1.8, t) * span(5.2, 4.6, t) : 0;
      scoop.at.lerpVectors(d, handsOf(elder, a), goes);
      // (its stick points to whoever holds it: first to oneself, then to him)
      scoop.turn.setFromEuler(turned(drink * 0.7 + (stage === 'last' ? -0.55 * span(1.6, 0.4, t) : 0), lerp(Math.PI / 2 + 0.12, Math.PI / 2 + 0.9, goes), 0, 'YXZ'));
      if (stage === 'gives' && t > 2.8) scoop.full = Math.max(0, scoop.full - dt * 0.3);
      if (stage === 'offered' || stage === 'drinks') {
        const k = stage === 'offered' ? span(0, 1, t) * 0.35 : 0.35 + 0.65 * span(0, 1.1, t), back = stage === 'drinks' ? span(4.2, 5.2, t) : 0;
        scoop.full = stage === 'offered' ? 0.92 : clamp(0.92 - 0.8 * span(1.4, 3.9, t));
        frame.worldToLocal(inView(0.0, -0.135 + 0.035 * span(1, 1.6, stage === 'drinks' ? t : 0) - 0.5 * back, -0.2 - 0.1 * back, a));
        scoop.at.lerpVectors(handsOf(elder, b), a, stage === 'offered' ? k : ease(k));
        frame.getWorldQuaternion(q2).invert();
        q.setFromEuler(turned(0, yaw - Math.PI - 0.6, 0, 'YXZ'));
        scoop.turn.slerp(q.multiply(q2.setFromEuler(turned(-0.42 * span(1.3, 3.6, stage === 'drinks' ? t : 0), 0, 0))), clamp(k * 1.6 - 0.4));
      }
      ladle.group.position.copy(world(scoop.at.x, scoop.at.y, scoop.at.z, a));
      ladle.group.quaternion.copy(frame.getWorldQuaternion(q)).multiply(scoop.turn);
      ladle.group.updateMatrixWorld();
      ladle.fill(scoop.full);
      const inHand = stage === 'last' || (stage === 'gives' && t < 1.1) || (stage === 'drinks' && t > 0.5);
      if (inHand) {
        ladle.group.localToWorld(b.set(0, 0.095, 0.36));
        way.set(0, 0.25, 1).applyQuaternion(ladle.group.quaternion).normalize();
        inView(0.05, 0.0, -1, c).sub(camera.position).normalize();
        hold(right, b, way, stage === 'drinks' ? c.set(-0.8, 0.1, -0.4).applyQuaternion(camera.quaternion) : c.set(-1, -0.15, -0.3).applyQuaternion(camera.quaternion), quick);
        right.pose('handle', pose);
      } else if (!holdsSkin && stage !== 'skin') { put(right, inView(0.3, -0.62, -0.3, a), q2.copy(camera.quaternion).multiply(HALF), toward(dt, 0.25)); right.pose('rest', pose); }
      elbow(right, 0.38, -0.5, -0.02);

      // The skins: his on his knees, one's own in both hands
      friend.rig.handAt(0, b); friend.rig.handAt(1, c);
      a.copy(b).lerp(c, 0.5);
      if (stage === 'last' || stage === 'gives' || stage === 'marks' || stage === 'skin') {
        mine.at.copy(world(a.x, a.y + 0.03, a.z, d));
        mine.turn.copy(frame.getWorldQuaternion(q)).multiply(q2.setFromEuler(turned(0, friend.facing + 0.2, 2.1, 'YXZ')));
        mine.fill = 0; mine.shake = 0; mine.air = 0;
        his.size = 0;
      } else if (stage === 'ready') {
        inView(-0.03, -0.17, -0.55, a);
        mine.at.lerp(a, toward(dt, 0.16));
        mine.turn.slerp(q.copy(camera.quaternion).multiply(q2.setFromEuler(turned(-0.5, 0.2, 2.55, 'YXZ'))), toward(dt, 0.2));
        his.size = 0;
      } else {
        // Over the jar: the neck down, the body up in the arms of the friend
        push += ((stage === 'pours' && (holding || held > 0) && full < 1 ? 1 : 0) - push) * toward(dt, 0.35);
        world(MOUTH.x + 0.05, MOUTH.y + lerp(0.24, 0.17, push), MOUTH.z + 0.05, a);
        mine.at.lerp(a, toward(dt, 0.14));
        q.setFromUnitVectors(UP, V0.set(-0.36, lerp(-0.1, 0.75, push), 0.42).normalize());
        mine.turn.slerp(q2.copy(frame.getWorldQuaternion(q2)).multiply(q), toward(dt, 0.2));
        mine.fill = lerp(1, 0.0, clamp(full * 1.02)); mine.air = 1; mine.shake = 0.35 * push * (1 - full);
        mine.size = stage === 'pours' || stage === 'offered' ? 1 : 0;
        his.size = 1; his.fill = 1; his.shake = 0; his.air = 1;
        world(-1.02, vessel.deckAt(-1.02, 0.95) + 0.13, 0.98, his.at);
        his.turn.copy(frame.getWorldQuaternion(q)).multiply(q2.setFromEuler(turned(0, 0.4, 1.5, 'YXZ')));
      }
      if (stage === 'ready' || stage === 'pours') {
        way.set(0, 1, 0).applyQuaternion(mine.turn);
        hold(right, a.copy(mine.at).addScaledVector(way, 0.085), way, c.set(-0.9, 0, -0.5).applyQuaternion(camera.quaternion), quick);
        hold(left, b.copy(mine.at).addScaledVector(way, 0.19), way, c.set(0.9, 0.1, -0.5).applyQuaternion(camera.quaternion), quick);
        right.pose('grip', pose); left.pose('open', pose);
        elbow(left, 0.36, -0.5, 0);
      } else { put(left, inView(-0.3, -0.62, -0.3, a), q2.copy(camera.quaternion).multiply(HALF), toward(dt, 0.25)); left.pose('rest', pose); elbow(left, 0.36, -0.55, 0); if (stage === 'skin') { put(right, inView(0.3, -0.62, -0.3, a), q2.copy(camera.quaternion).multiply(HALF), toward(dt, 0.25)); } }
      if (stage === 'round') right.group.visible = left.group.visible = false;
      // What runs into the jar
      const runs = stage === 'pours' && push > 0.6 && full < 1;
      stream0 = clamp(stream0 + (runs ? dt * 2.6 : -dt * 5));
      way.set(0, -1, 0).applyQuaternion(mine.turn);
      stream.set(mine.at, world(MOUTH.x + 0.01, MOUTH.y - lerp(0.42, 0.12, full), MOUTH.z + 0.01, b), runs || warm > 0 ? 1 : 0, warm > 0 ? 1 : stream0, c.set(way.x * 0.12, 0, way.z * 0.12)); // (once at the start as well, so that it is ready)
      const level = stage === 'last' || stage === 'gives' || stage === 'marks' || stage === 'skin' || stage === 'ready' ? 0 : stage === 'pours' ? 0.35 + 0.6 * full : 0.97;
      inJar.visible = level > 0.05;
      inJar.position.set(MOUTH.x, MOUTH.y - lerp(0.3, 0.06, level), MOUTH.z);
      still.userData.stir.value = runs ? 1 : 0.16;
    } else {
      ladle.group.visible = inJar.visible = false;
      stream.set(a, a, 0, 0);
      mine.air = his.air = 0;
      mine.size = 1; his.size = 1;
      if (stage === 'plunges') {
        who.own.rig.handAt(0, a); mine.at.copy(world(a.x, a.y, a.z, b)); mine.fill = 0; mine.turn.setFromEuler(turned(-0.4, 0.4, 0.3));
        right.group.visible = left.group.visible = false;
      } else if (stage === 'fills' || stage === 'ties' || stage === 'meets' || stage === 'follows') {
        const on = stage !== 'fills' || held > 0 ? 1 : 0, k = filled / FULL;
        push += (on - push) * toward(dt, 0.25);
        // (what goes into the skin does not shimmer over it)
        spring.strength.value += ((stage === 'fills' && held > 0 ? 0.3 : 1) - spring.strength.value) * toward(dt, 0.5);
        // Beside the spring as long as nobody holds it there; the fuller it is, the more it stands up
        a.set(lerp(NECK.x - 0.16, NECK.x, push), NECK.y + lerp(0.03, 0, push) + 0.006 * Math.sin(elapsed * 11) * push, lerp(NECK.z - 0.2, NECK.z, push));
        if (stage === 'ties') { a.x += 0.2; a.z -= 0.2; a.y += 0.12 + 0.02 * Math.sin(elapsed * 1.3); }
        // (while the sea cows are there one has forgotten it: it floats at one's side)
        else if (stage !== 'fills') inView(0.5, -0.85, -0.5, a);
        mine.at.lerp(a, toward(dt, 0.12));
        q.setFromEuler(turned(0.1 * Math.sin(elapsed * 0.9) * k + lerp(0.35, -0.05, k), 5.1, 0.07 * Math.sin(elapsed * 1.1) - 0.1, 'YXZ'));
        mine.turn.slerp(q, toward(dt, 0.25));
        mine.fill = clamp(k);
        mine.shake = (stage === 'fills' && held > 0 ? 0.55 : 0.1) * (0.3 + k);
      } else if (stage === 'rises' || stage === 'along') {
        spring.strength.value += (1 - spring.strength.value) * toward(dt, 0.5);
        if (stage === 'rises') inView(0.17, -0.2, -0.52, a); else inView(0.27, -0.42, -0.5, a);
        mine.fill = 1;
        mine.at.lerp(a, toward(dt, 0.1));
        q.setFromEuler(turned(0.12 * Math.sin(elapsed * 1.7), yaw, -0.32, 'YXZ'));
        mine.turn.slerp(q, toward(dt, 0.2));
        mine.shake = 0.15;
      } else if (stage === 'air' || stage === 'blows') {
        // It goes up along the boat's side on its rope, and hangs there with its neck up
        const k = span(0.6, 3.2, t);
        world(2.05, 0, 2.35, a);
        b.set(a.x, lerp(-0.1, 1.5, k), a.z);
        mine.at.lerp(b, toward(dt, 0.12));
        mine.turn.slerp(q.setFromEuler(turned(Math.PI + 0.12 * Math.sin(elapsed * 2) * k, 0.4, 0)), toward(dt, 0.25));
        mine.air = 1; mine.shake = 0.2 * (1 - k);
        mine.size = k > 0.98 || stage === 'blows' ? 0 : 1;
        if (mine.size) { saib.rig.handAt(1, c); ropes.set(0, b.copy(mine.at).add(V0.set(0, 0.03, 0)), world(c.x, c.y, c.z, d), null, 0.0075); ownRope = true; }
      } else {
        // Empty, it trails from one's left hand
        inView(-0.24, -0.27, -0.5, a);
        mine.at.lerp(a, toward(dt, 0.1));
        mine.turn.slerp(q.copy(camera.quaternion).multiply(q2.setFromEuler(turned(0.9 + 0.1 * Math.sin(elapsed * 1.7), 0.3, 0.25 + 0.1 * Math.sin(elapsed * 1.3)))), toward(dt, 0.22));
        mine.fill = 0; mine.shake = 0;
      }
      // His own
      const s = swimmer.rig;
      s.handAt(0, b); s.handAt(1, c);
      const hisFill = stage === 'fills' ? clamp(filled / FULL * 1.1) : ['ties', 'meets', 'rises', 'follows', 'along'].includes(stage) ? 1 : 0;
      his.fill += (hisFill - his.fill) * toward(dt, hisFill ? 0.6 : 0.05);
      his.at.copy(world(b.x, b.y - 0.02, b.z, a));
      q.setFromEuler(turned(lerp(1.7, 0.1, his.fill) + 0.08 * Math.sin(elapsed * 1.2), swimmer.facing + 0.4, 0.15));
      his.turn.slerp(q, toward(dt, 0.25));
      his.shake = stage === 'fills' ? 0.4 : 0.08;
      if (stage === 'air' || stage === 'blows') his.size = 0;

      // --- One's hands
      const swim = stage === 'down', glide = clamp(speed.length() / 0.9);
      if (stage === 'air' || stage === 'blows') {
        for (const [h, i] of [[right, 1], [left, -1]]) { inView(0.33 * i, 0, -0.42, a).setY(water.level.value - 0.03 + 0.012 * Math.sin(elapsed * 2 + i)); put(h, a, q2.setFromAxisAngle(UP, yaw + Math.PI - 0.3 * i), toward(dt, 0.2)); h.pose('rest', pose); elbow(h, 0.42, -0.45, 0.1); }
      } else if (stage !== 'plunges') {
        way.set(0, 1, 0).applyQuaternion(mine.turn);
        const carries = stage === 'rises' || stage === 'along';
        if (swim) {
          const w = Math.sin(elapsed * 2.6), open = Math.max(0, w);
          inView(0.16 + 0.16 * open * glide, -0.2 - 0.06 * (1 - open), -0.5 + 0.16 * open * glide, a);
          put(right, a, q2.copy(camera.quaternion).multiply(HALF).multiply(q.setFromEuler(turned(0.2, 0.25 - 0.5 * open * glide, -0.35 - 0.5 * open))), toward(dt, 0.12));
          right.pose('reach', pose);
          hold(left, a.copy(mine.at).addScaledVector(way, 0.05), way, c.set(0.45, 0.1, -0.9).applyQuaternion(camera.quaternion), quick);
          left.pose('grip', pose);
        } else {
          hold(right, a.copy(mine.at).addScaledVector(way, 0.055), way, c.set(carries ? -0.5 : -0.75, 0, -0.75).applyQuaternion(camera.quaternion), quick);
          hold(left, b.copy(mine.at).addScaledVector(way, carries ? 0.02 : 0.1), way, c.set(0.8, 0, -0.7).applyQuaternion(camera.quaternion), quick);
          right.pose('grip', pose); left.pose('grip', pose);
        }
        elbow(right, 0.36, -0.42, 0.02);
        elbow(left, 0.36, -0.42, 0.02);
      }
    }
    skins.put(0, mine);
    skins.put(1, his);
    if (!ownRope) ropes.set(0, mine.at, mine.at, null, 0);
    if (onDeck && warm <= 0) { who.lead.rig.handAt(1, a); world(a.x, a.y, a.z, b); c.copy(b); world(a.x, 0, 2.15, c).setY(-0.4); ropes.set(1, c, b, sag.set(0, 0, 0), 0.006); } else ropes.set(1, eye, eye, null, 0);
    // The cable by which the boat lies
    if (!onDeck) ropes.set(2, a.set(16.1, -0.6, 0.1), b.set(34, height(34, 3), 3), sag.set(0, -1.1, 0), 0.02); else ropes.set(2, eye, eye, null, 0);
  };
  const V0 = V();
  /** The middle between the old man's hands, a little over them (the boat's metres) */
  const handsOf = (p, out) => { p.rig.handAt(1, out); p.rig.handAt(0, corner); return out.lerp(corner, 0.45).add(V0.set(Math.sin(p.facing) * 0.05, 0.075, Math.cos(p.facing) * 0.05)); };

  /** Air or water: what is drawn, and what the water is told (as in chapters/bank.js) */
  const waters = (dt, elapsed) => {
    const level = sea.heightAt(eyeWorld.x, eyeWorld.z), deep = level - eyeWorld.y, wet = !onDeck && deep > -0.4, under = wet && deep > 0.35, showing = warm > 0 || wet;
    water.level.value = level;
    water.clock.value = elapsed;
    setUnder(showing);
    spring.below.visible = showing;
    // (the first four pictures get to know the materials in turn: all at once the bar would stand still)
    if (warm > 0) for (let i = 0; i < spring.below.children.length; i++) spring.below.children[i].visible = i < (4 - warm) * 4;
    sea.mesh.visible = sky.sky.visible = warm > 0 || !under;
    const near2 = wet && !under ? 0.11 : 0.08;
    if (camera.near !== near2) { camera.near = near2; camera.updateProjectionMatrix(); }
    water.near.value = near2;
    soaked.value = clamp(soaked.value + (wet && deep > 0 ? dt * 4 : -dt * 0.25));
    sun += ((under ? clamp(deep / 6) : 0) - sun) * toward(dt, 1);
    water.gain.value = 1 + 0.16 * sun;
    // (straight towards the sun the shafts would only be blots: there they are fainter)
    const at = water.sun.value, to2 = (-Math.sin(yaw) * at.x - Math.cos(yaw) * at.z) / (Math.hypot(at.x, at.z) || 1);
    beam.value.copy(BEAM).multiplyScalar(1 - 0.62 * span(0.3, 0.95, to2) * span(0.75, 0.2, pitch));
    const low = scarce = under ? clamp((0.24 - breath) / 0.24) : 0;
    water.faint.value += (low * 0.8 - water.faint.value) * toward(dt, 0.4);
    heart += dt * (1.1 + 1.0 * low);
    const beat = heart % 1;
    water.beat.value = Math.exp(-((beat - 0.12) ** 2) / 0.004) + 0.55 * Math.exp(-((beat - 0.36) ** 2) / 0.005);
    if (warm > 0) warm--;
  };

  let headUnder = false;
  const listen = () => {
    const { sound } = tale;
    if (!sound) return;
    const under = !onDeck && water.level.value - eyeWorld.y > 0 ? 1 : 0, far = eyeWorld.distanceTo(VENT);
    sound.set('under', under);
    sound.set('water', onDeck ? 0.35 : under ? 0.08 : 0.4);
    sound.set('creak', onDeck ? 0.4 : 0.2);
    sound.set('wind', onDeck ? 0.14 : 0.08);
    sound.set('gulls', onDeck ? 0.3 : 0);
    sound.set('well', under ? 0.9 * Math.exp(-far * 0.33) + 0.05 : 0, { at: VENT });
    sound.set('stream', onDeck && push > 0.6 && stage === 'pours' && full < 1 ? 0.9 : 0, { at: ladle.group.position });
    sound.set('heart', under ? 0.14 + 0.8 * scarce + (stage === 'meets' ? 0.3 * span(9, 12, t) : 0) : 0, { phase: heart % 1, rate: 1.1 + scarce });
    if (under && !headUnder) { headUnder = true; sound.cue('bubbles', { strength: 0.8 }); }
    if (!under && headUnder) { headUnder = false; if (!onDeck) sound.cue('surface'); }
  };

  // The shimmer bends the picture behind it, so on computers the half-made picture must be kept while this chapter runs (elsewhere it is
  // thrown away, which is quicker)
  const canvas = tale.stage.path.scenePass.renderTarget;
  const keep = (on) => { if (!canvas || PHONE || canvas.storeMultisampledColorBuffer === on) return; canvas.storeMultisampledColorBuffer = on; canvas.dispose(); };

  const keeps = [loss, sink, abyss, sideways, above, beam].map((one) => [one, one.value.clone()]);

  return {
    group, spring, herd, cow, calf,
    /** For whoever wants to look at one moment by itself: starts there, in the first dive or the second */
    skip(name, n = 2) { onDeck = false; vessel.turn = 0; dive = n; breath = 0.8; eye.copy(DOWN); if (name === 'air') eye.y = -0.2; to(name); if (name === 'meets') filled = FULL * 0.42; if (name === 'follows' || name === 'along' || name === 'ties' || name === 'rises') filled = FULL; },
    enter() {
      keep(true);
      tale.light('noon', 'dusk', 0.7);
      const bed = { n: 4, sample: () => [-5.6, -4000] };
      sea.setBed({ x0: -600, z0: -600, size: 1200, ...bed }, { x0: -9000, z0: -9000, size: 18000, ...bed });
      sea.setSwell(0.16);
      tale.shade([], { x: 4000, z: 4000 });
      // Shallow water over pale sand, late in the day: clearer and warmer than out on the bank
      loss.value.set(0.13, 0.055, 0.062);
      sink.value.set(0.09, 0.03, 0.028);
      abyss.value.setRGB(0.07, 0.24, 0.25);
      sideways.value.setRGB(0.1, 0.46, 0.5);
      above.value.setRGB(0.2, 0.66, 0.72);
      beam.value.copy(BEAM);
      spring.light();
      spring.strength.value = 1;
      water.faint.value = water.beat.value = 0;
      water.stream.value.set(0, 0);
      eye.set(DECK.x, vessel.deckAt(DECK.x, DECK.z) + DECK.up, DECK.z);
      vessel.turn = SWUNG;
      yaw = Math.PI / 2; pitch = -0.4;
      stage = 'last';
      this.update(0.016, 1);
      before.copy(camera.position);
      warm = 4;
      t = 0;
    },
    begin() { to('last'); },
    update(dt, elapsed) {
      t += dt;
      const go = input.read();
      const act = input.acted();
      // Holding: the finger on the button or a key; and whoever only taps gets there as well
      const pressed = ['Hold', 'KeyE', 'Space', 'Enter'].some((key) => input.held.has(key));
      held = Math.max(0, held - dt);
      if (pressed) held = Math.max(held, 0.15);
      if (act) held = 0.95;
      holding = held > 0 && !hud.reading;
      if (Math.abs(go.right) + Math.abs(go.down) > 0.0005) silent = 0; else silent += dt;
      yaw = wrap(yaw - go.right);
      pitch = clamp(pitch - go.down, -1.4, 1.4);
      idle += dt;
      if (cut && (cut -= dt) <= 0) { cut = 0; to(next.name); hud.dim(0, next.seconds * 1.6); }
      vessel.ride(dt, sea);
      // (never cut off by the mast or a man: on deck the head turns only so far)
      let wantFov = upright() ? 74 : 62;
      const floorAt = vessel.deckAt(DECK.x, DECK.z);

      if (stage === 'wait') { /* the page before */ }
      else if (stage === 'last') {
        guide(dt, lookAt(a.set(-1.75, floorAt + 0.92, 0.0)).yaw, aim.pitch, 0.7);
        if (t > 0.9) once(1, () => tale.sound?.cue('jar', { strength: 0.5 }));
        if (t > 2.6) once(2, () => hud.offer('Give it to him', 'ladle'));
        if ((told >= 2 && act) || t > 16) to('gives');
      } else if (stage === 'gives') {
        guide(dt, lookAt(a.set(-2.42, floorAt + 0.78, -0.42)).yaw, aim.pitch, 0.8, 0.8);
        if (t > 1.3) once(1, () => { scoop.by = 1; say('The oldest man drinks first. He leaves a little for the next.', 5); });
        if (t > 6.6) to('marks');
      } else if (stage === 'marks') {
        guide(dt, lookAt(a.set(-4.75, floorAt + 1.75, 0.5)).yaw, aim.pitch, 1.1, 0.8);
        wantFov -= 14 * span(0.4, 3, t) * span(6.6, 5.6, t);
        if (t > 3.6) once(1, () => tale.sound?.cue('splash', { at: world(-3.3, 0, 2.2, a), strength: 0.5 }));
        if (t > 6.4 || (act && t > 1.5)) to('skin');
      } else if (stage === 'skin') {
        guide(dt, lookAt(a.set(-1.5, floorAt + 0.55, 1.0)).yaw, aim.pitch, 0.7, 0.8);
        if (act || t > 14) { tale.sound?.cue('cloth', { strength: 0.6 }); to('ready'); }
      } else if (stage === 'ready') {
        eye.x += (-0.2 - eye.x) * toward(dt, 0.8);
        eye.z += (1.35 - eye.z) * toward(dt, 0.8);
        eye.y += (floorAt + 1.95 - eye.y) * toward(dt, 0.8);
        guide(dt, lookAt(a.set(0.6, 0.2, 5)).yaw, -0.55, 0.7, 0.8);
        if (act || t > 16) { tale.sound?.cue('breath'); cutTo('plunges', 0.28); }
      } else if (stage === 'plunges') {
        guide(dt, lookAt(a.set(1.9, lerp(-1.0, -2.2, span(0.6, 3.6, t)), 4.7)).yaw, aim.pitch, 0.5, 0.8);
        eye.y += dt * 0.05;
        eye.x -= dt * 0.12;
        if (t > 3.9) cutTo('down', 0.3);
      } else if (stage === 'down') {
        // One swims by oneself after a while; the button and the stick only hurry it on
        if (act) near = 1.5;
        near = Math.max(0, near - dt);
        const goal = b.copy(DOWN), left = goal.sub(eye), far = left.length(), pace = (t < 0.8 ? 0.25 : near > 0 || go.ahead > 0.2 ? 1.25 : t > 2.6 ? 0.85 : 0.35) * clamp(far / 0.7, 0.2, 1);
        speed.lerp(left.normalize().multiplyScalar(pace), toward(dt, 0.55));
        eye.addScaledVector(speed, dt);
        down += dt;
        const k = clamp((START.y - eye.y) / (START.y - DOWN.y));
        guide(dt, lookAt(a.set(VENT.x - 0.25 * (1 - k), VENT.y + lerp(1.0, 0.42, span(0.3, 1, k)), VENT.z + 0.1)).yaw, aim.pitch, 0.9);
        hud.offer(k < 0.8 ? 'Swim down' : '', 'dive');
        breath = Math.max(0, breath - dt / BREATH);
        if (far < 0.12 || t > 14) to('fills');
      } else if (stage === 'fills') {
        down += dt;
        breath = Math.max(0, breath - dt / BREATH);
        speed.multiplyScalar(Math.exp(-dt / 0.4));
        eye.lerp(a.copy(DOWN).add(V0.set(0.012 * Math.sin(elapsed * 0.7), 0.02 * Math.sin(elapsed * 0.9), 0)), toward(dt, 0.6));
        guide(dt, lookAt(a.set(VENT.x - 0.05, VENT.y + lerp(0.36, 0.52, filled / FULL), VENT.z)).yaw, aim.pitch, 0.8);
        const help = idle > 11 ? 0.6 : 0;
        if (holding) { filled += dt; idle = 0; } else filled += dt * help;
        if (idle > 5) once(1, () => say('Keep the button pressed while the skin fills.', 4));
        if (help) once(2, () => say('Your friend reaches over and holds it with you.', 4));
        hud.offer(holding ? 'It fills' : 'Hold it there', 'skin');
        if (dive === 2 && filled > FULL * 0.42) { to('meets'); return void this.finish(dt, elapsed, wantFov); }
        if (filled >= FULL || breath < 0.02) { filled = Math.max(filled, FULL * 0.9); to('ties'); }
      } else if (stage === 'ties') {
        breath = Math.max(0.05, breath - dt / BREATH);
        guide(dt, lookAt(a.set(VENT.x + 0.15, VENT.y + 0.7, VENT.z - 0.1)).yaw, aim.pitch, 0.6);
        filled += (FULL - filled) * toward(dt, 0.4);
        if (act || t > 7) { tale.sound?.cue('rope', { strength: 0.4 }); to('rises'); }
      } else if (stage === 'rises' || stage === 'along') {
        const end = stage === 'rises' ? a.set(2.7, water.level.value + 0.2, 4.3) : a.set(3.0, water.level.value + 0.2, 5.0), left = end.y - eye.y;
        speed.y += (Math.min(1.35, Math.max(0.3, left * 1.3)) - speed.y) * toward(dt, 0.7);
        const total = end.y - DOWN.y, k = clamp(1 - left / total);
        eye.y += speed.y * dt;
        eye.x += (lerp(DOWN.x, end.x, ease(k)) - eye.x) * toward(dt, 0.8);
        eye.z += (lerp(DOWN.z, end.z, ease(k)) - eye.z) * toward(dt, 0.8);
        breath = Math.max(0.03, breath - dt / BREATH * 0.6);
        if (stage === 'along') guide(dt, lookAt(cow.at).yaw, aim.pitch, 0.7, 0.9); else guide(dt, 0.35, left > 1.4 ? 0.75 : 0.25, 0.9);
        if ((puff -= dt) < 0) { puff = 0.25; bubbles.burst(a.set(eye.x - 0.6, eye.y + 1.6, eye.z - 0.6), 4, 0.6, 0.009); }
        if (left < 0.05 || t > 9) to(stage === 'rises' ? 'air' : 'blows');
      } else if (stage === 'air') {
        eye.lerp(a.set(2.9, water.level.value + 0.21 + 0.02 * Math.sin(elapsed * 2.8), 4.75), toward(dt, 0.5));
        guide(dt, 0.28, 0.3, 0.8);
        if (t > 2.2) once(1, () => hud.offer('Down again', 'dive'));
        if (t > 3.4) once(2, () => say('One skin is not enough for twenty men. Take another, and take a breath.', 6));
        if ((told >= 1 && act) || t > 13) { tale.sound?.cue('breath'); cutTo('down', 0.35); }
      } else if (stage === 'meets') {
        // Nobody holds out for so long: the breath waits a little with one
        breath = Math.max(0.2, breath - dt / BREATH * 0.55);
        filled = Math.min(FULL, filled + dt * 0.9);
        shoals.scare = span(0, 0.6, t);
        const up = span(10.4, 12.4, t);
        herd.eye(cow, -1, c);
        herd.snout(cow, d);
        c.lerp(d, 0.3);
        eye.lerp(a.set(2.36 - 0.2 * up, VENT.y + 0.84 - 0.06 * up, 6.85 + 0.06 * Math.sin(elapsed * 0.6)), toward(dt, 1.0));
        a.copy(cow.at).lerp(c, 0.35 + 0.65 * up).setY(lerp(Math.max(cow.at.y, VENT.y + 0.75), c.y - 0.03, up));
        if (t > 0.6) guide(dt, lookAt(a).yaw, aim.pitch, lerp(0.7, 0.35, up), 0.9);
        wantFov -= (upright() ? 13 : 16) * span(8.8, 12, t);
        if (t > 2.6) once(1, () => { say('Two sea cows come over the meadow, a mother and her calf. She is longer than any man, and she grazes like a cow.', 7); hud.goal('Do not frighten them'); });
        if (t > 3.4) once(2, () => hud.offer('Keep still', 'wait'));
        if (act && told >= 2) { hud.offer(''); once(3, () => {}); }
        if (t > 12.4) once(4, () => { hud.offer(''); hud.goal(''); });
        if (t > 15.2) to('follows');
      } else if (stage === 'follows') {
        breath = Math.max(0.16, breath - dt / BREATH * 0.5);
        filled = FULL;
        a.copy(cow.at);
        const wave = Math.exp(-((t - 2.6) ** 2) / 0.7);
        eye.y += (VENT.y + 0.86 - 0.12 * wave - eye.y) * toward(dt, 0.4);
        eye.x += (2.4 + 0.2 * wave - eye.x) * toward(dt, 0.5);
        eye.z += (6.9 + 0.16 * wave - eye.z) * toward(dt, 0.5);
        guide(dt, lookAt(a).yaw, clamp(aim.pitch, -0.9, 1.0), 0.32, 0.6);
        roll += (0.06 * wave - roll) * toward(dt, 0.3);
        if (t > 0.4) once(1, () => say('You feel the push of her tail on your whole body.', 4));
        if (t > 5.2) to('along');
      } else if (stage === 'blows') {
        eye.lerp(a.set(3.0, water.level.value + 0.24, 5.0), toward(dt, 0.4));
        guide(dt, lookAt(a.set(cow.at.x, 0.12, cow.at.z).addScaledVector(b.set(Math.sin(cow.heading), 0, Math.cos(cow.heading)), lerp(0.4, -0.55, span(1.9, 3.1, t)))).yaw, aim.pitch - 0.02, 0.3, 0.8);
        wantFov -= 10 * span(0, 1.2, t);
        for (const [i, at] of [[1, 0.85], [2, 1.4]]) if (t > at) once(i, () => { const o = i === 1 ? cow : calf; tale.sound?.cue('blow', { at: o.at, strength: i === 1 ? 1 : 0.6 }); a.set(0, 0.02, 1.24).multiplyScalar(o.size).applyQuaternion(o.turn).add(o.at); breathe(a, i === 1 ? 26 : 14); });
        if (t > 2.2) once(3, () => say('She breathes out beside you, and her calf after her. Then the sea closes over them.', 6));
        if (t > 5.9) cutTo('pours', 0.5);
      } else if (stage === 'pours') {
        eye.lerp(a.set(-0.76, floorAt + 1.5, 0.02), toward(dt, 0.3));
        guide(dt, lookAt(a.set(MOUTH.x + 0.02, MOUTH.y + 0.12, MOUTH.z + 0.02)).yaw, aim.pitch, 0.4);
        const help = idle > 9 ? 0.7 : 0;
        if (holding) idle = 0;
        if (push > 0.75) full = Math.min(1, full + dt / 4.6);
        if (help) held = 0.3;
        hud.offer(full < 1 ? (holding ? 'It runs' : 'Pour') : '', 'skin');
        if (full > 0.3) once(1, () => say('Clear and cold, as if it had never been near the salt.', 5));
        if (full >= 1 && (full += dt) > 1.01) { if (!sips) sips = t; if (t > sips + 0.8) to('offered'); }
      } else if (stage === 'offered') {
        guide(dt, lookAt(a.set(-2.2, floorAt + 0.82, -0.35)).yaw, aim.pitch, 0.7, 0.8);
        if (act || t > 12) to('drinks');
      } else if (stage === 'drinks') {
        guide(dt, lookAt(a.set(-2.3, floorAt + lerp(0.8, 1.4, span(1, 3.4, t)), -0.3)).yaw, aim.pitch, 0.7, 0.4);
        eye.lerp(a.set(DECK.x, floorAt + DECK.up, DECK.z), toward(dt, 0.8));
        for (const [i, at] of [[1, 1.5], [2, 2.3], [3, 3.1]]) if (t > at) once(i, () => tale.sound?.cue('bubbles', { strength: 0.25 }));
        if (t > 3.2) once(4, () => say('It is sweet. You had forgotten how it tastes without salt on the lips.', 5));
        if (t > 6.2) cutTo('round', 0.5);
      } else if (stage === 'round') {
        // All of them together, the low sun behind them; then the view goes out over the water to the boat
        const k = span(7, 19, t);
        eye.set(lerp(0.15 + 0.05 * t, 3.4, k), lerp(floorAt + 1.75 + 0.02 * t, 2.9, k), lerp(0.55 + 0.03 * t, 5.4, k));
        guide(dt, lookAt(a.set(-2.6, lerp(floorAt + 0.95, 1.7, k), 0.12)).yaw, aim.pitch, 0.4, 0.4);
        wantFov -= 12;
        if (t > 6.5) once(1, () => { say('At home in Muharraq the women fetch their water from such a spring as well. Yours will be standing there now, with the jar on her hip, and looking out to sea.', 9); });
        if (t > 9) once(2, () => hud.offer('Go on'));
        if ((told >= 2 && act) || t > 20) { stage = 'gone'; hud.offer(''); tale.next(); }
      }
      if (stage !== 'meets') shoals.scare = Math.max(0, (shoals.scare || 0) - dt * 0.12);
      hud.breath(['down', 'fills', 'ties', 'rises', 'meets', 'follows', 'along'].includes(stage) ? breath : null);
      this.finish(dt, elapsed, wantFov);
    },
    /** From the state of things to the picture */
    finish(dt, elapsed, wantFov) {
      roll *= Math.exp(-dt / 0.8);
      vessel.update(dt, elapsed, camera, sea);
      camera.quaternion.setFromEuler(turned(pitch, yaw, roll + (onDeck ? 0 : 0.008 * Math.sin(elapsed * 0.7)), 'YXZ'));
      if (onDeck) {
        camera.position.copy(eye).applyMatrix4(frame.matrixWorld);
        // (the head goes along with half of the boat's rolling)
        frame.getWorldQuaternion(q);
        q2.setFromAxisAngle(UP, -vessel.turn);
        camera.quaternion.premultiply(q.slerp(q2, 0.5));
      } else camera.position.copy(eye);
      eyeWorld.copy(camera.position);
      fov += (wantFov - fov) * (fov ? toward(dt, 0.5) : 1);
      if (Math.abs(fov - camera.fov) > 0.05) { camera.fov = fov; camera.updateProjectionMatrix(); }
      camera.updateMatrixWorld();
      // What one carries comes along; only then does each thing find its place in its own time
      before.subVectors(camera.position, before);
      if (before.lengthSq() < 0.25) { for (const h of hands) h.group.position.add(before); if (!onDeck || stage === 'ready') mine.at.add(before); }
      else for (const h of hands) h.group.position.add(before);
      before.copy(camera.position);
      waters(dt, elapsed);
      cows(dt, elapsed);
      people(dt, elapsed);
      spring.update(dt, elapsed, camera.position);
      things(dt, elapsed);
      listen();
    },
    leave() {
      keep(false);
      setUnder(false);
      sea.mesh.visible = sky.sky.visible = true;
      soaked.value = water.faint.value = water.beat.value = wetness.value = 0;
      water.gain.value = 1;
      water.stream.value.set(0, 0);
      for (const [one, was] of keeps) one.value.copy(was);
      camera.near = 0.08;
      dispatchEvent(new Event('resize')); // (the stage sets its own angle of view again)
      for (const h of hands) h.dispose();
    }
  };

  /** The breath of an animal: a short cloud of fine drops */
  function breathe(at, n) { dust.puff(at, n, 0.06, 0.055, d.set(-0.15, 0.8, 0.1), 1.4, 0.6); }
}
