import { AREA, SIDEWALK_HEIGHT, blockAt, zoneAt } from './city-config.js';
import { withArea } from './bahrain-geodata.js';
import { countryRoofAt } from './country.js';

// How high is the ground at (x, z)? The one place that knows, for the players, the people who fall down in the street and
// the sound of footsteps. In an area the ground is flat: the roads lie at 0 and the kerb islands a kerb higher, but for
// what an area's own models shape differently, like a beach. The rest of the country is level too, with roofs to land on.
//
// (For flyovers and hills to come: groundHeight() is asked for a place only, not from which height. Whoever adds a second
// level has to add that here, with a third argument.)

// The areas that stand complete (js/world.js), with the surfaces their models brought along: id -> [{ height(x, z): null
// where it has nothing to say, reach(x, z): how many metres beyond the edge of the mapped ground people may walk }]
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

function heightHere(x, z, surfaces) {
  if (blockAt(x, z)) return SIDEWALK_HEIGHT;
  for (const surface of surfaces) {
    const y = surface.height(x, z);
    if (y !== null) return y;
  }
  return 0;
}

/** Height of the ground people and vehicles stand on at (x, z) */
function groundHeight(x, z) {
  const area = areaAt(x, z), surfaces = standing.get(area?.id) || [];
  // (just over the border of two areas, both are there: js/travel.js)
  return area && area !== AREA ? withArea(area.id, () => heightHere(x, z, surfaces)) : heightHere(x, z, surfaces);
}

/** How many metres beyond the edge of the mapped ground people may walk near (x, z): down a beach, for one */
function groundReach(x, z) {
  let reach = 0;
  for (const surface of standing.get(areaAt(x, z)?.id) || []) reach = Math.max(reach, surface.reach(x, z));
  return reach;
}

/**
 * Height of the roof over (x, z) where the buildings are plain boxes: in the country and in areas that are not loaded.
 * 0 without one, and in areas that stand complete, whose buildings have colliders
 */
const plainRoofAt = (x, z) => (areaAt(x, z) ? 0 : countryRoofAt(x, z));

export { areaAt, dropGround, groundHeight, groundReach, plainRoofAt, raiseGround };
