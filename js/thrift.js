// What a device is spared while the city is built. main.js sets the level once, before anything is made, and it holds
// until the page is loaded again; what changes while the game runs is quality.js's business.
//
// The start is the hardest moment for a phone: its graphics driver has to translate every shader, and long ones take it
// seconds and much memory. So shaders leave out there what a small screen hardly shows, and phones and tablets do without
// the sun's shadows: with them an iPhone 17 gave up twice, first at the first frame, then while playing; without them it
// ran at 60 frames a second. The levels in between are there to be tried on a device: ?thrift=1 in the address.

const LEVELS = {
  none: 0, // computers
  light: 1, // dark glass instead of seats and goods behind it, half-size shop lettering
  simple: 2, // besides, no smoothed edges and nothing small on roofs, walls and pavements
  bare: 3 // phones and tablets: besides, no shadows, neither the sun's nor those in corners (ambient occlusion)
};

const thrift = {
  level: LEVELS.none,
  get lightShaders() { return this.level >= LEVELS.light; },
  get smoothEdges() { return this.level < LEVELS.simple; },
  get smallThings() { return this.level < LEVELS.simple; },
  get shadows() { return this.level < LEVELS.bare; },
  get occlusion() { return this.level < LEVELS.bare; },
  // Shader compilations under way at a time
  get compileAtOnce() { return [16, 4, 2, 1][this.level]; }
};

/** The level for a device (describeDevice() in quality.js), or the one `asked` for in the address */
function thriftFor(device, asked = null) {
  if (/^[0-3]$/.test(asked ?? '')) return Number(asked);
  return device.kind === 'desktop' ? LEVELS.none : LEVELS.bare;
}

// The small things, by the names of their meshes: each has a shader of its own
const SMALL_THINGS = new Set(['Bays', 'ShopCanopies', 'ShopBladeSigns', 'Balconies', 'Chillers', 'AirConditioners', 'Tanks', 'FarTanks',
  'Dishes', 'Clotheslines', 'TreePits', 'Railings']);

/** Takes the small things out of the scene before they reach the GPU. Returns how many meshes that were. */
function leaveOutSmallThings(scene) {
  const found = [];
  scene.traverse((o) => { if (o.isMesh && SMALL_THINGS.has(o.name)) found.push(o); });
  for (const o of found) o.removeFromParent();
  return found.length;
}

/** The canvas at half its size where memory is short, else as it is. */
function thriftyCanvas(canvas) {
  if (!thrift.lightShaders) return canvas;
  const half = document.createElement('canvas');
  half.width = canvas.width / 2;
  half.height = canvas.height / 2;
  const context = half.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, 0, 0, half.width, half.height);
  canvas.width = canvas.height = 1; // gives its pixels back at once
  return half;
}

export { LEVELS, thrift, thriftFor, leaveOutSmallThings, thriftyCanvas };
