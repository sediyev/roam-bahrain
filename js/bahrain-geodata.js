import { AREAS } from './areas-geodata.js';
import { fetchData } from './packed-data.js';
import { finish } from './slices.js';

// The map data of the full-detail areas, one at a time. Of all areas the game only knows what js/areas-geodata.js holds;
// the rest of an area is fetched when the player gets there and let go when another one takes its place.
//
// HOW THE MODULES GET TO KNOW THE AREA. Nobody passes it around: GEO, and everything the modules worked out of it (the
// blocks, roads and kerbs of js/city-config.js and so on), are live bindings, `let` variables whose importers always see
// the present value. A module says with perArea() what it keeps of an area:
//
//     let ROADS = [];
//     perArea((geo, area) => geo.roads.map(...), (made) => { ROADS = made; });
//
// The first function makes it, once for each area that is opened, the second one puts it into the module's variables. Both
// run in the order in which the modules were loaded, so a module may build on those it imports. enterArea() turns all
// bindings to an area that is open, which costs next to nothing: on computers the next area is built in slices while the
// game goes on in this one, and between two slices everything is turned back (js/world.js). closeArea() drops it all.
//
// Whatever is made from these bindings must not be kept in constants of a module, and functions that are called while the
// game runs must not remember them.
//
// GEO, js/areas/<id>.json.gz, written by tools/build-bahrain.py. World frame: metres, x = east, z = south, y up; origin at
// Bab Al Bahrain; -z is true north. No block, road or building reaches out of its area.
//   land: [[outer, ...holes]] (rings are flat x, z, not closed). decks: the same for the road bridges over water, driven on
//   at street level. ground: land, decks and piers as one, cut at the area's edges: where the player and the traffic can go.
//   blocks: [kerb outline, kind, name, paving]: the raised islands between the roads. kind: 'block', 'median' (or
//   traffic island), 'park' or 'pier'. paving: the top face, 0.25 m inside the kerb, as rings without holes.
//   grounds: [kind, ring]: what lies on the blocks behind the sidewalk: 'paved', 'dirt', 'sand', 'grass', 'parking',
//   'service' (driveways), 'pitch', 'cemetery', 'plaza'. Never overlapping, without holes.
//   roads: [name, Arabic name, width, one-way, rank, line] for labels and maps; rank 0 motorway, 1 trunk, 2 primary,
//   3 secondary, 4 tertiary, 5 unclassified, 6 residential, 7 living street. A seventh item, 1: on a flyover or a ramp.
//   roadGraph: nodes (flat x, z), links [from, to, name index, kerb-to-kerb width, lanes, direction, inner points],
//   direction 1 along the link, -1 against it, 0 both ways; lanes 0: a two-way lane too narrow for traffic to pass.
//   signals, crossings, lamps: [x, z], mapped traffic light junctions (at graph nodes), crossings and street lamps.
//   parks: [name, ring]. beaches: [name, outer, ...holes], the beaches at the water, up to the edge of the land.
//   landmarks: as in js/areas-geodata.js.
//   flyovers, and the heights of the links on them: see js/flyovers.js. `decks` above are the low bridges only.
// Once an area is built, only its roadGraph is still there (forgetPlans).

let GEO = null; // the data of the area all bindings are turned to...
let AREA = null; // ...and its entry of AREAS.zones

const FILES = { geo: '.json.gz', buildings: '-buildings.bin.gz', trees: '-trees.bin.gz', shops: '-shops.json' };
const parts = []; // [{ make, use }], in the order the modules were loaded
const open = new Map(); // id -> { area, geo, files, values: Map(part -> what it made), whole: all parts have made theirs }
let here = null; // the open one the bindings are turned to

/**
 * What a module keeps about an area: `make(geo, area, files)` works it out, `use(made)` puts it into the module's variables.
 * `make` may be a generator, if it takes long.
 */
function perArea(make, use) {
  const part = { make, use };
  parts.push(part);
  if (here) use(madeBy(part, here));
}

function madeBy(part, state) {
  if (!state.values.has(part)) state.values.set(part, finish(part.make(state.geo, state.area, state.files)));
  return state.values.get(part);
}

const areaById = (id) => AREAS.zones.find((zone) => zone.id === id) || null;

/** Fetches the files of an area as bytes: a megabyte or so on the way. `onProgress(share)` tells how many of them are there */
async function fetchArea(id, onProgress = () => {}) {
  if (!areaById(id)) throw new Error(`No such area: ${id}`);
  const files = {}, names = Object.keys(FILES);
  let done = 0;
  await Promise.all(names.map(async (name) => {
    files[name] = await fetchData(new URL(`./areas/${id}${FILES[name]}`, import.meta.url));
    onProgress(++done / names.length);
  }));
  return files;
}

const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes));

/** Opens an area from its files, in slices, and leaves all bindings turned to it. (In between, whoever runs this turns them to where they belong.) */
function* openArea(id, files) {
  const state = { area: areaById(id), geo: parse(files.geo), files: { ...files, geo: null, shops: parse(files.shops) }, values: new Map(), whole: false };
  open.set(id, state);
  turnTo(state);
  yield;
  for (const part of parts) {
    let made = part.make(state.geo, state.area, state.files);
    if (typeof made?.next === 'function') made = yield* made;
    state.values.set(part, made);
    part.use(made);
    yield;
  }
  state.whole = true;
}

function turnTo(state) {
  here = state;
  GEO = state.geo;
  AREA = state.area;
  // (modules that were loaded since make theirs now)
  for (const part of parts) if (state.whole || state.values.has(part)) part.use(madeBy(part, state));
}

/** Turns all bindings to an area that is open */
function enterArea(id) {
  const state = open.get(id);
  if (!state) throw new Error(`The area ${id} is not open`);
  if (state !== here) turnTo(state);
}

/** Runs `run` with all bindings turned to the area `id`, if it is open by now, and turns them back */
function withArea(id, run) {
  const before = here;
  if (open.has(id)) enterArea(id);
  try {
    return run();
  } finally {
    if (before && here !== before && open.has(before.area.id)) turnTo(before);
  }
}

// Where no area is: what the bindings are turned to when the last one is closed, so that nothing of it stays in them
const NOWHERE = {
  area: { id: '', name: '', minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
  geo: {
    land: [], decks: [], ground: [], blocks: [], grounds: [], roads: [], roadGraph: { nodes: [], links: [], names: [''] },
    signals: [], crossings: [], lamps: [], parks: [], beaches: [], landmarks: {}
  },
  files: { buildings: null, trees: null, shops: { names: [], places: [] } }, values: new Map(), whole: true
};

/** Lets go of all that is known about an area, also in the modules' variables if they are turned to it */
function closeArea(id) {
  const state = open.get(id);
  open.delete(id);
  if (state && state === here) turnTo(NOWHERE);
}

/**
 * Once an area is built, and all modules are loaded that keep something of it, nobody needs its outlines as they came any
 * more. Its road graph stays, for arrivals and the map's routes.
 */
function forgetPlans(id) {
  const state = open.get(id);
  if (!state) return;
  state.geo = { roadGraph: state.geo.roadGraph };
  state.files = null;
  if (state === here) GEO = state.geo;
}

const isOpen = (id) => open.has(id);

/** Closes everything and opens this area: for the start, the tests and the tools */
async function loadArea(id) {
  const files = await fetchArea(id);
  for (const other of [...open.keys()]) closeArea(other);
  finish(openArea(id, files));
}

// ---------------------------------------------------------------------------------------------------------------------
// The start: the area where the player was last time, as js/main.js notes it, or else the first one
// ---------------------------------------------------------------------------------------------------------------------
const SAVED = 'bahrain-player-state';
/** Where everybody was: { activeMode, entities: { mode: { x, y, z, heading } } }, or null */
function savedPlaces() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED));
    return saved?.version === 1 && saved.entities ? saved : null;
  } catch {
    return null; // storage may be missing or unavailable
  }
}
function startArea() {
  const saved = savedPlaces(), at = saved?.entities[saved.activeMode];
  return (at && AREAS.zones.find((b) => at.x >= b.minX && at.x <= b.maxX && at.z >= b.minZ && at.z <= b.maxZ)) || AREAS.zones[0];
}

await loadArea(startArea().id);

export { AREAS, GEO, AREA, SAVED, perArea, areaById, fetchArea, openArea, enterArea, withArea, closeArea, forgetPlans, isOpen, loadArea, savedPlaces, startArea };
