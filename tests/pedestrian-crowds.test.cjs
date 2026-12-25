const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');
const random = loadModule(readFileSync(join(__dirname, '../js/random.js'), 'utf8'));

let district = 'souq';
const { somebodyAt } = loadModule(readFileSync(join(__dirname, '../js/pedestrian-system.js'), 'utf8'), {
  // the same draws on every run
  globals: { Math: Object.assign(Object.create(Math, Object.getOwnPropertyDescriptors(Math)), { random: random.mulberry32(7) }) },
  imports: {
    './random.js': random,
    './city-config.js': { BLOCKS: [], blockAt: () => null, districtAt: () => district, nearestRoads: () => [] },
    './pedestrian-routes.js': {}, './ragdoll.js': {}, './pedestrians.js': {}
  }
});

// Shares of a crowd of 4000 somewhere in a district, away from the places with a crowd of their own
function crowd(where, x = 5000, z = 5000) {
  district = where;
  const people = Array.from({ length: 4000 }, () => somebodyAt(x, z));
  const share = (test) => people.filter(test).length / people.length;
  return {
    women: share((p) => p.female),
    national: share((p) => p.outfit === 'thobe' || p.outfit === 'abaya'),
    office: share((p) => p.outfit === 'office'),
    worker: share((p) => p.outfit === 'worker'),
    people
  };
}

test('who is out depends on the place: thobes and abayas in the souq and by the sea, offices, workers in the lanes', () => {
  const souq = crowd('souq'), lanes = crowd('hoora'), offices = crowd('diplomatic'), sea = crowd('corniche');
  assert.ok(Math.abs(souq.women - 0.25) < 0.03, `three men to a woman in the souq (${souq.women})`);
  assert.ok(sea.women > 0.4 && offices.women > 0.35, 'more even elsewhere');
  assert.ok(souq.national > lanes.national + 0.08 && sea.national > lanes.national + 0.08);
  assert.ok(offices.office > 0.35 && offices.office > 4 * souq.office);
  assert.ok(lanes.worker > sea.worker);
  const mosque = crowd('fareeq', 813, 171);
  assert.ok(mosque.national > 0.45, `at the mosque (${mosque.national})`);
});

test('nobody is given clothes that are not theirs, or a body out of range', () => {
  for (const where of ['souq', 'naim', 'harbour', 'museum']) {
    for (const p of crowd(where).people) {
      assert.ok(!(p.outfit === 'thobe' && p.female) && !(p.outfit === 'abaya' && !p.female));
      assert.ok(p.scale > 0.89 && p.scale < 1.06 && p.girth >= 0.9 && p.girth < 1.15, JSON.stringify(p));
    }
  }
});
