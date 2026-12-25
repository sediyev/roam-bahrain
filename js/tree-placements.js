import { SIDEWALK_HEIGHT, blockAt, groundKindAt, districtOf } from './city-config.js';
import { MAIN_RANK, kerbs, roadNear } from './street-placements.js';
import { hashPos } from './random.js';

const DATE_PALM = 0, FAN_PALM = 1, FICUS = 2, CLIPPED = 3, GHAF = 4; // TREE_SPECIES in trees.js

// What grows where, as shares of the species. Date palms line the highways and main roads and stand in every garden, fan
// palms at the waterfront and the towers, ficus and conocarpus in the older quarters' streets, ghaf on bare ground.
const MIXES = {
  median: [[DATE_PALM, 0.68], [FAN_PALM, 0.1], [CLIPPED, 0.22]],
  // Along the kerbs of main roads, by the kind of the district
  towers: [[DATE_PALM, 0.68], [FAN_PALM, 0.22], [CLIPPED, 0.1]],
  waterfront: [[DATE_PALM, 0.66], [FAN_PALM, 0.3], [CLIPPED, 0.04]],
  midrise: [[DATE_PALM, 0.72], [FAN_PALM, 0.04], [FICUS, 0.16], [CLIPPED, 0.08]],
  old: [[DATE_PALM, 0.58], [FAN_PALM, 0.02], [FICUS, 0.28], [CLIPPED, 0.12]],
  suburb: [[DATE_PALM, 0.74], [FAN_PALM, 0.06], [FICUS, 0.06], [CLIPPED, 0.14]],
  sideStreet: [[FICUS, 0.55], [CLIPPED, 0.25], [DATE_PALM, 0.2]],
  // Away from the roads
  park: [[DATE_PALM, 0.52], [FICUS, 0.3], [GHAF, 0.18]],
  hotel: [[DATE_PALM, 0.66], [FAN_PALM, 0.26], [FICUS, 0.08]], // lawns of towers and the waterfront
  plaza: [[DATE_PALM, 0.6], [FAN_PALM, 0.4]],
  garden: [[DATE_PALM, 0.46], [FICUS, 0.28], [GHAF, 0.18], [CLIPPED, 0.08]],
  bare: [[GHAF, 0.76], [DATE_PALM, 0.24]]
};
// Range of sizes per species, 1 as built in trees.js
const SIZES = [[0.92, 1.16], [0.84, 1.14], [0.82, 1.2], [0.85, 1.15], [0.8, 1.15]];
const CROWNS = { [FICUS]: 2.9, [CLIPPED]: 1.2, [GHAF]: 5 }; // m, radius at scale 1 of the crowns a lorry could touch
const OVERHANG = 0.4; // m they may reach beyond the kerb
const TALL = 1; // variant of the palms whose fronds all stay above the traffic
const PALM_REACH = 4.6; // m, with the wind
const KERB_STRIP = 3; // m from the kerb: nearer trees line the road
const MIN_KERB = 0.5;
const ROW = 420; // m: a row keeps its species for about this far
const GROVE = 34; // m: on open ground the same species gather
const AREA = 200; // m, the cells of trees.js: within one, the palms of a kind that stand in the open are of one height
const PIT = 0.75; // m, half the width of a tree pit
const PAVED = new Set([null, 'paved', 'plaza']); // ground kinds; null: the sidewalk
const BALL = 0, HEDGE = 1; // variants of the clipped shrubs
const HEDGE_REACH = 2.4;

function pick(mix, r) {
  for (const [species, share] of mix) if ((r -= share) < 0) return species;
  return mix[mix.length - 1][0];
}

// The mix for a tree on open ground
function openMix(x, z, block) {
  const ground = groundKindAt(x, z), { kind } = districtOf(x, z);
  if (ground === 'dirt' || ground === 'sand') return MIXES.bare;
  if (ground === 'plaza' || ground === 'paved') return MIXES.plaza;
  if (block.park) return MIXES.park;
  return kind === 'towers' || kind === 'waterfront' ? MIXES.hotel : MIXES.garden;
}

/**
 * Palms and trees at the mapped `points` (flat x, z), chosen and sized for where they stand: in rows of one kind and
 * height on the medians and along the roads, in groves elsewhere.
 * `isClear(x, z)`: is the place free of street furniture? Returns the sites for createTreeField(); those that stand in
 * paving have a pit: pitRot, its turn about y, and pitRound.
 */
function placeTrees(points, isClear) {
  const sites = [];
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i], z = points[i + 1], block = blockAt(x, z);
    if (!block || !isClear(x, z)) continue;
    const kerb = kerbs.nearest(x, z, PALM_REACH), byKerb = kerb && kerb.distance < KERB_STRIP;
    if (byKerb && kerb.distance < MIN_KERB) continue;

    let species, even, tier = 0; // even: 0 .. 1 in the range of sizes, alike along a row
    if (block.median || byKerb) {
      // A row: the same median, or the same road for a few hundred metres
      const road = roadNear(kerb?.x ?? x, kerb?.z ?? z, 14)?.road;
      const row = hashPos(Math.floor(x / ROW) + nameNumber(road?.name), block.median ? 2.2 : 4.4, Math.floor(z / ROW));
      const main = road && road.rank <= MAIN_RANK;
      const mix = block.median ? MIXES.median : main ? MIXES[districtOf(x, z).kind] : MIXES.sideStreet;
      species = pick(mix, row);
      even = (row * 7.31) % 1;
      tier = main ? 1 : 2;
    } else {
      const own = hashPos(x, 4.4, z), grove = hashPos(Math.floor(x / GROVE), 9.7, Math.floor(z / GROVE));
      species = pick(openMix(x, z, block), hashPos(x, 8.3, z) < 0.6 ? grove : own);
      even = hashPos(x, 6.1, z);
    }

    const [least, most] = SIZES[species];
    const site = { x, y: SIDEWALK_HEIGHT, z, species, tier, scale: least + (most - least) * even };
    // Palms reach over the road from farther in than other trees; away from it date palms keep their old fronds
    const area = hashPos(Math.floor(x / AREA), species, Math.floor(z / AREA));
    if (species === DATE_PALM) site.variant = kerb || area < 0.3 ? TALL : 0;
    if (species === FAN_PALM) site.variant = kerb || area < 0.5 ? TALL : 0;
    const along = kerb && Math.atan2(kerb.edge.dx, kerb.edge.dz), reach = CROWNS[species] * site.scale;
    if (kerb && reach > kerb.distance + OVERHANG) { // cut back along the road, either side of the tree to it
      site.yaw = along + (hashPos(x, 2.6, z) < 0.5 ? Math.PI : 0);
      site.sx = Math.max(0.6, (kerb.distance + OVERHANG) / reach);
      site.scale *= Math.min(1, (kerb.distance + OVERHANG) / reach / site.sx);
    }
    const pit = pitAt(x, z, kerb, along, block);
    if (species === CLIPPED) {
      const hedge = !pit && kerb && hashPos(x, 5.2, z) < 0.6 && hasLength(x, z, kerb.edge, block);
      Object.assign(site, hedge ? { variant: HEDGE, yaw: along } : { variant: BALL });
    }
    sites.push(Object.assign(site, pit));
  }
  return sites;
}

// A number for a road's name, the same for all its pieces
const nameNumber = (name) => {
  let n = 0;
  for (let i = 0; i < (name || '').length; i++) n = (n * 31 + name.charCodeAt(i)) % 9973;
  return n;
};

// Room for a hedge along the kerb
const hasLength = (x, z, { dx, dz }, block) => [-HEDGE_REACH, HEDGE_REACH].every((v) =>
  blockAt(x + dx * v, z + dz * v) === block && !kerbs.nearest(x + dx * v, z + dz * v, 0.7));

/** The pit of a tree standing in paving, { pitRot, pitRound }, or null: square beside a kerb, round in a plaza */
function pitAt(x, z, kerb, along, block) {
  if (block.median || kerb?.distance < PIT + 0.1) return null;
  const pitRot = along ?? 0, r = PIT + 0.06, cs = Math.cos(pitRot) * r, sn = Math.sin(pitRot) * r;
  const near = kerb?.distance < PIT * 1.5; // else no corner can reach over a kerb
  const paved = [[cs + sn, cs - sn], [cs - sn, -sn - cs], [-cs - sn, sn - cs], [sn - cs, sn + cs]].every(([dx, dz]) =>
    PAVED.has(groundKindAt(x + dx, z + dz)) && (!near || blockAt(x + dx, z + dz) === block));
  return paved ? { pitRot, pitRound: !kerb || groundKindAt(x, z) === 'plaza' } : null;
}

export { placeTrees, PIT };
