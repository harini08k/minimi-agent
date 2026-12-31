import { test } from "node:test";
import assert from "node:assert/strict";
import { resolvePastDays, localDay } from "../src/time.ts";
import { buildMessages } from "../src/recall.ts";
import { reconcileCitations } from "../src/cite.ts";
import { parseEnv } from "../src/env.ts";
import { needsFreshSearch } from "../src/intent.ts";
import { CachedSearch, normDate, parseSearchInput, SourceRegistry, TavilySearch } from "../src/search.ts";
import { runTurn } from "../src/agent.ts";
import { TurnStore } from "../src/store.ts";
import type { AgentEvent, LLM, LLMRequest, LLMResponse, SearchHit, SearchParams, SearchProvider, Turn } from "../src/types.ts";

const TZ = "Asia/Calcutta";
const NOW = "2026-11-11T14:22:00Z"; // Wed 11 Nov 2026, 19:52 IST

const turn = (id: string, at: string, user: string, answer = "ok"): Turn => ({ id, sessionId: "s", at, tz: TZ, user, answer, searches: [], sources: [] });

test("date phrases resolve in code, in the user's timezone", () => {
  const days = (s: string) => resolvePastDays(s, NOW, TZ).map((r) => r.day);
  assert.ok(days("What did I ask you on 3 November?").includes("2026-11-03"));
  assert.ok(days("last Tuesday I asked about Postgres").includes("2026-11-03") || days("last Tuesday I asked").includes("2026-11-10"));
  assert.ok(days("yesterday").includes("2026-11-10"));
  const mon = days("On Monday we shortlisted 5 CRM tools");
  assert.deepEqual(mon.slice(0, 2), ["2026-11-09", "2026-11-02"]); // latest Monday + the one before (ambiguity kept)
  assert.deepEqual(days("what will happen tomorrow"), []); // future is not recall
});

test("a late-evening local time lands on the right local day", () => {
  assert.equal(localDay("2026-11-02T20:00:00Z", TZ), "2026-11-03"); // 01:30 IST next day
});

test("date recall pulls old turns even when they are outside the verbatim window", () => {
  const turns: Turn[] = [turn("a", "2026-11-03T08:30:00Z", "Which managed Postgres host is cheapest for 50GB?", "Neon…")];
  for (let i = 0; i < 8; i++) turns.push(turn("f" + i, `2026-11-0${4 + (i % 5)}T10:0${i}:00Z`, `filler question number ${i} about gardening`));
  turns.sort((x, y) => x.at.localeCompare(y.at));
  const b = buildMessages(turns, "What did I ask you on 3 November?", NOW, TZ);
  assert.ok(b.recalled.some((t) => t.id === "a"));
  const last = b.messages.at(-1)!.content as string;
  assert.match(last, /Tue 3 Nov 2026/);
  assert.match(last, /Postgres/);
});

test("topic recall works without any date", () => {
  const turns: Turn[] = [turn("a", "2026-10-01T08:30:00Z", "Compare Postgres hosting pricing: Neon vs Supabase")];
  for (let i = 0; i < 8; i++) turns.push(turn("f" + i, `2026-10-1${i}T10:00:00Z`, `unrelated chat about marathon training plan ${i}`));
  const b = buildMessages(turns, "Has the Postgres hosting pricing changed?", NOW, TZ);
  assert.ok(b.recalled.some((t) => t.id === "a"));
});

test("last 4 turns are replayed whole; older ones come back in full through recall when re-asked", () => {
  const turns: Turn[] = [turn("pg", "2026-11-01T10:00:00Z", "Compare Postgres hosting pricing for a small SaaS", "Neon: " + "detail ".repeat(200))];
  for (let i = 1; i < 8; i++) turns.push(turn("t" + i, `2026-11-0${i + 1}T10:00:00Z`, `unrelated gardening question ${i}`, "A".repeat(1200)));
  const b = buildMessages(turns, "Has the Postgres hosting pricing changed?", NOW, TZ);
  const assistants = b.messages.filter((m) => m.role === "assistant").map((m) => (m.content as string).length);
  assert.deepEqual(assistants, [1200, 1200, 1200, 1200]); // whole, not clipped
  assert.ok(b.recalled.some((t) => t.id === "pg"));
  assert.match(b.messages.at(-1)!.content as string, /Neon: detail detail/); // full earlier answer is in front of the model
});

test("unknown day says so instead of inventing", () => {
  const b = buildMessages([], "What did I ask on 3 November?", NOW, TZ);
  assert.match(b.context, /0 recorded turn/);
});

test("citations: dangling markers are stripped, cited sources kept", () => {
  const reg = new SourceRegistry(NOW);
  reg.add({ title: "A", url: "https://a.com/x", content: "" });
  reg.add({ title: "B", url: "https://b.com/y", content: "" });
  const r = reconcileCitations("Price is $10 [1] and $20 [7].", reg.byId);
  assert.equal(r.answer, "Price is $10 [1] and $20.");
  assert.deepEqual(r.cited.map((s) => s.id), [1]);
});

test("citations are renumbered 1..n in order of first appearance (no gaps)", () => {
  const reg = new SourceRegistry(NOW);
  for (const [t, u] of [["A", "a"], ["B", "b"], ["C", "c"], ["D", "d"]]) reg.add({ title: t!, url: `https://${u}.com`, content: "" });
  const r = reconcileCitations("X [4] [2]. Y [4].", reg.byId);
  assert.equal(r.answer, "X [1] [2]. Y [1].");
  assert.deepEqual(r.cited.map((s) => [s.id, s.title]), [[1, "D"], [2, "B"]]);
});

test("published dates are normalised to YYYY-MM-DD", () => {
  assert.equal(normDate("Tue, 17 Nov 2026 14:00:00 GMT"), "2026-11-17");
  assert.equal(normDate("2026-11-03T08:00:00Z"), "2026-11-03");
  assert.equal(normDate("garbage"), undefined);
  assert.equal(normDate(null), undefined);
});

test("search input: future `after` dates are dropped; empty query rejected", () => {
  assert.deepEqual(parseSearchInput({ query: "x", after: "2030-01-01" }, "2026-11-11"), { query: "x" });
  assert.deepEqual(parseSearchInput({ query: "x", after: "2026-11-03", recency: "week" }, "2026-11-11"), { query: "x", after: "2026-11-03", recency: "week" });
  assert.ok("error" in parseSearchInput({ query: "  " }, "2026-11-11"));
});

test("domains: sanitised, capped at 3, junk dropped", () => {
  const p = parseSearchInput({ query: "x", domains: ["https://IR.Netflix.net/leadership", "bad domain", "about.netflix.com", 7, "a.com", "b.com"] }, "2026-11-11");
  assert.deepEqual(p, { query: "x", domains: ["ir.netflix.net", "about.netflix.com", "a.com"] });
  assert.deepEqual(parseSearchInput({ query: "x", domains: ["nope"] }, "2026-11-11"), { query: "x" });
});

test("Tavily request carries include_domains and the cache keys on them", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ results: [{ title: "t", url: "https://x.com/a", content: "c" }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const c = new CachedSearch(new TavilySearch("k"));
    await c.search({ query: "q", domains: ["ir.netflix.net"] });
    await c.search({ query: "q" });
    assert.equal(bodies.length, 2); // different cache keys
    assert.deepEqual(bodies[0]!.include_domains, ["ir.netflix.net"]);
    assert.equal(bodies[1]!.include_domains, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("language: defaults to English with strict filter, falls back to boost-only when that finds nothing", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    const results = b.filter_by_language ? [] : [{ title: "t", url: "https://x.com/a", content: "c" }];
    return new Response(JSON.stringify({ results }), { status: 200 });
  }) as typeof fetch;
  try {
    const hits = await new TavilySearch("k").search({ query: "q" });
    assert.equal(hits.length, 1);
    assert.equal(bodies.length, 2);
    assert.deepEqual([bodies[0]!.language, bodies[0]!.filter_by_language], ["en", true]);
    assert.deepEqual([bodies[1]!.language, bodies[1]!.filter_by_language], ["en", false]);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(parseSearchInput({ query: "x", language: "HI" }, "2026-11-11"), { query: "x", language: "hi" });
  assert.deepEqual(parseSearchInput({ query: "x", language: "english please" }, "2026-11-11"), { query: "x" });
});

test("cache de-duplicates in-flight identical queries and never caches failures", async () => {
  let calls = 0, fail = true;
  const inner: SearchProvider = { async search() { calls++; await new Promise((r) => setTimeout(r, 5)); if (fail) throw new Error("boom"); return []; } };
  const c = new CachedSearch(inner);
  await Promise.allSettled([c.search({ query: "Q" }), c.search({ query: "q" })]);
  assert.equal(calls, 1);
  fail = false;
  await c.search({ query: "q" });
  assert.equal(calls, 2); // failure was not cached
  await c.search({ query: "q" });
  assert.equal(calls, 2); // success was
});

test("agent loop: parallel searches, deterministic citation numbers, bad citations stripped, turn persisted", async () => {
  const seen: LLMRequest[] = [];
  let step = 0;
  const llm: LLM = {
    async stream(req, onText): Promise<LLMResponse> {
      seen.push(JSON.parse(JSON.stringify(req)));
      if (step++ === 0)
        return { stopReason: "tool_use", content: [
          { type: "tool_use", id: "t1", name: "web_search", input: { query: "HubSpot pricing", after: "2026-11-09" } },
          { type: "tool_use", id: "t2", name: "web_search", input: { query: "Pipedrive pricing" } },
        ] };
      const text = "HubSpot changed X [1]. Pipedrive unchanged [2]. Made-up [9].";
      onText(text);
      return { stopReason: "end_turn", content: [{ type: "text", text }] };
    },
  };
  const order: string[] = [];
  const search: SearchProvider = {
    async search(p: SearchParams): Promise<SearchHit[]> {
      order.push(p.query);
      await new Promise((r) => setTimeout(r, p.query.startsWith("HubSpot") ? 20 : 1)); // finishes second
      return [{ title: p.query, url: `https://ex.com/${encodeURIComponent(p.query)}`, content: "c" }];
    },
  };
  const store = new TurnStore(null);
  const events: AgentEvent[] = [];
  const t = await runTurn({ llm, search, store }, { sessionId: "s", message: "Any CRM pricing changes?", tz: TZ, nowISO: NOW }, (e) => events.push(e));

  assert.equal(order.length, 2);
  assert.equal(t.answer, "HubSpot changed X [1]. Pipedrive unchanged [2]. Made-up.");
  assert.deepEqual(t.sources.map((s) => [s.id, s.title]), [[1, "HubSpot pricing"], [2, "Pipedrive pricing"]]); // call order, not completion order
  assert.equal(t.searches[0]!.after, "2026-11-09");
  assert.equal(store.list("s").length, 1);
  assert.ok(events.some((e) => e.type === "reset"));
  const done = events.at(-1)!;
  assert.equal(done.type, "done");
  assert.deepEqual((done as { trace: Array<{ kind: string }> }).trace.map((t) => t.kind), ["llm", "search", "llm"]);
  // the model saw the clock block + the tool results
  assert.match(JSON.stringify(seen[0]!.messages), /Wed 11 Nov 2026, 19:52/);
  assert.match(JSON.stringify(seen[1]!.messages), /search_results/);
});

test("search failure is passed to the model as an error, not thrown", async () => {
  let step = 0;
  const llm: LLM = {
    async stream(req): Promise<LLMResponse> {
      if (step++ === 0) return { stopReason: "tool_use", content: [{ type: "tool_use", id: "t", name: "web_search", input: { query: "x" } }] };
      const last = req.messages.at(-1)!.content as Array<{ is_error?: boolean }>;
      assert.equal(last[0]!.is_error, true);
      return { stopReason: "end_turn", content: [{ type: "text", text: "I couldn't verify that." }] };
    },
  };
  const search: SearchProvider = { async search() { throw new Error("down"); } };
  const t = await runTurn({ llm, search, store: new TurnStore(null) }, { sessionId: "s", message: "q", tz: TZ, nowISO: NOW }, () => {});
  assert.equal(t.answer, "I couldn't verify that.");
});

test("at most 6 searches per step; extra tool calls get an error result instead of running", async () => {
  let step = 0;
  let seenResults: Array<{ is_error?: boolean; content: string }> = [];
  const llm: LLM = {
    async stream(req): Promise<LLMResponse> {
      if (step++ === 0)
        return { stopReason: "tool_use", content: Array.from({ length: 9 }, (_, i) => ({ type: "tool_use" as const, id: "t" + i, name: "web_search", input: { query: "q" + i } })) };
      seenResults = req.messages.at(-1)!.content as typeof seenResults;
      return { stopReason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input: 100, output: 10, cacheRead: 0 } };
    },
  };
  let calls = 0;
  const search: SearchProvider = { async search() { calls++; return []; } };
  await runTurn({ llm, search, store: new TurnStore(null) }, { sessionId: "s", message: "compare nine", tz: TZ, nowISO: NOW }, () => {});
  assert.equal(calls, 6);
  assert.equal(seenResults.length, 9); // every tool_use still gets a tool_result
  assert.equal(seenResults.filter((r) => r.is_error).length, 3);
});

test("a cut-off answer is flagged, and tokens are summed", async () => {
  const llm: LLM = {
    async stream(_r, onText): Promise<LLMResponse> {
      onText("Half an ans");
      return { stopReason: "max_tokens", content: [{ type: "text", text: "Half an ans" }], usage: { input: 500, output: 2048, cacheRead: 100 } };
    },
  };
  const events: AgentEvent[] = [];
  const t = await runTurn({ llm, search: { async search() { return []; } }, store: new TurnStore(null) }, { sessionId: "s", message: "q", tz: TZ, nowISO: NOW }, (e) => events.push(e));
  assert.match(t.answer, /cut off/);
  const done = events.at(-1) as Extract<AgentEvent, { type: "done" }>;
  assert.deepEqual(done.tokens, { in: 600, out: 2048 });
  assert.equal(done.truncated, true);
});

test("first-token time ignores pre-search chatter that gets discarded", async () => {
  let step = 0;
  const llm: LLM = {
    async stream(_r, onText): Promise<LLMResponse> {
      if (step++ === 0) {
        onText("Let me search…");
        return { stopReason: "tool_use", content: [{ type: "tool_use", id: "t", name: "web_search", input: { query: "q" } }] };
      }
      await new Promise((r) => setTimeout(r, 30));
      onText("Answer");
      return { stopReason: "end_turn", content: [{ type: "text", text: "Answer" }] };
    },
  };
  const search: SearchProvider = { async search() { await new Promise((r) => setTimeout(r, 30)); return []; } };
  const events: AgentEvent[] = [];
  await runTurn({ llm, search, store: new TurnStore(null) }, { sessionId: "s", message: "q", tz: TZ, nowISO: NOW }, (e) => events.push(e));
  const done = events.at(-1) as Extract<AgentEvent, { type: "done" }>;
  assert.ok(done.firstTokenMs! >= 55, `firstTokenMs was ${done.firstTokenMs}`);
});

test("store picks up turns written by another process (e.g. the seed script) without a restart", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minimi-"));
  const file = path.join(dir, "turns.jsonl");
  const store = new TurnStore(file);
  assert.equal(store.list("demo").length, 0);
  fs.appendFileSync(file, JSON.stringify({ ...turn("x", "2026-11-03T08:00:00Z", "seeded question"), sessionId: "demo" }) + "\n");
  assert.equal(store.list("demo").length, 1); // seen immediately
  store.append({ ...turn("y", "2026-11-04T08:00:00Z", "live question"), sessionId: "demo" });
  assert.equal(store.list("demo").length, 2);
  assert.equal(new TurnStore(file).list("demo").length, 2); // and both survive a restart
});

test("a slow provider call is cut off by the budget and reported as a timeout", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_u: unknown, init: { signal?: AbortSignal }) =>
    new Promise((_res, rej) => init.signal?.addEventListener("abort", () => rej(init.signal!.reason)))) as typeof fetch;
  const keepAlive = setTimeout(() => {}, 3000); // AbortSignal.timeout timers are unref'd; keep the loop alive in the test
  try {
    const t0 = Date.now();
    await assert.rejects(new TavilySearch("k", 8000, 150).search({ query: "q" }), /timed out/);
    assert.ok(Date.now() - t0 < 1000, "must fail fast, no retry past the budget");
  } finally {
    clearTimeout(keepAlive);
    globalThis.fetch = realFetch;
  }
});

test("needsFreshSearch: change/currency questions must search, pure recall must not", () => {
  for (const q of ["On Monday we shortlisted 5 CRM tools. Has any of them changed pricing since?", "What did I ask you on 3 November? Is your answer still correct today?", "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since?", "What's the latest Node LTS?"])
    assert.equal(needsFreshSearch(q), true, q);
  for (const q of ["What did I ask you on 3 November?", "What did we shortlist since Monday?", "thanks!", "Explain what a CRM is"])
    assert.equal(needsFreshSearch(q), false, q);
});

test("a change question forces a tool call on the first step only, even when history holds an answer", async () => {
  const flags: Array<[boolean | undefined, boolean | undefined]> = [];
  let step = 0;
  const llm: LLM = {
    async stream(req, onText): Promise<LLMResponse> {
      flags.push([req.forceTool, req.forceNoTools]);
      if (step++ === 0) return { stopReason: "tool_use", content: [{ type: "tool_use", id: "t", name: "web_search", input: { query: "q" } }] };
      onText("done [1]");
      return { stopReason: "end_turn", content: [{ type: "text", text: "done [1]" }] };
    },
  };
  const search: SearchProvider = { async search() { return [{ title: "t", url: "https://ex.com/a", content: "c" }]; } };
  await runTurn({ llm, search, store: new TurnStore(null) }, { sessionId: "s", message: "Has anything changed since Monday?", tz: TZ, nowISO: NOW }, () => {});
  assert.deepEqual(flags, [[true, false], [false, false]]);
});

test("if the model ignores forceTool and answers from memory, the loop nudges it to search", async () => {
  const seen: string[] = [];
  let step = 0;
  const llm: LLM = {
    async stream(req, onText): Promise<LLMResponse> {
      seen.push(JSON.stringify(req.messages.at(-1)));
      if (step === 0) { step++; onText("From memory: nothing changed."); return { stopReason: "end_turn", content: [{ type: "text", text: "From memory: nothing changed." }] }; }
      if (step === 1) { step++; return { stopReason: "tool_use", content: [{ type: "tool_use", id: "t", name: "web_search", input: { query: "q" } }] }; }
      onText("Fresh [1]");
      return { stopReason: "end_turn", content: [{ type: "text", text: "Fresh [1]" }] };
    },
  };
  const search: SearchProvider = { async search() { return [{ title: "t", url: "https://ex.com/a", content: "c" }]; } };
  const events: AgentEvent[] = [];
  const t = await runTurn({ llm, search, store: new TurnStore(null) }, { sessionId: "s", message: "Has anything changed since Monday?", tz: TZ, nowISO: NOW }, (e) => events.push(e));
  assert.match(seen[1]!, /call web_search now/i);
  assert.equal(t.answer, "Fresh [1]");
  assert.equal(t.searches.length, 1);
  assert.ok(events.filter((e) => e.type === "reset").length >= 2);
});

test("parseEnv: keys, blanks with trailing comments, quotes, CRLF, BOM", () => {
  const e = parseEnv("\uFEFF# c\r\nANTHROPIC_API_KEY=sk-1   # https://x\r\nTAVILY_API_KEY=            # https://y\r\nMODEL=claude-haiku-5-5        # note\r\nQ=\"a # b\"\nexport PORT=3001\n");
  assert.deepEqual(e, { ANTHROPIC_API_KEY: "sk-1", TAVILY_API_KEY: "", MODEL: "claude-haiku-5-5", Q: "a # b", PORT: "3001" });
});
