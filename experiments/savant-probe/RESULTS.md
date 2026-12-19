# Savant probe, 18 Dec 2026

`tools/savant_probe.py`, model `subq-savant-1.4`, reasoning effort `low`, Chat Completions with a strict JSON schema.

The diary is synthetic: one compact JSON line per 10-minute tick (about 430 tokens each). Three needles sit near the start, the middle and the end.

| Prompt tokens | Cached | Output tokens | Seconds | JSON valid | Needles found |
| ---: | ---: | ---: | ---: | --- | --- |
| 5,419 | 0 | 4,273 | 56.8 | yes | 3/3 |
| 95,038 | 0 | 3,740 | 48.7 | yes | 3/3 |
| 474,864 | 0 | 2,079 | 56.3 | yes | 3/3 |
| 950,391 | 0 | 2,591 | 72.4 | yes | 3/3 |
| 1,901,867 | 1,901,824 | 1,195 | 26.6 | yes | 3/3 |
| 2,853,002 | 0 | 3,138 | 105.6 | yes | 3/3 |

Notes:

- **Latency is mostly reasoning.** Even a 5K prompt takes about a minute at `low` effort. Uncached prompt size adds roughly 50 s between 5K and 2.85M tokens.
- **Prefix caching is large.**
  - The first 2M attempt dropped the connection (`RemoteDisconnected`) but was cached.
  - The identical retry came back in 27 s, with 1.9M tokens served from cache.
  - An append-only diary keeps the prefix stable, so each tick should hit the cache.
  - Design rule: put the system prompt, the documents and the diary first; append each new tick at the end; never rewrite earlier text.
- **Rate limits.**
  - Concurrent requests can come back as 429, so the client retries every 15 s.
  - Concurrent input tokens are limited too, so the largest calls run one at a time.
- **Decision quality is not measured here.** The headlines in the synthetic diary are random, so the business/headline pairings in the answers are not meaningful. Real business cards will fix that.
