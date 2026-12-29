// The controls one sees on a phone: whether real fingers work them, and whether anything lies over anything else on small and large screens.
//
//     node pearling/tests/buttons.cjs [chapter: souq, crossing, sail, bank, shells, spring, women, home, sale or buyer]
const { open } = require('./browser.cjs');

const SIZES = [[320, 568], [360, 640], [390, 844], [430, 932], [667, 375], [844, 390], [820, 1180]];
const TITLE = 'Rice from India, dates from Basra'; // the longest of the cards
const LONG = 'You press the horn clip onto your nose and put your foot in the loop. The stone does the rest.';

async function main() {
  const [chapter = 'souq'] = process.argv.slice(2);
  const { page, say, fault, close } = await open(`index.html?chapter=${chapter}`, { device: 'iPhone 15' });
  const client = await page.context().newCDPSession(page);
  const touch = (type, points) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });
  const pass = (seconds) => page.evaluate((s) => { const { journey, renderer } = window.stage; renderer.setAnimationLoop(null); for (let t = 0; t < s; t += 1 / 30) journey.update(1 / 30, t); }, seconds);
  const state = () => page.evaluate(() => {
    const { journey: { tale, at, pad } } = window.stage, { walker, hud } = tale, label = (id) => { const e = document.getElementById(id); return e.hidden ? '' : e.textContent; };
    return { x: walker.x, z: walker.z, yaw: walker.yaw, speed: walker.speed, mount: Boolean(walker.mount), auto: Boolean(walker.auto), act: label('act'), side: label('side'), pad: pad.mode, helm: at.boat?.helm || 0, goal: hud.shown.goal, count: hud.shown.count };
  });
  const press = async (id, seconds = 0) => {
    const b = await page.locator(`#${id}`).boundingBox();
    if (!b) { fault(`${chapter}: no button #${id} to press`); return; }
    const at = [[b.x + b.width / 2, b.y + b.height / 2, 7]];
    await touch('touchStart', at);
    if (seconds) await pass(seconds);
    await touch('touchEnd', []);
    await page.waitForTimeout(60);
  };
  const push = async (dx, dy, seconds) => {
    const b = await page.locator('#stick i').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
    await touch('touchStart', [[x, y, 1]]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[x + dx * i / 5, y + dy * i / 5, 1]]);
    await pass(seconds);
    await touch('touchEnd', []);
  };
  const want = (ok, text) => { if (!ok) fault(`${chapter}: ${text}`); };

  await page.evaluate(() => { const { journey } = window.stage; journey.at.begin?.(); });
  await pass(0.5);
  let a = await state();
  if (['souq', 'crossing', 'home', 'sale'].includes(chapter)) {
    want(a.pad === 'walk' && /Walk|Ride/.test(a.act), `no button that goes on; "${a.act}"`);
    await push(0, -30, 2);
    let b = await state();
    want(Math.hypot(b.x - a.x, b.z - a.z) > 1.5, 'the stick does not move him');
    await push(6, -40, 2);
    a = await state();
    want(Math.abs(a.yaw - b.yaw) < 0.15, `a slightly crooked thumb turns the view by ${(a.yaw - b.yaw).toFixed(2)}`);
    await pass(1.5);
    if (/Get on/.test((await state()).act)) { // (the donkey is not far)
      await press('act');
      await pass(0.3);
      want((await state()).mount, 'does not get on');
    }
    a = await state();
    await press('act');
    await pass(3);
    b = await state();
    want(b.auto && Math.hypot(b.x - a.x, b.z - a.z) > 3 && /Stop/.test(b.act), `the button does not take him along; "${b.act}"`);
    await press('act');
    await pass(2);
    a = await state();
    want(!a.auto && a.speed < 0.1, 'he does not stop');
  }
  if (chapter === 'crossing') {
    want(/Get off/.test(a.side), 'no button to get off');
    await press('side');
    await pass(0.3);
    a = await state();
    want(!a.mount && /Get on/.test(a.side) && /Walk/.test(a.act), `does not get off; "${a.side}", "${a.act}"`);
    await press('side');
    await pass(0.3);
    a = await state();
    want(a.mount && /Ride/.test(a.act), 'does not get on again');
  }
  if (chapter === 'sail') {
    want(a.pad === 'steer', 'no arrows');
    await press('left', 1.5);
    const l = await state();
    await pass(2);
    await press('right', 1.5);
    const r = await state();
    want(l.helm < -0.2 && r.helm > 0.2, `the arrows do not turn the wheel: ${l.helm}, ${r.helm}`);
  }
  if (chapter === 'bank') {
    want(/Dive/.test(a.act), 'no button to dive');
    await press('act');
    await pass(14);
    a = await state();
    want(a.pad === 'swim' && /Take/.test(a.act) && /Go up/.test(a.side), `under water: "${a.act}", "${a.side}"`);
    await press('act');
    await pass(9);
    a = await state();
    want(/^1 /.test(a.count), `one tap does not bring a shell; "${a.count}"`);
    await page.evaluate(() => window.stage.journey.tale.hud.breath(0.6));
  }
  if (chapter === 'women') {
    await pass(3);
    want(/Look/.test((await state()).act), 'no button to look into the sack');
    await press('act');
    await pass(2);
    a = await state();
    want(/Count/.test(a.act), `one tap does not open it; "${a.act}"`);
  }
  if (chapter === 'shells') { await pass(1); want(/Open/.test((await state()).act), 'no button to open a shell'); }
  if (chapter === 'spring') {
    await pass(4);
    want(/Give/.test((await state()).act), 'no button to give the last water away');
    await press('act');
    await pass(14);
    want(/Take/.test((await state()).act), 'no button to take the skin');
    await press('act');
    await pass(1);
    want(/Jump/.test((await state()).act), 'no button to jump');
    await press('act');
    // (between two places the picture goes dark for a moment, in real time)
    for (let i = 0; i < 40 && !/Swim/.test((await state()).act); i++) { await pass(0.5); await page.waitForTimeout(100); }
    want(/Swim/.test((await state()).act), 'no button to swim down');
    await pass(15);
    want(/Hold/.test((await state()).act), 'no button to hold the skin over the spring');
    await press('act', 7);
    a = await state();
    want(/Tie/.test(a.act), `a finger held on the button does not fill the skin: "${a.act}"`);
  }

  // Everything at once, with long lines, on every size of screen
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.evaluate(([text, title]) => {
      const { hud } = window.stage.journey.tale;
      hud.say(text, 9);
      hud.note(title);
    }, [LONG, TITLE]);
    await page.waitForTimeout(350);
    const found = await page.evaluate(() => {
      const all = [];
      for (const id of ['goal', 'count', 'breath', 'says', 'act', 'side', 'left', 'right', 'menu', 'note', 'stick']) {
        const e = document.getElementById(id), r = e.getBoundingClientRect();
        if (e.hidden || getComputedStyle(e).display === 'none' || (!r.width && id !== 'stick') || getComputedStyle(e).opacity === '0') continue;
        all.push(id === 'stick' ? { id, l: r.left - 62, t: r.top - 62, r: r.left + 62, b: r.top + 62 } : { id, l: r.left, t: r.top, r: r.right, b: r.bottom });
      }
      const wrong = [];
      for (const a of all) {
        if (a.l < -1 || a.t < -1 || a.r > innerWidth + 1 || a.b > innerHeight + 1) wrong.push(`${a.id} leaves the screen`);
        if (['act', 'side', 'left', 'right', 'menu', 'note'].includes(a.id) && Math.min(a.r - a.l, a.b - a.t) < 40) wrong.push(`${a.id} is small: ${Math.round(a.r - a.l)} by ${Math.round(a.b - a.t)}`);
        for (const b of all) if (a.id < b.id && Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1) wrong.push(`${a.id} lies over ${b.id}`);
      }
      return { seen: all.map((e) => e.id), wrong };
    });
    if (width === SIZES[0][0]) say(`${chapter}: ${found.seen.join(', ')}`);
    for (const w of found.wrong) fault(`${chapter} at ${width}x${height}: ${w}`);
  }
  say(`${chapter}: ${SIZES.length} sizes looked at`);
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
