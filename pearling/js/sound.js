import { CATALOGUE, render } from './engine/synth-catalogue.js';
import { inland } from './land.js';
import { lane } from './lane.js';

// All one hears. Nothing is recorded: what the waves, the voices, the hooves and the shells sound like is worked out in js/engine/synth*.js, in a worker
// beside the picture, once for each chapter. This file mixes it: what goes on (set), what happens once (cue), where it comes from, and what belongs to a
// place without anybody asking for it: the surf along the shore, steps and hooves, the wind.
//
//   set(name, level, { at })      sea water wind sail creak souq gulls song women fire oars under heart; also waders (the birds of the wet sand) and bustle (the small noises of
//                                 a souq). heart takes { phase, rate } too: where in its beat (0 .. 1, the beat at 0.12) a picture's pulse is, and beats a second
//   cue(name, { at, strength })   step hoof splash dive surface breath bubbles rope anchor knife open shell pearl cloth coin page thumb call bray snort drum thud hiss catch shout grains ting horn;
//                                 also clap jar gull wader oar creak, and step takes { on: 'sand' | 'wood' | 'water' }

const TAU = Math.PI * 2, STROKE = TAU / 2.6; // s from pull to pull of the song: the crew under sail moves by the same clock (chapters/sail.js)
const OPEN = 18000; // Hz: a filter that lets everything through
const MOST = 58; // live nodes at any time; a small sound more than that is left out
const clamp = (v, a = 0, b = 1) => (v > b ? b : v > a ? v : a), lerp = (a, b, t) => a + (b - a) * t, ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };

// What goes on. loop: which one; loud: at level 1; bend: how the loudness follows the level; heads: how many read the loop (two, each at its own pace, never
// meet the same way again, and make it wide); near: from how many metres on it grows fainter; dull: with a filter, and open to how many Hz close by; wide:
// how far to the side it may be heard; wet: in the water, not in the air
const BEDS = {
  sea: { loop: 'surf', loud: 0.95, bend: 1, heads: 2, near: 12, dull: 9000, wide: 0.7 },
  lap: { loop: 'lap', loud: 0.95, bend: 0.8, heads: 2, near: 6 },
  run: { loop: 'run', loud: 0.62, bend: 1.2, heads: 2 },
  wind: { loop: 'wind', loud: 1.15, bend: 1.1, heads: 2 },
  rigging: { loop: 'rigging', loud: 0.85, bend: 1.15, heads: 2 },
  sail: { loop: 'flap', loud: 0.75, bend: 1.1, heads: 1, near: 7, wide: 0.5 },
  souq: { loop: 'crowd', loud: 0.9, bend: 0.9, heads: 2, near: 7, dull: 5200, wide: 0.8 },
  song: { loop: 'drone', loud: 0.55, bend: 0.8, heads: 1, near: 8, wide: 0.6 },
  women: { loop: 'women', loud: 0.62, bend: 0.8, heads: 1, near: 9, wide: 0.7 },
  lullaby: { loop: 'lullaby', loud: 0.6, bend: 0.8, heads: 1, near: 7, dull: 3200, wide: 0.4 },
  fire: { loop: 'fire', loud: 0.6, bend: 1, heads: 2, near: 2.5, wide: 0.6 },
  under: { loop: 'under', loud: 0.3, bend: 1, heads: 1, wet: true },
  well: { loop: 'well', loud: 0.55, bend: 1, heads: 1, near: 3, wet: true },
  stream: { loop: 'stream', loud: 0.8, bend: 1, heads: 1, near: 3 }
};
// What happens once: how loud, from how many metres on it grows fainter, how much its pitch may differ from time to time, and s before the next of its kind
const SHOTS = {
  step: [0.34, 3, 0.07], stepWood: [0.4, 3, 0.05], stepWater: [0.42, 3, 0.08], hoof: [0.5, 5, 0.06, 0], hoofWet: [0.5, 5, 0.06, 0], hoofWater: [0.52, 5, 0.07, 0], splash: [0.45, 5, 0.12, 0.42], dive: [0.62, 9, 0.04, 1],
  surface: [0.52, 9, 0.02, 2], breath: [0.36, 9, 0.04, 1], bubbles: [0.42, 4, 0.12, 0.25], rope: [0.4, 4, 0.1, 0.2], anchor: [0.85, 9, 0.04, 2], knife: [0.24, 2, 0.08, 0.12], open: [0.34, 2, 0.08, 0.1], shell: [0.32, 2.5, 0.12, 0.07],
  pearl: [0.32, 2, 0.05, 0.1], cloth: [0.42, 3, 0.1, 0.2], coin: [0.24, 2.5, 0.05, 0.1], page: [0.4, 2.5, 0.06, 0.2], thumb: [0.6, 2, 0.05, 0.2], call: [0.75, 16, 0.07, 0.6], bray: [0.75, 9, 0.05, 5], snort: [0.6, 4, 0.08, 0.5],
  blow: [0.7, 5, 0.06, 0.3], grain: [0.4, 2, 0.06, 0.2], pour: [0.5, 4, 0.04, 1], hiss: [0.5, 3, 0.1, 0.25], catch: [0.6, 3, 0.05, 0.5], shout: [0.75, 7, 0.04, 1],
  drum: [0.36, 7, 0.02, 0], jar: [0.42, 7, 0.02], clap: [0.3, 7, 0.05, 0], thud: [0.5, 5, 0.1, 0.1], gulls: [0.8, 14, 0.07, 0.3], wader: [0.6, 14, 0.06, 0.3], creak: [0.42, 5, 0.16, 0.2], oar: [0.55, 5, 0.07, 0.5], heart: [0.75, 9, 0.01, 0], leader: [0.62, 8, 0, 3],
  grains: [0.34, 2, 0.06, 0.08], ting: [0.3, 2, 0.04, 0.1], horn: [0.4, 40, 0.01, 4]
};
const FIRST = new Set(['surface', 'dive', 'breath', 'anchor', 'open', 'pearl', 'heart', 'bray', 'page', 'thumb', 'coin']); // (left out last of all)
const OWN = new Set(['step', 'stepWood', 'stepWater', 'hoof', 'hoofWet', 'hoofWater', 'clap']); // (a gap in these would be heard)
const INSIDE = new Set(['surface', 'dive', 'breath', 'heart']); // heard as well with the ears under water
const RARE = new Set(['bray', 'call', 'leader', 'anchor']); // (their first kind is enough to begin with)

// What each chapter needs, first what is heard first; what is there of itself until the chapter sets it otherwise; and how much louder a quiet one is played
const SONG = ['drone', 'clap', 'jar', 'drum'];
const SCENES = {
  souq: { needs: ['wind', 'surf', 'crowd', 'step', 'hoof', 'gulls', 'hoofWet', 'hoofWater', 'stepWater', 'snort', 'call', 'thud', 'coin', 'page', 'thumb', 'cloth', 'bray'], stands: { wind: 0.16, gulls: 0.4, bustle: 0.6 } },
  crossing: { loud: 1.2, needs: ['wind', 'hoofWet', 'hoofWater', 'hoof', 'surf', 'splash', 'lap', 'wader', 'gulls', 'stepWater', 'step', ...SONG, 'snort', 'bray', 'call', 'thud'], stands: { wind: 0.3, gulls: 0.35, waders: 0.6 } },
  sail: { needs: ['rigging', 'run', 'lap', 'creak', ...SONG, 'gulls', 'flap', 'rope', 'call', 'cloth', 'thud', 'stepWood', 'anchor'], stands: { wind: 0.4, water: 0.6, creak: 0.3, gulls: 0.3 } },
  bank: { loud: 1.9, needs: ['lap', 'rigging', 'creak', 'drone', 'clap', 'breath', 'dive', 'under', 'bubbles', 'heart', 'surface', 'rope', 'shell', 'gulls', 'splash', 'jar', 'drum'], stands: { wind: 0.14, water: 0.3, creak: 0.3, gulls: 0.12 } },
  shells: { loud: 1.75, needs: ['lap', 'creak', 'knife', 'open', 'shell', 'rigging', 'gulls', 'pearl', 'crowd', 'stepWood', 'call'], stands: { wind: 0.12, water: 0.25, creak: 0.3, gulls: 0.25 } },
  spring: { loud: 1.45, needs: ['lap', 'rigging', 'creak', 'jar', 'gulls', 'breath', 'dive', 'under', 'bubbles', 'well', 'heart', 'surface', 'rope', 'splash', 'cloth', 'blow', 'stream'], stands: { wind: 0.14, water: 0.3, creak: 0.3, gulls: 0.2 } },
  women: { loud: 1.95, needs: ['wind', 'grain', 'lap', 'gulls', 'wader', 'pour', 'stepWater', 'splash', 'fire', 'hiss', 'cloth', 'coin', 'crowd', 'lullaby'], stands: { wind: 0.08, gulls: 0.12 } },
  home: { loud: 0.95, needs: ['surf', 'shout', 'step', 'women', 'fire', 'catch', 'hiss', 'cloth', 'stepWater', ...SONG, 'splash', 'gulls', 'call', 'wind'], stands: { wind: 0.12, gulls: 0.25 } },
  sale: { loud: 1.65, needs: ['wind', 'surf', 'step', 'crowd', 'gulls', 'cloth', 'coin', 'page', 'thumb', 'fire', 'stepWater', 'thud'], stands: { wind: 0.12, gulls: 0.18, bustle: 0.3 } },
  buyer: { loud: 1.5, needs: ['surf', 'gulls', 'cloth', 'grains', 'pearl', 'ting', 'crowd', 'stepWood', 'coin', 'thud', 'horn', 'run', 'lap', 'wind'], stands: { wind: 0.05 } }
};
const ON_FOOT = new Set(['souq', 'crossing', 'home', 'sale']), AT_SEA = new Set(['sail', 'bank', 'shells', 'spring']);
const QUIET = { dusk: 0.7, evening: 0.8, dawn: 0.95 }; // birds and people at that hour

class Sound {
  /** context, random: for tests; leader: with the singer's voice over the working song (see leads()) */
  constructor({ camera, context = null, random = Math.random, leader = false } = {}) {
    Object.assign(this, { camera, random, leader, muted: false, context: null, nodes: 0, memory: 0 });
    this.asked = new Map(); // what the chapter has set: name -> { level, at: { x, y, z } or null }
    this.stands = new Map(); // the same for what is there of itself
    this.buffers = new Map(); // name -> its kinds, as far as they are worked out
    this.queue = []; // [name, which] still to be worked out
    this.beds = new Map();
    this.shots = [];
    this.last = {}; // which kind of a sound came last
    this.since = {}; // and when
    this.due = {}; // when the next creak, gull ... is to be heard
    this.ear = { x: 0, y: 0, z: 0, rx: 1, ry: 0, rz: 0, fx: 0, fy: 0, fz: -1 };
    this.heard = { gain: 1, pan: 0, cut: OPEN, far: 0 };
    this.now = { under: 0, air: 1, cut: OPEN, walls: 0 };
    this.here = { id: null, hour: 'dawn', x: NaN, z: NaN, pace: 0, stride: 0, left: false, air: [false, false, false, false], since: 9, walls: 0, shore: { x: 0, y: 0, z: 0 }, people: { x: 0, y: 0, z: 0 } };
    this.beat = -1;
    this.clock = 0;
    this.given = Boolean(context);
    if (context) this.open(context);
  }

  // ---- Beginning and stopping -------------------------------------------------------------------------------------------------------

  /** From a click or a tap: makes the audio context, or wakes it. Safe to call as often as one likes */
  start() {
    if (this.given) return;
    if (!this.context) {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) return;
      // Beside other sound on the phone, and silent when its switch says so
      try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* (then as the browser does it) */ }
      try { this.open(new Context({ latencyHint: 'balanced' })); } catch (error) { console.warn('No sound:', error); return; }
      this.context.addEventListener('statechange', () => { if (this.muted || document.hidden) this.rest(0); else this.wake(); });
      document.addEventListener('visibilitychange', () => { if (document.hidden) this.rest(0.05); else this.wake(); });
      addEventListener('pagehide', () => this.rest(0));
      addEventListener('pageshow', () => this.wake());
      // After a telephone call only a touch may bring it back
      for (const type of ['pointerup', 'touchend', 'keydown']) addEventListener(type, () => { if (this.context.state !== 'running') this.wake(true); }, { passive: true, capture: true });
    }
    this.wake(true);
  }

  mute(muted) {
    this.muted = Boolean(muted);
    if (!this.context) return;
    if (this.muted) this.rest(0.25); else this.wake(true);
  }

  /** Goes on, if anybody is there to hear it. touched: from a click or tap, when the browser refuses nothing */
  wake(touched = false) {
    const { context } = this, up = () => this.out.gain.setTargetAtTime(1, context.currentTime, 0.12);
    if (!context || this.given || this.muted || document.hidden || context.state === 'closed') return;
    clearTimeout(this.resting);
    if (context.state === 'running') return void up();
    const now = performance.now();
    if (!touched && now - (this.tried ?? -1e4) < 1000) return; // (one that is refused may change its state again and again)
    this.tried = now;
    context.resume().then(() => { if (this.muted || document.hidden) this.rest(0); else up(); }).catch(() => {});
  }

  rest(seconds) {
    const { context } = this;
    if (!context || this.given) return;
    this.out.gain.setTargetAtTime(0, context.currentTime, seconds / 4 + 0.005);
    clearTimeout(this.resting);
    const stop = () => { if ((this.muted || document.hidden) && context.state === 'running') context.suspend().catch(() => {}); };
    if (seconds) this.resting = setTimeout(stop, seconds * 1000 + 60); else stop();
  }

  /** What everything runs through: the air (dulled when the ears are under water), the lane's walls, the water, and a limit at the end */
  open(context) {
    const gain = (v) => { const g = context.createGain(); g.gain.value = v; return g; }, low = (f) => { const b = context.createBiquadFilter(); b.type = 'lowpass'; b.frequency.value = Math.min(f, context.sampleRate * 0.48); b.Q.value = 0.5; return b; };
    this.context = context;
    this.air = gain(1);
    this.dull = low(OPEN);
    this.near = gain(1); // single sounds, which the walls of the lane give back
    this.walls = gain(0);
    this.echo = context.createConvolver();
    this.echo.normalize = false;
    this.echo.buffer = wallsOf(context);
    this.wet = low(1700); // single sounds in the water
    this.mix = gain(SCENES[this.here.id]?.loud || 1);
    this.limit = context.createDynamicsCompressor();
    for (const [key, v] of [['threshold', -10], ['knee', 6], ['ratio', 14], ['attack', 0.003], ['release', 0.24]]) this.limit[key].value = v;
    this.level = gain(0.62); // (takes back what the limiter adds of its own)
    this.out = gain(this.given ? 1 : 0);
    this.near.connect(this.air);
    this.near.connect(this.walls).connect(this.echo).connect(this.air);
    this.air.connect(this.dull).connect(this.mix);
    this.wet.connect(this.mix);
    this.mix.connect(this.limit).connect(this.level).connect(this.out).connect(context.destination);
    this.nodes = 10;
    this.want(SCENES[this.here.id]?.needs || []);
  }

  // ---- What chapters ask for --------------------------------------------------------------------------------------------------------

  /** A sound that goes on, moved smoothly to a level from 0 (off) to 1 */
  set(name, level, { at = null, phase, rate } = {}) { put(this.asked, name, level, at, phase, rate); }

  /** A sound that happens once */
  cue(name, { at = null, strength = 1, on } = {}) {
    if (!this.context) return;
    if (name === 'step') { on ||= AT_SEA.has(this.here.id) ? 'wood' : 'sand'; name = on === 'wood' ? 'stepWood' : on === 'water' ? 'stepWater' : 'step'; }
    if (name === 'hoof' && this.here.id === 'crossing') name = 'hoofWet';
    if (name === 'gull') name = 'gulls';
    this.shot(name, { at, strength });
  }

  /** A chapter begins */
  scene({ id, hour = 'dawn' } = {}) {
    this.clear();
    Object.assign(this.here, { id, hour, x: NaN, z: NaN, pace: 0, stride: 0.4, since: 9, walls: 0 });
    for (const [name, level] of Object.entries(SCENES[id]?.stands || {})) put(this.stands, name, level);
    const now = this.context?.currentTime || 0;
    this.due = {};
    for (const [name, a, b] of [['bray', 28, 60], ['snort', 14, 30], ['call', 16, 40], ['gulls', 1.5, 5], ['waders', 3, 7]]) this.due[name] = now + lerp(a, b, this.random());
    if (!this.context) return;
    this.mix.gain.setTargetAtTime(SCENES[id]?.loud || 1, now, 0.8);
    this.want(SCENES[id]?.needs || []);
  }

  /** A chapter ends: all it has set fades out */
  clear() {
    this.asked.clear();
    this.stands.clear();
    this.here.id = null;
    // At once, also when no picture follows for a while because the next chapter is being built
    for (const bed of this.beds.values()) { bed.gain = 0; bed.volume.gain.setTargetAtTime(0, this.context.currentTime, 0.5); }
  }

  // ---- Working the sounds out -------------------------------------------------------------------------------------------------------

  /** Has the sounds of these names worked out, and lets go of long ones that belong to other chapters */
  want(names) {
    const keep = new Set(names), first = [], later = [];
    for (const [name, list] of this.buffers) {
      if (keep.has(name) || !(CATALOGUE[name].loop || CATALOGUE[name].seconds > 2) || [...this.beds.values()].some((b) => b.loop === name)) continue;
      for (const b of list) if (b) this.memory -= b.length * 4;
      this.buffers.delete(name);
    }
    if (this.leader && keep.has('drone')) keep.add('leader');
    for (const name of keep) {
      const list = this.buffers.get(name) || [], n = CATALOGUE[name].n || 1;
      this.buffers.set(name, list);
      for (let i = 0; i < n; i++) if (!list[i] && this.busy !== `${name} ${i}`) (i < (RARE.has(name) ? 1 : 2) ? first : later).push([name, i]);
    }
    this.queue = [...first, ...later];
    this.make();
  }

  /** The next one, if none is being worked out */
  make() {
    if (this.busy) return;
    if (!this.queue.length) { this.told?.(); this.told = null; return; }
    const [name, i] = this.queue.shift();
    this.busy = `${name} ${i}`;
    this.job = [name, i];
    if (this.worker === undefined) {
      try {
        this.worker = new Worker(new URL('./engine/synth-worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }) => this.take(data);
        this.worker.onerror = (e) => { e.preventDefault?.(); this.worker = null; if (this.busy) this.slices(); };
      } catch { this.worker = null; }
    }
    if (this.worker) this.worker.postMessage({ name, i }); else this.slices();
  }

  take({ name, i, rate, data }) {
    const list = this.buffers.get(name);
    this.busy = null;
    if (list && !list[i]) {
      const buffer = this.context.createBuffer(1, data.length, rate);
      buffer.copyToChannel(data, 0);
      list[i] = buffer;
      this.memory += data.length * 4;
    }
    this.make();
  }

  /** Without a worker: some milliseconds of it between two pictures */
  slices() {
    const [name, i] = this.job, work = render(name, i), piece = () => {
      const until = performance.now() + 4;
      let step;
      do step = work.next(); while (!step.done && performance.now() < until);
      if (step.done) this.take({ name, i, rate: CATALOGUE[name].rate || 24000, data: step.value }); else setTimeout(piece, 12);
    };
    setTimeout(piece, 0);
  }

  /** Resolves when all that is needed has been worked out (for tests) */
  ready() { return new Promise((resolve) => { this.told = resolve; this.make(); }); }

  // ---- Playing them -----------------------------------------------------------------------------------------------------------------

  /** Writes into this.heard how a sound at `at` reaches the ears: nearer than `near` metres it is as loud as it is */
  hear(at, near) {
    const { ear, heard } = this;
    if (!at) { heard.gain = 1; heard.pan = heard.far = 0; heard.cut = OPEN; return heard; }
    const dx = at.x - ear.x, dy = (at.y ?? ear.y) - ear.y, dz = at.z - ear.z, d = Math.hypot(dx, dy, dz) || 0.001, side = (dx * ear.rx + dy * ear.ry + dz * ear.rz) / d, ahead = (dx * ear.fx + dy * ear.fy + dz * ear.fz) / d;
    heard.far = d;
    heard.gain = 1 / (1 + Math.max(0, d - near) / near);
    heard.pan = clamp(side * Math.min(1, d / 2.5) * 0.8, -0.8, 0.8);
    heard.cut = OPEN / (1 + d / 28) * (ahead < 0 ? 1 + ahead * 0.38 : 1); // (the air takes the high notes, and one's own ears those from behind)
    return heard;
  }

  /** Plays one of the kinds of a sound once. when: s from now. False if it was left out */
  shot(name, { at = null, strength = 1, when = 0, pan = 0, pitch = 1, much = 1 } = {}) {
    const { context } = this, kind = SHOTS[name], now = context.currentTime;
    if (!kind || !(strength > 0) || (!this.given && context.state !== 'running')) return false;
    const [loud, near, loose, gap = 0.04] = kind;
    if (now - (this.since[name] ?? -99) < gap) return false; // (asked for again before one could tell them apart)
    const list = this.buffers.get(name);
    if (!list) { this.buffers.set(name, []); this.queue.unshift([name, 0]); this.make(); return false; } // (nobody had expected it: ready for the next time)
    let n = 0;
    for (const b of list) if (b) n++;
    if (!n) return false;
    const heard = this.hear(at, near), gain = loud * much * Math.min(1.5, strength) * heard.gain * (0.86 + 0.28 * this.random());
    const wet = this.now.under > 0.5 && !at && !INSIDE.has(name), filter = heard.cut < 9000 && !wet, need = filter ? 4 : 3;
    if (gain < 0.004 || this.nodes + need > MOST - (FIRST.has(name) ? 0 : OWN.has(name) ? 3 : 9)) return false;
    let i = Math.floor(this.random() * n);
    if (n > 1 && i === this.last[name]) i = (i + 1) % n;
    this.last[name] = i;
    this.since[name] = now;
    let buffer = null;
    for (const b of list) if (b && i-- === 0) { buffer = b; break; }
    const source = context.createBufferSource(), volume = context.createGain(), side = context.createStereoPanner(), start = now + 0.004 + when, rate = pitch * (1 + (this.random() * 2 - 1) * loose), nodes = [source, volume, side];
    source.buffer = buffer;
    source.playbackRate.value = rate;
    volume.gain.value = gain;
    side.pan.value = clamp(heard.pan + pan, -1, 1);
    source.connect(volume);
    if (filter) {
      const dull = context.createBiquadFilter();
      dull.type = 'lowpass';
      dull.Q.value = 0.4;
      dull.frequency.value = Math.max(700, heard.cut);
      volume.connect(dull).connect(side);
      nodes.push(dull);
    } else volume.connect(side);
    side.connect(INSIDE.has(name) ? this.mix : wet ? this.wet : this.near);
    source.start(start);
    this.nodes += nodes.length;
    this.shots.push({ nodes, until: start + buffer.duration / rate + 0.05 });
    return true;
  }

  /** What has sounded is taken apart again */
  sweep(now) {
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const { nodes, until } = this.shots[i];
      if (until > now) continue;
      for (const n of nodes) n.disconnect();
      this.nodes -= nodes.length;
      this.shots[i] = this.shots[this.shots.length - 1];
      this.shots.pop();
    }
  }

  /** Brings what goes on to where it should be; begins it when it is first heard and takes it apart when it has been silent for a while */
  bed(name, level, at, now) {
    const kind = BEDS[name], bed = this.beds.get(name) || (level > 0.004 ? this.begin(name, kind, now) : null);
    if (!bed || now < bed.next) return;
    bed.next = now + 0.05;
    const heard = this.hear(at, kind.near || 10), gain = level > 0 ? kind.loud * level ** kind.bend * heard.gain : 0;
    if (Math.abs(gain - bed.gain) > Math.max(0.0008, bed.gain * 0.02) || (gain === 0 && bed.gain)) { bed.gain = gain; bed.volume.gain.setTargetAtTime(gain, now, gain ? 0.35 : 0.5); }
    if (bed.side) { const p = heard.pan * kind.wide * Math.min(1, heard.far / (kind.near || 10)); if (Math.abs(p - bed.pan) > 0.01) { bed.pan = p; bed.side.pan.setTargetAtTime(p, now, 0.12); } }
    if (bed.filter) { const f = clamp(Math.min(kind.dull, heard.cut * 0.55), 500, 12000); if (Math.abs(f / bed.cut - 1) > 0.04) { bed.cut = f; bed.filter.frequency.setTargetAtTime(f, now, 0.3); } }
    if (gain > 0.0005) bed.silent = now; else if (now - bed.silent > 3.5) this.end(bed);
  }

  begin(name, kind, now) {
    const { context } = this, buffer = this.buffers.get(kind.loop)?.[0], need = 1 + kind.heads + (kind.heads > 1 ? 1 : 0) + (kind.dull ? 1 : 0) + (kind.wide ? 1 : 0);
    if (!buffer || this.nodes + need > MOST) return null;
    const volume = context.createGain(), nodes = [volume], bed = { name, loop: kind.loop, volume, nodes, sources: [], silent: now, gain: 0, pan: 0, cut: kind.dull, next: 0, filter: null, side: null }, from = this.random();
    volume.gain.value = 0;
    let end = volume, into = volume;
    if (kind.dull) { bed.filter = context.createBiquadFilter(); bed.filter.type = 'lowpass'; bed.filter.Q.value = 0.4; bed.filter.frequency.value = kind.dull; nodes.push(bed.filter); end = end.connect(bed.filter); }
    if (kind.wide) { bed.side = context.createStereoPanner(); nodes.push(bed.side); end = end.connect(bed.side); }
    end.connect(kind.wet ? this.mix : this.air);
    if (kind.heads > 1) { into = context.createChannelMerger(2); into.connect(volume); nodes.push(into); }
    for (let i = 0; i < kind.heads; i++) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = i ? 0.944 : 1.013;
      source.connect(into, 0, i);
      source.start(now, ((from + i * 0.43) % 1) * buffer.duration);
      nodes.push(source);
      bed.sources.push(source);
    }
    this.nodes += nodes.length;
    this.beds.set(name, bed);
    return bed;
  }

  end(bed) {
    for (const s of bed.sources) s.stop();
    for (const n of bed.nodes) n.disconnect();
    this.nodes -= bed.nodes.length;
    this.beds.delete(bed.name);
  }

  // ---- Every picture ----------------------------------------------------------------------------------------------------------------

  /** What goes on by a name, { level, at }: as the chapter says, else what is there of itself */
  is(name) { return this.asked.get(name) || this.stands.get(name) || NOTHING; }

  update(dt, tale = null) {
    const { context, camera, ear, here, now: state } = this;
    if (!context || context.state === 'closed' || (!this.given && context.state !== 'running')) return;
    const now = context.currentTime, e = camera?.matrixWorld?.elements, walker = tale?.walker, sea = tale?.sea;
    if (e) { ear.x = e[12]; ear.y = e[13]; ear.z = e[14]; ear.rx = e[0]; ear.ry = e[1]; ear.rz = e[2]; ear.fx = -e[8]; ear.fy = -e[9]; ear.fz = -e[10]; }
    this.sweep(now);
    const onLand = ON_FOOT.has(here.id), aboard = AT_SEA.has(here.id), quiet = QUIET[here.hour] || 1;
    if (onLand && walker) { this.land(dt, walker); this.steps(dt, walker, sea); }
    // The head under water, if the chapter does not say so itself
    const deep = here.id === 'bank' && sea?.heightAt && !this.asked.has('under') ? (sea.heightAt(ear.x, ear.z) - ear.y) * 6 + 0.5 : this.is('under').level;
    const under = state.under = ease(deep), air = lerp(1, 0.4, under), cut = OPEN * 0.022 ** Math.min(1, under * 1.25), walls = onLand ? here.walls * 0.55 : 0;
    if (Math.abs(air - state.air) > 0.01) { state.air = air; this.air.gain.setTargetAtTime(air, now, 0.06); }
    if (Math.abs(cut / state.cut - 1) > 0.03) { state.cut = cut; this.dull.frequency.setTargetAtTime(cut, now, 0.05); }
    if (Math.abs(walls - state.walls) > 0.02) { state.walls = walls; this.walls.gain.setTargetAtTime(walls, now, 0.3); }
    // What goes on
    const water = this.is('water'), wind = this.is('wind').level * (0.88 + 0.12 * Math.sin(now * 0.11) + 0.06 * Math.sin(now * 0.047 + 2));
    for (const name of PLAIN) { const it = this.is(name); this.bed(name, it.level, it.at, now); }
    this.bed('souq', this.is('souq').level * quiet, this.is('souq').at, now);
    this.bed('lap', water.level * (1 - 0.75 * ease((water.level - 0.3) / 0.5)), water.at, now);
    this.bed('run', ease((water.level - 0.28) / 0.6) * water.level, null, now);
    this.bed('wind', aboard ? 0 : wind, null, now);
    this.bed('rigging', aboard ? wind : 0, null, now);
    this.bed('under', under, null, now);
    this.sometimes(now, walker?.mount, quiet);
    if (this.is('heart').level > 0) this.heart(now, this.is('heart'));
    this.clock = here.id && sea?.time > 0 ? sea.time : this.clock + dt;
    const song = this.is('song');
    if (song.level > 0.02) this.sing(song.level, song.at); else this.beat = -1;
  }

  /** What stands to reason from where one is on land: the shore, the souq, the walls of the lane. Four times a second is enough */
  land(dt, { x, z }) {
    const { here, stands } = this;
    if ((here.since += dt) < 0.25) return;
    here.since = 0;
    if (here.id === 'crossing') {
      // At low water the sea is out beyond the edge of the flat, to the west (flats.js)
      if (!this.flats && !this.asking) { this.asking = true; import('./flats.js').then((m) => { this.flats = m; }).catch(() => {}); }
      here.shore.x = Math.min(x - 6, this.flats?.WEST(z) ?? 230) - 8;
      here.shore.z = z + 10;
      put(stands, 'sea', 0.5, here.shore);
      return;
    }
    // Where the nearest water is: as far as one is inland, against the way the land rises
    const d = inland(x, z), gx = (inland(x + 1.5, z) - d) / 1.5, gz = (inland(x, z + 1.5) - d) / 1.5, l = Math.hypot(gx, gz) || 1, off = Math.max(d, -3);
    here.shore.x = x - gx / l * off;
    here.shore.z = z - gz / l * off;
    // The lane: how far along it one is, and how far beside it
    let best = Infinity, along = 0;
    for (let s = 0; s <= lane.length; s += 3) { const p = lane.at(s), far = (p.x - x) ** 2 + (p.z - z) ** 2; if (far < best) { best = far; along = s; } }
    best = Math.sqrt(best);
    here.walls = ease((5 - best) / 3) * ease((along - 9) / 10);
    put(stands, 'sea', 0.85 * (1 - 0.45 * here.walls), here.shore);
    if (this.asked.has('souq')) return;
    const p = lane.at(clamp(along, 26, 80)), busy = ease((along - 8) / 26) * ease((112 - along) / 26);
    here.people.x = p.x;
    here.people.z = p.z;
    put(stands, 'souq', 0.2 + 0.6 * busy, here.people);
  }

  /** One's own feet, or the hooves under one */
  steps(dt, walker, sea) {
    const { here } = this, { x, z, y, mount } = walker, gone = Math.hypot(x - here.x, z - here.z);
    here.x = x;
    here.z = z;
    if (!(gone < 2) || dt <= 0) return; // (put somewhere else)
    here.pace += (gone / dt - here.pace) * (1 - Math.exp(-dt / 0.1));
    const deep = (sea?.heightAt ? sea.heightAt(x, z) : 0) - y, feet = mount?.beast?.feet;
    if (feet) {
      // Each hoof sounds when it comes down in the picture
      const { go = 1, trot = 0, canter = 0 } = mount.beast, name = deep > 0.03 ? 'hoofWater' : deep > -0.16 ? 'hoofWet' : 'hoof';
      for (let i = 0; i < 4; i++) {
        const { air } = feet[i];
        if (here.air[i] && !air) this.shot(name, { strength: (0.35 + 0.4 * trot + 0.2 * canter) * (i > 1 ? 0.8 : 1) * (0.45 + 0.55 * clamp(go)), pan: i % 2 ? -0.13 : 0.13, pitch: i > 1 ? 1.06 : 0.97, when: this.random() * 0.007 });
        here.air[i] = air;
      }
      return;
    }
    if (here.pace < 0.25) { here.stride = 0.35; return; }
    const v = here.pace, phase = walker.body?.phase; // (the figure's own stride, if one is told of it; else the same reckoning as in engine/pedestrians.js)
    const next = phase !== undefined ? phase * 2 : here.stride + dt * 2 * (v < 2.4 ? Math.max(0.74, v ** 0.48 / 1.12) : 1.42 + 0.12 * (v - 2.4));
    if (Math.floor(next) !== Math.floor(here.stride)) {
      here.left = !here.left;
      this.shot(deep > 0.03 ? 'stepWater' : 'step', { strength: clamp(0.5 + v * 0.16, 0, 1.05), pan: here.left ? -0.07 : 0.07 });
    }
    here.stride = next;
  }

  /** Whether `name` is due, on average every `gap` s */
  comes(name, gap, now) {
    const { due } = this;
    if (due[name] === undefined) due[name] = now + gap * this.random();
    if (now < due[name]) return false;
    due[name] = now + gap * (0.3 - 0.75 * Math.log(1 - 0.93 * this.random()));
    return true;
  }

  /** Somewhere from a to b metres around one, `up` metres over one's ears */
  around(a, b, up) { const w = this.random() * TAU, d = lerp(a, b, this.random()); return { x: this.ear.x + Math.cos(w) * d, y: this.ear.y + up, z: this.ear.z + Math.sin(w) * d }; }

  /** What is heard now and then: creaking timber, birds, oars, the noises of a souq, one's own donkey */
  sometimes(now, mount, quiet) {
    const { here, random } = this, creak = this.is('creak'), gulls = this.is('gulls'), waders = this.is('waders').level, oars = this.is('oars'), bustle = this.is('bustle').level * quiet;
    if (creak.level > 0.02 && this.comes('creak', 0.75 / (0.1 + creak.level), now)) this.shot('creak', { at: creak.at || this.around(2, 5, -0.5), strength: (0.25 + 0.75 * random() ** 1.5) * creak.level ** 0.55 });
    if (gulls.level > 0.02 && this.comes('gulls', 3.6 / gulls.level / quiet, now)) {
      const at = this.around(16, 60, 9), p = gulls.at;
      if (p) { at.x = p.x + random() * 16 - 8; at.y = p.y; at.z = p.z + random() * 16 - 8; }
      this.shot('gulls', { at, strength: (0.45 + 0.55 * random()) * Math.min(1, 0.5 + gulls.level) });
    }
    if (waders > 0.02 && this.comes('waders', 6 / waders, now)) this.shot('wader', { at: this.around(18, 55, 0), strength: 0.5 + 0.5 * random() });
    if (oars.level > 0.02 && this.comes('oars', 0, now)) { this.due.oars = now + 2.35 + 0.16 * random(); this.shot('oar', { at: oars.at, strength: oars.level }); }
    if (!ON_FOOT.has(here.id)) return;
    if (bustle > 0.02 && here.walls > 0.3 && this.comes('bustle', 2.2 / bustle, now)) this.shot(BUSTLE[Math.floor(random() * BUSTLE.length)], { at: this.around(3, 9, -0.6), strength: 0.35 + 0.4 * random() });
    if (here.id === 'souq' && this.comes('bray', 95, now)) this.shot('bray', { at: this.around(45, 70, 0), strength: 0.8 });
    if (mount && this.comes('snort', 26, now)) this.shot('snort', { strength: 0.4 + 0.3 * random(), pan: 0.05 });
    if (here.id !== 'crossing' && this.comes('call', 34, now)) this.shot('call', { at: { x: here.shore.x - 25 + random() * 20, y: 2, z: here.shore.z + random() * 60 - 30 }, strength: 0.9 * quiet });
  }

  /** Lub and dub: by its own clock, or by the pulse in the picture if one is told where that is */
  heart(now, { level, phase, rate = 0.95 + 1.15 * level }) {
    const { due } = this;
    if (phase !== undefined) { const wait = ((0.12 - phase) % 1 + 1) % 1 / rate; if (due.heart === undefined || Math.abs(due.heart - now - wait) < 0.5 / rate) due.heart = now + wait; }
    if (due.heart === undefined || due.heart < now - 0.3) due.heart = now + 0.05;
    if (due.heart > now + 0.05 || now - (this.beaten ?? -9) < 0.3) return;
    const when = Math.max(0, due.heart - now), strength = 0.22 + 0.78 * level;
    this.beaten = now;
    this.shot('heart', { strength, when });
    this.shot('heart', { strength: strength * 0.62, when: when + 0.24 / rate, pitch: 1.17 });
    due.heart += 1 / rate;
  }

  /**
   * The working song (fijiri), in imitation: the deep note goes on by itself (the bed 'song'); here is what falls into it. A pull lasts STROKE seconds and is
   * counted in eight. Hands clap on 0 and 4, where the singer in the picture claps; fewer men clap against them; the jar sounds under the first, the small
   * drum fills in. Soft or far away only the hands are left, and at times these rest as well.
   */
  sing(level, at) {
    const pulse = STROKE / 8, next = Math.floor((this.clock + 0.13) / pulse);
    if (this.beat < 0 || next - this.beat > 4 || next < this.beat) { this.beat = next; return; }
    if (next === this.beat) return;
    this.beat = next;
    const i = next % 8, bar = Math.floor(next / 8), full = clamp((level - 0.3) / 0.45), much = level ** 0.6, when = Math.max(0, next * pulse - this.clock) + this.random() * 0.012;
    const hit = (name, strength, more = 0) => this.shot(name, { at, strength: strength * (0.8 + 0.3 * this.random()), much, when: when + more });
    if (this.leader && i === 0) this.leads(when, much, at);
    if (Math.floor(bar / 8) % 4 === 3 && bar % 8 < 5) return; // (then one hears only the deep note and the sea)
    if (i === 0 || i === 4) hit('clap', i ? 0.75 : 0.95);
    if (!full) return;
    if (i === 3 || i === 6) hit('clap', 0.4 * full, 0.008);
    if (i === 0 || (i === 5 && bar % 2)) hit('jar', (i ? 0.5 : 0.9) * full);
    const last = bar % 4 === 3, tap = [0, 0.22, 0, 0.6, 0, 0.3, 0.7, last ? 0.5 : 0.2][i];
    if (tap && this.random() < 0.9) hit('drum', tap * full);
    if (i === 7 && last) hit('drum', 0.35 * full, pulse / 2);
  }

  /** The singer, one line in two, as he moves in chapters/sail.js. Off unless asked for: nobody has listened to him yet */
  leads(when, much, at) {
    const line = Math.floor((this.clock + 0.4) * 0.62 / TAU);
    if (line !== this.line && this.shot('leader', { at, strength: 0.8, much, when })) this.line = line;
  }
}

const NOTHING = { level: 0, at: null }, PLAIN = ['sea', 'sail', 'song', 'women', 'lullaby', 'fire', 'well', 'stream'], BUSTLE = ['thud', 'thud', 'cloth', 'coin', 'step', 'step', 'page'];

/** Remembers a level without making a new thing every picture */
function put(map, name, level, at = null, phase, rate) {
  let it = map.get(name);
  if (!it) map.set(name, it = { level: 0, at: null, spot: { x: 0, y: 0, z: 0 } });
  it.level = clamp(+level || 0);
  it.phase = phase;
  it.rate = rate;
  it.at = at ? it.spot : null;
  if (at) { it.spot.x = at.x; it.spot.y = at.y ?? 1; it.spot.z = at.z; }
}

/** What plastered walls four metres apart give back: a few early echoes on either side and hardly any after them */
function wallsOf(context) {
  const rate = context.sampleRate, buffer = context.createBuffer(2, Math.round(rate * 0.16), rate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    [[0.0091, 0.5], [0.0137, 0.4], [0.0212, 0.33], [0.0288, 0.25], [0.0391, 0.19], [0.0523, 0.13], [0.071, 0.09], [0.0958, 0.06], [0.128, 0.035]].forEach(([s, k], i) => {
      const from = Math.round((s * (c ? 1.13 : 1) + i * c * 0.0011) * rate), long = Math.round(rate * (0.0004 + s * 0.012)); // (each one duller and broader than the last)
      for (let j = 0; j < long; j++) data[from + j] += k / long * 1.6 * Math.sin(Math.PI * (j + 0.5) / long) * (i % 3 === 1 ? -1 : 1);
    });
  }
  return buffer;
}

export { Sound };
