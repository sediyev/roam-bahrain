import { TAU, clamp, ease, steps, track, wander } from './synth.js';

// Voices: the murmur of a crowd, breath, a shout from afar, and the men at their song. No word is said anywhere: the syllables are thrown together by
// chance, and what one takes for speech is its rhythm and the way the hollows of the mouth move.

// The first four resonances of a man's mouth (Hz) at some vowels and at a closed one
const MOUTH = {
  a: [690, 1190, 2450, 3400], A: [640, 1010, 2420, 3300], e: [460, 1720, 2480, 3450], i: [310, 2080, 2760, 3500], o: [480, 880, 2380, 3300], u: [340, 800, 2250, 3300], x: [510, 1380, 2450, 3400], m: [260, 1020, 2150, 3200]
};
const between = (F, a, b, k) => { for (let i = 0; i < 4; i++) F[i] = a[i] + (b[i] - a[i]) * k; };
/** A mouth that goes through [[t, vowel] ...]; size: 1 for a man, more for a smaller head */
const mouths = (list, size = 1) => {
  let i = 1;
  const at = list.map(([t, v]) => [t, MOUTH[v].map((f) => f * size)]);
  return (t, F) => {
    if (t < at[i - 1][0]) i = 1;
    while (i < at.length - 1 && at[i][0] < t) i++;
    between(F, at[i - 1][1], at[i][1], ease((t - at[i - 1][0]) / (at[i][0] - at[i - 1][0] || 1)));
  };
};

/** Somebody says something: `long` s from `at` on. who: { pitch, size, breath }; much: how loud. Returns when he stops */
function* talk(tape, rand, at, long, who, much) {
  const loud = [[0, 0]], ways = [[0, 'x']], tune = [[0, who.pitch * rand.of(1.02, 1.2)]], hiss = [];
  let t = 0.01;
  while (t < long) {
    const d = rand.of(0.1, 0.17) * (rand() < 0.28 ? 1.75 : 1), strong = rand.of(0.55, 1) * (1 - 0.25 * t / long), kind = rand(), v = rand.pick('aaAaeiixouu'), shut = rand.of(0.035, 0.07);
    if (kind < 0.36) { loud.push([t, 0.05], [t + shut, 0.03], [t + shut + 0.015, strong]); hiss.push([t + shut, 0.02, 0.006, 1200, 4200]); } // p, t, k, q
    else if (kind < 0.55) { loud.push([t, 0.1], [t + shut * 1.3, 0.08], [t + shut * 1.3 + 0.03, strong]); hiss.push([t, 0.035, 0.028, rand.pick([900, 2600, 3600]), 7000]); } // s, sh, kh
    else if (kind < 0.76) { ways.push([t + shut * 0.5, 'm'], [t + shut, 'm']); loud.push([t, 0.4 * strong], [t + shut, 0.35 * strong], [t + shut + 0.03, strong]); }
    else loud.push([t, 0.55 * strong], [t + shut * 0.6, 0.4 * strong], [t + shut * 1.6, strong]);
    ways.push([t + shut + d * 0.35, v], [t + shut + d * 0.8, v]);
    tune.push([t + shut + d * 0.4, who.pitch * (1.16 - 0.24 * t / long) * rand.of(0.92, 1.12)]);
    t += shut + d;
    loud.push([t, strong * 0.6]);
  }
  loud.push([t + 0.09, 0]);
  tune.push([t + 0.1, who.pitch * rand.of(0.78, 0.9)]);
  const f0 = track(tune), e = track(loud);
  yield* tape.voice(at, t + 0.1, { f0, loud: e, mouth: mouths(ways, who.size), breath: who.breath, dull: 9000, bright: 4, much });
  for (const [h, decay, attack, lo, hi] of hiss) tape.burst(at + h, much * 0.05, { attack, decay, lo, hi });
  return at + t + 0.1;
}

const PEOPLE = {
  // Two dozen people in a lane: a few near enough to make out that they talk, more of them behind, and the walls give it all back once
  crowd: {
    seconds: 21, loop: true, rms: 0.09,
    *make(tape, rand) {
      const who = (i) => ({ pitch: i % 9 === 4 ? rand.of(185, 215) : rand.pitch(92, 158), size: i % 9 === 4 ? 1.13 : rand.of(0.94, 1.06), breath: rand.of(0.05, 0.12) });
      // Each goes round the whole loop once, from wherever he begins. Those further off first: through the duller air
      for (let i = 0; i < 11; i++) {
        const man = who(i), near = rand.of(0.35, 0.7);
        for (let t = rand() * 21, end = t + 19.6; t < end;) { t = (yield* talk(tape, rand, t, Math.min(rand.of(0.8, 2.9), end - t + 0.6), man, near)) + rand.of(0.3, 2.4); yield; }
      }
      yield* tape.colour(2600, 0.5);
      yield;
      for (let i = 0; i < 6; i++) {
        const man = who(i + 20), near = rand.of(0.5, 0.95);
        for (let t = rand() * 21, end = t + 18.6; t < end;) { t = (yield* talk(tape, rand, t, rand.of(0.7, 2.2), man, near)) + rand.of(1.6, 5); yield; }
      }
      yield* tape.colour(5200, 0.55);
      yield* tape.echo([[0.011, 0.3], [0.019, 0.26], [0.031, 0.2], [0.047, 0.13], [0.071, 0.08]], 2400);
      yield;
      yield* tape.colour(150, 0.7, 'high');
    }
  },

  // A deep one in through the open mouth, before going down
  breath: {
    seconds: 1.9, n: 3, rms: 0.13,
    *make(tape, rand) { inhale(tape, rand, 0.01, rand.of(0.95, 1.15), 0.7, 0.62); yield; }
  },

  // The water breaks, the last air bursts out, and the first new one is drawn in with a gasp
  surface: {
    seconds: 5, n: 3, rms: 0.17,
    *make(tape, rand) {
      tape.burst(0, 0.85, { attack: 0.03, hold: 0.06, decay: 0.13, lo: 130, hi: 1500, hi2: 420 });
      tape.burst(0.04, 0.5, { attack: 0.03, hold: 0.12, decay: 0.3, lo: 600, hi: 3600, hi2: 1500 });
      yield;
      // It runs off the hair and the shoulders
      tape.burst(0.3, 0.3, { attack: 0.1, hold: 0.35, decay: 0.5, lo: 1100, hi: 4800, grains: 420 });
      yield;
      for (let i = 0; i < 46; i++) { const w = rand() ** 1.6; tape.bubble(0.12 + w * 2.8, rand.pitch(420, 2300), 0.16 * rand() ** 2 * (1 - 0.75 * w), rand.of(0.05, 0.3)); }
      yield;
      exhale(tape, rand, 0.2, 0.26, 1.15, true);
      yield;
      inhale(tape, rand, 0.5, rand.of(0.55, 0.7), 1.15, 1);
      yield;
      exhale(tape, rand, 1.36, 0.55, 0.6, false);
      yield;
      inhale(tape, rand, 2.1, 0.62, 0.62, 0.8);
      exhale(tape, rand, 2.86, 0.75, 0.42, false);
      yield;
      inhale(tape, rand, 3.8, 0.7, 0.34, 0.7);
    }
  },

  // Somebody calls across the water, a long way off
  call: {
    seconds: 1.8, n: 4, rms: 0.13,
    *make(tape, rand, i) {
      const f = rand.of(205, 262), d = [0.75, 0.55, 0.95, 0.62][i], two = i % 2;
      const one = function* (at, long, tune, ways, strong) {
        const f0 = track(tune.map(([u, k]) => [u * long, f * k])), loud = track([[0, 0], [0.05, 0.85], [long * 0.6, 1], [long * 0.85, 0.6], [long, 0]]);
        yield* tape.voice(at, long + 0.02, { f0: (t) => f0(t) * (1 + 0.008 * Math.sin(TAU * 5.4 * t)), loud: (t) => loud(t) * strong, mouth: mouths(ways.map(([u, v]) => [u * long, v])), breath: 0.1, dull: 3600, rough: 0.1, wide: 1.25 });
      };
      if (two) { yield* one(0.02, 0.26, [[0, 0.88], [1, 1]], [[0, 'o'], [1, 'a']], 0.8); yield* one(0.33, d, [[0, 1.16], [0.3, 1.3], [1, 0.98]], [[0, 'a'], [0.6, 'A'], [1, 'o']], 1); }
      else yield* one(0.02, d, [[0, 0.92], [0.22, 1.24], [0.6, 1.2], [1, 0.9]], [[0, 'a'], [0.45, 'A'], [1, 'u']], 1);
      yield;
      yield* tape.colour(300, 0.7, 'high');
      yield* tape.colour(1900, 0.6);
      yield* tape.echo([[0.07, 0.13], [0.15, 0.09], [0.26, 0.06]], 1100);
    }
  },

  // The working song. Many men hold one very deep note, two octaves under the singer; each breathes when he must, so that it never stops
  drone: {
    seconds: 19, loop: true, rate: 12000, rms: 0.1,
    *make(tape, rand) {
      for (let i = 0; i < 11; i++) {
        const high = i > 8, f = 73.4 * (high ? 2 : 1) * 2 ** (rand.of(-14, 14) / 1200), size = rand.of(0.93, 1.05), drift = wander(rand, 19, 0.7), swell = wander(rand, 19, 2.1), much = (high ? 0.32 : 1) * rand.of(0.7, 1), vowel = rand.pick(['o', 'u', 'o', 'm', 'A']);
        let t = rand() * 5;
        const end = t + 19;
        while (t < end - 1.2) {
          const long = Math.min(rand.of(4.2, 7.5), end - t - 0.55), loud = track([[0, 0], [0.5, 0.8], [long * 0.4, 1], [long - 0.5, 0.75], [long, 0]]), start = t;
          yield* tape.voice(t, long, {
            f0: (u) => f * (1 + 0.026 * (drift(start + u) - 0.5) - 0.05 * Math.exp(-u / 0.16)), loud: (u) => loud(u) * (0.72 + 0.28 * swell(start + u)) * much,
            mouth: (u, F) => { const k = 0.5 + 0.5 * Math.sin(u * 0.9 + i); between(F, MOUTH[vowel], MOUTH.o, k); for (let q = 0; q < 4; q++) F[q] *= size; }, breath: 0.1, dull: 560, rough: 0.2, wide: 1.5, bright: 0.5
          });
          t += long + rand.of(0.35, 0.6);
          yield;
        }
      }
      yield* tape.colour(1300, 0.6);
      yield* tape.echo([[0.023, 0.3], [0.037, 0.24], [0.061, 0.16], [0.089, 0.1]], 900);
    }
  },

  // The singer (nahham), half turned away and some way off: long bowed lines on open vowels, gliding between the narrow steps of the Gulf's scales
  leader: {
    seconds: 6.2, n: 3, rms: 0.1,
    *make(tape, rand, i) {
      // Steps in cents over the note the others hold (two octaves above it): 0, 150, 300, 500, 700 and the short ones that turn round them
      const LINES = [
        [[0, 500], [0.22, 700, 0.16], [1.55, 850], [1.67, 700], [1.8, 850], [1.92, 700], [2.05, 500], [2.42, 700], [2.54, 500], [3.2, 300], [3.34, 500], [3.46, 300], [3.9, 150, 0.12], [4.06, 300], [4.18, 150], [4.45, 0, 0.14], [5.7, 0]],
        [[0, 300], [0.25, 500, 0.18], [1.3, 700], [1.42, 500], [1.54, 300], [2.0, 500], [2.12, 300], [2.75, 150], [2.9, 300], [3.02, 150], [3.14, 300], [3.26, 150], [3.7, 0, 0.16], [5.2, 0]],
        [[0, 700], [0.3, 850, 0.14], [0.62, 700], [1.75, 850], [1.87, 1000], [2.0, 850], [2.12, 700], [2.6, 850], [2.72, 700], [2.84, 500], [3.4, 700], [3.52, 500], [3.64, 300], [3.76, 500, 0.14], [5.5, 500]]
      ];
      const line = LINES[i], end = line.at(-1)[0], cents = steps(line, 0.075), WAYS = [[[0, 'a'], [1.4, 'a'], [2.6, 'e'], [3.4, 'a'], [4.6, 'A'], [5.6, 'o']], [[0, 'o'], [0.4, 'a'], [2, 'a'], [3, 'x'], [4, 'A'], [5.2, 'm']], [[0, 'a'], [1.9, 'e'], [2.7, 'a'], [4, 'A'], [5.4, 'A']]][i];
      const loud = track([[0, 0], [0.18, 0.55], [0.9, 0.85], [end * 0.45, 1], [end * 0.8, 0.7], [end - 0.35, 0.42], [end, 0]]), unsteady = wander(rand, 7, 0.33), pulse = wander(rand, 7, 0.21);
      // How long the note has been held: a voice begins to swing only after a while, and gives a little at every new one
      const since = (t) => { let s = 0; for (const [u] of line) if (u <= t) s = t - u; return s; };
      yield* tape.voice(0.02, end + 0.02, {
        f0: (t) => 293.7 * 2 ** ((cents(t) + 34 * ease((since(t) - 0.25) / 0.5) * Math.sin(TAU * 5.3 * t + 1.6 * unsteady(t)) + 34 * (unsteady(t) - 0.5)) / 1200), loud: (t) => loud(t) * (0.8 + 0.2 * pulse(t)) * (1 - 0.32 * Math.exp(-((since(t) / 0.035 - 1) ** 2))),
        mouth: mouths(WAYS, 1.02), breath: 0.16, dull: 2100, rough: 0.12, wide: 1.2, open: 0.5
      });
      yield;
      yield* tape.colour(230, 0.7, 'high');
      yield* tape.colour(1700, 0.55);
      yield;
      yield* tape.echo([[0.029, 0.3], [0.047, 0.26], [0.073, 0.2], [0.113, 0.16], [0.167, 0.11], [0.251, 0.07]], 1200);
    }
  },

  // Women on the beach, singing to the sea: one begins a line, the others answer it and clap. Four times two pulls of the men's song long. No word is
  // sung that one could make out, only the vowels and the fall of the words of the rite; the tune is made up
  women: {
    seconds: 19.333, loop: true, rms: 0.11,
    *make(tape, rand) {
      const BEAT = 19.333 / 16, LOW = 246.9;
      // Cents over the lowest note at beats from the beginning of a line, and the mouth: long, long, short short long
      const CALL = [[[0, 500], [0.12, 700], [0.95, 500], [1.05, 700], [1.95, 500], [2.05, 300], [2.5, 500], [2.95, 300], [3.55, 150], [3.9, 150]], [[0, 700], [0.14, 850], [0.95, 700], [1.05, 850], [1.55, 1000], [1.95, 700], [2.05, 500], [2.5, 700], [2.95, 500], [3.4, 300], [3.9, 300]]];
      const ANSWER = [[[0, 300], [0.1, 500], [0.95, 300], [1.05, 500], [1.95, 300], [2.05, 150], [2.5, 300], [2.95, 0], [3.9, 0]], [[0, 500], [0.1, 500], [0.95, 300], [1.05, 500], [1.95, 300], [2.05, 300], [2.5, 150], [2.95, 0], [3.9, 0]]];
      const WAYS = [[0, 'o'], [0.3, 'A'], [0.8, 'u'], [0.98, 'm'], [1.1, 'o'], [1.35, 'A'], [1.8, 'u'], [2.0, 'i'], [2.12, 'a'], [2.45, 'm'], [2.6, 'a'], [2.95, 'x'], [3.1, 'a'], [3.6, 'A'], [3.95, 'x']];
      const LOUD = [[0, 0], [0.09, 0.9], [0.7, 0.8], [0.97, 0.25], [1.08, 0.95], [1.7, 0.75], [1.97, 0.3], [2.1, 0.85], [2.42, 0.4], [2.56, 0.85], [2.9, 0.4], [3.06, 1], [3.5, 0.75], [3.93, 0]];
      const one = function* (at, tune, { size, off, late, much, swing, dull }) {
        const cents = track(tune.map(([b, c]) => [b * BEAT, c])), loud = track(LOUD.map(([b, v]) => [b * BEAT, v])), unsteady = wander(rand, 6, 0.3), hoarse = rand.of(0.08, 0.2);
        yield* tape.voice(at + late, 3.95 * BEAT, {
          f0: (t) => LOW * 2 ** ((cents(t) + off + swing * Math.sin(TAU * 5.6 * t + off) + 40 * (unsteady(t) - 0.5)) / 1200), loud: (t) => loud(t) * (0.78 + 0.22 * unsteady(t)) * much,
          mouth: mouths(WAYS.map(([b, v]) => [b * BEAT, v]), size), breath: 0.12 + hoarse, dull, rough: hoarse, wide: 1.25, bright: 1.6
        });
      };
      for (let line = 0; line < 4; line++) {
        const at = line * 4 * BEAT + 0.02, tune = (line % 2 ? ANSWER : CALL)[line >> 1];
        if (line % 2 === 0) { yield* one(at, tune, { size: 1.15, off: 0, late: 0, much: 1, swing: 26, dull: 3400 }); yield; }
        else for (let i = 0; i < 9; i++) { yield* one(at, tune, { size: i > 6 ? 1.05 : rand.of(1.1, 1.24), off: rand.of(-22, 22), late: rand.of(-0.015, 0.06), much: rand.of(0.3, 0.52), swing: rand.of(6, 20), dull: rand.of(2200, 3200) }); yield; }
      }
      yield* tape.colour(210, 0.7, 'high');
      yield* tape.colour(3400, 0.6);
      for (let b = 0; b < 16; b++) for (let i = 0; i < (b % 4 === 3 ? 3 : 6); i++) {
        const f = rand.pitch(900, 2000);
        tape.burst(Math.max(0, b * BEAT + 0.02 + 0.035 * rand()), rand.of(0.05, 0.13), { attack: 0.0008, decay: rand.of(0.008, 0.014), lo: f * 0.65, hi: f * 1.8, q: 1.1 });
      }
      yield;
      yield* tape.echo([[0.017, 0.14], [0.041, 0.1], [0.083, 0.06]], 1800);
    }
  },

  // One woman who sings her child to sleep behind a wall: soft, slow, a few notes that rock to and fro, long pauses for breath. The tune is made up
  lullaby: {
    seconds: 24, loop: true, rms: 0.075,
    *make(tape, rand) {
      const LOW = 207.7, LINES = [
        [[0, 300], [0.35, 500], [1.1, 500], [1.35, 300], [2.0, 500], [2.3, 700], [3.1, 700], [3.4, 500], [4.4, 300], [4.9, 300]],
        [[0, 500], [0.3, 300], [1.0, 300], [1.3, 150], [2.0, 300], [2.4, 150], [3.0, 0], [3.7, 0], [4.9, -10]],
        [[0, 700], [0.35, 850], [1.0, 700], [1.4, 500], [2.0, 700], [2.4, 500], [3.0, 300], [3.4, 500], [4.3, 300], [4.9, 300]],
        [[0, 300], [0.3, 500], [1.0, 300], [1.3, 150], [2.1, 300], [2.5, 0], [3.2, 0], [4.0, -200], [4.4, 0], [4.9, 0]]];
      const WAYS = [[0, 'u'], [0.3, 'a'], [0.95, 'a'], [1.15, 'm'], [1.35, 'o'], [1.9, 'u'], [2.05, 'm'], [2.35, 'a'], [2.95, 'i'], [3.15, 'm'], [3.45, 'a'], [4.3, 'A'], [4.8, 'm']];
      const LOUD = [[0, 0], [0.22, 0.75], [0.95, 0.8], [1.14, 0.35], [1.35, 0.8], [1.95, 0.6], [2.06, 0.3], [2.35, 0.95], [2.95, 0.7], [3.12, 0.35], [3.45, 0.85], [4.2, 0.5], [4.9, 0]];
      for (let i = 0; i < 4; i++) {
        const cents = track(LINES[i]), loud = track(LOUD), unsteady = wander(rand, 6, 0.4);
        yield* tape.voice(i * 6 + 0.1, 4.95, {
          f0: (t) => LOW * 2 ** ((cents(t) + 20 * ease((t - 0.4) / 0.8) * Math.sin(TAU * 5.1 * t + i) + 26 * (unsteady(t) - 0.5)) / 1200), loud: (t) => loud(t) * (0.82 + 0.18 * unsteady(t)),
          mouth: mouths(WAYS, 1.17), breath: 0.22, dull: 2600, rough: 0.05, wide: 1.2, bright: 1.1
        });
        yield;
      }
      yield* tape.colour(230, 0.7, 'high');
      yield* tape.echo([[0.031, 0.2], [0.067, 0.14], [0.121, 0.08]], 1500);
    }
  },

  // A boy, at the top of his voice, running: two short calls and a long one
  shout: {
    seconds: 2.3, n: 2, rms: 0.12,
    *make(tape, rand, i) {
      const f = rand.of(370, 410), one = function* (at, long, tune, ways, strong) {
        const f0 = track(tune.map(([u, k]) => [u * long, f * k])), loud = track([[0, 0], [0.03, 0.9], [long * 0.6, 1], [long * 0.85, 0.6], [long, 0]]);
        yield* tape.voice(at, long + 0.02, { f0, loud: (t) => loud(t) * strong, mouth: mouths(ways.map(([u, v]) => [u * long, v]), 1.3), breath: 0.12, dull: 4200, rough: 0.12, wide: 1.1, bright: 2 });
      };
      yield* one(0.02, 0.2, [[0, 0.9], [1, 1.05]], [[0, 'a'], [1, 'i']], 0.8);
      yield* one(0.3, 0.26, [[0, 1.05], [1, 1.12]], [[0, 'a'], [1, 'A']], 0.9);
      yield* one(0.72, 0.85 + 0.2 * i, [[0, 1.12], [0.2, 1.36], [0.7, 1.28], [1, 0.95]], [[0, 'a'], [0.6, 'a'], [1, 'i']], 1);
      yield;
      yield* tape.colour(320, 0.7, 'high');
      yield* tape.echo([[0.031, 0.2], [0.061, 0.14], [0.113, 0.08]], 1700);
    }
  },

  // Some men clap: never quite at once, hollow hands and flat ones
  clap: {
    seconds: 0.5, n: 6, rms: 0.14,
    *make(tape, rand, i) {
      const men = i < 3 ? 6 : 3;
      for (let m = 0; m < men; m++) {
        const at = 0.004 + 0.02 * rand() ** 1.5 * (men / 6), f = rand.pitch(620, 1500), much = rand.of(0.5, 1);
        for (let j = 0; j < 3; j++) tape.burst(at + j * rand.of(0.002, 0.005), much * (j === 2 ? 1 : 0.5), { attack: 0.0006, decay: j === 2 ? rand.of(0.009, 0.016) : 0.0022, lo: f * 0.62, hi: f * 1.9, q: 1.1 });
        tape.ring(at + 0.006, f * 0.55, 0.011, much * 0.16);
      }
      yield;
      yield* tape.colour(3000, 0.6);
      yield* tape.echo([[0.017, 0.16], [0.031, 0.12], [0.052, 0.08], [0.083, 0.04]], 1500);
    }
  },

  // The mirwas, a drum no bigger than a hand: the edge of it, and its middle
  drum: {
    seconds: 0.6, n: 5, rms: 0.15,
    *make(tape, rand, i) {
      const middle = i < 2, f = (middle ? 205 : 318) * rand.of(0.98, 1.02);
      tape.burst(0, middle ? 0.5 : 0.62, { attack: 0.0008, decay: middle ? 0.007 : 0.005, lo: 300, hi: middle ? 1700 : 3200 });
      // The modes of a round skin, the first soon spent
      for (const [k, much, decay] of middle ? [[1, 1, 0.055], [1.59, 0.5, 0.036], [2.14, 0.28, 0.026], [2.3, 0.2, 0.022]] : [[1, 0.55, 0.045], [1.59, 0.7, 0.04], [2.14, 0.45, 0.03], [2.65, 0.3, 0.024], [2.92, 0.2, 0.02]]) tape.ring(0.0005, f * k * rand.of(0.99, 1.01), decay * rand.of(0.9, 1.1), much * rand.of(0.8, 1), { bend: 0.07 });
      yield;
      yield* tape.echo([[0.019, 0.12], [0.037, 0.08]], 1200);
    }
  },

  // The jahla, a clay water jar: the air in it when the hand falls on its mouth, and the clay under the fingers
  jar: {
    seconds: 0.9, n: 4, rms: 0.17,
    *make(tape, rand, i) {
      const mouth = i < 2, f = 98 * rand.of(0.98, 1.02);
      if (mouth) { tape.ring(0.001, f, 0.1, 0.9, { bend: 0.12, attack: 0.003 }); tape.ring(0.001, f * 2.02, 0.055, 0.55, { bend: 0.06, attack: 0.002 }); tape.ring(0.001, f * 3.1, 0.03, 0.34); }
      else for (const [g, much, decay] of [[415, 0.8, 0.032], [702, 0.6, 0.026], [1130, 0.4, 0.018], [1690, 0.2, 0.012]]) tape.ring(0.0005, g * rand.of(0.985, 1.015), decay, much * rand.of(0.7, 1));
      tape.burst(0, mouth ? 0.35 : 0.3, { attack: 0.001, decay: mouth ? 0.016 : 0.006, lo: 130, hi: mouth ? 900 : 2200 });
      yield;
      yield* tape.echo([[0.021, 0.1], [0.043, 0.07]], 900);
    }
  },

  // One beat of one's own heart, as the ears hear it from inside
  heart: {
    seconds: 0.45, n: 3, rms: 0.17,
    *make(tape, rand) {
      const f = rand.of(52, 56);
      tape.ring(0.002, f, 0.045, 1, { bend: 0.35, attack: 0.008 });
      tape.ring(0.004, f * 2.5, 0.03, 0.85, { bend: 0.3, attack: 0.005 }); // (small loudspeakers give only this one)
      tape.burst(0, 1.3, { attack: 0.007, decay: 0.026, lo: 110, hi: 330 });
      yield;
    }
  }
};

/** Air drawn in through mouth and throat; near: how bright */
function inhale(tape, rand, at, long, much, near) {
  const A = tape.filter(620, 2.2), B = tape.filter(1450, 3), C = tape.filter(2900, 2.4), D = tape.filter(3300), hiss = tape.noise(), loud = track([[0, 0], [long * 0.12, 0.55], [long * 0.62, 1], [long * 0.9, 0.55], [long, 0]]), up = rand.of(1.1, 1.2), shake = wander(rand, 3, 0.07);
  let k = 0;
  tape.add(at, long, (t) => {
    if ((k++ & 63) === 0) { const u = 0.92 + (up - 0.92) * t / long; A.tune(620 * u, 2.2); B.tune(1450 * u, 3); C.tune(2900 * u, 2.4); }
    const w = hiss() * loud(t) * (0.8 + 0.2 * shake(t));
    return (A.run(w).band * 0.6 + B.run(w).band * 0.85 + C.run(D.run(w).low).band * 0.5 * near) * much;
  });
}

/** And let out; burst: the first one after a dive */
function exhale(tape, rand, at, long, much, burst) {
  const A = tape.filter(540, 1.6), B = tape.filter(1250, 2), C = tape.filter(3000, 1.2), D = tape.filter(3300), hiss = tape.noise(), loud = track(burst ? [[0, 0], [0.018, 1], [long * 0.5, 0.6], [long, 0]] : [[0, 0], [long * 0.15, 1], [long * 0.5, 0.5], [long, 0]]);
  tape.add(at, long, (t) => { const w = hiss() * loud(t); return (A.run(w).band * 0.9 + B.run(w).band * 0.7 + C.run(D.run(w).low).band * (burst ? 0.5 : 0.2)) * much; });
}

export { PEOPLE };
