import * as THREE from 'three/webgpu';
import { pressed } from './input.js';
import { icon } from './pad.js';

// What is written over the picture: what to do next, what is said, a button for the thing at hand, a mark over the place to go to,
// the breath of the diver, and the pages between the chapters.

const $ = (id) => document.getElementById(id);
const _v = new THREE.Vector3();

function element(tag, text = '', className = '') {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (className) e.className = className;
  return e;
}

class Hud {
  constructor(input) {
    this.input = input;
    this.shown = {};
    this.target = null; // { at: Vector3 or () => Vector3, text }
    this.quiet = 0; // s until what is said goes
    this.next = ['', '']; // what the large button does while nothing is at hand: goes there by itself (see go)
    pressed($('act'), () => { input.acts++; });
    pressed($('side'), () => { input.seconds++; });
    // As long as a finger stays on it (chapters/spring.js)
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture']) $('act').addEventListener(type, () => { if (type === 'pointerdown') input.held.add('Hold'); else input.held.delete('Hold'); });
    $('act').addEventListener('contextmenu', (e) => e.preventDefault());
  }

  write(id, text) {
    if (this.shown[id] === text) return;
    this.shown[id] = text;
    $(id).textContent = text || '';
    $(id).hidden = !text;
  }

  /** The one thing to do now, at the top; '' for nothing */
  goal(text) { this.write('goal', text); }

  /** A line at the foot of the picture, gone after a while */
  say(text, seconds = 3 + text.length * 0.055) {
    this.write('says', text);
    this.quiet = seconds;
  }

  /** What E, space or a tap on the button does here ('Get on the donkey'); '' or null: nothing. Ask input.acted() whether it was done */
  offer(text, picture = 'next') {
    this.shown.act = text || '';
    this.picture = picture;
    this.face();
  }

  /** What the large button does as long as there is no offer; '' for nothing */
  go(text, picture = 'next', wanted = false) {
    this.next = [text, picture];
    this.wanted = wanted; // (it beats, for somebody who has stood still for a while)
    this.face();
  }

  /** The smaller button above it: another thing one can do here (input.second()). urgent: it beats */
  other(text, picture = 'next', urgent = false) {
    this.button('side', text, picture);
    $('side').classList.toggle('urgent', urgent);
  }

  face() {
    if (this.shown.act) this.button('act', this.shown.act, this.picture); else this.button('act', ...this.next);
    $('act').classList.toggle('ready', Boolean(this.shown.act || this.wanted));
  }

  /** A button with a picture and a word or two */
  button(id, text, picture) {
    const key = `${text} ${picture}`, e = $(id);
    if (e.dataset.key === key) return;
    e.dataset.key = key;
    e.hidden = !text;
    if (text) e.replaceChildren(icon(picture), element('span', text));
  }

  /** The title of a history card one may read here; '' for none */
  note(title) { this.write('note', title); }

  /** A mark over the place to go to: a Vector3 (or a function that returns one) and a word; null: none */
  mark(at, text = '') {
    this.target = at ? { at, text } : null;
    if (!at) $('mark').hidden = true;
  }

  /** The breath left, 1 to 0; null: not shown */
  breath(share) {
    const e = $('breath');
    e.hidden = share === null;
    if (share === null) return;
    e.firstElementChild.style.transform = `scaleX(${Math.max(0, share).toFixed(3)})`;
    e.classList.toggle('low', share < 0.28);
  }

  /** Something counted, at the top right ('14 shells'); '' for nothing */
  count(text) { this.write('count', text); }

  /** The picture darkens (1) or comes back (0), within so many seconds. Resolves when it has */
  dim(amount, seconds = 0.7) {
    const e = $('dim');
    e.style.transition = `opacity ${seconds}s ease`;
    e.style.opacity = amount;
    e.style.pointerEvents = amount ? 'auto' : 'none';
    return new Promise((done) => setTimeout(done, seconds * 1000));
  }

  /**
   * A page over the picture: { over: small words above, title, text: [paragraph ...], rows: [[what, how much, 'sum'] ...] (an
   * account), small: a source or a doubt, choices: [[label, value] ...], wait: a promise until which one cannot go on, bar: how far it is until then (js/loading.js), list: the choices one below the other }.
   * Resolves with the value chosen. The world goes on behind it unless `solid`.
   */
  page({ over = '', title = '', text = [], rows = null, small = '', choices = [['Go on', true]], wait = null, bar = null, solid = false, list = false }) {
    const box = $('page'), inner = element('div', '', list ? 'leaf list' : 'leaf');
    if (over) inner.append(element('p', over, 'over'));
    if (title) inner.append(element('h2', title));
    for (const p of text) inner.append(element('p', p));
    if (rows) {
      const table = element('table'), body = element('tbody');
      for (const [what, much, kind = ''] of rows) {
        const row = element('tr', '', kind), head = element('th', what);
        head.scope = 'row';
        row.append(head, element('td', much));
        body.append(row);
      }
      table.append(body);
      inner.append(table);
    }
    if (small) inner.append(element('p', small, 'small'));
    const line = element('div', '', 'choices');
    if (bar) inner.append(bar.box);
    inner.append(line);
    box.replaceChildren(inner);
    box.classList.toggle('solid', solid);
    box.hidden = false;
    box.scrollTop = 0;
    return new Promise((resolve) => {
      const buttons = choices.map(([label, value]) => {
        const b = element('button', label);
        b.type = 'button';
        pressed(b, () => { box.hidden = true; this.input.held.clear(); this.input.settle(); resolve(value); });
        line.append(b);
        return b;
      });
      const free = () => { for (const b of buttons) b.disabled = false; line.classList.remove('waits'); bar?.box.remove(); buttons[0]?.focus({ preventScroll: true }); };
      if (!wait) return free();
      for (const b of buttons) b.disabled = true;
      line.classList.add('waits');
      wait.then(free, () => {});
    });
  }

  get reading() { return !$('page').hidden; }

  /** Everything off, between chapters */
  clear() {
    this.goal('');
    this.offer('');
    this.go('');
    this.other('');
    this.note('');
    this.count('');
    this.write('says', '');
    this.breath(null);
    this.mark(null);
  }

  update(dt, camera) {
    if (this.quiet > 0 && (this.quiet -= dt) <= 0) this.write('says', '');
    if (!this.target) return;
    const e = $('mark'), { at, text } = this.target;
    _v.copy(typeof at === 'function' ? at() : at);
    const away = _v.distanceTo(camera.position);
    _v.project(camera);
    const behind = _v.z > 1;
    // Out of the picture it waits at the edge, on the side to turn to
    let x = behind ? -Math.sign(_v.x || 1) * 0.92 : _v.x, y = behind ? 0 : _v.y;
    x = Math.min(0.92, Math.max(-0.92, x));
    y = Math.min(0.72, Math.max(-0.6, y));
    e.hidden = false;
    // An arrow that points to where one has to turn
    const out = behind || Math.abs(_v.x) > 0.95;
    e.classList.toggle('out', out);
    e.classList.toggle('left', out && x < 0);
    const px = (x + 1) / 2 * innerWidth;
    e.style.transform = `translate(${px.toFixed(1)}px, ${((1 - y) / 2 * innerHeight).toFixed(1)}px)`;
    const far = away > 15 ? `${Math.round(away / 5) * 5} m` : '';
    const label = [text, far].filter(Boolean).join(', '), half = label.length * 3.8 + 12; // (about how wide it is)
    this.write('mark-text', label);
    $('mark-text').style.transform = `translateX(calc(-50% + ${(Math.max(0, half - px) - Math.max(0, px + half - innerWidth)).toFixed(0)}px))`;
  }
}

export { Hud };
