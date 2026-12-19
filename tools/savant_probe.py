"""Measure SubQ Savant on a growing decision diary: latency, JSON shape and recall at a given context size.

The diary is synthetic but shaped like the real one: one entry per 10-minute tick with signals, crowd,
per-business sales, the screen decisions, their outcome and Savant's own note. Three "needles" (unique
facts) sit near the start, the middle and the end; the request asks for the next decision and for the
needles back, so one call measures speed, format and recall together.

  python3 tools/savant_probe.py calibrate            # 12 ticks, prints tokens per tick
  python3 tools/savant_probe.py run 1000000 [low|high] # about that many prompt tokens

The API key is looked up as in sim/subq.py (SUBQ_API_KEY, SUBQ_API_KEY_FILE or ~/.config/subq/api-key) and is never printed.
"""
import http.client, json, os, random, sys, time

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'sim'))
from subq import _key
KEY = _key()
HOST, MODEL = 'api.subq.ai', 'subq-savant-1.4'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'experiments', 'savant-probe')
os.makedirs(OUT, exist_ok=True)

BUSINESSES = ['Halden Roast', 'Lido Fields', 'Halden Market', 'Loop', 'Brolly', 'Pantry', 'Halden Kino', 'Halden Line',
              'Stride Sneakers', 'Cobble & Last', 'Noodle Yard', 'Crumb Bakery', 'Tunewell', 'Lingo Daily', 'Reel Box', 'Juniper Bar']
SCREENS = ['roof-b1', 'roof-l2', 'facade', 'island-1', 'island-2', 'col-1', 'col-2', 'col-3', 'col-4', 'shelter', 'ribbon', 'dep-1', 'dep-2']
PLAYBOOK = ['§2 morning commute', '§4 sunny lunch', '§5 quiet afternoon', '§7 wet commute', '§8 line disruption', '§9 late evening', '§11 event exit']
NEEDLES = [
    'NOTE-A: switched Loop off on roof-l2 because bike dock 7 at Exit A was jammed (maintenance ticket LP-4471).',
    'NOTE-B: Crumb Bakery asked to never discount the rye loaf; only the croissants may go to 20% off (call with owner Ines).',
    'NOTE-C: Juniper Bar contract share is paused until Friday after a licensing review (case JB-0309).',
]


def tick(i, rnd):
    day, minute = divmod(i * 10, 24 * 60)
    hh, mm = divmod(minute, 60)
    rain = rnd.random() < 0.3
    line = rnd.choice(['good'] * 6 + ['minor delays', 'severe delays'])
    crowd = {z: round(rnd.random(), 2) for z in ('square', 'hall', 'platforms')}
    sales = {b: rnd.randint(0, 24) for b in rnd.sample(BUSINESSES, 9)}
    decisions = [{'screen': s, 'business': rnd.choice(BUSINESSES),
                  'headline': rnd.choice(['Warm up.', 'Ride home.', 'Stay dry.', 'Last cup.', 'Open late.', 'Fresh out of the oven.',
                                          'New drop, size 42 left.', 'Three months free.', 'Late show, 22:40.', 'Dry socks, Exit B.']),
                  'discount_pct': rnd.choice([0, 0, 0, 10, 15, 20])} for s in rnd.sample(SCREENS, 5)]
    outcome = {b: {'sales_after_20min': rnd.randint(0, 30), 'redemptions': rnd.randint(0, 6)} for b in rnd.sample(BUSINESSES, 5)}
    note = (f"{rnd.choice(PLAYBOOK)} applied. "
            f"{rnd.choice(['Rain pulled hall density up', 'Queue at Halden Roast passed 9', 'Platform 2 crowded after delay', 'Square emptied after 19:00', 'Lunch crowd lingered by the fountain'])}; "
            f"{rnd.choice(['keep', 'drop', 'test again', 'shift to earlier'])} {rnd.choice(BUSINESSES)} on {rnd.choice(SCREENS)}. "
            f"Estimated lift {rnd.randint(-5, 40)}%, discount spent £{rnd.randint(0, 18)}.")
    return {'tick': i, 'day': day + 1, 'time': f'{hh:02d}:{mm:02d}',
            'signals': {'weather': 'rain' if rain else rnd.choice(['sunny', 'overcast', 'clear']), 'temp_c': rnd.randint(4, 19),
                        'line_status': line, 'event_exit': rnd.random() < 0.05, 'grid_carbon': round(rnd.random(), 2)},
            'crowd': crowd, 'sales_last_10min': sales, 'decisions': decisions, 'outcome': outcome, 'note': note}


def diary(n, seed=7):
    rnd = random.Random(seed)
    entries = [tick(i, rnd) for i in range(n)]
    for k, frac in enumerate((0.04, 0.5, 0.96)):        # needles near the start, middle and end
        j = min(n - 1, int(n * frac))
        entries[j]['note'] = NEEDLES[k] + ' ' + entries[j]['note']
    return '\n'.join(json.dumps(e, separators=(',', ':')) for e in entries)


SCHEMA = {'type': 'object', 'additionalProperties': False, 'required': ['decisions', 'note', 'recall'], 'properties': {
    'decisions': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': False,
                                             'required': ['screen', 'business', 'headline', 'discount_pct', 'reason'],
                                             'properties': {'screen': {'type': 'string'}, 'business': {'type': 'string'},
                                                            'headline': {'type': 'string'}, 'discount_pct': {'type': 'integer'},
                                                            'reason': {'type': 'string'}}}},
    'note': {'type': 'string'},
    'recall': {'type': 'object', 'additionalProperties': False, 'required': ['loop_ticket', 'crumb_rule', 'juniper_case'],
               'properties': {'loop_ticket': {'type': 'string'}, 'crumb_rule': {'type': 'string'}, 'juniper_case': {'type': 'string'}}}}}


def ask(n, effort):
    text = diary(n)
    system = ('You run the screens of Halden Cross station. Below is your full decision diary, one JSON line per 10-minute tick: '
              'signals, crowd, sales, the decisions you made, their outcome and your own note. Decide the next tick for screens '
              'roof-b1, facade, col-2 and island-1, citing the playbook section and what the diary taught you. Then answer from the '
              'diary: the maintenance ticket behind switching Loop off, the rule Crumb Bakery gave about discounts, and the case '
              'number that paused Juniper Bar. Answer "not found" if the diary does not say.')
    body = {'model': MODEL, 'reasoning_effort': effort, 'messages': [
        {'role': 'system', 'content': system},
        {'role': 'user', 'content': 'DIARY\n' + text + '\n\nNow: next tick, rain starting, line status minor delays, hall density 0.81.'}],
        'response_format': {'type': 'json_schema', 'json_schema': {'name': 'tick_decision', 'strict': True, 'schema': SCHEMA}}}
    data = json.dumps(body).encode()
    waited = 0
    for attempt in range(40):                      # a 429 (too many concurrent requests) is retried after 15 s
        t0 = time.time()
        conn = http.client.HTTPSConnection(HOST, timeout=1800)
        conn.request('POST', '/v1/chat/completions', data, {'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'})
        r = conn.getresponse(); raw = r.read(); dt = time.time() - t0
        if r.status != 429: break
        time.sleep(15); waited += 15
    rec = {'ticks': n, 'effort': effort, 'chars': len(text), 'request_mb': round(len(data) / 1e6, 2), 'status': r.status,
           'seconds': round(dt, 1), 'waited_429_s': waited}
    if r.status != 200:
        rec['error'] = raw[:500].decode(errors='replace'); return rec
    res = json.loads(raw); rec['usage'] = res.get('usage')
    content = res['choices'][0]['message'].get('content') or ''
    try:
        out = json.loads(content); rec['json_ok'] = True
        rec['recall'] = out.get('recall')
        rec['recall_hits'] = {'start': 'LP-4471' in json.dumps(out['recall']),
                              'middle': 'rye' in out['recall'].get('crumb_rule', '').lower(),
                              'end': 'JB-0309' in json.dumps(out['recall'])}
        rec['decisions'] = out.get('decisions'); rec['note'] = out.get('note')
    except Exception as e:
        rec['json_ok'] = False; rec['content_head'] = content[:400]
    return rec


if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'calibrate':
        rec = ask(12, 'low'); pt = (rec.get('usage') or {}).get('prompt_tokens')
        rec['tokens_per_tick'] = round(pt / 12) if pt else None
    else:
        target, effort = int(sys.argv[2]), (sys.argv[3] if len(sys.argv) > 3 else 'low')
        per = json.load(open(os.path.join(OUT, 'calibrate.json')))['tokens_per_tick']
        rec = ask(max(12, round(target / per)), effort); mode = f'run-{target}-{effort}'
    json.dump(rec, open(os.path.join(OUT, mode + '.json'), 'w'), indent=1, ensure_ascii=False)
    short = {k: rec.get(k) for k in ('ticks', 'effort', 'request_mb', 'status', 'seconds', 'json_ok', 'recall_hits', 'tokens_per_tick', 'error')}
    short['prompt_tokens'] = (rec.get('usage') or {}).get('prompt_tokens'); short['completion_tokens'] = (rec.get('usage') or {}).get('completion_tokens')
    print(json.dumps(short))
