import { createStage, PHONE } from './stage.js';
import { Journey } from './journey.js';
import { pressed } from './input.js';
import { FETCHED, breathe, cover, stop } from './loading.js';
import { keepNote, startAgain, stoppedIn } from './revive.js';

// Opens the stage, builds the first chapter behind the cover and lets the visitor begin

let journey = null;

async function begin() {
  const query = new URLSearchParams(location.search), $ = (id) => document.getElementById(id);
  cover.to(FETCHED + 0.04, 0.5, 'Waiting for the light');
  await breathe();
  // ?chapter=sail goes there at once, and so does a phone whose browser closed the page there
  const wanted = query.get('chapter') || (PHONE && stoppedIn) || (query.has('report') && 'souq'); // (?report: what js/check.js found out)
  const where = () => (wanted || document.body.classList.contains('begun') ? journey?.wanted || wanted : null), forget = PHONE ? keepNote(where) : () => {};
  const stage = await createStage($('view'), { hour: 'dawn' });
  journey = new Journey(stage);
  stage.renderer.backend.device?.lost.then(({ reason }) => {
    if (reason === 'destroyed') return;
    forget();
    if (!PHONE || !startAgain(where())) stop('lost', where());
  });
  journey.wrong = failed;
  journey.report = query.has('report');
  journey.hour = query.get('hour'); // (?hour=noon: another time of day than the chapter's)
  window.stage = { ...stage, journey, tale: journey.tale, free: journey.free };
  stage.run((dt, elapsed) => journey.update(dt, elapsed));
  journey.behindCover = !wanted;
  await journey.go(wanted || 'souq', { quiet: true });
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
