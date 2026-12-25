import { finish } from './slices.js';

// Where people walk: on a line round every block, inside its kerb, clear of the buildings and whatever else stands
// there, and over the crossings between them (network.crossings; pedestrian-system.js checks with the traffic before
// anyone steps onto one). A block's walks are laid out when somebody first gets there. They consist of tracks, straight
// stretches { ax, az, ux, uz, len } from one stop to the next; at a stop next to a crossing people may turn onto that.
const INSETS = [1.2, 0.9, 1.5, 1.8, 2.1, 0.6]; // m from the kerb: the first of these with room to walk
const DETOUR = Array.from({ length: 11 }, (_, i) => 0.6 + 0.35 * i); // m from the kerb: ways round what stands there
const BACK = 4, ON = 12; // places before and after the obstruction to go round it in
const STEP = 1.5; // m between the places tried
const BODY = 0.3; // m: half the room a person takes
const LONGEST = 60; // m
const GAP = 5; // m: a longer stretch without room ends a walk
const APRON = 2; // m of sidewalk at both ends of a crossing's track
const LINES = [-0.75, 0.75]; // m off the middle of a crossing, for people to pass each other
const LARGE = 1000; // m round a block
const SPOT = 40; // m between the places round a block people are spread by

const createPedestrianRoutes = (network, blocks, blockAt) => finish(layPedestrianRoutes(network, blocks, blockAt));

/** The same in slices (js/slices.js) */
function* layPedestrianRoutes({ walkable, kerbDistance, crossings }, blocks, blockAt) {
  const point = (track, end) => ({ x: track.ax + track.ux * track.len * end, z: track.az + track.uz * track.len * end });
  const segment = (a, b, extra) => {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    return { ax: a.x, az: a.z, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len, len, node: null, line: 0, block: null, ...extra };
  };

  // Is there room to walk straight from a to b, without leaving the block a is on (if given)? Only near a kerb can a
  // step of at most a metre have crossed one: the exact test is the slow one
  function clear(a, b, block = null) {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z));
    let x = a.x, z = a.z;
    for (let i = 0; i <= steps; i++) {
      const nx = a.x + ((b.x - a.x) * i) / (steps || 1), nz = a.z + ((b.z - a.z) * i) / (steps || 1);
      const kerb = block ? kerbDistance(nx, nz, 0.55) : Infinity;
      if (kerb < BODY || (kerb < 0.55 && blockAt(nx, nz) !== block)) return false;
      if (!walkable(Math.min(x, nx) - BODY, Math.max(x, nx) + BODY, Math.min(z, nz) - BODY, Math.max(z, nz) + BODY)) return false;
      x = nx; z = nz;
    }
    return true;
  }

  // A crossing's walking lines, from 2 m inside the kerb to 2 m inside the other: tracks with the crossing as `node`
  const over = new Map();
  function across(c) {
    let result = over.get(c);
    if (result) return result;
    over.set(c, (result = []));
    for (const line of LINES) {
      const x = c.ax - c.uz * line, z = c.az + c.ux * line;
      const a = { x: x - c.ux * APRON, z: z - c.uz * APRON };
      const b = { x: x + c.ux * (c.len + APRON), z: z + c.uz * (c.len + APRON) };
      if (blockAt(a.x, a.z) !== c.a.block || blockAt(b.x, b.z) !== c.b.block || !clear(a, b)) continue;
      result.push(segment(a, b, { node: c, line }));
    }
    return result;
  }
  const landings = new Map(blocks.map((b) => [b, []])); // block -> [{ c, end (0: its kerb a, 1: b) }]
  for (const c of crossings) {
    landings.get(c.a.block)?.push({ c, end: 0 });
    landings.get(c.b.block)?.push({ c, end: 1 });
  }

  // The point s metres round a block's kerb and the way inwards there
  function outline(block) {
    const P = block.poly, sum = [0];
    for (let i = 0; i < P.length; i++) {
      const q = P[(i + 1) % P.length];
      sum.push(sum[i] + Math.hypot(q.x - P[i].x, q.z - P[i].z));
    }
    let k = 0;
    const at = (s) => {
      if (s < sum[k]) k = 0;
      while (k + 2 < sum.length && sum[k + 1] < s) k++;
      const p = P[k], q = P[(k + 1) % P.length], l = sum[k + 1] - sum[k] || 1;
      const dx = (q.x - p.x) / l, dz = (q.z - p.z) / l;
      return { x: p.x + dx * (s - sum[k]), z: p.z + dz * (s - sum[k]), nx: -dz, nz: dx };
    };
    return { at, length: sum[P.length] };
  }

  // The walks round a block: { tracks, stops: Map(crossing track end -> stop) }. A stop is { x, z, ways: [{ track, dir }]
  // (leaving it), ports: [{ track, end }] (of the crossings there) }
  const walks = new Map();
  const layOut = (block) => walks.get(block) || finish(layingOut(block));
  function* layingOut(block) {
    const result = { tracks: [], landing: new Map(), length: 0 };
    walks.set(block, result);
    if (block.median) return result; // (people only wait on those)
    const { at, length } = outline(block);
    result.length = length;
    const n = Math.max(6, Math.round(length / STEP));
    // The place `inset` metres in from the kerb at step i, or null if nobody can stand there (in a corner, it is nearer to
    // the other side's kerb: round it further in)
    const place = (i, inset) => {
      const s = (i / n) * length, k = at(s), p = { x: k.x + k.nx * inset, z: k.z + k.nz * inset, s, i };
      const on = kerbDistance(p.x, p.z, inset) >= inset - 0.1 && blockAt(p.x, p.z) === block;
      return on && walkable(p.x - BODY, p.x + BODY, p.z - BODY, p.z + BODY) ? p : null;
    };
    // Something is in the way from step i on: the way round it that keeps nearest to the usual line, from a few steps
    // before, if there is one. Puts it on the end of `run` and returns the step after it, or 0
    const goRound = (run, i) => {
      const keep = run.findIndex((p) => p.i >= i - BACK), end = Math.min(n - 1, i + ON);
      let reached = [{ p: run[keep], j: -1, cost: 0, from: null }];
      for (let k = run[keep].i + 1; k <= end; k++) {
        const next = [];
        for (let j = 0; j < DETOUR.length; j++) {
          let best = null, p;
          for (const from of reached) {
            const aside = Math.abs((from.j < 0 ? run[keep].inset : DETOUR[from.j]) - DETOUR[j]);
            const cost = from.cost + aside + Math.abs(DETOUR[j] - INSETS[0]) * 0.2;
            if (aside > 1.1 || (best && best.cost <= cost)) continue;
            if (p === undefined) p = place(k, DETOUR[j]);
            if (p && clear(from.p, p, block)) best = { p, j, cost, from };
          }
          if (best) next.push(best);
        }
        if (!next.length) return 0;
        reached = next;
        const past = k > i && reached.find((r) => Math.abs(DETOUR[r.j] - INSETS[0]) < 0.2);
        if (!past) continue;
        const way = [];
        for (let r = past; r.from; r = r.from) way.unshift({ ...r.p, inset: DETOUR[r.j] });
        run.splice(keep + 1, Infinity, ...way);
        return k + 1;
      }
      return 0;
    };
    const runs = [];
    let last = null;
    for (let i = 0, step = 1; i < n; i++, step++) {
      if (step % 100 === 0) yield;
      let first = null, next = null;
      for (const inset of INSETS) {
        const p = place(i, inset);
        if (!p) continue;
        p.inset = inset;
        first ||= p;
        if (last && p.s - last.s < GAP && clear(last, p, block)) { next = p; break; }
      }
      const run = runs[runs.length - 1];
      if (next) run.push(next);
      else {
        const on = last && last.i === i - 1 ? goRound(run, i) : 0;
        if (on) {
          next = run[run.length - 1];
          i = on - 1;
        } else if (first && (!last || first.s - last.s >= GAP)) runs.push([first]);
        else continue;
      }
      last = next || first;
    }
    if (!runs.length) return result;
    // round to where it began
    const head = runs[0][0], end = runs[runs.length - 1];
    const joins = head.s + length - last.s < GAP && clear(last, head, block);
    if (joins && runs.length > 1) runs[0] = [...runs.pop().map((p) => ({ ...p, s: p.s - length })), ...runs[0]];
    else if (joins && end.length > 2) end.push({ ...head, s: length + head.s, closes: true });
    yield;
    for (const run of runs) if (run[run.length - 1].s - run[0].s > 8) connect(block, straighten(run, block), result);
    return result;
  }

  // The same line with as few points as it takes
  function straighten(run, block) {
    const out = [run[0]];
    for (let i = 0; i + 1 < run.length;) {
      let to = i + 1;
      for (let j = i + 2; j < run.length; j++) {
        const a = run[i], b = run[j], l = Math.hypot(b.x - a.x, b.z - a.z);
        if (l > LONGEST || l < 0.5) break;
        const ux = (b.x - a.x) / l, uz = (b.z - a.z) / l;
        let off = 0;
        for (let k = i + 1; k < j; k++) off = Math.max(off, Math.abs((run[k].x - a.x) * uz - (run[k].z - a.z) * ux));
        if (off > 0.2) break;
        to = j;
      }
      while (to > i + 1 && !clear(run[i], run[to], block)) to--;
      out.push(run[to]);
      i = to;
    }
    return out;
  }

  // Tracks along `line`, with a stop next to every crossing it passes
  function connect(block, line, { tracks, landing }) {
    for (const { c, end } of landings.get(block)) {
      const lanes = across(c);
      if (!lanes.length || landing.has(lanes[0]) && landing.get(lanes[0])[end]) continue;
      const side = end ? 1 : -1, x = (end ? c.bx : c.ax) + c.ux * side * APRON, z = (end ? c.bz : c.az) + c.uz * side * APRON;
      let best = null;
      for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i], b = line[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), ux = (b.x - a.x) / l, uz = (b.z - a.z) / l;
        const t = Math.max(0, Math.min(l, (x - a.x) * ux + (z - a.z) * uz));
        const q = { x: a.x + ux * t, z: a.z + uz * t, s: a.s + ((b.s - a.s) * t) / l }, d = Math.hypot(q.x - x, q.z - z);
        if (!best || d < best.d) best = { d, i, q, t, l };
      }
      if (best.d > 12) continue;
      const ports = lanes.filter((track) => {
        const p = point(track, end);
        return Math.hypot(p.x - best.q.x, p.z - best.q.z) < 0.05 || clear(best.q, p, block);
      });
      if (!ports.length) continue;
      let stop = best.t < 0.6 ? line[best.i] : best.l - best.t < 0.6 ? line[best.i + 1] : null;
      if (!stop) line.splice(best.i + 1, 0, (stop = best.q));
      for (const track of ports) {
        (stop.ports ||= []).push({ track, end });
        if (!landing.has(track)) landing.set(track, [null, null]);
        landing.get(track)[end] = stop;
      }
    }
    const closed = line[line.length - 1].closes;
    if (closed) {
      // (its last point is its first)
      const a = line[0], b = line[line.length - 1];
      for (const { track, end } of b.ports || []) { (a.ports ||= []).push({ track, end }); landing.get(track)[end] = a; }
    }
    for (const p of line) p.ways = [];
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i], b = closed && i + 2 === line.length ? line[0] : line[i + 1];
      if (Math.hypot(b.x - a.x, b.z - a.z) < 0.01) continue;
      const track = segment(a, b, { block, from: a, to: b, s0: a.s, s1: line[i + 1].s });
      a.ways.push({ track, dir: 1 });
      b.ways.push({ track, dir: -1 });
      tracks.push(track);
    }
  }

  // Ways on from the end of a track, each a list of tracks to follow: [{ track, dir }]
  const ways = new WeakMap();
  function links(track, dir) {
    let ends = ways.get(track);
    if (!ends) ways.set(track, (ends = []));
    const end = dir > 0 ? 1 : 0;
    if (ends[end]) return ends[end];
    const result = (ends[end] = []);
    const from = point(track, end);
    const step = (to) => (Math.hypot(to.x - from.x, to.z - from.z) > 0.01 ? [{ track: segment(from, to), dir: 1 }] : []);
    if (track.node) {
      const block = end ? track.node.b.block : track.node.a.block;
      const stop = layOut(block).landing.get(track)?.[end];
      if (stop) for (const way of stop.ways) result.push([...step(stop), way]);
      if (!block.median) return result;
      // over the next carriageway
      for (const { c, end: e } of landings.get(block)) {
        if (c === track.node) continue;
        for (const next of across(c)) {
          const p = point(next, e);
          if (next.line === (e === end ? -track.line : track.line) && Math.hypot(p.x - from.x, p.z - from.z) < 45 && clear(from, p, block)) {
            result.push([...step(p), { track: next, dir: e ? -1 : 1 }]);
          }
        }
      }
      return result;
    }
    const stop = end ? track.to : track.from;
    if (!stop) return result;
    for (const way of stop.ways) if (way.track !== track) result.push([way]);
    for (const { track: next, end: e } of stop.ports || []) {
      if (links(next, e ? -1 : 1).length) result.push([...step(point(next, e)), { track: next, dir: e ? -1 : 1 }]);
    }
    return result;
  }

  // The way on from the end of a track that leads most nearly towards the goal, or null at a dead end
  function next(track, dir, goalX, goalZ, penalty = null) {
    let best = null, bestScore = -Infinity;
    const a = point(track, dir > 0 ? 1 : 0);
    const gx = goalX - a.x, gz = goalZ - a.z, distance = Math.hypot(gx, gz) || 1;
    for (const path of links(track, dir)) {
      const last = path[path.length - 1], target = last.track;
      const ux = target.ux * last.dir, uz = target.uz * last.dir;
      const back = ux * track.ux * dir + uz * track.uz * dir < -0.8;
      const score = (ux * gx + uz * gz) / distance + Math.random() * 0.7 - (back ? 2 : 0) - (penalty ? penalty(path) : 0);
      if (score > bestScore) { best = path; bestScore = score; }
    }
    return best;
  }

  // May somebody walking at p step `offset` metres to the right of the track there?
  function canDodge(p, offset) {
    const block = blockAt(p.x, p.z);
    const target = { x: p.ax + p.ux * p.t + p.uz * offset, z: p.az + p.uz * p.t - p.ux * offset };
    return !!block && clear(p, target, block) && kerbDistance(target.x, target.z, 3.2) < 3.2;
  }

  // Places to spread people from, evenly round all blocks: [{ block, s (m round its kerb), x, z, length (m it stands for) }]
  const spots = [];
  for (const block of blocks) {
    if (block.median) continue;
    const { at, length } = outline(block);
    // Walks are laid out when somebody first needs them. Round the largest blocks that takes up to a tenth of a second:
    // done now, in slices, rather than in the middle of a drive
    if (length > LARGE) {
      yield* layingOut(block);
      yield;
    }
    const count = Math.max(1, Math.round(length / SPOT));
    for (let i = 0; i < count; i++) {
      const s = ((i + 0.5) / count) * length, { x, z } = at(s);
      spots.push({ block, s, x, z, length: length / count });
    }
  }

  // The track that passes the point s metres round a block, as { track, t (m along it) }, or null if none does
  function trackAt(block, s) {
    const { tracks, length } = layOut(block);
    for (const track of tracks) {
      const on = (((s - track.s0) % length) + length) % length; // (a walk may begin before where the kerb is measured from)
      if (on <= track.s1 - track.s0) return { track, t: (on / (track.s1 - track.s0)) * track.len };
    }
    return null;
  }

  return { around: (block) => layOut(block).tracks, across, next, links, canDodge, spots, trackAt };
}

export { createPedestrianRoutes, layPedestrianRoutes };
