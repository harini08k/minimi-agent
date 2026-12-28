# DESIGN

**Goal:** answer fast, get things right, and remember what was asked and when, using one tool (`web_search`).
The hard part is not search, it is **time**. Questions like *"Last Tuesday I asked about Postgres hosting. Has pricing changed since?"* need (a) the right day, (b) the old answer as a baseline, (c) a search for what changed after that baseline, (d) an honest comparison.

## How it works

```
user msg ──► resolve dates (chrono, in code, user's tz)
         ──► recall from the turn log: date match + IDF topic match + 14-day calendar
         ──► [system prompt: static, cached] + [<clock><memory> + message] ──► LLM (streams)
                                         ▲                                      │ tool_use×N
                       numbered results ─┴── web_search ×N in parallel ◄────────┘  (≤3 rounds, last forced)
         ──► reconcile [n] citations against what was really retrieved ──► stream + persist turn (JSONL)
```

- **Agent loop** (`agent.ts`, ~80 lines, no framework): raw Anthropic SDK with streaming. Tokens reach the browser as they are generated. The model can emit several `web_search` calls in one step; they run concurrently. Search is bounded (3 tool rounds, 8 searches); the last round is forced to answer, so a turn can't spin.
- **Memory is deterministic, not a tool.** The brief says one tool, so recall can't be a second tool. Every turn (time, tz, question, answer, queries, cited sources with publish and retrieval dates) is appended to `data/turns.jsonl`. Each request rebuilds a context block in code: the last 6 turns verbatim, the full record of any turn matching a date phrase or topic, and a compact day-indexed list of older questions. "What did I ask on 3 Nov?" is answered with zero search and zero extra LLM calls.
- **Time is resolved in code** (`time.ts`). LLMs are unreliable at "last Tuesday". chrono-node resolves phrases in the user's timezone; a bare weekday yields the latest occurrence *and* the one before (it is genuinely ambiguous) and the prompt tells the model to state which one it assumed. Unknown day → context says "0 recorded turns", so the model says it has no record rather than inventing one. Future dates are not treated as recall.
- **"Changed since?" protocol** (in the system prompt): baseline date from memory → search each item with `after=<baseline>` (Tavily `start_date`) plus once for current official state → per item *Changed / No change found / Could not verify*; never claim "nothing changed", only "nothing newer in sources up to <date>"; correct the earlier answer if it was wrong.
- **Correctness guards:** sources are numbered in tool-call order (deterministic), every `[n]` is checked against real retrieved sources and dangling ones are stripped before display and storage; search text is fenced as untrusted (prompt-injection); search errors are returned to the model as errors so it says "couldn't verify"; tool inputs are validated (e.g. a future `after` is dropped).
- **Speed:** streaming; static system prompt + tools are prompt-cached while the dynamic context lives in the user message; parallel searches; Tavily `basic` depth, 5 results, 600-char snippets (small prompts); in-flight de-duplicating TTL cache (5 min for news/recent, 30 min otherwise, failures never cached); 8 s timeout + one retry; no chit-chat/memory search; no extended thinking by default. `MODEL=claude-haiku-5-5` is a one-line swap for lower latency.

## Why this way / rejected alternatives

| Considered | Decision |
|---|---|
| LangChain / Vercel AI SDK / agent framework | Rejected. The loop is small, and owning it gives control over parallel execution, citation numbering, event streaming and the memory block. Fewer moving parts to explain. |
| Anthropic's built-in server-side web search | Rejected. Convenient, but no `after`/recency control, no result cache, no control over snippet size or numbering, and the dates are what this task is about. |
| Vector DB / embeddings for memory | Rejected. Adds an API call (latency, cost) per turn for a log of a single person's questions. Date resolution + IDF keyword overlap covers the real queries ("on 3 Nov", "Postgres hosting"). First thing I'd add *if* logs get large. |
| SQLite / Postgres store | Rejected for now. Append-only JSONL: crash-safe, zero native deps, `npm install` just works, a reviewer can `cat` it. |
| A second "recall" tool | Violates one-tool brief and costs a model round-trip. |
| LLM router / planner pass before answering | Rejected: +1 sequential call on every turn. The single model already decides search vs. no search in the same call that streams the answer. |
| Letting the model do date math | Rejected, see above. |

## Known limits
- Fully trusts Tavily's `published_date`; some pages have none. Shown as "date unknown" and the prompt hedges.
- Search snippets, not full pages: good for prices/announcements, thin for deep technical detail.
- Recall is lexical; a paraphrase with no shared rare words and no date will miss (the 14-day index still lists older questions).
- One user thread per `sessionId`, no auth, single process (per-session lock is in-memory).

## With another week
1. **Eval harness**: a fixed set of "has X changed since" cases against recorded search fixtures; track correctness, citation validity, p50/p95 first-token and total latency; use it to choose Sonnet vs Haiku and tune the prompt.
2. **Claim ledger**: store extracted claims (`entity, attribute, value, source, as-of`) per answer so "still correct today?" diffs structured facts instead of re-reading prose.
3. **Targeted page fetch for primary sources** (pricing pages) inside the same `web_search` tool (`depth: "advanced"` / extract), only when snippets disagree.
4. Smarter model routing (Haiku for memory/chit-chat, Sonnet for synthesis), speculative first search while the model starts, embeddings fallback for recall, SQLite + auth, structured logs/traces.

## Try it
`cp .env.example .env` → fill `ANTHROPIC_API_KEY`, `TAVILY_API_KEY` → `npm install && npm run dev` → http://localhost:3000.
`npm run seed` then open `/?s=demo` to get a pre-filled history ("Monday we shortlisted 5 CRMs…", a Postgres question last Tuesday). Tests: `npm test` (fake LLM/search, no keys needed). With `ALLOW_TIME_TRAVEL=1` a request may pass `now` to simulate other days.
