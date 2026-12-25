import * as THREE from 'three/webgpu';
import { attribute, dot, mix, smoothstep, texture, uv, vec3 } from 'three/tsl';
import { perArea } from './bahrain-geodata.js';
import { AREA, DISTRICTS, FAR_LANDMARKS, LANDMARKS, ROADS, SIDEWALK_HEIGHT, nearestRoads, zoneAt } from './city-config.js';
import { edgeHeight, linePoint } from './road-network.js';
import { yieldRule } from './road-paint.js';
import { createKerbside } from './traffic-signals.js';
import { createSpots } from './street-placements.js';
import { PALE_STEEL, STEEL, beam, box, createPropChunks, merged, ngon, plate, shadowOf, tube } from './street-props.js';
import { cityUniforms } from './tsl-materials.js';
import { hashPos } from './random.js';
import { AreaTexture } from './area-textures.js';
import { finish, inSlices } from './slices.js';

// The road signs: green direction signs, Arabic above English, whose arrows follow the shortest way through the road
// network; the streets' names at the junctions; speed limits, give way, stop, no entry, roundabouts, keep right and
// crossings where the network has them. placeSigns() decides from the network alone what stands where; buildStreetSigns()
// draws it: all lettering in one texture, all signs of a neighbourhood in one mesh.

const DECK = SIDEWALK_HEIGHT;
const MAIN = 4; // the lowest rank whose junctions get direction signs (js/road-network.js: 0 motorway .. 7 living street)
const LIMITED = 3; // ...and speed limits

// ---------------------------------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------------------------------
const ARABIC_LETTER = /[\u0621-\u064a]/;
const arabicDigits = (text) => text.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);

// Where the direction signs point: ids of city-config.js LANDMARKS, DISTRICTS and FAR_LANDMARKS (and of CITY) with their
// Arabic names (and the English one where the sign's is shorter), `weight`: how much it matters to those passing through
const CITY = { id: 'manama', name: 'Manama', x: 300, z: 350 };
const PLACES = {
  bab: ['باب البحرين', 3], bwtc: ['مركز التجارة العالمي', 2, 'World Trade Center'], bfh_east: ['المرفأ المالي', 3, 'Financial Harbour'],
  avenues: ['الأفنيوز', 2], museum: ['المتحف الوطني', 3, 'National Museum'], theatre: ['المسرح الوطني', 1, 'National Theatre'],
  goldcity: ['مدينة الذهب', 1], market: ['السوق المركزي', 2, 'Central Market'],
  diplomatic: ['المنطقة الدبلوماسية', 3], bahrainbay: ['خليج البحرين', 3], reef: ['جزيرة الريف', 2], hoora: ['الحورة', 2],
  corniche: ['كورنيش الفاتح', 2], naim: ['النعيم', 1], gudaibiya: ['القضيبية', 2], salmaniya: ['السلمانية', 2], souq: ['سوق المنامة', 2],
  airport: ['مطار البحرين الدولي', 5, 'Bahrain Airport'], causeway: ['جسر الملك فهد', 5, 'King Fahad Causeway'], seef: ['السيف', 4, 'Seef'],
  fort: ['قلعة البحرين', 2], fateh: ['جامع الفاتح', 3, 'Al Fateh Mosque'], bic: ['حلبة البحرين الدولية', 2, 'Int’l Circuit'],
  galleria: ['مراسي جاليريا', 3], marassibeach: ['شاطئ مراسي', 2], marassi: ['مراسي البحرين', 3, 'Marassi'], diyar: ['ديار المحرق', 2],
  diyarmosque: ['جامع ديار المحرق', 1], manama: ['المنامة', 6],
  citycentre: ['سيتي سنتر البحرين', 3, 'City Centre'], almoayyed: ['برج المؤيد', 1, 'Almoayyed Tower'], sanabis: ['السنابس', 2], karbabad: ['كرباباد', 2],
  jidhafstown: ['جدحفص', 3], khamis: ['مسجد الخميس', 2, 'Khamis Mosque'], salmabad: ['سلماباد', 2], hospital: ['مجمع السلمانية الطبي', 4, 'Salmaniya Hospital'], zinj: ['الزنج', 2],
  adliya: ['العدلية', 3], ummalhassam: ['أم الحصم', 2], mahooz: ['الماحوز', 2], juffair: ['الجفير', 4], minasalman: ['ميناء سلمان', 2],
  busaiteentown: ['بسيتين', 3], kinghamad: ['مستشفى الملك حمد الجامعي', 3, 'King Hamad Hospital'], dairvillage: ['الدير', 2], samaheej: ['سماهيج', 2], galalivillage: ['قلالي', 2],
  oldmuharraq: ['المحرق', 5, 'Muharraq'], isahouse: ['بيت الشيخ عيسى بن علي', 2, 'Shaikh Isa House'], bumaher: ['قلعة بو ماهر', 1, 'Bu Maher Fort'],
  aradvillage: ['عراد', 3], aradfort: ['قلعة عراد', 2, 'Arad Fort'], hiddtown: ['الحد', 4], easthidd: ['شرق الحد', 2], amwajislands: ['جزر أمواج', 4, 'Amwaj'], dilmunia: ['دلمونيا', 3],
  riffafort: ['قلعة الرفاع', 3, 'Riffa Fort'], eastriffa: ['الرفاع الشرقي', 4, 'East Riffa'], exhibition: ['مركز البحرين العالمي للمعارض', 3, 'Exhibition World'], tree: ['شجرة الحياة', 3]
};
const ABROAD = new Set(['manama', 'marassi', 'seef', 'airport', 'oldmuharraq', 'juffair', 'amwajislands', 'causeway', 'eastriffa']); // the places in a zone that are signed from the other ones as well
const FAR_AWAY = 1600; // m: what lies beyond a zone counts as if it were that far from its edge
const NEARBY = 2600; // m: how far off places in the city are signed

/** The places as { id, en, ar, weight, x, z, far, zone }: `zone` null for those in none (`far`) */
function signedPlaces() {
  const known = new Map([...DISTRICTS, ...LANDMARKS, CITY].map((p) => [p.id, { ...p, far: false, zone: zoneAt(p.x, p.z) }]));
  for (const p of FAR_LANDMARKS) known.set(p.id, { ...p, far: true, zone: null });
  return Object.entries(PLACES).filter(([id]) => known.has(id)).map(([id, [ar, weight, en]]) => {
    const { name, x, z, far, zone } = known.get(id);
    return { id, en: en || name, ar, weight, x, z, far, zone };
  });
}

/** { en, ar } of the road called `name` in the data, or null; roads mapped under their Arabic name only have the other's */
let roadLabels = new Map();
perArea(() => {
  const labels = new Map(), english = new Map();
  for (const { name, arabic } of ROADS) if (name && !ARABIC_LETTER.test(name) && ARABIC_LETTER.test(arabic)) english.set(arabic, name);
  for (const { name, arabic } of ROADS) {
    if (!name || labels.has(name)) continue;
    const ar = ARABIC_LETTER.test(arabic) ? arabicDigits(arabic) : name.includes('Isa Bin Salman Causeway') ? 'جسر الشيخ عيسى بن سلمان' : '';
    labels.set(name, { en: ARABIC_LETTER.test(name) ? english.get(arabic) || '' : name, ar });
  }
  return labels;
}, (made) => { roadLabels = made; });
const labelOf = (name) => roadLabels.get(name) || null;

// ---------------------------------------------------------------------------------------------------------------------
// The way there
// ---------------------------------------------------------------------------------------------------------------------
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const travelTime = (e) => e.len / e.limit + 5; // s, with the junction after it

/**
 * For every place: seconds from the start of each edge (by id) to it, the way traffic may go; to what lies beyond the zone
 * the edge is in over the border of that. Infinity where no way leads there.
 */
const findRoutes = (network, places) => finish(layRoutes(network, places));
/** The same in slices */
function* layRoutes({ edges }, places) {
  const before = edges.map(() => []);
  for (const e of edges) for (const m of e.moves) before[m.to.id].push(e);
  const at = { x: 0, z: 0, dx: 0, dz: 0 }, samples = [], xz = [], zones = edges.map((e) => zoneAt(e.start.x, e.start.z));
  for (const e of edges) for (let s = 0; s <= e.len; s += Math.max(15, e.len / 40)) {
    if (edgeHeight(e, s) > 2) continue; // (passing over a place doesn't get one there)
    linePoint(e.line, s, 0, at);
    samples.push({ e, s });
    xz.push(at.x, at.z);
  }
  const off = new Float64Array(samples.length); // m, of each from the place in question
  const routes = new Map();
  yield;
  yield* inSlices(places, 2, (place) => {
    const cost = new Float64Array(edges.length).fill(Infinity), heap = [];
    const push = (value, id) => {
      if (value >= cost[id]) return;
      cost[id] = value;
      let i = heap.push([value, id]) - 1;
      for (let up; i && heap[(up = (i - 1) >> 1)][0] > value; i = up) [heap[i], heap[up]] = [heap[up], heap[i]];
    };
    const pop = () => {
      const [top] = heap, last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          let least = i;
          for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k][0] < heap[least][0]) least = k;
          if (least === i) break;
          [heap[i], heap[least]] = [heap[least], heap[i]];
          i = least;
        }
      }
      return top;
    };
    for (const e of edges) {
      if (e.exit && (place.far || zones[e.id] !== place.zone)) push(travelTime(e) + Math.hypot(e.end.x - place.x, e.end.z - place.z) / 20, e.id);
    }
    if (!place.far) {
      let nearest = Infinity;
      for (let i = 0; i < off.length; i++) nearest = Math.min(nearest, (off[i] = Math.hypot(xz[i * 2] - place.x, xz[i * 2 + 1] - place.z)));
      samples.forEach(({ e, s }, i) => { if (off[i] < nearest + 15) push(s / e.limit, e.id); });
    }
    while (heap.length) {
      const [value, id] = pop();
      if (value > cost[id]) continue;
      for (const e of before[id]) push(value + travelTime(e), e.id);
    }
    routes.set(place, cost);
  });
  return routes;
}

/** Which way on edge e's traffic turns for an edge heading along (dx, dz): 'S', 'L', 'R' or 'U' */
function turnTowards(e, { dx, dz }) {
  const a = wrap(Math.atan2(dz, dx) - Math.atan2(e.end.dz, e.end.dx));
  return Math.abs(a) < 0.6 ? 'S' : Math.abs(a) > 2.6 ? 'U' : a > 0 ? 'R' : 'L';
}

/**
 * The way from the end of e by `cost` (see findRoutes): { turn, onto, metres }, the edge it leaves the junction (or the
 * roundabout) by, having turned that way, and how far it is from there. Null if there is none.
 */
function wayOn(e, cost) {
  let f = e;
  for (let k = 0; k < 12; k++) {
    const next = f.moves.reduce((best, m) => (cost[m.to.id] < (best ? cost[best.id] : Infinity) ? m.to : best), null);
    if (!next) return null;
    f = next;
    // (a roundabout, the slip road beside a junction and the short streets within one are still the same decision)
    if (f.ring < 0 && !(f.slip && f.len < 90) && f.len > 22) break;
  }
  const s = Math.min(12, f.len / 2);
  const heading = linePoint(f.line, s, 0, { x: 0, z: 0, dx: 0, dz: 0 });
  return { turn: turnTowards(e, heading), onto: f, seconds: cost[f.id] };
}

// ---------------------------------------------------------------------------------------------------------------------
// What stands where
// ---------------------------------------------------------------------------------------------------------------------
const PANEL = { row: 0.72, text: 0.62, arrow: 0.62, margin: 0.12, clear: 5.5 }; // m; clear: over the roadway
const FLAG = { height: 0.62, low: 2.15 };
const PLATE = { height: 0.34, low: 2.45, step: 0.39 };

/**
 * Everything to put up on `network`: [{ kind, x, z, nx, nz (the way it faces), edge (whose traffic it is for), ... }].
 *   'panel': direction signs ahead of a junction, rows [{ turn, en, ar }], on posts beside the road or, with `arm`, on one
 *            pole with the panel `arm` metres out over the lanes
 *   'flag':  ends in an arrow at the junction itself: { turn: 'L' | 'R', en, ar }
 *   'names': plates: [{ en, ar, dx, dz }] along the streets that meet there
 *   'speed' (value, km/h), 'stop', 'giveway', 'noentry', 'roundabout', 'keepright', 'crossing'
 * `poles`: colliders of the signals, `trees` [{ x, z }]: to stay clear of.
 */
const placeSigns = (network, obstacles) => finish(laySigns(network, obstacles));
/** The same in slices */
function* laySigns(network, { poles = [], trees = [] } = {}) {
  const { edges, nodes, crossings, isRoadClear, walkable, onSidewalk } = network;
  const { standsAt, beside, covered } = createKerbside(network);
  const signs = [], taken = createSpots(), trunks = createSpots(), signals = createSpots();
  for (const c of poles) signals.add((c.minX + c.maxX) / 2, (c.minZ + c.maxZ) / 2);
  for (const { x, z } of trees) trunks.add(x, z);
  // (well clear of the signals, which nothing may hide)
  const roomAt = (x, z, r = 1.1) => standsAt(x, z) && !taken.near(x, z, r).length && !trunks.near(x, z, 0.8).length
    && !signals.near(x, z, 2.2).length;
  const add = (sign, posts = [sign]) => {
    signs.push(sign);
    for (const { x, z } of posts) taken.add(x, z, sign);
    return sign;
  };
  const facing = (at) => ({ x: at.x, z: at.z, nx: -at.dx, nz: -at.dz });
  const right = (e) => e.lanes[e.lanes.length - 1];
  // No other sign for the same traffic within `r` metres in front or behind, where one would hide the other
  const inView = (at, r) => !taken.near(at.x, at.z, r).some(({ item }) => -(item.nx * at.dx + item.nz * at.dz) > 0.7);
  // The standard place of a small sign: on the right, on a post near s metres along e
  const post = (kind, e, s, more = {}, side = 1, apart = 5) => {
    const at = beside(e, s, side > 0 ? right(e) : e.lanes[0], side, undefined, undefined, (x, z, dx, dz) =>
      roomAt(x, z) && inView({ x, z, dx, dz }, apart));
    return at && add({ kind, ...facing(at), edge: e, ...more });
  };

  yield* placeDirections();
  yield* inSlices(edges, 100, placeRules);
  yield* inSlices(nodes, 100, placeNames);
  yield* inSlices(crossings, 200, placeCrossing);
  return signs;

  function* placeDirections() {
    const places = signedPlaces(), routes = yield* layRoutes(network, places), panels = createSpots(), flags = createSpots();
    // Panels go up on main roads and roads one turns into are signed if they are, or are what comes nearest to that in a
    // zone without any
    const least = new Map();
    for (const e of edges) { const zone = zoneAt(e.start.x, e.start.z); least.set(zone, Math.min(least.get(zone) ?? MAIN, e.rank)); }
    const approaches = edges.filter((e) => e.rank <= MAIN && !e.slip && e.ring < 0 && !e.exit && e.len > 25);
    yield* inSlices(approaches.sort((a, b) => a.rank - b.rank || b.lanes.length - a.lanes.length || b.len - a.len), 40, (e) => {
      // The best thing to sign for each turn
      const best = new Map(), zone = zoneAt(e.start.x, e.start.z), important = Math.max(3, least.get(zone));
      for (const place of places) {
        const away = place.far || place.zone !== zone;
        // (from Marassi, the way to Manama is that to the airport as well: they take turns)
        if (away ? !place.far && !ABROAD.has(place.id) : place.id === CITY.id) continue;
        if (place.id === CITY.id && hashPos(e.end.x, 7, e.end.z) < 0.4) continue;
        const way = wayOn(e, routes.get(place));
        if (!way || way.turn === 'U' || way.onto.rank > 5) continue;
        const metres = away ? FAR_AWAY : Math.hypot(place.x - e.end.x, place.z - e.end.z);
        if (metres > NEARBY || metres < 60 || (away && place.weight < 4 && e.rank > 2)) continue;
        // (no detours: where the way there starts off backwards, the sign would puzzle people)
        if (!away && way.seconds > 40 + metres / 4) continue;
        const score = place.weight / (500 + metres);
        if (score > (best.get(way.turn)?.score || 0)) best.set(way.turn, { ...way, score, place, metres });
      }
      for (const m of e.moves) { // else the road one turns into
        const label = labelOf(m.to.name), turn = turnTowards(e, m.to.start);
        if (m.turn === 'U' || m.to.ring >= 0 || m.to.rank > important || m.to.name === e.name || !label?.ar || !label.en) continue;
        if (!best.has(turn)) best.set(turn, { onto: m.to, place: label, metres: 0 });
      }
      best.delete('U');
      if (!best.has('L') && !best.has('R')) return;
      const rows = ['S', 'L', 'R'].filter((t) => best.has(t)).map((turn) => {
        const { en, ar } = best.get(turn).place;
        return { turn, en, ar };
      });
      if (rows.length > 1 && e.rank <= important && e.len > (important > 3 ? 38 : 62)) putPanel(e, rows, panels);
      for (const { turn, en, ar } of rows) {
        const { metres } = best.get(turn);
        if (turn !== 'S' && metres && metres < 1500) putFlag(e, turn, en, ar, flags);
      }
    });
  }

  // Ahead of the junction: over the lanes from a pole at the kerb on roads with two lanes and more, else beside the road
  function putPanel(e, rows, panels) {
    const width = panelWidth(rows), n = e.lanes.length;
    for (const back of e.len > 62 ? [55, 70, 45, 90, 36, 110] : [e.len - 12]) {
      const s = e.len - back;
      if (s < 12) continue;
      const at = beside(e, s, right(e), 1, undefined, undefined, (x, z) => roomAt(x, z, 1.6));
      if (!at) continue;
      if (panels.near(at.x, at.z, 90).some(({ item }) => item.dx * at.dx + item.dz * at.dz > 0.8)) return;
      const lx = at.dz, lz = -at.dx, arm = at.out + (n > 1 ? (right(e) - e.lanes[0]) / 2 : 0); // (to the left, out to the lanes' middle)
      const cx = at.x + lx * arm, cz = at.z + lz * arm;
      // (above the traffic, but not through a palm)
      if (arm > 6.5 || trunks.near(cx, cz, width / 2 + 2).length || !isRoadClear(cx, cz, 0.5) || covered(cx, cz) || covered(at.x, at.z)) continue;
      panels.add(at.x, at.z, at);
      add({ kind: 'panel', ...facing(at), edge: e, rows, arm, width });
      return;
    }
  }

  // At the junction, on the side it points to
  function putFlag(e, turn, en, ar, flags) {
    const side = turn === 'R' ? 1 : -1, half = flagWidth({ en, ar }) / 2;
    if (flags.near(e.end.x, e.end.z, 45).some(({ item }) => item === ar + turn)) return;
    const whole = (x, z, dx, dz) => [-0.62, 0.62].every((u) => roomAt(x - dz * u * half, z + dx * u * half, 0.9)) && onSidewalk(x, z) &&
      // (its near end not over the road, its far one not in a wall)
      [-1, 1].every((u) => onSidewalk(x - dz * u * half, z + dx * u * half) && walkable(
        x - dz * u * half - 0.1, x - dz * u * half + 0.1, z + dx * u * half - 0.1, z + dx * u * half + 0.1)) && inView({ x, z, dx, dz }, 7);
    const at = beside(e, e.len - 0.5, side > 0 ? right(e) : e.lanes[0], side, 6, [half + 0.35, half + 0.8], whole);
    if (!at) return;
    flags.add(e.end.x, e.end.z, ar + turn);
    const posts = [-0.62, 0.62].map((u) => ({ x: at.x - at.dz * u * half, z: at.z + at.dx * u * half }));
    add({ kind: 'flag', ...facing(at), edge: e, turn, en, ar, half, posts }, [...posts, at]);
  }

  function placeRules(e) {
    const rule = yieldRule(e), { from } = e;
    if (rule === 'stop' || rule === 'giveway') post(e.to.ring >= 0 ? 'giveway' : rule, e, e.len - 0.3);
    // Ahead of a roundabout
    if (e.to.ring >= 0 && e.ring < 0 && e.len > 45 && e.rank <= 5) post('roundabout', e, e.len - 38);
    // Where a one-way street comes out, for those who would turn into it
    if (!e.opposite && e.street.oneWay && !e.slip && e.ring < 0 && e.half > 2 && !e.exit && e.rank <= 6) {
      const others = new Set([...e.to.in, ...e.to.out].filter((f) => f !== e && !f.slip && f.ring < 0).map((f) => f.street));
      const enters = [...e.to.in].some((f) => f !== e && !f.slip && f.ring < 0 && f.end.dx * e.end.dx + f.end.dz * e.end.dz < 0.75);
      if (others.size > 1 && enters) {
        for (const side of e.lanes.length > 1 || e.rank <= 3 ? [1, -1] : [1]) {
          const at = beside(e, e.len - 1, side > 0 ? right(e) : e.lanes[0], side, undefined, undefined, (x, z, dx, dz) =>
            roomAt(x, z, 0.8) && inView({ x, z, dx: -dx, dz: -dz }, 4));
          if (at) add({ kind: 'noentry', x: at.x, z: at.z, nx: at.dx, nz: at.dz, edge: e });
        }
      }
    }
    // At the head of a median, for the traffic coming towards it
    if (!e.opposite && !e.slip && e.ring < 0 && e.rank <= MAIN && e.half > 2.4 && from.in.length > 1) {
      const against = from.in.some((f) => f.rank <= MAIN) && from.out.length + from.in.length > 3;
      if (against && e.len > 60) {
        const at = beside(e, 2, e.lanes[0], -1, 3.2, undefined, (x, z) => roomAt(x, z));
        if (at && medianAt(at)) add({ kind: 'keepright', ...facing(at), edge: e });
      }
    }
    if (e.rank <= LIMITED && !e.slip && e.ring < 0 && e.len > 110 && !e.exit) {
      const value = Math.round((e.limit * 3.6) / 10) * 10;
      const { x, z, dx, dz } = e.start;
      const again = taken.near(x, z, 320).some(({ item }) => item.value === value && item.nx * dx + item.nz * dz < -0.6);
      if (!again) post('speed', e, 30, { value });
    }
  }

  // Is the kerb island to the left of the road at `at` the end of a median, the other carriageway behind it?
  function medianAt({ x, z, dx, dz }) {
    for (let d = 1; d < 10; d += 0.5) if (!onSidewalk(x + dz * d, z - dx * d)) return true;
    return false;
  }

  // The names of the streets at a junction, on the corner of the least of them. (Not the edges' own names: one of these
  // may run on from one street into another)
  function placeNames(n) {
    if (n.ring >= 0 || n.outside || new Set([...n.in, ...n.out].map((e) => e.street)).size < 3) return;
    for (const e of n.in.filter((f) => !f.slip).sort((a, b) => b.rank - a.rank)) {
      const { x, z } = e.end, near = nearestRoads(x, z, 24).filter(({ road }) => !road.raised).map(({ road, dx, dz }) => ({ ...labelOf(road.name), rank: road.rank, dx, dz }));
      const own = near.find((p) => Math.abs(p.dx * e.end.dx + p.dz * e.end.dz) > 0.8);
      const other = own && near.filter((p) => (p.ar !== own.ar || p.en !== own.en) && Math.abs(p.dx * own.dx + p.dz * own.dz) < 0.85)
        .sort((a, b) => a.rank - b.rank)[0];
      if (!other) continue;
      // `inset`: farther from the kerb than the other signs, so that these stay in view
      const at = beside(e, e.len - 0.2, right(e), 1, undefined, [0.9, 0.6, 1.3], (px, pz) => roomAt(px, pz, 1.2));
      if (!at) continue;
      add({ kind: 'names', ...facing(at), edge: e, plates: [other, own] });
      return;
    }
  }

  // Before the zebra crossings without lights
  function placeCrossing(c) {
    if (!c.marked || c.signal || c.len < 5) return;
    for (const { edge, into, lane } of c.lanes) {
      if (!into || lane !== edge.lanes.length - 1 || edge.rank > 5) continue;
      const before = (x, z, dx, dz) => (c.ax + (c.ux * c.len) / 2 - x) * dx + (c.az + (c.uz * c.len) / 2 - z) * dz > 0;
      const at = beside(edge, edge.len - 0.3, right(edge), 1, undefined, undefined, (x, z, dx, dz) =>
        before(x, z, dx, dz) && roomAt(x, z) && inView({ x, z, dx, dz }, 5));
      if (at) add({ kind: 'crossing', ...facing(at), edge });
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Lettering
// ---------------------------------------------------------------------------------------------------------------------
const ATLAS = 2048;
const LATIN = 'Arial, "Helvetica Neue", Helvetica, sans-serif';
const ARABIC = '"Segoe UI", "Geeza Pro", Tahoma, "Noto Sans Arabic", "Noto Naskh Arabic", Arial, sans-serif';
// Pixels: the tile's height and per line { size of the letters, their middle as a share of the height }; the Arabic
// letters are the larger ones, as on the signs. `metres`: the tile's height on the sign
const LETTERING = {
  place: { height: 112, ar: 56, en: 40, metres: PANEL.text, max: 460 },
  name: { height: 64, ar: 32, en: 24, metres: PLATE.height * 0.9, max: 330 },
  number: { height: 88, en: 84, metres: 0.34, max: 120 },
  stop: { height: 104, ar: 58, en: 40, metres: 0.46, max: 150 }
};

/**
 * Collects the texts of the signs: tile(style, ar, en) gives { width (m), height (m), uv: [u0, v0, u1, v1], ink }, the
 * latter two only once draw() has laid them out. Each text is white on black in one of the colour channels of the
 * texture, which holds three times as many that way; `ink` picks the channel.
 */
function createLettering() {
  const tiles = new Map(), canvas = document.createElement('canvas');
  canvas.width = ATLAS;
  let context = canvas.getContext('2d');
  const font = (size, family) => `600 ${size}px ${family}`;
  const measure = (text, size, family) => {
    context.font = font(size, family);
    return context.measureText(text).width;
  };
  function tile(style, ar, en) {
    const key = `${style}|${ar}|${en}`;
    let t = tiles.get(key);
    if (!t) {
      const { height, metres, max, ...sizes } = LETTERING[style];
      const pixels = Math.ceil(Math.min(max, Math.max(ar ? measure(ar, sizes.ar, ARABIC) : 0, en ? measure(en, sizes.en, LATIN) : 0)) + 8);
      const size = { pixels, rows: height, width: (pixels / height) * metres, height: metres };
      tiles.set(key, (t = { style, ar, en, ...size, uv: [0, 0, 0, 0], ink: [0, 0, 0] }));
    }
    return t;
  }
  function draw() {
    const list = [...tiles.values()].sort((a, b) => b.rows - a.rows || b.pixels - a.pixels);
    // In rows from the top, one channel after the other, in the smallest texture with room for all
    const lay = (rows) => {
      let x = 0, y = 0, channel = 0, height = 0;
      for (const t of list) {
        if (x + t.pixels > ATLAS) { x = 0; y += height; height = 0; }
        if (y + t.rows > rows) { x = y = height = 0; channel++; }
        if (channel > 2) return false;
        Object.assign(t, { x, y, channel });
        x += t.pixels;
        height = Math.max(height, t.rows);
      }
      return true;
    };
    const rows = [512, 1024, 2048, 4096].find(lay);
    canvas.height = rows;
    context = canvas.getContext('2d');
    context.fillStyle = '#000';
    context.fillRect(0, 0, ATLAS, rows);
    context.globalCompositeOperation = 'lighter';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const t of list) {
      const { x, y, channel, pixels, ar, en } = t, style = LETTERING[t.style], middle = x + pixels / 2, room = pixels - 6;
      context.fillStyle = ['#f00', '#0f0', '#00f'][channel];
      context.save();
      context.beginPath();
      context.rect(x + 1, y + 1, pixels - 2, t.rows - 2);
      context.clip();
      if (ar) {
        // As one string, so that the letters join
        context.direction = 'rtl';
        context.font = font(style.ar, ARABIC);
        context.fillText(ar, middle, y + t.rows * (en ? 0.3 : 0.52), room);
      }
      if (en) {
        context.direction = 'ltr';
        context.font = font(style.en, LATIN);
        context.fillText(en, middle, y + t.rows * (ar ? 0.76 : 0.54), room);
      }
      context.restore();
      t.uv = [x / ATLAS, 1 - (y + t.rows) / rows, (x + pixels) / ATLAS, 1 - y / rows];
      t.ink = [0, 1, 2].map((c) => (c === channel ? 255 : 0));
    }
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.NoColorSpace; // coverage, not colour
    map.anisotropy = 8;
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    return map;
  }
  return { tile, draw };
}

// How wide the signs for a text come out, without a canvas to measure it on: the placement keeps clear of walls by it
const roughWidth = ({ en, ar }) => Math.min(2.5, Math.max(en.length * 0.12, ar.length * 0.13) + 0.1);
const panelWidth = (rows) => Math.max(...rows.map(roughWidth)) + PANEL.arrow + PANEL.margin * 3;
const flagWidth = (label) => roughWidth(label) + 0.62;

// ---------------------------------------------------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------------------------------------------------
const GREEN = 0x0c6b43, BLUE = 0x17509c, RED = 0xb8191f, WHITE = 0xe9e9e4, BLACK = 0x17181a, BACK = 0x8f9396;
const LAYER = 0.006; // m between what lies on top of each other on a sign

// The lettering of every area's signs, and the one material that shows them all
const letterings = new AreaTexture();
let _signMaterial = null;

/** What the signs are made of: vertex colours like the other street props, with the lettering's ink over them */
function signMaterial() {
  if (_signMaterial) return _signMaterial;
  const material = new THREE.MeshStandardNodeMaterial();
  const paint = attribute('color', 'vec4'), ink = attribute('ink', 'vec4'); // ink: the texture's channel; alpha: black, not white
  const covered = dot(texture(letterings.node, uv().mul(letterings.place.zw)).rgb, ink.rgb);
  const surface = mix(paint.rgb, mix(vec3(0.83), vec3(0.008), ink.a), covered);
  material.colorNode = surface;
  material.metalnessNode = paint.a.mul(0.45);
  material.roughnessNode = mix(0.62, 0.5, paint.a);
  // Reflective sheeting: at night they stand out from their surroundings
  material.emissiveNode = surface.mul(paint.a.oneMinus()).mul(smoothstep(0.4, 1.2, cityUniforms.uInteriorGlow)).mul(0.13);
  return (_signMaterial = material);
}

/** Without lettering */
function blank(geometry) {
  const n = geometry.attributes.position.count;
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  geometry.setAttribute('ink', new THREE.BufferAttribute(new Uint8Array(n * 4), 4, true));
  return geometry;
}
/** A tile's text in the middle of (x, y) at z, on `color` */
function lettered({ width, height, uv: [u0, v0, u1, v1], ink }, x, y, z, color, { black = false, back = false, scale = 1 } = {}) {
  const w = (width * scale) / 2, h = (height * scale) / 2;
  const geometry = blank(plate([[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]], z, color));
  const { position, uv: at, ink: inks } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    at.setXY(i, position.getX(i) < x ? u0 : u1, position.getY(i) < y ? v0 : v1);
    inks.array.set([...ink, black ? 255 : 0], i * 4);
  }
  return back ? geometry.rotateY(Math.PI) : geometry;
}

const rounded = (w, h, r = 0.07) => [[1, 1], [-1, 1], [-1, -1], [1, -1]].flatMap(([sx, sy], k) => [0, 1, 2].map((i) => {
  const a = ((k + i / 2) * Math.PI) / 2;
  return [sx * (w / 2 - r) + Math.cos(a) * r, sy * (h / 2 - r) + Math.sin(a) * r];
}));
const moved = (outline, x, y) => outline.map(([px, py]) => [px + x, py + y]);
/** An arrow `size` tall pointing up, turned left ('L') or right ('R') */
function arrow(turn, size) {
  const shape = [[-0.09, -0.5], [0.09, -0.5], [0.09, 0.05], [0.3, -0.12], [0.3, 0.13], [0, 0.5], [-0.3, 0.13], [-0.3, -0.12], [-0.09, 0.05]];
  return shape.map(([x, y]) => (turn === 'L' ? [-y, x] : turn === 'R' ? [y, -x] : [x, y])).map(([x, y]) => [x * size, y * size]);
}
const discs = (radius, colors) => colors.map(([share, color], i) => blank(plate(ngon(24, radius * share), i * LAYER, color)));
const triangle = (r, up) => ngon(3, r, up ? Math.PI / 2 : -Math.PI / 2);
const pole = (height, r = 0.038) => blank(tube(r, r, height, 0, 0, 0, STEEL, 0.8, 6, true));
// The faces stand in front of their post, its foot at the origin
const FRONT = 0.05;
const postShadow = (height, boards) => shadowOf([[0.08, height, 0.08, 0, height / 2, 0], ...boards]);
const onPost = (faces, y, height, back) => merged([
  pole(height), blank(plate(back, FRONT - 0.012, BACK, true).translate(0, y, 0)), ...faces.map((g) => g.translate(0, y, FRONT))
]);

/** The models of the small signs on a post, by kind (and value) */
function createSmallSigns(lettering) {
  const cache = new Map(), R = 0.36;
  const make = {
    speed: (value) => onPost([
      ...discs(R, [[1, RED], [0.78, WHITE]]), lettered(lettering.tile('number', '', String(value)), 0, 0, 2 * LAYER, WHITE, { black: true })
    ], 2.55, 2.95, ngon(24, R)),
    stop: () => onPost([
      blank(plate(ngon(8, 0.42, Math.PI / 8), 0, WHITE)), blank(plate(ngon(8, 0.385, Math.PI / 8), LAYER, RED)),
      lettered(lettering.tile('stop', 'قف', 'STOP'), 0, 0, 2 * LAYER, RED)
    ], 2.6, 3.0, ngon(8, 0.42, Math.PI / 8)),
    giveway: () => onPost([
      blank(plate(triangle(0.5, false), 0, RED)), blank(plate(triangle(0.32, false), LAYER, WHITE))
    ], 2.65, 2.95, triangle(0.5, false)),
    noentry: () => onPost([
      ...discs(R, [[1, RED]]), blank(plate(rounded(R * 1.4, R * 0.36, 0.02), LAYER, WHITE))
    ], 2.5, 2.9, ngon(24, R)),
    // Three arrows round, on blue
    roundabout: () => onPost([...discs(R, [[1, WHITE], [0.94, BLUE]]), ...[0, 1, 2].flatMap((k) => {
      const a = (k * Math.PI * 2) / 3 + 0.4, arc = [];
      for (let i = 0; i <= 5; i++) arc.push([a - i * 0.25, 0.68]);
      for (let i = 5; i >= 0; i--) arc.push([a - i * 0.25, 0.48]);
      const at = (angle, r) => [Math.cos(angle) * r * R, Math.sin(angle) * r * R];
      // (anticlockwise, as the traffic goes)
      const mirrored = (points) => points.map(([x, y]) => [-x, y]);
      const tip = [at(a - 1.25, 0.82), at(a - 1.25, 0.34), at(a - 1.72, 0.58)];
      return [arc.map(([p, r]) => at(p, r)), tip].map(mirrored);
    }).map((outline) => blank(plate(outline, 2 * LAYER, WHITE)))], 2.5, 2.9, ngon(24, R)),
    keepright: () => {
      const turned = arrow('S', 0.56).map(([x, y]) => [(y - x) * Math.SQRT1_2, (-x - y) * Math.SQRT1_2]); // down to the right
      return onPost([...discs(0.33, [[1, WHITE], [0.94, BLUE]]), blank(plate(turned, 2 * LAYER, WHITE))], 1.15, 1.45, ngon(24, 0.33));
    },
    crossing: () => onPost([
      blank(plate(rounded(0.62, 0.62, 0.04), 0, WHITE)), blank(plate(rounded(0.58, 0.58, 0.03), LAYER, BLUE)),
      blank(plate(moved(triangle(0.31, true), 0, -0.06), 2 * LAYER, WHITE)),
      ...[[[-0.013, 0.1], 0.03]].map(([[x, y], r]) => blank(plate(moved(ngon(8, r), x, y), 3 * LAYER, BLACK))),
      ...[[[0, 0.07], [0.012, -0.05], 0.026], [[0.012, -0.05], [-0.06, -0.16], 0.014], [[0.012, -0.05], [0.055, -0.16], 0.014],
        [[0, 0.05], [-0.06, -0.01], 0.01], [[0, 0.05], [0.06, 0], 0.01]].map(([a, b, w]) => {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = ((b[1] - a[1]) / l) * w, ny = (-(b[0] - a[0]) / l) * w;
        return blank(plate([[a[0] + nx, a[1] + ny], [a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny]], 3 * LAYER, BLACK));
      })
    ], 2.5, 2.85, rounded(0.62, 0.62, 0.04))
  };
  return (kind, value = '') => {
    const key = kind + value;
    if (!cache.has(key)) cache.set(key, make[kind](value));
    return cache.get(key);
  };
}

/** Flat boards: a white edge round `color`, and the grey back */
const board = (outline, inner, color, x = 0, y = 0) => [
  blank(plate(moved(outline, x, y), 0, WHITE)), blank(plate(moved(inner, x, y), LAYER, color)),
  blank(plate(moved(outline, -x, y), 0.02, BACK, true))
];

function createPanel({ rows, arm }, lettering) {
  const texts = rows.map(({ en, ar }) => lettering.tile('place', ar, en));
  const width = Math.max(...texts.map((t) => t.width)) + PANEL.arrow + PANEL.margin * 3, height = rows.length * PANEL.row + PANEL.margin;
  const y = PANEL.clear + height / 2 - DECK, faces = board(rounded(width, height, 0.1), rounded(width - 0.08, height - 0.08, 0.07), GREEN, 0, y);
  rows.forEach(({ turn }, i) => {
    const line = y + height / 2 - PANEL.margin / 2 - (i + 0.5) * PANEL.row, side = turn === 'R' ? 1 : -1; // the arrow on the side it points to
    const text = side * -(PANEL.arrow + PANEL.margin) / 2;
    faces.push(blank(plate(moved(arrow(turn, 0.5), side * (width / 2 - PANEL.margin - PANEL.arrow / 2), line), 2 * LAYER, WHITE)));
    faces.push(lettered(texts[i], text, line, 2 * LAYER, GREEN));
    if (i) faces.push(blank(plate([[-width / 2 + 0.08, line + PANEL.row / 2 - 0.012], [width / 2 - 0.08, line + PANEL.row / 2 - 0.012],
      [width / 2 - 0.08, line + PANEL.row / 2 + 0.012], [-width / 2 + 0.08, line + PANEL.row / 2 + 0.012]], 2 * LAYER, WHITE)));
  });
  // The pole stands to the right of the panel as the traffic sees it, the arms run behind it
  for (const face of faces) face.translate(-arm, 0, 0.14);
  return merged([
    ...faces, blank(tube(0.1, 0.14, y + height / 2 + 0.1, 0, 0, 0, PALE_STEEL, 0.8, 10)), blank(box(0.5, 0.05, 0.5, 0, 0.02, 0, STEEL, 0.8)),
    ...[-0.28, 0.28].map((k) => blank(beam([0, y + k * height, 0], [-arm - width * 0.4, y + k * height, 0], 0.06, 0.05, PALE_STEEL, 0.8)))
  ]);
}

function panelShadow({ rows, arm, width }) {
  const height = rows.length * PANEL.row + PANEL.margin, y = PANEL.clear + height / 2 - DECK;
  const top = y + height / 2;
  return shadowOf([[0.22, top, 0.22, 0, top / 2, 0], [width, height, 0.04, -arm, y, 0.14], [arm, 0.1, 0.1, -arm / 2, y, 0]]);
}

function createFlag({ turn, en, ar }, lettering) {
  const text = lettering.tile('place', ar, en), side = turn === 'R' ? 1 : -1, tip = 0.22;
  const h = FLAG.height / 2 + 0.05, w = (text.width + 0.62) / 2;
  const pointed = (d) => {
    const outline = [[-w + d, -h + d], [w - tip - d * 0.5, -h + d], [w - d * 1.4, 0], [w - tip - d * 0.5, h - d], [-w + d, h - d]];
    return side > 0 ? outline : outline.map(([x, y]) => [-x, y]).reverse();
  };
  const band = [[-0.2, -h + 0.07], [-0.07, -h + 0.07], [0.12, 0], [-0.07, h - 0.07], [-0.2, h - 0.07], [-0.01, 0]]
    .map(([x, y]) => [side * (x + w - tip - 0.03), y]);
  const y = FLAG.low + h, faces = board(pointed(0), pointed(0.035), GREEN, 0, 0);
  faces[2] = blank(plate(pointed(0).map(([x, py]) => [-x, py]).reverse(), 0.02, BACK, true));
  faces.push(blank(plate(side > 0 ? band : [...band].reverse(), 2 * LAYER, WHITE)), lettered(text, -side * 0.2, 0, 2 * LAYER, GREEN));
  for (const face of faces) face.translate(0, y, FRONT);
  return merged([...faces, ...[-0.62, 0.62].map((u) => pole(y + h - 0.05).translate(u * w, 0, 0))]);
}

/** One name plate, read from both sides, along x */
function createNamePlate({ en, ar }, lettering) {
  const numbered = /^(Road|Avenue|Lane|Way) \d/.test(en), color = numbered ? BLUE : GREEN;
  const text = lettering.tile('name', ar, en), w = text.width + 0.12, h = PLATE.height;
  return merged([false, true].flatMap((back) => [
    blank(plate(rounded(w, h, 0.03), 0.045, WHITE, back)), blank(plate(rounded(w - 0.03, h - 0.03, 0.02), 0.045 + LAYER, color, back)),
    lettered(text, 0, 0, 0.045 + 2 * LAYER, color, { back })
  ].map((g, i) => (back && i < 2 ? g.translate(0, 0, -0.09) : g))));
}

/** Puts up `signs` as placeSigns() gives them, in slices (js/slices.js). Returns { group, colliders (one per post) } */
function* drawSigns(scene, signs) {
  const lettering = createLettering();
  // Every text has to be known before the texture can be laid out, and that before the models
  for (const s of signs) {
    for (const { en, ar } of s.rows || (s.kind === 'flag' ? [s] : [])) lettering.tile('place', ar, en);
    for (const { en, ar } of s.plates || []) lettering.tile('name', ar, en);
    if (s.kind === 'speed') lettering.tile('number', '', String(s.value));
  }
  lettering.tile('stop', 'قف', 'STOP');
  yield;
  letterings.set(AREA.id, lettering.draw());
  yield;
  const chunks = createPropChunks('Signs', signMaterial(), { cell: 400, cullDistance: 500 });
  const small = createSmallSigns(lettering), smallShadow = postShadow(2.9, [[0.66, 0.66, 0.03, 0, 2.55, FRONT]]);
  const lowShadow = postShadow(1.4, [[0.6, 0.6, 0.03, 0, 1.15, FRONT]]);
  const namePost = pole(PLATE.low + 2 * PLATE.step), namePostShadow = postShadow(PLATE.low + 2 * PLATE.step, []);
  const names = new Map(), nameShadow = shadowOf([[1.1, PLATE.height, 0.06, 0, 0, 0]]), colliders = [];
  const collide = (x, z, r, height) => colliders.push({ minX: x - r, maxX: x + r, minZ: z - r, maxZ: z + r, minY: 0, maxY: height });
  yield* inSlices(signs, 40, (s) => {
    const yaw = Math.atan2(s.nx, s.nz), { x, z } = s;
    if (s.kind === 'panel') {
      chunks.add(createPanel(s, lettering), x, DECK, z, yaw, panelShadow(s));
      collide(x, z, 0.16, 7);
    } else if (s.kind === 'flag') {
      const low = FLAG.low + FLAG.height / 2;
      chunks.add(createFlag(s, lettering), x, DECK, z, yaw, shadowOf([[s.half * 2, FLAG.height, 0.03, 0, low, FRONT],
        ...[-0.62, 0.62].map((u) => [0.08, low, 0.08, u * s.half, low / 2, 0])]));
      for (const p of s.posts) collide(p.x, p.z, 0.06, 2.8);
    } else if (s.kind === 'names') {
      chunks.add(namePost, x, DECK, z, 0, namePostShadow);
      s.plates.forEach((plateOf, i) => {
        const key = plateOf.ar + plateOf.en;
        if (!names.has(key)) names.set(key, createNamePlate(plateOf, lettering));
        const y = DECK + PLATE.low + PLATE.height / 2 + i * PLATE.step;
        chunks.add(names.get(key), x, y, z, Math.atan2(-plateOf.dz, plateOf.dx), nameShadow);
      });
      collide(x, z, 0.06, 3.2);
    } else {
      chunks.add(small(s.kind, s.value), x, DECK, z, yaw, s.kind === 'keepright' ? lowShadow : smallShadow);
      collide(x, z, 0.06, 3);
    }
  });
  const group = new THREE.Group();
  group.name = 'StreetSigns';
  yield* chunks.build(group);
  scene.add(group);
  return { group, colliders };
}

/** The signs of `network` (see placeSigns), `poles` being the colliders of its signals and `trees` [{ x, z }] */
const buildStreetSigns = (scene, network, obstacles) => finish(layStreetSigns(scene, network, obstacles));
/** The same in slices */
function* layStreetSigns(scene, network, obstacles) {
  const signs = yield* laySigns(network, obstacles);
  yield;
  return { ...(yield* drawSigns(scene, signs)), signs };
}
/** Lets go of the lettering of an area's signs */
const dropLettering = (id) => letterings.drop(id);

export { arabicDigits, buildStreetSigns, layStreetSigns, dropLettering, drawSigns, findRoutes, labelOf, placeSigns, signedPlaces, turnTowards, wayOn };
