import { perArea } from './bahrain-geodata.js';
import { SHOP_NAMES, SHOP_PLACES } from './shop-geodata.js';

// What stands on the shops of Manama: the real names the map knows (shop-geodata.js) and, for the other fronts, signs of
// the trades a street there is made of, Arabic above English. Data only, without three.js: building-details.js decides
// who keeps which front, tsl-materials.js paints the fronts and storefront-details.js the signs that stick out.

// What fills a shop, as the storefront material draws it
const GOODS = Object.freeze({ packets: 0, cloth: 1, jewels: 2, sacks: 3, lamps: 4, seats: 5, desk: 6, bottles: 7 }); // up to 7

// Sign boards: the colour of the light box, of the Arabic and of the Latin letters on it
const BOARDS = [
  [0x1246a0, 0xffffff, 0xffffff], [0x0f3c8c, 0xffffff, 0xffd72e], [0x1f7fc4, 0xffffff, 0xffffff], // blues
  [0xc4161c, 0xffffff, 0xffffff], [0xc4161c, 0xffe14a, 0xffffff], // reds
  [0x0b7a3c, 0xffffff, 0xffffff], [0x0b6b35, 0xffffff, 0xffe14a], // greens
  [0xf6c51b, 0xc01818, 0xc01818], [0xf6c51b, 0x12327e, 0xc01818], // yellows
  [0xf2f1ea, 0xc3181d, 0x0c6a3a], [0xf2f1ea, 0x143f97, 0xc3181d], [0xf2f1ea, 0x0b6b35, 0x143f97], // whites
  [0x1b1614, 0xe2b75a, 0xe2b75a], [0x5a1220, 0xeac56c, 0xf4ead0], // black and maroon with gold
  [0xe2661a, 0xffffff, 0xffffff], [0xe9dcc0, 0x5b341c, 0x5b341c] // orange, cream
];

// Trades: their goods, the boards that suit them, the share of them open to the street without a window, and the share
// that stays open past midnight
const TRADES = {
  grocery: { goods: GOODS.packets, boards: [0, 1, 2, 3, 5, 6, 9], open: 0.45, late: 0.55 },
  bakery: { goods: GOODS.packets, boards: [3, 7, 8, 14, 15], open: 0.3, late: 0.3 },
  food: { goods: GOODS.seats, boards: [3, 4, 5, 7, 8, 9, 14, 1], open: 0.25, late: 0.6 },
  textiles: { goods: GOODS.cloth, boards: [0, 2, 3, 9, 10, 13, 15], open: 0.55, late: 0.04 },
  gold: { goods: GOODS.jewels, boards: [12, 12, 13, 15], open: 0, late: 0.02 },
  spices: { goods: GOODS.sacks, boards: [5, 6, 8, 11, 15], open: 0.85, late: 0.04 },
  perfume: { goods: GOODS.bottles, boards: [12, 13, 15, 11], open: 0.1, late: 0.08 },
  electronics: { goods: GOODS.packets, boards: [0, 1, 2, 3, 10], open: 0.2, late: 0.12 },
  bank: { goods: GOODS.desk, boards: [0, 3, 5, 10], open: 0, late: 0.06 },
  office: { goods: GOODS.desk, boards: [0, 2, 10, 11, 13], open: 0, late: 0.12 },
  salon: { goods: GOODS.desk, boards: [0, 3, 10, 13, 15], open: 0, late: 0.12 },
  laundry: { goods: GOODS.cloth, boards: [0, 2, 10, 11], open: 0.3, late: 0.12 },
  pharmacy: { goods: GOODS.packets, boards: [5, 11, 5], open: 0, late: 0.7 },
  hardware: { goods: GOODS.packets, boards: [1, 3, 7, 8, 10], open: 0.65, late: 0.02 },
  gifts: { goods: GOODS.packets, boards: [2, 3, 6, 9, 14], open: 0.4, late: 0.06 },
  antiques: { goods: GOODS.lamps, boards: [3, 6, 13, 15], open: 0.75, late: 0.06 }
};
const KINDS = Object.keys(TRADES);

// The signs of those whose name nobody recorded: Arabic, English, trade, and how often each hangs in the souq, in the
// rest of the old town and elsewhere
const GENERIC_SIGNS = [
  ['برادة', 'COLD STORE', 'grocery', 1, 5, 6], ['مواد غذائية', 'FOODSTUFF', 'grocery', 1, 3, 3],
  ['خضروات وفواكه', 'FRUITS & VEGETABLES', 'grocery', 1, 3, 2], ['لحوم طازجة', 'FRESH MEAT', 'grocery', 0, 2, 1],
  ['مخبز', 'BAKERY', 'bakery', 1, 3, 2], ['حلويات', 'SWEETS', 'bakery', 2, 1, 1],
  ['حلوى بحرينية', 'BAHRAINI HALWA', 'bakery', 2, 0, 0],
  ['كافتيريا', 'CAFETERIA', 'food', 3, 5, 5], ['عصائر طازجة', 'FRESH JUICES', 'food', 3, 2, 2],
  ['مطعم', 'RESTAURANT', 'food', 2, 3, 4], ['مقهى', 'COFFEE HOUSE', 'food', 3, 2, 1],
  ['سندويشات وشاورما', 'SANDWICHES & SHAWARMA', 'food', 2, 2, 2], ['مشويات', 'GRILLS', 'food', 1, 2, 2],
  ['خياط رجالي', 'GENTS TAILOR', 'textiles', 3, 4, 3], ['خياطة نسائية', 'LADIES TAILOR', 'textiles', 2, 3, 3],
  ['أقمشة', 'TEXTILES', 'textiles', 9, 2, 0], ['عبايات', 'ABAYAS', 'textiles', 5, 1, 1],
  ['ملابس جاهزة', 'READYMADE GARMENTS', 'textiles', 7, 2, 1], ['غتر وعقل', 'GHUTRA & AGAL', 'textiles', 4, 0, 0],
  ['أحذية وحقائب', 'SHOES & BAGS', 'textiles', 5, 1, 1],
  ['مجوهرات', 'JEWELLERY', 'gold', 7, 0, 0], ['ذهب ومجوهرات', 'GOLD & JEWELLERY', 'gold', 7, 0, 0],
  ['لؤلؤ طبيعي', 'NATURAL PEARLS', 'gold', 3, 0, 0], ['ساعات', 'WATCHES', 'gold', 4, 1, 0],
  ['بهارات', 'SPICES', 'spices', 6, 1, 0], ['مكسرات وبن', 'NUTS & COFFEE', 'spices', 4, 1, 1],
  ['تمور وعسل', 'DATES & HONEY', 'spices', 3, 1, 0],
  ['عطور وعود', 'PERFUMES & OUD', 'perfume', 7, 1, 1], ['بخور', 'INCENSE', 'perfume', 3, 0, 0],
  ['هواتف نقالة', 'MOBILE PHONES', 'electronics', 4, 4, 4], ['إلكترونيات', 'ELECTRONICS', 'electronics', 4, 2, 2],
  ['نظارات', 'OPTICIAN', 'electronics', 1, 1, 1],
  ['صرافة', 'MONEY EXCHANGE', 'bank', 4, 1, 1], ['سفريات وسياحة', 'TRAVEL & TOURISM', 'office', 2, 2, 2],
  ['خدمات طباعة', 'TYPING SERVICES', 'office', 1, 3, 3], ['تأجير سيارات', 'RENT A CAR', 'office', 0, 1, 3],
  ['صالون رجالي', 'GENTS SALOON', 'salon', 2, 5, 5], ['صالون نسائي', 'LADIES SALON', 'salon', 0, 2, 3],
  ['مصبغة', 'LAUNDRY', 'laundry', 0, 5, 5], ['صيدلية', 'PHARMACY', 'pharmacy', 1, 2, 2],
  ['أدوات كهربائية', 'ELECTRICAL GOODS', 'hardware', 2, 3, 2], ['مواد بناء', 'BUILDING MATERIALS', 'hardware', 0, 2, 2],
  ['كراج', 'GARAGE', 'hardware', 0, 2, 4], ['إطارات وبطاريات', 'TYRES & BATTERIES', 'hardware', 0, 1, 2],
  ['هدايا وتحف', 'GIFTS & ANTIQUES', 'antiques', 7, 0, 0], ['فوانيس', 'LANTERNS', 'antiques', 4, 0, 0],
  ['ألعاب', 'TOYS', 'gifts', 3, 1, 1], ['قرطاسية', 'STATIONERY', 'gifts', 1, 2, 2],
  ['أدوات منزلية', 'HOUSEHOLD GOODS', 'gifts', 4, 2, 1]
];

// Every sign of the present area, by its number in the atlas: the trades first, then the real names
let SIGNS = [];
let SIGN_ROWS = 0; // of the atlas

// Shares of the trades in the souq (0), the old town (1) and elsewhere (2), added up to 1
const SHARES = [3, 4, 5].map((column) => {
  const total = GENERIC_SIGNS.reduce((n, sign) => n + sign[column], 0);
  let sum = 0;
  return GENERIC_SIGNS.map((sign) => (sum += sign[column] / total));
});
const genericSign = (area, pick) => Math.max(0, SHARES[area].findIndex((share) => pick < share));

// The fronts of the real shops, by the middle of each on its wall on a quarter-metre grid. The odd shift keeps middles
// off the borders between its cells, where the last bit of a sum would decide.
const shopCell = (metres) => Math.round(metres * 4 + 0.137);
const cellKey = (ix, iz) => ix * 65536 + iz;
const shopKey = (x, z) => cellKey(shopCell(x), shopCell(z));
let REAL_SHOPS = new Map();

// The opening of a shop reaches up to `opening`, its shutter's box to `sill`, and from there to a little below the top of
// the ground floor hangs its sign board, half a metre to a metre tall. `level` (0 to 2) sets neighbours' boards at
// different heights.
const SHOP_FRONT = { opening: 2.42, sill: 2.62, least: 0.5, most: 1, step: 0.07 };
function boardSpan(top, level) {
  const high = top - 0.04 - level * SHOP_FRONT.step;
  return [Math.min(Math.max(SHOP_FRONT.sill, high - SHOP_FRONT.most), high - SHOP_FRONT.least), high];
}

// The atlas of all their lettering. A cell is one sign without its colours, 16:3; the red, green and blue channels each
// carry one, so that some 450 signs take up 20 MB. `spans`: the share of the cell's width that each one's letters fill.
const SIGN_CELL = { width: 384, height: 72, columns: 5 };
perArea(() => {
  const signs = [...GENERIC_SIGNS, ...SHOP_NAMES].map(([arabic, english, kind]) => ({ arabic, english, kind })), shops = new Map();
  for (let i = 0; i < SHOP_PLACES.length; i += 3) shops.set(cellKey(SHOP_PLACES[i], SHOP_PLACES[i + 1]), GENERIC_SIGNS.length + SHOP_PLACES[i + 2]);
  return { signs, shops, rows: Math.ceil(signs.length / 3 / SIGN_CELL.columns) };
}, (made) => { ({ signs: SIGNS, shops: REAL_SHOPS, rows: SIGN_ROWS } = made); });
// Arabic needs a face that has it: these come with Windows, macOS, iOS and Android, or else the browser finds one
const ARABIC_FACE = '"Noto Kufi Arabic", "Geeza Pro", "Segoe UI", Tahoma, "Noto Sans Arabic", "DejaVu Sans", Arial, sans-serif';
const LATIN_FACE = '"Arial Narrow", "Roboto Condensed", Arial, "Liberation Sans", "Helvetica Neue", sans-serif';

function drawSigns() {
  const { width, height, columns } = SIGN_CELL;
  const canvas = document.createElement('canvas');
  canvas.width = width * columns;
  canvas.height = height * SIGN_ROWS;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Each channel adds to the others
  ctx.globalCompositeOperation = 'lighter';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const room = width - 14;
  const spans = SIGNS.map(({ arabic, english }, i) => {
    const cell = Math.floor(i / 3), x = (cell % columns + 0.5) * width, y = Math.floor(cell / columns) * height;
    ctx.fillStyle = ['#f00', '#0f0', '#00f'][i % 3];
    let span = 0;
    const line = (text, rtl, middle, size) => {
      // Whole strings, right to left: the browser joins the letters and puts them in order
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.font = `700 ${size}px ${rtl ? ARABIC_FACE : LATIN_FACE}`;
      const natural = ctx.measureText(text).width;
      // Long names are set smaller, down to two thirds, before their letters are pressed together
      if (natural > room) ctx.font = `700 ${Math.round(size * Math.max(0.68, room / natural))}px ${rtl ? ARABIC_FACE : LATIN_FACE}`;
      ctx.fillText(text, x, y + middle, room);
      span = Math.max(span, Math.min(natural, room) / width);
    };
    if (arabic && english) {
      line(arabic, true, 23, 36);
      line(english, false, 56, 25);
    } else line(arabic || english, !!arabic, 37, arabic ? 46 : 44);
    return span;
  });
  return { canvas, spans };
}

export { GOODS, BOARDS, TRADES, KINDS, GENERIC_SIGNS, SIGNS, genericSign, shopCell, cellKey, shopKey, REAL_SHOPS, SHOP_FRONT, boardSpan,
  SIGN_CELL, SIGN_ROWS, drawSigns };
