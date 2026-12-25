import { AREAS, areaById, enterArea, fetchArea, isOpen, withArea } from './bahrain-geodata.js';
import { touching, zoneAt } from './city-config.js';
import { loadLandmarkModules } from './landmark-modules.js';
import { STAGES, abandonWorld, dropWorld, keepShaders, layWorld, showWorld } from './world.js';
import { Slicer, finish } from './slices.js';

// Who gets where: which area is loaded, and how one takes over from another.
//
// There is always one present area, `here`: its streets have the traffic and the people, its buildings are solid, and all
// bindings are turned to it (js/bahrain-geodata.js). It stays until the player is in another one, also while the helicopter
// is somewhere over the country.
//
//   BY TELEPORT, "Go here" on the map or changing to somebody who is not in a loaded area: go(), behind the curtain. The old
//   area is let go completely before the new one is built.
//
//   OVER A BORDER that two areas have in common: 10 m beyond it the other one takes over. The way back is as long, so that
//   whoever drives along a border does not change areas all the time. The player keeps place, heading and speed. A phone
//   gets the curtain, as it must never hold two areas, and gets it later: 25 m beyond, but on a bridge at once. A computer
//   has built the area next door by then: it begins when the player is less than AHEAD from it, in slices of a few
//   milliseconds a frame, and shows it as soon as it is done, so that there is nothing to see at the border but the
//   traffic going home. If the player was faster, a short curtain falls for the rest. The area left behind stays until it
//   is KEEP metres away: turning round costs nothing. Where several areas meet, the one the road leads to is built, and
//   who only cuts across a corner of another one does not change into that.
//
//   IN THE HELICOPTER nothing is loaded over the country, whose stand-ins it flies over and lands on, until it is over an
//   area and lower than LOW: then as above. Computers begin when it is lower than DESCENDING and less than AHEAD away,
//   and never need the curtain: until the area is there, its stand-in is.
const CROSS = 10; // m beyond the border of the present area
const CROSS_ALONE = 25; // the same where every change means a curtain...
const CROSS_HIGH = 1; // ...and up on a bridge, which ends in the air there until the other area has come
const HIGH = 1.5; // m
const LOW = 120; // m
const DESCENDING = 300; // m
const AHEAD = 1000; // m
const KEEP = 1500; // m
const SLICE = 7; // ms a frame for the area next door...
const HASTE = 22; // ...and when the player is about to get there
const SOON = 8; // s
const CORNER = 40; // m beyond its border an area still does for who only cuts across a corner of another one...
const CUT = 4; // s ...and is out of that again so soon
const STEADY = 500; // ms on the way to one area until it counts as where one is going
const PATIENCE = 30000; // ms until an area that could not be fetched is tried again

const outside = (b, x, z) => Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));

/** The area that takes over from `here` for a player at { x, y, z }, or null */
function takesOver(here, { x, y, z }, flying, cross = CROSS) {
  if (flying && y > LOW) return null;
  const zone = zoneAt(x, z);
  return zone && zone !== here && outside(here, x, z) >= cross ? zone : null;
}

/** The area a computer had better build by now, with the metres to it, or null */
function nextDoor(here, { x, y, z }, flying) {
  if (flying && y > DESCENDING) return null;
  const doors = flying ? AREAS.zones.filter((zone) => zone !== here).map((zone) => ({ zone, metres: outside(zone, x, z) }))
    : touching(here).map(({ zone, axis, at, from, to }) => {
      const [across, along] = axis === 'x' ? [x, z] : [z, x];
      return { zone, metres: Math.hypot(across - at, Math.max(from - along, 0, along - to)) };
    });
  return doors.reduce((best, door) => (door.metres < (best?.metres ?? AHEAD) ? door : best), null);
}

/**
 * The area where somebody who goes on like this, at `going` { x, z } m/s, will be within so many seconds, with the metres to
 * it, or null: the present one. One of which they only cut across a corner does not count.
 */
function headedFor(here, { x, z }, going, seconds = SOON) {
  let way = null;
  for (let s = 0.25; s <= seconds; s += 0.25) {
    const px = x + going.x * s, pz = z + going.z * s, zone = zoneAt(px, pz);
    if (!zone) break;
    if (zone === here) way = null;
    else {
      if (zone !== way?.zone) way = { zone, metres: Math.hypot(going.x, going.z) * s };
      if (outside(here, px, pz) > CORNER) break;
    }
  }
  return way;
}

// Between two areas, behind the curtain
const NOWHERE = { id: '', area: null, update() {}, setDetail() {} };

class Travel {
  /**
   * `kit`: for layWorld(). `world`: the area the game starts in, already shown. `alone`: never hold two areas (phones).
   * `prepare(root)`: resolves when the graphics card has all it needs to draw what is below `root`. `curtain`: js/curtain.js.
   * `settled()`: resolves when the first frames are drawn. `on`: { leave(): nobody may hold on to the present area any more,
   * arrive(world, jumped): this one is the present one, colliders([world]), settle(): the player goes on where they are,
   * curtain(open), failed(area, stay): whether the area they were in is still there }.
   */
  constructor({ kit, renderer, world, alone, prepare, settled, curtain, on }) {
    Object.assign(this, { kit, renderer, here: world, alone, prepare, settled, curtain, on });
    // The area next door: { id, metres, coming: the promise of its files, slicer: that builds it, world: once it is built,
    // preparing: the promise that the graphics card has it, ready: shown }
    this.other = null;
    this.leaving = []; // steps of areas that are being let go
    this.frozen = false; // behind the curtain: time stands still
    this.way = null; // the promise of go() while it is under way
    this.refused = new Map(); // id -> when it could not be fetched
    this.bound = undefined; // the area the player is on the way to, `boundSince` when
    this.detail = null;
  }

  /** The areas that are there to be seen, the present one first */
  get worlds() {
    return this.other?.ready ? [this.here, this.other.world] : [this.here];
  }

  /** Whether frames take longer than usual because an area is on its way */
  get busy() {
    return Boolean(this.way || this.leaving.length || (this.other && !this.other.ready));
  }

  setDetail(detail) {
    this.detail = detail;
    for (const world of this.worlds) world.setDetail(detail);
  }

  update(elapsed, eye, camera) {
    for (const world of this.worlds) world.update(elapsed, eye, camera, world === this.here);
  }

  /** Every frame: what has to be fetched, built, changed or let go for a player at `position`. `speed`: m/s, `going`: the same as { x, z } */
  step(position, flying, speed = 0, going = null) {
    if (this.way) return;
    if (this.leaving.length) {
      if (this.leaving[0].next().done) this.leaving.shift();
      return;
    }
    let next = takesOver(this.here.area, position, flying, !this.alone ? CROSS : position.y > HIGH && !flying ? CROSS_HIGH : CROSS_ALONE);
    if (next && this.other?.id === next.id && this.other.ready) return this.swap();
    const driving = !flying && going && Math.hypot(going.x, going.z) > 5, { area } = this.here;
    if (next && driving && outside(area, position.x, position.z) < CORNER && headedFor(area, position, going, CUT)?.zone !== next) next = null;
    if (next && !this.isRefused(next.id)) {
      if (this.alone || !flying) return void this.go(next.id);
    }
    if (this.alone || this.other?.preparing) return;
    // Where several areas meet, the nearest one need not be the one the road leads to
    const ahead = !next && driving ? headedFor(area, position, going) : null;
    if (ahead?.zone !== this.bound) Object.assign(this, { bound: ahead?.zone, boundSince: performance.now() });
    const bound = ahead && performance.now() - this.boundSince > STEADY ? ahead : null;
    const door = next ? { zone: next, metres: 0 } : bound ?? nextDoor(area, position, flying);
    const { other } = this;
    if (other) other.metres = outside(areaById(other.id), position.x, position.z);
    const wanted = door && !this.isRefused(door.zone.id) && door.zone.id !== other?.id;
    if (wanted && (!other || next || bound || other.metres > door.metres + 300)) this.buildAhead(door.zone.id);
    else if (other && other.metres > KEEP) this.letGoOther();
    else if (other?.slicer && !other.slicer.done) this.buildOn(door && door.metres / Math.max(speed, 1) < SOON ? HASTE : SLICE);
  }

  isRefused(id) {
    return performance.now() - (this.refused.get(id) ?? -Infinity) < PATIENCE;
  }

  // ---- Next door ---------------------------------------------------------------------------------------------------

  buildAhead(id) {
    this.letGoOther();
    const other = this.other = { id, metres: 0, slicer: null, world: null, ready: false };
    other.coming = this.fetch(id).then(([files, modules]) => {
      if (this.other === other) other.slicer = this.slice(id, files, modules);
    }).catch((error) => {
      console.warn('[travel]', error);
      this.refused.set(id, performance.now());
      if (this.other === other) this.other = null;
    });
  }

  fetch(id, onProgress) {
    return Promise.all([fetchArea(id, onProgress), loadLandmarkModules(id)]);
  }

  // Everything it builds, it builds with the bindings turned to its own area, and turns them back for the running game
  slice(id, files, modules) {
    const steps = layWorld(this.kit, id, files, modules);
    return new Slicer(steps, (run) => withArea(id, run));
  }

  buildOn(ms) {
    const { other } = this, { slicer } = other;
    try {
      if (!slicer.step(ms)) return;
    } catch (error) {
      return this.giveUp(other, error);
    }
    other.world = slicer.value;
    console.info(`[travel] ${other.id} is built: ${Math.round(slicer.spent)} ms in slices, the longest ${Math.round(slicer.longest)} ms (${slicer.longestIn})`);
    if (this.detail) other.world.setDetail(this.detail);
    // (until that is done it can't be let go)
    other.preparing = this.prepare(other.world.root).then(() => {
      other.preparing = null;
      showWorld(this.kit, other.world);
      other.ready = true;
      this.on.colliders(this.worlds);
    }).catch((error) => {
      other.preparing = null;
      this.giveUp(other, error);
    });
  }

  giveUp(other, error) {
    console.error('[travel]', error);
    this.refused.set(other.id, performance.now());
    if (this.other === other) this.letGoOther();
  }

  letGoOther() {
    const { other } = this;
    this.other = null;
    if (!other) return;
    if (other.world) this.letGo(other.world);
    else if (isOpen(other.id)) abandonWorld(other.id);
    if (other.ready) this.on.colliders(this.worlds);
  }

  letGo(world) {
    keepShaders(this.renderer);
    const steps = dropWorld(this.kit, world);
    if (!steps.next().done) this.leaving.push(steps);
  }

  /** The area next door becomes the present one, and the other way round */
  swap() {
    const start = performance.now(), { here, other } = this;
    enterArea(other.id);
    this.here = other.world;
    this.other = { id: here.id, metres: 0, slicer: null, world: here, ready: true };
    this.on.arrive(this.here, false);
    this.on.colliders(this.worlds);
    console.info(`[travel] ${here.id} -> ${this.here.id} in ${Math.round(performance.now() - start)} ms`);
  }

  // ---- Behind the curtain ------------------------------------------------------------------------------------------

  /**
   * To another area, behind the curtain. `place()` then puts the player where they want to be; without it they go on where
   * they are. Resolves to whether it worked: without a connection the player stays in the area they are in.
   */
  go(id, place = null) {
    this.way ??= this.travel(id, place).finally(() => { this.way = null; });
    return this.way;
  }

  async travel(id, place) {
    const area = areaById(id), started = performance.now();
    if (id === this.here.id) {
      place?.();
      return true;
    }
    this.frozen = true;
    this.on.curtain(false);
    this.curtain.show(area.name);
    try {
      await this.other?.preparing;
      let { other } = this;
      if (other?.id !== id) {
        this.letGoOther();
        other = null;
      }
      // First fetch it, while there is a way back
      const PACKED = 0.12, BUILT = 0.86;
      let files = null, modules = null;
      if (other) await other.coming;
      else [files, modules] = await this.fetch(id, (share) => this.curtain.progress(share * PACKED));
      if (other && this.other !== other) throw new Error('It could not be fetched');

      // Then let go of the old area, all of it, so that there is room
      this.other = null;
      this.on.leave();
      this.letGo(this.here);
      this.here = NOWHERE;
      for (const steps of this.leaving) finish(steps);
      this.leaving.length = 0;
      await this.breathe(this.alone ? 250 : 0);

      // Then build, with a few frames a second for the bar. (Next door may be built already: always if one has come from there)
      const slicer = other?.world ? null : other?.slicer ?? this.slice(id, files, modules);
      files = modules = null;
      const names = Object.keys(STAGES);
      while (slicer && !slicer.step(90)) {
        const at = names.indexOf(slicer.said), before = names.slice(0, at).reduce((sum, name) => sum + STAGES[name].share, 0);
        this.curtain.progress(PACKED + (BUILT - PACKED) * before, STAGES[slicer.said]?.says);
        await this.breathe();
      }
      const world = other?.world ?? slicer.value;
      enterArea(id);
      this.here = world;
      if (this.detail) world.setDetail(this.detail);
      this.curtain.progress(BUILT, 'Handing it to the graphics card...');
      if (!other?.ready) {
        await this.prepare(world.root);
        showWorld(this.kit, world);
      }
      this.on.arrive(world, true);
      this.on.colliders(this.worlds);
      (place || this.on.settle)();
      this.curtain.progress(0.97, 'Almost there...');
      this.frozen = false; // the first frames are drawn behind it
      await this.settled();
      this.curtain.progress(1);
      console.info(`[travel] to ${id} in ${Math.round(performance.now() - started)} ms`);
      return true;
    } catch (error) {
      console.error('[travel]', error);
      // (once the old area is gone there is no way back: whoever runs the game has to start it again)
      this.refused.set(id, performance.now());
      this.on.failed(area, isOpen(this.here.id), error);
      return false;
    } finally {
      this.frozen = false;
      this.curtain.hide();
      this.on.curtain(true);
    }
  }

  /** Lets the page draw, and what is no longer needed be collected */
  breathe(ms = 0) {
    return new Promise((resolve) => {
      const timeout = setTimeout(resolve, 120 + ms); // (a hidden page gets no frames)
      requestAnimationFrame(() => {
        clearTimeout(timeout);
        setTimeout(resolve, ms);
      });
    });
  }
}

export { Travel, takesOver, nextDoor, headedFor, CROSS, CROSS_ALONE, LOW, DESCENDING, AHEAD, KEEP };
