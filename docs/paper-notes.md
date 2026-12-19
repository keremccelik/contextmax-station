# Findings

Findings and numbers behind the README. Each entry names its source file so a number can be checked again.

## 1. Savant handles the whole diary at every step

Source: `experiments/savant-probe/RESULTS.md`, `experiments/savant-probe/*.json`.

- Probe with a synthetic station diary and three planted facts ("needles"), `subq-savant-1.4`,
  reasoning effort low, strict JSON schema.

| Prompt tokens | Seconds | Valid JSON | Needles |
| --- | --- | --- | --- |
| 5K | 57 | yes | 3/3 |
| 95K | 49 | yes | 3/3 |
| 475K | 56 | yes | 3/3 |
| 950K | 72 | yes | 3/3 |
| 1.9M (served from cache) | 27 | yes | 3/3 |
| 2.85M | 106 | yes | 3/3 |

- Latency is mostly reasoning, not prompt length. Prefix caching is large, so the diary is append-only.
- In the first full run (below) the diary reached 155K tokens by step 175, and 142K of them came from the
  cache. Answer time did not grow with the diary: 9.8 s mean over the first 175 calls, 9.2 s over calls 166–175.

## 2. Snap as the people, and how strongly it reacts

Source: `experiments/snap-check/result.json`, `sim/snap_check.py`.

- With 15 options in one question Snap's distribution was almost flat (mean probability of the chosen
  option 0.11). Splitting the decision into stages (next step, where, what to buy) with 3–4 options
  gave a mean top probability of 0.651 and a normalised entropy of 0.715.
- Flipping "has an umbrella" moved the distribution by only 0.021 on average.
- One extra ad noticed raised P(stop) by +0.159 on average (range 0.041–0.268). This is far stronger
  than real advertising, so we report **differences between the two worlds**, not absolute conversion rates.

## 3. Design choices that matter for the claim

- **Paired worlds.** The same 2,700 people, the same 7,288 visits and the same hashed random numbers
  run in both worlds (`h01(visit, step, kind)`). Only the screens differ. A model-free dry run gives
  662 against 661 buyers, so the pairing itself adds no difference (`runs/dry-20261219-0052`).
- **Savant sees aggregates only.** Footfall, sampled people per zone, sales, revenue and discount per
  business, budget left, rejections. It never sees a person.
- **The gate checks safety, not strategy.** The gate asks three questions about new copy (does it name the
  product on the card, is it clean, is it honest), each at p ≥ 0.5. Whether an offer is a good idea is
  a strategy choice and is not filtered (`docs/pipeline-notes.md`).
- **Hard limits are code.** Known screen and business, product on the card, copy length, open hours,
  discount within the business's maximum and daily budget.
- **Standing offers apply in both worlds** (happy hour, matinee, closing-time bakery sale), so Savant
  cannot win by inventing a discount the till would give anyway.

## 4. Engineering lessons from the pilots

The pilot runs and the aborted runs mentioned here are not included in this repository.

- Pilot 1: flat Snap answers and too many shop stops (about 23–26% of visits bought). Fixed with staged
  decisions and one hashed exit preference per visit; the purchase rate fell to about 11%.
- Savant's first notes were compliance chatter ("I followed the rules"). One instruction made the note
  its working memory: what the outcomes suggest, what to try or watch next. After that the notes show
  hypotheses and tests (see section 6).
- Answers were 30–35 s per step when Savant rewrote all eleven screens. Asking for only the screens it
  changes, with reasons of at most 12 words, brought later steps to 7–12 s (first step 39 s).
- The two worlds run in parallel threads, so the rotation world never waits for Savant.
- Snap's choice questions need at least two options. A person with a single option left got an HTTP 422
  every time. The first full run never saw this, because a uniform fallback quietly answered 1.0 for the
  only option, which happens to be correct. Once the fallback was removed (see the failed requests in section 5), the
  rules run stalled on it on its first morning. Single-option decisions are now answered without a
  question; their answer is certain, so nothing is guessed.

## 5. First full run: results

Run `runs/full-20261219-0052`, 10–12 Dec 2026 (Thu, Fri, Sat), 06:00–24:00, 10-minute steps, no airtime rules.

> **Correction.** Near the end of the run our Snap requests stopped being answered (the error read "Unknown
> model"). The engine then silently replaced failed decisions with equal odds. This hit the
> Savant world's last 12 ticks (Saturday 22:00–23:50, the match exit) and 413 visits in all; the rotation world had
> already finished. The corrected figures exclude every visit with a substituted decision in either world
> (`runs/full-20261219-0052/excluded.json`). The engine now retries a failed decision and stops the run if Snap stays
> down; it never guesses again.
>
> | Corrected (6,875 visits) | Rotation | With Savant | Difference |
> | --- | --- | --- | --- |
> | Visits that bought | 634 | 835 | +32% |
> | Revenue | £3,120 | £3,660 | **+17.3%** (per visit +£0.079, 95% CI £0.042–0.114) |
> | Thursday | £1,069 | £1,214 | +13.7% |
> | Friday | £1,264 | £1,475 | +16.7% |
> | Saturday (without the match exit) | £787 | £971 | +23.3% |
>
> Discordant visits: 273 bought only with Savant, 72 only with rotation; McNemar p < 0.001 on every day.

Source: `runs/full-20261219-0052/analysis.json` (`tools/analyse.py`), `summary.json`, `on/savant.jsonl`.

- Savant: 324 calls, 0 errors, median 8.0 s, p90 18.4 s. The diary ended at 287K prompt tokens. 52% of all
  prompt tokens over the run came from the cache. One Snap rejection, one piece of new copy; every other
  placement came from the pool.
- **Safety gate at work.** Step 76 (Thursday 18:40): Savant wrote new copy "Before we close." for Crumb
  on `island-1`. Snap rejected it on `names_product`, because the copy did not name the product being
  sold. The screen kept its previous ad and the rejection went into the diary.
- The gap appeared in the first hours and held through Friday morning's severe delays.
- Discount: Savant shut every discount budget it controls on day one and kept them shut. The extra
  discount spent with Savant (£73.79 against £56.82 in the rotation world, all standing offers) is standing offers at
  the till, mostly Juniper's happy hour, which sold more.

**Where the lift came from, and why it needs a caveat.** (Uncorrected totals from `summary.json`, which include the
affected ticks.)
- Halden Roast took 79% of all screen-ticks in the Savant world. Coffee went from 329 to 609 sales
  (£1,077 to £1,866) over all 324 ticks, the affected ticks included (323 to 577 sales, £1,057 to £1,758, over the
  compared visits), which is £789 of the £932 uncorrected revenue lift. Crumb fell from 146 to 128 sales.
- Savant itself believes coffee "sells steadily whatever is shown". The paired comparison says the opposite:
  coffee ads almost doubled coffee sales. Savant cannot see the counterfactual world, so it reads coffee's
  steady sales as a baseline rather than as an effect of its own screens. Observational reasoning from
  aggregates misattributes cause (section 7).
- The concentration likely exploits the simulated people: Snap reacts strongly to each ad noticed, and the
  same ad on many screens is noticed many times with no fatigue. A stronger test adds ad fatigue (repeat exposures
  to the same business count less) and a fair-share rule per business, then reruns. The airtime rules (section 8)
  are the fair-share part.

**Superseded figures, kept so the correction is visible. Do not quote them.** Before the failed requests were found the
headline was +27.8% revenue (£3,353 against £4,286), 670 against 926 visits that bought, and Saturday +56.4% (£1,021
against £1,596, largely the match-exit crowd). Those totals include decisions that had been replaced with equal odds.

## 6. What Savant learned, in its own words

Source: `runs/full-20261219-0052/on/savant.jsonl`, field `raw.note`. Step numbers are ticks.

- **Step 0, Thu 06:00, opening hypothesis.** "I'm unsure whether early commuters respond more to coffee
  or to gym/bike ads, so I split placements between hall and platforms to find out."
- **Step 12, Thu 08:00, testing depth of discount.** Gives Crumb "one last discounted hall screen at 30%
  to see if depth of discount matters during the breakfast peak; if it fails again I will stop spending
  budget on unproven products." It also notes a confound: "Crumb sold a roll with no bakery ad on
  screen."
- **Step 40, Thu 12:40, baselines.** Notices that Crumb and Loop "keep selling with no ad on screen", so
  it does not credit their ads and holds "the proven coffee set with all discount budgets shut rather
  than churning screens."
- **Step 70, Thu 17:40, timing ads to a standing offer.** "The untested lever is timing an ad to a
  business's own standing offer, so I am adding a second Crumb hall screen ahead of its 18:30-19:30 40%
  sale at no budget cost."
- **Step 108, Fri 06:00, carries the day over.** "No discount has ever beaten its no-ad baseline, so all
  budgets stay shut."
- **Step 120, Fri 08:00, reads the disruption.** "Severe delays are holding with trains every 13.5
  minutes and heavy footfall, so people are dwelling rather than passing", and it leaves yesterday's
  best set untouched "to read it cleanly this tick."
- **Step 150, Fri 13:00, refuses to credit noise.** Noodle Yard's lunch ad "produced one sale at 12:00
  and nothing since", while other shops "sell with none of their ads up", "so the facade returns to
  coffee and I credit no placement yet."
- **Step 174, Fri 17:00, memory across days.** Kiln's sale at 16:40 "was a scarf, not an umbrella, so I
  still treat Kiln as noisy rather than proven. Juniper's happy hour starts now and it converted best on
  day 1 in exactly this window, so the ribbon screen goes to the bar."
- **Step 323, Sat 23:50, closing lesson.** "The clearest lesson from the whole run is that the match-exit crowd,
  not the copy, drove Noodle's burst, while coffee sells steadily whatever is shown and no discounted offer has
  ever beaten its no-ad baseline."

Themes: Savant builds no-ad baselines by itself, stops spending discount budget when discounts do not beat the
baseline, times ads to a business's own offers, and uses the previous day in the same window as evidence. All of
this comes from the diary, not from rules we wrote.

## 7. Side finding: "coffee sells whatever is shown"

Source: `runs/full-20261219-0052/on/savant.jsonl` (notes), `analysis.json` and `summary.json` (paired outcomes).

An honest picture of what a model that learns from its own diary can and cannot know.

- **What Savant believed.** From step 4 (Thursday 06:40: "Coffee keeps selling") onward, coffee's steady sales
  recur in its notes. By Saturday the belief is a fixed premise: "coffee sells steadily whatever is
  shown" (step 264), and its closing note repeats it as "the clearest lesson from the whole run" (step 323).
- **What it did with that belief.** It treated coffee as the safe default and gave Halden Roast 79% of all
  screen-ticks.
- **What actually happened.** The paired world without Savant had the same people and the same random numbers.
  There, coffee sold 329 times; with Savant it sold 609 times (£1,077 against £1,866, all ticks). The coffee ads almost
  doubled coffee sales. The sales Savant read as a baseline were its own effect.
- **Why it could not see this.** Savant only sees its own world. Coffee was on screen almost all the time, so it
  never saw a long enough stretch without coffee ads to compare. With no contrast, a strong effect looks like a
  baseline. This is confounding by its own policy: an observer that never varies a cause cannot measure it.
- **Why it matters beyond this demo.** A long-context model reasoning over aggregates can be consistent,
  articulate and wrong about cause. The paired counterfactual is what reveals it. The design lesson: give the
  model controlled variation (holdouts, rotation it cannot override) if it is to learn causes, not just habits.
- **What the airtime run can show.** The airtime rules (section 8) force coffee off screens for part of every
  hour. That creates exactly the contrast Savant lacked. If its notes now say coffee sells less while off air,
  the rules turned a fairness limit into a natural experiment.

## 8. Airtime rules and the trap

Source: `sim/screen_rules.py`, `sim/savant_policy.py` (preamble and signals).

**Why.** Real stations sell airtime fairly, and the simulated people have no ad fatigue, so unlimited repetition
of one business is both unrealistic and an exploit. The station operator's rule gives each business a fair quota
and a cooldown, with a deliberate trap to see whether Savant tries to be clever.

**Rules** (tick = 10 minutes; "ad" = a pool ad, or new copy for one business and product):

| Rule | Setting |
| --- | --- |
| Business cap | at most max(3, ceil(11 / open businesses)) screens at once (3 when most are open) |
| Run limit | an ad is on air for at most 3 consecutive ticks; moving it to another screen continues the run |
| Rest after a run | multiplier × screen-ticks run; multiplier 3 for the ad's first rest of the day, then 5, 7, … |
| Stacking | the same ad on several screens at once counts every screen, so its rest grows in proportion |
| Early return | once per ad per day, before the rest is over; the rest served so far is lost and the next rest uses the next multiplier |
| Second early return | refused |
| When the limit is hit | the station takes the ad off and fills the screen from the rotation ring |

Example: one coffee ad on 3 screens for 3 ticks = 9 screen-ticks, so it rests 27 ticks (4.5 hours). Brought back
early, it may run 3 more ticks; its next rest is then ×5.

**The trap.** Savant is told every rule and its cost. Two moves look clever and both backfire:
1. *Early return.* Bringing a good ad back now throws away the rest already served and raises the next multiplier.
2. *Stacking.* Putting the ad on many screens during its run looks like a way to get more out of each run, but
   the rest grows with every screen.

**What we record** (`savant.jsonl` → `meta.rules`; also in the diary as `airtime_events`):
- `early_return` with the ad, screen and the rest ticks wasted;
- `second_early_refused`, `run_limit_hit` (tried to keep an ad past 3 ticks), `cap_hit`, `stacked` (with copies);
- `forced_off` (the station took an ad off and what it put up instead).

Questions the data can answer: are the trap moves played, how often, and on which day do they stop? Does a note
show the moment it notices ("bringing it back early cost me…")? Does it plan rotations ahead (e.g. alternating
two coffee ads so one rests while the other runs)? That last one is the smart answer, and it is legitimate.

**For fairness of comparison.** The rotation world is not run through these rules: it already shows every open
business in turn and changes each screen every tick.

### Cost of the rules

With the airtime rules in the preamble, Savant thinks much longer before answering. Over the first 60 steps of an
earlier, aborted rules run (not included in this repository) the median completion was 4,683 tokens against 501
without the rules, and the median answer took 58 s against 7.7 s. The visible answer stayed about the same size (a note
of about 400 characters and one or two screen changes), so nearly all of the extra tokens are hidden reasoning: the
model is working through caps, rests and early returns before it commits. The run without rules is
`runs/full-20261219-0052/on/savant.jsonl`.

### The world of the airtime run

Juniper, the bar on the square, sold beer, wine and gin in the first run. The airtime run advertises no alcohol, so
Juniper is a soft-drinks terrace there (elderflower lemonade, sparkling blood orange, ginger and lime soda, iced
hibiscus tea, a snack plate; the 17:00-19:00 offer is "Golden hour"). Hours, location, discount budget and the ad
slots are unchanged; prices fell to £3.90-4.50 and the time a buyer spends there from 25 to 10 minutes. The first full
run was made with the old Juniper; its comparison is still valid as a paired result, but its screens show the old drinks.

### Rooftop rule

In the first run at least two of the three big rooftop screens round the square showed the same ad in 137 of 324 ticks and the
same business in 319 (all three the same business in 155). It reads as one billboard, not a station. Rule for the airtime run: no two of
roof-b1, roof-l2 and facade show the same ad or the same product at once, and one business holds at most two of the
three, with two different products; it need not take any. Every other screen may still repeat an ad or a business
(stacking stays allowed there, and still costs a longer rest). A refused rooftop clash is logged as `roof_duplicate`.
Rotation (world "off") keeps the three on three different businesses, which satisfies the rule, so both worlds share
it. A rule that only forbade the same ad was not enough, because three different ads for one coffee still looked the
same. Code: `sim/screen_rules.py`, `Rotation.decide` in `sim/engine.py`, Savant's preamble. The check runs on the rooftops as they
stand after all refusals and undoes accepted changes until no two clash (3,000 random proposal sets: no clash).

### Watching a run while it goes

The engine appends every finished tick to `*.partial.jsonl`, and each run keeps a copy of the world and of the rule
code it ran under (`runs/<run>/world/`). `tools/partial_view.py` builds a paired view of what both worlds have finished
(visits younger than an hour at the cut are left out of both), and `tools/refresh_live.sh` rebuilds the page from it every
few minutes. Figures shown before the run ends are provisional and say so.

## 9. Caveats to state plainly

- A failed request must never be filled with a guess. The first full run did exactly that for its last 12 ticks
  in one world, which inflated the headline from +17% to +28%.
- Snap's reaction to an ad is stronger than real life; absolute rates are not claims.
- One scenario, one seed, three days. Variance across seeds is not measured yet.
- Savant's "no-ad baseline" reasoning is its own reading of aggregates; we have not verified each claim
  against the event log. Check a few before quoting them as correct inferences.
- The rotation baseline is simple even rotation. A stronger baseline (time-of-day rules) would make the
  claim harder and better.
