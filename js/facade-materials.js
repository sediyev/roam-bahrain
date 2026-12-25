import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  float,
  int,
  vec2,
  vec3,
  vec4,
  mat4,
  color,
  attribute,
  varying,
  uniformArray,
  renderGroup,
  positionWorld,
  cameraPosition,
  cameraViewMatrix,
  sin,
  abs,
  floor,
  fract,
  mod,
  min,
  max,
  clamp,
  mix,
  step,
  smoothstep,
  dot,
  length,
  normalize,
  pow,
  sign,
  sqrt,
  fwidth
} from 'three/tsl';
import { STYLES, STYLE, WALL_TINTS, GLASS_TINTS } from './building-styles.js';
import { mulberry32 } from './random.js';
import {
  WALL_KINDS,
  cityUniforms,
  hash2D,
  noise2D,
  tableNoise,
  tableNoiseFiltered,
  tableCell,
  filteredPulse,
  boxCoverage,
  distantWindowLight,
  bumpNormal,
  canyonSkyAONode,
  facadeWorldNormal,
  facadeAlongZ
} from './tsl-materials.js';

// The walls and roofs of all buildings: one material for the rendered ones, one for the curtain walls. What tells the
// buildings apart is data: a colour, storeys and bays fitted to each of them, and one of the designs below.

// ---------------------------------------------------------------------------------------------------------------------
// Designs
// ---------------------------------------------------------------------------------------------------------------------

// The openings are [half width, sill, head, depth of the reveal] in metres above the floor; WIDE runs along the whole
// wall and TALL through all storeys.
const WIDE = 9, TALL = 90;
const SECOND = { glass: 0, wall: 1, rails: 2, arcade: 3 };
const ENTRANCE = { none: 0, door: 1, lobby: 2 };

// Everything a design can say, with its defaults. `bay` (a range), `storey` and `parapet` (m) are aims that facadeOf fits
// to the building, the rest goes to the shader.
const DESIGN = {
  bay: [3.4, 4.2], storey: 3.4, parapet: 0.9,
  window: [0.6, 0.95, 2.15, 0.25],
  // The column in the middle of a wall and every `every`th from there, up to `span` columns off and `storeys` storeys
  // up, has these openings instead: balconies (with a parapet `wall` or `rails`), an arcade or strips of glass
  second: [1.3, 0, 2.6, 1.2], every: 0, span: 99, storeys: 99, secondKind: SECOND.wall,
  rise: 0, pointed: 0, // of the arch over the windows (m)
  surround: 0, surroundTone: 0, // width of the raised plaster frame (m); tones: -1 dark to 1 white
  band: 0, bandTone: 0, // height of the string course at each floor (m)
  wear: 0.15, // stains, patches and cracks
  joint: 0, // panels as wide as a bay, with joints
  shutters: 0, grilles: 0, small: 0, blankSides: 0.3, // shares: of the windows with shutters and bars, of the columns with
  // the small high windows of bathrooms, and of the columns of side walls without any
  lit: 0.26, warm: 0.5, glass: 0, frame: 0.6, // glass: -1 blue to 1 bronze; frame: brightness of the aluminium
  entrance: ENTRANCE.door, panes: 2, hood: 0, sill: 0.06, // projections of the ledge over the windows and the sill (m)
  beams: 0, // projecting timber ends under the parapet (m)
  screens: 0, // height of the pierced plaster panels over the windows (m)
  pipes: 0 // downpipes and cables: share of the walls with them
};
const DESIGNS = [];
const BY_STYLE = STYLES.map(() => []);
function design(style, weight, values) {
  BY_STYLE[STYLE[style]].push({ index: DESIGNS.length, weight });
  DESIGNS.push({ ...DESIGN, ...values });
}

design('villa', 3, { window: [0.6, 0.95, 2.15, 0.28], grilles: 0.5, small: 0.2 });
design('villa', 3, { window: [0.55, 0.85, 2.35, 0.3], rise: 0.55, surround: 0.14, surroundTone: 0.5, grilles: 0.3, small: 0.15 });
design('villa', 2, { bay: [3.8, 4.8], window: [0.7, 0.8, 2.3, 0.3], rise: 0.16, surround: 0.16, surroundTone: -0.35,
  band: 0.28, bandTone: -0.35, grilles: 0.4 });
design('villa', 2, { bay: [2.6, 3.2], window: [0.32, 0.55, 2.45, 0.32], panes: 1, band: 0.18, bandTone: 0.5 });
design('villa', 2, { bay: [4, 5], window: [0.95, 0.9, 2.2, 0.2], every: 3, second: [1.5, 0, 2.7, 1.3], glass: -0.5, small: 0.2 });

const OLD = { storey: 3.2, wear: 0.8, pipes: 0.6, small: 0.12 };
design('old', 4, { ...OLD, bay: [2.8, 3.4], window: [0.48, 0.8, 2.15, 0.2], shutters: 0.85, wear: 0.9 });
design('old', 4, { ...OLD, bay: [3, 3.8], storey: 3.1, window: [0.72, 0.9, 2.1, 0.14], hood: 0.45, grilles: 0.4,
  pipes: 0.8 });
design('old', 2, { ...OLD, bay: [2.8, 3.4], storey: 3.4, window: [0.5, 0.7, 2.2, 0.25], surround: 0.1, surroundTone: 0.5,
  shutters: 0.5, wear: 0.6, screens: 0.42, small: 0 });
design('old', 2, { ...OLD, bay: [3, 3.6], window: [0.55, 0.85, 2.15, 0.16], every: 2, second: [1.25, 0, 2.6, 0.95],
  secondKind: SECOND.rails, shutters: 0.3 });
design('old', 0.6, { ...OLD, bay: [2.4, 2.9], storey: 3.4, window: [0.6, 0.35, 2.6, 0.35], rise: 0.6, wear: 0.4, panes: 1,
  glass: 0.6, beams: 0.4, small: 0 });

design('flats', 3, { bay: [3.2, 3.8], storey: 3.2, window: [0.8, 0.95, 2.2, 0.12], every: 3, second: [1.35, 0, 2.7, 1.25],
  band: 0.3, bandTone: 0.45, wear: 0.3, blankSides: 0.35, small: 0.2, pipes: 0.4 });
design('flats', 3, { bay: [3.1, 3.6], storey: 3.2, window: [0.75, 0.95, 2.15, 0.12], every: 2, second: [1.3, 0, 2.75, 1.15],
  secondKind: SECOND.rails, wear: 0.35, blankSides: 0.35, small: 0.1, pipes: 0.4 });
design('flats', 2, { bay: [2.8, 3.3], storey: 3.1, window: [0.7, 0.9, 2.15, 0.1], hood: 0.35, wear: 0.5,
  blankSides: 0.4, small: 0.25, pipes: 0.7 });
design('flats', 2, { bay: [3.4, 4], storey: 3.2, window: [1.05, 0.9, 2.25, 0.18], band: 0.36, bandTone: -0.3, every: 4,
  second: [0.55, TALL, TALL, 0.15], secondKind: SECOND.glass, glass: -0.6 });

const OFFICE = { storey: 3.6, entrance: ENTRANCE.lobby, wear: 0.2, sill: 0, lit: 0.16, warm: 0.3, frame: 0.3, blankSides: 0 };
design('office', 3, { ...OFFICE, bay: [3, 3.6], window: [1.25, 0.75, 2.85, 0.65], glass: 0.8 });
design('office', 3, { ...OFFICE, bay: [3, 3.6], window: [WIDE, 0.95, 2.7, 0.18], panes: 3, joint: 0.02, glass: 0.4 });
design('office', 2, { ...OFFICE, bay: [2, 2.4], window: [0.6, 0.85, 2.35, 0.35], panes: 1, joint: 0.02, glass: -0.2 });
design('office', 2, { ...OFFICE, bay: [1.5, 1.8], window: [0.52, 0.2, 3.1, 0.5], panes: 1, glass: -0.7 });
design('office', 1, { ...OFFICE, bay: [3, 3.4], window: [1.1, 0.5, 3.05, 0.5], rise: 0.5, glass: 0.7 });

const TOWER = { storey: 3.4, entrance: ENTRANCE.lobby, wear: 0.1, sill: 0, lit: 0.28, blankSides: 0.1, frame: 0.7 };
design('tower', 3, { ...TOWER, bay: [3.2, 3.8], window: [0.85, 0.7, 2.5, 0.14], every: 3, second: [1.5, TALL, TALL, 0.2],
  secondKind: SECOND.glass, glass: -0.8, joint: 0.015 });
design('tower', 3, { ...TOWER, bay: [3.4, 4], window: [1.1, 0.6, 2.6, 0.14], every: 2, second: [1.5, 0, 2.9, 1.4],
  secondKind: SECOND.rails, glass: -0.4 });
design('tower', 2, { ...TOWER, bay: [3.2, 3.6], window: [WIDE, 0.9, 2.65, 0.15], panes: 3, glass: -0.7, band: 0.16, bandTone: 0.6 });
design('tower', 2, { ...TOWER, bay: [3, 3.5], window: [0.9, 0.7, 2.5, 0.4], every: 4, second: [1.3, 0, 2.8, 1.3], glass: 0.2 });

const HALL = { storey: 5.5, entrance: ENTRANCE.none, wear: 0.15, lit: 0.05, warm: 0.4, blankSides: 1, joint: 0.03, band: 0.7,
  bandTone: 0.3, parapet: 1.1 };
design('hall', 3, { ...HALL, bay: [4.6, 5.6], window: [0.8, 1.2, 3.4, 0.35], rise: 0.12, every: 1, span: 2, storeys: 0,
  second: [1.8, 0, 4.4, 1.6], secondKind: SECOND.arcade, glass: 0.7 });
design('hall', 1, { ...HALL, bay: [5, 6], window: [1.9, 3.2, 4.2, 0.2], panes: 4, blankSides: 0.5 });

design('mosque', 1, { bay: [3.8, 4.6], storey: 12, parapet: 0.7, window: [0.55, 1.2, 4.9, 0.4], rise: 0.9, pointed: 1,
  surround: 0.22, surroundTone: 0.35, wear: 0.1, blankSides: 0, lit: 0.8, warm: 1, glass: 0.8, panes: 3, sill: 0, grilles: 1 });

// The curtain walls have rows of their own in place of the first two: { mullion, transom: half their widths, spandrel:
// height of the opaque strip at each floor, solid: 0 dark glass, 1 a panel, trim: brightness of frames and panels,
// edge: width of the solid piers at the ends of a wall (m) }
const curtain = ({ mullion = 0.03, transom = 0.03, spandrel = 0.9, solid = 0, trim = 0.35, edge = 0, ...values }) => ({
  storey: 4, parapet: 1, entrance: ENTRANCE.lobby, bay: [1.4, 1.8], lit: 0.18, warm: 0.3,
  window: [mullion, transom, spandrel, solid], second: [trim, edge, 0, 0], ...values });
design('glass', 3, curtain({}));
design('glass', 2, curtain({ bay: [1.5, 1.9], mullion: 0.05, transom: 0.09, spandrel: 0.6, trim: 0.75 }));
design('glass', 2, curtain({ edge: 1.6, solid: 0, trim: 0.85, spandrel: 1.1 }));
design('dark', 2, curtain({ bay: [1.3, 1.6], trim: 0.16 }));
design('dark', 1, curtain({ bay: [1.5, 1.8], mullion: 0.07, transom: 0.02, trim: 0.3, spandrel: 1.1 }));
design('silver', 3, curtain({ spandrel: 1.35, solid: 1, trim: 0.8 }));
design('silver', 2, curtain({ spandrel: 1.0, solid: 1, trim: 0.62, edge: 1.4, bay: [1.6, 2] }));
design('silver', 2, curtain({ spandrel: 0.55, solid: 1, trim: 0.85, mullion: 0.12, bay: [1.5, 1.8] }));

const ROWS = 9;
const designRows = DESIGNS.flatMap((d) => [
  d.window,
  d.second,
  [d.rise, d.pointed, d.surround, d.surroundTone],
  [d.every, d.span, d.storeys, d.secondKind],
  [d.band, d.bandTone, d.wear, d.joint],
  [d.shutters, d.grilles, d.small, d.blankSides],
  [d.lit, d.warm, d.glass, d.frame],
  [d.entrance, d.panes, d.hood, d.sill],
  [d.beams, d.screens, d.pipes, 0]
]).map((row) => new THREE.Vector4(...row));

const CURTAIN_STYLES = new Set([STYLE.glass, STYLE.dark, STYLE.silver]);
const isCurtainWall = (style) => CURTAIN_STYLES.has(style);
const PAVEMENT = 0.22;

/**
 * How building b is built, for its walls and for all that is hung on them or stands on its roof (building-details.js):
 *   paint: THREE.Color, the final colour of its walls (of the glass, for curtain walls: isCurtainWall)
 *   ground: world height of the top of its ground floor, where the first storey above starts
 *   storey: height of each storey above that (m); whole ones fill the building up to the parapet
 *   parapet: height of the solid wall over the last storey (m); the wall ends at world height b.height + 0.22
 *   bay: width its window bays aim at (m); a wall has baysAlong(its width, bay) of them, all as wide, with the window in
 *     the middle of each
 *   design: index into DESIGNS
 * `seed` tells it from its neighbours of the same style.
 */
function facadeOf(b, seed) {
  const rand = mulberry32(seed ^ 0x4641434a);
  const choices = BY_STYLE[b.style].length ? BY_STYLE[b.style] : BY_STYLE[STYLE.flats];
  let pick = rand() * choices.reduce((n, c) => n + c.weight, 0);
  const { index } = choices.find((c) => (pick -= c.weight) <= 0) ?? choices[0];
  const d = DESIGNS[index];
  const parapet = Math.min(d.parapet * (0.75 + rand() * 0.5), b.height * 0.1);
  const walls = b.height - parapet;
  const wanted = d.storey * (0.94 + rand() * 0.14);
  const storeys = Math.max(1, Math.round(walls / wanted));
  // Lobbies and shops are a little higher than the storeys above them
  const storey = storeys === 1 ? walls : walls / (storeys + (d.entrance === ENTRANCE.lobby ? 0.3 : 0.1));
  const ground = storeys === 1 ? walls : walls - storey * (storeys - 1);
  const tint = new THREE.Color((isCurtainWall(b.style) ? GLASS_TINTS : WALL_TINTS)[b.tint] ?? WALL_TINTS[0]);
  const shade = 0.94 + rand() * 0.1, warmth = (rand() - 0.5) * 0.05;
  const paint = new THREE.Color().setRGB(Math.min(tint.r * shade * (1 + warmth), 1), Math.min(tint.g * shade, 1),
    Math.min(tint.b * shade * (1 - warmth), 1));
  return { design: index, paint, ground: ground + PAVEMENT, storey, parapet,
    bay: d.bay[0] + rand() * (d.bay[1] - d.bay[0]) };
}

// Bays along a wall of this width (m): whole ones, none on walls too narrow for a window
const baysAlong = (width, bay) => width < Math.min(1.9, bay * 0.75) ? 0 : Math.max(1, Math.round(width / bay));

/**
 * The buildings by facade material, as createBuildingFootprints takes them. Landmarks are left out: they have models of
 * their own (landmarks.js). `records`: REAL_BUILDINGS entries with their `seed` and `facade` (facadeOf).
 */
function facadeBuckets(records, getNeighbours, materials = [createRenderedWallMaterial(), createCurtainWallMaterial()]) {
  const [rendered, curtain] = materials.map((material) => ({ material, records: [] }));
  rendered.getNeighbours = getNeighbours;
  for (const r of records) {
    if (r.style === STYLE.landmark) continue;
    (isCurtainWall(r.style) ? curtain : rendered).records.push(r);
  }
  return [rendered, curtain];
}

// ---------------------------------------------------------------------------------------------------------------------
// The wall under a pixel
// ---------------------------------------------------------------------------------------------------------------------

const constant = (node, name) => varying(node, name)
  .setInterpolation(THREE.InterpolationSamplingType.FLAT, THREE.InterpolationSamplingMode.EITHER);
const band = (x, a, b, w) => boxCoverage(x, a, b, w.mul(0.5));
const not = (a) => float(1).sub(a);
const fading = (a, b, x) => not(smoothstep(a, b, x)); // from 1 at a to 0 at b

// The view ray and the light in the frame of the wall: metres along the wall and up for every metre into it. Painted
// recesses shift by the one and are lit through their opening by the other.
function wallRays() {
  const rayWorld = normalize(positionWorld.sub(cameraPosition)).toVar();
  const tSign = mix(sign(facadeWorldNormal.z).negate(), sign(facadeWorldNormal.x), facadeAlongZ);
  const tangent = vec3(facadeWorldNormal.z.negate(), 0.0, facadeWorldNormal.x).mul(tSign).toVar();
  const dirX = dot(rayWorld, tangent).toVar();
  const dirY = rayWorld.y.toVar();
  const dirZ = max(abs(dot(rayWorld, facadeWorldNormal)), 0.05).toVar();
  const sun = cityUniforms.uSkySunDir;
  const facing = max(dot(sun, facadeWorldNormal), 0.06);
  return {
    tangent, dirZ,
    view: clamp(vec2(dirX, dirY).div(dirZ), -7, 7).toVar(),
    sun: clamp(vec2(dot(sun, tangent), sun.y).div(facing), -9, 9).toVar()
  };
}

// The building, storey and bay a pixel lies in, from the attributes of createBuildingFootprints
function wallCell() {
  const box = constant(attribute('box', 'vec4'), 'vFacadeBox'); // width, height, height above the neighbour's roof, seed + tone
  const grid = constant(attribute('facadeGrid', 'vec4'), 'vFacadeGrid'); // bays, top of the ground floor, storey, parapet
  const paint = constant(attribute('facadePaint', 'vec4'), 'vFacadePaint'); // square root of the colour, design
  const wall = attribute('facadeWall', 'vec3'); // 0..1 along the wall, metres below its top, WALL_KINDS
  const width = box.x, bays = grid.x, ground = grid.y;
  const s = wall.x.mul(width).toVar(), y = positionWorld.y.toVar();
  const bay = width.div(max(bays, 1)).toVar();
  const u = s.div(bay).toVar();
  const column = clamp(floor(u), 0, max(bays, 1).sub(1)).toVar();
  const upper = step(ground, y);
  const level = floor(y.sub(ground).div(grid.z)).add(1).mul(upper).toVar(); // 0: ground floor
  const floorY = mix(float(PAVEMENT), ground.add(level.sub(1).mul(grid.z)), upper);
  const storey = mix(ground.sub(PAVEMENT), grid.z, upper).toVar();
  return {
    s, y, width, bay, bays, u, column, level, storey, ground,
    p: vec2(u.sub(column).sub(0.5).mul(bay), y.sub(floorY)).toVar(), // metres from the middle of the bay, above the floor
    exposed: box.z, fromTop: wall.y.toVar(), parapet: grid.w, kind: wall.z.toVar(),
    fw: max(vec2(fwidth(s), fwidth(y)), 0.0005).toVar(), // metres per pixel
    seed: floor(box.w).toVar(), paint: paint.xyz.mul(paint.xyz).toVar(),
    index: int(paint.w.mul(255).add(0.5))
  };
}

// A box on the wall, from `lo` to `hi` (metres along and up it) and `out` metres thick, met by rays of this slope: x: how
// much of the pixel it hides (or shades, along the light), y: how far out the ray first meets it, 1 on its front face
const boxOnWall = Fn(([q, lo, hi, out, slope, px]) => {
  const step1 = vec2(slope).mul(out).toVar();
  step1.assign(mix(step1, vec2(0.0001), step(abs(step1), vec2(0.0001))));
  const a = vec2(q).sub(lo).div(step1).toVar(), b = vec2(q).sub(hi).div(step1).toVar();
  const from = max(max(min(a.x, b.x), min(a.y, b.y)), 0).toVar(), to = min(min(max(a.x, b.x), max(a.y, b.y)), 1).toVar();
  // Rays nearly square to the wall: the front face's own edges
  const edge = min(min(q.x.sub(lo.x), hi.x.sub(q.x)), min(q.y.sub(lo.y), hi.y.sub(q.y))).toVar();
  const depth = to.sub(from).mul(length(step1)).toVar();
  return vec2(clamp(max(edge, depth).div(px).add(0.5), 0, 1).mul(step(max(edge.negate(), from.sub(to)), px)), to);
});

// The colour `tone` (-1 dark to 1 white) away from the paint
const toned = (paint, tone) => mix(paint, mix(paint.mul(0.42), color(0xf4f1ea), step(0, tone)), abs(tone));

/**
 * The room behind a window, seen through it at `at` (metres from the middle of the bay, above the floor): a plain box as
 * wide as the bay with a tiled floor, a ceiling light and a door in the back wall, and the curtains just inside the
 * glass, drawn at about half the windows. `dice`: four random numbers of the window. Returns its colour, and how
 * brightly that shines when the light is on (below 0.5: curtain).
 */
const roomBehind = Fn(([atIn, viewIn, halfIn, storeyIn, openIn, dice]) => {
  const at = vec2(atIn).toVar(), view = vec2(viewIn).toVar(), half = float(halfIn).toVar();
  const high = float(storeyIn).sub(0.35).toVar(), deep = float(4.2);
  const tx = half.sub(at.x.mul(sign(view.x))).div(max(abs(view.x), 0.001)).toVar();
  const ty = mix(at.y, high.sub(at.y), step(0, view.y)).max(0).div(max(abs(view.y), 0.001)).toVar();
  const t = min(min(tx, ty), deep).max(0).toVar();
  const hit = at.add(view.mul(t)).toVar();
  const onBack = step(deep, min(tx, ty)).toVar();
  const onFlat = step(ty, tx).mul(not(onBack)).toVar();
  const up = step(0, view.y);
  const lamp = band(hit.x, -0.65, 0.65, float(0.1)).mul(band(t, 1.7, 2.0, float(0.08))).mul(onFlat).mul(up);
  const paint = mix(color(0xd9d0bd), color(0xb9c3c2), step(0.6, dice.z));
  const door = band(hit.x.sub(dice.x.sub(0.5).mul(half)), -0.45, 0.45, float(0.03)).mul(step(hit.y, 2.1)).mul(onBack);
  const tiles = mix(color(0xa89c88), color(0x8d8a83), step(0.5, dice.y));
  const shell = mix(mix(paint, color(0x5d4836), door), mix(tiles, color(0xe6e2d8), up), onFlat);
  const depth = t.div(deep).toVar();
  const room = shell.mul(mix(1.0, 0.5, depth)).mul(mix(0.72, 1.0, smoothstep(0.0, 0.5, min(tx, ty).sub(t).add(hit.y.min(0.5)))));
  // Curtains or a blind: drawn all the way at the higher rolls, else gathered at both sides
  const drawn = smoothstep(0.42, 0.62, dice.w);
  const gathered = float(openIn).mul(mix(0.94, 0.72, dice.w)).toVar();
  const curtain = max(drawn, step(gathered, abs(at.x))).toVar();
  const fold = sin(at.x.mul(34)).mul(0.09).add(0.94);
  const cloth = mix(mix(color(0xcfc6b2), color(0x9a7f62), step(0.45, dice.z)), color(0x8b98a0), step(0.78, dice.z)).mul(fold);
  return vec4(mix(room, cloth, curtain), mix(lamp.mul(5).add(1), 0.42, curtain));
});

// The light in a window: warm bulbs or the cool white of fluorescent tubes
const lampColor = (warm, dice) => mix(color(0xdce9ff), color(0xffcf8e), step(dice, warm));

// Window glass with its film: what stands behind it, darkened, under the reflection of the sky and the street
function glazing(film, behind, dice, rays) {
  const lean = dice.xy.sub(0.5).mul(0.05);
  const normal = normalize(facadeWorldNormal.add(rays.tangent.mul(lean.x)).add(vec3(0, lean.y, 0)));
  const view = normalize(cameraPosition.sub(positionWorld));
  const facing = abs(dot(view, normal)).toVar();
  const up = normal.y.mul(facing).mul(2).sub(view.y);
  const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, smoothstep(0.05, 0.75, up));
  // Houses across the street and the pale ground under them, as bright as the sky lets them be
  const street = cityUniforms.uSkyHorizonColor.mul(mix(color(0xb8a487), color(0x8b7d6b), step(0.5, dice.z)));
  const reflection = mix(street, sky, smoothstep(-0.12, 0.16, up.add(dice.w.sub(0.5).mul(0.2))));
  const fresnel = pow(not(facing), 2.4).mul(0.72).add(0.13);
  return mix(mix(film, behind, 0.34), reflection, fresnel);
}

/**
 * Rendered walls, and the screed on the roofs behind them: villas, the old town, flats, offices, towers, halls and
 * mosques, by the design in facadePaint. A bay of a storey has one opening, a real recess: the ray goes on behind the
 * wall to its sides or to the window, door or balcony at the back, and only the sun that comes in through the opening
 * lights them. Ledges cast their shadows down the wall in the same way. One branch works out all outputs at once.
 */
let _renderedWall = null;
function createRenderedWallMaterial() {
  if (_renderedWall) return _renderedWall;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 0.9 });
  const table = uniformArray(designRows, 'vec4').setGroup(renderGroup);
  const cell = wallCell();
  const { s, y, bay, bays, u, column, level, storey, ground, p, exposed, fromTop, parapet, kind, fw, seed, paint, index } = cell;
  const isRoof = step(0.75, abs(facadeWorldNormal.y));
  const rays = wallRays();
  const row = (k) => table.element(index.mul(ROWS).add(k)).toVar();
  const plane = vec2(s, y);
  const grain = { x: plane.dFdx().mul(7).toVar(), z: plane.dFdy().mul(7).toVar() };
  const groundFootprint = fwidth(positionWorld.xz).toVar();

  const surface = Fn(() => {
    // Colour and relief; emission and roughness; share of the sun it gets, and the normal along and up the wall
    const out = mat4(vec4(1, 1, 1, 0), vec4(0, 0, 0, 0.92), vec4(1, 0, 0, 0), vec4(0)).toVar();
    const house = fract(seed.mul(vec4(0.6180, 0.7549, 0.5698, 0.4503))).toVar(); // four random numbers of the building
    If(isRoof.greaterThan(0.5), () => {
      // Cement screed or pale tiles, dusty, with the rings of dried puddles; no two roofs the same shade
      const at = positionWorld.xz;
      const px = max(groundFootprint.x, groundFootprint.y);
      const dust = tableNoise(at.mul(0.16).add(house.x.mul(91)));
      const fine = tableNoise(at.mul(1.1)).x;
      const screed = mix(mix(color(0xb9b3a6), color(0xd6cebd), house.y), mix(color(0x9d9b96), paint, 0.35), step(0.72, house.z));
      const puddle = fading(0.02, 0.10, abs(dust.y.sub(0.68))).mul(0.10).add(smoothstep(0.68, 0.76, dust.y).mul(0.07));
      const slab = mix(float(1.5), float(4), step(0.4, house.w));
      const w = px.div(slab);
      const joints = max(filteredPulse(at.x.div(slab), 0, 0.012, w), filteredPulse(at.y.div(slab), 0, 0.012, w));
      const tone = dust.x.sub(0.5).mul(0.20).add(fine.sub(0.5).mul(0.07)).add(1).sub(puddle).sub(joints.mul(0.16));
      out.element(0).assign(vec4(screed.mul(tone), 0));
      out.element(1).assign(vec4(0, 0, 0, 0.95));
    }).Else(() => {
      const window = row(0), second = row(1), shape = row(2), pattern = row(3), skin = row(4), extras = row(5);
      const light = row(6), entry = row(7), more = row(8);
      const street = step(kind, WALL_KINDS.front + 0.5), party = step(WALL_KINDS.lotLine - 0.5, kind);
      const front = street.mul(step(WALL_KINDS.shop + 0.5, kind)), downstairs = step(level, 0.5);
      const px = max(fw.x, fw.y).toVar();
      // Bays a few pixels wide settle to the mean of the wall and its windows
      const far = smoothstep(0.22, 0.6, max(fw.x.div(bay), fw.y.div(storey))).toVar();
      const wallId = seed.add(floor(cell.width.mul(3.7))).toVar();
      const dice = tableCell(vec2(column.add(wallId), level.add(seed.mul(1.7)).floor())).toVar(); // of this window
      const columnDice = tableCell(vec2(column.add(wallId), seed.mul(2.3).floor().add(77))).toVar(); // of its column

      // --- The opening of this bay -------------------------------------------------------------------------------
      const middle = floor(bays.sub(1).mul(0.5));
      const off = column.sub(middle).toVar();
      const secondKind = pattern.w;
      const isBalcony = step(0.5, secondKind).mul(step(secondKind, 2.5)), isArcade = step(2.5, secondKind);
      const isSecond = step(0.5, pattern.x).mul(step(mod(off.add(pattern.x.mul(60)), max(pattern.x, 1)), 0.5))
        .mul(step(abs(off), pattern.y.add(0.5))).mul(step(level, pattern.z.add(0.5)))
        .mul(max(street, step(secondKind, 0.5))).mul(not(downstairs.mul(isBalcony))).toVar();
      // Stairs light one column of the side walls of balconied blocks
      const isStairs = isBalcony.mul(not(street)).mul(step(abs(off), 0.5)).mul(step(2.5, bays)).toVar();
      const isDoor = front.mul(downstairs).mul(step(abs(entry.x.sub(ENTRANCE.door)), 0.5))
        .mul(step(abs(column.sub(floor(house.w.mul(bays)))), 0.5)).toVar();
      const isLobby = front.mul(downstairs).mul(step(ENTRANCE.lobby - 0.5, entry.x)).toVar();
      // Roller shutters of garages, workshops and stores
      const isRoller = front.mul(downstairs).mul(step(columnDice.z, more.z.mul(0.45).add(0.05))).mul(step(2.75, bay))
        .mul(step(abs(entry.x.sub(ENTRANCE.door)), 0.5)).mul(not(isDoor)).mul(step(skin.w, 0.001)).toVar();
      const lobby = vec4(bay.mul(0.5).sub(0.28), 0, storey.sub(0.8), 0.6);
      const isSmall = step(columnDice.y, extras.z).mul(not(max(isSecond, isStairs)));
      const hole = window.toVar();
      const doorway = vec4(mix(0.55, 0.85, step(0.5, house.x)), 0, 2.35, 0.3);
      for (const [is, opening] of [[isSmall, vec4(0.32, 1.45, 2.1, 0.16)], [isSecond, second],
        [isStairs, vec4(0.34, 0.5, storey.sub(0.35), 0.14)], [isLobby, lobby], [isDoor, doorway],
        [isRoller, vec4(1.25, 0, 2.6, 0.12)]]) hole.assign(mix(hole, opening, is));
      const wide = step(WIDE - 0.5, hole.x).toVar(), tall = step(TALL - 0.5, hole.z).toVar();
      const halfW = mix(min(hole.x, bay.mul(0.5).sub(0.14)), float(60), wide).toVar();
      // (doors go on below the pavement, or their sunny thresholds would glitter)
      const low = mix(hole.y, float(-60), max(tall, max(isLobby, max(isDoor, isRoller)))).toVar();
      const high = mix(min(hole.z, storey.sub(0.24)), float(60), tall).toVar();
      const deep = hole.w.toVar();
      const plainTop = max(max(isLobby, max(isSmall, isRoller)), max(isStairs, isSecond.mul(isBalcony)));
      const rise = mix(min(shape.x, halfW.mul(1.6)), min(halfW, 0.9), isSecond.mul(isArcade)).mul(not(plainTop)).toVar();
      const has = step(0.5, bays).mul(not(party)).mul(step(parapet, fromTop))
        .mul(max(street, mix(step(extras.w, columnDice.x), not(extras.w), far))).mul(step(0.3, halfW)).toVar();
      // Height of the opening `x` metres from its middle: under a round, flat or pointed arch
      const archTop = (x) => {
        const t = min(abs(x).div(halfW), 1).toVar();
        const round = not(sqrt(max(not(t.mul(t)), 0)));
        const pointed = not(sqrt(max(float(4).sub(t.add(1).mul(t.add(1))), 0)).div(1.732));
        return high.sub(rise.mul(mix(round, pointed, shape.y)));
      };
      const inside = (q, grow = 0) => band(q.x, halfW.negate().sub(grow), halfW.add(grow), fw.x)
        .mul(band(q.y, low, archTop(q.x).add(grow), fw.y));
      const top = archTop(p.x).toVar();
      const mean = min(halfW.mul(2).div(bay), 1).mul(min(high.sub(max(low, 0)).div(storey), 1));
      const share = mix(inside(p), mean, far).mul(has).toVar();

      // --- The wall ----------------------------------------------------------------------------------------------
      const stains = tableNoise(vec2(s.mul(0.23).add(seed.mul(3.1)), y.mul(0.23).add(seed))).toVar();
      const streaks = tableNoise(vec2(s.mul(1.9).add(seed), y.mul(0.11))).toVar();
      const wear = skin.z.mul(mix(0.35, 1.0, house.z)).toVar(), columnless = fract(wallId.mul(0.6180));
      // Plain cement render over the neighbours' roofs, painted walls elsewhere
      const base = mix(paint, mix(color(0xb3aa9a), paint, step(0.45, house.y).mul(0.75)), party).toVar();
      const string = filteredPulse(p.y.div(storey), 0, skin.x.div(storey), fw.y.div(storey))
        .mul(step(0.5, level)).mul(step(0.01, skin.x)).mul(not(party));
      const trim = toned(paint, skin.y);
      const wall = mix(base, trim, string.mul(0.9)).toVar();
      const relief = float(0).toVar();
      const sunlit = float(1).toVar();
      const fall = rays.sun.y.max(0).toVar(); // length of the shadow of a ledge that projects a metre
      // Coping, and the shade it throws
      const coping = band(fromTop, -1, 0.14, fw.y);
      wall.assign(mix(wall, toned(paint, 0.22), coping.mul(0.8)));
      sunlit.mulAssign(not(band(fromTop, 0.14, fall.mul(0.07).add(0.14), fw.y).mul(0.85)));
      sunlit.mulAssign(not(band(p.y, fall.mul(-0.04), 0, fw.y).mul(step(0.01, skin.x)).mul(step(0.5, level)).mul(0.8)));
      // Dust and rain: blotches, streaks under the coping and the sills, sand and damp at the foot, which for a party
      // wall is the neighbour's roof
      const drips = smoothstep(0.35, 0.8, streaks.x).mul(fading(0.2, 2.6, fromTop)).mul(wear.mul(0.5).add(0.12));
      const foot = fading(0.0, 0.9, mix(y.sub(PAVEMENT), exposed.sub(fromTop), party).add(stains.w.sub(0.5).mul(0.9)));
      const blotch = stains.x.sub(0.5).mul(wear.mul(0.16).add(0.07)).add(streaks.y.sub(0.5).mul(wear.mul(0.10).add(0.03)));
      wall.mulAssign(blotch.add(1));
      wall.assign(mix(wall, wall.mul(color(0xa39683)), drips));
      wall.assign(mix(wall, mix(color(0xb59f7c), color(0x8d8473), wear), foot.mul(wear.mul(0.35).add(0.3))));
      // Old paint: flaked off to the render, patched with cement, cracked
      If(wear.greaterThan(0.3).and(px.lessThan(0.25)), () => {
        const flakes = tableNoise(vec2(s.mul(0.8).add(seed.mul(1.3)), y.mul(0.7))).toVar();
        const ragged = tableNoise(vec2(s, y).mul(3.7)).toVar();
        const patch = smoothstep(0.73, 0.76, flakes.x.add(stains.y.sub(0.5).mul(0.35)).add(ragged.x.sub(0.5).mul(0.16))).mul(wear).toVar();
        const render = mix(color(0xbdb19c), color(0xa8a297), step(0.5, stains.z)).mul(ragged.y.mul(0.12).add(0.94));
        wall.assign(mix(wall, render, patch.mul(0.6)));
        relief.subAssign(patch.mul(0.004));
        const flow = noise2D(vec2(s.mul(0.7).add(seed), y.mul(0.5))).add(ragged.z.sub(0.5).mul(0.13));
        const crack = fading(0, fw.x.max(fw.y).mul(0.6).add(0.004), abs(flow.sub(0.5))).mul(smoothstep(0.55, 0.62, stains.w));
        wall.mulAssign(not(crack.mul(0.45).mul(fading(0.008, 0.04, px)).mul(wear)));
      });
      // A downpipe between two bays and the cables that run from house to house
      const pipeAt = s.sub(floor(house.x.mul(bays).add(0.5)).mul(bay)).sub(0.12).toVar();
      const piped = step(columnless, more.z).mul(not(party)).mul(step(1.5, bays));
      const pipe = band(pipeAt, -0.05, 0.05, fw.x).mul(piped).toVar();
      sunlit.mulAssign(not(band(pipeAt.add(rays.sun.x.mul(0.1)), -0.05, 0.05, fw.x).mul(piped).mul(0.8)));
      const cable = band(y.sub(ground).sub(0.2).add(sin(s.mul(1.7)).mul(0.035)), -0.012, 0.012, fw.y).mul(piped).mul(0.7);
      wall.assign(mix(wall, color(0x5e5a54), cable));
      wall.assign(mix(wall, mix(toned(paint, 0.3), color(0xa9a59c), step(0.5, house.w)), pipe));
      sunlit.assign(mix(sunlit, 1, pipe));
      // Joints of panels
      const joint = max(filteredPulse(u, 0, skin.w.div(bay), fw.x.div(bay)),
        filteredPulse(p.y.div(storey), 0, skin.w.div(storey), fw.y.div(storey)))
        .mul(step(0.001, skin.w)).mul(not(party));
      wall.mulAssign(not(joint.mul(0.4)));
      const emission = vec3(0).toVar(), rough = float(0.92).toVar(), turn = vec2(0).toVar();
      const balcony = isSecond.mul(isBalcony).toVar();

      If(has.greaterThan(0.5).and(far.lessThan(0.999)), () => {
        const detail = not(far);
        const windowed = not(max(max(isDoor, isRoller), isLobby)).toVar();
        const plainWindow = windowed.mul(not(max(isSecond, isStairs))).toVar();
        const across = (extra) => band(p.x, halfW.negate().sub(extra), halfW.add(extra), fw.x);
        // Shutters and doors of a building: brown, teal, pale green or grey
        const shutterTint = mix(mix(color(0x5b4330), color(0x3f6f73), step(0.45, house.z)),
          mix(color(0x6e8f7a), color(0x8a8f92), step(0.86, house.z)), step(0.7, house.z)).toVar();
        const louvres = filteredPulse(p.y.div(0.07), 0, 0.42, fw.y.div(0.07)).toVar();
        // Raised plaster frame round windows and the door
        const framed = step(0.01, shape.z).mul(not(max(max(isLobby, isRoller), max(isStairs, isSecond))));
        const outline = inside(p, shape.z).toVar();
        wall.assign(mix(wall, toned(paint, shape.w), outline.mul(not(inside(p))).mul(framed).mul(detail).mul(0.9)));
        const shadeOfFrame = inside(p.add(rays.sun.mul(0.035)), shape.z).mul(not(outline)).mul(framed).mul(detail);
        // Sill
        const hasSill = step(0.01, entry.w).mul(step(0.2, low)).mul(windowed).mul(detail);
        const sill = band(p.y, low.sub(0.07), low, fw.y).mul(across(0.08)).mul(hasSill);
        wall.assign(mix(wall, toned(paint, 0.35), sill.mul(0.7)));
        const shadeOfSill = band(p.y, low.sub(0.07).sub(entry.w.mul(fall)), low.sub(0.07), fw.y).mul(across(0.08)).mul(hasSill);
        sunlit.mulAssign(not(max(shadeOfSill, shadeOfFrame).mul(0.9)));
        // Rain washes the dust off the sill and down the wall
        const washed = smoothstep(low.sub(1.1), low.sub(0.07), p.y).mul(step(p.y, low.sub(0.07))).mul(across(0.02))
          .mul(smoothstep(0.35, 0.75, streaks.z)).mul(wear.mul(0.4).add(0.16)).mul(hasSill);
        wall.mulAssign(mix(vec3(1), color(0x97897a), washed));

        If(share.greaterThan(0.001), () => {
          // --- Into the opening ----------------------------------------------------------------------------------
          const back = p.add(rays.view.mul(deep)).toVar();
          const atBack = inside(back).toVar();
          const tx = halfW.sub(p.x.mul(sign(rays.view.x))).div(max(abs(rays.view.x), 0.001)).max(0).toVar();
          const ty = mix(p.y.sub(low), top.sub(p.y), step(0, rays.view.y)).div(max(abs(rays.view.y), 0.001)).max(0).toVar();
          const t = mix(min(min(tx, ty), deep), deep, atBack).toVar();
          const at = p.add(rays.view.mul(t)).toVar();
          const onSide = step(tx, ty);
          // The sun comes in through the opening
          const sun = mix(float(1), inside(at.add(rays.sun.mul(t))), smoothstep(0.0, 0.04, t)).toVar();
          const inner = mix(wall, base, 0.5).mul(mix(0.86, 0.95, onSide)).toVar();
          const turned = sign(rays.view).negate().mul(vec2(onSide, not(onSide))).mul(not(atBack)).toVar();
          const shine = vec3(0).toVar(), polish = float(0.9).toVar();

          // Glass at the back: the whole opening of a window, the sliding door of a balcony
          const paneHalf = mix(halfW, min(halfW.sub(0.15), 0.95), balcony).toVar();
          const paneLow = mix(low, float(0.03), balcony), paneTop = mix(archTop(back.x), float(2.15), balcony).toVar();
          const pane = (frame) => band(back.x, paneHalf.negate().add(frame), paneHalf.sub(frame), fw.x)
            .mul(band(back.y, paneLow.add(frame), paneTop.sub(frame), fw.y)).mul(atBack);
          const lights = mix(entry.y, float(2), max(balcony, isDoor)); // side by side, over this width
          const over = mix(paneHalf.mul(2), bay, wide).div(lights).toVar();
          const mullions = filteredPulse(back.x.add(over.mul(lights).mul(0.5)).add(0.028).div(over), 0, float(0.056).div(over), fw.x.div(over));
          // Closed louvred shutters, and the timber or steel door
          const closed = step(dice.x, extras.x.mul(0.45)).mul(plainWindow);
          const leaves = max(closed, max(isDoor, isRoller)).toVar();
          const doorTint = mix(mix(color(0x4b3323), color(0x6b4a30), house.y),
            mix(color(0x74777a), color(0x3c4a4f), step(0.5, house.y)), step(0.62, house.z));
          const panel = filteredPulse(abs(back.x).div(halfW), 0.16, 0.84, fw.x.div(halfW))
            .mul(filteredPulse(back.y.div(0.78).add(0.08), 0.12, 0.88, fw.y.div(0.78)));
          // Steel slats, grey or beige, some with the lower half painted
          const steel = mix(mix(color(0xb9b7b0), color(0xcfc3a8), step(0.45, dice.y)), color(0x5f7f95),
            step(0.72, dice.z).mul(step(back.y, 1.25)));
          const slats = filteredPulse(back.y.div(0.09), 0, 0.3, fw.y.div(0.09));
          const leaf = mix(mix(shutterTint.mul(mix(1.0, 0.62, louvres)), doorTint.mul(mix(1.0, 0.78, panel)), isDoor),
            steel.mul(mix(1.0, 0.68, slats)).mul(streaks.y.mul(0.2).add(0.88)), isRoller);
          const spandrel = filteredPulse(p.y.div(storey), 0, 0.14, fw.y.div(storey)).mul(tall);
          const glass = pane(0.055).mul(not(mullions)).mul(not(leaves)).mul(not(spandrel)).toVar();
          const alloy = mix(color(0x2b2622), color(0xdedcd6), light.w);
          inner.assign(mix(inner, mix(mix(alloy, color(0x20282d), spandrel), leaf, leaves), pane(0)));

          If(glass.greaterThan(0.001), () => {
            const room = roomBehind(vec2(back.x, mix(back.y, p.y, tall)), rays.view, bay.mul(0.5), storey, paneHalf.min(bay.mul(0.5)),
              mix(dice, vec4(dice.xyz, 0), max(isLobby, isStairs))).toVar();
            const curtain = step(room.w, 0.5);
            const film = mix(mix(color(0x2b2e30), color(0x35281d), light.z.max(0)), color(0x1d3440), light.z.negate().max(0));
            const behind = room.xyz.mul(mix(0.28, 0.75, curtain)).mul(mix(vec3(1), film.mul(3.2), 0.6));
            inner.assign(mix(inner, glazing(film, behind, dice, rays), glass));
            polish.assign(mix(float(0.7), float(0.12), glass));
            sun.assign(mix(sun, 0.2, glass)); // it lights the room, not the pane
            // Lamps are on in some rooms; stairs and lobbies stay lit
            const always = max(isStairs, isLobby);
            const lit = max(step(columnDice.w.add(dice.y).fract(), light.x), always.mul(0.8));
            const lamp = lampColor(light.y.mul(mix(1.0, 0.4, always)), mix(dice.z, house.y, always));
            shine.assign(room.xyz.mul(room.w).mul(lamp).mul(lit).mul(glass).mul(mix(0.55, 1.05, dice.w)));
          });

          // Bars in front of the glass
          const barred = max(step(dice.z, extras.y.mul(downstairs)), shape.y).mul(windowed).mul(not(isSecond)).mul(step(0.2, low));
          const lattice = max(filteredPulse(p.x.div(0.13), 0, 0.14, fw.x.div(0.13)),
            filteredPulse(p.y.div(0.42), 0, 0.05, fw.y.div(0.42))).mul(barred).mul(fading(0.015, 0.06, px).mul(0.75).add(0.25));
          inner.assign(mix(inner, mix(color(0x2a2c2d), color(0xd8d4c8), step(0.6, house.x)), lattice));
          shine.mulAssign(not(lattice));
          // Balustrade of a balcony, level with the wall
          const solid = step(secondKind, 1.5);
          const railTop = float(1.05);
          const upright = filteredPulse(p.x.div(0.12), 0, 0.2, fw.x.div(0.12)).mul(band(p.y, 0.08, railTop, fw.y));
          const rails = max(upright, max(band(p.y, railTop.sub(0.05), railTop, fw.y), band(p.y, 0.05, 0.10, fw.y)));
          const balustrade = mix(rails, band(p.y, -1, railTop, fw.y), solid).mul(balcony).toVar();
          const railing = mix(color(0x3a3734), color(0xd9d6cd), step(0.5, house.y));
          const shaded = step(at.y.add(rays.sun.y.mul(t)), railTop).mul(step(0.02, t)).mul(mix(0.25, 1.0, solid));
          sun.mulAssign(not(shaded.mul(balcony)));
          inner.assign(mix(inner, mix(railing, mix(wall, toned(paint, skin.y), 0.35), solid), balustrade));
          sun.assign(mix(sun, 1, balustrade));
          turned.mulAssign(not(balustrade));
          polish.assign(mix(polish, 0.9, balustrade));
          shine.mulAssign(not(balustrade));
          // Little sky reaches the depth of a recess
          const gloom = mix(1.0, 0.58, smoothstep(0.0, 1.3, t).mul(not(balustrade)));

          const s1 = share.mul(detail);
          wall.assign(mix(wall, inner.mul(gloom), s1));
          sunlit.assign(mix(sunlit, sun, s1));
          rough.assign(mix(rough, polish, s1));
          turn.assign(turned.mul(s1));
          emission.assign(shine.mul(s1));
          relief.assign(mix(relief, 0, s1));
        });

        // Pierced plaster panel over the window, that lets the hot air out
        If(more.y.greaterThan(0.01), () => {
          const at = vec2(p.x, p.y.sub(high).sub(0.16)).toVar();
          const panel = across(0).mul(band(at.y, 0, more.y, fw.y)).mul(plainWindow).mul(detail);
          const diamond = abs(fract(at.div(0.16)).sub(0.5));
          const holes = fading(0, px.mul(3).add(0.02), diamond.x.add(diamond.y).sub(0.3)).mul(fading(0.015, 0.05, px).mul(0.7).add(0.3));
          wall.assign(mix(wall, mix(toned(paint, 0.4), color(0x3b352d), holes.mul(0.85)), panel));
        });
        // Concrete hood over the window
        If(entry.z.greaterThan(0.01), () => {
          const over = windowed.mul(not(balcony)).mul(detail);
          const lo = vec2(halfW.negate().sub(0.16), high.add(0.12)), hi = vec2(halfW.add(0.16), high.add(0.21));
          const seen = boxOnWall(p, lo, hi, entry.z, rays.view, px).toVar();
          sunlit.mulAssign(not(boxOnWall(p, lo, hi, entry.z, rays.sun.negate(), px).x.mul(over).mul(0.95)));
          const front = step(0.999, seen.y);
          wall.assign(mix(wall, toned(paint, 0.25).mul(mix(0.8, 1.0, front)), seen.x.mul(over)));
          sunlit.assign(mix(sunlit, front, seen.x.mul(over)));
          emission.mulAssign(not(seen.x.mul(over)));
          turn.assign(mix(turn, vec2(0, step(0, rays.view.y).mul(-2).add(1)).mul(not(front)), seen.x.mul(over)));
        });

        // Shutters folded back against the wall
        If(extras.x.greaterThan(0.01), () => {
          const ajar = step(extras.x.mul(0.45), dice.x).mul(step(dice.x, extras.x)).mul(plainWindow)
            .mul(step(halfW.mul(2).add(0.08), bay.mul(0.5))).mul(detail);
          const aside = band(abs(p.x), halfW.add(0.04), halfW.mul(2).add(0.02), fw.x).mul(ajar).toVar();
          const leaf = aside.mul(band(p.y, low, high.sub(rise), fw.y));
          const slatted = band(abs(p.x).sub(halfW.mul(1.5).add(0.03)), halfW.mul(-0.38), halfW.mul(0.38), fw.x).mul(louvres);
          wall.assign(mix(wall, shutterTint.mul(mix(1.0, 0.6, slatted)).mul(streaks.y.mul(0.2).add(0.9)), leaf));
          sunlit.mulAssign(not(aside.mul(band(p.y, low.sub(fall.mul(0.04)), low, fw.y)).mul(0.9)));
        });
      });

      // Timber beam ends under the parapet: a row of boxes, seen and shaded no farther sideways than halfway to the next
      If(more.x.greaterThan(0.01).and(px.lessThan(0.12)), () => {
        const q = vec2(fract(s.div(0.5)).sub(0.5).mul(0.5), fromTop.sub(parapet).negate());
        const lo = vec2(-0.05, -0.12), hi = vec2(0.05, 0), aside = vec2(0.45, 9);
        const seen = boxOnWall(q, lo, hi, more.x, clamp(rays.view, aside.negate(), aside), px).toVar();
        sunlit.mulAssign(not(boxOnWall(q, lo, hi, more.x, clamp(rays.sun, aside.negate(), aside).negate(), px).x.mul(0.9)));
        const tip = step(0.999, seen.y);
        wall.assign(mix(wall, mix(color(0x4a2f1c), color(0x8a5a33), tip), seen.x));
        sunlit.assign(mix(sunlit, mix(0.5, 1.0, tip), seen.x));
      });

      // From afar: the mean of glass, reveals and balconies, and the windows that are lit
      const blurred = share.mul(far).toVar();
      If(blurred.greaterThan(0.001), () => {
        const glass = glazing(color(0x2a3338), color(0x4a463f), vec4(0.5), rays);
        wall.assign(mix(wall, mix(paint.mul(0.5), glass, mix(0.75, 0.35, balcony)), blurred));
        sunlit.assign(mix(sunlit, 0.45, blurred));
        const grid = vec2(u.add(wallId), level.add(p.y.div(storey)));
        const glow = distantWindowLight(grid, fw.div(vec2(bay, storey)), light.x, seed, far);
        emission.addAssign(mix(color(0xdce9ff), color(0xffcf8e), light.y).mul(glow).mul(0.55).mul(blurred));
      });

      out.element(0).assign(vec4(wall, relief));
      out.element(1).assign(vec4(emission.mul(cityUniforms.uInteriorGlow).mul(0.62), rough));
      out.element(2).assign(vec4(sunlit, 0, turn));
    });
    return out;
  })();

  mat.colorNode = surface.element(0).xyz;
  mat.emissiveNode = surface.element(1).xyz;
  mat.roughnessNode = surface.element(1).w;
  mat.receivedShadowNode = (shadow) => shadow.mul(surface.element(2).x);
  mat.aoNode = canyonSkyAONode();
  mat.normalNode = Fn(() => {
    const px = max(fw.x, fw.y);
    const away = length(positionWorld.sub(cameraPosition));
    const wall = not(isRoof);
    // The trowel's traces in the render, a millimetre deep, and the edges of ledges and frames
    const trowel = tableNoiseFiltered(plane.mul(7).add(seed), grain.x, grain.z).x.mul(0.0014).mul(fading(8, 30, away));
    const edges = surface.element(0).w.mul(fading(0.012, 0.03, px));
    const bumped = bumpNormal(edges.add(trowel).mul(wall));
    const turn = surface.element(2).zw;
    const turned = rays.tangent.mul(turn.x).add(vec3(0, turn.y, 0)).add(facadeWorldNormal.mul(not(abs(turn.x).add(abs(turn.y)).min(1))));
    const turnedView = cameraViewMatrix.mul(vec4(turned, 0)).xyz;
    return normalize(mix(bumped, turnedView, step(0.02, abs(turn.x).add(abs(turn.y)))));
  })();
  _renderedWall = mat;
  return mat;
}

/**
 * Curtain walls: tinted glass between mullions, an opaque strip or a pale panel at each floor, solid piers at the
 * corners of some, a lobby at the foot and a screen of panels round the roof. The panes stand a little out of line with
 * each other, so the sky, and the sand-coloured city under it, break up in them.
 */
let _curtainWall = null;
function createCurtainWallMaterial() {
  if (_curtainWall) return _curtainWall;
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.7, roughness: 0.1 });
  const table = uniformArray(designRows, 'vec4').setGroup(renderGroup);
  const { s, y, width, bay, bays, u, column, level, storey, p, fromTop, parapet, kind, fw, seed, paint, index } = wallCell();
  const isRoof = step(0.75, abs(facadeWorldNormal.y));
  const rays = wallRays();
  const row = (k) => table.element(index.mul(ROWS).add(k)).toVar();
  const viewFootprint = fwidth(normalize(cameraPosition.sub(positionWorld)).y).toVar();

  const surface = Fn(() => {
    const out = mat4(vec4(1, 1, 1, 0), vec4(0, 0, 0, 0.92), vec4(1, 0, 0, 0), vec4(0)).toVar();
    const house = fract(seed.mul(vec4(0.6180, 0.7549, 0.5698, 0.4503))).toVar();
    const frames = row(0), piers = row(1), light = row(6);
    // Frames and panels: from dark bronze to white, warm or cool with the glass
    const trim = mix(mix(paint, color(0x8e8c88), 0.45), color(0xf0f0ec), 0.5).mul(piers.x.mul(piers.x)).add(paint.mul(0.12)).toVar();
    If(isRoof.greaterThan(0.5), () => {
      const at = positionWorld.xz;
      const dust = tableNoise(at.mul(0.16).add(house.x.mul(91)));
      out.element(0).assign(vec4(mix(color(0xa8a49a), color(0xc9c2b4), house.y).mul(dust.x.sub(0.5).mul(0.2).add(1)), 0));
      out.element(1).assign(vec4(0, 0, 0, 0.95));
    }).Else(() => {
      const far = smoothstep(0.35, 0.8, max(fw.x.div(bay), fw.y.div(storey))).toVar();
      const wallId = seed.add(floor(width.mul(3.7))).toVar();
      const dice = mix(tableCell(vec2(column.add(wallId), level.add(seed.mul(1.7)).floor())), vec4(0.5), far).toVar();
      const street = step(kind, WALL_KINDS.front + 0.5);
      const lobby = street.mul(step(level, 0.5)).toVar();
      const screen = step(fromTop, parapet).toVar();
      const spandrel = mix(frames.z, float(0.12), lobby);
      const mullion = filteredPulse(u.add(frames.x.div(bay)), 0, frames.x.mul(2).div(bay), fw.x.div(bay));
      const high = p.y.div(storey), w = fw.y.div(storey);
      const strip = filteredPulse(high, 0, spandrel.div(storey), w).toVar();
      const transoms = max(filteredPulse(high.add(frames.y.div(storey)), 0, frames.y.mul(2).div(storey), w),
        filteredPulse(high.sub(spandrel.sub(frames.y).div(storey)), 0, frames.y.mul(2).div(storey), w));
      const pier = max(band(s, -1, piers.y, fw.x), band(width.sub(s), -1, piers.y, fw.x)).mul(step(0.01, piers.y));
      const solid = max(max(screen, step(bays, 0.5)), pier).toVar();
      const frame = max(mullion, transoms).mul(not(solid)).toVar();
      const panel = max(solid, strip.mul(frames.w).mul(not(lobby))).toVar();
      const metal = max(frame, panel).toVar();

      // What the glass mirrors: sky over the hazy horizon, and the city
      const lean = vec2(p.x.div(bay).add(dice.x).sub(0.5).mul(0.05), high.sub(0.5).mul(0.04).add(dice.y.sub(0.5).mul(0.025)))
        .mul(not(far)).mul(not(metal)).toVar();
      const view = normalize(cameraPosition.sub(positionWorld));
      const normal = normalize(facadeWorldNormal.add(rays.tangent.mul(lean.x)).add(vec3(0, lean.y, 0))).toVar();
      const facing = abs(dot(view, normal)).toVar();
      const mirrored = normal.mul(facing.mul(2)).sub(view).toVar();
      const azimuth = s.mul(0.02).add(mirrored.x.mul(4)).add(mirrored.z.mul(4)).mul(1.8);
      const roofs = hash2D(vec2(floor(azimuth), seed)).mul(0.22).add(0.01);
      const soft = viewFootprint.add(0.004);
      const city = fading(roofs.sub(soft), roofs.add(soft), mirrored.y);
      const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, smoothstep(0.0, 0.85, mirrored.y));
      const houses = cityUniforms.uSkyHorizonColor.mul(mix(color(0xa8977c), color(0x5f594f), hash2D(vec2(floor(azimuth), 7.3))));
      const mirror = mix(sky, houses, city.mul(0.6)).toVar();
      const glint = pow(max(dot(mirrored, normalize(cityUniforms.uSkySunDir)), 0), 60).mul(1.2);

      const colour = vec3(0).toVar(), emission = vec3(0).toVar();
      const clear = mix(paint, color(0x39444a), lobby.mul(0.6));
      const pane = clear.mul(mix(1.0, 0.6, strip)).toVar();
      const visible = not(metal).mul(not(strip)).toVar();
      If(visible.greaterThan(0.01).and(far.lessThan(0.999)), () => {
        // Offices three bays wide
        const office = floor(column.add(mod(seed.add(level), 3)).div(3)).toVar();
        const officeMiddle = office.mul(3).sub(mod(seed.add(level), 3)).add(1.5).mul(bay);
        const roomDice = tableCell(vec2(office.add(wallId), level.add(seed.mul(2.9)).floor().add(40))).toVar();
        const blinds = mix(vec4(roomDice.xyz, roomDice.w.mul(0.75)), vec4(roomDice.xyz, 0), lobby);
        const room = roomBehind(vec2(s.sub(officeMiddle), p.y), rays.view, bay.mul(1.5), storey, bay.mul(1.5), blinds).toVar();
        const seen = visible.mul(not(far));
        pane.assign(mix(pane, pane.mul(0.55).add(room.xyz.mul(clear).mul(0.55)), seen));
        const lit = max(step(roomDice.x.add(dice.z.mul(0.15)).fract(), light.x), lobby.mul(0.85));
        const lamp = lampColor(light.y, mix(roomDice.y, house.y, lobby)).mul(mix(0.45, 0.9, roomDice.z));
        emission.assign(room.xyz.mul(room.w).mul(lamp).mul(lit).mul(seen).mul(facing.mul(0.6).add(0.4)));
      });
      const glow = distantWindowLight(vec2(u.div(3).add(wallId), level.add(high)), vec2(fw.x.div(bay.mul(3)), w), light.x, seed, far);
      emission.addAssign(mix(color(0xdce9ff), color(0xffcf8e), light.y).mul(glow).mul(0.4).mul(visible).mul(far));
      const fresnel = pow(not(facing), 2.2).mul(0.62).add(mix(0.42, 0.14, lobby));
      colour.assign(mix(pane, mirror.mul(mix(vec3(1), paint.mul(3).add(0.35), 0.55)), fresnel));
      colour.addAssign(cityUniforms.uSunColor.mul(glint));

      const dust = tableNoise(vec2(s.mul(0.4).add(seed), y.mul(0.08))).toVar();
      const joints = max(filteredPulse(high, 0, 0.008, w),
        filteredPulse(u, 0, float(0.025).div(bay), fw.x.div(bay))).mul(panel);
      const louvres = filteredPulse(y.div(0.22), 0, 0.4, fw.y.div(0.22)).mul(screen).mul(step(0.5, house.z)).mul(0.35);
      const cladding = trim.mul(dust.x.sub(0.5).mul(0.12).add(1)).mul(not(joints.mul(0.45))).mul(not(louvres));
      colour.assign(mix(colour, cladding, metal));
      colour.mulAssign(not(fading(0, 0.8, y.sub(PAVEMENT)).mul(0.2)));

      out.element(0).assign(vec4(colour, 0));
      out.element(1).assign(vec4(emission.mul(cityUniforms.uInteriorGlow).mul(0.62), mix(float(0.07), float(0.5), metal)));
      out.element(2).assign(vec4(1, mix(float(0.35), float(0.1), metal), lean));
    });
    return out;
  })();

  mat.colorNode = surface.element(0).xyz;
  mat.emissiveNode = surface.element(1).xyz;
  mat.roughnessNode = surface.element(1).w;
  mat.metalnessNode = surface.element(2).y;
  mat.aoNode = canyonSkyAONode();
  mat.normalNode = Fn(() => {
    const lean = surface.element(2).zw;
    return normalize(cameraViewMatrix.mul(vec4(facadeWorldNormal.add(rays.tangent.mul(lean.x)).add(vec3(0, lean.y, 0)), 0)).xyz);
  })();
  _curtainWall = mat;
  return mat;
}

export { DESIGNS, facadeOf, baysAlong, facadeBuckets, isCurtainWall, createRenderedWallMaterial, createCurtainWallMaterial };
