"""Shared by fetch-bahrain.py and build-bahrain.py: the world frame and the snapshot's geometry encoding."""
import math

import numpy as np
import shapely

# World origin: the gate of Bab Al Bahrain. x = east, z = south, metres; -z is true north.
ORIGIN_LAT, ORIGIN_LON = 26.2340, 50.5756
# Full-detail areas: id, name, degrees (west, south, east, north). They are rectangles that share whole stretches of their
# sides, down to the last digit, so that a road leaves one where it enters the next. Where a side was free to move, it is
# where it cuts the fewest buildings and runs along no road, crosses the main ones away from their junctions, and does
# not part a landmark, a bridge or an old town; what decided each is noted. The game loads one area at a time, and one
# should not have many more than 8,000 buildings
ZONES = [
    # Central Manama, Reef Island and Bahrain Bay (Reef Island's only road leaves to the west)
    ('manama', 'Central Manama', (50.5560, 26.2220, 50.6050, 26.2555)),
    # The mall, the hotels, the beaches and their breakwaters, and the part of Diyar Al Muharraq behind them: from the
    # causeway at the Grand Mosque to Al Naseem Road, just south of the canals dug since the map was drawn
    ('marassi', 'Marassi Al Bahrain', (50.63445, 26.29357, 50.65186, 26.31334)),

    # The rest of Manama, round the centre. Seef: from the shore west of Bahrain Fort and its museum to the malls. Its
    # southern side goes on from the centre's, north of the interchange of Budaiya Highway and the motorway
    ('seef', 'Seef and Bahrain Fort', (50.51507, 26.2220, 50.5560, 26.25115)),
    # Down to the whole cloverleaf of the two highways. East: between the ramps at Tubli and the lanes of Bilad Al Qadeem
    ('jidhafs', 'Jidhafs and Bilad Al Qadeem', (50.51507, 26.19149, 50.55498, 26.2220)),
    # South: past the end of the bridge to Sitra. East: leaves the hospital whole, and crosses no main road at a junction
    ('salmaniya', 'Salmaniya and Zinj', (50.55498, 26.19257, 50.58395, 26.2220)),
    ('adliya', 'Adliya and Al Fateh', (50.58395, 26.19257, 50.6050, 26.2220)),
    # West: goes on from the centre's eastern side, or the towers north of 26.2220 would be left out. East: on the shore,
    # where the causeway to Hidd has not yet begun to rise
    ('juffair', 'Juffair', (50.6050, 26.19257, 50.62476, 26.22949)),

    # Muharraq. Its western side is the centre's again: east of the junctions of Ghous Highway, west of the old town
    ('busaiteen', 'Busaiteen', (50.5730, 26.2555, 50.6050, 26.30169)),
    # The ring road in the fields west of Dair, and Dair itself. East: the gap between Dair and Samaheej
    ('dair', 'Dair', (50.6050, 26.28077, 50.63141, 26.29565)),
    # North: Marassi's southern side. South: the northern end of the runway
    ('galali', 'Samaheej and Galali', (50.63141, 26.28077, 50.65655, 26.29357)),
    # The runway but for the last 200 m of its safety strip. South: just north of Arad Highway, above the old town
    ('airport', 'Bahrain International Airport', (50.6050, 26.26283, 50.65655, 26.28077)),
    # East: across the water, past the interchange between the old town and Arad
    ('muharraq', 'Old Muharraq', (50.6050, 26.23942, 50.62476, 26.26283)),
    # Arad with its fort, Halat Al Sulta and the bridge of the southern causeway, whole. East: beyond Avenue 46, the only
    # street that all of Arad's lead to
    ('arad', 'Arad', (50.62476, 26.21685, 50.64126, 26.26283)),
    ('hidd', 'Hidd', (50.64126, 26.22194, 50.68439, 26.26283)),
    # Amwaj, Dilmunia and the new part of Galali with the interchange that leads to them
    ('amwaj', 'Amwaj and Dilmunia', (50.65655, 26.26283, 50.68269, 26.30576)),

    # On their own. East Riffa: the fort and its valley, up to the interchange of King Hamad Highway
    ('riffa', 'Riffa', (50.55102, 26.10818, 50.5947, 26.13204)),
    # The circuit and the exhibition centre, with the roads round both; west of the air base
    ('circuit', 'Bahrain International Circuit', (50.49128, 26.02275, 50.52136, 26.04125)),
    # The desert between the two roads that pass the tree
    ('treeoflife', 'Tree of Life', (50.56649, 25.98227, 50.59422, 26.00628)),
    # From the border island, at whose western end the world ends, over Umm an Nasan to the whole cloverleaf at Al Jasra: the
    # first place to turn round and drive back over both bridges
    ('causeway', 'King Fahd Causeway and Al Jasra', (50.30978, 26.16585, 50.47172, 26.19221))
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
