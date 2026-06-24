import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { sessions } from "./schema.js";
import { eq } from "drizzle-orm";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL! });

export const db = drizzle(pool);

export async function getMessages(id: string) {
  const row = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  if (row.length === 0) return null;
  return row[0]!.messages as any[];
}

export async function createSession(id: string, messages: any[]) {
  await db.insert(sessions).values({ id, messages }).onConflictDoNothing();
}

export async function saveMessages(id: string, messages: any[]) {
  await db
    .insert(sessions)
    .values({ id, messages, updatedAt: new Date() })
    .onConflictDoUpdate({ target: sessions.id, set: { messages, updatedAt: new Date() } });
}
