import * as THREE from 'three/webgpu';
import { Sky } from './engine/sky.js';
import { createRenderPath } from './engine/picture.js';

// Renderer, camera, sky and picture: what the walk (main.js) and the studio (tests/studio.html) have in common

// Phones and tablets (or ?light in the address): no shadow maps, no occlusion, no smoothed edges. See engine/shade.js
const PHONE = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('light');

async function createStage(container, { hour = 'dawn' } = {}) {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter().catch(() => null))) throw new Error('no-webgpu');
  const renderer = new THREE.WebGPURenderer({ antialias: !PHONE, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = !PHONE;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(62, 1, 0.08, 9000);
  const sky = new Sky(scene, renderer, { shadows: !PHONE });
  const path = createRenderPath(renderer, scene, camera, { occlusion: !PHONE });
  const setHour = (id, seconds = 0) => {
    if (seconds) { sky.transitionTo(id, seconds); path.colorGrade.transitionTo(id, seconds); } else { sky.applyPreset(id); path.colorGrade.applyPreset(id); }
  };
  setHour(hour);
  const fit = () => {
    const width = innerWidth, height = innerHeight, ratio = Math.min(devicePixelRatio || 1, 2);
    path.setSize(width, height, ratio, PHONE ? Math.min(ratio, 1.25) : ratio * 0.85);
    camera.aspect = width / height;
    camera.fov = width < height ? 74 : 62;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', fit);
  fit();
  return {
    renderer, scene, camera, sky, path, setHour,
    /** Calls step(dt, elapsed) before every picture */
    run(step) {
      let last = performance.now(), elapsed = 0;
      renderer.setAnimationLoop((now) => {
        const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
        last = now;
        elapsed += dt;
        step(dt, elapsed);
        sky.update();
        path.render(dt);
      });
    }
  };
}

export { createStage, PHONE };
