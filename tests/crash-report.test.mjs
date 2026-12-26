import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as game from '../js/crash-report.js';
import { POST, browserOf, headline, readNote } from '../api/report.mjs';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const page = { protocol: 'https:', hostname: 'slop-bahrain.vercel.app' };
// What a Mac said on 25 December 2026, when the game could not make the shaders of the hills
const error = Object.assign(new TypeError("Cannot read properties of undefined (reading 'includes')"), {
  stack: `TypeError: Cannot read properties of undefined (reading 'includes')
    at WGSLNodeBuilder.getVaryings (https://cdn.example/three@1/build/three.webgpu.js:44943:50)
    at compile (https://slop-bahrain.vercel.app/main.js?x=1:896:24)`
});
const crash = { kind: 'stopped', cause: error.message, error, stage: 'Preparing shadows and the first frame...', seconds: 12.4, level: 0, quality: 'full', device: 'desktop', gpu: 'apple metal-3', area: 'marassi', memory: 188.2 };

/** Has `run` done with the console and the clock's minute in our hands; returns what was logged */
async function logged(run) {
  const { error: complain, info } = console, lines = [];
  console.error = (e) => lines.push(e);
  console.info = (text) => lines.push(text);
  try { await run(); } finally { Object.assign(console, { error: complain, info }); }
  return lines;
}
const request = (body, headers = {}) => new Request('https://slop-bahrain.vercel.app/api/report', {
  method: 'POST', body, headers: { host: 'slop-bahrain.vercel.app', origin: 'https://slop-bahrain.vercel.app', 'user-agent': MAC, ...headers }
});

test('a note says what broke, and nothing that is not asked for', () => {
  const note = game.noteOf({ ...crash, cause: 'could not load https://x.example/a.js?token=abc#here at all', name: 'somebody', position: { x: 1, z: 2 }, memory: NaN });
  assert.deepEqual(note, {
    kind: 'stopped', cause: 'could not load https://x.example/a.js at all', where: 'three.webgpu.js:44943:50 < main.js:896:24', stage: crash.stage,
    device: 'desktop', gpu: 'apple metal-3', quality: 'full', area: 'marassi', seconds: 12, level: 0
  });
  assert.equal(game.noteOf({ kind: 'nonsense', cause: 'x'.repeat(5000) }).cause.length, 300);
  assert.equal(game.placesIn(null), '');
});

test('it is sent from the site only, three times a page at most, and not for who does not want to be tracked', async () => {
  const sent = [], browser = { sendBeacon: (address, blob) => sent.push([address, blob]) > 0 };
  for (const hostname of ['localhost', '127.0.0.1', '[::1]', 'somebody.github.io']) assert.equal(game.sendReport(crash, { page: { protocol: 'https:', hostname }, browser }), false, hostname);
  assert.equal(game.sendReport(crash, { page: { protocol: 'file:', hostname: '' }, browser }), false);
  assert.equal(game.sendReport(crash, { page, browser: { ...browser, globalPrivacyControl: true } }), false);
  assert.equal(game.sendReport(crash, { page, browser: { ...browser, doNotTrack: '1' } }), false);
  assert.equal(game.sendReport(crash, { page, browser: {} }), false, 'a browser without beacons');
  assert.equal(game.sendReport(crash, { page, browser: { sendBeacon() { throw new Error('no'); } } }), false, 'it never makes things worse');
  assert.equal(sent.length, 0);
  assert.deepEqual([1, 2, 3, 4].map(() => game.sendReport(crash, { page, browser })), [true, true, true, false]);
  assert.equal(sent[0][0], '/api/report');
  assert.equal(sent[0][1].type, 'text/plain');
  assert.deepEqual(JSON.parse(await sent[0][1].text()), game.noteOf(crash));
});

test('GitHub Pages has no functions: the game there sends its notes to the Vercel project, a copy of somebody else nowhere', async () => {
  const address = game.addressFor({ protocol: 'https:', hostname: 'sediyev.github.io' });
  assert.equal(address, 'https://slop-bahrain.vercel.app/api/report');
  assert.equal(game.addressFor({ protocol: 'https:', hostname: 'somebody.github.io' }), null);
  const lines = await logged(async () => {
    assert.equal((await POST(request(JSON.stringify(game.noteOf(crash)), { origin: 'https://sediyev.github.io' }))).status, 204);
    assert.equal((await POST(request(JSON.stringify(game.noteOf(crash)), { origin: 'https://sediyev.github.io.example' }))).status, 403);
  });
  assert.equal(lines.length, 2);
  // The page's own address stands in it for the preview of a shared link
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), page = 'https://sediyev.github.io/roam-bahrain/';
  assert.ok(html.includes(`property="og:url" content="${page}"`) && html.includes(`property="og:image" content="${page}icons/share.jpg?v=`));
});

test('both ends know the same note', () => {
  const server = readFileSync(new URL('../api/report.mjs', import.meta.url), 'utf8'), client = readFileSync(new URL('../js/crash-report.js', import.meta.url), 'utf8');
  for (const name of ['KINDS', 'TEXTS', 'NUMBERS']) {
    const [a, b] = [server, client].map((source) => new RegExp(`const ${name} = ([^;]+);`).exec(source)[1]);
    assert.equal(a, b, name);
  }
  assert.deepEqual(readNote(JSON.stringify(game.noteOf(crash))), game.noteOf(crash));
  const main = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  for (const kind of game.KINDS) assert.ok(main.includes(`'${kind}'`), `the game never says ${kind}`);
});

test('what arrives becomes one error with the same headline for the same trouble', async () => {
  const lines = await logged(async () => {
    assert.equal((await POST(request(JSON.stringify(game.noteOf(crash))))).status, 204);
    assert.equal((await POST(request(JSON.stringify(game.noteOf({ ...crash, seconds: 40, memory: 300, area: 'riffa', stage: 'Preparing shadows and the first frame... 2' }))))).status, 204);
  });
  const [first, details, second] = lines;
  assert.equal(first.name, 'GameStopped');
  assert.equal(first.message, 'stopped: Cannot read properties of undefined (reading \'includes\'); at "Preparing shadows and the first frame" (desktop, apple metal-3, Chrome 158 on macOS)');
  assert.equal(second.message, first.message);
  assert.match(first.stack, /at three\.webgpu\.js:44943:50\n {4}at main\.js:896:24$/);
  assert.match(details, /^\[report\] \{"kind":"stopped".*"memory":188\}$/);
});

test('strangers, nonsense and floods stay out of the log', async () => {
  const good = JSON.stringify(game.noteOf(crash));
  const lines = await logged(async () => {
    assert.equal((await POST(request(good, { origin: 'https://elsewhere.example' }))).status, 403);
    assert.equal((await POST(request(good, { origin: 'null' }))).status, 403);
    for (const bad of ['', 'x', '[]', 'null', '{}', '{"kind":"other"}', JSON.stringify({ kind: 'stopped', cause: 'y'.repeat(3000) })]) {
      assert.ok([400, 413].includes((await POST(request(bad))).status), bad.slice(0, 20));
    }
  });
  assert.equal(lines.length, 0);
  // Nobody can write lines of their own into it
  assert.equal(readNote(JSON.stringify({ kind: 'stopped', cause: 'a\n[report] b\u001b[31m\u2028c', extra: 1, level: 'x', seconds: -5 })).cause, 'a [report] b [31m c');
  const answers = [];
  const flood = await logged(async () => { for (let i = 0; i < 70; i++) answers.push((await POST(request(good))).status); });
  assert.ok(answers.includes(429));
  assert.ok(flood.length <= 2 * 60, `${flood.length} lines`); // (30 a minute, should the minute change on the way)
});

test('browsers are told apart', () => {
  assert.equal(browserOf(MAC), 'Chrome 158 on macOS');
  assert.equal(browserOf('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'), 'Safari 26 on iOS 26');
  assert.equal(browserOf('Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/30.0 Chrome/140.0.0.0 Mobile Safari/537.36'), 'Samsung Internet 30 on Android 16');
  assert.equal(browserOf(MAC.replace('Mac OS X 10_15_7', 'Windows NT 10.0') + ' Edg/158.0.0.0'), 'Edge 158 on Windows');
  assert.equal(browserOf(''), 'an unknown browser on an unknown system');
  assert.equal(headline({ kind: 'vanished' }, 'x'), 'vanished: no cause (device, unknown graphics, x)');
});
