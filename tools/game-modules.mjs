// Loads the game's data modules in Node, for tools and tests: load('building-details.js')
import fs from 'node:fs';
import { registerHooks } from 'node:module';

const js = new URL('../js/', import.meta.url);
// building-details.js takes one constant from the materials, which cannot be loaded without three.js
const kinds = /const WALL_KINDS = (\{[^}]+\});/.exec(fs.readFileSync(new URL('tsl-materials.js', js), 'utf8'))[1];
registerHooks({ resolve: (specifier, context, next) => specifier === './tsl-materials.js'
  ? { url: `data:text/javascript,export const WALL_KINDS = ${kinds}`, shortCircuit: true } : next(specifier, context) });
const remote = globalThis.fetch;
globalThis.fetch = async (url, options) => String(url).startsWith('file:') ? new Response(fs.readFileSync(url)) : remote(url, options);

export const load = (name) => import(new URL(name, js).href);
export const { WALL_KINDS } = await import(`data:text/javascript,export const WALL_KINDS = ${kinds}`);

/** The buildings of the area that is loaded with what streetWalls has to know, and every shop front of them for `pick(b)` (see streetWalls):
 *  { buildings, buildingAt(x, z), fronts(pick): Map of shopKey: { x, z, b, area } } */
export async function shopFronts() {
  const { REAL_BUILDINGS } = await load('building-geodata.js');
  const { GEO } = await load('bahrain-geodata.js');
  const { ROADS, districtOf } = await load('city-config.js');
  const { createStreetIndex, streetWalls, wallKey, shopMiddles } = await load('building-details.js');
  const { polygonContains } = await load('building-collision.js');
  const { shopKey } = await load('shop-signs.js');
  const CELL = 32, cells = new Map();
  for (const b of REAL_BUILDINGS) {
    for (let i = Math.floor(b.minX / CELL); i <= b.maxX / CELL; i++) for (let j = Math.floor(b.minZ / CELL); j <= b.maxZ / CELL; j++) {
      const key = i + ',' + j;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(b);
    }
  }
  const buildingAt = (x, z) => (cells.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL)) || [])
    .find((b) => b.polygons.some((p) => polygonContains(p, x, z)));
  const faced = createStreetIndex(GEO.roadGraph, ROADS);
  const fronts = (pick) => {
    const found = new Map();
    for (const b of REAL_BUILDINGS) {
      const walls = streetWalls(b, { faced, district: districtOf(b.cx, b.cz), pick: pick(b), builtAt: (x, z) => !!buildingAt(x, z) });
      for (const { outer } of b.polygons) outer.forEach((a, i) => {
        const c = outer[(i + 1) % outer.length], wall = walls.get(wallKey(a.x, a.z, c.x, c.z));
        if (wall?.kind !== WALL_KINDS.shop) return;
        for (const p of shopMiddles(a, c, Math.hypot(c.x - a.x, c.z - a.z))) found.set(shopKey(p.x, p.z), { ...p, b, area: wall.area });
      });
    }
    return found;
  };
  return { buildings: REAL_BUILDINGS, buildingAt, fronts };
}
