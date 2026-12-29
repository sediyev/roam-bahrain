// The sounds, measured: nobody listens in a test. Every sound by itself, the mix of every chapter, the number of live nodes over some minutes, and starting,
// muting and hiding as in a browser. With a folder it writes what it heard there, as WAV files to listen to.
//
//     node pearling/tests/sound.cjs [folder] [only: sounds | scenes | long | live]
const { createServer } = require('node:http');
const { readFile, writeFile, mkdir } = require('node:fs/promises');
const { extname, join, normalize, resolve } = require('node:path');
const { chromium } = require('playwright');

const ROOT = join(__dirname, '..'), THREE = 'https://cdn.jsdelivr.net/npm/three@0.188.0/', PARTS = ['sounds', 'scenes', 'long', 'live'];
const only = process.argv.slice(2).filter((a) => PARTS.includes(a)), folder = process.argv.slice(2).find((a) => !PARTS.includes(a)), does = (part) => !only.length || only.includes(part);
const imports = { three: `${THREE}build/three.webgpu.js`, 'three/webgpu': `${THREE}build/three.webgpu.js`, 'three/tsl': `${THREE}build/three.tsl.js`, 'three/addons/': `${THREE}examples/jsm/` };
const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Sound</title><script type="importmap">${JSON.stringify({ imports })}</script></head><body><button id="begin">Begin</button></body></html>`;

/** Runs in the page: the tools of the test */
async function prepare() {
  const { Sound } = await import('/js/sound.js'), { CATALOGUE, render } = await import('/js/engine/synth-catalogue.js'), { heightAt } = await import('/js/land.js'), { lane } = await import('/js/lane.js');
  const chance = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const db = (v) => 20 * Math.log10(v || 1e-9), pass = (x, [b0, b1, b2, a1, a2]) => { const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; } return y; };
  /** Loudness as in ITU-R BS.1770, at 48 kHz: { whole, most: of the loudest 3 s, least: of the quietest 3 s } in LUFS */
  const loudness = (channels) => {
    const block = 4800, power = [];
    for (const c of channels) {
      const y = pass(pass(c, [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585]), [1, -2, 1, -1.99004745483398, 0.99007225036621]);
      for (let i = 0; i + block <= y.length; i += block) { let s = 0; for (let j = i; j < i + block; j++) s += y[j] * y[j]; power[i / block] = (power[i / block] || 0) + s / block; }
    }
    const level = (p) => -0.691 + 10 * Math.log10(p || 1e-12), mean = (list) => list.reduce((a, b) => a + b, 0) / (list.length || 1), over = (n) => power.slice(0, power.length - n + 1).map((_, i) => mean(power.slice(i, i + n)));
    let gated = over(4).filter((p) => level(p) > -70);
    gated = gated.filter((p) => level(p) > level(mean(gated)) - 10);
    const long = over(30).map(level);
    return { whole: level(mean(gated)), most: Math.max(...long), least: Math.min(...long) };
  };
  const look = (x) => { let top = 0, sum = 0, jump = 0, bad = 0; for (let i = 0; i < x.length; i++) { const v = x[i]; if (!Number.isFinite(v)) bad++; sum += v; top = Math.max(top, Math.abs(v)); if (i) jump = Math.max(jump, Math.abs(v - x[i - 1])); } return { top, mean: sum / x.length, jump, bad }; };
  const packed = (x) => { const out = new Int16Array(x.length); for (let i = 0; i < x.length; i++) out[i] = Math.max(-1, Math.min(1, x[i])) * 32767; const bytes = new Uint8Array(out.buffer); let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };

  // A walker, a donkey and a sea that are as in the walk, but nothing is drawn
  const GAITS = [[0.26, 0.76, 0, 0.5], [0.5, 1, 0, 0.5]];
  const beastOf = () => ({ go: 1, trot: 0, canter: 0, clock: 0, feet: [0, 1, 2, 3].map(() => ({ air: false })), step(dt, speed) { this.trot = speed > 2 ? 1 : 0; this.go = speed > 0.2 ? 1 : 0; if (this.go) this.clock += dt * (this.trot ? 1.65 : 0.95); this.feet.forEach((f, i) => { f.air = this.go > 0 && (((this.clock - GAITS[this.trot][i]) % 1) + 1) % 1 > (this.trot ? 0.5 : 0.62); }); } });
  const taleOf = () => {
    const camera = { matrixWorld: { elements: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.65, 0, 1]) } }, walker = { x: 0, y: 0, z: 0, mount: null };
    const sea = { time: 0, strength: 0.2, level: 0, heightAt: (x, z) => sea.level + 0.03 * Math.sin(x * 0.7 + sea.time) };
    /** Puts the walker there, looking to where he goes; aboard and in the water only the eyes matter */
    const stand = (x, z, y = heightAt(x, z), tall = 1.65) => { const dx = x - walker.x, dz = z - walker.z, e = camera.matrixWorld.elements; if (Math.hypot(dx, dz) > 1e-4) { const l = Math.hypot(dx, dz); e[8] = -dx / l; e[10] = -dz / l; e[0] = e[10]; e[2] = -e[8]; } walker.x = x; walker.y = y; walker.z = z; e[12] = x; e[13] = y + tall; e[14] = z; };
    return { camera, walker, sea, stand, heightAt, lane };
  };
  // What each chapter does, in short: sets and cues in about the numbers in which the chapters make them
  const every = (t, dt, s, from = 0) => Math.floor((t - from) / s) !== Math.floor((t - from - dt) / s) && t > from;
  const PLAYS = {
    souq: ['dawn', (t, dt, tale) => {
      const { lane, stand, walker } = tale, s = Math.min(t * 1.5, 88), on = t < 42;
      const p = lane.at(on ? s : 88 - (t - 42) * 3), last = tale.ahead;
      tale.ahead = p;
      walker.mount = on ? null : (tale.beast ||= { beast: beastOf() });
      walker.mount?.beast.step(dt, 3);
      if (last) stand(p.x, p.z, undefined, on ? 1.65 : 2.1);
      if (every(t, dt, 20, 3)) tale.sound.cue('page', {}), tale.sound.cue('coin');
    }],
    crossing: ['dawn', (t, dt, tale) => {
      const { stand, walker, sound, sea } = tale;
      walker.mount = tale.beast ||= { beast: beastOf() };
      walker.mount.beast.step(dt, 3.2);
      const deep = Math.max(0, Math.sin(t * 0.13)) * 0.3 - 0.08;
      sea.level = 0;
      stand(330 + t * 3.2, -160, -deep, 2.1);
      sound.set('wind', 0.3); sound.set('gulls', 0.45); sound.set('water', Math.min(0.5, 0.1 + Math.max(0, deep) * 0.9)); sound.set('song', 0.45 * Math.max(0, Math.min(1, (t - 25) / 30)), { at: { x: walker.x + 40, y: 3, z: -150 } });
      if (deep > 0.02) for (let i = 0; i < 2; i++) if (every(t, dt, 0.4, i * 0.2)) sound.cue('splash', { strength: 0.25 + 0.6 * ((t * 7) % 1) });
    }],
    sail: ['morning', (t, dt, tale) => {
      const { sound, stand } = tale, beat = Math.max(0, Math.min(1, Math.sin(t * 0.2) * 1.4)), speed = 2.2 + 2 * Math.sin(t * 0.09), singer = { x: 3.4, y: 1.6, z: 0.5 }, mast = { x: 5, y: 4.5, z: 0 };
      stand(0, 0, 0.6, 1.6);
      sound.set('water', Math.max(0, speed / 4.5)); sound.set('wind', 0.45); sound.set('sail', 0.04 + 0.7 * Math.max(0, Math.sin(t * 0.31) - 0.7), { at: mast }); sound.set('creak', 0.4, { at: mast });
      sound.set('gulls', 0.3); sound.set('song', 0.22 + 0.78 * beat, { at: singer });
      if (every(t, dt, 2.4166)) { if (beat > 0.4) sound.cue('rope', { at: { x: 2, y: 1, z: 1 }, strength: beat }); if (beat > 0.6) sound.cue('drum', { at: singer, strength: 0.8 }); }
      if (every(t, dt, 30, 10)) sound.cue('call', { at: { x: 8, y: 2, z: 0 } }), sound.cue('thud', { at: mast });
    }],
    bank: ['noon', (t, dt, tale) => {
      const { sound, stand, camera } = tale, T = t % 52, boat = { x: 0.8, y: 1, z: 1.6 }, down = T > 10 && T < 40;
      stand(1.7, 4, 0, 0.2);
      camera.matrixWorld.elements[13] = down ? -Math.min(9, (T - 10) * 1.6, (40 - T) * 1.4) : 0.2;
      const under = Math.max(0, Math.min(1, (-camera.matrixWorld.elements[13] + 0.08) / 0.16));
      sound.set('under', under); sound.set('water', down ? 0.1 : 0.3, { at: boat }); sound.set('creak', 0.35, { at: boat }); sound.set('wind', 0.12); sound.set('song', down ? 0.1 : 0.22, { at: boat });
      sound.set('heart', down ? 0.2 + 0.8 * Math.max(0, (T - 24) / 16) : T > 40 ? 0.35 * Math.max(0, 1 - (T - 40) / 6) : 0);
      if (every(T, dt, 60, 8)) sound.cue('breath');
      if (under > 0.5 && !tale.down) { tale.down = true; sound.cue('dive'); sound.cue('bubbles', { strength: 0.9 }); }
      if (under < 0.5 && tale.down) { tale.down = false; sound.cue('surface'); }
      if (down && every(t, dt, 6)) sound.cue('bubbles', { strength: 0.35 });
      if (down && every(t, dt, 4, 1)) sound.cue('shell', { strength: 0.6 });
    }],
    shells: ['dawn', (t, dt, tale) => {
      const { sound, stand } = tale;
      stand(0, 0, 0.6, 1.0);
      sound.set('water', 0.22); sound.set('creak', 0.4); sound.set('wind', 0.1); sound.set('gulls', 0.3); sound.set('souq', 0.12);
      if (every(t, dt, 1.7)) sound.cue(Math.sin(t * 5) > 0 ? 'shell' : 'knife', { at: { x: 2 * Math.sin(t * 3), y: 0.5, z: 1.8 }, strength: 0.3 });
      if (every(t, dt, 7, 2)) sound.cue('knife');
      if (every(t, dt, 7, 2.4)) sound.cue('open');
      if (every(t, dt, 14, 3.5)) sound.cue('pearl');
      if (every(t, dt, 7, 5)) sound.cue('shell');
    }],
    spring: ['noon', (t, dt, tale) => {
      const { sound, stand, camera } = tale, T = t % 60, boat = { x: 0.8, y: 1, z: 1.6 }, down = T > 8 && T < 36, well = { x: 1.6, y: -5.5, z: 7.6 };
      stand(2.2, 6.6, 0, 0.2);
      camera.matrixWorld.elements[13] = down ? -Math.min(4.9, (T - 8) * 1.4, (36 - T) * 1.3) : 0.2;
      const under = Math.max(0, Math.min(1, (-camera.matrixWorld.elements[13] + 0.08) / 0.16));
      sound.set('under', under); sound.set('water', down ? 0.08 : 0.35, { at: boat }); sound.set('creak', 0.35, { at: boat }); sound.set('wind', 0.12); sound.set('gulls', down ? 0 : 0.3);
      sound.set('well', down ? 0.05 + 0.9 * Math.exp(-0.33 * (camera.matrixWorld.elements[13] + 5.5)) : 0, { at: well });
      sound.set('heart', down ? 0.2 : 0);
      sound.set('stream', T > 46 && T < 54 ? 0.9 : 0, { at: { x: 1.6, y: 0.4, z: 6 } });
      if (under > 0.5 && !tale.down) { tale.down = true; sound.cue('dive'); sound.cue('bubbles', { strength: 0.9 }); }
      if (under < 0.5 && tale.down) { tale.down = false; sound.cue('surface'); }
      if (down && every(t, dt, 6)) sound.cue('bubbles', { strength: 0.35 });
      if (every(T, dt, 60, 39)) sound.cue('blow', { at: { x: 4, y: 0.1, z: 8 } });
      if (every(T, dt, 60, 40)) sound.cue('blow', { at: { x: 4.4, y: 0.1, z: 8.6 }, strength: 0.6 });
      if (every(T, dt, 60, 2)) sound.cue('jar');
    }],
    women: ['dawn', (t, dt, tale) => {
      // The yard, the wet sand, the fire, and at the end the voice of the neighbour
      const { sound, stand } = tale, flat = t > 15 && t < 34, fire = { x: 1, y: 0.2, z: 0 };
      stand(0, 0, 0, 1.0);
      sound.set('wind', flat ? 0.28 : 0.08); sound.set('gulls', flat ? 0.5 : 0.12); sound.set('water', flat ? 0.12 : 0); sound.set('fire', t > 34 && t < 48 ? 0.55 : 0, { at: fire }); sound.set('lullaby', t > 48 ? 0.6 : 0, { at: { x: 6, y: 1.2, z: -5 } });
      if (t < 12 && every(t, dt, 2, 3)) sound.cue('grain', { strength: 0.7 });
      if (every(t, dt, 90, 16)) sound.cue('pour', { at: fire });
      if (flat && every(t, dt, 0.62, 20)) sound.cue('step', { on: 'water', strength: 0.5 });
      if (flat && every(t, dt, 4, 22)) sound.cue('splash', { strength: 0.4 });
      if (t > 34 && every(t, dt, 6, 36)) sound.cue('hiss', { strength: 0.35 }), sound.cue('cloth', { strength: 0.35 });
      if (every(t, dt, 90, 50)) sound.cue('coin');
    }],
    home: ['evening', (t, dt, tale) => {
      // Down the lane to the beach, the song and the fire, and from half the time on the boats with the men at theirs
      const { sound, stand, lane } = tale, k = Math.min(1, t / 14), p = lane.at(22 - 20 * k), near = { x: p.x - 9 * (1 - k) - 3, y: 1.4, z: p.z + 2 }, ships = Math.max(0, Math.min(1, (t - 30) / 20));
      stand(p.x, p.z);
      sound.set('women', (0.12 + 0.88 * k) * (t > 30 ? 0.7 : 1), { at: near }); sound.set('fire', t > 6 ? 0.75 : 0, { at: near }); sound.set('gulls', 0.3); sound.set('souq', 0);
      sound.set('song', t > 30 ? 0.25 + 0.75 * ships : 0, { at: { x: p.x - 60 + 45 * ships, y: 2, z: p.z } });
      if (every(t, dt, 90, 1)) sound.cue('shout', { at: { x: p.x + 5, y: 1.2, z: p.z } });
      if (every(t, dt, 90, 16)) sound.cue('cloth'), sound.cue('catch', { at: near });
      if (every(t, dt, 5, 18)) sound.cue('hiss', { at: near });
      if (every(t, dt, 7, 36)) sound.cue('splash', { at: near, strength: 1 });
    }],
    sale: ['dusk', (t, dt, tale) => {
      const { sound, stand, lane } = tale, p = lane.at(20 + Math.min(20, t));
      stand(p.x, p.z);
      sound.set('souq', t < 30 ? 0.16 : 0.34);
      if (every(t, dt, 1.6, 12)) sound.cue('cloth', { strength: 0.5 });
      if (every(t, dt, 11, 26)) sound.cue('coin'), sound.cue('page');
    }],
    buyer: ['morning', (t, dt, tale) => {
      // In the upper room, then under way, in the street in Paris, and on the beach
      const { sound, stand } = tale, place = t < 26 ? 'room' : t < 32 ? 'way' : t < 38 ? 'paris' : 'beach';
      stand(0, 0, 60, 60);
      sound.set('sea', place === 'room' ? 0.1 : place === 'beach' ? 0.42 : 0); sound.set('gulls', place === 'room' ? 0.16 : place === 'beach' ? 0.3 : 0); sound.set('wind', place === 'beach' ? 0.2 : place === 'paris' ? 0.16 : 0.05);
      sound.set('souq', place === 'room' ? 0.05 : place === 'paris' ? 0.1 : 0); sound.set('water', place === 'way' ? 0.62 : 0);
      if (t > 3 && t < 12 && every(t, dt, 0.14)) sound.cue('grains', { strength: 0.7 });
      if (t > 13 && t < 20 && every(t, dt, 2)) sound.cue('ting', { strength: 0.6 });
      if (every(t, dt, 90, 21)) sound.cue('cloth'), sound.cue('coin');
      if (every(t, dt, 90, 26)) sound.cue('horn');
    }]
  };
  /** Lets a chapter sound for some seconds; gives the two channels and what was counted */
  const play = async (id, seconds, { rate = 48000, leader = false, pictures = 30, keep = true } = {}) => {
    const offline = new OfflineAudioContext(2, seconds * rate, rate), tale = taleOf(), sound = tale.sound = new Sound({ camera: tale.camera, context: offline, random: chance(7), leader }), [hour, act] = PLAYS[id];
    sound.scene({ id, hour });
    await sound.ready();
    const memory = sound.memory, dt = 1 / pictures, counts = [];
    let work = 0, n = 0, shots = 0;
    const inner = sound.shot.bind(sound);
    sound.shot = (...a) => { const did = inner(...a); if (did) shots++; return did; };
    const next = (t) => offline.suspend(t).then(() => {
      const from = performance.now();
      act(t, dt, tale);
      tale.sea.time = t;
      sound.update(dt, tale);
      work += performance.now() - from;
      n++;
      counts.push(sound.nodes);
      if (t + dt < seconds) next(t + dt);
      offline.resume();
    });
    next(0.01);
    const buffer = await offline.startRendering();
    return { data: keep ? [buffer.getChannelData(0), buffer.getChannelData(1)] : null, memory, counts, shots, each: work / n, sound };
  };
  Object.assign(window, { Sound, CATALOGUE, render, look, loudness, db, packed, play, PLAYS, taleOf });
}

const wav = (channels, rate) => {
  const n = channels[0].length / 2, head = Buffer.alloc(44), body = Buffer.alloc(n * 2 * channels.length);
  for (let i = 0; i < n; i++) channels.forEach((c, k) => body.writeInt16LE(c.readInt16LE(i * 2), (i * channels.length + k) * 2));
  head.write('RIFF', 0); head.writeUInt32LE(36 + body.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels.length, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2 * channels.length, 28); head.writeUInt16LE(2 * channels.length, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(body.length, 40);
  return Buffer.concat([head, body]);
};

async function main() {
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
    if (path === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    try { response.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'application/octet-stream' }).end(await readFile(join(ROOT, path))); } catch { response.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const three = process.env.THREE_DIR, browser = await chromium.launch({ proxy: process.env.HTTPS_PROXY && !three ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined });
  const page = await browser.newPage(), wrong = [], fault = (text) => { wrong.push(text); console.log(`WRONG: ${text}`); }, check = (ok, text) => { if (!ok) fault(text); };
  if (three) await page.route(`${THREE}**`, async (route) => route.fulfill({ body: await readFile(join(resolve(three), new URL(route.request().url()).pathname.replace('/npm/three@0.188.0/', ''))), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } }));
  page.on('pageerror', (error) => fault(error.stack || error.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) fault(m.text()); else if (m.type() === 'warning') console.log('warning:', m.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(prepare);
  if (folder) await mkdir(folder, { recursive: true });
  const f = (v, n = 1) => v.toFixed(n);

  if (does('sounds')) {
    const all = await page.evaluate(() => Object.entries(CATALOGUE).flatMap(([name, { n = 1, loop, rate = 24000, rms }]) => Array.from({ length: n }, (_, i) => {
      const work = render(name, i);
      let longest = 0, step;
      do { const from = performance.now(); step = work.next(); longest = Math.max(longest, performance.now() - from); } while (!step.done);
      const x = step.value, l = look(x), win = Math.round(rate * 0.05), parts = [], loud = [];
      for (let k = 0; k + win <= x.length; k += win) { let s = 0; for (let j = k; j < k + win; j++) s += x[j] * x[j]; parts.push(Math.sqrt(s / win)); }
      const mean = parts.reduce((a, b) => a + b, 0) / (parts.length || 1), breathes = Math.sqrt(parts.reduce((a, b) => a + (b - mean) ** 2, 0) / (parts.length || 1)) / mean;
      // At the seam of a loop: is the step from the last to the first number one like all others, and does the slope go on
      const jumps = Array.from(x.slice(1), (v, k) => Math.abs(v - x[k])).sort((a, b) => a - b), seam = Math.abs(x[0] - x[x.length - 1]);
      for (let k = 0; k < x.length; k++) loud.push(x[k] * x[k]);
      return { name, i, loop: Boolean(loop), rate, longest, seconds: x.length / rate, ...l, asked: rms, rms: Math.sqrt(loud.reduce((a, b) => a + b, 0) / x.length), most: Math.max(...parts, 0), breathes, seam, usual: jumps[Math.floor(jumps.length * 0.995)], first: Math.abs(x[0]), last: Math.abs(x[x.length - 1]) };
    })));
    let bytes = 0;
    for (const s of all) {
      const who = `${s.name} ${s.i}`;
      bytes += s.seconds * s.rate * 4;
      check(!s.bad, `${who}: ${s.bad} numbers that are none`);
      check(s.top <= 0.9 && s.top > 0.02, `${who}: peak ${f(s.top, 3)}`);
      check(Math.abs(s.mean) < 0.0005, `${who}: offset ${s.mean}`);
      check(s.jump < 0.75, `${who}: a step of ${f(s.jump, 2)} between two numbers`);
      const level = 20 * Math.log10(s.loop ? s.rms : s.most || s.rms), asked = 20 * Math.log10(s.asked);
      check(level > asked - 9 && level < asked + 1.5, `${who}: ${f(level)} dB instead of ${f(asked)}`);
      if (s.loop) { check(s.seam <= s.usual, `${who}: a step of ${f(s.seam, 4)} at the seam, usual are up to ${f(s.usual, 4)}`); check(s.breathes > 0.15, `${who}: does not breathe (${f(s.breathes, 2)})`); check(s.seconds >= 10, `${who}: only ${s.seconds} s long`); }
      else check(s.first < 0.002 && s.last < 0.002, `${who}: begins at ${s.first}, ends at ${s.last}`);
    }
    for (const s of all.filter((s) => s.loop)) console.log(`${s.name.padEnd(9)} ${f(s.seconds)} s  ${f(20 * Math.log10(s.rms))} dB  peak ${f(s.top, 2)}  breathes ${f(s.breathes, 2)}  seam ${f(s.seam, 5)} of up to ${f(s.usual, 5)}`);
    const slow = [...all].sort((a, b) => b.longest - a.longest).slice(0, 5);
    console.log(`${all.length} sounds, ${f(bytes / 1048576)} MB in all; longest pieces ${slow.map((s) => `${s.name} ${f(s.longest)} ms`).join(', ')}`);
  }

  if (does('scenes')) {
    for (const [id, seconds, more] of [['souq', 60], ['crossing', 60], ['sail', 60], ['bank', 60], ['shells', 40], ['spring', 60], ['women', 60], ['home', 60], ['sale', 44], ['buyer', 50], ...(folder ? [['sail', 60, { leader: true }]] : [])]) {
      const m = await page.evaluate(async ([id, seconds, more, write]) => {
        const { data, memory, counts, shots, each } = await play(id, seconds, more), [a, b] = data.map(look);
        return { memory, most: Math.max(...counts), shots, each, top: Math.max(a.top, b.top), mean: Math.max(Math.abs(a.mean), Math.abs(b.mean)), jump: Math.max(a.jump, b.jump), bad: a.bad + b.bad, loud: loudness(data), data: write ? data.map(packed) : null };
      }, [id, seconds, more, Boolean(folder)]);
      const who = `${id}${more ? ' with the singer' : ''}`;
      console.log(`${who.padEnd(9)} ${f(m.loud.whole)} LUFS (3 s: ${f(m.loud.least)} to ${f(m.loud.most)})  peak ${f(m.top, 2)}  nodes up to ${m.most}  ${m.shots} single sounds  ${f(m.memory / 1048576)} MB  ${f(m.each, 3)} ms a picture`);
      check(!m.bad, `${who}: numbers that are none`);
      check(m.top < 0.95, `${who}: peak ${f(m.top, 2)}`);
      check(m.mean < 0.0005, `${who}: offset ${m.mean}`);
      check(m.jump < 0.35, `${who}: a step of ${f(m.jump, 2)}`);
      check(m.loud.whole > -27 && m.loud.whole < -17, `${who}: ${f(m.loud.whole)} LUFS`);
      check(m.most < 60, `${who}: ${m.most} nodes`);
      check(m.memory < 25 * 1048576, `${who}: ${f(m.memory / 1048576)} MB`);
      if (m.data) await writeFile(join(folder, `mix-${id}${more ? '-singer' : ''}.wav`), wav(m.data.map((d) => Buffer.from(d, 'base64')), 48000));
    }
    // What goes on begins and ends without a click: at full level at once, and off at once. A constant is played instead of the sound itself, so that every step
    // in what comes out is one of the fading, and not a wave that happens to break just then
    const edge = await page.evaluate(async () => {
      const out = {};
      for (const [name, id] of [['sea', 'souq'], ['wind', 'souq'], ['souq', 'souq'], ['song', 'sail'], ['women', 'home'], ['lullaby', 'women'], ['fire', 'home'], ['water', 'sail'], ['wind', 'sail'], ['sail', 'sail'], ['under', 'bank'], ['well', 'spring'], ['stream', 'spring']]) {
        const offline = new OfflineAudioContext(2, 9 * 48000, 48000), tale = taleOf(), sound = new Sound({ camera: tale.camera, context: offline });
        sound.scene({ id, hour: 'noon' });
        await sound.ready();
        sound.stands.clear();
        for (const [loop, list] of sound.buffers) if (CATALOGUE[loop].loop) list[0].getChannelData(0).fill(0.2);
        sound.sometimes = sound.sing = () => {};
        let most = 0;
        const next = (t) => offline.suspend(t).then(() => { sound.set(name, t > 1 && t < 4 ? 1 : 0); sound.update(1 / 30, null); most = Math.max(most, sound.beds.size); if (t < 8.9) next(t + 1 / 30); offline.resume(); });
        next(0.01);
        const x = (await offline.startRendering()).getChannelData(0), l = look(x);
        out[`${name} (${id})`] = { step: l.jump, level: Math.abs(x[3.9 * 48000]), left: look(x.slice(8.5 * 48000)).top, begun: most, still: sound.beds.size };
      }
      return out;
    });
    console.log(`largest step in a fade, of a level of ${f(Math.min(...Object.values(edge).map((e) => e.level)), 2)} and more: ${Math.max(...Object.values(edge).map((e) => e.step)).toExponential(1)}`);
    for (const [name, e] of Object.entries(edge)) check(e.level > 0.01 && e.step < e.level * 0.004 && e.left < 0.0002 && e.begun && !e.still, `${name}: a click as it starts or stops, ${JSON.stringify(e)}`);
  }

  if (does('long')) {
    // Four minutes of a chapter, at a lower rate, for speed: nodes are taken away again
    for (const id of ['crossing', 'sail']) {
      const { counts, shots } = await page.evaluate(async (id) => { const { counts, shots } = await play(id, 240, { rate: 24000, pictures: 15, keep: false }); return { counts, shots }; }, id);
      const minutes = [0, 1, 2, 3].map((m) => { const part = counts.slice(m * 900, m * 900 + 900); return { mean: part.reduce((a, b) => a + b, 0) / part.length, most: Math.max(...part) }; });
      console.log(`${id} for four minutes: ${shots} single sounds, live nodes each minute ${minutes.map((m) => `${f(m.mean)} (up to ${m.most})`).join(', ')}`);
      check(Math.max(...counts) < 60, `${id}: ${Math.max(...counts)} nodes`);
      check(minutes[3].mean < minutes[0].mean + 15 && minutes[3].mean < minutes[1].mean * 1.4 + 5, `${id}: more and more nodes`);
    }
  }

  if (does('live')) {
    // As in the walk: silent before the click, then all through the worker while pictures go on
    await page.evaluate(() => {
      const tale = taleOf(), sound = window.sound = tale.sound = new Sound({ camera: tale.camera });
      sound.scene({ id: 'souq', hour: 'dawn' });
      sound.set('song', 0.5);
      sound.cue('bray');
      window.before = { context: sound.context, muted: sound.muted };
      document.getElementById('begin').addEventListener('click', () => { sound.start(); sound.start(); });
      window.gaps = [];
      let last = 0, t = 0;
      const picture = (now) => { if (last) { gaps.push(now - last); const dt = Math.min(0.1, (now - last) / 1000); t += dt; PLAYS.souq[1](t, dt, tale); tale.sea.time = t; const from = performance.now(); sound.update(dt, tale); window.slowest = Math.max(window.slowest || 0, performance.now() - from); } last = now; requestAnimationFrame(picture); };
      requestAnimationFrame(picture);
    });
    await page.waitForTimeout(400);
    check(await page.evaluate(() => before.context === null && !before.muted && !sound.context), 'an audio context before the click');
    await page.click('#begin');
    const took = await page.evaluate(async () => { const from = performance.now(); gaps.length = 0; await sound.ready(); return { all: performance.now() - from, gap: Math.max(...gaps), worker: Boolean(sound.worker), state: sound.context.state }; });
    console.log(`in the browser: all of the souq worked out after ${f(took.all / 1000)} s, longest time between two pictures ${f(took.gap)} ms, longest update ${f(await page.evaluate(() => window.slowest))} ms, context ${took.state}`);
    check(took.worker, 'no worker');
    check(took.state === 'running', `the context is ${took.state}`);
    const now = () => page.evaluate(() => ({ state: sound.context.state, muted: sound.muted, nodes: sound.nodes, beds: [...sound.beds.keys()] }));
    await page.waitForTimeout(1500);
    let s = await now();
    check(s.beds.includes('sea') && s.beds.includes('souq'), `sounding: ${s.beds}`);
    await page.evaluate(() => sound.mute(true));
    await page.waitForTimeout(700);
    s = await now();
    check(s.muted && s.state === 'suspended', `muted but ${s.state}`);
    await page.evaluate(() => sound.mute(false));
    await page.waitForTimeout(500);
    check((await now()).state === 'running', 'not back after muting');
    const hide = (hidden) => page.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
    await hide(true);
    await page.waitForTimeout(500);
    check((await now()).state === 'suspended', 'goes on while hidden');
    await hide(false);
    await page.waitForTimeout(500);
    check((await now()).state === 'running', 'not back when seen again');
    // Chapter after chapter: long sounds of the last one are let go
    const held = await page.evaluate(async () => { const out = []; for (const id of ['crossing', 'sail', 'bank', 'shells', 'spring', 'women', 'home', 'sale', 'buyer']) { sound.clear(); sound.scene({ id, hour: PLAYS[id][0] }); await sound.ready(); out.push(`${id} ${(sound.memory / 1048576).toFixed(1)}`); if (sound.memory > 25 * 1048576) out.push('TOO MUCH'); await new Promise((r) => setTimeout(r, 300)); } return out; });
    console.log(`MB held on the way through: ${held.join(', ')}`);
    check(!held.includes('TOO MUCH'), 'more than 25 MB');
    // Without a worker: in pieces between two pictures
    const alone = await page.evaluate(async () => {
      const tale = taleOf(), other = new Sound({ camera: tale.camera });
      other.worker = null;
      other.scene({ id: 'souq' });
      other.start();
      gaps.length = 0;
      const from = performance.now();
      await other.ready();
      const sorted = [...gaps].sort((a, b) => a - b);
      return { all: performance.now() - from, gap: sorted.at(-1), usual: sorted[Math.floor(sorted.length * 0.99)] };
    });
    // Muted before it ever began: it stays silent, and comes when it is wanted
    const early = await page.evaluate(async () => {
      const third = new Sound({ camera: null }), wait = () => new Promise((r) => setTimeout(r, 500)), out = [];
      third.mute(true); third.start(); await wait(); out.push(third.context.state);
      third.mute(false); await wait(); out.push(third.context.state);
      third.set('sea', 1); third.update(0.02); third.clear();
      return out.join(' ');
    });
    check(early === 'suspended running', `muted before the start: ${early}`);
    console.log(`without a worker: after ${f(alone.all / 1000)} s, times between two pictures up to ${f(alone.gap)} ms, 99 in 100 under ${f(alone.usual)} ms`);
  }
  await browser.close();
  server.close();
  console.log(wrong.length ? `${wrong.length} WRONG` : 'all right');
  process.exitCode = wrong.length ? 1 : 0;
}

main().catch((error) => { console.error(error); process.exit(1); });
