import * as THREE from 'three/webgpu';
import { createTreeMaterial } from './tsl-materials.js';
import { polygonBoxOverlaps } from './building-collision.js';
import { mulberry32, hashPos } from './random.js';
import { finish, inSlices } from './slices.js';

// Seeded palms and street trees with three geometry levels, regrouped by spatial cell as the camera moves: date palms,
// Washingtonia fan palms, ficus, clipped conocarpus and ghaf.
// Trunks, fronds and leaf cards share a material; atlas mipmaps preserve leaf coverage at a distance.
// Normals, occlusion and wind weights are baked into the geometry (see createTreeMaterial).

const V3 = THREE.Vector3;
const DEG = Math.PI / 180;

const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// What a vertex belongs to (aTree.x, read by createTreeMaterial): bark, a leaf card shaded with its crown's normals, a
// solid mass of leaves, or a surface of its own whose lower side is in its own shade: a palm frond, a dead one, a bunch
// of dates
const BARK = 0, LEAF = 1, SOLID = 1.25, FROND = 2, DRY = 3, DATES = 4;

// =====================================================================================================================
// 1. SPECIES, in metres at scale 1.
//    Palms: heights of the trunk (one per variant), its radius, the fronds from the youngest (upright, in the middle) to
//    the oldest: elev, their angle over the horizon at the base (`low`: the oldest one's, per variant); bend, how far they
//    arch over (degrees); len; half their width; fold, how steep a V they form (rad); rows: where the strip is divided.
//    dry: dead fronds hanging down the trunk, n, elev & len per variant.
//    Trees: trunk / leader (radius, top, lean), scaffold limbs (count, heights up the leader, tilt off vertical and
//    length blended from the lowest to the highest limb), branches & twigs (count, span along the parent, angle off it,
//    length as a share of the parent or in metres), bending per metre (up: toward the sky, out: away from the trunk,
//    droop: down, growing toward the tips), leaf cards per twig (scale, droop); canopy: cards of the crown's shell.
//    tints: foliage colours (sRGB) of single trees, dusty and grey as they are after months without rain.
// =====================================================================================================================
const SPECIES = [
  { // 0: Date palm. Variant 0 grows on lawns and in gardens, its crown untrimmed; 1 along the roads, trimmed clear of them
    name: 'date', kind: 'palm', tile: 'frond', midTile: 'feather', side: 'dateSide', top: 'dateTop',
    trunk: { heights: [4.7, 7.6], r: 0.2, boots: 9 },
    fronds: {
      n: 56, elev: [84, -8], low: [-34, -4], bend: [30, 62], len: [2.8, 4.0],
      half: 0.48, fold: 0.5, rows: [0, 0.26, 0.52, 0.77, 1]
    },
    dry: { n: [7, 2], elev: [[-60, -80], [-78, -84]], len: [[2.1, 2.8], [1.2, 1.6]], bend: 5 },
    dates: 5,
    tints: [0x767f50, 0x6d7749, 0x808559]
  },
  { // 1: Washingtonia fan palm: a tall slim trunk, a round crown of fans on long stalks over a skirt of dead ones
    name: 'fan', kind: 'palm', tile: 'fan', midTile: 'fan', side: 'fanSide', top: 'fanSide',
    trunk: { heights: [6.6, 9.8], r: 0.17, boots: 12 },
    fronds: {
      n: 38, elev: [84, -42], bend: [22, 66], len: [1.8, 2.45],
      half: 0.9, fold: 0.35, rows: [0, 0.5, 0.75, 1]
    },
    dry: { n: [16, 16], elev: [[-56, -84], [-56, -84]], len: [[1.5, 1.9], [1.5, 1.9]], bend: 5 },
    tints: [0x677846, 0x5e6f3f, 0x717e4c]
  },
  { // 2: Ficus: a short trunk under a dense, round, dark crown
    name: 'ficus', kind: 'tree', tile: 'ficus', side: 'clump',
    trunk: { r: 0.15, top: 3.5, lean: 0.04, segs: 6 },
    limbs: { n: 6, y: [1.75, 3.2], tilt: [1.05, 0.3], len: [1.9, 1.7], r: 0.6, up: 0.12, out: 0, droop: 0, jitter: 0.07, segs: 5 },
    branches: { n: 4, t: [0.3, 0.98], angle: [0.6, 1.05], len: [0.6, 0.46], up: 0.08, out: 0.02, droop: 0, jitter: 0.1, segs: 3 },
    twigs: { n: 3, t: [0.3, 1.0], angle: [0.6, 1.05], len: [0.5, 0.36], up: 0.02, out: 0, droop: 0.04, jitter: 0.12, segs: 2 },
    cards: { perTwig: 1, scale: [0.95, 1.25], droop: 0.05 },
    canopy: { n: 16, size: 0.95 },
    tints: [0x4d6038, 0x445732, 0x586941]
  },
  { // 3: Conocarpus or ficus under the shears: a ball on a stem, and a length of hedge
    name: 'clipped', kind: 'clipped', tile: 'ficus', side: 'clump',
    shapes: [
      { half: [1.05, 0.98, 1.05], y: 2.05, power: 2.3, stem: 0.065 },
      { half: [0.62, 0.72, 2.1], y: 0.7, power: 7, stem: 0 }
    ],
    tints: [0x6a7f4c, 0x607444, 0x768757]
  },
  { // 4: Ghaf (and the acacias like it): forking low, a wide, thin, see-through crown of tiny leaves
    name: 'ghaf', kind: 'tree', tile: 'ghaf', side: 'ghafSide',
    trunk: { r: 0.17, top: 2.6, lean: 0.12, segs: 5 },
    limbs: { n: 6, y: [1.6, 2.5], tilt: [1.05, 0.62], len: [3.2, 2.6], r: 0.7, up: 0, out: 0.12, droop: 0, jitter: 0.2, segs: 6 },
    branches: { n: 4, t: [0.35, 0.98], angle: [0.6, 1.1], len: [0.52, 0.36], up: 0.02, out: 0.1, droop: 0.02, jitter: 0.18, segs: 3 },
    twigs: { n: 3, t: [0.3, 1.0], angle: [0.55, 1.0], len: [0.7, 0.5], up: 0, out: 0, droop: 0.1, jitter: 0.16, segs: 2 },
    cards: { perTwig: 2, scale: [0.85, 1.1], droop: 0.12 },
    tints: [0x6a754d, 0x747b56, 0x606b45]
  }
];
const variantsOf = (sp) => (sp.trunk?.heights || sp.shapes || [0]).length;

// Angle of a frond over the horizon at the length fraction s: it arches over faster toward the tip
const frondPitch = (f, s) => f.elev - f.bend * Math.pow(s, 1.5);

/** The fronds of a palm, [{ at, azimuth, elev, bend, len, twist, age 0 (youngest) .. 1, dry, rnd }], the dead ones last */
function growFronds(sp, variant, seed) {
  const rng = mulberry32(seed);
  const R = (a, b) => a + (b - a) * rng();
  const F = sp.fronds, D = sp.dry, H = sp.trunk.heights[variant], r = sp.trunk.r;
  const fronds = [];
  const add = (azimuth, age, y, out, rest) => fronds.push({
    at: new V3(Math.cos(azimuth) * out, y, Math.sin(azimuth) * out), azimuth, age, rnd: rng(), ...rest
  });
  let azimuth = R(0, Math.PI * 2);
  for (let i = 0; i < F.n; i++) {
    const age = (i + 0.5) / F.n;
    azimuth += 2.39996 + R(-0.12, 0.12); // the golden angle, as palms do it
    const low = F.low ? F.low[variant] : F.elev[1];
    add(azimuth, age, H + lerp(0.18, -0.42, age), lerp(0.03, r * 0.95, Math.sqrt(age)), {
      elev: (lerp(F.elev[0], low, Math.pow(age, 0.92)) + R(-6, 6)) * DEG,
      bend: lerp(F.bend[0], F.bend[1], Math.sin(Math.PI * Math.min(1, age * 1.15) * 0.62)) * R(0.8, 1.2) * DEG,
      len: lerp(F.len[0], F.len[1], smooth(0, 0.4, age)) * R(0.92, 1.06),
      twist: R(-0.55, 0.55), dry: false
    });
  }
  for (let i = 0; i < D.n[variant]; i++) {
    azimuth += 2.39996 + R(-0.3, 0.3);
    const f = (i + 0.5) / D.n[variant];
    add(azimuth, 1, H - 0.4 - f * 0.55, r * 1.05, {
      elev: lerp(...D.elev[variant], f) * DEG, bend: D.bend * DEG, len: R(...D.len[variant]), twist: R(-0.7, 0.7), dry: true
    });
  }
  return fronds;
}

// Points along a frond at the length fractions `rows`, each with its frame: t along it, side across it (level), n up
function frondFrames(f, rows) {
  const ca = Math.cos(f.azimuth), sa = Math.sin(f.azimuth), p = f.at.clone(), out = [];
  let s = 0;
  for (const row of rows) {
    const steps = Math.max(1, Math.round((row - s) * 14)), ds = (row - s) / steps;
    for (let k = 0; k < steps && ds > 0; k++) {
      const e = frondPitch(f, s + ds / 2);
      p.x += Math.cos(e) * ca * ds * f.len;
      p.y += Math.sin(e) * ds * f.len;
      p.z += Math.cos(e) * sa * ds * f.len;
      s += ds;
    }
    const e = frondPitch(f, s), turn = f.twist * (0.25 + 0.75 * s);
    const t = new V3(Math.cos(e) * ca, Math.sin(e), Math.cos(e) * sa), level = new V3(-sa, 0, ca);
    const up = new V3().crossVectors(level, t);
    out.push({
      s, p: p.clone(), t,
      side: level.clone().multiplyScalar(Math.cos(turn)).addScaledVector(up, Math.sin(turn)),
      n: up.clone().multiplyScalar(Math.cos(turn)).addScaledVector(level, -Math.sin(turn))
    });
  }
  return out;
}

const speciesSeed = (s, variant) => 7919 * (s + 1) + 104729 * (variant + 1);

// =====================================================================================================================
// 2. LEAF ATLAS. Each tile has its place in the atlas (x, y, w, h in px, powers of two so that it keeps whole texels
//    down the mip chain), the metres it covers and where in them its attachment point is; `lying` ones grow to the right,
//    the others upward.
//    Texels: r = leaf brightness, g = per-leaf hue jitter, b = twig / stalk mask, a = coverage
// =====================================================================================================================
const ATLAS_SIZE = 1024;
const GUTTER = 8; // px kept clear round a tile, so mip levels don't bleed between tiles
const TILES = {
  frond: { x: 0, y: 0, w: 1024, h: 256, size: [4, 0.96], at: [0, 0.48], lying: true }, // a feather of the date palm
  fan: { x: 0, y: 256, w: 512, h: 256, size: [2.2, 1.9], at: [0, 0.95], lying: true }, // a fan on its stalk
  dateSide: { x: 512, y: 256, w: 512, h: 256, size: [8.8, 5.6], at: [4.4, 2.6] }, // whole crowns for the far level
  ficus: { x: 0, y: 512, w: 256, h: 256, size: [1, 1], at: [0.5, 0] }, // sprays of leaves
  ghaf: { x: 256, y: 512, w: 256, h: 256, size: [1.1, 1.1], at: [0.55, 0] },
  clump: { x: 512, y: 512, w: 256, h: 256, size: [2.6, 2.6], at: [1.3, 1.3] }, // a section of a dense crown
  fanSide: { x: 768, y: 512, w: 256, h: 256, size: [5.6, 5.6], at: [2.8, 3.1] },
  dateTop: { x: 0, y: 768, w: 256, h: 256, size: [8.8, 8.8], at: [4.4, 4.4] },
  feather: { x: 256, y: 768, w: 256, h: 128, size: [4, 0.96], at: [0, 0.48], lying: true }, // the frond for the middle level
  dates: { x: 256, y: 896, w: 128, h: 128, size: [0.8, 1], at: [0.4, 0] },
  ghafSide: { x: 512, y: 768, w: 256, h: 256, size: [8, 4], at: [4, 1.6] },
  hedge: { x: 768, y: 768, w: 256, h: 256, size: [0.8, 0.8], at: [0, 0], gutter: 0 } // clipped foliage: no gaps, repeats
};

// u, v in the atlas `along` (0 at the attachment .. 1) and `across` (0 .. 1) a tile
function tileUV(tile, across, along) {
  const right = tile.lying ? along : across, up = tile.lying ? across : along, g = tile.gutter ?? GUTTER;
  return [(tile.x + g + right * (tile.w - 2 * g)) / ATLAS_SIZE, (tile.y + tile.h - g - up * (tile.h - 2 * g)) / ATLAS_SIZE];
}

// What is drawn on the tiles. `pen` works in the tile's metres (x right, y up), angles are off the y axis:
// leaf(p, angle, length, width, brightness, fold) and stroke(points, width0, width1, brightness, mask)
const DRAWINGS = {
  // Rachis with two ranks of stiff narrow leaflets, a second, darker set a little askew behind: the real ones stand off
  // the rachis at several angles
  frond(pen, R) {
    const leaflets = (back) => {
      for (let x = 0.3; x < 3.86; x += back ? 0.09 : 0.06) {
        const t = x / 3.95, len = 0.55 * Math.min(1, 0.3 + t * 2.4) * (1 - 0.5 * smooth(0.55, 1, t));
        for (const side of [-1, 1]) {
          const a = lerp(62, 24, t) + (back ? R(-14, 2) : R(-5, 4));
          const light = back ? R(0.42, 0.56) : R(0.62, 0.95);
          pen.leaf([x + R(-0.012, 0.012), 0], (90 - side * a) * DEG, len * R(0.86, 1.04), 0.029, light, back ? 0 : 0.8);
        }
      }
    };
    leaflets(true);
    leaflets(false);
    pen.leaf([3.7, 0], 90 * DEG, 0.28, 0.025, 0.8);
    pen.stroke([[0, 0], [1.2, 0], [2.6, 0], [3.9, 0]], 0.042, 0.006, 0.9, 0.9);
  },
  // The same with leaflets that run into each other: separate ones would be thinner than a pixel and dissolve
  feather(pen, R) {
    for (let x = 0.36; x < 3.8; x += 0.13) {
      const t = x / 3.95, len = 0.54 * Math.min(1, 0.3 + t * 2.4) * (1 - 0.5 * smooth(0.55, 1, t));
      for (const side of [-1, 1]) {
        pen.leaf([x, 0], (90 - side * lerp(60, 24, t)) * DEG, len * R(0.86, 1.04), 0.16, R(0.45, 0.85), 0.75);
      }
    }
    pen.leaf([3.6, 0], 90 * DEG, 0.36, 0.12, 0.7);
    pen.stroke([[0, 0], [2, 0], [3.8, 0]], 0.05, 0.03, 0.8, 0.8);
  },
  // Pleated segments joined over the inner half, their tips parting and frayed
  fan(pen, R) {
    const hub = [1.2, 0], n = 40;
    pen.stroke([[0, 0], [0.6, 0], hub], 0.05, 0.028, 0.85, 0.9);
    for (const back of [true, false]) {
      for (let i = 0; i < n; i++) {
        const f = (i + 0.5) / n * 2 - 1, a = (90 - f * 138) * DEG + R(-0.03, 0.03);
        const len = 0.97 * (1 - 0.28 * f * f) * R(0.9, 1) * (back ? 0.94 : 1);
        const width = 0.125 * (1 - 0.25 * Math.abs(f)), light = back ? R(0.42, 0.55) : R(0.62, 0.92);
        pen.leaf(hub, back ? a + 0.05 : a, len, width, light, back ? 0 : 0.62);
      }
    }
  },
  dates(pen, R) {
    pen.stroke([[0, 0], [0.02, 0.2], [0, 0.4]], 0.035, 0.03, 0.9, 0.6);
    for (let i = 0; i < 15; i++) {
      const f = (i + 0.5) / 15 * 2 - 1, knee = [f * 0.2, 0.52];
      const tip = [f * 0.33 + R(-0.03, 0.03), R(0.82, 0.97) - Math.abs(f) * 0.16];
      pen.stroke([[0, 0.36], knee, tip], 0.008, 0.005, 0.8, 0.5);
      for (let k = 0; k < 11; k++) {
        const t = k / 10, p = [lerp(knee[0], tip[0], t) + R(-0.015, 0.015), lerp(knee[1] - 0.04, tip[1] - 0.03, t)];
        pen.leaf(p, R(-0.8, 0.8), R(0.034, 0.042), 0.034, R(0.5, 1));
      }
    }
  },
  // Glossy pointed ovals crowded along short twigs
  ficus(pen, R) {
    for (const back of [true, false]) {
      for (let i = 0; i < 6; i++) {
        const f = (i + 0.5) / 6 * 2 - 1, len = R(0.7, 0.8) * (1 - Math.abs(f) * 0.3);
        const tip = [Math.sin(f * 0.8) * len, Math.cos(f * 0.8) * len];
        if (!back) pen.stroke([[0, 0], [tip[0] * 0.45, tip[1] * 0.55], tip], 0.013, 0.005, 0.5, 1);
        let side = 1;
        for (let t = R(0.12, 0.18); t < 1; t += back ? 0.13 : 0.085) {
          side = -side;
          const p = [tip[0] * t * (0.8 + 0.2 * t), tip[1] * t];
          const light = back ? R(0.4, 0.55) : R(0.55, 0.9) * (0.8 + 0.2 * t);
          pen.leaf(p, f * 0.8 + side * R(0.5, 1.1), R(0.1, 0.135), 0.056, light, 0.8);
        }
        pen.leaf(tip, f * 0.8, 0.11, 0.05, R(0.8, 0.95), 0.8);
      }
    }
  },
  // Thin crooked twigs bearing feathers of tiny paired leaflets
  ghaf(pen, R) {
    for (let i = 0; i < 4; i++) {
      const f = (i + 0.5) / 4 * 2 - 1, a0 = f * 0.75, len = R(0.72, 0.82) * (1 - Math.abs(f) * 0.2);
      const at = (t) => [Math.sin(a0) * len * t + Math.sin(t * 9 + i) * 0.02, Math.cos(a0) * len * t];
      pen.stroke([0, 0.25, 0.5, 0.75, 1].map(at), 0.014, 0.005, 0.5, 1);
      let side = i % 2 ? 1 : -1;
      for (let t = R(0.12, 0.2); t < 1.02; t += R(0.1, 0.14)) {
        side = -side;
        const p = at(Math.min(1, t)), a = a0 + side * R(0.5, 1.1), l = R(0.18, 0.25), dir = [Math.sin(a), Math.cos(a)];
        const along = (s) => [p[0] + dir[0] * l * s, p[1] + dir[1] * l * s];
        pen.stroke([p, along(1)], 0.006, 0.005, 0.6, 0.6);
        for (let s = 0.15; s <= 1; s += 0.13) {
          for (const w of [-1, 1]) pen.leaf(along(s), a + w * R(0.95, 1.25), R(0.045, 0.06), 0.022, R(0.55, 0.95));
        }
      }
    }
  },
  // A ragged, roundish mass of leaves
  clump(pen, R) {
    const lobes = Array.from({ length: 7 }, () => ({ a: R(0, Math.PI * 2), r: R(0.8, 1), w: R(0.5, 0.9) }));
    const edge = (a) => 1.24 * lobes.reduce((m, l) => {
      const off = Math.abs(((a - l.a + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      return Math.max(m, l.r * Math.cos(Math.min(Math.PI / 2, off / l.w)));
    }, 0.66);
    for (let k = 0; k < 460; k++) {
      const a = R(0, Math.PI * 2), r = Math.sqrt(R(0, 1)) * edge(a), p = [Math.cos(a) * r, Math.sin(a) * r];
      pen.leaf(p, Math.PI * 1.5 - a + R(-1.3, 1.3), R(0.14, 0.2), 0.095, R(0.5, 0.92) * (0.85 + 0.06 * p[1]), 0.85);
    }
  },
  // Flat layers of thin foliage on spreading limbs
  ghafSide(pen, R) {
    for (let i = 0; i < 5; i++) pen.stroke([[0, -1.55], [(i - 2) * 0.7, -0.2], [(i - 2) * 1.5, 0.7]], 0.12, 0.04, 0.5, 1);
    for (let k = 0; k < 44; k++) {
      const x = R(-3.1, 3.1), y = R(-0.6, 1.75) * (1 - (x / 3.9) ** 2);
      for (let j = 0; j < 10; j++) {
        pen.leaf([x + R(-0.6, 0.6), y + R(-0.2, 0.2)], R(-Math.PI, Math.PI), R(0.25, 0.4), 0.15, R(0.4, 0.75));
      }
    }
  },
  hedge(pen, R) {
    pen.wash(0.2);
    for (let k = 0; k < 480; k++) {
      const p = [R(0, 0.8), R(0, 0.8)], a = R(-Math.PI, Math.PI), len = R(0.055, 0.08);
      const light = lerp(0.34, 0.85, k / 480) * R(0.85, 1.15);
      // Those reaching over an edge come in again at the other
      const over = (v) => (v < 0.08 ? [0, 0.8] : v > 0.72 ? [0, -0.8] : [0]);
      for (const dx of over(p[0])) for (const dy of over(p[1])) pen.leaf([p[0] + dx, p[1] + dy], a, len, 0.036, light, 0.8);
    }
  },
  // The crowns as seen from the side and from above, drawn from the fronds the near levels are built of
  dateSide: (pen, R) => drawCrown(pen, R, 0, 1, (p) => [p.x, p.y], (p) => p.z),
  dateTop: (pen, R) => drawCrown(pen, R, 0, 1, (p) => [p.x, p.z], (p) => p.y),
  fanSide: (pen, R) => drawCrown(pen, R, 1, 0, (p) => [p.x, p.y], (p) => p.z)
};

// Fewer, bolder fronds than there are: at the size these are seen, their arms still have to stand apart
function drawCrown(pen, R, species, variant, flat, depth) {
  const sp = SPECIES[species], centre = new V3(0, sp.trunk.heights[variant], 0), feather = sp.tile === 'frond';
  const steps = feather ? 14 : 7, rows = Array.from({ length: steps + 1 }, (_, i) => i / steps);
  const fronds = growFronds(sp, variant, speciesSeed(species, variant)).filter((_, i) => i % 2 === 0)
    .map((f) => ({ f, frames: frondFrames(f, rows) }));
  const at = (p) => flat(p.clone().sub(centre));
  const order = ({ frames }) => depth(frames[frames.length >> 1].p);
  fronds.sort((a, b) => order(a) - order(b)).forEach(({ f, frames }, i) => {
    const light = lerp(0.24, 0.5, i / fronds.length) * R(0.9, 1.1), mask = f.dry ? 0.75 : 0;
    pen.stroke(frames.map(({ p }) => at(p)), 0.12, 0.06, light, Math.max(mask, 0.3));
    const lines = [], line = (p, u, v, w, { t, side, n }) => {
      lines.push([at(p), at(p.clone().addScaledVector(t, u).addScaledVector(side, v).addScaledVector(n, w))]);
    };
    if (feather) {
      for (const frame of frames.slice(2)) {
        const len = 0.42 * (1 - 0.45 * smooth(0.55, 1, frame.s));
        for (const way of [-1, 1]) line(frame.p, len * 0.7, way * len * 0.7, len * 0.25, frame);
      }
    } else {
      for (let k = 0; k < 17; k++) {
        const a = lerp(-2.3, 2.3, k / 16);
        line(frames[4].p, Math.cos(a) * 0.9, Math.sin(a) * 0.8, 0, frames[4]);
      }
    }
    pen.lines(lines, feather ? 0.16 : 0.09, light, mask);
  });
}

function createLeafAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = ATLAS_SIZE;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  const rng = mulberry32(20261015);
  const R = (a, b) => a + (b - a) * rng();
  const byte = (v) => Math.round(255 * Math.min(1, Math.max(0, v)));
  const rgb = (light, hue, mask = 0) => `rgb(${byte(light)}, ${byte(hue)}, ${byte(mask)})`;

  for (const [name, tile] of Object.entries(TILES)) {
    const g = tile.gutter ?? GUTTER, kx = (tile.w - 2 * g) / tile.size[0], ky = (tile.h - 2 * g) / tile.size[1];
    const X = (x) => tile.x + g + (x + tile.at[0]) * kx, Y = (y) => tile.y + tile.h - g - (y + tile.at[1]) * ky;
    const pen = {
      leaf(p, angle, length, width, light, fold = 0) {
        const dx = Math.sin(angle), dy = Math.cos(angle), hue = rng();
        // Point u along and v across the leaf
        const f = (u, v) => [X(p[0] + dx * u * length + dy * v * width), Y(p[1] + dy * u * length - dx * v * width)];
        const half = () => c.bezierCurveTo(...f(0.05, 0.6), ...f(0.6, 0.62), ...f(1, 0));
        c.beginPath();
        c.moveTo(...f(0, 0));
        half();
        c.bezierCurveTo(...f(0.6, -0.62), ...f(0.05, -0.6), ...f(0, 0));
        c.fillStyle = rgb(light, hue);
        c.fill();
        if (!fold) return;
        // One half of the blade darker: folded along the midrib
        c.beginPath();
        c.moveTo(...f(0, 0));
        half();
        c.closePath();
        c.fillStyle = rgb(light * fold, hue);
        c.fill();
      },
      stroke(points, w0, w1, light, mask) {
        for (let i = 0; i < points.length - 1; i++) {
          pen.lines([[points[i], points[i + 1]]], lerp(w0, w1, i / (points.length - 1)), light, mask, 0.5);
        }
      },
      lines(segments, width, light, mask, hue = rng()) {
        c.beginPath();
        for (const [a, b] of segments) {
          c.moveTo(X(a[0]), Y(a[1]));
          c.lineTo(X(b[0]), Y(b[1]));
        }
        c.lineWidth = Math.max(0.8, width * Math.min(kx, ky));
        c.strokeStyle = rgb(light, hue, mask);
        c.stroke();
      },
      wash(light) { // the whole tile
        c.fillStyle = rgb(light, 0.5);
        c.fillRect(tile.x, tile.y, tile.w, tile.h);
      }
    };
    c.save();
    c.beginPath();
    c.rect(tile.x, tile.y, tile.w, tile.h);
    c.clip();
    DRAWINGS[name](pen, R);
    c.restore();
  }

  // Level 0, then a mip chain whose alpha keeps each tile's coverage. The empty texels get the mean leaf value, so
  // filtering never pulls black into the leaf edges
  const level0 = new Uint8Array(c.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE).data);
  for (let i = 0; i < level0.length; i += 4) {
    if (level0[i + 3] > 15) continue;
    level0[i] = 170;
    level0[i + 1] = 128;
    level0[i + 2] = 0;
  }
  const tex = new THREE.DataTexture(level0, ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.mipmaps = coverageMips(level0, ATLAS_SIZE, Object.values(TILES));
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  tex.name = 'TreeLeafAtlas';
  return { texture: tex };
}

// Box-filtered mip chain whose alpha is rescaled per tile so the share of texels above the alpha-test cutoff stays as
// it is at level 0 (otherwise alpha-tested foliage thins out and vanishes at distance)
function coverageMips(level0, size, tiles, cutoff = 128) {
  const levels = [{ data: level0, width: size, height: size }];
  const share = tiles.map(({ x, y, w, h }) => {
    let n = 0;
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (level0[(j * size + i) * 4 + 3] >= cutoff) n++;
    return n / (w * h);
  });
  const whole = [{ x: 0, y: 0, w: size, h: size }];
  const meanShare = [tiles.reduce((sum, { w, h }, i) => sum + share[i] * w * h, 0) / (size * size)];
  const smallest = Math.min(...tiles.map(({ w, h }) => Math.min(w, h)));
  let src = level0;
  let w = size;
  const hist = new Uint32Array(256);
  while (w > 1) {
    const h = w >> 1;
    const dst = new Uint8Array(h * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < h; x++) {
        const i0 = ((2 * y) * w + 2 * x) * 4;
        const i1 = i0 + w * 4;
        const o = (y * h + x) * 4;
        for (let c = 0; c < 4; c++) dst[o + c] = (src[i0 + c] + src[i0 + 4 + c] + src[i1 + c] + src[i1 + 4 + c] + 2) >> 2;
      }
    }
    const k = size / h, apart = smallest >= k; // are the tiles still whole texels?
    (apart ? tiles : whole).forEach((tile, t) => {
      const x0 = tile.x / k, x1 = x0 + tile.w / k, y0 = tile.y / k, y1 = y0 + tile.h / k;
      const target = (apart ? share : meanShare)[t], want = target * (x1 - x0) * (y1 - y0);
      if (target > 0.98) return; // solid foliage stays solid
      hist.fill(0);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[dst[(y * h + x) * 4 + 3]]++;
      let acc = 0;
      let aStar = 255;
      for (let a = 255; a >= 1; a--) {
        acc += hist[a];
        if (acc >= want) {
          aStar = a;
          break;
        }
      }
      const scale = cutoff / Math.max(aStar, 1);
      if (Math.abs(scale - 1) < 0.01) return;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * h + x) * 4 + 3;
          dst[i] = Math.min(255, Math.round(dst[i] * scale));
        }
      }
    });
    levels.push({ data: dst, width: h, height: h });
    src = dst;
    w = h;
  }
  return levels;
}

// =====================================================================================================================
// 3. SKELETON
// =====================================================================================================================

// Unit vector `angle` off `dir`, turned `azimuth` round it
function deflect(dir, angle, azimuth) {
  const ref = Math.abs(dir.y) < 0.95 ? new V3(0, 1, 0) : new V3(1, 0, 0);
  const u = new V3().crossVectors(dir, ref).normalize();
  const w = new V3().crossVectors(dir, u);
  return dir.clone().multiplyScalar(Math.cos(angle))
    .addScaledVector(u, Math.sin(angle) * Math.cos(azimuth))
    .addScaledVector(w, Math.sin(angle) * Math.sin(azimuth))
    .normalize();
}

// A branch as a polyline from p0 along dir, len metres in segs steps (or at the given length fractions), bending per
// metre toward the sky (up), away from the trunk axis (out) and downward toward its tip (droop), with some wander
function growBranch(p0, dir, len, r0, r1, segs, bend, rng, level, schedule = null) {
  const ts = schedule || Array.from({ length: segs + 1 }, (_, i) => i / segs);
  const pts = [p0.clone()];
  const rad = [r0];
  const d = dir.clone();
  const p = p0.clone();
  const out = new V3();
  for (let i = 1; i < ts.length; i++) {
    const t = ts[i];
    const step = (t - ts[i - 1]) * len;
    out.set(p.x, 0, p.z);
    if (out.lengthSq() > 1e-6) out.normalize();
    d.x += out.x * bend.out * step + (rng() - 0.5) * bend.jitter;
    d.y += (bend.up - bend.droop * t * 2.0) * step + (rng() - 0.5) * bend.jitter * 0.6;
    d.z += out.z * bend.out * step + (rng() - 0.5) * bend.jitter;
    d.normalize();
    p.addScaledVector(d, step);
    pts.push(p.clone());
    rad.push(r0 + (r1 - r0) * Math.pow(t, 0.8));
  }
  return { pts, rad, len, level, ts };
}

// Point, direction & radius at length fraction t of a branch
function along(b, t) {
  const ts = b.ts;
  let i = 0;
  while (i < ts.length - 2 && ts[i + 1] < t) i++;
  const k = Math.min(1, Math.max(0, (t - ts[i]) / (ts[i + 1] - ts[i])));
  return {
    p: b.pts[i].clone().lerp(b.pts[i + 1], k),
    d: b.pts[i + 1].clone().sub(b.pts[i]).normalize(),
    r: lerp(b.rad[i], b.rad[i + 1], k)
  };
}

function growTree(sp, seed) {
  const rng = mulberry32(seed);
  const R = (a, b) => a + (b - a) * rng();
  const branches = [];
  const still = { up: 0, out: 0, droop: 0, jitter: 0.025 };

  // Trunk & leader: leaning a little, flaring at the root (dense rings at the base), tapering to a slim top
  const T = sp.trunk;
  const lean = R(0, Math.PI * 2);
  const trunkDir = new V3(Math.cos(lean) * T.lean, 1, Math.sin(lean) * T.lean).normalize();
  const schedule = [0, 0.03, 0.08];
  for (let i = 1; i <= T.segs; i++) schedule.push(0.08 + (0.92 * i) / T.segs);
  const trunk = growBranch(new V3(0, 0, 0), trunkDir, T.top, T.r, T.r * 0.3, T.segs, still, rng, 0, schedule);
  trunk.rad = trunk.rad.map((r, i) => r * (1 + 0.75 * Math.exp(-(trunk.ts[i] * T.top) / 0.28)));
  branches.push(trunk);

  // Scaffold limbs spiralling up the leader by the golden angle; branches along each limb; twigs along each branch
  const L = sp.limbs;
  const B = sp.branches;
  const W = sp.twigs;
  let az = R(0, Math.PI * 2);
  for (let i = 0; i < L.n; i++) {
    const f = L.n > 1 ? i / (L.n - 1) : 0;
    const y = lerp(L.y[0], L.y[1], f) + R(-0.25, 0.25);
    const base = along(trunk, Math.min(0.98, y / T.top));
    az += 2.39996 + R(-0.35, 0.35);
    const tilt = lerp(L.tilt[0], L.tilt[1], f) + R(-0.08, 0.08);
    const dir = new V3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
    const len = lerp(L.len[0], L.len[1], f) * R(0.88, 1.1);
    const limb = growBranch(base.p, dir, len, base.r * L.r, 0.035, L.segs, L, rng, 1);
    branches.push(limb);

    const nb = B.n + (rng() < 0.5 ? 1 : 0);
    let baz = R(0, Math.PI * 2);
    for (let j = 0; j < nb; j++) {
      const bt = lerp(B.t[0], B.t[1], (j + R(0.15, 0.85)) / nb);
      const a = along(limb, bt);
      baz += 2.39996 + R(-0.4, 0.4);
      const bdir = deflect(a.d, R(B.angle[0], B.angle[1]), baz);
      const outw = new V3(a.p.x, 0, a.p.z).normalize();
      if (bdir.dot(outw) < -0.15) bdir.addScaledVector(outw, 0.7).normalize(); // keep out of the crown core
      const blen = len * lerp(B.len[0], B.len[1], bt) * R(0.85, 1.12);
      const br = growBranch(a.p, bdir, blen, Math.max(0.022, a.r * 0.62), 0.014, B.segs, B, rng, 2);
      br.parentT = bt;
      branches.push(br);

      const nw = W.n + (rng() < 0.4 ? 1 : 0);
      let taz = R(0, Math.PI * 2);
      for (let k = 0; k < nw; k++) {
        const tt = lerp(W.t[0], W.t[1], (k + R(0.2, 0.8)) / nw);
        const ta = along(br, tt);
        taz += 2.39996 + R(-0.5, 0.5);
        const tdir = deflect(ta.d, R(W.angle[0], W.angle[1]), taz);
        const tw = growBranch(ta.p, tdir, lerp(W.len[0], W.len[1], tt) * R(0.8, 1.2), Math.max(0.012, ta.r * 0.7), 0.006, W.segs, W, rng, 3);
        tw.parentT = tt;
        branches.push(tw);
      }
    }
  }
  return branches;
}

// =====================================================================================================================
// 4. GEOMETRY of one species / variant at one level of detail
// =====================================================================================================================
class TreeGeometryBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.attr = [];
    this.idx = [];
  }

  vertex(p, n, u, v, part, ao, sway, rnd) {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.attr.push(part, ao, sway, rnd);
    return this.pos.length / 3 - 1;
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aTree', new THREE.Float32BufferAttribute(this.attr, 4));
    const vCount = this.pos.length / 3;
    g.setIndex(vCount > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

// Tapered tube along a branch with parallel-transported rings (every `stride`-th skeleton point); uv in metres, or u
// over `turns` round the stem
function addTube(gb, b, radial, stride, aoAt, swayAt, turns = 0) {
  const n = b.pts.length;
  const keep = [];
  for (let i = 0; i < n; i += stride) keep.push(i);
  if (keep[keep.length - 1] !== n - 1) keep.push(n - 1);
  const tangent = (i) => {
    const a = b.pts[Math.max(0, i - 1)];
    const c = b.pts[Math.min(n - 1, i + 1)];
    return c.clone().sub(a).normalize();
  };
  let T = tangent(keep[0]);
  let N = Math.abs(T.y) < 0.9 ? new V3(0, 1, 0).cross(T).normalize() : new V3(1, 0, 0).cross(T).normalize();
  const q = new THREE.Quaternion();
  const around = turns || 2 * Math.PI * Math.max(b.rad[0], 0.02);
  let vLen = 0;
  const base = gb.pos.length / 3;
  const dir = new V3();
  const p = new V3();
  keep.forEach((i, ki) => {
    if (ki > 0) {
      const T2 = tangent(i);
      q.setFromUnitVectors(T, T2);
      N.applyQuaternion(q).normalize();
      T = T2;
      vLen += b.pts[i].distanceTo(b.pts[keep[ki - 1]]);
    }
    const Bn = new V3().crossVectors(T, N);
    const t = b.ts[i];
    const ao = aoAt(b.pts[i]);
    const sway = swayAt(b, t);
    for (let j = 0; j <= radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      dir.copy(N).multiplyScalar(Math.cos(ang)).addScaledVector(Bn, Math.sin(ang));
      p.copy(b.pts[i]).addScaledVector(dir, b.rad[i]);
      gb.vertex(p, dir, (j / radial) * around, vLen, BARK, ao, sway, 0);
    }
  });
  // Rings run counter-clockwise round the tangent, so (a, a + 1, c) is counter-clockwise seen from outside: the front
  // faces point out along the normals (the material drops the bark's back faces)
  for (let k = 0; k < keep.length - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = base + k * (radial + 1) + j;
      const c = a + radial + 1;
      gb.idx.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
}

// Leaf card: bottom edge centred on `at`, rising along `up`, facing `face`; uv over the atlas tile (mirrored or not).
// size: its height, and its width where that differs. shade(p, face normal): the corners' { n, ao }
function addCard(gb, { at, up, face, size, width = size, tile, mirror, random, part = LEAF, sway = 1 }, shade) {
  const side = new V3().crossVectors(up, face).normalize();
  const nrm = new V3().crossVectors(side, up).normalize();
  const base = gb.pos.length / 3;
  const p = new V3();
  for (const [sx, sy] of [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]]) {
    p.copy(at).addScaledVector(side, sx * width).addScaledVector(up, sy * size);
    const { n, ao } = shade(p, nrm);
    const [u, v] = tileUV(TILES[tile], mirror ? 0.5 - sx : 0.5 + sx, sy);
    gb.vertex(p, n, u, v, part, ao, sway * lerp(0.8, 1.0, sy), random);
  }
  gb.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

// Crown ellipsoid (from the foliage) for shell normals & interior occlusion
function makeCrown(points) {
  const box = new THREE.Box3().setFromPoints(points);
  const C = box.getCenter(new V3());
  const Rr = box.getSize(new V3()).multiplyScalar(0.5).max(new V3(0.5, 0.5, 0.5));
  const tmp = new V3();
  const sn = new V3();
  return {
    C,
    R: Rr,
    bottom: box.min.y,
    // Shell normal (out from the centre, a little skyward) blended with the card face (turned to agree with it)
    shade(p, face) {
      tmp.copy(p).sub(C).divide(Rr);
      const e = tmp.length();
      sn.copy(tmp).normalize();
      sn.y += 0.22;
      sn.normalize();
      const f = face.dot(sn) < 0 ? face.clone().negate() : face.clone();
      const n = sn.clone().multiplyScalar(0.72).addScaledVector(f, 0.28).normalize();
      const top = Math.min(1, Math.max(-1, (p.y - C.y) / Rr.y));
      const ao = (0.22 + 0.78 * smooth(0.15, 1.0, e)) * (0.86 + 0.14 * top);
      return { n, ao };
    },
    // Bark: open below the crown, darker the deeper inside it
    barkAO(p) {
      if (p.y < box.min.y) return 0.9;
      tmp.copy(p).sub(C).divide(Rr);
      return lerp(0.32, 0.8, smooth(0.2, 1.0, tmp.length()));
    }
  };
}

// Whole-crown cards for the far level: three upright ones crossing in the axis, and over them the crown as seen from
// above, folded like a roof whose eaves hang `drop` lower (flat, it would be a line drawn through the tree from the side)
function addFarCrown(gb, sp, crown, { width, height, y, ridge, drop }, rng) {
  const turn = rng() * Math.PI, half = width / 2, { C } = crown;
  for (let i = 0; i < 3; i++) {
    const a = turn + i * Math.PI / 3;
    addCard(gb, {
      at: new V3(C.x, y, C.z), up: new V3(0, 1, 0), face: new V3(Math.cos(a), 0, Math.sin(a)), size: height, width,
      tile: sp.side, mirror: rng() < 0.5, random: rng()
    }, crown.shade);
  }
  const base = gb.pos.length / 3, up = new V3(0, 1, 0);
  for (const across of [-1, 0, 1]) {
    for (const along of [-1, 1]) {
      const p = new V3(C.x + along * half, ridge - Math.abs(across) * drop, C.z + across * half);
      const { n, ao } = crown.shade(p, up);
      gb.vertex(p, n, ...tileUV(TILES[sp.top || sp.side], 0.5 + along / 2, 0.5 + across / 2), LEAF, ao, 1, 0.5);
    }
  }
  gb.idx.push(...[0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5].map((k) => base + k));
}

// ---------------------------------------------------------------------------------------------------------------------
// Palms
// ---------------------------------------------------------------------------------------------------------------------

// A strip along the frond, folded into a shallow V when `fold` (rad) is given, so that it never vanishes edge-on
function addFrond(gb, f, { rows, half, fold, tile }) {
  const across = fold ? [-1, 0, 1] : [-1, 1], cs = Math.cos(fold), sn = Math.sin(fold);
  const base = gb.pos.length / 3, p = new V3(), n = new V3(), part = f.dry ? DRY : FROND;
  for (const { s, p: mid, t, side, n: up } of frondFrames(f, rows)) {
    // Deep in the crown little sky is seen, and the old fronds live under the young ones
    const ao = (0.4 + 0.6 * smooth(0, 0.55, s)) * lerp(1, 0.72, f.age * f.age);
    for (const w of across) {
      p.copy(mid).addScaledVector(side, w * half * cs).addScaledVector(up, Math.abs(w) * half * sn);
      n.copy(up).addScaledVector(side, -w * Math.tan(fold)).addScaledVector(t, 0.12).normalize();
      const [u, v] = tileUV(TILES[tile], 0.5 + w * 0.5, s);
      gb.vertex(p, n, u, v, part, ao, s * s * (f.dry ? 1.2 : 2.4), f.rnd);
    }
  }
  const m = across.length;
  for (let k = 0; k < rows.length - 1; k++) {
    for (let j = 0; j < m - 1; j++) {
      const a = base + k * m + j, c = a + m;
      gb.idx.push(a, a + 1, c + 1, a, c + 1, c);
    }
  }
}

// Trunk with a flared foot, thicker again under the crown where the leaf bases have not worn off yet
function palmTrunk(sp, variant) {
  const { heights, r } = sp.trunk, H = heights[variant];
  const at = [0, 0.12, 0.45, H * 0.35, H * 0.7, H - 0.9, H - 0.35, H + 0.12];
  const rad = [1.5, 1.28, 1.05, 1, 0.98, 1.02, 1.32, 0.7].map((k) => k * r);
  return { pts: at.map((y) => new V3(0, y, 0)), rad, ts: at.map((y) => y / H), level: 0 };
}

function buildPalm(sp, variant, seed) {
  const H = sp.trunk.heights[variant], F = sp.fronds;
  const fronds = growFronds(sp, variant, seed), trunk = palmTrunk(sp, variant);
  const tips = fronds.filter((f) => !f.dry).flatMap((f) => frondFrames(f, [0.6, 1]).map(({ p }) => p));
  const crown = makeCrown(tips);
  const trunkAO = (p) => lerp(0.92, 0.45, smooth(H - 2.2, H - 0.2, p.y));
  const still = () => 0;
  const all = new TreeGeometryBuilder(), mid = new TreeGeometryBuilder(), far = new TreeGeometryBuilder();

  addTube(all, trunk, 9, 1, trunkAO, still, sp.trunk.boots);
  for (const f of fronds) {
    addFrond(all, f, { half: F.half, tile: sp.tile, ...(f.dry ? { fold: 0, rows: [0, 0.5, 1] } : { fold: F.fold, rows: F.rows }) });
  }
  const rng = mulberry32(seed + 5);
  for (let i = 0; i < (sp.dates || 0); i++) {
    const a = i * 2.39996 + rng(), out = new V3(Math.cos(a), 0, Math.sin(a));
    const up = new V3(out.x * 0.5, -1, out.z * 0.5).normalize(); // hanging
    const at = new V3(out.x * 0.22, H - 0.12, out.z * 0.22);
    for (const face of [out, new V3(-out.z, 0, out.x)]) {
      const across = face.clone().addScaledVector(up, -face.dot(up)).normalize();
      addCard(all, {
        at, up, face: across, size: 1.05, width: 0.75, tile: 'dates', mirror: rng() < 0.5, random: rng(), part: DATES, sway: 0.4
      }, (_, n) => ({ n: n.clone().addScaledVector(out, 0.8).normalize(), ao: 0.7 }));
    }
  }

  // Every other frond, a little wider; dead ones thinned out alike
  addTube(mid, trunk, 5, 3, trunkAO, still, sp.trunk.boots);
  fronds.forEach((f, i) => {
    if (i % 2 === 0) addFrond(mid, f, { rows: [0, 0.35, 0.7, 1], half: F.half * 1.1, fold: 0, tile: sp.midTile });
  });

  addTube(far, trunk, 3, trunk.pts.length - 1, trunkAO, still, sp.trunk.boots);
  const { size, at } = TILES[sp.side];
  addFarCrown(far, sp, crown, { width: size[0], height: size[1], y: H - at[1], ridge: H + 1.1, drop: 1.7 }, rng);
  return [all, mid, far];
}

// ---------------------------------------------------------------------------------------------------------------------
// Broad-leaved trees
// ---------------------------------------------------------------------------------------------------------------------

// Sway weight along the hierarchy: 0 on the trunk (whole-tree bend is height based), rising to 1 at the twig tips
function swayWeight(b, t) {
  switch (b.level) {
    case 0: return 0;
    case 1: return 0.18 * t;
    case 2: return 0.18 + 0.4 * t;
    default: return 0.58 + 0.4 * t;
  }
}

// Fine twig cards (lod 0) or larger branch cards (lod 1)
function placeCards(sp, branches, lod, rng, crown) {
  const R = (a, b) => a + (b - a) * rng();
  const cards = [];
  const outward = (p) => new V3(p.x - crown.C.x, (p.y - crown.C.y) * 0.6, p.z - crown.C.z).normalize();
  const orient = (p, d, droop) => {
    const o = outward(p);
    const up = d.clone().multiplyScalar(0.55).addScaledVector(o, 0.45)
      .add(new V3(R(-0.3, 0.3), R(-0.2, 0.3), R(-0.3, 0.3)));
    up.y -= droop;
    up.normalize();
    let face = o.clone().add(new V3(R(-0.9, 0.9), R(-0.6, 0.9), R(-0.9, 0.9))).normalize();
    face.addScaledVector(up, -face.dot(up));
    if (face.lengthSq() < 1e-4) face = new V3(0, 1, 0).cross(up);
    return { up, face: face.normalize() };
  };
  const size = TILES[sp.tile].size[1];
  if (lod === 0) {
    for (const b of branches) {
      if (b.level !== 3) continue;
      const n = sp.cards.perTwig;
      for (let k = 0; k < n; k++) {
        const t = lerp(0.4, 1.0, (k + R(0.3, 0.9)) / n);
        const a = along(b, t);
        const { up, face } = orient(a.p, a.d, sp.cards.droop);
        cards.push({ at: a.p, up, face, size: size * R(sp.cards.scale[0], sp.cards.scale[1]), tile: sp.tile });
      }
    }
    // a card at the end of every branch fills the gap between its twigs
    for (const b of branches) {
      if (b.level !== 2) continue;
      const a = along(b, 1);
      const { up, face } = orient(a.p, a.d, sp.cards.droop);
      cards.push({ at: a.p, up, face, size: size * R(0.9, 1.1), tile: sp.tile });
    }
  } else {
    for (const b of branches) {
      if (b.level !== 2) continue;
      for (const t of [0.42, 0.72, 1.0]) {
        const a = along(b, Math.min(1, t + R(-0.06, 0.04)));
        const { up, face } = orient(a.p, a.d, sp.cards.droop);
        const at = a.p.clone().addScaledVector(outward(a.p), 0.2);
        cards.push({ at, up, face, size: size * R(1.35, 1.6), tile: sp.tile });
      }
    }
  }
  return cards;
}

// Cards over the crown's shell in Fibonacci directions, fewer underneath, centred just inside it and facing out
function placeCanopy({ n, size }, crown, rng) {
  const R = (a, b) => a + (b - a) * rng();
  const s = (crown.R.x + crown.R.y + crown.R.z) / 3 * size;
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - (i + 0.5) / n * 1.55; // 1 .. -0.55
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const ph = i * 2.39996 + R(-0.2, 0.2);
    const dir = new V3(Math.cos(ph) * r, y, Math.sin(ph) * r);
    const center = crown.C.clone().add(dir.clone().multiply(crown.R).multiplyScalar(0.62));
    const face = dir.clone().add(new V3(R(-0.25, 0.25), R(-0.25, 0.25), R(-0.25, 0.25))).normalize();
    let up = new V3(0, 1, 0).addScaledVector(face, -face.y);
    if (up.lengthSq() < 1e-3) up = new V3(1, 0, 0);
    up.normalize().applyAxisAngle(face, R(-0.5, 0.5));
    const at = center.clone().addScaledVector(up, -s * 0.5);
    return { at, up, face, size: s, tile: 'clump', mirror: rng() < 0.5, random: rng() };
  });
}

function buildTree(sp, _variant, seed) {
  const branches = growTree(sp, seed);
  // Crown from the full-detail foliage: card anchors pushed out by half a card
  const rngC = mulberry32(seed ^ 0x5bd1e995);
  const twigs = branches.filter((b) => b.level === 3).map((b) => b.pts[b.pts.length - 1]);
  const cards0 = placeCards(sp, branches, 0, rngC, makeCrown(twigs));
  const crown = makeCrown(cards0.flatMap((c) => [0.5, 0.9].map((k) => c.at.clone().addScaledVector(c.up, c.size * k))));
  // The canopy's shape, texture orientation and wind phase stay the same in both levels
  const canopy = sp.canopy ? placeCanopy(sp.canopy, crown, mulberry32(seed + 2 * 31337)) : [];
  const aoAt = (p) => crown.barkAO(p);

  const levels = [0, 1, 2].map((lod) => {
    const gb = new TreeGeometryBuilder(), rng = mulberry32(seed + lod * 31337);
    // Small twigs are drawn in the leaf cards; simplify the remaining bark with distance.
    for (const b of branches) {
      if (lod === 0 && b.level <= 2) addTube(gb, b, [6, 4, 3][b.level], [1, 3, 4][b.level], aoAt, swayWeight);
      else if (lod === 1 && b.level <= 1) addTube(gb, b, 3, b.level === 0 ? 4 : 8, aoAt, swayWeight);
      else if (lod === 2 && b.level === 0) addTube(gb, b, 3, b.pts.length - 1, aoAt, swayWeight);
    }
    if (lod < 2) {
      const cards = (lod === 0 ? cards0 : placeCards(sp, branches, 1, rng, crown))
        .map((c) => ({ ...c, mirror: rng() < 0.5, random: rng() })).filter((_, i) => lod === 0 || i % 2 === 0);
      for (const c of [...cards, ...canopy]) addCard(gb, c, crown.shade);
    } else {
      const width = (crown.R.x + crown.R.z) * 1.04, height = crown.R.y * 2.08;
      const { C: { y }, R: { y: r } } = crown;
      addFarCrown(gb, sp, crown, { width, height, y: y - height / 2, ridge: y + r * 0.75, drop: r }, rng);
    }
    return gb;
  });
  return levels;
}

// ---------------------------------------------------------------------------------------------------------------------
// Clipped shrubs: a solid of leaves with rounded edges, and sprigs the shears have missed
// ---------------------------------------------------------------------------------------------------------------------
function buildClipped(sp, variant, seed) {
  const { half: [a, b, c], y, power, stem } = sp.shapes[variant], C = new V3(0, y, 0);
  // Point and normal on the superellipsoid |x / a|^power + |y / b|^power + |z / c|^power = 1 in a direction
  const surface = (d) => {
    const k = [d.x / a, d.y / b, d.z / c].map((v) => Math.pow(Math.abs(v), power));
    const p = d.clone().multiplyScalar(Math.pow(k[0] + k[1] + k[2], -1 / power));
    const g = (v, r) => Math.sign(v) * Math.pow(Math.abs(v) / r, power - 1) / r;
    const uneven = 1 + 0.035 * Math.sin(p.x * 5.1 + p.y * 3.7) * Math.sin(p.z * 4.3 + p.y * 2.9 + 1);
    return { p: p.clone().multiplyScalar(uneven).add(C), n: new V3(g(p.x, a), g(p.y, b), g(p.z, c)).normalize() };
  };
  const shade = (p) => 0.5 + 0.5 * smooth(-1, 0.4, (p.y - y) / b);
  const axes = [[a, b, c], [b, c, a], [c, a, b]];
  const vec = (axis, u, v, w) => new V3(...[[u, v, w], [w, u, v], [v, w, u]][axis]);

  // Each face of the bounding box cut into cells of about `cell` m, pushed onto the surface; one leafy tile per cell
  const solid = (gb, cell, least) => {
    axes.forEach(([hu, hv, hw], axis) => {
      const nu = Math.max(least, Math.round(2 * hu / cell)), nv = Math.max(least, Math.round(2 * hv / cell));
      for (const way of [-1, 1]) {
        if (!stem && axis === 2 && way < 0) continue; // on the ground
        for (let i = 0; i < nu; i++) {
          for (let j = 0; j < nv; j++) {
            const base = gb.pos.length / 3;
            for (const [di, dj] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
              // evenly over the face for a hedge, by angle for a ball
              const at = (k, n) => (power > 4 ? k / n * 2 - 1 : Math.tan((k / n - 0.5) * Math.PI / 2));
              const { p, n } = surface(vec(axis, at(i + di, nu) * hu, at(j + dj, nv) * hv, way * hw));
              const [s, t] = tileUV(TILES.hedge, di, dj);
              gb.vertex(p, n, s, t, SOLID, shade(p), 0.25, 0.5);
            }
            gb.idx.push(...(way > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((k) => base + k));
          }
        }
      }
    });
  };
  const trunk = {
    pts: [0, 0.1, y].map((v) => new V3(0, v, 0)), rad: [stem * 1.6, stem, stem * 0.9], ts: [0, 0.1, 1], level: 0
  };
  const levels = [[0.55, 4, 54], [1.1, 2, 0], [2.2, 1, 0]].map(([cell, least, sprigs], lod) => {
    const gb = new TreeGeometryBuilder(), rng = mulberry32(seed + lod), R = (lo, hi) => lo + (hi - lo) * rng();
    if (stem) addTube(gb, trunk, lod ? 3 : 6, lod ? 2 : 1, () => 0.8, () => 0);
    solid(gb, cell, stem && lod < 2 ? least : Math.min(least, 2));
    for (let i = 0; i < sprigs; i++) {
      const d = new V3(R(-1, 1) * a, R(stem ? -0.7 : -0.2, 1) * b, R(-1, 1) * c), { p, n } = surface(d);
      const up = n.clone().add(new V3(R(-0.7, 0.7), R(-0.2, 0.7), R(-0.7, 0.7))).normalize();
      const face = new V3().crossVectors(up, new V3(R(-1, 1), R(-1, 1), R(-1, 1))).normalize();
      addCard(gb, {
        at: p.addScaledVector(n, -0.16), up, face, size: R(0.24, 0.36), tile: sp.tile, mirror: rng() < 0.5, random: rng(), sway: 0.4
      }, () => ({ n, ao: 0.95 }));
    }
    return gb;
  });
  return levels;
}

/** The geometries of a species and variant for the three levels of detail */
function buildTreeGeometries(speciesIndex, variant) {
  const sp = SPECIES[speciesIndex], build = { palm: buildPalm, tree: buildTree, clipped: buildClipped }[sp.kind];
  return build(sp, variant, speciesSeed(speciesIndex, variant)).map((gb, lod) => {
    const g = gb.build();
    g.userData = { species: sp.name, variant, lod, triangles: gb.idx.length / 3 };
    return g;
  });
}

// =====================================================================================================================
// 5. TREE FIELD: per-tree level of detail, with spatial cells culled separately in the view and shadow passes
// =====================================================================================================================
const TREE_CELL_SIZE = 200;
const LOD_NEAR = 105; // full detail within (m)
const LOD_MID = 420; // coarse cards & branches within; whole-crown cards beyond
const LOD_HYSTERESIS = 6;
// Draw distance per tier (0 parks and lawns, 1 main roads, 2 narrow streets); at street level everything beyond
// LOW_CUTOFF is behind the buildings anyway
const MAX_DIST = [3000, 1600, 950];
const LOW_CUTOFF = 1150;

/**
 * Placement check against `colliders`: returns a function telling whether a box { min, max } is clear of them all, by
 * their real outlines.
 */
function createClearance(colliders) {
  const cellSize = 64;
  const cells = new Map();
  for (const c of colliders) {
    for (let x = Math.floor(c.minX / cellSize); x <= Math.floor(c.maxX / cellSize); x++) {
      for (let z = Math.floor(c.minZ / cellSize); z <= Math.floor(c.maxZ / cellSize); z++) {
        const key = `${x},${z}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(c);
      }
    }
  }
  return (bounds) => {
    const { min, max } = bounds;
    for (let x = Math.floor(min.x / cellSize); x <= Math.floor(max.x / cellSize); x++) {
      for (let z = Math.floor(min.z / cellSize); z <= Math.floor(max.z / cellSize); z++) {
        for (const c of cells.get(`${x},${z}`) || []) {
          if (min.y >= c.maxY || max.y <= (c.minY ?? 0)
            || min.x >= c.maxX || max.x <= c.minX || min.z >= c.maxZ || max.z <= c.minZ) continue;
          if (c.polygon && !polygonBoxOverlaps(c.polygon, (min.x + max.x) / 2, (min.z + max.z) / 2,
            (max.x - min.x) / 2, (max.z - min.z) / 2)) continue;
          if (c.obb) {
            const o = c.obb;
            const dx = (min.x + max.x) * 0.5 - o.cx, dz = (min.z + max.z) * 0.5 - o.cz;
            const hx = (max.x - min.x) * 0.5, hz = (max.z - min.z) * 0.5;
            // Also test the building's axes, so its enclosing box doesn't block an angled sidewalk.
            if (Math.abs(dx * o.cs - dz * o.sn) >= o.hx + hx * Math.abs(o.cs) + hz * Math.abs(o.sn)
              || Math.abs(dx * o.sn + dz * o.cs) >= o.hz + hx * Math.abs(o.sn) + hz * Math.abs(o.cs)) continue;
          }
          return false;
        }
      }
    }
    return true;
  };
}

/**
 * The tree of a site ({ x, z, scale, species, variant?, yaw?, sx?, sz? }) as it is built:
 * { species, variant, yaw, sx, sy, sz }
 */
function treeShape(t) {
  const species = Math.min(SPECIES.length - 1, Math.max(0, t.species || 0)), sp = SPECIES[species];
  const r1 = hashPos(t.x, 1.3, t.z), r2 = hashPos(t.z, 7.1, t.x), r3 = hashPos(t.x + t.z, 3.3, 0.7);
  const vary = sp.kind === 'tree' ? 1 : 0.3; // palms are planted, and shrubs clipped, to one size
  const s = t.scale * (1 + (r1 - 0.5) * 0.2 * vary);
  return {
    species,
    variant: t.variant ?? Math.floor(hashPos(t.x, 5.9, t.z) * variantsOf(sp)),
    yaw: t.yaw ?? r2 * Math.PI * 2,
    sx: s * (1 + (r3 - 0.5) * 0.2 * vary) * (t.sx || 1),
    sy: s * (1 + (r1 - 0.5) * 0.24 * vary),
    sz: s * (1 + (r2 - 0.5) * 0.2 * vary) * (t.sz || 1)
  };
}

/**
 * Builds the instanced tree field for `sites` ({ x, y, z, scale, species, variant?, yaw?, sx?, sz?, tier? }), leaving out
 * those whose trunk or crown would reach into a collider; `start`: where the first view is. Call
 * `update(cameraPosition)` from the frame loop to keep each tree's level of detail up to date. Returns
 * { group, material, atlas, sites (accepted placements), update(cameraPosition) }.
 */
const createTreeField = (scene, sites, colliders, start) => finish(layTreeField(scene, sites, colliders, start));

let _foliage = null; // { atlas, material }: all areas share them
function foliage() {
  if (!_foliage) {
    const atlas = createLeafAtlas();
    _foliage = { atlas, material: createTreeMaterial(atlas.texture) };
  }
  return _foliage;
}

/** The same in slices (js/slices.js). Sites that are `potted` stand in something solid and are not asked for room. */
function* layTreeField(_scene, sites, colliders = [], start = { x: 0, z: 0 }) {
  const group = new THREE.Group();
  group.name = 'Trees';
  const { atlas, material } = foliage();

  // Geometries: [species][variant][lod]
  const geos = [];
  for (const [s, sp] of SPECIES.entries()) {
    geos.push([]);
    for (let v = 0; v < variantsOf(sp); v++) {
      geos[s].push(buildTreeGeometries(s, v));
      yield;
    }
  }
  const clearOfBuildings = createClearance(colliders);
  // Stem and foliage apart: a palm may stand close by a low roof, its crown over it
  const treeBounds = geos.map((variants) => variants.map(([near]) => {
    const { position, aTree } = near.attributes, stem = [], foliage = [];
    for (let i = 0; i < position.count; i++) {
      (aTree.array[i * 4] === BARK ? stem : foliage).push(new V3(...position.array.subarray(i * 3, i * 3 + 3)));
    }
    const height = near.boundingBox.max.y;
    // Maximum wind sway, with clearance for flutter and facade trim.
    const margin = Math.hypot(0.2, 0.06) * Math.hypot(0.86, 0.51) * (height / 11) ** 2 + 0.5;
    const boxes = [stem, foliage].filter((points) => points.length).map((points) => new THREE.Box3().setFromPoints(points));
    return { boxes, margin };
  }));
  yield;
  const worldBounds = new THREE.Box3();
  const plantedSites = new Set();

  // Allocate for candidate sites; N counts only trees clear of buildings.
  const capacity = sites.length;
  let N = 0;
  const mats = new Float32Array(capacity * 16);
  const data = new Float32Array(capacity * 4);
  const px = new Float32Array(capacity);
  const py = new Float32Array(capacity);
  const pz = new Float32Array(capacity);
  const meshOf = new Int32Array(capacity * 3); // mesh index per level
  const tier = new Uint8Array(capacity);
  const lod = new Uint8Array(capacity).fill(255);

  // Shared geometry types per species, variant and level.
  const types = [];
  const makeType = (geo, name) => {
    const height = Math.max(Math.abs(geo.boundingBox.min.y), Math.abs(geo.boundingBox.max.y));
    // The material adds wind after the instance transform: height-squared lean/rock, plus bob and flutter.
    const windPadding = Math.hypot(0.2, 0.06) * Math.hypot(0.86, 0.51) * (height / 11) ** 2 + 2;
    const type = { geo, name, windPadding, meshes: [] };
    types.push(type);
    return type;
  };
  const typeOf = geos.map((variants, s) => variants.map((levels, v) =>
    levels.map((geo, l) => makeType(geo, `Trees_${SPECIES[s].name}_v${v}_lod${l}`))));
  const cells = new Map();
  const meshes = [];
  const counts = [];

  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  yield* inSlices(sites, 200, (t) => {
    const { species, variant, yaw, sx, sy, sz } = treeShape(t), { boxes, margin } = treeBounds[species][variant];
    const r1 = hashPos(t.x, 1.3, t.z), r2 = hashPos(t.z, 7.1, t.x), r3 = hashPos(t.x + t.z, 3.3, 0.7);
    dummy.position.set(t.x, t.y || 0, t.z);
    dummy.rotation.set(0, yaw, 0);
    // Beside a wall a younger, slimmer one may still fit
    const fits = [1, 0.7].some((slim) => {
      dummy.scale.set(sx * slim, sy, sz * slim);
      dummy.updateMatrix();
      return t.potted || boxes.every((box) => clearOfBuildings(worldBounds.copy(box).applyMatrix4(dummy.matrix).expandByScalar(margin)));
    });
    if (!fits) return;
    const i = N++;
    plantedSites.add(t);
    dummy.matrix.toArray(mats, i * 16);
    tint.setHex(SPECIES[species].tints[Math.floor(r3 * 2.999)]).multiplyScalar(0.86 + r1 * 0.28);
    data.set([tint.r, tint.g, tint.b, species + r2 * 0.999], i * 4);
    px[i] = t.x;
    py[i] = (t.y || 0) + 6 * t.scale; // about the middle of a crown
    pz[i] = t.z;
    tier[i] = Math.min(2, t.tier || 0);
    const cellX = Math.floor(t.x / TREE_CELL_SIZE);
    const cellZ = Math.floor(t.z / TREE_CELL_SIZE);
    const cellKey = (cellX + 32768) * 65536 + (cellZ + 32768);
    let cell = cells.get(cellKey);
    if (!cell) {
      const label = `${cellX},${cellZ}`;
      const cellGroup = new THREE.Group();
      cellGroup.name = `TreeCell_${label}`;
      cellGroup.visible = false;
      group.add(cellGroup);
      cell = { group: cellGroup, label, trees: [], meshes: new Map() };
      cells.set(cellKey, cell);
    }
    cell.trees.push(i);
    for (let l = 0; l < 3; l++) {
      const type = typeOf[species][variant][l];
      let index = cell.meshes.get(type);
      if (index === undefined) {
        index = meshes.length;
        meshes.push({ type, cell, name: `${type.name}_${cell.label}`, capacity: 0 });
        cell.meshes.set(type, index);
      }
      meshOf[i * 3 + l] = index;
      meshes[index].capacity++;
    }
  });

  // Finalize per-cell 3D bounding spheres, tier cutoffs, and typed index arrays for cell-hierarchical LOD checks.
  const cellList = Array.from(cells.values(), (cell) => {
    const trees = Int32Array.from(cell.trees);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let maxCutoffAloft = 0;
    let minCutoffAloft = Infinity;
    for (let k = 0; k < trees.length; k++) {
      const i = trees[k];
      const x = px[i], y = py[i], z = pz[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      const td = MAX_DIST[tier[i]];
      if (td > maxCutoffAloft) maxCutoffAloft = td;
      if (td < minCutoffAloft) minCutoffAloft = td;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    let maxR2 = 0;
    for (let k = 0; k < trees.length; k++) {
      const i = trees[k];
      const dx = px[i] - cx, dy = py[i] - cy, dz = pz[i] - cz;
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 > maxR2) maxR2 = r2;
    }
    cell.trees = trees;
    cell.meshIndices = Int32Array.from(cell.meshes.values());
    cell.cx = cx;
    cell.cy = cy;
    cell.cz = cz;
    cell.radius = Math.sqrt(maxR2) + 1e-3;
    cell.maxCutoffAloft = maxCutoffAloft;
    cell.maxCutoffLow = Math.min(maxCutoffAloft, LOW_CUTOFF);
    cell.minCutoffAloft = minCutoffAloft;
    cell.minCutoffLow = Math.min(minCutoffAloft, LOW_CUTOFF);
    cell.uniformLod = 255;
    return cell;
  });

  yield;
  const instanced = [];
  yield* inSlices(meshes, 200, (m) => {
    const geo = new THREE.BufferGeometry();
    for (const name of Object.keys(m.type.geo.attributes)) geo.setAttribute(name, m.type.geo.attributes[name]);
    geo.setIndex(m.type.geo.index);
    geo.boundingSphere = m.type.geo.boundingSphere;
    geo.boundingBox = m.type.geo.boundingBox;
    const cap = m.capacity;
    // Static usage on purpose: three.js re-uploads a DynamicDrawUsage attribute in every render pass of every frame
    // (both shadow cascades + the scene pass, ~7 MB/frame here). rebuild() uploads just the instances in use, and only
    // when the levels change.
    const treeData = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    geo.setAttribute('aTreeData', treeData);
    const mesh = new THREE.InstancedMesh(geo, material, cap);
    mesh.name = m.name;
    mesh.count = 0;
    mesh.visible = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    m.cell.group.add(mesh);
    m.type.meshes.push(mesh);
    counts.push(0);
    instanced.push(mesh);
  });

  const last = new V3(Infinity, Infinity, Infinity); // where update() last looked from

  // Repack only cells whose trees changed level; the meshes and their buffer capacities stay fixed.
  const dirtyCells = new Set();
  function rebuild() {
    for (const cell of dirtyCells) {
      const mIndices = cell.meshIndices;
      if (cell.uniformLod === 255) {
        for (let m = 0; m < mIndices.length; m++) {
          const mi = mIndices[m];
          counts[mi] = 0;
          const mesh = instanced[mi];
          mesh.count = 0;
          mesh.visible = false;
        }
        cell.group.visible = false;
        continue;
      }
      for (let m = 0; m < mIndices.length; m++) counts[mIndices[m]] = 0;
      const trees = cell.trees;
      for (let k = 0; k < trees.length; k++) {
        const i = trees[k];
        const l = lod[i];
        if (l === 255) continue;
        const mi = meshOf[i * 3 + l];
        const mesh = instanced[mi];
        const c = counts[mi]++;
        const dstM = mesh.instanceMatrix.array;
        const srcM = i * 16;
        const dstMOff = c * 16;
        for (let j = 0; j < 16; j++) dstM[dstMOff + j] = mats[srcM + j];
        const dstD = mesh.geometry.attributes.aTreeData.array;
        const srcD = i * 4;
        const dstDOff = c * 4;
        dstD[dstDOff] = data[srcD];
        dstD[dstDOff + 1] = data[srcD + 1];
        dstD[dstDOff + 2] = data[srcD + 2];
        dstD[dstDOff + 3] = data[srcD + 3];
      }
      let visible = false;
      for (let m = 0; m < mIndices.length; m++) {
        const mi = mIndices[m];
        const mesh = instanced[mi];
        const n = counts[mi];
        mesh.count = n;
        mesh.visible = n > 0;
        if (n > 0) {
          visible = true;
          for (const attr of [mesh.instanceMatrix, mesh.geometry.attributes.aTreeData]) {
            attr.clearUpdateRanges();
            attr.addUpdateRange(0, n * attr.itemSize);
            attr.needsUpdate = true;
          }
          mesh.computeBoundingSphere();
          mesh.boundingSphere.radius += meshes[mi].type.windPadding;
        }
      }
      // Hidden cells avoid traversing all their dormant species/variant/LOD meshes in every render pass.
      cell.group.visible = visible;
    }
    dirtyCells.clear();
  }

  // Squared LOD and hysteresis thresholds eliminate per-tree Math.sqrt and temporary array allocations. setReach() draws
  // the levels nearer (quality.js); how far away trees are drawn at all stays, or the horizon would lose them
  let near, mid, NEAR_SQ, NEAR_LO_SQ, NEAR_HI_SQ, MID_SQ, MID_LO_SQ, MID_HI_SQ;
  function setReach(share) {
    if (near === LOD_NEAR * share) return;
    near = LOD_NEAR * share;
    mid = LOD_MID * share;
    NEAR_SQ = near * near;
    NEAR_LO_SQ = (near - LOD_HYSTERESIS) * (near - LOD_HYSTERESIS);
    NEAR_HI_SQ = (near + LOD_HYSTERESIS) * (near + LOD_HYSTERESIS);
    MID_SQ = mid * mid;
    MID_LO_SQ = (mid - LOD_HYSTERESIS) * (mid - LOD_HYSTERESIS);
    MID_HI_SQ = (mid + LOD_HYSTERESIS) * (mid + LOD_HYSTERESIS);
    last.set(Infinity, Infinity, Infinity); // the next update() looks at every cell
  }
  const MAX_DIST_LOW = MAX_DIST.map((d) => Math.min(d, LOW_CUTOFF));
  const MAX_SQ_ALOFT = MAX_DIST.map((d) => d * d);
  const MAX_LO_SQ_ALOFT = MAX_DIST.map((d) => (d - LOD_HYSTERESIS) * (d - LOD_HYSTERESIS));
  const MAX_HI_SQ_ALOFT = MAX_DIST.map((d) => (d + LOD_HYSTERESIS) * (d + LOD_HYSTERESIS));
  const MAX_SQ_LOW = MAX_DIST_LOW.map((d) => d * d);
  const MAX_LO_SQ_LOW = MAX_DIST_LOW.map((d) => (d - LOD_HYSTERESIS) * (d - LOD_HYSTERESIS));
  const MAX_HI_SQ_LOW = MAX_DIST_LOW.map((d) => (d + LOD_HYSTERESIS) * (d + LOD_HYSTERESIS));

  function setCellUniformLod(cell, target) {
    if (cell.uniformLod === target) return false;
    const trees = cell.trees;
    let cellChanged = false;
    for (let k = 0; k < trees.length; k++) {
      const i = trees[k];
      if (lod[i] !== target) {
        lod[i] = target;
        cellChanged = true;
      }
    }
    cell.uniformLod = target;
    if (cellChanged) dirtyCells.add(cell);
    return cellChanged;
  }

  // Cell-hierarchical LOD update (3D distance to mid-crown) with exact hysteresis at every boundary.
  const cam = new V3();
  function update(position) {
    cam.copy(position);
    if (cam.distanceToSquared(last) < 16) return false;
    last.copy(cam);
    const camX = cam.x, camY = cam.y, camZ = cam.z;
    const low = camY < 40;
    const maxSq = low ? MAX_SQ_LOW : MAX_SQ_ALOFT;
    const maxLoSq = low ? MAX_LO_SQ_LOW : MAX_LO_SQ_ALOFT;
    const maxHiSq = low ? MAX_HI_SQ_LOW : MAX_HI_SQ_ALOFT;
    let changed = false;

    for (let ci = 0; ci < cellList.length; ci++) {
      const cell = cellList[ci];
      const cdx = cell.cx - camX;
      const cdy = cell.cy - camY;
      const cdz = cell.cz - camZ;
      const centerDist = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz);
      const minD = centerDist - cell.radius;
      const maxDCell = centerDist + cell.radius;
      const cellMaxCutoff = low ? cell.maxCutoffLow : cell.maxCutoffAloft;

      // Fast-path cells lying wholly outside the cutoff or wholly inside a single interior LOD band.
      if (minD >= cellMaxCutoff + LOD_HYSTERESIS) {
        if (setCellUniformLod(cell, 255)) changed = true;
        continue;
      }
      if (maxDCell < near - LOD_HYSTERESIS) {
        if (setCellUniformLod(cell, 0)) changed = true;
        continue;
      }
      if (minD >= near + LOD_HYSTERESIS && maxDCell < mid - LOD_HYSTERESIS) {
        if (setCellUniformLod(cell, 1)) changed = true;
        continue;
      }
      const cellMinCutoff = low ? cell.minCutoffLow : cell.minCutoffAloft;
      if (minD >= mid + LOD_HYSTERESIS && maxDCell < cellMinCutoff - LOD_HYSTERESIS) {
        if (setCellUniformLod(cell, 2)) changed = true;
        continue;
      }

      // Only cells straddling an LOD / hysteresis boundary evaluate per-tree squared distances.
      const trees = cell.trees;
      let cellChanged = false;
      let firstLod = 0;
      let allSame = true;
      for (let k = 0; k < trees.length; k++) {
        const i = trees[k];
        const dx = px[i] - camX;
        const dy = py[i] - camY;
        const dz = pz[i] - camZ;
        const d2 = dx * dx + dy * dy + dz * dz;
        const t = tier[i];
        const cur = lod[i];
        const curL = cur === 255 ? 3 : cur;
        let nextL = d2 < NEAR_SQ ? 0 : d2 < MID_SQ ? 1 : d2 < maxSq[t] ? 2 : 3;
        if (nextL - curL === 1) {
          const hiSq = curL === 0 ? NEAR_HI_SQ : curL === 1 ? MID_HI_SQ : maxHiSq[t];
          if (d2 < hiSq) nextL = curL;
        } else if (curL - nextL === 1) {
          const loSq = nextL === 0 ? NEAR_LO_SQ : nextL === 1 ? MID_LO_SQ : maxLoSq[t];
          if (d2 > loSq) nextL = curL;
        }
        const next = nextL === 3 ? 255 : nextL;
        if (next !== cur) {
          lod[i] = next;
          cellChanged = true;
        }
        if (k === 0) firstLod = next;
        else if (next !== firstLod) allSame = false;
      }
      cell.uniformLod = allSame ? firstLod : -1;
      if (cellChanged) {
        dirtyCells.add(cell);
        changed = true;
      }
    }

    if (changed) rebuild();
    return changed;
  }

  // Levels for the view at the start, so the precompile pass sees the tree meshes
  setReach(1);
  update(new V3(start.x, 10, start.z));

  // Precompile one visible representative per geometry; the other cells use exactly the same pipeline.
  for (const type of types) {
    const representative = type.meshes.find((mesh) => mesh.visible) || type.meshes[0];
    for (const mesh of type.meshes) if (mesh !== representative) mesh.userData.sharesPipelineWith = representative;
  }

  // Tree placements are world-space instance matrices; the field, cells and meshes keep identity transforms.
  // Freezing both avoids recomputing thousands of dormant objects in every view and shadow pass.
  group.traverse((object) => {
    object.matrixAutoUpdate = false;
    object.matrixWorldAutoUpdate = false;
  });

  const stats = {
    trees: N,
    triangles: geos.map((v) => v.map((l) => l.map((g) => g.userData.triangles)))
  };
  return { group, material, atlas, update, setReach, meshes: instanced, stats, sites: plantedSites };
}

export { createTreeField, foliage, layTreeField, createClearance, createLeafAtlas, buildTreeGeometries, treeShape, SPECIES as TREE_SPECIES };
