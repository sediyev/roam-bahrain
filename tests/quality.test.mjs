import assert from 'node:assert/strict';
import test from 'node:test';
import { LEVELS, FULL, CHOICES, describeDevice, rangeOf, canvasRatio, careful, Governor, Memory, createQuality } from '../js/quality.js';

// A device on paper. Its GPU takes `fixed` ms plus `pixel` ms per (scene pixel per CSS pixel) squared, more at the higher
// levels, its script `script` ms at the full level; both slow down with `heat(seconds)`. The screen shows a frame at a refresh
// of its `hz` and the page gets its next animation frame there. `stutter(t)` adds ms to a frame, `held` is the least time
// between two frames the system allows (low power mode).
const LOAD = [0.55, 0.7, 0.85, 1];
function play(governor, { hz = 60, fixed = 2, pixel = 5, script = 4, heat = () => 1, stutter = () => 0, held = 0, tells = true }, seconds, from = 0) {
  const period = 1000 / hz, log = [];
  let refresh = Math.round(from / period), busyUntil = 0;
  const end = from + seconds * 1000;
  while (refresh * period < end) {
    const now = refresh * period;
    let next = refresh + 1;
    if (governor.due(now)) {
      const { resolution, level, half } = governor.state, slow = heat(now / 1000);
      const cpu = script * LOAD[level] * slow + stutter(now), gpu = (fixed + pixel * resolution ** 2) * LOAD[level] * slow;
      busyUntil = Math.max(now, busyUntil) + Math.max(cpu, gpu);
      governor.drawn({ cpu, gpu: tells ? gpu : undefined });
      next = Math.max(next, Math.ceil(busyUntil / period - 1e-6));
      log.push({ now, resolution, level, half });
    }
    if (held) next = Math.max(next, refresh + Math.round(held / period));
    refresh = next;
  }
  const last = log.filter((f) => f.now > end - 10000), gaps = last.slice(1).map((f, i) => f.now - last[i].now);
  const fps = 1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length), even = gaps.filter((g) => Math.abs(g - 1000 / fps) < 2).length / gaps.length;
  return { fps, even, log, end, changes: log.filter((f, i) => i && (f.resolution !== log[i - 1].resolution || f.level !== log[i - 1].level || f.half !== log[i - 1].half)).length };
}
const phone = { kind: 'phone', weak: false }, desktop = { kind: 'desktop', weak: false };
const steer = (device, choice, state) => new Governor(rangeOf(device, choice), { state });

test('devices are told apart by how they are touched and how large they are', () => {
  assert.equal(describeDevice({ coarse: true, touchPoints: 5, screen: 393 }).kind, 'phone');
  assert.equal(describeDevice({ coarse: true, touchPoints: 5, screen: 820 }).kind, 'tablet');
  assert.equal(describeDevice({ coarse: false, touchPoints: 5, screen: 820, platform: 'MacIntel' }).kind, 'tablet', 'an iPad with a trackpad');
  assert.equal(describeDevice({ touchPoints: 0, screen: 900, platform: 'MacIntel' }).kind, 'desktop');
  assert.equal(describeDevice({ touchPoints: 10, screen: 800, platform: 'Win32' }).kind, 'desktop', 'a laptop whose screen can be touched');
  assert.ok(describeDevice({ coarse: true, screen: 360, memory: 2 }).weak);
  assert.ok(describeDevice({ coarse: true, screen: 360, gpu: 'arm bifrost' }).weak);
  assert.ok(!describeDevice({ coarse: true, screen: 360, memory: 8, cores: 8, gpu: 'qualcomm adreno-7xx' }).weak);
  assert.ok(!describeDevice({ coarse: true, screen: 393, gpu: 'apple' }).weak);
});

test('a desktop starts at the quality the city was made with and never goes beyond it by itself', () => {
  const g = steer(desktop, 'auto');
  assert.deepEqual(g.state, { resolution: 0.75, level: FULL, half: false });
  const { changes, fps } = play(g, { fixed: 1, pixel: 2, script: 2, hz: 144 }, 120);
  assert.equal(changes, 0);
  assert.ok(fps > 140, 'and shows every frame of a fast screen');
  assert.equal(canvasRatio(0.75, FULL, rangeOf(desktop), false), 1);
  assert.deepEqual(LEVELS[FULL], { id: 'full', ao: true, shadow: 2048, reach: 220, roofs: 1, trees: 1, props: 1, land: 1, lights: 1, cars: 1, people: 1, dpr: 2.5 });
});

test('a slow desktop goes down until its frames are in time', () => {
  const g = steer(desktop, 'auto'), { fps } = play(g, { fixed: 9, pixel: 20, script: 6 }, 60);
  assert.ok(fps > 55, `${fps}`);
  assert.ok(g.state.resolution < 0.75 || g.state.level < FULL);
});

test('a fast phone ends up sharp and at 60, within seconds', () => {
  const g = steer(phone), run = play(g, { fixed: 1, pixel: 2.2, script: 4 }, 30);
  assert.ok(run.fps > 58);
  assert.ok(g.state.resolution > 1.6, `${g.state.resolution}`);
  assert.equal(g.state.level, 2);
  assert.ok(!g.state.half);
});

test('a middling phone settles and stays put', () => {
  const g = steer(phone), device = { fixed: 5, pixel: 9, script: 9 };
  play(g, device, 60);
  const settled = { ...g.state }, run = play(g, device, 240, 60000);
  assert.ok(run.fps > 57, `${run.fps}`);
  assert.ok(run.changes <= 6, `${run.changes} changes in four minutes`);
  assert.ok(Math.abs(g.state.resolution - settled.resolution) < 0.25);
});

test('a slow phone shows a steady 30 with a good picture rather than an uneven 45', () => {
  for (const device of [{ fixed: 19, pixel: 14, script: 14 }, { fixed: 8, pixel: 4, script: 45 }]) {
    const g = steer(phone), run = play(g, device, 90);
    assert.ok(g.state.half, JSON.stringify(g.state));
    assert.ok(run.fps > 28.5 && run.fps < 31, `${run.fps}`);
    assert.ok(run.even > 0.97, `${run.even}`);
    assert.ok(g.state.resolution >= rangeOf(phone).good - 0.05, `${g.state.resolution}`);
  }
});

test('where the script is slow, detail goes before pixels', () => {
  const g = steer(phone), before = g.state.resolution;
  play(g, { fixed: 1, pixel: 2, script: 25 }, 5);
  assert.equal(g.state.level, 0);
  assert.ok(g.state.resolution >= before - 0.01);
});

test('a phone that gets hot goes down, and up again only cautiously', () => {
  const heat = (t) => (t < 600 ? 1 : t < 900 ? 1.9 : 1), device = { fixed: 3, pixel: 4.5, script: 8, heat };
  const g = steer(phone), cool = play(g, device, 590);
  const before = { ...g.state };
  const hot = play(g, device, 300, 600000);
  assert.ok(cool.fps > 58);
  assert.ok(hot.fps > 57 || (g.state.half && hot.fps > 29), `${hot.fps} ${JSON.stringify(g.state)}`);
  assert.ok(g.state.resolution < before.resolution || g.state.level < before.level || g.state.half);
  assert.ok(hot.changes < 25, `${hot.changes} changes`);
  const after = play(g, device, 30, 900000);
  assert.ok(after.changes <= 3, 'no rush back');
});

test('a 120 Hz phone is held at 60, a 120 Hz desktop is not', () => {
  const device = { hz: 120, fixed: 1, pixel: 1.5, script: 3 };
  const g = steer(phone), run = play(g, device, 30);
  assert.ok(run.fps > 59 && run.fps < 61, `${run.fps}`);
  assert.ok(g.state.resolution > 1.6);
  assert.ok(play(steer(desktop), device, 30).fps > 118);
  const slower = steer(phone);
  const steady = play(slower, { hz: 120, fixed: 19, pixel: 14, script: 14 }, 60);
  assert.ok(slower.state.half && steady.fps > 29 && steady.fps < 31 && steady.even > 0.97, `${steady.fps}`);
  assert.ok(play(steer(phone), { ...device, hz: 90 }, 30).fps > 88, 'at 90 Hz two of three would be uneven');
});

test('low power mode, which halves the frames of an idle phone, is not slowness', () => {
  const g = steer(phone, 'auto'), run = play(g, { fixed: 1, pixel: 1.5, script: 3, held: 33 }, 30);
  assert.equal(g.state.level, 2);
  assert.ok(g.state.resolution > 1.5, `${g.state.resolution}`);
  assert.ok(!g.state.half && run.fps > 29);
  play(g, { fixed: 1, pixel: 1.5, script: 3 }, 20, 30000);
  assert.equal(g.limited, 0, 'and its end is noticed');
});

test('a phone starts simple and gets more detail once it has got over the start, a step every six seconds at most', () => {
  // (as an iPhone 17 told: 5 ms of script, 6.9 ms of GPU)
  const g = steer(phone), changes = [], tell = g.onChange;
  g.onChange = (state, why) => { changes.push(state.level); tell(state, why); };
  assert.equal(g.state.level, 0);
  const device = { fixed: 3, pixel: 2.5, script: 5 };
  play(g, device, 5);
  assert.equal(changes.length, 0, 'nothing in the first seconds');
  play(g, device, 85, 5000);
  assert.ok(g.state.level >= 1 && g.state.resolution >= 1.25, JSON.stringify(g.state));
  assert.ok(changes.length <= 14, `${changes.length} changes in 90 s`);
});

test('single stutters, a hidden tab and a pause change nothing', () => {
  const start = { resolution: 1.8, level: 2 }, device = { fixed: 1, pixel: 2.2, script: 4 };
  const g = steer(phone, 'auto', start);
  assert.equal(play(g, { ...device, stutter: (t) => (Math.floor(t / 5000) !== Math.floor((t - 16) / 5000) ? 140 : 0) }, 60).changes, 0);
  assert.equal(play(g, device, 20, 400000).changes, 0, 'five minutes away');
  let t = 420000;
  for (let i = 0; i < 40; i++) assert.ok(g.due(t += 1000)); // a tab in the background, once a second
  assert.deepEqual(g.state, { ...start, half: false });
});

test('without the GPU\'s times it finds its place too', () => {
  const fast = steer(phone);
  assert.ok(play(fast, { fixed: 1, pixel: 2.2, script: 4, tells: false }, 60).fps > 57);
  assert.ok(fast.state.resolution > 1.4, `${fast.state.resolution}`);
  const slow = steer(phone), run = play(slow, { fixed: 7, pixel: 9, script: 5, tells: false }, 300);
  assert.ok(run.fps > 56 || slow.state.half, `${run.fps} ${JSON.stringify(slow.state)}`);
});

test('fast and sharp are different promises', () => {
  const [fast, sharp, auto] = ['fast', 'sharp', 'auto'].map((c) => rangeOf(phone, c));
  assert.ok(fast.max <= auto.good && fast.high < 2 && sharp.min >= auto.good && sharp.start > auto.start);
  assert.ok(rangeOf(desktop, 'sharp', 2).max > 0.75);
  for (const choice of CHOICES) {
    for (const device of [phone, desktop, { kind: 'tablet' }, { kind: 'phone', weak: true }]) {
      for (const dpr of [1, 1.5, 2, 3]) {
        const r = rangeOf(device, choice, dpr);
        assert.ok(r.floor <= r.min && r.min <= r.good && r.good <= r.max && r.start >= r.min && r.start <= r.max, `${choice} ${device.kind} ${dpr} ${JSON.stringify(r)}`);
        assert.ok(r.low <= r.level && r.level <= r.high && r.high <= FULL);
        for (let s = r.floor; s <= r.max; s += 0.05) {
          const ratio = canvasRatio(s, r.level, r, device.kind !== 'desktop');
          assert.ok(ratio >= s - 1e-9 && ratio <= r.dpr + 1e-9 && s / ratio >= 0.4, `${choice} ${device.kind} ${dpr}: scene ${s} canvas ${ratio}`);
        }
      }
    }
  }
});

test('a few frames behind the loading screen tell where to start', () => {
  const env = { coarse: true, touchPoints: 5, screen: 393 };
  const start = (fixed, pixel, script = 5, memory) => {
    const q = createQuality({ ...env, memory, cores: 8 }, { dpr: 3 }), { min, max } = q.range;
    const frames = (r) => [30, 5, 4.5, 4].map((late) => ({ resolution: r, cpu: script + late - 4, gpu: fixed + pixel * r * r + late / 10 }));
    q.measured([...frames(min), ...frames(max)]);
    return { ...q.governor.state, fits: fixed + pixel * q.governor.state.resolution ** 2, range: q.range };
  };
  const fast = start(1, 1.5);
  assert.deepEqual([fast.resolution, fast.half, fast.level], [1.8, false, 0]);
  const middling = start(3, 4);
  assert.ok(middling.resolution > 1.1 && middling.resolution < 1.6 && middling.fits < 11, JSON.stringify(middling));
  const slow = start(12, 9);
  assert.ok(slow.half && slow.fits < 24, JSON.stringify(slow));
  assert.equal(start(1, 1.5, 25).level, 0, 'its script is slow: less to do');
  const q = createQuality(env, { dpr: 3 });
  q.measured([]);
  assert.deepEqual(q.governor.state, { resolution: 1.25, level: 0, half: false }, 'nothing measured: as planned');
});

test('choice and experience are kept, broken storage is no obstacle', () => {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, now = 1e12;
  const env = { coarse: true, touchPoints: 5, screen: 393 };
  const first = createQuality(env, { storage, dpr: 3, now });
  assert.equal(first.choice, 'auto');
  first.governor.state.resolution = 1.55;
  first.remember(now);
  assert.equal(createQuality(env, { storage, dpr: 3, now: now + 1e6 }).governor.state.resolution, 1.55);
  assert.equal(createQuality(env, { storage, dpr: 3, now: now + 90 * 86400000 }).governor.state.resolution, 1.25, 'not for ever');
  first.choose('sharp');
  assert.equal(createQuality(env, { storage, dpr: 3, now }).choice, 'sharp');
  assert.equal(createQuality(env, { storage, dpr: 3, now, address: '?quality=fast&debug' }).choice, 'fast');
  assert.equal(createQuality(env, { storage, dpr: 3, now, address: '?quality=nonsense' }).choice, 'sharp');
  const broken = { getItem() { throw Error('no'); }, setItem() { throw Error('no'); } };
  assert.doesNotThrow(() => { const q = createQuality(env, { storage: broken }); q.choose('fast'); q.remember(); q.memory.brokeDown(); });
  assert.doesNotThrow(() => createQuality(env));
});

test('every breakdown makes the next start more careful, down to a floor', () => {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, now = 1e12;
  const env = { coarse: true, touchPoints: 5, screen: 393 };
  let last = Infinity;
  for (let i = 0; i < 5; i++) {
    const { range, governor, memory } = createQuality(env, { storage, dpr: 3, now });
    const cost = governor.state.resolution + governor.state.level;
    assert.ok(cost <= last && range.min <= range.start && range.start <= range.max);
    if (i && i < 4) assert.ok(cost < last || i > 2);
    last = cost;
    memory.brokeDown(now);
  }
  assert.equal(createQuality(env, { storage, dpr: 3, now }).governor.state.level, 0);
  assert.equal(createQuality(env, { storage, dpr: 3, now: now + 4 * 86400000 }).governor.state.resolution, 1.25, 'forgotten after some days');
  assert.equal(careful(rangeOf(desktop), 1).level, FULL - 1);
});
