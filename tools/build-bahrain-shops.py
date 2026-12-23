#!/usr/bin/env python3
"""Puts the shops of tools/data/bahrain/places.parquet on the shop fronts of the game and writes js/shop-geodata.js.

    pip install pyarrow numpy shapely
    python3 tools/build-bahrain-shops.py [--places FILE] [--out FILE]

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
SAME = 3 # fronts one name may have: every branch of a chain and cash agency would be too much


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--places', default=os.path.join(HERE, 'data', 'bahrain', 'places.parquet'))
    ap.add_argument('--out', default=os.path.join(HERE, '..', 'js', 'shop-geodata.js'))
    args = ap.parse_args()
    # The first zone's shops come first, so that a chain's branches in another one take none of its places
    zone_of = lambda r: next((i for i, (_, _, (w, s, e, n)) in enumerate(ZONES) if w <= r['lon'] <= e and s <= r['lat'] <= n), 0)
    rows = sorted(pq.read_table(args.places).to_pylist(), key=lambda r: (zone_of(r), -r['confidence'], r['id']))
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
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, 'places.json')
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(places, f, ensure_ascii=False)
        subprocess.run(['node', os.path.join(HERE, 'place-bahrain-shops.mjs'), path, os.path.abspath(args.out)], check=True)


if __name__ == '__main__':
    main()
