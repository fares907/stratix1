// ساعة الشركة: محرك شغل الفريق.
//
// pg_cron بينادي الدالة دي كل دقيقتين (بسر محفوظ في Supabase Vault)، وكل نداء بيعمل خطوة واحدة بالترتيب:
//   1) اجتماع الصبح (8) أو آخر اليوم (4) لو جه ميعاده.
//   2) طلبات رئيس مجلس الإدارة، وبعدها مهام الاجتماعات.
//   3) الشغل الثابت: كل أداة ليها ميعاد (tools.ts) وبتشتغل من غير ما حد يطلب.
//
// القاعدة: مفيش مهمة بتتقفل «خلصت» غير لو أداة اشتغلت فعلًا وسجّلت دليلها في work_log. اللي مالوش أداة
// بيتسجل «واقف» وبيتطلب من رئيس مجلس الإدارة مرة واحدة، بدل ما الموظف يكتب كلام كإنه عمله.
//
// الشات بينادي نفس الدالة بـ {"run": {action, args, agent_id}} عشان الموظف يشتغل قدام رئيس مجلس الإدارة.
// زرار «إيقاف الكل» بيوقف ده كله.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.118.0";
import { type Agent, type Json, ModelsBusy, cairo, cairoDate, clip, dueDate, hoursAgo, line, list, llm, secret, similar, spoken } from "./shared.ts";
import { currentWork } from "./logic.ts";
import { factsByAgent, siteSections, waitingCustomers } from "./sitefacts.ts";
import { TOOLS, type Ctx, type Outcome, catalog, raiseNeed, runTool } from "./tools.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const DAY_START = 8, DAY_END = 22, EVENING = 16, MAX_SPEAKERS = 6, MAX_TRIES = 3;

interface Shared extends Ctx { directives: string; name: (id: unknown) => string }
interface Log { agent_id: string; action: string; ok: boolean; changed: boolean; summary: string; created_at: string }

/** أرقام الموقع الحقيقية كل 10 دقايق. لو الموقع ماردّش بنكمّل بآخر أرقام عندنا */
async function freshFacts(db: SupabaseClient, agents: Agent[], old: Record<string, string>): Promise<Record<string, string>> {
  if (Date.now() - Date.parse(old._site_at ?? "") < 600_000) return old;
  try {
    const key = await secret("SITE_FACTS_KEY");
    if (!key) return old;
    const res = await fetch("https://stratix.website/api/agents/facts", { headers: { "x-clock-key": key, "User-Agent": "stratix-agents/2.0" }, signal: AbortSignal.timeout(12_000) });
    if (!res.ok) throw new Error(`الموقع رجّع ${res.status}`);
    const data = (await res.json()) as Json, at = new Date().toISOString();
    const value = { ...old, ...factsByAgent(siteSections(data), agents), _waiting: JSON.stringify(waitingCustomers(data)), _at: at, _site_at: at };
    await db.from("company_settings").upsert({ key: "latest_facts", value });
    return value;
  } catch (e) {
    console.error("site facts:", (e as Error).message);
    return old;
  }
}

/** عميل جديد وصل ولسه ماتبلّغش عنه: بيتعمل فورًا، ومن غير ما يستنى ميعاد المراجعة */
async function newCustomer(ctx: Shared): Promise<string | null> {
  let keys: string[] = [];
  try { keys = (JSON.parse(ctx.facts._waiting ?? "[]") as Array<{ key: string }>).map((w) => w.key); } catch { return null; }
  if (!keys.length || ctx.agents.get("support")?.status !== "active") return null;
  const { data } = await ctx.db.from("approvals").select("payload").eq("kind", "need").in("payload->>key", keys);
  const known = new Set((data ?? []).map((a) => (a.payload as Json).key));
  if (keys.every((k) => known.has(k))) return null;
  const out = await runTool(ctx, "customers", {});
  if (out.changed) await say(ctx, "support", out.summary);
  return "customers: new";
}

async function context(db: SupabaseClient): Promise<Shared> {
  const [roster, factsRow, notes] = await Promise.all([
    db.from("agents").select("id, name, title, department, status, duties, instructions, tools").neq("status", "fired"),
    db.from("company_settings").select("value").eq("key", "latest_facts").maybeSingle(),
    db.from("chats").select("agent_id, content").eq("role", "owner").gte("created_at", hoursAgo(72)).order("id", { ascending: false }).limit(12),
  ]);
  const agents = new Map(((roster.data ?? []) as Agent[]).map((a) => [a.id, a]));
  const facts = await freshFacts(db, [...agents.values()], (factsRow.data?.value ?? {}) as Record<string, string>);
  const name = (id: unknown) => agents.get(String(id))?.name ?? String(id);
  return {
    db, agents, name, today: cairo().date, facts,
    directives: (notes.data ?? []).map((c) => `- (لـ${name(c.agent_id)}) ${line(c.content, 220)}`).join("\n"),
  };
}

// ── مكتب الفريق: سجل اليوم اللي بيظهر في اللوحة ─────────────
async function say(ctx: Shared, agentId: string, content: string) {
  const { data } = await ctx.db.from("meetings").select("id, started_at").eq("kind", "work").gte("started_at", hoursAgo(36)).order("id", { ascending: false });
  let room = (data ?? []).find((m) => cairoDate(m.started_at) === ctx.today)?.id;
  if (!room) room = (await ctx.db.from("meetings").insert({ kind: "work", status: "done", topic: "مكتب الفريق" }).select("id").single()).data?.id;
  await ctx.db.from("messages").insert({ meeting_id: room, agent_id: agentId, kind: "activity", content: line(content, 1200) });
}

// ── المهام ───────────────────────────────────────────────
interface Task { id: number; agent_id: string; title: string; details: string | null; action: string | null; args: Json; source: string }

/** مهمة مكتوبة بالكلام: أنهي أداة بتعملها؟ لو مفيش، بنقول الناقص بصراحة */
async function plan(ctx: Shared, t: Task): Promise<{ action: string; args: Json; blocker: string }> {
  const out = await llm(ctx.db, "ceo",
    "انت نادر، مدير STRATIX التنفيذي. بتحوّل المطلوب لأداة واحدة حقيقية من القايمة. لو مفيش أداة بتعمل المطلوب فعلًا، ماتختارش حاجة قريبة وخلاص: سيب action فاضي واكتب الناقص. " +
      "write_document للمكتوب بس (خطة، تقرير، نص)، مش بديل عن تنفيذ حاجة. رد بـ JSON بس.",
    `الأدوات:\n${catalog()}\n\nالمطلوب من ${ctx.name(t.agent_id)}: ${t.title}\n${clip(t.details, 1200)}\n\n{"action": "كود الأداة أو فاضي", "args": {}, "blocker": "لو فاضي: إيه الناقص عشان ده يتعمل، ومين يقدر يوفّره، في جملة"}`,
    { tier: "decide", effort: "medium", max: 500 });
  const action = String(out.action ?? "");
  return { action: TOOLS[action] ? action : "", args: (out.args && typeof out.args === "object" ? out.args : {}) as Json, blocker: line(out.blocker, 300) };
}

async function nextTask(ctx: Shared): Promise<string | null> {
  await ctx.db.from("tasks").update({ status: "todo" }).eq("status", "doing").lt("updated_at", hoursAgo(0.3));
  const { data } = await ctx.db.from("tasks").select("id, agent_id, title, details, action, args, source").eq("status", "todo")
    .or(`due_date.is.null,due_date.lte.${ctx.today}`).order("id").limit(30);
  const tasks = (data ?? []) as Task[];
  const t = tasks.find((x) => x.source === "chairman") ?? tasks[0];
  if (!t) return null;
  const { data: claimed } = await ctx.db.from("tasks").update({ status: "doing" }).eq("id", t.id).eq("status", "todo").select("id");
  if (!claimed?.length) return "claimed-elsewhere";
  const block = async (reason: string) => {
    await ctx.db.from("tasks").update({ status: "blocked", result: reason }).eq("id", t.id);
    await raiseNeed(ctx, t.agent_id, `task:${t.id}`, `«${line(t.title, 140)}» واقفة: ${reason}`);
    await say(ctx, t.agent_id, `«${line(t.title, 140)}» واقفة: ${reason}`);
    return `task ${t.id}: blocked`;
  };
  try {
    if (!t.action) {
      const p = await plan(ctx, t);
      if (!p.action) return await block(p.blocker || "مفيش أداة عندنا تعملها.");
      t.action = p.action;
      t.args = p.action === "write_document" ? { title: t.title, details: t.details, ...p.args }
        : p.action === "make_design" ? { request: `${t.title}. ${t.details ?? ""}`, ...p.args } : p.args;
      await ctx.db.from("tasks").update({ action: t.action, args: t.args }).eq("id", t.id);
    }
    const out = await runTool(ctx, t.action, t.args ?? {}, t.agent_id, t.id);
    if (!out.ok) {
      const tries = Number(t.args?._tries ?? 0) + 1;
      if (tries >= MAX_TRIES) return await block(out.summary);
      await ctx.db.from("tasks").update({ status: "todo", args: { ...t.args, _tries: tries } }).eq("id", t.id);
      return `task ${t.id}: retry ${tries}`;
    }
    const doc = (out.evidence as Json | undefined)?.document;
    await ctx.db.from("tasks").update({ status: "done", result: clip(doc ?? out.summary, 8000), completed_at: new Date().toISOString() }).eq("id", t.id);
    await say(ctx, t.agent_id, `✔ ${out.summary}`);
    return `task ${t.id}: ${t.action} done`;
  } catch (e) {
    await ctx.db.from("tasks").update({ status: "todo" }).eq("id", t.id);
    throw e;
  }
}

// ── الشغل الثابت ─────────────────────────────────────────
async function nextRoutine(ctx: Shared, daytime: boolean): Promise<string | null> {
  const names = Object.entries(TOOLS).filter(([k, t]) => t.everyHours && (daytime || k === "check_site")).map(([k]) => k);
  const last = await Promise.all(names.map(async (k) => {
    const { data } = await ctx.db.from("work_log").select("ok, created_at, evidence").eq("action", k).order("id", { ascending: false }).limit(1);
    const row = data?.[0];
    // اللي فشل بيتجرّب تاني بعد ربع ساعة، إلا لو الحد المجاني هو اللي خلص: ساعتين، عشان المحاولات نفسها بتحرقه
    const busy = Boolean((row?.evidence as Json | null)?.busy);
    const every = (row && !row.ok ? (busy ? 2 : Math.min(0.25, TOOLS[k].everyHours!)) : TOOLS[k].everyHours!) * 3600_000;
    return { k, late: row ? (Date.now() - Date.parse(row.created_at) - every) / every : Infinity };
  }));
  const due = last.filter((x) => x.late >= 0).filter((x) => ctx.agents.get(TOOLS[x.k].agent)?.status === "active").sort((a, b) => b.late - a.late)[0];
  if (!due) return null;
  const out = await runTool(ctx, due.k, {});
  if (out.changed) await say(ctx, TOOLS[due.k].agent, out.summary);
  return `${due.k}: ${out.ok ? "ok" : "failed"}`;
}

// ── الاجتماع: خطوة في كل نداء ─────────────────────────────
const RULES = "عامية مصرية طبيعية زي موظف بيكلم زمايله، من غير عناوين ولا نجوم. كل رقم أو حدث لازم يكون من الدليل اللي قدامك؛ ممنوع تألّف زيارة أو ملف أو عميل أو حاجة «هتتعمل» مالهاش أداة. رد بـ JSON بس.";

async function meetingStep(ctx: Shared, kind: "morning" | "evening"): Promise<string> {
  const { db } = ctx;
  const label = kind === "morning" ? "اجتماع الصبح" : "اجتماع آخر اليوم";
  const { data: rows } = await db.from("meetings").select("id, status, started_at").eq("kind", kind).gte("started_at", hoursAgo(36)).order("id", { ascending: false });
  const mine = (rows ?? []).filter((m) => cairoDate(m.started_at) === ctx.today);
  if (mine.some((m) => m.status === "done")) return "done";
  const meeting = mine.find((m) => m.status === "running");

  const [{ data: logRows }, { data: needRows }, { data: openRows }] = await Promise.all([
    db.from("work_log").select("agent_id, action, ok, changed, summary, created_at").gte("created_at", hoursAgo(kind === "morning" ? 16 : 9)).order("id", { ascending: false }).limit(120),
    db.from("approvals").select("agent_id, summary").eq("status", "pending").eq("kind", "need").order("id").limit(12),
    db.from("tasks").select("agent_id, title, status, action").in("status", ["todo", "doing"]).order("id").limit(20),
  ]);
  const work = (logRows ?? []) as Log[], needs = needRows ?? [], open = openRows ?? [];
  const latest = (id: string) => currentWork(work, id);

  if (!meeting) {
    const { data: created } = await db.from("meetings").insert({ kind, status: "running", topic: label }).select("id").single();
    if (!created) return "insert-failed";
    const real = work.filter((w) => w.changed).length;
    // الافتتاح أرقام من السجل نفسه، مش كلام موديل
    const text = `${kind === "morning" ? "صباح الخير" : "مساء الخير"} يا جماعة. من آخر مرة اشتغلنا ${work.length} خطوة متسجلة، ${real} منهم طلعوا بحاجة جديدة، و${open.length} مهمة لسه مفتوحة.` +
      (needs.length ? ` ومستنيين ${needs.length} حاجة من رئيس مجلس الإدارة، أولها: ${line(needs[0].summary, 160)}.` : " ومفيش حاجة واقفة على حد.") +
      (ctx.directives ? ` آخر توجيه من رئيس مجلس الإدارة: ${line(ctx.directives.split("\n")[0].replace(/^- /, ""), 160)}` : "");
    await db.from("messages").insert({ meeting_id: created.id, agent_id: "ceo", kind: "speech", content: text });
    return "opened";
  }

  const { data: saidRows } = await db.from("messages").select("agent_id, content, kind").eq("meeting_id", meeting.id).order("id");
  const said = saidRows ?? [];
  const spoke = new Set(said.map((m) => m.agent_id));
  const transcript = said.map((m) => `${ctx.name(m.agent_id)}: ${line(m.content, 320)}`).join("\n");
  // الموديلات واقفة بقالها كتير: الاجتماع بيكمل بالدليل نفسه بدل ما يتعلّق
  const late = Date.now() - Date.parse(meeting.started_at) > 40 * 60_000;
  const think = async (id: string, sys: string, user: string, opts: Parameters<typeof llm>[4]): Promise<Json> => {
    try { return await llm(db, id, sys, user, opts); } catch (e) { if (late) return {}; throw e; }
  };

  // بيتكلم بس اللي عمل حاجة أو عنده حاجة واقفة، والأهم الأول
  const weight = (a: Agent) => latest(a.id).reduce((n, w) => n + (w.changed ? 3 : w.ok ? 1 : 2), 0) + (needs.some((n) => n.agent_id === a.id) ? 4 : 0);
  const speakers = [...ctx.agents.values()].filter((a) => a.status === "active" && !["ceo", "critic"].includes(a.id) && weight(a) > 0)
    .sort((a, b) => weight(b) - weight(a)).slice(0, MAX_SPEAKERS);
  const spokenCount = [...spoke].filter((id) => !["ceo", "critic"].includes(String(id))).length;
  const speaker = spokenCount < MAX_SPEAKERS ? speakers.find((a) => !spoke.has(a.id)) : undefined;
  if (speaker) {
    const evidence = latest(speaker.id).map((w) => `- ${w.ok ? "" : "(ماكملتش) "}${line(w.summary, 420)}`).join("\n");
    const blocked = needs.filter((n) => n.agent_id === speaker.id).map((n) => `- ${line(n.summary, 200)}`).join("\n");
    const out = await think(speaker.id,
      `انت ${speaker.name}، ${speaker.title} في STRATIX (تصميم مواقع). ${clip(speaker.instructions, 300)}\n${RULES}`,
      `${label}. الدليل المتسجل على شغلك:\n${evidence || "- مفيش"}\n${blocked ? `واقف عندك:\n${blocked}\n` : ""}\nاللي اتقال:\n${clip(transcript, 2500)}\n\n` +
        "في جملتين أو تلاتة: اتكلم عن شغلك انت بس من الدليل اللي فوق: أهم نتيجة، ومعناها إيه للشركة، وخطوتك انت الجاية. " +
        "اللي زميل قاله اعتبره اتقال: ماتجيبش سيرته ولا سيرة العميل أو المشكلة اللي ذكرها، إلا لو عندك معلومة جديدة عنها. لو فحصك طلع سليم قول كده في جملة واحدة وخلاص.\n" +
        "idea: تحسين واحد محدد للموقع أو المبيعات طالع من الدليل ده، أو فاضي لو مفيش.\n" +
        '{"say": "...", "idea": ""}', { effort: "medium", max: 450 });
    // كلام مكرر من زميل: بنقول السجل نفسه بدله
    const own = latest(speaker.id).map((w) => line(w.summary, 300)).join(" ");
    const repeated = said.some((m) => m.agent_id !== "ceo" && similar(String(m.content), spoken(out.say)) > 0.5);
    const text = (repeated ? "" : spoken(out.say)) || own;
    const { data: msg } = await db.from("messages").insert({ meeting_id: meeting.id, agent_id: speaker.id, kind: "speech", content: line(text || blocked, 1200) }).select("id").single();
    const idea = line(out.idea, 500);
    if (idea.length > 15) {
      const { data: old } = await db.from("proposals").select("idea").order("id", { ascending: false }).limit(60);
      if (!(old ?? []).some((o) => similar(o.idea, idea) > 0.55)) await db.from("proposals").insert({ meeting_id: meeting.id, agent_id: speaker.id, message_id: msg?.id ?? null, idea, status: "pending" });
    }
    return `spoke:${speaker.id}`;
  }

  const critic = ctx.agents.get("critic");
  if (critic?.status === "active" && !spoke.has("critic")) {
    const out = await think("critic", `انتي سلمى، ناقدة الفريق. بتقارني الكلام بالدليل، وبتقولي أهم حاجة ناقصة أو بتضيّع وقت. ماتلخصيش اللي اتقال: نقد محدد لاسم محدد، والمطلوب منه بدالها. ${RULES}`,
      `الدليل:\n${[...ctx.agents.keys()].flatMap((id) => currentWork(work, id, 2)).map((w) => `- ${ctx.name(w.agent_id)}: ${line(w.summary, 200)}`).join("\n")}\n\nالكلام:\n${clip(transcript, 3000)}\n\nجملتين أو تلاتة بالأسماء: {"say": "..."}`, { effort: "medium", max: 350 });
    await db.from("messages").insert({ meeting_id: meeting.id, agent_id: "critic", kind: "objection", content: spoken(out.say) || "الكلام مطابق للسجل، ومفيش اعتراض." });
    return "critic";
  }

  const { data: ideas } = await db.from("proposals").select("id, agent_id, idea").eq("meeting_id", meeting.id).eq("status", "pending");
  const decision = await think("ceo", `انت نادر، المدير التنفيذي لـ STRATIX. هدفك عملاء أكتر وموقع أقوى. ${RULES}`,
    `${label}:\n${clip(transcript, 4500)}\n\nتوجيهات رئيس مجلس الإدارة:\n${ctx.directives || "مفيش جديد"}\n\nأفكار:\n${(ideas ?? []).map((p) => `#${p.id} ${ctx.name(p.agent_id)}: ${line(p.idea, 250)}`).join("\n") || "مفيش"}\n` +
      `مفتوح دلوقتي:\n${open.map((t) => `- ${line(t.title, 100)}`).join("\n") || "مفيش"}\n\nالأدوات (الفحوصات والبحث والكتابة شغالين لوحدهم في مواعيدهم، ماتوزعهمش تاني):\n${catalog()}\n\n` +
      "الحاجات اللي محتاجة رئيس مجلس الإدارة نفسه (زي مكالمة عميل) مش مهمة لحد في الفريق: اذكرها في say بس، وهي متسجلة عنده.\nsay: ملخص بالفصحى البسيطة في 3 لـ 5 جمل: أهم اللي حصل، والقرار.\nideas: [{\"id\", \"approve\", \"reason\"}] اقبل المفيد اللي له أداة بس.\n" +
      "tasks: 3 بالكتير، كل واحدة بأداة من القايمة: [{\"action\", \"agent_id\", \"title\", \"args\", \"due\": \"today\" أو \"tomorrow\"}]. محدش في الفريق بيعدّل كود الموقع: أي فكرة لشكل الموقع بتتعمل make_design، واكتب في args.request التصميم المطلوب بالتفصيل. لو مفيش حاجة مفيدة سيبها فاضية.\n" +
      '{"say": "...", "ideas": [], "tasks": []}', { tier: "decide", effort: "high", max: 1100 });
  for (const d of list(decision.ideas)) {
    if ((ideas ?? []).some((p) => p.id === Number(d.id))) await db.from("proposals").update({ status: d.approve === true ? "approved" : "rejected", ceo_reason: line(d.reason, 500) || null }).eq("id", Number(d.id));
  }
  const { data: recent } = await db.from("tasks").select("title").gte("created_at", hoursAgo(24 * 14)).not("action", "is", null).limit(200);
  const { count: designs } = await db.from("approvals").select("id", { count: "exact", head: true }).eq("kind", "design").eq("status", "pending");
  let added = 0;
  for (const t of list(decision.tasks).slice(0, 3)) {
    const action = String(t.action), tool = TOOLS[action];
    const title = line(t.title, 300);
    // الشغل الثابت بيتعمل لوحده في ميعاده: لو اتسجل مهمة كان بيبان «خلصت» من غير أي فرق
    if (TOOLS[action]?.everyHours && !(action === "scan_city" && (t.args as Json | undefined)?.city)) continue;
    if (!tool || !title || (recent ?? []).some((r) => similar(r.title, title) > 0.7)) continue;
    if (action === "make_design" && (designs ?? 0) >= 3) continue; // لسه فيه تصميمات ماتشافتش
    const agent = tool.agent === "*" ? (ctx.agents.has(String(t.agent_id)) ? String(t.agent_id) : "ceo") : tool.agent;
    const args = { ...((t.args && typeof t.args === "object" ? t.args : {}) as Json) };
    if (action === "write_document") args.title ??= title;
    if (action === "make_design") args.request = line(args.request ?? title, 1200);
    const { error } = await db.from("tasks").insert({ agent_id: agent, meeting_id: meeting.id, title, details: `من ${label}.`, status: "todo", action, args, due_date: dueDate(t.due, ctx.today) });
    if (!error) added++;
  }
  const summary = spoken(decision.say) || `${work.filter((w) => w.changed).slice(0, 4).map((w) => w.summary).join(" ")}` || `اتقفل ${label}: مفيش جديد في السجل.`;
  await db.from("messages").insert({ meeting_id: meeting.id, agent_id: "ceo", kind: "decision", content: summary + (added ? `\n\nاتسجّل ${added} مهمة جديدة.` : "") });
  await db.from("meetings").update({ status: "done", summary, ended_at: new Date().toISOString() }).eq("id", meeting.id);
  return `closed:+${added}`;
}

// ── النداء ───────────────────────────────────────────────
const enc = new TextEncoder();
async function sameSecret(a: string, b: string) {
  const [x, y] = (await Promise.all([a, b].map((v) => crypto.subtle.digest("SHA-256", enc.encode(v))))).map((d) => new Uint8Array(d));
  return x.reduce((n, v, i) => n | (v ^ y[i]), 0) === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const expected = await secret("CLOCK_SECRET");
  if (!expected || !(await sameSecret(req.headers.get("x-clock-secret") ?? "", expected))) return json({ error: "forbidden" }, 403);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: state } = await db.from("system_state").select("halted").eq("id", 1).maybeSingle();
  if (!state || state.halted) return json({ skipped: "halted" });
  const body = (await req.json().catch(() => ({}))) as Json;

  // الموظف بيشتغل دلوقتي قدام رئيس مجلس الإدارة في الشات
  const run = body.run as { action?: string; args?: Json; agent_id?: string } | undefined;
  if (run) {
    const ctx = await context(db);
    const out: Outcome = await runTool(ctx, String(run.action), run.args ?? {}, run.agent_id);
    if (out.changed) await say(ctx, TOOLS[String(run.action)]?.agent === "*" ? String(run.agent_id) : TOOLS[String(run.action)].agent, out.summary);
    return json(out);
  }

  // نداء واحد بس في نفس الوقت
  const { data: lock } = await db.from("company_settings").select("value").eq("key", "clock_lock").maybeSingle();
  if (Date.now() - Number((lock?.value as Json | undefined)?.at ?? 0) < 170_000) return json({ skipped: "busy" });
  await db.from("company_settings").upsert([{ key: "clock_lock", value: { at: Date.now() } }, { key: "clock_seen", value: { at: new Date().toISOString() } }]);
  const now = cairo();
  let log = "idle";
  try {
    const ctx = await context(db);
    const daytime = now.hour >= DAY_START && now.hour < DAY_END;
    const kind = now.hour >= EVENING ? "evening" as const : "morning" as const;
    let step: string | null = await newCustomer(ctx);
    if (daytime && !step) {
      try {
        const m = await meetingStep(ctx, kind);
        if (m !== "done") step = `${kind}: ${m}`;
        step ??= await nextTask(ctx);
      } catch (e) {
        // الموديلات مشغولة: الشغل اللي مش محتاج موديل (فحص، بحث) بيكمل عادي
        if (!(e instanceof ModelsBusy)) throw e;
      }
    }
    step ??= await nextRoutine(ctx, daytime);
    log = step ?? "idle";
  } catch (e) {
    log = `error: ${(e as Error).message}`;
    console.error(e);
  } finally {
    await db.from("company_settings").upsert({ key: "clock_lock", value: { at: 0 } });
  }
  return json({ at: now, log });
});
