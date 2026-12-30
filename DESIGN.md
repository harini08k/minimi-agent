# DESIGN

**Goal:** answer fast, get things right, remember what was asked and when, with one tool (`web_search`). The hard part is not search, it is **time**: *"Last Tuesday I asked about Postgres hosting. Has pricing changed since?"* needs the right day, the old answer as a baseline, a search for what is newer than that baseline, and an honest comparison.

## How it works

```
message ─► resolve dates in code (chrono, user's tz) ─► rebuild <clock><memory> from the turn log
        ─► LLM (static prompt cached, streams) ─► web_search ×N in parallel (≤6 per step, ≤4 steps)
        ─► check every [n] against what was really retrieved ─► stream answer, append turn to JSONL
```

- **Memory is code, not a second tool.** Every turn (time, tz, question, answer, queries, cited sources with dates) is appended to `data/turns.jsonl`. Each request rebuilds a context block: the last 4 turns whole, the full record of any turn matched by a date phrase or by rare-word overlap, and a day-indexed list of older questions. "What did I ask on 3 Nov?" costs one short model call and no search.
- **Dates are resolved in code.** Models are unreliable at "last Tuesday". A bare weekday yields the latest occurrence and the one before it, and the answer states which it assumed. A day with no record is passed as "0 turns", so the agent says it has no record instead of inventing one.
- **"Changed since?" protocol.** Baseline date from memory, then per item: a primary-source search (restricted to the vendor's domain, up to 3 `domains`) and one combined news search filtered `after=<baseline>`, issued in the same step so they run in parallel. Each item is reported *Changed / No change found / Could not verify*. It never claims "nothing changed", only "nothing newer found".
- **Repeats cannot reuse stale evidence.** A question about change or current state (`intent.ts`) forces the first step to call the search tool. Found in testing: the model copied its own previous answer from history instead of searching. A prompt rule did not fix it; a code guard did.
- **Correctness guards:** sources are numbered in tool-call order, dangling `[n]` are stripped and the rest renumbered 1..n; results are fenced as untrusted text; a failed or slow search (4.5 s budget) reaches the model as an error, so it says "could not verify"; English-language filter with fallback; truncation at `max_tokens` is flagged, not hidden.
- **Speed:** streaming; parallel searches; Tavily `basic`, 5 results, short snippets (shorter when a step fans out); in-flight de-duplicating cache (failures never cached); extended thinking off; per-turn timing and token trace shown in the UI header.

## Rejected

| Option | Why not |
|---|---|
| LangChain / AI SDK | The loop is ~100 lines; owning it gives control of parallelism, numbering and streaming. |
| Built-in server-side search | No date filter, domain restriction or cache, and dates are the point. |
| Vector DB for memory | An extra call per turn for one person's question log. Dates plus keyword overlap cover real queries. First thing to add if logs grow. |
| SQLite | Append-only JSONL: no native deps, crash-safe, a reviewer can `cat` it. |
| Recall as a second tool / planner pass | Breaks the one-tool brief and adds a sequential model call to every turn. |
| Letting the model do date math | Wrong often enough to matter. |

## Measured

`npm run eval -- --runs 3` runs 10 behaviour cases against the real model and search: searches when it should (and not when it shouldn't), real citations, correct day, no refusals on repeats, time limits. Haiku 5.5, 30 runs, 30 passed, about $0.03.

| Case | Median first token | Median total | Searches |
|---|---|---|---|
| Memory only / arithmetic | 0.8 s | 1.0 s | 0 |
| One current fact | 2.3 to 3.4 s | 3.0 to 3.9 s | 2 |
| "Last Tuesday… changed since?" | 3.2 s | 5.1 s | 3 |
| 5 items "changed since?" | 6.3 s | 8.1 s | 6 |

Adding the primary-source search to a current-fact question cost 2 s (two sequential rounds); issuing it in the first step got it back (6.0 s to 3.8 s). MODEL_LINE

## Limits
Trusts Tavily's `published_date`. Snippets, not full pages, so vendor pricing pages often do not surface and the agent says so. Recall is lexical. The eval checks behaviour with patterns, not factual correctness. One process, no auth.

## With another week
1. **Judge-graded eval** against recorded search fixtures, for correctness as well as behaviour; p95 latency.
2. **Claim ledger** (`entity, attribute, value, source, as-of`) so "still correct today?" diffs structured facts, not prose.
3. **Page extract** for pricing pages inside the same tool, only when snippets disagree.
4. Model routing, a speculative first search while the model starts, embeddings fallback for recall, SQLite and auth.

## Run it
`cp .env.example .env`, fill the two keys, `npm install && npm run dev`. `npm run seed -- demo` then open `/?s=demo`. `npm test` needs no keys.
