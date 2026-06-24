import { createOpenAIProvider } from "./openai.js";
import { createAnthropicProvider } from "./anthropic.js";
import { ProviderConfig } from "./types.js";

export type { StreamResult, ToolCall } from "./types.js";

export type Provider = ReturnType<typeof createOpenAIProvider>;

export function createProvider(name: string, config: ProviderConfig): Provider {
  if (name === "anthropic") return createAnthropicProvider(config);
  return createOpenAIProvider(config);
}
