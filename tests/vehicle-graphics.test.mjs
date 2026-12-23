import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const { loadModule } = createRequire(import.meta.url)('./helpers/module.cjs');

// A canvas that records what is written on it
const written = [];
const context = {
  fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, fill() {},
  fillText(text, x, y, maxWidth) { written.push({ text, x, y, maxWidth, direction: this.direction, align: this.textAlign }); }
};
const G = loadModule(readFileSync(new URL('../js/vehicle-graphics.js', import.meta.url), 'utf8'), {
  imports: { 'three/webgpu': { CanvasTexture: class {}, SRGBColorSpace: 'srgb' }, 'three/tsl': {} },
  globals: { document: { createElement: () => ({ getContext: () => context }) } }
});

test('every plate has a number and the kinds share out all of them', () => {
  const cells = Object.values(G.PLATES).flatMap(([first, count]) => Array.from({ length: count }, (_, i) => first + i));
  assert.equal(cells.join(), G.PLATE_NUMBERS.map((_, i) => i).join());
  for (const number of G.PLATE_NUMBERS) assert.match(number, /^\d{4,6}$/);
});

test('plates & lettering keep clear of each other in the atlas', () => {
  const boxes = [
    ...G.PLATE_NUMBERS.map((_, i) => [(i % G.PLATE.columns) * G.PLATE.width, Math.floor(i / G.PLATE.columns) * G.PLATE.pitch, G.PLATE.width, G.PLATE.height]),
    ...Object.values(G.REGIONS)
  ];
  boxes.forEach(([x, y, w, h], i) => {
    assert.ok(x >= 0 && y >= 0 && x + w <= G.ATLAS.width && y + h <= G.ATLAS.height, `box ${i} inside`);
    for (const [u, v, a, b] of boxes.slice(i + 1)) {
      assert.ok(x + w <= u || u + a <= x || y + h <= v || v + b <= y, `box ${i} overlaps ${[u, v, a, b]}`);
    }
  });
  G.TAXI_NUMBERS.forEach((_, i) => assert.equal(G.REGIONS[`taxi${i}`][0], G.REGIONS.taxi0[0] + i * G.TAXI_PITCH));
});

test('Arabic is written as whole strings from right to left, Latin from left to right', () => {
  G.vehicleGraphicsTexture();
  const arabic = written.filter(({ text }) => /[\u0600-\u06ff]/.test(text));
  assert.ok(arabic.length > G.PLATE_NUMBERS.length);
  for (const { text, direction } of arabic) {
    assert.equal(direction, 'rtl', text);
    assert.ok(text.length > 3 && !/[A-Za-z0-9]/.test(text), text);
  }
  for (const { text, direction } of written.filter((w) => !arabic.includes(w))) assert.equal(direction, 'ltr', text);
  assert.ok(written.every(({ align, maxWidth }) => align === 'center' && maxWidth > 0));
});
