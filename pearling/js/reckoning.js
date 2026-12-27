// What a season brings and who gets it. The rules are those written down by Lorimer (Gazetteer of the Persian Gulf, 1915, on the
// Arabian side): a fifth of the price goes to the owner of the boat, then the food of the season is paid back, and the rest is
// parted into shares, 3 for the captain and each diver, 2 for each hauler, 1 for each extra hand; and by Harrison (The Arab at Home,
// 1924): the rice for the family is lent at half as much again as it costs. The sums are made up, to lie within what he gives for a
// fair season (300 to 700 rupees for a diver in a good one, next to nothing in a bad one).

const CREW = { divers: 6, haulers: 7, hands: 2 }; // and the captain: 16 aboard was the average
const SHARES = 3 + CREW.divers * 3 + CREW.haulers * 2 + CREW.hands;
const FOOD = 610, RICE = { price: 24, written: 36 };
// What a family borrows for the nine months until the next season, eating enough or as little as it can; his share has gone to the debt
const WINTER = 220, LEAN = 170;

/** One shell in so many holds anything at all, and next to all of that is dust. rand: () => 0 .. 1; fortune: how many were opened before in vain */
function pearlIn(rand, fortune = 0) {
  const t = rand();
  if (t > 0.17 + fortune * 0.05) return null;
  const kind = rand(), tone = ['white', 'rose', 'cream', 'grey', 'yellow'][Math.floor(rand() ** 1.4 * 5)];
  if (kind < 0.72) return { kind: 'seed', size: 1.6 + rand() * 1.2, tone, worth: Math.round(1 + rand() * 4) };
  if (kind < 0.86) return { kind: 'crooked', size: 3 + rand() * 2.4, tone, worth: Math.round(6 + rand() * 16) };
  if (kind < 0.985) return { kind: 'round', size: 3.6 + rand() * 1.7, tone: tone === 'grey' ? 'white' : tone, worth: Math.round(60 + rand() * 170) };
  return { kind: 'great', size: 8.6 + rand() * 1.6, tone: 'rose', worth: Math.round(2600 + rand() * 1800) };
}

/** The account: what the boat has sold for and where it goes, and how the diver stands in the book after it. luck: how good a year it was, about 1 */
function reckon({ owed, advance, pearls = [], shells = 0, luck = 1 }) {
  const found = pearls.reduce((sum, p) => sum + p.worth, 0);
  const price = Math.round((3950 * luck + Math.min(shells, 60) * 8 + found) / 10) * 10, boat = Math.round(price / 5), left = price - boat - FOOD;
  const share = Math.round(left / SHARES * 3), debt = owed + advance + RICE.written, after = debt - share;
  return { price, boat, food: FOOD, left, share, owed, advance, rice: RICE.written, debt, after, free: after <= 0, winter: WINTER, lean: LEAN };
}

const rupees = (n) => `Rs ${Math.abs(Math.round(n)).toLocaleString('en-GB')}`;

export { CREW, SHARES, RICE, WINTER, LEAN, pearlIn, reckon, rupees };
