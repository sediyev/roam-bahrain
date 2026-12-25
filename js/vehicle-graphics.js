import * as THREE from 'three/webgpu';
import { clamp, float, floor, vec2 } from 'three/tsl';

// Everything written on the vehicles, in one small atlas that cars.js and bus.js sample once per fragment: number
// plates, the taxis' lettering & roof signs, the police's, the buses' and the chrome badges. Arabic is drawn as whole
// strings with the canvas's own shaping (direction 'rtl'), so its letters join.

const ATLAS = { width: 1024, height: 512 };

// Plates are long European ones, 520 x 113 mm: PLATE_COLUMNS side by side, row by row. By kind the first cell and how
// many follow it. Private cars: blue on white with the flag & the country's name in both scripts. Hired and goods
// vehicles: black on white under a coloured band.
const PLATE = { width: 256, height: 56, pitch: 60, columns: 2, metres: [0.52, 0.114] };
const PLATES = {
  private: [0, 10],
  goods: [10, 2],
  public: [12, 1],
  taxi: [13, 2],
  player: [15, 1]
};
const PLATE_NUMBERS = [
  '418306', '275914', '603128', '39572', '521740', '186493', '340867', '92615', '457281', '564039', // private
  '148226', '310574', // goods
  '20417', // buses
  '2417', '3048', // taxis
  '1973' // the player's
];
// The licence numbers beside the word on the taxis' flanks (the last is the player's)
const TAXI_NUMBERS = ['2417', '3048', '1586', '1973'];
const TAXI_PITCH = 128; // px
const BADGE_WORDS = ['MERIDIAN', 'HYBRID']; // made-up model names, lettered in chrome on the tails

// Name: [x, y, width, height] in the atlas, clear of each other for the mipmaps
const REGIONS = {
  ...Object.fromEntries(TAXI_NUMBERS.map((_, i) => [`taxi${i}`, [512 + i * TAXI_PITCH, 4, 120, 76]])),
  sign: [512, 88, 256, 72],
  signEnd: [776, 88, 128, 72],
  ...Object.fromEntries(BADGE_WORDS.map((_, i) => [`badge${i}`, [512 + i * 256, 168, 248, 32]])),
  police: [512, 208, 248, 80],
  policeArabic: [768, 208, 248, 80],
  policeNumber: [512, 296, 160, 64],
  bus: [512, 376, 512, 56]
};

const LATIN = 'Arial, Helvetica, sans-serif';
const ARABIC = '"Geeza Pro", "Segoe UI", "Noto Sans Arabic", Tahoma, Arial, sans-serif';

function write(ctx, text, x, y, font, colour, maxWidth) {
  const arabic = /[\u0600-\u06ff]/.test(text);
  ctx.direction = arabic ? 'rtl' : 'ltr';
  ctx.font = `${font} ${arabic ? ARABIC : LATIN}`;
  ctx.fillStyle = colour;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y, maxWidth);
}

// White at the hoist, red beyond a serration of five white points
function drawFlag(ctx, x, y, w, h) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#c8102e';
  ctx.beginPath();
  ctx.moveTo(x + w, y);
  ctx.lineTo(x + w * 0.3, y);
  for (let i = 0; i < 5; i++) {
    ctx.lineTo(x + w * 0.55, y + (h * (i + 0.5)) / 5);
    ctx.lineTo(x + w * 0.3, y + (h * (i + 1)) / 5);
  }
  ctx.lineTo(x + w, y + h);
  ctx.fill();
}

function drawPlate(ctx, x, y, kind, number) {
  const { width: w, height: h } = PLATE;
  const ink = kind === 'private' ? '#1d3f94' : '#15171b';
  ctx.fillStyle = ink;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#f3f5f6';
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  if (kind === 'private') {
    drawFlag(ctx, x + 7, y + 13, 30, 30);
    write(ctx, number, x + 110, y + 30, 'bold 44px', ink, 134);
    write(ctx, 'البحرين', x + 215, y + 19, 'bold 23px', ink, 68);
    write(ctx, 'BAHRAIN', x + 215, y + 41, 'bold 14px', ink, 66);
    return;
  }
  ctx.fillStyle = kind === 'goods' ? '#e0562a' : '#f3b71c';
  ctx.fillRect(x + 2, y + 2, w - 4, 19);
  write(ctx, 'البحرين', x + 212, y + 11, 'bold 17px', ink, 70);
  write(ctx, 'BAHRAIN', x + 44, y + 12, 'bold 13px', ink, 70);
  if (kind === 'taxi' || kind === 'player') write(ctx, 'أجرة', x + 128, y + 10, 'bold 17px', ink, 60);
  write(ctx, number, x + 128, y + 39, 'bold 36px', ink, 190);
}

let _texture;

function vehicleGraphicsTexture() {
  if (_texture) return _texture;
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS.width;
  canvas.height = ATLAS.height;
  const ctx = canvas.getContext('2d');
  const inRegion = (name, draw) => {
    const [x, y, w, h] = REGIONS[name];
    draw(x + w / 2, y + h / 2, w, h);
  };

  for (const [kind, [first, count]] of Object.entries(PLATES)) {
    for (let i = first; i < first + count; i++) {
      drawPlate(ctx, (i % PLATE.columns) * PLATE.width, Math.floor(i / PLATE.columns) * PLATE.pitch, kind, PLATE_NUMBERS[i]);
    }
  }
  // Taxis: the word over the licence number, black on the white paint
  TAXI_NUMBERS.forEach((number, i) => inRegion(`taxi${i}`, (x, y, w) => {
    write(ctx, 'TAXI', x, y - 18, 'bold 40px', '#15171b', w - 6);
    write(ctx, number, x, y + 19, 'bold 38px', '#15171b', w - 6);
  }));
  // Their roof signs: a white panel with the word in both scripts across the car, in one on the ends
  for (const name of ['sign', 'signEnd']) {
    const [x, y, w, h] = REGIONS[name];
    ctx.fillStyle = '#fdfaf0';
    ctx.fillRect(x, y, w, h);
  }
  inRegion('sign', (x, y) => {
    write(ctx, 'TAXI', x - 62, y + 2, 'bold 46px', '#15171b', 116);
    write(ctx, 'تاكسي', x + 62, y - 2, 'bold 44px', '#c8102e', 112);
  });
  inRegion('signEnd', (x, y, w) => write(ctx, 'TAXI', x, y + 2, 'bold 46px', '#15171b', w - 12));
  // letter-spaced, squeezed to the badge's width
  BADGE_WORDS.forEach((word, i) => inRegion(`badge${i}`, (x, y, w) => {
    write(ctx, word.split('').join(String.fromCharCode(8202)), x, y + 1, '600 26px', '#ffffff', w - 8);
  }));
  inRegion('police', (x, y, w) => write(ctx, 'Police', x, y, 'bold 72px', '#1c2a55', w - 8));
  inRegion('policeArabic', (x, y, w) => write(ctx, 'الشرطة', x, y - 4, 'bold 62px', '#1c2a55', w - 8));
  inRegion('policeNumber', (x, y, w) => write(ctx, '4207', x, y + 2, 'bold 62px', '#1c3f94', w - 6));
  inRegion('bus', (x, y) => {
    write(ctx, 'BAHRAIN BUS', x - 126, y + 2, 'bold 38px', '#ffffff', 244);
    write(ctx, 'حافلات البحرين', x + 130, y - 2, 'bold 38px', '#ffffff', 236);
  });

  _texture = new THREE.CanvasTexture(canvas);
  _texture.colorSpace = THREE.SRGBColorSpace;
  _texture.anisotropy = 16;
  return _texture;
}

// A region of the atlas as [u, v, width, height] in texture space (the texture is flipped: v runs upwards)
function atlasRect([x, y, w, h]) {
  return [x / ATLAS.width, 1 - (y + h) / ATLAS.height, w / ATLAS.width, h / ATLAS.height];
}

const PLATE_RECT = atlasRect([0, 0, PLATE.width, PLATE.height]);

// The atlas's uv for (u, v), 0..1 across a named region and up it, or that many TAXI_PITCHes further right (a node)
function graphicUV(name, u, v, column = null) {
  const [x, y, w, h] = atlasRect(REGIONS[name]);
  const left = column ? column.mul(TAXI_PITCH / ATLAS.width).add(x) : x;
  return vec2(clamp(u, 0.01, 0.99).mul(w).add(left), clamp(v, 0.02, 0.98).mul(h).add(y));
}

// The same for plate number `index` (a node)
function plateUV(index, u, v) {
  const [, y, w, h] = PLATE_RECT;
  const row = floor(index.div(PLATE.columns));
  const column = index.sub(row.mul(PLATE.columns));
  return vec2(
    column.add(clamp(u, 0.006, 0.994)).mul(w),
    float(y).add(clamp(v, 0.02, 0.98).mul(h)).sub(row.mul(PLATE.pitch / ATLAS.height))
  );
}

export {
  ATLAS,
  PLATE,
  PLATES,
  PLATE_NUMBERS,
  PLATE_RECT,
  TAXI_NUMBERS,
  TAXI_PITCH,
  BADGE_WORDS,
  REGIONS,
  atlasRect,
  graphicUV,
  plateUV,
  vehicleGraphicsTexture
};
