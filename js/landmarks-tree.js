import * as THREE from 'three/webgpu';
import { KIND, Shapes, walk, lineColliders, boxCollider, showNear } from './south-materials.js';
import { look } from './marassi-shapes.js';
import { TREE, treeHeight } from './south-map.js';
import { foliage } from './trees.js';
import { SHOP_NIGHT, cityUniforms } from './tsl-materials.js';
import { mulberry32 } from './random.js';

// The Tree of Life in the desert south of the hill Jebel Dukhan: a mesquite (Prosopis) some 400 years old and 9.75 m tall,
// alone on its mound, off the middle of the round wall that keeps cars away from it. Place, wall and gates come from the
// map (js/south-map.js), the height from the published figure; its habit, from what is generally known of it: several
// heavy stems that lean apart from the ground up, limbs that sag to the sand and rise again, a crown wider than high.
//
// Leaves and bark are drawn with the material of the street trees (js/trees.js), so they cost no further shader.

const FAR = 2600; // m
const HEIGHT = 9.75;
const V3 = THREE.Vector3;
const plain = (hex, flood = 0.2) => look(hex, KIND.plain, 0, flood);
const LOOKS = {
  sand: look(0xcdb88f, KIND.soil, 0.85, 0.07),
  path: look(0xb9ab90, KIND.soil, 0.35, 0.1),
  wall: plain(0xd3c4a2, 0.2),
  cap: plain(0xe0d5bb, 0.2),
  low: plain(0xb9a581, 0.3),
  post: plain(0x5f574b, 0.1),
  lamp: look(0xffdda6, KIND.lamp, 2.4)
};

// ---------------------------------------------------------------------------------------------------------------------
// The tree: a skeleton of stems, limbs, branches and twigs, tubes for the wood and cards for the leaves
// ---------------------------------------------------------------------------------------------------------------------

// The spray of leaves in the atlas of js/trees.js that belongs to the ghaf, a tree of the same kind
const SPRAY = { x: 256, y: 512, size: 256, gutter: 8, atlas: 1024, metres: 1.1 };
const BARK = 0, LEAF = 1;

class TreeShape {
  constructor(seed) {
    this.random = mulberry32(seed);
    this.position = [];
    this.normal = [];
    this.uv = [];
    this.tree = [];
    this.index = [];
  }

  between(a, b) { return a + (b - a) * this.random(); }

  /**
   * A limb from p along d: every step it turns towards `aim` (a direction) by `turn` and wanders a little. Returns its
   * points [{ p, d, r }].
   */
  grow(p, d, length, r0, r1, steps, { aim = null, turn = 0, wander = 0.12, floor = null } = {}) {
    const out = [{ p: p.clone(), d: d.clone().normalize(), r: r0 }], at = p.clone(), way = d.clone().normalize();
    for (let i = 1; i <= steps; i++) {
      if (aim) way.addScaledVector(typeof aim === 'function' ? aim(i / steps) : aim, turn);
      way.x += this.between(-wander, wander);
      way.y += this.between(-wander, wander) * 0.7;
      way.z += this.between(-wander, wander);
      if (floor !== null && at.y < floor && way.y < 0) way.y *= 0.2;
      way.normalize();
      at.addScaledVector(way, length / steps);
      out.push({ p: at.clone(), d: way.clone(), r: r0 + (r1 - r0) * (i / steps) ** 0.8 });
    }
    return out;
  }

  // The wood of a limb: gnarled, thicker where it starts
  wood(limb, sides, level) {
    const base = this.position.length / 3, u = new V3(), v = new V3();
    let along = 0;
    limb.forEach(({ p, d, r }, i) => {
      if (i) along += p.distanceTo(limb[i - 1].p);
      if (!i) u.set(d.y, d.z, d.x).cross(d).normalize();
      else u.addScaledVector(d, -u.dot(d)).normalize();
      v.crossVectors(d, u);
      for (let k = 0; k <= sides; k++) {
        const a = k / sides * Math.PI * 2, bulge = level < 2 ? 1 + 0.16 * Math.sin(a * 3 + along * 1.3) + 0.09 * Math.sin(a * 5 - along * 2.1) : 1;
        const c = Math.cos(a), s = Math.sin(a), nx = u.x * c + v.x * s, ny = u.y * c + v.y * s, nz = u.z * c + v.z * s;
        this.position.push(p.x + nx * r * bulge, p.y + ny * r * bulge, p.z + nz * r * bulge);
        this.normal.push(nx, ny, nz);
        this.uv.push(k / sides * Math.PI * 2 * Math.max(limb[0].r, 0.03), along);
        this.tree.push(BARK, Math.min(1, 0.62 + 0.2 * r + (p.y < 1.2 ? 0.16 : 0)), Math.min(1, level * 0.22), 0);
      }
    });
    for (let i = 0; i + 1 < limb.length; i++) {
      for (let k = 0; k < sides; k++) {
        const a = base + i * (sides + 1) + k, c = a + sides + 1;
        this.index.push(a, a + 1, c, a + 1, c + 1, c);
      }
    }
  }

  // A spray of leaves on a square card, its foot at p, pointing along `up`
  spray(p, up, size, crown) {
    const face = new V3(p.x - crown.x + this.between(-3, 3), p.y - crown.y + 3 + this.between(-3, 3),
      p.z - crown.z + this.between(-3, 3)).normalize();
    face.addScaledVector(up, -face.dot(up)).normalize();
    const side = new V3().crossVectors(up, face), base = this.position.length / 3, mirror = this.random() < 0.5 ? -1 : 1,
      dice = this.random();
    for (const [s, t] of [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]]) {
      const x = p.x + side.x * s * size + up.x * t * size, y = p.y + side.y * s * size + up.y * t * size,
        z = p.z + side.z * s * size + up.z * t * size;
      // Lit like the crown it belongs to: round, darker inside
      const n = new V3((x - crown.x) / crown.rx, (y - crown.y) / crown.ry, (z - crown.z) / crown.rx), deep = n.length();
      n.normalize();
      n.y += 0.3;
      n.multiplyScalar(0.75).addScaledVector(face, face.dot(n) < 0 ? -0.25 : 0.25).normalize();
      this.position.push(x, y, z);
      this.normal.push(n.x, n.y, n.z);
      const { atlas, gutter: g, size: w } = SPRAY;
      this.uv.push((SPRAY.x + g + (0.5 + s * mirror) * (w - 2 * g)) / atlas, (SPRAY.y + w - g - t * (w - 2 * g)) / atlas);
      this.tree.push(LEAF, Math.min(1, 0.3 + 0.62 * Math.max(0, deep - 0.25)), 0.55 + 0.4 * t, dice);
    }
    this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aTree', new THREE.Float32BufferAttribute(this.tree, 4));
    g.setIndex(this.position.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.index,
      1) : new THREE.Uint16BufferAttribute(this.index, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** The tree in its own metres, standing at the origin: { geometry, stems: [[x, z, r]] to run into */
function treeOfLife() {
  const t = new TreeShape(4007), up = new V3(0, 1, 0), stems = [], limbs = [];
  // [bearing, lean from upright, length, radius]: the stems part at the ground, two of them nearly lying down
  const HABIT = [[2.0, 0.09, 6.9, 0.5], [0.35, 0.36, 6.2, 0.5], [1.55, 0.72, 6.8, 0.44], [2.55, 1.12, 7.6, 0.38], [3.7,
    0.5, 6.6, 0.48], [4.7, 0.95, 7.2, 0.4], [5.65, 0.62, 6.4, 0.42]];
  for (const [bearing, lean, length, r] of HABIT) {
    const out = new V3(Math.cos(bearing), 0, Math.sin(bearing)),
      d = out.clone().multiplyScalar(Math.sin(lean)).addScaledVector(up, Math.cos(lean));
    const foot = out.clone().multiplyScalar(lean > 0.2 ? 0.62 : 0.1).setY(-0.35);
    // Out first, then up to the light
    const stem = t.grow(foot, d, length, r, r * 0.42, 9, { aim: (s) => (s < 0.45 ? out : up), turn: 0.13, wander: 0.13,
      floor: 0.7 });
    stem[0].r *= 1.45;
    t.wood(stem, 9, 0);
    limbs.push({ stem, out, bearing });
    stems.push([foot.x + d.x * 0.6, foot.z + d.z * 0.6, r + 0.1]);
  }
  const crown = { x: 0, y: 4.9, z: 0, rx: 9.2, ry: 4.7 }, twigs = [];
  for (const { stem, out, bearing } of limbs) {
    for (let k = 0; k < 8; k++) {
      const from = stem[2 + Math.round(k * 7 / 7)], turn = bearing + (k % 2 ? 1 : -1) * t.between(0.35, 1.25);
      const side = new V3(Math.cos(turn), t.between(-0.05, 0.75), Math.sin(turn)).addScaledVector(from.d, 0.35);
      const reach = t.between(3.1, 4.9) * (k > 5 ? 0.8 : 1);
      // The outer limbs arch over and hang towards the sand
      const limb = t.grow(from.p, side, reach, from.r * 0.62, 0.045, 7,
        { aim: (s) => (s < 0.5 ? up : new V3(out.x, -0.9, out.z)), turn: 0.13, wander: 0.2, floor: 0.9 });
      t.wood(limb, 6, 1);
      for (let j = 0; j < 7; j++) {
        const at = limb[1 + (j % 7)], b = t.between(0, Math.PI * 2), dir = new V3(Math.cos(b), t.between(-0.15, 0.95),
          Math.sin(b)).addScaledVector(at.d, 0.6);
        const branch = t.grow(at.p, dir, t.between(1.3, 2.4), Math.max(0.03, at.r * 0.55), 0.014, 4,
          { aim: new V3(0, -1, 0), turn: 0.09, wander: 0.24, floor: 0.7 });
        t.wood(branch, 3, 2);
        twigs.push(branch);
      }
    }
  }
  // To its height
  let top = -Infinity;
  for (const branch of twigs) for (const { p } of branch) top = Math.max(top, p.y);
  for (const branch of twigs) {
    for (let k = 0; k < 9; k++) {
      const { p, d } = branch[1 + (k % 4)], away = new V3(p.x, (p.y - 3) * 0.7, p.z).normalize();
      const way = d.clone().multiplyScalar(0.6).addScaledVector(away, 0.55).add(new V3(t.between(-0.6, 0.6),
        t.between(-0.55, 0.35), t.between(-0.6, 0.6))).normalize();
      t.spray(p, way, SPRAY.metres * t.between(0.8, 1.25), crown);
    }
  }
  const scale = (HEIGHT - 0.3) / top;
  for (let i = 1; i < t.position.length; i += 3) t.position[i] *= scale;
  return { geometry: t.geometry(), stems, wood: limbs.map(({ stem }) => stem.map(({ p, r }) => ({ p: [p.x, p.y * scale,
    p.z], r }))) };
}

/**
 * The stems as the lights in the sand show them at night. The street trees' material knows no such light, so stems of the
 * shared material stand over the dark ones then; the leaves get a brighter tint (update() below).
 */
function litTree(f, { wood }, x, y, z) {
  const reach = (px, py, pz) => Math.max(0, 1 - Math.hypot(px, py * 0.75, pz) / 10.5);
  f.casting = false;
  for (const stem of wood) {
    const points = stem.slice(0, 8).map(({ p }) => [x + p[0], y + p[1], z + p[2]]), radii = stem.slice(0,
      8).map(({ r }) => r * 1.3 + 0.02);
    for (let i = 0; i + 1 < points.length; i++) {
      f.tube([points[i], points[i + 1]], [radii[i], radii[i + 1]], plain(0x8a6f52, 0.12 + 0.5 * reach(...stem[i].p)), 7);
    }
  }
  f.casting = true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The mound, the walls and the ways to it
// ---------------------------------------------------------------------------------------------------------------------
function layMound(f) {
  const { x, z, centre, radius } = TREE, sides = 72, rings = [0, 2, 5, 9, 13, 18, 23, 28, 34, 40, 46, 52, 58, 64, 70];
  f.casting = false;
  const at = (far, k) => {
    // (as far as the wall)
    const a = k / sides * Math.PI * 2, cx = x - centre.x, cz = z - centre.z, b = Math.cos(a) * cx + Math.sin(a) * cz;
    const r = Math.min(far, Math.sqrt(b * b - cx * cx - cz * cz + (radius - 0.1) ** 2) - b), px = x + Math.cos(a) * r,
      pz = z + Math.sin(a) * r;
    return [px, treeHeight(px, pz) ?? TREE.ground, pz];
  };
  const lean = ([px, , pz]) => {
    const e = 0.7, h = (a, b) => treeHeight(a, b) ?? TREE.ground, dx = (h(px + e, pz) - h(px - e, pz)) / (2 * e),
      dz = (h(px, pz + e) - h(px, pz - e)) / (2 * e), l = Math.hypot(dx, dz, 1);
    return [-dx / l, 1 / l, -dz / l];
  };
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < sides; k++) {
      const c = [at(rings[i], k), at(rings[i], k + 1), at(rings[i + 1], k + 1), at(rings[i + 1], k)];
      const corners = i ? c : [c[0], c[2], c[3]];
      f.round(corners, corners.map(lean), LOOKS.sand);
    }
  }
  // The level sand between the mound and the wall, just under the mound's edge
  const circle = (r, y) => Array.from({ length: sides }, (_, k) => ({ x: centre.x + Math.cos(k / sides * Math.PI * 2) * r,
    z: centre.z + Math.sin(k / sides * Math.PI * 2) * r, y }));
  f.ground(circle(radius), TREE.ground - 0.012, LOOKS.sand);
  // The way along the wall, and the one up to the tree
  const band = walk(circle(radius - 3.4), true);
  f.sweep(band, [[-1.6, TREE.ground + 0.012], [1.6, TREE.ground + 0.012]], LOOKS.path, { closed: true, flip: false });
  const gate = { x: centre.x + Math.cos(TREE.gates[2]) * (radius - 2),
    z: centre.z + Math.sin(TREE.gates[2]) * (radius - 2) };
  const way = walk(Array.from({ length: 24 }, (_, i) => {
    const t = i / 23, bow = Math.sin(t * Math.PI) * 5, dx = x - gate.x, dz = z - gate.z, l = Math.hypot(dx, dz),
      stop = (l - 12.5) / l;
    return { x: gate.x + dx * t * stop - dz / l * bow, z: gate.z + dz * t * stop + dx / l * bow };
  }));
  for (let i = 0; i + 1 < way.length; i++) {
    const [a, b] = [way[i], way[i + 1]], pt = (p, d) => { const px = p.x + p.nx * d, pz = p.z + p.nz * d;
      return [px, (treeHeight(px, pz) ?? TREE.ground) + 0.045, pz]; };
    const corners = [pt(a, -1.3), pt(b, -1.3), pt(b, 0), pt(a, 0)], other = [pt(a, 0), pt(b, 0), pt(b, 1.3), pt(a, 1.3)];
    for (const c of [corners, other]) f.round(c, c.map(lean), LOOKS.path);
  }
  f.casting = true;
  return way;
}

const angleIn = (a, gates, half) => gates.some((g) => Math.abs(((a - g) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI) < half);

function raiseWalls(f, colliders) {
  // Round the site: 2.2 m of pale render with gates where ways lead in
  const { centre, radius, gates } = TREE, sides = 120;
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      const line = walk(run);
      f.sweep(line, [[-0.22, 0], [-0.2, 2.2], [0.2, 2.2], [0.22, 0]], LOOKS.wall);
      f.sweep(line, [[-0.27, 2.2], [-0.27, 2.32], [0.27, 2.32], [0.27, 2.2]], LOOKS.cap);
      for (const p of [run[0], run[run.length - 1]]) {
        f.box(p.x, p.z, Math.atan2(p.z - centre.z, p.x - centre.x), 0.45, 0.45, 0, 2.7, LOOKS.cap);
      }
      colliders.push(...lineColliders(run.filter((_, i) => i % 2 === 0 || i === run.length - 1), 0.25, 0, 2.3));
    }
    run = [];
  };
  const first = Math.round((gates[0] + 0.1) / (Math.PI * 2) * sides);
  for (let k = 0; k <= sides; k++) {
    const a = (first + k) / sides * Math.PI * 2;
    if (angleIn(a, gates, 0.026)) flush();
    else run.push({ x: centre.x + Math.cos(a) * radius, z: centre.z + Math.sin(a) * radius });
  }
  flush();

  // Round the tree itself: a low wall of rough stone, 0.7 m, a step to sit on, open towards the way
  const { x, z } = TREE, open = Math.atan2(centre.z + Math.sin(gates[2]) * radius - z,
    centre.x + Math.cos(gates[2]) * radius - x), low = [];
  for (let k = 0; k <= 48; k++) {
    const a = open + 0.16 + k / 48 * (Math.PI * 2 - 0.32);
    low.push({ x: x + Math.cos(a) * 12, z: z + Math.sin(a) * 12 });
  }
  const line = walk(low), lift = (i) => treeHeight(line[i].x, line[i].z);
  f.sweep(line, [[-0.24, -0.3], [-0.2, 0.68], [0.2, 0.68], [0.24, -0.3]], LOOKS.low, { lift });
  const y = treeHeight(x + 12, z);
  colliders.push(...lineColliders(low.filter((_, i) => i % 3 === 0), 0.24, y - 1, y + 0.75));
}

// Small lamps along the way and lights in the sand that shine up into the crown
function lights(f, way) {
  f.casting = false;
  way.forEach((p, i) => {
    if (i % 4 !== 2) return;
    const px = p.x + p.nx * 1.9, pz = p.z + p.nz * 1.9, y = treeHeight(px, pz) ?? TREE.ground;
    f.bar([px, y, pz], [px, y + 0.8, pz], 0.06, LOOKS.post);
    f.box(px, pz, 0, 0.09, 0.09, y + 0.8, y + 0.95, LOOKS.lamp);
  });
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2 + 0.2, px = TREE.x + Math.cos(a) * 7.6, pz = TREE.z + Math.sin(a) * 7.6,
      y = treeHeight(px, pz);
    f.box(px, pz, a, 0.16, 0.16, y - 0.05, y + 0.12, LOOKS.post, { top: LOOKS.lamp });
  }
  f.casting = true;
}

/** Builds the tree and its surroundings; the colliders have the shape of js/buildings.js */
function buildTreeOfLife(scene) {
  const { x, z } = TREE, group = new THREE.Group(), colliders = [], ground = new Shapes(x, z), walls = new Shapes(x, z);
  group.name = 'TreeOfLife';
  group.position.set(x, 0, z);
  const way = layMound(ground);
  raiseWalls(walls, colliders);
  lights(walls, way);

  const shape = treeOfLife(), { geometry, stems } = shape, foot = treeHeight(x, z), lit = new Shapes(x, z);
  litTree(lit, shape, x, foot - 0.05, z);
  // (an instance: the street trees' material takes a tree's place, tint and kind from the attributes of instances)
  const tree = new THREE.InstancedMesh(geometry, foliage().material, 1), day = new THREE.Color(0x6f7a4d),
    night = new THREE.Color(0x8c9350).multiplyScalar(5);
  tree.setMatrixAt(0, new THREE.Matrix4().setPosition(0, foot - 0.05, 0));
  const tint = new THREE.InstancedBufferAttribute(new Float32Array([...day.toArray(), 4.37]), 4);
  geometry.setAttribute('aTreeData', tint);
  tree.name = 'TreeOfLifeTree';
  tree.castShadow = tree.receiveShadow = true;
  for (const [sx, sz, r] of stems) colliders.push(boxCollider(x + sx, z + sz, 0, r, r, foot - 1, foot + 2.4));

  const parts = { ground: ground.mesh('TreeOfLifeGround', { shadow: false }), walls: walls.mesh('TreeOfLifeWalls'),
    lit: lit.mesh('TreeOfLifeLit', { shadow: false }) };
  group.add(...Object.values(parts), tree);
  scene.add(group);
  const show = showNear(group, FAR);
  parts.lit.userData.ownVisibility = true; // (js/scene-culling.js)
  let lamps = false;
  return {
    group,
    colliders,
    surfaces: [{ height: treeHeight, reach: () => 0 }],
    update(_elapsed, camera) {
      show(camera);
      const dark = cityUniforms.uInteriorGlow.value > SHOP_NIGHT[0] + 0.2;
      parts.lit.visible = dark;
      if (dark === lamps) return;
      lamps = dark;
      (dark ? night : day).toArray(tint.array);
      tint.needsUpdate = true;
    }
  };
}

export { buildTreeOfLife };
