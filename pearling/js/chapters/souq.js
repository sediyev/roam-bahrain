import * as THREE from 'three/webgpu';
import { heightAt, inland } from '../land.js';
import { lane, WIDTH } from '../lane.js';
import { RICE, rupees } from '../reckoning.js';
import { createAnimals, createMount } from '../mounts.js';

// The first chapter: through the souq on a donkey, to the captain's mat on the beach where one signs on, and off along the shore

const START = { x: 41.5, z: -10.2, facing: -1.33 }; // looking down the lane to the sea
const SOUTH = 92; // z at which one leaves the town behind

const near = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const shoreX = (z) => { let a = -60, b = 60; for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (inland(m, z) > 0) b = m; else a = m; } return b; };
const beach = (z, up) => [shoreX(z) + up, z];

export async function create(tale) {
  const { walker, camera, hud, input, record } = tale, town = await tale.town(), souq = await tale.souq(), group = new THREE.Group();
  const stand = lane.at(54.6, -(WIDTH / 2 - 0.72)), way = lane.direction(54.6), donkey = createMount('donkey', { heightAt, trot: 3.8, run: 6 });
  donkey.stand(stand.x, stand.z, Math.atan2(-way[0], -way[1]) + 0.06);
  await tale.step('Loading the other donkeys');
  const south = (from, to, up) => { const n = Math.ceil(Math.abs(to - from) / 9); return Array.from({ length: n + 1 }, (_, i) => beach(from + (to - from) * i / n, up)); };
  const across = lane.at(72.5, -(WIDTH / 2 - 0.75)), others = createAnimals([
    { kind: 'pack', load: 'skins', seed: 3, x: across.x, z: across.z, facing: 1.9 },
    { kind: 'pack', load: 'panniers', seed: 5, path: south(26, 88, 12), speed: 1.25 },
    { kind: 'pack', load: 'skins', seed: 8, path: south(84, 30, 9.5), speed: 1.2 },
    { kind: 'horse', seed: 2, x: beach(-19.5, 14)[0], z: -19.5, facing: -1.2 },
    { kind: 'donkey', seed: 6, x: beach(-16.8, 15.5)[0], z: -16.8, facing: -0.9 }
  ], { heightAt });
  await tale.step('Laying out the captain’s mat');
  group.add(donkey.group, others.group);
  const colliders = [...town.colliders, ...souq.colliders, ...others.colliders], desk = { x: souq.desk.x, z: souq.desk.z };
  const heard = [27, 45, 62].map((s) => { const p = lane.at(s); return new THREE.Vector3(p.x, heightAt(p.x, p.z) + 1.5, p.z); }); // (the souq is heard from its middle parts)
  /** Voices from the nearest stalls and from around the captain's mat; louder where more people are */
  const listen = () => {
    const at = heard.reduce((a, b) => (near(walker, a) < near(walker, b) ? a : b)), inLane = near(walker, at), onBeach = near(walker, desk);
    if (onBeach < inLane) tale.sound?.set('souq', 0.5 / (1 + (onBeach / 16) ** 2), { at: matVoice }); else tale.sound?.set('souq', 0.75 / (1 + (inLane / 26) ** 2), { at });
  };
  const over = (p, up) => new THREE.Vector3(p.x, heightAt(p.x, p.z) + up, p.z), end = { x: beach(SOUTH, 10)[0], z: SOUTH };
  const matVoice = over(desk, 1);
  let step = 'start', signed = false, told = 0, since = 0;

  const toCaptain = () => {
    hud.goal(walker.mount ? 'Ride to the captain' : 'Walk to the captain');
    hud.mark(over(desk, 1.9), 'Your captain');
  };
  const sign = async () => {
    step = 'signs';
    tale.sound?.cue('page', { at: matVoice });
    hud.mark(null);
    hud.offer('');
    const advance = await hud.page({
      over: 'On the captain’s mat', title: 'The account book',
      text: ['The clerk reads out what stands beside your name. You cannot check it. Hardly any diver can read.'],
      rows: [['Owed from the years before', rupees(record.owed)], ['Rice for your family while you are away', rupees(RICE.written)]],
      small: `In the market the same rice costs ${rupees(RICE.price)}. An American doctor who lived in Bahrain then wrote that rice for the divers was regularly written down at half as much again as its price.`,
      choices: [['Borrow Rs 60 for the family', 60], ['Borrow Rs 120', 120], ['Borrow nothing more', 0]]
    });
    record.advance = advance;
    tale.sound?.cue('thumb');
    if (advance) tale.sound?.cue('coin', { at: matVoice });
    record.signed = true;
    signed = true;
    step = 'south';
    hud.goal(walker.mount ? 'Ride south along the shore' : 'Walk south along the shore');
    hud.mark(over(end, 1.6), 'To the crossing');
    hud.say(advance ? 'You press your thumb on the page. Now you may not dive for any other captain until it is paid.' : record.owed ? 'You press your thumb on the page. Even so you may not dive for any other captain until the old debt is paid.' : 'You press your thumb on the page. This year you came because you wanted to.', 7);
  };

  return {
    group, pad: 'walk', route: lane.route,
    enter() {
      tale.shade(colliders);
      const deepest = () => (walker.mount ? -0.5 : -0.65);
      walker.enter({ colliders, heightAt, may: (x, z) => heightAt(x, z) > deepest() && z > -110 && z < 106, start: START });
      walker.own = donkey;
    },
    begin() {
      hud.goal('Get on the donkey');
      hud.mark(over(stand, 1.75), 'Your donkey');
    },
    update(dt, elapsed) {
      walker.update(dt);
      if (!walker.mount) donkey.update(dt);
      others.update(dt, elapsed, camera, walker);
      souq.update(dt, elapsed, camera, walker);
      since += dt;
      listen();
      walker.open = walker.x < 2; // (no gallop among the people in the lane)
      if (step === 'start' && begun(hud)) {
        const close = near(walker, stand) < 2.6;
        hud.offer(close && !walker.mount ? 'Get on' : '', 'ride');
        if (walker.mount || (close && input.acted())) {
          step = 'ride';
          if (!walker.mount) walker.getOn();
          tale.sound?.cue('snort', { at: over(stand, 1.2) });
          hud.offer('');
          hud.say('A good white donkey from Hasa. They carry a man faster than most horses do in these lanes.', 6);
          toCaptain();
          since = 0;
        } else if (near(walker, desk) < 14) { step = 'ride'; hud.offer(''); toCaptain(); } // (on foot, then)
      } else if (step === 'ride') {
        if (told === 0 && since > 9 && walker.x < 30) { told = 1; hud.say('Pearl merchants, rope for the boats, dates and rice. The souq opened before sunrise today, for the men who sail.', 6); }
        if (told < 2 && walker.x < 2) { told = 2; hud.say('Some three hundred pearling boats belong to Muharraq alone.', 5); }
        const close = near(walker, desk) < (walker.mount ? 4.6 : 3.4);
        hud.offer(close ? 'Sign on' : '', 'sign');
        if (close && input.acted()) sign();
      } else if (step === 'south' && walker.z > SOUTH - 6 && signed) {
        step = 'gone';
        hud.mark(null);
        tale.next();
      }
    },
    leave() {
      walker.mount = null;
      donkey.dispose();
      others.dispose();
    }
  };
}

const begun = (hud) => hud.target !== null;
