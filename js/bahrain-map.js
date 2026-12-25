import { GEO, perArea } from './bahrain-geodata.js';
import { AREAS, FAR_BOXES } from './areas-geodata.js';
import { COUNTRY } from './country-geodata.js';
import {
  AREA,
  ZONES,
  GROUND,
  BLOCKS,
  GROUNDS,
  ROADS,
  DISTRICTS,
  LANDMARKS,
  FAR_LANDMARKS,
  clampToGround,
  inZone,
  nearestZone,
  onZoneBorder,
  zoneAt,
  nearestRoads,
  getLocationLabel,
  isTypingInField
} from './city-config.js';
import { inSlices } from './slices.js';

// Minimap and full-screen map drawn from the same geography and building footprints as the 3D city: every kerb and
// house of the area that is loaded (AREA), land, main roads and simplified buildings in the rest of the country and in the
// other areas (ZONES), whose streets can be searched for all the same.
// World frame: 1 unit = 1 m, x = east, z = south; both maps have true north up.

const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MIN_ZOOM = 0.008; // full map, pixels per metre: the whole country, from Muharraq to the Hawar Islands
const MAX_ZOOM = 3.0; // single houses
const OPEN_ZOOM = 0.6; // the neighbourhood around the player
const STREET_ZOOM = 1.1;
const RADAR_SCALE = 0.32; // radar pixels per metre on the ground (zooms out with altitude)
const CURB_ZOOM = 0.09; // from here on the streets are the gaps between the blocks
const BUILDING_ZOOM = 0.18;
const COUNTRY_ZOOM = 0.016; // up to here the capital is a dot among the towns
const SMALL_RADAR = 140; // pixels: narrower, a phone's radar shows more ground and no names
const TAP_SLOP = 10; // pixels a finger may wander in a tap
const PICK_HEIGHT = 130; // pixels at the bottom that the panel of a tapped place takes, and a little more
const OVERSCAN = 0.25; // share of the screen drawn beyond its edges on touch screens, see renderFullMap()

// Map palette, shared by the radar & the atlas (in step with css/style.css): graphite ground with the streets a shade
// lighter than the blocks they run between, muted parks & water; a taxi-yellow GPS route, white landmarks & player,
// cyan search hits and amber highways
const MAP = {
  water: '#0b1a27',
  streets: '#363f4b', // the roadway left between the blocks
  deckEdge: '#12181f', // of the flyovers
  shore: '#4f5b6b',
  block: '#1c2128', // also the land outside the zones, whose blocks aren't mapped
  blockEdge: '#272e37',
  pier: '#283039',
  park: '#19301f',
  parkEdge: '#24432f',
  buildings: ['#2b333d', '#343d49', '#424d5c'],
  buildingEdge: '#171b21',
  landmarkFill: 'rgba(255, 255, 255, 0.06)',
  landmarkEdge: 'rgba(255, 255, 255, 0.38)',
  zoneEdge: 'rgba(255, 255, 255, 0.2)',
  route: '#ffc21a',
  search: '#5fd0ff',
  halo: 'rgba(8, 11, 15, 0.9)'
};

// What lies on the blocks behind the sidewalk: colour, and the zoom it appears at (plain paving stays block-coloured)
const GROUND_STYLES = {
  dirt: ['#262522', 0.3],
  sand: ['#302b21', 0.12],
  grass: ['#1a2c20', 0.12],
  cemetery: ['#1f261f', 0.12],
  pitch: ['#1e4029', 0.12],
  plaza: ['#232a32', 0.3],
  parking: ['#242a32', 0.3],
  service: ['#2b333d', 0.3]
};

// Roads by rank (0 motorway ... 7 living street): colour, least width in pixels, and the zooms their lines and their
// names appear at
const ROAD_STYLES = [
  { color: '#b27a35', px: 1.8, from: 0, names: 0 },
  { color: '#b27a35', px: 1.8, from: 0, names: 0 },
  { color: '#566171', px: 1.3, from: 0, names: 0.12 },
  { color: '#4a5463', px: 1.1, from: 0.016, names: 0.17 },
  { color: '#414b58', px: 0.9, from: 0.035, names: 0.28 },
  { color: '#363f4b', px: 0.8, from: 0.1, names: 0.5 },
  { color: '#363f4b', px: 0.7, from: 0.14, names: 0.62 },
  { color: '#363f4b', px: 0.7, from: 0.14, names: 0.62 }
];

// Towns & islands, at the middle of the places mapped in each (Overture Maps): [name, x, z, small]
const TOWNS = [
  ['Manama', 300, 350], ['Muharraq', 3700, -2570], ['Riffa', -1700, 11900], ['Isa Town', -2150, 7130],
  ['Hamad Town', -7400, 11900], ['Sitra', 4490, 8790], ['Hawar Islands', 17700, 64370],
  ['Seef', -3900, -300, 1], ['Jidhafs', -3980, 1710, 1], ['Budaiya', -12520, 2500, 1], ['Diraz', -10990, 1840, 1],
  ['Saar', -8720, 4020, 1], ['Tubli', -2310, 4780, 1], ['Salmabad', -4640, 5640, 1], ["A'ali", -5510, 8520, 1],
  ['Sanad', 710, 9370, 1], ['Nuwaidrat', 1390, 10790, 1], ['Hamala', -9240, 9800, 1], ['Karzakkan', -9360, 13320, 1],
  ['Malkiya', -8680, 15060, 1], ['Awali', -2630, 16150, 1], ['Zallaq', -8430, 20360, 1], ['Askar', 4140, 20050, 1],
  ['Jaww', 4140, 26150, 1], ['Durrat Al Bahrain', 2940, 43870, 1], ['Adliya', 1240, 2330, 1], ['Juffair', 2740, 2380, 1],
  ['Busaiteen', 3180, -4170, 1], ['Arad', 5920, -2460, 1], ['Hidd', 7850, -1000, 1], ['Galali', 7550, -4490, 1],
  ['Amwaj Islands', 8820, -6020, 1], ['Diyar Al Muharraq', 6150, -8860, 1], ['Marassi Al Bahrain', 7010, -7900, 1], ['Nabih Saleh', 870, 5720, 1],
  ['Um Al Nasan', -17530, 8350, 1]
].map(([name, x, z, small]) => ({ name, x, z, small: !!small }));
const SEAS = [
  ['ARABIAN GULF', 17500, 1500], ['GULF OF BAHRAIN', -16500, 24000], ['GULF OF BAHRAIN', 14500, 32000],
  ['TUBLI BAY', 1600, 7400, 1]
].map(([name, x, z, small]) => ({ name, x, z, small: !!small }));

// ---------------------------------------------------------------------------------------------------------------------
// World-space vector layers: built once into Path2D objects (world metres) and drawn through a canvas transform
// ---------------------------------------------------------------------------------------------------------------------

// Point accessors for rings / polylines given as [{x, z}, ...] or flat [x0, z0, x1, z1, ...]
function accessor(pts) {
  const flat = typeof pts[0] === 'number';
  return {
    n: flat ? pts.length >> 1 : pts.length,
    X: flat ? (i) => pts[2 * i] : (i) => pts[i].x,
    Z: flat ? (i) => pts[2 * i + 1] : (i) => pts[i].z
  };
}

const emptyBounds = () => ({ minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
function uniteBounds(b, o) {
  b.minX = Math.min(b.minX, o.minX);
  b.maxX = Math.max(b.maxX, o.maxX);
  b.minZ = Math.min(b.minZ, o.minZ);
  b.maxZ = Math.max(b.maxZ, o.maxZ);
  return b;
}
function boundsOf(pts) {
  const { n, X, Z } = accessor(pts);
  const b = emptyBounds();
  for (let i = 0; i < n; i++) {
    const x = X(i);
    const z = Z(i);
    if (x < b.minX) b.minX = x;
    if (x > b.maxX) b.maxX = x;
    if (z < b.minZ) b.minZ = z;
    if (z > b.maxZ) b.maxZ = z;
  }
  return b;
}

// Match Path2D.rect winding so overlapping outlines unite; reverse courtyard holes.
function addRing(path, pts, hole = false) {
  if (!pts || pts.length < 3) return;
  const { n, X, Z } = accessor(pts);
  if (n < 3) return;
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) a += X(j) * Z(i) - X(i) * Z(j);
  if ((a >= 0) !== hole) {
    path.moveTo(X(0), Z(0));
    for (let i = 1; i < n; i++) path.lineTo(X(i), Z(i));
  } else {
    path.moveTo(X(n - 1), Z(n - 1));
    for (let i = n - 2; i >= 0; i--) path.lineTo(X(i), Z(i));
  }
  path.closePath();
}

function addLine(path, pts) {
  if (!pts || pts.length < 2) return;
  const { n, X, Z } = accessor(pts);
  path.moveTo(X(0), Z(0));
  for (let i = 1; i < n; i++) path.lineTo(X(i), Z(i));
}

// A ring's outline without its stretches along a zone's border, where the land goes on in the other data set
function addShore(path, ring) {
  const { n, X, Z } = accessor(ring);
  let pen = false;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = X(i), az = Z(i), bx = X(j), bz = Z(j);
    if (onZoneBorder({ x: ax, z: az }, { x: bx, z: bz }, 0, 2)) {
      pen = false;
      continue;
    }
    if (!pen) path.moveTo(ax, az);
    path.lineTo(bx, bz);
    pen = true;
  }
}

/**
 * A vector layer split into square tiles of Path2D, so a view only rasterizes the tiles it overlaps. Every item goes
 * to the tile holding its centre; a tile's bounds grow to cover its items.
 */
class TiledLayer {
  constructor(size = 500) {
    this.size = size;
    this.tiles = new Map();
  }

  pathFor(b) {
    const ix = Math.floor((b.minX + b.maxX) * 0.5 / this.size);
    const iz = Math.floor((b.minZ + b.maxZ) * 0.5 / this.size);
    const key = `${ix},${iz}`;
    let t = this.tiles.get(key);
    if (!t) {
      t = { path: new Path2D(), minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
      this.tiles.set(key, t);
    } else {
      uniteBounds(t, b);
    }
    return t.path;
  }

  ring(pts, holes = []) {
    if (!pts || pts.length < 3) return;
    const path = this.pathFor(boundsOf(pts));
    addRing(path, pts);
    for (const hole of holes) addRing(path, hole, true);
  }

  line(pts) {
    if (pts && pts.length > 1) addLine(this.pathFor(boundsOf(pts)), pts);
  }

  /** Calls fn(path) for every tile overlapping the view */
  each(v, fn) {
    for (const t of this.tiles.values()) {
      if (t.maxX < v.minX || t.minX > v.maxX || t.maxZ < v.minZ || t.minZ > v.maxZ) continue;
      fn(t.path);
    }
  }
}

// Files a road under its rank and width, those of the flyovers apart
function addRoad(roads, rank, width, pts, raised = false) {
  const key = `${rank} ${width} ${raised}`;
  if (!roads.has(key)) roads.set(key, { rank, width, raised, layer: new TiledLayer(4000) });
  roads.get(key).layer.line(pts);
}

// What is there whatever area is loaded: the country, and of every area what is known from the start
let COUNTRY_LAYERS = null;
function countryLayers() {
  if (COUNTRY_LAYERS) return COUNTRY_LAYERS;
  const bounds = emptyBounds(), roads = new Map();
  const outlined = (land) => {
    const path = new Path2D(), shore = new Path2D();
    for (const rings of land) {
      uniteBounds(bounds, boundsOf(rings[0]));
      rings.forEach((ring, i) => {
        addRing(path, ring, i > 0);
        addShore(shore, ring);
      });
    }
    return { path, shore };
  };
  const country = outlined(COUNTRY.land);
  for (const [rank, width, pts] of COUNTRY.roads) addRoad(roads, rank, width, pts);
  const zones = ZONES.map((zone) => {
    const far = AREAS.far[zone.id];
    for (const [rank, width, pts] of far.roads) addRoad(roads, rank, width, pts);
    return { zone, ...outlined([...far.land, ...far.decks]), cells: zoneCells(zone) };
  });
  return (COUNTRY_LAYERS = { country, zones, bounds, roads: [...roads.values()] });
}

// What the map has made of the area that is loaded: { layers, footprints, graph }, each at its first use
let OWN = {};
perArea(() => ({}), (made) => { OWN = made; });

/** Makes the map's drawing of the present area in slices (js/slices.js), so that it is there when somebody looks */
function* layMap(allBlocks) {
  countryLayers();
  yield;
  yield* layLayers();
  footprintLayers(allBlocks);
  yield;
  roadGraph();
}

const mapLayers = () => {
  if (!OWN.layers) for (const steps = layLayers(); !steps.next().done;);
  return OWN.layers;
};
function* layLayers() {
  if (OWN.layers) return;
  const own = OWN, L = {}, all = countryLayers();

  // The ground: land, road bridges & piers as one
  L.ground = new Path2D();
  L.shore = new Path2D();
  for (const { outer, holes } of GROUND) {
    [outer, ...holes].forEach((ring, i) => {
      addRing(L.ground, ring, i > 0);
      addShore(L.shore, ring);
    });
  }

  // The kerb islands with what lies on them
  L.blocks = new TiledLayer();
  L.parks = new TiledLayer();
  L.piers = new Path2D();
  yield* inSlices(BLOCKS, 200, (b) => {
    if (b.kind === 'pier') addRing(L.piers, b.poly);
    else (b.park ? L.parks : L.blocks).ring(b.poly);
  });
  L.grounds = Object.entries(GROUND_STYLES).map(([kind, [color, from]]) => ({ kind, color, from, layer: new TiledLayer() }));
  yield* inSlices(GROUNDS, 1000, (g) => L.grounds.find((l) => l.kind === g.kind)?.layer.ring(g.poly));

  // Roads by rank and width, minor ones first so that the main roads run over them, and the flyovers over all others
  const roads = new Map();
  for (const r of ROADS) addRoad(roads, r.rank, r.w, r.pts, r.raised);
  L.roads = [...roads.values(), ...all.roads].sort((a, b) => a.raised - b.raised || b.rank - a.rank);

  L.landmarks = new Path2D();
  for (const l of LANDMARKS) if (l.area === AREA?.id) addRing(L.landmarks, l.ring);

  own.layers = L;
}

// Buildings by height: villas and shophouses, mid-rises, towers
const toneOf = (h) => (h > 60 ? 2 : h > 18 ? 1 : 0);

// Building footprints as generated by buildings.js
let footprintVersion = 0;
function footprintLayers(all) {
  if (!all || !all.length) return null;
  const { footprints } = OWN;
  if (footprints && footprints.src === all && footprints.n === all.length) return footprints;
  const tones = [new TiledLayer(), new TiledLayer(), new TiledLayer()];
  for (const blk of all) for (const f of blk.footprints || []) tones[toneOf(f.h)].ring(f.pts, f.holes);
  return (OWN.footprints = { src: all, n: all.length, tones, version: ++footprintVersion });
}

// The boxes of a zone's buildings in cells like the country's: [{ x, z, ids, boxes }]
function zoneCells(zone) {
  const cells = new Map(), size = COUNTRY.cell;
  let first = 0;
  for (const other of ZONES) {
    if (other === zone) break;
    first += AREAS.far[other.id].count;
  }
  for (let i = first; i < first + AREAS.far[zone.id].count; i++) {
    const x = Math.floor(FAR_BOXES.x[i] / size) * size, z = Math.floor(FAR_BOXES.z[i] / size) * size, key = `${x},${z}`;
    if (!cells.has(key)) cells.set(key, { x, z, ids: [], boxes: FAR_BOXES });
    cells.get(key).ids.push(i);
  }
  return [...cells.values()];
}

// Buildings as the turned boxes country.js draws: one path per tone and cell, made when first seen
const COUNTRY_TILES = new Map();
function countryTile(cell) {
  let paths = COUNTRY_TILES.get(cell);
  if (paths) return paths;
  paths = [new Path2D(), new Path2D(), new Path2D()];
  const { boxes = COUNTRY, ids = Array.from({ length: cell.count }, (_, i) => cell.start + i) } = cell;
  for (const i of ids) {
    const c = Math.cos(boxes.turn[i]), s = Math.sin(boxes.turn[i]);
    const ux = c * boxes.w[i] / 2, uz = s * boxes.w[i] / 2, vx = -s * boxes.d[i] / 2, vz = c * boxes.d[i] / 2;
    const x = boxes.x[i], z = boxes.z[i];
    const path = paths[toneOf(boxes.h[i])];
    path.moveTo(x - ux - vx, z - uz - vz);
    path.lineTo(x + ux - vx, z + uz - vz);
    path.lineTo(x + ux + vx, z + uz + vz);
    path.lineTo(x - ux + vx, z - uz + vz);
    path.closePath();
  }
  COUNTRY_TILES.set(cell, paths);
  return paths;
}

const SPELLINGS = {
  rd: 'road', ave: 'avenue', av: 'avenue', hwy: 'highway', st: 'street',
  sheikh: 'shaikh', shaik: 'shaikh', sheik: 'shaikh', shaykh: 'shaikh', shk: 'shaikh'
};
/** Lower case without accents, vowel marks & punctuation, with one spelling for what people write in several ways */
function searchKey(text) {
  return String(text || '').toLowerCase().normalize('NFKD').replace(/[\p{M}ـ']/gu, '')
    .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (Object.hasOwn(SPELLINGS, w) ? SPELLINGS[w] : w)).join(' ');
}

// ---------------------------------------------------------------------------------------------------------------------
// Street names
// ---------------------------------------------------------------------------------------------------------------------

/** Joins the pieces of one street end to end, always going on along the straightest one: [{ pts, rank }] */
function chainRoads(pieces) {
  const key = (p) => `${Math.round(p.x)},${Math.round(p.z)}`;
  const ends = new Map();
  for (const r of pieces) for (const p of [r.pts[0], r.pts[r.pts.length - 1]]) {
    if (!ends.has(key(p))) ends.set(key(p), []);
    ends.get(key(p)).push(r);
  }
  const used = new Set();
  const grow = (pts, metres) => { // onwards from the last point
    for (;;) {
      const b = pts[pts.length - 1], a = pts[pts.length - 2];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      let best = null, straight = 0.6;
      for (const r of ends.get(key(b)) || []) {
        if (used.has(r)) continue;
        const on = key(r.pts[0]) === key(b) ? r.pts : [...r.pts].reverse();
        const dx = on[1].x - on[0].x, dz = on[1].z - on[0].z;
        const cos = ((b.x - a.x) * dx + (b.z - a.z) * dz) / (l * (Math.hypot(dx, dz) || 1));
        if (cos > straight) { straight = cos; best = { r, on }; }
      }
      if (!best) return;
      used.add(best.r);
      metres[best.r.rank] += roadLength(best.on);
      pts.push(...best.on.slice(1));
    }
  };
  const chains = [];
  for (const r of pieces) {
    if (used.has(r)) continue;
    used.add(r);
    const pts = [...r.pts], metres = new Array(8).fill(0);
    metres[r.rank] = roadLength(pts);
    grow(pts, metres);
    pts.reverse();
    grow(pts, metres);
    chains.push({ pts, rank: metres.indexOf(Math.max(...metres)) });
  }
  return chains;
}
function roadLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return l;
}

/** A street's course by distance along it, for laying its name */
class LabelLine {
  constructor({ pts, rank }, street) {
    this.pts = pts;
    this.rank = rank;
    this.street = street;
    this.cum = [0];
    for (let i = 1; i < pts.length; i++) {
      this.cum.push(this.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    }
    this.len = this.cum[pts.length - 1];
    // Anchors every ~120 m, fixed in the world so that names never slide while the map pans
    const n = Math.max(1, Math.round(this.len / 120));
    this.anchors = Array.from({ length: n }, (_, i) => ({ ...this.at((i + 0.5) / n * this.len), at: (i + 0.5) / n * this.len }));
    Object.assign(this, boundsOf(pts));
  }

  at(d) {
    let lo = 0, hi = this.cum.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    const a = this.pts[lo], b = this.pts[hi], t = (d - this.cum[lo]) / (this.cum[hi] - this.cum[lo] || 1);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }

  /**
   * Room for a name `need` metres long around an anchor: its middle and angle (never upside down: vertical names read
   * upwards), or null where the street ends or bends away from it by more than `slack` metres
   */
  fit(anchor, need, slack) {
    const from = Math.max(0, Math.min(this.len - need, anchor.at - need / 2));
    if (need > this.len || Math.abs(from + need / 2 - anchor.at) > 60) return null;
    const a = this.at(from), b = this.at(from + need);
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < need * 0.96) return null;
    let min = 0, max = 0;
    for (const t of [0.2, 0.35, 0.5, 0.65, 0.8]) {
      const p = this.at(from + need * t);
      const off = ((p.z - a.z) * (b.x - a.x) - (p.x - a.x) * (b.z - a.z)) / l;
      min = Math.min(min, off);
      max = Math.max(max, off);
    }
    if (max - min > slack * 2) return null;
    let ang = Math.atan2(b.z - a.z, b.x - a.x);
    const off = (min + max) / 2;
    const x = (a.x + b.x) / 2 - Math.sin(ang) * off, z = (a.z + b.z) / 2 + Math.cos(ang) * off;
    if (ang >= Math.PI * 0.5 - 0.01) ang -= Math.PI;
    else if (ang < -Math.PI * 0.5 - 0.01) ang += Math.PI;
    return { x, z, ang };
  }
}

// The streets of the present area by name: { name, arabic, keys, second, roads, lines }
let STREETS = new Map();
let LABEL_LINES = [];
// An Arabic name says no more than the English one where that's only a number, and some streets have no other
const secondName = (name, arabic) => (arabic && arabic !== name && !/\d/.test(name) ? arabic : '');
perArea(function* () {
  const streets = new Map(), lines = [];
  for (const r of ROADS) {
    if (!r.name) continue;
    if (!streets.has(r.name)) streets.set(r.name, { name: r.name, arabic: r.arabic, keys: [searchKey(r.name), searchKey(r.arabic)], second: secondName(r.name, r.arabic), roads: [] });
    streets.get(r.name).roads.push(r);
  }
  yield;
  yield* inSlices(streets.values(), 100, (s) => {
    s.lines = chainRoads(s.roads).map((c) => new LabelLine(c, s));
    lines.push(...s.lines);
  });
  return { streets, lines };
}, (made) => { ({ streets: STREETS, lines: LABEL_LINES } = made); });

// Those of the other areas, of which only a point on each is known: { name, keys, second, area, x, z, roads: [] }
const FAR_STREETS = Object.entries(AREAS.streets).flatMap(([area, streets]) => streets.map(([name, arabic, x, z]) =>
  ({ name, keys: [searchKey(name), searchKey(arabic)], second: secondName(name, arabic), area, x, z, roads: [] })));
const searchable = () => [...STREETS.values(), ...FAR_STREETS.filter((s) => s.area !== AREA?.id)];

// ---------------------------------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------------------------------
// How well a key answers a query: 0 exactly, then as its first words, whole words, beginnings of words, anywhere
function matchTier(key, q) {
  if (key === q) return 0;
  const at = ` ${key} `.indexOf(` ${q} `);
  if (at >= 0) return at === 0 ? 1 : 2;
  if (` ${key}`.includes(` ${q}`)) return 3;
  return key.includes(q) ? 4 : Infinity;
}
/** The best matches among items with `keys`: { tier, items } */
function bestMatches(items, q) {
  let tier = Infinity, best = [];
  for (const item of items) {
    const t = Math.min(...item.keys.map((k) => matchTier(k, q)));
    if (t < tier) { tier = t; best = []; }
    if (t === tier && t < Infinity) best.push(item);
  }
  return { tier, items: best };
}
const PLACES = [
  ...LANDMARKS.map((l) => ({ ...l, zoom: STREET_ZOOM })),
  ...DISTRICTS.map((d) => ({ ...d, zoom: 0.7 })),
  ...FAR_LANDMARKS.map((l) => ({ ...l, zoom: 0.5 })),
  ...TOWNS.map((t) => ({ ...t, zoom: t.small ? 0.25 : 0.12 }))
].map((p) => ({ name: p.name, keys: [searchKey(p.name), searchKey(p.short)], x: p.x, z: p.z, zoom: p.zoom }));

/** Where any two of two streets' pieces meet or come closest: { x, z, dist } */
function crossingOf(a, b) {
  let best = null;
  const near = (p, q) => {
    const dist = Math.hypot(p.x - q.x, p.z - q.z);
    if (!best || dist < best.dist) best = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2, dist };
  };
  const project = (p, c, d) => {
    const dx = d.x - c.x, dz = d.z - c.z;
    const t = Math.max(0, Math.min(1, ((p.x - c.x) * dx + (p.z - c.z) * dz) / (dx * dx + dz * dz || 1)));
    near(p, { x: c.x + dx * t, z: c.z + dz * t });
  };
  for (const r of a.roads) for (const o of b.roads) {
    for (let i = 1; i < r.pts.length; i++) for (let j = 1; j < o.pts.length; j++) {
      const p = r.pts[i - 1], q = r.pts[i], c = o.pts[j - 1], d = o.pts[j];
      const den = (q.x - p.x) * (d.z - c.z) - (q.z - p.z) * (d.x - c.x);
      const t = ((c.x - p.x) * (d.z - c.z) - (c.z - p.z) * (d.x - c.x)) / den;
      const u = ((c.x - p.x) * (q.z - p.z) - (c.z - p.z) * (q.x - p.x)) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, dist: 0 };
      project(p, c, d);
      project(q, c, d);
      project(c, p, q);
      project(d, p, q);
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// GPS route: the shortest way along the road graph to the waypoint, from anywhere
// ---------------------------------------------------------------------------------------------------------------------
function roadGraph() {
  if (OWN.graph) return OWN.graph;
  const { nodes, links } = GEO.roadGraph;
  const xs = nodes.filter((_, i) => i % 2 === 0), zs = nodes.filter((_, i) => i % 2 === 1);
  const ys = xs.map(() => 0); // m above the ground: a flyover and the road below it have nothing to do with each other
  const into = xs.map(() => []); // vertex -> flat [vertex one can come from, cost]
  for (const [a, b, , , lanes, dir, inner, heights] of links) {
    let prev = a;
    if (heights) { ys[a] = heights[0] / 100; ys[b] = heights[heights.length - 1] / 100; }
    for (let i = 0; i <= inner.length; i += 2) {
      let v = b;
      if (i < inner.length) {
        v = xs.length;
        xs.push(inner[i]);
        zs.push(inner[i + 1]);
        // (roughly: its points are about evenly spaced, or it is short)
        ys.push(heights ? heights[Math.round(((i / 2 + 1) / (inner.length / 2 + 1)) * (heights.length - 1))] / 100 : 0);
        into.push([]);
      }
      const cost = Math.hypot(xs[v] - xs[prev], zs[v] - zs[prev]) * (lanes ? 1 : 1.6); // lanes too narrow to pass: last
      if (dir >= 0) into[v].push(prev, cost);
      if (dir <= 0) into[prev].push(v, cost);
      prev = v;
    }
  }
  return (OWN.graph = { xs, ys, zs, into });
}

/** Shortest ways from every vertex of the graph to the one nearest (x, z): { cost, next } per vertex */
function waysTo(x, z) {
  const { xs, ys, zs, into } = roadGraph();
  let goal = 0, gd = Infinity;
  for (let i = 0; i < xs.length; i++) {
    const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2 + (ys[i] * 5) ** 2; // (rather the road below)
    if (d < gd) { gd = d; goal = i; }
  }
  const cost = new Float64Array(xs.length).fill(Infinity), next = new Int32Array(xs.length).fill(-1);
  const heap = [[0, goal]]; // Dijkstra on a binary heap of [cost, vertex]
  cost[goal] = 0;
  const swap = (i, j) => { const t = heap[i]; heap[i] = heap[j]; heap[j] = t; };
  while (heap.length) {
    const [c, v] = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        let k = 2 * i + 1;
        if (k >= heap.length) break;
        if (k + 1 < heap.length && heap[k + 1][0] < heap[k][0]) k++;
        if (heap[i][0] <= heap[k][0]) break;
        swap(i, k);
        i = k;
      }
    }
    if (c > cost[v]) continue;
    for (let e = 0; e < into[v].length; e += 2) {
      const u = into[v][e], q = c + into[v][e + 1];
      if (q >= cost[u]) continue;
      cost[u] = q;
      next[u] = v;
      heap.push([q, u]);
      for (let i = heap.length - 1; i > 0;) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        swap(i, p);
        i = p;
      }
    }
  }
  return { cost, next };
}

/** What to call (x, z): its street, corner or landmark, or the nearest town outside the mapped streets */
function placeName(x, z) {
  const label = getLocationLabel(x, z);
  if (inZone(x, z) || label !== 'Bahrain') return label;
  let best = label, bd = 2500;
  for (const t of TOWNS) {
    const d = Math.hypot(t.x - x, t.z - z);
    if (d < bd) { bd = d; best = t.name; }
  }
  return best;
}

/** A map viewport: centre (cx, cz) in world metres, s pixels per metre, w x h CSS pixels on a canvas of pixel ratio dpr */
class MapView {
  constructor(cx, cz, s, w, h, dpr = 1) {
    this.cx = cx;
    this.cz = cz;
    this.s = s;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.minX = cx - w / (2 * s);
    this.maxX = cx + w / (2 * s);
    this.minZ = cz - h / (2 * s);
    this.maxZ = cz + h / (2 * s);
  }

  /** Canvas transform for world metres */
  world(ctx) {
    const { s, dpr } = this;
    ctx.setTransform(s * dpr, 0, 0, s * dpr, dpr * (this.w * 0.5 - this.cx * s), dpr * (this.h * 0.5 - this.cz * s));
  }

  /** Canvas transform for CSS pixels from the canvas centre (what toX / toY return) */
  screen(ctx) {
    ctx.setTransform(this.dpr, 0, 0, this.dpr, this.dpr * this.w * 0.5, this.dpr * this.h * 0.5);
  }

  toX(x) {
    return (x - this.cx) * this.s;
  }

  toY(z) {
    return (z - this.cz) * this.s;
  }
}

// Player heading arrow at the (already rotated) origin: white, on a dark halo
function drawPlayerArrow(ctx, tipY, halfWidth, tailY) {
  ctx.beginPath();
  ctx.moveTo(0, tipY);
  ctx.lineTo(halfWidth, tailY);
  ctx.lineTo(0, tailY * 0.45);
  ctx.lineTo(-halfWidth, tailY);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = MAP.halo;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}

// GPS route along world points in view v: taxi yellow on a dark casing
function drawRoute(ctx, v, points, width) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(v.toX(p.x), v.toY(p.z)) : ctx.moveTo(v.toX(p.x), v.toY(p.z))));
  ctx.strokeStyle = MAP.halo;
  ctx.lineWidth = width + 3;
  ctx.stroke();
  ctx.strokeStyle = MAP.route;
  ctx.lineWidth = width;
  ctx.stroke();
}

// Waypoint: a taxi-yellow target
function drawWaypoint(ctx, x, y, r) {
  ctx.fillStyle = MAP.halo;
  ctx.beginPath();
  ctx.arc(x, y, r + 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = MAP.route;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = MAP.halo;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.38, 0, Math.PI * 2);
  ctx.fill();
}

const overlaps = (boxes, b) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);

class BahrainMapSystem {
  constructor({ controllerManager, cameraSystem, allBlocks = [], onTeleport, onToggle, onFly }) {
    this.controllerManager = controllerManager;
    this.cameraSystem = cameraSystem;
    this.allBlocks = allBlocks;
    this.onTeleport = onTeleport;
    this.onToggle = onToggle;
    this.onFly = onFly; // takes the helicopter, for a place without streets

    this.miniCanvas = document.getElementById('minimap-canvas');
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;
    this.miniScale = RADAR_SCALE;
    this.miniCache = null; // { canvas, cx, cz, s, version }: the radar's ground layers, twice the radar's size
    this.showCounts();

    this.modal = document.getElementById('fullmap-modal');
    this.fullCanvas = document.getElementById('fullmap-canvas');
    this.fullCanvasWrap = document.getElementById('fullmap-canvas-wrap');
    this.fullCtx = this.fullCanvas ? this.fullCanvas.getContext('2d') : null;
    this.fullDpr = 1;
    this.fullStatic = null; // the full map's ground layers & labels for the current view
    this.fullStaticKey = '';
    this.elHoverInfo = document.getElementById('fullmap-hover-info');
    this.elPlayerInfo = document.getElementById('fullmap-player-info');
    this.elSearchInput = document.getElementById('fullmap-search');

    this.isFullMapOpen = false;
    // Full map viewport state (world metres; zoom in CSS pixels per metre)
    this.viewCenterX = 0;
    this.viewCenterZ = 0;
    this.viewZoom = OPEN_ZOOM;
    this.isPanning = false;
    this.panPointerId = null;
    this.panStart = { x: 0, y: 0, cx: 0, cz: 0 };
    this.dragMoved = false;

    // Fingers: they pan with some inertia, pinch and double tap, and a tap picks a place that a button then goes to
    this.touch = false; // the map was opened with, or last touched by, a finger
    this.pinch = null; // two fingers: { ids, points, dist, x, z } with the world point (x, z) between them
    this.motion = null; // what moves the map by itself: { glide: velocity in pixels per ms } or { zoom: ... }
    this.lastTap = null;
    this.picked = null; // { x, z, name, fly, waypoint: the one before it }
    this.hiddenBelow = 0; // pixels of the map under the on-screen keyboard
    this.drawQueued = false;
    this.elPick = document.getElementById('map-pick');
    this.elPickName = document.getElementById('map-pick-name');
    this.elPickSub = document.getElementById('map-pick-sub');
    this.elPickGo = document.getElementById('map-pick-go');

    this.searchText = '';
    this.idleHint = ''; // the status line's text before a search
    this.searchHits = new Set(); // streets lit up by the search
    this.searchPath = null;
    this.searchPoint = null;
    this.textWidths = new Map();
    // The first drive: from the gate to the twin towers
    const towers = LANDMARKS.find((l) => l.id === 'bwtc') || { x: 0, z: 0, name: '' };
    this.waypoint = { x: towers.x, z: towers.z, name: towers.name };
    this.routing = null; // see routeFrom()

    // Street names measured before the web font arrived would be spaced for the fallback font: measure & draw again
    if (document.fonts) {
      document.fonts.ready.then(() => {
        this.textWidths.clear();
        this.miniCache = null;
        this.fullStaticKey = '';
      });
    }

    this.initEvents();
  }

  showCounts() {
    const elCounts = document.getElementById('fullmap-counts');
    if (elCounts) elCounts.textContent = `${STREETS.size} streets · ${BLOCKS.length.toLocaleString('en-US')} blocks`;
  }

  /** Another area is loaded: `allBlocks` are the footprints of its buildings */
  areaChanged(allBlocks) {
    this.allBlocks = allBlocks;
    this.routing = null;
    this.miniCache = this.miniDrawn = null;
    this.fullStaticKey = '';
    this.searchHits = new Set();
    this.searchPath = null;
    this.showCounts();
    if (this.isFullMapOpen) this.renderFullMap();
  }

  initEvents() {
    const on = (id, handler) => document.getElementById(id)?.addEventListener('click', handler);
    on('minimap-card', () => this.toggleFullMap(true));
    on('close-fullmap-btn', () => this.toggleFullMap(false));
    on('map-pick-go', () => this.goToPick());
    on('map-pick-close', () => this.dropPick());
    on('map-zoom-in', () => this.setView(this.viewCenterX, this.viewCenterZ, this.viewZoom * 1.45));
    on('map-zoom-out', () => this.setView(this.viewCenterX, this.viewCenterZ, this.viewZoom / 1.45));
    on('map-center-player', () => {
      const { x, z } = this.controllerManager.getActiveEntity().position;
      this.setView(x, z, STREET_ZOOM);
    });
    // One full-detail zone after the other, first the one the player is in or nearest to, and then all of the country
    on('map-view-all', () => {
      const views = [...ZONES.map((zone) => [zone, 1.08]), [countryLayers().bounds, 1.06]];
      const shown = views.findIndex((view) => {
        const { x, z, zoom } = this.framing(...view);
        return x === this.viewCenterX && z === this.viewCenterZ && zoom === this.viewZoom;
      });
      const { position } = this.controllerManager.getActiveEntity();
      this.showBounds(...views[shown < 0 ? ZONES.indexOf(nearestZone(position.x, position.z)) : (shown + 1) % views.length]);
    });

    if (this.elSearchInput) {
      let typing = 0;
      this.elSearchInput.addEventListener('input', () => {
        clearTimeout(typing);
        // A phone draws the map in a noticeable time: once per word rather than per letter
        if (this.touch) typing = setTimeout(() => this.isFullMapOpen && this.search(this.elSearchInput.value), 220);
        else this.search(this.elSearchInput.value);
      });
      // The keyboard's search key puts the keyboard away, which leaves the place found and its button
      this.elSearchInput.addEventListener('keydown', (e) => {
        if (this.touch && e.key === 'Enter') this.elSearchInput.blur();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.isFullMapOpen) {
        this.toggleFullMap(false);
      } else if (e.code === 'KeyM' && !isTypingInField(e)) {
        this.toggleFullMap(!this.isFullMapOpen);
      }
    });

    if (this.fullCanvas) {
      this.fullCanvas.style.touchAction = 'none';
      this.fullCanvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !this.isFullMapOpen) return;
        if (this.panPointerId !== null) return this.startPinch(e);
        this.touch = e.pointerType === 'touch' || e.pointerType === 'pen';
        this.halted = !!this.motion?.glide; // a finger that stops a gliding map doesn't pick a place
        this.motion = null;
        if (this.touch) this.elSearchInput?.blur?.(); // puts the keyboard away
        this.panPointerId = e.pointerId;
        this.panType = e.pointerType;
        this.fullCanvas.setPointerCapture(e.pointerId);
        this.isPanning = true;
        this.startPan(e.clientX, e.clientY);
        if (this.fullCanvasWrap) this.fullCanvasWrap.classList.add('is-panning');
      });

      this.fullCanvas.addEventListener('pointermove', (e) => {
        if (!this.isFullMapOpen || !this.fullCanvas) return;
        if (this.pinch?.points.has(e.pointerId)) {
          e.preventDefault();
          return this.movePinch(e);
        }
        if (this.isPanning ? e.pointerId !== this.panPointerId : e.pointerType !== 'mouse') return;
        const rect = this.fullCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        if (this.isPanning) {
          e.preventDefault();
          const dx = e.clientX - this.panStart.x;
          const dy = e.clientY - this.panStart.y;
          if (Math.hypot(dx, dy) > (this.touch ? TAP_SLOP : 5)) this.dragMoved = true;
          if (this.touch) {
            this.trackFinger(e);
            if (this.dragMoved) this.moveView(this.panStart.cx - dx / this.viewZoom, this.panStart.cz - dy / this.viewZoom);
          } else {
            this.setView(this.panStart.cx - dx / this.viewZoom, this.panStart.cz - dy / this.viewZoom);
          }
          return;
        }

        if (this.elHoverInfo && mx >= 0 && mx <= rect.width && my >= 0 && my <= rect.height) {
          this.elHoverInfo.textContent = this.describe(this.screenToWorld(mx, my, rect.width, rect.height));
        }
      });

      this.fullCanvas.addEventListener('pointerup', (e) => {
        if (this.endPinch(e.pointerId)) return;
        if (e.pointerId !== this.panPointerId) return;
        if (this.touch) return this.endTouch(e);
        const clicked = !this.dragMoved && Math.hypot(e.clientX - this.panStart.x, e.clientY - this.panStart.y) <= 5;
        this.cancelPan();
        if (clicked && this.isFullMapOpen && this.fullCanvas) {
          const rect = this.fullCanvas.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          if (mx >= 0 && mx <= rect.width && my >= 0 && my <= rect.height) {
            const { x, z } = this.landingPoint(this.screenToWorld(mx, my, rect.width, rect.height));
            this.waypoint = { x, z, name: placeName(x, z) };
            if (this.onTeleport) this.onTeleport(x, z);
            this.renderFullMap();
          }
        }
      });
      for (const type of ['pointercancel', 'lostpointercapture']) {
        this.fullCanvas.addEventListener(type, (e) => {
          if (!this.endPinch(e.pointerId) && e.pointerId === this.panPointerId) this.cancelPan();
        });
      }
      window.addEventListener('blur', () => this.cancelPan());
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.cancelPan();
      });

      // Wheel zoom about the cursor (the place under it stays put)
      this.fullCanvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = this.fullCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const before = this.screenToWorld(mx, my, rect.width, rect.height);
        const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.viewZoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
        this.setView(before.x - (mx - rect.width * 0.5) / zoom, before.z - (my - rect.height * 0.5) / zoom, zoom);
      }, { passive: false });
    }
  }

  /** Moves the full map: anywhere over Bahrain */
  setView(x, z, zoom = this.viewZoom) {
    this.motion = null;
    this.placeView(x, z, zoom);
    this.renderFullMap();
  }

  placeView(x, z, zoom = this.viewZoom) {
    const b = countryLayers().bounds;
    this.viewCenterX = Math.max(b.minX, Math.min(b.maxX, x));
    this.viewCenterZ = Math.max(b.minZ, Math.min(b.maxZ, z));
    this.viewZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  }

  /** setView() for a finger: several moves in one frame are drawn once */
  moveView(x, z, zoom) {
    this.placeView(x, z, zoom);
    if (this.drawQueued) return;
    this.drawQueued = true;
    requestAnimationFrame(() => {
      if (this.drawQueued) this.renderFullMap(); // unless update() has just done it
    });
  }

  /** The view { x, z, zoom } that shows all of the bounds `b`, `margin` times as large */
  framing(b, margin, maxZoom = MAX_ZOOM) {
    const { w, h } = this.fullSize();
    const visible = Math.max(80, h - this.hiddenBelow);
    const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, w / ((b.maxX - b.minX) * margin + 1), visible / ((b.maxZ - b.minZ) * margin + 1)));
    return { x: (b.minX + b.maxX) * 0.5, z: (b.minZ + b.maxZ) * 0.5 + this.hiddenBelow * 0.5 / zoom, zoom };
  }

  showBounds(b, margin, maxZoom = MAX_ZOOM) {
    const { x, z, zoom } = this.framing(b, margin, maxZoom);
    this.setView(x, z, zoom);
  }

  // =========================================================================
  // Fingers on the full map
  // =========================================================================

  startPan(x, y) {
    this.dragMoved = false;
    this.panStart = { x, y, cx: this.viewCenterX, cz: this.viewCenterZ };
    this.trail = [{ x, y, t: 0 }];
  }

  /** Where the finger was in the last moment, the newest last: its speed when it lets go */
  trackFinger(e) {
    const t = e.timeStamp || 0;
    this.trail = this.trail.filter((p) => p.t > t - 200);
    this.trail.push({ x: e.clientX, y: e.clientY, t });
  }

  /** The world point under a point of the page */
  pointAt(clientX, clientY) {
    const rect = this.fullCanvas.getBoundingClientRect();
    return this.screenToWorld(clientX - rect.left, clientY - rect.top, rect.width, rect.height);
  }

  /** The view that has the world point (x, z) under a point of the page at a zoom */
  viewWith(x, z, clientX, clientY, zoom) {
    const rect = this.fullCanvas.getBoundingClientRect();
    return [x - (clientX - rect.left - rect.width * 0.5) / zoom, z - (clientY - rect.top - rect.height * 0.5) / zoom, zoom];
  }

  startPinch(e) {
    if (this.pinch || !this.touch || this.panType !== e.pointerType) return;
    this.fullCanvas.setPointerCapture(e.pointerId);
    const first = this.trail.at(-1); // where the first finger is
    const points = new Map([[this.panPointerId, { x: first.x, y: first.y }], [e.pointerId, { x: e.clientX, y: e.clientY }]]);
    const [a, b] = [...points.values()];
    this.pinch = { points, dist: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), zoom: this.viewZoom, ...this.pointAt((a.x + b.x) / 2, (a.y + b.y) / 2) };
  }

  /** What was between the fingers stays between them */
  movePinch(e) {
    const { points, dist, zoom, x, z } = this.pinch;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...points.values()];
    const z1 = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) / dist));
    this.moveView(...this.viewWith(x, z, (a.x + b.x) / 2, (a.y + b.y) / 2, z1));
  }

  /** One finger of a pinch is lifted: the other one goes on panning. False if it wasn't one of them */
  endPinch(id) {
    if (!this.pinch?.points.has(id)) return false;
    const { points } = this.pinch;
    points.delete(id);
    this.pinch = null;
    const [[other, at]] = points;
    this.panPointerId = other;
    this.startPan(at.x, at.y);
    this.dragMoved = true; // lifting it is no tap
    if (this.fullCanvas.hasPointerCapture(id)) this.fullCanvas.releasePointerCapture(id);
    this.moveView(this.viewCenterX, this.viewCenterZ);
    return true;
  }

  /** The last finger is lifted: a tap, or a drag whose speed the map keeps for a moment */
  endTouch(e) {
    const from = this.trail[0], to = this.trail.at(-1), ms = Math.max(16, to.t - from.t);
    const vx = (to.x - from.x) / ms, vy = (to.y - from.y) / ms; // pixels per ms
    const rested = (e.timeStamp || 0) - to.t > 150;
    const tapped = !this.dragMoved && !this.halted && Math.hypot(e.clientX - this.panStart.x, e.clientY - this.panStart.y) <= TAP_SLOP;
    this.cancelPan();
    if (!this.isFullMapOpen) return;
    if (!tapped) {
      const calm = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (this.dragMoved && !rested && !calm && Math.hypot(vx, vy) > 0.25) this.motion = { glide: true, vx, vy, t: performance.now() };
      this.moveView(this.viewCenterX, this.viewCenterZ);
      return;
    }
    const rect = this.fullCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (mx < 0 || mx > rect.width || my < 0 || my > rect.height) return;
    const last = this.lastTap, now = e.timeStamp || 0;
    this.lastTap = { x: mx, y: my, t: now };
    if (last && now - last.t < 400 && Math.hypot(mx - last.x, my - last.y) < 40) {
      // Double tap: closer, about the finger; the first tap of it wasn't meant to pick a place
      this.lastTap = null;
      this.dropPick();
      const to = Math.min(MAX_ZOOM, this.viewZoom * 2.2);
      this.motion = { from: this.viewZoom, to, at: this.pointAt(e.clientX, e.clientY), x: e.clientX, y: e.clientY, t: performance.now() };
      this.moveView(this.viewCenterX, this.viewCenterZ);
      return;
    }
    this.tapMap(mx, my, rect);
  }

  /** Glides on after a drag, or zooms after a double tap */
  stepMotion(now) {
    const m = this.motion;
    if (!m) return;
    if (m.glide) {
      const dt = Math.min(50, now - m.t);
      m.t = now;
      this.placeView(this.viewCenterX - m.vx * dt / this.viewZoom, this.viewCenterZ - m.vy * dt / this.viewZoom);
      const drag = Math.exp(-dt / 260);
      m.vx *= drag;
      m.vy *= drag;
      if (Math.hypot(m.vx, m.vy) < 0.03) this.motion = null;
    } else {
      const f = Math.min(1, (now - m.t) / 240), ease = 1 - (1 - f) ** 3;
      const zoom = m.from * (m.to / m.from) ** ease;
      this.placeView(...this.viewWith(m.at.x, m.at.z, m.x, m.y, zoom));
      if (f === 1) this.motion = null;
    }
  }

  /** Picks the landmark under the finger, or else the place there */
  tapMap(mx, my, rect) {
    let best = null, reach = 26;
    for (const l of [...(this.viewZoom >= 0.06 ? LANDMARKS : []), ...FAR_LANDMARKS]) {
      const d = Math.hypot((l.x - this.viewCenterX) * this.viewZoom + rect.width * 0.5 - mx, (l.z - this.viewCenterZ) * this.viewZoom + rect.height * 0.5 - my);
      if (d < reach) { reach = d; best = l; }
    }
    const { x, z } = best || this.screenToWorld(mx, my, rect.width, rect.height);
    // Out from under the panel that is about to show
    const covered = my - (rect.height - PICK_HEIGHT);
    if (covered > 0) this.placeView(this.viewCenterX, this.viewCenterZ + covered / this.viewZoom);
    this.pick(x, z, best ? best.name : placeName(x, z));
  }

  /** Shows a place with a button that goes there. Until then it is where the GPS route leads */
  pick(x, z, name) {
    const fly = this.controllerManager.activeMode !== 'helicopter' && !inZone(x, z);
    this.picked = { x, z, name, fly, waypoint: this.picked ? this.picked.waypoint : this.waypoint };
    this.waypoint = { x, z, name };
    if (this.elPick) {
      const { x: px, z: pz } = this.controllerManager.getActiveEntity().position;
      const metres = Math.hypot(x - px, z - pz);
      const distance = metres < 950 ? `${Math.max(10, Math.round(metres / 10) * 10)} m away` : `${(metres / 1000).toFixed(metres < 9500 ? 1 : 0)} km away`;
      const arabic = nearestRoads(x, z, 25)[0]?.road;
      this.elPickName.textContent = name;
      this.elPickSub.textContent = fly ? `${distance} · only by helicopter`
        : arabic && arabic.arabic !== arabic.name ? `${distance} · \u2068${arabic.arabic}\u2069` : distance;
      this.elPickGo.textContent = fly ? 'Fly here' : 'Go here';
      this.elPick.hidden = false;
      this.modal?.classList.add('has-pick');
    }
    this.renderFullMap();
  }

  dropPick(restore = true) {
    if (!this.picked) return;
    if (restore) this.waypoint = this.picked.waypoint;
    this.picked = null;
    if (this.elPick) this.elPick.hidden = true;
    this.modal?.classList.remove('has-pick');
    this.renderFullMap();
  }

  goToPick() {
    const { picked } = this;
    if (!picked) return;
    if (picked.fly) this.onFly?.();
    const { x, z } = this.landingPoint(picked);
    this.waypoint = { x, z, name: picked.name };
    this.dropPick(false);
    this.onTeleport?.(x, z);
    this.toggleFullMap(false);
  }

  /** What a search found, on a touch screen: with its button, a street by the point of it nearest to the middle of the view */
  pickFound(name) {
    if (this.searchPoint) return this.pick(this.searchPoint.x, this.searchPoint.z, name);
    let best = null, bd = Infinity;
    for (const s of this.searchHits) for (const r of s.roads) {
      const { n, X, Z } = accessor(r.pts);
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(X(i) - this.viewCenterX, Z(i) - this.viewCenterZ);
        if (d < bd) { bd = d; best = { x: X(i), z: Z(i), name: s.name }; }
      }
    }
    if (best) this.pick(best.x, best.z, best.name);
  }

  /** The place under the mouse, for the status line */
  describe({ x, z }) {
    const street = nearestRoads(x, z, 25)[0]?.road;
    // (isolated, so that the right-to-left name doesn't reorder the text around it)
    const arabic = street && street.arabic !== street.name ? ` · \u2068${street.arabic}\u2069` : '';
    const flying = this.controllerManager.activeMode === 'helicopter';
    return `${placeName(x, z)}${arabic} · ${inZone(x, z) || flying ? 'Click to teleport here' : 'Only the helicopter goes there'}`;
  }

  /**
   * Where a click takes the active player: the helicopter anywhere over Bahrain, the others to the nearest ground inside
   * a full-detail zone, the only places with streets to walk and drive on. (Where the ground of an area is that isn't
   * loaded shows when it is: js/travel.js.)
   */
  landingPoint({ x, z }) {
    const flying = this.controllerManager.activeMode === 'helicopter';
    const zone = nearestZone(x, z), b = flying ? countryLayers().bounds : zone;
    x = Math.max(b.minX, Math.min(b.maxX, x));
    z = Math.max(b.minZ, Math.min(b.maxZ, z));
    return flying || zone !== AREA ? { x, z } : clampToGround(x, z, 3);
  }

  /**
   * Search for streets (in English or Arabic), corners of two of them ("Road 339 & Road 328"), landmarks, neighbourhoods
   * and towns: lights the streets up and frames them, or goes to the place
   */
  search(text) {
    let q = searchKey(text);
    if (q.length < 2) q = ''; // a single letter finds everything
    if (!this.searchText && this.elHoverInfo) this.idleHint = this.elHoverInfo.textContent;
    this.searchText = q;
    this.searchHits = new Set();
    this.searchPath = null;
    this.searchPoint = null;
    if (this.touch) this.dropPick();
    if (!q) {
      if (this.elHoverInfo) this.elHoverInfo.textContent = this.idleHint;
      return this.renderFullMap();
    }

    const corner = this.searchCorner(text);
    const places = bestMatches(PLACES, q), streets = bestMatches(searchable(), q);
    // Of equally good ones, those of the area one is in
    const own = streets.items.filter((s) => s.roads.length);
    if (own.length) streets.items = own;
    let found = '';
    if (corner) {
      this.searchHits = new Set(corner.streets);
      this.searchPoint = corner;
      found = corner.streets.map((s) => s.name).join(' & ');
    } else if (places.tier <= streets.tier && places.items.length) {
      this.searchPoint = places.items[0];
      found = places.items[0].name;
      if (streets.tier === places.tier) this.searchHits = new Set(own);
    } else if (streets.items.length && !own.length) {
      const [s] = streets.items;
      this.searchPoint = { x: s.x, z: s.z, zoom: STREET_ZOOM };
      found = s.second ? `${s.name} · \u2068${s.second}\u2069` : s.name;
    } else if (streets.items.length) {
      this.searchHits = new Set(streets.items);
      const [s] = streets.items;
      found = streets.items.length > 1 ? `${streets.items.length} streets` : s.second ? `${s.name} · \u2068${s.second}\u2069` : s.name;
    }
    if (this.elHoverInfo) this.elHoverInfo.textContent = found || `Nothing called “${text.trim()}”`;
    if (this.touch) this.elHoverInfo?.classList.toggle('is-shown', !found); // (what was found has a panel of its own)

    if (this.searchHits.size) {
      this.searchPath = new Path2D();
      const b = emptyBounds();
      for (const s of this.searchHits) for (const r of s.roads) {
        addLine(this.searchPath, r.pts);
        uniteBounds(b, boundsOf(r.pts));
      }
      if (!this.searchPoint) this.showBounds(b, 1.3, STREET_ZOOM);
    }
    if (this.searchPoint) {
      const { x, z, zoom = this.viewZoom } = this.searchPoint;
      this.setView(x, z + this.hiddenBelow * 0.5 / zoom, zoom);
    } else if (!this.searchHits.size) {
      return this.renderFullMap();
    }
    if (this.touch) this.pickFound(found);
  }

  /** The corner two street names stand for, joined by &, "and", "x", "/" or the Arabic "and": { x, z, zoom, streets } or null */
  searchCorner(text) {
    const parts = text.split(/\s*[&/+@]\s*|\s+(?:and|x|at|و)\s+/i).map(searchKey).filter(Boolean);
    if (parts.length !== 2) return null;
    const [a, b] = parts.map((q) => bestMatches(STREETS.values(), q).items.slice(0, 12));
    let best = null;
    for (const s of a) for (const o of b) {
      const c = s !== o && crossingOf(s, o);
      if (c && (!best || c.dist < best.dist)) best = { ...c, zoom: STREET_ZOOM, streets: [s, o] };
    }
    return best && best.dist < 40 ? best : null;
  }

  cancelPan() {
    const id = this.panPointerId;
    for (const other of this.pinch?.points.keys() || []) {
      if (other !== id && this.fullCanvas?.hasPointerCapture(other)) this.fullCanvas.releasePointerCapture(other);
    }
    this.pinch = null;
    this.panPointerId = null;
    this.isPanning = false;
    if (this.fullCanvasWrap) this.fullCanvasWrap.classList.remove('is-panning');
    if (id !== null && this.fullCanvas && this.fullCanvas.hasPointerCapture(id)) this.fullCanvas.releasePointerCapture(id);
  }

  toggleFullMap(open) {
    this.isFullMapOpen = Boolean(open);
    this.motion = null;
    this.lastTap = null;
    this.dropPick(false); // the route goes on leading to a place that was picked
    if (!this.isFullMapOpen) this.cancelPan();
    // (before the first touch on the map itself)
    this.touch = document.body?.classList.contains('touch-enabled') || false;
    if (this.elSearchInput) {
      this.searchPrompt ??= this.elSearchInput.placeholder;
      this.elSearchInput.placeholder = this.touch ? 'Street, corner or place' : this.searchPrompt;
      if (!this.isFullMapOpen && this.touch) this.elSearchInput.blur();
    }
    if (this.onToggle) this.onToggle(this.isFullMapOpen);
    if (!this.modal) return;
    this.modal.classList.toggle('hidden', !this.isFullMapOpen);
    if (this.isFullMapOpen) {
      // the HUD's popovers live in the top layer, above the map
      for (const pop of document.querySelectorAll('.popover[popover]')) {
        if (typeof pop.hidePopover === 'function' && pop.matches(':popover-open')) pop.hidePopover();
      }
      const { x, z } = this.controllerManager.getActiveEntity().position;
      this.resizeFullCanvas();
      this.setView(x, z, inZone(x, z) ? OPEN_ZOOM : 0.25); // there is less to see outside the zones
    }
  }

  resizeFullCanvas() {
    if (!this.fullCanvas) return;
    // Layout size (the opening animation's transforms don't change it), at most ~6 megapixels however large the screen
    const w = this.fullCanvas.clientWidth || window.innerWidth;
    const h = this.fullCanvas.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(6e6 / Math.max(1, w * h)));
    this.fullDpr = dpr;
    this.fullCanvas.width = Math.max(1, Math.floor(w * dpr));
    this.fullCanvas.height = Math.max(1, Math.floor(h * dpr));
    // Touch screens: a margin round the view, as far as 8 megapixels go, and room for the home bar under the scale bar
    const phone = document.body?.classList.contains('touch-enabled');
    this.overscan = phone ? Math.max(0, Math.min(OVERSCAN, (Math.sqrt(8e6 / (w * h * dpr * dpr)) - 1) / 2)) : 0;
    const style = phone && this.modal && globalThis.getComputedStyle?.(this.modal);
    this.scaleBarAt = style ? { longest: 72, left: 14 + (parseFloat(style.paddingLeft) || 0), bottom: 18 + (parseFloat(style.paddingBottom) || 0) } : undefined;
  }

  // Full map size in CSS pixels
  fullSize() {
    const dpr = this.fullDpr || 1;
    if (!this.fullCanvas) return { w: 1200, h: 800 };
    return { w: this.fullCanvas.width / dpr, h: this.fullCanvas.height / dpr };
  }

  screenToWorld(sx, sy, width, height) {
    return {
      x: this.viewCenterX + (sx - width * 0.5) / this.viewZoom,
      z: this.viewCenterZ + (sy - height * 0.5) / this.viewZoom
    };
  }

  /**
   * World points from an entity to the waypoint: along the streets, straight for the helicopter and wherever there are
   * no mapped streets, or none leading there from here (from one zone to another). The ways to the waypoint are worked
   * out once; driving along only picks the next vertex.
   */
  routeFrom({ position: p, type }) {
    const wp = this.waypoint, zone = zoneAt(p.x, p.z);
    if (type === 'helicopter' || !zone || zone !== AREA || zoneAt(wp.x, wp.z) !== zone || Math.hypot(wp.x - p.x, wp.z - p.z) < 30) return [p, wp];
    let r = this.routing;
    if (!r || r.x !== wp.x || r.z !== wp.z) r = this.routing = { x: wp.x, z: wp.z, ...waysTo(wp.x, wp.z), fromX: Infinity, fromZ: Infinity, points: [] };
    if (Math.hypot(p.x - r.fromX, p.z - r.fromZ) > 2) {
      r.fromX = p.x;
      r.fromZ = p.z;
      // Head for a vertex near the player, on the way: one behind would add to the distance, one across the block costs
      // three times the walk to it
      const { xs, ys, zs } = roadGraph(), y = p.y > 1 ? p.y : 0; // (on a flyover, or not)
      let start = -1, best = Infinity;
      for (let i = 0; i < xs.length; i++) {
        const c = r.cost[i] + (Math.hypot(xs[i] - p.x, zs[i] - p.z) + (Math.abs(ys[i] - y) > 2.5 ? 5000 : 0)) * 3;
        if (c < best) { best = c; start = i; }
      }
      r.points = [p, wp];
      for (let v = start; v >= 0; v = r.next[v]) r.points.splice(-1, 0, { x: xs[v], z: zs[v] });
    }
    r.points[0] = p;
    return r.points;
  }

  textWidth(ctx, text) {
    const key = `${ctx.font}|${ctx.letterSpacing || ''}|${text}`;
    let w = this.textWidths.get(key);
    if (w === undefined) {
      w = ctx.measureText(text).width;
      this.textWidths.set(key, w);
    }
    return w;
  }

  /**
   * The ground: land & water, blocks with what lies on them, building footprints, landmarks, roads and the search
   * highlight (world transform of view v)
   */
  drawWorld(ctx, v, isMinimap) {
    const L = mapLayers(), { country, zones } = countryLayers();
    const others = zones.filter(({ zone }) => zone !== AREA && zone.minX < v.maxX && zone.maxX > v.minX && zone.minZ < v.maxZ && zone.maxZ > v.minZ);
    const s = v.s;
    const px = (n) => n / s; // screen pixels -> metres (line widths)
    const curbs = s >= CURB_ZOOM;
    v.world(ctx);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 1. The country and the areas that aren't loaded, with their buildings
    ctx.fillStyle = MAP.block;
    ctx.fill(country.path);
    for (const { path } of others) ctx.fill(path);
    if (s >= BUILDING_ZOOM) {
      for (const cell of [COUNTRY.cells, ...others.map((o) => o.cells)].flat()) {
        const m = 60; // (a cell's buildings reach over its edge)
        if (cell.x - m > v.maxX || cell.x + COUNTRY.cell + m < v.minX || cell.z - m > v.maxZ || cell.z + COUNTRY.cell + m < v.minZ) continue;
        countryTile(cell).forEach((path, i) => {
          ctx.fillStyle = MAP.buildings[i];
          ctx.fill(path);
        });
      }
    }

    // 2. The area: roadway (the streets are the gaps between the blocks), shoreline, piers, blocks & what lies on them
    ctx.fillStyle = curbs ? MAP.streets : MAP.block;
    ctx.fill(L.ground);
    ctx.strokeStyle = MAP.shore;
    ctx.lineWidth = px(s < 0.03 ? 0.7 : isMinimap ? 1.4 : 1.6);
    for (const { shore } of [country, ...others, L]) ctx.stroke(shore);
    if (curbs) {
      ctx.fillStyle = MAP.pier;
      ctx.fill(L.piers);
      ctx.fillStyle = MAP.block;
      L.blocks.each(v, (p) => ctx.fill(p));
      if (s >= 0.3) {
        ctx.strokeStyle = MAP.blockEdge;
        ctx.lineWidth = px(Math.min(1.2, 0.5 + s));
        L.blocks.each(v, (p) => ctx.stroke(p));
      }
      ctx.fillStyle = MAP.park;
      L.parks.each(v, (p) => ctx.fill(p));
      for (const g of L.grounds) {
        if (s < g.from) continue;
        ctx.fillStyle = g.color;
        g.layer.each(v, (p) => ctx.fill(p));
      }
      ctx.strokeStyle = MAP.parkEdge;
      ctx.lineWidth = px(1);
      L.parks.each(v, (p) => ctx.stroke(p));
    }

    // 3. Building footprints, lowest first
    const fp = s >= BUILDING_ZOOM && footprintLayers(this.allBlocks);
    if (fp) {
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = MAP.buildings[i];
        fp.tones[i].each(v, (p) => ctx.fill(p));
      }
      if (s >= 0.6) {
        ctx.strokeStyle = MAP.buildingEdge;
        ctx.lineWidth = px(0.8);
        for (let i = 0; i < 3; i++) fp.tones[i].each(v, (p) => ctx.stroke(p));
      }
    }

    // 4. Landmarks
    if (curbs) {
      ctx.fillStyle = MAP.landmarkFill;
      ctx.fill(L.landmarks);
      ctx.strokeStyle = MAP.landmarkEdge;
      ctx.lineWidth = px(Math.max(0.9, Math.min(1.6, 1.4 * s)));
      ctx.stroke(L.landmarks);
    }

    // 5. Roads at their real width, or as thin lines where that is less
    for (const { rank, width, raised, layer } of L.roads) {
      const style = ROAD_STYLES[rank];
      if (s < style.from) continue;
      if (raised && s >= 0.3) { // the edges of a flyover, over what passes below it
        ctx.strokeStyle = MAP.deckEdge;
        ctx.lineWidth = Math.max(px(style.px), width) + px(Math.min(3, 2 + s));
        ctx.lineCap = 'butt'; // (none across the foot of a ramp)
        layer.each(v, (p) => ctx.stroke(p));
        ctx.lineCap = 'round';
      }
      ctx.strokeStyle = style.color;
      ctx.lineWidth = Math.max(px(style.px), width);
      layer.each(v, (p) => ctx.stroke(p));
    }

    if (isMinimap) return;

    // 6. How far the streets go
    if (s >= 0.02 && s < 0.45) {
      ctx.strokeStyle = MAP.zoneEdge;
      ctx.lineWidth = px(1);
      ctx.setLineDash([px(5), px(5)]);
      for (const b of ZONES) ctx.strokeRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
      ctx.setLineDash([]);
    }

    // 7. Search highlight: every stretch of the matching streets
    if (this.searchPath) {
      ctx.strokeStyle = MAP.search;
      ctx.lineWidth = Math.max(px(2.5), 5);
      ctx.stroke(this.searchPath);
    }
  }

  /**
   * Street names along the streets (screen transform of view v): one label per street per `sameNameGap` pixels, none
   * overlapping another (or the boxes already in `placed`), with the Arabic name below when `bilingual`
   */
  drawRoadLabels(ctx, v, { fontPx = 10, maxLabels = 400, sameNameGap = 260, placed = [], bilingual = false } = {}) {
    const s = v.s;
    const font = `600 ${fontPx}px ${FONT}`, arabicFont = `500 ${fontPx}px ${FONT}`;
    ctx.font = font;
    const inset = (fontPx * 2.5) / s;
    const minX = v.minX + inset;
    const maxX = v.maxX - inset;
    const minZ = v.minZ + inset;
    const maxZ = v.maxZ - inset;
    const cands = [];
    for (const l of LABEL_LINES) {
      if (l.maxX < minX || l.minX > maxX || l.maxZ < minZ || l.minZ > maxZ) continue;
      const hit = this.searchHits.has(l.street);
      if (s < ROAD_STYLES[l.rank].names && !hit) continue;
      const width = this.textWidth(ctx, l.street.name);
      for (const a of l.anchors) {
        if (a.x < minX || a.x > maxX || a.z < minZ || a.z > maxZ) continue;
        const d = Math.hypot(a.x - v.cx, a.z - v.cz) * s;
        cands.push({ l, a, width, hit, score: (hit ? 1e6 : 0) + (7 - l.rank) * 700 + Math.min(l.len * s, 400) - d * 0.5 });
      }
    }
    cands.sort((a, b) => b.score - a.score);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = MAP.halo;
    const byName = new Map();
    let n = 0;
    for (const { l, a, width, hit } of cands) {
      if (n >= maxLabels) break;
      const { name, second } = l.street;
      const same = byName.get(name);
      if (same && same.some(([x, y]) => Math.hypot(x - v.toX(a.x), y - v.toY(a.z)) < sameNameGap)) continue;
      const at = l.fit(a, (width + 8) / s, 3 / s);
      if (!at) continue;
      const X = v.toX(at.x);
      const Y = v.toY(at.z);
      const lines = bilingual && second ? 2 : 1;
      // Overlap tests on squares along the name: the box around a slanting one would keep its whole surroundings free
      const r = fontPx * 0.5 * lines + 2;
      const steps = Math.max(1, Math.ceil(width / (2 * r)));
      const boxes = Array.from({ length: steps + 1 }, (_, i) => {
        const d = (i / steps - 0.5) * Math.max(0, width - r);
        const x = X + Math.cos(at.ang) * d, y = Y + Math.sin(at.ang) * d;
        return [x - r, y - r, x + r, y + r];
      });
      if (boxes.some((b) => overlaps(placed, b))) continue;
      placed.push(...boxes);
      if (same) same.push([X, Y]);
      else byName.set(name, [[X, Y]]);
      ctx.save();
      ctx.translate(X, Y);
      ctx.rotate(at.ang);
      ctx.fillStyle = hit ? MAP.search : l.rank <= 1 ? '#e3a857' : l.rank <= 3 ? '#e8ebf0' : '#9ba5b3';
      const y = lines > 1 ? -fontPx * 0.55 : 0;
      ctx.strokeText(name, 0, y);
      ctx.fillText(name, 0, y);
      if (lines > 1) {
        ctx.font = arabicFont;
        ctx.globalAlpha = 0.75;
        ctx.strokeText(second, 0, fontPx * 0.65);
        ctx.fillText(second, 0, fontPx * 0.65);
      }
      ctx.restore();
      n++;
    }
    ctx.textBaseline = 'alphabetic';
  }

  update() {
    // The full map covers the whole screen, radar included
    if (this.isFullMapOpen) {
      this.renderFullMap();
    } else {
      this.renderMinimap();
    }
  }

  // =========================================================================
  // 1. LIVE MINIMAP (BOTTOM-LEFT HUD)
  // =========================================================================
  renderMinimap() {
    if (!this.miniCtx || !this.miniCanvas) return;
    // Nothing to draw while the radar is hidden (narrow screens, clean view)
    if (!this.miniCanvas.offsetParent || document.body.classList.contains('hud-minimized')) return;
    const ctx = this.miniCtx;
    // Radar size in CSS pixels, backed at the device pixel ratio (crisp street names on HiDPI screens)
    const w = this.miniCanvas.clientWidth;
    const h = this.miniCanvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (this.miniCanvas.width !== bw || this.miniCanvas.height !== bh) {
      this.miniCanvas.width = bw;
      this.miniCanvas.height = bh;
      this.miniCache = null;
    }

    const ent = this.controllerManager.getActiveEntity();
    const px = ent.position.x;
    const pz = ent.position.z;
    // Ground-level radar shows ~900 m of the city; it zooms out as the camera climbs (helicopter)
    const small = w < SMALL_RADAR;
    const target = Math.max(0.05, (small ? RADAR_SCALE * 0.6 : RADAR_SCALE) / (1 + Math.max(0, ent.position.y - 25) / 180));
    this.miniScale += (target - this.miniScale) * 0.08;
    const scale = this.miniScale;

    // Ground layers & street names come from a cached render twice the radar's size, redrawn when the player nears its
    // edge or the zoom drifts (or the buildings arrive)
    const fp = footprintLayers(this.allBlocks);
    const version = fp ? fp.version : 0;
    let c = this.miniCache;
    const look = this.cameraSystem.currentLookAt, eye = this.cameraSystem.currentPos;
    const camAngle = Math.atan2(look.x - eye.x, look.z - eye.z);
    const heading = ent.heading;
    const wp = this.waypoint;
    if (!c || c.version !== version || Math.abs(scale / c.s - 1) > 0.12 ||
      Math.abs(px - c.cx) > w / c.s - w / (2 * scale) - 8 / scale ||
      Math.abs(pz - c.cz) > h / c.s - h / (2 * scale) - 8 / scale) {
      this.miniDrawn = null;
      if (!c) {
        c = this.miniCache = { canvas: document.createElement('canvas') };
        c.canvas.width = bw * 2;
        c.canvas.height = bh * 2;
        c.ctx = c.canvas.getContext('2d');
      }
      c.cx = px;
      c.cz = pz;
      c.s = scale;
      c.version = version;
      c.ctx.setTransform(1, 0, 0, 1, 0, 0);
      c.ctx.fillStyle = MAP.water;
      c.ctx.fillRect(0, 0, bw * 2, bh * 2);
      const cv = new MapView(px, pz, scale, w * 2, h * 2, dpr);
      this.drawWorld(c.ctx, cv, true);
      cv.screen(c.ctx);
      if (!small) this.drawRoadLabels(c.ctx, cv, { fontPx: 9.5, maxLabels: 28, sameNameGap: 180 });
    }

    // Nothing moved on the radar by a visible amount since the last frame drawn
    const d = this.miniDrawn;
    if (d && d.bw === bw && d.bh === bh && d.wp === wp && (!wp || (d.wx === wp.x && d.wz === wp.z)) &&
      Math.abs(px - d.px) * scale < 0.05 && Math.abs(pz - d.pz) * scale < 0.05 && Math.abs(scale / d.scale - 1) < 1e-4 &&
      Math.abs(camAngle - d.camAngle) < 0.002 && Math.abs(heading - d.heading) < 0.002) return;
    this.miniDrawn = { bw, bh, wp, wx: wp && wp.x, wz: wp && wp.z, px, pz, scale, camAngle, heading };

    const v = new MapView(px, pz, scale, w, h, dpr);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = MAP.water;
    ctx.fillRect(0, 0, bw, bh);
    const k = scale / c.s;
    ctx.drawImage(c.canvas, dpr * ((c.cx - w / c.s - px) * scale + w * 0.5), dpr * ((c.cz - h / c.s - pz) * scale + h * 0.5),
      dpr * w * 2 * k, dpr * h * 2 * k);

    v.screen(ctx);

    // GPS route to the active waypoint
    if (wp) {
      drawRoute(ctx, v, this.routeFrom(ent), 3);
      drawWaypoint(ctx, v.toX(wp.x), v.toY(wp.z), 4.5);
    }

    // Landmark blips
    for (const lm of [...LANDMARKS, ...FAR_LANDMARKS]) {
      const lx = v.toX(lm.x);
      const ly = v.toY(lm.z);
      if (Math.abs(lx) < w * 0.48 && Math.abs(ly) < h * 0.48) {
        ctx.fillStyle = MAP.halo;
        ctx.beginPath();
        ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(lx, ly, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Camera FOV Cone & Player Arrow at center (0, 0)
    ctx.save();
    ctx.rotate(-camAngle + Math.PI);
    if (!this.miniCone) {
      this.miniCone = ctx.createRadialGradient(0, 0, 2, 0, 0, 58);
      this.miniCone.addColorStop(0, 'rgba(255, 255, 255, 0.3)');
      this.miniCone.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    }
    ctx.fillStyle = this.miniCone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 58, -Math.PI * 0.72, -Math.PI * 0.28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Player heading arrow
    ctx.save();
    ctx.rotate(-heading + Math.PI);
    drawPlayerArrow(ctx, -9, 6.5, 7);
    ctx.restore();

    ctx.restore();
  }

  // =========================================================================
  // 2. FULL-SCREEN INTERACTIVE MAP ([M])
  // =========================================================================
  renderFullMap() {
    this.drawQueued = false;
    if (!this.fullCtx || !this.fullCanvas || !this.isFullMapOpen) return;
    this.stepMotion(performance.now());
    const ctx = this.fullCtx;
    const dpr = this.fullDpr || 1;
    const { w, h } = this.fullSize();
    const v = new MapView(this.viewCenterX, this.viewCenterZ, this.viewZoom, w, h, dpr);

    const ent = this.controllerManager.getActiveEntity();
    if (this.elPlayerInfo) {
      const text = `You are at ${placeName(ent.position.x, ent.position.z)}`;
      if (text !== this.playerInfoText) {
        this.playerInfoText = text;
        this.elPlayerInfo.textContent = text;
      }
    }

    // Ground layers, names & landmark pins: re-rendered only when the view, the search or the buildings change
    const fp = footprintLayers(this.allBlocks);
    const key = `${v.cx}|${v.cz}|${v.s}|${this.fullCanvas.width}|${this.fullCanvas.height}|${this.searchText}|${fp ? fp.version : 0}`;
    if (!this.fullStatic) this.fullStatic = document.createElement('canvas');
    // Drawing them takes a phone a noticeable time. While fingers move the map, touch screens shift and stretch the last
    // drawing instead, which reaches `overscan` beyond the screen, and draw it anew once the map rests.
    const margin = this.overscan || 0;
    if (key !== this.fullStaticKey && !(margin && this.isMoving() && this.canStretch(v))) {
      this.fullStaticKey = key;
      const sc = this.fullStatic;
      const sw = Math.round(this.fullCanvas.width * (1 + 2 * margin)), sh = Math.round(this.fullCanvas.height * (1 + 2 * margin));
      if (sc.width !== sw || sc.height !== sh) {
        sc.width = sw;
        sc.height = sh;
      }
      this.fullStaticView = margin ? new MapView(v.cx, v.cz, v.s, sw / dpr, sh / dpr, dpr) : v;
      this.renderFullMapStatic(sc.getContext('2d'), this.fullStaticView);
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (margin) {
      const d = this.fullStaticView, k = v.s / d.s;
      ctx.fillStyle = MAP.water;
      ctx.fillRect(0, 0, this.fullCanvas.width, this.fullCanvas.height);
      ctx.drawImage(this.fullStatic, dpr * (v.toX(d.cx) + (w - d.w * k) * 0.5), dpr * (v.toY(d.cz) + (h - d.h * k) * 0.5), dpr * d.w * k, dpr * d.h * k);
      v.screen(ctx);
      if (!this.picked) this.drawScaleBar(ctx, v, this.scaleBarAt); // (its panel lies there)
    } else {
      ctx.drawImage(this.fullStatic, 0, 0);
    }
    v.screen(ctx);

    // GPS route on the full map
    if (this.waypoint) {
      drawRoute(ctx, v, this.routeFrom(ent), 4);
      drawWaypoint(ctx, v.toX(this.waypoint.x), v.toY(this.waypoint.z), 7);
    }

    // Live Player Blip & Heading Arrow, with a slow pulse to find it at a glance
    ctx.save();
    ctx.translate(v.toX(ent.position.x), v.toY(ent.position.z));
    const pulse = (performance.now() % 1800) / 1800;
    ctx.fillStyle = `rgba(255, 255, 255, ${0.24 * (1 - pulse)})`;
    ctx.beginPath();
    ctx.arc(0, 0, 10 + pulse * 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(-ent.heading + Math.PI);
    drawPlayerArrow(ctx, -11, 7.5, 8);
    ctx.restore();

    ctx.restore();
  }

  /** Moved by fingers or by itself at the moment */
  isMoving() {
    return !!(this.motion || this.pinch || (this.touch && this.isPanning && this.dragMoved));
  }

  /** Whether the last drawing of the map can stand in for the view v for a moment: sharp enough, and covering most of it */
  canStretch(v) {
    const d = this.fullStaticView;
    if (!d) return false;
    const k = v.s / d.s, spare = 0.12; // share of the screen that may stay blank at an edge
    return k > 0.62 && k < 2.6 &&
      Math.abs(v.toX(d.cx)) < (d.w * k - v.w) * 0.5 + v.w * spare && Math.abs(v.toY(d.cz)) < (d.h * k - v.h) * 0.5 + v.h * spare;
  }

  renderFullMapStatic(ctx, v) {
    const { w, h, s } = v;
    const enlarge = this.overscan ? 1.15 : 1; // larger names on the small screens held in a hand
    ctx.save();
    // 1. The sea
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = MAP.water;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // 2. The ground: land, blocks, parks, buildings & roads
    this.drawWorld(ctx, v, false);

    v.screen(ctx);
    const inView = (x, y, k) => Math.abs(x) <= w * k && Math.abs(y) <= h * k;

    // 3. Landmark pins & their names (placed first: their boxes keep the other names clear). On a map of the whole
    //    country, the ones in and around the capital would lie on top of each other and leave no room for its name.
    ctx.font = `700 ${11 * enlarge}px ${FONT}`;
    const placed = [];
    const pins = [];
    for (const lm of [...(s >= 0.06 ? LANDMARKS : []), ...FAR_LANDMARKS]) {
      if (s < COUNTRY_ZOOM && Math.hypot(lm.x, lm.z) < 7000) continue;
      const lx = v.toX(lm.x);
      const ly = v.toY(lm.z);
      if (!inView(lx, ly, 0.48)) continue;
      pins.push({ lx, ly, text: lm.short || lm.name });
      placed.push([lx - 6, ly - 6, lx + 6, ly + 6]);
    }

    // 4. Names of areas (wherever they fit), letter-spaced like a printed atlas
    const tracking = 'letterSpacing' in ctx;
    const areaName = ({ name, x, z }, font, color, spacing) => {
      const dx = v.toX(x);
      const dy = v.toY(z);
      if (!inView(dx, dy, 0.47)) return;
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (tracking) ctx.letterSpacing = spacing;
      const text = name.toUpperCase();
      const half = this.textWidth(ctx, text) * 0.5 + 4;
      // (towns are mere points on a map of the country: their names go below or above)
      for (const y of s < COUNTRY_ZOOM ? [dy + 15, dy - 15] : [dy]) {
        const box = [dx - half, y - 8, dx + half, y + 8];
        if (overlaps(placed, box)) continue;
        placed.push(box);
        ctx.fillText(text, dx, y);
        break;
      }
      if (tracking) ctx.letterSpacing = '0px';
      ctx.textBaseline = 'alphabetic';
    };
    const towns = 'rgba(190, 199, 212, 0.75)', districts = 'rgba(178, 188, 202, 0.62)';
    // (Manama gives way to its neighbourhoods)
    for (const t of TOWNS) if (!t.small && s < (inZone(t.x, t.z) ? CURB_ZOOM : 0.3)) areaName(t, `700 12.5px ${FONT}`, towns, '2px');

    ctx.font = `700 ${11 * enlarge}px ${FONT}`;
    for (const p of pins) {
      const labelW = this.textWidth(ctx, p.text) + 6;
      // right of the pin, or left of it where that's taken
      for (const side of [1, -1]) {
        const x = side > 0 ? p.lx + 7 : p.lx - 7 - labelW;
        const box = [x, p.ly - 8, x + labelW, p.ly + 7];
        if (overlaps(placed, box)) continue;
        placed.push(box);
        p.side = side;
        break;
      }
    }

    // (what is a neighbourhood of a zone as well is named as one from CURB_ZOOM on)
    const isDistrict = (t) => DISTRICTS.some((d) => d.name === t.name);
    for (const t of TOWNS) if (t.small && s >= COUNTRY_ZOOM && s < (isDistrict(t) ? CURB_ZOOM : 0.6)) areaName(t, `700 10px ${FONT}`, districts, '1px');
    if (s < 0.1) {
      for (const sea of SEAS) if (!sea.small || s >= COUNTRY_ZOOM) areaName(sea, `italic 500 12px ${FONT}`, 'rgba(112, 168, 214, 0.6)', '1.5px');
    }
    if (s >= CURB_ZOOM && s <= 1.2) {
      for (const d of DISTRICTS) {
        if (!pins.some((p) => p.text === d.name)) areaName(d, `700 ${10.5 * enlarge}px ${FONT}`, districts, '1.8px');
      }
    }

    // 5. Street names along their real course (collision-free at all zoom levels)
    const fontPx = Math.round(enlarge * Math.max(9, Math.min(12, Math.round(9.5 * Math.sqrt(Math.max(s, 0.4))))));
    this.drawRoadLabels(ctx, v, { fontPx, maxLabels: 420, sameNameGap: 300, placed, bilingual: s >= 0.9 });

    ctx.font = `700 ${11 * enlarge}px ${FONT}`;
    for (const { lx, ly, text, side } of pins) {
      if (!side && s < 0.05) continue; // no room for its name either: just a crowd of dots
      ctx.fillStyle = MAP.halo;
      ctx.beginPath();
      ctx.arc(lx, ly, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(lx, ly, 4.2, 0, Math.PI * 2);
      ctx.fill();
      if (side) {
        ctx.textAlign = side > 0 ? 'left' : 'right';
        ctx.lineWidth = 3;
        ctx.strokeStyle = MAP.halo;
        ctx.strokeText(text, lx + 9 * side, ly + 4);
        ctx.fillText(text, lx + 9 * side, ly + 4);
      }
    }

    // 6. The corner or place searched for
    if (this.searchPoint) {
      ctx.beginPath();
      ctx.arc(v.toX(this.searchPoint.x), v.toY(this.searchPoint.z), 13, 0, Math.PI * 2);
      ctx.strokeStyle = MAP.halo;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = MAP.search;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // 7. Scale bar (drawn over the stretched map on touch screens); the compass sits with the map controls (index.html)
    if (!this.overscan) this.drawScaleBar(ctx, v);
    ctx.restore();
  }

  drawScaleBar(ctx, v, { left = 24, bottom = 26, longest = 120 } = {}) {
    const target = longest / v.s; // metres in ~120 px
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const step = [1, 2, 5, 10].map((m) => m * pow).filter((m) => m <= target).pop() || pow;
    const len = step * v.s;
    const x0 = -v.w * 0.5 + left;
    const y0 = v.h * 0.5 - bottom;
    const label = step >= 1000 ? `${step / 1000} km` : `${step} m`;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 6);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + len, y0);
    ctx.lineTo(x0 + len, y0 - 6);
    ctx.strokeStyle = MAP.halo;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(236, 239, 244, 0.92)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = `650 11px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.lineWidth = 3;
    ctx.strokeStyle = MAP.halo;
    ctx.strokeText(label, x0 + len + 8, y0 + 3);
    ctx.fillStyle = 'rgba(236, 239, 244, 0.95)';
    ctx.fillText(label, x0 + len + 8, y0 + 3);
  }
}

export { BahrainMapSystem, layMap };
