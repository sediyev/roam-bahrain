// Plays the season by itself, without drawing: goes where the mark is, does what is offered, reads every page. Fails if a chapter
// does not come to its end, throws, or leaves somebody in a wall or in deep water.
//
//     node pearling/tests/season.cjs [first chapter] [last chapter]
const { open } = require('./browser.cjs');

const LIMIT = 420; // s of the story a chapter may take this player

async function main() {
  const [first = 'souq', last = 'sale'] = process.argv.slice(2);
  const { page, say, fault, close } = await open(`index.html?chapter=${first}&light`, { width: 200, height: 120 });
  page.on('console', (m) => { if (m.type() === 'info') say(m.text()); });
  await page.evaluate(async ([last, LIMIT]) => {
    const { journey, renderer, tale } = window.stage, { input, hud, walker, camera } = tale, wrong = (text) => console.error(text);
    renderer.setAnimationLoop(null);
    const $ = (id) => document.getElementById(id), STEP = 1 / 20, dir = camera.position.clone(), to = camera.position.clone();
    const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms));
    journey.at.begin?.();
    let id = journey.at.id, time = 0, asked = 0, heard = [], pages = 0;
    const hear = hud.say.bind(hud);
    hud.say = (text, s) => { heard.push(text); hear(text, s); };
    for (let n = 0; ; n++) {
      if (n % 40 === 0) await rest();
      if (hud.reading) {
        const b = document.querySelector('#page .choices button');
        if (b && !b.disabled) { pages++; b.click(); await rest(); } else { journey.update(STEP, time); await rest(20); }
        continue;
      }
      if (journey.going && id !== last) { journey.update(STEP, time); await rest(20); continue; }
      if (journey.going || journey.at.id !== id) {
        console.info(`${id}: ${time.toFixed(0)} s of story, ${asked} things done, ${pages} pages, ${heard.length} lines said`);
        if (id === last) break;
        id = journey.at.id;
        time = asked = pages = 0;
        heard = [];
      }
      time += STEP;
      if (time > LIMIT) { wrong(`${id} does not end; goal "${hud.shown.goal}", offered "${hud.shown.act}", last said "${heard.at(-1)}", stands at ${walker.x.toFixed(1)}, ${walker.z.toFixed(1)}`); break; }
      // Do what is offered, now and then
      if (hud.shown.act && n % 14 === 0) { input.acts++; asked++; }
      input.held.clear();
      const target = hud.target && (typeof hud.target.at === 'function' ? hud.target.at() : hud.target.at);
      if (target) {
        camera.getWorldDirection(dir);
        to.copy(target).sub(camera.position);
        const off = Math.atan2(dir.x * to.z - dir.z * to.x, dir.x * to.x + dir.z * to.z); // > 0: to the right
        if (journey.at.pilot) journey.at.pilot(target, input); // (a boat is steered by its bow, not by the view)
        else {
          walker.yaw = Math.atan2(target.x - walker.x, target.z - walker.z) + (Math.floor(time / 4) % 5 === 4 ? Math.sin(time) * 0.9 : 0);
          input.held.add('KeyW');
          if (walker.mount) input.held.add('ShiftLeft');
        }
      } else if (id === 'bank') { input.held.add('KeyW'); input.right += Math.sin(time * 0.7) * 0.03; if (time % 40 > 34) input.held.add('KeyQ'); }
      journey.update(STEP, time);
      if (!Number.isFinite(camera.position.x + camera.position.y + camera.position.z)) { wrong(`${id}: the camera is lost`); break; }
      const h = walker.heightAt(walker.x, walker.z);
      if (['souq', 'crossing', 'sale'].includes(id) && h < -1.3) { wrong(`${id}: too deep at ${walker.x.toFixed(0)}, ${walker.z.toFixed(0)}`); break; }
    }
    console.info(`the book: ${JSON.stringify(tale.record).slice(0, 700)}`);
  }, [last, LIMIT]).catch((error) => fault(error.message));
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
