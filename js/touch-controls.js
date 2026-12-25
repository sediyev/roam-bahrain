// The thumbs of a phone. The left one has a zone in the lower left of the screen, whose stick appears wherever it lands:
// it only steers in the car and on the bicycle, walks or runs on foot, and pitches and turns the helicopter. The right one
// has pedals or buttons. Everything else on the screen looks around (js/cameras.js).
// Touch input stays separate from the keyboard, so releasing a finger never releases a held key.

// What each mode offers to the right thumb, and what it says there: [label, name for screen readers]
const MODES = {
  person: { stick: 'walk', up: ['Jump', 'Jump'] },
  car: { stick: 'steer', forward: ['Gas', 'Gas'], backward: ['Brake', 'Brake, or reverse when stopped'], horn: ['Horn', 'Horn'] },
  cyclist: { stick: 'steer', forward: ['Pedal', 'Pedal'], backward: ['Brake', 'Brake, or back up when stopped'] },
  helicopter: { stick: 'fly', up: ['Up', 'Climb'], down: ['Down', 'Descend'] }
};
const STICK_NAMES = {
  steer: 'Steering: put a thumb down and slide it left or right',
  walk: 'Walking stick: push it a little to walk, all the way to run',
  fly: 'Flight stick: up and down to fly forward and back, left and right to turn'
};
const STICK_ACTIONS = ['forward', 'backward', 'left', 'right'];

const DEAD_ZONE = 0.15; // of the flight stick's radius
const STEER_DEAD = 0.05;
const ROLLING = 0.5; // m/s: from here on the brake pedal brakes, below it takes the car backwards
const STEER_CURVE = 1.6; // above 1: a small movement of the thumb corrects the course, only a wide one turns
const WALK_DEAD = 0.12;
const RUN_FROM = 0.72; // up to here the stick walks, further out it runs
const WALK_STRENGTH = 0.26; // of the running speed: about 2 m/s
const PEDAL_SLOP = 16; // a finger may roll this far off its pedal, in pixels

const ramp = (value, from, to) => Math.max(0, Math.min(1, (value - from) / (to - from)));

/** Steering strength (0..1) for a thumb `reach` (0..1) of the way to full lock */
function steerStrength(reach) {
  return ramp(reach, STEER_DEAD, 1) ** STEER_CURVE;
}

/**
 * Inputs of the walking stick at (x, y) in radii, y down: it walks where it points, turning on the way there, and only
 * steps backwards when it is pulled nearly straight back
 */
function walkInputs(x, y) {
  const reach = Math.min(1, Math.hypot(x, y));
  const pace = reach < RUN_FROM
    ? ramp(reach, WALK_DEAD, RUN_FROM) * WALK_STRENGTH
    : WALK_STRENGTH + ramp(reach, RUN_FROM, 0.97) * (1 - WALK_STRENGTH);
  if (!pace) return { forward: 0, backward: 0, left: 0, right: 0 };
  const length = Math.hypot(x, y), side = x / length, ahead = -y / length;
  const turn = Math.abs(side) ** 1.5 * Math.min(1, 0.45 + reach * 0.55) * (ahead < -0.5 ? 0.6 : 1);
  return {
    forward: pace * ramp(ahead, -0.5, 0),
    backward: pace * ramp(-ahead, 0.5, 0.8),
    left: side < 0 ? turn : 0,
    right: side > 0 ? turn : 0
  };
}

/** Inputs of the flight stick: strength by the distance from the centre, shared out by direction */
function flyInputs(x, y) {
  const distance = Math.hypot(x, y);
  const strength = Math.max(0, (Math.min(distance, 1) - DEAD_ZONE) / (1 - DEAD_ZONE));
  const dx = distance ? x / distance * strength : 0, dy = distance ? y / distance * strength : 0;
  return { forward: Math.max(0, -dy), backward: Math.max(0, dy), left: Math.max(0, -dx), right: Math.max(0, dx) };
}

class TouchControls {
  constructor(controllerManager) {
    this.controller = controllerManager;
    this.root = document.getElementById('touch-controls');
    this.stick = document.getElementById('touch-stick'); // the whole zone
    this.base = document.getElementById('touch-stick-base');
    this.knob = document.getElementById('touch-stick-knob');
    this.buttons = this.root ? [...this.root.querySelectorAll('[data-touch-action]')] : [];
    this.buttonPointers = new Map(); // pointer id -> { button it is on or null, action, boxes }
    this.stickPointer = null;
    this.stickKind = 'steer';
    this.enabled = true;
    this.available = false;
    this.touchSeen = false;
    this.onAvailabilityChange = null;
    this.onHorn = null;
    this.onUse = null; // called whenever a control is touched
    // Phones and tablets; a laptop with a touch screen as well keeps its own interface until the city is touched
    this.media = window.matchMedia('(pointer: coarse)');

    if (!this.root || !this.stick || !this.base || !this.knob) return;

    this.stick.addEventListener('pointerdown', (event) => {
      if (!this.canInteract() || event.button !== 0 || this.stickPointer !== null || this.buttonPointers.has(event.pointerId)) return;
      event.preventDefault();
      event.stopPropagation();
      this.stickPointer = event.pointerId;
      this.stick.setPointerCapture(event.pointerId);
      this.stick.classList.add('is-pressed');
      this.placeStick(event.clientX, event.clientY);
      this.moveStick(event);
      this.onUse?.(this.mode);
    });
    this.stick.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.stickPointer) return;
      event.preventDefault();
      event.stopPropagation();
      this.moveStick(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.stick.addEventListener(type, (event) => this.releaseStick(event.pointerId));
    }

    for (const button of this.buttons) {
      button.addEventListener('pointerdown', (event) => {
        if (!this.canInteract() || button.hidden || event.button !== 0 || this.buttonPointers.has(event.pointerId) || event.pointerId === this.stickPointer) return;
        event.preventDefault();
        event.stopPropagation();
        const action = button.getAttribute('data-touch-action');
        const boxes = this.buttons.filter((b) => !b.hidden).map((b) => ({ button: b, box: b.getBoundingClientRect() }));
        this.buttonPointers.set(event.pointerId, { button, owner: button, action, boxes });
        button.setPointerCapture(event.pointerId);
        this.updateButtons();
        if (action === 'horn') this.onHorn?.();
        this.onUse?.(this.mode);
      });
      button.addEventListener('pointermove', (event) => this.slideButton(event));
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        button.addEventListener(type, (event) => this.releaseButton(event.pointerId));
      }
    }

    // Keeps iOS from starting a text selection, its magnifier or a scroll under a resting thumb
    this.root.addEventListener('touchstart', (event) => {
      if (event.cancelable) event.preventDefault();
    }, { passive: false });
    // Safety net for a phone that swallowed the end of a pointer (a call, a system gesture): no finger, no input
    for (const type of ['touchend', 'touchcancel']) {
      document.addEventListener(type, (event) => {
        if (event.touches?.length === 0 && (this.stickPointer !== null || this.buttonPointers.size)) this.reset();
      }, { passive: true });
    }

    this.media.addEventListener('change', () => this.updateAvailability());
    // Hybrid devices can report a fine pointer until their first touch. Capture runs before the control handlers. A touch
    // on a button of the desktop's interface presses it, rather than swap the interface under the finger.
    document.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch' || this.touchSeen || event.target?.closest?.('button, a, input, .popover, .fullmap-modal')) return;
      this.touchSeen = true;
      this.updateAvailability();
    }, { capture: true, passive: true });
    window.addEventListener('blur', () => this.reset());
    window.addEventListener('pagehide', () => this.reset());
    // Turning the phone moves the controls from under the thumbs. The address bar sliding away changes the height only and
    // must not lift a foot off the gas.
    this.width = window.innerWidth;
    window.addEventListener('resize', () => {
      const turned = window.innerWidth !== this.width;
      this.width = window.innerWidth;
      if (turned) this.reset();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.reset();
    });

    this.setMode(controllerManager.activeMode || 'car');
    this.updateAvailability();
  }

  canInteract() {
    return this.enabled && this.available && !document.hidden;
  }

  updateAvailability() {
    const available = this.media.matches || this.touchSeen;
    const changed = available !== this.available;
    if (changed) this.reset();
    this.available = available;
    document.body.classList.toggle('touch-enabled', available);
    this.root.hidden = !this.enabled || !available;
    if (changed && typeof this.onAvailabilityChange === 'function') this.onAvailabilityChange(available);
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) this.reset();
    if (this.root) this.root.hidden = !this.enabled || !this.available;
  }

  setMode(mode) {
    if (!Object.hasOwn(MODES, mode)) return;
    this.reset();
    this.mode = mode;
    this.stickKind = MODES[mode].stick;
    if (!this.root || !this.stick) return;
    this.stick.setAttribute('data-stick', this.stickKind);
    this.stick.setAttribute('aria-label', STICK_NAMES[this.stickKind]);
    for (const button of this.buttons) {
      const action = button.getAttribute('data-touch-action');
      const names = MODES[mode][action];
      button.hidden = !names;
      if (!names) continue;
      button.setAttribute('aria-label', names[1]);
      const label = this.root.querySelector(`[data-touch-label="${action}"]`);
      if (label) label.textContent = names[0];
    }
  }

  /** Lights up the word on the brake pedal that says what it does at this speed (m/s, negative backwards) */
  showBrake(speed) {
    const does = speed > ROLLING ? 'brake' : 'reverse';
    if (does === this.brakeDoes || !this.root) return;
    this.brakeDoes = does;
    this.buttons.find((b) => b.getAttribute('data-touch-action') === 'backward')?.setAttribute('data-does', does);
  }

  /** Puts the stick under the thumb. The drawing stays inside its zone, the input counts from where the thumb landed */
  placeStick(x, y) {
    const zone = this.stick.getBoundingClientRect(), base = this.base.getBoundingClientRect(), knob = this.knob.getBoundingClientRect();
    this.zone = zone;
    this.baseSize = { w: base.width, h: base.height };
    this.stickCenter = { x, y };
    // (enough way to tell walking from running, also where a low screen draws the stick small)
    this.stickRadius = Math.max(this.stickKind === 'steer' ? 24 : 40, (base.width - knob.width) / 2);
    this.drawStick();
  }

  drawStick() {
    const { zone, baseSize: { w, h }, stickCenter: c } = this;
    const inside = (value, size, half) => Math.max(half, Math.min(size - half, value));
    this.base.style.setProperty('--base-x', `${inside(c.x - zone.left, zone.width, w / 2)}px`);
    this.base.style.setProperty('--base-y', `${inside(c.y - zone.top, zone.height, h / 2)}px`);
  }

  moveStick(event) {
    const radius = this.stickRadius;
    let x = event.clientX - this.stickCenter.x, y = event.clientY - this.stickCenter.y;
    if (this.stickKind === 'steer') {
      y = 0;
      // Less room to the edge of the screen than to the other side: full lock is reached at the edge
      const travel = x < 0 ? Math.max(20, Math.min(radius, this.stickCenter.x - this.zone.left)) : radius;
      if (Math.abs(x) > travel) {
        // The centre follows a thumb that goes further, so that steering back answers at once
        this.stickCenter.x = event.clientX - Math.sign(x) * travel;
        x = Math.sign(x) * travel;
        this.drawStick();
      }
      const strength = steerStrength(Math.abs(x) / travel);
      this.setStick({ forward: 0, backward: 0, left: x < 0 ? strength : 0, right: x > 0 ? strength : 0 });
      x *= radius / travel;
    } else {
      const inputs = this.stickKind === 'walk' ? walkInputs : flyInputs;
      this.setStick(inputs(x / radius, y / radius));
      const out = Math.max(1, Math.hypot(x, y) / radius);
      x /= out;
      y /= out;
    }
    this.knob.style.setProperty('--stick-x', `${x}px`);
    this.knob.style.setProperty('--stick-y', `${y}px`);
  }

  setStick(inputs) {
    this.stickInputs = inputs;
    this.applyInputs(STICK_ACTIONS);
  }

  /** Stick and buttons share the actions: the strongest one counts, and the brake wins over the gas */
  applyInputs(actions) {
    const pressed = new Set([...this.buttonPointers.values()].filter((p) => p.button).map((p) => p.action));
    for (const action of actions) {
      const held = pressed.has(action) && !(action === 'forward' && pressed.has('backward'));
      this.controller.setTouchInput(action, Math.max(held ? 1 : 0, this.stickInputs?.[action] || 0));
    }
  }

  releaseCapture(element, pointerId) {
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
  }

  releaseStick(pointerId) {
    if (pointerId !== this.stickPointer || this.stickPointer === null) return;
    this.stickPointer = null;
    this.releaseCapture(this.stick, pointerId);
    this.stick.classList.remove('is-pressed');
    this.knob.style.setProperty('--stick-x', '0px');
    this.knob.style.setProperty('--stick-y', '0px');
    this.setStick(null);
  }

  updateButtons() {
    const pressed = new Set([...this.buttonPointers.values()].map((p) => p.button));
    for (const button of this.buttons) {
      button.classList.toggle('is-pressed', pressed.has(button));
      button.setAttribute('aria-pressed', String(pressed.has(button)));
    }
    this.applyInputs(['forward', 'backward', 'up', 'down']);
  }

  /** A finger sliding off its pedal lets go of it, sliding onto the next one presses that (the horn only sounds when tapped) */
  slideButton(event) {
    const pointer = this.buttonPointers.get(event.pointerId);
    if (!pointer) return;
    event.preventDefault();
    event.stopPropagation();
    const over = ({ box }, slop) => event.clientX >= box.left - slop && event.clientX <= box.left + box.width + slop &&
      event.clientY >= box.top - slop && event.clientY <= box.top + box.height + slop;
    const horn = (b) => b.getAttribute('data-touch-action') === 'horn';
    const hit = pointer.boxes.find((b) => b.button === pointer.button && over(b, PEDAL_SLOP)) ||
      pointer.boxes.find((b) => over(b, 0) && (b.button === pointer.owner || (!horn(b.button) && !horn(pointer.owner))));
    const button = hit ? hit.button : null;
    if (button === pointer.button) return;
    pointer.button = button;
    if (button) pointer.action = button.getAttribute('data-touch-action');
    this.updateButtons();
  }

  releaseButton(pointerId) {
    const pointer = this.buttonPointers.get(pointerId);
    if (!pointer) return;
    this.buttonPointers.delete(pointerId);
    this.releaseCapture(pointer.owner, pointerId);
    this.updateButtons();
  }

  reset() {
    this.releaseStick(this.stickPointer);
    for (const pointerId of [...this.buttonPointers.keys()]) this.releaseButton(pointerId);
    this.controller.clearTouchInput();
  }
}

export { TouchControls, steerStrength, walkInputs };
