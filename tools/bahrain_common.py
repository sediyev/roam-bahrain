"""Shared by fetch-bahrain.py and build-bahrain.py: the world frame and the snapshot's geometry encoding."""
import math

import numpy as np
import shapely

# World origin: the gate of Bab Al Bahrain. x = east, z = south, metres; -z is true north.
ORIGIN_LAT, ORIGIN_LON = 26.2340, 50.5756
# Full-detail areas: id, name, degrees (west, south, east, north). Their edges are where they cut the fewest roads badly
ZONES = [
    # Central Manama, Reef Island and Bahrain Bay (Reef Island's only road leaves to the west)
    ('manama', 'Central Manama', (50.5560, 26.2220, 50.6050, 26.2555)),
    # The mall, the hotels, the beaches and their breakwaters, and the part of Diyar Al Muharraq behind them: from the
    # causeway at the Grand Mosque to Al Naseem Road, just south of the canals dug since the map was drawn
    ('marassi', 'Marassi Al Bahrain', (50.63445, 26.29357, 50.65186, 26.31334))
]
COUNTRY = (50.30, 25.55, 50.85, 26.36)

_A, _E2 = 6378137.0, 6.69437999014e-3
_s = math.sin(math.radians(ORIGIN_LAT))
KX = math.radians(1) * _A / math.sqrt(1 - _E2 * _s * _s) * math.cos(math.radians(ORIGIN_LAT))
KZ = math.radians(1) * _A * (1 - _E2) / (1 - _E2 * _s * _s) ** 1.5


def to_world(geoms):
    """Longitude/latitude geometries -> world metres (the maths of createFrame in tools/build-osm.mjs)."""
    return shapely.transform(geoms, lambda p: np.c_[(p[:, 0] - ORIGIN_LON) * KX, -(p[:, 1] - ORIGIN_LAT) * KZ])


def to_lonlat(geoms):
    """World metres -> longitude/latitude."""
    return shapely.transform(geoms, lambda p: np.c_[p[:, 0] / KX + ORIGIN_LON, ORIGIN_LAT - p[:, 1] / KZ])


def world_box(bounds):
    w, s, e, n = bounds
    return shapely.box((w - ORIGIN_LON) * KX, -(n - ORIGIN_LAT) * KZ, (e - ORIGIN_LON) * KX, -(s - ORIGIN_LAT) * KZ)


def zone_boxes():
    """[(id, name, its rectangle in world metres)]"""
    return [(id_, name, world_box(bounds)) for id_, name, bounds in ZONES]


# Snapshot geometries: integer deltas of 1e-7 degrees, a fraction of the size of WKB. Parts are ring lengths, a new
# polygon starting at each negative one.
SCALE = 1e7


def encode(geom):
    parts, coords = [], []

    def add(line, first):
        c = np.rint(np.asarray(line.coords)[:, :2] * SCALE).astype(np.int64)
        parts.append(-len(c) if first else len(c))
        coords.append(c)

    for g in getattr(geom, 'geoms', [geom]):
        if g.geom_type == 'Polygon':
            add(g.exterior, True)
            for hole in g.interiors:
                add(hole, False)
        else:
            add(g, True)
    flat = np.concatenate(coords)
    delta = np.diff(flat, axis=0, prepend=np.zeros((1, 2), np.int64))
    return parts, delta.ravel().tolist()


def decode(kind, parts, delta):
    pts = np.cumsum(np.asarray(delta, np.int64).reshape(-1, 2), axis=0) / SCALE
    out, i = [], 0
    for n in parts:
        ring = pts[i:i + abs(n)]
        i += abs(n)
        if n < 0:
            out.append([ring])
        else:
            out[-1].append(ring)
    if kind == 'point':
        return shapely.Point(out[0][0][0])
    if kind == 'line':
        return shapely.LineString(out[0][0]) if len(out) == 1 else shapely.MultiLineString([o[0] for o in out])
    polys = [shapely.Polygon(o[0], o[1:]) for o in out]
    return polys[0] if len(polys) == 1 else shapely.MultiPolygon(polys)


def kind_of(geom):
    t = geom.geom_type
    return 'point' if t == 'Point' else 'line' if 'Line' in t else 'polygon'
