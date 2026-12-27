// The walk in a browser without a screen, for the tests: it draws on the processor. Needs Playwright with its Chromium.
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { extname, join, normalize, resolve } = require('node:path');
const { chromium, devices } = require('playwright');

const ROOT = join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

// In the page, before anything else: canvases hand out ordinary textures, of which a copy can be read back
function prepare() {
  let device = null, latest = null;
  const frame = requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (run) => frame(async () => {
    await device?.queue.onSubmittedWorkDone().catch(() => {});
    run(performance.now());
  });
  const original = HTMLCanvasElement.prototype.getContext, contexts = new WeakMap();
  HTMLCanvasElement.prototype.getContext = function (type, ...more) {
    if (type !== 'webgpu') return original.call(this, type, ...more);
    if (!contexts.has(this)) {
      const canvas = this;
      let set = null, texture = null;
      contexts.set(this, {
        canvas,
        configure(c) { set = c; device = c.device; texture?.destroy(); texture = null; },
        unconfigure() {},
        getConfiguration: () => set,
        getCurrentTexture() {
          if (texture?.width !== canvas.width || texture.height !== canvas.height) {
            texture?.destroy();
            texture = set.device.createTexture({ size: [canvas.width, canvas.height], format: set.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING });
          }
          return (latest = texture);
        }
      });
    }
    return contexts.get(this);
  };
  window.takePicture = async () => {
    const { width, height, format } = latest, row = Math.ceil(width * 4 / 256) * 256;
    const buffer = device.createBuffer({ size: row * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: latest }, { buffer, bytesPerRow: row }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const from = new Uint8Array(buffer.getMappedRange()), image = new ImageData(width, height), swap = format.startsWith('bgra');
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const a = y * row + x * 4, b = (y * width + x) * 4;
        image.data[b] = from[a + (swap ? 2 : 0)]; image.data[b + 1] = from[a + 1]; image.data[b + 2] = from[a + (swap ? 0 : 2)]; image.data[b + 3] = 255;
      }
    }
    buffer.unmap();
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    original.call(canvas, '2d').putImageData(image, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  };
}

/** Opens an address of this folder and waits until it is built. three: a folder with three.js in it, instead of the network; before: (page) => what to set up first; quiet: errors are expected */
async function open(address, { width = 1280, height = 720, scale = 1, device = null, three = process.env.THREE_DIR, before = null, quiet = false } = {}) {
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
    try {
      const body = await readFile(join(ROOT, path === '/' ? 'index.html' : path));
      response.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const proxy = process.env.HTTPS_PROXY && !three ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined;
  const browser = await chromium.launch({ proxy, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'] });
  const { defaultBrowserType, ...screen } = device ? devices[device] : { viewport: { width, height }, deviceScaleFactor: scale };
  const page = await (await browser.newContext(screen)).newPage();
  if (three) {
    await page.route('https://cdn.jsdelivr.net/npm/three@0.188.0/**', async (route) => {
      const file = join(resolve(three), new URL(route.request().url()).pathname.replace('/npm/three@0.188.0/', ''));
      route.fulfill({ body: await readFile(file), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } });
    });
  }
  const wrong = [], started = Date.now(), say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(1)} s  ${text}`);
  const fault = (text) => { wrong.push(text); say(`WRONG: ${text}`); };
  if (!quiet) page.on('pageerror', (error) => fault(error.stack || error.message));
  if (!quiet) page.on('console', (m) => { if (m.type() === 'error') fault(m.text().slice(0, 1500)); else if (m.type() === 'warning') say(`warning: ${m.text().slice(0, 400)}`); });
  await page.addInitScript(prepare);
  await before?.(page);
  await page.goto(`http://127.0.0.1:${server.address().port}/${address}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.body?.matches('.ready, .failed'), null, { timeout: 120000 });
  say('built');
  return { page, wrong, say, fault, async close() { await browser.close(); server.close(); process.exitCode = wrong.length ? 1 : 0; } };
}

module.exports = { open };
