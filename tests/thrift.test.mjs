import assert from 'node:assert/strict';
import test from 'node:test';
import { thrift, thriftFor, leaveOutSmallThings } from '../js/thrift.js';

test('computers are spared nothing, phones and tablets start without shadows', () => {
  assert.equal(thriftFor({ kind: 'desktop', weak: false }), 0);
  for (const kind of ['phone', 'tablet']) for (const weak of [false, true]) assert.equal(thriftFor({ kind, weak }), 3);
  assert.deepEqual(['0', '1', '3', '7', 'x', '', null].map((asked) => thriftFor({ kind: 'phone' }, asked)), [0, 1, 3, 3, 3, 3, 3], 'another one to try, by the address');
  const at = (level) => { thrift.level = level; return [thrift.lightShaders, thrift.smoothEdges, thrift.smallThings, thrift.shadows]; };
  assert.deepEqual([0, 1, 2, 3].map((level) => { thrift.level = level; return thrift.occlusion; }), [true, true, true, false]);
  assert.deepEqual([0, 1, 2, 3].map(at), [[false, true, true, true], [true, true, true, true], [true, false, false, true], [true, false, false, false]]);
  thrift.level = 0;
});

test('the small things leave the scene, the rest stays', () => {
  const mesh = (name) => ({ isMesh: true, name, gone: false, removeFromParent() { this.gone = true; } });
  const all = ['Balconies', 'SurveyedBuildingChunk', 'TreePits', 'TreePits', 'Ground'].map(mesh);
  assert.equal(leaveOutSmallThings({ traverse: (f) => all.forEach(f) }), 3);
  assert.deepEqual(all.filter((m) => !m.gone).map((m) => m.name), ['SurveyedBuildingChunk', 'Ground']);
});
