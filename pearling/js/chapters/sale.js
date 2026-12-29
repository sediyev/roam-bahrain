import * as THREE from 'three/webgpu';
import { heightAt } from '../land.js';
import { lane } from '../lane.js';
import { createPeople } from '../people.js';
import { clearOut, createRoom, lightPeople } from '../room.js';
import { periodMaterial } from '../engine/surfaces.js';
import { SHARES, reckon, rupees } from '../reckoning.js';
import { createYard } from '../yard.js';

// The last chapter: the captain sells the season's pearls in a merchant's shop while the diver waits in the lane, then the book is
// opened once more, and he goes home. Buyer and seller agreed on the price by touching fingers under a cloth, as pearl dealers of the
// Gulf did.

const LINES = [
  [0.6, 'You wait at the door. A diver is not asked in when the pearls are sold.', 5],
  [6.2, 'The merchant shakes them through his brass sieves, one inside the other. Each has smaller holes than the last, and that is how pearls get their size and their price.', 8],
  [15, 'Now they put their right hands under a cloth. One finger, two fingers, a whole hand: every touch is a number, and nobody in the lane can tell what is bid.', 8.5],
  [24.5, 'The hands stop moving. It is done.', 3.5]
];
const DONE = 28, LENS = { focus: 3, blur: 0 };
const ARM = 0.14; // how far the arms are spread in the posture the bones start from (engine/pedestrians.js)
const ease = (t) => t * t * (3 - 2 * t), lerp = (a, b, t) => a + (b - a) * t;

export async function create(tale) {
  const { walker, camera, hud, input, record } = tale, town = await tale.town(), souq = await tale.souq(), group = new THREE.Group(), material = periodMaterial();
  const { w, u, y, floor } = souq.sale, h = y + floor, at = (across, out, up = 0) => { const p = w.at(u + across, out); return new THREE.Vector3(p.x, h + up, p.z); };
  // The two who sat here in the morning make room for the sale
  const hidden = souq.crowd.people.filter((p) => Math.hypot(p.x - at(0, 0).x, p.z - at(0, 0).z) < 1.9 && !p.route);
  const seller = at(0.56, -0.4), buyer = at(-0.34, -1.0), hands = at(0.15, -0.66, 0.37), facing = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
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
  const room = createRoom(souq.sale, tale.sky), { cover } = room;
  lightPeople(crowd, { sun: tale.sky.sunLight, hemi: tale.sky.hemiLight, lamp: room.lamp });
  group.add(room.group);
  const inside = room.group.getObjectByName('Room');
  let looks = 0;
  // What stands in this shop on other days, and its bare shelves
  const wide = souq.sale.opening.w / 2 - 0.02, inShop = (x, y0, z, low, high, back) => { const [a, o] = room.local(x, z); return Math.abs(a) < wide && o < 0.12 && o > back && y0 > h + low && y0 < h + high; };
  const cleared = [];
  souq.group.traverse((o) => { if (o.name === 'Goods') cleared.push(clearOut(o, (x, y0, z) => inShop(x, y0, z, -0.05, 2.0, -2.4))); });
  town.group.traverse((o) => { if (o.name === 'LaneDetail') cleared.push(clearOut(o, (x, y0, z) => { const [a, out] = room.local(x, z); return Math.abs(a) < wide + 0.05 && out < -1.9 && out > -2.45 && y0 > h + 0.6 && y0 < h + 1.45; })); });

  // The two right hands under the cloth: a forearm each, a palm, and fingers that ask and answer
  const [captain, merchant] = crowd.people, palms = [new THREE.Vector3(), new THREE.Vector3()], bone = new THREE.Quaternion(), along = new THREE.Vector3(), rods = [], under = new THREE.Vector3();
  for (let i = 0; i < 11; i++) rods.push([0, 0, 0, 0.012, 0, 0, 0]);
  const feel = (time, still) => {
    [captain, merchant].forEach(({ rig }, i) => {
      const palm = rig.handAt(1, palms[i]);
      bone.fromArray(rig.pose, 48); // (the right forearm)
      along.set(-Math.sin(ARM), -Math.cos(ARM), 0).applyQuaternion(bone);
      const arm = rods[i], far = rods[2 + i];
      arm.splice(0, 7, palm.x - along.x * 0.04, palm.y - along.y * 0.04, palm.z - along.z * 0.04, 0.062, palm.x - along.x * 0.17, palm.y - along.y * 0.17, palm.z - along.z * 0.17);
      far.splice(0, 7, palm.x - along.x * 0.05, palm.y + 0.02, palm.z - along.z * 0.05, 0.07, palm.x + along.x * 0.06, palm.y + along.y * 0.06 + 0.012, palm.z + along.z * 0.05);
      // Three fingers in turn: they stretch, press and are drawn back
      for (let k = 0; k < 3; k++) {
        const own = still ? 0 : 1, beat = Math.max(0, Math.sin(time * (1.7 + 0.35 * k) + k * 2.1 + i * 2.6)) * Math.max(0, Math.sin(time * 0.55 + i * 3.1)) * own, side = (k - 1) * 0.024, long = 0.09 + 0.03 * beat, lift = 0.02 + 0.05 * beat;
        rods[4 + i * 3 + k].splice(0, 7, palm.x + along.z * side, palm.y + 0.01, palm.z - along.x * side, 0.031, palm.x + along.z * side * 1.5 + along.x * long, palm.y + along.y * long * 0.4 + lift, palm.z - along.x * side * 1.5 + along.z * long);
      }
    });
    const [p, q] = palms;
    rods[10].splice(0, 7, p.x, p.y + 0.008, p.z, 0.07, q.x, q.y, q.z);
    under.copy(palms[0]).add(palms[1]).multiplyScalar(0.5);
  };
  /** The cloth is thrown over their hands */
  const spread = (time) => {
    feel(time, false);
    cover.spread(under.clone().setY(under.y + 0.13), Math.atan2(palms[1].z - palms[0].z, palms[1].x - palms[0].x) + 0.35);
  };
  const { mesh: cloth } = cover;
  cover.spread(hands, 0);
  cover.show();

  await tale.step('Lighting the lamp at home');
  const yard = createYard(tale.sky), ground = await tale.ground();
  yard.ahead(true); // (drawn with the first pictures, behind the page, so that nothing needs building when he comes home)
  group.add(yard.group);

  const colliders = [...town.colliders, ...souq.colliders], from = lane.at(50, 0.2), door = at(0.12, 1.3), gate = lane.at(63.6, -1.7);
  const eye0 = new THREE.Vector3(), look0 = new THREE.Vector3(), eye1 = at(0.2, 1.75, 1.02), look1 = at(0.02, -0.75, 0.42), aim = new THREE.Vector3(), eye = new THREE.Vector3();
  let warm = 4, step = 'come', t = 0, line = 0, back = 0, still = 0, nearer = 0, night = 0, homeNow = false;

  const shop = at(0.1, -0.6, 1);
  let rubs = 0;
  /** The evening: few voices in the souq, the sea at the end of the lane, and cloth where fingers bargain below it */
  const listen = (dt) => {
    const { sound } = tale;
    if (!sound) return;
    if (homeNow) { sound.set('souq', 0); sound.set('gulls', 0); sound.set('sea', 0.1); sound.set('fire', 0.3, { at: yard.hearth }); return; }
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
    walker.first = false;
    back = 1;
    t = 0;
    hud.goal('Go home');
    hud.mark(new THREE.Vector3(gate.x, heightAt(gate.x, gate.z) + 2.1, gate.z), 'Your door');
  };
  // At home. From behind him until he sits down, then from where a guest would sit
  const others = [town.group, souq.group, crowd.group, room.group, ground.group, tale.sea.mesh], eye2 = new THREE.Vector3(), look2 = new THREE.Vector3();
  let sits = 0, said = 0, dusk = 0;
  const inYard = (on) => {
    for (const o of others) o.visible = !on;
    homeNow = yard.group.visible = on;
  };
  const arrive = () => {
    inYard(true);
    walker.enter({ colliders: yard.colliders, heightAt: yard.heightAt, may: (x) => x < yard.wall - 0.2, start: { x: yard.door.x, z: yard.door.z, facing: -Math.PI / 2 - 0.1 } });
    yard.he.hidden = true;
    step = 'yard';
    t = 0;
    hud.goal('Sit down with them');
    hud.mark(new THREE.Vector3(yard.seat.x, 0.9, yard.seat.z), 'Your place');
    hud.dim(0, 1.1);
    hud.say('The lamp is lit. They have waited with the meal.', 4.5);
  };
  const TELLS = [
    [1.2, 'Rice and fish, and tonight there is enough. The little one is asleep.', 5],
    // (what she did with the bread in July: chapters/women.js)
    [6.8, record.home?.annas ? 'She sold bread in the lane all summer. The rice lasted until today.' : record.home ? 'The rice was gone two weeks ago. The neighbours shared theirs.' : 'She has counted the weeks with stones.', 4.6],
    [19.6, 'It holds no pearl. It is only beautiful, and she does not let go of it again.', 5.5],
    [25.8, 'Nobody asks about the book tonight.', 3.6]
  ];
  const atHome = (dt) => {
    if (step === 'yard') {
      const close = Math.hypot(walker.x - yard.seat.x, walker.z - yard.seat.z) < 1.5;
      hud.offer(close && t > 1.5 ? 'Sit down' : '', 'home');
      if (close && t > 1.5 && input.acted()) { step = 'sitting'; t = 0; hud.offer(''); hud.goal(''); hud.mark(null); hud.dim(1, 0.5); }
    } else if (step === 'sitting' && t > 0.6) {
      yard.he.hidden = false;
      step = 'meal';
      t = 0;
      said = 0;
      hud.dim(0, 0.7);
    } else if (step === 'meal') {
      if (said < TELLS.length && t > TELLS[said][0]) { hud.say(TELLS[said][1], TELLS[said][2]); said++; }
      // Until he opens his bundle the evening stands still
      if (!sits && t > 11.4) {
        t = 11.4;
        hud.offer('Open the bundle', 'bundle');
        if (input.acted()) { sits = 1; hud.offer(''); yard.give(); hud.say('Among his things is a shell he has kept since June. It is for her.', 5.6); tale.sound?.cue('cloth'); t = 13.6; }
      }
      if (t > 29) { step = 'over'; hud.dim(1, 1.4); t = 0; }
    } else if (step === 'over' && t > 1.5 && !dusk) { dusk = 1; hud.dim(0, 0.8); finish(); }
  };
  const finish = async () => {
    await hud.page({
      over: 'Muharraq, 1912', title: record.free ? 'You are free of the book' : `You owe ${rupees(record.after)}`,
      text: [record.free ? 'The doctor who knew the divers best wrote that in seven years in Bahrain he had never met one who had escaped from the account book. Next May you may choose your captain, or stay ashore.'
        : record.after > record.owed ? 'It is more than before the season. Whoever owes may not leave his captain, and so next May you will go out again, and they will stand on the beach.' : 'It is less than before the season, and still too much. Whoever owes may not leave his captain, and so next May you will go out again.',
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
      for (const set of cleared) set(true);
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
      if (warm > 0 && --warm === 0) { cloth.visible = false; yard.ahead(false); }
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
        if (t > 14.6 && !cloth.visible) { cloth.visible = true; spread(elapsed); }
        walker.first = t > 1.6; // (his own back is not in the way)
        if (t > 3) hud.offer(t < 14.6 ? 'Go on' : '');
        if (input.acted() && t < 14.6) { t = 14.6; line = 2; }
        if (t > DONE) account();
      } else if (step === 'returns' && t > 1) {
        const close = Math.hypot(walker.x - gate.x, walker.z - gate.z) < 2.4;
        hud.offer(close ? 'Go in' : '', 'home');
        if (close && input.acted()) { step = 'enters'; t = 0; hud.offer(''); hud.goal(''); hud.mark(null); walker.auto = null; hud.dim(1, 0.7); }
      } else if (step === 'enters' && t > 0.8) arrive();
      // It grows dark while he walks home
      night += ((step === 'returns' || step === 'enters' ? 0.45 : homeNow ? 1 : 0) - night) * (homeNow ? 1 : 1 - Math.exp(-dt / 5));
      if (night > 0.001) tale.light?.('dusk', 'night', night);
      if (homeNow) {
        atHome(dt);
        const seated = step === 'meal' || step === 'over';
        yard.update(dt, elapsed, camera, seated ? null : walker);
        if (seated) {
          const near = ease(Math.min(1, (step === 'over' ? 26 : t) / 26)), p = yard.place(0, 0), tall = camera.aspect < 1;
          camera.position.copy(eye2.set(p.x + lerp(0.75, 0.42, near), lerp(1.4, 1.16, near), p.z + lerp(tall ? 4.4 : 3.9, tall ? 3.75 : 3.3, near)));
          camera.lookAt(look2.set(p.x + lerp(-0.02, 0.06, near), tall ? 0.7 : 0.4, p.z - 0.2));
          camera.fov = tall ? 56 : 46;
          camera.updateProjectionMatrix();
          LENS.focus = tall ? 3.9 : 3.5; // (the round about the tray; the yard behind them is soft)
          LENS.blur = 0.4;
        } else LENS.blur = 0; // (on foot everything is sharp: the room's lens was left as it was)
        tale.lens(LENS);
        return;
      }
      if (LENS.blur) { LENS.blur = 0; tale.lens(LENS); }
      souq.update(dt, elapsed, camera, walker);
      crowd.update(dt, elapsed, camera, null);
      room.update(elapsed);
      // From further up the lane nobody can see into it (it is drawn with the first pictures all the same, so that nothing needs building later)
      inside.visible = looks++ < 12 || Math.hypot(camera.position.x - door.x, camera.position.z - door.z) < 14;
      if (cloth.visible && step !== 'come' && still < 3) {
        const done = step !== 'watch' || t > 24.5;
        if (done) still += dt; // (it comes to rest, and then there is nothing more to work out)
        feel(elapsed, done);
        cover.step(dt, rods);
        cover.show();
      }
      // From the lane into the shop's light, and back
      const k = step === 'watch' ? ease(Math.min(1, t / 1.6)) : step === 'account' ? 1 : back ? 1 - ease(Math.min(1, t / 1.4)) : 0;
      souq.crowd.sight = k > 0.98 && camera.aspect < 1.2 ? 6 : 1e9; // (nothing of the beach is seen from in the room)
      if (k > 0) {
        eye0.copy(camera.position);
        camera.getWorldDirection(look0).multiplyScalar(2).add(eye0);
        const drift = 0.05 * Math.sin(elapsed * 0.21);
        if (step === 'watch') nearer = 0.12 * ease(Math.min(1, Math.max(0, (t - 13.6) / 11))); // (slowly closer to the cloth)
        camera.position.copy(eye.copy(eye1).lerp(look1, nearer).lerp(eye0, 1 - k));
        camera.lookAt(aim.copy(look1).lerp(look0, 1 - k).add(eye.set(drift, drift * 0.4, 0)));
        LENS.focus = camera.position.distanceTo(look1);
        LENS.blur = 0.5 * k;
        tale.lens(LENS);
      }
    },
    leave() {
      for (const p of hidden) p.hidden = false;
      for (const set of cleared) set(false);
      souq.crowd.sight = 1e9;
      inYard(false);
      yard.dispose();
      camera.fov = camera.aspect < 1 ? 74 : 62;
      camera.updateProjectionMatrix();
      room.material.dispose();
      walker.first = false;
    }
  };
}
