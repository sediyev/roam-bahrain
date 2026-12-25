#!/usr/bin/env python3
"""Builds the heights and the colour of the land for Roam Bahrain, js/terrain-geodata.js and .bin.gz, from open satellite data.

    pip install pyarrow shapely numpy scipy rasterio
    python3 tools/build-terrain.py [--dem DIR] [--out DIR] [--preview FILE.png]

HEIGHTS. Source: the Copernicus GLO-30 elevation model, two tiles of 34 MB together, fetched from the open data on AWS
(s3://copernicus-dem-30m) into --dem unless they are there already. Its licence lets anyone use, adapt and pass it on for
free with the credit below (NOTICE), which the game has to show, and a sentence on liability.

It is a model of the surface: houses, trees and noise are in it, and it has one value every 28 x 31 m. What becomes of it:
  1. The ground under houses is taken from between them, and the whole is smoothed so that cliffs stay cliffs: only what
     varies little around a place is evened out (a guided filter), more so where people live.
  2. The coast and the cities of the north lie at 0, the level of the game's streets, as they did before there were any
     hills. So SEA_LEVEL metres are taken off everything, and the rest runs out softly to exactly 0 towards the shores, in
     FLAT_LANDS and round them. Heights here are therefore up to 7.5 m lower than the real ones.
  3. Around the places in LEVEL the ground is made flat, for what stands there.
  4. Slopes: streets and houses are drawn sheared, not turned, where the ground slopes (js/terrain.js). So wherever there
     are any, no slope is steeper than STEEPEST, round houses LEVEL_HOUSES, on the racing circuit GENTLE. Cliffs without
     streets stay as they are.

The result is one height for every node of a square lattice of CELL metres. Between the nodes the game interpolates in
triangles; js/relief.js says how. Whatever lies on the ground has to be cut where two of them meet at an angle, so the ground
is made of as large level pieces as is possible without moving a node by more than EVEN metres. Everything in here is
judgement but the elevation model itself.

COLOUR. Source: Sentinel-2 images of DAYS, the open data on AWS (sentinel-cogs), read in part over the network and kept in
--dem. Free for any use with the credit in COLOUR_NOTICE. What the game takes from them is how bright and how green the land
is, one value every TONE_CELL metres, next to the ordinary desert: the dark gravel and soil, quarries, sand flats, wadis,
farms and the golf course. The shape and the detail of the ground are the game's own (js/country.js). North of TONED it keeps
the colours it had.
"""
import argparse
import gzip
import json
import os
import struct
import tempfile
import urllib.request

import numpy as np
import pyarrow.parquet as pq
import rasterio
import shapely
from rasterio import features
from rasterio.transform import Affine, from_origin
from rasterio.warp import Resampling, reproject
from scipy import ndimage as nd

from bahrain_common import KX, KZ, ORIGIN_LAT, ORIGIN_LON, decode, to_world, world_box

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'tools', 'data', 'bahrain')
TILES = [f'Copernicus_DSM_COG_10_N{n}_00_E050_00_DEM' for n in (26, 25)]
SOURCE = 'https://copernicus-dem-30m.s3.amazonaws.com'
NOTICE = ('produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 '
          'provided under COPERNICUS by the European Union and ESA; all rights reserved')
LIABILITY = 'The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.'

DAYS = ('11/S2B_39RV%s_20261114', '11/S2B_39RV%s_20261104', '11/S2A_39RV%s_20261121')  # cloudless; the middle one of each pixel counts
IMAGES = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R'
COLOUR_NOTICE = 'Contains modified Copernicus Sentinel data 2026'

STEPS = 8           # heights are kept in eighths of a metre
EVEN = 0.2          # m the ground may be off to be more even than it is (see encode())
CELL = 40           # m; js/country.js cuts the land into squares of 32 of them
SQUARE = 32
FRAME = (-9, 0, 4, 33)  # the squares the lattice covers: west, north, east, south, in squares of the world frame
FINE = 20           # m, the grid all of this is worked out on; CELL is a multiple of it

SEA_LEVEL = 5.0     # m of the model that are level 0 here
SOFT = 5.0          # m above that over which the ground leaves the plain
SHORE = (80, 520)   # m from the water: still 0, and as high as it is

# (west, south, east, north): level, and `AROUND` metres until the ground is as high as it is
FLAT_LANDS = [
    (50.51507, 26.19149, 50.70, 26.36),  # Manama with its suburbs down to the highway, Muharraq, Hidd, Diyar Al Muharraq
    (50.30, 26.13, 50.47172, 26.24)      # the causeway, its islands and Al Jasra
]
AROUND = 900
# Flat ground for what stands there: name, lat, lon, radius of the level part (m), width of its slope down (m)
LEVEL = [
    ('Riffa Fort', 26.11771, 50.56297, 62, 20),
    ('Tree of Life', 25.99412, 50.58306, 90, 200),
    ('the pits and the main grandstand of the circuit', 26.03150, 50.51045, 190, 160)
]
STEEPEST = 0.10     # rise over run: streets
LEVEL_HOUSES = 0.05  # where houses stand...
CLIFF = 0.10        # ...unless they stand at the edge of a cliff
GENTLE = 0.06
CIRCUIT = (50.49128, 26.02275, 50.52136, 26.04125)
HOLLOW = {'roof', 'carport', 'canopy'}  # nothing under them that the model could take for ground
TONE_CELL = 80      # m, twice CELL
TONED = (2600, 4600)  # z where the colours begin and where they are there in full
DRIVEN = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'}


# ---- The grid -------------------------------------------------------------------------------------------------------
SIDE = CELL * SQUARE
X0, Z0, X1, Z1 = (v * SIDE for v in FRAME)
STEP = CELL // FINE
XS, ZS = np.arange(X0, X1 + 1, FINE), np.arange(Z0, Z1 + 1, FINE)
SHAPE = (len(ZS), len(XS))


def paint(geoms, finer=1, touched=False):
    """The share of each square of the grid that the geometries (world metres) cover, or whether they touch it."""
    size = FINE / finer
    flipped = shapely.transform(np.asarray(geoms), lambda p: np.c_[p[:, 0], -p[:, 1]])
    out = features.rasterize(((g, 1) for g in flipped if not g.is_empty), out_shape=(SHAPE[0] * finer, SHAPE[1] * finer),
                             transform=from_origin(X0 - FINE / 2, -(Z0 - FINE / 2), size, size), dtype='uint8', all_touched=touched)
    parts = out.reshape(SHAPE[0], finer, SHAPE[1], finer)
    return parts.max((1, 3)).astype(bool) if touched else parts.mean((1, 3))


def blur(a, metres):
    return nd.gaussian_filter(a, metres / FINE, mode='nearest')


def ramp(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def outside(rect):
    """Metres from every node to a rectangle of the world frame"""
    x0, z0, x1, z1 = rect.bounds
    return np.hypot(np.maximum(np.maximum(x0 - XS, XS - x1), 0)[None, :], np.maximum(np.maximum(z0 - ZS, ZS - z1), 0)[:, None])


# ---- Input ----------------------------------------------------------------------------------------------------------
def elevation(folder):
    """The model at the nodes of the grid"""
    os.makedirs(folder, exist_ok=True)
    rows = []
    for tile in TILES:
        path = os.path.join(folder, tile + '.tif')
        if not os.path.exists(path):
            print(f'[terrain] fetching {tile}')
            urllib.request.urlretrieve(f'{SOURCE}/{tile}/{tile}.tif', path + '.part')
            os.replace(path + '.part', path)
        with rasterio.open(path) as tif:
            rows.append(tif.read(1))
    whole = np.vstack(rows)  # from 27 N, 50 E, 3600 values a degree
    row, col = (27 - (ORIGIN_LAT - ZS / KZ)) * 3600 - 0.5, (XS / KX + ORIGIN_LON - 50) * 3600 - 0.5
    return nd.map_coordinates(whole, np.meshgrid(row, col, indexing='ij'), order=1)


def snapshot(name):
    t = pq.read_table(os.path.join(DATA, name + '.parquet')).to_pydict()
    return to_world(np.array([decode(*g) for g in zip(t.pop('kind'), t.pop('parts'), t.pop('delta'))])), t


# ---- The ground -----------------------------------------------------------------------------------------------------
def guided(a, metres, ripple, weight=None):
    """Evens out what varies by less than about `ripple` metres within `metres` around a place and keeps the rest"""
    w = np.ones_like(a) if weight is None else weight
    n = 2 * round(metres / FINE) + 1
    mean = lambda v: nd.uniform_filter(v, n, mode='nearest')
    total = mean(w)
    m = mean(a * w) / total
    var = mean(a * a * w) / total - m * m
    k = np.clip(var / (var + ripple * ripple), 0, 1)
    k, b = mean(k), mean(m * (1 - k))
    return k * a + b


def bare(dem, covered):
    """The ground without the houses on it"""
    dem = nd.median_filter(dem, 3, mode='nearest')
    town = ramp(blur(covered, 60) / 0.12)  # 0 in the desert, 1 where houses stand close
    # (not at a cliff with houses along its edge: that would wear it down)
    town *= 1 - ramp((np.hypot(*np.gradient(blur(dem, 35), FINE)) - 0.09) / 0.08)
    # Between the houses, the lower third of what is seen around a place, back up by what that loses on an even slope
    disk = np.hypot(*np.mgrid[-3:4, -3:4]) <= 3.2
    low = nd.percentile_filter(dem, 30, footprint=disk, mode='nearest')
    steep = np.hypot(*np.gradient(blur(low, 80), FINE))
    low = low + np.minimum(steep * 60 * 0.4, 3)
    weight = np.clip(1.02 - 2.5 * covered, 0.02, 1)
    street = nd.gaussian_filter(dem * weight, 1.5) / nd.gaussian_filter(weight, 1.5)
    under = np.minimum(low, street)
    lived = guided(guided(under, 100, 2.6), 60, 1.6)
    wild = guided(dem, 50, 1.0)
    return wild + (lived - wild) * town, town


def limit_slopes(h, limits, rounds=4000):
    """Lets the ground give way, evenly up and down, where it is too steep. limits: [(which nodes, their steepest, CLIFF or None)],
    each for the slopes between two of its nodes, but for those steeper than a cliff"""
    h = h.copy()
    pairs = []
    for dz, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a = (slice(0, h.shape[0] - dz), slice(max(0, -dx), h.shape[1] - max(0, dx)))
        b = (slice(dz, h.shape[0]), slice(max(0, dx), h.shape[1] - max(0, -dx)))
        run = CELL * np.hypot(dx, dz)
        most = np.full(h[a].shape, np.inf)
        for held, steepest, cliff in limits:
            on = held[a] & held[b]
            if cliff:
                on &= np.abs(h[b] - h[a]) < cliff * run
            most[on] = np.minimum(most[on], steepest * run)
        pairs.append((a, b, np.isfinite(most), np.where(np.isfinite(most), most, 0)))
    for i in range(rounds):
        push, most = np.zeros_like(h), 0
        for a, b, on, limit in pairs:
            d = h[b] - h[a]
            over = np.where(on, np.sign(d) * np.maximum(np.abs(d) - limit * 0.98, 0), 0)
            most = max(most, np.abs(over).max())
            push[a] += over * 0.2
            push[b] -= over * 0.2
        h += push
        if most < 0.02:
            break
    return h, i, most


def build(folder):
    dem = elevation(folder)
    B, BT = snapshot('buildings')
    covered = paint([g for g, kind in zip(B, BT['class']) if kind not in HOLLOW], finer=4)
    R, RT = snapshot('roads')
    streets = paint([g for g, kind in zip(R, RT['class']) if kind in DRIVEN], touched=True)
    F, FT = snapshot('features')
    land = paint([g for g, theme, kind in zip(F, FT['theme'], FT['class']) if theme == 'land' and kind in ('land', 'island', 'islet') and 'Polygon' in g.geom_type]) > 0.5
    ground, town = bare(dem, covered)

    circuit = outside(world_box(CIRCUIT))
    even = guided(blur(ground, 45), 100, 2.0)
    ground = even + (ground - even) * ramp(circuit / 300)

    # Out of the plain
    up = ground - SEA_LEVEL
    h = np.where(up < SOFT, np.maximum(up, 0) ** 2 / (2 * SOFT), up - SOFT / 2)
    off = nd.distance_transform_edt(land) * FINE
    h *= ramp((off - SHORE[0]) / (SHORE[1] - SHORE[0]))
    for rect in FLAT_LANDS:
        h *= ramp((outside(world_box(rect)) - 2 * CELL) / AROUND)
    for _, lat, lon, radius, slope in LEVEL:
        x, z = (lon - ORIGIN_LON) * KX, -(lat - ORIGIN_LAT) * KZ
        d = np.hypot(XS[None, :] - x, ZS[:, None] - z)
        h += (np.median(h[d < radius]) - h) * (1 - ramp((d - radius - CELL / 2) / slope))

    # To the lattice, and down to what can be driven
    pick = lambda a: a[::STEP, ::STEP]
    nodes = pick(nd.gaussian_filter(h, 0.55))
    houses, driven = pick(nd.uniform_filter(covered, 3) > 0.15), pick(nd.maximum_filter(streets, 3))
    nodes, rounds, left = limit_slopes(nodes, [(driven, STEEPEST, None), (houses, LEVEL_HOUSES, CLIFF), (pick(circuit) == 0, GENTLE, None)])
    print(f'[terrain] slopes: {rounds} rounds, {left:.2f} m left over')
    nodes = np.where(nodes < 0.2, 0, nodes)
    nodes[[0, -1]] = 0
    nodes[:, [0, -1]] = 0
    return nodes, driven | houses, dem, pick


# ---- The colour -----------------------------------------------------------------------------------------------------
def images(folder):
    """Red, green, blue and infrared at the middles of squares of CELL metres around the lattice's nodes"""
    path = os.path.join(folder, 'sentinel-2.npy')
    if not os.path.exists(path):
        os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif', GDAL_HTTP_TIMEOUT='60', GDAL_HTTP_MAX_RETRY='3')
        shape = ((Z1 - Z0) // CELL + 1, (X1 - X0) // CELL + 1)
        grid = Affine(CELL / KX, 0, (X0 - CELL / 2) / KX + ORIGIN_LON, 0, -CELL / KZ, ORIGIN_LAT - (Z0 - CELL / 2) / KZ)
        days = []
        for day in DAYS:
            print(f'[terrain] reading {day}')
            bands = np.zeros((4, *shape), 'float32')
            for tile in 'KJ':  # two tiles that overlap a little
                for k, band in enumerate(('B04', 'B03', 'B02', 'B08')):
                    with rasterio.open(f'/vsicurl/{IMAGES}/V{tile}/2026/{day % tile}_0_L2A/{band}.tif') as tif:
                        part = np.zeros(shape, 'float32')
                        reproject(rasterio.band(tif, 1), part, dst_transform=grid, dst_crs='EPSG:4326', resampling=Resampling.average, src_nodata=0, dst_nodata=0)
                    bands[k] = np.where(bands[k] > 0, bands[k], part)
            days.append(bands)
        np.save(path, np.median(days, axis=0))
    return np.load(path)


def tones(folder):
    """How bright the land is (16: like the ordinary desert) and how green (0 to 7), every TONE_CELL metres"""
    red, green, blue, infrared = images(folder)
    bright, leaves = (red + green + blue) / 3, (infrared - red) / (infrared + red + 1)
    land = bright > 800
    bright = bright / np.median(bright[land & (leaves < 0.12) & (bright > 2500)])
    # The sea and its shores say nothing about the land beside them
    near = nd.distance_transform_edt(~land, return_distances=False, return_indices=True)
    bright, leaves = bright[tuple(near)], leaves[tuple(near)]
    soft = lambda v: nd.gaussian_filter(v, 0.8)[::TONE_CELL // CELL, ::TONE_CELL // CELL]
    z = (Z0 + np.arange(0, Z1 - Z0 + 1, TONE_CELL))[:, None]
    share = ramp((z - TONED[0]) / (TONED[1] - TONED[0]))
    edge = np.ones_like(share * soft(bright))
    edge[:, [0, -1]] = edge[-1] = 0
    bright, leaves = 1 + (soft(bright) - 1) * share * edge, soft(leaves) * share * edge
    return np.clip(np.rint(bright * 16), 0, 31).astype(np.uint8), np.clip(np.rint((leaves - 0.08) * 20), 0, 7).astype(np.uint8)


# ---- Output ---------------------------------------------------------------------------------------------------------
def halvings(shape):
    """The order in which the lattice is refined: first the corners of the squares of SQUARE cells are known, then, step by step,
    the middles of lines whose ends are known. Yields (rows, columns) of the middles and of the two ends of their lines."""
    rows, cols = shape
    s = SQUARE // 2
    while s:
        # The middles of squares of 2 s, on a diagonal; that turns from square to square, but for the largest
        j, i = (a.ravel() for a in np.meshgrid(np.arange(s, rows, 2 * s), np.arange(s, cols, 2 * s), indexing='ij'))
        turn = np.where((s < SQUARE // 2) & ((j // (2 * s) + i // (2 * s)) % 2 == 1), -s, s)
        yield (j, i), (j - s, i - turn), (j + s, i + turn)
        # The middles of their sides, from north to south and west to east
        j, i = (a.ravel() for a in np.meshgrid(np.arange(0, rows, s), np.arange(0, cols, s), indexing='ij'))
        on = (j // s + i // s) % 2 == 1
        j, i = j[on], i[on]
        across = (i // s) % 2 == 1  # the side runs from west to east
        yield (j, i), (np.where(across, j, j - s), np.where(across, i - s, i)), (np.where(across, j, j + s), np.where(across, i + s, i))
        s //= 2


def encode(h):
    """The heights as they are kept, and the numbers for the file: for the squares' corners their height, for each middle of a
    line 0 if it lies as the ends of the line let expect, within EVEN metres, 1 if it is exactly 0, or how far it is off"""
    kept = np.zeros_like(h)
    corners = np.rint(h[::SQUARE, ::SQUARE] * STEPS)
    kept[::SQUARE, ::SQUARE] = corners / STEPS
    codes = [corners.ravel()]
    for middle, a, b in halvings(h.shape):
        level = (kept[a] + kept[b]) / 2
        off = np.rint((h[middle] - level) * STEPS)
        code = np.where(off >= 0, 2 * off + 1, -2 * off)  # 2, 3, 4... for -1, 1, -2...
        code[np.abs(h[middle] - level) <= EVEN] = 0
        code[code == 1] = 0
        code[(h[middle] == 0) & (level != 0)] = 1
        kept[middle] = np.where(code == 0, level, np.where(code == 1, 0, level + off / STEPS))
        codes.append(code)
    return kept, np.concatenate(codes).astype(np.int64)


def difference(a):
    """The difference of each value from what its neighbours to the north and west let expect"""
    p = np.pad(a.astype(np.int32), ((1, 0), (1, 0)))
    return p[1:, 1:] - (p[1:, :-1] + p[:-1, 1:] - p[:-1, :-1])


def pack(shape, codes, bright, leaves):
    """BHT1: the size, the codes of encode() as two planes of bytes, the low ones first, then the brightness and the leaves"""
    bytes_ = [codes & 255, codes >> 8] + [difference(a) & 255 for a in (bright, leaves)]
    return gzip.compress(struct.pack('<4sHH', b'BHT1', shape[1], shape[0]) + b''.join(a.astype(np.uint8).tobytes() for a in bytes_), 9, mtime=0)


MODULE = """// Generated by tools/build-terrain.py; do not edit.
// @NOTICE.
// @LIABILITY
// @COLOUR (the colour of the land).
// The heights of the land above the plain, whose level is 0: one for every node of a lattice of `cell` metres whose first
// node lies at x0, z0 (world frame), `cols` by `rows` of them, west to east and north to south. All around the lattice the
// land is flat. raised: the land above the plain lies between minX and maxX, north of maxZ and south of
// `west` or `east`, depending on the side of x = `split`. Only js/relief.js reads this.
//   heights: metres, in `steps` to the metre and halves of those. bright: how light the ground is, 16 like the ordinary desert, and leaves: how green, 0 to 7, both
//   for every `tone`th node of every `tone`th row.
import { fetchData, unpackTerrain } from './packed-data.js';

export const LATTICE = @HEAD;
export const { heights, bright, leaves } = unpackTerrain(await fetchData(new URL('./terrain-geodata.bin.gz', import.meta.url)), LATTICE);
"""


def write(h, codes, bright, leaves, out):
    data = pack(h.shape, codes, bright, leaves)
    with open(os.path.join(out, 'terrain-geodata.bin.gz'), 'wb') as f:
        f.write(data)
    # What rises above the plain, for a quick answer everywhere else: west of `split` it begins farther north than east of
    # it, where the cities are
    zs, xs = np.nonzero(h)
    split = int(world_box(FLAT_LANDS[0]).bounds[0] // CELL) * CELL
    north = lambda on: Z0 + (int(zs[on].min()) - 1) * CELL
    west = X0 + xs * CELL <= split
    raised = {'minX': X0 + (int(xs.min()) - 1) * CELL, 'maxX': X0 + (int(xs.max()) + 1) * CELL, 'maxZ': Z0 + (int(zs.max()) + 1) * CELL,
              'split': split, 'west': north(west), 'east': north(~west)}
    head = {'cell': CELL, 'x0': X0, 'z0': Z0, 'cols': h.shape[1], 'rows': h.shape[0], 'square': SQUARE, 'steps': STEPS, 'tone': TONE_CELL // CELL, 'raised': raised}
    with open(os.path.join(out, 'terrain-geodata.js'), 'w') as f:
        text = json.dumps(head).replace('"', '')
        f.write(MODULE.replace('@NOTICE', NOTICE[0].upper() + NOTICE[1:]).replace('@LIABILITY', LIABILITY).replace('@COLOUR', COLOUR_NOTICE).replace('@HEAD', text))
    print(f'[terrain] {h.shape[1]} x {h.shape[0]} nodes, {np.count_nonzero(h)} raised, up to {h.max():.1f} m, {len(data) / 1e3:.0f} kB; {raised}')


def report(h, used):
    m = h
    gx, gz = np.diff(m, axis=1) / CELL, np.diff(m, axis=0) / CELL
    for name, on in (('with streets or houses', used), ('without', ~used)):
        s = np.abs(np.concatenate([gx[(on[:, 1:] & on[:, :-1]) & (m[:, 1:] > 0)], gz[(on[1:] & on[:-1]) & (m[1:] > 0)]]))
        print(f'[terrain] slopes {name}: ' + ', '.join(f'{q}% below {np.percentile(s, q) * 100:.1f}%' for q in (50, 90, 99)) + f', steepest {s.max() * 100:.0f}%')


def preview(h, path):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.colors import LightSource
    fig, ax = plt.subplots(figsize=(12, 24))
    ax.imshow(LightSource(315, 40).shade(h, plt.get_cmap('terrain'), vert_exag=4, dx=CELL, dy=CELL, vmin=-15, vmax=60, blend_mode='soft'), extent=(X0, X1, Z1, Z0))
    fig.savefig(path, dpi=90, bbox_inches='tight')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--dem', metavar='DIR', default=os.path.join(tempfile.gettempdir(), 'roam-bahrain-satellites'), help='where the satellite data is, or goes')
    ap.add_argument('--out', metavar='DIR', default=os.path.join(ROOT, 'js'), help='write the module here instead of js/')
    ap.add_argument('--preview', metavar='FILE.png', help='draw the hills')
    args = ap.parse_args()
    h, used, *_ = build(args.dem)
    kept, codes = encode(h)
    write(kept, codes, *tones(args.dem), args.out)
    bends = [np.abs(kept[m] - (kept[a] + kept[b]) / 2) > 0 for m, a, b in halvings(h.shape)]
    print(f'[terrain] {np.abs(kept - h).max():.2f} m off at most; {sum(b.sum() for b in bends) / np.count_nonzero(kept) * 100:.0f}% of the raised nodes are bends')
    report(h, used)
    if args.preview:
        preview(h, args.preview)


if __name__ == '__main__':
    main()
