import * as THREE from 'three/webgpu';

// Where one can walk, and the walker's controls and camera

const RADIUS = 0.3, CELL = 8;

/** Keeps a walker out of colliders ({ minX .. maxZ, minY, maxY, polygon: { outer } } as shapes.js makes them) */
class Obstacles {
  constructor(colliders) {
    this.cells = new Map();
    for (const c of colliders) {
      for (let i = Math.floor((c.minX - 1) / CELL); i <= Math.floor((c.maxX + 1) / CELL); i++) {
        for (let j = Math.floor((c.minZ - 1) / CELL); j <= Math.floor((c.maxZ + 1) / CELL); j++) {
          const key = `${i},${j}`;
          if (!this.cells.has(key)) this.cells.set(key, []);
          this.cells.get(key).push(c);
        }
      }
    }
  }

  at(x, z) { return this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) || []; }

  /** Pushes the point p { x, z } out of what stands between heights y .. y + 1.7 */
  push(p, y, radius = RADIUS) {
    for (let turn = 0; turn < 3; turn++) {
      let moved = false;
      for (const c of this.at(p.x, p.z)) {
        if (c.minY > y + 1.7 || c.maxY < y + 0.35) continue;
        if (p.x < c.minX - radius || p.x > c.maxX + radius || p.z < c.minZ - radius || p.z > c.maxZ + radius) continue;
        const ring = c.polygon.outer;
        let best = Infinity, bx = 0, bz = 0, inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const a = ring[j], b = ring[i], dx = b.x - a.x, dz = b.z - a.z;
          const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
          const qx = a.x + dx * t, qz = a.z + dz * t, d = (qx - p.x) ** 2 + (qz - p.z) ** 2;
          if (d < best) { best = d; bx = qx; bz = qz; }
          if ((a.z > p.z) !== (b.z > p.z) && p.x < dx * (p.z - a.z) / dz + a.x) inside = !inside;
        }
        const d = Math.sqrt(best) || 1e-4;
        if (!inside && d >= radius) continue;
        const s = inside ? (d + radius) / d : (d - radius) / d;
        p.x += (bx - p.x) * s;
        p.z += (bz - p.z) * s;
        moved = true;
      }
      if (!moved) return;
    }
  }

  /** How far one sees from (x, y, z) along (dx, dy, dz), at most `far` metres */
  reach(x, y, z, dx, dy, dz, far, radius = 0.18) {
    for (let t = 0.3; t < far; t += 0.12) {
      const px = x + dx * t, py = y + dy * t, pz = z + dz * t;
      for (const c of this.at(px, pz)) {
        if (py < c.minY || py > c.maxY || px < c.minX - radius || px > c.maxX + radius || pz < c.minZ - radius || pz > c.maxZ + radius) continue;
        const p = { x: px, z: pz };
        const ring = c.polygon.outer;
        let inside = false, near = Infinity;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const a = ring[j], b = ring[i], ex = b.x - a.x, ez = b.z - a.z;
          const s = Math.min(1, Math.max(0, ((p.x - a.x) * ex + (p.z - a.z) * ez) / (ex * ex + ez * ez || 1)));
          near = Math.min(near, (a.x + ex * s - p.x) ** 2 + (a.z + ez * s - p.z) ** 2);
          if ((a.z > p.z) !== (b.z > p.z) && p.x < ex * (p.z - a.z) / ez + a.x) inside = !inside;
        }
        if (inside || near < radius * radius) return Math.max(0.3, t - 0.12);
      }
    }
    return far;
  }
}

/** How much a push to the side turns the view: a thumb that goes up a little crookedly means straight ahead */
const bend = (side) => Math.sign(side) * Math.max(0, Math.abs(side) - 0.25) / 0.75;

/**
 * Walking or riding, seen from behind the shoulder or out of one's own eyes. heightAt(x, z): the ground; may(x, z): whether one can
 * go there at all (deep water, the end of what is built).
 *
 * mount: null, or the animal one sits on (mounts.js): { radius, eye, boom, walk, trot, run (m/s), turn (rad/s), place(dt, walker): puts
 * it where the walker is, seat(dt, rig): sits the rider on it }
 */
class Walker {
  constructor(camera) {
    Object.assign(this, { camera, input: null, obstacles: new Obstacles([]), heightAt: () => 0, may: () => true, x: 0, z: 0, y: 0, yaw: 0, heading: 0, pitch: -0.04, speed: 0, first: false, boom: 2.6, mount: null });
    this.own = null; // the animal that waits for him, or that he sits on
    this.auto = null; // () => { x, z }: goes there by itself until somebody steers
    this.open = true; // room for a gallop
    this.calm = 9; // s since the view was turned by hand
    this.eye = new THREE.Vector3();
  }

  /** Puts the walker into a place: { colliders, heightAt, may, start: { x, z, facing } } */
  enter({ colliders = [], heightAt, may = () => true, start }) {
    this.obstacles = new Obstacles(colliders);
    Object.assign(this, { heightAt, may, x: start.x, z: start.z, yaw: start.facing, heading: start.facing, pitch: -0.04, y: heightAt(start.x, start.z), speed: 0, auto: null, open: true, calm: 9 });
  }

  update(dt) {
    const { side, ahead, hurry, right, down } = this.input.read(), { mount } = this;
    let l = Math.min(1, Math.hypot(side, ahead)), aim = null;
    this.yaw -= right;
    this.pitch = Math.min(0.9, Math.max(-1.1, this.pitch - down));
    this.calm = right || down || this.input.finger ? 0 : this.calm + dt;
    if (l > 0.15) this.auto = null;
    if (this.auto) {
      const p = this.auto(), far = p ? Math.hypot(p.x - this.x, p.z - this.z) : 0;
      this.stuck = this.speed < 0.3 ? this.stuck + dt : 0;
      if (far < 1 || this.stuck > 3) this.auto = null; else { l = 1; aim = Math.atan2(p.x - this.x, p.z - this.z); }
    } else this.stuck = 0;
    // An animal walks, trots, and gallops where there is room. Half a push is enough: nobody should creep because he pushes gently
    const pace = mount ? (l < 0.12 ? 0 : hurry || (l > 0.45 && this.open) ? mount.run : l > 0.3 ? mount.trot : mount.walk) : l * (hurry ? 3.6 : 2.3);
    this.speed += (pace - this.speed) * (1 - Math.exp(-dt / (mount ? (pace < this.speed ? 0.4 : 0.7) : 0.12)));
    if (l > 0.05) {
      const to = aim ?? this.yaw + Math.atan2(-side, ahead);
      if (mount) {
        // An animal comes round in a bend, and the rider's view follows it
        const off = Math.atan2(Math.sin(to - this.heading), Math.cos(to - this.heading)), step = Math.sign(off) * Math.min(Math.abs(off), mount.turn * dt);
        this.heading += step;
        this.speed *= 1 - Math.min(1, Math.abs(off) / 2.5) * Math.min(1, dt * 2.2);
      } else this.heading = aim === null ? to : this.heading + Math.atan2(Math.sin(to - this.heading), Math.cos(to - this.heading)) * (1 - Math.exp(-dt / 0.15));
      // The view comes round by itself, so that one thumb is enough; whoever turns it with the other has it for himself
      if (this.calm > 0.6) {
        if (aim !== null) this.yaw += Math.atan2(Math.sin(this.heading - this.yaw), Math.cos(this.heading - this.yaw)) * (1 - Math.exp(-dt / 0.7));
        else if (ahead > -0.4) this.yaw -= bend(side) * 1.35 * dt;
        if (this.calm > 1.5) this.pitch += (-0.06 - this.pitch) * (1 - Math.exp(-dt / 1.6));
      }
    }
    if (this.speed > 0.02) {
      const p = { x: this.x + Math.sin(this.heading) * this.speed * dt, z: this.z + Math.cos(this.heading) * this.speed * dt };
      this.obstacles.push(p, this.y, mount?.radius);
      if (this.may(p.x, p.z)) { this.x = p.x; this.z = p.z; } else this.speed *= Math.exp(-dt / 0.1);
    }
    this.y += (this.heightAt(this.x, this.z) - this.y) * (1 - Math.exp(-dt / 0.08));
    mount?.place(dt, this);
    this.place(dt);
  }

  /** Onto the animal, and off it on the left, as one does; it stays where it is */
  getOn(animal = this.own) {
    this.mount = this.own = animal;
    Object.assign(this, { x: animal.x, z: animal.z, heading: animal.heading, yaw: animal.heading, speed: 0, auto: null });
  }

  getDown() {
    this.mount = null;
    this.speed = 0;
    this.auto = null;
    this.x += Math.cos(this.heading) * 0.75;
    this.z -= Math.sin(this.heading) * 0.75;
  }

  /** Behind the shoulder, or out of the walker's own eyes; closer where a wall is in the way */
  place(dt) {
    const c = Math.cos(this.pitch), dx = Math.sin(this.yaw) * c, dy = Math.sin(this.pitch), dz = Math.cos(this.yaw) * c, { mount } = this;
    const ex = this.x, ey = this.y + (mount?.eye ?? 1.62), ez = this.z, back = mount?.boom ?? 2.6;
    if (this.first) this.eye.set(ex, ey, ez);
    else {
      const sx = ex - Math.cos(this.yaw) * 0.42, sz = ez + Math.sin(this.yaw) * 0.42;
      const far = this.obstacles.reach(sx, ey + 0.06, sz, -dx, -dy, -dz, back);
      this.boom += (far - this.boom) * (far < this.boom ? 1 : 1 - Math.exp(-dt / 0.35));
      this.eye.set(sx - dx * this.boom, Math.max(ey + 0.06 - dy * this.boom, this.heightAt(sx - dx * this.boom, sz - dz * this.boom) + 0.25), sz - dz * this.boom);
    }
    this.camera.position.copy(this.eye);
    this.camera.lookAt(this.eye.x + dx, this.eye.y + dy, this.eye.z + dz);
  }
}

export { Obstacles, Walker };
