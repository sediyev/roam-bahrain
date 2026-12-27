// The sums of the season: node pearling/tests/reckoning.mjs
import assert from 'node:assert/strict';
import { SHARES, pearlIn, reckon } from '../js/reckoning.js';
import { mulberry32 } from '../js/engine/random.js';

assert.equal(SHARES, 37);
const plain = reckon({ owed: 264, advance: 60, pearls: [], shells: 30 });
assert.equal(plain.boat + plain.food + plain.left, plain.price);
assert.ok(plain.share > 180 && plain.share < 320, `a plain season pays ${plain.share}`);
assert.ok(plain.after > 0, 'and leaves the diver in debt');

let free = 0, freeAnyway = 0, kinds = {}, shares = 0;
const N = 4000;
for (let i = 0; i < N; i++) {
  const rand = mulberry32(i + 1), pearls = [];
  let dry = 0;
  for (let k = 0; k < 14; k++) { const p = pearlIn(rand, dry); dry = p ? 0 : dry + 1; if (p) { pearls.push(p); kinds[p.kind] = (kinds[p.kind] || 0) + 1; } }
  const r = reckon({ owed: 264, advance: 0, pearls, shells: 36 });
  shares += r.share;
  if (r.free) free++;
  if (reckon({ owed: 264, advance: 120, pearls, shells: 36 }).free) freeAnyway++;
}
console.log(`mean share Rs ${(shares / N).toFixed(0)}; per season`, Object.fromEntries(Object.entries(kinds).map(([k, n]) => [k, +(n / N).toFixed(2)])));
console.log(`free of debt: ${(free / N * 100).toFixed(1)} % without an advance, ${(freeAnyway / N * 100).toFixed(1)} % with the larger one`);
assert.ok(free / N < 0.15 && freeAnyway / N < 0.06);

// Seven seasons one after the other, the debt carried over: hardly anybody gets out of the book, and nobody sinks without end
const seven = (advance, winter) => {
  const men = 4000, rand = mulberry32(99);
  let out = 0, end = 0, worst = 0;
  for (let i = 0; i < men; i++) {
    let owed = 264, free = false;
    for (let year = 0; year < 7 && !free; year++) {
      const pearls = [];
      for (let n = 0, dry = 0; n < 12; n++) { const p = pearlIn(rand, dry); dry = p ? 0 : dry + 1; if (p) pearls.push(p); }
      const a = reckon({ owed, advance, pearls, shells: 26, luck: 0.75 + rand() * 0.45 });
      free = a.free;
      owed = free ? 0 : a.after + a[winter];
    }
    out += free / men;
    end += owed / men;
    worst = Math.max(worst, owed);
  }
  console.log(`seven years, Rs ${advance} each May, ${winter}: ${(out * 100).toFixed(1)} % get out of the book, Rs ${end.toFixed(0)} owed at the end, at most ${worst}`);
  return { out, worst };
};
assert.ok(seven(60, 'winter').out < 0.35);
assert.ok(seven(120, 'winter').worst < 3000);
seven(0, 'lean');
