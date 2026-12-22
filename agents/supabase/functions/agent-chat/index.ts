// الشات بين رئيس مجلس الإدارة وأي موظف (من صفحة "كلّم الموظفين" في اللوحة).
//
// - verify_jwt: لازم جلسة Supabase سليمة، وكل الاستعلامات بتتعمل بجلسة المستخدم نفسه،
//   فـ RLS بيمنع أي حد مش رئيس مجلس الإدارة.
// - الموظف بيشتغل قدامك: لو طلبك له أداة حقيقية (يدخل على الموقع، يفحص الأمان، يدوّر على عملاء...)
//   بتتشغّل دلوقتي على company-clock، والرد بيتكتب من نتيجتها هي.
// - اللي محتاج وقت (تعديل في الموقع) بيتسجل مهمة، واللي مالوش أداة بيتقال بصراحة إيه الناقص.
// - زرار إيقاف الكل بيوقف الشات كمان.

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import { type Json, ModelsBusy, type Turn, cairo, clip, dueDate, line, list, llm, secret, similar } from "../company-clock/shared.ts";
import { SITE_CHANGE, TOOLS, type Outcome, catalog } from "../company-clock/tools.ts";

// الصلاحيات اللي المدير التنفيذي يقدر يفتحها أو يقفلها لأي موظف لما رئيس مجلس الإدارة يطلب
const PERMISSIONS: Record<string, string> = {
  view_finance: "لوحة الموقع: الحسابات والفواتير والتحصيل", view_bookings: "لوحة الموقع: الحجوزات ومراحل المشاريع",
  view_contacts: "لوحة الموقع: طلبات التواصل والشات", view_stats: "لوحة الموقع: الإحصائيات", read_all: "يقرا كل حاجة",
  assign_task: "يوزّع مهام", request_approval: "يطلب موافقة", write_report: "يكتب التقرير", osm_search: "يبحث في الخريطة",
  write_leads: "يضيف عملاء محتملين", read_leads: "يقرا العملاء المحتملين", update_leads: "يعدّل العملاء المحتملين", web_check: "يفحص مواقع",
  draft_message: "يكتب مسودة رسالة", send_message: "يبعت رسايل للعملاء", read_inbox: "يقرا الإيميلات الواردة", read_repo: "يقرا كود الموقع",
  read_infra: "يقرا الاشتراكات والبنية", open_pull_request: "يفتح Pull Request", comment_pull_request: "يعلّق على Pull Request",
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const fail = (error: string, status = 400) => json({ error }, status);
const ACK = /^(تمام|ماشي|اوك[يى]?|أوك[يى]?|ok|okay|شكرا|شكرًا|متشكر|حلو|جميل|طيب|خلاص|تمام كده|ماشي كده|اتفقنا|فهمت|عظيم|ممتاز|برافو)( يا [^\s]+)?[\s.!،,]*(تمام|ماشي|شكرا|شكرًا|كده)?[\s.!،,]*$/i;

/** بيشغّل الأداة على ساعة الشركة. بيتنادى بعد ما RLS أكّد إن اللي بيكلمنا رئيس مجلس الإدارة */
async function runNow(action: string, args: Json, agentId: string): Promise<Outcome> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/company-clock`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-clock-secret": (await secret("CLOCK_SECRET")) ?? "" },
    body: JSON.stringify({ run: { action, args, agent_id: agentId } }),
    signal: AbortSignal.timeout(110_000),
  }).catch(() => null);
  const out = res?.ok ? ((await res.json()) as Outcome) : null;
  return out?.summary ? out : { ok: false, changed: false, summary: "الشغل خد وقت أطول من اللازم وماكملش دلوقتي." };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("POST only", 405);

  const { agent_id: agentId, message } = await req.json().catch(() => ({}));
  if (typeof agentId !== "string" || typeof message !== "string" || !message.trim()) return fail("لازم تختار موظف وتكتب رسالة");
  if (message.length > 4000) return fail("الرسالة طويلة أوي");

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });

  // RLS: لو المستخدم مش owner الاستعلام ده بيرجع فاضي
  const { data: agent } = await db.from("agents").select("*").eq("id", agentId).maybeSingle();
  if (!agent) return fail("الموظف مش موجود أو انت مش مسموحلك", 403);
  if (agent.status === "fired") return fail(`${agent.name} اتقال؛ رجّعه من صفحة الموظفين الأول`);
  const { data: state } = await db.from("system_state").select("halted").eq("id", 1).maybeSingle();
  if (!state || state.halted) return fail("الشركة واقفة (إيقاف الكل) — شغّلها الأول", 423);

  const isCeo = agentId === "ceo";
  const [history, logRows, taskRows, needRows, roster, factsRow, meeting] = await Promise.all([
    db.from("chats").select("role, content").eq("agent_id", agentId).order("id", { ascending: false }).limit(12),
    (isCeo ? db.from("work_log").select("agent_id, ok, changed, summary, created_at") : db.from("work_log").select("agent_id, ok, changed, summary, created_at").eq("agent_id", agentId))
      .order("id", { ascending: false }).limit(isCeo ? 40 : 8),
    (isCeo ? db.from("tasks").select("agent_id, title, status, result") : db.from("tasks").select("agent_id, title, status, result").eq("agent_id", agentId))
      .not("action", "is", null).order("id", { ascending: false }).limit(isCeo ? 12 : 8),
    db.from("approvals").select("agent_id, summary").eq("status", "pending").order("id").limit(8),
    db.from("agents").select("id, name, title, status, tools"),
    db.from("company_settings").select("value").eq("key", "latest_facts").maybeSingle(),
    db.from("meetings").select("summary, kind").eq("status", "done").in("kind", ["morning", "evening", "live"]).order("id", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const past = (history.data ?? []).reverse();
  const save = async (reply: string, modelKey: string | null = null) => {
    await db.from("chats").insert([{ agent_id: agentId, role: "owner", content: message }, { agent_id: agentId, role: "agent", content: reply, model_key: modelKey }]);
  };

  // «تمام» بعد سؤال من الموظف معناها «آه اعملها»، فبتروح للموديل. غير كده مجرد رد لطيف مش محتاج تفكير
  const lastReply = [...past].reverse().find((c) => c.role === "agent")?.content ?? "";
  if (ACK.test(message.trim()) && !/[؟?]/.test(lastReply)) {
    const reply = /شكر/.test(message) ? "العفو يا فندم." : "تحت أمرك يا فندم.";
    await save(reply);
    return json({ reply, model_key: null, used_fallback: false, done: [] });
  }

  const people = roster.data ?? [];
  const name = (id: unknown) => people.find((a) => a.id === id)?.name ?? String(id);
  const facts = (factsRow.data?.value ?? {}) as Record<string, string>;
  // المدير بيشوف آخر حاجة من كل موظف، مش عشر سطور من موظف واحد
  const seen = new Map<string, number>();
  const log = (logRows.data ?? []).filter((l) => { const n = seen.get(l.agent_id) ?? 0; seen.set(l.agent_id, n + 1); return n < (isCeo ? 2 : 8); });
  const status: Record<string, string> = { done: "خلصت", doing: "شغالين عليها", todo: "في الطابور", blocked: "واقفة", cancelled: "اتلغت" };
  const memory = clip([
    `الأرقام (آخر تحديث ${String(facts._at ?? "لسه").slice(0, 16).replace("T", " ")} UTC): ${line(facts[agentId] ?? facts[agent.department] ?? facts._company, 1500) || "مفيش"}`,
    `الشغل اللي اتعمل فعلًا (الأحدث الأول):\n${log.map((l) => `- [${l.created_at.slice(5, 16).replace("T", " ")}] ${name(l.agent_id)}: ${line(l.summary, 260)}`).join("\n") || "- لسه مفيش"}`,
    `المهام:\n${(taskRows.data ?? []).map((t) => `- ${name(t.agent_id)}: ${line(t.title, 110)} (${status[t.status] ?? t.status})${t.result ? ` ← ${line(t.result, 130)}` : ""}`).join("\n") || "- مفيش"}`,
    `مستني رئيس مجلس الإدارة:\n${(needRows.data ?? []).map((n) => `- ${line(n.summary, 180)}`).join("\n") || "- مفيش"}`,
    isCeo ? `آخر اجتماع: ${line(meeting.data?.summary, 500) || "-"}` : "",
  ].join("\n\n"), isCeo ? 6500 : 4500);

  const system =
    `انت ${agent.name}، ${agent.title} في STRATIX (تصميم مواقع في مصر، الأسعار من 2000 لـ 3000 جنيه). بتكلّم رئيس مجلس الإدارة (فارس أو يوسف) في الشات.\n` +
    `شغلك: ${(agent.duties ?? []).join("، ")}\n${clip(agent.instructions, 500)}\n\n` +
    "طريقة كلامك: عامية مصرية طبيعية ومحترمة، ادخل في الجواب على طول، من جملة لأربعة، من غير عناوين ولا نجوم. ماتعيدش سؤاله ولا كلام قلته قبل كده، وماتسألش سؤال إلا لو مش هتقدر تكمل من غيره.\n" +
    "الصدق: الكلام عن اللي حصل من السجل ونتيجة الأدوات بس. اللي مش موجود فيهم قول إنه مش عندك. رأيك قوله على إنه رأيك.\n\n" +
    "إزاي بتشتغل: لو طلبه أو سؤاله محتاج معلومة جديدة أو تنفيذ، اختار من الأدوات دي وهتتنفذ دلوقتي وانت معاه:\n" + catalog() + "\n" +
    "- type=run: نفّذ الأداة دلوقتي (الأغلب). لو قال «شوف» أو «ادخل» أو «افحص» أو «دوّر» أو وافق على حاجة عرضتها، نفّذ ماتسألش.\n" +
    "- type=task: لـ site_change دايمًا (بتاخد وقت وبتطلع Pull Request)، أو لو حدد يوم تاني.\n" +
    "- لو مفيش أداة بتعمل المطلوب، قول بوضوح إنه مش في إيدك دلوقتي وإيه أقرب حاجة تقدر تعملها. ممنوع «حاضر هعملها» من غير action.\n" +
    (isCeo ? `- type=grant أو revoke مع agent_id و permission: تفتح أو تقفل صلاحية لموظف. الصلاحيات: ${Object.keys(PERMISSIONS).join("، ")}\n- الفريق: ${people.filter((a) => a.status !== "fired").map((a) => `${a.id}=${a.name}`).join("، ")}\n` : "") +
    `\nرد بـ JSON بس: {"reply": "ردك", "actions": [{"type": "run", "action": "كود الأداة", "args": {}, "due": "today"}]} و actions فاضية لو الكلام مش محتاج تنفيذ.\n\nمرجع:\n${memory}`;
  const turns: Turn[] = past.slice(-10).map((c) => ({ role: c.role === "owner" ? "user" : "assistant", content: clip(c.content, 450) }));
  const lastReplies = past.filter((c) => c.role === "agent").slice(-5).map((c) => String(c.content));
  const think = (user: string, sys = system, max = 800) => llm(db, agentId, sys, user, { tier: "decide", effort: "medium", max, history: turns, patience: 25_000 });

  try {
    let out = await think(message);
    let reply = clip(out.reply, 3000);
    const echo = (r: string) => (r.length > 25 && lastReplies.some((x) => similar(r, x) > 0.65)) || (message.length > 25 && similar(r, message) > 0.8);
    if (!list(out.actions).length && echo(reply)) {
      out = await think(`${message}\n\n(ملحوظة من النظام: ردك كان تكرار لكلام اتقال: «${line(reply, 200)}». رد بمعلومة جديدة أو نفّذ أداة تجيبها.)`);
      reply = clip(out.reply, 3000);
    }

    const done: string[] = [], results: string[] = [];
    let runs = 0;
    for (const a of list(out.actions).slice(0, 5)) {
      const action = String(a.action ?? ""), type = String(a.type ?? "");
      const args = { ...((a.args && typeof a.args === "object" ? a.args : {}) as Json) };
      const today = cairo().date, due = dueDate(a.due, today);
      if (isCeo && (type === "grant" || type === "revoke")) {
        const target = people.find((p) => p.id === a.agent_id), tool = String(a.permission ?? a.tool ?? "");
        if (!target || !PERMISSIONS[tool]) continue;
        const tools: string[] = target.tools ?? [];
        const next = type === "grant" ? [...new Set([...tools, tool])] : tools.filter((t) => t !== tool);
        const { error } = await db.from("agents").update({ tools: next }).eq("id", target.id);
        if (!error) { target.tools = next; done.push(`${type === "grant" ? "فتحت" : "قفلت"} لـ${target.name} صلاحية «${PERMISSIONS[tool]}»`); }
      } else if (action === "site_change") {
        const request = line(args.request ?? message, 1200);
        const { error } = await db.from("tasks").insert({ agent_id: SITE_CHANGE.agent, title: line(request, 200), details: "بطلب من رئيس مجلس الإدارة في الشات.", status: "todo", source: "chairman", action, args: { request }, due_date: due });
        if (!error) done.push("اتسجّل تعديل على الموقع عند أحمد: هيتعمل ويتختبر على GitHub ويوصلك Pull Request تنشره انت");
      } else if (TOOLS[action] && (type === "task" || due > today)) {
        const agentFor = TOOLS[action].agent === "*" ? agentId : TOOLS[action].agent;
        const { error } = await db.from("tasks").insert({ agent_id: agentFor, title: line(args.title ?? message, 200), details: "بطلب من رئيس مجلس الإدارة في الشات.", status: "todo", source: "chairman", action, args, due_date: due });
        if (!error) done.push(`اتسجّلت مهمة عند ${name(agentFor)} ليوم ${due}`);
      } else if (TOOLS[action] && runs < 2) {
        runs++;
        if (action === "write_document") args.title ??= message;
        const r = await runNow(action, args, agentId);
        results.push(`${TOOLS[action].what}: ${r.ok ? "" : "(ماكملتش) "}${clip((r.evidence?.document as string) ?? r.summary, 3500)}`);
        if (r.evidence?.document) done.push(`المستند:\n${clip(r.evidence.document, 7000)}`);
      }
    }
    if (results.length) {
      const final = await think(
        `${message}\n\n(الأداة اتنفذت دلوقتي ودي نتيجتها الحقيقية:\n${results.join("\n\n")}\n\nرد عليه منها: قوله لقيت إيه، ومعناه إيه، والخطوة اللي بعدها لو فيه. لو ماكملتش قول كده بصراحة. ${done.some((d) => d.startsWith("المستند")) ? "المستند هيتعرض تحت ردك كامل فماتنقلوش، قدّم له في جملة." : ""} {"reply": "..."})`,
        `${system.split("إزاي بتشتغل:")[0]}رد بـ JSON بس: {"reply": "ردك"}`, 700,
      ).catch(() => ({} as Json));
      reply = clip(final.reply, 3000) || results.map((r) => line(r, 1200)).join("\n");
    }
    if (done.length) reply = `${reply}\n\n${done.map((d) => (d.startsWith("المستند") ? d.slice(9) : `✅ ${d}`)).join("\n")}`.trim();
    if (!reply) return fail(`${agent.name} مش قادر يرد دلوقتي، جرّب تاني بعد دقيقة`, 503);
    await save(reply);
    return json({ reply, model_key: null, used_fallback: false, done });
  } catch (e) {
    if (e instanceof ModelsBusy) return fail(`${agent.name} مشغول دلوقتي (حدّ الموديل المجاني خلص للدقايق دي)، جرّب تاني بعد دقيقة`, 503);
    console.error(e);
    return fail("حصلت مشكلة، جرّب تاني", 500);
  }
});
