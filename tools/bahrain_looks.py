"""Which look a building gets: the style and tint indices of js/building-styles.js, for tools/build-bahrain.py.

Hardly any facade is mapped in Bahrain, so the style follows what is: the building's class, its size and height and the
neighbourhood it stands in. The mix within a neighbourhood is random, but fixed by the building's place, so it stays the
same from one run to the next. Buildings known from photographs are listed in tools/data/bahrain/building-looks.csv.
"""
import csv
import os
import re
import zlib

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
_js = open(os.path.join(HERE, '..', 'js', 'building-styles.js')).read()
STYLES = re.findall(r"^  '(\w+)'", _js, re.M)
_districts = [(k, float(x), float(z)) for x, z, k in re.findall(r"\{ id: '\w+',.*?x: (-?\d+), z: (-?\d+), kind: '(\w+)' \}", open(os.path.join(HERE, '..', 'js', 'city-config.js')).read())]

# Share of the styles by neighbourhood (js/city-config.js DISTRICTS) from the height given on
MIX = {
    'old': [(0, {'old': 1}), (16, {'flats': 0.6, 'old': 0.2, 'office': 0.2}), (34, {'tower': 0.6, 'office': 0.2, 'silver': 0.2})],
    'midrise': [(0, {'villa': 0.8, 'old': 0.2}), (10, {'flats': 0.8, 'office': 0.12, 'villa': 0.08}), (34, {'tower': 0.65, 'silver': 0.15, 'glass': 0.1, 'office': 0.1})],
    'towers': [(0, {'villa': 0.5, 'office': 0.5}), (10, {'office': 0.5, 'flats': 0.25, 'glass': 0.15, 'silver': 0.1}), (34, {'glass': 0.38, 'silver': 0.24, 'dark': 0.14, 'tower': 0.24})],
    'waterfront': [(0, {'villa': 0.85, 'office': 0.15}), (10, {'flats': 0.6, 'office': 0.2, 'silver': 0.2}), (34, {'tower': 0.6, 'silver': 0.2, 'glass': 0.2})],
    'suburb': [(0, {'villa': 1}), (10, {'flats': 0.85, 'office': 0.15}), (34, {'tower': 0.7, 'silver': 0.3})], # planned towns of the last decades
}
# The colours each style comes in, most common first (js/building-styles.js WALL_TINTS, GLASS_TINTS)
TINTS = {'villa': [1, 0, 2, 14, 3, 4, 13], 'old': [1, 2, 0, 5, 3, 11, 12, 6, 13], 'flats': [1, 2, 0, 3, 4, 8, 13, 5], 'office': [8, 3, 1, 15, 9, 7],
         'tower': [0, 1, 14, 8, 2, 3], 'glass': [0, 1, 2, 9, 11, 3], 'dark': [4, 6, 5, 7], 'silver': [8, 1, 10, 9], 'hall': [1, 8, 0, 15, 3], 'mosque': [0, 1, 14, 2],
         'landmark': [0]}
SHED = {'warehouse', 'industrial', 'carport', 'roof', 'parking', 'hangar', 'garage', 'garages', 'storage_tank', 'stadium', 'grandstand', 'sports_hall', 'shed', 'service'}
WORK = {'commercial', 'office', 'retail', 'hospital', 'school', 'university', 'public', 'government', 'post_office', 'library'}
HOME = {'apartments', 'residential', 'house', 'terrace', 'semidetached_house'}


def look(shape, height, cls):
    """(style, tint) of a building: `shape` its outline in metres, `cls` its class on the map ('' if none)."""
    c = shape.centroid
    rand = np.random.default_rng(zlib.crc32(f'{c.x:.0f},{c.y:.0f}'.encode()))
    district = min(_districts, key=lambda d: (d[1] - c.x) ** 2 + (d[2] - c.y) ** 2)[0]
    a, b = rand.random(2)
    if cls == 'mosque':
        style = 'mosque'
    elif height < 25 and (cls in SHED or (district != 'suburb' and shape.area > (2600 if height < 12 else 6000))): # (there, long rows of houses)
        style = 'hall'
    else:
        mix = dict([m for least, m in MIX[district] if height >= least][-1])
        if cls in WORK:
            mix = {k: v * (0.1 if k in ('villa', 'flats', 'tower') else 1) for k, v in mix.items()}
        elif cls == 'hotel':
            mix = {'tower': 0.7, 'silver': 0.3} if height >= 24 else {'flats': 0.5, 'office': 0.5}
        elif cls in HOME:
            mix = {k: v * (0.1 if k in ('office', 'glass', 'dark', 'silver') else 1) for k, v in mix.items()}
        style = list(mix)[int(np.searchsorted(np.cumsum(list(mix.values())), a * sum(mix.values())))]
    tints = TINTS[style]
    return STYLES.index(style), tints[int(len(tints) * b ** 1.6)]


def known(path):
    """building-looks.csv: [(lon, lat, style, tint)]"""
    with open(path, newline='') as f:
        return [(float(r['lon']), float(r['lat']), STYLES.index(r['style']), int(r['tint'])) for r in csv.DictReader(line for line in f if not line.startswith('#'))]
