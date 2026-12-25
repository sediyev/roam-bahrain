import * as THREE from 'three/webgpu';
import { KIND, Shapes, block, boxCollider, frame, lineColliders, quad, showNear, walk } from './south-materials.js';
import { look, outlineCollider } from './marassi-shapes.js';
import { AIRPORT, PAVED, airfieldHeight, unpack } from './south-map.js';
import { distToSegment } from './polygon.js';

// Bahrain International Airport on Muharraq: the terminal of 2021 under its sweeping roof, the raised road to its
// departures, the pier with its bridges, the control tower, the car park, and the airfield with runways, taxiways, marks and
// lights. Outlines and lines come from the map (js/south-map.js); the roof that rises to a sharp front edge far out over the
// road, the leaning glass and the slim white columns from a photograph of the southern corner. The waves of the roof
// behind, the tower's place (in the notch the map shows in the terminal's front) and all heights are judgement.

const FAR = 6500; // m
const TOP = PAVED + 0.02;
const plain = (hex, flood = 0.3, polish = 0) => look(hex, KIND.plain, polish, flood);
const LOOKS = {
  field: look(0x8b8780, KIND.soil, 0.3, 0.1),
  apron: look(0xaaa69c, KIND.soil, 0.22, 0.4),
  sand: look(0xc6b48f, KIND.soil, 0.7, 0.05),
  runway: look(0x5b5a58, KIND.track, 29.5, 0.1),
  mark: look(0xe6e4de, KIND.soil, 0.15, 0.2),
  yellow: look(0xd9a91c, KIND.soil, 0.1, 0.25),
  edge: look(0xfff3dc, KIND.lamp, 6),
  blue: look(0x2f63ff, KIND.lamp, 5),
  green: look(0x38e07a, KIND.lamp, 5),
  red: look(0xff3a2a, KIND.lamp, 5),
  roof: plain(0xdcd8ce, 0.22, 0.25),
  soffit: plain(0xc9bfae, 0.55, -0.12),
  glass: look(0x15304a, KIND.glass, -0.95),
  sky: look(0x2a3c48, KIND.glass, 0.35),
  stone: plain(0xcbb99c, 0.3),
  metal: plain(0xb9bcbc, 0.3, 0.45),
  white: plain(0xe8e7e2, 0.45, 0.15),
  concrete: plain(0xc3bdb0, 0.28),
  road: look(0x5c5b59, KIND.soil, 0.3, 0.45),
  clad: look(0xbfa98a, KIND.slats, 0.05, 0.3),
  open: look(0xbfa98a, KIND.slats, 0.42, 0.3),
  dark: plain(0x33373a, 0.1),
  under: look(0xfff1d8, KIND.lamp, 1.8),
  rubber: plain(0x2b2c2e, 0.1)
};

// The terminal's own frame: u along its front from the northwest corner to the southeast one, v into the building towards
// the runway. Main hall u 0 .. 263, v 0 .. 216, the pier across its back u -353 .. 644, v 217 .. 259
const FRONT = [{ x: 5300.6, z: -3546.7 }, { x: 5523, z: -3405.7 }];
const HALL = { length: 263.3, depth: 217 }, PIER = { from: -353.3, to: 643, v0: 217, v1: 259, top: 13.2 };
const FINGERS = [-340, -256, -172, -76, 8, 91, 176, 260, 344, 452, 548]; // u of the bridges' roots, from the map
const NOTCH = { u0: 115.5, u1: 148.5, v: 28.8 }; // where the control tower stands
const terminalFrame = () => frame(FRONT[0], FRONT[1], [{ x: 5520, z: -3700 }]);

const DECK = { y: 7.6, near: 1.5, far: 33.5, half: 4.4 };
  // the departures road: its height, how far out it reaches, half a ramp

// ---------------------------------------------------------------------------------------------------------------------
// The airfield
// ---------------------------------------------------------------------------------------------------------------------
const toLine = (list) => walk(unpack(AIRPORT, list));

function layField(f) {
  f.casting = false;
  const ring = unpack(AIRPORT, AIRPORT.ring);
  // Every place has one surface only: two sheets on each other would flicker from the air
  for (const [outer, ...holes] of AIRPORT.rest) f.ground(unpack(AIRPORT, outer), PAVED, LOOKS.field,
    holes.map((hole) => unpack(AIRPORT, hole)));
  for (const list of AIRPORT.aprons) f.ground(unpack(AIRPORT, list), PAVED, LOOKS.apron);
  for (const list of AIRPORT.sand) f.ground(unpack(AIRPORT, list), PAVED, LOOKS.sand);
  ring.forEach((a, i) => f.wall(a, ring[(i + 1) % ring.length], -0.02, PAVED, LOOKS.concrete));
  // The runway 12L / 30R, 60 m wide
  f.sweep(strip(AIRPORT.runway, 60), [[-30, TOP, -30], [30, TOP, 30]], LOOKS.runway);
  f.casting = true;
}

// A straight line cut into even pieces
function strip(list, most) {
  const [a, b] = unpack(AIRPORT, list), l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(l / most);
  return walk(Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / n, z: a.z + (b.z - a.z) * i / n })));
}

// Strokes of the figures on the runway, on a grid 2 wide and 4 high
const FIGURES = {
  0: [[0, 0, 2, 0], [2, 0, 2, 4], [2, 4, 0, 4], [0, 4, 0, 0]], 1: [[1, 0, 1, 4]], 2: [[0, 4, 2, 4], [2, 4, 2, 2],
    [2, 2, 0, 2], [0, 2, 0, 0], [0, 0, 2, 0]],
  3: [[0, 4, 2, 4], [2, 4, 2, 0], [2, 0, 0, 0], [0.5, 2, 2, 2]], L: [[0, 4, 0, 0], [0, 0, 2, 0]],
  R: [[0, 0, 0, 4], [0, 4, 2, 4], [2, 4, 2, 2], [2, 2, 0, 2], [0.7, 2, 2, 0]]
};

function markRunway(f) {
  f.casting = false;
  const line = strip(AIRPORT.runway, 1e5), [a, b] = line, L = b.s, y = TOP + 0.012, DISPLACED = 305;
  // s metres from the end one lands at, d to the right for who lands
  const ends = [(s, d) => [a.x + (b.x - a.x) * s / L + a.nx * d, y, a.z + (b.z - a.z) * s / L + a.nz * d], (s,
    d) => [b.x + (a.x - b.x) * s / L - a.nx * d, y, b.z + (a.z - b.z) * s / L - a.nz * d]];
  const bar = (at, s0, s1, d0, d1) => f.add([at(s0, d0), at(s1, d0), at(s1, d1), at(s0, d1)], [0, 1, 0], LOOKS.mark);
  const stroke = (at, s0, d0, s1, d1, w) => {
    const l = Math.hypot(s1 - s0, d1 - d0), ps = -(d1 - d0) / l * w, pd = (s1 - s0) / l * w, es = (s1 - s0) / l * w,
      ed = (d1 - d0) / l * w;
    f.add([at(s0 - es + ps, d0 - ed + pd), at(s1 + es + ps, d1 + ed + pd), at(s1 + es - ps, d1 + ed - pd),
      at(s0 - es - ps, d0 - ed - pd)], [0, 1, 0], LOOKS.mark);
  };
  for (const [k, at] of ends.entries()) {
    bar(at, DISPLACED, DISPLACED + 1.8, -29, 29);
    for (let i = 0; i < 8; i++) for (const s of [-1, 1]) bar(at, DISPLACED + 6, DISPLACED + 36, s * (2.6 + i * 3.4),
      s * (4.4 + i * 3.4));
    [...(k ? '30' : '12')].forEach((c, i) => {
      for (const [x0, y0, x1, y1] of FIGURES[c]) stroke(at, DISPLACED + 58 + y0 * 3.4, -7.4 + i * 9.4 + x0 * 2.6,
        DISPLACED + 58 + y1 * 3.4, -7.4 + i * 9.4 + x1 * 2.6, 0.75);
    });
    for (const [x0, y0, x1, y1] of FIGURES[k ? 'R' : 'L']) stroke(at, DISPLACED + 43 + y0 * 2.4, -2.4 + x0 * 2.4,
      DISPLACED + 43 + y1 * 2.4, -2.4 + x1 * 2.4, 0.7);
    for (const s of [-1, 1]) {
      bar(at, DISPLACED + 400, DISPLACED + 455, s * 9, s * 17); // where one aims
      for (const [from, n] of [[150, 3], [300, 2], [600, 1], [750, 1]]) for (let i = 0; i < n; i++) bar(at,
        DISPLACED + from, DISPLACED + from + 22.5, s * (9 + i * 4.6), s * (12 + i * 4.6));
    }
    // Arrows before the displaced threshold
    for (let s = 30; s < DISPLACED - 40; s += 60) {
      bar(at, s, s + 22, -0.45, 0.45);
      for (const e of [-1, 1]) stroke(at, s + 24, 0, s + 15, e * 4.5, 0.45);
    }
  }
  for (let s = DISPLACED + 110; s < L - DISPLACED - 100; s += 50) bar(ends[0], s, s + 30, -0.45, 0.45);
  f.casting = true;
}

// Yellow lines along the taxiways, and the lights: white along the runway, green and red at its ends, blue along taxiways
function markTaxiways(f, lamps) {
  f.casting = lamps.casting = false;
  const lines = AIRPORT.taxi.map(toLine), light = (x, z, surface, size = 0.16) => {
    for (const [dx, dz] of [[1, 0], [0, 1]]) {
      lamps.sheet([[x - dx * size, TOP, z - dz * size], [x + dx * size, TOP, z + dz * size], [x + dx * size,
        TOP + size * 2.4, z + dz * size], [x - dx * size, TOP + size * 2.4, z - dz * size]],
        [dz, 0, dx], surface);
    }
  };
  for (const line of lines) f.sweep(line, [[-0.18, TOP + 0.016], [0.18, TOP + 0.016]], LOOKS.yellow);
  const main = strip(AIRPORT.runway, 60);
  const far = (x, z, least) => distToSegment(x, z, main[0].x, main[0].z, main[main.length - 1].x,
    main[main.length - 1].z) > 33 && lines.every((line) => {
    for (let i = 0; i + 1 < line.length; i++) if (distToSegment(x, z, line[i].x, line[i].z, line[i + 1].x,
      line[i + 1].z) < least) return false;
    return true;
  });
  for (const line of lines) {
    if (line[line.length - 1].s < 130) continue; // the stands' own lines
    let next = 25;
    for (let i = 0; i + 1 < line.length; i++) {
      for (; next < line[i + 1].s; next += 58) {
        const a = line[i], b = line[i + 1], t = (next - a.s) / (b.s - a.s);
        for (const s of [-1, 1]) {
          const x = a.x + (b.x - a.x) * t + a.nx * s * 12, z = a.z + (b.z - a.z) * t + a.nz * s * 12;
          if (far(x, z, 11)) light(x, z, LOOKS.blue);
        }
      }
    }
  }
  for (const p of main) for (const s of [-1, 1]) light(p.x + p.nx * s * 31.5, p.z + p.nz * s * 31.5, LOOKS.edge, 0.2);
  for (const [p, colour] of [[main[0], LOOKS.red], [main[main.length - 1], LOOKS.red], [main[5], LOOKS.green],
    [main[main.length - 6], LOOKS.green]]) {
    for (let d = -28; d <= 28; d += 4) if (colour === LOOKS.red || Math.abs(d) > 23) light(p.x + p.nx * d, p.z + p.nz * d,
      colour, 0.2);
  }
  f.casting = lamps.casting = true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The terminal
// ---------------------------------------------------------------------------------------------------------------------
// The roof from its front edge back, [v, height]: high over the road, down over the check-in hall, then two long waves
const PROFILE = [[-27, 25.4], [-20, 23.9], [-10, 21.9], [4, 20.1], [20, 19.3], [38, 19.8], [58, 21.5], [76, 22.3], [94,
  21.4], [114, 19.3], [132, 18.5], [152, 19.4],
  [170, 20.1], [188, 18.7], [206, 16.6], [217.5, 15.7]];
const heightAt = (u, v) => {
  let i = 0;
  while (i < PROFILE.length - 2 && v > PROFILE[i + 1][0]) i++;
  const [[a, p], [b, q]] = [PROFILE[i], PROFILE[i + 1]], t = (v - a) / (b - a), side = Math.abs(2 * u / HALL.length - 1);
  // Both corners of the front are drawn up
  return p + (q - p) * t + 2.1 * side ** 3 * Math.max(0, 1 - (v + 27) / 60);
};
const SOFFIT = (v) => 0.35 + 1.5 * Math.min(1, Math.max(0, (v + 27) / 26));
  // m below the roof's top: thin as a blade in front

function buildRoof(f, fr) {
  const us = [];
  for (let k = 0; k <= 22; k++) us.push(-9 + (HALL.length + 18) * k / 22);
  // (cells end at the notch round the control tower)
  const cut = (list, at) => [...list, ...at].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > 0.8);
  const U = cut(us, [NOTCH.u0, NOTCH.u1]), V = cut(PROFILE.map(([v]) => v), [NOTCH.v]);
  const open = (u, v) => u > NOTCH.u0 && u < NOTCH.u1 && v < NOTCH.v && v > -14;
  const normal = (u, v, down) => {
    const e = 2, hu = (heightAt(u + e, v) - heightAt(u - e, v)) / (2 * e),
      hv = (heightAt(u, v + e) - heightAt(u, v - e)) / (2 * e), l = Math.hypot(hu, hv, 1) * (down ? -1 : 1);
    return fr.dir(-hu / l, -hv / l, 1 / l);
  };
  for (let i = 0; i + 1 < U.length; i++) for (let j = 0; j + 1 < V.length; j++) {
    if (open((U[i] + U[i + 1]) / 2, (V[j] + V[j + 1]) / 2)) continue;
    const c = [[U[i], V[j]], [U[i + 1], V[j]], [U[i + 1], V[j + 1]], [U[i], V[j + 1]]];
    f.round(c.map(([u, v]) => fr.at(u, v, heightAt(u, v))), c.map(([u, v]) => normal(u, v)), LOOKS.roof);
    if (V[j] < 48 || i === 0 || i === U.length - 2) {
      f.round(c.map(([u, v]) => fr.at(u, v, heightAt(u, v) - SOFFIT(v))), c.map(([u, v]) => normal(u, v, true)),
        LOOKS.soffit);
    }
    // Rows of skylights along the two crests
    if (i % 2 && ((V[j] >= 57 && V[j] < 94) || (V[j] >= 151 && V[j] < 188))) {
      const m = (U[i] + U[i + 1]) / 2, s = c.map(([u, v]) => [m + (u - m) * 0.42, v + (v === V[j] ? 1.5 : -1.5)]);
      quad(f, fr, s.map(([u, v]) => [u, v, heightAt(u, v) + 0.12]), [0, 0, 1], LOOKS.sky, [[0, 0], [3, 0], [3, 5],
        [0, 5]]);
    }
  }
  // The rim
  const rim = (u0, v0, u1, v1, n) => quad(f, fr, [[u0, v0, heightAt(u0, v0) - SOFFIT(v0)],
    [u1, v1, heightAt(u1, v1) - SOFFIT(v1)], [u1, v1, heightAt(u1, v1)], [u0, v0, heightAt(u0, v0)]], [...n, 0],
    LOOKS.white);
  for (let i = 0; i + 1 < U.length; i++) {
    rim(U[i], V[0], U[i + 1], V[0], [0, -1]);
    if (U[i] >= NOTCH.u0 - 0.1 && U[i + 1] <= NOTCH.u1 + 0.1) rim(U[i], NOTCH.v, U[i + 1], NOTCH.v, [0, -1]);
  }
  for (let j = 0; j + 1 < V.length; j++) {
    rim(U[0], V[j], U[0], V[j + 1], [-1, 0]);
    rim(U[U.length - 1], V[j], U[U.length - 1], V[j + 1], [1, 0]);
    if (V[j] >= -10 && V[j + 1] <= NOTCH.v) for (const [u, s] of [[NOTCH.u0, 1], [NOTCH.u1, -1]]) rim(u, V[j], u,
      V[j + 1], [s, 0]);
  }
}

function buildHall(f, fr, near) {
  const y0 = 0, { length: L, depth: D } = HALL, lean = 2.4;
  // The glass of the front leans out over the kerb, in bays between the edges of the floors
  const face = (u0, u1, v) => {
    const h = Math.min(heightAt(u0, v), heightAt(u1, v)) - 1.4;
    quad(f, fr, [[u0, v, y0], [u1, v, y0], [u1, v - lean, h], [u0, v - lean, h]], [0, -1, -0.12], LOOKS.glass,
      [[u0 / 3, 0], [u1 / 3, 0], [u1 / 3, 9], [u0 / 3, 9]]);
  };
  const cuts = [0, 38, 77, NOTCH.u0, NOTCH.u1, 188, 226, L];
  for (let i = 0; i + 1 < cuts.length; i++) if (cuts[i] !== NOTCH.u0) face(cuts[i], cuts[i + 1], 0);
  block(f, fr, [NOTCH.u0, NOTCH.u1], [NOTCH.v, NOTCH.v + 1], [y0, 17.6], LOOKS.glass, 'f', [3, 2]);
  for (const [u, s] of [[NOTCH.u0, 1], [NOTCH.u1, -1]]) quad(f, fr, [[u, 0, y0], [u, NOTCH.v, y0], [u, NOTCH.v, 17.6],
    [u, -lean, 18.4]], [s, 0, 0], LOOKS.glass, [[0, 0], [9, 0], [9, 9], [0, 9]]);
  // The sides: glass at the front, stone and bands of windows behind
  for (const [u, s] of [[0, -1], [L, 1]]) {
    const wall = (v0, v1, surface, units) => {
      for (let v = v0; v < v1 - 0.1;) {
        const w = Math.min(v1, v + 18), a = heightAt(u, v) - 1.2, b = heightAt(u, w) - 1.2;
        quad(f, fr, [[u, v, y0], [u, w, y0], [u, w, b], [u, v, a]], [s, 0, 0], surface, units ? [[v / 3, 0], [w / 3, 0],
          [w / 3, b / 2.1], [v / 3, a / 2.1]] : undefined);
        v = w;
      }
    };
    wall(0, 40, LOOKS.glass, true);
    wall(40, D, LOOKS.stone);
    for (const [y, h] of [[3.2, 2], [8.6, 2.2], [13.4, 1.8]]) {
      quad(f, fr, [[u + s * 0.08, 46, y], [u + s * 0.08, D - 6, y], [u + s * 0.08, D - 6, y + h], [u + s * 0.08, 46,
        y + h]], [s, 0, 0], LOOKS.sky, [[0, 0], [70, 0], [70, 1], [0, 1]]);
    }
  }
  // Slim white columns through the deck up to the roof, and lights in its underside
  for (let k = 0; k < 15; k++) {
    const u = 6 + k * (L - 12) / 14, v = -14.5, h = heightAt(u, v) - SOFFIT(v);
    if (u > NOTCH.u0 - 2 && u < NOTCH.u1 + 2) continue;
    f.tube([fr.at(u, v, 0), fr.at(u, v, h - 2.2), fr.at(u, v, h - 1.4), fr.at(u, v, h + 0.1)], [0.62, 0.55, 0.3, 0.3],
      LOOKS.white, 12);
    near.add([[u + 6, -21], [u + 7.6, -21], [u + 7.6, -20.6], [u + 6, -20.6]].map(([p, q]) => fr.at(p, q,
      heightAt(p, q) - SOFFIT(q) - 0.05)), [0, -1, 0], LOOKS.under);
  }
}

function buildPier(f, fr, near, colliders) {
  const { from, to, v0, v1, top } = PIER, mid = (v0 + v1) / 2, y0 = 0;
  const outline = (u0, u1, a, b) => [[u0, a], [u1, a], [u1, b], [u0,
    b]].map(([u, v]) => { const [x, , z] = fr.at(u, v, 0); return { x, z }; });
  for (let u = from; u < to - 1; u += 71.2) {
    const w = Math.min(to, u + 71.2);
    // Services on the apron, two glazed floors over them
    for (const [v, n] of [[v0, -1], [v1, 1]]) {
      if (n < 0 && u > 0 && w < HALL.length) continue; // behind the hall
      quad(f, fr, [[u, v, y0], [w, v, y0], [w, v, 4.6], [u, v, 4.6]], [0, n, 0], LOOKS.stone);
      quad(f, fr, [[u, v, 4.6], [w, v, 4.6], [w, v, top - 1], [u, v, top - 1]], [0, n, 0], LOOKS.glass, [[0, 0], [24, 0],
        [24, 3], [0, 3]]);
      quad(f, fr, [[u, v + n * 0.5, 4.35], [w, v + n * 0.5, 4.35], [w, v + n * 0.5, 4.85], [u, v + n * 0.5, 4.85]], [0, n,
        0], LOOKS.white);
    }
    // A low vault with eaves
    const arc = [[v0 - 1.8, top - 0.9], [v0 + 6, top + 0.9], [mid, top + 1.7], [v1 - 6, top + 0.9], [v1 + 1.8,
      top - 0.9]];
    for (let i = 0; i + 1 < arc.length; i++) {
      const [a, b] = [arc[i], arc[i + 1]];
      quad(f, fr, [[u, ...a], [w, ...a], [w, ...b], [u, ...b]], [0, a[1] - b[1], b[0] - a[0]], LOOKS.roof);
    }
    for (const [v, n] of [[v0 - 1.8, -1], [v1 + 1.8, 1]]) {
      quad(f, fr, [[u, v, top - 1.5], [w, v, top - 1.5], [w, v, top - 0.9], [u, v, top - 0.9]], [0, n, 0], LOOKS.white);
      quad(f, fr, [[u, v, top - 1.5], [w, v, top - 1.5], [w, v - n * 1.8, top - 1.5], [u, v - n * 1.8, top - 1.5]], [0, 0,
        -1], LOOKS.soffit);
    }
  }
  for (const [u, n] of [[from, -1], [to, 1]]) quad(f, fr, [[u, v0, y0], [u, v1, y0], [u, v1, top], [u, v0, top]], [n, 0,
    0], LOOKS.glass, [[0, 0], [14, 0], [14, 6], [0, 6]]);
  colliders.push(outlineCollider(outline(from, to, v0, v1), 0, top + 1.4));

  // Fixed bridges over the apron, and from each two telescopic ones that reach for the aircraft
  for (const u of FINGERS) {
    block(f, fr, [u - 6.5, u + 6.5], [v1, v1 + 24], [4.6, 9.4], LOOKS.glass, 'bs', [2.6, 2.4]);
    block(f, fr, [u - 6.9, u + 6.9], [v1, v1 + 24.5], [9.4, 10], LOOKS.white, 'bst');
    block(f, fr, [u - 6.5, u + 6.5], [v1, v1 + 24], [4.1, 4.6], LOOKS.white, 'bsu');
    for (const [du, dv] of [[-5, 7], [5, 7], [-5, 22], [5, 22]]) f.tube([fr.at(u + du, v1 + dv, 0), fr.at(u + du, v1 + dv,
      4.2)], 0.45, LOOKS.concrete, 8);
    colliders.push(outlineCollider(outline(u - 6.5, u + 6.5, v1 + 5, v1 + 24), 0, 10));
    for (const s of [-1, 1]) {
      const a = fr.at(u + s * 5.5, v1 + 20, 6.6), b = fr.at(u + s * 21.5, v1 + 24 + (s < 0 ? 5 : 3), 5);
      f.bar(a, b, [1.5, 1.45], LOOKS.metal, true);
      const p = fr.at(u + s * 17.5, v1 + 25.5, 0);
      f.bar([p[0], 0.4, p[2]], [p[0], 4, p[2]], 0.35, LOOKS.metal);
      f.bar([p[0] - 0.9, 0.5, p[2]], [p[0] + 0.9, 0.5, p[2]], 0.45, LOOKS.rubber, true);
    }
    // Lamps over the stands
    const mast = fr.at(u, v1 + 24.2, 0);
    near.tube([[mast[0], 9, mast[2]], [mast[0], 22, mast[2]]], [0.16, 0.1], LOOKS.metal, 5);
    near.bar(fr.at(u - 1.8, v1 + 24.2, 21.8), fr.at(u + 1.8, v1 + 24.2, 21.8), [0.2, 0.25], LOOKS.edge, true);
  }
}

// The road that brings departing passengers to the upper floor, on columns, and its ramps along the mapped course
function rampLine() {
  const line = walk(unpack(AIRPORT, AIRPORT.ramp)), L = line[line.length - 1].s;
  const ease = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  return line.map((p) => ({ ...p, y: DECK.y * Math.min(ease(70, 270, p.s), ease(L - 45, L - 245, p.s)) }));
}

function buildForecourt(f, fr, near, colliders) {
  const { y, near: v0, far: v1, half } = DECK, L = HALL.length;
  // The deck before the doors
  block(f, fr, [-3, L + 3], [-v1, -v0], [y - 1.3, y], LOOKS.concrete, 'fsu');
  block(f, fr, [-3, L + 3], [-v1, -v0], [y - 1.3, y], LOOKS.road, 't');
  quad(f, fr, [[0, -8, y + 0.14], [L, -8, y + 0.14], [L, -v0, y + 0.14], [0, -v0, y + 0.14]], [0, 0, 1], LOOKS.apron);
  quad(f, fr, [[0, -8, y], [L, -8, y], [L, -8, y + 0.14], [0, -8, y + 0.14]], [0, -1, 0], LOOKS.white);
  // The island the roof's columns stand on, and the lanes on either side of it
  block(f, fr, [4, L - 4], [-16.4, -12.6], [y, y + 0.16], LOOKS.apron, 'fbst');
  near.casting = false;
  for (const v of [-20.4, -24.6, -28.8]) for (let u = 2; u < L - 4; u += 9) {
    quad(near, fr, [[u, v, y + 0.02], [u + 4, v, y + 0.02], [u + 4, v + 0.14, y + 0.02], [u, v + 0.14, y + 0.02]], [0, 0,
      1], LOOKS.mark);
  }
  near.casting = true;
  // (with a gap where the ramps come in from the side)
  block(f, fr, [8, L - 8], [-v1, -v1 + 0.3], [y, y + 1], LOOKS.concrete, 'fbt');
  for (const u of [-3, L + 3]) block(f, fr, [u - 0.15, u + 0.15], [-22, -v0], [y, y + 1], LOOKS.concrete, 'fbst');
  for (let k = 0; k < 14; k++) {
    const u = 8 + k * (L - 16) / 13;
    for (const v of [-9, -28]) {
      f.tube([fr.at(u, v, 0), fr.at(u, v, y - 2.1), fr.at(u, v, y - 1.25)], [0.7, 0.7, 1.7], LOOKS.concrete, 10);
      const [x, , z] = fr.at(u, v, 0);
      colliders.push(boxCollider(x, z, fr.turn, 0.6, 0.6, 0, y - 1.3));
    }
    near.add([[-1.2, -0.2], [1.2, -0.2], [1.2, 0.2], [-1.2, 0.2]].map(([a, b]) => fr.at(u + 9 + a, -18 + b, y - 1.33)),
      [0, -1, 0], LOOKS.under);
  }
  // The ramps
  const line = rampLine(), first = line.findIndex((p) => p.y > DECK.y - 0.05),
    last = line.length - 1 - [...line].reverse().findIndex((p) => p.y > DECK.y - 0.05);
  const pieces = [line.slice(0, first + 2), line.slice(last - 1)]; // (they reach the deck a little beyond its ends)
  for (const piece of pieces) {
    const fine = finer(piece, 14), lift = (i) => fine[i].y;
    f.sweep(fine, [[-half, 0.02], [half, 0.02]], LOOKS.road, { lift });
    for (const s of [-1, 1]) {
      const a = s * half, b = s * (half + 0.3), part = s < 0 ? [[b, -1.1], [b, 0.9], [a, 0.9], [a, 0]] : [[a, 0], [a,
        0.9], [b, 0.9], [b, -1.1]];
      f.sweep(fine, part, LOOKS.concrete, { lift });
    }
    f.sweep(fine, [[half + 0.3, -1.1], [-half - 0.3, -1.1]], LOOKS.concrete, { lift });
    for (let i = 0; i + 1 < fine.length; i++) {
      const p = fine[i], q = fine[i + 1], low = Math.min(p.y, q.y), high = Math.max(p.y, q.y);
      if (high < 0.12) continue;
      // Low parts are solid down to the ground, high ones stand on columns
      if (low < 4.6) {
        for (const s of [-1, 1]) {
          const at = (k, h) => [k.x + k.nx * s * (half + 0.2), h, k.z + k.nz * s * (half + 0.2)];
          f.add([at(p, -0.1), at(q, -0.1), at(q, q.y - 0.9), at(p, p.y - 0.9)], [p.nx * s, 0, p.nz * s], LOOKS.stone);
        }
        colliders.push(...lineColliders([p, q], half + 0.3, 0, high + 0.9));
      } else {
        if (i % 2 === 0) {
          f.tube([[p.x, 0, p.z], [p.x, p.y - 1.9, p.z], [p.x, p.y - 1.05, p.z]], [0.8, 0.8, 2], LOOKS.concrete, 10);
          colliders.push(boxCollider(p.x, p.z, 0, 0.7, 0.7, 0, p.y));
        }
        colliders.push(...lineColliders([p, q], half + 0.3, low - 1.1, high + 0.9));
      }
    }
  }
  const deck = [[-3, -v1], [L + 3, -v1], [L + 3, -v0], [-3, -v0]].map(([u, v]) => { const [x, , z] = fr.at(u, v, 0);
    return { x, z }; });
  colliders.push(outlineCollider(deck, y - 1.3, y));
}
function finer(line, most) {
  const out = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], n = Math.max(1, Math.ceil((b.s - a.s) / most));
    for (let k = 0; k < n; k++) {
      const t = k / n, mix = (key) => a[key] + (b[key] - a[key]) * t;
      out.push({ x: mix('x'), z: mix('z'), nx: mix('nx'), nz: mix('nz'), s: mix('s'), y: mix('y') });
    }
  }
  return [...out, line[line.length - 1]];
}

// ---------------------------------------------------------------------------------------------------------------------
// Control tower, car park, aircraft
// ---------------------------------------------------------------------------------------------------------------------
function buildControlTower(f, fr, near, colliders) {
  const [x, , z] = fr.at((NOTCH.u0 + NOTCH.u1) / 2, 13.5, 0), turn = fr.turn, eighth = { sides: 8 };
  f.box(x, z, turn, 4.2, 4.2, 0, 35.5, LOOKS.stone);
  for (const s of [-1, 1]) for (const axis of [0, 1]) {
    // A slit of windows up each side
    const a = turn + axis * Math.PI / 2, nx = Math.cos(a) * s, nz = Math.sin(a) * s, px = x + nx * 4.24,
      pz = z + nz * 4.24;
    f.add([[-0.9, 5], [0.9, 5], [0.9, 33], [-0.9, 33]].map(([u, y]) => [px - nz * u, y, pz + nx * u]), [nx, 0, nz],
      LOOKS.sky, [[0, 0], [1, 0], [1, 10], [0, 10]]);
  }
  f.turned(x, z, [[4.6, 34.5], [7.4, 37.5], [7.4, 38.6]], LOOKS.stone, eighth);
  f.turned(x, z, [[7.4, 38.6], [6.2, 38.6]], LOOKS.concrete, eighth);
  f.turned(x, z, [[6.1, 38.6], [7.1, 42.9]], LOOKS.glass, { ...eighth, panes: 16, at: (i) => i });
  f.turned(x, z, [[7.1, 42.8], [8, 43], [8, 43.7], [3, 44.6], [0, 44.8]], LOOKS.roof, eighth);
  f.tube([[x, 44.5, z], [x, 54, z]], [0.16, 0.05], LOOKS.metal, 6);
  f.turned(x + 2.6, z, [[0.9, 44.4], [1.2, 45.4], [0.8, 46.4], [0, 46.7]], LOOKS.white, { sides: 10 });
  near.box(x, z, 0, 0.18, 0.18, 54, 54.4, LOOKS.red);
  colliders.push(boxCollider(x, z, turn, 4.2, 4.2, 0, 35.5), boxCollider(x, z, turn, 7, 7, 35, 45));
}

function buildCarPark(f, fr, colliders) {
  const u0 = -285.5, u1 = -15.7, v0 = 37, v1 = 135.4, top = 17.6;
  // Beige slats before five open decks, glass in the corner towards the terminal
  const units = (w) => [[0, 0], [w / 9, 0], [w / 9, 26], [0, 26]];
  for (const [v, n] of [[v0, -1], [v1, 1]]) {
    quad(f, fr, [[u0, v, 3.6], [u1 - 16, v, 3.6], [u1 - 16, v, top], [u0, v, top]], [0, n, 0], LOOKS.clad,
      units(u1 - u0));
    quad(f, fr, [[u0, v, 0], [u1 - 16, v, 0], [u1 - 16, v, 3.6], [u0, v, 3.6]], [0, n, 0], LOOKS.dark);
    quad(f, fr, [[u1 - 16, v, 0], [u1, v, 0], [u1, v, top], [u1 - 16, v, top]], [0, n, 0], LOOKS.glass, [[0, 0], [5, 0],
      [5, 5], [0, 5]]);
    for (let u = u0 + 4; u < u1 - 18; u += 8.6) block(f, fr, [u - 0.4, u + 0.4], n < 0 ? [v - 0.1, v + 0.5] : [v - 0.5,
      v + 0.1], [0, 3.6], LOOKS.stone, 'fbs');
  }
  for (const [u, s] of [[u0, -1], [u1, 1]]) quad(f, fr, [[u, v0, 0], [u, v1, 0], [u, v1, top], [u, v0, top]], [s, 0, 0],
    LOOKS.open, [[0, 0], [12, 0], [12, 5], [0, 5]]);
  quad(f, fr, [[u0, v0, top - 1], [u1, v0, top - 1], [u1, v1, top - 1], [u0, v1, top - 1]], [0, 0, 1], LOOKS.field);
  colliders.push(outlineCollider(unpack(AIRPORT, AIRPORT.carPark), 0, top));
}

/**
 * An aircraft with two engines, `size` 1 for 38 m, nose at (x, z), pointing along (dx, dz). Its colours are made up and
 * it carries no name.
 */
function aircraft(f, x, z, dx, dz, size, colour, colliders) {
  const at = (a, b, y) => [x - dx * a * size - dz * b * size, y * size, z - dz * a * size + dx * b * size];
    // a behind the nose, b to its right
  const BODY = [[0, 0.05, 3.1], [0.5, 0.65, 3.15], [1.6, 1.25, 3.3], [3.4, 1.75, 3.5], [6, 1.98, 3.6], [24, 1.98, 3.6],
    [29, 1.6, 3.9], [34, 0.85, 4.35], [37.6, 0.2, 4.75]];
  f.tube(BODY.map(([a, , y]) => at(a, 0, y)), BODY.map(([, r]) => r * size), LOOKS.white, 14);
  const flat = [dx, 0, dz], side = (s) => [-dz * s, 0, dx * s];
  const wheel = (a, b, r, out) => {
    f.tube([a, b], r * size, LOOKS.rubber, 10);
    const round = (p) => Array.from({ length: 10 }, (_, k) => {
      const c = Math.cos(k / 5 * Math.PI) * r * size, e = Math.sin(k / 5 * Math.PI) * r * size;
      return [p[0] + dx * c, p[1] + e, p[2] + dz * c];
    });
    f.add(round(b), out, LOOKS.rubber);
    f.add(round(a), out.map((v) => -v), LOOKS.rubber);
  };
  // The windows of the cabin and the cockpit
  for (const s of [-1, 1]) {
    f.add([[5.5, 3.9], [27, 3.9], [27, 4.14], [5.5, 4.14]].map(([a, y]) => at(a, s * 1.99, y)), side(s), LOOKS.sky,
      [[0, 0], [40, 0], [40, 1], [0, 1]]);
    f.add([at(1.5, s * 0.9, 4.18), at(3, s * 1.42, 4.35), at(3.2, s * 0.95, 5), at(2.1, s * 0.5, 4.75)],
      [dx * 0.6 - dz * s, 0.6, dz * 0.6 + dx * s], LOOKS.dark);
    // Wing, tailplane and engine
    const plate = (points, thick, look2) => {
      const n = [0, 1, 0];
      f.add(points.map(([a, b, y]) => at(a, s * b, y + thick / 2)), n, look2);
      f.add(points.map(([a, b, y]) => at(a, s * b, y - thick / 2)), [0, -1, 0], look2);
      points.forEach((p, i) => { const q = points[(i + 1) % points.length];
        f.add([at(p[0], s * p[1], p[2] - thick / 2), at(q[0], s * q[1], q[2] - thick / 2), at(q[0], s * q[1],
        q[2] + thick / 2), at(p[0], s * p[1], p[2] + thick / 2)], side(s).map((v,
        k) => v * 0.3 + flat[k] * (i < 1 ? 1 : i > 1 ? -1 : 0)), look2); });
    };
    plate([[12.2, 1.6, 2.7], [19.2, 16.6, 3.9], [20.8, 16.6, 3.9], [19.6, 1.6, 2.7]], 0.34, LOOKS.metal);
    f.add([at(19.2, s * 16.6, 3.9), at(20.8, s * 16.6, 3.9), at(21.4, s * 17.1, 5.7), at(20.6, s * 17.1, 5.7)], side(s),
      colour);
    f.add([at(19.2, s * 16.6, 3.9), at(20.8, s * 16.6, 3.9), at(21.4, s * 17.1, 5.7), at(20.6, s * 17.1, 5.7)], side(-s),
      colour);
    plate([[32.6, 0.7, 4.7], [35.8, 6.2, 5.1], [37.2, 6.2, 5.1], [36.2, 0.7, 4.7]], 0.2, LOOKS.metal);
    f.tube([[11.3, 1], [11.6, 1.14], [13.4, 1.12], [15.6, 0.72]].map(([a]) => at(a, s * 5.7, 1.9)), [1, 1.14, 1.12,
      0.72].map((r) => r * size), LOOKS.white, 12);
    f.add(Array.from({ length: 10 }, (_, k) => at(11.45, s * 5.7 + Math.cos(k / 5 * Math.PI) * 0.98,
      1.9 + Math.sin(k / 5 * Math.PI) * 0.98)), flat, LOOKS.dark);
    f.bar(at(15.4, s * 3, 0.5), at(15.4, s * 3, 2.6), 0.16 * size, LOOKS.metal);
    for (const a of [14.8, 16]) wheel(at(a, s * 2.6, 0.55), at(a, s * 3.45, 0.55), 0.55, side(s));
  }
  f.bar(at(4.4, 0, 0.4), at(4.4, 0, 2), 0.13 * size, LOOKS.metal);
  for (const s of [-1, 1]) wheel(at(4.4, 0, 0.4), at(4.4, s * 0.4, 0.4), 0.4, side(s));
  for (const s of [-1, 1]) f.add([[29.6, 5.5], [34.2, 11.6], [36.8, 11.6], [35.9, 5]].map(([a, y]) => at(a, s * 0.16, y)),
    side(s), colour);
  colliders.push(boxCollider(...[at(19, 0, 0)].flatMap(([px, , pz]) => [px, pz]), Math.atan2(dz, dx), 19 * size, 2 * size,
    0, 5.8 * size),
    boxCollider(...[at(17, 0, 0)].flatMap(([px, , pz]) => [px, pz]), Math.atan2(dz, dx), 3.6 * size, 16.8 * size,
      2.3 * size, 4 * size));
}

function parkAircraft(f, fr, colliders) {
  const fins = [0x1f7f86, 0xc77f2b, 0x7b2f4a, 0x3f5fa0, 0x5f7a3a, 0xb84a3a, 0x4b4f86, 0x2f8a6a].map((hex) => plain(hex,
    0.4, 0.2));
  // Beside the bridges, nose to the pier: [finger, side, size, colour]
  const STANDS = [[0, 1, 0.98, 0], [1, 1, 1.5, 1], [3, 1, 1, 2], [4, -1, 0.95, 3], [6, 1, 1.02, 0], [7, 1, 1.5, 4], [9, 1,
    1, 5], [10, -1, 1, 6]];
  for (const [i, s, size, colour] of STANDS) {
    const [x, , z] = fr.at(FINGERS[i] + s * (24.4 + (size - 1) * 5), PIER.v1 + 22, 0);
    aircraft(f, x, z, -fr.vx, -fr.vz, size, fins[colour], colliders);
  }
  // One taxis out, one waits at the runway's end
  const [ax, , az] = fr.at(205, 412, 0);
  aircraft(f, ax, az, -fr.ux, -fr.uz, 1, fins[7], colliders);
}

/** Builds the airport; the colliders have the shape of js/buildings.js, outlines with a bottom and a top */
function buildAirport(scene) {
  const { x, z } = AIRPORT, group = new THREE.Group(), colliders = [], fr = terminalFrame();
  group.name = 'Airport';
  group.position.set(x, 0, z);
  const [field, marks, lamps, hall, pier, planes, near] = Array.from({ length: 7 }, () => new Shapes(x, z));
  layField(field);
  markRunway(marks);
  markTaxiways(marks, lamps);
  buildRoof(hall, fr);
  buildHall(hall, fr, near);
  buildForecourt(hall, fr, near, colliders);
  buildControlTower(hall, fr, near, colliders);
  buildCarPark(hall, fr, colliders);
  buildPier(pier, fr, near, colliders);
  parkAircraft(planes, fr, colliders);
  // The hall round the notch, up to its roof
  const box = (u0, u1, v0, v1, y0, y1) => colliders.push(outlineCollider([[u0, v0], [u1, v0], [u1, v1], [u0,
    v1]].map(([u, v]) => { const [px, , pz] = fr.at(u, v, 0); return { x: px, z: pz }; }), y0, y1));
  box(0, NOTCH.u0, 0, NOTCH.v, 0, 20);
  box(NOTCH.u1, HALL.length, 0, NOTCH.v, 0, 20);
  box(0, HALL.length, NOTCH.v, HALL.depth, 0, 21);
  box(-9, NOTCH.u0, -27, 0, 20.4, 25.5);
  box(NOTCH.u1, HALL.length + 9, -27, 0, 20.4, 25.5);

  const parts = {
    field: field.mesh('AirportField', { shadow: false }), hall: hall.mesh('AirportHall'), pier: pier.mesh('AirportPier'),
      planes: planes.mesh('AirportAircraft'),
    marks: marks.mesh('AirportMarks', { shadow: false }), lamps: lamps.mesh('AirportLamps', { shadow: false }),
      near: near.mesh('AirportLights', { shadow: false })
  };
  group.add(...Object.values(parts));
  scene.add(group);
  const show = showNear(group, FAR, [{ mesh: parts.marks, reach: 900 }, { mesh: parts.lamps, reach: 2200 },
    { mesh: parts.near, reach: 700 }]);
  return { group, colliders, surfaces: [{ height: airfieldHeight, reach: () => 0 }], update(_elapsed, camera) { show(camera); } };
}

export { buildAirport, rampLine, terminalFrame };
