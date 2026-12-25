import { perArea } from './bahrain-geodata.js';

// The real shops of the area that is loaded, js/areas/<id>-shops.json, written by tools/build-bahrain-shops.py: Overture
// Maps Foundation, overturemaps.org, places of Meta, Microsoft, Uberall and OpenTravel (CDLA-Permissive-2.0),
// Foursquare (Apache-2.0) and AllThePlaces (CC0-1.0); chosen, shortened and moved to a shop front.

let SHOP_NAMES = []; // [Arabic, English (either may be missing), trade (js/shop-signs.js)]
let SHOP_PLACES = []; // x and z of the middle of each front on its wall in quarter metres, number of its name
perArea((_geo, _area, { shops }) => shops, (made) => {
  SHOP_NAMES = made.names;
  SHOP_PLACES = made.places;
});

export { SHOP_NAMES, SHOP_PLACES };
