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
  women: 'M12 3.200a3 3 0 0 0-3 3c0 2-.8 3.600-2.200 5l1.500 1L7 20.500h10L15.700 12.200l1.500-1C15.800 9.800 15 8.200 15 6.200a3 3 0 0 0-3-3zM10.300 9.500c1 1 2.400 1 3.400 0M4.800 7.500a2 2 0 0 0-2 2c0 1.500-.3 2.500-1.300 3.500M4 20.500l.8-7M19.200 7.500a2 2 0 0 1 2 2c0 1.500.3 2.500 1.300 3.500M20 20.500l-.8-7',
  branch: 'M5 21.500C8 14.500 12 8 19 2.500M8.500 14.500L4 12.500M8.500 14.500l5.500.500M11.300 10.300L6.800 7.800M11.300 10.300l6 .4M14.500 6.700L10.700 4M14.500 6.700l6 .3',
  fire: 'M12 21.500c-4 0-6.500-2.600-6.500-6 0-4 3.500-5.500 4-11 3 1.500 4.300 4 4.200 6.500 1-.5 1.600-1.400 1.800-2.500 2 2 3 4.300 3 7 0 3.400-2.500 6-6.500 6zM12 21.500c-1.700 0-2.800-1.200-2.800-2.700 0-1.800 1.600-2.500 2.800-4.300 1.200 1.800 2.800 2.500 2.800 4.300 0 1.500-1.100 2.700-2.800 2.700z',
  sea: 'M2 15c2-2 4-2 6.600 0s4.600 2 6.800 0 4.600-2 6.600 0M2 20c2-2 4-2 6.600 0s4.600 2 6.800 0 4.600-2 6.600 0M12 12.500c-2 0-3.200-1.200-3.200-3C8.800 7.300 11 6 11.500 2.500c2 1.500 3.700 4 3.700 7 0 1.800-1.200 3-3.200 3z',
  look: 'M2.5 13.500c5-7 14-7 19 0-5 7-14 7-19 0zM14.700 13.500a2.700 2.700 0 1 1-5.4 0 2.700 2.700 0 1 1 5.400 0zM5 5.500l1.300 2M12 3.200v2.500M19 5.500l-1.300 2',
  heart: 'M12 20.500C6 16 3.500 12.800 3.500 9.300 3.500 6.700 5.500 5 7.700 5c1.800 0 3.300 1 4.300 2.700C13 6 14.500 5 16.300 5c2.200 0 4.200 1.700 4.200 4.300 0 3.500-2.500 6.700-8.500 11.200z',
  bundle: 'M4 9.500c4-2.500 12-2.500 16 0 1.500 3 1.500 6.500 0 9-4 2.300-12 2.300-16 0-1.500-2.500-1.500-6 0-9zM8 7.800v12.300M16 7.800v12.300M9.500 7C9.500 5 10.500 3.800 12 3.800S14.500 5 14.500 7',
  skin: 'M10 3h4M10.500 3c0 2 .3 3-1.500 4.500C6.500 9.500 5.500 12 5.500 14.500c0 3.800 2.800 6.500 6.500 6.500s6.500-2.700 6.500-6.500c0-2.500-1-5-3.500-7C13.200 6 13.500 5 13.500 3M9.800 6.300h4.400M5.500 14c2-1.300 4.300-1.300 6.500 0s4.500 1.300 6.500 0',
  ladle: 'M3 13.500h11c0 4-2.300 6.500-5.500 6.500S3 17.500 3 13.500zM14 14.500C17 12 19.500 8 21 3.500M7 10.500c-1-1.200 1-2.300 0-3.800M10.500 10.500c-1-1.200 1-2.300 0-3.800',
  knot: 'M3 8c5 0 7 8 12 8 2.500 0 4-1.700 4-4s-1.500-4-4-4c-5 0-7 8-12 8M19 8.500l2.500-3M19 15.500l2.500 3',
  home: 'M3 11.500L12 4l9 7.500M5.500 9.700V20.500h13V9.700M10 20.500V14h4v6.500',
  wait: 'M2.5 12c5-7.5 14-7.5 19 0-5 7.5-14 7.5-19 0zM14.7 12a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 1 1 5.4 0z',
  jar: 'M9 3h6M9.500 3c0 2.500-.5 3.500-2.200 5.200-3 3.200-2.300 9.300 1.700 12.800h6c4-3.500 4.700-9.600 1.700-12.800C15 6.500 14.500 5.500 14.500 3M6 12.500c3 1.300 9 1.300 12 0',
  rice: 'M3 19.500h18M4.500 19.500C6.500 14 9 10.500 12 10.500s5.500 3.500 7.500 9M9 16.500l.8-1M12.500 14.500l.8 1M14.500 17.500l.9-.6M10.500 6.500l.6-1.500M13.500 4.500l.6-1.500M12 8.500v-.5',
  bread: 'M21 12.500c0 3.600-4 6.500-9 6.500s-9-2.900-9-6.500S7 6 12 6s9 2.900 9 6.500zM8 11.500l.8.6M12.500 9.500l.9.4M15.500 13.500l.8.500M10.500 15.500l.9.300M12.500 12.500l.7.4',
  coin: 'M19.500 12a7.500 7.500 0 1 1-15 0 7.500 7.500 0 1 1 15 0zM12 7.800v8.400M9.500 10c1.500-1.500 3.500-1.500 5 0M9.500 14c1.500 1.500 3.500 1.500 5 0',
  arms: 'M12 7.500a2.300 2.300 0 1 0 0-4.600 2.300 2.300 0 0 0 0 4.600zM3 8.500c2.500 2.600 5 3.500 9 3.500s6.500-.9 9-3.500M9 12v9M15 12v9M9 16.500h6',
  pour: 'M4 4.500l7.500-1.500 4 6.500-4.500 3zM11.500 13.500v.01M9.500 16.500v.01M13 17v.01M4.500 18.500c0 3.500 15 3.500 15 0',
  shake: 'M5.500 10.500c0 8 13 8 13 0zM3.500 10.500h17M2.500 5.500L5 7.500 2.500 3M21.500 5.500L19 7.500l2.500-4.500M10 7.500v.01M14 6.500v.01',
  scales: 'M12 3.500V20M8 20.500h8M4 7h16M4 7l-2.500 6.500h5zM20 7l-2.500 6.500h5zM1.500 13.500c0 3 5 3 5 0M17.500 13.500c0 3 5 3 5 0',
  light: 'M12 16.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 1 0 0 9zM12 2v2.500M12 19.500V22M2 12h2.500M19.500 12H22M5 5l1.700 1.700M17.300 17.300L19 19M19 5l-1.700 1.700M6.700 17.300L5 19',
  hand: 'M7 12V6.500a1.300 1.300 0 0 1 2.600 0V11M9.600 10V4.300a1.300 1.300 0 0 1 2.600 0V10M12.200 10.500V5a1.300 1.300 0 0 1 2.600 0v6M14.800 11V7.300a1.300 1.300 0 0 1 2.600 0V15c0 3.500-2 6-5.400 6-3 0-4.300-1.500-5.700-4L4 13.300a1.400 1.400 0 0 1 2.300-1.500L7 13',
  coffee: 'M5 9h11v5c0 3.500-2.500 5.500-5.500 5.500S5 17.500 5 14zM16 10.500c4.500-1 4.500 5.500-.5 5.500M8.500 6.500c-1-1.500 1-2 0-3.500M12.500 6.500c-1-1.500 1-2 0-3.500',
  case: 'M3 11.500h18V19H3zM3 11.500L5.500 5h13L21 11.500M10.500 11.500v2.500h3v-2.500',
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
