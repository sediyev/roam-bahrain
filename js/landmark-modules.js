// The models made by hand, by the area they stand in. Each comes with its area and goes with it (js/world.js), and its code
// is only fetched when it is needed for the first time.
//
//   id     its name, for messages
//   area   the area it stands in, an id of ZONES (tools/bahrain_common.py)
//   load   imports its module
//   build  the name of the function there that builds it: build(scene) returns { group, colliders, update(elapsed, camera) }
//          and, if it needs them, `trees`: sites for createTreeField() in js/trees.js, planted with the mapped ones, and
//          `surfaces`: [{ height(x, z), reach(x, z) }], ground it shapes (js/ground.js). It adds its group to `scene` itself.
//          If it takes more than about 50 ms, it had better be a generator (js/slices.js) that yields in between.
//
// A module is loaded once and builds again whenever its area comes back. So its materials and canvases must be made once
// and kept in variables of the module (js/landmarks.js: landmarkMaterial), its geometries anew every time: those are thrown
// away with the area. The buildings a model replaces get the style `landmark` in tools/data/bahrain/building-looks.csv.
const LANDMARK_MODULES = [
  { id: 'landmarks', area: 'manama', load: () => import('./landmarks.js'), build: 'buildLandmarks' },
  { id: 'bay', area: 'manama', load: () => import('./landmarks-bay.js'), build: 'buildBayLandmarks' },
  { id: 'marassi', area: 'marassi', load: () => import('./marassi.js'), build: 'buildMarassi' }
];

/** Loads the modules of an area: [{ id, build: the function }]. One that cannot be loaded is missing, that is all */
async function loadLandmarkModules(area) {
  const loaded = await Promise.all(LANDMARK_MODULES.filter((m) => m.area === area).map(async ({ id, load, build }) => {
    try {
      return { id, build: (await load())[build] };
    } catch (error) {
      console.error(`[landmarks] ${id}`, error);
      return null;
    }
  }));
  return loaded.filter(Boolean);
}

export { LANDMARK_MODULES, loadLandmarkModules };
