import * as THREE from 'three/webgpu';
import { createGround } from './ground.js';
import { createStrand } from './strand.js';
import { createSea } from './sea.js';
import { heightAt } from './land.js';
import { createLane, createTown } from './lane.js';
import { createSouq } from './souq.js';
import { Walker } from './walk.js';
import { Input, pressed } from './input.js';
import { Hud } from './hud.js';
import { NOTES, Notes } from './notes.js';
import { Bar, FETCHED, Steps, breathe, cover } from './loading.js';
import { Pad } from './pad.js';
import { Sound } from './sound.js';
import { check, report } from './check.js';
import { PHONE } from './stage.js';
import { finer } from './revive.js';

// One pearling season in ten chapters. This file leads from one to the next; what happens in them is in js/chapters/.
//
// A chapter is a module with `create(tale)`, which builds its place and returns
//
//   { group, enter(), begin(), update(dt, elapsed), leave() }     (all but group and update are optional)
//
// `group` is put into the scene while the chapter runs and thrown away after it. enter() comes before the first picture of it, begin()
// when the page before the chapter has been read. update() moves everything and places the camera
// (tale.walker does both for whoever walks or rides). When the chapter is over it calls tale.next(). What it finds in `tale`:
//
//   scene, camera, renderer, sky, sea, walker, input, hud     (see their files)
//   town(), souq(), ground()     promises of the parts of Muharraq that several chapters show; the journey keeps them
//   record                       what the season has brought so far, for the reckoning at the end
//   shade(colliders, centre)     phones: the shade of what stands still (engine/shade.js), after building and with the sun in place
//   next()                       on to the next chapter
//   step(words)                  while building: await it before every longer piece, for the bar (as many times as `make` has numbers)

const CHAPTERS = [
  {
    id: 'souq', hour: 'dawn', parts: ['ground', 'town', 'souq'], words: 'Saddling the donkey', make: [2100, 3000, 450], draw: 6000, load: () => import('./chapters/souq.js'), over: 'The middle of May 1912', title: 'The day the fleet sails',
    text: ['Muharraq lives by what lies on the sea bed. In the hot months its boats stay out over the pearl banks, and today they go.',
      'You are a diver, a ghais. You have a donkey for the morning, a bundle with a change of clothes, and a debt in your captain’s book.']
  },
  {
    id: 'crossing', hour: 'dawn', parts: ['town'], words: 'Letting the water run out', make: [3500, 1000, 5000, 350, 300, 3900], draw: 12000, load: () => import('./chapters/crossing.js'), over: 'The same morning', title: 'Low water',
    text: ['At low tide the sea draws back from the south of the town, and one can ride over its bed to the spit of Bu Mahir, where the water is deep enough for the big boats.',
      'The tide has turned already. Your captain waits on the far side.']
  },
  {
    id: 'sail', hour: 'morning', parts: ['town'], words: 'Rigging the boat', make: [1300, 1800, 1400, 1900], draw: 5500, load: () => import('./chapters/sail.js'), over: 'Two hours later', title: 'Under sail',
    text: ['The boats leave together. One captain is the admiral of the fleet, and nobody may turn for home before he does.',
      'The helmsman gives you the wheel until the open sea.']
  },
  {
    id: 'bank', hour: 'noon', parts: [], hands: 'diver', words: 'Dropping the anchor', make: [1300, 1400, 300, 1000], draw: 6000, load: () => import('./chapters/bank.js'), over: 'July, on the pearl bank', title: 'Eight fathoms',
    text: ['The boat has lain at anchor for weeks, out of sight of land. You dive from an hour after sunrise to an hour before sunset, on a few dates and coffee.',
      'A stone takes you down. Your partner, the saib, holds the other rope and never takes his eyes off it.'],
    small: 'Eight fathoms, about 15 metres, was an ordinary depth. Most dives lasted 40 to 75 seconds, up to fifty of them a day.'
  },
  {
    id: 'shells', hour: 'dawn', parts: [], hands: 'diver', words: 'Spreading the mat', make: [250, 450, 200], draw: 4500, load: () => import('./chapters/shells.js'), over: 'The next morning', title: 'Opening the shells',
    text: ['The shells have lain on deck overnight. Before the diving starts everybody opens a share of them, in two rows, with a crooked knife.',
      'The captain sits high at the stern and watches every hand.'],
    small: 'The pearls belong to the whole boat. Who finds a good one gets a small reward.'
  },
  {
    id: 'spring', hour: 'noon', parts: [], hands: 'diver', words: 'Looking for the marks', make: [300, 450, 2500, 2100], draw: 28000, load: () => import('./chapters/spring.js'), over: 'Late July 1912', title: 'Sweet water under the sea',
    text: ['It has not rained since spring, and the water jars on board are empty. The captain has left the bank for a day.',
      'He knows a place where the sea bed gives sweet water. Two men go down for it with skins, and you are one of them.'],
    small: 'Three fathoms, about five and a half metres. Nobody needs a stone to go down here.'
  },
  {
    id: 'women', hour: 'dawn', parts: ['town'], hands: 'woman', words: 'Spreading the mats', make: [1000, 850, 1700, 1400], draw: 11000, load: () => import('./chapters/women.js'), over: 'July, in Muharraq', title: 'The town of the women',
    text: ['Nearly every man who can work is out on the pearl banks. In the lanes there are women, children and the old.',
      'You are now the diver’s wife. You have a daughter, a son who cannot walk yet, and a sack of rice.']
  },
  {
    id: 'home', hour: 'evening', parts: ['ground', 'town'], words: 'Calling the women', make: [100, 300, 600, 1500], draw: 8000, load: () => import('./chapters/home.js'), over: 'August 1912', title: 'The day the fleet comes home',
    text: ['Ramadan is near, and nobody dives in the fast. The admiral has hoisted his signal, and every boat has turned for home.',
      'You are still the diver’s wife. You have not seen him since May, and nobody could send word.'],
    small: 'In 1912 the fast began in the middle of August. In other years the great dive went on until the middle of September.'
  },
  {
    id: 'sale', hour: 'dusk', parts: ['ground', 'town', 'souq'], words: 'Calling the merchants', make: [300, 120, 900, 1700], draw: 9000, load: () => import('./chapters/sale.js'), over: 'A few days later', title: 'What the sea was worth',
    text: ['You are the diver again. The boats lie empty off the beach, and the merchants of the souq have cleaned their scales.',
      'In the souq your captain is about to sell what the boat has found.']
  },
  {
    id: 'buyer', hour: 'morning', parts: ['ground'], hands: 'woman', words: 'Hanging the scales', make: [330, 550, 100, 500, 2000, 430, 150, 210, 220, 1200], draw: 9500, load: () => import('./chapters/buyer.js'), over: 'October 1912', title: 'The buyer from Paris',
    text: ['The divers have been paid. Their pearls lie in the upper room of a merchant, in a red cloth.',
      'You are his clerk now, a young man with good eyes. Today somebody is coming who has travelled three weeks to see them.']
  }
];

// How long the steps take, one tale.step() after the other, in ms on a slow phone (measured by tests/loading.cjs --measure). They only
// have to be right against each other: the bar goes by them
const PARTS = { folk: [600, 400, 30, 300, 270, 30], diver: [370, 330, 310, 260, 410, 120], woman: [260, 390, 230, 290, 340, 100], ground: [900], town: [900, 2100], souq: [4000] };
// The first pictures, of `draw`; none of them is short: the graphics card gets to know every material, and the second brings the most. On phones there
// are more of them, with a few new materials each, and each waits until the one before is done: Safari ends all graphics where one piece of work takes 3 s
const PORTIONS = 6, PICTURES = PHONE ? [0.3, ...Array(PORTIONS).fill(0.2), 0.3, 0.2, 0.2] : [0.6, 0.55, 0.45, 0.45];

class Journey {
  constructor(stage) {
    const { scene, camera, renderer, sky } = stage;
    const input = new Input(renderer.domElement), hud = new Hud(input), sea = createSea(sky.envRenderTarget.texture), walker = new Walker(camera);
    walker.input = input;
    scene.add(sea.mesh);
    this.stage = stage;
    this.built = {};
    this.at = null; // the chapter that runs: { ...CHAPTERS[i], group, update ... }
    this.free = { on: false }; // (the pictures of tests/look.cjs place the camera themselves)
    this.tale = {
      stage, scene, camera, renderer, sky, sea, walker, input, hud, record: null,
      folk: () => this.part('folk', async () => { await (await import('./people.js')).preparePeople(() => this.step('Dressing the people')); return { group: new THREE.Group() }; }),
      diver: () => this.part('diver', async () => { await (await import('./hands.js')).prepareHand('diver', () => this.step('Rubbing the hands warm')); return { group: new THREE.Group() }; }),
      woman: () => this.part('woman', async () => { await (await import('./hands.js')).prepareHand('woman', () => this.step('Rubbing the hands warm')); return { group: new THREE.Group() }; }),
      ground: () => this.part('ground', async () => { const group = createGround(); group.add(createStrand()); return { group }; }),
      town: () => this.part('town', async () => {
        const lane = createLane();
        await this.step('Building the houses');
        const town = createTown(lane.outlines), group = new THREE.Group();
        group.add(lane.group, town.group);
        return { group, shops: lane.shops, colliders: [...lane.colliders, ...town.colliders] };
      }),
      souq: () => this.part('souq', async () => createSouq((await this.tale.town()).shops)),
      shade: (colliders, centre) => sky.shade(colliders, centre),
      next: () => this.next(),
      step: (words) => this.step(words),
      light: (a, b, t) => { if (!this.hour) stage.mixHours(a, b, t); }, // (between two times of day, t of the way)
      lens: (what) => stage.path.fine?.lens(what) // computers: { focus: m to what is sharp, blur: 0 .. 1 }; without anything all is sharp again
    };
    this.start();
    this.notes = new Notes(hud);
    this.pad = new Pad(input);
    this.tale.pad = (mode) => this.pad.show(mode);
    this.tale.lead = () => this.lead();
    const sound = this.sound = this.tale.sound = new Sound({ camera });
    // A browser lets nothing be heard before the first click, tap or key
    const FIRST = ['click', 'pointerup', 'touchend', 'keydown'], first = () => {
      sound.start();
      if (sound.context) for (const type of FIRST) removeEventListener(type, first, true);
    };
    for (const type of FIRST) addEventListener(type, first, true);
    input.onKey = (code) => { if (code === 'KeyV') walker.first = !walker.first; if (code === 'KeyH') this.tellMore(); if (code === 'KeyM') sound.mute(!sound.muted); };
    pressed(document.getElementById('menu'), () => this.choose());
    pressed(document.getElementById('note'), () => this.tellMore());
  }

  /** A season from its beginning; the diver has owed since long before it. owed: what the last season left in the book */
  start(owed = 264) {
    this.tale.record = { owed, luck: 0.75 + Math.random() * 0.45, advance: 0, dives: [], shells: 0, pearls: [] };
  }

  part(name, make) {
    return (this.built[name] ||= new Promise((resolve) => setTimeout(resolve)).then(make).then((part) => {
      part.group.visible = false;
      this.tale.scene.add(part.group);
      return part;
    }));
  }

  /** The next step of what is being built begins: shown on the bar before the work goes on */
  async step(words) {
    this.steps?.next(words);
    await breathe();
  }

  /** Builds a chapter and goes there. quiet: without the page before it (for the first one behind the cover, and for tests) */
  async go(id, { quiet = false } = {}) {
    if (this.going) return;
    this.going = true;
    const { tale, stage } = this, { hud, scene } = tale, chapter = CHAPTERS.find((c) => c.id === id) || CHAPTERS[0], bar = quiet ? cover : new Bar(), needs = ['folk', ...(chapter.hands ? [chapter.hands] : []), ...chapter.parts]; // (hands: whose hands one sees as one's own)
    this.wanted = chapter.id;
    try {
      await hud.dim(1, this.at ? 0.8 : 0);
      this.leave();
      let ready;
      const wait = new Promise((resolve, reject) => { ready = resolve; this.failed = reject; });
      const read = quiet ? null : hud.page({ ...chapter, choices: [['Go on', true]], wait, bar, solid: true });
      this.steps = new Steps(bar, [...needs.flatMap((name) => (this.built[name] ? [] : PARTS[name])), ...chapter.make, ...PICTURES.map((k) => k * chapter.draw), PHONE ? 0.5 * chapter.draw : 0], quiet && !this.begun ? FETCHED + 0.04 : 0);
      this.begun = true;
      const parts = {};
      for (const name of needs) {
        if (!this.built[name]) await this.step({ folk: 'Dressing the people', diver: 'Rubbing the hands warm', woman: 'Rubbing the hands warm', ground: 'Laying out the shore', town: 'Drawing the lanes', souq: 'Filling the shops' }[name]);
        parts[name] = await tale[name]();
      }
      await this.step(chapter.words);
      for (const [name, part] of Object.entries(this.built)) (await part).group.visible = name in parts;
      stage.setHour(this.hour || chapter.hour);
      tale.sea.setBed();
      tale.sea.setTide(0);
      tale.sea.setSwell(0);
      tale.sea.setHull(null);
      tale.sea.setBreeze(0);
      tale.sea.wakes.clear();
      Object.assign(tale.walker, { mount: null, own: null, auto: null });
      tale.shade([]);
      tale.lens();
      const made = await (await chapter.load()).create(tale);
      if (made.group) scene.add(made.group);
      this.at = { ...chapter, ...made };
      this.pad.show(made.pad ?? null);
      made.enter?.();
      this.sound.scene({ id: chapter.id, hour: this.hour || chapter.hour });
      this.held = !quiet; // (it stands still behind its page)
      for (let i = 0; i < PICTURES.length; i++) {
        stage.sketch?.(i < PICTURES.length - 1);
        if (PHONE) stage.portion?.(i > PORTIONS ? null : i && 1 / (PORTIONS + 1 - i));
        const drawn = PHONE && new Promise((resolve) => { this.drawn = resolve; });
        await this.step('Drawing the first picture');
        await (drawn || new Promise((resolve) => { this.drawn = resolve; }));
        if (PHONE) await stage.rest?.();
      }
      if (PHONE) await this.step('Getting used to the light');
      const bright = !PHONE || await check(stage, chapter.id);
      await bar?.done();
      ready();
      await read;
      this.held = false;
      tale.input.settle();
      if (!quiet || !this.behindCover) made.begin?.();
      document.body.toggleAttribute('data-foot', ['souq', 'crossing', 'home', 'sale'].includes(chapter.id)); // (the line of help is about walking)
      this.notes.enter(chapter.id);
      stage.pace?.reset();
      // What comes next is fetched while there is time
      setTimeout(() => CHAPTERS[CHAPTERS.indexOf(chapter) + 1]?.load().catch(() => {}), 4000);
      if (quiet && this.behindCover) this.dark = !bright; else if (!bright || (this.report && quiet)) this.tell(!bright);
      await hud.dim(0, 1);
    } finally { this.going = false; this.steps = null; stage.sketch?.(false); stage.portion?.(null); }
  }

  /** What was found out about the graphics of this device (js/check.js) */
  async tell(dark) {
    this.still = true;
    await this.tale.hud.page({
      over: 'About this device', title: dark ? 'The picture is too dark here' : 'Report',
      text: [dark ? 'Something in the graphics does not work on this device. A screenshot of this page shows what it is.' : 'What the graphics of this device do.'], small: report(this.stage).join('\n')
    });
    this.still = false;
  }

  /** The first chapter's page, once the visitor begins */
  async open() {
    const { hud, input } = this.tale;
    if (this.dark) await this.tell(true);
    await hud.page(this.at);
    this.held = false;
    input.settle();
    this.at.begin?.();
  }

  leave() {
    const { at, tale } = this;
    if (!at) return;
    this.sound.clear();
    at.leave?.();
    this.at = null;
    tale.hud.clear();
    if (at.group) {
      tale.scene.remove(at.group);
      at.group.traverse((o) => { o.geometry?.dispose(); });
    }
  }

  next() {
    if (this.going) return;
    const i = CHAPTERS.findIndex((c) => c.id === this.at?.id);
    if (i === CHAPTERS.length - 1) this.start(this.tale.record.free ? 0 : this.tale.record.after);
    this.go(CHAPTERS[(i + 1) % CHAPTERS.length].id).catch((error) => this.wrong(error));
  }

  /** The one who walks or rides goes to the mark by himself */
  lead() {
    const { hud, walker } = this.tale, { at } = this, { target } = hud;
    if (!target) return;
    walker.auto = () => {
      if (hud.target !== target || this.at !== at) return null;
      const to = typeof target.at === 'function' ? target.at() : target.at;
      return Math.hypot(to.x - walker.x, to.z - walker.z) < 9 ? to : at.route?.(walker.x, walker.z, to) || to;
    };
  }

  /** On foot or on an animal: getting on and off, and the large button, which goes on as long as there is nothing else to do */
  onFoot(dt) {
    const { hud, walker, input } = this.tale, { own, mount } = walker, offered = Boolean(hud.shown.act);
    const close = own && !mount && Math.hypot(own.x - walker.x, own.z - walker.z) < 3.2;
    if (input.second() && !offered) { if (mount) walker.getDown(); else if (close) walker.getOn(); }
    if (offered) { hud.other(''); walker.auto = null; } else hud.other(walker.mount ? 'Get off' : close ? 'Get on' : '', walker.mount ? 'off' : 'ride');
    this.idle = walker.speed < 0.1 && !offered ? (this.idle || 0) + dt : 0;
    if (offered || !hud.target) return void hud.go('');
    if (input.acted()) { if (walker.auto) walker.auto = null; else this.lead(); }
    if (walker.auto) hud.go('Stop', 'stop'); else hud.go(walker.mount ? 'Ride' : 'Walk', walker.mount ? 'ride' : 'walk', this.idle > 2.5);
  }

  /** Shows the history card that is offered; the story stands still meanwhile */
  async tellMore() {
    const { now } = this.notes;
    if (!now || this.going || this.tale.hud.reading || !this.at) return;
    this.still = true;
    try { await this.notes.page(now); } finally { this.still = false; }
  }

  /** All history cards */
  async library() {
    const { hud } = this.tale, { read } = this.notes;
    for (;;) {
      const id = await hud.page({
        over: 'Muharraq in 1912', title: 'What is known', list: true,
        text: [`${NOTES.length} short pages on the town, the sea and the trade, each with its source. You have read ${read.size}.`],
        choices: [['Back', null], ...NOTES.map((n) => [n.title, n.id])]
      });
      if (!id) return;
      await this.notes.page(NOTES.find((n) => n.id === id), 'Back to the list');
    }
  }

  /** The list of chapters, to go back or skip one, and what else there is to set and read */
  async choose() {
    if (this.going || this.tale.hud.reading || !this.at) return;
    this.still = true;
    try { await this.menu(); } finally { this.still = false; }
  }

  async menu() {
    const { sound } = this, silent = !sound.muted && this.tale.input.touch ? 'If you hear nothing, look at the silent switch of your phone. ' : '', more = PHONE && finer.offered;
    const id = await this.tale.hud.page({
      over: 'One season', title: 'Chapters', list: true, small: silent + (more ? 'The finer picture has shadows of people and smoother edges. Where a phone cannot do it, the page goes back by itself. ' : '') + (this.stage.pace?.says() || ''),
      choices: [['Back', null], ...CHAPTERS.map((c, i) => [`${i + 1}. ${c.title}`, c.id]), [`What is known (${NOTES.length} pages)`, 'library'], [sound.muted ? 'Turn the sound on' : 'Turn the sound off', 'sound'], ...(more ? [[finer.on ? 'Back to the lighter picture' : 'Try the finer picture', 'finer']] : [])]
    });
    if (!id) return;
    if (id === 'library') return this.library();
    if (id === 'sound') return sound.mute(!sound.muted);
    if (id === 'finer') return finer.set(!finer.on, this.at?.id);
    if (id === 'souq') this.start();
    this.go(id).catch((error) => this.wrong(error));
  }

  update(dt, elapsed) {
    const { at, tale, free } = this, { camera, sea, hud, input } = tale;
    this.sound.update(dt, tale);
    if (this.still && hud.reading) { input.held.clear(); input.stick = null; input.settle(); return; } // (behind a card or the menu nothing moves)
    if (at) {
      const eye = free.on && { p: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov };
      // Behind a page one can read through, the world goes on but nobody steers
      if (this.held || hud.reading) { input.held.clear(); input.stick = null; input.settle(); }
      at.update(this.held ? Math.min(dt, 0.02) : dt, elapsed);
      if (this.pad.mode === 'walk' && !this.held && !this.going) this.onFoot(dt);
      if (this.pad.mode === 'steer') this.pad.glow(this.held ? 0 : at.wish?.() || 0);
      this.pad.update(Boolean(tale.walker.auto));
      if (eye) {
        camera.position.copy(eye.p);
        camera.quaternion.copy(eye.q);
        camera.fov = eye.fov;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();
      hud.update(dt, camera);
      if (!this.held && !this.going && !hud.reading) this.notes.update(dt, tale);
    }
    sea.update(dt, camera);
    input.settle();
    this.drawn?.();
  }
}

export { CHAPTERS, Journey };
