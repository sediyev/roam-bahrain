// Plays the season by itself, without drawing. Fails if a chapter does not come to its end, throws, or leaves somebody in deep water.
//
//     node pearling/tests/season.cjs [first chapter] [last chapter] [thumbs: only with the buttons one sees]
const { open } = require('./browser.cjs');
const { play } = require('./player.cjs');

async function main() {
  const [first = 'souq', last = 'buyer', how] = process.argv.slice(2);
  const { page, say, fault, close } = await open(`index.html?chapter=${first}&light`, { width: 200, height: 120 });
  page.on('console', (m) => { if (m.type() === 'info') say(m.text()); });
  await page.mouse.click(5, 60); // (from here on there is sound)
  await page.evaluate(async ([play, last, thumbs]) => {
    const { journey } = window.stage, NAMES = {
      set: 'sea water wind sail creak souq gulls song women lullaby fire oars under heart well stream'.split(' '),
      cue: 'step hoof splash dive surface breath bubbles rope anchor knife open shell pearl cloth coin page thumb call bray snort drum thud hiss catch shout grain pour grains ting horn blow jar'.split(' ')
    };
    // What a chapter wants to have heard is written down on its way to the loudspeaker
    const { sound } = journey.tale, heardOf = {}, busy = { nodes: 0, memory: 0 };
    const note = (kind, name, level, at) => {
      if (!NAMES[kind].includes(name)) console.error(`no such sound: ${kind} ${name}`);
      if (!Number.isFinite(level) || level < 0 || level > 1.001) console.error(`${name}: loudness ${level}`);
      if (at && !Number.isFinite(at.x + at.y + at.z)) console.error(`${name}: comes from nowhere`);
      heardOf[name] = kind === 'set' ? Math.max(heardOf[name] || 0, level) : (heardOf[name] || 0) + 1;
    };
    journey.tale.sound = new Proxy(sound || {}, {
      get: (o, key) => (key === 'set' ? (name, level, { at } = {}) => { note('set', name, level, at); o.set?.(name, level, { at }); }
        : key === 'cue' ? (name, { at, strength = 1 } = {}) => { note('cue', name, strength, at); o.cue?.(name, { at, strength }); }
          : typeof o[key] === 'function' ? o[key].bind(o) : sound ? o[key] : () => {})
    });
    await new Function(`return ${play}`)()(window.stage, {
      last, thumbs,
      leave: (id, { time, asked, pages, heard }) => {
        console.info(`${id}: ${time.toFixed(0)} s of story, ${asked} things done, ${pages} pages, ${heard.length} lines said`);
        const sounds = Object.entries(heardOf).filter(([, v]) => v > 0);
        console.info(`   sounds: ${sounds.map(([name, v]) => `${name} ${+v.toFixed(2)}`).join(', ')}`);
        if (sounds.length < 4) console.error(`${id} is silent`);
        for (const name in heardOf) delete heardOf[name];
        busy.nodes = Math.max(busy.nodes, sound.nodes);
        busy.memory = Math.max(busy.memory, sound.memory);
      },
      wrong: (text) => console.error(text)
    });
    if (sound.context?.state !== 'running') console.error(`the sound is ${sound.context?.state}`);
    if (sound.nodes > 80) console.error(`${sound.nodes} sounding nodes`);
    console.info(`sound: ${sound.context?.state}, up to ${busy.nodes} nodes at the end of a chapter, ${(busy.memory / 1e6).toFixed(0)} MB`);
    console.info(`the book: ${JSON.stringify(journey.tale.record).slice(0, 700)}`);
  }, [play, last, how === 'thumbs']).catch((error) => fault(error.message));
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
