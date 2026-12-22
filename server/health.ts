import type { RequestHandler } from "express";
import { sql } from "drizzle-orm";
import { getDb, withTimeout } from "./db";

// One address that answers "is the site really working": the process and the
// database behind the booking form. The result is shared for half a minute, so
// polling it cannot be used to load the database.
const CACHE_MS = 30_000;

async function pingDatabase() {
  const db = await getDb();
  if (!db) throw new Error("no database");
  await db.execute(sql`SELECT 1`);
}

export function createHealthHandler(ping: () => Promise<void> = pingDatabase, timeoutMs = 8_000): RequestHandler {
  let last: { at: number; result: Promise<{ ok: boolean; database: "up" | "down"; ms: number }> } | null = null;

  const check = async () => {
    const started = Date.now();
    const up = await withTimeout(ping(), timeoutMs).then(() => true, () => false);
    return { ok: up, database: up ? ("up" as const) : ("down" as const), ms: Date.now() - started };
  };

  return async (_req, res) => {
    if (!last || Date.now() - last.at > CACHE_MS) last = { at: Date.now(), result: check() };
    const result = await last.result;
    res.setHeader("Cache-Control", "no-store");
    res.status(result.ok ? 200 : 503).json(result);
  };
}
