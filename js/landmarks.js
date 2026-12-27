import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, color, attribute, uniform, positionWorld, positionLocal, positionGeometry, positionView,
  normalWorldGeometry, cameraPosition,
  abs, clamp, cross, dot, floor, fract, fwidth, length, max, mix, normalize, pow, reflect, sin, smoothstep, step
} from 'three/tsl';
import { cityUniforms, filteredPulse, shopNightFactor, tableNoise } from './tsl-materials.js';
import { photoSurface, photoNormal } from './photo-surface.js';

// Landmarks modelled by hand on their mapped places: the Bahrain World Trade Center with its three wind turbines, the
// gate Bab Al Bahrain and the twin towers of the Financial Harbour. Their entries in the building data have the style
// `landmark` (tools/data/bahrain/building-looks.csv), which buildings.js skips: walls, roofs and colliders come from here.
//
// Everything that stands still is one merged mesh per landmark and shares one material, which tells white panels,
// render and the kinds of glass apart by a vertex attribute (SURFACE). Real steps, bands and frames make the detail
// near by; what is finer (storeys, panes, lattices) is painted in the shader and settles to its mean below a pixel.

const D2R = Math.PI / 180;
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const pairs = (list) => list.slice(1).map((b, i) => [list[i], b]); // neighbours in a list
const lerp = (a, b, t) => a + (b - a) * t;
const lerp2 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// ============================================================================
// GEOMETRY
// ============================================================================

// How a face is drawn. The two coordinates of a face count panes or panels across and storeys up.
const SURFACE = {
  render: 0, // painted render, matt
  panel: 1, // painted metal or concrete panels
  metal: 2, // gilding and bare metal
  glass: 3, // storeys of panes behind a floor edge
  lattice: 4, // the sails' glass over their diagonal bracing
  bands: 5, // the terraces of the front seen from afar: parapets and glass on one plane
  shell: 6, // the stepped flanks seen from afar: panels and the dark gap under each
  light: 7 // shines at night
};

const linear = (hex) => new THREE.Color(hex).toArray();

/** Collects flat quads and triangles for one merged geometry. */
class Faces {
  constructor() {
    this.position = [];
    this.normal = [];
    this.tint = []; // linear colour, floodlight at night
    this.face = []; // panes across, storeys up, SURFACE
    this.beam = () => 1; // how much of the floodlight reaches a point
  }

  // Three or four corners in order round the face. `out`: a point the face looks away from, or a direction { dir }.
  // `at`: the coordinates [across, up] of each corner, `shade`: how much light reaches each, for what lies deep.
  add(points, out, look, at = null, shade = null) {
    const [a, b, c, d = null] = points;
    const p = d || a, q = d ? c : b; // the diagonals give a twisted quad its mean normal
    const e = d ? [c[0] - a[0], c[1] - a[1], c[2] - a[2]] : [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const f = d ? [d[0] - b[0], d[1] - b[1], d[2] - b[2]] : [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    const size = Math.hypot(...n);
    if (size < 1e-6) return;
    const away = out.dir || [(p[0] + q[0]) / 2 - out[0], (p[1] + q[1]) / 2 - out[1], (p[2] + q[2]) / 2 - out[2]];
    const flip = n[0] * away[0] + n[1] * away[1] + n[2] * away[2] < 0;
    n = n.map((v) => (flip ? -v : v) / size);
    for (const i of flip ? (d ? [0, 2, 1, 0, 3, 2] : [0, 2, 1]) : (d ? [0, 1, 2, 0, 2, 3] : [0, 1, 2])) {
      this.position.push(...points[i]);
      this.normal.push(...n);
      const lit = shade ? shade[i] : 1;
      this.tint.push(...look.color.map((c) => c * lit), (look.flood || 0) * this.beam(points[i]));
      this.face.push(...(at ? at[i] : [0.5, 0.5]), look.surface);
    }
  }

  // A closed bar with the section `quad` (four corners) swept from `a` to `b`, both lists of four points
  bar(a, b, look, caps = true) {
    const mid = [0, 1, 2].map((k) => [...a, ...b].reduce((s, p) => s + p[k], 0) / 8);
    for (let i = 0; i < 4; i++) this.add([a[i], a[(i + 1) % 4], b[(i + 1) % 4], b[i]], mid, look);
    if (caps) for (const end of [a, b]) this.add(end, mid, look);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 4));
    g.setAttribute('aFace', new THREE.Float32BufferAttribute(this.face, 3));
    g.computeBoundingSphere();
    return g;
  }
}

// A smooth curve through [x, y] points (Catmull-Rom on uneven steps), straight on beyond its ends
function curve(points) {
  const n = points.length;
  const slope = (i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
    return (b[1] - a[1]) / (b[0] - a[0]);
  };
  return (x) => {
    let i = 0;
    while (i < n - 2 && x > points[i + 1][0]) i++;
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    const w = x1 - x0, t = (x - x0) / w;
    if (t < 0) return y0 + slope(i) * (x - x0);
    if (t > 1) return y1 + slope(i + 1) * (x - x1);
    const t2 = t * t, t3 = t2 * t;
    return y0 * (2 * t3 - 3 * t2 + 1) + slope(i) * w * (t3 - 2 * t2 + t) + y1 * (3 * t2 - 2 * t3) + slope(i + 1) * w * (t3 - t2);
  };
}

// The outline of a set of [x, z] points as a collider between two heights
function prismCollider(points, minY, maxY) {
  const hull = convexHull(points);
  const xs = hull.map((p) => p[0]), zs = hull.map((p) => p[1]);
  return {
    minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs), minY, maxY,
    polygon: { outer: hull.map(([x, z]) => ({ x, z })), holes: [] }
  };
}

function convexHull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length > 1) {
        const a = h[h.length - 2], b = h[h.length - 1];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-9) break;
        h.pop();
      }
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

// ============================================================================
// MATERIAL
// ============================================================================

let _material = null;

/** The one material of everything that stands still; see SURFACE. */
function landmarkMaterial() {
  if (_material) return _material;
  const mat = new THREE.MeshStandardNodeMaterial();
  const tint = attribute('aTint', 'vec4');
  const face = attribute('aFace', 'vec3');
  const at = face.xy;
  const kind = face.z;
  const is = (k) => step(abs(kind.sub(k)), 0.5); // 1 on faces of that kind
  const fw = fwidth(at).max(1e-4);
  const cell = floor(at);
  const inCell = fract(at);
  const hash = (p) => fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453));
  const night = shopNightFactor();

  const isGlass = is(SURFACE.glass), isLattice = is(SURFACE.lattice);
  const isBands = is(SURFACE.bands), isShell = is(SURFACE.shell);
  const isMetal = is(SURFACE.metal), isPanel = is(SURFACE.panel), isLight = is(SURFACE.light);

  // Storeys of panes: the edge of the floor below each, mullions between them
  const floorEdge = filteredPulse(inCell.y, 0.0, 0.2, fw.y);
  const mullion = filteredPulse(inCell.x, 0.0, 0.06, fw.x);
  const pane = float(1.0).sub(max(floorEdge, mullion));
  // From afar: the share of a storey that is parapet (front) or panel (flanks), as the stepped geometry has it
  const parapet = filteredPulse(inCell.y, 0.0, 0.36, fw.y);
  const course = filteredPulse(inCell.y, 0.0, 0.8, fw.y);
  const solid = max(isBands.mul(parapet), isShell.mul(course));
  const glazed = clamp(isGlass.add(isLattice).add(isBands).add(isShell), 0.0, 1.0).mul(float(1.0).sub(solid));

  // The bracing behind the sails: two families of diagonals and a purlin every storey
  const diagonals = vec2(at.x.add(at.y), at.x.sub(at.y)).mul(0.5);
  const diagonalWidth = fwidth(diagonals);
  const bracing = max(
    filteredPulse(fract(diagonals.x), 0.0, 0.055, diagonalWidth.x),
      filteredPulse(fract(diagonals.y), 0.0, 0.055, diagonalWidth.y)
  );

  // The grain of the gate's plaster, where the device is given it
  const isRender = is(SURFACE.render);
  const plaster = photoSurface('plaster', 0.6)?.toVar();
  if (plaster) mat.normalNode = photoNormal(plaster, isRender);

  const toEye = normalize(cameraPosition.sub(positionWorld));
  const facing = clamp(abs(dot(toEye, normalWorldGeometry)), 0.0, 1.0);
  const fresnel = pow(float(1.0).sub(facing), 3.0);

  mat.colorNode = Fn(() => {
    const base = tint.rgb;
    const white = color(0xdfe3e4);
    // Panels: hairline joints; render: faint blotches and a darker foot
    const joint = max(filteredPulse(inCell.x, 0.0, 0.02, fw.x), filteredPulse(inCell.y, 0.0, 0.03, fw.y)).mul(isPanel);
    // Plaster: broad blotches, faint runs of dirt down the wall and a stained foot, all of it the grain of the photograph
    const p = positionWorld, along = p.x.mul(normalWorldGeometry.z).sub(p.z.mul(normalWorldGeometry.x));
    const blotch = tableNoise(vec2(along.mul(0.21), p.y.mul(0.17))).x;
    const runs = tableNoise(vec2(along.mul(2.3), p.y.mul(0.13))).y;
    const foot = smoothstep(1.1, 0.0, p.y.sub(0.1)).mul(tableNoise(vec2(along.mul(1.3), p.y.mul(1.7))).z);
    const dirt = blotch.mul(0.09).add(smoothstep(0.45, 1.0, runs).mul(0.16)).add(foot.mul(0.3)).mul(isRender);
    const cladding = base.mul(float(1.0).sub(joint.mul(0.22))).mul(mix(vec3(1.0), vec3(0.78, 0.7, 0.58), dirt))
      .mul(plaster ? mix(float(1.0), plaster.w, isRender.mul(0.55)) : 1.0);

    // Glass mirrors the sky it faces (the environment adds its own share through the metalness below)
    const up = reflect(toEye.negate(), normalWorldGeometry).y;
    const sky = mix(cityUniforms.uSkyHorizonColor, cityUniforms.uSkyTopColor, clamp(up.mul(1.3).add(0.1), 0.0, 1.0));
    const tone = hash(cell.add(3.7)).sub(0.5).mul(0.14).mul(smoothstep(0.7, 0.2, max(fw.x, fw.y))).add(1.0);
    const lit = mix(base.mul(tone), sky, fresnel.mul(0.75).add(0.12));
    const framed = mix(lit, base.mul(0.42), floorEdge.mul(0.75).max(mullion.mul(0.5)).mul(isGlass));
    const braced = mix(framed, mix(base, white, 0.55), bracing.mul(isLattice).mul(0.75));
    const purlins = mix(braced, base.mul(0.7), floorEdge.mul(isLattice).mul(0.35));
    const gap = mix(purlins, color(0x8b969b).mul(0.9), isShell);
    return mix(mix(cladding, gap, clamp(isGlass.add(isLattice).add(isBands).add(isShell), 0.0, 1.0)), white, solid);
  })();

  mat.roughnessNode = mix(mix(float(0.8), float(0.42), isPanel), float(0.3), isMetal)
    .mul(float(1.0).sub(glazed)).add(glazed.mul(0.12));
  mat.metalnessNode = glazed.mul(0.6).add(isMetal.mul(0.45));

  // At night: rooms behind the panes, lamps, and the floodlights on the white parts
  mat.emissiveNode = Fn(() => {
    const seen = smoothstep(0.35, 0.9, max(fw.x, fw.y)); // rooms merge into their mean
    const room = hash(cell.add(vec2(0.0, 41.3)));
    const storey = hash(vec2(cell.y, 7.1)).mul(0.32).add(0.05); // some floors work late
    const rooms = mix(step(float(1.0).sub(storey), room), float(0.21), seen);
    const tone = mix(color(0xffd9a0), color(0xdcebff), hash(cell.add(19.4)));
    const window = max(isGlass, max(isBands, isShell.mul(0.5))).mul(glazed).mul(pane);
    const inside = tone.mul(rooms).mul(window).mul(cityUniforms.uInteriorGlow).mul(night.mul(0.45).add(0.1));
    const flood = tint.rgb.mul(color(0xfff0dc)).mul(tint.a).mul(night).mul(float(1.0).sub(isLight))
      .mul(mix(mix(float(1.0), solid, clamp(isBands.add(isShell), 0.0, 1.0)), bracing, isLattice));
    // White walls in the shade glow with the light off the sunlit ground
    const bounce = tint.rgb.mul(color(0xffdcae)).mul(cityUniforms.uCanyonBounce).mul(max(is(SURFACE.render),
      isMetal)).mul(0.24)
      .mul(float(1.0).sub(max(normalWorldGeometry.y, 0.0)));
    return inside.add(flood).add(bounce).add(tint.rgb.mul(isLight).mul(tint.a).mul(mix(float(0.12), float(1.0), night)));
  })();

  _material = mat;
  return mat;
}

// ============================================================================
// BAHRAIN WORLD TRADE CENTER
// ============================================================================

// The plan and its taper come from six photographs taken from different sides: their cameras and the lines of the two
// towers were solved together, with the towers as each other's mirror image across the wind's channel (they fit to
// about a metre). Each tower is a lens in plan. Its sharp edge, the keel, stands upright at the gap; its blunt end,
// the front, slopes in all the way up to meet the keel at the tip. `u` runs from the keel to the front, `v` sideways.
const WTC = {
  x: 583.5, z: -619, // between the keels
  gap: 29.4, // the bridges are 31.7 m long and reach into both keels
  channel: 330.5 * D2R, // bearing of the axis between the towers: it opens towards the sea wind
  splay: 60.5 * D2R, // from there to each tower's axis
  height: 240,
  storey: 3.8, first: 3, // floor levels: 3 + 3.8 n; every fifth has a deep white beam, and three of these the bridges
  bridges: [60, 98, 136],
  apex: 180, // where the frame along the front meets the one beside the keel's glass
  peak: 131, // top of the stepped flanks
  terraces: 40, // storeys with parapets across the front, all glass above
  rotor: 14.5 // radius
};
const wtcFrontU = (h) => 59.5 * (1 - h / WTC.height);
const wtcFrontV = curve([[0, 3.2], [20, 4.9], [60, 7.6], [100, 9.3], [130, 9.8], [150, 9.4], [180, 7.9], [200, 6.1],
  [220, 3.5], [240, 0]]);
const wtcKeelU = curve([[0, 12], [60, 10.8], [100, 11], [130, 12.1], [150, 13.2], [180, 14.88]]);
const wtcKeelV = curve([[0, 8.6], [60, 7.9], [100, 7.5], [130, 7.5], [180, 7.9]]);
const wtcFlankU = curve([[0, 19.4], [30, 19], [60, 20], [100, 24.6], [131, 29.4]]);
const wtcFlankV = curve([[0, 10.3], [60, 11.2], [100, 11.9], [131, 12.2]]);
const wtcEdgeU = (h) => wtcFrontU(h) + 4.4 - 2.4 * h / WTC.peak;
const wtcEdgeV = curve([[0, 7], [20, 9.3], [60, 12.3], [100, 13.6], [131, 13.3]]);

// The two towers: their keel, and unit vectors along the plan axes; side 1 is towards the sea, -1 towards the city
function wtcTowers() {
  return [1, -1].map((east) => {
    const across = WTC.channel + Math.PI / 2;
    const axis = WTC.channel + east * WTC.splay, side = axis - east * Math.PI / 2;
    const kx = WTC.x + east * Math.sin(across) * WTC.gap / 2, kz = WTC.z - east * Math.cos(across) * WTC.gap / 2;
    const at = (u, v, h) => [
      kx + Math.sin(axis) * u + Math.sin(side) * v, h, kz - Math.cos(axis) * u - Math.cos(side) * v
    ];
    return { east, at };
  });
}

// The flank's outline on one side at height h, from its edge by the keel's glass (t = 0) to its edge at the front (1)
function wtcFlank(h, t, inset = 0) {
  const bulge = lerp(2.4, 0.5, h / WTC.peak);
  return [
    lerp(wtcFlankU(h), wtcEdgeU(h), t),
    lerp(wtcFlankV(h), wtcEdgeV(h), t) + bulge * 4 * t * (1 - t) - inset
  ];
}

const WTC_LOOKS = {
  frame: { color: linear(0xe6e8e8), surface: SURFACE.panel, flood: 0.75 },
  parapet: { color: linear(0xdfe3e4), surface: SURFACE.panel, flood: 0.6 },
  course: { color: linear(0xcdd3d6), surface: SURFACE.panel, flood: 0.4 },
  gap: { color: linear(0x8b969b), surface: SURFACE.glass },
  soffit: { color: linear(0x8b9296), surface: SURFACE.panel },
  sail: { color: linear(0x55809f), surface: SURFACE.lattice, flood: 1.1 },
  crest: { color: linear(0xaebac0), surface: SURFACE.lattice, flood: 1.1 }, // the front of the tip: open, white bracing
  side: { color: linear(0x3d6663), surface: SURFACE.glass },
  front: { color: linear(0x346488), surface: SURFACE.glass },
  drum: { color: linear(0x2c4250), surface: SURFACE.glass },
  slot: { color: linear(0x353e44), surface: SURFACE.panel },
  pane: { color: linear(0x5d686e), surface: SURFACE.panel },
  bands: { color: linear(0x346488), surface: SURFACE.bands, flood: 0.6 },
  shell: { color: linear(0xcdd3d6), surface: SURFACE.shell, flood: 0.4 },
  steel: { color: linear(0x8f979b), surface: SURFACE.panel, flood: 0.35 },
  beacon: { color: linear(0xff2a18), surface: SURFACE.light, flood: 3 }
};

const wtcFloor = (n) => WTC.first + WTC.storey * n;
// At night floodlights shine up from the podium and again from the flanks' peaks
const wtcBeam = ([, y]) => Math.max(0.1, Math.exp(-Math.max(0, y - 10) / 48),
  y > WTC.peak + 1 ? 0.75 * Math.exp((WTC.peak - y) / 38) : 0);

// What both levels of detail share: glass of keel, sides and tip, white frames and beams
function wtcBody(f, tower) {
  const { at } = tower;
  const L = WTC_LOOKS;
  const storeyAt = (h) => (h - WTC.first) / WTC.storey;
  const heart = (h) => at(wtcFrontU(h) * 0.45, 0, h); // inside the tower: faces look away from it
  const strip = (levels, from, to, look, bay) => {
    for (let i = 0; i + 1 < levels.length; i++) {
      const [h0, h1] = [levels[i], levels[i + 1]];
      const a0 = at(...from(h0), h0), b0 = at(...to(h0), h0), a1 = at(...from(h1), h1), b1 = at(...to(h1), h1);
      const w0 = Math.hypot(b0[0] - a0[0], b0[2] - a0[2]) / bay, w1 = Math.hypot(b1[0] - a1[0], b1[2] - a1[2]) / bay;
      f.add([a0, b0, b1, a1], heart(h0), look, [[0, storeyAt(h0)], [w0, storeyAt(h0)], [w1, storeyAt(h1)],
        [0, storeyAt(h1)]]);
    }
  };
  const levels = (a, b, step) => {
    const n = Math.max(1, Math.round((b - a) / step));
    return Array.from({ length: n + 1 }, (_, i) => lerp(a, b, i / n));
  };

  for (const s of [1, -1]) {
    const keel = () => [0, 0];
    const front = (h) => [wtcFrontU(h), s * wtcFrontV(h)];
    const inner = (h) => [wtcKeelU(h), s * wtcKeelV(h)];
    // The sail: from the keel to the frame, and above it to the front's corner, up to the tip
    strip(levels(0, WTC.apex, 10), keel, inner, L.sail, 2.3);
    strip(levels(WTC.apex, WTC.height, 10), keel, front, L.sail, 2.3);
    // The side between the frames, tucked in behind the flank below its peak
    const tuck = (h) => [Math.min(wtcFlankU(h) + 1.2, wtcFrontU(h) - 0.4),
      s * (wtcFlankV(h) - 0.8 - 1.7 * (h / WTC.peak) ** 2)];
    strip(levels(0, WTC.peak, 10), inner, tuck, L.side, 2);
    strip(levels(WTC.peak - 4, WTC.apex, 8), inner, front, L.side, 2); // from behind the lower part: no slit between them
    // Cheek: the flank's edge back to that glass
    strip(levels(0, WTC.peak, 10), (h) => [wtcFlankU(h), s * wtcFlankV(h)], tuck, L.frame, 2);

    // Frames: a flat bar along each corner line, standing a little proud of the glass
    const frame = (hs, line, back, width, proud, look = L.frame) => {
      const section = (h) => {
        const [u, v] = line(h), [bu, bv] = back(h);
        const d = Math.hypot(bu - u, bv - v) || 1, w = width(h);
        const du = (bu - u) / d, dv = (bv - v) / d;
        // outward: across the face, away from the axis
        let nu = -dv, nv = du;
        if (nv * s < 0) { nu = -nu; nv = -nv; }
        const p = (k, o) => at(u + du * k + nu * o, v + dv * k + nv * o, h);
        return [p(-0.1, -0.4), p(-0.1, proud), p(w, proud), p(w, -0.4)];
      };
      for (let i = 0; i + 1 < hs.length; i++) f.bar(section(hs[i]), section(hs[i + 1]), look,
        i === 0 || i + 2 === hs.length);
    };
    frame(levels(0, WTC.apex, 15), inner, front, () => 1.7, 0.55);
    // Along the front's corner the bar is broad between the apex and the flank's peak, and only a trim above
    frame(levels(WTC.peak - 3, WTC.apex + 3, 10), front, inner,
      (h) => lerp(2.7, 1.1, clamp01((h - WTC.peak) / (WTC.apex - WTC.peak))), 0.6);
    frame(levels(WTC.apex, WTC.height - 2, 20), front, keel, () => 0.35, 0.12);
    // The front's own edge of it, up to where the terraces' frame ends
    for (const [h0, h1] of pairs(levels(0, WTC.apex + 3, 12))) {
      const section = (h) => {
        const u = wtcFrontU(h), v = wtcFrontV(h), w = Math.min(1.5, v * 0.4);
        return [at(u - 1, s * (v + 0.5), h), at(u + 0.5, s * (v + 0.5), h), at(u + 0.5, s * (v - w), h),
          at(u - 1, s * (v - w), h)];
      };
      f.bar(section(h0), section(h1), L.frame, false);
    }
    // Below the peak a broad smooth band leads from that corner out to the edge of the flank
    strip(levels(0, WTC.peak, 10), front, (h) => [wtcEdgeU(h), s * wtcEdgeV(h)], L.frame, 1.2);

    // White beams across the side glass every five storeys
    for (let n = 5; wtcFloor(n) < WTC.apex - 14; n += 5) {
      const h = wtcFloor(n), a = inner(h), b = h < WTC.peak ? tuck(h) : front(h);
      const beam = (k, y) => { const [u, v] = lerp2(a, b, k); return [at(u, v - s * 0.3, y), at(u, v + s * 0.45, y)]; };
      const box = (k) => { const [i0, o0] = beam(k, h - 0.8), [i1, o1] = beam(k, h + 0.8); return [i0, o0, o1, i1]; };
      f.bar(box(0.02), box(0.98), L.frame, false);
    }
    // The plant deck cuts a dark slot through the sail near the top
    const slot = (h, k) => { const [u, v] = lerp2([0.2, 0], front(h), k); return [u, v + s * 0.22]; };
    strip([190, 191.7], (h) => slot(h, 0.12), (h) => slot(h, 1), L.slot, 1);
    strip([189, 190], (h) => slot(h, 0.12), (h) => slot(h, 0.9), L.frame, 1);
  }

  // The front above the terraces: glass with a bar on each floor, then only lattice
  const corner = (s) => (h) => [wtcFrontU(h), s * wtcFrontV(h)];
  strip([wtcFloor(WTC.terraces), 160, 170, WTC.apex], corner(-1), corner(1), L.sail, 2.3);
  strip(levels(WTC.apex, WTC.height, 10), corner(-1), corner(1), L.crest, 2.3);
  strip([190, 191.7], (h) => [wtcFrontU(h) + 0.25, -wtcFrontV(h)], (h) => [wtcFrontU(h) + 0.25, wtcFrontV(h)], L.slot, 1);
  wtcPeaks(f, tower);
  // Beacon on the tip
  const tip = at(0.3, 0, WTC.height + 0.5);
  for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    const p = [tip[0] + dx * 0.4, tip[1], tip[2] + dz * 0.4], q = [tip[0] - dz * 0.4, tip[1], tip[2] + dx * 0.4];
    f.add([p, q, [tip[0], tip[1] + 0.7, tip[2]]], tip, L.beacon);
    f.add([p, q, [tip[0], tip[1] - 0.7, tip[2]]], tip, L.beacon);
  }
}

const FLANK_WINDOWS = [0.12, 0.2, 0.47, 0.55]; // across a flank, from the keel's side

// Near: each storey of the front and the flanks is a step of its own, so the slopes are terraces and their edges saw
// teeth against the sky
function wtcSteps(f, tower) {
  const { at } = tower;
  const L = WTC_LOOKS;
  const heart = (h) => at(wtcFrontU(h) * 0.5, 0, h);
  const UP = { dir: [0, 1, 0] }, DOWN = { dir: [0, -1, 0] };
  // Front: a white parapet, the terrace behind it and the glass set back; every fifth floor a deep beam
  for (let n = 0; n < WTC.terraces; n++) {
    const y = wtcFloor(n), top = y + WTC.storey;
    const beam = n % 5 === 0;
    const proud = beam ? 0.35 : 0, y1 = y + (beam ? 2 : 1.25), y0 = beam ? y - 0.3 : y;
    const v = wtcFrontV(y), u = wtcFrontU(y) + proud, back = wtcFrontU(top) - 0.35;
    const p = (s, uu, h) => at(uu, s * v, h);
    f.add([p(-1, u, y0), p(1, u, y0), p(1, u, y1), p(-1, u, y1)], heart(y), L.parapet);
    f.add([p(-1, u, y1), p(1, u, y1), p(1, back, y1), p(-1, back, y1)], UP, L.parapet);
    const bays = Math.max(2, Math.round(2 * v / 2.2));
    f.add([p(-1, back, y1), p(1, back, y1), p(1, back, top), p(-1, back, top)], heart(y), L.front,
      [[0, n + 0.2], [bays, n + 0.2], [bays, n + 0.99], [0, n + 0.99]]);
    const next = (n + 1) % 5 === 0 ? 0.35 : 0, drop = (n + 1) % 5 === 0 ? 0.3 : 0;
    f.add([p(-1, back, top - drop), p(1, back, top - drop), p(1, wtcFrontU(top) + next, top - drop),
      p(-1, wtcFrontU(top) + next, top - drop)], DOWN, L.soffit);
  }
  // Flanks: a course of panels per storey, a dark gap set in above it
  const SEGMENTS = 6;
  for (const s of [1, -1]) {
    for (let n = -1; wtcFloor(n + 1) < WTC.peak - 1; n++) {
      const y = Math.max(0, wtcFloor(n)), top = Math.min(WTC.peak, wtcFloor(n + 1));
      const y1 = Math.min(top, y + 3.05);
      const p = (t, h, ref, inset) => { const [u, v] = wtcFlank(ref, t, inset); return at(u, s * v, h); };
      for (let i = 0; i < SEGMENTS; i++) {
        const a = i / SEGMENTS, b = (i + 1) / SEGMENTS;
        const q = (t) => t * 8; // panels across
        f.add([p(a, y, y, 0), p(b, y, y, 0), p(b, y1, y, 0), p(a, y1, y, 0)], heart(y), L.course,
          [[q(a), 0], [q(b), 0], [q(b), 1], [q(a), 1]]);
        f.add([p(a, y1, y, 0), p(b, y1, y, 0), p(b, y1, top, 0.75), p(a, y1, top, 0.75)], UP, L.course);
        f.add([p(a, y1, top, 0.75), p(b, y1, top, 0.75), p(b, top, top, 0.75), p(a, top, top, 0.75)], heart(y), L.gap,
          [[q(a) * 2, n + 0.25], [q(b) * 2, n + 0.25], [q(b) * 2, n + 0.95], [q(a) * 2, n + 0.95]]);
        f.add([p(a, top, top, 0.75), p(b, top, top, 0.75), p(b, top, top, 0), p(a, top, top, 0)], DOWN, L.soffit);
      }
      // Small windows in two pairs of columns
      for (const [i, t] of FLANK_WINDOWS.entries()) {
        if (n < 1 || wtcFloor(n + 2) > WTC.peak * (i < 2 ? 1 : 0.86)) continue;
        const half = 0.5 / Math.hypot(...lerp2(wtcFlank(y, 1), wtcFlank(y, 0).map((v) => -v), 0.5).map((v) => 2 * v));
        f.add([p(t - half, y + 0.9, y, -0.1), p(t + half, y + 0.9, y, -0.1), p(t + half, y + 2.3, y, -0.1),
          p(t - half, y + 2.3, y, -0.1)], heart(y), L.pane);
      }
      // The saw tooth at the front: the course ends in a blade where the smooth band leans away behind it
      const [eu, ev] = wtcFlank(y, 1), [tu, tv] = wtcFlank(y1, 1);
      f.add([at(eu, s * ev, y), at(eu, s * ev, y1), at(tu, s * tv, y1)], { dir: outward(tower, 1, 0) }, L.frame);
      f.add([at(eu, s * ev, y), at(eu, s * (ev - 0.8), y), at(eu, s * (ev - 0.8), y1), at(eu, s * ev, y1)],
        { dir: outward(tower, 1, 0) }, L.frame);
    }
  }
}

// The pointed end of each flank, where its two edges meet
function wtcPeaks(f, tower) {
  const L = WTC_LOOKS;
  const h0 = wtcFloor(33), h1 = WTC.peak + 4;
  for (const s of [1, -1]) {
    const p = (t, h, inset) => { const [u, v] = wtcFlank(Math.min(h, WTC.peak), t, inset); return tower.at(u, s * v, h); };
    const foot = [p(0, h0, 0), p(1, h0, 0), p(1, h0, 1.6), p(0, h0, 1.6)];
    const tip = p(1, h1, 0.6), mid = p(0.5, h0, 0.8);
    for (let i = 0; i < 4; i++) f.add([foot[i], foot[(i + 1) % 4], tip], mid, L.frame);
  }
}

function outward(tower, u, v) {
  const a = tower.at(0, 0, 0), b = tower.at(u, v, 0);
  return [b[0] - a[0], 0, b[2] - a[2]];
}

// Far: the same slopes as plain surfaces, their storeys painted and filtered in the shader
function wtcSlopes(f, tower) {
  const { at } = tower;
  const L = WTC_LOOKS;
  const heart = (h) => at(wtcFrontU(h) * 0.5, 0, h);
  const storeyAt = (h) => (h - WTC.first) / WTC.storey;
  const top = wtcFloor(WTC.terraces);
  for (let i = 0; i < 8; i++) {
    const h0 = lerp(0, top, i / 8), h1 = lerp(0, top, (i + 1) / 8);
    const p = (s, h) => at(wtcFrontU(h), s * wtcFrontV(h), h);
    f.add([p(-1, h0), p(1, h0), p(1, h1), p(-1, h1)], heart(h0), L.bands,
      [[0, storeyAt(h0)], [6, storeyAt(h0)], [6, storeyAt(h1)], [0, storeyAt(h1)]]);
  }
  for (let n = 0; n < WTC.terraces; n += 5) {
    const y = wtcFloor(n), v = wtcFrontV(y), u = wtcFrontU(y) + 0.35;
    f.add([at(u, -v, y - 0.3), at(u, v, y - 0.3), at(u, v, y + 2), at(u, -v, y + 2)], heart(y), L.parapet);
  }
  for (const s of [1, -1]) {
    for (let i = 0; i < 7; i++) {
      const h0 = WTC.peak * i / 7, h1 = WTC.peak * (i + 1) / 7;
      for (let j = 0; j < 4; j++) {
        const p = (t, h) => { const [u, v] = wtcFlank(h, t); return at(u, s * v, h); };
        const a = j / 4, b = (j + 1) / 4;
        f.add([p(a, h0), p(b, h0), p(b, h1), p(a, h1)], heart(h0), L.shell,
          [[a * 16, storeyAt(h0)], [b * 16, storeyAt(h0)], [b * 16, storeyAt(h1)], [a * 16, storeyAt(h1)]]);
      }
    }
  }
}

// Unit vectors of the bridges' frame: `x` across the gap (west to east tower), `n` up the channel into the sea wind
function wtcChannel() {
  const n = [Math.sin(WTC.channel), -Math.cos(WTC.channel)];
  const x = [Math.sin(WTC.channel + Math.PI / 2), -Math.cos(WTC.channel + Math.PI / 2)];
  return { x, n, at: (a, y, b) => [WTC.x + x[0] * a + n[0] * b, y, WTC.z + x[1] * a + n[1] * b] };
}
const HUB = 4.6; // the rotor turns this far upwind of the bridge, clear of the keels

// A skybridge: two slim halves of oval section in a shallow V, with the turbine's nacelle where they meet
function wtcBridge(f, y) {
  const { at } = wtcChannel();
  const L = WTC_LOOKS;
  const half = WTC.gap / 2 + 1.2;
  const RING = 8;
  // Section at `a` across the gap: slimmer at the middle than at the towers, the V pointing into the wind
  const ring = (a) => {
    const t = Math.abs(a) / half, w = lerp(1.35, 1.9, t), h = lerp(0.95, 1.35, t * t), b = 0.95 * (1 - t);
    return Array.from({ length: RING }, (_, i) => {
      const r = (i + 0.5) / RING * Math.PI * 2;
      return at(a, y + Math.sin(r) * h, b + Math.cos(r) * w);
    });
  };
  const STEPS = 8;
  for (let i = 0; i < STEPS; i++) {
    const a0 = lerp(-half, half, i / STEPS), a1 = lerp(-half, half, (i + 1) / STEPS);
    const r0 = ring(a0), r1 = ring(a1), mid = at((a0 + a1) / 2, y, 0.5);
    for (let k = 0; k < RING; k++) f.add([r0[k], r0[(k + 1) % RING], r1[(k + 1) % RING], r1[k]], mid, L.steel);
  }
  // Nacelle: a rounded box from behind the bridge to the hub, on a short neck
  const SIDES = 10;
  const body = (b, r, dy = 0) => Array.from({ length: SIDES }, (_, i) => {
    const t = (i / SIDES) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    const k = 1 / Math.max(Math.abs(c), Math.abs(s)) ** 0.5;
    return at(c * k * r * 0.9, y + 1.9 + dy + s * k * r, b);
  });
  const profile = [[-3.6, 0.55], [-3.2, 1.05], [-1.5, 1.3], [2.2, 1.3], [3.3, 1.1], [3.7, 0.85]];
  for (const [[b0, r0], [b1, r1]] of pairs(profile)) {
    const p = body(b0, r0), q = body(b1, r1), mid = at(0, y + 1.9, (b0 + b1) / 2);
    for (let k = 0; k < SIDES; k++) f.add([p[k], p[(k + 1) % SIDES], q[(k + 1) % SIDES], q[k]], mid, L.frame);
  }
  for (const [b, r] of [profile[0], profile.at(-1)]) {
    const p = body(b, r), c = at(0, y + 1.9, b);
    for (let k = 0; k < SIDES; k++) f.add([p[k], p[(k + 1) % SIDES], c], at(0, y + 1.9, 0), L.frame);
  }
}

// The entrance hall in the gap: a glass drum under two oval roofs, and the link from it to the mall behind
const WTC_HALL = { b: 13, drum: [10, 14.5], height: 9.5, roofs: [[14.6, 19.5, 10.4], [11, 14.8, 12.1]] };
const oval = (ra, rb, n = 40) => Array.from({ length: n }, (_, i) => {
  const t = (i / n) * Math.PI * 2;
  return [Math.cos(t) * ra, WTC_HALL.b + Math.sin(t) * rb];
});

function wtcHall(f) {
  const { at } = wtcChannel();
  const L = WTC_LOOKS, H = WTC_HALL;
  const UP = { dir: [0, 1, 0] }, DOWN = { dir: [0, -1, 0] };
  const heart = at(0, 5, H.b);
  const wall = oval(...H.drum);
  wall.forEach((a, i) => {
    const b = wall[(i + 1) % wall.length], k = i * 1.2;
    f.add([at(a[0], 0, a[1]), at(b[0], 0, b[1]), at(b[0], H.height + 0.6, b[1]), at(a[0], H.height + 0.6, a[1])], heart,
      L.drum,
      [[k, 0], [k + 1.2, 0], [k + 1.2, 2.2], [k, 2.2]]);
  });
  for (const [ra, rb, y] of H.roofs) {
    const rim = oval(ra, rb), brow = oval(ra - 1.4, rb - 1.4);
    rim.forEach((a, i) => {
      const j = (i + 1) % rim.length, b = rim[j], c = brow[i], d = brow[j];
      f.add([at(a[0], y, a[1]), at(b[0], y, b[1]), at(b[0], y + 0.45, b[1]), at(a[0], y + 0.45, a[1])], heart, L.course);
      f.add([at(a[0], y + 0.45, a[1]), at(b[0], y + 0.45, b[1]), at(d[0], y + 0.9, d[1]), at(c[0], y + 0.9, c[1])], UP,
        L.course);
      f.add([at(c[0], y + 0.9, c[1]), at(d[0], y + 0.9, d[1]), at(0, y + 1.1, H.b)], UP, L.steel);
      f.add([at(a[0], y, a[1]), at(b[0], y, b[1]), at(0, y, H.b)], DOWN, L.soffit);
    });
  }
  // The link
  for (const s of [1, -1]) {
    f.add([at(s * 8, 0, 6), at(s * 8, 0, -15), at(s * 8, H.height, -15), at(s * 8, H.height, 6)], at(0, 5, -5), L.drum,
      [[0, 0], [9, 0], [9, 2.2], [0, 2.2]]);
  }
  f.add([at(-8, 0, -15), at(8, 0, -15), at(8, H.height, -15), at(-8, H.height, -15)], at(0, 5, -5), L.drum,
    [[0, 0], [7, 0], [7, 2.2], [0, 2.2]]);
  f.add([at(-8.4, H.height, -15.4), at(8.4, H.height, -15.4), at(8.4, H.height, 4), at(-8.4, H.height, 4)], UP, L.steel);
}

// One rotor in its own frame: +z into the wind, blades in the plane z = 0. Each blade is a loft of five airfoil
// sections, broad and steeply pitched near the hub, narrow and nearly flat at the tip. The attribute `aChord` is a
// vertex's place across the blade as a share of the chord: the shader widens the blades with it where they would get
// thinner than a pixel.
function rotorGeometry() {
  const position = [], normal = [], chord = [];
  const tri = (inside, a, b, c, na, nb, nc, ca, cb, cc) => {
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const o = [0, 1, 2].map((k) => a[k] + b[k] + c[k] - 3 * inside[k]);
    if ((e[1] * f[2] - e[2] * f[1]) * o[0] + (e[2] * f[0] - e[0] * f[2]) * o[1] + (e[0] * f[1] - e[1] * f[0]) * o[2] < 0) {
      [b, c, nb, nc, cb, cc] = [c, b, nc, nb, cc, cb];
    }
    position.push(...a, ...b, ...c); normal.push(...na, ...nb, ...nc); chord.push(...ca, ...cb, ...cc);
  };
  // [radius, chord, thickness, pitch] from root to tip
  const stations = [[1.0, 0.75, 0.75, 0.9], [2.2, 1.05, 0.6, 0.62], [4.0, 1.5, 0.4, 0.4], [7.2, 1.15, 0.24, 0.2],
    [10.8, 0.8, 0.15, 0.09], [13.6, 0.5, 0.09, 0.03], [WTC.rotor, 0.2, 0.05, 0]];
  // Along the chord, through it
  const SECTION = [[-0.3, 0], [-0.1, 0.5], [0.25, 0.42], [0.7, 0], [0.25, -0.28], [-0.1, -0.4]];
  const ZERO = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const turn = (k / 3) * Math.PI * 2, c = Math.cos(turn), s = Math.sin(turn);
    const spin = ([x, y, z]) => [x * c - y * s, x * s + y * c, z];
    const rings = stations.map(([r, width, thick, pitch]) => SECTION.map(([a, t]) => {
      const x = a * width * Math.cos(pitch) + t * thick * Math.sin(pitch),
        z = t * thick * Math.cos(pitch) - a * width * Math.sin(pitch);
      return { p: spin([x, r, z]), n: null, c: spin([a, 0, 0]), mid: spin([0, r, 0]) };
    }));
    const smooth = (ring, i) => { // outward from the blade's axis, enough for so slim a body
      const a = ring[(i + SECTION.length - 1) % SECTION.length].p, b = ring[(i + 1) % SECTION.length].p;
      const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], along = spin([0, 1, 0]);
      let n = [e[1] * along[2] - e[2] * along[1], e[2] * along[0] - e[0] * along[2], e[0] * along[1] - e[1] * along[0]];
      const d = Math.hypot(...n) || 1, o = ring[i].p.map((v, j) => v - ring[i].mid[j]);
      const f = (n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0 ? -1 : 1) / d;
      return n.map((v) => v * f);
    };
    for (const ring of rings) ring.forEach((v, i) => { v.n = smooth(ring, i); });
    for (const [r0, r1] of pairs(rings)) {
      const inside = lerp3(r0[0].mid, r1[0].mid, 0.5);
      for (let i = 0; i < SECTION.length; i++) {
        const a = r0[i], b = r0[(i + 1) % SECTION.length], d = r1[i], e = r1[(i + 1) % SECTION.length];
        tri(inside, a.p, d.p, b.p, a.n, d.n, b.n, a.c, d.c, b.c);
        tri(inside, b.p, d.p, e.p, b.n, d.n, e.n, b.c, d.c, e.c);
      }
    }
  }
  // Hub: a blunt spinner
  const SIDES = 12, spinner = [[-0.7, 0.95], [0.35, 0.95], [1.1, 0.62], [1.45, 0]];
  for (const [[z0, r0], [z1, r1]] of pairs(spinner)) {
    for (let i = 0; i < SIDES; i++) {
      const a = (i / SIDES) * Math.PI * 2, b = ((i + 1) / SIDES) * Math.PI * 2;
      const p = (t, r, z) => [Math.cos(t) * r, Math.sin(t) * r, z];
      const lean = (r0 - r1) / Math.hypot(z1 - z0, r0 - r1), flat = Math.sqrt(1 - lean * lean);
      const n = (t) => [Math.cos(t) * flat, Math.sin(t) * flat, lean];
      tri(ZERO, p(a, r0, z0), p(b, r0, z0), p(b, r1, z1), n(a), n(b), n(b), ZERO, ZERO, ZERO);
      if (r1 > 0) tri(ZERO, p(a, r0, z0), p(b, r1, z1), p(a, r1, z1), n(a), n(b), n(a), ZERO, ZERO, ZERO);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aChord', new THREE.Float32BufferAttribute(chord, 3));
  return g;
}

let _rotorMaterial = null; // (made once, like the others: whoever comes back to Manama finds them)
let _flagMaterial = null;
const uTime = uniform(0);

function rotorMaterial() {
  if (_rotorMaterial) return _rotorMaterial;
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0xeef0f0, roughness: 0.45 });
  // From afar a blade is thinner than a pixel and would break up into flickering crumbs as it turns. It is kept about a
  // pixel wide instead: 3 m more at 3 km. (Distance of the middle hub: the same for a whole rotor, so blades stay
  // straight.)
  const away = length(cameraPosition.sub(vec3(WTC.x, 98, WTC.z)));
  mat.positionNode = positionLocal.add(attribute('aChord', 'vec3').mul(clamp(away.div(860).sub(0.5), 0, 3)));
  mat.emissiveNode = color(0xfff0dc).mul(shopNightFactor().mul(0.3));
  return (_rotorMaterial = mat);
}

function* buildWorldTradeCenter(group, colliders) {
  const towers = wtcTowers();
  const material = landmarkMaterial();
  const mesh = function* (parts, name) { // a slice for each part (js/slices.js)
    const f = new Faces();
    f.beam = wtcBeam;
    for (const part of parts) {
      part(f);
      yield;
    }
    const m = new THREE.Mesh(f.geometry(), material);
    m.name = name;
    m.receiveShadow = true;
    group.add(m);
    return m;
  };
  const body = yield* mesh([...towers.map((t) => (f) => wtcBody(f, t)), (f) => {
    for (const y of WTC.bridges) wtcBridge(f, y);
    wtcHall(f);
  }], 'WorldTradeCenter');
  const near = yield* mesh(towers.map((t) => (f) => wtcSteps(f, t)), 'WorldTradeCenterNear');
  const far = yield* mesh(towers.map((t) => (f) => wtcSlopes(f, t)), 'WorldTradeCenterFar');
  far.visible = false;
  near.userData.ownVisibility = far.userData.ownVisibility = true; // (scene-culling.js)

  // Shadows: the sails and slopes, with the bridges
  const shade = new Faces();
  for (const t of towers) wtcSlopes(shade, t);
  body.castShadow = true;
  const cast = new THREE.BufferGeometry();
  cast.setAttribute('position', new THREE.Float32BufferAttribute([...body.geometry.attributes.position.array,
    ...shade.position], 3));
  body.userData.shadowStandIn = cast;

  // Rotors
  const { x, n, at } = wtcChannel();
  const rotors = new THREE.InstancedMesh(rotorGeometry(), rotorMaterial(), WTC.bridges.length);
  rotors.name = 'WorldTradeCenterRotors';
  rotors.castShadow = true; // they do not receive any: a blade is too thin for the shadow map's bias
  rotors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rotors.boundingSphere = new THREE.Sphere(new THREE.Vector3(WTC.x, 98, WTC.z), 38 + WTC.rotor + 6);
  group.add(rotors);
  const matrix = new THREE.Matrix4();
  // About 12 turns a minute, the upper ones a little faster, as the wind is
  const spin = [{ rate: 1.18, phase: 0.35 }, { rate: 1.25, phase: 1.45 }, { rate: 1.33, phase: 0.95 }];
  const turn = (elapsed) => {
    WTC.bridges.forEach((y, i) => {
      const a = spin[i].phase - elapsed * spin[i].rate, c = Math.cos(a), s = Math.sin(a);
      const [px, py, pz] = at(0, y + 1.9, HUB);
      // Rotor frame: its x across the gap, y up, z up the channel, turned about z
      matrix.set(
        -x[0] * c, x[0] * s, n[0], px,
        s, c, 0, py,
        -x[1] * c, x[1] * s, n[1], pz,
        0, 0, 0, 1
      );
      rotors.setMatrixAt(i, matrix);
    });
    rotors.instanceMatrix.needsUpdate = true;
  };
  turn(0);

  // Colliders: slabs of the tapering plan, so there is room to fly between the towers above and below the bridges
  const slabs = [0, 20, 40, 60, 80, 100, 131, 155, 180, 205, 240];
  for (const { at: p } of towers) {
    for (const [h0, h1] of pairs(slabs)) {
      const h = lerp(h0, h1, 0.25), outline = [];
      const add = (u, v) => { for (const s of [1, -1]) { const q = p(u, s * v, h); outline.push([q[0], q[2]]); } };
      add(0, 0);
      if (h < WTC.apex) add(wtcKeelU(h), wtcKeelV(h));
      add(wtcFrontU(h), wtcFrontV(h));
      if (h < WTC.peak) for (let t = 0; t <= 1.001; t += 0.25) add(...wtcFlank(h, t));
      colliders.push(prismCollider(outline, h0, h1));
    }
  }
  const plan = (points) => points.map(([a, b]) => { const p = at(a, 0, b); return [p[0], p[2]]; });
  const box = (a0, a1, b0, b1, y0, y1) => prismCollider(plan([[a0, b0], [a1, b0], [a1, b1], [a0, b1]]), y0, y1);
  colliders.push(prismCollider(plan(oval(...WTC_HALL.drum, 16)), 0, WTC_HALL.height + 0.6),
    box(-8, 8, -15, 6, 0, WTC_HALL.height));
  for (const [ra, rb, y] of WTC_HALL.roofs) colliders.push(prismCollider(plan(oval(ra, rb, 16)), y, y + 1));
  for (const y of WTC.bridges) {
    colliders.push(box(-WTC.gap / 2, WTC.gap / 2, -1.4, 2.2, y - 1.3, y + 1.3));
    colliders.push(box(-1.3, 1.3, -3.6, HUB + 1.4, y + 0.5, y + 3.3));
  }

  return (elapsed, eye) => {
    turn(elapsed);
    // The steps are half a metre deep: past 700 m that is less than a pixel, and storeys painted on hold still better
    const close = Math.hypot(eye.x - WTC.x, eye.y - 90, eye.z - WTC.z) < 700;
    near.visible = close;
    far.visible = !close;
  };
}

// ============================================================================
// BAB AL BAHRAIN
// ============================================================================

// The gate of 1949, measured off a photograph of its front (1 m = 35 px there, which makes the mapped length of 58.6 m
// come out). Local frame: x along the front, d towards the square north of it (the souq lies behind), y up. A street runs
// through the great arch, footpaths through the small ones beside it. Between the front block with the loggia and the
// rear one lies a small open court.
const BAB = {
  x: 3.7, z: -1.65,
  along: [0.8829, -0.4696], out: [-0.4696, -0.8829],
  length: 58.6, tower: 10.5, centre: 6.9, // half widths but for the length
  wingD: 7.3, towerD: 7.7, faceD: 7.9, pierD: 8.25,
  arch: { r: 5.1, spring: 0.5 }, rearArch: { r: 4.6, spring: 0.9 }, sideArch: { x: 8.2, r: 0.93, spring: 2.5 },
  court: [-3.1, 2.7]
};
const BAB_LOOKS = {
  wall: { color: linear(0xf0ece4), surface: SURFACE.render, flood: 0.62 },
  vault: { color: linear(0xeee0c4), surface: SURFACE.render, flood: 1.6 }, // the great arch, lit warm from below
  recess: { color: linear(0xe4dfd5), surface: SURFACE.render, flood: 0.6 },
  roof: { color: linear(0xcfc9bd), surface: SURFACE.render, flood: 0.03 },
  room: { color: linear(0xb8a27c), surface: SURFACE.render, flood: 4.5 },
  timber: { color: linear(0x8f6a4a), surface: SURFACE.render, flood: 0.35 },
  ceiling: { color: linear(0x3f281b), surface: SURFACE.render, flood: 0.9 },
  dark: { color: linear(0x2a2725), surface: SURFACE.render, flood: 0.3 },
  pane: { color: linear(0x37444a), surface: SURFACE.glass },
  bronze: { color: linear(0xab7a50), surface: SURFACE.metal, flood: 1.7 },
  notch: { color: linear(0x4a2c18), surface: SURFACE.metal, flood: 0.15 },
  letter: { color: linear(0x4c453d), surface: SURFACE.render, flood: 0.3 },
  pole: { color: linear(0xe8e8e6), surface: SURFACE.panel, flood: 0.5 }
};
const babAt = (x, y, d) => [BAB.x + BAB.along[0] * x + BAB.out[0] * d, y, BAB.z + BAB.along[1] * x + BAB.out[1] * d];
const babDir = (x, y, d) => ({ dir: [BAB.along[0] * x + BAB.out[0] * d, y, BAB.along[1] * x + BAB.out[1] * d] });

function* babGate(f) {
  const L = BAB_LOOKS;
  let windows = 0;
  const UP = { dir: [0, 1, 0] }, DOWN = { dir: [0, -1, 0] };

  // One elevation, seen from its side: `side` 1 is the front, -1 the back (turned round, so left stays left)
  const elevation = (side) => {
    const p = (x, y, d) => babAt(x * side, y, d * side);
    const out = babDir(0, 0, side), right = babDir(side, 0, 0), left = babDir(-side, 0, 0);
    const rect = (x0, x1, y0, y1, d, look, at = null, shade = null) => f.add([p(x0, y0, d), p(x1, y0, d), p(x1, y1, d), p(x0, y1, d)],
      out, look, at, shade);
    // The four faces that lead from a wall at depth d into an opening
    const reveal = (o, d, depth, look) => {
      const e = d - depth;
      const deep = 1 - 0.5 * Math.min(1, depth / 0.4), shade = [1, 0.95, deep * 0.9, deep], under = [0.8, 0.8, deep * 0.8, deep * 0.8];
      f.add([p(o.x0, o.y0, d), p(o.x0, o.y1, d), p(o.x0, o.y1, e), p(o.x0, o.y0, e)], right, look, null, shade);
      f.add([p(o.x1, o.y0, d), p(o.x1, o.y1, d), p(o.x1, o.y1, e), p(o.x1, o.y0, e)], left, look, null, shade);
      f.add([p(o.x0, o.y0, d), p(o.x1, o.y0, d), p(o.x1, o.y0, e), p(o.x0, o.y0, e)], UP, look, null, [1, 1, deep, deep]);
      f.add([p(o.x0, o.y1, d), p(o.x1, o.y1, d), p(o.x1, o.y1, e), p(o.x0, o.y1, e)], DOWN, look, null, under);
    };
    // A wall with rectangular openings: { x0, x1, y0, y1, depth, fill }
    const wall = (x0, x1, y0, y1, d, openings, look = L.wall) => {
      const cuts = (lo, hi, list) => [...new Set([lo, hi, ...list.filter((v) => v > lo && v < hi)])].sort((a, b) => a - b);
      const xs = cuts(x0, x1, openings.flatMap((o) => [o.x0, o.x1])),
        ys = cuts(y0, y1, openings.flatMap((o) => [o.y0, o.y1]));
      for (const [a, b] of pairs(ys)) {
        let run = null; // cells of one row merge up to the next opening
        for (const [c, e] of [...pairs(xs), [x1, x1 + 1]]) {
          const free = e <= x1 && !openings.some((o) => (c + e) / 2 > o.x0 && (c + e) / 2 < o.x1 && (a + b) / 2 > o.y0 && (a + b) / 2 < o.y1);
          if (free) run ??= c;
          else if (run !== null) { rect(run, c, a, b, d, look); run = null; }
        }
      }
      for (const o of openings) {
        reveal(o, d, o.depth, look);
        if (o.fill === 'window') window(o, d - o.depth);
        else if (o.fill) { // the lintel shades the top of a panel
          const m = o.y1 - Math.min(0.5, (o.y1 - o.y0) * 0.6), dim = 1 - Math.min(0.42, o.depth * 2.2);
          rect(o.x0, o.x1, o.y0, m, d - o.depth, o.fill);
          rect(o.x0, o.x1, m, o.y1, d - o.depth, o.fill, null, [1, 1, dim, dim]);
        }
      }
    };
    // Timber casement: two tall leaves
    const window = (o, d) => {
      const k = ++windows, m = (o.x0 + o.x1) / 2, w = 0.07;
      rect(o.x0, o.x1, o.y0, o.y1, d, L.pane, [[k + 0.1, 3.3], [k + 0.9, 3.3], [k + 0.9, 3.9], [k + 0.1, 3.9]]);
      for (const [a, b] of [[o.x0, o.x0 + w], [m - w * 0.7, m + w * 0.7], [o.x1 - w, o.x1]]) bar(a, b, o.y0, o.y1, d,
        0.07, L.timber);
      for (const [a, b] of [[o.y0, o.y0 + w], [o.y1 - w, o.y1]]) bar(o.x0, o.x1, a, b, d, 0.06, L.timber);
    };
    // A bar on a wall, without its back
    const bar = (x0, x1, y0, y1, d, proud, look) => {
      const e = d + proud;
      rect(x0, x1, y0, y1, e, look);
      f.add([p(x0, y0, d), p(x0, y0, e), p(x0, y1, e), p(x0, y1, d)], left, look);
      f.add([p(x1, y0, d), p(x1, y0, e), p(x1, y1, e), p(x1, y1, d)], right, look);
      f.add([p(x0, y1, d), p(x1, y1, d), p(x1, y1, e), p(x0, y1, e)], UP, look);
      f.add([p(x0, y0, d), p(x1, y0, d), p(x1, y0, e), p(x0, y0, e)], DOWN, look);
    };
    // The wall round an arch of radius r about x, between x0 and x1, up to y1
    const archWall = (x, r, spring, x0, x1, y1, d, look = L.wall, way = out) => {
      const N = r > 2 ? 28 : 12;
      const put = (pts) => f.add(pts.map(([a, b]) => p(a, b, d)), way, look);
      put([[x0, 0], [x - r, 0], [x - r, y1], [x0, y1]]);
      put([[x + r, 0], [x1, 0], [x1, y1], [x + r, y1]]);
      const q = (i) => { const t = Math.PI * (1 - i / N); return [x + Math.cos(t) * r, spring + Math.sin(t) * r]; };
      for (let i = 0; i < N; i++) { const a = q(i), b = q(i + 1); put([a, b, [b[0], y1], [a[0], y1]]); }
    };
    // Its inside, from depth d back to e
    const tunnel = (x, r, spring, d, e, light, look = L.wall) => {
      const N = r > 2 ? 28 : 12;
      const pts = [[x - r, 0], ...Array.from({ length: N + 1 }, (_, i) => {
        const t = Math.PI * (1 - i / N);
        return [x + Math.cos(t) * r, spring + Math.sin(t) * r];
      }), [x + r, 0]];
      for (const [a, b] of pairs(pts)) {
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], n = [x - m[0], Math.max(0, spring) - m[1]];
        const way = babDir(n[0] * side, m[1] < spring ? 0 : n[1], 0);
        for (let i = 0; i < light.length - 1; i++) { // less and less light on the way in
          const g = lerp(d, e, i / (light.length - 1)), h = lerp(d, e, (i + 1) / (light.length - 1));
          f.add([p(...a, g), p(...b, g), p(...b, h), p(...a, h)], way, look, null, [light[i], light[i], light[i + 1], light[i + 1]]);
        }
      }
    };

    // Wings: four pairs of windows on two floors, each under a shallow blind panel
    for (const s of [-1, 1]) {
      const inner = BAB.tower, end = BAB.length / 2;
      const openings = [];
      for (let i = 0; i < 4; i++) {
        const c = s * (inner + 2.55 + i * 4.25);
        for (const x of [c - 0.78, c + 0.78]) {
          const span = { x0: x - 0.42, x1: x + 0.42 };
          openings.push({ ...span, y0: 0.55, y1: 2.6, depth: 0.28, fill: 'window' },
            { ...span, y0: 2.8, y1: 3.45, depth: 0.12, fill: L.recess });
          openings.push({ ...span, y0: 4.6, y1: 6.3, depth: 0.28, fill: 'window' },
            { ...span, y0: 6.5, y1: 7.2, depth: 0.12, fill: L.recess });
        }
      }
      const [a, b] = s < 0 ? [-end, -inner] : [inner, end];
      wall(a, b, 0, 8, BAB.wingD, openings);
      // Flat strips between the pairs
      for (let i = 0; i <= 4; i++) {
        const c = s * (inner + 0.42 + i * 4.25);
        bar(c - 0.38, c + 0.38, 0, 7.55, BAB.wingD, 0.09, L.wall);
      }

      // Towers beside the gateway: the footpath's arch, a pair of slits with louvred shutters, a blind panel on top
      const t0 = Math.min(s * BAB.centre, s * BAB.tower), t1 = Math.max(s * BAB.centre, s * BAB.tower),
        x = s * BAB.sideArch.x;
      archWall(x, BAB.sideArch.r, BAB.sideArch.spring, t0, t1, 4.3, BAB.towerD);
      const slits = [{ c: x - 0.68 }, { c: x + 0.68 }];
      wall(t0, t1, 4.3, 11.1, BAB.towerD, [
        ...slits.map(({ c }) => ({ x0: c - 0.36, x1: c + 0.36, y0: 4.8, y1: 6.85, depth: 0.45, fill: L.dark })),
        ...slits.map(({ c }) => ({ x0: c - 0.36, x1: c + 0.36, y0: 7, y1: 7.75, depth: 0.16, fill: L.recess })),
        { x0: x - 1.15, x1: x + 1.15, y0: 8.4, y1: 10.2, depth: 0.14, fill: L.recess }
      ]);
      for (const { c } of slits) {
        bar(c - 0.36, c + 0.36, 4.8, 5.8, BAB.towerD - 0.2, 0.1, L.timber);
        for (let i = 0; i < 6; i++) bar(c - 0.3, c + 0.3, 4.87 + i * 0.15, 4.95 + i * 0.15, BAB.towerD - 0.1, 0.05,
          L.timber);
      }
      const edge = s * (BAB.tower - 0.36);
      bar(edge - 0.36, edge + 0.36, 0, 11.1, BAB.towerD, 0.14, L.wall);
      // Where the tower stands out from the wing
      f.add([p(s * BAB.tower, 0, BAB.wingD), p(s * BAB.tower, 0, BAB.towerD), p(s * BAB.tower, 11.1, BAB.towerD),
        p(s * BAB.tower, 11.1, BAB.wingD)], s > 0 ? right : left, L.wall);
      // Great piers
      const pier = s * (BAB.centre - 0.66);
      bar(pier - 0.66, pier + 0.66, 0, 11.65, BAB.faceD, BAB.pierD - BAB.faceD, L.wall);
      f.add([p(s * BAB.centre, 0, BAB.towerD), p(s * BAB.centre, 0, BAB.faceD), p(s * BAB.centre, 11.65, BAB.faceD),
        p(s * BAB.centre, 11.65, BAB.towerD)], s > 0 ? right : left, L.wall);
      // Half of the footpath's tunnel each way
      tunnel(x, BAB.sideArch.r, BAB.sideArch.spring, BAB.towerD, 0, [0.95, 0.5, 0.26, 0.16, 0.12]);
    }

    // The gateway
    const { r, spring } = side > 0 ? BAB.arch : BAB.rearArch;
    const back = side > 0 ? BAB.court[1] : -BAB.court[0];
    archWall(0, r, spring, -BAB.centre, BAB.centre, 7.6, BAB.faceD);
    tunnel(0, r, spring, BAB.faceD, back, [0.86, 0.62, 0.62, 0.8], L.vault);
    archWall(0, r, spring, -BAB.centre, BAB.centre, 11.65, back, L.wall, babDir(0, 0, -side));
    // Six bays above it: the open loggia in front, windows at the back
    const bays = [-4.43, -2.66, -0.89, 0.89, 2.66, 4.43];
    const slot = (c, y0, y1, depth, fill) => ({ x0: c - 0.6, x1: c + 0.6, y0, y1, depth, fill });
    wall(-BAB.centre, BAB.centre, 7.6, 11.65, BAB.faceD, bays.flatMap((c) => [
      slot(c, 7.75, 9.6, side > 0 ? 0.6 : 0.3, side > 0 ? null : 'window'), slot(c, 9.75, 10.65, 0.2, L.recess)
    ]));
    bar(-5.55, 5.55, 7.5, 7.68, BAB.faceD, 0.1, L.wall);
    if (side > 0) {
      // The loggia's room: timber ceiling, and openings in its far wall with the sky behind them
      const d0 = BAB.faceD - 0.6, d1 = back + 0.5;
      const w = 5.5, y0 = 7.7, y1 = 10.7;
      f.add([p(-w, y0, d0), p(w, y0, d0), p(w, y0, d1), p(-w, y0, d1)], UP, L.room, null, [0.8, 0.8, 0.45, 0.45]);
      f.add([p(-w, y1, d0), p(w, y1, d0), p(w, y1, d1), p(-w, y1, d1)], DOWN, L.ceiling, null, [0.7, 0.7, 0.5, 0.5]);
      f.add([p(-w, y0, d0), p(-w, y1, d0), p(-w, y1, d1), p(-w, y0, d1)], right, L.room, null, [0.7, 0.4, 0.3, 0.45]);
      f.add([p(w, y0, d0), p(w, y1, d0), p(w, y1, d1), p(w, y0, d1)], left, L.room, null, [0.7, 0.4, 0.3, 0.45]);
      wall(-w, w, y0, y1, d1, bays.map((c) => slot(c, 7.75, 9.5, 0.45, L.pane)), { ...L.room, color: L.room.color.map((c) => c * 0.42) });
      for (let i = 0; i < 9; i++) bar(-5.2 + i * 1.3 - 0.08, -5.2 + i * 1.3 + 0.08, y1 - 0.2, y1, d1, d0 - d1, L.ceiling);
    }
  };
  elevation(1);
  yield;
  elevation(-1);
  yield;
  babDate(f);

  yield;
  // Court: side walls with a row of openings
  const [c0, c1] = BAB.court;
  for (const s of [-1, 1]) {
    const x = s * BAB.arch.r, e = x + s * 0.5, facing = babDir(-s, 0, 0), top = 9.2;
    const q = (d, y, xx = x) => babAt(xx, y, d);
    const holes = [-1.9, -0.2, 1.5].map((c) => [c - 0.55, c + 0.55]);
    const put = (a, b, y0, y1, look = L.wall, xx = x) => f.add([q(a, y0, xx), q(b, y0, xx), q(b, y1, xx), q(a, y1, xx)],
      facing, look);
    put(c0, c1, 0, 0.4); put(c0, c1, 3, 4.6); put(c0, c1, 6.4, top);
    for (const [y0, y1] of [[0.4, 3], [4.6, 6.4]]) {
      let from = c0;
      for (const [a, b] of holes) {
        put(from, a, y0, y1); from = b;
        put(a, b, y0, y1, L.pane, e);
        f.add([q(a, y0), q(a, y0, e), q(a, y1, e), q(a, y1)], babDir(0, 0, 1), L.wall);
        f.add([q(b, y0), q(b, y0, e), q(b, y1, e), q(b, y1)], babDir(0, 0, -1), L.wall);
        f.add([q(a, y1), q(b, y1), q(b, y1, e), q(a, y1, e)], DOWN, L.wall);
        f.add([q(a, y0), q(b, y0), q(b, y0, e), q(a, y0, e)], UP, L.wall);
      }
      put(from, c1, y0, y1);
    }
    f.add([q(c0, top), q(c1, top), q(c1, top, s * BAB.centre), q(c0, top, s * BAB.centre)], UP, L.roof);
    // The towers' flanks above it
    const t = s * BAB.centre;
    f.add([q(c0, top, t), q(c1, top, t), q(c1, 11.1, t), q(c0, 11.1, t)], facing, L.wall);
  }

  yield;
  // Cornices: a profile [out, up] led round a block { x0, x1, d0, d1 }, with the flat roof inside
  const cornice = ({ x0, x1, d0, d1 }, y, profile, roof = true) => {
    const ring = ([o, h]) => [[x0 - o, d0 - o], [x1 + o, d0 - o], [x1 + o, d1 + o],
      [x0 - o, d1 + o]].map(([a, b]) => babAt(a, y + h, b));
    const ways = [babDir(0, 0, -1), babDir(1, 0, 0), babDir(0, 0, 1), babDir(-1, 0, 0)];
    for (const [a, b] of pairs(profile)) {
      const p = ring(a), q = ring(b), flat = b[0] - a[0], rise = b[1] - a[1];
      for (let i = 0; i < 4; i++) {
        const w = ways[i].dir;
        f.add([p[i], p[(i + 1) % 4], q[(i + 1) % 4], q[i]], { dir: [w[0] * rise, -flat, w[2] * rise] }, L.wall);
      }
    }
    f.add(ring([0, 0]), DOWN, L.wall); // hides under the wall's edge but where the piers stand proud of it
    if (roof) f.add(ring([-0.35, profile.at(-1)[1] - 0.05]), UP, L.roof);
  };
  const COVE = [[0, 0], [0.12, 0.02], [0.12, 0.12], [0.3, 0.24], [0.52, 0.42], [0.52, 0.58], [-0.35, 0.58]];
  const SLIM = [[0, 0], [0.1, 0.02], [0.1, 0.3], [0.2, 0.4], [0.28, 0.5], [0.28, 0.86], [-0.35, 0.86]];
  const end = BAB.length / 2;
  for (const s of [-1, 1]) {
    const span = (a, b) => ({ x0: Math.min(s * a, s * b), x1: Math.max(s * a, s * b) });
    cornice({ ...span(BAB.tower, end), d0: -BAB.wingD, d1: BAB.wingD }, 8, SLIM);
    cornice({ ...span(BAB.centre, BAB.tower), d0: -BAB.towerD, d1: BAB.towerD }, 11.1, COVE);
    // Gable end of the wing, and the tower's flank above the wing's roof
    const g = (d, y, x) => babAt(s * x, y, d);
    f.add([g(-BAB.wingD, 0, end), g(BAB.wingD, 0, end), g(BAB.wingD, 8, end), g(-BAB.wingD, 8, end)], babDir(s, 0, 0),
      L.wall);
    f.add([g(-BAB.towerD, 8, BAB.tower), g(BAB.towerD, 8, BAB.tower), g(BAB.towerD, 11.1, BAB.tower),
      g(-BAB.towerD, 11.1, BAB.tower)], babDir(s, 0, 0), L.wall);
  }
  const front = { x0: -BAB.centre, x1: BAB.centre, d0: c1, d1: BAB.pierD - 0.05 },
    rear = { ...front, d0: -(BAB.pierD - 0.05), d1: c0 };
  cornice(front, 11.65, COVE);
  cornice(rear, 11.65, COVE);
  for (const b of [front, rear]) for (const s of [-1, 1]) { // their sides above the towers
    f.add([babAt(s * BAB.centre, 11.1, b.d0), babAt(s * BAB.centre, 11.1, b.d1), babAt(s * BAB.centre, 11.65, b.d1),
      babAt(s * BAB.centre, 11.65, b.d0)], babDir(s, 0, 0), L.wall);
  }
  // Attic over the front, set back a little
  const attic = { x0: -6.95, x1: 6.95, d0: c1 + 0.3, d1: BAB.faceD };
  const corners = [[attic.x0, attic.d0], [attic.x1, attic.d0], [attic.x1, attic.d1], [attic.x0, attic.d1]];
  corners.forEach(([a, b], i) => {
    const [c, d] = corners[(i + 1) % 4];
    f.add([babAt(a, 12.2, b), babAt(c, 12.2, d), babAt(c, 13.15, d), babAt(a, 13.15, b)], babAt(0, 12.6, 5), L.wall);
  });
  cornice(attic, 13.15, COVE);

  yield;
  babEmblem(f);

  // Flagpole
  const N = 6, foot = 13.6, top = FLAG.y + 0.15;
  const ring = (y, r) => Array.from({ length: N }, (_, i) => babAt(Math.cos(i / N * Math.PI * 2) * r, y,
    FLAG.d + Math.sin(i / N * Math.PI * 2) * r));
  for (const [[y0, r0], [y1, r1]] of pairs([[foot, 0.09], [top, 0.05], [top + 0.06, 0.12], [top + 0.18, 0.12],
    [top + 0.26, 0.02]])) {
    const a = ring(y0, r0), b = ring(y1, r1);
    for (let i = 0; i < N; i++) f.add([a[i], a[(i + 1) % N], b[(i + 1) % N], b[i]], babAt(0, (y0 + y1) / 2, FLAG.d),
      L.pole);
  }
}

// The year on the rear block, over its arch, in both kinds of figures as in the photograph: strokes on a grid of 4 x 7
function babDate(f) {
  const FIGURES = [
    [[[1, 6], [2, 7], [2, 0]]], // 1
    [[[3, 4], [1, 4], [0, 5], [1, 7], [3, 7], [3, 2], [2, 0], [1, 0]]], // 9
    [[[3, 0], [3, 7], [0, 2], [4, 2]]], // 4
    [[[3, 4], [1, 4], [0, 5], [1, 7], [3, 7], [3, 2], [2, 0], [1, 0]]],
    [[[0.5, 3.2], [2.5, 3.2]]], [[[0.5, 2.6], [1.8, 2.6], [1.8, 3.8], [0.8, 3.8], [0.8, 2.6]]], // the dash and the letter of the hijri year
    [[[2, 7], [2.4, 0]]], [[[0.4, 7], [0.8, 0]], [[0.4, 6], [1.4, 5.4], [2.2, 6], [3, 5.4], [3.6, 7]]], // ١٣
    [[[0.4, 6.6], [3.2, 7], [3, 0]]], [[[0.2, 0], [1.8, 7], [3.6, 0]]] // ٦٨
  ];
  const unit = 0.036, step = 0.2, y0 = 5.92, d = BAB.court[0] + 0.02, w = 0.017;
  FIGURES.forEach((strokes, i) => {
    const x0 = (i - FIGURES.length / 2) * step;
    for (const line of strokes) for (const [a, b] of pairs(line)) {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / l * w, ny = (b[0] - a[0]) / l * w;
      const at = ([x, y], k) => babAt(-(x0 + x * unit + nx * k), y0 + y * unit + ny * k, d);
      f.add([at(a, 1), at(b, 1), at(b, -1), at(a, -1)], babDir(0, 0, 1), BAB_LOOKS.letter);
    }
  });
}

// The bronze arms over the arch: a bellied shield with four notches cut into it, a crown of spikes on its rim and
// branches with scrolls and buds down both sides. The sizes are from the photographs (1 m = 35 px there).
function babEmblem(f) {
  const { bronze, notch } = BAB_LOOKS;
  const y0 = 6.75, d0 = BAB.faceD + 0.02;
  const at = (x, y, d) => babAt(x, y0 + y, d0 + d);
  const back = at(0, 0, -2);
  const TOP = 0.68, POINT = -0.7, HALF = 0.79;
  const half = (y) => HALF * Math.pow(Math.max(0, 1 - ((TOP - y) / (TOP - POINT)) ** 1.9), 0.62); // width of the shield at a height
  const belly = (x, y) => 0.16 + 0.4 * Math.sqrt(Math.max(0, 1 - (x / (HALF * 1.08)) ** 2)) * (0.55 + 0.45 * (y - POINT) / (TOP - POINT));
  const COLS = 10, ROWS = 9;
  const row = (i) => lerp(TOP, POINT, Math.pow(i / ROWS, 0.85));
  const skin = (i, j, out = 0) => { const y = row(i), x = half(y) * (j / COLS * 2 - 1); return at(x, y, belly(x, y) + out); };
  for (let i = 0; i < ROWS; i++) {
    for (let j = 0; j < COLS; j++) {
      const quad = [skin(i, j), skin(i, j + 1), skin(i + 1, j + 1), skin(i + 1, j)];
      f.add(i + 1 === ROWS ? quad.slice(0, 3) : quad, back, bronze);
    }
  }
  for (const side of [0, COLS]) for (let i = 0; i < ROWS; i++) { // its edge back to the wall
    const a = skin(i, side), b = skin(i + 1, side), x = side ? 1 : -1;
    f.add([a, b, at(half(row(i + 1)) * x, row(i + 1), 0), at(half(row(i)) * x, row(i), 0)], babDir(x, -0.3, 0), bronze);
  }
  // The notches: strokes of a zigzag
  const zig = Array.from({ length: 9 }, (_, i) => [lerp(-0.6, 0.6, i / 8), i % 2 ? 0.44 : 0.2]);
  for (const [a, b] of pairs(zig)) {
    const on = ([x, y], k) => at(x + k, y, belly(x, y) + 0.012);
    f.add([on(a, -0.022), on(a, 0.022), on(b, 0.022), on(b, -0.022)], back, notch);
  }
  // The crown: a band with studs, spikes on it
  const N = 12, RIM = [0.86, 0.5], band = (j, y, r = 1) => { const t = Math.PI * (1 - j / N);
    return at(Math.cos(t) * RIM[0] * r, y, 0.06 + Math.sin(t) * RIM[1] * r); };
  for (let j = 0; j < N; j++) {
    const ring = (ya, ra, yb, rb, out) => f.add([band(j, ya, ra), band(j + 1, ya, ra), band(j + 1, yb, rb), band(j, yb, rb)], out, bronze);
    const t = Math.PI * (1 - (j + 0.5) / N), way = babDir(Math.cos(t), 0, Math.sin(t));
    ring(0.7, 0.98, 0.76, 1.05, way); ring(0.76, 1.0, 0.92, 0.98, way); ring(0.92, 1.04, 0.98, 1.0, way);
    ring(0.7, 0.98, 0.7, 0.5, { dir: [0, -1, 0] }); ring(0.98, 1.0, 0.98, 0.6, { dir: [0, 1, 0] });
  }
  // A closed pyramid from a small square at `a` to the point `b`
  const spike = (a, b, r) => {
    const foot = [[-r, 0], [0, r], [r, 0], [0, -r * 0.6]].map(([x, d]) => at(a[0] + x, a[1], a[2] + d)), tip = at(...b);
    const mid = at(a[0], a[1], a[2]);
    for (let i = 0; i < 4; i++) f.add([foot[i], foot[(i + 1) % 4], tip], mid, bronze);
  };
  for (let i = 0; i <= 8; i++) {
    const t = Math.PI * (1 - (i + 0.5) / 9), c = Math.cos(t), z = Math.sin(t), h = i % 2 ? 0.34 : 0.46;
    spike([c * 0.78, 0.96, 0.06 + z * 0.44], [c * 0.95, 0.96 + h, 0.06 + z * 0.58], 0.085);
  }
  // Buds and leaves
  const bud = (x, y, d, r) => {
    const q = (i, j) => { const a = i / 6 * Math.PI * 2, b = (j / 4 - 0.5) * Math.PI;
      return at(x + Math.cos(a) * Math.cos(b) * r, y + Math.sin(b) * r, d + Math.sin(a) * Math.cos(b) * r); };
    for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) {
      const quad = [q(i, j), q(i + 1, j), q(i + 1, j + 1), q(i, j + 1)];
      f.add(j === 0 ? [quad[0], quad[2], quad[3]] : j === 3 ? quad.slice(0, 3) : quad, at(x, y, d), bronze);
    }
  };
  const leaf = (x, y, d, dx, dy, width) => {
    const n = Math.hypot(dx, dy), sx = -dy / n * width, sy = dx / n * width;
    const root = at(x, y, d), tip = at(x + dx, y + dy, d + 0.14), ridge = at(x + dx * 0.45, y + dy * 0.45, d + 0.2);
    const a = at(x + dx * 0.4 + sx, y + dy * 0.4 + sy, d - 0.04), b = at(x + dx * 0.4 - sx, y + dy * 0.4 - sy, d - 0.04);
    for (const t of [[root, a, ridge], [a, tip, ridge], [tip, b, ridge], [b, root, ridge]]) f.add(t, back, bronze);
  };
  // A scroll: a band that winds up, `turn` 1 or -1
  const scroll = (x, y, d, r, from, turn) => {
    const q = (i, k) => { const t = i / 9, a = from + turn * t * 4.4, u = r * (1 - 0.72 * t);
      return at(x + Math.cos(a) * u, y + Math.sin(a) * u, d + 0.12 * t + k); };
    for (let i = 0; i < 9; i++) {
      const c = [0, 1].map((e) => { const t = (i + e) / 9, a = from + turn * t * 4.4, u = r * (1 - 0.72 * t) * 0.62;
        return at(x + Math.cos(a) * u, y + Math.sin(a) * u, d + 0.12 * t + 0.05); });
      f.add([q(i, 0.1), q(i + 1, 0.1), c[1], c[0]], back, bronze);
      f.add([q(i, 0.1), q(i + 1, 0.1), q(i + 1, -0.08), q(i, -0.08)], at(x, y, d), bronze);
    }
  };
  for (const s of [-1, 1]) {
    // The plume over the shoulder, then the branch down to the point
    scroll(s * 1.12, 1.02, 0.2, 0.26, s > 0 ? 3.6 : -0.46, -s);
    scroll(s * 1.32, 0.66, 0.16, 0.17, s > 0 ? 2.4 : 0.74, -s);
    leaf(s * 0.92, 0.72, 0.16, s * 0.32, 0.62, 0.15); leaf(s * 0.98, 0.7, 0.1, s * 0.05, 0.56, 0.12);
    leaf(s * 0.9, 0.62, 0.2, s * 0.44, 0.22, 0.14);
    for (let i = 0; i < 9; i++) {
      const y = lerp(0.46, -0.96, i / 8), k = (1 - i * 0.04) * (i % 2 ? 0.82 : 1.12), sway = i % 2 ? 0.03 : -0.02;
      const x = s * (half(Math.max(y + 0.12, POINT)) * 0.97 + 0.12 + sway + (i > 6 ? 0.06 : 0));
      leaf(x - s * 0.02, y + 0.16, 0.12, s * 0.36 * k, 0.06 - 0.26 * k, 0.13 * k);
      leaf(x - s * 0.06, y + 0.12, 0.2, s * (0.05 - 0.02 * i), -0.36 * k, 0.12 * k);
      if (i % 3 === 0) leaf(x + s * 0.06, y + 0.04, 0.22, s * 0.2, 0.2, 0.07);
      if (i % 3 === 1) scroll(x + s * 0.17, y + 0.02, 0.12, 0.15 * k, s > 0 ? 2.4 : 0.74, -s);
      else bud(x + s * (0.27 - 0.014 * i), y - 0.03, 0.2, 0.085 * k);
    }
    leaf(s * 0.3, -0.86, 0.16, s * -0.22, -0.2, 0.1); bud(s * 0.1, -1.02, 0.16, 0.07);
  }
}

// The flag: white at the hoist, red, five white points between; it hangs in loose folds in the light wind
const FLAG = { y: 19.2, d: 5.4, width: 2.5, height: 1.5 };

function flagMaterial() {
  if (_flagMaterial) return _flagMaterial;
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.75, side: THREE.DoubleSide });
  const across = positionGeometry.x.div(FLAG.width), down = positionGeometry.y.div(FLAG.height).negate();
  // Folds run from the hoist to the fly and grow on the way; the fly sags
  const phase = across.mul(7.5).sub(uTime.mul(2.6)).add(down.mul(0.9));
  const swing = sin(phase).mul(0.2).add(sin(phase.mul(1.9).add(uTime.mul(0.7))).mul(0.07)).mul(across.mul(1.4).min(1.0));
  const sag = across.mul(across).mul(sin(uTime.mul(0.45)).mul(0.12).add(0.62));
  mat.positionNode = vec3(positionGeometry.x.mul(float(0.9).sub(across.mul(0.06))), positionGeometry.y.sub(sag), swing);
  mat.normalNode = normalize(cross(positionView.dFdx(), positionView.dFdy()));
  const edge = abs(fract(down.mul(5.0)).sub(0.5)).mul(-2.0).add(1.0).mul(0.16).add(0.3).toVar('serration');
  const red = smoothstep(edge.sub(fwidth(across)), edge.add(fwidth(across)), across);
  const cloth = mix(color(0xf2f0ec), color(0xc4122a), red);
  mat.colorNode = cloth;
  mat.emissiveNode = cloth.mul(shopNightFactor()).mul(0.25);
  return (_flagMaterial = mat);
}

function babFlag() {
  const geometry = new THREE.PlaneGeometry(FLAG.width, FLAG.height, 20, 5);
  geometry.translate(FLAG.width / 2, -FLAG.height / 2, 0);
  const flag = new THREE.Mesh(geometry, flagMaterial());
  flag.name = 'BabAlBahrainFlag';
  flag.position.set(...babAt(0, FLAG.y, FLAG.d));
  flag.rotation.y = 0.12; // blown south-east, by the same wind that turns the rotors
  flag.userData.cullDistance = 900;
  return flag;
}

/**
 * The garden on the island before the gate, as sites for createTreeField() (js/trees.js): clipped hedges with a way
 * through them, bushes on stems and low broad trees, as the photographs show them; two date palms before the wings.
 */
function babGarden() {
  const FICUS = 2, CLIPPED = 3, turn = (dx, dz) => Math.atan2(dx, dz), across = turn(...BAB.along);
  const sites = [];
  const plant = (x, z, species, rest) => sites.push({ x, y: 0.22, z, scale: 1, tier: 1, species, ...rest });
  // Before the gate: x along its front, d out from it
  const at = (x, d) => { const [wx, , wz] = babAt(x, 0, d); return [wx, wz]; };
  for (const s of [-1, 1]) {
    for (const x of [3.4, 7.2]) plant(...at(s * x, 30), CLIPPED, { variant: 1, yaw: across, scale: 0.9 });
    plant(...at(s * 5.2, 27.6), CLIPPED, { variant: 0, scale: 0.68 });
    plant(...at(s * 8.2, 34), FICUS, { scale: 0.6, yaw: s * 2 });
    plant(...at(s * 22, 13.6), 0, { variant: 1, scale: 1.02, yaw: s * 2.4 });
  }
  plant(...at(-5.2, 37.6), FICUS, { scale: 0.5, yaw: 4 });
  plant(...at(6.4, 38.5), FICUS, { scale: 0.56, yaw: 1 });
  // Along the far kerb of the island: t along it from its western corner, n in from it, with a way through
  const EDGE = [0.662, -0.749], far = (t, n) => [-27.2 + EDGE[0] * t - EDGE[1] * n, -34.7 + EDGE[1] * t + EDGE[0] * n];
  for (const t of [5.4, 9.5, 17.6, 21.7, 25.8]) plant(...far(t, 2.3), CLIPPED, { variant: 1, yaw: turn(...EDGE), scale: 0.92 });
  for (const [t, n, scale] of [[12.4, 3.6, 0.62], [14.8, 3.6, 0.58], [3, 3.4, 0.78], [8, 5.6, 0.55], [20, 5.8, 0.72], [24.5, 5.4, 0.6]]) {
    plant(...far(t, n), CLIPPED, { variant: 0, scale });
  }
  return sites;
}

function* buildBab(group, colliders) {
  const f = new Faces();
  f.beam = ([, y]) => 0.38 + 0.62 * Math.exp(-Math.max(0, y - 1) / 5); // floodlit from the pavement
  yield* babGate(f);
  yield;
  const gate = new THREE.Mesh(f.geometry(), landmarkMaterial());
  gate.name = 'BabAlBahrain';
  gate.castShadow = gate.receiveShadow = true;
  gate.userData.shadowStandIn = true;
  group.add(gate, babFlag());

  // The street and the footpaths stay open: only piers and wings reach the ground, the rest hangs above
  const box = (x0, x1, d0, d1, y0, y1) => colliders.push(prismCollider(
    [[x0, d0], [x1, d0], [x1, d1], [x0, d1]].map(([x, d]) => { const p = babAt(x, 0, d); return [p[0], p[2]]; }), y0, y1));
  const { sideArch: a, court: [c0, c1] } = BAB;
  const end = BAB.length / 2, face = BAB.pierD;
  for (const s of [-1, 1]) {
    const span = (from, to, ...rest) => box(Math.min(s * from, s * to), Math.max(s * from, s * to), ...rest);
    span(BAB.tower, end, -BAB.wingD, BAB.wingD, 0, 8.8);
    span(a.x + a.r, BAB.tower, -BAB.towerD, BAB.towerD, 0, 11.6);
    span(BAB.arch.r, a.x - a.r, c0, face, 0, 9.2);
    span(BAB.rearArch.r, a.x - a.r, -face, c0, 0, 9.2);
    span(BAB.centre, a.x + a.r, -BAB.towerD, BAB.towerD, a.spring + a.r, 11.6);
  }
  box(-BAB.centre, BAB.centre, c1, face, BAB.arch.spring + BAB.arch.r - 0.1, 13.65);
  box(-BAB.centre, BAB.centre, -face, c0, BAB.rearArch.spring + BAB.rearArch.r - 0.1, 12.2);
}

// ============================================================================
// BAHRAIN FINANCIAL HARBOUR
// ============================================================================

// Twin slabs, the same but turned round. One end stands upright, a white horn and a mast on it; the other leans back like
// a full sail, from the whole length of the plan at the foot to a third of it at the roof. The profile is measured
// off a photograph of the broad side. Local frame: u from the upright end, v across.
const BFH = {
  towers: [ // the middle of the upright end, the way to the other, length and breadth on the map
    { x: -296, z: -415.6, dir: [0.4613, 0.8872], length: 69.3, width: 26.7 },
    { x: -132.2, z: -418, dir: [-0.4613, -0.8872], length: 73.3, width: 32.4 }
  ],
  crown: 199.4, roof: 211, horn: 232, mast: 260, storey: 4, foot: 33,
  ladder: [8, 16], post: 18.2, // the strip of white bands on each broad side and the post beside it
  slit: 19.3, // a dark joint between the post and the sail
  corner: 4.8, bay: 0.36, // the upright end's corners are cut back below the crown; share of its breadth that is not
  notch: [171, 176.8], ridge: 222.6 // the gap below the sail's tip, and the fin over it
};
// Share of the length still there at each height: the sail, and the tip above the gap
const bfhReach = curve([[33, 1], [41, 0.928], [51, 0.842], [61, 0.772], [71, 0.717], [92, 0.626], [112, 0.564],
  [133, 0.532], [153, 0.516], [171, 0.51]]);
const bfhTip = curve([[176.8, 0.482], [184, 0.468], [194, 0.443], [204, 0.398], [214.6, 0.336], [222.6, 0.276]]);
const BFH_LOOKS = {
  glass: { color: linear(0x6da38d), surface: SURFACE.glass },
  slot: { color: linear(0x24332f), surface: SURFACE.render },
  bands: { color: linear(0x4c7d6d), surface: SURFACE.bands, flood: 0.35 },
  white: { color: linear(0xe4e8e6), surface: SURFACE.panel, flood: 0.45 },
  edge: { color: linear(0xc9d0ce), surface: SURFACE.panel, flood: 0.7 },
  roof: { color: linear(0xb9bcb8), surface: SURFACE.render },
  crown: { color: linear(0xf0f2f1), surface: SURFACE.panel, flood: 0.8 },
  beacon: WTC_LOOKS.beacon
};

function bfhTower(f, tower) {
  const L = BFH_LOOKS;
  const [ux, uz] = tower.dir, half = tower.width / 2;
  const at = (u, y, v) => [tower.x + ux * u - uz * v, y, tower.z + uz * u + ux * v];
  const way = (u, y, v) => ({ dir: [ux * u - uz * v, y, uz * u + ux * v] });
  const UP = way(0, 1, 0), DOWN = way(0, -1, 0);
  const [n0, n1] = BFH.notch;
  const reach = (y) => tower.length * (y < BFH.foot ? 1 : y < n1 ? bfhReach(Math.min(y, n0)) : bfhTip(y));
  const cells = (list) => list.map(([a, y]) => [a / 2.1, y / BFH.storey]);
  // A box standing on a wall or free: u, y and v ranges
  const box = (u0, u1, y0, y1, v0, v1, look) => {
    const c = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    f.bar(c.map(([u, v]) => at(u, y0, v)), c.map(([u, v]) => at(u, y1, v)), look);
  };
  // An upright wall between two points [u, v] of the plan; `shade` for what the crown keeps in the dark
  const wall = (a, b, y0, y1, dir, look, shade = null) => {
    const w = Math.hypot(b[0] - a[0], b[1] - a[1]);
    f.add([at(a[0], y0, a[1]), at(b[0], y0, b[1]), at(b[0], y1, b[1]), at(a[0], y1, a[1])], way(...dir), look,
      cells([[0, y0], [w, y0], [w, y1], [0, y1]]), shade && [shade[0], shade[0], shade[1], shade[1]]);
  };
  const body = [0, 16, BFH.foot, 37, 41, 46, 51, 56, 61, 66, 71, 81, 92, 102, 112, 122, 133, 153, n0];
  const tip = [n1, 180, 184, 189, 194, 199, 204, 209, 214.6];
  const [l0, l1] = BFH.ladder, { crown, roof, corner, post, slit } = BFH, bay = half * BFH.bay;
  for (const s of [1, -1]) {
    const v = s * half, out = way(0, 0, s);
    const side = (u0, u1, y0, y1, look, d = 0) => wall([u0, v + s * d], [u1, v + s * d], y0, y1, [0, 0, s], look);
    side(corner, l0, 0, crown, L.glass);
    side(l0, l1, 0, crown, L.bands, 0.25);
    box(l1, post, 0, roof + 1.5, v - s * 0.3, v + s * 0.8, L.white);
    box(l0 - 0.35, l0 + 0.1, 0, crown, v - s * 0.3, v + s * 0.4, L.white);
    side(post, slit, 0, roof, L.slot);
    // The cut corner: in the shade, darkest under the crown
    const deep = [0.62, 0.62], under = [0.62, 0.22];
    for (const [y0, y1, shade] of [[0, crown - 22, deep], [crown - 22, crown, under]]) {
      wall([corner, s * bay], [corner, v], y0, y1, [-1, 0, 0], L.glass, shade);
      wall([-1.4, s * bay], [corner, s * bay], y0, y1, [0, 0, s], L.glass, shade);
    }
    f.add([at(0, crown, s * bay), at(corner, crown, s * bay), at(corner, crown, v), at(0, crown, v)], DOWN, L.slot);
    // The sail, its slim bright edge along the broad side's rim
    const rim = (y) => [[-0.6, -0.4], [0.35, -0.4], [0.35, 0.35], [-0.6, 0.35]]
      .map(([du, dv]) => at(reach(y) + du, y, v + s * dv));
    for (const levels of [body, tip]) for (const [y0, y1] of pairs(levels)) {
      f.add([at(slit, y0, v), at(reach(y0), y0, v), at(reach(y1), y1, v), at(slit, y1, v)], out, L.glass,
        cells([[slit, y0], [reach(y0), y0], [reach(y1), y1], [slit, y1]]));
      if (y0 >= BFH.foot) f.bar(rim(y0), rim(y1), L.edge, false);
    }
    // Glass goes on across the gap below the tip, set back at the sail's end
    side(slit, reach(n0) - 5, n0, n1, L.glass);
    for (const [y, u] of [[n0 - 0.4, reach(n0)], [n1 - 0.6, reach(n1)]]) {
      box(slit, u + 0.5, y, y + 1.5, v - s * 0.3, v + s * 0.5, L.white);
    }
  }
  // The upright end: a bay of glass between the cut corners
  wall([-1.4, -bay], [-1.4, bay], 0, roof, [-1, 0, 0], L.glass);
  // The crown closes over the corners: three storeys of green glass between white rings, the bay a step before it
  for (const s of [1, -1]) {
    wall([0, s * (half + 0.3)], [l1, s * (half + 0.3)], crown, roof, [0, 0, s], L.glass);
    wall([0, s * bay], [0, s * (half + 0.3)], crown, roof, [-1, 0, 0], L.glass);
    wall([-1.4, s * bay], [0, s * bay], crown, roof, [0, 0, s], L.glass);
    for (let i = 0; i < 4; i++) {
      const y = crown + i * 3.7, h = i ? 1 : 1.3;
      box(-0.4, l1, y, y + h, s * (half - 0.2), s * (half + 0.8), L.white);
      box(-0.5, 0.2, y, y + h, s * bay, s * (half + 0.8), L.white);
    }
  }
  for (let i = 0; i < 4; i++) box(-1.9, 0.2, crown + i * 3.7, crown + i * 3.7 + 1, -bay - 0.4, bay + 0.4, L.white);
  // The sail's face, with two ribs up it
  const face = (y0, y1, back = 0) => f.add([at(reach(y0) - back, y0, -half), at(reach(y0) - back, y0, half),
    at(reach(y1) - back, y1, half), at(reach(y1) - back, y1, -half)], at(0, y0, 0), L.glass,
    cells([[0, y0], [tower.width, y0], [tower.width, y1], [0, y1]]), back ? [0.5, 0.5, 0.2, 0.2] : null);
  for (const levels of [body, tip]) for (const [y0, y1] of pairs(levels)) {
    face(y0, y1);
    if (y0 < BFH.foot) continue;
    for (const v of [-half / 2, half / 2]) {
      const rib = (y) => [[-0.2, -0.3], [0.45, -0.3], [0.45, 0.3], [-0.2, 0.3]]
        .map(([du, dv]) => at(reach(y) + du, y, v + dv));
      f.bar(rib(y0), rib(y1), L.edge, false);
    }
  }
  f.add([[n0, -half], [n0, half], [n1, half], [n1, -half]].map(([y, v]) => at(reach(n0) - 5, y, v)), way(1, 0, 0), L.glass,
    cells([[0, n0], [tower.width, n0], [tower.width, n1], [0, n1]]), [0.5, 0.5, 0.2, 0.2]);
  for (const [y, u, dir] of [[n0, reach(n0), UP], [n1, reach(n1), DOWN]]) {
    f.add([at(reach(n0) - 5.2, y, -half), at(u, y, -half), at(u, y, half), at(reach(n0) - 5.2, y, half)], dir,
      dir === UP ? L.roof : L.slot);
    box(u - 0.4, u + 0.6, y - 0.5, y + 1, -half - 0.4, half + 0.4, L.edge);
  }
  // The fin that carries the tip up over the roof, white
  const [ridge, fin] = [BFH.ridge, tip.at(-1)], back = 19.4;
  f.add([at(reach(fin), fin, -half), at(reach(fin), fin, half), at(back + 0.6, ridge, half), at(back + 0.6, ridge, -half)],
    at(0, fin, 0), L.crown);
  f.add([at(back, roof, -half), at(back, roof, half), at(back, ridge, half), at(back, ridge, -half)], way(-1, 0, 0), L.roof);
  f.add([at(back, ridge, -half), at(back + 0.6, ridge, -half), at(back + 0.6, ridge, half), at(back, ridge, half)], UP, L.crown);
  for (const s of [1, -1]) {
    f.add([at(back, fin, s * half), at(reach(fin), fin, s * half), at(back + 0.6, ridge, s * half), at(back, ridge, s * half)],
      way(0, 0, s), L.crown);
    f.add([at(slit, roof, s * half), at(back, roof, s * half), at(back, fin, s * half), at(slit, fin, s * half)],
      way(0, 0, s), L.crown);
  }
  // The roof: a white plinth with sloping sides, and the horn, four hollow curved faces that run together into the mast
  const plinth = (y, a, b) => [[-1 + a, -half + b], [back, -half + b], [back, half - b], [-1 + a, half - b]].map(([u, v]) => at(u, y, v));
  f.add([at(-1.4, roof, -half - 0.3), at(back, roof, -half - 0.3), at(back, roof, half + 0.3), at(-1.4, roof, half + 0.3)], UP, L.roof);
  f.bar(plinth(roof, 0.6, 1), plinth(roof + 5.6, 2.6, 3), L.crown);
  const hornSize = curve([[0, 1], [0.15, 0.68], [0.4, 0.36], [0.7, 0.14], [1, 0.03]]);
  const horn = (t) => {
    const k = hornSize(t), y = lerp(roof + 5, BFH.horn, t), c = 5.5;
    return [[-4.5, -8], [7, -8], [7, 8], [-4.5, 8]].map(([a, b]) => at(c + a * k, y, b * k));
  };
  for (const [a, b] of pairs([0, 0.1, 0.2, 0.32, 0.46, 0.62, 0.8, 1])) f.bar(horn(a), horn(b), L.crown, false);
  box(5.1, 5.9, BFH.horn - 1, BFH.mast - 9, -0.4, 0.4, L.crown);
  box(5.3, 5.7, BFH.mast - 9, BFH.mast, -0.2, 0.2, L.crown);
  box(5.1, 5.9, BFH.mast, BFH.mast + 0.8, -0.4, 0.4, L.beacon);

  // The entrance on the outer side: a white portal round a glass hall
  const p0 = half - 0.5, p1 = half + 3, u0 = BFH.post + 1, u1 = tower.length - 1;
  const outer = tower.side;
  const portal = (a, b, y0, y1, look = L.white, d0 = p0, d1 = p1) => box(a, b, y0, y1, outer * d0, outer * d1, look);
  portal(u0 - 1, u1 + 1, 30.4, 32.6, L.white, p0, p1 + 1);
  portal(u0, u0 + 1.6, 0, 27); portal(u1 - 1.6, u1, 0, 27); portal(u0, u1, 25, 27);
  portal(u0 + 11, u0 + 12.6, 0, 18); portal(u1 - 12.6, u1 - 11, 0, 18); portal(u0 + 11, u1 - 11, 17, 18.8);
  for (const y of [4, 8, 12, 16, 20]) { portal(u0, u0 + 11, y, y + 1.7); portal(u1 - 11, u1, y, y + 1.7); }
  portal(u0 + 11, u1 - 11, 20.6, 22.2);
  const hall = (a, b, y0, y1) => f.add([at(a, y0, outer * (p1 - 0.6)), at(b, y0, outer * (p1 - 0.6)),
    at(b, y1, outer * (p1 - 0.6)), at(a, y1, outer * (p1 - 0.6))], way(0, 0, outer), L.glass,
    cells([[a, y0], [b, y0], [b, y1], [a, y1]]));
  hall(u0, u1, 0, 25);
  for (let i = 1; i < 5; i++) { const u = lerp(u0 + 12, u1 - 12, i / 5); portal(u - 0.4, u + 0.4, 0, 17, L.white,
    p1 - 0.6, p1 - 0.1); }
  portal(u0 + 12, u1 - 12, 4.6, 5, L.white, p1, p1 + 3.4); // canopy over the doors
}

// The office tower beside them, of the same white bands and green glass; its outline is the map's, clockwise from above
const BFH_OFFICE = {
  outline: [[-33.4, -435.7], [-53.6, -474.1], [-89.8, -454.6], [-81.3, -444.7], [-64.7, -435.3], [-46, -432]], height: 68
};

function bfhOffice(f) {
  const L = BFH_LOOKS, { outline, height } = BFH_OFFICE;
  const mid = [0, 1].map((k) => outline.reduce((sum, p) => sum + p[k], 0) / outline.length);
  const heart = [mid[0], height / 2, mid[1]];
  const slab = (y0, y1, grow, look) => {
    const ring = (y) => outline.map(([x, z]) => {
      const k = 1 + grow / Math.hypot(x - mid[0], z - mid[1]);
      return [mid[0] + (x - mid[0]) * k, y, mid[1] + (z - mid[1]) * k];
    });
    const low = ring(y0), high = ring(y1), n = low.length;
    for (let i = 0; i < n; i++) f.add([low[i], low[(i + 1) % n], high[(i + 1) % n], high[i]], heart, look);
    for (let i = 1; i < n - 1; i++) f.add([high[0], high[i], high[i + 1]], { dir: [0, 1, 0] }, look);
  };
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length], w = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // The side to the town is a ladder of white bands with a strip of glass up its middle, the one to the water all glass
    const parts = i === 0 ? [[0, 0.14, L.white], [0.14, 0.42, L.bands], [0.42, 0.56, L.glass], [0.56, 1, L.bands]]
      : [[0, 1, i === 1 ? L.glass : L.bands]];
    for (const [from, to, look] of parts) {
      const p = (t, y) => [lerp(a[0], b[0], t), y, lerp(a[1], b[1], t)], u = w * (to - from) / 2.1, up = height / BFH.storey;
      f.add([p(from, 0), p(to, 0), p(to, height), p(from, height)], heart, look, [[0, 0], [u, 0], [u, up], [0, up]]);
    }
  });
  slab(0, 6, 0.3, L.white);
  slab(height - 0.4, height + 0.8, 0.4, L.white);
  slab(height + 0.8, height + 4.2, -3, L.bands);
  slab(height + 4.2, height + 4.8, -1, L.edge);
}

function* buildFinancialHarbour(group, colliders) {
  const f = new Faces();
  f.beam = ([, y]) => Math.max(0.12, Math.exp(-y / 40), y > 190 ? 0.9 : 0);
  for (const [i, tower] of BFH.towers.entries()) {
    tower.side = i ? -1 : 1;
    bfhTower(f, tower);
    yield;
    const at = (u, v) => [tower.x + tower.dir[0] * u - tower.dir[1] * v, tower.z + tower.dir[1] * u + tower.dir[0] * v];
    const half = tower.width / 2;
    for (const [y0, y1] of pairs([0, BFH.foot, 51, 71, 112, 171, BFH.roof, BFH.horn - 6])) {
      const u = y0 >= BFH.roof ? 9 : tower.length * (y0 < BFH.foot ? 1 : bfhReach(y0)), v = y0 >= BFH.roof ? 5 : half;
      colliders.push(prismCollider([at(0, -v), at(u, -v), at(u, v), at(0, v)], y0, y1));
    }
    const s = tower.side;
    colliders.push(prismCollider([at(BFH.post, s * half), at(tower.length, s * half), at(tower.length, s * (half + 3)),
      at(BFH.post, s * (half + 3))], 0, 32.6));
  }
  bfhOffice(f);
  colliders.push(prismCollider(BFH_OFFICE.outline, 0, BFH_OFFICE.height));
  const mesh = new THREE.Mesh(f.geometry(), landmarkMaterial());
  mesh.name = 'FinancialHarbour';
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.shadowStandIn = true;
  group.add(mesh);
}

// ============================================================================

/**
 * Builds the landmarks. `update(elapsed, camera)` turns the rotors and picks the detail; the colliders have the shape
 * of buildings.js: outlines with a bottom and a top.
 */
function* buildLandmarks(scene) {
  const group = new THREE.Group();
  group.name = 'Landmarks';
  const colliders = [];
  const updates = [yield* buildWorldTradeCenter(group, colliders)];
  yield; // (js/slices.js)
  yield* buildBab(group, colliders);
  yield;
  yield* buildFinancialHarbour(group, colliders);
  scene.add(group);
  return {
    group,
    colliders,
    trees: babGarden(),
    update(elapsed, camera) {
      uTime.value = elapsed;
      for (const update of updates) update(elapsed, camera.position);
    }
  };
}

export { buildLandmarks };
