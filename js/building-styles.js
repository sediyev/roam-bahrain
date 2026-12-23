// What the buildings look like. tools/build-bahrain.py gives each one a style and a colour (building-geodata.js:
// `style` and `tint`), from its class, size, height and neighbourhood; tools/data/bahrain/building-looks.csv says so for
// those known from photographs. The indices are stored in the map data: add at the end, never reorder.
const STYLES = [
  'villa', // houses of one to three storeys: rendered, plain parapets, few windows
  'old', // the shop houses and lanes of the old town, up to about five storeys: faded paint, shutters, timber bays
  'flats', // apartment blocks of four to ten storeys: render, balconies, air conditioners
  'office', // offices of the 1970s to 90s: concrete grids and bands round tinted windows
  'tower', // tall apartment blocks and hotels: light cladding, strips of glass and balconies
  'glass', // curtain walls, blue to green
  'dark', // curtain walls, bronze to black
  'silver', // glass between bands of white or silver panels
  'hall', // malls, halls, car parks and sheds: large panels, hardly a window
  'mosque', // plain walls with tall arched windows
  'landmark' // modelled by hand (landmarks.js), its outline only takes up the room
];
// Colours of the walls, and of the glass for the styles `glass`, `dark` and `silver`, by `tint`
const WALL_TINTS = [
  0xf1ede3, 0xe9dfca, 0xe0cfab, 0xd3bb92, // white, ivory, cream, sand
  0xdcc1a9, 0xe6d6a3, 0xc79873, 0xa98a69, // rose beige, pale yellow, light terracotta, brown
  0xcbc8c0, 0xaaa598, 0x8f9294, 0xc4d0d0, // light grey, warm grey, mid grey, pale blue
  0xc9ceb6, 0xe8c9b0, 0xf6f4ee, 0xb7a58a // pale green, peach, bright white, stone
];
const GLASS_TINTS = [
  0x1f4a68, 0x2b5f7a, 0x1c5560, 0x2f6b62, // blue, light blue, teal, green
  0x2a2622, 0x3a2f27, 0x20262c, 0x33413f, // black, bronze, slate, grey green
  0x51707f, 0x3c5a78, 0x6a7f86, 0x24404f // silver blue, steel blue, silver, deep sea
];
const STYLE = Object.freeze(Object.fromEntries(STYLES.map((name, i) => [name, i])));

export { STYLES, STYLE, WALL_TINTS, GLASS_TINTS };
