import { perArea } from './bahrain-geodata.js';
import { unpackBuildings } from './packed-data.js';

// The buildings of the area that is loaded (js/bahrain-geodata.js): footprints with a height and a look, see
// unpackBuildings(). Written by tools/build-bahrain.py. © OpenStreetMap contributors, Microsoft and TomTom (ODbL) via Overture
// Maps; heights based on GlobalBuildingAtlas, TU Munich (CC BY-NC 4.0).

let REAL_BUILDINGS = [];
perArea((_geo, _area, { buildings }) => (buildings ? unpackBuildings(buildings) : []), (made) => { REAL_BUILDINGS = made; });

export { REAL_BUILDINGS };
