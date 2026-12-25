const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const source = readFileSync(join(__dirname, '../js/touch-controls.js'), 'utf8');

function element(attributes = {}) {
  const listeners = new Map();
  const classes = new Set();
  const captures = new Set();
  const styles = new Map();
  return {
    hidden: false,
    textContent: '',
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
      toggle(name, force) { if (force) classes.add(name); else classes.delete(name); }
    },
    style: { setProperty: (name, value) => styles.set(name, value), getPropertyValue: (name) => styles.get(name) },
    getAttribute: (name) => attributes[name],
    setAttribute: (name, value) => { attributes[name] = value; },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    dispatch(type, options = {}) {
      const event = { pointerId: 1, pointerType: 'touch', button: 0, clientX: 64, clientY: 64, preventDefault() {}, stopPropagation() {}, ...options };
      for (const listener of listeners.get(type) || []) listener(event);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 128, height: 128 }),
    setPointerCapture: (id) => captures.add(id),
    hasPointerCapture: (id) => captures.has(id),
    releasePointerCapture(id) {
      if (captures.delete(id)) this.dispatch('lostpointercapture', { pointerId: id });
    }
  };
}

const ACTIONS = ['horn', 'backward', 'forward', 'up', 'down'];

// The zone of the stick is 128 px wide & high at the origin, its drawing leaves the knob 44 px either way; the pedals stand
// in a row 100 px apart, 80 px wide, from x = 300 on
function harness({ coarse = true, mode = 'person' } = {}) {
  const window = { ...element(), innerWidth: 400, innerHeight: 800 };
  const document = { ...element(), body: element(), hidden: false };
  const media = { ...element(), matches: coarse };
  window.matchMedia = () => media;
  const root = element();
  const stick = element();
  const base = { ...element(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 128, height: 128 }) };
  const knob = { ...element(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 40, height: 40 }) };
  const buttons = Object.fromEntries(ACTIONS.map((action, i) => [action, Object.assign(element({ 'data-touch-action': action }), {
    getBoundingClientRect: () => ({ left: 300 + i * 100, top: 0, width: 80, height: 80 })
  })]));
  const labels = Object.fromEntries(ACTIONS.map((action) => [action, element()]));
  root.querySelectorAll = () => Object.values(buttons);
  root.querySelector = (selector) => labels[selector.match(/"(.*?)"/)[1]];
  document.getElementById = (id) => ({ 'touch-controls': root, 'touch-stick': stick, 'touch-stick-base': base, 'touch-stick-knob': knob })[id];
  const input = Object.fromEntries(['forward', 'backward', 'left', 'right', 'up', 'down'].map((action) => [action, 0]));
  const controller = {
    activeMode: mode,
    setTouchInput(action, value) { input[action] = value; },
    clearTouchInput() { for (const action of Object.keys(input)) input[action] = 0; }
  };
  const { TouchControls, steerStrength, walkInputs } = loadModule(source, { globals: { window, document } });
  const controls = new TouchControls(controller);
  return { controls, window, document, media, root, stick, base, knob, buttons, labels, input, steerStrength, walkInputs };
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} should be close to ${expected}`);
}

test('the flight stick preserves analog strength and normalizes diagonal input with a radial deadzone', () => {
  const { stick, knob, input } = harness({ mode: 'helicopter' });
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientX: 70 });
  assert.equal(input.right, 0, 'small motions stay in the deadzone');
  stick.dispatch('pointermove', { clientX: 86 });
  near(input.right, (0.5 - 0.15) / 0.85);
  assert.equal(input.left, 0);
  assert.equal(input.forward, 0);
  stick.dispatch('pointermove', { clientX: 164, clientY: -36 });
  near(input.right, Math.SQRT1_2);
  near(input.forward, Math.SQRT1_2);
  near(Math.hypot(input.right, input.forward), 1);
  near(Math.hypot(parseFloat(knob.style.getPropertyValue('--stick-x')), parseFloat(knob.style.getPropertyValue('--stick-y'))), 44);
  assert.equal(stick.hasPointerCapture(1), true);
});

test('the stick appears where the thumb lands and starts from rest there', () => {
  for (const mode of ['person', 'car', 'cyclist', 'helicopter']) {
    const { stick, base, input } = harness({ mode });
    stick.dispatch('pointerdown', { clientX: 70, clientY: 61 });
    assert.equal(Object.values(input).some(Boolean), false, `${mode}: landing is no input`);
    assert.equal(base.style.getPropertyValue('--base-x'), '64px', 'the drawing stays inside the zone');
    assert.equal(stick.classList.contains('is-pressed'), true);
    stick.dispatch('pointermove', { clientX: 70 - 44, clientY: 61 });
    near(input.left, 1);
  }
});

test('steering is gentle near the middle, full at the end of the travel, and never drives', () => {
  const { stick, input, steerStrength } = harness({ mode: 'car' });
  let last = 0;
  for (let r = 0.1; r <= 1; r += 0.1) {
    const s = steerStrength(r);
    assert.ok(s > last && s < r + 1e-9, `${r} steers ${s}`);
    last = s;
  }
  assert.ok(steerStrength(0.25) < 0.1, 'a small movement corrects the course');
  near(steerStrength(1), 1);
  assert.equal(steerStrength(0.04), 0);
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientX: 86, clientY: 0 });
  near(input.right, steerStrength(0.5));
  assert.equal(input.forward, 0, 'up & down do nothing');
});

test('the steering follows a thumb beyond full lock, so that coming back answers at once', () => {
  const { stick, input } = harness({ mode: 'car' });
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientX: 200 });
  assert.equal(input.right, 1);
  stick.dispatch('pointermove', { clientX: 200 - 22 });
  assert.ok(input.right < 0.4, `half way back: ${input.right}`);
  stick.dispatch('pointermove', { clientX: 200 - 88 });
  assert.equal(input.left, 1);
  assert.equal(input.right, 0);
});

test('full lock can be reached from a thumb next to the edge of the screen', () => {
  const { stick, input } = harness({ mode: 'car' });
  stick.dispatch('pointerdown', { clientX: 25 });
  stick.dispatch('pointermove', { clientX: 0 });
  near(input.left, 1);
});

test('the walking stick walks, runs when pushed all the way, and backs up only when pulled back', () => {
  const { walkInputs } = harness();
  const walk = walkInputs(0, -0.6), run = walkInputs(0, -1);
  assert.ok(walk.forward > 0.1 && walk.forward < 0.3, `walks at ${walk.forward}`);
  assert.equal(run.forward, 1);
  assert.equal(walkInputs(0.05, -0.05).forward, 0, 'a resting thumb stands still');
  const aside = walkInputs(-1, 0);
  assert.ok(aside.forward > 0.9 && aside.left === 1 && !aside.right, 'sideways turns while walking');
  const slightly = walkInputs(0.2, -0.98);
  assert.ok(slightly.right > 0 && slightly.right < 0.15, 'nearly straight ahead hardly turns');
  const back = walkInputs(0, 1);
  assert.ok(back.backward === 1 && !back.forward);
  for (let a = 0; a < Math.PI * 2; a += 0.1) {
    const i = walkInputs(Math.sin(a), Math.cos(a));
    assert.ok(!(i.forward && i.backward), 'never both ways at once');
  }
});

test('pedals: sliding off lets go, sliding across changes pedal, and the brake wins', () => {
  const { controls, buttons, input } = harness({ mode: 'car' });
  const horns = [];
  controls.onHorn = () => horns.push(1);
  buttons.forward.dispatch('pointerdown', { clientX: 540, clientY: 40 });
  assert.equal(input.forward, 1);
  buttons.forward.dispatch('pointermove', { clientX: 540, clientY: 92 });
  assert.equal(input.forward, 1, 'a rolling thumb stays on its pedal');
  buttons.forward.dispatch('pointermove', { clientX: 540, clientY: 140 });
  assert.equal(input.forward, 0);
  assert.equal(buttons.forward.getAttribute('aria-pressed'), 'false');
  buttons.forward.dispatch('pointermove', { clientX: 540, clientY: 40 });
  assert.equal(input.forward, 1, 'sliding back presses it again');
  buttons.forward.dispatch('pointermove', { clientX: 440, clientY: 40 });
  assert.equal(input.forward, 0);
  assert.equal(input.backward, 1);
  assert.equal(buttons.backward.classList.contains('is-pressed'), true);
  buttons.forward.dispatch('pointermove', { clientX: 340, clientY: 40 });
  assert.equal(horns.length, 0, 'the horn is not reached by sliding');
  buttons.forward.dispatch('pointerup');
  buttons.forward.dispatch('pointerdown', { pointerId: 2, clientX: 540, clientY: 40 });
  buttons.backward.dispatch('pointerdown', { pointerId: 3, clientX: 440, clientY: 40 });
  assert.deepEqual([input.forward, input.backward], [0, 1]);
  buttons.backward.dispatch('pointerup', { pointerId: 3 });
  assert.deepEqual([input.forward, input.backward], [1, 0]);
  buttons.horn.dispatch('pointerdown', { pointerId: 4, clientX: 340, clientY: 40 });
  assert.equal(horns.length, 1);
});

test('no finger on the glass, no input, whatever happened to the pointer events', () => {
  const { document, stick, buttons, input } = harness({ mode: 'car' });
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientX: 100 });
  buttons.forward.dispatch('pointerdown', { pointerId: 2, clientX: 540, clientY: 40 });
  document.dispatch('touchend', { touches: [{}] });
  assert.equal(input.forward, 1, 'one finger is still down');
  document.dispatch('touchcancel', { touches: [] });
  assert.equal(Object.values(input).some(Boolean), false);
});

test('stick and multiple held button pointers release independently', () => {
  const { stick, buttons, input } = harness({ mode: 'helicopter' });
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientY: 20 });
  buttons.up.dispatch('pointerdown', { pointerId: 2 });
  buttons.up.dispatch('pointerdown', { pointerId: 3 });
  buttons.down.dispatch('pointerdown', { pointerId: 4 });
  assert.equal(input.forward, 1);
  assert.equal(input.up, 1);
  assert.equal(input.down, 1);
  stick.dispatch('pointermove', { pointerId: 5, clientY: 108 });
  assert.equal(input.forward, 1, 'an unrelated camera pointer cannot move the stick');
  buttons.up.dispatch('pointerup', { pointerId: 2 });
  assert.equal(input.up, 1, 'the second ascend pointer remains held');
  assert.equal(buttons.up.getAttribute('aria-pressed'), 'true');
  stick.dispatch('pointerup');
  assert.equal(input.forward, 0);
  assert.equal(input.up, 1);
  assert.equal(input.down, 1);
  buttons.up.dispatch('pointerup', { pointerId: 3 });
  assert.equal(input.up, 0);
  assert.equal(buttons.up.classList.contains('is-pressed'), false);
  assert.equal(buttons.up.getAttribute('aria-pressed'), 'false');
  assert.equal(input.down, 1);
});

for (const type of ['pointercancel', 'lostpointercapture']) {
  test(`${type} clears only the affected pointer and its feedback`, () => {
    const { stick, knob, buttons, input } = harness();
    stick.dispatch('pointerdown');
    stick.dispatch('pointermove', { clientX: 20 });
    assert.ok(input.left > 0);
    buttons.up.dispatch('pointerdown', { pointerId: 2 });
    stick.dispatch(type);
    assert.equal(input.left, 0);
    assert.equal(input.up, 1);
    assert.equal(stick.classList.contains('is-pressed'), false);
    assert.equal(knob.style.getPropertyValue('--stick-x'), '0px');
    buttons.up.dispatch(type, { pointerId: 2 });
    assert.equal(input.up, 0);
    assert.equal(buttons.up.getAttribute('aria-pressed'), 'false');
  });
}

test('mode changes clear touches and expose the relevant actions', () => {
  const { controls, stick, buttons, labels, input } = harness();
  assert.equal(labels.up.textContent, 'Jump');
  assert.equal(buttons.up.hidden, false);
  assert.equal(buttons.down.hidden, true);
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientY: 20 });
  buttons.up.dispatch('pointerdown', { pointerId: 2 });
  controls.setMode('helicopter');
  assert.equal(Object.values(input).some(Boolean), false);
  assert.equal(stick.hasPointerCapture(1), false);
  assert.equal(buttons.up.hasPointerCapture(2), false);
  assert.equal(labels.up.textContent, 'Up');
  assert.equal(buttons.up.getAttribute('aria-label'), 'Climb');
  assert.equal(buttons.up.hidden, false);
  assert.equal(buttons.down.hidden, false);
  controls.setMode('car');
  assert.equal(buttons.up.hidden, true);
  assert.equal(buttons.down.hidden, true);
  buttons.up.dispatch('pointerdown', { pointerId: 3 });
  assert.equal(input.up, 0, 'hidden actions cannot receive input');
  assert.deepEqual(['horn', 'backward', 'forward'].map((a) => buttons[a].hidden), [false, false, false]);
  controls.setMode('cyclist');
  assert.equal(buttons.up.hidden, true);
  assert.equal(buttons.down.hidden, true);
  assert.deepEqual(['horn', 'backward', 'forward'].map((a) => buttons[a].hidden), [true, false, false]);
});

test('disabling controls clears held input and blocks new input until enabled', () => {
  const { controls, root, stick, buttons, input } = harness();
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientY: 20 });
  buttons.up.dispatch('pointerdown', { pointerId: 2 });
  controls.setEnabled(false);
  assert.equal(root.hidden, true);
  assert.equal(Object.values(input).some(Boolean), false);
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientY: 20 });
  buttons.up.dispatch('pointerdown', { pointerId: 3 });
  assert.equal(Object.values(input).some(Boolean), false);
  controls.setEnabled(true);
  assert.equal(root.hidden, false);
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientY: 20 });
  assert.equal(input.forward, 1);
});

for (const interruption of ['blur', 'hidden', 'pagehide', 'resize']) {
  test(`${interruption} resets all held input and pointer captures`, () => {
    const { window, document, stick, buttons, input } = harness();
    stick.dispatch('pointerdown');
    stick.dispatch('pointermove', { clientY: 20 });
    buttons.up.dispatch('pointerdown', { pointerId: 2 });
    if (interruption === 'hidden') {
      document.hidden = true;
      document.dispatch('visibilitychange');
    } else {
      if (interruption === 'resize') window.innerWidth = 800; // the phone is turned
      window.dispatch(interruption);
    }
    assert.equal(Object.values(input).some(Boolean), false);
    assert.equal(stick.hasPointerCapture(1), false);
    assert.equal(buttons.up.hasPointerCapture(2), false);
  });
}

test('the address bar sliding away does not lift a foot off the gas', () => {
  const { window, buttons, input } = harness({ mode: 'car' });
  buttons.forward.dispatch('pointerdown', { clientX: 540, clientY: 40 });
  window.innerHeight = 860;
  window.dispatch('resize');
  assert.equal(input.forward, 1);
});

test('desktop controls stay hidden until a coarse pointer or first touch is available', () => {
  const { document, media, root, stick, input } = harness({ coarse: false });
  assert.equal(root.hidden, true);
  assert.equal(document.body.classList.contains('touch-enabled'), false);
  media.matches = true;
  media.dispatch('change');
  assert.equal(root.hidden, false);
  stick.dispatch('pointerdown');
  stick.dispatch('pointermove', { clientY: 20 });
  media.matches = false;
  media.dispatch('change');
  assert.equal(root.hidden, true);
  assert.equal(input.forward, 0, 'losing availability clears active controls');
  document.dispatch('pointerdown', { pointerType: 'mouse' });
  assert.equal(root.hidden, true);
  document.dispatch('pointerdown', { pointerType: 'touch', target: { closest: () => ({}) } });
  assert.equal(root.hidden, true, 'a touch on a button of the desktop interface presses that button');
  document.dispatch('pointerdown', { pointerType: 'touch' });
  assert.equal(root.hidden, false);
  assert.equal(document.body.classList.contains('touch-enabled'), true);
});

test('availability callback runs after visibility updates and only on an actual change', () => {
  const { controls, document, media, root } = harness({ coarse: false });
  assert.equal(controls.onAvailabilityChange, null);
  const changes = [];
  controls.onAvailabilityChange = (available) => {
    changes.push(available);
    assert.equal(document.body.classList.contains('touch-enabled'), available);
    assert.equal(root.hidden, !available);
  };
  media.dispatch('change');
  assert.deepEqual(changes, []);
  media.matches = true;
  media.dispatch('change');
  media.dispatch('change');
  assert.deepEqual(changes, [true]);
  media.matches = false;
  media.dispatch('change');
  document.dispatch('pointerdown', { pointerType: 'touch' });
  document.dispatch('pointerdown', { pointerType: 'touch' });
  assert.deepEqual(changes, [true, false, true]);
});
