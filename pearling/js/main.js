import { createStage } from './stage.js';
import { Journey } from './journey.js';
import { pressed } from './input.js';
import { FETCHED, breathe, cover, stop } from './loading.js';

// Opens the stage, builds the first chapter behind the cover and lets the visitor begin

let journey = null;

async function begin() {
  const query = new URLSearchParams(location.search), $ = (id) => document.getElementById(id);
  cover.to(FETCHED + 0.04, 0.5, 'Waiting for the light');
  await breathe();
  const stage = await createStage($('view'), { hour: 'dawn' });
  journey = new Journey(stage);
  stage.renderer.backend.device?.lost.then((info) => { if (info.reason !== 'destroyed') stop('lost', journey.at?.id); });
  journey.wrong = failed;
  journey.hour = query.get('hour'); // (?hour=noon: another time of day than the chapter's)
  window.stage = { ...stage, journey, tale: journey.tale, free: journey.free };
  stage.run((dt, elapsed) => journey.update(dt, elapsed));
  // ?chapter=sail goes there at once
  const wanted = query.get('chapter');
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
