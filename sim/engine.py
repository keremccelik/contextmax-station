"""Halden Cross simulation: two worlds, the same people, different screens.

The engine is a 10-minute tick loop. At each tick the screen policy decides what the eleven ad
screens show: an even rotation (world "off") or Savant (world "on"). People then move through the
station step by step. At every step they may notice the screens around them and make one
decision. A decider answers it: simple rules (dry run) or Snap, which returns a probability for
every option. The engine samples from those probabilities with a random number fixed per visit and
step, so both worlds draw the same numbers.

Savant only ever sees aggregates: footfall, people per zone, sales per business, discounts spent
and gate rejections. It never sees a person.

  python3 sim/engine.py dry                       # both worlds, 3 days, rules only
  python3 sim/engine.py pilot                     # Friday 16:00-19:00, Snap people, Savant screens
  python3 sim/engine.py full                      # 3 days, Snap people, Savant screens
"""
import hashlib, heapq, json, os, sys, time
from collections import Counter, defaultdict

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
W = os.path.join(ROOT, 'world')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------- the station
EDGES = {('platforms', 'hall'): 2.0, ('hall', 'square'): 1.5, ('hall', 'exit-a'): 1.0, ('hall', 'exit-b'): 1.0, ('exit-a', 'square'): 1.0}
LIFT_EDGES = {('platforms', 'hall'), ('hall', 'square')}
ZONE_NAME = {'platforms': 'on the island platform', 'hall': 'in the ticket hall under the square', 'square': 'on the garden square above the station',
             'exit-a': 'at Exit A, by the north road and the bus stop', 'exit-b': 'at Exit B, by the east road'}
EXITS = {'exit-a': 'leave by Exit A (north road, bus stop)', 'exit-b': 'leave by Exit B (east road)', 'square': 'leave across the square'}
SHOP_ZONE = {'gate-b': 'hall'}
SERVICE_MIN = {'coffee': 3, 'bakery': 2, 'food': 6, 'bar': 25, 'soft drinks': 10, 'sneakers': 12, 'shoes': 10, 'craft shop': 6,
               'bike share': 1, 'grocery delivery': 2, 'cinema': 0, 'gym': 0}
ATTENTION = {'looking around': 0.75, 'scrolling on the phone': 0.3, 'on a phone call': 0.45, 'following a map on the phone': 0.35}
FAR_SCREENS = {'roof-b1', 'roof-l2', 'facade'}


def h01(*parts):
    """A number in [0, 1) fixed by its key: the same in both worlds."""
    return int(hashlib.sha256('|'.join(map(str, parts)).encode()).hexdigest()[:12], 16) / 16 ** 12


def mins(t):
    h, m = map(int, t.split(':')); return h * 60 + m


def neighbours(z):
    for (a, b), m in EDGES.items():
        if a == z: yield b, m, (a, b)
        if b == z: yield a, m, (a, b)


def route(src, dst, mobility):
    """Shortest walk: (minutes, zones passed after src)."""
    pace = {'walks fast': 0.8, 'walks at a normal pace': 1.0, 'walks slowly': 1.5, 'avoids stairs, takes the lift': 1.2}[mobility]
    best, heap = {src: 0}, [(0, src, [])]
    while heap:
        d, z, path = heapq.heappop(heap)
        if z == dst: return round(d, 1), path
        for n, m, e in neighbours(z):
            m = m * pace + (1.0 if mobility == 'avoids stairs, takes the lift' and e in LIFT_EDGES else 0)
            if d + m < best.get(n, 1e9):
                best[n] = d + m; heapq.heappush(heap, (d + m, n, path + [n]))
    return 0, []


# ---------------------------------------------------------------- the world data
class World:
    def __init__(self):
        j = lambda f: json.load(open(os.path.join(W, f)))
        self.biz = {b['id']: b for b in j('businesses.json')['businesses']}
        self.ads = {a['id']: a for a in j('ads.json')['ads']}
        self.screens = j('screens.json')['screens']
        sc = j('scenario.json'); self.days = sc['days']; self.ticks = sc['ticks']
        self.agents = {a['id']: a for a in j('agents.json')['agents']}
        self.visits = j('visits.json')['visits']
        self.tick_of = {(t['day'], t['time']): t for t in self.ticks}

    def day_type(self, day):
        wd = self.days[day - 1]['weekday']
        return 'saturday' if wd == 'Saturday' else 'sunday' if wd == 'Sunday' else 'weekday'

    def is_open(self, bid, day, minute):
        hours = self.biz[bid]['hours'][self.day_type(day)]
        if hours == 'closed': return False
        o, c = (mins(x) for x in hours.split('-'))
        if c <= o: c += 1440
        return o <= minute < c

    def zone(self, bid):
        z = self.biz[bid]['location']['zone']; return SHOP_ZONE.get(z, z)

    def offers(self, bid, day, minute, promos):
        """Active discounts at the till: standing offers in their window plus Savant's on-screen promotions."""
        out = {}
        for o in self.biz[bid].get('standing_offers', []):
            if mins(o['from']) <= minute < mins(o['to']):
                for p in o['products']: out[p] = max(out.get(p, 0), o['pct'])
        for (b, p), pct in promos.items():
            if b == bid: out[p] = max(out.get(p, 0), pct)
        return out


def chip(ad):
    if ad.get('discount_pct'): return f"-{ad['discount_pct']}%"
    return ad.get('chip') or f"£{ad['price']:g}"


# ---------------------------------------------------------------- one person on one visit
class Person:
    def __init__(self, world, visit, memory):
        self.w, self.v, self.a = world, visit, world.agents[visit['agent']]
        self.m = dict(visit['moment'])
        self.day, self.start = visit['day'], mins(visit['time'])
        self.clock, self.step = float(self.start), 0
        self.zone = 'platforms' if visit['enters'] == 'off a train' else 'exit-a' if h01(visit['id'], 'door') < 0.5 else 'square'
        self.money, self.noticed, self.log, self.done = float(self.m['spendable_gbp']), {}, [], False
        self.at_shop, self.memory, self.stage = None, memory, None
        u = h01(visit['id'], 'exit')
        self.exit = 'exit-a' if u < 0.4 else 'exit-b' if u < 0.7 else 'square'      # which way they leave, if they leave on foot
        self.knows = set()
        for bid, b in world.biz.items():
            z = b['location']['zone']
            if z == 'digital': continue
            if z == 'nearby' and self.a['familiarity'] == 'passes through every day': self.knows.add(bid)
            elif z != 'nearby' and self.a['familiarity'] != 'first time here': self.knows.add(bid)
        for line in memory: self.knows.add(line['business'])

    @property
    def used(self): return self.clock - self.start

    @property
    def left(self): return self.v['max_minutes'] - self.used

    def notice(self, screen_ads, zones, waiting=False):
        for z in zones:
            for s in self.w.screens:
                if s['zone'] != z or s['id'] not in screen_ads: continue
                ad = screen_ads[s['id']]
                base = 0.6 if waiting else 0.4
                p = base * ATTENTION[self.m['attention']]
                if s['id'] in FAR_SCREENS and self.a['stable']['far_sight'] != 'reads distant signs easily': p *= 0.3
                if h01(self.v['id'], self.step, 'see', s['id'], z) < p:
                    key = (ad['business'], ad['headline'])
                    if key not in self.noticed:
                        self.noticed[key] = ad; self.knows.add(ad['business'])

    def facts(self):
        a, m = self.a['stable'], self.m
        phone = a['phone']
        lines = [f"Has about £{self.money:.0f} to spend; pays {'by phone' if a['payment'] == 'phone' else 'by card' if a['payment'] == 'card' else 'with cash only'}. Transit card: {m['transit_card']}.",
                 (f"Phone: smartphone, battery {m['phone_battery']}, {m['mobile_data']}, {m['power_bank']}." if phone == 'smartphone' else f"Phone: {phone}."),
                 f"{m['headphones'].capitalize()}; {m['attention']}.",
                 f"Carrying {m['carrying']}; {m['drink_in_hand']}; {m['snack_in_bag']}.",
                 f"{m['umbrella'].capitalize()}; {m['coat']}; {m['shoes']}; {m['hat_or_gloves']}.",
                 f"{a['mobility'].capitalize()}; {a['bike']}; {a['far_sight']}.",
                 f"{m['companions'].capitalize()}. {self.a['familiarity'].capitalize()}; {m['earlier_today']}."]
        return lines

    def describe(self, tick, situation):
        t, day = tick, self.w.days[self.day - 1]
        hh, mm = divmod(int(self.clock), 60)
        out = ['Facts about this person:'] + ['- ' + x for x in self.facts()]
        light = 'daylight' if t['daylight'] > 0.6 else 'dusk' if t['daylight'] > 0 else 'dark'
        weather = f"{t['weather']}{' ' + str(t['rain_mm_h']) + ' mm/h' if t['rain_mm_h'] else ''}, {t['temp_c']:.0f}°C"
        out += ['Situation:', f"- {day['weekday']} {hh:02d}:{mm:02d} in December at Halden Cross, a London station under a garden square. It is {light}.",
                (f"- Outside: {weather}." if self.zone != 'platforms' else f"- Underground; on the way in it was {weather}."),
                f"- {'Got off a train' if self.v['enters'] == 'off a train' else 'Came in from the street'} {self.used:.0f} min ago. Now {ZONE_NAME[self.zone]}.",
                f"- Can spend at most {self.v['max_minutes']} minutes here in total; about {max(0, self.left):.0f} left.",
                f"- Trains: {t['line_status']}, about every {t['train_every_min']:g} min."]
        if self.noticed:
            out.append('Noticed on screens:')
            out += [f'- "{ad["headline"]} {ad["line"]}" ({self.w.biz[ad["business"]]["name"]}, {chip(ad)})' for ad in self.noticed.values()]
        if self.memory:
            out.append('Remembers from earlier visits:')
            out += [f"- {x['text']}" for x in self.memory[-4:]]
        if self.log:
            out.append('So far on this visit: ' + '; '.join(self.log) + '.')
        if situation: out.append(situation)
        return '\n'.join(out)

    # -------------------------------------------- the choices open at this step
    def options(self, tick, promos):
        o = {}
        if self.v['enters'] == 'from the street' or self.zone != 'platforms':
            o['train'] = 'Go down to the platform and take the next train' if self.zone != 'platforms' else 'Wait here for the next train and take it'
        o['leave'] = EXITS[self.exit][0].upper() + EXITS[self.exit][1:] + ' and go on their way'
        o['linger'] = 'Stay where they are for a few minutes'
        if self.places(tick, promos): o['stop'] = 'Stop somewhere first: a shop, café, bar, the bike dock, or buy something on the phone'
        return o

    def places(self, tick, promos):
        w, day, now = self.w, self.day, int(self.clock)
        o = {}
        for bid, b in w.biz.items():
            z = b['location']['zone']
            if bid in [x['business'] for x in self.memory] or bid in self.knows or (z not in ('nearby', 'digital') and w.zone(bid) in (self.zone, *[n for n, _, _ in neighbours(self.zone)])):
                if not w.is_open(bid, day, now): continue
                if z == 'digital':
                    if self.a['stable']['phone'] == 'smartphone' and self.m['mobile_data'] == 'mobile data works' and self.m['phone_battery'] != 'about to die' and self.a['stable']['payment'] != 'cash only':
                        o['shop_' + bid] = f"Order from {b['name']} ({b['category']}) on the phone"
                elif z == 'nearby':
                    o['shop_' + bid] = f"Walk to {b['name']} ({b['category']}), {b['location']['walk_min']} min away, and leave the station"
                elif bid == 'loop':
                    if self.a['stable']['bike'] == 'can ride a bike' and self.a['stable']['payment'] != 'cash only':
                        o['shop_' + bid] = f"Take a {b['name']} bike from the dock on the square and ride off"
                else:
                    where = 'right here' if w.zone(bid) == self.zone else ZONE_NAME[w.zone(bid)].replace('on the ', '').replace('in the ', '').replace('at ', '')
                    o['shop_' + bid] = f"Go to {b['name']} ({b['category']}), {where}"
        if o: o['none'] = 'Change their mind and carry on without stopping'
        return o

    def menu(self, bid, promos):
        b = self.w.biz[bid]; offers = self.w.offers(bid, self.day, int(self.clock), promos)
        o = {}
        for i, p in enumerate(b['products']):
            pct = offers.get(p['name'], 0); price = round(p['price'] * (1 - pct / 100), 2)
            if price > self.money + 1e-9: continue
            if self.a['stable']['payment'] == 'cash only' and b['location']['zone'] == 'digital': continue
            o[f'p{i}'] = f"{p['name']}, £{price:.2f}" + (f" ({pct}% off)" if pct else '')
        o['none'] = 'Buy nothing and move on'
        return o, offers


# ---------------------------------------------------------------- screen policies
class Rotation:
    """World "off": every ad in turn, evenly across the businesses that are open. No reading of the moment."""
    name = 'rotation'

    def __init__(self, world):
        self.w, self.cursor = world, 0

    def decide(self, tick, outcome):
        minute = mins(tick['time'])
        open_ads = [a for a in self.w.ads.values() if self.w.is_open(a['business'], tick['day'], minute)]
        by_biz = defaultdict(list)
        for a in open_ads: by_biz[a['business']].append(a)
        ring = []
        for k in range(max(len(v) for v in by_biz.values())):          # interleave businesses
            for b in sorted(by_biz):
                if k < len(by_biz[b]): ring.append(by_biz[b][k])
        out = {}
        for s in self.w.screens:
            out[s['id']] = dict(ring[self.cursor % len(ring)], discount_pct=0); self.cursor += 1
        # the three rooftop screens show three different businesses (three different ads if fewer are open); that also
        # keeps world "on"'s rooftop rule (no product twice, at most two rooftops for one business)
        from screen_rules import ROOF
        by_business, used = len(by_biz) >= len(ROOF), []
        for s in ROOF:
            clash = lambda a: any(a['id'] == u['id'] or (by_business and a['business'] == u['business']) for u in used)
            if clash(out[s]):
                out[s] = dict(next(a for a in ring if not clash(a)), discount_pct=0)
            used.append(out[s])
        return out, {}, {}


class RuleStandIn:
    """Dry run only: a crude rule in Savant's place, to test the plumbing of world "on"."""
    name = 'rules'

    def __init__(self, world):
        self.w, self.rot = world, Rotation(world)

    def decide(self, tick, outcome):
        out, _, _ = self.rot.decide(tick, outcome)
        if tick['weather'] in ('rain', 'drizzle'):
            out['shelter'] = dict(self.w.ads['kiln-thread-01'], discount_pct=0)
            out['col-2'] = dict(self.w.ads['halden-roast-02'], discount_pct=10)
        return out, {('halden-roast', 'Hot chocolate'): 10} if tick['weather'] in ('rain', 'drizzle') else {}, {}


# ---------------------------------------------------------------- deciders for people
class RuleDecider:
    """Dry run only: rough weights, no model."""
    def decide_many(self, items):
        out = []
        for state, options, kind, key in items:
            if kind == 'next':
                wts = {k: (3 if k == 'leave' else 4 if k == 'train' else 0.6 if k == 'linger' else 1.0) for k in options}
            elif kind == 'where':
                wts = {k: (1.5 if k == 'none' else 1.0) for k in options}
            else:
                wts = {k: (2.0 if k == 'none' else 1.0) for k in options}
            tot = sum(wts.values()); out.append({k: v / tot for k, v in wts.items()})
        return out


class SnapDecider:
    def __init__(self):
        from subq import Snap
        self.snap = Snap(concurrency=16)

    def decide_many(self, items):
        reqs = []
        for state, options, kind, key in items:
            if len(options) < 2: continue                         # a single option needs no question: its answer is certain
            q = {'next': 'What does this person do next? Pick what a real person in exactly this situation would most likely do.',
                 'where': 'Where does this person stop? Pick what a real person in exactly this situation would most likely do.',
                 'buy': 'This person is at the counter now. What do they buy, if anything? Pick what a real person in exactly this situation would most likely do.'}[kind]
            reqs.append((state, {'choice': {'type': 'choice', 'instructions': q, 'criteria': options}}))
        res = iter(self.snap.many(reqs))
        out = []
        for _, options, _, _ in items:
            if len(options) < 2: out.append({k: 1.0 for k in options}); continue
            r = next(res)
            if 'error' in r: out.append({'error': r['error']}); continue
            out.append(r['choice'].get('probabilities') or {r['choice']['choice']: 1.0})
        return out


def sample(probs, u):
    acc = 0.0
    for k in sorted(probs):
        acc += probs[k]
        if u < acc: return k
    return sorted(probs)[-1]


# ---------------------------------------------------------------- one world
def run_world(world, policy, decider, ticks, out_dir, label, log=print):
    os.makedirs(out_dir, exist_ok=True)
    tick_ids = {t['tick'] for t in ticks}
    by_tick = defaultdict(list)
    for v in world.visits:
        if v['tick'] in tick_ids: by_tick[v['tick']].append(v)
    budget = {}                                   # (day, business) -> £ left today
    memory = defaultdict(list)                   # agent -> remembered purchases in this world
    events, tick_rows, active = [], [], []
    outcome, last_screens = None, None
    all_ticks = list(ticks)
    last = ticks[-1]
    extra = [t for t in world.ticks if t['day'] == last['day'] and last['tick'] < t['tick'] <= last['tick'] + 7]
    prev_day = None
    # While the run goes, every finished tick is also appended to *.partial.jsonl, so the page can play a run that is
    # still going (tools/partial_view.py). The final files below are written once at the end, as before.
    part_t, part_e, n_e = open(os.path.join(out_dir, 'ticks.partial.jsonl'), 'w'), open(os.path.join(out_dir, 'events.partial.jsonl'), 'w'), 0
    for idx, tick in enumerate(all_ticks + extra):
        new_arrivals = tick in all_ticks
        if tick['day'] != prev_day:                  # the station closes for the night: nobody carries over
            for p in active: p.done = True
            active, prev_day = [], tick['day']
        t0 = time.time()
        if new_arrivals:
            screens, promos, meta = policy.decide(tick, outcome)
            last_screens, last_promos = screens, promos
        else:
            screens, promos, meta = last_screens, last_promos, {}
        minute0 = mins(tick['time']); end = minute0 + 10
        for v in by_tick.get(tick['tick'], []):
            active.append(Person(world, v, memory[v['agent']]))
        sales = defaultdict(lambda: {'sales': 0, 'revenue': 0.0, 'discount_spent': 0.0})
        zone_seen = Counter()
        calls = 0
        while True:
            ready = [p for p in active if not p.done and p.clock < end]
            if not ready: break
            items = []
            for p in ready:
                if p.at_shop:
                    opts, offers = p.menu(p.at_shop, promos)
                    situation = f"Now at {world.biz[p.at_shop]['name']} ({world.biz[p.at_shop]['category']})."
                    items.append((p.describe(tick, situation), opts, 'buy', (p, offers)))
                elif p.stage == 'where':
                    items.append((p.describe(tick, 'They have decided to stop somewhere before going on.'), p.places(tick, promos), 'where', (p, None)))
                else:
                    p.notice(screens, [p.zone])
                    zone_seen[p.zone] += 1
                    items.append((p.describe(tick, ''), p.options(tick, promos), 'next', (p, None)))
            probs = decider.decide_many(items); calls += len(items)
            for wait in (15, 30, 60, 120, 240, 480, 900):   # a failed decision is retried, never replaced by a guess
                bad = [k for k, pr in enumerate(probs) if 'error' in pr]
                if not bad: break
                log(f'[{label}] snap failed for {len(bad)} decisions ({probs[bad[0]]["error"][:120]}); retrying in {wait}s')
                time.sleep(wait)
                for k, pr in zip(bad, decider.decide_many([items[k] for k in bad])): probs[k] = pr
            if any('error' in pr for pr in probs):
                raise RuntimeError(f'[{label}] Snap unavailable at tick {tick["tick"]}; run stopped rather than guessing')
            for (state, opts, kind, (p, offers)), pr in zip(items, probs):
                pr = {k: v for k, v in pr.items() if k in opts} or {k: 1 / len(opts) for k in opts}
                tot = sum(pr.values()); pr = {k: v / tot for k, v in pr.items()}
                choice = sample(pr, h01(p.v['id'], p.step, kind))
                ev = {'world': label, 'visit': p.v['id'], 'agent': p.a['id'], 'tick': tick['tick'], 'clock': round(p.clock, 1),
                      'step': p.step, 'kind': kind, 'zone': p.zone, 'choice': choice, 'label': opts[choice], 'p': round(pr[choice], 3),
                      'options': len(opts), 'probs': {k: round(v, 3) for k, v in pr.items()},
                      'noticed': [f"{a['business']}:{a['headline']}" for a in p.noticed.values()]}
                p.step += 1
                if kind == 'buy':
                    bid = p.at_shop; p.at_shop = None
                    if choice != 'none':
                        prod = world.biz[bid]['products'][int(choice[1:])]
                        pct = offers.get(prod['name'], 0)
                        key = (p.day, bid)
                        budget.setdefault(key, float(world.biz[bid]['discount']['daily_budget']))
                        cost = prod['price'] * pct / 100
                        if cost > budget[key] + 1e-9: pct, cost = 0, 0.0
                        budget[key] -= cost
                        paid = round(prod['price'] - cost, 2)
                        p.money -= paid
                        sales[bid]['sales'] += 1; sales[bid]['revenue'] += paid; sales[bid]['discount_spent'] += cost
                        ev.update(business=bid, product=prod['name'], paid=paid, discount_pct=pct)
                        p.log.append(f"bought {prod['name']} at {world.biz[bid]['name']}")
                        hh, mm = divmod(int(p.clock), 60)
                        memory[p.a['id']].append({'business': bid, 'text': f"{world.days[p.day - 1]['weekday']} {hh:02d}:{mm:02d}: bought {prod['name']} at {world.biz[bid]['name']}."})
                        p.clock += SERVICE_MIN[world.biz[bid]['category']]
                        if world.biz[bid]['location']['zone'] == 'nearby' or bid == 'loop': p.done = True
                    else:
                        p.log.append(f"looked at {world.biz[bid]['name']}, bought nothing"); p.clock += 1
                        if world.biz[bid]['location']['zone'] == 'nearby': p.done = True
                elif choice == 'train':
                    mins_walk, path = route(p.zone, 'platforms', p.a['stable']['mobility'])
                    p.notice(screens, path, waiting=False)
                    wait = tick['train_every_min'] * h01(p.v['id'], 'wait')
                    p.zone = 'platforms'; p.clock += mins_walk; p.notice(screens, ['platforms'], waiting=True)
                    p.clock += wait; p.done = True; p.log.append('took a train')
                elif choice == 'stop':
                    p.stage = 'where'
                elif kind == 'where' and choice == 'none':
                    p.stage = None; p.clock += 0.5; p.log.append('thought about stopping but kept going')
                elif choice == 'leave':
                    z = p.exit; mins_walk, path = route(p.zone, z, p.a['stable']['mobility'])
                    p.notice(screens, path); p.clock += mins_walk; p.zone = z; p.done = True; p.log.append('left')
                elif choice == 'linger':
                    p.clock += 4; p.notice(screens, [p.zone], waiting=True); p.log.append(f'lingered {ZONE_NAME[p.zone]}')
                elif choice.startswith('shop_'):
                    p.stage = None
                    bid = choice[5:]; z = world.biz[bid]['location']['zone']
                    if z == 'digital':
                        p.at_shop = bid
                    elif z == 'nearby':
                        mins_walk, path = route(p.zone, 'square', p.a['stable']['mobility'])
                        p.notice(screens, path); p.clock += mins_walk + world.biz[bid]['location']['walk_min']; p.at_shop = bid
                    else:
                        tz = world.zone(bid); mins_walk, path = route(p.zone, tz, p.a['stable']['mobility'])
                        p.notice(screens, path); p.clock += mins_walk + 0.6 * sales[bid]['sales']; p.zone = tz; p.at_shop = bid
                events.append(ev)
                if not p.done and not p.at_shop and p.stage is None and (p.left <= 0 or p.step >= 12):
                    p.done = True; p.log.append('ran out of time'); events.append(dict(ev, kind='timeout', choice='leave'))
        active = [p for p in active if not p.done]
        for (d, b), left in budget.items():
            if d == tick['day'] and b in sales: sales[b]['budget_left'] = round(left, 2)
        outcome = {'tick': tick['tick'], 'day': tick['day'], 'time': tick['time'],
                   'footfall': tick['arrivals']['by_train'] + tick['arrivals']['from_street'],
                   'sampled_people_by_zone': dict(zone_seen),
                   'sales': {b: {k: round(v, 2) for k, v in s.items()} for b, s in sales.items()},
                   'rejected': meta.get('rejected', []) if meta else []}
        if hasattr(policy, 'observe'): policy.observe(outcome)
        tick_rows.append({'tick': tick['tick'], 'time': tick['time'], 'day': tick['day'], 'arrivals': new_arrivals,
                          'screens': {s: {'business': a['business'], 'headline': a['headline'], 'line': a['line'], 'discount_pct': a.get('discount_pct', 0), 'source': a.get('source', 'pool')} for s, a in screens.items()},
                          'promos': [f'{b}:{p}:{v}' for (b, p), v in promos.items()], 'outcome': outcome, 'policy_meta': meta, 'calls': calls,
                          'seconds': round(time.time() - t0, 1)})
        log(f"[{label}] day {tick['day']} {tick['time']}  active {len(active):3d}  decisions {calls:4d}  sales {sum(s['sales'] for s in sales.values()):3d}  {time.time() - t0:5.1f}s")
        part_t.write(json.dumps(tick_rows[-1], ensure_ascii=False) + '\n'); part_t.flush()
        for e in events[n_e:]: part_e.write(json.dumps(e, ensure_ascii=False) + '\n')
        part_e.flush(); n_e = len(events)
    part_t.close(); part_e.close()
    with open(os.path.join(out_dir, 'events.jsonl'), 'w') as f:
        for e in events: f.write(json.dumps(e, ensure_ascii=False) + '\n')
    with open(os.path.join(out_dir, 'ticks.jsonl'), 'w') as f:
        for r in tick_rows: f.write(json.dumps(r, ensure_ascii=False) + '\n')
    return summarise(world, events, tick_rows)


def summarise(world, events, tick_rows):
    buys = [e for e in events if e['kind'] == 'buy' and e['choice'] != 'none']
    by = defaultdict(lambda: {'sales': 0, 'revenue': 0.0, 'discount': 0.0})
    for e in buys:
        b = by[e['business']]; b['sales'] += 1; b['revenue'] += e['paid']
        b['discount'] += world.biz[e['business']]['products'][[p['name'] for p in world.biz[e['business']]['products']].index(e['product'])]['price'] - e['paid']
    visits = {e['visit'] for e in events}
    buyers = {e['visit'] for e in buys}
    nexts = Counter(e['choice'] for e in events if e['kind'] == 'next')
    return {'visits': len(visits), 'visits_with_purchase': len(buyers), 'purchases': len(buys),
            'revenue': round(sum(e['paid'] for e in buys), 2), 'discount_spent': round(sum(v['discount'] for v in by.values()), 2),
            'by_business': {k: {kk: round(vv, 2) for kk, vv in v.items()} for k, v in sorted(by.items())},
            'next_choices': dict(nexts), 'decisions': len(events)}


def window(world, mode):
    if mode == 'pilot':
        return [t for t in world.ticks if t['day'] == 2 and '16:00' <= t['time'] < '19:00']
    return list(world.ticks)


if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else 'dry'
    world = World()
    ticks = window(world, mode)
    stamp = time.strftime('%Y%m%d-%H%M')
    out = os.path.join(ROOT, 'runs', f'{mode}-{stamp}')
    import shutil                                  # the run keeps its own copy of the world and the rules it ran under
    shutil.copytree(os.path.join(ROOT, 'world'), os.path.join(out, 'world'), ignore=shutil.ignore_patterns('archive', 'pool-*'))
    for f in ('screen_rules.py', 'savant_policy.py', 'engine.py'): shutil.copy(os.path.join(ROOT, 'sim', f), os.path.join(out, 'world', f))
    if mode == 'dry':
        decider, on_policy = RuleDecider(), RuleStandIn(world)
    else:
        from savant_policy import SavantPolicy
        decider, on_policy = SnapDecider(), SavantPolicy(world, os.path.join(out, 'on'))
    import threading
    res = {}
    def go(key, policy, dec):                      # the two worlds run side by side; they share nothing but the inputs
        res[key] = run_world(world, policy, dec, ticks, os.path.join(out, key), key)
    off_dec = RuleDecider() if mode == 'dry' else SnapDecider()
    th = [threading.Thread(target=go, args=('off', Rotation(world), off_dec)), threading.Thread(target=go, args=('on', on_policy, decider))]
    for x in th: x.start()
    for x in th: x.join()
    json.dump(res, open(os.path.join(out, 'summary.json'), 'w'), indent=1)
    print(json.dumps(res, indent=1))
    print('run folder:', out)
