import { randomUUID } from "node:crypto";
import { reconcileCitations } from "./cite.ts";
import { SEARCH_TOOL, SYSTEM_PROMPT } from "./prompt.ts";
import { buildMessages } from "./recall.ts";
import { needsFreshSearch } from "./intent.ts";
import { formatResults, parseSearchInput, SourceRegistry } from "./search.ts";
import { localDay } from "./time.ts";
import type { AgentEvent, Block, LLM, SearchCall, SearchProvider, Turn } from "./types.ts";
import type { TurnStore } from "./store.ts";

const MAX_STEPS = 4; // model calls per turn: up to 3 tool rounds + a forced final answer
const MAX_SEARCHES = 8;
const MAX_PER_STEP = 6; // parallel calls allowed in one step; more only bloats the prompt and the bill
const CLIP_WIDE = 280; // snippet length when a step fans out into many searches

export interface AgentDeps {
  llm: LLM;
  search: SearchProvider;
  store: TurnStore;
}

export interface TurnInput {
  sessionId: string;
  message: string;
  tz: string;
  nowISO: string;
}

export async function runTurn(deps: AgentDeps, input: TurnInput, emit: (e: AgentEvent) => void, signal?: AbortSignal): Promise<Turn> {
  const t0 = Date.now();
  let firstTokenMs: number | null = null;
  const { sessionId, message, tz, nowISO } = input;
  const today = localDay(nowISO, tz);

  const history = deps.store.list(sessionId);
  const { messages } = buildMessages(history, message, nowISO, tz);
  const registry = new SourceRegistry(nowISO);
  const searches: SearchCall[] = [];
  let answer = "";
  const trace: Array<{ kind: "llm" | "search"; ms: number }> = [];
  const tokens = { in: 0, out: 0 };
  let truncated = false;

  const mustSearch = needsFreshSearch(input.message);
  let nudged = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    const lastStep = step === MAX_STEPS - 1 || searches.length >= MAX_SEARCHES;
    let stepText = "";
    const tLlm = Date.now();
    const res = await deps.llm.stream(
      { system: SYSTEM_PROMPT, messages, tools: [SEARCH_TOOL], forceNoTools: lastStep, forceTool: step === 0 && !lastStep && mustSearch, signal },
      (t) => {
        firstTokenMs ??= Date.now() - t0;
        stepText += t;
        emit({ type: "delta", text: t });
      },
    );

    trace.push({ kind: "llm", ms: Date.now() - tLlm });
    tokens.in += (res.usage?.input ?? 0) + (res.usage?.cacheRead ?? 0);
    tokens.out += res.usage?.output ?? 0;
    const calls = res.content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    // Model-independent guard: a change / current-state question must not be answered from memory. If the model skipped
    // the search anyway (tool_choice is not supported everywhere), discard that reply and tell it to search.
    if (step === 0 && mustSearch && calls.length === 0 && !lastStep && !nudged) {
      nudged = true;
      if (res.content.length) messages.push({ role: "assistant", content: res.content });
      messages.push({ role: "user", content: [{ type: "text", text: "(System note: this question is about change or current state. Do not answer from memory or from earlier replies. Call web_search now, then answer using only fresh results.)" }] });
      firstTokenMs = null;
      emit({ type: "reset" });
      continue;
    }
    if (res.stopReason !== "tool_use" || calls.length === 0 || lastStep) {
      truncated = res.stopReason === "max_tokens";
      answer = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("") || stepText;
      break;
    }

    // Tool round: run every requested search concurrently, then number sources in call order (deterministic citations).
    messages.push({ role: "assistant", content: res.content });
    firstTokenMs = null; // anything streamed so far was pre-search chatter that the UI is about to discard
    const runs = calls.map((c, idx) => {
      if (idx >= MAX_PER_STEP) return { c, parsed: null as null, err: `skipped: at most ${MAX_PER_STEP} searches per step. Prioritise the most important ones.`, p: Promise.resolve([]) };
      const parsed = c.name === "web_search" ? parseSearchInput(c.input, today) : { error: `unknown tool ${c.name}` };
      if ("error" in parsed) return { c, parsed: null as null, err: parsed.error, p: Promise.resolve([]) };
      emit({ type: "searching", query: parsed.query, after: parsed.after, recency: parsed.recency, domains: parsed.domains });
      searches.push({ query: parsed.query, recency: parsed.recency, after: parsed.after, domains: parsed.domains, at: new Date().toISOString() });
      return { c, parsed, err: null as string | null, p: deps.search.search(parsed, signal) };
    });
    const tSearch = Date.now();
    const settled = await Promise.allSettled(runs.map((r) => r.p));
    trace.push({ kind: "search", ms: Date.now() - tSearch });
    if (signal?.aborted) throw new Error("aborted");

    const results: Block[] = runs.map((r, i) => {
      const s = settled[i]!;
      if (r.err) return { type: "tool_result", tool_use_id: r.c.id, content: `Error: ${r.err}`, is_error: true };
      if (s.status === "rejected")
        return { type: "tool_result", tool_use_id: r.c.id, content: `Search failed (${(s.reason as Error).message}). If you cannot verify, say so instead of guessing.`, is_error: true };
      return { type: "tool_result", tool_use_id: r.c.id, content: formatResults(r.parsed!.query, s.value, registry, r.parsed!.domains, runs.length > 4 ? CLIP_WIDE : undefined) };
    });
    messages.push({ role: "user", content: results });
    emit({ type: "reset" });
  }

  answer = answer.trim() || "I couldn't produce an answer. Please try again.";
  if (truncated) answer += "\n\n_(My answer was cut off at the length limit. Ask me to continue.)_";
  const { answer: clean, cited } = reconcileCitations(answer, registry.byId);
  emit({ type: "final", answer: clean, sources: cited });

  const turn: Turn = { id: randomUUID(), sessionId, at: nowISO, tz, user: message, answer: clean, searches, sources: cited };
  deps.store.append(turn);
  emit({ type: "done", turnId: turn.id, ms: Date.now() - t0, firstTokenMs, trace, tokens, truncated });
  return turn;
}
