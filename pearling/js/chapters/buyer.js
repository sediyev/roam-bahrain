import * as THREE from 'three/webgpu';
import { createPeople } from '../people.js';
import { BAG, POSE, SHOWS, createCase, createClerk, createShawl, ease, finish } from '../clerk.js';
import { SEATS, createUpperRoom } from '../upper-room.js';
import { createBlur } from '../window-light.js';
import { createParis, createVoyage, hats, suit } from '../paris.js';
import { LIE, NEST, createScales, createSieves, grains } from '../sieves.js';
import { createFleet } from '../boats.js';
import { heightAt, shoreX } from '../land.js';
import { WINTER, rupees } from '../reckoning.js';
import { KIND, Masonry, look } from '../engine/shapes.js';
import { PHONE } from '../stage.js';
import { periodMaterial } from '../engine/surfaces.js';
import { createListener } from '../listener.js';

// The last chapter. For once one is not the diver but the clerk of the merchant who has bought the pearls of the boat: one pours them
// into the sieves, weighs the best and holds it into the light; a buyer from Paris comes, and a price is made under a cloth. Then the
// pearl travels, and one sees what it costs in a window in Paris. The story ends on the beach where the boats wait for May.
//
// The buyer is invented and has no name. The sums are made up as well: see reckoning() below and the table in README.md.

const ORIGIN = new THREE.Vector3(0, 60, 1400), VELVET = new THREE.Vector3(0, 60, 1600), PARIS = new THREE.Vector3(0, 60, 1800);
const CLOTH = 0.346; // how high the red cloth lies on the table
const STACK = [0.02, -0.39], HEAD = [0.025, -0.15], BELLY = [-0.05, -0.27], SCALES = [0.205, -0.3], BOX = [0.13, -0.2], CASE = [0.06, -0.36];
const LAID = [0.15, CLOTH + 0.03, -0.24]; // where the bag lies to begin with
const HELD = new THREE.Vector3(-0.07, 0.59, -0.6); // where one holds the pearl into the light: the sun comes to it through a red petal of the window
const V = (x, y, z) => new THREE.Vector3(x, y, z), clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t, toward = (dt, s) => 1 - Math.exp(-dt / s);
const FRANC = 1.68; // francs for a rupee: fifteen rupees were a pound, and a pound 25.2 francs

/** What the one pearl of this story fetches on its way. worth: what the captain got for it */
function reckoning({ worth }) {
  const near = (n) => (n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 50) * 50), fair = worth * 2; // ("not over fifty per cent of the market price": Harrison on what a captain gets)
  const paris = near(worth * 5.2);
  return { diver: Math.max(1, Math.round(worth * 0.8 * 3 / 37)), captain: worth, bids: [0.66, 0.8, 0.94, 1.08].map((k) => near(fair * k)), paris, francs: Math.round(paris * FRANC / 50) * 50 };
}

export async function create(tale) {
  const { sky, camera, hud, input, record, scene, sea } = tale, group = new THREE.Group(), room = await createUpperRoom(tale, ORIGIN), { light } = room;
  // The pearl one follows: the best that the diver has found, or else the best of the boat
  const found = record.pearls.filter((p) => p.kind === 'round' || p.kind === 'great').sort((a, b) => b.worth - a.worth)[0], own = Boolean(found);
  const hero = { kind: 'round', tone: 'rose', worth: 390, ...found }, size = hero.kind === 'great' ? hero.size : 6.5 + ((hero.size || 4.8) - 3.6) * 0.5, sums = reckoning(hero);
  const { cloth } = room, view = { room: room.group };
  group.add(room.group);
  room.group.add(room.table);

  await tale.step('Cleaning the sieves');
  const sieves = createSieves(light, room.free, { hero: { ...hero, size }, floor: CLOTH, at: STACK }), brass = sieves.frames[0].mesh.material, scales = createScales(light, room.free, brass, { at: [SCALES[0], CLOTH + 0.003, SCALES[1]], turn: 0.06 });
  await tale.step('Washing the hands');
  const clerk = createClerk(room), { left, right } = clerk, pinch = clerk.pinch(size / 1000), blur = createBlur(light), box = createCase(room.material), cover = createShawl(room.material, { floor: ORIGIN.y + 0.03 });
  room.group.add(sieves.group, scales.group, blur.mesh, box.group, ...scales.weights);
  group.add(cover.mesh);
  box.group.position.set(CASE[0], CLOTH + 0.004, CASE[1]);
  scales.weights.forEach((w, i) => { w.position.set(BOX[0] + 0.03 * i, CLOTH + 0.0035, BOX[1] - 0.008 * (i % 2)); w.visible = i < 3; });

  await tale.step('Sending for the buyer');
  // Cross-legged on the cushions, the right hand free: in the lap, or stretched out to the other's under the cloth
  const MEET = V(-0.1, 0.34, -0.86), lap = [0.18, 0.235, 0.25];
  const sits = () => ({ lap: true, pelvis: [0.115, -0.08], tilt: 0, chest: 0.2, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45], hands: [[0.2, 0.23, 0.22], [...lap]], elbow: [0.8, -0.6, -0.4], head: 0.15 });
  const seat = (outfit, seed, [x, z], facing, up = 0.02) => ({ outfit, seed, pose: 'custom', way: sits(), x: ORIGIN.x + x, z: ORIGIN.z + z, y: ORIGIN.y + up, facing });
  const stands = (outfit, seed, x, z, facing) => ({ outfit, seed, pose: 'stand', x: ORIGIN.x + x, z: ORIGIN.z + z, facing });
  const crowd = createPeople([
    seat('merchant', 907, SEATS.master, 1.08, 0.05), seat('european', 35, SEATS.buyer, -0.75, 0.1), seat('indianTrader', 77, SEATS.broker, 0.05, 0.16),
    stands('european', 35, 1.86, -0.62, -1.35), stands('indianTrader', 77, 2.2, -0.36, -1.4)
  ], { heightAt: () => ORIGIN.y, material: room.material }), [master, buyer, broker, comes, behind] = crowd.people;
  for (const { material } of crowd.group.children) if (material?.isMeshStandardNodeMaterial) material.lightsNode = room.free;
  const worn = hats(crowd, [null, ['panama', 0xd8c9a2], null, ['panama', 0xd8c9a2]], room.free), [, onFloor] = worn.meshes;
  onFloor.userData.off = true; // (indoors he takes it off, and lays it beside him)
  onFloor.position.set(0.8, 0.022, -0.86).add(ORIGIN);
  onFloor.rotation.set(0.03, 0.8, 0);
  const suits = [buyer, comes].flatMap((p) => suit(p, room.material));
  crowd.group.add(...suits.map((s) => s.mesh));
  group.add(crowd.group);
  const mind = crowd.people.map((p) => { const m = { at: null, shake: 0, heed: 0.85 }, plain = p.rig.look.bind(p.rig); p.rig.look = (dt) => plain(dt, m.turn || 0, m.up || 0, m.at ? m.heed : 0); return m; });
  // A small cup without a handle in his left hand
  const cupM = new Masonry({ x: 0, z: 0 });
  cupM.lathe(0, 0, [[0, 0], [0.012, 0], [0.021, 0.012], [0.027, 0.034], [0.0285, 0.041], [0.0265, 0.04], [0.02, 0.016], [0, 0.013]], 20, look(0xe6ddcb, KIND.plain, { extra: 0.9 }));
  const cup = finish(cupM, room.material, 'Cup');
  group.add(cup);

  await tale.step('Stitching the way to Paris');
  const voyage = createVoyage(VELVET);
  group.add(voyage.group);
  const paris = await createParis(tale, PARIS, { size, tone: hero.tone });
  group.add(paris.group, paris.crowd.group);

  await tale.step('Drawing up the boats');
  // The beach of Muharraq in the winter: the boats on the sand, and the daughter with the shell that her father gave her
  // One looks south along the water, the sun low over the sea on the right; she stands where the waves run out, and looks past it
  const beachZ = -22, her = { x: shoreX(beachZ) + 0.4, z: beachZ }, sand = new THREE.Group(), still = periodMaterial(), AHEAD = [-0.342, 0.94], RIGHT = [-0.94, -0.342], LOW_SUN = V(-0.9065, 0.1132, 0.4036).normalize();
  const lying = createFleet([{ type: 'jalbut', x: her.x - 15.1, z: her.z + 22.2, turn: -0.75, state: 'anchored', cable: false, sail: 'none', seed: 5 }], { heightAt, material: still });
  const listener = createListener({ ...her, facing: -2.162, floor: heightAt(her.x, her.z), sun: LOW_SUN, heightAt, material: still }), { gaze } = listener;
  sand.add(lying.group, listener.group);
  group.add(sand);
  Object.assign(view, { voyage: voyage.group, paris: paris.group, beach: sand });
  const ground = await tale.ground();

  // --- What is shown, and from where -------------------------------------------------------------------------------------------------------
  let here = 'room', ahead = true, started = false, frames = 0, taken = false;
  const show = (name) => {
    here = name;
    if (doing) { bare(LATER[ready], false); doing = false; } // (nobody drew it in time)
    room.group.visible = crowd.group.visible = cover.mesh.visible = name === 'room';
    voyage.group.visible = name === 'voyage';
    paris.group.visible = paris.crowd.group.visible = name === 'paris';
    sand.visible = ground.group.visible = sea.mesh.visible = name === 'beach';
    cup.visible = false;
  };
  /**
   * Everything is drawn once before it is seen, so that nothing needs building later. The room comes with the first pictures; Paris and the
   * beach while the page before the chapter is still being read, or else behind the dark map and behind the account
   */
  const SETS = [[room.group], [crowd.group, cover.mesh, voyage.group]], LATER = [[paris.group, paris.crowd.group], [sand, ground.group, sea.mesh]];
  const bare = (groups, on) => {
    for (const g of groups) g.traverse((o) => {
      if (on) { o.userData.was = [o.frustumCulled, o.visible]; o.frustumCulled = false; o.visible = true; } else if (o.userData.was) { [o.frustumCulled, o.visible] = o.userData.was; o.userData.was = null; }
    });
  };
  const early = (on) => { ahead = on; bare(SETS.flat(), on); };
  let ready = 0, doing = false, pause = 0.3, mirrored = 'room', since = 0;
  const prepare = (dt, elapsed) => {
    if (doing) { if (rendered() > since) { bare(LATER[ready++], false); doing = false; pause = 0.3; } return; } // (until a picture with it has been drawn)
    if (ready >= LATER.length || ((pause -= dt) > 0 && here === 'room')) return;
    bare(LATER[ready], doing = true);
    since = rendered();
    if (ready) { listener.update(dt, elapsed, shoreCam()); return; }
    near.position.copy(PARIS).add(way.set(0, 1.5, 3)); near.lookAt(PARIS); near.updateMatrixWorld();
    paris.update(dt, elapsed, near);
    reflect('paris');
    if (here === 'room') reflect('room');
    since = rendered();
  }, rendered = () => tale.renderer.info.render.calls;
  /** What shining things mirror: the room, or the window in Paris with all its lamps on */
  const reflect = (name) => {
    if (mirrored === name && ready) return;
    mirrored = name;
    if (name === 'room') return void room.bake(sky);
    paris.lamps([1, 1, 1, 1, 1], 1); paris.bake(sky); paris.lamps(levels, stage === 'look' ? 0 : 0.9);
  };
  const near = camera.clone(), shownAll = (o) => { o.visible = true; };

  const SHOTS = {
    // [eye, at, angle of view upright, wide, and at what one looks on a wide screen, if that is something else], in the metres of the room
    wide: [[0.62, 1.36, 1.22], [-0.1, 0.8, -1.3], 74, 60], seat: [[0.07, 1.0, 0.34], [0, 0.42, -0.72], 66, 52],
    pour: [[0.03, 0.7, -0.1], [0.018, 0.39, -0.38], 40, 34], shake: [[0.022, 0.625, -0.2], [0.02, 0.372, -0.388], 37, 31], row: [[0.0, 0.79, -0.03], [-0.008, 0.35, -0.262], 48, 40],
    head: [[0.03, 0.52, 0.0], [0.03, 0.36, -0.15], 40, 34], scales: [[0.17, 0.53, 0.13], [0.2, 0.425, -0.3], 46, 34],
    door: [[0.1, 1.22, 0.28], [1.95, 1.33, -0.6], 52, 40], meet: [[-1.25, 1.2, 0.35], [-0.2, 0.6, -1.04], 62, 44], hands: [[-0.1, 1.0, 0.25], [-0.1, 0.44, -0.9], 58, 42], deal: [[-0.1, 1.06, 2.7], [-0.09, 1.0, -1.04], 46, 27, [-0.09, 0.78, -1.04]], face: [[-0.3, 0.84, -0.32], [0.42, 0.72, -1.04], 44, 36],
    opens: [[CASE[0] + 0.03, CLOTH + 0.19, CASE[1] + 0.19], [CASE[0], CLOTH + 0.018, CASE[1] - 0.006], 27, 23], shines: [[CASE[0] + 0.006, CLOTH + 0.092, CASE[1] + 0.07], [CASE[0], CLOTH + 0.0175, CASE[1] - 0.002], 21, 18],
    case: [[0.07, 0.49, -0.2], [CASE[0], CLOTH + 0.02, CASE[1]], 38, 32], inside: [[CASE[0], CLOTH + 0.092, CASE[1] + 0.062], [CASE[0], CLOTH + 0.014, CASE[1] - 0.003], 22, 19]
  };
  const cam = { p: V(0, 0, 0), a: V(0, 0, 0), fov: 60, p0: V(0, 0, 0), a0: V(0, 0, 0), fov0: 60, p1: V(0, 0, 0), a1: V(0, 0, 0), f: [60, 50], t: 1, long: 1, yaw: 0, pitch: 0, still: 0 }, at = V(0, 0, 0), way = V(0, 0, 0), spare = V(0, 0, 0);
  const upright = () => innerWidth < innerHeight;
  const go = (shot, seconds = 0, base = ORIGIN) => {
    const [e, tallAt, tall, wide, wideAt] = typeof shot === 'string' ? SHOTS[shot] : shot, a = wideAt && !upright() ? wideAt : tallAt;
    cam.p0.copy(cam.p); cam.a0.copy(cam.a); cam.fov0 = cam.fov;
    cam.p1.set(...e).add(base); cam.a1.set(...a).add(base); cam.f = [tall, wide];
    cam.t = seconds ? 0 : 1; cam.long = seconds || 1;
    if (!seconds) { cam.p.copy(cam.p1); cam.a.copy(cam.a1); cam.fov = cam.f[upright() ? 0 : 1]; }
  };

  // --- The clerk's hands ------------------------------------------------------------------------------------------------------------------------
  const away = (side) => ({ at: V(side * 0.3, 0.3, 0.32), fingers: [-side * 0.3, -0.1, -1], thumb: [-side, 0.1, 0.1], pose: POSE.lies, anchor: V(0, -0.02, 0.09) });
  const bagAt = V(STACK[0] + 0.004, CLOTH + 0.125, STACK[1] + 0.004), RIM = 0.0485, tip = V(0, 0, 0), swing = V(0, 0, 0);
  const rims = (f, side, up = 0.021) => ({ at: () => tip.copy(sieves.frames[f].at).add(spare.set(side * RIM * 0.97, up, 0.012)), fingers: [-side * 0.5, -0.3, -0.85], thumb: [-side * 0.86, 0.1, 0.5], pose: POSE.rim });
  const picks = (at, lean = 0.36) => ({ at, fingers: [-0.32, -lean, -0.88], thumb: [-0.9, -0.05, 0.42], pose: pinch.pose, anchor: pinch.at, quick: 0.05 });
  const over = (goal, up = 0.05) => ({ ...goal, at: () => spare2.copy(typeof goal.at === 'function' ? goal.at() : goal.at).add(lift.set(0.01, up, 0.015)), pose: POSE.near, quick: 0.12 });
  const spare2 = V(0, 0, 0), lift = V(0, 0, 0), panAt = V(0, 0, 0), heroAt = V(0, 0, 0), bestP = sieves.radius[0];
  const inPan = (k, r, dx = 0) => () => room.group.worldToLocal(scales.pan(k, panAt, dx, 0)).add(lift.set(0, r, 0));
  let held = null, holder = right; // what a hand holds between two fingers, and which hand
  /** Takes something from where it is, and lays it somewhere: over it, down, up again, and there */
  const carry = (thing, from, to, r, done) => {
    right.go(over(picks(from)), 0.55, { arc: 0.02, then: () => right.go(picks(from), 0.3, { then: () => {
      held = thing;
      tale.sound?.cue('pearl', { strength: 0.25 });
      right.go({ ...picks(to), at: () => { const p = typeof to === 'function' ? to() : to; return spare2.copy(p).add(lift.set(0, 0.035, 0.004)); } }, 0.75, { arc: 0.05, then: () => right.go(picks(to), 0.32, { then: () => {
        held = null;
        done();
        right.go(over(picks(to), 0.06), 0.4, { then: () => right.go(away(1), 0.6) });
      } }) });
    } }) });
  };

  // --- The story -----------------------------------------------------------------------------------------------------------------------------------
  let stage = 'look', t = 0, told = 0, shakes = 0, shaking = 0, weights = 0, busy = false, swung = 0, bid = 0, price = 0, dealt = false, asked = 0, lit = 0, page = 0, lidOpen = 1, inCase = false, glow = 1, sweat = 0, rolls = 0, ringing = 0;
  const limit = Math.random() < 0.5 ? 2 : 3, trade = V(0, 0, 0), levels = [0, 0, 0, 0, 0], mg = Math.max(1, Math.round(grains(size) * 10) / 10);
  const to = (name) => { stage = name; t = 0; told = 0; hud.offer(''); hud.other(''); };
  /** Says each line when its time has come */
  const say = (lines) => { while (told < lines.length && t > lines[told][0]) { hud.say(lines[told][1], lines[told][2]); told++; } };
  /** A button; whoever does not press it sees the story go on by itself */
  const press = (text, picture, from, after = 16) => { if (t < from) return false; hud.offer(text, picture); return input.acted() || t > after; };

  const STAGES = {
    look() {
      say([[1.2, 'It is quiet up here. Your master has bought what the boat brought home, a handful in a red cloth.', 5.4]]);
      if (press('Pour them out', 'pour', 3.4)) { to('pour'); go('pour', 1.7); sieves.mouth.set(9, 9, 9); right.go({ at: V(...LAID), fingers: [-0.75, -0.1, -0.6], thumb: [-0.5, 0.6, 0.6], pose: POSE.bag, anchor: BAG }, 0.62, { then: () => { clerk.lay(null); right.go({ at: bagAt, fingers: [-0.86, 0.05, -0.5], thumb: [-0.1, 0.96, 0.1], pose: POSE.bag, anchor: BAG }, 0.85, { arc: 0.03 }); } }); left.go(rims(0, -1), 1.3, { arc: 0.03 }); }
    },
    pour() {
      if (t > 1.65 && !told) { told = 1; right.go({ at: bagAt, fingers: [-0.9, -0.05, -0.42], thumb: [-0.42, 0.05, 0.9], pose: POSE.bag, anchor: BAG }, 0.75); }
      if (t > 2.1 && told === 1) { told = 2; sieves.pour(); hud.say('Three brass bowls stand one in the other. The two upper ones have holes.', 4.6); }
      if (t > 4.6 && told === 2) { told = 3; clerk.bag.visible = true; right.go(away(1), 0.8, { then: () => { clerk.bag.visible = false; right.go(rims(0, 1), 0.7); } }); go('shake', 1.6); }
      if (t > 6.2) { to('shake'); }
    },
    shake(dt) {
      if (shaking > 0) return void (shaking -= dt);
      if (shakes >= 3) { sieves.shake(0); sieves.settle(); to('lift'); return; }
      if (press('Shake', 'shake', 0.1, 9)) { shakes++; shaking = 1.7; t = 0; hud.offer(''); if (shakes === 1) hud.say('The small ones run through. What is large stays above.', 4); }
    },
    lift() {
      // Out of each other, and side by side: the head nearest to the eye, then the belly and the tail
      if (!told) { told = 1; go('row', 2.4); }
      const [head, belly] = sieves.frames, a = ease((t - 0.2) / 1.5), b = ease((t - 2.0) / 1.5), arc = (k) => 0.045 * Math.sin(Math.PI * k);
      head.at.set(mix(STACK[0], HEAD[0], a), mix(CLOTH + LIE + NEST * 2, CLOTH + LIE, a) + arc(a), mix(STACK[1], HEAD[1], a));
      belly.at.set(mix(STACK[0], BELLY[0], b), mix(CLOTH + LIE + NEST, CLOTH + LIE, b) + arc(b), mix(STACK[1], BELLY[1], b));
      if (told === 1 && t > 1.75) { told = 2; right.go(away(1), 0.7); left.go(over(rims(1, -1), 0.02), 0.32, { then: () => left.go(rims(1, -1), 0.14) }); hud.say('What stays in the first bowl is called the head, in the second the belly, and in the last the tail.', 5.6); }
      if (told === 2 && t > 3.65) { told = 3; left.go(away(-1), 0.8); }
      if (told === 3 && t > 4.4 && press('Take the best', 'pearl', 0, 15)) { to('take'); go('head', 1.0); carry(sieves.best, () => (inCase ? heroAt : sieves.place(heroAt)), inPan(0, bestP), bestP, () => { onPan = true; scales.load(0, mg * 0.05); ring(0.5); }); }
    },
    take() {
      say([[0.5, own ? (hero.kind === 'great' ? 'This is the one of which the whole town speaks. A diver of your captain found it.' : 'Round, and with a good skin. It is the one that you found when you were the diver.') : 'One of them is better than all the others. A man of the boat found it in July.', 5]]);
      if (t > 1.7 && told === 1) { told = 2; go('scales', 1.3); }
      if (onPan && t > 3.6) { to('weigh'); }
    },
    weigh() {
      if (busy) return;
      if (weights < 3) {
        if (press(weights ? 'One more' : 'Weigh it', 'scales', 0.2, 10)) {
          const w = scales.weights[weights], r = 0.004, from = w.position.clone().add(V(0, r, 0)), k = weights;
          busy = true;
          hud.offer('');
          carry(w, from, inPan(1, r, [0.006, -0.005, 0.0][k]), r, () => { laid.push([w, [0.006, -0.006, 0.001][k], [0.004, 0.003, -0.007][k]]); scales.load(1, mg * 0.05 * [0.55, 0.3, 0.15][k]); ring(0.8); weights++; busy = false; t = 0; });
          if (!k) hud.say('The weights are of agate, because a stone does not rust. A false weight would cost your master his name.', 5.6);
        }
      } else if ((scales.still() && t > 1.6) || t > 5) { hud.count(`${mg} grains`); hud.say(`It weighs ${mg} grains. The price is made of the weight, multiplied by itself, and of what the eye says.`, 5.4); to('weighed'); }
    },
    weighed() {
      if (press('Hold it to the light', 'light', 1.6, 12)) {
        to('raise');
        hud.count(''); hud.goal('');
        carryUp();
      }
    },
    raise() { if (held && !told) { told = 1; go([[HELD.x + 0.065, HELD.y - 0.14, HELD.z + 0.28], [HELD.x, HELD.y + 0.012, HELD.z], 32, 26], 1.35); hero1 = 0; } if (told && t > 2.7) to('light'); },
    light(dt) {
      hero1 = Math.min(1, hero1 + dt / 7);
      say([[0.6, 'Now turn it.', 2.6], [4.4, own && hero.kind !== 'great' ? 'You held your breath for this one, on the bottom of the sea.' : 'Somebody held his breath for this one, on the bottom of the sea.', 5.2], [10.4, 'No two have the same skin. That is why a pearl has no fixed price.', 4.6]]);
      if (press('Go on', 'next', 7.5, 17)) { to('door'); hud.dim(1, 0.5); }
    },
    door() {
      if (t < 0.6) return;
      if (!told) { told = 1; held = null; inCase = true; lidOpen = 0; right.put(away(1)); left.put(away(-1)); blur.seen.value = 0; comes.hidden = behind.hidden = false; go('door'); hud.goal('Sell the best one'); cam.yaw = cam.pitch = 0; hud.dim(0, 0.7); tale.sound?.cue('step', { on: 'wood', strength: 0.6 }); }
      if (told === 1 && t > 1.2) { told = 2; hud.say('Then the man comes for whom the shutters were opened. He buys for a house in Paris. An Indian broker speaks for him.', 6.2); }
      if (press('Offer him coffee', 'coffee', 3.6, 12)) { to('sit'); hud.dim(1, 0.5); }
    },
    sit() {
      if (t < 0.6) return;
      if (!told) { told = 1; comes.hidden = behind.hidden = true; buyer.hidden = broker.hidden = false; onFloor.visible = true; go('meet'); hud.dim(0, 0.8); tale.sound?.cue('ting', { strength: 0.3 }); }
      if (told === 1 && t > 1.4) { told = 2; hud.say('One cup, and a second one. He is hot, and far too polite to say so.', 4.4); }
      if (press('Show him the pearl', 'pearl', 3.8, 13)) { to('shows'); go('opens', 1.5); }
    },
    shows() {
      lidOpen = 1 - (1 - ease((t - 1.1) / 1.1)) * (t < 2.3 ? 1 : 0);
      if (!shut && t > 1.9) { shut = 1; go('shines', 1.7); }
      if (shut === 1 && t > 4.2) { shut = 2; go('face', 1.8); }
      say([[4.6, 'He turns it for a long time. Then he puts it down, a little too quickly.', 4.8]]);
      mind[1].at = 'pearl';
      if (press('Name a price', 'hand', 7.4, 17)) { to('covers'); mind[1].at = 'master'; go('hands', 1.8); }
    },
    covers(dt) {
      if (!told && t > 0.9) { told = 1; const y = palm(); cover.spread(trade.clone().setY(y + 0.12), Math.PI / 4 + 0.12); covered = cover.mesh.visible = true; tale.sound?.cue('cloth', { at: trade }); hud.say('Your master throws a cloth over their two hands. The price is pressed with the fingers, and nobody else in the room may know it.', 6.4); }
      if (t > 4.6) { to('bargain'); go('deal', 2.6); bid = 0; asked = 0; hud.count(`He offers ${rupees(sums.bids[0])}`); }
    },
    bargain() {
      // How much more he will give can be seen: he looks to his broker, he wipes his forehead
      if (asked > 0) {
        if (t > 1.9) {
          asked = 0; t = 0;
          if (bid < limit) { bid++; mind[1].shake = 0; hud.count(`He offers ${rupees(sums.bids[bid])}`); hud.say(bid >= limit ? 'He looks at his broker, and wipes his forehead. Then he presses once more.' : 'He laughs, and shakes his head. Then he presses again.', 4.2); }
          else { bid = Math.max(0, bid - 1); hud.count(`He offers ${rupees(sums.bids[bid])}`); hud.say('That was too much. He draws back his hand and speaks of his ship. When he gives it again, he offers less.', 5); price = sums.bids[bid]; }
        }
        return;
      }
      if (price || (t > 1 && bid === 3)) { if (t > 3) { price ||= sums.bids[bid]; deal(); } return; }
      if (t < 1.1) return;
      hud.offer('Ask for more', 'up');
      hud.other('Agree', 'hand');
      if (input.second() || t > 14) { price = sums.bids[bid]; deal(); } else if (input.acted()) { hud.offer(''); hud.other(''); asked = 1; t = 0; mind[1].shake = 1; tale.sound?.cue('cloth', { at: trade, strength: 0.7 }); }
    },
    sold() {
      say([[0.3, `Agreed, for ${rupees(price)}. Nobody has said a number.`, 4.4]]);
      if (t > 0.6 && covered) { covered = false; cover.mesh.visible = false; }
      if (press('Close the case', 'case', 2.6, 13)) { to('close'); go('case', 1.2); hud.count(''); }
    },
    close() {
      if (!told && t > 1.0) { told = 1; go('inside', 1.7); }
      if (told === 1 && t > 2.6) { told = 2; tale.sound?.cue('cloth', { strength: 0.3 }); }
      lidOpen = 1 - ease((t - 1.9) / 1.75);
      glow = Math.max(0, 1 - ease((t - 2.5) / 1.2));
      if (t > 3.62 && told === 2) { told = 3; tale.sound?.cue('thud', { strength: 0.35 }); }
      if (t > 4.4) { to('voyage'); hud.dim(1, 0); show('voyage'); voyage.draw(0); hud.dim(0, 1.2); tale.sound?.cue('horn'); }
    },
    voyage() {
      const k = ease((t - 0.8) / 9.6) * 0.5 + clamp((t - 0.8) / 9.6) * 0.5;
      voyage.draw(k);
      voyage.at(k, at);
      const wide = upright() ? 1 : 0.62, d = mix(0.4, 0.52, Math.sin(Math.PI * clamp(k * 1.05))) * wide;
      cam.p.copy(at).add(way.set(0.02, d, d * 0.72)); cam.a.copy(at).add(way.set(-0.012, 0, -0.015)); cam.fov = 46;
      const next = voyage.stops.findIndex((s) => s.t > k - 0.028), s = voyage.stops[next];
      if (s && Math.abs(s.t - k) < 0.06) { if (named !== s) { named = s; hud.mark(voyage.at(s.t).clone().add(V(0, 0.004, 0.012)), s.name); } } else if (named) { named = null; hud.mark(null); }
      say([[1.0, 'By steamer to Bombay, and with the mail across the Arabian Sea.', 4.2], [5.8, 'Past Aden, through the canal, by night train from Marseille. About four weeks, in the dark.', 5]]);
      if (t > 11.6) { hud.mark(null); to('dark'); hud.dim(1, 0.5); }
    },
    dark() {
      if (t < 0.55) return;
      if (!told) { told = 1; show('paris'); reflect('paris'); paris.lamps(levels, 1); paris.pearl(at); window2(0); hud.dim(0, 0.7); hud.say('Paris, in January. Somebody goes to the switch.', 4); }
      window2(0);
      if (press('Switch on the light', 'light', 2.0, 9)) { to('lamps'); tale.sound?.cue('ting', { strength: 0.2 }); }
    },
    lamps() {
      // One after the other, the middle one last. Then one walks up to the window, and through the glass, until there is only the one pearl
      [0.1, 0.55, 1.5, 0.95, 0.3].forEach((from, i) => { const a = clamp((t - from) / 0.35); levels[i] = a * a * (1 + 0.25 * Math.exp(-(t - from) * 5) * Math.sin(t * 60)); if (a > 0 && !(lit & 1 << i)) { lit |= 1 << i; tale.sound?.cue('ting', { strength: 0.12 }); } });
      paris.lamps(levels, 1);
      window2(clamp((t - 1.9) / 8.4));
      say([[3.4, 'It hangs in the middle of a string of others.', 4], [8.6, 'It is as round as on the red cloth, and nobody here asks where it slept before.', 5.4]]);
      if (t > 14.4) { to('account'); account(); }
    },
    account() { },
    winter() {
      if (t < 1.1) return;
      if (!told) { told = 1; show('beach'); scene.environmentIntensity = intensity * 0.74; winterSun(); shore(0); hud.dim(0, 1.6); }
      shore(clamp((t - 1.5) / 12.5));
      if (told === 1 && t > 1.8) { told = 2; hud.say('Muharraq, the same winter. She has the pearl shell that her father kept for her.', 5); }
      if (told === 2 && t > 7.4) { told = 3; hud.say('She says that one can hear the summer in it.', 4.6); }
      if (press('Go on', 'next', 12.5, 17)) { to('end'); last(); }
    },
    end() { shore(1); }
  };
  let shut = 0, nearer = 0, onPan = false, covered = false, named = null, hero1 = 0, intensity = scene.environmentIntensity ?? 1;
  let airy = PHONE ? 1 : 1.5;
  const NEAR = camera.near;
  const laid = [], ring = (strength) => tale.sound?.cue('ting', { strength });
  const deal = () => { hud.offer(''); hud.other(''); hud.count(''); dealt = true; tale.sound?.cue('coin', { strength: 0.6 }); to('sold'); hud.goal(''); go('meet', 1.6); };
  const palm = () => { trade.copy(MEET).add(ORIGIN); return trade.y; };
  /** From the pan into the beam, with the left hand, so that nothing but two fingertips comes between the eye and the window; behind them the room is a blur */
  const carryUp = () => {
    HELD.x = -0.07;
    const from = inPan(0, bestP), takes = { ...picks(from), fingers: [0.32, -0.36, -0.88], thumb: [0.9, -0.05, 0.42] };
    left.go(over(takes, 0.04), 0.5, { then: () => left.go(takes, 0.3, { then: () => { held = sieves.best; holder = left; onPan = false; scales.load(0, -mg * 0.05); left.reach.set(0.14, 0.3, -0.16); left.go(shown, 1.5, { arc: 0.02 }); } }) });
  };
  const TIPS = [[-0.553, 0.128, -0.823], [-0.555, -0.794, 0.249]], shown = { at: HELD, fingers: [...TIPS[0]], thumb: [...TIPS[1]], pose: SHOWS.pose, anchor: SHOWS.at, scale: size / 1000 / SHOWS.size, quick: 0.12 };
  /** The way up to the window, in one movement: the distance shrinks by the same share in every second. k: 0 in the street .. 1 so near that the pearl fills the picture */
  const lens = { focus: 1, blur: 0, plain: false }, sharp = (focus, blur, plain = false) => { lens.focus = focus; lens.blur = blur; lens.plain = plain; tale.lens(lens); }; // (computers only)
  const window2 = (k) => {
    const s = k * k * k * (k * (6 * k - 15) + 10), from = upright() ? 5.1 : 3.9, near3 = paris.radius * 26, d = from * (near3 / from) ** s, off2 = clamp((d - near3) / (from - near3)) ** 0.8;
    cam.a.copy(at).add(spare.set(0.02 * off2, (upright() ? 0.12 : 0.2) * off2, 0));
    way.set(mix(-0.2, 0.17, off2), mix(0.1, 0.12, off2), 1).normalize();
    cam.p.copy(cam.a).addScaledVector(way, d);
    cam.fov = mix(upright() ? 17 : 14, upright() ? 48 : 42, off2 ** 0.35 * (1 - (1 - off2) ** 6));
    sharp(d, mix(0.25, 0.6, s), true); // (behind the glass every light is mine already)
  };
  /**
   * Late in the afternoon in January: the sun stands low over the sea, south of west. A north wind has washed the dust out of the air, so that the
   * sky is blue down to a hand over the horizon, and the sea dark wherever the sun does not lie on it
   */
  const winterSun = () => {
    tale.light('dusk', 'evening', 0.35);
    const { state: s } = sky;
    if (s?.sunDir && sky.activePresetId === 'dusk evening') {
      s.sunDir.copy(LOW_SUN); s.lightDir.copy(s.sunDir);
      s.lightColor.setHex(0xffae66); s.lightIntensity = 4.9; s.hemiSky.setHex(0xb2c6d4); s.hemiGround.setHex(0xb89a7c); s.hemiIntensity = 0.95;
      s.skyTint.setHex(0xfff0cc); s.skyExposure = 0.06; s.glowZenith.setHex(0x1b74b4); s.glowHorizon.setHex(0xb4a37c); s.mieCoefficient = 0.0032; s.glare = 0.8;
      s.cirrus = 0.4; s.bands = 0.1; s.cloudLit.setHex(0xffd09a); s.cloudShade.setHex(0x84aac4); s.cloudLight = 0.85; s.dust = 0.0005; s.fogDensity = 0.00022;
      sky.applyState(s);
    }
    sea.setLift(0.07); // (the film of water ends by the map of depths, not in the steps of the sand's mesh)
    sea.setSwell(0.2);
    sea.setBreeze(0.75, 1.6, 1.9, 0);
  };
  /** Near her face to begin with; then back and up, while she lowers the shell and looks out to sea */
  const shore = (k) => {
    const y = heightAt(her.x, her.z), s = ease(k), tall = upright(), d = 0.92 * ((tall ? 4.7 : 4.4) / 0.92) ** s;
    const aside = tall ? 0.02 + 0.118 * (d - 0.92) : 0.08 + 0.24 * (d - 0.92);
    cam.a.set(her.x + RIGHT[0] * aside, y + mix(1.03, 0.84, s), her.z + RIGHT[1] * aside);
    cam.p.set(cam.a.x - AHEAD[0] * d, y + mix(1.06, 1.75, s), cam.a.z - AHEAD[1] * d);
    cam.fov = tall ? mix(33, 52, s) : mix(24, 38, s);
    sharp(d, mix(0.45, 0.12, s));
    // Her lids sink while she listens. She opens them and looks out a little before her hands go down
    const out = ease((k - 0.46) / 0.2);
    gaze.set(her.x + mix(-1.0, -28, out), y + mix(0.5, 1.7, out), her.z + mix(-0.75, -15, out));
    listener.pose((k - 0.52) / 0.24, 0.72 * ease((k - 0.03) / 0.12) * (1 - ease((k - 0.42) / 0.07)));
  };

  const account = async () => {
    const winters = Math.floor(sums.paris / WINTER);
    await hud.page({
      over: 'Paris, January 1913', title: 'What one pearl is worth',
      rows: [['To the diver, for his three shares in it', rupees(sums.diver)], ['To the captain, from your master', rupees(sums.captain)], ['To your master, from the buyer', rupees(price)], ['In this window', `${sums.francs.toLocaleString('en-GB')} francs`, 'sum']],
      text: [`That is ${rupees(sums.paris)}.${winters > 1 ? ` The family of a diver borrows ${rupees(WINTER)} to live through a winter. It could live on this pearl for ${winters} winters.` : ''}`],
      small: 'The sums are made up. The captain’s part follows the doctor Paul Harrison, who wrote that a captain seldom got more than half of what a pearl was worth in the market.',
      choices: [['Go on', true]]
    });
    to('winter');
    hud.dim(1, 1);
  };
  const last = async () => {
    await hud.page({
      over: 'Muharraq, 1913', title: 'Until May',
      text: ['In May they went out again, and in the years after. Far away in Japan people had begun to grow pearls in cages.',
        'Twenty years later hardly anybody in Paris or New York was buying, and most of the boats stayed on this beach. In 1932 the island found oil.', 'She kept the shell.'],
      small: 'After Lorimer, Gazetteer of the Persian Gulf (1908 and 1915), and Paul Harrison, The Arab at Home (1924). Everybody you met is imagined.',
      choices: [['Begin another season', true]]
    });
    tale.next();
  };

  const rods = [0, 1, 2, 3].map(() => [V(0, -9, 0), 0.036, V(0, -9, 0), 0.05]), bones = V(0, 0, 0);
  /** What the arms keep the sun from */
  const shades = () => {
    [right, left].forEach((w, i) => {
      room.group.worldToLocal(w.group.localToWorld(rods[i * 2][0].set(0, 0, -0.02))); room.group.worldToLocal(w.hand.bones[0].localToWorld(rods[i * 2][2].set(0, 0, -0.26)));
      room.group.worldToLocal(w.group.localToWorld(rods[i * 2 + 1][0].set(0, 0, 0.02))); room.group.worldToLocal(w.group.localToWorld(rods[i * 2 + 1][2].set(0, -0.006, 0.085)));
      rods[i * 2][1] = 0.03; rods[i * 2 + 1][1] = 0.03; rods[i * 2 + 1][3] = 0.034;
    });
    light.shade(rods);
  };
  const under = [], focus = V(0, 0, 0);
  for (let i = 0; i < 13; i++) under.push([0, -99, 0, 0.012, 0, -99, 0]);
  /** The two hands and forearms below the cloth: a palm, four knuckles with their fingers, and the finger that presses lifts the cloth */
  const feel = (elapsed) => {
    const all = asked || (stage === 'bargain' && t < 1) || stage === 'covers';
    [master, buyer].forEach(({ rig }, i) => {
      const p = rig.handAt(1, i ? spare2 : spare), dx = (i ? 1 : -1) * 0.95, dz = -0.3, rod = under[i * 6];
      rod.splice(0, 7, p.x + dx * 0.07, p.y - 0.004, p.z + dz * 0.07, 0.048, p.x + dx * 0.25, p.y - 0.085, p.z + dz * 0.25);
      under[i * 6 + 1].splice(0, 7, p.x + dx * 0.05, p.y + 0.008, p.z, 0.055, p.x - dx * 0.03, p.y + 0.01, p.z);
      for (let f = 0; f < 4; f++) {
        // (across the hand is -dz, dx)
        const a = (f - 1.5) * 0.0235, x = p.x + dz * a * (i ? 1 : -1), z = p.z + (i ? dx : -dx) * a, beat = all ? Math.max(0, Math.sin(elapsed * (4.4 + f * 0.7) + i * 2.2 + f * 1.9)) ** 2 : f === 1 ? 0.25 * Math.max(0, Math.sin(elapsed * 1.7 + i * 2)) : 0;
        under[i * 6 + 2 + f].splice(0, 7, x + dx * 0.016, p.y + 0.061 - 0.005 * Math.abs(f - 1.3), z, 0.0155, x - dx * 0.05, p.y + 0.046 + 0.034 * beat, z);
      }
    });
    under[12].splice(0, 7, spare.x, spare.y + 0.002, spare.z + 0.01, 0.07, spare2.x, spare2.y + 0.002, spare2.z + 0.012);
  };
  const turnTo = (p, m, x, y, z) => { m.turn = Math.atan2(Math.sin(Math.atan2(x - p.x, z - p.z) - p.facing), Math.cos(Math.atan2(x - p.x, z - p.z) - p.facing)); m.up = Math.atan2(y - p.rig.headAt.y, Math.hypot(x - p.x, z - p.z)); };
  const reaching = { k: 0 }, turned3 = new THREE.Quaternion(), HANG = 0.1395; // (HANG: how far the arms hang off the body, rad)
  /** The people in the room: whom they look at, and where their right hands are */
  const people = (dt, elapsed) => {
    const wants = ['covers', 'bargain'].includes(stage) || (stage === 'sold' && covered) ? 1 : 0;
    reaching.k += (wants - reaching.k) * toward(dt, 0.35);
    [master, buyer].forEach((p, i) => {
      const x = MEET.x + (i ? 0.035 : -0.035) + ORIGIN.x - p.role.x, z = MEET.z + ORIGIN.z - p.role.z, f = p.facing, ahead2 = x * Math.sin(f) + z * Math.cos(f), leftward = x * Math.cos(f) - z * Math.sin(f), h = p.way.hands[1], k = ease(reaching.k);
      h[0] = mix(lap[0], -leftward, k); h[1] = mix(lap[1], MEET.y, k); h[2] = mix(lap[2], ahead2, k);
      p.way.chest = 0.16 + 0.12 * k + 0.012 * Math.sin(elapsed * 1.3 + i * 2);
      const eats = i && ['sit', 'shows'].includes(stage) ? Math.max(0, Math.sin(elapsed * 0.9 + 0.4)) ** 4 : 0;
      p.way.hands[0].splice(0, 3, mix(i ? 0.22 : 0.2, 0.05, eats), mix(i ? 0.36 + 0.115 * k : 0.23, 0.6, eats), mix(i ? 0.27 : 0.24, 0.17, eats));
    });
    const [m, b, k, c, d] = mind;
    for (const q of mind) q.at = q.at || 'x';
    // (he looks up at his clerk while he speaks, and then down at the red cloth again)
    const speaks = stage === 'look' && started && t > 0.8 && t < 6.6;
    master.mood = speaks && t > 1.2 && t < 5.8 ? 'talk' : null;
    if (speaks) turnTo(master, m, camera.position.x, camera.position.y - 0.05, camera.position.z); else if (stage === 'look' || STAGES_EARLY.has(stage)) turnTo(master, m, ORIGIN.x + 0.05, ORIGIN.y + 0.5, ORIGIN.z - 0.2); else turnTo(master, m, buyer.x, buyer.rig.headAt.y, buyer.z);
    if (stage === 'shows') turnTo(buyer, b, ORIGIN.x + CASE[0], ORIGIN.y + CLOTH, ORIGIN.z + CASE[1]); else if (bid >= limit && stage === 'bargain' && t < 1.6) turnTo(buyer, b, broker.x, broker.rig.headAt.y, broker.z); else turnTo(buyer, b, master.x, master.rig.headAt.y, master.z);
    if (b.shake) b.turn += Math.sin(elapsed * 8.5) * 1.1 * Math.max(0, 1 - Math.abs(t - 1) / 0.9);
    turnTo(broker, k, stage === 'bargain' ? buyer.x : master.x, master.rig.headAt.y, stage === 'bargain' ? buyer.z : master.z);
    turnTo(comes, c, ORIGIN.x - 0.3, ORIGIN.y + 1.2, ORIGIN.z + 0.3); turnTo(behind, d, ORIGIN.x - 0.6, ORIGIN.y + 0.8, ORIGIN.z - 1);
    crowd.update(dt, elapsed, ahead ? near : camera, null);
    worn.update();
    for (const s of suits) s.update();
    cup.visible = !buyer.hidden && !ahead && here === 'room';
    if (cup.visible) {
      // By its rim, between the thumb and two fingers: it hangs below them and stays upright (4: his left forearm, with the hand at its end)
      const o = 4 * 8, { pose } = buyer.rig, s = pose[o + 7], turn2 = turned3.set(pose[o], pose[o + 1], pose[o + 2], pose[o + 3]);
      way.set(0.185 + HANG * 0.695 - 0.03, 1.43 - 0.99 * 0.695, 0.012).multiplyScalar(s).applyQuaternion(turn2); way.x += pose[o + 4]; way.y += pose[o + 5]; way.z += pose[o + 6];
      buyer.rig.handAt(0, spare); spare.sub(way).setY(0).normalize();
      cup.position.set(way.x - spare.x * 0.024, way.y - 0.036, way.z - spare.z * 0.024);
    }
  };
  const STAGES_EARLY = new Set(['pour', 'shake', 'lift', 'take', 'weigh', 'weighed', 'raise', 'light']);

  buyer.hidden = broker.hidden = comes.hidden = behind.hidden = true;
  onFloor.visible = false;
  box.group.visible = false;
  left.put(away(-1)); right.put(away(1));
  clerk.lay(LAID);

  return {
    group,
    // (for tests and pictures)
    parts: { room, sieves, scales, clerk, paris, voyage, cam, sums, hero },
    enter() {
      show('room');
      intensity = scene.environmentIntensity ?? 1;
      room.bake(sky);
      early(true);
      for (const p of crowd.people) p.hidden = false;
      go('wide');
    },
    begin() { started = true; hud.goal('Sort the pearls'); t = 0; go('wide'); go('seat', 9); },
    update(dt, elapsed) {
      t += dt;
      room.update(elapsed);
      const { right: rx, down } = input.read();
      if (ahead) { frames++; SETS.forEach((set, i) => { for (const g of set) g.visible = frames > i; }); }
      if (ahead && frames > 5) {
        early(false);
        buyer.hidden = broker.hidden = comes.hidden = behind.hidden = true;
        show('room');
      }
      if (started && !ahead) STAGES[stage](dt); else t = 0;
      const { sound } = tale;
      if (sound) {
        sound.set('sea', here === 'room' ? 0.1 : here === 'beach' ? 0.42 : 0); sound.set('gulls', here === 'room' ? 0.16 : here === 'beach' ? 0.3 : 0); sound.set('wind', here === 'beach' ? 0.2 : here === 'paris' ? 0.16 : 0.05); sound.set('souq', here === 'room' ? 0.05 : here === 'paris' ? 0.1 * clamp(paris.u.street.value) : 0);
        sound.set('water', here === 'voyage' ? 0.62 : 0);
      }

      if (here === 'room') {
        // The set is held by its rim and goes round in small circles
        const shaken = shaking > 0 ? Math.sin(Math.min(1, (1.7 - shaking) / 0.25) * Math.PI / 2) * Math.min(1, shaking / 0.25) : 0;
        if (stage === 'shake') {
          swung += dt * 21;
          swing.set(Math.cos(swung) * 0.0068, 0, Math.sin(swung) * 0.0052).multiplyScalar(shaken);
          sieves.shake(shaken);
          sieves.frames.forEach((f, i) => f.at.set(STACK[0] + swing.x, CLOTH + LIE + NEST * (2 - i), STACK[1] + swing.z));
        }
        clerk.update(dt);
        // (seen from the door the clerk is not there: one looks out of his eyes)
        left.group.visible = right.group.visible = ahead || !(stage === 'look' || (STAGES_LATE.has(stage) && inCase));
        if (stage === 'pour') clerk.mouth(sieves.mouth);
        if (!STAGES_LATE.has(stage)) sieves.update(dt, elapsed);
        const loud = sieves.sound();
        if ((rolls -= dt) < 0 && (loud > 0.12 || shaken > 0.3)) { rolls = 0.11 + 0.08 * Math.random(); sound?.cue('grains', { strength: clamp(0.25 + loud * 0.5 + shaken * 0.4) }); }
        scales.update(dt);
        for (const [w, dx, dz] of laid) room.group.worldToLocal(scales.pan(1, w.position, dx, dz));
        // The best one: in the bowl, in the pan, between two fingers, or in the case of the buyer
        if (held) {
          if (held === sieves.best && !inCase) { if (!taken) { taken = true; sieves.take(); } }
          held.position.copy(holder.held(bones));
          if (held !== sieves.best) held.position.y -= 0.004;
        } else if (onPan) sieves.best.position.copy(inPan(0, bestP)());
        if (inCase) {
          box.group.visible = true;
          // While they bargain it stands at the edge of the table, turned to the one who looks and leaning back a little (and drawn larger, for one sees it from the other end of the room)
          const far3 = stage === 'bargain' || (stage === 'covers' && t > 4.4) ? 1 : 0;
          nearer += (far3 - nearer) * toward(dt, 0.45); if (Math.abs(far3 - nearer) < 0.002) nearer = far3;
          const big = 1 + 0.58 * nearer, back = 0.62 * nearer;
          box.group.position.set(mix(CASE[0], 0.27, nearer), CLOTH + 0.004 + 0.034 * nearer, mix(CASE[1], -0.1, nearer)); box.group.rotation.set(back, -0.24 * nearer, 0, 'YXZ'); box.group.scale.setScalar(big);
          sieves.best.position.set(0, box.bed.y + bestP * 0.9, 0).multiplyScalar(big).applyQuaternion(box.group.quaternion).add(box.group.position);
          sieves.best.scale.setScalar(bestP * big);
          box.lid(lidOpen);
          light.u.power.value = glow;
          scene.environmentIntensity = intensity * glow;
          for (const w of scales.weights) w.visible = false;
        }
        scales.group.visible = sieves.mesh.visible = !inCase || ahead;
        if (inCase) { for (const f of sieves.frames) f.mesh.visible = false; sieves.spots.visible = sieves.shades.visible = sieves.strays.visible = sieves.tweezers.visible = false; }
        // (on computers the light that is thrown back is worked out for each place, and little of it reaches the people: the wall and the carpet give them more)
        airy += ((PHONE || stage === 'light' || stage === 'raise' || stage === 'shows' || stage === 'close' ? 1 : stage === 'look' || people2.has(stage) ? 1.5 : 1.25) - airy) * toward(dt, 0.5);
        room.hemi.intensity = 4.1 * airy * glow;
        shades();
        people(dt, elapsed);
        if (covered) { feel(elapsed); cover.step(Math.min(dt, 0.033), under); cover.show(); } else if (!ahead) cover.mesh.visible = false;
        light.frame(focus.copy(stage === 'look' || people2.has(stage) ? FAR2 : CLOSE2), stage === 'look' || people2.has(stage) ? 1.9 : 0.55);
      } else if (here === 'paris') paris.update(dt, elapsed, camera);
      if (!ahead && (doing || !started || (stage === 'voyage' && !ready) || stage === 'account')) prepare(dt, elapsed);
      if (ahead) { room.group.traverse(shownAll); near.position.copy(ORIGIN).add(way.set(0, 1.2, 1)); near.lookAt(at.copy(ORIGIN).add(way.set(0, 0.8, -1))); near.updateMatrixWorld(); }
      if (here === 'beach') { lying.update?.(dt, elapsed, camera, sea); listener.update(dt, elapsed, camera); sea.setBreeze(0.75, 1.6, 1.9, dt); }

      // --- The camera ---
      if (Math.abs(rx) + Math.abs(down) > 0.0005) cam.still = 0; else cam.still += dt;
      const free = stage === 'light' || stage === 'raise', most = free ? 1.05 : 0.22;
      cam.yaw = clamp(cam.yaw - rx * (free ? 1.4 : 0.5), -most, most); cam.pitch = clamp(cam.pitch - down * (free ? 1 : 0.4), free ? -0.35 : -0.12, free ? 0.5 : 0.12);
      if (!free || cam.still > 1.4) { cam.yaw -= cam.yaw * toward(dt, free ? 2.5 : 0.8); cam.pitch -= cam.pitch * toward(dt, free ? 2.5 : 0.8); }
      if (stage === 'light') {
        // Round the pearl, closer and closer; whoever does nothing sees it turn a little by itself
        const own2 = cam.yaw + 0.08 * Math.sin(t * 0.42 - 0.5) * clamp(cam.still / 2), up = clamp(-0.49 + cam.pitch, -0.8, 0), d = bestP * 54, y = own2 + 0.22, was = HELD.x;
        // The hand carries it from the red pane into the blue one, and back
        HELD.x = -0.112 + 0.042 * Math.cos(t * 0.5) - 0.03 * cam.yaw;
        cam.p.x += HELD.x - was; cam.a.x += HELD.x - was;
        // Upright it is a third of the picture wide, on a wide screen two fifths of it high; the hand turns half as far as one goes round it
        const aspect = innerWidth / innerHeight, high = bestP * Math.max(2.5, mix(3.5, 3.05, ease(hero1)) / aspect), low = high * (aspect < 1 ? 0.15 : 0.08);
        way.set(Math.sin(y) * Math.cos(up), Math.sin(up), Math.cos(y) * Math.cos(up));
        cam.a1.copy(HELD).add(ORIGIN).add(spare.set(Math.sin(y) * Math.sin(up), -Math.cos(up), Math.cos(y) * Math.sin(up)).multiplyScalar(low));
        cam.a1.x -= Math.cos(y) * bestP * 0.2; cam.a1.z += Math.sin(y) * bestP * 0.2;
        cam.p1.copy(cam.a1).addScaledVector(way, d);
        const k = toward(dt, 0.3), f = 2 * Math.atan(high / d) * 180 / Math.PI;
        cam.p.lerp(cam.p1, k); cam.a.lerp(cam.a1, k); cam.fov += (f - cam.fov) * k; cam.t = 1; cam.p1.copy(cam.p); cam.a1.copy(cam.a); cam.f = [cam.fov, cam.fov];
        const s = Math.sin(own2 * 0.5), c = Math.cos(own2 * 0.5), turned = (v, [x, y0, z]) => v.splice(0, 3, x * c + z * s, y0, z * c - x * s);
        turned(shown.fingers, TIPS[0]); turned(shown.thumb, TIPS[1]);
      } else if (cam.t < 1 && !FREE.has(stage)) {
        cam.t = Math.min(1, cam.t + dt / cam.long);
        const k = ease(cam.t);
        cam.p.lerpVectors(cam.p0, cam.p1, k); cam.a.lerpVectors(cam.a0, cam.a1, k); cam.fov = mix(cam.fov0, cam.f[upright() ? 0 : 1], k);
      } else if (!FREE.has(stage)) cam.fov = cam.f[upright() ? 0 : 1];
      camera.up.set(0, 1, 0);
      way.copy(cam.p).sub(cam.a);
      if (!free && (cam.yaw || cam.pitch)) { way.applyAxisAngle(camera.up, cam.yaw); way.y += way.length() * cam.pitch; }
      camera.position.copy(cam.a).add(way);
      camera.lookAt(cam.a);
      // (the long shot of the bargain is taken from behind the wall in one's back: what is nearer than that wall is not drawn)
      const nearest = Math.max(NEAR, here === 'room' ? cam.p.z - ORIGIN.z - 1.6 : 0);
      if (Math.abs(camera.fov - cam.fov) > 0.02 || Math.abs(camera.near - nearest) > 1e-4) { camera.fov = cam.fov; camera.near = nearest; camera.updateProjectionMatrix(); }
      const wants = stage === 'light' ? 1 : stage === 'raise' ? ease((t - 1.6) / 1.2) : 0;
      if (here === 'room') { if (stage !== 'door') blur.seen.value += (wants - blur.seen.value) * toward(dt, 0.2); if (ahead) blur.seen.value = 1;
        const { jewel } = sieves, near2 = ahead ? 0.5 : Math.max(blur.seen.value, (stage === 'shows' && t < 6) || stage === 'close' ? 1 : 0);
        jewel.close.value = clerk.near.value = near2;
        if (near2 > 0.002) jewel.touch.forEach((v, i) => { const q = SHOWS.touch[i]; if (inCase) { v.value.set(0, -1, 0); return; } v.value.set(q.x * -holder.side, q.y, q.z).applyQuaternion(holder.group.quaternion); const w = SHOWS.root[i]; jewel.ways[i].value.set(w.x * -holder.side, w.y, w.z).applyQuaternion(holder.group.quaternion); });
        // (the fanlight stands round the pearl like a wheel, and wanders as one goes round)
        blur.behind(at.copy(HELD).add(ORIGIN), camera, -0.6 - 0.5 * (cam.yaw + 0.08 * Math.sin(t * 0.42 - 0.5)), 1.72 - 0.5 * cam.pitch, camera.aspect < 1 ? 0.86 : 1.7); }
    },
    leave() {
      camera.up.set(0, 1, 0);
      camera.near = NEAR;
      dispatchEvent(new Event('resize')); // (the stage sets its own angle of view again)
      scene.environmentIntensity = intensity;
      sea.mesh.visible = true;
      sea.setLift(0);
      sky.bakeEnvironmentMap();
      clerk.dispose();
      room.dispose();
    }
  };
  function shoreCam() { near.position.set(her.x + 0.6, heightAt(her.x, her.z) + 1.2, her.z - 2); near.lookAt(her.x, heightAt(her.x, her.z) + 0.8, her.z); near.updateMatrixWorld(); return near; }
}
const FREE = new Set(['voyage', 'dark', 'lamps', 'winter', 'end']); // (where the camera has a way of its own)
const STAGES_LATE = new Set(['door', 'sit', 'shows', 'covers', 'bargain', 'sold', 'close', 'voyage', 'dark', 'lamps', 'account', 'winter', 'end']), people2 = new Set(['door', 'sit', 'shows', 'covers', 'bargain', 'sold']), FAR2 = new THREE.Vector3(0, 0.4, -0.9), CLOSE2 = new THREE.Vector3(0.05, 0.42, -0.35);
