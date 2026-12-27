import * as THREE from 'three/webgpu';
import { KIND, Masonry, look, meshOf, pt } from '../js/engine/shapes.js';

// A panel and a ball of every surface there is (tests/studio.html)

const COLORS = {
  plaster: 0xd9ccb2, stone: 0xb3a387, wood: 0x6b4a30, pole: 0x8a7354, rope: 0x9a8258, matting: 0xc2a468, thatch: 0xb39a66, cloth: 0xe6dcc6,
  basket: 0xc4a76a, clay: 0xb98a62, metal: 0xb08a48, shell: 0xb5a68e, fret: 0xe4dac4, plain: 0x5a3320, dark: 0x30261c, roof: 0xb9a37e, flame: 0xff7a2a
};

function demo({ heightAt, material }) {
  const m = new Masonry({ x: 8, z: -4 });
  Object.keys(KIND).forEach((name, i) => {
    const x = (i % 9) * 2.4 - 2, z = i < 9 ? -6 : -3, y = heightAt(x, z), s = look(COLORS[name], KIND[name], { extra: 0.6, glow: ['matting', 'cloth'].includes(name) ? 0.4 : 0 });
    m.foot = y;
    const per = name === 'wood' ? 6 : 1;
    m.face3([[x, y, z], [x + 2, y, z], [x + 2, y + 2, z], [x, y + 2, z]], [0, 0, 1], s, [[0, 0], [2 * per, 0], [2 * per, 2], [0, 2]]);
    m.lathe(x + 1, z + 0.9, Array.from({ length: 11 }, (_, k) => [Math.sin(k / 10 * Math.PI) * 0.4, y + 0.4 - Math.cos(k / 10 * Math.PI) * 0.4]), 24, s, { ribs: name === 'wood' ? 12 : name === 'pole' || name === 'rope' ? 1 : 2.5 });
    m.tube([[x + 1.8, y, z + 1], [x + 1.8, y + 0.8, z + 1], [x + 1.5, y + 1.2, z + 1]], 0.05, 10, s);
  });
  m.facade(pt(-6, -6), pt(-3, -6), heightAt(-4, -6), heightAt(-4, -6) + 3.4, [{ at: 1.5, w: 1.2, spring: 3.9, rise: 0.5, depth: 0.3, fill: look(0x4f3523, KIND.wood), eyes: 6 }], look(0xd9ccb2, KIND.plaster, { extra: 0.75 }));
  const group = new THREE.Group();
  group.add(meshOf(m, material, 'Swatches'));
  return { group };
}

export { demo };
