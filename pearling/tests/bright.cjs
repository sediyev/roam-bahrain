// How bright the first picture of each chapter is on a phone, with and without the shadow map: the numbers for BRIGHT in js/check.js. With `break`,
// the graphics are spoiled on purpose, and the page has to notice it and help itself:
//     node pearling/tests/bright.cjs [chapter ...]
//     node pearling/tests/bright.cjs break shadows | edges | all
const { open } = require('./browser.cjs');

const [first, what] = process.argv.slice(2);

/** shadows: the shadow map holds nothing but shade; edges: smoothed edges come out black; all: nothing reaches the screen */
const spoil = (kind) => {
  const begin = GPUCommandEncoder.prototype.beginRenderPass;
  GPUCommandEncoder.prototype.beginRenderPass = function (d) {
    const colours = [...d.colorAttachments], { depthStencilAttachment: depth } = d;
    if (kind === 'shadows' && !colours.length && depth) d = { ...d, depthStencilAttachment: { ...depth, depthLoadOp: 'clear', depthClearValue: 0 } };
    if (kind === 'edges' && colours[0]?.resolveTarget) d = { ...d, colorAttachments: colours.map(({ resolveTarget, ...rest }) => ({ ...rest })) };
    const pass = begin.call(this, d);
    if (kind === 'all' && !depth) pass.draw = pass.drawIndexed = () => {};
    return pass;
  };
};

const ready = (page) => page.waitForFunction(() => window.stage?.journey.at?.id && document.body.matches('.ready') && !window.stage.journey.going, null, { timeout: 100000 }).catch(() => {});
const state = () => ({ spared: localStorage.getItem('pearling:spared'), kept: JSON.parse(localStorage.getItem('pearling:measured') || '[]'), map: window.stage?.renderer.shadowMap.enabled && window.stage.sky.near.held !== 0, samples: window.stage?.path.scenePass.renderTarget.samples, page: document.querySelector('#page:not([hidden]) h2')?.textContent ?? null });

async function main() {
  const spoiled = first === 'break';
  const list = spoiled ? ['souq'] : process.argv.slice(2);
  for (const chapter of list) {
    const began = Date.now(), { page, say, fault, close } = await open(`index.html?light&chapter=${chapter}`, { width: 393, height: 852, quiet: spoiled, before: spoiled ? (p) => p.addInitScript(spoil, what) : null });
    if (spoiled) {
      const want = { shadows: { spared: '1', map: false, page: null }, edges: { spared: '2', map: false, samples: 0, page: null }, all: { spared: '2', page: 'The picture is too dark here' } }[what];
      let now = null;
      for (let i = 0; i < 40; i++) {
        now = await page.evaluate(state).catch(() => null);
        if (now?.spared === want.spared && now.kept.length && (want.page ? now.page : true) && (what !== 'edges' || now.samples === 0)) break;
        await page.waitForTimeout(1000).catch(() => {});
      }
      if (what === 'edges') { await ready(page); now = await page.evaluate(state); }
      say(JSON.stringify(now));
      for (const [key, value] of Object.entries(want)) if (now?.[key] !== value) fault(`${what}: ${key} is ${now?.[key]}, not ${value}`);
      if (want.page) say(await page.evaluate(() => document.querySelector('#page').innerText));
    } else {
      await ready(page);
      const now = await page.evaluate(state);
      say(now.kept.join(' | '));
      if (now.spared) fault(`${chapter}: something was left out although nothing is wrong`);
    }
    await close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
