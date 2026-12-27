import * as THREE from 'three/webgpu';
import { heightAt, inland } from '../land.js';
import { lane } from '../lane.js';
import { createPeople } from '../people.js';
import { periodMaterial } from '../engine/surfaces.js';
import { KIND, Masonry, look, meshOf } from '../engine/shapes.js';
import { SHARES, reckon, rupees } from '../reckoning.js';

// The last chapter: the captain sells the season's pearls in a merchant's shop while the diver waits in the lane, then the book is
// opened once more. Buyer and seller agreed on the price by touching fingers under a cloth, as pearl dealers of the Gulf did.

const LINES = [
  [0.6, 'You wait at the door. A diver is not asked in when the pearls are sold.', 5],
  [6.2, 'The merchant shakes them through his brass sieves, one inside the other. Each has smaller holes than the last, and that is how pearls get their size and their price.', 8],
  [15, 'Now they put their right hands under a cloth. One finger, two fingers, a whole hand: every touch is a number, and nobody in the lane can tell what is bid.', 8.5],
  [24.5, 'The hands stop moving. It is done.', 3.5]
];
const DONE = 28;
const ease = (t) => t * t * (3 - 2 * t);

export async function create(tale) {
  const { walker, camera, hud, input, record } = tale, town = await tale.town(), souq = await tale.souq(), group = new THREE.Group(), material = periodMaterial();
  const { w, u, y, floor } = souq.sale, h = y + floor, at = (across, out, up = 0) => { const p = w.at(u + across, out); return new THREE.Vector3(p.x, h + up, p.z); };
  // The two who sat here in the morning make room for the sale
  const hidden = souq.crowd.people.filter((p) => Math.hypot(p.x - at(0, 0).x, p.z - at(0, 0).z) < 1.9 && !p.route);
  const seller = at(0.56, -0.4), buyer = at(-0.42, -1.02), hands = at(0.06, -0.68, 0.36), facing = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
  // Cross-legged, the right hand stretched out to where the other's is
  const reach = (from, turn) => {
    const dx = hands.x - from.x, dz = hands.z - from.z, ahead = dx * Math.sin(turn) + dz * Math.cos(turn), left = dx * Math.cos(turn) - dz * Math.sin(turn);
    return { lap: true, pelvis: [0.115, -0.08], tilt: 0, chest: 0.26, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45], hands: [[0.2, 0.23, 0.22], [-left, 0.34, ahead]], elbow: [0.8, -0.6, -0.4], head: 0.2 };
  };
  const cast = [[seller, 'captain', 401], [buyer, 'merchant', 907]].map(([p, outfit, seed], i) => {
    const turn = facing(p, hands);
    return { outfit, seed, pose: 'custom', way: reach(p, turn), x: p.x, z: p.z, y: h, facing: turn, i };
  });
  const more = (outfit, seed, pose, p, turn) => cast.push({ outfit, seed, pose, x: p.x, z: p.z, facing: turn });
  const pair = (s, side, a, b, seed) => { const p = lane.at(s, side), q = lane.at(s + 0.95, side + 0.35); more(a, seed, 'talk', p, facing(p, q)); more(b, seed + 1, 'talk', q, facing(q, p)); };
  // Men who have been paid, or hope to be
  pair(30.5, -0.9, 'diver', 'boatman', 930);
  pair(26, 0.75, 'diver', 'townsman', 936);
  for (const [s, side, outfit] of [[43.6, 1.0, 'diver'], [44.3, 0.7, 'boatman']]) { const p = lane.at(s, side); more(outfit, 940 + Math.round(s), 'stand', p, facing(p, at(0, 0))); }
  await tale.step('Gathering the crowd');
  const crowd = createPeople(cast, { heightAt, material });
  group.add(crowd.group);

  await tale.step('Spreading the cloth');
  // The cloth over their hands
  const m = new Masonry({ x: hands.x, z: hands.z }), wide = 0.23, long = 0.19;
  m.skin(Array.from({ length: 13 }, (_, i) => Array.from({ length: 13 }, (_, j) => [hands.x + (i / 6 - 1) * wide, hands.y, hands.z + (j / 6 - 1) * long])), look(0xe0d3b8, KIND.cloth, { extra: 0.35, glow: 0.5 }), { both: true });
  const cloth = meshOf(m, material, 'Cloth'), rest = cloth.geometry.attributes.position.array.slice(), shape = cloth.geometry.attributes.position;
  cloth.geometry.deleteAttribute('normal'); // (the packed one is too coarse to be worked out anew)
  cloth.frustumCulled = false; // (drawn once with the first pictures, so that its pipeline is ready)
  group.add(cloth);
  const drape = (time) => {
    for (let k = 0; k < shape.count; k++) {
      const x = rest[k * 3] / wide, z = rest[k * 3 + 2] / long, r = Math.min(1.5, Math.hypot(x, z)), finger = 0.012 * Math.sin(time * 5.1 + x * 4) * Math.max(0, Math.sin(time * 1.3)) + 0.008 * Math.sin(time * 7.7 + z * 5) * Math.max(0, Math.sin(time * 0.9 + 1));
      shape.setY(k, hands.y + 0.05 - 0.15 * Math.pow(r, 2.2) / (0.75 + 0.35 * r) + 0.012 * Math.sin(Math.atan2(z, x) * 6 + r * 2) * r + finger * Math.max(0, 1 - r));
    }
    shape.needsUpdate = true;
    cloth.geometry.computeVertexNormals();
  };
  drape(0);

  const colliders = [...town.colliders, ...souq.colliders], from = lane.at(50, 0.2), door = at(0.12, 1.3), sea = { x: -11, z: 3 };
  const eye0 = new THREE.Vector3(), look0 = new THREE.Vector3(), eye1 = at(0.2, 1.75, 1.02), look1 = at(0.02, -0.75, 0.42), aim = new THREE.Vector3(), eye = new THREE.Vector3();
  let warm = 4, step = 'come', t = 0, line = 0, back = 0;

  const shop = at(0.1, -0.6, 1), under = at(0.02, -0.75, 0.42);
  let rubs = 0;
  /** The evening: few voices in the souq, the sea at the end of the lane, and cloth where fingers bargain below it */
  const listen = (dt) => {
    const { sound } = tale;
    if (!sound) return;
    sound.set('souq', step === 'watch' ? 0.16 : 0.34);
    if (cloth.visible && step === 'watch' && t < 24.5 && (rubs -= dt) < 0) { rubs = 0.9 + 1.3 * Math.random(); sound.cue('cloth', { at: under, strength: 0.5 }); }
  };

  const account = async () => {
    step = 'account';
    tale.sound?.cue('coin', { at: shop });
    const a = reckon(record);
    await hud.page({
      over: 'Your captain comes out and names a price', title: 'The season',
      rows: [['The pearls have brought', rupees(a.price)], ['A fifth for the owner of the boat', `− ${rupees(a.boat)}`], ['Dates, rice, fish and coffee for all', `− ${rupees(a.food)}`],
        [`Left for the crew, in ${SHARES} shares`, rupees(a.left)], ['Your three shares', rupees(a.share), 'sum']],
      text: ['Three shares for each diver and the captain, two for each man at the ropes, one for each extra hand.'],
      small: 'The rules of the division are those of the time. The sums are made up. No diver saw the sale itself, and it was said that captains often kept some of the price for themselves.',
      choices: [['Open the book', true]]
    });
    tale.sound?.cue('page', { at: shop });
    const winter = await hud.page({
      over: 'The account book', title: a.free ? 'Nothing is left to pay' : 'What you owe',
      rows: [['Owed from the years before', rupees(a.owed)], ...(a.advance ? [['Borrowed in May', rupees(a.advance)]] : []), ['Rice for your family', rupees(a.rice)], ['Your share', `− ${rupees(a.share)}`],
        [a.free ? 'The captain owes you' : 'You still owe', rupees(a.after), 'sum']],
      text: [a.free ? 'The clerk counts it twice. Then he draws a line under your name.' : 'You have dived since May, up to fifty times a day. All you earned has gone into the book, and the next season is nine months away.'],
      choices: a.free ? [['Take the money', 0]] : [[`Borrow ${rupees(a.winter)} to live on until May`, a.winter], [`Borrow ${rupees(a.lean)} and eat little`, a.lean]]
    });
    record.after = a.after + winter;
    tale.sound?.cue('thumb');
    if (winter || a.free) tale.sound?.cue('coin', { at: shop });
    record.free = a.free;
    step = 'returns';
    back = 1;
    t = 0;
    hud.goal('Walk down to the sea');
    hud.mark(new THREE.Vector3(sea.x, heightAt(sea.x, sea.z) + 1.5, sea.z), 'The boats');
  };
  const finish = async () => {
    step = 'over';
    hud.mark(null);
    hud.goal('');
    await hud.page({
      over: 'Muharraq, 1912', title: record.free ? 'You are free of the book' : `You owe ${rupees(record.after)}`,
      text: [record.free ? 'The doctor who knew the divers best wrote that in seven years in Bahrain he had never met one who had escaped from the account book. Next May you may choose your captain, or stay ashore.'
        : record.after > record.owed ? 'It is more than before the season. Whoever owes may not leave his captain, and so next May you will go out again.' : 'It is less than before the season, and still too much. Whoever owes may not leave his captain, and so next May you will go out again.',
      'In these years pearls paid for nearly everything in Bahrain. Two decades later Japan was growing them in cages, the rich of Paris and New York had stopped buying, and most of the boats stayed on the beach. In 1932 the island found oil.'],
      small: 'After Lorimer, Gazetteer of the Persian Gulf (1908 and 1915), and Paul Harrison, The Arab at Home (1924). Everybody you met is imagined.',
      choices: [['Begin another season', true]]
    });
    tale.next();
  };

  return {
    group, pad: 'walk', route: lane.route,
    enter() {
      for (const p of hidden) p.hidden = true;
      tale.shade(colliders);
      walker.enter({ colliders, heightAt, may: (x, z) => heightAt(x, z) > -0.65 && Math.abs(z) < 110, start: { x: from.x, z: from.z, facing: Math.atan2(-lane.direction(48)[0], -lane.direction(48)[1]) } });
    },
    begin() {
      hud.goal('Go to the pearl merchant’s shop');
      hud.mark(at(0, 0.1, 1.9), 'The merchant');
    },
    update(dt, elapsed) {
      walker.update(dt);
      t += dt;
      listen(dt);
      if (warm > 0 && --warm === 0) cloth.visible = false;
      if (step === 'come') {
        const close = Math.hypot(walker.x - door.x, walker.z - door.z) < 2.6;
        hud.offer(close ? 'Wait here' : '', 'wait');
        if (close && input.acted()) {
          step = 'watch';
          t = 0;
          hud.offer('');
          hud.goal('');
          hud.mark(null);
          walker.first = false;
        }
      } else if (step === 'watch') {
        if (line < LINES.length && t > LINES[line][0]) { hud.say(LINES[line][1], LINES[line][2]); line++; }
        cloth.visible = t > 14.6;
        if (t > 3) hud.offer(t < 14.6 ? 'Go on' : '');
        if (input.acted() && t < 14.6) { t = 14.6; line = 2; }
        if (t > DONE) account();
      } else if (step === 'returns' && t > 1) {
        if (Math.hypot(walker.x - sea.x, walker.z - sea.z) < 4 || inland(walker.x, walker.z) < 4) finish();
      }
      if (cloth.visible && t < 24.5 && step === 'watch') drape(elapsed);
      souq.update(dt, elapsed, camera, walker);
      crowd.update(dt, elapsed, camera, null);
      // From the lane into the shop's light, and back
      const k = step === 'watch' ? ease(Math.min(1, t / 1.6)) : step === 'account' ? 1 : back ? 1 - ease(Math.min(1, t / 1.4)) : 0;
      if (k > 0) {
        eye0.copy(camera.position);
        camera.getWorldDirection(look0).multiplyScalar(2).add(eye0);
        const drift = 0.05 * Math.sin(elapsed * 0.21);
        camera.position.copy(eye.copy(eye1).lerp(eye0, 1 - k));
        camera.lookAt(aim.copy(look1).lerp(look0, 1 - k).add(eye.set(drift, drift * 0.4, 0)));
      }
    },
    leave() {
      for (const p of hidden) p.hidden = false;
    }
  };
}
