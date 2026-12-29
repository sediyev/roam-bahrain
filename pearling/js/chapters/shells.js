import * as THREE from 'three/webgpu';
import { createVessel } from '../vessel.js';
import { shellHeap } from '../shells.js';
import { createOpening } from '../opening.js';
import { pearlIn } from '../reckoning.js';
import { KIND, Masonry, look, meshOf } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';
import { mulberry32 } from '../engine/random.js';

// The morning after the dive: the crew sits in two rows and opens the shells, the captain watches from the stern (Harrison,
// The Arab at Home). One sits on the foredeck, looking aft, with a heap of closed shells on one side and the empty ones on the other.

const HERE = { x: 4.55, z: 0 }; // where one sits, in the boat's metres
const TODAY = 12; // shells to open oneself, at most
const TILT = 0.5; // how the shell is held towards the eyes (rad)
const EYE = 0.8, AT = { x: 0.4, y: 0.56 }; // how high the eyes are over the deck, and where the hands hold the shell

// What is said over a pearl. What a pearl is worth depends on its shape, colour and lustre, not on its size alone
const FOUND = {
  seed: ['A seed pearl, hardly bigger than a grain of sand. You stick it to your big toe, as everybody does, so that it cannot roll away.', 'Another seed. They are sold by weight, in handfuls.', 'A seed pearl. It goes to the others on your toe.'],
  crooked: ['A crooked one. In India somebody will sew it on a dress.', 'Not round, but it shines.'],
  round: ['Round, and with a good skin. Everybody near you stops and looks.', 'A round one again. The captain has seen it already.'],
  great: ['Nobody speaks. It is as big as a chickpea, round, and rosy like the morning. Men dive all their lives and never see one like it.']
};
const EMPTY = ['Nothing.', 'Nothing in this one.', 'Empty, like most of them.', '', 'Nothing. The next.', '', 'Nothing again.'];

const toward = (dt, s) => 1 - Math.exp(-dt / s);

/** The rest of the crew: two rows along the rails, and the captain on his mat at the stern */
function crew() {
  const squat = { pelvis: [0.115, -0.08], tilt: 0, chest: 0.34, feet: [[-0.09, 0.075, 0.2, true], [-0.05, 0.085, 0.27, true]], knee: [1, 0.42, 0.45], elbow: [1, -0.4, -0.3], lap: true, head: 0.42 };
  const cast = [{ outfit: 'captain', seed: 811, pose: 'crossLegged', x: -4.6, z: -0.72, facing: Math.PI / 2 + 0.1 }];
  const rows = [[-1.95, 1], [-1.8, -1], [-0.75, 1], [-0.7, -1], [0.45, 1], [0.4, -1], [1.5, 1], [1.55, -1], [3.15, 1], [3.25, -1]];
  rows.forEach(([x, side], i) => {
    const hands = [[0.05, 0.26, 0.3], [0.03, 0.27, 0.31]];
    cast.push({ outfit: i % 3 === 1 ? 'boatman' : 'diver', seed: 820 + i * 7, pose: 'custom', way: { ...squat, hands, chest: 0.24 + (i * 37 % 10) / 50 }, x, z: side * (x > 3 ? 0.95 : 1.12), facing: side > 0 ? Math.PI + 0.25 : -0.2 });
  });
  return cast;
}

export async function create(tale) {
  const { sea, sky, camera, input, hud, record } = tale, group = new THREE.Group(), rand = mulberry32((performance.now() * 1000 + 11) >>> 0 || 5);
  const cast = crew(), vessel = createVessel({ sail: 'hoisted', crew: cast, anchored: true }), { frame } = vessel;
  group.add(frame);
  vessel.turn = -2.75; // so that the sun, low in the east, shines past one's left shoulder into the shells
  const deck = vessel.deckAt(HERE.x, HERE.z), low = vessel.deckAt(HERE.x - 0.75, 0);

  await tale.step('Bringing the shells');
  // Before one's knees: a mat, a basket of closed shells, a heap of opened ones
  const m = new Masonry({ x: 0, z: 0 }), still = periodMaterial({ moving: true });
  const matY = low + 0.035;
  m.skin([-0.42, -0.14, 0.14, 0.42].map((z) => Array.from({ length: 7 }, (_, i) => { const x = HERE.x - 0.98 + i * 0.13; return [x, vessel.deckAt(x, z) + 0.022 + 0.006 * Math.sin(i * 1.7 + z * 9), z]; })), look(0xb79c62, KIND.matting, { extra: 0.35, glow: 0.1 }), { both: true });
  const things = meshOf(m, still, 'Mat');
  frame.add(things);
  const total = Math.max(5, Math.min(TODAY, Math.round((record.shells || 26) / 2.2)));
  const heapAt = (n, at, wide, high, seed) => { const r = mulberry32(seed); return Array.from({ length: n }, () => { const q = Math.sqrt(r()) * wide, a = r() * 6.28, x = at[0] + Math.cos(a) * q, z = at[1] + Math.sin(a) * q; return { x, z, y: vessel.deckAt(x, z) + 0.035 + high * (1 - q / wide) * r(), turn: r() * 6.28, tip: (r() - 0.5) * 0.9, lean: (r() - 0.5) * 0.9, size: 0.85 + r() * 0.3 }; }); };
  frame.add(shellHeap(heapAt(34, [HERE.x - 0.66, 0.3], 0.13, 0.09, 3)), shellHeap(heapAt(46, [HERE.x - 0.72, -0.34], 0.17, 0.1, 5), { half: true }));
  // and small heaps before the others
  cast.slice(1).forEach(({ x, z, facing }, i) => {
    const at = [x + Math.sin(facing) * 0.52, z + Math.cos(facing) * 0.52];
    frame.add(shellHeap(heapAt(9, at, 0.13, 0.05, 20 + i), { half: i % 2 === 0, far: true }));
  });

  // One's hands with the shell and the knife, seen from above: x to the right, z towards oneself (js/opening.js)
  await tale.step('Sharpening the knives');
  const opening = createOpening(), { times } = opening, pearls = [], eye = new THREE.Vector3(), at = new THREE.Vector3(), flat = new THREE.Vector3(), elbows = [new THREE.Vector3(), new THREE.Vector3()];
  opening.group.position.set(HERE.x - AT.x, deck + AT.y, 0);
  opening.group.rotation.set(TILT, Math.PI / 2, 0, 'YXZ');
  frame.add(opening.group);
  const back = opening.group.quaternion.clone().invert();
  opening.heap.set(HERE.x - 0.62, deck + 0.1, 0.3).sub(opening.group.position).applyQuaternion(back);
  opening.empties.set(HERE.x - 0.7, deck + 0.1, -0.34).sub(opening.group.position).applyQuaternion(back);
  let stage = 'next', t = 0, done = 0, dry = 0, found = null, yaw = 0, pitch = 0, silent = 0, last = 0, seen = 0, told = false, wanted = false;
  let others = 1, gave = false, bent = 0;
  const beside = new THREE.Vector3(), neighbour = () => { const p = cast[1 + Math.floor(Math.random() * (cast.length - 1))]; return frame.localToWorld(beside.set(p.x, deck + 0.3, p.z)); };
  const tell = {}, offer = (text, picture) => hud.offer(text, picture);

  /** The next closed shell out of the heap */
  const take = () => {
    found = pearlIn(rand, dry);
    // Nobody goes home from a whole morning without one
    if (!found && done === total - 2 && !record.pearls.length) found = pearlIn(() => 0.01) || null;
    dry = found ? 0 : dry + 1;
    const gem = opening.take(40 + done, found, [rand(), rand()]);
    if (gem) pearls.push(gem);
    stage = 'comes';
    t = 0;
  };
  /** What one sees when the pearl is out */
  const tellOf = () => {
    record.pearls.push(found);
    tale.sound?.cue('pearl', { strength: found.kind === 'great' ? 1 : found.kind === 'round' ? 0.7 : 0.4 });
    const lines = FOUND[found.kind], n = (tell[found.kind] = (tell[found.kind] ?? -1) + 1);
    hud.say(lines[n % lines.length], found.kind === 'great' ? 9 : 5);
    offer(found.kind === 'great' || found.kind === 'round' ? 'Show it' : 'Take it', 'pearl');
  };

  return {
    group,
    enter() {
      record.pearls = [];
      sea.setBed({ x0: -600, z0: -600, size: 1200, n: 4, sample: () => [-14, -4000] }, { x0: -9000, z0: -9000, size: 18000, n: 4, sample: () => [-14, -4000] });
      sea.setSwell(0.12);
      vessel.update(0.001, 0, camera, sea);
      take();
    },
    begin() {
      hud.goal('Open your shells');
      hud.say('Push the knife in at the edge and turn it.');
    },
    update(dt, elapsed) {
      vessel.ride(dt, sea);
      vessel.update(dt, elapsed, camera, sea);
      // The others work too: hands that twist and pull
      cast.forEach(({ way }, i) => {
        if (!way) return;
        const w = elapsed * 1.7 + i * 2.3, pull = Math.max(0, Math.sin(w)) ** 3;
        way.hands[1][0] = 0.03 + 0.09 * pull;
        way.hands[1][1] = 0.27 + 0.03 * pull;
        way.head = 0.42 - 0.3 * Math.max(0, Math.sin(elapsed * 0.31 + i * 1.9)) ** 6;
      });
      t += dt;
      tale.sound?.set('water', 0.22);
      tale.sound?.set('creak', 0.4);
      tale.sound?.set('wind', 0.1);
      tale.sound?.set('gulls', 0.3);
      // The others work and talk, and now and then a shell falls on the heap
      tale.sound?.set('souq', 0.12);
      if ((others -= dt) < 0) { others = 0.7 + Math.random() * 2.2; tale.sound?.cue(Math.random() < 0.6 ? 'shell' : 'knife', { at: neighbour(), strength: 0.3 }); }
      const { right, down } = input.read(), act = input.acted() || input.taps.length > 0;
      if (Math.abs(right) + Math.abs(down) > 0.0005) silent = 0; else silent += dt;
      yaw = Math.min(1.5, Math.max(-1.5, yaw - right));
      pitch = Math.min(0.95, Math.max(-0.35, pitch - down));
      if (silent > 1.6 || act) { yaw -= yaw * toward(dt, 0.6); pitch -= pitch * toward(dt, 0.6); }

      if (stage === 'comes') {
        if (t > times.comes) { stage = 'closed'; t = 0; offer('Open', 'knife'); hud.count(`${total - done} to open`); }
      } else if (stage === 'closed' && act) {
        stage = 'opens';
        t = 0;
        gave = told = wanted = false;
        offer('');
      } else if (stage === 'opens') {
        // The knife first finds no way in, then the muscle gives
        if (!told && t > 0.4) { told = true; tale.sound?.cue('knife'); }
        if (!gave && t > 1.2) { gave = true; tale.sound?.cue('open'); }
        if (t > times.opens - 0.2 || (!found && t > 1.95)) {
          done++;
          stage = found ? 'frees' : 'empty';
          t = 0;
          told = false;
          if (!found) {
            const line = EMPTY[(last = (last + 1 + Math.floor(rand() * 3)) % EMPTY.length)];
            if (line) hud.say(line, 1.6);
            offer(done < total ? 'Next' : 'Done', 'shell');
          }
        }
      } else if (stage === 'frees') {
        // With the point of the knife out of its fold
        if (!told && t > 0.85) { told = true; tellOf(); } else if (told && act) wanted = true;
        if (t > times.frees) { stage = 'pearl'; t = 0; }
      } else if (stage === 'pearl' && (act || wanted)) {
        if (found.kind === 'round') hud.say('He holds it against the light, turns it once, and drops it into a small bag of red cloth.', 5);
        if (found.kind === 'great') hud.say('The captain closes his hand on it. Then he orders new clothes for you, and a present for every man on board.', 8);
        stage = 'lifts';
        t = 0;
        offer('');
      } else if ((stage === 'lifts' && t > times.lifts) || (stage === 'empty' && (act || t > 2.6))) {
        stage = 'goes';
        t = 0;
        told = false;
        offer('');
      } else if (stage === 'goes') {
        if (!told && t > 0.62) { told = true; tale.sound?.cue('shell'); }
        if (t > times.goes) {
          if (done < total) take();
          else {
            stage = 'over';
            t = 0;
            hud.count('');
            hud.goal('');
            const n = record.pearls.length, more = record.pearls.some((p) => p.kind === 'round' || p.kind === 'great');
            hud.say(n === 0 ? 'Not one pearl. The boat next to yours found forty this week.' : `${n === 1 ? 'One pearl' : `${n} pearls`} from ${total} shells${more ? ', and the captain nods to you' : ''}. Then the sun is up, and the first divers go into the water.`, 7);
            offer('Go on');
          }
        }
      } else if (stage === 'over' && (act || t > 9)) {
        stage = 'gone';
        offer('');
        tale.next();
      }

      opening.play(stage === 'gone' ? 'over' : stage, stage === 'gone' ? 9 : t, dt);
      opening.elbows(frame.localToWorld(elbows[0].set(HERE.x + 0.06, deck + 0.3, 0.32)), frame.localToWorld(elbows[1].set(HERE.x + 0.06, deck + 0.3, -0.36)));

      // Bent over the shell, closer when there is something to see
      const close = stage === 'frees' || stage === 'pearl' || stage === 'lifts' ? 1 : stage === 'opens' || stage === 'empty' ? 0.55 : stage === 'over' || stage === 'gone' ? -1 : 0;
      seen += (close - seen) * toward(dt, 0.35);
      const near = Math.max(0, seen), up = Math.max(0, -seen);
      at.set(HERE.x - AT.x, deck + AT.y, 0);
      flat.set(HERE.x - near * 0.15, deck + EYE + near * 0.03, 0);
      eye.copy(flat);
      flat.sub(at);
      const dist = flat.length(), y0 = Math.asin(-flat.y / dist) + 0.13 * (1 - near) + up * 0.3 - 0.03 * near, turn = Math.atan2(-flat.x, -flat.z) + yaw, tilt = Math.min(0.6, y0 + pitch), c = Math.cos(tilt);
      at.set(eye.x + Math.sin(turn) * c, eye.y + Math.sin(tilt), eye.z + Math.cos(turn) * c);
      camera.position.copy(eye).applyMatrix4(frame.matrixWorld);
      camera.up.set(0, 1, 0).transformDirection(frame.matrixWorld).lerp(UP, 0.5).normalize();
      camera.lookAt(at.applyMatrix4(frame.matrixWorld));
      LENS.focus = dist;
      LENS.blur = 0.3 + 0.3 * near;
      tale.lens(LENS);
      // (and quite close over a pearl: it is small)
      bent += ((stage === 'frees' || stage === 'pearl' || stage === 'lifts' ? 1 : 0) - bent) * toward(dt, 0.5);
      const upright = innerWidth < innerHeight, fov = (upright ? 66 : 56) - near * (upright ? 24 : 22) - bent * 9;
      if (Math.abs(fov - camera.fov) > 0.05) { camera.fov = fov; camera.updateProjectionMatrix(); }
    },
    leave() {
      camera.up.set(0, 1, 0);
      dispatchEvent(new Event('resize')); // (the stage sets its own angle of view again)
      for (const p of pearls) p.geometry.dispose();
      opening.dispose();
    }
  };
}

const UP = new THREE.Vector3(0, 1, 0), LENS = { focus: 1, blur: 0 }; // (the lens of computers: the deck and the men across are out of focus)
