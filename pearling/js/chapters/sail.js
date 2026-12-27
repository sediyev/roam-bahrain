import * as THREE from 'three/webgpu';
import { Fn, attribute, float, instanceIndex, positionGeometry, sin, time } from 'three/tsl';
import { Rig, Sailing, Sails, createVessel } from '../vessel.js';
import { HELM, RIGS, createFleet, deckHeight, flagPole, sailingGeometry, yardGeometry } from '../boats.js';
import { createGround } from '../ground.js';
import { heightAt, inland, smooth } from '../land.js';
import { Trail } from '../sea.js';
import { PHONE } from '../stage.js';
import { KIND, Masonry, look, meshOf } from '../engine/shapes.js';
import { periodMaterial } from '../engine/surfaces.js';
import { mulberry32 } from '../engine/random.js';

// Out of the harbour with the fleet. One stands at the wheel of the captain's sambuk and follows the admiral: with the land breeze
// from behind past the west side of the town, round a shoal, and then close to the shamal towards the open sea. Bearings are those of
// vessel.js: 0 = east (+x), PI / 2 = south (+z). What Lorimer has of the voyage: the fleet leaves on one day under an admiral and
// nobody comes home before him; the captains find the banks by sun, stars, the colour of the water and what the lead brings up.

const PI = Math.PI, UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), near = (dt, s) => 1 - Math.exp(-dt / s);

// The way of the fleet: up from Bu Mahir, west into the deep water, north past the town, west to the open sea. The visitor joins at START
const WAY = [[118, 830], [62, 680], [40, 566], [-60, 524], [-121, 262], [-300, 256], [-760, 240]], BEND = 42;
// A bank of sand under half a metre of water, on the inside of the first turn, with a fish weir on it
const SHOAL = { x: -14, z: 398, wide: 44, long: 78, top: -0.45 };
// The two winds: where they come from and how strong they blow
const LAND = { from: PI * 0.25, speed: 0.8 }, SHAMAL = { from: -1.92, speed: 1 }, NW = { x: Math.cos(SHAMAL.from), z: Math.sin(SHAMAL.from) };

/** The bed off the west side: the shoal, and deeper the farther out */
function bed(x, z) {
  const d = inland(x, z), a = Math.hypot((x - SHOAL.x) / SHOAL.wide, (z - SHOAL.z) / SHOAL.long) + 0.07 * Math.sin(Math.atan2(z - SHOAL.z, x - SHOAL.x) * 3 + 1);
  const rough = 0.3 * Math.sin(x * 0.043 + 1.3 * Math.sin(z * 0.021)) * Math.sin(z * 0.037 + 0.6), base = heightAt(x, z) + rough * smooth(60, 160, -d) - 7 * smooth(330, 720, -d);
  return [lerp(base, SHOAL.top + 0.18 * Math.sin(x * 0.14 + z * 0.06) + 0.1 * Math.sin(z * 0.23), smooth(1.18, 0.62, a)), d];
}

/** A line with rounded corners, a point every two metres: x, z and the way it leads */
class Course {
  constructor(points, bend) {
    const line = [];
    points.forEach(([x, z], i) => {
      if (!i || i === points.length - 1) return void line.push([x, z]);
      const cut = ([ax, az]) => { const l = Math.hypot(ax - x, az - z), r = Math.min(bend, l * 0.45); return [x + (ax - x) / l * r, z + (az - z) / l * r]; };
      const a = cut(points[i - 1]), b = cut(points[i + 1]);
      for (let k = 0; k <= 12; k++) { const t = k / 12, u = 1 - t; line.push([a[0] * u * u + x * 2 * u * t + b[0] * t * t, a[1] * u * u + z * 2 * u * t + b[1] * t * t]); }
    });
    this.x = []; this.z = []; this.turn = [];
    let left = 0;
    for (let i = 1; i < line.length; i++) {
      const [ax, az] = line[i - 1], [bx, bz] = line[i], l = Math.hypot(bx - ax, bz - az);
      for (; left < l; left += 2) { this.x.push(lerp(ax, bx, left / l)); this.z.push(lerp(az, bz, left / l)); this.turn.push(Math.atan2(bz - az, bx - ax)); }
      left -= l;
    }
    this.length = (this.x.length - 1) * 2;
  }

  /** s metres along it and `aside` to starboard; into out: x, z, turn */
  at(s, aside, out) {
    const i = clamp(s / 2, 0, this.x.length - 1.001), k = Math.floor(i), t = i - k, turn = this.turn[k] + wrap(this.turn[k + 1] - this.turn[k]) * t;
    out.x = lerp(this.x[k], this.x[k + 1], t) - Math.sin(turn) * aside;
    out.z = lerp(this.z[k], this.z[k + 1], t) + Math.cos(turn) * aside;
    out.turn = turn;
    return out;
  }

  /** How far along the nearest point to (x, z) lies, looking `reach` metres to both sides of s */
  nearest(x, z, s, reach) {
    let best = Infinity, at = s;
    for (let i = Math.max(0, Math.floor((s - reach) / 2)); i <= Math.min(this.x.length - 1, (s + reach) / 2); i++) {
      const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
      if (d < best) { best = d; at = i * 2; }
    }
    return at;
  }
}

// --- Aboard ---------------------------------------------------------------------------------------------------------------------

const BOW = PI / 2, STANDS = { x: HELM[0] - 0.58, z: 0 }; // where the visitor stands, behind the wheel
/** Upright, with the hands somewhere; feet [out, forward] */
const upright = (hands, more = {}) => ({ pelvis: [0.945, 0], tilt: 0.02, chest: 0.08, feet: [[0.13, 0, 0.1], [0.14, 0, -0.1]], knee: [0.2, 0, 1], hands, elbow: [0.8, -1, -0.4], ...more });
const crew = [
  { outfit: 'boatman', seed: 1301, pose: 'stand', x: -5.05, z: -1.02, facing: BOW - 0.25 }, // the mate, beside the wheel
  { outfit: 'captain', seed: 1302, pose: 'crossLegged', x: -4.35, z: 0.95, facing: BOW + 0.12, y: deckHeight('sambuk', -4.35) + 0.03 },
  { outfit: 'boatman', seed: 1303, pose: 'custom', x: -3.2, z: 0.3, facing: 0, way: upright([[0.02, 1.0, 0.5], [0.0, 1.12, 0.36]], { feet: [[0.14, 0, 0.26], [0.16, 0, -0.24]], pelvis: [0.89, -0.05], chest: 0.02 }) },
  { outfit: 'diver', seed: 1304, pose: 'custom', x: -3.2, z: -0.45, facing: 0, way: upright([[0.03, 0.96, 0.48], [0.0, 1.06, 0.33]], { feet: [[0.15, 0, 0.28], [0.15, 0, -0.26]], pelvis: [0.88, -0.07], chest: 0.0 }) },
  { outfit: 'diver', seed: 1305, pose: 'custom', x: -2.62, z: 0.03, facing: BOW, way: upright([[0.03, 0.92, 0.46], [0.0, 0.74, 0.44]]) }, // at the halyard
  { outfit: 'diver', seed: 1306, pose: 'bench', x: -1.2, z: 1.0, facing: -BOW + 0.9, y: 0.68 },
  { outfit: 'boatman', seed: 1307, pose: 'bench', x: 1.18, z: -0.95, facing: -BOW - 0.5, y: 0.68 },
  { outfit: 'diver', seed: 1308, pose: 'bench', x: 1.2, z: 0.72, facing: -BOW + 0.35, y: 0.68 },
  { outfit: 'porter', seed: 1309, pose: 'bench', x: 2.05, z: -0.35, facing: BOW - 0.6, y: 0.68 },
  { outfit: 'boatman', seed: 1310, pose: 'bench', x: -0.13, z: -0.55, facing: -BOW + 0.12, y: 0.68, // the singer, facing those who haul
    way: { pelvis: [0.12, 0], tilt: 0, chest: 0.06, feet: [[0.13, 0, 0.4], [0.15, 0, 0.33]], knee: [0.3, 1, 0.8], hands: [[0.05, 0.56, 0.34], [0.05, 0.56, 0.34]], elbow: [0.9, -0.6, -0.2], head: -0.12 } },
  { outfit: 'diver', seed: 1311, pose: 'squat', x: 3.95, z: -0.42, facing: BOW - 2.3 }, // at the hearth
  { outfit: 'diver', seed: 1312, pose: 'custom', x: 6.0, z: 0.1, facing: BOW - 0.12, // the lookout, a hand over his eyes
    way: upright([[0.16, 0.98, 0.34], [0.07, 1.56, 0.2]], { feet: [[0.12, 0, 0.12], [0.13, 0, -0.12]], elbow: [1, -0.2, 0.2] }) }
];
const HAULERS = [2, 3], HALYARD = 4, SINGER = 9;

/** Moves the crew's hands; beat: how hard they pull on the sheet now (0 .. 1), t: s */
function work(vessel, mouth, beat, t) {
  const { people } = vessel.people, { lee } = vessel.sailing, stroke = Math.sin(t * 2.6), pull = beat * (0.5 + 0.5 * stroke);
  for (const [n, i] of HAULERS.entries()) {
    const p = people[i], { way } = p.role;
    p.side = (p.side ?? lee) + (lee - (p.side ?? lee)) * 0.03;
    // They face the side the sheet comes from, one behind the other, and lean back against it
    p.z = p.side * (n ? -0.5 : 0.22);
    p.facing = BOW * (1 - p.side);
    way.pelvis[1] = -0.05 - 0.13 * pull;
    way.pelvis[0] = 0.89 - 0.05 * pull;
    way.chest = 0.06 - 0.2 * pull;
    way.hands[0][2] = 0.5 - 0.13 * pull + 0.03 * n;
    way.hands[1][2] = 0.34 - 0.13 * pull;
  }
  const hand = people[HALYARD].role.way;
  hand.hands[0][1] = 0.92 + 0.012 * Math.sin(t * 0.9);
  // The singer claps the time, and sings one line in two
  const claps = Math.abs(Math.sin(t * 2.6)), sings = smooth(-0.1, 0.25, Math.sin(t * 0.62)), { way } = people[SINGER].role;
  for (const h of way.hands) h[0] = 0.012 + 0.13 * claps;
  way.head = -0.1 - 0.12 * sings;
  const { headAt, headQ, s } = people[SINGER].rig, open = sings * (0.55 + 0.45 * Math.sin(t * 5.2) * Math.sin(t * 1.7));
  mouth.visible = open > 0.08;
  mouth.position.set(0, 0.021 - 0.006 * open, 0.0865).multiplyScalar(s).applyQuaternion(headQ).add(headAt);
  mouth.quaternion.copy(headQ);
  mouth.scale.set(0.8 + 0.2 * open, 0.15 + 0.85 * open, 1);
}

// --- The others ---------------------------------------------------------------------------------------------------------------------

// How far ahead of the visitor each boat sails, and to starboard of the course (m). The admiral first
const FLEET = [
  ['sambuk', 78, 0], ['jalbut', 46, 27], ['sambuk', 22, -34], ['batil', 118, -26], ['sambuk', 152, 21], ['jalbut', 186, -15], ['batil', 228, 22],
  ['sambuk', 276, -28], ['jalbut', -34, 24], ['batil', -52, -24], ['sambuk', -96, 9], ['jalbut', -135, -14]
];
const CLOSE_BY = PHONE ? 38 : 60; // m, to where the boats have their planks, ropes and men in full

/** The boats of the fleet under way: hulls, yards and sails as instances */
class Fleet {
  /** north, west: where the course turns (m along it) */
  constructor(course, north, west, material) {
    Object.assign(this, { course, north, west });
    this.group = new THREE.Group();
    const rand = mulberry32(1912), mesh = (geometry, count, name, shadows = false) => {
      const m = new THREE.InstancedMesh(geometry, material, count);
      Object.assign(m, { name, frustumCulled: false, castShadow: shadows, receiveShadow: true });
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
      return m;
    };
    this.hulls = {};
    this.boats = FLEET.map(([type, ahead, aside], i) => {
      const size = i ? 0.94 + rand() * 0.1 : 1.08, rigs = RIGS[type].map((spec) => new Rig(spec, { reach: 0.9 + rand() * 0.04 }));
      return {
        type, ahead, aside, size, rigs, i, x: 0, z: 0, turn: 0, s: 0, speed: 3.6, off: 0, heave: 0, pitch: 0, roll: 0, phase: rand() * 6.28, sailing: new Sailing(),
        trail: new Trail({ length: { sambuk: 11.4, batil: 12, jalbut: 8.9 }[type] * size, beam: type === 'jalbut' ? 2.4 : 3.3 }), matrix: new THREE.Matrix4(), away: 1e3, seeds: [Math.floor(rand() * 40), Math.floor(rand() * 40)]
      };
    });
    for (const type of ['sambuk', 'batil', 'jalbut']) {
      const { near: fine, far } = sailingGeometry(type), n = this.boats.filter((b) => b.type === type).length;
      this.hulls[type] = [mesh(fine, n, type, true), mesh(far, n, `${type}Far`)];
    }
    const sails = this.boats.reduce((sum, b) => sum + b.rigs.length, 0);
    this.yards = mesh(yardGeometry(14.6, false), sails, 'Yards');
    this.sails = new Sails(sails + 1, 18, 9, { shadows: false });
    this.group.add(this.sails.mesh);
    this.pole = new THREE.Mesh(flagPole(), material);
    this.pole.matrixAutoUpdate = false;
    this.group.add(this.pole);
    this.top = new THREE.Vector3();
    this.since = 1;
    this.blow = new THREE.Vector3(1, 0, 0);
  }

  /** Everybody where they belong when the visitor is s metres along */
  place(s, wind, sea) {
    for (const b of this.boats) {
      b.s = s + b.ahead;
      this.course.at(b.s, b.aside, b);
      b.speed = 3.7;
      b.trail.run(b.x, b.z, b.turn, b.speed);
      wind(b.x, b.z, _w);
      for (let i = 0; i < 60; i++) b.sailing.update(0.1, wrap(_w.from - b.turn), _w.speed);
    }
  }

  update(dt, s, me, wind, sea, camera) {
    const { course, hulls, boats } = this, t = sea.time;
    let k = 0;
    for (const type in hulls) hulls[type][0].count = hulls[type][1].count = 0;
    for (const b of boats) {
      wind(b.x, b.z, _w);
      const drive = b.sailing.update(dt, wrap(_w.from - b.turn), _w.speed);
      // Each keeps its place in the fleet: it lets its sail shake a little or pulls ahead
      const place = s + b.ahead + 9 * Math.sin(t * 0.05 + b.phase), pace = clamp(5.2 * drive + (place - b.s) * 0.09, 0.9, 5.4);
      b.speed += (pace - b.speed) * near(dt, 2.5);
      b.s += b.speed * dt;
      // and room from the visitor, who may not see them behind the sail
      const dx = b.x - me.x, dz = b.z - me.z, d = Math.hypot(dx, dz) || 1, room = 24;
      const push = d < room ? (room - d) * Math.sign(-Math.sin(b.turn) * dx + Math.cos(b.turn) * dz || 1) : 0;
      b.off += (clamp(b.off + push, -30, 30) - b.off) * near(dt, 2.5) - (d > room + 12 ? b.off * near(dt, 14) : 0);
      // (the admiral keeps where the sail of who follows him does not hide him)
      const seen = b.i ? 0 : lerp(lerp(-17, 17, smooth(this.north - 10, this.north + 70, b.s)), 5, smooth(this.west - 20, this.west + 50, b.s));
      course.at(b.s, b.aside + b.off + seen + 3 * Math.sin(t * 0.07 + b.phase * 2), _at);
      const turn = Math.atan2(_at.z - b.z, _at.x - b.x), rate = wrap((Math.hypot(_at.x - b.x, _at.z - b.z) > 0.02 ? turn : b.turn) - b.turn);
      b.turn = wrap(b.turn + rate * near(dt, 1.4));
      b.x = _at.x; b.z = _at.z;
      const c = Math.cos(b.turn), e = Math.sin(b.turn), a = Math.abs(b.sailing.off), fore = sea.heightAt(b.x + c * 4, b.z + e * 4), aft = sea.heightAt(b.x - c * 4, b.z - e * 4), kk = near(dt, 0.4);
      const heel = b.sailing.lee * _w.speed ** 2 * (0.03 + 0.13 * Math.sin(Math.min(a, 2.6)) ** 1.5), side = sea.heightAt(b.x - e * 2, b.z + c * 2) - sea.heightAt(b.x + e * 2, b.z - c * 2);
      b.heave += ((fore + aft) / 2 - b.heave) * kk;
      b.pitch += (Math.atan2(fore - aft, 8) * 0.85 + 0.008 * Math.sin(t * 1.5 + b.phase) - b.pitch) * kk;
      b.roll += (heel - Math.atan2(side, 4) * 0.55 + 0.016 * Math.sin(t * 1.15 + b.phase) - b.roll) * kk;
      b.trail.at(b.x, b.z, b.turn, b.speed);
      b.matrix.compose(_p.set(b.x, b.heave, b.z), _q.setFromEuler(_e.set(b.roll, -b.turn, b.pitch, 'YZX')), _s.setScalar(b.size));
      b.away = Math.hypot(b.x - camera.position.x, b.z - camera.position.z);
      const hull = hulls[b.type][b.away < CLOSE_BY ? 0 : 1];
      hull.setMatrixAt(hull.count++, b.matrix);
      b.rigs.forEach((rig, i) => {
        rig.set(b.sailing.swing * (i ? 0.93 : 1), b.sailing.full);
        const long = rig.spec.yard / 14.6;
        this.yards.setMatrixAt(k, _m.multiplyMatrices(b.matrix, rig.matrix).scale(_s.set(long, Math.max(0.8, long), Math.max(0.8, long))));
        this.sails.sail(k++, rig, { shake: b.sailing.shake, fresh: _w.speed, seed: b.seeds[i], matrix: b.matrix });
      });
      if (b.i) continue;
      // The admiral's red flag, on a pole twice as high as others have, streaming with the wind he feels
      _m.copy(b.matrix).multiply(_n.makeTranslation(-6.9, 2.6, 0.7));
      this.pole.matrix.copy(_m).scale(_s.set(1.6, 1.75, 1.6));
      this.pole.matrixWorldNeedsUpdate = true;
      const fx = -Math.cos(_w.from) * _w.speed * 7 - c * b.speed, fz = -Math.sin(_w.from) * _w.speed * 7 - e * b.speed, l = Math.hypot(fx, fz) || 1, way = _p.set((fx * c + fz * e) / l, 0, (-fx * e + fz * c) / l);
      this.blow.lerp(way, near(dt, 0.6)).normalize();
      this.sails.flag(this.yards.count, _s.set(0, 5.3, 0), this.blow, 3.1, 1.75, { limp: 0.1 + 0.5 * smooth(3, 0.5, l), seed: 5, matrix: _m });
      this.top.set(1.2, 12.6, 0).applyMatrix4(b.matrix);
    }
    // Those nearby leave their wakes in the water
    if ((this.since += dt) > 0.7 || !this.since) {
      this.since = 0;
      const near = [...boats].sort((a, b) => a.away - b.away);
      near.forEach((b, i) => { if (i < (PHONE ? 3 : 5) && b.away < 90) sea.wakes.add(b.trail); else sea.wakes.delete(b.trail); });
    }
    for (const type in hulls) for (const h of hulls[type]) { h.visible = h.count > 0; h.instanceMatrix.needsUpdate = true; }
    this.yards.instanceMatrix.needsUpdate = true;
  }
}
const _w = { from: 0, speed: 0 }, _at = { x: 0, z: 0, turn: 0 }, _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _m = new THREE.Matrix4(), _n = new THREE.Matrix4();

/** Gulls that hang in the wind behind a boat and round the men who fish */
class Gulls {
  constructor(count) {
    const position = [], tint = [], index = [], add = (x, y, z, c) => { position.push(x, y, z); tint.push(c, c, c * 1.02); return position.length / 3 - 1; };
    // Body: a spindle; wings: four strips from the shoulder to the black tip, x to the side, z ahead
    const rings = [[-0.24, 0.012], [-0.14, 0.035], [0, 0.058], [0.13, 0.045], [0.2, 0.028], [0.25, 0.006]].map(([z, r]) => [0, 1, 2, 3, 4].map((k) => add(Math.cos(k / 5 * 2 * PI) * r, Math.sin(k / 5 * 2 * PI) * r, z, 0.86)));
    for (let i = 1; i < rings.length; i++) for (let k = 0; k < 5; k++) { const [a, b, c, d] = [rings[i - 1][k], rings[i - 1][(k + 1) % 5], rings[i][(k + 1) % 5], rings[i][k]]; index.push(a, b, c, a, c, d); }
    for (const e of [1, -1]) {
      const strip = [[0.03, 0.09, -0.07, 0.8], [0.26, 0.15, -0.05, 0.62], [0.46, 0.08, -0.08, 0.55], [0.6, -0.02, -0.1, 0.5], [0.7, -0.12, -0.13, 0.08]].map(([x, z0, z1, c]) => [add(x * e, 0.02, z0, c), add(x * e, 0.02, z1, c)]);
      for (let i = 1; i < strip.length; i++) index.push(strip[i - 1][0], strip[i - 1][1], strip[i][1], strip[i - 1][0], strip[i][1], strip[i][0]);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9 });
    material.colorNode = attribute('tint', 'vec3');
    material.positionNode = Fn(() => {
      const p = positionGeometry.toVar(), out = p.x.abs(), own = float(instanceIndex).mul(2.39);
      // They glide, and beat their wings for a while now and then
      const beats = sin(time.mul(0.6).add(own.mul(1.7))).smoothstep(0.1, 0.5), flap = sin(time.mul(9.5).add(own)).mul(beats).mul(0.62).add(0.16);
      p.y.addAssign(out.mul(flap).sub(out.sub(0.36).max(0).mul(flap.add(0.12)).mul(1.1)));
      return p;
    })();
    this.mesh = new THREE.InstancedMesh(geometry, material, count);
    Object.assign(this.mesh, { name: 'Gulls', frustumCulled: false });
    const rand = mulberry32(77);
    this.birds = Array.from({ length: count }, (_, i) => ({ home: i % 3, r: 5 + rand() * 13, high: 3.5 + rand() * 9, pace: (0.16 + rand() * 0.16) * (rand() < 0.5 ? 1 : -1), a: rand() * 6.28, b: rand() * 6.28 }));
  }

  update(t, homes) {
    this.birds.forEach((b, i) => {
      const { x, z } = homes[b.home], a = b.a + t * b.pace, r = b.r * (1 + 0.3 * Math.sin(t * 0.13 + b.b)), y = b.high + 1.6 * Math.sin(t * 0.31 + b.b);
      _p.set(x + Math.cos(a) * r, y, z + Math.sin(a) * r * 0.8);
      const way = Math.atan2(-Math.sin(a) * b.pace, Math.cos(a) * 0.8 * b.pace); // (0 looks along +z)
      this.mesh.setMatrixAt(i, _m.compose(_p, _q.setFromEuler(_e.set(0.05 * Math.sin(t * 0.7 + b.b), way, Math.sign(b.pace) * -0.35, 'YXZ')), _s.setScalar(1.15)));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** A fish weir on the shoal: a fence of palm sticks that leads the fish into a round pen at low water */
function weir(material) {
  const m = new Masonry({ x: SHOAL.x, z: SHOAL.z }), rand = mulberry32(44), stick = look(0x6f5b3f, KIND.pole, { extra: 0.6 }), fence = look(0x7c6a48, KIND.matting, { extra: 0.6 });
  const run = (points, every) => {
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1], [bx, bz] = points[i], n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / every)), rows = [[], []];
      for (let k = 0; k <= n; k++) {
        const x = lerp(ax, bx, k / n) + (rand() - 0.5) * 0.12, z = lerp(az, bz, k / n) + (rand() - 0.5) * 0.12, top = 0.75 + rand() * 0.55;
        if (k < n || i === points.length - 1) m.tube([[x, bed(x, z)[0] - 0.2, z], [x + (rand() - 0.5) * 0.16, top, z + (rand() - 0.5) * 0.16]], 0.032, 4, stick, { caps: false });
        rows[0].push([x, bed(x, z)[0], z]);
        rows[1].push([x, 0.4 + rand() * 0.12, z]);
      }
      m.skin(rows, fence, { both: true });
    }
  };
  const { x, z } = SHOAL, round = Array.from({ length: 13 }, (_, i) => { const a = 0.35 + i / 12 * 5.6; return [x - 12 + Math.cos(a) * 5, z - 10 + Math.sin(a) * 5]; });
  run(round, 1.3);
  run([[x - 7.4, z - 8.2], [x + 4, z - 1], [x + 21, z + 14]], 2.1);
  run([[x - 7.4, z - 11.8], [x + 2, z - 17], [x + 13, z - 34]], 2.1);
  return meshOf(m, material, 'Weir');
}

// --- The chapter ----------------------------------------------------------------------------------------------------------------------

export async function create(tale) {
  const { sea, camera, input, hud, walker } = tale, group = new THREE.Group(), moving = periodMaterial({ moving: true });
  const town = await tale.town(), course = new Course(WAY, BEND);
  const S0 = course.nearest(17, 556, 0, 1e4), NORTH = course.nearest(-60, 524, S0, 300), WEST = course.nearest(-121, 262, NORTH, 500), END = WEST + 156;
  const boat = createVessel({ sail: 'set', crew: crew.map((r) => ({ ...r, way: r.way && structuredClone(r.way) })) });
  await tale.step('Gathering the fleet');
  const fleet = new Fleet(course, NORTH, WEST, moving), gulls = new Gulls(PHONE ? 11 : 17);
  await tale.step('Weighing the anchors');
  // Two that have not weighed anchor yet, and two men fishing from a small boat
  const lying = createFleet([
    { type: 'sambuk', x: 62, z: 628, turn: 0.75, sail: 'furled', seed: 6 }, { type: 'jalbut', x: -8, z: 588, turn: 0.95, sail: 'furled', seed: 3 }, { type: 'batil', x: -92, z: 92, turn: 0.9, sail: 'furled', seed: 9 }
  ], { heightAt, material: periodMaterial() });
  const fishing = new THREE.Mesh(sailingGeometry('mashuwah').near, moving), FISH = { x: -137, z: 392 };
  fishing.castShadow = fishing.receiveShadow = true;
  const mouth = new THREE.Mesh(new THREE.SphereGeometry(0.0165, 10, 8).applyMatrix4(new THREE.Matrix4().makeScale(1, 1.05, 0.62)), new THREE.MeshStandardNodeMaterial({ color: 0x1c0b08, roughness: 0.8 }));
  boat.frame.add(mouth);
  await tale.step('Sounding the shoals');
  // The shoal under the water, and far off the beach of the town
  const ground = createGround({ centre: { x: SHOAL.x, z: SHOAL.z - 40 }, heights: (x, z) => bed(x, z)[0], reach: 1100 });
  group.add(boat.frame, fleet.group, lying.group, fishing, gulls.mesh, weir(moving), ground);

  // The visitor, both hands on the wheel, whose spokes turn under them
  const holds = upright([[0.28, 0.98, 0.5], [0.28, 0.98, 0.5]], { elbow: [1, -0.7, -0.3], feet: [[0.14, 0, 0.09], [0.15, 0, -0.07]] });
  const me = { x: STANDS.x, z: STANDS.z, y: deckHeight('sambuk', STANDS.x), heading: BOW, first: false, mount: { seat: (dt, rig) => { me.rig = rig; rig.rest(dt, me.x, me.y, me.z, BOW, holds); } } };
  boat.walker = me;

  const home = { x0: -640, z0: -60, size: 900, n: 300, sample: bed };
  const at = { x: 0, z: 0, turn: 0 }, wind = { from: LAND.from, speed: LAND.speed }, view = { yaw: 0, pitch: 0, rest: 9, side: 1 };
  let s = S0, since = 0, front = null, lost = 0, mate = false, handed = 0, begun = false, ended = false, dark = 0, shaking = 0, beat = 0, swung = 0, sunk = 0, swell = 0, hauled = 0, taken = 0, stroke = 0, gybing = 0, leant = 0;

  /** The wind at (x, z): the breeze off the land; a lull before the dark line, and the shamal behind it */
  const windAt = (x, z, out) => {
    const past = front === null ? -1e3 : x * NW.x + z * NW.z - front, k = smooth(-6, 26, past), gust = 0.09 * Math.sin(sea.time * 0.23 + x * 0.012) * Math.sin(sea.time * 0.11 + z * 0.009);
    out.from = LAND.from + wrap(SHAMAL.from - LAND.from) * k;
    out.speed = Math.max(LAND.speed * (1 - 0.5 * smooth(-85, -20, past)), SHAMAL.speed * k) + gust;
    return out;
  };

  // What is said on the way, once each: how far along, or when; the next one waits until the last has been read
  const said = new Map(), queue = [];
  let free = 0;
  const tell = (id, text, { urgent = false, again = 0, call = null } = {}) => {
    if (since < said.get(id)) return;
    said.set(id, again ? since + again : Infinity);
    if (urgent) { queue.length = 0; free = 0; }
    queue.push(text);
    if (call) tale.sound?.cue('call', { at: call });
  };
  const talk = (dt) => {
    free -= dt;
    if (free > 0 || !queue.length || hud.reading) return;
    const text = queue.shift(), seconds = 3.2 + text.length * 0.056;
    hud.say(text, seconds);
    free = seconds + 0.6;
  };
  const story = () => {
    if (since > 0.6) tell('wheel', 'The wheel is yours. Follow the admiral.');
    if (since > 9) tell('astern', 'The breeze from the land is behind you. The sails stand far out and pull.');
    if (s > NORTH - 34) tell('gybe', 'Follow him to the right. The wind will come over the other side, and the yards swing across.', { call: fleet.top });
    if (s > NORTH + 34) tell('shoal', 'Pale water means sand close under the keel. Leave the shoal and its fish weir on your right.');
    if (s > NORTH + 92) tell('admiral', 'The boat with the great red flag is the admiral’s. Nobody may turn for home before he does.');
    if (s > NORTH + 132) tell('song', 'The man who claps his hands is the nahham, the singer. The others pull in time with him.');
    if (front !== null && s > WEST - 84) tell('shamal', 'The breeze is dying. That dark line on the water is the shamal, the wind from the north-west.');
    if (s > WEST - 22) tell('close', 'Now turn left with him, until the wind comes over the right side of the bow.');
    if (s > WEST + 34) tell('hold', 'Hold her so. If you turn further right, into the wind, the sail begins to shake.');
    if (s > WEST + 74) tell('banks', 'No land shows where the pearl banks are. The captain finds them by the sun, the stars, the colour of the water and the sea bed.');
    if (s > WEST + 118) tell('town', 'Behind you the town goes down into the sea. You will not see it again before August.');
  };

  /** Where to steer to be on the course again soon (rad) */
  const wanted = () => {
    course.at(s + 26 + boat.speed * 3, 0, at);
    const to = Math.atan2(at.z - boat.z, at.x - boat.x);
    if (Math.abs(wrap(wind.from - to)) > 1.04) return to;
    // Straight there would be too close to the wind: as near to it as she sails, on the side the course goes on
    course.at(s + 90, 0, at);
    return wind.from - Math.sign(wrap(wind.from - at.turn)) * 1.04;
  };
  const steering = (dt, read) => {
    course.at(s, 0, at);
    const aside = Math.hypot(boat.x - at.x, boat.z - at.z), wrong = Math.abs(wrap(boat.turn - at.turn)), side = wrap(wanted() - boat.turn);
    const astray = aside > 40 || (wrong > 1.05 && aside > 12) || boat.speed < 0.9;
    lost = astray && begun ? lost + dt : Math.max(0, lost - dt * 2);
    if (!mate && lost > 8) tell('lost', side > 0 ? 'The admiral is over there, to the right. Turn the wheel after him.' : 'The admiral is over there, to the left. Turn the wheel after him.', { urgent: true, again: 16 });
    if (!mate && (lost > 19 || since > 270)) {
      mate = true;
      taken++;
      handed = 0;
      tell('mate', 'The helmsman’s mate puts his hand on the wheel and brings her back.', { urgent: true, again: 20 });
    }
    if (!mate) return read.side;
    // Back on course he lets go, once somebody wants the wheel; but not a third time, or they would never get out to sea
    handed += dt;
    if (aside < 14 && wrong < 0.35 && handed > 4 && Math.abs(read.side) > 0.1 && taken < 3 && since < 270) {
      mate = false;
      lost = 0;
      tell('yours', 'She is yours again.', { urgent: true, again: 20 });
    }
    return clamp(side * 2.1 - boat.sailing.rate * 3.2, -1, 1);
  };

  /** Behind the helmsman and a little above, so that deck, sail and horizon are in the picture; or out of his eyes */
  const film = (dt, read) => {
    view.yaw = clamp(view.yaw + read.right, -2.9, 2.9);
    view.pitch = clamp(view.pitch - read.down, -0.85, 0.75);
    view.rest = read.right || read.down || input.finger ? 0 : view.rest + dt;
    if (view.rest > 2.2) { const k = near(dt, 1.1) * clamp((view.rest - 2.2) / 2); view.yaw -= view.yaw * k; view.pitch -= view.pitch * k; }
    const { first } = walker, tall = clamp((1.15 - camera.aspect) / 0.55), wide = Math.abs(view.yaw), share = first ? 0.85 : 0.4;
    view.side += (boat.sailing.lee - view.side) * near(dt, 1.4);
    _n.compose(_p.set(boat.x, boat.heave * 0.9, boat.z), _q.setFromEuler(_e.set(boat.roll * share, -boat.turn, boat.pitch * share, 'YZX')), _s.setScalar(1));
    const yaw = view.yaw + clamp(boat.sailing.rate * 0.55, -0.2, 0.2) * (first ? 0.4 : 1), pitch = view.pitch + (first ? -0.12 : lerp(-0.12, -0.1, tall));
    const c = Math.cos(pitch), dir = _d.set(Math.cos(yaw) * c, Math.sin(pitch), Math.sin(yaw) * c), eye = me.y + 1.6;
    if (first) camera.position.set(me.x - 0.12 + dir.x * 0.1, eye, me.z + dir.z * 0.1);
    else {
      const back = lerp(lerp(2.75, 3.8, tall), 2.3, smooth(0.5, 1.6, wide)), aside = -view.side * lerp(0.62, 0.42, tall);
      camera.position.set(me.x - dir.x * back - dir.z * aside, eye + lerp(0.62, 1.0, tall) - dir.y * back * 0.8, me.z - dir.z * back + dir.x * aside);
    }
    _p.copy(camera.position).add(dir).applyMatrix4(_n);
    camera.position.applyMatrix4(_n);
    camera.up.copy(UP).transformDirection(_n).lerp(UP, 0.3).normalize();
    camera.lookAt(_p);
    camera.up.copy(UP);
  };
  const _d = new THREE.Vector3();

  const step = (dt, read, sailing) => {
    windAt(boat.x, boat.z, wind);
    const helm = sailing ? steering(dt, read) : 0, depth = -bed(boat.x, boat.z)[0];
    // Who keeps pushing ahead means to go faster: they haul for a moment, and then the crew trims the sail as it should be
    hauled = Math.abs(read.ahead) > 0.3 ? Math.min(3, hauled + dt) : Math.max(0, hauled - dt * 2);
    boat.steer(sailing ? dt : 1e-4, { helm, sheet: mate || hauled > 1.6 ? 0 : Math.abs(read.ahead) > 0.3 ? read.ahead : 0, wind, sea, depth });
    if (!sailing) boat.ride(dt, sea, boat.sailing.heel);
    s = course.nearest(boat.x, boat.z, s, 60);
    // The shamal comes up from the north-west and meets the fleet where it turns out to sea
    if (front === null && s > WEST - 112) front = boat.x * NW.x + boat.z * NW.z + 200;
    // (but not before one is there, or it would stop those who sail slowly)
    if (front !== null) front = Math.max(front - dt * 5, s < WEST - 16 ? boat.x * NW.x + boat.z * NW.z + (WEST - 16 - s) * 1.1 + 8 : -1e4);
    const out = smooth(WEST - 60, WEST + 45, s);
    swell += (0.05 + 0.16 * smooth(NORTH, WEST - 60, s) + 0.6 * out - swell) * near(dt, 5);
    sea.setSwell(swell);
    sea.setBreeze(lerp(0.6, 0.95, out), -Math.cos(wind.from) * wind.speed * 5.5, -Math.sin(wind.from) * wind.speed * 5.5, dt, front === null ? null : { x: NW.x, z: NW.z, at: front });
    // The town sinks behind the round of the sea, sooner than it would
    sunk = 5.2 * smooth(WEST + 40, END + 30, s);
    town.group.position.y = ground.position.y = -sunk;
    // Where it is too shallow they put out the poles and push her off
    if (depth < 1.2 && sailing) {
      const e = 6, dx = bed(boat.x + e, boat.z)[0] - bed(boat.x - e, boat.z)[0], dz = bed(boat.x, boat.z + e)[0] - bed(boat.x, boat.z - e)[0], l = Math.hypot(dx, dz) || 1, push = Math.min(1.6, (1.2 - depth) * 2.4) * dt;
      boat.x -= dx / l * push;
      boat.z -= dz / l * push;
    }
    if (depth < 1.3 && !mate) tell('shallow', wrap(Math.atan2(SHOAL.z - boat.z, SHOAL.x - boat.x) - boat.turn) > 0 ? 'The lookout calls out: sand under the bow. Turn left, to the dark water.' : 'The lookout calls out: sand under the bow. Turn right, to the dark water.', { urgent: true, again: 12, call: bow.at });
    shaking = boat.sailing.shake > 0.35 && !mate ? shaking + dt : 0;
    if (shaking > 1.1 && boat.sailing.gybing < 0.05) tell('shake', boat.sailing.off > 0 ? 'The sail shakes: the bow points too close to the wind. Turn left until it is full again.' : 'The sail shakes: the bow points too close to the wind. Turn right until it is full again.', { urgent: true, again: 15 });
  };

  // What one hears: places aboard and away, moved with the boat
  const spot = (x, y, z) => ({ from: new THREE.Vector3(x, y, z), at: new THREE.Vector3() });
  const singer = spot(-0.13, 1.6, -0.55), haulers = spot(-3.2, 1.4, 0), mast = spot(0.4, 4.5, 0), bow = spot(6, 2.4, 0), places = [singer, haulers, mast, bow], birds = new THREE.Vector3(FISH.x, 5, FISH.z);
  const listen = (dt, t) => {
    const { sound } = tale;
    if (!sound) return;
    for (const p of places) p.at.copy(p.from).applyMatrix4(boat.frame.matrixWorld);
    const { sailing, speed, roll, pitch } = boat, works = Math.abs(roll - leant) / Math.max(dt, 1e-3), out = clamp(sea.strength);
    leant = roll;
    // The wind one feels: little of it before the wind, much close to it
    const felt = Math.hypot(Math.cos(wind.from) * wind.speed * 6.5 + Math.cos(boat.turn) * speed, Math.sin(wind.from) * wind.speed * 6.5 + Math.sin(boat.turn) * speed);
    sound.set('water', clamp(speed / 4.5));
    sound.set('wind', clamp(0.08 + felt / 13 + out * 0.15));
    sound.set('sail', clamp(sailing.shake * 0.9 + sailing.gybing * 0.45 + 0.04), { at: mast.at });
    sound.set('creak', clamp(0.14 + works * 2.2 + Math.abs(pitch) * 1.2 + sailing.gybing * 0.3 + out * 0.12), { at: mast.at });
    sound.set('gulls', 0.55 * (1 - 0.8 * smooth(WEST, WEST + 90, s)), { at: birds });
    sound.set('song', begun ? 0.22 + 0.78 * smooth(0.25, 0.7, beat) : 0, { at: singer.at });
    if (!begun || ended) return;
    // Every pull at the sheet is heard as it begins (the song itself brings its drum and claps, by the same clock: js/sound.js)
    const pull = Math.floor(t * 2.6 / (2 * PI) - 0.04);
    if (pull !== stroke && beat > 0.4) sound.cue('rope', { at: haulers.at, strength: clamp(beat) });
    stroke = pull;
    // The yards swing across: the cloth cracks, and the yard comes against its ropes
    if (sailing.gybing > 0.9 && gybing <= 0.9) sound.cue('cloth', { at: mast.at });
    if (sailing.gybing < 0.25 && gybing >= 0.25) sound.cue('thud', { at: mast.at, strength: 0.7 });
    gybing = sailing.gybing;
  };

  return {
    group, boat, fleet, pad: 'steer',
    /** Which way to turn now: -1 left, 1 right, 0 as she goes */
    wish() {
      if (!begun || ended || mate) return 0;
      const side = wrap(wanted() - boat.turn) - boat.sailing.rate * 1.5; // (she goes on turning for a while)
      return Math.abs(side) < 0.14 ? 0 : Math.sign(side);
    },
    /** Turns the wheel so that the bow comes round to the target; for the test that plays the season by itself */
    pilot(target, { held }) {
      const off = wrap(Math.atan2(target.z - boat.z, target.x - boat.x) - boat.turn);
      if (Math.abs(off) > 0.07) held.add(off > 0 ? 'KeyD' : 'KeyA');
    },
    enter() {
      sea.setBed(home);
      course.at(S0, 0, at);
      Object.assign(boat, { x: at.x, z: at.z, turn: at.turn, speed: 3.4 });
      for (let i = 0; i < 80; i++) boat.sailing.update(0.1, wrap(LAND.from - boat.turn), LAND.speed);
      boat.trail.run(boat.x, boat.z, boat.turn, 3.4);
      view.side = boat.sailing.lee;
      fleet.place(S0, windAt, sea);
      sea.wakes.clear();
      sea.wakes.add(boat.trail);
      walker.first = false;
    },
    begin() {
      begun = true;
      hud.goal('Follow the admiral’s boat');
      hud.mark(() => fleet.top, 'The admiral');
      tale.sound?.cue('call', { at: fleet.top });
    },
    update(dt, elapsed) {
      const read = input.read(), sailing = begun && !hud.reading, t = sea.time;
      if (sailing) since += dt;
      step(dt, read, sailing);
      if (sailing) fleet.update(dt, s, boat, windAt, sea, camera); else fleet.update(1e-4, s, boat, windAt, sea, camera);
      lying.update(dt, elapsed, camera);
      fishing.position.set(FISH.x, sea.heightAt(FISH.x, FISH.z), FISH.z);
      fishing.rotation.set(0.05 * Math.sin(t * 1.3), 0.6 + 0.06 * Math.sin(t * 0.13), 0.02 * Math.sin(t * 1.1 + 1), 'YZX');
      gulls.update(t, [FISH, boat, SHOAL]);
      // Whenever the sail is trimmed, they haul
      const { swing, shake } = boat.sailing, moved = Math.abs(swing - swung) / Math.max(dt, 1e-3);
      swung = swing;
      beat += (clamp(moved * 5 + shake * 0.6 + 0.22, 0, 1) - beat) * near(dt, 0.6);
      const a = -boat.helm * 0.5, r = 0.45;
      for (let i = 0; i < 2; i++) { const w = (i ? -1.02 : 1.02) - a, hand = holds.hands[i]; hand[0] = Math.abs(Math.sin(w)) * r; hand[1] = HELM[1] - me.y + Math.cos(w) * r; }
      me.first = walker.first;
      film(dt, read);
      camera.updateMatrixWorld();
      boat.update(dt, elapsed, camera, sea);
      work(boat, mouth, beat, t);
      listen(dt, t);
      if (!begun) return;
      story();
      talk(dt);
      if (!ended && s >= END) {
        ended = true;
        hud.mark(null);
        hud.goal('');
        hud.dim(1, 3);
      }
      // Days go by in the dark, until the anchor falls over the bank
      if (ended && dark < 3.2 && (dark += dt) >= 3.2) { tale.sound?.cue('anchor'); tale.next(); }
    },
    leave() {
      ended = false;
      dark = 0;
      sea.wakes.clear();
      sea.setBreeze(0);
      town.group.position.y = 0;
      walker.first = false;
    }
  };
}
