import * as THREE from 'three/webgpu';
import { LANDING, SPRING, START, bed, beyond, mirror, sandMesh, seaBeds, setTide, toShore, way } from '../flats.js';
import { Birds, Litter, Splashes, TRAP, fort, spring, trap, village, waterSkin } from '../flats-life.js';
import { KIND, Masonry, boxRing, look, meshOf, outlineCollider, roundCollider } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { boatGeometry, createFleet } from '../boats.js';
import { createAnimals, createMount } from '../mounts.js';
import { createPeople } from '../people.js';
import { smooth } from '../land.js';
import { PHONE } from '../stage.js';
import { PLACES } from '../shore-1902.js';
import * as goods from '../props.js';

// The second chapter: over the bed of the sea at low water, from the town to the spit of Bu Mahir, while the tide comes back.
//
// Lorimer's gazetteer (written before 1908) and the pilot books know the spit as Halat Abu Mahur: a village of huts and houses, joined to
// the town only at low water, and at its end a fort with one large and three small towers, bombarded and dismantled at the fall of
// Shaikh Muhammad bin Khalifah in 1868 (Lorimer has 1867), in whose walls the ruler kept his mares. The great spring lies under water
// east of it; lesser ones were scattered over the flats. Who is on the way this morning, and the landing, are imagined.

const TIDE = { low: -0.515, high: -0.39 }; // m; the flat lies at about -0.5
// One is well out on the sand already when the chapter begins: about 500 m to go, a good minute at a gallop, with something to see every quarter of it
const OUT = 398; // z
const CAPTAIN = { x: 383.6, z: 906.2 }, BOAT = { x: 374.6, z: 909.6, turn: 0.32 };
const TEXTS = {
  tide: 'The tide has turned. Within the hour the sea will cover all of this again.',
  spring: 'Fresh water wells up here through the bed of the sea. The largest spring of this kind, off Bu Mahir, gives the town most of its water.',
  fort: 'The fort of Bu Mahir. British warships fired on it in 1868, and it was taken apart. Now the ruler keeps his mares in it.',
  boats: 'The big boats lie off the spit, where the water is deep. Your captain, the nakhuda, stands by the small one.'
};
const HELP = [
  'Keep to the tracks. They lead south, to the fort at the end of the spit.', 'The water is coming in from the west. It is not deep yet, but your captain is waiting.',
  'Bu Mahir lies to the south, where the masts stand.'
];

const facing = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);

/** The line of pack donkeys goes beside the trodden way, from the spring to the town */
const caravan = () => Array.from({ length: 12 }, (_, i) => { const z = 560 - i * 20; return [way(z) - 4.4, z]; });

/** Everybody on the way and at the landing. small: a child's height; from: how far along its path somebody is at first (m) */
function cast() {
  const list = [], add = (outfit, seed, pose, x, z, face, more = {}) => list.push({ outfit, seed, pose, x, z, facing: face, ...more });
  const along = (from, to, side) => { const n = Math.ceil(Math.abs(to - from) / 22); return Array.from({ length: n + 1 }, (_, i) => { const z = from + (to - from) * i / n; return [way(z) + side, z]; }); };
  const walk = (outfit, seed, path, speed, more) => add(outfit, seed, 'walk', path[0][0], path[0][1], 0, { path, speed, ...more });
  const talk = (a, b, one, two, seed) => { add(one, seed, 'talk', a.x, a.z, facing(a, b)); add(two, seed + 1, 'talk', b.x, b.z, facing(b, a)); };
  // On foot over the flat, with loads
  walk('porter', 701, along(338, 600, -2.4), 1.25, { load: 'bundle' });
  walk('diver', 702, along(344, 610, -3.5), 1.22, { load: 'bundle' });
  walk('woman', 703, along(470, 345, 3.2), 1.0, { load: 'basket' });
  walk('diver', 33, along(472, 346, 4.2), 1.0, { small: 0.66 });
  walk('porter', 705, along(800, 560, -2.6), 1.2, { load: 'jar' });
  walk('boatman', 706, along(690, 868, 2.4), 1.25, { load: 'bundle' });
  walk('elder', 707, along(560, 700, 5), 0.8);
  // Gathering shellfish on the banks
  add('woman', 711, 'squat', 341, 437.5, 0.6);
  add('woman', 712, 'squat', 346.5, 433.6, -1.2);
  add('woman', 713, 'stand', 343.6, 431.4, 1.9, { load: 'basket' });
  add('diver', 46, 'squat', 339.4, 440.3, 2.2, { small: 0.6 });
  walk('diver', 54, [[334, 444], [340, 451], [349, 444], [355, 438]], 0.9, { small: 0.7 });
  add('diver', 98, 'squat', 330.5, 458.4, -0.8, { small: 0.68 });
  // Two men empty the fish trap
  const c = Math.cos(TRAP.turn), d = Math.sin(TRAP.turn), yard = (u, v) => [TRAP.x + u * c - v * d, TRAP.z + u * d + v * c];
  add('diver', 721, 'squat', ...yard(12.2, -0.5), 1.2, { way: 'squatReach' });
  add('boatman', 722, 'stand', ...yard(13, 1.2), 2.6, { load: 'basket' });
  // With the animals that carry water to the town
  walk('porter', 708, caravan(), 1.15, { from: 24 });
  walk('diver', 709, caravan(), 1.15, { from: 0.2 });
  // At the spring
  add('diver', 731, 'squat', SPRING.x + 2.35, SPRING.z - 0.5, -1.35, { way: 'squatReach' });
  add('porter', 732, 'stand', SPRING.x + 3.3, SPRING.z + 1.9, -2.0);
  add('porter', 733, 'squat', SPRING.x - 2.2, SPRING.z + 0.9, 1.9);
  // By the boat that waits for water
  add('boatman', 741, 'crossLegged', 354.2, 575.2, -1.9);
  // The landing: the captain and his men, those who load, those who see them off
  add('captain', 401, 'stand', CAPTAIN.x, CAPTAIN.z, -2.6);
  add('boatman', 752, 'stand', BOAT.x + 1.6, BOAT.z + 1.55, 2.9);
  walk('porter', 753, [[401.5, 899.5], [392, 902.5], [380.5, 911.5]], 1.0, { load: 'bundle' });
  walk('diver', 754, [[381.4, 913], [391, 905.5], [402, 904]], 1.0, { load: 'basket' });
  walk('boatman', 755, [[397, 914.5], [386, 919], [381, 921.4]], 0.95, { load: 'jar' });
  talk({ x: 392.4, z: 896.2 }, { x: 393.5, z: 895.4 }, 'merchant', 'townsman', 757);
  talk({ x: 387.2, z: 899 }, { x: 386.6, z: 900.1 }, 'diver', 'boatman', 759);
  add('elder', 761, 'crossLegged', 399.6, 907.4, -1.7);
  add('townsman', 762, 'crossLegged', 398.8, 909.3, -1.2);
  add('diver', 763, 'squat', 396.2, 907.6, 1.6);
  add('diver', 764, 'squat', 389.6, 910.8, -1.4);
  add('woman', 765, 'stand', 397.4, 921.5, -1.7);
  add('woman', 766, 'stand', 398.5, 920.4, -1.6);
  add('diver', 125, 'stand', 396.6, 920.2, -1.7, { small: 0.62 });
  return list;
}

/** Huts, goods and gear at the landing, and what lies about at the spring and beside the waiting boat */
function things(shore, flat) {
  const colliders = [], at = (x, z, turn = 0) => ({ x, z, y: bed(x, z), turn });
  const put = (m, make, place, options, r = 0) => { make(m, place, options); if (r) colliders.push(roundCollider(place.x, place.z, r, place.y - 0.5, place.y + 1.2)); };
  [[394.6, 899.6, 'dates'], [395.4, 899.1, 'rice'], [395.1, 900.3, 'dates'], [396.2, 900.1, 'rice'], [394.2, 900.6, 'dates']].forEach(([x, z, fill], i) => put(shore, goods.sack, at(x, z, i), { fill, open: false, seed: 91 + i }, 0.35));
  [[393.4, 914.4, 0.74], [394.3, 914.9, 0.66], [393.8, 915.6, 0.7], [394.9, 915.9, 0.6]].forEach(([x, z, h], i) => put(shore, goods.jar, at(x, z, i), { h, seed: 101 + i }, 0.32));
  put(shore, goods.anchor, at(387.6, 915.6, 0.6), { seed: 111 }, 0.4);
  put(shore, goods.anchor, at(389.5, 890.4, 2.1), { seed: 112 }, 0.4);
  put(shore, goods.gear, at(390.4, 912.2, -1.2), { seed: 113 });
  put(shore, goods.gear, at(386.2, 911.2, -0.8), { seed: 114 });
  put(shore, goods.nets, at(397.4, 889.8, 0.9), { seed: 115 }, 0.8);
  put(shore, goods.poles, at(399.4, 929.8, 0.4), { n: 14, length: 3.4, seed: 116 }, 0.8);
  put(shore, goods.shells, at(392.4, 926.4), { r: 1.7, h: 0.45, seed: 117 }, 1.1);
  put(shore, goods.mat, at(399, 908.3, -1.5), { w: 2.6, d: 1.9, seed: 118 });
  put(shore, goods.coffee, at(397.7, 908.4, 1.6), { seed: 119 }, 0.4);
  put(shore, goods.basket, at(391.8, 899.8), { r: 0.34, h: 0.3, fill: 'fish', seed: 120 }, 0.3);
  put(shore, goods.basket, at(398.4, 912.6), { r: 0.3, h: 0.28, fill: 'dates', seed: 121 }, 0.3);
  put(shore, goods.firewood, at(403.4, 902.2, 0.5), { seed: 122 }, 0.5);
  const line = [[400.4, 914.8], [400.2, 918.2]].map(([x, z]) => [x, bed(x, z) + 1.55, z]);
  goods.hanging(shore, ...line, { drop: 0.9, kind: 'net', seed: 123 });
  for (const [x, , z] of line) shore.tube([[x, bed(x, z) - 0.3, z], [x + 0.03, bed(x, z) + 1.7, z]], 0.035, 6, look(0x7b6547, KIND.pole, { extra: 0.6 }));
  // Full skins by the spring, a jar, and the grapnel of the boat that lies dry
  const S = SPRING;
  [[2.9, 0.7, 0.4], [3.4, 0.3, 1.3], [3.3, 1.0, -0.4], [-2.6, 1.9, 0.9], [-3.0, 1.4, 2.2]].forEach(([x, z, turn], i) => waterSkin(flat, at(S.x + x, S.z + z, turn), { seed: i, full: i === 3 ? 0.6 : 1 }));
  put(flat, goods.jar, at(S.x - 2.7, S.z - 0.9, 1), { h: 0.55, seed: 131 }, 0.3);
  return colliders;
}

function boats(material) {
  // Those afloat lie at the height of the water, those on the sand where they were left by it
  const afloat = createFleet([
    { type: 'sambuk', x: 318, z: 934, turn: 2.75, state: 'anchored', sail: 'furled', seed: 5 }, { type: 'sambuk', x: 296, z: 893, turn: 2.55, state: 'anchored', sail: 'furled', seed: 8 },
    { type: 'batil', x: 300, z: 972, turn: 2.9, state: 'anchored', sail: 'furled', seed: 7 }, { type: 'jalbut', x: 262, z: 930, turn: 2.6, state: 'anchored', sail: 'furled', seed: 6 }
  ], { heightAt: bed, material });
  const aground = createFleet([
    { type: 'jalbut', x: 385.6, z: 925.6, turn: 0.35, state: 'beached', sail: 'furled', seed: 3 }, { type: 'batil', x: 385.4, z: 884.2, turn: -0.3, state: 'beached', sail: 'furled', seed: 4 },
    { type: 'mashuwah', x: 391.6, z: 892.4, turn: 0.2, state: 'beached', sail: 'none', seed: 1 }
  ], { heightAt: bed, material });
  // Those one never comes near are one shape
  const M = new THREE.Matrix4(), distant = new THREE.Mesh(mergeGeometries([
    ['sambuk', 236, 1010, 2.7, 'hoisted'], ['sambuk', 120, 860, 2.4, 'set'], ['batil', 40, 700, 2.2, 'set'], ['jalbut', -60, 560, 2.5, 'set'], ['sambuk', 20, 480, 2.6, 'hoisted'], ['batil', -30, 420, 2.6, 'lowered'],
    ['sambuk', -80, 395, 2.7, 'lowered'], ['sambuk', 190, 1190, 1.9, 'set'], ['jalbut', 205, 962, 2.8, 'hoisted'], ['batil', -140, 640, 2.4, 'set']
  ].map(([type, x, z, turn, sail], i) => boatGeometry(type, sail, i % 2, true).far.clone().applyMatrix4(M.makeRotationY(-turn).setPosition(x, 0, z)))), material);
  distant.name = 'DistantBoats';
  afloat.group.add(distant);
  return { afloat, aground };
}

let _beasts = null;
/** The donkey one rides, and the others. Made once: there is room for a certain number in mounts.js, and one may come here again */
function beasts() {
  if (!_beasts) {
    const path = caravan(), S = SPRING;
    _beasts = {
      mount: createMount('donkey', { heightAt: bed, trot: 4, run: 7.2 }), // (a good donkey at full gallop)
      animals: createAnimals([
        ...[0, 1, 2, 3].map((i) => ({ kind: 'pack', load: i === 2 ? 'jars' : 'skins', seed: 31 + i, path, speed: 1.15 })),
        { kind: 'pack', load: 'skins', seed: 41, x: S.x + 5.4, z: S.z + 1.6, facing: -1.9 }, { kind: 'pack', load: 'skins', seed: 42, x: S.x + 5.9, z: S.z - 1.2, facing: -1.2 },
        { kind: 'pack', load: 'panniers', seed: 43, x: 393.6, z: 903.4, facing: -0.7 }, { kind: 'horse', seed: 44, x: 389.2, z: 932.8, facing: 1.9 }, { kind: 'horse', seed: 47, x: 392.4, z: 931.2, facing: 2.7 }
      ], { heightAt: bed })
    };
  }
  _beasts.animals.animals.forEach((a, i) => {
    if (!a.role.path) return;
    const p = a.at(a.done = 20 - i * 4.6), q = a.at(a.done + 1); // one behind the other
    Object.assign(a, { x: p.x, z: p.z, facing: Math.atan2(q.x - p.x, q.z - p.z), sense: 1, wait: 0 });
    a.stand();
  });
  return _beasts;
}

export async function create(tale) {
  const { walker, sky, sea, camera, hud, input } = tale, group = new THREE.Group(), material = periodMaterial(), town = await tale.town();
  group.name = 'Crossing';
  const sand = sandMesh(sky.envRenderTarget.texture), beds = seaBeds();
  await tale.step('Building the fort of Bu Mahir');
  const parts = { Fort: new Masonry({ x: 388, z: 953 }), Trap: new Masonry({ x: 262, z: 528 }), Spring: new Masonry({ x: SPRING.x, z: SPRING.z }), Landing: new Masonry({ x: 396, z: 905 }) };
  const colliders = [...fort(parts.Fort), ...trap(parts.Trap), ...things(parts.Landing, parts.Spring)];
  spring(parts.Spring);
  const solid = Object.entries(parts).map(([name, m]) => meshOf(m, material, name));
  group.add(...solid);
  await tale.step('Raising the huts on the spit');
  const huts = village(material), { afloat, aground } = boats(material);
  group.add(huts.group);
  colliders.push(...huts.colliders);
  colliders.push(...aground.colliders, roundCollider(SPRING.x, SPRING.z, SPRING.r + 0.35, -2, 1));

  // The boat that takes us out, and one that lies on its side until the water comes
  const boat = new THREE.Mesh(boatGeometry('mashuwah', 'none', 0, true).near, material), dry = new THREE.Mesh(boat.geometry, material);
  for (const [mesh, name] of [[boat, 'Boat'], [dry, 'DryBoat']]) { mesh.name = name; mesh.castShadow = mesh.receiveShadow = true; group.add(mesh); }
  dry.position.set(350.4, bed(350.4, 577.6) + 0.3, 577.6);
  dry.rotation.set(-0.58, 0.75, 0.02, 'YXZ');
  colliders.push(roundCollider(350.4, 577.6, 1.5, -2, 1), outlineCollider(boxRing(BOAT.x, BOAT.z, BOAT.turn, 2.3, 0.75), -2, 1));

  await tale.step('Sending people out on the sand');
  const roles = cast(), people = createPeople(roles, { heightAt: bed, material });
  roles.forEach((role, i) => {
    const p = people.people[i];
    if (role.small) { p.rig.dress({ ...p.o, scale: role.small, girth: 0.94 }); p.o.scale = role.small; }
    if (role.from !== undefined) { Object.assign(p, p.route.at(role.from), { done: role.from, sense: 1 }); p.facing = Math.PI; p.rig.reset(p.x, p.z, p.facing, bed); }
  });

  await tale.step('Waking the birds');
  const birds = new Birds([
    { kind: 'wader', n: 14, spots: [[312, 384], [352, 398], [268, 440], [336, 470]], spread: 6, seed: 1 }, { kind: 'wader', n: 11, spots: [[322, 553], [282, 566], [368, 540], [300, 598]], spread: 5, seed: 2 },
    { kind: 'wader', n: 16, spots: [[343, 706], [392, 688], [300, 724], [384, 752]], spread: 7, seed: 3 }, { kind: 'wader', n: 9, spots: [[374, 836], [345, 842], [398, 806], [340, 790]], spread: 4, seed: 4 },
    { kind: 'gull', n: 7, spots: [[298, 545], [268, 600], [330, 610]], spread: 5, seed: 5 }, { kind: 'gull', n: 6, spots: [[362, 878], [330, 846], [372, 860]], spread: 5, seed: 6 },
    { kind: 'flamingo', n: 13, spots: [[282, 690], [262, 610], [300, 792]], spread: 11, seed: 7 }, { kind: 'heron', n: 1, spots: [[358, 733], [382, 772], [330, 702]], spread: 0.5, seed: 8 }
  ], [{ x: 250, z: 532, r: 12, y: 7 }, { x: 256, z: 526, r: 17, y: 10 }, { x: 360, z: 912, r: 19, y: 9 }, { x: 350, z: 925, r: 26, y: 13 }, { x: 378, z: 900, r: 15, y: 7.5 }]);
  const litter = new Litter(material), splashes = new Splashes();
  group.add(sand, afloat.group, aground.group, people.group, birds.group, litter.group, splashes.group);

  await tale.step('Saddling the donkeys');
  const { mount, animals } = beasts();
  mount.stand(way(OUT), OUT, 0.13);
  group.add(mount.group, animals.group);
  colliders.push(...animals.colliders);

  // The rough fort of the town's skyline makes room for this one; and the town shows in the wet sand as well
  const skyline = [];
  town.group.traverse((o) => { if (o.isMesh) skyline.push(o); });
  const rough = skyline.find((o) => o.name === 'Far' && Math.abs(o.position.x - PLACES.buMahir[0]) < 0.1 && Math.abs(o.position.z - PLACES.buMahir[1]) < 0.1);
  // (on phones without the images of small things)
  const small = (o) => PHONE && !/^(People|wader|flamingo)/.test(o.name);
  for (const o of [...solid, dry, aground.group, ...people.group.children.filter((c) => !small(c)), ...(PHONE ? [] : [huts.group])]) mirror(o);
  for (const o of birds.group.children.filter((c) => !small(c))) mirror(o, birds.image);
  const images = [...skyline.filter((o) => o.name.startsWith('Town_f')), mount.group, animals.group].flatMap((o) => mirror(o));
  const spots = []; // the dark spots under feet and hooves on phones: they lie on the water where there is any
  for (const o of [people.group, mount.group, animals.group]) o.traverse((t) => { if (t.name === 'Feet' || t.name === 'UnderAnimals') spots.push(t); });
  // What is too small or too faint to be seen from afar is not drawn there: [object, how far it is seen (m), where it is]
  const seen = [];
  group.updateMatrixWorld(true);
  for (const name of ['Landing', 'Spring', 'Doors']) seen.push([group.getObjectByName(name), name === 'Doors' ? 260 : 190]);
  for (const o of [...solid, dry, aground.group, huts.group]) o.traverse((t) => { if (t.userData.mirror) seen.push([t, 150]); });
  for (const s of seen) {
    const round = s[0].isInstancedMesh ? s[0] : s[0].geometry;
    round.computeBoundingSphere();
    s.push(round.boundingSphere.clone().applyMatrix4(s[0].matrixWorld));
  }

  let level = TIDE.low, clock = 0, stage = 'wait', best = Infinity, idle = 0, blocked = 0, held = 0, turn = 0, strides = 0, hoof = 0, bray = 24, fog = null;
  const crews = new THREE.Vector3(CAPTAIN.x, 3, CAPTAIN.z);
  const said = new Set(), target = new THREE.Vector3(), trod = new Float32Array(roles.length * 2);
  const say = (id) => { if (!said.has(id) && !(hud.quiet > 0)) { said.add(id); hud.say(TEXTS[id]); } };
  const tide = (t) => { sea.setTide(t); setTide(t); };
  /** Not into deep water, nor up into the town or among the houses of the spit */
  const may = (x, z) => {
    const d = toShore(x, z), ok = level - bed(x, z) < 0.62 && z > 296 && z < 1010 && x < 440 && (z < 420 ? d < 3 && x < 404 : d < (z > 872 ? 14 : 7)) && beyond(x, z) < 16;
    if (!ok) blocked = 1;
    return ok;
  };
  const near = (p, r) => Math.hypot(walker.x - p.x, walker.z - p.z) < r;

  /** Rings and drops from the donkey's hooves and from everybody near by who walks in the water */
  function splash(dt) {
    strides += walker.speed * dt;
    const step = walker.mount ? 0.34 + walker.speed * 0.05 : 0.7;
    if (strides > step) {
      strides = 0;
      hoof = (hoof + 1) % 4;
      const across = (hoof % 2 ? 0.13 : -0.13), fore = walker.mount ? (hoof < 2 ? 0.45 : -0.42) : 0, s = Math.sin(walker.heading), c = Math.cos(walker.heading), much = Math.min(1, walker.speed / 5);
      if (level - bed(walker.x, walker.z) > 0.02) tale.sound?.cue('splash', { strength: 0.25 + much * 0.6 });
      splashes.step(walker.x + s * fore + c * across, walker.z + c * fore - s * across, s * walker.speed, c * walker.speed, much, 2 + much * 8);
    }
    people.people.forEach((p, i) => {
      if (!p.route || Math.hypot(p.x - camera.position.x, p.z - camera.position.z) > 26 || Math.hypot(p.x - trod[i * 2], p.z - trod[i * 2 + 1]) < 0.62) return;
      trod[i * 2] = p.x;
      trod[i * 2 + 1] = p.z;
      splashes.step(p.x, p.z, 0, 0, 0.12, 1);
    });
  }

  /** The wide wet sand: wind, the water creeping in, the crews by their boats, now and then the donkey */
  function listen(dt) {
    const { sound } = tale;
    if (!sound) return;
    const depth = level - bed(walker.x, walker.z), boats = Math.hypot(walker.x - CAPTAIN.x, walker.z - CAPTAIN.z);
    sound.set('wind', 0.3);
    sound.set('gulls', 0.45);
    sound.set('water', Math.min(0.5, 0.1 + Math.max(0, depth) * 0.9));
    sound.set('song', 0.45 * Math.max(0, 1 - boats / 260), { at: crews });
    bray -= dt;
    if (bray < 0) { bray = 45 + 40 * Math.random(); if (walker.mount) sound.cue('bray', { strength: 0.6 }); else sound.cue('snort', { at: crews }); }
  }

  function guide(dt) {
    const away = Math.hypot(LANDING.x - walker.x, LANDING.z - walker.z);
    if (away < best - 6) { best = away; idle = 0; } else idle += dt;
    if (idle > 32 && !(hud.quiet > 0)) {
      idle = 0;
      best = away; // (whoever rides back starts again from there)
      hud.say(HELP[turn++ % HELP.length]);
    }
    held = blocked || held < 0 ? held + dt : 0;
    blocked = 0;
    if (held > 0.8 && !(hud.quiet > 0)) {
      held = -15; // (not again at once)
      hud.say(beyond(walker.x, walker.z) > -30 ? 'The bed falls away there. Stay on the sand.' : 'Not that way. The boats wait at Bu Mahir, to the south.');
    }
    if (clock > 1.5) say('tide');
    if (near(SPRING, 34)) say('spring');
    if (walker.z > 745) say('fort');
    if (away < 105) say('boats');
  }

  return {
    group, pad: 'walk', route: (x, z, to) => (z < LANDING.z - 40 ? { x: way(z + 16), z: z + 16 } : to),
    enter() {
      sea.setBed(beds.near, beds.wide);
      tide(level);
      tale.shade(colliders, { x: 385, z: 912 });
      if (rough) rough.visible = false;
      // A thin haze that lies low over the flat
      fog = [sky.uFogDensity.value, sky.uFogHeight.value];
      sky.uFogDensity.value = 0.00115;
      sky.uFogHeight.value = 38;
      walker.mount = mount;
      walker.enter({ colliders, heightAt: bed, may, start: { x: way(OUT), z: OUT, facing: 0.13 } });
      walker.own = mount;
    },
    begin() {
      stage = 'ride';
      hud.goal('Ride across to Bu Mahir');
      hud.mark(target.set(CAPTAIN.x, 3.4, CAPTAIN.z), 'Bu Mahir');
    },
    update(dt, elapsed) {
      if (stage !== 'wait') clock += dt;
      walker.update(dt);
      // The water rises with the way made, and slowly by itself
      const made = smooth(START.z, LANDING.z, walker.z), want = TIDE.low + (TIDE.high - TIDE.low) * Math.max(made, Math.min(1, clock / 420));
      if (want > level) tide(level = Math.min(want, level + dt * 0.004));
      sand.position.set(camera.position.x, 0, camera.position.z);
      for (const [o, far, at] of seen) o.visible = at.distanceToPoint(camera.position) < far;
      boat.position.set(BOAT.x, Math.max(level, bed(BOAT.x, BOAT.z) + 0.24) + 0.012 * Math.sin(elapsed * 1.3), BOAT.z);
      boat.rotation.set(0.02 * Math.sin(elapsed * 1.1), -BOAT.turn, 0.008 * Math.sin(elapsed * 1.7), 'YXZ');
      afloat.group.position.y = level;
      for (const o of spots) o.position.y = Math.max(0, level - bed(walker.x, walker.z));
      if (!walker.mount) mount.update(dt);
      people.update(dt, elapsed, camera, walker);
      animals.update(dt, elapsed, camera, walker);
      afloat.update(dt, elapsed, camera, walker);
      aground.update(dt, elapsed, camera, walker);
      birds.update(dt, elapsed, walker, camera);
      litter.update(camera);
      splash(dt);
      listen(dt);
      splashes.update(dt);
      if (stage === 'ride') {
        guide(dt);
        if (near(CAPTAIN, 9) || near(BOAT, 9)) {
          if (walker.mount) hud.offer('Get off', 'off');
          if (!walker.mount || input.acted()) getDown();
        } else hud.offer('');
      } else if (stage === 'walk') {
        const here = near(BOAT, 3.4);
        hud.offer(here ? 'Climb in' : '', 'boat');
        if (here && input.acted()) {
          stage = 'over';
          tale.sound?.cue('thud', { at: crews });
          hud.offer('');
          tale.next();
        }
      }
    },
    leave() {
      if (rough) rough.visible = true;
      for (const o of images) o.removeFromParent();
      if (fog) [sky.uFogDensity.value, sky.uFogHeight.value] = fog;
      walker.mount = null;
    }
  };

  /** Off on the left, as one does; the donkey stays where it is */
  function getDown() {
    stage = 'walk';
    if (walker.mount) walker.getDown();
    walker.own = null;
    hud.offer('');
    tale.sound?.cue('call', { at: crews, strength: 0.7 });
    hud.goal('Climb into the small boat');
    hud.mark(target.set(BOAT.x, 1.7, BOAT.z), 'The small boat');
    hud.say('Leave the donkey here. A boy from the huts will ride it home when the sand is dry again.');
    tale.lead(); // (he walks over to the boat, unless somebody steers)
  }
}
