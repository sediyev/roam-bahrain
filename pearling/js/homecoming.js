import * as THREE from 'three/webgpu';
import { Rig, Sailing, Sails } from './vessel.js';
import { BOATS, RIGS, YARD_SLING, flagPole, sailingGeometry, yardGeometry, yardSag } from './boats.js';
import { Trail } from './sea.js';
import { smooth } from './land.js';
import { PHONE } from './stage.js';
import { mulberry32 } from './engine/random.js';

// The boats of a fleet that comes home: each sails in along a line of its own, lets its yard down when it is close, glides on and comes to
// rest where its keel touches the sand. Bearings as in vessel.js: 0 = +x, PI / 2 = +z

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), near = (dt, s) => 1 - Math.exp(-dt / s);
const CLOSE_BY = PHONE ? 34 : 60; // m, to where they have their planks, ropes and men in full
const WIND = { from: -1.75, speed: 0.62 }; // the last of the north wind of the day, over their left side
const _m = new THREE.Matrix4(), _n = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _e = new THREE.Euler();
const _flat = new THREE.Vector3(), _at = new THREE.Vector3();

/** The yard comes down onto the boat, k of the way (0 .. 1), and turns level as it does; the cloth falls together under it */
function lower(rig, k) {
  if (k <= 0) return;
  const { side, way, up, sling, spec } = rig, { yard } = spec;
  _flat.set(side.z * 0.99, 0.06, -side.x * 0.99);
  way.lerp(_flat, smooth(0.25, 1, k)).normalize();
  up.crossVectors(side, way);
  sling.y = lerp(sling.y, spec.foot[1] + 2.05, k);
  const on = (q, out) => out.copy(sling).addScaledVector(way, (YARD_SLING - q) * yard).addScaledVector(up, yardSag(q, yard));
  on(0.02, rig.head);
  on(0.96, rig.peak);
  // (gathered up under the yard, a bundle of it hangs down on the lee side)
  const drop = lerp(1, 0.34, k);
  rig.tack.lerp(_at.copy(rig.head).addScaledVector(up, -drop), smooth(0.3, 1, k));
  rig.clew.lerp(_at.copy(rig.peak).addScaledVector(up, -drop * 0.8), smooth(0.3, 1, k));
  rig.width = rig.tack.distanceTo(rig.clew);
  rig.belly = lerp(rig.belly, Math.sign(rig.belly || 1) * 0.16, k);
  rig.matrix.makeBasis(way, up, side).setPosition(sling);
}

/**
 * list: [{ type, x, z, turn (where it comes to rest, and how its bow points then), out (m it still has to go), bend (m to the side it comes from), flag,
 * wait (m from its place at which it waits until `free`) }]
 */
export class Homecoming {
  constructor(list, material) {
    this.group = new THREE.Group();
    const rand = mulberry32(812), mesh = (geometry, count, name, shadows = false) => {
      const m = new THREE.InstancedMesh(geometry, material, count);
      Object.assign(m, { name, frustumCulled: false, castShadow: shadows, receiveShadow: true });
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
      return m;
    };
    this.boats = list.map((b) => {
      const size = b.size ?? 0.95 + rand() * 0.1, { length, beam } = BOATS[b.type];
      return {
        speed: 3.2, bend: 0, wait: 0, free: false, ...b, size, home: { x: b.x, z: b.z }, left: b.out, all: b.out, phase: rand() * 6.28, down: 0, heave: 0, roll: 0, away: 1e3, sailing: new Sailing(),
        rigs: RIGS[b.type].map((spec) => new Rig(spec, { reach: 0.9 + rand() * 0.04 })), seeds: [Math.floor(rand() * 40), Math.floor(rand() * 40)],
        trail: new Trail({ length: length * size, beam }), matrix: new THREE.Matrix4(), long: length * size, wide: beam * size
      };
    });
    this.hulls = {};
    for (const type of new Set(list.map((b) => b.type))) {
      const { near: fine, far } = sailingGeometry(type), n = list.filter((b) => b.type === type).length;
      this.hulls[type] = [mesh(fine, n, type, true), mesh(far, n, `${type}Far`)];
    }
    const sails = this.boats.reduce((sum, b) => sum + b.rigs.length, 0);
    this.yards = mesh(yardGeometry(14.6, false), sails, 'Yards');
    this.sails = new Sails(sails + 1, 16, 8, { shadows: false });
    this.group.add(this.sails.mesh);
    this.pole = new THREE.Mesh(flagPole(), material);
    Object.assign(this.pole, { matrixAutoUpdate: false, frustumCulled: false }); // (or its shaders would be built only when the boat with the flag comes into the picture)
    this.group.add(this.pole);
    this.since = 1;
    this.blow = new THREE.Vector3(0.3, 0, 0.95);
    for (const b of this.boats) { this.place(b); for (let i = 0; i < 60; i++) b.sailing.update(0.1, wrap(WIND.from - b.turn), WIND.speed); b.trail.run(b.x, b.z, b.turn, b.speed); }
  }

  /** Where it is with so many metres left to go: straight in at the end, from further to the side the further out */
  place(b) {
    const c = Math.cos(b.home.turn ?? (b.home.turn = b.turn)), e = Math.sin(b.home.turn), k = b.left / Math.max(b.all, 1), aside = b.bend * k * k, slope = 2 * b.bend * k / Math.max(b.all, 1);
    b.x = b.home.x - c * b.left - e * aside;
    b.z = b.home.z - e * b.left + c * aside;
    b.turn = b.home.turn - Math.atan(slope);
  }

  /** A place on a boat, `ahead` of amidships, `aside` to starboard and `up` from the water, in the world */
  spot(b, ahead, aside, up, out = new THREE.Vector3()) { return out.set(ahead, up, aside).applyMatrix4(b.matrix); }

  update(dt, sea, camera) {
    const { hulls, boats } = this, t = sea.time;
    let k = 0;
    for (const type in hulls) hulls[type][0].count = hulls[type][1].count = 0;
    for (const b of boats) {
      // Until those on the shore are ready for it, it comes no nearer than `wait`, and slows down on the way there so that nobody notices
      const room = b.free ? 1e3 : b.left - b.wait, close = Math.max(0, b.left), glide = 0.42 + close * 0.12;
      const want = b.left <= 0.02 ? 0 : Math.min(b.free && !b.pace ? 5.6 : b.pace ?? 3.7, glide, 0.2 + Math.max(0, room) * 0.055);
      b.speed += (want - b.speed) * near(dt, b.left < 1 ? 0.3 : 1.6);
      b.left = Math.max(0, b.left - b.speed * dt);
      this.place(b);
      b.down += (smooth(44, 17, b.left) - b.down) * near(dt, 0.8);
      b.sailing.update(dt, wrap(WIND.from - b.turn), WIND.speed * (1 - b.down));
      const c = Math.cos(b.turn), e = Math.sin(b.turn), afloat = b.left > 0.3 ? 1 : 0.35, kk = near(dt, 0.5);
      const heel = b.sailing.lee * WIND.speed ** 2 * 0.14 * (1 - b.down);
      b.heave += (afloat * (0.03 * Math.sin(t * 1.2 + b.phase) + 0.015 * Math.sin(t * 2.1)) - b.heave) * kk;
      b.roll += (heel + afloat * 0.022 * Math.sin(t * 1.25 + b.phase * 2) - b.roll) * kk;
      b.trail.at(b.x, b.z, b.turn, b.speed);
      b.matrix.compose(_p.set(b.x, b.heave + (b.left < 3 ? 0.05 * (1 - b.left / 3) : 0), b.z), _q.setFromEuler(_e.set(b.roll, -b.turn, afloat * 0.01 * Math.sin(t * 1.5 + b.phase), 'YZX')), _s.setScalar(b.size));
      b.away = Math.hypot(b.x - camera.position.x, b.z - camera.position.z);
      const hull = hulls[b.type][b.away < CLOSE_BY ? 0 : 1];
      hull.setMatrixAt(hull.count++, b.matrix);
      b.rigs.forEach((rig, i) => {
        // (lowered, the yard is swung round until it lies along the boat)
        rig.set(lerp(b.sailing.swing * (i ? 0.93 : 1), 0.1 * b.sailing.lee, smooth(0.35, 0.95, b.down)), b.sailing.full * (1 - b.down * 0.8));
        lower(rig, clamp(b.down * 1.15 - i * 0.1));
        const long = rig.spec.yard / 14.6;
        this.yards.setMatrixAt(k, _m.multiplyMatrices(b.matrix, rig.matrix).scale(_s.set(long, Math.max(0.8, long), Math.max(0.8, long))));
        this.sails.sail(k++, rig, { shake: b.sailing.shake * (1 - b.down) + 0.5 * b.down * (1 - b.down), fresh: WIND.speed * (1 - b.down * 0.8), seed: b.seeds[i], matrix: b.matrix });
      });
      if (!b.flag) continue;
      _m.copy(b.matrix).multiply(_n.makeTranslation(-6.9, 2.6, 0.7));
      this.pole.matrix.copy(_m).scale(_s.set(1.6, 1.75, 1.6));
      this.pole.matrixWorldNeedsUpdate = true;
      const fx = -Math.cos(WIND.from) * 4 - c * b.speed, fz = -Math.sin(WIND.from) * 4 - e * b.speed, l = Math.hypot(fx, fz) || 1;
      this.blow.lerp(_p.set((fx * c + fz * e) / l, 0, (-fx * e + fz * c) / l), near(dt, 0.6)).normalize();
      this.sails.flag(this.yards.count, _s.set(0, 5.3, 0), this.blow, 3.1, 1.75, { limp: 0.3, seed: 5, matrix: _m });
    }
    if ((this.since += dt) > 0.7) {
      this.since = 0;
      [...boats].sort((a, b) => a.away - b.away).forEach((b, i) => { if (i < (PHONE ? 3 : 5) && b.away < 90 && b.speed > 0.4) sea.wakes.add(b.trail); else sea.wakes.delete(b.trail); });
    }
    for (const type in hulls) for (const h of hulls[type]) { h.visible = h.count > 0; h.instanceMatrix.needsUpdate = true; }
    this.yards.instanceMatrix.needsUpdate = true;
  }
}
