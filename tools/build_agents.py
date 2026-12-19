"""Write world/agents.json (2,700 people) and world/visits.json (their visits over the three days).

An agent carries only neutral, situational facts: what is in their hands, on their feet, in their
pocket and on their phone, how they move, and who is with them. There is no age, job, home,
taste or reason for coming. Nothing refers to a business. Five facts belong to the person and
never change: bike, far sight, mobility, phone type, payment. Everything else is drawn again for
each visit, partly from that moment's weather and time. Familiarity with the station starts from
the person's type and grows during the simulation.

A visit says where the person enters (off a train or from the street), when, and the most minutes
they can spend in this world. What they do with that time is theirs to decide.

  python3 tools/build_agents.py
"""
import json, os, random
from collections import Counter

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
W = os.path.join(ROOT, 'world')
SEED = 20261218
COUNTS = {'regular': 1000, 'occasional': 800, 'one-off': 900}


def pick(rnd, table):
    """table: {value: weight}"""
    r, acc = rnd.random() * sum(table.values()), 0
    for v, w in table.items():
        acc += w
        if r < acc: return v
    return v


def mins(t):
    h, m = map(int, t.split(':')); return h * 60 + m


def person(rnd, i, kind):
    phone = pick(rnd, {'smartphone': 93, 'basic phone': 4, 'no phone': 3})
    pay = {'phone': 45, 'card': 45, 'cash only': 10}
    if phone != 'smartphone': pay.pop('phone')
    return {'id': f'a{i:03d}', 'kind': kind, 'stable': {
        'bike': pick(rnd, {'can ride a bike': 72, 'does not ride a bike': 28}),
        'far_sight': pick(rnd, {'reads distant signs easily': 84, 'struggles to read distant signs': 16}),
        'mobility': pick(rnd, {'walks fast': 24, 'walks at a normal pace': 54, 'walks slowly': 14, 'avoids stairs, takes the lift': 8}),
        'phone': phone,
        'payment': pick(rnd, pay),
    }, 'familiarity': {'regular': 'passes through every day', 'occasional': 'has been here a few times',
                       'one-off': pick(rnd, {'first time here': 70, 'has been here a few times': 30})}[kind]}


def budget(rnd, rush):
    lo, hi = pick(rnd, {(5, 10): 35, (10, 20): 35, (20, 40): 20, (40, 60): 10} if rush else
                  {(5, 10): 20, (10, 20): 35, (20, 40): 28, (40, 60): 17})
    return rnd.randint(lo, hi)


def moment(rnd, p, tick, day_weather, earlier_today):
    """Facts drawn for one visit, from the person and that moment."""
    hour = mins(tick['time']) / 60
    cold = tick['temp_c'] < 6
    smart = p['stable']['phone'] == 'smartphone'
    companions = pick(rnd, {'alone': 70, 'with a friend': 15, 'with a few people': 6, 'with a child': 6, 'with a dog': 3})
    carry = {'nothing in hand': 22, 'a backpack': 30, 'a shoulder bag': 24, 'shopping bags': 12, 'a suitcase': 5, 'something large': 3}
    if companions == 'with a child': carry['a pushchair'] = 40
    if p['stable']['mobility'] == 'walks fast': carry.pop('a suitcase')
    m = {
        'spendable_gbp': pick(rnd, {5: 10, 10: 18, 15: 17, 20: 18, 30: 15, 40: 12, 60: 10}),
        'transit_card': pick(rnd, {'enough balance': 88, 'low balance, needs a top-up': 12}),
        'phone_battery': None, 'power_bank': None, 'mobile_data': None,
        'headphones': pick(rnd, {'wearing headphones': 40, 'no headphones': 60}),
        'attention': None,
        'carrying': pick(rnd, carry),
        'drink_in_hand': pick(rnd, {'holding a drink': 16, 'no drink in hand': 84}),
        'snack_in_bag': pick(rnd, {'has a snack in the bag': 24, 'no snack': 76}),
        'umbrella': pick(rnd, {'has an umbrella': 60 if 'rain' in day_weather else 18, 'no umbrella': 40 if 'rain' in day_weather else 82}),
        'coat': pick(rnd, {'thick coat': 70, 'thin coat': 25, 'no coat': 5} if cold else {'thick coat': 45, 'thin coat': 45, 'no coat': 10}),
        'shoes': pick(rnd, {'waterproof shoes': 40, 'shoes that let water in': 60}),
        'hat_or_gloves': pick(rnd, {'wearing a hat or gloves': 50 if tick['temp_c'] < 5 else 20, 'no hat or gloves': 50 if tick['temp_c'] < 5 else 80}),
        'companions': companions,
        'earlier_today': earlier_today,
    }
    if smart:
        late = hour >= 16
        m['phone_battery'] = pick(rnd, {'full': 20, 'half': 40, 'low': 28, 'about to die': 12} if late else {'full': 60, 'half': 30, 'low': 8, 'about to die': 2})
        m['power_bank'] = pick(rnd, {'has a power bank': 20, 'no power bank': 80})
        m['mobile_data'] = pick(rnd, {'mobile data works': 92, 'no mobile data': 8})
        first = p['familiarity'] == 'first time here'
        m['attention'] = pick(rnd, {'looking around': 45, 'scrolling on the phone': 30, 'on a phone call': 10,
                                    'following a map on the phone': 45 if first else 15})
    else:
        for k in ('phone_battery', 'power_bank', 'mobile_data'): m.pop(k)
        m['attention'] = 'looking around'
    return m


def main():
    rnd = random.Random(SEED)
    sc = json.load(open(os.path.join(W, 'scenario.json')))
    ticks = sc['ticks']
    by_day = {d: [t for t in ticks if t['day'] == d] for d in (1, 2, 3)}
    day_weather = {d: {t['weather'] for t in by_day[d]} for d in by_day}
    foot = lambda t: t['arrivals']['by_train'] + t['arrivals']['from_street']

    def draw_tick(day, lo='06:00', hi='24:00'):
        pool = [t for t in by_day[day] if mins(lo) <= mins(t['time']) < mins(hi)]
        return rnd.choices(pool, weights=[foot(t) for t in pool])[0]

    def origin(t):
        a = t['arrivals']; return 'off a train' if rnd.random() < a['by_train'] / max(1, foot(t)) else 'from the street'

    people, plan = [], []
    i = 0
    for kind, n in COUNTS.items():
        for _ in range(n):
            p = person(rnd, i, kind); people.append(p); i += 1
            if kind == 'regular':
                commuter = rnd.random() < 0.6
                p_lives_near = rnd.random() < 0.5
                for day in (1, 2, 3):
                    weekend = sc['days'][day - 1]['type'] == 'weekend'
                    if rnd.random() > (0.35 if weekend else 0.9): continue
                    if commuter and not weekend:
                        am, pm = draw_tick(day, '07:00', '10:00'), draw_tick(day, '16:30', '20:00')
                        plan.append((p, am, 'from the street' if p_lives_near else 'off a train', 'first time through today', True))
                        plan.append((p, pm, 'off a train' if p_lives_near else 'from the street', 'passed through earlier today', True))
                    else:
                        t = draw_tick(day); plan.append((p, t, origin(t), 'first time through today', False))
            else:
                k = rnd.randint(3, 5) if kind == 'occasional' else 1
                for _ in range(k):
                    day = rnd.choices((1, 2, 3), weights=[sum(foot(t) for t in by_day[d]) for d in (1, 2, 3)])[0]
                    t = draw_tick(day); plan.append((p, t, origin(t), 'first time through today', False))

    plan.sort(key=lambda v: (v[1]['tick'], v[0]['id']))
    visits, seen = [], Counter()
    for p, t, org, earlier, rush in plan:
        key = (p['id'], t['day']); seen[key] += 1
        if seen[key] > 1 and earlier == 'first time through today': earlier = 'passed through earlier today'
        minute = mins(t['time']) + rnd.randint(0, 9)
        visits.append({'id': f'v{len(visits):04d}', 'agent': p['id'], 'day': t['day'], 'tick': t['tick'],
                       'time': f'{minute // 60:02d}:{minute % 60:02d}', 'enters': org,
                       'max_minutes': budget(rnd, rush), 'moment': moment(rnd, p, t, day_weather[t['day']], earlier)})

    json.dump({'about': 'Agents of Halden Cross. Neutral, situational facts only: no age, job, home, taste or reason for '
                        'coming, and nothing about any business. Built by tools/build_agents.py.', 'seed': SEED, 'agents': people},
              open(os.path.join(W, 'agents.json'), 'w'), indent=1, ensure_ascii=False)
    json.dump({'about': 'Every visit over the three days. Both worlds replay exactly these visits. max_minutes is the most '
                        'time the person can spend in this world; what they do with it is their own choice.', 'seed': SEED, 'visits': visits},
              open(os.path.join(W, 'visits.json'), 'w'), indent=1, ensure_ascii=False)

    print(len(people), 'agents,', len(visits), 'visits')
    print('by kind:', dict(Counter(next(p['kind'] for p in people if p['id'] == v['agent']) for v in visits)))
    print('by day:', dict(Counter(v['day'] for v in visits)), ' enters:', dict(Counter(v['enters'] for v in visits)))


main()
