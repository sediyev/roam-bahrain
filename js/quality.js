// How much the picture may cost on this device: a level chosen from what the device tells at the start, then steered by
// what its frames take. No three.js and no page in here, so the steering can be tested on simulated devices
// (tests/quality.test.mjs); main.js applies what comes out.
//
// Two things are steered. The resolution of the scene (in pixels per CSS pixel: a phone's screen has three) changes in
// small steps that FSR hides, and helps where the GPU is the slow part. The level of detail (LEVELS) also takes work off
// the processor: draw calls, cars, people. Where neither brings 60 frames a second, every second one is left out: a
// steady 30 looks calmer than an uneven 45, and leaves the time for a sharper picture.

// Everything a level sets. `full` is what the city was made with and desktops start with. Shares are of its distances
// and numbers: `roofs` tanks, balconies and awnings, `trees` their levels of detail, `props` street furniture and signs,
// `land` the country round the city, `lights` lamps at night, `cars` and `people` those out in the streets.
// `shadow`: pixels a side of each of the two shadow maps; `reach`: how far shadows go (m); `dpr`: the most canvas
// pixels per CSS pixel on a touch screen
const LEVELS = [
  { id: 'low', ao: false, shadow: 1024, reach: 130, roofs: 0.4, trees: 0.45, props: 0.45, land: 0.45, lights: 0.4, cars: 0.35, people: 0.3, dpr: 1.75 },
  { id: 'medium', ao: true, shadow: 1024, reach: 160, roofs: 0.55, trees: 0.6, props: 0.6, land: 0.6, lights: 0.6, cars: 0.55, people: 0.5, dpr: 2 },
  { id: 'high', ao: true, shadow: 1536, reach: 200, roofs: 0.75, trees: 0.8, props: 0.8, land: 0.8, lights: 0.85, cars: 0.8, people: 0.75, dpr: 2.5 },
  { id: 'full', ao: true, shadow: 2048, reach: 220, roofs: 1, trees: 1, props: 1, land: 1, lights: 1, cars: 1, people: 1, dpr: 2.5 }
];
const FULL = LEVELS.length - 1;

const CHOICES = ['auto', 'fast', 'sharp'];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------------------------------------------------------------
// The device
// ---------------------------------------------------------------------------------------------------------------------
// GPUs that came before 2020 or that cheap phones have, by what the adapter says of itself (Chrome; Safari only says "apple")
const WEAK_GPU = /adreno-?[3-6]|midgard|bifrost|powervr|img|gen-?[3-7]\b|mali-[tg][1-7]\d\b/i;

/**
 * What kind of device this is: { kind: 'phone' | 'tablet' | 'desktop', weak }. `env` holds what the browser tells:
 * coarse (the main pointer is a finger), touchPoints, screen (its shorter side in CSS pixels), platform, memory (GB, up to
 * 8), cores and gpu (what the adapter says of itself).
 */
function describeDevice({ coarse = false, touchPoints = 0, screen = 1080, platform = '', memory, cores, gpu = '' } = {}) {
  // iPads call themselves Macs, and with a trackpad their pointer is fine too; but no Mac has a touch screen
  const touch = coarse || (touchPoints > 1 && /^Mac/.test(platform));
  const kind = !touch ? 'desktop' : screen < 600 ? 'phone' : 'tablet';
  // (Safari tells neither the memory nor the true number of cores)
  return { kind, weak: kind !== 'desktop' && (memory <= 3 || (memory > 0 && cores <= 4) || WEAK_GPU.test(gpu)) };
}

/**
 * The range a device's picture is kept in: resolutions `min` (blurrier than that, and it shows every second frame only),
 * `floor` (the least then), `good` (below it, detail goes first), `start` and `max` in scene pixels per CSS pixel; levels
 * `low`, `level` (at the start) and `high`; `cap`: whether a screen faster than 60 Hz is held at 60 (on battery);
 * `patience`: seconds of slowness until something changes; `dpr`: the most canvas pixels per CSS pixel. `dpr` in: the
 * screen's.
 */
function rangeOf(device, choice = 'auto', dpr = 3) {
  if (device.kind === 'desktop') {
    // As the city was made: one canvas pixel per CSS pixel, the scene at three quarters. That is also the most, unless
    // the player asks for more.
    const desktop = { floor: 0.5, min: 0.5, good: 0.65, start: 0.75, max: 0.75, low: 1, level: FULL, high: FULL, cap: false, patience: 3, dpr: 1 };
    if (choice === 'fast') return { ...desktop, start: 0.6, level: 1, high: 2 };
    if (choice === 'sharp') {
      const canvas = clamp(dpr, 1, 2), max = canvas > 1 ? 0.75 * canvas : 1;
      return { ...desktop, good: 0.75, min: 0.65, start: max, max, dpr: canvas };
    }
    return desktop;
  }
  const phone = device.kind === 'phone', canvas = Math.min(dpr, phone ? 2.5 : 2);
  const range = {
    ...(phone ? { floor: 0.8, min: 1, good: 1.25, start: 1.25, max: 1.8 } : { floor: 0.65, min: 0.8, good: 1, start: 1, max: 1.5 }),
    low: 0, level: device.weak ? 0 : 1, high: 2, cap: true, patience: 2, dpr: canvas
  };
  if (device.weak) range.start = range.min;
  if (choice === 'fast') Object.assign(range, { floor: range.floor * 0.85, min: range.floor, good: range.min, start: range.min, max: range.good, level: 0, high: 1 });
  if (choice === 'sharp') Object.assign(range, { floor: range.min, min: range.good, good: range.max * 0.85, start: range.max * 0.85, level: 1 });
  for (const key of ['floor', 'min', 'good', 'start', 'max']) range[key] = Math.min(range[key], canvas); // (an old screen)
  return range;
}

// Canvas pixels per CSS pixel for a scene at `resolution`: FSR makes at most twice the scene's of it, and a quarter step
// more or less is not worth a new canvas
function canvasRatio(resolution, level, range, touch = true) {
  const most = touch ? Math.min(range.dpr, LEVELS[level].dpr) : range.dpr;
  return Math.max(Math.min(most, Math.ceil(resolution / 0.55 * 4) / 4), Math.min(range.dpr, resolution));
}

// ---------------------------------------------------------------------------------------------------------------------
// The steering
// ---------------------------------------------------------------------------------------------------------------------
const FRAME = 1000 / 60;
const PERIODS = [240, 165, 144, 120, 100, 90, 75, 60, 50].map((hz) => 1000 / hz); // screens there are
const GAP = 250; // ms: longer than this between two frames is no frame but a pause (a hidden tab, a dialog, a jump)
const WINDOW = 1000; // ms of frames judged together
const LEAST = 8; // of them
const SETTLE = 600; // ms after a change until its frames count
const HURRY = 9000; // ms after the start in which a phone looks for its level in quick steps
const WARMING = 1500; // ms after the start until frames count: the browser is still compiling the script
const UP_WAIT = 6000, UP_WAIT_MOST = 240000; // ms of good frames before a step up; doubles with every step that failed
const REGRET = 12000; // ms in which a step up can turn out to have been one too many

const percentile = (values, share) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] : 0;

/**
 * Steers resolution, level and frame rate. For each animation frame ask due(now): false means to leave it out. After a
 * frame was drawn, tell drawn({ cpu, gpu }): the ms of script and of GPU work it took (gpu may be missing or arrive
 * later, by gpuTime()). `state` is what to draw with: { resolution, level, half }; `onChange(state, why)` tells of changes.
 */
class Governor {
  constructor(range, { state = {}, onChange = () => {} } = {}) {
    this.range = range;
    this.onChange = onChange;
    this.state = {
      resolution: clamp(state.resolution ?? range.start, state.half ? range.floor : range.min, range.max),
      level: clamp(state.level ?? range.level, range.low, range.high),
      half: Boolean(state.half)
    };
    this.period = FRAME; // of the screen
    this.limited = 0; // ms between frames where the system holds the page below the screen's rate (low power mode)
    this.raw = [];
    this.upWait = UP_WAIT;
    this.good = 0; // ms of good frames since the last change
    this.lastStep = null; // the latest step up: { at, undo }
    this.stats = { fps: 0, frame: 0, late: 0, cpu: 0, gpu: 0, verdict: 'starting' };
    this.pause();
    this.startedAt = null;
  }

  // Forget the frames under way: the tab was hidden, the player jumped, something was rebuilt
  pause(settle = SETTLE) {
    this.lastCall = this.lastDrawn = null;
    this.settle = settle;
    this.clear();
  }

  // Frames under way are slow for a reason that will pass, like the area next door being built (js/travel.js)
  wait() {
    this.settle = Math.max(this.settle, SETTLE);
    this.clear();
  }

  clear() {
    this.intervals = [];
    this.cpu = [];
    this.gpu = [];
    this.length = 0;
    this.slowWindows = 0;
  }

  // ms between frames aimed at
  get target() {
    const step = (this.limited || this.period) * this.stride;
    return this.state.half ? step : Math.max(this.limited || FRAME, this.range.cap ? step : 0);
  }

  // Every how many-th refresh of the screen is drawn
  get stride() {
    if (this.state.half) return Math.max(1, Math.round((2 * FRAME) / (this.limited || this.period)));
    return this.range.cap ? Math.max(1, Math.floor(FRAME / this.period + 0.1)) : 1;
  }

  due(now) {
    if (this.lastCall !== null) {
      const raw = now - this.lastCall;
      if (raw > 0 && raw < GAP) this.raw.push(raw);
      if (this.raw.length >= 90) this.measureScreen();
    }
    this.lastCall = now;
    const stride = this.stride, since = this.lastDrawn === null ? Infinity : now - this.lastDrawn;
    if (stride > 1 && since < (stride - 0.5) * (this.limited || this.period)) return false;
    if (since > GAP && this.lastDrawn !== null) {
      this.pause();
      this.lastCall = now;
    } else if (this.lastDrawn !== null) this.count(since, now);
    this.lastDrawn = now;
    this.startedAt ??= now;
    return true;
  }

  drawn({ cpu, gpu }) {
    if (this.settle > 0) return;
    if (cpu >= 0) this.cpu.push(cpu);
    this.gpuTime(gpu);
  }

  gpuTime(ms) {
    if (this.settle <= 0 && ms > 0) this.gpu.push(ms); // (some drivers' clocks stand still)
  }

  // The screen's own rate shows in its fastest frames: the shortest known period that at least every seventh keeps to
  measureScreen() {
    const raw = this.raw;
    this.raw = [];
    const period = PERIODS.find((p) => raw.filter((r) => Math.abs(r - p) < p * 0.07).length > raw.length / 7);
    if (period) {
      this.period = period;
      if (this.limited && period < this.limited * 0.8) this.limited = 0;
    }
  }

  count(interval, now) {
    if (this.settle > 0) {
      this.settle -= interval;
      return;
    }
    this.intervals.push(interval);
    this.length += interval;
    const hurry = this.range.cap && now - this.startedAt < HURRY;
    if (this.length >= (hurry ? WINDOW / 2 : WINDOW) && this.intervals.length >= LEAST) this.judge(now, hurry);
  }

  judge(now, hurry) {
    const { intervals, target } = this, n = intervals.length;
    // Without its worst frame: a single hitch (a teleport, garbage) says nothing about the rest
    const frame = (this.length - Math.max(...intervals)) / (n - 1);
    const late = intervals.filter((i) => i > target * 1.4).length / n;
    const cpu = percentile(this.cpu, 0.7), known = this.gpu.length >= 3;
    // (frames queue up at a busy GPU: none takes longer than the time between them)
    const gpu = known ? Math.min(percentile(this.gpu, 0.5), Math.max(frame, target)) : 0;
    const load = Math.max(cpu, gpu) / target;
    const slow = frame > target * 1.12 || (late > 0.2 && frame > target * 1.04);
    const steady = percentile(intervals, 0.85) - percentile(intervals, 0.15) < 3;
    Object.assign(this.stats, { fps: 1000 / (this.length / n), frame, late, cpu, gpu: known ? gpu : null, load, target });
    const length = this.length, slowBefore = this.slowWindows;
    this.clear();

    if (slow && steady && known && !this.state.half && Math.max(cpu, gpu) < FRAME * 0.6 && Math.abs(frame - 2 * FRAME) < 2) {
      // The device is idle most of the time and yet every frame takes two refreshes: the system holds the page at 30 Hz
      this.limited = frame;
      this.stats.verdict = 'held at 30 Hz';
      return;
    }
    if (slow) {
      this.good = 0;
      this.slowWindows = slowBefore + 1;
      this.stats.verdict = 'slow';
      const far = frame > target * 1.5;
      if (this.slowWindows >= (hurry ? 1 : far ? this.range.patience - 1 : this.range.patience)) this.down(now, { frame, cpu, gpu, known, target });
      return;
    }
    this.good += length;
    this.stats.verdict = 'fine';
    const wait = hurry ? WINDOW : this.upWait;
    // Clocks follow the load: a GPU half asleep takes its time. A load over the first threshold may still have room, so
    // that is tried too, but rarely
    if (late < 0.05 && this.good >= wait && (load < 0.62 || (load < 0.8 && this.good >= 5 * this.upWait))) this.up(now, { load, cpu, target });
  }

  change(patch, why) {
    Object.assign(this.state, patch);
    this.good = 0;
    this.pause('level' in patch ? 2 * SETTLE : SETTLE);
    this.onChange(this.state, why);
  }

  down(now, { frame, cpu, gpu, known, target }) {
    const { state, range } = this, step = this.lastStep;
    if (step && now - step.at < REGRET) {
      // The step up just made was one too many: back, and wait longer before the next
      this.upWait = Math.min(UP_WAIT_MOST, this.upWait * 2);
      this.lastStep = null;
      return this.change(step.undo, 'that was too much');
    }
    this.lastStep = null;
    if (this.startedAt !== null && now - this.startedAt > HURRY) this.upWait = Math.min(UP_WAIT_MOST, this.upWait * 1.5); // it gets hot
    const script = cpu > target * 0.7 && cpu >= gpu;
    // By what the resolution has to shrink: part of the work does not depend on it, so this falls short rather than over
    const factor = clamp(Math.sqrt((0.85 * target) / Math.max(known ? gpu : 0, frame)), 0.72, 0.93);
    const smaller = (least) => ({ resolution: Math.max(least, state.resolution * factor) });
    if (!script && state.resolution > range.good + 0.01) return this.change(smaller(range.good), 'slow: fewer pixels');
    if (state.level > range.low) return this.change({ level: state.level - 1 }, script ? 'busy: less detail' : 'slow: less detail');
    const least = state.half || this.limited ? range.floor : range.min;
    if (!script && state.resolution > least + 0.01) return this.change(smaller(least), 'slow: fewer pixels');
    if (!state.half && !this.limited) {
      // Twice the time for each: enough for the picture to look good again
      this.change({ half: true, resolution: range.good, level: clamp(1, range.low, range.high) }, 'slow: every second frame');
    }
  }

  up(now, { load, cpu, target }) {
    const { state, range } = this, undo = { ...state };
    const step = (patch, why) => {
      this.lastStep = { at: now, undo };
      this.change(patch, why);
    };
    // Would all of it fit into the time of one frame? Smooth goes before sharp
    if (state.half && load * target < 0.7 * FRAME && state.resolution > range.good - 0.01) return step({ half: false }, 'time to spare: every frame');
    const factor = load < 0.45 ? 1.2 : load < 0.62 ? 1.12 : 1.06;
    const larger = (most) => ({ resolution: Math.min(most, state.resolution * factor) });
    if (state.resolution < range.good - 0.01) return step(larger(range.good), 'time to spare: more pixels');
    if (state.level < range.high && load < 0.55 && cpu < target * 0.45) return step({ level: state.level + 1 }, 'time to spare: more detail');
    if (state.resolution < range.max - 0.01) step(larger(range.max), 'time to spare: more pixels');
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// What is kept between visits
// ---------------------------------------------------------------------------------------------------------------------
const KEY = 'bahrain-quality-2'; // (what the first one learned came from a start that broke down by itself)
const LEARNED_DAYS = 30, CAUTION_DAYS = 3, HEAVY_DAYS = 14;
const DAY = 86400000;

/**
 * The player's choice and what was learned about this device, in `storage` (localStorage or alike, may be missing or
 * throw). `caution`: how many times in a row the page broke down, which keeps the level lower for a few days. `heavy`: how
 * many simplifications of the build (thrift.js) it took to get through the start; good visits don't take them back, or
 * every other start would fail.
 */
class Memory {
  constructor(storage, now = Date.now()) {
    this.storage = storage;
    this.data = {};
    try { this.data = JSON.parse(storage?.getItem(KEY)) || {}; } catch { /* unreadable: start afresh */ }
    const { learned, caution, heavy } = this.data;
    if (heavy && !(now - heavy.at < HEAVY_DAYS * DAY)) delete this.data.heavy;
    if (learned && !(now - learned.at < LEARNED_DAYS * DAY)) delete this.data.learned;
    if (caution && !(now - caution.at < CAUTION_DAYS * DAY)) delete this.data.caution;
  }

  get choice() { return CHOICES.includes(this.data.choice) ? this.data.choice : 'auto'; }
  get caution() { return this.data.caution?.times || 0; }
  get heavy() { return Math.max(this.data.heavy?.times || 0, this.caution - 1); }
  // What this device settled on last time with the same choice
  learned(choice) { return this.data.learned?.choice === choice ? this.data.learned.state : null; }

  save(patch) {
    Object.assign(this.data, patch);
    try { this.storage?.setItem(KEY, JSON.stringify(this.data)); } catch { /* storage may be disabled or full */ }
  }

  // A visit without a breakdown: a little less careful next time
  wentWell(now = Date.now()) {
    if (this.caution) this.save({ caution: { times: this.caution - 1, at: now } });
  }

  brokeDown({ loading = false, now = Date.now() } = {}) {
    const heavy = loading ? { times: Math.min(2, this.heavy + 1), at: now } : this.data.heavy;
    this.save({ caution: { times: Math.min(3, this.caution + 1), at: now }, learned: undefined, heavy });
  }
}

// After a breakdown: a level lower for each, and a third of the way down to the least resolution
function careful(range, caution) {
  if (!caution) return range;
  const high = Math.max(range.low, range.level - caution), max = range.good - (range.good - range.min) * Math.min(1, caution / 3);
  return { ...range, level: high, high, max, good: max, start: Math.min(range.start, max), dpr: Math.max(max, Math.min(range.dpr, caution > 1 ? 1.5 : 2)) };
}

/** Puts device, choice and memory together: { device, choice, range, governor, ... }. `address` is the page's query. */
function createQuality(env, { storage, address = '', dpr = 1, onChange, now = Date.now() } = {}) {
  const memory = new Memory(storage, now), device = describeDevice(env);
  const asked = new URLSearchParams(address).get('quality');
  const tell = (state, why) => {
    quality.why = why;
    onChange?.(state, why);
  };
  const quality = {
    device, memory,
    why: '', // of the latest change
    choice: CHOICES.includes(asked) ? asked : memory.choice,
    get level() { return LEVELS[this.governor.state.level]; },
    get canvasRatio() { return canvasRatio(this.governor.state.resolution, this.governor.state.level, this.range, device.kind !== 'desktop'); },
    // The largest scene and canvas this device can come to: what grows with them is made for that once
    get most() {
      const every = CHOICES.map((c) => rangeOf(device, c, dpr));
      return { resolution: Math.max(...every.map((r) => r.max)), ratio: Math.max(...every.map((r) => r.dpr)) };
    },
    choose(choice) {
      if (!CHOICES.includes(choice)) return;
      this.choice = choice;
      // (whoever asks for sharp has seen the simpler picture and wants more)
      memory.save({ choice, ...(choice === 'sharp' && { caution: undefined }) });
      const { period, stats } = this.governor;
      this.begin();
      Object.assign(this.governor, { period, stats });
      tell(this.governor.state, `chosen: ${choice}`);
    },
    begin() {
      this.range = careful(rangeOf(device, this.choice, dpr), memory.caution);
      this.governor = new Governor(this.range, { state: memory.learned(this.choice) || {}, onChange: tell });
    },
    /** Whether the level and resolution to start with are known from last time. */
    get known() { return Boolean(memory.learned(this.choice)); },
    /**
     * Picks the resolution to start with from frames drawn at two of them ([{ resolution, cpu, gpu }], ms), the GPU's
     * time being one part that is always there and one that grows with the pixels.
     */
    measured(samples) {
      const { range, governor: { state } } = this, at = (r) => samples.filter((s) => s.resolution === r);
      const top = Math.max(range.min, ...samples.map((s) => s.resolution)), least = at(range.min), most = top > range.min ? at(top) : [];
      Object.assign(state, { resolution: range.start, level: range.level, half: false });
      if (!least.length) return;
      const typical = (list, key) => percentile(list.map((s) => s[key]), 0.4);
      // (of the script's times the best: its first frames run before the browser has compiled it properly)
      const low = typical(least, 'gpu'), cpu = Math.min(...samples.map((s) => s.cpu));
      // The hurried frames run at full clocks and without a crowd, so only a part of the time is planned with
      const fits = (time) => {
        if (!most.length || top - range.min < 0.05) return low <= time ? range.max : 0;
        const perPixel = Math.max(0.1, (typical(most, 'gpu') - low) / (top ** 2 - range.min ** 2));
        return Math.sqrt(Math.max(0, range.min ** 2 + (time - low) / perPixel));
      };
      let best = fits(FRAME * 0.6);
      if (best < range.min * 0.8 && low > FRAME) {
        state.half = true;
        best = fits(2 * FRAME * 0.6);
      } else if (best < range.min || cpu > FRAME) state.level = range.low;
      // (no more than was tried or is good enough: the rest comes step by step once the phone has got over the start)
      state.resolution = clamp(best, state.half ? range.floor : range.min, Math.max(top, range.good));
    },
    /** The game begins: forget what was measured while it loaded. */
    start() {
      this.governor.startedAt = null;
      this.governor.pause(WARMING);
    },
    // Called now and then while the game runs well
    remember(at = Date.now()) { memory.save({ learned: { choice: this.choice, state: { ...this.governor.state }, at } }); }
  };
  quality.begin();
  return quality;
}

export { LEVELS, FULL, CHOICES, describeDevice, rangeOf, canvasRatio, careful, Governor, Memory, createQuality };
