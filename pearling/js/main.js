import { createStage } from './stage.js';
import { Journey } from './journey.js';
import { pressed } from './input.js';

// Opens the stage, builds the first chapter behind the cover and lets the visitor begin

async function begin() {
  const query = new URLSearchParams(location.search), $ = (id) => document.getElementById(id);
  const stage = await createStage($('view'), { hour: 'dawn' }), journey = new Journey(stage);
  stage.renderer.backend.device?.lost.then((info) => { if (info.reason !== 'destroyed') stop('The graphics of this device stopped. Please load the page again.'); });
  journey.wrong = failed;
  journey.hour = query.get('hour'); // (?hour=noon: another time of day than the chapter's)
  window.stage = { ...stage, journey, tale: journey.tale, free: journey.free };
  stage.run((dt, elapsed) => journey.update(dt, elapsed));
  // ?chapter=sail goes there at once
  const wanted = query.get('chapter');
  journey.behindCover = !wanted;
  $('progress').textContent = 'Building the town';
  await journey.go(wanted || 'souq', { quiet: true });
  if (!wanted) {
    journey.held = true;
    $('progress').textContent = 'The middle of May, the day the pearling fleet sails';
    $('begin').hidden = false;
    $('begin').focus({ preventScroll: true });
  } else document.body.classList.add('begun');
  document.body.classList.add('ready');
  pressed($('begin'), () => {
    document.body.classList.add('begun');
    journey.open();
  });
}

/** Says over everything why it does not go on */
function stop(text) {
  document.body.classList.remove('ready', 'begun');
  document.body.classList.add('failed');
  document.getElementById('begin').hidden = true;
  document.getElementById('progress').textContent = text;
}

function failed(error) {
  console.error(error);
  stop(error.message === 'no-webgpu' ? 'This needs a browser with WebGPU: a recent Chrome or Edge, or Safari on iOS 26. Inside another app, open it in the browser itself.'
    : 'Something went wrong while loading. Please try again.');
}

begin().catch(failed);
