// Does the page find its way back by itself where a phone gives up? The browser is made to fail on purpose, twice: first its graphics stop
// (the program that draws them is ended), then the page itself is closed without a word. Each time it has to be in the same chapter again, with less to do.
//
//     node pearling/tests/revive.cjs
const { open } = require('./browser.cjs');

const state = () => ({
  chapter: window.stage?.journey.at?.id, map: window.stage?.renderer.shadowMap.enabled, samples: window.stage?.path.samples,
  spared: localStorage.getItem('pearling:spared'), alive: localStorage.getItem('pearling:alive'), body: document.body.className
});

async function main() {
  const { page, say, fault, close } = await open('index.html?light&chapter=shells', { width: 390, height: 844, quiet: true }), context = page.context();
  const ready = (p) => p.waitForFunction(() => window.stage?.journey.at?.id && document.body.matches('.ready'), null, { timeout: 150000 });
  const expect = (name, now, want) => {
    say(`${name}: ${JSON.stringify(now)}`);
    for (const [key, value] of Object.entries(want)) if (now[key] !== value) fault(`${name}: ${key} is ${now[key]}, not ${value}`);
  };
  await ready(page);
  expect('at first', await page.evaluate(state), { chapter: 'shells', map: true, spared: null });
  if (!(await page.evaluate(() => localStorage.getItem('pearling:alive')))) fault('no note that the page is alive');

  // The graphics stop
  await page.evaluate(() => { window.before = true; });
  const { processInfo } = await (await context.browser().newBrowserCDPSession()).send('SystemInfo.getProcessInfo');
  process.kill(processInfo.find(({ type }) => type === 'GPU').id, 'SIGKILL');
  await page.waitForFunction(() => !window.before, null, { timeout: 60000 }).catch(() => fault('the page does not start again by itself'));
  await ready(page);
  expect('after the graphics stopped', await page.evaluate(state), { chapter: 'shells', map: false, spared: '1' });

  // The page is closed without a word; the visitor opens the plain address again
  const plain = page.url().split('?')[0] + '?light';
  await page.waitForTimeout(4500);
  page.goto('chrome://crash').catch(() => {});
  const again = await context.newPage();
  await again.waitForTimeout(3000);
  if (process.env.THREE_DIR) await copyRoutes(again);
  await again.goto(plain, { waitUntil: 'commit' });
  await ready(again);
  expect('after the page was closed', await again.evaluate(state), { chapter: 'shells', map: false, spared: '2' });

  // Left in the ordinary way: nothing is kept
  await again.goto('about:blank');
  await again.goto(plain, { waitUntil: 'commit' });
  await again.waitForFunction(() => document.body?.matches('.ready'), null, { timeout: 150000 });
  const now = await again.evaluate(state);
  expect('left and opened again', now, { chapter: 'souq', spared: '2' });
  if (/begun/.test(now.body)) fault('it begins without the first page');
  await close();
}

/** three.js from a folder instead of the network, as open() does it for its own page */
async function copyRoutes(page) {
  const { readFile } = require('node:fs/promises'), { join, resolve } = require('node:path');
  await page.route('https://cdn.jsdelivr.net/npm/three@0.188.0/**', async (route) => {
    const file = join(resolve(process.env.THREE_DIR), new URL(route.request().url()).pathname.replace('/npm/three@0.188.0/', ''));
    route.fulfill({ body: await readFile(file), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } });
  });
}

main().catch((error) => { console.error(error); process.exit(1); });
