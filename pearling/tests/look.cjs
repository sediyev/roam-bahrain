// Takes pictures of the walk, or of one part of it in the studio.
//
//     node pearling/tests/look.cjs <out folder> <name=x,y,z,towards x,y,z[,fov]> ... [--page tests/studio.html?show=boats]
//       [--size 1280x720] [--device "iPhone 15"] [--hour dawn] [--scale 1] [--wait 1]
//
// A view named `walker` is what the visitor sees at the start, whatever its numbers. THREE_DIR=<node_modules/three>: three.js
// from that folder instead of the network.
const { mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { open } = require('./browser.cjs');

const args = process.argv.slice(2), options = {}, rest = [];
for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i]; else rest.push(args[i]);
const [out, ...views] = rest, [width, height] = (options.size || '1280x720').split('x').map(Number);

async function main() {
  const { page, say, close } = await open(options.page || `index.html?hour=${options.hour || 'dawn'}`, { width, height, scale: Number(options.scale || 1), device: options.device });
  await mkdir(out, { recursive: true });
  for (const view of views) {
    const [name, numbers = ''] = view.split('='), v = numbers.split(',').map(Number);
    await page.evaluate(async ([name, v, wait]) => {
      const { free, camera } = window.stage;
      free.on = name !== 'walker';
      if (free.on) {
        camera.position.set(v[0], v[1], v[2]);
        camera.lookAt(v[3], v[4], v[5]);
        if (v[6]) { camera.fov = v[6]; camera.updateProjectionMatrix(); }
      }
      const until = performance.now() + wait * 1000;
      let frames = 0;
      while (frames < 3 || performance.now() < until) { await new Promise((r) => requestAnimationFrame(r)); frames++; }
    }, [name, v, Number(options.wait || 1)]);
    await writeFile(join(out, `${name}.png`), Buffer.from(await page.evaluate(() => window.takePicture()), 'base64'));
    say(`${name}.png`);
  }
  const info = await page.evaluate(() => { const r = window.stage?.renderer.info.render; return r && `${r.drawCalls} draw calls, ${r.triangles} triangles`; });
  say(`last frame: ${info}`);
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
