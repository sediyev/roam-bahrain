import * as THREE from 'three/webgpu';
import { Fn, abs, attribute, cameraPosition, clamp, color, dot, float, fract, mix, normalWorld, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, vec2, vec3 } from 'three/tsl';
import { tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';

// Pearl oysters close up: the Gulf's small one (Lorimer's mahharah, Pinctada radiata), 6 to 7 cm across, brown and scaly outside, inside
// mother-of-pearl with a dark rim "like smoked pearl". In metres; the hinge lies along x at the origin, the shell opens towards +z.

const SIZE = 0.034; // from the hinge's middle to the middle of the shell

/** How far the edge is from the beak in the direction a (rad from +z; the hinge line is straight, with a small ear on either side) */
function edge(a, rand) {
  const c = Math.cos(a), s = Math.abs(Math.sin(a));
  const body = 2.12 * Math.pow(Math.max(0, c), 0.5) * (1 - 0.16 * s) + 0.88 * Math.pow(s, 3);
  return SIZE * body * (1 + rand * 0.05);
}

/** One valve, hollow side down (y 0 is where the two meet); n sectors, m rings; seed makes its edge */
function valve(n, m, high, seed) {
  const rand = mulberry32(seed), rough = Array.from({ length: n + 1 }, () => rand() - 0.5), position = [], face = [], index = [];
  const at = (i, j, inside) => {
    const a = (i / n - 0.5) * Math.PI * 0.985, v = j / m, r = edge(a, rough[i]) * v, across = Math.sin(a) * r, down = Math.cos(a) * r;
    const lump = Math.pow(v, 0.75), dome = high * (Math.pow(Math.max(0, 1 - Math.pow(Math.abs(lump * 1.72 - 0.72), 2.3)), 0.62));
    const scale = inside ? 0 : (0.0009 * Math.abs(Math.sin(v * 21 + Math.sin(i * 1.7) * 0.7)) + 0.0006 * Math.sin(i * 2.1)) * smooth(0.15, 0.5, v);
    return [across, Math.max(inside ? 0.0001 : 0.0006, dome * (inside ? 0.86 : 1) + scale - (inside ? 0.0006 : 0)), down - 0.002];
  };
  for (const inside of [0, 1]) {
    const from = position.length / 3;
    for (let j = 0; j <= m; j++) for (let i = 0; i <= n; i++) { position.push(...at(i, j, inside)); face.push(i / n - 0.5, j / m, inside); }
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < n; i++) {
        const a = from + j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
        if (inside) index.push(a, b, c, b, d, c); else index.push(a, c, b, b, c, d);
      }
    }
  }
  // The rim closes the thickness between outside and inside
  const w = (n + 1) * (m + 1), last = m * (n + 1);
  for (let i = 0; i < n; i++) index.push(last + i, w + last + i, last + i + 1, last + i + 1, w + last + i, w + last + i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aShell', new THREE.Float32BufferAttribute(face, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

let _material = null;
function shellMaterial() {
  if (_material) return _material;
  const mat = (_material = new THREE.MeshStandardNodeMaterial({ metalness: 0, side: THREE.DoubleSide }));
  mat.name = 'Shell';
  const q = attribute('aShell', 'vec3'), a = q.x, v = q.y, inside = q.z, p = positionGeometry.xz.mul(1000 / 34).toVar();
  const cloud = tableNoise(p.mul(0.13).add(0.37)).toVar(), fine = tableNoise(p.mul(0.9)).toVar();
  const rim = smoothstep(0.76, 0.86, v.add(cloud.x.sub(0.5).mul(0.14))).toVar(); // beyond the mother-of-pearl
  const look = normalize(cameraPosition.sub(positionWorld)), facing = abs(dot(look, normalWorld)).toVar();
  mat.colorNode = Fn(() => {
    // Outside: brown and olive, paler rays from the beak, scaly rings, a little weed and lime
    const ray = smoothstep(0.55, 1.0, sin(a.mul(23.0).add(cloud.y.mul(5.0))).mul(0.5).add(0.5)).mul(smoothstep(0.25, 0.7, fine.z));
    const ring = fract(v.mul(8.0).add(cloud.x.mul(1.3)).add(tableNoise(vec2(a.mul(9.0), v.mul(1.5))).x.mul(0.9))).toVar(); // scale over scale, each darker where the next one covers it
    const out = mix(mix(color(0x53442f), color(0x6b5a3c), fine.x), color(0x564046), smoothstep(0.45, 0.7, cloud.w).mul(0.6)).toVar();
    out.assign(mix(out, color(0xa39270), ray.mul(0.6)));
    out.mulAssign(smoothstep(0.0, 0.35, ring).mul(0.5).add(smoothstep(0.75, 1.0, ring).mul(0.35)).add(0.5).mul(fine.y.mul(0.5).add(0.75)));
    out.assign(mix(out, color(0xb9b39d), smoothstep(0.56, 0.74, tableNoise(p.mul(0.4).add(3.1)).z).mul(0.55))); // lime and dried slime
    // Inside: silver with rose and green that change with the way one looks at it
    const play = fract(facing.mul(1.1).add(cloud.x.mul(1.4)).add(v.mul(0.5))).toVar();
    const lustre = mix(mix(color(0xe6e3dc), color(0xe6cdc9), smoothstep(0.05, 0.3, play)), mix(color(0xb9d8cb), color(0xd9dfe6), smoothstep(0.7, 1.0, play)), smoothstep(0.35, 0.65, play)).mul(cloud.y.mul(0.16).add(0.86)).toVar();
    lustre.mulAssign(sin(v.mul(70.0).add(cloud.z.mul(8.0))).mul(0.02).add(1.0));
    return mix(out, mix(lustre, color(0x3a2a20).mul(fine.x.mul(0.6).add(0.7)), rim), inside);
  })();
  mat.roughnessNode = mix(float(0.86), mix(float(0.12).add(fine.x.mul(0.1)), float(0.45), rim), inside);
  mat.emissiveNode = Fn(() => {
    const glow = pow(float(1).sub(facing), 2.0).mul(inside).mul(rim.oneMinus());
    return mix(vec3(0.5, 0.3, 0.32), vec3(0.24, 0.42, 0.36), smoothstep(0.35, 0.65, cloud.w)).mul(glow).mul(0.4);
  })();
  return mat;
}

let _hinge = null;
const hinge = () => (_hinge ||= new THREE.MeshStandardNodeMaterial({ color: 0x2a1c13, roughness: 0.5 }));

/** The animal in its lower valve: mantle, gills and muscle, soft and wet */
function meat(n = 84, m = 14) {
  const g = new THREE.PlaneGeometry(1, 1, n, m), at = g.attributes.position, face = new Float32Array(at.count * 2);
  for (let k = 0; k < at.count; k++) {
    const u = at.getX(k) + 0.5, v = 0.04 + (at.getY(k) + 0.5) * 0.96, a = (u - 0.5) * Math.PI * 0.86, frill = smooth(0.7, 1, v), r = edge(a, 0) * 0.8 * v * (1 + frill * (0.02 * Math.sin(u * 41 + Math.sin(u * 13) * 2) + 0.012 * Math.sin(u * 97)));
    const fold = Math.sin(v * 24 + Math.sin(u * 9)) * 0.0004 * smooth(0.35, 0.6, v) * (1 - frill), muscle = Math.exp(-((Math.sin(a) * r + 0.004) ** 2 + (Math.cos(a) * r - 0.03) ** 2) / 0.00006) * 0.0035;
    at.setXYZ(k, Math.sin(a) * r, -0.0062 + 0.0052 * Math.sqrt(Math.max(0, 1 - (v * 0.92) ** 4)) + muscle + fold + frill * 0.0012 * Math.sin(u * 60 + 1), Math.cos(a) * r + 0.001);
    face[k * 2] = u;
    face[k * 2 + 1] = v;
  }
  g.setAttribute('aFace', new THREE.BufferAttribute(face, 2));
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.22, side: THREE.DoubleSide });
  mat.name = 'Oyster';
  const q = attribute('aFace', 'vec2'), n1 = tableNoise(q.mul(vec2(2.2, 1.1))), n2 = tableNoise(q.mul(vec2(9, 4)));
  mat.colorNode = mix(mix(color(0xd9c3a2), color(0xb79a78), n1.x.mul(0.7).add(n2.y.mul(0.3))), mix(color(0x8a5a34), color(0x2d1f18), smoothstep(0.86, 0.97, q.y)), smoothstep(0.68, 0.9, q.y.add(n2.x.sub(0.5).mul(0.12))));
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Meat';
  return mesh;
}

const TONES = { white: 0xf1ece4, rose: 0xf0dcd4, cream: 0xf0e2c4, grey: 0xb9b9b8, yellow: 0xe6cd92 };
let _pearl = null;
/** A pearl; `crooked` ones are not round. It is as small as it was: 2 mm is a seed */
function pearlMesh({ kind, size, tone }, seed = 1) {
  if (!_pearl) {
    _pearl = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.17 });
    _pearl.name = 'Pearl';
    const tint = attribute('color', 'vec3'), look = normalize(cameraPosition.sub(positionWorld)), away = float(1).sub(clamp(dot(look, normalWorld), 0, 1)).toVar();
    _pearl.colorNode = tint.mul(mix(vec3(1), vec3(0.93, 0.86, 0.88), away));
    // The orient: light that comes back from under the skin
    _pearl.emissiveNode = mix(tint.mul(0.1), vec3(0.34, 0.24, 0.26), pow(away, 1.6)).mul(0.9);
  }
  const g = new THREE.SphereGeometry(size / 2000, 24, 16), at = g.attributes.position, c = new THREE.Color(TONES[tone]), rand = mulberry32(seed * 31 + 7), [p, q] = [rand() * 6, rand() * 6];
  const shade = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) {
    if (kind === 'crooked') {
      const x = at.getX(i), y = at.getY(i), z = at.getZ(i), k = 1 + 0.16 * Math.sin(x * 2400 / size + p) + 0.13 * Math.sin(z * 2000 / size + y * 1500 / size + q);
      at.setXYZ(i, x * k * 1.15, y * k * 0.82, z * k);
    }
    c.toArray(shade, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(shade, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, _pearl);
  mesh.name = 'Pearl';
  mesh.castShadow = true;
  return mesh;
}

/** An oyster that can be opened: { group, open(0 .. 1), upper, lower }. The lower valve lies hollow side up */
function createOyster({ seed = 1, fine = true } = {}) {
  const group = new THREE.Group(), [n, m] = fine ? [72, 20] : [14, 5], mat = shellMaterial();
  const upper = new THREE.Mesh(valve(n, m, 0.0105, seed), mat), lower = new THREE.Mesh(valve(n, m, 0.0135, seed), mat);
  lower.scale.y = -1;
  for (const o of [upper, lower]) { o.castShadow = o.receiveShadow = true; o.name = 'Valve'; }
  // The dark band that holds the two together
  const band = new THREE.Mesh(new THREE.CapsuleGeometry(0.0021, 0.034, 3, 8).rotateZ(Math.PI / 2), hinge());
  band.position.z = -0.0012;
  const lid = new THREE.Group();
  lid.add(upper);
  group.add(lid, lower, band);
  return { group, upper, lower, lid, open(share) { lid.rotation.x = -share * 2.0; } };
}

/** The crooked knife (mufaliqa), its handle along x and its edge towards +z, as it lies in a right hand's 'knife' pose */
function crookedKnife() {
  const group = new THREE.Group();
  const wood = new THREE.MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0 }), iron = new THREE.MeshStandardNodeMaterial({ roughness: 0.42, metalness: 0.75, side: THREE.DoubleSide });
  const grain = tableNoise(positionGeometry.zy.mul(90).add(positionGeometry.x.mul(vec2(9, 4))));
  wood.colorNode = mix(color(0x4a2f1b), color(0x7a5532), grain.x);
  iron.colorNode = mix(color(0x55504b), color(0x8f8a82), smoothstep(0.3, 0.7, tableNoise(positionGeometry.xz.mul(60)).y));
  const handle = new THREE.Mesh(new THREE.LatheGeometry([[0.0001, -0.062], [0.0085, -0.06], [0.0118, -0.045], [0.0098, -0.01], [0.0105, 0.03], [0.0086, 0.05], [0.0001, 0.051]].map(([r, y]) => new THREE.Vector2(r, y)), 14).rotateZ(-Math.PI / 2), wood);
  const outline = new THREE.Shape();
  outline.moveTo(0.044, -0.004);
  outline.bezierCurveTo(0.075, -0.007, 0.102, -0.002, 0.12, 0.018); // the back, bent over towards the edge
  outline.bezierCurveTo(0.106, 0.012, 0.084, 0.009, 0.066, 0.0095);
  outline.lineTo(0.044, 0.0045);
  const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(outline, { depth: 0.0006, bevelEnabled: true, bevelThickness: 0.0005, bevelSize: 0.0012, bevelSegments: 1, curveSegments: 10 }).rotateX(Math.PI / 2), iron);
  for (const o of [handle, blade]) { o.castShadow = o.receiveShadow = true; o.name = 'Knife'; group.add(o); }
  return group;
}

/** Many closed shells in a heap, as one mesh: places [{ x, y, z, turn, tip, seed, size }] */
function shellHeap(places, { half = false } = {}) {
  const forms = [1, 2, 3].map((seed) => [valve(16, 5, 0.0105, seed), valve(16, 5, 0.0135, seed)]), M = new THREE.Matrix4(), E = new THREE.Euler(), Q = new THREE.Quaternion(), N = new THREE.Matrix3();
  const position = [], normal = [], face = [], index = [], v = new THREE.Vector3();
  places.forEach(({ x, y, z, turn = 0, tip = 0, lean = 0, size = 1 }, k) => {
    const [up, low] = forms[k % 3];
    for (const [g, flip] of half ? [[up, 1]] : [[up, 1], [low, -1]]) {
      M.compose(v.set(x, y, z), Q.setFromEuler(E.set(tip, turn, lean, 'YXZ')), new THREE.Vector3(size, size * flip, size));
      N.getNormalMatrix(M);
      const from = position.length / 3, p = g.attributes.position, no = g.attributes.normal, f = g.attributes.aShell;
      for (let i = 0; i < p.count; i++) {
        position.push(...v.fromBufferAttribute(p, i).applyMatrix4(M).toArray());
        normal.push(...v.fromBufferAttribute(no, i).applyMatrix3(N).normalize().toArray());
        face.push(f.getX(i), f.getY(i), f.getZ(i));
      }
      const id = g.index.array;
      for (let i = 0; i < id.length; i += 3) index.push(from + id[i], from + id[i + (flip > 0 ? 1 : 2)], from + id[i + (flip > 0 ? 2 : 1)]);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aShell', new THREE.Float32BufferAttribute(face, 3));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, shellMaterial());
  mesh.name = 'Shells';
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

export { createOyster, crookedKnife, meat, pearlMesh, shellHeap };

/** For tests/studio.html?show=shells: closed, half open, open with a pearl, and a heap, at eye height */
export function demo() {
  const group = new THREE.Group();
  [0, 0.35, 0.85].forEach((o, i) => {
    const oyster = createOyster({ seed: i + 1 });
    oyster.open(o);
    if (i) oyster.lower.parent.add(meat());
    if (i === 2) { const p = pearlMesh({ kind: 'round', size: 5, tone: 'white' }); p.position.set(0.012, 0.0005, 0.045); oyster.group.add(p); }
    oyster.group.position.set(3.98 + i * 0.1, 2.6, 0);
    group.add(oyster.group);
  });
  [['seed', 2], ['crooked', 5], ['round', 5], ['great', 9.5]].forEach(([kind, size], i) => {
    const p = pearlMesh({ kind, size, tone: ['white', 'yellow', 'cream', 'rose'][i] }, i);
    p.position.set(4.02 + i * 0.02, 2.6, 0.09);
    group.add(p);
  });
  const rand = mulberry32(4);
  group.add(shellHeap(Array.from({ length: 40 }, () => { const r = Math.sqrt(rand()) * 0.13; const a = rand() * 6.28; return { x: 4.42 + Math.sin(a) * r, y: 2.6 + 0.08 * (1 - r / 0.13) * rand(), z: Math.cos(a) * r, turn: rand() * 6.28, tip: (rand() - 0.5) * 0.9, lean: (rand() - 0.5) * 0.9, size: 0.85 + rand() * 0.3 }; })));
  return { group };
}
