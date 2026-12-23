import { SIDEWALK_HEIGHT, blockAt, groundKindAt } from './city-config.js';
import { MAIN_RANK, kerbs, roadNear } from './street-placements.js';
import { hashPos } from './random.js';

const LONDON_PLANE = 0, HONEY_LOCUST = 1; // the smaller, rounder ones of TREE_SPECIES in trees.js

// What grows where: shares of the species, the range of sizes (1 = a mature park tree, about 12 m tall), how far the
// crowns are drawn in across the road and the draw distance tier (trees.js). Another species, such as the date palm,
// goes into TREE_SPECIES and gets its share here.
const PLANTING = {
  median: { mix: [[LONDON_PLANE, 0.6], [HONEY_LOCUST, 0.4]], size: [0.46, 0.56], across: 0.82, tier: 1 },
  kerb: { mix: [[LONDON_PLANE, 0.6], [HONEY_LOCUST, 0.4]], size: [0.48, 0.64], across: 0.82, tier: 1 },
  lawn: { mix: [[LONDON_PLANE, 0.5], [HONEY_LOCUST, 0.5]], size: [0.52, 0.8], across: 1, tier: 0 }
};
const KERB_STRIP = 3; // m from the kerb: nearer trees line the road
const MIN_KERB = 0.5;
const PIT = { across: 0.85, along: 1.3 }; // half extents of a tree pit

function pick(mix, r) {
  for (const [species, share] of mix) if ((r -= share) < 0) return species;
  return mix[mix.length - 1][0];
}

/**
 * Trees at the mapped `points` (flat x, z), sized for where they stand: on a median, along a kerb or on a lawn.
 * `isClear(x, z)`: is the place free of street furniture? Returns the sites for createTreeField(); those with a pit in
 * the paving, on built-up blocks along the main roads, have pitRot, its turn about y.
 */
function placeTrees(points, isClear) {
  const sites = [];
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i], z = points[i + 1], block = blockAt(x, z);
    if (!block || !isClear(x, z)) continue;
    const kerb = kerbs.nearest(x, z, KERB_STRIP);
    if (kerb && kerb.distance < MIN_KERB) continue;
    const { mix, size, across, tier } = PLANTING[block.median ? 'median' : kerb ? 'kerb' : 'lawn'];
    const site = {
      x, y: SIDEWALK_HEIGHT, z, species: pick(mix, hashPos(x, 4.4, z)), tier,
      scale: size[0] + (size[1] - size[0]) * hashPos(x, 6.1, z)
    };
    if (kerb) {
      const { edge } = kerb;
      Object.assign(site, { yaw: Math.atan2(edge.dx, edge.dz), sx: across });
      if (hasPit(x, z, kerb, block)) site.pitRot = site.yaw;
    }
    sites.push(site);
  }
  return sites;
}

// Paving behind the tree, a main road in front of it and room for the whole pit on the sidewalk
function hasPit(x, z, { edge, x: kx, z: kz }, block) {
  if (block.median || !['paved', 'plaza'].includes(groundKindAt(kx + edge.nx * 3.2, kz + edge.nz * 3.2))) return false;
  const road = roadNear(kx, kz);
  if (!road || road.distance > 1.5 || road.road.rank > MAIN_RANK) return false;
  return [-PIT.across, PIT.across].every((u) => [-PIT.along, PIT.along].every((v) =>
    blockAt(x + u * edge.nx + v * edge.dx, z + u * edge.nz + v * edge.dz) === block));
}

export { placeTrees, PIT };
