import { createStage, PHONE } from './stage.js';
import { doing, report } from './check.js';
import { Journey } from './journey.js';
import { pressed } from './input.js';
import { FETCHED, breathe, cover, stop } from './loading.js';
import { again, keepNote, startAgain, stoppedIn } from './revive.js';

// Opens the stage, builds the first chapter behind the cover and lets the visitor begin

let journey = null;

async function begin() {
  const query = new URLSearchParams(location.search), $ = (id) => document.getElementById(id);
  cover.to(FETCHED + 0.04, 0.5, PHONE && again() ? 'Starting again, with less to draw' : 'Waiting for the light');
  await breathe();
  // ?chapter=sail goes there at once, and so does a phone whose browser closed the page there
  const wanted = query.get('chapter') || (PHONE && stoppedIn) || (query.has('report') && 'souq'); // (?report: what js/check.js found out)
  const where = () => (wanted || document.body.classList.contains('begun') ? journey?.wanted || wanted : null), forget = PHONE ? keepNote(where) : () => {};
  const stage = await createStage($('view'), { hour: 'dawn' });
  journey = new Journey(stage);
  // The graphics stopped. The reason that the browser gives does not matter: 'destroyed' is also what it may say when they broke down. Only a page
  // that is being left loses them rightly
  let over = false, leaving = false;
  const gone = (why) => {
    if (over) return;
    if (leaving) { addEventListener('pageshow', () => gone(why), { once: true }); return; }
    over = stage.pulse.over = true;
    forget();
    if (PHONE && startAgain(where(), why, doing())) return;
    let what = [why];
    try { what = report(stage); } catch { /* (it cannot even say that) */ }
    stop('lost', where(), what.join('\n'));
  };
  addEventListener('pagehide', () => { leaving = true; });
  addEventListener('pageshow', () => { leaving = false; });
  stage.renderer.backend.device?.lost.then(({ reason, message }) => gone(`lost, ${reason} ${message || ''}`));
  stage.ended = gone;
  journey.wrong = failed;
  journey.report = query.has('report');
  journey.hour = query.get('hour'); // (?hour=noon: another time of day than the chapter's)
  window.stage = { ...stage, journey, tale: journey.tale, free: journey.free };
  stage.run((dt, elapsed) => journey.update(dt, elapsed));
  journey.behindCover = !wanted;
  await journey.go(wanted || 'souq', { quiet: true });
  if (document.body.matches('.failed')) return; // (the graphics stopped on the way)
  if (!wanted) {
    journey.held = true;
    cover.words.textContent = 'The middle of May, the day the pearling fleet sails';
    $('begin').hidden = false;
    $('begin').focus({ preventScroll: true });
  } else document.body.classList.add('begun');
  document.body.classList.add('ready');
  pressed($('begin'), () => {
    document.body.classList.add('begun');
    journey.open();
  });
}

function failed(error) {
  console.error(error);
  stop(error.message, journey?.wanted);
}

begin().catch(failed);
