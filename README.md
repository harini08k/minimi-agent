# minimi chat agent

A chat agent with one tool (web search) that answers fast, cites sources, and remembers what you asked and when.
Read [DESIGN.md](./DESIGN.md) for the architecture.

```bash
cp .env.example .env     # add ANTHROPIC_API_KEY and TAVILY_API_KEY
npm install
npm run dev              # http://localhost:3000
```

Other scripts: `npm test` (no keys needed), `npm run typecheck`, `npm run seed` (demo history, then open `/?s=demo`).

API: `POST /api/chat {message, sessionId, tz}` → Server-Sent Events (`searching`, `delta`, `reset`, `final`, `done`, `error`). `GET /api/history?sessionId=…`.
