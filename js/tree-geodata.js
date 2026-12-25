import { perArea } from './bahrain-geodata.js';
import { unpackTrees } from './packed-data.js';

// Where the trees of the area that is loaded stand (js/bahrain-geodata.js), as flat x, z. Written by
// tools/build-bahrain.py. © OpenStreetMap contributors, Microsoft and TomTom (ODbL) via Overture Maps.

let REAL_TREES = new Float32Array(0);
perArea((_geo, _area, { trees }) => (trees ? unpackTrees(trees) : new Float32Array(0)), (made) => { REAL_TREES = made; });

export { REAL_TREES };
