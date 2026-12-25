import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, color, uv, attribute, positionLocal, normalLocal, abs, floor, fract, step, smoothstep, mix, max, length,
  fwidth, mod
} from 'three/tsl';
import { cityUniforms, signInk, boardColor, SHOP_NIGHT, shopNightFactor } from './tsl-materials.js';
import { AWNING_PROJECTION } from './building-details.js';
import { GOODS, SHOP_FRONT, SIGN_CELL } from './shop-signs.js';

// What sticks out of the shop fronts: canopies of corrugated steel or cloth over the sign boards, with lanterns and cloth
// hanging from some in the souq, the signs that project under them and the lights on the pavement. Each record
// (building-details.js addBuildingDetails) carries the shop it hangs on, so its signs, goods and hours agree with the
// front that the storefront material paints. They stream around the player like the other building details: begin(),
// add() per record, end().

const CANOPY_DROP = 0.34; // the sheet falls this far from the wall to its front edge
const HANG = { reach: 0.66, out: 0.66 }; // goods hung in front of the shop from under its sign board: how far down and out
const STEEL_COLORS = [0xa3a7a7, 0xb8bab6, 0x868b8d, 0xa3a7a7, 0x5d7f9c, 0x6d8c78, 0xc9c5b8, 0x93836f].map((c) => new THREE.Color(c));
const CLOTH_COLORS = [0x1d4f9e, 0x2a68b8, 0x17603f, 0x7d1f2b, 0xd6c7a2, 0xece5d3, 0x23808a, 0x1d4f9e].map((c) => new THREE.Color(c));
// Projecting signs, as wide as their lettering needs
const BLADE = { out: 0.32, height: 0.44, thickness: 0.09, least: 0.62, most: 1.05, below: 1.05 };

// Spotlights under the canopies and boards nearest the camera: fluorescent white, some warmer
const SPOT_POOL = 28;
const SPOT_INTENSITY = 46 * ((0.85 - 0.15) / 0.90);
const SPOT_MAX_DIST = 115;
const SPOT_COLORS = [0xeef4ff, 0xffe9c4, 0xe4efff, 0xfff3dc, 0xffd896].map((c) => new THREE.Color(c));

// A canopy with its top edge on the wall at the origin, sloping out over the pavement (x, in metres); z runs across the
// shop, -0.5..0.5, scaled per instance. `canopyPart`: 0 the sheet, 1 its front edge, 2 the ends, 3 goods hung along the
// front, 4 goods hung at right angles to it. `canopyDrop`: which lower corners the vertex shader lets down: x for the
// edge, y for the goods (1 their upper corners, 2 the lower ones), which lie flat for the canopies that have none.
function canopyGeometry() {
  const out = AWNING_PROJECTION, low = -CANOPY_DROP;
  const positions = [], uvs = [], parts = [], drops = [], indices = [];
  const quad = (corners, coords, part, drop = [[0, 0], [0, 0], [0, 0], [0, 0]]) => {
    const o = positions.length / 3;
    corners.forEach((p, i) => { positions.push(...p); uvs.push(...coords[i]); parts.push(part); drops.push(...drop[i]); });
    indices.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  const across = [[0, 0], [1, 0], [1, 1], [0, 1]], edge = [[0, 0], [0, 0], [1, 0], [1, 0]], goods = [[0, 1], [0, 1], [0, 2], [0, 2]];
  quad([[0, 0, -0.5], [0, 0, 0.5], [out, low, 0.5], [out, low, -0.5]], across, 0);
  quad([[out, low, -0.5], [out, low, 0.5], [out, low, 0.5], [out, low, -0.5]], across, 1, edge);
  for (const z of [-0.5, 0.5]) {
    const corners = [[0, 0, z], [out, low, z], [out, low, z], [0, low, z]];
    if (z < 0) quad(corners, across, 2, [[0, 0], [0, 0], [1, 0], [0, 0]]);
    else quad(corners.reverse(), [...across].reverse(), 2, [[0, 0], [1, 0], [0, 0], [0, 0]]);
  }
  const { out: rail } = HANG, along = [[-0.46, 0], [0.46, 0], [0.46, 1], [-0.46, 1]];
  quad([[rail, 0, -0.46], [rail, 0, 0.46], [rail, 0, 0.46], [rail, 0, -0.46]], along, 3, goods);
  for (const z of [-0.45, 0, 0.45]) {
    quad([[rail - 0.04, 0, z], [0.1, 0, z], [0.1, 0, z], [rail - 0.04, 0, z]], [[0, 0], [0.54, 0], [0.54, 1], [0, 1]], 4, goods);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('canopyPart', new THREE.Float32BufferAttribute(parts, 1));
  geometry.setAttribute('canopyDrop', new THREE.Float32BufferAttribute(drops, 2));
  geometry.setIndex(indices);
  // The lowered corners share their place with the upper ones here, so these faces need their normals told
  const normals = parts.flatMap((part, i) => part === 0 ? [CANOPY_DROP, out, 0] : part === 1 || part === 3 ? [1, 0, 0]
    : [0, 0, part === 4 || positions[i * 3 + 2] > 0 ? 1 : -1]);
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.normalizeNormals();
  return geometry;
}

// (both made once: all areas share them)
let _canopyMaterial = null;
let _bladeMaterial = null;

// Corrugated steel, weathered, or plain cloth with a soft edge; the goods under it are cut out of their quads
function canopyMaterial() {
  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  const tint = attribute('canopyColor', 'vec3');
  const style = attribute('canopyStyle', 'vec4'); // cloth rather than steel, goods (below), seed, width
  const part = attribute('canopyPart', 'float'), drop = attribute('canopyDrop', 'vec2');
  const cloth = style.x, seed = style.z, width = style.w;
  const hung = step(2.5, part);
  // Goods: GOODS + 1 and, as a fraction of 4 m, how far below the canopy they hang; 0 without
  const ware = floor(style.y), rail = fract(style.y).mul(4).add(drop.y.sub(1).mul(HANG.reach));
  material.positionNode = positionLocal.sub(vec3(0, drop.x.mul(mix(0.07, 0.24, cloth)).add(step(0.5, drop.y).mul(step(0.5, ware)).mul(rail)), 0));
  // Hanging goods in cells of 0.27 m: whether something is there (x), its hash (y), whether it is a lantern (z), its shading (w)
  const goods = Fn(() => {
    const u = mix(uv().x.mul(width), uv().x, step(3.5, part)), down = uv().y.mul(HANG.reach);
    const cell = u.div(0.27).add(200);
    const pick = fract(floor(cell).mul(0.61803).add(seed.mul(0.137)).add(part.mul(0.29)));
    const x = fract(cell).sub(0.5).mul(0.27);
    const lanterns = step(GOODS.lamps + 0.5, ware);
    const middle = fract(pick.mul(7.3)).mul(0.36).add(0.16), radius = fract(pick.mul(3.7)).mul(0.035).add(0.075);
    const lantern = max(step(length(vec2(x, down.sub(middle).mul(0.85))), radius), step(abs(x), 0.006).mul(step(down, middle)));
    // Shoulders first, then straight down
    const garment = step(abs(x), fract(pick.mul(5.9)).mul(0.03).add(0.095).min(down.mul(1.4).add(0.03)))
      .mul(step(down, fract(pick.mul(9.1)).mul(0.28).add(0.37))).mul(step(0.25, pick));
    // Folds down the cloth, and the colours of the glass
    const shade = mix(abs(fract(x.mul(16).add(pick)).sub(0.5)).mul(0.5).add(0.78), fract(x.mul(41)).mul(0.3).add(0.8), lanterns);
    return vec4(mix(garment, lantern, lanterns), pick, lanterns, shade);
  })().toVar();
  material.maskNode = hung.lessThan(0.5).or(goods.x.greaterThan(0.5));
  const wareColor = Fn(() => {
    const t = floor(fract(goods.y.mul(11.3)).mul(6));
    const at = (values) => values.reduce((acc, hex, i) => mix(acc, color(hex), step(i - 0.5, t)), color(values[0]));
    const cloths = at([0xb01c4b, 0xe0a020, 0x15707c, 0xefe5d5, 0x5a2a7a, 0x1d3e8c]);
    return mix(cloths, at([0xffb24a, 0xff6a3a, 0xffd98a, 0x57b0e8, 0xf4f0e0, 0x7fd06a]), goods.z).mul(goods.w);
  })().toVar();
  const surface = Fn(() => {
    const u = uv(), along = u.x.mul(width), sheet = step(part, 0.5);
    // Ridges every 12 cm run down the slope; they fade into their average before they get smaller than a pixel
    const ridge = along.div(0.12), fine = float(1).sub(smoothstep(0.25, 0.8, fwidth(ridge)));
    const wave = abs(fract(ridge).sub(0.5)).mul(2).sub(0.5).mul(fine).mul(sheet);
    const lap = step(fract(along.div(0.9)), 0.03).mul(fine).mul(sheet);
    const stain = smoothstep(0.35, 1, u.y).mul(fract(floor(along.div(0.24)).mul(0.61803).add(seed.mul(0.37)))).mul(sheet);
    const steel = mix(tint.mul(wave.mul(0.42).add(0.95)).mul(lap.mul(0.35).oneMinus()), color(0x7b5336), stain.mul(0.38));
    const fold = abs(fract(along.div(0.7).add(u.y.mul(0.15))).sub(0.5)).sub(0.25).mul(0.16);
    const canvas = tint.mul(fold.add(0.97)).mul(smoothstep(0.5, 1, u.y).mul(0.1).oneMinus());
    return mix(steel, canvas, cloth);
  })();
  material.colorNode = mix(surface, wareColor, hung);
  material.roughnessNode = mix(mix(0.5, 0.88, cloth), 0.8, hung);
  material.metalnessNode = cloth.oneMinus().mul(hung.oneMinus()).mul(0.45);
  // Lanterns are lit in the shade of the canopy, brighter in the evening
  material.emissiveNode = wareColor.mul(goods.z).mul(hung).mul(shopNightFactor().mul(1.5).add(0.35));
  return material;
}

// Light boxes with the shop's name on both faces, the right way round on each (BoxGeometry maps both z faces from
// outside), lit until the shop closes
function bladeMaterial() {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0 });
  const sign = attribute('bladeSign', 'vec4'); // number, board + 16 for a single line, the cell's share of width and height
  const closes = attribute('bladeCloses', 'float');
  const look = floor(sign.y.add(0.5)), single = step(15.5, look), board = mod(look, 16);
  const face = step(0.5, abs(normalLocal.z));
  const printed = Fn(() => {
    const at = uv().sub(0.5).div(sign.zw), u = at.x.add(0.5), v = float(0.5).sub(at.y);
    const ink = signInk(floor(sign.x.add(0.5)), u, v, vec2(u.dFdx(), u.dFdy()), vec2(v.dFdx(), v.dFdy()));
    const letters = mix(boardColor(board, 1), boardColor(board, 2), step(0.61, v).mul(single.oneMinus()));
    return mix(boardColor(board, 0), letters, ink);
  })().toVar();
  material.colorNode = mix(color(0xb4b7b8), printed, face);
  const shining = float(1).sub(smoothstep(closes.sub(0.03), closes.add(0.03), cityUniforms.uInteriorGlow));
  material.emissiveNode = printed.mul(face).mul(shining).mul(shopNightFactor()).mul(0.9);
  return material;
}

function flagRange(attribute, count) {
  if (!count) return;
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

// A record's outward normal and the middle of its top edge on the wall (records hold the centre of the footprint it
// shades)
const anchor = { nx: 0, nz: 0, x: 0, z: 0 };
function wallAnchor(a) {
  anchor.nx = Math.cos(a.ry);
  anchor.nz = -Math.sin(a.ry);
  anchor.x = a.x - anchor.nx * a.w / 2;
  anchor.z = a.z - anchor.nz * a.w / 2;
  return anchor;
}

/**
 * The pools of what sticks out from the shop fronts, for `maxAwnings` shops at a time. `spans`: how wide the letters of each
 * sign are (tsl-materials.js: makeAreaTextures). `spots`: the lights under the canopies, createStoreLights().
 */
export function createStorefrontDetails(group, { maxAwnings, spans, spots }) {
  const pool = (name, geometry, material, attributes) => {
    const buffers = Object.entries(attributes).map(([key, size]) => {
      // (static usage: see roof-details.js)
      const buffer = new THREE.InstancedBufferAttribute(new Float32Array(maxAwnings * size), size);
      geometry.setAttribute(key, buffer);
      return buffer;
    });
    const mesh = new THREE.InstancedMesh(geometry, material, maxAwnings);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    group.add(mesh);
    return { mesh, buffers };
  };
  const { mesh: canopies, buffers: [colors, styles] } =
    pool('ShopCanopies', canopyGeometry(), _canopyMaterial ??= canopyMaterial(), { canopyColor: 3, canopyStyle: 4 });
  canopies.castShadow = true;
  // Too small for their shadows to show
  const { mesh: blades, buffers: [bladeSigns, bladeHours] } =
    pool('ShopBladeSigns', new THREE.BoxGeometry(1, 1, 1), _bladeMaterial ??= bladeMaterial(), { bladeSign: 4, bladeCloses: 1 });
  const lightable = [], candidates = [];
  let lit = SPOT_POOL; // how many of them may shine

  const dummy = new THREE.Object3D();
  let count = 0, canopyCount = 0, bladeCount = 0;

  return {
    setLights(share) { lit = Math.round(SPOT_POOL * share); },
    begin() {
      count = canopyCount = bladeCount = 0;
      lightable.length = 0;
    },
    // Returns false once the pool is full. `nearby`: the shop may get one of the spotlights, while it is open
    add(a, nearby) {
      if (count++ >= maxAwnings) return false;
      const { nx, nz, x, z } = wallAnchor(a);
      dummy.rotation.set(0, a.ry, 0);
      if (a.canopy) {
        dummy.position.set(x, a.y, z);
        dummy.scale.set(1, 1, a.d);
        dummy.updateMatrix();
        canopies.setMatrixAt(canopyCount, dummy.matrix);
        const cloth = a.canopy === 'cloth', c = (cloth ? CLOTH_COLORS : STEEL_COLORS)[a.colorIdx % 8];
        colors.setXYZ(canopyCount, c.r, c.g, c.b);
        styles.setXYZW(canopyCount, cloth ? 1 : 0, a.hangs ? a.goods + 1 + (a.y - SHOP_FRONT.sill) / 4 : 0, a.seed, a.d);
        canopyCount++;
      }
      if (a.blade) {
        // At one end of the shop, below the canopy, sticking out from the sign board (along the wall: -nz, nx). As tall
        // as its letters when the name is long, else as wide as its letters.
        const aspect = SIGN_CELL.width / SIGN_CELL.height, room = BLADE.height * 0.88;
        const width = Math.min(BLADE.most, Math.max(BLADE.least, room * aspect * spans[a.sign] + 0.12));
        const cellH = Math.min(room, (width - 0.08) / (aspect * spans[a.sign]));
        const along = a.blade * (a.d / 2 - 0.05), out = BLADE.out + width / 2;
        dummy.position.set(x + nx * out - nz * along, a.y - BLADE.below, z + nz * out + nx * along);
        dummy.scale.set(width, BLADE.height, BLADE.thickness);
        dummy.updateMatrix();
        blades.setMatrixAt(bladeCount, dummy.matrix);
        bladeSigns.setXYZW(bladeCount, a.sign, a.board + (a.look & 256 ? 16 : 0), cellH * aspect / width, cellH / BLADE.height);
        bladeHours.setX(bladeCount, a.closes);
        bladeCount++;
      }
      if (nearby && a.closes) lightable.push(a);
      return true;
    },
    end() {
      canopies.count = canopyCount;
      blades.count = bladeCount;
      for (const buffer of [canopies.instanceMatrix, colors, styles]) flagRange(buffer, canopyCount);
      for (const buffer of [blades.instanceMatrix, bladeSigns, bladeHours]) flagRange(buffer, bladeCount);
    },
    // Lights the pavement in front of the open shops nearest to and ahead of the camera, after dusk only
    updateLights(camera) {
      const glow = cityUniforms.uInteriorGlow.value, level = THREE.MathUtils.smoothstep(glow, SHOP_NIGHT[0], SHOP_NIGHT[1]);
      candidates.length = 0;
      if (camera && level > 0.001) {
        const { x: camX, y: camY, z: camZ } = camera.position;
        const e = camera.matrixWorld.elements;
        const fwdLen = Math.hypot(e[8], e[10]) || 1;
        const fwdX = -e[8] / fwdLen, fwdZ = -e[10] / fwdLen;
        for (const a of lightable) {
          if (a.closes < glow) continue;
          const dx = a.x - camX, dy = a.y - camY, dz = a.z - camZ;
          const d2 = dx * dx + dz * dz + dy * dy;
          if (d2 > SPOT_MAX_DIST * SPOT_MAX_DIST) continue;
          const effDist = Math.sqrt(d2) + Math.max(0, 6.0 - (dx * fwdX + dz * fwdZ)) * 2.8;
          if (effDist < SPOT_MAX_DIST) candidates.push({ a, effDist });
        }
        candidates.sort((p, q) => p.effDist - q.effDist);
      }
      const cutoff = candidates.length > lit ? Math.min(SPOT_MAX_DIST, candidates[lit].effDist) : SPOT_MAX_DIST;
      spots.forEach((spot, i) => {
        if (i >= Math.min(lit, candidates.length)) {
          spot.intensity = 0;
          spot.position.set(0, -1000, 0);
          return;
        }
        const { a, effDist } = candidates[i];
        const { nx, nz, x, z } = wallAnchor(a);
        // In front of the sign board, aimed at the pavement
        const out = a.w * 0.7;
        spot.position.set(x + nx * out, a.y - CANOPY_DROP - 0.15, z + nz * out);
        spot.target.position.set(x + nx * 2.4, 0, z + nz * 2.4);
        spot.target.updateMatrixWorld();
        spot.color.copy(SPOT_COLORS[a.colorIdx % SPOT_COLORS.length]);
        spot.intensity = SPOT_INTENSITY * level * (1 - THREE.MathUtils.smoothstep(effDist, cutoff * 0.62, cutoff));
      });
    }
  };
}

/** The lights under the nearest canopies, there for good: a light more or less would change the shader of everything it could fall on */
export function createStoreLights(scene) {
  const lights = new THREE.Group();
  lights.name = 'StoreClusteredLights';
  scene.add(lights);
  return Array.from({ length: SPOT_POOL }, () => {
    const spot = new THREE.SpotLight(0xffd896, 0, 12.0, 0.84, 0.80, 1.30);
    spot.position.set(0, -1000, 0);
    spot.target.position.set(0, -1001, 0);
    lights.add(spot, spot.target);
    return spot;
  });
}
