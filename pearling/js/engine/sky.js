import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  float,
  vec3,
  vec4,
  uniform,
  mix,
  dot,
  inverseSqrt,
  output,
  pmremTexture,
  positionWorld,
  cameraPosition,
  length,
  log2,
  normalize,
  max,
  normalWorld,
  exp,
  abs,
  atan,
  floor,
  fract,
  dFdx,
  dFdy,
  min,
  pow,
  select,
  smoothstep,
  sqrt,
  time,
  vec2,
  renderGroup
} from 'three/tsl';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { Cascades, CascadesLightNode } from './cascades.js';
import { NearShadow } from './near-shadow.js';
import { Daylight, HemiDaylight, HemiDaylightNode } from './daylight.js';
import { HouseShade } from './shade.js';
import { skyUniforms, tableCell, tableNoise } from './shading.js';
import { heightAt } from '../land.js';
import { matOver, sunColor, throughCovers } from '../covers.js';
import { throughWater, under } from './underwater.js';

// Atmospheric sky, environment lighting, sunlight and times of day. Taken over from Roam Bahrain (js/lighting.js); the suns
// are those of late May, when the pearling fleet sailed, and there is no electric light in the sky.

// Over Muharraq (26.25° N, 50.61° E) on 20 May: declination 20°, the sun comes up at a bearing of about 68°. Positions are an
// elevation above the horizon and a compass bearing in degrees from true north, which is the world's -z axis.
function skyDirection(elevation, bearing) {
  const el = elevation * Math.PI / 180;
  const az = bearing * Math.PI / 180;
  return new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
}

// Earth's atmosphere (SkyMesh's Earth preset) with the Gulf's dust in it: its coarse grains scatter all colours nearly
// alike, which turns the sky pale and the horizon whitish, and swallow a little of the blue. How much of it hangs in
// the air changes over the day.
const RAYLEIGH = 3;
const MIE_DIRECTIONAL_G = 0.7;
const DUST_COLOR = [0.72, 0.86, 1.0]; // extinction by channel (clean air's haze: 0.45, 0.68, 1)
const DUST_ALBEDO = [1.0, 0.97, 0.90];

// SkyMesh's sky fades to black about 2° below the horizon, well before twilight ends. A sun lower than this draws
// the sky as it looks just after sunset: the last glow in the west, brightened by the preset's skyExposure, over the
// twilight blue of the glow layer.
const SKY_SUN_MIN_Y = Math.sin(-1.5 * Math.PI / 180);

// The cascades reach upstream far enough for the shadow of a mast or minaret this high (m) down to this sun elevation
const SHADOW_REACH = 140; // m from the camera, at street level
const SHADOW_TOWER = 20;

// The dust over the ground: how many metres deep, how much of the sky's light it takes on and how much of the sun's
const DUST_DEEP = 9, DUST_SKY = 0.8, DUST_SHINE = 0.55;
export const FILL = 0.6; // of the light that is thrown back from everywhere, where engine/fine.js works out what comes from where

const TIME_PRESETS = {
  dawn: { // about forty minutes after sunrise, light straight down the lane to the sea
    id: 'dawn', sunDir: skyDirection(12, 73), lightColor: 0xffc98a, lightIntensity: 5.8,
    hemiSky: 0xd9cdc4, hemiGround: 0xd8b48a, hemiIntensity: 0.86, skyHorizon: 0xe9cdaa,
    fogColor: 0xdcc3a4, fogDensity: 0.00042, envIntensity: 0.6, bounce: 0.5, mieCoefficient: 0.0065, skyExposure: 0.25,
    skyTint: 0xffeab4, nightFactor: 0, lamps: 0.0, glowZenith: 0x66789c, glowHorizon: 0xb89a80,
    cirrus: 0.3, bands: 0.4, cloudLit: 0xffd9a8, cloudShade: 0xa89a98, cloudLight: 1.25, dust: 0.0021, glare: 0.75, puffs: 0.35
  },
  sunrise: { // a quarter of an hour after sunrise in July, over the wet flats (chapters/women.js)
    id: 'sunrise', sunDir: skyDirection(4.2, 67), lightColor: 0xffa35c, lightIntensity: 4.2,
    hemiSky: 0xc4b6ba, hemiGround: 0xcf9f7c, hemiIntensity: 0.84, skyHorizon: 0xe8bd98,
    fogColor: 0xd8b496, fogDensity: 0.0008, envIntensity: 0.6, bounce: 0.4, mieCoefficient: 0.0075, skyExposure: 0.36,
    skyTint: 0xffdf96, nightFactor: 0, lamps: 0.3, glowZenith: 0x40568e, glowHorizon: 0xb08676,
    cirrus: 0.26, bands: 0.4, cloudLit: 0xffb27a, cloudShade: 0x94869a, cloudLight: 1.1, dust: 0.0024, glare: 0.72, puffs: 0.5
  },
  morning: { // three hours after sunrise, a breeze from the land
    id: 'morning', sunDir: skyDirection(36, 86), lightColor: 0xffe6c4, lightIntensity: 7.2,
    hemiSky: 0xecdccc, hemiGround: 0xdfc6a2, hemiIntensity: 0.95, skyHorizon: 0xdfdcd2,
    fogColor: 0xd3d2c9, fogDensity: 0.0003, envIntensity: 0.5, bounce: 0.55, mieCoefficient: 0.006, skyExposure: 0.15,
    skyTint: 0xfff6e2, nightFactor: 0, lamps: 0, glowZenith: 0x6c7d8e, glowHorizon: 0xb0a596,
    cirrus: 0.22, bands: 0.25, cloudLit: 0xfff2e0, cloudShade: 0xcfd2d2, cloudLight: 1.9, dust: 0.0018, glare: 1.15, puffs: 0.65
  },
  noon: { // the hour when nobody walks in the sun who need not
    id: 'noon', sunDir: skyDirection(80, 150), lightColor: 0xfff4e4, lightIntensity: 7.5,
    hemiSky: 0xfde8d0, hemiGround: 0xe8d2b4, hemiIntensity: 1.35, skyHorizon: 0xd6dde0,
    fogColor: 0xccd4d8, fogDensity: 0.00032, envIntensity: 0.42, bounce: 0.58, mieCoefficient: 0.01, skyExposure: 0.107,
    skyTint: 0xffffff, nightFactor: 0, lamps: 0, glowZenith: 0x737d82, glowHorizon: 0xaca8a6,
    cirrus: 0.22, bands: 0.2, cloudLit: 0xffffff, cloudShade: 0xdfe2e4, cloudLight: 2.7, dust: 0.0014, glare: 1.8, puffs: 0.3
  },
  dusk: { // the sun low over Manama, across the harbour
    id: 'dusk', sunDir: skyDirection(7, 287), lightColor: 0xffb469, lightIntensity: 5.3,
    hemiSky: 0xdcc8b6, hemiGround: 0xd8a878, hemiIntensity: 0.95, skyHorizon: 0xe6c6a2,
    fogColor: 0xd9bd9c, fogDensity: 0.0004, envIntensity: 0.58, bounce: 0.5, mieCoefficient: 0.006, skyExposure: 0.3,
    skyTint: 0xffe48a, nightFactor: 0, lamps: 0.6, glowZenith: 0x465e94, glowHorizon: 0xa48c76,
    cirrus: 0.24, bands: 0.34, cloudLit: 0xffb878, cloudShade: 0x9d8c94, cloudLight: 1.3, dust: 0.0026, glare: 0.7, puffs: 0.7
  },
  // The evening of the return in the middle of August: the sun goes down a little north of west (declination 14°)
  evening: { // half an hour before sunset
    id: 'evening', sunDir: skyDirection(4.6, 283), lightColor: 0xffa85c, lightIntensity: 4.3,
    hemiSky: 0xc8c0b0, hemiGround: 0xd2a076, hemiIntensity: 0.86, skyHorizon: 0xe6bd94,
    fogColor: 0xd6ba8e, fogDensity: 0.0004, envIntensity: 0.56, bounce: 0.46, mieCoefficient: 0.007, skyExposure: 0.34,
    skyTint: 0xe8f060, nightFactor: 0, lamps: 0.7, glowZenith: 0x2a4a88, glowHorizon: 0x8c8a78,
    cirrus: 0.015, bands: 0.12, cloudLit: 0xffba6a, cloudShade: 0x6a7090, cloudLight: 1.05, dust: 0.0022, glare: 0.72, puffs: 0.95
  },
  afterglow: { // ten minutes after it: no sunlight any more, only the sky in the west
    id: 'afterglow', sunDir: skyDirection(-1.4, 286), lightColor: 0xff8a4a, lightIntensity: 0,
    hemiSky: 0x9a93a4, hemiGround: 0x8a7464, hemiIntensity: 1.0, skyHorizon: 0xb87c5c,
    fogColor: 0x7d6a68, fogDensity: 0.00042, envIntensity: 0.5, bounce: 0.24, mieCoefficient: 0.0095, skyExposure: 1.25,
    skyTint: 0xffc987, nightFactor: 0, lamps: 1, glowZenith: 0x1c3468, glowHorizon: 0x6e685e,
    cirrus: 0.18, bands: 0.4, cloudLit: 0xff7a52, cloudShade: 0x3c3a58, cloudLight: 0.95, dust: 0.0018, glare: 0.55, puffs: 0.8
  },
  night: { // of the new moon, with which the month of the fast begins; what light there is comes from the stars and from lamps
    id: 'night', sunDir: skyDirection(-30, 310), lightColor: 0x8fa4d0, lightIntensity: 0,
    hemiSky: 0x5a6486, hemiGround: 0x3a3230, hemiIntensity: 0.34, skyHorizon: 0x2c3350,
    fogColor: 0x161a28, fogDensity: 0.0004, envIntensity: 0.34, bounce: 0.05, mieCoefficient: 0.006, skyExposure: 0.05,
    skyTint: 0xffffff, nightFactor: 1, lamps: 1, glowZenith: 0x0d1428, glowHorizon: 0x2a3048,
    cirrus: 0.15, bands: 0.2, cloudLit: 0x2c3452, cloudShade: 0x10141f, cloudLight: 0.2, dust: 0.0012, glare: 0.6
  }
};

// A preset in a form that blends into another: its colours (linear), directions and amounts
const COLOR_KEYS = ['lightColor', 'hemiSky', 'hemiGround', 'skyHorizon', 'skyTint', 'fogColor', 'glowZenith', 'glowHorizon', 'cloudLit', 'cloudShade'];
const AMOUNT_KEYS = ['hemiIntensity', 'fogDensity', 'envIntensity', 'bounce', 'mieCoefficient', 'nightFactor', 'lamps', 'cirrus', 'bands', 'cloudLight', 'dust', 'glare', 'puffs'];

function lightingState() {
  const s = { lightDir: new THREE.Vector3(), sunDir: new THREE.Vector3(), moon: false, lightIntensity: 0, skyExposure: 1 };
  for (const k of COLOR_KEYS) s[k] = new THREE.Color();
  for (const k of AMOUNT_KEYS) s[k] = 0;
  return s;
}

function presetState(p, s) {
  s.lightDir.copy(p.moonDir || p.sunDir);
  s.sunDir.copy(p.sunDir);
  s.moon = !!p.moonDir;
  s.lightIntensity = p.lightIntensity;
  s.skyExposure = p.skyExposure;
  for (const k of COLOR_KEYS) s[k].setHex(p[k]);
  for (const k of AMOUNT_KEYS) s[k] = p[k] ?? 0;
  return s;
}

// From unit vector a towards b, along the sky
function slerpDirection(a, b, t, out) {
  const angle = Math.acos(Math.min(1, Math.max(-1, a.dot(b))));
  const s = Math.sin(angle);
  if (s < 1e-4) return out.copy(t < 0.5 ? a : b);
  return out.copy(a).multiplyScalar(Math.sin((1 - t) * angle) / s).addScaledVector(b, Math.sin(t * angle) / s);
}

// t of the way from a to b. The sky's exposure (0.02 at night to 6 in the twilight) blends on a log scale. The direct
// light is the sun by day and the moon at night: between the two it fades out and back in, rather than swinging round
// the sky with every shadow.
function blendStates(a, b, t, out) {
  for (const k of COLOR_KEYS) out[k].copy(a[k]).lerp(b[k], t);
  for (const k of AMOUNT_KEYS) out[k] = a[k] + (b[k] - a[k]) * t;
  out.skyExposure = a.skyExposure * Math.pow(b.skyExposure / a.skyExposure, t);
  slerpDirection(a.sunDir, b.sunDir, t, out.sunDir);
  if (a.moon === b.moon) {
    slerpDirection(a.lightDir, b.lightDir, t, out.lightDir);
    out.lightIntensity = a.lightIntensity + (b.lightIntensity - a.lightIntensity) * t;
    out.moon = b.moon;
  } else {
    const from = t < 0.5 ? a : b;
    out.lightDir.copy(from.lightDir);
    out.lightIntensity = from.lightIntensity * Math.abs(1 - 2 * t);
    out.moon = from.moon;
  }
  return out;
}

/** The stars of a night without a moon, each a little brighter or fainter, warmer or colder than the next, and the pale band of the Milky Way */
const stars = (dir) => {
  const flat = abs(dir.x).add(abs(dir.y)).add(abs(dir.z)), p = dir.xz.div(flat).mul(64.0).toVar(), sum = vec3(0).toVar();
  for (const [shift, much] of [[0, 1], [37.4, 0.4]]) {
    const q = p.mul(shift ? 1.9 : 1).add(shift).toVar(), h = tableCell(floor(q)).toVar(), off = fract(q).sub(h.xy.mul(0.7).add(0.15)).toVar();
    // (counted in points of the picture, so that they are round and small wherever they stand)
    const a = dFdx(q).toVar(), b = dFdy(q).toVar(), size = max(abs(a.x.mul(b.y).sub(a.y.mul(b.x))), 1e-6).toVar(), far = length(vec2(off.x.mul(b.y).sub(off.y.mul(b.x)), a.x.mul(off.y).sub(a.y.mul(off.x)))).div(size);
    const large = pow(h.z, 22.0).toVar(), round = large.mul(0.9).add(1.3).max(float(0.04).div(sqrt(size)));
    const bright = large.mul(4.5).add(0.035).mul(min(float(0.004).div(size), 3.0)), shimmer = tableNoise(vec2(time.mul(1.7).add(h.x.mul(50.0)), h.y.mul(90.0))).x.mul(0.5).add(0.75);
    sum.addAssign(mix(vec3(1.0, 0.82, 0.62), vec3(0.7, 0.84, 1.0), h.w).mul(smoothstep(round, 0.0, far)).mul(bright).mul(shimmer).mul(much));
  }
  const over = dot(dir, vec3(0.42, 0.55, 0.72)), milk = exp(over.mul(over).mul(-26.0)).mul(tableNoise(p.mul(0.09)).x.mul(0.6).add(tableNoise(p.mul(0.27)).y.mul(0.5)));
  return sum.add(vec3(0.05, 0.058, 0.08).mul(milk)).mul(smoothstep(0.02, 0.3, dir.y));
};

class Sky {
  /** shadows: 'all' (computers), 'near' (phones: engine/near-shadow.js, and the houses' shade, worked out once: engine/shade.js) or false; fine: engine/fine.js is at work */
  constructor(scene, renderer = null, { shadows = 'all', fine = false } = {}) {
    this.fill = fine ? FILL : 1; // (engine/fine.js turns it up again where it leaves the bounce out)
    this.scene = scene;
    this.activePresetId = 'dawn';
    // What is shown, and a change of time of day under way (blending `from` into `to`)
    this.state = lightingState();
    this.from = lightingState();
    this.to = lightingState();
    this.transition = null;

    SunLight.registerNode(CascadesLightNode);
    HemiDaylight.registerNode(HemiDaylightNode);

    this.scene.fog = new THREE.FogExp2(TIME_PRESETS.dawn.fogColor, TIME_PRESETS.dawn.fogDensity);
    // Leave scene.background = null because SkyMesh renders the 360° sky dome, and setting
    // a THREE.Color on scene.background sets forceClear=true in WebGPURenderer's Background.update,
    // which would otherwise clear Cascade 0 when rendering Cascade 1 in SunShadowNode!
    this.scene.background = null;

    // Physical Preetham SkyMesh (three/addons/objects/SkyMesh.js), cloudless like most days here, which also spares its
    // shader the cloud layer. Its unit box must contain the camera wherever it flies over the country (80 km from the
    // origin to its far end; it renders at the far plane whatever its size)
    this.sky = new SkyMesh();
    this.sky.scale.setScalar(200000);
    this.sky.renderOrder = 2; // (after all that is solid: what of it is hidden is not worked out)
    this.sky.rayleigh.value = RAYLEIGH;
    this.sky.mieDirectionalG.value = MIE_DIRECTIONAL_G;
    this.sky.mieColor.value.setRGB(...DUST_COLOR);
    this.sky.mieAlbedo.value.setRGB(...DUST_ALBEDO);
    this.sky.cloudCoverage.value = 0;

    // Brings SkyMesh's raw radiance into the range of the lights, tinted by the dust the light has come through
    this.uSkyExposure = uniform(new THREE.Color(0x000000));
    this.uNightFactor = uniform(0.0);
    // The direct light the aerial haze scatters (see createAerialFogNode). The fog's uniforms are in every material: shared
    // (renderGroup) they are uploaded once a render, not into every object's own uniforms whenever they change
    this.uHazeSunDir = uniform(new THREE.Vector3(0, 1, 0)).setGroup(renderGroup);
    this.uHazeSunColor = uniform(new THREE.Color(0x000000)).setGroup(renderGroup);
    // The sky light SkyMesh leaves out, added under it: its single scattering misses the light scattered more than once,
    // the blue that fills the sky away from a low sun and the twilight sky, and the city's night sky is light-polluted
    // (a dull warm glow along the horizon, darker overhead)
    this.uGlowZenith = uniform(new THREE.Color(0x000000));
    this.uGlowHorizon = uniform(new THREE.Color(0x000000));
    // Thin cloud high up and bands of it over the horizon: how much, and its colour in the light and away from it
    this.uCloud = uniform(new THREE.Vector4(0, 0, 1, 0)); // cirrus, bands, light, small clouds
    this.uCloudLit = uniform(new THREE.Color(0xffffff));
    this.uCloudShade = uniform(new THREE.Color(0x888888));
    this.uCloudSun = uniform(new THREE.Vector3(0, 1, 0));
    this.uDisc = uniform(new THREE.Color(1, 1, 1));
    this.uGlare = uniform(1); // how bright the sky may be before it nears its limit
    const rawSkyNode = this.sky.material.colorNode;
    this.sky.material.colorNode = Fn(() => {
      const raw = rawSkyNode;
      const dir = normalize(positionWorld.sub(cameraPosition)).toVar();
      const dayCol = raw.rgb.mul(this.uSkyExposure);
      const down = float(1.0).sub(max(dir.y, 0.0));
      const glow = mix(this.uGlowZenith, this.uGlowHorizon, down.mul(down).mul(down).mul(down));
      const finalSky = dayCol.mul(float(1.0).sub(this.uNightFactor)).add(glow).toVar();
      If(this.uNightFactor.greaterThan(0.0), () => { finalSky.addAssign(stars(dir).mul(this.uNightFactor)); });
      // Around the sun the sky is a hundred times as bright as elsewhere, and a camera shows a white hole: here it nears a brightness
      // that still has a colour, and only the sun itself is brighter, in the colour of its light (SkyMesh's is white however low it stands)
      const seen = this.clouds(dir, finalSky).toVar(), peak = max(max(max(seen.r, seen.g), seen.b), 1e-4).toVar(), above = max(peak.div(this.uGlare).sub(1.0), 0.0);
      seen.mulAssign(select(above.greaterThan(0.0), this.uGlare.mul(float(1.0).add(float(0.75).mul(float(1.0).sub(exp(above.div(-0.75)))))).div(peak), 1.0));
      return vec4(seen.add(this.uDisc.mul(this.disc(dot(dir, this.uCloudSun))).mul(smoothstep(-0.002, 0.002, dir.y)).mul(this.sky.showSunDisc)), float(1.0));
    })();

    this.scene.add(this.sky);

    // Reuse the environment scene and PMREM generator when the lighting preset changes.
    this.pmremGenerator = renderer ? new THREE.PMREMGenerator(renderer) : null;
    this.envScene = new THREE.Scene();
    this.envRenderTarget = null;

    // Two-cascade sunlight (the moon at night) points from its position toward the origin; no target object is needed.
    this.sunLight = new SunLight(TIME_PRESETS.dawn.lightColor, TIME_PRESETS.dawn.lightIntensity);
    this.sunLight.position.copy(TIME_PRESETS.dawn.sunDir);
    this.sunLight.castShadow = Boolean(shadows);
    this.houseShade = shadows === 'all' ? null : new HouseShade(); // (phones)
    this.sunLight.colorNode = throughCovers(this.houseShade ? this.houseShade.colorNode : sunColor, positionWorld, normalWorld); // (the mats over the souq)
    this.near = shadows === 'near' ? new NearShadow() : null;
    const maps = this.sunLight.shadow = this.near || new Cascades(); // (engine/cascades.js)
    if (!this.near) this.setShadows(2048, SHADOW_REACH);
    maps.tower = SHADOW_TOWER;
    maps.camera.near = 0.5;
    // Suppress shadow acne along the surface normal in world units
    // so short casters like jars, ropes and people keep crisp contact shadows
    maps.normalBias = 0.03;
    for (let i = 0; i < maps.getViewportCount(); i++) maps.getCamera(i).layers.enable(1); // (what only casts shadows)
    this.scene.add(this.sunLight);

    // The light that pale walls, paving and sand throw into the shade, from above and from below, over the sky's own
    // (the environment map). Low enough beside the sun to leave the shadows crisp.
    this.daylight = new Daylight(); // (how much of it gets to a place: engine/daylight.js)
    this.hemiLight = new HemiDaylight(this.daylight);
    this.hemiLight.position.set(0, 300, 0);
    this.scene.add(this.hemiLight);

    this.applyPreset('dawn');

    // Sky-matched aerial perspective (replaces the flat FogExp2 colour): distant surfaces fade into the baked sky
    // radiance just above the horizon in their view direction (sun glow included), through an exponential haze layer
    // so that views from above stay clearer than the horizon.
    this.uFogDensity = uniform(TIME_PRESETS.dawn.fogDensity).setGroup(renderGroup);
    this.uFogHeight = uniform(900.0).setGroup(renderGroup);
    this.shine = DUST_SHINE;
    this.uShine = uniform(DUST_SHINE).setGroup(renderGroup);
    this.uDust = uniform(TIME_PRESETS.dawn.dust).setGroup(renderGroup); // (what feet, hooves and the land breeze keep in the air: for each metre at the ground)
    if (this.envRenderTarget) this.scene.fogNode = this.createAerialFogNode();
  }

  /** The sun itself: sharp when it stands high, and low over the horizon, through all the dust there, larger and with an edge that melts into its glow */
  disc(near) {
    const low = smoothstep(0.2, 0.05, this.uCloudSun.y);
    return mix(smoothstep(0.99990, 0.99996, near), pow(smoothstep(0.99925, 0.99994, near), 2.2).mul(0.85), low);
  }

  /**
   * The Gulf's sky is seldom empty: ice cloud in long thin streaks, far higher than any rain cloud, and towards the horizon, where one
   * looks through a hundred kilometres of dust and vapour, bands one over the other. They pass on the light from behind them, so that
   * they are brightest around the sun, and after it has set they are the last thing it reaches.
   */
  clouds(dir, sky) {
    const { uCloud, uCloudLit, uCloudShade, uCloudSun } = this, up = max(dir.y, 0.0), out = vec3(sky).toVar();
    If(up.greaterThan(0.018), () => {
      const sun = max(dot(dir, uCloudSun), 0.0).toVar();
      const near = pow(sun, 5.0).mul(0.75).add(pow(sun, 40.0).mul(0.8)), lit = mix(uCloudShade, uCloudLit, min(near.add(0.12), 1.0)).mul(uCloud.z).mul(near.mul(0.9).add(0.55)).toVar();
      // Streaks, seen from below as on a flat ceiling; the wind up there has combed them
      const p = dir.xz.div(up.add(0.14)), a = vec2(p.x.mul(0.83).add(p.y.mul(0.56)), p.y.mul(0.83).sub(p.x.mul(0.56))).add(vec2(time.mul(0.0016), 3.7)).toVar();
      const bend = tableNoise(a.mul(vec2(0.55, 0.8))).toVar(), b = a.add(bend.xy.sub(0.5).mul(vec2(0.6, 0.9))).toVar();
      const fine = tableNoise(b.mul(vec2(1.3, 4.6))).x.mul(0.46).add(tableNoise(b.mul(vec2(3.1, 14.0)).add(bend.zw)).y.mul(0.32)).add(tableNoise(b.mul(vec2(8.0, 37.0)).add(bend.xy.mul(3.0))).z.mul(0.22));
      const where = smoothstep(0.36, 0.78, bend.z.mul(0.55).add(tableNoise(a.mul(0.31).add(11.0)).w.mul(0.6)));
      const streaks = smoothstep(0.34, 0.86, fine.add(where.mul(0.26)).sub(0.06)).mul(where).mul(smoothstep(0.05, 0.3, up)).mul(uCloud.x).toVar();
      // Bands: long along the horizon, thin upwards, each with a frayed edge
      const low = vec2(dir.x.mul(2.3).add(dir.z.mul(1.3)), dir.z.mul(2.3).sub(dir.x.mul(1.3))), wave = tableNoise(low.mul(1.4)).x.sub(0.5).mul(0.035), rise = up.add(wave).toVar();
      const strata = tableNoise(vec2(low.x.mul(1.1), rise.mul(26.0))).x.mul(0.5).add(tableNoise(vec2(low.y.mul(1.6).add(40.0), rise.mul(47.0))).y.mul(0.3)).add(tableNoise(vec2(low.x.sub(low.y).mul(6.0), rise.mul(118.0))).z.mul(0.2));
      const layers = smoothstep(0.5, 0.78, strata).mul(smoothstep(0.018, 0.07, up)).mul(smoothstep(0.42, 0.12, up)).mul(uCloud.y);
      // A veil lets the sky behind it through; what is thicker and turned away from the light is darker than the sky around it
      out.assign(mix(out, lit.add(out.mul(0.55)), streaks.mul(0.62)));
      out.assign(mix(out, lit.mul(0.85).add(out.mul(0.42)), layers.mul(0.72)));
      // Far off over the land small clouds with flat bases, in rows, the lower the smaller. A low sun shines on them from below: their bases and
      // the edges towards it glow, the rest is blue against the sky; a high one shines on their heads
      If(uCloud.w.greaterThan(0.0).and(up.greaterThan(0.03)).and(up.lessThan(0.21)), () => {
        const side = normalize(uCloudSun.xz.add(vec2(1e-4))), turn = atan(dir.x.mul(side.y).sub(dir.z.mul(side.x)), dir.x.mul(side.x).add(dir.z.mul(side.y))).toVar(); // (0 towards the sun)
        const floors = log2(up.div(0.03)).mul(1.7).toVar(), row = floor(floors), f = fract(floors).toVar(), size = pow(2.0, row.div(1.7)).mul(0.034).toVar(), along = turn.div(size).add(row.mul(17.3)).add(time.mul(0.004)).toVar();
        const head = tableNoise(vec2(along.mul(0.42), row.mul(3.7).add(0.5))).x.sub(0.52).mul(2.6).add(tableNoise(vec2(along.mul(1.9), f.mul(2.6).add(row.mul(7.1)))).y.sub(0.5).mul(0.75)).add(tableNoise(vec2(along.mul(5.3), f.mul(7.0))).z.sub(0.5).mul(0.35)).toVar();
        const body = smoothstep(0.0, 0.34, min(head.sub(f.mul(0.95)), f.mul(3.4).add(head.mul(0.3)))).mul(smoothstep(0.0, 0.12, f)).mul(smoothstep(1.0, 0.8, f)).mul(smoothstep(0.03, 0.055, up)).mul(smoothstep(0.21, 0.15, up)).toVar();
        const below = smoothstep(0.42, 0.12, uCloudSun.y), base = exp(f.mul(-4.2)), rim = smoothstep(0.7, 0.0, body), glow = mix(smoothstep(0.1, 0.8, f).mul(0.75).add(0.35), base.mul(0.9).add(rim.mul(0.55)), below).mul(near.mul(1.7).add(mix(float(0.75), 0.36, below)));
        out.assign(mix(out, uCloudShade.mul(uCloud.z).mul(0.42).add(out.mul(0.3)).add(uCloudLit.mul(uCloud.z).mul(glow)), body.mul(uCloud.w).mul(0.86)));
      });
    });
    return out;
  }

  /** Shadow maps of `tile` pixels a side that reach `reach` m from street level (more from above); no shader changes. */
  setShadows(tile, reach) {
    this.sunLight.shadow.mapSize.set(tile, tile);
    this.sunLight.shadow.reach = reach;
  }

  /** What stands in the light at a new place (the obstacles of the walk), round `centre`. Nothing: open country, or under water */
  shade(colliders, centre) {
    this.houseShade?.build(colliders, this.sunLight.position, centre);
    this.daylight.build(colliders, this.sunLight.position, centre, { heightAt: centre && centre.x < -500 ? () => 0 : heightAt, covered: matOver });
    if (this.near) this.near.fresh = 3;
  }

  createAerialFogNode() {
    const toFrag = positionWorld.sub(cameraPosition);
    const dist = length(toFrag);
    const dir = toFrag.div(max(dist, 0.001));
    const horizonDir = normalize(vec3(dir.x, max(dir.y, 0.015), dir.z));
    const skyColor = pmremTexture(this.envRenderTarget.texture, horizonDir, float(0.0)).rgb;
    // Mean haze density exp(-y / H) along the ray between the fragment and the camera
    const H = this.uFogHeight;
    const ya = max(positionWorld.y, 0.0);
    const yb = max(cameraPosition.y, 0.0);
    const dy = yb.sub(ya);
    const ea = exp(ya.div(H).negate());
    const eb = exp(yb.div(H).negate());
    const meanDensity = select(abs(dy).greaterThan(1.0), ea.sub(eb).mul(H).div(dy), ea);
    const tau = this.uFogDensity.mul(dist).mul(meanDensity);
    // Clear nearby, then thickening like real haze: tau 1 (3.3 km at midday) leaves 60% of a tower, 2 a quarter of it
    const factor = float(1.0).sub(exp(tau.mul(tau).div(tau.add(1.0)).negate()));
    // Low over the ground lies dust, a few metres deep: it parts what is near from what stands behind it, long before the haze does
    const deep = float(DUST_DEEP), la = exp(ya.div(deep).negate()), lb = exp(yb.div(deep).negate());
    const layer = select(abs(dy).greaterThan(0.05), la.sub(lb).mul(deep).div(dy), la), dusty = float(1.0).sub(exp(this.uDust.mul(max(dist.sub(4.0), 0.0)).mul(layer).negate())).toVar();
    // Sunlight the haze along the view ray scatters toward the eye, with the sky's own forward-peaked Mie phase
    // (Henyey-Greenstein): the air glows down a street that faces a low sun, from a few hundred metres on
    const g = MIE_DIRECTIONAL_G;
    const k = float(1 + g * g).sub(dot(dir, this.uHazeSunDir).mul(2 * g));
    const phase = inverseSqrt(k.mul(k).mul(k)).mul((1 - g * g) / (4 * Math.PI));
    // Further out the sky-coloured fog takes over, which carries the sun's glow already
    const inscatter = this.uHazeSunColor.mul(phase).mul(float(1.0).sub(exp(tau.negate())).add(dusty.mul(this.uShine))).mul(float(1.0).sub(factor));
    const air = mix(output.rgb, skyColor.mul(DUST_SKY), dusty.mul(float(1.0).sub(factor)));
    return Fn(() => vec4(throughWater(mix(air, skyColor, factor).add(inscatter), dist, dir), output.a))();
  }

  bakeEnvironmentMap() {
    if (!this.pmremGenerator) return;
    // Bake physical SkyMesh (without solar disc) into scene.environment for realistic canyon IBL.
    // Reuses a single RenderTarget so texture identity never changes.
    // (the light things get from the sky is that of the whole sky, as bright as it is round the sun)
    const glare = this.uGlare.value, shown = this.sky.visible;
    this.sky.visible = true; // (a chapter may have hidden it, under water or in a room: the light would be that of a black sky)
    this.sky.showSunDisc.value = 0;
    this.uGlare.value = 1e4;
    this.envScene.add(this.sky);
    this.envRenderTarget = this.pmremGenerator.fromScene(this.envScene, 0, 0.1, 100, {
      renderTarget: this.envRenderTarget
    });
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentNode ||= pmremTexture(this.envRenderTarget.texture).mul(this.daylight.open.mul(0.9).add(0.1));
    this.sky.showSunDisc.value = 1;
    this.uGlare.value = glare;
    this.sky.visible = shown;
    this.scene.add(this.sky);
  }

  // Switch to a time of day at once
  applyPreset(presetId, force = false) {
    const p = TIME_PRESETS[presetId] || TIME_PRESETS.dawn;
    if (!force && this.activePresetId === p.id && !this.transition && this.envRenderTarget !== null) {
      return;
    }
    this.activePresetId = p.id;
    this.transition = null;
    this.applyState(presetState(p, this.state));
  }

  // Change to a time of day over `seconds`, from whatever is shown (even partway through another change)
  transitionTo(presetId, seconds = 2) {
    const p = TIME_PRESETS[presetId] || TIME_PRESETS.dawn;
    if (this.activePresetId === p.id) return;
    if (!(seconds > 0) || !this.envRenderTarget) {
      this.applyPreset(p.id);
      return;
    }
    this.activePresetId = p.id;
    blendStates(this.state, this.state, 0, this.from); // (a copy of what is shown)
    presetState(p, this.to);
    this.transition = { start: performance.now(), seconds, baked: -Infinity };
  }

  /** Between two times of day, `t` of the way (0 .. 1), for a sun that goes down as the story goes on. Call it as often as you like */
  between(a, b, t) {
    const pair = `${a} ${b}`, now = performance.now(), fresh = this.pair !== pair || this.activePresetId !== pair;
    if (fresh) {
      presetState(TIME_PRESETS[a], this.from);
      presetState(TIME_PRESETS[b], this.to);
      this.pair = this.activePresetId = pair;
      this.transition = null;
      this.share = null;
    }
    if (!fresh && Math.abs(t - this.share) < 0.004 && (t < 1 || this.share === 1)) return;
    // (baking what the sea mirrors takes a few ms: no more than once a second)
    const bake = fresh || now - this.bakedAt > 1100;
    this.share = t;
    this.applyState(blendStates(this.from, this.to, t, this.state), bake);
    if (bake) this.bakedAt = now;
  }

  applyState(s, bake = true) {
    // The directional light is the sun by day and the moon once the sun has set
    this.sunLight.color.copy(s.lightColor);
    this.sunLight.intensity = s.lightIntensity;
    (this.houseShade?.color ?? sunColor).value.copy(s.lightColor).multiplyScalar(s.lightIntensity);
    this.sunLight.position.copy(s.lightDir);
    this.sunLight.updateMatrixWorld();
    this.uHazeSunDir.value.copy(s.lightDir);
    // a third: the term can't tell sunlit air from the air in the towers' shadow, which is much of a low view ray
    this.uHazeSunColor.value.copy(s.lightColor).multiplyScalar(s.lightIntensity * 0.35);

    this.daylight.setSun(s.lightColor, s.lightIntensity);
    this.hemiLight.color.copy(s.hemiSky);
    this.hemiLight.groundColor.copy(s.hemiGround);
    this.hemi = s.hemiIntensity;
    this.hemiLight.intensity = this.hemi * this.fill;

    this.scene.fog.color.copy(s.fogColor);
    this.scene.fog.density = s.fogDensity;
    if (this.uFogDensity) { this.uFogDensity.value = s.fogDensity; this.uDust.value = s.dust; }

    // Update physical Preetham SkyMesh uniforms
    this.sky.mieCoefficient.value = s.mieCoefficient;
    const skySun = this.sky.sunPosition.value.copy(s.sunDir);
    if (skySun.y < SKY_SUN_MIN_Y) {
      const k = Math.sqrt(1 - SKY_SUN_MIN_Y * SKY_SUN_MIN_Y) / Math.hypot(skySun.x, skySun.z);
      skySun.set(skySun.x * k, SKY_SUN_MIN_Y, skySun.z * k);
    }
    this.uSkyExposure.value.copy(s.skyTint).multiplyScalar(s.skyExposure);
    this.uNightFactor.value = s.nightFactor;
    this.uGlowZenith.value.copy(s.glowZenith);
    this.uGlowHorizon.value.copy(s.glowHorizon);

    this.uCloud.value.set(s.cirrus, s.bands, s.cloudLight, s.puffs);
    this.uCloudLit.value.copy(s.cloudLit);
    this.uCloudShade.value.copy(s.cloudShade);
    this.uCloudSun.value.copy(s.sunDir);
    this.uGlare.value = s.glare;
    this.uDisc.value.copy(s.lightColor).multiplyScalar(7 * s.glare * (1 - s.nightFactor));

    skyUniforms.uSunColor.value.copy(s.lightColor).multiplyScalar(Math.min(1, s.lightIntensity));
    skyUniforms.uHorizon.value.copy(s.skyHorizon);
    skyUniforms.uSunDir.value.copy(s.lightDir);
    skyUniforms.uBounce.value = s.bounce;
    skyUniforms.uLamps.value = s.lamps;

    this.scene.environmentIntensity = s.envIntensity;
    if (bake) this.bakeEnvironmentMap();
  }

  update() {
    this.near?.tick(this.sunLight.intensity > 0.02 && !under.value);
    if (this.transition) {
      // eased in and out. Baking the sky's environment map (the fog's colour too) takes a few ms of GPU time: during a
      // change it is baked 15 times a second, and on arrival
      const now = performance.now();
      const t = Math.min(1, (now - this.transition.start) / (this.transition.seconds * 1000));
      const bake = t >= 1 || now - this.transition.baked >= 1000 / 15;
      this.applyState(blendStates(this.from, this.to, t * t * (3 - 2 * t), this.state), bake);
      if (bake) this.transition.baked = now;
      if (t >= 1) this.transition = null;
    }
  }
}

export { Sky };
