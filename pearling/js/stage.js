import * as THREE from 'three/webgpu';
import { Sky } from './engine/sky.js';
import { createRenderPath } from './engine/picture.js';

// Renderer, camera, sky and picture: what the walk (main.js) and the studio (tests/studio.html) have in common

// Phones and tablets (or ?light in the address): no shadow maps, no occlusion, no smoothed edges. See engine/shade.js
const PHONE = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('light');

const SHARP = [1, 0.86, 0.74, 0.64, 0.55]; // shares of the full number of pixels along a side

/** Keeps the picture moving: makes it less sharp where the device cannot keep up, and sharper again where it can */
class Pace {
  constructor(apply) {
    this.apply = apply;
    this.level = 0;
    this.tried = SHARP.map(() => 0);
    this.times = [];
    this.ms = 0;
    this.reset();
  }

  /** A new place: what was slow before may be fast now. The first pictures of it do not count */
  reset() {
    this.times.length = 0;
    this.skip = 40;
    this.before = 0; // ms a picture took before the last step down, while that step is on trial
    this.stuck = false; // fewer pixels did not help: it is not they that take the time
    this.good = 0;
  }

  set(level) {
    this.level = level;
    this.apply(SHARP[level]);
    this.skip = 12;
    this.times.length = 0;
    this.good = 0;
  }

  note(ms) {
    if (ms > 400) return; // (the page was away)
    if (this.skip > 0) { this.skip--; return; }
    this.times.push(ms);
    if (this.times.length < 40) return;
    const middle = this.times.sort((a, b) => a - b)[20];
    this.times.length = 0;
    this.ms = middle;
    if (this.before) {
      const helped = middle < this.before * 0.93;
      this.before = 0;
      if (!helped) { this.stuck = true; this.set(this.level - 1); return; }
    }
    if (middle > 24 && !this.stuck && this.level < SHARP.length - 1) {
      this.before = middle;
      this.set(this.level + 1);
    } else if (middle < 17.6 && this.level > 0 && this.tried[this.level - 1] < 2 && ++this.good > 12) {
      this.tried[this.level - 1]++;
      this.set(this.level - 1);
    }
  }

  /** For the menu, so that whoever tries it can tell how it runs */
  says() {
    return this.ms ? `On this device: ${Math.round(1000 / this.ms)} pictures a second, sharpness ${Math.round(SHARP[this.level] * 100)} %` : '';
  }
}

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
  /** The light between two times of day, t of the way from a to b (0 .. 1) */
  const mixHours = (a, b, t) => { sky.between(a, b, t); path.colorGrade.between(a, b, t); };
  setHour(hour);
  let share = 1;
  const size = () => {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    path.setSize(innerWidth, innerHeight, ratio, (PHONE ? Math.min(ratio, 1.25) : ratio * 0.85) * share);
  };
  const pace = new Pace((s) => { share = s; size(); });
  const fit = () => {
    const width = innerWidth, height = innerHeight;
    size();
    camera.aspect = width / height;
    camera.fov = width < height ? 74 : 62;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', fit);
  fit();
  return {
    renderer, scene, camera, sky, path, setHour, mixHours, pace,
    /** Calls step(dt, elapsed) before every picture */
    run(step) {
      let last = performance.now(), elapsed = 0;
      renderer.setAnimationLoop((now) => {
        const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
        pace.note(now - last);
        last = now;
        elapsed += dt;
        step(dt, elapsed);
        sky.update();
        path.render(dt);
      });
    }
  };
}

export { createStage, Pace, PHONE };
