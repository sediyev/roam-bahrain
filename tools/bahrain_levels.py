"""Where a road runs above the ground: flyovers, bridges over water and the ramps up to them. Used by build-bahrain.py.

The map tells which stretches are bridges, but no heights and nothing about the ramps. What is worked out here, for all
areas at once, so that a road has the same height on both sides of a border:

  - Every place where a bridge passes over another road, or runs beside one so closely that both take up the same ground:
    there the upper road is OVER_ROAD high (OVER_LANE over residential streets) and the lower one stays on the ground.
  - A bridge over water with no road below is OVER_WATER high, or as high as the ramps get before the next side street. The
    height of one is on record (KNOWN).
  - Between two such places on one bridge the deck stays up. From the last one on, it comes down at SLOPE, on the bridge as
    long as that lasts and then along the road, whichever streets lead on from there. Side by side with another road, slip
    roads for example, it does so together with it, until there is room for a wall between them.
  - Where that leads to a contradiction, because a slip road is too short, the ramps may be STEEP; if that does not help
    either, the crossing stays at grade, with a junction, and is listed.
  - The bends at both ends of the ramps are rounded, with a radius of about 500 m.
"""
import collections
import heapq
import math

import numpy as np
import shapely
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import substring, unary_union

from bahrain_common import to_world

OVER_ROAD = 7.5     # m, the road above over the one below: 6.5 m of clearance and the metre the deck takes
OVER_LANE = 5.7     # ...over residential streets
LEAST = 5.2         # ...at least, where the ramps are short. Buses are 3.3 m high
OVER_WATER = 3.8    # m above the streets, 6 above the sea: 5 m of clearance
# Bridges that ships pass below: lat, lon of the middle, m above the streets, half the length (m) that is as high
KNOWN = [(26.21928, 50.62715, 14.2, 60)] # Shaikh Khalifa Bin Salman Causeway: 15.4 m above the sea (Gulf Construction), and the deck
WORTH = 1.0         # m: bridges over water that get no higher than this stay level
SLOPE = 0.055
STEEP = (0.065, 0.08)
STEP = 4            # m between the points of a road that are looked at
DECK = 1.0          # m from the road to the underside of the deck
OPEN = 3.0          # m: where the road is lower than this, there is earth between walls below it, on bridges too
SOFT = 13           # m, how far the bends of the profile are rounded (standard deviation)
FLAT = 0.02         # m: lower than this is level ground
PARTING = 130       # m of road between two places side by side on roads that part, at most
SPAN = 500          # m between two crossings on one bridge up to which it stays up
WATER = 6           # m of a bridge over water that count
STATION = 6         # m between the heights that the game gets
PARAPET = 0.4       # m that the deck is wider than the roadway on both sides


class Levels:
    """The heights of the roads in and around `boxes` (the areas' rectangles). `S`: the snapshot, `widths`: the full width of a
    road (m) by its index, `leave`: where hand-made models build the bridges themselves. What was found: `listed`, lines of text; heights: height(i, s), open_at(i, s), for road i of the
    snapshot s metres along it"""

    def __init__(self, S, boxes, drivable, widths, leave=None):
        self.S, self.lines, self.R = S, S.lines, S.R
        self.half = widths / 2
        self.listed = []
        self.leave, self.kept = leave, {}
        self.known = to_world(np.array([Point(lon, lat) for lat, lon, *_ in KNOWN]))
        self.profiles = {}
        self.boxes = boxes
        self.whole = unary_union(boxes)
        bridges = self.bridges(drivable)
        if not bridges:
            return
        near = unary_union([substring(self.lines[i], a, b, normalized=True) for i, a, b in bridges]).buffer(420)
        ids = [i for i in S.near_road.query(near, predicate='intersects') if i in drivable]
        self.sample(ids)
        self.solve()

    # ---- What there is ----
    def ranges(self, i):
        if i not in self.kept:
            b = self.R['bridge'][i]
            self.kept[i] = [(a0, a1) for a0, a1 in zip(b[::2], b[1::2]) if self.leave is None or not substring(self.lines[i], a0, a1, normalized=True).intersects(self.leave)]
        return self.kept[i]

    def bridges(self, drivable):
        """Those worth raising: [(road, from, to)] with a road below or water"""
        out, around = [], self.whole.buffer(600)
        for i in self.S.near_road.query(around, predicate='intersects'):
            if i not in drivable or not self.R['bridge'][i]:
                continue
            for a, b in self.ranges(i):
                piece = substring(self.lines[i], a, b, normalized=True)
                over = piece.difference(self.S.land).length
                below = [j for j in self.S.near_road.query(piece, predicate='crosses') if j != i and j in drivable and not set(self.R['nodes'][i]) & set(self.R['nodes'][j])]
                if over >= WATER or below or piece.length > 60:
                    out.append((i, a, b))
        return out

    def sample(self, ids):
        """The roads as a graph of points at most STEP apart"""
        number, self.xy, self.road, self.at, self.up, self.way = {}, [], [], [], [], []
        self.edges = collections.defaultdict(list)  # point -> [(point, metres)]
        self.chain = {}                             # road -> [(metres along it, point)]
        for i in ids:
            line, R = self.lines[i], self.R
            fixed = {round(t * line.length, 3): ('n', n) for t, n in zip(R['at'][i], R['nodes'][i])}
            stops = sorted({0.0, *fixed, round(line.length, 3), *(round(t * line.length, 3) for r in self.ranges(i) for t in r)})
            places = []
            for s0, s1 in zip(stops, stops[1:]):
                n = max(1, math.ceil((s1 - s0) / STEP - 1e-6))
                places += [s0 + (s1 - s0) * k / n for k in range(n)]
            places.append(stops[-1])
            chain = []
            for s in places:
                key = fixed.get(round(s, 3), ('s', i, round(s, 3)))
                if key not in number:
                    number[key] = len(self.xy)
                    p, a, b = line.interpolate(s), line.interpolate(max(0, s - 1)), line.interpolate(min(line.length, s + 1))
                    l = math.hypot(b.x - a.x, b.y - a.y) or 1
                    self.xy.append((p.x, p.y))
                    self.way.append(((b.x - a.x) / l, (b.y - a.y) / l))
                    self.road.append(i)
                    self.at.append(s)
                chain.append((s, number[key]))
            for (s0, p), (s1, q) in zip(chain, chain[1:]):
                if s1 - s0 > 1e-6:
                    self.edges[p].append((q, s1 - s0))
                    self.edges[q].append((p, s1 - s0))
            self.chain[i] = chain
        self.xy, self.way = np.array(self.xy), np.array(self.way)
        n = len(self.xy)
        # On a bridge: by the edges, a point at its end belongs to both
        self.upper, self.lower, self.wide = np.zeros(n, bool), np.zeros(n, bool), np.zeros(n)
        self.bridged = set()
        for i, chain in self.chain.items():
            spans = [(a * self.lines[i].length - 0.01, b * self.lines[i].length + 0.01) for a, b in self.ranges(i)]
            for (s0, p), (s1, q) in zip(chain, chain[1:]):
                on = any(a <= s0 and s1 <= b for a, b in spans)
                (self.upper if on else self.lower)[[p, q]] = True
                self.wide[[p, q]] = np.maximum(self.wide[[p, q]], self.half[i])
                if on:
                    self.bridged |= {(p, q), (q, p)}
        self.points = shapely.points(self.xy)
        self.dry = shapely.contains(self.S.land, self.points) if n < 1 else shapely.contains_xy(self.S.land, self.xy[:, 0], self.xy[:, 1])

    def reach(self, sources, edges=None, most=math.inf):
        """Dijkstra from { point: value }, the values growing by the metres: { point: value }, and where each came from"""
        edges = self.edges if edges is None else edges
        best, origin, heap = dict(sources), {p: p for p in sources}, [(v, p) for p, v in sources.items()]
        heapq.heapify(heap)
        while heap:
            v, p = heapq.heappop(heap)
            if v > best[p]:
                continue
            for q, l in edges.get(p, ()):
                if v + l < best.get(q, math.inf) and v + l <= most:
                    best[q], origin[q] = v + l, origin[p]
                    heapq.heappush(heap, (v + l, q))
        return best, origin

    def solve(self):
        n = len(self.xy)
        up, low = np.flatnonzero(self.upper), np.flatnonzero(~self.upper)
        # Points of roads on the ground that a bridge covers, and of the bridge there
        high = shapely.STRtree(self.points[up])
        far = self.wide.max() * 2 + 1
        a, b = high.query(self.points[low], predicate='dwithin', distance=far)
        d = np.hypot(*(self.xy[low[a]] - self.xy[up[b]]).T)
        close = d < self.wide[low[a]] + self.wide[up[b]] + PARAPET
        covered = collections.defaultdict(list)
        for p, q in zip(low[a[close]], up[b[close]]):
            covered[int(p)].append(int(q))
        # ...but for those of a road that leaves the bridge and is not clear of it yet
        joined, open_ = set(), [int(p) for p in np.flatnonzero(self.upper & self.lower)]
        while open_:
            p = open_.pop()
            for q, _ in self.edges[p]:
                if q in covered and q not in joined:
                    joined.add(q)
                    open_.append(q)
        below = {p: qs for p, qs in covered.items() if p not in joined}
        # Roads side by side have one height
        self.beside(up, joined, low)

        # The crossings: covered points in groups of what is near each other
        self.groups = self.grouped(below)
        water = {int(p) for p in up if not self.dry[p]}
        fixed = {p for p in range(n) if self.outer(p)}
        slope = {id(g): SLOPE for g in self.groups}
        given_up = []
        while True:
            wanted, ground, least = {}, set(fixed), {}
            for g in self.groups:
                ground |= g['low']
                for q in g['up']:
                    wanted[q] = max(g['high'], wanted.get(q, 0))
            self.stay_up(wanted)
            steepest = max([SLOPE, *slope.values()])
            top, whence = self.reach(dict.fromkeys(ground, 0.0))
            bad = None
            for g in self.groups:
                room = min(top.get(q, 1e9) for q in g['up'])
                if room * slope[id(g)] < LEAST:
                    bad = (g, room) if bad is None or room < bad[1] else bad
            if bad is None:
                break
            g, room = bad
            steeper = [s for s in STEEP if s > slope[id(g)]]
            if steeper and room * STEEP[-1] >= LEAST:
                slope[id(g)] = steeper[0]
                continue
            self.groups.remove(g)
            given_up.append((g, room))
        for g, room in given_up:
            self.say(g, f'stays at grade: only {room:.0f} m of road between the two')
        for g in self.groups:
            if slope[id(g)] > SLOPE:
                self.say(g, f'ramps of {slope[id(g)]:.1%}')
        self.h = self.heights(wanted, ground, top, water, {q: slope[id(g)] for g in self.groups for q in g['up']})
        self.keep()

    def beside(self, up, joined, low):
        """Joins points of roads that lie side by side, on the bridge or both leaving it: a road that is not clear of the next one
        yet has its height. Roads that part near there stay together until there is room for a parapet on each"""
        roads = {p: list(es) for p, es in self.edges.items()}
        for ids in (np.array(sorted({*up.tolist(), *joined})), low):
            if not len(ids):
                continue
            tree = shapely.STRtree(self.points[ids])
            a, b = tree.query(self.points[ids], predicate='dwithin', distance=self.wide.max() * 2)
            p, q = ids[a], ids[b]
            v = self.xy[q] - self.xy[p]
            d = np.hypot(*v.T)
            same = np.abs((self.way[p] * self.way[q]).sum(1))
            along = np.abs((self.way[p] * v).sum(1))
            gap = d - self.wide[p] - self.wide[q]
            ok = (p < q) & (gap < 2 * PARAPET + 0.2) & (same > 0.8) & (along < STEP * 0.6) & (np.array(self.road)[p] != np.array(self.road)[q])
            around = {}
            for i, j, l, g in zip(p[ok], q[ok], along[ok], gap[ok]):
                if g > -0.5:
                    if i not in around:
                        around[i] = self.reach({int(i): 0.0}, roads, PARTING)[0]
                    if int(j) not in around[i]:
                        continue
                self.edges[int(i)].append((int(j), float(l) + 0.01))
                self.edges[int(j)].append((int(i), float(l) + 0.01))

    def grouped(self, below):
        """Covered points in one group if they are less than 12 m apart: [{ low, up, x, z }]"""
        ids = sorted(below)
        if not ids:
            return []
        tree = shapely.STRtree(self.points[ids])
        a, b = tree.query(self.points[ids], predicate='dwithin', distance=14)
        top = list(range(len(ids)))

        def find(k):
            while top[k] != k:
                top[k] = k = top[top[k]]
            return k
        for i, j in zip(a, b):
            top[find(i)] = find(j)
        groups = collections.defaultdict(set)
        for k, p in enumerate(ids):
            groups[find(k)].add(p)
        out = []
        for ps in groups.values():
            qs = {q for p in ps for q in below[p]}
            c = self.xy[sorted(ps)].mean(0)
            lane = all(self.R['class'][self.road[p]] in ('residential', 'living_street') for p in ps)
            out.append({'low': ps, 'up': qs, 'x': c[0], 'z': c[1], 'high': OVER_LANE if lane else OVER_ROAD})
        return sorted(out, key=lambda g: (g['x'], g['z']))

    def outer(self, p):
        """Is point p at or beyond the edge of the areas, where the country's low-detail roads lie on the ground?"""
        return not self.whole.contains(self.points[p])

    def stay_up(self, wanted):
        """On one bridge the deck does not come down between two crossings"""
        if not wanted:
            return
        only = collections.defaultdict(list)
        for p, es in self.edges.items():
            only[p] = [(q, l) for q, l in es if (p, q) in self.bridged or (self.upper[p] and self.upper[q] and l < STEP * 0.6 + 0.02)]
        best, origin = self.reach(dict.fromkeys(wanted, 0.0), only, SPAN / 2)
        ways = {}
        for p, v in best.items():
            for q, l in only[p]:
                if q in best and origin[p] != origin[q] and v + l + best[q] < SPAN:
                    ways[p] = ways[q] = True
        # back from where two of them meet
        stack = list(ways)
        while stack:
            p = stack.pop()
            for q, l in only[p]:
                if q in best and abs(best[q] + l - best[p]) < 1e-6 and q not in ways:
                    ways[q] = True
                    stack.append(q)
        for p in ways:
            wanted.setdefault(p, wanted[origin[p]])

    def heights(self, wanted, ground, top, water, steep):
        n = len(self.xy)
        slope_at = np.full(n, SLOPE)
        for q, s in steep.items():
            slope_at[q] = max(slope_at[q], s)
        # Over water: up to where the next side street, or the ground below a flyover, lets it
        junction = {p for p in range(n) if not self.upper[p] and len({q for q, l in self.edges[p] if l > 0.02}) > 2}
        free, _ = self.reach(dict.fromkeys(junction | ground, 0.0))
        rise = {}
        for q in water - wanted.keys():
            high = [h for p, (_, _, h, reach) in zip(self.known, KNOWN) if p.distance(self.points[q]) < reach]
            rise[q] = min(max([OVER_WATER, *high]), free.get(q, 1e9) * SLOPE)
        spots = self.grouped({q: [q] for q in rise})
        for g in spots:
            high = max(rise[q] for q in g['low'])
            if high < WORTH:
                for q in g['low']:
                    rise.pop(q)
        lift = dict(rise)
        # required[p] = max over all q of wanted[q] - slope * metres: Dijkstra with the largest first
        h = np.zeros(n)
        most = {q: min(v, top.get(q, 1e9) * slope_at[q]) for q, v in wanted.items()}
        for q, v in lift.items():
            most[q] = max(v, most.get(q, 0))
        s_of, heap, done = {}, [], set()
        for q, v in most.items():
            h[q] = v
            heapq.heappush(heap, (-v, q, slope_at[q]))
        while heap:
            v, p, s = heapq.heappop(heap)
            if p in done or -v < h[p] - 1e-9:
                continue
            done.add(p)
            for q, l in self.edges[p]:
                w = -v - l * s
                if w > h[q] + 1e-9 and q not in ground:
                    h[q] = w
                    heapq.heappush(heap, (-w, q, s))
        # Rounded
        moving = [p for p in range(n) if h[p] > 0 or any(h[q] > 0 for q, _ in self.edges[p])]
        for _ in range(3):
            moving = sorted({*moving, *(q for p in moving for q, _ in self.edges[p])})
        index = {p: k for k, p in enumerate(moving)}
        rows, cols, weights = [], [], []
        for p in moving:
            near = [(q, max(l, 1.0)) for q, l in self.edges[p] if q in index and q != p]
            pull = sum(1 / l for q, l in near)
            for q, l in near:
                rows.append(index[p]); cols.append(index[q]); weights.append(1 / l / pull)
        import scipy.sparse as sp
        m = len(moving)
        W = sp.csr_matrix((weights, (rows, cols)), shape=(m, m))
        v = h[moving].copy()
        still = np.array([p in ground for p in moving])
        for _ in range(int(2 * (SOFT / STEP) ** 2)):
            v = 0.5 * v + 0.5 * (W @ v)
            v[still] = 0
        h[:] = 0
        h[moving] = np.maximum(0, v - FLAT / 2)
        h[h < FLAT] = 0
        return h

    def keep(self):
        """The profiles, and what lies under them"""
        covers = set()
        for g in self.groups:
            covers |= g['up']
        for i, chain in self.chain.items():
            s, p = np.array([c[0] for c in chain]), [c[1] for c in chain]
            h = self.h[p]
            if h.max() <= 0:
                continue
            open_ = []
            for (s0, a), (s1, b) in zip(chain, chain[1:]):
                over = a in covers or b in covers or not (self.dry[a] and self.dry[b])
                open_.append(over or ((a, b) in self.bridged and min(self.h[a], self.h[b]) >= OPEN))
            self.profiles[i] = (s, h, np.array(open_, bool))

    def say(self, g, text):
        names = sorted({self.R['name'][self.road[q]] or self.R['class'][self.road[q]] for q in g['up']} | {self.R['name'][self.road[q]] or self.R['class'][self.road[q]] for q in g['low']})
        self.listed.append(f"({g['x']:.0f}, {g['z']:.0f}) {' / '.join(names)}: {text}")

    # ---- What the areas are built with ----
    def height(self, i, s):
        profile = self.profiles.get(i)
        return np.interp(s, profile[0], profile[1]) if profile else np.zeros_like(np.asarray(s, float))

    def open_at(self, i, s):
        profile = self.profiles.get(i)
        if not profile:
            return False
        return bool(profile[2][min(len(profile[2]) - 1, max(0, int(np.searchsorted(profile[0], s)) - 1))])

    def apart(self, A, B, p):
        """Do the links A and B pass each other at different heights at point p?"""
        a, b = (float(self.height(l['road'], l['start'] + l['line'].project(p))) for l in (A, B))
        return abs(a - b) > 3


# ---- One area ----------------------------------------------------------------------------------------------------------
ON_GROUND = 0.3  # m: higher than this, a road has a parapet, lamps of its own and no crossings, kerbs or signals
SPACING = 27     # m between the piers
LEVEL = 0.4      # m: two raised roads side by side whose heights differ by more have a parapet between them
SLIT = 0.3       # m between the two
PIER = 1.3       # m of ground a pier takes round its middle


def way(line, s):
    """The direction of a line s metres along it, as (x, z) of length 1"""
    a, b = line.interpolate(max(0, s - 1)), line.interpolate(min(line.length, s + 1))
    l = math.hypot(b.x - a.x, b.y - a.y) or 1
    return (b.x - a.x) / l, (b.y - a.y) / l


def tiles(g, size):
    """The pieces of a polygon in the squares of a grid"""
    x0, z0, x1, z1 = g.bounds
    if max(x1 - x0, z1 - z0) <= size:
        return [g]
    xs, zs = (np.arange(math.floor(a / size), math.ceil(b / size)) * size for a, b in ((x0, x1), (z0, z1)))
    return [q for x in xs for z in zs for q in polygons(g.intersection(shapely.box(x, z, x + size, z + size))) if q.area > 1e-4]


def polylines(g):
    return [q for p in getattr(g, 'geoms', [g]) for q in (polylines(p) if hasattr(p, 'geoms') else [p]) if q.geom_type == 'LineString' and q.length > 0]


def polygons(g):
    if g is None or g.is_empty:
        return []
    return [g] if g.geom_type == 'Polygon' else [p for q in getattr(g, 'geoms', []) for p in polygons(q)]


def lines_of(g):
    return [q for p in getattr(g, 'geoms', [g]) for q in ([p] if p.geom_type in ('LineString', 'LinearRing') else lines_of(p) if hasattr(p, 'geoms') else [])] if g is not None and not g.is_empty else []


class Raised:
    """What of the links of one area is above the ground. Gives every link that is anywhere `h`, its heights at places evenly
    spaced along it.

    ground: [(line, half width)], the stretches of the roads on the ground. deck: the raised roads with their parapets,
    from above. solid: what of that stands on earth between walls, `bridge`: the rest, which one can go below.
    beyond: how the roads go on over the area's border, as links too: up to there the deck is as wide as next door."""

    def __init__(self, links, levels, zone, land, corner, beyond=()):
        self.links, self.zone, self.land = links, zone, land
        self.ground, strips, spans = [], [], []
        self.pieces = [] # [(link, from, to, raised)]: for the labels and the map
        points, heights, halves, owner, cells = [], [], [], [], [] # cells: (piece of a raised road a few metres long, its height, its link, its middle, the way it runs)
        for l in [*links, *beyond]:
            line, half = l['line'], l['w'] / 2
            n = max(1, math.ceil(line.length / STATION))
            s = np.linspace(0, line.length, n + 1)
            h = levels.height(l['road'], l['start'] + s)
            if h.max() < FLAT:
                self.ground.append((line, half))
                if 'beyond' not in l:
                    self.pieces.append((l, 0, line.length, False))
                continue
            l['h'] = h
            fine = np.linspace(0, line.length, max(2, math.ceil(line.length)) + 1)
            hf = np.interp(fine, s, h)
            for up, a, b in runs(fine, hf >= FLAT):
                part = substring(line, a, b)
                if part.geom_type != 'LineString':
                    continue
                if up:
                    strips.append(part.buffer(half + PARAPET, quad_segs=4, cap_style='flat'))
                    # (round where the next stretch goes on from it, but not at the foot of a ramp)
                    strips += [line.interpolate(v).buffer(half + PARAPET, quad_segs=4) for v in (a, b) if np.interp(v, s, h) > ON_GROUND]
                    for v0, v1 in zip(np.arange(a, b, 5), np.append(np.arange(a + 5, b, 5), b)):
                        cells.append((substring(line, v0, v1).buffer(half + PARAPET, cap_style='flat'), float(np.interp((v0 + v1) / 2, s, h)), l,
                                      line.interpolate((v0 + v1) / 2), way(line, (v0 + v1) / 2)))
                else:
                    self.ground.append((part, half))
            if 'beyond' not in l:
                self.pieces += [(l, a, b, up) for up, a, b in runs(fine, hf >= ON_GROUND)]
            open_ = np.array([levels.open_at(l['road'], l['start'] + (a + b) / 2) for a, b in zip(fine, fine[1:])])
            for up, a, b in runs(fine, np.append(open_, open_[-1])):
                if up and b - a > 0.5:
                    spans.append((substring(line, a, b), half, l))
            # (of what is on the ground, only the foot of the ramp: farther on it may pass below another deck)
            near = np.interp(fine, fine, np.convolve(hf > 0, np.ones(17), 'same')) > 0 if len(fine) > 17 else np.ones(len(fine), bool)
            points += [line.interpolate(v) for v in fine[near]]
            heights += hf[near].tolist()
            halves += [half] * int(near.sum())
            owner += [id(l)] * int(near.sum())
        self.heights, self.halves, self.points, self.owner = np.array(heights), np.array(halves), np.array(points), np.array(owner)
        self.near = shapely.STRtree(points) if points else None
        roads = unary_union([p.buffer(half, quad_segs=4) for p, half in self.ground])
        closed = lambda g, r: g.buffer(r, quad_segs=4).buffer(-r, quad_segs=4)
        empty = Polygon()
        self.deck = self.apart(unary_union(strips), closed(unary_union(strips), corner), cells).intersection(zone) if strips else empty
        spanned = unary_union([p.buffer(half + 1) for p, half, _ in spans])
        # An island all round which the road stands on earth would be a pit
        self.deck = unary_union([Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area > 150 or spanned.intersects(r)]) for p in polygons(self.deck) if p.area > 6])
        bridge = closed(unary_union([p.buffer(half + PARAPET + 0.1, cap_style='flat') for p, half, _ in spans]), corner).intersection(self.deck) if spans else empty
        solid = self.deck.difference(bridge)
        # Where a road on the ground takes some of the room below a ramp, that road has it
        high = [q for q in polygons(solid.intersection(roads.buffer(0.3))) if q.area > 0.5 and self.height(q.representative_point()) > 1]
        self.squeezed = [(q.representative_point(), q.area) for q in high]
        solid = solid.difference(unary_union(high)).buffer(-1.5).buffer(1.5, join_style='mitre').intersection(self.deck).intersection(land.buffer(0.5))
        self.solid = MultiPolygon([Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area > 6]) for p in polygons(solid) if p.area > 20])
        self.bridge = self.deck.difference(self.solid)
        self.spans, self.roads = spans, roads

    def apart(self, strips, closed, cells):
        """The decks with their corners `closed`, but parted between roads that run side by side at different heights: the
        higher one keeps its width"""
        # Corners are only rounded, and gaps closed, where the roads beside them are on one level there
        corners = []
        for q in polygons(closed.difference(strips)):
            if q.area > 0.01:
                bits = tiles(q, 4)
                level = [t for t in bits if self.differ(t.representative_point()) < LEVEL]
                corners += level if q.length > 50 or len(level) == len(bits) else [] # (all of a corner or nothing; a long gap as far as it goes)
        deck = unary_union([strips, *(q.buffer(0.01) for q in corners)])
        shapes, h = np.array([c[0] for c in cells]), np.array([c[1] for c in cells])
        # How far cell b is on along the road of cell a: by so much of the slope their heights may differ anyway
        along = lambda a, b: abs((cells[b][3].x - cells[a][3].x) * cells[a][4][0] + (cells[b][3].y - cells[a][3].y) * cells[a][4][1])
        tree = shapely.STRtree(shapes)
        i, j = tree.query(shapes, predicate='dwithin', distance=SLIT)
        slits = []
        near = collections.defaultdict(list)
        for a, b in zip(i, j):
            if abs(h[a] - h[b]) <= LEVEL:
                near[a].append(shapes[b])
        for a, b in zip(i, j):
            if h[a] - h[b] > LEVEL + 0.07 * along(a, b) and cells[a][2] is not cells[b][2]:
                own = unary_union([shapes[a], *near[a]]).buffer(0.05)
                slits.append(shapes[a].buffer(SLIT, cap_style='flat', join_style='mitre').intersection(shapes[b].buffer(SLIT)).difference(own))
        if slits:
            deck = deck.difference(unary_union(slits).buffer(0.01))
        # What is left of a gap that closes now and then would stand in the road as a few splinters of parapet
        holes = [Polygon(r) for p in polygons(deck) for r in p.interiors]
        return unary_union([deck, *(q.buffer(0.01) for q in holes if q.area < 20 and self.differ(q.representative_point()) < 2 * LEVEL)])

    def differ(self, p):
        """By how much the heights differ of the raised roads that run beside p"""
        near = {}
        for k in self.near.query(p, predicate='dwithin', distance=14):
            d = p.distance(self.points[k])
            if d - self.halves[k] < 7 and d < near.get(self.owner[k], (99,))[0]:
                near[self.owner[k]] = (d, self.heights[k])
        return np.ptp([h for _, h in near.values()]) if near else 0

    def heights_at(self, xy):
        """Of the raised roads at these places: of the highest one they are on, or else the one whose edge is nearest"""
        spots = shapely.points(np.atleast_2d(xy)[:, :2])
        out = self.heights[self.near.nearest(spots)]
        a, b = self.near.query(spots, predicate='dwithin', distance=14)
        off = shapely.distance(spots[a], self.points[b]) - self.halves[b]
        order = np.lexsort((np.where(off < PARAPET + 0.1, self.heights[b], -100 * off), a)) # (the best one of each last)
        out[a[order]] = self.heights[b[order]]
        return out

    def height(self, p):
        return float(self.heights_at([[p.x, p.y]])[0]) if self.near is not None else 0.0

    def edges(self):
        """The edges of the decks: [(kind, line)]. Kind 0: of a bridge, 1: the wall beside a ramp, 2: the wall under the deck
        where the earth ends"""
        out = []
        if self.near is None or self.deck.is_empty:
            return out
        border = self.zone.boundary.buffer(0.05)
        solid = self.solid.buffer(0.05)
        for ring in lines_of(self.deck.boundary):
            fine = ring.simplify(0.03).segmentize(4)
            c = np.asarray(fine.coords)
            mid = shapely.points((c[1:] + c[:-1]) / 2)
            h = self.heights_at(shapely.get_coordinates(mid))
            kind = np.where(h < FLAT * 2, -1, np.where(shapely.intersects(solid, mid), 1, 0))
            kind[shapely.intersects(border, mid)] = -1
            # (start where the kind changes, so that no line begins in the middle of a straight)
            turn = next((k for k in range(len(kind)) if kind[k] != kind[k - 1]), 0)
            c = np.vstack([c[turn:-1], c[:turn + 1]])
            kind = np.roll(kind, -turn)
            for value, a, b in runs(np.arange(len(c)), np.append(kind, kind[-1])):
                if value >= 0:
                    out.append((int(value), self.turned(LineString(c[int(a):int(b) + 1]).simplify(0.03), self.deck)))
        inner = self.solid.boundary.difference(self.deck.boundary.buffer(0.1))
        from shapely.ops import linemerge
        merged = linemerge(inner) if inner.geom_type == 'MultiLineString' else inner
        for q in lines_of(merged):
            if q.length > 0.6 and self.height(q.interpolate(0.5, normalized=True)) > 1:
                out.append((2, self.turned(q.simplify(0.05), self.solid)))
        return out

    @staticmethod
    def turned(line, body):
        """The line with `body` on its left (x to the right, z up)"""
        s = line.length / 2
        a, b = line.interpolate(max(0, s - 0.1)), line.interpolate(s + 0.1)
        l = math.hypot(b.x - a.x, b.y - a.y) or 1
        left = Point((a.x + b.x) / 2 - (b.y - a.y) / l * 0.15, (a.y + b.y) / 2 + (b.x - a.x) / l * 0.15)
        return line if body.contains(left) else line.reverse()

    def piers(self):
        """Where the bridges stand: [(x, z, direction of the road, half the road's width)], beside the roads below"""
        out, taken = [], []
        roads = self.roads.buffer(PIER + 0.5)
        shapely.prepare(roads)
        solid = self.solid.buffer(5).union(self.zone.boundary.buffer(3)) # (nor on the border, where the area next door has its own)
        shapely.prepare(solid)
        for line, half, l in sorted(self.spans, key=lambda s: -s[1]):
            n = max(1, round(line.length / SPACING))
            for k in range(n):
                s0 = (k + 0.5) * line.length / n
                for d in (0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10, 12, -12):
                    s = s0 + d
                    if not 0 <= s <= line.length:
                        continue
                    p = line.interpolate(s)
                    if not self.zone.contains(p) or roads.contains(p) or solid.contains(p) or self.height(p) < 2 or any(p.distance(q) < min(half, 5) + 4 for q in taken):
                        continue
                    if self.deck.boundary.distance(p) < 1.5:
                        continue
                    a, b = line.interpolate(max(0, s - 1)), line.interpolate(min(line.length, s + 1))
                    taken.append(p)
                    out.append((p.x, p.y, math.atan2(b.y - a.y, b.x - a.x), half))
                    break
        return out


def runs(s, flags):
    """[(value, from, to)]: stretches of places `s` with one value, each of which holds up to the next place"""
    out, start = [], 0
    for k in range(1, len(s)):
        if k == len(s) - 1 or flags[k] != flags[start]:
            out.append((flags[start], float(s[start]), float(s[k])))
            start = k
    return out
