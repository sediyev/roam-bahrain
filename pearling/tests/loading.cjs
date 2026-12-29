// Whether one sees that something goes on while one waits: the bar on the cover with files that come slowly, the bar before a chapter, and what
// is said when a file does not come, or when the browser cannot draw this at all.
//
//     node pearling/tests/loading.cjs [cover | broken | later | nogpu | a chapter]
//     node pearling/tests/loading.cjs --measure souq       how long each step takes on a processor slowed down four times
const { open } = require('./browser.cjs');

const [what = 'cover', which] = process.argv.slice(2);

// In the page: writes down ten times a second what the bar shows
function record() {
  window.looks = [];
  setInterval(() => {
    const box = document.querySelector('#page:not([hidden]) .loading') || document.querySelector('#cover .loading'), fill = box?.querySelector('i');
    if (!fill || document.body.matches('.ready:not(.begun)')) return;
    const m = getComputedStyle(fill).transform.match(/matrix\(([^,]+)/);
    window.looks.push({ t: performance.now(), share: m ? Number(m[1]) : 0, words: box.querySelector('.words').textContent, page: Boolean(box.closest('#page')) });
  }, 100);
}

/** The bar may never go back, nor stand still for long while the page could show it */
function judge(looks, name, { say, fault }, still = 2.5) {
  let last = looks[0], rest = 0, most = 0, blocked = 0;
  for (let i = 1; i < looks.length; i++) {
    const a = looks[i - 1], b = looks[i];
    if (b.share < a.share - 0.002) fault(`${name}: the bar goes back from ${a.share.toFixed(2)} to ${b.share.toFixed(2)}`);
    if (b.share > last.share + 0.001 || b.share > 0.995) last = b;
    rest = (b.t - last.t) / 1000;
    most = Math.max(most, rest);
    blocked = Math.max(blocked, (b.t - a.t) / 1000);
  }
  const words = [...new Set(looks.map((l) => l.words))];
  say(`${name}: ${looks.length} looks in ${((looks.at(-1).t - looks[0].t) / 1000).toFixed(1)} s, up to ${Math.round(Math.max(...looks.map((l) => l.share)) * 100)} %; stood still at most ${most.toFixed(1)} s, page busy at most ${blocked.toFixed(1)} s`);
  say(`   ${words.join(' | ')}`);
  if (most > Math.max(still, blocked + 1)) fault(`${name}: the bar stands still for ${most.toFixed(1)} s`);
  if (words.length < 3) fault(`${name}: does not say what is being done`);
}

async function main() {
  const shape = { width: 390, height: 844 }, slow = (ms) => new Promise((done) => setTimeout(done, ms));
  if (what === '--measure') {
    const { page, say, close } = await open('index.html?chapter=shells&light', shape);
    await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
    say(await page.evaluate(async (id) => {
      const { journey } = window.stage, log = [];
      const step = journey.step.bind(journey);
      journey.step = async (words) => { log.push([words, performance.now()]); await step(words); };
      await journey.go(id, { quiet: true });
      log.push(['end', performance.now()]);
      return log.slice(0, -1).map(([w, t], i) => `${w} ${Math.round(log[i + 1][1] - t)}`).join('\n');
    }, which));
    return close();
  }
  if (what === 'cover') {
    // three.js comes in pieces, the largest after five seconds
    const { page, say, fault, close } = await open('index.html?light', { ...shape, before: async (page) => {
      await page.addInitScript(record);
      const late = { 'three.core.js': 5000, 'three.webgpu.js': 3500, 'three.nodes.js': 2000 };
      await page.route(/three\.(core|webgpu|nodes)\.js/, async (route) => { await slow(late[route.request().url().split('/').at(-1)]); await route.fallback(); });
    } });
    judge(await page.evaluate(() => window.looks), 'cover', { say, fault });
    const see = (s) => page.locator(s).isVisible();
    if (!await see('#begin') || await see('#cover .track') || await see('#again')) fault('after loading there is not just the button to begin');
    return close();
  }
  if (what === 'broken' || what === 'nogpu') {
    const { page, say, fault, close } = await open('index.html?light', { ...shape, quiet: true, before: async (page) => {
      if (what === 'broken') await page.route(/js\/boats\.js/, (route) => route.abort()); else await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }));
    } });
    const words = await page.locator('#cover .words').textContent(), again = await page.locator('#again').isVisible();
    say(`${what}: "${words}"${again ? ', and a button to try again' : ''}`);
    if (!/wrong|WebGPU/.test(words) || again !== (what === 'broken')) fault(`${what}: does not say what is wrong`);
    if (again) {
      await page.unroute(/js\/boats\.js/);
      await page.locator('#again').click();
      await page.waitForFunction(() => document.body?.matches('.ready'), null, { timeout: 60000 });
      say('and the second time it comes');
    }
    return close();
  }
  if (what === 'later') {
    // The connection is gone when the next chapter is to come
    const { page, say, fault, close } = await open('index.html?chapter=shells&light', { ...shape, quiet: true, before: (page) => page.route(/chapters\/bank\.js/, (route) => route.abort()) });
    await page.evaluate(() => { window.stage.journey.go('bank').catch(window.stage.journey.wrong); });
    await page.waitForSelector('body.failed', { timeout: 30000 });
    say(`later: "${await page.locator('#cover .words').textContent()}"`);
    await slow(1500);
    const covered = await page.evaluate(() => getComputedStyle(document.getElementById('cover')).opacity === '1' && document.elementFromPoint(20, 20).closest('#cover') !== null);
    if (!covered) fault('later: the message does not cover the chapter');
    if (process.env.PICTURE) await page.screenshot({ path: process.env.PICTURE });
    await page.unroute(/chapters\/bank\.js/);
    await page.locator('#again').click({ timeout: 30000 });
    await page.waitForFunction(() => document.body?.matches('.ready') && window.stage?.journey.at, null, { timeout: 60000 });
    const at = await page.evaluate(() => window.stage.journey.at.id);
    say(`and the second time it goes on at: ${at}`);
    if (at !== 'bank') fault('later: does not go on where it stopped');
    return close();
  }
  // From another chapter to this one, as one who plays does
  const { page, say, fault, close } = await open(`index.html?chapter=${what === 'shells' ? 'bank' : 'shells'}&light`, { ...shape, before: (page) => page.addInitScript(record) });
  const plan = await page.evaluate(async (id) => {
    const { journey } = window.stage;
    window.looks.length = 0;
    journey.next = () => {};
    const go = journey.go(id), steps = () => journey.steps;
    let planned = 0, made = 0;
    for (;;) {
      await new Promise((done) => setTimeout(done, 50));
      if (steps()) { planned = steps().costs.length; made = steps().at + 1; }
      const b = document.querySelector('#page .choices button');
      if (b && !b.disabled) { b.click(); break; }
    }
    await go;
    return { planned, made };
  }, what);
  if (plan.planned !== plan.made) fault(`${what}: ${plan.made} steps were made, and ${plan.planned} planned (make: in js/journey.js)`);
  judge((await page.evaluate(() => window.looks)).filter((l) => l.page), what, { say, fault });
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
