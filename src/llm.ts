import Anthropic from "@anthropic-ai/sdk";
import type { Block, LLM, LLMRequest, LLMResponse } from "./types.ts";

export class AnthropicLLM implements LLM {
  private client: Anthropic;
  constructor(apiKey: string, private model: string, private maxTokens = 2048) {
    this.client = new Anthropic({ apiKey });
  }

  async stream(req: LLMRequest, onText: (t: string) => void): Promise<LLMResponse> {
    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        // Static prefix (tools + system) is prompt-cached: the per-turn cost is just the memory block and the new message.
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        tools: req.tools as never,
        messages: req.messages as never,
        ...(req.forceNoTools ? { tool_choice: { type: "none" as const } } : {}),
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
    return { content, stopReason };
  }
}
