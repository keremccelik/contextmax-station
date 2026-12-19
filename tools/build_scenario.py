"""Write world/scenario.json: three days of the outside world at Halden Cross, one entry per 10 minutes.

These are the signals we give the simulation: weather, temperature, daylight, line status, train
frequency, events, grid carbon and how many people arrive. Both worlds read the same file. The
script is seeded, so the file can be rebuilt exactly. The day plans are written by hand; the
seeded noise only adds small variation.

  python3 tools/build_scenario.py
"""
import json, math, os, random

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SEED, START, END, STEP = 20261210, 6 * 60, 24 * 60, 10          # 06:00 to midnight
SUNRISE, SUNSET, TWILIGHT = 8 * 60 + 2, 15 * 60 + 52, 40          # London, mid December

# Hand-written plan per day: weather segments (from, to, kind, mm/h), temperature curve, line events, events.
DAYS = [
    {'date': '2026-12-10', 'weekday': 'Thursday', 'type': 'weekday',
     'story': 'A calm, bright winter weekday that clouds over in the afternoon.',
     'weather': [('06:00', '11:00', 'clear', 0), ('11:00', '15:30', 'sunny', 0), ('15:30', '24:00', 'overcast', 0)],
     'temp': (3, 9, 6), 'line': [], 'events': []},
    {'date': '2026-12-11', 'weekday': 'Friday', 'type': 'weekday',
     'story': 'A grey Friday: a signal failure in the morning rush, then rain from late afternoon into the evening.',
     'weather': [('06:00', '16:40', 'overcast', 0), ('16:40', '17:10', 'drizzle', 0.4), ('17:10', '21:00', 'rain', 3.2),
                 ('21:00', '22:30', 'drizzle', 0.6), ('22:30', '24:00', 'overcast', 0)],
     'temp': (6, 10, 7), 'line': [('07:50', '08:50', 'severe delays'), ('08:50', '09:30', 'minor delays'),
                                  ('17:30', '18:10', 'minor delays')], 'events': []},
    {'date': '2026-12-12', 'weekday': 'Saturday', 'type': 'weekend',
     'story': 'A cold, clear Saturday: shoppers through the day and a crowd leaving a match nearby at night.',
     'weather': [('06:00', '24:00', 'clear', 0)],
     'temp': (1, 7, 3), 'line': [], 'events': [('22:00', '22:40', 'match exit', 3200)]},
]


def mins(t):
    h, m = map(int, t.split(':')); return h * 60 + m


def daylight(t):
    if t <= SUNRISE - TWILIGHT or t >= SUNSET + TWILIGHT: return 0.0
    if t < SUNRISE + TWILIGHT: return round((t - SUNRISE + TWILIGHT) / (2 * TWILIGHT), 2)
    if t > SUNSET - TWILIGHT: return round((SUNSET + TWILIGHT - t) / (2 * TWILIGHT), 2)
    return 1.0


def bump(t, centre, width):
    return math.exp(-((t - centre) / width) ** 2)


def arrivals(t, kind):
    """People arriving in 10 minutes, before weather and noise: by train, and from the street."""
    if kind == 'weekday':
        train = 30 + 260 * bump(t, 8 * 60 + 30, 45) + 70 * bump(t, 13 * 60, 60) + 230 * bump(t, 18 * 60, 60) + 60 * bump(t, 20 * 60 + 30, 70)
        street = 20 + 150 * bump(t, 17 * 60 + 45, 60) + 110 * bump(t, 8 * 60 + 15, 45) + 40 * bump(t, 12 * 60 + 45, 50)
    else:
        train = 25 + 140 * bump(t, 13 * 60 + 30, 150) + 80 * bump(t, 19 * 60, 90)
        street = 20 + 120 * bump(t, 14 * 60, 160) + 50 * bump(t, 19 * 60 + 30, 90)
    if t >= 23 * 60: train, street = train * 0.6, street * 0.5
    return train, street


def at(segments, t):
    for seg in segments:
        if mins(seg[0]) <= t < mins(seg[1]): return seg
    return None


def main():
    rnd = random.Random(SEED)
    ticks = []
    for d, day in enumerate(DAYS):
        lo, hi, night = day['temp']
        for t in range(START, END, STEP):
            w = at(day['weather'], t)
            kind, mm = w[2], w[3]
            if kind == 'sunny' and daylight(t) < 0.5: kind = 'clear'
            mm = round(max(0.0, mm * (0.8 + 0.4 * rnd.random())), 1) if mm else 0.0
            peak = bump(t, 14 * 60, 180)
            temp = night + (hi - night) * peak if t >= 14 * 60 else lo + (hi - lo) * peak
            temp = round(temp - (1.5 if kind in ('rain', 'drizzle') else 0) + rnd.uniform(-0.3, 0.3), 1)
            line = at(day['line'], t)
            status = line[2] if line else 'good service'
            rush = bump(t, 8 * 60 + 30, 70) + bump(t, 18 * 60, 80)
            wait = (2.5 if day['type'] == 'weekday' and rush > 0.5 else 4 if t < 21 * 60 else 6)
            wait = {'good service': wait, 'minor delays': wait + 4, 'severe delays': wait + 11}[status]
            train, street = arrivals(t, day['type'])
            if kind == 'rain': street *= 0.8
            if status == 'severe delays': train *= 0.55
            ev = at(day['events'], t)
            event = None
            if ev:
                share = 1 / ((mins(ev[1]) - mins(ev[0])) / STEP)
                street += ev[3] * share; event = ev[2]
            carbon = round(150 + 90 * bump(t, 17 * 60 + 30, 120) - 40 * bump(t, 13 * 60, 90) * (1 if d != 1 else 0.3) + rnd.uniform(-8, 8))
            ticks.append({
                'tick': len(ticks), 'day': d + 1, 'date': day['date'], 'weekday': day['weekday'], 'time': f'{t // 60:02d}:{t % 60:02d}',
                'weather': kind, 'rain_mm_h': mm, 'temp_c': temp, 'daylight': daylight(t),
                'line_status': status, 'train_every_min': wait, 'event': event,
                'grid_carbon_g_kwh': carbon,
                'arrivals': {'by_train': round(train * (0.9 + 0.2 * rnd.random())), 'from_street': round(street * (0.9 + 0.2 * rnd.random()))},
            })
    doc = {'about': 'Three days of signals for Halden Cross, 06:00 to midnight, every 10 minutes. Built by tools/build_scenario.py. '
                    'arrivals is the total footfall; the agent simulation samples its visitors from it.',
           'seed': SEED, 'step_min': STEP, 'sunrise': '08:02', 'sunset': '15:52',
           'days': [{k: day[k] for k in ('date', 'weekday', 'type', 'story')} for day in DAYS], 'ticks': ticks}
    json.dump(doc, open(os.path.join(ROOT, 'world', 'scenario.json'), 'w'), indent=1, ensure_ascii=False)
    for d in range(3):
        ts = [x for x in ticks if x['day'] == d + 1]
        ppl = sum(x['arrivals']['by_train'] + x['arrivals']['from_street'] for x in ts)
        kinds = {}
        for x in ts: kinds[x['weather']] = kinds.get(x['weather'], 0) + 1
        print(f"day {d + 1}: {len(ts)} ticks, {ppl} arrivals, temp {min(x['temp_c'] for x in ts)}..{max(x['temp_c'] for x in ts)}, "
              f"weather {kinds}, disrupted ticks {sum(x['line_status'] != 'good service' for x in ts)}, event ticks {sum(bool(x['event']) for x in ts)}")


main()
