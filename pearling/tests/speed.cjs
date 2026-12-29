// What a phone has to carry, chapter by chapter: draw calls and triangles over the whole way, graphics memory, and the pipelines that
// are built only in the middle of a chapter (each of them makes the picture stop for a moment).
//
//     node pearling/tests/speed.cjs [first chapter] [last chapter] [--every 1.5]
const { open } = require('./browser.cjs');
const { play } = require('./player.cjs');

const CALLS = 130, TRIANGLES = 520000, LATE = 3, SHADOW = 25; // at most, in the version for phones; the shadow map's triangles are counted apart

async function main() {
  const args = process.argv.slice(2), at = args.indexOf('--every'), every = at < 0 ? 1.5 : Number(args.splice(at, 2)[1]), [first = 'souq', last = first] = args;
  const { page, say, fault, close } = await open(`index.html?chapter=${first}&light`, { width: 196, height: 380 });
  const found = await page.evaluate(async ([play, last, every]) => {
    const { journey, renderer, path, sky } = window.stage, out = [], device = renderer.backend.device;
    renderer.setAnimationLoop(null);
    renderer.info.autoReset = false;
    let made = [], drawn = null;
    const show = renderer.renderObject;
    renderer.renderObject = function (object, ...rest) { drawn = object; return show.call(this, object, ...rest); };
    for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) {
      const make = device[name].bind(device);
      device[name] = (d) => { made.push(`${d.label || '?'} for ${drawn?.name || drawn?.type} in ${drawn?.parent?.name || drawn?.parent?.type}`); return make(d); };
    }
    let now = null, since = 0;
    const behind = () => { renderer._nodes.nodeFrame.update(); sky.update(); path.render(1 / 60); };
    const draw = async () => {
      // (without the animation loop nobody else begins a new frame: the scene would not be drawn again, and the counts would only grow)
      // (at a new place everything is drawn once into the shadow map, behind a page, so that nothing has to be built later: that is no burden on the way)
      let left;
      do { left = sky.near?.fresh ?? 0; renderer.info.reset(); behind(); } while (left > 0 && sky.near.fresh < left);
      await new Promise((r) => setTimeout(r));
      // (nor is what is drawn once while the picture is dark, as Paris and the beach of the last chapter)
      if (document.getElementById('dim').style.opacity === '1') { made = []; return; }
      const shade = sky.near?.drawn ?? { calls: 0, triangles: 0 }, { drawCalls } = renderer.info.render, triangles = renderer.info.render.triangles - shade.triangles;
      now.calls = Math.max(now.calls, drawCalls);
      now.shadow = [Math.max(now.shadow[0], shade.calls), Math.max(now.shadow[1], shade.triangles)];
      if (triangles > now.triangles) Object.assign(now, { triangles, where: `${now.time.toFixed(0)} s` });
      now.pictures++;
      if (made.length && now.pictures > 1) now.late.push(`${now.time.toFixed(0)} s: ${[...new Set(made)].join(', ')}`);
      made = [];
    };
    // The first pictures of a chapter are drawn while it still stands behind its page, as in the game
    const go = journey.update.bind(journey);
    let begun = null, first = 0;
    journey.update = (dt, time) => {
      go(dt, time);
      if (!journey.going || !journey.at) return;
      if (begun !== journey.at) { begun = journey.at; first = 0; }
      if (first++ < 5) behind();
    };
    await new Function(`return ${play}`)()(window.stage, {
      last,
      enter: (id) => { now = { id, calls: 0, triangles: 0, shadow: [0, 0], where: '', pictures: 0, late: [], time: 0 }; since = 99; made = []; },
      step: async (id, time) => { now.time = time; since += 0.05; if (since >= every) { since = 0; await draw(); } },
      leave: () => { out.push({ ...now, memory: Object.fromEntries(Object.entries(renderer.info.memory).filter(([, v]) => typeof v === 'number')) }); },
      wrong: (text) => console.error(text)
    });
    return out;
  }, [play, last, every]).catch((error) => fault(error.message));
  for (const c of found || []) {
    say(`${c.id}: up to ${c.calls} draw calls, ${c.triangles} triangles (at ${c.where}) and ${c.shadow[1]} for shadows in ${c.shadow[0]} of the calls; ${c.pictures} pictures; memory ${JSON.stringify(c.memory)}`);
    if (c.late.length) say(`   built late: ${c.late.join(' | ')}`);
    if (c.calls > CALLS || c.triangles > TRIANGLES || c.shadow[0] > SHADOW) fault(`${c.id} is too heavy for a phone`);
    if (c.late.length > LATE) fault(`${c.id} builds ${c.late.length} times in the middle of the way`);
  }
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
