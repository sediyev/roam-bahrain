// Called by tools/build-bahrain.py: packs its buildings and trees into js/building-geodata.* and js/tree-geodata.*
// with the format code of tools/build-osm.mjs.  usage: node tools/pack-bahrain.mjs <input.json> <out dir>
import fs from 'node:fs';
import { buildingModule, canonicalPolygons, packBuildings, packTrees, treeModule, writeModule } from './build-osm.mjs';

const [input, dir] = process.argv.slice(2);
const { credit, buildings, trees } = JSON.parse(fs.readFileSync(input, 'utf8'));
const relabel = (code) => code.replace('tools/build-osm.mjs', 'tools/build-bahrain.py').replace(/^\/\/ ©.*$/m, `// ${credit}`);

const packed = [];
for (const b of buildings) {
  const polygons = canonicalPolygons(b.polygons);
  if (polygons) packed.push({ height: b.height, year: b.year, polygons });
}
const near = (p) => Math.floor(p[0] / 128) * 1e6 + Math.floor(p[1] / 128); // neighbours together: small deltas compress well
packed.sort((a, b) => near(a.polygons[0][0][0]) - near(b.polygons[0][0][0]) || a.polygons[0][0][0][0] - b.polygons[0][0][0][0] || a.polygons[0][0][0][1] - b.polygons[0][0][0][1]);
const points = trees.map(([x, z]) => [Math.round(x * 2), Math.round(z * 2)]).sort((a, b) => near(a) - near(b) || a[0] - b[0] || a[1] - b[1]);

const b = writeModule(dir, 'building-geodata', packBuildings(packed), (asset) => relabel(buildingModule(packed.length, asset, '')));
const t = writeModule(dir, 'tree-geodata', packTrees(points), (asset) => relabel(treeModule(points.length, asset, '')));
console.log(`[pack] ${packed.length} of ${buildings.length} buildings (${b.bytes} bytes), ${points.length} trees (${t.bytes} bytes)`);
