import dotenv from "dotenv";

dotenv.config();

export const config = {
  port: process.env.PORT || 6500,
  databaseUrl:
    process.env.DATABASE_URL || "",
  provider: (process.env.LLM_PROVIDER || "openai") as "openai" | "anthropic",
  openai: {
    apiKey: process.env.OPENAI_API_KEY || "",
    model: process.env.OPENAI_MODEL || "gpt-5.4",
  },
  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY || process.env.LLM_API_KEY || "",
    model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514",
  },
};
