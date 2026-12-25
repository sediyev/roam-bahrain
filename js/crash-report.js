// Tells whoever looks after the game that it stopped for somebody, which nobody would learn otherwise: a short technical
// note to the function api/report.mjs of the site the game was loaded from. Only when something broke, and with nothing
// about the player: no name, no location (`area` is the part of the game's map), no number to know them again by, no
// cookies. Who tells their browser that they don't want to be tracked (Global Privacy Control, Do Not Track) sends none.

const ADDRESS = '/api/report';
const MOST = 3; // notes from one page
const TEXTS = { cause: 300, where: 200, stage: 80, device: 20, gpu: 60, quality: 20, area: 30 }; // letters at most
const NUMBERS = ['seconds', 'level', 'memory'];

/** What happened: the message was shown, a phone starts again by itself, the last visit ended without a word, nothing came up */
const KINDS = ['stopped', 'restarted', 'vanished', 'unloaded'];

/** The places in the code an error came through, the innermost first: 'three.webgpu.js:44943:50 < main.js:896:24' */
const placesIn = (error) => [...String(error?.stack ?? '').matchAll(/([\w.-]+\.m?js)(?:\?[^:\s]*)?:(\d+):(\d+)/g)].slice(0, 5).map(([, ...at]) => at.join(':')).join(' < ');

/** The note for `what` ({ kind, cause, error, stage, device, gpu, quality, area, seconds, level, memory }), and nothing else that may be in it */
function noteOf(what) {
  const note = { kind: KINDS.includes(what.kind) ? what.kind : KINDS[0] };
  for (const [key, most] of Object.entries(TEXTS)) {
    // (an address in a message goes without what comes after its question mark)
    const text = String((key === 'where' ? placesIn(what.error) : what[key]) ?? '').replace(/(https?:\/\/[^\s?#]*)[?#]\S*/g, '$1').trim().slice(0, most);
    if (text) note[key] = text;
  }
  for (const key of NUMBERS) if (Number.isFinite(what[key])) note[key] = Math.round(what[key]);
  return note;
}

/** Whether this page may and can send: not from a developer's computer or GitHub Pages, where no function answers */
const answered = ({ protocol, hostname }) => /^https?:$/.test(protocol) && !/^(localhost|127\..*|\[::1\]|)$|\.github\.io$/.test(hostname);
const refused = ({ globalPrivacyControl, doNotTrack }) => globalPrivacyControl === true || doNotTrack === '1';

let sent = 0;

/** Sends the note, also from a page that is about to go. Returns whether it is on its way; never throws. */
function sendReport(what, { page = location, browser = navigator } = {}) {
  try {
    if (sent >= MOST || !answered(page) || refused(browser)) return false;
    const note = new Blob([JSON.stringify(noteOf(what))], { type: 'application/json' });
    if (!browser.sendBeacon?.(ADDRESS, note)) return false;
    sent++;
    return true;
  } catch {
    return false; // the game has enough trouble already
  }
}

export { sendReport, noteOf, placesIn, answered, refused, KINDS, TEXTS, NUMBERS };
