import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, meshOf, outlineCollider, boxRing, roundCollider } from './engine/shapes.js';
import { periodMaterial } from './engine/surfaces.js';
import { createFleet } from './boats.js';
import { createPeople } from './people.js';
import { heightAt, inland } from './land.js';
import { WIDTH, lane } from './lane.js';
import { COVERS, createBeams } from './covers.js';
import { deepen } from './houses.js';
import * as goods from './props.js';

// What fills the lane and the shore on the morning the boats go out: goods, mats overhead, people and the fleet. All of it is
// imagined from what travellers and officials wrote about the bazaar and the pearling season of those years.

/** A place in the lane: s metres along it, `side` -1 north, 1 south, `off` metres from that wall, facing the middle */
function spot(s, side, off = 0.5, more = 0) {
  const p = lane.at(s, side * (WIDTH / 2 - off)), [dx, dz] = lane.direction(s);
  return { x: p.x, z: p.z, y: heightAt(p.x, p.z), turn: Math.atan2(dz * side, -dx * side) + more };
}
const facing = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);
const shoreX = (z) => {
  let a = -60, b = 60;
  for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (inland(m, z) > 0) b = m; else a = m; }
  return b;
};
const onBeach = (z, up, turn = 0) => {
  const x = shoreX(z) + up;
  return { x, z, y: heightAt(x, z), turn };
};

// What the open shops sell, in the order of lane.js: north side, then the coffee house, then the shops of the Siyadi family
const TRADES = ['dates', 'cloth', 'rope', 'jars', 'coffee', 'coffee', 'coffee', 'pearls', 'gear', 'baskets', 'cloth', 'pearls', 'rice', 'mats'];

function stock(m, shop, trade, seed, cast) {
  const { w, u, y, floor } = shop, wide = shop.opening.w, turn = Math.atan2(w.nx, w.nz), h = y + floor;
  const at = (across, out, up = 0) => {
    const p = w.at(u + across * wide / 2, out);
    return { x: p.x, z: p.z, y: h + up, turn };
  };
  const ledge = (across, out = 0.3) => ({ ...at(across, out), y: h - 0.02 });
  const keeper = (outfit, across, out, pose = 'crossLegged') => cast.push({ outfit, seed: seed * 7 + 3, pose, ...ledge(across, out), facing: turn });
  const first = m.position.length / 3;
  if (trade === 'dates') {
    goods.basket(m, ledge(-0.75), { r: 0.27, h: 0.22, fill: 'dates', seed });
    goods.basket(m, ledge(0.8), { r: 0.24, h: 0.2, fill: 'dates', seed: seed + 1 });
    goods.basket(m, at(-0.5, -0.7), { r: 0.32, h: 0.3, fill: 'dates', seed: seed + 2 });
    goods.basket(m, at(0.55, -0.8), { r: 0.3, h: 0.26, fill: 'limes', seed: seed + 3 });
    for (const [a, o] of [[-0.6, -1.7], [0, -1.8], [0.6, -1.6]]) goods.sack(m, at(a, o), { fill: 'dates', open: false, seed: seed + o * 10 });
    keeper('townsman', 0.05, -0.35);
  } else if (trade === 'rice') {
    for (const [a, o, fill] of [[-0.65, -0.6, 'rice'], [0.05, -0.75, 'rice'], [0.68, -0.6, 'onions']]) goods.sack(m, at(a, o), { fill, open: true, seed: seed + a * 9 });
    for (const [a, o] of [[-0.6, -1.7], [0.1, -1.8], [0.7, -1.7]]) goods.sack(m, at(a, o), { fill: 'rice', open: false, seed: seed + a * 5 });
    goods.basket(m, ledge(0.8), { r: 0.23, h: 0.16, fill: 'limes', seed });
    keeper('indianTrader', -0.35, 0.2);
  } else if (trade === 'cloth') {
    goods.bales(m, at(-0.55, -1.2), { seed });
    goods.bales(m, at(0.6, -1.5), { seed: seed + 1 });
    goods.hanging(m, [at(-0.95, -0.25).x, h + 1.95, at(-0.95, -0.25).z], [at(0.1, -0.25).x, h + 1.95, at(0.1, -0.25).z], { drop: 0.9, kind: 'cloth', seed });
    goods.mat(m, at(0.2, -0.5), { w: 1.4, d: 0.8, seed });
    keeper('indianTrader', 0.55, 0.05);
  } else if (trade === 'pearls') {
    goods.mat(m, at(0, -0.6), { w: 1.9, d: 1.1, seed });
    goods.merchantTray(m, at(-0.3, -0.25), { seed });
    keeper('merchant', 0.42, -0.45);
    cast.push({ outfit: 'captain', seed: seed + 90, pose: 'bench', ...ledge(-0.55, 0.42), y: h - 0.02, facing: turn + 0.7 });
  } else if (trade === 'rope' || trade === 'gear') {
    goods.gear(m, at(-0.4, -0.7), { seed });
    goods.gear(m, ledge(0.65, 0.3), { seed: seed + 1 });
    goods.hanging(m, [at(-0.9, -0.2).x, h + 1.95, at(-0.9, -0.2).z], [at(0.9, -0.2).x, h + 1.9, at(0.9, -0.2).z], { drop: 0.7, kind: 'rope', seed });
    keeper('boatman', 0.1, -0.5, 'squat');
  } else if (trade === 'jars') {
    for (const [a, o, tall] of [[-0.7, -0.6, 0.62], [-0.2, -0.9, 0.75], [0.35, -0.6, 0.55], [0.75, -1.1, 0.8]]) goods.jar(m, at(a, o), { h: tall, seed: seed + a * 11 });
    goods.jar(m, ledge(-0.8), { h: 0.4, seed: seed + 5 });
    keeper('elder', 0.4, 0.1);
  } else if (trade === 'baskets' || trade === 'mats') {
    for (const [a, o, r] of [[-0.7, -0.5, 0.3], [-0.1, -0.8, 0.36], [0.6, -0.6, 0.27]]) goods.basket(m, at(a, o), { r, h: r * 0.8, seed: seed + a * 13 });
    goods.basket(m, ledge(-0.6), { r: 0.25, h: 0.16, seed: seed + 8 });
    goods.basket(m, { ...ledge(-0.6), y: h + 0.13 }, { r: 0.23, h: 0.15, seed: seed + 9 });
    keeper('townsman', 0.4, 0.0);
  } else {
    goods.coffee(m, at(0.1, -0.9), { seed });
    goods.mat(m, at(0, -0.5), { w: 2.2, d: 1.3, seed });
    keeper('townsman', -0.6, -0.5);
  }
  goods.lantern(m, { ...at(0.75, -0.1), y: h + 1.95 }, { seed });
  goods.shelves(m, { ...at(0, -2.2), y: h }, { w: wide, trade, seed });
  goods.front(m, { ...at(0, 0), y: h }, { w: wide, high: shop.opening.spring - h, trade, seed });
  deepen(m, first, w, w.at(0), { least: 0.32 });
}

function createSouq(shops) {
  const material = periodMaterial(), m = new Masonry({ x: 30, z: -8 }), shore = new Masonry({ x: -10, z: 5 }), cast = [], colliders = [], group = new THREE.Group();
  group.name = 'Souq';
  shops.filter((shop) => shop.open !== false).forEach((shop, i) => stock(m, shop, TRADES[i % TRADES.length], 100 + i * 17, cast));

  // Palm mats from wall to wall, with gaps where the sun falls through
  COVERS.forEach(([s0, s1], i) => {
    const reach = WIDTH / 2 + 0.05, corner = (s, side, up) => { const p = lane.at(s, side * reach); return [p.x, heightAt(p.x, p.z) + up, p.z]; };
    goods.matCover(m, [corner(s0, -1, 3.45), corner(s1, -1, 3.5 + (i % 2) * 0.12), corner(s1, 1, 3.4), corner(s0, 1, 3.52)], { seed: 40 + i, sag: 0.22, age: 0.45 + i * 0.13, shadow: false });
  });
  // An awning before the coffee house, over its benches
  const cafe = shops.filter((q) => q.kind === 'sea');
  if (cafe.length) {
    const { w, y } = cafe[0], e = (u, out, up) => { const p = w.at(u, out); return [p.x, (out > 1 ? heightAt(p.x, p.z) : y) + up, p.z]; };
    const posts = [0.4, w.l / 2, w.l - 0.4].map((u) => { const p = w.at(u, 3.5); return [p.x, p.z, heightAt(p.x, p.z)]; });
    goods.matCover(shore, [e(0.2, 0.05, 2.95), e(w.l - 0.2, 0.05, 2.95), e(w.l - 0.2, 3.6, 2.75), e(0.2, 3.6, 2.75)], { seed: 71, sag: 0.18, age: 0.6, poles: posts });
    posts.forEach(([x, z, g]) => colliders.push(roundCollider(x, z, 0.09, g - 0.5, g + 3)));
    const turn = Math.atan2(w.nx, w.nz);
    [[2.4, 2.4], [6.4, 2.5]].forEach(([u, out], i) => {
      const p = w.at(u, out), seat = { x: p.x, z: p.z, y: heightAt(p.x, p.z), turn };
      goods.settle(shore, seat, { w: 2.3, seed: 60 + i });
      colliders.push(outlineCollider(boxRing(p.x, p.z, -turn, 1.15, 0.3), seat.y - 0.5, seat.y + 1));
      for (const across of i ? [-0.55, 0.5] : [0.1]) {
        const q = w.at(u + across, out + 0.02);
        cast.push({ outfit: ['elder', 'captain', 'townsman'][i + (across > 0 ? 1 : 0)], seed: 300 + i * 9 + across * 10, pose: 'bench', x: q.x, z: q.z, y: seat.y + 0.45, facing: turn });
      }
    });
    const c = w.at(4.5, 2.7);
    goods.coffee(shore, { x: c.x, z: c.z, y: heightAt(c.x, c.z), turn }, { seed: 66 });
    colliders.push(roundCollider(c.x, c.z, 0.5, 0, 3));
    const q = w.at(4.5, 3.4);
    cast.push({ outfit: 'boatman', seed: 311, pose: 'squat', x: q.x, z: q.z, facing: facing(q, c) });
  }

  // Along the walls
  const put = (make, at, options, r = 0) => {
    make(m, at, options);
    if (r) colliders.push(roundCollider(at.x, at.z, r, at.y - 0.5, at.y + 1.1));
  };
  put(goods.jar, spot(66.5, -1, 0.35), { h: 0.72, stand: true, seed: 5 }, 0.32);
  put(goods.firewood, spot(84, 1, 0.5), { seed: 6 }, 0.55);
  put(goods.barrow, spot(76, 1, 0.55), { seed: 7 }, 0.5);
  put(goods.basket, spot(70, 1, 0.4), { r: 0.32, h: 0.34, fill: 'charcoal', seed: 8 }, 0.3);
  put(goods.jar, spot(98, -1, 0.35), { h: 0.6, stand: true, seed: 9 }, 0.32);

  // The shore: poles from Africa, nets drying, shell heaps, what the boats still have to take aboard
  const land = (make, at, options, r = 0) => {
    make(shore, at, options);
    if (r) colliders.push(roundCollider(at.x, at.z, r, at.y - 0.5, at.y + 1));
  };
  land(goods.poles, onBeach(-24, 13, 1.4), { n: 18, length: 3.6, seed: 20 }, 0.9);
  land(goods.shells, onBeach(-33, 6), { r: 2.1, h: 0.6, seed: 21 }, 1.5);
  land(goods.shells, onBeach(19, 5), { r: 1.5, h: 0.42, seed: 22 }, 1.0);
  land(goods.nets, onBeach(12, 11, 0.6), { seed: 23 }, 0.8);
  land(goods.anchor, onBeach(3.5, 6, 0.4), { seed: 24 }, 0.4);
  land(goods.gear, onBeach(-1, 8, 1.2), { seed: 25 });
  land(goods.gear, onBeach(-14, 7, -0.5), { seed: 26 });
  for (const [z, up, fill] of [[-8, 9, 'dates'], [-9.1, 9.4, null], [-8.6, 10.2, 'rice']]) land(goods.sack, onBeach(z, up), { fill, open: false, seed: 27 + z * 3 }, 0.35);
  for (const [z, up, h] of [[-5.6, 7.2, 0.7], [-4.9, 7.9, 0.62], [-5.9, 8.1, 0.66]]) land(goods.jar, onBeach(z, up), { h, seed: 31 + up * 3 }, 0.3);
  land(goods.basket, onBeach(-2.4, 9.4), { r: 0.36, h: 0.3, fill: 'fish', seed: 37 }, 0.35);
  land(goods.hut, onBeach(34, 16, -1.2), { w: 4.4, d: 3.2, seed: 38 }, 2.2);
  land(goods.hut, onBeach(-46, 17, -1.7), { w: 5, d: 3.2, seed: 39 }, 2.4);

  // Men and boats
  const beach = (z, up) => { const p = onBeach(z, up); return { x: p.x, z: p.z }; };
  const people = (outfit, seed, pose, place, face, more = {}) => cast.push({ outfit, seed, pose, x: place.x, z: place.z, facing: face, ...more });
  // The captain's mat: the clerk reads out what each man owes before he signs on for the season
  const desk = onBeach(-13.5, 12.5, -1.4);
  land(goods.mat, desk, { w: 2.6, d: 1.8, seed: 41 });
  land(goods.merchantTray, { ...desk, x: desk.x - 0.1 }, { seed: 42 });
  people('captain', 401, 'crossLegged', { x: desk.x + 0.75, z: desk.z - 0.2 }, -1.5);
  people('townsman', 402, 'crossLegged', { x: desk.x + 0.35, z: desk.z + 0.75 }, -2.0);
  people('diver', 403, 'squat', { x: desk.x - 1.3, z: desk.z + 0.1 }, 1.5);
  people('boatman', 404, 'stand', { x: desk.x - 2.0, z: desk.z - 0.8 }, 1.3);
  people('diver', 405, 'stand', { x: desk.x - 2.3, z: desk.z + 0.7 }, 1.7);
  const talkers = (a, b, one, two, seed) => {
    people(one, seed, 'talk', a, facing(a, b));
    people(two, seed + 1, 'talk', b, facing(b, a));
  };
  talkers(beach(8, 7), beach(9.1, 7.6), 'boatman', 'diver', 410);
  talkers(lane.at(74.5, -1.1), lane.at(75.6, -0.5), 'merchant', 'townsman', 420);
  talkers(lane.at(43.5, -1.0), lane.at(44.6, -1.3), 'townsman', 'elder', 430);
  people('boatman', 440, 'squat', beach(4.6, 6.6), 2.2);
  people('diver', 441, 'squat', beach(-0.2, 7), -1.2);
  people('townsman', 442, 'stand', lane.at(52, 1.05), facing(lane.at(52, 1.05), lane.at(52, 3)));
  people('indianTrader', 443, 'stand', lane.at(36.5, 1.1), 2.6);
  const path = (from, to, side) => {
    const n = Math.max(2, Math.ceil(Math.abs(to - from) / 6));
    return Array.from({ length: n + 1 }, (_, i) => lane.at(from + (to - from) * i / n, side)).map((p) => [p.x, p.z]);
  };
  const walk = (outfit, seed, line, speed, more = {}) => people(outfit, seed, 'walk', { x: line[0][0], z: line[0][1] }, 0, { path: line, speed, ...more });
  const jetty = beach(-7, 3), quay = [jetty.x, jetty.z];
  walk('porter', 501, [quay, ...path(8, 30, -0.7)], 1.15, { load: 'bundle' });
  walk('porter', 502, [...path(33, 8, 0.3), [quay[0] + 2, quay[1] + 1]], 1.05, { load: 'jar' });
  walk('diver', 503, path(16, 92, 0.9), 1.2, { load: 'basket' });
  walk('townsman', 504, path(94, 14, -0.9), 1.05);
  walk('woman', 505, path(72, 104, 0.6), 0.95);
  walk('boatman', 506, [beach(26, 6), beach(14, 5), beach(0, 4), beach(-16, 5), beach(-28, 8)].map((p) => [p.x, p.z]), 1.1);
  walk('merchant', 507, path(60, 26, 0.1), 0.85);

  // Loading: water, dates and rice go down to the boat at the water's edge, and those who stay behind look on
  const line = (z0, up0, z1, up1) => [beach(z0, up0), beach((z0 + z1) / 2, (up0 + up1) / 2), beach(z1, up1)].map((p) => [p.x, p.z]);
  walk('porter', 510, line(-9.5, 8, -5.4, 1.2), 1.0, { load: 'bundle' });
  walk('boatman', 511, line(-6.4, 8.4, -4.6, 0.6), 0.95, { load: 'jar' });
  walk('porter', 512, line(16, 11, 21, 2.5), 1.0, { load: 'basket' });
  people('boatman', 513, 'stand', beach(-0.6, -0.6), 2.6);
  people('diver', 514, 'stand', beach(-5.6, -1.4), 0.4);
  people('captain', 515, 'stand', beach(-1.5, 4.6), -1.9);
  people('boatman', 516, 'squat', beach(26.5, 5.2), -0.6);
  people('diver', 517, 'stand', beach(21.4, 5.4), 0.5);
  talkers(beach(-38, 8), beach(-37, 8.7), 'boatman', 'diver', 520);
  people('porter', 522, 'stand', beach(-44.5, 7.6), -2.4);
  people('woman', 523, 'stand', beach(14.5, 16.5), -1.6);
  people('woman', 524, 'stand', beach(15.6, 16.9), -1.4);
  people('elder', 525, 'stand', beach(-2, 15), -1.6);

  const fleet = createFleet(boats(), { heightAt, material }), crowd = createPeople(cast, { heightAt, material });
  for (const [name, part] of [['Goods', m], ['Shore', shore]]) group.add(meshOf(part, material, name));
  group.add(fleet.group, crowd.group, createBeams());
  return {
    group, colliders: [...colliders, ...fleet.colliders], crowd, desk,
    sale: shops.filter((shop) => shop.open !== false)[7], // the first of the pearl merchants
    update(dt, elapsed, camera, walker) {
      fleet.update(dt, elapsed, camera, walker);
      crowd.update(dt, elapsed, camera, walker);
    }
  };
}

/** The fleet off the town: 282 pearl boats belonged to Muharraq in about 1905 (Lorimer); two dozen of them lie here */
function boats() {
  const list = [
    { type: 'mashuwah', x: shoreX(-4) + 1.6, z: -3, turn: 2.9, state: 'beached', sail: 'none', seed: 1 },
    { type: 'mashuwah', x: shoreX(-21) - 9, z: -21, turn: 0.3, state: 'anchored', sail: 'none', seed: 2 },
    { type: 'jalbut', x: shoreX(24) + 3.4, z: 24, turn: 2.6, state: 'beached', sail: 'furled', seed: 3 },
    { type: 'batil', x: shoreX(-42) + 4.2, z: -42, turn: 0.25, state: 'beached', sail: 'furled', seed: 4 },
    { type: 'sambuk', x: -56, z: -10, turn: -1.9, state: 'anchored', sail: 'furled', seed: 5 },
    { type: 'jalbut', x: -47, z: 16, turn: -2.2, state: 'anchored', sail: 'furled', seed: 6 },
    { type: 'batil', x: -72, z: -34, turn: -1.7, state: 'anchored', sail: 'furled', seed: 7 },
    { type: 'sambuk', x: -84, z: 34, turn: -2.1, state: 'anchored', sail: 'furled', seed: 8 }
  ];
  const types = ['sambuk', 'jalbut', 'batil', 'sambuk', 'jalbut'];
  for (let i = 0; i < 18; i++) {
    const x = -105 - (i * 37 % 190), z = -230 + (i * 83 % 520);
    list.push({ type: types[i % 5], x, z, turn: -1.9 + ((i * 7) % 5 - 2) * 0.12, state: 'anchored', sail: 'furled', seed: 20 + i });
  }
  // Two already under sail for the banks
  list.push({ type: 'sambuk', x: -330, z: -150, turn: -2.3, state: 'anchored', sail: 'set', seed: 50 }, { type: 'batil', x: -430, z: 60, turn: -2.4, state: 'anchored', sail: 'set', seed: 51 });
  return list;
}

export { createSouq };
