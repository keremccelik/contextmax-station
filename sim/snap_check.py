"""Does Snap's choice depend on the situation, or is it close to uniform? And do screens move it?

Takes 40 real visits from Friday 17:00-18:30 at their first decision. For each it asks Snap three
times: as is; with the umbrella flipped; and with one extra noticed ad (Halden Roast, "Warm up.").
Reports how peaked the answers are and how much the flips move the probability of each option.

  python3 sim/snap_check.py
"""
import json, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import engine
from engine import Person, Rotation, World, SnapDecider

w = World(); dec = SnapDecider()
vs = [v for v in w.visits if v['day'] == 2 and '17:00' <= v['time'] < '18:30'][::3][:40]
items, meta = [], []
for v in vs:
    t = w.tick_of[(2, v['time'][:4] + '0')]
    for variant in ('base', 'umbrella', 'ad'):
        vv = json.loads(json.dumps(v))
        if variant == 'umbrella':
            vv['moment']['umbrella'] = 'no umbrella' if v['moment']['umbrella'] == 'has an umbrella' else 'has an umbrella'
        p = Person(w, vv, [])
        if variant == 'ad': p.noticed[('halden-roast', 'Warm up.')] = dict(w.ads['halden-roast-02'], discount_pct=0); p.knows.add('halden-roast')
        opts = p.options(t, {})
        items.append((p.describe(t, ''), opts, 'next', None)); meta.append((v['id'], variant, v['moment']['umbrella']))
res = dec.decide_many(items)
rows = {}
for (vid, var, umb), r in zip(meta, res): rows.setdefault(vid, {})[var] = (r, umb)
H, M, du, da = [], [], [], []
for vid, x in rows.items():
    b = x['base'][0]
    if 'error' in b: continue
    H.append(-sum(p * math.log(p) for p in b.values() if p > 0) / math.log(len(b))); M.append(max(b.values()))
    u = x['umbrella'][0]; a = x['ad'][0]
    du.append(sum(abs(b.get(k, 0) - u.get(k, 0)) for k in set(b) | set(u)) / 2)
    da.append((a.get('stop', 0) - b.get('stop', 0)))
out = {'n': len(H), 'mean_max_p': round(sum(M) / len(M), 3), 'mean_norm_entropy': round(sum(H) / len(H), 3),
       'umbrella_flip_mean_shift': round(sum(du) / len(du), 3), 'ad_effect_on_stop_mean': round(sum(da) / len(da), 3),
       'ad_effect_on_stop_min_max': [round(min(da), 3), round(max(da), 3)],
       'examples': [{k: {kk: round(vv, 2) for kk, vv in v[0].items()} for k, v in list(rows.values())[i].items()} for i in range(3)]}
json.dump(out, open(os.path.join(engine.ROOT, 'experiments', 'snap-check', 'result.json'), 'w'), indent=1)
print(json.dumps(out, indent=1))
