"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { HaltedBanner } from "@/components/KillSwitch";
import { NeedCard } from "@/components/NeedCard";
import { Avatar, Empty, PageHead, Stat } from "@/components/ui";
import { ago } from "@/lib/time";
import { supabase } from "@/lib/supabase";
import { ACTIONS, type Agent, type Approval, type Task, type WorkLog } from "@/lib/types";
import { useLive } from "@/lib/useLive";

const DAY = 86_400_000;
type Filter = "changed" | "all" | "failed";

// الصفحة الرئيسية: الفريق عمل إيه فعلًا (بالدليل)، وإيه اللي واقف عليك.
export default function WorkPage() {
  const [filter, setFilter] = useState<Filter>("changed");
  const agents = useLive<Agent>("agents", () => supabase().from("agents").select("id, name, title, department, status"));
  const work = useLive<WorkLog>("work_log", () => supabase().from("work_log").select("*").order("id", { ascending: false }).limit(200));
  const needs = useLive<Approval>("approvals", () => supabase().from("approvals").select("*").eq("status", "pending").order("id"));
  const tasks = useLive<Task>("tasks", () =>
    supabase().from("tasks").select("*").in("status", ["todo", "doing", "blocked"]).order("id", { ascending: false }).limit(30),
  );
  const drafts = useLive<{ id: number }>("outreach_messages", () => supabase().from("outreach_messages").select("id").eq("status", "draft"));

  const byId = useMemo(() => new Map(agents.rows.map(a => [a.id, a])), [agents.rows]);
  const today = work.rows.filter(w => Date.now() - Date.parse(w.created_at) < DAY);
  const shown = work.rows.filter(w => (filter === "all" ? true : filter === "failed" ? !w.ok : w.changed));
  const open = tasks.rows.filter(t => t.status !== "blocked");

  return (
    <>
      <HaltedBanner />
      <PageHead
        eyebrow="لايف"
        title="الفريق عمل إيه"
        subtitle="كل سطر هنا حاجة اتنفذت فعلًا ومعاها دليلها."
        actions={work.rows[0] && <span className="chip ok"><span className="dot" /> آخر شغل {ago(work.rows[0].created_at)}</span>}
      />

      <div className="stats">
        <Stat label="شغل آخر 24 ساعة" value={today.length} />
        <Stat label="طلع منه حاجة جديدة" value={today.filter(w => w.changed).length} />
        <Stat label="مستنيك" value={needs.rows.length} />
        <Stat label="رسايل جاهزة للإرسال" value={drafts.rows.length} />
      </div>

      {needs.rows.length > 0 && (
        <section aria-labelledby="needs">
          <h2 id="needs">مستنيك انت</h2>
          {needs.rows.slice(0, 4).map(n => <NeedCard key={n.id} need={n} agent={byId.get(n.agent_id)} />)}
          {needs.rows.length > 4 && <p><Link href="/approvals">كل الطلبات ({needs.rows.length})</Link></p>}
        </section>
      )}

      {open.length > 0 && (
        <section className="panel" aria-labelledby="open">
          <h2 id="open">في الطابور دلوقتي</h2>
          <ul className="plain-list">
            {open.slice(0, 8).map(t => (
              <li key={t.id}>
                <span className={`chip ${t.status === "doing" ? "signal" : ""}`}>{t.status === "doing" ? "شغالين" : "جاية"}</span>
                <span>{t.title} <span className="faint">{byId.get(t.agent_id)?.name}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="segmented" role="group" aria-label="تصفية الشغل" style={{ marginBottom: 12 }}>
        {([["changed", "الجديد"], ["all", "كل الشغل"], ["failed", "اللي ماكملش"]] as [Filter, string][]).map(([key, label]) => (
          <button key={key} aria-pressed={filter === key} className={filter === key ? "primary" : ""} onClick={() => setFilter(key)}>{label}</button>
        ))}
      </div>

      <div className="panel">
        {work.error && <p className="error">{work.error}</p>}
        {!work.loading && shown.length === 0 && <Empty>مفيش حاجة هنا دلوقتي.</Empty>}
        <div className="feed">
          {shown.map(w => {
            const agent = byId.get(w.agent_id);
            return (
              <article key={w.id} className={`msg ${w.ok ? "" : "error"}`}>
                <Avatar name={agent?.name ?? w.agent_id} department={agent?.department} />
                <div className="msg-body">
                  <div className="msg-head">
                    <strong>{agent?.name ?? w.agent_id}</strong>
                    <span className={`chip ${w.ok ? (w.changed ? "signal" : "ok") : "danger"}`}>{ACTIONS[w.action] ?? w.action}</span>
                    <time className="faint" dateTime={w.created_at} style={{ marginInlineStart: "auto" }}>{ago(w.created_at)}</time>
                  </div>
                  <p className="msg-text">{w.summary}</p>
                  <Evidence log={w} />
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </>
  );
}

function Evidence({ log }: { log: WorkLog }) {
  const e = log.evidence ?? {};
  const text = typeof e.document === "string" ? e.document : typeof e.message === "string" ? e.message : typeof e.text === "string" ? e.text : null;
  const pages = Array.isArray(e.pages) ? (e.pages as { path: string; status: number; ms: number; ok: boolean }[]) : null;
  const lines = [...(Array.isArray(e.bad) ? e.bad : []), ...(Array.isArray(e.good) ? e.good : []), ...(Array.isArray(e.names) ? e.names : [])].map(String);
  if (!text && !pages && !lines.length) return null;
  return (
    <details>
      <summary>الدليل</summary>
      <div>
        {text && <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{text}</p>}
        {pages && (
          <ul className="plain-list">
            {pages.map(p => (
              <li key={p.path}><span className={`chip ${p.ok ? "ok" : "danger"}`}>{p.status || "مفيش رد"}</span><span dir="ltr">{p.path}</span><span className="faint">{p.ms} مللي ثانية</span></li>
            ))}
          </ul>
        )}
        {!text && !pages && <ul className="plain-list">{lines.map(l => <li key={l}>{l}</li>)}</ul>}
      </div>
    </details>
  );
}
