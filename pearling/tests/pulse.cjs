// A phone loses its graphics and nobody tells the page: does it notice, start again in the same chapter, and say what happened if that does not
// help either? The browser behaves like an iPhone's here (js/revive.js), and its graphics are made to stop in one of the ways in which they may:
//
//     node pearling/tests/pulse.cjs empty | mute | destroyed | throws | never | finer
//
// empty: nothing reaches the canvas any more; mute: no answer comes back; destroyed: the browser says 'destroyed'; throws: every call fails;
// never: there is no picture from the very beginning;
// finer: the menu's finer picture, which the phone then cannot bear
const { open } = require('./browser.cjs');

const [how = 'empty'] = process.argv.slice(2);

const phone = (how) => {
  Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' });
  window.stopIn = (how) => {
    if (how === 'destroyed') return window.stage.renderer.backend.device.destroy();
    if (how === 'mute') { GPUBuffer.prototype.mapAsync = () => new Promise(() => {}); return; }
    if (how === 'throws') { GPUDevice.prototype.createCommandEncoder = () => { throw new Error('made to fail'); }; return; }
    const begin = GPUCommandEncoder.prototype.beginRenderPass;
    GPUCommandEncoder.prototype.beginRenderPass = function (d) { const pass = begin.call(this, d); pass.draw = pass.drawIndexed = () => {}; return pass; };
  };
  if (how === 'never') window.stopIn();
};
const state = () => ({
  chapter: window.stage?.journey.at?.id, step: window.stage?.pace.thrift, map: window.stage?.renderer.shadowMap.enabled, samples: window.stage?.path.scenePass.renderTarget.samples,
  stops: JSON.parse(localStorage.getItem('pearling:stops') || '[]').length, failed: document.body.matches('.failed')
});

async function main() {
  const { page, say, fault, close } = await open('index.html?light&chapter=shells', { width: 300, height: 540, quiet: true, before: (p) => p.addInitScript(phone, how) });
  const ready = () => page.waitForFunction(() => window.stage?.journey.at?.id && document.body.matches('.ready') && !window.stage.journey.going, null, { timeout: 90000 });
  const expect = async (name, want) => {
    const now = await page.evaluate(state);
    say(`${name}: ${JSON.stringify(now)}`);
    for (const [key, value] of Object.entries(want)) if (now[key] !== value) fault(`${name}: ${key} is ${now[key]}, not ${value}`);
  };
  const stopNow = () => page.evaluate((h) => { window.before = true; window.stopIn(h); }, how === 'finer' ? 'empty' : how), restarted = () => page.waitForFunction(() => !window.before, null, { timeout: 60000 });
  const told = async () => {
    say(await page.evaluate(() => document.getElementById('cover').innerText));
    if (!/Stopped .* in shells, step 2/.test(await page.locator('#why').textContent())) fault('the page does not say what happened');
  };
  if (how === 'never') {
    await expect('no picture at all', { step: 2, stops: 2, failed: true });
    await told();
    await page.waitForTimeout(20000); // (what was being built goes on to its end, and may not cover that again)
    if (!await page.evaluate(() => document.body.matches('.failed') && getComputedStyle(document.getElementById('cover')).visibility === 'visible')) fault('the message goes away again');
    return close();
  }
  await ready();
  await expect('at first', { chapter: 'shells', step: 2, map: false, samples: 0, stops: 0, failed: false });
  if (how === 'finer') {
    await page.evaluate(() => { window.before = true; document.getElementById('menu').click(); });
    await page.getByText('Try the finer picture').click();
    await restarted();
    await ready();
    await expect('finer', { chapter: 'shells', step: 0, map: true, samples: 4, stops: 0 });
  }
  await stopNow();
  await restarted().catch(() => fault('the page does not notice it'));
  await ready();
  await expect('after the graphics stopped', { chapter: 'shells', step: 2, map: false, samples: 0, stops: 1, failed: false });
  if (how !== 'finer') {
    await stopNow();
    await page.waitForSelector('body.failed', { timeout: 60000 }).catch(() => fault('it stops a second time, and nobody is told'));
    await expect('the second time', { stops: 2, failed: true });
    await told();
  }
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
