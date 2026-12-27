// Takes pictures of the walk, or of one part of it in the studio.
//
//     node pearling/tests/look.cjs <out folder> <name=x,y,z,towards x,y,z[,fov]> ... [--page tests/studio.html?show=boats]
//       [--size 1280x720] [--device "iPhone 15"] [--hour dawn] [--scale 1] [--wait 1] [--chapter souq] [--light true: as on a phone] [--do "js run once, with `tale` and `journey`"]
//
// A view named `walker` is what the visitor sees, whatever its numbers. In --do, `await pass(seconds)` lets the story run on without
// drawing each picture. --text true shows the text over the picture as well (a screenshot of the page). THREE_DIR=<node_modules/three>: three.js
// from that folder instead of the network.
const { mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { open } = require('./browser.cjs');

const args = process.argv.slice(2), options = {}, rest = [];
for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i]; else rest.push(args[i]);
const unknown = Object.keys(options).filter((o) => !['page', 'size', 'device', 'hour', 'scale', 'wait', 'chapter', 'light', 'do', 'text'].includes(o));
if (unknown.length) throw new Error(`No such option: --${unknown.join(', --')}`);
const [out, ...views] = rest, [width, height] = (options.size || '1280x720').split('x').map(Number);

async function main() {
  const { page, say, close } = await open(options.page || `index.html?chapter=${options.chapter || 'souq'}${options.hour ? `&hour=${options.hour}` : ''}${options.light ? '&light' : ''}`, { width, height, scale: Number(options.scale || 1), device: options.device });
  await mkdir(out, { recursive: true });
  if (options.do) {
    await page.evaluate(async (code) => {
      const { journey, tale } = window.stage;
      const pass = async (seconds, step = 1 / 30) => {
        for (let t = 0; t < seconds; t += step) {
          journey.at.update(step, tale.sea.time + step);
          tale.sea.update(step, tale.camera);
          tale.hud.update(step, tale.camera);
          tale.input.settle();
        }
      };
      await new Function('journey', 'tale', 'pass', `return (async () => { ${code} })()`)(journey, tale, pass);
    }, options.do);
  }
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
    const picture = await page.evaluate(() => window.takePicture());
    if (options.text) {
      // The canvas hands out no picture to a screenshot (browser.cjs), so it is laid under the text as an image
      await page.evaluate(async (data) => {
        let img = document.getElementById('copy');
        if (!img) {
          img = Object.assign(document.createElement('img'), { id: 'copy' });
          img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
          document.getElementById('view').append(img);
        }
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
      }, picture);
      await page.screenshot({ path: join(out, `${name}.png`) });
    } else await writeFile(join(out, `${name}.png`), Buffer.from(picture, 'base64'));
    say(`${name}.png`);
  }
  const info = await page.evaluate(() => { const r = window.stage?.renderer.info.render; return r && `${r.drawCalls} draw calls, ${r.triangles} triangles`; });
  say(`last frame: ${info}`);
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
