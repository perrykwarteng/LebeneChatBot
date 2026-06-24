import OpenAI from "openai";
import { ProviderConfig, StreamResult, ToolCall, toOpenAITools } from "./types.js";

export function createOpenAIProvider(config: ProviderConfig) {
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: process.env.LLM_BASE_URL || "https://api.openai.com/v1" });

  return {
    async streamChat(
      messages: OpenAI.Chat.ChatCompletionMessageParam[],
      tools: { name: string; description: string; input_schema: Record<string, unknown> }[],
      onChunk: (text: string) => void
    ): Promise<StreamResult> {
      const stream = await client.chat.completions.create({
        model: config.model,
        messages,
        tools: toOpenAITools(tools),
        tool_choice: "auto",
        stream: true,
      });

      let content = "";
      const toolCalls: ToolCall[] = [];

      for await (const chunk of stream) {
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

      return { content, toolCalls: toolCalls.filter(Boolean) };
    },
  };
}
