import * as THREE from 'three/webgpu';
import {
  Fn, If, cameraPosition, cameraViewMatrix, modelWorldMatrix, positionLocal, clamp, color, cos, dot, exp, float, length, max, mix, min, normalize, positionWorld, pow, sin,
  smoothstep, specularColor, specularColorBlended, specularF90, texture, time, vec2, vec3, vec4, uniform
} from 'three/tsl';
import { getWaterWaveTexture, skyUniforms, tableNoise } from './engine/shading.js';
import { netTexture } from './engine/underwater.js';
import { COARSE, FINE, heightMap } from './land.js';
import { PHONE } from './stage.js';

// The sea: in the shelter of the islands a light chop over sand and beds of weed, clear enough in the shallows to see the
// bottom, with small waves running up the beach; outside them a swell that lifts the boats as well (heightAt). Boats keep the water
// out of their hulls (setHull) and leave their wakes in it (Trail, wakes); a breeze sends its dark gusts over it (setBreeze).

// Wind waves: [tile size (m), rotation (rad), RMS slope]
const WAVES = [[61, 0, 0.018], [23.3, 1.93, 0.024], [8.7, 4.07, 0.032], [3.3, 2.71, 0.04], ...(PHONE ? [] : [[1.23, 5.3, 0.05]])];

// The swell of the north-west wind: [length (m), bearing it runs to (rad from +x towards +z), height of the crest at strength 1 (m), phase]
const SWELL = [[34, 0.86, 0.3, 0], [19, 0.5, 0.15, 1.7], [11.5, 1.25, 0.075, 4.1]].map(([l, way, a, phase]) => {
  const k = Math.PI * 2 / l;
  return { x: Math.cos(way) * k, z: Math.sin(way) * k, a, phase, w: Math.sqrt(9.81 * k) };
}), HIGHEST = SWELL.reduce((sum, s) => sum + s.a, 0);

// What the beach under the water's edge has to know as well (ground.js)
const tide = uniform(0);
/** Each small wave runs up the sand and back, -1 .. 1; off: metres to the shore */
const lapAt = (xz, off) => sin(time.mul(0.9).add(off.mul(0.55)).add(tableNoise(xz.mul(0.11)).x.mul(5.0)));
const LAP = 0.035; // m
/** The net of sunlight that the waves throw on the bottom at xz (world), so many metres down; about 1 in the mean. gx, gy: how xz changes across the pixel */
const raysAt = (xz, deep, gx, gy) => {
  const soft = mix(float(5.0), float(1.0), smoothstep(0.03, 0.4, deep)), wide = smoothstep(0.02, 0.6, deep).mul(0.7).add(0.62);
  const a = texture(netTexture(), xz.div(1.9).add(vec2(0.021, 0.034).mul(time))).grad(gx.div(1.9).mul(soft), gy.div(1.9).mul(soft)).r;
  const b = texture(netTexture(), vec2(xz.x.mul(0.6).sub(xz.y.mul(0.8)), xz.x.mul(0.8).add(xz.y.mul(0.6))).div(2.7).add(vec2(-0.027, 0.016).mul(time))).grad(gx.div(2.7).mul(soft), gy.div(2.7).mul(soft)).g;
  return mix(float(1.0), min(a, b).mul(5.6), wide.mul(smoothstep(-0.03, 0.34, skyUniforms.uSunDir.y)).mul(skyUniforms.uSunColor.r.min(1))); // (faint under a low sun, and none when it has set)
};

// The wakes are painted into a small map of the water round the visitor: red: foam, green and blue: how the bow waves slope towards
// x and z, alpha: how smooth the water is that the keel has stirred
const WAKE = 192, WAKE_CELL = 0.7, POINTS = 44, STEP = 1.3; // points and metres of a cell; points of a trail and metres between them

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
        const speed = lead ? t.speed : p[k + 4], push = Math.min(1.2, speed * speed / 17), from = back - ahead + fore; // (m behind the bow)
        if (push < 0.01) continue;
        const end = 1 - i / POINTS, wide = 0.25 * size + from * 0.33, crest = push * Math.exp(-from / 26) * size, way = 0.85;
        for (const e of [1, -1]) {
          // Two arms of short waves that run outwards and a little ahead
          const nx = dx * 0.45 - dz * e * way, nz = dz * 0.45 + dx * e * way, l = Math.hypot(nx, nz), sx = -dz * e, sz = dx * e;
          const r = 0.95 + from * 0.022, torn = 1 - 0.55 * Math.abs(Math.sin(i * 1.7 + e)); // (they break here and there)
          this.spot(px + sx * wide, pz + sz * wide, r * 1.5, Math.min(1, push * 1.25 * Math.exp(-from / 9)) * (from > 6 ? torn : 1), crest * 0.85 * end, nx / l, nz / l, 0);
          this.spot(px + sx * (wide - 1.5 - from * 0.05), pz + sz * (wide - 1.5 - from * 0.05), r * 1.4, 0, crest * 0.45 * end, nx / l, nz / l, 0);
        }
        // What the rudder and the keel leave behind: froth, then a smooth lane
        const aft = back - t.length * 0.44;
        if (aft < 0 || lead) continue;
        const r = t.beam * 0.42 + Math.sqrt(aft) * 0.2, old = Math.exp(-aft / 15), swirl = Math.sin(i * 2.1) * 0.3 * Math.min(1, aft / 4);
        this.spot(px - dz * swirl, pz + dx * swirl, r * 1.25, Math.min(0.8, push * 0.95) * old * end, 0, 0, 0, Math.min(1, push * 1.4) * end);
        for (const e of [1, -1]) this.spot(px - dz * e * r * 0.85, pz + dx * e * r * 0.85, r * 0.55, Math.min(1, push) * Math.exp(-aft / 24) * end * 0.8, crest * 0.2, -dz * e, dx * e, 0);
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

  // vec4(mean slope x, z, unresolved slope variance, crest height)
  const waves = Fn(() => {
    const gust = smoothstep(0.2, 0.8, tableNoise(xz.mul(0.0067).add(vec2(time.mul(0.011), time.mul(-0.007)))).x);
    const energy = mix(float(0.45), float(1.25), gust).mul(mix(float(0.35), float(1.15), smoothstep(4.0, 260.0, off))).mul(paws.mul(0.75).add(1)).mul(strength.mul(0.85).add(1)).mul(left.w.mul(-0.6).add(1)).toVar(); // (the wind that raises the swell raises the chop on it)
    const slope = vec2(0).toVar(), variance = energy.mul(energy).mul(0.0009).toVar(), crest = float(0).toVar();
    for (const [L, turn, sigma] of WAVES) {
      const c = Math.cos(turn), s = Math.sin(turn), speed = 0.7 * Math.sqrt(L / 9) / L;
      const at = vec2(xz.x.mul(c).sub(xz.y.mul(s)), xz.x.mul(s).add(xz.y.mul(c))).div(L).add(vec2(Math.cos(0.3) * speed, Math.sin(0.3) * speed).mul(time));
      const w = texture(waveTex, at), amp = energy.mul(sigma);
      slope.addAssign(vec2(w.x.mul(c).add(w.y.mul(s)), w.y.mul(c).sub(w.x.mul(s))).mul(amp));
      variance.addAssign(max(w.z.sub(dot(w.xy, w.xy)), 0).mul(amp.mul(amp)));
      crest.addAssign(w.w.mul(sigma));
    }
    // (crests are narrow and steep, troughs wide and flat)
    return vec4(slope.mul(clamp(crest.mul(2.4).add(1), 0.55, 1.7)), variance, crest.mul(6));
  })().toVar();
  // The swell lifts the surface itself, near enough to be seen moving
  const calm = (p) => smoothstep(320.0, 90.0, length(p.sub(cameraPosition.xz))).mul(strength);
  const phase = (p, s) => p.x.mul(s.x).add(p.y.mul(s.z)).sub(clock.mul(s.w)).add(s.phase);
  mat.positionNode = Fn(() => {
    const p = positionLocal.add(modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz).xz.toVar(), up = float(0).toVar();
    for (const s of SWELL) up.addAssign(sin(phase(p, s)).mul(s.a));
    return positionLocal.add(vec3(0, up.mul(calm(p)).add(lift), 0));
  })();
  // (xy its slope, z how near the crest it is, -1 .. 1)
  const lean = Fn(() => {
    const slope = vec3(0).toVar();
    for (const s of SWELL) slope.addAssign(vec3(vec2(s.x, s.z).mul(cos(phase(xz, s))), sin(phase(xz, s)).mul(1 / HIGHEST)).mul(s.a));
    return vec3(slope.xy.mul(calm(xz)), slope.z);
  })().toVar();
  mat.normalNode = cameraViewMatrix.transformDirection(normalize(vec3(waves.x.add(lean.x).add(left.y).add(inward.x).negate(), 1, waves.y.add(lean.y).add(left.z).add(inward.y).negate())));

  // The last centimetres of a wave are foam, and leave a lace of it behind
  const foam = Fn(() => {
    // (froth holds together along the edges of bubbles: a net of lines that is closed where it is fresh and falls apart as it ages)
    const bent = xz.add(tableNoise(xz.mul(0.9).add(time.mul(0.03))).xy.sub(0.5).mul(0.9)).toVar();
    const net = (k, drift) => tableNoise(bent.mul(k).add(time.mul(drift))).x.sub(0.5).abs().mul(-4.4).add(1).max(0);
    const torn = net(0.95, 0.02).mul(0.42).add(net(2.3, -0.03).mul(0.34)).add(net(6.1, 0.05).mul(0.27)).add(tableNoise(xz.mul(17)).y.mul(0.14)).toVar();
    const froth = (much) => { const low = mix(float(0.98), float(0.1), much.pow(0.8)); return smoothstep(low, low.add(0.27), torn).mul(smoothstep(0.02, 0.3, much)).mul(tableNoise(xz.mul(3.9)).z.mul(0.5).add(0.5)); };
    // At the edge it is fresh while the water runs up, and a thin lace of it is left lying as it runs back
    const shore = float(0).toVar();
    If(depth.lessThan(0.09).and(off.lessThan(9)), () => {
      const runs = cos(time.mul(0.9).add(off.mul(0.55)).add(tableNoise(xz.mul(0.11)).x.mul(5.0))).mul(0.5).add(0.5), patchy = tableNoise(xz.mul(0.31).add(time.mul(0.02))).toVar();
      const line = smoothstep(0.045, 0.012, depth).mul(smoothstep(0.0, 0.006, depth)).mul(runs.mul(0.75).add(0.3)).mul(patchy.y.mul(1.2).add(0.25));
      const second = smoothstep(0.5, 1.0, inward.z).mul(smoothstep(0.02, 0.05, depth)).mul(smoothstep(0.35, 0.7, patchy.x)).mul(0.62), much = max(line, second).clamp(0, 1).toVar();
      const lace = net(4.7, 0.07).mul(0.4).add(net(10.3, -0.09).mul(0.36)).add(net(23, 0.12).mul(0.24)).toVar(), low = mix(float(0.86), float(0.22), much).toVar();
      shore.assign(smoothstep(low, low.add(0.2), lace).mul(smoothstep(0.03, 0.3, much)).mul(0.92));
    });
    // Froth along the hull, streaming aft; the wakes; crests that break in the wind. All torn to lace by the same noise
    shore.assign(max(shore, froth(left.x).mul(0.9)));
    If(beside.x.lessThan(3).and(hullSpeed.greaterThan(0.1)), () => {
      const out = max(max(beside.x, beside.y), 0).toVar(), run = vec2(beside.z.add(hullRun), beside.w);
      const stream = tableNoise(run.mul(vec2(0.9, 2.6))).x.mul(0.6).add(tableNoise(run.mul(vec2(2.6, 6.0))).y.mul(0.4)), push = clamp(hullSpeed.mul(hullSpeed).div(15), 0, 1.15);
      const fore = smoothstep(-1.0, 4.6, beside.z), wide = mix(float(0.42), float(0.95), fore).mul(push).add(0.05);
      shore.assign(max(shore, smoothstep(wide, wide.mul(0.12), out.add(stream.sub(0.5).mul(wide).mul(1.5))).mul(mix(float(0.62), float(1), fore)).mul(smoothstep(0.02, 0.25, push))));
    });
    If(caps.greaterThan(0.01), () => {
      const where = tableNoise(xz.sub(blown.mul(0.06)).mul(vec2(0.36, 0.27)).add(time.mul(0.02))).x.mul(0.55).add(tableNoise(xz.mul(0.83)).w.mul(0.45));
      const breaks = smoothstep(0.54, 0.82, where).mul(smoothstep(0.05, 0.6, lean.z.add(clamp(waves.w, -1, 1).mul(0.16)))).mul(caps).mul(smoothstep(0.0, 0.5, paws.add(0.35))).toVar();
      shore.assign(max(shore, froth(breaks.mul(0.58)).mul(smoothstep(420.0, 60.0, away))));
    });
    return shore;
  })().toVar();
  // (a shadow hardly shows on deep clear water)
  mat.receivedShadowNode = Fn(([shade]) => mix(shade, float(1), smoothstep(0.8, 3.0, depth).mul(0.62)));
  mat.roughnessNode = mix(clamp(pow(waves.z, 0.25), 0.08, 0.6), float(0.9), foam);

  // The way of sight through the water down to the bottom: at a flat angle it is longer, but the surface bends it down
  const view = normalize(cameraPosition.sub(positionWorld)).toVar(), mirror = pow(float(1).sub(clamp(view.y, 0, 1)), 5.0).mul(0.98).add(0.02).toVar();
  const path = max(depth, 0).div(clamp(view.y, 0, 1).pow(2).oneMinus().mul(0.565).oneMinus().sqrt()).toVar();
  const clear = exp(path.mul(-0.7)).toVar(), glow = clear.oneMinus().mul(smoothstep(0.0, 2.2, depth).mul(0.58).add(0.42)).toVar(); // how much of the bottom shows, and how much light the water itself throws back: little where it is shallow, or legs would turn pale in it
  const thin = smoothstep(0.0, 0.014, depth).toVar(); // (the water ends as a film, not as an edge)
  mat.colorNode = Fn(() => {
    const broad = tableNoise(xz.mul(0.011).add(7.3)), weed = smoothstep(0.52, 0.72, tableNoise(xz.mul(0.034)).z.mul(0.6).add(broad.x.mul(0.4))).mul(smoothstep(0.7, 1.6, depth));
    const shallow = mix(color(0x2a6d69), color(0x5f9a84), exp(max(depth, 0).mul(-0.8)));
    const deep = mix(color(0x16414b), color(0x1d4d55), broad.y);
    const blue = mix(deep, mix(color(0x0f3346), color(0x15404f), broad.x), smoothstep(5.0, 11.0, depth)); // (deeper than off Muharraq)
    // Light comes through the crests, most of all towards the sun
    const towards = max(dot(view.xz.normalize(), skyUniforms.uSunDir.xz.normalize()).negate(), 0).pow(2), crest = clamp(waves.w.mul(0.3).add(lean.z.mul(strength).mul(0.9)).add(inward.z.mul(0.4)), 0, 1.4).toVar();
    const water = mix(shallow, blue, smoothstep(1.4, 5.0, depth)).mul(paws.mul(-0.3).add(1))
      .add(color(0x5f9a96).mul(left.x.mul(0.42))).add(color(0x2f8f84).mul(crest.pow(2)).mul(towards.mul(0.5).add(0.12))).mul(weed.mul(-0.38).add(1)).mul(clamp(waves.w, -1.5, 2.5).mul(0.07).add(1));
    return mix(water.mul(glow), color(0xf1ede2), foam).mul(thin);
  })();
  mat.opacityNode = clear.mul(mirror.oneMinus()).mul(foam.oneMinus()).oneMinus().mul(thin);
  mat.setupSpecular = function () {
    specularColor.assign(vec3(0.02).mul(thin));
    specularColorBlended.assign(vec3(0.02).mul(thin));
    specularF90.assign(paws.mul(-0.26).add(1).mul(thin)); // (steep little waves mirror less of the bright low sky)
  };

  // Rings around the camera that widen outwards: on one huge triangle the depth is so coarse that hulls stand half a metre out
  // of the water, and the swell needs its corners
  const radii = [0], sides = PHONE ? 72 : 96;
  for (let r = 1.2; r < 14000; r = Math.max(r + 1.4, r * 1.085)) radii.push(r);
  const geometry = new THREE.RingGeometry(0, 1, sides, radii.length - 1).rotateX(-Math.PI / 2), at = geometry.attributes.position;
  for (let i = 0; i < at.count; i++) {
    const ring = Math.floor(i / (sides + 1)), turn = (i % (sides + 1)) / sides * Math.PI * 2;
    at.setXYZ(i, Math.cos(turn) * radii[ring], 0, -Math.sin(turn) * radii[ring]);
  }
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = 'Sea';
  mesh.receiveShadow = true;
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;

  const out = { x: NaN, z: 0 }; // where the camera was in the last picture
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
    /** Which sea bed lies under the water, as maps of land.js: { x0, z0, size, n, sample(x, z) => [height, metres inland] }; none: Muharraq's */
    setBed(near = null, wide = null) {
      lift.value = near ? 0 : 0.05; // (so that the beach does not show its triangles at the water's edge)
      for (const [node, at, bed] of [[fine, fineAt, near], [coarse, coarseAt, wide || (near ? null : home.coarse)]]) {
        const it = bed || (node === fine ? home.fine : home.coarse);
        it.map ||= heightMap(it);
        node.value = it.map;
        at.value.set(it.x0, it.z0, it.size);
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
    /** The surface at (x, z) now; far from the camera the swell is drawn flat, and is so here too */
    heightAt(x, z) {
      if (!sea.strength) return sea.tide;
      let up = 0;
      for (const s of SWELL) up += Math.sin(x * s.x + z * s.z - sea.time * s.w + s.phase) * s.a;
      const t = Math.min(1, Math.max(0, (320 - (out.x === out.x ? Math.hypot(x - out.x, z - out.z) : 0)) / 230));
      return sea.tide + up * sea.strength * t * t * (3 - 2 * t);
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

export { LAP, Trail, createSea, lapAt, raysAt, tide };
