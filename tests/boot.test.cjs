const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const importMap = html.match(/<script type="importmap">([^]*?)<\/script>/);
const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"\s*\/>/g)];
const entries = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)];

test('city module preloads start after the import map and before stylesheets', () => {
  assert.ok(importMap);
  assert.ok(preloads.length > 0);
  const stylesheetIndex = html.indexOf('rel="stylesheet"');
  for (const preload of preloads) {
    assert.ok(importMap.index < preload.index);
    assert.ok(preload.index < stylesheetIndex);
  }
  assert.equal(entries.length, 1);
  assert.ok(importMap.index < entries[0].index);
  assert.ok(entries[0].index < stylesheetIndex, 'the module graph starts loading early too');
  assert.match(html, /<link rel="preconnect" href="https:\/\/cdn\.jsdelivr\.net" crossorigin\s*\/>/);
  const { imports } = JSON.parse(importMap[1]);
  assert.equal(imports.three, imports['three/webgpu'], 'Three.js aliases share one module instance');
  // (a development build of r188 stopped at the first frame: it can't write a vertex shader whose only variables are values
  // that no pixel asks for, as js/terrain.js needs them)
  const versions = new Set(Object.values(imports).map((url) => /^https:\/\/cdn\.jsdelivr\.net\/npm\/three@(\d+\.\d+\.\d+)\//.exec(url)?.[1]));
  assert.equal(versions.size, 1, 'all of three.js comes from one version');
  const [major, minor] = [...versions][0]?.split('.').map(Number) ?? [];
  assert.ok(major > 0 || minor >= 188, `a release from r188 on, not ${[...versions][0]}`);
});

test('native module entry and imports share canonical preloaded URLs on GitHub Pages', () => {
  const links = preloads.map((match) => match[1]);
  assert.equal(new Set(links).size, links.length, 'each module is preloaded once');
  assert.equal(entries.length, 1);
  assert.equal(entries[0][1], './js/main.js');
  assert.ok(links.includes(entries[0][1]));
  assert.equal([...html.matchAll(/<script\b/g)].length, 3, 'only the import map, the native entry and the watch over their arrival are needed');
  const base = 'https://example.test/slop-newyork/';
  const urls = new Set(links.map((src) => new URL(src, base).href));
  for (const src of links) {
    assert.match(src, /^\.\/js\/[\w-]+\.js$/, 'preloads use the same unversioned paths as native imports');
    const source = readFileSync(join(__dirname, '..', src), 'utf8');
    for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*)['"](\.[^'"]+)['"]/g)) {
      const url = new URL(specifier, new URL(src, base));
      assert.ok(urls.has(url.href), `${src} imports an unpreloaded or mismatched URL: ${specifier}`);
    }
  }
});

test('the shaders made behind the loading screen are the ones the frames ask for', () => {
  // three.js's compileAsync() takes over whether there is a depth buffer from the renderer, not from the render target:
  // with the canvas's `depth: false` it made pipelines nothing could use, and the first frame compiled all of them again
  // at once, which phones did not survive
  const main = readFileSync(join(__dirname, '../js/main.js'), 'utf8');
  const compile = main.slice(main.indexOf('async function precompileShaders()'), main.indexOf('await precompileShaders();'));
  assert.match(main, /new THREE\.WebGPURenderer\(\{[^}]*depth: false/);
  const on = compile.indexOf('renderer.depth = true;'), jobs = compile.indexOf('await Promise.all('), off = compile.indexOf('renderer.depth = false;');
  assert.ok(on > 0 && on < jobs && jobs < off, 'depth is on while they are made, and off again after');
});
