"""Road centrelines as they are driven, for build-bahrain.py.

The map draws a bend as a corner, a roundabout with a stub of two metres between a way in and the way out beside it, and
two carriageways that become one street as a point. js/road-network.js rounds the corners, for no car turns on the spot. If
the kerbs are laid along the map's line and the cars follow the rounded one, they part by a metre or two at every bend. So the
lines are rounded here, before the kerbs are laid, by the same measure, and further where the walls leave room.
"""
import collections
import math

import numpy as np
import shapely
from shapely.geometry import LineString, Point

STUB = 4.0 # m: a shorter piece of a roundabout is none that a car could wait on
ROUND = 145 # m: the longest roundabout
STEP = math.radians(7) # of an arc
WIDE = 5.0 # m that a rounded line passes off the corner at most, where there is room
TURN = 4.5 # m: radius of the middle of a lane that a car turns round in with ease
LEAST = 3.4 # ... and at all
EASY = 8.5 # m: a radius that js/road-network.js leaves as it is
WALL = 0.3 # m that is left between the kerb of a rounded bend and the wall in it
HAIRPIN = math.radians(110)


def length(line):
    return float(np.hypot(*np.diff(line, axis=0).T).sum())


def tidy_roundabouts(links, pos, stays):
    """Joins the two ends of the stubs in roundabouts (nodes `stays` do not move). Returns the links and how many went"""
    out = collections.defaultdict(list)
    for l in links:
        if l['dir']:
            a, b = (l['a'], l['b']) if l['dir'] > 0 else (l['b'], l['a'])
            out[a].append((b, l['line'].length))

    def round_from(b, a):
        """Does one-way traffic get back from b to a within a roundabout's length?"""
        best, open_ = {b: 0}, [b]
        while open_:
            n = open_.pop()
            for m, d in out[n]:
                d += best[n]
                if d < ROUND and d < best.get(m, ROUND):
                    best[m] = d
                    open_.append(m)
        return a in best
    top = {}

    def find(k):
        while k in top:
            k = top[k]
        return k
    for l in sorted((l for l in links if l['dir'] and l['line'].length < STUB), key=lambda l: l['line'].length):
        a, b = (l['a'], l['b']) if l['dir'] > 0 else (l['b'], l['a'])
        a1, b1 = find(a), find(b)
        if a1 == b1 or (a1 in stays and b1 in stays) or not round_from(b, a) or sum({find(l['a']), find(l['b'])} == {a1, b1} for l in links) > 1:
            continue # (nor if another link would become one from a node to itself)
        if b1 in stays:
            a1, b1 = b1, a1
        if a1 not in stays:
            pos[a1] = tuple((np.array(pos[a1]) + pos[b1]) / 2)
        top[b1] = a1
    kept = []
    for l in links:
        a, b = find(l['a']), find(l['b'])
        if a == b and l['line'].length < STUB:
            continue
        if (a, b) != (l['a'], l['b']) or a in top.values() or b in top.values():
            c = np.array(l['line'].coords)
            c[0], c[-1] = pos[a], pos[b]
            l = {**l, 'a': a, 'b': b, 'line': LineString(c)}
        kept.append(l)
    return kept, len(links) - len(kept)


def corner(P, i, most, walls, half, two_way):
    """The arc that rounds corner i of the points P, with at most `most` m of the lines before and after it. None: two
    carriageways that meet here, too close together for a car to turn from one into the other"""
    b = P[i]
    u, v = b - P[i - 1], P[i + 1] - b
    l0, l1 = np.hypot(*u), np.hypot(*v)
    u, v = u / l0, v / l1
    turn = math.atan2(u[0] * v[1] - u[1] * v[0], u @ v)
    bend = abs(turn) / 2
    if bend < math.radians(1):
        return b[None]
    sharp = abs(turn) > HAIRPIN
    room = max(0.4, min(1.8, half - 1.2))
    if sharp:
        least, fits = TURN + (half / 2 if two_way else 0), min(most) / math.tan(bend)
        if fits < LEAST and not two_way:
            return None
        radii = [r for r in (least * 1.6, least * 1.3, least) if r <= fits] or [fits]
    else:
        if bend > math.radians(20): # (whatever is in the way: a bend any sharper is eased by cars, off the middle of the road)
            room = max(room, min(3.6, EASY * (1 / math.cos(bend) - 1)))
        offs = np.arange(WIDE, room, -0.5) if bend > math.radians(20) else []
        radii = [min(min(most), 60, off / (1 / math.cos(bend) - 1) * math.tan(bend)) / math.tan(bend) for off in [*offs, room]]
    n = max(2, math.ceil(abs(turn) / STEP))
    n += n % 2 # (a point in its middle)
    for r in radii:
        start = b - u * r * math.tan(bend)
        centre = start + np.array([-u[1], u[0]]) * r * math.copysign(1, turn)
        w = turn * np.arange(n + 1) / n
        p = start - centre
        arc = centre + np.c_[p[0] * np.cos(w) - p[1] * np.sin(w), p[0] * np.sin(w) + p[1] * np.cos(w)]
        if r == radii[-1] or walls.query_nearest(shapely.points(arc), return_distance=True, all_matches=False)[1].min() > half + WALL:
            return arc


def round_bends(links, pos, walls, stays, drivable, still=lambda l: False):
    """Rounds the corners of the streets with traffic (`drivable`), also those at nodes where nothing but one street goes
    on, or lanes without traffic begin; the nodes `stays` do not move, nor do the links that are `still`. Where two carriageways meet in a point that no car gets
    round, they no longer do. Returns the links, bends rounded and points undone"""
    ends = collections.defaultdict(list)
    for n, l in enumerate(links):
        for end, k in ((0, l['a']), (1, l['b'])):
            ends[k].append((n, end))
    wide = {k: [(n, end) for n, end in list_ if drivable(links[n])] for k, list_ in ends.items()}

    def through(k):
        """The two links that make one street at node k, or None"""
        if k in stays or len(wide[k]) != 2 or wide[k][0][0] == wide[k][1][0]:
            return None
        (n, e), (m, f) = wide[k]
        p, q = links[n], links[m]
        if bool(p['dir']) != bool(q['dir']):
            return None
        if p['dir'] and ((p['dir'] > 0) == (e == 1)) == ((q['dir'] > 0) == (f == 1)): # both lead there, or away
            return None
        return (n, e), (m, f)
    lines = {n: np.asarray(l['line'].coords) for n, l in enumerate(links)}
    done, bends, apart = {n for n, l in enumerate(links) if still(l)}, 0, []
    order = [(k, n, end) for k, list_ in wide.items() if not through(k) for n, end in list_] + [(l['a'], n, 0) for n, l in enumerate(links) if drivable(l)]
    for k, n, end in order:
        if n in done:
            continue
        # One street, from k on: its points, and which of them are nodes
        points, nodes, parts = [np.array(lines[n][0 if end == 0 else -1])], {0: k}, []
        while n not in done:
            done.add(n)
            piece = lines[n] if end == 0 else lines[n][::-1]
            points += list(piece[1:])
            k = links[n]['b'] if end == 0 else links[n]['a']
            parts.append((n, end))
            nodes[len(points) - 1] = k
            on = through(k)
            if not on:
                break
            n, end = on[1] if on[0][0] == n else on[0]
        P, half = np.array(points), min(links[n]['w'] for n, _ in parts) / 2
        two_way = not links[parts[0][0]]['dir']
        # (points closer than 5 cm to the last one are none)
        far = [0, *(i for i in range(1, len(P) - 1) if i in nodes or np.hypot(*(P[i] - P[i - 1])) > 0.05), len(P) - 1]
        far = one_corner(P, far, nodes)
        # Beside a hairpin the little bends count for nothing
        for i in [i for i in far[1:-1] if turning(P, far, i) > HAIRPIN]:
            for side in (-1, 1):
                while True:
                    j = far.index(i) + side
                    if j <= 0 or j >= len(far) - 1 or far[j] in nodes or np.hypot(*(P[far[j]] - P[i])) > 25 or turning(P, far, far[j]) > math.radians(25):
                        break
                    far.pop(j)
        Q, at = P[far], {far.index(i): k for i, k in nodes.items()}
        out, place = [Q[0]], {0: 0}
        for i in range(1, len(Q) - 1):
            l0, l1 = np.hypot(*(Q[i] - Q[i - 1])), np.hypot(*(Q[i + 1] - Q[i]))
            arc = corner(Q, i, (l0 * (0.9 if i == 1 else 0.49), l1 * (0.9 if i == len(Q) - 2 else 0.49)), walls, half, two_way)
            if arc is None:
                arc = Q[i][None]
                if i in at:
                    apart.append(at[i])
            bends += len(arc) > 1
            place[i] = len(out) + len(arc) // 2
            out += list(arc)
        place[len(Q) - 1] = len(out)
        out.append(Q[-1])
        cuts = sorted((place[i], k) for i, k in at.items())
        for (n, end), (i, _), (j, _) in zip(parts, cuts, cuts[1:]):
            lines[n] = np.array(out[i:j + 1])[::1 if end == 0 else -1]
        for i, k in cuts[1:-1]:
            pos[k] = tuple(out[i])
    # What else leads to a node that moved follows it
    kept = []
    for n, l in enumerate(links):
        c = np.array(lines[n])
        if n not in done:
            for i, k in ((0, l['a']), (-1, l['b'])):
                if np.hypot(*(c[i] - pos[k])) > 2:
                    c = np.insert(c, 0 if i == 0 else len(c), pos[k], axis=0)
                else:
                    c[i] = pos[k]
        kept.append({**l, 'line': LineString(c)})
    for k in apart: # one of the two ends at a node of its own
        n, end = wide[k][0]
        own = ('end', *k) if isinstance(k, tuple) else ('end', k)
        pos[own] = pos[k]
        kept[n]['a' if end == 0 else 'b'] = own
    return kept, bends, len(apart)


def one_corner(P, order, nodes):
    """Corners drawn as a few points close together, as the one where the lines before and after them meet: moves the first
    of the points of P (or the one that is a node) there and returns `order` without the others"""
    k = 1
    while k < len(order) - 1:
        last = k
        while last + 1 < len(order) - 1 and np.hypot(*(P[order[last + 1]] - P[order[last]])) < 5:
            last += 1
        run, before, after = order[k:last + 1], order[k - 1], order[last + 1]
        if last > k and sum(i in nodes for i in run) < 2:
            a, b, c, d = P[before], P[run[0]], P[run[-1]], P[after]
            u, v = b - a, d - c
            turn = math.atan2(u[0] * v[1] - u[1] * v[0], u @ v)
            if min(np.hypot(*u), np.hypot(*v)) > 8 and math.radians(40) < abs(turn) < math.radians(150):
                w = c - b
                x = b + u * (w[0] * v[1] - w[1] * v[0]) / (u[0] * v[1] - u[1] * v[0])
                if (x - b) @ u > 0 and (c - x) @ v > 0 and max(np.hypot(*(P[i] - x)) for i in run) < 6:
                    keep = next((i for i in run if i in nodes), run[0])
                    P[keep] = x
                    order = [*order[:k], keep, *order[last + 1:]]
        k += 1
    return order


def turning(P, order, i):
    """How far the line through the points `order` of P turns at i (radians)"""
    j = order.index(i)
    u, v = P[i] - P[order[j - 1]], P[order[j + 1]] - P[i]
    return abs(math.atan2(u[0] * v[1] - u[1] * v[0], u @ v))


def easy_turns(links, pos, walls, drivable):
    """Where one bears off a little at a junction, cars cut the corner between the two streets, and the kerb leaves them
    the room: [(line, half its width)] to add to the roadway"""
    ends = collections.defaultdict(list)
    for l in links:
        if drivable(l):
            ends[l['a']].append((l, 1))
            ends[l['b']].append((l, -1))
    out = []
    for k, arms in ends.items():
        if len(arms) < 3:
            continue
        for i, (l, e) in enumerate(arms):
            for m, f in arms[i + 1:]:
                if l is m or (l['dir'] * e == m['dir'] * f and l['dir']): # (both lead there, or away)
                    continue
                points = [ahead(l['line'], e), np.array(pos[k]), ahead(m['line'], f)]
                if any(np.hypot(*(points[j] - points[1])) < 3 for j in (0, 2)) or not math.radians(15) < turning(points, [0, 1, 2], 1) < math.radians(80):
                    continue
                half = min(l['w'], m['w']) / 2
                arc = corner(points, 1, [0.9 * np.hypot(*(points[j] - points[1])) for j in (0, 2)], walls, half, not l['dir'])
                if arc is not None and len(arc) > 1:
                    out.append((LineString(arc), half))
    return out


def ahead(line, end, reach=14):
    """The point `reach` m along the line from one of its ends (1: its start)"""
    d = min(reach, line.length)
    return np.array(line.interpolate(d if end > 0 else line.length - d).coords[0])
