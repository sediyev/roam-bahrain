import * as THREE from 'three/webgpu';
import { Sky } from './engine/sky.js';
import { createRenderPath } from './engine/picture.js';
import { poor, spared } from './revive.js';
import { Pulse, listen, readScreen } from './check.js';

// Renderer, camera, sky and picture: what the walk (main.js) and the studio (tests/studio.html) have in common

// Phones and tablets (or ?light in the address): the houses' shade is worked out once (engine/shade.js), one small shadow map for who is near
// (engine/near-shadow.js; ?flat leaves it out), nothing of engine/fine.js
const PHONE = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('light');

const SHARP = [0.86, 0.74, 0.64, 0.55]; // shares of the full number of pixels along a side
const FEWER = 2; // phones: first the shadow map is filled for every second picture only, then not at all, before the picture gets less sharp
const LESS = 3; // computers: steps on which one after the other of what engine/fine.js adds is left out, before the picture gets less sharp
// Phones: more pixels than one needs, for those that have time to spare (1.25 to a point of the screen, then 1.5, then 1.75). On a phone of
// 393 x 852 points the scene's smoothed edges take 25, 36 and 49 MB where the browser must keep room for them in memory, so the last one
// is only for browsers that need not (GPUTextureUsage.TRANSIENT_ATTACHMENT)
const MORE = [1.4, 1.2];

/**
 * Keeps the picture moving: leaves something out where the device cannot keep up, and takes it back where it can. It is a ladder; rung
 * `base` is where everybody begins. Above it are pictures sharper than need be. Nobody can tell from the pictures' rhythm how much time
 * is left over, as a screen shows no more than 60: so the graphics chip is asked how long it works on one (busy()), and a step up is
 * taken only if that leaves room for it, one at a time and long after the chapter's beginning. A step up that costs pictures is taken
 * back at once and not tried again.
 */
class Pace {
  constructor(apply, { more = [], less = 0 } = {}) {
    this.apply = apply;
    this.rungs = [...more.map((share) => ({ share, less: 0 })), { share: 1, less: 0 }, ...Array.from({ length: less }, (_, i) => ({ share: 1, less: i + 1 })), ...SHARP.map((share) => ({ share, less }))];
    this.base = this.at = more.length;
    this.few = this.base + less; // the last rung before the picture gets less sharp
    this.tried = this.rungs.map(() => 0);
    this.times = [];
    this.work = [];
    this.ms = 0;
    this.reset();
  }

  /** 0: everything there is, or -1, -2 above it; more, the more is left out */
  get level() { return this.at - this.base; }

  /** A new place: what was slow before may be fast now. The first pictures of it do not count */
  reset() {
    this.times.length = this.work.length = 0;
    this.skip = 40;
    this.before = 0; // ms a picture took before the last step down, while that step is on trial
    this.began = 0; // ms a picture took before the first of several steps down
    this.stuck = false; // fewer pixels did not help: it is not they that take the time
    this.good = 0;
    this.trial = 0; // pictures that came late since a step up
  }

  set(at) {
    this.at = at;
    this.apply(this.rungs[at].share, this.rungs[at].less);
    this.skip = 12;
    this.times.length = this.work.length = 0;
    this.good = this.trial = 0;
  }

  /** ms the graphics chip took for a picture */
  busy(ms) {
    this.work.push(ms);
    if (this.work.length > 15) this.work.shift();
  }

  /** Is there room for the next rung? What it takes grows with the pixels; a third of the time is to stay free */
  room() {
    const { work, rungs, at } = this;
    if (at > this.base) return true;
    return work.length > 8 && [...work].sort((a, b) => a - b)[work.length * 3 >> 2] * (rungs[at - 1].share / rungs[at].share) ** 2 < 11;
  }

  note(ms) {
    if (ms > 400) return; // (the page was away)
    if (this.skip > 0) { this.skip--; return; }
    // More pixels than need be and pictures come late: back, and no second try
    if (this.at < this.base && ms > 22 && ++this.trial > 4) { this.tried[this.at] = 9; this.set(this.at + 1); return; }
    this.times.push(ms);
    if (this.times.length < 40) return;
    const middle = this.times.sort((a, b) => a - b)[20];
    this.times.length = this.trial = 0;
    this.ms = middle;
    if (this.at < this.base && middle > 18.5) { this.tried[this.at] = 9; this.set(this.at + 1); return; }
    if (this.before) {
      const helped = middle < (this.at > this.few ? this.before : this.began) * 0.93;
      this.before = 0;
      if (!helped && this.at >= this.few) { this.stuck = true; this.set(this.at === this.few || middle > this.began * 0.93 ? this.base : this.at - 1); return; }
    }
    if (middle > 24 && !this.stuck && this.at < this.rungs.length - 1) {
      this.before = middle;
      if (this.at <= this.base) this.began = middle;
      // (far too slow: all that can be left out at once)
      this.set(middle > 40 && this.at < this.few ? this.few : this.at + 1);
    } else if (middle < 17.6 && this.at > 0 && this.tried[this.at - 1] < 2) {
      if (++this.good > 12 && this.room()) {
        this.tried[this.at - 1]++;
        this.set(this.at - 1);
      }
    } else this.good = 0;
  }

  /** For the menu, so that whoever tries it can tell how it runs */
  says() {
    return this.ms ? `On this device: ${Math.round(1000 / this.ms)} pictures a second, sharpness ${Math.round(this.rungs[this.at].share * 100)} %${this.thrift ? `, lighter graphics, step ${this.thrift}` : ''}` : '';
  }
}

async function createStage(container, { hour = 'dawn' } = {}) {
  const query = new URLSearchParams(location.search);
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter().catch(() => null))) throw new Error('no-webgpu');
  const renderer = new THREE.WebGPURenderer({ antialias: !PHONE, powerPreference: 'high-performance' });
  const thrift = PHONE ? spared() : 0, few = PHONE && poor(), mapped = !PHONE || !(query.has('flat') || thrift); // (thrift: this phone gave up before, revive.js)
  renderer.shadowMap.enabled = mapped;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();
  listen(renderer.backend.device);
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(62, 1, 0.08, 9000);
  const fine = PHONE || query.has('plain') ? null : (await import('./engine/fine.js')).createFine;
  const sky = new Sky(scene, renderer, { shadows: PHONE ? mapped && 'near' : 'all', fine: Boolean(fine) });
  const path = createRenderPath(renderer, scene, camera, { sky, fine, samples: thrift > 1 ? 0 : 4 });
  const setHour = (id, seconds = 0) => {
    if (seconds) { sky.transitionTo(id, seconds); path.colorGrade.transitionTo(id, seconds); } else { sky.applyPreset(id); path.colorGrade.applyPreset(id); }
  };
  /** The light between two times of day, t of the way from a to b (0 .. 1) */
  const mixHours = (a, b, t) => { sky.between(a, b, t); path.colorGrade.between(a, b, t); };
  setHour(hour);
  let share = 1, less = 0, draft = 1;
  const size = () => {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    path.setSize(innerWidth, innerHeight, ratio, Math.min(ratio, (PHONE ? Math.min(ratio, few ? 1 : 1.25) : ratio * 0.85) * share * draft));
  };
  const pace = new Pace((s, l) => {
    if (s !== share) { share = s; size(); }
    if (l === less) return;
    less = l;
    if (sky.near) sky.near.every = [1, 2, 0][l];
    if (!path.fine) return;
    // First the soft edges of the shadows, then the dust in the sun, then the light thrown back and what else there is
    sky.sunLight.shadow.soft.value = l > 0 ? 0 : 1;
    path.fine.set('air', l < 2);
    path.fine.set('bounce', l < 3);
    path.fine.set('contact', l < 3);
  }, PHONE ? { more: few ? [] : thrift > 1 || globalThis.GPUTextureUsage?.TRANSIENT_ATTACHMENT ? MORE : MORE.slice(1), less: sky.near ? FEWER : 0 } : { less: path.fine && !query.has('fine') ? LESS : 0 });
  pace.thrift = thrift;
  const fit = () => {
    const width = innerWidth, height = innerHeight;
    size();
    camera.aspect = width / height;
    camera.fov = width < height ? 74 : 62;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', fit);
  fit();
  const { queue } = renderer.backend.device ?? {};
  let asked = null, ration = null;
  const pulse = new Pulse(renderer, (why) => stage.ended?.(why));
  pulse.over = !PHONE;
  // Phones, behind the cover: only so many things to a picture that need a program the graphics chip does not know yet
  const met = new Set(), waiting = new Set();
  const wary = (object, from, eye, geometry, material, ...rest) => {
    if (from === scene) {
      const key = `${material.uuid} ${object.isInstancedMesh ? 'i' : ''}${object.isSkinnedMesh ? 's' : ''} ${Object.keys(geometry.attributes)} ${rest[3]}`;
      if (!met.has(key)) {
        if (ration < 1) { waiting.add(key); return; }
        ration--;
        met.add(key);
        waiting.delete(key);
      }
    }
    renderer.renderObject(object, from, eye, geometry, material, ...rest);
  };
  const stage = {
    renderer, scene, camera, sky, path, setHour, mixHours, pace, pulse,
    /** Called once with a reason when no picture reaches the screen any more */
    ended: null,
    /** The next picture shows no more than `share` of the things that wait for their first picture (0: none of them, and they are counted), null: everything */
    portion(share) {
      ration = share === null ? null : Math.ceil(waiting.size * share);
      renderer.setRenderObjectFunction(share === null ? null : wary);
      if (share === null) { met.clear(); waiting.clear(); }
    },
    /** The graphics chip has done what it was asked for */
    async rest() { let late; await Promise.race([queue?.onSubmittedWorkDone().catch(() => {}), new Promise((done) => { late = setTimeout(done, 5000); })]); clearTimeout(late); },
    /** Behind the cover the first pictures are drawn small: the graphics card gets to know every material all the same, and has far fewer points to fill */
    sketch(on) { const to = on ? 0.3 : 1; if (to !== draft) { draft = to; size(); } },
    /** How bright the next picture is as it stands on the screen, 0 .. 1 */
    measure() { return new Promise((resolve, reject) => { asked = { resolve, reject }; }); },
    /** Calls step(dt, elapsed) before every picture */
    run(step) {
      let last = performance.now(), elapsed = 0, count = 0;
      renderer.setAnimationLoop((now) => {
        const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
        pace.note(now - last);
        last = now;
        elapsed += dt;
        step(dt, elapsed);
        try {
          sky.update();
          path.render(dt);
        } catch (error) {
          if (!PHONE) throw error;
          if (!pulse.over) console.error(error);
          pulse.fault(error);
          return;
        }
        pulse.beat();
        if (asked) { const { resolve, reject } = asked; asked = null; readScreen(renderer).then(resolve, reject); }
        if (PHONE && queue && ++count % 10 === 0) { const sent = performance.now(); queue.onSubmittedWorkDone().then(() => pace.busy(performance.now() - sent), () => {}); }
      });
    }
  };
  return stage;
}

export { createStage, Pace, PHONE };
