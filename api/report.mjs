// The other end of js/crash-report.js, a Vercel Function: writes the note of a game that stopped into the project's runtime
// errors, where Vercel counts the ones that say the same. It stores nothing itself and answers nothing but a status.
// Anybody can send anything here, so all that gets into the log is what is known, short and on one line.

const KINDS = ['stopped', 'restarted', 'vanished', 'unloaded'];
const TEXTS = { cause: 300, where: 200, start: 300, stage: 80, device: 20, gpu: 60, quality: 20, area: 30 };
const NUMBERS = ['seconds', 'level', 'memory'];
const LONGEST = 2000; // letters of a note
const A_MINUTE = 30; // notes that one instance of this function writes down
const GAME = 'sediyev.github.io'; // where the game lives, besides this function's own site

const plain = (text, most) => String(text).replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, most);

/** The note in `text` with only what belongs into one, or null */
export function readNote(text) {
  let sent;
  try { sent = JSON.parse(text); } catch { return null; }
  if (!sent || typeof sent !== 'object' || !KINDS.includes(sent.kind)) return null;
  const note = { kind: sent.kind };
  for (const [key, most] of Object.entries(TEXTS)) if (typeof sent[key] === 'string' && plain(sent[key], most)) note[key] = plain(sent[key], most);
  for (const key of NUMBERS) if (Number.isFinite(sent[key])) note[key] = Math.round(Math.min(1e6, Math.max(0, sent[key])));
  return note;
}

/** 'Chrome 158 on macOS' from what a browser calls itself */
export function browserOf(agent = '') {
  const system = /iPhone|iPad|iPod/.test(agent) ? `iOS ${/OS (\d+)_/.exec(agent)?.[1] ?? ''}` : /Android/.test(agent) ? `Android ${/Android (\d+)/.exec(agent)?.[1] ?? ''}`
    : /Mac OS X/.test(agent) ? 'macOS' : /Windows/.test(agent) ? 'Windows' : /CrOS/.test(agent) ? 'ChromeOS' : /Linux/.test(agent) ? 'Linux' : 'an unknown system';
  for (const [name, sign] of [['Edge', /Edg\w*\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+)[\d.]* .*Safari/]]) {
    const version = sign.exec(agent)?.[1];
    if (version) return `${name} ${version} on ${system.trim()}`;
  }
  return `an unknown browser on ${system.trim()}`;
}

/** The line the same trouble always gets, so that it is counted as one: without numbers that differ from time to time */
export function headline({ kind, cause = 'no cause', stage = '', device = 'device', gpu = 'unknown graphics' }, browser) {
  return `${kind}: ${cause}${stage ? `; at "${stage.split('...')[0]}"` : ''} (${device}, ${gpu}, ${browser})`;
}

let minute = 0, written = 0;

export async function POST(request) {
  const { headers } = request, host = headers.get('x-forwarded-host') ?? headers.get('host');
  let from = null;
  try { from = new URL(headers.get('origin')).host; } catch { /* none */ }
  if (!host || (from !== host && from !== GAME)) return new Response(null, { status: 403 }); // only from the game's own page
  if (Number(headers.get('content-length')) > LONGEST) return new Response(null, { status: 413 });
  const text = await request.text(), note = text.length <= LONGEST ? readNote(text) : null;
  if (!note) return new Response(null, { status: 400 });

  const now = Math.floor(Date.now() / 60000);
  if (now !== minute) [minute, written] = [now, 0];
  if (++written > A_MINUTE) return new Response(null, { status: 429 });

  const error = new Error(headline(note, browserOf(headers.get('user-agent') ?? '')));
  error.name = 'GameStopped';
  // (this file's own lines say nothing)
  error.stack = [`${error.name}: ${error.message}`, ...(note.where?.split(' < ') ?? []).map((place) => `    at ${place}`)].join('\n');
  console.error(error);
  console.info(`[report] ${JSON.stringify(note)}`);
  return new Response(null, { status: 204 });
}
