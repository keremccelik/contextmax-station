"""Compare the two worlds of one run: paired per visit, by day, by business, and Savant's own numbers.

Each visit happens in both worlds with the same person and the same random numbers, so the
comparison is paired. A visit is "discordant" when it bought in one world and not in the other;
McNemar's test uses only those. Revenue differences get a bootstrap interval over visits.

  python3 tools/analyse.py runs/full-YYYYMMDD-HHMM
"""
import json, math, os, random, sys
from collections import defaultdict


def load(path):
    return [json.loads(l) for l in open(path)]


def per_visit(events):
    out = defaultdict(lambda: {'bought': 0, 'paid': 0.0, 'discount': 0.0, 'day': None})
    for e in events:
        v = out[e['visit']]; v['day'] = v['day'] or e['tick'] // 108 + 1
        if e['kind'] == 'buy' and e['choice'] != 'none':
            v['bought'] += 1; v['paid'] += e['paid']
    return out


def mcnemar(b, c):
    """Exact two-sided binomial test on discordant pairs."""
    n, k = b + c, min(b, c)
    if n == 0: return 1.0
    p = sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n
    return min(1.0, 2 * p)


def boot(diffs, n=4000, seed=1):
    r = random.Random(seed); m = len(diffs)
    means = sorted(sum(diffs[r.randrange(m)] for _ in range(m)) / m for _ in range(n))
    return means[int(0.025 * n)], means[int(0.975 * n)]


def main(run):
    ev = {w: load(f'{run}/{w}/events.jsonl') for w in ('off', 'on')}
    off, on = per_visit(ev['off']), per_visit(ev['on'])
    ids = sorted(set(off) | set(on))
    res = {'run': os.path.basename(run.rstrip('/')), 'visits_run': len(ids)}
    # excluded.json lists ticks whose decisions are not trustworthy (see docs/paper-notes.md); a visit with any event
    # in them is dropped from both worlds, so the comparison stays paired
    ex = json.load(open(f'{run}/excluded.json')) if os.path.exists(f'{run}/excluded.json') else None
    if ex:
        bad_ticks = set(ex['ticks']); bad = {e['visit'] for w in ev for e in ev[w] if e['tick'] in bad_ticks}
        ids = [i for i in ids if i not in bad]
        res['excluded'] = {'ticks': [min(bad_ticks), max(bad_ticks)], 'visits': len(bad), 'reason': ex['reason']}
    keep = set(ids); res['visits'] = len(ids)
    for scope, sel in [('all', ids)] + [(f'day {d}', [i for i in ids if (on[i]['day'] or off[i]['day']) == d]) for d in (1, 2, 3)]:
        b = sum(1 for i in sel if on[i]['bought'] and not off[i]['bought'])
        c = sum(1 for i in sel if off[i]['bought'] and not on[i]['bought'])
        d = [on[i]['paid'] - off[i]['paid'] for i in sel]
        lo, hi = boot(d) if d else (0, 0)
        ro, rf = sum(on[i]['paid'] for i in sel), sum(off[i]['paid'] for i in sel)
        res[scope] = {'visits': len(sel), 'buyers_off': sum(1 for i in sel if off[i]['bought']), 'buyers_on': sum(1 for i in sel if on[i]['bought']),
                      'only_on': b, 'only_off': c, 'mcnemar_p': round(mcnemar(b, c), 4),
                      'revenue_off': round(rf, 2), 'revenue_on': round(ro, 2), 'revenue_lift_pct': round(100 * (ro - rf) / rf, 1) if rf else None,
                      'revenue_diff_per_visit': round(sum(d) / len(d), 3) if d else 0, 'ci95_per_visit': [round(lo, 3), round(hi, 3)]}
    byb = defaultdict(lambda: {w: {'sales': 0, 'revenue': 0.0} for w in ('off', 'on')})
    for w in ev:
        for e in ev[w]:
            if e['kind'] == 'buy' and e['choice'] != 'none' and e['visit'] in keep:
                byb[e['business']][w]['sales'] += 1; byb[e['business']][w]['revenue'] = round(byb[e['business']][w]['revenue'] + e['paid'], 2)
    res['by_business'] = {b: byb[b] for b in sorted(byb)}
    s = json.load(open(f'{run}/summary.json'))
    res['discount_spent'] = {'off': s['off']['discount_spent'], 'on': s['on']['discount_spent']}
    sv = load(f'{run}/on/savant.jsonl') if os.path.exists(f'{run}/on/savant.jsonl') else []
    if sv:
        secs = sorted(x['meta']['seconds'] for x in sv if x['meta'].get('seconds'))
        res['savant'] = {'calls': len(sv), 'errors': sum(1 for x in sv if x['meta'].get('error')),
                         'seconds_p50': secs[len(secs) // 2], 'seconds_p90': secs[int(len(secs) * 0.9)],
                         'last_prompt_tokens': sv[-1]['meta'].get('prompt_tokens'),
                         'cached_share': round(sum(x['meta'].get('cached') or 0 for x in sv) / max(1, sum(x['meta'].get('prompt_tokens') or 0 for x in sv)), 2),
                         'rejected': sum(len(x['meta']['rejected']) for x in sv),
                         'new_copy': sum(1 for x in sv for d in x['raw'].get('screens', []) if d.get('source') == 'new')}
    json.dump(res, open(f'{run}/analysis.json', 'w'), indent=1)
    print(json.dumps({k: v for k, v in res.items() if k != 'by_business'}, indent=1))


main(sys.argv[1])
