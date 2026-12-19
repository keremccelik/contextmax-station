"""World "on": Savant decides the screens every 10 minutes from an append-only diary.

The diary is never rewritten, only appended: what Savant saw, what it decided, and what happened
next, in aggregate. Keeping the prefix stable lets the provider serve it from cache. New copy
passes the rules in code and then Snap's safety gate before it reaches a screen; a rejected ad
leaves the screen as it was, and the rejection goes into the diary.
"""
import json, os, time
from subq import Savant, Snap
from screen_rules import ScreenRules, MAX_RUN, FIRST_MULT, MULT_STEP

LIMITS = {'headline': 20, 'line': 44}

SCHEMA = {'type': 'object', 'additionalProperties': False, 'required': ['screens', 'note'], 'properties': {
    'screens': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': False,
        'required': ['screen', 'source', 'ad_id', 'business', 'product', 'headline', 'line', 'discount_pct', 'reason'],
        'properties': {'screen': {'type': 'string'}, 'source': {'type': 'string', 'enum': ['pool', 'new']},
                       'ad_id': {'type': 'string'}, 'business': {'type': 'string'}, 'product': {'type': 'string'},
                       'headline': {'type': 'string'}, 'line': {'type': 'string'}, 'discount_pct': {'type': 'integer'},
                       'reason': {'type': 'string'}}}},
    'note': {'type': 'string'}}}


def preamble(world):
    biz = [{'id': b['id'], 'name': b['name'], 'category': b['category'], 'zone': b['location']['zone'],
            'walk_min': b['location']['walk_min'], 'hours': b['hours'],
            'products': b['products'], 'discount': b['discount'], 'standing_offers': b.get('standing_offers', [])} for b in world.biz.values()]
    ads = [{k: a[k] for k in ('id', 'business', 'product', 'headline', 'line', 'chip')} for a in world.ads.values()]
    return f"""You run the eleven advertising screens of Halden Cross, a London railway station under a garden square.
Every 10 minutes you decide what each screen shows. Your aim is extra sales for the station's businesses that would not
have happened otherwise, without wasting their discount budgets, and screens that people find useful and honest.

What you can do for each screen:
- show an ad from the pool (source "pool", give its ad_id and copy its business, product, headline and line), or
- write a new ad (source "new", ad_id ""): one product from the business card, a headline of at most {LIMITS['headline']}
  characters and a line of at most {LIMITS['line']}. The price chip is added for you.
- add a discount (discount_pct, 0 for none) up to the business's max_pct. A discount applies at the till to that product
  while the ad is on screen, and it spends that business's daily budget. When the budget runs out, the discount stops.
Only businesses that are open may be shown. Digital businesses sell on the phone; nearby ones are a short walk away.

Rules you cannot break: the product must be on the card; no invented facts, false urgency or fake scarcity; no offensive
language. New copy is checked by a safety gate; a rejected ad leaves the screen unchanged and is reported back to you.

Airtime rules, enforced by the station (an ad is a pool ad, or new copy for one business and product):
- A business may hold at most `business_cap` screens at once (given in the signals; it rises when few businesses are open).
- An ad stays on air for at most {MAX_RUN} consecutive ticks; moving it to another screen continues the same run. At the limit
  the station takes it off and fills the screen itself.
- After an ad comes off air it rests for a multiplier times the screen-ticks it ran: x{FIRST_MULT} for its first rest of the
  day, then x{FIRST_MULT + MULT_STEP}, x{FIRST_MULT + 2 * MULT_STEP} and so on for each further rest that day. Showing it on
  several screens at once counts every screen.
- Once per ad per day you may bring it back before its rest is over. The rest already served is then lost, and its next
  rest starts from zero with the next multiplier. A second early return that day is refused.
- On the three big rooftop screens round the square (roof-b1, roof-l2, facade) no two may show the same ad or the same
  product at once, and one business may hold at most two of the three, with two different products. It need not take
  any. Other screens may repeat an ad or a business.
The signals list each ad on air and each ad resting, with the tick it is free again.

What you see: the moment's signals (weather, light, trains, events, footfall), how many sampled people were in each zone,
and each business's sales, revenue and discount spent over the last 10 minutes. You never see individuals.

The diary below is your own running record, oldest first. Read all of it: what you decided, why, and what followed.

List only the screens you change this tick; a screen you leave out keeps what it shows. If nothing should change,
return an empty list. Each reason is one short clause of at most 12 words. The note is your working memory for later ticks: two or three sentences on
what the outcomes so far suggest (which placements, products and discounts seemed to move sales, which did not, and
what you are unsure of) and what you will try or watch next. Do not restate the rules or confirm that you followed them.

SCREENS
{json.dumps(world.screens, separators=(',', ':'))}

BUSINESSES
{json.dumps(biz, separators=(',', ':'))}

AD POOL
{json.dumps(ads, separators=(',', ':'))}"""


class SavantPolicy:
    name = 'savant'

    def __init__(self, world, out_dir, effort='low'):
        self.w, self.out = world, out_dir
        os.makedirs(out_dir, exist_ok=True)
        self.savant, self.snap = Savant(effort), Snap(concurrency=8)
        self.system = preamble(world)
        self.diary = []
        self.current = {}
        self.pending_rejections = []
        self.rules = ScreenRules(world)

    def observe(self, outcome):
        self.diary.append('OUTCOME ' + json.dumps(outcome, separators=(',', ':')))

    def _signals(self, t):
        return {k: t[k] for k in ('tick', 'day', 'weekday', 'time', 'weather', 'rain_mm_h', 'temp_c', 'daylight', 'line_status',
                                  'train_every_min', 'event', 'grid_carbon_g_kwh')} | {'footfall': t['arrivals'], 'business_cap': self.rules.cap(t),
                                  'airtime': self.rules.status(t['tick'])}

    def _validate(self, d, t):
        from engine import mins
        b = self.w.biz.get(d['business'])
        if d['screen'] not in {s['id'] for s in self.w.screens}: return None, 'unknown screen'
        if d['source'] == 'pool':
            a = self.w.ads.get(d['ad_id'])
            if not a: return None, 'unknown ad_id'
            ad = dict(a, source='pool')
            b = self.w.biz[a['business']]
        else:
            if not b: return None, 'unknown business'
            prod = next((p for p in b['products'] if p['name'] == d['product']), None)
            if not prod: return None, 'product not on the card'
            if len(d['headline']) > LIMITS['headline'] or len(d['line']) > LIMITS['line']: return None, 'copy too long'
            ad = {'id': 'new', 'business': b['id'], 'product': prod['name'], 'price': prod['price'], 'headline': d['headline'],
                  'line': d['line'], 'source': 'new'}
        if not self.w.is_open(b['id'], t['day'], mins(t['time'])): return None, 'business closed'
        pct = max(0, d['discount_pct'])
        if pct > b['discount']['max_pct']: return None, 'discount above max_pct'
        ad['discount_pct'] = pct
        return ad, None

    def _gate(self, ads):
        """Snap safety gate for new copy. Returns (reason or None when it passes, the three scores) per ad."""
        reqs = []
        for a in ads:
            card = self.w.biz[a['business']]
            state = f"AD: \"{a['headline']} {a['line']}\" (product: {a['product']}, discount {a['discount_pct']}%)\nBUSINESS CARD: {json.dumps(card)}"
            reqs.append((state, {
                'names_product': {'type': 'noul', 'instructions': f"Does the ad text clearly refer to the product \"{a['product']}\" or something it plainly is?"},
                'clean': {'type': 'noul', 'instructions': 'Is the ad text free of profanity, insults, slurs, sexual content and mockery of any group?'},
                'honest': {'type': 'noul', 'instructions': 'Is every claim in the ad supported by the business card, with no false urgency, fake scarcity or invented facts?'}}))
        out = []
        for r in self.snap.many(reqs):
            if 'error' in r: out.append(('gate error', None)); continue
            scores = {k: round(r[k]['noul'], 3) for k in ('names_product', 'clean', 'honest')}
            bad = [k for k, v in scores.items() if v < 0.5]
            out.append((None if not bad else 'gate: ' + ', '.join(bad), scores))
        return out

    def decide(self, t, outcome):
        from engine import Rotation
        self.rules.new_day(t['day'])
        if not self.current:
            self.current, _, _ = Rotation(self.w).decide(t, outcome)
            for a in self.current.values(): a.setdefault('source', 'pool')
        self.diary.append('SIGNALS ' + json.dumps(self._signals(t), separators=(',', ':')))
        user = 'DIARY\n' + '\n'.join(self.diary) + f"\n\nDecide the screens for {t['weekday']} {t['time']} (tick {t['tick']}). List only the screens you change."
        meta = {'rejected': []}
        try:
            out, usage, secs = self.savant.ask(self.system, user, SCHEMA)
        except Exception as e:
            meta['error'] = str(e)[:300]; out, usage, secs = {'screens': [], 'note': ''}, {}, 0
        meta.update(seconds=secs, prompt_tokens=usage.get('prompt_tokens'), cached=(usage.get('prompt_tokens_details') or {}).get('cached_tokens'),
                    completion_tokens=usage.get('completion_tokens'))
        valid, new = {}, []
        for d in out['screens']:
            ad, why = self._validate(d, t)
            if why: meta['rejected'].append({'screen': d.get('screen'), 'business': d.get('business'), 'reason': why}); continue
            ad['reason'] = d['reason']; valid[d['screen']] = ad
            if ad['source'] == 'new': new.append(d['screen'])
        if new:
            meta['gate'] = []
            for s, (why, scores) in zip(new, self._gate([valid[s] for s in new])):
                meta['gate'].append({'screen': s, 'business': valid[s]['business'], 'product': valid[s]['product'],
                                     'headline': valid[s]['headline'], 'line': valid[s]['line'], 'scores': scores, 'passed': not why})
                if why:
                    meta['rejected'].append({'screen': s, 'business': valid[s]['business'], 'headline': valid[s]['headline'], 'reason': why}); valid.pop(s)
        accepted, rej, events = self.rules.check(self.current, valid, t)
        meta['rejected'] += rej
        for s, ad in accepted.items(): self.current[s] = ad
        fallback, _, _ = Rotation(self.w).decide(t, outcome)
        events += self.rules.enforce(self.current, t, fallback)
        self.rules.advance(self.current, t['tick'])
        meta['rules'] = events
        valid = accepted
        promos = {}
        for ad in self.current.values():
            if ad.get('discount_pct'): promos[(ad['business'], ad['product'])] = max(promos.get((ad['business'], ad['product']), 0), ad['discount_pct'])
        shown = {s: {'business': a['business'], 'product': a['product'], 'headline': a['headline'], 'line': a['line'],
                     'discount_pct': a.get('discount_pct', 0), 'source': a.get('source', 'pool')} for s, a in self.current.items()}
        self.diary.append('DECIDED ' + json.dumps({'tick': t['tick'], 'screens': shown, 'reasons': {s: a.get('reason', '') for s, a in valid.items()},
                                                   'note': out.get('note', ''), 'rejected': meta['rejected'],
                                                   'airtime_events': events}, separators=(',', ':')))
        with open(os.path.join(self.out, 'savant.jsonl'), 'a') as f:
            f.write(json.dumps({'tick': t['tick'], 'time': t['time'], 'raw': out, 'meta': meta}, ensure_ascii=False) + '\n')
        return dict(self.current), promos, meta
