#!/usr/bin/env python3
"""Puts the shops of tools/data/bahrain/places.parquet on the shop fronts of the game and writes js/areas/<id>-shops.json
for every full-detail area (ZONES in bahrain_common.py), or for those named with --only.

    pip install pyarrow numpy shapely
    python3 tools/build-bahrain-shops.py [--only AREA ...] [--places FILE] [--out DIR]

Run it again after build-bahrain.py has changed the buildings or js/building-details.js the shop fronts: the shops are
stored by the middle of their front. Finding the fronts is left to the game's own code (place-bahrain-shops.mjs, Node 22).
"""
import argparse
import json
import os
import re
import subprocess
import tempfile

import pyarrow.parquet as pq
import shapely

from bahrain_common import ZONES, to_world

HERE = os.path.dirname(os.path.abspath(__file__))
SAME = 3 # fronts one name may have in an area: every branch of a chain and cash agency would be too much


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--places', default=os.path.join(HERE, 'data', 'bahrain', 'places.parquet'))
    ap.add_argument('--out', metavar='DIR', default=os.path.join(HERE, '..', 'js', 'areas'), help='write the files here instead of js/areas')
    ap.add_argument('--only', metavar='AREA', nargs='+', help='just these areas (ids of ZONES)')
    args = ap.parse_args()
    rows = sorted(pq.read_table(args.places).to_pylist(), key=lambda r: (-r['confidence'], r['id']))
    for id_, _, (w, s, e, n) in ZONES:
        if args.only and id_ not in args.only:
            continue
        own = [r for r in rows if w <= r['lon'] <= e and s <= r['lat'] <= n]
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'places.json')
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(choose(own), f, ensure_ascii=False)
            subprocess.run(['node', os.path.join(HERE, 'place-bahrain-shops.mjs'), id_, path, os.path.abspath(args.out)], check=True)


def choose(rows):
    """The places of an area, those of the same name written the same way and at most SAME of them"""
    if not rows: # (the desert)
        return []
    points = shapely.get_coordinates(to_world(shapely.points([(r['lon'], r['lat']) for r in rows])))
    places, times = [], {}
    for r, (x, z) in zip(rows, points):
        # Written the same way everywhere, a chain takes one place in the atlas of signs
        key = re.sub(r'\W', '', (r['english'] or r['arabic']).lower())
        first = times.setdefault(key, [])
        if len(first) == SAME:
            continue
        first.append(r)
        r = {**first[0], 'x': x, 'z': z, 'confidence': r['confidence']}
        places.append({'x': round(float(x), 2), 'z': round(float(z), 2), 'confidence': round(r['confidence'], 2), 'kind': r['kind'],
                       'arabic': r['arabic'], 'english': r['english']})
    return places


if __name__ == '__main__':
    main()
