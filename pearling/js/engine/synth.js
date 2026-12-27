// Tools to work out sounds as plain numbers: a tape to write on, noise, filters, things that ring, bubbles and a voice. What is made with
// them is in synth-nature.js, synth-people.js and synth-things.js. Nothing in here knows the browser's audio, so that it runs in a worker too.
//
// Hardly anything outdoors is a tone. Most of it is noise whose colour and strength change, many small events that are never the same twice, and things
// that ring for some hundredths of a second when they are struck.

const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v), lerp = (a, b, t) => a + (b - a) * t, ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };

/** Chance: numbers 0 .. 1 from a seed, and what one mostly needs of them */
function chance(seed) {
  let s = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return Object.assign(next, {
    of: (a, b) => a + (b - a) * next(),
    near: (v, share) => v * (1 + (next() * 2 - 1) * share), // about v
    pitch: (a, b) => a * (b / a) ** next(), // between a and b as the ear counts
    pick: (list) => list[Math.floor(next() * list.length)],
    /** Points in time from `from` to `to`, about `gap` seconds apart */
    times(from, to, gap, loose = 0.5) { const out = []; for (let t = from + gap * next() * loose; t < to; t += gap * (1 + (next() * 2 - 1) * loose)) out.push(t); return out; }
  });
}

/** White noise from -1 to 1 */
function noise(seed) {
  let s = (Math.imul(seed + 7, 2654435761) | 0) || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return s / 2147483648; };
}

/** A filter whose frequency may move (Simper's state variable form): after run(x) the three sides of it are in low, band and high */
class Filter {
  constructor(rate, f = 1000, q = 0.7) { this.rate = rate; this.x = this.y = this.low = this.band = this.high = 0; this.tune(f, q); }

  tune(f, q = this.q) {
    this.q = q;
    const g = Math.tan(Math.PI * clamp(f / this.rate, 0.0005, 0.46));
    this.k = 1 / q;
    this.a = 1 / (1 + g * (g + this.k));
    this.b = g * this.a;
    this.c = g * this.b;
  }

  run(v) {
    const u = v - this.y, band = this.a * this.x + this.b * u, low = this.y + this.b * this.x + this.c * u;
    this.x = 2 * band - this.x;
    this.y = 2 * low - this.y;
    this.low = low;
    this.band = band * this.k; // (as loud at its middle whatever q is)
    this.high = v - this.k * band - low;
    return this;
  }
}

/** A curve through [[t, value] ...], read from left to right; round: without corners */
function track(points, round = true) {
  let i = 1;
  return (t) => {
    if (t < points[i - 1][0]) i = 1;
    while (i < points.length - 1 && points[i][0] < t) i++;
    const [a, u] = points[i - 1], [b, v] = points[i], k = clamp((t - a) / (b - a || 1));
    return u + (v - u) * (round ? k * k * (3 - 2 * k) : k);
  };
}

/** The same for notes: each one is held until the next, which is reached within `glide` s */
function steps(points, glide = 0.08) {
  let i = 1;
  return (t) => {
    if (t < points[i - 1][0]) i = 1;
    while (i < points.length && points[i][0] <= t) i++;
    const b = points[i - 1], a = points[i - 2] || b;
    return lerp(a[1], b[1], ease((t - b[0]) / (b[2] || glide)));
  };
}

/** A curve that wanders between 0 and 1 and comes back to its beginning after `seconds`: `every` s to the next hill or hollow */
function wander(rand, seconds, every) {
  const n = Math.max(4, Math.round(seconds / every)), knots = Array.from({ length: n }, () => rand());
  return (t) => {
    const p = ((t / seconds) % 1 + 1) % 1 * n, i = Math.floor(p), u = p - i, a = knots[(i + n - 1) % n], b = knots[i], c = knots[(i + 1) % n], d = knots[(i + 2) % n];
    return clamp(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u));
  };
}

/** What a sound is written on. loop: its end runs into its beginning, and whatever is written past the end goes on there */
class Tape {
  constructor(seconds, { rate = 24000, loop = false, seed = 1 } = {}) {
    this.rate = rate;
    this.loop = loop;
    this.seconds = seconds;
    this.n = Math.round(seconds * rate);
    this.data = new Float32Array(this.n);
    this.seed = seed * 1000; // (every noise on it is another one)
  }

  filter(f, q) { return new Filter(this.rate, f, q); }

  noise() { return noise(this.seed++); }

  /** Adds run(t) for `seconds` from `at` on */
  add(at, seconds, run, from = 0) {
    const { data, n, rate, loop } = this;
    let i = Math.round(at * rate);
    if (loop) i = ((i % n) + n) % n;
    const m = Math.min(Math.round(seconds * rate), loop ? n : n - i);
    for (let k = 0; k < m; k++) {
      if (i >= n) i -= n;
      if (i >= 0) data[i] += run(from + k / rate);
      i++;
    }
  }

  /** The same for what takes long to work out: yields between pieces */
  *slowly(at, seconds, run) {
    for (let from = 0, piece = 6000 / this.rate; from < seconds; from += piece) {
      this.add(at + from, Math.min(piece, seconds - from), run, from);
      yield;
    }
  }

  /** Adds what goes on all the time: run(t, white) with noise that repeats with the loop, so that filters meet themselves at the seam. Yields between pieces */
  *bed(run, seed = this.seed++, warm = 0.6) {
    const { data, n, rate, loop } = this, before = loop ? Math.min(n, Math.round(warm * rate)) : 0, hiss = noise(seed), white = new Float32Array(n);
    for (let i = 0; i < n; i++) white[i] = hiss();
    for (let i = -before; i < n; i++) {
      const j = i < 0 ? i + n : i, v = run(j / rate, white[j]);
      if (i >= 0) data[i] += v;
      if ((i & 8191) === 8191) yield;
    }
  }

  /** Something struck: it rings with f Hz and has faded to a third after `decay` s. bend: how much higher (or lower) it begins, as a share */
  ring(at, f, decay, much, { bend = 0, attack = 0.0006 } = {}) {
    const w = TAU * f;
    let phase = 0, e = 1;
    const fade = Math.exp(-1 / (decay * this.rate)), step = w / this.rate, soft = Math.exp(-1 / (attack * this.rate));
    let up = 1;
    this.add(at, decay * 7, () => {
      const v = Math.sin(phase) * e * (1 - up) * much;
      phase += step * (1 + bend * e);
      e *= fade;
      up *= soft;
      return v;
    });
  }

  /**
   * A gush of noise between lo and hi Hz: up within `attack`, down to a third in `decay` s. hi2, lo2: where the colour has gone when it is
   * nearly over; grains: so many crumbs a second instead of an even hiss; q: how plain the upper edge is heard
   */
  burst(at, much, how) { const [length, run] = this.gush(much, how); this.add(at, length, run); }

  /** The same for a long one: yields between pieces */
  *swell(at, much, how) { yield* this.slowly(at, ...this.gush(much, how)); }

  gush(much, { attack = 0.002, hold = 0, decay = 0.05, lo = 80, hi = 4000, lo2 = lo, hi2 = hi, q = 0.7, grains = 0, crumb = 0.0012, seed = this.seed++ } = {}) {
    const { rate } = this, hiss = noise(seed), rand = chance(seed), up = new Filter(rate, hi, q), down = new Filter(rate, lo, 0.7), length = hold + attack * 3 + decay * 7, often = grains / rate, short = Math.exp(-1 / (crumb * rate));
    let k = 0, g = 0;
    return [length, (t) => {
      if ((k++ & 31) === 0 && (hi2 !== hi || lo2 !== lo)) { const go = 1 - Math.exp(-t / (hold + decay * 1.4)); up.tune(hi * (hi2 / hi) ** go); down.tune(lo * (lo2 / lo) ** go); }
      let v = hiss();
      if (grains) { if (rand() < often) g = 0.3 + 1.5 * rand() ** 3; v *= g; g *= short; }
      const e = (1 - Math.exp(-t / attack)) * (t > hold ? Math.exp(-(t - hold) / decay) : 1);
      return down.run(up.run(v * e).low).high * much;
    }];
  }

  /** A bubble in water: small ones ring high and briefly (Minnaert's law), and the note climbs as it comes to the surface */
  bubble(at, f, much, rise = 0.1) {
    const r = 3 / f, fade = 0.13 / r + 0.0072 * r ** -1.5, seconds = Math.min(0.35, 6 / fade), soft = 2.4 * f;
    let phase = 0;
    this.add(at, seconds, (t) => {
      phase += TAU * f * (1 + rise * fade * t * 0.25) / this.rate;
      return Math.sin(phase) * Math.exp(-fade * t) * (1 - Math.exp(-t * soft)) * much;
    });
  }

  /**
   * A voice: pulses of the vocal cords (or of whatever beast) through the hollows of throat and mouth. f0(t): Hz; loud(t); mouth(t, F): writes the
   * four formants into F; breath: how much air one hears; dull: Hz above which the cords give less and less; rough: 0 .. 1, unevenness from pulse to
   * pulse; wide: how much broader than a man's the resonances are; bright: how much of the edge a voice has (over 1200 Hz)
   */
  *voice(at, seconds, { f0, loud, mouth, breath = 0.05, dull = 1800, rough = 0, wide = 1, bright = 1.5, open = 0.44, much = 1, seed = this.seed++ }) {
    const { rate } = this, hiss = noise(seed), rand = chance(seed), F = [500, 1500, 2500, 3400], B = [75, 100, 150, 220];
    const y1 = [0, 0, 0, 0], y2 = [0, 0, 0, 0], a = [0, 0, 0, 0], b = [0, 0, 0, 0], g = [0, 0, 0, 0], soft = 1 - Math.exp(-TAU * dull / rate), air = 1 - Math.exp(-TAU * 3000 / rate), edge = 1 - Math.exp(-TAU * 1200 / rate);
    let phase = rand(), k = 0, step = 0, e = 0, want = 0, odd = 0, jitter = 1, shimmer = 1, tilt = 0, h = 0, body = 0;
    const shut = 0.16;
    yield* this.slowly(at, seconds, (t) => {
      if ((k++ & 31) === 0) {
        mouth(t, F);
        for (let i = 0; i < 4; i++) {
          const r = Math.exp(-Math.PI * B[i] * wide / rate);
          b[i] = -r * r;
          a[i] = 2 * r * Math.cos(TAU * F[i] / rate);
          g[i] = 1 - a[i] - b[i];
        }
        step = Math.max(20, f0(t)) / rate;
        want = loud(t);
      }
      e += (want - e) * 0.02;
      phase += step * jitter;
      if (phase >= 1) {
        phase -= 1;
        odd = 1 - odd;
        jitter = 1 + (rand() - 0.5) * (0.018 + rough * 0.1);
        shimmer = 1 - rand() * (0.12 + rough * 0.5) - odd * rough * 0.45;
      }
      // How fast the air flows changes: slowly while the cords open, at once when they shut
      const flow = phase < open ? Math.sin(Math.PI * phase / open) * 0.5 / open : phase < open + shut ? -Math.sin(Math.PI * 0.5 * (phase - open) / shut) * 0.5 / shut : 0;
      tilt += (flow * shimmer - tilt) * soft;
      h += (hiss() - h) * air;
      let v = (tilt + h * breath * (phase < open + shut ? 3 : 1.2)) * e;
      for (let i = 0; i < 4; i++) { const y = g[i] * v + a[i] * y1[i] + b[i] * y2[i]; y2[i] = y1[i]; y1[i] = y; v = y; }
      body += (v - body) * edge;
      return (v + (v - body) * bright) * much;
    });
  }

  /** The walls or the hull around: some early echoes, [[s, how much] ...], a little duller than what they answer */
  *echo(taps, dull = 2600) {
    const { data, n, rate, loop } = this, dry = data.slice(), soft = 1 - Math.exp(-TAU * dull / rate);
    for (const [s, much] of taps) {
      const d = Math.round(s * rate);
      let low = 0;
      for (let i = loop ? d - 2400 : d; i < (loop ? n + d : n); i++) {
        low += (dry[loop ? ((i - d) % n + n) % n : i - d] - low) * soft;
        if (i >= d) data[loop ? i % n : i] += low * much;
        if ((i & 16383) === 0) yield;
      }
      yield;
    }
  }

  /** One filter over everything written so far */
  *colour(f, q = 0.7, side = 'low') {
    const { data, n, rate, loop } = this, filter = new Filter(rate, f, q);
    if (loop) for (let i = n - Math.min(n, rate >> 1); i < n; i++) filter.run(data[i]);
    for (let i = 0; i < n; i++) { data[i] = filter.run(data[i])[side]; if ((i & 32767) === 32767) yield; }
    yield;
  }

  /**
   * Ready to play: nothing below what one hears, no jump at the ends, and as loud as asked: rms for what goes on, for a single sound that of its
   * loudest twentieth of a second. Returns the numbers
   */
  *done(rms) {
    const { data, n, rate, loop } = this;
    yield* this.colour(28, 0.7, 'high');
    let sum = 0, top = 0, most = 0, end = n;
    const win = loop ? n : Math.min(n, Math.round(rate * 0.05));
    for (let i = 0; i < n; i++) {
      sum += data[i] * data[i];
      if (i >= win) sum -= data[i - win] * data[i - win];
      if (i >= win - 1) most = Math.max(most, sum);
      top = Math.max(top, Math.abs(data[i]));
    }
    yield;
    const k = Math.min(rms / Math.sqrt(most / win || 1), 0.89 / (top || 1));
    if (!loop) { while (end > 64 && Math.abs(data[end - 1]) < top * 0.0006) end--; end = Math.min(n, end + 32); }
    const out = loop ? data : data.slice(0, end), first = Math.round(rate * 0.0012), last = Math.round(Math.min(0.03, end / rate * 0.25) * rate);
    for (let i = 0; i < end; i++) out[i] *= k * (loop ? 1 : ease(i / first) * ease((end - 1 - i) / last));
    return out;
  }
}

export { Filter, TAU, Tape, chance, clamp, ease, lerp, noise, steps, track, wander };
