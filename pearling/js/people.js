import * as THREE from 'three/webgpu';
import { smoothstep, uv } from 'three/tsl';
import { PersonCrowd, PersonRig, pieces } from './engine/pedestrians.js';
import { prand } from './engine/random.js';
import { KIND, Masonry, look, meshOf } from './engine/shapes.js';
import { waterJar } from './jar.js';
import { PHONE } from './stage.js';

// The people of Muharraq on the morning the boats go out: who stands, sits, talks and walks where. How they look and move is
// in engine/pedestrians.js; what they are doing here is a guess from Lorimer's list of the town's trades (merchants, sailors,
// divers, water carriers, porters) and from Harrison, who has men squatting on their heels everywhere.

const SEAT = 0.45; // m, a coffee-house bench
const FAR = 160; // m, nobody is drawn beyond
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const near = (dt, seconds) => 1 - Math.exp(-dt / seconds);

// The ways of sitting (see REST in engine/pedestrians.js)
const WAYS = { bench: ['bench', 'benchForward', 'benchTucked'], crossLegged: ['crossLegged', 'crossLeggedLap'], squat: ['squat', 'squatReach'] };

/** How tall, how heavy and how upright somebody is, and what their hands do, by what they are and their seed */
function build({ outfit, seed, pose, load, bears, size = 0.68, who = null }) {
  const t = (salt) => prand(seed, salt + 200), pick = (list, salt) => list[Math.floor(t(salt) * list.length) % list.length];
  const o = {
    seed, outfit, who, scale: 0.935 + 0.065 * t(1), girth: 0.95 + 0.08 * t(2), armSwing: 0.8 + 0.3 * t(3), stride: 0.88 + 0.1 * t(4), stoop: 0.02 * t(5)
  };
  if (outfit === 'woman') Object.assign(o, { scale: 0.88 + 0.05 * t(1), girth: 0.95 });
  if (outfit === 'merchant') o.girth = 1.02 + 0.1 * t(2);
  if (outfit === 'diver' || outfit === 'porter') o.girth = 0.92 + 0.06 * t(2);
  if (outfit === 'elder') Object.assign(o, { scale: 0.92 + 0.04 * t(1), stoop: 0.09 + 0.1 * t(5), stride: 0.72, armSwing: 0.7 });
  if (outfit === 'player') Object.assign(o, { scale: 0.97, girth: 0.97, armSwing: 1, stride: 1 });
  if (outfit === 'shorewoman' || outfit === 'wife') Object.assign(o, { scale: outfit === 'wife' ? 0.905 : 0.875 + 0.06 * t(1), girth: 0.94 + 0.06 * t(2), armSwing: 0.8 });
  if (outfit === 'girl' || outfit === 'boy') Object.assign(o, { scale: size, girth: 0.94, headScale: 1 + (1 - size) * 0.78, armSwing: 1.1, stride: 1 }); // (a child's head has grown before the rest)
  if (load) o.stride *= 0.9; // (short steps, so that it does not sway)
  if (pose === 'talk') o.manner = 'talk';
  else if (load && (pose === 'walk' || bears)) o.manner = pick({ bundle: ['bundle', 'bundles'], basket: ['basket', 'baskets'] }[load] || ['head', 'heads'], 6);
  else if (outfit === 'elder') o.manner = 'staff';
  else if (pose === 'walk') o.manner = outfit === 'merchant' ? 'hold' : 'hang';
  else if (outfit === 'merchant') o.manner = pick(['behind', 'hold', 'belt'], 6);
  else if (outfit === 'shorewoman') o.manner = pick(['hold', 'belt', 'hang', 'folded', 'plead'], 6);
  else if (!['player', 'wife', 'girl', 'boy'].includes(outfit)) o.manner = pick(['behind', 'folded', 'hip', 'belt', 'hang'], 6);
  return o;
}

/** A line to walk: there and back, or round if closed */
class Route {
  constructor(points, closed = false) {
    this.points = closed ? [...points, points[0]] : points;
    this.closed = closed;
    this.from = [0];
    for (let i = 1; i < this.points.length; i++) {
      const [a, b] = [this.points[i - 1], this.points[i]];
      this.from.push(this.from[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    this.length = this.from[this.from.length - 1];
  }

  at(d) {
    d = this.closed ? ((d % this.length) + this.length) % this.length : clamp(d, 0, this.length);
    let i = 1;
    while (i < this.points.length - 1 && this.from[i] < d) i++;
    const [a, b] = [this.points[i - 1], this.points[i]], t = (d - this.from[i - 1]) / (this.from[i] - this.from[i - 1] || 1);
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t };
  }
}

/** What is carried, its foot at the origin: a basket, a bundle tied up in sacking, a water jar; and an old man's stick */
const LOADS = {
  basket(m) {
    const s = look(0xb2935c, KIND.basket, { extra: 0.35 });
    m.lathe(0, 0, [[0.02, 0], [0.17, 0.005], [0.215, 0.09], [0.245, 0.2], [0.252, 0.215]], 18, s);
    m.lathe(0, 0, [[0.235, 0.2], [0.18, 0.16]], 18, s, { inside: true });
    m.lathe(0, 0, [[0.2, 0.155], [0.12, 0.2], [0.01, 0.215]], 12, look(0x5d4128, KIND.plain, { extra: 0.25 })); // dates
  },
  bundle(m) {
    const s = look(0xa8916b, KIND.cloth, { extra: 0.9 }), rope = look(0x7d6440, KIND.rope), rows = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10, r = 0.165 * Math.pow(Math.sin(Math.PI * (0.06 + 0.88 * t)), 0.42);
      rows.push(Array.from({ length: 17 }, (_, j) => {
        const a = -j / 16 * Math.PI * 2, wob = 1 + 0.07 * Math.sin(a * 3 + t * 9) + 0.05 * Math.sin(a * 5 - t * 14);
        return [(t - 0.5) * 0.74, 0.15 + Math.sin(a) * r * wob * 0.92, Math.cos(a) * r * wob * 1.06];
      }));
    }
    m.skin(rows, s);
    for (const x of [-0.17, 0.17]) {
      const round = Array.from({ length: 17 }, (_, i) => [x, 0.15 + Math.sin(i / 8 * Math.PI) * 0.163, Math.cos(i / 8 * Math.PI) * 0.183]);
      m.tube(round, 0.009, 5, rope, { caps: false });
    }
  },
  jar: (m) => waterJar(m, PHONE ? 20 : 36),
  staff(m) {
    m.tube([[0, 0, 0], [0.006, 0.4, 0.004], [-0.004, 0.8, 0], [0.002, 1.2, 0.006]], (t) => 0.011 + 0.004 * t, 7,
      look(0x6b4f33, KIND.pole, { extra: 0.4 }));
  }
};

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

class Person {
  constructor(role, ground, meshes) {
    Object.assign(this, { role, ground });
    this.o = build(role);
    this.rig = new PersonRig(this.o);
    this.x = role.x;
    this.z = role.z;
    this.facing = role.facing || 0;
    this.time = prand(role.seed, 90) * 40;
    this.other = null; // whom somebody talking talks to
    // What a chapter may ask of them while it runs: a mood of the face ('smile', 'worry', 'sing', 'call', 'talk'; null: as it comes), a point
    // { x, y, z, heed: how much of it the head does } their eyes and then their head turn to (null: whom they talk to, or a stranger), and how far up their clothes are wet (0..1 of their size)
    this.mood = role.mood || null;
    this.gaze = null;
    this.wet = role.wet || 0;
    const t = prand(role.seed, 91);
    const ways = WAYS[role.pose];
    this.way = role.way || (ways && ways[Math.floor(t * ways.length)]); // of sitting or holding on, none for who stands or walks
    if (role.pose === 'walk') {
      this.route = new Route(role.path, role.closed);
      this.done = t * this.route.length;
      this.sense = role.closed || prand(role.seed, 92) < 0.5 ? 1 : -1;
      this.pace = 1; // 0 waiting .. 1 walking at their own speed
      this.aside = this.wait = this.stuck = 0;
      ({ x: this.x, z: this.z } = this.route.at(this.done));
      const next = this.route.at(this.done + this.sense * 0.5);
      this.facing = Math.atan2(next.x - this.x, next.z - this.z);
    }
    const thing = role.load || (this.o.manner === 'staff' && !this.way ? 'staff' : null);
    if (thing) this.thing = meshes(thing);
    if (this.way) this.sit(0);
    else this.rig.reset(this.x, this.z, this.facing, ground);
  }

  /** Ahead or behind (m), and to the left, of another as this one walks */
  relation(other) {
    const dx = other.x - this.x, dz = other.z - this.z, s = Math.sin(this.facing), c = Math.cos(this.facing);
    return { ahead: dx * s + dz * c, left: dx * c - dz * s };
  }

  walk(dt, others) {
    const { role, route } = this;
    let pace = 1, aside = 0;
    for (const o of others) {
      if (o === this) continue;
      const { ahead, left } = this.relation(o);
      if (ahead < 0.05 || ahead > 2.6 || Math.abs(left) > 0.95) continue;
      // Make room on the free side; close up behind somebody, slow down, and in front of them wait
      aside = left > 0 || (left === 0 && role.seed % 2) ? -0.8 : 0.8;
      if (Math.abs(left) < 0.5) pace = Math.min(pace, clamp((ahead - 0.65) / 1.1, 0, 1));
    }
    this.stuck = pace < 0.2 ? this.stuck + dt : 0;
    if (this.stuck > 2.5) pace = 0.45; // (nobody waits for ever: they squeeze past)
    if (this.wait > 0) {
      this.wait -= dt;
      pace = 0;
    }
    this.pace += (pace - this.pace) * near(dt, 0.35);
    this.aside += (aside - this.aside) * clamp(this.pace * 1.5, 0, 1) * near(dt, 0.8);
    this.done += this.sense * (role.speed || 1.1) * this.pace * dt;
    if (!route.closed && (this.done <= 0 || this.done >= route.length)) {
      this.done = clamp(this.done, 0, route.length);
      this.sense = this.done > 0 ? -1 : 1;
      this.wait = 2 + 5 * prand(role.seed, 93 + Math.floor(this.time));
    }
    const p = route.at(this.done), q = route.at(this.done + this.sense * 0.9);
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (d > 0.05 && this.wait <= 0) this.facing = Math.atan2(q.x - p.x, q.z - p.z);
    const k = near(dt, 0.25), tx = p.x + Math.cos(this.facing) * this.aside, tz = p.z - Math.sin(this.facing) * this.aside;
    this.x += (tx - this.x) * k;
    this.z += (tz - this.z) * k;
    for (const o of others) { // (never into one another)
      const dx = this.x - o.x, dz = this.z - o.z, far = Math.hypot(dx, dz) || 0.01;
      if (o === this || far > 0.6) continue;
      this.x += (dx / far) * (0.6 - far) * k * 2;
      this.z += (dz / far) * (0.6 - far) * k * 2;
    }
    this.rig.update(dt, this.x, this.z, this.facing, this.ground);
  }

  sit(dt) {
    const { role, way, x, z } = this, bench = role.pose === 'bench';
    const s = this.rig.s, ground = bench ? this.ground(x + Math.sin(this.facing) * 0.4 * s, z + Math.cos(this.facing) * 0.4 * s)
      : this.ground(x, z);
    this.rig.rest(dt, x, role.y ?? ground + (bench ? SEAT : 0), z, this.facing, way, bench ? ground : undefined);
  }

  update(dt, others, player) {
    this.time += dt;
    const { rig, role, other } = this;
    // Whom they look at: the one they talk to, or a stranger who comes close
    let at = null, heed = 0;
    if (other) {
      const turn = Math.sin(this.time * 0.55 + role.seed) * 0.5 + Math.sin(this.time * 0.23) * 0.5;
      const speaks = (this.first ? turn : -other.turn) > 0;
      this.turn = turn;
      rig.speaking += ((speaks ? 1 : 0) - rig.speaking) * near(dt, 0.5);
      at = other;
      heed = 0.55 + 0.4 * Math.sin(this.time * 0.31 + role.seed) ** 2;
    }
    const stranger = player && Math.hypot(player.x - this.x, player.z - this.z) < 4;
    if (stranger && (!other || Math.sin(this.time * 0.4 + role.seed) > 0.3)) {
      at = player;
      heed = 0.8;
    }
    if (this.gaze) {
      at = this.gaze;
      heed = this.gaze.heed ?? 0.92;
    }
    // (children are the first to smile at who comes)
    rig.mood = this.mood || (stranger && (role.outfit === 'girl' || role.outfit === 'boy') ? 'smile' : null);
    rig.wet += (this.wet - rig.wet) * near(dt, this.wet > rig.wet ? 0.6 : 20);
    if (at) {
      const turn = wrap(Math.atan2(at.x - this.x, at.z - this.z) - rig.yaw);
      if (Math.abs(turn) > 1.9) heed = 0;
      rig.look(dt, turn, Math.atan2((at === this.gaze ? at.y : at.rig?.headAt.y ?? at.y + 1.55) - rig.headAt.y, Math.hypot(at.x - this.x, at.z - this.z)), heed);
    } else rig.look(dt, 0, 0, 0);
    if (this.route) this.walk(dt, others);
    else if (this.way) this.sit(dt);
    else rig.update(dt, this.x, this.z, this.facing, this.ground);
    if (this.thing) this.carry();
  }

  /** Puts what they have where they hold it: on the head, in the hand, or on the ground beside them */
  carry() {
    const { rig, thing, role } = this, s = rig.s;
    _q.setFromAxisAngle(_up, rig.yaw);
    if (thing.name === 'staff') rig.handAt(1, _p).setY(this.ground(rig.x, rig.z));
    else if (!this.route && !role.bears) {
      _p.set(-0.55, 0, 0.25).applyQuaternion(_q).add(rig.headAt);
      _p.y = role.y && this.way !== 'bench' ? role.y : this.ground(_p.x, _p.z);
    } else {
      _p.set(0, 0.262 * s, -0.005).applyQuaternion(rig.headQ).add(rig.headAt);
      _q.copy(rig.headQ);
    }
    thing.position.copy(_p);
    thing.quaternion.copy(_q);
  }
}

const _spot = new THREE.Matrix4();
/** Soft dark spots for the ground under people's feet */
function feetSpots(count) {
  const material = new THREE.MeshBasicNodeMaterial({ color: 0x2a1c10, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  material.opacityNode = smoothstep(0.5, 0.05, uv().sub(0.5).length()).mul(0.8);
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.35, 1.35).rotateX(-Math.PI / 2), material, count);
  mesh.name = 'Feet';
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Everybody in the cast: [{ outfit, seed, pose: 'stand' | 'talk' | 'bench' | 'crossLegged' | 'squat' | 'walk', x, z, facing (radians;
 * 0 looks along +z, PI / 2 along +x), y (height to sit on, instead of the ground's), path: [[x, z] ...] for who walks (there and
 * back, or round if `closed`), speed, load: 'basket' | 'bundle' | 'jar', way: a posture of one's own instead of `pose` (see
 * PersonRig.rest) }], and the player, where the walker is.
 *
 * frame: an Object3D they are all aboard of, such as a boat's. Everything in the cast, heightAt and the walker are then in its own
 * metres, and the caller adds the group to it. The people made are in `people`, in the order of the cast.
 *
 * who: one of the people one meets again (KNOWN in engine/pedestrians.js: 'captain', 'merchant' ...), whatever the seed; those of the casts are known by it.
 * mood, wet: of a role from the start, and `mood`, `gaze`, `wet` of the people made at any time (see Person).
 *
 * near (m): from there on they are drawn with the simple figure, without eyes; where few people sit together it can be further off.
 * outfit: what the player wears (OUTFITS in engine/pedestrians.js). bears: true in a role: the load is on the head of who stands, too.
 */
export function createPeople(cast, { heightAt, material, frame = null, outfit = 'player', near = PHONE ? 5.5 : 12 }) {
  const group = new THREE.Group(), made = {}, eye = { position: new THREE.Vector3(), getWorldDirection: (v) => v.copy(eye.way), way: new THREE.Vector3() }, back = new THREE.Matrix4();
  const crowd = new PersonCrowd(cast.length + 1, { farDistance: near, frontDistance: PHONE ? 1.7 : 4, front: PHONE ? 2 : 4, shadows: PHONE ? 26 : 60, lean: PHONE }), view = new THREE.Vector3();
  group.add(...crowd.meshes);
  const spots = PHONE ? feetSpots(cast.length + 1) : null; // where no shadows are drawn
  if (spots) group.add(spots);
  const thing = (name) => {
    if (!made[name]) {
      const m = new Masonry({ x: 0, z: 0 });
      LOADS[name](m);
      made[name] = meshOf(m, material, name);
    }
    const mesh = made[name].clone();
    group.add(mesh);
    return mesh;
  };
  const people = cast.map((role) => new Person(role, heightAt, thing));
  // Who talks, talks to the nearest one who does and has nobody yet
  const talkers = people.filter((p) => p.role.pose === 'talk');
  for (const p of talkers) {
    if (p.other) continue;
    const free = talkers.filter((q) => q !== p && !q.other), far = (q) => Math.hypot(q.x - p.x, q.z - p.z);
    const q = free.sort((a, b) => far(a) - far(b))[0] || talkers.filter((r) => r !== p).sort((a, b) => far(a) - far(b))[0];
    if (!q || far(q) > 3) continue;
    p.other = q;
    p.first = true;
    q.other ||= p;
  }
  const player = new PersonRig(build({ outfit, seed: 1912, pose: 'walk' }));

  return {
    group, people, player,
    sight: FAR, // (a chapter may shorten it where walls stand all round)
    behind: true, // whether the camera follows the walker (false: it stands somewhere of its own, and nobody makes room for it)
    update(dt, elapsed, camera, walker) {
      if (frame) {
        back.copy(frame.matrixWorld).invert();
        eye.position.copy(camera.position).applyMatrix4(back);
        camera.getWorldDirection(eye.way).transformDirection(back);
        camera = eye;
      }
      const others = walker ? [...people, walker] : people;
      crowd.begin();
      let spot = 0;
      const stands = (x, z) => {
        if (!spots) return;
        const y = heightAt(x, z), at = _spot.makeTranslation(x, y + 0.02, z).elements;
        // (lying as the ground lies: flat, half of it would be under a beach)
        at[1] = (heightAt(x + 0.5, z) - y) * 2;
        at[9] = (heightAt(x, z + 0.5) - y) * 2;
        spots.setMatrixAt(spot++, _spot);
      };
      camera.getWorldDirection(view);
      // Who stands outside the picture is not drawn: how far to the side it reaches, and a little more (from above it reaches further)
      const steep = Math.abs(view.y) > 0.55 || !camera.aspect, wide = steep ? 0.2 : Math.max(0.2, Math.cos(Math.atan(Math.tan(camera.fov * Math.PI / 360) * camera.aspect) + 0.36));
      view.setY(0).normalize();
      // Whoever comes between the camera and the back of the walker is not drawn, only his shadow
      const reach = walker && !walker.first && this.behind ? Math.hypot(walker.x - camera.position.x, walker.z - camera.position.z) - 0.6 : 0;
      for (const p of people) {
        if (p.thing) p.thing.visible = false;
        if (p.hidden) continue; // (a chapter needs the place)
        p.update(dt, others, walker);
        const d = Math.hypot(p.x - camera.position.x, p.z - camera.position.z);
        if (p.thing) p.thing.visible = d < FAR;
        if (d < Math.min(FAR, this.sight)) {
          const ahead = (p.x - camera.position.x) * view.x + (p.z - camera.position.z) * view.z;
          const blocks = d < reach && ahead < reach && Math.sqrt(Math.max(0, d * d - ahead * ahead)) < 0.75;
          // (who shows only his back is drawn with the plainer figure from nearer on: no face, no hands, no front of a shirt to look at)
          const back = (camera.position.x - p.x) * Math.sin(p.rig.yaw) + (camera.position.z - p.z) * Math.cos(p.rig.yaw) < d * -0.45 && d > 2.2;
          crowd.add(p.rig, back ? d * 1.5 : d, !blocks && (d < 3 || ahead > d * wide));
          if (!p.way && d < 60) stands(p.x, p.z);
        }
      }
      if (walker) {
        walker.body = player; // (his steps are heard in time with his feet)
        // (he may stand on a jetty or a step: the ground under his feet is as high above the land as he is)
        const over = walker.y - heightAt(walker.x, walker.z);
        if (walker.mount) walker.mount.seat(dt, player); // (riding: the animal carries him)
        else player.update(dt, walker.x, walker.z, walker.heading, (x, z) => heightAt(x, z) + over);
        // (from behind a phone need not draw his face finely)
        const dx = camera.position.x - player.x, dz = camera.position.z - player.z, faces = dx * Math.sin(player.yaw) + dz * Math.cos(player.yaw) > 0;
        if (!walker.first) crowd.add(player, !PHONE ? 0 : faces ? Math.min(3, Math.hypot(dx, dz)) : 3);
        if (over < 0.1 && !walker.mount) stands(walker.x, walker.z);
      }
      crowd.end();
      if (spots) {
        spots.count = spot;
        spots.instanceMatrix.needsUpdate = true;
      }
    }
  };
}

/** What all people are made of, built once before the first of them: `step` is awaited between the pieces, so that the bar can go on */
export async function preparePeople(step) {
  for (const [i, make] of pieces(PHONE).entries()) { if (i) await step(); make(); }
}

/** Everybody in every pose, for tests/studio.html?show=people */
export function demo({ heightAt, material }) {
  const cast = [], add = (outfit, seed, pose, x, z, facing, more = {}) => cast.push({ outfit, seed, pose, x, z, facing, ...more });
  const group = new THREE.Group(), m = new Masonry({ x: 0, z: 0 });
  // (in a slanting row, so that nobody stands in the shadow of the next)
  ['townsman', 'merchant', 'captain', 'boatman', 'diver', 'porter', 'elder', 'indianTrader', 'woman', 'shorewoman', 'girl', 'boy', 'player'].forEach((outfit, i) =>
    add(outfit, 601 + i, 'stand', 6 + i * 0.95, -4 - i * 0.55, 0.45));
  // A bench by the lane, a mat, and men on their heels
  const y = heightAt(8, -14.5);
  m.foot = y;
  m.box(8, -14.5, 0, 1.5, 0.26, y + SEAT - 0.06, y + SEAT, look(0x8a6a45, KIND.wood, { extra: 0.6 }));
  for (const x of [6.7, 9.3]) m.box(x, -14.5, 0, 0.05, 0.22, y - 0.1, y + SEAT - 0.06, look(0x7d5f3d, KIND.wood, { extra: 0.6 }));
  add('townsman', 621, 'bench', 6.9, -14.5, 0, { y: y + SEAT });
  add('elder', 622, 'bench', 7.75, -14.5, 0.1, { y: y + SEAT });
  add('merchant', 623, 'bench', 8.9, -14.5, -0.2, { y: y + SEAT });
  add('captain', 624, 'crossLegged', 11.2, -13.8, 0.3);
  add('townsman', 625, 'crossLegged', 12.4, -15, -0.4);
  add('diver', 626, 'squat', 13.9, -13.2, -0.7);
  add('boatman', 627, 'squat', 15.4, -14.4, -0.4);
  add('porter', 628, 'squat', 10.4, -12.2, 0.9);
  add('merchant', 631, 'talk', 18.2, -12.4, 0.5);
  add('townsman', 632, 'talk', 18.9, -11.4, -2.6);
  add('diver', 633, 'talk', 4.4, -11.4, 1.1);
  add('boatman', 634, 'talk', 5.5, -11, -1.9);
  const line = (x0, x1, z) => ({ path: [[x0, z], [x1, z]], speed: 1.1 });
  add('porter', 641, 'walk', 4, -4, 0, { ...line(3, 17, 3.8), load: 'bundle' });
  add('diver', 642, 'walk', 4, -4, 0, { ...line(4, 18, 5), load: 'basket' });
  add('porter', 643, 'walk', 4, -4, 0, { ...line(2, 16, 6.4), load: 'jar' });
  add('townsman', 644, 'walk', 4, -4, 0, line(3, 18, 9));
  add('woman', 645, 'walk', 4, -4, 0, line(5, 20, 10.2));
  add('elder', 646, 'walk', 4, -4, 0, { ...line(6, 14, 7.6), speed: 0.8 });
  group.add(meshOf(m, material, 'Bench'));
  const people = createPeople(cast, { heightAt, material });
  group.add(people.group);
  // The player strolls up and down before them
  const stroll = new Route([[3, 1], [18, 0]]), walker = { x: 3, z: 1, y: 0, heading: 0, speed: 1.55, first: false };
  let gone = 0;
  return {
    group,
    update(dt, elapsed, camera) {
      gone += walker.speed * dt;
      const way = gone % (stroll.length * 2), back = way > stroll.length, p = stroll.at(back ? stroll.length * 2 - way : way);
      Object.assign(walker, p, { y: heightAt(p.x, p.z), heading: Math.atan2(15, -1) + (back ? Math.PI : 0) });
      people.update(dt, elapsed, camera, walker);
    }
  };
}
