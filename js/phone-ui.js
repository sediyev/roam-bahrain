// What a phone's screen needs besides the thumbs' controls (js/touch-controls.js): hints that show once, sheets, a browser
// that keeps its own gestures to itself, room for the keyboard, full screen, and a screen that stays on.

// Shown until the control is used for the first time, once per phone
const HINTS = {
  car: 'Left thumb steers, right thumb drives.\nHold the brake to go backwards.\nDrag the picture to look around.',
  cyclist: 'Left thumb steers, right thumb pedals.\nDrag the picture to look around.',
  person: 'Push the left thumb a little to walk, far to run.\nDrag the picture to look around.',
  helicopter: 'Left thumb flies forward and turns,\nright thumb goes up and down.',
  map: 'Tap a place to go there. Pinch to zoom.'
};
const HINTS_KEY = 'bahrain-hints';
const HINT_SECONDS = 9; // the longest one stays without being followed

/** Pixels at the bottom of a page `height` high that the on-screen keyboard covers. The browser's own bars are lower */
function keyboardHeight(height, viewport) {
  if (!viewport || viewport.scale > 1.05) return 0;
  const covered = height - viewport.height - viewport.offsetTop;
  return covered > 120 ? Math.round(covered) : 0;
}

class PhoneUI {
  constructor({ touchControls, mapSystem, audioSystem, hudToggle }) {
    this.touch = touchControls;
    this.map = mapSystem;
    this.started = false; // the city is on screen
    this.hint = null;
    this.wanted = null; // hint to show once started
    this.wakeLock = null;
    this.elHint = document.getElementById('touch-hint');
    this.elMapHint = document.getElementById('fullmap-hover-info');
    try { this.seen = new Set(JSON.parse(localStorage.getItem(HINTS_KEY)) || []); } catch { this.seen = new Set(); }

    this.keepBrowserOut();
    this.bindSheets(hudToggle);
    this.bindKeyboardInset();
    this.bindFullscreen();
    touchControls.onUse = (mode) => this.doneWith(mode);
    // iOS lets sound start on the end of a touch only, which the audio system doesn't listen for
    for (const type of ['pointerup', 'touchend']) {
      document.addEventListener(type, () => { if (touchControls.available) audioSystem?.unlock?.(); }, { passive: true });
    }
    document.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'mouse') this.keepAwake();
      if (event.target === mapSystem?.fullCanvas) this.doneWith('map');
    }, { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.keepAwake(); });
    this.keepAwake(); // compiling the shaders can outlast a phone's patience too
  }

  /** The city is on screen */
  start() {
    this.started = true;
    if (this.wanted) this.showHint(this.wanted);
  }

  /** No zoom, selection, long-press menu or rubber band: every gesture belongs to the game, except in lists and fields */
  keepBrowserOut() {
    const on = (type, handler) => document.addEventListener(type, (event) => {
      if (this.touch.available && event.cancelable) handler(event);
    }, { passive: false });
    const within = (event, selector) => event.target instanceof Element && event.target.closest(selector);
    for (const type of ['gesturestart', 'gesturechange', 'dblclick']) on(type, (event) => event.preventDefault()); // (Safari's pinch)
    for (const type of ['contextmenu', 'selectstart']) on(type, (event) => { if (!within(event, 'input')) event.preventDefault(); });
    on('touchmove', (event) => {
      if (event.touches.length > 1 || !within(event, '.popover, input')) event.preventDefault();
    });
  }

  /** Teleport, cameras & menu: popovers that css/style.css turns into sheets at the bottom of the screen */
  bindSheets(hudToggle) {
    for (const sheet of document.querySelectorAll('.popover[popover]')) {
      sheet.querySelector('.sheet-close')?.addEventListener('click', () => sheet.hidePopover());
      sheet.addEventListener('toggle', (event) => {
        if (event.newState !== 'open' || !this.touch.available) return;
        this.touch.reset(); // a sheet covers the pedals
        sheet.scrollTop = 0;
      });
    }
    const menu = document.getElementById('menu-popover');
    document.getElementById('menu-clean')?.addEventListener('click', () => {
      menu.hidePopover();
      hudToggle?.click();
    });
  }

  /** The keyboard covers the lower part of the page without resizing it: --kb (css) and the map keep clear of it */
  bindKeyboardInset() {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let covered = 0;
    const update = () => {
      const now = this.touch.available ? keyboardHeight(window.innerHeight, viewport) : 0;
      if (now === covered) return;
      covered = now;
      document.documentElement.style.setProperty('--kb', `${now}px`);
      if (this.map) this.map.hiddenBelow = now;
      // iOS may have scrolled the page to show the field
      if (!now) window.scrollTo(0, 0);
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
  }

  /** Full screen where pages may ask for it (Android, iPad); on an iPhone only the home screen gives it */
  bindFullscreen() {
    const row = document.getElementById('menu-fullscreen'), tip = document.getElementById('menu-install');
    const installed = navigator.standalone === true || ['fullscreen', 'standalone'].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches);
    if (tip) tip.hidden = installed || navigator.standalone === undefined; // only iOS has navigator.standalone
    if (!row || installed || !document.fullscreenEnabled) return;
    row.hidden = false;
    if (tip) tip.hidden = true;
    row.addEventListener('click', () => {
      const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      change?.catch?.(() => {});
    });
    document.addEventListener('fullscreenchange', () => {
      const full = !!document.fullscreenElement;
      row.setAttribute('aria-pressed', String(full));
      row.querySelector('.menu-state').textContent = full ? 'On' : 'Off';
    });
  }

  /** The screen would go dark with both thumbs resting on the glass. The lock ends whenever the page is hidden */
  async keepAwake() {
    if (!this.touch.available || document.hidden || this.wakeLock || !navigator.wakeLock) return;
    this.wakeLock = 'asked';
    try {
      const lock = this.wakeLock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (this.wakeLock === lock) this.wakeLock = null; });
    } catch {
      this.wakeLock = null; // low battery: the next touch asks again
    }
  }

  /** Android's back button closes the map instead of leaving the city, which would have to load again */
  mapToggled(open) {
    if (open) this.showHint('map');
    if (open && this.touch.available && window.CloseWatcher && !this.backWatcher) {
      this.backWatcher = new window.CloseWatcher();
      this.backWatcher.onclose = () => {
        this.backWatcher = null;
        if (this.map.isFullMapOpen) this.map.toggleFullMap(false);
      };
    } else if (!open) {
      this.backWatcher?.destroy();
      this.backWatcher = null;
    }
  }

  /** Says once how a mode, or the map, is controlled */
  showHint(id) {
    if (this.hint && this.hint !== id) this.hideHint();
    this.wanted = id === 'map' ? this.wanted : id;
    if (!this.touch.available || !HINTS[id] || this.seen.has(id) || (id !== 'map' && !this.started)) return;
    const el = id === 'map' ? this.elMapHint : this.elHint;
    if (!el) return;
    this.hint = id;
    el.textContent = HINTS[id];
    el.classList.add('is-shown');
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.hideHint(), HINT_SECONDS * 1000);
  }

  hideHint() {
    clearTimeout(this.hintTimer);
    for (const el of [this.elHint, this.elMapHint]) el?.classList.remove('is-shown');
    this.hint = null;
  }

  /** It has been used: its hint fades and doesn't come back */
  doneWith(id) {
    if (!HINTS[id]) return;
    if (this.hint === id) {
      clearTimeout(this.hintTimer);
      this.hintTimer = setTimeout(() => this.hideHint(), 1500);
    }
    if (this.seen.has(id)) return;
    this.seen.add(id);
    try { localStorage.setItem(HINTS_KEY, JSON.stringify([...this.seen])); } catch { /* it shows again next time */ }
  }
}

export { PhoneUI, keyboardHeight };
