import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cos, dot, exp, float, floor, fract, fwidth, length, max, mix, normalViewGeometry, normalWorld, normalWorldGeometry, normalize, positionGeometry, positionLocal, positionWorld, reflect, sin, smoothstep, step, uniform, uv, vec2, vec3
} from 'three/tsl';
import { KIND, Masonry, look } from './engine/shapes.js';
import { bumpNormal, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';
import { clothUp } from './upper-room.js';

// Pearls that roll: a handful of them, the brass sieves that sort them by size, and the small scales they are weighed on.
//
// The sieves are Lorimer's (Gazetteer of the Persian Gulf, 1908): bowls of brass or copper with holes in the bottom, one in the other;
// the standard set has four of them, called the head, the belly, the tail and the fourth, for pearls of 0.18, 0.15, 0.13 and 0.11 inch.
// Three are used here, the last without holes, so that everything can be seen at a glance.

const TAU = Math.PI * 2, UP = new THREE.Vector3(0, 1, 0);
const TONES = { white: 0xf1ece4, rose: 0xf0dcd4, cream: 0xf0e2c4, grey: 0xb9b9b8, yellow: 0xe6cd92 };
/** The bowls: radius of the flat bottom, of the bend up into the wall, height of the rim, holes (m) */
const BOWLS = [{ flat: 0.0265, bend: 0.0165, high: 0.0225, hole: 0.0046 }, { flat: 0.0295, bend: 0.0165, high: 0.0225, hole: 0.0033 }, { flat: 0.0325, bend: 0.0165, high: 0.0225, hole: 0 }];
const NEST = 0.0088; // how far one bottom hangs over the next
const LIE = 0.0052; // how high the lowest one lies over the cloth, which is not quite flat
const LOOSE = [[0.012, -0.262, 1.1], [0.034, -0.247, 0.9], [0.019, -0.243, 1.3], [0.043, -0.226, 1.0], [0.006, -0.222, 0.85], [0.024, -0.219, 1.5], [0.088, -0.262, 0.8], [0.083, -0.238, 1.2], [-0.004, -0.311, 0.95], [0.07, -0.303, 1.1]]; // seed pearls that jumped out: x, z, half their size (mm)

// --- Nacre -----------------------------------------------------------------------------------------------------------------------------------

/**
 * The skin of a pearl. mirror(q, r): what stands in it, seen from its place in the direction r, sharp and soft: { sharp, soft }; through:
 * the light that goes into it from behind; tint: its own colour. A good one is told by how clearly the window stands in it.
 */
function nacre({ lightsNode, mirror, through, tint, name = 'Nacre' }) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.34 });
  mat.name = name;
  mat.lightsNode = lightsNode;
  const n = normalize(normalWorld).toVar(), v = normalize(cameraPosition.sub(positionWorld)).toVar(), nv = dot(n, v).clamp(0, 1).toVar(), away = nv.oneMinus().toVar();
  // Thin layers one over the other: rose and green come and go towards the edge, never the whole colour of a rainbow
  const skin = tableNoise(positionGeometry.xz.mul(2.1).add(positionGeometry.y.mul(1.3))).toVar(), over = away.mul(1.25).add(skin.x.mul(0.3)).add(0.05).toVar();
  const orient = cos(vec3(over, over.add(0.34), over.add(0.66)).mul(TAU)).mul(0.5).add(0.5);
  const veil = mix(vec3(1), orient.mul(0.34).add(0.78), smoothstep(0.12, 0.75, away).mul(0.8)).toVar();
  mat.colorNode = tint.mul(veil).mul(0.68).mul(skin.y.mul(0.07).add(0.965));
  mat.emissiveNode = Fn(() => {
    const r = reflect(v.negate(), n).toVar(), { sharp, soft } = mirror(r), edge = away.pow(4);
    // The layers throw back about a tenth of what stands before them, more at the edge; the soft part comes from deeper ones
    return sharp.mul(edge.mul(0.5).add(0.15)).mul(mix(vec3(1), veil, 0.5)).add(soft.mul(tint).mul(veil).mul(edge.mul(0.2).add(0.23))).add(through(n).mul(tint).mul(mix(vec3(1.0, 0.86, 0.74), vec3(1), nv)));
  })();
  return mat;
}

/** The same in the merchant's room: the windows stand in every pearl, below them the red cloth with the patches of sun on it */
function roomNacre(light, lightsNode, tint, table, name, clear = 0.85) {
  const { here, u, wallSeen, paneAt } = light;
  return nacre({
    lightsNode, tint, name,
    mirror(r) {
      const q = here.toVar(), sky = u.sky.mul(u.power), low = step(r.y, -0.01).toVar(), t = float(table).sub(q.y).div(r.y.min(-0.01)), hit = q.add(r.mul(t)).toVar();
      const on = low.mul(step(abs(hit.x), 0.5)).mul(smoothstep(-0.7, -0.6, hit.z)).mul(smoothstep(0.02, -0.04, hit.z)).toVar();
      const cloth = vec3(0.34, 0.016, 0.018).mul(paneAt(vec3(hit.x, table, hit.z), { blur: 1.4, taps: 1 }).mul(u.sun).mul(u.power).mul(2.6).add(0.5)).mul(on);
      return { sharp: wallSeen(q, r, 2.2).mul(sky).mul(4.2).add(cloth), soft: wallSeen(q, r, 5).mul(sky).mul(3.2).add(cloth.mul(0.9)).add(vec3(0.24, 0.17, 0.12).mul(on.oneMinus())) };
    },
    through(n) {
      const lee = dot(n, u.beam).toVar(); // (1: the side away from the sun)
      return paneAt(here, { blur: 1, taps: 1 }).mul(u.sun).mul(u.power).mul(smoothstep(-0.7, 0.85, lee)).mul(clear);
    }
  });
}

/**
 * The best pearl, which one takes between two fingers and holds before one's eyes. `close` (0 .. 1) is how near it is: close by one sees
 * that it is no lamp but a skin over a skin. The side to the room lies in the dark, a window to one's left stands in it small and bent,
 * with a wide soft shine round it, and rose and green come only near the edge. touch: where the two fingers lie on it, as directions
 */
function jewelNacre(light, lightsNode, tint, table) {
  const mat = roomNacre(light, lightsNode, tint, table, 'BestPearl', 1.0), { here, u, seen } = light, close = uniform(0), touch = [uniform(new THREE.Vector3(1, 0, 0)), uniform(new THREE.Vector3(0, -1, 0))], ways = [uniform(new THREE.Vector3(0, 1, 0)), uniform(new THREE.Vector3(1, 0, 0))], side = uniform(new THREE.Vector3(-0.65, 0.62, 0.43).normalize());
  const far = [mat.colorNode, mat.emissiveNode];
  mat.colorNode = mix(far[0], far[0].mul(0.02), close);
  mat.normalNode = mix(normalViewGeometry, vec3(0, 0, 1), close); // (the lamps of the scene make a hard white edge where one looks along the skin: close by it is worked out here instead)
  mat.roughnessNode = mix(float(0.34), float(1), close);
  mat.aoNode = close.oneMinus();
  mat.emissiveNode = Fn(() => {
    const n = normalize(normalWorldGeometry).toVar(), v = normalize(cameraPosition.sub(positionWorld)).toVar(), away = dot(n, v).clamp(0, 1).oneMinus().toVar(), p = positionGeometry;
    const skin = tableNoise(p.xz.mul(1.7).add(p.y.mul(1.1))).toVar(), fine = tableNoise(p.xy.mul(9).add(p.z.mul(7))).toVar();
    const bent = normalize(n.add(skin.xyz.sub(0.5).mul(0.035)).add(fine.xyz.sub(0.5).mul(0.012))).toVar(), r = reflect(v.negate(), bent).toVar(), rw = dot(r, side).toVar();
    // The window in it: two leaves of shutters, the row of stars, the fanlight, all of it no larger than a grain of rice
    const e1 = normalize(vec3(side.z, 0, side.x.negate())), e2 = side.cross(e1), at = vec2(dot(r, e1), dot(r, e2)).div(rw.max(0.05)).toVar(), q = vec2(at.x.mul(0.92).sub(0.6), at.y.mul(1.45).add(1.2));
    const frame = smoothstep(0.42, 0.38, abs(q.x.add(0.6))).mul(smoothstep(0.2, 0.26, q.y)).mul(smoothstep(2.16, 2.08, q.y)).mul(step(0.1, rw)).toVar();
    const pane = seen(q, 2.7).mul(0.45).add(seen(q, 4.2).mul(0.55)).mul(frame).mul(vec3(0.95, 1, 1.05));
    // How the light goes round it: full where it looks to the window, and nearly nothing left where it looks into the room
    const lit = smoothstep(-0.95, 0.95, dot(n, side)).toVar(), body = mix(vec3(0.2, 0.145, 0.14), vec3(0.88, 0.83, 0.79), lit.mul(lit).mul(0.35).add(lit.mul(0.65)));
    const over = away.mul(1.35).add(skin.x.mul(0.35)).add(lit.mul(0.25)), orient = cos(vec3(over, over.add(0.34), over.add(0.66)).mul(TAU)).mul(0.5).add(0.5);
    const veil = mix(vec3(1), orient.mul(vec3(0.5, 0.42, 0.46)).add(vec3(0.72, 0.68, 0.7)), smoothstep(0.22, 0.86, away).mul(0.85));
    // What the red cloth throws up from below, and what comes through its edge from the panes behind it
    const cloth = vec3(0.2, 0.03, 0.022).mul(smoothstep(0.1, 1, n.y.negate())), rim = smoothstep(0.55, 0.88, away).mul(smoothstep(1.0, 0.94, away)), behind = seen(here.xy.sub(u.beam.xy.mul(2.1)).add(n.xy.mul(0.25)), 5.2);
    const shine = rw.max(0).pow(3).mul(0.2).add(rw.max(0).pow(18).mul(0.22)), second = dot(r, normalize(vec3(0.72, -0.1, 0.66))).max(0).pow(9).mul(0.075);
    const own = tint.mul(body).mul(veil).mul(skin.y.mul(0.1).add(0.95)).add(tint.mul(veil).mul(shine)).add(vec3(1, 0.74, 0.52).mul(second)).add(cloth.mul(tint)).add(behind.mul(rim).mul(0.5)).toVar();
    own.mulAssign(away.pow(5).mul(0.55).oneMinus());
    own.addAssign(pane.mul(0.62));
    // Skin lies on it: no hard spot but a soft shade, long like the tip of a finger and longer towards its root, and round it a little of its brown
    touch.forEach((t, i) => {
      const c = dot(n, t).toVar(), flat = n.sub(t.mul(c)).toVar(), way = normalize(ways[i].sub(t.mul(dot(ways[i], t)))), a = dot(flat, way).toVar(), b = length(flat.sub(way.mul(a))), long = mix(float(0.42), float(1.05), step(0, a)), far2 = a.div(long).pow(2).add(b.div(0.44).pow(2)).add(skin.z.sub(0.5).mul(0.3)).max(0).toVar(), here2 = step(0, c);
      own.mulAssign(exp(far2.mul(-1.9)).mul(0.32).add(exp(far2.mul(-0.55)).mul(0.26)).mul(here2).oneMinus());
      own.addAssign(vec3(0.16, 0.058, 0.03).mul(exp(far2.mul(-0.7)).sub(exp(far2.mul(-1.9)).mul(0.6)).max(0)).mul(here2).mul(0.6));
    });
    return mix(far[1], own.mul(u.power), close);
  })();
  return { material: mat, close, touch, ways, side };
}

// --- Brass -----------------------------------------------------------------------------------------------------------------------------------

/** Beaten brass, turned on a lathe, with holes where aHole says so */
function brassMaterial(light, lightsNode, ground) {
  const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  mat.name = 'Brass';
  const p = positionGeometry, hole = attribute('aHole', 'vec3'), r = length(p.xz).toVar(), px = fwidth(p.x).add(fwidth(p.z)).max(1e-6).toVar();
  // Holes stand in rings, as they were punched, no two exactly on their place
  const pitch = hole.x.mul(1.62).max(1e-4).toVar(), a = p.x.div(pitch), b = p.z.div(pitch), k = floor(b.mul(1.1547).add(0.5)), x = a.sub(fract(k.mul(0.5))), h = floor(x.add(0.5));
  const off = tableNoise(vec2(h.mul(3.7), k.mul(5.3))).xy.sub(0.5).mul(0.12), c = vec2(x.sub(h), b.sub(k.div(1.1547))).add(off).mul(pitch), far = length(c).sub(hole.x.mul(0.5)).toVar();
  const among = step(1e-4, hole.x).mul(step(r, hole.y)).toVar(); // (only in the bottom)
  mat.maskNode = among.mul(step(far, 0)).lessThan(0.5);
  const beat = tableNoise(p.xz.mul(190).add(p.y.mul(300))).toVar(), dent = tableNoise(p.xz.mul(75).add(p.y.mul(90))).toVar(), tarnish = tableNoise(p.xz.mul(38).add(p.y.mul(50))).toVar();
  // Polished with ash every winter, and two rings cut below the rim. Where a cloth does not reach it has gone brown and nearly black
  const cut = max(smoothstep(0.0006, 0.0, abs(p.y.sub(0.0193))), smoothstep(0.0005, 0.0, abs(p.y.sub(0.0176)))).mul(step(0.01, p.y)).toVar();
  const corner = smoothstep(0.012, 0.0, abs(r.sub(hole.y).sub(0.0035))).mul(smoothstep(0.011, 0.001, p.y)), bevel = among.mul(smoothstep(0.00075, 0.0, far)).toVar(), dull = smoothstep(0.48, 0.84, tarnish.x).mul(0.42).add(corner.mul(0.8)).add(cut.mul(0.8)).add(hole.z.mul(0.12)).min(1).toVar();
  mat.colorNode = mix(mix(vec3(0.8, 0.51, 0.17), vec3(0.13, 0.062, 0.022), dull.mul(0.9)), vec3(0.9, 0.64, 0.28), bevel.mul(0.7));
  mat.metalnessNode = float(1).sub(dull.mul(0.3));
  mat.roughnessNode = mix(float(0.13), float(0.55), dull).add(beat.x.mul(0.07));
  mat.normalNode = bumpNormal(beat.y.mul(0.00009).add(dent.x.mul(0.0008)).sub(cut.mul(0.0003)).sub(bevel.mul(bevel).mul(0.0005)));
  // How much of the room a place in it sees: little at the foot of the lowest bowl, and next to nothing where another bowl stands in this one
  const nested = uniform(0).onObjectUpdate(({ object }) => object.userData.nested || 0), high = light.here.y.sub(ground), under = smoothstep(-0.2, 0.6, normalWorld.y.negate()).mul(smoothstep(0.022, 0.001, high)).toVar();
  const open = Fn(() => light.rodOpen(light.here))().mul(nested.mul(smoothstep(0.02, 0.008, p.y)).mul(0.9).oneMinus()).mul(under.mul(0.85).oneMinus()).mul(corner.mul(0.35).oneMinus()).toVar();
  mat.aoNode = open.mul(0.85);
  // And the windows stand in it, clear, drawn long by its curve; where it looks down, the red cloth, and in its own hollow gold upon gold
  mat.emissiveNode = Fn(() => {
    const r1 = reflect(normalize(positionWorld.sub(cameraPosition)), normalize(normalWorld)).toVar(), shine = mix(1, 0.16, dull), down = smoothstep(0.12, -0.3, r1.y).mul(smoothstep(-0.02, 0.1, dot(normalWorld.xz, normalize(p.xz))));
    return light.wallSeen(light.here, r1, 2.4).mul(light.u.sky).mul(vec3(1.0, 0.7, 0.32)).mul(1.9).add(vec3(0.4, 0.022, 0.014).mul(down)).add(vec3(0.1, 0.05, 0.012).mul(smoothstep(-0.1, 0.5, r1.y))).mul(light.u.power).mul(shine).mul(open);
  })();
  mat.lightsNode = lightsNode;
  return mat;
}

/** A bowl, standing on y = 0 with the inside of its bottom there; made as a skin of two sides */
function bowlGeometry({ flat, bend, high, hole }, worn) {
  const thick = 0.0008, inside = [[0, 0], [flat * 0.5, 0], [flat * 0.9, 0], [flat, 0]], n = 72;
  for (let i = 1; i <= 7; i++) { const g = i / 7 * 1.35; inside.push([flat + Math.sin(g) * bend, bend - Math.cos(g) * bend]); }
  const last = inside.at(-1);
  inside.push([last[0] + (high - last[1]) * 0.22, high], [last[0] + (high - last[1]) * 0.22 + 0.0012, high + 0.0012], [last[0] + (high - last[1]) * 0.22 + 0.0026, high + 0.0008], [last[0] + (high - last[1]) * 0.22 + 0.0026, high - 0.0006]);
  const outside = inside.slice(0, -3).reverse().map(([r, y], i, all) => (i === all.length - 1 ? [0, -thick] : [r + thick * Math.min(1, y / bend + 0.1), y - thick * Math.max(0.15, 1 - y / bend)]));
  const profile = [...inside, ...outside], position = [], index = [], at = [];
  profile.forEach(([r, y], i) => {
    for (let j = 0; j <= n; j++) {
      const a = j / n * TAU, dent = 1 + 0.004 * Math.sin(a * 3 + worn) * (y > bend * 0.6 ? 1 : 0);
      position.push(Math.cos(a) * r * dent, y + 0.0003 * Math.sin(a * 2 + worn) * (y > bend ? 1 : 0), Math.sin(a) * r * dent); at.push(hole, flat * 0.97, worn / 6);
      if (i && j < n) { const p = (i - 1) * (n + 1) + j, q = p + n + 1; index.push(p, p + 1, q, p + 1, q + 1, q); }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aHole', new THREE.Float32BufferAttribute(at, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// --- The pearls ----------------------------------------------------------------------------------------------------------------------------------

/**
 * A handful of pearls and three sieves. hero: the best of them ({ kind, size, tone }), always number 0 and drawn finer than the others.
 * All in the metres of the room; `floor`: the height of the cloth.
 */
function createSieves(light, lightsNode, { hero, floor: ground, at: [cx, cz], count = PHONE ? 104 : 138 }) {
  const rand = mulberry32(1912), n = count, group = new THREE.Group(), radius = new Float32Array(n), state = new Uint8Array(n), bowlOf = new Uint8Array(n), wait = new Float32Array(n), kinds = [], tints = [];
  const at = new Float32Array(n * 3), old = new Float32Array(n * 3), was = new Float32Array(n * 3), turn = Array.from({ length: n }, () => new THREE.Quaternion(rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize());
  const tone = ['white', 'cream', 'rose', 'white', 'cream', 'rose', 'grey', 'yellow'];
  for (let i = 0; i < n; i++) {
    // Many small ones, some of the middle size, few that stay in the head
    const q = rand(), size = i === 0 ? Math.max(6.2, hero.size) : i < 27 ? 4.75 + rand() ** 2 * 1.9 : i < 62 ? 3.4 + rand() * 1.1 : 1.7 + rand() * 1.45;
    radius[i] = size / 2000;
    kinds.push(!i || q < 0.74 ? [1, 1, 1] : q < 0.87 ? [1.14, 0.84 + rand() * 0.1, 0.95] : q < 0.95 ? [0.86, 0.82, 1.34 + rand() * 0.2] : [1.24, 0.66, 1.02]); // (most are round enough; buttons, drops, and some that nobody has a name for)
    tints.push(new THREE.Color(TONES[i ? tone[Math.floor(rand() * tone.length)] : hero.tone]));
  }

  const ball = new THREE.SphereGeometry(1, PHONE ? 20 : 28, PHONE ? 14 : 20), material = roomNacre(light, lightsNode, attribute('aTint', 'vec3'), ground, 'Pearls'), mesh = new THREE.InstancedMesh(ball, material, n);
  ball.setAttribute('aTint', new THREE.InstancedBufferAttribute(Float32Array.from(tints.flatMap((c) => [c.r, c.g, c.b])), 3));
  mesh.name = 'Pearls';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  material.emissiveNode = material.emissiveNode.mul(smoothstep(-0.95, 0.35, normalWorld.y).mul(0.78).add(0.22)); // (they lie close: little light comes in below)
  const jewel = jewelNacre(light, lightsNode, uniform(tints[0]), ground), best = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), jewel.material);
  best.name = 'BestPearl';
  best.castShadow = best.receiveShadow = true;
  best.scale.setScalar(radius[0]);

  // Where they touch the brass there is hardly any light: a soft dark spot under each
  const spots = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x120803 }), n + LOOSE.length);
  spots.material.name = 'Spots';
  spots.material.opacityNode = exp(length(uv().sub(0.5).mul(2)).pow(2).mul(-2.6)).sub(0.07).max(0).mul(1.02).min(0.94);
  spots.material.polygonOffset = true; spots.material.polygonOffsetFactor = -2; spots.material.polygonOffsetUnits = -2;
  spots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  spots.frustumCulled = false;
  spots.renderOrder = 1;

  const brass = brassMaterial(light, lightsNode, ground), frames = BOWLS.map((b, i) => {
    const bowl = new THREE.Mesh(bowlGeometry(b, 1 + i * 2.1), brass);
    bowl.name = ['Head', 'Belly', 'Tail'][i];
    bowl.castShadow = bowl.receiveShadow = true;
    return { mesh: bowl, at: new THREE.Vector3(cx, ground + LIE + NEST * (2 - i), cz), last: new THREE.Vector3(), v: new THREE.Vector3(), a: new THREE.Vector3(), before: new THREE.Vector3() };
  });
  for (const f of frames) { f.last.copy(f.at); group.add(f.mesh); }
  // Each bowl keeps the light from the cloth below it: darkest at its foot, soft a finger's breadth outside
  const shades = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x0a0103 }), 3);
  shades.name = shades.material.name = 'BowlShades';
  { const d = length(uv().sub(0.5).mul(2)); shades.material.opacityNode = smoothstep(1, 0.36, d).pow(1.7).mul(0.9); }
  shades.material.polygonOffset = true; shades.material.polygonOffsetFactor = -3; shades.material.polygonOffsetUnits = -3;
  shades.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shades.frustumCulled = false;
  // A few seed pearls that jumped out, and the tweezers of brass
  const loose = LOOSE, own = new THREE.SphereGeometry(1, 16, 12), stray = new THREE.Matrix4();
  own.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(loose.flatMap((_, i) => tints[(i * 7 + 3) % tints.length].toArray())), 3));
  const strays = new THREE.InstancedMesh(own, material, loose.length), nips = new Masonry({ x: 0, z: 0 });
  loose.forEach(([x, z, q], i) => {
    // (each in a small hollow of the cloth, and what it keeps from the cloth lies a little to the side away from the windows)
    const r = q / 1000, y = ground + clothUp(x, z);
    strays.setMatrixAt(i, stray.makeScale(r, r, r).setPosition(x, y + r * 0.86, z));
    spots.setMatrixAt(n + i, stray.makeScale(r * 2.3, 1, r * 3).setPosition(x + r * 0.25, y + 0.0004, z + r * 0.9));
  });
  for (const t of [-1, 1]) nips.skin(Array.from({ length: 15 }, (_, i) => { const k = i / 14, z = t * (0.0007 + 0.0036 * Math.sin(Math.PI * Math.min(1, k * 0.93)) ** 1.2), h = 0.0042 * (1 - 0.7 * k * k); return [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]].map(([a, u]) => [0.088 * k - 0.044, u * h, z + (a - 0.5) * 0.001]); }), look(0xd9a550, KIND.metal), { both: true });
  const nip = nips.geometry(), tweezers = new THREE.Mesh(nip, brass);
  nip.setAttribute('aHole', new THREE.Float32BufferAttribute(new Float32Array(nip.attributes.position.count * 3), 3));
  tweezers.name = 'Tweezers'; tweezers.castShadow = true;
  tweezers.position.set(0.058, ground + 0.0034, -0.272); tweezers.rotation.y = 0.5;
  strays.name = 'Strays'; strays.castShadow = true; strays.frustumCulled = false;
  group.add(mesh, best, spots, shades, strays, tweezers);

  const mouth = new THREE.Vector3(), gravity = 9.81, m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), size = new THREE.Vector3(), q0 = new THREE.Quaternion(), axis = new THREE.Vector3(), HELD = 0, FALLS = 1, IN = 2, AWAY = 3;
  let pouring = -1, shaken = 0, rest = 0, noise = 0, rolling = 0;
  for (let i = 0; i < n; i++) wait[i] = 0.1 + (i === 0 ? 0.62 : (i / n) ** 0.9 * 1.5) + rand() * 0.12;

  const one = (h, elapsed) => {
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      if (state[i] !== FALLS && state[i] !== IN) continue;
      const f = frames[bowlOf[i]], hold = state[i] === IN ? 0.62 : 0;
      const vx = (at[k] - old[k]) / h - f.a.x * h * hold, vy = (at[k + 1] - old[k + 1]) / h - gravity * h, vz = (at[k + 2] - old[k + 2]) / h - f.a.z * h * hold;
      old[k] = at[k]; old[k + 1] = at[k + 1]; old[k + 2] = at[k + 2];
      at[k] += vx * h; at[k + 1] += vy * h; at[k + 2] += vz * h;
    }
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < n; i++) {
        if (state[i] !== FALLS && state[i] !== IN) continue;
        const k = i * 3, ri = radius[i];
        for (let j = i + 1; j < n; j++) {
          if ((state[j] !== FALLS && state[j] !== IN) || bowlOf[j] !== bowlOf[i]) continue;
          const l = j * 3, x = at[l] - at[k], d = ri + radius[j];
          if (x > d || x < -d) continue;
          const z = at[l + 2] - at[k + 2];
          if (z > d || z < -d) continue;
          const y = at[l + 1] - at[k + 1], s = x * x + y * y + z * z;
          if (s >= d * d || s < 1e-12) continue;
          const len = Math.sqrt(s), wi = 1 / (ri * ri * ri), wj = 1 / (radius[j] ** 3), push = (d - len) / len * 0.9, a = push * wi / (wi + wj), b = push * wj / (wi + wj);
          at[k] -= x * a; at[k + 1] -= y * a; at[k + 2] -= z * a;
          at[l] += x * b; at[l + 1] += y * b; at[l + 2] += z * b;
        }
        const b = BOWLS[bowlOf[i]], rho = Math.hypot(at[k], at[k + 2]);
        let hit = false;
        if (at[k + 1] < ri && rho < b.flat + 0.002) { at[k + 1] = ri; hit = true; }
        else if (rho > b.flat && at[k + 1] < b.high + ri) {
          // the bend and the wall: the middle of a pearl stays within (bend - r) of the middle of the bend, or within the wall over it
          const dx = rho - b.flat, dy = Math.min(0, at[k + 1] - b.bend), d = Math.hypot(dx, dy), most = b.bend - ri;
          if (d > most) { const s = most / d, to = (b.flat + dx * s) / rho; at[k] *= to; at[k + 2] *= to; if (dy < 0) at[k + 1] = b.bend + dy * s; hit = true; }
        }
        if (hit && round === 2) {
          // Rolling costs little, falling most of the speed
          const down = old[k + 1] - at[k + 1], c = 0.9945;
          if (down > 0.0011) { noise = Math.max(noise, Math.min(1, down / h / 0.9)); old[k + 1] = at[k + 1] - down * 0.28; const s = (rand() - 0.5) * down * 0.5; old[k] += s; old[k + 2] += (rand() - 0.5) * down * 0.5; }
          else old[k + 1] = at[k + 1] - (at[k + 1] - old[k + 1]) * 0.6;
          old[k] = at[k] - (at[k] - old[k]) * c; old[k + 2] = at[k + 2] - (at[k + 2] - old[k + 2]) * c;
          if (state[i] === FALLS) state[i] = IN;
        }
      }
    }
  };

  const sieves = {
    group, frames, mesh, best, jewel, spots, shades, strays, tweezers, radius, hero: 0, count: n, mouth, pouring: false,
    /** Lets them run out of the mouth of the bag */
    pour() { pouring = 0; },
    /** 0 .. 1: how hard the set is shaken just now */
    shake(k) { shaken = k; },
    get poured() { return pouring > 2.1; },
    /** How loud they are: 0 .. 1, once per question */
    sound() { const s = noise; noise = 0; return s; },
    get rolling() { return rolling; },
    /** Everything that fits goes through now, however it lies */
    settle() { for (let i = 1; i < n; i++) while (bowlOf[i] < 2 && radius[i] * 2 < BOWLS[bowlOf[i]].hole && state[i] === IN) this.drop(i); },
    drop(i) { const b = bowlOf[i], k = i * 3, gap = frames[b].at.y - frames[b + 1].at.y; at[k + 1] = old[k + 1] = Math.max(radius[i] * 1.05, gap - radius[i] - 0.0012); bowlOf[i] = b + 1; },
    /** The best one is taken out of the bowl: from now on somebody else says where it is (sieves.best) */
    take() { state[0] = AWAY; return best; },
    place(out) { return state[0] === IN || state[0] === FALLS ? out.set(at[0], at[1], at[2]).add(frames[bowlOf[0]].at) : out.copy(best.position); },
    /** ...and laid back among the big ones */
    giveBack() { state[0] = FALLS; bowlOf[0] = 0; const f = frames[0].at; at[0] = old[0] = best.position.x - f.x; at[1] = old[1] = best.position.y - f.y; at[2] = old[2] = best.position.z - f.z; },
    /** How many lie in each bowl */
    counts() { const c = [0, 0, 0]; for (let i = 0; i < n; i++) if (state[i] === IN) c[bowlOf[i]]++; return c; },
    /** Skips the pouring and shaking, for whoever comes in later */
    sorted() {
      for (let i = 0; i < n; i++) { let b = 0; while (b < 2 && i && radius[i] * 2 < BOWLS[b].hole) b++; bowlOf[i] = b; state[i] = IN; const a = rand() * TAU, q = Math.sqrt(rand()) * BOWLS[b].flat; at.set([Math.cos(a) * q, radius[i] + rand() * 0.01, Math.sin(a) * q], i * 3); }
      old.set(at);
    },
    update(dt, elapsed) {
      if (pouring >= 0 && pouring < 9) {
        pouring += dt;
        const f = frames[0].at;
        for (let i = 0; i < n; i++) if (state[i] === HELD && pouring > wait[i]) {
          state[i] = FALLS;
          const k = i * 3, vx = (rand() - 0.5) * 0.1, vz = (rand() - 0.5) * 0.1;
          at[k] = mouth.x - f.x + (rand() - 0.5) * 0.008; at[k + 1] = mouth.y - f.y; at[k + 2] = mouth.z - f.z + (rand() - 0.5) * 0.008;
          old[k] = at[k] - vx / 240; old[k + 1] = at[k + 1] + 0.25 / 240; old[k + 2] = at[k + 2] - vz / 240;
        }
      }
      was.set(at);
      for (const f of frames) {
        f.v.copy(f.at).sub(f.last).divideScalar(Math.max(dt, 1e-3));
        f.a.copy(f.v).sub(f.before).divideScalar(Math.max(dt, 1e-3)).clampLength(0, 14);
        f.before.copy(f.v); f.last.copy(f.at);
        f.mesh.position.copy(f.at);
        const j = frames.indexOf(f), below = frames[j + 1], above = frames[j - 1], together = (a, b) => 1 - Math.min(1, Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z) / 0.045) * 1, high = Math.max(0, f.at.y - ground - LIE);
        f.mesh.userData.nested = above ? Math.max(0, together(above, f)) * Math.max(0, 1 - Math.max(0, above.at.y - f.at.y - NEST) / 0.03) : 0;
        shades.setMatrixAt(j, stray.makeScale(1, 1, 1).setPosition(f.at.x - 0.0015, ground + 0.0034, f.at.z + 0.003).scale(size.setScalar(below && together(f, below) > 0.5 ? 0 : (BOWLS[j].flat + BOWLS[j].bend + 0.011) * (1 + high * 4))));
        shades.instanceMatrix.needsUpdate = true;
      }
      const h = 1 / 240;
      for (rest = Math.min(rest + dt, 0.05); rest >= h; rest -= h) one(h, elapsed);
      // What is small enough finds a hole sooner or later
      if (shaken > 0.2) for (let i = 1; i < n; i++) if (state[i] === IN && bowlOf[i] < 2 && radius[i] * 2 < BOWLS[bowlOf[i]].hole && at[i * 3 + 1] < radius[i] * 1.25 && Math.hypot(at[i * 3], at[i * 3 + 2]) < BOWLS[bowlOf[i]].flat && rand() < dt * 2.6 * shaken) this.drop(i);
      rolling = 0;
      for (let i = 0; i < n; i++) {
        const k = i * 3, r = radius[i], f = frames[bowlOf[i]].at, seen = state[i] === FALLS || state[i] === IN;
        const dx = at[k] - was[k], dz = at[k + 2] - was[k + 2], go = Math.hypot(dx, dz);
        if (seen && go > 1e-6 && go < 0.02) { turn[i].premultiply(q0.setFromAxisAngle(axis.set(dz / go, 0, -dx / go), go / r)); rolling = Math.max(rolling, go / dt); }
        if (i === 0 && seen) { best.position.set(at[0] + f.x, at[1] + f.y, at[2] + f.z); best.quaternion.copy(turn[0]); }
        pos.set(at[k] + f.x, at[k + 1] + f.y, at[k + 2] + f.z);
        m4.compose(pos, turn[i], size.set(r * kinds[i][0], r * kinds[i][1], r * kinds[i][2]).multiplyScalar(seen && i ? 1 : 0));
        mesh.setMatrixAt(i, m4);
        // (the spot lies on the brass right under it, fainter the higher it is)
        const low = Math.max(0, 1 - (at[k + 1] - r) / 0.012), wide = seen ? r * (1.05 + 0.5 * (1 - low)) * (low > 0 ? 1 : 0) : 0, rho = Math.hypot(at[k], at[k + 2]), b = BOWLS[bowlOf[i]], over = Math.max(0, rho - b.flat), lift = over < b.bend ? b.bend - Math.sqrt(Math.max(0, b.bend ** 2 - over ** 2)) : b.bend;
        m4.compose(pos.set(at[k] + f.x, f.y + lift + 0.0003, at[k + 2] + f.z), over > 0.001 ? q0.setFromUnitVectors(UP, axis.set(-at[k] / rho * over, b.bend - lift, -at[k + 2] / rho * over).normalize()) : q0.identity(), size.setScalar(wide));
        spots.setMatrixAt(i, m4);
      }
      mesh.instanceMatrix.needsUpdate = spots.instanceMatrix.needsUpdate = true;
      mesh.visible = pouring >= 0 || state[1] !== HELD;
      best.visible = state[0] !== HELD;
    }
  };
  return sieves;
}

// --- The scales --------------------------------------------------------------------------------------------------------------------------------------

/** A profile for the lathe without corners */
function turned(points, n = 3) {
  const c = new THREE.CatmullRomCurve3(points.map(([r, y]) => new THREE.Vector3(r, y, 0)), false, 'centripetal'), out = [];
  for (let i = 0; i <= (points.length - 1) * n; i++) { const p = c.getPoint(i / (points.length - 1) / n); out.push([Math.max(0, p.x), p.y]); }
  return out;
}

/**
 * Small scales for pearls: a brass stand, a beam on a knife edge, two pans on silk threads. They swing as such scales do and come to
 * rest slowly. at: where the stand is; its beam lies along x turned by `turn`. Loads in grams.
 */
function createScales(light, lightsNode, brass, { at: [x, y, z], turn = 0 }) {
  const group = new THREE.Group(), beam = new THREE.Group(), ARM = 0.062, TALL = 0.158, DROP = 0.098, W = 0.0215;
  group.position.set(x, y, z);
  group.rotation.y = turn;
  const plain = (m) => { const g = m.geometry(); g.setAttribute('aHole', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3)); return g; };
  const metal = look(0xd9a550, KIND.metal), stand = new Masonry({ x: 0, z: 0 });
  stand.lathe(0, 0, turned([[0, 0.0005], [0.034, 0], [0.0365, 0.0018], [0.0345, 0.0045], [0.028, 0.0058], [0.019, 0.0085], [0.0095, 0.0125], [0.0062, 0.018], [0.0056, 0.0245], [0.0068, 0.0275], [0.0088, 0.0315], [0.0068, 0.0355], [0.0046, 0.0385], [0.0042, 0.046], [0.0036, 0.074], [0.0044, 0.077], [0.0064, 0.0805], [0.0044, 0.084], [0.0036, 0.087], [0.003, TALL - 0.016], [0.0042, TALL - 0.0125], [0.0066, TALL - 0.009], [0.005, TALL - 0.004], [0.003, TALL], [0.0008, TALL + 0.0015]]), 40, metal);
  for (const s of [-1, 1]) stand.tube([[0, TALL - 0.008, s * 0.004], [0, TALL + 0.004, s * 0.0052], [0, TALL + 0.014, s * 0.0045], [0, TALL + 0.021, 0]], 0.0011, 6, metal, { caps: false }); // the fork that holds the beam
  stand.lathe(0, 0, turned([[0.0006, TALL + 0.02], [0.0024, TALL + 0.0215], [0.0032, TALL + 0.0238], [0.0022, TALL + 0.026], [0.0012, TALL + 0.0275], [0.002, TALL + 0.0295], [0.0012, TALL + 0.032], [0, TALL + 0.034]]), 20, metal);
  const make = (g) => { const mesh = new THREE.Mesh(g, brass); mesh.castShadow = mesh.receiveShadow = true; return mesh; };
  group.add(make(plain(stand)));
  const b = new Masonry({ x: 0, z: 0 });
  b.tube(Array.from({ length: 17 }, (_, i) => { const t = i / 8 - 1; return [t * ARM, 0.0035 * (1 - t * t) - 0.0012 + 0.0028 * Math.max(0, Math.abs(t) - 0.86) / 0.14, 0]; }), (t) => 0.00085 + 0.0016 * (1 - Math.abs(t * 2 - 1)) ** 0.8, 8, metal);
  b.tube([[0, 0.002, 0], [0, 0.017, 0]], (t) => 0.0009 * (1 - t * 0.7), 6, metal); // the tongue
  beam.position.y = TALL + 0.002;
  beam.add(make(plain(b)));
  group.add(beam);
  const p = new Masonry({ x: 0, z: 0 });
  p.lathe(0, 0, [[0, -DROP - 0.0001], [W * 0.6, -DROP + 0.0004], [W * 0.92, -DROP + 0.0032], [W, -DROP + 0.0052], [W + 0.0008, -DROP + 0.0055], [W - 0.0004, -DROP + 0.0058], [W * 0.89, -DROP + 0.0038], [W * 0.58, -DROP + 0.001], [0, -DROP + 0.0006]], 40, metal);
  const thread = look(0x7d1b14, KIND.rope);
  for (let i = 0; i < 3; i++) { const g = i / 3 * TAU + 0.5; p.tube([[0, 0, 0], [Math.cos(g) * W * 0.98, -DROP + 0.0052, Math.sin(g) * W * 0.98]], 0.00034, 4, metal, { caps: false }); }
  p.lathe(0, 0, [[0, -0.001], [0.0011, 0], [0, 0.0014]], 8, metal);
  
  const pans = [-1, 1].map((s) => { const g = new THREE.Group(); g.add(make(plain(p))); g.position.set(s * ARM, 0.0005, 0); beam.add(g); return { group: g, load: 0, sway: 0, speed: 0, side: 0, sideSpeed: 0 }; });
  // The weights are of agate, which does not wear or rust (Lorimer): banded stones, ground round
  const stones = [0.0056, 0.0045, 0.0036, 0.003], agate = new THREE.MeshStandardNodeMaterial({ roughness: 0.16 }), q = positionLocal, band = sin(q.y.mul(1900).add(tableNoise(q.xz.mul(260).add(q.y.mul(140))).x.mul(7))).mul(0.5).add(0.5);
  agate.name = 'Agate';
  agate.colorNode = mix(vec3(0.26, 0.07, 0.03), vec3(0.72, 0.5, 0.34), band.mul(band)).mul(tableNoise(q.xz.mul(700)).x.mul(0.3).add(0.8));
  agate.lightsNode = lightsNode;
  const weights = stones.map((r) => {
    const g = new THREE.LatheGeometry([[0, 0], [r * 0.8, 0], [r * 0.98, r * 0.18], [r, r * 0.6], [r * 0.86, r * 1.05], [r * 0.5, r * 1.24], [0, r * 1.3]].map(([a, h]) => new THREE.Vector2(a, h)), 32), mesh = new THREE.Mesh(g, agate);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.r = r;
    return mesh;
  });
  let angle = 0, speed = 0;
  const spot = new THREE.Vector3();
  const scales = {
    group, weights, pans, ARM, DROP,
    get angle() { return angle; }, get speed() { return speed; },
    /** A knock when something is laid into a pan (0 left, 1 right) */
    load(k, grams, knock = 1) { pans[k].load += grams; speed += (k ? -1 : 1) * 0.55 * knock * Math.min(1, Math.abs(grams) * 2.2); pans[k].speed += 0.7 * knock; pans[k].sideSpeed += 0.4 * knock; },
    /** The middle of a pan, in the world */
    pan(k, out = spot, dx = 0, dz = 0) { return pans[k].group.localToWorld(out.set(dx, -DROP + 0.0009, dz)); },
    update(dt) {
      const [l, r] = pans, sum = l.load + r.load + 0.9, want = Math.max(-0.2, Math.min(0.2, (l.load - r.load) / sum * 0.62)), h = Math.min(dt, 0.05) / 4;
      for (let i = 0; i < 4; i++) {
        speed += ((want - angle) * 21 - speed * 0.95) * h;
        angle += speed * h;
        if (Math.abs(angle) > 0.225) { angle = Math.sign(angle) * 0.225; speed *= -0.25; }
        for (const p of pans) {
          p.speed += (-p.sway * 95 - p.speed * 1.5) * h; p.sway += p.speed * h;
          p.sideSpeed += (-p.side * 95 - p.sideSpeed * 1.3 + speed * 3) * h; p.side += p.sideSpeed * h;
        }
      }
      beam.rotation.z = angle;
      for (const p of pans) p.group.rotation.set(p.sway * 0.06, 0, -angle + p.side * 0.05);
    },
    still() { return Math.abs(speed) < 0.012 && Math.abs(angle) < 0.03; },
    rest(k = 0) { angle = k; speed = 0; }
  };
  return scales;
}

/** What a round pearl of this size weighs, in the grains of the pearl trade (four to the carat, 50 mg) */
const grains = (mm) => Math.PI / 6 * mm ** 3 * 2.7 / 50;

export { jewelNacre, BOWLS, LIE, NEST, TONES, createScales, createSieves, grains, nacre };
