// The beginning as on a phone: cover, first page, walking with the left thumb, looking with the right one, the menu.
//
//     node pearling/tests/touch.cjs ["iPhone 15"]
const { open } = require('./browser.cjs');

async function main() {
  const { page, say, fault, close } = await open('index.html', { device: process.argv[2] || 'iPhone 15', scale: 0.5 });
  const visible = (selector) => page.locator(selector).first().isVisible();
  const state = () => page.evaluate(() => { const { walker: w, input } = window.stage.tale; return { x: w.x, z: w.z, yaw: w.yaw, touch: document.body.className, says: document.getElementById('goal')?.textContent, stick: Boolean(input.stick) }; });
  await page.locator('#begin').tap();
  await page.waitForTimeout(1500);
  if (!await visible('#page .choices button')) fault('no page after the cover');
  await page.locator('#page .choices button').first().tap();
  await page.waitForTimeout(1500);
  const client = await page.context().newCDPSession(page), { width, height } = page.viewportSize();
  const touch = (type, points) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });
  // From here on the test lets the story run by itself: without a graphics card there are too few pictures in a second
  const pass = (seconds) => page.evaluate((s) => { const { journey, renderer } = window.stage; renderer.setAnimationLoop(null); for (let t = 0; t < s; t += 1 / 30) journey.update(1 / 30, t); }, seconds);
  await pass(0.1);
  const before = await state();
  // The left thumb pushes forward
  const [lx, ly] = [width * 0.22, height * 0.75];
  await touch('touchStart', [[lx, ly, 1]]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[lx, ly - i * 9, 1]]);
  await pass(2.5);
  const walked = await state();
  // while the right one looks round
  const [rx, ry] = [width * 0.75, height * 0.5];
  await touch('touchStart', [[lx, ly - 54, 1], [rx, ry, 2]]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[lx, ly - 54, 1], [rx - i * 12, ry, 2]]);
  await pass(0.3);
  const turned = await state();
  await touch('touchEnd', []);
  await pass(1);
  const far = Math.hypot(walked.x - before.x, walked.z - before.z), turn = turned.yaw - walked.yaw;
  say(`goal "${walked.says}"; walked ${far.toFixed(1)} m, turned ${turn.toFixed(2)} rad`);
  if (far < 0.5) fault('the left thumb does not walk');
  if (Math.abs(turn) < 0.1) fault('the right thumb does not look');
  const still = await state();
  await pass(1);
  const end = await state();
  if (Math.hypot(end.x - still.x, end.z - still.z) > 0.3) fault('walks on after the thumb is gone');
  await page.evaluate(() => { window.seen = []; for (const t of ['touchstart', 'touchend', 'touchcancel', 'click']) addEventListener(t, (e) => window.seen.push(`${t} ${e.target.id || e.target.tagName}`), true); });
  // The menu opens for a second finger while the first one still steers
  const at = await page.locator('#menu').boundingBox(), [mx, my] = [at.x + at.width / 2, at.y + at.height / 2];
  await touch('touchStart', [[lx, ly, 3]]);
  await touch('touchStart', [[lx, ly, 3], [mx, my, 4]]);
  await touch('touchEnd', []); // (this way of testing lifts all fingers at once; the browser makes no click of it either)
  await page.waitForTimeout(300);
  if (!await visible('#page .choices button')) fault(`a second finger cannot press a button; ${await page.evaluate(() => window.seen.join(', '))}`);
  await page.locator('#page .choices button').first().tap();
  await page.waitForTimeout(100);
  if (await visible('#page .choices button')) fault('the menu does not close');
  await page.locator('#menu').tap();
  await page.waitForTimeout(800);
  const names = await page.locator('#page .choices button').allTextContents();
  say(names.join(' | '));
  if (names.length !== 10) fault('the menu does not list seven chapters, the history cards and the sound');
  // The first tap has started the sound; the last entry of the menu ends it
  const sound = () => page.evaluate(() => { const { sound: s } = window.stage.journey; return { state: s.context?.state, ready: [...s.buffers.values()].filter((l) => l.some(Boolean)).length, beds: s.beds.size, nodes: s.nodes, muted: s.muted }; });
  const on = await sound();
  await page.locator('#page .choices button').last().tap();
  await page.waitForTimeout(900);
  const off = await sound();
  say(`sound ${on.state}, ${on.ready} sounds made, ${on.nodes} nodes; then ${off.state}`);
  if (on.state !== 'running' || !on.ready || !on.beds) fault('no sound after the first tap');
  if (!off.muted || off.state !== 'suspended') fault('the sound does not go off');
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
