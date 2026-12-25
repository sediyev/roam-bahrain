import { MAP, DECK } from './marassi-map.js';
import { SURFACE, FRET_PANEL } from './marassi-materials.js';
import { Faces, look, points, edgesOf, boxRing, outlineCollider, inset } from './marassi-shapes.js';
import { distToSegment, pointInPolygon } from './polygon.js';
import { mulberry32 } from './random.js';

// The buildings of Marassi Al Bahrain on their mapped outlines: the mall Marassi Galleria with its car park, the two
// apartment slabs and the hotels that grow out of it, and the three blocks of flats round a pool deck by the beach.
//
// What they rest on: the outlines are the map's. A photograph shows the district's white folded walls and the tall white
// panels cut to a key pattern; a drawing by the developer the hotels' white frames filled with panels in white, brown and
// gold under a pergola, and timber and gilt screens on the flats. Sourced floors: 11 for the flats, three levels of shops
// and eight of parking. The hotels' floors, the metres and where each motif goes are judgement.
//
// Each part has three sets of faces: `body` is always drawn, `near` holds real balconies, fins and screens, which `far`
// replaces with a front that has them painted on.

const MALL = 22, LEVEL = 3.1, PARKING = 8 * LEVEL; // m, their roofs
const TURN = 56.8 * Math.PI / 180; // the mall's long axis
const PANEL = 5.6; // m, width of a fret panel in the photograph
const BAR = PANEL / FRET_PANEL;

const L = {
  white: look(0xe9e3d6, SURFACE.render, 0, 0.1),
  canvas: look(0xece7dc, SURFACE.render),
  bright: look(0xefebe1, SURFACE.render, 0, 0.42), // walls the floodlights face
  dim: look(0xddd5c5, SURFACE.render),
  sand: look(0xcdbfa6, SURFACE.render),
  cream: look(0xdccfb8, SURFACE.render, 0, 0.12),
  soffit: look(0x8a6a48, SURFACE.render, 0, 0.5),
  bronze: look(0x5b4632, SURFACE.render, 0, 0.1),
  fret: look(0xece6da, SURFACE.fret, 1, 0.16),
  shop: look(0x2b3336, SURFACE.glass, 1),
  glazed: look(0x33434a, SURFACE.glass, 0.35),
  skylight: look(0x4a6068, SURFACE.glass, 0.55),
  rooms: look(0xddd3c1, SURFACE.rooms),
  rail: look(0x9db0ae, SURFACE.rail),
  timber: look(0x7a5636, SURFACE.slats),
  gold: look(0xb8904f, SURFACE.slats),
  roof: look(0xc9c0af, SURFACE.roof),
  terrace: look(0xcfc1a7, SURFACE.roof),
  cars: look(0xa39c90, SURFACE.cars),
  decks: look(0xe0d9ca, SURFACE.decks, 0, 0.08),
  plant: look(0x5f6b38, SURFACE.plant),
  pool: look(0x3fa3a8, SURFACE.pool)
};
const facade = (hex, share) => look(hex, SURFACE.facade, share, 0.09);

const lerp = (a, b, t) => a + (b - a) * t;
const between = (a, b, t) => ({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) });
const inRing = (ring, x, z, margin = 0) => pointInPolygon(ring, x, z) &&
  ring.every((p, i) => { const q = ring[(i + 1) % ring.length]; return distToSegment(x, z, p.x, p.z, q.x, q.z) >= margin; });

const parts = () => ({ body: new Faces(), near: new Faces(), far: new Faces() });

// ---------------------------------------------------------------------------------------------------------------------
// Floors of flats or hotel rooms
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Floors with balconies all round an outline, from y0 up: a set-back glazed wall, slabs, glass balustrades, white fins,
 * and between slab and slab a panel here and there, drawn from `panels` [[surface, weight]] for `share` of the places.
 * `hidden`: below this height the edges marked i stand against another part and get no balconies.
 */
function floors(out, ring, { y0, count, storey, share, panels, accent, edges = '', hidden = 0, seed = 1, depth = 1.7, bay = 3.7, pergola = 0 }) {
  const { body, near, far } = out, random = mulberry32(seed);
  const top = y0 + count * storey, inner = inset(ring, depth), outer = edgesOf(ring), set = edgesOf(inner);
  const total = panels.reduce((s, [, w]) => s + w, 0);
  const pick = () => { let r = random() * total; for (const [surface, w] of panels) if ((r -= w) < 0) return surface; return panels[0][0]; };

  outer.forEach((e, i) => {
    const { a, b, length } = e, s = set[i], blind = edges[i] === 'i';
    const from = blind ? Math.max(0, Math.ceil((hidden - y0) / storey)) : 0;
    const bays = Math.max(1, Math.round(length / bay));
    if (length > 2.6) near.wall(s.a, s.b, y0, top, L.rooms, { at: [0, bays, 0, count] });
    else near.wall(s.a, s.b, y0, top, L.dim);
    far.wall(a, b, y0 + from * storey, top, facade(accent, length > 2.6 ? share : 0), { at: [0, bays, from, count] });

    for (let k = from; k < count; k++) {
      const y = y0 + k * storey;
      if (k > 0) {
        near.wall(a, b, y - 0.3, y, L.white);
        near.add([[a.x, y - 0.3, a.z], [b.x, y - 0.3, b.z], [s.b.x, y - 0.3, s.b.z], [s.a.x, y - 0.3, s.a.z]], [0, -1, 0], L.dim);
        near.add([[a.x, y, a.z], [b.x, y, b.z], [s.b.x, y, s.b.z], [s.a.x, y, s.a.z]], [0, 1, 0], L.sand);
      }
      near.casting = false;
      near.wall(a, b, y, y + 1.05, L.rail, { at: [0, Math.max(1, Math.round(length / 1.3)), 0, 1], out: -0.06 });
      if (length > 5) {
        const places = Math.max(2, Math.round(length / 1.5));
        for (let j = 0; j < places; j++) {
          if (random() >= share) continue;
          const p = between(a, b, j / places), q = between(a, b, (j + 1) / places), surface = pick();
          const at = [0, 6, 0, 1];
          near.wall(p, q, y, y + storey - 0.3, surface, { at, out: 0.03 });
          near.wall(p, q, y, y + storey - 0.3, surface, { at, out: -0.03, back: true });
        }
      }
      near.casting = true;
    }
    // Fins part the flats, every second bay
    if (length > 6) {
      const fins = Math.max(1, Math.round(bays / 2)), low = y0 + from * storey;
      for (let j = 0; j <= fins; j++) {
        const t = j === 0 ? 0.15 / length : j === fins ? 1 - 0.15 / length : j / fins;
        const p = between(a, b, t), hx = e.dx * 0.11, hz = e.dz * 0.11, dx = e.nx * depth, dz = e.nz * depth;
        const f0 = { x: p.x - hx, z: p.z - hz }, f1 = { x: p.x + hx, z: p.z + hz };
        near.wall(f0, f1, low, top, L.white, { out: 0.05 });
        near.wall({ x: f0.x - dx, z: f0.z - dz }, f0, low, top, L.white);
        near.wall(f1, { x: f1.x - dx, z: f1.z - dz }, low, top, L.white);
      }
    }
  });

  // The roof and its parapet
  const lip = inset(ring, 0.35);
  body.flat(lip, top + 0.05, L.roof, { turn: TURN });
  body.strip(ring, lip, top + 1.1, L.white);
  near.strip(ring, inner, top - 0.4, L.dim, true);
  outer.forEach(({ a, b }, i) => {
    body.wall(a, b, top - 0.4, top + 1.1, L.bright);
    body.wall(lip[i], lip[(i + 1) % lip.length], top, top + 1.1, L.dim, { back: true });
  });
  for (const e of outer) { // lifts and machines
    if (e.length < 24) continue;
    const m = between(e.a, e.b, 0.35 + random() * 0.3), x = m.x - e.nx * 8.5, z = m.z - e.nz * 8.5;
    if (inRing(ring, x, z, 5)) body.box(x, z, Math.atan2(e.dz, e.dx), 5.5, 2.3, top, top + 2.9, L.cream);
  }
  if (pergola) crown(out, ring, top + 1.1, pergola);
}

// An open frame round the roof, with laths across its inner side
function crown({ body, near }, ring, y0, height) {
  const outer = inset(ring, 0.05), inner = inset(ring, 0.6), lath = inset(ring, 3.2), y = y0 + height;
  body.casting = false;
  body.strip(outer, inner, y + 0.5, L.white);
  body.strip(outer, inner, y, L.dim, true);
  body.strip(inner, lath, y + 0.3, L.timber);
  edgesOf(outer).forEach((e, i) => {
    body.wall(e.a, e.b, y, y + 0.5, L.bright);
    body.wall(inner[i], inner[(i + 1) % inner.length], y, y + 0.5, L.dim, { back: true });
    const posts = Math.max(1, Math.round(e.length / 7.4));
    for (let j = 0; j < posts; j++) {
      const p = between(e.a, e.b, (j + 0.5) / posts);
      body.box(p.x - e.nx * 0.3, p.z - e.nz * 0.3, Math.atan2(e.dz, e.dx), 0.16, 0.16, y0, y, L.white, { top: null });
    }
  });
  near.strip(inner, lath, y + 0.26, L.timber, true);
  body.casting = true;
}

// ---------------------------------------------------------------------------------------------------------------------
// What stands under them
// ---------------------------------------------------------------------------------------------------------------------

/** Two storeys filling an outline: shops and lobbies below, parking behind cut panels above. Its roof is the pool deck */
function podium(out, ring, { height = DECK, edges = '', roof = L.terrace } = {}) {
  const { body, near } = out;
  edgesOf(ring).forEach(({ a, b, length }, i) => {
    if (edges[i] === 'i') return body.wall(a, b, 0, height, L.white);
    const columns = Math.max(1, Math.round(length / PANEL)), at = (k) => between(a, b, k / columns);
    for (let k = 0; k < columns; k++) {
      const glass = length > 4 && k % 4 !== 2;
      body.wall(at(k), at(k + 1), 0, 4.1, glass ? L.shop : L.white, { at: [0, 3, 0, 1] });
    }
    body.wall(a, b, 4.1, 4.75, L.bright, { out: 0.9 });
    const q = (p, o, y) => [p.x + (b.z - a.z) / length * o, y, p.z + (a.x - b.x) / length * o];
    body.add([q(a, 0, 4.1), q(b, 0, 4.1), q(b, 0.9, 4.1), q(a, 0.9, 4.1)], [0, -1, 0], L.soffit);
    body.add([q(a, 0, 4.75), q(b, 0, 4.75), q(b, 0.9, 4.75), q(a, 0.9, 4.75)], [0, 1, 0], L.white);
    if (length > 4) body.wall(a, b, 4.75, height, L.fret, { at: [0, columns * FRET_PANEL, 0, (height - 4.75) / BAR], extras: [1, 1, 0.45, 0.45] });
    else body.wall(a, b, 4.75, height, L.white);
    near.casting = false;
    near.wall(a, b, height, height + 1.1, L.rail, { at: [0, Math.round(length / 1.4), 0, 1], out: -0.12 });
    near.casting = true;
  });
  body.flat(ring, height, roof, { turn: TURN });
}

/** An open ground floor: a glazed hall set back behind columns, under the slab the floors above stand on */
function hall(out, ring, height, edges = '', hidden = 0) {
  const { body } = out, inner = inset(ring, 1.9), set = edgesOf(inner);
  edgesOf(ring).forEach((e, i) => {
    const s = set[i];
    if (edges[i] === 'i' && hidden > height) return body.wall(e.a, e.b, 0, height, L.white);
    body.wall(s.a, s.b, 0, height, e.length > 3 ? L.shop : L.white, { at: [0, Math.max(1, Math.round(e.length / 2)), 0, 1] });
    body.wall(e.a, e.b, height - 0.6, height, L.bright);
    const columns = Math.floor(e.length / 7.4);
    for (let j = 0; j <= columns; j++) {
      if (e.length < 5) break;
      const p = between(e.a, e.b, (j * 7.4 + (e.length - columns * 7.4) / 2) / e.length);
      body.box(p.x - e.nx * 0.45, p.z - e.nz * 0.45, Math.atan2(e.dz, e.dx), 0.3, 0.3, 0, height - 0.6, L.white, { top: null });
    }
  });
  body.strip(ring, inner, height - 0.6, L.soffit, true);
  body.strip(ring, inner, height, L.sand);
}

/** A flat-roofed pavilion of glass under a broad white slab, as the restaurants and kiosks by the beach are */
function pavilion({ body }, ring, height, glassIn, surface = L.bright) {
  const inner = inset(ring, glassIn), set = edgesOf(inner);
  body.flat(ring, height + 0.45, L.roof, { turn: TURN });
  body.strip(ring, inner, height, L.soffit, true);
  edgesOf(ring).forEach((e, i) => {
    const s = set[i];
    body.wall(e.a, e.b, height, height + 0.45, surface);
    body.wall(s.a, s.b, 0, height, L.shop, { at: [0, Math.max(1, Math.round(s.length / 1.8)), 0, 1] });
    if (e.length > 4) {
      body.box(e.a.x - e.nx * 0.3 + e.dx * 0.3, e.a.z - e.nz * 0.3 + e.dz * 0.3, Math.atan2(e.dz, e.dx), 0.14, 0.14, 0, height, L.bronze, { top: null });
    }
  });
}

/** A pergola of dark timber: posts, beams and laths */
function pergola(faces, x, z, turn, hu, hv, y0 = 0.22, height = 3) {
  const cs = Math.cos(turn), sn = Math.sin(turn), at = (u, v) => [x + u * cs - v * sn, z + u * sn + v * cs];
  const frames = Math.max(1, Math.round(hu * 2 / 4.2)), y = y0 + height;
  for (let i = 0; i <= frames; i++) {
    const u = lerp(-hu + 0.12, hu - 0.12, i / frames);
    for (const v of [-hv + 0.12, hv - 0.12]) faces.box(...at(u, v), turn, 0.11, 0.11, y0, y, L.bronze, { top: null });
    faces.box(...at(u, 0), turn, 0.08, hv, y, y + 0.28, L.bronze, { bottom: true });
  }
  const corners = [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv]].map(([u, v]) => { const p = at(u, v); return [p[0], y + 0.3, p[1]]; });
  const laths = [[0, 0], [hu * 2 / 0.36, 0], [hu * 2 / 0.36, 1], [0, 1]];
  faces.add(corners, [0, 1, 0], L.timber, laths);
  faces.add(corners, [0, -1, 0], L.timber, laths);
}

// ---------------------------------------------------------------------------------------------------------------------
// Marassi Galleria
// ---------------------------------------------------------------------------------------------------------------------

// Heights that zigzag along a wall, a node every `step` metres, for its folded edges
function folds(seed, step, low, high) {
  const random = mulberry32(seed), nodes = Array.from({ length: 80 }, (_, i) => lerp(low, high, i % 2 ? 0.55 + random() * 0.45 : random() * 0.4));
  return (s) => { const i = Math.floor(s / step); return lerp(nodes[i % 80], nodes[(i + 1) % 80], s / step - i); };
}

function mall(out, signs) {
  const { body, near } = out, ring = points(MAP.mall.ring), kinds = MAP.mall.edges;
  const foot = folds(5, 31, 6.4, 11.2), crest = folds(9, 43, MALL + 0.8, MALL + 5), swell = folds(3, 13, 0.5, 3);
  let run = 0;
  edgesOf(ring).forEach((e, i) => {
    const { a, b, length, nx, nz } = e, kind = kinds[i], start = run;
    run += length;
    if (kind === 'i') {
      body.wall(a, b, 0, MALL + 0.8, L.white);
      body.wall(a, b, MALL, MALL + 0.8, L.dim, { back: true });
      return;
    }
    const columns = Math.max(1, Math.round(length / PANEL)), at = (k) => between(a, b, k / columns), s = (k) => start + length * k / columns;
    const promenade = kind === 's', bands = [];
    for (let k = 0; k < columns; k++) {
      const p = at(k), q = at(k + 1);
      const low = promenade ? [10.6, 10.6] : [foot(s(k)), foot(s(k + 1))], high = [crest(s(k)), crest(s(k + 1))];
      bands.push([p, q, low]);
      if (length > 3) {
        const u = k * FRET_PANEL, rise = (y) => (y + 0.01) / BAR;
        body.add([[p.x, low[0], p.z], [q.x, low[1], q.z], [q.x, high[1], q.z], [p.x, high[0], p.z]], [nx, 0, nz], L.fret,
          [[u, rise(low[0])], [u + FRET_PANEL, rise(low[1])], [u + FRET_PANEL, rise(high[1])], [u, rise(high[0])]], [1, 1, 0.02, 0.02]);
      } else body.wall(p, q, low, high, L.white);
      // Coping, and the back of the parapet over the roof
      body.wall(p, q, [high[0] - 0.25, high[1] - 0.25], [high[0] + 0.15, high[1] + 0.15], L.bright, { out: 0.18 });
      body.add([[p.x + nx * 0.18, high[0] + 0.15, p.z + nz * 0.18], [q.x + nx * 0.18, high[1] + 0.15, q.z + nz * 0.18],
        [q.x - nx * 0.4, high[1] + 0.15, q.z - nz * 0.4], [p.x - nx * 0.4, high[0] + 0.15, p.z - nz * 0.4]], [0, 1, 0], L.white);
      body.wall(p, q, MALL, [high[0] + 0.15, high[1] + 0.15], L.dim, { out: -0.4, back: true });
    }
    if (promenade) return arcade(e, bands);

    // The folded white wall in front of the panels' feet, with shop windows
    const forward = (p, d) => ({ x: p.x + nx * d, z: p.z + nz * d });
    for (const [k, [p, q, low]] of bands.entries()) {
      const d0 = swell(s(k)), d1 = swell(s(k + 1)), f0 = forward(p, d0), f1 = forward(q, d1);
      if (length > 9 && k % 3 !== 2 && k > 0 && k < columns - 1) {
        body.wall(f0, f1, 0, 0.5, L.bright);
        body.wall(f0, f1, 0.5, 4.6, L.shop, { at: [k * 3, k * 3 + 3, 0, 1] });
        body.wall(f0, f1, 4.6, low, L.bright);
      } else body.wall(f0, f1, 0, low, L.bright);
      body.add([[f0.x, low[0], f0.z], [f1.x, low[1], f1.z], [q.x, low[1] + 0.35, q.z], [p.x, low[0] + 0.35, p.z]],
        [nx * 0.3, 0.95, nz * 0.3], L.bright);
    }
    body.wall(a, forward(a, swell(start)), 0, foot(start), L.bright);
    body.wall(forward(b, swell(run)), b, 0, foot(run), L.bright);
  });

  // The glazed arcade towards the promenade: shops and cafés behind columns, a terrace over them
  function arcade({ a, b, length, dx, dz, nx, nz }, bands) {
    const deep = 4.2, turn = Math.atan2(dz, dx), panes = Math.max(1, Math.round(length / 1.9));
    const o = (p, d, y) => [p.x + nx * d, y, p.z + nz * d];
    body.wall(a, b, 0, 5.1, L.shop, { at: [0, panes, 0, 1] });
    body.wall(a, b, 5.6, 9.4, L.shop, { at: [40, 40 + panes, 0, 1] });
    for (const [p, q, low] of bands) body.wall(p, q, 9.4, low, L.bright, { out: 0.25 });
    body.wall(a, b, 5.05, 5.6, L.bright, { out: deep });
    body.add([o(a, 0, 5.05), o(b, 0, 5.05), o(b, deep, 5.05), o(a, deep, 5.05)], [0, -1, 0], L.soffit);
    body.add([o(a, 0, 5.6), o(b, 0, 5.6), o(b, deep, 5.6), o(a, deep, 5.6)], [0, 1, 0], L.sand);
    for (const [p, turned] of [[a, false], [b, true]]) {
      const q = { x: p.x + nx * deep, z: p.z + nz * deep };
      body.wall(turned ? q : p, turned ? p : q, 5.05, 5.6, L.bright);
    }
    near.casting = false;
    near.wall(a, b, 5.6, 6.7, L.rail, { at: [0, Math.round(length / 1.4), 0, 1], out: deep - 0.12 });
    near.casting = true;
    const columns = Math.max(1, Math.round(length / 6.5));
    for (let j = 0; j <= columns && length > 6; j++) {
      const t = lerp(0.35 / length, 1 - 0.35 / length, j / columns), p = between(a, b, t);
      body.box(p.x + nx * (deep - 0.45), p.z + nz * (deep - 0.45), turn, 0.22, 0.22, 0, 5.05, L.white, { top: null });
      body.box(p.x + nx * 0.2, p.z + nz * 0.2, turn, 0.3, 0.35, 5.6, 9.4, L.white, { top: null });
    }
  }

  body.flat(ring, MALL, L.roof, { turn: TURN });
  mallRoof(out, ring);

  // The entrances: white folded halls that stand out of the walls, a tall glazed mouth in the end towards the street
  const mouths = { portal51: [3, 25.5, 28.5, 1], portal64: [2, 28.5, 25, 1], portal53: [1, 27, 24.5, 1], portal57: [0, 23.5, 25, 0], portal112: [2, 25, 28.5, 1] };
  // and the name in long letters where a broad wall faces the street and the promenade
  const all = edgesOf(ring);
  nameBoard(body, signs, all[15], 0.42, 24, [11.6, 11], [18.6, 20.4], 1.15);
  nameBoard(body, signs, all[40], 0.46, 18, [11.6, 11.6], [17.4, 18.6], 0.6);
  for (const [name, [open, ha, hb, named]] of Object.entries(mouths)) portal(out, points(MAP[name].ring), open, ha, hb, named ? signs : null);
}

/** The name on a white slab that stands proud of edge e, about t of the way along it. y0, y1: its slanted foot and top */
function nameBoard(body, signs, e, t, width, y0, y1, out) {
  const half = (width / 2 + 1.6) / e.length, a = between(e.a, e.b, t - half), b = between(e.a, e.b, t + half);
  const side = (p, y, d, h) => [p.x + e.nx * d, y + h, p.z + e.nz * d];
  body.wall(a, b, y0, y1, L.bright, { out });
  body.wall(a, b, y0, y1, L.dim, { out: out - 0.35, back: true });
  for (const [p, k, s] of [[a, 0, -1], [b, 1, 1]]) {
    body.add([side(p, y0[k], 0, 0), side(p, y0[k], out, 0), side(p, y1[k], out, 0), side(p, y1[k], 0, 0)], [e.dx * s, 0, e.dz * s], L.bright);
  }
  body.add([side(a, y1[0], 0, 0), side(b, y1[1], 0, 0), side(b, y1[1], out, 0), side(a, y1[0], out, 0)], [0, 1, 0], L.white);
  body.add([side(a, y0[0], 0, 0), side(b, y0[1], 0, 0), side(b, y0[1], out, 0), side(a, y0[0], out, 0)], [0, -1, 0], L.dim);
  const m = between(e.a, e.b, t), y = (y0[0] + y0[1] + y1[0] + y1[1]) / 4;
  signs.push({ x: m.x + e.nx * (out + 0.06), z: m.z + e.nz * (out + 0.06), nx: e.nx, nz: e.nz, y, width });
}

function portal({ body }, ring, open, ha, hb, signs) {
  const low = Math.min(ha, hb) - 1.6;
  const height = ring.map((_, i) => (i === open ? ha : i === (open + 1) % 4 ? hb : low));
  const edges = edgesOf(ring);
  edges.forEach((e, i) => {
    const j = (i + 1) % 4;
    if (i !== open) return body.wall(e.a, e.b, 0, [height[i], height[j]], L.bright);
    // The mouth: jambs, a slanted lintel, reveals of dark timber, glass set back 3 m
    const side = Math.min(2, e.length * 0.17), top = 11, deep = 3, t = side / e.length;
    const p = between(e.a, e.b, t), q = between(e.a, e.b, 1 - t);
    body.wall(e.a, p, 0, [ha, lerp(ha, hb, t)], L.bright);
    body.wall(q, e.b, 0, [lerp(ha, hb, 1 - t), hb], L.bright);
    body.wall(p, q, [top, top + 1.6], [lerp(ha, hb, t), lerp(ha, hb, 1 - t)], L.bright);
    const back = (c) => ({ x: c.x - e.nx * deep, z: c.z - e.nz * deep }), pb = back(p), qb = back(q);
    body.wall(pb, p, 0, [top, top], L.soffit, { back: true });
    body.wall(q, qb, 0, [top + 1.6, top + 1.6], L.soffit, { back: true });
    body.add([[p.x, top, p.z], [q.x, top + 1.6, q.z], [qb.x, top + 1.6, qb.z], [pb.x, top, pb.z]], [0, -1, 0], L.soffit);
    body.wall(pb, qb, 0, [top, top + 1.6], L.shop, { at: [0, Math.round(e.length / 1.7), 0, 3] });
    // A canopy over the doors
    const turn = Math.atan2(e.dz, e.dx), m = between(e.a, e.b, 0.5);
    body.box(m.x + e.nx * 1.6, m.z + e.nz * 1.6, turn, e.length / 2 - side, 2.6, 4.4, 4.75, L.bronze, { bottom: true });
    signs?.push({ x: m.x + e.nx * 0.12, z: m.z + e.nz * 0.12, nx: e.nx, nz: e.nz, y: (top + 1.6 + low + 1.6) / 2 + 0.6, width: e.length * 0.86 });
  });
  for (const tri of [[0, 1, 2], [0, 2, 3]]) {
    body.add(tri.map((i) => [ring[i].x, height[i], ring[i].z]), [0, 1, 0], L.white);
  }
}

// Skylights over the halls, where the map has trees standing inside the mall, planting and machines between them
function mallRoof({ body }, ring) {
  const cs = Math.cos(TURN), sn = Math.sin(TURN), at = (u, v) => ({ x: 6800 + u * cs - v * sn, z: -7706 + u * sn + v * cs });
  const vaults = [[-148, 0, -17, 0], [17, 0, 104, 0], [0, 17, 0, 62], [-95, -40, -95, -5], [-95, 5, -95, 62]];
  for (const [u0, v0, u1, v1] of vaults) {
    const a = at(u0, v0), b = at(u1, v1), l = Math.hypot(b.x - a.x, b.z - a.z), hw = 4.6, y0 = MALL + 0.9, y1 = MALL + 3.4;
    const [e] = edgesOf([a, b], false), side = (p, k) => ({ x: p.x + e.nx * hw * k, z: p.z + e.nz * hw * k });
    const panes = Math.round(l / 2.2);
    for (const k of [1, -1]) {
      const p = side(a, k), q = side(b, k);
      body.wall(p, q, MALL, y0, L.white, { back: k < 0 });
      body.add([[p.x, y0, p.z], [q.x, y0, q.z], [b.x, y1, b.z], [a.x, y1, a.z]], [e.nx * k * 0.5, 0.85, e.nz * k * 0.5], L.skylight,
        [[0, 0], [panes, 0], [panes, 2], [0, 2]]);
    }
    for (const [p, d] of [[a, -1], [b, 1]]) {
      const p0 = side(p, 1), p1 = side(p, -1);
      body.add([[p0.x, MALL, p0.z], [p1.x, MALL, p1.z], [p1.x, y0, p1.z], [p.x, y1, p.z], [p0.x, y0, p0.z]], [e.dx * d, 0, e.dz * d], L.glazed,
        [[0, 0], [4, 0], [4, 0.4], [2, 1.4], [0, 0.4]]);
    }
  }
  // The dome over the main hall
  const c = at(0, 0), n = 12, circle = (r) => Array.from({ length: n }, (_, i) => ({ x: c.x + r * Math.cos(i / n * Math.PI * 2), z: c.z + r * Math.sin(i / n * Math.PI * 2) }));
  const tiers = [[16.5, MALL + 1.4], [11.5, MALL + 5], [0.01, MALL + 7.2]];
  edgesOf(circle(16.5)).forEach(({ a, b }) => body.wall(a, b, MALL, tiers[0][1], L.white));
  for (const [[r0, y0], [r1, y1]] of [[tiers[0], tiers[1]], [tiers[1], tiers[2]]]) {
    const low = circle(r0), high = circle(r1);
    edgesOf(low).forEach((e, i) => {
      const j = (i + 1) % n, k = (r0 - r1) / (y1 - y0), s = Math.hypot(1, k);
      body.add([[e.a.x, y0, e.a.z], [e.b.x, y0, e.b.z], [high[j].x, y1, high[j].z], [high[i].x, y1, high[i].z]],
        [e.nx / s, k / s, e.nz / s], L.skylight, [[i * 3, 0], [i * 3 + 3, 0], [i * 3 + 3, 2], [i * 3, 2]]);
    });
  }
  // Beds and machines
  const random = mulberry32(77), beds = [];
  for (let u = -190; u < 190; u += 19) {
    for (let v = -110; v < 90; v += 17) {
      const p = at(u + random() * 4, v + random() * 4), bed = random() < 0.42;
      const hu = bed ? 7.6 : 3 + random() * 3, hv = bed ? 4 + random() * 3 : 2.1;
      const clear = vaults.every(([u0, v0, u1, v1]) => distToSegment(u, v, u0, v0, u1, v1) > 15) && Math.hypot(u, v) > 28;
      if (!clear || random() < 0.12 || !inRing(ring, p.x, p.z, 10)) continue;
      if (bed) beds.push([p, hu, hv]);
      else body.box(p.x, p.z, TURN, hu, hv, MALL, MALL + 2.3, L.cream);
    }
  }
  for (const [p, hu, hv] of beds) {
    body.box(p.x, p.z, TURN, hu, hv, MALL, MALL + 0.6, L.dim, { top: null });
    const y = MALL + 0.55, r = boxRing(p.x, p.z, TURN, hu, hv);
    body.add(r.map((q) => [q.x, y, q.z]), [0, 1, 0], L.plant);
  }
}

function carPark({ body }, signs) {
  const ring = points(MAP.parking.ring), kinds = MAP.parking.edges;
  edgesOf(ring).forEach((e, i) => {
    const { a, b, length } = e;
    if (kinds[i] === 'i') {
      body.wall(a, b, 0, PARKING + 1, L.white);
    } else if (length < 14) {
      body.wall(a, b, 0, PARKING + 1, L.bright);
    } else {
      // Open decks and bays of cut panels in turn, a white frame between them
      const units = Math.max(2, Math.round(length / 14)), turn = Math.atan2(e.dz, e.dx);
      for (let k = 0; k < units; k++) {
        const p = between(a, b, k / units), q = between(a, b, (k + 1) / units);
        body.wall(p, q, 0, PARKING, L.decks, { at: [0, 2, 0, 8] });
        if (k % 3 === 1) {
          const wide = Math.round(length / units / PANEL) * FRET_PANEL;
          body.wall(p, q, LEVEL + 0.6, PARKING + 1.6, L.fret, { at: [0, wide, 0, (PARKING + 1 - LEVEL) / BAR], out: 0.9, extras: [0.95, 0.95, 0.1, 0.1] });
          body.wall(p, q, LEVEL + 0.6, PARKING + 1.6, L.dim, { out: 0.5, back: true });
        }
        const m = between(a, b, k / units);
        body.box(m.x + e.nx * 0.45, m.z + e.nz * 0.45, turn, 0.3, 0.55, 0, PARKING + 1.6, L.bright);
      }
      body.wall(a, b, PARKING - 0.1, PARKING + 1, L.white, { out: 0.05 });
    }
    body.wall(a, b, PARKING, PARKING + 1, L.dim, { back: true, out: -0.05 });
  });
  body.flat(ring, PARKING, L.cars, { turn: TURN });
  // White sails over the cars, and the two stair towers
  const cs = Math.cos(TURN), sn = Math.sin(TURN), at = (u, v) => ({ x: 6661.9 + u * cs - v * sn, z: -7681.1 + u * sn + v * cs });
  body.casting = false;
  for (let v = -33; v <= 30; v += 16.5) {
    for (let u = -140; u <= 140; u += 14) {
      if (Math.abs(u) < 10) continue;
      const corners = [[-6.6, -2.7, 3.4], [6.6, -2.7, 2.6], [6.6, 2.7, 3.4], [-6.6, 2.7, 2.6]].map(([a, b, y]) => { const p = at(u + a, v + b); return [p.x, PARKING + y, p.z]; });
      if (!corners.every(([x, , z]) => inRing(ring, x, z, 1.5))) continue;
      body.add(corners, [0, 1, 0], L.canvas);
    }
  }
  body.casting = true;
  for (const [u, v] of [[-118, 12], [0, 0], [120, -6]]) {
    const p = at(u, v);
    if (inRing(ring, p.x, p.z, 6)) body.box(p.x, p.z, TURN, 6, 4, PARKING, PARKING + 4.2, L.bright);
  }
  const front = edgesOf(ring).filter((_, i) => kinds[i] === 'f').sort((p, q) => q.length - p.length)[0];
  nameBoard(body, signs, front, 0.5, 30, [PARKING - 7.4, PARKING - 7], [PARKING + 2, PARKING + 3.4], 1.25);
}

// ---------------------------------------------------------------------------------------------------------------------

const GILT = [[L.gold, 0.4], [L.timber, 0.35], [L.white, 0.25]];
const HOTEL = [[L.white, 0.5], [L.timber, 0.28], [L.gold, 0.22]];
const PALE = [[L.white, 0.6], [L.gold, 0.4]];

/** The mall with everything that grows out of it. signs: where the name goes */
function buildMall(colliders, signs) {
  const out = parts();
  mall(out, signs);
  carPark(out, signs);
  colliders.push(outlineCollider(points(MAP.mall.ring), 0, MALL), outlineCollider(points(MAP.parking.ring), 0, PARKING));
  for (const name of ['portal51', 'portal64', 'portal53', 'portal57', 'portal112']) colliders.push(outlineCollider(points(MAP[name].ring), 0, 25));

  ['residenceWest', 'residenceEast'].forEach((name, i) => {
    const ring = points(MAP[name].ring), y0 = 8.4, count = 9, storey = 3.3;
    podium(out, ring, { height: y0, edges: MAP[name].edges, roof: L.terrace });
    floors(out, ring, { y0, count, storey, share: 0.46, panels: GILT, accent: 0xa98149, edges: MAP[name].edges, hidden: MALL, seed: 11 + i, pergola: 0 });
    colliders.push(outlineCollider(ring, 0, y0 + count * storey));
  });
  ['eastWing', 'eastSlab', 'eastEnd', 'southWing', 'southSlab'].forEach((name, i) => {
    const ring = points(MAP[name].ring), y0 = 5.4, count = 7, storey = 3.5, { edges } = MAP[name];
    hall(out, ring, y0, edges, MALL);
    floors(out, ring, { y0, count, storey, share: 0.4, panels: HOTEL, accent: 0x9a7346, edges, hidden: MALL, seed: 21 + i, pergola: name === 'southSlab' ? 0 : 3.1 });
    colliders.push(outlineCollider(ring, 0, y0 + count * storey));
  });
  return out;
}

/** The blocks of flats by the beach, the houses on Marassi Boulevard and the restaurants on the promenade */
function buildBlocks(colliders) {
  const out = parts(), { body, near } = out;
  const styles = {
    shores: { share: 0.24, panels: PALE, accent: 0xb99a68 },
    bay: { share: 0.3, panels: HOTEL, accent: 0x8f6c45 },
    vista: { share: 0.34, panels: GILT, accent: 0x94703f }
  };
  Object.entries(styles).forEach(([name, style], i) => {
    const plan = MAP[name], base = points(plan.podium), tower = points(plan.tower), count = 9, storey = 3.35;
    podium(out, base);
    floors(out, tower, { y0: DECK, count, storey, seed: 31 + i, pergola: 2.8, ...style });
    colliders.push(outlineCollider(base, 0, DECK), outlineCollider(tower, DECK, DECK + count * storey));
    // The pool deck: water in a pale rim, beds along the edges, a pergola at one end
    const [x, z, turn, hu, hv] = MAP.pools.slice(i * 5, i * 5 + 5), cs = Math.cos(turn), sn = Math.sin(turn);
    const at = (u, v) => [x + u * cs - v * sn, z + u * sn + v * cs];
    body.box(x, z, turn, hu + 0.6, hv + 0.6, DECK, DECK + 0.22, L.bright);
    const pool = (px, pz, a, b) => body.add(boxRing(px, pz, turn, a, b).map((p) => [p.x, DECK + 0.25, p.z]), [0, 1, 0], L.pool,
      [[0, 0], [a, 0], [a, b], [0, b]]);
    pool(x, z, hu, hv);
    pergola(near, ...at(hu + 7, 0), turn + Math.PI / 2, 7.5, 2.2, DECK, 3);
    body.add(boxRing(x, z, turn, hu + 3, hv + 3.4).map((p) => [p.x, DECK + 0.05, p.z]), [0, 1, 0], L.timber,
      [[0, 0], [hu * 12, 0], [hu * 12, 1], [0, 1]]);
    for (const [u, a] of [[-hu * 0.5, hu * 0.42], [hu * 0.5, hu * 0.42]]) {
      for (const v of [-hv - 4.6, hv + 4.6]) body.box(...at(u, v), turn, a, 0.8, DECK, DECK + 0.6, L.white, { top: L.plant });
    }
    // Hedges along the deck's edges
    const deck = points(plan.deck);
    for (const e of edgesOf(deck)) {
      const beds = Math.floor(e.length / 9);
      for (let j = 0; j < beds; j++) {
        const p = between(e.a, e.b, (j + 0.5) / beds);
        body.box(p.x - e.nx * 2.2, p.z - e.nz * 2.2, Math.atan2(e.dz, e.dx), 3.3, 0.7, DECK, DECK + 0.65, L.white, { top: L.plant });
      }
    }
  });

  MAP.boulevard.forEach((flat, i) => {
    const ring = points(flat), y0 = 4.6, count = 6, storey = 3.3;
    hall(out, ring, y0);
    floors(out, ring, { y0, count, storey, share: 0.22, panels: PALE, accent: 0xb39a72, seed: 41 + i, depth: 1.4 });
    colliders.push(outlineCollider(ring, 0, y0 + count * storey));
  });

  const cipriani = points(MAP.cipriani);
  pavilion(out, cipriani, 6.2, 1.7);
  colliders.push(outlineCollider(cipriani, 0, 6.6));
  MAP.pavilions.forEach((flat) => {
    const ring = points(flat), [e, f] = edgesOf(ring), long = Math.max(e.length, f.length), short = Math.min(e.length, f.length);
    const x = (ring[0].x + ring[2].x) / 2, z = (ring[0].z + ring[2].z) / 2, along = e.length > f.length ? e : f;
    if (short < 5 || (long > 20 && short > 9 && z < -7780)) { // open shades beside the playground and at the mall's door
      pergola(near, x, z, Math.atan2(along.dz, along.dx), long / 2, short / 2, 0.22, 3.2);
      return;
    }
    pavilion(out, ring, long > 20 ? 4.6 : 3.6, short > 9 ? 1.7 : 1.1);
    colliders.push(outlineCollider(ring, 0, long > 20 ? 5 : 4));
  });
  return out;
}

export { buildMall, buildBlocks, L as LOOKS };
