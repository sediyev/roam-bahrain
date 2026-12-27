import { Tape, chance } from './synth.js';
import { NATURE } from './synth-nature.js';
import { PEOPLE } from './synth-people.js';
import { THINGS } from './synth-things.js';

// Every sound there is: { seconds, loop, n: how many different ones, rms: how loud, rate (24000 unless it says so), make }
const CATALOGUE = { ...NATURE, ...PEOPLE, ...THINGS };
const seedOf = (name, i) => { let h = 2166136261; for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return ((h >>> 0) % 9973) + i * 101 + 1; };

/** Works out the i-th sound of a name in pieces (a generator, so that it can wait between them); returns the numbers */
function* render(name, i = 0) {
  const { seconds, rate, loop, rms, make } = CATALOGUE[name], seed = seedOf(name, i), tape = new Tape(seconds, { rate, loop, seed });
  yield* make(tape, chance(seed), i);
  return yield* tape.done(rms);
}

export { CATALOGUE, render };
