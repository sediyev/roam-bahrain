// What the page does when files of the game do not arrive, in a real browser: it loads again by itself, twice, and then
// says so, instead of waiting forever. Takes some twenty seconds; nothing is drawn.
//
//     node tests/browser/outage.cjs
const { chromium } = require('playwright');
const { serve } = require('./serve.cjs');

// What is kept back, what the message has to name, and for how many times the page is loaded
const CASES = [
  ['a module', /\/js\/ground\.js$/, /ground\.js/, 9],
  ['three.js', /three\.core\.js/, /not loaded/, 9],
  ['map data', /manama\.json\.gz/, /Map data/, 9],
  ['a module, once', /\/js\/world\.js$/, null, 1]
];

async function check(browser, address, [name, kept, named, times]) {
  const page = await browser.newPage();
  let loads = 0, refused = 0;
  const seen = new Set();
  await page.route(kept, (route) => {
    // (every file is asked for more than once a load, by its preload and by the module)
    if (loads > times) return route.continue();
    refused++;
    return route.fulfill({ status: 403, contentType: 'text/html', body: 'checkpoint' });
  });
  page.on('request', (request) => { if (request.isNavigationRequest()) loads++; });
  await page.goto(address, { waitUntil: 'commit' });
  const end = Date.now() + 40000;
  let stop = null, arrived = false;
  while (Date.now() < end && !stop && !arrived) {
    await page.waitForTimeout(250);
    const now = await page.evaluate(() => [document.getElementById('stop-message')?.innerText, document.getElementById('loading-status')?.textContent]).catch(() => []);
    stop = now[0] ?? null;
    if (now[1]) seen.add(now[1]);
    arrived = [...seen].some((text) => /graphics|Building/.test(text)) || /cannot show/.test(stop ?? '');
  }
  await page.close();
  const good = refused > 0 && seen.has('Some files did not arrive. Trying again...')
    && (named ? loads === 3 && /did not load/.test(stop) && named.test(stop) : loads === 2 && arrived);
  console.log(`${good ? 'ok   ' : 'WRONG'} ${name}: loaded ${loads} times, ${stop ? JSON.stringify(stop) : arrived ? 'the game came up' : `still "${[...seen].pop()}"`}`);
  return good;
}

async function main() {
  const server = await serve(), proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined;
  const browser = await chromium.launch({ proxy });
  const results = await Promise.all(CASES.map((one) => check(browser, `http://127.0.0.1:${server.address().port}/`, one)));
  await browser.close();
  process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch((error) => { console.error(error.message); process.exit(1); });
