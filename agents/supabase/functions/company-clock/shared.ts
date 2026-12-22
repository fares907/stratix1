// أدوات عامة: الوقت، النصوص، الأسرار، والموديل (مع تبريد للموديل اللي خلّص حدّه بدل ما نفضل نخبط عليه).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.118.0";

export type Json = Record<string, unknown>;
export interface Agent { id: string; name: string; title: string; department: string; status: string; duties: string[]; instructions: string; tools: string[] }

export const clip = (t: unknown, n: number) => String(t ?? "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);
export const line = (t: unknown, n: number) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const spoken = (t: unknown) => line(t, 1200).replace(/[*_#`>]/g, "");
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v : []) as Json[];

export function cairo(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute) };
}
export const cairoDate = (iso: string) => cairo(new Date(iso)).date;
export const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
export function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** «today» / «tomorrow» / «2026-11-20» / عدد أيام ← تاريخ */
export function dueDate(due: unknown, today: string): string {
  const s = String(due ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s < today ? today : s;
  if (/tomorrow|بكر/.test(s)) return addDays(today, 1);
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 60 ? addDays(today, Math.round(n)) : today;
}

const words = (t: string) => new Set(t.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2));
export function similar(a: string, b: string) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.min(A.size, B.size);
}

export function parse(text: string): Json {
  const m = text.match(/\{[\s\S]*\}/);
  try { return JSON.parse(m ? m[0] : text) as Json; } catch { return {}; }
}

const secrets = new Map<string, string>();
export async function secret(name: string): Promise<string | null> {
  if (secrets.has(name)) return secrets.get(name)!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/agent_secret`, {
    method: "POST",
    headers: { apikey: service, Authorization: `Bearer ${service}`, "Content-Type": "application/json" },
    body: JSON.stringify({ secret_name: name }),
  });
  const value = res.ok ? ((await res.json()) as string | null) : null;
  if (value) secrets.set(name, value);
  return value;
}

// «قرار»: الأقوى الأول (اجتماعات وقرارات). «روتين»: الأقوى آخر حل، ولحد ROUTINE_BIG_TOKENS في اليوم بس، عشان باقي الحد المجاني بتاعه يفضل للقرارات ولشات رئيس مجلس الإدارة.
const BIG = "openai/gpt-oss-120b", QWEN = "qwen/qwen3.8-27b", SMALL = "openai/gpt-oss-20b";
const CHAIN = { decide: [BIG, QWEN, SMALL], routine: [QWEN, SMALL, BIG] };
const ROUTINE_BIG_TOKENS = 80_000;
export interface Turn { role: "user" | "assistant"; content: string }
/** اللي الموديل الأقوى استهلكه في آخر 24 ساعة */
async function bigTokens(db: SupabaseClient): Promise<number> {
  const { data } = await db.from("llm_calls").select("prompt_tokens, completion_tokens").eq("model_id", BIG).eq("status", "ok").gte("created_at", hoursAgo(24)).limit(1000);
  return data ? data.reduce((sum, c) => sum + (c.prompt_tokens ?? 0) + (c.completion_tokens ?? 0), 0) : Infinity;
}
export class ModelsBusy extends Error {}

export async function llm(
  db: SupabaseClient, agentId: string, system: string, user: string,
  opts: { tier?: "decide" | "routine"; effort?: "low" | "medium" | "high"; max?: number; history?: Turn[]; patience?: number } = {},
): Promise<Json> {
  const key = await secret("GROQ_API_KEY");
  if (!key) throw new ModelsBusy("مفيش مفتاح Groq");
  const { data: row } = await db.from("company_settings").select("value").eq("key", "model_cooldown").maybeSingle();
  const cooldown = { ...((row?.value ?? {}) as Record<string, number>) };
  for (const model of CHAIN[opts.tier ?? "routine"]) {
    if ((cooldown[model] ?? 0) > Date.now()) continue;
    if (model === BIG && opts.tier !== "decide" && await bigTokens(db) >= ROUTINE_BIG_TOKENS) continue;
    const gpt = model.includes("gpt-oss");
    const started = Date.now();
    let status = "ok", text = "";
    let usage: { prompt_tokens?: number; completion_tokens?: number } = {};
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model, temperature: 0.5,
          messages: [{ role: "system", content: system }, ...(opts.history ?? []), { role: "user", content: user }],
          max_completion_tokens: (opts.max ?? 700) + (gpt ? 1500 : 0),
          response_format: { type: "json_object" },
          ...(gpt ? { reasoning_effort: opts.effort ?? "medium" } : { reasoning_format: "hidden" }),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429) {
        status = "rate_limited";
        cooldown[model] = Date.now() + Math.max(20, Number(res.headers.get("retry-after")) || 60) * 1000;
        await db.from("company_settings").upsert({ key: "model_cooldown", value: cooldown });
      } else if (!res.ok) status = `http_${res.status}`;
      else {
        const data = await res.json();
        usage = data?.usage ?? {};
        text = String(data?.choices?.[0]?.message?.content ?? "").trim();
      }
    } catch { status = "network_error"; }
    const out = parse(text);
    if (status === "ok" && !Object.keys(out).length) status = "bad_response";
    await db.from("llm_calls").insert({
      agent_id: agentId, provider: "groq", model_key: model === BIG ? "groq:big" : model === QWEN ? "groq:qwen" : "groq:small",
      model_id: model, is_fallback: model !== CHAIN[opts.tier ?? "routine"][0], status, latency_ms: Date.now() - started,
      prompt_tokens: usage.prompt_tokens ?? 0, completion_tokens: usage.completion_tokens ?? 0,
    });
    if (status === "ok") return out;
  }
  // حد مستني رد (الشات): لو موديل هيفضى بعد ثواني نستناه مرة واحدة
  const soonest = Math.min(...CHAIN[opts.tier ?? "routine"].map((m) => cooldown[m] ?? Infinity)) - Date.now();
  if (opts.patience && soonest < opts.patience) {
    await new Promise((r) => setTimeout(r, Math.max(0, soonest) + 500));
    return llm(db, agentId, system, user, { ...opts, patience: 0 });
  }
  throw new ModelsBusy("الموديلات مش متاحة دلوقتي");
}
