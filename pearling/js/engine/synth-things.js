import { TAU, clamp, track, wander } from './synth.js';
import { drops } from './synth-nature.js';

// Hooves, feet, wood, rope, iron, shells, cloth, coins, paper: what is touched, trodden on and dropped

/** Something hard and small strikes: some of its own notes, each a little off, and the dull knock itself */
const strike = (tape, rand, at, notes, much, soft = 0.0004) => { for (const [f, decay, k] of notes) tape.ring(at, f * rand.of(0.97, 1.03), decay * rand.of(0.8, 1.2), much * k * rand.of(0.6, 1), { attack: soft }); };
const SHELL = [[1480, 0.011, 0.5], [2320, 0.013, 0.8], [3350, 0.01, 0.9], [4700, 0.008, 0.6], [6300, 0.006, 0.4]];

/** Sand that gives way: grains of it, for a hoof or a foot */
const sand = (tape, at, much, decay, hi, seed) => tape.burst(at, much, { attack: decay * 0.35, decay, lo: 380, hi, hi2: hi * 0.55, grains: 2600, crumb: 0.0007, seed });

const THINGS = {
  // A donkey's small hoof, unshod, on sand trodden hard: a dull knock, hollow for a moment, and some crumbs
  hoof: {
    seconds: 0.34, n: 8, rms: 0.15,
    *make(tape, rand, i) {
      const heavy = i % 2 ? 0.8 : 1, f = rand.of(104, 128);
      tape.ring(0.001, f, rand.of(0.014, 0.02), 0.62 * heavy, { bend: 0.5, attack: 0.0022 });
      tape.ring(0.001, rand.of(235, 300), rand.of(0.011, 0.015), 0.8, { bend: 0.15, attack: 0.001 });
      tape.ring(0.001, rand.of(480, 660), 0.008, 0.62);
      tape.burst(0, 1.3 * heavy, { attack: 0.0012, decay: rand.of(0.011, 0.016), lo: 150, hi: rand.of(700, 1100) });
      sand(tape, 0.003, 1.5, rand.of(0.022, 0.036), rand.of(2600, 3900));
      tape.burst(rand.of(0.05, 0.09), 0.1, { attack: 0.02, decay: 0.03, lo: 500, hi: 2600 }); // (it scrapes as it leaves)
      yield;
    }
  },

  // On sand the sea has just left: softer, a slap of water in it, and it sucks when it comes up
  hoofWet: {
    seconds: 0.42, n: 6, rms: 0.14,
    *make(tape, rand) {
      tape.ring(0.001, rand.of(88, 108), 0.018, 0.5, { bend: 0.4, attack: 0.003 });
      tape.ring(0.001, rand.of(205, 265), 0.012, 0.6, { attack: 0.002 });
      tape.burst(0, 1.5, { attack: 0.003, decay: rand.of(0.016, 0.026), lo: 130, hi: rand.of(520, 820) });
      tape.burst(0.004, 0.55, { attack: 0.004, decay: rand.of(0.024, 0.04), lo: 500, hi: 2900, hi2: 1300 });
      const at = rand.of(0.13, 0.19);
      tape.burst(at, 0.13, { attack: 0.025, decay: 0.022, lo: 300, hi: 900, hi2: 1900, q: 1.4 });
      for (let i = 0; i < 4; i++) tape.bubble(at * rand.of(0.3, 1.3), rand.pitch(480, 1500), 0.1 * rand(), 0.4);
      yield;
    }
  },

  // In water to the fetlock
  hoofWater: {
    seconds: 0.75, n: 6, rms: 0.15,
    *make(tape, rand) {
      tape.ring(0.004, rand.of(105, 130), 0.018, 0.25, { bend: 0.3, attack: 0.004 });
      tape.burst(0, 1, { attack: 0.003, decay: 0.032, lo: 150, hi: 1000, hi2: 400 });
      tape.burst(0.008, 0.5, { attack: 0.008, hold: 0.01, decay: rand.of(0.05, 0.08), lo: 520, hi: 3300, hi2: 1400 });
      tape.burst(0.04, 0.14, { attack: 0.03, decay: 0.12, lo: 1200, hi: 4800, grains: 650 });
      drops(tape, rand, 0.03, 15, 0.42, 0.3, 480, 2300);
      yield;
    }
  },

  // A bare foot: the heel, then the sole rolls over the sand
  step: {
    seconds: 0.42, n: 8, rms: 0.11,
    *make(tape, rand) {
      const roll = rand.of(0.055, 0.085);
      tape.burst(0, 0.75, { attack: 0.004, decay: 0.016, lo: 70, hi: rand.of(260, 380) });
      sand(tape, 0.002, 0.42, 0.024, rand.of(1700, 2500));
      sand(tape, roll, 0.62, rand.of(0.034, 0.05), rand.of(2100, 3200));
      tape.burst(roll, 0.13, { attack: 0.03, decay: 0.04, lo: 300, hi: 1500 });
      yield;
    }
  },

  // On planks with the hollow boat under them
  stepWood: {
    seconds: 0.5, n: 6, rms: 0.12,
    *make(tape, rand) {
      const k = rand.of(0.92, 1.08), toe = rand.of(0.06, 0.09);
      for (const [at, much] of [[0.001, 1], [toe, 0.45]]) {
        for (const [f, decay, loud] of [[108, 0.032, 0.75], [193, 0.028, 0.8], [318, 0.019, 0.6], [476, 0.013, 0.4], [710, 0.008, 0.25]]) tape.ring(at, f * k * rand.of(0.98, 1.02), decay, loud * much * 0.6, { attack: 0.003 });
        tape.burst(at, 0.9 * much, { attack: 0.002, decay: 0.011, lo: 160, hi: 1300 });
      }
      tape.burst(toe + 0.03, 0.05, { attack: 0.02, decay: 0.03, lo: 500, hi: 2100 });
      yield;
    }
  },

  // Wading: the foot goes in, the water closes behind it
  stepWater: {
    seconds: 0.95, n: 6, rms: 0.12,
    *make(tape, rand) {
      tape.burst(0, 0.55, { attack: 0.014, decay: 0.05, lo: 170, hi: 900, hi2: 380 });
      tape.burst(0.02, 0.34, { attack: 0.03, hold: 0.03, decay: rand.of(0.09, 0.14), lo: 500, hi: 3600, hi2: 1300 });
      tape.burst(rand.of(0.3, 0.4), 0.17, { attack: 0.09, decay: 0.09, lo: 380, hi: 2200, hi2: 1100 });
      drops(tape, rand, 0.05, 16, 0.62, 0.26, 360, 1500);
      yield;
    }
  },

  // Timber under strain sticks and slips, faster and slower, and every slip knocks on the plank
  creak: {
    seconds: 1.9, n: 7, rms: 0.13,
    *make(tape, rand, i) {
      const long = rand.of(0.5, 1.5), rope = i > 4, speed = track(rope ? [[0, 90], [long * 0.5, rand.of(120, 170)], [long, 70]] : [[0, rand.of(16, 26)], [long * rand.of(0.3, 0.7), rand.of(38, 66)], [long, rand.of(14, 24)]]);
      const loud = track([[0, 0.15], [long * rand.of(0.25, 0.6), 1], [long * 0.85, 0.5], [long, 0.05]]), base = rope ? rand.of(620, 900) : rand.of(235, 380);
      const own = [1, 1.62, 2.37, 3.3, 4.6].map((k, j) => ({ f: tape.filter(base * k * rand.of(0.95, 1.05), rope ? 7 : 13 - j), k: [1, 0.85, 0.6, 0.35, 0.2][j] }));
      const slip = rand.of(0.4, 0.7), hiss = tape.noise();
      let next = 0, hit = 0;
      tape.add(0.002, long + 0.25, (t) => {
        if (t >= next && t < long) { hit = loud(t) * (1 - slip * rand()); next = t + 1 / speed(t) * rand.of(0.72, 1.3); }
        const push = hit * (0.55 + 0.45 * hiss());
        hit *= 0.86;
        let v = 0;
        for (const { f, k } of own) v += f.run(push).band * k;
        return v;
      });
      yield;
      yield* tape.colour(rope ? 2600 : 1900, 0.6);
      yield* tape.echo([[0.013, 0.2], [0.027, 0.14]], 900);
    }
  },

  // A stroke of the long oars: they groan in their rope rings, the blades go in, pull, come up and drip
  oar: {
    seconds: 2.3, n: 3, rms: 0.13,
    *make(tape, rand) {
      strike(tape, rand, 0.01, [[176, 0.03, 0.8], [290, 0.022, 0.5], [455, 0.014, 0.3]], 0.6, 0.002);
      for (let t = 0.03, end = rand.of(0.3, 0.45); t < end; t += 1 / rand.of(30, 52)) strike(tape, rand, t, [[330, 0.007, 0.5], [610, 0.005, 0.35], [990, 0.004, 0.2]], 0.2 * Math.sin(Math.PI * t / end));
      yield;
      tape.burst(0.12, 0.6, { attack: 0.03, decay: 0.09, lo: 140, hi: 900, hi2: 350 });
      tape.burst(0.2, 0.3, { attack: 0.18, hold: 0.25, decay: 0.2, lo: 260, hi: 1900, hi2: 900 });
      drops(tape, rand, 0.16, 26, 0.8, 0.24, 260, 1200);
      yield;
      strike(tape, rand, 1.02, [[205, 0.024, 0.7], [370, 0.016, 0.4]], 0.3, 0.002);
      tape.burst(1.05, 0.16, { attack: 0.06, decay: 0.13, lo: 900, hi: 4200, grains: 500 });
      drops(tape, rand, 1.1, 20, 0.9, 0.16, 700, 2400);
    }
  },

  // Hand over hand: the rope drags over the rail, and the hull answers
  rope: {
    seconds: 1.1, n: 5, rms: 0.13,
    *make(tape, rand) {
      const long = rand.of(0.35, 0.55), A = tape.filter(640, 1.1), hiss = tape.noise(), loud = track([[0, 0], [long * 0.2, 1], [long * 0.7, 0.7], [long, 0]]), rub = wander(rand, 2, 0.035);
      let ridge = 0;
      tape.add(0.004, long, (t) => { ridge += (70 + 60 * loud(t)) / tape.rate; return A.run(hiss() * loud(t) * (0.35 + 0.65 * rub(t)) * (0.55 + 0.45 * Math.sin(TAU * ridge) ** 2)).band * 0.9; });
      strike(tape, rand, 0.012, [[148, 0.024, 0.7], [262, 0.02, 0.7], [420, 0.012, 0.4]], 0.4, 0.003);
      strike(tape, rand, long * 0.9, [[160, 0.028, 0.6], [298, 0.017, 0.4]], 0.4, 0.003);
      yield;
      yield* tape.colour(2400, 0.6);
    }
  },

  // Wood on wood
  thud: {
    seconds: 0.6, n: 5, rms: 0.15,
    *make(tape, rand) {
      const k = rand.of(0.88, 1.12);
      strike(tape, rand, 0.001, [[121 * k, 0.026, 0.8], [204 * k, 0.026, 1], [331 * k, 0.018, 0.8], [548 * k, 0.012, 0.6], [880 * k, 0.008, 0.4]], 0.8, 0.0014);
      tape.burst(0, 0.8, { attack: 0.0012, decay: 0.008, lo: 200, hi: 1900 });
      if (rand() < 0.5) strike(tape, rand, rand.of(0.07, 0.12), [[126 * k, 0.03, 1], [230 * k, 0.02, 0.6]], 0.22, 0.002);
      yield;
      yield* tape.echo([[0.015, 0.12], [0.029, 0.08]], 1100);
    }
  },

  // The knife looks for a way in along the scaly edge
  knife: {
    seconds: 0.62, n: 6, rate: 40000, rms: 0.12,
    *make(tape, rand) {
      const long = rand.of(0.22, 0.42);
      let n = 0;
      for (let t = 0.002; t < long; t += rand.of(0.006, 0.019)) {
        const much = 0.5 * Math.sin(Math.PI * clamp(t / long)) ** 0.6 * rand.of(0.35, 1);
        const k = rand.of(0.82, 1.2); // (another ridge, another place on the shell)
        strike(tape, rand, t, SHELL.map(([f, d, l]) => [f * k, d * 0.8, l]), much * 0.5, 0.0002);
        tape.burst(t, much * 0.8, { attack: 0.0005, decay: 0.0035, lo: 1300, hi: 6800 });
        if (++n % 5 === 0) yield;
      }
      yield;
      strike(tape, rand, 0.004, [[2870, 0.05, 1], [5240, 0.034, 0.6], [7900, 0.02, 0.35]], 0.05); // (the iron itself, hardly heard)
      tape.burst(0.01, 0.1, { attack: 0.06, hold: long * 0.5, decay: 0.03, lo: 900, hi: 4800 });
      yield;
    }
  },

  // The muscle is cut, the hinge gives, and the shell comes apart with a wet sound
  open: {
    seconds: 0.7, n: 4, rate: 40000, rms: 0.14,
    *make(tape, rand) {
      strike(tape, rand, 0.001, [[760, 0.012, 0.8], [1350, 0.01, 0.9], ...SHELL], 0.5, 0.0003);
      tape.burst(0, 0.8, { attack: 0.0006, decay: 0.006, lo: 500, hi: 4200 });
      for (let t = 0.025; t < 0.12; t += rand.of(0.008, 0.028)) { tape.burst(t, 0.3 * rand.of(0.3, 1), { attack: 0.0006, decay: 0.003, lo: 900, hi: 5200 }); strike(tape, rand, t, SHELL, 0.12, 0.0003); }
      yield;
      tape.burst(0.06, 0.3, { attack: 0.03, decay: 0.05, lo: 260, hi: 800, hi2: 1700, q: 1.6 });
      for (let i = 0; i < 7; i++) tape.bubble(rand.of(0.07, 0.26), rand.pitch(620, 1900), 0.13 * rand.of(0.3, 1), 0.5);
      yield;
    }
  },

  // A shell drops on shells and finds its place
  shell: {
    seconds: 0.75, n: 6, rate: 40000, rms: 0.14,
    *make(tape, rand) {
      const k = rand.of(0.82, 1.15), notes = SHELL.map(([f, d, l]) => [f * k, d, l]);
      for (let i = 0, t = 0.002, much = 1, n = 3 + rand() * 3 | 0; i < n; i++, t += rand.of(0.03, 0.12) * (1 - i * 0.1), much *= rand.of(0.35, 0.7)) {
        strike(tape, rand, t, notes, 0.5 * much, 0.0003);
        strike(tape, rand, t + 0.0012, [[820 * k, 0.012, 0.8], [1210 * k, 0.01, 0.6]], 0.42 * much, 0.0005);
        tape.burst(t, 0.55 * much, { attack: 0.0004, decay: 0.004, lo: 700, hi: 5600 });
      }
      yield;
      tape.burst(0.06, 0.05, { attack: 0.03, decay: 0.06, lo: 1100, hi: 5200, grains: 500 });
      yield;
    }
  },

  // A pearl let fall on the nacre: small and clear, two or three quick hops
  pearl: {
    seconds: 0.8, n: 3, rate: 40000, rms: 0.07,
    *make(tape, rand) {
      const k = rand.of(0.96, 1.05);
      for (let i = 0, t = 0.002, gap = rand.of(0.12, 0.15), much = 1; i < 6; i++, t += gap, gap *= 0.6, much *= 0.55) strike(tape, rand, t, [[3140 * k, 0.03, 0.8], [4980 * k, 0.022, 0.6], [7350 * k, 0.012, 0.35], [1890 * k, 0.012, 0.3]], much, 0.0002);
      yield;
    }
  },

  // Cotton drawn over cotton
  // A handful of rice falls into the sack's folds, on cloth, on other rice: hundreds of small hard ticks that thin out
  grain: {
    seconds: 1.7, n: 3, rms: 0.07,
    *make(tape, rand) {
      tape.burst(0, 0.12, { attack: 0.09, hold: 0.22, decay: 0.12, lo: 1500, hi: 7000, grains: 900 });
      yield;
      for (let i = 0; i < 230; i++) { const f = rand.pitch(2300, 6400); tape.burst(0.85 + 0.6 * rand() ** 1.25, 0.2 * rand.of(0.25, 1), { attack: 0.0004, decay: rand.of(0.0015, 0.004), lo: f * 0.7, hi: f * 1.5 }); }
      yield;
    }
  },

  // Water runs into the narrow neck of a clay jar: the note of the air in it climbs as it fills, and stops when it is full
  pour: {
    seconds: 3.0, n: 2, rms: 0.12,
    *make(tape, rand) {
      const long = 2.35;
      for (let i = 0; i < 120; i++) {
        const u = i / 120, at = 0.05 + long * u + rand.of(0, 0.03), f = 230 * 2 ** (1.75 * u ** 1.4) * rand.of(0.94, 1.07);
        tape.bubble(at, f, 0.34 * rand.of(0.35, 1) * (1 - 0.3 * u), rand.of(0.05, 0.2));
        if (i % 40 === 39) yield;
      }
      tape.burst(0.02, 0.16, { attack: 0.12, hold: long - 0.3, decay: 0.2, lo: 500, hi: 2600, hi2: 3600, grains: 420 });
      yield;
      for (let i = 0; i < 12; i++) tape.bubble(long + 0.1 + 0.5 * rand(), rand.pitch(600, 1700), 0.12 * rand(), 0.1);
      yield;
    }
  },

  cloth: {
    seconds: 0.95, n: 4, rms: 0.09,
    *make(tape, rand) {
      const long = rand.of(0.45, 0.8), fold = wander(rand, 1, 0.06), loud = track([[0, 0], [long * 0.25, 1], [long * 0.55, 0.45], [long * 0.75, 0.75], [long, 0]]), A = tape.filter(2100, 0.6), B = tape.filter(480), hiss = tape.noise();
      let k = 0;
      tape.add(0, long, (t) => { if ((k++ & 63) === 0) A.tune(1300 + 1900 * fold(t), 0.6); return B.run(A.run(hiss() * loud(t) * (0.15 + 0.85 * fold(t) ** 1.5)).low).high; });
      tape.burst(0.02, 0.35, { attack: 0.05, hold: long * 0.4, decay: 0.09, lo: 900, hi: 5200, grains: 260 });
      yield;
    }
  },

  // Silver rupees put down on one another
  coin: {
    seconds: 1.0, n: 5, rate: 40000, rms: 0.09,
    *make(tape, rand) {
      const n = 2 + rand() * 2 | 0;
      for (let i = 0, t = 0.002; i < n; i++, t += rand.of(0.07, 0.17)) {
        const k = rand.of(0.94, 1.07), much = i ? rand.of(0.4, 0.85) : 1;
        // A coin lying on others hardly rings; its notes stand in no simple relation
        strike(tape, rand, t, [[2380 * k, 0.045, 0.5], [4120 * k, 0.06, 0.8], [6350 * k, 0.045, 0.6], [9100 * k, 0.026, 0.4], [11900 * k, 0.014, 0.25]], 0.5 * much, 0.0002);
        strike(tape, rand, t + rand.of(0.008, 0.02), [[4260 * k, 0.03, 0.7], [6600 * k, 0.022, 0.5]], 0.24 * much, 0.0002);
        tape.burst(t, 0.4 * much, { attack: 0.0003, decay: 0.003, lo: 900, hi: 9000 });
      }
      yield;
    }
  },

  // A leaf of the account book is turned
  page: {
    seconds: 1.0, n: 3, rate: 32000, rms: 0.08,
    *make(tape, rand) {
      const long = rand.of(0.4, 0.6), A = tape.filter(2600, 0.6), B = tape.filter(700), hiss = tape.noise(), sweep = track([[0, 1500], [long * 0.6, 3900], [long, 1700]]), loud = track([[0, 0], [long * 0.35, 0.6], [long * 0.72, 1], [long, 0]]), crisp = wander(rand, 1, 0.022);
      let k = 0;
      tape.add(0, long, (t) => { if ((k++ & 63) === 0) A.tune(sweep(t), 0.7); return B.run(A.run(hiss() * loud(t) * (0.35 + 0.65 * crisp(t))).low).high; });
      tape.burst(0.03, 0.8, { attack: 0.1, hold: long * 0.4, decay: 0.05, lo: 1200, hi: 7500, grains: 170, crumb: 0.0006 });
      yield;
      tape.burst(long * 0.96, 0.6, { attack: 0.002, decay: 0.016, lo: 180, hi: 1500 }); // (it falls flat)
    }
  },

  // The thumb goes down on the paper and is rolled a little
  thumb: {
    seconds: 0.55, n: 2, rms: 0.09,
    *make(tape, rand) {
      tape.ring(0.001, 138, 0.01, 0.5, { attack: 0.003, bend: 0.4 });
      tape.burst(0, 1.4, { attack: 0.003, decay: 0.013, lo: 150, hi: 800 });
      tape.burst(0.08, 0.2, { attack: 0.07, hold: 0.08, decay: 0.04, lo: 900, hi: 4200, grains: 900 });
      yield;
    }
  },

  // --- For js/chapters/buyer.js ---
  // Pearls that run about in a brass bowl: many small knocks, each of them wakes the bowl a little
  grains: {
    seconds: 0.5, n: 5, rate: 40000, rms: 0.06,
    *make(tape, rand) {
      const k = rand.of(0.97, 1.03);
      for (const t of rand.times(0.002, 0.3, 0.013, 0.9)) {
        const much = rand.of(0.15, 1) ** 2 * (1 - t / 0.42), small = rand.of(0.85, 1.3);
        strike(tape, rand, t, [[3350 * small, 0.007, 0.8], [5200 * small, 0.005, 0.6], [7900 * small, 0.003, 0.3], [2140 * k, 0.05, 0.16], [3620 * k, 0.04, 0.12], [5480 * k, 0.03, 0.08]], much, 0.0003);
      }
      yield;
    }
  },

  // A small brass pan on its threads is touched; also a cup, and the switch in the window
  ting: {
    seconds: 1.1, n: 3, rate: 40000, rms: 0.05,
    *make(tape, rand) {
      const k = rand.of(0.97, 1.04);
      strike(tape, rand, 0.002, [[2870 * k, 0.2, 0.7], [2884 * k, 0.17, 0.5], [6120 * k, 0.1, 0.4], [9870 * k, 0.05, 0.2], [1180 * k, 0.02, 0.3]], 0.7, 0.0003);
      tape.burst(0, 0.2, { attack: 0.0003, decay: 0.002, lo: 1200, hi: 9000 });
      yield;
    }
  },

  // The whistle of a steamer far out: two pipes that do not quite agree, and the breath in them
  horn: {
    seconds: 3.4, n: 1, rms: 0.09,
    *make(tape, rand) {
      for (const [f, much] of [[176, 1], [221.5, 0.7], [353, 0.34], [443, 0.22], [531, 0.12]]) for (let i = 0; i < 24; i++) tape.ring(0.02 + i * 0.085, f * rand.of(0.9985, 1.0015), 0.2, much * 0.2 * Math.min(1, (i + 1) / 5), { attack: 0.07 });
      yield;
      tape.burst(0, 0.12, { attack: 0.2, hold: 1.7, decay: 0.3, lo: 300, hi: 1500 });
      yield;
    }
  }
};

export { THINGS };
