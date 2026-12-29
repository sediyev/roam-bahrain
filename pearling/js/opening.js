import * as THREE from 'three/webgpu';
import { createHand } from './hands.js';
import { createOyster, crookedKnife, fleshOver, meat, pearlMesh } from './shells.js';

// Two hands and a knife open a pearl oyster. The left hand holds it with the hinge towards the thumb; the right one finds the seam with the
// crooked knife, works it in, cuts the muscle and pushes the lid over; with the tip it frees the pearl, and lifts it on the flat of the blade.
//
// Everything is in the metres of one's own view over the shell: x to the right, y up out of the shell, z towards oneself.

const V = (x, y, z) => new THREE.Vector3(x, y, z), UP = V(0, 1, 0), clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); }, span = (a, b, t) => ease((t - a) / (b - a));

const TURN = 1.05; // the lips of the shell look to the right, towards the knife
const SEAT = V(-0.026, 0, 0.016); // where the middle of the hinge is
const TIP = V(0.12, 0, 0.018), BED = V(0.103, 0.0012, 0.0085); // the point of the knife, and where a pearl lies on its blade (crookedKnife)
/** How long everything takes (s) */
const TIMES = { comes: 0.75, opens: 2.25, frees: 1.25, lifts: 1.35, goes: 0.95 };

/** A smooth way through [time, value, value ...], without a stop at every one of them */
function track(keys, t, out) {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
  const [p, q] = [keys[i], keys[i + 1]], before = keys[i - 1] || p, after = keys[i + 2] || q, h = q[0] - p[0], s = clamp((t - p[0]) / h), s2 = s * s, s3 = s2 * s;
  for (let k = 1; k < p.length; k++) {
    const m0 = i ? (q[k] - before[k]) / (q[0] - before[0]) * h : 0, m1 = keys[i + 2] ? (after[k] - p[k]) / (after[0] - p[0]) * h : 0;
    // (a value that stays the same between two of them stays the same)
    out[k - 1] = q[k] === p[k] ? p[k] : (2 * s3 - 3 * s2 + 1) * p[k] + (s3 - 2 * s2 + s) * m0 + (3 * s2 - 2 * s3) * q[k] + (s3 - s2) * m1;
  }
  return out;
}

/** A place in the shell's own metres (js/shells.js), in the view's */
const inView = (x, y, z) => V(x, y, z).applyAxisAngle(UP, TURN).add(SEAT);

// How far the lid is open (rad): the blade finds no way in, then a crack, the muscle gives, over it goes, and falls back a little
const LID = [[0, 0], [0.5, 0], [0.72, 0.035], [0.95, 0.06], [1.12, 0.11], [1.3, 0.3], [1.5, 0.85], [1.72, 1.5], [1.88, 1.93], [2.0, 1.84], [2.12, 1.89], [2.25, 1.88]];
const lidAt = (t) => track(LID, clamp(t, 0, TIMES.opens), [0])[0];

// The knife: [time, x, y, z of its point, yaw (0: from the right to the left), pitch (> 0: point up), roll]
const REST = [0.098, 0.012, 0.088, -0.12, -0.2, 0.25], AWAY = [0.17, -0.055, 0.135, 0.2, -0.35, 0.3];
const KNIFE = (() => {
  const seam = (deep, side = 0) => { const p = inView(side, -0.0004, 0.0612 - deep); return [p.x, p.y, p.z]; };
  // Under the lid the point follows its inside
  const under = (t, angle, along) => { const p = inView(-0.004, Math.sin(angle) * along - Math.cos(angle) * 0.0055, Math.cos(angle) * along + Math.sin(angle) * 0.0055); return [t, p.x, p.y, p.z]; };
  return [
    [0, ...REST], [0.24, ...seam(-0.02), -0.2, -0.06, 0.08], [0.38, ...seam(-0.001), -0.2, 0, 0], [0.52, ...seam(0.002, 0.002), -0.12, 0.03, 0.12], [0.66, ...seam(0.007, -0.002), -0.28, -0.02, -0.12], [0.8, ...seam(0.013, 0.002), -0.12, 0.03, 0.1],
    [0.95, ...seam(0.029, 0.003), -0.36, 0, 0], [1.1, ...seam(0.036, -0.006), 0.04, 0.02, -0.08], [...under(1.24, 0.2, 0.038), -0.1, 0.08, -0.3], [...under(1.5, 0.85, 0.044), -0.12, 0.16, -0.55], [...under(1.72, 1.5, 0.046), -0.05, 0.12, -0.5],
    [1.88, 0.045, 0.062, 0.05, -0.05, 0, -0.1], [2.25, ...AWAY]
  ];
})();

/** One's hands at work: { group, take(), play(stage, t, dt), elbows() } */
function createOpening() {
  const group = new THREE.Group(), holder = new THREE.Group(), tool = new THREE.Group(), seat = new THREE.Group(), left = createHand(1, { caps: false, upper: true }), right = createHand(-1, { caps: false, upper: true }), knife = crookedKnife(), flesh = meat();
  // The left hand under the shell
  const phi = 1.5, base = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(Math.cos(phi), 0, Math.sin(phi)), V(0, -1, 0), V(Math.sin(phi), 0, -Math.cos(phi))));
  seat.position.copy(SEAT);
  seat.rotation.y = TURN;
  left.group.position.set(-0.0989, -0.038, 0.0381);
  left.group.quaternion.copy(base).premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.022, 0.009, -0.006)));
  left.pose('shell');
  seat.add(left.group);
  holder.add(seat);
  // The knife in the right one
  right.group.position.set(-0.008, 0.0314, -0.0816);
  right.group.rotation.set(0.005, 0.351, -0.007);
  right.pose('knife');
  tool.add(knife, right.group);
  group.add(holder, tool);
  // In the first pictures, behind the page of the chapter, all of it is drawn once wherever it lies: the flesh, the knife and a pearl
  const spare = pearlMesh({ kind: 'seed', size: 1.5, tone: 'white' }, 1), all = (on) => group.traverse((o) => { if (o.isMesh && !(o.userData.always ??= !o.frustumCulled)) o.frustumCulled = !on; });
  let early = 6;
  group.add(spare);

  const q = new THREE.Quaternion(), r = new THREE.Quaternion(), p = V(0, 0, 0), w = V(0, 0, 0), tip = V(0, 0, 0), from = V(0, 0, 0), speed = V(0, 0, 0), k = [0, 0, 0, 0, 0, 0], X = V(1, 0, 0), Z = V(0, 0, 1);
  const heap = V(-0.3, -0.42, 0.02), empties = V(0.34, -0.42, 0.05); // where the closed shells and the empty ones lie
  let oyster = null, gem = null, held = true, spot = null, age = 0, grip = 0, stageWas = '', out = false, since = 9;
  // Where one movement ends and the next begins nothing jumps or stops: what is left between the two, and its speed, dies away in LINGER s
  const LINGER = 0.34, was = new Float64Array(12), rest = new Float64Array(12), pace = new Float64Array(12), left0 = new Float64Array(12), now = new Float64Array(12);
  const settle = (first, dt) => {
    const u = clamp(since / LINGER), a = (2 * u - 3) * u * u + 1, b = ((u - 2) * u + 1) * u * LINGER;
    for (let i = 0; i < 12; i++) {
      if (first) { left0[i] = was[i] - now[i]; rest[i] = pace[i]; }
      now[i] += left0[i] * a + rest[i] * b;
      if (dt > 0) pace[i] = (now[i] - was[i]) / dt;
      was[i] = now[i];
    }
  };
  const turnTo = (yaw, pitch, roll) => q.setFromAxisAngle(UP, Math.PI - yaw).multiply(r.setFromAxisAngle(Z, pitch)).multiply(r.setFromAxisAngle(X, roll));
  const set = (x, y, z, yaw, pitch, roll) => { turnTo(yaw, pitch, roll); tool.quaternion.copy(q); tool.position.copy(tip.set(x, y, z)).sub(w.copy(TIP).applyQuaternion(q)); };
  /** Where the pearl lies: in its fold of the mantle (0) or freed, beside it (1) */
  const gemAt = (free, o = V(0, 0, 0)) => { const { x, z, radius } = spot, dx = -0.0045 * free, dz = 0.0035 * free; return o.set(x + dx, fleshOver(x + dx, z + dz) + radius * (-0.45 + 1.15 * free) + 0.0022 * Math.sin(free * Math.PI), z + dz); };

  return {
    group, left, right, knife, heap, empties, times: TIMES,
    /** The next closed shell; pearl: null or { kind, size, tone }, at: two numbers from 0 to 1 */
    take(seed, pearl = null, at = [0.5, 0.5]) {
      if (oyster) oyster.group.removeFromParent();
      oyster = createOyster({ seed });
      oyster.group.add(flesh);
      flesh.visible = false;
      seat.add(oyster.group);
      held = true;
      out = false;
      gem?.removeFromParent();
      gem = null;
      if (pearl) {
        gem = pearlMesh(pearl, seed);
        const a = -0.75 + at[0] * 0.7, far = 0.0415 + at[1] * 0.003;
        spot = { x: Math.sin(a) * far, z: Math.cos(a) * far, radius: pearl.size / 2000 };
        gem.visible = false;
        oyster.group.add(gem);
      }
      return gem;
    },
    /** One picture: stage: comes, closed, opens, empty, frees (the pearl), pearl, lifts, goes, over; t: seconds since it began */
    play(stage, t, dt) {
      if (early > 0) all(--early > 0);
      spare.visible = early > 0;
      age += dt;
      const first = stage !== stageWas && stageWas !== '';
      if (stage !== stageWas) { stageWas = stage; since = dt; if (stage === 'goes') held = true; } else since += dt;
      // Nobody's hands are quite still
      const breath = Math.sin(age * 1.7) * 0.0007, shiver = 0.00025 * (Math.sin(age * 9.1) + Math.sin(age * 13.7 + 1));
      let press = 0, open = 0, close = 'shell', lid = 0;
      p.set(0, breath + shiver, 0);
      let turn = 0.02 * Math.sin(age * 0.9), roll = 0.015 * Math.sin(age * 1.3 + 1);
      if (stage === 'comes') {
        // Out of the heap, up and round to the eyes, the fingers closing on it
        const u = ease(t / TIMES.comes), over = Math.sin(u * Math.PI);
        p.lerpVectors(heap, w.copy(p), u);
        p.y += 0.05 * over;
        roll += 0.75 * (1 - u) + 0.1 * over;
        turn += 0.5 * (1 - u);
        open = 0.35 * (1 - span(0, 0.35, t));
        track([[0, ...AWAY], [TIMES.comes, ...REST]], t, k);
      } else if (stage === 'closed') {
        track([[0, ...REST], [1, ...REST]], 0, k);
      } else if (stage === 'opens') {
        lid = lidAt(t);
        track(KNIFE, t, k);
        // It pushes, and the other hand pushes back
        press = span(0.36, 0.52, t) * (1 - span(1.0, 1.25, t));
        const shake = press * Math.sin(t * 42) * (1 - span(0.85, 1.0, t));
        p.x -= 0.0035 * press + 0.0007 * shake;
        p.y += 0.004 * span(1.15, 1.45, t) * (1 - span(1.5, 1.9, t));
        roll += 0.05 * press - 0.1 * span(1.15, 1.45, t) * (1 - span(1.55, 2.0, t));
        turn += 0.03 * press + 0.012 * shake;
      } else if (stage === 'over') {
        const u = ease(t / 0.6);
        p.lerpVectors(heap, w.set(-0.12, -0.2, 0.06), u);
        open = 0.3 * u;
        track([[0, ...AWAY], [1, ...AWAY]], 0, k);
      } else if (stage !== 'goes') {
        lid = LID.at(-1)[1];
        if (stage === 'frees' && gem) {
          // The point slides under the fold, and lifts: out rolls the pearl
          const g0 = gemAt(0).applyAxisAngle(UP, TURN).add(SEAT), a = [g0.x + 0.004, g0.y + 0.001, g0.z + 0.002];
          track([[0, ...AWAY], [0.45, a[0] + 0.018, a[1] + 0.016, a[2] + 0.004, -0.02, -0.22, 0.1], [0.68, ...a, 0.05, -0.2, 0.05], [0.9, a[0] - 0.005, a[1] + 0.0035, a[2] + 0.001, 0.12, -0.12, -0.35], [TIMES.frees, a[0] + 0.045, a[1] + 0.03, a[2] + 0.02, 0.1, -0.15, 0.1]], t, k);
        } else if (stage === 'pearl') {
          const g0 = gemAt(0).applyAxisAngle(UP, TURN).add(SEAT), u = span(0, 0.8, t);
          track([[0, g0.x + 0.049, g0.y + 0.031, g0.z + 0.022, 0.1, -0.15, 0.1], [0.8, ...REST.map((v, i) => i === 0 ? v + 0.025 : i === 1 ? v - 0.02 : v)]], u * 0.8, k);
        } else if (stage === 'lifts' && gem) {
          // Onto the flat of the blade, up to the eye, and away with it
          const g1 = gemAt(1).applyAxisAngle(UP, TURN).add(SEAT), s = spot.radius, on = turnTo(0.1, -0.1, 0.05) && BED.clone().setY(BED.y + s).sub(TIP).applyQuaternion(q), a = [g1.x - on.x, g1.y - on.y, g1.z - on.z];
          const r0 = [REST[0] + 0.025, REST[1] - 0.02, ...REST.slice(2)];
          track([[0, ...r0], [0.26, a[0] + 0.03, a[1] + 0.004, a[2] + 0.004, 0.1, -0.12, 0.05], [0.44, ...a, 0.1, -0.1, 0.05], [0.56, a[0], a[1] + 0.004, a[2], 0.1, -0.06, 0.03], [0.9, 0.012, 0.125, 0.052, 0.02, 0.0, 0.32], [1.08, 0.016, 0.128, 0.055, 0.02, 0.0, 0.3], [TIMES.lifts, 0.24, -0.02, 0.16, 0.2, 0.1, 0.1]], t, k);
          if (t > 0.42 && !out) { out = true; group.add(gem); }
        } else track([[0, ...AWAY], [1, ...AWAY]], 0, k);
      } else {
        // Tossed on the heap of empty ones: down, a flick to the right, the fingers let go
        lid = LID.at(-1)[1];
        const wind = span(0, 0.16, t), flick = span(0.14, 0.32, t), back = span(0.36, TIMES.goes, t);
        p.x += -0.018 * wind + 0.085 * flick;
        p.y += -0.014 * wind + 0.034 * flick;
        roll += 0.22 * wind - 0.95 * flick;
        p.lerp(heap, back);
        p.y += 0.04 * Math.sin(back * Math.PI);
        roll += (0.75 - roll) * back;
        turn += (0.5 - turn) * back;
        open = 0.55 * span(0.2, 0.3, t) - 0.2 * back;
        track([[0, ...AWAY], [1, ...AWAY]], 0, k);
      }
      for (let i = 0; i < 6; i++) now[i] = k[i];
      now[6] = p.x; now[7] = p.y; now[8] = p.z; now[9] = turn; now[10] = roll; now[11] = open;
      settle(first, dt);
      set(now[0], now[1], now[2], now[3], now[4], now[5]);
      holder.position.set(now[6], now[7], now[8]);
      holder.rotation.set(0, now[9], now[10]);
      open = now[11];
      // The fingers: closed on the shell, tighter when the knife pushes, or open to take the next
      grip += (press - grip) * (1 - Math.exp(-dt / 0.05));
      left.pose(close);
      if (open > 0.001) left.pose('reach', clamp(open * 1.6));
      if (grip > 0.01) left.pose(TIGHT, grip);
      if (oyster) {
        oyster.open(lid);
        flesh.visible = lid > 0.004 || early > 0;
        if (gem) {
          gem.visible = lid > 0.02 || out;
          if (out) { gem.position.copy(BED).setY(BED.y + spot.radius).applyQuaternion(tool.quaternion).add(tool.position); if (t > TIMES.lifts - 0.05 || stage === 'goes') gem.visible = false; }
          else { const free = stage === 'frees' ? span(0.72, 0.98, t) : stage === 'pearl' || stage === 'lifts' ? 1 : 0; gemAt(free, gem.position); gem.rotation.set(free * 2.2, 0, free * 1.4); }
        }
        if (stage === 'goes' && t > 0.26) {
          if (held) {
            // On its own way from here
            held = false;
            holder.updateMatrixWorld(true);
            group.updateWorldMatrix(true, false);
            group.attach(oyster.group);
            from.copy(oyster.group.position);
            speed.copy(empties).sub(from).divideScalar(0.4).setY((empties.y - from.y) / 0.4 + 4.9 * 0.4);
          }
          const s = Math.min(0.4, t - 0.26);
          oyster.group.position.copy(from).addScaledVector(speed, s).setY(from.y + speed.y * s - 4.9 * s * s);
          oyster.group.rotateZ(-dt * 7);
          oyster.group.visible = t < 0.68;
        }
      }
    },
    /** Where the elbows are, in the world */
    elbows(a, b) { left.elbow(a); right.elbow(b); },
    dispose() { left.dispose(); right.dispose(); }
  };
}
// The fingers press a little harder than round a shell at rest
const TIGHT = { thumb: [0.21, 0.05, -0.23, 0.05, 0.42], index: [0.138, 0.33, 0.54, 1.02], middle: [0.008, 0.37, 0.92, 1.12], ring: [0.029, 0.3, 0.99, 0.94], little: [-0.071, 0.58, 0.38, 1.1] };

export { createOpening, lidAt };
