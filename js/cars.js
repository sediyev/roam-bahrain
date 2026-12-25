import * as THREE from 'three/webgpu';
import { cityUniforms } from './tsl-materials.js';
import { thrift } from './thrift.js';
import {
  Fn,
  If,
  float,
  vec2,
  vec3,
  vec4,
  color,
  attribute,
  varying,
  vertexStage,
  sin,
  cos,
  atan,
  pow,
  dot,
  abs,
  fract,
  floor,
  min,
  max,
  clamp,
  mix,
  step,
  smoothstep,
  length,
  sqrt,
  fwidth,
  dFdx,
  dFdy,
  cross,
  normalize,
  select,
  normalView,
  positionView,
  positionViewDirection,
  uniform,
  texture,
  time,
  instanceIndex,
  struct
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LoftGeometry } from 'three/addons/geometries/LoftGeometry.js';
import { part, mirrorSection, roundedRectShape, roundedBox } from './vehicles.js';
import {
  PLATE,
  PLATES,
  PLATE_RECT,
  REGIONS,
  TAXI_NUMBERS,
  atlasRect,
  graphicUV,
  plateUV,
  vehicleGraphicsTexture
} from './vehicle-graphics.js';

// Car geometry and materials, lofted with LoftGeometry and adapted from Three.js CarGenerator. The bus (bus.js) lofts
// its body with the same machinery; the pieces every vehicle uses are in vehicles.js.

// Car bodies are lofted from ~45 cross-sections generated along the car out of a few smooth side- & plan-view curves
// (monotone cubic splines) plus elliptical roundings into the nose and tail: rounded plan-view corners, a hood that
// rolls down into the fascia, a tucked-in sill, crowned hood & deck, fender flares and circular wheel arches. A second,
// open loft sits on the belt line as the glasshouse (raked windshield & backlight, tumblehome side glass, crowned roof
// with rounded rails). All the detail (glass, seals, pillars, lamps, grilles, plates, door seams, police & taxi liveries,
// brake lights & turn signals) is painted by one TSL material from object-space position & normal, so each body type
// stays a single instanced draw call.
const CAR_PARTS = {
  BODY: 0,
  WINDOW: 1,
  TYRE: 2,
  ALLOY: 3,
  TRIM: 4,
  MIRROR: 5,
  SIGN: 6,
  FRONT: 7,
  REAR: 8
};

// Design tables. Curves are [z, value] control points (z = +front); nose / tail entries are [length, tip value,
// superellipse exponent] roundings of the same quantities into the tips.
const BODY_SPECS = {
  sedan: {
    name: 'sedan',
    zFront: 2.22,
    zRear: -2.28,
    wheelRadius: 0.35,
    wheelZ: 1.4,
    wheelX: 0.8,
    archGap: 0.036, // wheel arch radius = wheelRadius + archGap
    archFlare: 0.022, // extra half-width over the wheels
    tuck: 0.07, // sill tucked in from the widest point
    halfWidth: [[2.22, 0.9], [1.4, 0.918], [0, 0.926], [-1.4, 0.922], [-2.28, 0.908]],
    sill: [[2.22, 0.265], [1.2, 0.245], [-1.2, 0.245], [-2.28, 0.285]],
    shoulder: [[2.22, 0.68], [1.75, 0.76], [1.4, 0.772], [0, 0.782], [-1.4, 0.795], [-2.28, 0.77]],
    edge: [[2.08, 0.81], [1.55, 0.865], [0.82, 0.948], [0.3, 0.97], [-0.4, 0.985], [-1.2, 1.0], [-1.58, 0.995], [-1.88, 0.968], [-2.12, 0.94]],
    crown: [[2.1, 0.04], [0.95, 0.035], [0.68, 0.004], [-1.66, 0.004], [-1.92, 0.018], [-2.28, 0.014]],
    tumble: [[2.22, 0.12], [0.9, 0.1], [-1.6, 0.1], [-2.28, 0.115]],
    nose: { halfWidth: [0.32, 0.68, 2.8], edge: [0.14, 0.74, 2.6], crown: [0.14, 0.012, 2], sill: [0.16, 0.31, 2], shoulder: [0.22, 0.62, 2.6] },
    tail: { halfWidth: [0.3, 0.72, 2.8], edge: [0.1, 0.91, 3], crown: [0.1, 0.008, 2], sill: [0.16, 0.36, 2], shoulder: [0.22, 0.7, 2.6] },
    noseRake: { length: 0.55, y: [[0.25, 0.045], [0.36, 0], [0.54, 0], [0.68, 0.03], [0.78, 0.1], [0.86, 0.14]], plan: 0.085 },
    tailRake: { length: 0.42, y: [[0.27, 0.075], [0.44, 0], [0.56, 0], [0.62, 0.012], [0.76, 0.015], [0.94, 0.03]], plan: 0.065 },
    cabin: {
      cowl: 0.82,
      roofFront: -0.02,
      roofRear: -1.12,
      deck: -1.86,
      roofY: [[-0.02, 1.41], [-0.55, 1.445], [-1.12, 1.405]],
      rail: [0.62, 0.595], // roof rail half-width at the front & rear of the roof
      inset: 0.03, // side glass base inset from the body's top edge
      bulge: 0.014, // side glass outward curvature
      roofEdge: 0.05, // roof rail rounding height
      roofCrown: 0.035,
      roofRound: 4,
      pillars: [-0.36], // B (and C) pillar centres
      glassEnd: -1.56 // where the side glass ends on the belt, ahead of the deck: the C-pillar's base
    },
    doors: [0.79, -0.36, -0.98], // door shut lines
    handles: [-0.2, -0.86],
    // Fascias, painted by createLoftedCarMaterial (fasciaFront / fasciaRear). Lamps are quads given by their inner &
    // outer ends [u, bottom y, top y], u being |x| across the face that carries on round the corner along the side, so
    // lamps wrap into the fenders & quarter panels. Outlines are [|x|, y] polygons, counter-clockwise.
    // Mid-size sedan of the 2010s: rounded-rectangle lamps with a level top, a chrome-framed barred grille between
    // them, a small lower intake & fog lamps
    front: {
      lamp: { inner: [0.42, 0.64, 0.755], outer: [0.98, 0.66, 0.765], round: 0.03, drl: 'none', projectors: [0.28] },
      hood: 0.792, // hood shut line across the face
      grille: { outline: [[0, 0.6], [0.4, 0.6], [0.41, 0.74], [0, 0.74]], round: 0.03, mesh: 'bars', frame: 0.018 },
      intake: { outline: [[0, 0.36], [0.42, 0.36], [0.46, 0.5], [0, 0.5]], round: 0.04 },
      fogs: [0.7, 0.42, 0.045, 0.03] // fog lamp pods: |x|, y, half-width, half-height
    },
    // Level lamps wrapping round the corners onto the trunk lid (whose shut line runs through them), an emblem between
    // them, the plate in a recess on the lid, reflectors at the bumper's corners, a black valance with exhausts
    rear: {
      lamp: { inner: [0.44, 0.79, 0.885], outer: [1.0, 0.782, 0.892], round: 0.028, led: 'c' },
      lid: [0.62, 0.555], // trunk lid half-width & bottom edge (shut lines)
      emblem: [0.84, 0.042, 0.03], // centre badge: y, half-width, half-height
      badges: [[-0.45, 0.7, 0.085, 0.013, 0]], // chrome lettering: x, y, half-width, half-height, word (BADGE_WORDS)
      crease: 0.525, // a crease across the bumper
      reflector: [0.76, 0.47, 0.05, 0.011], // |x|, y, half-width, half-height
      diffuser: 0.43,
      exhaust: [0.5, 0.396]
    },
    plates: [0.46, 0.665], // front / rear plate centre heights
    chrome: true, // chrome strip along the side windows' sills
    police: true, // may carry the police livery
    cladding: 0, // height of the unpainted lower body cladding (SUVs)
    sign: false,
    rails: false,
    rearWiper: false,
    // Seat rows (seat-back z, front first) seen through the glass, see cabinInterior()
    interior: { seats: [-0.52, -1.26] }
  },
  // Mid-size SUV with an upright, squared-off glasshouse
  suv: {
    name: 'suv',
    zFront: 2.32,
    zRear: -2.37,
    wheelRadius: 0.38,
    wheelZ: 1.45,
    wheelX: 0.845,
    archGap: 0.05,
    archPower: 2.3,
    archFlare: 0.032,
    tuck: 0.065,
    upperRound: 3.8,
    halfWidth: [[2.32, 0.935], [1.45, 0.96], [0, 0.965], [-1.45, 0.962], [-2.37, 0.945]],
    sill: [[2.32, 0.38], [1.2, 0.335], [-1.2, 0.335], [-2.37, 0.415]],
    shoulder: [[2.32, 0.86], [1.75, 0.92], [1.45, 0.94], [0, 0.96], [-1.45, 0.975], [-2.37, 0.96]],
    edge: [[2.16, 1.02], [1.65, 1.09], [1.1, 1.115], [0.82, 1.12], [0, 1.135], [-0.95, 1.15], [-1.9, 1.165], [-2.37, 1.155]],
    crown: [[2.16, 0.045], [0.95, 0.04], [0.68, 0.004], [-2.37, 0.004]],
    tumble: [[2.32, 0.11], [0.9, 0.095], [-1.6, 0.095], [-2.37, 0.11]],
    nose: { halfWidth: [0.3, 0.76, 3], edge: [0.13, 0.95, 2.8], crown: [0.13, 0.015, 2], sill: [0.16, 0.43, 2], shoulder: [0.2, 0.74, 2.6] },
    tail: { halfWidth: [0.24, 0.81, 3], edge: [0.06, 1.12, 3], crown: [0.06, 0.004, 2], sill: [0.16, 0.46, 2], shoulder: [0.18, 0.9, 2.6] },
    noseRake: { length: 0.55, y: [[0.35, 0.08], [0.5, 0], [0.8, 0.008], [0.94, 0.045], [1.06, 0.11]], plan: 0.065 },
    tailRake: { length: 0.4, y: [[0.38, 0.08], [0.54, 0], [0.66, 0], [0.76, 0.016], [1.02, 0.02], [1.16, 0.025]], plan: 0.04 },
    cabin: {
      cowl: 0.86,
      roofFront: 0.02,
      roofRear: -1.86,
      deck: -2.25,
      roofY: [[0.02, 1.74], [-0.85, 1.765], [-1.86, 1.725]],
      rail: [0.695, 0.68],
      inset: 0.035,
      bulge: 0.012,
      roofEdge: 0.055,
      roofCrown: 0.03,
      roofRound: 4.4,
      pillars: [-0.36, -1.2],
      glassEnd: -2.02
    },
    doors: [0.8, -0.36, -1.06],
    handles: [-0.18, -0.92],
    // Angular lamps with an L-shaped running light either side of a wide hexagonal grille with horizontal bars; fog pods,
    // a lower intake & a silver skid plate in the black lower bumper
    front: {
      lamp: { inner: [0.46, 0.872, 0.95], outer: [1.06, 0.865, 0.985], round: 0.016, drl: 'l', projectors: [0.36, 0.56] },
      hood: 1.0,
      grille: { outline: [[0, 0.655], [0.48, 0.655], [0.545, 0.735], [0.44, 0.95], [0, 0.95]], round: 0.03, mesh: 'bars', frame: 0.022 },
      intake: { outline: [[0, 0.47], [0.5, 0.47], [0.53, 0.6], [0, 0.6]], round: 0.025 },
      fogs: [0.74, 0.55, 0.075, 0.045],
      skid: [[0, 0.37], [0.36, 0.37], [0.42, 0.455], [0, 0.455]]
    },
    // Level lamps from the liftgate round the D-pillar corners, outlined by an LED loop; an emblem between them
    rear: {
      lamp: { inner: [0.52, 0.965, 1.085], outer: [1.12, 0.955, 1.095], round: 0.024, led: 'outline' },
      lid: [0.66, 0.66], // liftgate half-width & bottom edge
      emblem: [1.02, 0.05, 0.036],
      badges: [[-0.44, 0.915, 0.075, 0.013, 1]],
      reflector: [0.84, 0.6, 0.012, 0.045],
      skid: [[0, 0.38], [0.38, 0.38], [0.44, 0.47], [0, 0.47]]
    },
    plates: [0.535, 0.82],
    chrome: false,
    police: true,
    cladding: 0.46,
    sign: false,
    rails: true,
    rearWiper: true,
    interior: { seats: [-0.5, -1.38] },
    privacyGlass: true // tinted glass behind the B-pillar
  }
};
// Taxi: a compact saloon of the 2010s (a Hyundai Elantra or the like, the shape of the cabs in front of Bab Al Bahrain):
// a wedge of a body with the windshield far forward, one long arch from the hood to a short, high tail, lamps swept back
// along the fenders, a slim bar grille over a big hexagonal intake. Painted white with a red roof (spec.roofPaint: the
// pillars & roof rails too), a small lit sign on the roof.
BODY_SPECS.taxi = Object.assign({}, BODY_SPECS.sedan, {
  name: 'taxi',
  zFront: 2.25,
  zRear: -2.29,
  wheelRadius: 0.335,
  wheelZ: 1.35,
  wheelX: 0.785,
  halfWidth: [[2.25, 0.875], [1.35, 0.888], [0, 0.89], [-1.35, 0.888], [-2.29, 0.87]],
  sill: [[2.25, 0.25], [1.2, 0.225], [-1.2, 0.225], [-2.29, 0.29]],
  shoulder: [[2.25, 0.64], [1.7, 0.735], [1.35, 0.76], [0, 0.8], [-1.35, 0.835], [-2.29, 0.82]],
  edge: [[2.1, 0.755], [1.6, 0.85], [1.0, 0.935], [0.4, 0.965], [-0.4, 0.995], [-1.2, 1.025], [-1.75, 1.035], [-2.1, 1.01]],
  crown: [[2.1, 0.045], [1.2, 0.04], [0.9, 0.004], [-1.75, 0.004], [-1.98, 0.016], [-2.29, 0.012]],
  tumble: [[2.25, 0.13], [0.9, 0.1], [-1.6, 0.105], [-2.29, 0.125]],
  nose: { halfWidth: [0.42, 0.6, 2.5], edge: [0.16, 0.68, 2.4], crown: [0.16, 0.012, 2], sill: [0.16, 0.3, 2], shoulder: [0.24, 0.58, 2.6] },
  tail: { halfWidth: [0.34, 0.68, 2.6], edge: [0.1, 0.975, 3], crown: [0.1, 0.008, 2], sill: [0.16, 0.37, 2], shoulder: [0.22, 0.72, 2.6] },
  noseRake: { length: 0.62, y: [[0.24, 0.05], [0.36, 0], [0.5, 0], [0.62, 0.035], [0.72, 0.11], [0.8, 0.17]], plan: 0.11 },
  tailRake: { length: 0.42, y: [[0.28, 0.08], [0.46, 0], [0.62, 0.006], [0.72, 0.03], [0.9, 0.035], [1.0, 0.045]], plan: 0.085 },
  cabin: {
    cowl: 1.06,
    roofFront: 0.12,
    roofRear: -0.86,
    deck: -1.88,
    roofY: [[0.12, 1.4], [-0.35, 1.436], [-0.86, 1.4]],
    rail: [0.595, 0.57],
    inset: 0.03,
    bulge: 0.014,
    roofEdge: 0.05,
    roofCrown: 0.035,
    roofRound: 3.8,
    pillars: [-0.3],
    glassEnd: -1.5
  },
  doors: [0.9, -0.3, -1.02],
  handles: [-0.14, -0.88],
  front: {
    lamp: { inner: [0.45, 0.6, 0.675], outer: [1.24, 0.69, 0.785], round: 0.02, drl: 'none', projectors: [0.24, 0.42] },
    hood: 0.722,
    grille: { outline: [[0, 0.615], [0.3, 0.615], [0.36, 0.665], [0, 0.69]], round: 0.02, mesh: 'bars', frame: 0.012 },
    intake: { outline: [[0, 0.31], [0.36, 0.31], [0.47, 0.42], [0.4, 0.53], [0, 0.53]], round: 0.03 },
    fogs: [0.63, 0.44, 0.075, 0.03]
  },
  rear: {
    lamp: { inner: [0.42, 0.835, 0.925], outer: [1.08, 0.82, 0.965], round: 0.026, led: 'c' },
    lid: [0.6, 0.6],
    emblem: [0.905, 0.04, 0.028],
    crease: 0.545,
    reflector: [0.66, 0.45, 0.07, 0.011],
    diffuser: 0.4,
    exhaust: [0.5, 0.37]
  },
  plates: [0.42, 0.735],
  sign: true,
  police: false,
  roofPaint: 0xd2281c,
  plateKind: 'taxi',
  marking: [-1.4, 0.875, 0.33, 0.21], // lettering over the rear wheel: centre z & y, width, height
  interior: { seats: [-0.34, -1.1] }
});
// Mid-size double-cab pickup (a Toyota Hilux or the like), the work car of the Gulf
BODY_SPECS.pickup = {
  name: 'pickup',
  zFront: 2.56,
  zRear: -2.76,
  wheelRadius: 0.39,
  wheelZ: 1.55,
  wheelX: 0.8,
  archGap: 0.06,
  archPower: 2.5,
  archFlare: 0.042,
  tuck: 0.06,
  upperRound: 4.2,
  stationStep: 0.46,
  proxyStep: 1.3,
  halfWidth: [[2.56, 0.87], [1.55, 0.892], [0, 0.895], [-1.55, 0.892], [-2.76, 0.875]],
  sill: [[2.56, 0.5], [1.3, 0.455], [-1.3, 0.455], [-2.76, 0.52]],
  shoulder: [[2.56, 0.92], [2.0, 0.99], [1.55, 1.0], [0, 1.02], [-1.55, 1.025], [-2.76, 1.02]],
  edge: [[2.42, 1.05], [1.95, 1.12], [1.35, 1.145], [1.05, 1.15], [0.1, 1.155], [-1.1, 1.165], [-2.0, 1.17], [-2.66, 1.165]],
  crown: [[2.42, 0.045], [1.25, 0.04], [0.95, 0.005], [-2.76, 0.004]],
  tumble: [[2.56, 0.1], [1.1, 0.085], [-1.1, 0.085], [-2.76, 0.085]],
  nose: { halfWidth: [0.3, 0.7, 2.9], edge: [0.13, 0.98, 2.8], crown: [0.13, 0.015, 2], sill: [0.18, 0.54, 2.2], shoulder: [0.2, 0.86, 2.8] },
  tail: { halfWidth: [0.2, 0.75, 3.2], edge: [0.06, 1.13, 3], crown: [0.06, 0.004, 2], sill: [0.18, 0.56, 2.2], shoulder: [0.16, 0.96, 2.8] },
  noseRake: { length: 0.5, y: [[0.48, 0.05], [0.6, 0], [0.86, 0.004], [0.98, 0.035], [1.1, 0.09]], plan: 0.06 },
  tailRake: { length: 0.3, y: [[0.52, 0.055], [0.62, 0], [0.7, 0], [0.8, 0.018], [1.16, 0.022]], plan: 0.03 },
  cabin: {
    cowl: 1.04,
    roofFront: 0.26,
    roofRear: -0.92,
    deck: -1.2,
    roofY: [[0.26, 1.775], [-0.3, 1.8], [-0.92, 1.785]],
    rail: [0.665, 0.655],
    inset: 0.035,
    bulge: 0.012,
    roofEdge: 0.055,
    roofCrown: 0.028,
    roofRound: 4.2,
    pillars: [-0.14],
    glassEnd: -1.02
  },
  doors: [0.98, -0.14, -1.0],
  handles: [0.04, -0.82],
  // Lamps wrapping back over the front wheels either side of a chrome-framed grille, a big body-coloured bumper with fog
  // lamps at its corners
  front: {
    lamp: { inner: [0.47, 0.855, 0.985], outer: [1.02, 0.905, 1.02], round: 0.02, drl: 'under', projectors: [0.3, 0.55] },
    hood: 1.03,
    grille: { outline: [[0, 0.75], [0.37, 0.75], [0.43, 0.98], [0, 0.98]], round: 0.03, mesh: 'bars', frame: 0.024, bars: [0.865] },
    intake: { outline: [[0, 0.56], [0.42, 0.56], [0.46, 0.7], [0, 0.7]], round: 0.03 },
    fogs: [0.68, 0.64, 0.06, 0.04],
    lip: 0.52 // black air dam below the bumper
  },
  // Tall lamps on the bed's corner posts either side of the tailgate; the plate in the step bumper
  rear: {
    lamp: { inner: [0.71, 0.76, 1.12], outer: [0.88, 0.76, 1.12], round: 0.012, led: 'stack' },
    lid: [0.69, 0.71], // tailgate half-width & bottom edge
    handle: 1.075,
    bumper: [0.48, 0.7]
  },
  plates: [0.63, 0.6],
  plateKind: 'goods',
  mirrorScale: [1.15, 1.25, 1.1],
  chrome: true,
  cladding: 0.5,
  sign: false,
  rails: false,
  rearWiper: false,
  bedCover: true,
  interior: { seats: [-0.22, -0.92] }
};
// High-roof van (a Toyota Hiace or the like): a stub of a nose, a tall windshield & a flat rear. As a staff & school
// minibus it has windows all along; carStyleCode({ livery: 2 }) closes them for a panel van. Its glasshouse is
// buildCargoCabin's (spec.cargo): spec.cabin describes the cab alone, its roof ending at the B-pillar, so the material's
// windshield & door glass outlines land on the cab.
BODY_SPECS.van = {
  name: 'van',
  zFront: 2.62,
  zRear: -2.74,
  wheelRadius: 0.35,
  wheelZ: 1.555,
  wheelX: 0.82,
  archGap: 0.05,
  archFlare: 0.012,
  tuck: 0.05,
  lowerRound: 4,
  upperRound: 5,
  upperSamples: [1],
  halfWidth: [[2.62, 0.9], [1.8, 0.935], [0.8, 0.94], [-2.74, 0.94]],
  sill: [[2.62, 0.34], [2.0, 0.34], [1.2, 0.36], [-2.74, 0.4]],
  shoulder: [[2.62, 0.7], [2.2, 0.82], [1.6, 0.88], [-2.74, 0.9]],
  edge: [[2.5, 1.02], [2.3, 1.1], [2.05, 1.165], [1.4, 1.19], [0.4, 1.2], [-2.74, 1.2]],
  crown: [[2.5, 0.03], [2.1, 0.022], [1.9, 0.004], [-2.74, 0]],
  tumble: [[2.62, 0.09], [2.0, 0.06], [1.3, 0.02], [-2.74, 0.02]],
  nose: { halfWidth: [0.34, 0.7, 2.7], edge: [0.12, 0.98, 2.6], crown: [0.12, 0.01, 2], sill: [0.18, 0.38, 2], shoulder: [0.2, 0.66, 2.4] },
  tail: { halfWidth: [0.09, 0.87, 3.2], edge: [0.03, 1.18, 3], crown: [0.03, 0, 2], sill: [0.08, 0.44, 2], shoulder: [0.08, 0.88, 3] },
  noseRake: { length: 0.42, y: [[0.32, 0.05], [0.45, 0], [0.7, 0], [0.85, 0.035], [1.0, 0.08]], plan: 0.08 },
  cabin: {
    cowl: 2.24,
    roofFront: 1.42,
    roofRear: 0.8, // B-pillar: the cab's glass ends here, the box behind (spec.cargo) carries the roof on to the tail
    deck: 0.74,
    roofY: [[1.42, 1.96], [0.8, 1.97]],
    rail: [0.83, 0.85],
    inset: 0,
    bulge: 0.006,
    roofEdge: 0.06,
    roofCrown: 0.03,
    roofRound: 4,
    pillars: [0.3, -0.7], // behind the door glass: no B / C pillar bars
    glassEnd: 0.76
  },
  cargo: {
    // High roof above the cab roof along z; its first knot is the windshield header (cabin.roofFront)
    rise: [[1.42, 0], [1.28, 0.08], [1.08, 0.17], [0.86, 0.235], [0.6, 0.27], [0.3, 0.28], [-2.62, 0.28], [-2.74, 0.255]],
    roofEdge: 0.13, // height of the high roof's rounded shoulder
    roofRound: 4,
    bumper: [0.38, 0.58, 0.07] // rear step bumper: bottom, top, protrusion
  },
  doors: [1.86, 0.74, 0.66, -0.5], // front door, sliding door
  handles: [0.88, 0.54],
  front: {
    lamp: { inner: [0.5, 0.74, 0.93], outer: [1.02, 0.8, 0.95], round: 0.03, drl: 'none', projectors: [0.4] },
    hood: 0.965,
    grille: { outline: [[0, 0.78], [0.42, 0.78], [0.44, 0.92], [0, 0.92]], round: 0.02, mesh: 'bars', frame: 0.014 },
    intake: { outline: [[0, 0.5], [0.42, 0.5], [0.46, 0.68], [0, 0.68]], round: 0.03 },
    fogs: [0.68, 0.56, 0.06, 0.035]
  },
  // Tall lamps on the rear corners (tail & stop, amber turn, white reverse) either side of the tailgate
  rear: {
    lamp: { inner: [0.79, 0.72, 1.18], outer: [0.95, 0.72, 1.18], round: 0.01, led: 'stack', turn: 'amber' },
    lid: [0.76, 0.6], // the tailgate's half-width & bottom edge
    handle: 1.02
  },
  plates: [0.59, 0.86],
  plateKind: 'goods',
  chrome: false,
  cladding: 0,
  mirrorScale: [1.1, 1.9, 1.1],
  sign: false,
  rails: false,
  rearWiper: false,
  // Painted on the box: its side windows (z ranges between sill & head), the tailgate (half-width, top) with its window
  // (half-width, bottom, top) and a kerb-side (-x) sliding door (front z, rear z, top)
  sideWindows: { z: [[0.6, -0.42], [-0.52, -1.5], [-1.6, -2.5]], y: [1.27, 1.86] },
  tailgate: [0.78, 2.06],
  tailWindow: [0.7, 1.3, 1.9],
  slidingDoor: [0.66, -0.5, 1.98],
  interior: { seats: [1.02, 0.1, -0.78, -1.62, -2.4], back: -2.68, glassEnd: -2.6 },
  privacyGlass: true
};
// Big off-roader (a Toyota Land Cruiser, Nissan Patrol or the like): upright & slab-sided, a tall square nose with a
// chrome grille, a level belt and a long flat roof over three rows
BODY_SPECS.offroader = {
  name: 'offroader',
  zFront: 2.42,
  zRear: -2.53,
  wheelRadius: 0.4,
  wheelZ: 1.425,
  wheelX: 0.845,
  archGap: 0.056,
  archPower: 2.6,
  archFlare: 0.042,
  tuck: 0.06,
  upperRound: 4.2,
  halfWidth: [[2.42, 0.94], [1.425, 0.952], [0, 0.955], [-1.425, 0.952], [-2.53, 0.94]],
  sill: [[2.42, 0.45], [1.2, 0.4], [-1.2, 0.4], [-2.53, 0.47]],
  shoulder: [[2.42, 0.99], [1.75, 1.04], [0, 1.06], [-1.45, 1.065], [-2.53, 1.055]],
  edge: [[2.28, 1.125], [1.75, 1.18], [1.15, 1.2], [0.9, 1.205], [0, 1.215], [-1.5, 1.225], [-2.53, 1.215]],
  crown: [[2.28, 0.045], [1.1, 0.04], [0.84, 0.004], [-2.53, 0.004]],
  tumble: [[2.42, 0.1], [0.9, 0.08], [-1.6, 0.08], [-2.53, 0.095]],
  nose: { halfWidth: [0.26, 0.79, 3.2], edge: [0.13, 1.06, 3], crown: [0.13, 0.015, 2], sill: [0.16, 0.5, 2], shoulder: [0.18, 0.9, 2.8] },
  tail: { halfWidth: [0.2, 0.83, 3.2], edge: [0.05, 1.18, 3], crown: [0.05, 0.004, 2], sill: [0.16, 0.52, 2], shoulder: [0.16, 0.98, 2.8] },
  noseRake: { length: 0.45, y: [[0.42, 0.07], [0.56, 0], [0.96, 0.004], [1.06, 0.03], [1.16, 0.08]], plan: 0.05 },
  tailRake: { length: 0.35, y: [[0.45, 0.07], [0.58, 0], [0.74, 0], [0.86, 0.014], [1.22, 0.018]], plan: 0.03 },
  cabin: {
    cowl: 0.98,
    roofFront: 0.26,
    roofRear: -2.02,
    deck: -2.42,
    roofY: [[0.26, 1.865], [-0.8, 1.89], [-2.02, 1.855]],
    rail: [0.72, 0.71],
    inset: 0.035,
    bulge: 0.012,
    roofEdge: 0.055,
    roofCrown: 0.03,
    roofRound: 4.6,
    pillars: [-0.26, -1.14],
    glassEnd: -2.18
  },
  doors: [0.92, -0.26, -1.08],
  handles: [-0.08, -0.94],
  front: {
    lamp: { inner: [0.5, 0.925, 1.075], outer: [1.05, 0.94, 1.075], round: 0.02, drl: 'under', projectors: [0.3, 0.55] },
    hood: 1.11,
    grille: { outline: [[0, 0.81], [0.42, 0.81], [0.46, 0.9], [0.45, 1.08], [0, 1.08]], round: 0.02, frame: 0.022, bars: [0.9, 0.99] },
    intake: { outline: [[0, 0.55], [0.5, 0.55], [0.54, 0.72], [0, 0.72]], round: 0.025 },
    fogs: [0.74, 0.62, 0.06, 0.04],
    skid: [[0, 0.44], [0.4, 0.44], [0.46, 0.53], [0, 0.53]]
  },
  rear: {
    lamp: { inner: [0.58, 0.97, 1.15], outer: [1.06, 0.97, 1.155], round: 0.02, led: 'outline' },
    lid: [0.72, 0.66],
    emblem: [1.08, 0.055, 0.038],
    badges: [[-0.46, 0.93, 0.08, 0.013, 0]],
    reflector: [0.8, 0.6, 0.05, 0.012],
    skid: [[0, 0.44], [0.4, 0.44], [0.46, 0.53], [0, 0.53]]
  },
  plates: [0.635, 0.86],
  chrome: true,
  cladding: 0.5,
  mirrorScale: [1.15, 1.35, 1.1],
  sign: false,
  rails: false,
  rearWiper: true,
  interior: { seats: [-0.4, -1.28, -2.0] },
  privacyGlass: true
};

for (const spec of Object.values(BODY_SPECS)) {
  // The headlamps' centre [|x|, y] on the face, u capped to the tip's half-width, for placing headlight spots
  const [[u0, b0, t0], [u1, b1, t1]] = [spec.front.lamp.inner, spec.front.lamp.outer];
  spec.headlight = [Math.min((u0 + u1) / 2, spec.nose.halfWidth[1] - 0.08), (b0 + t0 + b1 + t1) / 4];
}

const lerp = (a, b, t) => a + (b - a) * t;

// Monotone cubic (Fritsch-Carlson) interpolation through [x, y] control points: smooth, never overshoots
function smoothCurve(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  if (n === 1) return () => pts[0][1];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const h = [];
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(xs[i + 1] - xs[i]);
    d.push((ys[i + 1] - ys[i]) / h[i]);
  }
  const m = [d[0]];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m.push(0);
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m.push((w1 + w2) / (w1 / d[i - 1] + w2 / d[i]));
    }
  }
  m.push(d[n - 2]);
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const t = (x - xs[i]) / h[i];
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}

// 1 along the body, falling to 0 at the tip along a superelliptic quarter (vertical tangent at the tip)
function endFactor(z, zTip, length, exponent = 2) {
  const u = zTip > 0 ? (z - (zTip - length)) / length : (zTip + length - z) / length;
  if (u <= 0) return 1;
  if (u >= 1) return 0;
  return Math.pow(1 - Math.pow(u, exponent), 1 / exponent);
}

/**
 * Evaluates a body spec's curves into the cross-section parameters along the vehicle (memoized on the spec):
 *   body(z) -> { W: half-width, yB: sill, yS: shoulder (widest), yE / xE: top edge, yT: crown, xB: sill half-width }
 */
function bodyProfile(spec) {
  if (spec._body) return spec._body;
  const W0 = smoothCurve(spec.halfWidth);
  const B0 = smoothCurve(spec.sill);
  const S0 = smoothCurve(spec.shoulder);
  const E0 = smoothCurve(spec.edge);
  const C0 = smoothCurve(spec.crown);
  const T0 = smoothCurve(spec.tumble);
  const archR = spec.wheelRadius + spec.archGap;
  const axles = [spec.wheelZ, -spec.wheelZ];

  const rounded = (z, value, key) => {
    const nose = spec.nose[key];
    const tail = spec.tail[key];
    if (nose && z > 0) value = nose[1] + (value - nose[1]) * endFactor(z, spec.zFront, nose[0], nose[2]);
    if (tail && z < 0) value = tail[1] + (value - tail[1]) * endFactor(z, spec.zRear, tail[0], tail[2]);
    return value;
  };

  const body = (z) => {
    let flare = 0;
    for (const axle of axles) {
      const d = (z - axle) / (archR + 0.4);
      if (Math.abs(d) < 1) flare = Math.max(flare, (1 - d * d) ** 2);
    }
    const W = rounded(z, W0(z) + spec.archFlare * flare, 'halfWidth');
    const ySill = rounded(z, B0(z), 'sill');
    const archPow = spec.archPower || 2;
    let yB = ySill;
    for (const axle of axles) {
      const d = Math.abs(z - axle);
      if (d < archR) {
        yB = Math.max(yB, ySill + (spec.wheelRadius + archR - ySill) * Math.pow(1 - Math.pow(d / archR, archPow), 1 / archPow));
      }
    }
    const yE = rounded(z, E0(z), 'edge');
    const yT = yE + Math.max(0, rounded(z, C0(z), 'crown'));
    const yS = Math.min(Math.max(rounded(z, S0(z), 'shoulder'), yB + 0.035), yE - 0.035);
    const xE = Math.max(W - T0(z), W * 0.55);
    return { z, W, yB, ySill, yS, yE, yT, xE, xB: W - spec.tuck };
  };
  spec._body = body;
  return body;
}

/**
 * A car's body profile plus its glasshouse (memoized on the spec):
 *   cabin(z) -> { beltX, beltY: side glass base, railX, railY: top of the side glass, h: roof / glass crown height }
 */
function carLayout(spec) {
  if (spec._layout) return spec._layout;
  const body = bodyProfile(spec);
  const archR = spec.wheelRadius + spec.archGap;
  const cab = spec.cabin;
  const roofY = smoothCurve(cab.roofY);
  const H = cab.roofEdge + cab.roofCrown;
  const belt = (z) => {
    const s = body(z);
    return { x: s.xE - cab.inset, y: s.yE - 0.004 };
  };
  const bc = belt(cab.cowl);
  const bd = belt(cab.deck);
  const railF = { x: cab.rail[0], y: roofY(cab.roofFront) - H };
  const railR = { x: cab.rail[1], y: roofY(cab.roofRear) - H };
  const roofMid = (cab.roofFront + cab.roofRear) / 2;
  const railM = { x: (cab.rail[0] + cab.rail[1]) / 2, y: roofY(roofMid) - H };
  // At the cowl & deck the glass arch stays under the hood / trunk crown, so the glass grows out of the panel
  const hCowl = Math.max(0.006, body(cab.cowl).yT - bc.y - 0.008);
  const hDeck = Math.max(0.006, body(cab.deck).yT - bd.y - 0.008);

  const cabin = (z) => {
    const b = belt(z);
    let railX;
    let railY;
    let h;
    if (z >= cab.roofFront) {
      const t = (cab.cowl - z) / (cab.cowl - cab.roofFront);
      railX = lerp(bc.x, railF.x, t);
      railY = lerp(bc.y, railF.y, t);
      h = lerp(hCowl, H, Math.min(1, t * 1.6));
    } else if (z <= cab.roofRear) {
      const t = (z - cab.deck) / (cab.roofRear - cab.deck);
      railX = lerp(bd.x, railR.x, t);
      railY = lerp(bd.y, railR.y, t);
      h = lerp(hDeck, H, Math.min(1, t * 1.6));
    } else {
      const t = (cab.roofFront - z) / (cab.roofFront - cab.roofRear);
      railX = lerp(railF.x, railR.x, t);
      railY = roofY(z) - H;
      h = H;
    }
    return { z, beltX: Math.max(b.x, railX), beltY: Math.min(b.y, railY), railX, railY, h, bulge: cab.bulge };
  };

  // Height of the glasshouse's top surface (roof / windshield crown) at |x| for a cabin section
  const cabinTop = (c, x) => {
    const n = cab.roofRound;
    const ratio = Math.min(1, Math.abs(x) / Math.max(c.railX, 1e-4));
    const th = Math.acos(Math.pow(ratio, n / 2));
    return c.railY + c.h * Math.pow(Math.sin(th), 2 / n);
  };

  spec._layout = { spec, body, cabin, cabinTop, archR, belt: { cowl: bc, deck: bd }, rail: { front: railF, mid: railM, rear: railR, roofMid } };
  return spec._layout;
}

const BODY_LOWER_ROUND = 2.8;
const BODY_UPPER_ROUND = 3.2;

// Right half of a body cross-section: superelliptic lower corner (sill -> widest point), superelliptic upper corner
// (widest point -> top edge) and a parabolic crown. Specs may sharpen the corners (lowerRound / upperRound) and sample
// the upper corner more densely (upperSamples).
function bodyHalfProfile(s, detail, spec = {}) {
  const n1 = spec.lowerRound || BODY_LOWER_ROUND;
  const n2 = spec.upperRound || BODY_UPPER_ROUND;
  const right = [];
  const low = detail ? [0, 0.32, 0.64, 1] : [0, 1];
  const up = detail ? spec.upperSamples || [0.38, 0.72, 1] : [1];
  const top = detail ? [0.66, 0.33] : [0.5];
  for (const a of low) {
    const th = (a * Math.PI) / 2;
    const y = s.yS - (s.yS - s.yB) * Math.pow(Math.cos(th), 2 / n1);
    if (s.ySill !== undefined) {
      const u = Math.min(1, Math.max(0, (s.yS - y) / Math.max(s.yS - s.ySill, 1e-4)));
      right.push([s.xB + (s.W - s.xB) * Math.pow(Math.max(0, 1 - Math.pow(u, n1)), 1 / n1), y]);
    } else {
      right.push([s.xB + (s.W - s.xB) * Math.pow(Math.sin(th), 2 / n1), y]);
    }
  }
  for (const a of up) {
    const th = (a * Math.PI) / 2;
    right.push([s.xE + (s.W - s.xE) * Math.pow(Math.cos(th), 2 / n2), s.yS + (s.yE - s.yS) * Math.pow(Math.sin(th), 2 / n2)]);
  }
  for (const f of top) right.push([s.xE * f, s.yE + (s.yT - s.yE) * (1 - f * f)]);
  return right;
}

// Cars place their sections at the features (tips, nose & tail roundings, wheel arches, cowl & deck) and fill the gaps
// in between: finely over the hood & deck, coarsely along the doors, where the cabin hides the body's top. Other
// lofts (the bus) keep a regular step plus the feature stations.
function bodyStations(spec, detail) {
  const zs = [];
  const add = (z) => zs.push(Math.min(spec.zFront, Math.max(spec.zRear, z)));
  const cab = spec.cabin;
  const step = detail ? spec.stationStep || 0.28 : 0.75;
  if (!cab) {
    for (let z = spec.zRear; z < spec.zFront; z += step) add(z);
  }
  add(spec.zFront);
  add(spec.zRear);
  const noseLen = Math.max(...Object.values(spec.nose).map((v) => v[0]));
  const tailLen = Math.max(...Object.values(spec.tail).map((v) => v[0]));
  for (const u of detail ? [0, 0.3, 0.52, 0.7, 0.83, 0.92, 0.97, 0.993] : [0, 0.72]) {
    add(spec.zFront - noseLen * (1 - u));
    add(spec.zRear + tailLen * (1 - u));
  }
  const archR = spec.wheelRadius + spec.archGap;
  const k = detail ? 8 : 4;
  for (const axle of [spec.wheelZ, -spec.wheelZ]) {
    for (let i = 0; i <= k; i++) add(axle + archR * Math.cos((i / k) * Math.PI));
    if (!cab) {
      add(axle + archR + 0.006);
      add(axle - archR - 0.006);
    }
  }
  if (detail && cab) {
    add(cab.cowl);
    add(cab.deck);
  }
  zs.sort((a, b) => b - a);
  const eps = detail ? 0.004 : 0.04;
  const out = [];
  for (const z of zs) {
    if (!out.length || out[out.length - 1] - z > eps) out.push(z);
  }
  out[0] = spec.zFront;
  out[out.length - 1] = spec.zRear;
  if (!cab) return out;
  const filled = [out[0]];
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1];
    const b = out[i];
    const mid = (a + b) / 2;
    const gap = !detail ? (spec.proxyStep || 0.75) : mid < cab.cowl - 0.1 && mid > cab.deck + 0.1 ? 0.5 : (spec.stationStep || 0.27);
    const n = Math.ceil((a - b) / gap - 0.15);
    for (let j = 1; j < n; j++) filled.push(lerp(a, b, j / n));
    filled.push(b);
  }
  return filled;
}

// Optional raked nose & tail, spec.noseRake / tailRake = { length, y: [[height, setback], ...], plan }: every body
// vertex within `length` of the tip moves back by a setback that depends on its height (plus plan * x^2, which rounds
// the fascia in plan view), eased in quadratically, so the fascia slopes back from the bumper up to the hood and the
// tail tucks in under its lip instead of ending in vertical slabs. Returns (x, y, z) => z, or null (memoized).
function bodyRake(spec) {
  if (spec._rake !== undefined) return spec._rake;
  const ends = [[spec.noseRake, spec.zFront, 1], [spec.tailRake, spec.zRear, -1]]
    .filter(([rake]) => rake)
    .map(([rake, tip, dir]) => ({ tip, dir, length: rake.length, plan: rake.plan || 0, setback: smoothCurve(rake.y) }));
  spec._rake = ends.length
    ? (x, y, z) => {
      for (const e of ends) {
        const u = ((z - e.tip) * e.dir + e.length) / e.length;
        if (u > 0) return z - e.dir * (e.setback(y) + e.plan * x * x) * u * u;
      }
      return z;
    }
    : null;
  return spec._rake;
}

// z of a body's nose (front) or tail surface on the centreline at height y, for plates & badges mounted on the tips:
// the tip cap is flat between its rows (the tip section's points, see buildTipCap), so this follows those facets rather
// than the smooth rake curve, which bows out past them where it is concave
function carTipZ(spec, y, front = true) {
  const rake = bodyRake(spec);
  const z = front ? spec.zFront : spec.zRear;
  if (!rake) return z;
  const rows = bodyHalfProfile(bodyProfile(spec)(z), 1, spec).map((pt) => pt[1]);
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (b > a && y >= a && y <= b) return lerp(rake(0, a, z), rake(0, b, z), (y - a) / (b - a));
  }
  return rake(0, y, z);
}

// Closes a raked body tip with a grid that follows the rake (a flat loft cap can't bow out at the bumper): each
// right-half point of the tip section is joined to its mirror image by a row split into `columns`, the crown point
// closes the top. Row 0 (the sill) stays straight so it meets the flat underbody without a gap. front: faces +z.
function buildTipCap(right, top, z, rake, front, columns) {
  const pos = [];
  const index = [];
  const row = columns + 1;
  for (let i = 0; i < right.length; i++) {
    const [x, y] = right[i];
    for (let j = 0; j <= columns; j++) {
      const px = x * ((2 * j) / columns - 1);
      pos.push(px, y, rake(i === 0 ? x : px, y, z));
    }
  }
  const apex = pos.length / 3;
  pos.push(0, top, rake(0, top, z));
  const tri = (a, b, c) => (front ? index.push(a, b, c) : index.push(a, c, b));
  for (let i = 0; i < right.length - 1; i++) {
    for (let j = 0; j < columns; j++) {
      const a = i * row + j;
      tri(a, a + 1, a + row + 1);
      tri(a, a + row + 1, a + row);
    }
  }
  const last = (right.length - 1) * row;
  for (let j = 0; j < columns; j++) tri(last + j, last + j + 1, apex);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function buildBodyLoft(spec, detail = 1) {
  const body = bodyProfile(spec);
  const rake = bodyRake(spec);
  const stations = bodyStations(spec, detail);
  const sections = stations.map((z) => {
    const s = body(z);
    const section = mirrorSection(bodyHalfProfile(s, detail, spec), [0, s.yT], z);
    if (rake) for (const p of section) p.z = rake(p.x, p.y, z);
    return section;
  });
  if (!rake) return new LoftGeometry(sections, { capStart: true, capEnd: true });
  const loft = new LoftGeometry(sections, { closed: false });
  const under = new LoftGeometry(sections.map((sec) => [sec[sec.length - 1], sec[0]]), { closed: false });
  const cols = detail ? 4 : 1;
  const ring = sections[0].length;
  const row = cols + 1;
  const nRight = (ring - 1) / 2;
  const lNorm = loft.attributes.normal;
  const caps = [0, stations.length - 1].map((si) => {
    const s = body(stations[si]);
    const cap = buildTipCap(bodyHalfProfile(s, detail, spec), s.yT, stations[si], rake, si === 0, cols);
    const cNorm = cap.attributes.normal;
    const base = si * ring;
    const blend = (li, ci) => {
      const nx = lNorm.getX(li) + cNorm.getX(ci);
      const ny = lNorm.getY(li) + cNorm.getY(ci);
      const nz = lNorm.getZ(li) + cNorm.getZ(ci);
      const len = Math.hypot(nx, ny, nz) || 1;
      lNorm.setXYZ(li, nx / len, ny / len, nz / len);
      cNorm.setXYZ(ci, nx / len, ny / len, nz / len);
    };
    for (let i = 1; i < nRight; i++) {
      blend(base + i, i * row);
      blend(base + ring - 1 - i, i * row + cols);
    }
    blend(base + nRight, nRight * row);
    return part(cap, CAR_PARTS.BODY);
  });
  return mergeGeometries([part(loft, CAR_PARTS.BODY), ...caps, part(under, CAR_PARTS.TRIM)]);
}

function buildCarBody(spec, detail = 1) {
  const g = buildBodyLoft(spec, detail);
  return g.getAttribute('partId') ? g : part(g, CAR_PARTS.BODY);
}

function cabinSection(c, detail, roundness) {
  const right = [[c.beltX, c.beltY]];
  if (detail) {
    for (const s of [1 / 3, 2 / 3]) {
      right.push([lerp(c.beltX, c.railX, s) + c.bulge * 4 * s * (1 - s), lerp(c.beltY, c.railY, s)]);
    }
  }
  right.push([c.railX, c.railY]);
  for (const f of detail ? [0.2, 0.42, 0.68] : [0.5]) {
    const th = (f * Math.PI) / 2;
    right.push([c.railX * Math.pow(Math.cos(th), 2 / roundness), c.railY + c.h * Math.pow(Math.sin(th), 2 / roundness)]);
  }
  return mirrorSection(right, [0, c.railY + c.h], c.z);
}

function cabinStations(spec, detail) {
  const cab = spec.cabin;
  const zs = [];
  for (const t of detail ? [0, 0.1, 0.24, 0.42, 0.62, 0.82] : [0, 0.5]) zs.push(lerp(cab.cowl, cab.roofFront, t));
  for (const t of detail ? [0, 0.25, 0.5, 0.75] : [0, 0.5]) zs.push(lerp(cab.roofFront, cab.roofRear, t));
  for (const t of detail ? [1, 0.8, 0.6, 0.4, 0.22, 0.1, 0] : [1, 0.5, 0]) zs.push(lerp(cab.deck, cab.roofRear, t));
  return zs;
}

function buildCarCabin(spec, detail = 1) {
  if (spec.cargo) return buildCargoCabin(spec, detail);
  const L = carLayout(spec);
  const sections = cabinStations(spec, detail).map((z) => cabinSection(L.cabin(z), detail, spec.cabin.roofRound));
  return part(new LoftGeometry(sections, { closed: false }), CAR_PARTS.WINDOW);
}

// The van's upper body (spec.cargo), built instead of the glasshouse: one WINDOW loft from the cowl to the tail.
// spec.cabin describes the cab alone (its roof ends at the B-pillar), so up to the windshield header the sections are
// carLayout's and the material's windshield & door glass outlines land on them as on any car. Behind the header the
// roof rises into a high-roof cap (spec.cargo.rise above the cab roof) and runs flat over the cargo box, whose sides
// carry the door glass plane on up to the roof shoulder; the tail closes with a flat rear face on the body's rounded
// plan corners, over a black step bumper.
function buildCargoCabin(spec, detail = 1) {
  const L = carLayout(spec);
  const cab = spec.cabin;
  const cargo = spec.cargo;
  const rise = smoothCurve(cargo.rise);
  const fullRise = Math.max(...cargo.rise.map((p) => p[1]));
  const H = cab.roofEdge + cab.roofCrown;
  const rr = L.rail.rear;
  const bR = L.body(cab.roofRear);
  // Lean (dx / dy) of the door glass at the B-pillar, continued up the cargo sides
  const lean = (bR.xE - cab.inset - rr.x) / (rr.y - (bR.yE - 0.004));
  const n = cargo.roofRound;
  const section = (z) => {
    let c;
    if (z >= cab.roofRear) {
      c = L.cabin(z);
    } else {
      const s = L.body(z);
      const beltX = s.xE - cab.inset;
      const beltY = s.yE - 0.004;
      c = { beltX, beltY, railX: beltX - (rr.y - beltY) * lean, railY: rr.y, h: H, bulge: cab.bulge };
    }
    const up = z < cab.roofFront ? rise(z) : 0;
    // The roof's rounded shoulder grows from the cab roof's edge to the high roof's as the cap rises
    const hR = lerp(c.h, cargo.roofEdge, Math.min(1, up / fullRise));
    const top = c.railY + c.h + up;
    const sy = top - hR;
    const sx = c.railX - (sy - c.railY) * lean;
    const round = (f, x, y) => {
      const th = (f * Math.PI) / 2;
      return [x * Math.pow(Math.cos(th), 2 / n), y + hR * Math.pow(Math.sin(th), 2 / n)];
    };
    const right = [[c.beltX, c.beltY]];
    if (detail) {
      for (const t of [1 / 3, 2 / 3]) {
        right.push([lerp(c.beltX, c.railX, t) + c.bulge * 4 * t * (1 - t), lerp(c.beltY, c.railY, t)]);
      }
      right.push([c.railX, c.railY]);
      // Under the cab roof the shoulder vertex slides onto the roof's rounding instead of doubling the rail
      const k = Math.min(1, up / 0.05);
      const r0 = round(0.1, sx, sy);
      right.push([lerp(r0[0], sx, k), lerp(r0[1], sy, k)]);
    } else {
      right.push([sx, sy]);
    }
    for (const f of detail ? [0.2, 0.42, 0.68] : [0.5]) right.push(round(f, sx, sy));
    return mirrorSection(right, [0, top], z);
  };
  // Sections along the windshield, at the rise curve's knots (the first one is the windshield header) and on the
  // tail's plan rounding; the far proxy keeps the header, the end of the cap and the tail
  const zr = spec.zRear;
  const knots = cargo.rise.map((p) => p[0]).filter((z) => z > zr);
  const capEnd = cargo.rise.find((p) => p[1] === fullRise)[0];
  const zs = detail
    ? [...[0, 0.12, 0.3, 0.55, 0.8].map((t) => lerp(cab.cowl, cab.roofFront, t)), ...knots, zr + 0.045, zr + 0.015, zr]
    : [cab.cowl, cab.roofFront, lerp(cab.roofFront, capEnd, 0.4), capEnd, zr];
  const parts = [part(new LoftGeometry(zs.map(section), { closed: false, capEnd: true }), CAR_PARTS.WINDOW)];
  if (detail) {
    // Step bumper wrapping around the rear corners: a plan-view rounded rectangle extruded upwards
    const [bottom, top, depth] = cargo.bumper;
    const outline = roundedRectShape(L.body(zr + 0.1).W, depth, depth * 0.9);
    const bumper = new THREE.ExtrudeGeometry(outline, { depth: top - bottom, bevelEnabled: false, curveSegments: 2 })
      .rotateX(Math.PI / 2)
      .translate(0, top, zr);
    parts.push(part(bumper, CAR_PARTS.TRIM));
  }
  return mergeGeometries(parts);
}

/**
 * Half-width of a body's outer skin at height y of the cross-section at z (for decals & signs that hug the sides)
 */
function carBodyHalfWidthAt(spec, z, y) {
  const s = bodyProfile(spec)(z);
  const n1 = spec.lowerRound || BODY_LOWER_ROUND;
  const n2 = spec.upperRound || BODY_UPPER_ROUND;
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const th = ((i / 16) * Math.PI) / 2;
    pts.push([s.xB + (s.W - s.xB) * Math.pow(Math.sin(th), 2 / n1), s.yS - (s.yS - s.yB) * Math.pow(Math.cos(th), 2 / n1)]);
  }
  for (let i = 1; i <= 16; i++) {
    const th = ((i / 16) * Math.PI) / 2;
    pts.push([s.xE + (s.W - s.xE) * Math.pow(Math.cos(th), 2 / n2), s.yS + (s.yE - s.yS) * Math.pow(Math.sin(th), 2 / n2)]);
  }
  if (y <= pts[0][1]) return pts[0][0];
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][1]) {
      const t = (y - pts[i - 1][1]) / Math.max(pts[i][1] - pts[i - 1][1], 1e-6);
      return lerp(pts[i - 1][0], pts[i][0], t);
    }
  }
  return s.xE;
}

const WHEEL_SEGMENTS = 18;

/**
 * Builds a single wheel assembly centered at the origin (for steerable/spinning player wheels) or translated to
 * (x, r, z): a low-profile LatheGeometry tyre (flat tread, rounded shoulders, bulged sidewalls), a concave alloy face
 * (rim flange dishing in to a domed centre cap) and a dark disc closing the tyre from the inboard side.
 */
function buildWheelParts(spec, side, translateToAxle = false, z = 0) {
  const r = spec.wheelRadius;
  const rim = r * 0.68;
  const width = r * 0.68;
  const bead = rim + 0.006;
  const hubR = rim * 0.3;
  // Lathe profiles run from inboard (-) to outboard (+) along the axle; LatheGeometry revolves them about y
  const tyre = new THREE.LatheGeometry([
    new THREE.Vector2(bead, -width * 0.42),
    new THREE.Vector2(r * 0.86, -width * 0.5),
    new THREE.Vector2(r, -width * 0.33),
    new THREE.Vector2(r, width * 0.33),
    new THREE.Vector2(r * 0.86, width * 0.5),
    new THREE.Vector2(bead, width * 0.42)
  ], WHEEL_SEGMENTS);
  const face = new THREE.LatheGeometry([
    new THREE.Vector2(bead, width * 0.42),
    new THREE.Vector2(rim - 0.01, width * 0.4),
    new THREE.Vector2(hubR, width * 0.25)
  ], WHEEL_SEGMENTS);
  // Centre cap: a fan whose rim vertices coincide with the face's inner ring (CircleGeometry turned onto the lathe
  // axis, phase-shifted to the lathe's angles)
  const cap = new THREE.CircleGeometry(hubR, WHEEL_SEGMENTS, -Math.PI / 2);
  cap.attributes.position.setZ(0, 0.012);
  cap.computeVertexNormals();
  cap.rotateX(-Math.PI / 2).translate(0, width * 0.25, 0);
  // Closes the tyre's inboard bead hole: a 9-gon whose edges stay outside the bead circle
  const back = new THREE.CircleGeometry((bead + 0.003) / Math.cos(Math.PI / 9), 9)
    .rotateX(Math.PI / 2)
    .translate(0, -width * 0.4, 0);

  const x = translateToAxle ? side * spec.wheelX : 0;
  const y = translateToAxle ? r : 0;
  const zOff = translateToAxle ? z : 0;
  const list = [part(tyre, CAR_PARTS.TYRE), part(face, CAR_PARTS.ALLOY), part(cap, CAR_PARTS.ALLOY), part(back, CAR_PARTS.TRIM)];
  for (const g of list) g.rotateZ(-side * Math.PI * 0.5).translate(x, y, zOff);

  if (translateToAxle) list.push(buildWheelWell(spec, side, z));
  return list;
}

// Dark arch liner behind a wheel, reaching down to the sill so the arch never shows through to the other side
function buildWheelWell(spec, side, z) {
  const r = spec.wheelRadius;
  const archR = r + spec.archGap;
  const width = r * 0.68;
  const y0 = spec.sill[1][1];
  const rx = archR + 0.015;
  const ry = r + archR - y0 + 0.015;
  const x = side * (spec.wheelX - (width * 0.5 + 0.02));
  const archPow = spec.archPower || 2;
  const makeHalf = (rotY) => {
    const geo = new THREE.CircleGeometry(1, 10, 0, Math.PI);
    if (archPow !== 2) {
      const pos = geo.attributes.position;
      for (let i = 1; i < pos.count; i++) {
        const u = Math.min(1, Math.abs(pos.getX(i)));
        pos.setY(i, Math.pow(1 - Math.pow(u, archPow), 1 / archPow));
      }
    }
    return geo.scale(rx, ry, 1).rotateY(rotY).translate(x, y0, z);
  };
  return part(mergeGeometries([makeHalf(side * Math.PI * 0.5), makeHalf(-side * Math.PI * 0.5)]), CAR_PARTS.TRIM);
}

function buildSteerableWheelGeo(spec, side) {
  return mergeGeometries(buildWheelParts(spec, side, false));
}

function buildMirrors(spec) {
  const L = carLayout(spec);
  const z = spec.cabin.cowl - 0.17;
  const c = L.cabin(z);
  const [sx, sy, sz] = spec.mirrorScale || [1, 1, 1];
  const list = [];
  for (const side of [-1, 1]) {
    const housing = roundedBox(0.1, 0.06, 0.085, 0.035, 0.014)
      .scale(sx, sy, sz)
      .rotateY(side * 0.12)
      .translate(side * (c.beltX + 0.15), c.beltY + 0.085, z - 0.02);
    const arm = new THREE.BoxGeometry(0.12, 0.035, 0.06)
      .rotateZ(side * 0.35)
      .translate(side * (c.beltX + 0.04), c.beltY + 0.045, z);
    list.push(part(housing, CAR_PARTS.MIRROR), part(arm, CAR_PARTS.TRIM));
  }
  return list;
}

function buildRoofRails(spec) {
  const L = carLayout(spec);
  const cab = spec.cabin;
  const list = [];
  for (const side of [-1, 1]) {
    const sections = [0.04, 0.1, 0.9, 0.96].map((t, i) => {
      const z = lerp(cab.roofFront, cab.roofRear, t);
      const c = L.cabin(z);
      const x = side * c.railX * 0.8;
      const y = L.cabinTop(c, x) + (i === 0 || i === 3 ? 0.004 : 0.05);
      return [
        new THREE.Vector3(x - 0.02, y - 0.016, z),
        new THREE.Vector3(x + 0.02, y - 0.016, z),
        new THREE.Vector3(x + 0.02, y + 0.016, z),
        new THREE.Vector3(x - 0.02, y + 0.016, z)
      ].reverse();
    });
    list.push(part(new LoftGeometry(sections, { capStart: true, capEnd: true }), CAR_PARTS.TRIM));
  }
  return list;
}

// The taxi's roof sign: a small lit box across the front of the roof, lettered on all four sides (vehicle-graphics.js)
const ROOF_SIGN = { width: 0.42, depth: 0.2, height: 0.125, taper: 0.78 };
function taxiSignPlacement(spec) {
  const L = carLayout(spec);
  const cab = spec.cabin;
  const z = lerp(cab.roofFront, cab.roofRear, 0.3);
  const c = L.cabin(z);
  return { z, y: c.railY + c.h - 0.012 }; // (its ends reach over the roof's crown)
}

function buildTaxiSign(spec) {
  const { z, y } = taxiSignPlacement(spec);
  const { width, depth, height, taper } = ROOF_SIGN;
  const box = new THREE.BoxGeometry(width, height, depth);
  const pos = box.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 0) pos.setXYZ(i, pos.getX(i) * (taper + 1) / 2, pos.getY(i), pos.getZ(i) * taper);
  }
  box.computeVertexNormals();
  return part(box.translate(0, y + height / 2, z), CAR_PARTS.SIGN);
}

// Matte-black tonneau cover and bed-side rail caps over a pickup truck's bed (behind cabin.deck)
function buildBedCover(spec) {
  const body = bodyProfile(spec);
  const zs = [spec.cabin.deck - 0.01, spec.zRear + 0.42, spec.zRear + 0.08];
  const sections = zs.map((z) => {
    const s = body(z);
    const x = s.xE - 0.045;
    const y = s.yE + 0.014;
    return [
      [-x, y],
      [-x + 0.006, y + 0.032],
      [-x + 0.056, y + 0.032],
      [-x + 0.068, y + 0.02],
      [x - 0.068, y + 0.02],
      [x - 0.056, y + 0.032],
      [x - 0.006, y + 0.032],
      [x, y]
    ].map(([px, py]) => new THREE.Vector3(px, py, z));
  });
  return [part(new LoftGeometry(sections, { closed: false, capStart: false, capEnd: true }), CAR_PARTS.TRIM)];
}

// Bumpers are part of the body loft (the raked nose & tail): body-coloured fascias, like modern cars'
function buildCarGeometry(spec, includeWheels = true) {
  const parts = [buildCarBody(spec, 1), buildCarCabin(spec, 1), ...buildMirrors(spec)];
  for (const side of [-1, 1]) {
    for (const z of [-spec.wheelZ, spec.wheelZ]) {
      if (includeWheels) parts.push(...buildWheelParts(spec, side, true, z));
      else parts.push(buildWheelWell(spec, side, z));
    }
  }
  if (spec.rails) parts.push(...buildRoofRails(spec));
  if (spec.bedCover) parts.push(...buildBedCover(spec));
  if (spec.sign) parts.push(buildTaxiSign(spec));
  return mergeGeometries(parts);
}

// A ~250-triangle stand-in for distant cars (a few pixels tall): the same body & glasshouse lofted from a handful of
// coarse sections, dark wheel blocks and the taxi's roof sign. Same attributes (partId, uv, normal) as the full
// model, so it renders with the same material and per-instance paint.
function buildCarProxyGeometry(spec) {
  const parts = [buildCarBody(spec, 0), buildCarCabin(spec, 0)];
  const r = spec.wheelRadius;
  for (const side of [-1, 1]) {
    for (const z of [-spec.wheelZ, spec.wheelZ]) {
      const wheel = new THREE.CylinderGeometry(r * 0.96, r * 0.96, r * 0.62, 6)
        .rotateZ(Math.PI * 0.5)
        .translate(side * spec.wheelX, r, z);
      parts.push(part(wheel, CAR_PARTS.TYRE));
    }
  }
  if (spec.sign) parts.push(buildTaxiSign(spec));
  return mergeGeometries(parts);
}

// Police roof light bar (red on the -x half, blue on the +x half) for a body spec's roof, lit by createLightbarMaterial
function buildLightbarGeometry(spec = BODY_SPECS.sedan) {
  const L = carLayout(spec);
  const cab = spec.cabin;
  const z = lerp(cab.roofFront, cab.roofRear, 0.32);
  const c = L.cabin(z);
  const y = c.railY + c.h;
  const bar = roundedBox(0.13, 0.045, 1.12, 0.04, 0.02).rotateY(Math.PI / 2).translate(0, y + 0.075, z);
  const parts = [part(bar, CAR_PARTS.SIGN)];
  for (const side of [-1, 1]) {
    parts.push(part(new THREE.BoxGeometry(0.06, 0.05, 0.16).translate(side * 0.42, y + 0.02, z), CAR_PARTS.TRIM));
  }
  return mergeGeometries(parts);
}

let _lightbarMat = null;

// Light bar: clear lenses, red LEDs behind them on one half (-x), blue on the other (+x) & white in the middle, flashing
// in alternation per car
function createLightbarMaterial() {
  if (_lightbarMat) return _lightbarMat;
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.12, metalness: 0.25 });
  const lightbar = () => {
    const p = attribute('position', 'vec3');
    const partId = attribute('partId', 'float');
    const isLens = step(abs(partId.sub(CAR_PARTS.SIGN)), 0.25);
    const phase = fract(float(instanceIndex).mul(0.61803)).toVar();
    const t = fract(time.mul(1.75).add(phase)).toVar();
    const strobe = step(0.45, fract(t.mul(6.0)));
    const redOn = step(t, 0.5).mul(strobe);
    const blueOn = step(0.5, t).mul(strobe);
    const whiteOn = step(0.75, fract(t.mul(3.0))).mul(strobe);
    const isRed = smoothstep(-0.045, -0.065, p.x);
    const isBlue = smoothstep(0.045, 0.065, p.x);
    const isWhite = float(1.0).sub(max(isRed, isBlue));
    const pod = smoothstep(-0.05, 0.35, sin(p.x.mul(52.0))).mul(0.35).add(0.65);
    return { isLens, redOn, blueOn, whiteOn, isRed, isBlue, isWhite, pod };
  };
  mat.colorNode = Fn(() => {
    const s = lightbar();
    const lens = mix(mix(color(0xe4e2d6), color(0xd9bcb6), s.isRed), color(0xb9c4d9), s.isBlue).mul(s.pod);
    return mix(color(0x14171a), lens, s.isLens);
  })();
  mat.emissiveNode = Fn(() => {
    const s = lightbar();
    const rEmit = color(0xff1820).mul(s.isRed.mul(s.redOn).mul(6.2));
    const bEmit = color(0x286eff).mul(s.isBlue.mul(s.blueOn).mul(7.2));
    const wEmit = color(0xf4f8ff).mul(s.isWhite.mul(s.whiteOn).mul(3.8));
    return rEmit.add(bEmit).add(wEmit).mul(s.pod).mul(s.isLens);
  })();
  _lightbarMat = mat;
  return mat;
}

// IQ polynomial smooth maximum: rounds the corners of max()-combined half-plane distances
// Triangle wave 0..1..0 with period 1 (a cheap stand-in for sin in fragment patterns)
const wave = (x) => abs(fract(x).sub(0.5)).mul(2.0);

const smax = (a, b, k) => {
  const h = max(float(k).sub(abs(a.sub(b))), 0.0).div(k);
  return max(a, b).add(h.mul(h).mul(k * 0.25));
};

// Signed distance (approximate outside, exact inside) to a convex polygon given as outward half-planes [nx, ny, c],
// and the screen footprint across its nearest edge: the per-axis footprints (fu, fv) of the polygon's coordinates
// weighted by the normal of the half-plane that dominates the distance
const polygonEdge = (px, py, planes, k, fu, fv) => {
  let d = null;
  let w = null;
  let nearest = null;
  for (const [nx, ny, c] of planes) {
    const e = px.mul(nx).add(py.mul(ny)).sub(c);
    const we = fu.mul(Math.abs(nx)).add(fv.mul(Math.abs(ny)));
    if (d === null) {
      d = nearest = e;
      w = we;
    } else {
      d = smax(d, e, k);
      w = mix(w, we, step(nearest, e));
      nearest = max(nearest, e);
    }
  }
  return { d, w };
};

// Outward half-planes of a counter-clockwise polygon, each edge moved in by its margin
function polygonPlanes(points, margins) {
  const planes = [];
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    const len = Math.hypot(bx - ax, by - ay);
    const nx = (by - ay) / len;
    const ny = -(bx - ax) / len;
    planes.push([nx, ny, ax * nx + ay * ny - margins[i]]);
  }
  return planes;
}

/**
 * Screen derivatives of the view-space and object-space positions, for objectViewRay(). Take them in uniform control
 * flow (before any per-part branch) and keep the result in variables.
 */
function viewRayDerivatives(p) {
  return { dVx: dFdx(positionView).toVar(), dVy: dFdy(positionView).toVar(), dOx: dFdx(p).toVar(), dOy: dFdy(p).toVar() };
}

/**
 * The view ray (camera to fragment) in object space, for an instanced mesh whose instance matrix the material can't
 * read: the pixel footprint vectors span the surface in both spaces (the instance's rotation maps one pair onto the
 * other), their cross products the normal. Expand the view-space ray on the reciprocal basis of the view-space trio and
 * rebuild it from the object-space one. View space, not world: the city is kilometres across, too coarse in fp32 for
 * pixel-sized differences.
 */
function objectViewRay({ dVx, dVy, dOx, dOy }) {
  const cV = cross(dVx, dVy);
  const cO = cross(dOx, dOy);
  const ray = positionView;
  const k = float(1.0).div(max(dot(cV, cV), 1e-30));
  return normalize(dOx.mul(dot(ray, cross(dVy, cV))).add(dOy.mul(dot(ray, cross(cV, dVx)))).add(cO.mul(dot(ray, cV))).mul(k));
}

// Daylight seen through a vehicle's far windows along `d` (object space, +y up): the street below the horizon, the
// hazy sky above it
function throughGlass(d) {
  return mix(vec3(0.12, 0.125, 0.13), cityUniforms.uSkyHorizonColor.mul(0.5), smoothstep(-0.06, 0.25, d.y));
}

const SEAT_COLORS = [0x19191b, 0x38383a, 0x7c6f5c, 0x5a3622];
const OCCUPANT_SKIN = [0xc68863, 0x8a5535, 0xb98a68, 0x5a3424, 0xa96f4c];
const OCCUPANT_CLOTHES = [0xd9d8d2, 0x1a1c22, 0xd9d8d2, 0x4a5060, 0x15161a, 0x8a8478]; // thobes, abayas & shirts

/**
 * The cabin seen through a car's glass, ray traced in object space from the glass fragment `o` along the view ray `d`:
 * a box from the floor to the headliner, the door trim and dashboard below the belt, daylight through the far windows,
 * seat backs with headrests per row (spec.interior.seats), a steering wheel, the driver and sometimes a passenger.
 * `hash` (0..1) picks the trim colour and the passengers. Returns the albedo the glass shows (before its tint).
 */
function cabinInterior(spec, o, d, hash) {
  const L = carLayout(spec);
  const cab = spec.cabin;
  const seats = spec.interior.seats;
  const beltY = (L.belt.cowl.y + (spec.cargo ? L.belt.cowl.y : L.belt.deck.y)) / 2;
  const mid = L.cabin((cab.roofFront + cab.roofRear) / 2);
  const xi = Math.min(L.belt.cowl.x, L.belt.deck.x) - 0.07;
  const floorY = spec.sill[1][1] + 0.12;
  const roofY = mid.railY + mid.h - 0.07;
  const zFront = cab.cowl;
  const zBack = spec.interior.back ?? cab.deck;
  const glassEnd = spec.interior.glassEnd ?? cab.glassEnd ?? cab.deck;
  const deckY = L.belt.deck.y + 0.02;
  const dashTop = beltY + 0.05;
  const dashRear = seats[0] + 0.8;
  const far = float(1e4);
  const sgn = step(0.0, d).mul(2.0).sub(1.0);
  const inv = vec3(1.0).div(d.add(sgn.mul(1e-5)));
  const ahead = (t) => select(t.greaterThan(0.0), t, far);

  // Where the ray leaves the cabin box, and what is there: the far side's window or door trim, headliner or floor,
  // windshield or dashboard, backlight or parcel shelf
  const tSide = ahead(sgn.x.mul(xi).sub(o.x).mul(inv.x));
  const tUp = ahead(select(d.y.greaterThan(0.0), float(roofY).sub(o.y), float(floorY).sub(o.y)).mul(inv.y));
  const tEnd = ahead(select(d.z.greaterThan(0.0), float(zFront).sub(o.z), float(zBack).sub(o.z)).mul(inv.z));
  const tBest = min(tSide, min(tUp, tEnd)).toVar();
  const h = o.add(d.mul(tBest));
  const outside = throughGlass(d);
  let pillars = float(0.0);
  for (const zp of cab.pillars) pillars = max(pillars, step(abs(h.z.sub(zp)), 0.05));
  const sideGlass = step(beltY + 0.02, h.y)
    .mul(step(h.y, roofY - 0.04))
    .mul(step(glassEnd + 0.03, h.z))
    .mul(step(h.z, zFront - 0.12))
    .mul(float(1.0).sub(pillars));
  const frontGlass = step(dashTop, h.y);
  const backGlass = step(deckY, h.y);
  const endGlass = select(d.z.greaterThan(0.0), frontGlass, backGlass);
  const isSide = step(tSide, min(tUp, tEnd));
  const isUp = step(tUp, min(tSide, tEnd)).mul(float(1.0).sub(isSide));
  const seeThrough = mix(mix(endGlass, float(0.0), isUp), sideGlass, isSide);
  const trim = spec.sign ? color(SEAT_COLORS[0]) : pickColor(SEAT_COLORS, hash);
  const seatX = xi * 0.5; // the front seats' (and the driver's) distance from the centreline
  const benchX = xi * 0.58;
  const light = step(0.5, hash).mul(step(hash, 0.75)); // the beige cabins have a light headliner
  const headliner = mix(vec3(0.05), vec3(0.3, 0.29, 0.27), light.mul(0.6).add(0.4));
  const shell = mix(mix(trim.mul(0.5).add(0.012), headliner, step(0.0, d.y).mul(isUp)), vec3(0.015), float(1.0).sub(step(0.0, d.y)).mul(isUp));
  // The roof shades the cabin: everything inside is lit far less than the glass (0.42), daylight through it less so
  const col = vec3(mix(shell.mul(0.42), outside.mul(0.85), seeThrough)).toVar();

  const hit = (t, c) => {
    const nearer = step(t, tBest);
    tBest.assign(mix(tBest, t, nearer));
    col.assign(mix(col, c.mul(0.42), nearer));
  };
  // Dashboard top under the windshield (its face below is hidden behind it from outside)
  {
    const tTop = ahead(float(dashTop).sub(o.y).mul(inv.y));
    hit(select(o.z.add(d.z.mul(tTop)).greaterThan(dashRear).and(d.y.lessThan(0.0)), tTop, far), vec3(0.018));
  }
  // Seat backs & headrests, front row first (two seats either side of the console) then benches
  seats.forEach((zs, row) => {
    const t = ahead(float(zs).sub(o.z).mul(inv.z));
    const q = o.add(d.mul(t));
    const ax = abs(q.x);
    const front = row === 0;
    const back = step(ax, xi - 0.03)
      .mul(front ? step(0.1, ax) : float(1.0))
      .mul(step(floorY + 0.12, q.y))
      .mul(step(q.y, beltY + (front ? 0.12 : 0.08)));
    const restX = front ? seatX : benchX;
    const restY = beltY + (front ? 0.16 : 0.12);
    const rest = step(abs(ax.sub(restX)), front ? 0.115 : 0.1).mul(step(restY, q.y)).mul(step(q.y, restY + 0.17));
    hit(select(max(back, rest).greaterThan(0.5), t, far), trim.mul(mix(1.0, 0.8, rest)));
  });
  // Steering wheel (on the left: driver's side): a rim and spokes on a plane tilted towards the driver
  {
    const c = vec3(seatX, beltY + 0.0, seats[0] + 0.62);
    const nW = vec3(0.0, 0.45, -0.893);
    const den = dot(d, nW);
    const t = ahead(dot(c.sub(o), nW).div(select(abs(den).greaterThan(1e-4), den, float(1e-4))));
    const r = length(o.add(d.mul(t)).sub(c));
    const wheel = step(abs(r.sub(0.17)), 0.018).add(step(r, 0.06)).add(step(abs(o.add(d.mul(t)).y.sub(c.y)), 0.018).mul(step(r, 0.17)));
    hit(select(wheel.greaterThan(0.5), t, far), vec3(0.012));
  }
  // Occupants: head (hair on top) & shoulders as ellipsoids. The driver always, a front passenger in some cars and
  // someone in the back of others (taxis carry their fares there)
  const ellipsoid = (center, radii) => {
    const oc = o.sub(center).div(radii);
    const dd = d.div(radii);
    const a = dot(dd, dd);
    const b = dot(oc, dd);
    const disc = b.mul(b).sub(a.mul(dot(oc, oc).sub(1.0)));
    return select(disc.greaterThan(0.0), ahead(b.negate().sub(sqrt(max(disc, 0.0))).div(a)), far);
  };
  const people = [[seatX, seats[0], float(1.0)], [-seatX, seats[0], step(spec.sign ? 0.96 : 0.7, fract(hash.mul(7.31)))]];
  if (seats.length > 1) people.push([-benchX, seats[1], step(spec.sign ? 0.35 : 0.78, fract(hash.mul(3.17)))]);
  people.forEach(([x, zs, present], i) => {
    const seated = () => {
      const pick = fract(hash.mul(11.7 + i * 5.3));
      const headC = vec3(x, beltY + 0.31, zs + 0.2);
      const tHead = ellipsoid(headC, vec3(0.08, 0.11, 0.095));
      // dark hair, or a headscarf, white on some
      const hairTop = step(headC.y.add(0.035), o.y.add(d.y.mul(tHead)));
      hit(tHead, mix(pickColor(OCCUPANT_SKIN, pick).mul(0.7), mix(vec3(0.012), vec3(0.6), step(pick, 0.3)), hairTop));
      hit(ellipsoid(vec3(x, beltY - 0.02, zs + 0.09), vec3(0.2, 0.28, 0.12)), pickColor(OCCUPANT_CLOTHES, fract(pick.mul(3.7))));
    };
    // (the same for every fragment of a car: an empty seat costs nothing)
    if (i === 0) seated();
    else If(present.greaterThan(0.5), seated);
  });
  return col;
}

// Branchless palette lookup (hex colours) by a 0..1 value
function pickColor(hexArray, t) {
  let acc = color(hexArray[0]);
  for (let i = 1; i < hexArray.length; i++) acc = mix(acc, color(hexArray[i]), step(float(i), t.mul(hexArray.length)));
  return acc;
}

// Packs per-instance style fields into carState.w (livery 0..7, metallic 0..1, trim 0..3, wheelStyle 0..3, and a
// per-car seed 0..255 that dresses the cabin & its occupants and picks the number plate). Liveries: 1 police, 2 a panel
// van's closed sides, 4 a black roof.
function carStyleCode({ livery = 0, metallic = 0, trim = 0, wheel = 0, seed = 0 } = {}) {
  return (livery & 7) + ((metallic & 1) << 3) + ((trim & 3) << 4) + ((wheel & 3) << 6) + ((seed & 255) << 8);
}

// The same style code with a per-car seed (0..255) in its top bits
function withCarSeed(style, seed) {
  return (style & 255) + ((seed & 255) << 8);
}

const _carMaterialCache = new Map();
const _carWheelMaterialCache = new Map();

// Shared procedural alloy rim, spoke, brake-rotor & tyre rubber evaluation used by both `createLoftedCarMaterial`
// (for highway cars & >90 m proxies) and `createCarWheelMaterial` (for <90 m 3D spinning wheels), keeping near/far
// wheel appearance identical across the LOD boundary.
function evalAlloyColor(wheelVec, rNorm, fwRing, fwSpoke, isPolice, isBlackout, wheelCode) {
  const one = float(1.0);
  const fadeMed = (w) => smoothstep(0.042, 0.012, w);
  const wAngle = atan(wheelVec.y, wheelVec.x);
  const inSpokeZone = smoothstep(0.14, 0.18, rNorm).mul(smoothstep(0.63, 0.59, rNorm));
  const wSel1 = step(abs(wheelCode.sub(1.0)), 0.25);
  const wSel2 = step(abs(wheelCode.sub(2.0)), 0.25);
  const spokeVal = float(0.0).toVar();
  If(isPolice.greaterThan(0.5), () => {
    const steelHoles = smoothstep(0.048, 0.028, abs(rNorm.sub(0.44))).mul(smoothstep(0.2, 0.5, cos(wAngle.mul(10.0))));
    spokeVal.assign(one.sub(steelHoles));
  }).ElseIf(wSel2.greaterThan(0.5), () => {
    const fork = mix(float(0.62), float(0.22), smoothstep(0.34, 0.56, rNorm));
    spokeVal.assign(smoothstep(0.26, 0.1, abs(cos(wAngle.mul(7.0)).sub(fork))));
  }).ElseIf(wSel1.greaterThan(0.5), () => {
    spokeVal.assign(smoothstep(0.32, 0.62, cos(wAngle.mul(10.0).add(rNorm.mul(2.2)))));
  }).Else(() => {
    const c5 = abs(cos(wAngle.mul(5.0)));
    spokeVal.assign(smoothstep(0.54, 0.68, c5).mul(one.sub(smoothstep(0.86, 0.94, c5).mul(smoothstep(0.24, 0.34, rNorm)))));
  });
  const spokes = mix(float(0.55), spokeVal, fadeMed(fwSpoke)).mul(inSpokeZone);
  const rimRing = smoothstep(0.59, 0.62, rNorm).mul(smoothstep(0.695, 0.675, rNorm));
  const centerHub = smoothstep(0.2, 0.16, rNorm);
  const lugHoles = smoothstep(0.145, 0.115, rNorm)
    .mul(smoothstep(0.08, 0.105, rNorm))
    .mul(smoothstep(0.4, 0.7, cos(wAngle.mul(5.0))))
    .mul(fadeMed(max(fwRing, fwSpoke)));
  const centerCap = smoothstep(0.075, 0.055, rNorm).mul(one.sub(isPolice));
  const alloyMetal = clamp(max(spokes, max(rimRing, centerHub)).sub(max(lugHoles.mul(0.85), centerCap.mul(0.75))), 0.0, 1.0);
  const brakeDisc = smoothstep(0.2, 0.24, rNorm).mul(smoothstep(0.5, 0.46, rNorm)).mul(one.sub(alloyMetal));
  const brakeCaliper = brakeDisc.mul(smoothstep(0.15, 0.25, wheelVec.x)).mul(smoothstep(0.05, 0.15, wheelVec.y));
  const wheelFinish = mix(
    mix(color(0xd8e0e8), color(0x4a5058), max(isBlackout, step(abs(wheelCode.sub(3.0)), 0.25))),
    color(0x181b1f),
    isPolice.mul(one.sub(centerHub))
  );
  const rotorCol = mix(mix(color(0x0c0f13), color(0x3e444b), brakeDisc), color(0x8a1c20), brakeCaliper);
  return mix(rotorCol, wheelFinish, alloyMetal);
}

function evalTyreColor(rNorm, fwRing) {
  const sidewallRib = smoothstep(0.018, 0.004, abs(rNorm.sub(0.8))).mul(0.06).mul(smoothstep(0.018, 0.005, fwRing));
  const tyreShade = smoothstep(0.88, 0.96, rNorm).mul(-0.14).add(0.92).add(sidewallRib);
  return color(0x17191c).mul(tyreShade);
}

/**
 * Lightweight TSL material for 3D steerable/spinning car wheels (`buildSteerableWheelGeo`).
 * Instanced street-traffic wheels read per-instance `wheelStyle` (`carStyleCode` float); standalone player wheels
 * bake a fixed `style` code without compiling or evaluating body/window/lamp/plate graphs.
 */
function createCarWheelMaterial({ instanced = false, style = 0, wheelRadius = BODY_SPECS.sedan.wheelRadius } = {}) {
  const cacheKey = `${instanced ? 'instanced' : `fixed_${style}`}_${wheelRadius}`;
  if (_carWheelMaterialCache.has(cacheKey)) {
    return _carWheelMaterialCache.get(cacheKey);
  }

  let isPolice, isBlackout, wheelCode;
  if (instanced) {
    const wCode = attribute('wheelStyle', 'float');
    const vWheel = varying(
      vertexStage(
        vec3(
          step(abs(floor(fract(wCode.div(8.0)).mul(8.0).add(0.5)).sub(1.0)), 0.25),
          step(abs(floor(fract(floor(wCode.div(16.0).add(0.01)).mul(0.25)).mul(4.0).add(0.5)).sub(2.0)), 0.25),
          floor(fract(floor(wCode.div(64.0).add(0.01)).mul(0.25)).mul(4.0).add(0.5))
        )
      )
    );
    isPolice = vWheel.x;
    isBlackout = vWheel.y;
    wheelCode = vWheel.z;
  } else {
    const s = style | 0;
    isPolice = float((s & 7) === 1 ? 1.0 : 0.0);
    isBlackout = float(((s >> 4) & 3) === 2 ? 1.0 : 0.0);
    wheelCode = float((s >> 6) & 3);
  }

  const p = attribute('position', 'vec3');
  const partId = attribute('partId', 'float');
  const isAlloy = step(abs(partId.sub(CAR_PARTS.ALLOY)), 0.25);
  const isTyre = step(abs(partId.sub(CAR_PARTS.TYRE)), 0.25);
  const invR = float(1 / wheelRadius);

  const colorFn = Fn(() => {
    const outCol = vec3(color(0x181b1f)).toVar();
    const wheelVec = vec2(p.z, p.y);
    const wheelDist = length(wheelVec);
    const rNorm = wheelDist.mul(invR);
    const fwZY = max(vec2(fwidth(p.z), fwidth(p.y)), vec2(0.0005)).toVar();
    const wheelDir = wheelVec.div(max(wheelDist, 0.0001));
    const fwRing = abs(wheelDir.x).mul(fwZY.x).add(abs(wheelDir.y).mul(fwZY.y));
    const fwSpoke = abs(wheelDir.y).mul(fwZY.x).add(abs(wheelDir.x).mul(fwZY.y));

    If(isAlloy.greaterThan(0.5), () => {
      outCol.assign(evalAlloyColor(wheelVec, rNorm, fwRing, fwSpoke, isPolice, isBlackout, wheelCode));
    }).ElseIf(isTyre.greaterThan(0.5), () => {
      outCol.assign(evalTyreColor(rNorm, fwRing));
    });
    return outCol;
  });

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.envMapIntensity = 1.35;
  mat.colorNode = colorFn();
  mat.roughnessNode = mix(float(0.78), mix(float(0.22), float(0.52), isPolice), isAlloy);
  mat.metalnessNode = mix(float(0.04), mix(float(0.84), float(0.22), isPolice), isAlloy);

  _carWheelMaterialCache.set(cacheKey, mat);
  return mat;
}

/**
 * Creates the TSL material for lofted vehicles.
 * Instanced traffic reads the per-instance `paintColor` (vec3) and `carState` (vec4: brake, left (+x) & right (-x)
 * turn signal, style/livery code from `carStyleCode` where 1 = police) attributes; with a fixed `fixedColorHex` (the
 * player's taxi, or fixed wheels) the state is the `material.userData.carState` uniform instead, with its fourth
 * component controlling reverse lights.
 * The colour, roughness, metalness & emissive come out of one function of per-part branches (a CarSurface struct),
 * so the fragment shader evaluates each of its part's masks a single time.
 */
function createLoftedCarMaterial(spec, fixedColorHex = null) {
  const cacheKey = `${spec.name}_${fixedColorHex ?? 'instanced'}`;
  if (_carMaterialCache.has(cacheKey)) {
    return _carMaterialCache.get(cacheKey);
  }

  const L = carLayout(spec);
  const cab = spec.cabin;
  const fixed = fixedColorHex !== null;
  const stateUniform = fixed ? uniform(new THREE.Vector4(0, 0, 0, 0)) : null;
  const state = fixed ? stateUniform : attribute('carState', 'vec4');
  const paint = fixed ? color(fixedColorHex) : attribute('paintColor', 'vec3');

  // Decode per-instance style code (livery 0..7, metallic 0..1, trim 0..3, wheel 0..3) in the vertex stage
  const wCode = fixed ? float(0.0) : state.w;
  const vStyle = varying(
    vertexStage(
      vec4(
        floor(fract(wCode.div(8.0)).mul(8.0).add(0.5)),
        step(0.5, fract(floor(wCode.div(8.0).add(0.01)).mul(0.5))),
        floor(fract(floor(wCode.div(16.0).add(0.01)).mul(0.25)).mul(4.0).add(0.5)),
        floor(fract(floor(wCode.div(64.0).add(0.01)).mul(0.25)).mul(4.0).add(0.5))
      )
    )
  );
  const livery = vStyle.x;
  const isMetallic = vStyle.y;
  const trimCode = vStyle.z;
  const wheelCode = vStyle.w;
  const isLivery = (id) => step(abs(livery.sub(id)), 0.25);

  const axleZ = float(spec.wheelZ);
  const wheelR = float(spec.wheelRadius);
  const archR = L.archR;

  // Glass outlines from the glasshouse layout: side windows in side view (z, y), windshield & backlight from above
  // (|x|, z). Optional cab.glassEnd stops the side DLO ahead of the deck so the C / D pillar stays painted body colour.
  const bc = L.belt.cowl;
  const bd = L.belt.deck;
  const glassEndZ = cab.glassEnd ?? cab.deck;
  const bEndY = L.body(glassEndZ).yE - 0.004;
  const rearEdgeMargin = cab.glassEnd !== undefined ? 0.034 : 0.065;
  const rf = L.rail.front;
  const rm = L.rail.mid;
  const rr = L.rail.rear;
  const sidePoly = [[cab.cowl, bc.y], [cab.roofFront, rf.y], [L.rail.roofMid, rm.y], [cab.roofRear, rr.y], [glassEndZ, bEndY]];
  const sideGlassPlanes = polygonPlanes(sidePoly, [0.048, 0.028, 0.028, rearEdgeMargin, 0.02]);
  const frontPoly = [[-1, cab.cowl], [-1, cab.roofFront], [rf.x, cab.roofFront], [bc.x, cab.cowl]];
  const frontGlassPlanes = polygonPlanes(frontPoly, [0, 0.042, 0.058, 0.048]);
  const rearPoly = [[-1, cab.roofRear], [-1, cab.deck], [bd.x, cab.deck], [rr.x, cab.roofRear]];
  const rearGlassPlanes = polygonPlanes(rearPoly, [0, 0.045, 0.062, 0.048]);
  // spec.roofPaint covers a strip along the roofline (edges of the side outline down to the cowl & the deck)
  const roofline = [...sidePoly.slice(0, 4), [cab.deck, bd.y]];
  const rooflinePlanes = spec.roofPaint ? polygonPlanes(roofline, [0, 0, 0, 0, 0]).slice(0, 4) : null;
  const [plateF, plateR] = spec.plates;
  const frontZone = spec.zFront - 0.58;
  const rearZone = spec.zRear + 0.58;
  const sillY = spec.sill[1][1];
  const doorMid = (spec.doors[0] + spec.doors[1]) / 2;
  const one = float(1.0);

  const p = attribute('position', 'vec3');
  const n = attribute('normal', 'vec3');
  const partId = attribute('partId', 'float');
  const isPart = (id) => step(abs(partId.sub(id)), 0.25);
  const isBody = isPart(CAR_PARTS.BODY);
  const isWindow = isPart(CAR_PARTS.WINDOW);
  const isTyre = isPart(CAR_PARTS.TYRE);
  const isAlloy = isPart(CAR_PARTS.ALLOY);
  const isMirror = isPart(CAR_PARTS.MIRROR);
  const isSign = isPart(CAR_PARTS.SIGN);
  const ax = abs(p.x);
  const isSide = smoothstep(0.45, 0.7, abs(n.x));
  const belt = mix(float(bd.y), float(bc.y), clamp(p.z.sub(cab.deck).div(cab.cowl - cab.deck), 0.0, 1.0));
  const ndv = clamp(dot(normalView, positionViewDirection), 0.0, 1.0);
  const fresnel = pow(one.sub(ndv), 3.2);

  // Per-axis screen footprint of the object-space position, taken outside the branches (derivatives need uniform
  // control flow). Every edge and sub-pixel fade uses the footprint across itself: on a side seen at a grazing angle
  // z is foreshortened but y is not, so horizontal lines stay sharp while door seams soften (anisotropic filtering).
  const fwp = max(fwidth(p), vec3(0.0005)).toVar();
  const fwX = fwp.x;
  const fwY = fwp.y;
  const fwZ = fwp.z;
  const fwXY = vec2(fwX, fwY);
  const fwXZ = vec2(fwX, fwZ);
  const fwZY = vec2(fwZ, fwY);
  const fadeFine = (w) => smoothstep(0.018, 0.005, w);
  const fadeMed = (w) => smoothstep(0.042, 0.012, w);
  // Edges ramp over one footprint (crisp but anti-aliased); bands |d| < h are box-filtered exactly, so thin lines
  // narrow and lighten smoothly below a pixel instead of being faded out. Only periodic patterns need the fades.
  const cov = (d, w) => smoothstep(w.mul(0.5), w.mul(-0.5), d);
  const band = (d, h, w) => clamp(min(d.add(h), w.mul(0.5)).sub(max(d.sub(h), w.mul(-0.5))).div(w), 0.0, 1.0);
  // Rounded-rect distance and the footprint across its nearest edge (the box's dominant axis), from the per-axis
  // footprints of its two coordinates
  const rrectEdge = (pt, hs, rad, fw2) => {
    const q = abs(pt).sub(hs).add(rad);
    return { d: length(max(q, vec2(0.0))).add(min(max(q.x, q.y), 0.0)).sub(rad), w: mix(fw2.y, fw2.x, step(q.y, q.x)) };
  };
  const rrect = (pt, hs, rad, fw2) => {
    const e = rrectEdge(pt, hs, rad, fw2);
    return cov(e.d, e.w);
  };
  // Footprint across the edge of max(a, b) / min(a, b) of two 1D distances with footprints wa, wb
  const maxEdgeW = (a, b, wa, wb) => mix(wa, wb, step(a, b));
  const minEdgeW = (a, b, wa, wb) => mix(wa, wb, step(b, a));

  const isPolice = fixed ? float(0.0) : isLivery(1.0);
  const isPanelVan = spec.sideWindows ? isLivery(2.0) : null;
  const isTwoTone = fixed ? float(0.0) : max(isLivery(4.0), step(abs(trimCode.sub(3.0)), 0.25));
  const isBlackout = step(abs(trimCode.sub(2.0)), 0.25);
  const hasChrome = max(float(spec.chrome ? 1.0 : 0.0), step(abs(trimCode.sub(1.0)), 0.25)).mul(one.sub(isBlackout));

  // Wheel arches: distance from the nearest axle in side view (or from the hub of a centred, spinning wheel)
  const isCenteredWheel = step(abs(p.z), wheelR.add(0.05)).mul(max(isTyre, isAlloy));
  const wheelVec = mix(vec2(abs(p.z).sub(axleZ), p.y.sub(wheelR)), vec2(p.z, p.y), isCenteredWheel);
  const wheelDist = length(wheelVec);
  const rNorm = wheelDist.div(wheelR);
  // Footprints across the wheel's rings (radial) and spokes (tangential) in the (z, y) wheel plane
  const wheelDir = wheelVec.div(max(wheelDist, 0.0001));
  const fwRing = abs(wheelDir.x).mul(fwZ).add(abs(wheelDir.y).mul(fwY));
  const fwSpoke = abs(wheelDir.y).mul(fwZ).add(abs(wheelDir.x).mul(fwY));
  const proxyAlloy = isTyre.mul(cov(rNorm.sub(0.60).mul(wheelR), fwRing)).mul(smoothstep(0.68, 0.82, abs(n.x)));
  const isAlloyFace = max(isAlloy, proxyAlloy);
  const isTyreRubber = isTyre.sub(proxyAlloy);

  // The police livery's red, & its stripe along the hood, roof & trunk lid on either side of the middle
  const policeRed = color(0xd01f22);
  const roofStripe = () => band(ax.sub(0.37), 0.075, fwX).mul(smoothstep(0.55, 0.75, n.y)).mul(isPolice);

  const paintLuma = dot(paint, vec3(0.299, 0.587, 0.114));
  const whiteComp = mix(float(0.98), float(0.84), smoothstep(0.60, 0.92, paintLuma));
  const paintFlop = mix(one, ndv.mul(0.22).add(0.82), isMetallic);
  const basePaint = paint.mul(whiteComp).mul(paintFlop);
  const archLip = smoothstep(archR + 0.05, archR - 0.005, wheelDist).mul(smoothstep(0.6, 0.9, ax));
  const ao = smoothstep(0.22, 0.66, p.y).mul(0.2).add(0.8).mul(one.sub(archLip.mul(0.55)));

  // Road film thrown up by the tyres: over the lower body (higher towards the tail), around & behind the wheel arches
  // and up the rear, broken into streaks. How dirty a car is comes from its seed: most are fairly clean.
  const vDirt = varying(vertexStage(fract(floor(wCode.div(256.0).add(0.01)).mul(0.371).add(0.13))));
  const dirtAmount = vDirt.mul(vDirt).mul(0.8).add(0.12);
  const dirtMask = () => {
    const rearward = clamp(p.z.sub(spec.zFront).div(spec.zRear - spec.zFront), 0.0, 1.0);
    const lowLine = rearward.mul(0.2).add(sillY + 0.2);
    const low = smoothstep(lowLine, lowLine.sub(0.22), p.y);
    let spray = float(0.0);
    for (const axle of [spec.wheelZ, -spec.wheelZ]) {
      const behind = float(axle - archR).sub(p.z);
      spray = max(spray, smoothstep(0.75, 0.0, behind).mul(step(-0.02, behind)).mul(smoothstep(spec.wheelRadius * 2 + 0.1, sillY, p.y)));
    }
    const arch = smoothstep(archR + 0.1, archR, wheelDist);
    const tail = smoothstep(rearZone + 0.15, rearZone - 0.1, p.z).mul(smoothstep(-0.2, -0.6, n.z)).mul(smoothstep(plateR + 0.3, sillY, p.y));
    const streaks = wave(p.z.mul(2.3).add(p.y.mul(0.9))).mul(wave(p.z.mul(5.1).sub(p.y.mul(1.7)).add(0.37))).mul(0.45).add(0.55);
    return clamp(max(max(low, spray.mul(0.85)), max(arch.mul(0.8), tail)).mul(streaks), 0.0, 1.0);
  };

  // Glasshouse polygon evaluation (the window branch's colour, roughness, metalness & high brake light)
  const evalWindowGlass = () => {
    const side = polygonEdge(p.z, p.y, sideGlassPlanes, 0.065, fwZ, fwY);
    let dSideG = side.d;
    let wSideG = side.w;
    const pillarCut = (zp, halfWidth) => {
      const e = float(halfWidth).sub(abs(p.z.sub(zp)));
      wSideG = maxEdgeW(dSideG, e, wSideG, fwZ);
      dSideG = max(dSideG, e);
    };
    for (const zp of cab.pillars) pillarCut(zp, 0.038);
    if (cab.pillars.length === 1) pillarCut(cab.roofRear - 0.04, 0.014);
    const front = polygonEdge(ax, p.z, frontGlassPlanes, 0.085, fwX, fwZ);
    let sideGlass = cov(dSideG, wSideG);
    const frontGlass = cov(front.d, front.w);
    const rear = spec.cargo ? null : polygonEdge(ax, p.z, rearGlassPlanes, 0.085, fwX, fwZ);
    let rearGlass = rear ? cov(rear.d, rear.w) : float(0.0);
    // The seal follows the nearest outline, filtered across that outline
    let dSeal = side.d;
    let wSeal = side.w;
    for (const o of rear ? [front, rear] : [front]) {
      wSeal = minEdgeW(dSeal, o.d, wSeal, o.w);
      dSeal = min(dSeal, o.d);
    }
    let seal = cov(dSeal.sub(0.016), wSeal);
    // A van's windows along its box & in its tailgate
    if (spec.sideWindows) {
      const { z: ranges, y: [wy0, wy1] } = spec.sideWindows;
      const [tw, ty0, ty1] = spec.tailWindow;
      const flank = smoothstep(0.6, 0.8, abs(n.x)).mul(one.sub(isPanelVan));
      const tail = smoothstep(0.6, 0.8, n.z.negate());
      const panes = ranges.map(([z1, z0]) => [rrectEdge(vec2(p.z.sub((z0 + z1) / 2), p.y.sub((wy0 + wy1) / 2)), vec2((z1 - z0) / 2, (wy1 - wy0) / 2), 0.05, fwZY), flank]);
      panes.push([rrectEdge(vec2(p.x, p.y.sub((ty0 + ty1) / 2)), vec2(tw, (ty1 - ty0) / 2), 0.06, fwXY), tail]);
      panes.forEach(([e, facing], i) => {
        const pane = cov(e.d, e.w).mul(facing);
        if (i < ranges.length) sideGlass = max(sideGlass, pane);
        else rearGlass = pane;
        seal = max(seal, cov(e.d.sub(0.016), e.w).mul(facing));
      });
    }
    return { glass: max(max(sideGlass, frontGlass), rearGlass), rearGlass, seal };
  };

  // ---- Fascia lamps (masks shared by the fascia's colour and emissive) ----------------------------------------------
  // A lamp (spec.front.lamp / spec.rear.lamp) is a quad in the unwrapped coordinate u: |x| across the face plus how far
  // the surface lies behind the fascia's centreline (its tip line, straight over the lamp's heights, set back by the
  // rake's plan-view rounding), so a lamp carries on round the corner along the fender or quarter panel. Returns the
  // signed distance & footprint across its outline, where along it a point is (t: 0 inner .. 1 outer end) and across it
  // (v: 0 bottom .. 1 top edge), and the distances to its four edges.
  const lampFrame = (lamp, front) => {
    const [u0, b0, t0] = lamp.inner;
    const [u1, b1, t1] = lamp.outer;
    const yA = Math.min(b0, b1) - 0.02;
    const yB = Math.max(t0, t1) + 0.02;
    const zA = carTipZ(spec, yA, front);
    const zB = carTipZ(spec, yB, front);
    const plan = (front ? spec.noseRake : spec.tailRake)?.plan || 0;
    const tipZ = float(zA).add(p.y.sub(yA).mul((zB - zA) / (yB - yA)));
    const behind = (front ? tipZ.sub(p.z) : p.z.sub(tipZ)).sub(ax.mul(ax).mul(plan));
    const u = ax.add(max(behind, 0.0));
    const fu = fwX.add(fwZ);
    const t = clamp(u.sub(u0).div(u1 - u0), 0.0, 1.0);
    const bot = mix(float(b0), float(b1), t);
    const top = mix(float(t0), float(t1), t);
    const dIn = float(u0).sub(u);
    const dOut = u.sub(u1);
    const dBot = bot.sub(p.y);
    const dTop = p.y.sub(top);
    const du = max(dIn, dOut);
    const dv = max(dBot, dTop);
    return {
      u, t, fu, dIn, dOut, dBot, dTop,
      v: p.y.sub(bot).div(top.sub(bot)),
      d: smax(du, dv, lamp.round),
      w: mix(fwY, fu, step(dv, du)),
      facing: smoothstep(0.8, 0.6, abs(n.y)) // not on the hood or the underside
    };
  };
  const LED_INSET = 0.0085;
  // Headlamp: a housing round a clear lens with projector buckets, the running-light signature (an LED line inside the
  // top edge, turning down the outer end for 'l'; 'under' runs along the bottom edge instead, 'none' has none) and the
  // amber turn signal & side marker round the corner
  const headLampMasks = () => {
    const lamp = spec.front.lamp;
    const L = lampFrame(lamp, true);
    const housing = cov(L.d, L.w).mul(L.facing);
    const lens = cov(L.d.add(0.005), L.w).mul(housing);
    const ledW = 0.0055;
    let drl = lamp.drl === 'none' ? float(0.0)
      : lamp.drl === 'under' ? band(L.dBot.add(LED_INSET), ledW, fwY).mul(smoothstep(0.02, 0.06, L.t))
      : band(L.dTop.add(LED_INSET), ledW, fwY).mul(smoothstep(0.02, 0.06, L.t));
    if (lamp.drl === 'l') drl = max(drl, band(L.dOut.add(0.035), ledW, L.fu).mul(step(0.25, L.v)));
    let bucket = float(0.0);
    let projLens = float(0.0);
    const [u0, b0, t0] = lamp.inner;
    const [u1, b1, t1] = lamp.outer;
    const fr = L.fu.add(fwY).mul(0.5);
    for (const tk of lamp.projectors) {
      const bk = lerp(b0, b1, tk);
      const hk = lerp(t0, t1, tk) - bk;
      const dist = length(vec2(L.u.sub(lerp(u0, u1, tk)), p.y.sub(bk + hk * 0.42)));
      const rk = Math.min(hk * 0.36, 0.034);
      bucket = max(bucket, cov(dist.sub(rk), fr));
      projLens = max(projLens, cov(dist.sub(rk * 0.6), fr));
    }
    const turn = smoothstep(0.86, 0.9, L.t).mul(lens); // amber at the outer end, round the corner
    return { housing, lens, v: L.v, drl: drl.mul(lens).mul(float(1.0).sub(turn)), bucket: bucket.mul(lens), projLens: projLens.mul(lens), turn };
  };
  // Tail lamp: a red lens in a dark housing with its LED signature ('c': lines inside the top & bottom edges joined at
  // the outer end, 'outline': a loop inside the outline, 'stack': bars across the tail section), the white reverse lamp
  // (the inner end, or the bottom of a stack) and the turn signal (red, or amber in a stack with turn: 'amber')
  const tailLampMasks = () => {
    const lamp = spec.rear.lamp;
    const L = lampFrame(lamp, false);
    const housing = cov(L.d, L.w).mul(L.facing);
    const lens = cov(L.d.add(0.004), L.w).mul(housing);
    let led;
    let reverse;
    let turn;
    if (lamp.led === 'stack') {
      reverse = smoothstep(0.235, 0.215, L.v);
      turn = smoothstep(0.215, 0.235, L.v).mul(smoothstep(0.47, 0.45, L.v));
      const h = (lamp.inner[2] - lamp.inner[1]);
      led = float(0.0);
      for (const vk of [0.58, 0.7, 0.82]) led = max(led, band(L.v.sub(vk).mul(h), 0.006, fwY));
    } else {
      reverse = smoothstep(0.13, 0.11, L.t);
      turn = smoothstep(0.11, 0.13, L.t).mul(smoothstep(0.36, 0.34, L.t)).mul(step(L.v, 0.5));
      if (lamp.led === 'outline') {
        led = band(L.d.add(LED_INSET), 0.0045, L.w);
      } else {
        led = max(max(band(L.dTop.add(LED_INSET), 0.0042, fwY), band(L.dBot.add(LED_INSET), 0.0042, fwY)), band(L.dOut.add(LED_INSET), 0.0045, L.fu));
      }
    }
    const amber = lamp.turn === 'amber' ? turn : float(0.0);
    return {
      housing, lens, v: L.v, t: L.t, u: L.u, fu: L.fu, facing: L.facing,
      led: led.mul(lens).mul(float(1.0).sub(max(reverse, amber))),
      reverse: reverse.mul(lens),
      turn: turn.mul(lens),
      amber: amber.mul(lens)
    };
  };

  // ---- Lettering: plates, badges, liveries & the taxi's roof sign, each a region of one atlas (vehicle-graphics.js) ----
  // They lie apart from each other on the car, so one texture sample serves whichever a fragment is in; it is taken
  // outside the part branches, with each region's own gradients, since the uv jumps between them. Read left to right
  // from where they face: `across` runs to the right on the front & the rear seen from there, `along` on the two sides.
  const across = select(n.z.greaterThan(0.0), p.x, p.x.negate());
  const along = select(n.x.greaterThan(0.0), p.z.negate(), p.z);
  const vertical = p.y;
  const facesFront = step(0.0, n.z);
  const plateSeed = fixed ? null : fract(floor(wCode.div(256.0).add(0.01)).mul(0.618034));
  const [firstPlate, plateCount] = PLATES[fixed ? 'player' : spec.plateKind || 'private'];
  const slopes = new Map([across, along, vertical].map((axis) => [axis, [dFdx(axis), dFdy(axis)]]));
  const gradients = (axis, [, , rw, rh], w, h) => [0, 1].map((i) => vec2(slopes.get(axis)[i].mul(rw / w), slopes.get(vertical)[i].mul(rh / h)));
  const plateIndex = fixed ? float(firstPlate) : floor(varying(vertexStage(floor(plateSeed.mul(plateCount)).add(firstPlate))).add(0.5));
  let [graphicDx, graphicDy] = gradients(across, PLATE_RECT, ...PLATE.metres);
  let graphicAt = plateUV(
    plateIndex,
    across.div(PLATE.metres[0]).add(0.5),
    p.y.sub(mix(float(plateR), float(plateF), facesFront)).div(PLATE.metres[1]).add(0.5)
  );
  // Puts a region w x h metres large where du & dv, measured along `axis` and up, are 0 and `on` is set; returns its mask
  const graphic = (name, axis, du, dv, w, h, on, column) => {
    const mask = step(abs(du), w * 0.5).mul(step(abs(dv), h * 0.5)).mul(on);
    const here = mask.greaterThan(0.5);
    const [dx, dy] = gradients(axis, atlasRect(REGIONS[name]), w, h);
    graphicAt = select(here, graphicUV(name, du.div(w).add(0.5), dv.div(h).add(0.5), column), graphicAt);
    graphicDx = select(here, dx, graphicDx);
    graphicDy = select(here, dy, graphicDy);
    return mask;
  };
  const onFlank = step(0.5, abs(n.x)).mul(isBody);
  const onTail = step(p.z, rearZone).mul(step(n.z, -0.3)).mul(isBody);
  let badgeMask = float(0.0);
  for (const [bx, by, bw, bh, word] of spec.rear.badges || []) {
    badgeMask = max(badgeMask, graphic(`badge${word}`, across, across.add(bx), p.y.sub(by), bw * 2, bh * 2, onTail));
  }
  // Police: the word on the front door, in Arabic on the rear one under the car's number, over the chequered band
  const chequer = { y0: Math.max(sillY + 0.1, spec.cladding + 0.01), h: 0.14 };
  let policeInk = null;
  if (spec.police && !fixed) {
    const rearDoor = (spec.doors[1] + spec.doors[2]) / 2;
    const y = chequer.y0 + chequer.h + 0.1;
    // (along the side: the door's centre from the middle of the car, on the left and on the right)
    const at = (z) => along.sub(select(n.x.greaterThan(0.0), float(-z), float(z)));
    const on = onFlank.mul(isPolice);
    policeInk = max(
      graphic('police', along, at(doorMid), p.y.sub(y), 0.6, 0.194, on),
      max(graphic('policeArabic', along, at(rearDoor), p.y.sub(y), 0.56, 0.181, on), graphic('policeNumber', along, at(rearDoor), p.y.sub(y + 0.165), 0.34, 0.136, on))
    );
  }
  // Taxi: the word over the licence number on the flanks, the sign on the roof
  let markingInk = null;
  let signPanel = null;
  if (spec.sign) {
    const [mz, my, mw, mh] = spec.marking;
    const number = fixed ? float(TAXI_NUMBERS.length - 1) : floor(varying(vertexStage(floor(plateSeed.mul(TAXI_NUMBERS.length - 1)))).add(0.5));
    markingInk = graphic('taxi0', along, along.sub(select(n.x.greaterThan(0.0), float(-mz), float(mz))), p.y.sub(my), mw, mh, onFlank, number);
    const { z: sz, y: sy } = taxiSignPlacement(spec);
    const { width, depth, height, taper } = ROOF_SIGN;
    const v = p.y.sub(sy + height * 0.52);
    const lengthways = step(0.5, abs(n.z)).mul(isSign);
    const sideways = step(0.5, abs(n.x)).mul(isSign);
    signPanel = max(
      graphic('sign', across, across, v, width * taper, height * 0.8, lengthways),
      graphic('signEnd', along, select(n.x.greaterThan(0.0), float(sz).sub(p.z), p.z.sub(sz)), v, depth * 0.84, height * 0.8, sideways)
    );
  }

  const chmslMask = (rearGlass) => spec.tailgate
    ? rrect(vec2(p.x, p.y.sub(spec.tailgate[1] + 0.05)), vec2(0.16, 0.015), 0.005, fwXY)
        .mul(smoothstep(-0.15, -0.45, n.z))
        .mul(smoothstep(rearZone + 0.05, rearZone - 0.05, p.z))
    : rrect(vec2(p.x, p.z.sub(cab.roofRear - 0.075)), vec2(0.16, 0.011), 0.005, fwXZ)
        .mul(rearGlass)
        .mul(smoothstep(-0.05, -0.2, n.z));

  // ---- Fascias -------------------------------------------------------------------------------------------------
  // Chrome mirrors its surroundings: the dark street below the horizon and the bright sky above, so its colour follows
  // which way it faces (sharper than the paint's reflections, which the material's roughness blurs)
  const chrome = () => mix(color(0x2f343a), color(0xe9eef3), smoothstep(-0.35, 0.45, n.y.add(n.z.mul(0.0)))).mul(1.05);
  // Grille frames & bars, bumpers & garnishes: chrome on chrome-trimmed cars, gloss black on blacked-out ones, dark
  // grey plastic otherwise
  const trimFinish = () => mix(mix(color(0x2a2e33), chrome(), hasChrome), color(0x111316), isBlackout);
  // A symmetric outline from its right half ([|x|, y] points, counter-clockwise); the edge along the centreline is moved
  // far out so it never shapes the outline
  const outline = (points, round) => {
    const margins = points.map(([x0], i) => (x0 === 0 && points[(i + 1) % points.length][0] === 0 ? -10 : 0));
    return polygonEdge(ax, p.y, polygonPlanes(points, margins), round, fwX, fwY);
  };
  const honeycomb = () => {
    const wave = smoothstep(-0.1, 0.35, sin(p.x.add(p.y).mul(110.0)).mul(sin(p.x.sub(p.y).mul(110.0))));
    return mix(float(0.68), wave.mul(0.38).add(0.52), fadeFine(max(fwX, fwY)));
  };
  const slats = (freq) => mix(float(0.72), smoothstep(0.3, 0.6, fract(p.y.mul(freq))).mul(0.4).add(0.5), fadeFine(fwY));
  const plateOn = (bCol, plateCol, y, recessed, facing) => {
    const edge = rrectEdge(vec2(p.x, p.y.sub(y)), vec2(PLATE.metres[0] / 2, PLATE.metres[1] / 2), 0.008, fwXY);
    bCol.assign(mix(bCol, color(0x1e2227), cov(edge.d.sub(recessed ? 0.014 : 0.008), edge.w).mul(facing)));
    bCol.assign(mix(bCol, plateCol, cov(edge.d, edge.w).mul(facing)));
  };

  const fasciaFront = (bCol, plateCol) => {
    const F = spec.front;
    const face = smoothstep(0.12, 0.38, n.z).mul(smoothstep(0.85, 0.6, n.y));
    const trim = trimFinish();
    // Hood shut line across the face, above the lamps
    bCol.assign(bCol.mul(one.sub(band(p.y.sub(F.hood), 0.0035, fwY).mul(face).mul(0.5))));
    // Lower intake (between the fog pods) and the skid plate below it
    if (F.intake) {
      const e = outline(F.intake.outline, F.intake.round);
      bCol.assign(mix(bCol, color(0x0f1216).mul(slats(34.0)), cov(e.d, e.w).mul(face)));
    }
    if (F.skid) {
      const e = outline(F.skid, 0.02);
      bCol.assign(mix(bCol, color(0x8e959c).mul(smoothstep(F.skid[0][1], F.skid[2][1], p.y).mul(0.25).add(0.85)), cov(e.d, e.w).mul(face)));
    }
    // The grille: an outline filled with mesh or slats, a frame round it, bars across, a badge
    {
      const G = F.grille;
      const e = outline(G.outline, G.round);
      const inside = cov(e.d, e.w).mul(face);
      const fill = G.mesh === 'bars' ? slats(26.0) : honeycomb();
      bCol.assign(mix(bCol, color(0x0e1114).mul(fill), inside));
      if (G.frame) bCol.assign(mix(bCol, trim, max(cov(e.d.sub(G.frame), e.w).mul(face).sub(inside), 0.0)));
      if (G.bars) {
        let bars = float(0.0);
        for (const yb of G.bars) bars = max(bars, band(p.y.sub(yb), 0.016, fwY));
        bCol.assign(mix(bCol, trim, bars.mul(inside)));
      }
      const top = G.outline[G.outline.length - 1][1];
      const bottom = G.outline[0][1];
      const badgeY = G.bars && G.bars.length > 1 ? (G.bars[0] + G.bars[1]) / 2 : top - (top - bottom) * 0.28;
      const badge = rrect(vec2(p.x, p.y.sub(badgeY)), vec2(0.034, 0.016), 0.012, fwXY).mul(inside);
      bCol.assign(mix(bCol, color(0xd4dbe2), badge));
    }
    // Fog lamp pods, the black lip below
    if (F.fogs) {
      const [fx, fy, fw, fh] = F.fogs;
      const pod = rrect(vec2(ax.sub(fx), p.y.sub(fy)), vec2(fw, fh), Math.min(fw, fh) * 0.8, fwXY).mul(face);
      const fogR = Math.min(fw, fh) * 0.62;
      const fog = cov(length(vec2(ax.sub(fx + fw - fogR - 0.012), p.y.sub(fy))).sub(fogR), fwX.add(fwY).mul(0.5)).mul(pod);
      bCol.assign(mix(mix(bCol, color(0x111417), pod), color(0xc9d1d8), fog));
    }
    if (F.lip) bCol.assign(mix(bCol, color(0x121418), cov(p.y.sub(F.lip), fwY).mul(smoothstep(0.85, 0.6, n.y))));
    // Headlamps
    const H = headLampMasks();
    const { housing, lens, v, drl, bucket, projLens, turn } = H;
    // Behind the clear lens, silver reflectors catching the sky (darker towards the bottom), or a smoked housing on
    // blacked-out trims; each projector sits in a chrome bezel round a dark bucket
    const interior = mix(mix(color(0x5c6670), color(0xc9d1d9), v), mix(color(0x0e1115), color(0x2c333b), v.mul(v)), isBlackout);
    const bezel = mix(color(0x9aa4ae), color(0x14171b), smoothstep(0.55, 0.85, bucket));
    const lampCol = mix(mix(mix(interior, bezel, min(bucket.mul(1.6), 1.0)), color(0xeef4ff), projLens), color(0xffffff), drl);
    bCol.assign(mix(bCol, color(0x121519), housing));
    bCol.assign(mix(bCol, mix(lampCol, color(0xc4782a), turn), lens));
    plateOn(bCol, plateCol, plateF, false, face);
    return H;
  };

  const fasciaRear = (bCol, plateCol, badgeInk) => {
    const R = spec.rear;
    const back = smoothstep(0.12, 0.38, n.z.negate()).mul(smoothstep(0.85, 0.6, n.y));
    const trim = trimFinish();
    const [lidW, lidBottom] = R.lid;
    const TL = tailLampMasks();
    // Shut lines: the trunk lid / liftgate / tailgate outline
    const platePocket = R.bumper ? float(0.0) : rrect(vec2(p.x, p.y.sub(plateR + 0.008)), vec2(0.285, 0.082), 0.025, fwXY).mul(back);
    const side = ax.sub(lidW);
    const bottom = float(lidBottom).sub(p.y);
    const seam = band(max(side, bottom), 0.003, maxEdgeW(bottom, side, fwY, fwX)).mul(back).mul(one.sub(platePocket));
    bCol.assign(bCol.mul(one.sub(seam.mul(0.56))));
    // The plate's pocket on a trunk lid or liftgate
    bCol.assign(mix(bCol, bCol.mul(smoothstep(plateR - 0.075, plateR + 0.09, p.y).mul(-0.25).add(0.9)), platePocket));
    // A crease across the bumper: shadow under a highlight
    if (R.crease) {
      const yc = R.crease;
      const groove = band(p.y.sub(yc), 0.004, fwY).mul(0.24).add(smoothstep(yc - 0.03, yc, p.y).mul(smoothstep(yc + 0.001, yc - 0.004, p.y)).mul(0.1));
      bCol.assign(bCol.mul(one.add(band(p.y.sub(yc + 0.007), 0.003, fwY).mul(0.14)).sub(groove).mul(back).add(one.sub(back))));
    }
    // Centre emblem: a chrome oval ring round a dark field; chrome lettering on the lid
    if (R.emblem) {
      const [ey, ew, eh] = R.emblem;
      const e = length(vec2(p.x.div(ew), p.y.sub(ey).div(eh)));
      const ew2 = fwX.div(ew).add(fwY.div(eh)).mul(0.5);
      const ring = cov(e.sub(1.0), ew2).mul(back);
      const field = cov(e.sub(0.76), ew2).mul(back);
      bCol.assign(mix(mix(bCol, chrome(), ring), color(0x1a1d21), field));
    }
    bCol.assign(mix(bCol, chrome(), badgeInk.mul(back)));
    // Tailgate: handle; the step bumper below with its rubber step & the plate
    if (R.handle) bCol.assign(mix(bCol, color(0x14171b), rrect(vec2(p.x, p.y.sub(R.handle)), vec2(0.09, 0.017), 0.006, fwXY).mul(back)));
    if (R.bumper) {
      const [bb, bt] = R.bumper;
      const corner = smoothstep(spec.zRear + 0.42, spec.zRear + 0.36, p.z).mul(smoothstep(0.85, 0.6, n.y));
      const bumper = cov(float(bb).sub(p.y), fwY).mul(cov(p.y.sub(bt), fwY)).mul(corner);
      bCol.assign(mix(bCol, mix(color(0x2e3237).mul(smoothstep(bb, bt, p.y).mul(0.18).add(0.86)), chrome(), hasChrome), bumper));
      bCol.assign(bCol.mul(one.sub(band(p.y.sub(bt), 0.004, fwY).mul(corner).mul(0.55))));
      const stepPad = band(p.y.sub(bt - 0.02), 0.018, fwY).mul(band(p.x, 0.3, fwX)).mul(corner);
      bCol.assign(mix(bCol, color(0x16181b), stepPad));
    }
    // Diffuser & exhausts, skid plate, reflectors
    if (R.diffuser) bCol.assign(mix(bCol, color(0x14171b), cov(p.y.sub(R.diffuser), fwY).mul(back)));
    if (R.exhaust) {
      const [ex, ey, ew = 0.052, eh = 0.018] = R.exhaust;
      const exhaust = rrectEdge(vec2(ax.sub(ex), p.y.sub(ey)), vec2(ew, eh), Math.min(ew, eh) * 0.6, fwXY);
      bCol.assign(mix(mix(bCol, color(0x828a92), cov(exhaust.d, exhaust.w).mul(back)), color(0x060709), cov(exhaust.d.add(0.006), exhaust.w).mul(back)));
    }
    if (R.skid) {
      const e = outline(R.skid, 0.02);
      bCol.assign(mix(bCol, color(0x8e959c).mul(smoothstep(R.skid[0][1], R.skid[2][1], p.y).mul(0.25).add(0.85)), cov(e.d, e.w).mul(back)));
    }
    if (R.reflector) {
      const [rx, ry, rw, rh] = R.reflector;
      bCol.assign(mix(bCol, color(0x8a0c14), rrect(vec2(ax.sub(rx), p.y.sub(ry)), vec2(rw, rh), Math.min(rw, rh) * 0.6, fwXY).mul(back)));
    }
    // Tail lamps: a glossy red lens over chrome reflectors (brighter through its middle), its LEDs, the white reverse
    // lamp; the trunk lid's shut line runs through the lamps where they cross onto the lid
    const { housing, lens, v, led, reverse, amber } = TL;
    const ruby = mix(color(0x7a0c15), color(0xb01c27), smoothstep(0.0, 0.5, v).mul(smoothstep(1.0, 0.55, v)).mul(0.7).add(v.mul(0.3)));
    const tailCol = mix(mix(mix(ruby, color(0xff3a44), led), color(0xd77016), amber), color(0xe2e9ef), reverse);
    bCol.assign(mix(bCol, color(0x1a0a0e), housing));
    bCol.assign(mix(bCol, tailCol, lens));
    if (!R.bumper) bCol.assign(bCol.mul(one.sub(band(ax.sub(lidW), 0.003, fwX).mul(housing).mul(0.6))));
    plateOn(bCol, plateCol, plateR, !R.bumper, back);
    return TL;
  };

  // ---- Roughness & metalness (glossy clearcoat with tight sun highlight & strong SSR/IBL reflection) ---------------
  const paintRough = mix(float(0.11), float(0.16), isMetallic);
  const paintMetal = mix(float(0.32), float(0.42), isMetallic).add(fresnel.mul(0.14));

  // ---- Emissive: the lamps, the taxi's roof sign & the high brake light --------------------------------------------
  const brake = state.x;
  const blink = max(state.y.mul(step(0.0, p.x)), state.z.mul(step(p.x, 0.0)));
  const nightHeadlamp = smoothstep(0.60, 1.15, cityUniforms.uInteriorGlow);
  // Low beams through the projector lenses (a little of the lens around them), running lights; both dim on the side
  // that is signalling, where the amber marker blinks
  const headlampGlow = ({ lens, drl, projLens, turn }) => {
    const beams = projLens.mul(nightHeadlamp.mul(1.35).add(1.45)).add(lens.mul(nightHeadlamp.mul(0.035).add(0.01)));
    const running = drl.mul(nightHeadlamp.mul(0.75).add(1.65));
    const headlamps = color(0xfff8ec).mul(beams.add(running)).mul(one.sub(drl.mul(blink)));
    return headlamps.add(color(0xff9812).mul(max(turn, drl.mul(0.75)).mul(blink).mul(2.4)));
  };
  const tailLampGlow = ({ lens, led, reverse, turn, amber }) => {
    const redArea = lens.mul(one.sub(max(reverse, amber)));
    const redLens = max(redArea.mul(0.55), led);
    const tail = color(0xff0c16).mul(redLens.mul(brake.mul(2.3).add(nightHeadlamp.mul(0.55)).add(0.24)));
    // Turn signals: an amber section, or the red lamp's own section brightening
    const turnCol = spec.rear.lamp.turn === 'amber' ? color(0xff9812) : color(0xff1a10);
    const rearEmit = tail.add(turnCol.mul(turn.mul(blink).mul(2.4)));
    return fixed ? rearEmit.add(color(0xf0f6ff).mul(reverse).mul(state.w).mul(1.8)) : rearEmit;
  };

  // ---- The surface: per-part If branches, so each fragment only evaluates its own part's masks, each once for its
  // colour, roughness, metalness & emissive ---------------------------------------------------------------------------
  const CarSurface = struct({ color: 'vec3', roughness: 'float', metalness: 'float', emissive: 'vec3' }, 'CarSurface');
  const surfaceFn = Fn(() => {
    const outCol = vec3(color(0x181b1f)).toVar();
    const rough = float(0.78).toVar();
    const metal = float(0.04).toVar();
    const emit = vec3(0.0).toVar();

    // Sampled outside If() so hardware mipmaps + anisotropy filter cleanly without derivative issues
    const ink = vec4(texture(vehicleGraphicsTexture(), graphicAt).grad(graphicDx, graphicDy)).toVar();
    const plateCol = ink.rgb;

    If(isBody.greaterThan(0.5), () => {
      const bCol = vec3(basePaint.mul(ao)).toVar();
      if (spec.cladding > 0) {
        const clad = max(smoothstep(spec.cladding + 0.01, spec.cladding - 0.01, p.y), smoothstep(archR + 0.068, archR + 0.052, wheelDist));
        bCol.assign(mix(bCol, color(0x1d2024), clad));
      }
      if (spec.bedCover) {
        const bedTop = cov(p.z.sub(cab.deck - 0.01), fwZ).mul(cov(float(spec.zRear + 0.08).sub(p.z), fwZ)).mul(smoothstep(0.68, 0.85, n.y)).mul(cov(ax.sub(0.88), fwX));
        bCol.assign(mix(bCol, color(0x16191d), bedTop));
      }
      const grime = smoothstep(sillY + 0.16, sillY - 0.01, p.y).mul(0.2);
      bCol.assign(mix(bCol, color(0x2d2b28), grime));
      const dirt = dirtMask().mul(dirtAmount);
      bCol.assign(mix(bCol, color(0x6a6357).mul(ao), dirt.mul(0.6)));

      // Police: red stripes along the hood & the trunk lid
      if (spec.police) {
        const lid = max(step(cab.cowl - 0.1, p.z), step(p.z, cab.deck + 0.1));
        bCol.assign(mix(bCol, policeRed.mul(ao), roofStripe().mul(lid)));
      }

      // Side doors, handles & liveries (evaluated only on side-facing body fragments)
      If(isSide.greaterThan(0.05), () => {
        if (policeInk) {
          If(isPolice.greaterThan(0.5), () => {
            // A band in red & yellow blocks along the sills, a broad red band with a thin one beside it from the lamps
            // to the front door and again from the rear door to the tail
            const flank = isSide.mul(smoothstep(spec.zRear + 0.1, spec.zRear + 0.16, p.z)).mul(smoothstep(spec.zFront - 0.12, spec.zFront - 0.18, p.z));
            const blocks = mix(float(0.5), clamp(sin(p.z.mul(Math.PI / 0.19)).mul(0.19 / Math.PI).div(fwZ).add(0.5), 0.0, 1.0), smoothstep(0.19, 0.06, fwZ));
            const chequered = band(p.y.sub(chequer.y0 + chequer.h / 2), chequer.h / 2, fwY).mul(flank);
            const [frontDoor, , rearDoorEnd] = spec.doors;
            const beltAt = (z) => L.body(z).yE;
            const frontY = float(beltAt(frontDoor) - 0.17).sub(max(p.z.sub(frontDoor - 0.2), 0.0).mul(0.09));
            const rearY = beltAt(rearDoorEnd) - 0.17;
            const frontBand = max(band(p.y.sub(frontY), 0.055, fwY), band(p.y.sub(frontY.sub(0.08)), 0.009, fwY)).mul(cov(float(frontDoor - 0.2).sub(p.z), fwZ));
            const rearBand = max(band(p.y.sub(rearY), 0.055, fwY), band(p.y.sub(rearY + 0.08), 0.009, fwY)).mul(cov(p.z.sub(rearDoorEnd - 0.02), fwZ));
            bCol.assign(mix(bCol, policeRed.mul(ao), max(frontBand, rearBand).mul(flank)));
            bCol.assign(mix(bCol, mix(policeRed, color(0xf2cf1d), blocks).mul(ao), chequered));
            bCol.assign(mix(bCol, plateCol, policeInk.mul(ink.w).mul(isSide)));
          });
        }
        if (markingInk) bCol.assign(mix(bCol, color(0x15171b), markingInk.mul(ink.w).mul(isSide)));

        const frontOfSlide = spec.slidingDoor ? smoothstep(spec.slidingDoor[0] + 0.02, spec.slidingDoor[0] + 0.06, p.z) : one;
        const sideDoorMask = spec.slidingDoor ? max(frontOfSlide, step(p.x, 0.0)) : one;
        const topDoorFade = spec.slidingDoor ? mix(one, smoothstep(0.0, -0.015, p.y.sub(belt)), frontOfSlide) : smoothstep(0.0, -0.015, p.y.sub(belt));
        const onDoors = isSide.mul(smoothstep(sillY + 0.04, sillY + 0.07, p.y)).mul(topDoorFade).mul(sideDoorMask);
        let seams = float(0.0);
        for (const zd of spec.doors) seams = max(seams, band(p.z.sub(zd), 0.0035, fwZ));
        let hDistZ = abs(p.z.sub(spec.handles[0]));
        for (let i = 1; i < spec.handles.length; i++) hDistZ = min(hDistZ, abs(p.z.sub(spec.handles[i])));
        const hUV = vec2(hDistZ, p.y.sub(belt.sub(0.092)));
        const handle = rrectEdge(hUV, vec2(0.066, 0.0085), 0.005, fwZY);
        const handleBar = cov(handle.d, handle.w).mul(onDoors);
        const pocket = rrectEdge(vec2(hDistZ, hUV.y.add(0.002)), vec2(0.028, 0.015), 0.009, fwZY);
        const handlePocket = cov(pocket.d.sub(0.004), pocket.w)
          .mul(one.sub(handleBar))
          .mul(onDoors);
        bCol.assign(bCol.mul(one.sub(seams.mul(onDoors).mul(0.58))).mul(one.sub(handlePocket.mul(0.68))));
        bCol.assign(mix(bCol, mix(bCol.mul(1.12), color(0xd8dfe6), hasChrome.mul(0.75)), handleBar));
        if (spec.slidingDoor) {
          const sdRear = spec.slidingDoor[1];
          const slideTrack = rrect(vec2(p.z.sub(sdRear - 0.42), p.y.sub(belt.sub(0.048))), vec2(0.42, 0.009), 0.004, fwZY)
            .mul(step(p.x, 0.0))
            .mul(isSide);
          bCol.assign(mix(bCol, color(0x121519), slideTrack));
        }
      });

      // Front & rear fascias: grilles, bumpers, lamps & number plates (fasciaFront / fasciaRear)
      If(p.z.greaterThan(frontZone), () => {
        emit.assign(headlampGlow(fasciaFront(bCol, plateCol)));
      }).ElseIf(p.z.lessThan(rearZone), () => {
        emit.assign(tailLampGlow(fasciaRear(bCol, plateCol, badgeMask.mul(ink.w))));
      });

      const under = smoothstep(-0.25, -0.55, n.y);
      outCol.assign(mix(bCol, color(0x0c0e11), under));
      const lowMatte = smoothstep(sillY + 0.10, sillY - 0.01, p.y).mul(0.16);
      rough.assign(paintRough.add(lowMatte).add(dirt.mul(0.5)));
      metal.assign(paintMetal);
    }).ElseIf(isWindow.greaterThan(0.5), () => {
      const { glass, rearGlass, seal } = evalWindowGlass();
      const beltStrip = band(p.y.sub(belt.add(0.01)), 0.007, fwY)
        .mul(smoothstep(0.5, 0.7, abs(n.x)))
        .mul(cov(float(glassEndZ + 0.03).sub(p.z), fwZ))
        .mul(cov(p.z.sub(cab.cowl - 0.07), fwZ));
      const chromeBelt = beltStrip.mul(hasChrome);
      const chmsl = chmslMask(rearGlass);
      const rearWiper = spec.rearWiper
        ? rrect(vec2(p.x.add(0.15), p.z.sub(cab.deck + 0.075)), vec2(0.22, 0.006), 0.003, fwXZ).mul(rearGlass)
        : float(0.0);

      const carSeed = floor(wCode.div(256.0).add(0.01));
      const interiorHash = fract(carSeed.mul(0.618034).add(paint.r.mul(7.13)).add(paint.g.mul(13.7)).add(paint.b.mul(17.3)));
      // Traced only where there is glass, and only near: beyond ~45 m the cabin is a few dim pixels behind the
      // reflections, so it fades to its average
      const distance = positionView.z.negate();
      // (screen derivatives for the view ray, taken here for the glasshouse only: whole quads of it, except along its
      // edge with the body, where there is no glass)
      const cabinCol = vec3(0.02).toVar();
      if (!thrift.lightShaders) {
        const rayDerivatives = viewRayDerivatives(p);
        If(glass.greaterThan(0.004).and(distance.lessThan(45.0)), () => {
          cabinCol.assign(mix(cabinInterior(spec, p, objectViewRay(rayDerivatives), interiorHash), vec3(0.02), smoothstep(35.0, 45.0, distance)));
        });
      }
      // Green-grey laminated glass; privacy glass behind the B-pillar on SUVs & minivans. Fresnel reflection takes
      // over towards grazing angles
      const tint = spec.privacyGlass
        ? mix(vec3(0.6, 0.66, 0.64), vec3(0.17, 0.19, 0.19), step(p.z, cab.pillars[0]))
        : vec3(0.6, 0.66, 0.64);
      const glassCol = cabinCol.mul(tint).mul(float(1.0).sub(fresnel.mul(0.85)));
      let roofPaint = mix(basePaint.mul(ao), color(0x111418), isTwoTone.mul(cov(float(rf.y - 0.04).sub(p.y), fwY)));
      if (spec.police) roofPaint = mix(roofPaint, policeRed.mul(ao), roofStripe());
      if (rooflinePlanes) {
        let d = null;
        for (const [nx, ny, c] of rooflinePlanes) {
          const e = p.z.mul(nx).add(p.y.mul(ny)).sub(c);
          d = d === null ? e : max(d, e);
        }
        roofPaint = mix(roofPaint, color(spec.roofPaint).mul(ao), cov(float(-0.075).sub(d), max(fwY, fwZ)));
      }
      if (spec.slidingDoor) {
        const [sdFront, sdRear, sdTop] = spec.slidingDoor;
        const sdMidZ = (sdFront + sdRear) * 0.5;
        const sdHalfZ = (sdFront - sdRear) * 0.5;
        const slideSide = abs(p.z.sub(sdMidZ)).sub(sdHalfZ);
        const slideTop = p.y.sub(sdTop);
        const slideW = maxEdgeW(slideTop, slideSide, fwY, fwZ);
        const slideSeamW = band(max(slideSide, slideTop), 0.0035, slideW).mul(step(p.x, -0.2)).mul(isSide);
        roofPaint = roofPaint.mul(one.sub(slideSeamW.mul(0.58)));
      }
      if (spec.tailgate) {
        const [gateW, gateTop] = spec.tailgate;
        const rearWall = smoothstep(-0.15, -0.45, n.z).mul(smoothstep(rearZone + 0.05, rearZone - 0.05, p.z));
        const gateSide = ax.sub(gateW);
        const gateUp = p.y.sub(gateTop);
        const gateSeam = band(max(gateSide, gateUp), 0.0035, maxEdgeW(gateUp, gateSide, fwY, fwX)).mul(rearWall);
        roofPaint = roofPaint.mul(one.sub(gateSeam.mul(0.58)));
      }
      const wCol = mix(
        mix(mix(mix(roofPaint, color(0x111315), max(seal, beltStrip)), glassCol, glass), color(0xd2d8de), chromeBelt),
        color(0x6a0a0e),
        chmsl
      );
      outCol.assign(mix(wCol, color(0x14171a), rearWiper));
      rough.assign(mix(mix(paintRough, float(0.78), seal), float(0.08), glass));
      metal.assign(mix(mix(paintMetal, float(0.04), seal), mix(float(0.16), float(0.36), fresnel), glass));
      // The high brake light
      If(isWindow.mul(brake).greaterThan(0.5), () => {
        emit.assign(color(0xff0c16).mul(chmsl.mul(2.3)));
      });
    }).ElseIf(isAlloyFace.greaterThan(0.5), () => {
      outCol.assign(evalAlloyColor(wheelVec, rNorm, fwRing, fwSpoke, isPolice, isBlackout, wheelCode));
      rough.assign(mix(float(0.22), float(0.52), isPolice));
      metal.assign(mix(float(0.84), float(0.22), isPolice));
    }).ElseIf(isTyreRubber.greaterThan(0.5), () => {
      outCol.assign(evalTyreColor(rNorm, fwRing));
    }).ElseIf(isMirror.greaterThan(0.5), () => {
      const mirrorGlass = smoothstep(0.45, 0.65, n.z.negate());
      const mirrorTurn = smoothstep(0.05, 0.2, n.z)
        .mul(band(p.y.sub(bc.y + 0.082), 0.006, fwY))
        .mul(cov(float(0.88).sub(ax), fwX));
      const mirrorCapPaint = mix(basePaint, color(0x121519), max(isTwoTone, isBlackout));
      outCol.assign(mix(mix(mirrorCapPaint, color(0x8896a2), mirrorGlass), color(0x98a4ae), mirrorTurn));
      rough.assign(0.12);
      metal.assign(mix(paintMetal, float(0.65), mirrorGlass));
    }).ElseIf(isSign.greaterThan(0.5), () => {
      if (!signPanel) return; // (only taxis have one)
      // a white box, lit from inside: faintly by day, brightly at night
      outCol.assign(mix(color(0xe9e7de), plateCol, signPanel));
      rough.assign(0.35);
      emit.assign(mix(color(0xe9e7de), plateCol, signPanel).mul(nightHeadlamp.mul(0.3).add(0.1)));
    });

    return CarSurface(outCol, rough, metal, emit);
  });

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.envMapIntensity = 1.35;
  if (fixed) mat.userData.carState = stateUniform;
  const surface = surfaceFn();
  mat.colorNode = surface.get('color');
  mat.roughnessNode = surface.get('roughness');
  mat.metalnessNode = surface.get('metalness');
  mat.emissiveNode = surface.get('emissive');

  _carMaterialCache.set(cacheKey, mat);
  return mat;
}

export {
  CAR_PARTS,
  BODY_SPECS,
  carLayout,
  carBodyHalfWidthAt,
  buildSteerableWheelGeo,
  buildCarGeometry,
  buildCarProxyGeometry,
  createLoftedCarMaterial,
  createCarWheelMaterial,
  carStyleCode,
  withCarSeed,
  viewRayDerivatives,
  objectViewRay,
  throughGlass,
  buildLightbarGeometry,
  createLightbarMaterial,
  buildBodyLoft
};
