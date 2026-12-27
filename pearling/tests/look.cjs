// Takes pictures of the walk, or of one part of it in the studio, in a browser without a screen (it draws on the processor).
//
//     node pearling/tests/look.cjs <out folder> <name=x,y,z,towards x,y,z[,fov]> ... [--page tests/studio.html?show=boats]
//       [--size 1280x720] [--hour dawn] [--scale 1] [--wait 1.5] [--three <folder of node_modules/three>]
//
// Needs Playwright with its Chromium. --three: serve three.js from that folder instead of the network.
const { createServer } = require('node:http');
const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { extname, join, normalize, resolve } = require('node:path');
const { chromium } = require('playwright');

const ROOT = join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const args = process.argv.slice(2), options = {}, rest = [];
for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i]; else rest.push(args[i]);
const [out, ...views] = rest, [width, height] = (options.size || '1280x720').split('x').map(Number);
const three = options.three || process.env.THREE_DIR;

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

async function main() {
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
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: Number(options.scale || 1) })).newPage();
  if (three) {
    await page.route('https://cdn.jsdelivr.net/npm/three@0.188.0/**', async (route) => {
      const file = join(resolve(three), new URL(route.request().url()).pathname.replace('/npm/three@0.188.0/', ''));
      route.fulfill({ body: await readFile(file), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } });
    });
  }
  let wrong = 0;
  const started = Date.now(), say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(1)} s  ${text}`);
  page.on('pageerror', (error) => { wrong++; say(`WRONG: ${error.stack || error.message}`); });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) { if (m.type() === 'error') wrong++; say(`${m.type()}: ${m.text().slice(0, 1500)}`); } });
  await page.addInitScript(prepare);
  const query = options.page || `index.html?hour=${options.hour || 'dawn'}`;
  await page.goto(`http://127.0.0.1:${server.address().port}/${query}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.body?.matches('.ready, .failed'), null, { timeout: 300000 });
  say('built');
  await mkdir(out, { recursive: true });
  for (const view of views) {
    const [name, numbers] = view.split('='), v = numbers.split(',').map(Number);
    await page.evaluate(async ([v, wait]) => {
      const { free, camera } = window.stage;
      free.on = true;
      camera.position.set(v[0], v[1], v[2]);
      camera.lookAt(v[3], v[4], v[5]);
      if (v[6]) { camera.fov = v[6]; camera.updateProjectionMatrix(); }
      const until = performance.now() + wait * 1000;
      let frames = 0;
      while (frames < 3 || performance.now() < until) { await new Promise((r) => requestAnimationFrame(r)); frames++; }
    }, [v, Number(options.wait || 1)]);
    await writeFile(join(out, `${name}.png`), Buffer.from(await page.evaluate(() => window.takePicture()), 'base64'));
    say(`${name}.png`);
  }
  const info = await page.evaluate(() => { const r = window.stage?.renderer.info.render; return r && `${r.drawCalls} draw calls, ${r.triangles} triangles`; });
  say(`last frame: ${info}`);
  await browser.close();
  server.close();
  process.exitCode = wrong ? 1 : 0;
}

main().catch((error) => { console.error(error); process.exit(1); });
