// What thumbs and mouse can press while the story runs: a stick one can see, two arrows for a wheel, and the pictures on the buttons.
// Nobody should have to read how it is done.

const ICONS = {
  walk: 'M13 7l-2 6 3 3 1 5M11 13l-1.5 4L6 20.500M12.5 8L8.5 10 7.5 13M13.5 8l2.5 3 3 1M14.5 3.800a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 1 1 3.4 0z',
  ride: 'M9.3 8.300C6.3 7 5.6 3.6 6.4 1.800c2.2.700 3.5 3 3.9 5.900M14.7 8.300c3-1.3 3.7-4.7 2.9-6.5-2.2.700-3.5 3-3.9 5.900M9.3 8.300c1.7-1 3.7-1 5.4 0 .9 2.7.600 5 0 7.7 1 3.2-.6 6-2.7 6s-3.7-2.8-2.7-6c-.6-2.7-.9-5 0-7.700zM10.2 12v.500M13.8 12v.500M11 18.800v.300M13 18.800v.3',
  off: 'M12 3v12M7 10l5 5 5-5M4 21h16',
  stop: 'M8 5v14M16 5v14',
  sign: 'M4 20l1-4.500L16 4.500l3.5 3.500L8.5 19zM13.5 7l3.5 3.500M13 21h7',
  boat: 'M2.5 16.500h19L18 21H7zM11 16.500V5M7.5 14.500L18.5 2.500c1.2 4 1 8-1.5 11.500z',
  dive: 'M2 5c2-2 4-2 6.6 0s4.6 2 6.8 0 4.6-2 6.6 0M12 9v12M7 16l5 5 5-5',
  up: 'M2 5c2-2 4-2 6.6 0s4.6 2 6.8 0 4.6-2 6.6 0M12 21V9M7 14l5-5 5 5',
  shell: 'M12 20.500c-2 0-3-1-3-2.300C5 15.5 2.8 11 4 8c3-4.7 13-4.7 16 0 1.2 3-1 7.5-5 10.2 0 1.3-1 2.3-3 2.300zM12 18V5M9.6 17L7.3 6.300M14.4 17l2.3-10.7',
  knife: 'M3.5 20.500l6-6M8.5 13l8.5-9.500c2.5 2.3 2.5 5.5 0 8L12 16.500z',
  pearl: 'M18.5 12a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0zM9 11a3.2 3.2 0 0 1 2.5-2.5',
  wait: 'M2.5 12c5-7.5 14-7.5 19 0-5 7.5-14 7.5-19 0zM14.7 12a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 1 1 5.4 0z',
  next: 'M4 12h15M13 6l6 6-6 6',
  left: 'M15 4l-8 8 8 8',
  right: 'M9 4l8 8-8 8'
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name] || ICONS.next);
  svg.append(path);
  return svg;
}

const REACH = 46; // px: how far the knob comes out of the middle

/** mode: 'walk' and 'swim' with the stick, 'steer' with two arrows, null: neither */
class Pad {
  constructor(input) {
    this.input = input;
    this.stick = document.getElementById('stick');
    this.knob = this.stick.firstElementChild;
    this.mode = undefined;
    this.known = false; // whether the stick has been used, and need not show how it moves any more
    for (const [id, code] of [['left', 'KeyA'], ['right', 'KeyD']]) {
      const b = this[id] = document.getElementById(id), off = () => { input.held.delete(code); b.classList.remove('down'); };
      b.prepend(icon(id));
      b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); input.held.add(code); b.classList.add('down'); });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(type, off);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    this.show(null);
  }

  show(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.input.sticks = mode === 'walk' || mode === 'swim';
    if (!this.input.sticks) this.input.stick = null;
    this.stick.hidden = !this.input.sticks;
    this.left.hidden = this.right.hidden = mode !== 'steer';
    this.glow(0);
  }

  /** Which arrow brings one where one should go: -1 left, 1 right, 0 neither */
  glow(side) {
    this.left.classList.toggle('glow', side < 0);
    this.right.classList.toggle('glow', side > 0);
  }

  /** The ring lies under the thumb, the knob goes with it. busy: one goes by oneself just now, and need not be shown how */
  update(busy = false) {
    const { stick: at } = this.input;
    if (this.stick.hidden) return;
    this.stick.classList.toggle('held', Boolean(at));
    if (at) {
      const x = at.x - at.x0, y = at.y - at.y0, l = Math.hypot(x, y), k = l > REACH ? REACH / l : 1;
      if (l > REACH * 0.6) this.known = true;
      this.stick.style.transform = `translate(${at.x0}px, ${at.y0}px)`;
      this.knob.style.transform = `translate(${(x * k).toFixed(1)}px, ${(y * k).toFixed(1)}px)`;
    } else if (this.stick.style.transform) this.stick.style.transform = this.knob.style.transform = '';
    this.stick.classList.toggle('hint', !this.known && !at && !busy);
  }
}

export { ICONS, Pad, icon };
