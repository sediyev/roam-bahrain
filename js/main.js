import * as THREE from 'three/webgpu';
import { createRenderPath } from './post-processing.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { SAVED, savedPlaces } from './bahrain-geodata.js';
import { AREA, clampToGround, getLocationLabel, isTypingInField, nearestRoads, roadsideArrival, zoneAt, ROADS, TELEPORT_LOCATIONS } from './city-config.js';
import { buildSea } from './city-grid.js';
import { buildCountry } from './country.js';
import { createStoreLights } from './storefront-details.js';
import { createStreetLights } from './street-details.js';
import { loadLandmarkModules } from './landmark-modules.js';
import { STAGES, layWorld, showWorld } from './world.js';
import { Travel } from './travel.js';
import { liftWhole, lowerView, raiseView, terrainHeight } from './terrain.js';
import { Curtain } from './curtain.js';
import { areaAt } from './ground.js';
import { thrift, thriftFor } from './thrift.js';
import { createTrafficSystem } from './traffic.js';
import { signalClock } from './traffic-signals.js';
import { ThirdPersonControllerManager } from './controllers.js';
import { TouchControls } from './touch-controls.js';
import { PhoneUI } from './phone-ui.js';
import { GamepadControls } from './gamepad-controls.js';
import { CameraSystem, camerasIn } from './cameras.js';
import { LightingSystem } from './lighting.js';
import { BahrainMapSystem } from './bahrain-map.js';
import { setupSceneCulling, updateSceneCulling, setCullingReach, releaseUploads } from './scene-culling.js';
import { CityAudioSystem } from './audio-system.js';
import { createQuality } from './quality.js';
import { VisitGuard, showNote, showNoWebGPU, showStop, troubles } from './recovery.js';
import { sendReport } from './crash-report.js';

const TOLD = 'The details below were sent to us, so that we can repair it. They say nothing about you.';

// Application setup, shader warm-up and frame loop.

window.gameArrived?.(); // every file is here (index.html watched over that)

async function initApp() {
  const container = document.getElementById('canvas-container');
  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingStatus = document.getElementById('loading-status');
  const loadingFill = document.getElementById('loading-progress');

  // One progress bar for the whole start-up. Each stage fills a share of it sized after its typical duration (see the
  // "[init]" timings logged below; `data` is fetching the code and data before this runs, which the stylesheet
  // animates). The fill glides through a stage as a compositor transition, so it keeps moving while the
  // stage's synchronous work blocks the main thread, at the pace the earlier stages ran at on this machine.
  const STAGE_MS = {
    data: 1800, renderer: 50, lighting: 60, country: 600, cityGrid: 1100, blocks: 1100, streetDetails: 1100,
    network: 1600, signals: 300, roadPaint: 200, culling: 500, traffic: 500, controllers: 50, ui: 50, postFX: 60,
    compile: 3900, warmup: 1950, gpu: 300
  };
  const stageNames = Object.keys(STAGE_MS);
  const totalStageMs = stageNames.reduce((sum, name) => sum + STAGE_MS[name], 0);
  const loadingStartedAt = performance.now();
  let loadingStage = { from: 0, to: STAGE_MS.data / totalStageMs };

  const setLoadingProgress = (p, seconds = 0.3) => {
    if (!loadingFill) return;
    loadingFill.style.animation = 'none';
    loadingFill.style.transition = `transform ${seconds}s ${seconds > 0.3 ? 'linear' : 'ease'}`;
    loadingFill.style.transform = `scaleX(${Math.min(1, Math.max(0, p))})`;
  };
  // Progress through the current stage, for stages that can measure it
  const setStageProgress = (f) => setLoadingProgress(loadingStage.from + (loadingStage.to - loadingStage.from) * f);

  function beginLoadingStage(message, name, glide = true) {
    if (loadingStatus) loadingStatus.textContent = message;
    const index = stageNames.indexOf(name);
    const before = stageNames.slice(0, index).reduce((sum, n) => sum + STAGE_MS[n], 0);
    loadingStage = { from: before / totalStageMs, to: (before + STAGE_MS[name]) / totalStageMs };
    if (!glide) return setLoadingProgress(loadingStage.from);
    const ranMs = before - STAGE_MS.data;
    const pace = ranMs >= 1000 ? Math.min(4, Math.max(0.5, (performance.now() - loadingStartedAt) / ranMs)) : 1;
    setLoadingProgress(loadingStage.to, (STAGE_MS[name] * pace) / 1000);
  }

  async function showLoadingStage(message, name, glide) {
    beginLoadingStage(message, name, glide);
    if (document.hidden) return;
    // Let the label paint before synchronous work. The timeout also lets hidden tabs keep loading.
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 100);
      requestAnimationFrame(() => {
        clearTimeout(timeout);
        setTimeout(resolve, 0);
      });
    });
  }

  // (js/bahrain-geodata.js has loaded the area where the player was last time)
  const modelsComing = loadLandmarkModules(AREA.id);
  await showLoadingStage('Initializing graphics...', 'renderer');

  // 0. What this device can do. WebGPU only: on the WebGL2 fallback the city runs at a fraction of the frame rate and its
  // people, whose poses are read from a storage buffer, are not drawn
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance', featureLevel: 'compatibility' }).catch(() => null);
  if (!adapter) return showNoWebGPU();
  const attempt = (get) => { try { return get(); } catch { return undefined; } }; // storage may be forbidden
  const quality = createQuality({
    coarse: matchMedia('(pointer: coarse)').matches,
    touchPoints: navigator.maxTouchPoints,
    screen: Math.min(screen.width, screen.height),
    platform: navigator.platform,
    memory: navigator.deviceMemory,
    cores: navigator.hardwareConcurrency,
    gpu: `${adapter.info?.vendor || ''} ${adapter.info?.architecture || ''}`
  }, { storage: attempt(() => localStorage), address: location.search, dpr: devicePixelRatio, onChange: onQualityChange });
  const touchDevice = quality.device.kind !== 'desktop';
  // A phone ends a page that takes too much memory without a word and starts it again: more carefully, then
  const visit = new VisitGuard({ local: attempt(() => localStorage), session: attempt(() => sessionStorage) });
  const brokeDown = visit.begin();
  if (brokeDown && touchDevice) {
    quality.memory.brokeDown();
    quality.begin();
  }
  thrift.level = thriftFor(quality.device, new URLSearchParams(location.search).get('thrift'));
  if (thrift.level) console.info(`[thrift] level ${thrift.level}`);
  let stopped = false, playing = false, renderer = null;
  // Start-up phase timings (logged once as "[init] ...") to keep load-time regressions traceable
  const initTimings = [];
  let initMark = performance.now();
  const markInit = (label) => {
    const now = performance.now();
    initTimings.push(`${label} ${Math.round(now - initMark)}ms`);
    initMark = now;
  };
  // How this visit goes, for reports of it: also of one that ends without a word, which the next visit makes
  const standing = () => ({
    level: thrift.level, quality: quality.level.id, area: AREA.id, seconds: performance.now() / 1000,
    memory: (renderer?.info?.memory?.total || 0) / 1e6, start: initTimings.join(', ').replace(/ms/g, '')
  });
  visit.about = standing;
  // What is told of a breakdown (js/crash-report.js)
  const tell = (kind, cause, more) => sendReport({
    kind, cause, device: `${quality.device.kind}${quality.device.weak ? ', weak' : ''}`, gpu: `${adapter.info?.vendor || '?'} ${adapter.info?.architecture || ''}`,
    ...standing(), ...more
  });
  if (brokeDown) {
    const { level, quality: picture, area, seconds, memory, start = '' } = visit.last;
    tell('vanished', `The last visit ended without a word while ${brokeDown}`, { level, quality: picture, area, seconds, memory, start });
  }
  // The city cannot go on: say so, over whatever is shown, and offer a fresh start. A phone that gives up while loading
  // gets it unasked, twice, each time with a simpler picture. `cause`: what the browser says, for whoever is to help
  function stopWith(title, lead, { careful = true, label = 'Start again with simpler graphics', cause = '', error = null } = {}) {
    if (stopped) return;
    stopped = true;
    visit.end();
    attempt(savePlace);
    const again = () => {
      if (careful) quality.memory.brokeDown();
      location.reload();
    };
    const { info } = adapter, seconds = Math.round(performance.now() / 1000);
    const report = troubles(attempt(() => sessionStorage), [cause || title,
      `${playing ? 'playing' : `at "${loadingStatus?.textContent || 'start'}"`}, after ${seconds} s, level ${thrift.level}/${quality.level.id}`,
      `${info?.vendor || '?'} ${info?.architecture || ''}, graphics memory ${Math.round((renderer?.info?.memory?.total || 0) / 1e6)} MB`].join('; '));
    const unasked = careful && !playing && touchDevice && quality.memory.caution < 2 && !document.hidden;
    const told = tell(unasked ? 'restarted' : 'stopped', cause || title, {
      error, stage: playing ? 'playing' : loadingStatus?.textContent || 'start'
    });
    if (unasked) {
      if (loadingStatus) loadingStatus.textContent = 'That was too much for this device. Starting again with simpler graphics...';
      setTimeout(again, 2500);
      return;
    }
    showStop({ title, lead, lines: told ? [TOLD] : [], report, actions: [[careful && quality.memory.caution >= 2 ? 'Try again' : label, again]] });
  }
  let savePlace = () => {}; // (once there is a player)
  const gpuIdle = () => Promise.resolve(renderer.backend.device?.queue.onSubmittedWorkDone()).catch(() => {});

  // 1. Initialize Three.js WebGPURenderer with 32-bit float reversedDepthBuffer.
  // Firefox WebGL2 incurs a heavy renderbufferStorageMultisample + blitFramebuffer stall
  // on multisampled floating-point MRT post-processing render targets, so disable MSAA on Firefox.
  const isFirefox = typeof navigator !== 'undefined' && /Firefox\//.test(navigator.userAgent);
  renderer = new THREE.WebGPURenderer({
    antialias: !isFirefox && thrift.smoothEdges,
    powerPreference: 'high-performance',
    reversedDepthBuffer: true,
    depth: false // the canvas only gets the finished picture; the scene pass has a depth buffer of its own
  });
  renderer.shadowMap.enabled = thrift.shadows;
  renderer.lighting = createLighting();
  // The canvas fills its container by its style; how many pixels it has is settled below (applySize)
  Object.assign(renderer.domElement.style, { display: 'block', width: '100%', height: '100%' });
  container.appendChild(renderer.domElement);

  // Clustered lights, their grid allocated for the largest scene this screen can come to, either way up: growing it
  // later would compile every material in the city again
  function createLighting() {
    const lighting = new ClusteredLighting(256, 32, 28, 48), createNode = lighting.createNode.bind(lighting);
    const { resolution } = quality.most, tiles = (px) => Math.ceil(px * resolution / lighting.tileSize);
    const clusters = tiles(Math.max(screen.width, innerWidth)) * tiles(Math.max(screen.height, innerHeight)) * lighting.zSlices;
    lighting.createNode = (lights) => {
      const node = createNode(lights), create = node._create?.bind(node);
      if (create) node._create = (count) => create(Math.max(count, Math.ceil(clusters / 1.5))); // (it adds half itself)
      return node;
    };
    return lighting;
  }

  await renderer.init();
  if (!renderer.backend.isWebGPUBackend) {
    renderer.dispose();
    renderer.domElement.remove();
    visit.end();
    return showNoWebGPU();
  }
  const reportLoss = renderer.onDeviceLost.bind(renderer), reportError = renderer.onError.bind(renderer);
  renderer.onDeviceLost = (info) => {
    reportLoss(info);
    // Phones take the graphics back from a page in the background: that is no reason to draw less
    const away = document.hidden || performance.now() - shownAt < 3000;
    stopWith('The graphics stopped', away ? 'Your device took them back while the page was in the background. Your place is saved.'
      : 'This device could not keep up or ran out of memory. Your place is saved.',
      { cause: `device lost (${info.reason || 'unknown'}): ${info.message || 'no message'}`, ...(away && { careful: false, label: 'Go on' }) });
  };
  // (three.js keeps quiet about a device that was destroyed, supposing the page did it; this one never does)
  renderer.backend.device.lost.then(({ reason, message }) => {
    if (reason === 'destroyed') renderer.onDeviceLost({ api: 'WebGPU', reason, message });
  });
  renderer.onError = (info) => {
    reportError(info);
    if (info.type === 'GPUOutOfMemoryError') stopWith('Out of graphics memory', 'The city did not fit into this device\'s memory. Your place is saved.', { cause: `out of memory: ${info.message || ''}` });
  };
  // A page nobody sees neither draws nor simulates (the loop below), and goes on where it was
  let shownAt = -Infinity, resumed = false;
  document.addEventListener('visibilitychange', () => {
    visit.aside(document.hidden);
    if (document.hidden) return;
    shownAt = performance.now();
    resumed = true;
    quality.governor.pause();
  });
  window.addEventListener('pagehide', () => visit.end());
  markInit('renderer');

  // 2. Scene, atmosphere and lighting
  await showLoadingStage('Creating sky and environment lighting...', 'lighting');
  const scene = new THREE.Scene();
  const lightingSystem = new LightingSystem(scene, renderer);
  markInit('lighting');

  // 3. Build what is there for good, the country and the lights that all areas share, and then the area the player starts in
  //    (js/world.js), with the traffic on its streets
  await showLoadingStage('Building the rest of Bahrain...', 'country');
  const sea = buildSea(scene), { group: country, update: updateCountry } = buildCountry(scene);
  const kit = {
    scene, streetLights: createStreetLights(scene), storeLights: createStoreLights(scene),
    shadow: thrift.shadows ? lightingSystem.sunLight.shadow : null, smallThings: thrift.smallThings
  };
  if (!thrift.shadows) lightingSystem.sunLight.castShadow = false;
  let world = null, stage = 'country';
  for (const steps = layWorld(kit, AREA.id, null, await modelsComing); !world;) {
    const { done, value } = steps.next();
    if (done) world = value;
    else if (STAGES[value] && value !== 'data') {
      markInit(stage);
      await showLoadingStage(STAGES[(stage = value)].says, value);
    }
  }
  showWorld(kit, world);
  sea.userData.area = world.id;
  markInit(stage);
  await showLoadingStage('Creating traffic and pedestrian routes...', 'traffic');
  const trafficSystem = createTrafficSystem(scene, null, null, world.network);
  markInit('traffic');

  // 4. Initialize Third-Person Controllers (Person, Car, Cyclist, Helicopter) & Multi-Camera System
  await showLoadingStage('Preparing player, vehicles and controls...', 'controllers');
  const controllerManager = new ThirdPersonControllerManager(scene, world.colliders);
  // People knocked down land on the same ground as the player and bounce off the same buildings & street furniture
  trafficSystem.setWorld({
    ground: (x, z) => controllerManager.getGroundHeight(x, z, 'person'),
    colliders: (x, z, r) => controllerManager.nearColliders(x, z, r),
    contact: (c, x, y, z, r, out) => controllerManager.sphereContact(c, x, y, z, r, out)
  });
  liftWhole(controllerManager.entities.helicopter.mesh, controllerManager.entities.helicopter.position); // (it doesn't bend over cliffs)
  // Reuse teleport placement so saved players return at rest, close to their last positions. Those in an area that isn't
  // loaded wait there as they were.
  const saved = savedPlaces();
  if (saved) {
    for (const mode of Object.keys(controllerManager.entities)) {
      const p = saved.entities[mode];
      if (!p || ![p.x, p.y, p.z, p.heading].every(Number.isFinite)) continue;
      controllerManager.setMode(mode);
      if (mode === 'helicopter' || mode === saved.activeMode || areaAt(p.x, p.z)) controllerManager.teleportActiveTo(p.x, p.z, p.heading, p.y);
      else controllerManager.leaveAt(mode, p);
    }
    controllerManager.setMode(Object.hasOwn(controllerManager.entities, saved.activeMode) ? saved.activeMode : 'car');
  }

  function savePlayerState() {
    try {
      const entities = Object.fromEntries(Object.entries(controllerManager.entities).map(([mode, entity]) => [mode, {
        x: entity.position.x, y: entity.position.y, z: entity.position.z, heading: entity.heading
      }]));
      localStorage.setItem(SAVED, JSON.stringify({ version: 1, activeMode: controllerManager.activeMode, entities }));
    } catch { /* Storage may be disabled or full. */ }
  }

  savePlace = savePlayerState;

  const cameraSystem = new CameraSystem(renderer.domElement, controllerManager);
  const touchControls = new TouchControls(controllerManager);
  touchControls.onHorn = () => audioSystem.honk(controllerManager.getActiveEntity());
  const soundButton = document.getElementById('btn-sound');
  const soundRow = document.getElementById('menu-sound'); // the phones' menu
  const audioSystem = new CityAudioSystem({ controllerManager, trafficSystem, trafficSignals: world.signals }, {
    onStateChange: updateSoundButton
  });
  function updateSoundButton() {
    if (!soundButton) return;
    soundButton.disabled = !audioSystem.supported;
    soundButton.setAttribute('aria-pressed', String(audioSystem.enabled));
    soundButton.setAttribute('aria-label', audioSystem.enabled ? 'Mute sound' : 'Enable sound');
    soundButton.title = audioSystem.supported ? `${audioSystem.enabled ? 'Mute' : 'Enable'} sound [N]` : 'Web Audio is unavailable';
    soundButton.querySelector('use').setAttribute('href', audioSystem.enabled ? '#i-sound' : '#i-sound-off');
    if (!soundRow) return;
    soundRow.disabled = !audioSystem.supported;
    soundRow.setAttribute('aria-pressed', String(audioSystem.enabled));
    soundRow.querySelector('use').setAttribute('href', audioSystem.enabled ? '#i-sound' : '#i-sound-off');
    soundRow.querySelector('.menu-state').textContent = audioSystem.enabled ? 'On' : 'Off';
  }
  for (const button of [soundButton, soundRow]) button?.addEventListener('click', () => audioSystem.setEnabled(!audioSystem.enabled));
  updateSoundButton();
  // pagehide also covers navigation away on mobile; preserve the context across back-forward cache restores.
  window.addEventListener('pagehide', (event) => {
    savePlayerState();
    if (!event.persisted) audioSystem.dispose();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) savePlayerState(); });
  markInit('controllers');

  // The country's static geometry: chunk & distance-cull it, shadow stand-ins for the big casters (scene-culling.js). (The
  // area has done that for itself.)
  setupSceneCulling(scene, [country], kit.shadow);
  // On phones the city's vertices are kept once, by the GPU, instead of twice
  const uploads = touchDevice ? releaseUploads(renderer) : { add() {}, flush() {} };
  uploads.add([world.root, country]);

  // Initialize static world matrices once, including the chunks and shadow proxies created above.
  // Crowd, tree and building-detail animation changes instance/pose buffers, not Object3D transforms.
  const dynamicRoots = [
    trafficSystem.group,
    scene.getObjectByName('StoreClusteredLights'),
    scene.getObjectByName('StreetClusteredLights'),
    ...Object.values(controllerManager.entities).map((entity) => entity.mesh),
    controllerManager.entities.cyclist.helmet
  ];
  scene.updateMatrixWorld(true);
  scene.matrixWorldAutoUpdate = false;

  // 5. The way from the scene to the canvas (post-processing.js): ambient occlusion, FSR 1 upscaling, bloom and filmic
  //    toning, at the level and the resolution quality.js finds for this device
  await showLoadingStage('Setting up visual effects, map and interface...', 'ui');
  const renderPath = createRenderPath(renderer, scene, cameraSystem.camera, { occlusion: thrift.occlusion && (quality.level.ao || !touchDevice) });
  const { scenePass, sceneMRT, colorGrade } = renderPath;

  // The size of the canvas's place on the page. The camera follows it at once; the pixels, which mean new textures, wait
  // until it has stopped changing (a phone turning, its address bar sliding away): until then the picture is stretched
  // to its place, undistorted because the camera has the right shape already.
  const view = { width: innerWidth, height: innerHeight, changedAt: -Infinity };
  function measureView() {
    const width = container.clientWidth || innerWidth, height = container.clientHeight || innerHeight;
    if (width === view.width && height === view.height) return;
    Object.assign(view, { width, height, changedAt: performance.now() });
    cameraSystem.onResize(width, height);
  }
  measureView();
  cameraSystem.onResize(view.width, view.height);
  if (typeof ResizeObserver === 'function') new ResizeObserver(measureView).observe(container);
  window.addEventListener('resize', measureView);

  const pending = { size: true, level: true };
  function onQualityChange(state, why) {
    pending.size = pending.level = true;
    document.documentElement.dataset.detail = quality.level.id;
    console.info(`[quality] ${quality.level.id}, ${state.resolution.toFixed(2)} pixels per CSS pixel${state.half ? ', every second frame' : ''}: ${why}`);
    showChoice();
  }
  // Just before a frame is drawn, so that nothing shows in between
  function applyQuality() {
    if (view.changedAt > -Infinity && performance.now() - view.changedAt > 180) {
      view.changedAt = -Infinity;
      pending.size = true;
      quality.governor.pause();
    }
    if (pending.level) {
      const { ao, shadow, reach, roofs, trees, props, land, lights, cars, people } = quality.level;
      renderPath.setOcclusion(ao);
      lightingSystem.setShadows(shadow, reach);
      travel.setDetail({ roofs, trees, lights });
      trafficSystem.setDetail({ cars, people, lights });
      setCullingReach({ props, land });
    }
    if (pending.size && (view.changedAt === -Infinity || !warmedUp)) {
      renderPath.setSize(view.width, view.height, quality.canvasRatio, quality.governor.state.resolution);
      pending.size = false;
    }
    pending.level = false;
  }

  // The buttons that choose between smooth and sharp ([data-quality]), wherever the interface has them
  function showChoice() {
    for (const button of document.querySelectorAll('button[data-quality]')) {
      const active = button.dataset.quality === quality.choice;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button[data-quality]') : null;
    if (button) quality.choose(button.dataset.quality);
  });
  document.documentElement.dataset.detail = quality.level.id;
  document.documentElement.dataset.device = quality.device.kind;
  showChoice();

  // The camera menu lists the presets of cameras.js that the present area has; the first six have a key of their own
  const CAMERA_KEYS = ['Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'];
  let cameraButtons = [];
  function buildCameraMenu() {
    const menu = document.getElementById('camera-popover');
    if (!menu) return;
    for (const old of menu.querySelectorAll('.cam-btn, .pop-title')) old.remove();
    const element = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
    const titles = { follow: 'Follow', scenic: 'Scenic' };
    let category = '';
    cameraButtons = camerasIn(AREA.id).map((preset, i) => {
      if (preset.category !== category) {
        category = preset.category;
        menu.append(element('div', 'pop-title', titles[category]));
      }
      const button = element('button', 'pop-item cam-btn', '');
      button.type = 'button';
      button.dataset.camera = preset.id;
      button.append(element('span', 'pop-name', preset.name));
      if (CAMERA_KEYS[i]) button.append(element('kbd', '', CAMERA_KEYS[i].slice(-1)));
      button.classList.toggle('active', preset.id === cameraSystem.activePresetId);
      button.addEventListener('click', () => {
        selectCamera(preset.id, true);
        closePopovers();
      });
      menu.append(button);
      return button;
    });
  }

  // 6. Wire UI Controls (Strictly using safe DOM APIs: textContent, classList, addEventListener)
  const modeButtons = document.querySelectorAll('[data-mode]');
  buildCameraMenu();
  const timeButtons = document.querySelectorAll('[data-time]');
  const teleportButtons = document.querySelectorAll('[data-teleport]');
  const hudToggleBtn = document.getElementById('btn-toggle-hud');
  const modeSwitch = document.getElementById('mode-switch');
  touchControls.onAvailabilityChange = placeModeIndicator;

  const elFps = document.getElementById('hud-fps');
  const elMenuFps = document.getElementById('menu-fps');
  const elMode = document.getElementById('hud-active-mode');
  const elCamera = document.getElementById('hud-active-camera');
  const elSpeed = document.getElementById('hud-speed');
  const elSpeedMeter = document.getElementById('hud-speed-meter');
  const elAltitude = document.getElementById('hud-altitude');
  const elLocation = document.getElementById('hud-location');
  const elControlsHint = document.getElementById('hud-controls-hint');
  const gamepadControls = new GamepadControls(controllerManager, cameraSystem, {
    onCycleMode: (step) => {
      const modes = ['person', 'car', 'cyclist', 'helicopter'];
      selectMode(modes[(modes.indexOf(controllerManager.activeMode) + step + modes.length) % modes.length]);
    },
    onCycleCamera: cycleCamera,
    onToggleMap: () => mapSystem.toggleFullMap(!mapSystem.isFullMapOpen),
    onCloseMap: () => mapSystem.toggleFullMap(false)
  });

  // Keyboard guide for each mode: [keys, action]
  const controlHints = {
    person: [[['W', 'S'], 'Walk / Run'], [['A', 'D'], 'Turn'], [['Space'], 'Jump'], [['Drag'], 'Orbit']],
    car: [[['W', 'S'], 'Drive / Reverse'], [['A', 'D'], 'Steer'], [['B'], 'Horn'], [['Drag'], 'Orbit']],
    cyclist: [[['W', 'S'], 'Pedal / Reverse'], [['Space'], 'Brake'], [['A', 'D'], 'Lean & Turn'], [['Drag'], 'Orbit']],
    helicopter: [[['W', 'S'], 'Pitch'], [['A', 'D'], 'Yaw'], [['Space', 'E'], 'Ascend'], [['Q', 'C'], 'Descend']]
  };
  // Top speeds in km/h (controllers.js caps them at 8.2, 36, 19 & 52 m/s): full scale of the speed meter
  const topSpeedKmh = { person: 30, car: 130, cyclist: 68, helicopter: 187 };

  function renderControlHints(mode) {
    if (!elControlsHint) return;
    const items = (controlHints[mode] || []).map(([keys, action]) => {
      const item = document.createElement('span');
      item.className = 'hint';
      for (const key of keys) {
        const kbd = document.createElement('kbd');
        kbd.textContent = key;
        item.appendChild(kbd);
      }
      const label = document.createElement('span');
      label.className = 'hint-label';
      label.textContent = action;
      item.appendChild(label);
      return item;
    });
    elControlsHint.replaceChildren(...items);
  }

  // The taxi-yellow pill under the selected mode glides from button to button
  function placeModeIndicator() {
    const active = modeSwitch ? modeSwitch.querySelector('.mode-btn.active') : null;
    if (!active) return;
    modeSwitch.style.setProperty('--ind-x', `${active.offsetLeft}px`);
    modeSwitch.style.setProperty('--ind-w', `${active.offsetWidth}px`);
  }

  function selectMode(mode) {
    const { x, z } = controllerManager.getActiveEntity().position;
    controllerManager.setMode(mode);
    touchControls.setMode(controllerManager.activeMode);
    phoneUI.showHint(controllerManager.activeMode);
    gamepadControls.reset();
    modeButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === mode);
    });
    document.body.dataset.mode = mode;
    placeModeIndicator();
    const ent = controllerManager.getActiveEntity();
    if (elMode) elMode.textContent = ent.label;
    renderControlHints(mode);
    // Everything waits where it was last left, but not in another area: from there it comes along. From somewhere over the
    // country one goes back to where it waits
    const here = zoneAt(x, z), there = zoneAt(ent.position.x, ent.position.z);
    const comeAlong = () => {
      const at = mode === 'car' || mode === 'cyclist' ? roadsideArrival(x, z, { minWidth: 5 }) : { x, z, heading: ent.heading };
      controllerManager.teleportActiveTo(at.x, at.z, at.heading, 0.5); // (the helicopter on its skids)
      cameraSystem.resetForTeleport();
    };
    const wanted = here && (here !== there || Math.hypot(ent.position.x - x, ent.position.z - z) > 3000) ? comeAlong : null;
    const area = here || there;
    if (area && mode !== 'helicopter' && area !== travel.here.area) travel.go(area.id, wanted || (() => cameraSystem.resetForTeleport()));
    else wanted?.();

    // If currently on a static scenic camera, switch to 3rd-Person Chase so user sees their selected character/vehicle
    const currentCam = cameraSystem.getActivePreset();
    if (currentCam.category !== 'follow') {
      selectCamera('chase', false);
    }
  }

  function selectCamera(camId, snap = false) {
    cameraSystem.setCameraPreset(camId, snap);
    cameraButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-camera') === camId);
    });
    const preset = cameraSystem.getActivePreset();
    if (elCamera) elCamera.textContent = preset.name;
  }

  // Steps through the cameras (V / Shift+V, and the arrows either side of the camera name)
  function cycleCamera(step) {
    const cameras = camerasIn(AREA.id), n = cameras.length;
    const idx = cameras.findIndex((p) => p.id === cameraSystem.activePresetId);
    selectCamera(cameras[(idx + step + n) % n].id, true);
  }

  // Changes of time of day blend over a couple of seconds (`instant` for the first one)
  const TIME_TRANSITION = 2;
  function selectTime(timeId, instant = false) {
    if (instant) {
      lightingSystem.applyPreset(timeId);
      colorGrade.applyPreset(lightingSystem.activePresetId);
    } else if (timeId !== lightingSystem.activePresetId) {
      lightingSystem.transitionTo(timeId, TIME_TRANSITION);
      colorGrade.transitionTo(lightingSystem.activePresetId, TIME_TRANSITION);
    }
    timeButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-time') === timeId);
    });
  }

  // Popovers (native [popover]: light dismiss & Esc for free) open against the control that toggles them: data-anchor
  // names the element they sit above / below, data-align the one whose right edge they line up with
  const popovers = document.querySelectorAll('.popover[popover]');
  const supportsPopover = typeof HTMLElement.prototype.togglePopover === 'function';
  function closePopovers() {
    if (!supportsPopover) return;
    popovers.forEach((pop) => {
      if (pop.matches(':popover-open')) pop.hidePopover();
    });
  }
  popovers.forEach((pop) => {
    const invokers = [...document.querySelectorAll(`[popovertarget="${pop.id}"]`)]; // phones have one of their own
    const invoker = invokers.at(-1);
    pop.addEventListener('beforetoggle', (e) => {
      const open = e.newState === 'open';
      for (const button of invokers) button.classList.toggle('is-open', open);
      if (!open) return;
      if (touchControls.available) return pop.removeAttribute('style'); // a sheet at the bottom of the screen (css/style.css)
      const anchor = document.getElementById(pop.dataset.anchor) || invoker;
      const align = document.getElementById(pop.dataset.align) || invoker;
      if (!anchor || !align) return;
      const r = anchor.getBoundingClientRect();
      const spaceAbove = Math.max(0, r.top - 20);
      const spaceBelow = Math.max(0, window.innerHeight - r.bottom - 20);
      let above = pop.dataset.side === 'above';
      // The camera control moves to the top on touch screens; open toward the available space.
      if ((above ? spaceAbove : spaceBelow) < 160) above = spaceAbove > spaceBelow;
      pop.style.right = `${Math.max(8, window.innerWidth - align.getBoundingClientRect().right)}px`;
      if (above) {
        pop.style.top = 'auto';
        pop.style.bottom = `${window.innerHeight - r.top + 8}px`;
        pop.style.maxHeight = `${spaceAbove}px`;
      } else {
        pop.style.bottom = 'auto';
        pop.style.top = `${r.bottom + 8}px`;
        pop.style.maxHeight = `${spaceBelow}px`;
      }
    });
  });

  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectMode(btn.getAttribute('data-mode'));
    });
  });


  const camPrevBtn = document.getElementById('cam-prev');
  const camNextBtn = document.getElementById('cam-next');
  if (camPrevBtn) camPrevBtn.addEventListener('click', () => cycleCamera(-1));
  if (camNextBtn) camNextBtn.addEventListener('click', () => cycleCamera(1));

  timeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectTime(btn.getAttribute('data-time'));
    });
  });

  // A mouse click mustn't leave the focus on a HUD button, or Space (jump / ascend) and Enter would press it again
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button') : null;
    if (btn && e.detail > 0) btn.blur();
  });

  // Where you are: the place's name over its street corner, drawn as a pair of street-name signs
  let roadNames = new Set(ROADS.map((r) => r.name)); // (of the area that is loaded)
  let locationText = '';
  function renderLocation(label) {
    if (!elLocation || label === locationText) return;
    locationText = label;
    let place = '';
    let streets = label;
    const split = label.indexOf(' · ');
    if (split >= 0) {
      place = label.slice(0, split);
      streets = label.slice(split + 3);
      if (roadNames.has(place)) [place, streets] = [streets, place]; // "street · neighbourhood"
    } else if (!label.includes(' & ') && !roadNames.has(label)) {
      place = label;
      streets = '';
    }
    const nodes = [];
    if (place) {
      const el = document.createElement('div');
      el.className = 'location-place';
      el.textContent = place;
      nodes.push(el);
    }
    if (streets) {
      const row = document.createElement('div');
      row.className = 'location-signs';
      if (streets.startsWith('near ')) {
        streets = streets.slice(5);
        const near = document.createElement('span');
        near.className = 'location-near';
        near.textContent = 'near';
        row.appendChild(near);
      }
      for (const name of streets.split(' & ')) {
        const sign = document.createElement('span');
        sign.className = 'street-sign';
        sign.textContent = name;
        row.appendChild(sign);
      }
      nodes.push(row);
    }
    elLocation.replaceChildren(...nodes);
  }

  // Arrivals by map face along the street there rather than the houses across it
  function headingAlongStreet(x, z) {
    const [nearest] = nearestRoads(x, z, 40);
    return nearest ? Math.atan2(nearest.dx, nearest.dz) : Math.PI;
  }

  // To another area the curtain falls first (js/travel.js)
  function teleportTo(x, z, heading) {
    const zone = zoneAt(x, z);
    if (!zone || zone.id === travel.here.id) return arriveAt(x, z, heading);
    travel.go(zone.id, () => {
      const at = controllerManager.activeMode === 'helicopter' ? { x, z } : clampToGround(x, z, 3);
      arriveAt(at.x, at.z, heading);
    });
    return { x, z };
  }

  function arriveAt(x, z, heading = headingAlongStreet(x, z)) {
    const destination = controllerManager.teleportActiveTo(x, z, heading);
    touchControls.reset();
    gamepadControls.reset();
    cameraSystem.resetForTeleport();
    selectCamera('chase', true);
    mapSystem.waypoint = {
      x: destination.x,
      z: destination.z,
      name: getLocationLabel(destination.x, destination.z)
    };
    return destination;
  }

  const mapSystem = new BahrainMapSystem({
    controllerManager,
    cameraSystem,
    allBlocks: world.allBlocks,
    onToggle: (open) => {
      controllerManager.resetInput();
      touchControls.setEnabled(!open);
      gamepadControls.setEnabled(!open);
      phoneUI.mapToggled(open);
    },
    onTeleport: teleportTo,
    onFly: () => selectMode('helicopter')
  });

  teleportButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-teleport');
      const loc = TELEPORT_LOCATIONS[key];
      if (loc) {
        const arrive = () => {
          const { x, z, heading } = loc.arrive();
          arriveAt(x, z, heading);
        };
        if (loc.area === travel.here.id) arrive();
        else travel.go(loc.area, arrive);
      }
      closePopovers();
    });
  });

  const openMapBtn = document.getElementById('btn-open-map');
  if (openMapBtn) openMapBtn.addEventListener('click', () => mapSystem.toggleFullMap(true));
  const phoneUI = new PhoneUI({ touchControls, mapSystem, audioSystem, hudToggle: hudToggleBtn });

  if (hudToggleBtn) {
    hudToggleBtn.addEventListener('click', () => {
      document.body.classList.toggle('hud-minimized');
      const isMin = document.body.classList.contains('hud-minimized');
      hudToggleBtn.setAttribute('aria-pressed', String(isMin));
      hudToggleBtn.setAttribute('aria-label', isMin ? 'Show HUD' : 'Hide HUD');
      hudToggleBtn.title = isMin ? 'Show the HUD [H]' : 'Clean view: hide the HUD [H]';
      if (isMin) closePopovers();
    });
  }

  // Global keyboard shortcuts for modes (1-4), cameras (V / 5-0), and HUD (H)
  window.addEventListener('keydown', (e) => {
    if (isTypingInField(e)) return;
    switch (e.code) {
      case 'Digit1':
        selectMode('person');
        break;
      case 'Digit2':
        selectMode('car');
        break;
      case 'Digit3':
        selectMode('cyclist');
        break;
      case 'Digit4':
        selectMode('helicopter');
        break;
      case 'KeyV':
        cycleCamera(e.shiftKey ? -1 : 1);
        break;
      case 'KeyH':
        if (hudToggleBtn) hudToggleBtn.click();
        break;
      case 'KeyN':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) audioSystem.setEnabled(!audioSystem.enabled);
        break;
      case 'KeyB':
        if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !mapSystem.isFullMapOpen) audioSystem.honk(controllerManager.getActiveEntity());
        break;
      default: {
        const preset = camerasIn(AREA.id)[CAMERA_KEYS.indexOf(e.code)];
        if (preset) selectCamera(preset.id, true);
      }
    }
  });

  window.addEventListener('resize', () => {
    placeModeIndicator();
    if (mapSystem.isFullMapOpen) {
      mapSystem.resizeFullCanvas();
      mapSystem.renderFullMap();
    }
  });

  // From one area to another (js/travel.js): what has to hear about it
  const travel = new Travel({
    kit, renderer, world, prepare, alone: touchDevice, curtain: new Curtain(),
    settled: () => Promise.race([nextFrames(3).then(gpuIdle), new Promise((resolve) => setTimeout(resolve, 6000))]),
    on: {
      leave() {
        world = null;
        trafficSystem.setNetwork(null);
        controllerManager.setColliders([]);
        audioSystem.areaChanged([]);
        mapSystem.areaChanged([]);
      },
      arrive(next, jumped) {
        world = next;
        sea.userData.area = next.id;
        roadNames = new Set(ROADS.map((r) => r.name));
        trafficSystem.setNetwork(next.network);
        audioSystem.areaChanged(next.signals.colliders);
        mapSystem.areaChanged(next.allBlocks);
        buildCameraMenu();
        const { area } = cameraSystem.getActivePreset();
        if (area && area !== next.id) selectCamera('chase', true); // its view stayed behind
        if (jumped) cameraSystem.resetForTeleport();
      },
      colliders(worlds) { controllerManager.setColliders(worlds.flatMap((w) => w.colliders)); },
      settle() { controllerManager.settle(); },
      curtain(open) {
        resumed = true; // no time has passed behind it
        quality.governor.pause();
        controllerManager.resetInput();
        if (open) return visit.phase && visit.playing();
        savePlayerState();
        if (touchDevice) visit.building();
        closePopovers();
        if (mapSystem.isFullMapOpen) mapSystem.toggleFullMap(false);
      },
      failed(area, stay, error) {
        if (!stay) return stopWith('Something broke', 'The way to another part of Bahrain ended in an error. Your place is saved.', { cause: String(error?.message || error), error });
        showNote(`${area.name} could not be loaded. Is there a connection?`);
        const ent = controllerManager.getActiveEntity(), { minX, maxX, minZ, maxZ } = travel.here.area, inset = 15;
        if (areaAt(ent.position.x, ent.position.z) || controllerManager.activeMode === 'helicopter') return;
        arriveAt(Math.min(maxX - inset, Math.max(minX + inset, ent.position.x)), Math.min(maxZ - inset, Math.max(minZ + inset, ent.position.z)), ent.heading);
      }
    }
  });

  // Initialize the UI and chase camera around the restored player, or in the taxi at Bab Al Bahrain on a first visit.
  selectMode(controllerManager.activeMode);
  selectCamera('chase', true);
  selectTime('midday', true);
  // the web fonts change the buttons' widths once they arrive
  if (document.fonts) document.fonts.ready.then(placeModeIndicator);
  markInit('ui');

  // Compile shaders behind the loading screen. Overlapping compileAsync() jobs keep compilation moving
  // while individual jobs yield to the browser.
  const nextTask = () => (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((resolve) => setTimeout(resolve, 0)));
  async function precompileShaders() {
    await showLoadingStage('Preparing bloom...', 'postFX');
    // An empty frame first: it sets up the post-processing chain, which configures the scene pass's render target
    // (MSAA samples, depth format), so the pipelines compiled below are the very ones the scene pass asks for
    applyQuality();
    scene.visible = false;
    renderPath.render();
    scene.visible = true;
    markInit('postFX');

    // Every visible object with frustum culling off (like the warm-up frame, see the loop). Plain meshes that share
    // a material share its shader, so one job compiles them in turn (the first build serves the rest); every
    // instanced mesh gets a build of its own unless its chunks share a pipeline
    const culled = [];
    const jobs = [];
    const jobByMaterial = new Map();
    const pipelines = new Set();
    scene.traverseVisible((o) => {
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
      if (!o.isMesh && !o.isLine && !o.isPoints && !o.isSprite) return;
      // Use the first visible chunk: the original representative may be in an inactive tree cell. Shadow stand-ins
      // only draw in the shadow maps (the warm-up frame compiles those).
      if (o.userData.shadowProxy) return;
      const pipeline = o.userData.sharesPipelineWith || o;
      if (pipelines.has(pipeline)) return;
      pipelines.add(pipeline);
      if (o.isInstancedMesh || Array.isArray(o.material)) {
        jobs.push([o]);
        return;
      }
      let job = jobByMaterial.get(o.material);
      if (!job) {
        job = [];
        jobByMaterial.set(o.material, job);
        jobs.push(job);
      }
      job.push(o);
    });

    await showLoadingStage(`Compiling scene shaders... 0 / ${jobs.length} batches`, 'compile', false);
    renderer.setRenderTarget(scenePass.renderTarget);
    renderer.setMRT(sceneMRT);
    // compileAsync() goes by this instead of by the render target, which does have a depth buffer: with the canvas's
    // `false` every pipeline made here would be another than the frames ask for, and all would be compiled a second time
    renderer.depth = true;
    const compile = async (object) => {
      // Each compile starts in a task of its own: compileAsync() keeps one precompilation state on the renderer,
      // which must not be mid-step for two of them in the same microtask checkpoint
      await nextTask();
      try {
        await renderer.compileAsync(object, cameraSystem.camera, scene);
      } catch (e) {
        console.warn('[compile]', e); // the warm-up frame compiles it instead
      }
    };
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        for (const object of job) await compile(object);
        if (touchDevice) await gpuIdle(); // what it was sent is worked off before it gets more
        done++;
        if (loadingStatus) loadingStatus.textContent = `Compiling scene shaders... ${done} / ${jobs.length} batches`;
        setStageProgress(done / jobs.length);
      }
    };
    await Promise.all(Array.from({ length: thrift.compileAtOnce }, worker));
    renderer.depth = false;
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    for (const o of culled) o.frustumCulled = true;
  }

  /**
   * Gets the graphics card ready for what is below `root` before it is to be seen: its vertices and, where they are new,
   * its shaders. The renderer does that a few milliseconds a frame. Phones only get one mesh for each shader; the vertices
   * of the others follow when they come into view, as after the start: all at once they take twice the memory.
   */
  async function prepare(root) {
    const { camera } = cameraSystem, meshes = [], known = new Set(), portion = touchDevice ? 20 : 400;
    uploads.add([root]);
    root.traverseVisible((o) => {
      if (!o.isMesh || !o.layers.test(camera.layers)) return;
      if (touchDevice) {
        const pipeline = o.isInstancedMesh ? o.userData.sharesPipelineWith || o : o.material;
        if (known.has(pipeline)) return;
        known.add(pipeline);
      }
      meshes.push(o);
    });
    for (let i = 0; i < meshes.length; i += portion) {
      const batch = new THREE.Group(), before = [renderer.getRenderTarget(), renderer.getMRT(), renderer.depth];
      batch.children = meshes.slice(i, i + portion); // (they stay where they are)
      batch.matrixWorldAutoUpdate = false;
      const culled = batch.children.filter((o) => o.frustumCulled);
      for (const o of culled) o.frustumCulled = false;
      renderer.setRenderTarget(scenePass.renderTarget);
      renderer.setMRT(sceneMRT);
      renderer.depth = true; // (see precompileShaders)
      const ready = renderer.compileAsync(batch, camera, scene); // it notes the state at once and works afterwards
      renderer.setRenderTarget(before[0]);
      renderer.setMRT(before[1]);
      renderer.depth = before[2];
      for (const o of culled) o.frustumCulled = true;
      await ready;
      uploads.flush();
      if (touchDevice) await gpuIdle();
    }
  }

  // Resolves once `n` more frames are drawn
  const waiting = [];
  const nextFrames = (n) => new Promise((resolve) => waiting.push({ n, resolve }));
  function frameDrawn() {
    for (let i = waiting.length - 1; i >= 0; i--) if (--waiting[i].n <= 0) waiting.splice(i, 1)[0].resolve();
  }

  // The race track at Sakhir times whoever drives on it (js/lap-timer.js, fetched the first time)
  let lapTimer = null;
  function timeLaps(dt) {
    const mode = controllerManager.activeMode, driving = AREA.id === 'circuit' && (mode === 'car' || mode === 'cyclist');
    if (driving && !lapTimer) {
      lapTimer = { update() {} };
      import('./lap-timer.js').then((m) => { lapTimer = m.createLapTimer(); }).catch(() => {});
    }
    lapTimer?.update(driving ? controllerManager.getActiveEntity().position : null, dt);
  }

  let warmedUp = false; // see the first frame below
  await precompileShaders();
  markInit('compile');
  await showLoadingStage('Preparing shadows and the first frame...', 'warmup');

  // 6. Animation Loop
  let lastTime = performance.now();
  let elapsed = 0;
  let frameCount = 0;
  let fpsTimer = 0;
  let nextPlayerSave = 0;
  if (elFps) elFps.textContent = '60';

  function frame(now) {
    if (resumed) lastTime = now - 16; // time stood still while the page was hidden
    resumed = false;
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
    elapsed += dt;

    // Update 3rd-person controllers, camera, signals, traffic & vehicle collisions, building LODs, and dynamic shadow focus
    gamepadControls.update(dt);
    touchControls.showBrake(controllerManager.getActiveEntity().speed);
    controllerManager.update(dt, elapsed, cameraSystem.initialized ? cameraSystem.currentPos : null);
    cameraSystem.update(dt, elapsed);
    signalClock.value = elapsed;
    trafficSystem.update(
      dt,
      elapsed,
      cameraSystem.currentPos,
      controllerManager.getActiveEntity(),
      controllerManager.activeMode,
      cameraSystem.camera
    );
    if (!document.hidden && now >= nextPlayerSave) {
      savePlayerState();
      nextPlayerSave = now + 5000;
    }
    travel.update(elapsed, cameraSystem.currentPos, cameraSystem.camera);
    updateCountry(cameraSystem.currentPos);
    lightingSystem.update(cameraSystem.currentPos);
    mapSystem.update();
    audioSystem.update(dt, elapsed, cameraSystem.camera, lightingSystem.activePresetId === 'midnight');
    // Traffic collisions can move the player after controller updates; finalize moving hierarchies here.
    for (const root of dynamicRoots) root.updateMatrixWorld();
    raiseView(cameraSystem.camera, controllerManager.getActiveEntity().position); // everything below is drawn on the hills
    const warming = !warmedUp && thrift.shadows; // (see below)
    if (!warming) updateSceneCulling(cameraSystem.camera.position, cameraSystem.camera); // the warm-up frame draws every chunk

    // Render frame via TSL RenderPipeline (ambient occlusion and bloom)
    applyQuality();
    if (warming) {
      // First frame = pipeline warm-up behind the loading screen, for what precompileShaders() can't reach (the shadow
      // map passes; where there are none, nothing is left to do and what is out of view need not be loaded yet): with frustum culling off, every visible material's pipelines compile now instead of stalling the
      // first time the camera turns towards it (one chunk / shadow stand-in per shared pipeline is enough)
      const culled = [];
      const pipelines = new Set();
      scene.traverseVisible((o) => {
        const pipeline = o.userData.sharesPipelineWith || o;
        if (pipelines.has(pipeline)) return;
        pipelines.add(pipeline);
        if (o.frustumCulled) {
          culled.push(o);
          o.frustumCulled = false;
        }
      });
      renderPath.render();
      for (const o of culled) o.frustumCulled = true;
      markInit('warmup');
    }
    timeLaps(dt);
    renderPath.render(dt);
    lowerView(cameraSystem.camera);
    uploads.flush();
    if (!warmedUp) {
      warmedUp = true;
      markInit('firstFrame');
      // The loading screen stays up until the GPU has got through the first frame (and the pipelines its warm-up
      // compiled), i.e. until the city is actually on screen
      beginLoadingStage('Waiting for graphics to finish the first frame...', 'gpu');
      gpuIdle().then(findResolution).then(() => {
        markInit('gpu');
        console.log(`[init] ${initTimings.join(', ')}`);
        setLoadingProgress(1);
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
        audioSystem.ready = true;
        if (stopped) return;
        phoneUI.start();
        visit.playing();
        quality.start();
        playing = true;
        if (touchDevice && quality.memory.caution) showNote('The last try broke off, so this one runs with simpler graphics.');
      });
    }

    // Telemetry uses wall time, not the clamped simulation step, so slow frames and high-refresh displays report
    // their actual frame rate (updates DOM every 250ms).
    frameCount++;
    fpsTimer += Math.max(0, rawDt);
    if (fpsTimer >= 0.25) {
      const currentFps = Math.round(frameCount / fpsTimer);
      frameCount = 0;
      fpsTimer = 0;

      const activeEnt = controllerManager.getActiveEntity();
      const mode = controllerManager.activeMode;
      const kmh = Math.round(Math.abs(activeEnt.speed) * 3.6);
      const altitude = Math.max(0, Math.round(activeEnt.position.y + terrainHeight(activeEnt.position.x, activeEnt.position.z)));

      if (elFps) {
        elFps.textContent = String(currentFps);
        elFps.className = currentFps >= 50 ? 'fps-ok' : currentFps >= 30 ? 'fps-warn' : 'fps-bad';
      }
      if (elMenuFps?.offsetParent) elMenuFps.textContent = `· ${currentFps} fps`;
      if (elSpeed) elSpeed.textContent = String(kmh);
      if (elSpeedMeter) elSpeedMeter.style.transform = `scaleX(${Math.min(1, kmh / topSpeedKmh[mode])})`;
      if (elAltitude) elAltitude.textContent = altitude.toLocaleString('en-US');
      // The street corner of the player on the follow cameras, of the camera itself on the scenic ones
      const where = cameraSystem.getActivePreset().category === 'follow' ? activeEnt.position : cameraSystem.currentPos;
      renderLocation(getLocationLabel(where.x, where.z));
    }
  }

  // 7. Frame pacing. What a frame takes is measured by the GPU's own clock where the browser lets it be read, else by how
  //    long after the last command the GPU is done
  const gpuTimer = renderer.backend.hasTimestamp ? new THREE.GPUTimer(renderer) : null;
  let timing = false; // one frame at a time
  function timedFrame(now) {
    const timed = !timing && warmedUp, start = performance.now();
    if (timed) gpuTimer?.begin();
    try {
      frame(now);
    } finally {
      if (timed) timing = gpuTimer ? gpuTimer.end().then((time) => time?.delta) : null;
    }
    const cpu = performance.now() - start;
    if (!timed) return { cpu, gpu: null };
    const submitted = performance.now();
    const gpu = (timing || gpuIdle().then(() => performance.now() - submitted)).catch(() => undefined);
    timing = true;
    gpu.finally(() => { timing = false; });
    return { cpu, gpu };
  }

  let turn = null; // what findResolution() waits for
  // Behind the loading screen a phone draws a few frames at the least and at a good resolution, one after the other:
  // from what they take follows the resolution to start with
  async function findResolution() {
    if (!touchDevice || stopped || quality.known) return;
    const samples = [], until = performance.now() + 1500;
    for (const resolution of new Set([quality.range.min, quality.range.good])) {
      quality.governor.state.resolution = resolution;
      pending.size = true;
      for (let i = 0; i < 5 && !stopped && !document.hidden && performance.now() < until; i++) {
        const now = await new Promise((resolve) => {
          turn = resolve;
          setTimeout(() => resolve(null), 500); // (a page just hidden gets no more turns)
        });
        if (now === null || stopped) break;
        const { cpu, gpu } = timedFrame(now), ms = await gpu;
        if (i && ms > 0) samples.push({ resolution, cpu, gpu: ms }); // (the first one makes new textures)
      }
    }
    quality.measured(samples);
    pending.size = pending.level = true;
  }

  // ?debug: what the frames take, to read out or to copy
  const readout = new URLSearchParams(location.search).has('debug')
    ? (await import('./readout.js')).createReadout({ quality, renderer, renderPath, brokeDown, adapter, scene, thrift, initTimings }) : null;

  let failures = 0, lastDrawn = 0, lastRemembered = 0;
  renderer.setAnimationLoop((now) => {
    if (stopped || document.hidden || travel.frozen) return;
    try {
      if (!warmedUp) frame(now);
      else if (!playing) {
        turn?.(now);
        turn = null;
      } else if (readout?.tick(now), quality.governor.due(now)) {
        const { governor } = quality, { cpu, gpu } = timedFrame(now);
        governor.drawn({ cpu });
        readout?.drawn(cpu);
        gpu?.then((ms) => {
          governor.gpuTime(ms);
          readout?.gpu(ms);
        });
        if (visit.tick(Math.min(now - lastDrawn, 250))) quality.memory.wentWell();
        if (touchDevice && !visit.phase && now - lastRemembered > 30000) {
          lastRemembered = now;
          quality.remember();
        }
        lastDrawn = now;
        frameDrawn();
        const { position, speed, heading } = controllerManager.getActiveEntity();
        travel.step(position, controllerManager.activeMode === 'helicopter', Math.abs(speed), { x: Math.sin(heading) * speed, z: Math.cos(heading) * speed });
        if (travel.busy) quality.governor.wait();
      }
      failures = 0;
    } catch (error) {
      console.error(error);
      // One frame may fail and the next be right again
      if (++failures > 2 || !warmedUp) stopWith('Something broke', 'The city stopped because of an error in the program. Your place is saved.', { cause: String(error?.message || error), error });
    }
  });
}

initApp().catch((error) => {
  console.error(error);
  const told = sendReport({ kind: 'unloaded', cause: String(error?.message || error), error, stage: document.getElementById('loading-status')?.textContent });
  showStop({
    title: 'The city did not load', lead: 'Something went wrong while it was being built. Check the connection and try again.', lines: told ? [TOLD.replace('details below', 'technical details')] : [],
    actions: [['Try again', () => location.reload()]]
  });
});
