import assert from 'node:assert/strict';
import test from 'node:test';
import { thrift, thriftFor, leaveOutSmallThings } from '../js/thrift.js';
import { createQuality } from '../js/quality.js';

const DAY = 86400000;
const phone = { coarse: true, touchPoints: 5, screen: 393, cores: 8, memory: 8 };

test('computers are spared nothing, phones a little, and more with every start that failed', () => {
  assert.equal(thriftFor({ kind: 'desktop', weak: false }, 2), 0);
  assert.deepEqual([0, 1, 2, 3].map((n) => thriftFor({ kind: 'phone', weak: false }, n)), [1, 2, 3, 3]);
  assert.equal(thriftFor({ kind: 'tablet', weak: true }), 2);
  const at = (level) => { thrift.level = level; return [thrift.lightShaders, thrift.smoothEdges, thrift.smallThings, thrift.shadows]; };
  assert.deepEqual([0, 1, 2, 3].map(at), [[false, true, true, true], [true, true, true, true], [true, false, false, true], [true, false, false, false]]);
  thrift.level = 0;
});

test('what it took to get through the start is kept when visits go well, and forgotten after two weeks', () => {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, now = 1e12;
  const memory = (at = now) => createQuality(phone, { storage, dpr: 3, now: at }).memory;
  assert.equal(memory().heavy, 0);
  memory().brokeDown({ loading: true, now });
  assert.equal(memory().heavy, 1);
  for (let i = 0; i < 3; i++) memory().wentWell(now);
  assert.deepEqual([memory().caution, memory().heavy], [0, 1]);
  assert.equal(memory(now + 15 * DAY).heavy, 0);
  memory().brokeDown({ now });
  assert.equal(memory().heavy, 1, 'one that broke down while playing alone changes nothing about the build');
  memory().brokeDown({ now });
  memory().brokeDown({ now });
  assert.equal(memory().heavy, 2);
});

test('the small things leave the scene, the rest stays', () => {
  const mesh = (name) => ({ isMesh: true, name, gone: false, removeFromParent() { this.gone = true; } });
  const all = ['Balconies', 'SurveyedBuildingChunk', 'TreePits', 'TreePits', 'Ground'].map(mesh);
  assert.equal(leaveOutSmallThings({ traverse: (f) => all.forEach(f) }), 3);
  assert.deepEqual(all.filter((m) => !m.gone).map((m) => m.name), ['SurveyedBuildingChunk', 'Ground']);
});
