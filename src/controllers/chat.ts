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
import {
  detectPhase, assembleSystemPrompt, defaultContext, getAllowedTools, Context,
  syncContextFromMessages,
} from "../prompts/index.js";

const allTools = lebeneTools.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema as Record<string, unknown>,
}));

const providerConfig = {
  ...(config.provider === "anthropic" ? config.anthropic : config.openai),
  maxTokens: config.maxTokens,
  temperature: config.temperature,
};
const provider = createProvider(config.provider, providerConfig);

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const systemPrompt = readFileSync(join(__dirname, "..", "prompts", "systemPrompt.md"), "utf-8");

const contexts = new Map<string, Context>();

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

function getContext(id: string): Context {
  if (!contexts.has(id)) contexts.set(id, defaultContext());
  return contexts.get(id)!;
}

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

function logLLMMessages(messages: Record<string, unknown>[]) {
  const msgs = messages.map((m) => ({
    role: m.role,
    content: m.role === "system" ? `${(m.content as string).slice(0, 80)}...` : m.content,
    ...(m.tool_calls ? { tool_calls: (m.tool_calls as any[]).map((tc: any) => ({ name: tc.function?.name })) } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  }));
  console.log("--- LLM REQUEST ---");
  console.dir(msgs, { depth: null, colors: true });
}

// ---------------------------------------------------------------------------
// Auto-execute phase-mandatory tools (no LLM tokens spent)
// ---------------------------------------------------------------------------
async function autoExecute(ctx: Context, messages: Record<string, unknown>[]): Promise<boolean> {
  const phase = detectPhase(ctx);

  if (phase === "open") {
    const closeCalled = messages.some(
      (m) => m.role === "tool" && typeof m.content === "string" && m.content.includes("closeOrders"),
    );
    if (!closeCalled) {
      console.log(`--- AUTO: get_close_order ---`);
      const r = await executeLebeneTool("get_close_order", {});
      const id1 = "auto_" + randomUUID();
      messages.push({ role: "assistant", content: null, tool_calls: [{ id: id1, type: "function", function: { name: "get_close_order", arguments: "{}" } }] });
      messages.push({ role: "tool", content: JSON.stringify(r), tool_call_id: id1 });
      syncContextFromMessages(ctx, messages);
      if (ctx.orderOpen !== false) {
        console.log(`--- AUTO: get_menu ---`);
        const m = await executeLebeneTool("get_menu", {});
        const id2 = "auto_" + randomUUID();
        messages.push({ role: "assistant", content: null, tool_calls: [{ id: id2, type: "function", function: { name: "get_menu", arguments: "{}" } }] });
        messages.push({ role: "tool", content: JSON.stringify(m), tool_call_id: id2 });
        syncContextFromMessages(ctx, messages);
      }
      return true;
    }
    return false;
  }

  if (phase === "confirm") {
    const closeCalled = messages.some(
      (m) => m.role === "tool" && typeof m.content === "string" && m.content.includes("closeOrders"),
    );
    if (!closeCalled) {
      console.log(`--- AUTO: get_close_order (confirm) ---`);
      const r = await executeLebeneTool("get_close_order", {});
      const id = "auto_" + randomUUID();
      messages.push({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "get_close_order", arguments: "{}" } }] });
      messages.push({ role: "tool", content: JSON.stringify(r), tool_call_id: id });
      syncContextFromMessages(ctx, messages);
      return true;
    }
    return false;
  }

  if (phase === "payment" && ctx.reference && ctx.status !== "paid") {
    const last = messages[messages.length - 1];
    if (last?.role !== "user") return false;
    const polled = messages.some(
      (m) => m.role === "tool" && typeof m.content === "string" && m.content.includes(ctx.reference),
    );
    if (!polled) {
      console.log(`--- AUTO: verify_payment ---`);
      const r = await executeLebeneTool("verify_payment", { reference: ctx.reference });
      const id = "auto_" + randomUUID();
      messages.push({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "verify_payment", arguments: JSON.stringify({ reference: ctx.reference }) } }] });
      messages.push({ role: "tool", content: JSON.stringify(r), tool_call_id: id });
      syncContextFromMessages(ctx, messages);
      ctx.attempts++;
      return ctx.status !== "paid";
    }
    return false;
  }

  return false;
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

  const ctx = getContext(id);
  syncContextFromMessages(ctx, messages);

  // 1. Auto-execute phase tools (no LLM call)
  if (await autoExecute(ctx, messages)) {
    return streamChat(res, id, messages, depth + 1, lastUsage);
  }

  const phase = detectPhase(ctx);
  const allowedTools = allTools.filter((t) => getAllowedTools(phase).includes(t.name));

  // 2. Trim large tool results (menu data is massive — summarize it)
  function trimToolContent(msg: Record<string, unknown>): Record<string, unknown> {
    if (msg.role !== "tool" || typeof msg.content !== "string") return msg;
    try {
      const parsed = JSON.parse(msg.content);
      if (parsed?.data && Array.isArray(parsed.data) && parsed.data.length > 5) {
        const summary = parsed.data.map((item: any) => ({
          id: item.id, name: item.name, price: item.price, category: item.category,
        }));
        return { ...msg, content: JSON.stringify({ data: summary }) };
      }
      if (Array.isArray(parsed) && parsed.length > 5) {
        const summary = parsed.map((item: any) => ({
          id: item.id, name: item.name, price: item.price, category: item.category,
        }));
        return { ...msg, content: JSON.stringify(summary) };
      }
    } catch { /* not JSON, keep as-is */ }
    return msg;
  }

  // 2b. Build LLM messages — skip system prompt after first turn to save tokens
  const hasSystemMsg = messages[0]?.role === "system";
  let llmMessages: Record<string, unknown>[];
  if (depth === 0 || !hasSystemMsg) {
    llmMessages = messages;
  } else {
    // Strip system message — the LLM already has it in context from prior turns
    llmMessages = messages.filter((m) => m.role !== "system");
  }

  // 3. Build and send phase-scoped system prompt (much smaller than full file)
  const phasePrompt = assembleSystemPrompt(phase);

  console.log(`\n[${id.slice(0, 8)}] phase:${phase} tools:[${allowedTools.map((t) => t.name).join(",")}]`);

  // Re-inject phase prompt as system message for this turn
  // (overrides the stored full system prompt with the lean phase-specific version)
  if (hasSystemMsg) {
    // Replace the stored full system prompt with the lean phase-scoped version
    llmMessages = [{ role: "system", content: phasePrompt }, ...llmMessages.filter((m) => m.role !== "system")];
  } else {
    llmMessages = [{ role: "system", content: phasePrompt }, ...llmMessages];
  }

  // Trim bulky tool results before sending to LLM
  llmMessages = llmMessages.map(trimToolContent);

  logLLMMessages(llmMessages);

  const { content, toolCalls, usage } = await provider.streamChat(
    llmMessages as any, allowedTools, (text) => writeSSE(res, { text }),
  );

  // 4. Log usage
  console.log("--- LLM RESPONSE ---");
  console.log("Content:", content);
  if (usage) console.log(`  tokens: ${usage.totalTokens} (${usage.inputTokens} in / ${usage.outputTokens} out)`);
  if (toolCalls.length > 0) {
    console.log("Tool calls:", toolCalls.map((tc) => ({ name: tc.name, args: tc.arguments })));
  }

  // 5. Handle tool calls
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
        console.log(`--- TOOL CALL: ${tc.name} ---`);
        const args = (tc.arguments || "").trim() || "{}";
        result = await executeLebeneTool(tc.name, JSON.parse(args));
        console.log("Result:", JSON.stringify(result).slice(0, 300));
      } catch (e) {
        result = { error: (e as Error).message };
        console.log("Tool error:", (e as Error).message);
      }
      messages.push({ role: "tool", content: JSON.stringify(result), tool_call_id: tc.id });
    }

    return streamChat(res, id, messages, depth + 1, usage || lastUsage);
  }

  // 6. Text response
  messages.push({ role: "assistant", content });
  syncContextFromMessages(ctx, messages);

  // Session reset after paid (keep name/phone for returning)
  if (ctx.reference && ctx.status === "paid") {
    ctx.sessionClosed = true;
    const savedName = ctx.name;
    const savedPhone = ctx.phone;
    Object.assign(ctx, defaultContext());
    ctx.name = savedName;
    ctx.phone = savedPhone;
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
    getContext(id);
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
