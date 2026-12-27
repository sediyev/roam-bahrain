import * as THREE from 'three/webgpu';

// Where one can walk, and the walker's controls and camera

const RADIUS = 0.3, CELL = 8, REACH = 110;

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

const KEYS = { KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };

/** Walking with keys, mouse and touch. heightAt(x, z): the ground; body: a PersonRig that is seen from behind, or null */
class Walker {
  constructor(element, camera, obstacles, heightAt, { x, z, facing }) {
    Object.assign(this, { camera, obstacles, heightAt, x, z, yaw: facing, pitch: -0.04, y: heightAt(x, z), speed: 0, first: false, boom: 2.6 });
    this.heading = facing;
    this.held = new Set();
    this.stick = null; // a thumb on the left half of a touch screen: { id, x0, y0, x, y }
    this.look = null;
    this.eye = new THREE.Vector3();
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyV' && !e.repeat) this.first = !this.first;
      if (KEYS[e.code]) e.preventDefault();
      this.held.add(e.code);
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.held.clear());
    element.style.touchAction = 'none';
    element.addEventListener('pointerdown', (e) => {
      element.setPointerCapture(e.pointerId);
      if (e.pointerType !== 'mouse' && e.clientX < innerWidth * 0.45 && !this.stick) this.stick = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
      else if (!this.look) this.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    element.addEventListener('pointermove', (e) => {
      if (this.stick?.id === e.pointerId) { this.stick.x = e.clientX; this.stick.y = e.clientY; }
      if (this.look?.id === e.pointerId) {
        const k = e.pointerType === 'mouse' ? 0.0032 : 0.0052;
        this.turn((e.clientX - this.look.x) * k, (e.clientY - this.look.y) * k);
        this.look.x = e.clientX;
        this.look.y = e.clientY;
      }
    });
    const up = (e) => {
      if (this.stick?.id === e.pointerId) this.stick = null;
      if (this.look?.id === e.pointerId) this.look = null;
    };
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
  }

  turn(right, down) {
    this.yaw -= right;
    this.pitch = Math.min(0.9, Math.max(-1.1, this.pitch - down));
  }

  update(dt) {
    let side = 0, ahead = 0;
    for (const code of this.held) if (KEYS[code]) { side += KEYS[code][0]; ahead += KEYS[code][1]; }
    if (this.stick) {
      side += Math.min(1, Math.max(-1, (this.stick.x - this.stick.x0) / 55));
      ahead += Math.min(1, Math.max(-1, (this.stick.y0 - this.stick.y) / 55));
    }
    const l = Math.hypot(side, ahead), pace = Math.min(1, l) * (this.held.has('ShiftLeft') || this.held.has('ShiftRight') ? 3.4 : 1.55);
    this.speed += (pace - this.speed) * (1 - Math.exp(-dt / 0.12));
    if (l > 0.05) this.heading = this.yaw + Math.atan2(-side, ahead);
    if (this.speed > 0.02) {
      const p = { x: this.x + Math.sin(this.heading) * this.speed * dt, z: this.z + Math.cos(this.heading) * this.speed * dt };
      this.obstacles.push(p, this.y);
      // No deeper than the thighs, and no farther along the shore than the houses are solid
      if (this.heightAt(p.x, p.z) > -0.65 && Math.abs(p.z) < REACH) { this.x = p.x; this.z = p.z; }
    }
    this.y += (this.heightAt(this.x, this.z) - this.y) * (1 - Math.exp(-dt / 0.08));
    this.place(dt);
  }

  /** Behind the shoulder, or out of the walker's own eyes; closer where a wall is in the way */
  place(dt) {
    const c = Math.cos(this.pitch), dx = Math.sin(this.yaw) * c, dy = Math.sin(this.pitch), dz = Math.cos(this.yaw) * c;
    const ex = this.x, ey = this.y + 1.62, ez = this.z;
    if (this.first) this.eye.set(ex, ey, ez);
    else {
      const sx = ex - Math.cos(this.yaw) * 0.42, sz = ez + Math.sin(this.yaw) * 0.42;
      const far = this.obstacles.reach(sx, ey + 0.06, sz, -dx, -dy, -dz, 2.6);
      this.boom += (far - this.boom) * (far < this.boom ? 1 : 1 - Math.exp(-dt / 0.35));
      this.eye.set(sx - dx * this.boom, Math.max(ey + 0.06 - dy * this.boom, this.heightAt(sx - dx * this.boom, sz - dz * this.boom) + 0.25), sz - dz * this.boom);
    }
    this.camera.position.copy(this.eye);
    this.camera.lookAt(this.eye.x + dx, this.eye.y + dy, this.eye.z + dz);
  }
}

export { Obstacles, Walker };
