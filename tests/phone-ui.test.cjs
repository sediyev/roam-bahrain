const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { gzipSync } = require('node:zlib');
const { loadModule } = require('./helpers/module.cjs');

const root = join(__dirname, '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const source = read('js/phone-ui.js');
const html = read('index.html');
const css = read('css/style.css');

function element() {
  const classes = new Set(), listeners = new Map(), attributes = {};
  return {
    hidden: true, textContent: '', attributes,
    classList: { add: (n) => classes.add(n), remove: (n) => classes.delete(n), contains: (n) => classes.has(n) },
    setAttribute: (name, value) => { attributes[name] = value; },
    querySelector: () => element(),
    addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) || []), listener]); },
    dispatch(type, event = {}) { for (const listener of listeners.get(type) || []) listener(event); }
  };
}

function harness({ available = true, stored = {}, navigator = {}, fullscreenEnabled = false } = {}) {
  const elements = Object.fromEntries(['touch-hint', 'fullmap-hover-info', 'menu-fullscreen', 'menu-install'].map((id) => [id, element()]));
  const properties = {};
  const document = {
    ...element(), hidden: false, fullscreenEnabled, fullscreenElement: null,
    documentElement: { style: { setProperty: (name, value) => { properties[name] = value; } } },
    getElementById: (id) => elements[id] || null,
    querySelectorAll: () => []
  };
  const visualViewport = { ...element(), height: 800, offsetTop: 0, scale: 1 };
  const window = { ...element(), innerHeight: 800, visualViewport, matchMedia: () => ({ matches: false }), scrollTo() {} };
  const timers = [];
  const localStorage = { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
  const { PhoneUI, keyboardHeight } = loadModule(source, {
    globals: { document, window, navigator, localStorage, Element: class {}, setTimeout: (f) => timers.push(f), clearTimeout() {} }
  });
  const touchControls = { available, reset() {} }, mapSystem = { fullCanvas: {}, hiddenBelow: 0 };
  const phone = new PhoneUI({ touchControls, mapSystem, audioSystem: null, hudToggle: null });
  return { phone, elements, document, window, visualViewport, properties, stored, timers, touchControls, mapSystem, keyboardHeight };
}

test('a hint shows once the city does, fades when its control is used and is remembered', () => {
  const h = harness();
  const el = h.elements['touch-hint'];
  h.phone.showHint('car');
  assert.equal(el.classList.contains('is-shown'), false, 'not behind the loading screen');
  h.phone.start();
  assert.equal(el.classList.contains('is-shown'), true);
  assert.match(el.textContent, /steers/);
  h.touchControls.onUse('car');
  h.timers.at(-1)();
  assert.equal(el.classList.contains('is-shown'), false);
  h.phone.showHint('person');
  assert.equal(el.classList.contains('is-shown'), true);
  h.phone.showHint('car');
  assert.equal(el.classList.contains('is-shown'), false, 'known by now, and the other mode is left');

  const again = harness({ stored: h.stored });
  again.phone.start();
  again.phone.showHint('car');
  assert.equal(again.elements['touch-hint'].classList.contains('is-shown'), false);
  again.phone.showHint('map');
  assert.equal(again.elements['fullmap-hover-info'].classList.contains('is-shown'), true);
});

test('a desktop gets no hints', () => {
  const h = harness({ available: false });
  h.phone.showHint('car');
  h.phone.start();
  assert.equal(h.elements['touch-hint'].classList.contains('is-shown'), false);
});

test('the keyboard is told from the bars of the browser and from a zoomed page', () => {
  const h = harness();
  assert.equal(h.keyboardHeight(800, { height: 740, offsetTop: 0, scale: 1 }), 0);
  assert.equal(h.keyboardHeight(800, { height: 460, offsetTop: 0, scale: 1 }), 340);
  assert.equal(h.keyboardHeight(800, { height: 460, offsetTop: 40, scale: 1 }), 300);
  assert.equal(h.keyboardHeight(800, { height: 400, offsetTop: 0, scale: 2 }), 0);
  h.visualViewport.height = 460;
  h.visualViewport.dispatch('resize');
  assert.equal(h.properties['--kb'], '340px');
  assert.equal(h.mapSystem.hiddenBelow, 340);
  h.visualViewport.height = 800;
  h.visualViewport.dispatch('resize');
  assert.equal(h.properties['--kb'], '0px');
  assert.equal(h.mapSystem.hiddenBelow, 0);
});

test('full screen is offered where pages may ask for it, the home screen on an iPhone, neither elsewhere', () => {
  const rows = (options) => {
    const { elements } = harness(options);
    return [!elements['menu-fullscreen'].hidden, !elements['menu-install'].hidden];
  };
  assert.deepEqual(rows({ fullscreenEnabled: true }), [true, false], 'Android');
  assert.deepEqual(rows({ navigator: { standalone: false } }), [false, true], 'iPhone in the browser');
  assert.deepEqual(rows({ navigator: { standalone: true }, fullscreenEnabled: true }), [false, false], 'from the home screen');
});

test('the screen stays on while the city is prepared and played, also after a refusal and after an app switch', async () => {
  let asked = 0, refuse = true;
  const locks = [];
  const wakeLock = {
    async request() {
      asked++;
      if (refuse) throw new Error('low battery');
      const lock = element();
      locks.push(lock);
      return lock;
    }
  };
  const h = harness({ navigator: { wakeLock } });
  assert.equal(asked, 1);
  await new Promise((r) => setImmediate(r));
  refuse = false;
  h.document.dispatch('pointerdown', { pointerType: 'touch' });
  h.document.dispatch('pointerdown', { pointerType: 'touch' });
  await new Promise((r) => setImmediate(r));
  assert.equal(asked, 2);
  locks[0].dispatch('release');
  h.document.dispatch('visibilitychange');
  await new Promise((r) => setImmediate(r));
  assert.equal(asked, 3);
  harness({ available: false, navigator: { wakeLock } });
  assert.equal(asked, 3, 'a desktop keeps its own habits');
});

test('the loading screen tells about the size of the download', () => {
  const stated = Number(html.match(/downloads about ([\d.]+) MB/)[1]);
  const files = [...html.matchAll(/<link rel="(?:modulepreload|preload)" href="\.\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(files.length > 50);
  let bytes = 6e5; // three.js from its CDN, compressed
  for (const file of files) {
    const data = readFileSync(join(root, file));
    bytes += file.endsWith('.gz') ? data.length : gzipSync(data).length;
  }
  assert.ok(Math.abs(bytes / 1e6 - stated) <= stated * 0.2, `${(bytes / 1e6).toFixed(1)} MB, the loading screen says ${stated}`);
});

test('the page can be put on a home screen', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.match(html, /<link rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /viewport-fit=cover/);
  assert.equal(manifest.display, 'fullscreen');
  for (const { src } of manifest.icons) assert.ok(existsSync(join(root, src)), src);
  assert.ok(existsSync(join(root, html.match(/rel="apple-touch-icon" href="([^"]+)"/)[1])));
});

test('sheets, touch buttons and the picture choice are where the scripts look for them', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'every id is used once');
  for (const target of html.matchAll(/popovertarget="([^"]+)"/g)) {
    const sheet = html.slice(html.indexOf(`<div id="${target[1]}" class="popover"`));
    assert.match(sheet.slice(0, 700), /class="sheet-close"/, `${target[1]} can be closed`);
  }
  for (const quality of ['auto', 'fast', 'sharp']) assert.ok(html.includes(`data-quality="${quality}"`));
  for (const [, icon] of html.matchAll(/<use href="#([^"]+)"/g)) assert.ok(ids.includes(icon), `icon ${icon}`);
  assert.match(css, /-webkit-user-select: none/, 'Safari selects text under a resting thumb without its own prefix');
  // hover styles stay stuck on a touched button
  const outside = css.replace(/@media \(hover: hover\) \{[^]*?\n\}/g, '');
  for (const [rule] of outside.matchAll(/^[^\n{]*:hover[^\n{]*/gm)) assert.match(rule, /\.active:hover/, rule);
});
