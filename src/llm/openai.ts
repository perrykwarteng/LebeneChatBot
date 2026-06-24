import OpenAI from "openai";
import { ProviderConfig, StreamResult, ToolCall, Usage, toOpenAITools } from "./types.js";

export function createOpenAIProvider(config: ProviderConfig) {
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: process.env.LLM_BASE_URL || "https://api.openai.com/v1" });

  return {
    async streamChat(
      messages: OpenAI.Chat.ChatCompletionMessageParam[],
      tools: { name: string; description: string; input_schema: Record<string, unknown> }[],
      onChunk: (text: string) => void,
    ): Promise<StreamResult> {
      const stream = await client.chat.completions.create({
        model: config.model,
        messages,
        tools: toOpenAITools(tools),
        tool_choice: "auto",
        stream: true,
        stream_options: { include_usage: true },
        max_completion_tokens: config.maxTokens ?? 250,
        temperature: config.temperature ?? 0.3,
      });

      let content = "";
      const toolCalls: ToolCall[] = [];
      let usage: Usage | undefined;

      for await (const chunk of stream) {
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens || 0,
            outputTokens: chunk.usage.completion_tokens || 0,
            totalTokens: chunk.usage.total_tokens || 0,
          };
        }

        const delta = chunk.choices[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          content += delta.content;
          onChunk(delta.content);
        }

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const i = tc.index!;
            if (!toolCalls[i]) toolCalls[i] = { id: "", name: "", arguments: "" };
            if (tc.id) toolCalls[i].id += tc.id;
            if (tc.function?.name) toolCalls[i].name += tc.function.name;
            if (tc.function?.arguments) toolCalls[i].arguments += tc.function.arguments;
          }
        }
      }

      const filtered = toolCalls.filter(Boolean).map((tc) => ({
        ...tc,
        arguments: (tc.arguments || "").trim() || "{}",
      }));
      return { content, toolCalls: filtered, usage };
    },
  };
}
