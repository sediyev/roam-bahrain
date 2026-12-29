import * as THREE from 'three/webgpu';
import {
  Fn, If, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dFdx, dFdy, modelWorldMatrix, positionLocal, clamp, color, cos, dot, exp, exp2, float, floor, fract, length, log2, max, mix, min, normalize, output, positionWorld, pow,
  reflect, screenCoordinate, screenSize, sin, smoothstep, specularColor, specularColorBlended, specularF90, texture, time, vec2, vec3, vec4, uniform, uniformArray
} from 'three/tsl';
import { mulberry32 } from './engine/random.js';
import { getWaterWaveTexture, hash2D, skyUniforms, tableNoise } from './engine/shading.js';
import { netTexture } from './engine/underwater.js';
import { COARSE, FINE, heightMap } from './land.js';
import { PHONE } from './stage.js';

// The sea: in the shelter of the islands a light chop over sand and beds of weed, clear enough in the shallows to see the
// bottom, with small waves running up the beach; outside them a swell that lifts the boats as well (heightAt). Boats keep the water
// out of their hulls (setHull) and leave their wakes in it (Trail, wakes); a breeze sends its dark gusts over it (setBreeze).

// The ripples on the waves, too small to lift anything: [tile size (m), rotation (rad), RMS slope]. All run more or less with the wind
const WIND = 0.86; // the bearing the north-west wind blows to (rad from +x towards +z)
const WAVES = [[61, -WIND, 0.016], [23.3, 0.5 - WIND, 0.028], [8.7, -0.42 - WIND, 0.042], [3.3, 0.24 - WIND, 0.044], ...(PHONE ? [] : [[1.23, -0.7 - WIND, 0.036], [0.43, 0.4 - WIND, 0.034]])];

/** The light of the sun and of lamps on the water, what it mirrors of them taken apart into single flashes */
class WaterLight extends THREE.PhysicalLightingModel {
  constructor(mirrors) { super(); this.mirrors = mirrors; }

  direct({ lightDirection, lightColor, reflectedLight }, builder) {
    const own = { ...reflectedLight, directSpecular: vec3(0).toVar() };
    super.direct({ lightDirection, lightColor, reflectedLight: own }, builder);
    reflectedLight.directSpecular.addAssign(own.directSpecular.mul(this.mirrors));
  }
}

// The waves that lift the surface and the boats: a long swell, the waves of the north-west wind across it, and short chop.
// [length (m), how far beside the wind it runs (rad), height of the crest over calm water at strength 1 (m), phase]
const SWELL = [[47, -0.12, 0.27, 0], [27, 0.3, 0.3, 1.7], [17.3, -0.42, 0.21, 4.1], [11, 0.55, 0.16, 2.2], [7.1, -0.75, 0.115, 5.3], ...(PHONE ? [] : [[4.7, 0.12, 0.082, 0.9], [3.1, -0.3, 0.05, 3.7], [2.1, 0.7, 0.03, 2.9]])].map(([l, way, a, phase]) => {
  const k = Math.PI * 2 / l;
  return { l, k, x: Math.cos(WIND + way) * k, z: Math.sin(WIND + way) * k, a, phase, w: Math.sqrt(9.81 * k), reach: l * (PHONE ? 3.4 : 6.8) }; // reach: how far off (m) the mesh is fine enough for it
}), HIGHEST = SWELL.reduce((sum, s) => sum + s.a, 0);
/** Sharp narrow crests and wide flat troughs, 0 in the mean: a wave of sines, squared */
const crested = (s) => ((s * 0.5 + 0.5) ** 2 - 0.375) * 1.6;

// What the beach under the water's edge has to know as well (ground.js)
const tide = uniform(0);
/** Each small wave runs up the sand and back, -1 .. 1; off: metres to the shore */
const lapPhase = (xz, off) => time.mul(0.9).add(off.mul(0.55)).add(tableNoise(xz.mul(0.11)).x.mul(5.0));
const lapAt = (xz, off) => sin(lapPhase(xz, off));
const LAP = 0.05; // m
/** The net of sunlight that the waves throw on the bottom at xz (world), so many metres down; about 1 in the mean. gx, gy: how xz changes across the pixel */
const raysAt = (xz, deep, gx, gy) => {
  const soft = mix(float(5.0), float(1.0), smoothstep(0.03, 0.4, deep)), wide = smoothstep(0.02, 0.6, deep).mul(0.7).add(0.62);
  const a = texture(netTexture(), xz.div(1.9).add(vec2(0.021, 0.034).mul(time))).grad(gx.div(1.9).mul(soft), gy.div(1.9).mul(soft)).r;
  const b = texture(netTexture(), vec2(xz.x.mul(0.6).sub(xz.y.mul(0.8)), xz.x.mul(0.8).add(xz.y.mul(0.6))).div(2.7).add(vec2(-0.027, 0.016).mul(time))).grad(gx.div(2.7).mul(soft), gy.div(2.7).mul(soft)).g;
  return mix(float(1.0), min(a, b).mul(5.6), wide.mul(smoothstep(-0.03, 0.34, skyUniforms.uSunDir.y)).mul(skyUniforms.uSunColor.r.min(1))); // (faint under a low sun, and none when it has set)
};

// The wakes are painted into a small map of the water round the visitor: red: foam, green and blue: how the bow waves slope towards
// x and z, alpha: how smooth the water is that the keel has stirred
const WAKE = PHONE ? 192 : 256, WAKE_CELL = 0.7, POINTS = PHONE ? 52 : 72, STEP = 1.5; // points and metres of a cell; points of a trail and metres between them

/** The way a boat has come, for its wake. Add it to sea.wakes and tell it every moment where the boat is */
class Trail {
  /** length, beam: of the boat at the water line */
  constructor({ length, beam }) {
    this.length = length;
    this.beam = beam;
    this.points = new Float32Array(POINTS * 5); // x, z, the way (x, z), speed; the newest first
    this.count = 0;
    this.gone = 0; // m since the newest point
    this.x = this.z = 0;
    this.dx = 1;
    this.dz = 0;
    this.speed = 0;
  }

  /** turn: the bearing of the bow, 0 = +x, PI / 2 = +z */
  at(x, z, turn, speed) {
    const far = Math.hypot(x - this.x, z - this.z), p = this.points;
    if (far > 20) this.count = 0;
    else this.gone += far;
    Object.assign(this, { x, z, speed });
    this.dx = Math.cos(turn);
    this.dz = Math.sin(turn);
    if (this.gone < STEP && this.count) return;
    this.gone = this.count ? this.gone % STEP : 0;
    p.copyWithin(5, 0, (POINTS - 1) * 5);
    p[0] = x; p[1] = z; p[2] = this.dx; p[3] = this.dz; p[4] = speed;
    this.count = Math.min(POINTS, this.count + 1);
  }

  /** As if it had sailed straight on for long already */
  run(x, z, turn, speed) {
    this.count = this.gone = 0;
    for (let i = POINTS; i >= 0; i--) this.at(x - Math.cos(turn) * i * STEP, z - Math.sin(turn) * i * STEP, turn, speed);
  }
}

class WakeMap {
  constructor() {
    this.sum = new Float32Array(WAKE * WAKE * 4);
    this.data = new Uint8Array(WAKE * WAKE * 4).fill(128);
    this.map = new THREE.DataTexture(this.data, WAKE, WAKE, THREE.RGBAFormat);
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    this.map.needsUpdate = true;
    this.x0 = this.z0 = 0;
  }

  /** A soft spot at (x, z), r metres wide: so much foam, a crest `high` that runs towards (nx, nz), so much stirred water */
  spot(x, z, r, foam, high, nx, nz, stirred) {
    const { sum } = this, cx = (x - this.x0) / WAKE_CELL - 0.5, cz = (z - this.z0) / WAKE_CELL - 0.5, R = r / WAKE_CELL;
    const i0 = Math.max(0, Math.ceil(cx - R)), i1 = Math.min(WAKE - 1, Math.floor(cx + R)), j0 = Math.max(0, Math.ceil(cz - R)), j1 = Math.min(WAKE - 1, Math.floor(cz + R));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const u = (i - cx) / R, v = (j - cz) / R, d = 1 - u * u - v * v;
        if (d <= 0) continue;
        const k = (j * WAKE + i) * 4, w = d * d, slope = -(u * nx + v * nz) * w * high;
        if (foam * w > sum[k]) sum[k] = foam * w;
        sum[k + 1] += slope * nx;
        sum[k + 2] += slope * nz;
        if (stirred * w > sum[k + 3]) sum[k + 3] = stirred * w;
      }
    }
  }

  paint(trails, x, z) {
    this.x0 = (Math.round(x / WAKE_CELL) - WAKE / 2) * WAKE_CELL;
    this.z0 = (Math.round(z / WAKE_CELL) - WAKE / 2) * WAKE_CELL;
    const { sum, data } = this, half = WAKE * WAKE_CELL / 2;
    sum.fill(0);
    for (const t of trails) {
      if (Math.abs(t.x - x) > half + 50 || Math.abs(t.z - z) > half + 50) continue;
      const size = t.length / 11.4, fore = t.length * 0.44, p = t.points;
      // From the bow back: the first stretch lies ahead of the newest point, along the hull
      for (let i = -4; i < t.count; i++) {
        const lead = i < 0, k = Math.max(0, i) * 5, back = lead ? 0 : i * STEP + t.gone, ahead = lead ? -i * fore / 4 : 0;
        const dx = lead ? t.dx : p[k + 2], dz = lead ? t.dz : p[k + 3], px = (lead ? t.x : p[k]) + dx * ahead, pz = (lead ? t.z : p[k + 1]) + dz * ahead;
        const speed = lead ? t.speed : p[k + 4], push = Math.min(1.2, speed * speed / 17), white = Math.min(1, Math.max(0, speed - 0.6) / 2.4), from = back - ahead + fore; // (m behind the bow)
        if (push < 0.01) continue;
        const end = 1 - i / POINTS, wide = 0.25 * size + from * 0.33, crest = push * Math.exp(-from / 34) * size, way = 0.85;
        for (const e of [1, -1]) {
          // Two arms of short waves that run outwards and a little ahead
          const nx = dx * 0.45 - dz * e * way, nz = dz * 0.45 + dx * e * way, l = Math.hypot(nx, nz), sx = -dz * e, sz = dx * e;
          const r = 0.95 + from * 0.022, torn = 1 - 0.6 * Math.abs(Math.sin(i * 1.7 + e)); // (they break here and there)
          this.spot(px + sx * wide, pz + sz * wide, r * 1.25, Math.min(0.85, white * 0.9 * Math.exp(-from / 13)) * (from > 4 ? torn : 1), crest * 0.85 * end, nx / l, nz / l, 0);
          this.spot(px + sx * (wide - 1.5 - from * 0.05), pz + sz * (wide - 1.5 - from * 0.05), r * 1.4, 0, crest * 0.45 * end, nx / l, nz / l, 0);
        }
        // What the rudder and the keel leave behind: froth, then a smooth lane
        const aft = back - t.length * 0.44;
        if (aft < 0 || lead) continue;
        const r = t.beam * 0.42 + Math.sqrt(aft) * 0.2 + aft * 0.012, old = 0.55 * Math.exp(-aft / 13) + 0.45 * Math.exp(-aft / 75), swirl = Math.sin(i * 2.1) * 0.35 * Math.min(1, aft / 4);
        this.spot(px - dz * swirl, pz + dx * swirl, r * 1.25, white * old * end, 0, 0, 0, Math.min(1, white * 1.2) * end);
        for (const e of [1, -1]) this.spot(px - dz * e * r * 0.85, pz + dx * e * r * 0.85, r * 0.55, white * Math.exp(-aft / 42) * end * 0.6, crest * 0.2, -dz * e, dx * e, 0);
      }
    }
    for (let k = 0; k < sum.length; k += 4) {
      data[k] = Math.min(255, sum[k] * 255);
      data[k + 1] = Math.min(255, Math.max(0, 128 + sum[k + 1] * 255));
      data[k + 2] = Math.min(255, Math.max(0, 128 + sum[k + 2] * 255));
      data[k + 3] = Math.min(255, sum[k + 3] * 255);
    }
    this.map.needsUpdate = true;
  }
}

let _froth = null;
const FROTH = 2.4; // m of its tile
/**
 * What holds foam together: the skins between bubbles. Red: a lace of large and small bubbles, green: fine froth, both 0 .. 1 with every
 * value as frequent as any other: where so much of the water is to be white, show what lies above 1 - much. Blue: loose noise
 */
function frothTexture() {
  if (_froth) return _froth;
  const n = 256, rand = mulberry32(61), data = new Uint8Array(n * n * 4).fill(255);
  /** How near one is to the skin between two bubbles, 0 .. 1, for so many bubbles across the tile */
  const skins = (cells, thick) => {
    const px = Float32Array.from({ length: cells * cells * 2 }, () => 0.15 + rand() * 0.7), big = Float32Array.from({ length: cells * cells }, () => rand() * 0.3), out = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = i / n * cells, y = j / n * cells, cx = Math.floor(x), cy = Math.floor(y);
        let a = 9, b = 9;
        for (let v = -1; v <= 1; v++) {
          for (let u = -1; u <= 1; u++) {
            const k = ((cy + v + cells) % cells) * cells + (cx + u + cells) % cells, d = Math.hypot(cx + u + px[k * 2] - x, cy + v + px[k * 2 + 1] - y) - big[k];
            if (d < a) { b = a; a = d; } else if (d < b) b = d;
          }
        }
        out[j * n + i] = Math.max(0, 1 - (b - a) / thick);
      }
    }
    return out;
  };
  const loose = (cells) => { // (smooth noise on the same tile)
    const at = Float32Array.from({ length: cells * cells }, () => rand()), out = new Float32Array(n * n), s = (t) => t * t * (3 - 2 * t);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = i / n * cells, y = j / n * cells, cx = Math.floor(x), cy = Math.floor(y), u = s(x - cx), v = s(y - cy), g = (a, b) => at[((cy + b) % cells) * cells + (cx + a) % cells];
        out[j * n + i] = (g(0, 0) * (1 - u) + g(1, 0) * u) * (1 - v) + (g(0, 1) * (1 - u) + g(1, 1) * u) * v;
      }
    }
    return out;
  };
  const a = skins(6, 0.55), b = skins(14, 0.6), c = skins(33, 0.7), soft = loose(5), fine = loose(17), order = new Uint32Array(n * n);
  const spread = (field, channel) => { // every value as often as any other
    for (let k = 0; k < order.length; k++) order[k] = k;
    order.sort((p, q) => field[p] - field[q]);
    for (let k = 0; k < order.length; k++) data[order[k] * 4 + channel] = k / order.length * 255.99;
  };
  spread(a.map((v, k) => v * v * 0.8 + b[k] * 0.42 + c[k] * 0.24 + soft[k] * 0.75 + fine[k] * 0.3), 0);
  spread(c.map((v, k) => v * 0.7 + b[k] * 0.45 + fine[k] * 0.5), 1);
  for (let k = 0; k < order.length; k++) data[k * 4 + 2] = (soft[k] * 0.6 + fine[k] * 0.4) * 255;
  _froth = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  Object.assign(_froth, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
  return _froth;
}

const FIGURES = PHONE ? 5 : 8; // so many who stand in the water are seen again in it
const _at = new THREE.Matrix4(), _way = new THREE.Vector3();
/** A plain hull for whoever has no profile of its own: pointed at both ends, one metre from its middle to each side and end */
function plainProfile() {
  const n = 32, data = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1) * 2.4 - 1.2;
    data[i * 4] = THREE.DataUtils.toHalfFloat(Math.max(0, 1 - Math.abs(x) ** 3));
    data[i * 4 + 1] = THREE.DataUtils.toHalfFloat(1 - Math.abs(x));
  }
  const map = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function createSea(environment) {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0, transparent: true });
  mat.name = 'Sea';
  mat.envMap = environment;
  mat.envMapIntensity = 1.0;
  // What it mirrors lies on the water with all its strength, however clear it is: only its own colour thins out with the depth
  Object.assign(mat, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
  const home = { fine: { ...FINE, map: heightMap(FINE) }, coarse: { ...COARSE, map: heightMap(COARSE) } }, waveTex = getWaterWaveTexture();
  const fine = texture(home.fine.map), coarse = texture(home.coarse.map), fineAt = uniform(new THREE.Vector3()), coarseAt = uniform(new THREE.Vector3());
  const clock = uniform(0), strength = uniform(0);
  const lift = uniform(0); // the surface is drawn this much higher than the water stands: then the map of depths draws the water's edge, not the coarser mesh of the beach
  // The hull of the boat one is aboard of: no water inside it. Where it is; from the world into its own metres; its shape (hullProfile in
  // boats.js); how far it has run through the water and how fast it goes
  const plain = plainProfile(), shape = texture(plain), hullAt = uniform(new THREE.Vector2(1e6, 0)), hullIn = uniform(new THREE.Matrix4());
  const hullBox = uniform(new THREE.Vector4(-1, 1, 0, 1)), hullWide = uniform(1), hullRun = uniform(0), hullSpeed = uniform(0);
  const wake = new WakeMap(), wakeMap = texture(wake.map), wakeAt = uniform(new THREE.Vector3(1e6, 1e6, WAKE * WAKE_CELL));
  const breeze = uniform(0), blown = uniform(new THREE.Vector2()), caps = uniform(0), front = uniform(new THREE.Vector3(0, 0, -1)); // cat's paws, how far they have run, and breaking crests
  const figures = uniform(0), figureAt = uniformArray(Array.from({ length: FIGURES }, () => new THREE.Vector4(1e6, 0, 1, 1))), figureLook = uniformArray(Array.from({ length: FIGURES }, () => new THREE.Vector4()));
  const xz = positionWorld.xz, away = length(positionWorld.sub(cameraPosition)).toVar();

  // x: how deep it is, y: how far the shore
  const bed = Fn(() => {
    const at = xz.sub(fineAt.xy).div(fineAt.z).toVar(), edge = min(min(at.x, at.y), min(at.x.oneMinus(), at.y.oneMinus()));
    const far = coarse.sample(xz.sub(coarseAt.xy).div(coarseAt.z)).level(0).xy;
    return mix(far, fine.sample(at).level(0).xy, smoothstep(0.0, 0.05, edge));
  })().toVar();
  const off = bed.y.negate();
  const lap = lapAt(xz, off).toVar();
  // Ripples of a hand's height that run in and stand up before they break. x y their slope, z their height, -1 .. 1
  const inward = Fn(() => {
    const out = vec3(0).toVar();
    If(off.lessThan(16).and(off.greaterThan(-3)), () => {
      const at = xz.sub(fineAt.xy).div(fineAt.z), e = 1.5, D = (x, z) => fine.sample(at.add(vec2(x, z).div(fineAt.z))).level(0).y;
      const way = vec2(D(e, 0).sub(D(-e, 0)), D(0, e).sub(D(0, -e))).div(2 * e).clamp(-1, 1), k = 2.3, bent = tableNoise(xz.mul(0.16).add(9)).toVar();
      const phase = off.mul(k).add(time.mul(1.7)).add(bent.x.mul(9)).add(bent.y.mul(4)).toVar(), high = smoothstep(16.0, 3.0, off).mul(bent.z.mul(0.9).add(0.2)).toVar(), up = sin(phase).toVar();
      // (steeper on the side that looks to the shore)
      out.assign(vec3(way.mul(cos(phase.add(up.mul(0.5)))).mul(high).mul(-0.022 * k), up.mul(high)));
    });
    return out;
  })().toVar();
  const depth = positionWorld.y.sub(lift).sub(bed.x).add(lap.mul(LAP).mul(smoothstep(12.0, 0.0, off))).add(inward.z.mul(0.012)).toVar();

  // How far it is to the hull (m): out from its side, and from its stem or stern; far more than that where there is none
  const beside = Fn(() => {
    const d = vec4(99, 99, 0, 0).toVar();
    If(length(xz.sub(hullAt)).lessThan(12), () => {
      const p = hullIn.mul(vec4(positionWorld, 1)).xyz, at = vec2(p.x.sub(hullBox.x).div(hullBox.y.sub(hullBox.x)), p.y.sub(hullBox.z).div(hullBox.w.sub(hullBox.z)));
      const half = shape.sample(clamp(at, 0.002, 0.998)).level(0).xy;
      d.assign(vec4(p.z.abs().sub(half.x.mul(hullWide)), half.y.negate(), p.x, p.z));
    });
    return d;
  })().toVar();
  mat.maskNode = max(beside.x, beside.y).greaterThan(-0.025);
  // What the boats have left in the water: x foam, yz slopes, w how smooth it is
  const left = Fn(() => {
    const at = xz.sub(wakeAt.xy).div(wakeAt.z).toVar(), edge = min(min(at.x, at.y), min(at.x.oneMinus(), at.y.oneMinus())).toVar(), out = vec4(0).toVar();
    If(edge.greaterThan(0), () => {
      const w = wakeMap.sample(at).level(0);
      out.assign(vec4(w.x, w.yz.sub(128 / 255), w.w).mul(smoothstep(0.0, 0.08, edge)));
    });
    return out;
  })().toVar();
  // Cat's paws: the breeze does not touch the water evenly
  const paws = Fn(() => {
    const p = float(0).toVar();
    If(breeze.greaterThan(0.01), () => {
      const n = tableNoise(xz.sub(blown).mul(0.017)).x.mul(0.62).add(tableNoise(xz.sub(blown.mul(1.12)).mul(vec2(0.049, 0.043))).y.mul(0.38));
      // (a new wind comes over the water as a dark line, and all is rough behind it)
      const past = xz.dot(front.xy).sub(front.z).add(n.sub(0.5).mul(34)).toVar(), rough = smoothstep(0.0, 16.0, past).mul(smoothstep(300.0, 50.0, past).mul(0.66).add(0.34));
      p.assign(smoothstep(0.46, 0.78, n).mul(breeze).mul(smoothstep(3.0, 40.0, off)).mul(smoothstep(900.0, 60.0, away).mul(0.75).add(0.25)));
      p.assign(max(p, rough.mul(front.x.abs().add(front.y.abs()).greaterThan(0).select(1.75, 0)).mul(n.mul(0.6).add(0.6))));
    });
    return p;
  })().toVar();

  // (how long and wide a pixel is on the water)
  // (a telephone reckons it for calm water: taken from the mesh, whose far cells are large and tilt with the swell, one cell or another flashed up as a pale block)
  const flat = xz.sub(cameraPosition.xz).div(max(length(xz.sub(cameraPosition.xz)), 1e-3)).toVar(), across = away.mul(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y)).toVar();
  const gx = (PHONE ? vec2(flat.y.negate(), flat.x).mul(across) : dFdx(xz)).toVar(), gy = (PHONE ? flat.mul(across).mul(away.div(max(cameraPosition.y.abs(), 0.3)).clamp(1, 4000)) : dFdy(xz)).toVar(), long = max(length(gx), length(gy)).toVar();
  // vec4(mean slope x, z, unresolved slope variance, crest height)
  const waves = Fn(() => {
    const gust = smoothstep(0.2, 0.8, tableNoise(xz.mul(0.0067).add(vec2(time.mul(0.011), time.mul(-0.007)))).x);
    const energy = mix(float(0.45), float(1.25), gust).mul(mix(float(0.35), float(1.15), smoothstep(4.0, 260.0, off))).mul(paws.mul(0.75).add(1)).mul(strength.mul(0.42).add(1)).mul(left.w.mul(-0.6).add(1)).toVar(); // (the wind that raises the swell raises the chop on it)
    const slope = vec2(0).toVar(), variance = energy.mul(energy).mul(PHONE ? strength.mul(0.0024).add(0.0008) : strength.mul(0.0005).add(0.0002)).toVar(), crest = float(0).toVar();
    for (const [L, turn, sigma] of WAVES) {
      const c = Math.cos(turn), s = Math.sin(turn), speed = 0.7 * Math.sqrt(L / 9) / L;
      const at = vec2(xz.x.mul(c).sub(xz.y.mul(s)), xz.x.mul(s).add(xz.y.mul(c))).div(L).sub(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(time));
      const w = texture(waveTex, at), amp = energy.mul(sigma);
      slope.addAssign(vec2(w.x.mul(c).add(w.y.mul(s)), w.y.mul(c).sub(w.x.mul(s))).mul(amp));
      variance.addAssign(max(w.z.sub(dot(w.xy, w.xy)), 0).mul(amp.mul(amp)));
      crest.addAssign(w.w.mul(sigma));
    }
    // (crests are narrow and steep, troughs wide and flat; but not so much that the water looks crumpled)
    return vec4(slope.mul(clamp(crest.mul(mix(float(1.8), float(0.7), strength.min(1))).add(1), 0.7, 1.4)), variance, crest.mul(6));
  })().toVar();
  // The waves lift the surface itself, each as far off as the mesh can follow it
  const phase = (p, s) => p.x.mul(s.x).add(p.y.mul(s.z)).sub(clock.mul(s.w)).add(s.phase);
  /** The heap of water a boat pushes before it, the hollow along its side and the heap behind: m, at p */
  const pushed = (p) => {
    const q = hullIn.mul(vec4(p.x, positionLocal.y, p.y, 1)).xyz.toVar(), size = hullBox.y.sub(hullBox.x), s = hullBox.y.sub(q.x).div(size).toVar();
    const half = shape.sample(clamp(vec2(s.oneMinus(), hullBox.z.negate().div(hullBox.w.sub(hullBox.z))), 0.002, 0.998)).level(0).x.mul(hullWide);
    const out = q.z.abs().sub(half).max(0), push = clamp(hullSpeed.mul(hullSpeed).div(11), 0, 1.2), bell = (at, w) => exp(s.sub(at).div(w).pow(2).negate());
    return bell(0.09, 0.1).mul(0.36).add(bell(0.46, 0.2).mul(-0.13)).add(bell(1.02, 0.12).mul(0.17)).mul(push).mul(exp(out.mul(-1.5)));
  };
  mat.positionNode = Fn(() => {
    const p = positionLocal.add(modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz).xz.toVar(), up = float(0).toVar(), r = length(p.sub(cameraPosition.xz)).toVar();
    If(strength.greaterThan(0), () => {
      for (const s of SWELL) { const q = sin(phase(p, s)).mul(0.5).add(0.5); up.addAssign(q.mul(q).sub(0.375).mul(1.6 * s.a).mul(smoothstep(s.reach * 1.3, s.reach * 0.65, r))); }
      up.mulAssign(strength);
    });
    If(length(p.sub(hullAt)).lessThan(10).and(hullSpeed.greaterThan(0.5)), () => { up.addAssign(pushed(p)); });
    return positionLocal.add(vec3(0, up.add(lift), 0));
  })();
  // (xy their slope, z how near the crest one is, -0.6 .. 1, w: the slope of those that are too small to be seen, squared)
  const lean = Fn(() => {
    const sum = vec4(0).toVar();
    If(strength.greaterThan(0), () => {
      for (const s of SWELL) {
        const at = phase(xz, s).toVar(), q = sin(at).mul(0.5).add(0.5).toVar(), seen = smoothstep(0.6 * s.l, 0.2 * s.l, long).toVar();
        const slope = q.mul(cos(at)).mul(1.6 * s.a).mul(seen).toVar();
        sum.addAssign(vec4(slope.mul(s.x), slope.mul(s.z), q.mul(q).sub(0.375).mul(1.6 * s.a / HIGHEST).mul(seen), seen.oneMinus().mul((s.a * s.k) ** 2 * 0.4)));
      }
    });
    return vec4(sum.xy.mul(strength), sum.z, sum.w.mul(strength).mul(strength));
  })().toVar();
  const tilt = vec2(waves.x.add(lean.x).add(left.y).add(inward.x), waves.y.add(lean.y).add(left.z).add(inward.y)).toVar(), rough = waves.z.add(lean.w).toVar();
  const facing = normalize(vec3(tilt.x.negate(), 1, tilt.y.negate())).toVar();
  mat.normalNode = cameraViewMatrix.transformDirection(facing);

  // Foam: the skins of bubbles, closed where it is fresh and torn to lace as it ages. much: how much of the water is white
  const loose = xz.add(tableNoise(xz.mul(0.7).add(time.mul(0.04))).xy.sub(0.5).mul(0.5)).toVar(), skin = texture(frothTexture(), loose.div(FROTH)).toVar(), skin2 = texture(frothTexture(), vec2(loose.x.mul(0.6).sub(loose.y.mul(0.8)), loose.x.mul(0.8).add(loose.y.mul(0.6))).div(FROTH * 0.41).add(time.mul(0.012))).toVar();
  const lace = skin.x.mul(0.66).add(skin2.y.mul(0.34)).toVar(), finer = skin.y.mul(0.5).add(skin2.y.mul(0.5)).toVar(), blurred = smoothstep(0.05, 0.6, long).toVar();
  const froth = (much, fine = 0) => { const low = float(much).oneMinus(), soft = mix(float(0.15), float(0.5), blurred); return smoothstep(low.sub(soft.mul(0.7)), low.add(soft), mix(lace, finer, fine)).mul(smoothstep(0.0, 0.12, much)).mul(float(much).mul(0.5).add(0.55).min(1)); }; // (what is thin lets the water show)
  const foam = Fn(() => {
    const white = froth(left.x.mul(0.95), 0.4).toVar(); // (the wakes)
    // At the edge of the water: a closed band while a wave runs up, densest where it stops; a wide thin lace is left lying as it runs back
    If(depth.lessThan(0.11).and(off.lessThan(9)), () => {
      const at = lapPhase(xz, off).toVar(), rises = cos(at).mul(0.5).add(0.5), stops = smoothstep(0.55, 1.0, sin(at)), patchy = tableNoise(xz.mul(0.31).add(time.mul(0.02))).toVar();
      const band = smoothstep(0.034, 0.004, depth).mul(max(rises.mul(0.62), stops.mul(0.85)).add(0.12)).mul(patchy.y.mul(0.8).add(0.5)), after = smoothstep(0.1, 0.02, depth).mul(rises.oneMinus()).mul(patchy.z.mul(0.5).add(0.2));
      const second = smoothstep(0.45, 1.0, inward.z).mul(smoothstep(0.02, 0.05, depth)).mul(smoothstep(0.35, 0.7, patchy.x)).mul(0.62);
      white.assign(max(white, froth(max(max(band, after), second).clamp(0, 0.92)).mul(smoothstep(0.0, 0.006, depth))));
    });
    // Along the hull it streams aft, and is thrown up at the bow
    If(beside.x.lessThan(4).and(hullSpeed.greaterThan(0.1)), () => {
      const out = max(max(beside.x, beside.y), 0).toVar(), run = vec2(beside.z.add(hullRun), beside.w), push = clamp(hullSpeed.sub(0.4).div(3), 0, 1.1).toVar();
      const stream = tableNoise(run.mul(vec2(0.7, 2.2))).x.mul(0.6).add(tableNoise(run.mul(vec2(2.1, 5.0))).y.mul(0.4)), fore = smoothstep(0.6, 5.2, beside.z);
      const wide = mix(float(0.55), float(2.1), fore.mul(fore)).mul(push).add(0.05).mul(stream.mul(0.9).add(0.5)).toVar();
      white.assign(max(white, froth(smoothstep(wide, wide.mul(0.1), out).mul(mix(float(0.72), float(1.05), fore)).mul(smoothstep(0.02, 0.25, push)).mul(stream.mul(0.5).add(0.68)), fore.mul(0.5))));
    });
    // Crests that break in the wind, the froth they leave on their backs, and thin streaks of it along the wind
    If(caps.greaterThan(0.01).and(away.lessThan(PHONE ? 160 : 700)), () => {
      const along = vec2(xz.x.mul(Math.cos(WIND)).add(xz.y.mul(Math.sin(WIND))), xz.y.mul(Math.cos(WIND)).sub(xz.x.mul(Math.sin(WIND)))).toVar();
      const where = tableNoise(xz.sub(blown.mul(0.05)).mul(vec2(0.085, 0.075))).toVar(), short = tableNoise(along.mul(vec2(0.62, 0.2)).add(vec2(time.mul(-0.05), 0))).toVar(), often = smoothstep(0.5, 0.74, where.x.mul(0.45).add(short.w.mul(0.55))).mul(caps).toVar();
      const behind = (s) => fract(phase(xz, s).sub(Math.PI / 2).div(Math.PI * 2)).pow(5); // (1 just behind a crest, less and less towards the next)
      const breaks = smoothstep(0.26, 0.56, lean.z.add(clamp(waves.w, -1, 1).mul(0.05))).mul(often), old = behind(SWELL[2]).mul(0.5).add(behind(SWELL[3]).mul(0.5)).mul(often).mul(smoothstep(0.35, 0.7, tableNoise(along.mul(vec2(0.3, 1.7))).y)).mul(0.46);
      const streaks = smoothstep(0.6, 0.86, tableNoise(along.mul(vec2(0.035, 0.42)).add(vec2(0, where.y.mul(0.6)))).x).mul(0.17).mul(caps).mul(smoothstep(0.35, 0.7, where.z));
      // (near the eye one sees that what looked like a cap is a few small torn pieces, through which the water shows)
      const close = smoothstep(70.0, 12.0, away).toVar(), torn = smoothstep(0.42, 0.66, tableNoise(along.mul(vec2(1.9, 0.75)).add(vec2(time.mul(-0.09), 3.1))).x);
      white.assign(max(white, froth(max(max(breaks.mul(0.78), old), streaks).mul(mix(float(1), torn.mul(0.75).add(0.2), close)), 0.55).mul(close.mul(-0.42).add(1)).mul(smoothstep(PHONE ? 160.0 : 700.0, 40.0, away))));
    });
    return white;
  })().toVar();
  // (a shadow hardly shows on deep clear water)
  mat.receivedShadowNode = Fn(([shade]) => mix(shade, float(1), smoothstep(0.8, 3.0, depth).mul(0.62)));
  mat.roughnessNode = mix(clamp(pow(rough, 0.25), 0.08, 0.6), float(0.9), foam);

  // The way of sight through the water down to the bottom: at a flat angle it is longer, but the surface bends it down
  const view = normalize(cameraPosition.sub(positionWorld)).toVar(), mirror = pow(float(1).sub(clamp(dot(view, facing), 0, 1)), 5.0).mul(0.98).add(0.02).toVar();
  const path = max(depth, 0).div(clamp(view.y, 0, 1).pow(2).oneMinus().mul(0.565).oneMinus().sqrt()).toVar();
  const clear = exp(path.mul(-0.7)).toVar(), glow = clear.oneMinus().mul(smoothstep(0.0, 2.2, depth).mul(0.58).add(0.42)).toVar(); // how much of the bottom shows, and how much light the water itself throws back: little where it is shallow, or legs would turn pale in it
  const thin = smoothstep(0.0, 0.014, depth).toVar(); // (the water ends as a film, not as an edge)
  // Who stands in the water is seen again in it, upside down and broken by the ripples. rgb: the light, a: how much of the sky is hidden, and beyond 1 how near one looks past the hem
  const seen = Fn(() => {
    const out = vec4(0).toVar();
    If(figures.greaterThan(0).and(off.lessThan(40)), () => {
      const n = normalize(vec3(tilt.x.mul(-0.8), 1, tilt.y.mul(-0.8))), up = reflect(view.negate(), n).toVar(), flat = up.xz, l = max(dot(flat, flat), 1e-4).toVar();
      for (let i = 0; i < FIGURES; i++) {
        const f = figureAt.element(i), to = f.xy.sub(xz).toVar(), t = dot(to, flat).div(l).toVar(), high = up.y.abs().mul(t).div(f.w).toVar(), gap = length(to.sub(flat.mul(t))).div(f.z.mul(high.mul(-0.55).add(1.1)).mul(smoothstep(0.0, 0.22, high).mul(0.45).add(0.55))); // (narrow at the foot, where wet cloth clings)
        const hit = smoothstep(1.15, 0.75, gap).mul(smoothstep(1.04, 0.94, high)).mul(smoothstep(0.01, 0.09, t)).toVar(), c = figureLook.element(i);
        out.assign(mix(out, vec4(c.xyz, smoothstep(1.0, 0.4, t).add(1)), hit));
      }
    });
    return out;
  })().toVar();
  const hides = seen.w.min(1).toVar(), hem = smoothstep(1.0, 1.9, seen.w).toVar(), veil = hem.mul(-0.72).add(1).toVar(); // (in the shade of whoever stands there the water throws no light back and mirrors only dark cloth, or the hem would turn pale in it)
  const sun = skyUniforms.uSunColor, toSun = skyUniforms.uSunDir.xz.div(max(length(skyUniforms.uSunDir.xz), 1e-3)).toVar(), sunward = max(dot(view.xz.div(max(length(view.xz), 1e-3)), toSun).negate(), 0).toVar();
  // A telephone draws no small ripples, only their mean, and so the sun would lie over all the water in front of one. There the flashes keep to a way that leads to the sun, broad far off and narrow
  // before one's feet; near the eye they are fewer, larger and softer, with dark water between them
  const close = PHONE ? smoothstep(45.0, 5.0, away).toVar() : float(0), astray = view.x.mul(toSun.y).sub(view.z.mul(toSun.x)).div(mix(float(0.2), float(0.075), close)).toVar(), way = PHONE ? exp(astray.mul(astray).negate()).toVar() : float(1);
  mat.colorNode = Fn(() => {
    const broad = tableNoise(xz.mul(0.011).add(7.3)), weed = smoothstep(0.52, 0.72, tableNoise(xz.mul(0.034)).z.mul(0.6).add(broad.x.mul(0.4))).mul(smoothstep(0.7, 1.6, depth));
    const shallow = mix(color(0x2a6d69), color(0x5f9a84), exp(max(depth, 0).mul(-0.8)));
    const deep = mix(color(0x16414b), color(0x1d4d55), broad.y);
    const blue = mix(deep, mix(color(0x0b2f42), color(0x103a4b), broad.x), smoothstep(3.6, 8.0, depth));
    const water = mix(shallow, blue, smoothstep(1.4, 5.0, depth)).mul(paws.mul(-0.3).add(1))
      .add(color(0x5f9a96).mul(left.x.mul(0.7))).mul(weed.mul(-0.38).add(1)).mul(clamp(waves.w.add(lean.z.mul(3)), -1.5, 2.5).mul(0.08).add(1));
    return mix(water.mul(glow.mul(veil)), color(0xf1ede2).mul(skin2.x.mul(0.3).add(skin.z.mul(0.2)).add(0.62)), foam).mul(thin);
  })();
  mat.opacityNode = mix(float(1), clear, veil).mul(mirror.oneMinus()).mul(foam.oneMinus()).oneMinus().mul(thin);
  mat.emissiveNode = Fn(() => {
    // Light comes through the thin crests, most of all towards the sun
    const crest = clamp(lean.z.mul(1.25).add(waves.w.mul(0.07)).add(0.06), 0, 1.2).mul(strength.min(1)).add(inward.z.max(0).mul(0.05)).toVar();
    const through = color(0x1f9a86).mul(sun).mul(crest.mul(crest)).mul(sunward.pow(3).mul(0.26).add(0.03)).mul(float(1).sub(view.y.max(0).mul(0.6))).mul(smoothstep(0.4, 2.0, depth)).toVar();
    // Single sparks where a ripple happens to throw the sun into the eye: for every few points of the picture one ripple is asked, some times a second
    // (dashes, wider than high, as one sees every little mirror from the side; near the eye they are larger and fewer)
    const near = smoothstep(60.0, 4.0, away).toVar(), size = vec2(max(screenSize.y.div(200), 3.8), max(screenSize.y.div(420), 2.2)).toVar(), cell = floor(screenCoordinate.xy.div(size)).toVar(), own = hash2D(cell).toVar(), turn = time.mul(4.5).add(own.mul(7)).toVar(), when = floor(turn).toVar();
    const half = normalize(view.add(skyUniforms.uSunDir)), miss = half.xz.div(max(half.y, 0.05)).negate().sub(tilt).toVar(), spread = rough.add(0.0035).toVar();
    const chance = exp(dot(miss, miss).div(spread).negate()).div(spread).mul(0.0085).mul(smoothstep(1.0, 45.0, away).mul(0.88).add(0.12)).min(0.7), lucky = hash2D(cell.add(when.mul(19.7).add(3))).add(own.div(256)).add(1e-5).lessThan(PHONE ? chance.mul(way).mul(close.mul(-0.7).add(1)) : chance); // (that hash has 256 steps, too few for what is rare)
    const place = fract(screenCoordinate.xy.div(size)).sub(0.5).sub(vec2(hash2D(cell.add(when.mul(7.1))), hash2D(cell.add(when.mul(3.3).add(50)))).sub(0.5).mul(0.5));
    const spark = lucky.select(smoothstep(0.5, 0.1, length(place.mul(vec2(1, near.mul(0.5).add(1))))).mul(sin(fract(turn).mul(Math.PI))).mul(hash2D(cell.add(when.mul(5.3).add(90))).add(0.35)), 0).mul(sun).mul(3.4);
    return through.add(spark).mul(foam.oneMinus()).add(seen.xyz.mul(hides).mul(mirror).mul(hem.mul(-0.9).add(1))).mul(thin);
  })();
  // The sun in the water is no sheet of light but many small mirrors that turn, each of which shows it for a moment. They are as large as a few
  // points of the picture, whatever the distance: round on the water, and so drawn out into dashes where one looks along it. Far off they are
  // too many to be told apart and run together
  const mirrors = Fn(() => {
    const level = log2(max(min(length(gx), length(gy)), 1e-4).mul(PHONE ? close.mul(4.5).add(4) : float(4.6))).toVar(), low = floor(level).toVar();
    const at = (k) => {
      const p = xz.div(exp2(k)).add(k.mul(17.3)).toVar(), t = time;
      return smoothstep(PHONE ? close.mul(0.06).add(0.52) : float(0.52), PHONE ? close.mul(0.1).add(0.8) : float(0.8), tableNoise(p.add(vec2(t.mul(1.3), t.mul(-0.8)))).x.mul(0.5).add(tableNoise(vec2(p.y.mul(1.31), p.x.mul(-1.31)).add(vec2(t.mul(-1.1), t.mul(1.6)))).z.mul(0.5))).pow(1.35); // (few of them flash, most only gleam)
    };
    return mix(float(0.8), mix(at(low), at(low.add(1)), smoothstep(0.25, 0.75, level.sub(low))).mul(4.4).add(0.03), smoothstep(3.6, 1.2, long.div(exp2(level))));
  })().toVar();
  // Haze lies on what the water itself shows, not on what shines through it, which has its own already: with it twice, a black hem under the water was pale
  mat.setupFog = (builder, out) => {
    if (!builder.fogNode) return out;
    const own = vec4(out).toVar(), a = own.a.max(0.004).toVar();
    output.assign(vec4(own.rgb.div(a), own.a));
    return vec4(vec4(builder.fogNode.toVar()).rgb.mul(a), own.a);
  };
  mat.setupLightingModel = () => new WaterLight(PHONE ? mirrors.mul(way.mul(0.97).add(0.03)) : mirrors);
  mat.setupSpecular = function () {
    const sky = hides.mul(-0.9).add(1).mul(hem.mul(-0.9).add(1)).toVar();
    specularColor.assign(vec3(0.02).mul(thin).mul(sky));
    specularColorBlended.assign(vec3(0.02).mul(thin).mul(sky));
    // (steep little waves mirror less of the bright low sky: of a rough sea one sees the sides that look at the eye)
    specularF90.assign(paws.mul(-0.26).add(1).mul(strength.mul(-0.42).add(1)).mul(sky).mul(thin));
  };

  // Rings around the camera that widen outwards: on one huge triangle the depth is so coarse that hulls stand half a metre out
  // of the water, and the swell needs its corners
  const rings = (sides, first, wider) => {
    const radii = [0];
    for (let r = first; r < 14000; r = Math.max(r + first, r * wider)) radii.push(r);
    const geometry = new THREE.RingGeometry(0, 1, sides, radii.length - 1).rotateX(-Math.PI / 2), at = geometry.attributes.position;
    for (let i = 0; i < at.count; i++) {
      const ring = Math.floor(i / (sides + 1)), turn = (i % (sides + 1)) / sides * Math.PI * 2;
      at.setXYZ(i, Math.cos(turn) * radii[ring], 0, -Math.sin(turn) * radii[ring]);
    }
    geometry.computeBoundingSphere();
    return geometry;
  };
  const harbour = rings(PHONE ? 60 : 80, 1.4, 1.1);
  let open = null; // (finer, for the waves of the open sea)
  const mesh = new THREE.Mesh(harbour, mat);
  mesh.name = 'Sea';
  mesh.receiveShadow = true;
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;

  const out = { x: NaN, z: 0 }, nobody = new THREE.Vector4(1e6, 0, 1, 1); // where the camera was in the last picture
  let since = 1;
  const sea = {
    mesh, tide: 0, strength: 0, time: 0,
    /** The trails (Trail) of the boats under way, which show as wakes round the visitor */
    wakes: new Set(),
    setTide(metres) { sea.tide = tide.value = mesh.position.y = metres; },
    setLift(metres) { lift.value = metres; },
    /** How strong the swell is: 0 in the harbour, 1 a fresh breeze out at sea. The crests begin to break from about 0.4 */
    setSwell(s) {
      sea.strength = strength.value = s;
      caps.value = Math.min(1, Math.max(0, (s - 0.35) / 0.4));
    },
    /**
     * Dark gusts that run over the water: how plain they are (0 none .. 1), and the wind (m/s towards x and z) that drives them; dt
     * since the last call. line: { x, z, at }: a new wind has come as far as the points whose x * line.x + z * line.z is `at`, and blows beyond
     */
    setBreeze(much, x = 0, z = 0, dt = 0, line = null) {
      if (line) front.value.set(line.x, line.z, line.at); else front.value.set(0, 0, 1);
      breeze.value = much;
      blown.value.x += x * dt;
      blown.value.y += z * dt;
    },
    /** Which sea bed lies under the water, as maps of land.js: { x0, z0, size, n, sample(x, z) => [height, metres inland] }; none: Muharraq's. waves: with a finer mesh, for the open sea */
    setBed(near = null, wide = null, { waves = false } = {}) {
      mesh.geometry = waves ? (open ||= rings(PHONE ? 120 : 288, PHONE ? 0.5 : 0.25, PHONE ? 1.052 : 1.022)) : harbour;
      sea.setFigures([]);
      lift.value = near ? 0 : 0.05; // (so that the beach does not show its triangles at the water's edge)
      for (const [node, at, bed] of [[fine, fineAt, near], [coarse, coarseAt, wide || (near ? null : home.coarse)]]) {
        const it = bed || (node === fine ? home.fine : home.coarse);
        it.map ||= heightMap(it);
        node.value = it.map;
        at.value.set(it.x0, it.z0, it.size);
      }
    },
    /** Who stands in the water or close to it and is mirrored there: [{ x, z, wide, high, color }], m from the middle to the side and over the water, the light that comes from them */
    setFigures(list) {
      figures.value = Math.min(list.length, FIGURES);
      for (let i = 0; i < FIGURES; i++) {
        const f = list[i];
        if (!f) { figureAt.array[i].copy(nobody); continue; }
        figureAt.array[i].set(f.x, f.z, f.wide, f.high);
        figureLook.array[i].set(f.color.r, f.color.g, f.color.b, 1);
      }
    },
    /**
     * Keeps the water out of a hull whose middle is at (x, z) and whose bow points `turn` from +x towards +z; null: no hull. With
     * `frame` (its Object3D, up to date) and `profile` (hullProfile in boats.js) also when it heels and pitches; `speed` (m/s) and
     * `run` (m it has come) make the froth along its sides
     */
    setHull(hull) {
      if (!hull) return void hullAt.value.set(1e6, 0);
      const { profile, frame, length, beam } = hull;
      hullAt.value.set(hull.x, hull.z);
      if (frame) hullIn.value.copy(frame.matrixWorld).invert(); else hullIn.value.makeRotationY(hull.turn).multiply(_at.makeTranslation(-hull.x, 0, -hull.z));
      shape.value = profile?.map || plain;
      hullBox.value.set(...(profile ? [profile.x0, profile.x1, profile.y0, profile.y1] : [length * -0.6, length * 0.6, -1, 1]));
      hullWide.value = profile ? 1 : beam / 2;
      hullSpeed.value = Math.abs(hull.speed || 0);
      hullRun.value = (hull.run || 0) % 1000;
    },
    /** The surface at (x, z) now; far from the camera the waves are drawn flat, and are so here too. least: only waves so long (m), as what floats does not follow every ripple */
    heightAt(x, z, least = 0) {
      if (!sea.strength) return sea.tide;
      const r = out.x === out.x ? Math.hypot(x - out.x, z - out.z) : 0;
      let up = 0;
      for (const s of SWELL) {
        const t = Math.min(1, Math.max(0, (s.reach * 1.3 - r) / (s.reach * 0.65)));
        if (t && s.l > least) up += crested(Math.sin(x * s.x + z * s.z - sea.time * s.w + s.phase)) * s.a * t * t * (3 - 2 * t);
      }
      return sea.tide + up * sea.strength;
    },
    update(dt, camera) {
      sea.time += dt;
      clock.value = sea.time;
      mesh.position.x = out.x = camera.position.x;
      mesh.position.z = out.z = camera.position.z;
      if (!sea.wakes.size) return void wakeAt.value.setX(1e6);
      if ((since += dt) < 0.03) return; // (thirty times a second is enough)
      since = 0;
      camera.getWorldDirection(_way);
      const l = Math.hypot(_way.x, _way.z) || 1;
      wake.paint(sea.wakes, out.x + _way.x / l * 32, out.z + _way.z / l * 32);
      wakeAt.value.setX(wake.x0).setY(wake.z0);
    }
  };
  sea.setBed();
  return sea;
}

export { LAP, Trail, createSea, lapAt, lapPhase, raysAt, tide };
