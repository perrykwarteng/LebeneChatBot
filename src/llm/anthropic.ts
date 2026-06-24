import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { ProviderConfig, StreamResult, ToolCall, Usage, toAnthropicTools } from "./types.js";

function safeParseJSON(input: string): unknown {
  try { return JSON.parse(input); }
  catch { return {}; }
}

export function createAnthropicProvider(config: ProviderConfig) {
  const client = new Anthropic({ apiKey: config.apiKey });

  function toAnthropicMessages(msgs: OpenAI.Chat.ChatCompletionMessageParam[]): { system: string; messages: Anthropic.MessageParam[] } {
    let system = "";
    const messages: Anthropic.MessageParam[] = [];

    for (const m of msgs) {
      if (m.role === "system") {
        system += (system ? "\n" : "") + (m.content as string);
        continue;
      }
      if (m.role === "user") {
        messages.push({ role: "user", content: m.content as string });
      } else if (m.role === "assistant") {
        const blocks: Anthropic.ContentBlockParam[] = [];
        if (m.content) blocks.push({ type: "text", text: m.content as string });
        const msg = m as OpenAI.Chat.ChatCompletionAssistantMessageParam;
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            const fn = tc as unknown as { id: string; function: { name: string; arguments: string } };
            blocks.push({ type: "tool_use", id: fn.id, name: fn.function.name, input: safeParseJSON(fn.function.arguments) });
          }
        }
        messages.push({ role: "assistant", content: blocks });
      } else if (m.role === "tool") {
        const tm = m as OpenAI.Chat.ChatCompletionToolMessageParam;
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: tm.tool_call_id!, content: tm.content as string }] });
      }
    }
    return { system, messages };
  }

  return {
    async streamChat(
      messages: OpenAI.Chat.ChatCompletionMessageParam[],
      tools: { name: string; description: string; input_schema: Record<string, unknown> }[],
      onChunk: (text: string) => void,
    ): Promise<StreamResult> {
      const { system, messages: anthropicMessages } = toAnthropicMessages(messages);
      const anthropicTools = tools.length > 0 ? toAnthropicTools(tools) : undefined;

      const stream = await client.messages.create({
        model: config.model,
        system: system || undefined,
        messages: anthropicMessages,
        tools: anthropicTools,
        max_tokens: config.maxTokens ?? 250,
        temperature: config.temperature ?? 0.3,
        stream: true,
      });

      let content = "";
      const toolCalls: ToolCall[] = [];
      let currentBlockType: string | null = null;
      let currentTool: ToolCall | null = null;
      let inputTokens = 0;
      let outputTokens = 0;

      for await (const event of stream) {
        if (event.type === "message_start") {
          inputTokens = event.message.usage.input_tokens;
        }
        if (event.type === "message_delta") {
          outputTokens = event.usage.output_tokens || 0;
        }
        if (event.type === "content_block_start") {
          if (event.content_block.type === "text") {
            currentBlockType = "text";
          } else if (event.content_block.type === "tool_use") {
            currentBlockType = "tool_use";
            currentTool = { id: event.content_block.id, name: event.content_block.name, arguments: "" };
          }
        }
        if (event.type === "content_block_delta") {
          if (currentBlockType === "text" && event.delta.type === "text_delta") {
            content += event.delta.text;
            onChunk(event.delta.text);
          }
          if (currentBlockType === "tool_use" && event.delta.type === "input_json_delta") {
            currentTool!.arguments += event.delta.partial_json;
          }
        }
        if (event.type === "content_block_stop") {
          if (currentBlockType === "tool_use" && currentTool) {
            toolCalls.push(currentTool);
          }
          currentBlockType = null;
          currentTool = null;
        }
      }

      const fixed = toolCalls.map((tc) => ({
        ...tc,
        arguments: (tc.arguments || "").trim() || "{}",
      }));
      return { content, toolCalls: fixed, usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } };
    },
  };
}
