import assert from 'node:assert/strict';
import test from 'node:test';
import { VisitGuard, browserAdvice, troubles } from '../js/recovery.js';

const store = () => {
  const kept = new Map();
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
};
// A phone with one or more tabs: storage they share, and a clock
function phone() {
  const local = store();
  let clock = 1e12;
  return {
    wait: (ms) => { clock += ms; },
    tab: (session = store()) => ({ session, visit: () => new VisitGuard({ local, session, now: () => clock }) })
  };
}

test('a page killed while loading or in its first minute is noticed at the next start', () => {
  const p = phone(), tab = p.tab();
  assert.equal(tab.visit().begin(), null, 'the first visit follows none');
  p.wait(9000);
  assert.equal(tab.visit().begin(), 'loading');
  const second = tab.visit();
  second.begin();
  second.playing();
  for (let i = 0; i < 300; i++) { p.wait(100); assert.equal(second.tick(100), false); }
  assert.equal(tab.visit().begin(), 'playing', 'the browser starts it again at once');
});

test('a visit that ended without a word left behind how it was going', () => {
  const p = phone(), tab = p.tab(), first = tab.visit();
  first.about = () => ({ area: 'riffa', level: 3, seconds: 41, phase: 'nonsense' });
  first.begin();
  assert.equal(first.last, null);
  first.playing();
  const next = tab.visit();
  assert.equal(next.begin(), 'playing');
  assert.deepEqual([next.last.area, next.last.level, next.last.seconds], ['riffa', 3, 41]);
});

test('good visits, clean ends and the background leave nothing behind', () => {
  const p = phone(), tab = p.tab();
  const good = tab.visit();
  good.begin();
  good.playing();
  let safe = 0;
  for (let i = 0; i < 700; i++) { p.wait(100); safe += good.tick(100); }
  assert.equal(safe, 1, 'told once');
  assert.equal(tab.visit().begin(), null);
  const left = tab.visit();
  left.begin();
  left.end();
  assert.equal(tab.visit().begin(), null, 'the page was closed or loaded again');
  const away = tab.visit();
  away.begin();
  away.playing();
  away.aside(true);
  assert.equal(tab.visit().begin(), null, 'killed in the background');
  const back = tab.visit();
  back.begin();
  back.playing();
  back.aside(true);
  back.aside(false);
  assert.equal(tab.visit().begin(), 'playing');
});

test('another open tab is not a breakdown, one that died long ago is', () => {
  const p = phone(), first = p.tab().visit();
  first.begin();
  first.playing();
  p.wait(6000);
  first.tick(6000);
  p.wait(3000);
  assert.equal(p.tab().visit().begin(), null);
  p.wait(60000);
  assert.equal(p.tab().visit().begin(), 'loading');
  p.wait(2 * 86400000);
  assert.equal(p.tab().visit().begin(), null, 'too long ago to matter');
});

test('without storage it stays quiet', () => {
  const broken = { getItem() { throw Error(); }, setItem() { throw Error(); }, removeItem() { throw Error(); } };
  for (const storage of [undefined, broken]) {
    const v = new VisitGuard({ local: storage, session: storage });
    assert.equal(v.begin(), null);
    v.playing();
    v.aside(true);
    v.aside(false);
    assert.equal(v.tick(1e6), true);
    v.end();
  }
});

test('each browser without WebGPU gets advice that fits it', () => {
  const iphone = browserAdvice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)', touchPoints: 5 });
  assert.match(iphone.lines.join(' '), /iOS 26.*Safari/);
  assert.ok(iphone.copy);
  const ipad = browserAdvice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', touchPoints: 5 });
  assert.match(ipad.lines.join(' '), /iPad/);
  const android = browserAdvice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; K)', touchPoints: 5 });
  assert.match(android.lines.join(' '), /Android 12.*Chrome.*Instagram/s);
  assert.match(browserAdvice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; K)', hasAPI: true }).lines[0], /no graphics chip/);
  const desktop = browserAdvice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  assert.ok(!desktop.copy && desktop.lines.length === 1);
});

test('what went wrong is told for every try, the last four', () => {
  const session = store();
  assert.equal(troubles(session, 'lost'), 'lost');
  assert.equal(troubles(session, 'lost again'), '1. lost\n2. lost again');
  for (const more of ['c', 'd', 'e']) troubles(session, more);
  assert.equal(troubles(session, 'f'), '1. c\n2. d\n3. e\n4. f');
  assert.equal(troubles(null, 'without storage'), 'without storage');
});
