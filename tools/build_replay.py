"""Build the replay data of one run for the live page: web/live/replay.json.

  python3 tools/build_replay.py runs/<run>

The file holds, for both worlds, what every screen showed and what every business sold at each tick, Savant's notes
(on/savant.jsonl) and Snap's gate scores, plus excluded.json, analysis.json and partial.json when the run has them.
The run's own copy of the world files is read first. LIVE_OUT=<folder> writes there instead of web/live; the
refresh script builds into a staging folder first.
"""
import json, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.environ.get('LIVE_OUT') or os.path.join(ROOT, 'web', 'live')


def data(run):
    def j(f):                                                   # the run's own copy of the world first, if it kept one
        own = os.path.join(run, 'world', f)
        return json.load(open(own if os.path.exists(own) else os.path.join(ROOT, 'world', f)))
    biz = {b['id']: b for b in j('businesses.json')['businesses']}
    sc = j('scenario.json')
    ad_of = {(a['business'], a['headline']): [a['id'], a['product']] for a in j('ads.json')['ads']}
    sv = os.path.join(run, 'on', 'savant.jsonl')
    own = {}                                                    # Savant's own copy has no pool ad, but it names its product
    if os.path.exists(sv):
        for l in open(sv):
            for d in json.loads(l)['raw'].get('screens', []):
                if d.get('product'): own.setdefault((d['business'], d['headline']), d['product'])
    ad = lambda v: ad_of.get((v['business'], v['headline'])) or [None, own.get((v['business'], v['headline']))]
    worlds = {}
    for w in ('off', 'on'):
        rows = [json.loads(l) for l in open(os.path.join(run, w, 'ticks.jsonl'))]
        worlds[w] = [{'t': r['tick'], 'arr': r['arrivals'], 's': {k: [v['business'], v['headline'], v['line'], v['discount_pct'], v['source'], *ad(v)] for k, v in r['screens'].items()},
                      'sales': {b: [x['sales'], round(x['revenue'], 2), round(x['discount_spent'], 2)] for b, x in r['outcome']['sales'].items()}} for r in rows]
    notes = {}
    if os.path.exists(sv):
        for l in open(sv):
            r = json.loads(l)
            notes[r['tick']] = {'note': r['raw'].get('note', ''), 'changed': [[d['screen'], d['business'], d['headline'], d['reason']] for d in r['raw'].get('screens', [])],
                                'sec': r['meta'].get('seconds'), 'tok': r['meta'].get('prompt_tokens'), 'rej': r['meta'].get('rejected', []),
                                # Snap's safety gate on Savant's own copy: names_product, clean, honest, each 0..1
                                'gate': [[g['screen'], g['business'], g['headline'], g['scores'], g['passed']] for g in r['meta'].get('gate', [])]}
    ticks = [{k: t[k] for k in ('tick', 'day', 'weekday', 'time', 'weather', 'rain_mm_h', 'temp_c', 'daylight', 'line_status', 'train_every_min', 'event')} for t in sc['ticks']]
    prices = {b: {p['name']: p['price'] for p in v['products']} for b, v in biz.items()}
    doc = {'run': os.path.basename(run.rstrip('/')), 'ticks': ticks, 'worlds': worlds, 'notes': notes,
           'biz': {b: {'name': v['name'], 'category': v['category']} for b, v in biz.items()}, 'prices': prices}
    for f in ('excluded.json', 'analysis.json', 'partial.json'):  # what the page must leave out, the paired results it shows,
        if os.path.exists(os.path.join(run, f)): doc[f[:-5]] = json.load(open(os.path.join(run, f)))   # and how far a running run is
    if 'partial' in doc: doc['run'] = doc['partial']['run']
    os.makedirs(OUT, exist_ok=True)
    json.dump(doc, open(os.path.join(OUT, 'replay.json'), 'w'), separators=(',', ':'))
    print('replay.json:', len(ticks), 'ticks,', {w: len(v) for w, v in worlds.items()}, 'notes', len(notes))


if __name__ == '__main__':
    data(sys.argv[1])
