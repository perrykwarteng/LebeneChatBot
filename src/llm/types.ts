export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface StreamResult {
  content: string;
  toolCalls: ToolCall[];
}

export interface ProviderConfig {
  apiKey: string;
  model: string;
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
