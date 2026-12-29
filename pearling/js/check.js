import { DataUtils } from 'three/webgpu';
import { doWithout, spared, stops } from './revive.js';

// Phones: is what stands on the screen as bright as it ought to be? An iPhone showed a dark picture where the same page was bright everywhere it
// had been tried. So before a chapter begins a few points of its first picture are read back, once with a shadow map in which there is nothing and once without.
//   Darker with it although nothing was drawn into it: it goes, for good (revive.js, step 1).
//   Dark without it too: the page starts again with step 2, without smoothed edges.
//   Still dark: a page says so, with what was measured, so that a picture of it tells what is wrong. ?report in the address shows it in any case.

const ROWS = 24; // of the screen are read back
const SHADE = 0.93, DARK = 0.45; // shares: what an empty shadow map leaves of the light at least, and a chapter's picture against BRIGHT
const PATIENCE = 15000; // ms for one picture and its answer
const KEPT = 'pearling:measured';
// How bright the first picture of each chapter is on a phone held upright, 0 .. 1 (tests/bright.cjs)
const BRIGHT = { souq: 0.52, crossing: 0.58, sail: 0.61, bank: 0.49, shells: 0.48, spring: 0.53, women: 0.48, home: 0.48, sale: 0.49, buyer: 0.34 };

const complaints = [], built = []; // (the last programs the graphics chip was asked for: where it stops, one of them may be the reason)
const note = (text) => { if (complaints.length < 6 && !complaints.includes(text)) complaints.push(text); };

/** Keeps what the graphics complain about */
function listen(device) {
  device?.addEventListener?.('uncapturederror', ({ error }) => note(error.message));
  if (device) {
    const make = device.createRenderPipeline;
    device.createRenderPipeline = (what) => { const from = performance.now(), made = make.call(device, what); built.push([what.label || '?', from, Math.round(performance.now() - from)]); return made; };
  }
  const { error } = console;
  console.error = (...words) => { note(words.map((w) => w?.message ?? String(w)).join(' ')); error.apply(console, words); };
}

/** The brightness of the picture that was just drawn, 0 .. 1. To be asked in the same breath as it is drawn */
async function readScreen(renderer) {
  const { device, context } = renderer.backend, screen = context.getCurrentTexture(), { width, height } = screen, buffer = device.createBuffer({ size: width * 4 * ROWS, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  for (let i = 0; i < ROWS; i++) encoder.copyTextureToBuffer({ texture: screen, origin: [0, Math.floor((i + 0.5) / ROWS * height)] }, { buffer, offset: i * width * 4 }, [width, 1]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const points = new Uint8Array(buffer.getMappedRange());
  const many = points.length / 4;
  let sum = 0, there = 0;
  for (let i = 0; i < points.length; i += 4) { sum += (points[i] + points[i + 2]) * 0.2 + points[i + 1] * 0.6; there += points[i + 3]; }
  buffer.destroy();
  if (!there) throw new Error('nothing on the screen');
  return sum / many / 255;
}

/** What was going on, for whoever looks for the reason */
function doing() {
  const now = performance.now();
  return `${Math.round(now / 1000)} s after the start, ${built.length} programs, the last: ${built.slice(-3).map(([name, at, ms]) => `${name} (${((now - at) / 1000).toFixed(1)} s ago, ${ms} ms)`).join(', ')}`;
}

/**
 * Phones: does a picture still reach the screen? Where the program that draws has ended, Safari may leave the page waiting for the word of it,
 * and everything goes on but the picture: buttons on an empty page. So every other second a few points are read back from the canvas. A
 * picture is never see-through; where nothing was drawn, the canvas is. ended(why) is called once.
 */
class Pulse {
  constructor(renderer, ended) { Object.assign(this, { renderer, ended, over: false, empty: 0, failed: 0, wrong: 0, since: 0, asked: false, pictures: 0 }); }

  end(why) { if (this.over) return; this.over = true; this.ended(why); }

  /** The drawing itself went wrong */
  fault(error) { if (++this.wrong > 5) this.end(`drawing fails: ${error?.message || error}`); }

  /** After each picture */
  beat() {
    if (this.over) return;
    const now = performance.now(), wait = (now - this.since) / 1000;
    if (document.hidden) { this.since = now; this.pictures = 0; return; }
    this.pictures++;
    // (no answer for so long although pictures went on: a page that is busy building draws none)
    if (this.asked) { if ((wait > 7 && this.pictures > 60) || (wait > 20 && this.pictures > 8)) this.end('no answer from the graphics'); return; }
    if (wait < (this.empty + this.failed ? 0.5 : 2)) return;
    this.since = now;
    this.pictures = 0;
    this.asked = true;
    this.look().then((there) => { this.failed = 0; if (there) this.empty = 0; else if (++this.empty > 2) this.end('the screen stays empty'); }, (error) => { if (++this.failed > 2) this.end(`the screen cannot be read: ${error.message}`); }).finally(() => { this.asked = false; });
  }

  async look() {
    const { device, context } = this.renderer.backend, screen = context.getCurrentTexture(), many = Math.min(64, screen.width), buffer = device.createBuffer({ size: many * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: screen, origin: [(screen.width - many) >> 1, screen.height >> 1] }, { buffer }, [many, 1]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const there = new Uint32Array(buffer.getMappedRange()).some((v) => v >>> 24);
    buffer.destroy();
    return there;
  }
}

/** The scene's light before it is graded, on average, and how many of its points are no numbers: where the screen is dark this tells on which side the fault is */
async function readScene(renderer, target) {
  const points = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
  let sum = 0, good = 0, bad = 0;
  for (let i = 0; i < points.length; i += 4) {
    const v = DataUtils.fromHalfFloat(points[i + 1]);
    if (Number.isFinite(v)) { sum += v; good++; } else bad++;
  }
  return `light ${(sum / Math.max(1, good)).toFixed(3)}${bad ? `, ${bad} of ${good + bad} points broken` : ''}`;
}

const kept = () => { try { return JSON.parse(localStorage.getItem(KEPT)) || []; } catch { return []; } };
const keep = (line) => { try { localStorage.setItem(KEPT, JSON.stringify([...kept(), line].slice(-8))); } catch { /* (nothing may be kept) */ } };

/** Before a chapter begins. Resolves with false if its picture is too dark and nothing helped */
async function check(stage, chapter) {
  if (!stage.measure) return true; // (tests/player.cjs draws nothing)
  const { near } = stage.sky, wanted = BRIGHT[chapter], turned = innerWidth > innerHeight ? 0.7 : 1;
  let map = null, before = 1, bare = 0, light = '';
  // (a device that does not answer must not keep anybody from beginning)
  const answer = async (what) => { let late; try { return await Promise.race([what, new Promise((_, reject) => { late = setTimeout(() => reject(new Error('no answer')), PATIENCE); })]); } finally { clearTimeout(late); } }, look = () => answer(stage.measure());
  stage.sketch(true);
  try {
    if (near?.wanted && near.held === null) {
      // (before and after: some chapters still change in their first pictures)
      near.held = 0;
      near.empty = true;
      before = await look();
      near.held = 1;
      map = await look();
      near.held = 0;
    }
    bare = await look();
    if (bare < wanted * DARK * turned || new URLSearchParams(location.search).has('report')) light = `, ${await answer(readScene(stage.renderer, stage.path.scenePass.renderTarget))}`;
  } catch (error) { note(`not measured: ${error.message}`); return true; } finally { stage.sketch(false); if (near?.empty) { near.held = null; near.empty = false; } }
  const shaded = map !== null && map < Math.min(before, bare) * SHADE, dark = bare < wanted * DARK * turned;
  keep(`${chapter}, step ${spared()}: ${map === null ? '' : `${before.toFixed(3)} and ${map.toFixed(3)} with an empty shadow map, `}${bare.toFixed(3)} without, ${wanted.toFixed(2)} expected${light}`);
  if (dark && doWithout(2, chapter, true)) return new Promise(() => {});
  if (shaded) { near.held = 0; doWithout(1); }
  return !dark;
}

/** All that was found out, in lines */
function report(stage) {
  const { renderer, pace, path } = stage, { device } = renderer.backend, { width, height, samples } = path.scenePass.renderTarget;
  return [
    navigator.userAgent.replace(/^Mozilla\/5\.0 /, ''),
    `Screen ${innerWidth} x ${innerHeight}, ${devicePixelRatio} points; drawn ${width} x ${height}, ${samples} samples${globalThis.GPUTextureUsage?.TRANSIENT_ATTACHMENT ? ', kept off memory' : ''}`,
    `Step ${spared()}; shadow map ${renderer.shadowMap.enabled ? (stage.sky.near?.held === 0 ? 'taken away' : 'in use') : 'off'}. ${pace.says()}`,
    ...kept(),
    ...stops().map(({ at, step, chapter, why, doing: what }) => `Stopped ${Math.round((Date.now() - at) / 1000)} s ago in ${chapter}, step ${step}: ${why}. ${what}`),
    `The device has: ${[...(device?.features ?? [])].join(', ')}`,
    ...(complaints.length ? complaints.map((c) => `Complaint: ${c.slice(0, 600)}`) : ['No complaints'])
  ];
}

export { Pulse, check, doing, listen, readScreen, report };
