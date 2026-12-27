import { look, edgesOf, outlineCollider, inset } from './marassi-shapes.js';
import { SURFACE, BayFaces, frame } from './landmarks-bay-shapes.js';

// The headquarters of Arcapita at Bahrain Bay with its mosque, for js/landmarks-bay.js: a glass box on two cores, held
// clear of a plinth that rolls under it like two waves.
//
// What it rests on: an aerial photograph of the bay of 2023. Its camera was worked out from the Four Seasons, the World
// Trade Center, the United Tower and the outlines of the map (they fit to about 4 m). The sides of the box, the length
// of the waves and the plans of mosque and minaret are the map's; the heights of box, waves and minaret, the bands of
// windows, the court in the roof and the openings under the waves were measured in the photograph, which shows the box
// from the north. Its back, the cores and everything indoors are judgement.
//
// Local frame: u along the box towards the north-east, v across it towards the mosque.

const pairs = (list) => list.slice(1).map((b, i) => [list[i], b]);
const steps = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

const ARCAPITA = {
  ...frame(767.6, -1756.35, -0.6341),
  half: 67.6, wide: 19.5, floor: 14.6, roof: 43.2,
  tip: 100.85, court: { u: 67.9, v: 8.4 }, // the plinth ends in two legs either side of a court
  mouth: [6.5, 79.5], lip: 1.35, glass: 17.4, // the openings in its flanks, the deck's edge over them, what closes them
  core: { u: [25, 51], v: 13.3 }
};

const A = {
  frame: look(0xd9dbd2, 0, 0, 0.3),
  frit: look(0xd6e0c4, SURFACE.stone, 0.12, 0.34), // glass printed pale green, in upright panes
  ribbon: look(0x4f5c4c, SURFACE.glass, 0.5),
  end: look(0x2c3a40, SURFACE.curtain, 0.42),
  upper: look(0x7c9087, SURFACE.curtain, 0.42),
  core: look(0x39454a, SURFACE.glass, 1.6),
  dark: look(0x1c2326, SURFACE.curtain, 0.8),
  soffit: look(0xbfc0ba, SURFACE.stone, 0.1, 0.22),
  deck: look(0xaaa49b, SURFACE.stone, 0.35, 0.05),
  edge: look(0xdedacf, 0, 0, 0.35),
  roof: look(0x8f908e),
  louvre: look(0xb7a996, SURFACE.stone, 0.2),
  kerb: look(0xe6e4dc),
  mosque: look(0xd8d0bd, SURFACE.stone, 0.15, 0.45),
  hole: look(0x25292a),
  slot: look(0x62625e),
  sill: look(0xb9b19f),
  steel: look(0x9aa0a1),
  tower: look(0x161d24, SURFACE.curtain, 0.3),
  slats: look(0x93a5b0, SURFACE.weave, 0.62, 0.05),
  strut: look(0xcfd6d6, 0, 0, 0.2),
  lid: look(0x99948a),
  shade: look(0xe3dcca),
  lamp: look(0xffe2b4, SURFACE.lamp, 1.5)
};

/** Height of the plinth's deck, |u| = a metres from the middle, the same on both sides: a valley, a crest, the tips */
function deckAt(a) {
  const inner = a < 38, t = inner ? (38 - a) / 34 : (a - 38) / (ARCAPITA.tip - 38);
  return t >= 1 ? 0.24 : 0.24 + 10.4 * (0.5 + 0.5 * Math.cos(Math.PI * t)) ** (inner ? 0.46 : 0.66);
}
/** How far up its flanks stand open there */
function mouthAt(a) {
  const { mouth: [from, to], lip } = ARCAPITA;
  if (a <= from || a >= to) return 0;
  return Math.max(0, deckAt(a) - lip) * Math.sqrt(Math.max(0, 1 - Math.max(0, (a - to + 5) / 5) ** 2));
}

/** The ground on the plinth, for js/ground.js: null beside it, and for who stands at height y well below it */
function arcapitaHeight(x, z, y = Infinity) {
  const { tip, wide, court, turn } = ARCAPITA, cs = Math.cos(turn), sn = Math.sin(turn);
  const dx = x - ARCAPITA.x, dz = z - ARCAPITA.z;
  const a = Math.abs(dx * cs + dz * sn), v = Math.abs(dz * cs - dx * sn);
  if (a > tip || a < 4 || v > wide || (a > court.u && v < court.v)) return null;
  const h = deckAt(a);
  return h - y > 1.2 ? null : h;
}

function buildArcapita(colliders) {
  const body = new BayFaces(ARCAPITA), near = new BayFaces(ARCAPITA);
  near.casting = false;
  buildPlinth(body, near, colliders);
  buildBox(body, near, colliders);
  buildMosque(body, near, colliders);
  buildBaraka(body, colliders);
  return { name: 'Arcapita', centre: ARCAPITA, body, near, reach: 420 };
}

const box = (f, u0, u1, v0, v1, y0, y1, surface, options) => {
  const { x, z } = ARCAPITA.at((u0 + u1) / 2, (v0 + v1) / 2);
  f.box(x, z, ARCAPITA.turn, Math.abs(u1 - u0) / 2, Math.abs(v1 - v0) / 2, y0, y1, surface, options);
};
const block = (colliders, u0, u1, v0, v1, y0, y1) =>
  colliders.push(outlineCollider(ARCAPITA.ring([u0, v0, u1, v0, u1, v1, u0, v1]), y0, y1));
/** A flat face between u0 and u1, v0 and v1 at height y, its coordinates in units of `size` metres */
const plate = (f, u0, u1, v0, v1, y, surface, size = 2, up = 1) => {
  const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  f.add(corners.map(([u, v]) => { const { x, z } = ARCAPITA.at(u, v); return [x, y, z]; }), [0, up, 0], surface,
    corners.map(([u, v]) => [(u + 200) / size, (v + 200) / size]));
};
/**
 * An upright face along the line from (u0, v0) to (u1, v1), looking towards (nu, nv). Heights: numbers or pairs, one for
 * each end; at: [across from, to, up from, to]
 */
const face = (f, [u0, v0], [u1, v1], y0, y1, [nu, nv], surface, at = null) => {
  const a = ARCAPITA.at(u0, v0), b = ARCAPITA.at(u1, v1), cs = Math.cos(ARCAPITA.turn), sn = Math.sin(ARCAPITA.turn);
  const [a0, b0] = [y0].flat().length > 1 ? y0 : [y0, y0], [a1, b1] = [y1].flat().length > 1 ? y1 : [y1, y1];
  f.add([[a.x, a0, a.z], [b.x, b0, b.z], [b.x, b1, b.z], [a.x, a1, a.z]], [nu * cs - nv * sn, 0, nu * sn + nv * cs], surface,
    at && [[at[0], at[2]], [at[1], at[2]], [at[1], at[3]], [at[0], at[3]]]);
};

// ---- The plinth -----------------------------------------------------------------------------------------------------

function buildPlinth(body, near, colliders) {
  const { tip, wide, court, mouth, lip, glass, turn } = ARCAPITA, cs = Math.cos(turn), sn = Math.sin(turn);
  // Close together where it bends, at the ends of the openings and of the court
  const line = [4, 5, mouth[0], 8.5, 11, 14, 17.5, 21.5, 26, 31, 38, 45, 51, 56.5, 62, court.u, 71, 74.5, 77, 78.6, 79.3,
    mouth[1], 84, 89, 94, tip];
  const slope = (a) => (deckAt(a + 0.2) - deckAt(a - 0.2)) / 0.4;
  for (const s of [1, -1]) {
    for (const [a, b] of pairs(line)) {
      const h = [deckAt(a), deckAt(b)], open = [mouthAt(a), mouthAt(b)], legs = a >= court.u;
      // The deck, a smooth surface; beyond the court's end only its two legs
      for (const [v0, v1] of legs ? [[-wide, -court.v], [court.v, wide]] : [[-wide, 0], [0, wide]]) {
        const corners = [[a, v0, h[0]], [b, v0, h[1]], [b, v1, h[1]], [a, v1, h[0]]];
        const points = corners.map(([q, v, y]) => { const { x, z } = ARCAPITA.at(s * q, v); return [x, y, z]; });
        body.patch(points, corners.map(([q]) => {
          const m = -s * slope(q), l = Math.hypot(1, m);
          return [m * cs / l, 1 / l, m * sn / l];
        }), A.deck, corners.map(([q, v]) => [(s * q + 200) / 1.8, (v + 200) / 0.9]));
      }
      for (const side of [1, -1]) {
        const v = side * wide, at = [[s * a, v], [s * b, v]];
        // Its flank: a pale edge over the opening, whole towards the tip
        face(body, ...at, open, h, [0, side], A.edge);
        if (legs) face(body, [s * a, side * court.v], [s * b, side * court.v], 0, h, [0, -side], A.edge);
        if (open[0] <= 0 && open[1] <= 0) continue;
        // What lies under it is dark: the underside of the deck and the glass at the back
        const from = body.corners;
        const [p, q] = at.map(([u]) => ARCAPITA.at(u, v)), [r, t] = at.map(([u]) => ARCAPITA.at(u, side * glass));
        body.add([[p.x, open[0], p.z], [q.x, open[1], q.z], [t.x, open[1], t.z], [r.x, open[0], r.z]], [0, -1, 0], A.edge);
        body.shade(from, [0.6, 0.6, 0.25, 0.25]);
        const back = body.corners;
        face(body, [s * a, side * glass], [s * b, side * glass], 0, open, [0, side], A.dark, [a / 1.6, b / 1.6, 0.1, 0.9]);
        body.shade(back, [1, 1, 0.45, 0.45]);
      }
    }
    // The court: a wall at its end, under the end of the box, and doors deep in the wall towards the garden
    const high = deckAt(court.u);
    face(body, [s * court.u, -court.v], [s * court.u, court.v], 0, high, [s, 0], A.edge);
    const doors = (u0, u1, v, n) => {
      const from = body.corners;
      face(body, [u0, v], [u1, v], 0.2, 3.6, n, A.dark, [0, Math.max(1, Math.round(Math.abs(u1 - u0) / 1.5)), 0.1, 0.9]);
      body.shade(from, [1, 1, 0.5, 0.5]);
    };
    doors(s * (court.u + 1), s * (court.u + 15), court.v - 0.05, [0, -1]);
    const from = body.corners;
    face(body, [s * (court.u + 0.05), -court.v + 2], [s * (court.u + 0.05), 2.4], 0.2, 5, [s, 0], A.dark, [0, 7, 0.1, 0.9]);
    body.shade(from, [1, 1, 0.5, 0.5]);
    for (let u = court.u + 1; u < court.u + 15.5; u += 2.8) {
      box(near, s * u - 0.2, s * u + 0.2, court.v - 0.45, court.v, 0, 3.9, A.edge);
    }
    // Posts in the openings
    for (const side of [1, -1]) for (let a = 12; a < 78; a += 4.8) {
      const v = side * (glass + 0.4);
      box(near, s * a - 0.12, s * a + 0.12, v - 0.2, v + 0.2, 0, mouthAt(a) + 0.3, A.steel, { top: null });
    }
  }
  // Solid below the deck, in steps of half a metre: who walks on it stands clear of them, who comes from the side does
  // not
  for (const s of [1, -1]) for (const [from, to] of [[4, 38], [38, court.u], [court.u, tip]]) {
    const n = Math.ceil(Math.abs(deckAt(to) - deckAt(from)) / 0.5);
    let a = from;
    for (let i = 1; i <= n; i++) {
      // (halving finds where the next step is reached)
      const level = deckAt(from) + (deckAt(to) - deckAt(from)) * i / n;
      let lo = a, hi = to;
      for (let k = 0; k < 24 && i < n; k++) {
        const m = (lo + hi) / 2;
        if ((deckAt(m) - level) * (deckAt(to) - level) > 0) hi = m; else lo = m;
      }
      const b = hi, y = Math.min(deckAt(a), deckAt(b)) - 0.3, us = [s * a, s * b].sort((p, q) => p - q);
      if (y > 0.1) {
        const across = (v0, v1, from) => block(colliders, ...us, Math.min(v0, v1), Math.max(v0, v1), from, y);
        if (from < court.u) across(-glass, glass, 0);
        for (const side of [1, -1]) {
          if (from >= court.u) across(side * court.v, side * glass, 0);
          across(side * glass, side * wide, Math.min(mouthAt(a), mouthAt(b), y - 0.2)); // the edge over the openings
        }
      }
      a = b;
    }
  }
}

// ---- The box --------------------------------------------------------------------------------------------------------

// The long side, seen from outside, in hundredths of its length from the left: where the pale band under the windows of
// a storey is left out for more glass, and where it covers the windows as well. From the top storey down
const GAPS = [
  [[15.5, 21.4], [36.3, 39.4]],
  [[22.4, 23.5], [51.8, 53.4], [55.8, 57.1], [64.7, 69.4], [82, 82.6]],
  [[19.4, 24.7], [37.6, 40.8], [82.4, 85]],
  [[9.7, 12.6], [15.8, 19.4], [21.6, 42.9], [58.7, 61.8], [86.8, 96.8]],
  [[33.9, 36.8], [57.9, 69.7], [85.5, 89.2]]
];
const FILLS = [[26.8, 30.6], [11, 15.4], [51.8, 54.8], [73, 76], [42, 45.8]];

// Behind the ends: across from the middle in panes, storey, how many panes, how far down
const BLINDS = [[-8, 0, 1, 0.9], [-7, 3, 2, 0.4], [-9, 2, 1, 0.5], [2, 4, 1, 0.6], [6, 0, 1, 0.8], [4, 2, 3, 0.35]];

function buildBox(body, near, colliders) {
  const { half, wide, floor, roof, core } = ARCAPITA, storey = 3.96, first = roof - 6.8, margin = 4.3;
  block(colliders, -half, half, -wide, wide, floor, roof);
  // The long sides: dark glass behind bands of printed glass that stand proud of it
  for (const side of [-1, 1]) {
    // The left end seen from outside is the north-east on the side of the entrance, the south-west on that of the
    // garden
    const u = (t) => -side * half * (1 - t / 50), v = side * wide, edge = margin / half * 50;
    face(body, [u(0), side * (wide - 0.25)], [u(100), side * (wide - 0.25)], floor + 1.5, first, [0, side], A.ribbon,
      [0, 88, 0, (first - floor - 1.5) / storey]);
    const panel = (t0, t1, y0, y1) => {
      if (t1 - t0 < 0.2) return;
      face(body, [u(t0), v], [u(t1), v], y0, y1, [0, side], A.frit, [t0 * 0.9, t1 * 0.9, 0.5, 0.5]);
      if (y1 < first - 0.1) { // its top and, dark, its underside
        const [p, q] = [u(t0), u(t1)].sort((a, b) => a - b), [lo, hi] = [v, v - side * 0.25].sort((a, b) => a - b);
        plate(near, p, q, lo, hi, y1, A.kerb);
        plate(near, p, q, lo, hi, y0, A.ribbon, 2, -1);
      }
    };
    panel(0, 100, first, roof - 3);
    panel(0, 100, roof - 2.92, roof);
    panel(0, 100, floor, floor + 2);
    for (const t of [0, 100 - edge]) panel(t, t + edge, floor + 2, first);
    GAPS.forEach((gaps, k) => {
      const top = first - k * storey;
      const stops = [edge, ...gaps.flat(), 100 - edge];
      for (let i = 0; i < stops.length; i += 2) panel(stops[i], stops[i + 1], top - storey, top - 1.95);
      panel(...FILLS[k], top - 1.95, top);
    });
    // Near: fins of glass between the panes
    for (let i = 0; i <= 90; i++) {
      const x = u(i / 0.9), at = side * (wide + 0.12);
      face(near, [x, v], [x, v + side * 0.24], floor, roof, [1, 0], A.steel);
      face(near, [x, v], [x, v + side * 0.24], floor, roof, [-1, 0], A.steel);
      face(near, [x - 0.03, at + side * 0.12], [x + 0.03, at + side * 0.12], floor, roof, [0, side], A.frit);
    }
  }
  // The ends: a pale frame round glass set far back
  const w = 1.5, top = 1.7, foot = 2.1, deep = 3.6;
  for (const s of [1, -1]) {
    const u = s * half, back = s * (half - deep), y0 = floor + foot, y1 = roof - top;
    for (const side of [1, -1]) {
      face(body, [u, side * wide], [u, side * (wide - w)], floor, roof, [s, 0], A.frame);
      const from = body.corners;
      face(body, [u, side * (wide - w)], [back, side * (wide - w)], y0, y1, [0, -side], A.frame);
      body.shade(from, [0.85, 0.5, 0.45, 0.8]);
    }
    face(body, [u, -wide + w], [u, wide - w], y1, roof, [s, 0], A.frame);
    face(body, [u, -wide + w], [u, wide - w], floor, y0, [s, 0], A.frame);
    plate(body, Math.min(u, back), Math.max(u, back), -wide + w, wide - w, y0, A.frame);
    const from = body.corners;
    plate(body, Math.min(u, back), Math.max(u, back), -wide + w, wide - w, y1, A.frame, 2, -1);
    body.shade(from, [0.45]);
    // Its top storey is of paler glass; a few blinds are down
    const glass = body.corners, up = (y1 - y0) / 6, across = (wide - w) / 12;
    face(body, [back, -wide + w], [back, wide - w], y0, y1 - up, [s, 0], A.end, [0, 24, 0, 5]);
    face(body, [back, -wide + w], [back, wide - w], y1 - up, y1, [s, 0], A.upper, [0, 24, 5, 6]);
    body.shade(glass, [1, 1, 0.8, 0.8]);
    for (const [i, k, n, share] of BLINDS) {
      const v = s * i * across, y = y0 + (k + 1) * up - 0.2;
      face(body, [back + s * 0.04, v], [back + s * 0.04, v + s * n * across], y - share * (up - 0.4), y, [s, 0], A.frit);
    }
    for (let i = 1; i < 12; i++) {
      const v = -wide + w + i * across * 2;
      box(near, back - 0.12, back + 0.12, v - 0.06, v + 0.06, y0, y1, A.steel, { top: null });
    }
    for (let y = y0 + up; y < y1 - 1; y += up) {
      box(near, back - 0.2, back + 0.2, -wide + w, wide - w, y - 0.12, y + 0.12, A.steel);
    }
  }

  // The roof behind its parapet, open in the middle over a court with pale glass walls
  const lid = roof - 0.5, rim = 0.7, [c0, c1] = [-16.5, 22.7], cv = 9, well = 27.4;
  const outer = ARCAPITA.ring([-half, -wide, half, -wide, half, wide, -half, wide]), inner = inset(outer, rim);
  body.strip(outer, inner, roof, A.kerb);
  for (const { a, b } of edgesOf(inner)) body.wall(a, b, lid, roof, A.frame, { back: true });
  for (const [u0, u1, v0, v1] of [[-half + rim, c0, -wide + rim, wide - rim], [c1, half - rim, -wide + rim, wide - rim],
    [c0, c1, -wide + rim, -cv], [c0, c1, cv, wide - rim]]) plate(body, u0, u1, v0, v1, lid, A.roof);
  for (const side of [1, -1]) {
    // Long rows of louvres over the plant along both edges
    box(body, -57, 61, side * 13.4 - 2.1, side * 13.4 + 2.1, lid, lid + 0.55, A.louvre, { at: 0.9 });
    const from = body.corners;
    face(body, [c0, side * cv], [c1, side * cv], well, lid, [0, -side], A.frit, [0, 26, 0.5, 0.5]);
    face(body, [side > 0 ? c1 : c0, -cv], [side > 0 ? c1 : c0, cv], well, lid, [-side, 0], A.ribbon, [0, 12, 0, 4]);
    body.shade(from, [0.45, 0.45, 1, 1]);
    for (let k = 1; k < 4; k++) {
      const y = lid - k * storey;
      face(body, [c0, side * (cv - 0.06)], [c1, side * (cv - 0.06)], y - 1.1, y, [0, -side], A.ribbon, [0, 26, 0, 1]);
    }
  }
  plate(body, c0, c1, -cv, cv, well, A.dark);
  box(body, c0, c1, -cv - 0.9, -cv, lid, lid + 0.8, A.kerb);
  for (const u of [-38, 42]) box(body, u - 1.5, u + 1.5, -1, 1, lid, lid + 1.2, A.kerb);
  for (const [u, v, l] of [[60, 5, 3], [62, -4, 2], [-60, 0, 4]]) {
    box(near, u - 1, u + 1, v - l, v + l, lid, lid + 1.3, A.steel);
  }

  // The underside, with rows of lamps, and the two cores that carry it
  for (const [a, b] of pairs(steps(-half, half, 6))) for (const [v0, v1] of pairs([-wide, -wide + 5, wide - 5, wide])) {
    const at = body.corners, l = (v) => (Math.abs(v) > wide - 1 ? 0.85 : 0.5);
    plate(body, a, b, v0, v1, floor, A.soffit, 1.9, -1);
    body.shade(at, [l(v0), l(v0), l(v1), l(v1)]);
  }
  for (const s of [1, -1]) {
    const us = core.u.map((u) => s * u).sort((a, b) => a - b), at = body.corners;
    box(body, ...us, -core.v, core.v, 8, floor, A.core, { top: null, at: 0.6 });
    body.shade(at, [1, 1, 0.5, 0.5]);
    block(colliders, ...us, -core.v, core.v, 0, floor);
    for (let i = 0; i < 6; i++) for (const v of [-16.5, 16.5]) {
      plate(near, s * (6 + i * 11) - 1.2, s * (6 + i * 11) + 1.2, v - 0.12, v + 0.12, floor - 0.02, A.lamp, 2, -1);
    }
  }
}

// ---- The mosque -----------------------------------------------------------------------------------------------------

// A cube that floats over a dark foot, with small square windows set in fives, every other row half a storey lower; a
// slim slab beside it is the minaret
const MOSQUE = {
  ...frame(797.3, -1638.7, -0.3655), half: 10.5, foot: 2.5, height: 21.6,
  minaret: { x: 816.15, z: -1667.8, turn: 0.632, hu: 2.7, hv: 1.25, height: 37 }
};

function buildMosque(body, near, colliders) {
  const { x, z, turn, half, foot, height, minaret: m } = MOSQUE;
  const square = (h) => MOSQUE.ring([-h, -h, h, -h, h, h, -h, h]), walls = square(half);
  body.walls(square(half - 0.75), [0, foot], A.dark, 1.75, foot * 1.1);
  body.flat(walls, foot, A.sill, { below: true });
  body.walls(walls, [foot, height], A.mosque, 1.75, 1.55);
  const top = inset(walls, 0.6);
  body.strip(walls, top, height, A.kerb);
  for (const { a, b } of edgesOf(top)) body.wall(a, b, height - 2, height, A.mosque, { back: true });
  body.flat(top, height - 2, A.sill);
  const pitch = 2 * half / 5;
  for (const { a, dx, dz, nx, nz } of edgesOf(walls)) {
    const p = (t, out) => ({ x: a.x + dx * t + nx * out, z: a.z + dz * t + nz * out });
    for (let i = 0; i < 5; i++) for (let k = 0; k < 5 - i % 2; k++) {
      const t = (i + 0.5) * pitch, y = height - 2.2 - k * 4 - (i % 2) * 2, r = 0.72;
      body.wall(p(t - r, 0.03), p(t + r, 0.03), y - r, y + r, A.hole);
      // Of the deep reveal one sees the sill and, from most sides, one cheek
      const e = r - 0.35;
      for (const corners of [[[-r, -r], [r, -r], [e, -e], [-e, -e]], [[-r, -r], [-e, -e], [-e, r], [-r, r]]]) {
        body.add(corners.map(([q, up]) => { const c = p(t + q, 0.04); return [c.x, y + up, c.z]; }), [nx, 0, nz], A.sill);
      }
    }
  }
  // The door faces the garden, to the north-west
  const door = MOSQUE.at(0, -half + 0.7);
  body.box(door.x, door.z, turn, 1.6, 0.12, 0, 2.5, A.dark, { top: null });
  colliders.push(outlineCollider(walls, foot, height), outlineCollider(square(half - 0.75), 0, foot));

  // The minaret: closed on its narrow sides, slotted from top to bottom on the broad ones
  body.box(m.x, m.z, m.turn, m.hu, m.hv, 0, m.height, A.mosque);
  const slab = frame(m.x, m.z, m.turn), n = 16, step = (m.height - 3.4) / n;
  for (const s of [1, -1]) for (let i = 0; i < n; i++) {
    const [p, q] = [-s, s].map((e) => slab.at(e * (m.hu - 0.5), -s * (m.hv + 0.03))), y = 2.6 + i * step;
    body.wall(p, q, y, y + step * 0.42, A.slot);
    const ledge = slab.at(0, -s * (m.hv + 0.1));
    near.box(ledge.x, ledge.z, m.turn, m.hu - 0.5, 0.1, y - 0.12, y, A.mosque);
  }
  const lamp = slab.at(0, 0);
  body.box(lamp.x, lamp.z, m.turn, 0.5, 0.3, m.height, m.height + 0.5, A.lamp);
  colliders.push(outlineCollider(slab.ring([-m.hu, -m.hv, m.hu, -m.hv, m.hu, m.hv, -m.hu, m.hv]), 0, m.height));

  // Awnings over the parked cars east of the box
  for (const [ax, az, at, hu, hv] of [[883.7, -1784.8, 0.924, 17.7, 2.4], [898.1, -1787.7, 0.924, 11.5, 2.2]]) {
    body.box(ax, az, at, hu, hv, 2.9, 3.05, A.shade, { bottom: true });
    const row = frame(ax, az, at);
    for (let u = -hu + 1; u <= hu; u += 5) {
      const p = row.at(u, 0);
      near.box(p.x, p.z, at, 0.08, 0.08, 0, 2.9, A.steel, { top: null });
    }
    colliders.push(outlineCollider(row.ring([-hu, -hv, hu, -hv, hu, hv, -hu, hv]), 2.9, 3.05));
  }
}

// ---- Al Baraka Tower ------------------------------------------------------------------------------------------------

// Its neighbour towards the north, as far as the aerial photograph shows it: two blocks with a dark cleft between,
// their long sides cut into fields by pale struts. Every other field is hung with upright slats; between them lies dark
// glass with a pale ledge at each floor. The front is measured; the sides one does not see repeat it.
const BARAKA = {
  height: 41.5,
  wide: [812.4, -1871.1, 755.8, -1918.5, 752.9, -1898.9, 752.2, -1892.6, 750.2, -1879.6, 805, -1862.9],
  slim: [749.5, -1923.5, 725.7, -1942.8, 714.6, -1887.9, 726, -1885.2, 735.6, -1900.4, 738.8, -1905.8],
  cleft: [752.9, -1898.9, 738.8, -1905.8, 735.6, -1900.4, 752.2, -1892.6]
};
// Across a side from its left and up it, as shares: the struts, the fields with slats, those with ledges
const WIDE = {
  struts: [[0, 0.68, 0.37, 1], [0.09, 1, 0.05, 0.25], [0.087, 0.77, 0.79, 0], [0.6, 1, 0.83, 0], [0.43, 1, 1, 0.547],
    [0.6, 1, 0.18, 0], [0.6, 0, 1, 0.547], [0.05, 0.25, 0.5, 0]],
  slats: [[[0.09, 1], [0.43, 1], [0.55, 0.93], [0.346, 0.467], [0.087, 0.77]], 
    [[0, 0], [0, 0.68], [0.087, 0.77], [0.05, 0.25]], [[0, 0], [0.05, 0.25], [0.265, 0.117], [0.18, 0]],
    [[0.18, 0], [0.346, 0.467], [0.684, 0.139], [0.6, 0]],
    [[0.43, 1], [0.6, 1], [0.637, 0.87], [0.55, 0.93]], [[0.637, 0.87], [1, 0.547], [0.767, 0.246]],
    [[1, 0], [0.6, 0], [0.684, 0.139], [0.767, 0.246], [1, 0.547]]],
  ledges: [[[0, 0.68], [0, 1], [0.09, 1], [0.087, 0.77]], [[0.087, 0.77], [0.346, 0.467], [0.265, 0.117], [0.05, 0.25]],
    [[0.55, 0.93], [0.637, 0.87], [0.767, 0.246], [0.684, 0.139], [0.346, 0.467]],
    [[0.6, 1], [1, 1], [1, 0.547], [0.637, 0.87]]]
};
const SLIM = {
  struts: [[0.88, 1, 0.39, 0], [0, 0.424, 1, 0.78], [0, 0.424, 1, 0]],
  slats: [[[0.88, 1], [1, 1], [1, 0.78], [0.73, 0.68]], [[0, 0.424], [0.73, 0.68], [0.5, 0.22]],
    [[0, 0], [0, 0.424], [0.5, 0.22], [0.39, 0]], [[0.39, 0], [0.5, 0.22], [1, 0]]],
  ledges: [[[0, 0.424], [0, 1], [0.88, 1], [0.73, 0.68]], [[0.73, 0.68], [1, 0.78], [1, 0], [0.5, 0.22]]]
};
const PLAIN = { struts: [], slats: [], ledges: [[[0, 0], [0, 1], [1, 1], [1, 0]]] };

function buildBaraka(body, colliders) {
  const { height } = BARAKA, storey = height / 9.5, ring = (flat) => frame(0, 0, 0).ring(flat);
  for (const [flat, front] of [[BARAKA.wide, WIDE], [BARAKA.slim, SLIM]]) {
    const outline = ring(flat);
    for (const { a, dx, dz, length, nx, nz } of edgesOf(outline)) {
      // (the outline runs so that its outside lies on the left: seen from there a side starts at b)
      const { struts, slats, ledges } = length < 20 ? PLAIN : front, panes = length / 1.6;
      // A field given by its corners [t, h], `out` metres before the wall
      const field = (corners, out, surface, at = null) => body.add(corners.map(([t, h]) => {
        const along = length * (1 - t);
        return [a.x + dx * along + nx * out, h * height, a.z + dz * along + nz * out];
      }), [nx, 0, nz], surface, at);
      field([[0, 0], [1, 0], [1, 1], [0, 1]], 0, A.tower, [[0, 0], [panes, 0], [panes, 9.5], [0, 9.5]]);
      for (const corners of slats) field(corners, 0.12, A.slats, corners.map(([t]) => [t * length / 1.3, 0]));
      for (const corners of ledges) for (let y = storey; y < height; y += storey) {
        // From where to where the field reaches at the height of this floor
        const h = y / height, cuts = [];
        corners.forEach(([t0, h0], i) => {
          const [t1, h1] = corners[(i + 1) % corners.length];
          if (h0 !== h1 && (h - h0) * (h - h1) <= 0) cuts.push(t0 + (t1 - t0) * (h - h0) / (h1 - h0));
        });
        const lo = Math.min(...cuts), hi = Math.max(...cuts), under = h - 0.42 / height;
        if ((hi - lo) * length > 1) field([[lo, under], [hi, under], [hi, h], [lo, h]], 0.2, A.strut);
      }
      for (const [t0, h0, t1, h1] of struts) {
        const across = (t1 - t0) * length, up = (h1 - h0) * height, w = 0.34 / Math.hypot(across, up);
        const t = up * w / length, h = -across * w / height; // half its breadth, square to it
        field([[t0 - t, h0 - h], [t1 - t, h1 - h], [t1 + t, h1 + h], [t0 + t, h0 + h]], 0.3, A.strut);
      }
    }
    const top = inset(outline, 0.7);
    body.strip(outline, top, height, A.strut);
    for (const { a, b } of edgesOf(top)) body.wall(a, b, height - 1, height, A.strut, { back: true });
    body.flat(top, height - 1, A.lid);
    colliders.push(outlineCollider(outline, 0, height));
  }
  const cleft = ring(BARAKA.cleft);
  body.walls(cleft, [0, height - 3], A.dark, 1.6, storey);
  body.flat(cleft, height - 3, A.lid);
  colliders.push(outlineCollider(cleft, 0, height - 3));
  // The plant on the roofs
  for (const [x, z, hu, hv, h] of [[779, -1893, 9, 4, 1.6], [796, -1878, 6, 2, 1.2], [733, -1921, 7, 3, 1.5]]) {
    body.box(x, z, 0.698, hu, hv, height - 1, height + h, A.kerb);
  }
}

export { buildArcapita, arcapitaHeight, deckAt, ARCAPITA, MOSQUE };
