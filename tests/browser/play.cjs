// Starts the real game in a real browser, with the three.js index.html names, and travels: no part of it is replaced but the
// picture on the screen, as a browser without one can't show WebGPU. The other tests don't draw anything, and so did not
// notice when a build of three.js could not make the shaders of the hills.
//
//     npm install --no-save playwright && npx playwright install chromium
//     node tests/browser/play.cjs [device] [places] [address]
//
// `device`: a name Playwright knows, 'Desktop Chrome' or 'iPhone 15'. `places`: ids of the teleport menu, with commas.
// `address`: a published game, instead of the files here. It draws on the processor: a start takes half a minute or more.
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { extname, join, normalize } = require('node:path');
const { chromium, devices } = require('playwright');

const [device = 'Desktop Chrome', places = 'riffa,racetrack', published = ''] = process.argv.slice(2);
const START = 240000, TRAVEL = 120000; // ms at most
const ROOT = join(__dirname, '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The files here, as a web server */
function serve() {
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
    try {
      const body = await readFile(join(ROOT, path === '/' ? 'index.html' : path));
      response.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// In the page, before anything else: canvases hand out ordinary textures; the next frame waits for the last one, for which a
// screen takes care otherwise; as many cores as a usual device has
function prepare() {
  let device = null;
  const frame = requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (run) => frame(async () => {
    await device?.queue.onSubmittedWorkDone().catch(() => {});
    run(performance.now());
  });
  const original = HTMLCanvasElement.prototype.getContext, contexts = new WeakMap();
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    if (type !== 'webgpu') return original.call(this, type, ...rest);
    if (!contexts.has(this)) {
      const canvas = this;
      let set = null, texture = null;
      contexts.set(this, {
        canvas,
        configure(configuration) {
          set = configuration;
          device = set.device;
          texture?.destroy();
          texture = null;
        },
        unconfigure() {},
        getConfiguration: () => set,
        getCurrentTexture() {
          if (texture?.width !== canvas.width || texture.height !== canvas.height) {
            texture?.destroy();
            texture = set.device.createTexture({ size: [canvas.width, canvas.height], format: set.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING });
          }
          return texture;
        }
      });
    }
    return contexts.get(this);
  };
  Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
}

async function main() {
  const server = published ? null : await serve(), address = published || `http://127.0.0.1:${server.address().port}/`;
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined;
  const browser = await chromium.launch({ proxy, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'] });
  const { defaultBrowserType, ...screen } = devices[device];
  const page = await (await browser.newContext(screen)).newPage(), wrong = [];
  const started = Date.now(), say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(1)} s  ${text}`);
  const fault = (text) => { wrong.push(text); say(`WRONG: ${text}`); };
  await page.addInitScript(prepare);
  page.on('pageerror', (error) => fault(error.stack || error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/fonts\.g/.test(message.location().url)) fault(message.text().slice(0, 1500));
    else if (/^\[(init|travel|thrift)\]/.test(message.text())) say(message.text());
  });
  page.on('response', (response) => { if (response.status() >= 400) fault(`${response.status()} for ${response.url()}`); });
  page.on('crash', () => fault('the page crashed'));
  await page.goto(address, { waitUntil: 'commit' });

  const look = () => page.evaluate(() => ({
    stop: document.getElementById('stop-message')?.innerText, up: document.getElementById('loading-overlay')?.classList.contains('hidden') ?? false,
    curtain: Boolean(document.querySelector('#area-curtain:not(.hidden)')),
    says: document.querySelector(document.querySelector('#area-curtain:not(.hidden)') ? '#area-curtain .loader-status' : '#loading-status')?.textContent
  }));
  /** Waits until `done(what is on the screen)`; false if something went wrong before */
  const until = async (done, ms, what) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
      const seen = await look();
      if (seen.stop) return fault(`the game stopped: ${seen.stop}`);
      if (wrong.length) return false;
      if (done(seen)) return true;
    }
    return fault(`${what} took more than ${ms / 1000} s; "${(await look()).says}"`);
  };

  if (await until(({ up }) => up, START, 'the start')) {
    say(`${device}: playing`);
    for (const place of places.split(',').filter(Boolean)) {
      await page.evaluate((id) => document.querySelector(`[data-teleport="${id}"]`).click(), place);
      await sleep(1000);
      if (!await until(({ curtain }) => !curtain, TRAVEL, `the way to ${place}`)) break;
      await sleep(3000); // some frames there
      if (!await until(() => true, 1000, place)) break;
      say(`${place}: there`);
    }
  }
  await browser.close();
  server?.close();
  if (wrong.length) throw new Error(`${wrong.length} faults`);
  say('all well');
}

main().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1); });
