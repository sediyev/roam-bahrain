// Phones: what is done when the graphics stop, or when the browser closes the page without a word because it needs too much. Both happened to an
// iPhone in Roam Bahrain. The page starts again by itself in the chapter where it was, and is content with less from then on:
// 1: without the shadow map (engine/near-shadow.js), 2: besides, without smoothed edges and with fewer points.
//
// The browser says nothing when it closes a page. So the page writes down every few seconds that it is alive, and takes that back when it is
// left or put aside. Whoever finds such a note at the start knows that the page before did not end by itself.

const SPARED = 'pearling:spared', ALIVE = 'pearling:alive';
const MOST = 2, FRESH = 15 * 60, SHORT = 25; // the last step; s for which a note counts; s after which it was not the start that failed

const read = (name) => { try { return JSON.parse(localStorage.getItem(name)); } catch { return null; } };
const write = (name, what) => { try { if (what === null) localStorage.removeItem(name); else localStorage.setItem(name, JSON.stringify(what)); } catch { /* (nothing may be kept) */ } };

let level = Math.min(MOST, Number(read(SPARED)) || 0);
const less = (to = level + 1) => { level = Math.min(MOST, to); write(SPARED, level); };

const note = read(ALIVE), died = note && (Date.now() - note.at) / 1000 < FRESH ? note : null;
write(ALIVE, null);
if (died) less();

/** 0: everything this kind of device gets; 1, 2: see above */
const spared = () => level;
/** The chapter in which the page before was closed, or null */
const stoppedIn = died?.chapter ?? null;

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
  write(ALIVE, null);
  const at = new URL(location.href);
  if (chapter) at.searchParams.set('chapter', chapter);
  if (at.href === location.href) location.reload(); else location.replace(at);
  return true;
}

/** The graphics stopped. Starts again in this chapter by itself; false: that was tried, and there is nothing left to do without */
function startAgain(chapter) {
  // (a page put aside may lose its graphics to another app: that is not its fault)
  if (level === MOST && performance.now() < SHORT * 1000) return false;
  if (!document.hidden) less();
  const go = () => {
    if (document.hidden) return;
    const to = new URL(location.href);
    if (chapter) to.searchParams.set('chapter', chapter);
    if (to.href === location.href) location.reload(); else location.replace(to);
  };
  document.addEventListener('visibilitychange', go);
  go();
  return true;
}

export { doWithout, keepNote, spared, startAgain, stoppedIn };
