import * as THREE from 'three/webgpu';
import { buildRoadNetwork, SPEED_STEP, curveHeight, edgeHeight } from './road-network.js';
import { createPedestrianSystem } from './pedestrian-system.js';
import { vehicleContact, resolveVehicleContact, sweptVehicleContact } from './vehicle-physics.js';
import { createMover, vehicleShape } from './ragdoll.js';
import { liftOfView, terrainHeight } from './relief.js';
import { SIGNAL_TIMING, signalPhase, walkSignal } from './city-config.js';
import { groundHeight } from './ground.js';
import { cityUniforms, createContactShadowMaterial } from './tsl-materials.js';
import {
  HEADLIGHTS,
  placeVehicleHeadlight,
  createHeadlightPool,
  parkHeadlights,
  headlightBeamScale,
  headlightDistance
} from './vehicle-lights.js';
import {
  BODY_SPECS,
  buildCarGeometry,
  buildCarProxyGeometry,
  buildSteerableWheelGeo,
  createCarWheelMaterial,
  createLoftedCarMaterial,
  carStyleCode,
  withCarSeed,
  buildLightbarGeometry,
  createLightbarMaterial
} from './cars.js';
import {
  BUS_SPEC,
  buildLoftedBusBodyGeometry,
  buildBusSignGeometry,
  buildBusWheelGeo,
  createBusSignMaterial,
  createBusWheelMaterial,
  createLoftedBusMaterial
} from './bus.js';

// Cars and buses follow the road graph, obey signals, yield at crossings and react to collisions.
// Vehicles replenish around the player; pedestrian-system.js manages the nearby walking population.

const NUM_CARS = 200;
const NUM_BUSES = 12;

// Intelligent Driver Model: max acceleration, comfortable braking, time headway, standstill gap; the sideways
// acceleration drivers accept in bends, which sets how fast they take each turn or lane shift; and how hard they brake
// in an emergency. At the wheel (see steer): the sideways acceleration the tyres grip up to, how far the front wheels
// turn (radians), and how fast the driver turns them at speed (rad/s, ~250°/s at the steering wheel; up to three times
// as fast at walking pace, 3.5 times as fast in a panic).
const CAR_DRIVER = { a: 2.0, b: 3.0, T: 1.2, s0: 2.0, aLat: 3.5, bMax: 8, grip: 8, lock: 0.6, steerRate: 0.3 };
const BUS_DRIVER = { a: 1.1, b: 2.5, T: 1.5, s0: 2.5, aLat: 2.0, bMax: 6, grip: 5, lock: 0.9, steerRate: 0.3 };
const LOOKAHEAD = 70; // metres a driver looks ahead for vehicles, stop lines and signals
// Dodging the player (see react): seconds ahead a driver sees a collision coming, the clearance it wants (m), how long
// it keeps up its manoeuvre after the danger has passed (s), the time step it judges the player's course at (s), how
// far across it will swerve at once (m), how much nearer the other way out must be to change its mind (m), and the
// fastest it expects the player to keep turning (rad/s)
const AVOID_NOTICE = 2.2;
const AVOID_MARGIN = 0.5;
const AVOID_HOLD = 1.0;
const AVOID_STEP = 0.1;
const AVOID_REACH = 3.6;
const AVOID_SWITCH = 1.0;
const AVOID_TURN = 1.2;
const STANDOFF = 5; // s both it and the player have stood before a vehicle edges past
const EDGE_SPEED = 1.2;
const EDGE_ASIDE = [0.6, -0.6, 1.2, -1.2]; // m to the right of its lane it may keep to, to get past
const AVOID_BRAKE = 1.5; // m/s²: braking while swerving round a player coming at it (more takes the speed it steers with)
// Crashes: the change of velocity (m/s) beyond which a hit driver stops and gathers itself, hazards on, for 4 to 7 s
// (less is a nudge it drives on from); and the tyres' grip stopping a car shoved sideways (m/s²) or spun (rad/s²)
const CRASH_SPEED = 2;
const SLIDE_FRICTION = 7.5;
const SPIN_FRICTION = 6;
const SHOVE_REACH = 6; // m: the furthest a knock carries a vehicle off its path

// Car body kinds (BODY_SPECS keys) in traffic: half-length for spacing, half-width & axle for the
// path, collision half-length & mass, and the engine voice (audio-sources.js)
const CAR_KINDS = {
  taxi: { half: 2.27, halfWidth: 0.85, axle: 1.35, halfL: 2.2, mass: 1450, engine: 'sedan' },
  sedan: { half: 2.25, halfWidth: 0.86, axle: 1.38, halfL: 2.18, mass: 1600, engine: 'sedan' },
  suv: { half: 2.35, halfWidth: 0.92, axle: 1.42, halfL: 2.27, mass: 2000, engine: 'suv' },
  offroader: { half: 2.48, halfWidth: 0.92, axle: 1.42, halfL: 2.4, mass: 2600, engine: 'suv' },
  pickup: { half: 2.66, halfWidth: 0.87, axle: 1.55, halfL: 2.58, mass: 2100, engine: 'suv' },
  van: { half: 2.68, halfWidth: 0.9, axle: 1.55, halfL: 2.6, mass: 2300, engine: 'suv' }
};

// Retire distant actors even when looking their way: keeping them indefinitely starves upcoming streets.
// Replacements may enter the far view, but nearby visible roads and sidewalks are protected from pop-in.
const VEHICLE_RADIUS = 380;
const NEAR_RADIUS = 350;
const VEHICLE_SPAWN_DISTANCE = 250;

// Who is on a flyover and who passes below it have nothing to do with each other: more than this many metres of height
// between them. (Along a lane and across a junction all are at one level anyway: the network has no junction between two.)
const LEVEL = 2.5;
const together = (a, b) => Math.abs(a.y - b.y) < LEVEL;

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// Flags the first n items of an attribute for upload (static usage: once per frame, not once per render pass)
function flagRange(attr, n) {
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, n * attr.itemSize);
  attr.needsUpdate = true;
}

// Car bodies' per-instance paint & lamp state (carState: brake, left & right turn signal, style code), uploaded only
// when a slot changes hands or its lamps change
function createCarAttributes() {
  const dirtyPaint = new Set();
  const dirtyState = new Set();
  return {
    write(mesh, slot, paint, brake, left, right, style) {
      const attrs = mesh.geometry.attributes;
      const p = attrs.paintColor.array;
      const o3 = slot * 3;
      if (p[o3] !== paint[0] || p[o3 + 1] !== paint[1] || p[o3 + 2] !== paint[2]) {
        p[o3] = paint[0];
        p[o3 + 1] = paint[1];
        p[o3 + 2] = paint[2];
        dirtyPaint.add(mesh);
      }
      const s = attrs.carState.array;
      const o4 = slot * 4;
      if (s[o4] !== brake || s[o4 + 1] !== left || s[o4 + 2] !== right || s[o4 + 3] !== style) {
        s[o4] = brake;
        s[o4 + 1] = left;
        s[o4 + 2] = right;
        s[o4 + 3] = style;
        dirtyState.add(mesh);
      }
    },
    // Flags the first n instances of mesh for upload: their matrices, and their paint & state if any changed
    upload(mesh, n) {
      flagRange(mesh.instanceMatrix, n);
      if (dirtyPaint.has(mesh)) flagRange(mesh.geometry.attributes.paintColor, n);
      if (dirtyState.has(mesh)) flagRange(mesh.geometry.attributes.carState, n);
    },
    clear() {
      dirtyPaint.clear();
      dirtyState.clear();
    }
  };
}

// Where no area is: no roads
const NOWHERE = { deserted: true, nodes: [], edges: [], crossings: [], rings: [], isRoadClear: () => false, walkable: () => false, onSidewalk: () => false, kerbDistance: () => Infinity };

// The vehicles, the people and their shaders are there for good; when another area takes over they move to its roads
// (setNetwork). (`network`: built beforehand if the caller wants to do something in between, both take a while)
function createTrafficSystem(scene, sidewalks, obstacles, network = buildRoadNetwork(sidewalks, obstacles)) {
  const group = new THREE.Group();
  group.name = 'TrafficAndPedestrians';
  let collisionListener = null;
  const collisionEvent = { a: null, b: null, kind: 'vehicle', x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, speed: 0 };

  function setCollisionListener(listener) {
    collisionListener = typeof listener === 'function' ? listener : null;
  }

  // Synchronous notification: listeners must copy any fields they retain. Normal points from b toward a.
  function reportCollision(a, b, x, y, z, nx, nz, speed, kind = 'vehicle') {
    if (!collisionListener || speed <= 0.5) return;
    collisionEvent.kind = kind;
    collisionEvent.a = a; collisionEvent.b = b;
    collisionEvent.x = x; collisionEvent.y = y; collisionEvent.z = z;
    collisionEvent.nx = nx; collisionEvent.nz = nz; collisionEvent.speed = speed;
    collisionListener(collisionEvent);
  }

  const dummy = new THREE.Object3D();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const unitPlane = new THREE.PlaneGeometry(1, 1);
  unitPlane.rotateX(-Math.PI * 0.5);
  const contactShadowMat = createContactShadowMaterial();

  // =========================================================================
  // 0. ROAD NETWORK
  // =========================================================================
  let edges, connector, conflicts, curvePoint, linePoint; // of the network of the present area
  let rounds = []; // its roundabouts, see ringRoom()
  function useNetwork(next) {
    network = next;
    ({ edges, connector, conflicts, curvePoint, linePoint } = network);
    // Everyone crossing a junction, or committed to, is in its `users`; a crossing for people on foot counts the vehicles
    // on it or about to be. An edge's lanes list the vehicles in them, sorted by position.
    for (const n of network.nodes) n.users = [];
    for (const c of network.crossings) c.vehicles = 0;
    for (const e of edges) {
      e.occ = e.lanes.map(() => []);
      e.minX = Math.min(...e.line.x); e.maxX = Math.max(...e.line.x);
      e.minZ = Math.min(...e.line.z); e.maxZ = Math.max(...e.line.z);
    }
    rounds = network.rings.map((len, r) => ({
      len, edges: edges.filter((e) => e.ring === r), arms: edges.filter((e) => e.ring < 0 && e.to.ring === r)
    }));
  }
  useNetwork(network);

  // =========================================================================
  // 1. 3D LOFTED TAXIS, SEDANS, SUVS & POLICE CARS (200 VEHICLES)
  // =========================================================================
  // pace: how fast its driver goes, of what the road allows (v0, set by takeEdge)
  function createVehicle(bus, half, halfWidth, axle, driver, pace) {
    return {
      bus, half, halfWidth, axle, driver, pace, v0: 10,
      edge: null, lane: 0, s: 0, speed: 0, acc: 0, gap: Infinity, leaderSpeed: 0,
      move: null, out: 0, conn: null, way: null, cs: 0, trail: null, commit: null, claimed: false, yielding: false, yieldAt: 0, held: -Infinity,
      kept: -Infinity, keptSince: 0,
      wait: 0, laneTimer: Math.random() * 0.5,
      dl: 0, dlv: 0, blink: 0, blinkPhase: Math.random() * 0.8,
      evade: 0, evadeSide: 0, alarm: 0, panic: false, panicAcc: 0, lastDanger: -Infinity, warning: false, shaken: 0, slow: false, near: false, past: false,
      reaction: 0.6 + Math.random() * 0.4,
      x: 0, y: 0, z: 0, slope: 0, prevX: 0, prevZ: 0, tx: 0, tz: 1, nose: 0, yaw: 0, yawRate: 0, steer: 0, delta: 0,
      pitch: 0, tilt: 0, roll: 0, pitchVel: 0, rollVel: 0, vx: 0, vz: 0, yawOffset: 0, yawVel: 0, impactTime: 0,
      pAhead: Infinity, pRight: 0, pSpeed: 0, wheelSpin: Math.random() * Math.PI * 2
    };
  }

  // Every body kind shares one 3D wheel model, instanced separately and scaled to the kind's wheel radius
  const carWheelLeftGeo = buildSteerableWheelGeo(BODY_SPECS.sedan, -1);
  const carWheelRightGeo = buildSteerableWheelGeo(BODY_SPECS.sedan, 1);
  const carWheelStyles = new THREE.InstancedBufferAttribute(new Float32Array(NUM_CARS * 2), 1);
  carWheelLeftGeo.setAttribute('wheelStyle', carWheelStyles);
  carWheelRightGeo.setAttribute('wheelStyle', carWheelStyles);
  const carWheelMat = createCarWheelMaterial({ instanced: true });

  const taxiWhite = new THREE.Color(0xeceef0);
  const policeWhite = new THREE.Color(0xf6f9fc);
  // The cars people drive here: about half of them white, then silver, grey, black & beige, a colour now and then. Solid
  // or metallic paint, chrome or black trim & the wheels' spokes are encoded in carState.w.
  const fleetStyles = {
    sedan: [
      { col: new THREE.Color(0xf2f4f7), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 0 }) }, // white
      { col: new THREE.Color(0xc8d0d8), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // silver
      { col: new THREE.Color(0xf0f1f1), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) }, // pearl white
      { col: new THREE.Color(0x12151a), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) }, // black
      { col: new THREE.Color(0x9aa2ac), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 1 }) }, // grey silver
      { col: new THREE.Color(0xf4f5f6), style: carStyleCode({ livery: 0, metallic: 0, trim: 2, wheel: 3 }) }, // white, dark trim
      { col: new THREE.Color(0xc2b59b), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // beige
      { col: new THREE.Color(0x52575e), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 2 }) }, // graphite
      { col: new THREE.Color(0xeef0f2), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 2 }) }, // white
      { col: new THREE.Color(0xb9bfc5), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 0 }) }, // silver
      { col: new THREE.Color(0x6e2026), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // dark red
      { col: new THREE.Color(0xe6eaef), style: carStyleCode({ livery: 4, metallic: 1, trim: 2, wheel: 2 }) }, // white with a black roof
      { col: new THREE.Color(0x363b42), style: carStyleCode({ livery: 0, metallic: 1, trim: 2, wheel: 3 }) }, // charcoal
      { col: new THREE.Color(0x27405f), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) } // navy
    ],
    suv: [
      { col: new THREE.Color(0xf0f3f7), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // pearl white
      { col: new THREE.Color(0xbec6cf), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // silver
      { col: new THREE.Color(0xf3f4f5), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 2 }) }, // white
      { col: new THREE.Color(0x3a434d), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 2 }) }, // slate grey
      { col: new THREE.Color(0xe4e8ed), style: carStyleCode({ livery: 4, metallic: 0, trim: 2, wheel: 2 }) }, // white with a black roof
      { col: new THREE.Color(0x181c22), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 3 }) }, // black
      { col: new THREE.Color(0xb8ab92), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 1 }) }, // beige
      { col: new THREE.Color(0x8d949b), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) }, // grey
      { col: new THREE.Color(0xf2f3f4), style: carStyleCode({ livery: 0, metallic: 0, trim: 1, wheel: 1 }) }, // white
      { col: new THREE.Color(0x6d5a48), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) } // bronze
    ],
    offroader: [
      { col: new THREE.Color(0xf4f5f5), style: carStyleCode({ livery: 0, metallic: 0, trim: 1, wheel: 0 }) }, // white
      { col: new THREE.Color(0xf0f1f0), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) }, // pearl white
      { col: new THREE.Color(0xc9b998), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // desert beige
      { col: new THREE.Color(0xf4f5f5), style: carStyleCode({ livery: 0, metallic: 0, trim: 1, wheel: 2 }) }, // white
      { col: new THREE.Color(0x15181c), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) }, // black
      { col: new THREE.Color(0xb4bac0), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // silver
      { col: new THREE.Color(0xf1f2f2), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 0 }) }, // white
      { col: new THREE.Color(0x55585b), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 1 }) } // grey
    ],
    pickup: [
      { col: new THREE.Color(0xf4f5f5), style: carStyleCode({ livery: 0, metallic: 0, trim: 1, wheel: 0 }) }, // white
      { col: new THREE.Color(0xf2f3f3), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 1 }) }, // white, plain trim
      { col: new THREE.Color(0xb6bcc1), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 0 }) }, // silver
      { col: new THREE.Color(0xf4f5f5), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 0 }) }, // white
      { col: new THREE.Color(0xc0b496), style: carStyleCode({ livery: 0, metallic: 0, trim: 1, wheel: 0 }) }, // beige
      { col: new THREE.Color(0xf1f2f3), style: carStyleCode({ livery: 0, metallic: 0, trim: 1, wheel: 1 }) }, // white
      { col: new THREE.Color(0x4b5057), style: carStyleCode({ livery: 0, metallic: 1, trim: 1, wheel: 2 }) } // grey
    ],
    // Minibuses that carry staff & pupils, and panel vans; never two-tone, whose black roof would cover the van's box
    van: [
      { col: new THREE.Color(0xf4f5f6), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 0 }) }, // white minibus
      { col: new THREE.Color(0xf1f2f2), style: carStyleCode({ livery: 2, metallic: 0, trim: 2, wheel: 0 }) }, // white panel van
      { col: new THREE.Color(0xf4f5f6), style: carStyleCode({ livery: 0, metallic: 0, trim: 2, wheel: 1 }) }, // white minibus
      { col: new THREE.Color(0xefefec), style: carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: 0 }) }, // white minibus
      { col: new THREE.Color(0xf3f4f4), style: carStyleCode({ livery: 2, metallic: 0, trim: 0, wheel: 1 }) }, // white panel van
      { col: new THREE.Color(0xc6cacd), style: carStyleCode({ livery: 0, metallic: 1, trim: 0, wheel: 0 }) } // silver minibus
    ]
  };
  // Of every 24 cars: 2 taxis, 8 saloons, 5 SUVs, 4 big off-roaders, 3 pickups & 2 vans. Police cars are saloons or SUVs.
  const FLEET_MIX = ['sedan', 'suv', 'taxi', 'offroader', 'sedan', 'pickup', 'sedan', 'suv', 'sedan', 'van', 'offroader', 'suv',
    'sedan', 'pickup', 'taxi', 'sedan', 'offroader', 'suv', 'sedan', 'van', 'suv', 'pickup', 'sedan', 'offroader'];

  const cars = [];
  const counts = Object.fromEntries(Object.keys(CAR_KINDS).map((kind) => [kind, 0]));
  const policeCounts = { sedan: 0, suv: 0 };

  for (let i = 0; i < NUM_CARS; i++) {
    const isPolice = (i % 50) === 6 || (i % 100) === 56;
    let bodyType = FLEET_MIX[i % FLEET_MIX.length];
    if (isPolice) bodyType = (i % 100) === 56 ? 'suv' : 'sedan';

    let col;
    let style;
    if (bodyType === 'taxi') {
      col = taxiWhite;
      style = carStyleCode({ livery: 0, metallic: 0, trim: 0, wheel: i % 2 });
    } else if (isPolice) {
      col = policeWhite;
      style = carStyleCode({ livery: 1, metallic: 0, trim: 2, wheel: 3 });
      policeCounts[bodyType]++;
    } else {
      const palette = fleetStyles[bodyType];
      ({ col, style } = palette[counts[bodyType] % palette.length]);
    }
    counts[bodyType]++;

    const kind = CAR_KINDS[bodyType];
    const car = createVehicle(false, kind.half, kind.halfWidth, kind.axle, CAR_DRIVER, 0.86 + (i % 5) * 0.06);
    // paint as float32 values, so renderCar() can tell whether an instance slot's paint changes by comparing
    const paint = [Math.fround(col.r), Math.fround(col.g), Math.fround(col.b)];
    // (each car's own seed in the style code dresses its cabin & occupants and picks its number plate)
    style = withCarSeed(style, i * 97 + 13);
    Object.assign(car, { isPolice, bodyType, paint, style, halfL: kind.halfL, mass: kind.mass, engine: kind.engine });
    cars.push(car);
  }

  // Per body kind: the full model (with separately instanced spinning wheels near the camera) and, beyond
  // CAR_PROXY_DISTANCE, the ~250-triangle stand-in, plus the contact shadow's footprint (width, length, centre z).
  // Instance slots are handed out every frame to the cars the camera can see (or whose shadow it may see), see
  // renderCar(). Per-instance paint & lamp / livery state the car material reads: brake lights, left (+x) & right (-x)
  // turn signals, livery (1 = police).
  const bodies = {};
  for (const kind of Object.keys(CAR_KINDS)) {
    const spec = BODY_SPECS[kind];
    const n = Math.max(1, counts[kind]);
    const mat = createLoftedCarMaterial(spec);
    const lodMesh = (g) => {
      g.setAttribute('paintColor', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3));
      g.setAttribute('carState', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
      return new THREE.InstancedMesh(g, mat, n);
    };
    const halfWidth = Math.max(...spec.halfWidth.map((p) => p[1])) + spec.archFlare;
    bodies[kind] = {
      near: lodMesh(buildCarGeometry(spec, false)),
      far: lodMesh(buildCarProxyGeometry(spec)),
      shadow: [2 * halfWidth + 0.33, spec.zFront - spec.zRear + 0.55, (spec.zFront + spec.zRear) / 2]
    };
  }
  const bodyMeshes = Object.values(bodies).flatMap((b) => [b.near, b.far]);

  const carWheelLeftInst = new THREE.InstancedMesh(carWheelLeftGeo, carWheelMat, NUM_CARS * 2);
  const carWheelRightInst = new THREE.InstancedMesh(carWheelRightGeo, carWheelMat, NUM_CARS * 2);
  carWheelRightInst.userData.sharesPipelineWith = carWheelLeftInst;

  // 3D Collision Spark & Debris Particle Pool
  const MAX_SPARKS = 120;
  const sparkGeo = new THREE.BoxGeometry(0.038, 0.038, 0.26);
  const sparkMat = new THREE.MeshBasicNodeMaterial({ color: 0xffc438 });
  const sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
  const sparks = [];
  let sparkCursor = 0;
  for (let s = 0; s < MAX_SPARKS; s++) {
    sparks.push({ x: 0, y: -10, z: 0, vx: 0, vy: 0, vz: 0, floor: 0, life: 0, maxLife: 0.4 });
  }
  function spawnCollisionSparks(x, y, z, nx, nz, impactSpeed, floor = 0) { // `floor`: the road they fall on
    const count = Math.min(24, Math.max(8, Math.floor(impactSpeed * 1.4)));
    const tx = -nz;
    const tz = nx;
    for (let k = 0; k < count; k++) {
      const sp = sparks[sparkCursor];
      sparkCursor = (sparkCursor + 1) % MAX_SPARKS;
      const spread = (Math.random() - 0.5) * 2.2;
      const outBoost = (0.3 + Math.random() * 0.9) * Math.min(14.0, impactSpeed * 0.65);
      const tanBoost = spread * Math.min(12.0, impactSpeed * 0.55);
      sp.floor = floor;
      sp.x = x + (Math.random() - 0.5) * 0.35;
      sp.y = y + (Math.random() - 0.5) * 0.18;
      sp.z = z + (Math.random() - 0.5) * 0.35;
      sp.vx = nx * outBoost + tx * tanBoost;
      sp.vy = 2.4 + Math.random() * 5.4;
      sp.vz = nz * outBoost + tz * tanBoost;
      sp.maxLife = 0.28 + Math.random() * 0.24;
      sp.life = sp.maxLife;
    }
  }

  // Police roof light bars per police-capable body kind (saloon & SUV have different roof heights)
  const lightbarMat = createLightbarMaterial();
  const policeLightbars = {
    sedan: new THREE.InstancedMesh(buildLightbarGeometry(BODY_SPECS.sedan), lightbarMat, Math.max(1, policeCounts.sedan)),
    suv: new THREE.InstancedMesh(buildLightbarGeometry(BODY_SPECS.suv), lightbarMat, Math.max(1, policeCounts.suv))
  };
  const policeLightbarMeshes = [policeLightbars.sedan, policeLightbars.suv];
  const carShadowInst = new THREE.InstancedMesh(unitPlane, contactShadowMat, NUM_CARS);
  carShadowInst.renderOrder = 998;

  for (const m of bodyMeshes) m.castShadow = m.receiveShadow = true;
  for (const m of policeLightbarMeshes) m.castShadow = true;
  carWheelLeftInst.castShadow = carWheelLeftInst.receiveShadow = true;
  carWheelRightInst.castShadow = carWheelRightInst.receiveShadow = true;

  group.add(
    ...bodyMeshes,
    carWheelLeftInst,
    carWheelRightInst,
    sparkInst,
    ...policeLightbarMeshes
  );

  // =========================================================================
  // 2. CITY BUSES
  // =========================================================================
  const busBodyGeo = buildLoftedBusBodyGeometry();
  // Per-instance lamp & variant state the bus's materials read: brake, left (+x) & right (-x) turn, variant + 1 (livery & route)
  const busStates = new THREE.InstancedBufferAttribute(new Float32Array(NUM_BUSES * 4), 4);
  busBodyGeo.setAttribute('busState', busStates);
  // Destination signs above the windshield, by the front door & on the upper-right rear cap
  const busHeaderGeo = buildBusSignGeometry();
  busHeaderGeo.setAttribute('busState', busStates);

  const busBodyMat = createLoftedBusMaterial();
  const busDestMat = createBusSignMaterial();

  const busWheelMat = createBusWheelMaterial();
  const busBodyInst = new THREE.InstancedMesh(busBodyGeo, busBodyMat, NUM_BUSES);
  const busHeaderInst = new THREE.InstancedMesh(busHeaderGeo, busDestMat, NUM_BUSES);
  const busWheelLeftInst = new THREE.InstancedMesh(buildBusWheelGeo(-1), busWheelMat, NUM_BUSES * 2);
  const busWheelRightInst = new THREE.InstancedMesh(buildBusWheelGeo(1), busWheelMat, NUM_BUSES * 2);
  const busShadowInst = new THREE.InstancedMesh(unitPlane, contactShadowMat, NUM_BUSES);
  busShadowInst.renderOrder = 998;

  busBodyInst.castShadow = busBodyInst.receiveShadow = true;
  busWheelLeftInst.castShadow = busWheelLeftInst.receiveShadow = true;
  busWheelRightInst.castShadow = busWheelRightInst.receiveShadow = true;

  const buses = [];
  for (let i = 0; i < NUM_BUSES; i++) {
    const b = createVehicle(true, 6.1, 1.3, 3.6, BUS_DRIVER, 0.85 + (i % 3) * 0.06);
    Object.assign(b, { variant: i, halfL: 5.72, mass: 12000 });
    buses.push(b);
  }
  const vehicles = [...cars, ...buses];
  group.add(busBodyInst, busHeaderInst, busWheelLeftInst, busWheelRightInst);

  // =========================================================================
  // 3. PEDESTRIAN SYSTEM
  // =========================================================================
  const player = { active: false, entity: null, x: 0, y: 0, z: 0, vx: 0, vz: 0, fx: 0, fz: 1, heading: 0, yawRate: 0,
    still: 0, halfW: 0.86, halfL: 2.18 }; // still: s it has stood
  const playerBelow = { ...player }; // for the people, who only walk on the ground: not there while on a flyover
  const nearEdges = [];
  const nearCrossings = [];
  // The vehicles around the focus as the people they knock down see them (ragdoll.js): the player's taxi and traffic,
  // with their bodies' shapes (from their meshes, made when first needed)
  const movers = [];
  const moverPool = [];
  const MOVER_RADIUS = 80;
  const shapes = {};
  function shapeOf(kind) {
    if (!shapes[kind]) {
      const bus = kind === 'bus';
      const spec = bus ? BUS_SPEC : BODY_SPECS[kind];
      const tyre = bus ? 0.16 : 0.12;
      shapes[kind] = vehicleShape(bus ? busBodyGeo : bodies[kind].near.geometry, {
        wheels: [[spec.wheelX, spec.wheelZ, spec.wheelRadius, tyre], [spec.wheelX, -spec.wheelZ, spec.wheelRadius, tyre]]
      });
    }
    return shapes[kind];
  }
  let playerMover = null;
  function gatherMovers(dt, playerEntity, activeMode) {
    let n = 0;
    const take = () => {
      const m = moverPool[n] || (moverPool[n] = createMover());
      n++;
      m.jx = m.jy = m.jz = 0;
      m.wheelHits = 0;
      m.dt = dt;
      return m;
    };
    playerMover = null;
    if (playerBelow.active && activeMode === 'car' && playerEntity.chassisPivot) {
      const m = playerMover = take();
      const chassis = playerEntity.chassisPivot;
      m.x = player.x; m.z = player.z; m.y = playerEntity.position.y + chassis.position.y;
      m.heading = playerEntity.heading || 0;
      m.vx = player.vx; m.vz = player.vz;
      m.yawRate = playerEntity.angularVel || 0;
      m.pitch = chassis.rotation.x; m.roll = chassis.rotation.z;
      m.shape = shapeOf('taxi');
      m.mass = 1700;
      m.ref = playerEntity;
      m.knocks = true;
    }
    for (const v of vehicles) {
      if (!v.edge || v.y > LEVEL || Math.abs(v.x - focusX) > MOVER_RADIUS || Math.abs(v.z - focusZ) > MOVER_RADIUS) continue;
      const m = take();
      const heading = v.yaw + v.yawOffset;
      m.x = v.x; m.z = v.z; m.y = v.y;
      m.heading = heading;
      m.vx = Math.sin(heading) * v.speed + v.vx;
      m.vz = Math.cos(heading) * v.speed + v.vz;
      m.yawRate = v.yawRate + v.yawVel;
      m.pitch = v.bus ? 0 : v.pitch + v.tilt; m.roll = v.bus ? 0 : v.roll;
      m.shape = shapeOf(v.bus ? 'bus' : v.bodyType);
      m.mass = v.mass ?? 1600;
      m.ref = v;
      m.knocks = v.speed > 3; // drivers stop for people in their way: only one swerving (or careering) runs into them
    }
    movers.length = n;
    for (let i = 0; i < n; i++) movers[i] = moverPool[i];
  }

  // The people the player's taxi knocks down (or drives over) push back on it: it slows, and the chassis dips and bumps
  function feelFallen(playerEntity) {
    const m = playerMover;
    if (!m || m.ref !== playerEntity) return;
    const sin = Math.sin(m.heading), cos = Math.cos(m.heading);
    const along = (m.jx * sin + m.jz * cos) / m.mass;
    const across = (m.jx * cos - m.jz * sin) / m.mass;
    if (along || across || m.jy) {
      playerEntity.speed += along;
      playerEntity.vx = (playerEntity.vx || 0) + cos * across;
      playerEntity.vz = (playerEntity.vz || 0) - sin * across;
      playerEntity.pitchVel = (playerEntity.pitchVel || 0) + clamp(along * 0.8, -1.2, 1.2);
      playerEntity.heaveVel = (playerEntity.heaveVel || 0) + clamp((m.jy / m.mass) * 2, -0.6, 0.6);
    }
    if (m.wheelHits) {
      const speed = Math.abs(playerEntity.speed || 0);
      playerEntity.heaveVel = (playerEntity.heaveVel || 0) + Math.min(0.5, 0.06 * speed) * (0.6 + Math.random() * 0.4);
      playerEntity.rollVel = (playerEntity.rollVel || 0) + (Math.random() - 0.5) * Math.min(0.6, 0.08 * speed);
    }
  }

  const pedestrianSystem = createPedestrianSystem(network, {
    player: playerBelow, nearCrossings, mayCross, walkOn, visible, nearView, movers
  });
  pedestrianSystem.setHitListener((p, m) => {
    const speed = Math.hypot(m.vx, m.vz);
    const dx = p.x - m.x, dz = p.z - m.z, d = Math.hypot(dx, dz) || 1;
    reportCollision(m.ref, p, p.x, (p.y || 0) + 0.9, p.z, dx / d, dz / d, speed, 'pedestrian');
  });
  group.add(...pedestrianSystem.meshes);

  // Add vehicle contact shadows last + pre-allocated Clustered SpotLight / PointLight pools
  group.add(carShadowInst, busShadowInst);

  const HEADLIGHT_POOL_SIZE = 96;
  const POLICE_LIGHT_POOL_SIZE = 6;
  const MAX_LIGHT_DIST = 115;
  const MAX_LIGHT_DIST_SQ = MAX_LIGHT_DIST * MAX_LIGHT_DIST;

  const trafficLightsGroup = new THREE.Group();
  trafficLightsGroup.name = 'TrafficClusteredLights';
  group.add(trafficLightsGroup);

  const headlightPool = createHeadlightPool(trafficLightsGroup, HEADLIGHT_POOL_SIZE);

  const policeLightPool = [];
  for (let i = 0; i < POLICE_LIGHT_POOL_SIZE; i++) {
    const pt = new THREE.PointLight(0xff1828, 0, 12.0, 1.25);
    pt.position.set(0, -1000, 0);
    trafficLightsGroup.add(pt);
    policeLightPool.push(pt);
  }

  // Nothing shows until it has been placed
  const carInstances = [...bodyMeshes, carWheelLeftInst, carWheelRightInst, ...policeLightbarMeshes, carShadowInst];
  const busInstances = [busBodyInst, busHeaderInst, busWheelLeftInst, busWheelRightInst, busShadowInst];
  for (const inst of [...carInstances, ...busInstances, sparkInst]) {
    inst.frustumCulled = false;
    for (let i = 0; i < inst.count; i++) inst.setMatrixAt(i, zero);
  }

  scene.add(group);

  // =========================================================================
  // 4. WHO IS WHERE: LANE OCCUPANCY, INTERSECTIONS, VIEW, PLAYER
  // =========================================================================
  let clock = 0;
  let avePhase = 'green';
  let stPhase = 'red';
  let aveWalk = true;
  let stWalk = false;
  const phaseOf = (e) => (e.axisIndex === 0 ? avePhase : stPhase);
  let focusX = 0;
  let focusZ = 0;

  // Lane lists hold pooled { v, s } entries sorted by position s along the lane, rebuilt every frame
  const pool = [];
  let poolUsed = 0;
  const filled = [];
  function occupy(list, v, s) {
    let o = pool[poolUsed++];
    if (!o) pool.push((o = { v: null, s: 0 }));
    o.v = v;
    o.s = s;
    if (!list.length) filled.push(list);
    list.push(o);
    for (let k = list.length - 1; k > 0 && list[k - 1].s > s; k--) {
      list[k] = list[k - 1];
      list[k - 1] = o;
    }
  }

  // Half way through a lane change a vehicle still occupies the lane it is leaving (-1 left, 1 right)
  function straddle(v) {
    if (v.conn) return 0;
    if (v.dl > 0.5 && v.lane + 1 < v.edge.lanes.length) return 1;
    if (v.dl < -0.5 && v.lane > 0) return -1;
    return 0;
  }

  // A vehicle crossing a junction along v.way, or committed to, holds that way against others whose ways meet it and
  // against people on the crossings it passes, and its place in the lane it heads for. What it raises is reset next
  // frame for just the junctions and crossings touched (a few hundred out of thousands)
  const usedNodes = [];
  const usedCrossings = [];
  function takeCrossing(c) {
    if (!c) return;
    if (!c.vehicles++) usedCrossings.push(c);
  }
  function claim(v) {
    if (v.claimed) return;
    v.claimed = true;
    const e = v.edge;
    if (!e.to.users.length) usedNodes.push(e.to);
    e.to.users.push(v);
    if (!v.conn || v.cs < v.half + 3.5) takeCrossing(e.crossIn); // until its tail is past the crossing on its way in
    if (!v.yielding) takeCrossing(v.way.move.to.crossOut); // ...and, unless still waiting inside to turn, the one on its way out
    occupy(v.way.move.to.occ[v.out], v, along(v) - v.way.len);
  }

  // Where v is along its way across the junction (m from the stop line; less than 0 before it)
  const along = (v) => (v.conn ? v.cs : v.s - v.edge.len);

  // Done waiting inside: on over the crossing on its way out
  function cross(v) {
    takeCrossing(v.move.to.crossOut);
    v.yielding = false;
  }

  function buildOccupancy() {
    for (const list of filled) list.length = 0;
    filled.length = 0;
    poolUsed = 0;
    for (const n of usedNodes) n.users.length = 0;
    usedNodes.length = 0;
    for (const c of usedCrossings) c.vehicles = 0;
    usedCrossings.length = 0;
    for (const v of vehicles) v.claimed = false;
    for (const v of vehicles) {
      const e = v.edge;
      if (!e) continue;
      if (!v.conn) {
        occupy(e.occ[v.lane], v, v.s);
        const side = straddle(v);
        if (side) occupy(e.occ[v.lane + side], v, v.s);
        if (v.commit === e.to) claim(v);
        if (v.s < v.half) takeCrossing(e.crossOut); // its tail still over the crossing behind it
      } else {
        claim(v);
        occupy(e.occ[v.lane], v, e.len + v.cs); // until it is out of the junction, still ahead of those behind it
      }
    }
  }

  // The camera's view, for drawing and protecting nearby spawn locations
  const frustum = new THREE.Frustum();
  const viewProjection = new THREE.Matrix4();
  let hasView = false;
  let camX = 0;
  let camY = 10;
  let camZ = 0;
  let camFwdX = 0;
  let camFwdZ = 1;
  let camLift = 0; // how far the hills lift the camera (js/terrain.js)
  function updateView(camera, followed = null) {
    hasView = !!camera;
    if (!camera) return;
    camLift = liftOfView(camera.position, followed);
    camera.updateMatrixWorld();
    camX = camera.position.x;
    camY = camera.position.y;
    camZ = camera.position.z;
    const me = camera.matrixWorld.elements;
    camFwdX = -me[8];
    camFwdZ = -me[10];
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection);
  }
  // Could the camera see a sphere of radius r around ground point (x, z), or `y` metres above it? Side planes only: the near
  // and far planes depend on depth conventions, and the side planes alone already rule out everything behind the camera.
  function visible(x, z, r, y = 0) {
    if (!hasView) return false;
    const hill = terrainHeight(x, z) - camLift; // (what is seen is seen on the hills)
    for (let k = 0; k < 4; k++) {
      const { normal, constant } = frustum.planes[k];
      if (normal.x * x + normal.y * (1 + y + hill) + normal.z * z + constant < -r) return false;
    }
    return true;
  }

  function nearView(x, z, radius, distance, y = 0) {
    return hasView && Math.hypot(x - camX, camY - y, z - camZ) < distance && visible(x, z, radius, y);
  }

  // Edges and crossings around the focus, to place vehicles and pedestrians on. Vehicles are spread by the lanes' length
  // and by how busy that kind of road is: `shares` adds the edges' shares up, one after the other
  const BUSY = [1, 1, 1, 0.9, 0.7, 0.45, 0.3, 0.15];
  const SPACING = 36; // m of lane per vehicle at most, on average, where traffic is densest
  let nearX = Infinity;
  let nearZ = Infinity;
  const shares = [];
  let wanted = 0; // vehicles the roads around have room for
  const around = (r) => Math.hypot(Math.max(r.minX - focusX, 0, focusX - r.maxX), Math.max(r.minZ - focusZ, 0, focusZ - r.maxZ)) < NEAR_RADIUS;
  function refreshNear() {
    if (Math.hypot(focusX - nearX, focusZ - nearZ) < 40) return;
    nearX = focusX;
    nearZ = focusZ;
    nearEdges.length = nearCrossings.length = shares.length = 0;
    let total = 0;
    for (const e of edges) {
      if (!around(e)) continue;
      nearEdges.push(e);
      shares.push(total += Math.min(e.len, 2 * NEAR_RADIUS) * e.lanes.length * (BUSY[e.rank] ?? 0.3));
    }
    for (const c of network.crossings) {
      if (Math.hypot(c.ax - focusX, c.az - focusZ) < NEAR_RADIUS) nearCrossings.push(c);
    }
    wanted = total / SPACING;
  }

  // Where the player is relative to v: metres ahead, metres to the right, how fast it moves v's way
  function relateToPlayer(v) {
    v.pAhead = Infinity;
    if (!player.active || !together(v, player)) return;
    const dx = player.x - v.x;
    const dz = player.z - v.z;
    if (Math.abs(dx) > LOOKAHEAD + 10 || Math.abs(dz) > LOOKAHEAD + 10) return;
    const fx = Math.sin(v.yaw);
    const fz = Math.cos(v.yaw);
    v.pAhead = dx * fx + dz * fz;
    v.pRight = dz * fx - dx * fz;
    v.pSpeed = Math.max(0, player.vx * fx + player.vz * fz);
    // how far the player reaches along and across v's way, as it is turned
    const c = Math.abs(player.fx * fx + player.fz * fz), s = Math.abs(player.fz * fx - player.fx * fz);
    v.pLong = player.halfL * c + player.halfW * s;
    v.pWide = player.halfL * s + player.halfW * c;
  }

  // Gap to anyone knocked down (lying, getting up or walking back to the sidewalk) ahead in v's way
  function fallenGap(v) {
    const list = pedestrianSystem.fallen;
    let gap = Infinity;
    if (!list.length || v.y > LEVEL) return gap; // (nobody walks on the flyovers)
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    for (let i = 0; i < list.length; i++) {
      const dx = list[i].x - v.x, dz = list[i].z - v.z;
      const ahead = dx * fx + dz * fz;
      if (ahead < 0 || ahead > LOOKAHEAD) continue;
      if (Math.abs(dz * fx - dx * fz) > v.halfWidth + 1.1) continue;
      gap = Math.min(gap, ahead - v.half - 1.1);
    }
    return gap;
  }

  // Gap to the player if it is ahead in the lane whose centre is `off` metres to the right of v
  function playerGap(v, off) {
    if (v.pAhead < 0 || v.pAhead > LOOKAHEAD) return Infinity;
    if (Math.abs(v.pRight - off) > v.halfWidth + v.pWide + 0.4) return Infinity;
    return v.pAhead - v.half - v.pLong;
  }

  // Close by a player standing still, a vehicle at walking pace has nothing to dodge: it looks whether its body would
  // clear the player's all along its way, and if so edges past (v.past), else it stands. With the player ahead in its
  // way it waits for STANDOFF s before it does, and then keeps to a side of its lane if it takes that
  function edgePast(v) {
    v.slow = player.active && together(v, player) && player.still > 1 && v.speed < 2;
    const near = v.slow && Math.abs(v.pAhead) < v.half + v.pLong + 4
      && (v.past || Math.abs(v.pRight) < v.halfWidth + v.pWide + AVOID_MARGIN + 0.1);
    const from = v.past ? v.evade : 0;
    let aside;
    if (near) {
      const gap = playerGap(v, 0);
      const waited = v.wait > STANDOFF;
      // (back in its lane or, if that would swing its side into the player, straight on as far off it as it is)
      if (v.past || waited || !(gap > 0 && gap < LOOKAHEAD)) aside = [from, v.dl].find((o) => passes(v, o));
      if (aside === undefined && (v.past || waited)) {
        aside = EDGE_ASIDE.find((o) => passes(v, o) && clearTo(v, o, 0.7) && clearTo(v, o, 2));
      }
    }
    if (near || v.past) {
      calm(v);
      v.evade = aside || 0;
    }
    v.near = near;
    v.past = aside !== undefined;
  }

  // Would v clear the standing player on the next `reach` metres of its path, going over to `aside` metres right of it?
  // (Closer to it than `spare` already, it may go where it gets no closer still.)
  function passes(v, aside, reach = 2 * (v.half + player.halfL) + 1) {
    const a = contactA, b = contactB;
    b.x = player.x; b.z = player.z; b.sin = player.fx; b.cos = player.fz;
    const spare = v.past ? 0.06 : v.wait > STANDOFF ? 0.1 : 0.2; // (less once it has stood for a while)
    b.halfW = player.halfW + spare; b.halfL = player.halfL + spare;
    a.halfW = v.halfWidth; a.halfL = v.half;
    a.x = v.x; a.z = v.z; a.sin = Math.sin(v.yaw); a.cos = Math.cos(v.yaw);
    const now = vehicleContact(a, b, vehicleHit) ? vehicleHit.depth + 0.01 : 0;
    let off = v.dl, lean = Math.tan(clamp(v.nose, -0.6, 0.6)); // m right of its path, and how fast that grows per metre
    for (let d = 0.5; d < reach; d += 0.5) {
      previewPoint(v, (v.conn ? v.cs : v.s) + d, bendA);
      // (it goes over as it goes along, its wheels turning it round a circle of about 5 m at most)
      lean += clamp(clamp(0.6 * (aside - off), -0.4, 0.4) - lean, -0.1, 0.1);
      off += lean * 0.5;
      const yaw = Math.atan2(bendA.dx - bendA.dz * lean, bendA.dz + bendA.dx * lean);
      a.x = bendA.x - bendA.dz * off; a.z = bendA.z + bendA.dx * off;
      a.sin = Math.sin(yaw); a.cos = Math.cos(yaw);
      if (vehicleContact(a, b, vehicleHit) && vehicleHit.depth > now) return false;
    }
    return true;
  }

  // Is the player on curve c across the junction, or will it be within 2 s, other than going v's way? A player standing
  // there for good is no reason to wait if v can get past
  function playerOn(v, c) {
    if (!player.active || !together(v, player) || Math.hypot(player.x - v.x, player.z - v.z) > c.len + 25) return false;
    if (player.still > STANDOFF) return !passes(v, 0, c.len) && !EDGE_ASIDE.some((o) => passes(v, o, c.len));
    const speed = Math.hypot(player.vx, player.vz);
    const clear = (v.halfWidth + player.halfW + 0.5) ** 2, reach = player.halfL - player.halfW;
    for (let t = 0; t <= (speed < 0.3 ? 0 : 2); t += 0.5) {
      predictPlayer(t, course);
      for (let s = 0; s < c.len; s += 1.5) {
        curvePoint(c, s, bendA);
        const x = bendA.x - course.x, z = bendA.z - course.z;
        if (speed > 1 && course.fx * bendA.dx + course.fz * bendA.dz > 0.7) continue; // (someone to follow)
        const along = clamp(x * course.fx + z * course.fz, -reach, reach);
        if ((x - course.fx * along) ** 2 + (z - course.fz * along) ** 2 < clear) return true;
      }
    }
    return false;
  }

  // =========================================================================
  // 5. DRIVING
  // =========================================================================
  // The lane nearest to `lane` that move m can be made from (m.out[i] is the lane lane i leads to, or -1)
  function nearestLane(m, lane) {
    let best = -1;
    for (let i = 0; i < m.out.length; i++) {
      if (m.out[i] >= 0 && (best < 0 || Math.abs(i - lane) < Math.abs(best - lane))) best = i;
    }
    return best;
  }

  // First vehicle ahead of position s in a lane list
  function ahead(list, s, v) {
    for (const o of list) if (o.s > s && o.v !== v) return o;
    return null;
  }

  // The front-most vehicle still approaching the end of a lane: not crossing at its end yet, though maybe still coming
  // out of the intersection at its start (at s < 0)
  function leadOf(list) {
    for (let k = list.length - 1; k >= 0; k--) if (!list[k].v.conn || list[k].s < 0) return list[k];
    return null;
  }

  // Intelligent Driver Model: acceleration on a free road, and the braking term for an obstacle `gap` metres
  // (bumper to bumper) ahead moving at `speed`
  const freeAcc = (v) => Math.max(-v.driver.b, v.driver.a * (1 - (v.speed / v.v0) ** 4));
  function brake(v, gap, speed, s0 = v.driver.s0, T = v.driver.T) {
    const { a, b } = v.driver;
    const desired = s0 + Math.max(0, v.speed * T + (v.speed * (v.speed - speed)) / (2 * Math.sqrt(a * b)));
    return -a * (desired / Math.max(gap, 0.1)) ** 2;
  }
  // ...and for a line d metres ahead to stop s0 short of: no time gap to keep to a line
  const stopAt = (v, d, s0 = 1) => brake(v, d, 0, s0, 0);

  // Braking for the vehicle ahead of position s in a lane list (`across`: of the lane v's way across the junction leads
  // to); remembers the nearest one
  function follow(v, list, s, across = false) {
    const o = ahead(list, s, v);
    if (!o) return 0;
    let gap = o.s - o.v.half - s - v.half;
    if (gap > LOOKAHEAD) return 0;
    if (across && (o.v.edge !== v.edge || o.v.lane !== v.lane)) {
      // both heading for that lane across a junction from different ones: nothing to fear before their ways meet
      const k = v.way && conflicts(v.way).find((q) => q.c === o.v.way);
      if (k) gap = Math.max(gap, k.from - along(v) - v.half);
    }
    if (gap < v.gap) {
      v.gap = gap;
      v.leaderSpeed = o.v.speed;
    }
    return brake(v, gap, o.v.speed);
  }

  // Can v, d metres before a line, still stop at it braking no harder than its driver comfortably does?
  const canStopBefore = (v, d) => freeAcc(v) + stopAt(v, d) > -v.driver.b;

  // Braking for the end of edge f, `d` metres ahead, before v is on it: for a red (or an amber with room to stop), or, if
  // f is short, for people crossing there or just behind that junction (once on f it would be late for them)
  function signalAhead(v, f, d, j) {
    if (d > 0 && f.len < 24 && !f.signal && !f.exit) {
      const m = v.then && v.then.edge === f ? v.then.move : f.moves[0], out = m.out[j];
      if (pedestrianOn(f.crossIn, f.inAt[j], 0, timeTo(v, d + 3.5 + 2 * v.half), true)
        || (out >= 0 && pedestrianOn(m.to.crossOut, m.to.outAt[out], 0,
          timeTo(v, d + connector(f, j, m.to, out).len + 2 * v.half), true))) return stopAt(v, d);
    }
    if (v.isPolice || !f.signal || d > LOOKAHEAD) return 0;
    const phase = phaseOf(f);
    if (phase === 'green' || (phase === 'amber' && !canStopBefore(v, d))) return 0;
    return stopAt(v, d);
  }

  // Mostly straight on, sometimes a turn, seldom back the way it came (buses keep to wide roads). Routes don't follow
  // the camera; distant vehicles are recycled instead. With `fromLane`, only moves the current lane allows.
  const weights = [];
  function chooseMove(v, fromLane, e = v.edge, lane = v.lane, toGo = e.len - v.s) {
    let total = 0;
    for (let k = 0; k < e.moves.length; k++) {
      const m = e.moves[k];
      let w = m.turn === 'S' ? (v.bus ? 8 : 3) : m.turn === 'U' ? 0.12 : 1;
      w *= 0.2 + (BUSY[m.to.rank] ?? 0.3);
      if (v.bus && m.turn !== 'S' && m.to.lanes.length < 2) w *= 0.05;
      if (fromLane) {
        if (m.out[lane] < 0) w = 0;
      } else if (Math.abs(nearestLane(m, lane) - lane) * 22 > toGo) {
        w *= 0.02; // too little road left to change lanes for it
      }
      weights[k] = w;
      total += w;
    }
    let r = Math.random() * total;
    let pick = null;
    for (let k = 0; k < e.moves.length; k++) {
      if (weights[k] <= 0) continue;
      pick = e.moves[k];
      r -= weights[k];
      if (r < 0) break;
    }
    // No move from this lane (a lane the road graph couldn't lead anywhere): take any move, changing lanes for it
    if (!pick && fromLane) return chooseMove(v, false, e, lane, toGo);
    return pick || e.moves[0] || null;
  }

  // Seconds v takes to cover dist metres from now, speeding up from rest if it has to
  const timeTo = (v, dist) => (dist <= 0 ? 0 : dist / Math.max(v.speed, Math.sqrt((v.driver.a * dist) / 2), 0.1));

  // Which of two ways across a junction goes first where neither is held by a light: the main road's, then going
  // straight on before turning, right before left (< 0: a does)
  const TURNS = { S: 0, R: 1, L: 2, U: 3 };
  const order = (a, b) => a.edge.priority - b.edge.priority || TURNS[a.move.turn] - TURNS[b.move.turn];
  // s at a line (a cycle of the lights more at those) after which anyone who can stop comfortably lets a driver out
  const PATIENCE = 20;
  const KEPT = 5; // s kept from going by those already crossing its way after which nobody else goes ahead of it
  const JAMMED = 75; // s standing after which a vehicle out of sight is taken off the road (see update)
  const presses = (v) => v.edge.to.ring < 0 && v.wait > (v.edge.signal ? PATIENCE + SIGNAL_TIMING.cycle : PATIENCE);

  // Does u, du metres before its line, let v out, who has lost patience? If it is standing there itself, whoever has been
  // for longer goes first.
  const yields = (v, u, du) => (u.speed < 0.5 ? v.wait > u.wait : canStopBefore(u, du));

  // Does v, d metres before its line, go before u, du metres before its own? Of two with the same right of way, whoever
  // has been standing at the line longer, else is nearer to it.
  function goesFirst(v, c, d, u, o, du) {
    const pressing = presses(v);
    if (pressing !== presses(u)) return pressing ? yields(v, u, du) : !yields(u, v, d);
    const first = pressing ? 0 : order(c, o); // (both waiting for that long, they take turns, whichever road they are on)
    if (first) return first < 0;
    const turn = (w, dist) => (w.speed < 0.5 && dist < 3 ? 1000 + w.wait : -dist);
    return turn(v, d) - turn(u, du) > 0 || (turn(v, d) === turn(u, du) && v.blinkPhase < u.blinkPhase);
  }

  // The next vehicle still to pick its moment to cross from lane `lane` of edge a, as a list entry, and how far its
  // front is from the line there; on a short edge also one about to come onto it
  const comer = { v: null, d: 0 };
  function nextOf(a, lane) {
    comer.v = null;
    const list = a.occ[lane];
    for (let k = list.length - 1; k >= 0; k--) {
      const u = list[k].v;
      if (u.claimed && u.edge === a) continue;
      comer.v = u;
      comer.d = a.len - list[k].s - u.half;
      return comer;
    }
    if (a.len > 24) return comer;
    for (const b of a.from.in) {
      if (a.ring >= 0 && b.ring < 0) continue;
      const m = b.moves.find((q) => q.to === a);
      if (!m) continue;
      for (let i = 0; i < b.lanes.length; i++) {
        if (m.out[i] !== lane) continue;
        const o = leadOf(b.occ[i]);
        if (!o || o.v.claimed || (o.v.edge === b && o.v.move && o.v.move.to !== a)) continue;
        const d = b.len - o.s - o.v.half + connector(b, i, a, lane).len + a.len;
        if (comer.v && comer.d < d) continue;
        comer.v = o.v;
        comer.d = d;
      }
    }
    return comer;
  }

  // Must v, `at` metres along way c (its middle; less than 0 before the line), let someone else pass first, where
  // their ways meet no further on than `until`: anyone on their way across it now, unless one of the two is out of the
  // way in good time, and those coming who go first. Notes in v.held whether it is kept by someone already there.
  function mustYield(v, c, at, until = Infinity) {
    const d = -at - v.half;
    const running = v.edge.signal && phaseOf(v.edge) !== 'green' && !v.conn; // police at a red: everyone goes first
    const margin = v.wait > 8 ? 0.6 : 1.5;
    let coming = false;
    for (const k of conflicts(c)) {
      if (k.to < at - v.half || k.from > until || (v.conn && k.from < at + v.half - 0.3)) continue; // past it, or on it already
      const o = k.c, a = o.edge;
      const tIn = timeTo(v, k.from - v.half - at), tOut = timeTo(v, k.to + v.half - at);
      for (const u of v.edge.to.users) {
        if (u === v || u.way !== o) continue;
        const ut = along(u);
        if (ut - u.half > k.otherTo) continue;
        if (v.conn && v.wait > 4 && u.wait > 2 && ut + u.half < k.otherFrom) continue; // (kept from going on itself)
        if (k.merges) {
          // whoever is nearer the lane they both head for goes first, the other falls in behind it, if there is room to
          const lead = o.len - ut - (c.len - at) - v.half - u.half, closing = Math.max(0, u.speed - v.speed);
          if (lead < -2 * (v.half + u.half) - 1 || lead > 1 + closing * (0.5 + closing / 5) || (v.conn && lead > -v.half - u.half)) continue;
        } else {
          if (u.yielding && u.yieldAt + u.half <= k.otherFrom) continue; // it waits short of v's way
          if (u.speed > 1 && timeTo(u, k.otherTo + u.half - ut) + 0.4 < tIn) continue;
        }
        if (tOut + 1 < timeTo(u, k.otherFrom - u.half - ut)) continue;
        if (v.kept < clock - 0.5) v.keptSince = clock;
        v.held = v.kept = clock;
        return true;
      }
      if (coming || a === v.edge) continue; // (lanes of one road merging: see mergingAhead)
      const red = a.signal && phaseOf(a) === 'red';
      const next = nextOf(a, k.c.lane), u = next.v;
      if (!u || u === v || (red && !u.isPolice)) continue;
      if (u.edge === a && (!u.move || u.move !== o.move || u.move.out[u.lane] !== o.out)) continue;
      // it can't go now anyway (but kept by one vehicle after another passing through, it would never get to)
      if (u.held > clock - 0.3 && u.speed < 3 && !(u.kept > clock - 0.3 && u.kept - u.keptSince > KEPT)) continue;
      if (!running && (red || goesFirst(v, c, d, u, o, next.d))) continue;
      const tu = timeTo(u, next.d + k.otherFrom);
      const waits = presses(u) && next.d < 3; // (standing there for so long, it gets more than the gaps it can't use)
      if (!waits && tOut + margin + (k.merges ? Math.max(0, u.speed - v.speed) * 0.4 : 0) < tu) continue;
      coming = true;
    }
    return coming;
  }

  // Where v can wait inside a junction with lights for a gap or for people on its way out: short of the ways of all who
  // go first on the same green, and of the crossing it leaves over (its middle, m along way c; -1: nowhere)
  function waitingPoint(v, c) {
    if (c.hold === undefined) {
      c.hold = c.len - 3.8;
      for (const k of conflicts(c)) {
        const a = k.c.edge;
        if (a !== c.edge && a.signal && a.axisIndex === c.edge.axisIndex && order(c, k.c) >= 0) c.hold = Math.min(c.hold, k.from - 0.4);
      }
    }
    const at = c.hold - v.half;
    return at > 4 ? at : -1;
  }

  // Do people crossing the road at c have the WALK? Over the main road with the other road's traffic, and the other
  // way round. (Without lights they look for a gap, see mayCross.)
  function walkOn(c) {
    return !c.signal || (c.axisIndex === 0 ? stWalk : aveWalk);
  }

  // May p step off the kerb onto its crossing? With lights, on the WALK (early in the parallel traffic's green, so red
  // for the traffic arriving over it), once no vehicle is crossing it or committed to, and none is too close to stop.
  // On a marked crossing without lights, traffic stops for people waiting; elsewhere they wait for a gap in it, or, if
  // none comes, until whoever is next could stop.
  function mayCross(p) {
    const c = p.node;
    if (!walkOn(c) || c.vehicles > 0) return false;
    for (const l of c.lanes) {
      if (!l.into) {
        // from across the junction: whoever could no longer stop before that
        for (const e of l.edge.from.in) {
          const m = e.moves.find((q) => q.to === l.edge);
          if (!m) continue;
          for (let i = 0; i < e.lanes.length; i++) {
            if (m.out[i] !== l.lane) continue;
            const next = nextOf(e, i);
            if (next.v && next.d < LOOKAHEAD && next.v.speed >= 0.5 && !canStopBefore(next.v, next.d)
              && (next.v.edge !== e || next.v.move?.to === l.edge)) return false;
          }
        }
        continue;
      }
      const next = nextOf(l.edge, l.lane);
      if (!next.v) continue;
      const u = next.v;
      if (c.marked || p.waited > PATIENCE) {
        // (standing right at the line, it may read as a hair past it)
        if (next.d < -0.1 || (u.speed >= 0.5 && !canStopBefore(u, next.d))) return false;
      } else {
        const toGo = Math.abs(l.at - p.coord);
        if (timeTo(u, next.d) < (toGo + 2.5) / p.speed + 1 && timeTo(u, next.d + 2 * u.half + 3) > (toGo - 2.5) / p.speed - 0.5) return false;
      }
    }
    return true;
  }

  // Will anyone on crossing c be within reach of the lane meeting it at `coord` between t0 and t1 seconds from now?
  // Unless `onIt`, so is anyone waiting at the kerb to step off, however far away: they only wait for the vehicles
  // already holding the crossing (where nothing is marked, they wait for everyone). If those don't get off it, others
  // stop holding back for the people for a while, as they may be what keeps them there, and then do so again.
  function pedestrianOn(c, coord, t0, t1, onIt = false) {
    if (!c) return false;
    for (const p of c.walkers) {
      if (p.waiting && (onIt || !c.marked || !walkOn(c) || (c.vehicles > 0 && p.waited % 30 > 12))) continue;
      if ((p.dir > 0 ? p.coord - c.len : -p.coord) > 0) continue; // across, and up on the sidewalk again
      const toGo = (coord - p.coord) * p.dir; // metres p still has to walk to get there
      const avoiding = clock < p.avoidUntil;
      // Runners may enter a lane sooner, then slow or stop before clearing it.
      const fast = Math.max(p.speed, p.v, avoiding ? p.avoidSpeed : 0);
      const slow = Math.max(0.1, avoiding ? Math.min(p.speed, p.v, p.avoidSpeed) : p.speed);
      if (p.waiting || ((toGo + 2.6) / slow > t0 && (toGo - 2.6) / fast < t1)) return true;
    }
    return false;
  }

  // ...on the crossing v leaves the junction over, while v, its front bumper d metres before it, passes? Once v holds
  // that crossing (it isn't waiting inside to turn), people at the kerb wait for it.
  const pedsOut = (v, d) => d > 0 && pedestrianOn(v.move.to.crossOut, v.move.to.outAt[v.out],
    timeTo(v, d), timeTo(v, d + 3 + 2 * v.half), !v.yielding);

  // Must v, pulled into the junction to turn, wait there: for people crossing its way out (`peds`) or for the traffic
  // it lets pass?
  const holdsOn = (v, peds) => peds || mustYield(v, v.way, along(v));

  // Of two vehicles on the same road headed for the same lane, the one whose front is nearer the line goes first (by
  // the front: a bus waiting at the line goes before the cars that pull up beside it)
  const precedence = (u, s) => s + u.half;

  // Would there be room for v in lane j of edge f if everyone headed there queued bumper to bumper behind its far
  // stop line? (An empty lane always has room, however short.) Vehicles take turns for it: whoever has waited longer
  // to go there from another side, or goes first from v's own road, counts as already in.
  function room(f, j, v) {
    let free = f.len - 1;
    for (const o of f.occ[j]) {
      if (o.v === v || o.s - o.v.half >= f.len) continue;
      const stays = f.priority > 0 || f.loop ? 1 : Math.max(0, 1 - o.v.speed / 6); // (rolling on, it makes room)
      free -= (2 * o.v.half + o.v.driver.s0) * stays;
    }
    for (const a of f.from.in) {
      for (const list of a.occ) {
        const o = leadOf(list);
        if (!o || o.v.claimed || !o.v.move || o.v.move.to !== f || o.v.move.out[o.v.lane] !== j) continue;
        if (a === v.edge ? precedence(o.v, o.s) > precedence(v, v.s) : o.v.wait > v.wait) free -= 2 * o.v.half + o.v.driver.s0;
      }
    }
    // (onto a loop of short streets only with room left behind it for those going round)
    const spare = f.loop && f.loop !== v.edge.loop ? 7 : 0;
    return free >= Math.min(2 * v.half + 0.5 + spare, f.len - 1);
  }

  // The lead of another of v's lanes that goes first into lane j of f: v falls in behind it. As an entry { v, s } of f's
  // lane: where it would be on f now.
  const merger = { v: null, s: 0 };
  function mergingAhead(v, f, j) {
    const e = v.edge;
    merger.v = null;
    for (let i = 0; i < e.lanes.length; i++) {
      const o = i === v.lane ? null : leadOf(e.occ[i]);
      if (!o || o.v === v || o.v.claimed || o.v.edge !== e || o.v.move.to !== f || precedence(o.v, o.s) <= precedence(v, v.s)) continue;
      if (o.v.move.out[i] !== j) continue;
      const s = o.s - e.len - connector(e, i, f, j).len;
      if (!merger.v || s < merger.s) {
        merger.v = o.v;
        merger.s = s;
      }
    }
    return merger.v ? merger : null;
  }

  // May v, its front bumper d metres before the stop line, enter the junction now? Sets its way across.
  // Once too close to stop, v is committed: it goes, and holds its way from then on.
  function mayEnter(v, d) {
    const e = v.edge;
    const n = e.to;
    const phase = e.signal ? phaseOf(e) : 'green';
    // Could it still stop? For a light that isn't green, also by crawling up to it, closer than it stops for lines
    const stoppable = canStopBefore(v, d) || (phase !== 'green' && v.speed * v.speed < 2 * v.driver.b * d);
    if (stoppable) v.commit = null; // could stop after all: decide afresh
    if (v.commit === n) return true;
    if (v.move.out[v.lane] < 0) {
      // missed the lane for the planned move: go wherever this lane goes instead
      if (d > 12) return false;
      v.move = chooseMove(v, true);
    }
    const m = v.move;
    const f = m.to;
    const j = m.out[v.lane];
    const held = () => {
      v.held = clock;
      return false;
    };
    if (!v.isPolice && (phase === 'red' || (phase === 'amber' && stoppable))) return held();
    const lead = ahead(e.occ[v.lane], v.s, v);
    if (lead && lead.v.yielding) return held(); // the vehicle ahead waits inside to turn: wait behind the line
    // At a signal, the first in line to turn pulls into the junction to wait there for a gap in the oncoming traffic or
    // for the people crossing the road it turns into (they walk on the same green). The light changing stops both for
    // it at the latest.
    const c = connector(e, v.lane, f, j);
    const at = -d - v.half;
    const wait = e.signal && phase === 'green' && m.turn !== 'S' && !lead ? waitingPoint(v, c) : -1; // < 0: no room inside to wait
    // nobody on the crossings while it passes over them, on the way in and on the way out, and, where its way meets
    // others', a free place to clear the junction to, taking turns with lanes merging into it
    if (pedestrianOn(e.crossIn, e.inAt[v.lane], 0, timeTo(v, d + 3.5 + 2 * v.half))) return held();
    if (wait < 0 && pedestrianOn(f.crossOut, f.outAt[j], timeTo(v, d + c.len - 4), timeTo(v, d + c.len + 2 * v.half))) return held();
    if (e.ring < 0 && f.ring < 0 && conflicts(c).length && !(room(f, j, v) && roomBeyond(f, j, v))) {
      if (v.wait > 8) v.move = elsewhere(v);
      return held();
    }
    if (e.ring < 0 && f.ring >= 0 && !ringRoom(f, j, v)) return held();
    if (playerOn(v, c)) return held();
    if (mustYield(v, c, at, wait < 0 ? Infinity : wait + v.half)) return false;
    if (mergingAhead(v, f, j)) return false;
    v.out = j;
    v.way = c;
    v.yielding = wait >= 0;
    v.yieldAt = wait;
    if (!stoppable) {
      v.commit = n;
      claim(v); // at once, so vehicles and pedestrians deciding later this frame know
    }
    return true;
  }

  // Where f is too short for v to wait on clear of the junction it comes from: will it get off it again at once? For
  // that, v decides here already which way it goes from there (v.then).
  function roomBeyond(f, j, v) {
    if (f.len > 2 * v.half + 3 || f.exit) return true;
    if (f.signal && !v.isPolice && phaseOf(f) !== 'green') return false;
    if (!v.then || v.then.edge !== f || v.then.lane !== j) v.then = { edge: f, lane: j, move: chooseMove(v, true, f, j, 0) };
    const m = v.then.move, k = m ? m.out[j] : -1;
    if (k < 0) return true;
    if (m.to.ring >= 0 ? ringRoom(m.to, k, v) : room(m.to, k, v)) return true;
    v.then = null; // (another way next time, maybe)
    return false;
  }

  // Stuck behind a full road: another way v's lane leads that has room, if any
  function elsewhere(v) {
    const open = v.edge.moves.filter((m) => m !== v.move && m.out[v.lane] >= 0 && m.to.ring < 0 && room(m.to, m.out[v.lane], v));
    return open[Math.floor(Math.random() * open.length)] || v.move;
  }

  // Is there room for v in lane j of the roundabout edge f belongs to? Filled up, nobody on it could get out past those
  // waiting to. Whoever has been waiting at another of its arms for long, and longer than v, counts as already on it:
  // else the busiest arm would take every place that comes free
  function ringRoom(f, j, v) {
    const { len, edges: round, arms } = rounds[f.ring];
    let taken = 0;
    for (const e of round) for (const o of e.occ[j] || []) if (o.v.edge === e || o.v.edge.ring !== f.ring) taken += 2 * o.v.half + o.v.driver.s0;
    for (const a of arms) {
      for (const list of a.occ) {
        const o = leadOf(list);
        if (o && o.v !== v && !o.v.claimed && o.v.edge === a && o.v.wait > PATIENCE && o.v.wait > v.wait) taken += 2 * o.v.half + o.v.driver.s0;
      }
    }
    return taken < len * 0.55;
  }

  // Overtake into an adjacent lane when it is clearly quicker (MOBIL), or work towards a lane the planned turn
  // can be made from; either only if neither v nor its new follower has to brake hard for it. Not while still
  // pulling out of an intersection or dodging the player, nor in the last 12 m before the next.
  function changeLanes(v) {
    const e = v.edge;
    if (v.conn || v.commit || v.panic) return;
    if (e.exit && e.len - v.s < 60) return;
    // (settled in its lane, along it, and no longer swinging round out of a turn)
    if (Math.abs(v.dl) > 0.5 || Math.abs(v.nose) > 0.08 || v.s < v.half || e.len - v.s - v.half < 12) return;
    let target = -1;
    if (!e.exit && v.move.out[v.lane] < 0) {
      const t = v.lane + Math.sign(nearestLane(v.move, v.lane) - v.lane);
      if (laneSafe(v, t, -4)) target = t;
    } else if (v.speed > 2) {
      let best = laneAcc(v, v.lane) + 0.6;
      for (let t = v.lane - 1; t <= v.lane + 1; t += 2) {
        if (t < 0 || t >= e.lanes.length || (!e.exit && v.move.out[t] < 0) || !laneSafe(v, t, -3)) continue;
        const acc = laneAcc(v, t);
        if (acc > best) {
          best = acc;
          target = t;
        }
      }
    }
    if (target < 0) return;
    v.dl += e.lanes[v.lane] - e.lanes[target]; // same spot, now measured from the new lane's centre
    v.lane = target;
    v.trail = null;
  }

  // Can v move into lane t leaving itself and its new follower at least bSafe (negative) acceleration?
  function laneSafe(v, t, bSafe) {
    let lead = null;
    let back = null;
    for (const o of v.edge.occ[t]) {
      if (o.v === v) continue;
      if (o.s > v.s) {
        lead = o;
        break;
      }
      back = o;
    }
    if (lead) {
      const gap = lead.s - lead.v.half - v.s - v.half;
      if (gap < 1.5 || freeAcc(v) + brake(v, gap, lead.v.speed) < bSafe) return false;
    }
    if (back) {
      const f = back.v;
      const gap = v.s - v.half - back.s - f.half;
      if (gap < 1.5 || freeAcc(f) + brake(f, gap, v.speed) < bSafe) return false;
    }
    const off = v.edge.lanes[t] - v.edge.lanes[v.lane] - v.dl;
    const reach = v.half + v.pLong + 6;
    return !(Math.abs(v.pRight - off) < v.halfWidth + v.pWide + 0.4 && v.pAhead > -reach && v.pAhead < reach);
  }

  // Acceleration v would have in lane t behind the vehicle (or player) ahead there
  function laneAcc(v, t) {
    const o = ahead(v.edge.occ[t], v.s, v);
    let worst = o ? brake(v, o.s - o.v.half - v.s - v.half, o.v.speed) : 0;
    const pg = playerGap(v, v.edge.lanes[t] - v.edge.lanes[v.lane] - v.dl);
    if (pg < LOOKAHEAD) worst = Math.min(worst, brake(v, pg, v.pSpeed));
    return freeAcc(v) + worst;
  }

  // Fastest v can take curve c at without exceeding the sideways acceleration its driver accepts
  const bendSpeed = (v, c) => Math.sqrt(v.driver.aLat / Math.max(c.curv, 1e-3));

  // ...and where it is on its edge, with the bends ahead (e.speeds: road-network.js, for a car)
  function roadSpeed(v) {
    const S = v.edge.speeds; // (where it is half a second from now: it takes about as long to slow down to that)
    const k = clamp((v.s + v.speed / 2) / SPEED_STEP, 0, S.length - 1), i = Math.min(Math.floor(k), S.length - 2);
    return (S[i] + (S[i + 1] - S[i]) * (k - i)) * Math.sqrt(v.driver.aLat / CAR_DRIVER.aLat);
  }

  // Braking for anyone standing where v's way across the junction meets theirs. (Two in each other's way there: after a
  // while whoever has waited longer goes on.)
  function obstruction(v) {
    const front = v.cs + v.half;
    let worst = 0;
    for (const k of conflicts(v.conn)) {
      if (k.merges || k.from < front - 0.5 || k.from - front > 30) continue;
      for (const u of v.edge.to.users) {
        if (u === v || u.way !== k.c || !u.conn) continue;
        if (u.cs + u.half < k.otherFrom || u.cs - u.half > k.otherTo || (v.wait > 6 && v.wait > u.wait)) continue;
        worst = Math.min(worst, stopAt(v, k.from - front, 0.8));
      }
    }
    return worst;
  }

  // IDM acceleration for vehicles ahead in the lane (and, through the intersection, in the lane it leads to),
  // the stop line while v may not go, a red beyond, the player, and slowing down for turns and give-way lines
  function accelerate(v) {
    const e = v.edge;
    let worst = 0;
    let cap = Infinity;
    v.gap = Infinity;
    if (!v.conn) {
      worst = follow(v, e.occ[v.lane], v.s);
      const side = straddle(v);
      if (side) worst = Math.min(worst, follow(v, e.occ[v.lane + side], v.s));
      cap = roadSpeed(v);
      const d = e.len - v.s - v.half;
      if (d < LOOKAHEAD && !e.exit) {
        const go = mayEnter(v, d);
        const f = v.move.to;
        const j = v.move.out[v.lane];
        const c = j < 0 ? null : connector(e, v.lane, f, j);
        const vs = c ? v.s - e.len - c.len : 0; // position on f, measured from its start
        if (!go) {
          worst = Math.min(worst, stopAt(v, d));
        } else {
          worst = Math.min(worst, follow(v, f.occ[j], vs, true), signalAhead(v, f, f.len - vs - v.half, j));
          // pulling in to wait inside: slow down for that spot already if it will have to wait there
          if (v.yielding && holdsOn(v, pedsOut(v, d + c.len - 4))) worst = Math.min(worst, stopAt(v, d + v.half + v.yieldAt, 0.5));
        }
        // easing off to fall in behind a vehicle from another lane merging ahead into the same lane (unless committed:
        // then the others wait for v)
        const o = c && !v.claimed && mergingAhead(v, f, j);
        if (o) worst = Math.min(worst, Math.max(-v.driver.b, brake(v, o.s - o.v.half - vs - v.half, o.v.speed)));
        let vt = c ? Math.min(bendSpeed(v, c), f.speeds[0], f.limit * 1.15) : Infinity;
        // those giving way come up to the line slowly enough to look
        const cautious = e.signal ? v.isPolice && phaseOf(e) !== 'green' : e.priority > 0 && !(c && c.move.turn === 'S' && e.slip);
        if (cautious && c && conflicts(c).length) vt = Math.min(vt, e.ring < 0 && f.ring >= 0 ? 4 : 5);
        cap = Math.min(cap, Math.sqrt(vt * vt + 5 * Math.max(0, d - v.speed / 2)));
      }
    } else {
      const f = v.move.to;
      const vs = v.cs - v.conn.len;
      worst = Math.min(follow(v, f.occ[v.out], vs, true), follow(v, e.occ[v.lane], e.len + v.cs),
        signalAhead(v, f, f.len - vs - v.half, v.out), obstruction(v));
      // someone crossing the way out: wait for them inside the junction, short of the crossing
      const d = v.conn.len - 4 - v.cs - v.half;
      const peds = pedsOut(v, d);
      if (v.yielding && v.cs < v.yieldAt && holdsOn(v, peds)) {
        worst = Math.min(worst, stopAt(v, v.yieldAt - v.cs, 0.5)); // waiting inside to turn
      } else {
        if (v.yielding) cross(v);
        if (peds) worst = Math.min(worst, stopAt(v, d, 0.5));
      }
      cap = Math.min(bendSpeed(v, v.conn), f.limit * 1.15);
      // hardly any road before the next junction: slowing down in time for its way across that one already
      const then = v.then?.edge === f && v.then.move, k = then ? then.out[v.out] : -1;
      if (k >= 0) {
        const vt = bendSpeed(v, connector(f, v.out, then.to, k));
        cap = Math.min(cap, Math.sqrt(vt * vt + 5 * Math.max(0, f.len - vs - v.half - v.speed / 2)));
      }
    }
    // (a player alongside, not yet clear ahead, isn't one to follow; nor is one it is swerving round: dodge brakes then,
    // or edging past)
    if (v.past) cap = Math.min(cap, EDGE_SPEED);
    const pg = v.past || (v.panic && v.evadeSide) ? Infinity : playerGap(v, 0);
    if (v.near && !v.past && !(pg > 0 && pg < LOOKAHEAD)) worst = -v.driver.bMax; // it would run into its side
    if (pg > 0 && pg < LOOKAHEAD) {
      worst = Math.min(worst, brake(v, pg, v.pSpeed));
      if (pg < v.gap) {
        v.gap = pg;
        v.leaderSpeed = v.pSpeed;
      }
    }
    const fg = fallenGap(v);
    if (fg < LOOKAHEAD) {
      worst = Math.min(worst, brake(v, Math.max(0, fg), 0));
      if (fg < v.gap) {
        v.gap = Math.max(0, fg);
        v.leaderSpeed = 0;
      }
    }
    const acc = Math.min(freeAcc(v) + worst, (cap - v.speed) * 2);
    v.acc = clamp(acc, -9, v.driver.a);
    // dodging the player (see dodge): braking, or flooring it (unless it must brake for something ahead)
    if (v.panic && v.panicAcc < 0) v.acc = Math.min(v.acc, v.panicAcc);
    else if (v.panic && v.panicAcc > 0 && v.acc > -v.driver.b && v.speed < 1.5 * v.v0) v.acc = Math.max(v.acc, v.panicAcc);
  }

  // Dodging the player. A driver watches the player's course (curving as the player steers) against its own over the
  // next AVOID_NOTICE seconds. If they would meet (closer than AVOID_MARGIN), it has seen the stretch of road the player
  // will sweep across while level with it, and reacts once it has seen that for its reaction time: it steers the least
  // it must, right or left of its lane, to clear that stretch (the side the road and the traffic around it leave room
  // on; on a near tie the right, away from oncoming traffic), braking as it does, or braking hard if there is no way
  // out. From behind, it floors it instead. It sounds its horn as it reacts, and re-judges every frame, so a player
  // who swerves the same way is not driven into; it keeps up its manoeuvre until the danger has passed for AVOID_HOLD.
  function react(v, dt) {
    if (v.near) return;
    // (at walking pace there is nothing to dodge about a player standing still, see edgePast; faster, it just stops for
    // one in its way as long as it can do so comfortably)
    const near = player.active && together(v, player), pg = near && player.still > 0.5 ? playerGap(v, 0) : Infinity;
    const stops = pg < LOOKAHEAD && v.speed * v.speed < 2 * v.driver.b * (pg - 1);
    if (!near || v.slow || stops || v.impactTime > 0 || clock < v.shaken) {
      calm(v);
      return;
    }
    const d = assess(v);
    if (d.time < AVOID_NOTICE) v.lastDanger = clock;
    if (!v.panic) {
      if (d.time >= AVOID_NOTICE) {
        v.alarm = 0;
        return;
      }
      v.alarm += dt;
      if (v.alarm < v.reaction) return;
      v.panic = true;
      v.warning = true;
    } else if (clock - v.lastDanger > AVOID_HOLD) {
      calm(v);
      return;
    }
    if (d.time < AVOID_NOTICE) dodge(v, d);
  }

  function calm(v) {
    v.panic = v.warning = false;
    v.evade = v.evadeSide = v.panicAcc = v.alarm = 0;
  }

  // The player's position and heading t seconds on, at its speed and turning as it is (no faster than people keep
  // turning: AVOID_TURN)
  const course = { x: 0, z: 0, fx: 0, fz: 1 };
  function predictPlayer(t, out) {
    const w = clamp(player.yawRate, -AVOID_TURN, AVOID_TURN);
    const a = w * t;
    if (Math.abs(a) < 1e-4) {
      out.x = player.x + player.vx * t;
      out.z = player.z + player.vz * t;
    } else {
      // its velocity, turning through a as it goes (heading h -> h + a), integrated
      const sin = Math.sin(a), cos = Math.cos(a);
      out.x = player.x + (player.vx * sin + player.vz * (1 - cos)) / w;
      out.z = player.z + (player.vx * (cos - 1) + player.vz * sin) / w;
    }
    const sin = Math.sin(a), cos = Math.cos(a);
    out.fx = player.fx * cos + player.fz * sin;
    out.fz = player.fz * cos - player.fx * sin;
    return out;
  }

  // How v and the player would meet, both keeping on as they go (v down its path at its speed): seconds until the
  // player would come within AVOID_MARGIN of v (Infinity if not within AVOID_NOTICE), whether at v's front half or
  // its rear, whether crossing v's way, and the stretch of road across v's path the player sweeps while level with it
  // ([lo, hi], metres right of v's path, the player's width included)
  const danger = { time: Infinity, front: true, crossing: false, lo: 0, hi: 0 };
  function assess(v) {
    danger.time = Infinity;
    if (!player.active || Math.abs(player.x - v.x) > 90 || Math.abs(player.z - v.z) > 90) return danger;
    // v's path through where it is (dl is measured from it), along (tx, tz), to the right (-tz, tx)
    const ox = v.x + v.tz * v.dl, oz = v.z - v.tx * v.dl;
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k * AVOID_STEP <= AVOID_NOTICE + 1e-6; k++) {
      const t = k * AVOID_STEP;
      predictPlayer(t, course);
      const rx = course.x - ox, rz = course.z - oz;
      const along = rx * v.tx + rz * v.tz - v.speed * t;
      const across = rz * v.tx - rx * v.tz;
      // the player's half extents along and across v's path, as it is turned
      const c = Math.abs(course.fx * v.tx + course.fz * v.tz), s = Math.abs(course.fz * v.tx - course.fx * v.tz);
      if (Math.abs(along) > v.half + player.halfL * c + player.halfW * s + AVOID_MARGIN) continue;
      const half = player.halfL * s + player.halfW * c;
      lo = Math.min(lo, across - half);
      hi = Math.max(hi, across + half);
      if (danger.time === Infinity && Math.abs(across - v.dl) < half + spread(v) + AVOID_MARGIN) {
        danger.time = t;
        // (coming at v rather than catching up with it from behind)
        danger.front = player.vx * v.tx + player.vz * v.tz < v.speed;
        // the player coming across v's way rather than along it
        danger.crossing = Math.abs(player.vz * v.tx - player.vx * v.tz) > Math.abs(player.vx * v.tx + player.vz * v.tz);
      }
    }
    danger.lo = lo;
    danger.hi = hi;
    return danger;
  }

  // How far v reaches across its path either side, as it is turned (at an angle, its corners reach further)
  function spread(v) {
    return v.halfWidth * Math.cos(v.nose) + v.half * Math.abs(Math.sin(v.nose));
  }

  // Get out of the way the danger leaves (see react), the way that gets it clear soonest: each way out is how far it
  // must move across, how much of that the road and the traffic around it leave room for, and whether it can make it
  // in time; round the player's far side (across its path) only if it can. Sticking to the way it has taken unless the
  // other is clearly better (the right on a near tie), a little further than it must if it can. Braking lightly as it
  // swerves (a car can only move across as fast as it moves along: AVOID_BRAKE), hard for a player crossing its way or
  // with no way clear (edging away from the player as far as there is room then); flooring it for a player coming up
  // from behind
  function dodge(v, d) {
    const need = v.halfWidth + AVOID_MARGIN;
    // the nearest places clear of the player's stretch either side, in metres right of v's path
    const right = d.hi + need, left = d.lo - need;
    const t = Math.max(d.time, 0.5);
    // how far it can move across in that time: at about the tyres' grip, no faster than its speed lets it, after the
    // moment it takes to turn the wheel
    const steering = Math.max(0, t - 0.3);
    const reach = Math.min(0.35 * v.driver.grip * steering * steering, 0.45 * v.speed * steering);
    const middle = (d.lo + d.hi) / 2;
    let side = 0, move = 0, room = 0, best = Infinity;
    for (const s of [1, -1]) {
      const m = s > 0 ? Math.max(0, right - v.dl) : Math.max(0, v.dl - left);
      if ((middle - v.dl) * s > 0.4 && m >= reach) continue; // (the player clearly that side)
      let r = 0;
      for (const f of [1, 0.75, 0.5, 0.25]) {
        if (m * f < AVOID_REACH && clearTo(v, v.dl + s * m * f, t)) {
          r = m * f;
          break;
        }
      }
      if (r === 0 && m > 0) continue;
      const bias = v.evadeSide === s ? AVOID_SWITCH : !v.evadeSide && s > 0 ? 0.5 : 0;
      const cost = 3 * (m - r) + m + Math.max(0, m - reach) - bias;
      if (cost < best) {
        best = cost;
        side = s;
        move = m;
        room = r;
      }
    }
    v.evadeSide = side;
    const clear = side !== 0 && room >= move;
    if (!clear) {
      v.evade = v.dl + side * room;
    } else {
      const goal = side > 0 ? right : left;
      const further = goal + side * AVOID_MARGIN;
      const aim = Math.abs(further - v.dl) < AVOID_REACH && clearTo(v, further, t) ? further : goal;
      v.evade = side > 0 ? Math.max(v.dl, aim) : Math.min(v.dl, aim);
    }
    if (!d.front) v.panicAcc = 1.5 * v.driver.a;
    else v.panicAcc = clear && !d.crossing ? -AVOID_BRAKE : -v.driver.bMax;
  }

  // Could v be `target` metres right of its path for the next t seconds: its outer side on the road (with room to
  // spare for overshooting a little), and clear of the vehicles around it as they go on?
  function clearTo(v, target, t) {
    const ox = v.x + v.tz * v.dl, oz = v.z - v.tx * v.dl;
    const outer = target + Math.sign(target - v.dl || 1) * (v.halfWidth + 0.4);
    for (const a of [0, v.half, v.half + v.speed * t]) {
      if (!network.isRoadClear(ox + v.tx * a - v.tz * outer, oz + v.tz * a + v.tx * outer, 0.2, v.y + v.slope * a)) return false;
    }
    for (const o of vehicles) {
      if (o === v || !o.edge || !together(v, o)) continue;
      const rx = o.x - ox, rz = o.z - oz;
      if (Math.abs(rx) > 60 || Math.abs(rz) > 60) continue;
      const heading = o.yaw + o.yawOffset;
      const fx = Math.sin(heading), fz = Math.cos(heading);
      const c = Math.abs(fx * v.tx + fz * v.tz), s = Math.abs(fz * v.tx - fx * v.tz);
      for (const tt of [0, t * 0.5, t]) {
        const x = rx + (fx * o.speed + o.vx) * tt, z = rz + (fz * o.speed + o.vz) * tt;
        const along = x * v.tx + z * v.tz - v.speed * tt;
        const across = z * v.tx - x * v.tz;
        if (Math.abs(along) < v.half + o.half * c + o.halfWidth * s
          && Math.abs(across - target) < v.halfWidth + o.halfWidth * c + o.half * s + 0.3) return false;
      }
    }
    return true;
  }

  // v on edge e, at the pace its driver makes there
  function takeEdge(v, e, lane) {
    v.edge = e;
    v.lane = lane;
    v.v0 = Math.min(e.limit, v.bus ? 15 : 99) * v.pace;
  }

  // Front bumper at the stop line: cross if allowed, or if going too fast to stop; otherwise wait there
  function enter(v) {
    const e = v.edge;
    if (!mayEnter(v, 0)) {
      const j = v.move.out[v.lane];
      if (v.speed < 4 || j < 0) {
        v.s = e.len - v.half;
        v.speed = 0;
        return;
      }
      v.out = j;
      v.way = connector(e, v.lane, v.move.to, j);
      v.yielding = false;
    }
    v.cs = v.s - e.len;
    v.conn = v.way;
    claim(v); // at once, so vehicles deciding later this frame know
  }

  function leave(v) {
    v.s = v.cs - v.conn.len;
    takeEdge(v, v.move.to, v.out);
    v.trail = v.conn; // the rear axle is still on it
    v.conn = v.way = null;
    v.commit = null;
    v.move = v.then && v.then.edge === v.edge && v.then.lane === v.lane ? v.then.move : chooseMove(v, false);
    v.then = null;
  }

  function drive(v, dt) {
    v.laneTimer -= dt;
    if (v.laneTimer <= 0) {
      v.laneTimer = 0.4 + Math.random() * 0.3;
      changeLanes(v);
    }
    accelerate(v);
    // Give the driver a moment to recover after an impact before accelerating again.
    v.impactTime = Math.max(0, v.impactTime - dt);
    if (v.impactTime > 0) v.acc = Math.min(0, v.acc);
    // after a crash: to a stop, and staying there for a while (see impact)
    if (clock < v.shaken) v.acc = Math.min(v.acc, -0.75 * v.driver.bMax);
    const speed = v.speed;
    v.speed = Math.max(0, v.speed + v.acc * dt);
    let ds = v.speed * Math.cos(v.nose) * dt; // (along its path, heading off it as it may be)
    if (v.impactTime === 0 && ds > v.gap - 0.3) {
      // never into the vehicle ahead
      ds = Math.max(0, v.gap - 0.3);
      v.speed = Math.min(v.speed, v.leaderSpeed);
    }
    v.acc = Math.max(-9, (v.speed - speed) / dt); // as driven, for the body to pitch with: none standing still
    v.wait = v.speed < 0.5 ? v.wait + dt : 0;
    if (!v.conn) {
      v.s += ds;
      if (v.s + v.half >= v.edge.len) {
        if (!v.edge.exit) enter(v);
        else if (v.s > v.edge.len) v.edge = null; // over the edge of the map: it comes back somewhere else
      }
      if (!v.edge) return;
    } else {
      v.cs += ds;
      if (v.cs >= v.conn.len) leave(v);
    }
    steer(v, dt);
  }

  // The driver at the wheel. It steers for a point of its path a moment ahead (on through the intersection ahead the way
  // it plans to cross it), and so back onto its lane centre after lane changes and knocks; swerving out of the
  // player's way, it keeps to a line right of its path by that much instead, steering for the bend ahead, to head
  // along its path, and back onto that line (Stanley steering). It turns the front wheels no faster than a person does
  // and no further than it is comfortable with (or, in a panic, than the tyres grip). The car turns only as fast as its
  // front wheels turn it, the tyres sliding at their grip; a knock's spin turns it too, the tyres scrubbing that off.
  // Heading off its path, it drifts across it.
  const LOOK = 2.4; // m: how far ahead of itself it looks standing still
  const bendA = { x: 0, z: 0, dx: 0, dz: 1 };
  const bendB = { x: 0, z: 0, dx: 0, dz: 1 };
  function steer(v, dt) {
    const panic = !!v.evade;
    const wheelbase = 2 * v.axle;
    const c = v.conn ? v.cs : v.s;
    let want;
    if (panic) {
      // the bend a moment ahead, as the wheel takes a while to turn: its curvature (to the left) over 2 m
      const ahead = v.axle + 0.5 * v.speed;
      previewPoint(v, c + ahead, bendA);
      previewPoint(v, c + ahead + 2, bendB);
      let bend = Math.atan2(bendB.dx, bendB.dz) - Math.atan2(bendA.dx, bendA.dz);
      bend -= Math.round(bend / (Math.PI * 2)) * Math.PI * 2;
      // ...plus how far right of its path it heads, and how far right of where it should be it is (nose and dl - evade)
      want = Math.atan((wheelbase * bend) / 2) + v.nose + Math.atan((3 * (v.dl - v.evade)) / (1 + v.speed));
    } else {
      // the arc that leads from where it is, the way it heads, to the point it looks at
      // (changing lanes, a point still partly beside the new one: it goes over at an angle it can get out of again)
      const look = LOOK + 0.6 * v.speed;
      previewPoint(v, c + look, bendA);
      const beside = v.conn ? 0 : Math.sign(v.dl) * Math.max(0, Math.abs(v.dl) - 0.22 * look);
      const ex = bendA.x - bendA.dz * beside - v.x, ez = bendA.z + bendA.dx * beside - v.z, sn = Math.sin(v.yaw), cs = Math.cos(v.yaw);
      want = Math.atan((2 * wheelbase * (ex * cs - ez * sn)) / Math.max(1, ex * ex + ez * ez));
      if (ex * sn + ez * cs < 0) want = Math.sign(want) * v.driver.lock;
    }
    const lateral = panic ? v.driver.grip : 1.3 * v.driver.aLat; // the sideways acceleration it steers up to
    const most = Math.min(v.driver.lock, Math.atan((lateral * wheelbase) / Math.max(v.speed * v.speed, 1e-3)));
    const rate = v.driver.steerRate * (panic ? 3.5 : clamp(8 / Math.max(v.speed, 1), 1, 3)) * dt;
    v.delta += clamp(clamp(want, -most, most) - v.delta, -rate, rate);
    const slide = v.driver.grip / Math.max(v.speed, 0.1);
    v.yawRate = clamp((v.speed * Math.tan(v.delta)) / wheelbase, -slide, slide);
    v.yaw += (v.yawRate + v.yawVel) * dt;
    v.yaw -= Math.round(v.yaw / (Math.PI * 2)) * Math.PI * 2;
    v.yawVel -= Math.sign(v.yawVel) * Math.min(Math.abs(v.yawVel), SPIN_FRICTION * dt); // (the tyres scrubbing a spin off)
    // across its path, heading off it (nose: how far right of its path it heads)
    let nose = Math.atan2(v.tx, v.tz) - v.yaw;
    nose -= Math.round(nose / (Math.PI * 2)) * Math.PI * 2;
    v.dlv = v.speed * Math.sin(nose);
    v.dl += v.dlv * dt;
  }

  // Point and direction c metres along v's path, as pathPoint, but on through the intersection ahead the way v plans
  // to cross it
  function previewPoint(v, c, out) {
    const e = v.edge;
    const j = v.conn || c <= e.len || !v.move ? -1 : v.move.out[v.lane];
    if (!(j >= 0)) return pathPoint(v, c, out);
    const k = connector(e, v.lane, v.move.to, j);
    if (c - e.len <= k.len) return curvePoint(k, c - e.len, out);
    return lanePoint(v.move.to, j, c - e.len - k.len, out);
  }

  // Point and direction at distance c along v's path: its lane, the curve through the intersection, and the
  // lane after it (or, just out of an intersection, the curve it came along)
  const lanePoint = (e, i, s, out) => linePoint(e.line, s, e.lanes[i], out);
  function pathPoint(v, c, out) {
    const e = v.edge;
    if (v.conn) {
      if (c < 0) return lanePoint(e, v.lane, e.len + c, out);
      if (c > v.conn.len) return lanePoint(v.move.to, v.out, c - v.conn.len, out);
      return curvePoint(v.conn, c, out);
    }
    if (c < 0 && v.trail) return curvePoint(v.trail, v.trail.len + c, out);
    return lanePoint(e, v.lane, c, out);
  }

  // World position from where v is along its path (dl to the right of it), the path's direction there, and how far
  // right of it v heads (nose)
  const at = { x: 0, z: 0, dx: 0, dz: 0 };
  function locate(v) {
    pathPoint(v, v.conn ? v.cs : v.s, at);
    v.tx = at.dx;
    v.tz = at.dz;
    v.x = at.x - at.dz * v.dl;
    v.z = at.z + at.dx * v.dl;
    rise(v);
    const nose = Math.atan2(at.dx, at.dz) - v.yaw;
    v.nose = nose - Math.round(nose / (Math.PI * 2)) * Math.PI * 2;
  }

  // How high its road runs where v is, and how much it climbs per metre
  const climb = { h: 0, slope: 0 };
  function rise(v) {
    const on = v.conn || v.edge;
    if (!on.h && !v.y) return;
    if (v.conn) curveHeight(v.conn, v.cs, climb);
    else edgeHeight(v.edge, v.s, climb);
    v.y = climb.h;
    v.slope = climb.slope;
  }

  // Move v along and across its path by (dx, dz), as far as the road allows: along within its path, across until its
  // side meets the curb (or SHOVE_REACH from its lane). Returns whether the curb stopped it
  function shove(v, dx, dz) {
    const along = dx * v.tx + dz * v.tz;
    if (v.conn) v.cs = clamp(v.cs + along, -v.half, v.conn.len - 0.01);
    else v.s = clamp(v.s + along, 0, v.edge.len - v.half);
    const to = clamp(v.dl + dz * v.tx - dx * v.tz, -SHOVE_REACH, SHOVE_REACH);
    let blocked = false;
    if (to !== v.dl && !sideOnRoad(v, to)) {
      // as far as it fits
      let lo = 0, hi = 1;
      for (let k = 0; k < 6; k++) {
        const mid = (lo + hi) / 2;
        if (sideOnRoad(v, v.dl + (to - v.dl) * mid)) lo = mid;
        else hi = mid;
      }
      v.dl += (to - v.dl) * lo;
      blocked = true;
    } else {
      v.dl = to;
    }
    locate(v);
    return blocked;
  }

  // Would v's side (the one towards `dl`) still be on the road, front and back, `dl` metres right of its path?
  const sidePoint = { x: 0, z: 0, dx: 0, dz: 0 };
  function sideOnRoad(v, dl) {
    pathPoint(v, v.conn ? v.cs : v.s, sidePoint);
    const outer = dl + Math.sign(dl - v.dl) * v.halfWidth;
    for (const a of [-0.8 * v.half, 0.8 * v.half]) {
      const x = sidePoint.x + sidePoint.dx * a - sidePoint.dz * outer;
      const z = sidePoint.z + sidePoint.dz * a + sidePoint.dx * outer;
      if (!network.isRoadClear(x, z, 0.05, v.y + v.slope * a)) return false;
    }
    return true;
  }

  // Steering shown on the front wheels, turn signals, and body pitch & roll from acceleration & turning (the heading
  // itself is the driver's doing, see steer)
  function pose(v, dt) {
    v.steer = v.delta;

    const turn = v.move ? v.move.turn : 'S';
    if (v.evade) v.blink = 0; // no time to signal a swerve
    else if (Math.abs(v.dl) > 0.3 && Math.abs(v.dlv) > 0.05) v.blink = v.dl > 0 ? -1 : 1;
    else if (turn !== 'S' && (v.conn || v.edge.len - v.s < 35)) v.blink = turn === 'R' ? 1 : -1;
    else v.blink = 0;

    v.pitchVel += ((-0.008 * v.acc - v.pitch) * 68.0 - v.pitchVel * 10.8) * dt;
    v.pitch = clamp(v.pitch + v.pitchVel * dt, -0.22, 0.22);
    v.rollVel += ((0.01 * v.speed * v.yawRate - v.roll) * 68.0 - v.rollVel * 10.8) * dt;
    v.roll = clamp(v.roll + v.rollVel * dt, -0.26, 0.26);
    // on a ramp, the whole of it leans with the road
    v.tilt += (-Math.atan(v.slope) - v.tilt) * (1 - Math.exp(-12 * dt));
    if (!v.slope && Math.abs(v.tilt) < 1e-4) v.tilt = 0;
  }

  // Knock velocity from collisions (a sideways slide, a roll backwards) carries v along and across its path until the
  // tyres' grip stops it (SLIDE_FRICTION), or sideways, the curb does
  function knock(v, dt) {
    if (v.vx === 0 && v.vz === 0) return;
    if (shove(v, v.vx * dt, v.vz * dt)) {
      const across = v.vz * v.tx - v.vx * v.tz;
      v.vx += v.tz * across;
      v.vz -= v.tx * across;
    }
    const k = Math.hypot(v.vx, v.vz);
    const keep = Math.max(0, k - SLIDE_FRICTION * dt) / (k || 1);
    v.vx *= keep;
    v.vz *= keep;
  }

  const contactA = {}, contactB = {}, vehicleHit = {};
  const impacted = [];
  let collisionStep = 0;

  function readTrafficBody(v, body) {
    const heading = v.yaw + v.yawOffset;
    body.x = v.x; body.z = v.z;
    body.prevX = v.prevX; body.prevZ = v.prevZ;
    body.sin = Math.sin(heading); body.cos = Math.cos(heading);
    body.halfW = v.halfWidth;
    // Vehicles without their own collision size & mass count as sedans
    body.halfL = v.halfL ?? 2.18;
    body.mass = v.mass ?? 1600;
    body.vx = body.sin * v.speed + v.vx;
    body.vz = body.cos * v.speed + v.vz;
    body.angularVel = v.yawRate + v.yawVel;
  }

  function writeTrafficVelocity(v, body) {
    // Keep longitudinal momentum in the driving speed, so it does not disappear
    // with the short-lived tire slip. Traffic can be knocked backwards too.
    const hx = Math.sin(v.yaw + v.yawOffset);
    const hz = Math.cos(v.yaw + v.yawOffset);
    v.speed = Math.max(0, body.vx * hx + body.vz * hz);
    v.vx = body.vx - hx * v.speed;
    v.vz = body.vz - hz * v.speed;
    // the spin turns its heading (see steer)
    v.yawVel = body.angularVel - v.yawRate;
  }

  // A knock's toll on v, its velocity changed by dv along (nx, nz): the suspension's jolt, a moment off the throttle,
  // and after a real crash (dv over CRASH_SPEED) the driver stopping, hazards on, for 4 to 7 s (see drive, lampState)
  function impact(v, nx, nz, dv) {
    const along = nx * v.tx + nz * v.tz;
    const across = nx * v.tz - nz * v.tx;
    const kick = Math.min(10, dv);
    v.pitchVel += along * kick * 0.12;
    v.rollVel -= across * kick * 0.16;
    v.impactTime = Math.max(v.impactTime, 0.8);
    if (dv > CRASH_SPEED) v.shaken = Math.max(v.shaken, clock + 4 + Math.min(3, (dv - CRASH_SPEED) * 0.5));
  }

  // Do bodies a and b touch this frame (swept from where they were, or overlapping)? Then the contact is in vehicleHit,
  // its impulse applied to their velocities, and the speed they closed at is returned (0 just touching); else -1
  function touch(a, b) {
    if (!sweptVehicleContact(a, b, vehicleHit) && !vehicleContact(a, b, vehicleHit)) return -1;
    return resolveVehicleContact(a, b, vehicleHit);
  }

  // The sound and sparks of vehicleHit, `speed` hard, `y` up
  function crunch(a, b, y, speed) {
    const hit = vehicleHit;
    reportCollision(a, b, hit.x, y, hit.z, hit.nx, hit.nz, speed);
    if (speed > 2.2) spawnCollisionSparks(hit.x, y, hit.z, hit.nx, hit.nz, speed, b.y);
  }

  // The player (its car, bike or self) against traffic vehicle v: kept apart (the player taking the share v can't, held
  // by its path and the curb), momentum exchanged
  function collideWithPlayer(v) {
    const pe = player.entity;
    if (!together(v, player)) return;
    const reach = v.half + player.halfL + player.halfW;
    const prevX = pe.prevX ?? pe.position.x, prevZ = pe.prevZ ?? pe.position.z;
    const dx = pe.position.x - prevX - v.x + v.prevX;
    const dz = pe.position.z - prevZ - v.z + v.prevZ;
    if (Math.abs(pe.position.x - v.x) > reach + Math.abs(dx)
      || Math.abs(pe.position.z - v.z) > reach + Math.abs(dz)) return;
    const a = contactA, b = contactB, hit = vehicleHit;
    const heading = pe.heading || 0;
    a.x = pe.position.x; a.z = pe.position.z;
    a.prevX = prevX; a.prevZ = prevZ;
    a.sin = Math.sin(heading); a.cos = Math.cos(heading);
    a.halfW = player.halfW; a.halfL = player.halfL;
    a.mass = pe.type === 'car' ? 1700 : pe.type === 'cyclist' ? 95 : 80;
    a.vx = a.sin * (pe.speed || 0) + (pe.vx || 0);
    a.vz = a.cos * (pe.speed || 0) + (pe.vz || 0);
    a.angularVel = pe.type === 'car' ? pe.angularVel || 0 : 0;
    readTrafficBody(v, b);
    const speed = touch(a, b);
    if (speed < 0) return;
    const pShare = b.mass / (a.mass + b.mass);
    pe.position.x = hit.ax + hit.nx * hit.depth * pShare;
    pe.position.z = hit.az + hit.nz * hit.depth * pShare;
    shove(v, hit.bx - v.x - hit.nx * hit.depth * (1 - pShare), hit.bz - v.z - hit.nz * hit.depth * (1 - pShare));
    // what v's path or the curb kept it from taking
    const remainder = Math.max(0, hit.depth * (1 - pShare) + (v.x - hit.bx) * hit.nx + (v.z - hit.bz) * hit.nz);
    pe.position.x += hit.nx * remainder;
    pe.position.z += hit.nz * remainder;
    if (pe.mesh) pe.mesh.position.copy(pe.position);
    if (speed <= 0) return;

    writeTrafficVelocity(v, b);
    pe.speed = a.vx * a.sin + a.vz * a.cos;
    if (pe.type === 'car') {
      pe.vx = a.vx - a.sin * pe.speed;
      pe.vz = a.vz - a.cos * pe.speed;
      pe.angularVel = a.angularVel;
      const kick = Math.min(12, hit.impulse / a.mass);
      pe.pitchVel += (hit.nx * a.sin + hit.nz * a.cos) * kick * 0.16;
      pe.rollVel -= (hit.nx * a.cos - hit.nz * a.sin) * kick * 0.2;
      pe.heaveVel += Math.min(0.7, kick * 0.06);
    }
    impact(v, -hit.nx, -hit.nz, hit.impulse / b.mass);
    if (pe.type !== 'person') crunch(pe, v, v.y + 0.58, speed);
  }

  // Traffic against traffic. Only vehicles knocked about need pair contacts: they are queued, and so is each vehicle
  // they hit in turn, every pair met once a frame (before any instance matrices are written)
  function collideTraffic() {
    collisionStep++;
    impacted.length = 0;
    for (const v of vehicles) {
      if (v.edge && (v.impactTime > 0 || Math.abs(v.yawVel) > 0.05 || v.vx * v.vx + v.vz * v.vz > 0.04)) {
        v.contactStep = collisionStep;
        impacted.push(v);
      }
    }
    for (let i = 0; i < impacted.length; i++) {
      const v = impacted[i];
      for (const o of vehicles) {
        if (o === v || !o.edge || o.contactDone === collisionStep || !together(v, o)) continue;
        const reach = v.half + o.half + 0.5;
        const dx = v.x - o.x, dz = v.z - o.z;
        if (Math.abs(dx) > reach + Math.abs(dx - v.prevX + o.prevX)
          || Math.abs(dz) > reach + Math.abs(dz - v.prevZ + o.prevZ)) continue;
        readTrafficBody(v, contactA);
        readTrafficBody(o, contactB);
        const speed = touch(contactA, contactB);
        if (speed < 0) continue;
        const hit = vehicleHit;
        const share = contactB.mass / (contactA.mass + contactB.mass);
        shove(v, hit.ax - v.x + hit.nx * hit.depth * share, hit.az - v.z + hit.nz * hit.depth * share);
        shove(o, hit.bx - o.x - hit.nx * hit.depth * (1 - share), hit.bz - o.z - hit.nz * hit.depth * (1 - share));
        if (speed <= 0) continue;
        writeTrafficVelocity(v, contactA);
        writeTrafficVelocity(o, contactB);
        impact(v, hit.nx, hit.nz, hit.impulse / contactA.mass);
        impact(o, -hit.nx, -hit.nz, hit.impulse / contactB.mass);
        crunch(v, o, v.y + 0.56, speed);
        if (o.contactStep !== collisionStep) {
          o.contactStep = collisionStep;
          impacted.push(o);
        }
      }
      v.contactDone = collisionStep;
    }
  }

  // =========================================================================
  // 6. PLACING VEHICLES
  // =========================================================================
  // Room at s in a lane list: margin metres to the vehicles either side, and two seconds more for the one behind
  function laneClear(list, s, margin) {
    for (const o of list) if (Math.abs(o.s - s) < o.v.half + margin + (o.s < s ? 2 * o.v.speed : 0)) return false;
    return true;
  }

  function place(v, e, lane, s) {
    takeEdge(v, e, lane);
    v.s = s;
    v.conn = v.way = null;
    v.trail = null;
    v.commit = v.then = null;
    v.yielding = false;
    v.wait = 0;
    v.speed = Math.min(v.v0, roadSpeed(v)) * 0.6;
    v.held = v.kept = -Infinity;
    v.acc = 0;
    v.impactTime = 0;
    v.dl = v.dlv = 0;
    calm(v);
    v.shaken = 0;
    v.near = v.past = false;
    v.vx = v.vz = v.yawOffset = v.yawVel = v.pitch = v.pitchVel = v.roll = v.rollVel = 0;
    v.y = v.slope = 0;
    locate(v);
    v.tilt = -Math.atan(v.slope);
    v.prevX = v.x;
    v.prevZ = v.z;
    v.yaw = Math.atan2(v.tx, v.tz); // (placed heading down its lane)
    v.nose = v.yawRate = v.steer = v.delta = 0;
    v.move = chooseMove(v, false);
    occupy(e.occ[lane], v, s);
  }

  const spot = { x: 0, z: 0, dx: 0, dz: 0 };
  // Put v in a free lane around the focus. Normal replenishment protects the near view; teleports can fill it.
  function spawnVehicle(v, rMin, rMax, protectView) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const at = Math.random() * (shares[shares.length - 1] || 0);
      let lo = 0, hi = shares.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (shares[mid] <= at) lo = mid + 1;
        else hi = mid;
      }
      const e = nearEdges[lo];
      if (!e || e.ring >= 0 || (v.bus && (e.rank > 4 || e.lanes.length < 2)) || e.len < 2 * v.half + 10) continue;
      const lane = Math.floor(Math.random() * e.lanes.length);
      const s = v.half + 5 + Math.random() * (e.len - 2 * v.half - 10);
      const { x, z } = lanePoint(e, lane, s, spot);
      const d = Math.hypot(x - focusX, z - focusZ);
      if (d < rMin || d > rMax || (protectView && nearView(x, z, v.half + 4, VEHICLE_SPAWN_DISTANCE, edgeHeight(e, s)))) continue;
      if (player.active && Math.hypot(x - player.x, z - player.z) < 25) continue;
      if (!laneClear(e.occ[lane], s, v.half + 8)) continue;
      place(v, e, lane, s);
      return true;
    }
    return false;
  }

  // =========================================================================
  // 7. RENDERING
  // =========================================================================
  // Beyond CAR_PROXY_DISTANCE, cars use the ~250-triangle stand-in with built-in wheels instead of the full lofted
  // body + 4 separate wheel instances; vehicles outside the view frustum (with a margin for cast shadows and headlight
  // cones) are skipped altogether.
  const CAR_PROXY_DISTANCE = 90;
  const GRIP = 0.018; // m of the contact shadows above the road
  const carAttributes = createCarAttributes();
  let dirtyWheelStyles = false;
  const litVehicles = [];
  let litVehicleCount = 0;
  let wheelCars = 0;
  let visibleCars = 0;
  const policeDrawn = { sedan: 0, suv: 0 };
  let visibleBuses = 0;
  let updates = 0;

  // Wheels roll with the distance v travelled along its heading this frame (at most about a twelfth of a turn a frame,
  // so they never seem to spin backwards)
  function spinWheels(v, sinY, cosY, radius) {
    const forwardDist = (v.x - v.prevX) * sinY + (v.z - v.prevZ) * cosY;
    const rawStep = forwardDist / radius;
    v.wheelSpin = (v.wheelSpin + Math.sign(rawStep) * Math.min(Math.abs(rawStep), 0.48)) % (Math.PI * 2);
  }

  // 3D spinning alloy wheels & tires (left & right, front & rear), exact 1:1 ground rolling, steering front wheels.
  // The wheel geometry is modelled at baseRadius (the sedan's 0.35 m car wheel), scaled to the vehicle's radius
  function placeWheels(v, i, rotY, roll, radius, halfTrack, halfBase, leftInst, rightInst, baseRadius = 0.35) {
    const sinY = Math.sin(rotY);
    const cosY = Math.cos(rotY);
    const scale = radius / baseRadius;
    dummy.scale.set(scale, scale, scale);
    for (let w = 0; w < 2; w++) {
      const wz = w === 0 ? halfBase : -halfBase;
      const y = v.y + radius + wz * v.slope;
      dummy.rotation.set(v.wheelSpin + w * 0.55, rotY + (w === 0 ? v.steer : 0), roll, 'YXZ');
      dummy.position.set(v.x - halfTrack * cosY + wz * sinY, y, v.z + halfTrack * sinY + wz * cosY);
      dummy.updateMatrix();
      leftInst.setMatrixAt(i * 2 + w, dummy.matrix);

      dummy.position.set(v.x + halfTrack * cosY + wz * sinY, y, v.z - halfTrack * sinY + wz * cosY);
      dummy.updateMatrix();
      rightInst.setMatrixAt(i * 2 + w, dummy.matrix);
    }
  }

  // Lamp state for the car & bus materials: brake lights while slowing down or standing, the turn signal on the side
  // v is heading for (left = +x)
  const lamps = [0, 0, 0];
  function lampState(v) {
    const hazard = clock < v.shaken; // (after a crash, see impact)
    const blinkOn = (v.blink !== 0 || hazard) && (clock + v.blinkPhase) % 0.8 <= 0.4;
    lamps[0] = v.acc < -0.8 || v.speed < 0.3 ? 1 : 0;
    lamps[1] = blinkOn && (v.blink < 0 || hazard) ? 1 : 0;
    lamps[2] = blinkOn && (v.blink > 0 || hazard) ? 1 : 0;
    return lamps;
  }

  // Queues v for a pair of headlights from the pool (and a police light) if it is near the camera
  function considerLit(v, sinY, cosY) {
    const dxCam = v.x - camX;
    const dzCam = v.z - camZ;
    const distSq = dxCam * dxCam + dzCam * dzCam + (camY - v.y) * (camY - v.y);
    if (distSq >= MAX_LIGHT_DIST_SQ) return;
    const effDist = headlightDistance(Math.sqrt(distSq), dxCam * camFwdX + dzCam * camFwdZ);
    if (effDist >= MAX_LIGHT_DIST) return;
    v._effDist = effDist;
    v._sinY = sinY;
    v._cosY = cosY;
    litVehicles[litVehicleCount++] = v;
  }

  function renderCar(c) {
    const rotY = c.yaw + c.yawOffset;
    const sinY = Math.sin(rotY);
    const cosY = Math.cos(rotY);
    const spec = BODY_SPECS[c.bodyType];
    spinWheels(c, sinY, cosY, spec.wheelRadius);
    if (hasView && !visible(c.x, c.z, 18, c.y)) return;

    const near = Math.hypot(c.x - focusX, c.z - focusZ) < CAR_PROXY_DISTANCE;
    const bodyInst = near ? bodies[c.bodyType].near : bodies[c.bodyType].far;
    const slot = bodyInst.count++;

    dummy.position.set(c.x, c.y, c.z);
    dummy.rotation.set(c.pitch + c.tilt, rotY, c.roll, 'YXZ');
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    bodyInst.setMatrixAt(slot, dummy.matrix);
    if (c.isPolice) {
      const lb = policeLightbars[c.bodyType];
      if (lb) lb.setMatrixAt(policeDrawn[c.bodyType]++, dummy.matrix);
    }

    const L = lampState(c);
    carAttributes.write(bodyInst, slot, c.paint, L[0], L[1], L[2], c.style);

    // Soft Under-Car Contact Shadow (AO) stays flat on the asphalt, sized to the body kind
    const visIdx = visibleCars++;
    const [shadowW, shadowL, shadowZ] = bodies[c.bodyType].shadow;
    dummy.rotation.set(-Math.atan(c.slope), rotY, 0, 'YXZ');
    dummy.position.set(c.x + sinY * shadowZ, c.y + GRIP + shadowZ * c.slope, c.z + cosY * shadowZ);
    dummy.scale.set(shadowW, 1.0, shadowL);
    dummy.updateMatrix();
    carShadowInst.setMatrixAt(visIdx, dummy.matrix);
    considerLit(c, sinY, cosY);

    if (near) {
      const wi = wheelCars * 2;
      const ws = carWheelStyles.array;
      if (ws[wi] !== c.style || ws[wi + 1] !== c.style) {
        ws[wi] = ws[wi + 1] = c.style;
        dirtyWheelStyles = true;
      }
      placeWheels(c, wheelCars++, rotY, c.roll, spec.wheelRadius, spec.wheelX, spec.wheelZ, carWheelLeftInst, carWheelRightInst);
    }
  }

  function renderBus(b) {
    const rotY = b.yaw + b.yawOffset;
    const sinY = Math.sin(rotY);
    const cosY = Math.cos(rotY);
    spinWheels(b, sinY, cosY, BUS_SPEC.wheelRadius);
    if (hasView && !visible(b.x, b.z, 22, b.y)) return;

    const i = visibleBuses++;
    dummy.position.set(b.x, b.y + GRIP, b.z);
    dummy.rotation.set(-Math.atan(b.slope), rotY, 0, 'YXZ');
    dummy.scale.set(2.92, 1.0, 12.4);
    dummy.updateMatrix();
    busShadowInst.setMatrixAt(i, dummy.matrix);

    // Lofted Bus Body is defined in ground-relative Y (0.35m skirt to 3.23m roof fairing crown)
    dummy.position.set(b.x, b.y, b.z);
    dummy.rotation.set(b.pitch + b.tilt, rotY, b.roll, 'YXZ');
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    busBodyInst.setMatrixAt(i, dummy.matrix);
    busHeaderInst.setMatrixAt(i, dummy.matrix);
    busStates.array.set(lampState(b), i * 4);
    busStates.array[i * 4 + 3] = (b.variant ?? i) + 1;
    considerLit(b, sinY, cosY);

    placeWheels(b, i, rotY, 0, BUS_SPEC.wheelRadius, BUS_SPEC.wheelX, BUS_SPEC.wheelZ, busWheelLeftInst, busWheelRightInst, BUS_SPEC.wheelRadius);
  }

  function smoothDistFade(d, start, end) {
    const t = clamp((end - d) / (end - start), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function updateTrafficLights() {
    litVehicles.length = litVehicleCount;
    if (litVehicleCount > 1) {
      litVehicles.sort((a, b) => a._effDist - b._effDist);
    }

    const glow = cityUniforms && cityUniforms.uInteriorGlow ? cityUniforms.uInteriorGlow.value : 0.48;
    const beamScale = headlightBeamScale(glow);
    const tailScale = clamp(0.18 + glow * 0.66, 0.24, 1.22);

    const maxDualVehicles = Math.round((HEADLIGHT_POOL_SIZE >> 1) * share.lights);
    const vehCutoff = litVehicleCount > maxDualVehicles
      ? Math.min(MAX_LIGHT_DIST, litVehicles[maxDualVehicles]._effDist)
      : MAX_LIGHT_DIST;
    let spotUsed = 0;
    if (beamScale > 0.001) {
      for (let i = 0; i < litVehicleCount && spotUsed < 2 * maxDualVehicles; i++) {
        const v = litVehicles[i];
        const fade = smoothDistFade(v._effDist, vehCutoff * 0.62, vehCutoff);
        if (fade <= 0.001) continue;
        const spec = v.bus ? BUS_SPEC : BODY_SPECS[v.bodyType];
        const fullReach = HEADLIGHTS.distance;
        let maxReach = fullReach;
        if (player.active && v.pAhead > 0 && v.pAhead < 30) {
          const latWeight = smoothDistFade(Math.abs(v.pRight), 2.2, 5.5);
          const clampedReach = Math.max(4.5, v.pAhead - player.halfL - 1.5);
          maxReach = fullReach + (clampedReach - fullReach) * latWeight;
        }

        const baseInt = (v.bus ? HEADLIGHTS.busIntensity : HEADLIGHTS.intensity) * beamScale * fade;
        // Match the body instance, including suspension and impact rotation.
        dummy.position.set(v.x, v.y, v.z);
        dummy.rotation.set(v.pitch + v.tilt, v.yaw + v.yawOffset, v.roll, 'YXZ');
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        for (let side = -1; side <= 1; side += 2) {
          const spot = headlightPool[spotUsed++];
          placeVehicleHeadlight(spot, spec, side, dummy.matrix);
          spot.distance = maxReach;
          spot.intensity = baseInt;
        }
      }
    }
    parkHeadlights(headlightPool, spotUsed);

    // 1. Emergency roof lightbar flashes (smoothly pulsing red/blue 360° PointLights on nearby patrol cruisers)
    let policeLightsUsed = 0;
    for (let i = 0; i < litVehicleCount && policeLightsUsed < POLICE_LIGHT_POOL_SIZE; i++) {
      const v = litVehicles[i];
      if (!v.isPolice || v._effDist >= 88) continue;
      const fade = smoothDistFade(v._effDist, 52, 88);
      if (fade <= 0.001) continue;
      const wave = Math.sin((clock + v.blinkPhase) * Math.PI * 6.0);
      const redPhase = wave >= 0;
      const pulse = 0.35 + 0.65 * Math.abs(wave);
      const side = redPhase ? -0.36 : 0.36;
      const pt = policeLightPool[policeLightsUsed++];
      pt.color.setHex(redPhase ? 0xff1828 : 0x1868ff);
      pt.position.set(v.x + side * v._cosY - 0.25 * v._sinY, v.y + (v.bodyType === 'suv' ? 2.05 : 1.85), v.z - side * v._sinY - 0.25 * v._cosY);
      pt.distance = 12.0;
      pt.intensity = 42.0 * tailScale * fade * pulse;
    }
    for (let i = policeLightsUsed; i < POLICE_LIGHT_POOL_SIZE; i++) {
      const pt = policeLightPool[i];
      pt.intensity = 0;
      pt.position.set(0, -1000, 0);
    }
  }

  function updateSparks(dt) {
    let count = 0;
    for (let s = 0; s < MAX_SPARKS; s++) {
      const sp = sparks[s];
      if (sp.life > 0) {
        sp.life -= dt;
        sp.vy -= 22.0 * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.z += sp.vz * dt;
        if (sp.y < sp.floor + 0.03) {
          sp.y = sp.floor + 0.03;
          sp.vy = Math.abs(sp.vy) * 0.45;
          sp.vx *= 0.78;
          sp.vz *= 0.78;
        }
        const tLife = Math.max(0, sp.life / sp.maxLife);
        const spdXZ = Math.hypot(sp.vx, sp.vz) || 0.001;
        const yawSp = Math.atan2(sp.vx, sp.vz);
        const pitchSp = -Math.atan2(sp.vy, spdXZ);
        dummy.position.set(sp.x, sp.y, sp.z);
        dummy.rotation.set(pitchSp, yawSp, 0, 'YXZ');
        dummy.scale.set(tLife, tLife, Math.max(0.4, Math.min(2.2, spdXZ * 0.16)) * tLife);
        dummy.updateMatrix();
        sparkInst.setMatrixAt(count++, dummy.matrix);
      }
    }
    // Keep one degenerate instance for shader warm-up, then hide the empty pool and stop uploading it.
    sparkInst.visible = count > 0 || updates <= 2;
    if (count === 0 && updates <= 2) sparkInst.setMatrixAt(count++, zero);
    sparkInst.count = count;
    if (count > 0) flagRange(sparkInst.instanceMatrix, count);
  }

  // =========================================================================
  // 8. UPDATE
  // =========================================================================
  let lastFocusX = Infinity;
  let lastFocusZ = Infinity;
  let vehicleCursor = 0;
  let refill = false; // the streets are empty: fill them at once, wherever nobody sees it happen
  const share = { cars: 1, lights: 1 }; // of the vehicles and of their headlights that may be out (quality.js)

  function setDetail({ cars: vehiclesOut, people, lights }) {
    share.cars = vehiclesOut;
    share.lights = lights;
    pedestrianSystem.setShare(people);
  }

  /**
   * Everybody leaves the streets for those of another area's network, null for none. (The bindings of city-config.js have to
   * be turned to that area by then.)
   */
  function setNetwork(next) {
    for (const v of vehicles) Object.assign(v, { edge: null, conn: null, way: null, move: null, commit: null, then: null, trail: null, claimed: false });
    for (const o of pool) o.v = null;
    for (const list of [filled, usedNodes, usedCrossings, nearEdges, nearCrossings, shares, movers]) list.length = 0;
    poolUsed = 0;
    nearX = nearZ = Infinity;
    useNetwork(next || { ...NOWHERE });
    pedestrianSystem.setNetwork(network);
    refill = true;
  }

  function update(dt, elapsed, focusPos = null, playerEntity = null, activeMode = 'car', camera = null) {
    clock = elapsed;
    avePhase = signalPhase(elapsed, true);
    stPhase = signalPhase(elapsed, false);
    aveWalk = walkSignal(elapsed, true);
    stWalk = walkSignal(elapsed, false);
    focusX = focusPos ? focusPos.x : 0;
    focusZ = focusPos ? focusPos.z : 0;
    // a jump of the camera (teleport, first frame): everything far away can be placed anywhere around it
    const jump = Math.hypot(focusX - lastFocusX, focusZ - lastFocusZ) > 140;
    lastFocusX = focusX;
    lastFocusZ = focusZ;
    refreshNear();
    updateView(camera, playerEntity?.position);

    // (jumping, too, unless they land on something high)
    const { x: px = 0, y: py = 0, z: pz = 0 } = playerEntity?.position || {};
    player.active = Boolean(playerEntity && activeMode !== 'helicopter' && (py < 2.6 || py - groundHeight(px, pz, py) < 2.6));
    if (playerEntity) {
      const heading = playerEntity.heading || 0;
      const speed = playerEntity.speed || 0;
      player.entity = playerEntity;
      player.x = playerEntity.position.x;
      player.y = playerEntity.position.y;
      player.z = playerEntity.position.z;
      player.fx = Math.sin(heading);
      player.fz = Math.cos(heading);
      // how fast it turns: the car's own yaw rate, or (walking, cycling) its heading's change since last frame
      let turned = heading - player.heading;
      turned -= Math.round(turned / (Math.PI * 2)) * Math.PI * 2;
      player.yawRate = playerEntity.angularVel ?? (dt > 0 ? turned / dt : 0);
      player.heading = heading;
      player.vx = player.fx * speed + (playerEntity.vx || 0);
      player.vz = player.fz * speed + (playerEntity.vz || 0);
      player.still = Math.hypot(player.vx, player.vz) < 0.3 ? player.still + dt : 0;
    }
    player.halfW = activeMode === 'cyclist' ? 0.35 : activeMode === 'person' ? 0.32 : 0.86;
    player.halfL = activeMode === 'cyclist' ? 0.85 : activeMode === 'person' ? 0.32 : 2.18;

    // 1. Cars & buses
    // Limit attempted placements, not just successes, and rotate through the pool so an awkward location
    // cannot monopolize a frame. Previous-frame lane lists protect spawn spacing; rebuild before driving.
    let budget = jump || refill ? vehicles.length : 4;
    const most = Math.round(vehicles.length * share.cars);
    let placed = 0;
    for (const v of vehicles) if (v.edge && Math.hypot(v.x - focusX, v.z - focusZ) <= VEHICLE_RADIUS) placed++;
    for (let scanned = 0; scanned < vehicles.length && budget > 0; scanned++) {
      const v = vehicles[vehicleCursor];
      vehicleCursor = (vehicleCursor + 1) % vehicles.length;
      const d = v.edge ? Math.hypot(v.x - focusX, v.z - focusZ) : Infinity;
      // (longer standing than any light lasts: jammed. Out of sight, that dissolves)
      const jammed = v.edge && v.wait > JAMMED && !nearView(v.x, v.z, v.half + 4, VEHICLE_SPAWN_DISTANCE, v.y);
      // (more than quality.js allows by now: they leave where nobody sees them go)
      const spare = v.edge && placed > most && d > 60 && !visible(v.x, v.z, v.half + 8, v.y);
      if (d <= (jump ? NEAR_RADIUS : VEHICLE_RADIUS) && !jammed && !spare) continue;
      budget--;
      if (spare) placed--;
      if (placed >= Math.min(wanted, most)) {
        v.edge = null; // enough traffic for the roads here
        continue;
      }
      if (spawnVehicle(v, jump ? 0 : 100, NEAR_RADIUS, !jump)) placed++;
    }
    const filling = refill;
    refill = false;
    buildOccupancy();
    for (const m of bodyMeshes) m.count = 0;
    dirtyWheelStyles = false;
    litVehicleCount = 0;
    wheelCars = 0;
    visibleCars = 0;
    policeDrawn.sedan = 0;
    policeDrawn.suv = 0;
    visibleBuses = 0;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v.edge) continue;

      v.prevX = v.x;
      v.prevZ = v.z;
      relateToPlayer(v);
      edgePast(v);
      react(v, dt);
      drive(v, dt);
      if (!v.edge) continue;
      locate(v);
      knock(v, dt);
      pose(v, dt);
    }
    if (player.active) {
      for (const v of vehicles) if (v.edge) collideWithPlayer(v);
    }
    collideTraffic();
    for (const v of vehicles) {
      if (!v.edge) continue;
      if (v.bus) renderBus(v);
      else renderCar(v);
    }
    const hideEmpty = ++updates > 2;
    for (const m of bodyMeshes) {
      const n = m.count;
      m.visible = n > 0 || !hideEmpty;
      if (n === 0) {
        if (!hideEmpty) {
          m.setMatrixAt(0, zero);
          m.count = 1;
          flagRange(m.instanceMatrix, 1);
        }
        continue;
      }
      carAttributes.upload(m, n);
    }
    carAttributes.clear();
    const syncInst = (inst, n) => {
      inst.visible = n > 0 || !hideEmpty;
      if (n === 0) {
        if (!hideEmpty) {
          inst.setMatrixAt(0, zero);
          inst.count = 1;
          flagRange(inst.instanceMatrix, 1);
        } else {
          inst.count = 0;
        }
        return;
      }
      inst.count = n;
      flagRange(inst.instanceMatrix, n);
    };
    syncInst(carWheelLeftInst, wheelCars * 2);
    syncInst(carWheelRightInst, wheelCars * 2);
    if (dirtyWheelStyles && wheelCars > 0) flagRange(carWheelStyles, wheelCars * 2);
    syncInst(policeLightbars.sedan, policeDrawn.sedan);
    syncInst(policeLightbars.suv, policeDrawn.suv);
    syncInst(carShadowInst, visibleCars);
    syncInst(busBodyInst, visibleBuses);
    syncInst(busHeaderInst, visibleBuses);
    syncInst(busWheelLeftInst, visibleBuses * 2);
    syncInst(busWheelRightInst, visibleBuses * 2);
    syncInst(busShadowInst, visibleBuses);
    if (visibleBuses > 0) flagRange(busStates, visibleBuses);
    updateTrafficLights();

    // 2. Pedestrians (and the people knocked down)
    Object.assign(playerBelow, player, { active: player.active && player.y < LEVEL });
    gatherMovers(dt, playerEntity, activeMode);
    pedestrianSystem.update(dt, elapsed, focusX, focusZ, jump, hasView, activeMode, filling);
    feelFallen(playerEntity);

    // 3. Collision sparks, including the player's own impacts against buildings
    if (playerEntity && playerEntity.lastCollisionSpark) {
      const bs = playerEntity.lastCollisionSpark;
      spawnCollisionSparks(bs.x, bs.y, bs.z, bs.nx, bs.nz, bs.speed, bs.y - 0.56);
      playerEntity.lastCollisionSpark = null;
    }
    updateSparks(dt);
  }

  return {
    group,
    update,
    setDetail,
    setNetwork,
    setCollisionListener,
    cars,
    buses,
    peds: pedestrianSystem.peds,
    fallen: pedestrianSystem.fallen,
    setWorld: pedestrianSystem.setWorld,
    get network() { return network; }
  };
}

export { createTrafficSystem };
