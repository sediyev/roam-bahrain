import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load, shopFronts } from '../tools/game-modules.mjs';

const { SHOP_NAMES, SHOP_PLACES } = await load('shop-geodata.js');
const { GENERIC_SIGNS, SIGNS, TRADES, BOARDS, GOODS, REAL_SHOPS, SIGN_CELL, SIGN_ROWS, cellKey } = await load('shop-signs.js');
const { shopAt } = await load('building-details.js');
const places = Array.from({ length: SHOP_PLACES.length / 3 }, (_, i) => SHOP_PLACES.slice(i * 3, i * 3 + 3));
const ARABIC = /^[\u0621-\u064A\u0660-\u0669 ]+$/, LATIN = /^[A-Za-zÀ-ÿ0-9&'’.+ -]+$/;

test('some hundreds of real shops, their names in plain letters of one script each', () => {
  assert.ok(places.length > 350 && places.length < 700, `${places.length} shops`);
  assert.ok(SHOP_NAMES.length > 300 && SHOP_NAMES.length <= places.length);
  for (const [arabic, english, kind] of SHOP_NAMES) {
    assert.ok(arabic || english);
    if (arabic) assert.match(arabic, ARABIC);
    if (english) assert.match(english, LATIN);
    for (const name of [arabic, english].filter(Boolean)) {
      assert.ok(name.length >= 3 && name.length <= 27 && name === name.trim() && !/ {2}/.test(name), name);
      assert.doesNotMatch(name, /\d{4}/, 'no telephone numbers');
    }
    assert.ok(TRADES[kind], kind);
  }
  assert.equal(new Set(SHOP_NAMES.map(String)).size, SHOP_NAMES.length, 'every name takes one place in the atlas');
  const uses = SHOP_NAMES.map((_, i) => places.filter((p) => p[2] === i).length);
  assert.ok(uses.every((n) => n >= 1 && n <= 3), 'every name hangs somewhere, no chain everywhere');
});

test('nothing private, religious, medical or of the night among them', () => {
  const unfit = /\b(clinic|doctor|dr|mosque|church|temple|massage|lounge|bar|club|pub|lawyer|villa|apartments?)\b|مسجد|مأتم|عيادة|شقق|مساج/i;
  for (const [arabic, english] of SHOP_NAMES) assert.doesNotMatch(`${arabic} ${english}`, unfit);
});

test('the header credits the sources and their licences', () => {
  const header = readFileSync(new URL('../js/shop-geodata.js', import.meta.url), 'utf8').split('export')[0];
  for (const credit of ['Maps Foundation, overturemaps.org', 'CDLA-Permissive-2.0', 'Foursquare (Apache-2.0)', 'CC0-1.0']) assert.ok(header.includes(credit), credit);
});

test('every real shop keeps a front of its own on a wall that is let whatever the building draws', async () => {
  const { fronts } = await shopFronts();
  const always = fronts(() => 2), usual = fronts((b) => Math.abs(Math.sin(b.cx * 12.9898 + b.cz * 78.233) * 43758.5453) % 1);
  assert.equal(REAL_SHOPS.size, places.length, 'one shop per front');
  for (const [x, z, name] of places) {
    const front = always.get(cellKey(x, z));
    assert.ok(front, `${SHOP_NAMES[name]} at ${x / 4}, ${z / 4}`);
    const shop = shopAt(front.x, front.z, front.area);
    assert.equal(shop.sign, GENERIC_SIGNS.length + name);
    assert.ok(shop.closes > 0, 'open by day');
  }
  assert.ok(usual.size > 7000 && usual.size < 10000, `${usual.size} fronts`);
  assert.ok([...usual.values()].filter((f) => f.area === 0).length > 2000, 'most of the souq is shops');
});

test('the generic signs are Arabic and English, each with a trade, colours and a place in the atlas', () => {
  assert.ok(GENERIC_SIGNS.length >= 40);
  for (const [arabic, english, kind, ...shares] of GENERIC_SIGNS) {
    assert.match(arabic, ARABIC);
    assert.match(english, /^[A-Z& ]+$/);
    assert.ok(TRADES[kind] && shares.length === 3 && shares.some((n) => n > 0));
  }
  for (const { goods, boards, open, late } of Object.values(TRADES)) {
    assert.ok(Object.values(GOODS).includes(goods) && open >= 0 && open <= 1 && late >= 0 && late < 1);
    assert.ok(boards.every((b) => BOARDS[b]?.length === 3));
  }
  assert.ok(SIGN_CELL.columns * SIGN_ROWS * 3 >= SIGNS.length);
  assert.ok(SIGN_CELL.width * SIGN_CELL.columns <= 2048 && SIGN_CELL.height * SIGN_ROWS <= 4096, 'fits phones too');
});
