import "./load-env.ts";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTurn, type AgentDeps } from "./agent.ts";
import { AnthropicLLM } from "./llm.ts";
import { CachedSearch, TavilySearch } from "./search.ts";
import { TurnStore } from "./store.ts";
import { isValidTz } from "./time.ts";
import type { AgentEvent } from "./types.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const need = (k: string) => {
  const v = process.env[k];
  if (!v) {
    console.error(`\nMissing ${k}. Copy .env.example to .env and fill it in.\n`);
    process.exit(1);
  }
  return v;
};

const deps: AgentDeps = {
  llm: new AnthropicLLM(need("ANTHROPIC_API_KEY"), process.env.MODEL || "claude-haiku-5-5"),
  search: new CachedSearch(new TavilySearch(need("TAVILY_API_KEY"), 8000, Number(process.env.SEARCH_BUDGET_MS) || 4500)),
  store: new TurnStore(path.join(process.env.DATA_DIR || path.join(root, "data"), "turns.jsonl")),
};
const timeTravel = process.env.ALLOW_TIME_TRAVEL === "1";

// One turn at a time per session, so memory is always written in order.
const locks = new Map<string, Promise<unknown>>();
const serialize = <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, next);
  next.finally(() => locks.get(key) === next && locks.delete(key)).catch(() => {});
  return next;
};

const app = express();
app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(root, "public")));
app.get("/vendor/marked.js", (_q, r) => r.sendFile(path.join(root, "node_modules/marked/lib/marked.umd.js")));

const okSession = (s: unknown): s is string => typeof s === "string" && /^[\w-]{1,64}$/.test(s);

app.get("/api/history", (req, res) => {
  const s = req.query.sessionId;
  if (!okSession(s)) return res.status(400).json({ error: "bad sessionId" });
  res.json(deps.store.list(s).map((t) => ({ id: t.id, at: t.at, user: t.user, answer: t.answer, sources: t.sources })));
});

app.post("/api/chat", async (req, res) => {
  const { message, sessionId, tz, now } = req.body ?? {};
  if (typeof message !== "string" || !message.trim() || message.length > 4000) return res.status(400).json({ error: "message required (max 4000 chars)" });
  if (!okSession(sessionId)) return res.status(400).json({ error: "bad sessionId" });
  const zone = isValidTz(tz) ? tz : "UTC";
  const nowISO = timeTravel && typeof now === "string" && !isNaN(Date.parse(now)) ? new Date(now).toISOString() : new Date().toISOString();

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  const send = (e: AgentEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const ac = new AbortController();
  res.on("close", () => !res.writableEnded && ac.abort());

  try {
    await serialize(sessionId, () => runTurn(deps, { sessionId, message: message.trim(), tz: zone, nowISO }, (e) => { if (e.type === "done") console.log(`turn ${e.ms}ms (first token ${e.firstTokenMs}ms): ` + e.trace.map((t) => `${t.kind} ${t.ms}`).join(" + ") + ` | tokens in ${e.tokens.in} out ${e.tokens.out}${e.truncated ? " | TRUNCATED" : ""}`); send(e); }, ac.signal));
  } catch (e) {
    if (!ac.signal.aborted) {
      console.error("turn failed:", e);
      send({ type: "error", message: "Something went wrong while answering. Your message was not saved; please try again." });
    }
  }
  res.end();
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`minimi agent → http://localhost:${port}  (model: ${process.env.MODEL || "claude-haiku-5-5"})`));
