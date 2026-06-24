import { Request, Response } from "express";
import { randomUUID } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { lebeneTools, executeLebeneTool } from "../tools/tools.js";
import { config } from "../config.js";
import { createProvider } from "../llm/index.js";
import { getMessages, saveMessages } from "../db/index.js";
import type { Usage } from "../llm/types.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const fullPrompt = readFileSync(join(__dirname, "..", "prompts", "systemPrompt.md"), "utf-8");

const providerConfig = {
  ...(config.provider === "anthropic" ? config.anthropic : config.openai),
  maxTokens: config.maxTokens,
  temperature: config.temperature,
};
const provider = createProvider(config.provider, providerConfig);

const allTools = lebeneTools.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema as Record<string, unknown>,
}));

const greetings = new Set(["hello", "hi", "sap", "whatsap", "whatsapp"]);
const welcomeMessage = "Hey there 👋 Welcome to Lebene Beans. 🍛 What are you having today?";

function writeSSE(res: Response, data: Record<string, unknown>) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function startSSE(res: Response, sessionId: string) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive",
  });
  writeSSE(res, { sessionId });
}

function endSSE(res: Response, sessionId: string, usage?: Usage) {
  const data: Record<string, unknown> = { done: true, sessionId };
  if (usage) data.usage = usage;
  writeSSE(res, data);
  res.end();
}

async function loadOrCreateMessages(id: string) {
  let messages = await getMessages(id);
  if (!messages) {
    messages = [{ role: "system", content: fullPrompt }];
    await saveMessages(id, messages);
  }
  return messages;
}

// ---------------------------------------------------------------------------
// Core streaming loop
// ---------------------------------------------------------------------------
async function streamChat(
  res: Response, id: string, messages: Record<string, unknown>[], depth: number, lastUsage?: Usage,
) {
  if (depth >= 15) {
    writeSSE(res, { text: "Something went wrong. Let me connect you to support." });
    await saveMessages(id, messages);
    return endSSE(res, id, lastUsage);
  }

  const { content, toolCalls, usage } = await provider.streamChat(
    messages as any, allTools, (text) => writeSSE(res, { text }),
  );

  console.log("--- LLM RESPONSE ---");
  console.log("Content:", content);
  if (usage) console.log(`  tokens: ${usage.totalTokens} (${usage.inputTokens} in / ${usage.outputTokens} out)`);
  if (toolCalls.length > 0) console.log("Tool calls:", toolCalls.map((tc) => ({ name: tc.name })));

  // Handle tool calls
  if (toolCalls.length > 0) {
    const msg: Record<string, unknown> = { role: "assistant", content: content || null };
    msg.tool_calls = toolCalls.map((tc) => ({
      id: tc.id, type: "function",
      function: { name: tc.name, arguments: tc.arguments },
    }));
    messages.push(msg);

    for (const tc of toolCalls) {
      let result: unknown;
      try {
        console.log(`--- TOOL: ${tc.name} ---`);
        const args = (tc.arguments || "").trim() || "{}";
        result = await executeLebeneTool(tc.name, JSON.parse(args));
        console.log("Result:", JSON.stringify(result).slice(0, 300));
      } catch (e) {
        result = { error: (e as Error).message };
      }
      messages.push({ role: "tool", content: JSON.stringify(result), tool_call_id: tc.id });
    }

    return streamChat(res, id, messages, depth + 1, usage || lastUsage);
  }

  // Text response
  messages.push({ role: "assistant", content });

  // Session reset after paid
  if (content && content.toLowerCase().includes("payment confirmed")) {
    // Simple reset heuristic — LLM will naturally start fresh in next conversation
    messages.push({ role: "system", content: fullPrompt });
  }

  await saveMessages(id, messages);
  console.log("--- STREAM DONE ---\n");
  endSSE(res, id, usage || lastUsage);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export async function handleChat(req: Request, res: Response) {
  const { sessionId, message } = req.body;
  if (!message) return res.status(400).json({ error: "message required" });

  const id = sessionId || randomUUID();
  const existing = sessionId ? "existing" : "new";

  console.log("\n========================================");
  console.log(`[${existing}] session:${id.slice(0, 8)}... msg:"${message}"`);

  startSSE(res, id);

  if (greetings.has(message.trim().toLowerCase())) {
    console.log("--- GREETING SHORTCUT ---");
    await loadOrCreateMessages(id);
    writeSSE(res, { text: welcomeMessage });
    return endSSE(res, id);
  }

  try {
    const msgs = await loadOrCreateMessages(id);
    msgs.push({ role: "user", content: message });
    await streamChat(res, id, msgs, 0);
  } catch (e) {
    console.error("--- CHAT ERROR ---", e);
    writeSSE(res, { text: "Internal error. Let me connect you to support." });
    endSSE(res, id);
  }
}
