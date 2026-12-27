import { createStage } from './stage.js';
import { createGround } from './ground.js';
import { createSea } from './sea.js';
import { heightAt } from './land.js';
import { createLane, createTown } from './lane.js';
import { createSouq } from './souq.js';
import { Obstacles, Walker } from './walk.js';

// The walk: builds the lane and the shore, then draws them

const START = { x: 41.5, z: -10.2, facing: -1.33 }; // in the souq, looking down to the sea

async function begin() {
  const says = document.getElementById('says');
  const stage = await createStage(document.getElementById('view'), { hour: new URLSearchParams(location.search).get('hour') || 'dawn' });
  const { scene, camera, sky } = stage, parts = [], colliders = [];
  const add = (part) => {
    if (part.group) scene.add(part.group);
    if (part.colliders) colliders.push(...part.colliders);
    if (part.update) parts.push(part);
  };
  stage.renderer.backend.device?.lost.then((info) => { if (info.reason !== 'destroyed') stop('The graphics of this device stopped. Please load the page again.'); });
  says.textContent = 'Laying the ground';
  scene.add(createGround());
  const sea = createSea(sky.envRenderTarget.texture);
  scene.add(sea.mesh);
  for (const [text, make] of await sections()) {
    says.textContent = text;
    await new Promise((resolve) => setTimeout(resolve));
    add(await make());
  }
  sky.houseShade?.build(colliders, sky.sunLight.position);
  const walker = new Walker(stage.renderer.domElement, camera, new Obstacles(colliders), heightAt, START);
  const free = { on: false }; // (the screenshots of tests/look.cjs place the camera themselves)
  window.stage = { ...stage, walker, sea, free, parts };
  stage.run((dt, elapsed) => {
    if (!free.on) walker.update(dt);
    for (const part of parts) part.update(dt, elapsed, camera, walker);
  });
  document.body.classList.add('ready');
}

/** Says over everything why it does not go on */
function stop(text) {
  document.body.classList.remove('ready');
  document.body.classList.add('failed');
  document.getElementById('says').textContent = text;
}

async function sections() {
  let built;
  return [
    ['Building the lane', () => (built = createLane())],
    ['Building the town', () => createTown(built.outlines)],
    ['Filling the souq and the shore', () => createSouq(built.shops)]
  ];
}

begin().catch((error) => {
  console.error(error);
  stop(error.message === 'no-webgpu' ? 'This walk needs a browser with WebGPU: a recent Chrome or Edge, or Safari on iOS 26. Inside another app, open it in the browser itself.'
    : 'Something went wrong while loading. Please try again.');
});
