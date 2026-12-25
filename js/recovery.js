// What happens when the page cannot run or stops running: which browsers can, a message with a way on instead of a frozen
// picture, and a note of visits that broke down, so that the next one starts more carefully instead of breaking the same
// way. quality.js decides what "more carefully" means.

const VISIT = 'bahrain-visit', TAB = 'bahrain-tab', TROUBLES = 'bahrain-troubles';
const SAFE_AFTER = 60000; // ms of playing after which a visit counts as good
const BEAT = 5000; // ms between two signs of life
const DEAD_AFTER = 20000; // ms without one: another tab's visit is over
const FORGOTTEN_AFTER = 86400000;

/**
 * Notes in `local` (localStorage) that a visit is under way until it has played well for a minute, is put aside or ends as
 * it should. A phone that runs out of memory kills the page without a word: then the note is still there at the next
 * start. `session` (sessionStorage) tells this tab from others that are open. Both may be missing or throw.
 */
class VisitGuard {
  constructor({ local, session, now = Date.now, id = Math.random().toString(36).slice(2) }) {
    this.local = local;
    this.now = now;
    this.id = id;
    try {
      this.id = session?.getItem(TAB) || id;
      session?.setItem(TAB, this.id);
    } catch { /* no storage: this visit is nobody's successor */ }
    this.phase = null; // 'loading', 'playing' or null: nothing to note any more
    this.played = 0;
    this.beatAt = 0;
    this.about = null; // () => { what is worth knowing of this visit, should it be the last sign of it }
    this.last = null; // the note of the visit before, if that broke down
  }

  read() {
    try { return JSON.parse(this.local?.getItem(VISIT)) || null; } catch { return null; }
  }

  write(note) {
    try {
      if (note) this.local?.setItem(VISIT, JSON.stringify(note));
      else this.local?.removeItem(VISIT);
    } catch { /* storage may be disabled or full */ }
  }

  note() {
    this.beatAt = this.now();
    this.write({ ...this.about?.(), tab: this.id, phase: this.phase, at: this.beatAt });
  }

  /** Starts the note of this visit. Returns where the last one broke down: 'loading', 'playing' or null. */
  begin() {
    const last = this.read(), age = last ? this.now() - last.at : 0;
    const broke = last && age < FORGOTTEN_AFTER && (last.tab === this.id || age > DEAD_AFTER) ? last.phase : null;
    this.last = broke ? last : null;
    this.phase = 'loading';
    this.note();
    return broke;
  }

  /** The game puts the city together once more, for another area: as dangerous a moment as the start. */
  building() {
    this.phase = 'loading';
    this.note();
  }

  /** The first picture is there. */
  playing() {
    if (!this.phase) return;
    this.phase = 'playing';
    this.note();
  }

  /** `ms` more were played. Returns true once, when the visit has become a good one. */
  tick(ms) {
    if (this.phase !== 'playing') return false;
    this.played += ms;
    if (this.played >= SAFE_AFTER) {
      this.end();
      return true;
    }
    if (this.now() - this.beatAt > BEAT) this.note();
    return false;
  }

  /** The page went into the background, where phones end pages for reasons that are not its fault; or came back. */
  aside(hidden) {
    if (!this.phase) return;
    if (hidden) this.write(null);
    else this.note();
  }

  /** The visit is over, or good. */
  end() {
    if (this.phase) this.write(null);
    this.phase = null;
  }
}

/** Where WebGPU is to be had, for the device in `env` ({ userAgent, touchPoints, hasAPI }): { title, lines, copy }. */
function browserAdvice({ userAgent = '', touchPoints = 0, hasAPI = false } = {}) {
  const apple = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  const android = /Android/.test(userAgent);
  const lines = [];
  if (apple) {
    lines.push('On an iPhone or iPad it needs iOS 26 or newer: look in Settings, General, Software Update. Then open this page in Safari.');
  } else if (android) {
    lines.push(hasAPI
      ? 'This browser found no graphics chip it can use for it. Update Chrome in the Play Store and try again there; it needs Android 12 or newer, and some phones\' chips are not supported yet.'
      : 'On Android it needs Android 12 or newer and an up-to-date Chrome. Firefox cannot do it yet.');
  } else {
    lines.push(hasAPI
      ? 'This browser found no graphics chip it can use for it. Try an up-to-date Chrome or Edge, with hardware acceleration turned on in its settings.'
      : 'Open this page in an up-to-date Chrome, Edge or Safari (on a Mac: macOS 26 or newer for Safari).');
  }
  if (apple || android) {
    lines.push(`Did you open the link inside another app, such as Instagram or WhatsApp? Copy it and paste it into ${apple ? 'Safari' : 'Chrome'} itself.`);
  }
  return { title: 'This browser cannot show Roam Bahrain', lead: 'The city is drawn with WebGPU, which is missing here.', lines, copy: apple || android };
}

const element = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};

/** Adds `text` to what went wrong in this tab before, and returns all of it (the last four), a line each. */
function troubles(session, text) {
  let list = [];
  try { list = JSON.parse(session?.getItem(TROUBLES)) || []; } catch { /* unreadable */ }
  list = [...list, text].slice(-4);
  try { session?.setItem(TROUBLES, JSON.stringify(list)); } catch { /* storage may be disabled or full */ }
  return list.map((line, i) => (list.length > 1 ? `${i + 1}. ${line}` : line)).join('\n');
}

/**
 * Fills the screen with a message: { title, lead?, lines?, report?, actions: [[label, onClick]] }. Only one shows, the
 * first. `report`: the technical side in small print, with a button to copy it.
 */
function showStop({ title, lead, lines = [], report = '', actions = [] }) {
  if (document.getElementById('stop-message')) return;
  const buttons = actions.map(([label, run], i) => {
    const button = element('button', { type: 'button', className: i ? 'stop-action' : 'stop-action stop-first', textContent: label });
    button.addEventListener('click', () => run(button));
    return button;
  });
  if (report) {
    const copy = element('button', { type: 'button', className: 'stop-action', textContent: 'Copy details' });
    copy.addEventListener('click', () => copyText(copy, `${report}\n${navigator.userAgent}`, 'Details'));
    buttons.push(copy);
  }
  const box = element('div', { className: 'stop-box' }, element('h2', { id: 'stop-title', textContent: title }),
    ...[lead, ...lines].filter(Boolean).map((text) => element('p', { textContent: text })),
    ...(report ? [element('pre', { className: 'stop-report', textContent: report })] : []), element('div', { className: 'stop-actions' }, ...buttons));
  const message = element('div', { id: 'stop-message' }, box);
  message.setAttribute('role', 'alertdialog');
  message.setAttribute('aria-labelledby', 'stop-title');
  document.body.append(message);
  buttons[0]?.focus({ preventScroll: true });
}

/** One line at the top of the screen that goes away by itself. */
function showNote(text, seconds = 8) {
  document.getElementById('start-note')?.remove();
  const note = element('div', { id: 'start-note', textContent: text });
  note.setAttribute('role', 'status');
  document.body.append(note);
  setTimeout(() => note.classList.add('leaving'), seconds * 1000);
  setTimeout(() => note.remove(), seconds * 1000 + 600);
}

const copyLink = (button) => copyText(button, location.href, 'Address of this page');

async function copyText(button, text, name) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    // Browsers inside apps often forbid the clipboard: show the text, selected, to copy it by hand
    const field = element('input', { className: 'stop-link', value: text, readOnly: true });
    field.setAttribute('aria-label', name);
    button.replaceWith(field);
    field.focus();
    field.select();
  }
}

function showNoWebGPU() {
  const { copy, ...advice } = browserAdvice({
    userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints, hasAPI: Boolean(navigator.gpu)
  });
  showStop({ ...advice, actions: copy ? [['Copy link', copyLink]] : [] });
}

export { VisitGuard, browserAdvice, showStop, showNote, showNoWebGPU, troubles };
