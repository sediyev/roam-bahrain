// Plays the season and checks that every history card is offered on the way; then the speed keeper with made up times.
//
//     node pearling/tests/notes.cjs [first chapter] [last chapter]
const { open } = require('./browser.cjs');
const { play } = require('./player.cjs');

async function main() {
  const [first = 'souq', last = 'buyer'] = process.argv.slice(2);
  const { page, say, fault, close } = await open(`index.html?chapter=${first}&light`, { width: 200, height: 120 });
  page.on('console', (m) => { if (m.type() === 'info') say(m.text()); });
  await page.evaluate(async ([play, last]) => {
    const { NOTES } = await import('./js/notes.js'), { Pace } = await import('./js/stage.js'), { journey } = window.stage, { notes } = journey, met = {}, walked = [];
    await new Function(`return ${play}`)()(window.stage, {
      last,
      enter: (id) => walked.push(id),
      step: async (id, time) => {
        if (!notes.now || notes.read.has(notes.now.id)) return;
        if (!met[notes.now.id]) met[notes.now.id] = time;
        if (time - met[notes.now.id] < 3) return;
        // Read it: the story has to stand still meanwhile
        const { x, z } = journey.tale.walker, reading = journey.tellMore();
        for (let i = 0; i < 20; i++) journey.update(0.05, time);
        if (journey.tale.walker.x !== x || journey.tale.walker.z !== z) console.error(`${id}: the walker goes on behind a card`);
        document.querySelector('#page .choices button').click();
        await reading;
      },
      wrong: (text) => console.error(text)
    });
    for (const id of walked) {
      const of = NOTES.filter((n) => n.chapter === id), missed = of.filter((n) => !met[n.id]);
      console.info(`${id}: ${of.length - missed.length} of ${of.length} cards offered (${of.map((n) => `${n.id} ${met[n.id]?.toFixed(0) ?? 'never'}`).join(', ')})`);
      if (missed.length && !missed.every((n) => n.id === 'pearl')) console.error(`${id}: never offered: ${missed.map((n) => n.id).join(', ')}`); // (a pearl is a matter of luck)
    }
    // The speed keeper: a device that needs 34 ms for all pixels, one that is held at 30 pictures a second, a fast one, one that gets hot
    const run = (cost, pictures) => { let share = 1; const p = new Pace((s) => { share = s; }); for (let i = 0; i < pictures; i++) p.note(cost(share, i)); return p; };
    const slow = run((s) => Math.max(16.7, 34 * s * s), 3000), capped = run(() => 33.3, 3000), fast = run(() => 8.3, 3000), hot = run((s, i) => Math.max(16.7, (i > 1000 && i < 2500 ? 40 : 15) * s * s), 9000);
    console.info(`speed keeper: slow ${slow.level}, held at 30 ${capped.level}, fast ${fast.level}, hot and cool again ${hot.level}; "${slow.says()}"`);
    if (slow.level < 1 || slow.ms > 25 || capped.level !== 0 || fast.level !== 0 || hot.level !== 0) console.error('the speed keeper does not settle where it should');
  }, [play, last]).catch((error) => fault(error.message));
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
