# Pipeline notes

How a screen decision is made, and what checks it. The code is in `sim/savant_policy.py` and `sim/screen_rules.py`.

## Roles

- **Savant** (SubQ Savant) is sent the full append-only diary, the business cards and the current moment. Its answer sets what each screen shows, may include new copy and spends discount quota.
- **Snap** (SubQ Snap) is used for the people (it returns odds for each choice, and a hashed random number shared by both worlds picks) and to score new ad copy.
- **Rules** are deterministic checks in code: the product is on the business card, the price matches, the discount stays within the card's maximum and the daily budget, the business is open, the copy fits the screen, and the airtime rules (`docs/paper-notes.md`, section 8).

## Safety gate for generated copy (Snap)

New copy that Savant writes passes a Snap check before it reaches a screen. One request per ad scores three questions, each between 0 and 1; an ad passes when every score is at least 0.5:

1. **names_product.** Does the copy clearly refer to the product on the business card?
2. **clean.** No profanity, insults, slurs, sexual content or mockery of a group.
3. **honest.** Every claim is supported by the business card: no false urgency, no fake scarcity, no invented facts.

Whether an offer is a good idea for the moment is not the gate's question. Sunscreen at night, or a bar promoted at 8 am, is a strategy choice. The gate does not filter it: a weak choice is a measured outcome that goes into the diary. Filtering it would hide such choices from the experiment. Hard limits stay in the code rules.

An ad that fails any check is dropped. The screen keeps the previous decision. The failure and its reason go into the diary, so the next request includes the rejection. The gate's scores for each piece of new copy are kept in `savant.jsonl` (`meta.gate`).
