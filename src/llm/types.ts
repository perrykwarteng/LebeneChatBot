export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
}

export interface StreamResult {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
}

export interface ProviderConfig {
  apiKey: string;
  model: string;
  maxTokens?: number;
  temperature?: number;
}

export function toOpenAITools(tools: { name: string; description: string; input_schema: Record<string, unknown> }[]) {
  return tools.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

export function toAnthropicTools(tools: { name: string; description: string; input_schema: Record<string, unknown> }[]) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: { type: "object" as const, ...t.input_schema },
  }));
}
