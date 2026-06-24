import { readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

export type Phase = "open" | "menu" | "customer" | "delivery" | "confirm" | "create" | "payment";

export interface Context {
  order: { foodName: string; quantity: number; unitPrice: number }[];
  name: string;
  phone: string;
  deliveryType: string;
  location: string;
  note: string;
  deliveryFee: number;
  foodCost: number;
  totalPrice: number;
  reference: string;
  paymentLink: string;
  status: string;
  attempts: number;
  promoId: string | null;
  menuPage: number;
  menuLastIndex: number;
  orderOpen: boolean | null;
  confirmed: boolean;
  sessionClosed: boolean;
}

export function defaultContext(): Context {
  return {
    order: [], name: "", phone: "", deliveryType: "", location: "", note: "",
    deliveryFee: 0, foodCost: 0, totalPrice: 0, reference: "", paymentLink: "", status: "pending",
    attempts: 0, promoId: null, menuPage: 1, menuLastIndex: 0, orderOpen: null, confirmed: false, sessionClosed: false,
  };
}

const ghanaPhonePrefixes = /^(020|023|024|025|026|027|028|029|050|053|054|055|056|057|059)/;

function normalizePhone(raw: string): string | null {
  let p = raw.replace(/[\s\-\(\)]/g, "");
  if (p.startsWith("+233")) p = "0" + p.slice(4);
  if (p.startsWith("233")) p = "0" + p.slice(3);
  if (p.length === 10 && ghanaPhonePrefixes.test(p)) return p;
  return null;
}

function parseDeliveryType(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes("pickup") || lower.includes("pick up") || lower === "b" || lower === "b.") return "Pick Up";
  if (lower.includes("delivery") || lower === "a" || lower === "a.") return "Delivery Rider";
  return null;
}

function extractName(text: string): string | null {
  const m = text.match(/(?:my name is|i'm|called|name is)\s+(\w+)/i);
  if (m) return m[1] || null;
  return null;
}

function extractDeliveryFee(location: string, messages: Record<string, unknown>[]): number {
  for (const msg of messages) {
    if (msg.role !== "tool") continue;
    try {
      const data = JSON.parse((msg.content as string) || "");
      // get_location_lebene returns array of { name, area, fee, ... }
      if (Array.isArray(data)) {
        const match = data.find(
          (d: any) =>
            (d.name && location.toLowerCase().includes(d.name.toLowerCase())) ||
            (d.area && location.toLowerCase().includes(d.area.toLowerCase())),
        );
        if (match && match.fee != null) return Number(match.fee);
      }
    } catch { /* skip */ }
  }
  return 0;
}

export function syncContextFromMessages(ctx: Context, messages: Record<string, unknown>[]): void {
  for (const msg of messages) {
    if (msg.role === "tool") {
      const content = (msg.content as string) || "";
      if (!content) continue;
      try {
        const data = JSON.parse(content);
        if (data.reference && !ctx.reference) ctx.reference = data.reference;
        if (data.paymentLink && !ctx.paymentLink) ctx.paymentLink = data.paymentLink;
        if (data.orderOpen !== undefined) ctx.orderOpen = data.orderOpen;
        if (data.status) ctx.status = data.status;
      } catch { /* skip */ }
      continue;
    }
    if (msg.role === "user") {
      const text = (msg.content as string || "").trim();
      if (!text) continue;

      // Order matters to avoid mismatches (e.g. "a" in delivery vs confirm phase)
      if (!ctx.deliveryType) { const dt = parseDeliveryType(text); if (dt) { ctx.deliveryType = dt; continue; } }
      if (!ctx.confirmed && ctx.deliveryType && ctx.name && ctx.phone && ["a", "a.", "yes", "confirm", "yeah", "yep"].includes(text.toLowerCase())) {
        ctx.confirmed = true; continue;
      }
      if (!ctx.name) { const n = extractName(text); if (n) { ctx.name = n; continue; } }
      if (!ctx.location && ctx.deliveryType === "Delivery Rider" && text.length > 0 && text.length < 50) {
        const skipWords = ["a", "a.", "b", "b.", "yes", "no", "confirm", "delivery", "pickup"];
        if (!skipWords.includes(text.toLowerCase())) { ctx.location = text; continue; }
      }
      if (!ctx.phone) {
        for (const t of text.split(/[\s,]+/)) { const norm = normalizePhone(t); if (norm) { ctx.phone = norm; break; } }
        if (ctx.phone) continue;
      }
      if (ctx.phone && !ctx.name && text.length > 0 && text.length < 30) { ctx.name = text; continue; }
    }
  }

  // Derive financials from collected data
  if (ctx.order.length > 0 && !ctx.foodCost) {
    ctx.foodCost = ctx.order.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  }
  if (ctx.location && ctx.deliveryType === "Delivery Rider" && !ctx.deliveryFee) {
    ctx.deliveryFee = extractDeliveryFee(ctx.location, messages);
  }
  if (ctx.foodCost > 0 && !ctx.totalPrice) {
    ctx.totalPrice = ctx.foodCost + (ctx.deliveryType === "Delivery Rider" ? ctx.deliveryFee : 0);
  }
}

export function detectPhase(ctx: Context): Phase {
  if (ctx.reference && ctx.status !== "paid") return "payment";
  if (ctx.reference && ctx.status === "paid") return "payment";
  if (ctx.confirmed && ctx.name && ctx.phone && ctx.deliveryType) return "create";
  if ((ctx.deliveryType || ctx.location) && ctx.phone && ctx.name) return "confirm";
  if (ctx.phone && ctx.name && !ctx.deliveryType) return "delivery";
  if (ctx.name && !ctx.phone) return "customer";
  if (ctx.phone && !ctx.name) return "customer";
  if (ctx.order.length > 0) return "menu";
  return "open";
}

const phaseToolMap: Record<Phase, string[]> = {
  open: ["get_close_order", "get_menu"],
  menu: ["get_menu"],
  customer: [],
  delivery: ["get_location_lebene", "get_close_order"],
  confirm: ["get_close_order"],
  create: ["get_close_order", "create_order"],
  payment: ["get_close_order", "verify_payment"],
};

export function getAllowedTools(phase: Phase): string[] {
  return phaseToolMap[phase];
}

const promptCache = new Map<string, string>();

function load(file: string): string {
  if (!promptCache.has(file)) promptCache.set(file, readFileSync(join(__dirname, file), "utf-8"));
  return promptCache.get(file)!;
}

export function assembleSystemPrompt(phase: Phase): string {
  const core = load("core.md");
  if (phase === "create") return `${core}\n\n${load("create.md")}`;
  return `${core}\n\n${load(`phases/${phase}.md`)}`;
}
