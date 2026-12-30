import Anthropic from "@anthropic-ai/sdk";
import type { Block, LLM, LLMRequest, LLMResponse } from "./types.ts";

export class AnthropicLLM implements LLM {
  private client: Anthropic;
  constructor(apiKey: string, private model: string, private maxTokens = 2048) {
    this.client = new Anthropic({ apiKey });
  }

  // Thinking tokens count toward max_tokens and add seconds of latency. This agent wants fast, direct answers,
  // so thinking is switched off explicitly (what an omitted `thinking` means depends on the model).
  private thinking = process.env.THINKING === "adaptive" ? ({ type: "adaptive" } as const) : ({ type: "disabled" } as const);
  private thinkingRejected = false;

  // Some models (e.g. Sonnet 5.5) reject tool_choice "any". Remember it and fall back; the agent loop has its own
  // model-independent guard (a nudge) for questions that must be searched, so correctness never depends on this flag.
  private forceToolRejected = false;

  async stream(req: LLMRequest, onText: (t: string) => void): Promise<LLMResponse> {
    const r = this.forceToolRejected ? { ...req, forceTool: false } : req;
    try {
      return await this.attempt(r, onText);
    } catch (e) {
      const err = e as { status?: number; message?: string };
      if (r.forceTool && err.status === 400 && /tool_choice/i.test(err.message ?? "")) {
        this.forceToolRejected = true;
        return this.attempt({ ...req, forceTool: false }, onText);
      }
      throw e;
    }
  }

  private async attempt(req: LLMRequest, onText: (t: string) => void): Promise<LLMResponse> {
    try {
      return await this.once(req, onText, !this.thinkingRejected);
    } catch (e) {
      // Some model versions reject an explicit `thinking` field: remember it and retry once without.
      const err = e as { status?: number; message?: string };
      if (!this.thinkingRejected && err.status === 400 && /thinking/i.test(err.message ?? "")) {
        this.thinkingRejected = true;
        return this.once(req, onText, false);
      }
      throw e;
    }
  }

  private async once(req: LLMRequest, onText: (t: string) => void, withThinking: boolean): Promise<LLMResponse> {
    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        // adaptive thinking cannot be combined with a forced tool call
        ...(withThinking && !(req.forceTool && this.thinking.type === "adaptive") ? { thinking: this.thinking } : {}),
        // Static prefix (tools + system) is prompt-cached: the per-turn cost is just the memory block and the new message.
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        tools: req.tools as never,
        messages: req.messages as never,
        ...(req.forceNoTools ? { tool_choice: { type: "none" as const } } : req.forceTool ? { tool_choice: { type: "any" as const } } : {}),
      },
      { signal: req.signal },
    );
    stream.on("text", onText);
    const final = await stream.finalMessage();
    const content: Block[] = [];
    for (const b of final.content) {
      if (b.type === "text") content.push({ type: "text", text: b.text });
      else if (b.type === "tool_use") content.push({ type: "tool_use", id: b.id, name: b.name, input: b.input as Record<string, unknown> });
    }
    const stopReason = final.stop_reason === "tool_use" ? "tool_use" : final.stop_reason === "max_tokens" ? "max_tokens" : final.stop_reason === "end_turn" ? "end_turn" : "other";
    const u = final.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null } | undefined;
    return { content, stopReason, usage: { input: u?.input_tokens ?? 0, output: u?.output_tokens ?? 0, cacheRead: u?.cache_read_input_tokens ?? 0 } };
  }
}
