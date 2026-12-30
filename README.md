# minimi chat agent

A chat agent with one tool (web search) that answers fast, cites sources, and remembers what you asked and when.
Read [DESIGN.md](./DESIGN.md) for the architecture.

```bash
cp .env.example .env     # add ANTHROPIC_API_KEY and TAVILY_API_KEY
npm install
npm run dev              # http://localhost:3000
```

Other scripts: `npm test` (no keys needed), `npm run typecheck`, `npm run seed -- demo` (demo history, then open `/?s=demo`), `npm run eval` (10 end-to-end behaviour checks against the real model and search; about 1 cent on the default model, see the header of `scripts/eval.ts`).

Default model is `claude-haiku-5-5` (fast, cheap); set `MODEL=claude-sonnet-5-5` in `.env` to switch.

API: `POST /api/chat {message, sessionId, tz}` → Server-Sent Events (`searching`, `delta`, `reset`, `final`, `done`, `error`). `GET /api/history?sessionId=…`.
