"""Write world/ads.json, the ready-made ad pool, and check every ad against world/businesses.json.

There is exactly one ad per product on the business cards. `chip` is the price, unless the ad says
otherwise. Savant may later replace any ad with its own. Standing offers (golden hour and the like) are a
till policy on the business card, not an ad, so they apply in both worlds whatever the screens show.
Every ad renders in all three screen formats (landscape, portrait, ribbon) through the scene's template.

  python3 tools/build_ads.py
"""
import json, os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
W = os.path.join(ROOT, 'world')

# business id, product, headline, line, chip (None = price); exactly one ad per product
ADS = [
    ('halden-roast', 'Flat white', 'Flat white.', 'Two minutes away, by Gate B', None),
    ('halden-roast', 'Hot chocolate', 'Warm up.', 'Hot drinks under the square, Gate B', None),
    ('halden-roast', 'Filter coffee', 'Filter first.', 'Batch brew, ready before your train', None),
    ('halden-roast', 'Oat latte', 'Oat, always.', 'Oat latte by Gate B', None),
    ('halden-roast', 'Cardamom bun', 'Bun o\'clock.', 'Cardamom buns, baked this morning', None),

    ('crumb', 'Butter croissant', 'Still warm.', 'Butter croissants from the hall oven', None),
    ('crumb', 'Sausage roll', 'Roll on.', 'Sausage rolls, all day in the hall', None),
    ('crumb', 'Cheese toastie', 'Melt.', 'Cheese toastie, pressed to order', None),
    ('crumb', 'Sourdough loaf', 'Take a loaf.', 'Sourdough for the way home', None),
    ('crumb', 'Cinnamon knot', 'Knot bad.', 'Cinnamon knots by the escalators', None),

    ('noodle-yard', 'Chicken ramen', 'Slurp.', 'Chicken ramen, a minute up on the square', None),
    ('noodle-yard', 'Lunch box', 'Lunch box.', 'Rice, greens and gyoza to go', None),
    ('noodle-yard', 'Tofu udon', 'Udon night.', 'Thick noodles, tofu, hot broth', None),
    ('noodle-yard', 'Gyoza, six', 'Six gyoza.', 'Crisp, quick, to go', None),
    ('noodle-yard', 'Miso soup', 'Soup\'s on.', 'Miso soup to warm your hands', None),

    ('juniper', 'Elderflower lemonade', 'Garden fresh.', 'Elderflower lemonade on the square', None),
    ('juniper', 'Sparkling blood orange', 'Blood orange.', 'Sparkling blood orange by the glass', None),
    ('juniper', 'Ginger and lime soda', 'Bit of fizz.', 'Ginger and lime soda, a minute up', None),
    ('juniper', 'Iced hibiscus tea', 'Iced and floral.', 'By the garden, a minute up', None),
    ('juniper', 'Snack plate', 'Something small.', 'Snack plates till midnight', None),

    ('stride', 'Everyday runner', 'New run.', 'Everyday runners at Exit A', None),
    ('stride', 'Waterproof trainer', 'Dry feet.', 'Waterproof trainers at Exit A', None),
    ('stride', 'Court classic', 'Court classic.', 'White leather, goes with anything', None),
    ('stride', 'Trail runner', 'Go off road.', 'Trail runners with real grip', None),
    ('stride', 'Running socks, three pairs', 'Fresh socks.', 'Three pairs of running socks', None),

    ('cobble-last', 'Chelsea boot', 'Built to last.', 'Chelsea boots, made to be resoled', None),
    ('cobble-last', 'Heel repair while you wait', 'Heel fixed.', 'Heel repair while you wait, Exit B', None),
    ('cobble-last', 'Shoe shine', 'Shine on.', 'A proper shoe shine at Exit B', None),
    ('cobble-last', 'Rain boot', 'Puddle ready.', 'Rain boots by Exit B', None),
    ('cobble-last', 'Leather loafer', 'Loafer season.', 'Leather loafers for the office', None),

    ('kiln-thread', 'Waxed-canvas umbrella', 'Caught out?', 'Waxed-canvas umbrellas at Exit B', None),
    ('kiln-thread', 'Hand-knit wool scarf', 'Wrap up.', 'Hand-knit wool scarves', None),
    ('kiln-thread', 'Stoneware mug', 'Mug life.', 'Stoneware mugs at Exit B', None),
    ('kiln-thread', 'Linen tote bag', 'Carry on.', 'Linen tote bags', None),
    ('kiln-thread', 'Beeswax candle', 'Light up.', 'Beeswax candles for long evenings', None),

    ('loop', 'Single ride, 30 min', 'Ride home.', 'Bikes docked on the square', None),
    ('loop', 'E-bike ride, 30 min', 'E-bike it.', 'Hills feel flat on an e-bike', None),
    ('loop', 'Day pass', 'Day pass.', 'Unlimited 30-minute rides all day', None),
    ('loop', 'Monthly pass', 'Ride monthly.', 'A monthly pass for daily riders', None),

    ('pantry', 'Dinner kit for two', 'Stay in.', 'Dinner kit for two, delivered tonight', None),
    ('pantry', 'Delivery fee', 'Open late.', 'Groceries to your door till 2am', 'Till 02:00'),
    ('pantry', 'Breakfast basket', 'Breakfast, done.', 'A breakfast basket at your door', None),
    ('pantry', 'Pantry Plus, monthly', 'Pantry Plus.', 'Free delivery on every order', None),

    ('halden-kino', 'Late show ticket', 'Late show.', 'Six minutes from here, tonight', None),
    ('halden-kino', 'Standard ticket', 'Big screen.', 'Films all day, six minutes away', None),
    ('halden-kino', 'Popcorn and drink', 'Popcorn\'s on.', 'Popcorn and a drink with your film', None),

    ('fieldhouse', 'Day pass', 'Move first.', 'Day pass, three minutes from the station', None),
    ('fieldhouse', 'Monthly membership', 'Join today.', 'Monthly membership at Fieldhouse', '£45/mo'),
    ('fieldhouse', 'Class drop-in', 'Drop in.', 'A class, no membership needed', None),
    ('fieldhouse', 'Sauna session', 'Heat up.', 'Sauna session after work', None),
    ('fieldhouse', 'Protein shake', 'Refuel.', 'Protein shake at the front desk', None),
]

LIMITS = {'headline': 20, 'line': 44, 'chip': 12}


def mins(t):
    h, m = map(int, t.split(':')); return h * 60 + m


def main():
    cards = {b['id']: b for b in json.load(open(os.path.join(W, 'businesses.json')))['businesses']}
    out, seen = [], {}
    for biz, product, head, line, chip in ADS:
        card = cards[biz]
        prices = {p['name']: p['price'] for p in card['products']}
        assert product in prices, (biz, product)
        price = prices[product]
        if chip is None:
            chip = f'£{price:g}' if price >= 10 or price == int(price) else f'£{price:.2f}'
        ad = {'id': '', 'business': biz, 'product': product, 'price': price, 'headline': head, 'line': line, 'chip': chip}
        for k, n in LIMITS.items():
            assert len(ad[k]) <= n, (biz, k, ad[k])
        seen[biz] = seen.get(biz, 0) + 1
        ad['id'] = f'{biz}-{seen[biz]:02d}'
        out.append(ad)
    pairs = [(a['business'], a['product']) for a in out]
    assert len(pairs) == len(set(pairs)), 'two ads for one product'
    missing = [(b, p['name']) for b, c in cards.items() for p in c['products'] if (b, p['name']) not in set(pairs)]
    assert not missing, missing
    for b, c in cards.items():                                   # standing offers: valid product, pct and hours
        names = {p['name'] for p in c['products']}
        for o in c.get('standing_offers', []):
            assert set(o['products']) <= names and o['pct'] <= c['discount']['max_pct'], (b, o)
            op, cl = c['hours']['weekday'].split('-')
            close = mins(cl) + (1440 if mins(cl) <= mins(op) else 0)
            assert mins(op) <= mins(o['from']) < mins(o['to']) <= close, (b, o)
    doc = {'about': 'Ready-made ads, written the way an ordinary agency would. The world without Savant rotates them '
                    'evenly among businesses that are open. Savant may reuse them or write its own.',
           'limits': LIMITS, 'ads': out}
    json.dump(doc, open(os.path.join(W, 'ads.json'), 'w'), indent=1, ensure_ascii=False)
    print(len(out), 'ads;', ', '.join(f'{k} {v}' for k, v in seen.items()))


main()
