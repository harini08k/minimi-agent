# DESIGN

**Goal:** answer fast, get things right, remember what was asked and when, with one tool (`web_search`). The hard part is not search, it is **time**: *"Last Tuesday I asked about Postgres hosting. Has pricing changed since?"* needs the right day, the old answer as a baseline, a search for what is newer, and an honest comparison.

## How it works

```
message ─► resolve dates in code (chrono, user's tz) ─► rebuild <clock><memory> from the turn log
        ─► LLM (static prompt cached, streams) ─► web_search ×N in parallel (≤6 per step, ≤4 steps)
        ─► check every [n] against what was retrieved ─► stream answer, append turn to JSONL
```

- **Memory is code, not a second tool.** Every turn (time, question, answer, queries, cited sources with dates) goes to `data/turns.jsonl`. Each request rebuilds a context block: last 4 turns whole, full records of turns matched by a date phrase or rare-word overlap, and a day index of older questions. "What did I ask on 3 Nov?" needs no search.
- **Dates are resolved in code.** Models are unreliable at "last Tuesday". A bare weekday yields the latest occurrence and the one before, and the answer states which it assumed. A day with no record is passed as "0 turns", so the agent says so instead of inventing one.
- **"Changed since?" protocol.** Baseline date from memory, then per item a search restricted to the vendor's domain plus one combined news search filtered `after=<baseline>`, in the same step so they run in parallel. Each item is reported *Changed / No change found / Could not verify*, never a flat "nothing changed".
- **Stale answers are blocked in code.** Questions about change or current state must search (`intent.ts`). Found in testing: the model copied its own previous reply from history instead of searching. A prompt rule did not fix it. Forcing `tool_choice` did on Haiku but Sonnet 5.5 rejects it, so the loop also nudges the model if it skips the search.
- **Correctness guards:** sources numbered in call order; dangling `[n]` stripped, the rest renumbered; results fenced as untrusted text; a failed or slow (4.5 s budget) search reaches the model as an error, so it says "could not verify"; truncation is flagged.
- **Speed:** streaming, parallel searches, cached static prompt, Tavily `basic` with short snippets, de-duplicating cache, thinking off, per-turn timing and token trace in the UI header.

## Rejected

| Option | Why not |
|---|---|
| LangChain / AI SDK | The loop is ~100 lines; owning it controls parallelism, numbering, streaming. |
| Built-in server-side search | No date filter, domain restriction or cache, and dates are the point. |
| Vector DB for memory | A call per turn for one person's question log. Dates plus keywords cover real queries; add it if logs grow. |
| SQLite | Append-only JSONL: no native deps, crash-safe, `cat`-able. |
| Recall tool / planner pass | Breaks the one-tool brief and adds a sequential model call per turn. |
| Model does date math | Wrong often enough to matter. |

## Measured

`npm run eval` runs 10 behaviour cases on the real model and search: searches when it should and not when it shouldn't, real citations, correct day, no refusal on repeats, time limits.

| Case (Haiku 5.5, 3 runs each, 30/30 passed) | First token | Total | Searches |
|---|---|---|---|
| Memory only, arithmetic | 0.8 s | 1.0 s | 0 |
| One current fact | 2.3 to 3.4 s | 3.0 to 3.9 s | 2 |
| "Last Tuesday… changed since?" | 3.2 s | 5.1 s | 3 |
| 5 items "changed since?" | 6.3 s | 8.1 s | 6 |

**Default is Haiku 5.5.** One Sonnet 5.5 pass met the same behaviour checks except my 12 s limit on two cases: 5 to 8 s for one fact, 15 to 17 s on the hardest, about 20 times the cost per turn. Its answers were sometimes more careful (it noticed an earlier reply had no prices to compare against). The eval does not grade factual accuracy, so I chose on speed and cost. `MODEL` switches it. Moving the primary-source search into the first step cut a current-fact answer from 6.0 s to 3.8 s.

## Limits
Trusts Tavily's `published_date`. Snippets, not full pages, so vendor pricing pages often do not surface and the agent says so. **Citations are checked to exist, not to support the sentence they sit on:** I saw a multi-vendor table cite a page titled for a different product, so the numbers are real sources but attribution can be loose. The eval checks behaviour, not factual correctness. Recall is lexical. One process, no auth.

## With another week
1. **Judge-graded eval** over recorded search fixtures, for correctness as well as behaviour.
2. **Claim ledger** (`entity, attribute, value, source, as-of`) so "still correct today?" diffs facts, not prose.
3. **Page extract** for pricing pages inside the same tool, only when snippets disagree.
4. Model routing, a speculative first search, embeddings fallback for recall, SQLite and auth.

## Run it
`cp .env.example .env`, add the two keys, `npm install && npm run dev`. `npm run seed -- demo` then open `/?s=demo`. `npm test` needs no keys.
