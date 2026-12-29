import * as THREE from 'three/webgpu';
import {
  Fn, Loop, attribute, cameraPosition, clamp, dot, float, int, length, log2, max, min, mix, normalize, positionLocal, positionWorld, sin, smoothstep, step, texture, uniform, uniformArray, uv, varying, vec2, vec3, vec4
} from 'three/tsl';
import { tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// Morning sun through a wall of windows with coloured glass. The wall is drawn once, seen from outside, into a small picture: black
// where it is solid, the colour of the glass where it lets light through. Whatever stands in the room asks this picture along the way
// of the sun which light arrives there, so that every pane falls on the cloth, on the hands and into the dust in its own colour, with
// edges that grow softer with the distance as those of the real sun do. Nothing here needs a shadow map.
//
// Metres of the room: x to the right, y up from the floor, z towards the one who looks; the wall stands at z = WALL.z.

const WALL = { z: -2.7, x0: -2.4, x1: 2.4, y0: 0, y1: 3 }, WIDE = WALL.x1 - WALL.x0, HIGH = WALL.y1 - WALL.y0;
const MAP = [1280, 800], TEXEL = WIDE / MAP[0];
const BEAM = new THREE.Vector3(0.25, -0.6745, 1).normalize();
/** The windows: their middles, half their width, sill, the beam between shutters and fanlight, and where the arch begins */
const WINDOW = { at: [-1.75, -0.6, 0.55, 1.7], half: 0.36, sill: 0.28, beam: [1.4, 1.5], spring: 1.74 };
const GLASS = { ruby: '#e0120e', cobalt: '#1238e6', emerald: '#0a9c4a', amber: '#ffa41c', clear: '#fff3dc', rose: '#ff6a5a' };
const TAU = Math.PI * 2;

/** Draws the wall as the sun sees it. shut: how the shutters of each window stand: 'open', 'slats', 'half' (one leaf of two) */
function drawWall(shut) {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = MAP;
  const c = canvas.getContext('2d', { willReadFrequently: true }), k = MAP[0] / WIDE;
  c.fillStyle = '#000';
  c.fillRect(0, 0, ...MAP);
  c.setTransform(k, 0, 0, -k, -WALL.x0 * k, MAP[1]); // (from here on in metres, y up)
  const { half, sill, beam, spring } = WINDOW, G = Object.values(GLASS);
  /** One petal between two circles, with a round end outside */
  const petal = (x, y, a, wide, r0, r1, tint) => {
    const e = wide / 2, bulge = Math.min(r1 - r0, Math.tan(e) * r1);
    c.fillStyle = tint;
    c.beginPath();
    c.moveTo(x + Math.cos(a - e * 0.8) * r0, y + Math.sin(a - e * 0.8) * r0);
    c.lineTo(x + Math.cos(a - e) * (r1 - bulge), y + Math.sin(a - e) * (r1 - bulge));
    c.quadraticCurveTo(x + Math.cos(a - e * 0.86) * r1, y + Math.sin(a - e * 0.86) * r1, x + Math.cos(a) * (r1 + bulge * 0.16), y + Math.sin(a) * (r1 + bulge * 0.16));
    c.quadraticCurveTo(x + Math.cos(a + e * 0.86) * r1, y + Math.sin(a + e * 0.86) * r1, x + Math.cos(a + e) * (r1 - bulge), y + Math.sin(a + e) * (r1 - bulge));
    c.lineTo(x + Math.cos(a + e * 0.8) * r0, y + Math.sin(a + e * 0.8) * r0);
    c.closePath();
    c.fill();
  };
  WINDOW.at.forEach((x, w) => {
    // The fanlight: a rosette of two rings of petals, and drops of clear glass between their tips
    const rings = [[7, 0.112, 0.212, [GLASS.ruby, GLASS.cobalt]], [11, 0.236, 0.332, [GLASS.amber, GLASS.emerald, GLASS.ruby, GLASS.cobalt]]];
    c.fillStyle = w % 2 ? GLASS.amber : GLASS.clear;
    c.beginPath(); c.arc(x, spring, 0.09, 0, Math.PI); c.fill();
    for (const [n, r0, r1, tints] of rings) for (let i = 0; i < n; i++) petal(x, spring, (i + 0.5) / n * Math.PI, Math.PI / n * 0.8, r0, r1, tints[(i + w) % tints.length]);
    c.fillStyle = GLASS.clear;
    for (let i = 1; i < 11; i++) { const a = i / 11 * Math.PI; c.beginPath(); c.arc(x + Math.cos(a) * 0.342, spring + Math.sin(a) * 0.342, 0.0095, 0, TAU); c.fill(); }
    // Below it a row of squares, each with a star of another colour in it
    const n = 5, y0 = beam[1] + 0.02, y1 = spring - 0.024, step0 = 2 * (half - 0.018) / n;
    for (let i = 0; i < n; i++) {
      const a = x - half + 0.018 + step0 * (i + 0.5), b = (y0 + y1) / 2, r = (y1 - y0) / 2, q = step0 / 2 - 0.007;
      c.fillStyle = G[(i * 2 + w) % 4];
      c.fillRect(a - q, b - r, 2 * q, 2 * r);
      c.fillStyle = '#000';
      c.beginPath(); for (let s = 0; s < 16; s++) { const g = s / 16 * TAU, l = s % 2 ? 0.044 : 0.066; c.lineTo(a + Math.cos(g) * l, b + Math.sin(g) * l); } c.fill();
      c.fillStyle = i % 2 ? GLASS.clear : GLASS.amber;
      c.beginPath(); for (let s = 0; s < 16; s++) { const g = s / 16 * TAU, l = s % 2 ? 0.034 : 0.054; c.lineTo(a + Math.cos(g) * l, b + Math.sin(g) * l); } c.fill();
    }
    // The shutters: two leaves of slats that let a third of the sun through, or stand open
    for (const side of [-1, 1]) {
      const open = shut[w] === 'open' || (shut[w] === 'half' && side < 0), a0 = side < 0 ? x - half + 0.012 : x + 0.012, wide = half - 0.024;
      c.fillStyle = '#fffaf0';
      if (open) c.fillRect(a0, sill + 0.03, wide, beam[0] - sill - 0.04);
      else for (let y = sill + 0.1; y < beam[0] - 0.09; y += 0.046) c.fillRect(a0 + 0.045, y, wide - 0.09, 0.015);
    }
    if (shut[w] === 'open' || shut[w] === 'half') { c.fillStyle = '#000'; for (const y of [0.55, 0.62]) c.fillRect(x - half, y, 2 * half, 0.014); for (let i = 1; i < 9; i++) c.fillRect(x - half + i * half * 2 / 9 - 0.006, sill, 0.012, 0.3); }
  });
  const map = new THREE.DataTexture(new Uint8Array(c.getImageData(0, 0, ...MAP).data.buffer), ...MAP);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  canvas.width = 0;
  return map; // (its first row is the top of the wall)
}

/** origin: where the room's own metres begin in the world */
function createWindowLight(origin, shut = ['slats', 'open', 'half', 'slats']) {
  const map = drawWall(shut), size = vec2(WIDE, HIGH), corner = vec2(WALL.x0, WALL.y0), from = vec3(origin.x, origin.y, origin.z);
  const u = {
    beam: uniform(BEAM.clone()), power: uniform(1), sun: uniform(new THREE.Color(0xffe2ba)), sky: uniform(new THREE.Color(0xcfe0f2)), time: uniform(0), smoke: uniform(1), soft: uniform(0)
  };
  const here = positionWorld.sub(from), seen = (p, lod) => { const at = p.sub(corner).div(size); return texture(map, vec2(at.x, at.y.oneMinus())).level(lod).rgb; };
  /** What the sun looks like from a place q of the room: a colour, 0 behind the wall. blur: more levels of softness; taps: 1 or 4 */
  const paneAt = (q, { blur = 0, taps = 4 } = {}) => {
    const s = q.z.sub(WALL.z).div(u.beam.z).max(0), hit = q.xy.sub(u.beam.xy.mul(s)), wide = s.mul(0.0095).add(0.002);
    const lod = log2(wide.div(TEXEL).max(1)).add(blur).add(u.soft);
    if (taps === 1) return seen(hit, lod);
    const o = wide.mul(0.3);
    return seen(hit.add(vec2(o, o.mul(0.4))), lod.sub(0.8).max(0)).add(seen(hit.sub(vec2(o, o.mul(0.4))), lod.sub(0.8).max(0))).add(seen(hit.add(vec2(o.mul(-0.4), o)), lod.sub(0.8).max(0))).add(seen(hit.add(vec2(o.mul(0.4), o.negate())), lod.sub(0.8).max(0))).mul(0.25);
  };
  /** The wall with its windows as one sees it from q in the direction r: for what mirrors it */
  const wallSeen = (q, r, lod = 0) => {
    const t = float(WALL.z).sub(q.z).div(r.z.min(-0.001)), hit = q.xy.add(r.xy.mul(t)), at = hit.sub(corner).div(size);
    const inside = step(0, at.x).mul(step(at.x, 1)).mul(step(0, at.y)).mul(step(at.y, 1)).mul(step(r.z, -0.02));
    return seen(hit, lod).mul(inside);
  };

  // What the hands and arms keep the sun from, on phones: rods with round ends, [x, y, z, radius] at both of them
  const RODS = 10, rodA = uniformArray(Array.from({ length: RODS }, () => new THREE.Vector4(0, -9, 0, 0.01)), 'vec4'), rodB = uniformArray(Array.from({ length: RODS }, () => new THREE.Vector4(0, -9, 0, 0.01)), 'vec4');
  const rodShade = Fn(([q]) => {
    const light = float(1).toVar(), l = u.beam.negate();
    Loop({ start: int(0), end: int(RODS), type: 'int' }, ({ i }) => {
      const a = rodA.element(i), b = rodB.element(i), pa = a.xyz.sub(q).toVar(), pb = b.xyz.sub(q).toVar();
      const fa = pa.sub(l.mul(dot(pa, l))).toVar(), ab = pb.sub(l.mul(dot(pb, l))).sub(fa).toVar(), t = clamp(dot(fa, ab).negate().div(dot(ab, ab).add(1e-7)), 0, 1).toVar();
      const miss = length(fa.add(ab.mul(t))), along = dot(mix(pa, pb, t), l), soft = along.max(0).mul(0.014).add(0.0022), r = mix(a.w, b.w, t);
      light.mulAssign(mix(float(1), smoothstep(r.sub(soft), r.add(soft.mul(0.6)), miss), step(0.001, along)));
    });
    return light;
  });
  /** ...and how much of the open room, on everything: how close they lie over a place that looks up */
  const rodOpen = Fn(([q]) => {
    const open = float(1).toVar();
    Loop({ start: int(0), end: int(RODS), type: 'int' }, ({ i }) => {
      const a = rodA.element(i), b = rodB.element(i), pa = a.xyz.sub(q).toVar(), ab = b.xyz.sub(a.xyz).toVar(), t = clamp(dot(pa, ab).negate().div(dot(ab, ab).add(1e-7)), 0, 1).toVar();
      const v = pa.add(ab.mul(t)).toVar(), r = mix(a.w, b.w, t), d = length(v).max(r.mul(0.7)).toVar();
      open.mulAssign(r.div(d).mul(max(0, v.y.div(d).mul(0.7).add(0.3))).mul(0.62).oneMinus());
    });
    return open;
  });

  const make = (node, shadows) => {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.position.copy(origin).addScaledVector(BEAM, -4);
    light.target.position.copy(origin);
    light.colorNode = node;
    if (shadows) {
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      light.shadow.radius = 2.4;
    }
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
    return light;
  };
  const STRONG = 9, own = u.sun.mul(u.power).mul(STRONG);
  const sun = make(own.mul(paneAt(here)), !PHONE), shaded = PHONE ? make(own.mul(paneAt(here)).mul(rodShade(here))) : sun;
  return {
    map, origin, u, here, paneAt, wallSeen, seen, rodShade, rodOpen, sun, shaded,
    /** the light for a material whose shadows are painted: lit (0 .. 1) */
    painted: (lit) => (PHONE ? make(own.mul(paneAt(here)).mul(varying(lit))) : sun),
    /** rods: [[a, ra, b, rb] ...], in the metres of the room */
    shade(rods) {
      for (let i = 0; i < RODS; i++) {
        const r = rods[i];
        if (r) { rodA.array[i].set(r[0].x, r[0].y, r[0].z, r[1]); rodB.array[i].set(r[2].x, r[2].y, r[2].z, r[3]); } else { rodA.array[i].set(0, -9, 0, 0.01); rodB.array[i].set(0, -9, 0, 0.01); }
      }
    },
    /** What the shadow map covers: a ball round `at` (computers only) */
    frame(at, r) {
      if (PHONE) return;
      const c = sun.shadow.camera;
      sun.target.position.copy(origin).add(at);
      sun.position.copy(sun.target.position).addScaledVector(BEAM, -4);
      sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
      if (c.right === r) return;
      Object.assign(c, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 7 });
      c.updateProjectionMatrix();
      sun.shadow.normalBias = r * 0.0016;
      sun.shadow.bias = -0.00012 * r;
    },
    dispose() { map.dispose(); if (!PHONE) sun.shadow.map?.dispose?.(); }
  };
}

/**
 * The beams, where the smoke of the incense hangs in the room: a few upright squares, each adding the light between itself and the one
 * behind it, so that who stands in front of one is not veiled by what lies behind him. And dust that lights up in the colour it drifts through
 */
function createBeams(light, planes = [-1.62, -0.66, 0.3]) {
  const { u, paneAt, here, origin } = light, STEPS = PHONE ? 7 : 16, group = new THREE.Group(), position = [], back = [], index = [];
  planes.forEach((z, i) => {
    const far = i ? planes[i - 1] : WALL.z + 0.02, k = position.length / 3;
    for (const [x, y] of [[-2.4, 0.01], [2.4, 0.01], [2.4, 2.95], [-2.4, 2.95]]) { position.push(x, y, z); back.push(far); }
    index.push(k, k + 1, k + 2, k, k + 2, k + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aBack', new THREE.Float32BufferAttribute(back, 1));
  g.setIndex(index);
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide }), far = attribute('aBack', 'float');
  mat.colorNode = Fn(() => {
    const eye = cameraPosition.sub(vec3(origin.x, origin.y, origin.z)), p = here.toVar(), d = normalize(p.sub(eye)).toVar();
    // to the next square behind, but not through the floor or a wall
    const reach = far.sub(p.z).div(d.z.min(-0.02)).toVar(); // (soft enough that the steps along the way do not show; no grain is needed to hide them)
    reach.assign(min(reach, p.y.div(d.y.negate().max(0.0001))).min(3.2));
    const seg = reach.div(STEPS).toVar(), sum = vec3(0).toVar();
    Loop({ start: int(0), end: int(STEPS), type: 'int' }, ({ i }) => {
      const q = p.add(d.mul(float(i).add(0.5).mul(seg))).toVar();
      const smoke = tableNoise(vec2(q.x.mul(0.9).add(u.time.mul(0.012)), q.y.mul(1.3).add(q.z.mul(0.8)).sub(u.time.mul(0.02)))).x.mul(1.3).add(0.25);
      sum.addAssign(paneAt(q, { blur: PHONE ? 2.3 : 1.5, taps: 1 }).mul(smoke));
    });
    // Smoke scatters forward: the beams are brighter where one looks up towards the sun
    const ahead = dot(d, u.beam.negate()).max(0);
    return vec4(sum.mul(seg).mul(u.sun).mul(u.power).mul(u.smoke).mul(ahead.pow(3).mul(0.62).add(0.12)), 1);
  })();
  const beams = new THREE.Mesh(g, mat);
  beams.name = 'Beams';
  beams.renderOrder = 6;
  beams.frustumCulled = false;

  const rand = mulberry32(12), n = PHONE ? 130 : 260, at = [], quad = [], seed = [], tri = [];
  for (let i = 0; i < n; i++) {
    const c = [-1.4 + rand() * 2.9, 0.1 + rand() * 2.2, WALL.z + 0.2 + rand() * 2.9], own = rand();
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { at.push(...c); quad.push(x, y); seed.push(own); }
    tri.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  }
  const d = new THREE.BufferGeometry();
  d.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  d.setAttribute('uv', new THREE.Float32BufferAttribute(quad, 2));
  d.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  d.setIndex(tri);
  const dust = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }), s = attribute('aSeed', 'float');
  const drift = vec3(sin(u.time.mul(0.13).add(s.mul(40))), sin(u.time.mul(0.09).add(s.mul(90))).mul(0.7), sin(u.time.mul(0.11).add(s.mul(70)))).mul(0.09), middle = positionLocal.add(drift).toVar();
  const eye = normalize(cameraPosition.sub(vec3(origin.x, origin.y, origin.z)).sub(middle)).toVar(), right = normalize(vec3(eye.z, 0, eye.x.negate())), up = eye.cross(right);
  dust.positionNode = middle.add(right.mul(uv().x).add(up.mul(uv().y)).mul(s.mul(0.0011).add(0.0007)));
  const glow = varying(paneAt(middle, { taps: 1 }).mul(sin(u.time.mul(s.mul(1.4).add(0.6)).add(s.mul(200))).mul(0.45).add(0.6)));
  dust.colorNode = vec4(glow.mul(u.sun).mul(u.power).mul(length(uv()).oneMinus().max(0)).mul(3.2), 1);
  const motes = new THREE.Mesh(d, dust);
  motes.name = 'Dust';
  motes.renderOrder = 7;
  motes.frustumCulled = false;
  group.add(beams, motes);
  return { group, beams, motes };
}

// The same glass as a lens sees it that looks at something right before it: every pane is a round disc of its own colour, brighter at the
// edge, and the discs lie over one another where the panes were near. Light, so more than 1 is allowed; one window, repeated beside itself
const APART = 1.15, SEEN = { y0: 0.55, y1: 2.35, w: 256, h: 400 };
function drawBlur() {
  const { half, sill, beam, spring } = WINDOW, { y0, y1, w, h } = SEEN, light = new Float32Array(w * h * 3), kx = w / APART, ky = h / (y1 - y0), out = new Uint16Array(w * h * 4);
  const RUBY = [0.86, 0.022, 0.014], COBALT = [0.03, 0.085, 0.92], EMERALD = [0.012, 0.4, 0.13], AMBER = [1, 0.4, 0.03], CLEAR = [0.95, 0.86, 0.68];
  /** x and y from the middle of the window, in metres; the disc has the radius r */
  const disc = (x, y, r, tint, k) => {
    const cx = (x + APART / 2) * kx, cy = (y - y0) * ky, rx = r * kx;
    for (let j = Math.max(0, Math.floor(cy - rx - 2)); j <= Math.min(h - 1, cy + rx + 2); j++) for (let i = Math.floor(cx - rx - 2); i <= cx + rx + 2; i++) {
      const d = Math.hypot(i + 0.5 - cx, (j + 0.5 - cy) * kx / ky), on = Math.min(1, Math.max(0, (rx - d) / 2.6 + 0.5)) * (0.86 + 0.34 * Math.min(1, d / rx) ** 4) * k, o = (j * w + ((i % w) + w) % w) * 3;
      if (on > 0) for (let c = 0; c < 3; c++) light[o + c] += tint[c] * on;
    }
  };
  disc(0, spring + 0.034, 0.058, AMBER, 0.55); disc(-0.044, spring + 0.022, 0.044, AMBER, 0.4); disc(0.044, spring + 0.022, 0.044, AMBER, 0.4);
  for (const [n, r0, r1, tints] of [[7, 0.142, 0.184, [COBALT, RUBY]], [11, 0.262, 0.31, [EMERALD, RUBY, COBALT, AMBER]]]) for (let i = 0; i < n; i++) {
    const a = (i + 0.5) / n * Math.PI, uneven = 0.85 + 0.3 * Math.abs(Math.sin(i * 7.3 + n));
    for (const [q, r, k] of n === 7 ? [[0, 0.036, 0.34], [0.5, 0.04, 0.34], [1, 0.043, 0.4]] : [[0, 0.04, 0.34], [0.5, 0.044, 0.34], [1, 0.048, 0.42]]) disc(Math.cos(a) * (r0 + (r1 - r0) * q), spring + Math.sin(a) * (r0 + (r1 - r0) * q), r, tints[i % tints.length], k * uneven);
  }
  for (let i = 1; i < 11; i++) { const a = i / 11 * Math.PI; disc(Math.cos(a) * 0.35, spring + Math.sin(a) * 0.35, 0.024, CLEAR, 0.2); }
  for (let i = 0; i < 5; i++) { const x = (i - 2) * 0.137, y = (beam[1] + spring) / 2; for (const [dx, dy] of [[-0.03, -0.055], [0.03, -0.055], [-0.03, 0.055], [0.03, 0.055]]) disc(x + dx, y + dy, 0.042, i % 2 ? EMERALD : COBALT, 0.24); disc(x, y, 0.038, i % 2 ? CLEAR : AMBER, 0.42); }
  // Below the beam the shutters stand open: the pale morning over the water, with soft edges
  const soft = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i + 0.5) / kx - APART / 2, y = y0 + (j + 0.5) / ky, on = soft(half + 0.02, half - 0.05, Math.abs(x)) * soft(sill, sill + 0.07, y) * soft(beam[0] + 0.03, beam[0] - 0.04, y) * 0.8 * (1 - 0.35 * soft(0.05, 0.0, Math.abs(y - 0.62))), o = j * w + i;
    const wall = 0.05 + 0.035 * soft(0.55, 0.3, Math.hypot(x, y - spring)), q = [wall * 1.15, wall * 0.72, wall * 0.47], up = soft(0.75, 1.25, y), sky = [0.42 + 0.62 * up, 0.62 + 0.34 * up, 0.62 + 0.2 * up];
    for (let c = 0; c < 3; c++) out[o * 4 + c] = THREE.DataUtils.toHalfFloat(light[o * 3 + c] + q[c] + sky[c] * on);
    out[o * 4 + 3] = 15360;
  }
  const map = new THREE.DataTexture(out, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  map.wrapS = THREE.RepeatWrapping;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

/**
 * What stands behind something held so close to the eye that the room is a blur. A square behind the thing, turned to the camera:
 * { mesh, seen (0 .. 1), behind(at, camera, x, y, wide) }: x, y where on the wall the middle of the picture lies, wide: metres of it from side to side
 */
function createBlur(light) {
  const { u } = light, map = drawBlur(), seen = uniform(0), middle = uniform(new THREE.Vector2(WINDOW.at[1], WINDOW.spring)), span = uniform(1), mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  mat.name = 'Blur';
  mat.colorNode = Fn(() => {
    const at = uv().sub(0.5).mul(span).add(middle).toVar(), low = smoothstep(1.7, 0.9, at.y);
    const glass = texture(map, vec2(at.x.sub(WINDOW.at[1]).div(APART).add(0.5), at.y.sub(SEEN.y0).div(SEEN.y1 - SEEN.y0).clamp(0.002, 0.998))).rgb;
    // The smoke of the incense between, lit by what comes through
    const smoke = texture(light.map, vec2(at.x.sub(WALL.x0).div(WIDE), at.y.sub(WALL.y0).div(HIGH).oneMinus())).level(5.6).rgb.mul(0.3);
    return glass.mul(low.mul(0.35).oneMinus()).add(smoke).mul(u.power);
  })();
  mat.opacityNode = seen;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.name = 'Blur';
  mesh.renderOrder = 8;
  mesh.frustumCulled = false;
  return {
    mesh, seen, map,
    behind(at, camera, x, y, wide, far = 0.16) {
      mesh.visible = seen.value > 0.002;
      const d = camera.position.distanceTo(at) + far, big = 2 * Math.tan(camera.fov * Math.PI / 360) * d;
      mesh.quaternion.copy(camera.quaternion);
      mesh.position.set(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(d).add(camera.position).sub(light.origin);
      mesh.scale.setScalar(big * Math.max(1, camera.aspect) * 1.3);
      middle.value.set(x, y);
      span.value = wide * mesh.scale.x / (big * camera.aspect);
    }
  };
}

export { BEAM, GLASS, WALL, WINDOW, createBeams, createBlur, createWindowLight };
