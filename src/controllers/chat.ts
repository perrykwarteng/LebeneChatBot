import { Request, Response } from "express";
import { randomUUID } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { lebeneTools, executeLebeneTool } from "../tools/tools.js";
import { config } from "../config.js";
import { createProvider } from "../llm/index.js";
import { getMessages, saveMessages } from "../db/index.js";

const tools = lebeneTools.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema as Record<string, unknown>,
}));

const providerConfig = config.provider === "anthropic" ? config.anthropic : config.openai;
const provider = createProvider(config.provider, providerConfig);

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const systemPrompt = readFileSync(join(__dirname, "..", "prompts", "systemPrompt.md"), "utf-8");

const greetings = new Set(["hello", "hi", "sap", "whatsap", "whatsapp"]);
const welcomeMessage = "Hey there 👋 Welcome to Lebene Beans. 🍛 What are you having today?";

async function loadOrCreateMessages(id: string) {
  let messages = await getMessages(id);
  if (!messages) {
    messages = [{ role: "system", content: systemPrompt }];
    await saveMessages(id, messages);
  }
  return messages;
}

async function persistMessages(id: string, messages: any[]) {
  await saveMessages(id, messages);
}

function writeSSE(res: Response, data: Record<string, unknown>) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function startSSE(res: Response, sessionId: string) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  writeSSE(res, { sessionId });
}

function endSSE(res: Response, sessionId: string) {
  writeSSE(res, { done: true, sessionId });
  res.end();
}

function logLLMMessages(messages: any[]) {
  const msgs = messages.map((m) => ({
    role: m.role,
    content: m.role === "system" ? `${(m.content as string).slice(0, 80)}...` : m.content,
    ...(m.tool_calls ? { tool_calls: m.tool_calls.map((tc: any) => ({ name: tc.function?.name, args: tc.function?.arguments })) } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  }));
  console.log("--- LLM REQUEST ---");
  console.dir(msgs, { depth: null, colors: true });
}

async function streamChat(res: Response, id: string, messages: any[], depth: number) {
  if (depth >= 10) {
    console.log("--- MAX DEPTH REACHED ---");
    writeSSE(res, { text: "Something went wrong. Let me connect you to support." });
    await persistMessages(id, messages);
    return endSSE(res, id);
  }

  logLLMMessages(messages);

  const { content, toolCalls } = await provider.streamChat(messages, tools, (text) => {
    writeSSE(res, { text });
  });

  console.log("--- LLM RESPONSE ---");
  console.log("Content:", content);
  if (toolCalls.length > 0) {
    console.log("Tool calls:", toolCalls.map((tc) => ({ name: tc.name, args: tc.arguments })));
  }

  if (toolCalls.length > 0) {
    const msg: any = { role: "assistant", content: content || null };
    msg.tool_calls = toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.arguments },
    }));
    messages.push(msg);

    for (const tc of toolCalls) {
      let result: unknown;
      try {
        console.log(`--- TOOL CALL: ${tc.name} ---`);
        console.log("Args:", tc.arguments);
        result = await executeLebeneTool(tc.name, JSON.parse(tc.arguments));
        console.log("Result:", JSON.stringify(result).slice(0, 500));
      } catch (e) {
        result = { error: (e as Error).message };
        console.log("Tool error:", (e as Error).message);
      }
      messages.push({ role: "tool", content: JSON.stringify(result), tool_call_id: tc.id });
    }

    return streamChat(res, id, messages, depth + 1);
  }

  messages.push({ role: "assistant", content });
  await persistMessages(id, messages);
  console.log("--- STREAM DONE ---\n");
  endSSE(res, id);
}

export async function handleChat(req: Request, res: Response) {
  const { sessionId, message } = req.body;
  if (!message) return res.status(400).json({ error: "message required" });

  const id = sessionId || randomUUID();
  const existing = sessionId ? "existing" : "new";

  console.log("\n========================================");
  console.log(`[${existing}] session: ${id.slice(0, 8)}... | message: "${message}"`);

  startSSE(res, id);

  if (greetings.has(message.trim().toLowerCase())) {
    console.log("--- GREETING SHORTCUT ---");
    await loadOrCreateMessages(id);
    writeSSE(res, { text: welcomeMessage });
    return endSSE(res, id);
  }

  try {
    const messages = await loadOrCreateMessages(id);
    messages.push({ role: "user", content: message });
    await streamChat(res, id, messages, 0);
  } catch (e) {
    console.error("--- CHAT ERROR ---", e);
    writeSSE(res, { text: "Internal error. Let me connect you to support." });
    endSSE(res, id);
  }
}
