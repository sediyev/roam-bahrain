// Walks about at random and checks that nobody gets into a wall, into deep water or out of the part that is built.
//
//     node pearling/tests/walk.cjs [chapter: souq or home]
const { open } = require('./browser.cjs');

async function main() {
  const { page, say, fault, close } = await open(`index.html?chapter=${process.argv[2] || 'souq'}&light`, { width: 160, height: 90 });
  const result = await page.evaluate(() => {
    const { journey } = window.stage, { walker } = journey.tale, { input } = walker, start = { x: walker.x, z: walker.z, yaw: walker.yaw }, faults = [];
    journey.at.update = () => {};
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const inside = (x, z, y) => walker.obstacles.at(x, z).find((c) => {
      if (c.minY > y + 1.7 || c.maxY < y + 0.35) return false;
      let hit = false;
      const ring = c.polygon.outer;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) hit = !hit;
      }
      return hit;
    });
    const reach = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (let run = 0; run < 60; run++) {
      Object.assign(walker, start);
      input.held = new Set(['KeyW', 'ShiftLeft']);
      for (let i = 0; i < 1200; i++) {
        if (rand() < 0.04) walker.yaw += (rand() - 0.5) * 2.4;
        walker.update(0.05);
        const { x, z, y } = walker;
        if (inside(x, z, y)) { faults.push(`in a wall at ${x.toFixed(1)}, ${z.toFixed(1)}`); break; }
        if (walker.heightAt(x, z) < -0.7) { faults.push(`too deep at ${x.toFixed(1)}, ${z.toFixed(1)}`); break; }
        reach.minX = Math.min(reach.minX, x); reach.maxX = Math.max(reach.maxX, x); reach.minZ = Math.min(reach.minZ, z); reach.maxZ = Math.max(reach.maxZ, z);
      }
    }
    input.held = new Set();
    return { faults, reach };
  });
  result.faults.forEach(fault);
  say(`60 walks of a minute reached x ${result.reach.minX.toFixed(0)} to ${result.reach.maxX.toFixed(0)}, z ${result.reach.minZ.toFixed(0)} to ${result.reach.maxZ.toFixed(0)}`);
  await close();
}

main().catch((error) => { console.error(error); process.exit(1); });
