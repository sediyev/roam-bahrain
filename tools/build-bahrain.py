#!/usr/bin/env python3
"""Builds the runtime map data of Slop Bahrain from the snapshot in tools/data/bahrain/ (see fetch-bahrain.py).

    pip install pyarrow shapely numpy
    python3 tools/build-bahrain.py [--preview FILE.png] [--list-tall FILE.csv] [--out DIR]
    (the preview also needs matplotlib)

Writes js/bahrain-geodata.js (the full-detail zones, ZONES in bahrain_common.py: see its schema in the header it writes),
js/country-geodata.js and .bin.gz (the rest of the country, low detail), and hands buildings and trees to
tools/pack-bahrain.mjs, which writes js/building-geodata.* and js/tree-geodata.* in this project's usual formats. Every
zone is built on its own, so that a change to one leaves the others as they are.

Heights that are wrong can be corrected in tools/data/bahrain/height-overrides.csv: a row `lat,lon,height,name` sets the
height in metres of the building at that point. --list-tall writes the tallest estimated ones, which are worth checking.

Kerbs: every road is widened from its centreline to its class's width, or less where buildings stand closer than that
(widths are not mapped in Bahrain). What is left of the land between the roads is the raised blocks.
"""
import argparse
import collections
import csv
import gzip
import json
import math
import os
import re
import struct
import subprocess
import tempfile

import numpy as np
import pyarrow.parquet as pq
import shapely
from shapely import affinity
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import linemerge, substring, unary_union

from bahrain_looks import known, look
from bahrain_common import COUNTRY, KX, KZ, ORIGIN_LAT, ORIGIN_LON, decode, to_world, world_box, zone_boxes

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'tools', 'data', 'bahrain')
JS = os.path.join(ROOT, 'js')
CREDIT = '© OpenStreetMap contributors, Microsoft and TomTom (ODbL) via Overture Maps; heights based on GlobalBuildingAtlas, TU Munich (CC BY-NC 4.0)'

# Kerb-to-kerb width of one line on the map, metres: (one-way, two-way). Main roads are mapped as two one-way lines
WIDTH = {'motorway': (11.2, 15), 'trunk': (11.2, 15), 'primary': (10.6, 15), 'secondary': (9.2, 13), 'tertiary': (8, 9.4),
         'unclassified': (6.6, 7.4), 'residential': (6, 7), 'living_street': (5, 6)}
RANK = {k: i for i, k in enumerate(WIDTH)}
WALL_GAP = 1.2      # kept between a kerb and the nearest wall
SIDEWALK = 2.4      # paved strip inside the kerb; bare ground, grass or parking beyond
CORNER = 3.0        # kerb radius at junctions
BEACH_GAP = 30      # what is left of the land between a beach resort and the water, up to this width, is beach too
# Names only mapped in Arabic
NAMES = {'شارع الشيخ خليفة بن سلمان': 'Shaikh Khalifa Bin Salman Highway'}
LANDMARKS = [ # id, name in the data (of a building, or of a beach), label, short label, district
    ('bab', 'Bab Al Bahrain', 'Bab Al Bahrain', 'Bab Al Bahrain', 'Manama Souq'),
    ('bwtc', 'Bahrain World Trade Center', 'Bahrain World Trade Center', 'World Trade Center', 'Diplomatic Area'),
    ('bfh_east', 'BFH East Tower', 'Financial Harbour East Tower', 'BFH East', 'Financial Harbour'),
    ('bfh_west', 'BFH West Tower', 'Financial Harbour West Tower', 'BFH West', 'Financial Harbour'),
    ('fourseasons', 'Four Seasons Hotel Bahrain Bay', 'Four Seasons Hotel', 'Four Seasons', 'Bahrain Bay'),
    ('united', 'United Tower', 'United Tower', 'United Tower', 'Bahrain Bay'),
    ('avenues', 'The Avenues', 'The Avenues', 'The Avenues', 'Bahrain Bay'),
    ('museum', 'Bahrain National Museum', 'Bahrain National Museum', 'National Museum', 'Hoora'),
    ('theatre', 'Bahrain National Theatre', 'Bahrain National Theatre', 'National Theatre', 'Hoora'),
    ('goldcity', 'Gold City', 'Gold City', 'Gold City', 'Manama Souq'),
    ('market', 'Manama Central Market', 'Manama Central Market', 'Central Market', 'Naim'),
    ('moda', 'Moda Mall', 'Moda Mall', 'Moda Mall', 'Diplomatic Area'),
    ('galleria', 'Marassi Galleria', 'Marassi Galleria', 'Marassi Galleria', 'Marassi Al Bahrain'),
    ('marassibeach', 'Marassi Beach', 'Marassi Beach', 'Marassi Beach', 'Marassi Al Bahrain'),
    ('diyarmosque', 'Diyar Grand Mosque', 'Diyar Grand Mosque', 'Grand Mosque', 'Diyar Al Muharraq'),
]
FAR_LANDMARKS = [ # outside the full-detail zones: labels on the map only
    ('fort', 'Bahrain Fort', 50.52002, 26.2334), ('fateh', 'Al Fateh Grand Mosque', 50.5980, 26.2188), ('airport', 'Bahrain International Airport', 50.6334, 26.2704),
    ('bic', 'Bahrain International Circuit', 50.5108, 26.0321), ('tree', 'Tree of Life', 50.5829, 25.9941), ('causeway', 'King Fahd Causeway', 50.3358, 26.1825),
    ('seef', 'Seef Mall', 50.5368, 26.2326), ('citycentre', 'City Centre Bahrain', 50.5540, 26.2333), ('khamis', 'Al Khamis Mosque', 50.5486, 26.2083)]


# ---- Helpers --------------------------------------------------------------------------------------------------------
def load(name):
    t = pq.read_table(os.path.join(DATA, name + '.parquet')).to_pydict()
    geoms = np.array([decode(*g) for g in zip(t.pop('kind'), t.pop('parts'), t.pop('delta'))])
    return to_world(geoms), t


def polygons(g):
    if g is None or g.is_empty:
        return []
    if g.geom_type == 'Polygon':
        return [g]
    return [p for q in getattr(g, 'geoms', []) for p in polygons(q)]


def without_holes(p, out):
    """Cuts a polygon through its holes until none is left: the runtime's kerbs are simple outlines."""
    if p.area < 1:
        return
    if not p.interiors:
        out.append(p)
        return
    c = Polygon(p.interiors[0]).centroid
    x0, z0, x1, z1 = p.bounds
    wide = x1 - x0 > z1 - z0
    halves = (box(x0 - 1, z0 - 1, c.x, z1 + 1), box(c.x, z0 - 1, x1 + 1, z1 + 1)) if wide else (box(x0 - 1, z0 - 1, x1 + 1, c.y), box(x0 - 1, c.y, x1 + 1, z1 + 1))
    for h in halves:
        for q in polygons(p.intersection(h)):
            without_holes(q, out)


def simple_pieces(g, tolerance=0.12):
    out = []
    for p in polygons(g):
        without_holes(p, out)
    res = []
    for p in out:
        for q in polygons(shapely.make_valid(p.simplify(tolerance))):
            if q.area > 1 and not q.interiors:
                res.append(q)
    return res


def flat(coords, digits=1):
    a = np.round(np.asarray(coords)[:, :2], digits) + 0.0
    return [int(v) if v == int(v) else float(v) for v in a.ravel().tolist()]


def ring(r, digits=1):
    """A closed ring as flat x, z numbers, counterclockwise seen with x right and z up, without the repeated last point."""
    c = np.asarray(r.coords)[:-1]
    if not shapely.LinearRing(r).is_ccw:
        c = c[::-1]
    return flat(c, digits)


def rings(p, digits=1):
    return [ring(q, digits) for q in (p.exterior, *p.interiors)]


def overrides(geoms):
    """The rows of height-overrides.csv: [(row, the indices of the outlines among `geoms` at its point)]"""
    with open(os.path.join(DATA, 'height-overrides.csv'), newline='') as f:
        rows = list(csv.DictReader(line for line in f if not line.startswith('#')))
    tree = shapely.STRtree(geoms)
    return [(r, tree.query(to_world(np.array([Point(float(r['lon']), float(r['lat']))]))[0], predicate='within')) for r in rows]


def load_parts():
    """The snapshot's building parts; an override is meant for the tallest one at its point."""
    P, T = load('parts')
    for r, hit in overrides(P):
        if len(hit):
            T['height'][max(hit, key=lambda i: T['height'][i])] = float(r['height'])
    return P, T


def load_buildings():
    """The snapshot's buildings with the overrides applied (which count as recorded: source 0), but for those of parts."""
    B, T = load('buildings')
    parts = [len(hit) for _, hit in overrides(load('parts')[0])]
    for (r, hit), part in zip(overrides(B), parts):
        if not len(hit):
            raise SystemExit(f"height-overrides.csv: no building at {r['lat']}, {r['lon']} ({r['name']})")
        if not part:
            i = min(hit, key=lambda i: B[i].area) # (a hotel may stand within the outline of a whole complex)
            T['height'][i], T['source'][i] = float(r['height']), 0
    return B, T


# ---- Roads ----------------------------------------------------------------------------------------------------------
def label(name):
    name = NAMES.get(name.strip(), name.strip())
    return re.sub(r'^(طريق|شارع|ممر)\s*(\d+)$', r'Road \2', name)


def build_links(lines, R, keep, area):
    """Road centrelines cut at every junction: [{ a, b, line, cls, dir, name, arabic, bridge }], node positions."""
    pos, links = {}, []
    for i in keep:
        line, at, ids = lines[i], R['at'][i], R['nodes'][i]
        if line.length < 0.5:
            continue
        bridge = list(zip(R['bridge'][i][::2], R['bridge'][i][1::2]))
        for k in range(len(ids) - 1):
            if at[k + 1] - at[k] < 1e-9:
                continue
            piece = substring(line, at[k], at[k + 1], normalized=True)
            for q in polylines(piece.intersection(area)):
                c = np.asarray(q.coords)
                if q.length < 0.5:
                    continue
                ends = []
                for p, node, original in ((c[0], ids[k], piece.coords[0]), (c[-1], ids[k + 1], piece.coords[-1])):
                    key = node if math.hypot(p[0] - original[0], p[1] - original[1]) < 0.05 else ('cut', round(p[0], 1), round(p[1], 1))
                    ends.append(key)
                    pos.setdefault(key, (p[0], p[1]))
                mid = (at[k] + at[k + 1]) / 2
                links.append({'a': ends[0], 'b': ends[1], 'line': q, 'cls': R['class'][i], 'dir': R['dir'][i], 'name': label(R['name'][i]), 'arabic': R['arabic'][i],
                              'link': R['subclass'][i] == 'link', 'bridge': any(b0 <= mid <= b1 for b0, b1 in bridge)})
    return links, pos


def polylines(g):
    if g.is_empty:
        return []
    if g.geom_type == 'LineString':
        return [g]
    merged = linemerge(g) if g.geom_type == 'MultiLineString' else g
    return [p for p in getattr(merged, 'geoms', [merged]) if p.geom_type == 'LineString']


def meet_at_grade(links, pos):
    """The ground is flat: where a flyover crosses a road without a junction, give them one. Returns the links and the new
    crossings: {node: whether two main roads cross there}"""
    tree = shapely.STRtree([l['line'] for l in links])
    cuts = collections.defaultdict(list)
    made = {}

    def through(l, x):
        """Heading of l at x if it is a main road that goes on: not a ramp, which has no name, nor one lane of an
        interchange on several levels, where lights on the ground hold up more than they let through"""
        c, d = l['line'].coords, l['line'].project(x)
        if RANK[l['cls']] > RANK['secondary'] or not l['name'] or l['line'].length < 100:
            return None
        a, b = l['line'].interpolate(max(0, d - 5)), l['line'].interpolate(d + 5)
        return math.atan2(b.y - a.y, b.x - a.x)

    def crossed(A, B, x):
        a, b = through(A, x), through(B, x)
        return a is not None and b is not None and abs(math.sin(a - b)) > 0.7
    i, j = tree.query([l['line'] for l in links], predicate='crosses')
    for p, q in zip(i, j):
        if p >= q:
            continue
        A, B = links[p], links[q]
        if {A['a'], A['b']} & {B['a'], B['b']}:
            continue
        for x in getattr(A['line'].intersection(B['line']), 'geoms', [A['line'].intersection(B['line'])]):
            if x.geom_type != 'Point':
                continue
            node = next((k for l in (A, B) for k in (l['a'], l['b']) if math.hypot(pos[k][0] - x.x, pos[k][1] - x.y) < 8), None)
            if node is None:
                node = ('x', round(x.x, 1), round(x.y, 1))
                pos[node] = (x.x, x.y)
            made[node] = made.get(node, False) or crossed(A, B, x)
            for n, l in ((p, A), (q, B)):
                if node not in (l['a'], l['b']):
                    cuts[n].append((l['line'].project(x), node))
    out = []
    for n, l in enumerate(links):
        stops = [(0, l['a']), *sorted(cuts.get(n, []), key=lambda c: c[0]), (l['line'].length, l['b'])]
        for (s0, a), (s1, b) in zip(stops, stops[1:]):
            if a != b and s1 - s0 > 0.5:
                c = np.asarray(substring(l['line'], s0, s1).coords).copy()
                c[0], c[-1] = pos[a], pos[b]
                out.append({**l, 'a': a, 'b': b, 'line': LineString(c)})
    return out, made


def fit_widths(links, walls):
    tree = shapely.STRtree(walls)
    for l in links:
        full = WIDTH[l['cls']][0 if l['dir'] else 1]
        if l['link']:
            full = min(full, 7.6)
        n = max(2, int(l['line'].length / 5))
        pts = [l['line'].interpolate((k + 0.5) / n, normalized=True) for k in range(n)]
        _, d = tree.query_nearest(pts, return_distance=True, all_matches=False)
        room = 2 * (np.percentile(d, 10) - WALL_GAP)
        l['w'] = float(np.clip(np.floor(room * 2) / 2, 3.2, full))


# ---- The zones --------------------------------------------------------------------------------------------------------
class Snapshot:
    """What every zone is cut from"""
    def __init__(self):
        self.lines, self.R = load('roads')
        self.F, self.FT = load('features')
        self.B, self.BT = load_buildings()
        self.parts, self.PT = load_parts()
        self.land = unary_union([g for g, t, c in zip(self.F, self.FT['theme'], self.FT['class']) if t == 'land' and c in ('land', 'island', 'islet') and 'Polygon' in g.geom_type])
        self.near_road, self.near_feature, self.near_building = (shapely.STRtree(g) for g in (self.lines, self.F, self.B))


def to_the_water(resort, land, zone):
    """A beach resort's sand as far as the edge of the land: resorts are mapped with a strip of the shore left out."""
    sea = zone.difference(land)
    broad = land.buffer(-14).buffer(14) # without the breakwaters that begin at a beach
    between = broad.intersection(resort.buffer(BEACH_GAP)).intersection(sea.buffer(BEACH_GAP))
    return unary_union([resort.intersection(land), between]).buffer(1).buffer(-1).simplify(0.3)


def build_zone(id_, zone, S):
    """One zone: its part of GEO (see ZONE_HEADER), with nodes and names numbered on their own, its buildings and trees."""
    lines, R, F, FT, B, BT, parts, PT, rtree = S.lines, S.R, S.F, S.FT, S.B, S.BT, S.parts, S.PT, S.near_road
    near = set(S.near_feature.query(zone, predicate='intersects').tolist())
    pick = lambda theme, *classes: [i for i in sorted(near) if FT['theme'][i] == theme and FT['class'][i] in classes]
    shape = lambda ids: [F[i] for i in ids if 'Polygon' in F[i].geom_type]
    land = S.land.intersection(zone).buffer(0)

    # Buildings: walls to keep the roads off
    hollow = {'roof', 'carport', 'canopy', 'houseboat', 'bridge'}
    inside = [i for i in S.near_building.query(zone, predicate='intersects') if (BT['class'][i] not in hollow or BT['name'][i] == 'Bab Al Bahrain') and zone.contains(B[i].centroid) and B[i].area > 6]
    # Outlines from the atlas (source 3) are detections, some of them across a lane: roads do not make way for them
    walls = [B[i] for i in inside if BT['source'][i] != 3]

    drivable = [i for i in sorted(rtree.query(zone, predicate='intersects')) if R['class'][i] in WIDTH and not R['tunnel'][i] and not R['building'][i]]
    links, pos = build_links(lines, R, drivable, zone)
    links, crossings = meet_at_grade(links, pos)
    fit_widths(links, walls)
    print(f'[build] {id_}: {len(links):,} road links, {len(crossings)} flyover crossings brought to grade')

    strips = [l['line'].buffer(l['w'] / 2, quad_segs=4) for l in links]
    roadway = unary_union(strips).buffer(CORNER, quad_segs=4).buffer(-CORNER, quad_segs=4)
    # Bridges over water: a deck to drive on, a metre wider than the roadway on each side
    over = unary_union([l['line'].buffer(l['w'] / 2 + 1.0, quad_segs=4) for l in links]).difference(land)
    decks = [p for p in polygons(over.buffer(-1.5).buffer(1.5, quad_segs=4).intersection(zone)) if p.area > 60]
    deck = unary_union(decks) if decks else Polygon()
    piers = unary_union(shape(pick('infrastructure', 'pier', 'breakwater'))).intersection(zone).difference(land).difference(roadway)
    piers = piers.buffer(-0.8).buffer(0.8, join_style='mitre')

    # Everything one can stand or drive on, as one outline
    solid = unary_union([land, deck, piers.buffer(0.4)]).buffer(0.3, join_style='mitre').buffer(-0.3, join_style='mitre').intersection(zone)
    solid = unary_union([Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area > 6]) for p in polygons(solid)]) # gaps between outlines

    resorts = [(FT['name'][i], to_the_water(F[i], land, zone)) for i in pick('land_use', 'beach_resort') if 'Polygon' in F[i].geom_type]
    beaches = [(n, p) for n, g in resorts + [(FT['name'][i], F[i].intersection(land)) for i in pick('land', 'beach')] for p in polygons(g) if p.area > 100 and p.distance(zone.difference(land)) < 3]

    # Blocks: land and piers between the roads
    green = unary_union(shape(pick('land_use', 'park', 'garden', 'grass', 'flowerbed', 'plant_nursery') + pick('land', 'grass', 'wood', 'forest', 'scrub')))
    parks = [(FT['name'][i], F[i]) for i in pick('land_use', 'park', 'garden', 'theme_park', 'recreation_ground') if 'Polygon' in F[i].geom_type and F[i].area > 300]
    cover = {'pitch': unary_union(shape(pick('land_use', 'pitch', 'playground'))), 'parking': unary_union(shape(pick('infrastructure', 'parking'))),
             'cemetery': unary_union(shape(pick('land_use', 'cemetery', 'grave_yard'))), 'plaza': unary_union(shape(pick('land_use', 'pedestrian'))),
             'grass': green, 'sand': unary_union([*shape(pick('land', 'sand', 'beach')), *(g for _, g in resorts)])}
    sands = unary_union([g for _, g in resorts])
    service = unary_union([lines[i].buffer(2.4, quad_segs=2, cap_style='flat') for i in rtree.query(zone, predicate='intersects') if R['class'][i] == 'service' and not R['tunnel'][i]])
    standing = [B[i] for i in inside]
    built = shapely.STRtree(standing)
    free = land.difference(roadway)
    free = free.buffer(-0.6).buffer(0.6, quad_segs=2)
    blocks, grounds = [], []

    def add_block(p, pier):
        inner = p.buffer(-SIDEWALK, join_style='mitre', mitre_limit=2)
        median = p.buffer(-4.5).is_empty
        ids = built.query(p, predicate='intersects')
        share = sum(standing[i].intersection(p).area for i in ids) / p.area
        name = ''
        kind = 'pier' if pier else 'median' if median and share < 0.05 else 'block'
        if kind == 'block':
            for n, g in parks:
                if g.intersection(p).area > 0.6 * p.area:
                    kind, name = 'park', n
        blocks.append([ring(p.exterior), kind, name, [ring(q.exterior, 2) for q in simple_pieces(p.buffer(-0.25, join_style='mitre', mitre_limit=2), 0.05)]])
        if kind in ('pier', 'median') or inner.is_empty or p.area < 120:
            return
        # The sand of a beach runs down to the water, without a sidewalk
        rest = inner.union(p.intersection(sands)) if p.intersects(sands) else inner
        for k in ('pitch', 'cemetery', 'plaza', 'parking', 'service', 'grass', 'sand'):
            g = (service if k == 'service' else cover[k]).intersection(rest)
            for q in polygons(g.buffer(-0.4).buffer(0.4, quad_segs=2)):
                if q.area > 12:
                    grounds.extend([k, ring(s.exterior)] for s in simple_pieces(q, 0.2))
            rest = rest.difference(g)
        base = 'paved' if share > 0.3 else 'dirt'
        for q in polygons(rest.buffer(-0.4).buffer(0.4, quad_segs=2)):
            if q.area > 12:
                grounds.extend([base, ring(s.exterior)] for s in simple_pieces(q, 0.2))

    for p in simple_pieces(free):
        if p.area > 10:
            add_block(p, False)
    for p in simple_pieces(piers):
        if p.area > 25:
            add_block(p, True)
    shapes = [Polygon(np.array(b[0]).reshape(-1, 2)) for b in blocks]
    btree = shapely.STRtree(shapes)

    # Buildings stand on the blocks: what reaches into a road is cut off, what mostly stands on one is left out
    towers = towers_on_podiums(B, BT, inside, parts, PT, zone)
    houses, dropped = [], 0
    kerbs = roadway.buffer(WALL_GAP, quad_segs=2)
    shapely.prepare(kerbs)
    for i in inside:
        if i in towers['replaced']:
            continue
        g = B[i]
        under = btree.query(g, predicate='intersects')
        if BT['source'][i] == 3 and len(under): # kept off the kerbs instead
            g = unary_union([q for q in polygons(g.difference(kerbs).buffer(-0.6).buffer(0.6, join_style='mitre')) if q.area > 20])
            if g.area < 0.55 * B[i].area:
                dropped += 1
                continue
        on = g if len(under) == 1 and shapes[under[0]].contains(g) else unary_union([g.intersection(shapes[k]) for k in under])
        if on.area < 0.98 * g.area:
            on = unary_union([q for q in polygons(on.buffer(-0.3).buffer(0.3, join_style='mitre')) if q.area > 6]) if on.area > 0.55 * g.area else Polygon()
        else:
            on = g
        if on.is_empty:
            dropped += 1
            continue
        h = towers['podium'].get(i, BT['height'][i])
        houses.append((on, h, look(on, h, BT['class'][i])))
    tall = tall_estimates(B, BT, [i for i in inside if i not in towers['replaced'] and i not in towers['podium']], links)
    houses = no_overlaps(houses + [(g, h, look(g, h, 'commercial')) for g, h in towers['standing']])
    print(f'[build] {len(houses):,} buildings ({dropped} left out: on a road or in the water)')

    # The road graph
    number, nodes, names, out = {}, [], {'': 0}, []

    def node(k):
        if k not in number:
            number[k] = len(number)
            nodes.extend(flat([pos[k]]))
        return number[k]
    for l in links:
        c = np.asarray(l['line'].simplify(0.4).coords)
        lanes = 0 if l['dir'] == 0 and l['w'] < 5.4 else max(1, int(l['w'] / 3.3)) # 0: too narrow for two cars to pass, no traffic
        out.append([node(l['a']), node(l['b']), names.setdefault(l['name'], len(names)), round(l['w'], 1), lanes, l['dir'], flat(c[1:-1]) if len(c) > 2 else []])
    degree = collections.Counter(k for l in out for k in l[:2])
    P = np.array(nodes).reshape(-1, 2)
    busy = np.array([i for i in range(len(P)) if degree[i] >= 3])
    signals = {}
    for i in pick('infrastructure', 'traffic_signals'):
        d = np.hypot(*(P[busy] - [F[i].x, F[i].y]).T)
        if d.min() < 32:
            signals[int(busy[d.argmin()])] = 1
    # Two main roads that cross on a flyover have no lights; on the flat ground here nobody would ever get across without
    mapped = np.array([P[i] for i in signals]).reshape(-1, 2)
    flat_ones = [number[k] for k, both in crossings.items() if both and k in number and np.hypot(*(mapped - pos[k]).T).min(initial=1e9) > 45
                 and zone.boundary.distance(Point(pos[k])) > 100]
    signals.update(dict.fromkeys(flat_ones, 1))
    print(f'[build] {len(flat_ones)} of the nodes where a flyover came down got traffic lights')
    crossing = [[round(F[i].x, 1), round(F[i].y, 1)] for i in pick('infrastructure', 'crossing')]

    # Named roads for labels and the maps
    groups = collections.defaultdict(list)
    for l in links:
        groups[(l['name'], l['arabic'] if l['name'] else '', l['cls'], l['dir'] != 0, round(l['w']))].append(l['line'])
    roads = []
    for (name, arabic, cls, one, w), g in groups.items():
        for q in polylines(linemerge(g) if len(g) > 1 else g[0]):
            roads.append([name, arabic, w, 1 if one else 0, RANK[cls], flat(q.simplify(0.5).coords)])

    trees = plant(links, P, busy, blocks, shapes, btree, [h[0] for h in houses], [F[i] for i in pick('land', 'tree') if F[i].geom_type == 'Point'],
                  [F[i] for i in pick('land', 'tree_row')], unary_union([cover['pitch'], cover['cemetery'], service, cover['parking']]), green, land)

    byname = {BT['name'][i]: B[i] for i in inside if BT['name'][i]}
    heights = {BT['name'][i]: BT['height'][i] for i in inside if BT['name'][i]}
    marks = {}
    shores = {name: g for name, g in sorted(beaches, key=lambda b: b[1].area) if name}
    for mark, key, name, short, district in LANDMARKS:
        if key not in byname and key not in shores:
            continue
        g = max(polygons(byname[key]), key=lambda q: q.area) if key in byname else shores[key]
        x0, z0, x1, z1 = g.bounds
        c = g.centroid if key in byname else g.representative_point()
        top = max([heights[key]] + [h for q, h in zip(parts, PT['height']) if q.intersects(g)]) if key in byname else 0
        marks[mark] = {'name': name, 'short': short, 'district': district, 'x': round(c.x, 1), 'z': round(c.y, 1), 'w': round(x1 - x0, 1), 'd': round(z1 - z0, 1), 'h': round(top, 1), 'ring': ring(g.exterior)}
    geo = {'land': [rings(p) for p in polygons(land.simplify(0.3)) if p.area > 40],
           'decks': [rings(p) for p in decks],
           'ground': [rings(p) for p in polygons(solid.simplify(0.3)) if p.area > 20],
           'blocks': blocks, 'grounds': grounds, 'roads': roads,
           'roadGraph': {'nodes': nodes, 'links': out, 'names': list(names)},
           'signals': [flat([P[i]]) for i in signals], 'crossings': crossing,
           'lamps': [[round(F[i].x, 1), round(F[i].y, 1)] for i in pick('infrastructure', 'street_lamp')],
           'parks': [[n, ring(max(polygons(g), key=lambda q: q.area).exterior)] for n, g in parks],
           'beaches': [[n, *rings(g)] for n, g in beaches], 'landmarks': marks}
    return geo, houses, trees, tall


def merge(zones, geos):
    """The zones' parts as one GEO: nodes and names of the later ones are numbered on, lists follow each other."""
    boxes = []
    for id_, name, box_ in zones:
        x0, z0, x1, z1 = (round(v, 1) for v in box_.bounds)
        boxes.append({'id': id_, 'name': name, 'minX': x0, 'maxX': x1, 'minZ': z0, 'maxZ': z1})
    out = {'version': 2, 'frame': {'lat': ORIGIN_LAT, 'lon': ORIGIN_LON, 'bearingDeg': 0, 'units': 'm'}, 'zones': boxes}
    nodes, links, names, marks = [], [], {'': 0}, {}
    for geo in geos:
        graph, first = geo['roadGraph'], len(nodes) // 2
        number = [names.setdefault(n, len(names)) for n in graph['names']]
        nodes += graph['nodes']
        links += [[a + first, b + first, number[name], *rest] for a, b, name, *rest in graph['links']]
        marks |= geo['landmarks']
    missing = [name for id_, name, *_ in LANDMARKS if id_ not in marks]
    if missing:
        raise SystemExit(f'landmarks not found: {missing}')
    for key in geos[0]:
        out[key] = {'nodes': nodes, 'links': links, 'names': list(names)} if key == 'roadGraph' else marks if key == 'landmarks' else [item for geo in geos for item in geo[key]]
    out['farLandmarks'] = [[i, n, *flat([to_world(np.array([Point(lo, la)]))[0].coords[0]])] for i, n, lo, la in FAR_LANDMARKS]
    return out


def towers_on_podiums(B, BT, inside, parts, PT, zone):
    """Building parts, mapped for most of the well-known towers: which ones stand up, and what becomes of the outline
    they belong to. Bridges and crowns that float between them wait for the hand-made landmarks."""
    out = {'standing': [], 'replaced': set(), 'podium': {}}
    tree = shapely.STRtree(parts)
    used = set()
    for i in inside:
        ids = [k for k in tree.query(B[i], predicate='intersects') if parts[k].intersection(B[i]).area > 0.6 * parts[k].area and parts[k].area < 1.05 * B[i].area]
        ids = [k for k in ids if k not in used]
        if not ids:
            continue
        used.update(ids)
        low = [k for k in ids if PT['base'][k] < 3]
        top = max(PT['height'][k] for k in ids)
        # an estimate averages the tower and its podium: the podium is lower
        podium = BT['height'][i] if BT['source'][i] == 0 else min(BT['height'][i], 15, 0.5 * top)
        if unary_union(parts[low]).area > 0.85 * B[i].area:
            out['replaced'].add(i)
        elif BT['height'][i] >= top - 1 or BT['source'][i]: # recorded for the whole: the height of its tallest part
            out['podium'][i] = podium if BT['source'][i] else 8
        floor = max([podium, *(PT['height'][k] for k in low)])
        for k in ids:
            if PT['base'][k] <= max(floor + 3 if PT['base'][k] < 20 else 0, 0.35 * PT['height'][k]):
                out['standing'].append((parts[k], PT['height'][k]))
    return out


def no_overlaps(houses):
    """Outlines mapped on top of each other: the taller building stands, the lower one goes around it."""
    order = sorted(range(len(houses)), key=lambda i: (-houses[i][1], houses[i][0].area))
    shapes = [houses[i][0] for i in order]
    tree = shapely.STRtree(shapes)
    out = []
    for n, i in enumerate(order):
        g, h, style = houses[i]
        above = [k for k in tree.query(g, predicate='intersects') if k < n and shapes[k].intersection(g).area > 0.5]
        if above:
            rest = g.difference(unary_union([shapes[k] for k in above])).buffer(-0.4, join_style='mitre').buffer(0.4, join_style='mitre')
            rest = unary_union([q for q in polygons(rest.intersection(g)) if q.area > 8])
            if rest.area < 0.1 * g.area:
                continue
            g = rest
        out.append((g, h, style))
    return out


def tall_estimates(B, BT, ids, links, least=40):
    """Rows for --list-tall: the buildings whose height is an estimate of `least` metres or more."""
    tree = shapely.STRtree([l['line'] for l in links])
    named = [l['name'] for l in links]
    rows = []
    for i in ids:
        if BT['source'][i] == 0 or BT['height'][i] < least:
            continue
        c = B[i].representative_point()
        lat, lon = ORIGIN_LAT - c.y / KZ, ORIGIN_LON + c.x / KX
        street = next((named[k] for k in sorted(tree.query(c.buffer(120)), key=lambda k: links[k]['line'].distance(c)) if named[k]), '')
        rows.append([f'{lat:.5f}', f'{lon:.5f}', round(BT['height'][i]), BT['name'][i], street, f'https://www.google.com/maps?q={lat:.5f},{lon:.5f}'])
    return rows


def list_tall(path, rows):
    rows = sorted(rows, key=lambda r: -r[2])
    with open(path, 'w', newline='') as f:
        csv.writer(f).writerows([['lat', 'lon', 'estimated height', 'name', 'street', 'map'], *rows])
    print(f'[build] {len(rows)} tall buildings with an estimated height listed in {path}')


def known_looks(houses):
    """The looks of building-looks.csv, for the building at each point."""
    tree = shapely.STRtree([h[0] for h in houses])
    for lon, lat, style, tint in known(os.path.join(DATA, 'building-looks.csv')):
        at = to_world(np.array([Point(lon, lat)]))[0]
        hit = tree.query(at, predicate='within')
        if not len(hit):
            raise SystemExit(f'building-looks.csv: no building at {lat}, {lon}')
        for i in hit:
            houses[i] = (*houses[i][:2], (style, tint))
    return houses


def plant(links, P, busy, blocks, shapes, btree, houses, mapped, rows, keep_off, green, land):
    """Mapped trees, palms along the main roads' medians and kerbs, and a scatter over the parks and lawns."""
    spots = [(p.x, p.y) for p in mapped]
    for r in rows:
        spots += [r.interpolate(s).coords[0] for s in np.arange(0, r.length, 7)]
    house = shapely.STRtree(houses)
    junction = shapely.STRtree([Point(p) for p in P[busy]])
    main = [l for l in links if RANK[l['cls']] <= RANK['secondary'] and not l['link'] and not l['bridge']]
    if not main: # a new town: its avenues are the dual carriageways
        main = [l for l in links if l['cls'] == 'tertiary' and l['dir'] and not l['link'] and not l['bridge'] and l['line'].length > 40]
    for l in main:
        for side in (-1, 1):
            edge = l['line'].offset_curve(side * (l['w'] / 2 + 1.3))
            for q in polylines(edge):
                spots += [q.interpolate(s).coords[0] for s in np.arange(5, q.length - 2, 11)]
    rng = np.random.default_rng(7)
    for g in polygons(green):
        n = min(400, int(g.area / 90)) # one per 90 m²
        x0, z0, x1, z1 = g.bounds
        c = rng.uniform((x0, z0), (x1, z1), (n * 3, 2))
        spots += [tuple(p) for p in c[shapely.contains_xy(g.buffer(-1), c[:, 0], c[:, 1])][:n]]
    pts = shapely.points(np.array(spots))
    ok = np.ones(len(pts), bool)
    ok[house.query(pts, predicate='dwithin', distance=1.6)[0]] = False
    ok[junction.query(pts, predicate='dwithin', distance=9)[0]] = False
    on = np.zeros(len(pts), bool)
    inset = [s.buffer(-0.6) for s in shapes]
    i, j = btree.query(pts, predicate='intersects')
    for a, b in zip(i, j):
        if blocks[b][1] != 'pier' and inset[b].contains(pts[a]):
            on[a] = True
    ok &= on & ~shapely.contains_xy(keep_off, shapely.get_x(pts), shapely.get_y(pts))
    kept, cells = [], set()
    for p in np.asarray(spots)[ok]:
        c = (int(p[0] // 3), int(p[1] // 3))
        if not any((c[0] + a, c[1] + b) in cells for a in (0, -1, 1) for b in (0, -1, 1)):
            cells.add(c)
            kept.append([round(p[0], 1), round(p[1], 1)])
    print(f'[build] {len(kept):,} trees ({len(mapped)} mapped)')
    return kept


# ---- The rest of the country ------------------------------------------------------------------------------------------
def build_country(S, zone, out):
    """Everything outside `zone`, all of the zones as one shape"""
    B, BT, parts, PT, lines, R = S.B, S.BT, S.parts, S.PT, S.lines, S.R
    tall = np.array(PT['height']) > 20
    B = np.concatenate([B, parts[tall]])
    BT = {'class': BT['class'] + [''] * tall.sum(), 'height': BT['height'] + np.array(PT['height'])[tall].tolist()}
    hollow = {'roof', 'carport', 'canopy', 'houseboat', 'bridge'}
    area = shapely.area(B)
    c = shapely.get_coordinates(shapely.centroid(B))
    keep = (area > 28) & ~shapely.contains_xy(zone, c[:, 0], c[:, 1]) & np.array([k not in hollow for k in BT['class']])
    ids = np.flatnonzero(keep)
    q = shapely.get_coordinates(shapely.oriented_envelope(B[ids])).reshape(-1, 5, 2)
    u, v = q[:, 1] - q[:, 0], q[:, 2] - q[:, 1]
    w, d = np.hypot(*u.T), np.hypot(*v.T)
    angle = np.arctan2(u[:, 1], u[:, 0]) # of the box's width axis, from +x towards +z
    # the box shrunk to the footprint's area, so an L-shaped house does not turn into a bigger one
    k = np.sqrt(np.clip(area[ids] / np.maximum(w * d, 1), 0.3, 1))
    mid = (q[:, 0] + q[:, 2]) / 2
    w, d = w * k, d * k
    turn = np.mod(angle, math.pi / 2)
    odd = np.mod(np.floor(angle / (math.pi / 2)).astype(int), 2) == 1
    w, d = np.where(odd, d, w), np.where(odd, w, d)
    h = np.array(BT['height'])[ids]
    CELL = 1000
    cell = np.floor(mid / CELL).astype(int)
    order = np.lexsort((mid[:, 0], cell[:, 0], cell[:, 1]))
    cells, start = [], 0
    keys = [tuple(x) for x in cell[order]]
    for i in range(1, len(keys) + 1):
        if i == len(keys) or keys[i] != keys[start]:
            cells.append([int(keys[start][0]), int(keys[start][1]), i - start])
            start = i
    o = order
    u16 = lambda a: np.clip(np.rint(a), 0, 65535).astype('<u2').tobytes()
    u8 = lambda a: np.clip(np.rint(a), 0, 255).astype(np.uint8).tobytes()
    local = mid - cell * CELL
    blob = b''.join([u16(local[o, 0] * 65), u16(local[o, 1] * 65), u16(w[o] * 10), u16(d[o] * 10), u8(turn[o] / (math.pi / 2) * 255), u8(h[o])])
    with open(os.path.join(out, 'country-geodata.bin.gz'), 'wb') as f:
        f.write(gzip.compress(struct.pack('<4sI', b'BHC1', len(ids)) + blob, 9, mtime=0))

    bounds = world_box(COUNTRY)
    around = zone.buffer(1300)
    outer = S.land.intersection(bounds).difference(zone.buffer(-1.5))
    fine = outer.intersection(zone.buffer(1500)).simplify(1.5)
    coarse = outer.difference(zone.buffer(1500)).simplify(9)
    land = [p for g in (fine, coarse) for p in polygons(shapely.make_valid(g)) if p.area > 900]
    major, minor = collections.defaultdict(list), collections.defaultdict(list)
    for i, line in enumerate(lines):
        cls = R['class'][i]
        if cls not in WIDTH or R['tunnel'][i] or R['building'][i]:
            continue
        if RANK[cls] <= RANK['tertiary']:
            major[(RANK[cls], R['dir'][i] != 0)].append(line)
        elif line.intersects(around):
            minor[(RANK[cls], R['dir'][i] != 0)].append(line)
    strips = []
    for group, tol in ((major, 1.2), (minor, 1.0)):
        for (rank, one), g in group.items():
            width = list(WIDTH.values())[rank][0 if one else 1]
            for p in polylines(linemerge(g).difference(zone)):
                if p.length > 12:
                    strips.append([rank, width, flat(p.simplify(tol).coords, 1)])
    head = {'cell': CELL, 'cells': cells, 'land': [rings(p, 1) for p in land], 'roads': strips}
    with open(os.path.join(out, 'country-geodata.js'), 'w') as f:
        f.write(COUNTRY_MODULE.replace('@CREDIT', CREDIT).replace('@COUNT', f'{len(ids):,}').replace('@HEAD', json.dumps(head, ensure_ascii=False, separators=(',', ':'))))
    print(f'[build] country: {len(ids):,} buildings in {len(cells)} cells, {len(land)} land polygons, {len(strips):,} roads')


COUNTRY_MODULE = """// Generated by tools/build-bahrain.py; do not edit.
// @CREDIT
// Bahrain outside the full-detail zone, low detail: @COUNT buildings as turned boxes, land and roads.
//   COUNTRY.cell: size of a cell (m); COUNTRY.cells: [{ x, z, start, count }] (x, z: its north-west corner)
//   COUNTRY.x, z, w, d, h, turn: typed arrays, one entry per building: centre, sides, height (m) and the angle in
//   radians from +x towards +z of the side w (three.js: rotation.y = -turn)
//   COUNTRY.land: [[outer, ...holes]] rings of flat x, z; COUNTRY.roads: [[rank, width, flat x, z line]] with rank
//   0 motorway, 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 unclassified, 6 residential, 7 living street
const head = @HEAD;
const response = await fetch(new URL('./country-geodata.bin.gz', import.meta.url));
if (!response.ok) throw new Error(`Country data request failed: ${response.status}`);
const body = new Uint8Array(await response.arrayBuffer());
const data = body[0] === 0x1f && body[1] === 0x8b
  ? new Uint8Array(await new Response(new Response(body).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  : body;
const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
const n = data.length >= 8 && view.getUint32(0, true) === 0x31434842 ? view.getUint32(4, true) : -1;
if (data.length !== 8 + n * 10) throw new Error('Invalid country data.');

const wide = (k, scale) => Float32Array.from({ length: n }, (_, i) => view.getUint16(8 + (k * n + i) * 2, true) * scale);
const narrow = (k, scale) => Float32Array.from({ length: n }, (_, i) => data[8 + n * 8 + k * n + i] * scale);
const x = wide(0, 1 / 65), z = wide(1, 1 / 65);
let start = 0;
const cells = head.cells.map(([cx, cz, count]) => {
  const cell = { x: cx * head.cell, z: cz * head.cell, start, count };
  for (let i = start; i < start + count; i++) { x[i] += cell.x; z[i] += cell.z; }
  start += count;
  return cell;
});
export const COUNTRY = { cell: head.cell, cells, x, z, w: wide(2, 0.1), d: wide(3, 0.1), turn: narrow(0, Math.PI / 510), h: narrow(1, 1), land: head.land, roads: head.roads };
"""

ZONE_HEADER = """// Generated by tools/build-bahrain.py; do not edit.
// @CREDIT
// Central Manama and Marassi at 1:1. World frame: metres, x = east, z = south, y up; origin at Bab Al Bahrain; -z is true
// north. The lists hold one zone after the other; no block, road or building reaches out of its zone.
//   zones: the full-detail rectangles [{ id, name, minX, maxX, minZ, maxZ }]. land: [[outer, ...holes]] (rings are flat
//   x, z, not closed). decks: the same for the road bridges over water, driven on at street level. ground: land, decks
//   and piers as one, cut at the zones' edges: where the player and the traffic can go.
//   blocks: [kerb outline, kind, name, paving]: the raised islands between the roads. kind: 'block', 'median' (or
//   traffic island), 'park' or 'pier'. paving: the top face, 0.25 m inside the kerb, as rings without holes.
//   grounds: [kind, ring]: what lies on the blocks behind the sidewalk: 'paved', 'dirt', 'sand', 'grass', 'parking',
//   'service' (driveways), 'pitch', 'cemetery', 'plaza'. Never overlapping, without holes.
//   roads: [name, Arabic name, width, one-way, rank, line] for labels and maps; rank 0 motorway, 1 trunk, 2 primary,
//   3 secondary, 4 tertiary, 5 unclassified, 6 residential, 7 living street.
//   roadGraph: nodes (flat x, z), links [from, to, name index, kerb-to-kerb width, lanes, direction, inner points],
//   direction 1 along the link, -1 against it, 0 both ways; lanes 0: a two-way lane too narrow for traffic to pass.
//   signals, crossings, lamps: [x, z], mapped traffic light junctions (at graph nodes), crossings and street lamps.
//   parks: [name, ring]. beaches: [name, outer, ...holes], the beaches at the water, up to the edge of the land.
//   landmarks: { id: { name, short, district, x, z, w, d, h, ring } }, h 0 for a beach; x, z lies on it.
"""


def write_zones(geo, out):
    text = json.dumps(geo, ensure_ascii=False, separators=(',', ':'))
    path = os.path.join(out, 'bahrain-geodata.js')
    with open(path, 'w') as f:
        f.write(ZONE_HEADER.replace('@CREDIT', CREDIT) + 'export const GEO = ' + text + ';\n')
    kinds = collections.Counter(b[1] for b in geo['blocks'])
    print(f"[build] {len(geo['blocks']):,} blocks {dict(kinds)}, {len(geo['grounds']):,} grounds {dict(collections.Counter(g[0] for g in geo['grounds']))}")
    print(f"[build] {len(geo['roadGraph']['nodes']) // 2:,} nodes, {len(geo['roadGraph']['links']):,} links, {len(geo['signals'])} signal junctions, {len(geo['decks'])} bridge decks; {os.path.getsize(path) / 1e6:.2f} MB")


def pack(houses, trees, out):
    items = [{'height': max(1, round(float(h))), 'style': y[0], 'tint': y[1], 'polygons': [{'outer': np.asarray(p.exterior.coords).round(2).tolist(), 'holes': [np.asarray(q.coords).round(2).tolist() for q in p.interiors]} for p in polygons(g)]} for g, h, y in houses]
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
        json.dump({'credit': CREDIT, 'buildings': items, 'trees': trees}, f)
    try:
        subprocess.run(['node', os.path.join(ROOT, 'tools', 'pack-bahrain.mjs'), f.name, out], check=True)
    finally:
        os.unlink(f.name)


def preview(geo, houses, trees, path):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    ink = {'paved': '#b9b0a0', 'dirt': '#d6c39a', 'sand': '#ecd9a6', 'grass': '#7fa05a', 'parking': '#6f7278', 'service': '#7d8086', 'pitch': '#4f9a68', 'cemetery': '#c9b98f', 'plaza': '#d8cfc4'}
    pts = lambda r: np.array(r).reshape(-1, 2)
    sizes = [(z['maxX'] - z['minX'], z['maxZ'] - z['minZ']) for z in geo['zones']]
    fig, axes = plt.subplots(1, len(sizes), figsize=(18 * sum(w for w, _ in sizes) / sizes[0][0], 14), width_ratios=[w for w, _ in sizes], facecolor='#0f1419', squeeze=False)
    for ax, z in zip(axes[0], geo['zones']):
        draw(ax, geo, houses, trees, z, ink, pts)
    plt.tight_layout()
    plt.savefig(path, dpi=110)


def draw(ax, geo, houses, trees, z, ink, pts):
    from matplotlib.collections import LineCollection, PolyCollection
    ax.set_facecolor('#2b7f8c')
    ax.add_collection(PolyCollection([pts(p[0]) for p in geo['land']], facecolors='#3c4046'))
    ax.add_collection(PolyCollection([pts(p[0]) for p in geo['decks']], facecolors='#8a4f9e'))
    ax.add_collection(PolyCollection([pts(b[0]) for b in geo['blocks']], facecolors=['#c4bfb6' if b[1] == 'block' else '#4f8f4a' if b[1] == 'park' else '#e09040' if b[1] == 'median' else '#a07a50' for b in geo['blocks']]))
    ax.add_collection(PolyCollection([pts(g[1]) for g in geo['grounds']], facecolors=[ink[g[0]] for g in geo['grounds']]))
    ax.add_collection(PolyCollection([np.asarray(p.exterior.coords) for g, _, _ in houses for p in polygons(g)], facecolors='#ffffff', edgecolors='#555', lw=.2))
    n = pts(geo['roadGraph']['nodes'])
    ax.add_collection(LineCollection([np.vstack([n[l[0]], *([pts(l[6])] if l[6] else []), n[l[1]]]) for l in geo['roadGraph']['links']], colors=['#ff5050' if l[4] == 0 else '#ffd23a' if l[5] else '#58d0ff' for l in geo['roadGraph']['links']], lw=.5))
    t = np.array(trees)
    ax.plot(t[:, 0], t[:, 1], '.', c='#1d7a34', ms=1.2)
    s = np.array(geo['signals'])
    ax.plot(s[:, 0], s[:, 1], 'o', mfc='none', mec='#ff2b2b', ms=6)
    ax.set_xlim(z['minX'], z['maxX'])
    ax.set_ylim(z['maxZ'], z['minZ'])
    ax.set_aspect('equal')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--preview', metavar='FILE.png', help='draw the zones')
    ap.add_argument('--list-tall', metavar='FILE.csv', help='list the tallest estimated heights')
    ap.add_argument('--out', metavar='DIR', default=JS, help='write the modules here instead of js/')
    args = ap.parse_args()
    S = Snapshot()
    zones = zone_boxes()
    built = [build_zone(id_, box_, S) for id_, _, box_ in zones]
    geo = merge(zones, [b[0] for b in built])
    houses = known_looks([h for b in built for h in b[1]])
    trees = [t for b in built for t in b[2]]
    if args.list_tall:
        list_tall(args.list_tall, [r for b in built for r in b[3]])
    write_zones(geo, args.out)
    pack(houses, trees, args.out)
    build_country(S, unary_union([box_ for _, _, box_ in zones]), args.out)
    if args.preview:
        preview(geo, houses, trees, args.preview)


if __name__ == '__main__':
    main()
