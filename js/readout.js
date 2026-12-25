// ?debug: numbers on the screen that tell how the city runs on this device, for whoever is asked "how fast is it there?".
// Tapping them copies them. Loaded only then (main.js).

const middle = (list, share = 0.5) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] : NaN);
const ms = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');

function createReadout({ quality, renderer, renderPath, brokeDown, adapter, scene, thrift, initTimings }) {
  const box = document.createElement('pre');
  box.id = 'debug-readout';
  document.body.append(box);
  let text = '', intervals = [], scripts = [], works = [], lastTick = null, lastDrawn = null, shownAt = 0, draws = 0, triangles = 0;
  box.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`${text}\n${navigator.userAgent}`);
      box.classList.add('copied');
      setTimeout(() => box.classList.remove('copied'), 700);
    } catch { getSelection()?.selectAllChildren(box); } // to be copied by hand
  });
  const startedAt = performance.now();
  // The parts of the start that took longest, and all of it
  const longest = () => {
    const parts = initTimings.map((part) => part.split(' ')).map(([name, time]) => [name, parseInt(time, 10) / 1000]);
    return `${parts.reduce((sum, [, s]) => sum + s, 0).toFixed(1)} s, ${parts.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, s]) => `${name} ${s.toFixed(1)}`).join(', ')}`;
  };
  window.slop = { quality, renderer, renderPath, scene }; // for the console

  function show(now) {
    const { state, stats, stride, period, limited, upWait } = quality.governor, { device } = quality, canvas = renderer.domElement;
    const target = renderPath.scenePass.renderTarget, heap = performance.memory?.usedJSHeapSize, chip = adapter.info ?? {};
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    text = [
      `${ms(1000 / mean)} fps, frames of ${ms(middle(intervals))} ms, the slowest tenth ${ms(middle(intervals, 0.9))}`,
      `script ${ms(middle(scripts))} ms, GPU ${ms(middle(works))} ms${renderer.backend.hasTimestamp ? '' : ' (until done)'}`,
      `level ${quality.level.id} (${quality.choice}), ${state.resolution.toFixed(2)} px per CSS px`
        + `, ${stride > 1 ? `one in ${stride} of ` : ''}${ms(1000 / (limited || period))} Hz${state.half ? ', half' : ''}`,
      `scene ${target.width} x ${target.height}, canvas ${canvas.width} x ${canvas.height}, page ${innerWidth} x ${innerHeight} at ${devicePixelRatio}`,
      `${draws} draws, ${(triangles / 1e3).toFixed(0)}k triangles, occlusion ${renderPath.occlusion ? 'on' : 'off'}`,
      `GPU memory about ${(renderer.info.memory.total / 1e6).toFixed(0)} MB${heap ? `, script ${(heap / 1e6).toFixed(0)} MB` : ''}`,
      `${device.kind}${device.weak ? ' (weak)' : ''}, ${chip.vendor || '?'} ${chip.architecture || ''}, ${navigator.hardwareConcurrency || '?'} cores`
        + `${navigator.deviceMemory ? `, ${navigator.deviceMemory} GB` : ''}`,
      `after ${Math.round((now - startedAt) / 1000)} s: ${stats.verdict}${quality.why ? ` (${quality.why})` : ''}, waits ${Math.round(upWait / 1000)} s`
        + `${brokeDown ? `; last visit broke off while ${brokeDown}` : ''}`,
      `start (thrift ${thrift.level}): ${longest()}`
    ].join('\n');
    box.textContent = text;
    intervals = [];
    scripts = [];
    works = [];
    shownAt = now;
  }

  return {
    /** Every animation frame, drawn or left out. */
    tick(now) {
      lastTick = now;
      if (now - shownAt > 1000 && intervals.length > 3) show(now);
    },
    /** After a frame was drawn, with the ms of script it took. */
    drawn(script) {
      if (lastDrawn !== null && lastTick - lastDrawn < 1000) intervals.push(lastTick - lastDrawn);
      lastDrawn = lastTick;
      scripts.push(script);
      ({ drawCalls: draws, triangles } = renderer.info.render);
    },
    gpu(time) { if (time > 0) works.push(time); }
  };
}

export { createReadout };
