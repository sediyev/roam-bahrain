#!/usr/bin/env python3
"""Downloads the open data behind Slop Bahrain and saves a trimmed snapshot in tools/data/bahrain/.

    pip install pyarrow shapely numpy scipy scikit-learn fsspec aiohttp requests
    python3 tools/fetch-bahrain.py [--cache DIR] [--no-atlas] [--out DIR]

Sources
  Overture Maps (roads, buildings, land, water, land use, infrastructure): OpenStreetMap, Microsoft ML Buildings and, for a few
  hundred road segments, TomTom, ODbL
  GlobalBuildingAtlas LoD1 (TU Munich: building heights, and outlines Overture lacks), listed as CC BY-NC 4.0: non-commercial use only

Both are parquet on public S3, read by HTTP range requests using the row groups' bounding boxes. Overture deletes old
releases, so build-bahrain.py works from the snapshot and this script only has to run again to update it.

Heights: about 1% of Bahrain's buildings have a height or a number of floors on record. Those are kept. The others get an
estimate from a random forest trained on the recorded ones, from the atlas height, the footprint's size and shape, the
building's class, how tall its neighbours are and where it stands. --no-atlas leaves the atlas and its licence out: its
extra buildings are then missing, and the estimates are learned from the recorded heights alone, and are clearly worse.
"""
import argparse
import concurrent.futures as cf
import os
import re
import time
import urllib.parse

import fsspec
import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import requests
import shapely
from scipy.spatial import cKDTree

from bahrain_common import COUNTRY, encode, kind_of, to_lonlat, to_world

RELEASE = '2026-12-16.0'
OVERTURE = 'https://overturemaps-us-west-2.s3.amazonaws.com'
ATLAS = 'https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/tge-labs/globalbuildingatlas-lod1/e050_n30_e055_n25.parquet'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'bahrain')
TYPES = ['transportation/segment', 'base/land', 'base/land_use', 'base/infrastructure', 'base/water', 'buildings/building', 'buildings/building_part']
POND = 1500 # m²: lakes, lagoons and basins from this size on are cut out of the land
STOREY = 3.5


def list_keys(prefix):
    keys, token = [], None
    while True:
        url = f'{OVERTURE}/?list-type=2&prefix={urllib.parse.quote(prefix)}'
        if token:
            url += f'&continuation-token={urllib.parse.quote(token)}'
        text = requests.get(url, timeout=60).text
        keys += re.findall(r'<Key>([^<]+\.parquet)</Key>', text)
        more = re.search(r'<NextContinuationToken>([^<]+)<', text)
        if not more:
            return keys
        token = more.group(1)


def read_bbox(url):
    """The rows of a parquet file overlapping Bahrain, or None."""
    w, s, e, n = COUNTRY
    for attempt in range(4):
        try:
            f = pq.ParquetFile(fsspec.filesystem('https').open(url, block_size=1 << 20))
            md = f.metadata
            col = {md.schema.column(i).path: i for i in range(md.num_columns)}
            hit = []
            for g in range(md.num_row_groups):
                stats = lambda c: md.row_group(g).column(col['bbox.' + c]).statistics
                if not (stats('xmin').min > e or stats('xmax').max < w or stats('ymin').min > n or stats('ymax').max < s):
                    hit.append(g)
            if not hit:
                return None
            t = f.read_row_groups(hit)
            b = lambda c: pc.struct_field(t['bbox'], c)
            t = t.filter(pc.and_(pc.and_(pc.less(b('xmin'), e), pc.greater(b('xmax'), w)), pc.and_(pc.less(b('ymin'), n), pc.greater(b('ymax'), s))))
            return t if t.num_rows else None
        except Exception as error:
            last = error
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f'{url}: {last}')


def cached(cache, name, load):
    path = os.path.join(cache, name + '.parquet') if cache else None
    if path and os.path.exists(path):
        return pq.read_table(path)
    t0 = time.time()
    table = load()
    if path:
        os.makedirs(cache, exist_ok=True)
        pq.write_table(table, path)
    print(f'[fetch] {name}: {table.num_rows:,} rows in {time.time() - t0:.0f} s', flush=True)
    return table


def overture(kind):
    theme, typ = kind.split('/')
    keys = list_keys(f'release/{RELEASE}/theme={theme}/type={typ}/')
    with cf.ThreadPoolExecutor(24) as pool:
        tables = [t for t in pool.map(read_bbox, [f'{OVERTURE}/{urllib.parse.quote(k, safe="/=-_.")}' for k in keys]) if t is not None]
    return pa.concat_tables(tables, promote_options='permissive')


def english(row):
    names = row.get('names') or {}
    return dict(names.get('common') or []).get('en') or names.get('primary') or ''


def arabic(row):
    names = row.get('names') or {}
    return dict(names.get('common') or []).get('ar') or names.get('primary') or ''


def atlas_heights(P, area, atlas):
    """Area-weighted height and variance of the atlas buildings covering each footprint (NaN where under 30% is)."""
    Q = shapely.make_valid(to_world(shapely.from_wkb(atlas['geometry'].to_numpy(zero_copy_only=False))))
    height, var = atlas['height'].to_numpy().astype(float), atlas['var'].to_numpy().astype(float)
    i, j = shapely.STRtree(Q).query(P, predicate='intersects')
    cover = shapely.area(shapely.intersection(P[i], Q[j]))
    keep = (cover > 0.3 * area[i]) & (height[j] > 0)
    i, j, cover = i[keep], j[keep], cover[keep]
    total = np.bincount(i, cover, len(P))
    mean = lambda v: np.where(total > 0, np.bincount(i, cover * v[j], len(P)) / np.maximum(total, 1e-9), np.nan)
    return mean(height), mean(var)


def left_out(P, atlas, parking):
    """Buildings of the atlas (longitude/latitude) that Overture has nothing for: mostly Microsoft's detections in the old
    town, whose blocks would be half empty without them. Shades over parked cars and shapes without any height are not
    buildings; what reaches onto a mapped building or a road is cut off here and in build-bahrain.py."""
    G = shapely.make_valid(shapely.from_wkb(atlas['geometry'].to_numpy(zero_copy_only=False)))
    Q, height = to_world(G), atlas['height'].to_numpy().astype(float)
    area = shapely.area(Q)
    try_ = np.flatnonzero((area > 40) & (height >= 3))
    tree = shapely.STRtree(P)
    i, j = tree.query(Q[try_], predicate='intersects')
    taken = np.bincount(i, shapely.area(shapely.intersection(Q[try_][i], P[j])), len(try_))
    try_ = try_[taken < 0.2 * area[try_]]
    box = shapely.get_coordinates(shapely.minimum_rotated_rectangle(Q[try_])).reshape(-1, 5, 2)
    a, b = np.hypot(*(box[:, 1] - box[:, 0]).T), np.hypot(*(box[:, 2] - box[:, 1]).T)
    strip = (np.minimum(a, b) < 18) & (np.maximum(a, b) > 3 * np.minimum(a, b)) & (height[try_] < 6)
    i, j = shapely.STRtree(parking).query(Q[try_], predicate='intersects')
    parked = np.bincount(i, shapely.area(shapely.intersection(Q[try_][i], parking[j])), len(try_)) > 0.4 * area[try_]
    out = []
    for k in try_[~strip & ~parked]:
        rest = Q[k]
        near = tree.query(rest, predicate='intersects')
        if len(near):
            rest = shapely.make_valid(rest.difference(shapely.union_all(P[near]).buffer(0.2)))
        rest = max((g for g in shapely.get_parts(rest) if g.geom_type == 'Polygon'), key=lambda g: g.area, default=None)
        if rest is not None and rest.area > 40:
            out.append(rest)
    return np.array(out)


def estimate_heights(P, area, tagged, classes, atlas, var, mapped):
    """Learned from the first `mapped` buildings, and from what stands around them: the others only get an estimate."""
    from sklearn.ensemble import RandomForestRegressor
    c = shapely.get_coordinates(shapely.centroid(P))
    per = shapely.length(P)
    known = np.isfinite(tagged) & (tagged > 2)
    kinds = {k: i for i, k in enumerate(sorted(set(classes)))}
    code = np.array([kinds[k] for k in classes])
    near = cKDTree(c[:mapped])
    filled = np.where(np.isfinite(atlas), atlas, np.nanmedian(atlas[:mapped]) if np.isfinite(atlas).any() else 0)
    dist, idx = near.query(c, 24, workers=-1)
    ok = dist < 80
    around = np.where(ok, filled[idx], np.nan)
    around[~ok.any(1), 0] = filled[~ok.any(1)] # nobody around: like itself
    base = np.c_[np.log(area), area / per ** 2, c, ok.sum(1), code, np.nanmedian(around, 1), np.nanmax(around, 1)]
    # One mapper gave a whole neighbourhood a blanket 8 m: true enough, but not worth outvoting everybody else
    weight = np.where(tagged == 8, 0.15, 1.0)
    out = np.full(len(P), np.nan)
    has = np.isfinite(atlas)
    if not has.any():
        base = base[:, :6]

    def fit(features, train, target, use, weights):
        model = RandomForestRegressor(300, min_samples_leaf=3, n_jobs=-1, random_state=0)
        model.fit(features[train], np.log(target[train]), sample_weight=weights[train])
        out[use] = np.exp(model.predict(features[use]))
    if not has.any():
        fit(base, known, tagged, ~has, weight)
        return tidy(out, area)
    fit(np.c_[base, atlas, var], known & has, tagged, has, weight)
    # Without an atlas height, learn from every building that now has one: the recorded ones alone are mostly towers
    target = np.where(known, tagged, out)
    sample = np.flatnonzero(np.isfinite(target[:mapped]))
    sample = np.random.default_rng(0).choice(sample, min(30000, len(sample)), replace=False)
    fit(base, sample, target, ~has, np.ones(len(P)))
    return tidy(out, area)


def tidy(heights, area):
    # A shed or a kiosk is a storey, whatever stands next to it
    return np.clip(np.where(area < 40, np.minimum(heights, 4.0), heights), 3.0, 90.0)


def geometry_columns(geoms):
    enc = [encode(g) for g in geoms]
    return {'kind': pa.array([kind_of(g) for g in geoms]).dictionary_encode(),
            'parts': pa.array([e[0] for e in enc], pa.list_(pa.int32())),
            'delta': pa.array([e[1] for e in enc], pa.list_(pa.int32()))}


def save(out, name, columns):
    table = pa.table(columns)
    path = os.path.join(out, name + '.parquet')
    pq.write_table(table, path, compression='zstd', compression_level=19, use_dictionary=False,
                   column_encoding={'delta.list.element': 'DELTA_BINARY_PACKED'})
    print(f'[fetch] wrote {name}: {table.num_rows:,} rows, {os.path.getsize(path) / 1e6:.1f} MB', flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--cache', help='keep the raw downloads here and reuse them')
    ap.add_argument('--no-atlas', action='store_true', help='do not use the heights of GlobalBuildingAtlas')
    ap.add_argument('--out', default=OUT, help='write the snapshot here')
    args = ap.parse_args()
    cache = args.cache
    os.makedirs(args.out, exist_ok=True)
    T = {k: cached(cache, k.replace('/', '_'), lambda k=k: overture(k)).to_pylist() for k in TYPES}

    # Buildings, with a height each
    B = T['buildings/building']
    G = shapely.make_valid(np.array([shapely.from_wkb(b['geometry']) for b in B]))
    poly = np.array([g.geom_type in ('Polygon', 'MultiPolygon') for g in G])
    B, G = [b for b, k in zip(B, poly) if k], G[poly]
    P = to_world(G)
    mapped = len(P)
    if not args.no_atlas:
        parking = [shapely.from_wkb(f['geometry']) for f in T['base/infrastructure'] if f['class'] == 'parking']
        parking = to_world(shapely.make_valid(np.array([g for g in parking if 'Polygon' in g.geom_type])))
        more = left_out(P, cached(cache, 'gba', lambda: read_bbox(ATLAS)), parking)
        print(f'[fetch] {len(more):,} buildings of the atlas that Overture lacks')
        P = np.concatenate([P, more])
        G = np.concatenate([G, to_lonlat(more)])
        B += [{'height': None, 'num_floors': None, 'class': '', 'names': None}] * len(more)
    area = shapely.area(P)
    num = lambda k: np.array([b[k] or np.nan for b in B], float)
    tagged = np.where(np.isfinite(num('height')), num('height'), num('num_floors') * STOREY)
    classes = [b['class'] or '' for b in B]
    a, v = (np.full(len(P), np.nan),) * 2 if args.no_atlas else atlas_heights(P, area, cached(cache, 'gba', lambda: read_bbox(ATLAS)))
    estimate = estimate_heights(P, area, tagged, classes, a, v, mapped)
    recorded = np.isfinite(tagged) & (tagged > 2)
    print(f'[fetch] heights: {recorded.sum():,} recorded, {(np.isfinite(a) & ~recorded).sum():,} from the atlas and the model, {(~np.isfinite(a) & ~recorded).sum():,} from the model alone')
    source = np.where(recorded, 0, np.where(np.isfinite(a), 1, 2))
    source[mapped:] = 3 # an outline from the atlas: its height is an estimate too
    save(args.out, 'buildings', {**geometry_columns(G), 'height': pa.array(np.where(recorded, tagged, estimate).round(1), pa.float32()),
                       'source': pa.array(source, pa.int8()),
                       'class': pa.array(classes), 'name': pa.array([english(b) for b in B])})
    parts = [p for p in T['buildings/building_part'] if (p['height'] or 0) > 0 and shapely.from_wkb(p['geometry']).geom_type == 'Polygon']
    save(args.out, 'parts', {**geometry_columns([shapely.from_wkb(p['geometry']) for p in parts]), 'height': pa.array([p['height'] for p in parts], pa.float32()),
                   'base': pa.array([p.get('min_height') or 0 for p in parts], pa.float32())})

    # Roads: class, one-way direction (+1 along the line, -1 against it), where they are bridges, their junctions
    R = [r for r in T['transportation/segment'] if r['subtype'] == 'road' and r['class']]
    number = {}
    cid = lambda c: number.setdefault(c, len(number))

    def flag_ranges(r, flag):
        return [x for f in r['road_flags'] or [] if flag in f['values'] for x in (f['between'] or [0.0, 1.0])]

    def direction(r):
        denied = [(q.get('when') or {}).get('heading') for q in r['access_restrictions'] or [] if q['access_type'] == 'denied']
        return 1 if 'backward' in denied else -1 if 'forward' in denied else 0
    save(args.out, 'roads', {**geometry_columns([shapely.from_wkb(r['geometry']) for r in R]), 'class': pa.array([r['class'] for r in R]),
                   'subclass': pa.array([r['subclass'] or '' for r in R]), 'name': pa.array([english(r) for r in R]), 'arabic': pa.array([arabic(r) for r in R]),
                   'dir': pa.array([direction(r) for r in R], pa.int8()),
                   'nodes': pa.array([[cid(c['connector_id']) for c in r['connectors']] for r in R], pa.list_(pa.int32())),
                   'at': pa.array([[c['at'] for c in r['connectors']] for r in R], pa.list_(pa.float64())),
                   'bridge': pa.array([flag_ranges(r, 'is_bridge') for r in R], pa.list_(pa.float64())),
                   'tunnel': pa.array([bool(flag_ranges(r, 'is_tunnel')) for r in R]),
                   'building': pa.array([bool(flag_ranges(r, 'is_under_construction')) for r in R])})

    # Everything else on the ground
    F = []
    clip = shapely.box(*COUNTRY)
    for theme, wanted in (('base/land', None), ('base/land_use', None),
                          ('base/infrastructure', {'crossing', 'traffic_signals', 'street_lamp', 'parking', 'pier', 'breakwater', 'bus_stop', 'ferry_terminal', 'fountain', 'minaret',
                                                   'runway', 'taxiway', 'apron', 'stopway'}),
                          ('base/water', {'water', 'lake', 'lagoon', 'pond', 'reservoir', 'basin'})):
        for x in T[theme]:
            if wanted and x['class'] not in wanted:
                continue
            g = shapely.from_wkb(x['geometry'])
            if theme == 'base/water' and shapely.area(to_world(np.array([g])))[0] < POND:
                continue
            if not clip.contains(g):
                g = shapely.make_valid(g).intersection(clip) # the mainland, whole bays...
            if not g.is_empty and g.geom_type in ('Point', 'LineString', 'Polygon', 'MultiPolygon'):
                F.append((theme.split('/')[1], x['class'], english(x), g))
    save(args.out, 'features', {**geometry_columns([f[3] for f in F]), 'theme': pa.array([f[0] for f in F]), 'class': pa.array([f[1] for f in F]), 'name': pa.array([f[2] for f in F])})


if __name__ == '__main__':
    main()
