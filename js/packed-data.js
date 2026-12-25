// Reads the packed files tools/build-bahrain.py writes: the buildings (NYB1) and trees (NYT1) of an area and the boxes
// that stand for the buildings of an area far away (BHA1); and what tools/build-terrain.py writes, the heights of the land
// (BHT1). Bytes in, plain data out; no imports, so that the tools read their own files with it.

/** The bytes of a file, unpacked. (Node, for the tests and tools, does not fetch files) */
async function fetchData(url) {
  if (url.protocol === 'file:' && globalThis.process?.versions?.node) return inflate(new Uint8Array(await (await import('node:fs/promises')).readFile(url)));
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Map data request failed: ${response.status} for ${url.pathname.split('/').pop()}`);
  return inflate(new Uint8Array(await response.arrayBuffer()));
}

const broken = (what) => new Error(`Invalid ${what} data.`);

/** The bytes of a file as they were before gzip. Servers that send .gz files as Content-Encoding: gzip hand over bytes the browser has already inflated */
async function inflate(body) {
  if (body[0] !== 0x1f || body[1] !== 0x8b) return body;
  return new Uint8Array(await new Response(new Response(body).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/** Unsigned numbers of seven bits a byte from data[start .. end), and signed ones folded into them (zigzag) */
function varints(data, start, end, invalid) {
  let cursor = start;
  const uint = () => {
    let value = 0, shift = 0, byte;
    do {
      if (cursor >= end || shift >= 28) throw invalid();
      byte = data[cursor++];
      value |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    return value;
  };
  return {
    uint,
    delta: () => {
      const value = uint();
      return (value >>> 1) ^ -(value & 1);
    },
    done: () => cursor === end
  };
}

/**
 * [{ height (m), style, tint (building-styles.js), polygons: [{ outer, holes }] of { x, z }, minX, maxX, minZ, maxZ, cx, cz }].
 * NYB1 has separate streams for the numbers of a building and for x and z, those as differences on a grid of half metres.
 */
function unpackBuildings(data) {
  const invalid = () => broken('building');
  if (data.length < 12) throw invalid();
  const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const xStart = 12 + header.getUint32(4, true), zStart = xStart + header.getUint32(8, true);
  if (header.getUint32(0, true) !== 0x3142594e || zStart > data.length) throw invalid();
  const numbers = varints(data, 12, xStart, invalid), xs = varints(data, xStart, zStart, invalid), zs = varints(data, zStart, data.length, invalid);
  const { uint } = numbers, count = uint();
  if (count > (xStart - 12) / 5) throw invalid();
  let x = 0, z = 0;
  const buildings = Array.from({ length: count }, () => {
    const height = uint(), look = uint() - 1, polygons = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let n = uint(); n > 0; n--) {
      const rings = [];
      for (let r = uint(); r > 0; r--) {
        const ring = [];
        for (let p = uint(); p > 0; p--) {
          x += xs.delta();
          z += zs.delta();
          const point = { x: x * 0.5, z: z * 0.5 };
          minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
          minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
          ring.push(point);
        }
        rings.push(ring);
      }
      polygons.push({ outer: rings[0], holes: rings.slice(1) });
    }
    return { height, style: look & 15, tint: look >> 4, polygons, minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
  });
  if (!numbers.done() || !xs.done() || !zs.done()) throw invalid();
  return buildings;
}

/** The places of trees as flat x, z */
function unpackTrees(data) {
  const invalid = () => broken('tree');
  if (data.length < 12) throw invalid();
  const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = header.getUint32(4, true), zStart = 12 + header.getUint32(8, true);
  if (header.getUint32(0, true) !== 0x3154594e || count > zStart - 12 || count > data.length - zStart) throw invalid();
  const xs = varints(data, 12, zStart, invalid), zs = varints(data, zStart, data.length, invalid);
  const trees = new Float32Array(count * 2);
  let x = 0, z = 0;
  for (let i = 0; i < trees.length; i += 2) {
    x += xs.delta();
    z += zs.delta();
    trees[i] = x * 0.5;
    trees[i + 1] = z * 0.5;
  }
  if (!xs.done() || !zs.done()) throw invalid();
  return trees;
}

/**
 * The boxes for the buildings of `areas` ([{ minX, minZ, count }], one after the other) as typed arrays: centre x, z,
 * sides w, d, angle `turn` from +x towards +z of the side w, height h and `look`, the style (building-styles.js).
 * BHA1: each kind of number of all boxes in turn, x and z from the corner of their area in decimetres.
 */
function unpackBoxes(data, areas) {
  const count = areas.reduce((sum, area) => sum + area.count, 0);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length !== 8 + count * 11 || view.getUint32(0, true) !== 0x31414842 || view.getUint32(4, true) !== count) throw broken('area');
  const wide = (k, scale) => Float32Array.from({ length: count }, (_, i) => view.getUint16(8 + (k * count + i) * 2, true) * scale);
  const narrow = (k, scale) => Float32Array.from({ length: count }, (_, i) => data[8 + count * (8 + k) + i] * scale);
  const boxes = {
    count, x: wide(0, 0.1), z: wide(1, 0.1), w: wide(2, 0.1), d: wide(3, 0.1), turn: narrow(0, Math.PI / 510), h: narrow(1, 1),
    look: data.slice(8 + count * 10)
  };
  let i = 0;
  for (const area of areas) for (const end = i + area.count; i < end; i++) { boxes.x[i] += area.minX; boxes.z[i] += area.minZ; }
  return boxes;
}

/**
 * The land as tools/build-terrain.py packs it, at `cols` by `rows` nodes: { heights: metres; bright and leaves, bytes at every
 * `tone`th node }. BHT1. The heights come from coarse to fine: those at the corners of squares of `square` cells, then those
 * in the middle of a line between two that are known, first the squares' diagonals, then their sides, and so on with half the
 * size. For each of them a number says 0: just between the two, 1: at 0, or how many `steps` of a metre above or below the
 * mean (2: one below, 3: one above, 4: two below...). All low bytes come first, then the high ones. The bytes of the other
 * two maps are differences from what the neighbours to the north and west let expect.
 */
function unpackTerrain(data, { cols, rows, square, steps, tone }) {
  const count = cols * rows, across = Math.ceil(cols / tone), down = Math.ceil(rows / tone), view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length !== 8 + count * 2 + across * down * 2 || view.getUint32(0, true) !== 0x31544842
    || view.getUint16(4, true) !== cols || view.getUint16(6, true) !== rows) throw broken('terrain');
  const heights = new Float32Array(count);
  let at = 8;
  const code = () => data[at] | (data[count + at++] << 8);
  for (let j = 0; j < rows; j += square) for (let i = 0; i < cols; i += square) heights[j * cols + i] = code() / steps;
  const put = (k, a, b) => {
    const c = code(), mean = (heights[a] + heights[b]) / 2;
    heights[k] = c === 0 ? mean : c === 1 ? 0 : mean + (c & 1 ? c - 1 : -c) / 2 / steps;
  };
  for (let s = square / 2; s >= 1; s /= 2) {
    for (let j = s; j < rows; j += 2 * s) {
      for (let i = s; i < cols; i += 2 * s) {
        const turn = s < square / 2 && ((j - s + i - s) / (2 * s)) & 1 ? -s : s, k = j * cols + i;
        put(k, k - s * cols - turn, k + s * cols + turn);
      }
    }
    for (let j = 0; j < rows; j += s) {
      const odd = (j / s) & 1;
      for (let i = odd ? 0 : s; i < cols; i += 2 * s) {
        const k = j * cols + i, d = odd ? s * cols : s;
        put(k, k - d, k + d);
      }
    }
  }
  const undo = (first) => {
    const out = new Uint8Array(across * down);
    for (let k = 0; k < out.length; k++) {
      const west = k % across ? out[k - 1] : 0, north = k >= across ? out[k - across] : 0, corner = k % across && k >= across ? out[k - across - 1] : 0;
      out[k] = west + north - corner + data[first + k];
    }
    return out;
  };
  return { heights, bright: undo(8 + count * 2), leaves: undo(8 + count * 2 + across * down) };
}

export { fetchData, inflate, unpackBuildings, unpackTrees, unpackBoxes, unpackTerrain };
