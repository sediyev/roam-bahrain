import * as THREE from 'three/webgpu';
import {
  Fn,
  uniform,
  float,
  vec2,
  vec3,
  vec4,
  dot,
  mix,
  min,
  max,
  pow,
  smoothstep,
  length,
  screenUV,
  screenSize,
  pass,
  clamp,
  fract,
  exp,
  step,
  mat3,
  screenCoordinate,
  sin,
  sRGBTransferOETF,
  time
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';

// Taken over from Roam Bahrain (js/post-processing.js).
// From the scene to the screen: the scene pass at a resolution of its own (createRenderPath), then scene-linear color
// grading and lens bloom, composed in the final render pass.

// Exposure and white balance belong to the camera, independently of the physical lighting presets.
// Keep exposure restrained; stronger bloom stays selective so midtones retain their contrast.
// Midday is exposed as a camera meters a sunny day ("sunny 16"): an 18% grey card in the sun comes out middle grey
// (sRGB ~130), so that the materials' physical albedos read true (weathered asphalt a dark grey, concrete a light one).
const BLOOM_SCALE = 0.35; // of the CSS pixels, so that the glow is as wide on every screen
const LOOKS = {
  dawn: { exposure: 1.02, contrast: 1.11, saturation: 1.00, balance: [1.025, 1.00, 0.975], bloom: 0.26, threshold: 1.20 },
  sunrise: { exposure: 1.02, contrast: 1.05, saturation: 1.00, balance: [1.025, 1.00, 0.985], bloom: 0.26, threshold: 1.25 },
  morning: { exposure: 0.66, contrast: 1.06, saturation: 1.05, balance: [1.015, 1.00, 0.985], bloom: 0.2, threshold: 1.3 },
  noon: { exposure: 0.42, contrast: 1.06, saturation: 1.05, balance: [1.010, 1.00, 0.985], bloom: 0.16, threshold: 1.45 },
  dusk: { exposure: 1.10, contrast: 1.09, saturation: 1.00, balance: [1.015, 1.00, 0.985], bloom: 0.22, threshold: 1.35 },
  evening: { exposure: 1.02, contrast: 1.08, saturation: 1.00, balance: [1.015, 1.00, 0.985], bloom: 0.2, threshold: 1.45 },
  afterglow: { exposure: 1.42, contrast: 1.04, saturation: 1.00, balance: [1.020, 1.00, 0.990], bloom: 0.3, threshold: 1.10 },
  night: { exposure: 1.5, contrast: 1.04, saturation: 1.02, balance: [1.010, 1.00, 1.000], bloom: 0.3, threshold: 1.05 }
};

// From light to the picture's 0 .. 1, as film does it: a soft foot, so that the shade under a black cloak keeps its folds, a straight middle,
// and a long shoulder, so that sunlit lime and white cotton keep their drawing (the curve is Hajime Uchimura's, from the game Gran
// Turismo). Each colour goes through it by itself, which lets a flame turn from red over orange to a pale heart, and a third of the way
// all three together, which keeps the hue. The ACES curve that was here before turned skin, sand and cotton yellow.
const FOOT = 1.6, LOW = 0.26, STRAIGHT = 0.4, BRIGHTER = 1.25, HUE = 0.3;
const curve = Fn(([x]) => {
  const l0 = (1 - LOW) * STRAIGHT, high = LOW + l0, foot = pow(x.div(LOW), vec4(FOOT)).mul(LOW), top = float(1).sub(exp(x.sub(high).mul(-1 / (1 - high))).mul(1 - high));
  const w = smoothstep(vec4(0), vec4(LOW), x), over = step(vec4(high), x);
  return foot.mul(w.oneMinus()).add(x.mul(w.sub(over))).add(top.mul(over));
}).setLayout({ name: 'filmCurve', type: 'vec4', inputs: [{ name: 'x', type: 'vec4' }] });
/** The three layers of the film take a little of each other's light: a pure red or blue does not stay a flat patch */
const LAYERS = mat3(vec3(0.92, 0.03, 0.02), vec3(0.06, 0.94, 0.08), vec3(0.02, 0.03, 0.90));
const print = (light) => {
  const c = LAYERS.mul(light).mul(BRIGHTER).toVar(), peak = max(max(max(c.r, c.g), c.b), 1e-5).toVar(), shown = curve(vec4(c, peak)).toVar();
  return clamp(mix(shown.rgb, c.mul(shown.a.div(peak)), HUE), 0, 1);
};

/** The final pass: bloom, colour, the curve of the film and its grain. `sceneColor`: the scene's light */
function createPostProcessing(sceneColor) {
  const exposure = uniform(1.0);
  const eye = uniform(1.0); // (what the eye adds in the shade once it is used to it: engine/daylight.js)
  const contrast = uniform(1.0);
  const saturation = uniform(1.0);
  const balance = uniform(new THREE.Vector3(1, 1, 1));
  const exposed = max(sceneColor.rgb, vec3(0)).mul(exposure.mul(eye)).mul(balance);

  // Limit only bloom's peak radiance, scaling RGB together to retain the colour of flames.
  // The original HDR image keeps its full range for the tone mapper's highlight shoulder.
  const peak = max(max(exposed.r, exposed.g), exposed.b);
  const bloomInput = vec4(exposed.mul(float(8.0).div(max(peak, 8.0))), 1.0);
  const bloomPass = bloom(bloomInput, 0.24, 0.40, 1.20);
  bloomPass.smoothWidth.value = 0.30;
  bloomPass.setResolutionScale(BLOOM_SCALE);

  const outputNode = Fn(() => {
    const color = exposed.add(bloomPass.rgb).toVar();
    const luma = dot(color, vec3(0.2126, 0.7152, 0.0722)).toVar();

    // A trace of cool in the shadows & of warmth in the highlights; multiply rather than lifting the black level.
    // No more than that: the shadows here are filled by pale walls and sand, not only by the sky.
    const shadows = mix(vec3(0.975, 1.0, 1.035), vec3(1), smoothstep(0.02, 0.60, luma));
    const highlights = mix(vec3(1), vec3(1.02, 1.003, 0.98), smoothstep(0.60, 3.0, luma));
    color.mulAssign(shadows.mul(highlights));

    // Contrast pivots around middle gray and scales RGB together, avoiding per-channel gamma shifts.
    color.mulAssign(pow(max(luma, 0.0001).div(0.18), contrast.sub(1.0)));
    const gray = dot(color, vec3(0.2126, 0.7152, 0.0722));
    const chroma = max(max(color.r, color.g), color.b).sub(min(min(color.r, color.g), color.b));
    const vibrance = float(0.10).mul(float(1).sub(chroma.div(max(max(max(color.r, color.g), color.b), 0.0001))));
    color.assign(max(mix(vec3(gray), color, saturation.add(vibrance)), vec3(0)));

    // Normalize by the corner radius so the lens falloff remains subtle in portrait and landscape.
    const aspect = screenSize.x.div(screenSize.y);
    const radius = length(screenUV.sub(0.5).mul(vec2(aspect, 1))).div(length(vec2(aspect, 1).mul(0.5)));
    const vignette = float(1).sub(smoothstep(0.35, 1.0, radius).mul(0.12));
    const shot = print(color.mul(vignette));
    // Grain as of film, strongest in the middle tones, and more than the half step of a screen's 256 that keeps a sky free of bands
    const at = screenCoordinate.xy.add(fract(time.mul(vec2(7.31, 5.77))).mul(97)), noise = (k) => fract(sin(dot(at, vec2(12.9898 + k, 78.233 - k))).mul(43758.5453));
    const seen = sRGBTransferOETF(shot).toVar(), grain = noise(0).add(noise(1.7)).sub(1), middle = dot(seen, vec3(0.3, 0.5, 0.2));
    return vec4(seen.add(grain.mul(middle.mul(middle.oneMinus()).mul(0.028).add(1 / 255))), 1.0);
  })();

  // The look shown, and a change of look under way (from what was shown to `to`, eased in and out)
  const shown = { ...LOOKS.dawn, balance: [...LOOKS.dawn.balance] };
  let from = null, to = null, start = 0, duration = 0;

  function show(look) {
    exposure.value = look.exposure;
    contrast.value = look.contrast;
    saturation.value = look.saturation;
    balance.value.set(...look.balance);
    bloomPass.strength.value = look.bloom;
    bloomPass.threshold.value = look.threshold;
  }

  // Switch to a time of day's look at once
  function applyPreset(id) {
    Object.assign(shown, LOOKS[id] || LOOKS.dawn);
    shown.balance = [...shown.balance];
    to = null;
    show(shown);
  }

  // Change to it over `seconds`
  function transitionTo(id, seconds = 2) {
    from = { ...shown, balance: [...shown.balance] };
    to = LOOKS[id] || LOOKS.dawn;
    start = performance.now();
    duration = seconds * 1000;
  }

  // Between two of them, t of the way
  function between(a, b, t) {
    [from, to] = [LOOKS[a], LOOKS[b]];
    mixed(t);
    to = null;
  }

  function mixed(e) {
    for (const key of ['exposure', 'contrast', 'saturation', 'bloom', 'threshold']) shown[key] = from[key] + (to[key] - from[key]) * e;
    for (let i = 0; i < 3; i++) shown.balance[i] = from.balance[i] + (to.balance[i] - from.balance[i]) * e;
    show(shown);
  }

  function update() {
    if (!to) return;
    const t = Math.min(1, (performance.now() - start) / duration);
    mixed(t * t * (3 - 2 * t));
    if (t >= 1) to = null;
  }

  applyPreset('dawn');
  return { outputNode, exposure, eye, applyPreset, transitionTo, between, update, setCanvasRatio: (ratio) => bloomPass.setResolutionScale(BLOOM_SCALE / ratio) };
}

/**
 * The whole way from the scene to the canvas: the scene, on computers what engine/fine.js makes of it (light thrown back, shade in the
 * corners, dust in the sun, a lens), FSR 1, bloom and grading. `fine`: its createFine, or null.
 */
function createRenderPath(renderer, scene, camera, { sky = null, fine: createFine = null, samples = 4 } = {}) {
  renderer.toneMapping = THREE.NoToneMapping; // (the grading does it)
  const scenePass = pass(scene, camera, { samples });
  // The multisampled attachments only need resolving, never storing: discarding them spares the GPU writing 4 samples per pixel
  // to memory every frame (on the graphics chips of phones they need not leave the tile that is drawn). Depth stays stored only
  // where it is read again.
  scenePass.renderTarget.storeMultisampledColorBuffer = false;
  if (!createFine) scenePass.renderTarget.storeMultisampledDepthBuffer = false;
  const fine = createFine?.({ renderer, camera, scenePass, sky }) ?? null;

  // The scene renders at a part of the canvas's resolution (with MSAA) and FidelityFX Super Resolution 1 reconstructs the
  // rest: at 3/4, as on desktops, that cuts the GPU frame time by about a third.
  const sceneColor = fsr1(fine ? fine.color : scenePass.getTextureNode('output'), 1.1).getTextureNode();
  const colorGrade = createPostProcessing(fine ? fine.through(sceneColor) : sceneColor);
  const pipeline = new THREE.RenderPipeline(renderer, colorGrade.outputNode);
  pipeline.outputColorTransform = false;

  return {
    scenePass, colorGrade, fine,
    /** A canvas of width x height CSS pixels with `ratio` pixels to each, the scene at `resolution` pixels to each. */
    setSize(width, height, ratio, resolution) {
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== width || size.y !== height || renderer.getPixelRatio() !== ratio) renderer.setDrawingBufferSize(width, height, ratio);
      const scale = Math.min(1, resolution / ratio);
      scenePass.setResolutionScale(scale);
      fine?.setScale(scale);
      colorGrade.setCanvasRatio(ratio);
    },
    render(dt = 0) {
      fine?.update(dt);
      colorGrade.update();
      if (sky) colorGrade.eye.value = sky.daylight.look(camera, dt);
      pipeline.render();
    }
  };
}

export { createPostProcessing, createRenderPath };
