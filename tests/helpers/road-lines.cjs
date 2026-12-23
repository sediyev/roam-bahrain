const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { loadModule } = require('./module.cjs');

// The lines of js/road-network.js, to lay out streets by hand: makeLine(points), linePoint(line, s, offset, out)
module.exports = loadModule(readFileSync(join(__dirname, '../../js/road-network.js'), 'utf8') + '\nexport { makeLine };', {
  imports: { './bahrain-geodata.js': {}, './city-config.js': {}, './building-collision.js': {}, './polygon.js': {} }
});
