import * as THREE from 'three/webgpu';
import { attribute, clamp, color, float, fract, fwidth, max, mix, uv } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { filteredPulse, transparentEffectMRT } from './tsl-materials.js';

// Models of what stands on the streets: lamps and furniture (street-details.js) and the pieces the signals and signs are
// put together from (traffic-signals.js, street-signs.js). All stand on y = 0 and face +z. Their colours are per vertex,
// with the share of bare metal in the alpha, so that everything here shares one material (createStreetMaterial).

const STEEL = 0x8d9194; // galvanised
const PALE_STEEL = 0xa9aaa4; // weathered
const CONCRETE = 0xb8b0a0;

const tint = new THREE.Color();

/** Gives `geometry` one colour, `metal` (0..1) of it bare metal; drops its uv */
function colored(geometry, hex, metal = 0) {
  tint.set(hex);
  const values = new Uint8Array(geometry.attributes.position.count * 4);
  const rgba = [tint.r, tint.g, tint.b, metal].map((v) => Math.round(v * 255));
  for (let i = 0; i < values.length; i += 4) values.set(rgba, i);
  geometry.setAttribute('color', new THREE.BufferAttribute(values, 4, true));
  geometry.deleteAttribute('uv');
  return geometry;
}

const box = (width, height, depth, x, y, z, color, metal = 0) =>
  colored(new THREE.BoxGeometry(width, height, depth).translate(x, y, z), color, metal);
/** A tube from its foot at (x, y, z) up */
const tube = (top, bottom, height, x, y, z, color, metal = 0, segments = 8, open = false) =>
  colored(new THREE.CylinderGeometry(top, bottom, height, segments, 1, open).translate(x, y + height / 2, z), color, metal);
/** A tube from point a to point b */
function beam(a, b, ra, rb, color, metal = 0, segments = 6) {
  const from = new THREE.Vector3(...a), along = new THREE.Vector3(...b).sub(from), length = along.length();
  const geometry = new THREE.CylinderGeometry(rb, ra, length, segments, 1, true).translate(0, length / 2, 0);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.divideScalar(length)));
  return colored(geometry.translate(...a), color, metal);
}
/** A flat outline [[x, y], ...] at z, facing +z (or -z) */
function plate(outline, z, color, back = false) {
  const geometry = new THREE.ShapeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))));
  if (back) geometry.rotateY(Math.PI);
  return colored(geometry.translate(0, 0, z), color);
}
/** The corners of a regular polygon, or of a circle */
const ngon = (n, r, turn = 0) => Array.from({ length: n }, (_, i) => {
  const a = turn + (i / n) * Math.PI * 2;
  return [Math.cos(a) * r, Math.sin(a) * r];
});

function merged(geometries) {
  const result = mergeGeometries(geometries);
  for (const geometry of geometries) geometry.dispose();
  return result;
}

/** What casts a prop's shadow: plain boxes [width, height, depth, x, y, z] in its place, positions only */
const shadowOf = (boxes) => merged(boxes.map(([width, height, depth, x, y, z]) => {
  const geometry = new THREE.BoxGeometry(width, height, depth).translate(x, y, z);
  geometry.deleteAttribute('normal');
  geometry.deleteAttribute('uv');
  return geometry;
}));

// (these are made once: all areas share them)
let _streetMaterial = null;
let _railingMaterial = null;

/** What the props are made of: their vertex colours, dull, or galvanised where the alpha says metal */
function createStreetMaterial() {
  if (_streetMaterial) return _streetMaterial;
  const material = new THREE.MeshStandardNodeMaterial();
  const paint = attribute('color', 'vec4');
  material.colorNode = paint.rgb;
  material.metalnessNode = paint.a.mul(0.45);
  material.roughnessNode = mix(0.7, 0.5, paint.a);
  return (_streetMaterial = material);
}

/**
 * Collects props, many of a kind and few of others, and merges those of each `cell` metre square into one mesh, so that
 * all kinds together cost one draw call there. Their geometries share the same attributes; `add` copies them, turned by
 * `yaw`, and may be given a simpler one to cast the shadow with.
 */
function createPropChunks(name, material, { cell = 320, cullDistance = 400, castShadow = true } = {}) {
  const cells = new Map();
  function gather(list, attributes) {
    let count = 0, indices = 0;
    for (const { geometry } of list) {
      count += geometry.attributes.position.count;
      indices += geometry.index.count;
    }
    const out = new THREE.BufferGeometry(), first = list[0].geometry.attributes;
    const arrays = attributes.map((key) => {
      if (key === 'normal') return new Int8Array(count * 4); // in four bytes instead of twelve
      return new first[key].array.constructor(count * first[key].itemSize);
    });
    const index = count > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
    let at = 0, next = 0;
    for (const { geometry, x, y, z, yaw } of list) {
      const cs = Math.cos(yaw), sn = Math.sin(yaw), n = geometry.attributes.position.count;
      attributes.forEach((key, k) => {
        const { array, itemSize } = geometry.attributes[key], to = arrays[k];
        if (key === 'position') {
          for (let i = 0; i < n; i++) {
            const px = array[i * 3], pz = array[i * 3 + 2], o = (at + i) * 3;
            to[o] = x + px * cs + pz * sn;
            to[o + 1] = y + array[i * 3 + 1];
            to[o + 2] = z - px * sn + pz * cs;
          }
        } else if (key === 'normal') {
          for (let i = 0; i < n; i++) {
            const nx = array[i * 3], nz = array[i * 3 + 2], o = (at + i) * 4;
            to[o] = Math.round((nx * cs + nz * sn) * 127);
            to[o + 1] = Math.round(array[i * 3 + 1] * 127);
            to[o + 2] = Math.round((nz * cs - nx * sn) * 127);
          }
        } else to.set(array, at * itemSize);
      });
      const { array } = geometry.index;
      for (let i = 0; i < array.length; i++) index[next++] = array[i] + at;
      at += n;
    }
    attributes.forEach((key, k) => out.setAttribute(key, key === 'normal'
      ? new THREE.BufferAttribute(arrays[k], 4, true)
      : new THREE.BufferAttribute(arrays[k], first[key].itemSize, first[key].normalized)));
    out.setIndex(new THREE.BufferAttribute(index, 1));
    out.computeBoundingSphere();
    return out;
  }
  return {
    add(geometry, x, y, z, yaw = 0, shadow = geometry) {
      const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
      if (!cells.has(key)) cells.set(key, { parts: [], shadows: [] });
      const { parts, shadows } = cells.get(key);
      parts.push({ geometry, x, y, z, yaw });
      if (shadow) shadows.push({ geometry: shadow, x, y, z, yaw });
    },
    /** Adds the meshes to `parent`, in slices (js/slices.js) */
    * build(parent) {
      let first = null;
      for (const { parts, shadows } of cells.values()) {
        const mesh = new THREE.Mesh(gather(parts, Object.keys(parts[0].geometry.attributes)), material);
        mesh.name = name;
        mesh.receiveShadow = !material.isMeshBasicNodeMaterial;
        mesh.userData.cullDistance = cullDistance;
        // Casts through a stand-in merged with those of the buildings (scene-culling.js)
        if (castShadow && shadows.length) {
          mesh.castShadow = true;
          mesh.userData.shadowStandIn = gather(shadows, ['position']);
        }
        if (first) mesh.userData.sharesPipelineWith = first;
        else first = mesh;
        parent.add(mesh);
        yield;
      }
      cells.clear();
    }
  };
}

const RAILING = { length: 2, height: 1.12 }; // m, a panel (street-placements.js lays them 2 m apart)

/** A panel of railing along x: flat, drawn by createRailingMaterial; uv in metres */
function createRailingPanel() {
  const { length, height } = RAILING, geometry = new THREE.PlaneGeometry(length, height).translate(0, height / 2, 0);
  const at = geometry.attributes.uv;
  for (let i = 0; i < at.count; i++) at.setXY(i, at.getX(i) * length, at.getY(i) * height);
  return geometry;
}

/**
 * Green iron railings as along Manama's highways: bars that end in a row of interlaced pointed arches, over a band of
 * smaller ones between two rails, and a post at every panel's end. As opaque as the share of each pixel the iron covers,
 * so that they turn into a veil with distance rather than shimmer.
 */
function createRailingMaterial() {
  if (_railingMaterial) return _railingMaterial;
  const material = new THREE.MeshStandardNodeMaterial({
    metalness: 0, roughness: 0.6, side: THREE.DoubleSide, transparent: true, depthWrite: false
  });
  material.mrtNode = transparentEffectMRT; // SSR & AO keep seeing what is behind
  const BARS = 0.115, ARCH = BARS * 2, WIRE = 0.021, BAND = [0.6, 0.72];
  const x = uv().x, y = uv().y, wide = fwidth(uv()).max(0.0001);
  // Uprights at phase `at` of a period, `width` metres thick
  const wires = (at, period, width) => {
    const half = width / period / 2;
    return filteredPulse(fract(x.div(period).add(at)), 0.5 - half, 0.5 + half, wide.x.div(period));
  };
  const across = (from, to) => clamp(y.sub(from).div(wide.y).add(0.5), 0, 1).mul(clamp(float(to).sub(y).div(wide.y).add(0.5), 0, 1));
  // Two rows of pointed arches, half an arch apart: at height t (0..1) their sides stand (1 - t²) of an arch apart
  const rise = clamp(y.sub(BAND[1]).div(RAILING.height - 0.03 - BAND[1]), 0, 1), lean = rise.mul(rise).oneMinus().mul(0.5);
  const arches = clamp(wires(lean, ARCH, WIRE).add(wires(lean.negate(), ARCH, WIRE)), 0, 1);
  const lower = wires(0.5, BARS, WIRE).mul(across(0.05, BAND[0]));
  const upper = arches.mul(across(BAND[1], RAILING.height - 0.03));
  const band = wires(0.5, BARS / 2, WIRE).mul(across(...BAND));
  const rails = [0.05, ...BAND].map((h) => across(h - 0.014, h + 0.014)).reduce((a, b) => max(a, b));
  const posts = wires(0.5, RAILING.length, 0.08); // (half of one at either end)
  material.colorNode = color(0x37503f);
  material.opacityNode = max(max(max(lower, upper), max(band, rails)), posts);
  return (_railingMaterial = material);
}

// ---------------------------------------------------------------------------------------------------------------------
// Street lamps: tall slim galvanised columns, their arms along +x (and -x)
// ---------------------------------------------------------------------------------------------------------------------
const LAMP_HEAD = { length: 0.62, lens: 0.44 };

/** A luminaire with its near end at (x, y), pointing along +x or, turned by `yaw`, elsewhere */
function lampHead(x, y, yaw = 0) {
  const { length } = LAMP_HEAD, body = new THREE.BoxGeometry(length, 0.13, 0.26), p = body.attributes.position;
  // flat and rounded off towards the top and the tip
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0) p.setXYZ(i, p.getX(i) * 0.86, p.getY(i), p.getZ(i) * 0.62);
    if (p.getX(i) > 0) p.setZ(i, p.getZ(i) * 0.82);
  }
  body.computeVertexNormals();
  return colored(body.translate(x + length / 2, y, 0).rotateY(yaw), 0xb4b5b0, 0.5);
}

/**
 * The columns: { body, shadow, heads: [{ x, y, z, yaw }] the lenses' places } of `single`, 10 m tall with an arm of 2.2 m,
 * `twin`, 11.5 m with two of 3 m, and `quad`, 14 m with a cross of four short ones; and the `lens`, below a head.
 */
function createLampModels() {
  const column = (height, foot, top) => [
    box(foot * 3.6, 0.04, foot * 3.6, 0, 0.02, 0, STEEL, 1),
    tube(foot, foot, 0.95, 0, 0, 0, STEEL, 0.8),
    tube(top, foot * 0.8, height - 0.95, 0, 0.95, 0, PALE_STEEL, 0.8, 8, true)
  ];
  const model = (height, foot, top, arms) => {
    const parts = column(height, foot, top), heads = [];
    const shadow = [new THREE.CylinderGeometry(top, foot, height, 4, 1, true).translate(0, height / 2, 0)];
    for (const { length, rise, yaw } of arms) {
      const cs = Math.cos(yaw), sn = Math.sin(yaw), y = height + rise;
      parts.push(beam([0, height - 0.12, 0], [length * cs, y, -length * sn], top * 0.85, top * 0.6, PALE_STEEL, 0.8));
      parts.push(lampHead(length - 0.06, y, yaw));
      heads.push({ x: (length + 0.26) * cs, y: y - 0.075, z: -(length + 0.26) * sn, yaw });
      shadow.push(new THREE.BoxGeometry(length + 0.5, 0.1, 0.2).translate((length + 0.5) / 2, y, 0).rotateY(yaw));
    }
    for (const g of shadow) for (const key of ['normal', 'uv']) g.deleteAttribute(key);
    return { body: merged(parts), shadow: merged(shadow), heads };
  };
  const lens = new THREE.BoxGeometry(LAMP_HEAD.lens, 0.07, 0.19);
  lens.deleteAttribute('uv');
  return {
    single: model(9.75, 0.1, 0.05, [{ length: 1.9, rise: 0.18, yaw: 0 }]),
    twin: model(11.2, 0.12, 0.06, [0, Math.PI].map((yaw) => ({ length: 2.7, rise: 0.25, yaw }))),
    quad: model(13.8, 0.15, 0.07, [0, 1, 2, 3].map((k) => ({ length: 0.95, rise: 0.2, yaw: (k * Math.PI) / 2 }))),
    lens
  };
}

/** The lamps of the parks and promenades: { post, globe }, the light 4 m up */
function createGlobeLamp() {
  return {
    post: merged([
      tube(0.1, 0.15, 0.7, 0, 0, 0, 0x3d4a44, 0, 8, true),
      tube(0.05, 0.075, 3.0, 0, 0.7, 0, 0x3d4a44, 0, 6, true),
      tube(0.2, 0.07, 0.14, 0, 3.62, 0, 0x3d4a44, 0, 8, true),
      tube(0.03, 0.3, 0.16, 0, 4.06, 0, 0x3d4a44)
    ]),
    globe: new THREE.CylinderGeometry(0.21, 0.15, 0.32, 10, 1, true).translate(0, 3.91, 0)
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Furniture
// ---------------------------------------------------------------------------------------------------------------------
function benchParts() {
  const wood = 0x9a7a55, parts = [];
  for (const z of [-0.12, 0.06, 0.24]) parts.push(box(1.8, 0.045, 0.15, 0, 0.45, z, wood));
  for (const y of [0.62, 0.78]) parts.push(box(1.8, 0.11, 0.035, 0, y, -0.22 - (y - 0.6) * 0.2, wood));
  for (const x of [-0.7, 0.7]) parts.push(box(0.14, 0.43, 0.5, x, 0.215, 0.05, CONCRETE), box(0.05, 0.42, 0.05, x, 0.64, -0.26, 0x50565a));
  return parts;
}

// A bench under a flat canopy on two posts behind it: shade along the corniche
function shadedBench() {
  const parts = benchParts(), white = 0xe4e1d6;
  for (const x of [-1.15, 1.15]) {
    parts.push(tube(0.05, 0.06, 2.62, x, 0, -0.62, white));
    parts.push(beam([x, 2.05, -0.62], [x, 2.62, 0.35], 0.03, 0.03, white, 0, 5));
  }
  const roof = new THREE.BoxGeometry(2.9, 0.07, 1.9).rotateX(-0.12).translate(0, 2.68, 0);
  return merged([...parts, colored(roof, 0xd9cfb8), box(2.9, 0.12, 0.06, 0, 2.56, -0.62, white)]);
}

// Precast concrete, planted with shrubs
function planter() {
  const parts = [
    tube(0.62, 0.5, 0.58, 0, 0, 0, 0xc2baa9, 0, 8, true),
    colored(new THREE.CircleGeometry(0.6, 8).rotateX(-Math.PI / 2).rotateY(Math.PI / 8).translate(0, 0.54, 0), 0x6b573d)
  ];
  for (const [x, z, r, color] of [[-0.2, -0.16, 0.34, 0x5a7434], [0.22, -0.1, 0.32, 0x66803c], [0.02, 0.22, 0.33, 0x506a30]]) {
    parts.push(colored(new THREE.SphereGeometry(r, 7, 5).scale(1, 0.85, 1).translate(x, 0.74, z), color));
  }
  return merged(parts);
}

// A waste skip on wheels as the municipality puts out, ribbed, its lid closed: hx 0.68, hz 0.53
function skip(body, lid, metal = 0) {
  const shell = new THREE.BoxGeometry(1.3, 0.92, 0.94), p = shell.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) p.setXYZ(i, p.getX(i) * 0.86, p.getY(i), p.getZ(i) * 0.8);
  shell.computeVertexNormals();
  const parts = [colored(shell.translate(0, 0.66, 0), body, metal), box(1.36, 0.05, 1.0, 0, 1.13, 0, body, metal)];
  for (const y of [0.45, 0.66, 0.87]) parts.push(box(1.26 + y * 0.06, 0.035, 0.84 + y * 0.12, 0, y, 0, body, metal));
  const cover = new THREE.CylinderGeometry(0.49, 0.49, 1.28, 8, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).scale(1, 0.36, 1);
  parts.push(colored(cover.translate(0, 1.15, 0), lid));
  for (const x of [-0.45, 0.45]) for (const z of [-0.3, 0.3]) parts.push(box(0.06, 0.2, 0.2, x, 0.1, z, 0x24272a));
  return merged(parts);
}

// A shelter for a bus stop: a flat roof on four posts, glass behind and at one side, a bench, and the stop's sign
function busShelter() {
  const frame = 0x6b7278, glass = 0xa9bfc4, parts = [];
  for (const x of [-1.8, 1.8]) for (const z of [-0.62, 0.5]) parts.push(tube(0.045, 0.045, 2.45, x, 0, z, frame, 0.5, 6));
  parts.push(box(4.1, 0.14, 1.75, 0, 2.52, 0.02, 0xe6e3da), box(4.14, 0.2, 0.04, 0, 2.52, 0.91, 0xb3202a));
  parts.push(box(3.5, 1.75, 0.025, 0, 1.2, -0.62, glass), box(0.025, 1.75, 1.0, -1.8, 1.2, -0.06, glass));
  for (const y of [0.31, 2.09]) parts.push(box(3.6, 0.05, 0.05, 0, y, -0.62, frame, 0.5));
  for (const x of [-0.6, 0.6]) parts.push(box(0.04, 1.75, 0.045, x, 1.2, -0.62, frame, 0.5));
  parts.push(box(2.6, 0.05, 0.36, 0.2, 0.46, -0.36, 0x9a7a55));
  for (const x of [-0.8, 1.2]) parts.push(box(0.08, 0.44, 0.3, x, 0.22, -0.36, frame));
  // the sign: a white bus on blue, on its own post
  parts.push(tube(0.035, 0.035, 2.9, 2.35, 0, 0.6, STEEL, 0.8, 6), box(0.52, 0.52, 0.025, 2.35, 2.68, 0.6, 0x1c4f9c));
  const bus = [box(0.34, 0.2, 0.012, 0, 0.02, 0, 0xf2f2ee)];
  for (const x of [-0.1, 0.1]) bus.push(box(0.05, 0.05, 0.014, x, -0.1, 0, 0xf2f2ee));
  for (const x of [-0.105, 0, 0.105]) bus.push(box(0.08, 0.075, 0.018, x, 0.055, 0, 0x1c4f9c));
  for (const g of bus) parts.push(g.translate(2.35, 2.68, 0.614));
  return merged(parts);
}

/** The pieces of furniture, by the kinds of street-placements.js FURNITURE: { geometry, shadow } */
function createFurnitureParts() {
  const seat = [[1.8, 0.12, 0.5, 0, 0.42, 0.05], [1.8, 0.3, 0.05, 0, 0.7, -0.25]];
  const bin = [[0.42, 0.88, 0.42, 0, 0.44, 0]], waste = [[1.3, 1.1, 0.94, 0, 0.72, 0]];
  const prop = (geometry, boxes) => ({ geometry, shadow: shadowOf(boxes) });
  return {
    bench: prop(merged(benchParts()), seat),
    shade: prop(shadedBench(), [...seat, [2.9, 0.1, 1.9, 0, 2.68, 0], [0.09, 2.6, 0.09, -1.15, 1.3, -0.62], [0.09, 2.6, 0.09, 1.15, 1.3, -0.62]]),
    planter: prop(planter(), [[1, 0.9, 1, 0, 0.45, 0]]),
    bin: prop(merged([
      tube(0.23, 0.2, 0.74, 0, 0.08, 0, 0x2f6b4a, 0, 8, true),
      tube(0.25, 0.25, 0.08, 0, 0.82, 0, 0x24493a),
      tube(0.05, 0.05, 0.08, 0, 0, 0, 0x3a3f42, 0, 6, true)
    ]), bin),
    bollard: prop(merged([
      tube(0.075, 0.085, 0.8, 0, 0, 0, 0xc9c2b2, 0, 8, true),
      tube(0.03, 0.075, 0.07, 0, 0.8, 0, 0xc9c2b2),
      tube(0.082, 0.083, 0.1, 0, 0.58, 0, 0x2f3437, 0, 8, true)
    ]), [[0.14, 0.86, 0.14, 0, 0.43, 0]]),
    post: prop(createGlobeLamp().post, [[0.12, 3.7, 0.12, 0, 1.85, 0], [0.42, 0.5, 0.42, 0, 3.95, 0]]),
    skipSteel: prop(skip(0x7d8386, 0x6d7275, 0.8), waste),
    skipBlue: prop(skip(0x3a6590, 0x33587d), waste),
    skipGreen: prop(skip(0x3d6f52, 0x345f47), waste),
    shelter: prop(busShelter(), [
      [4.1, 0.16, 1.75, 0, 2.52, 0.02], [3.5, 1.75, 0.03, 0, 1.2, -0.62], [2.6, 0.06, 0.36, 0.2, 0.46, -0.36], [0.52, 0.52, 0.03, 2.35, 2.68, 0.6],
      ...[[-1.8, -0.62], [1.8, -0.62], [-1.8, 0.5], [1.8, 0.5], [2.35, 0.6]].map(([x, z]) => [0.08, 2.5, 0.08, x, 1.25, z])
    ])
  };
}

export {
  STEEL, PALE_STEEL, colored, box, tube, beam, plate, ngon, merged, shadowOf,
  createStreetMaterial, createRailingMaterial, createRailingPanel, createPropChunks, createLampModels, createGlobeLamp, createFurnitureParts
};
