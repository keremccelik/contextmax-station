"""Prepare web/live/people.json: the crowd of one run, for the live 3D scene (web/live3d/movers.js).

  python3 tools/build_people.py runs/<run>

Run it together with tools/build_replay.py whenever the page moves to another run: the page checks that the
two files name the same run and shows no crowd otherwise.

What goes in. The run's events (runs/<run>/{on,off}/events.jsonl) say, for every visit, where the person
starts, each decision they take (carry on, linger, stop at a shop, buy or not) and how they leave. This script
turns each visit into a list of legs on the station's walk graph (web/live3d/export/paths.json, the copy the
page draws): walk to this node, then vanish / step into this shop for so long / stand here for so long. The two
worlds share one record wherever a visit made the same choices in both; only the visits that differ carry a
second list. Every sale is also listed with its time and business, so the page can mark it at the shop door.
The graph itself goes in too, as this script uses it (directed, with the gate directions, without the edges
that clip furniture), so the page routes on exactly what was checked here.

What does not go in: timing. How fast figures walk, which train or bus they meet and how many of them are
shown at a given playback speed is decided by movers.js; this file is the same at every speed.

Places. The simulation knows zones (platforms, hall, square, exit-a, exit-b), not doors. PLACE below says
which door of the model each business uses and where people stand or leave in each zone. It is this script's
own choice: paths.json names the doors `shop_hall_1`, `shop_north_3`, ... and nothing in the model says which
business is behind which. Everything else (who, where, whether they stop or buy) comes from the events.

Checks (the script stops on any failure): every route exists, keeps to the one-way escalators and the gate
directions, and avoids the five edges that paths.json marks as clipping street furniture; every journey starts
and ends at a train door, a bus door or beyond a cut face of the model; a figure is only ever hidden at a
shop door or beyond a cut face; an unknown decision label stops the build.
"""
import heapq, json, math, os, sys
from collections import Counter, defaultdict

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'web', 'live')
sys.path.insert(0, os.path.join(ROOT, 'sim'))
sys.dont_write_bytecode = True               # importing the engine must leave sim/ untouched
from engine import SERVICE_MIN, h01          # the engine's own service times and its per-visit random numbers

# ---------------------------------------------------------------- the stage: where zones and businesses are
# kind: door  = a shop door of the model; the figure steps in and is hidden while served
#       off   = a shop beyond a cut face; the figure walks off the model and comes back
#       dock  = the bike dock on the square; taking a bike ends the visit at the east edge
#       away  = "walk to ..., N min away, and leave the station": the figure walks off and does not come back
#       phone = ordered on the phone; the figure stands where it is
PLACE = {
    'halden-roast': dict(kind='door', node='shop_hall_2', zones=('gate-b', 'hall')),
    'crumb':        dict(kind='door', node='shop_hall_1', zones=('hall',)),
    'noodle-yard':  dict(kind='door', node='shop_north_3', zones=('square',)),
    'juniper':      dict(kind='door', node='shop_north_4', zones=('square',)),
    'stride':       dict(kind='door', node='shop_north_2', zones=('exit-a',)),
    'cobble-last':  dict(kind='off', node='exit_B', zones=('exit-b',)),
    'kiln-thread':  dict(kind='off', node='n189', zones=('exit-b',)),
    'loop':         dict(kind='dock', node='n190', then='exit_B', zones=('square',)),
    'halden-kino':  dict(kind='away', node='edge_west_pavement', zones=('nearby',)),
    'fieldhouse':   dict(kind='away', node='edge_south_pavement', zones=('nearby',)),
    'pantry':       dict(kind='phone', node=None, zones=('digital',)),
}
# Where people stand when they linger in a zone (open floor on the walk graph).
LINGER = {
    'platforms': ['n213', 'n214', 'n215', 'n216', 'n220', 'n221', 'n222', 'n223', 'n228', 'n163', 'n212', 'n219'],
    'hall':      ['n051', 'n106', 'n152', 'n129', 'n052', 'n075', 'n105', 'n151', 'n141'],
    'square':    ['fountain', 'n094', 'n095', 'n192', 'n191', 'n036', 'n096', 'n082', 'n194', 'n037', 'n038', 'n193'],
    'exit-a':    ['bus_stop_pad', 'n137', 'n138', 'exit_A', 'n085'],
    'exit-b':    ['n190', 'n060', 'square_edge_ne', 'square_edge_e'],
}
# Where people come in from the street and where they go out: (share, nodes). Bus doors are met at the bus's stop.
ENTER = {
    'exit-a': [(0.45, ['bus_door_front', 'bus_door_rear']), (0.30, ['edge_east_pavement', 'n181']), (0.25, ['edge_west_pavement'])],
    'square': [(0.45, ['exit_B', 'n120', 'n189']), (0.35, ['edge_south_pavement', 'n188']), (0.20, ['edge_west_pavement'])],
}
LEAVE = {
    'exit-a': [(0.45, ['bus_door_front', 'bus_door_rear']), (0.30, ['edge_east_pavement', 'n181']), (0.25, ['edge_west_pavement'])],
    'exit-b': [(1.0, ['exit_B', 'n120', 'n189'])],
    'square': [(0.60, ['edge_south_pavement', 'n188']), (0.40, ['edge_west_pavement'])],
}
LEAVE_LABEL = {'Leave by Exit A (north road, bus stop) and go on their way': 'exit-a',
               'Leave by Exit B (east road) and go on their way': 'exit-b',
               'Leave across the square and go on their way': 'square'}
OFFSTAGE = {'exit_B', 'n120', 'n189', 'edge_east_pavement', 'n181', 'edge_west_pavement', 'edge_south_pavement', 'n188'}
BUS_DOORS = {'bus_door_front', 'bus_door_rear'}
TRAIN_DOORS = {'A': [0, 1, 2, 3, 4, 5, 6], 'B': [0, 1, 2, 3, 4, 5, 6, 7, 8]}   # track A doors 7 and 8 face the escalator: no way round
GATES_OUT, GATES_IN = (3, 4, 5), (6, 7)                                      # as the page's train and gate loop uses them
UP_ESCALATORS = ('main_0', 'main_1')
# Links this script adds to the graph. The rear bus door hangs on one edge that clips the shelter totem (left out
# below with the other four furniture clips), so it is reached along the stop pad instead.
EXTRA_EDGES = [('bus_stop_pad', 'n135')]
# Room to the side at a node: how far (units) a figure may keep to its own side of the path there without touching
# furniture, railings or walls. The walk graph is the loop's own paths, which pass some furniture with a hand's
# width to spare, so this is measured, not assumed: on the page's model, the clear distance around every edge of
# the graph in a slab from ankle to head height, less a figure's half width. A node that is not listed has none
# (figures keep to the path). Measure again if the model's furniture moves (the top of web/live3d/movers.js
# holds the audit that lists every walk).
ROOM = dict((k, float(v)) for k, v in (kv.split(':') for kv in (
    'exit_A:0.47 n002:0.25 n003:0.08 n009:0.26 n012:0.1 n013:0.43 n014:0.09 n017:0.09 n026:0.26 n029:0.45 '
    'n030:0.13 n033:0.13 n035:0.13 n038:0.16 n039:0.25 n048:0.26 n051:0.12 n052:0.43 n053:0.45 n056:0.6 '
    'n057:0.13 n064:0.25 n066:0.6 n067:0.6 n071:0.1 n075:0.29 n076:0.29 n080:0.6 n084:0.09 n085:0.37 '
    'n097:0.6 n098:0.6 n100:0.45 n101:0.08 n104:0.08 n105:0.45 n106:0.14 n110:0.28 n111:0.28 n112:0.09 '
    'n115:0.09 n116:0.25 n117:0.25 n123:0.6 n127:0.45 n128:0.45 n129:0.35 n132:0.25 n133:0.25 n138:0.6 '
    'n140:0.45 n141:0.23 n142:0.23 n145:0.6 n148:0.6 n149:0.34 n150:0.51 n151:0.09 n152:0.35 n153:0.25 '
    'n162:0.25 n163:0.25 n164:0.25 n167:0.25 n168:0.25 n189:0.6 n194:0.41 n195:0.6 n196:0.6 n211:0.25 '
    'n212:0.25 n213:0.25 n214:0.25 n215:0.25 n216:0.25 n217:0.25 n218:0.25 n219:0.25 n220:0.25 n221:0.25 '
    'n222:0.25 n223:0.25 n224:0.25 n225:0.25 n226:0.25 n227:0.25 n228:0.25 n229:0.26 n230:0.26 n231:0.26 '
    'n232:0.13 n233:0.11').split()))
# Nodes this script moves (x, z). Some of the loop's own paths brush furniture closely enough for a figure's body to
# overlap it: a cafe chair on the square's east path, cafe tables on the north pavement, the end of the balustrade at
# the head of the platform escalator, and a bench by the fountain. Measured against this model's node ids and
# furniture, like ROOM: check again if either changes.
MOVE = {'n191': (20.0, -15.35), 'n192': (0.6, -15.35), 'n183': (-26.05, -30.9), 'n006': (13.8, 9.55), 'n007': (13.8, 8.6),
        'n193': (-2.4, -19.5), 'n092': (-0.5, -30.9), 'n044': (-12.7, -30.9)}
LINGER_MIN, BROWSE_MIN, PHONE_MIN, DOCK_MIN = 4.0, 1.0, 2.0, 1.0             # minutes; the first two as in sim/engine.py
COATS = ['bloom', 'blush', 'clay', 'lilac', 'plum', 'sage', 'stone']
KINDS = ['plain', 'pack', 'case']
KIND_OF = {'a backpack': 1, 'a suitcase': 2, 'something large': 2, 'a pushchair': 2}
PACE = {'walks fast': 115, 'walks at a normal pace': 100, 'walks slowly': 82, 'avoids stairs, takes the lift': 85}
E_WALK, E_GATE, E_ZEBRA_N, E_ZEBRA_W, E_ESC, E_LIFT = 0, 1, 2, 3, 10, 20   # edge kinds in a route (10 + escalator, 20 + cab)
A_EXIT, A_HIDE, A_LINGER, A_PAUSE = 0, 1, 2, 3                              # what happens at the end of a leg


def die(msg):
    sys.exit('build_people: ' + msg)


# ---------------------------------------------------------------- the walk graph
class Graph:
    def __init__(self, paths):
        g = paths['walk_graph']
        self.node = {n['id']: n for n in g['nodes']}
        for n, (x, z) in MOVE.items():
            if n not in self.node: die(f'MOVE names {n!r}, which paths.json does not have')
            self.node[n] = dict(self.node[n], p=[x, self.node[n]['p'][1], z])
        self.esc = list(paths['escalators'])
        self.adj = defaultdict(list)                       # a -> [(b, length, kind code, tag)]
        skipped = []
        for e in g['edges']:
            a, b, k = e['a'], e['b'], e['kind']
            if a in MOVE or b in MOVE: e = dict(e, length=round(math.dist(self.node[a]['p'], self.node[b]['p']), 3))
            if k == 'walk' and e.get('passes_through') and not (a.startswith('shop_') or b.startswith('shop_')):
                skipped.append((a, b, e['passes_through'])); continue          # the loop journeys that clip furniture
            if k == 'escalator':
                src = e['one_way_from']; dst = b if src == a else a
                self.adj[src].append((dst, e['length'], E_ESC + self.esc.index(e['escalator']), 'esc:' + e['escalator']))
            elif k == 'gate':
                paid, free = (a, b) if a.endswith('_paid') else (b, a)
                n = int(a.split('_')[1])
                if n in GATES_OUT: self.adj[paid].append((free, e['length'], E_GATE, f'gate:{n}'))
                elif n in GATES_IN: self.adj[free].append((paid, e['length'], E_GATE, f'gate:{n}'))
                else: die(f'gate {n} has an edge but no direction')
            elif k == 'lift':
                for x, y in ((a, b), (b, a)): self.adj[x].append((y, e['length'], E_LIFT + e['cab'], 'lift'))
            else:
                code = {'walk': E_WALK, 'train_door': E_WALK, 'zebra_north': E_ZEBRA_N, 'zebra_west': E_ZEBRA_W}.get(k)
                if code is None: die(f'unknown edge kind {k!r}')
                for x, y in ((a, b), (b, a)): self.adj[x].append((y, e['length'], code, k))
        for a, b in EXTRA_EDGES:
            pa, pb = self.node[a]['p'], self.node[b]['p']
            for x, y in ((a, b), (b, a)): self.adj[x].append((y, round(math.dist(pa, pb), 3), E_WALK, 'walk'))
        self.skipped = skipped
        self.cache = {}

    def edges(self, ix):
        """Directed edges for the page: [from, to, length, kind, gate number or -1]."""
        return [[ix[a], ix[b], round(w, 3), code, int(tag[5:]) if tag.startswith('gate:') else -1]
                for a in self.adj for (b, w, code, tag) in self.adj[a]]

    def route(self, src, dst, gate_out, gate_in, esc_up, lift):
        """Shortest walk from src to dst for one person: their gate, their up escalator, lift instead of the main escalators."""
        key = (src, dst, gate_out, gate_in, esc_up, lift)
        if key in self.cache: return self.cache[key]

        def ok(tag):
            if tag.startswith('gate:'): return int(tag[5:]) in (gate_out, gate_in)
            if tag == 'lift': return lift
            if tag.startswith('esc:main'): return not lift and (tag[4:] == esc_up or tag[4:] not in UP_ESCALATORS)
            return True

        best, prev, heap = {src: 0.0}, {}, [(0.0, src)]
        while heap:
            d, u = heapq.heappop(heap)
            if u == dst: break
            if d > best.get(u, 1e18): continue
            for v, w, code, tag in self.adj[u]:
                if not ok(tag): continue
                if (v in OFFSTAGE or v in BUS_DOORS or v.startswith(('shop_', 'train_'))) and v != dst: continue   # never pass through a door or off the model
                if d + w < best.get(v, 1e18) - 1e-9:
                    best[v] = d + w; prev[v] = (u, code); heapq.heappush(heap, (d + w, v))
        if dst not in prev and src != dst: die(f'no route {src} -> {dst} (gates {gate_out}/{gate_in}, {esc_up}, lift={lift})')
        out, u = [dst], dst
        while u != src:
            u, code = prev[u]; out += [code, u]
        out.reverse()
        self.cache[key] = (tuple(out), best.get(dst, 0.0))
        return self.cache[key]


# ---------------------------------------------------------------- one visit in one world -> legs
def pick(options, u):
    """options: [(share, [nodes])]; u in [0, 1) picks the group by share, then a node of it."""
    acc = 0.0
    for share, nodes in options:
        if u < acc + share or (share, nodes) == options[-1]:
            k = min(len(nodes) - 1, int((u - acc) / share * len(nodes))) if share > 0 else 0
            return nodes[max(0, k)]
        acc += share


class Builder:
    def __init__(self, graph, biz, agents):
        self.g, self.biz, self.agents = graph, biz, agents
        self.stats = Counter()
        self.lengths = []

    def params(self, vid, agent):
        """What is fixed for a person on a visit, in both worlds: gates, up escalator, lift, train doors."""
        u = lambda *k: h01(vid, 'stage', *k)
        lift = self.agents.get(agent, {}).get('stable', {}).get('mobility') == 'avoids stairs, takes the lift'
        return dict(gate_out=GATES_OUT[int(u('gate-out') * len(GATES_OUT))], gate_in=GATES_IN[int(u('gate-in') * len(GATES_IN))],
                    esc=int(u('esc') * len(UP_ESCALATORS)), lift=lift,
                    door={t: d[int(u('door', t) * len(d))] for t, d in TRAIN_DOORS.items()})

    def legs(self, vid, events, sales_out, day_first, step_min, tick_of_day):
        """(start, legs) of the visit in one world: start is a node or 'train'; a leg is [to, action, dwell, business] with
        `to` a node, 'train' (board the next train) or None (stay). Appends this world's sales to sales_out."""
        g = self.g
        u = lambda *k: h01(vid, 'stage', *k)                # a number fixed by the visit: the same in both worlds
        prm = self.params(vid, events[0]['agent'])
        rp = (prm['gate_out'], prm['gate_in'], UP_ESCALATORS[prm['esc']], prm['lift'])
        engine_exit = (lambda x: 'exit-a' if x < 0.4 else 'exit-b' if x < 0.7 else 'square')(h01(vid, 'exit'))

        zone0 = events[0]['zone']
        if zone0 == 'platforms': start = 'train'
        elif zone0 in ENTER: start = pick(ENTER[zone0], u('enter'))
        else: die(f'{vid}: a visit cannot start in zone {zone0!r}')

        legs, cur, n_linger, length = [], start, 0, 0.0
        ticks = lambda m: round(m / step_min * 100)

        def go(dst, action, dwell_min=0.0, b=-1):
            """Walk from where the person is to dst (a node, or 'train' to board), then do `action`."""
            nonlocal cur, length
            if cur == dst:
                if dst == 'train': die(f'{vid}: train to train')
                legs.append([None, action, ticks(dwell_min), b]); return
            for t in 'AB':                                   # both tracks must work: the page picks the train that is there
                a, z = (f'train_{t}_door_{prm["door"][t]}' if x == 'train' else x for x in (cur, dst))
                lng = g.route(a, z, *rp)[1]
                if 'train' not in (cur, dst): break
            length += lng
            legs.append([dst, action, ticks(dwell_min), b]); cur = dst

        def stay(action, dwell_min, b=-1):
            if cur == 'train': go(LINGER['platforms'][int(u('spot', len(legs)) * len(LINGER['platforms']))], action, dwell_min, b)
            elif legs and legs[-1][1] == action and legs[-1][3] == b: legs[-1][2] += ticks(dwell_min)
            else: legs.append([None, action, ticks(dwell_min), b])

        def leave(zone):
            dst = pick(LEAVE[zone], u('leave', zone))
            if cur == start and start != 'train':            # walked in and straight out again: a passer-by leaves by another way
                groups = [n for _, n in LEAVE[zone]]
                k = next(i for i, n in enumerate(groups) if dst in n)
                if start in groups[k]:
                    if len(groups) > 1: dst = groups[(k + 1) % len(groups)][0]
                    else: dst = next(n for n in groups[k] if n != start)
            go(dst, A_EXIT)

        pending, done = None, False
        for e in events:
            if done: die(f'{vid}: events after the visit ended ({e["kind"]} {e["choice"]})')
            kind, choice = e['kind'], e['choice']
            if kind == 'timeout':
                if pending: die(f'{vid}: timeout with a shop pending')
                leave(engine_exit); done = True
            elif kind == 'next':
                if choice == 'leave':
                    if e['label'] not in LEAVE_LABEL: die(f'{vid}: unknown way out {e["label"]!r}')
                    leave(LEAVE_LABEL[e['label']]); done = True
                elif choice == 'train':
                    go('train', A_EXIT); done = True
                elif choice == 'linger':
                    spots = LINGER.get(e['zone']) or die(f'{vid}: nowhere to linger in {e["zone"]!r}')
                    if cur in spots or (legs and legs[-1][1] == A_LINGER): stay(A_LINGER, LINGER_MIN)
                    else: go(spots[int(u('spot', n_linger) * len(spots))], A_LINGER, LINGER_MIN)
                    n_linger += 1
                elif choice != 'stop': die(f'{vid}: unknown next choice {choice!r}')
            elif kind == 'where':
                if choice == 'none': continue
                if not choice.startswith('shop_') or choice[5:] not in PLACE: die(f'{vid}: no place for {choice!r}')
                pending = choice[5:]
            elif kind == 'buy':
                if not pending: die(f'{vid}: a buy with no shop chosen')
                bid, pl, bought = pending, PLACE[pending], choice != 'none'
                pending = None
                bi = self.biz_ix[bid]
                if bought:
                    if e.get('business') != bid: die(f'{vid}: bought at {e.get("business")!r}, was going to {bid!r}')
                    t = tick_of_day[e['tick']]
                    sales_out.append([round(day_first[t['day']] + (e['clock'] - t['day_start_min']) / step_min, 2), bi])
                    self.stats['sale ' + bid] += 1
                service = SERVICE_MIN[self.biz[bid]['category']] if bought else BROWSE_MIN
                if pl['kind'] == 'door': go(pl['node'], A_HIDE, max(service, BROWSE_MIN), bi)
                elif pl['kind'] == 'off': go(pl['node'], A_HIDE, max(service, BROWSE_MIN) + 2 * self.biz[bid]['location']['walk_min'], bi)
                elif pl['kind'] == 'dock':
                    go(pl['node'], A_PAUSE, DOCK_MIN, bi)
                    if bought: go(pl['then'], A_EXIT); done = True
                elif pl['kind'] == 'away':                   # came in by the very edge the place lies beyond: cross the model instead
                    go(pl['node'] if cur != pl['node'] else next(n for n in ('edge_east_pavement', 'edge_south_pavement') if n != pl['node']), A_EXIT)
                    done = True
                elif pl['kind'] == 'phone': stay(A_PAUSE, PHONE_MIN, bi)
            else: die(f'{vid}: unknown event kind {kind!r}')
        if not done:                                         # the run ended mid-visit (day end, or a shop still pending)
            self.stats['unfinished'] += 1
            leave(engine_exit)

        while legs and legs[0][0] is None: legs.pop(0)        # what happens before they walk in happens beyond the model
        if not legs:
            self.stats['never on stage'] += 1
            return start, []
        # audit: figures appear and vanish only at a train door, a bus door or beyond a cut face, and hide only in a shop or off the model
        if start != 'train' and start not in OFFSTAGE and start not in BUS_DOORS: die(f'{vid}: starts in the open at {start}')
        at = start
        for k, (dst, action, _, _) in enumerate(legs):
            at = dst or at
            if action == A_HIDE and not (at.startswith('shop_') or at in OFFSTAGE): die(f'{vid}: hides in the open at {at}')
            if action == A_EXIT and (k != len(legs) - 1 or not (at == 'train' or at in OFFSTAGE or at in BUS_DOORS)): die(f'{vid}: leaves the scene in the open at {at}')
        if legs[-1][1] != A_EXIT: die(f'{vid}: does not end with an exit')
        self.lengths.append(length)
        return start, legs


def main(run):
    run = run.rstrip('/')
    j = lambda *p: json.load(open(os.path.join(ROOT, *p)))
    # The world as the run saw it: the run's own copy of a world file wins over today's (a business can change
    # category, and with it how long a buyer stays, between runs).
    wj = lambda name: json.load(open(os.path.join(run, 'world', name) if os.path.exists(os.path.join(run, 'world', name)) else os.path.join(ROOT, 'world', name)))
    paths = j('web', 'live3d', 'export', 'paths.json')
    biz_list = wj('businesses.json')['businesses']
    biz = {b['id']: b for b in biz_list}
    sc = wj('scenario.json')
    agents = {a['id']: a for a in wj('agents.json')['agents']}
    visits = {v['id']: v for v in wj('visits.json')['visits']}
    step = sc['step_min']
    mins = lambda t: int(t[:2]) * 60 + int(t[3:])
    day_first, day_start_min = {}, {}
    for t in sc['ticks']:
        if t['day'] not in day_first: day_first[t['day']] = t['tick']; day_start_min[t['day']] = mins(t['time'])
    tick_of_day = {t['tick']: {'day': t['day'], 'day_start_min': day_start_min[t['day']]} for t in sc['ticks']}

    graph = Graph(paths)
    for bid, pl in PLACE.items():
        if bid not in biz: die(f'PLACE names {bid!r}, which the run\'s businesses.json does not have')
        if biz[bid]['location']['zone'] not in pl['zones']: die(f'{bid} is in zone {biz[bid]["location"]["zone"]!r}; PLACE expects {pl["zones"]}')
        for n in (pl.get('node'), pl.get('then')):
            if n and n not in graph.node: die(f'PLACE {bid}: no node {n!r} in paths.json')
        if pl['kind'] == 'door' and not pl['node'].startswith('shop_'): die(f'{bid}: a door must be a shop_* node')
        if pl['kind'] in ('off', 'away') and pl['node'] not in OFFSTAGE: die(f'{bid}: {pl["node"]} is not beyond a cut face')
    for b in biz:
        if b not in PLACE: die(f'no place for business {b!r}: add it to PLACE')
    cut = paths['model_cut']
    for n in OFFSTAGE:
        x, _, z = graph.node[n]['p']
        if not (x < cut['X_min'] or x > cut['X_max'] or z > cut['Z_max']): die(f'{n} is inside the model, not beyond a cut face')
    for n in ROOM:
        if n not in graph.node: die(f'ROOM names {n!r}, which paths.json does not have')
    for group in (*LINGER.values(), *[n for o in (*ENTER.values(), *LEAVE.values()) for _, n in o]):
        for n in group:
            if n not in graph.node: die(f'no node {n!r} in paths.json')

    B = Builder(graph, biz, agents)
    B.biz_ix = {b['id']: i for i, b in enumerate(biz_list)}
    ev = {}
    for w in ('on', 'off'):
        by = defaultdict(list)
        for line in open(os.path.join(run, w, 'events.jsonl')):
            e = json.loads(line); by[e['visit']].append(e)
        ev[w] = by
    first = lambda v: (ev['on'].get(v) or ev['off'][v])[0]
    order = sorted(set(ev['on']) | set(ev['off']), key=lambda v: (tick_of_day[first(v)['tick']]['day'], first(v)['clock'], v))

    names = sorted(graph.node)
    ix = {n: i for i, n in enumerate(names)}
    code = lambda n: -2 if n == 'train' else -1 if n is None else ix[n]
    flat = lambda legs: [x for (dst, action, dwell, b) in legs for x in (code(dst), action, dwell, b)]
    sales = {'on': [], 'off': []}
    rows, differ = [], 0
    for vid in order:
        e0 = first(vid)
        plans = {w: B.legs(vid, ev[w][vid], sales[w], day_first, step, tick_of_day) for w in ('on', 'off') if vid in ev[w]}
        start = next(iter(plans.values()))[0]
        if any(p[0] != start for p in plans.values()): die(f'{vid}: starts in different places in the two worlds')
        on, off = (plans[w][1] if w in plans else [] for w in ('on', 'off'))
        t = tick_of_day[e0['tick']]
        p0 = round(day_first[t['day']] + (e0['clock'] - t['day_start_min']) / step, 2)
        a = agents.get(e0['agent'], {}); m = visits.get(vid, {}).get('moment', {})
        coat = int(h01(e0['agent'], 'coat') * len(COATS))
        kind = KIND_OF.get(m.get('carrying'), 0) if m else int(h01(vid, 'kind') * 3)
        umb = (1 + int(h01(vid, 'umbrella') * 4)) if (m.get('umbrella') == 'has an umbrella' if m else h01(vid, 'has-umbrella') < 0.33) else 0
        pace = PACE.get(a.get('stable', {}).get('mobility'), 100)
        prm = B.params(vid, e0['agent'])
        packed = prm['gate_out'] | prm['gate_in'] << 3 | prm['esc'] << 6 | int(prm['lift']) << 7 | prm['door']['A'] << 8 | prm['door']['B'] << 12
        buyer = any(l[1] in (A_HIDE, A_PAUSE) and l[3] >= 0 for p in (on, off) for l in p)
        differ += on != off
        rows.append([p0, t['day'], coat * 3 + kind, umb, pace, int(h01(vid, 'show') * 1000), int(on != off) | 2 * int(buyer), packed, code(start),
                     flat(on), 0 if on == off else flat(off)])
    for w in sales: sales[w].sort()

    def tag(n):
        if n in OFFSTAGE: return 'off'
        if n in BUS_DOORS: return 'bus'
        if n.startswith('train_'): return 'train' + n.split('_')[1]
        if n.startswith('shop_'): return 'shop'
        if n.startswith(('platform_', 'esc_', 'lift_', 'gate_', 'zebra_')): return 'tight'
        return ''
    narrow = {'tight', 'shop', 'bus', 'trainA', 'trainB'}
    zebra_ends = {x for a in graph.adj for (b, _, c, _) in graph.adj[a] if c in (E_ZEBRA_N, E_ZEBRA_W) for x in (a, b)}
    nodes = []
    for n in names:
        nd = graph.node[n]; tg = tag(n)
        slack = 0.0 if tg in narrow or n in zebra_ends or tg == 'off' else ROOM.get(n, 0.0)
        nodes.append([n, *[round(c, 3) for c in nd['p']], nd['level'], tg, slack])
    L = sorted(B.lengths)
    doc = {'run': os.path.basename(run), 'step_min': step, 'days': {str(d): day_first[d] for d in day_first}, 'walk_median': round(L[len(L) // 2], 1),
           'about': 'Built by tools/build_people.py. visits: [start time (ticks), day, figure (coat * 3 + kind), umbrella (0 none, 1-4), pace (%), '
                    'rank (0-999, by hash), flags (1 differs between worlds, 2 stops at a business in either), route choices (bits 0-2 gate out, '
                    '3-5 gate in, 6 up escalator, 7 lift instead of the main escalators, 8-11 door on track A, 12-15 door on track B), start '
                    '(node, or -2 off a train), legs with Savant, legs under Rotation (0 = same; [] = never on the model)]. legs: flat '
                    '[to, action, dwell (ticks * 100), business] * n; to >= 0 a node, -1 stay, -2 board a train; action 0 leave the scene, '
                    '1 hidden (in a shop or off the model), 2 linger, 3 pause. nodes: [id, x, y, z, level, tag, room to the side]. '
                    'edges (directed): [from, to, length, kind, gate]; kind 0 walk, 1 gate, 2 north zebra, 3 west zebra, 10 + escalator, '
                    '20 + lift cab. sales: [time (ticks), business] of every purchase, per world. walk_median: the median walk of a visit (units).',
           'coats': COATS, 'kinds': KINDS, 'escalators': graph.esc, 'up_escalators': list(UP_ESCALATORS), 'business': [b['id'] for b in biz_list],
           'place': {bid: {'kind': pl['kind'], 'node': ix[pl['node']] if pl['node'] else -1} for bid, pl in PLACE.items()},
           'nodes': nodes, 'edges': graph.edges(ix), 'visits': rows, 'sales': sales}
    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, 'people.json')
    json.dump(doc, open(out, 'w'), separators=(',', ':'))
    print(f'people.json: run {doc["run"]}, {len(rows)} visits ({differ} differ between the worlds), {len(nodes)} nodes, {len(doc["edges"])} directed edges, '
          f'{len(graph.cache)} routes checked, sales on {len(sales["on"])} / off {len(sales["off"])}, {os.path.getsize(out) / 1024:.0f} kB')
    print(f'  walk per visit: median {L[len(L) // 2]:.0f}, 10% under {L[len(L) // 10]:.0f}, 10% over {L[len(L) * 9 // 10]:.0f}, longest {L[-1]:.0f} units')
    if graph.skipped: print('  edges left out (clip furniture):', ', '.join(f'{a}-{b}' for a, b, _ in graph.skipped))
    if B.stats['never on stage']: print(f'  {B.stats["never on stage"]} visit-worlds happen wholly beyond the model (in and out by the same edge)')
    if B.stats['unfinished']: print(f'  {B.stats["unfinished"]} visit-worlds had no last decision in the run; they leave by their own exit')


if __name__ == '__main__':
    if len(sys.argv) != 2: die('usage: python3 tools/build_people.py runs/<run>')
    main(sys.argv[1])
