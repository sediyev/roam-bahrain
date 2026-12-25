// Stand-ins for js/bahrain-geodata.js and js/areas-geodata.js, for modules that are loaded with loadModule() (module.cjs)
const finish = (steps) => {
  if (typeof steps?.next !== 'function') return steps;
  for (;;) { const { done, value } = steps.next(); if (done) return value; }
};

/** One area for good: what a module keeps of it is made as soon as it says so */
const areaData = (GEO = {}, AREA = null, files = {}) => ({
  GEO, AREA,
  perArea: (make, use) => use(finish(make(GEO, AREA, files))),
  withArea: (_id, run) => run()
});

/** What is known of all areas from the start: `zones` as [{ id, minX, maxX, minZ, maxZ }], `far` by id where it matters */
function areaIndex(zones = [], { far = {}, streets = {}, landmarks = {}, farLandmarks = [], boxes = {} } = {}) {
  const nothing = { count: 0, land: [], decks: [], roads: [] };
  return {
    AREAS: { zones, landmarks, farLandmarks, streets, far: Object.fromEntries(zones.map(({ id }) => [id, { ...nothing, ...far[id] }])) },
    FAR_BOXES: { count: 0, ...Object.fromEntries(['x', 'z', 'w', 'd', 'turn', 'h', 'look'].map((key) => [key, new Float32Array(0)])), ...boxes }
  };
}

module.exports = { areaData, areaIndex, finish };
