import * as THREE from 'three/webgpu';
import { bed, mirror, sandMesh, seaBeds, setTide, silhouettes } from '../flats.js';
import { Birds, Splashes } from '../flats-life.js';
import { COUNT, HEARTH, createCourtyard } from '../courtyard.js';
import { R, clamp, ease, lerp, near, span } from '../bread.js';
import { uYard } from '../covers.js';
import { KIND, Masonry, look, meshOf } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';
import { createPeople } from '../people.js';
import { createFarShore } from '../farshore.js';
import { waterJar } from '../jar.js';
import { PHONE } from '../stage.js';
import { LOOK, PLACES, createSteps, reach } from '../toddler.js';

// July: the men are at sea since May, and the town belongs to the women. One day of the diver's wife, from first light to the stars: the rice
// that is left, sweet water from the bed of the sea, bread on a hot iron, what of it to sell, and the first steps of the little one.
//
// That the women kept house and family going by themselves, baked and fished to earn something, is what people remembered and told later.
// The books of the time hardly mention it. Everybody here, the stones for the weeks and every amount are imagined.

const TIDE = -0.488; // m: a film of water lies on most of the flat (its bed is at about -0.5)
const WELL = { x: 301.2, z: 471.5 }, HEAD = 0.76, PACE = 0.92; // where they fill the jars, which way they go home (rad, 0: +z), m/s
const ALONG = { x: Math.sin(Math.PI - HEAD), z: Math.cos(Math.PI - HEAD) }, SIDE = { x: ALONG.z, z: -ALONG.x };
// The row on the way home, she and her daughter the last: [outfit, seed, m ahead of her, m aside (to the left), load]
const ROW = [['shorewoman', 1292, 2.7, 0.12, 'jar'], ['woman', 703, 4.5, -0.3, 'jar'], ['shorewoman', 1217, 6.2, 0.25, 'jar'], ['woman', 712, 8.1, -0.05, 'basket'], ['shorewoman', 1244, 10.2, 0.3, 'jar'], ['woman', 713, 11.8, -0.25, 'jar'], ['shorewoman', 1263, 14.1, 0.1, 'jar']];

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), UP = new THREE.Vector3(0, 1, 0);
const V = (x, y, z) => new THREE.Vector3(x, y, z);

/** Her jar, wet from the belly down, water standing in its neck */
function jarMesh(material) {
  const m = new Masonry({ x: 0, z: 0 });
  waterJar(m, PHONE ? 26 : 56, 8);
  m.lathe(0, 0, [[0.06, 0.424], [0.02, 0.425], [0.001, 0.425]], 20, look(0x2a3236, KIND.metal, { extra: 0.05 }));
  const o = meshOf(m, material, 'Jar');
  o.castShadow = o.receiveShadow = true;
  o.frustumCulled = false;
  return o;
}

/** The small spring on the flat: stones round it, green from the sea, and two jars that wait */
function wellMesh(material) {
  const m = new Masonry({ x: WELL.x, z: WELL.z }), y0 = bed(WELL.x, WELL.z);
  for (let i = 0; i < 17; i++) {
    const a = i / 17 * 6.283 + 0.2 * Math.sin(i * 5), k = 0.78 + 0.1 * Math.sin(i * 3.1), x = WELL.x + Math.sin(a) * k, z = WELL.z + Math.cos(a) * k, r = 0.13 + 0.05 * Math.sin(i * 2.3), s = look([0x6f654f, 0x574f3b, 0x7d7055][i % 3], KIND.stone, { extra: 0.85, shade: 0.85 });
    if (a > 3.5 && a < 4.3) continue; // (where one kneels)
    m.skin(Array.from({ length: 8 }, (_, u) => { const b = 0.05 + u / 7 * 3.04; return Array.from({ length: 13 }, (_, v) => { const c = -v / 12 * 6.2832, w = 1 + 0.16 * Math.sin(c * 2 + i) + 0.08 * Math.sin(c * 5 + i * 2 + b * 3); return [x + Math.sin(b) * Math.cos(c) * r * w, y0 + 0.03 - Math.cos(b) * r * 0.55 * w, z + Math.sin(b) * Math.sin(c) * r * w]; }); }), s, { closed: true });
  }
  return meshOf(m, material, 'Well');
}

export async function create(tale) {
  const { sky, sea, camera, hud, input, record } = tale, group = new THREE.Group(), material = periodMaterial(), town = await tale.town();
  group.name = 'Women';
  record.home = null;
  const court = await createCourtyard(sky, () => tale.step('Lighting the fire')), { bakery, weeks, wife, daughter, son } = court;

  await tale.step('Going out on the sand');
  // --- The flat at low water ---------------------------------------------------------------------------------------------------------
  const flat = new THREE.Group(), sand = sandMesh(sky.envRenderTarget.texture), beds = seaBeds(), well = wellMesh(material), splashes = new Splashes(), wet = (x, z) => bed(x, z);
  const cast = [
    { outfit: 'wife', seed: 1912, pose: 'stand', x: 0, z: 0 }, { outfit: 'girl', seed: 1359, pose: 'stand', x: 0, z: 0, size: 0.66, load: 'basket', bears: true },
    ...ROW.map(([outfit, seed, , , load]) => ({ outfit, seed, pose: 'stand', x: 0, z: 0, load, bears: true }))
  ];
  await tale.step('Calling the neighbours');
  const crowd = createPeople(cast, { heightAt: wet, material, outfit: 'wife' }), [she, girl, ...others] = crowd.people, jar = jarMesh(material);
  const birds = new Birds([
    { kind: 'wader', n: PHONE ? 9 : 15, spots: [[WELL.x + 10.5, WELL.z - 13], [WELL.x + 34, WELL.z - 58], [WELL.x + 60, WELL.z - 22]], spread: 3.2, seed: 1 },
    { kind: 'gull', n: 5, spots: [[WELL.x + 26, WELL.z - 6], [WELL.x + 60, WELL.z - 40]], spread: 5, seed: 5 }
  ], [{ x: 332, z: 452, r: 16, y: 8 }, { x: 345, z: 440, r: 22, y: 11 }, { x: 338, z: 460, r: 12, y: 6.5 }]);
  flat.add(sand, well, crowd.group, jar, birds.group, splashes.group);
  group.add(court.group, flat);
  const small = (o) => PHONE && !/^(People|wader|jar|Jar)/.test(o.name);
  mirror(well);
  const { under } = silhouettes([crowd.group, jar], sand);
  sand.add(under);
  for (const o of birds.group.children.filter((c) => !small(c))) mirror(o, birds.image);
  const skyline = [];
  town.group.traverse((o) => { if (o.isMesh && o.name.startsWith('Town_f')) skyline.push(o); });
  const shore = createFarShore(material, WELL, Math.PI - HEAD);
  flat.add(shore);
  mirror(shore);
  const images = skyline.flatMap((o) => mirror(o)), spots = [];
  crowd.group.traverse((o) => { if (o.name === 'Feet') spots.push(o); });

  // --- What is where and when --------------------------------------------------------------------------------------------------------
  let stage = 'wait', t = 0, clock = 0, idle = 0, place = null, fade = null, fog = null, was = null, yaw = 0, pitch = 0, silent = 9;
  const eye = V(0, 1, 0), at = V(0, 0, 0), toEye = V(0, 0, 0), toAt = V(0, 0, 0);
  let fov = 60, toFov = 60, soft = 0; // soft: how slowly the camera follows (s), 0 at once
  const said = new Set(), once = (id, text, seconds) => { if (!said.has(id)) { said.add(id); hud.say(text, seconds); } };
  const to = (name) => { stage = name; t = 0; idle = 0; hud.offer(''); hud.other(''); };
  const sound = (name, more) => tale.sound?.cue(name, more);
  /** The picture darkens, everything is put elsewhere, and it comes back */
  const cut = (then, seconds = 0.45) => { if (!fade) { fade = { t: 0, seconds, then }; hud.offer(''); hud.other(''); hud.dim(1, seconds); } };
  /** Where the camera stands and looks (the yard's metres in the yard, the world's outside) */
  const from = (ex, ey, ez, ax, ay, az, angle, slow = 0) => {
    toEye.set(ex, ey, ez);
    toAt.set(ax, ay, az);
    if (place === 'yard') for (const v of [toEye, toAt]) v.add(court.frame.position);
    toFov = angle;
    soft = slow;
    if (!slow) { eye.copy(toEye); at.copy(toAt); fov = toFov; }
  };
  const lamps = (hour) => tale.light(...hour);

  /** The yard, or the flat */
  const show = (where) => {
    place = where;
    const yard = where === 'yard';
    court.group.visible = yard;
    flat.visible = !yard;
    town.group.visible = !yard;
    sea.mesh.visible = !yard;
    for (const o of images) o.visible = !yard;
    tale.pad(null);
  };

  // --- Bread --------------------------------------------------------------------------------------------------------------------------
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(UP, 0), finger = { x: 0, z: 0 };
  let helps = 0, touched = 9, breads = 0;
  /** Where the finger lies on the iron, in the baker's metres; null if it does not */
  const pointed = () => {
    const f = input.finger;
    if (!f) return null;
    ray.setFromCamera({ x: f.x / innerWidth * 2 - 1, y: 1 - f.y / innerHeight * 2 }, camera);
    plane.constant = -(HEARTH.y + 0.02);
    if (!ray.ray.intersectPlane(plane, _v)) return null;
    bakery.group.worldToLocal(_v);
    if (Math.hypot(_v.x, _v.z) > R * 2.4) return null;
    finger.x = _v.x;
    finger.z = _v.z;
    return finger;
  };

  // --- The jar on her head ------------------------------------------------------------------------------------------------------------
  let tilt = 0, drift = 0.2, slop = 0, gone = 0, rises = 0;
  const strides = new Float32Array(cast.length), lift = [{ at: [0.13, 0.5, 0.34], elbow: [1, -0.4, 0] }, { at: [0.13, 0.5, 0.34], elbow: [1, -0.4, 0] }];
  const row = (dt) => {
    // They walk one behind the other, each at her own beat and never quite in line
    const all = [she, girl, ...others];
    all.forEach((p, i) => {
      const [, , ahead, aside] = i === 0 ? [0, 0, 0, 0] : i === 1 ? [0, 0, 1.25, 0.42] : ROW[i - 2], sway = 0.1 * Math.sin(clock * 0.31 + i * 2.1), d = gone + ahead + 0.12 * Math.sin(clock * 0.23 + i * 1.7);
      const x = WELL.x + 1.2 + ALONG.x * d + SIDE.x * (aside + sway), z = WELL.z - 0.4 + ALONG.z * d + SIDE.z * (aside + sway);
      p.x = x;
      p.z = z;
      p.facing = Math.PI - HEAD + 0.04 * Math.cos(clock * 0.31 + i * 2.1);
      strides[i] += dt * PACE;
      if (dt && strides[i] > 0.62) {
        strides[i] = 0;
        splashes.step(p.x + 0.09 * Math.sin(i + clock * 9), p.z, ALONG.x * 0.6, ALONG.z * 0.6, i < 2 ? 0.2 : 0.14, i < 4 ? 2 : 1);
        // (water has slopped over the lip and drips from the belly of the jar)
        if (i !== 1 && ROW[i - 2]?.[4] !== 'basket' && i < 6) { const a = Math.random() * 6.28, high = 1.86 * p.rig.s; splashes.drip(p.x + Math.cos(a) * 0.17, high, p.z + Math.sin(a) * 0.17, ALONG.x * PACE, ALONG.z * PACE); }
        if (i < 2) sound('step', { on: 'water', at: _w.set(p.x, 0, p.z), strength: i ? 0.35 : 0.5 });
      }
    });
  };

  const enterYard = (hour) => {
    show('yard');
    lamps(hour);
    tale.shade(court.colliders, court.centre);
    for (const p of [wife, daughter, son]) { Object.assign(p, { hidden: true, gaze: null, mood: null }); p.rig.grip = null; }
    court.sleepers.on(false);
    court.dish.visible = court.blanket.visible = court.skirt.visible = false;
    son.role.y = undefined;
    court.night.visible = false;
    court.house.castShadow = true;
    uYard.value = 0;
    weeks.group.visible = false;
    bakery.group.visible = true;
    bakery.right.group.visible = bakery.left.group.visible = false;
    court.burn(0);
    court.dark(false);
  };

  const scenes = {
    wake() {
      enterYard(['dawn', 'dawn', 0]);
      court.sleepers.on(true);
      weeks.group.visible = true;
      weeks.hand.group.visible = false;
      weeks.serve();
      weeks.set(0);
      court.burn(0.12);
      court.put(wife, COUNT.x + 0.1, COUNT.z + 0.78, Math.PI + 0.12, 'sits', [[0.03, 0.27, 0.36], [0.05, 0.28, 0.38]], 0.24, 0.34);
      from(-2.75, 0.98, 3.55, 0.68, 0.6, -0.9, 52);
      hud.goal('');
      to('wake');
    },
    count() {
      wife.hidden = true;
      weeks.hand.group.visible = true;
      // The sun has come over the wall, and its light still lies flat over the cloth (flatter than the wall would let it in: that throws no shadow now)
      lamps(['dawn', 'morning', 0.28]);
      court.house.castShadow = false;
      tale.shade([], court.centre);
      from(COUNT.x - 0.01, 0.5, COUNT.z + 0.6, COUNT.x + 0.0, 0.0, COUNT.z - 0.1, 61);
      to('count');
    },
    well() {
      show('flat');
      lamps(['sunrise', 'sunrise', 0]);
      tale.shade([], { x: WELL.x + 20, z: WELL.z - 20 });
      sea.setBed(beds.near, beds.wide);
      sea.setTide(TIDE);
      setTide(TIDE);
      gone = 0;
      clock = 0;
      row(0);
      // She squats at the spring, the girl beside her; the first of the others are on their way already
      Object.assign(she, { x: WELL.x - 0.46, z: WELL.z - 0.62, facing: 0.62, way: { ...squats } });
      Object.assign(girl, { x: WELL.x - 1.15, z: WELL.z - 1.5, facing: 0.75 });
      const wait = [[1.45, 0.42, -1.5], [2.3, -1.5, -1.2], [4.6, -4.4, 2.38], [6.0, -5.2, 2.38], [7.4, -7.0, 2.3], [9.0, -8.0, 2.4], [10.4, -9.8, 2.38]];
      others.forEach((p, i) => { const [x, z, facing] = wait[i]; Object.assign(p, { x: WELL.x + x, z: WELL.z + z, facing }); });
      for (const p of [girl, ...others]) p.rig.reset(p.x, p.z, p.facing, wet);
      she.rig.hold = null;
      from(WELL.x - 3.9, 0.46, WELL.z + 2.3, WELL.x + 0.6, 0.86, WELL.z - 0.3, 46);
      hud.goal('');
      to('well');
    },
    walk() {
      she.way = undefined;
      gone = 0.6;
      clock = 0;
      tilt = 0.02;
      row(0);
      for (const p of [she, girl, ...others]) { p.rig.reset(p.x, p.z, p.facing, wet); }
      she.rig.hold = null;
      she.rig.manner = 'head';
      follow(0, true);
      tale.pad('steer');
      hud.goal('Keep the jar steady');
      to('walk');
    },
    bread() {
      enterYard(['morning', 'morning', 0]);
      hud.goal('');
      bakery.right.group.visible = bakery.left.group.visible = true;
      bakery.stacked(2);
      // The two who wait for it
      court.put(daughter, 0.44, 1.71, -Math.PI / 2 - 0.04, 'sits', [[0.15, 0.3, 0.38], [0.15, 0.3, 0.38]], 0.2, 0.06);
      court.put(son, 0.4, 1.33, -Math.PI / 2 + 0.16, 'sits', [[0.2, 0.2, 0.36], [0.14, 0.26, 0.36]], 0.3, -0.04);
      son.role.y = 0.13; // (on a folded blanket, to see what there is to see)
      court.blanket.visible = true;
      // (they look at the bread; when it is up in the light, at her; she has a dish ready for it)
      daughter.gaze = court.at(HEARTH.x + 0.05, 0.42, HEARTH.z);
      son.gaze = daughter.gaze.clone();
      court.dish.visible = true;
      court.burn(0.75);
      bakery.take();
      breads = 0;
      over(0);
      to('bread');
    },
    choice() {
      enterYard(['morning', 'noon', 0.85]);
      uYard.value = 1; // (a mat of palm ribs hangs over the place now)
      weeks.group.visible = weeks.hand.group.visible = true;
      weeks.set(4);
      weeks.serve({ breads: 6, fishes: true });
      from(COUNT.x + 0.0, 1.02, COUNT.z + 0.55, COUNT.x + 0.0, 0.0, COUNT.z - 0.2, 60);
      to('choice');
    },
    steps() {
      enterYard(['evening', 'dusk', 0.6]);
      court.burn(0.12);
      court.put(wife, SPOTS.her.x, SPOTS.her.z, Math.PI - 0.95, 'sits');
      court.put(son, SPOTS.from.x, SPOTS.from.z, 0);
      court.put(daughter, -3.45, 0.14, 1.6, 'sits');
      daughter.way = { ...stands, hands: [[0.1, 1.1, 0.24], [0.1, 1.08, 0.25]] };
      daughter.gaze = son.rig.headAt;
      daughter.mood = 'smile';
      court.bounce(MIDDLE.x + 1.6, 1.25, MIDDLE.z + 0.5, 1.1);
      steps.start(0.5);
      court.skirt.visible = true;
      court.skirt.position.set(SPOTS.her.x, 0, SPOTS.her.z);
      court.skirt.rotation.y = Math.PI - 0.95;
      beside(0);
      to('steps');
    },
    night() {
      enterYard(['night', 'night', 0]);
      court.sleepers.on(true);
      court.night.visible = true;
      court.burn(0.3);
      court.dark(true);
      court.put(wife, BEDSIDE.x, BEDSIDE.z, 0.75, 'sits', [[0.14, 0.24, 0.27], [0.2, 0.17, 0.6]], 0.5, 0.2);
      wife.rig.grip = [0.35, 0.08];
      wife.gaze = court.at(1.78, 0.14, -1.24);
      wife.gaze.heed = 0.9;
      from(3.3, 0.95, -1.15, 1.3, 0.45, -1.27, 54);
      to('night');
    }
  };
  const BEDSIDE = { x: 1.32, z: -1.55 };
  const stands = { pelvis: [0.95, 0], tilt: 0.02, chest: 0.12, feet: [[0.1, 0, 0.03], [0.1, 0, -0.02]], knee: [0.12, 0, 1], elbow: [0.7, -0.6, -0.3], head: 0.12 };
  const squats = { pelvis: [0.215, -0.17], tilt: 0.36, chest: 0.52, feet: [[0.13, 0, 0.05], [0.13, 0, 0.02]], knee: [0.55, 1, 0.7], hands: [[0.12, 0.4, 0.46], [0.13, 0.2, 0.5]], elbow: [0.9, -0.3, 0], head: 0.15 };

  /** The camera beside the row: close to her at first, then far back, low over the water, with the whole row before the sun */
  const follow = (slow, now = false) => {
    // Round from her side to behind her, until the sun stands before them all; then slowly away
    const k = span(3, 12, t), far = span(9, 17, t), angle = lerp(1.15, 0.5, k), away = lerp(lerp(4.6, 4.9, k), 10.5, far), back = -Math.cos(angle) * away, out = Math.sin(angle) * away, high = lerp(lerp(0.85, 0.95, k), 0.36, far);
    const x = she.x + ALONG.x * back + SIDE.x * out, z = she.z + ALONG.z * back + SIDE.z * out, ahead = lerp(lerp(0.95, 1.5, k), 4.6, far), aside = lerp(0.2, 0.45, k);
    from(x, bed(x, z) + 0.06 + high, z, she.x + ALONG.x * ahead + SIDE.x * aside, lerp(1.15, 1.75, far), she.z + ALONG.z * ahead + SIDE.z * aside, lerp(48, 44, far), now ? 0 : slow);
  };
  /** Bent over the iron, a little closer while the dough goes round, back and up when the bread is held against the sun */
  const over = (slow) => {
    const s = bakery.stage, up = s === 'lifts' ? span(0.4, 1.4, bakery.t) * (1 - span(2.7, 3.5, bakery.t)) : 0, k = s === 'rubs' || s === 'bakes' ? 1 : 0;
    // (the baker looks along +x: her x is the yard's z, her z the yard's -x)
    const P = (x, y, z) => [HEARTH.x - z, HEARTH.y + y, HEARTH.z + x], a = P(0.02, lerp(0.64 - 0.04 * k, 0.61, up), lerp(0.6 - 0.02 * k, 0.76, up)), b = P(-0.02, lerp(0.1 - 0.02 * k, 0.2, up), lerp(-0.26 + 0.05 * k, -0.24, up));
    from(...a, ...b, lerp(64 - 2 * k, 58, up), slow);
  };

  const play = {
    wait() {},
    wake(dt) {
      once('gone', 'First light. The men have been at sea for seven weeks.', 5);
      from(-2.75 + 0.3 * ease(t / 9), 0.98, 3.55 - 0.35 * ease(t / 9), 0.68, 0.6, -0.9, 52, 0.6);
      if (t > 2.4) hud.offer('Look in the sack', 'rice');
      if (input.acted() || t > 11) cut(scenes.count);
    },
    count(dt) {
      const laid = weeks.size.filter((v) => v > 0.95).length, act = input.acted();
      if (!said.has('lent')) once('lent', 'The captain lent you rice in May. In his book it stands at half as much again.', 6.5);
      if (weeks.busy) { idle = 0; hud.offer(''); return; }
      if (laid < 4) {
        hud.offer(laid ? 'One more week' : 'Count the weeks', 'rice');
        if (act || idle > (laid ? 1.6 : 3)) { weeks.lay(laid); sound('grain', { strength: 0.7 }); hud.offer(''); idle = 0; }
      } else {
        once('four', 'Six weeks until August, and rice for four.', 5);
        if (idle > 1.4) hud.offer('Take the jar', 'jar');
        if ((act && idle > 1.4) || idle > 9) cut(scenes.well, 0.6);
      }
    },
    well(dt) {
      once('water', 'The wells of the town are bitter. Out here sweet water comes up, until the sea covers it again.', 6.5);
      if (Math.random() < dt * 2.2) splashes.step(WELL.x + (Math.random() - 0.5) * 0.7, WELL.z + (Math.random() - 0.5) * 0.7, 0, 0, 0.16, 0);
      if (!rises && t > 1.5) hud.offer('Fill the jar', 'jar');
      if (!rises && (input.acted() || t > 9) && t > 1.5) { rises = 1; t = 0; hud.offer(''); sound('pour', { at: _w.set(WELL.x, 0, WELL.z) }); }
      if (rises === 1 && t > 2.6) { hud.offer('Lift it up', 'up'); if (input.acted() || t > 8) { rises = 2; cut(scenes.walk, 0.35); } }
    },
    walk(dt) {
      // It leans to one side and more and more to that side, until one steps over against it
      gone += PACE * dt;
      row(dt);
      const side = (input.held.has('KeyD') || input.held.has('ArrowRight') ? 1 : 0) - (input.held.has('KeyA') || input.held.has('ArrowLeft') ? 1 : 0);
      drift += (0.55 * Math.sin(clock * 0.83 + 1) + 0.4 * Math.sin(clock * 0.37) - drift) * near(dt, 0.5);
      tilt = clamp(tilt + dt * (0.22 * drift + 0.3 * tilt + 0.75 * side) - tilt * Math.abs(tilt) * dt * 1.6, -0.34, 0.34);
      if (!side && Math.abs(tilt) > 0.28) tilt *= 1 - dt * 1.5; // (her other hand comes up: it never falls)
      if (Math.abs(tilt) > 0.2 && (slop -= dt) < 0) {
        slop = 0.7;
        const p = _w.copy(jar.position).addScaledVector(_v.set(0, 1, 0).applyQuaternion(jar.quaternion), 0.44);
        splashes.step(p.x, p.z, 0, 0, 0.3, 4);
        sound('splash', { at: p, strength: 0.4 });
      }
      she.rig.manner = Math.abs(tilt) > 0.17 ? 'heads' : 'head';
      follow(0.35);
      if (t > 8) hud.goal('');
      if (t > 7) once('town', 'Every summer the town belongs to the women. They keep it going until the boats come back.', 6);
      if (t > 15.5) once('trap', 'The girl has been to the fish trap. Three fish today.', 5);
      if (t > 22) cut(scenes.bread, 0.7);
    },
    bread(dt) {
      const at3 = court.fire.at, { stage: s } = bakery, first = breads === 0, act = input.acted(), spot = s === 'rubs' ? pointed() : null;
      touched = spot ? 0 : touched + dt;
      if (act && s === 'rubs') helps = 1.15;
      helps = Math.max(s === 'rubs' && touched > 1.1 ? 0.34 + breads * 0.35 : 0, helps - dt * 0.8);
      const done = bakery.share, before = s, count0 = bakery.count;
      bakery.update(dt, { finger: spot, helps: spot ? 0 : helps });
      over(0.28);
      if (s === 'rubs') {
        if (bakery.t > 0.5) once('dough', 'A handful of wet dough, round and round, before it dries.', 5);
        hud.offer(done < 0.9 ? 'Spread it' : '', 'bread');
        if (Math.random() < dt * 7) court.fires.puff(_w.copy(at3).add({ x: -0.05 + (Math.random() - 0.5) * 0.2, y: 0.17, z: (Math.random() - 0.5) * 0.2 }), { steam: 1, dense: 0.13, wide: 0.07, all: 0.9, up: 0.5, lit: 0.1 });
      } else if (s === 'bakes') {
        if (before === 'bakes' && bakery.t < dt * 2) sound('hiss', { strength: 0.35 });
        if (bakery.t > 1.0) {
          hud.offer('Lift it off', 'up');
          if (act || bakery.t > (first ? 5 : 2.6)) { bakery.lift(); hud.offer(''); sound('cloth', { strength: 0.35 }); }
        }
        if (Math.random() < dt * 9) court.fires.puff(_w.copy(at3).add({ x: (Math.random() - 0.5) * 0.26, y: 0.17, z: (Math.random() - 0.5) * 0.26 }), { steam: 0.9, dense: 0.12, wide: 0.08, all: 1.1, up: 0.55, lit: 0.1 });
      } else if (s === 'lifts') {
        hud.offer('');
        // A thread of steam from the hot sheet
        if (bakery.t > 0.6 && bakery.t < 3.2 && Math.random() < dt * 22) court.fires.puff(_w.copy(at3).add({ x: 0.16 - 0.05 * Math.random(), y: 0.16 + bakery.height * 0.95, z: -0.03 + 0.05 * Math.sin(clock * 0.9) }), { steam: 1, dense: 0.17, wide: 0.014, all: 0.85, up: 0.3, lit: 0.1 });
        for (const [p, late] of [[daughter, 0], [son, 0.35]]) {
          const to = span(1.5 + late, 1.9 + late, bakery.t) * (1 - span(3.0, 3.3, bakery.t));
          p.gaze.copy(_v.copy(court.at(HEARTH.x + 0.05, 0.36, HEARTH.z)).lerp(eye, to));
          p.mood = bakery.t > 1.2 + late ? 'smile' : null;
        }
        if (bakery.t > 1.0) once('thin', 'Thin as paper. Held up, it lets the sun through.', 4.5);
      } else if (s === 'laid') {
        if (bakery.t > 0.25) {
          breads++;
          if (breads < 3) bakery.take(); else cut(scenes.choice, 0.6);
        }
      }
      if (count0 !== bakery.count) sound('cloth', { strength: 0.25 });
    },
    choice(dt) {
      weeks.update(dt);
      once('fork', 'Noon. Bread for today and tomorrow, and three fish.', 4.5);
      if (t > 1.6 && !record.home) {
        hud.offer('Keep it all', 'bread');
        hud.other('Sell half', 'coin');
        const sell = input.second(), keep = input.acted();
        if (sell || keep) {
          record.home = sell ? { rice: 6, annas: 42 } : { rice: 4, annas: 0 };
          hud.offer('');
          hud.other('');
          t = 0;
          sound(sell ? 'coin' : 'cloth');
          hud.say(sell ? 'A few annas in the lane, every day. By August they make two more weeks of rice.' : 'Today everybody has enough. For the last two weeks you must ask the captain again.', 6);
        }
      }
      if (record.home) {
        const sold = record.home.rice === 6;
        weeks.serve({ breads: sold ? (t > 0.5 ? 3 : 6) : Math.max(0, 6 - Math.floor(clamp((t - 0.6) / 2.4) * 6)), fishes: sold ? t < 0.5 : t < 1.4, paid: sold && t > 0.5 });
        if (sold && !weeks.busy && t > 1.3) { const n = weeks.size.findIndex((v) => v < 0.95); if (n >= 0) { weeks.lay(n); sound('grain', { strength: 0.7 }); } }
        if (t > 6.3) cut(scenes.steps, 0.7);
      }
    },
    steps(dt) {
      once('stands', 'In the evening the little one stands, and will not sit down again.', 5);
      if (!steps.on) {
        if (t > 1.8) hud.offer('Hold out your arms', 'arms');
        if ((input.acted() && t > 1.8) || t > 9) { steps.go(); hud.offer(''); }
      }
      steps.update(dt);
      // (his sister at the gate claps for him, faster when he has arrived)
      const beat = steps.t > 5.6 ? 11 : 7.5, claps = steps.on ? span(0.6, 1.4, steps.t) : 0;
      for (const h of daughter.way.hands) { h[0] = lerp(0.1, 0.012 + 0.085 * Math.abs(Math.sin(t * beat * 0.5)), claps); h[1] = lerp(1.0, 1.17, claps); }
      if (steps.t > 0.8) once('lets', 'He lets go.', 2.6);
      if (steps.t > 6.4) once('father', 'His first steps. His father does not know it yet.', 5);
      if (steps.t > 11.6) cut(scenes.night, 1.0);
      beside(steps.on ? 0.7 : 0.3);
    },
    night(dt) {
      once('sings', 'Next door a neighbour sings until her children sleep.', 5);
      // She looks at the children, then up, and one looks where she looks
      const up = span(4.5, 10, t), looks = span(2.6, 5, t);
      wife.way.head = lerp(0.2, -0.3, looks);
      wife.way.chest = lerp(0.42, 0.3, looks);
      // (her hand lies on the sheet over his shoulder, and goes up and down with it)
      reach(wife, 1, court.at(1.715, 0.268 * court.sleepers.lift, -1.02), wife.way.hands[1]);
      wife.gaze.copy(court.at(lerp(1.78, -8, looks), lerp(0.14, 7, looks), lerp(-1.24, 2.5, looks)));
      from(3.3, 0.95, -1.15, 1.3, lerp(0.45, 2.9, up), lerp(-1.27, -1.0, up), lerp(54, 62, up), 0.5);
      if (t > 7.5) once('stars', 'The same stars stand over the pearl bank.', 6);
      if (t > 11) hud.offer('Go on');
      if ((t > 11 && input.acted()) || t > 15) { to('over'); tale.next(); }
    },
    over() {}
  };

  // --- The first steps ----------------------------------------------------------------------------------------------------------------
  // They have the gap in the fence behind them, and in it the sun; both turn a little to the one who looks on
  const MIDDLE = { x: -2.3, z: 0.1 }, SPOTS = PLACES(MIDDLE.x, MIDDLE.z), steps = createSteps(wife, son, (x, z) => court.at(x, 0, z), SPOTS);
  /** At the height of the child's eyes, closer as he comes closer to her */
  const beside = (slow) => {
    const k = steps.apart, done = span(5.4, 7.5, steps.t), away = lerp(1.36, 1.92, k) - 0.12 * done, c = Math.cos(LOOK), n = Math.sin(LOOK), aside = lerp(0.2, 0.02, k);
    from(MIDDLE.x + c * away - n * aside, lerp(0.62, 0.56, k), MIDDLE.z + n * away + c * aside, MIDDLE.x - n * aside, lerp(0.56, 0.52, k) + 0.02 * done, MIDDLE.z + c * aside, 50, slow);
  };

  /** What one hears: birds over the wet sand, the fire, the lane, at night a voice */
  function listen() {
    const { sound: s } = tale;
    if (!s) return;
    const flatNow = place === 'flat', day = stage === 'bread' || stage === 'choice' || stage === 'steps';
    s.set('wind', flatNow ? 0.28 : 0.08);
    s.set('gulls', flatNow ? 0.5 : stage === 'night' ? 0 : 0.12);
    s.set('water', stage === 'well' ? 0.35 : flatNow ? 0.12 : 0);
    s.set('fire', stage === 'bread' ? 0.55 : stage === 'night' ? 0.12 : 0, { at: court.fire.at });
    s.set('souq', day ? 0.05 : 0);
    s.set('lullaby', stage === 'night' || stage === 'over' ? 0.6 : 0, { at: court.at(6.5, 1.2, -5) });
  }

  // The first pictures, behind the page with the text, show everything there will be, so that nothing needs building in the middle of the day
  let warm = 0;
  const kept = [];
  const ahead = (on) => {
    if (on) {
      warm = 4;
      for (const root of [court.group, flat, sea.mesh, ...images]) root.traverse((o) => { kept.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
      kept.push([town.group, town.group.visible, town.group.frustumCulled]);
      town.group.visible = true;
      town.group.traverse((o) => { if (o.isMesh && !images.includes(o)) { kept.push([o, o.visible, o.frustumCulled]); o.frustumCulled = false; } });
      return;
    }
    warm = 0;
    for (const [o, visible, culled] of kept) { o.visible = visible; o.frustumCulled = culled; }
    kept.length = 0;
  };

  return {
    group, pad: null,
    enter() {
      fog = [sky.uFogDensity.value, sky.uFogHeight.value];
      was = { sea: sea.mesh.visible, town: town.group.visible };
      scenes.wake();
      stage = 'wait';
      frame(0);
      ahead(true);
    },
    begin() { if (stage === 'wait') to('wake'); },
    court,
    /** Straight to a part of the day, to look at it (tests) */
    jump(name) { ahead(false); if (name === 'walk') scenes.well(); if (name === 'count') scenes.wake(); scenes[name](); },
    /** Which arrow brings the jar upright again */
    wish: () => (stage === 'walk' && Math.abs(tilt) > 0.055 ? -Math.sign(tilt) : 0),
    update(dt, elapsed) {
      if (warm && --warm === 0) ahead(false);
      t += dt;
      clock += dt;
      idle += dt;
      if (fade) {
        fade.t += dt;
        if (!fade.half && fade.t > fade.seconds + 0.05) { fade.half = true; fade.then(); hud.dim(0, 0.9); }
        if (fade.half && fade.t > fade.seconds + 0.3) fade = null;
      }
      if (!fade || fade.half) play[stage](dt, elapsed);
      else if (stage === 'walk') { gone += PACE * dt; row(dt); follow(0.35); }
      if (stage === 'wake' || stage === 'wait' || stage === 'count') weeks.update(dt);
      frame(dt);
      if (place === 'yard') court.update(dt, elapsed, camera);
      else {
        sand.position.set(camera.position.x, 0, camera.position.z);
        for (const o of spots) o.position.y = 0.02;
        crowd.update(dt, elapsed, camera, null);
        carry(dt);
        birds.update(dt, elapsed, stage === 'walk' ? she : { x: 0, z: 0, speed: 0 }, camera);
        splashes.update(dt);
      }
      listen();
    },
    leave() {
      ahead(false);
      for (const o of images) o.removeFromParent();
      [sky.uFogDensity.value, sky.uFogHeight.value] = fog;
      sea.mesh.visible = was.sea;
      town.group.visible = was.town;
      dispatchEvent(new Event('resize')); // (the stage sets its own angle of view again)
      hud.dim(1, 0);
      court.dispose();
    }
  };

  /** Her jar: at the spring in her hands, later on her head, leaning */
  function carry(dt) {
    if (stage === 'walk' || stage === 'over') {
      const { rig } = she;
      jar.quaternion.copy(rig.headQ).multiply(_q.setFromEuler(_e.set(0, 0, -tilt)));
      jar.position.set(0.05 * Math.sin(tilt), 0.262 * rig.s, -0.005).applyQuaternion(rig.headQ).add(rig.headAt);
      return;
    }
    // Lying in the water with its mouth to the spring, then upright and full
    const k = rises ? span(1.6, 2.5, t) : 0, bob = rises === 1 && t < 1.7 ? 0.05 * Math.sin(t * 9) : 0;
    jar.position.set(WELL.x - 0.17, bed(WELL.x, WELL.z) + lerp(0.03, 0.05, k), WELL.z - 0.2);
    jar.quaternion.setFromEuler(_e.set(-0.85 * (1 - k) + bob * 0.6, 0.62 + Math.PI, 0.3 * (1 - k), 'YXZ'));
    she.way.hands[0].splice(0, 3, lerp(0.14, 0.13, k), lerp(0.24, 0.4, k), lerp(0.5, 0.46, k));
    she.way.hands[1].splice(0, 3, lerp(0.14, 0.13, k), lerp(0.2, 0.4, k), lerp(0.42, 0.46, k));
  }

  /** The camera, and what one looks round with a finger */
  function frame(dt) {
    const k = soft ? near(dt, soft) : 1;
    eye.lerp(toEye, k);
    at.lerp(toAt, k);
    fov += (toFov - fov) * k;
    const { right, down } = input.read(), still = stage === 'bread' && bakery.stage === 'rubs';
    if (Math.abs(right) + Math.abs(down) > 0.0005) silent = 0; else silent += dt;
    if (!still) { yaw = clamp(yaw - right, -0.55, 0.55); pitch = clamp(pitch - down, -0.3, 0.3); }
    if (silent > 1.4) { yaw -= yaw * near(dt, 0.7); pitch -= pitch * near(dt, 0.7); }
    camera.position.copy(eye);
    camera.position.y += place === 'yard' ? 0.004 * Math.sin(clock * 0.9) : 0;
    _v.copy(at).sub(eye);
    const long = _v.length(), turn = Math.atan2(_v.x, _v.z) + yaw, tip = clamp(Math.asin(_v.y / long) + pitch, -1.5, 1.4), c = Math.cos(tip);
    camera.up.set(0, 1, 0);
    camera.lookAt(_w.set(eye.x + Math.sin(turn) * c, eye.y + Math.sin(tip), eye.z + Math.cos(turn) * c));
    const angle = innerWidth < innerHeight ? fov : fov * 0.8;
    if (Math.abs(angle - camera.fov) > 0.02) { camera.fov = angle; camera.updateProjectionMatrix(); }
  }
}
