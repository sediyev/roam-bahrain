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
  mrt,
  output,
  normalView
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';

// Taken over from Roam Bahrain (js/post-processing.js).
// From the scene to the screen: the scene pass at a resolution of its own (createRenderPath), then scene-linear color
// grading and lens bloom, composed in the final render pass.

// Exposure and white balance belong to the camera, independently of the physical lighting presets.
// Keep exposure restrained for ACES; stronger bloom stays selective so midtones retain their contrast.
// Midday is exposed as a camera meters a sunny day ("sunny 16"): an 18% grey card in the sun comes out middle grey
// (sRGB ~130), so that the materials' physical albedos read true (weathered asphalt a dark grey, concrete a light one).
const BLOOM_SCALE = 0.35; // of the CSS pixels, so that the glow is as wide on every screen
const LOOKS = {
  dawn: { exposure: 1.0, contrast: 1.10, saturation: 1.04, balance: [1.025, 1.00, 0.975], bloom: 0.26, threshold: 1.20 },
  sunrise: { exposure: 1.02, contrast: 1.12, saturation: 1.06, balance: [1.025, 1.00, 0.985], bloom: 0.28, threshold: 1.20 },
  morning: { exposure: 0.66, contrast: 1.10, saturation: 1.04, balance: [1.015, 1.00, 0.985], bloom: 0.2, threshold: 1.3 },
  noon: { exposure: 0.42, contrast: 1.10, saturation: 1.02, balance: [1.010, 1.00, 0.985], bloom: 0.16, threshold: 1.45 },
  dusk: { exposure: 1.04, contrast: 1.10, saturation: 1.06, balance: [1.030, 1.00, 0.970], bloom: 0.24, threshold: 1.20 },
  evening: { exposure: 1.06, contrast: 1.10, saturation: 1.06, balance: [1.030, 1.00, 0.970], bloom: 0.26, threshold: 1.20 },
  afterglow: { exposure: 1.42, contrast: 1.08, saturation: 1.06, balance: [1.020, 1.00, 0.990], bloom: 0.3, threshold: 1.10 },
  night: { exposure: 1.5, contrast: 1.08, saturation: 1.05, balance: [1.010, 1.00, 1.000], bloom: 0.3, threshold: 1.05 }
};

/**
 * The final pass. `sceneColor` and `occlusion` (0 .. 1) are the scene's; `reflections`, screen-space ones to add on top,
 * may be null: the streets are dry and the sea mirrors the skyline by itself.
 */
function createPostProcessing(renderer, sceneColor, reflections, occlusion) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  // Exposure is applied before bloom so its threshold follows the image's exposed brightness.
  // RenderPipeline performs ACES and the output color-space conversion exactly once, after this graph.
  renderer.toneMappingExposure = 1.0;

  const exposure = uniform(1.0);
  const contrast = uniform(1.0);
  const saturation = uniform(1.0);
  const balance = uniform(new THREE.Vector3(1, 1, 1));
  const lit = sceneColor.rgb.mul(occlusion);
  const exposed = max(reflections ? lit.add(reflections.rgb) : lit, vec3(0)).mul(exposure).mul(balance);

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
    const shadows = mix(vec3(0.985, 1.0, 1.02), vec3(1), smoothstep(0.02, 0.60, luma));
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
    return vec4(color.mul(vignette), 1.0);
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
  return { outputNode, applyPreset, transitionTo, between, update, setCanvasRatio: (ratio) => bloomPass.setResolutionScale(BLOOM_SCALE / ratio) };
}

/**
 * The whole way from the scene to the canvas: scene pass (multisampled), ambient occlusion, FSR 1, bloom and grading.
 * Without `occlusion` the scene pass writes no normals and keeps no multisampled depth, which spares a phone's GPU much of
 * its memory traffic; that is settled once, here, while setOcclusion() turns it off and on later without new shaders.
 */
function createRenderPath(renderer, scene, camera, { occlusion: withOcclusion = true } = {}) {
  const scenePass = pass(scene, camera);
  // The multisampled colour attachments (output, normal) only need resolving, never storing:
  // discarding them spares the GPU writing 4 x 4 samples per pixel to memory every frame (transient, memoryless
  // attachments where the browser supports them). The multisampled depth stays stored where the AO pass reads it.
  scenePass.renderTarget.storeMultisampledColorBuffer = false;

  let sceneMRT = null, aoPass = null, denoiser = null, occlusionNode = float(1);
  // How much of the occlusion shows: it fades when it is turned off or on
  const amount = uniform(1);
  let wanted = 1;
  if (withOcclusion) {
    sceneMRT = mrt({ output, normal: normalView });
    // Transparent decals blend into the normals by their alpha, so the surface underneath keeps its own
    sceneMRT.setBlendMode('normal', new THREE.BlendMode(THREE.MaterialBlending));
    scenePass.setMRT(sceneMRT);
    const depth = scenePass.getTextureNode('depth'), normal = scenePass.getTextureNode('normal');
    // Ground Truth Ambient Occlusion from the same depth and normals: contact shading under cars and people and along
    // the foot of every wall. Without a depth pre-pass it can only darken the lit image, so it stays short-range.
    aoPass = ao(depth, normal, camera);
    aoPass.radius.value = 2.0;
    // Edge-aware filter for GTAO's per-pixel noise pattern (no TRAA to resolve it over time)
    denoiser = denoise(aoPass.getTextureNode(), { depth, normal, camera });
    occlusionNode = mix(float(1), denoiser.r, amount);
  } else {
    scenePass.renderTarget.storeMultisampledDepthBuffer = false;
  }

  // The scene renders at a part of the canvas's resolution (with MSAA) and FidelityFX Super Resolution 1 reconstructs the
  // rest: at 3/4, as on desktops, that cuts the GPU frame time by about a third.
  const sceneColor = fsr1(scenePass.getTextureNode('output'), 1.1).getTextureNode();
  const colorGrade = createPostProcessing(renderer, sceneColor, null, occlusionNode);
  const pipeline = new THREE.RenderPipeline(renderer, colorGrade.outputNode);

  return {
    scenePass, sceneMRT, colorGrade,
    /** A canvas of width x height CSS pixels with `ratio` pixels to each, the scene at `resolution` pixels to each. */
    setSize(width, height, ratio, resolution) {
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== width || size.y !== height || renderer.getPixelRatio() !== ratio) renderer.setDrawingBufferSize(width, height, ratio);
      const scale = Math.min(1, resolution / ratio);
      scenePass.setResolutionScale(scale);
      if (aoPass) aoPass.resolutionScale = 0.5 * scale; // half of the scene's resolution: no sharper at more, and the cost doubles
      colorGrade.setCanvasRatio(ratio);
    },
    setOcclusion(on) { wanted = on ? 1 : 0; },
    get occlusion() { return Boolean(aoPass) && amount.value > 0; },
    render(dt = 0) {
      if (aoPass && amount.value !== wanted) {
        const step = dt * 2;
        amount.value = wanted > amount.value ? Math.min(wanted, amount.value + step) : Math.max(wanted, amount.value - step);
        denoiser.autoUpdate = amount.value > 0; // (the AO pass only runs for the filter)
      }
      colorGrade.update();
      pipeline.render();
    }
  };
}

export { createPostProcessing, createRenderPath };
