import { createHash, randomBytes } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { sql } from "drizzle-orm";
import { clientIp } from "./_core/origin";
import { getDb, requireDb } from "./db";

// First-party visitor counts, taken where the page is served: no script, no
// cookie, nothing an ad blocker hides, and nothing for the visitor to download.
//
// Only totals are stored — per day, page, source and device. The address and
// browser are hashed with a random salt that lives in memory and is replaced
// every day, purely to tell a second page view from a second visitor; neither
// the hash nor the address is ever written anywhere.
//
// Views are buffered and written together every half minute, so a burst of
// traffic costs one small batch of writes instead of a query per visit. Every
// stored column comes from a fixed list, so no request can grow the table.

const FLUSH_MS = 30_000;
const MAX_VISITORS_PER_DAY = 50_000;

const PAGES: Record<string, string> = { "/": "home", "/en": "home-en", "/pay": "pay", "/track": "track" };
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|curl|wget|python|httpx|node|go-http|headless|lighthouse|uptime|monitor|stratix-agents/i;

const SOURCES: Array<[RegExp, string]> = [
  [/(^|\.)google\./, "google"],
  [/(^|\.)(bing|duckduckgo|yahoo|yandex)\./, "search"],
  [/(^|\.)(facebook|fb|messenger)\.(com|me)$/, "facebook"],
  [/(^|\.)instagram\.com$/, "instagram"],
  [/(^|\.)(tiktok)\.com$/, "tiktok"],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, "whatsapp"],
];

type Hit = { day: string; page: string; source: string; device: string; views: number; visitors: number };

const buffer = new Map<string, Hit>();
let seen = { day: "", salt: "", visitors: new Set<string>() };
let tableReady = false;

/** The calendar day in Cairo, where the business is. */
export function cairoDay(at = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(at);
}

export function sourceOf(referer: string | undefined, host: string | undefined) {
  if (!referer) return "direct";
  try {
    const name = new URL(referer).hostname.toLowerCase();
    if (host && name === host.split(":")[0].toLowerCase()) return "internal";
    return SOURCES.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
  } catch {
    return "direct";
  }
}

/** Counts one page view. Returns false for anything that is not a person opening a page. */
export function recordView(req: Request, now = Date.now()): boolean {
  if (req.method !== "GET") return false;
  const page = PAGES[req.path.length > 1 ? req.path.replace(/\/$/, "") : req.path];
  if (!page) return false;
  const agent = req.get("user-agent") ?? "";
  if (!agent || BOT.test(agent)) return false;
  // A browser preloading a link the visitor never opens is not a visit.
  if (/prefetch|prerender/i.test(req.get("sec-purpose") ?? req.get("purpose") ?? "")) return false;

  const day = cairoDay(now);
  if (seen.day !== day) seen = { day, salt: randomBytes(16).toString("hex"), visitors: new Set() };
  const id = createHash("sha256").update(`${seen.salt}|${clientIp(req)}|${agent}`).digest("base64");
  const isNew = !seen.visitors.has(id) && seen.visitors.size < MAX_VISITORS_PER_DAY;
  if (isNew) seen.visitors.add(id);

  const source = sourceOf(req.get("referer"), req.get("host"));
  const device = /mobi|android|iphone|ipad/i.test(agent) ? "mobile" : "desktop";
  const key = `${day}|${page}|${source}|${device}`;
  const hit = buffer.get(key) ?? { day, page, source, device, views: 0, visitors: 0 };
  hit.views += 1;
  if (isNew) hit.visitors += 1;
  buffer.set(key, hit);
  return true;
}

export function countViews(): RequestHandler {
  return (req, _res, next) => {
    recordView(req);
    next();
  };
}

export function pendingHits() {
  return [...buffer.values()];
}

async function ensureTable() {
  if (tableReady) return;
  const db = await requireDb();
  await db.execute(sql`CREATE TABLE IF NOT EXISTS siteTraffic (
    \`day\` char(10) NOT NULL,
    page varchar(16) NOT NULL,
    source varchar(16) NOT NULL,
    device varchar(8) NOT NULL,
    views int unsigned NOT NULL DEFAULT 0,
    visitors int unsigned NOT NULL DEFAULT 0,
    PRIMARY KEY (\`day\`, page, source, device)
  )`);
  tableReady = true;
}

export async function flushTraffic() {
  if (buffer.size === 0 || !(await getDb())) return;
  const hits = pendingHits();
  buffer.clear();
  try {
    await ensureTable();
    const db = await requireDb();
    const values = hits.map(h => sql`(${h.day}, ${h.page}, ${h.source}, ${h.device}, ${h.views}, ${h.visitors})`);
    await db.execute(sql`INSERT INTO siteTraffic (\`day\`, page, source, device, views, visitors)
      VALUES ${sql.join(values, sql`, `)}
      ON DUPLICATE KEY UPDATE views = views + VALUES(views), visitors = visitors + VALUES(visitors)`);
  } catch (error) {
    console.warn("[Traffic] Could not save views, keeping them for the next try:", error instanceof Error ? error.message : error);
    for (const h of hits) {
      const key = `${h.day}|${h.page}|${h.source}|${h.device}`;
      const later = buffer.get(key);
      buffer.set(key, later ? { ...later, views: later.views + h.views, visitors: later.visitors + h.visitors } : h);
    }
  }
}

export function startTrafficFlush() {
  setInterval(() => void flushTraffic(), FLUSH_MS).unref();
}

type Row = { day: string; page: string; source: string; device: string; views: number | string; visitors: number | string };

export function summarize(rows: Row[], today: string) {
  const day = (back: number) => {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - back);
    return d.toISOString().slice(0, 10);
  };
  const total = (list: Row[]) => ({
    views: list.reduce((n, r) => n + Number(r.views), 0),
    visitors: list.reduce((n, r) => n + Number(r.visitors), 0),
  });
  const week = rows.filter(r => r.day > day(7) && r.day <= today);
  const group = (field: "source" | "device" | "page", metric: "views" | "visitors") => {
    const out: Record<string, number> = {};
    for (const r of week) out[r[field]] = (out[r[field]] ?? 0) + Number(r[metric]);
    return Object.fromEntries(Object.entries(out).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]));
  };
  return {
    today: total(rows.filter(r => r.day === today)),
    last7: total(week),
    previous7: total(rows.filter(r => r.day > day(14) && r.day <= day(7))),
    bySource: group("source", "visitors"),
    byDevice: group("device", "visitors"),
    byPage: group("page", "views"),
    daily: Array.from({ length: 14 }, (_, i) => day(13 - i)).map(d => ({ day: d, ...total(rows.filter(r => r.day === d)) })),
  };
}

export async function getTrafficStats() {
  await flushTraffic();
  await ensureTable();
  const db = await requireDb();
  const today = cairoDay();
  const since = cairoDay(Date.now() - 14 * 86_400_000);
  const [rows] = (await db.execute(
    sql`SELECT \`day\`, page, source, device, views, visitors FROM siteTraffic WHERE \`day\` >= ${since}`,
  )) as unknown as [Row[]];
  return summarize(rows, today);
}
