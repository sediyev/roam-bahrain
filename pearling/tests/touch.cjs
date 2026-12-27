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
  await page.locator('#menu').tap();
  await page.waitForTimeout(800);
  const names = await page.locator('#page .choices button').allTextContents();
  say(names.join(' | '));
  if (names.length !== 8) fault('the menu does not list six chapters and the history cards');
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
