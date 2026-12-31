<div align="center">

# 🔎 Web-Search Chat Agent

### One tool. Real sources. A memory for **what you asked and when.**

<img src="docs/screenshots/current-fact.png" alt="Current-fact answer with live search, numbered citations and a timing header" width="900">

**[📐 Architecture & trade-offs → DESIGN.md](./DESIGN.md)**

</div>

---

## What it does

Ask it things that depend on **time**:

> *"Last Tuesday I asked you about Postgres hosting. Has any pricing changed since?"*

It works out **which day** that was, recalls **what it said then**, searches for what is **newer than that**, and reports each item as **Changed / No change found / Could not verify**.

- ⚡ **Fast.** Streams the answer, runs searches in parallel. About 1 s for memory-only questions, about 4 s for a current fact.
- 🎯 **Honest.** Every claim carries a numbered source with its publish date. It says *could not verify* instead of guessing.
- 🧠 **Remembers.** Every turn is logged. Dates like "last Tuesday" or "3 November" are resolved in code, not by the model.
- 🔒 **One tool.** Web search is the only tool, and memory is rebuilt in code, so there is no second tool.

## See it in action

**Changed since?** Five tools, one verdict per tool, sources below:

<img src="docs/screenshots/changed-since.png" alt="Changed-since answer: headline, per-tool table with status and evidence" width="900">

**Memory.** Recalls the exact question and time, no search, under 2 seconds:

<img src="docs/screenshots/memory-recall.png" alt="Recall of an earlier question with its timestamp" width="900">

## Quick start

You need **Node 20.3 or newer** (`node -v` to check) and two API keys (below).

```bash
git clone <this-repo-url>     # the green "Code" button on the GitHub page
cd <repo-folder>

cp .env.example .env      # Windows: copy .env.example .env
#                           open .env and paste the two keys

npm install
npm run dev
```

The terminal prints the address and the model in use (`http://localhost:3000 (model: claude-haiku-5-5)`). Open **http://localhost:3000** and ask anything.

| 🔑 Key | Get it at | 💸 Cost |
|---|---|---|
| `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) (needs a few dollars of credit) | about 0.1 to 0.2 cents per question on the default model |
| `TAVILY_API_KEY` | [app.tavily.com](https://app.tavily.com) | free tier: 1,000 searches a month, no card |

<details>
<summary>🩺 Something not working?</summary>

| You see | Fix |
|---|---|
| `Missing ANTHROPIC_API_KEY` (or `TAVILY_API_KEY`) | `.env` is missing or the key is empty. Copy `.env.example` to `.env` and paste the keys after the `=` |
| `401` / authentication error in the chat | A key is wrong or has no credit left |
| `EADDRINUSE` | Port 3000 is taken. Set `PORT=3001` in `.env` |
| Errors right after `npm install` | Check `node -v` is 20.3 or newer |

No keys yet? `npm test` runs 25 tests with a fake model and fake search and needs none.

</details>

## Try the example questions

Those questions refer to earlier conversation, and a fresh install has none. **Seed it** (dates are relative to today), then open the demo session:

```bash
npm run seed -- demo      # a Postgres question last Tuesday, a 5-CRM shortlist on Monday
```

Open **`http://localhost:3000/?s=demo`** and ask:

1. *On Monday we shortlisted 5 CRM tools. Has any of them changed pricing since?*
2. *Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?*
3. *What did I ask you on 3 November? Is your answer still correct today?*

Without seeded history the agent says it has **no record** rather than inventing one. The page header shows time to first word, total time, the model/search split, and tokens used.

## How it works

```mermaid
flowchart LR
  A[Your message] --> B[Resolve dates in code]
  B --> C[Rebuild memory from the turn log]
  C --> D[Model]
  D -->|needs facts| E[web_search x N in parallel]
  E --> D
  D --> F[Check every citation]
  F --> G[Stream answer and save the turn]
```

| Idea | In one line |
|---|---|
| 🕒 **Time in code** | `chrono-node` resolves "last Tuesday" in your timezone; the model never does date math |
| 🧠 **Memory in code** | An append-only log, rebuilt into the prompt each request (recent turns, date matches, topic matches) |
| 🔁 **Never answer from stale history** | A change / "still true?" question **must** search, even when asked twice |
| 🧾 **Checked citations** | A `[n]` the search never returned is stripped before you see it |

The full reasoning, what was rejected, measurements and what comes next are in **[DESIGN.md](./DESIGN.md)**.

## Project structure

```
.
├── src/
│   ├── agent.ts        # the loop: model call → parallel searches → citation check → save turn
│   ├── time.ts         # date resolution in the user's timezone ("last Tuesday", "3 November")
│   ├── recall.ts       # rebuilds the <clock> and <memory> context for each request
│   ├── store.ts        # append-only JSONL turn log
│   ├── search.ts       # the one tool: Tavily search, cache, source numbering
│   ├── intent.ts       # forces a search for "what changed / still true?" questions
│   ├── prompt.ts       # system prompt and the tool definition
│   ├── cite.ts         # strips citations that were never retrieved
│   ├── llm.ts          # Anthropic adapter (streaming, prompt caching, fallbacks)
│   ├── server.ts       # Express + Server-Sent Events
│   ├── env.ts          # .env parsing (works on every supported Node version)
│   └── load-env.ts
├── public/index.html   # chat UI with a timing and token header
├── scripts/
│   ├── seed.ts         # demo history relative to today
│   └── eval.ts         # 10 end-to-end behaviour checks
├── test/agent.test.ts  # 25 tests with a fake model and fake search
├── docs/screenshots/   # images used in this README
├── data/               # turns.jsonl lives here (gitignored)
├── DESIGN.md           # architecture, trade-offs, measurements
└── .env.example        # every key and option
```

## Measured

`npm run eval -- --runs 3` on the default model: **30 / 30 checks passed.**

| Question type | First word | Total | Searches |
|---|---|---|---|
| Memory only, arithmetic | 0.8 s | 1.0 s | 0 |
| One current fact | 2.3 to 3.4 s | 3.0 to 3.9 s | 2 |
| "Last Tuesday… changed since?" | 3.2 s | 5.1 s | 3 |
| Five items, "changed since?" | 6.3 s | 8.1 s | 6 |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Server with auto-reload |
| `npm test` | 25 unit tests, **no keys needed** |
| `npm run typecheck` | TypeScript check |
| `npm run seed -- <session>` | Writes the demo history |
| `npm run eval` | End-to-end checks against the real model and search (about 1 cent on the default model). `-- --runs 3` repeats each case |

## Configuration

All optional. See `.env.example`.

| Variable | Default | Purpose |
|---|---|---|
| `MODEL` | `claude-haiku-5-5` | Fastest and cheapest. `claude-sonnet-5-5` works too (about 2 to 3 times slower, about 20 times the cost) |
| `PORT` | `3000` | Server port |
| `DATA_DIR` | `./data` | Where the memory log is kept |
| `SEARCH_BUDGET_MS` | `4500` | Time limit for one search; a slower one is reported as *could not verify* |
| `ALLOW_TIME_TRAVEL` | `0` | `1` lets a request pass a fake "now", to test "last Tuesday" on other days |
| `THINKING` | off | `adaptive` lets the model reason before answering (slower) |

## API

`POST /api/chat` with `{ message, sessionId, tz }` streams Server-Sent Events: `searching`, `delta`, `reset`, `final`, `done`, `error`.
`GET /api/history?sessionId=…` returns a session's turns.

Memory stays on your machine in `data/turns.jsonl` and is never committed. Delete it to start over.
