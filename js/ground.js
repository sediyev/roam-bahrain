import { AREA, SIDEWALK_HEIGHT, blockAt, clampToGround, groundDistance, touching, zoneAt } from './city-config.js';
import { withArea } from './bahrain-geodata.js';
import { countryRoofAt } from './country.js';
import { deckAbove, deckFor } from './flyovers.js';

// How high is the ground at (x, z), and how far does it reach? The one place that knows, for the players, the people who
// fall down in the street and the sound of footsteps. In an area the ground is flat: the roads lie at 0 and the kerb
// islands a kerb higher, but for what an area's own models shape differently, like a beach, a hill or a race track. The
// rest of the country is level too, with roofs to land on.
//
// Over it run the flyovers and bridges (js/flyovers.js). So whoever may be up there says from which height they ask: `y`,
// that of their feet or wheels. A deck at most a step above that is what they stand on, else they are below it. Without a
// `y` the answer is for the ground below.

// The areas that stand complete (js/world.js), with the surfaces their models brought along: id -> [{ height(x, z, y),
// reach(x, z), drivable }]. height: null where the surface has nothing to say; a number wins over the kerb islands and roads
// of the map. reach: how many metres beyond the edge of the mapped ground people may walk. drivable: whether cars and
// bicycles can go wherever it has a height, over water too
const standing = new Map();

/** From now on the ground of this area is there to stand on; `surfaces` as above */
const raiseGround = (id, surfaces = []) => { standing.set(id, surfaces); };
const dropGround = (id) => { standing.delete(id); };

/** The area that stands complete at (x, z), or null: over the country and over areas that are not loaded */
function areaAt(x, z) {
  if (AREA && x >= AREA.minX && x <= AREA.maxX && z >= AREA.minZ && z <= AREA.maxZ) return standing.has(AREA.id) ? AREA : null;
  const zone = zoneAt(x, z);
  return zone && standing.has(zone.id) ? zone : null;
}
/** What `ask(surfaces)` finds with everything turned to the area at (x, z): just over the border of two, both are there (js/travel.js) */
function inArea(x, z, ask) {
  const area = areaAt(x, z), surfaces = standing.get(area?.id) || [];
  return area && area !== AREA ? withArea(area.id, () => ask(surfaces)) : ask(surfaces);
}

function heightHere(x, z, y, surfaces) {
  const deck = deckFor(x, z, y);
  if (deck !== null) return deck;
  for (const surface of surfaces) {
    const h = surface.height(x, z, y);
    if (h !== null) return h;
  }
  return blockAt(x, z) ? SIDEWALK_HEIGHT : 0;
}

// A road may cross a border on a bridge. Until the area beyond takes over it goes on as high as it was
const HIGH = 1.5;
const overBorder = (x, z, y) => y > HIGH && !areaAt(x, z) && AREA && standing.has(AREA.id) && touching(AREA).some(({ axis, at, from, to }) => {
  const across = axis === 'x' ? x : z, along = axis === 'x' ? z : x;
  return Math.abs(across - at) < 60 && along > from && along < to;
});

/** Height of the ground, or of the deck, that people and vehicles at height `y` stand on at (x, z) */
function groundHeight(x, z, y) {
  if (overBorder(x, z, y)) return y;
  return inArea(x, z, (surfaces) => heightHere(x, z, y, surfaces));
}

/** The underside of what passes over somebody at height `y` at (x, z), or Infinity */
const headroomAt = (x, z, y) => inArea(x, z, () => deckAbove(x, z, y));

/** How many metres beyond the edge of the mapped ground people may walk near (x, z): down a beach, for one */
function groundReach(x, z) {
  let reach = 0;
  for (const surface of standing.get(areaAt(x, z)?.id) || []) reach = Math.max(reach, surface.reach?.(x, z) ?? 0);
  return reach;
}

// Is there something to drive on at (x, z) that the map's outlines of the ground do not know: a deck, or a surface?
const onDeck = (x, z, y) => overBorder(x, z, y) || inArea(x, z, () => deckFor(x, z, y) !== null);
const carried = (x, z, y) => onDeck(x, z, y) || inArea(x, z, (surfaces) => surfaces.some((s) => s.drivable && s.height(x, z, y) !== null));
const AROUND = [[1, 0], [0.7, 0.7], [0, 1], [-0.7, 0.7], [-1, 0], [-0.7, -0.7], [0, -1], [0.7, -0.7]];

/**
 * Metres from (x, z) to the edge of what one can stand and drive on at height `y`, less than 0 beyond it: groundDistance()
 * of js/city-config.js with the decks and drivable surfaces. How far it is to the edge of these it tells up to `margin`.
 */
function standingDistance(x, z, y, margin = 1) {
  const d = groundDistance(x, z);
  if (d >= margin) return d;
  if (onDeck(x, z, y)) return margin; // (its parapets keep one on it)
  if (!carried(x, z, y)) return d;
  // On both, half on each of them: ground wherever there is any
  const ok = (r) => AROUND.every(([dx, dz]) => groundDistance(x + dx * r, z + dz * r) >= 0 || carried(x + dx * r, z + dz * r, y));
  if (ok(margin)) return margin;
  let lo = 0, hi = margin;
  for (let k = 0; k < 5; k++) {
    const r = (lo + hi) / 2;
    if (ok(r)) lo = r;
    else hi = r;
  }
  return Math.max(d, lo);
}

/** The nearest place to (x, z) at least `margin` metres from that edge, like clampToGround(): { x, z, moved, nx, nz } */
function clampToStanding(x, z, y, margin = 1) {
  if (standingDistance(x, z, y, margin) >= margin - 1e-6) return { x, z, moved: false, nx: 0, nz: 0 };
  // (whoever has just gone over the edge of a deck or a surface gets back onto it, not to a shore far away)
  for (let r = 0.05; r < margin + 3; r += r < 0.6 ? 0.05 : 0.2) {
    let best = null, most = margin - 0.02;
    for (let k = 0; k < 16; k++) {
      const nx = Math.cos((k * Math.PI) / 8), nz = Math.sin((k * Math.PI) / 8), px = x + nx * r, pz = z + nz * r;
      if (!carried(px, pz, y)) continue;
      const d = standingDistance(px, pz, y, margin);
      if (d > most) { most = d; best = { x: px, z: pz, moved: true, nx, nz }; }
    }
    if (best) return best;
  }
  return clampToGround(x, z, margin);
}

/**
 * Height of the roof over (x, z) where the buildings are plain boxes: in the country and in areas that are not loaded.
 * 0 without one, and in areas that stand complete, whose buildings have colliders
 */
const plainRoofAt = (x, z) => (areaAt(x, z) ? 0 : countryRoofAt(x, z));

export { areaAt, clampToStanding, dropGround, groundHeight, groundReach, headroomAt, plainRoofAt, raiseGround, standingDistance };
