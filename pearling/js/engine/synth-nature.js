import { TAU, clamp, ease, track, wander } from './synth.js';

// Water, wind and animals. Each: { seconds, loop, n: how many different ones, rms: how loud, rate, make: a generator that writes on the tape }

/** Drops and bubbles after something has gone into the water: n of them within `long` s, many at first */
function drops(tape, rand, at, n, long, much, low = 350, high = 2200) {
  for (let i = 0; i < n; i++) { const w = rand() ** 1.7; tape.bubble(at + w * long, rand.pitch(low, high), much * (0.15 + rand() ** 3) * (1 - 0.7 * w), rand.of(0.02, 0.3)); }
}

const NATURE = {
  // Small waves on the sand of a harbour. Each one breaks, runs up hissing, and draws back; between them only the sea far out
  surf: {
    seconds: 23, loop: true, rms: 0.1,
    *make(tape, rand) {
      const slow = wander(rand, 23, 3.1), F = tape.filter(500), G = tape.filter(90);
      yield* tape.bed((t, w) => { const s = slow(t); if (((t * tape.rate) & 63) === 0) F.tune(330 + 260 * s, 0.6); return G.run(F.run(w).low).high * (0.075 + 0.07 * s); });
      for (let at = 0.4; at < 22; at += rand.of(3.1, 5.9)) {
        const big = rand.of(0.55, 1), long = rand.of(0.8, 1.25), seed = 100 + at * 10 | 0;
        // It rises and topples: dark at first, brightest as it breaks
        yield* tape.swell(at, 0.95 * big, { attack: 0.42 * long, hold: 0.55, decay: 0.8 * long, lo: 90, hi: 480, hi2: 240, seed });
        yield* tape.swell(at + 0.3 * long, 0.42 * big, { attack: 0.3 * long, hold: 0.45, decay: 0.85 * long, lo: 240, hi: 1750, hi2: 520, seed: seed + 1 });
        // The froth: thousands of little bubbles that burst on the sand
        yield* tape.swell(at + 0.7 * long, 0.085 * big, { attack: 0.5 * long, hold: 0.7, decay: 1.05 * long, lo: 700, hi: 4200, hi2: 1700, seed: seed + 2 });
        yield* tape.swell(at + 0.9 * long, 0.11 * big, { attack: 0.5, hold: 0.8, decay: 0.9, lo: 1200, hi: 5200, hi2: 3000, grains: 900, crumb: 0.0009, seed: seed + 3 });
        // And back over the wet sand
        yield* tape.swell(at + 2.5 * long, 0.075 * big, { attack: 0.6, hold: 0.5, decay: 0.9, lo: 380, hi: 1900, hi2: 900, seed: seed + 4 });
        drops(tape, rand, at + 0.5, 14, 2.4, 0.03 * big, 300, 1300);
        yield;
      }
    }
  },

  // Dry palm that burns: a breath of flame, much fine crackling, and now and then a knot that bursts
  fire: {
    seconds: 13, loop: true, rms: 0.07,
    *make(tape, rand) {
      const slow = wander(rand, 13, 0.5), gust = wander(rand, 13, 0.13), F = tape.filter(300, 0.7), G = tape.filter(70);
      yield* tape.bed((t, w) => { if (((t * tape.rate) & 63) === 0) F.tune(190 + 330 * slow(t), 0.7); return G.run(F.run(w).low).high * (0.05 + 0.1 * slow(t) * (0.5 + 0.5 * gust(t))); });
      yield;
      for (let at = 0.01; at < 12.9; at += -0.028 * Math.log(1 - 0.96 * rand())) {
        const big = rand() ** 5, f = rand.pitch(1300, 6500);
        tape.burst(at, 0.03 + 0.3 * big, { attack: 0.0003, decay: 0.0012 + 0.005 * big, lo: f * 0.55, hi: f * 1.6 });
        if (big > 0.5) tape.ring(at, rand.pitch(500, 1300), 0.006, 0.2 * big);
        if (rand() < 0.02) yield;
      }
      for (let i = 0; i < 5; i++) { const at = rand.of(0.4, 12); tape.burst(at, 0.55, { attack: 0.0004, decay: 0.012, lo: 260, hi: 2600 }); for (let k = 0; k < 6; k++) tape.burst(at + 0.02 + 0.14 * rand(), 0.12, { attack: 0.0003, decay: 0.002, lo: 1800, hi: 7000 }); }
      yield;
    }
  },

  // A dry branch takes fire: it breathes in, and stands in flames
  catch: {
    seconds: 1.7, n: 2, rms: 0.11,
    *make(tape, rand) {
      tape.burst(0.0, 0.6, { attack: 0.35, hold: 0.25, decay: 0.42, lo: 90, hi: 520, hi2: 1100 });
      tape.burst(0.12, 0.18, { attack: 0.25, hold: 0.2, decay: 0.35, lo: 700, hi: 3600 });
      yield;
      for (let i = 0; i < 90; i++) { const u = rand(), f = rand.pitch(1500, 6500); tape.burst(0.15 + 1.35 * u, (0.05 + 0.22 * rand() ** 3) * Math.sin(Math.PI * u) ** 0.5, { attack: 0.0003, decay: rand.of(0.001, 0.004), lo: f * 0.6, hi: f * 1.6 }); }
      yield;
    }
  },

  // Fire held into the sea
  hiss: {
    seconds: 1.9, n: 4, rms: 0.09,
    *make(tape, rand) {
      const long = rand.of(0.35, 0.6);
      tape.burst(0, 0.5, { attack: 0.012, hold: long * 0.5, decay: 0.16, lo: 1700, hi: 9000, hi2: 5200 });
      tape.burst(0.05, 0.22, { attack: 0.05, hold: long, decay: 0.42, lo: 2600, hi: 9000, hi2: 4200, grains: 700 });
      tape.burst(0.005, 0.3, { attack: 0.01, decay: 0.07, lo: 160, hi: 700 });
      yield;
      for (let i = 0; i < 26; i++) tape.bubble(0.05 + 1.1 * rand() ** 1.4, rand.pitch(500, 2100), 0.09 * rand() ** 1.5, rand.of(0.05, 0.25));
      yield;
    }
  },

  // Water that laps at a wooden hull lying still
  lap: {
    seconds: 17, loop: true, rms: 0.09,
    *make(tape, rand) {
      const slow = wander(rand, 17, 1.4), F = tape.filter(700, 0.6), G = tape.filter(160);
      yield* tape.bed((t, w) => G.run(F.run(w).low).high * (0.012 + 0.03 * slow(t) ** 2));
      for (let at = 0.2; at < 16.6; at += rand.of(0.7, 2.6)) {
        const big = 0.25 + 0.75 * rand() ** 1.6;
        tape.burst(at, 0.9 * big, { attack: rand.of(0.012, 0.045), decay: rand.of(0.05, 0.1), lo: 110, hi: rand.of(420, 700), hi2: 240, seed: at * 97 | 0 });
        tape.burst(at + 0.05, 0.1 * big, { attack: 0.09, hold: 0.05, decay: rand.of(0.18, 0.4), lo: 600, hi: 3400, hi2: 1500, seed: at * 91 | 0 });
        drops(tape, rand, at + 0.02, 5 + big * 9 | 0, rand.of(0.35, 0.9), 0.34 * big, 230, 1150);
        yield;
      }
    }
  },

  // The same hull under way: water runs along the planks, gurgles under the bow and hisses astern
  run: {
    seconds: 13, loop: true, rms: 0.1,
    *make(tape, rand) {
      const wave = wander(rand, 13, 1.05), slow = wander(rand, 13, 3.3), F = tape.filter(1500, 0.6), G = tape.filter(240), H = tape.filter(420, 0.8), I = tape.filter(110);
      let k = 0;
      yield* tape.bed((t, w) => {
        const v = wave(t);
        if ((k++ & 63) === 0) F.tune(900 + 1500 * v, 0.6);
        return G.run(F.run(w).low).high * (0.1 + 0.16 * v + 0.07 * slow(t));
      });
      yield* tape.bed((t, w) => I.run(H.run(w).low).high * (0.05 + 0.24 * wave(t + 0.25) ** 2));
      for (let i = 0; i < 900; i++) {
        const at = rand() * 13;
        tape.bubble(at, rand.pitch(420, 2400), 0.22 * rand() ** 3 * (0.3 + wave(at)), rand.of(0, 0.25));
        if ((i & 31) === 31) yield;
      }
      for (let i = 0; i < 60; i++) { if ((i & 15) === 15) yield; const at = rand() * 13; tape.bubble(at, rand.pitch(150, 400), 0.3 * rand() ** 2 * (0.2 + wave(at)), rand.of(0.05, 0.4)); }
    }
  },

  // Wind over open land and flat water: it has no tone of its own, one hears it round one's ears
  wind: {
    seconds: 19, loop: true, rate: 16000, rms: 0.09,
    *make(tape, rand) {
      const gust = wander(rand, 19, 2.6), quick = wander(rand, 19, 0.45), A = tape.filter(200, 0.6), B = tape.filter(700, 0.7), C = tape.filter(45), D = tape.filter(300);
      let k = 0, g = 0;
      const blow = (t) => 0.16 + 0.84 * gust(t) * (0.78 + 0.22 * quick(t));
      yield* tape.bed((t, w) => { if ((k++ & 63) === 0) { g = blow(t); A.tune(110 + 300 * g, 0.55); } return C.run(A.run(w).low * g).high; });
      yield* tape.bed((t, w) => { if ((k++ & 63) === 0) { g = blow(t); B.tune(420 + 780 * g, 0.7); } return D.run(B.run(w).low).high * 0.2 * g * g; });
    }
  },

  // Wind in ropes, yard and mast: each rope hums as fast as the gust that meets it, several a little out of step
  rigging: {
    seconds: 19, loop: true, rate: 16000, rms: 0.08,
    *make(tape, rand) {
      const gust = wander(rand, 19, 2.3), quick = wander(rand, 19, 0.4), A = tape.filter(200, 0.6), B = tape.filter(800, 0.7), C = tape.filter(60), D = tape.filter(300);
      let k = 0, g = 0;
      const blow = (t) => 0.2 + 0.8 * gust(t) * (0.75 + 0.25 * quick(t));
      yield* tape.bed((t, w) => { if ((k++ & 63) === 0) { g = blow(t); A.tune(120 + 340 * g, 0.55); } return C.run(A.run(w).low * g * 0.8).high; });
      yield* tape.bed((t, w) => { if ((k++ & 63) === 0) { g = blow(t); B.tune(460 + 1000 * g, 0.7); } return D.run(B.run(w).low).high * 0.22 * g * g; });
      for (const f of [168, 236, 331, 452, 640]) {
        const own = wander(rand, 19, 1.7), R = tape.filter(f, 9);
        let h = 0;
        yield* tape.bed((t, w) => {
          if ((k++ & 63) === 0) { h = 0.3 + 0.7 * (0.5 * own(t) + 0.5 * gust(t)); R.tune(f * (0.72 + 0.42 * h), 9 + 9 * h); }
          return R.run(w).band * 1.15 * h ** 4 * (168 / f) ** 0.4;
        });
      }
    }
  },

  // A sail that shakes: heavy cloth thrown from side to side, and its edge fluttering
  flap: {
    seconds: 11, loop: true, rms: 0.1,
    *make(tape, rand) {
      const F = tape.filter(420, 0.6), G = tape.filter(90), slow = wander(rand, 11, 0.9), quick = wander(rand, 11, 0.11);
      let k = 0;
      yield* tape.bed((t, w) => { const v = (0.3 + 0.7 * slow(t)) * quick(t); if ((k++ & 63) === 0) F.tune(320 + 1500 * v, 0.6); return G.run(F.run(w).low).high * (0.04 + 0.34 * v); });
      for (let at = 0; at < 10.8; at += rand.of(0.26, 0.72)) {
        const big = 0.16 + 0.84 * rand() ** 1.9;
        tape.burst(at, 1.1 * big, { attack: 0.012, decay: rand.of(0.05, 0.085), lo: 70, hi: rand.of(300, 480), hi2: 160, seed: 300 + at * 50 | 0 });
        tape.burst(at + 0.006, 0.5 * big ** 2, { attack: 0.004, decay: rand.of(0.018, 0.04), lo: 380, hi: rand.of(1400, 2400), hi2: 700, seed: 301 + at * 50 | 0 });
        for (let j = 0, u = at + rand.of(0.06, 0.12), n = rand() * 5 | 0; j < n; j++, u += rand.of(0.05, 0.1)) tape.burst(u, 0.22 * big * rand(), { attack: 0.006, decay: 0.022, lo: 260, hi: 1700, seed: 700 + u * 90 | 0 });
        yield;
      }
    }
  },

  // The head under water: the ear hears its own blood and the far noise of the sea as one low hum
  under: {
    seconds: 13, loop: true, rate: 12000, rms: 0.1,
    *make(tape, rand) {
      const slow = wander(rand, 13, 2.7), other = wander(rand, 13, 1.9), A = tape.filter(130, 0.8), B = tape.filter(62, 2.2), C = tape.filter(330, 0.5), D = tape.filter(620, 0.6);
      let k = 0;
      yield* tape.bed((t, w) => {
        if ((k++ & 127) === 0) { A.tune(120 + 70 * slow(t), 0.8); C.tune(260 + 160 * other(t), 0.7); }
        return A.run(w).low * (0.6 + 0.4 * slow(t)) + B.run(w).band * 0.3 + C.run(D.run(w).low).band * 0.42 * (0.4 + 0.6 * other(t));
      });
      for (let i = 0; i < 16; i++) tape.bubble(rand() * 13, rand.pitch(140, 420), 0.05 * rand() ** 2, 0.2);
    }
  },

  // A spring in the sea bed, heard under water: the water presses out of the ground, and the sand it lifts rustles like silk
  well: {
    seconds: 11, loop: true, rms: 0.1,
    *make(tape, rand) {
      const slow = wander(rand, 11, 0.7), fast = wander(rand, 11, 0.16), A = tape.filter(210, 1.1), B = tape.filter(95, 1.6), C = tape.filter(2600, 0.7), D = tape.filter(1300);
      let k = 0;
      yield* tape.bed((t, w) => {
        if ((k++ & 63) === 0) { A.tune(170 + 120 * slow(t), 1.1); C.tune(2100 + 1500 * fast(t), 0.7); }
        return A.run(w).band * (0.5 + 0.4 * fast(t)) + B.run(w).low * 0.4 + D.run(C.run(w).low).high * 0.16 * (0.3 + 0.9 * fast(t) * slow(t));
      });
      for (let i = 0; i < 70; i++) { tape.bubble(rand() * 11, rand.pitch(160, 520), 0.09 * rand() ** 2, 0.15); if (i % 16 === 15) yield; }
    }
  },

  // Water that runs out of a skin into a jar of clay: the stream, and the hollow voice of the jar round it
  stream: {
    seconds: 11, loop: true, rms: 0.12,
    *make(tape, rand) {
      const wave = wander(rand, 11, 0.21), slow = wander(rand, 11, 1.1), F = tape.filter(1900, 0.6), G = tape.filter(420), H = tape.filter(330, 7), I = tape.filter(690, 6);
      let k = 0;
      yield* tape.bed((t, w) => {
        if ((k++ & 63) === 0) { F.tune(1500 + 1300 * wave(t), 0.6); H.tune(300 + 60 * slow(t), 7); I.tune(650 + 130 * slow(t), 6); }
        const x = F.run(w).low;
        return G.run(x).high * (0.08 + 0.14 * wave(t)) + (H.run(x).band * 0.5 + I.run(x).band * 0.3) * (0.4 + 0.6 * wave(t));
      });
      for (let i = 0; i < 760; i++) { const at = rand() * 11; tape.bubble(at, rand.pitch(380, 1900), 0.3 * rand() ** 3 * (0.4 + wave(at)), rand.of(0, 0.3)); if ((i & 31) === 31) yield; }
    }
  },

  bubbles: {
    seconds: 2.4, n: 4, rms: 0.13,
    *make(tape, rand) {
      const F = 60 + rand() * 30 | 0;
      for (let i = 0; i < F; i++) { const w = rand() ** 1.5; tape.bubble(0.01 + w * 1.7, rand.pitch(210, 1300) * (1 + 0.35 * w), 0.4 * rand() ** 2 * (1 - 0.75 * w), rand.of(0.08, 0.35)); if (i % 16 === 15) yield; }
      tape.burst(0, 0.18, { attack: 0.05, decay: 0.24, lo: 150, hi: 800, hi2: 400 });
      yield* tape.colour(1700);
    }
  },

  splash: {
    seconds: 1.5, n: 4, rms: 0.17,
    *make(tape, rand) {
      const big = rand.of(0.8, 1.1);
      tape.burst(0, 0.8 * big, { attack: 0.004, decay: 0.05, lo: 120, hi: 900, hi2: 300 });
      tape.burst(0.012, 0.55 * big, { attack: 0.012, hold: 0.03, decay: rand.of(0.09, 0.16), lo: 380, hi: 3300, hi2: 1200 });
      tape.burst(0.06, 0.15, { attack: 0.05, hold: 0.05, decay: 0.24, lo: 1100, hi: 4800, hi2: 2400, grains: 700 });
      yield;
      drops(tape, rand, 0.05, 34, 1.0, 0.3);
    }
  },

  // Under with the stone: the water closes over the head, and at once all is dull
  dive: {
    seconds: 3.2, n: 2, rms: 0.19,
    *make(tape, rand) {
      tape.burst(0, 1, { attack: 0.02, hold: 0.05, decay: 0.12, lo: 90, hi: 1300, hi2: 260 });
      tape.burst(0.03, 0.4, { attack: 0.03, hold: 0.08, decay: 0.13, lo: 500, hi: 4600, hi2: 500 });
      yield;
      tape.burst(0.2, 0.75, { attack: 0.12, hold: 0.35, decay: 0.6, lo: 60, hi: 420, hi2: 150 });
      yield;
      for (let i = 0; i < 130; i++) { const w = rand() ** 1.4; tape.bubble(0.14 + w * 2.2, rand.pitch(170, 1000), 0.36 * rand() ** 1.7 * (1 - 0.8 * w), rand.of(0.05, 0.35)); if (i % 40 === 39) yield; }
    }
  },

  anchor: {
    seconds: 4.2, n: 1, rms: 0.2,
    *make(tape, rand) {
      // The iron goes over the rail and in, the rope runs out after it
      tape.ring(0.01, 168, 0.05, 0.5, { bend: 0.2 });
      tape.burst(0.01, 0.4, { attack: 0.002, decay: 0.03, lo: 200, hi: 1800 });
      tape.burst(0.34, 1.25, { attack: 0.006, decay: 0.1, lo: 60, hi: 700, hi2: 200 });
      tape.ring(0.36, 74, 0.13, 0.6, { bend: 0.9, attack: 0.01 });
      tape.burst(0.37, 0.7, { attack: 0.02, hold: 0.08, decay: 0.24, lo: 350, hi: 4800, hi2: 1300 });
      yield;
      tape.burst(0.6, 0.25, { attack: 0.12, hold: 0.1, decay: 0.45, lo: 900, hi: 5200, hi2: 2200, grains: 600 });
      for (let i = 0; i < 5; i++) { drops(tape, rand, 0.42, 18, 2.4, 0.33, 160, 1300); yield; }
      yield;
      for (let t = 0.44, gap = 0.021; t < 3.1; t += gap * rand.of(0.7, 1.35), gap *= 1.012) tape.burst(t, 0.17 * rand.of(0.5, 1) * (1 - ease((t - 1.6) / 1.5)), { attack: 0.001, decay: 0.009, lo: 260, hi: rand.of(900, 1700), seed: t * 1000 | 0 });
      tape.ring(3.14, 210, 0.03, 0.12);
    }
  },

  // Gulls off the shore: a harsh voice that breaks upwards and falls. Some call once, some go on
  gulls: {
    seconds: 2.9, n: 6, rms: 0.12,
    *make(tape, rand, i) {
      const own = rand.pitch(720, 980), calls = [1, 1, 2, 3, 5, 6][i], long = calls > 3 ? 0.24 : 0.46;
      for (let c = 0, at = 0.01; c < calls; c++) {
        const d = rand.near(c ? long : long * 1.15, 0.14), f = own * rand.of(0.95, 1.05) * (1 - c * 0.018), strong = c ? rand.of(0.6, 0.95) * (1 - 0.1 * c) : 1, top = rand.of(1.32, 1.5), end = rand.of(0.82, 1);
        const f0 = track([[0, f * 0.94], [d * 0.16, f * top], [d * 0.45, f * top * 0.95], [d, f * end]]), loud = track([[0, 0], [d * 0.09, 0.75], [d * 0.35, 1], [d * 0.7, 0.55], [d, 0]]);
        yield* tape.voice(at, d + 0.02, { f0, loud: (t) => loud(t) * strong, mouth: (t, F) => { const o = Math.sin(Math.PI * clamp(t / d)); F[0] = 1250 + 450 * o; F[1] = 2500 + 500 * o; F[2] = 4100; F[3] = 6200; }, breath: 0.16, dull: 7000, rough: 0.35, wide: 3.2 });
        at += d + rand.of(0.035, 0.1) + (calls < 4 ? 0.12 : 0);
        yield;
      }
      yield* tape.colour(700, 0.6, 'high');
      yield* tape.echo([[0.09, 0.05], [0.17, 0.035]], 1800);
    }
  },

  // Waders on the sand at low water: clear whistled notes, falling
  wader: {
    seconds: 1.5, n: 4, rms: 0.09,
    *make(tape, rand, i) {
      const n = [3, 2, 4, 1][i], f = rand.pitch(1900, 2500);
      for (let c = 0, at = 0.01; c < n; c++) {
        const d = (c ? 0.13 : 0.2) * rand.near(1, 0.12), g = f * (1 - 0.05 * c), hum = rand.of(24, 32);
        let p = 0;
        tape.add(at, d, (t) => {
          const u = t / d;
          p += TAU * g * (1.05 - 0.17 * u + 0.05 * Math.sin(Math.PI * u)) / tape.rate;
          return (Math.sin(p) + 0.09 * Math.sin(2 * p) + 0.03 * Math.sin(3 * p)) * Math.sin(Math.PI * u) ** 0.7 * (0.9 + 0.1 * Math.sin(TAU * hum * t)) * (c ? 0.8 : 1);
        });
        at += d + rand.of(0.05, 0.09);
      }
      yield* tape.echo([[0.05, 0.05], [0.11, 0.035]], 2500);
      yield;
    }
  },

  // A donkey: breath drawn in on a high thin note, thrown out on a low torn one, again and again, and it dies away in grunts
  bray: {
    seconds: 6.4, n: 2, rms: 0.17,
    *make(tape, rand) {
      const low = rand.of(148, 172), cycles = 6;
      for (let c = 0, at = 0.02; c < cycles; c++) {
        const strong = [0.45, 0.85, 1, 0.95, 0.75, 0.42][c], a = rand.of(0.34, 0.46) * (c ? 1 : 1.25), b = rand.of(0.42, 0.58), high = rand.of(470, 610) * (1 + 0.06 * c);
        const up = track([[0, high * 0.7], [a * 0.35, high], [a * 0.8, high * 1.12], [a, high * 0.8]]), upLoud = track([[0, 0], [a * 0.3, 0.75], [a * 0.75, 0.65], [a, 0]]);
        yield* tape.voice(at, a + 0.02, { f0: up, loud: (t) => upLoud(t) * strong * 0.6, mouth: (t, F) => { F[0] = 760; F[1] = 1560; F[2] = 2700; F[3] = 3900; }, breath: 0.42, dull: 3200, rough: 0.2, wide: 2.4 });
        yield;
        const down = track([[0, low * 1.5], [b * 0.2, low * 1.18], [b * 0.7, low], [b, low * 0.72]]), downLoud = track([[0, 0], [b * 0.08, 1], [b * 0.55, 0.8], [b, 0]]);
        yield* tape.voice(at + a + 0.02, b + 0.02, { f0: down, loud: (t) => downLoud(t) * strong, mouth: (t, F) => { const o = 1 - 0.3 * clamp(t / b); F[0] = 560 * o; F[1] = 1080 * o; F[2] = 1900; F[3] = 3000; }, breath: 0.22, dull: 3000, rough: 0.75, wide: 1.9 });
        at += a + b + rand.of(0.05, 0.11);
        yield;
      }
      yield* tape.echo([[0.06, 0.06], [0.13, 0.05]], 1500);
    }
  },

  // A sea cow comes up: a short hard breath out through a wet nose, and a longer one in
  blow: {
    seconds: 2.1, n: 2, rms: 0.15,
    *make(tape, rand) {
      tape.burst(0, 0.28, { attack: 0.02, hold: 0.05, decay: 0.12, lo: 160, hi: 1400, hi2: 500 });
      tape.burst(0.08, 0.95, { attack: 0.018, hold: rand.of(0.14, 0.2), decay: 0.16, lo: 420, hi: 3400, hi2: 1300, grains: 900 });
      yield;
      tape.burst(0.62, 0.34, { attack: 0.16, hold: rand.of(0.24, 0.34), decay: 0.2, lo: 300, hi: 1500, hi2: 2100 });
      yield;
      drops(tape, rand, 0.2, 26, 1.5, 0.07, 500, 2300);
      yield* tape.echo([[0.05, 0.05]], 1800);
    }
  },

  // Air blown through loose lips
  snort: {
    seconds: 0.95, n: 3, rms: 0.14,
    *make(tape, rand) {
      const long = rand.of(0.5, 0.72), hum = track([[0, rand.of(24, 30)], [long, rand.of(15, 19)]]), loud = track([[0, 0], [0.04, 1], [long * 0.6, 0.6], [long, 0]]), A = tape.filter(1100, 0.8), B = tape.filter(310, 1.3), C = tape.filter(170), hiss = tape.noise();
      let p = 0;
      tape.add(0, long, (t) => {
        p += hum(t) / tape.rate;
        const w = hiss() * loud(t), lips = 0.3 + 0.7 * Math.max(0, Math.sin(TAU * p)) ** 2.2;
        return C.run(A.run(w).low * 0.7 * lips + B.run(w).band * 1.3 * lips).high;
      });
      yield;
    }
  }
};

export { NATURE, drops };
