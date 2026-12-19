# Halden Cross: a station whose ad screens are run by a model that reads its whole diary

## What this is

Halden Cross is an invented railway station with eleven ad screens and eleven small businesses, simulated for three days twice
with the same 2,700 invented people: in world "off" the screens rotate ads evenly, and in world "on" a model (**SubQ Savant**) is sent
the station's whole append-only diary at every 10-minute step; its answer sets what each screen shows, may include new copy and
carries a note for the next step. A second model (**SubQ Snap**) returns the odds for every simulated person's choices and scores new copy before it airs.

**The question:** if a model can keep the entire history of a system in view, does it learn to run it better than a fixed
rule, and what does it get wrong about its own results?

**Live demo:** https://keremccelik.github.io/contextmax-station/  
Built for [SubQ ContextMax](https://subq.ai/contextmax).

## How Savant is used

The decisions are made in `sim/savant_policy.py`. There is **one request per step** (324 steps: three
days, 06:00 to 24:00) to `subq-savant-1.4` (chat completions, strict JSON schema, reasoning effort `low`):

- **System message, fixed:** the situation, every business card (hours, products, prices, discount limits, standing offers,
  location), the 51-ad pool, the 11 screens and the rules (the airtime rules only in the second run). 5,152 prompt tokens at the first step of the first run.
- **User message, the whole diary:** every line since 06:00 on day one, oldest first. `SIGNALS` (weather, light, trains,
  events, footfall), `DECIDED` (what Savant put on each screen and why, its own note, rule and gate refusals) and `OUTCOME`
  (per-business sales, revenue and discount spent, and how many sampled people were in each zone). Then the question for this tick.
- **Nothing is summarised, trimmed or retrieved.** The diary is only ever appended to, so the prefix is identical from one
  call to the next and the provider serves it from its cache.

Measured in the first full run (`runs/full-20261219-0052/analysis.json`, `on/savant.jsonl`):

| | |
| --- | --- |
| Calls / errors | 324 / 0 |
| Prompt size | 5,152 tokens at the first call, 155,117 at the 175th, **287,405 at the last** |
| Share of prompt tokens served from cache | 52% over the run (141,952 of the 155,117 at the 175th call) |
| Answer time | median 8.0 s, p90 18.4 s; mean 9.8 s over the first 175 calls and 9.2 s over calls 166 to 175, so it did not grow with the diary |

**Context-size probe** (`experiments/savant-probe`, `tools/savant_probe.py`): a synthetic station diary with three planted
facts, one at the start, one in the middle and one near the end. Prompts of 5,419; 95,038; 474,864; 950,391; 1,901,867 and
**2,853,002 tokens** all came back as valid JSON with all three facts found (answers in 57, 49, 56, 72, 27 and 106 s; the
1.9M one almost entirely from cache). The real run peaked at 287K tokens, so at the same rate the station's diary
would reach about 2.9M tokens after thirty days: the size the probe handled.

**Why retrieval could not replace the diary here.** What Savant needs at step *t* is not known until it has read step *t*.
Its notes pull from everywhere: "Juniper's happy hour starts now and it converted best on day 1 in exactly this window" (step 174,
the same hour on another day), "No discount has ever beaten its no-ad baseline" (step 108, a claim over every discount it had
tried), a test it set up at step 12 ("if it fails again I will stop spending budget on unproven products"). Three things make this hard to chunk and retrieve:

1. **It compares the same hour across days.** The evidence is spread over the diary and depends on the moment's signals.
2. **It builds its own no-ad baselines.** "Crumb and Loop keep selling with no ad on screen" (step 40) is made of
   *absences*: stretches with no ad for a shop, and sales inside them. A similarity search finds ticks that show an ad;
   a baseline needs every tick of the stretch in view.
3. **It reads its own refusals and notes.** A rule or gate refusal at one step is in the diary at the next, and the note it
   wrote is its working memory; nothing sits outside the one request.

What we did not do: run the same policy with a short-context model plus retrieval. "Could not match" is an argument from
how the notes use the diary, not a measured ablation.

## How Snap is used

- **The people** (`SnapDecider` in `sim/engine.py`, model `subq-snap-1.3`). A person on a visit decides in stages (what next:
  leave, train, linger or stop; where to stop; what to buy), each with three or four options. Snap returns a probability for
  every option and the engine samples with a hashed random number, `h01(visit, step, kind)`, that is identical in both worlds.
  Snap check (`experiments/snap-check`): 40 real first decisions, mean probability of the top option 0.651, normalised entropy
  0.715; flipping "has an umbrella" moves the odds by 0.021 on average; one extra ad noticed raises P(stop) by 0.159
  (range 0.041 to 0.268).
- **The gate** (`_gate` in `sim/savant_policy.py`). Every new piece of copy Savant writes is scored by Snap on three
  questions: does it name the product on the card, is the language clean, is every claim honest. Each must score at least 0.5.
  The gate checks safety, not strategy; a poor offer still passes. In the first run Savant wrote one
  piece of new copy ("Before we close." for Crumb, step 76); the gate refused it because it did not name the product, the screen
  kept its previous ad and the refusal went into the diary.
- **Hard limits are code**, not model: known screen and business, product on the card, copy length, opening hours, discount within
  the business's maximum and daily budget.

## Paired worlds, and why differences are the claim

The same 2,700 people, the same 7,288 visits and the same hashed random numbers run in both worlds; only the screens differ.
A model-free dry run gives 662 against 661 buyers (`runs/dry-20261219-0052`), so the pairing adds no difference of its own.
Standing offers (happy hour, matinee, closing-time sale) apply in both worlds. Savant sees aggregates only, never a person.

Snap reacts to a noticed ad more strongly than real people do, so **we report differences between the two worlds, not
absolute conversion rates.**

## Results

First full run, 10 to 12 December 2026 (Thursday to Saturday), corrected for the failed requests described below
(`runs/full-20261219-0052/analysis.json`, 6,875 paired visits):

| | Rotation | With Savant | Difference |
| --- | --- | --- | --- |
| Visits that bought | 634 | 835 | +32% |
| Revenue | £3,120 | £3,660 | **+17.3%** (per visit +£0.079, 95% bootstrap interval £0.042 to £0.114) |
| Thursday | £1,069 | £1,214 | +13.7% |
| Friday | £1,264 | £1,475 | +16.7% |
| Saturday, without the match exit | £787 | £971 | +23.3% |

273 visits bought only with Savant, 72 only with rotation; McNemar p < 0.001 on every day.

Caveats, all of which matter:

- **Failed requests corrected the headline.** Near the end of the run our Snap requests stopped being answered and the engine silently substituted
  equal odds for 12 ticks (Saturday 22:00 to 23:50, the match exit) in the Savant world, 413 visits. The uncorrected figure was +27.8%;
  it is wrong and is not claimed. The corrected figures drop every affected visit in both worlds (`excluded.json`). The
  engine now retries a failed decision and stops if the requests keep failing; it never guesses.
- **The coffee premise was wrong.** Halden Roast (coffee) took 79% of all screen-ticks. Coffee went from 323 to 577 sales
  (£1,057 to £1,758, over the compared visits), most of the lift. The notes say coffee "sells steadily whatever is shown" and keep
  it as a premise to the end. The paired world says the opposite: the ads nearly doubled coffee sales. The diary holds only its own
  world and almost never had coffee off screen, so a strong effect read as a baseline. A model that never varies a cause
  cannot measure it.
- **No ad fatigue.** The simulated people do not tire of repeats, so concentrating on one business is rewarded more than it
  would be in life. A second run adds airtime rules (a cap per business, a 3-tick run limit, rests of 3, 5, 7 times the
  screen-ticks run, no product twice on the three rooftop screens and one business on at most two of them; `sim/screen_rules.py`). It was still running when
  this README was written (`runs/full-20261219-0856`), and the page labels what it shows of it as provisional. Two earlier starts of this run are not included: one, stopped after 70 steps, used a stricter rooftop rule (three different businesses); the other we stopped at step 27, where our engine waited on one request without a limit. A request now has a length limit and a time limit (`sim/subq.py`), and a step without an answer leaves the screens as they are.
- One scenario, one seed, three days: variance across seeds is not measured. The baseline is plain rotation, not a tuned schedule.
  Savant's baseline claims are its own reading of aggregates and have not each been checked against the event log.

More figures and Savant's notes in its own words: `docs/paper-notes.md`.

## What you see on the page

`web/live3d/` replays a run like a broadcast: a 3D model of the station with light and weather for every 10-minute tick, the
eleven screens showing what the chosen world put on them, and the crowd walking through (7,288 visits, the same people in both
worlds). A switch flips between **Rotation** and **Savant**. Savant's notes appear as it wrote them, with the screens it changed
and why; two counters show revenue so far in each world; a timeline marks the days and the hours left out for the failed requests;
Pause, Live and "Replay from the start" control the replay (speeds appear once you are behind the live edge). "How it works" opens an illustrated walk-through whose numbers are read from this
repository's files (`web/live3d/story/build-data.py`).

## Run it yourself

Python 3 with the standard library only. A SubQ API key is needed for everything except the dry run.

```sh
python3 sim/engine.py dry        # no key, takes seconds: both worlds, rule-based people; writes runs/dry-<date>-<time>/
export SUBQ_API_KEY=...          # or SUBQ_API_KEY_FILE=/path/to/file, or put the key in ~/.config/subq/api-key
python3 sim/engine.py pilot      # Friday 16:00 to 19:00 with Snap people and Savant screens
python3 sim/engine.py full       # the three days (the first run took about an hour and a quarter)

python3 tools/analyse.py runs/full-<id>         # paired analysis -> analysis.json
python3 tools/build_replay.py runs/full-<id>    # -> web/live/replay.json
python3 tools/build_people.py runs/full-<id>    # -> web/live/people.json (the crowd)
python3 web/live3d/story/build-data.py runs/full-<id>   # -> story-data.json for the walk-through
python3 tools/serve.py                          # http://127.0.0.1:24620/live3d/
python3 tools/build_site.py                     # dist/ for static hosting (GitHub Pages)
```

`sim/` and `world/` here are the setup of the second run (airtime rules, Juniper as a soft-drinks terrace), so `engine.py full` does not
reproduce the first run's figures: that run's business cards and ad pool are in `runs/full-20261219-0052/world/`, and its code (no
airtime rules) is not included.

`tools/analyse.py` and `tools/build_people.py` read the run's `events.jsonl`, which is not included here (4 to 5 MB per
world), so they work on runs you make yourself; the published `analysis.json` files are the results. The key is read from
the environment or from a file outside the repository and is never written to a run's files; a failed call logs the first
characters of the provider's error message. `tools/savant_probe.py run 1000000` repeats the probe at about a million tokens.

## Repository layout

| Path | What |
| --- | --- |
| `sim/` | `engine.py` (the two worlds, people, deciders), `savant_policy.py` (Savant's request, diary and gate), `screen_rules.py` (airtime rules), `subq.py` (API clients), `snap_check.py` |
| `world/` | the invented station: `scenario.json` (weather, trains and events per tick), `agents.json`, `visits.json`, `businesses.json`, `ads.json`, `screens.json` |
| `tools/` | analysis, replay and crowd builders, the generators for `world/`, `serve.py`, `build_site.py`, `publish_site.sh`, `savant_probe.py` |
| `web/live3d/` | the 3D page and its walk-through (`story/`); `web/live/` holds the data it loads, `web/vendor/` three.js |
| `docs/` | `paper-notes.md` (findings and sources), `pipeline-notes.md` (roles and the gate) |
| `experiments/` | the Savant context-size probe and the Snap check |
| `runs/` | the first full run (analysis, Savant's notes, tick files), the airtime run so far, the dry run |

## What is real, what is invented

**Real:** the model calls. Every Savant answer and Snap probability in `runs/` came from SubQ's API, and every number above
comes from the files of those runs (`analysis.json`, `summary.json`, `savant.jsonl`).

**Invented:** Halden Cross, its eleven shops, its 2,700 people, the weather, the line delays and the match. Purchases are
simulated by Snap's odds, not real sales; no real person or customer data is used, and Halden Cross is not a real station (the prompts place it in London).

**AI-generated:** Savant's notes and its ad copy; the people's choices (Snap); the illustrations on the welcome card and in the walk-through, and the ad
pictures on the screens.

## Credits and licences

The code here is MIT (`LICENSE`), and so are the run data and the AI-generated pictures made for this project. Third-party material kept in the repository:

- **three.js** r185, MIT, © three.js authors: `web/vendor/three/` (`LICENSE`), with its addons as shipped. The addons also carry the
  Draco decoder and the Basis Universal transcoder (both Apache-2.0; the licence text is in a `LICENSE` file beside each), the
  meshoptimizer decoder (MIT, © Arseny Kapoulkine, per its header), and `ktx-parse` and `zstddec` (MIT upstream; the files carry no
  header). The page loads only the Draco decoder.
- **Georama** (font), SIL Open Font License 1.1, © 2020 The Georama Project Authors: `web/live3d/ui/fonts/`, licence text in `OFL.txt`.
- **Phosphor Icons** 2.1.1, fill weight, MIT, © 2023 Phosphor Icons: `web/live3d/ui/icons.svg`, licence text in `icons-LICENSE.txt`.
- **Roboto Serif** (font), SIL Open Font License 1.1: `web/vendor/fonts/roboto-serif/`, licence text in `OFL.txt`. Used only in SubQ's lockup.
- **SubQ** Savant and Snap are used through SubQ's API; "SubQ", "Savant" and "Snap" belong to SubQ. SubQ's symbol
  (`web/vendor/subq/symbol-color.svg`) is SubQ's own mark, shown unchanged beside its name to say whose models these are; it is
  not covered by this repository's licence, all rights in it remain with SubQ, and its use here does not imply SubQ's endorsement.
