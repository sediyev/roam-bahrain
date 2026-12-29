// A visitor who plays the season by himself: goes where the mark is, does what is offered, reads every page. Runs in the page, so its
// text is handed over (see season.cjs and speed.cjs) and it may use nothing from outside. thumbs: he knows nothing of a stick or of keys
// and presses only the large buttons he sees, the one that beats first.
async function play({ journey, renderer }, { last, thumbs = false, limit = 420, enter = () => {}, step = () => {}, leave = () => {}, wrong = () => {} }) {
  const { input, hud, walker, camera } = journey.tale, STEP = 1 / 20, dir = camera.position.clone(), to = camera.position.clone();
  renderer.setAnimationLoop(null);
  journey.stage.measure = null; // (js/check.js would wait for a picture)
  const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms)), hear = hud.say;
  let id = null, time = 0, asked = 0, offered = 0, heard = [], pages = 0;
  hud.say = function (text, s) { heard.push(text); hear.call(this, text, s); };
  journey.at.begin?.();
  for (let n = 0; ; n++) {
    if (n % 40 === 0) await rest();
    if (id && (journey.going || journey.at.id !== id)) {
      await leave(id, { time, asked, pages, heard });
      if (id === last) break;
      id = null;
    }
    if (hud.reading) {
      const b = document.querySelector('#page .choices button');
      if (b && !b.disabled) { pages++; b.click(); await rest(); } else { journey.update(STEP, time); await rest(20); }
      continue;
    }
    if (journey.going) { journey.update(STEP, time); await rest(20); continue; }
    if (!id) {
      id = journey.at.id;
      time = asked = pages = 0;
      heard = [];
      await enter(id);
    }
    time += STEP;
    if (time > limit) { wrong(`${id} does not end; goal "${hud.shown.goal}", offered "${hud.shown.act}", last said "${heard.at(-1)}", stands at ${walker.x.toFixed(1)}, ${walker.z.toFixed(1)}`); break; }
    if (thumbs) {
      const $ = (name) => document.getElementById(name), [act, side] = [$('act'), $('side')];
      const up = !side.hidden && side.classList.contains('urgent') ? side : null, ready = up || (!act.hidden && !/^Stop/.test(act.textContent) ? act : null);
      input.held.clear();
      if ($('left').classList.contains('glow') && !$('left').hidden) input.held.add('KeyA');
      if ($('right').classList.contains('glow') && !$('right').hidden) input.held.add('KeyD');
      offered = ready ? offered + STEP : 0;
      if (offered > 1.2 && n % 14 === 0) { ready.click(); asked++; }
      journey.update(STEP, time);
      await step(id, time);
      continue;
    }
    // Do what is offered, but not before having read it
    offered = hud.shown.act ? offered + STEP : 0;
    if (offered > 1.2 && n % 14 === 0) { input.acts++; asked++; }
    input.held.clear();
    const target = hud.target && (typeof hud.target.at === 'function' ? hud.target.at() : hud.target.at);
    if (target) {
      camera.getWorldDirection(dir);
      to.copy(target).sub(camera.position);
      if (journey.at.pilot) journey.at.pilot(target, input); // (a boat is steered by its bow, not by the view)
      else {
        walker.yaw = Math.atan2(target.x - walker.x, target.z - walker.z) + (Math.floor(time / 4) % 5 === 4 ? Math.sin(time) * 0.9 : 0);
        input.held.add('KeyW');
        if (walker.mount) input.held.add('ShiftLeft');
      }
    } else if (id === 'bank') { if (time % 7 < 3) input.held.add('KeyW'); if (time % 7 < 3) input.right += Math.sin(time * 0.7) * 0.03; if (time % 40 > 34) input.seconds++; }
    journey.update(STEP, time);
    if (!Number.isFinite(camera.position.x + camera.position.y + camera.position.z)) { wrong(`${id}: the camera is lost`); break; }
    if (['souq', 'crossing', 'home', 'sale'].includes(id) && walker.heightAt(walker.x, walker.z) < -1.3) { wrong(`${id}: too deep at ${walker.x.toFixed(0)}, ${walker.z.toFixed(0)}`); break; }
    await step(id, time);
  }
}

module.exports = { play: `(${play.toString()})` };
