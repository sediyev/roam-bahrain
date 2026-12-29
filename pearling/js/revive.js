// Phones: what is done when the graphics stop, or when the browser closes the page without a word because it needs too much. Both happened to an
// iPhone in Roam Bahrain. The page starts again by itself in the chapter where it was, and is content with less from then on:
// 1: without the shadow map (engine/near-shadow.js), 2: besides, without smoothed edges and with fewer points.
//
// What runs on Apple's phones begins at 2, as an iPhone lost its graphics with all of it: Safari ends the program that draws where a piece of work takes
// it 3 s, and does not always tell the page. Whoever wants more asks for it in the menu (finer), and gets it for as long as that goes well.
//
// The browser says nothing when it closes a page. So the page writes down every few seconds that it is alive, and takes that back when it is
// left or put aside. Whoever finds such a note at the start knows that the page before did not end by itself.

const SPARED = 'pearling:spared', ALIVE = 'pearling:alive', FINER = 'pearling:finer', STOPS = 'pearling:stops';
const MOST = 2, FRESH = 15 * 60; // the last step; s for which a note counts
const APPLE = (matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('light')) && /^Apple/.test(navigator.vendor);

const read = (name) => { try { return JSON.parse(localStorage.getItem(name)); } catch { return null; } };
const write = (name, what) => { try { if (what === null) localStorage.removeItem(name); else localStorage.setItem(name, JSON.stringify(what)); } catch { /* (nothing may be kept) */ } };

let level = APPLE && !read(FINER) ? MOST : Math.min(MOST, Number(read(SPARED)) || 0);
const less = (to = APPLE ? MOST : level + 1) => { level = Math.min(MOST, to); write(SPARED, level); if (APPLE) write(FINER, null); };

const note = read(ALIVE), died = note && (Date.now() - note.at) / 1000 < FRESH ? note : null;
write(ALIVE, null);
if (died) less();

/** 0: everything this kind of device gets; 1, 2: see above */
const spared = () => level;
/** The chapter in which the page before was closed, or null */
const stoppedIn = died?.chapter ?? null;

/** Every time the graphics stopped, the last ones first forgotten: { at, step, chapter, why, doing } */
const stops = () => read(STOPS) || [];
/** Did they stop just now, so that this page is a new beginning? */
const again = () => stops().some(({ at }) => Date.now() - at < 60000);

/** Fewer points too: at the last step, but on an iPhone only after it stopped there (it was seen to bear 1.25 to a point of the screen) */
const poor = () => level === MOST && (!APPLE || stops().some(({ at, step, away }) => step === MOST && !away && Date.now() - at < 86400000));

/** For the menu: is there a choice, and is everything shown now? */
const finer = { get offered() { return APPLE || level > 0; }, get on() { return level === 0; }, set(on, chapter) { write(FINER, on || null); write(SPARED, on ? 0 : MOST); reopen(chapter); } };

function reopen(chapter) {
  write(ALIVE, null);
  const to = new URL(location.href);
  if (chapter) to.searchParams.set('chapter', chapter);
  if (to.href === location.href) location.reload(); else location.replace(to);
}

/** Keeps the note. where() is the chapter one is in, or on the way to */
function keepNote(where) {
  const seen = () => write(ALIVE, document.hidden ? null : { chapter: where() ?? null, at: Date.now() });
  seen();
  const timer = setInterval(seen, 4000);
  document.addEventListener('visibilitychange', seen);
  addEventListener('pagehide', () => write(ALIVE, null));
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', seen); write(ALIVE, null); };
}

/** The picture is too dark (check.js): step `to` from now on. again: at once, in this chapter. false: that was so already, or nothing may be kept, and it would start again for ever */
function doWithout(to, chapter, again) {
  if (to <= level) return false;
  less(to);
  if (!again) return true;
  if (Number(read(SPARED)) !== level) return false;
  reopen(chapter);
  return true;
}

// A page put aside may lose its graphics to another app, and finds out when one comes back to it: that is not its fault
let shown = -Infinity;
document.addEventListener('visibilitychange', () => { if (!document.hidden) shown = performance.now(); });

/** The graphics stopped. Starts again in this chapter by itself; false: that was tried, and there is nothing left to do without */
function startAgain(chapter, why = '', doing = '') {
  const away = document.hidden || performance.now() - shown < 15000, before = stops(), tried = before.some((s) => s.step === MOST && !s.away && (Date.now() - s.at) / 1000 < FRESH);
  write(STOPS, [...before, { at: Date.now(), step: level, chapter, away, why: String(why).slice(0, 300), doing: String(doing).slice(0, 300) }].slice(-5));
  if ((level === MOST && tried && !away) || !stops().length) return false; // (where nothing may be kept, it would start again for ever)
  if (!away) less();
  const go = () => { if (!document.hidden) reopen(chapter); };
  document.addEventListener('visibilitychange', go);
  go();
  return true;
}

export { again, doWithout, finer, keepNote, poor, spared, startAgain, stoppedIn, stops };
