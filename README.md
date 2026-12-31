# minimi: a web-search chat agent that remembers what you asked and when

A chat agent with exactly one tool, web search. It answers fast, cites its sources, and keeps a log of every question so it can answer things like *"Last Tuesday I asked about Postgres hosting. Has any pricing changed since?"* by working out which day that was, recalling what it said, and searching for what is newer.

**Architecture, trade-offs and measurements: [DESIGN.md](./DESIGN.md).**

## Quick start

Needs Node 20.3 or newer and two API keys.

```bash
cp .env.example .env      # then fill in the two keys below
npm install
npm run dev               # http://localhost:3000
```

| Key | Where to get it | Cost |
|---|---|---|
| `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) (needs a few dollars of credit) | roughly 0.1 to 0.2 cents per question on the default model |
| `TAVILY_API_KEY` | [app.tavily.com](https://app.tavily.com) | free tier, 1,000 searches a month, no card |

Windows: use `copy .env.example .env` instead of `cp`.

## Try the three example questions

Those questions refer to earlier conversation, and a fresh install has none. Seed it (dates are relative to today), then open the demo session:

```bash
npm run seed -- demo      # a Postgres question last Tuesday, a 5-CRM shortlist on Monday
```

Open `http://localhost:3000/?s=demo` and ask:

- *On Monday we shortlisted 5 CRM tools. Has any of them changed pricing since?*
- *Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?*
- *What did I ask you on 3 November? Is your answer still correct today?*

Without seeded history the agent says it has no record instead of inventing one. The header of the page shows time to first word, total time, the split between model and search, and tokens used.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Server with auto-reload |
| `npm test` | 25 unit tests with a fake model and fake search, no keys needed |
| `npm run typecheck` | TypeScript check |
| `npm run seed -- <session>` | Writes the demo history |
| `npm run eval` | 10 end-to-end behaviour checks against the real model and search (about 1 cent on the default model). `-- --runs 3` repeats each case |

## Configuration (all optional)

| Variable | Default | Purpose |
|---|---|---|
| `MODEL` | `claude-haiku-5-5` | Fastest and cheapest. `claude-sonnet-5-5` works too (about 2 to 3 times slower, about 20 times the cost) |
| `PORT` | `3000` | Server port |
| `DATA_DIR` | `./data` | Where the memory log `turns.jsonl` is kept |
| `SEARCH_BUDGET_MS` | `4500` | Time limit for one search; a slower one is reported as "could not verify" |
| `ALLOW_TIME_TRAVEL` | `0` | `1` lets a request pass a fake "now", to test "last Tuesday" on other days |
| `THINKING` | off | `adaptive` lets the model reason before answering (slower) |

## Where things are

| Path | Role |
|---|---|
| `src/agent.ts` | The agent loop: model call, parallel searches, citation check, memory write |
| `src/time.ts` | Date resolution in code (`last Tuesday`, `on 3 November`) in the user's timezone |
| `src/recall.ts`, `src/store.ts` | The turn log and how memory is rebuilt for each request |
| `src/search.ts` | The one tool: Tavily search, cache, source numbering |
| `src/intent.ts` | Forces a search for "what changed / still true" questions |
| `src/prompt.ts` | System prompt and tool definition |
| `src/cite.ts` | Strips citations the search never returned |
| `src/server.ts`, `public/index.html` | Express server (streaming) and the chat page |
| `scripts/` | `seed.ts` and `eval.ts` |

## API

`POST /api/chat` with `{ message, sessionId, tz }` streams Server-Sent Events: `searching`, `delta`, `reset`, `final`, `done`, `error`. `GET /api/history?sessionId=…` returns a session's turns.

Memory lives in `data/turns.jsonl` on your machine and is not committed. Delete it to start over.
