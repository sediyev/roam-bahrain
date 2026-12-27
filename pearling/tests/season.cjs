// Plays the season by itself, without drawing. Fails if a chapter does not come to its end, throws, or leaves somebody in deep water.
//
//     node pearling/tests/season.cjs [first chapter] [last chapter]
const { open } = require('./browser.cjs');
const { play } = require('./player.cjs');

async function main() {
  const [first = 'souq', last = 'sale'] = process.argv.slice(2);
  const { page, say, fault, close } = await open(`index.html?chapter=${first}&light`, { width: 200, height: 120 });
  page.on('console', (m) => { if (m.type() === 'info') say(m.text()); });
  await page.evaluate(async ([play, last]) => {
    const { journey } = window.stage;
    await new Function(`return ${play}`)()(window.stage, {
      last,
      leave: (id, { time, asked, pages, heard }) => console.info(`${id}: ${time.toFixed(0)} s of story, ${asked} things done, ${pages} pages, ${heard.length} lines said`),
      wrong: (text) => console.error(text)
    });
    console.info(`the book: ${JSON.stringify(journey.tale.record).slice(0, 700)}`);
  }, [play, last]).catch((error) => fault(error.message));
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
