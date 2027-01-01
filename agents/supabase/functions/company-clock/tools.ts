// أدوات الفريق: كل أداة بتعمل حاجة حقيقية وترجّع دليلها. مفيش أداة بترجع «كلام».
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.118.0";
import { type Agent, type Json, ModelsBusy, clip, hoursAgo, line, llm, similar } from "./shared.ts";
import {
  CITIES, REQUIRED_HEADERS, auditHtml, badMessage, inMaintenance, leadsFrom, lockPackages, mobile, overpassQuery, waitingBookings, type PageFinding,
} from "./logic.ts";
import type { Waiting } from "./sitefacts.ts";
import { CLASSES, badDesign, cleanDesign, designPage } from "./design.ts";

export interface Ctx { db: SupabaseClient; agents: Map<string, Agent>; facts: Record<string, string>; today: string }
export interface Outcome { ok: boolean; changed: boolean; summary: string; evidence?: Json }
interface Tool { agent: string; needs: string; what: string; args?: string; everyHours?: number; run: (ctx: Ctx, args: Json) => Promise<Outcome> }

const SITE = "https://stratix.website";
const REPO = "fares907/stratix1";
const UA = { "User-Agent": "stratix-agents/2.0 (+https://stratix.website)" };
const get = (url: string, init: RequestInit = {}, ms = 20_000) =>
  fetch(url, { ...init, headers: { ...UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(ms) });
const github = async (path: string) => {
  const res = await get(`https://api.github.com/repos/${REPO}${path}`, { headers: { Accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`GitHub رجّع ${res.status}`);
  return await res.json();
};

/** احتياج من رئيس مجلس الإدارة: بيتسجل مرة واحدة طول ما هو مفتوح، ومايتكررش بعد ما يرد عليه بأسبوع */
export async function raiseNeed(ctx: Ctx, agentId: string, key: string, summary: string, details = "", link = ""): Promise<boolean> {
  const { data: before } = await ctx.db.from("approvals").select("id, status, created_at").eq("kind", "need").eq("payload->>key", key)
    .order("id", { ascending: false }).limit(1);
  const last = before?.[0];
  // اللي اتحل لوحده (executed) ورجع تاني مشكلة جديدة ولازم تتقال
  if (last && (last.status === "pending" || (last.status !== "executed" && Date.parse(last.created_at) > Date.now() - 7 * 86_400_000))) return false;
  const { error } = await ctx.db.from("approvals").insert({ agent_id: agentId, kind: "need", summary: line(summary, 300), payload: { key, details: clip(details, 1500), ...(link ? { link } : {}) }, reasons: [] });
  return !error;
}
const closeNeed = (ctx: Ctx, key: string) =>
  ctx.db.from("approvals").update({ status: "executed", decision_note: "اتحلّت", decided_at: new Date().toISOString() })
    .eq("kind", "need").eq("status", "pending").eq("payload->>key", key);

/** بيقفل كل احتياج مفتوح من نوع معين ماعدا اللي لسه قايم */
async function closeSolved(ctx: Ctx, prefix: string, stillOpen: (key: string) => boolean) {
  const { data } = await ctx.db.from("approvals").select("payload").eq("kind", "need").eq("status", "pending").like("payload->>key", `${prefix}%`);
  for (const n of data ?? []) { const key = String((n.payload as Json).key); if (!stillOpen(key)) await closeNeed(ctx, key); }
}

// ── المبيعات ─────────────────────────────────────────────
/** بيضيف اللي مش عندنا ومطلبش مانكلموش، ويرجّع اللي اتضاف */
async function addLeads<T extends { osm_id: string; phone: string }>(ctx: Ctx, leads: T[]): Promise<T[]> {
  const variants = leads.flatMap((l) => [l.phone, l.phone.replace("+20", "0")]);
  const [{ data: byId }, { data: byPhone }, { data: blocked }] = await Promise.all([
    ctx.db.from("leads").select("osm_id").in("osm_id", leads.map((l) => l.osm_id)),
    ctx.db.from("leads").select("phone").in("phone", variants),
    ctx.db.from("suppression_list").select("contact").in("contact", variants),
  ]);
  const ids = new Set((byId ?? []).map((k) => k.osm_id));
  const no = new Set([...(byPhone ?? []).map((k) => mobile(k.phone)), ...(blocked ?? []).map((b) => mobile(b.contact))]);
  const fresh = leads.filter((l) => !ids.has(l.osm_id) && !no.has(l.phone));
  if (fresh.length) {
    const { error } = await ctx.db.from("leads").insert(fresh);
    if (error) throw new Error(error.message);
  }
  return fresh;
}

async function scanCity(ctx: Ctx, args: Json): Promise<Outcome> {
  const { data: done } = await ctx.db.from("work_log").select("evidence, created_at").eq("action", "scan_city").eq("ok", true)
    .order("id", { ascending: false }).limit(200);
  const last = new Map<string, number>();
  for (const r of done ?? []) { const c = String((r.evidence as Json).city); if (!last.has(c)) last.set(c, Date.parse(r.created_at)); }
  const asked = Object.keys(CITIES).find((c) => c === String(args.city ?? "").trim());
  // المدينة اللي محدش دوّر فيها، وبعدها الأقدم
  const city = asked ?? Object.keys(CITIES).sort((a, b) => (last.get(a) ?? 0) - (last.get(b) ?? 0))[0];

  // محلات كفاية مستنية رسالة: مانكوّمش أكتر من اللي هنلحق نكلمه
  const { count: ready } = await ctx.db.from("leads").select("id", { count: "exact", head: true }).eq("status", "qualified");
  if (!asked && (ready ?? 0) >= 60) return { ok: true, changed: false, summary: `عندنا ${ready} محل جاهز في القايمة، فمش محتاج أدوّر على زيادة دلوقتي.`, evidence: { ready } };

  // قاعدة الأماكن عندنا الأول (places.py): فورية ومش بتقع
  const { data: stored } = await ctx.db.from("places").select("id, name, category, city, address, phone, social_url, lat, lon, priority")
    .eq("city", city).is("used_at", null).order("priority", { ascending: false }).order("confidence", { ascending: false }).limit(12);
  if (stored?.length) {
    const added = await addLeads(ctx, stored.map(({ id, ...p }) => ({ ...p, osm_id: id, email: null, status: "qualified", source: "overture", notes: "موبايل سليم، ومش مسجّل له موقع في بيانات الخرائط المفتوحة." })));
    await ctx.db.from("places").update({ used_at: new Date().toISOString() }).in("id", stored.map((p) => p.id));
    return {
      ok: true, changed: added.length > 0,
      summary: added.length ? `دوّرت في ${city}: ضفت ${added.length} محل بموبايل ومن غير موقع، أهمهم ${added.slice(0, 3).map((l) => l.name).join("، ")}.` : `دوّرت في ${city}: كل اللي طلعوا عندنا قبل كده.`,
      evidence: { city, added: added.length, names: added.map((l) => `${l.name} (${l.category})`) },
    };
  }

  let elements: unknown = null;
  const tries: string[] = [];
  const ask = async (url: string, keys: string[], ms: number): Promise<unknown[] | string> => {
    try {
      const res = await get(`${url}?${new URLSearchParams({ data: overpassQuery(CITIES[city], keys) })}`, { headers: { Accept: "application/json", "Accept-Language": "en" } }, ms);
      const text = await res.text();
      // السيرفر المزحوم بيرد بصفحة HTML ومعاها 200: ده مش «مفيش نتايج»
      if (res.ok && text.trimStart().startsWith("{")) return JSON.parse(text).elements ?? [];
      return res.ok ? "رد بصفحة خطأ" : String(res.status);
    } catch (e) { return (e as Error).name; }
  };
  for (const url of ["https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    const found = await ask(url, ["phone"], tries.length ? 25_000 : 40_000);
    if (typeof found === "string") { tries.push(`${new URL(url).host}: ${found}`); continue; }
    // المفاتيح الأقل استخدامًا زيادة خير: لو ماردّش بنكمل باللي معانا
    const more = await ask(url, ["contact:phone", "mobile"], 25_000);
    elements = [...found, ...(typeof more === "string" ? [] : more)];
    break;
  }
  if (!Array.isArray(elements)) return { ok: false, changed: false, summary: `سيرفرات الخريطة الأربعة مش بترد دلوقتي، هجرّب ${city} تاني بعد شوية.`, evidence: { city, names: tries } };
  const leads = leadsFrom(elements, city);
  const fresh = await addLeads(ctx, leads);
  return {
    ok: true, changed: fresh.length > 0,
    summary: fresh.length
      ? `دوّرت في ${city}: لقيت ${fresh.length} مكان جديد بموبايل ومن غير موقع، أهمهم ${fresh.slice(0, 3).map((l) => l.name).join("، ")}.`
      : `دوّرت في ${city}: ${elements.length} مكان على الخريطة، ومفيش جديد ينفعنا.`,
    evidence: { city, places: elements.length, usable: leads.length, added: fresh.length, names: fresh.slice(0, 10).map((l) => l.name) },
  };
}

const MAX_WAITING = 20;
const FOOTER = `فريق STRATIX — ${SITE}\nلو مش حابب نتواصل معاك تاني، رد بكلمة "إلغاء" ومش هنبعتلك تاني.`;

async function writeMessage(ctx: Ctx, args: Json): Promise<Outcome> {
  const { count: waiting } = await ctx.db.from("outreach_messages").select("id", { count: "exact", head: true }).eq("status", "draft").eq("direction", "out");
  if ((waiting ?? 0) >= MAX_WAITING && !args.lead_id) {
    const isNew = await raiseNeed(ctx, "outreach", "send-drafts", `فيه ${waiting} رسالة واتساب جاهزة ومراجَعة مستنية تتبعت من صفحة البريد`,
      "كل رسالة ليها زرار بيفتح واتساب بالكلام جاهز. وقفنا كتابة رسايل جديدة لحد ما دول يتبعتوا.");
    return { ok: true, changed: isNew, summary: `عندنا ${waiting} رسالة جاهزة، فمش هكتب زيادة لحد ما تتبعت.`, evidence: { waiting } };
  }
  const { data: drafted } = await ctx.db.from("outreach_messages").select("lead_id").eq("direction", "out");
  const has = new Set((drafted ?? []).map((d) => d.lead_id));
  let query = ctx.db.from("leads").select("id, name, category, city, address, phone, social_url, priority").not("phone", "is", null);
  query = args.lead_id ? query.eq("id", Number(args.lead_id)) : query.eq("status", "qualified");
  const { data: leads } = await query.order("priority", { ascending: false }).order("id").limit(300);
  // محل رسالته ماعدّتش المراجعة النهارده: ندخل على اللي بعده بدل ما نفضل واقفين عنده
  const { data: stuck } = await ctx.db.from("work_log").select("evidence").eq("action", "write_message").eq("ok", false).gte("created_at", hoursAgo(24)).order("id", { ascending: false }).limit(100);
  const skip = new Set((stuck ?? []).map((s) => Number((s.evidence as Json).lead_id)));
  // لو الموديلات خلصت في نص الشغل، بنكمّل من نفس المسودة بدل ما نبدأ من الأول
  const saved = ((stuck?.[0]?.evidence ?? {}) as Json).draft as { lead_id: number; body: string } | undefined;
  let lead = (saved && !args.lead_id && !has.has(saved.lead_id) ? (leads ?? []).find((l) => l.id === saved.lead_id && mobile(l.phone)) : undefined) ?? (leads ?? []).find((l) => (args.lead_id || (!has.has(l.id) && !skip.has(l.id))) && mobile(l.phone));
  let followUp = false;
  if (!lead) {
    // متابعة واحدة بس للي اتبعتله من 4 أيام لشهر ومردّش
    const { data: silent } = await ctx.db.from("leads").select("id, name, category, city, address, phone, social_url, priority").eq("status", "contacted").limit(300);
    const { data: thread } = await ctx.db.from("outreach_messages").select("lead_id, direction, status, sent_at").in("lead_id", (silent ?? []).map((l) => l.id));
    lead = (silent ?? []).find((l) => {
      const mine = (thread ?? []).filter((m) => m.lead_id === l.id && m.status !== "superseded");
      return mine.length === 1 && mine[0].status === "sent" && mine[0].sent_at < hoursAgo(96) && mine[0].sent_at > hoursAgo(720) && mobile(l.phone);
    });
    followUp = Boolean(lead);
  }
  if (!lead) return { ok: true, changed: false, summary: "مفيش محل جديد محتاج رسالة دلوقتي.", evidence: { waiting } };

  const { data: recent } = await ctx.db.from("outreach_messages").select("body").eq("direction", "out").order("id", { ascending: false }).limit(5);
  const old = (recent ?? []).map((r) => String(r.body).split("\n\nفريق STRATIX")[0]);
  const writer = ctx.agents.get("writer")!;
  const system = `انتِ ${writer.name}، بتكتبي أول رسالة واتساب من شركة STRATIX (تصميم مواقع في مصر) لصاحب نشاط. ${clip(writer.instructions, 400)}\n` +
    "عامية مصرية محترمة وطبيعية زي بني آدم بيكتب بإيده. 4 لـ 6 سطور قصيرة، من 200 لـ 500 حرف.\n" +
    "الترتيب: تحية باسم المكان، ثم فايدة واحدة محددة للنشاط ده بالذات (مثال: العيادة: المواعيد والحجز، المطعم: المنيو والمكان والطلب، الورشة: الخدمات والصور)، ثم إن الأسعار بتبدأ من 2000 جنيه، ثم سؤال واحد سهل الرد عليه.\n" +
    "ممنوع: خصم، «مجانًا»، ضمان، أول مركز، ميعاد تسليم، أي رقم غير 2000، أي لينك، أعمال سابقة، وعد بنتيجة (زي زيادة الحجوزات أو المبيعات)، الجزم إن مالهمش موقع (قولي «مالقيناش لكم موقع»)، ادعاء إنك زرت المكان أو زبون عنده، وأي كلام مش مؤكد عن المكان.";
  const ask = `المكان: ${lead.name} (اكتبي الاسم بنفس حروفه دي، ومن غير ترجمة)\nالنشاط: ${String(lead.category).replace("shop:", "محل ")}\nالمدينة: ${lead.city}${lead.address ? `، ${lead.address}` : ""}\n` +
    (followUp ? "دي متابعة: بعتنالهم رسالة قبل كده ومردّوش. فكّريهم بلطف بفايدة مختلفة، ومن غير عتاب.\n" : "") +
    `المؤكد بس: مالقيناش له موقع مسجّل على الخريطة.${lead.social_url ? " وعنده صفحة سوشيال." : ""}\n` +
    (old.length ? `رسايل سابقة (ماتقلّديش جملها):\n${old.map((o) => `- ${line(o, 160)}`).join("\n")}\n` : "") +
    'ردي بـ JSON: {"message": "نص الرسالة بسطورها"}';
  const check = (text: string) => badMessage(text, lead!.name) ?? (old.some((o) => similar(o, text) > 0.75) ? "شبه رسالة اتبعتت قبل كده" : "");
  const tidy = (text: unknown) => clip(text, 900).replace(/[*_#`]/g, "");
  let body = saved && saved.lead_id === lead.id ? saved.body : "", why = body ? check(body) : "لسه ماتكتبتش";
  try {
    for (let i = 0; i < 2 && why; i++) {
      body = tidy((await llm(ctx.db, "writer", system, ask + (body ? `\n\nالمحاولة اللي فاتت اترفضت: ${why}. صلّحيها:\n${body}` : ""), { max: 600 })).message);
      why = check(body);
    }
    if (!why) {
      // سلمى بتراجع زي صاحب المحل ما هيقراها، وبتصلّح بنفسها في نفس الخطوة
      const verdict = await llm(ctx.db, "critic",
        "انتي سلمى، بتراجعي رسايل المبيعات قبل ما تطلع. دققي في: عربي مكسور أو كلمة غلط، معلومة متألفة عن المكان، كلام إعلانات محفوظ، فايدة مش مناسبة للنشاط. لو فيها مشكلة صلّحيها بنفسك بأقل تغيير. ردي بـ JSON بس.\nالقواعد اللي الرسالة ماشية عليها:\n" + system,
        `المكان: ${lead.name} (${lead.category})\nالرسالة:\n${body}\n\n{"ok": true أو false, "problem": "المشكلة في جملة أو فاضي", "fixed": "الرسالة كاملة بعد التصليح لو ok بـ false"}`, { max: 700, effort: "low" });
      if (verdict.ok !== true) {
        const fixed = tidy(verdict.fixed);
        why = fixed ? check(fixed) : line(verdict.problem, 200) || "المراجعة ماكملتش";
        if (!why) body = fixed;
      }
    }
  } catch (e) {
    if (!(e instanceof ModelsBusy)) throw e;
    return { ok: false, changed: false, summary: `الحد المجاني للموديلات خلص مؤقتًا، ورسالة ${lead.name} هتكمل لما يرجع.`, evidence: { busy: true, ...(body && !why ? { draft: { lead_id: lead.id, body } } : {}) } };
  }
  if (why) return { ok: false, changed: false, summary: `رسالة ${lead.name} ماعدّتش المراجعة (${why})، هحاول تاني بعدين.`, evidence: { lead_id: lead.id, why } };
  const { error } = await ctx.db.from("outreach_messages").insert({
    lead_id: lead.id, agent_id: "writer", channel: "whatsapp", direction: "out", status: "draft", body: `${body}\n\n${FOOTER}`,
  });
  if (error) throw new Error(error.message);
  return { ok: true, changed: true, summary: `كتبت ${followUp ? "متابعة" : "رسالة"} لـ«${lead.name}» (${lead.city})، وسلمى راجعتها، وجاهزة للإرسال من صفحة البريد.`, evidence: { lead_id: lead.id, name: lead.name, message: body } };
}

// هاني: بيراجع القايمة كلها، واللي مانقدرش نكلمه بيتشال من طابور الكتابة
async function reviewLeads(ctx: Ctx): Promise<Outcome> {
  const { data } = await ctx.db.from("leads").select("id, name, phone, status").in("status", ["new", "qualified"]).order("id").limit(1000);
  const { data: blocked } = await ctx.db.from("suppression_list").select("contact");
  const no = new Set((blocked ?? []).map((b) => b.contact)), seen = new Set<string>();
  const reject: string[] = [], accept: number[] = [];
  for (const l of data ?? []) {
    const phone = mobile(l.phone);
    const why = !phone ? "مفيش رقم موبايل ينفع واتساب" : seen.has(phone) ? "رقم متكرر مع محل تاني" : no.has(phone) ? "طلب مانكلموش" : null;
    if (phone) seen.add(phone);
    if (why) { await ctx.db.from("leads").update({ status: "rejected", notes: why }).eq("id", l.id); reject.push(l.name); }
    else if (l.status === "new") accept.push(l.id);
  }
  if (accept.length) await ctx.db.from("leads").update({ status: "qualified" }).in("id", accept);
  const total = data?.length ?? 0;
  return {
    ok: true, changed: reject.length + accept.length > 0,
    summary: `راجعت ${total} محل في القايمة: ${total - reject.length} نقدر نكلمهم على واتساب${reject.length ? `، وشلت ${reject.length} رقمهم مش نافع` : ""}.`,
    evidence: { total, rejected: reject.slice(0, 20), accepted: accept.length },
  };
}

async function pipeline(ctx: Ctx): Promise<Outcome> {
  const count = async (status: string) => (await ctx.db.from("leads").select("id", { count: "exact", head: true }).eq("status", status)).count ?? 0;
  const [qualified, contacted, replied, interested, won] = await Promise.all(["qualified", "contacted", "replied", "interested", "won"].map(count));
  const { count: ready } = await ctx.db.from("outreach_messages").select("id", { count: "exact", head: true }).eq("status", "draft").eq("direction", "out");
  const { data: sent } = await ctx.db.from("outreach_messages").select("lead_id, sent_at").eq("status", "sent").eq("direction", "out");
  const week = (sent ?? []).filter((s) => s.sent_at && s.sent_at > hoursAgo(168)).length;
  if ((ready ?? 0) >= 5) {
    await raiseNeed(ctx, "outreach", "send-drafts", `فيه ${ready} رسالة واتساب جاهزة ومراجَعة مستنية تتبعت من صفحة البريد`, "كل رسالة ليها زرار بيفتح واتساب بالكلام جاهز.");
  } else if (!ready) await closeNeed(ctx, "send-drafts");
  return {
    ok: true, changed: false,
    summary: `العملاء المحتملين: ${qualified} جاهزين للكتابة، ${ready ?? 0} رسالة مستنية الإرسال، ${week} اتبعتوا الأسبوع ده، ${contacted} مستنيين رد، ${replied + interested} ردّوا، ${won} اتفقوا.`,
    evidence: { qualified, ready, sent_week: week, contacted, replied, interested, won },
  };
}

async function customers(ctx: Ctx): Promise<Outcome> {
  let waiting: Waiting[];
  try { waiting = JSON.parse(ctx.facts._waiting) as Waiting[]; }
  catch {
    // الموقع ماردّش من شوية: بنشتغل بآخر نص متسجل
    waiting = waitingBookings(ctx.facts.projects ?? ctx.facts.support ?? "", ctx.today).map((b) => ({ key: `booking:${b.id}`, label: `حجز جديد من ${b.name} (${b.id})`, days: b.days, reply: "" }));
  }
  if (ctx.facts.projects ?? ctx.facts.support) for (const kind of ["booking:", "contact:"]) await closeSolved(ctx, kind, (key) => waiting.some((w) => w.key === key));
  let raised = 0;
  for (const w of waiting) if (await raiseNeed(ctx, "support", w.key, w.label, w.reply ? `الرد جاهز، انسخه وابعته: ${w.reply}` : "", `${SITE}/admin`)) raised++;
  return waiting.length
    ? { ok: true, changed: raised > 0, summary: `${waiting.length} عميل مستني رد: ${waiting.slice(0, 5).map((w) => `${w.label}${w.days ? ` من ${w.days} يوم` : " النهارده"}`).join("؛ ")}. جهّزت الرد وبلّغت بيه.`, evidence: { waiting } }
    : { ok: true, changed: false, summary: "راجعت الحجوزات وطلبات التواصل، ومفيش حد مستني رد." };
}

// ── الموقع ───────────────────────────────────────────────
async function checkSite(ctx: Ctx): Promise<Outcome> {
  const pages: Json[] = [];
  const bad: string[] = [];
  let closed = false;
  for (const [path, label] of [["/", "الرئيسية"], ["/en", "النسخة الإنجليزي"], ["/track", "تتبّع الطلب"], ["/pay", "الدفع"], ["/hq/", "لوحة الفريق"], ["/sitemap.xml", "خريطة الموقع"], ["/api/health", "قاعدة البيانات"]]) {
    let status = 0, ms = 0, ok = false;
    for (let i = 0; i < 2 && !ok; i++) {
      const started = Date.now();
      try {
        const res = await get(SITE + path, {}, 8_000);
        const text = await res.text();
        ms = Date.now() - started; status = res.status;
        if (inMaintenance(status, text)) { closed = true; break; }
        ok = path === "/api/health" ? text.includes('"ok":true') : res.ok && (path.endsWith(".xml") ? text.includes("<urlset") : text.includes("STRATIX"));
      } catch { ms = Date.now() - started; status = 0; }
    }
    pages.push({ path, status, ms, ok });
    if (!ok) bad.push(`${label} (${status || "مابتردش"})`);
    else if (ms > 3000) bad.push(`${label} بطيئة (${(ms / 1000).toFixed(1)} ثانية)`);
  }
  const avg = Math.round(pages.reduce((n, p) => n + Number(p.ms), 0) / pages.length);
  await ctx.db.from("site_checks").insert({ kind: "quick", ok: !bad.length, details: pages.map((p) => ({ owner: "uptime", severity: p.ok ? "ok" : "critical", text: `${p.path}: ${p.status} في ${p.ms} مللي ثانية` })) });
  const down = pages.filter((p) => !p.ok).map((p) => p.path);
  // زرار الصيانة بيتنسي مفتوح: تنبيه باسمه كل يوم لحد ما يتقفل، مش «عطل 503»
  const downKey = closed ? `down:maintenance:${ctx.today}` : `down:${down.join(",")}`;
  await closeSolved(ctx, "down:", (key) => down.length > 0 && key === downKey);
  if (closed) {
    const isNew = await raiseNeed(ctx, "uptime", downKey, "الموقع مقفول على العملاء: وضع الصيانة مفتوح",
      "ده مش عطل. الزوار شايفين صفحة «بنطوّر الموقع دلوقتي» ومحدش يقدر يحجز. لو خلصت، اقفل وضع الصيانة من لوحة الأدمن.", `${SITE}/admin`);
    return { ok: true, changed: isNew, summary: "الموقع مقفول على العملاء لأن وضع الصيانة مفتوح من لوحة الأدمن. ده مش عطل، وبيتفتح من نفس الزرار.", evidence: { pages, maintenance: true } };
  }
  if (down.length) await raiseNeed(ctx, "uptime", downKey, `فيه مشكلة في الموقع: ${bad.join("، ")}`);
  return bad.length
    ? { ok: true, changed: true, summary: `دخلت على ${pages.length} صفحات في الموقع ولقيت: ${bad.join("، ")}.`, evidence: { pages } }
    : { ok: true, changed: false, summary: `دخلت على ${pages.length} صفحات في الموقع وكلها شغالة، متوسط الرد ${avg} مللي ثانية.`, evidence: { pages, avg } };
}

async function checkSecurity(ctx: Ctx): Promise<Outcome> {
  const bad: string[] = [], good: string[] = [];
  const home = await get(SITE);
  await home.body?.cancel();
  const missing = Object.entries(REQUIRED_HEADERS).filter(([h]) => !home.headers.has(h)).map(([, n]) => n);
  missing.length ? bad.push(`حمايات ناقصة: ${missing.join("، ")}`) : good.push("حمايات المتصفح الخمسة شغالة");
  const exposed: string[] = [];
  const secretPaths = ["/.env", "/.git/config", "/.git/HEAD", "/package.json", "/pnpm-lock.yaml", "/server/_core/index.ts", "/backup.sql", "/drizzle.config.ts", "/dist/index.js"];
  for (const p of secretPaths) {
    const r = await get(SITE + p, { redirect: "manual" }).catch(() => null);
    if (r?.status === 200 && !/<html|<!doctype/i.test((await r.text()).slice(0, 500))) exposed.push(p);
  }
  exposed.length ? bad.push(`ملفات سرّية مكشوفة: ${exposed.join("، ")}`) : good.push(`${secretPaths.length} ملفات سرّية جرّبت أفتحها وكلها مقفولة`);
  // من غير تسجيل دخول: لوحة الأدمن وأرقام الشركة لازم يرفضوا
  for (const p of ["/api/trpc/adminBookings.stats", "/api/trpc/adminLedger.stats", "/api/agents/facts"]) {
    const r = await get(SITE + p).catch(() => null);
    await r?.body?.cancel();
    if (r?.status === 200) bad.push(`${p} بيرد من غير تسجيل دخول`);
  }
  if (!bad.some((b) => b.includes("من غير تسجيل"))) good.push("بيانات الإدارة بترفض أي حد من غير تسجيل دخول");
  const vulnerable: Json[] = [];
  const lock = await get(`https://raw.githubusercontent.com/${REPO}/main/pnpm-lock.yaml`);
  const packages = lock.ok ? lockPackages(await lock.text()) : [];
  if (packages.length) {
    const res = await get("https://api.osv.dev/v1/querybatch", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ queries: packages.slice(0, 1000).map((p) => ({ package: { name: p.name, ecosystem: "npm" }, version: p.version })) }),
    }, 40_000);
    if (res.ok) ((await res.json()).results as Json[]).forEach((r, i) => { if ((r?.vulns as unknown[])?.length) vulnerable.push({ ...packages[i], ids: (r.vulns as Json[]).map((v) => v.id) }); });
    vulnerable.length ? bad.push(`${vulnerable.length} مكتبة فيها ثغرة معروفة: ${vulnerable.slice(0, 5).map((v) => `${v.name} ${v.version}`).join("، ")}`) : good.push(`${packages.length} مكتبة اتفحصت ومفيش ثغرة معروفة`);
  } else bad.push("ماقدرتش أقرا قايمة المكتبات");
  await ctx.db.from("site_checks").insert({ kind: "full", ok: !bad.length, details: [...bad.map((t) => ({ owner: "security", severity: "critical", text: t })), ...good.map((t) => ({ owner: "security", severity: "ok", text: t }))] });
  if (exposed.length || vulnerable.length) await raiseNeed(ctx, "security", vulnerable.length ? "vulnerable-packages" : "exposed-files", bad.join("؛ "), JSON.stringify(vulnerable.slice(0, 20)));
  else { await closeNeed(ctx, "vulnerable-packages"); await closeNeed(ctx, "exposed-files"); }
  return { ok: true, changed: bad.length > 0, summary: bad.length ? `فحصت أمان الموقع ولقيت: ${bad.join("؛ ")}.` : `فحصت أمان الموقع: ${good.join("، ")}.`, evidence: { bad, good, vulnerable, packages: packages.length } };
}

async function auditPages(ctx: Ctx): Promise<Outcome> {
  const findings: PageFinding[] = [];
  for (const path of ["/", "/en"]) {
    const res = await get(SITE + path);
    const html = await res.text();
    // صفحة الصيانة مالهاش وصف ولا صورة عن قصد: مراجعتها بتطلّع ملاحظات غلط
    if (inMaintenance(res.status, html)) return { ok: true, changed: false, summary: "ماراجعتش الصفحات لأن الموقع مقفول بوضع الصيانة.", evidence: { maintenance: true } };
    findings.push(...auditHtml(html, path));
  }
  // محدش في الفريق بيلمس كود الموقع: الملاحظة بتوصل لصاحب الشركة وهو يقرر
  await closeSolved(ctx, "audit:", (key) => findings.some((f) => key === `audit:${f.key}`));
  let raised = false;
  for (const f of findings.slice(0, 3)) raised = await raiseNeed(ctx, "developer", `audit:${f.key}`, `ملاحظة على الموقع: ${f.text}`, `الصفحة ${f.key.split(":")[0]}`) || raised;
  return findings.length
    ? { ok: true, changed: raised, summary: `راجعت الصفحة العربي والإنجليزي زي ما جوجل بيشوفهم: ${findings.map((f) => `${f.text} (${f.key.split(":")[0]})`).join("؛ ")}.`, evidence: { findings } }
    : { ok: true, changed: false, summary: "راجعت الصفحة العربي والإنجليزي زي ما جوجل بيشوفهم: العنوان والوصف والصور والبيانات المنظّمة كلها سليمة.", evidence: { findings } };
}

async function checkCode(ctx: Ctx): Promise<Outcome> {
  const pulls = (await github("/pulls?state=open&per_page=20")) as Json[];
  const rows: Json[] = [];
  for (const p of pulls.slice(0, 6)) {
    const runs = ((await github(`/commits/${(p.head as Json).sha}/check-runs`)).check_runs ?? []) as Json[];
    const failed = runs.filter((r) => r.conclusion === "failure").map((r) => r.name);
    rows.push({ number: p.number, title: line(p.title, 120), url: p.html_url, failed, pending: runs.some((r) => r.status !== "completed"), days: Math.floor((Date.now() - Date.parse(String(p.created_at))) / 86_400_000) });
  }
  const main = ((await github("/commits/main/check-runs")).check_runs ?? []) as Json[];
  const broken = main.filter((r) => r.conclusion === "failure").map((r) => String(r.name));
  const failing = rows.filter((r) => (r.failed as unknown[]).length), ready = rows.filter((r) => !(r.failed as unknown[]).length && !r.pending);
  let raised = false;
  await closeSolved(ctx, "merge:", (key) => pulls.some((p) => key === `merge:${p.number}`));
  for (const r of ready.filter((r) => Number(r.days) >= 1)) raised = await raiseNeed(ctx, "reviewer", `merge:${r.number}`, `تعديل جاهز على الموقع مستني موافقتك: ${r.title}`, String(r.url)) || raised;
  const parts = [
    broken.length ? `الاختبارات على النسخة الأساسية واقعة (${broken.join("، ")})` : "الاختبارات على النسخة الأساسية ناجحة",
    `${rows.length} تعديل مفتوح`, ...(failing.length ? [`${failing.length} منهم اختباراته واقعة (${failing.map((r) => `#${r.number}`).join("، ")})`] : []),
    ...(ready.length ? [`${ready.length} جاهز للنشر (${ready.map((r) => `#${r.number}`).join("، ")})`] : []),
  ];
  return { ok: true, changed: raised || broken.length > 0, summary: `راجعت كود الموقع على GitHub: ${parts.join("، ")}.`, evidence: { pulls: rows, broken } };
}

async function checkDomain(ctx: Ctx): Promise<Outcome> {
  const res = await get("https://rdap.org/domain/stratix.website");
  if (!res.ok) throw new Error(`RDAP ${res.status}`);
  const event = ((await res.json()).events as Json[]).find((e) => e.eventAction === "expiration");
  if (!event) return { ok: false, changed: false, summary: "ماقدرتش أعرف تاريخ انتهاء الدومين." };
  const days = Math.floor((Date.parse(String(event.eventDate)) - Date.now()) / 86_400_000);
  if (days < 45) await raiseNeed(ctx, "infra", "domain-renewal", `دومين stratix.website هيخلص بعد ${days} يوم، جدّده`);
  return { ok: true, changed: days < 45, summary: `الدومين stratix.website ساري ${days} يوم (لحد ${String(event.eventDate).slice(0, 10)}).`, evidence: { days, until: event.eventDate } };
}

const fromFacts = (key: string, action: string, label: string) => async (ctx: Ctx): Promise<Outcome> => {
  const text = ctx.facts[key];
  if (!text) return { ok: false, changed: false, summary: `${label}: الأرقام مش متاحة دلوقتي.` };
  const { data } = await ctx.db.from("work_log").select("evidence").eq("action", action).eq("ok", true).order("id", { ascending: false }).limit(1);
  const changed = (data?.[0]?.evidence as Json | undefined)?.text !== text;
  return { ok: true, changed, summary: `${label}: ${line(text, 700)}`, evidence: { text, at: ctx.facts._at } };
};

async function writeDocument(ctx: Ctx, args: Json): Promise<Outcome> {
  const title = line(args.title ?? args.request, 200);
  if (!title) return { ok: false, changed: false, summary: "مفيش عنوان للمطلوب." };
  const agent = ctx.agents.get(String(args._agent)) ?? ctx.agents.get("ceo")!;
  const { data: log } = await ctx.db.from("work_log").select("agent_id, summary, created_at").order("id", { ascending: false }).limit(25);
  const known = `أرقامك: ${clip(ctx.facts[agent.id] ?? ctx.facts.ceo, 1600)}\n\nآخر شغل اتعمل فعلًا:\n${(log ?? []).map((l) => `- ${ctx.agents.get(l.agent_id)?.name}: ${line(l.summary, 220)}`).join("\n")}`;
  const system = `انت ${agent.name}، ${agent.title} في STRATIX (تصميم مواقع في مصر، الأسعار من 2000 لـ 3000 جنيه). بتكتب لرئيس مجلس الإدارة بفصحى واضحة ومهنية. كل رقم أو حدث لازم يكون من البيانات، واللي مش موجود قول إنه مش متاح. رد بـ JSON بس.`;
  const draft = await llm(ctx.db, agent.id, system, `المطلوب: ${title}\n${clip(args.details, 1500)}\n\nالبيانات:\n${known}\n\nاكتب المستند كامل وجاهز للاستخدام: {"document": "..."}`, { tier: "decide", effort: "high", max: 2200 });
  let text = clip(draft.document, 8000);
  if (text.length < 60) throw new Error("مستند فاضي");
  const review = await llm(ctx.db, "critic", "انتي سلمى الناقدة. قارني المستند بالبيانات وصلّحي أي رقم أو حدث مش موجود فيها، وأي وعد مش واقعي، وأي نقص عن المطلوب. رد بـ JSON بس.",
    `المطلوب: ${title}\n\nالبيانات:\n${known}\n\nالمستند:\n${text}\n\n{"final": "النسخة النهائية كاملة"}`, { max: 2200 }).catch(() => ({} as Json));
  const fixed = clip(review.final, 8000);
  if (fixed.length > text.length * 0.6) text = fixed;
  return { ok: true, changed: true, summary: `كتبت «${title}» وراجعته سلمى.`, evidence: { document: text } };
}

// ── أحمد: تصميمات للعرض ──────────────────────────────────
async function makeDesign(ctx: Ctx, args: Json): Promise<Outcome> {
  let request = clip(args.request ?? args.title, 1200);
  // نسخة معدّلة من تصميم قديم: صاحب الشركة كتب ملاحظته عليه
  let previous = "";
  if (Number(args.base)) {
    const { data } = await ctx.db.from("approvals").select("payload").eq("kind", "design").eq("id", Number(args.base)).maybeSingle();
    const old = (data?.payload ?? {}) as Json;
    previous = clip(old.body_html, 9000);
    request = `${clip(old.request, 700)}\nالتعديل المطلوب على النسخة اللي فاتت: ${clip(args.note, 600)}`;
  }
  if (!request.trim()) return { ok: false, changed: false, summary: "محتاج أعرف التصميم المطلوب لإيه." };
  const dev = ctx.agents.get("developer")!;
  const system = `انت ${dev.name}، مصمم مواقع في STRATIX (تصميم مواقع في مصر لأصحاب الأنشطة، الأسعار من 2000 لـ 3000 جنيه). بتعمل تصميم كامل لصفحة أو جزء منها عشان صاحب الشركة يتفرج عليه ويقرر.\n` +
    `الشكل الأساسي (خلفية غامقة وتدرّج بنفسجي ووردي وسماوي) جاهز، استخدم الكلاسات دي: ${CLASSES}. ممنوع <style> و style=، لأنهم بيتشالوا. لفّ كل جزء من الصفحة في header أو section، وابدأ كل section بـ h2.\n` +
    "التصميم: فكرة واضحة، ترتيب بيمشّي الزائر لخطوة واحدة، كلام حقيقي قصير ومقنع بالعربي، ومسافات مريحة على الموبايل. الأقسام اللي الطلب محتاجها بس.\n" +
    "ممنوع: جافاسكريبت، لينكات، صور من برّه (استخدم .frame)، عدد عملاء أو نسب أو سنين خبرة، آراء عملاء، أي سعر برّه 2000 لـ 3000 جنيه.\n" +
    `رد بـ JSON بس، وجوه الـ html استخدم علامة ' للخصائص: {"title": "اسم التصميم", "idea": "فكرته في جملة", "html": "محتوى الـ body"}`;
  let html = "", title = "", idea = "", why = "";
  for (let i = 0; i < 2; i++) {
    const out = await llm(ctx.db, "developer", system,
      `المطلوب: ${request}${previous ? `\n\nالنسخة اللي فاتت (عدّل عليها وماتبدأش من الأول):\n${previous}` : ""}${why ? `\n\nالمحاولة اللي فاتت اترفضت: ${why}. ابعت التصميم كامل بعد ما تصلّح ده.` : ""}`,
      { tier: "decide", effort: "low", max: 3600 });
    html = cleanDesign(out.html);
    title = line(out.title, 90) || line(request, 90);
    idea = line(out.idea, 300);
    why = badDesign(html) ?? "";
    if (!why) break;
  }
  if (why) return { ok: false, changed: false, summary: `تصميم «${title}» ماطلعش بمستوى يتعرض (${why}).`, evidence: { why } };
  const { data, error } = await ctx.db.from("approvals").insert({
    agent_id: "developer", kind: "design", summary: `تصميم للعرض: ${title}`, reasons: [],
    payload: { request, idea, body_html: html, html: designPage(html) },
  }).select("id").single();
  if (error) throw new Error(error.message);
  return { ok: true, changed: true, summary: `عملت تصميم «${title}»، وتقدر تتفرج عليه من صفحة «مستنيك». ده عرض بس، والموقع نفسه ماتغيّرش.`, evidence: { design: data.id, idea } };
}

export const TOOLS: Record<string, Tool> = {
  scan_city: { agent: "scout", needs: "osm_search", what: "يدوّر في مدينة على أماكن مالهاش موقع ويضيفها للقايمة", args: `city: ${Object.keys(CITIES).join("، ")}`, everyHours: 1.5, run: scanCity },
  review_leads: { agent: "qualifier", needs: "update_leads", what: "يراجع قايمة المحلات ويشيل اللي رقمه مش نافع أو متكرر", everyHours: 12, run: reviewLeads },
  write_message: { agent: "writer", needs: "draft_message", what: "يكتب رسالة واتساب لمحل من القايمة ويراجعها ويجهّزها للإرسال", args: "lead_id (اختياري)", everyHours: 1, run: writeMessage },
  pipeline: { agent: "outreach", needs: "read_leads", what: "يعدّ العملاء المحتملين في كل مرحلة ويطلب إرسال الجاهز", everyHours: 6, run: pipeline },
  customers: { agent: "support", needs: "view_bookings", what: "يراجع الحجوزات وطلبات التواصل الجديدة، ويجهّز الرد وينبّه عليها فورًا", everyHours: 2, run: customers },
  check_site: { agent: "uptime", needs: "web_check", what: "يدخل على كل صفحات الموقع ويقيس سرعتها ويتأكد إنها شغالة", everyHours: 2, run: checkSite },
  check_security: { agent: "security", needs: "web_check", what: "يفحص حماية الموقع والملفات السرّية وثغرات المكتبات", everyHours: 24, run: checkSecurity },
  audit_pages: { agent: "developer", needs: "web_check", what: "يراجع صفحات الموقع زي جوجل، وأي عيب يبلّغ بيه", everyHours: 24, run: auditPages },
  make_design: { agent: "developer", needs: "make_design", what: "يعمل تصميم لصفحة أو جزء من الموقع ويعرضه على رئيس مجلس الإدارة يتفرج عليه (عرض بس، ومابيغيّرش الموقع)", args: "request: التصميم المطلوب بالتفصيل", run: makeDesign },
  check_code: { agent: "reviewer", needs: "read_repo", what: "يراجع التعديلات المفتوحة والاختبارات على GitHub", everyHours: 12, run: checkCode },
  check_domain: { agent: "infra", needs: "read_infra", what: "يعرف الدومين هيخلص إمتى", everyHours: 72, run: checkDomain },
  finance: { agent: "finance", needs: "view_finance", what: "يقرا أرقام الدخل والمصاريف والتحصيل", everyHours: 24, run: fromFacts("finance", "finance", "الحسابات") },
  traffic: { agent: "analytics", needs: "view_stats", what: "يقرا عدد زوار الموقع النهارده ومصدرهم", everyHours: 4, run: fromFacts("analytics", "traffic", "الزوار") },
  projects: { agent: "projects", needs: "view_bookings", what: "يقرا الحجوزات ومراحل المشاريع", everyHours: 12, run: fromFacts("projects", "projects", "المشاريع") },
  write_document: { agent: "*", needs: "", what: "يكتب مستند (تقرير، خطة، نص) من البيانات الحقيقية", args: "title, details", run: writeDocument },
};
export const catalog = () => Object.entries(TOOLS)
  .map(([k, t]) => `- ${k} (${t.agent === "*" ? "أي موظف" : t.agent}): ${t.what}${t.args ? ` | ${t.args}` : ""}`).join("\n");

/** بيشغّل أداة ويسجّل اللي حصل فعلًا، نجح أو فشل */
export async function runTool(ctx: Ctx, action: string, args: Json, by?: string, taskId: number | null = null): Promise<Outcome> {
  const tool = TOOLS[action];
  if (!tool) return { ok: false, changed: false, summary: `مفيش أداة اسمها ${action}` };
  const who = tool.agent === "*" ? (by && ctx.agents.has(by) ? by : "ceo") : tool.agent;
  const agent = ctx.agents.get(who);
  if (!agent || agent.status !== "active") return { ok: false, changed: false, summary: `${agent?.name ?? who} موقوف عن الشغل دلوقتي.` };
  if (tool.needs && !(agent.tools ?? []).some((t) => t === tool.needs || t === "read_all")) return { ok: false, changed: false, summary: `${agent.name} مش معاه صلاحية للحاجة دي.` };
  let out: Outcome;
  try { out = await tool.run(ctx, { ...args, _agent: who }); }
  catch (e) { out = { ok: false, changed: false, summary: `${tool.what}: ماكملتش (${line((e as Error).message, 160)}).`, evidence: { busy: e instanceof ModelsBusy } }; }
  await ctx.db.from("work_log").insert({ agent_id: who, action, ok: out.ok, changed: out.changed, summary: line(out.summary, 1200), evidence: out.evidence ?? {}, task_id: taskId });
  return out;
}
