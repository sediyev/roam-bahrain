import { CATALOGUE, render } from './synth-catalogue.js';

// Works the sounds out beside the picture, one after the other as sound.js asks for them
onmessage = ({ data: { name, i } }) => {
  const work = render(name, i);
  let step = work.next();
  while (!step.done) step = work.next();
  postMessage({ name, i, rate: CATALOGUE[name].rate || 24000, data: step.value }, [step.value.buffer]);
};
