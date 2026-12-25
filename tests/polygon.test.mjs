import assert from 'node:assert/strict';
import test from 'node:test';
import { pointInPolygon } from '../js/polygon.js';

// The plain test, without bands
const plain = (pts, x, z) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
};

test('long outlines answer like short ones, on their corners and edges too', () => {
  let seed = 5;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const n of [48, 200, 1200]) {
    for (const square of [false, true]) {
      // a ragged ring, or one of steps with many level edges
      const pts = Array.from({ length: n }, (_, i) => {
        const a = (i / n) * 2 * Math.PI, r = 40 + 30 * random();
        return square ? { x: Math.round(Math.cos(a) * r), z: Math.round(Math.sin(a) * r) } : { x: Math.cos(a) * r, z: Math.sin(a) * r };
      });
      for (let i = 0; i < 4000; i++) {
        const p = pts[i % n], q = pts[(i + 1) % n];
        const [x, z] = i % 4 === 0 ? [p.x, p.z] : i % 4 === 1 ? [(p.x + q.x) / 2, (p.z + q.z) / 2] : [170 * random() - 85, 170 * random() - 85];
        assert.equal(pointInPolygon(pts, x, z), plain(pts, x, z), `${n} (${x}, ${z})`);
      }
    }
  }
  assert.equal(pointInPolygon(Array.from({ length: 60 }, (_, i) => ({ x: i, z: 3 })), 5, 3), false, 'a flat one has no inside');
});
