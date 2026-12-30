/** A web page the agent saw and may have cited. */
export interface Source {
  id: number; // citation number, unique within one turn
  title: string;
  url: string;
  domain: string;
  published?: string; // as reported by the search provider (may be missing)
  retrievedAt: string; // ISO UTC
}

export interface SearchCall {
  query: string;
  recency?: string;
  after?: string;
  domains?: string[];
  at: string; // ISO UTC
}

/** One question/answer exchange. The unit of memory. */
export interface Turn {
  id: string;
  sessionId: string;
  at: string; // ISO UTC, when the user asked
  tz: string; // IANA tz the user was in when asking
  user: string;
  answer: string; // final answer, with only valid [n] citations
  searches: SearchCall[];
  sources: Source[]; // only the sources the answer actually cites
}

// ---- Minimal LLM wire types (map 1:1 onto the Anthropic Messages API) ----
export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export interface Msg {
  role: "user" | "assistant";
  content: string | Block[];
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface LLMRequest {
  system: string;
  messages: Msg[];
  tools: ToolDef[];
  forceNoTools?: boolean;
  forceTool?: boolean; // tool_choice "any": the model must call a tool this step
  signal?: AbortSignal;
}

export interface LLMResponse {
  content: Block[];
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "other";
  usage?: { input: number; output: number; cacheRead: number };
}

export interface LLM {
  /** Streams text deltas through onText and resolves with the full assistant message. */
  stream(req: LLMRequest, onText: (t: string) => void): Promise<LLMResponse>;
}

// ---- Search ----
export interface SearchParams {
  query: string;
  recency?: "day" | "week" | "month" | "year";
  after?: string; // YYYY-MM-DD
  topic?: "general" | "news";
  domains?: string[]; // restrict to these sites, e.g. the company's own domain
  language?: string; // ISO 639-1; defaults to "en"
}

export interface SearchHit {
  title: string;
  url: string;
  content: string;
  published?: string;
}

export interface SearchProvider {
  search(p: SearchParams, signal?: AbortSignal): Promise<SearchHit[]>;
}

// ---- Events streamed to the UI ----
export type AgentEvent =
  | { type: "searching"; query: string; after?: string; recency?: string; domains?: string[] }
  | { type: "delta"; text: string }
  | { type: "reset" } // a tool round finished: drop any pre-search text from the bubble
  | { type: "final"; answer: string; sources: Source[] } // validated answer + only the sources it cites
  | { type: "done"; turnId: string; ms: number; firstTokenMs: number | null; trace: Array<{ kind: "llm" | "search"; ms: number }>; tokens: { in: number; out: number }; truncated: boolean }
  | { type: "error"; message: string };
