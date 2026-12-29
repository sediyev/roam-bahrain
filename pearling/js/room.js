import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, atan, attribute, cameraPosition, color, dot, float, floor, fract, fwidth, length, lights, mat4, max, min, mix, normalWorld, positionLocal, positionWorld, sin, smoothstep, step, uniform, uv, varying, vec2, vec3, vec4
} from 'three/tsl';
import { KIND, Masonry, look, lerp } from './engine/shapes.js';
import { bumpNormal, filteredPulse, hash2D, tableNoise } from './engine/shading.js';
import { mulberry32 } from './engine/random.js';
import { PHONE } from './stage.js';

// The pearl merchant's room in the evening: one oil lamp, carpets, cushions, his chest with the pearls on a red cloth, scales and
// sieves, and the cloth under which the price is agreed. What stands here is a guess from Lorimer, from the chests, brass and
// weaving that have come down from the Gulf of those years, and from houses of the time that still stand.
//
// The room lies in its own coordinates: `a` metres across it (to the left as seen from the lane), `o` towards the lane (0 is the
// front, -2 the back) and `y` over its floor. All of it is one mesh with one material. No light here throws shadows: how much of the
// lamp and of the evening reaches each corner is worked out once and painted into the vertices, for computers and phones alike.

const MORE = { carpet: 20, pearl: 21, nails: 22, woven: 23, page: 24, ceiling: 25, carved: 26 }; // kinds of surface only this material knows
const LAMP = [0.1, 1.15, -1.12]; // [a, y, o] of the flame
const WIDE = 1.14, DEEP = 1.98, HIGH = 2.03;
const TAU = Math.PI * 2;

/** What the men and the chest keep the light from: balls [a, y, o, radius] */
const BODIES = [
  [0.58, 0.24, -0.4, 0.2], [0.58, 0.42, -0.4, 0.19], [0.56, 0.76, -0.41, 0.12], [0.44, 0.12, -0.48, 0.2], [0.68, 0.1, -0.28, 0.16],
  [-0.36, 0.24, -1.02, 0.2], [-0.36, 0.42, -1.01, 0.2], [-0.34, 0.76, -0.99, 0.12], [-0.22, 0.12, -0.92, 0.2], [-0.44, 0.1, -0.86, 0.16]
];
const CHEST = { a: [-0.91, -0.01], o: [-0.59, -0.11], y: [0, 0.33] };

/** How much of the evening (0 .. 1) and of the lamp (0 .. 1) arrives at a point that looks along n; both in the room's coordinates */
function lightAt([a, y, o], [na, ny, no]) {
  // The evening comes in from the lane: less of it further in, and into corners
  let sky = lerp(0.17, 1, Math.min(1, Math.max(0, (o + 2) / 2.5)) ** 1.5) * (0.62 + 0.38 * no);
  const corner = (d, n) => { sky *= 1 - 0.5 * Math.exp(-Math.max(0, d) / 0.22) * (1 - Math.abs(n)); };
  if (o < 0) { corner(WIDE - Math.abs(a), na); corner(HIGH - y, ny); corner(y, ny); corner(o + DEEP, no); }
  for (const [ba, by, bo, r] of BODIES) {
    const d = [ba - a, by - y, bo - o], l = Math.max(r * 0.9, Math.hypot(...d)), c = (d[0] * na + d[1] * ny + d[2] * no) / l;
    sky *= 1 - 0.8 * Math.max(0, 0.25 + 0.75 * c) * (r / l) ** 2;
  }
  // The lamp: a small flame, so its shadows have soft edges that grow with the way behind what throws them
  const f = [LAMP[0] - a, LAMP[1] - y, LAMP[2] - o], far = Math.hypot(...f), w = f.map((v) => v / far);
  let lamp = 1;
  for (const [ba, by, bo, r] of BODIES) {
    const b = [ba - a, by - y, bo - o], t = b[0] * w[0] + b[1] * w[1] + b[2] * w[2];
    if (t < r * 0.5 || t > far) continue;
    const miss = Math.sqrt(Math.max(0, b[0] ** 2 + b[1] ** 2 + b[2] ** 2 - t * t)), soft = 0.03 + 0.1 * t;
    lamp *= Math.min(1, Math.max(0.06, (miss - r * 0.86) / soft + 0.5));
  }
  lamp *= 1 - 0.4 * Math.min(1, Math.max(0, (w[1] - 0.86) / 0.12)); // (below its own bowl)
  // ...and behind the chest
  if (y < CHEST.y[1] - 0.005 || a < CHEST.a[0] || a > CHEST.a[1] || o < CHEST.o[0] || o > CHEST.o[1]) {
    let into = 0, out = 1;
    [[a, w[0], CHEST.a], [y, w[1], CHEST.y], [o, w[2], CHEST.o]].forEach(([p, d, [lo, hi]]) => {
      if (Math.abs(d) < 1e-5) { if (p < lo || p > hi) out = -1; return; }
      const t0 = (lo - p) / d / far, t1 = (hi - p) / d / far;
      into = Math.max(into, Math.min(t0, t1)); out = Math.min(out, Math.max(t0, t1));
    });
    if (out - into > 0.012) lamp *= 0.12;
  }
  return [sky, lamp];
}

/** The material of all that is in the room, lit by the evening that comes in at the front (hemi) and the lamp */
function roomMaterial({ hemi, lamp }) {
  const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  mat.name = 'Room';
  const tint = attribute('aTint', 'vec4'), face = attribute('aFace', 'vec2'), more = attribute('aKind', 'vec4');
  const sky = more.z, lit = tint.w;

  const paint = Fn(() => {
    const at = face.toVar(), kind = more.x.mul(255).toVar(), extra = more.y.toVar(), base = tint.rgb.toVar(), c = vec3(base).toVar();
    const px = max(fwidth(at), vec2(1e-5)).toVar(), wide = max(px.x, px.y).toVar(), p = positionWorld;
    const grain = tableNoise(at.mul(2.3).add(p.y.mul(1.7))).toVar(), fine = tableNoise(at.mul(19.0)).toVar();
    const rough = float(0.9).toVar(), metal = float(0).toVar(), relief = float(0).toVar(), glow = float(0).toVar();
    const is = (k) => kind.lessThan(k + 0.5), edge = (d) => smoothstep(wide.mul(0.75), wide.mul(-0.75), d); // 1 where d (m) is below 0

    If(is(KIND.plaster), () => {
      // Lime and gypsum smoothed by hand, sooty over the lamp
      c.mulAssign(grain.x.sub(0.5).mul(0.16).add(tableNoise(at.mul(0.8)).y.sub(0.5).mul(0.3)).add(fine.y.sub(0.5).mul(0.05)).add(1));
      relief.assign(grain.x.mul(0.005).add(grain.y.mul(0.003)).add(fine.x.mul(0.0004)));
      rough.assign(0.86);
    }).ElseIf(is(KIND.wood), () => {
      const board = floor(at.x), gap = filteredPulse(fract(at.x), 0, 0.03, px.x);
      const vein = tableNoise(vec2(at.x.mul(7).add(board.mul(3.7)), at.y.mul(1.1))).x.sub(0.5).add(tableNoise(vec2(at.x.mul(29), at.y.mul(3.1))).y.sub(0.5).mul(0.6)).toVar();
      c.mulAssign(vein.mul(0.55).add(hash2D(vec2(board, 5)).sub(0.5).mul(0.18)).add(1).mul(gap.mul(0.7).oneMinus()));
      relief.assign(gap.mul(-0.001).add(vein.mul(0.0006)));
      rough.assign(mix(float(0.42), float(0.8), extra));
    }).ElseIf(is(KIND.rope), () => {
      const twist = abs(fract(at.x.mul(2).add(at.y.mul(40))).sub(0.5)).mul(2);
      c.mulAssign(twist.mul(0.4).add(0.65));
    }).ElseIf(is(KIND.cloth), () => {
      // extra: how much sheen a cloth has (silk and fine wool 1, cotton 0)
      const thread = abs(fract(at.x.mul(520)).sub(0.5)).add(abs(fract(at.y.mul(520)).sub(0.5))).sub(0.5).mul(smoothstep(0.6, 0.2, wide.mul(520))).mul(0.25);
      c.mulAssign(thread.add(grain.x.sub(0.5).mul(0.14)).add(1));
      relief.assign(grain.y.mul(0.002).add(tableNoise(at.mul(9)).x.mul(0.0016)));
      rough.assign(mix(float(0.95), float(0.6), extra));
    }).ElseIf(is(KIND.metal), () => {
      const worn = tableNoise(vec2(p.x.add(p.z), p.y).mul(34)).toVar(), dull = extra.mul(worn.x.mul(0.7).add(worn.y.mul(0.5))).toVar();
      c.assign(mix(base, base.mul(color(0x7a5a38)), dull));
      relief.assign(worn.z.mul(0.0004));
      rough.assign(mix(float(0.24), float(0.6), dull));
      metal.assign(0.92);
      c.mulAssign(smoothstep(-0.7, 0.75, normalWorld.y.add(worn.x.sub(0.5).mul(0.25))).mul(0.9).add(0.16)); // (it mirrors a dark floor)
    }).ElseIf(is(KIND.plain), () => {
      c.mulAssign(fine.x.sub(0.5).mul(0.25).add(1));
      rough.assign(mix(float(0.9), float(0.3), extra));
    }).ElseIf(is(KIND.flame), () => {
      c.assign(vec3(0));
      glow.assign(extra.mul(12));
    }).ElseIf(is(MORE.carpet), () => {
      // A knotted carpet, drawn from its middle outwards: at in metres from there, half its size in the spare bytes, the field in the tint
      const half = vec2(more.w, extra).mul(2.0).toVar(), q = abs(at).toVar(), d = half.sub(q).toVar(), rim = min(d.x, d.y).toVar();
      const along = d.x.lessThan(d.y).select(at.y, at.x).toVar(), red = base, navy = color(0x1d2a49), cream = color(0xc9ad7c), gold = color(0x9a6428), green = color(0x36402c);
      // A flower with n petals round the origin of a cell
      const flower = (v, r, n) => { const l = length(v), a = atan(v.y, v.x); return l.sub(sin(a.mul(n)).mul(0.24).add(0.76).mul(r)); };
      // The field: small flowers on a lattice, then a lobed medallion with another inside it
      const cell = vec2(0.105, 0.115), row = floor(at.y.div(cell.y)), f = vec2(at.x.add(fract(row.mul(0.5)).mul(cell.x)), at.y).toVar(), i = floor(f.div(cell)), v = f.sub(i.add(0.5).mul(cell)).toVar(), who = hash2D(i);
      c.assign(red);
      c.assign(mix(c, mix(gold, green, step(0.5, who)), edge(abs(abs(v.x).add(abs(v.y)).sub(0.049)).sub(0.0035))));
      c.assign(mix(c, mix(cream, navy, step(0.62, who)), edge(flower(v, 0.026, 6))));
      c.assign(mix(c, red, edge(length(v).sub(0.007))));
      const big = step(0.5, half.x), m = half.mul(vec2(0.5, 0.56)).toVar(), l = length(at.div(m)).toVar(), lobes = sin(atan(at.y.div(m.y), at.x.div(m.x)).mul(16)).mul(0.035).toVar(), size = min(m.x, m.y);
      const inside = l.add(lobes).sub(1).mul(size).add(big.oneMinus()).toVar();
      const spandrel = float(1.02).sub(length(d.sub(0.17).max(0).div(half.mul(0.62)))).add(lobes).mul(size.mul(-0.8)).add(big.oneMinus()).toVar(); // the corners
      const ground = mix(c, mix(navy, mix(cream, gold, step(0.5, who)), edge(flower(v, 0.024, 5)).mul(0.8)), max(edge(inside), edge(spandrel)));
      c.assign(mix(ground, cream, max(edge(abs(inside).sub(0.006)), edge(abs(spandrel).sub(0.006)))));
      const core = l.sub(0.46).add(lobes).mul(size).add(big.oneMinus()).toVar();
      c.assign(mix(c, mix(red.mul(1.15), cream, edge(flower(v, 0.03, 8))), edge(core)));
      c.assign(mix(c, gold, edge(abs(core).sub(0.005))));
      // The border: guard stripes, and between them big flowers on dark blue
      If(rim.lessThan(0.17), () => {
        const s = fract(along.div(0.13)).sub(0.5).mul(0.13), w = vec2(s, rim.sub(0.096)).toVar(), b = vec3(navy).toVar();
        b.assign(mix(b, red.mul(1.2), edge(flower(w, 0.042, 8))));
        b.assign(mix(b, cream, edge(abs(flower(w, 0.033, 8)).sub(0.004))));
        b.assign(mix(b, gold, edge(length(w).sub(0.011))));
        const z = abs(fract(along.div(0.13).add(0.5)).sub(0.5)).mul(0.13);
        b.assign(mix(b, gold, edge(z.add(abs(w.y).mul(0.6)).sub(0.016))));
        const tooth = abs(fract(along.div(0.034)).sub(0.5)).mul(0.034).sub(0.0085), guard = max(edge(abs(rim.sub(0.154)).sub(0.011)), edge(abs(rim.sub(0.036)).sub(0.011)));
        b.assign(mix(b, mix(cream, red.mul(0.8), edge(tooth)), guard));
        b.assign(mix(b, red.mul(0.55), edge(rim.sub(0.02))));
        c.assign(b);
      });
      const pile = tableNoise(at.mul(150)).toVar(), near = smoothstep(0.006, 0.0015, wide);
      c.mulAssign(tableNoise(vec2(at.x.mul(0.9), at.y.mul(7))).x.sub(0.5).mul(0.3).add(grain.w.sub(0.5).mul(0.25)).add(pile.x.sub(0.5).mul(near).mul(0.4)).add(0.95)); // no two dyeings are alike
      relief.assign(grain.x.mul(0.006).add(pile.y.mul(near).mul(0.0009)));
      rough.assign(0.96);
    }).ElseIf(is(MORE.pearl), () => {
      const view = cameraPosition.sub(p).normalize(), n = dot(normalWorld, view).abs().toVar();
      c.assign(mix(base, mix(color(0xf6c8c0), color(0xb8d8d0), smoothstep(0.2, 0.7, n)), n.oneMinus().mul(0.45)).mul(smoothstep(-0.75, 0.6, normalWorld.y).mul(0.62).add(0.38)));
      glow.assign(n.pow(3).mul(0.05).add(dot(normalWorld, view.add(vec3(0, 1.1, 0)).normalize()).abs().pow(26).mul(0.75))); // (a drop of light on each, however small)
      rough.assign(0.2);
    }).ElseIf(is(MORE.nails), () => {
      // A row of brass nails on dark wood: at.x counts them, at.y is -1 .. 1 across the row
      const v = vec2(fract(at.x).sub(0.5).mul(2), at.y).toVar(), l = length(v).toVar(), blur = max(px.x.mul(2), px.y).mul(0.75);
      const dome = smoothstep(float(0.72).add(blur), float(0.72).sub(blur), l).toVar();
      c.assign(mix(base.mul(0.55), color(0xd8a04c), dome));
      relief.assign(l.mul(l).oneMinus().max(0).mul(dome).mul(0.0035));
      metal.assign(dome.mul(0.85));
      rough.assign(mix(float(0.6), float(0.26), dome));
    }).ElseIf(is(MORE.woven), () => {
      // Bedouin weaving: bands of red, black and white, some with a row of triangles. at.y runs across the bands, 0 .. 1
      // Broad red bands, between them narrow ones: dark with white lines, and one with a row of small figures
      const t = at.y.mul(5).add(extra.mul(3)).toVar(), g = fract(t).toVar(), who = hash2D(vec2(floor(t), 3)).toVar(), black = color(0x17110f), white = color(0xa8946f), lines = (lo, hi) => filteredPulse(g, lo, hi, px.y.mul(5));
      const s = abs(fract(at.x.mul(26)).sub(0.5)).mul(2).toVar(), seen = smoothstep(0.7, 0.2, px.x.mul(26)), v = abs(g.sub(0.5).div(0.085)).toVar(), blur = max(px.y.mul(5 / 0.085), px.x.mul(52)).max(0.02);
      const figure = mix(float(0.45), smoothstep(blur.negate(), blur, s.sub(who.greaterThan(0.5).select(v, float(1).sub(v)))), seen);
      c.assign(mix(base, base.mul(vec3(1.35, 0.62, 0.4)), step(0.62, who).mul(lines(0.0, 0.16))));
      c.assign(mix(c, black, max(lines(0.2, 0.34), lines(0.66, 0.8))));
      c.assign(mix(c, white, max(max(lines(0.25, 0.265), lines(0.285, 0.3)), max(lines(0.7, 0.715), lines(0.745, 0.76))).mul(0.85)));
      c.assign(mix(c, mix(black, white, figure), lines(0.41, 0.59)));
      c.assign(mix(c, white, max(lines(0.385, 0.4), lines(0.6, 0.615)).mul(0.9)));
      const cord = abs(fract(at.x.mul(90)).sub(0.5)).mul(2).mul(smoothstep(0.7, 0.2, px.x.mul(90)));
      c.mulAssign(cord.mul(0.22).add(0.72).add(grain.x.sub(0.5).mul(0.3)).add(fine.y.sub(0.5).mul(0.2)));
      relief.assign(cord.mul(0.0008).add(grain.x.mul(0.004)));
    }).ElseIf(is(MORE.page), () => {
      // Paper with lines of writing; at in metres over the page
      const line = fract(at.y.mul(84)).toVar(), pen = smoothstep(0.45, 0.62, tableNoise(vec2(at.x.mul(330), floor(at.y.mul(84)).mul(7.3))).x).mul(filteredPulse(line, 0.38, 0.62, px.y.mul(84)));
      const body = step(0.012, at.x).mul(step(0.012, at.y)).mul(step(at.x, extra.sub(0.012)));
      c.assign(mix(base.mul(grain.x.mul(0.2).add(0.85)), color(0x2b1a10), pen.mul(body).mul(0.8)));
    }).ElseIf(kind.greaterThan(MORE.carved - 0.5), () => {
      // Gypsum cut with a knife while it is soft: eight-pointed stars and crosses between two ribs; at counts the repeats, extra: how deep
      const q = abs(fract(at).sub(0.5)).toVar(), blur = wide.mul(1.2).max(0.012), star = min(max(q.x, q.y), q.x.add(q.y).mul(0.7637)).toVar(), k = vec2(0.5).sub(q), cross = max(min(k.x, k.y), max(k.x, k.y).sub(0.2)).toVar();
      const rib = max(smoothstep(blur, 0, abs(star.sub(0.3)).sub(0.028)), smoothstep(blur, 0, abs(cross.sub(0.05)).sub(0.014))).toVar(), core = smoothstep(blur, blur.negate(), length(q).sub(0.12).sub(sin(atan(q.y, q.x).mul(8)).mul(0.02)));
      const up = max(rib, core.mul(0.8)).toVar(), seen = smoothstep(0.5, 0.2, wide);
      c.mulAssign(mix(float(0.8), up.mul(0.5).add(0.5), seen).mul(grain.x.mul(0.16).add(0.92)));
      relief.assign(up.mul(seen).mul(extra).mul(0.02).add(fine.x.mul(0.0006)));
    }).Else(() => {
      // Mats of split palm over the poles of the ceiling
      const s = at.mul(26).toVar(), k = floor(s), over = step(0.5, fract(k.x.add(k.y).mul(0.5))), q = abs(fract(s).sub(0.5)).mul(2), seen = smoothstep(0.5, 0.15, wide.mul(26));
      const hump = mix(q.x, q.y, over);
      c.mulAssign(mix(float(0.86), hash2D(k).sub(0.5).mul(0.4).add(1).sub(hump.mul(hump).mul(0.45)), seen));
      relief.assign(hump.mul(seen).mul(-0.002));
    });
    return mat4(vec4(c, rough), vec4(metal, relief, glow, 0), vec4(0), vec4(0));
  })().toVar(), traits = paint.element(1);

  mat.colorNode = paint.element(0).xyz;
  mat.roughnessNode = paint.element(0).w;
  mat.metalnessNode = traits.x;
  // A flame's core is nearly white, its hem orange; pearls glow a little of their own, as the light goes round inside them
  mat.emissiveNode = tint.rgb.mul(traits.z).mul(mix(float(1), lamp.power, step(KIND.flame - 0.5, more.x.mul(255)).mul(step(more.x.mul(255), KIND.flame + 0.5))));
  mat.aoNode = sky;
  mat.normalNode = bumpNormal(traits.y);
  mat.lightsNode = lights([hemi, lamp.painted(lit)]);
  return mat;
}

/** The flame: a warm light that flickers, one for the room with its painted shadows and one for the people */
function createLamp(position) {
  const power = uniform(1), tone = uniform(new THREE.Color(0xffb06c)), make = (node) => {
    const light = new THREE.PointLight(0xffffff, 1, 5, 2.6);
    light.position.copy(position);
    light.updateMatrixWorld();
    light.colorNode = node;
    return light;
  };
  const STRONG = 2.9, away = positionWorld.sub(vec3(...position.toArray())), near = dot(away, away);
  return {
    power, position,
    painted: (lit) => make(tone.mul(power).mul(STRONG).mul(varying(lit))),
    // (who sits so near that his headcloth would burn out gets less: a flame behind glass is no point)
    free: make(tone.mul(power).mul(STRONG * (PHONE ? 2.2 : 2.5)).mul(near.div(near.add(PHONE ? 0.9 : 0.45)))),
    flicker(t) { power.value = 1 + 0.035 * Math.sin(t * 7.3) + 0.03 * Math.sin(t * 11.9 + 1.3) + 0.04 * Math.sin(t * 2.1) * Math.sin(t * 3.7); }
  };
}

/** Lets the lamp shine on people (their material is their own) and takes the open sky from those who sit in the room */
function lightPeople(crowd, { sun, hemi, lamp }) {
  for (const { material } of crowd.group.children) {
    if (!material?.isMeshStandardNodeMaterial) continue;
    material.lightsNode = lights([sun, hemi, lamp.free]);
    const inside = smoothstep(2.0, 1.2, length(positionWorld.sub(vec3(...lamp.position.toArray()))));
    material.aoNode = (material.aoNode ? float(material.aoNode) : float(1)).mul(mix(float(1), float(0.6), inside));
  }
}


/** Everything that stands still in the room. P(a, y, o) gives a place in the world; `local` takes one back */
function furnish(m, { place, turn }) {
  let aside = 0, back0 = 0; // (move what is built next)
  const P = (a, y, o) => place(a + aside, y, o - back0);
  const rand = mulberry32(1912), of = (lo, hi) => lerp(lo, hi, rand()), v3 = (p, q) => [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const lines = (points) => points.map((p) => P(...p)), grid = (n, k, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: k + 1 }, (_, j) => f(i / n, j / k)));
  const cream = look(0xaa9980, KIND.plaster), white = look(0xd8c6a4, KIND.plaster), brass = look(0xd9a550, KIND.metal, { extra: 0.25 }), old = look(0xb98a48, KIND.metal, { extra: 0.6 }), copper = look(0xb06a3c, KIND.metal, { extra: 0.35 });
  const teak = look(0x54250f, KIND.wood, { extra: 0.35 }), dark = look(0x2c150c, KIND.wood, { extra: 0.4 }), pole = look(0x3c2817, KIND.wood, { extra: 0.9 }), studs = look(0x54250f, MORE.nails);
  const skin = (rows, s, at) => m.skin(rows.map((r) => r.map((p) => P(...p))), s, { at });
  const plate = (pts, s, at) => { const n = (([p, q, r]) => { const e = v3(p, q), f = v3(p, r), k = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...k) || 1; return k.map((v) => v / l); })(lines(pts)); m.face3(lines(pts), n, s, at); };
  const box = (a, o, ha, ho, y0, y1, s, bottom = false) => { const [x, , z] = P(a, 0, o), h = P(0, 0, 0)[1]; m.box(x, z, turn, ha, ho, h + y0, h + y1, s, { bottom }); };
  const lathe = (a, o, y, profile, sides, s, options) => { const [x, h, z] = P(a, y, o); m.lathe(x, z, profile.map(([r, up]) => [r, h + up]), sides, s, options); };
  const tube = (points, r, sides, s, options) => m.tube(lines(points), r, sides, s, options);

  // ---- The shell: walls of lime and gypsum, a niche on each side of the lamp, mangrove poles with mats over them ----
  const wall = (n, k, f, s) => skin(grid(n, k, f), s, (i, j) => [j / k * 2.1, i / n * 2.05]);
  for (const side of [-1, 1]) wall(16, 16, (i, j) => [side * WIDE, i * HIGH, -DEEP * j], cream);
  skin(grid(8, 12, (i, j) => [lerp(-WIDE, WIDE, j), HIGH, -DEEP * i]), look(0x8f7347, MORE.ceiling), (i, j) => [j / 12 * 2.3, i / 8 * 2]);
  for (let i = 0; i < 7; i++) {
    const o = -0.16 - i * 0.285 + of(-0.03, 0.03), r = of(0.036, 0.047), sag = of(-0.02, 0.01);
    tube(Array.from({ length: 9 }, (_, k) => [lerp(-WIDE, WIDE, k / 8), HIGH - 0.035 + sag * Math.sin(k / 8 * Math.PI), o + 0.012 * Math.sin(k + i)]), (t) => r * (1 - 0.12 * t), 8, pole, { caps: false });
  }
  const N = 34, NICHE = { half: 0.235, sill: 0.96, spring: 1.3, rise: 0.25, deep: 0.17 };
  for (const side of [-1, 1]) {
    const mid = side * 0.73, { half, sill, spring, rise, deep } = NICHE, [a0, a1] = side > 0 ? [0.32, WIDE] : [-WIDE, -0.32];
    // Its outline, from the middle of the sill once round, and for each point one on the edge of the wall round it
    const line = [], out = [], long = 2 * half + 2 * (spring - sill) + 1.25 * half * 2;
    for (let i = 0; i <= N; i++) {
      let s = i / N * long; const up = spring - sill;
      let p;
      if (s < half) p = [s, sill]; else if (s < half + up) p = [half, sill + s - half];
      else if (s < long - half - up) { const t = (s - half - up) / (long - 2 * half - 2 * up), c = Math.cos(t * Math.PI); p = [half * c, spring + rise * Math.min(1, Math.sin(t * Math.PI) ** 0.8 * (1 - 0.12 * Math.abs(c)))]; }
      else if (s < long - half) p = [-half, spring - (s - (long - half - up))]; else p = [-(long - s), sill];
      line.push([mid + p[0], p[1]]);
      const c = [mid, 1.25], d = [mid + p[0] - c[0], p[1] - c[1]], reach = Math.min(d[0] > 1e-6 ? (a1 - c[0]) / d[0] : d[0] < -1e-6 ? (a0 - c[0]) / d[0] : 99, d[1] > 1e-6 ? (HIGH - c[1]) / d[1] : d[1] < -1e-6 ? -c[1] / d[1] : 99);
      out.push([c[0] + d[0] * reach, c[1] + d[1] * reach]);
    }
    for (const c of [[a0, 0], [a1, 0], [a1, HIGH], [a0, HIGH]]) { // (the rays next to a corner end in it)
      const far = out.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]));
      out[far.indexOf(Math.min(...far))] = c;
    }
    const ring = (t, o) => line.map(([a, y], i) => [lerp(a, out[i][0], t), lerp(y, out[i][1], t), o]), flat = (rows) => (i, j) => [rows[i][j][0] + 3, rows[i][j][1]];
    const face = [ring(1, -DEEP), ring(0.66, -DEEP), ring(0.38, -DEEP), ring(0.16, -DEEP), ring(0.05, -DEEP)], back = [1, 0.75, 0.45, 0.02].map((k) => line.map(([a, y]) => [mid + (a - mid) * k, 1.25 + (y - 1.25) * k, -DEEP - deep]));
    skin(face, cream, flat(face));
    // A moulding of white gypsum, the reveal, and the back
    const mould = [[1.0, 0.0], [1.14, 0.014], [1.2, 0.024], [1.1, 0.026], [1.0, 0.012]].map(([k, up]) => line.map(([a, y]) => [mid + (a - mid) * (k + 0.06), 1.25 + (y - 1.25) * (k + 0.04), -DEEP + up]));
    skin(mould, white, (i, j) => [j * 0.06, i * 0.02]);
    skin([0.006, -deep * 0.5, -deep].map((o) => line.map(([a, y]) => [a, y, -DEEP + o])), cream, (i, j) => [j * 0.06, i * 0.08]);
    skin(back, cream, flat(back));
  }
  skin(grid(12, 6, (i, j) => [lerp(-0.34, 0.34, j), i * HIGH, -DEEP - 0.001]), cream, (i, j) => [lerp(-0.34, 0.34, j / 6) + 3, i / 12 * HIGH]);

  // ---- Carpets: one over the whole floor, a Bedouin one where the buyers sit down outside, a small one behind the lamp ----
  const carpet = (rows, [w, d], s) => {
    const first = m.position.length / 3, R = rows.length - 1, C = rows[0].length - 1;
    skin(rows, { ...s, extra: Math.round(d / 4 * 255) }, (i, j) => [(j / C - 0.5) * w, (i / R - 0.5) * d]);
    for (let i = first; i < m.position.length / 3; i++) m.kind[i * 4 + 3] = Math.round(w / 4 * 255);
  };
  const red = look(0x741a14, MORE.carpet), wine = look(0x5d1210, MORE.carpet);
  carpet(grid(30, 34, (i, j) => { const a = lerp(-1.12, 1.12, j), o = lerp(-0.1, -1.94, i); return [a, 0.014 + 0.005 * Math.sin(a * 5 + o * 3) * Math.sin(o * 7), o]; }), [2.24, 1.82], red);
  // (it hangs over the edge of the ledge)
  const fold = (s) => (s < 0.17 ? [0.037, -0.11 + s] : s < 0.23 ? [lerp(0.037, -0.002, (s - 0.17) / 0.06), 0.06 + (s - 0.17) * 0.5] : s < 0.87 ? [-0.002, s - 0.14] : s < 0.93 ? [-0.002 - 0.045 * Math.sin((s - 0.87) / 0.06 * 1.57), 0.73 + 0.03 * Math.sin((s - 0.87) / 0.06 * 1.57)] : [-0.05 - (s - 0.93), 0.765]);
  skin(grid(40, 30, (i, j) => { const a = lerp(1.42, -1.42, j), s = i * 1.2, [y, o] = fold(s); return [a + 0.02 * Math.sin(s * 5), y + 0.004 * Math.sin(a * 6 + s * 9), o + (s > 0.93 ? 0.012 * Math.sin(a * 11) : 0)]; }), look(0x7d2417, MORE.woven, { extra: 0.36 }), (i, j) => [j / 30 * 2.84, i / 40 * 1.2 * 1.7]);
  carpet(grid(14, 8, (i, j) => [0.11 + (j - 0.5) * 0.5, 1.66 - i * 0.98, -DEEP + 0.03 + 0.012 * Math.sin(j * 9 + i * 2) * (0.4 + i)]), [0.5, 0.98], wine);
  tube([[-0.19, 1.672, -DEEP + 0.035], [0.41, 1.672, -DEEP + 0.035]], 0.011, 6, dark);
  for (const a of [-0.19, 0.41]) lathe(a, -DEEP + 0.035, 1.652, [[0, 0], [0.018, 0.012], [0.02, 0.026], [0, 0.042]], 8, brass);
  // A mattress along the back with bolsters leaning on the wall
  const cushion = (a, y, o, [ra, ry, ro], lean, s, stripes) => skin(grid(14, 18, (i, j) => {
    const t = Math.sin(lerp(-1, 1, i) * 1.5), g = j * TAU, ends = Math.max(0, 1 - Math.abs(t) ** 5) ** 0.45, c = Math.cos(g), d = Math.sin(g), sq = (v) => Math.sign(v) * Math.abs(v) ** 0.62, u = sq(d) * ry * ends * (1 + 0.03 * Math.sin(t * 7 + g)), w = sq(c) * ro * ends * (1 - 0.12 * Math.max(0, d));
    return [a + t * ra * (0.97 + 0.03 * Math.abs(d)), y + u * Math.cos(lean) + w * Math.sin(lean), o + w * Math.cos(lean) - u * Math.sin(lean)];
  }), s, (i, j) => (stripes ? [j / 18 * 0.9, i / 14] : [i / 14 * ra * 2, j / 18]));
  cushion(0, 0.06, -1.72, [1.08, 0.075, 0.24], 0, look(0x5a1c18, KIND.cloth, { extra: 0.4 }));
  [[-0.7, 0x7a1d16, 0.2], [0.0, 0x86261a, 0.5], [0.7, 0x74201c, 0.8]].forEach(([a, hex, k]) => cushion(a + of(-0.02, 0.02), 0.31, -1.82, [0.33, 0.185, 0.085], 0.2, look(hex, MORE.woven, { extra: k }), true));

  // ---- The merchant's chest: teak studded with brass nails, as they were made for the houses of the Gulf ----
  const [c0, c1] = [-0.86, 0.04], [b0, b1] = [-0.5, -0.02], top = CHEST.y[1], ca = (c0 + c1) / 2, co = (b0 + b1) / 2, ha = (c1 - c0) / 2, ho = (b1 - b0) / 2, inn = 0.016;
  aside = CHEST.a[1] - c1;
  back0 = b1 - CHEST.o[1];
  box(ca, co, ha - inn, ho - inn, 0.02, top - 0.045, teak);
  box(ca, co, ha, ho, 0, 0.035, dark);
  box(ca, co, ha, ho, top - 0.045, top, teak, true);
  // Rows of nails: [a, y, o] at both ends, half as wide as `half` and looking along `n`
  const row = (p, q, up, half = 0.0085) => {
    const l = Math.hypot(...v3(p, q)), n = Math.max(1, Math.round(l / (half * 2.35))), w = up.map((v) => v * half), to = (r, s) => r.map((v, i) => v + s * w[i]);
    plate([to(p, -1), to(q, -1), to(q, 1), to(p, 1)], studs, [[0, -1], [n, -1], [n, 1], [0, 1]]);
  };
  const front = b1 - inn + 0.0015, sideA = c1 - inn + 0.0015, up = [0, 1, 0], f0 = c0 + inn + 0.02, f1 = c1 - inn - 0.02, s0 = b0 + inn + 0.02, s1 = b1 - inn - 0.02, lidY = top - 0.0225, low = 0.055, line = 0.125, high = top - 0.062;
  for (const y of [low, line, high]) { row([f0, y, front], [f1, y, front], up); row([sideA, y, s0], [sideA, y, s1], up); }
  row([c0 + 0.01, lidY, b1 + 0.0015], [c1 - 0.01, lidY, b1 + 0.0015], up, 0.0105);
  row([c1 + 0.0015, lidY, b0 + 0.01], [c1 + 0.0015, lidY, b1 - 0.01], up, 0.0105);
  row([c0 + 0.02, top + 0.0015, b1 - 0.02], [c1 - 0.02, top + 0.0015, b1 - 0.02], [0, 0, 1]); row([c1 - 0.02, top + 0.0015, b0 + 0.02], [c1 - 0.02, top + 0.0015, b1 - 0.02], [1, 0, 0]); row([c0 + 0.02, top + 0.0015, b0 + 0.02], [c0 + 0.02, top + 0.0015, b1 - 0.02], [1, 0, 0]);
  const third = (f1 - f0) / 3;
  for (let i = 0; i <= 3; i++) row([f0 + third * i, low, front], [f0 + third * i, high, front], [1, 0, 0]);
  for (const o of [s0, s1]) row([sideA, low, o], [sideA, high, o], [0, 0, 1]);
  const round = (at, r, half = 0.0075, n = Math.round(TAU * r / (half * 2.35))) => m.skin([-1, 1].map((k) => Array.from({ length: 21 }, (_, j) => P(...at(Math.cos(j / 20 * TAU) * (r + k * half), Math.sin(j / 20 * TAU) * (r + k * half))))), studs, { at: (i, j) => [j / 20 * n, i ? 1 : -1] });
  const midY = (line + high) / 2;
  for (let i = 0; i < 3; i++) {
    const a = f0 + third * (i + 0.5), on = (dx, dy) => [a + dx, midY + dy, front];
    round(on, 0.052); round(on, 0.022);
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) row([a + dx * 0.05, midY + dy * 0.04, front], [a + dx * 0.105, midY + dy * 0.062, front], [0, 1, 0], 0.0065);
    // A drawer under each panel with its ring
    lathe(a, front + 0.004, (low + line) / 2 - 0.004, [[0, 0], [0.012, 0.002], [0.012, 0.01], [0, 0.014]], 8, brass);
    tube(Array.from({ length: 11 }, (_, k) => [a + Math.sin(k / 10 * TAU) * 0.017, (low + line) / 2 - 0.013 - Math.cos(k / 10 * TAU) * -0.017, front + 0.012]), 0.0028, 5, brass, { caps: false });
  }
  { const o = co, on = (dx, dy) => [sideA, midY + dy, o + dx]; round(on, 0.055); round(on, 0.025); }
  for (const a of [c0, c1]) for (const o of [b1]) box(a, o, 0.028, 0.004, 0.004, 0.05, brass); // plates at the feet

  // ---- On it: the red cloth, over the front edge, and the pearls ----
  const lie = (a, y, o) => [a, y, o], clothA = -0.36, half = 0.225;
  const red2 = look(0x861319, KIND.cloth, { extra: 0.6 }), wrinkle = (u, v) => 0.003 * Math.sin(u * 7 + v * 4 + 1) * Math.sin(v * 7 - u * 3) + 0.011 * Math.max(0, Math.sin(u * 3.1 - v * 4.4 + 2)) ** 8 + 0.008 * Math.max(0, Math.sin(u * 2.3 + v * 5.1 - 0.6)) ** 10;
  skin(grid(28, 32, (i, j) => {
    const u = lerp(-1, 1, j), s = i * 0.56, edge = 0.42, a = clothA + u * half * (1 + 0.04 * Math.sin(i * 7)) + 0.03 * (s - 0.2), rise = top + 0.005 + wrinkle(u, s * 3);
    if (s < edge) return lie(a, rise, b0 + 0.045 + s);
    const drop = s - edge, bend = Math.min(1, drop / 0.02);
    return lie(a + 0.012 * Math.sin(u * 8) * drop * 6, top + 0.005 - drop * (1 + 0.12 * u), b1 + 0.004 + 0.01 * bend + Math.min(1, drop / 0.05) * 0.02 * (0.5 + 0.5 * Math.sin(u * 11 + 0.6 + drop * 9)) + drop * 0.05);
  }), red2, (i, j) => [j / 32 * 0.45, i / 28 * 0.56]);
  const PEARL = [0xeee4d4, 0xe8d6bf, 0xe6ddd4, 0xecd5c6, 0xd8cbb2];
  const pearl = (a, y, o, r) => lathe(a, o, y, r > 0.0048 ? [[r * 0.5, -r * 0.86], [r * 0.94, -r * 0.34], [r * 0.94, r * 0.34], [r * 0.62, r * 0.78], [0, r]] : [[r * 0.8, -r * 0.6], [r, 0], [r * 0.7, r * 0.7], [0, r]], r > 0.0048 ? 10 : 7, look(PEARL[Math.floor(rand() * 5)], MORE.pearl));
  const heap = (a, o, n, r, wideHeap) => { for (let i = 0; i < n; i++) { const q = Math.sqrt((i + 0.4) / n), g = i * 2.39996, up2 = Math.max(0, 1 - q * 1.5) * wideHeap * 0.42; pearl(a + Math.sin(g) * q * wideHeap, top + 0.011 + r * 0.9 + up2, o + Math.cos(g) * q * wideHeap * 0.85, r * of(0.85, 1.12)); } };
  // Sorted as the sieves let them through: the seed pearls in a heap, then fewer and bigger, and one alone
  heap(-0.47, -0.17, 60, 0.0036, 0.04);
  heap(-0.355, -0.125, 30, 0.0046, 0.036);
  heap(-0.25, -0.16, 12, 0.0062, 0.032);
  heap(-0.27, -0.27, 5, 0.0078, 0.026);
  pearl(-0.36, top + 0.017, -0.235, 0.0105);
  // The sieves: bowls of brass one in the other, one lifted out with what would not go through it
  const bowl = (a, y, o, r, s, holes = 0, sides = 20) => {
    lathe(a, o, y, [[r * 0.45, 0], [r * 0.8, r * 0.13], [r * 0.95, r * 0.42], [r, r * 0.62], [r * 1.05, r * 0.63], [r * 0.99, r * 0.66], [r * 0.93, r * 0.44], [r * 0.76, r * 0.17], [r * 0.42, r * 0.05], [0, r * 0.045]], sides, s);
    const ink = look(0x140b06, KIND.plain);
    for (let i = 0; i < holes; i++) { const q = r * 0.62 * Math.sqrt((i + 0.5) / holes), g = i * 2.39996, k = r * 0.05, x = a + Math.sin(g) * q, z = o + Math.cos(g) * q, h = y + r * 0.052 + Math.max(0, q / r - 0.42) * r * 0.36; plate([[x - k, h, z], [x, h, z + k], [x + k, h, z], [x, h, z - k]], ink); }
  };
  bowl(-0.045, top + 0.002, -0.14, 0.074, brass);
  bowl(-0.045, top + 0.016, -0.14, 0.066, copper, 0);
  bowl(-0.045, top + 0.029, -0.14, 0.058, brass, 26);
  bowl(-0.075, top + 0.003, -0.315, 0.06, brass, 26);
  for (let i = 0; i < 9; i++) pearl(-0.075 + of(-0.022, 0.022), top + 0.0115, -0.315 + of(-0.02, 0.022), 0.0062);
  // The scales, a grain out of balance, and their weights
  const sa = -0.7, so = -0.27, tall = 0.27, arm = 0.115, tip = 0.012;
  lathe(sa, so, top, [[0.05, 0], [0.05, 0.007], [0.036, 0.014], [0.012, 0.024], [0.006, 0.05], [0.011, 0.075], [0.0052, 0.095], [0.0048, 0.19], [0.009, 0.205], [0.0045, 0.22], [0.004, tall + 0.012], [0, tall + 0.03]], 12, brass);
  tube([[sa - arm, top + tall + tip, so + 0.005], [sa - arm * 0.45, top + tall + 0.012 + tip * 0.4, so + 0.005], [sa, top + tall + 0.004, so + 0.005], [sa + arm * 0.45, top + tall + 0.012 - tip * 0.4, so + 0.005], [sa + arm, top + tall - tip, so + 0.005]], 0.0036, 6, brass);
  for (const side of [-1, 1]) {
    const a = sa + side * arm, y = top + tall - side * tip, pan = y - 0.165, thread = look(0x7d1b14, KIND.rope);
    for (let i = 0; i < 3; i++) { const g = i / 3 * TAU + 0.5; tube([[a, y, so + 0.005], [a + Math.sin(g) * 0.037, pan + 0.011, so + 0.005 + Math.cos(g) * 0.037]], 0.0011, 3, thread, { caps: false }); }
    lathe(a, so + 0.005, pan, [[0, 0], [0.026, 0.002], [0.037, 0.0095], [0.0395, 0.012], [0.036, 0.0105], [0.025, 0.004], [0, 0.0025]], 16, brass);
    if (side < 0) for (const [dx, dz, r] of [[0, 0, 0.0078], [0.013, 0.006, 0.0066], [-0.01, 0.01, 0.0068]]) pearl(a + dx, pan + 0.0105, so + 0.005 + dz, r); else lathe(a, so + 0.005, pan + 0.003, [[0.009, 0], [0.009, 0.012], [0, 0.013]], 8, copper);
  }
  box(-0.72, -0.1, 0.055, 0.035, top, top + 0.02, dark);
  for (let i = 0; i < 6; i++) lathe(-0.757 + (i % 3) * 0.035, -0.115 + (i > 2 ? 0.03 : 0), top + 0.012, [[0.0105 - i * 0.001, 0], [0.0105 - i * 0.001, 0.016 - i * 0.0012], [0, 0.017 - i * 0.0012]], 8, i % 2 ? brass : copper);

  aside = back0 = 0;

  // ---- In the niches: his coffee pots and a sprinkler for rose water; the account books of other years ----
  const dallah = (a, y, o, k, s, spin = 1) => {
    lathe(a, o, y, [[0.05, 0], [0.066, 0.006], [0.075, 0.03], [0.071, 0.062], [0.047, 0.098], [0.036, 0.118], [0.05, 0.146], [0.054, 0.152], [0.05, 0.158], [0.04, 0.176], [0.014, 0.196], [0.009, 0.206], [0.015, 0.216], [0.008, 0.232], [0, 0.246]].map(([r, up3]) => [r * k, up3 * k]), 18, s);
    // The beak bends like a hook, the handle sweeps out to the other side
    m.skin([[0.03, 0.098, 0.022], [0.062, 0.118, 0.022], [0.092, 0.15, 0.017], [0.112, 0.168, 0.011], [0.13, 0.163, 0.006], [0.138, 0.15, 0.002]].map(([x, up3, r]) => Array.from({ length: 9 }, (_, j) => { const g = j / 8 * TAU; return P(a + spin * (x + Math.cos(g) * r * 0.4) * k, y + (up3 + Math.cos(g) * r * 0.9) * k, o + Math.sin(g) * r * k); })), s);
    tube([[-0.046, 0.142], [-0.078, 0.15], [-0.102, 0.125], [-0.1, 0.07], [-0.072, 0.034]].map(([x, up3]) => [a + spin * x * k, y + up3 * k, o]), 0.0055 * k, 6, s);
  };
  const shelf = NICHE.sill + 0.001, deepO = -DEEP - 0.085;
  dallah(-0.79, shelf, deepO, 1.25, brass, 1);
  dallah(-0.6, shelf, deepO + 0.02, 0.85, copper, -1);
  lathe(0.62, deepO, shelf, [[0.032, 0], [0.034, 0.008], [0.014, 0.02], [0.012, 0.03], [0.036, 0.055], [0.044, 0.08], [0.034, 0.105], [0.012, 0.122], [0.007, 0.16], [0.0048, 0.24], [0.011, 0.25], [0.007, 0.262], [0, 0.266]], 14, brass);
  [[0x53281a, 0.115, 0.036], [0x2f3a2c, 0.108, 0.03], [0x6b1c18, 0.1, 0.034], [0x3b2a1c, 0.095, 0.026]].reduce((y, [hex, long, thick], i) => {
    const a = 0.8 + of(-0.012, 0.012), o = deepO + 0.02;
    const hide = look(hex, KIND.plain, { extra: 0.5 });
    box(a, o, long, 0.07, y, y + thick, hide); box(a + 0.004, o - 0.004, long, 0.062, y + 0.005, y + thick - 0.005, look(0xb79f74, KIND.cloth));
    for (const k of [-0.6, -0.2, 0.2, 0.6]) box(a + k * long, o, 0.003, 0.0715, y, y + thick, brass);
    return y + thick;
  }, shelf);

  // ---- In front, where one sits down to deal: coffee, the open account book, the captain's sandals ----
  const ground = 0.006;
  lathe(0.5, 0.36, ground, [[0.02, 0], [0.13, 0.003], [0.15, 0.014], [0.156, 0.016], [0.15, 0.011], [0.128, 0.006], [0, 0.006]], 28, copper);
  dallah(0.55, ground + 0.006, 0.31, 1.0, brass, -1);
  for (const [a, o] of [[0.41, 0.33], [0.44, 0.42], [0.53, 0.445]]) { lathe(a, o, ground + 0.007, [[0.012, 0], [0.021, 0.012], [0.027, 0.032], [0.0285, 0.04], [0.026, 0.038], [0.019, 0.014], [0, 0.011]], 14, look(0xe6ddcb, KIND.plain, { extra: 0.9 })); lathe(a, o, ground + 0.034, [[0.0275, 0], [0.0292, 0.004]], 14, look(0x27406b, KIND.plain, { extra: 0.9 })); lathe(a, o, ground + 0.03, [[0.0235, 0], [0, 0.0002]], 10, look(0x2a1408, KIND.plain, { extra: 1 })); }
  const book = [0.08, 0.36], bt = 0.32, page = (u, v, y) => [book[0] + u * Math.cos(bt) - v * Math.sin(bt), y, book[1] + u * Math.sin(bt) + v * Math.cos(bt)];
  skin(grid(1, 8, (i, j) => page(lerp(-0.152, 0.152, j), lerp(-0.112, 0.112, i), ground + 0.003)), look(0x5a1d14, KIND.plain, { extra: 0.5 }));
  for (const side of [-1, 1]) skin(grid(6, 10, (i, j) => { const u = j; return page(side * (0.002 + u * 0.142), lerp(0.105, -0.105, i), ground + 0.006 + 0.021 * Math.sin(Math.min(1, u * 2.4) * 1.57) * (1 - u * 0.55)); }), look(0xd8c49a, MORE.page, { extra: 0.144 }), (i, j) => [j / 10 * 0.144, i / 6 * 0.21]);
  tube([page(-0.03, 0.05, ground + 0.034), page(0.1, 0.12, ground + 0.024)], (t) => 0.003 + 0.0012 * t, 6, look(0x8a6432, KIND.plain, { extra: 0.4 }));
  lathe(...((p) => [p[0], p[2], p[1]])(page(0.2, 0.0, ground)), [[0.02, 0], [0.026, 0.006], [0.027, 0.026], [0.014, 0.036], [0.013, 0.042], [0.0165, 0.044], [0.01, 0.043], [0, 0.03]], 12, brass);
  for (const side of [-1, 1]) {
    // Sandals of camel hide, taken off at the carpet's edge
    const a = -0.47 + side * 0.062, o = 0.42 + side * 0.012, sg = 0.1 * side - 0.12, hide = look(0x7c4a26, KIND.plain, { extra: 0.35 }), to = (u, y, v) => [a + u * Math.cos(sg) + v * Math.sin(sg), ground + y, o + v * Math.cos(sg) - u * Math.sin(sg)];
    const sole = Array.from({ length: 21 }, (_, i) => { const g = i / 20 * TAU, v = Math.cos(g), u = Math.sin(g); return [u * (0.041 + 0.01 * v), v * 0.13]; });
    skin([[0, 0], [1, 0.0], [1, 0.012], [0.97, 0.014], [0, 0.012]].map(([k, y]) => sole.map(([u, v]) => to(u * k, y, v * k))), hide);
    skin(grid(3, 10, (i, j) => { const g = lerp(-1.45, 1.45, j); return to(Math.sin(g) * 0.05, 0.008 + Math.cos(g) * 0.042, 0.03 + (i - 0.5) * 0.045); }), look(0x5c2c17, KIND.plain, { extra: 0.5 }));
    tube([to(0, 0.014, 0.1), to(0, 0.045, 0.06)], 0.004, 5, hide);
  }

  // ---- On the side walls: a woven saddlebag with its tassels, and a tray of beaten brass ----
  const bagO = -1.05, hang = (y, o) => 0.02 + 0.035 * Math.sin(Math.max(0, Math.min(1, (1.42 - y) / 0.52)) * 2.6) * (0.5 + 0.5 * Math.cos((o - bagO) * 7)) + 0.006 * Math.sin(o * 21 + y * 5);
  skin(grid(10, 12, (i, j) => { const y = lerp(0.9, 1.42, i), o = lerp(bagO - 0.24, bagO + 0.24, j); return [-WIDE + hang(y, o), y, o]; }), look(0x74201a, MORE.woven, { extra: 0.1 }), (i, j) => [j / 12 * 0.48, i / 10 * 0.52 * 1.9]);
  for (let i = 0; i < 9; i++) { const o = bagO - 0.22 + i * 0.055; tube([[-WIDE + hang(0.9, o), 0.905, o], [-WIDE + 0.03, 0.86, o + 0.004], [-WIDE + 0.026, of(0.76, 0.79), o - 0.003]], (t) => 0.004 + 0.008 * t, 5, look(i % 2 ? 0x6e1a16 : 0x1c1512, KIND.cloth), { caps: false }); }
  tube([[-WIDE - 0.02, 1.43, bagO - 0.2], [-WIDE + 0.06, 1.45, bagO - 0.2]], 0.012, 6, dark); tube([[-WIDE - 0.02, 1.43, bagO + 0.2], [-WIDE + 0.06, 1.45, bagO + 0.2]], 0.012, 6, dark);
  skin([[0.006, 0], [0.09, 0.004], [0.15, 0.007], [0.175, 0.02], [0.18, 0.021], [0.176, 0.012]].map(([q, up3]) => Array.from({ length: 29 }, (_, j) => { const g = j / 28 * TAU; return [WIDE - 0.012 - up3, 1.36 + Math.cos(g) * q, -1.0 + Math.sin(g) * q]; })), old);

  // ---- The lamp: brass, for paraffin, on three chains, with a smoke bell over the glass ----
  const [la, ly, lo] = LAMP, chain = look(0x8a6a3a, KIND.metal, { extra: 0.7 });
  lathe(la, lo, ly - 0.125, [[0, 0], [0.008, 0.004], [0.014, 0.016], [0.03, 0.028], [0.056, 0.046], [0.062, 0.062], [0.05, 0.08], [0.026, 0.09], [0.024, 0.103], [0.031, 0.107], [0.028, 0.113], [0.008, 0.115]], 18, brass);
  lathe(la, lo, ly + 0.19, [[0.052, 0], [0.056, 0.002], [0.036, 0.024], [0.012, 0.036], [0.006, 0.05], [0, 0.052]], 16, old);
  for (let i = 0; i < 3; i++) { const g = i / 3 * TAU + 0.35, d = [Math.sin(g), Math.cos(g)]; tube([[la + d[0] * 0.062, ly - 0.063, lo + d[1] * 0.062], [la + d[0] * 0.07, ly + 0.05, lo + d[1] * 0.07], [la + d[0] * 0.054, ly + 0.2, lo + d[1] * 0.054], [la, ly + 0.36, lo]], 0.0022, 4, chain, { caps: false }); }
  tube([[la, ly + 0.23, lo], [la, HIGH, lo]], 0.0028, 4, chain, { caps: false });
  lathe(la, lo, ly - 0.012, [[0.009, 0], [0.0125, 0.012], [0.009, 0.032], [0.0035, 0.052], [0, 0.066]], 8, look(0xffc27a, KIND.flame, { extra: 1 }));
}

/** The glow round the flame and dust in its light: one additive mesh of a few squares that turn to the camera */
function createGlow(lamp) {
  const rand = mulberry32(7), n = 46, position = [], corner = [], seed = [], index = [];
  for (let i = 0; i <= n; i++) {
    const a = rand() * TAU, q = 0.12 + 0.75 * rand() ** 0.7, c = i ? [Math.cos(a) * q, (rand() - 0.45) * 0.95, Math.sin(a) * q] : [0, 0.02, 0], own = i ? 0.15 + 0.85 * rand() : 0;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { position.push(...c); corner.push(x, y); seed.push(own); }
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  }
  const g = new THREE.BufferGeometry(), time = uniform(0);
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(corner, 2));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  g.setIndex(index);
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  const s = attribute('aSeed', 'float'), mote = step(0.001, s), at = uv();
  const eye = cameraPosition.sub(vec3(...lamp.position.toArray())).normalize().toVar(), right = vec3(eye.z, 0, eye.x.negate()).normalize(), up = eye.cross(right);
  const drift = vec3(sin(time.mul(0.11).add(s.mul(40))), sin(time.mul(0.07).add(s.mul(90))).mul(0.6), sin(time.mul(0.09).add(s.mul(70)))).mul(0.07).mul(mote);
  const size = mix(float(0.62), s.mul(0.0016).add(0.0012), mote);
  mat.positionNode = positionLocal.add(drift).add(right.mul(at.x).add(up.mul(at.y)).mul(size));
  const r = length(at), halo = r.oneMinus().max(0), core = varying(mote);
  const glow = halo.pow(3).mul(0.1).add(smoothstep(0.075, 0.0, r).mul(0.5));
  mat.colorNode = vec4(color(0xff9c50).mul(mix(glow, halo.mul(varying(s)).mul(0.4), core)).mul(lamp.power), 1);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'Glow';
  mesh.position.copy(lamp.position);
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;
  return { mesh, update: (t) => { time.value = t; } };
}

/**
 * The cloth over the two right hands, 60 cm of white cotton. It is really worked out, thread against thread: it falls on the hands
 * and forearms, hangs in folds and moves with the fingers below it. hands(k): where the bodies under it are now.
 */
function createCover(material, { eye, size = [0.68, 0.6], n = [26, 23], floor: ground }) {
  const [nx, nz] = n, count = (nx + 1) * (nz + 1), at = new Float32Array(count * 3), old = new Float32Array(count * 3), g = new THREE.BufferGeometry(), index = [], face = new Float32Array(count * 2), links = [];
  const dx = size[0] / nx, dz = size[1] / nz, id = (i, j) => j * (nx + 1) + i;
  const tint = new Uint8Array(count * 4), kind = new Uint8Array(count * 4), white = look(0xcfc3ac, KIND.cloth, { extra: 0.15 }), stripe = look(0x7a1c1a, KIND.cloth, { extra: 0.15 });
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const k = id(i, j), hem = Math.min(j, nz - j) === 2;
    tint.set([...(hem ? stripe : white).tint, 215], k * 4);
    kind.set([KIND.cloth, 38, 150, 0], k * 4);
    face.set([i * dx, j * dz], k * 2);
    if (i < nx && j < nz) index.push(k, k + nx + 1, k + 1, k + 1, k + nx + 1, k + nx + 2);
    const link = (i2, j2, stiff) => { if (i2 >= 0 && i2 <= nx && j2 <= nz) links.push([k, id(i2, j2), Math.hypot((i2 - i) * dx, (j2 - j) * dz), stiff]); };
    link(i + 1, j, 0.5); link(i, j + 1, 0.5); link(i + 1, j + 1, 0.3); link(i - 1, j + 1, 0.3); link(i + 2, j, 0.03); link(i, j + 2, 0.03);
  }
  const A = Uint16Array.from(links, (l) => l[0]), B = Uint16Array.from(links, (l) => l[1]), L = Float32Array.from(links, (l) => l[2]), S = Float32Array.from(links, (l) => l[3]);
  g.setAttribute('position', new THREE.BufferAttribute(at, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 4, true));
  g.setAttribute('aFace', new THREE.BufferAttribute(face, 2));
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 4, true));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, material);
  mesh.name = 'Cover';
  mesh.frustumCulled = false; // (drawn once with the first pictures, so that its pipeline is ready)
  /** balls: [x, y, z, r, x2, y2, z2] ... rods with round ends */
  let rest = 0, age = 0;
  const push = (rods) => {
    const GRIP = Math.min(1, 0.8 + age * 0.35); // (it finds its folds first, then it stays where it lies)
    for (let k = 0; k < count * 3; k += 3) {
      for (const [x, y, z, r, ex, ey, ez] of rods) {
        const ux = ex - x, uy = ey - y, uz = ez - z, t = Math.min(1, Math.max(0, ((at[k] - x) * ux + (at[k + 1] - y) * uy + (at[k + 2] - z) * uz) / (ux * ux + uy * uy + uz * uz + 1e-9)));
        const px = at[k] - x - ux * t, py = at[k + 1] - y - uy * t, pz = at[k + 2] - z - uz * t, d = Math.hypot(px, py, pz);
        if (d >= r || d < 1e-6) continue;
        const f = (r - d) / d;
        at[k] += px * f; at[k + 1] += py * f; at[k + 2] += pz * f;
        // Cotton hardly slides on skin and sleeves: most of the way along them is taken back
        const vx = at[k] - old[k], vy = at[k + 1] - old[k + 1], vz = at[k + 2] - old[k + 2], out = (vx * px + vy * py + vz * pz) / (d * d);
        at[k] -= (vx - px * out) * GRIP; at[k + 1] -= (vy - py * out) * GRIP; at[k + 2] -= (vz - pz * out) * GRIP;
        old[k] = at[k] - (vx - px * out) * (1 - GRIP) * 0.5; old[k + 1] = at[k + 1] - (vy - py * out) * (1 - GRIP) * 0.5; old[k + 2] = at[k + 2] - (vz - pz * out) * (1 - GRIP) * 0.5;
      }
      if (at[k + 1] < ground) { at[k + 1] = ground; old[k] = at[k]; old[k + 2] = at[k + 2]; }
    }
  };
  const one = (rods, h) => {
    for (let k = 0; k < count * 3; k++) {
      const v = (at[k] - old[k]) * 0.965;
      old[k] = at[k];
      at[k] += v - (k % 3 === 1 ? 9.8 * h * h : 0);
    }
    for (let round = 0; round < 4; round++) {
      for (let l = 0; l < A.length; l++) {
        const a = A[l] * 3, b = B[l] * 3, x = at[b] - at[a], y = at[b + 1] - at[a + 1], z = at[b + 2] - at[a + 2], d = Math.hypot(x, y, z) || 1e-6, f = (d - L[l]) / d * S[l];
        at[a] += x * f; at[a + 1] += y * f; at[a + 2] += z * f;
        at[b] -= x * f; at[b + 1] -= y * f; at[b + 2] -= z * f;
      }
      if (round % 2) push(rods);
    }
  };
  return {
    mesh,
    /** Spread out flat over a point, turned by `turn`, about to fall */
    spread(p, turn) {
      const c = Math.cos(turn), s = Math.sin(turn);
      for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
        const x = (i - nx / 2) * dx, z = (j - nz / 2) * dz, k = id(i, j) * 3;
        at[k] = p.x + x * c - z * s; at[k + 1] = p.y + 0.012 * Math.sin(i * 1.1) * Math.sin(j * 0.9) + 0.02 * Math.sin(i * 0.4 + j * 0.5); at[k + 2] = p.z + x * s + z * c;
      }
      old.set(at);
      rest = age = 0;
    },
    step(dt, rods) {
      const h = 1 / 60;
      for (rest = Math.min(rest + dt, 0.1); rest >= h; rest -= h) { one(rods, h); age += h; }
    },
    show() {
      g.attributes.position.needsUpdate = true;
      g.computeVertexNormals();
      // In the valleys of the folds there is less light: how far each knot lies below the ones round it, either way
      const normal = g.attributes.normal.array;
      for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
        const k = id(i, j) * 3, l = id(Math.max(0, i - 2), j) * 3, e = id(Math.min(nx, i + 2), j) * 3, t = id(i, Math.max(0, j - 2)) * 3, b = id(i, Math.min(nz, j + 2)) * 3;
        let deep = 0;
        for (let q = 0; q < 3; q++) deep += ((at[l + q] + at[e + q] + at[t + q] + at[b + q]) / 4 - at[k + q]) * normal[k + q];
        if (normal[k] * eye[0] + normal[k + 1] * eye[1] + normal[k + 2] * eye[2] < 0) deep = -deep;
        const open = Math.min(1, Math.max(0.42, 0.82 - deep * 30)), soft = k / 3 * 4;
        kind[soft + 2] += (165 * open - kind[soft + 2]) * 0.3; tint[soft + 3] += (240 * open - tint[soft + 3]) * 0.3;
      }
      g.attributes.aKind.needsUpdate = g.attributes.aTint.needsUpdate = true;
    }
  };
}

/** Takes what the shop is filled with on other days out of a merged mesh, triangle by triangle; the result puts it back */
function clearOut(mesh, inside) {
  const { position, normal } = mesh.geometry.attributes, { index } = mesh.geometry, kept = [], flag = new Uint8Array(position.count);
  for (let i = 0; i < position.count; i++) flag[i] = inside(position.getX(i) + mesh.position.x, position.getY(i) + mesh.position.y, position.getZ(i) + mesh.position.z) ? 1 : 0;
  const { array } = index;
  for (let i = 0; i < array.length; i += 3) if (flag[array[i]] && flag[array[i + 1]] && flag[array[i + 2]]) kept.push([i, array[i], array[i + 1], array[i + 2]]);
  return (away) => {
    for (const [i, a, b, c] of kept) { array[i] = away ? 0 : a; array[i + 1] = away ? 0 : b; array[i + 2] = away ? 0 : c; }
    index.needsUpdate = true;
  };
}

/**
 * The whole room. sale: the shop as houses.js describes it (its wall `w`, `u` along it, `y` of the street and `floor`), sky: for its
 * light. Returns { group, material, lamp, cover, place(a, y, o), update(elapsed) }
 */
function createRoom({ w, u, y, floor: raised }, sky) {
  const h = y + raised, P = (a, up, o) => { const p = w.at(u + a, o); return [p.x, h + up, p.z]; }, origin = P(0, 0, 0);
  const local = (x, z) => [(x - origin[0]) * w.dx + (z - origin[2]) * w.dz, (x - origin[0]) * w.nx + (z - origin[2]) * w.nz];
  const lamp = createLamp(new THREE.Vector3(...P(...LAMP))), material = roomMaterial({ hemi: sky.hemiLight, lamp }), m = new Masonry({ x: origin[0], z: origin[2] });
  m.casting = false;
  m.foot = h;
  furnish(m, { place: P, turn: w.turn });
  // The light, painted in. Seen from the lane: what looks away from there shows its other side
  const eye = [0.2, 1.0, 1.75];
  for (let i = 0; i < m.position.length / 3; i++) {
    const [a, o] = local(m.position[i * 3] + m.centre.x, m.position[i * 3 + 2] + m.centre.z), up = m.position[i * 3 + 1] - h, nx = m.normal[i * 3], nz = m.normal[i * 3 + 2];
    let n = [nx * w.dx + nz * w.dz, m.normal[i * 3 + 1], nx * w.nx + nz * w.nz];
    if (n[0] * (eye[0] - a) + n[1] * (eye[1] - up) + n[2] * (eye[2] - o) < 0) n = n.map((v) => -v);
    const [open, lit] = lightAt([a, up, o], n);
    m.kind[i * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, open)));
    m.tint[i * 4 + 3] = Math.round(255 * lit);
  }
  const mesh = new THREE.Mesh(m.geometry(), material), group = new THREE.Group(), glow = createGlow(lamp);
  mesh.name = 'Room';
  mesh.position.set(m.centre.x, 0, m.centre.z);
  group.add(mesh, glow.mesh);
  const cover = createCover(material, { floor: h + 0.03, eye: [w.nx, 0.5, w.nz] });
  group.add(cover.mesh);
  return {
    group, material, lamp, cover, P, local, triangles: m.triangles,
    update(elapsed) { lamp.flicker(elapsed); glow.update(elapsed); }
  };
}

export { MORE, clearOut, createCover, createRoom, lightPeople, roomMaterial };
