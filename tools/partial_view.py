"""Make a run that is still going playable: a paired, trimmed view of what both worlds have finished so far.

The engine appends every finished tick to <world>/ticks.partial.jsonl and events.partial.jsonl while it runs. World
"off" runs ahead of world "on" (no model in it), so both are cut at the last tick both have finished. A visit that
began less than MARGIN ticks before that point may still be under way in one world, so it is left out of both, which
keeps the comparison paired, and the view itself ends MARGIN ticks before the cut: every tick it shows has all of its
visitors, so the page's crowd and its numbers are whole up to the last step it plays. The view is written to runs/<run>/live/ with the layout of a finished run, so
tools/analyse.py and tools/build_replay.py read it unchanged.

  python3 tools/partial_view.py [runs/full-YYYYMMDD-HHMM]      (default: the newest runs/full-* folder)
"""
import glob, json, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
MARGIN = 6                                            # ticks (one hour): visits younger than this at the cut are left out


def rows(path):
    if not os.path.exists(path): return []
    out = []
    for line in open(path):
        try: out.append(json.loads(line))
        except json.JSONDecodeError: break             # the last line may be half written
    return out


def main(run):
    run = run.rstrip('/')
    src = {w: os.path.join(run, w) for w in ('off', 'on')}
    final = all(os.path.exists(os.path.join(src[w], 'ticks.jsonl')) for w in src)
    ticks = {w: rows(os.path.join(src[w], 'ticks.jsonl' if final else 'ticks.partial.jsonl')) for w in src}
    events = {w: rows(os.path.join(src[w], 'events.jsonl' if final else 'events.partial.jsonl')) for w in src}
    done = [{r['tick'] for r in ticks[w]} for w in src]
    covered = sorted(done[0] & done[1])
    if not covered: print('nothing finished in both worlds yet'); return None
    cut = covered[-1]
    first_tick = {}
    for w in src:
        for e in events[w]: first_tick[e['visit']] = min(first_tick.get(e['visit'], e['tick']), e['tick'])
    keep = {v for v, t in first_tick.items() if final or t <= cut - MARGIN}
    show = cut if final else cut - MARGIN              # the last tick shown: all of its visits are in
    if show < 0: print('nothing whole in both worlds yet'); return None
    out = os.path.join(run, 'live')
    for w in src:
        os.makedirs(os.path.join(out, w), exist_ok=True)
        with open(os.path.join(out, w, 'events.jsonl'), 'w') as f:
            for e in events[w]:
                if e['visit'] in keep and e['tick'] <= cut: f.write(json.dumps(e, ensure_ascii=False) + '\n')
        with open(os.path.join(out, w, 'ticks.jsonl'), 'w') as f:
            for r in ticks[w]:
                if r['tick'] <= show: f.write(json.dumps(r, ensure_ascii=False) + '\n')
    sv = rows(os.path.join(src['on'], 'savant.jsonl'))
    with open(os.path.join(out, 'on', 'savant.jsonl'), 'w') as f:
        for r in sv:
            if r['tick'] <= show: f.write(json.dumps(r, ensure_ascii=False) + '\n')
    summary = {w: {'discount_spent': round(sum(b.get('discount_spent', 0) for r in ticks[w] if r['tick'] <= show
                                               for b in r['outcome']['sales'].values()), 2)} for w in src}
    json.dump(summary, open(os.path.join(out, 'summary.json'), 'w'), indent=1)
    if not os.path.lexists(os.path.join(out, 'world')): os.symlink('../world', os.path.join(out, 'world'))
    for f in ('excluded.json',):
        if os.path.exists(os.path.join(run, f)):
            json.dump(json.load(open(os.path.join(run, f))), open(os.path.join(out, f), 'w'))
    last = next(r for r in ticks['on'] if r['tick'] == show)
    part = {'run': os.path.basename(run), 'final': final, 'through_tick': show, 'through': f"day {last['day']} {last['time']}",
            'ticks': sum(1 for t in covered if t <= show), 'of': 324, 'visits': len(keep)}
    json.dump(part, open(os.path.join(out, 'partial.json'), 'w'), indent=1)
    print(json.dumps(part))
    return out


if __name__ == '__main__':
    run = sys.argv[1] if len(sys.argv) > 1 else sorted((p for p in glob.glob(os.path.join(ROOT, 'runs', 'full-*')) if os.path.isdir(p)), key=os.path.getmtime)[-1]
    main(run)
