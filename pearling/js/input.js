// Keys, mouse and touch, for whoever is in charge at the moment: the walker, the rider, the helmsman or the diver. On a touch
// screen the left thumb is a stick (it appears where it lands) and the right one looks around.

const KEYS = { KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
const DO = new Set(['KeyE', 'Space', 'Enter']);
const STICK = 46; // px from the middle of the stick to a full push; half as much again hurries
const clamp1 = (v) => Math.min(1, Math.max(-1, v));

class Input {
  constructor(element) {
    this.held = new Set();
    this.stick = null; // { id, x0, y0, x, y }
    this.finger = null; // the one that looks: { id, x, y, from: where and when it came down }
    this.right = this.down = 0; // rad the view has been turned since the last read()
    this.sticks = true; // whether the left thumb is a stick now (see pad.js); else every finger looks round
    this.seconds = 0; // how often the other button was pressed, or Q
    this.acts = 0; // how often the action was asked for (E, space, enter or the button on the screen)
    this.taps = []; // short touches or clicks since the last picture: { x, y } from -1 to 1, y up, as a Raycaster takes them
    this.touch = matchMedia('(pointer: coarse)').matches;
    document.body.classList.toggle('thumbs', this.touch);
    this.onKey = null; // (code) => void, for single keys
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('button, a')) return;
      if (KEYS[e.code] || DO.has(e.code)) e.preventDefault();
      if (!e.repeat) {
        if (DO.has(e.code)) this.acts++;
        if (e.code === 'KeyQ') this.seconds++;
        this.onKey?.(e.code);
      }
      this.held.add(e.code);
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.held.clear());
    element.style.touchAction = 'none';
    element.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' && !document.body.classList.contains('thumbs')) { this.touch = true; document.body.classList.add('thumbs'); }
      element.setPointerCapture(e.pointerId);
      const at = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, since: performance.now(), far: 0 };
      if (e.pointerType !== 'mouse' && this.sticks && e.clientX < innerWidth * 0.45 && !this.stick) this.stick = at;
      else if (!this.finger) this.finger = at;
    });
    element.addEventListener('pointermove', (e) => {
      const at = [this.stick, this.finger].find((f) => f?.id === e.pointerId);
      if (!at) return;
      if (at === this.finger) {
        const k = e.pointerType === 'mouse' ? 0.0032 : 0.0052;
        this.right += (e.clientX - at.x) * k;
        this.down += (e.clientY - at.y) * k;
      }
      at.x = e.clientX;
      at.y = e.clientY;
      at.far = Math.max(at.far, Math.hypot(at.x - at.x0, at.y - at.y0));
    });
    const up = (e) => {
      for (const name of ['stick', 'finger']) {
        const at = this[name];
        if (at?.id !== e.pointerId) continue;
        this[name] = null;
        if (e.type === 'pointerup' && at.far < 9 && performance.now() - at.since < 320) this.taps.push({ x: at.x / innerWidth * 2 - 1, y: 1 - at.y / innerHeight * 2 });
      }
    };
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
  }

  /** { side: -1 left .. 1 right, ahead: -1 back .. 1 ahead, hurry, right, down: rad the view was turned since the last call } */
  read() {
    let side = 0, ahead = 0, hurry = this.held.has('ShiftLeft') || this.held.has('ShiftRight');
    for (const code of this.held) if (KEYS[code]) { side += KEYS[code][0]; ahead += KEYS[code][1]; }
    if (this.stick) {
      const x = (this.stick.x - this.stick.x0) / STICK, y = (this.stick.y0 - this.stick.y) / STICK;
      side += clamp1(x);
      ahead += clamp1(y);
      hurry ||= Math.hypot(x, y) > 1.5;
    }
    const out = { side: clamp1(side), ahead: clamp1(ahead), hurry, right: this.right, down: this.down };
    this.right = this.down = 0;
    return out;
  }

  /** Whether the action was asked for since the last call */
  acted() {
    const yes = this.acts > 0;
    this.acts = 0;
    return yes;
  }

  /** The same for the other button */
  second() {
    const yes = this.seconds > 0;
    this.seconds = 0;
    return yes;
  }

  /** After every picture: what nobody took is gone */
  settle() {
    this.taps.length = 0;
    this.seconds = 0;
    this.acts = 0;
  }
}

/** Runs something when a button is clicked or tapped. A browser makes no click of a tap while another finger is down, and here one often steers */
function pressed(button, run) {
  let from = null;
  button.addEventListener('touchstart', (e) => { from = e.changedTouches[0]; }, { passive: true });
  button.addEventListener('touchend', (e) => {
    const to = e.changedTouches[0], far = from ? Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) : Infinity;
    from = null;
    if (far > 14) return; // (a list was moved)
    if (e.cancelable) e.preventDefault(); // (no click after it)
    run();
  });
  button.addEventListener('click', () => run());
}

export { Input, pressed };
