import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, lerp, meshOf, outlineCollider, boxRing, roundCollider } from './engine/shapes.js';
import { mulberry32 } from './engine/random.js';
import { periodMaterial } from './engine/surfaces.js';
import { Fires } from './fire.js';
import { createPeople } from './people.js';
import * as goods from './props.js';
import { PHONE } from './stage.js';

// The yard of the diver's house at night, where the season ends: a hut of palm fronds with a fence round it, as the divers had them, a
// wall and a door towards the lane, a mat, a lantern and a tray of rice with fish. It stands at a place of its own where nothing else
// is, and is shown instead of the town. How it looked in there is imagined, and so is everybody one meets in it.
//
// Metres, y up: the door is on the right (+x), the hut at the back (-z), and one looks from the front. No light here throws shadows:
// how much of the lantern reaches what stands still is worked out once and painted into it, for computers and phones alike.

const TAU = Math.PI * 2, AWAY = { x: 40, z: 900 };
const LANTERN = [-0.78, 0.47, 0.98], TRAY = [0, 0, 0], EMBERS = [-2.75, 0.16, -1.15];
const SEATS = { he: [0.98, 0.16, -1.5], wife: [-0.98, -0.16, 1.2], daughter: [0.52, -0.72, 0.2], old: [-0.32, -0.98, 0.35] };
const DOOR = { x: 3.35, z: 0.9 }, CHILD = { x: 0.16, z: 1.42, turn: 0.1 };
// What keeps the lantern's light from the ground and the walls: balls [x, y, z, radius]
const BODIES = Object.entries(SEATS).flatMap(([who, [x, z]]) => {
  const k = who === 'daughter' ? 0.66 : 1;
  return [[x, 0.16 * k, z, 0.27 * k], [x, 0.42 * k, z, 0.21 * k], [x, 0.74 * k, z, 0.13 * k]];
}).concat([[0.0, 0.02, 0.0, 0.24], [CHILD.x, 0.1, CHILD.z, 0.2]]);

/** How much of the lantern (0 .. 1) arrives at [x, y, z] */
function lit(x, y, z) {
  const f = [LANTERN[0] - x, LANTERN[1] - y, LANTERN[2] - z], far = Math.hypot(...f) || 1e-3, w = f.map((v) => v / far);
  let light = 1;
  for (const [bx, by, bz, r] of BODIES) {
    const b = [bx - x, by - y, bz - z], t = b[0] * w[0] + b[1] * w[1] + b[2] * w[2];
    if (t < r * 0.4 || t > far - 0.05) continue;
    const miss = Math.sqrt(Math.max(0, b[0] ** 2 + b[1] ** 2 + b[2] ** 2 - t * t)), soft = 0.03 + 0.12 * t;
    light *= Math.min(1, Math.max(0.05, (miss - r * 0.85) / soft + 0.5));
  }
  return light * (1 - 0.88 * Math.max(0, 1 - Math.hypot(f[0], f[2]) / 0.46)); // (under its own foot, and beside what it stands on)
}

/** A child asleep on its side under a cotton sheet, and what of it shows. size: against a grown person; big: how much larger the head is than a grown one's at that size */
function sleeper(m, at, turn, size = 0.7, cotton = 0x8d8478, seed = 7, big = 1) {
  const c = Math.cos(turn), s = Math.sin(turn), P = (x, y, z) => [at.x + (x * c + z * s) * size, 0.035 + (y - 0.035) * size, at.z + (z * c - x * s) * size], sheet = look(cotton, KIND.cloth, { extra: 0.25 }), rand = mulberry32(seed), p = [rand() * 6, rand() * 6];
  const along = [[-0.47, 0.03], [-0.4, 0.055], [-0.28, 0.07], [-0.12, 0.1], [0.05, 0.135], [0.2, 0.15], [0.33, 0.155], [0.42, 0.12]], n = 14; // how high it lies along it, feet to shoulder
  m.skin(along.map(([x, h], i) => Array.from({ length: n + 1 }, (_, j) => {
    const v = j / n * 2 - 1, wide = lerp(0.17, 0.235, i / 7), knees = 0.07 * Math.exp(-((x + 0.08) ** 2) / 0.02) * (v > 0 ? 1 : 0.4);
    const body = Math.max(0, 1 - Math.abs(v * 1.18 - 0.1) ** 2.3), y = 0.035 + (h + knees * 0.6) * body + 0.006 * Math.sin(x * 34 + v * 9 + p[0]) * body + 0.005 * Math.sin(v * 15 + x * 11 + p[1]);
    return P(x + 0.012 * Math.sin(v * 7), 0.035 + (y - 0.035) * (1 + (big - 1) * 0.8), (v * wide * 1.25 + knees * (v > 0.2 ? 1 : 0)));
  })), sheet, { both: true });
  const ball = (x, y, z, r, tint, squash = [1, 1, 1]) => {
    x = 0.45 + (x - 0.45) * big; y = 0.035 + (y - 0.035) * big; z *= big; r *= big;
    const rows = Array.from({ length: 9 }, (_, i) => { const a = i / 8 * Math.PI; return Array.from({ length: 13 }, (_, j) => { const b = j / 12 * TAU; return P(x + Math.sin(a) * Math.cos(b) * r * squash[0], y + Math.cos(a) * r * squash[1], z + Math.sin(a) * Math.sin(b) * r * squash[2]); }); });
    m.skin(rows, tint, { closed: true });
  };
  const skin = look(0xa9805f, KIND.plain, { extra: 0.2 }), hair = look(0x17110e, KIND.plain, { extra: 0.35 });
  // A pillow, the head on it with the face turned to the others, so that one sees the hair, an ear and the nape of the neck; one hand lies above the sheet
  ball(0.6, 0.04, 0, 0.17, look(0x8b4a35, KIND.cloth, { extra: 0.5 }), [0.75, 0.32, 1.2]);
  ball(0.49, 0.118, 0.004, 0.05, skin, [1.5, 0.95, 0.95]);
  ball(0.585, 0.135, -0.02, 0.08, skin, [1.16, 0.94, 1]);
  ball(0.607, 0.142, 0.012, 0.086, hair, [1.14, 0.98, 1]);
  ball(0.64, 0.128, 0.03, 0.062, hair, [1, 1.05, 1.05]);
  ball(0.57, 0.216, -0.012, 0.02, skin, [1.05, 0.55, 0.75]);
  ball(0.42, 0.215, 0.05, 0.027, skin, [1.35, 0.5, 0.8]);
}

/** The still parts, and the light painted on them */
function build(material) {
  const m = new Masonry({ x: 0, z: 0 }), at = (x, z, turn = 0) => ({ x, y: 0, z, turn });
  m.casting = false;
  m.foot = 0;
  const grid = (n, k, f, s, uv) => m.skin(Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k))), s, { at: (i, j) => uv(i / n, j / k) });
  // Trodden earth, a little sand on it
  const earth = look(0xa38a66, KIND.earth, { extra: 0.3 }), rough = mulberry32(5), waves = Array.from({ length: 5 }, () => [rough() * 5 - 2.5, rough() * 5 - 2.5, rough() * 6]);
  const low = (x, z) => waves.reduce((sum, [a, b, c]) => sum + 0.006 * Math.sin(x * a + z * b + c), 0);
  grid(64, 72, (i, j) => { const x = lerp(-4.6, 4.2, j), z = lerp(5.1, -4.2, i); return [x, low(x, z) - 0.012, z]; }, earth, (i, j) => [j * 8.8, i * 9.3]);
  // The wall to the lane, coral stone under lime that has come off in places, the door in it, and a low bench along it
  const wall = (x, z0, z1, y0, y1, s) => grid(Math.max(2, Math.round((y1 - y0) / 0.12)), Math.max(2, Math.round(Math.abs(z1 - z0) / 0.12)), (i, j) => [x, lerp(y0, y1, i), lerp(z0, z1, j)], s, (i, j) => [lerp(z0, z1, j) + 9, lerp(y0, y1, i)]);
  const lime = look(0xc9b38f, KIND.plaster, { extra: 0.62 }), wood = look(0x5b4127, KIND.wood, { extra: 0.75 }), half = 0.52, high = 1.86, X = DOOR.x + 0.25;
  wall(X, -4.2, DOOR.z - half, 0, 2.5, lime);
  wall(X, DOOR.z + half, 5.0, 0, 2.5, lime);
  wall(X, DOOR.z - half, DOOR.z + half, high, 2.5, lime);
  for (const e of [-1, 1]) grid(12, 2, (i, j) => [X + 0.2 * (e > 0 ? j : 1 - j), high * i, DOOR.z + e * half], lime, (i, j) => [j * 0.2, i * high]);
  wall(X + 0.17, DOOR.z - half, DOOR.z + half, 0, high, wood);
  for (const y of [0.25, 0.95, 1.6]) wall(X + 0.13, DOOR.z - half + 0.02, DOOR.z + half - 0.02, y, y + 0.09, wood);
  // The fence round the rest, and the hut with its dark door
  goods.fence(m, { x: X, y: 0, z: -3.9 }, { x: 1.4, y: 0, z: -4.0 }, { h: 1.95, seed: 41 });
  goods.fence(m, { x: -4.3, y: 0, z: -3.6 }, { x: -4.4, y: 0, z: 4.9 }, { h: 1.9, seed: 43 });
  goods.fence(m, { x: -4.4, y: 0, z: 4.9 }, { x: X, y: 0, z: 4.85 }, { h: 1.85, seed: 47 }); // (behind the one who looks)
  goods.hut(m, { x: -1.35, y: 0, z: -3.25, turn: 0.05 }, { w: 4.6, d: 2.6, seed: 39 });
  // Where they sit, and what stands about
  goods.mat(m, at(0, -0.12, 0.08), { w: 2.9, d: 2.3, seed: 63 });
  goods.mat(m, at(CHILD.x - 0.02, CHILD.z + 0.02, CHILD.turn), { w: 1.3, d: 0.72, seed: 66 });
  sleeper(m, { x: CHILD.x - 0.05, z: CHILD.z }, CHILD.turn);
  goods.meal(m, { x: TRAY[0], y: 0.03, z: TRAY[2] }, { seed: 4 });
  const crate = look(0x2e2115, KIND.wood, { extra: 0.6 }); // (dark, or its top would burn out so near the light)
  m.box(LANTERN[0], LANTERN[2], 0.4, 0.15, 0.12, 0, 0.3, crate, { bottom: true });
  goods.lantern(m, { x: LANTERN[0], y: 0.72, z: LANTERN[2] }, { seed: 5 });
  goods.jar(m, at(2.95, -1.0), { h: 0.78, stand: true, seed: 33 });
  goods.jar(m, at(2.75, -1.75), { h: 0.55, seed: 35 });
  goods.firewood(m, at(-3.35, -1.95, 0.5), { seed: 8 });
  goods.basket(m, at(2.7, 2.35), { r: 0.3, h: 0.24, seed: 9 });
  goods.nets(m, at(-3.55, 1.7, 0.3), { seed: 25 });
  goods.sack(m, at(2.95, -2.55), { fill: 'rice', open: false, seed: 12 });
  // Three stones, a black pot on them, what is left of the fire below
  const stone = look(0x8b8070, KIND.plain), pot = look(0x2b2624, KIND.metal, { extra: 0.9 }), coal = look(0xff7020, KIND.flame, { extra: 0.12 }), ash = look(0x6f675e, KIND.plain);
  for (let i = 0; i < 3; i++) { const a = i / 3 * TAU + 0.4; m.lathe(EMBERS[0] + Math.cos(a) * 0.19, EMBERS[2] + Math.sin(a) * 0.19, [[0.075, 0], [0.085, 0.07], [0.05, 0.14], [0.004, 0.15]], 7, stone); }
  m.lathe(EMBERS[0], EMBERS[2], [[0.02, 0.15], [0.13, 0.16], [0.18, 0.25], [0.165, 0.34], [0.12, 0.38], [0.13, 0.4]], 18, pot);
  m.lathe(EMBERS[0], EMBERS[2], [[0.13, 0.4], [0.1, 0.43], [0.02, 0.445], [0.02, 0.47], [0.004, 0.475]], 18, pot);
  m.lathe(EMBERS[0], EMBERS[2], [[0.22, 0.0], [0.15, 0.025], [0.004, 0.035]], 12, ash);
  for (let i = 0; i < 7; i++) { const a = i * 2.4, r = 0.02 + 0.013 * i; m.box(EMBERS[0] + Math.cos(a) * r, EMBERS[2] + Math.sin(a) * r, a, 0.022, 0.014, 0.028, 0.05, coal); }
  // The town beyond: roofs against the stars
  const roofs = look(0x9c8a6d, KIND.plaster, { extra: 0.7 });
  for (const [x, z, w, d, h] of [[7.2, -3, 3, 4.6, 5.4], [6.4, 5.5, 2.4, 3, 3.9], [-1.5, -11, 4.6, 3, 4.6], [4.4, -12.5, 2.2, 2.2, 6.6], [-9.5, -6, 3, 5, 4.2]]) m.box(x, z, 0.08, w, d, 0, h, roofs);

  const flame = KIND.flame;
  for (let i = 0; i < m.position.length / 3; i++) {
    if (m.kind[i * 4] === flame) continue;
    const [x, y, z] = [m.position[i * 3], m.position[i * 3 + 1], m.position[i * 3 + 2]], near = Math.hypot(x, z) < 6;
    const own = lerp(0.16, 1, near ? lit(x, y, z) : 1); // (the little that is left comes from everywhere)
    for (let c = 0; c < 3; c++) m.tint[i * 4 + c] = Math.round(m.tint[i * 4 + c] * own);
  }
  return Object.assign(meshOf(m, material, 'Yard'), { castShadow: false, receiveShadow: false });
}

/** Stars, as many as one sees over a town without lights */
function stars(band = 0) {
  const rand = mulberry32(1330), p = [], c = [], index = [], v = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const many = PHONE ? 420 : 700, pole = new THREE.Vector3(0.42, 0.55, 0.72).normalize();
  for (let i = 0; i < many + band; i++) {
    const t = rand() * TAU, h = 0.06 + 0.94 * rand(), r = Math.sqrt(1 - h * h), dust = i >= many, bright = dust ? 0.08 + 0.42 * rand() ** 3 : 0.12 + 1.5 * rand() ** 5, size = dust ? 0.45 + rand() * 0.3 : 0.6 + 0.75 * bright, warm = rand();
    v.set(Math.cos(t) * r, h, Math.sin(t) * r);
    // (band: so many faint ones more in the Milky Way, which engine/sky.js draws round the same pole: in clouds, with a dark rift along the middle)
    if (dust) {
      const wide = (rand() + rand() + rand() - 1.5) * 0.24, along = Math.atan2(v.dot(b.set(pole.z, 0, -pole.x).normalize()), v.y);
      if (Math.abs(wide - 0.03 * Math.sin(along * 5)) < 0.022 + 0.02 * Math.sin(along * 3 + 1) || rand() > 0.62 + 0.38 * Math.sin(along * 7 + wide * 20)) continue;
      v.addScaledVector(pole, wide - v.dot(pole)).normalize();
      if (v.y < 0.06) continue;
    }
    v.multiplyScalar(900);
    a.crossVectors(up, v).normalize().multiplyScalar(size);
    b.crossVectors(v, a).normalize().multiplyScalar(size);
    const n = p.length / 3;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { p.push(v.x + a.x * x + b.x * y, v.y + a.y * x + b.y * y, v.z + a.z * x + b.z * y); c.push(bright * (0.8 + 0.3 * warm), bright * 0.92, bright * (1.15 - 0.4 * warm)); }
    index.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicNodeMaterial({ vertexColors: true, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
  return Object.assign(mesh, { name: 'Stars', frustumCulled: false, renderOrder: -1 });
}

/** Cross-legged round the tray; hands: [left, right], each [out, up, ahead] */
const sits = (hands, chest = 0.16, head = 0.16) => ({ lap: true, pelvis: [0.115, -0.08], tilt: -0.02, chest, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45], hands, elbow: [0.85, -0.6, -0.4], head });
const REST = [[0.21, 0.235, 0.23], [0.2, 0.235, 0.24]];

/** group: put it into the scene; everything in it is in the yard's metres, `at` gives a place in the world's */
export function createYard(sky) {
  const frame = new THREE.Group(), material = periodMaterial({ own: true }), ground = () => 0;
  frame.name = 'Home';
  frame.position.set(AWAY.x, 0, AWAY.z);
  frame.updateMatrixWorld(true);
  const place = (x, z) => ({ x: AWAY.x + x, z: AWAY.z + z }), house = build(material), night = stars();
  frame.add(house, night);
  const role = (outfit, seed, [x, z, facing], more) => ({ outfit, seed, ...place(x, z), facing, pose: 'custom', way: sits(REST.map((h) => [...h])), ...more });
  const cast = [
    role('player', 1912, SEATS.he), role('wife', 1912, SEATS.wife), role('girl', 1359, SEATS.daughter, { size: 0.66 }), role('shorewoman', 1292, SEATS.old)
  ];
  const crowd = createPeople(cast, { heightAt: ground, material: periodMaterial() }), [he, wife, daughter, old] = crowd.people, group = new THREE.Group();
  he.other = daughter;
  wife.other = he;
  daughter.other = he;
  old.other = he;
  const fires = new Fires({ fires: 2, lamps: 2, sparks: 6, smoke: 10 }), at3 = ([x, y, z]) => new THREE.Vector3(AWAY.x + x, y, AWAY.z + z);
  const lamp = fires.add({ at: at3(LANTERN), high: 0.02, tongues: 0, smokes: 0, strong: 1, lamp: 5.6 }), embers = fires.add({ at: at3(EMBERS), high: 0.07, wide: 0.1, tongues: 5, smokes: 0.5, strong: 0.5, lamp: 1.1 });
  fires.lamps[0].fire = lamp;
  fires.lamps[1].fire = embers;
  fires.wind.set(0.08, 0, 0.03);
  fires.shine([material, ...new Set(crowd.group.children.map((o) => o.material))].filter((m) => m?.isMeshStandardNodeMaterial), sky.sunLight, sky.hemiLight);
  // What he has kept for her: the two halves of a big shell, tied together
  const m = new Masonry({ x: 0, z: 0 });
  goods.keepsake(m, { x: 0, y: 0, z: 0 }, { seed: 3 });
  const shell = meshOf(m, material, 'Shell');
  shell.visible = false;
  group.add(frame, crowd.group, fires.group, shell);
  const ring = (x, z, turn, w, d, h = 2.5) => { const p = place(x, z); return outlineCollider(boxRing(p.x, p.z, turn, w, d), -1, h); };
  const colliders = [ring(DOOR.x + 2.6, 0, 0, 0.2, 5), ring(-4.5, 0, 0, 0.2, 5), ring(0, -2.1, 0, 5, 0.2), ring(0, 4.5, 0, 5, 0.2), roundCollider(place(-0.1, 0).x, place(0, 0).z, 1.25, -1, 1)];
  const hand = new THREE.Vector3(), other = new THREE.Vector3();
  let gives = 0, t = 0;
  return {
    group, crowd, colliders, heightAt: ground, place, door: place(DOOR.x - 0.75, DOOR.z), seat: place(1.45, 0.55), wall: place(DOOR.x, 0).x,
    he, hearth: embers.at,
    /** Draws it all once although nobody is there yet */
    ahead(on) { group.visible = on; house.frustumCulled = !on; shell.visible = on; shell.frustumCulled = !on; },
    /** He gives her the shell */
    give() { gives = 1e-6; },
    update(dt, elapsed, camera, walker) {
      t += dt;
      night.position.set(camera.position.x - AWAY.x, 0, camera.position.z - AWAY.z);
      if (gives) gives += dt;
      // Out of the bundle, over to her, and into her two hands
      const k = (a, b) => { const v = Math.min(1, Math.max(0, (gives - a) / (b - a))); return v * v * (3 - 2 * v); }, reach = k(0.2, 1.6) * (1 - k(3.1, 4.3)), takes = k(1.1, 2.3), eats = gives ? 0 : 0.5 + 0.5 * Math.sin(t * 0.9);
      const right = he.way.hands[1], from = [0.2, 0.235, 0.24], to = [0.42, 0.44, 0.42];
      for (let i = 0; i < 3; i++) right[i] = lerp(from[i], to[i], reach);
      he.way.chest = 0.16 + 0.14 * reach;
      daughter.way.hands[0].splice(0, 3, lerp(0.21, 0.045, takes), lerp(0.235, 0.52 + 0.1 * k(4, 5), takes), lerp(0.23, 0.36, takes));
      daughter.way.hands[1].splice(0, 3, lerp(0.2, 0.045, takes), lerp(0.235, 0.52 + 0.1 * k(4, 5), takes), lerp(0.24, 0.37, takes));
      // (the old woman eats a little, with her right hand)
      old.way.hands[1].splice(0, 3, lerp(0.14, 0.05, eats), lerp(0.24, 0.55, eats * eats), lerp(0.42, 0.24, eats));
      crowd.update(dt, elapsed, camera, walker);
      shell.visible = gives > 0.05;
      if (shell.visible) {
        he.rig.handAt(1, hand);
        const a = daughter.rig.handAt(0, other).clone(), b = daughter.rig.handAt(1, other);
        a.add(b).multiplyScalar(0.5).y += 0.03;
        shell.position.copy(hand).setY(hand.y + 0.02).lerp(a, k(2.3, 3.2));
        shell.rotation.set(0.35, 1.1 + 0.5 * Math.sin(t * 0.8) * k(4, 5), 0.2);
      }
      fires.update(dt, t);
    },
    dispose() { fires.dark(); material.dispose(); }
  };
}

export { sits, sleeper, stars };
