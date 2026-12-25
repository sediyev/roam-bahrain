import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, color, uv, attribute, positionWorld, normalWorldGeometry, abs, fract, floor, step, smoothstep,
  fwidth, max, min, mix, clamp, length, exp
} from 'three/tsl';
import { cityUniforms, filteredPulse } from './tsl-materials.js';
import { STYLE, WALL_TINTS } from './building-styles.js';
import { PARAPET_THICKNESS, UNIT } from './roof-placements.js';
import { Solids, UV_RANGE, packed } from './solids.js';
import { addDome, addMinaret, addMerlons } from './mosque-details.js';
import { inSlices } from './slices.js';

// What stands on the roofs and hangs on the walls (placed by roof-placements.js), drawn in two ways:
// - the parts that make the skyline, parapets, stair rooms, shades, sign frames, domes and minarets, are merged into one
//   mesh per CELL of the city, like the buildings under them (building-footprints.js), and never pop in;
// - tanks, dishes, cooling units, balconies, bays and clotheslines are instances streamed around the player.

const CELL = 500;
// A parapet is thinner than a pixel from here on (m, from the edge of its cell)
const SKYLINE_DISTANCE = 1100;

// What a face is made of, for the shaders: the `kind` of solids.js
const KIND = { plain: 0, wall: 1, litWall: 2, door: 3, lamp: 4, glow: 5, green: 6, corrugated: 7, glass: 8, litGlass: 9,
  tank: 10, grille: 11, rail: 12, bay: 13, bayTrim: 14 };
const LAMP_BELOW_TOP = 0.35; // the lamp over a door hangs this far below the top of the room (m)

const DOORS = [0x5d4630, 0x6e7f86, 0x3f5b6e, 0x8c8a80, 0x4f6350].map((c) => new THREE.Color(c));
const SHADES = [0x9aa3a5, 0xb8b2a2, 0x8a6a52, 0x7f98a8, 0xa9a58f].map((c) => new THREE.Color(c));
const CLOTHES = [0xe8e6df, 0x9a3b3b, 0x5f7f9f, 0xd9c26b, 0xe8e6df, 0x6f8f76].map((c) => new THREE.Color(c));
const STEEL = new THREE.Color(0x8b8f90);
const RUST = new THREE.Color(0x6d5444);
const TIMBER = 0x8c6444;
const WARM = 0xffd9a0;

// The colour of a building's walls; the towers of glass end in a band in the colour of their frames
const BANDS = {
  [STYLE.glass]: new THREE.Color(0x8d989d),
  [STYLE.dark]: new THREE.Color(0x45403b),
  [STYLE.silver]: new THREE.Color(0xc6cacb)
};
const WALLS = WALL_TINTS.map((c) => new THREE.Color(c));
// Painted like the walls below (facade-materials.js facadeOf), where the building says how
const wallColor = (b) => BANDS[b.style] ?? b.facade?.paint ?? WALLS[b.tint];

const nightLight = () => smoothstep(0.35, 1.3, cityUniforms.uInteriorGlow);

/**
 * The material for faces of the given `kinds` (names in KIND): only their code goes into the shader. Instanced meshes
 * carry a `fitting` attribute: the colour of the wall behind or of the thing itself (its square root, like the faces')
 * and a number that picks a variant.
 */
function fittingMaterial(kinds, { instanced = false, ...options } = {}) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0, ...options });
  const has = (...names) => names.some((name) => kinds.includes(name));
  const paint = attribute('paint', 'vec4');
  const kind = floor(paint.w.mul(255).add(0.5));
  const is = (name) => step(abs(kind.sub(KIND[name])), 0.5);
  const fitting = instanced ? attribute('fitting', 'vec4') : null;
  const tint = instanced ? fitting.xyz.mul(fitting.xyz) : vec3(1);
  // Bays: 0 and 0.33 aluminium, 0.67 and 1 timber, the second of each with the light on inside
  const timber = has('bay') ? step(0.5, fitting.w) : null;
  const bayLit = has('bay') ? step(0.5, fract(fitting.w.mul(1.5).add(0.25))) : null;
  // Metres across the face from its middle and down from its top edge
  const across = uv().x.sub(0.5).mul(UV_RANGE), down = uv().y.mul(UV_RANGE);
  const band = (x, a, b) => {
    const w = max(fwidth(x), 0.0001);
    return clamp(b.sub(x).div(w).add(0.5), 0, 1).sub(clamp(float(a).sub(x).div(w).add(0.5), 0, 1));
  };

  const surface = Fn(() => {
    const base = paint.xyz.mul(paint.xyz).toVar();
    const alpha = float(1).toVar();
    if (instanced) base.mulAssign(tint);
    if (has('wall', 'litWall', 'glow')) {
      // A coping along the top, the shadow under its edge and what the rain washes down below it
      const wall = is('wall').add(is('litWall')).add(is('glow'));
      const lip = band(down, -1, float(0.07)).mul(0.05).sub(band(down, 0.07, float(0.12)).mul(0.22));
      const washed = exp(down.negate().mul(1.6)).mul(0.07);
      base.mulAssign(float(1).add(wall.mul(lip.sub(washed))));
    }
    if (has('door')) {
      const edge = max(abs(across).sub(0.36), float(0.1).sub(down)).mul(20).clamp(0, 1);
      base.mulAssign(float(1).sub(is('door').mul(edge).mul(0.4)));
    }
    if (has('corrugated')) {
      const rib = across.div(0.11);
      base.mulAssign(float(1).sub(is('corrugated').mul(filteredPulse(fract(rib), 0.5, 1, fwidth(rib))).mul(0.28)));
    }
    if (has('tank')) {
      const rib = down.div(0.16);
      base.mulAssign(float(1).sub(is('tank').mul(filteredPulse(fract(rib), 0.7, 1, fwidth(rib))).mul(0.12)));
    }
    if (has('grille')) {
      // The fan behind its round grille, on the left of the front
      const r = length(vec2(across.add(0.12), down.sub(0.3))).toVar();
      const ring = r.div(0.035), w = max(fwidth(r), 0.0001);
      const well = clamp(float(0.24).sub(r).div(w).add(0.5), 0, 1);
      const wires = filteredPulse(fract(ring), 0, 0.3, fwidth(ring));
      base.mulAssign(float(1).sub(is('grille').mul(well).mul(float(0.72).sub(wires.mul(0.45)))));
    }
    if (has('rail')) {
      // Rendered, or bars between two rails over the edge of the slab: 1 m high above it, `across` counts the bars
      const bars = step(0.5, fitting.w).mul(is('rail')), height = float(1).sub(down);
      const slab = clamp(height.negate().div(max(fwidth(height), 0.0001)).add(0.5), 0, 1);
      const rails = band(down, -1, float(0.06)).add(band(down, 0.88, float(0.93)));
      const bar = filteredPulse(fract(across), 0.38, 0.62, fwidth(across));
      const metal = mix(vec3(0.02, 0.019, 0.018), vec3(0.6), step(0.8, fitting.w));
      base.assign(mix(base, metal, bars.mul(float(1).sub(slab))));
      base.mulAssign(float(1).sub(is('rail').mul(band(height, -0.02, float(0.03))).mul(0.18)));
      alpha.assign(mix(1, max(max(rails, bar), slab), bars));
    }
    if (has('bay')) {
      // Timber: posts and rails round panels, boards below and lattice above them. Aluminium: sliding windows over a
      // parapet in the wall's colour. The uv are those of a bay BAY.w wide and BAY.h high
      const post = across.div(0.55), sash = across.div(0.8).add(0.5);
      const posts = filteredPulse(fract(post.add(0.05)), 0, 0.1, fwidth(post));
      const sashes = filteredPulse(fract(sash.add(0.04)), 0, 0.08, fwidth(sash));
      const rails = max(band(down, -1, float(0.1)), max(band(down, 0.42, float(0.5)), band(down, 1.62, float(1.72))));
      const sills = max(band(down, -1, float(0.13)), band(down, 0.52, float(0.57)));
      const p = across.add(down).div(0.13), q = across.sub(down).div(0.13);
      const lattice = max(filteredPulse(fract(p), 0, 0.42, fwidth(p)), filteredPulse(fract(q), 0, 0.42, fwidth(q)));
      const panels = mix(mix(float(0.16), float(0.82), lattice), 0.8, step(1.67, down));
      const wood = color(TIMBER).mul(mix(panels, 1.1, max(posts, rails)));
      const windows = mix(vec3(0.045, 0.06, 0.066), vec3(0.42), max(sashes, sills));
      base.assign(mix(base, mix(mix(windows, tint, step(1.85, down)), wood, timber), is('bay')));
      base.assign(mix(base, mix(tint.mul(0.8), color(TIMBER).mul(0.6), timber), is('bayTrim')));
    }
    return vec4(base, alpha);
  })();
  material.colorNode = surface;

  material.emissiveNode = Fn(() => {
    const night = nightLight();
    const light = vec3(0).toVar();
    if (has('litWall')) {
      // The lamp over the door lights the wall around it
      const d = length(vec2(across, down.sub(LAMP_BELOW_TOP).mul(0.8)));
      light.addAssign(paint.xyz.mul(paint.xyz).mul(color(WARM)).mul(is('litWall').mul(exp(d.mul(-1.5))).mul(0.9)));
    }
    if (has('lamp')) light.addAssign(color(WARM).mul(is('lamp').mul(3)));
    if (has('litGlass')) light.addAssign(color(WARM).mul(is('litGlass').mul(0.55)));
    if (has('glow')) {
      // Green from the balcony down the walls of a minaret
      light.addAssign(paint.xyz.mul(paint.xyz).mul(color(0x2fd873)).mul(is('glow').mul(exp(down.mul(-0.3))).mul(0.36)));
    }
    if (has('green')) light.addAssign(color(0x3cf08a).mul(is('green').mul(0.8)));
    if (has('bay')) {
      // Some of the rooms behind are lit
      const p = across.add(down).div(0.13), q = across.sub(down).div(0.13), sash = across.div(0.8).add(0.54);
      const holes = filteredPulse(fract(p), 0.42, 1, fwidth(p)).mul(filteredPulse(fract(q), 0.42, 1, fwidth(q)));
      const panes = filteredPulse(fract(sash), 0.08, 1, fwidth(sash)).mul(step(0.57, down).add(band(down, 0.13, float(0.52))));
      const inside = mix(step(down, 1.85).mul(panes).mul(0.32), step(down, 1.6).mul(step(0.1, down)).mul(holes).mul(0.45), timber);
      light.addAssign(color(WARM).mul(is('bay').mul(bayLit).mul(inside)));
    }
    return light.mul(night);
  })();
  if (has('glass', 'litGlass', 'bay')) {
    const glass = is('glass').add(is('litGlass')).add(has('bay') ? is('bay').mul(step(down, 1.85)).mul(float(1).sub(timber)) : 0);
    material.roughnessNode = mix(float(options.roughness ?? 0.85), 0.18, glass);
  }
  // Like the facades': the foot of the walls sees a little less of the sky
  material.aoNode = mix(float(0.86), float(1), smoothstep(0, 9, positionWorld.y));
  return material;
}

// ---------------------------------------------------------------------------------------------------------------------
// The skyline
// ---------------------------------------------------------------------------------------------------------------------
function addParapet(solids, { a, b, ia, ib, nx, nz }, top, height) {
  const up = top + height;
  // Seen from the street, a wall runs to the left from a to b
  solids.upright(b, a, top, up);
  // The corners of an edge shorter than its mitres meet inside
  if ((ib.x - ia.x) * -nz + (ib.z - ia.z) * nx > 0.01) solids.upright(ia, ib, top, up);
  solids.level(a, ia, ib, b, up);
}

// A stair or lift room: a rendered box under a coping with a door, perhaps a lamp over it and a window
function addRoom(solids, { x, y, z, w, d, h, ry, door, hue, lamp, window, lit }, paint) {
  solids.paint(paint, lamp ? KIND.litWall : KIND.wall);
  // The lamp is on the side of the door; the other sides stay dark
  const doorFace = door ? '+z' : '-x';
  solids.box({ x, y, z, w, h, d, ry }, doorFace);
  solids.paint(paint, KIND.wall);
  solids.box({ x, y, z, w, h, d, ry }, '+x -x +z -z +y'.replace(doorFace + ' ', ''));
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const on = (u, v, t) => ({ x: x + u * cs + v * sn, y: y + t, z: z - u * sn + v * cs, ry });
  const front = (out, t, size, high, flat) => door
    ? solids.box({ ...on(0, d / 2 + out / 2, t), w: size, h: high, d: out }, flat ? '+z' : '+x -x +z +y')
    : solids.box({ ...on(-w / 2 - out / 2, 0, t), w: out, h: high, d: size }, flat ? '-x' : '-x +z -z +y');
  solids.paint(DOORS[Math.floor(hue * DOORS.length)], KIND.door);
  front(0.03, 0.1, 0.9, 2, true);
  if (lamp) {
    solids.paint(new THREE.Color(0xf3ead6), KIND.lamp);
    front(0.12, h - LAMP_BELOW_TOP - 0.06, 0.2, 0.12);
  }
  if (window) {
    solids.paint(new THREE.Color(0x2c3438), lit ? KIND.litGlass : KIND.glass);
    // On the side next to the door
    if (door) solids.box({ ...on(-w / 2 - 0.015, 0, h - 1.3), w: 0.03, h: 0.6, d: 0.8 }, '-x');
    else solids.box({ ...on(0, d / 2 + 0.015, h - 1.3), w: 0.8, h: 0.6, d: 0.03 }, '+z');
  }
}

// A corrugated sheet on four posts, falling to one side
function addShade(solids, { x, y, z, w, d, h, ry, hue }) {
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const at = (u, v, t) => [x + u * cs + v * sn, y + t, z - u * sn + v * cs];
  solids.paint(hue < 0.5 ? STEEL : RUST);
  for (const u of [-1, 1]) for (const v of [-1, 1]) {
    const [px, , pz] = at(u * (w / 2 - 0.1), v * (d / 2 - 0.1), 0);
    solids.box({ x: px, y, z: pz, w: 0.07, h: h - 0.05 - (u > 0 ? 0.28 : 0), d: 0.07, ry }, '+x -x +z -z');
  }
  solids.paint(SHADES[Math.floor(hue * 97) % SHADES.length], KIND.corrugated);
  const p = w / 2 + 0.15, q = d / 2 + 0.15, low = h - 0.3, uvs = [-q, q, 0, w];
  solids.quad(at(p, q, low), at(p, -q, low), at(-p, -q, h), at(-p, q, h), uvs);
  solids.quad(at(p, -q, low), at(p, q, low), at(-p, q, h), at(-p, -q, h), uvs);
}

// The steel frame that carried a sign: posts with struts behind and rails across
function addFrame(solids, { x, y, z, w, d, h, ry }) {
  const cs = Math.cos(ry), sn = Math.sin(ry), n = Math.max(2, Math.round(d / 2.6));
  const at = (u, v, t) => [x + u * cs + v * sn, y + t, z - u * sn + v * cs];
  solids.paint(STEEL);
  const front = w / 2 - 0.06;
  for (let i = 0; i <= n; i++) {
    const v = (i / n - 0.5) * (d - 0.1), [px, , pz] = at(front, v, 0);
    solids.box({ x: px, y, z: pz, w: 0.1, h, d: 0.1, ry }, '+x -x +z -z');
    // The strut leans against the post from behind
    const s = 0.04, foot = -w / 2 + 0.1, up = h * 0.7;
    for (const [e, f] of [[-s, s], [s, -s]]) {
      solids.quad(at(foot, v + e, 0), at(foot, v + f, 0), at(front, v + f, up), at(front, v + e, up));
      solids.quad(at(foot + s + e, v, 0), at(foot + s + f, v, 0), at(front - s + f, v, up), at(front - s + e, v, up));
    }
  }
  for (const t of [0.25, 0.62, 1]) {
    const [px, , pz] = at(front, 0, 0);
    solids.box({ x: px, y: y + h * t - 0.08, z: pz, w: 0.07, h: 0.08, d, ry }, '+x -x +y -y');
  }
}

/** Adds the merged skyline of `records` ({ b, fixtures }) to `group`, a mesh per CELL */
let _skylineMaterial = null; // (all areas share it, like those of the pools below)
function* buildSkyline(group, records) {
  const material = _skylineMaterial ??= fittingMaterial(['plain', 'wall', 'litWall', 'door', 'lamp', 'glow', 'green', 'corrugated', 'glass', 'litGlass']);
  const cells = new Map();
  yield* inSlices(records, 100, ({ b, fixtures: f }) => {
    const key = Math.floor(b.cx / CELL) + ',' + Math.floor(b.cz / CELL);
    let solids = cells.get(key);
    if (!solids) cells.set(key, (solids = new Solids(16384)));
    const wall = wallColor(b), mosque = b.style === STYLE.mosque;
    solids.paint(wall, KIND.wall);
    for (const stretch of f.stretches) addParapet(solids, stretch, f.top, f.parapet);
    if (f.merlons) for (const stretch of f.stretches) addMerlons(solids, stretch, f.top + f.parapet, PARAPET_THICKNESS);
    for (const room of f.rooms) addRoom(solids, room, wall);
    f.shades.forEach((shade) => addShade(solids, shade));
    f.frames.forEach((frame) => addFrame(solids, frame));
    if (mosque) {
      const paint = { wall: [wall, KIND.wall], smooth: [wall, KIND.plain], glow: [wall, KIND.glow], rail: [RUST, KIND.plain],
        arch: [new THREE.Color(0x3d3a33), KIND.litGlass], lamp: [new THREE.Color(0x4a5148), KIND.green] };
      if (f.dome) addDome(solids, f.dome, paint);
      if (f.minaret) addMinaret(solids, f.minaret, paint);
    }
  });
  let first = null;
  for (const solids of cells.values()) {
    if (!solids.triangles) continue;
    const geometry = solids.build();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'RoofscapeChunk';
    mesh.castShadow = mesh.receiveShadow = true;
    // Its shadow falls with the building's, and it goes where it is too fine to see (scene-culling.js)
    mesh.userData.shadowStandIn = true;
    mesh.userData.cullDistance = SKYLINE_DISTANCE;
    if (first) mesh.userData.sharesPipelineWith = first;
    else first = mesh;
    group.add(mesh);
    yield;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The streamed instances: geometry around the middle of the foot, in metres where the pool does not scale it
// ---------------------------------------------------------------------------------------------------------------------
const white = new THREE.Color(1, 1, 1);
const gray = (v) => new THREE.Color(v, v, v);

// A polyethylene tank on a low stand, 1 m across and 1 m high with it; the far ones, with few sides, go without
function tankGeometry(sides) {
  const s = new Solids(), near = sides > 8;
  if (near) {
    s.paint(gray(0.33), KIND.plain);
    s.box({ x: 0, y: 0, z: 0, w: 0.78, h: 0.24, d: 0.78 }, '+x -x +z -z');
  }
  s.paint(white, KIND.tank);
  s.lathe(0, 0, [[0.5, near ? 0.22 : 0.1], [0.5, 0.82]], sides, 0, true);
  s.lathe(0, 0, near ? [[0.5, 0.82], [0.4, 0.92], [0.13, 0.98], [0, 1]] : [[0.5, 0.82], [0.33, 0.95], [0, 1]], sides, 0, true);
  return s.build();
}

// A dish 1 m across on a mast that ends far below, in the roof: it looks along +x, 48 degrees up
function dishGeometry() {
  const s = new Solids(), sides = 8, tilt = 48 * Math.PI / 180, cs = Math.cos(tilt), sn = Math.sin(tilt);
  // out: along the axis; r, a: around it
  const at = (out, r, a) => { const u = Math.cos(a) * r; return [out * cs - u * sn, out * sn + u * cs, Math.sin(a) * r]; };
  const rings = [[-0.14, 0], [-0.1, 0.27], [0.02, 0.5]];
  s.paint(white, KIND.plain);
  for (let i = 0; i < sides; i++) {
    const p = (i / sides) * Math.PI * 2, q = ((i + 1) / sides) * Math.PI * 2;
    for (let k = 0; k < 2; k++) {
      const [o0, r0] = rings[k], [o1, r1] = rings[k + 1];
      s.quad(at(o1, r1, p), at(o1, r1, q), at(o0, r0, q), at(o0, r0, p));
      if (!r0) s.triangles--; // in the middle its second half is a point
    }
  }
  s.paint(gray(0.35), KIND.plain);
  // The arm with the receiver at the focus, a flat bar seen from both sides
  s.quad(at(-0.1, -0.46, 0), at(-0.1, -0.42, 0), at(0.42, 0.02, 0), at(0.42, -0.02, 0));
  s.box({ x: 0.42 * cs, y: 0.42 * sn - 0.05, z: 0, w: 0.09, h: 0.1, d: 0.09 });
  s.lathe(-0.12 * cs, 0, [[0.035, -1.7], [0.035, -0.1]], 4);
  return s.build();
}

// The outdoor unit of a split air conditioner, its fan to +x, with the brackets and the drain pipe it has on a wall
function unitGeometry() {
  const s = new Solids(), { w, d, h } = UNIT;
  s.paint(white, KIND.grille);
  s.box({ x: 0, y: 0, z: 0, w, h, d }, '+x');
  s.paint(gray(0.92), KIND.plain);
  s.box({ x: 0, y: 0, z: 0, w, h, d }, '+z -z +y -y');
  s.paint(gray(0.4), KIND.plain);
  for (const z of [-0.3, 0.3]) {
    s.quad([-0.2, 0, z], [0.15, 0, z], [0.15, -0.03, z], [-0.2, -0.24, z]);
    s.quad([0.15, 0, z + 0.03], [-0.2, 0, z + 0.03], [-0.2, -0.24, z + 0.03], [0.15, -0.03, z + 0.03]);
  }
  s.paint(gray(0.7), KIND.plain);
  s.box({ x: -0.17, y: -0.42, z: 0.38, w: 0.035, h: 0.5, d: 0.035 }, '+x +z -z');
  return s.build();
}

// A balcony 1 m deep (x) and wide (z), its floor at y 0. Outside and inside of the balustrade are drawn apart, for the
// bars of the railed ones are holes in both
function balconyGeometry() {
  const s = new Solids(), slab = 0.17, t = 0.08, tz = 0.035, h = 1;
  s.paint(white, KIND.rail);
  const front = 22, side = 9; // bars
  const face = ([ax, az], [bx, bz], y0, n) =>
    s.quad([ax, y0, az], [bx, y0, bz], [bx, h, bz], [ax, h, az], [-n / 2, n / 2, 0, h - y0]);
  face([0.5, 0.5], [0.5, -0.5], -slab, front);
  face([-0.5, 0.5], [0.5, 0.5], -slab, side);
  face([0.5, -0.5], [-0.5, -0.5], -slab, side);
  face([0.5 - t, -0.5], [0.5 - t, 0.5], 0, front);
  face([0.5, 0.5 - tz], [-0.5, 0.5 - tz], 0, side);
  face([-0.5, -0.5 + tz], [0.5, -0.5 + tz], 0, side);
  const flat = (x0, x1, z0, z1, y) => s.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]);
  flat(0.5 - t, 0.5, -0.5, 0.5, h);
  flat(-0.5, 0.5 - t, 0.5 - tz, 0.5, h);
  flat(-0.5, 0.5 - t, -0.5, -0.5 + tz, h);
  s.paint(gray(0.72), KIND.plain);
  flat(-0.5, 0.5 - t, -0.5 + tz, 0.5 - tz, 0);
  s.paint(gray(0.85), KIND.plain);
  s.box({ x: 0, y: -slab, z: 0, w: 1, h: slab, d: 1 }, '-y');
  return s.build();
}

// A closed bay 1 m deep, wide and high under a sloping top with eaves, on two brackets: of timber or aluminium
const BAY = { w: 2.2, d: 0.9, h: 2.65 };
function bayGeometry() {
  const s = new Solids();
  s.paint(white, KIND.bay);
  const face = ([ax, az], [bx, bz], n) =>
    s.quad([ax, 0, az], [bx, 0, bz], [bx, 1, bz], [ax, 1, az], [-n / 2, n / 2, 0, BAY.h]);
  face([0.5, 0.5], [0.5, -0.5], BAY.w);
  face([-0.5, 0.5], [0.5, 0.5], BAY.d);
  face([0.5, -0.5], [-0.5, -0.5], BAY.d);
  s.paint(white, KIND.bayTrim);
  const x = 0.6, z = 0.53;
  s.quad([-0.5, 1.03, z], [x, 1, z], [x, 1, -z], [-0.5, 1.03, -z]);
  s.quad([x, 0.96, z], [x, 0.96, -z], [x, 1, -z], [x, 1, z]);
  s.box({ x: 0, y: 0, z: 0, w: 1, h: 1, d: 1 }, '-y');
  for (const side of [-0.36, 0.36]) s.box({ x: -0.15, y: -0.1, z: side, w: 0.7, h: 0.1, d: 0.05 }, '+x +z -z -y');
  return s.build();
}

// Two T-posts with lines and a wash, 1 m wide and long
function laundryGeometry() {
  const s = new Solids();
  s.paint(gray(0.4), KIND.plain);
  for (const z of [-0.49, 0.49]) {
    s.box({ x: 0, y: 0, z, w: 0.04, h: 1.7, d: 0.02 }, '+x -x +z -z');
    s.box({ x: 0, y: 1.66, z, w: 0.9, h: 0.04, d: 0.02 }, '+x -x +z -z +y');
  }
  const pieces = [[-0.4, -0.38, -0.12, 0.95], [-0.4, -0.05, 0.12, 0.6], [-0.4, 0.17, 0.42, 0.8], [0, -0.42, -0.2, 0.7],
    [0.4, -0.3, 0.05, 1], [0.4, 0.12, 0.26, 0.65], [0, 0.05, 0.34, 0.9]]; // line, from, to, length
  for (const x of [-0.4, 0, 0.4]) s.box({ x, y: 1.66, z: 0, w: 0.012, h: 0.012, d: 0.98 }, '+x -x');
  pieces.forEach(([x, z0, z1, drop], i) => {
    s.paint(CLOTHES[i % CLOTHES.length], KIND.plain);
    const y = 1.66;
    s.quad([x, y - drop, z1], [x, y - drop, z0], [x, y, z0], [x, y, z1]);
    s.quad([x, y - drop, z0], [x, y - drop, z1], [x, y, z1], [x, y, z0]);
  });
  return s.build();
}

// Rooftop chillers: fans on top, louvres round the sides
function chillerMaterial() {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.52, metalness: 0.45 });
  material.colorNode = Fn(() => {
    const u = uv();
    const isTop = step(0.7, normalWorldGeometry.y);
    const fanDist = min(length(u.sub(vec2(0.3, 0.5))), length(u.sub(vec2(0.7, 0.5))));
    const inFanWell = smoothstep(0.19, 0.17, fanDist);
    // Average subpixel slats and fan rings instead of letting them shimmer at a distance.
    const fanCoord = fanDist.mul(16.0);
    const fanRing = filteredPulse(fract(fanCoord), 0.4835, 0.5165, fwidth(fanCoord)).mul(inFanWell);
    const topCol = mix(color(0xa9aeae), color(0x1b2026), inFanWell.mul(0.82).sub(fanRing.mul(0.45)));

    const inLouverBox = step(0.12, u.x).mul(step(u.x, 0.88)).mul(step(0.18, u.y)).mul(step(u.y, 0.82));
    const slatCoord = u.y.mul(14.0);
    const louverSlat = filteredPulse(fract(slatCoord), 0.45, 1.0, fwidth(slatCoord)).mul(inLouverBox);
    const panelSeam = smoothstep(0.03, 0.0, abs(fract(u.x.mul(3.0)).sub(0.5)));
    const sideCol = mix(color(0xa3a7a6), color(0x3a4046), max(louverSlat.mul(0.72), panelSeam.mul(0.35)));
    return mix(sideCol, topCol, isTop);
  })();
  return material;
}

const IVORY = new THREE.Color(0xe2d5b4), TANK_WHITE = new THREE.Color(0xeef0ee);
const mixed = new THREE.Color();
// Casings and dishes yellow and dull with age
const aged = (age) => mixed.setRGB(0.86, 0.86, 0.84).lerp(new THREE.Color(0.52, 0.48, 0.4), age * age);

// The pools: `list` names the placements, `capacity` how many can be out, `radius` how far (m), `place(item)` the scale
// [x, y, z] and `look(item, b)` the colour and variant (0..1) of an instance; what stands `onRoof` casts no shadows where
// the reach is cut (setReach): they fall on roofs nobody sees from the street
const POOLS = [
  { name: 'Tanks', list: 'tanks', capacity: 400, radius: 110, onRoof: true, geometry: () => tankGeometry(12), kinds: ['plain', 'tank'],
    place: (t) => [t.w, t.h, t.d], look: (t) => [t.ivory ? IVORY : TANK_WHITE, 0] },
  { name: 'FarTanks', list: 'tanks', capacity: 2600, from: 110, radius: 460, onRoof: true, geometry: () => tankGeometry(6), kinds: ['tank'],
    place: (t) => [t.w, t.h, t.d], look: (t) => [t.ivory ? IVORY : TANK_WHITE, 0] },
  { name: 'Dishes', list: 'dishes', capacity: 900, radius: 270, geometry: dishGeometry, kinds: ['plain'], shadow: false,
    options: { side: THREE.DoubleSide, roughness: 0.6 },
    place: (t) => [t.w, t.w, t.w], look: (t) => [aged(t.age), 0] },
  { name: 'AirConditioners', list: 'units', capacity: 2400, radius: 230, geometry: unitGeometry, kinds: ['plain', 'grille'],
    options: { roughness: 0.6 },
    place: () => [1, 1, 1], look: (t) => [aged(t.age), 0] },
  { name: 'Chillers', list: 'chillers', capacity: 700, radius: 640, onRoof: true, material: chillerMaterial,
    geometry: () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
    place: (t) => [t.w, t.h, t.d] },
  { name: 'Balconies', list: 'balconies', capacity: 2400, radius: 440, geometry: balconyGeometry, kinds: ['plain', 'rail'],
    options: { alphaToCoverage: true },
    place: (t) => [t.w, 1, t.d], look: (t, b) => [wallColor(b), t.railed ? (b.tint % 3 ? 0.7 : 1) : 0] },
  { name: 'Bays', list: 'bays', capacity: 1200, radius: 440, geometry: bayGeometry, kinds: ['bay', 'bayTrim'],
    place: (t) => [t.w, t.h, t.d], look: (t, b) => [wallColor(b), (t.timber ? 0.67 : 0) + (t.lit > 0.62 ? 0.33 : 0)] },
  { name: 'Clotheslines', list: 'laundry', capacity: 160, radius: 260, geometry: laundryGeometry, kinds: ['plain'],
    place: (t) => [t.w, 1, t.d], look: (t) => [gray(0.75 + 0.25 * t.hue), 0] }
];

// Every placement of a list in the city as instances ready to be copied, those of record i at start[i] .. start[i + 1]
function compileList(records, { list, place, look }) {
  const start = new Uint32Array(records.length + 1);
  records.forEach((r, i) => { start[i + 1] = start[i] + r.fixtures[list].length; });
  const total = start[records.length], matrices = new Float32Array(total * 16), fittings = new Uint8Array(total * 4);
  let m = 0, f = 0;
  for (const { b, fixtures } of records) {
    for (const item of fixtures[list]) {
      const [sx, sy, sz] = place(item), cs = Math.cos(item.ry), sn = Math.sin(item.ry);
      matrices[m] = cs * sx;
      matrices[m + 2] = -sn * sx;
      matrices[m + 5] = sy;
      matrices[m + 8] = sn * sz;
      matrices[m + 10] = cs * sz;
      matrices[m + 12] = item.x;
      matrices[m + 13] = item.y;
      matrices[m + 14] = item.z;
      matrices[m + 15] = 1;
      m += 16;
      if (!look) continue;
      const [c, variant] = look(item, b);
      fittings[f++] = packed(c.r);
      fittings[f++] = packed(c.g);
      fittings[f++] = packed(c.b);
      fittings[f++] = Math.round(variant * 255);
    }
  }
  return { start, matrices, fittings };
}

const _poolMaterials = new Map();

/**
 * Builds the fittings of the buildings `records` ({ b, fixtures: see placeFixtures }) into `group`. The instances
 * stream around the player: begin(), add(i, distance) for the records nearby, the nearest first, then end(). In slices.
 */
function* createRoofDetails(group, records) {
  yield* buildSkyline(group, records);
  const lists = new Map();
  const pools = [];
  for (const pool of POOLS) {
    if (!lists.has(pool.list)) lists.set(pool.list, compileList(records, pool));
    const geometry = pool.geometry();
    if (!_poolMaterials.has(pool.name)) _poolMaterials.set(pool.name, pool.material?.() ?? fittingMaterial(pool.kinds, { instanced: true, ...pool.options }));
    const material = _poolMaterials.get(pool.name);
    const mesh = new THREE.InstancedMesh(geometry, material, pool.capacity);
    mesh.name = pool.name;
    // Static usage on purpose, as in trees.js: three.js uploads a dynamic buffer again in every pass of every frame, end()
    // only what changed
    const fitting = new THREE.InstancedBufferAttribute(new Uint8Array(pool.capacity * 4), 4, true);
    if (pool.look) geometry.setAttribute('fitting', fitting);
    mesh.castShadow = pool.shadow !== false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    group.add(mesh);
    pools.push({ ...pool, ...lists.get(pool.list), mesh, fitting, count: 0 });
    yield;
  }

  return {
    // The share of their radius within which the fittings show, from the next begin() on
    setReach(share) {
      pools.forEach((pool, i) => {
        pool.radius = POOLS[i].radius * share;
        pool.mesh.castShadow = pool.shadow !== false && !(pool.onRoof && share < 0.7);
      });
    },
    begin() {
      for (const pool of pools) pool.count = 0;
    },
    add(record, distance) {
      for (const pool of pools) {
        if (distance > pool.radius || distance < (pool.from ?? 0)) continue;
        const first = pool.start[record], n = Math.min(pool.start[record + 1] - first, pool.capacity - pool.count);
        if (n <= 0) continue;
        const out = pool.mesh.instanceMatrix.array, at = pool.count * 16;
        out.set(pool.matrices.subarray(first * 16, (first + n) * 16), at);
        pool.fitting.array.set(pool.fittings.subarray(first * 4, (first + n) * 4), pool.count * 4);
        // They grow over the outer sixth of the radius instead of appearing all at once
        const size = Math.min(1, (pool.radius - distance) / (pool.radius / 6) + 0.05);
        if (size < 1) for (let i = at; i < at + n * 16; i += 16) for (let k = 0; k < 11; k++) out[i + k] *= size;
        pool.count += n;
      }
    },
    // Only the instances in use cross the GPU queue
    end() {
      for (const { mesh, fitting, count } of pools) {
        mesh.count = count;
        if (!count) continue;
        for (const attribute of [mesh.instanceMatrix, fitting]) {
          attribute.clearUpdateRanges();
          attribute.addUpdateRange(0, count * attribute.itemSize);
          attribute.needsUpdate = true;
        }
      }
    }
  };
}

export { createRoofDetails };
